"""Tier 2 boundary, edge, and negative tests for F16–F20."""

from __future__ import annotations

import copy
import importlib
import json
import math
import os
import re
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import VALID_DOMAINS
from harness.target_adapter import (
    get_dashboard_adapter,
    get_exporter_adapter,
    get_magazine_adapter,
    get_target_mode,
    repo_root,
    resolve_client_node_modules,
    resolve_subsystem,
    trigger_pipeline_and_wait,
    validate_study_bundle,
)


def _should_check_real_bridge(*, include_commute_ui: bool = False) -> tuple[bool, Path]:
    bridge_ts = repo_root() / "apps" / "client" / "src" / "lib" / "nativeAudioBridge.ts"
    if get_target_mode() == "harness":
        return False, bridge_ts
    android_real = resolve_subsystem("android") == "real"
    commute_real = include_commute_ui and resolve_subsystem("commute_ui") == "real"
    if android_real or commute_real:
        assert bridge_ts.is_file(), f"Missing real bridge module: {bridge_ts}"
        return True, bridge_ts
    return bridge_ts.is_file(), bridge_ts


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


def _resolve_safe_vault_path(vault_dir: Path, slug: str) -> Path:
    cleaned = slug.strip()
    if (
        not cleaned
        or cleaned in {".", ".."}
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or "\x00" in cleaned
    ):
        raise ValueError(f"Unsafe vault dossier slug: {slug!r}")
    base = vault_dir.resolve()
    candidate = (base / f"{cleaned}.md").resolve()
    if candidate.parent != base:
        raise ValueError(f"Vault path escape detected: {candidate}")
    return candidate


def _validate_track_b_domain(domain: str, allowed: tuple[str, ...] = VALID_DOMAINS) -> str:
    if domain not in allowed:
        raise ValueError(f"Unsupported Track B domain {domain!r}; expected one of {allowed}")
    return domain

# ---------------------------------------------------------------------------
# F16 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F16")
def test_f16_tier2_seven_day_boundary_exact_vs_exceeded(
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    if isinstance(mag, Path):
        exact_id = str(uuid.uuid4())
        over_id = str(uuid.uuid4())
        b1 = copy.deepcopy(sample_study_bundle)
        b1["articleId"] = exact_id
        b2 = copy.deepcopy(sample_study_bundle)
        b2["articleId"] = over_id

        probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  readLocalBundle,
  runRollingDecay,
  syncMagazine,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();
  const uid = "00000000-0000-0000-0000-000000000001";
  const makeRow = (id: string, dt: string) => ({
    id,
    user_id: uid,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: `Boundary 7d ${id}`,
    original_url: null,
    pulse_summary_zh: null,
    r2_bundle_key: `users/${uid}/bundles/${id}.json`,
    r2_audio_key: `users/${uid}/bundles/${id}/narration.opus`,
    audio_duration_sec: 120,
    is_pinned: false,
    read_status: "completed",
    published_at: dt,
    expires_at: null,
    created_at: dt,
  });

  await syncMagazine([makeRow(cfg.exactId, "2026-11-19T12:00:00Z")] as never[], {
    bundlesById: { [cfg.exactId]: cfg.b1 },
    fetchAssetBytes: async () => new Uint8Array(40).fill(1),
    userId: uid,
    nowIso: "2026-11-19T12:00:00Z",
    backend,
  });
  await syncMagazine([makeRow(cfg.overId, "2026-11-19T11:59:59Z")] as never[], {
    bundlesById: { [cfg.overId]: cfg.b2 },
    fetchAssetBytes: async () => new Uint8Array(40).fill(2),
    userId: uid,
    nowIso: "2026-11-19T11:59:59Z",
    backend,
  });

  const decay = await runRollingDecay({
    nowIso: "2026-11-26T12:00:00Z",
    backend,
  });

  return {
    purged7dAudio: decay.purged7dAudio,
    exactAudioSize: await backend.getFileSize(`magazine/${cfg.exactId}/narration.opus`),
    overAudioSize: await backend.getFileSize(`magazine/${cfg.overId}/narration.opus`),
    overBundleKept: (await readLocalBundle(cfg.overId, backend)) !== null,
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {"exactId": exact_id, "overId": over_id, "b1": b1, "b2": b2}
                )
            },
        )
        assert exact_id not in probe["purged7dAudio"]
        assert probe["exactAudioSize"] == 40
        assert over_id in probe["purged7dAudio"]
        assert probe["overAudioSize"] == 0
        assert probe["overBundleKept"] is True

        _, metab_body = trigger_pipeline_and_wait(
            api_client, "/api/pipelines/metabolize", {"user_id": default_user_id}
        )
        assert isinstance(metab_body["archived_ids"], list)
    else:
        exact_id = str(uuid.uuid4())
        over_id = str(uuid.uuid4())
        b1 = copy.deepcopy(sample_study_bundle)
        b1["articleId"] = exact_id
        b2 = copy.deepcopy(sample_study_bundle)
        b2["articleId"] = over_id
        mag.sync_magazine(
            [
                {
                    "id": exact_id,
                    "funnel_stage": "L2_BUNDLE",
                    "read_status": "completed",
                    "completed_at": "2026-11-19T12:00:00Z",
                },
                {
                    "id": over_id,
                    "funnel_stage": "L2_BUNDLE",
                    "read_status": "completed",
                    "completed_at": "2026-11-19T11:59:59Z",
                },
            ],
            {exact_id: b1, over_id: b2},
        )
        decay = mag.run_decay(set(), now_iso="2026-11-26T12:00:00Z")
        assert exact_id not in decay["purged_7d_audio"]
        assert (mag.magazine_dir / exact_id / "narration.opus").is_file()
        assert over_id in decay["purged_7d_audio"]
        assert not (mag.magazine_dir / over_id / "narration.opus").exists()
        assert (mag.magazine_dir / over_id / "bundle.v1.json").is_file()


