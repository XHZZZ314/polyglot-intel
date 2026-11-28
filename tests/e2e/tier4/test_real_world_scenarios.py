"""Tier 4 real-world multi-feature end-to-end scenario tests (Scenarios 1–12)."""

from __future__ import annotations

import base64
import copy
import datetime as dt
import json
import os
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
    REQUIRED_TABLES,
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
    get_ingest_adapter,
    get_llm_adapter,
    get_magazine_adapter,
    get_pdf_adapter,
    get_pyproject_path,
    get_r2_adapter,
    get_sla_adapter,
    get_supabase_adapter,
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


def _seed_article_via_api(
    client: Any,
    user_id: str,
    *,
    url: str,
    lang: str,
    domain: str,
    title: str,
    content_text: str,
) -> dict[str, Any]:
    res = client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": user_id,
            "url": url,
            "lang": lang,
            "domain": domain,
            "title": title,
            "content_text": content_text,
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["article"]


# ---------------------------------------------------------------------------
# Scenario 1 (EN Finance Full L0 -> Obsidian Vault Loop)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F01")
@pytest.mark.feature("F04")
@pytest.mark.feature("F05")
@pytest.mark.feature("F07")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F14")
@pytest.mark.feature("F15")
@pytest.mark.feature("F16")
@pytest.mark.feature("F17")
@pytest.mark.feature("F18")
@pytest.mark.feature("F19")
def test_tier4_s01_en_finance_yield_curve_full_l0_to_vault_loop(
    isolated_state: Any,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    client = get_api_client(user_id=uid, state=isolated_state)

    trigger_pipeline_and_wait(client, "/api/pipelines/run-ingest", {"user_id": uid, "max_l2": 2})
    articles = client.get("/api/articles", params={"user_id": uid, "funnel_stage": "L2_BUNDLE"}).json()["articles"]
    en_art = next((a for a in articles if a["lang"] == "en"), articles[0])

    aid = en_art["id"]
    bundle_res = client.get(f"/api/articles/{aid}/bundle", params={"user_id": uid})
    assert bundle_res.status_code == 200, bundle_res.text
    bundle = bundle_res.json()
    assert validate_study_bundle(bundle) == []
    assert bundle["lang"] == "en"

    audio_key = bundle["audioTrack"]["r2Key"]
    audio_resp = client.get(f"/api/media/{audio_key}", params={"user_id": uid})
    assert audio_resp.status_code == 200
    assert audio_resp.content.startswith(b"OggS")
    assert b"OpusHead" in audio_resp.content[:128]

    sla = get_sla_adapter()
    annotated = sla.annotate_article(
        ["Although sovereign funding markets absorbed heavy duration supply, long-end term premia widened sharply."],
        "en",
        "finance",
        {},
        {},
    )
    assert annotated["target_count"] >= 1
    # v3.1 intentionally removed mechanical X-Ray spans in offline non-LLM mode; schema lists remain present.
    assert isinstance(annotated["paragraphs"][0]["sentences"][0]["xray"]["subjectRanges"], list)

    first_pid = bundle["paragraphs"][0]["pid"]

    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(mag, Path):
        sync_row = {
            **en_art,
            "funnel_stage": "L2_BUNDLE",
            "expires_at": None,
            "published_at": now_iso,
            "created_at": now_iso,
        }
        probe = _run_ts_probe(
            mag,
            """
import { MemoryMagazineBackend, readLocalBundle, syncMagazine } from "./offlineMagazine";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  const syncRes = await syncMagazine([cfg.art], {
    userId: cfg.uid,
    nowIso: cfg.nowIso,
    backend,
    bundlesById: { [cfg.art.id]: cfg.bundle },
    fetchAssetBytes: async () => Uint8Array.from(cfg.audioBytes),
  });
  const localBundle = await readLocalBundle(cfg.art.id, backend);
  const localAudioSize = await backend.getFileSize(`magazine/${cfg.art.id}/narration.opus`);
  return { syncedIds: syncRes.syncedIds, hasBundle: localBundle !== null, localAudioSize };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "uid": uid,
                        "nowIso": now_iso,
                        "art": sync_row,
                        "bundle": bundle,
                        "audioBytes": list(audio_resp.content),
                    }
                )
            },
        )
        assert aid in probe["syncedIds"]
        assert probe["hasBundle"] is True
        assert probe["localAudioSize"] > 0
    else:
        mag.sync_magazine([en_art], {aid: bundle})
        assert (mag.magazine_dir / aid / "bundle.v1.json").is_file()

    tts = get_tts_adapter()
    memo_opus = tts.synthesize_single("Check curve convexity spillover.", lang="en").opus_bytes
    memo_b64 = base64.b64encode(memo_opus).decode("ascii")
    flag_res = client.post(
        "/api/commute/flags",
        json={
            "user_id": uid,
            "event_id": f"evt-s01-{uuid.uuid4().hex[:8]}",
            "article_id": aid,
            "paragraph_id": first_pid,
            "selected_text": "bear steepening",
            "audio_sec": 12.5,
            "track_hint": "both",
            "voice_memo_base64": memo_b64,
        },
    )
    assert flag_res.status_code == 200, flag_res.text
    flag = flag_res.json()["flag"]
    memo_key = flag["voice_memo_r2_key"]

    trigger_pipeline_and_wait(client, "/api/pipelines/run-flag-prewarmer", {"user_id": uid})
    assert client.get(f"/api/media/{memo_key}", params={"user_id": uid}).status_code == 404

    inbox = client.get("/api/commute/inbox", params={"user_id": uid, "inbox_status": "prewarmed"}).json()["flags"]
    target_flag = next(f for f in inbox if f["id"] == flag["id"])
    assert target_flag["inbox_status"] == "prewarmed"

    track_a = client.post(
        "/api/workbench/track-a",
        json={
            "user_id": uid,
            "flag_id": flag["id"],
            "article_id": aid,
            "selected_text": "bear steepening",
            "lang": "en",
        },
    )
    assert track_a.status_code == 200, track_a.text
    assert track_a.json()["spoken_text"].strip()

    preview = client.post(
        "/api/tts/preview",
        json={"user_id": uid, "text": track_a.json()["spoken_text"], "lang": "en"},
    )
    assert preview.status_code == 200
    preview_bytes = base64.b64decode(preview.json()["audio_base64"])
    assert preview_bytes.startswith(b"OggS")

    track_b = client.post(
        "/api/workbench/track-b",
        json={
            "user_id": uid,
            "article_id": aid,
            "domain": "finance",
            "chip_type": "transmission_path",
            "question": "How does long-end yield curve steepening impact global bank NIM spreads?",
        },
    )
    assert track_b.status_code == 200, track_b.text
    assert len(track_b.json()["causal_points"]) >= 1
    assert track_b.json()["steelman_counter"].strip()

    purify = client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "dossier_slug": "bis-yield-curve-shift",
            "dossier_title": "BIS Yield Curve Shift",
            "domain": "finance",
            "article_id": aid,
            "paragraph_anchor": first_pid,
            "core_claim": "Bear steepening raises duration risk across dealer balance sheets",
            "causal_dominoes": ["Long-end yields rise", "Convexity hedging accelerates", "Term premia reprice"],
            "counter_steelman": "Pension demand for long duration caps yields at key spread levels",
            "key_foreign_expressions": ["bear steepening", "term premia"],
        },
    )
    assert purify.status_code == 200, purify.text
    dossier = purify.json()["dossier"]
    card = purify.json()["thesis_card"]
    did = dossier["id"]

    exported = client.post(f"/api/dossiers/{did}/export-markdown", json={"user_id": uid})
    assert exported.status_code == 200, exported.text
    md_text = exported.json()["markdown"]
    assert f"[[{aid}#{first_pid}]]" in md_text
    assert "Bear steepening raises duration risk" in md_text

    exp = get_exporter_adapter(vault_dir=tmp_path / "vault")
    if isinstance(exp, Path):
        ts_exp = _run_ts_probe(
            exp,
            """
import { buildDossierMarkdown } from "./markdownExporter";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const md = buildDossierMarkdown(cfg.dos, [cfg.card]);
  return { md };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"dos": dossier, "card": card})},
        )
        assert f"[[{aid}#{first_pid}]]" in ts_exp["md"]
        assert "[[bis-yield-curve-shift]]" in ts_exp["md"]
    else:
        off_exp = exp.export_dossier_markdown(dossier, [card])
        assert f"[[{aid}#{first_pid}]]" in off_exp["markdown"]
        assert Path(off_exp["file_path"]).is_file()


