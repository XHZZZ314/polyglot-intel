"""Tier 3 pairwise cross-feature combination tests covering F01–F23 (>= 2 tests per feature)."""

from __future__ import annotations

import base64
import copy
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import (
    ALT_USER_ID,
    CURRENT_GEMINI_MODELS,
    DEFAULT_USER_ID,
    DEPRECATED_GEMINI_MODELS,
    FORBIDDEN_CUDA_PACKAGES,
    REQUIRED_TABLES,
    VALID_DOMAINS,
    count_digest_words,
    get_canonical_study_bundle,
    get_sample_trilingual_articles,
)
from harness.target_adapter import (
    get_api_backing_adapters,
    get_api_client,
    get_compliance_scanner,
    get_config_adapter,
    get_contract_path,
    get_dashboard_adapter,
    get_digest_adapter,
    get_exporter_adapter,
    get_fsrs_adapter,
    get_ingest_adapter,
    get_llm_adapter,
    get_magazine_adapter,
    get_pdf_adapter,
    get_prewarmer_adapter,
    get_pyproject_path,
    get_r2_adapter,
    get_sla_adapter,
    get_supabase_adapter,
    get_transcribe_adapter,
    get_tts_adapter,
    inspect_sql_ddl,
    parse_env_file,
    repo_root,
    resolve_client_node_modules,
    resolve_subsystem,
    trigger_pipeline_and_wait,
    validate_study_bundle,
)