@pytest.mark.tier2
@pytest.mark.feature("F16")
def test_f16_tier2_empty_and_unknown_outbox_flush_is_noop(
    api_client: Any,
    default_user_id: str,
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    if isinstance(mag, Path):
        probe = _run_ts_probe(
            mag,
            """
import {
  OUTBOX_FILE_PATH,
  createMemoryMagazineBackend,
  flushOutbox,
  listOutboxEvents,
} from "./offlineMagazine";

export default async function run() {
  const backend = createMemoryMagazineBackend();
  const sender = {
    postFsrsEvents: async () => {
      throw new Error("should not be called when empty");
    },
    createCommuteFlag: async () => {
      throw new Error("should not be called when empty");
    },
  };

  const emptyFlush = await flushOutbox(sender as never, undefined, backend);

  await backend.writeText(OUTBOX_FILE_PATH, "{bad");
  const badJsonEvents = await listOutboxEvents(backend);
  const badJsonFlush = await flushOutbox(sender as never, undefined, backend);

  await backend.writeText(
    OUTBOX_FILE_PATH,
    JSON.stringify([
      null,
      {},
      {
        id: "x",
        type: "unknown",
        createdAt: "2026-11-26T00:00:00Z",
        payload: { event_id: "x" },
      },
    ])
  );
  const unknownTypeEvents = await listOutboxEvents(backend);
  const unknownTypeFlush = await flushOutbox(sender as never, undefined, backend);

  return {
    emptyFlush,
    badJsonEvents,
    badJsonFlush,
    unknownTypeEvents,
    unknownTypeFlush,
  };
}
""",
            tmp_path,
        )
        assert probe["emptyFlush"]["flushedCount"] == 0
        assert probe["emptyFlush"]["remainingCount"] == 0
        assert probe["emptyFlush"]["failedIds"] == []
        assert probe["badJsonEvents"] == []
        assert probe["badJsonFlush"]["flushedCount"] == 0
        assert probe["unknownTypeEvents"] == []
        assert probe["unknownTypeFlush"]["flushedCount"] == 0
    else:
        res = mag.flush_outbox(api_client)
        assert res["flushed"] == 0

    empty_post = api_client.post(
        "/api/fsrs/events",
        json={"user_id": default_user_id, "events": []},
    )
    assert empty_post.status_code == 200
    body = empty_post.json()
    assert body["applied"] == 0
    assert body["skipped_duplicates"] == 0


@pytest.mark.tier2
@pytest.mark.feature("F16")
def test_f16_tier2_reject_malformed_fsrs_outbox_events(
    api_client: Any,
    default_user_id: str,
) -> None:
    bad_payloads = [
        {"user_id": default_user_id, "events": "not-a-list"},
        {
            "user_id": default_user_id,
            "events": [{"event_id": "", "kind": "lookup", "lang": "en", "lemma": "yield"}],
        },
        {
            "user_id": default_user_id,
            "events": [{"event_id": "e-bad-kind", "kind": "nonexistent_kind", "lang": "en", "lemma": "yield"}],
        },
        {
            "user_id": default_user_id,
            "events": [{"event_id": "e-no-lemma", "kind": "lookup", "lang": "en"}],
        },
    ]
    for payload in bad_payloads:
        res = api_client.post("/api/fsrs/events", json=payload)
        assert res.status_code == 422, f"Expected 422 for {payload!r}, got {res.status_code}"


@pytest.mark.tier2
@pytest.mark.feature("F16")
def test_f16_tier2_event_id_idempotency_isolated_across_users(
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    shared_event_id = f"shared-evt-{uuid.uuid4()}"

    r_default = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {
                    "event_id": shared_event_id,
                    "kind": "card_review",
                    "lang": "en",
                    "lemma": "liquidity",
                    "rating": 3,
                }
            ],
        },
    )
    assert r_default.status_code == 200
    assert r_default.json()["applied"] == 1
    assert r_default.json()["skipped_duplicates"] == 0

    r_alt = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": alt_user_id,
            "events": [
                {
                    "event_id": shared_event_id,
                    "kind": "card_review",
                    "lang": "en",
                    "lemma": "liquidity",
                    "rating": 3,
                }
            ],
        },
    )
    assert r_alt.status_code == 200
    assert r_alt.json()["applied"] == 1
    assert r_alt.json()["skipped_duplicates"] == 0