# ---------------------------------------------------------------------------
# Scenario 2 (JA Finance BoJ Rate Hike Relay, False-Friend & Kana Unlock)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F01")
@pytest.mark.feature("F09")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F17")
@pytest.mark.feature("F18")
@pytest.mark.feature("F20")
def test_tier4_s02_ja_finance_boj_rate_hike_relay_false_friend_and_kana_unlock(
    isolated_state: Any,
) -> None:
    uid = str(uuid.uuid4())
    client = get_api_client(user_id=uid, state=isolated_state)

    trigger_pipeline_and_wait(client, "/api/pipelines/run-ingest", {"user_id": uid, "max_l2": 3})
    all_articles = client.get("/api/articles", params={"user_id": uid}).json()["articles"]
    langs = {a["lang"] for a in all_articles}
    assert {"en", "ja", "de"}.issubset(langs)
    cluster_ids = {a["same_event_cluster_id"] for a in all_articles if a.get("same_event_cluster_id")}
    assert len(cluster_ids) >= 1

    l2_articles = [a for a in all_articles if a["funnel_stage"] == "L2_BUNDLE"]
    assert l2_articles
    ordered_l2 = sorted(l2_articles, key=lambda a: (0 if a["lang"] == "ja" else 1))
    relay_art = None
    bundle = None
    for cand in ordered_l2:
        b = client.get(f"/api/articles/{cand['id']}/bundle", params={"user_id": uid}).json()
        assert validate_study_bundle(b) == []
        rel = b.get("triLingualRelayAttach") or {}
        if rel.get("jaAtomic"):
            relay_art = cand
            bundle = b
            break
    assert relay_art is not None and bundle is not None

    relay = bundle["triLingualRelayAttach"]
    assert "jaAtomic" in relay and relay["jaAtomic"]["bunsetsuTokens"]
    assert len(relay["jaAtomic"]["verbLego"]) >= 1
    assert len(relay["jaAtomic"]["activatedKana"]) >= 1

    sla = get_sla_adapter()
    ja_annotated = sla.annotate_article(
        ["日銀は追加利上げを丁寧に検討している。"],
        "ja",
        "finance",
        {},
        {},
    )
    assert ja_annotated["target_count"] >= 1

    track_a = client.post(
        "/api/workbench/track-a",
        json={
            "user_id": uid,
            "article_id": relay_art["id"],
            "selected_text": "検討",
            "lang": "ja",
        },
    )
    assert track_a.status_code == 200, track_a.text
    ffs_ja = track_a.json().get("false_friends") or []
    assert any(f.get("term") == "検討" and f.get("misleadingZh") for f in ffs_ja)

    fsrs_r1 = client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {
                    "event_id": f"s02-mcq-{uuid.uuid4().hex[:8]}",
                    "kind": "mcq_answer",
                    "lang": "ja",
                    "lemma": "利上げ",
                    "is_correct": True,
                }
            ],
        },
    )
    assert fsrs_r1.status_code == 200, fsrs_r1.text
    s1 = fsrs_r1.json()["updated_items"][0]["fsrs_stability"]

    fsrs_r2 = client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {
                    "event_id": f"s02-card-{uuid.uuid4().hex[:8]}",
                    "kind": "card_review",
                    "lang": "ja",
                    "lemma": "利上げ",
                    "rating": 4,
                }
            ],
        },
    )
    assert fsrs_r2.status_code == 200, fsrs_r2.text
    s2 = fsrs_r2.json()["updated_items"][0]["fsrs_stability"]
    assert s2 >= s1

    dash = get_dashboard_adapter()
    if isinstance(dash, Path):
        metrics_resp = client.get("/api/dashboard/metrics", params={"user_id": uid})
        assert metrics_resp.status_code == 200
        assert metrics_resp.json()["kana_phonics_matrix"]["total_kana"] == 92
        relay_panel = repo_root() / "apps/client/src/features/commute/TriLingualRelayPanel.tsx"
        kana_panel = dash / "KanaPhonicsMatrixPanel.tsx"
        assert relay_panel.is_file() and "jaAtomic" in relay_panel.read_text(encoding="utf-8")
        assert kana_panel.is_file() and "92" in kana_panel.read_text(encoding="utf-8")
    else:
        dash.unlock_phonemes(uid, "ja", relay["jaAtomic"]["activatedKana"])
        matrix = dash.compute_metrics(uid)["kana_phonics_matrix"]
        assert matrix["total_kana"] == 92
        assert set(relay["jaAtomic"]["activatedKana"]).issubset(set(matrix["unlocked_kana"]))


# ---------------------------------------------------------------------------
# Scenario 3 (DE Finance Zinswende Billion False-Friend, Satzklammer & Phonics)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F01")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F17")
@pytest.mark.feature("F18")
@pytest.mark.feature("F20")
def test_tier4_s03_de_finance_zinswende_billion_false_friend_satzklammer_phonics(
    isolated_state: Any,
) -> None:
    uid = str(uuid.uuid4())
    client = get_api_client(user_id=uid, state=isolated_state)

    trigger_pipeline_and_wait(client, "/api/pipelines/run-ingest", {"user_id": uid, "max_l2": 3})
    all_articles = client.get("/api/articles", params={"user_id": uid}).json()["articles"]
    l2_articles = [a for a in all_articles if a["funnel_stage"] == "L2_BUNDLE"]
    assert l2_articles
    ordered_l2 = sorted(l2_articles, key=lambda a: (0 if a["lang"] == "de" else 1))
    relay_art = None
    bundle = None
    for cand in ordered_l2:
        b = client.get(f"/api/articles/{cand['id']}/bundle", params={"user_id": uid}).json()
        assert validate_study_bundle(b) == []
        rel = b.get("triLingualRelayAttach") or {}
        if rel.get("deAtomic"):
            relay_art = cand
            bundle = b
            break
    assert relay_art is not None and bundle is not None

    de_atomic = bundle["triLingualRelayAttach"]["deAtomic"]
    assert len(de_atomic["compoundSplits"]) >= 1
    assert len(de_atomic["activatedPhonemes"]) >= 1
    arc = de_atomic["satzklammerArc"]
    assert 0 <= arc["auxRange"][0] < arc["auxRange"][1]
    assert arc["auxRange"][1] < arc["verbEndRange"][0] < arc["verbEndRange"][1] <= len(de_atomic["headline"])

    track_a = client.post(
        "/api/workbench/track-a",
        json={
            "user_id": uid,
            "article_id": relay_art["id"],
            "selected_text": "Billion",
            "lang": "de",
        },
    )
    assert track_a.status_code == 200, track_a.text
    ffs_de = track_a.json().get("false_friends") or []
    assert any(f.get("term") == "Billion" and f.get("actualMeaning") for f in ffs_de)

    dash = get_dashboard_adapter()
    if isinstance(dash, Path):
        metrics_resp = client.get("/api/dashboard/metrics", params={"user_id": uid})
        assert metrics_resp.status_code == 200
        assert metrics_resp.json()["kana_phonics_matrix"]["total_phonemes"] == 24
        relay_panel = repo_root() / "apps/client/src/features/commute/TriLingualRelayPanel.tsx"
        kana_panel = dash / "KanaPhonicsMatrixPanel.tsx"
        assert relay_panel.is_file() and "deAtomic" in relay_panel.read_text(encoding="utf-8")
        assert kana_panel.is_file() and "24" in kana_panel.read_text(encoding="utf-8")
    else:
        dash.unlock_phonemes(uid, "de", de_atomic["activatedPhonemes"])
        matrix = dash.compute_metrics(uid)["kana_phonics_matrix"]
        assert matrix["total_phonemes"] == 24
        assert set(de_atomic["activatedPhonemes"]).issubset(set(matrix["unlocked_phonemes"]))