def _run_ts_probe(
    target_ts: Path,
    entry_body: str,
    tmp_path: Path,
    env_extra: dict[str, str] | None = None,
) -> dict[str, Any]:
    node_bin = shutil.which("node")
    assert node_bin is not None, "node executable is required to run TypeScript E2E probes"

    esbuild_dir, node_paths = resolve_client_node_modules(target_ts)

    target_contracts = (
        target_ts.parents[4] / "packages" / "contracts" / "types.ts"
        if len(target_ts.parents) > 4
        else Path("__nonexistent__")
    )
    fallback_contracts = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "types.ts"
    contracts_ts = target_contracts if target_contracts.is_file() else fallback_contracts
    assert contracts_ts.is_file(), f"contracts types.ts not found: {contracts_ts}"

    probe_dir = tmp_path / f"ts_probe_{uuid.uuid4().hex[:8]}"
    probe_dir.mkdir(parents=True, exist_ok=True)
    runner_cjs = probe_dir / "runner.cjs"
    entry_ts = probe_dir / "entry.ts"
    entry_ts.write_text(entry_body, encoding="utf-8")

    runner_code = """
const fs = require("fs");
const path = require("path");
const esbuild = require(process.env.PROBE_ESBUILD_DIR);

const entryBody = fs.readFileSync(process.env.PROBE_ENTRY_TS, "utf8");
const resolveDir = process.env.PROBE_RESOLVE_DIR;
const contractsTs = process.env.PROBE_CONTRACTS_TS;
const nodePaths = JSON.parse(process.env.PROBE_NODE_PATHS || "[]");

const stubPlugin = {
  name: "polyglot-e2e-stubs",
  setup(build) {
    build.onResolve({ filter: /^@polyglot-intel\\/contracts$/ }, () => ({
      path: contractsTs,
    }));
    build.onResolve({ filter: /^\\.\\/supabase$/ }, (args) => {
      const candidate = path.resolve(args.resolveDir, "supabase.ts");
      if (fs.existsSync(candidate)) return undefined;
      return { path: "virtual-supabase", namespace: "polyglot-stub" };
    });
    build.onResolve({ filter: /^\\.\\/api$/ }, (args) => {
      const candidate = path.resolve(args.resolveDir, "api.ts");
      if (fs.existsSync(candidate)) return undefined;
      return { path: "virtual-api", namespace: "polyglot-stub" };
    });
    build.onResolve({ filter: /^@capacitor\\/(core|filesystem|haptics)$/ }, (args) => {
      for (const np of nodePaths) {
        const candidate = path.join(np, args.path);
        if (fs.existsSync(candidate)) return undefined;
      }
      return { path: args.path, namespace: "polyglot-stub" };
    });
    build.onLoad({ filter: /.*/, namespace: "polyglot-stub" }, (args) => {
      if (args.path === "virtual-supabase") {
        return {
          contents: 'export const USER_ID = "00000000-0000-0000-0000-000000000001";',
          loader: "ts",
        };
      }
      if (args.path === "virtual-api") {
        return {
          contents: 'export async function exportDossierMarkdownApi() { throw new Error("offline"); }',
          loader: "ts",
        };
      }
      if (args.path === "@capacitor/core") {
        return {
          contents: 'export const Capacitor = { isNativePlatform: () => false }; export function registerPlugin(n) { return { __plugin: n }; }',
          loader: "ts",
        };
      }
      if (args.path === "@capacitor/filesystem") {
        return {
          contents: 'export const Directory = { Data: "DATA" }; export const Encoding = { UTF8: "utf8" }; export const Filesystem = {};',
          loader: "ts",
        };
      }
      if (args.path === "@capacitor/haptics") {
        return {
          contents: 'export const ImpactStyle = { Light: "LIGHT" }; export const Haptics = { impact: async () => {} };',
          loader: "ts",
        };
      }
      return { contents: "", loader: "ts" };
    });
  },
};

(async () => {
  const result = await esbuild.build({
    stdin: {
      contents: entryBody,
      resolveDir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    define: { "import.meta.env": "{}" },
    nodePaths,
    plugins: [stubPlugin],
  });
  const code = result.outputFiles[0].text;
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", code);
  fn(mod.exports, require, mod, path.join(resolveDir, "__probe__.cjs"), resolveDir);
  const out = await mod.exports.default();
  process.stdout.write(JSON.stringify(out));
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
"""
    runner_cjs.write_text(runner_code, encoding="utf-8")

    env = dict(os.environ)
    env["PROBE_ESBUILD_DIR"] = str(esbuild_dir)
    env["PROBE_ENTRY_TS"] = str(entry_ts)
    env["PROBE_RESOLVE_DIR"] = str(target_ts.parent)
    env["PROBE_CONTRACTS_TS"] = str(contracts_ts)
    env["PROBE_NODE_PATHS"] = json.dumps(node_paths)
    if env_extra:
        env.update(env_extra)

    proc = subprocess.run(
        [node_bin, str(runner_cjs)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, f"TS probe failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    return json.loads(proc.stdout)


def _seed_l2_article_via_api(
    api_client: Any,
    user_id: str,
    *,
    title: str = "Yield Curve Shift",
    domain: str = "finance",
    lang: str = "en",
    url: str = "https://www.bis.org/publ/qtrpdf/t3_seed.htm",
    content_text: str = "As domestic wage pressures entrench services inflation, central banks normalize policy rates.",
) -> tuple[dict[str, Any], dict[str, Any]]:
    res = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": user_id,
            "url": url,
            "title": title,
            "content_text": content_text,
            "domain": domain,
            "lang": lang,
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    return body["article"], body["bundle"]


# ---------------------------------------------------------------------------
# 1. Ingest -> SLA -> Opus -> R2 -> Bundle & Media API
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F01")
@pytest.mark.feature("F04")
@pytest.mark.feature("F07")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F15")
def test_tier3_ingest_sla_opus_r2_bundle_api(
    isolated_state: Any,
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
) -> None:
    uid = str(uuid.uuid4())
    sla = get_sla_adapter()
    sla_out = sla.annotate_article(
        [
            "As domestic wage pressures entrench services inflation, sovereign yields normalize.",
            "Higher Japanese government bond yields compress cross-border carry spreads.",
        ],
        "en",
        "finance",
        {},
        {},
    )
    assert 1 <= sla_out["target_count"] <= 12
    for para in sla_out["paragraphs"]:
        assert sum(len(s["targets"]) for s in para["sentences"]) <= 3
    patched_bundle = copy.deepcopy(sample_study_bundle)
    patched_bundle["paragraphs"] = sla_out["paragraphs"]
    assert validate_study_bundle(patched_bundle) == []

    _, ingest_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-ingest", {"user_id": uid, "max_l2": 2}
    )
    assert ingest_body["l2_count"] == 2
    articles = api_client.get(
        "/api/articles", params={"user_id": uid, "funnel_stage": "L2_BUNDLE"}
    ).json()["articles"]
    assert len(articles) == 2
    art = articles[0]

    assert art["r2_bundle_key"]
    assert art["r2_audio_key"] and art["r2_audio_key"].endswith(".opus")

    bundle_res = api_client.get(f"/api/articles/{art['id']}/bundle", params={"user_id": uid})
    assert bundle_res.status_code == 200
    bundle = bundle_res.json()
    assert bundle["articleId"] == art["id"]
    assert validate_study_bundle(bundle) == []

    media_res = api_client.get(
        f"/api/media/{bundle['audioTrack']['r2Key']}", params={"user_id": uid}
    )
    assert media_res.status_code == 200
    assert media_res.content.startswith(b"OggS")
    assert b"OpusHead" in media_res.content[:128]


# ---------------------------------------------------------------------------
# 2. Offline Magazine -> Outbox -> FSRS Events Idempotency
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F09")
@pytest.mark.feature("F15")
@pytest.mark.feature("F16")
def test_tier3_offline_magazine_outbox_fsrs_idempotency(
    api_client: Any,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    art, bundle = _seed_l2_article_via_api(api_client, uid, title="Magazine Outbox Test")
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    events = [
        {"event_id": f"evt-pass-{uid[:8]}", "kind": "paragraph_pass", "lang": "en", "lemma": "entrench"},
        {"event_id": f"evt-lkp-{uid[:8]}", "kind": "lookup", "lang": "en", "lemma": "disinflation"},
        {"event_id": f"evt-slash-{uid[:8]}", "kind": "slash_mastered", "lang": "en", "lemma": "normalization"},
    ]

    if isinstance(mag, Path):
        ts_events = [
            {
                "id": f"outbox-{i}",
                "type": "fsrs_event",
                "createdAt": "2026-11-26T08:00:00Z",
                "payload": ev,
            }
            for i, ev in enumerate(events)
        ]
        probe = _run_ts_probe(
            mag,
            """
import {
  MemoryMagazineBackend,
  enqueueOutboxEvent,
  listOutboxEvents,
  syncMagazine,
  readLocalBundle,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  const bundlesById: Record<string, any> = {};
  bundlesById[cfg.article.id] = cfg.bundle;
  await syncMagazine([cfg.article], { bundlesById, backend });
  const local = await readLocalBundle(cfg.article.id, backend);
  for (const ev of cfg.events) {
    await enqueueOutboxEvent(ev, backend);
    await enqueueOutboxEvent(ev, backend);
  }
  const queued = await listOutboxEvents(backend);
  return { localTitle: local?.title || null, queuedCount: queued.length };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"article": art, "bundle": bundle, "events": ts_events})},
        )
        assert probe["localTitle"] == art["title"]
        assert probe["queuedCount"] == 3
    else:
        mag.sync_magazine([art], {art["id"]: bundle})
        assert (mag.magazine_dir / art["id"] / "bundle.v1.json").is_file()
        for ev in events:
            mag.enqueue_outbox_event(ev)
        assert len(json.loads(mag.outbox_path.read_text(encoding="utf-8"))) == 3

    first = api_client.post("/api/fsrs/events", json={"user_id": uid, "events": events})
    assert first.status_code == 200
    body1 = first.json()
    assert body1["applied"] == 3
    assert body1["skipped_duplicates"] == 0
    by_lemma = {item["lemma"]: item for item in body1["updated_items"]}
    assert by_lemma["normalization"]["scaffold_tier"] == 3
    assert by_lemma["normalization"]["fsrs_stability"] == pytest.approx(365.0)
    assert by_lemma["disinflation"]["lapses"] == 1

    second = api_client.post("/api/fsrs/events", json={"user_id": uid, "events": events})
    assert second.status_code == 200
    body2 = second.json()
    assert body2["applied"] == 0
    assert body2["skipped_duplicates"] == 3


# ---------------------------------------------------------------------------
# 3. Commute Flag + 10s Voice Memo -> Transcribe -> Prewarmer -> Workbench
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F08")
@pytest.mark.feature("F14")
@pytest.mark.feature("F15")
@pytest.mark.feature("F17")
@pytest.mark.feature("F18")
def test_tier3_flag_memo_transcribe_prewarmer_workbench(
    api_client: Any,
) -> None:
    uid = str(uuid.uuid4())
    art, _ = _seed_l2_article_via_api(api_client, uid, title="Flag Prewarmer Bridge")

    tts = get_tts_adapter()
    memo_audio = tts.synthesize_single("Compare this against last month dot plot.", lang="en").opus_bytes
    memo_b64 = base64.b64encode(memo_audio).decode("ascii")

    flag_res = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": uid,
            "event_id": f"flag-memo-{uid[:8]}",
            "article_id": art["id"],
            "paragraph_id": "p1",
            "selected_text": "entrench services inflation",
            "audio_sec": 12.4,
            "track_hint": "both",
            "voice_memo_base64": memo_b64,
        },
    )
    assert flag_res.status_code == 200
    flag = flag_res.json()["flag"]
    memo_key = flag["voice_memo_r2_key"]
    assert memo_key and memo_key.endswith(".opus")
    assert api_client.get(f"/api/media/{memo_key}", params={"user_id": uid}).status_code == 200

    _, pre_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": uid}
    )
    assert flag["id"] in pre_body["flag_ids"]

    inbox = api_client.get(
        "/api/commute/inbox", params={"user_id": uid, "inbox_status": "prewarmed"}
    ).json()["flags"]
    warmed = next(f for f in inbox if f["id"] == flag["id"])
    assert warmed["voice_memo_transcript"] and warmed["voice_memo_transcript"].strip()
    assert warmed["prewarmed_blue_card"] is not None
    assert warmed["prewarmed_gold_card"] is not None
    assert api_client.get(f"/api/media/{memo_key}", params={"user_id": uid}).status_code == 404

    ta = api_client.post(
        "/api/workbench/track-a",
        json={"user_id": uid, "article_id": art["id"], "selected_text": "entrench services inflation", "lang": "en"},
    )
    assert ta.status_code == 200
    assert ta.json()["spoken_text"].strip()

    tb = api_client.post(
        "/api/workbench/track-b",
        json={
            "user_id": uid,
            "article_id": art["id"],
            "domain": "finance",
            "chip_type": "transmission_path",
            "question": "How does BOJ normalization transmit to tech multiples?",
        },
    )
    assert tb.status_code == 200
    assert len(tb.json()["causal_points"]) >= 1
    assert tb.json()["steelman_counter"].strip()


# ---------------------------------------------------------------------------
# 4. Purify -> Dossier + Thesis Card -> Markdown Vault Export -> FSRS Thesis Review
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F05")
@pytest.mark.feature("F09")
@pytest.mark.feature("F18")
@pytest.mark.feature("F19")
def test_tier3_purify_dossier_thesis_card_vault_export_fsrs(
    api_client: Any,
) -> None:
    uid = str(uuid.uuid4())
    art, _ = _seed_l2_article_via_api(api_client, uid, title="Purify Vault FSRS")

    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "article_id": art["id"],
            "paragraph_anchor": "p1",
            "dossier_slug": f"rates-vault-{uid[:8]}",
            "dossier_title": "Rates & Duration Vault",
            "domain": "finance",
            "core_claim": "Higher JGB yields tighten global duration liquidity.",
            "causal_dominoes": ["Wage stickiness", "BOJ taper", "Carry unwind"],
            "counter_steelman": "FX-hedged flows buffer tech multiples.",
            "key_foreign_expressions": ["追加利上げ"],
            "lemmas": [{"lang": "en", "lemma": "entrench", "zh_core_gloss": "使根深蒂固"}],
        },
    )
    assert purify.status_code == 200
    purified = purify.json()
    did = purified["dossier"]["id"]
    tc_id = purified["thesis_card"]["id"]
    initial_s = purified["thesis_card"]["fsrs_stability"]

    export = api_client.post(
        f"/api/dossiers/{did}/export-markdown", json={"user_id": uid}
    )
    assert export.status_code == 200
    exp_body = export.json()
    assert f"[[{art['id']}#p1]]" in exp_body["markdown"]
    assert Path(exp_body["file_path"]).is_file()

    fsrs_res = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {"event_id": f"tc-rev-{uid[:8]}", "kind": "thesis_review", "thesis_card_id": tc_id, "rating": 4}
            ],
        },
    )
    assert fsrs_res.status_code == 200
    assert fsrs_res.json()["applied"] == 1

    dossiers = api_client.get("/api/dossiers", params={"user_id": uid}).json()
    saved_tc = next(c for c in dossiers["thesis_cards"] if c["id"] == tc_id)
    assert saved_tc["fsrs_stability"] > initial_s
    assert saved_tc["exported_md_at"] is not None


# ---------------------------------------------------------------------------
# 5. CPU PDF Cleaner -> .webp + R2 -> Inline Peek StudyBundle -> API
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F04")
@pytest.mark.feature("F12")
@pytest.mark.feature("F15")
@pytest.mark.feature("F17")
def test_tier3_cpu_pdf_webp_r2_inline_peek_bundle(
    api_client: Any,
    sample_study_bundle: dict[str, Any],
) -> None:
    uid = str(uuid.uuid4())
    pdf = get_pdf_adapter()
    aid = str(uuid.uuid4())
    cleaned = pdf.clean_pdf(b"%PDF-1.7\n%CPU Docling test\n", article_id=aid, user_id=uid)
    assert cleaned["cpu_only"] is True
    fig = next(a for a in cleaned["inlineAssets"] if a["kind"] == "figure")
    assert fig["r2ImageKey"].startswith(f"users/{uid}/")
    assert fig["r2ImageKey"].endswith(".webp")
    bundle_check = copy.deepcopy(sample_study_bundle)
    bundle_check["articleId"] = aid
    bundle_check["sourceMeta"]["hasLocalPdf"] = True
    bundle_check["paragraphs"][0]["inlineAssets"] = cleaned["inlineAssets"]
    assert validate_study_bundle(bundle_check) == []

    resp = api_client.post(
        "/api/ingest/pdf",
        files={"file": ("cpu_report.pdf", b"%PDF-1.7\n%Docling CPU\n", "application/pdf")},
        data={"user_id": uid, "domain": "ai", "title": "CPU PDF Inline Peek"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["article"]["ingest_origin"] == "manual_pdf"
    assert body["article"]["is_pinned"] is True
    assert body["bundle"]["sourceMeta"]["hasLocalPdf"] is True
    assert validate_study_bundle(body["bundle"]) == []


# ---------------------------------------------------------------------------
# 6. Morning Digest -> Due FSRS Words -> Unclicked Good vs Clicked Again
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F09")
@pytest.mark.feature("F10")
@pytest.mark.feature("F13")
def test_tier3_morning_digest_due_fsrs_unclicked_vs_clicked(
    isolated_state: Any,
    api_client: Any,
) -> None:
    uid = str(uuid.uuid4())
    due_lemmas = [f"anchor{i}" for i in range(10)]
    sb, r2 = get_api_backing_adapters(isolated_state)
    digest = get_digest_adapter(supabase=sb, r2=r2)
    now_dt = dt.datetime(2026, 11, 26, 7, 0, tzinfo=dt.timezone.utc)
    now_iso = now_dt.isoformat().replace("+00:00", "Z")
    due_iso = (now_dt + dt.timedelta(hours=2)).isoformat().replace("+00:00", "Z")
    sb.ensure_default_profile(uid)
    for lem in due_lemmas:
        sb.upsert_lexical_entry(
            {
                "user_id": uid,
                "lang": "en",
                "lemma": lem,
                "zh_core_gloss": f"释义_{lem}",
                "scaffold_tier": 1,
                "fsrs_state": 2,
                "fsrs_stability": 4.5,
                "next_review_at": due_iso,
            }
        )
    sb.upsert_lexical_entry(
        {
            "user_id": uid,
            "lang": "en",
            "lemma": "tier3mastered",
            "zh_core_gloss": "已掌握",
            "scaffold_tier": 3,
            "fsrs_state": 2,
            "fsrs_stability": 180.0,
            "next_review_at": due_iso,
        }
    )
    res = digest.generate_morning_digest(uid, now_iso=now_iso)
    assert 10 <= len(res["target_lemmas"]) <= 15
    assert "tier3mastered" not in res["target_lemmas"]
    tts_obj = getattr(digest, "tts", None)
    last_req = getattr(tts_obj, "last_request_payload", None) if tts_obj is not None else None
    if isinstance(last_req, dict) and last_req.get("input"):
        script_turns = last_req["input"][0]["content"]
        digest_script = "".join(t["text"] for t in script_turns)
    else:
        digest_script = " ".join(
            s["rawText"]
            for p in res["bundle"]["paragraphs"]
            for s in p["sentences"]
            if s.get("rawText")
        ).strip()
    assert 180 <= count_digest_words(digest_script, "en") <= 250
    assert res["bundle"]["renderMode"] == "PULSE_CARD"
    media = api_client.get(f"/api/media/{res['article']['r2_audio_key']}", params={"user_id": uid})
    assert media.status_code == 200
    assert media.content.startswith(b"OggS")

    # Settle one unclicked (paragraph_pass -> Good) vs one clicked (lookup -> Again) via FSRS API
    seed = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {"event_id": f"seed-g-{uid[:8]}", "kind": "card_review", "lang": "en", "lemma": "anchor0", "rating": 3},
                {"event_id": f"seed-a-{uid[:8]}", "kind": "card_review", "lang": "en", "lemma": "anchor1", "rating": 3},
            ],
        },
    )
    assert seed.status_code == 200
    s_before = {x["lemma"]: x["fsrs_stability"] for x in seed.json()["updated_items"]}

    settle = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {"event_id": f"pass-{uid[:8]}", "kind": "paragraph_pass", "lang": "en", "lemma": "anchor0"},
                {"event_id": f"lkp-{uid[:8]}", "kind": "lookup", "lang": "en", "lemma": "anchor1"},
            ],
        },
    )
    assert settle.status_code == 200
    after = {x["lemma"]: x for x in settle.json()["updated_items"]}
    assert after["anchor0"]["fsrs_stability"] > s_before["anchor0"]
    assert after["anchor1"]["fsrs_stability"] < s_before["anchor1"]
    assert after["anchor1"]["lapses"] >= 1


# ---------------------------------------------------------------------------
# 7. 72h Metabolism + R2 Purge + Offline Magazine Silent Cleanup
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F02")
@pytest.mark.feature("F04")
@pytest.mark.feature("F11")
@pytest.mark.feature("F13")
@pytest.mark.feature("F16")
def test_tier3_metabolism_r2_purge_and_magazine_silent_cleanup(
    isolated_state: Any,
    api_client: Any,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    now_dt = dt.datetime.now(dt.timezone.utc)
    past_iso = (now_dt - dt.timedelta(hours=74)).isoformat().replace("+00:00", "Z")
    old_8d_iso = (now_dt - dt.timedelta(days=8)).isoformat().replace("+00:00", "Z")
    now_iso = now_dt.isoformat().replace("+00:00", "Z")

    exp_id = str(uuid.uuid4())
    pin_id = str(uuid.uuid4())
    comp_id = str(uuid.uuid4())
    flu_id = str(uuid.uuid4())

    sb, r2 = get_api_backing_adapters(isolated_state)
    sb.ensure_default_profile(uid)
    exp_audio_key = ""
    for aid, stage, pinned, status, exp_at, comp_at in (
        (exp_id, "L1_PULSE", False, "unread", past_iso, None),
        (pin_id, "L2_BUNDLE", True, "unread", None, None),
        (comp_id, "L2_BUNDLE", False, "completed", None, old_8d_iso),
        (flu_id, "L2_BUNDLE", False, "fluency_loop", None, old_8d_iso),
    ):
        akey = r2.build_audio_key(uid, aid)
        if aid == exp_id:
            exp_audio_key = akey
        r2.upload_bytes(akey, b"OggS-audio", "audio/ogg")
        sb.upsert_article(
            {
                "id": aid,
                "user_id": uid,
                "funnel_stage": stage,
                "ingest_origin": "auto_feed",
                "lang": "en",
                "domain": "finance",
                "title": f"Art {aid[:6]}",
                "r2_audio_key": akey,
                "is_pinned": pinned,
                "read_status": status,
                "expires_at": exp_at,
            }
        )

    _, met_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/metabolize", {"user_id": uid}
    )
    assert exp_id in met_body["archived_ids"]
    assert pin_id not in met_body["archived_ids"]
    assert sb.get_article(exp_id, uid)["funnel_stage"] == "COLD_ARCHIVE"
    assert sb.get_article(pin_id, uid)["funnel_stage"] == "L2_BUNDLE"
    assert api_client.get(f"/api/media/{exp_audio_key}", params={"user_id": uid}).status_code == 404

    rows = [
        {"id": exp_id, "user_id": uid, "funnel_stage": "COLD_ARCHIVE", "ingest_origin": "auto_feed", "lang": "en", "domain": "finance", "title": "Expired", "is_pinned": False, "read_status": "unread", "r2_bundle_key": f"users/{uid}/bundles/{exp_id}/bundle.v1.json", "r2_audio_key": None, "published_at": past_iso, "expires_at": past_iso, "created_at": past_iso},
        {"id": pin_id, "user_id": uid, "funnel_stage": "L2_BUNDLE", "ingest_origin": "manual_url", "lang": "en", "domain": "finance", "title": "Pinned", "is_pinned": True, "read_status": "unread", "r2_bundle_key": f"users/{uid}/bundles/{pin_id}/bundle.v1.json", "r2_audio_key": f"users/{uid}/bundles/{pin_id}/narration.opus", "published_at": past_iso, "expires_at": None, "created_at": past_iso},
        {"id": comp_id, "user_id": uid, "funnel_stage": "L2_BUNDLE", "ingest_origin": "auto_feed", "lang": "en", "domain": "finance", "title": "Completed 8d", "is_pinned": False, "read_status": "completed", "r2_bundle_key": f"users/{uid}/bundles/{comp_id}/bundle.v1.json", "r2_audio_key": f"users/{uid}/bundles/{comp_id}/narration.opus", "published_at": old_8d_iso, "expires_at": None, "created_at": old_8d_iso, "completed_at": old_8d_iso},
        {"id": flu_id, "user_id": uid, "funnel_stage": "L2_BUNDLE", "ingest_origin": "auto_feed", "lang": "en", "domain": "finance", "title": "Fluency 8d", "is_pinned": False, "read_status": "fluency_loop", "r2_bundle_key": f"users/{uid}/bundles/{flu_id}/bundle.v1.json", "r2_audio_key": f"users/{uid}/bundles/{flu_id}/narration.opus", "published_at": old_8d_iso, "expires_at": None, "created_at": old_8d_iso, "completed_at": old_8d_iso},
    ]

    if isinstance(mag, Path):
        bundles = {}
        for r in rows:
            b = copy.deepcopy(sample_study_bundle)
            b["articleId"] = r["id"]
            bundles[r["id"]] = b
        sync_rows = [
            {**r, "funnel_stage": "L2_BUNDLE", "published_at": now_iso, "created_at": now_iso}
            if r["id"] in {exp_id, comp_id}
            else {**r, "funnel_stage": "L2_BUNDLE"}
            for r in rows
        ]
        probe = _run_ts_probe(
            mag,
            """
import { MemoryMagazineBackend, syncMagazine, runRollingDecay, readLocalBundle } from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  await syncMagazine(cfg.syncRows, {
    bundlesById: cfg.bundles,
    fetchAssetBytes: async () => new Uint8Array([79, 103, 103, 83]),
    nowIso: cfg.nowIso,
    backend,
  });
  // Write completed_at for the 8d completed article
  const compMeta = JSON.parse((await backend.readText(`magazine/${cfg.compId}/meta.json`)) || "{}");
  compMeta.completed_at = cfg.old8dIso;
  await backend.writeText(`magazine/${cfg.compId}/meta.json`, JSON.stringify(compMeta));
  // Ensure fluency_loop article metadata is also > 7 days old before runRollingDecay
  const fluRaw = await backend.readText(`magazine/${cfg.fluId}/meta.json`);
  if (fluRaw) {
    const fluMeta = JSON.parse(fluRaw);
    fluMeta.completed_at = cfg.old8dIso;
    fluMeta.synced_at = cfg.old8dIso;
    await backend.writeText(`magazine/${cfg.fluId}/meta.json`, JSON.stringify(fluMeta));
  }

  const decay = await runRollingDecay({
    remoteColdIds: [cfg.expId],
    nowIso: cfg.nowIso,
    backend,
  });

  const hasAudio = async (id: string) => (await backend.readBytes(`magazine/${id}/narration.opus`)) !== null;
  const hasJson = async (id: string) => (await readLocalBundle(id, backend)) !== null;

  return {
    decay,
    expAudio: await hasAudio(cfg.expId),
    expJson: await hasJson(cfg.expId),
    compAudio: await hasAudio(cfg.compId),
    compJson: await hasJson(cfg.compId),
    fluAudio: await hasAudio(cfg.fluId),
    pinAudio: await hasAudio(cfg.pinId),
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "syncRows": sync_rows,
                        "bundles": bundles,
                        "expId": exp_id,
                        "compId": comp_id,
                        "fluId": flu_id,
                        "pinId": pin_id,
                        "old8dIso": old_8d_iso,
                        "nowIso": now_iso,
                    }
                )
            },
        )
        assert probe["expAudio"] is False
        assert probe["compAudio"] is False and probe["compJson"] is True
        assert probe["fluAudio"] is True
        assert probe["pinAudio"] is True
    else:
        bundles = {}
        sync_rows = [{**rows[0], "funnel_stage": "L2_BUNDLE"}, *rows[1:]]
        for r in sync_rows:
            b = copy.deepcopy(sample_study_bundle)
            b["articleId"] = r["id"]
            bundles[r["id"]] = b
        mag.sync_magazine(sync_rows, bundles)
        mag.run_decay({exp_id}, now_iso=now_iso)
        assert not (mag.magazine_dir / exp_id / "narration.opus").exists()
        assert not (mag.magazine_dir / comp_id / "narration.opus").exists()
        assert (mag.magazine_dir / comp_id / "bundle.v1.json").is_file()
        assert (mag.magazine_dir / flu_id / "narration.opus").is_file()
        assert (mag.magazine_dir / pin_id / "narration.opus").is_file()