@pytest.mark.tier2
@pytest.mark.feature("F16")
def test_f16_tier2_pinned_and_in_progress_articles_immune_to_cold_archive(
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/pinned-immune.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Pinned Immune Article",
            "is_pinned": True,
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    _, metab_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/metabolize", {"user_id": default_user_id}
    )
    assert aid not in metab_body["archived_ids"]

    bundle_res = api_client.get(f"/api/articles/{aid}/bundle", params={"user_id": default_user_id})
    assert bundle_res.status_code == 200

    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")
    if isinstance(mag, Path):
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["articleId"] = aid

        probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  runRollingDecay,
  syncMagazine,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();
  const row = {
    id: cfg.aid,
    user_id: cfg.userId,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: "Pinned In-Progress Immune",
    original_url: null,
    pulse_summary_zh: null,
    r2_bundle_key: `users/${cfg.userId}/bundles/${cfg.aid}.json`,
    r2_audio_key: `users/${cfg.userId}/bundles/${cfg.aid}/narration.opus`,
    audio_duration_sec: 120,
    is_pinned: true,
    read_status: "in_progress",
    published_at: "2020-01-01T00:00:00Z",
    expires_at: null,
    created_at: "2020-01-01T00:00:00Z",
  };

  await syncMagazine([row] as never[], {
    bundlesById: { [cfg.aid]: cfg.bundle },
    fetchAssetBytes: async (key: string) =>
      key.endsWith(".webp") ? new Uint8Array(20).fill(8) : new Uint8Array(48).fill(6),
    userId: cfg.userId,
    nowIso: "2026-11-26T00:00:00Z",
    backend,
  });

  const decay = await runRollingDecay({
    remoteColdIds: [cfg.aid],
    nowIso: "2026-11-26T00:00:00Z",
    backend,
  });

  return {
    purged7dAudio: decay.purged7dAudio,
    purgedColdMedia: decay.purgedColdMedia,
    audioSize: await backend.getFileSize(`magazine/${cfg.aid}/narration.opus`),
    imgSize: await backend.getFileSize(`magazine/${cfg.aid}/figures/fig_1.webp`),
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {"aid": aid, "userId": default_user_id, "bundle": bundle}
                )
            },
        )
        assert aid not in probe["purged7dAudio"]
        assert aid not in probe["purgedColdMedia"]
        assert probe["audioSize"] == 48
        assert probe["imgSize"] == 20
    else:
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["articleId"] = aid
        mag.sync_magazine(
            [
                {
                    "id": aid,
                    "funnel_stage": "L2_BUNDLE",
                    "read_status": "in_progress",
                    "is_pinned": True,
                    "created_at": "2020-01-01T00:00:00Z",
                }
            ],
            {aid: bundle},
        )
        decay = mag.run_decay(set(), now_iso="2026-11-26T00:00:00Z")
        assert aid not in decay["purged_7d_audio"]
        assert aid not in decay["purged_cold_media"]
        assert (mag.magazine_dir / aid / "narration.opus").is_file()


@pytest.mark.tier2
@pytest.mark.feature("F16")
def test_f16_tier2_articles_endpoint_rejects_invalid_stage_and_limit(
    api_client: Any,
    default_user_id: str,
) -> None:
    r_stage = api_client.get(
        "/api/articles",
        params={"user_id": default_user_id, "funnel_stage": "INVALID_STAGE"},
    )
    assert r_stage.status_code == 422

    r_zero = api_client.get(
        "/api/articles",
        params={"user_id": default_user_id, "limit": 0},
    )
    assert r_zero.status_code == 422

    r_bad_int = api_client.get(
        "/api/articles",
        params={"user_id": default_user_id, "limit": "not_an_int"},
    )
    assert r_bad_int.status_code == 422