# ---------------------------------------------------------------------------
# Scenario 4 (EN AI Paper: arXiv HTML + Docling CPU WebP/SVG & Inline Peek)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F01")
@pytest.mark.feature("F04")
@pytest.mark.feature("F12")
@pytest.mark.feature("F15")
@pytest.mark.feature("F17")
@pytest.mark.feature("F18")
def test_tier4_s04_en_ai_paper_arxiv_and_docling_cpu_webp_svg_inline_peek(
    isolated_state: Any,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    cfg = get_config_adapter()
    assert cfg.cpu_only is True

    pdf = get_pdf_adapter()
    arxiv = pdf.clean_arxiv("2611.04444", article_id=str(uuid.uuid4()), user_id=uid)
    assert arxiv["cpu_only"] is True
    formulas = [a for a in arxiv["inlineAssets"] if a["kind"] == "formula"]
    assert formulas and "<svg" in formulas[0]["svgFormula"]

    client = get_api_client(user_id=uid, state=isolated_state)
    pdf_bytes = b"%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\nSparse Mixture-of-Experts Routing Equations\n%%EOF\n"
    ing = client.post(
        "/api/ingest/pdf",
        files={"file": ("sparse_moe_routing.pdf", pdf_bytes, "application/pdf")},
        data={"user_id": uid, "domain": "ai", "title": "Sparse MoE Routing Economics"},
    )
    assert ing.status_code == 200, ing.text
    art = ing.json()["article"]
    assert art["ingest_origin"] == "manual_pdf"
    assert art["is_pinned"] is True

    bundle = client.get(f"/api/articles/{art['id']}/bundle", params={"user_id": uid}).json()
    assert validate_study_bundle(bundle) == []
    assert bundle["sourceMeta"]["hasLocalPdf"] is True

    assets = [a for p in bundle["paragraphs"] for a in p["inlineAssets"]]
    assert len(assets) >= 1
    assert any(a.get("r2ImageKey", "").endswith(".webp") for a in assets)
    assert all(a.get("audioIntuitionZh") for a in assets)
    formulas_in_bundle = [a for a in assets if a.get("kind") == "formula"]
    if formulas_in_bundle:
        assert any(a.get("svgFormula") and "<svg" in a["svgFormula"] for a in formulas_in_bundle)

    webp_key = next(a["r2ImageKey"] for a in assets if a.get("r2ImageKey", "").endswith(".webp"))
    if webp_key.startswith(f"users/{uid}/"):
        media = client.get(f"/api/media/{webp_key}", params={"user_id": uid})
        assert media.status_code == 200
        assert len(media.content) > 0
    if "pdf_clean" in ing.json():
        pdf_assets = ing.json()["pdf_clean"]["inlineAssets"]
        assert any(a.get("r2ImageKey", "").startswith(f"users/{uid}/") and a["r2ImageKey"].endswith(".webp") for a in pdf_assets)

    bad = client.post(
        "/api/ingest/pdf",
        files={"file": ("not_a_pdf.txt", b"plain text without pdf header", "text/plain")},
        data={"user_id": uid, "domain": "ai"},
    )
    assert bad.status_code == 422

    if resolve_subsystem("commute_ui") == "real":
        inline_peek = repo_root() / "apps/client/src/features/commute/InlinePeekCapsule.tsx"
        assert inline_peek.is_file()
        assert "svgFormula" in inline_peek.read_text(encoding="utf-8")
        seg_ts = repo_root() / "apps/client/src/features/commute/sentenceSegmentation.ts"
        svg_probe = _run_ts_probe(
            seg_ts,
            """
import { sanitizeSvgFormula } from "./sentenceSegmentation";
export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  return { cleaned: sanitizeSvgFormula(cfg.svg || "") };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"svg": formulas[0]["svgFormula"]})},
        )
        assert "<svg" in svg_probe["cleaned"]


# ---------------------------------------------------------------------------
# Scenario 5 (EN Geopolitics Bookmarklet -> Track B Steelman -> Dossier)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F06")
@pytest.mark.feature("F10")
@pytest.mark.feature("F14")
@pytest.mark.feature("F15")
@pytest.mark.feature("F18")
@pytest.mark.feature("F19")
def test_tier4_s05_en_geopolitics_bookmarklet_track_b_steelman_and_dossier(
    isolated_state: Any,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    schema = {
        "type": "object",
        "required": ["hypothesis"],
        "properties": {"hypothesis": {"type": "string"}},
    }
    ag_llm = get_llm_adapter(
        "antigravity",
        transport=lambda _p, _a: json.dumps({"hypothesis": "Export controls shift assembly hub"}),
    )
    gm_llm = get_llm_adapter("gemini", api_key="geo-byok-s05", offline_mock=True)
    assert ag_llm.generate_structured("Test structured geopolitics JSON", schema)["hypothesis"]
    gm_out = gm_llm.generate_structured("Generate geopolitics thesis JSON", schema)
    assert isinstance(gm_out, dict) and gm_out["hypothesis"]

    client = get_api_client(user_id=uid, state=isolated_state)
    art1 = _seed_article_via_api(
        client,
        uid,
        url="https://www.brookings.edu/articles/export-controls-2026/",
        lang="en",
        domain="politics",
        title="Brookings: Semiconductor export controls and supply re-routing",
        content_text="Targeted export controls force fab equipment suppliers to reconfigure regional assemblies.",
    )
    art2 = _seed_article_via_api(
        client,
        uid,
        url="https://www.csis.org/analysis/sanctions-bypass-corridors-2026/",
        lang="en",
        domain="politics",
        title="CSIS: Intermediary corridors cushion semiconductor restrictions",
        content_text="Third-country transshipment corridors partially offset bilateral export control friction.",
    )
    assert art1["ingest_origin"] == "bookmarklet"
    assert art1["domain"] == "politics"

    flag_res = client.post(
        "/api/commute/flags",
        json={
            "user_id": uid,
            "event_id": f"evt-s05-{uuid.uuid4().hex[:8]}",
            "article_id": art1["id"],
            "paragraph_id": "p1",
            "selected_text": "export controls",
            "audio_sec": 8.0,
            "track_hint": "track_b_domain",
        },
    )
    assert flag_res.status_code == 200
    trigger_pipeline_and_wait(client, "/api/pipelines/run-flag-prewarmer", {"user_id": uid})

    tb = client.post(
        "/api/workbench/track-b",
        json={
            "user_id": uid,
            "article_id": art1["id"],
            "domain": "politics",
            "chip_type": "winners_losers",
            "question": "Who gains and who loses as export controls fragment foundry capacity?",
        },
    )
    assert tb.status_code == 200, tb.text
    assert len(tb.json()["causal_points"]) >= 1
    assert tb.json()["steelman_counter"].strip()

    p1 = client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "dossier_slug": "sanctions-supply-chain",
            "dossier_title": "Sanctions & Supply Chain",
            "domain": "politics",
            "article_id": art1["id"],
            "paragraph_anchor": "p1",
            "core_claim": "Leading-edge export controls slow indigenous lithography scaling",
            "causal_dominoes": ["EUV licenses halted", "Yield ramp delayed"],
            "counter_steelman": "Domestic packaging innovation substitutes for node shrinkage",
            "key_foreign_expressions": ["transshipment corridor"],
        },
    )
    assert p1.status_code == 200, p1.text
    p2 = client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "dossier_slug": "sanctions-supply-chain",
            "dossier_title": "Sanctions & Supply Chain",
            "domain": "politics",
            "article_id": art2["id"],
            "paragraph_anchor": "p2",
            "core_claim": "Intermediary hubs absorb mature-node demand spikes",
            "causal_dominoes": ["Customs routing diversifies", "Compliance premiums widen"],
            "counter_steelman": "Secondary sanctions tighten enforcement across hubs",
            "key_foreign_expressions": ["secondary sanctions"],
        },
    )
    assert p2.status_code == 200, p2.text
    did = p2.json()["dossier"]["id"]

    exp_res = client.post(f"/api/dossiers/{did}/export-markdown", json={"user_id": uid})
    assert exp_res.status_code == 200, exp_res.text
    md = exp_res.json()["markdown"]
    assert f"[[{art1['id']}#p1]]" in md
    assert f"[[{art2['id']}#p2]]" in md

    exp = get_exporter_adapter(vault_dir=tmp_path / "vault")
    if isinstance(exp, Path):
        ts_exp = _run_ts_probe(
            exp,
            """
import { buildDossierMarkdown } from "./markdownExporter";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const md = buildDossierMarkdown(cfg.dos, cfg.cards);
  return { md };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "dos": p2.json()["dossier"],
                        "cards": [p1.json()["thesis_card"], p2.json()["thesis_card"]],
                    }
                )
            },
        )
        assert f"[[{art1['id']}#p1]]" in ts_exp["md"]
        assert f"[[{art2['id']}#p2]]" in ts_exp["md"]
    else:
        off_exp = exp.export_dossier_markdown(
            p2.json()["dossier"], [p1.json()["thesis_card"], p2.json()["thesis_card"]]
        )
        assert f"[[{art1['id']}#p1]]" in off_exp["markdown"]
        assert f"[[{art2['id']}#p2]]" in off_exp["markdown"]


