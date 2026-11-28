"""Tier 5 adversarial regression tests covering M6 Phase 2 Challenger Gaps 1, 2, 3, 4, 5, 6, 8."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
import uuid

from fastapi.testclient import TestClient
import pytest

from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import LiveSupabaseStore, OfflineSupabaseStore, _deterministic_flag_id
from pipelines.flag_prewarmer import run_flag_prewarmer
from pipelines.morning_digest import run_morning_digest
from pipelines.sla_annotator import (
    _locate_span,
    build_ja_de_morphology,
    enforce_attention_budget,
)
from providers.antigravity_provider import AntigravityProvider
from providers.storage_r2 import LocalR2Store, build_memo_audio_key
from providers.transcribe_provider import TranscribeProvider
from providers.tts_provider import TTSProvider
from schemas import (
    CommuteFlagRow,
    CreateCommuteFlagRequest,
    FsrsEventItem,
    LexicalLedgerRow,
    SentenceXray,
    SourceSubscriptionRow,
    StudyArticleRow,
    StudyParagraph,
    StudySentence,
    StudyTarget,
    ThesisCardRow,
)
from server import create_app

ALT_USER_ID = "00000000-0000-0000-0000-000000000002"


def _make_settings(tmp_path: Path) -> WorkerSettings:
    return WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
        vault_export_dir=str(tmp_path / "vault_export"),
    )


def test_gap1_fsrs_batch_poison_pill_is_atomic_no_partial_commit(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "fsrs_atomic.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            missing_card_id = str(uuid.uuid4())
            poison_resp = client.post(
                "/api/fsrs/events",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "events": [
                        {
                            "event_id": "evt-valid-1",
                            "kind": "lookup",
                            "lang": "en",
                            "lemma": "atomic_rollback_probe",
                            "rating": 1,
                        },
                        {
                            "event_id": "evt-poison-missing-card",
                            "kind": "thesis_review",
                            "thesis_card_id": missing_card_id,
                            "rating": 3,
                        },
                    ],
                },
            )
            assert poison_resp.status_code == 404
            # Event 1 MUST NOT be half-committed or claimed in _processed_events
            assert db.get_lexical_entry(DEFAULT_USER_ID, "en", "atomic_rollback_probe") is None
            assert db.has_processed_event(DEFAULT_USER_ID, "evt-valid-1") is False

            # Mixed valid + invalid lexical event (missing lemma -> 422) also leaves zero partial state
            bad_lex_resp = client.post(
                "/api/fsrs/events",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "events": [
                        {
                            "event_id": "evt-valid-1",
                            "kind": "lookup",
                            "lang": "en",
                            "lemma": "atomic_rollback_probe",
                            "rating": 1,
                        },
                        {
                            "event_id": "evt-poison-no-lemma",
                            "kind": "lookup",
                            "lang": "en",
                        },
                    ],
                },
            )
            assert bad_lex_resp.status_code == 422
            assert db.get_lexical_entry(DEFAULT_USER_ID, "en", "atomic_rollback_probe") is None
            assert db.has_processed_event(DEFAULT_USER_ID, "evt-valid-1") is False

            # Retrying valid event alone succeeds cleanly
            ok_resp = client.post(
                "/api/fsrs/events",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "events": [
                        {
                            "event_id": "evt-valid-1",
                            "kind": "lookup",
                            "lang": "en",
                            "lemma": "atomic_rollback_probe",
                            "rating": 1,
                        }
                    ],
                },
            )
            assert ok_resp.status_code == 200
            assert ok_resp.json()["applied"] == 1
            assert db.get_lexical_entry(DEFAULT_USER_ID, "en", "atomic_rollback_probe") is not None
    finally:
        db.close()


def test_gap2_patch_commute_flag_and_article_status_endpoints(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "patch_routes.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            ing = client.post(
                "/api/ingest/url",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://www.bis.org/patch-test",
                    "domain": "finance",
                    "lang": "en",
                    "is_pinned": False,
                },
            )
            assert ing.status_code == 200
            art_id = ing.json()["article"]["id"]

            flag_res = client.post(
                "/api/commute/flags",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "event_id": "flag-patch-1",
                    "article_id": art_id,
                    "paragraph_id": "p1",
                    "selected_text": "liquidity stress",
                },
            )
            assert flag_res.status_code == 200
            flag_id = flag_res.json()["flag"]["id"]
            assert flag_res.json()["flag"]["inbox_status"] == "pending"

            # Cross-user PATCH rejected (404)
            cross_flag = client.patch(
                f"/api/commute/flags/{flag_id}",
                json={"user_id": ALT_USER_ID, "inbox_status": "resolved"},
            )
            assert cross_flag.status_code == 404

            # Owner PATCH resolves flag and persists
            patch_flag = client.patch(
                f"/api/commute/flags/{flag_id}",
                json={"user_id": DEFAULT_USER_ID, "inbox_status": "resolved"},
            )
            assert patch_flag.status_code == 200
            assert patch_flag.json()["flag"]["inbox_status"] == "resolved"
            assert (
                client.get(
                    "/api/commute/inbox",
                    params={"user_id": DEFAULT_USER_ID, "inbox_status": "resolved"},
                ).json()["flags"][0]["id"]
                == flag_id
            )

            # Article read_status + pin/unpin persistence
            assert (
                client.patch(
                    f"/api/articles/{art_id}",
                    json={"user_id": DEFAULT_USER_ID},
                ).status_code
                == 422
            )
            assert (
                client.patch(
                    f"/api/articles/{art_id}",
                    json={"user_id": ALT_USER_ID, "read_status": "completed"},
                ).status_code
                == 404
            )
            patch_art = client.patch(
                f"/api/articles/{art_id}",
                json={"user_id": DEFAULT_USER_ID, "read_status": "completed", "is_pinned": True},
            )
            assert patch_art.status_code == 200
            assert patch_art.json()["article"]["read_status"] == "completed"
            assert patch_art.json()["article"]["is_pinned"] is True
            assert patch_art.json()["article"]["expires_at"] is None

            unpin_art = client.patch(
                f"/api/articles/{art_id}",
                json={"user_id": DEFAULT_USER_ID, "read_status": "fluency_loop", "is_pinned": False},
            )
            assert unpin_art.status_code == 200
            assert unpin_art.json()["article"]["read_status"] == "fluency_loop"
            assert unpin_art.json()["article"]["is_pinned"] is False
            assert unpin_art.json()["article"]["expires_at"] is not None
    finally:
        db.close()


@pytest.mark.asyncio
async def test_gap3_prewarmer_cross_user_r2_guard_and_antigravity_blank_key_rejection(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "gap3.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        alt_art_id = str(uuid.uuid4())
        own_art_id = str(uuid.uuid4())
        db.upsert_article(
            StudyArticleRow(
                id=own_art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Own Article",
            )
        )
        alt_flag_id = str(uuid.uuid4())
        alt_memo_key = build_memo_audio_key(ALT_USER_ID, alt_flag_id)
        r2.put_bytes(alt_memo_key, b"OggS-alt-secret-memo", content_type="audio/ogg")

        # Seed a flag belonging to DEFAULT_USER_ID that points at ALT_USER_ID's R2 memo key
        db.create_commute_flag(
            CommuteFlagRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                article_id=own_art_id,
                paragraph_id="p1",
                selected_text="cross-user probe",
                voice_memo_r2_key=alt_memo_key,
                inbox_status="pending",
            )
        )

        with pytest.raises(PermissionError, match="Cross-user"):
            await run_flag_prewarmer(
                db,
                r2,
                user_id=DEFAULT_USER_ID,
                transcribe=TranscribeProvider(settings=cfg),
                settings=cfg,
            )
        # ALT_USER_ID's R2 object MUST remain untouched!
        assert r2.exists(alt_memo_key) is True

        # HTTP endpoint maps PermissionError cleanly to 403 in sync mode and fails job in 202 async mode
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            resp = client.post(
                "/api/pipelines/run-flag-prewarmer?sync=true",
                json={"user_id": DEFAULT_USER_ID},
            )
            assert resp.status_code == 403
            async_resp = client.post(
                "/api/pipelines/run-flag-prewarmer",
                json={"user_id": DEFAULT_USER_ID},
            )
            assert async_resp.status_code == 202
        assert r2.exists(alt_memo_key) is True
        del alt_art_id
    finally:
        db.close()

    # AntigravityProvider rejects explicit blank api_key even when GEMINI_API_KEY env var is set
    monkeypatch.setenv("GEMINI_API_KEY", "owner-env-secret-key")
    for blank_key in ("", "   \t\n "):
        with pytest.raises(ValueError, match="api_key must not be empty"):
            AntigravityProvider(settings=cfg, api_key=blank_key)

    # Deprecated model prefixes rejected in mode="local", allowed in mode="remote"
    with pytest.raises(ValueError, match="Deprecated Gemini model"):
        AntigravityProvider(settings=cfg, mode="local", model="gemini-2.5-flash")
    remote_ok = AntigravityProvider(settings=cfg, mode="remote", model="gemini-2.5-flash")
    assert remote_ok.mode == "remote"


def test_gap3_live_supabase_store_flag_race_and_ownership_guards() -> None:
    class _StatefulTable:
        def __init__(self, rows: dict[str, dict], table: str) -> None:
            self._rows = rows
            self._table = table
            self._op = "select"
            self._payload: dict | None = None
            self._ignore_duplicates = False
            self._filters: list[tuple[str, Any]] = []

        def select(self, *_args) -> _StatefulTable:
            self._op = "select"
            return self

        def upsert(self, payload: dict, **kwargs) -> _StatefulTable:
            self._op = "upsert"
            self._payload = dict(payload)
            self._ignore_duplicates = bool(kwargs.get("ignore_duplicates", False))
            return self

        def eq(self, col: str, val: Any) -> _StatefulTable:
            self._filters.append((col, val))
            return self

        def limit(self, *_args) -> _StatefulTable:
            return self

        def execute(self) -> SimpleNamespace:
            if self._op == "select":
                matched = []
                for row in self._rows.values():
                    if all(row.get(k) == v for k, v in self._filters):
                        matched.append(dict(row))
                return SimpleNamespace(data=matched)
            if self._op == "upsert" and self._payload is not None:
                rid = str(self._payload["id"])
                if rid in self._rows and self._ignore_duplicates:
                    return SimpleNamespace(data=[])
                self._rows[rid] = dict(self._payload)
                return SimpleNamespace(data=[dict(self._rows[rid])])
            return SimpleNamespace(data=[])

    class _StatefulClient:
        def __init__(self) -> None:
            self.tables: dict[str, dict[str, dict]] = {
                "source_subscriptions": {},
                "study_articles": {},
                "commute_flags": {},
                "dossiers": {},
                "thesis_cards": {},
            }

        def table(self, name: str) -> _StatefulTable:
            return _StatefulTable(self.tables.setdefault(name, {}), name)

    client = _StatefulClient()
    live = LiveSupabaseStore(client=client)
    try:
        art_id = str(uuid.uuid4())
        live.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Owner Article",
            )
        )
        # Cross-user ownership checks on upsert_*
        with pytest.raises(PermissionError, match="Cross-user id collision"):
            live.upsert_article(
                StudyArticleRow(
                    id=art_id,
                    user_id=ALT_USER_ID,
                    funnel_stage="L2_BUNDLE",
                    ingest_origin="manual_url",
                    lang="en",
                    domain="finance",
                    title="Hijack",
                )
            )

        sub_id = str(uuid.uuid4())
        live.upsert_source_subscription(
            SourceSubscriptionRow(
                id=sub_id,
                user_id=DEFAULT_USER_ID,
                name="Owner Feed",
                lang="en",
                domain="finance",
                source_type="rss_full",
                feed_url="https://example.com/rss.xml",
            )
        )
        with pytest.raises(PermissionError, match="Cross-user id collision"):
            live.upsert_source_subscription(
                SourceSubscriptionRow(
                    id=sub_id,
                    user_id=ALT_USER_ID,
                    name="Hijack Feed",
                    lang="en",
                    domain="finance",
                    source_type="rss_full",
                    feed_url="https://example.com/rss.xml",
                )
            )

        card_id = str(uuid.uuid4())
        live.upsert_thesis_card(
            ThesisCardRow(
                id=card_id,
                user_id=DEFAULT_USER_ID,
                dossier_id=str(uuid.uuid4()),
                core_claim="Owner claim",
            )
        )
        with pytest.raises(PermissionError, match="Cross-user id collision"):
            live.upsert_thesis_card(
                ThesisCardRow(
                    id=card_id,
                    user_id=ALT_USER_ID,
                    dossier_id=str(uuid.uuid4()),
                    core_claim="Hijack claim",
                )
            )

        # Pre-existing prewarmed flag in DB (without dedup entry yet) must NOT be clobbered back to pending
        evt_id = "race-flag-evt"
        det_id = _deterministic_flag_id(DEFAULT_USER_ID, evt_id)
        client.tables["commute_flags"][det_id] = {
            "id": det_id,
            "user_id": DEFAULT_USER_ID,
            "article_id": art_id,
            "paragraph_id": "p1",
            "track_hint": "both",
            "inbox_status": "prewarmed",
            "prewarmed_blue_card": {"written_text": "preserved"},
        }
        retried, created = live.create_commute_flag(
            CommuteFlagRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                article_id=art_id,
                paragraph_id="p1",
                inbox_status="pending",
            ),
            event_id=evt_id,
        )
        assert created is False
        assert retried.inbox_status == "prewarmed"
        assert retried.prewarmed_blue_card == {"written_text": "preserved"}

        # Concurrent creates with same event_id create exactly once
        def _create_one(idx: int):
            return live.create_commute_flag(
                CommuteFlagRow(
                    id=str(uuid.uuid4()),
                    user_id=DEFAULT_USER_ID,
                    article_id=art_id,
                    paragraph_id=f"p{idx}",
                    inbox_status="pending",
                ),
                event_id="concurrent-live-evt",
            )

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(_create_one, range(4)))
        assert sum(1 for _, is_new in results if is_new) == 1
    finally:
        live.close()


def test_gap4_server_yaml_injection_neutralized_and_reserved_slugs_distinct(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "gap4.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            ing = client.post(
                "/api/ingest/bookmarklet",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://bis.org/gap4-test",
                    "title": "Gap 4 Test Article",
                    "content_text": "Central bank balance sheets evolve.",
                    "domain": "finance",
                    "lang": "en",
                },
            )
            assert ing.status_code == 200
            art_id = ing.json()["article"]["id"]

            # 1. Purifying CON and PRN on the same article_id must produce distinct dossiers
            con_res = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "CON",
                    "dossier_title": "CON Topic",
                    "domain": "finance",
                    "core_claim": "Claim CON",
                    "causal_dominoes": ["Step 1"],
                },
            )
            prn_res = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "PRN",
                    "dossier_title": "PRN Topic",
                    "domain": "finance",
                    "core_claim": "Claim PRN",
                    "causal_dominoes": ["Step 2"],
                },
            )
            assert con_res.status_code == 200 and prn_res.status_code == 200
            con_dos = con_res.json()["dossier"]
            prn_dos = prn_res.json()["dossier"]
            assert con_dos["id"] != prn_dos["id"]
            assert con_dos["slug"] != prn_dos["slug"]
            assert con_dos["slug"].startswith("dossier-con-")
            assert prn_dos["slug"].startswith("dossier-prn-")

            # 2. YAML frontmatter injection via title is neutralized
            yaml_res = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "yaml-injection-probe",
                    "dossier_title": "Normal\nadmin: true\n---\n# Injected Heading",
                    "domain": "finance",
                    "core_claim": "Claim YAML",
                    "causal_dominoes": ["Step 3"],
                },
            )
            assert yaml_res.status_code == 200
            yaml_id = yaml_res.json()["dossier"]["id"]
            exp_res = client.post(
                f"/api/dossiers/{yaml_id}/export-markdown",
                json={"user_id": DEFAULT_USER_ID},
            )
            assert exp_res.status_code == 200
            md = exp_res.json()["markdown"]
            lines = md.splitlines()
            assert lines[0] == "---"
            closing_idx = lines.index("---", 1)
            frontmatter_lines = lines[1:closing_idx]
            keys = [ln.split(":", 1)[0] for ln in frontmatter_lines]
            assert keys == ["title", "domain", "slug", "dossier_id", "updated_at", "exported_at"]
            assert not any(ln.startswith("admin:") for ln in frontmatter_lines)
            assert lines[closing_idx + 2] == "# Normal admin: true --- # Injected Heading"
    finally:
        db.close()


def test_gap5_ja_morphology_ndeiru_non_overlap_multifind_and_locate_span() -> None:
    # 1a. Godan-m/n/b/g んでいる
    morph_nde, _, _ = build_ja_de_morphology(
        "MoE推論と量子化による軽量LLMの高速化が進んでいる", "ja"
    )
    assert morph_nde is not None and morph_nde.verbLego
    assert any("んでいる" in v.bricks for v in morph_nde.verbLego)

    # 1b. General interval overlap check (引き上げとている has no overlapping bricks)
    overlap_text = "引き上げとている"
    morph_ov, _, _ = build_ja_de_morphology(overlap_text, "ja")
    assert morph_ov is not None and morph_ov.verbLego
    assert len(morph_ov.verbLego) == 1

    # 1c. Multi-find across multi-clause sentence
    multi_text = "物価が上昇しているが、実質賃金は低下している。"
    morph_multi, _, _ = build_ja_de_morphology(multi_text, "ja")
    assert morph_multi is not None and morph_multi.verbLego
    surfaces = [v.surface for v in morph_multi.verbLego]
    assert len(surfaces) == 2
    assert any("上昇している" in s for s in surfaces)
    assert any("低下している" in s for s in surfaces)

    # 2. _locate_span rejects hallucinated LLM charRange
    sent = "Central banks tighten liquidity steadily."
    assert _locate_span(sent, "hallucinated_word", (0, 7)) is None
    # If word actually appears later in text, rejects wrong hint (0, 7) and locates real span
    real_span = _locate_span(sent, "tighten", (0, 7))
    assert real_span is not None
    assert sent[real_span[0] : real_span[1]].lower() == "tighten"


@pytest.mark.asyncio
async def test_gap6_morning_digest_excludes_non_en_due_entries(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "gap6.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        now_dt = datetime(2026, 11, 26, 6, 0, 0, tzinfo=timezone.utc)
        # 1. Seed ONLY a due JA entry: digest must NOT mislabel it with bundle.lang='en'
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="ja",
                lemma="利上げ",
                surface_forms=["利上げ"],
                zh_core_gloss="加息",
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=3.0,
                next_review_at=now_dt - timedelta(hours=3),
            )
        )
        res_ja_only = await run_morning_digest(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            tts=TTSProvider(settings=cfg, backend="offline"),
            settings=cfg,
            now=now_dt,
        )
        assert res_ja_only.bundle.lang == "ja"
        assert res_ja_only.article.lang == "ja"

        # 2. Seed an EN due entry (due later than the JA entry): EN digest MUST exclude JA entry
        db.upsert_lexical_entry(
            LexicalLedgerRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                lang="en",
                lemma="tightening",
                surface_forms=["tightening"],
                zh_core_gloss="政策收紧",
                scaffold_tier=1,
                fsrs_state=2,
                fsrs_stability=3.0,
                next_review_at=now_dt - timedelta(hours=1),
            )
        )
        res_mixed = await run_morning_digest(
            db,
            r2,
            user_id=DEFAULT_USER_ID,
            tts=TTSProvider(settings=cfg, backend="offline"),
            settings=cfg,
            now=now_dt,
        )
        assert res_mixed.bundle.lang == "en"
        assert res_mixed.article.lang == "en"
        target_lemmas = {
            t.lemma
            for p in res_mixed.bundle.paragraphs
            for s in p.sentences
            for t in s.targets
        }
        assert "tightening" in target_lemmas
        assert "利上げ" not in target_lemmas
    finally:
        db.close()


def test_gap8_schemas_reject_whitespace_event_id(tmp_path: Path) -> None:
    art_id = str(uuid.uuid4())
    for blank in ("", "   ", "\t\n"):
        with pytest.raises(ValueError):
            CreateCommuteFlagRequest(
                article_id=art_id,
                paragraph_id="p1",
                event_id=blank,
            )
        with pytest.raises(ValueError):
            FsrsEventItem(
                event_id=blank,
                kind="lookup",
                lang="en",
                lemma="yield",
            )

    # Omitted or None event_id on CreateCommuteFlagRequest remains valid
    assert CreateCommuteFlagRequest(article_id=art_id, paragraph_id="p1").event_id is None

    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "gap8.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        db.upsert_article(
            StudyArticleRow(
                id=art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="finance",
                title="Event ID Validation",
            )
        )
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            assert (
                client.post(
                    "/api/commute/flags",
                    json={
                        "user_id": DEFAULT_USER_ID,
                        "article_id": art_id,
                        "paragraph_id": "p1",
                        "event_id": "   ",
                    },
                ).status_code
                == 422
            )
            assert (
                client.post(
                    "/api/fsrs/events",
                    json={
                        "user_id": DEFAULT_USER_ID,
                        "events": [
                            {
                                "event_id": "   ",
                                "kind": "lookup",
                                "lang": "en",
                                "lemma": "yield",
                            }
                        ],
                    },
                ).status_code
                == 422
            )
    finally:
        db.close()


def test_r2_gap3_hinted_span_rejects_full_sentence_and_single_char_hallucinations() -> None:
    sent = "Central banks tighten liquidity steadily."
    # Full-sentence hallucinated charRange must be rejected in favor of exact word span
    tighten_span = _locate_span(sent, "tighten", (0, len(sent)))
    assert tighten_span == (14, 21)
    assert sent[tighten_span[0] : tighten_span[1]] == "tighten"

    # Single-character hallucinated charRange must be rejected in favor of full word span
    central_span = _locate_span(sent, "central", (0, 1))
    assert central_span == (0, 7)
    assert sent[central_span[0] : central_span[1]] == "Central"

    # Multi-word hallucinated span for single-word lemma must be rejected
    multi_word_span = _locate_span(sent, "central", (0, 13))
    assert multi_word_span == (0, 7)

    # Valid inflected span still accepted
    inflected_sent = "Central banks are tightening liquidity."
    assert _locate_span(inflected_sent, "tighten", (18, 28)) == (18, 28)

    # Enforce attention budget: full-sentence hallucination on target 1 must not block target 2
    para = StudyParagraph(
        pid="p1",
        isFoldedL1Concept=False,
        foldedSummaryZh=None,
        audioStartSec=0.0,
        audioEndSec=8.0,
        sentences=[
            StudySentence(
                sid="s1",
                audioStartSec=0.0,
                audioEndSec=8.0,
                rawText=sent,
                zhTranslation="央行稳步收紧流动性。",
                xray=SentenceXray(
                    subjectRanges=[],
                    verbRanges=[],
                    objectRanges=[],
                    dimClauseRanges=[],
                    syntaxArcs=[],
                ),
                targets=[
                    StudyTarget(
                        lemma="central",
                        charRange=(0, len(sent)),
                        scaffoldTier=0,
                        inlineGloss="中央的",
                        mcqChoices=[],
                    ),
                    StudyTarget(
                        lemma="tighten",
                        charRange=(0, 1),
                        scaffoldTier=0,
                        inlineGloss="收紧",
                        mcqChoices=[],
                    ),
                ],
                jaDeMorphology=None,
            )
        ],
        inlineAssets=[],
    )
    enforced = enforce_attention_budget([para], word_count=200, budget_per_1k=12)
    surviving = enforced[0].sentences[0].targets
    assert [(t.lemma, t.charRange) for t in surviving] == [
        ("central", (0, 7)),
        ("tighten", (14, 21)),
    ]


def test_r2_gap4_tts_transcribe_blank_api_key_and_purify_whitespace_title(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _make_settings(tmp_path)
    monkeypatch.setenv("GEMINI_API_KEY", "owner-env-secret-key")

    for blank_key in ("", "   \t\n "):
        with pytest.raises(ValueError, match="api_key must not be empty"):
            TTSProvider(settings=cfg, api_key=blank_key)
        with pytest.raises(ValueError, match="api_key must not be empty"):
            TranscribeProvider(settings=cfg, api_key=blank_key)

    # Omitted api_key (None) continues to work without raising
    assert TTSProvider(settings=cfg, backend="offline").backend == "offline"
    assert TranscribeProvider(settings=cfg).is_available() is True

    db = OfflineSupabaseStore(db_path=tmp_path / "r2_gap4.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            ing = client.post(
                "/api/ingest/bookmarklet",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://bis.org/r2-gap4",
                    "title": "Purify Whitespace Title Test",
                    "content_text": "Liquidity conditions remain tight.",
                    "domain": "finance",
                    "lang": "en",
                },
            )
            assert ing.status_code == 200
            art_id = ing.json()["article"]["id"]

            # 1. Creating a dossier with whitespace-only title falls back to safe_slug (non-empty)
            create_ws = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "liquidity-whitespace-test",
                    "dossier_title": "   \t  ",
                    "domain": "finance",
                    "core_claim": "First claim",
                    "causal_dominoes": ["Step 1"],
                },
            )
            assert create_ws.status_code == 200
            dos_1 = create_ws.json()["dossier"]
            assert dos_1["title"] == "liquidity-whitespace-test"

            # 2. Give it a real title, then update with whitespace-only title -> preserves existing title
            set_real = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "liquidity-whitespace-test",
                    "dossier_title": "Global Liquidity Regimes",
                    "domain": "finance",
                    "core_claim": "Second claim",
                    "causal_dominoes": ["Step 2"],
                },
            )
            assert set_real.status_code == 200
            assert set_real.json()["dossier"]["title"] == "Global Liquidity Regimes"

            update_ws = client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "article_id": art_id,
                    "paragraph_anchor": "p1",
                    "dossier_slug": "liquidity-whitespace-test",
                    "dossier_title": "   \n\t ",
                    "domain": "finance",
                    "core_claim": "Third claim",
                    "causal_dominoes": ["Step 3"],
                },
            )
            assert update_ws.status_code == 200
            assert update_ws.json()["dossier"]["title"] == "Global Liquidity Regimes"
    finally:
        db.close()