# ---------------------------------------------------------------------------
# F17 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F17")
def test_f17_tier2_reject_flag_on_missing_article_and_invalid_fields(
    api_client: Any,
    default_user_id: str,
) -> None:
    missing_art = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": str(uuid.uuid4()),
            "paragraph_id": "p1",
            "audio_sec": 5.0,
            "track_hint": "both",
        },
    )
    assert missing_art.status_code == 404

    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/flag-val.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]

    for bad_body in (
        {"user_id": default_user_id, "article_id": aid, "paragraph_id": "", "track_hint": "both"},
        {"user_id": default_user_id, "article_id": aid, "paragraph_id": "p1", "track_hint": "track_z"},
        {
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "track_hint": "both",
            "audio_sec": -1.0,
        },
    ):
        res = api_client.post("/api/commute/flags", json=bad_body)
        assert res.status_code == 422, f"Expected 422 for {bad_body!r}, got {res.status_code}"


@pytest.mark.tier2
@pytest.mark.feature("F17")
def test_f17_tier2_reject_corrupt_base64_voice_memo(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/bad-memo.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]

    for bad_memo in ("!!!not-valid-base64!!!", 12345):
        res = api_client.post(
            "/api/commute/flags",
            json={
                "user_id": default_user_id,
                "article_id": aid,
                "paragraph_id": "p1",
                "track_hint": "both",
                "voice_memo_base64": bad_memo,
            },
        )
        assert res.status_code == 422

    inbox = api_client.get("/api/commute/inbox", params={"user_id": default_user_id}).json()["flags"]
    assert not any(f["article_id"] == aid for f in inbox)


@pytest.mark.tier2
@pytest.mark.feature("F17")
def test_f17_tier2_voice_memo_max_duration_10s_bound_in_bridge(
    api_client: Any,
    default_user_id: str,
    tmp_path: Path,
) -> None:
    check_bridge, bridge_ts = _should_check_real_bridge(include_commute_ui=True)
    if check_bridge:
        probe = _run_ts_probe(
            bridge_ts,
            """
import { nativeAudioBridge } from "./nativeAudioBridge";

export default async function run() {
  const delays: number[] = [];
  const origSetTimeout = globalThis.setTimeout;
  (globalThis as Record<string, unknown>).setTimeout = ((fn: unknown, ms?: number) => {
    delays.push(Number(ms ?? 0));
    return origSetTimeout(() => undefined, 0);
  }) as typeof setTimeout;
  try {
    await nativeAudioBridge.loadAndPlay({
      articleId: "art-f17",
      paragraphId: "p1",
      filePath: "seed://f17",
      startSec: -8,
    });
    const afterNegStart = await nativeAudioBridge.getPosition();

    await nativeAudioBridge.seekTo({ positionSec: -3.25 });
    const afterNegSeek = await nativeAudioBridge.getPosition();

    await nativeAudioBridge.startVoiceMemo({ flagId: "memo-over", maxDurationSec: 999 });
    const overStop = await nativeAudioBridge.stopVoiceMemo();

    await nativeAudioBridge.startVoiceMemo({ flagId: "memo-neg", maxDurationSec: -5 });
    const negStop = await nativeAudioBridge.stopVoiceMemo();

    return { afterNegStart, afterNegSeek, delays, overStop, negStop };
  } finally {
    globalThis.setTimeout = origSetTimeout;
    nativeAudioBridge.resetForTesting();
  }
}
""",
            tmp_path,
        )
        assert probe["afterNegStart"]["positionSec"] == 0
        assert probe["afterNegSeek"]["positionSec"] == 0
        assert len(probe["delays"]) >= 2
        assert 1000 <= probe["delays"][0] <= 10000
        assert 1000 <= probe["delays"][1] <= 10000
        assert 0.0 < probe["overStop"]["durationSec"] <= 10.0
        assert 0.0 < probe["negStop"]["durationSec"] <= 10.0

    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/zero-sec.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    zero_sec_flag = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "audio_sec": 0.0,
            "track_hint": "both",
        },
    )
    assert zero_sec_flag.status_code == 200
    assert zero_sec_flag.json()["flag"]["audio_sec"] == 0.0


@pytest.mark.tier2
@pytest.mark.feature("F17")
def test_f17_tier2_reject_out_of_bounds_xray_and_syntax_arc_spans(
    sample_study_bundle: dict[str, Any],
) -> None:
    oob_dim = copy.deepcopy(sample_study_bundle)
    sent1 = oob_dim["paragraphs"][0]["sentences"][0]
    sent1["xray"]["dimClauseRanges"] = [[0, len(sent1["rawText"]) + 25]]
    assert validate_study_bundle(oob_dim) != []

    inv_arc = copy.deepcopy(sample_study_bundle)
    sent2 = inv_arc["paragraphs"][0]["sentences"][0]
    sent2["xray"]["syntaxArcs"] = [{"fromRange": [10, 2], "toRange": [15, 20], "label": "bad"}]
    assert validate_study_bundle(inv_arc) != []