# ---------------------------------------------------------------------------
# Scenario 6 (Subway Flight-Mode Sync -> Double-Tap Memo -> Idempotent Outbox)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F04")
@pytest.mark.feature("F05")
@pytest.mark.feature("F08")
@pytest.mark.feature("F14")
@pytest.mark.feature("F16")
@pytest.mark.feature("F17")
@pytest.mark.feature("F21")
def test_tier4_s06_subway_flight_mode_sync_double_tap_memo_and_idempotent_outbox(
    isolated_state: Any,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    client = get_api_client(user_id=uid, state=isolated_state)

    art = _seed_article_via_api(
        client,
        uid,
        url="https://www.ft.com/content/subway-flight-mode-sync-2026",
        lang="en",
        domain="finance",
        title="Subway Commute Audio & Outbox Synchronization",
        content_text="Central bank liquidity buffers remained ample during quarter-end repo settlement.",
    )
    aid = art["id"]
    bundle = client.get(f"/api/articles/{aid}/bundle", params={"user_id": uid}).json()

    tts = get_tts_adapter()
    opus_bytes = tts.synthesize_single("Repo liquidity spreads tightened before quarter end.", lang="en").opus_bytes
    assert opus_bytes.startswith(b"OggS")
    memo_b64 = base64.b64encode(opus_bytes).decode("ascii")

    bridge_ts = repo_root() / "apps/client/src/lib/nativeAudioBridge.ts"
    if resolve_subsystem("android") == "real" or bridge_ts.is_file():
        bridge_probe = _run_ts_probe(
            bridge_ts,
            """
import { nativeAudioBridge } from "./nativeAudioBridge";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const vibrated: number[] = [];
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { vibrate: (ms: number) => { vibrated.push(ms); return true; } },
  });
  try {
    const events: any[] = [];
    const sub = await nativeAudioBridge.addListener("onDoubleTapFlag", (e) => events.push(e));
    await nativeAudioBridge.loadAndPlay({
      articleId: cfg.aid,
      paragraphId: "p1",
      filePath: "magazine/p1.opus",
      startSec: 9.5,
    });
    await nativeAudioBridge.triggerHapticFlagFeedback();
    nativeAudioBridge.emitSimulatedDoubleTapFlag();
    const startRes = await nativeAudioBridge.startVoiceMemo({ maxDurationSec: 15, flagId: "subway-1" });
    const stopRes = await nativeAudioBridge.stopVoiceMemo();
    await sub.remove();
    return { events, vibrated, startRes, stopRes };
  } finally {
    if (origNavDesc) Object.defineProperty(globalThis, "navigator", origNavDesc);
    nativeAudioBridge.resetForTesting();
  }
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"aid": aid})},
        )
        assert bridge_probe["events"][0]["articleId"] == aid
        assert bridge_probe["events"][0]["currentPositionSec"] == pytest.approx(9.5)
        assert bridge_probe["vibrated"][0] == 40
        assert bridge_probe["startRes"]["started"] is True
        assert bridge_probe["stopRes"]["durationSec"] <= 10.0

    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    fsrs_evt_id = f"subway-fsrs-{uuid.uuid4().hex[:8]}"
    flag_evt_id = f"subway-flag-{uuid.uuid4().hex[:8]}"

    if isinstance(mag, Path):
        sync_art = {**art, "funnel_stage": "L2_BUNDLE", "expires_at": None, "published_at": now_iso, "created_at": now_iso}
        mag_probe = _run_ts_probe(
            mag,
            """
import { MemoryMagazineBackend, enqueueOutboxEvent, listOutboxEvents, syncMagazine } from "./offlineMagazine";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  await syncMagazine([cfg.art], {
    userId: cfg.uid,
    nowIso: cfg.nowIso,
    backend,
    bundlesById: { [cfg.art.id]: cfg.bundle },
    fetchAssetBytes: async () => Uint8Array.from(cfg.opusBytes),
  });
  const ev1 = {
    id: cfg.fsrsEvtId,
    type: "fsrs_event" as const,
    createdAt: cfg.nowIso,
    payload: { event_id: cfg.fsrsEvtId, kind: "paragraph_pass", lang: "en", lemma: "repo liquidity" },
  };
  const ev2 = {
    id: cfg.flagEvtId,
    type: "commute_flag" as const,
    createdAt: cfg.nowIso,
    payload: { event_id: cfg.flagEvtId, article_id: cfg.art.id, paragraph_id: "p1", audio_sec: 9.5, track_hint: "both" },
  };
  await enqueueOutboxEvent(ev1, backend);
  const dup = await enqueueOutboxEvent(ev1, backend);
  await enqueueOutboxEvent(ev2, backend);
  const queued = await listOutboxEvents(backend);
  return { dupAdded: dup.added, count: queued.length };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "uid": uid,
                        "nowIso": now_iso,
                        "art": sync_art,
                        "bundle": bundle,
                        "opusBytes": list(opus_bytes),
                        "fsrsEvtId": fsrs_evt_id,
                        "flagEvtId": flag_evt_id,
                    }
                )
            },
        )
        assert mag_probe["dupAdded"] is False
        assert mag_probe["count"] == 2
    else:
        mag.sync_magazine([art], {aid: bundle})
        mag.enqueue_outbox_event({"event_id": fsrs_evt_id, "kind": "paragraph_pass", "lang": "en", "lemma": "repo liquidity"})
        assert len(json.loads(mag.outbox_path.read_text(encoding="utf-8"))) >= 1

    # Flush idempotently twice to server API
    fsrs_payload = {
        "user_id": uid,
        "events": [{"event_id": fsrs_evt_id, "kind": "paragraph_pass", "lang": "en", "lemma": "repo liquidity"}],
    }
    f1 = client.post("/api/fsrs/events", json=fsrs_payload)
    f2 = client.post("/api/fsrs/events", json=fsrs_payload)
    assert f1.status_code == 200 and f2.status_code == 200
    assert f1.json()["applied"] == 1
    assert f2.json()["applied"] == 0
    assert f2.json()["skipped_duplicates"] == 1

    flag_payload = {
        "user_id": uid,
        "event_id": flag_evt_id,
        "article_id": aid,
        "paragraph_id": "p1",
        "selected_text": "liquidity buffers",
        "audio_sec": 9.5,
        "track_hint": "both",
        "voice_memo_base64": memo_b64,
    }
    g1 = client.post("/api/commute/flags", json=flag_payload)
    g2 = client.post("/api/commute/flags", json=flag_payload)
    assert g1.status_code == 200 and g2.status_code == 200
    assert g1.json()["flag"]["id"] == g2.json()["flag"]["id"]

    memo_key = g1.json()["flag"]["voice_memo_r2_key"]
    assert client.get(f"/api/media/{memo_key}", params={"user_id": uid}).status_code == 200

    trigger_pipeline_and_wait(client, "/api/pipelines/run-flag-prewarmer", {"user_id": uid})
    assert client.get(f"/api/media/{memo_key}", params={"user_id": uid}).status_code == 404

    inbox = client.get("/api/commute/inbox", params={"user_id": uid, "inbox_status": "prewarmed"}).json()["flags"]
    final_flag = next(f for f in inbox if f["id"] == g1.json()["flag"]["id"])
    assert final_flag["inbox_status"] == "prewarmed"
    assert final_flag["voice_memo_transcript"]


