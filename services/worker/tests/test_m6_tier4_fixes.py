"""Behavior-based regression unit tests covering M6 Tier 4 fixes and Tier 3 Caveat #1."""

from __future__ import annotations

import json
from pathlib import Path
import uuid

from fastapi.testclient import TestClient
import jsonschema
import pytest

from config import DEFAULT_USER_ID, REPO_ROOT, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from pipelines.ingest_funnel import (
    ingest_bookmarklet,
    ingest_url,
    run_ingest_pipeline,
)
from pipelines.sla_annotator import build_ja_de_morphology
from providers.antigravity_provider import AntigravityProvider
from providers.gemini_api_provider import GeminiAPIProvider
from providers.storage_r2 import LocalR2Store
from schemas import StudyBundle
from server import _sanitize_dossier_slug, create_app

SCHEMA_PATH = REPO_ROOT / "packages" / "contracts" / "study-bundle.schema.json"
ALT_USER_ID = "00000000-0000-0000-0000-000000000002"


def _make_settings(tmp_path: Path) -> WorkerSettings:
    return WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "local"),
        vault_export_dir=str(tmp_path / "vault_export"),
    )


def _validate_bundle_schema(bundle: StudyBundle) -> dict:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    payload = bundle.model_dump(mode="json", by_alias=True)
    StudyBundle.model_validate(payload)
    jsonschema.Draft202012Validator(schema).validate(payload)
    return payload


def test_antigravity_provider_owner_guard_and_user_id_validation(tmp_path: Path) -> None:
    cfg = _make_settings(tmp_path)

    ag_default = AntigravityProvider(settings=cfg)
    assert ag_default.user_id == DEFAULT_USER_ID

    ag_owner = AntigravityProvider(settings=cfg, user_id=f"  {DEFAULT_USER_ID.upper()}  ")
    assert ag_owner.user_id == DEFAULT_USER_ID.upper()

    for blank_uid in ("", "   \t\n "):
        with pytest.raises(ValueError, match="user_id must not be empty"):
            AntigravityProvider(settings=cfg, user_id=blank_uid)

    with pytest.raises(PermissionError, match="owner user_id"):
        AntigravityProvider(settings=cfg, user_id=ALT_USER_ID)

    # Custom settings owner is respected while other tenants are rejected
    custom_cfg = WorkerSettings(
        _env_file=None,
        offline_mode="true",
        local_data_dir=str(tmp_path / "custom"),
        user_id=ALT_USER_ID,
    )
    ag_custom = AntigravityProvider(settings=custom_cfg, user_id=ALT_USER_ID)
    assert ag_custom.user_id == ALT_USER_ID
    with pytest.raises(PermissionError):
        AntigravityProvider(settings=custom_cfg, user_id=DEFAULT_USER_ID)

    # Deprecated Gemini model-prefix rejection stays scoped to GeminiAPIProvider
    ag_remote = AntigravityProvider(
        settings=cfg,
        mode="remote",
        agent_name="antigravity-preview-09-2026",
        model="gemini-2.5-flash",
    )
    assert ag_remote.agent_name == "antigravity-preview-09-2026"
    with pytest.raises(ValueError, match="Deprecated Gemini model"):
        GeminiAPIProvider(settings=cfg, model="gemini-2.5-flash", api_key="test-key")