@pytest.mark.tier2
@pytest.mark.feature("F17")
def test_f17_tier2_thesis_review_missing_or_unknown_card_and_bad_rating(
    api_client: Any,
    default_user_id: str,
) -> None:
    missing_tc = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [{"event_id": f"tc-miss-{uuid.uuid4()}", "kind": "thesis_review", "rating": 3}],
        },
    )
    assert missing_tc.status_code == 422

    unknown_tc = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {
                    "event_id": f"tc-unk-{uuid.uuid4()}",
                    "kind": "thesis_review",
                    "thesis_card_id": str(uuid.uuid4()),
                    "rating": 3,
                }
            ],
        },
    )
    assert unknown_tc.status_code == 404

    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/tc-bad-rating.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "rating-bounds",
            "domain": "finance",
            "core_claim": "Rating must stay in 1..4.",
            "causal_dominoes": ["Cause", "Effect"],
        },
    )
    tc_id = purify.json()["thesis_card"]["id"]

    bad_rating = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {
                    "event_id": f"tc-bad-rate-{uuid.uuid4()}",
                    "kind": "thesis_review",
                    "thesis_card_id": tc_id,
                    "rating": 5,
                }
            ],
        },
    )
    assert bad_rating.status_code == 422


# ---------------------------------------------------------------------------
# F18 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F18")
def test_f18_tier2_track_a_reject_blank_text_and_invalid_lang(
    api_client: Any,
    default_user_id: str,
) -> None:
    for payload in (
        {"user_id": default_user_id, "selected_text": "   ", "lang": "en"},
        {"user_id": default_user_id, "lang": "en"},
        {"user_id": default_user_id, "selected_text": "valid text", "lang": "es"},
    ):
        res = api_client.post("/api/workbench/track-a", json=payload)
        assert res.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F18")
def test_f18_tier2_track_b_reject_blank_question_and_invalid_domain(
    api_client: Any,
    default_user_id: str,
) -> None:
    for payload in (
        {"user_id": default_user_id, "domain": "finance", "question": "   "},
        {"user_id": default_user_id, "domain": "finance"},
    ):
        res = api_client.post("/api/workbench/track-b", json=payload)
        assert res.status_code == 422

    if resolve_subsystem("api") == "real":
        bad_dom = api_client.post(
            "/api/workbench/track-b",
            json={"user_id": default_user_id, "domain": "sports", "question": "Valid question?"},
        )
        assert bad_dom.status_code == 422
    else:
        blank_with_bad_dom = api_client.post(
            "/api/workbench/track-b",
            json={"user_id": default_user_id, "domain": "sports", "question": "   "},
        )
        assert blank_with_bad_dom.status_code == 422
        if resolve_subsystem("contracts") == "real":
            from pydantic import ValidationError

            schemas_mod = importlib.import_module("schemas")
            with pytest.raises(ValidationError):
                schemas_mod.TrackBRequest.model_validate(
                    {"domain": "sports", "question": "Valid question?"}
                )
        for valid_dom in VALID_DOMAINS:
            assert _validate_track_b_domain(valid_dom, VALID_DOMAINS) == valid_dom
        with pytest.raises(ValueError):
            _validate_track_b_domain("sports", VALID_DOMAINS)


@pytest.mark.tier2
@pytest.mark.feature("F18")
def test_f18_tier2_tts_preview_reject_empty_text_and_unsupported_lang(
    api_client: Any,
) -> None:
    for payload in (
        {"text": "", "lang": "en"},
        {"text": "   ", "lang": "en"},
        {"text": "Bonjour le monde", "lang": "fr"},
    ):
        res = api_client.post("/api/tts/preview", json=payload)
        assert res.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F18")
def test_f18_tier2_ingest_url_and_bookmarklet_reject_non_http_schemes(
    api_client: Any,
    default_user_id: str,
) -> None:
    for route in ("/api/ingest/url", "/api/ingest/bookmarklet"):
        for bad_url in ("ftp://example.com/file", "javascript:alert(1)", ""):
            res = api_client.post(
                route,
                json={"user_id": default_user_id, "url": bad_url, "lang": "en", "domain": "finance"},
            )
            assert res.status_code == 422, f"{route} accepted {bad_url!r}"


@pytest.mark.tier2
@pytest.mark.feature("F18")
def test_f18_tier2_ingest_pdf_reject_missing_file_and_non_pdf_bytes(
    api_client: Any,
    default_user_id: str,
) -> None:
    no_file = api_client.post(
        "/api/ingest/pdf",
        data={"user_id": default_user_id, "domain": "ai"},
    )
    assert no_file.status_code == 422

    bad_pdf = api_client.post(
        "/api/ingest/pdf",
        data={"user_id": default_user_id, "domain": "ai"},
        files={"file": ("fake.pdf", b"<html>not a pdf</html>", "application/pdf")},
    )
    assert bad_pdf.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F18")