# ---------------------------------------------------------------------------
# Scenario 7 (Morning Digest Controlled-Vocab Radio & FSRS Settlement)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F07")
@pytest.mark.feature("F09")
@pytest.mark.feature("F10")
@pytest.mark.feature("F13")
@pytest.mark.feature("F15")
@pytest.mark.feature("F17")
def test_tier4_s07_morning_digest_controlled_vocab_radio_and_fsrs_settlement(
    isolated_state: Any,
) -> None:
    uid = str(uuid.uuid4())
    now = dt.datetime.now(dt.timezone.utc)
    now_iso = now.isoformat().replace("+00:00", "Z")
    due_iso = (now + dt.timedelta(hours=2)).isoformat().replace("+00:00", "Z")

    sb, r2 = get_api_backing_adapters(isolated_state)
    sb.ensure_default_profile(uid)
    for i in range(10):
        sb.upsert_lexical_entry(
            {
                "user_id": uid,
                "lang": "en",
                "lemma": f"tier1-due-{i}",
                "zh_core_gloss": f"到期词汇_{i}",
                "scaffold_tier": 1,
                "fsrs_state": 2,
                "fsrs_stability": 4.5,
                "next_review_at": due_iso,
            }
        )
    for j in range(5):
        sb.upsert_lexical_entry(
            {
                "user_id": uid,
                "lang": "en",
                "lemma": f"tier3-known-{j}",
                "zh_core_gloss": f"已掌握_{j}",
                "scaffold_tier": 3,
                "fsrs_state": 2,
                "fsrs_stability": 180.0,
                "next_review_at": due_iso,
            }
        )
    digest = get_digest_adapter(supabase=sb, r2=r2)
    digest_res = digest.generate_morning_digest(uid, now_iso=now_iso)
    assert 10 <= len(digest_res["target_lemmas"]) <= 15
    for excluded in [f"tier3-known-{j}" for j in range(5)]:
        assert excluded not in digest_res["target_lemmas"]
    tts_obj = getattr(digest, "tts", None)
    last_req = getattr(tts_obj, "last_request_payload", None) if tts_obj is not None else None
    if isinstance(last_req, dict) and last_req.get("input"):
        script_turns = last_req["input"][0]["content"]
        digest_script = "".join(t["text"] for t in script_turns)
    else:
        digest_script = " ".join(
            s["rawText"]
            for p in digest_res["bundle"]["paragraphs"]
            for s in p["sentences"]
            if s.get("rawText")
        ).strip()
    assert 180 <= count_digest_words(digest_script, "en") <= 250
    assert digest_res["bundle"]["renderMode"] == "PULSE_CARD"
    assert digest_res["article"]["funnel_stage"] == "MORNING_DIGEST"

    client = get_api_client(user_id=uid, state=isolated_state)
    seed = client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {
                    "event_id": f"seed-s07-{k}-{uuid.uuid4().hex[:8]}",
                    "kind": "card_review",
                    "lang": "en",
                    "lemma": f"digest-lemma-{k}",
                    "rating": 3,
                }
                for k in range(4)
            ],
        },
    )
    assert seed.status_code == 200
    before = {u["lemma"]: u["fsrs_stability"] for u in seed.json()["updated_items"]}

    _, payload = trigger_pipeline_and_wait(
        client, "/api/pipelines/run-morning-digest", {"user_id": uid}
    )
    art = payload.get("article") or {}
    assert art.get("funnel_stage") == "MORNING_DIGEST" or payload.get("target_lemmas") is not None
    audio_key = art.get("r2_audio_key") or payload.get("audio_r2_key")
    if audio_key:
        media = client.get(f"/api/media/{audio_key}", params={"user_id": uid})
        assert media.status_code == 200
        assert media.content.startswith(b"OggS")

    settle = client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {
                    "event_id": f"pass-s07-{uuid.uuid4().hex[:8]}",
                    "kind": "paragraph_pass",
                    "lang": "en",
                    "lemma": "digest-lemma-0",
                },
                {
                    "event_id": f"look-s07-{uuid.uuid4().hex[:8]}",
                    "kind": "lookup",
                    "lang": "en",
                    "lemma": "digest-lemma-1",
                },
            ],
        },
    )
    assert settle.status_code == 200, settle.text
    updated = {u["lemma"]: u for u in settle.json()["updated_items"]}
    assert updated["digest-lemma-0"]["fsrs_stability"] > before["digest-lemma-0"]
    assert updated["digest-lemma-1"]["fsrs_stability"] < before["digest-lemma-1"]
    assert updated["digest-lemma-1"]["lapses"] >= 1