# ---------------------------------------------------------------------------
# 8. Android Media3 + CI APK Pipeline + Personal-Phase Compliance & BYOK Seams
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F21")
@pytest.mark.feature("F22")
@pytest.mark.feature("F23")
def test_tier3_android_media3_ci_compliance_and_byok(tmp_path: Path) -> None:
    manifest = get_contract_path("android_manifest_xml").read_text(encoding="utf-8")
    svc = get_contract_path("commute_media_service_kt").read_text(encoding="utf-8")
    plg = get_contract_path("native_audio_bridge_plugin_kt").read_text(encoding="utf-8")
    assert "FOREGROUND_SERVICE_MEDIA_PLAYBACK" in manifest
    assert "CommuteMediaService" in svc
    assert "NativeAudioBridgePlugin" in plg

    wf = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
    ps1 = get_contract_path("init_keystore_ps1").read_text(encoding="utf-8")
    sh = get_contract_path("init_keystore_sh").read_text(encoding="utf-8")
    assert "ubuntu-latest" in wf
    if resolve_subsystem("ci") == "real":
        assert "ANDROID_KEYSTORE_BASE64" in wf
    assert "keytool" in ps1 and "keytool" in sh

    scanner = get_compliance_scanner()
    if resolve_subsystem("compliance") == "real":
        assert scanner.scan_forbidden_personal_features(repo_root()) == []
    assert scanner.scan_cuda_dependencies(get_pyproject_path()) == []
    seams = scanner.scan_byok_seams(
        repo_root() if (resolve_subsystem("compliance") == "real" and resolve_subsystem("llm") == "real") else None
    )
    assert all(seams.values()), f"Broken BYOK seams: {seams}"

    # Regression probe: catch quoted auth routes while skipping __tests__/
    probe_root = tmp_path / "compliance_probe"
    (probe_root / "src" / "__tests__").mkdir(parents=True)
    (probe_root / "src" / "__tests__" / "ok.test.ts").write_text(
        'expect(code).not.toContain("stripe");\nconst ignored = "/auth/login";\n',
        encoding="utf-8",
    )
    (probe_root / "src" / "features").mkdir(parents=True)
    (probe_root / "src" / "features" / "auth_login.ts").write_text(
        'export const LOGIN_URL = "/auth/login";\n',
        encoding="utf-8",
    )
    (probe_root / "src" / "features" / "auth_signup.ts").write_text(
        "export const SIGNUP_URL = '/auth/signup';\n",
        encoding="utf-8",
    )
    hits = scanner.scan_forbidden_personal_features(probe_root)
    hit_files = {Path(h["file"]).name for h in hits}
    hit_patterns = {h["pattern"] for h in hits}
    assert hit_files == {"auth_login.ts", "auth_signup.ts"}
    assert hit_patterns == {r"/auth/login\b", r"/auth/signup\b"}