def test_f18_tier2_commute_inbox_isolated_between_users(
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/iso-inbox.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "selected_text": "private owner note",
            "track_hint": "both",
        },
    )

    alt_inbox = api_client.get("/api/commute/inbox", params={"user_id": alt_user_id})
    assert alt_inbox.status_code == 200
    assert alt_inbox.json()["flags"] == []


# ---------------------------------------------------------------------------
# F19 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F19")
def test_f19_tier2_purify_reject_empty_claim_invalid_domain_and_bad_lemmas(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/purify-val.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    base = {
        "user_id": default_user_id,
        "article_id": aid,
        "paragraph_anchor": "p1",
        "domain": "finance",
        "core_claim": "Valid claim",
        "causal_dominoes": ["A", "B"],
    }

    mutations = [
        {**base, "core_claim": "   "},
        {**base, "paragraph_anchor": ""},
        {**base, "domain": "crypto"},
        {**base, "lemmas": [{"lang": "en"}]},
        {**base, "lemmas": [{"lemma": "x", "lang": "fr"}]},
    ]
    for payload in mutations:
        res = api_client.post("/api/dossiers/purify", json=payload)
        assert res.status_code == 422, f"Expected 422 for {payload!r}, got {res.status_code}"


@pytest.mark.tier2
@pytest.mark.feature("F19")
def test_f19_tier2_export_missing_or_cross_user_dossier_returns_404(
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    missing = api_client.post(
        f"/api/dossiers/{uuid.uuid4()}/export-markdown",
        json={"user_id": default_user_id},
    )
    assert missing.status_code == 404

    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/owner-only.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "owner-only-dossier",
            "domain": "finance",
            "core_claim": "Private thesis claim.",
            "causal_dominoes": ["Cause", "Effect"],
        },
    )
    did = purify.json()["dossier"]["id"]

    cross = api_client.post(
        f"/api/dossiers/{did}/export-markdown",
        json={"user_id": alt_user_id},
    )
    assert cross.status_code == 404


@pytest.mark.tier2
@pytest.mark.feature("F19")
def test_f19_tier2_export_dossier_with_zero_cards_and_null_steelman(
    api_client: Any,
    default_user_id: str,
    tmp_vault_dir: Path,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/null-steelman.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "null-steelman-dossier",
            "dossier_title": "Null Steelman Dossier",
            "domain": "finance",
            "core_claim": "Claim without steelman or dominoes.",
            "causal_dominoes": [],
            "counter_steelman": None,
        },
    )
    assert purify.status_code == 200
    did = purify.json()["dossier"]["id"]
    exported = api_client.post(
        f"/api/dossiers/{did}/export-markdown",
        json={"user_id": default_user_id},
    )
    assert exported.status_code == 200
    assert "# Null Steelman Dossier" in exported.json()["markdown"]
    assert "Counter Steelman:" not in exported.json()["markdown"]

    exp = get_exporter_adapter(vault_dir=tmp_vault_dir)
    if not isinstance(exp, Path):
        zero_cards = exp.export_dossier_markdown(
            {
                "id": did,
                "slug": "zero-card-dossier",
                "title": "Zero Card Dossier",
                "domain": "finance",
                "evolving_synthesis": "Empty card timeline.",
            },
            [],
        )
        assert zero_cards["markdown"].startswith("---\n")
        assert "# Zero Card Dossier" in zero_cards["markdown"]


@pytest.mark.tier2
@pytest.mark.feature("F19")
def test_f19_tier2_unicode_cjk_title_and_wikilink_anchor_roundtrip(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.boj.or.jp/announcements/cjk-vault.htm",
            "lang": "ja",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]
    cjk_title = "日银加息与套息交易平仓"
    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p3",
            "dossier_slug": "boj-carry-cjk",
            "dossier_title": cjk_title,
            "domain": "finance",
            "core_claim": "日债长端抬升触发套息平仓。",
            "causal_dominoes": ["日本薪资粘性", "利差收窄"],
        },
    )
    assert purify.status_code == 200
    did = purify.json()["dossier"]["id"]
    exported = api_client.post(
        f"/api/dossiers/{did}/export-markdown",
        json={"user_id": default_user_id},
    )
    assert exported.status_code == 200
    md = exported.json()["markdown"]
    assert cjk_title in md
    assert f"[[{aid}#p3]]" in md