@pytest.mark.asyncio
async def test_ja_de_morphology_patterns_and_offline_finance_relay_ingest(
    tmp_path: Path,
) -> None:
    # Direct JA headline verb/suru-verb pattern coverage
    for sample_text in (
        "日銀、追加利上げと円キャリー巻き戻しを検討",
        "疎なMoEモデルの負荷分散が推論コストを40%削減",
        "政府は重要半導体の輸出規制を公表した",
        "日銀は追加利上げを丁寧に検討している",
    ):
        morph, kana, _ = build_ja_de_morphology(sample_text, "ja")
        assert morph is not None
        assert morph.verbLego is not None and len(morph.verbLego) >= 1
        assert len(kana) >= 1
        seen_surfaces: set[str] = set()
        for lego in morph.verbLego:
            assert lego.surface.strip()
            assert lego.meaningZh.strip()
            assert len(lego.bricks) >= 2
            assert all(b.strip() for b in lego.bricks)
            assert lego.surface not in seen_surfaces
            seen_surfaces.add(lego.surface)

    # Prioritized pattern check (つつある appears first)
    prio_morph, _, _ = build_ja_de_morphology(
        "日銀、追加利上げの環境整いつつあると認識し円キャリー巻き戻しを検討", "ja"
    )
    assert prio_morph is not None and prio_morph.verbLego
    assert "つつある" in prio_morph.verbLego[0].bricks

    # German subjunctive/past auxiliaries in _DE_AUX_WORDS
    for de_sent in (
        "Die Notenbank hätte angesichts der Inflation die Zinsen erhöht",
        "Eine Zinswende könnte die Anleiherenditen deutlich stabilisieren",
        "Die Zentralbank würde den Leitzins schrittweise senken",
    ):
        de_morph, _, phonemes = build_ja_de_morphology(de_sent, "de")
        assert de_morph is not None
        assert de_morph.satzklammerArc is not None
        arc = de_morph.satzklammerArc
        assert 0 <= arc.auxRange[0] < arc.auxRange[1] < arc.verbEndRange[0] < arc.verbEndRange[1] <= len(de_sent)
        assert len(phonemes) >= 1

    # Full offline ingest produces valid clustered jaAtomic.verbLego and deAtomic.satzklammerArc
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "ingest.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        res = await run_ingest_pipeline(db, r2, user_id=DEFAULT_USER_ID, max_l2=3, settings=cfg)
        assert res.l2_count >= 1
        l2_articles = [
            a
            for a in db.list_articles(DEFAULT_USER_ID, limit=50)
            if a.funnel_stage == "L2_BUNDLE" and a.r2_bundle_key
        ]
        found_ja_verb = False
        found_de_arc = False
        for art in l2_articles:
            bundle = StudyBundle.model_validate(r2.get_json(art.r2_bundle_key))
            _validate_bundle_schema(bundle)
            relay = bundle.triLingualRelayAttach
            if relay is None:
                continue
            if relay.jaAtomic and relay.jaAtomic.verbLego:
                assert all(len(v.bricks) >= 2 and v.surface and v.meaningZh for v in relay.jaAtomic.verbLego)
                found_ja_verb = True
            if relay.deAtomic and relay.deAtomic.satzklammerArc:
                arc = relay.deAtomic.satzklammerArc
                assert (
                    0
                    <= arc.auxRange[0]
                    < arc.auxRange[1]
                    < arc.verbEndRange[0]
                    < arc.verbEndRange[1]
                    <= len(relay.deAtomic.headline)
                )
                found_de_arc = True
        assert found_ja_verb is True
        assert found_de_arc is True
    finally:
        db.close()


@pytest.mark.asyncio
async def test_standalone_ja_de_bookmarklet_and_url_populate_trilingual_relay(
    tmp_path: Path,
) -> None:
    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "standalone.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        ja_res = await ingest_bookmarklet(
            db,
            r2,
            url="https://zenn.dev/ai-infra/articles/moe-load-balancing",
            user_id=DEFAULT_USER_ID,
            title="疎なMoEモデルの負荷分散が推論コストを40%削減",
            content_text="補助損失によるトークンルーティングの均等化がGPU稼働率を引き上げる。",
            domain="ai",
            lang="ja",
            settings=cfg,
        )
        _validate_bundle_schema(ja_res.bundle)
        assert ja_res.bundle.triLingualRelayAttach is not None
        assert ja_res.bundle.triLingualRelayAttach.jaAtomic is not None
        ja_atomic = ja_res.bundle.triLingualRelayAttach.jaAtomic
        assert len(ja_atomic.bunsetsuTokens) >= 1
        assert len(ja_atomic.verbLego) >= 1
        assert ja_res.bundle.audioTrack is not None
        assert 0.0 <= ja_atomic.audioStartSec <= ja_atomic.audioEndSec <= ja_res.bundle.audioTrack.durationSec

        de_res = await ingest_bookmarklet(
            db,
            r2,
            url="https://www.heise.de/news/MoE-Inferenz-Effizienz-2026.html",
            user_id=DEFAULT_USER_ID,
            title="Sparsame MoE-Architekturen senken Inferenzkosten drastisch",
            content_text="Dynamisches Token-Routing reduziert den Speicherbedarf im Rechenzentrum.",
            domain="ai",
            lang="de",
            settings=cfg,
        )
        _validate_bundle_schema(de_res.bundle)
        assert de_res.bundle.triLingualRelayAttach is not None
        assert de_res.bundle.triLingualRelayAttach.deAtomic is not None
        de_atomic = de_res.bundle.triLingualRelayAttach.deAtomic
        assert len(de_atomic.compoundSplits) >= 1
        assert de_res.bundle.audioTrack is not None
        assert 0.0 <= de_atomic.audioStartSec <= de_atomic.audioEndSec <= de_res.bundle.audioTrack.durationSec

        ja_url_res = await ingest_url(
            db,
            r2,
            url="https://www.boj.or.jp/announcements/rate-hike.htm",
            user_id=DEFAULT_USER_ID,
            domain="finance",
            lang="ja",
            title="日銀、追加利上げの環境整いつつあると認識",
            settings=cfg,
        )
        _validate_bundle_schema(ja_url_res.bundle)
        assert ja_url_res.bundle.triLingualRelayAttach is not None
        assert ja_url_res.bundle.triLingualRelayAttach.jaAtomic is not None

        en_res = await ingest_bookmarklet(
            db,
            r2,
            url="https://arxiv.org/abs/2611.99999",
            user_id=DEFAULT_USER_ID,
            title="Sparse MoE Load Balancing Cuts Inference Cost 40%",
            content_text="Auxiliary load balancing keeps token routing balanced across expert shards.",
            domain="ai",
            lang="en",
            settings=cfg,
        )
        _validate_bundle_schema(en_res.bundle)
        assert en_res.bundle.triLingualRelayAttach is None
    finally:
        db.close()