# ---------------------------------------------------------------------------
# 9. Cross-Lingual Concept Promotion -> SLA Folding -> Dashboard Heatmap
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F01")
@pytest.mark.feature("F05")
@pytest.mark.feature("F10")
@pytest.mark.feature("F20")
def test_tier3_cross_lingual_concept_promotion_and_heatmap(
    isolated_state: Any,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    sb, _ = get_api_backing_adapters(isolated_state)
    client = get_api_client(user_id=uid, state=isolated_state)
    sb.ensure_default_profile(uid)
    sb.upsert_concept(
        {
            "user_id": uid,
            "canonical_key": "carry_trade_unwind",
            "domain": "finance",
            "depth_level": 2,
            "trilingual_terms": {
                "en": "Yen Carry Trade Unwind",
                "ja": "円キャリー取引の巻き戻し",
                "de": "Auflösung von Yen-Carry-Trades",
            },
        }
    )
    sb.upsert_lexical_entry(
        {
            "user_id": uid,
            "lang": "ja",
            "lemma": "巻き戻し",
            "zh_core_gloss": "平仓/回撤",
        }
    )
    concepts = {c["canonical_key"]: c for c in sb.list_concepts(uid)}

    sla = get_sla_adapter()
    annotated = sla.annotate_article(
        ["Understanding carry_trade_unwind (Yen Carry Trade Unwind) reveals cross-border funding stress."],
        "en",
        "finance",
        {},
        concepts,
    )
    # v3.1 intentionally removed paragraph auto-folding; concept promotion feeds heatmap/leverage.
    assert annotated["paragraphs"][0]["isFoldedL1Concept"] is False
    assert annotated["paragraphs"][0]["foldedSummaryZh"] is None
    b = copy.deepcopy(sample_study_bundle)
    b["paragraphs"] = annotated["paragraphs"]
    assert validate_study_bundle(b) == []

    api_resp = client.get("/api/dashboard/metrics", params={"user_id": uid})
    assert api_resp.status_code == 200, api_resp.text
    api_metrics = api_resp.json()
    assert len(api_metrics["concept_heatmap"]) == 27
    api_l2_fin = [
        c
        for c in api_metrics["concept_heatmap"]
        if c["domain"] == "finance" and c["depth_level"] == 2
    ]
    assert {c["lang"]: c["count"] for c in api_l2_fin} == {"en": 1, "ja": 1, "de": 1}
    assert api_metrics["transfer_audit"]["cross_lingual_leverage_pct"] > 0.0

    dash = get_dashboard_adapter(supabase=sb)
    if isinstance(dash, Path):
        probe = _run_ts_probe(
            dash / "ConceptHeatmap.tsx",
            """
import { normalizeConceptHeatmap27 } from "./ConceptHeatmap";
export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const normalized = normalizeConceptHeatmap27(cfg.cells || []);
  const finL2 = Object.fromEntries(
    normalized
      .filter((c) => c.domain === "finance" && c.depth_level === 2)
      .map((c) => [c.lang, c.count])
  );
  return { count: normalized.length, finL2 };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"cells": api_metrics["concept_heatmap"]})},
        )
        assert probe["count"] == 27
        assert probe["finL2"] == {"en": 1, "ja": 1, "de": 1}
    else:
        metrics = dash.compute_metrics(uid)
        assert len(metrics["concept_heatmap"]) == 27
        l2_fin = [
            c
            for c in metrics["concept_heatmap"]
            if c["domain"] == "finance" and c["depth_level"] == 2
        ]
        assert {c["lang"]: c["count"] for c in l2_fin} == {"en": 1, "ja": 1, "de": 1}
        assert metrics["transfer_audit"]["cross_lingual_leverage_pct"] > 0.0


# ---------------------------------------------------------------------------
# 10. Config User Profile Budget & Stage -> LLM -> SLA Annotator
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F03")
@pytest.mark.feature("F06")
@pytest.mark.feature("F10")
def test_tier3_user_profile_budget_stage_drives_llm_sla() -> None:
    cfg = get_config_adapter()
    defaults = cfg.user_profile_defaults
    budget = defaults["lang_profile"]["en"]["target_budget_per_1k"]
    assert 8 <= budget <= 12
    assert defaults["lang_profile"]["ja"]["stage"] == "L0_ICEBREAK"

    ag = get_llm_adapter("antigravity", user_id=DEFAULT_USER_ID)
    structured = ag.generate_structured(
        f"Select at most {budget} targets per 1k words",
        {"type": "object", "required": ["coreThesis", "causalChain"], "properties": {"coreThesis": {"type": "string"}, "causalChain": {"type": "array"}}},
    )
    assert structured["coreThesis"]

    sla = get_sla_adapter()
    para = " ".join(f"macroterm{chr(97 + i // 26)}{chr(97 + i % 26)}" for i in range(120))
    res = sla.annotate_article([para] * 8, "en", "finance", {}, {}, budget_per_1k=(8, budget))
    assert 1 <= res["target_count"] <= 12
    for p in res["paragraphs"]:
        assert sum(len(s["targets"]) for s in p["sentences"]) <= 3


# ---------------------------------------------------------------------------
# 11. LLM Structured Output Validates StudyBundle v1.0 Schema
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F01")
@pytest.mark.feature("F06")
def test_tier3_llm_structured_output_validates_study_bundle_schema(
    sample_study_bundle: dict[str, Any],
) -> None:
    pulse_payload = {
        "coreThesis": "BOJ normalization tightens global tech discount rates.",
        "causalChain": ["Wage growth", "JGB yields up", "Carry unwind"],
        "knownConceptsFolded": ["yield_curve_inversion"],
    }
    fenced = f"```json\n{json.dumps(pulse_payload, ensure_ascii=False)}\n```"
    ag = get_llm_adapter("antigravity", transport=lambda _p, _a: fenced)
    schema = {
        "type": "object",
        "required": ["coreThesis", "causalChain", "knownConceptsFolded"],
        "properties": {
            "coreThesis": {"type": "string"},
            "causalChain": {"type": "array"},
            "knownConceptsFolded": {"type": "array"},
        },
    }
    parsed = ag.generate_structured("Extract executive pulse", schema)
    bundle = copy.deepcopy(sample_study_bundle)
    bundle["executivePulse"] = parsed
    assert validate_study_bundle(bundle) == []

    gem = get_llm_adapter("gemini", api_key="byok-schema-test", offline_mock=True)
    gem_out = gem.generate_structured("Extract executive pulse", schema)
    assert isinstance(gem_out["coreThesis"], str)
    assert isinstance(gem_out["causalChain"], list)


# ---------------------------------------------------------------------------
# 12. SQL DDL Constraints Align with Supabase Adapter Runtime
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F02")
@pytest.mark.feature("F05")
def test_tier3_sql_ddl_constraints_align_with_supabase_adapter(
    supabase_adapter: Any,
) -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    assert set(REQUIRED_TABLES).issubset(ddl["tables"].keys())

    uid = str(uuid.uuid4())
    supabase_adapter.ensure_default_profile(uid)
    supabase_adapter.insert_lexical_entry_strict(
        {"user_id": uid, "lang": "en", "lemma": "disinflation", "zh_core_gloss": "反通胀"}
    )
    with pytest.raises(Exception):
        supabase_adapter.insert_lexical_entry_strict(
            {"user_id": uid, "lang": "en", "lemma": "disinflation", "zh_core_gloss": "重复词条"}
        )

    with pytest.raises(Exception):
        supabase_adapter.upsert_article(
            {
                "user_id": uid,
                "funnel_stage": "BAD_STAGE",
                "ingest_origin": "auto_feed",
                "lang": "en",
                "domain": "finance",
                "title": "Invalid enum",
            }
        )


# ---------------------------------------------------------------------------
# 13. Config user_id Scopes R2 and Supabase Isolation
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F03")
@pytest.mark.feature("F04")
@pytest.mark.feature("F05")
@pytest.mark.feature("F23")
def test_tier3_config_user_id_scopes_r2_and_supabase_isolation(
    tmp_r2_dir: Path,
    supabase_adapter: Any,
    alt_user_id: str,
) -> None:
    cfg = get_config_adapter()
    owner_uid = str(cfg.user_id)
    assert owner_uid == DEFAULT_USER_ID

    r2_owner = get_r2_adapter(base_dir=tmp_r2_dir, active_user_id=owner_uid)
    owner_key = r2_owner.build_bundle_key(owner_uid, "art-owner")
    r2_owner.upload_json(owner_key, {"ok": True})
    assert r2_owner.exists(owner_key) is True

    with pytest.raises(PermissionError):
        r2_owner.upload_bytes(f"users/{alt_user_id}/bundles/x/bundle.v1.json", b"{}")

    supabase_adapter.ensure_default_profile(owner_uid)
    supabase_adapter.ensure_default_profile(alt_user_id)
    supabase_adapter.upsert_dossier(
        {"user_id": owner_uid, "slug": "owner-only", "title": "Owner", "domain": "finance"}
    )
    assert len(supabase_adapter.list_dossiers(owner_uid)) == 1
    assert supabase_adapter.list_dossiers(alt_user_id) == []


# ---------------------------------------------------------------------------
# 14. TTS Opus Uploads to R2 and Serves via Media API with 403 Scope
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F04")
@pytest.mark.feature("F07")
@pytest.mark.feature("F15")
def test_tier3_tts_opus_uploads_to_r2_and_serves_media_api(
    isolated_state: Any,
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    tts = get_tts_adapter()
    _, r2 = get_api_backing_adapters(isolated_state)
    res = tts.synthesize_single("Yield curve inversion deepens.", lang="en")
    assert res.opus_bytes.startswith(b"OggS")
    key = r2.build_audio_key(default_user_id, "tts-media-1")
    r2.upload_bytes(key, res.opus_bytes, "audio/ogg")

    ok = api_client.get(f"/api/media/{key}", params={"user_id": default_user_id})
    assert ok.status_code == 200
    assert ok.content == res.opus_bytes

    forbidden = api_client.get(f"/api/media/{key}", params={"user_id": alt_user_id})
    assert forbidden.status_code == 403


# ---------------------------------------------------------------------------
# 15. TTS Multi-Segment Opus Roundtrips Through Transcribe Alignment
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F07")
@pytest.mark.feature("F08")
def test_tier3_tts_segments_roundtrip_transcribe_alignment(tmp_path: Path) -> None:
    tts = get_tts_adapter()
    tr = get_transcribe_adapter()
    opus_path = tmp_path / "roundtrip.opus"
    tts_res = tts.synthesize_segments(
        [
            {"id": "s1", "text": "Bank of Japan monitors domestic wage inflation."},
            {"id": "s2", "text": "Long bond yields adjust higher across sessions."},
        ],
        lang="en",
        output_path=opus_path,
    )
    assert opus_path.is_file()
    assert tts_res.opus_bytes.startswith(b"OggS")

    tr_res = tr.transcribe_podcast(
        opus_path, mode="verbatim", word_timestamps=True, diarization=True
    )
    assert len(tr_res.words) > 0
    assert [w["start_sec"] for w in tr_res.words] == sorted(w["start_sec"] for w in tr_res.words)
    assert len(tr_res.segments) >= 1


# ---------------------------------------------------------------------------
# 16. Double-Tap Flag + 10s Voice Memo -> Prewarmer -> Deep-Dive Inbox
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F08")
@pytest.mark.feature("F14")
@pytest.mark.feature("F21")
def test_tier3_double_tap_voice_memo_prewarmer_to_inbox(api_client: Any) -> None:
    uid = str(uuid.uuid4())
    art, _ = _seed_l2_article_via_api(api_client, uid, title="Double Tap Memo Inbox")

    tts = get_tts_adapter()
    memo_opus = tts.synthesize_single("Check this argument later.", lang="en").opus_bytes
    double_tap_evt = {
        "articleId": art["id"],
        "paragraphId": "p1",
        "currentPositionSec": 18.5,
        "timestampMs": 1764156123000,
    }
    post_flag = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": uid,
            "event_id": f"dtap-{double_tap_evt['timestampMs']}",
            "article_id": double_tap_evt["articleId"],
            "paragraph_id": double_tap_evt["paragraphId"],
            "audio_sec": double_tap_evt["currentPositionSec"],
            "track_hint": "both",
            "voice_memo_base64": base64.b64encode(memo_opus).decode("ascii"),
        },
    )
    assert post_flag.status_code == 200
    fid = post_flag.json()["flag"]["id"]

    _, pre_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": uid}
    )
    assert fid in pre_body["flag_ids"]

    inbox = api_client.get(
        "/api/commute/inbox", params={"user_id": uid, "inbox_status": "prewarmed"}
    ).json()["flags"]
    item = next(f for f in inbox if f["id"] == fid)
    assert item["audio_sec"] == pytest.approx(18.5)
    assert item["inbox_status"] == "prewarmed"
    assert item["voice_memo_transcript"] and item["voice_memo_transcript"].strip()


# ---------------------------------------------------------------------------
# 17. FSRS Mastery Drives Dashboard Escape Curve & Scissors Metrics
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F09")
@pytest.mark.feature("F15")
@pytest.mark.feature("F20")
def test_tier3_fsrs_mastery_drives_dashboard_escape_and_scissors(
    api_client: Any,
) -> None:
    uid = str(uuid.uuid4())
    prose = (
        "Disinflation pressures, sovereign deleveraging, convexity hedging, "
        "and cross-border rehypothecation reshape global duration liquidity."
    )
    art1, _ = _seed_l2_article_via_api(
        api_client,
        uid,
        title="Dashboard Compounding Seed 1",
        url="https://www.bis.org/publ/qtrpdf/t3_compounding_1.htm",
        content_text=prose,
    )

    # Seed initial Tier 0/1 review items so baseline coverage < mastered coverage
    target_lemmas = ["disinflation", "deleveraging", "convexity", "rehypothecation"]
    api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {"event_id": f"init-{i}-{uid[:8]}", "kind": "card_review", "lang": "en", "lemma": lem, "rating": 2}
                for i, lem in enumerate(target_lemmas)
            ],
        },
    )
    before = api_client.get("/api/dashboard/metrics", params={"user_id": uid}).json()
    base_cov = before["escape_curve"][0]["coverage_pct"]
    base_scaff = before["scissors_metrics"][0]["scaffolds_per_1k"]
    base_wpm = before["scissors_metrics"][0]["reading_wpm"]
    assert before["transfer_audit"]["tier3_mastered"] == 0
    assert base_wpm == 0.0

    master = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {"event_id": f"m-{i}-{uid[:8]}", "kind": "slash_mastered", "lang": "en", "lemma": lem}
                for i, lem in enumerate(target_lemmas)
            ],
        },
    )
    assert master.status_code == 200

    # Ingest a new article with the same specialized terms after mastery + log silent reading telemetry
    art2, _ = _seed_l2_article_via_api(
        api_client,
        uid,
        title="Dashboard Compounding Seed 2",
        url="https://www.bis.org/publ/qtrpdf/t3_compounding_2.htm",
        content_text=prose,
    )
    tel = api_client.post(
        "/api/telemetry/reading-session",
        json={
            "user_id": uid,
            "article_id": art2["id"],
            "lang": "en",
            "words_read": 260,
            "active_reading_sec": 60.0,
            "audio_playing": False,
        },
    )
    assert tel.status_code == 200

    after = api_client.get("/api/dashboard/metrics", params={"user_id": uid}).json()
    assert after["transfer_audit"]["tier3_mastered"] == 4
    assert after["escape_curve"][0]["coverage_pct"] > base_cov
    assert after["scissors_metrics"][0]["scaffolds_per_1k"] <= base_scaff
    assert after["scissors_metrics"][0]["reading_wpm"] > base_wpm


# ---------------------------------------------------------------------------
# 18. SLA X-Ray + 4-Tier Scaffolds Render Validly in StudyBundle for Commute
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F01")
@pytest.mark.feature("F10")
@pytest.mark.feature("F17")
def test_tier3_sla_xray_and_four_tier_render_in_commute(
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    sla = get_sla_adapter()
    now_dt = dt.datetime.now(dt.timezone.utc)
    filler = " ".join(["to be or at in on"] * 15)
    ledger = {
        "persistent": {
            "scaffold_tier": 0,
            "fsrs_stability": 0.5,
            "fsrs_state": 1,
            "last_review_at": (now_dt - dt.timedelta(days=2)).isoformat().replace("+00:00", "Z"),
        },
        "tightening": {
            "scaffold_tier": 1,
            "fsrs_stability": 5.0,
            "fsrs_state": 2,
            "last_review_at": (now_dt - dt.timedelta(days=8)).isoformat().replace("+00:00", "Z"),
        },
        "pressures": {
            "scaffold_tier": 2,
            "fsrs_stability": 14.0,
            "fsrs_state": 2,
            "last_review_at": (now_dt - dt.timedelta(days=20)).isoformat().replace("+00:00", "Z"),
        },
        "amplify": {
            "scaffold_tier": 3,
            "fsrs_stability": 40.0,
            "fsrs_state": 2,
            "last_review_at": (now_dt - dt.timedelta(days=5)).isoformat().replace("+00:00", "Z"),
        },
    }
    res = sla.annotate_article(
        ["Persistent tightening pressures amplify.", filler, filler, filler],
        "en",
        "finance",
        ledger,
        {},
    )
    bundle = copy.deepcopy(sample_study_bundle)
    bundle["paragraphs"] = res["paragraphs"]
    assert validate_study_bundle(bundle) == []
    sent = bundle["paragraphs"][0]["sentences"][0]
    targets = {t["lemma"]: t for t in sent["targets"]}
    assert targets["persistent"]["scaffoldTier"] == 0 and targets["persistent"]["inlineGloss"] != ""
    assert targets["tightening"]["scaffoldTier"] == 1 and targets["tightening"]["inlineGloss"] != ""
    assert len(targets["tightening"]["mcqChoices"]) == 2
    assert targets["pressures"]["scaffoldTier"] == 2 and targets["pressures"]["inlineGloss"] != ""
    assert targets["pressures"]["mcqChoices"] == []
    assert "amplify" not in targets

    if resolve_subsystem("commute_ui") == "real":
        seg_ts = repo_root() / "apps/client/src/features/commute/sentenceSegmentation.ts"
        probe = _run_ts_probe(
            seg_ts,
            """
import { segmentSentenceText, getDeterministicMcqOptions } from "./sentenceSegmentation";
export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const segs = segmentSentenceText(cfg.sent.rawText, cfg.sent.xray, cfg.sent.targets, []);
  const mcq = getDeterministicMcqOptions(cfg.tightening, "t3");
  return { reconstructed: segs.map((s) => s.text).join(""), mcqLen: mcq.length };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"sent": sent, "tightening": targets["tightening"]})},
        )
        assert probe["reconstructed"] == sent["rawText"]
        assert probe["mcqLen"] == 2