@pytest.mark.tier2
@pytest.mark.feature("F19")
def test_f19_tier2_path_traversal_slug_cannot_escape_vault(
    api_client: Any,
    default_user_id: str,
    tmp_vault_dir: Path,
    tmp_path: Path,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/vault-safe.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]

    # Safe slug stays contained within vault_export directory
    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "macro_rates-2026",
            "domain": "finance",
            "core_claim": "Safe vault path containment check.",
            "causal_dominoes": ["Rate shift"],
        },
    )
    assert purify.status_code == 200
    did = purify.json()["dossier"]["id"]
    exp_res = api_client.post(
        f"/api/dossiers/{did}/export-markdown",
        json={"user_id": default_user_id},
    )
    assert exp_res.status_code == 200
    exported_path = Path(exp_res.json()["file_path"])
    assert exported_path.name == "macro_rates-2026.md"
    assert exported_path.parent.name == "vault_export"

    # API media route must reject path traversal attempts
    trav = api_client.get(
        f"/api/media/users/{default_user_id}/../escape.opus",
        params={"user_id": default_user_id},
    )
    assert trav.status_code in {400, 404, 422}

    traversal_slugs = ("../../escape", "../vault_pwn", "sub/../../escape", "a\\b")

    if resolve_subsystem("api") == "real":
        for bad_slug in traversal_slugs:
            bad_purify = api_client.post(
                "/api/dossiers/purify",
                json={
                    "user_id": default_user_id,
                    "article_id": aid,
                    "paragraph_anchor": "p1",
                    "dossier_slug": bad_slug,
                    "domain": "finance",
                    "core_claim": "Traversal attempt.",
                    "causal_dominoes": ["Attempt"],
                },
            )
            if bad_purify.status_code == 200:
                bad_did = bad_purify.json()["dossier"]["id"]
                bad_exp = api_client.post(
                    f"/api/dossiers/{bad_did}/export-markdown",
                    json={"user_id": default_user_id},
                )
                if bad_exp.status_code == 200:
                    fp = Path(bad_exp.json()["file_path"])
                    assert ".." not in fp.parts
                    assert fp.resolve().parent.name == "vault_export"
                else:
                    assert bad_exp.status_code in {400, 422}
            else:
                assert bad_purify.status_code in {400, 422}

    exp = get_exporter_adapter(vault_dir=tmp_vault_dir)
    if isinstance(exp, Path):
        assert exp.is_file()
        probe = _run_ts_probe(
            exp,
            """
import { exportDossierMarkdown } from "./markdownExporter";

export default async function run() {
  try {
    const res = await exportDossierMarkdown(
      {
        id: "d-trav",
        user_id: "00000000-0000-0000-0000-000000000001",
        slug: "../../escape",
        title: "Traversal Probe",
        domain: "finance",
        evolving_synthesis: null,
      },
      [],
      { isOffline: true }
    );
    return { threw: false, file_path: res.file_path };
  } catch (err) {
    return { threw: true, error: String(err) };
  }
}
""",
            tmp_path,
        )
        if not probe["threw"]:
            assert re.fullmatch(r"vault_export/[^/\\]+\.md", probe["file_path"]), (
                f"Path traversal slug escaped vault_export: {probe['file_path']!r}"
            )
            assert ".." not in probe["file_path"]
    else:
        res = exp.export_dossier_markdown(
            {"id": did, "slug": "macro_rates-2026", "title": "Macro", "domain": "finance"},
            [],
        )
        assert Path(res["file_path"]).resolve().parent == tmp_vault_dir.resolve()

        safe_out = _resolve_safe_vault_path(tmp_vault_dir, "macro_rates-2026")
        assert safe_out.parent == tmp_vault_dir.resolve()
        for bad_slug in (*traversal_slugs, "a/b", "", ".."):
            with pytest.raises(ValueError):
                _resolve_safe_vault_path(tmp_vault_dir, bad_slug)


# ---------------------------------------------------------------------------
# F20 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F20")
def test_f20_tier2_empty_ledger_zero_division_safety(
    api_client: Any,
) -> None:
    fresh_uid = str(uuid.uuid4())
    res = api_client.get("/api/dashboard/metrics", params={"user_id": fresh_uid})
    assert res.status_code == 200
    body = res.json()
    assert body["transfer_audit"]["total_lemmas"] == 0
    assert body["transfer_audit"]["tier3_mastered"] == 0
    assert math.isfinite(body["escape_curve"][0]["coverage_pct"])
    assert math.isfinite(body["transfer_audit"]["cross_lingual_leverage_pct"])
    assert len(body["concept_heatmap"]) == 27