def test_sanitize_dossier_slug_and_export_remap_windows_reserved_names(
    tmp_path: Path,
) -> None:
    # Existing valid & traversal slugs remain unchanged
    assert _sanitize_dossier_slug("yen-carry-unwind") == "yen-carry-unwind"
    assert _sanitize_dossier_slug("macro_rates-2026") == "macro_rates-2026"
    assert _sanitize_dossier_slug("../../outside_escape") == "outside_escape"

    # Windows reserved device names remap safely and distinctly to dossier-<name>-<seed>
    for reserved in ("CON", "con", "PRN", "aux", "NUL", "com1", "COM9", "lpt1", "LPT9"):
        sanitized = _sanitize_dossier_slug(reserved, fallback_seed="abcd1234-ef56")
        assert sanitized == f"dossier-{reserved.lower()}-abcd1234"

    cfg = _make_settings(tmp_path)
    db = OfflineSupabaseStore(db_path=tmp_path / "vault.db")
    r2 = LocalR2Store(tmp_path / "r2")
    try:
        app = create_app(settings=cfg, db=db, r2=r2)
        with TestClient(app) as client:
            ing = client.post(
                "/api/ingest/bookmarklet",
                json={
                    "user_id": DEFAULT_USER_ID,
                    "url": "https://bis.org/reserved-slug-test",
                    "title": "Reserved Slug Dossier Test",
                    "content_text": "Central bank balance sheets adjust gradually.",
                    "domain": "finance",
                    "lang": "en",
                },
            )
            assert ing.status_code == 200
            art_id = ing.json()["article"]["id"]

            for reserved_slug in ("CON", "nul", "LPT1"):
                pur = client.post(
                    "/api/dossiers/purify",
                    json={
                        "user_id": DEFAULT_USER_ID,
                        "article_id": art_id,
                        "paragraph_anchor": "p1",
                        "dossier_slug": reserved_slug,
                        "dossier_title": f"Dossier {reserved_slug}",
                        "domain": "finance",
                        "core_claim": "Balance sheet runoff tightens reserves.",
                        "causal_dominoes": ["QT continues", "Reserves decline"],
                        "counter_steelman": "ON RRP absorbs reserve drain.",
                        "key_foreign_expressions": ["balance sheet"],
                    },
                )
                assert pur.status_code == 200, pur.text
                dossier = pur.json()["dossier"]
                assert dossier["slug"].startswith("dossier-")

                exp = client.post(
                    f"/api/dossiers/{dossier['id']}/export-markdown",
                    json={"user_id": DEFAULT_USER_ID},
                )
                assert exp.status_code == 200, exp.text
                out_path = Path(exp.json()["file_path"])
                assert out_path.is_file()
                assert out_path.stem.startswith("dossier-")
                assert out_path.resolve().is_relative_to(cfg.resolved_vault_export_dir.resolve())
    finally:
        db.close()