# ---------------------------------------------------------------------------
# 19. Tri-Lingual Relay Cluster Unlocks 92 Kana & DE 24-Phoneme Matrix
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F11")
@pytest.mark.feature("F17")
@pytest.mark.feature("F20")
def test_tier3_trilingual_relay_cluster_unlocks_kana_and_phonics(
    isolated_state: Any,
    sample_articles_trilingual: list[dict[str, Any]],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    sb, r2 = get_api_backing_adapters(isolated_state)
    client = get_api_client(user_id=uid, state=isolated_state)
    ingest = get_ingest_adapter(supabase=sb, r2=r2)
    res = ingest.run_funnel(sample_articles_trilingual, user_id=uid, max_l2=3)
    assert res["l2_count"] >= 1
    stored = sb.list_articles(uid)
    assert len(stored) == 3
    cluster_ids = {a["same_event_cluster_id"] for a in stored if a.get("same_event_cluster_id")}
    assert len(cluster_ids) == 1
    en_art = next(a for a in stored if a["lang"] == "en" and a["funnel_stage"] == "L2_BUNDLE")
    loaded_bundle = r2.download_json(en_art["r2_bundle_key"])
    assert validate_study_bundle(loaded_bundle) == []

    relay = loaded_bundle["triLingualRelayAttach"]
    kana = relay["jaAtomic"]["activatedKana"]
    phonemes = relay["deAtomic"]["activatedPhonemes"]
    assert len(kana) >= 1 and len(phonemes) >= 1

    dash = get_dashboard_adapter(supabase=sb)
    if isinstance(dash, Path):
        prof = sb.get_profile(uid) or sb.ensure_default_profile(uid)
        lp = copy.deepcopy(prof["lang_profile"])
        lp["ja"]["unlocked_kana"] = sorted(set(lp.get("ja", {}).get("unlocked_kana", [])) | set(kana))
        lp["de"]["unlocked_phonemes"] = sorted(set(lp.get("de", {}).get("unlocked_phonemes", [])) | set(phonemes))
        sb.upsert_profile({"user_id": uid, "lang_profile": lp})
        api_metrics = client.get("/api/dashboard/metrics", params={"user_id": uid})
        assert api_metrics.status_code == 200, api_metrics.text
        matrix = api_metrics.json()["kana_phonics_matrix"]
        assert matrix["total_kana"] == 92
        assert matrix["total_phonemes"] == 24
        assert set(kana).issubset(set(matrix["unlocked_kana"]))
        assert set(phonemes).issubset(set(matrix["unlocked_phonemes"]))

        seed_ts = repo_root() / "apps/client/src/lib/seedData.ts"
        ts_probe = _run_ts_probe(
            seed_ts,
            """
import { KANA_92_CATALOG, DE_PHONEMES_24_CATALOG } from "./seedData";
export default async function run() {
  return { kanaLen: KANA_92_CATALOG.length, deLen: DE_PHONEMES_24_CATALOG.length };
}
""",
            tmp_path,
        )
        assert ts_probe["kanaLen"] == 92
        assert ts_probe["deLen"] == 24
    else:
        dash.unlock_phonemes(uid, "ja", kana + [kana[0]])
        dash.unlock_phonemes(uid, "de", phonemes + [phonemes[0]])
        metrics = dash.compute_metrics(uid)
        matrix = metrics["kana_phonics_matrix"]
        assert matrix["total_kana"] == 92
        assert matrix["total_phonemes"] == 24
        assert set(kana).issubset(set(matrix["unlocked_kana"]))
        assert set(phonemes).issubset(set(matrix["unlocked_phonemes"]))


# ---------------------------------------------------------------------------
# 20. arXiv SVG Formula + Bookmarklet Pin -> Workbench Track B AI
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F12")
@pytest.mark.feature("F15")
@pytest.mark.feature("F18")
def test_tier3_arxiv_svg_formula_and_bookmarklet_workbench(
    api_client: Any,
) -> None:
    uid = str(uuid.uuid4())
    pdf = get_pdf_adapter()
    arxiv_res = pdf.clean_arxiv("2611.01234", article_id=str(uuid.uuid4()), user_id=uid)
    assert arxiv_res["cpu_only"] is True
    formulas = [a for a in arxiv_res["inlineAssets"] if a["kind"] == "formula"]
    assert formulas and "<svg" in formulas[0]["svgFormula"]

    bm = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": uid,
            "url": "https://arxiv.org/abs/2611.01234",
            "title": "Auxiliary-Loss-Free MoE Load Balancing",
            "content_text": "Dynamic bias terms balance sparse expert utilization without gradient interference.",
            "domain": "ai",
            "lang": "en",
        },
    )
    assert bm.status_code == 200
    aid = bm.json()["article"]["id"]
    assert bm.json()["article"]["is_pinned"] is True

    tb = api_client.post(
        "/api/workbench/track-b",
        json={
            "user_id": uid,
            "article_id": aid,
            "domain": "ai",
            "chip_type": "sota_diff",
            "question": "How does auxiliary-loss-free routing improve on prior SOTA?",
        },
    )
    assert tb.status_code == 200
    body = tb.json()
    assert len(body["causal_points"]) >= 1
    assert body["steelman_counter"].strip()