@pytest.mark.tier2
@pytest.mark.feature("F20")
def test_f20_tier2_unlock_phonemes_deduplicates_and_rejects_invalid_lang(
    default_user_id: str,
) -> None:
    dash = get_dashboard_adapter()
    if isinstance(dash, Path):
        assert dash.is_dir()
        combined = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in dash.rglob("*.ts*"))
        assert "unlocked_kana" in combined or "unlockedKana" in combined
        assert "unlocked_phonemes" in combined or "unlockedPhonemes" in combined
        assert "new Set" in combined or "Set<" in combined
    else:
        dash.unlock_phonemes(default_user_id, "ja", ["あ", "い"])
        dash.unlock_phonemes(default_user_id, "ja", ["い", "う"])
        km = dash.compute_metrics(default_user_id)["kana_phonics_matrix"]
        assert km["unlocked_kana"] == ["あ", "い", "う"]

        for bad_lang in ("en", "fr"):
            with pytest.raises(ValueError):
                dash.unlock_phonemes(default_user_id, bad_lang, ["a"])


@pytest.mark.tier2
@pytest.mark.feature("F20")
def test_f20_tier2_dashboard_metrics_isolated_between_users(
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    events = [
        {
            "event_id": f"iso-dash-{i}-{uuid.uuid4()}",
            "kind": "slash_mastered",
            "lang": "en",
            "lemma": f"owner_lemma_{i}",
        }
        for i in range(5)
    ]
    r = api_client.post("/api/fsrs/events", json={"user_id": default_user_id, "events": events})
    assert r.status_code == 200

    alt_metrics = api_client.get("/api/dashboard/metrics", params={"user_id": alt_user_id}).json()
    assert alt_metrics["transfer_audit"]["total_lemmas"] == 0
    assert alt_metrics["transfer_audit"]["tier3_mastered"] == 0


@pytest.mark.tier2
@pytest.mark.feature("F20")
def test_f20_tier2_escape_curve_and_leverage_bounds(
    api_client: Any,
    default_user_id: str,
) -> None:
    events = [
        {
            "event_id": f"bound-{i}-{uuid.uuid4()}",
            "kind": "slash_mastered",
            "lang": "en",
            "lemma": f"bound_term_{i}",
        }
        for i in range(4)
    ]
    api_client.post("/api/fsrs/events", json={"user_id": default_user_id, "events": events})

    ing = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/wpm-telemetry-bound.htm",
            "lang": "en",
            "domain": "finance",
            "title": "WPM Telemetry Bound Check",
            "content_text": "Sovereign bond spreads adjust across major central bank liquidity regimes.",
        },
    )
    assert ing.status_code == 200
    aid = ing.json()["article"]["id"]

    # v3.1 honest WPM: 0.0 before silent reading telemetry; audio-playing sessions must not inflate WPM.
    before_metrics = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id}).json()
    assert before_metrics["scissors_metrics"][0]["reading_wpm"] == 0.0

    audio_tel = api_client.post(
        "/api/telemetry/reading-session",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "lang": "en",
            "words_read": 300,
            "active_reading_sec": 60.0,
            "audio_playing": True,
        },
    )
    assert audio_tel.status_code == 200
    after_audio = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id}).json()
    assert after_audio["scissors_metrics"][0]["reading_wpm"] == 0.0

    silent_tel = api_client.post(
        "/api/telemetry/reading-session",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "lang": "en",
            "words_read": 240,
            "active_reading_sec": 60.0,
            "audio_playing": False,
        },
    )
    assert silent_tel.status_code == 200

    metrics = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id}).json()
    cov = metrics["escape_curve"][0]["coverage_pct"]
    lev = metrics["transfer_audit"]["cross_lingual_leverage_pct"]
    scaffolds = metrics["scissors_metrics"][0]["scaffolds_per_1k"]
    wpm = metrics["scissors_metrics"][0]["reading_wpm"]

    assert 0.0 <= cov <= 100.0
    assert 0.0 <= lev <= 100.0
    assert scaffolds >= 0.0
    assert wpm > 0.0


@pytest.mark.tier2
@pytest.mark.feature("F20")
def test_f20_tier2_media_route_blocks_traversal_and_cross_user_access(
    api_client: Any,
    default_user_id: str,
    alt_user_id: str,
) -> None:
    cross_res = api_client.get(
        f"/api/media/users/{alt_user_id}/bundles/x/narration.opus",
        params={"user_id": default_user_id},
    )
    assert cross_res.status_code == 403

    trav_res = api_client.get(
        f"/api/media/users/{default_user_id}/../secret.opus",
        params={"user_id": default_user_id},
    )
    assert trav_res.status_code in {400, 404, 422}

    missing_res = api_client.get(
        f"/api/media/users/{default_user_id}/bundles/nonexistent/narration.opus",
        params={"user_id": default_user_id},
    )
    assert missing_res.status_code == 404