# ---------------------------------------------------------------------------
# Scenario 8 (Zero-Debt 72h Metabolism & 7-Day Fluency Loop Retention)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F02")
@pytest.mark.feature("F04")
@pytest.mark.feature("F05")
@pytest.mark.feature("F11")
@pytest.mark.feature("F15")
@pytest.mark.feature("F16")
def test_tier4_s08_zero_debt_72h_metabolism_and_7day_fluency_loop_retention(
    isolated_state: Any,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    now = dt.datetime.now(dt.timezone.utc)
    now_iso = now.isoformat().replace("+00:00", "Z")
    old_90h = (now - dt.timedelta(hours=90)).isoformat().replace("+00:00", "Z")
    old_8d = (now - dt.timedelta(days=8)).isoformat().replace("+00:00", "Z")
    old_30d = (now - dt.timedelta(days=30)).isoformat().replace("+00:00", "Z")

    sb, r2 = get_api_backing_adapters(isolated_state)
    sb.ensure_default_profile(uid)

    archetypes = [
        ("exp-unpinned", "L1_PULSE", False, "unread", old_90h, old_90h, None),
        ("pinned-keep", "L2_BUNDLE", True, "unread", None, old_90h, None),
        ("comp-8d", "L2_BUNDLE", False, "completed", None, old_8d, old_8d),
        ("fluency-30d", "L2_BUNDLE", False, "fluency_loop", None, old_30d, old_8d),
    ]
    rows: list[dict[str, Any]] = []
    for suffix, stage, is_pinned, status, exp_at, pub_at, comp_at in archetypes:
        aid = str(uuid.uuid4())
        audio_key = r2.build_audio_key(uid, aid)
        bundle_key = r2.build_bundle_key(uid, aid)
        r2.upload_bytes(audio_key, b"OggS\x00\x02OpusHead" + suffix.encode("ascii"), "audio/ogg")
        b = copy.deepcopy(sample_study_bundle)
        b["articleId"] = aid
        r2.upload_bytes(bundle_key, json.dumps(b).encode("utf-8"), "application/json")
        row = sb.upsert_article(
            {
                "id": aid,
                "user_id": uid,
                "funnel_stage": stage,
                "ingest_origin": "auto_feed",
                "source_url": f"https://example.com/{aid}",
                "lang": "en",
                "domain": "finance",
                "title": f"Article {suffix}",
                "is_pinned": is_pinned,
                "read_status": status,
                "expires_at": exp_at,
                "published_at": pub_at,
                "r2_bundle_key": bundle_key,
                "r2_audio_key": audio_key,
            }
        )
        rows.append({**row, "created_at": pub_at, "completed_at": comp_at})

    sb.metabolize_expired_articles(uid, now_iso=now_iso)
    after_exp = sb.get_article(rows[0]["id"], uid)
    after_pin = sb.get_article(rows[1]["id"], uid)
    after_flu = sb.get_article(rows[3]["id"], uid)
    assert after_exp is not None and after_exp["funnel_stage"] == "COLD_ARCHIVE"
    assert after_pin is not None and after_pin["funnel_stage"] == "L2_BUNDLE"
    assert after_flu is not None and after_flu["funnel_stage"] == "L2_BUNDLE"

    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    bundles = {}
    sync_rows = [{**rows[0], "funnel_stage": "L2_BUNDLE"}, *rows[1:]]
    for r in sync_rows:
        b = copy.deepcopy(sample_study_bundle)
        b["articleId"] = r["id"]
        bundles[r["id"]] = b

    if isinstance(mag, Path):
        sync_probe_rows = [
            {**r, "published_at": now_iso, "created_at": now_iso}
            if r["id"] in {rows[0]["id"], rows[2]["id"]}
            else dict(r)
            for r in sync_rows
        ]
        mag_probe = _run_ts_probe(
            mag,
            """
import { MemoryMagazineBackend, syncMagazine, runRollingDecay, readLocalBundle } from "./offlineMagazine";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = new MemoryMagazineBackend();
  await syncMagazine(cfg.syncRows, {
    bundlesById: cfg.bundles,
    fetchAssetBytes: async () => new Uint8Array([79, 103, 103, 83]),
    nowIso: cfg.nowIso,
    backend,
  });
  const compMeta = JSON.parse((await backend.readText(`magazine/${cfg.compId}/meta.json`)) || "{}");
  compMeta.completed_at = cfg.old8dIso;
  await backend.writeText(`magazine/${cfg.compId}/meta.json`, JSON.stringify(compMeta));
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
  const sizes: Record<string, number> = {};
  for (const r of cfg.syncRows) {
    sizes[r.id] = await backend.getFileSize(`magazine/${r.id}/narration.opus`);
  }
  const hasCompJson = (await readLocalBundle(cfg.compId, backend)) !== null;
  return { decay, sizes, hasCompJson };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "syncRows": sync_probe_rows,
                        "bundles": bundles,
                        "expId": rows[0]["id"],
                        "compId": rows[2]["id"],
                        "fluId": rows[3]["id"],
                        "old8dIso": old_8d,
                        "nowIso": now_iso,
                    }
                )
            },
        )
        assert mag_probe["sizes"][rows[0]["id"]] == 0
        assert mag_probe["sizes"][rows[1]["id"]] > 0
        assert mag_probe["sizes"][rows[2]["id"]] == 0 and mag_probe["hasCompJson"] is True
        assert mag_probe["sizes"][rows[3]["id"]] > 0
    else:
        mag.sync_magazine(sync_rows, bundles)
        mag.run_decay({rows[0]["id"]}, now_iso=now_iso)
        assert not (mag.magazine_dir / rows[0]["id"] / "narration.opus").exists()
        assert (mag.magazine_dir / rows[1]["id"] / "narration.opus").is_file()
        assert not (mag.magazine_dir / rows[2]["id"] / "narration.opus").exists()
        assert (mag.magazine_dir / rows[3]["id"] / "narration.opus").is_file()

    exp_api_id = str(uuid.uuid4())
    exp_api_audio = r2.build_audio_key(uid, exp_api_id)
    r2.upload_bytes(exp_api_audio, b"OggS\x00\x02OpusHead-exp-api", "audio/ogg")
    sb.upsert_article(
        {
            "id": exp_api_id,
            "user_id": uid,
            "funnel_stage": "L1_PULSE",
            "ingest_origin": "auto_feed",
            "original_url": f"https://example.com/{exp_api_id}",
            "lang": "en",
            "domain": "finance",
            "title": "Article exp-api-unpinned",
            "is_pinned": False,
            "read_status": "unread",
            "expires_at": old_90h,
            "published_at": old_90h,
            "r2_audio_key": exp_api_audio,
        }
    )

    client = get_api_client(user_id=uid, state=isolated_state)
    _, met_body = trigger_pipeline_and_wait(
        client, "/api/pipelines/metabolize", {"user_id": uid}
    )
    assert exp_api_id in met_body["archived_ids"]
    assert exp_api_audio in met_body["purged_audio_keys"]
    assert rows[1]["id"] not in met_body["archived_ids"]
    assert rows[3]["id"] not in met_body["archived_ids"]
    after_api_exp = sb.get_article(exp_api_id, uid)
    assert after_api_exp is not None and after_api_exp["funnel_stage"] == "COLD_ARCHIVE"
    assert r2.exists(exp_api_audio) is False


# ---------------------------------------------------------------------------
# Scenario 9 (Cross-Lingual Concept Promotion L1 -> L3 Folding & Transfer)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F05")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F15")
@pytest.mark.feature("F20")
def test_tier4_s09_cross_lingual_concept_promotion_l1_to_l3_folding_and_transfer(
    isolated_state: Any,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    sb, _ = get_api_backing_adapters(isolated_state)
    sb.ensure_default_profile(uid)

    sla = get_sla_adapter()
    folded_concepts = {
        "carry_trade_unwind": {
            "canonical_key": "carry_trade_unwind",
            "domain": "finance",
            "depth_level": 3,
            "trilingual_terms": {
                "en": "Yen Carry Trade Unwind",
                "ja": "円キャリー取引の巻き戻し",
                "de": "Auflösung von Yen-Carry-Trades",
            },
        }
    }
    before = sla.annotate_article(
        ["Understanding carry_trade_unwind (Yen Carry Trade Unwind) reveals cross-border funding stress."],
        "en",
        "finance",
        {},
        {},
    )
    after_en = sla.annotate_article(
        ["Understanding carry_trade_unwind (Yen Carry Trade Unwind) reveals cross-border funding stress."],
        "en",
        "finance",
        {},
        folded_concepts,
    )
    after_ja = sla.annotate_article(
        ["円キャリー取引の巻き戻し (carry_trade_unwind) が加速した。"],
        "ja",
        "finance",
        {},
        folded_concepts,
    )
    # v3.1 intentionally removed paragraph auto-folding; concept depth feeds heatmap & transfer leverage.
    assert before["paragraphs"][0]["isFoldedL1Concept"] is False
    assert after_en["paragraphs"][0]["isFoldedL1Concept"] is False
    assert after_en["paragraphs"][0]["foldedSummaryZh"] is None
    assert after_ja["paragraphs"][0]["isFoldedL1Concept"] is False
    assert after_ja["paragraphs"][0]["foldedSummaryZh"] is None
    b = copy.deepcopy(sample_study_bundle)
    b["paragraphs"] = after_en["paragraphs"]
    assert validate_study_bundle(b) == []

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

    client = get_api_client(user_id=uid, state=isolated_state)
    api_metrics = client.get("/api/dashboard/metrics", params={"user_id": uid})
    assert api_metrics.status_code == 200
    body = api_metrics.json()
    assert len(body["concept_heatmap"]) == 27
    l2_fin = [
        c
        for c in body["concept_heatmap"]
        if c["domain"] == "finance" and c["depth_level"] == 2
    ]
    assert {c["lang"]: c["count"] for c in l2_fin} == {"en": 1, "ja": 1, "de": 1}
    assert body["transfer_audit"]["cross_lingual_leverage_pct"] > 0.0

    dash = get_dashboard_adapter(sb)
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
            env_extra={"PROBE_CFG": json.dumps({"cells": body["concept_heatmap"]})},
        )
        assert probe["count"] == 27
        assert probe["finL2"] == {"en": 1, "ja": 1, "de": 1}
    else:
        metrics = dash.compute_metrics(uid)
        assert len(metrics["concept_heatmap"]) == 27
        assert metrics["transfer_audit"]["cross_lingual_leverage_pct"] > 0.0


# ---------------------------------------------------------------------------
# Scenario 10 (Bloomberg 4-Dashboards Compounding Audit Over Simulated Progress)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F09")
@pytest.mark.feature("F15")
@pytest.mark.feature("F19")
@pytest.mark.feature("F20")
def test_tier4_s10_bloomberg_four_dashboards_compounding_audit(
    isolated_state: Any,
) -> None:
    uid = str(uuid.uuid4())
    client = get_api_client(user_id=uid, state=isolated_state)
    prose = (
        "Sovereign disinflation, convexity hedging, deleveraging dynamics, "
        "and cross-border rehypothecation reshape global duration spreads."
    )
    art = _seed_article_via_api(
        client,
        uid,
        url="https://www.bis.org/publ/bloomberg-audit-s10.htm",
        lang="en",
        domain="finance",
        title="Bloomberg Audit Baseline Article",
        content_text=prose,
    )

    seed = client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {
                    "event_id": f"s10-base-{i}-{uuid.uuid4().hex[:8]}",
                    "kind": "card_review",
                    "lang": lang,
                    "lemma": f"baseline-{lang}-{i}",
                    "rating": 2,
                }
                for i, lang in enumerate(["en", "ja", "de"])
            ],
        },
    )
    assert seed.status_code == 200, seed.text

    m_before = client.get("/api/dashboard/metrics", params={"user_id": uid})
    assert m_before.status_code == 200
    before = m_before.json()
    assert before["transfer_audit"]["tier3_mastered"] == 0
    assert len(before["escape_curve"]) >= 1
    assert len(before["scissors_metrics"]) >= 1

    master_events: list[dict[str, Any]] = [
        {
            "event_id": f"s10-slash-{idx}-{uuid.uuid4().hex[:8]}",
            "kind": "slash_mastered",
            "lang": lang,
            "lemma": lemma,
        }
        for idx, (lang, lemma) in enumerate(
            [
                ("en", "disinflation"),
                ("en", "convexity"),
                ("en", "deleveraging"),
                ("en", "rehypothecation"),
                ("ja", "利上げ"),
                ("ja", "長期金利"),
                ("de", "Zinswende"),
                ("de", "Leitzins"),
            ]
        )
    ]
    master_events.extend(
        [
            {
                "event_id": f"s10-rev-1-{uuid.uuid4().hex[:8]}",
                "kind": "card_review",
                "lang": "en",
                "lemma": "yield curve",
                "rating": 4,
            },
            {
                "event_id": f"s10-rev-2-{uuid.uuid4().hex[:8]}",
                "kind": "card_review",
                "lang": "ja",
                "lemma": "金融正常化",
                "rating": 4,
            },
        ]
    )
    upd = client.post("/api/fsrs/events", json={"user_id": uid, "events": master_events})
    assert upd.status_code == 200, upd.text

    # Ingest a follow-up article after mastery and record a silent reading session (v3.1 honest metrics)
    art_after = _seed_article_via_api(
        client,
        uid,
        url="https://www.bis.org/publ/bloomberg-audit-s10-followup.htm",
        lang="en",
        domain="finance",
        title="Bloomberg Audit Follow-Up Article",
        content_text=prose,
    )
    tel = client.post(
        "/api/telemetry/reading-session",
        json={
            "user_id": uid,
            "article_id": art_after["id"],
            "lang": "en",
            "words_read": 250,
            "active_reading_sec": 60.0,
            "audio_playing": False,
        },
    )
    assert tel.status_code == 200, tel.text

    pur = client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "dossier_slug": "bloomberg-compounding-audit",
            "dossier_title": "Bloomberg Compounding Audit",
            "domain": "finance",
            "article_id": art["id"],
            "paragraph_anchor": "p1",
            "core_claim": "Sustained lexical mastery compresses scaffolding demand across domains",
            "causal_dominoes": ["Tier 3 mastered grows", "Scaffolds per 1k drop"],
            "counter_steelman": "New technical sub-domains temporarily raise lookup density",
            "key_foreign_expressions": ["Zinswende", "利上げ"],
        },
    )
    assert pur.status_code == 200, pur.text

    m_after = client.get("/api/dashboard/metrics", params={"user_id": uid})
    assert m_after.status_code == 200
    after = m_after.json()
    assert after["transfer_audit"]["tier3_mastered"] >= 6
    assert after["kana_phonics_matrix"]["total_kana"] == 92
    assert after["kana_phonics_matrix"]["total_phonemes"] == 24
    assert after["escape_curve"][-1]["coverage_pct"] > before["escape_curve"][-1]["coverage_pct"]
    assert after["scissors_metrics"][-1]["scaffolds_per_1k"] <= before["scissors_metrics"][-1]["scaffolds_per_1k"]
    assert after["scissors_metrics"][-1]["reading_wpm"] >= before["scissors_metrics"][-1]["reading_wpm"]


# ---------------------------------------------------------------------------
# Scenario 11 (Android Native, CI APK Pipeline, Compliance & BYOK Isolation)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F02")
@pytest.mark.feature("F03")
@pytest.mark.feature("F06")
@pytest.mark.feature("F21")
@pytest.mark.feature("F22")
@pytest.mark.feature("F23")
def test_tier4_s11_android_ci_compliance_and_byok_isolation_seams(
    isolated_state: Any,
    tmp_path: Path,
) -> None:
    manifest_text = get_contract_path("android_manifest_xml").read_text(encoding="utf-8")
    svc_text = get_contract_path("commute_media_service_kt").read_text(encoding="utf-8")
    plg_text = get_contract_path("native_audio_bridge_plugin_kt").read_text(encoding="utf-8")
    assert "FOREGROUND_SERVICE_MEDIA_PLAYBACK" in manifest_text
    if resolve_subsystem("android") == "real":
        assert "WAKE_LOCK" in manifest_text
    assert "CommuteMediaService" in svc_text
    assert "NativeAudioBridgePlugin" in plg_text

    wf_text = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
    ps1_text = get_contract_path("init_keystore_ps1").read_text(encoding="utf-8")
    sh_text = get_contract_path("init_keystore_sh").read_text(encoding="utf-8")
    assert "ubuntu-latest" in wf_text
    assert "keytool" in ps1_text and "keytool" in sh_text
    assert "BEGIN RSA PRIVATE KEY" not in wf_text and "AIza" not in wf_text
    scanner = get_compliance_scanner()

    env_map = parse_env_file(get_contract_path("env_example"))
    assert "SUPABASE_SERVICE_ROLE_KEY" in env_map
    assert "VITE_SUPABASE_ANON_KEY" in env_map
    cfg = get_config_adapter()
    assert cfg.cpu_only is True
    assert scanner.scan_cuda_dependencies(get_pyproject_path()) == []

    sql_ddl = inspect_sql_ddl(get_contract_path("initial_schema_sql").read_text(encoding="utf-8"))
    assert sql_ddl["has_rls_in_comments"] is True
    assert sql_ddl["has_active_rls"] is False
    for tbl in REQUIRED_TABLES:
        assert tbl in sql_ddl["tables"]

    clean_root = repo_root() if resolve_subsystem("compliance") == "real" else tmp_path / "clean"
    if not clean_root.exists():
        clean_root.mkdir(parents=True)
        (clean_root / "app.py").write_text("ok = True\n", encoding="utf-8")
    assert scanner.scan_forbidden_personal_features(clean_root) == []

    seams = scanner.scan_byok_seams(
        repo_root() if (resolve_subsystem("compliance") == "real" and resolve_subsystem("llm") == "real") else None
    )
    assert all(seams.values()), f"Broken BYOK seams: {seams}"

    with pytest.raises(PermissionError):
        ag_alt = get_llm_adapter("antigravity", user_id=ALT_USER_ID)
        ag_alt.generate_text("owner check")
    ag = get_llm_adapter("antigravity", user_id=DEFAULT_USER_ID)
    assert ag.generate_text("owner check")

    for dep_model in DEPRECATED_GEMINI_MODELS[:2]:
        with pytest.raises((ValueError, RuntimeError)):
            gm = get_llm_adapter("gemini", user_id=DEFAULT_USER_ID, api_key="key-alpha", model=dep_model, offline_mock=True)
            gm.generate_text("deprecated model test")

    g_a = get_llm_adapter("gemini", user_id=DEFAULT_USER_ID, api_key="key-alpha", model=CURRENT_GEMINI_MODELS[0], offline_mock=True)
    g_b = get_llm_adapter("gemini", user_id=ALT_USER_ID, api_key="key-beta", model=CURRENT_GEMINI_MODELS[0], offline_mock=True)
    assert g_a.generate_text("audit tenant") != g_b.generate_text("audit tenant")

    client = get_api_client(user_id=DEFAULT_USER_ID, state=isolated_state)
    owner_art = _seed_article_via_api(
        client,
        DEFAULT_USER_ID,
        url="https://www.bis.org/publ/tenant-boundary-s11.htm",
        lang="en",
        domain="finance",
        title="Tenant Boundary Article",
        content_text="Owner-scoped intelligence article.",
    )
    assert client.get(f"/api/articles/{owner_art['id']}/bundle", params={"user_id": ALT_USER_ID}).status_code == 404
    assert client.get(f"/api/media/{owner_art['r2_audio_key']}", params={"user_id": DEFAULT_USER_ID}).status_code == 200
    assert client.get(f"/api/media/{owner_art['r2_audio_key']}", params={"user_id": ALT_USER_ID}).status_code == 403


# ---------------------------------------------------------------------------
# Scenario 12 (Trilingual AI MoE Relay & Fast Deck Causal Domino Recall)
# ---------------------------------------------------------------------------


@pytest.mark.tier4
@pytest.mark.feature("F01")
@pytest.mark.feature("F09")
@pytest.mark.feature("F11")
@pytest.mark.feature("F15")
@pytest.mark.feature("F17")
@pytest.mark.feature("F19")
def test_tier4_s12_trilingual_ai_moe_relay_and_fast_deck_causal_domino_recall(
    isolated_state: Any,
    tmp_path: Path,
) -> None:
    uid = str(uuid.uuid4())
    client = get_api_client(user_id=uid, state=isolated_state)

    en_art = _seed_article_via_api(
        client,
        uid,
        url="https://arxiv.org/abs/2611.99999",
        lang="en",
        domain="ai",
        title="Sparse MoE Load Balancing Cuts Inference Cost 40%",
        content_text="Auxiliary load balancing keeps token routing balanced across expert shards.",
    )
    ja_art = _seed_article_via_api(
        client,
        uid,
        url="https://zenn.dev/ai-infra/articles/moe-load-balancing",
        lang="ja",
        domain="ai",
        title="疎なMoEモデルの負荷分散が推論コストを40%削減",
        content_text="補助損失によるトークンルーティングの均等化がGPU稼働率を引き上げる。",
    )
    de_art = _seed_article_via_api(
        client,
        uid,
        url="https://www.heise.de/news/MoE-Inferenz-Effizienz-2026.html",
        lang="de",
        domain="ai",
        title="Sparsame MoE-Architekturen senken Inferenzkosten drastisch",
        content_text="Dynamisches Token-Routing reduziert den Speicherbedarf im Rechenzentrum.",
    )

    sb, r2 = get_api_backing_adapters(isolated_state)
    ingest = get_ingest_adapter(supabase=sb, r2=r2)
    moe_trilingual_items = [
        {
            "same_event_cluster_id": "33333333-3333-4333-8333-333333333333",
            "lang": "en",
            "domain": "ai",
            "title": "Sparse MOE GPU Inference Cuts Cost 40% in 2026",
            "original_url": "https://example.org/ai/moe-2026-en",
            "text": "Auxiliary MOE load balancing keeps GPU token routing efficient with quantization in 2026.",
        },
        {
            "same_event_cluster_id": "33333333-3333-4333-8333-333333333333",
            "lang": "ja",
            "domain": "ai",
            "title": "疎なMOEモデルが2026年のGPU推論コストを40%削減",
            "original_url": "https://zenn.dev/ai-infra/articles/moe-2026-ja",
            "text": "MOE の補助損失による負荷分散が GPU 稼働率を高め、2026年の推論コストを40%削減した。",
        },
        {
            "same_event_cluster_id": "33333333-3333-4333-8333-333333333333",
            "lang": "de",
            "domain": "ai",
            "title": "Sparsame MOE KI-Modell Architektur senkt GPU Kosten 2026 um 40%",
            "original_url": "https://www.heise.de/news/moe-2026-de.html",
            "text": "Dynamisches MOE Routing im KI-Modell senkt 2026 den GPU Speicherbedarf um 40%.",
        },
    ]
    funnel_res = ingest.run_funnel(moe_trilingual_items, user_id=uid, max_l2=3)
    assert funnel_res["l2_count"] >= 1
    stored_relay = sb.list_articles(uid)
    relay_clusters = {a["same_event_cluster_id"] for a in stored_relay if a.get("same_event_cluster_id")}
    assert len(relay_clusters) == 1
    clustered_l2 = next(
        a for a in stored_relay if a["lang"] == "en" and a["funnel_stage"] == "L2_BUNDLE"
    )
    clustered_bundle = r2.download_json(clustered_l2["r2_bundle_key"])
    assert validate_study_bundle(clustered_bundle) == []
    assert clustered_bundle["triLingualRelayAttach"]["jaAtomic"]["bunsetsuTokens"]
    assert clustered_bundle["triLingualRelayAttach"]["deAtomic"]["compoundSplits"]

    en_bundle = client.get(f"/api/articles/{en_art['id']}/bundle", params={"user_id": uid}).json()
    ja_bundle = client.get(f"/api/articles/{ja_art['id']}/bundle", params={"user_id": uid}).json()
    de_bundle = client.get(f"/api/articles/{de_art['id']}/bundle", params={"user_id": uid}).json()
    assert validate_study_bundle(en_bundle) == []
    assert validate_study_bundle(ja_bundle) == []
    assert validate_study_bundle(de_bundle) == []
    assert ja_bundle["triLingualRelayAttach"]["jaAtomic"]["bunsetsuTokens"]
    assert de_bundle["triLingualRelayAttach"]["deAtomic"]["compoundSplits"]

    pur = client.post(
        "/api/dossiers/purify",
        json={
            "user_id": uid,
            "dossier_slug": "moe-inference-economics",
            "dossier_title": "MoE Inference Economics",
            "domain": "ai",
            "article_id": en_art["id"],
            "paragraph_anchor": "p1",
            "core_claim": "Sparse MoE load balancing halves active FLOPs per generated token",
            "causal_dominoes": [
                "Router balances expert utilization",
                "KV-cache bandwidth becomes bottleneck",
                "Quantized MoE weights restore throughput",
            ],
            "counter_steelman": "All-to-all dispatch latency erodes gains on small batch sizes",
            "key_foreign_expressions": ["負荷分散", "Token-Routing", "moe_load_balancing"],
            "lemmas": [{"lang": "ja", "lemma": "負荷分散", "zh_core_gloss": "负载均衡"}],
        },
    )
    assert pur.status_code == 200, pur.text
    dossier = pur.json()["dossier"]
    card = pur.json()["thesis_card"]
    did = dossier["id"]

    rev = client.post(
        "/api/fsrs/events",
        json={
            "user_id": uid,
            "events": [
                {
                    "event_id": f"s12-thesis-{uuid.uuid4().hex[:8]}",
                    "kind": "thesis_review",
                    "thesis_card_id": card["id"],
                    "rating": 4,
                },
                {
                    "event_id": f"s12-ja-{uuid.uuid4().hex[:8]}",
                    "kind": "card_review",
                    "lang": "ja",
                    "lemma": "負荷分散",
                    "rating": 4,
                },
            ],
        },
    )
    assert rev.status_code == 200, rev.text
    updated_entries = rev.json()["updated_items"]
    assert len(updated_entries) >= 1
    assert any(u["fsrs_stability"] > 3.0 for u in updated_entries)
    assert all(u["next_review_at"] for u in updated_entries)

    dossiers_state = client.get("/api/dossiers", params={"user_id": uid}).json()
    saved_tc = next(c for c in dossiers_state["thesis_cards"] if c["id"] == card["id"])
    assert saved_tc["fsrs_stability"] > card["fsrs_stability"]

    exp_res = client.post(f"/api/dossiers/{did}/export-markdown", json={"user_id": uid})
    assert exp_res.status_code == 200, exp_res.text
    md = exp_res.json()["markdown"]
    assert "domain: ai" in md
    assert f"[[{en_art['id']}#p1]]" in md
    assert "Router balances expert utilization" in md
    assert "KV-cache bandwidth becomes bottleneck" in md
    assert "Quantized MoE weights restore throughput" in md
    assert "All-to-all dispatch latency erodes gains on small batch sizes" in md

    exp = get_exporter_adapter(vault_dir=tmp_path / "vault")
    if isinstance(exp, Path):
        ts_exp = _run_ts_probe(
            exp,
            """
import { buildDossierMarkdown } from "./markdownExporter";
export default async function main() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const md = buildDossierMarkdown(cfg.dos, [cfg.card]);
  return { md };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"dos": dossier, "card": card})},
        )
        assert "domain: ai" in ts_exp["md"]
        assert f"[[{en_art['id']}#p1]]" in ts_exp["md"]
        assert "[[負荷分散]]" in ts_exp["md"]
    else:
        off_exp = exp.export_dossier_markdown(dossier, [card])
        assert "domain: ai" in off_exp["markdown"]
        assert f"[[{en_art['id']}#p1]]" in off_exp["markdown"]
        assert "Router balances expert utilization" in off_exp["markdown"]