# ---------------------------------------------------------------------------
# 21. Track A Dual-Register -> TTS Preview Audio (Written vs Spoken)
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F07")
@pytest.mark.feature("F14")
@pytest.mark.feature("F18")
def test_tier3_track_a_dual_register_tts_preview_audio(api_client: Any) -> None:
    uid = str(uuid.uuid4())
    for lang, text in (
        ("ja", "日銀は追加利上げを検討しつつ手当てを講じる。"),
        ("de", "Die Notenbank hat eine Billion Euro aktuell bewertet."),
    ):
        ta = api_client.post(
            "/api/workbench/track-a",
            json={"user_id": uid, "selected_text": text, "lang": lang},
        )
        assert ta.status_code == 200
        tb = ta.json()
        assert tb["written_text"].strip()
        assert tb["spoken_text"].strip()

        for register_text in (tb["written_text"], tb["spoken_text"]):
            tts_res = api_client.post(
                "/api/tts/preview",
                json={"text": register_text, "lang": lang, "style": "contrast"},
            )
            assert tts_res.status_code == 200
            tts_body = tts_res.json()
            assert tts_body["duration_sec"] > 0
            raw_audio = base64.b64decode(tts_body["audio_base64"])
            assert raw_audio.startswith(b"OggS")


# ---------------------------------------------------------------------------
# 22. Offline Markdown Exporter + Server Purify Vault Roundtrip
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F15")
@pytest.mark.feature("F16")
@pytest.mark.feature("F19")
def test_tier3_offline_exporter_and_server_purify_roundtrip(
    api_client: Any,
    tmp_vault_dir: Path,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    art, _ = _seed_l2_article_via_api(api_client, uid, title="Offline Exporter Roundtrip")

    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "article_id": art["id"],
            "paragraph_anchor": "p1",
            "dossier_slug": f"roundtrip-{uid[:8]}",
            "dossier_title": "Roundtrip Vault",
            "domain": "finance",
            "core_claim": "Online purify and offline exporter emit symmetric wikilinks.",
            "causal_dominoes": ["Purify", "Export"],
            "counter_steelman": "Schema drift must stay zero.",
        },
    )
    assert purify.status_code == 200
    dos = purify.json()["dossier"]
    tc = purify.json()["thesis_card"]

    srv_exp = api_client.post(
        f"/api/dossiers/{dos['id']}/export-markdown", json={"user_id": uid}
    )
    assert srv_exp.status_code == 200
    assert f"[[{art['id']}#p1]]" in srv_exp.json()["markdown"]
    assert srv_exp.json()["exported_md_at"]

    exp = get_exporter_adapter(vault_dir=tmp_vault_dir)
    if isinstance(exp, Path):
        probe = _run_ts_probe(
            exp,
            """
import { buildDossierMarkdown } from "./markdownExporter";
export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const md = buildDossierMarkdown(cfg.dos, [cfg.tc]);
  return { md };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"dos": dos, "tc": tc})},
        )
        assert f"[[{art['id']}#p1]]" in probe["md"]
    else:
        off_res = exp.export_dossier_markdown(dos, [tc])
        assert f"[[{art['id']}#p1]]" in off_res["markdown"]
        assert Path(off_res["file_path"]).is_file()


# ---------------------------------------------------------------------------
# 23. BYOK Gemini Isolation + Multi-Tenant Workbench Isolation
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F06")
@pytest.mark.feature("F14")
@pytest.mark.feature("F18")
@pytest.mark.feature("F23")
def test_tier3_byok_gemini_isolation_with_workbench_tenants(
    monkeypatch: pytest.MonkeyPatch,
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "env-sentinel-keep")
    gem_a = get_llm_adapter("gemini", api_key="tenant-a-byok", offline_mock=True, user_id=default_user_id)
    gem_b = get_llm_adapter("gemini", api_key="tenant-b-byok", offline_mock=True, user_id=alt_user_id)
    out_a = gem_a.generate_text("Evaluate sovereign spreads")
    out_b = gem_b.generate_text("Evaluate sovereign spreads")
    assert out_a != out_b
    assert os.environ.get("GEMINI_API_KEY") == "env-sentinel-keep"

    art_a, _ = _seed_l2_article_via_api(api_client, default_user_id, title="Tenant A Only")
    f_a = api_client.post(
        "/api/commute/flags",
        json={"user_id": default_user_id, "article_id": art_a["id"], "paragraph_id": "p1", "selected_text": "spread"},
    )
    assert f_a.status_code == 200
    assert len(api_client.get("/api/commute/inbox", params={"user_id": default_user_id}).json()["flags"]) == 1
    assert api_client.get("/api/commute/inbox", params={"user_id": alt_user_id}).json()["flags"] == []


# ---------------------------------------------------------------------------
# 24. .env.example <-> CI VITE_* Vars + Keystore Safety + CPU Guardrail
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F03")
@pytest.mark.feature("F22")
@pytest.mark.feature("F23")
def test_tier3_env_example_ci_vite_vars_and_keystore_safety() -> None:
    env_vars = parse_env_file(get_contract_path("env_example"))
    wf_text = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
    for vite_key in (
        "VITE_SUPABASE_URL",
        "VITE_SUPABASE_ANON_KEY",
        "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",
    ):
        assert vite_key in env_vars
        if resolve_subsystem("ci") == "real":
            assert vite_key in wf_text

    for ks_key in ("init_keystore_ps1", "init_keystore_sh"):
        ks_text = get_contract_path(ks_key).read_text(encoding="utf-8")
        assert "keytool" in ks_text
        assert "BEGIN PRIVATE KEY" not in ks_text
        assert not re.search(r'-(?:storepass|keypass)\s+["\']?(?!\$)[A-Za-z0-9!@#%^&*_-]{4,}', ks_text)

    scanner = get_compliance_scanner()
    assert scanner.scan_cuda_dependencies(get_pyproject_path()) == []
    assert FORBIDDEN_CUDA_PACKAGES


# ---------------------------------------------------------------------------
# 25. Idempotent Double-Tap Flag Outbox Replay
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F15")
@pytest.mark.feature("F16")
@pytest.mark.feature("F21")
def test_tier3_idempotent_double_tap_flag_outbox_replay(
    api_client: Any,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    art, bundle = _seed_l2_article_via_api(api_client, uid, title="Flag Outbox Replay")
    evt_id = f"dtap-outbox-{uid[:8]}"
    flag_payload = {
        "user_id": uid,
        "event_id": evt_id,
        "article_id": art["id"],
        "paragraph_id": "p1",
        "audio_sec": 7.25,
        "track_hint": "track_b_domain",
        "selected_text": "policy rates",
    }

    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    if isinstance(mag, Path):
        ts_flag_event = {
            "id": "outbox-flag-1",
            "type": "commute_flag",
            "createdAt": "2026-11-26T08:00:00Z",
            "payload": {
                "event_id": evt_id,
                "article_id": art["id"],
                "paragraph_id": "p1",
                "audio_sec": 7.25,
                "track_hint": "track_b_domain",
                "selected_text": "policy rates",
            },
        }
        probe = _run_ts_probe(
            mag,
            """
import { MemoryMagazineBackend, enqueueOutboxEvent, listOutboxEvents } from "./offlineMagazine";
export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  await enqueueOutboxEvent(cfg.ev, backend);
  await enqueueOutboxEvent(cfg.ev, backend);
  return { count: (await listOutboxEvents(backend)).length };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"ev": ts_flag_event})},
        )
        assert probe["count"] == 1
    else:
        mag.sync_magazine([art], {art["id"]: bundle})
        mag.enqueue_outbox_event({"event_id": evt_id, "kind": "flag", **flag_payload})
        assert len(json.loads(mag.outbox_path.read_text(encoding="utf-8"))) == 1

    r1 = api_client.post("/api/commute/flags", json=flag_payload)
    r2 = api_client.post("/api/commute/flags", json=flag_payload)
    assert r1.status_code == 200 and r2.status_code == 200
    assert r1.json()["flag"]["id"] == r2.json()["flag"]["id"]
    inbox = api_client.get("/api/commute/inbox", params={"user_id": uid}).json()["flags"]
    assert len(inbox) == 1

    articles = api_client.get("/api/articles", params={"user_id": uid}).json()["articles"]
    parent = next(a for a in articles if a["id"] == art["id"])
    assert parent["is_pinned"] is True
    assert parent["expires_at"] is None


# ---------------------------------------------------------------------------
# 26. PDF .webp Inline Assets Synced and Cleaned by Magazine Rolling Decay
# ---------------------------------------------------------------------------


@pytest.mark.tier3
@pytest.mark.feature("F01")
@pytest.mark.feature("F04")
@pytest.mark.feature("F12")
@pytest.mark.feature("F16")
def test_tier3_pdf_webp_inline_assets_synced_and_cleaned_by_magazine(
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    aid = str(uuid.uuid4())
    bundle = copy.deepcopy(sample_study_bundle)
    bundle["articleId"] = aid
    bundle["sourceMeta"]["hasLocalPdf"] = True

    pdf = get_pdf_adapter()
    cleaned = pdf.clean_pdf(b"%PDF-1.7\n%Figure cleanup\n", article_id=aid, user_id=uid)
    fig = next(a for a in cleaned["inlineAssets"] if a["kind"] == "figure")
    bundle["paragraphs"][0]["inlineAssets"] = [fig]

    assert validate_study_bundle(bundle) == []
    fig_id = fig["assetId"]
    old_iso = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=5)).isoformat().replace("+00:00", "Z")
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    art_row = {
        "id": aid,
        "user_id": uid,
        "funnel_stage": "L2_BUNDLE",
        "ingest_origin": "manual_pdf",
        "lang": "en",
        "domain": "ai",
        "title": "PDF Figure Decay",
        "r2_bundle_key": f"users/{uid}/bundles/{aid}/bundle.v1.json",
        "r2_audio_key": f"users/{uid}/bundles/{aid}/narration.opus",
        "is_pinned": False,
        "read_status": "unread",
        "published_at": old_iso,
        "expires_at": old_iso,
        "created_at": old_iso,
    }
    cold_row = {**art_row, "funnel_stage": "COLD_ARCHIVE", "r2_audio_key": None}

    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    if isinstance(mag, Path):
        sync_art = {**art_row, "funnel_stage": "L2_BUNDLE", "published_at": now_iso, "created_at": now_iso, "expires_at": None}
        probe = _run_ts_probe(
            mag,
            """
import { MemoryMagazineBackend, syncMagazine, runRollingDecay, readLocalBundle } from "./offlineMagazine";
export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  await syncMagazine([cfg.art], {
    bundlesById: { [cfg.art.id]: cfg.bundle },
    fetchAssetBytes: async (key: string) =>
      key.endsWith(".webp")
        ? new Uint8Array([82, 73, 70, 70, 87, 69, 66, 80])
        : new Uint8Array([79, 103, 103, 83]),
    nowIso: cfg.nowIso,
    backend,
  });
  const beforeFig = (await backend.readBytes(`magazine/${cfg.art.id}/figures/${cfg.figId}.webp`)) !== null;
  await runRollingDecay({ remoteColdIds: [cfg.art.id], nowIso: cfg.nowIso, backend });
  const afterFig = (await backend.readBytes(`magazine/${cfg.art.id}/figures/${cfg.figId}.webp`)) !== null;
  const afterJson = (await readLocalBundle(cfg.art.id, backend)) !== null;
  return { beforeFig, afterFig, afterJson };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"art": sync_art, "bundle": bundle, "figId": fig_id, "nowIso": now_iso})},
        )
        assert probe["beforeFig"] is True
        assert probe["afterFig"] is False
        assert probe["afterJson"] is True
    else:
        mag.sync_magazine([art_row], {aid: bundle})
        fig_path = mag.magazine_dir / aid / f"{fig_id}.webp"
        fig_path.write_bytes(b"RIFFWEBP")
        mag.run_decay({aid}, now_iso=now_iso)
        assert not fig_path.exists()
        assert (mag.magazine_dir / aid / "bundle.v1.json").is_file()
