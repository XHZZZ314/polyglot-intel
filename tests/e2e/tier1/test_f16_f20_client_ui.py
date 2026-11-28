"""Tier 1 isolated happy-path tests for F16–F20 (Offline Magazine, Commute UI, Workbench, Dossiers/Vault, Dashboards)."""

from __future__ import annotations

import base64
import copy
import json
import os
import re
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

import pytest

from harness.fixtures import VALID_DOMAINS, VALID_SUB_LANGS, get_canonical_study_bundle_v1_1
from harness.target_adapter import (
    get_dashboard_adapter,
    get_exporter_adapter,
    get_magazine_adapter,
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

# ---------------------------------------------------------------------------
# F16: offlineMagazine.ts & Outbox Queue (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F16")
def test_f16_tier1_sync_active_three_day_magazine_stages(
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-ingest", {"user_id": default_user_id, "max_l2": 2}
    )
    trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-morning-digest", {"user_id": default_user_id}
    )

    l2_list = api_client.get("/api/articles", params={"user_id": default_user_id, "funnel_stage": "L2_BUNDLE"})
    assert l2_list.status_code == 200
    assert len(l2_list.json()["articles"]) >= 1

    md_list = api_client.get("/api/articles", params={"user_id": default_user_id, "funnel_stage": "MORNING_DIGEST"})
    assert md_list.status_code == 200
    assert len(md_list.json()["articles"]) >= 1

    if isinstance(mag, Path):
        assert mag.is_file()
        ts_text = mag.read_text(encoding="utf-8")
        assert "Directory.Data" in ts_text
        assert "magazine/" in ts_text

        a_digest = str(uuid.uuid4())
        a_l1 = str(uuid.uuid4())
        a_l2 = str(uuid.uuid4())
        a_cold = str(uuid.uuid4())
        a_stale_unpinned = str(uuid.uuid4())
        a_stale_pinned = str(uuid.uuid4())
        b_l2 = copy.deepcopy(sample_study_bundle)
        b_l2["articleId"] = a_l2

        probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  readLocalBundle,
  syncMagazine,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();
  const makeRow = (id: string, stage: string, pinned: boolean, publishedAt: string) => ({
    id,
    user_id: cfg.userId,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: stage,
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: `Article ${id}`,
    original_url: null,
    pulse_summary_zh: null,
    r2_bundle_key: `users/${cfg.userId}/bundles/${id}.json`,
    r2_audio_key: stage === "L2_BUNDLE" ? `users/${cfg.userId}/bundles/${id}/narration.opus` : null,
    audio_duration_sec: 120,
    is_pinned: pinned,
    read_status: "unread",
    published_at: publishedAt,
    expires_at: null,
    created_at: publishedAt,
  });

  const remoteArticles = [
    makeRow(cfg.aDigest, "MORNING_DIGEST", false, "2026-11-26T06:00:00Z"),
    makeRow(cfg.aL1, "L1_PULSE", false, "2026-11-26T06:00:00Z"),
    makeRow(cfg.aL2, "L2_BUNDLE", false, "2026-11-26T06:00:00Z"),
    makeRow(cfg.aCold, "COLD_ARCHIVE", false, "2026-11-26T06:00:00Z"),
    makeRow(cfg.aStaleUnpinned, "L2_BUNDLE", false, "2026-11-20T00:00:00Z"),
    makeRow(cfg.aStalePinned, "L2_BUNDLE", true, "2026-11-20T00:00:00Z"),
  ];

  const res = await syncMagazine(remoteArticles as never[], {
    bundlesById: { [cfg.aL2]: cfg.bundleL2 },
    fetchAssetBytes: async (key: string) =>
      key.endsWith(".webp") ? new Uint8Array(32).fill(7) : new Uint8Array(64).fill(3),
    userId: cfg.userId,
    nowIso: "2026-11-26T12:00:00Z",
    backend,
  });

  const bundleRead = await readLocalBundle(cfg.aL2, backend);
  return {
    syncedIds: res.syncedIds,
    skippedIds: res.skippedIds,
    l2BundleSize: await backend.getFileSize(`magazine/${cfg.aL2}/bundle.v1.json`),
    l2AudioSize: await backend.getFileSize(`magazine/${cfg.aL2}/narration.opus`),
    l2ImgSize: await backend.getFileSize(`magazine/${cfg.aL2}/figures/fig_1.webp`),
    coldMetaSize: await backend.getFileSize(`magazine/${cfg.aCold}/meta.json`),
    bundleReadId: bundleRead?.articleId ?? null,
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "userId": default_user_id,
                        "aDigest": a_digest,
                        "aL1": a_l1,
                        "aL2": a_l2,
                        "aCold": a_cold,
                        "aStaleUnpinned": a_stale_unpinned,
                        "aStalePinned": a_stale_pinned,
                        "bundleL2": b_l2,
                    }
                )
            },
        )
        assert set(probe["syncedIds"]) == {a_digest, a_l1, a_l2, a_stale_pinned}
        assert set(probe["skippedIds"]) == {a_cold, a_stale_unpinned}
        assert probe["l2BundleSize"] > 0
        assert probe["l2AudioSize"] == 64
        assert probe["l2ImgSize"] == 32
        assert probe["coldMetaSize"] == 0
        assert probe["bundleReadId"] == a_l2
    else:
        a_digest = str(uuid.uuid4())
        a_l1 = str(uuid.uuid4())
        a_l2 = str(uuid.uuid4())
        a_cold = str(uuid.uuid4())
        remote_articles = [
            {"id": a_digest, "funnel_stage": "MORNING_DIGEST", "read_status": "unread"},
            {"id": a_l1, "funnel_stage": "L1_PULSE", "read_status": "unread"},
            {"id": a_l2, "funnel_stage": "L2_BUNDLE", "read_status": "unread"},
            {"id": a_cold, "funnel_stage": "COLD_ARCHIVE", "read_status": "unread"},
        ]
        b_l2 = copy.deepcopy(sample_study_bundle)
        b_l2["articleId"] = a_l2
        res = mag.sync_magazine(remote_articles, {a_l2: b_l2})
        assert set(res["synced_ids"]) == {a_digest, a_l1, a_l2}
        assert a_cold not in res["synced_ids"]
        assert (mag.magazine_dir / a_l2 / "bundle.v1.json").is_file()
        assert (mag.magazine_dir / a_l2 / "narration.opus").is_file()
        assert (mag.magazine_dir / a_l2 / "fig_1.webp").is_file()
        assert not (mag.magazine_dir / a_cold).exists()


@pytest.mark.tier1
@pytest.mark.feature("F16")
def test_f16_tier1_cold_archive_silent_media_purge(
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    _, metab_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/metabolize", {"user_id": default_user_id}
    )
    assert isinstance(metab_body["archived_ids"], list)
    assert isinstance(metab_body["purged_audio_keys"], list)

    if isinstance(mag, Path):
        normal_id = str(uuid.uuid4())
        pinned_id = str(uuid.uuid4())
        b_norm = copy.deepcopy(sample_study_bundle)
        b_norm["articleId"] = normal_id
        b_pin = copy.deepcopy(sample_study_bundle)
        b_pin["articleId"] = pinned_id

        probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  readLocalArticleMeta,
  readLocalBundle,
  runRollingDecay,
  syncMagazine,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();
  const makeRow = (id: string, pinned: boolean) => ({
    id,
    user_id: cfg.userId,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L1_PULSE",
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: `Cold test ${id}`,
    original_url: null,
    pulse_summary_zh: null,
    r2_bundle_key: `users/${cfg.userId}/bundles/${id}.json`,
    r2_audio_key: `users/${cfg.userId}/bundles/${id}/narration.opus`,
    audio_duration_sec: 90,
    is_pinned: pinned,
    read_status: "unread",
    published_at: "2026-11-26T06:00:00Z",
    expires_at: "2026-11-29T06:00:00Z",
    created_at: "2026-11-26T06:00:00Z",
  });

  await syncMagazine([makeRow(cfg.normalId, false), makeRow(cfg.pinnedId, true)] as never[], {
    bundlesById: { [cfg.normalId]: cfg.bNorm, [cfg.pinnedId]: cfg.bPin },
    fetchAssetBytes: async (key: string) =>
      key.endsWith(".webp") ? new Uint8Array(24).fill(5) : new Uint8Array(48).fill(9),
    userId: cfg.userId,
    nowIso: "2026-11-26T12:00:00Z",
    backend,
  });

  const decay = await runRollingDecay({
    remoteColdIds: [cfg.normalId, cfg.pinnedId],
    nowIso: "2026-11-26T13:00:00Z",
    backend,
  });

  const normalMeta = await readLocalArticleMeta(cfg.normalId, backend);
  const normalBundle = await readLocalBundle(cfg.normalId, backend);
  return {
    purgedColdMedia: decay.purgedColdMedia,
    normalAudioAfter: await backend.getFileSize(`magazine/${cfg.normalId}/narration.opus`),
    normalImgAfter: await backend.getFileSize(`magazine/${cfg.normalId}/figures/fig_1.webp`),
    normalBundleKept: normalBundle !== null,
    normalStageAfter: normalMeta?.funnel_stage ?? null,
    pinnedAudioAfter: await backend.getFileSize(`magazine/${cfg.pinnedId}/narration.opus`),
    pinnedImgAfter: await backend.getFileSize(`magazine/${cfg.pinnedId}/figures/fig_1.webp`),
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "userId": default_user_id,
                        "normalId": normal_id,
                        "pinnedId": pinned_id,
                        "bNorm": b_norm,
                        "bPin": b_pin,
                    }
                )
            },
        )
        assert normal_id in probe["purgedColdMedia"]
        assert pinned_id not in probe["purgedColdMedia"]
        assert probe["normalAudioAfter"] == 0
        assert probe["normalImgAfter"] == 0
        assert probe["normalBundleKept"] is True
        assert probe["normalStageAfter"] == "COLD_ARCHIVE"
        assert probe["pinnedAudioAfter"] == 48
        assert probe["pinnedImgAfter"] == 24
    else:
        aid = str(uuid.uuid4())
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["articleId"] = aid
        mag.sync_magazine(
            [{"id": aid, "funnel_stage": "L1_PULSE", "read_status": "unread"}],
            {aid: bundle},
        )
        assert (mag.magazine_dir / aid / "narration.opus").is_file()
        assert (mag.magazine_dir / aid / "fig_1.webp").is_file()

        decay = mag.run_decay({aid})
        assert aid in decay["purged_cold_media"]
        assert not (mag.magazine_dir / aid / "narration.opus").exists()
        assert not (mag.magazine_dir / aid / "fig_1.webp").exists()
        assert (mag.magazine_dir / aid / "bundle.v1.json").is_file()


@pytest.mark.tier1
@pytest.mark.feature("F16")
def test_f16_tier1_seven_day_completed_audio_purge_keeps_json(
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    if isinstance(mag, Path):
        aid = str(uuid.uuid4())
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["articleId"] = aid

        probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  readLocalArticleMeta,
  readLocalBundle,
  runRollingDecay,
  syncMagazine,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();
  const row = {
    id: cfg.aid,
    user_id: cfg.bundle.audioTrack ? "00000000-0000-0000-0000-000000000001" : "00000000-0000-0000-0000-000000000001",
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: "Completed 7d decay test",
    original_url: null,
    pulse_summary_zh: null,
    r2_bundle_key: `users/00000000-0000-0000-0000-000000000001/bundles/${cfg.aid}.json`,
    r2_audio_key: `users/00000000-0000-0000-0000-000000000001/bundles/${cfg.aid}/narration.opus`,
    audio_duration_sec: 120,
    is_pinned: false,
    read_status: "completed",
    published_at: "2026-11-10T00:00:00Z",
    expires_at: null,
    created_at: "2026-11-10T00:00:00Z",
  };

  await syncMagazine([row] as never[], {
    bundlesById: { [cfg.aid]: cfg.bundle },
    fetchAssetBytes: async () => new Uint8Array(64).fill(2),
    nowIso: "2026-11-10T00:00:00Z",
    backend,
  });

  const decay = await runRollingDecay({
    nowIso: "2026-11-18T00:00:01Z",
    backend,
  });

  return {
    purged7dAudio: decay.purged7dAudio,
    audioSizeAfter: await backend.getFileSize(`magazine/${cfg.aid}/narration.opus`),
    bundleKept: (await readLocalBundle(cfg.aid, backend)) !== null,
    metaKept: (await readLocalArticleMeta(cfg.aid, backend)) !== null,
  };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"aid": aid, "bundle": bundle})},
        )
        assert aid in probe["purged7dAudio"]
        assert probe["audioSizeAfter"] == 0
        assert probe["bundleKept"] is True
        assert probe["metaKept"] is True
    else:
        aid = str(uuid.uuid4())
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["articleId"] = aid
        mag.sync_magazine(
            [
                {
                    "id": aid,
                    "funnel_stage": "L2_BUNDLE",
                    "read_status": "completed",
                    "completed_at": "2026-11-10T00:00:00Z",
                }
            ],
            {aid: bundle},
        )
        decay = mag.run_decay(set(), now_iso="2026-11-18T00:00:01Z")
        assert aid in decay["purged_7d_audio"]
        assert not (mag.magazine_dir / aid / "narration.opus").exists()
        assert (mag.magazine_dir / aid / "bundle.v1.json").is_file()
        assert (mag.magazine_dir / aid / "meta.json").is_file()


@pytest.mark.tier1
@pytest.mark.feature("F16")
def test_f16_tier1_fluency_loop_exempt_from_seven_day_purge(
    sample_study_bundle: dict[str, Any],
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    if isinstance(mag, Path):
        completed_id = str(uuid.uuid4())
        fluency_id = str(uuid.uuid4())
        b_comp = copy.deepcopy(sample_study_bundle)
        b_comp["articleId"] = completed_id
        b_flu = copy.deepcopy(sample_study_bundle)
        b_flu["articleId"] = fluency_id

        probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  getStorageTelemetry,
  runRollingDecay,
  syncMagazine,
  updateLocalArticleMeta,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();
  const uid = "00000000-0000-0000-0000-000000000001";
  const makeRow = (id: string, readStatus: string, dateIso: string) => ({
    id,
    user_id: uid,
    source_id: null,
    same_event_cluster_id: null,
    funnel_stage: "L2_BUNDLE",
    ingest_origin: "auto_feed",
    lang: "en",
    domain: "finance",
    title: `Decay test ${readStatus}`,
    original_url: null,
    pulse_summary_zh: null,
    r2_bundle_key: `users/${uid}/bundles/${id}.json`,
    r2_audio_key: `users/${uid}/bundles/${id}/narration.opus`,
    audio_duration_sec: 120,
    is_pinned: false,
    read_status: readStatus,
    published_at: dateIso,
    expires_at: null,
    created_at: dateIso,
  });

  await syncMagazine([makeRow(cfg.completedId, "completed", "2026-11-10T00:00:00Z")] as never[], {
    bundlesById: { [cfg.completedId]: cfg.bComp },
    fetchAssetBytes: async () => new Uint8Array(64).fill(1),
    userId: uid,
    nowIso: "2026-11-10T00:00:00Z",
    backend,
  });
  await syncMagazine([makeRow(cfg.fluencyId, "fluency_loop", "2026-10-01T00:00:00Z")] as never[], {
    bundlesById: { [cfg.fluencyId]: cfg.bFlu },
    fetchAssetBytes: async () => new Uint8Array(64).fill(4),
    userId: uid,
    nowIso: "2026-10-01T00:00:00Z",
    backend,
  });
  await updateLocalArticleMeta(
    cfg.fluencyId,
    { completed_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" },
    backend
  );

  const decay = await runRollingDecay({
    nowIso: "2026-11-26T00:00:00Z",
    backend,
  });
  const telemetry = await getStorageTelemetry(undefined, backend);

  return {
    purged7dAudio: decay.purged7dAudio,
    purgedColdMedia: decay.purgedColdMedia,
    completedAudioAfter: await backend.getFileSize(`magazine/${cfg.completedId}/narration.opus`),
    fluencyAudioAfter: await backend.getFileSize(`magazine/${cfg.fluencyId}/narration.opus`),
    budgetMinMB: telemetry.budgetMinMB,
    budgetMaxMB: telemetry.budgetMaxMB,
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "completedId": completed_id,
                        "fluencyId": fluency_id,
                        "bComp": b_comp,
                        "bFlu": b_flu,
                    }
                )
            },
        )
        assert completed_id in probe["purged7dAudio"]
        assert probe["completedAudioAfter"] == 0
        assert fluency_id not in probe["purged7dAudio"]
        assert fluency_id not in probe["purgedColdMedia"]
        assert probe["fluencyAudioAfter"] == 64
        assert probe["budgetMinMB"] == 150
        assert probe["budgetMaxMB"] == 350
    else:
        aid = str(uuid.uuid4())
        bundle = copy.deepcopy(sample_study_bundle)
        bundle["articleId"] = aid
        mag.sync_magazine(
            [
                {
                    "id": aid,
                    "funnel_stage": "L2_BUNDLE",
                    "read_status": "fluency_loop",
                    "completed_at": "2026-10-01T00:00:00Z",
                }
            ],
            {aid: bundle},
        )
        decay = mag.run_decay(set(), now_iso="2026-11-26T00:00:00Z")
        assert aid not in decay["purged_7d_audio"]
        assert aid not in decay["purged_cold_media"]
        assert (mag.magazine_dir / aid / "narration.opus").is_file()


@pytest.mark.tier1
@pytest.mark.feature("F16")
def test_f16_tier1_outbox_queue_and_flush_fsrs_and_flags(
    api_client: Any,
    default_user_id: str,
    tmp_path: Path,
) -> None:
    mag = get_magazine_adapter(storage_dir=tmp_path / "mag")

    art_res = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/outbox-test.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Outbox Flush Test Article",
        },
    )
    assert art_res.status_code == 200
    aid = art_res.json()["article"]["id"]

    fsrs_evt_id = f"outbox-fsrs-{uuid.uuid4()}"
    flag_evt_id = f"outbox-flag-{uuid.uuid4()}"

    if isinstance(mag, Path):
        outbox_probe = _run_ts_probe(
            mag,
            """
import {
  createMemoryMagazineBackend,
  enqueueOutboxEvent,
  flushOutbox,
  listOutboxEvents,
} from "./offlineMagazine";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const backend = createMemoryMagazineBackend();

  const q1 = await enqueueOutboxEvent(
    {
      id: "evt-fsrs-1",
      type: "fsrs_event",
      createdAt: "2026-11-26T10:00:00Z",
      payload: {
        event_id: cfg.fsrsEvtId,
        kind: "lookup",
        lang: "en",
        lemma: "liquidity_squeeze",
        rating: 1,
      },
    },
    backend
  );
  const qDup = await enqueueOutboxEvent(
    {
      id: "evt-fsrs-1",
      type: "fsrs_event",
      createdAt: "2026-11-26T10:00:00Z",
      payload: {
        event_id: cfg.fsrsEvtId,
        kind: "lookup",
        lang: "en",
        lemma: "liquidity_squeeze",
        rating: 1,
      },
    },
    backend
  );
  await enqueueOutboxEvent(
    {
      id: "evt-flag-late",
      type: "commute_flag",
      createdAt: "2026-11-26T11:00:00Z",
      payload: {
        event_id: "flag-late",
        article_id: cfg.aid,
        paragraph_id: "p1",
        selected_text: "late flag",
        audio_sec: 12.0,
        track_hint: "both",
      },
    },
    backend
  );
  await enqueueOutboxEvent(
    {
      id: "evt-flag-early",
      type: "commute_flag",
      createdAt: "2026-11-26T09:00:00Z",
      payload: {
        event_id: cfg.flagEvtId,
        article_id: cfg.aid,
        paragraph_id: "p1",
        selected_text: "early flag",
        audio_sec: 5.0,
        track_hint: "both",
      },
    },
    backend
  );

  const flagOrder: string[] = [];
  const flushRes = await flushOutbox(
    {
      postFsrsEvents: async (events) => ({
        applied: events.length,
        skipped_duplicates: 0,
        updated_items: [],
      }),
      createCommuteFlag: async (req) => {
        const eid = String(req.event_id || "");
        flagOrder.push(eid);
        if (eid === "flag-late") {
          throw new Error("simulated offline failure");
        }
        return {
          flag: {
            id: "fl-1",
            user_id: cfg.userId,
            article_id: req.article_id,
            paragraph_id: req.paragraph_id,
            sentence_id: null,
            selected_text: req.selected_text ?? null,
            audio_sec: req.audio_sec ?? null,
            track_hint: req.track_hint ?? "both",
            voice_memo_r2_key: null,
            voice_memo_transcript: null,
            prewarmed_blue_card: null,
            prewarmed_gold_card: null,
            inbox_status: "pending",
          },
        };
      },
    },
    cfg.userId,
    backend
  );

  const remaining = await listOutboxEvents(backend);
  return {
    q1Added: q1.added,
    qDupAdded: qDup.added,
    qDupCount: qDup.queuedCount,
    flagOrder,
    flushedCount: flushRes.flushedCount,
    remainingCount: flushRes.remainingCount,
    failedIds: flushRes.failedIds,
    remainingEventIds: remaining.map((e) => e.payload.event_id),
  };
}
""",
            tmp_path,
            env_extra={
                "PROBE_CFG": json.dumps(
                    {
                        "userId": default_user_id,
                        "aid": aid,
                        "fsrsEvtId": fsrs_evt_id,
                        "flagEvtId": flag_evt_id,
                    }
                )
            },
        )
        assert outbox_probe["q1Added"] is True
        assert outbox_probe["qDupAdded"] is False
        assert outbox_probe["qDupCount"] == 1
        assert outbox_probe["flagOrder"] == [flag_evt_id, "flag-late"]
        assert outbox_probe["flushedCount"] == 2
        assert outbox_probe["remainingCount"] == 1
        assert outbox_probe["failedIds"] == ["flag-late"]
        assert outbox_probe["remainingEventIds"] == ["flag-late"]

        fsrs_res = api_client.post(
            "/api/fsrs/events",
            json={
                "user_id": default_user_id,
                "events": [
                    {
                        "event_id": fsrs_evt_id,
                        "kind": "lookup",
                        "lang": "en",
                        "lemma": "liquidity_squeeze",
                        "rating": 1,
                    }
                ],
            },
        )
        assert fsrs_res.status_code == 200
        assert fsrs_res.json()["applied"] == 1
        flag_res = api_client.post(
            "/api/commute/flags",
            json={
                "user_id": default_user_id,
                "event_id": flag_evt_id,
                "article_id": aid,
                "paragraph_id": "p1",
                "selected_text": "liquidity squeeze",
                "audio_sec": 9.5,
                "track_hint": "both",
            },
        )
        assert flag_res.status_code == 200
    else:
        q1 = mag.enqueue_outbox_event(
            {
                "event_id": fsrs_evt_id,
                "kind": "lookup",
                "lang": "en",
                "lemma": "liquidity_squeeze",
                "rating": 1,
            }
        )
        assert q1["queued"] == 1
        q2 = mag.enqueue_outbox_event(
            {
                "event_id": flag_evt_id,
                "kind": "flag",
                "article_id": aid,
                "paragraph_id": "p1",
                "selected_text": "liquidity squeeze",
                "audio_sec": 9.5,
                "track_hint": "both",
            }
        )
        assert q2["queued"] == 2
        flushed = mag.flush_outbox(api_client)
        assert flushed["flushed"] == 2
        assert mag.outbox_path.read_text(encoding="utf-8") == "[]"

    inbox = api_client.get("/api/commute/inbox", params={"user_id": default_user_id})
    assert inbox.status_code == 200
    flags = inbox.json()["flags"]
    assert any(f["article_id"] == aid and f["selected_text"] == "liquidity squeeze" for f in flags)


@pytest.mark.tier1
@pytest.mark.feature("F16")
def test_f16_tier1_outbox_idempotent_duplicate_event_id(
    api_client: Any,
    default_user_id: str,
) -> None:
    art_res = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/idem-test.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Idempotency Test",
        },
    )
    assert art_res.status_code == 200
    aid = art_res.json()["article"]["id"]

    fsrs_id = f"idem-fsrs-{uuid.uuid4()}"
    fsrs_payload = {
        "user_id": default_user_id,
        "events": [
            {
                "event_id": fsrs_id,
                "kind": "card_review",
                "lang": "en",
                "lemma": "duration_risk",
                "rating": 3,
            }
        ],
    }
    first_fsrs = api_client.post("/api/fsrs/events", json=fsrs_payload)
    assert first_fsrs.status_code == 200
    assert first_fsrs.json()["applied"] == 1
    assert first_fsrs.json()["skipped_duplicates"] == 0

    second_fsrs = api_client.post("/api/fsrs/events", json=fsrs_payload)
    assert second_fsrs.status_code == 200
    assert second_fsrs.json()["applied"] == 0
    assert second_fsrs.json()["skipped_duplicates"] == 1

    flag_id = f"idem-flag-{uuid.uuid4()}"
    flag_payload = {
        "user_id": default_user_id,
        "event_id": flag_id,
        "article_id": aid,
        "paragraph_id": "p1",
        "selected_text": "duration risk",
        "audio_sec": 12.0,
        "track_hint": "track_b_domain",
    }
    first_flag = api_client.post("/api/commute/flags", json=flag_payload)
    assert first_flag.status_code == 200
    second_flag = api_client.post("/api/commute/flags", json=flag_payload)
    assert second_flag.status_code == 200
    assert second_flag.json()["flag"]["id"] == first_flag.json()["flag"]["id"]

    inbox = api_client.get("/api/commute/inbox", params={"user_id": default_user_id}).json()["flags"]
    matching = [f for f in inbox if f["article_id"] == aid]
    assert len(matching) == 1


# ---------------------------------------------------------------------------
# F17: Mobile Commute UI (features/commute/) (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F17")
def test_f17_tier1_bundle_xray_and_dim_clause_ranges(
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.imf.org/en/News/xray-check",
            "lang": "en",
            "domain": "finance",
            "title": "X-Ray Commute Check",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    bundle_res = api_client.get(f"/api/articles/{aid}/bundle", params={"user_id": default_user_id})
    assert bundle_res.status_code == 200
    bundle = bundle_res.json()
    assert validate_study_bundle(bundle) == []

    # Canonical LLM-authored StudyBundle carries rich non-empty zhTranslation and X-Ray spans.
    canonical_sent = sample_study_bundle["paragraphs"][0]["sentences"][0]
    canonical_len = len(canonical_sent["rawText"])
    assert canonical_sent["zhTranslation"].strip() != ""
    canonical_xray = canonical_sent["xray"]
    for key in ("subjectRanges", "verbRanges", "objectRanges", "dimClauseRanges"):
        assert len(canonical_xray[key]) >= 1
        for start, end in canonical_xray[key]:
            assert 0 <= start < end <= canonical_len

    # v3.1 offline non-LLM ingest intentionally omits mechanical X-Ray spans and fake zhTranslation.
    offline_sent = bundle["paragraphs"][0]["sentences"][0]
    offline_len = len(offline_sent["rawText"])
    offline_xray = offline_sent["xray"]
    for key in ("subjectRanges", "verbRanges", "objectRanges", "dimClauseRanges"):
        assert isinstance(offline_xray[key], list)
        for start, end in offline_xray[key]:
            assert 0 <= start < end <= offline_len

    if resolve_subsystem("commute_ui") == "real":
        commute_dir = repo_root() / "apps" / "client" / "src" / "features" / "commute"
        files = list(commute_dir.rglob("*.ts*"))
        assert len(files) >= 1
        combined = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in files)
        assert "dimClauseRanges" in combined
        assert "45" in combined or "0.45" in combined
        reader_dir = repo_root() / "apps" / "client" / "src" / "features" / "reader"
        assert (reader_dir / "EditorialProseReader.tsx").is_file()
        assert (reader_dir / "WordContextSheet.tsx").is_file()


@pytest.mark.tier1
@pytest.mark.feature("F17")
def test_f17_tier1_inline_peek_figure_and_svg_formula_assets(
    api_client: Any,
    default_user_id: str,
    sample_study_bundle: dict[str, Any],
) -> None:
    pdf_bytes = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF"
    res = api_client.post(
        "/api/ingest/pdf",
        data={"user_id": default_user_id, "domain": "ai", "title": "MoE Routing Paper"},
        files={"file": ("paper.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 200
    body = res.json()
    assert validate_study_bundle(body["bundle"]) == []

    fig_assets = sample_study_bundle["paragraphs"][0]["inlineAssets"]
    assert len(fig_assets) >= 1
    assert fig_assets[0]["kind"] == "figure"
    assert fig_assets[0]["r2ImageKey"].endswith(".webp")
    assert len(fig_assets[0]["audioIntuitionZh"].strip()) > 0

    formula_bundle = copy.deepcopy(sample_study_bundle)
    formula_bundle["paragraphs"][0]["inlineAssets"].append(
        {
            "assetId": "eq_1",
            "kind": "formula",
            "label": "Auxiliary Load Balance Loss",
            "r2ImageKey": None,
            "svgFormula": "<svg xmlns='http://www.w3.org/2000/svg'><text>L_aux</text></svg>",
            "audioIntuitionZh": "该损失函数防止所有 token 塌缩到少数专家。",
        }
    )
    assert validate_study_bundle(formula_bundle) == []

    if resolve_subsystem("commute_ui") == "real":
        commute_dir = repo_root() / "apps" / "client" / "src" / "features" / "commute"
        combined = "\n".join(
            p.read_text(encoding="utf-8", errors="ignore") for p in commute_dir.rglob("*.ts*")
        )
        assert "inlineAssets" in combined
        assert "audioIntuitionZh" in combined


@pytest.mark.tier1
@pytest.mark.feature("F17")
def test_f17_tier1_trilingual_ja_de_atomic_satzklammer_and_bunsetsu(
    sample_study_bundle: dict[str, Any],
) -> None:
    assert validate_study_bundle(sample_study_bundle) == []
    relay = sample_study_bundle["triLingualRelayAttach"]
    assert relay is not None

    ja = relay["jaAtomic"]
    assert len(ja["bunsetsuTokens"]) >= 3
    assert any(tok["hideFurigana"] is False and tok["reading"] for tok in ja["bunsetsuTokens"])
    assert len(ja["verbLego"]) >= 1
    assert len(ja["verbLego"][0]["bricks"]) >= 2
    assert len(ja["activatedKana"]) >= 5

    de = relay["deAtomic"]
    assert len(de["compoundSplits"]) >= 2
    arc = de["satzklammerArc"]
    de_len = len(de["headline"])
    assert 0 <= arc["auxRange"][0] < arc["auxRange"][1] <= de_len
    assert 0 <= arc["verbEndRange"][0] < arc["verbEndRange"][1] <= de_len
    assert arc["auxRange"][1] < arc["verbEndRange"][0]
    assert len(de["activatedPhonemes"]) >= 3


@pytest.mark.tier1
@pytest.mark.feature("F17")
def test_f17_tier1_blind_flag_with_10s_voice_memo(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.boj.or.jp/announcements/memo-flag.htm",
            "lang": "ja",
            "domain": "finance",
            "title": "BOJ Blind Flag Test",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    memo_raw = b"OggS\x00\x02OpusHead-10s-subway-memo"
    memo_b64 = base64.b64encode(memo_raw).decode("ascii")
    flag_res = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "event_id": f"memo-flag-{uuid.uuid4()}",
            "article_id": aid,
            "paragraph_id": "p1",
            "sentence_id": "p1_s1",
            "selected_text": "policy rates",
            "audio_sec": 14.2,
            "track_hint": "both",
            "voice_memo_base64": memo_b64,
        },
    )
    assert flag_res.status_code == 200
    flag = flag_res.json()["flag"]
    assert flag["inbox_status"] == "pending"
    assert flag["track_hint"] == "both"
    assert flag["audio_sec"] == pytest.approx(14.2)
    memo_key = flag["voice_memo_r2_key"]
    assert memo_key is not None
    assert memo_key.startswith(f"users/{default_user_id}/memos/")

    media_res = api_client.get(f"/api/media/{memo_key}", params={"user_id": default_user_id})
    assert media_res.status_code == 200
    assert media_res.content == memo_raw


@pytest.mark.tier1
@pytest.mark.feature("F17")
def test_f17_tier1_fast_fsrs_deck_lexical_and_thesis_review(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/fast-deck.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Fast Deck Review",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "yen-carry-deck",
            "dossier_title": "Yen Carry Trade",
            "domain": "finance",
            "core_claim": "Higher JGB yields force global carry unwind.",
            "causal_dominoes": ["Wage stickiness", "JGB yield jump", "Carry unwind"],
            "counter_steelman": "BOJ YCC buffer slows repricing.",
            "key_foreign_expressions": ["entrench services inflation"],
            "lemmas": [{"lemma": "entrench", "lang": "en", "zh_core_gloss": "使根深蒂固"}],
        },
    )
    assert purify.status_code == 200
    tc_id = purify.json()["thesis_card"]["id"]
    initial_stability = purify.json()["thesis_card"]["fsrs_stability"]

    fsrs_res = api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {
                    "event_id": f"deck-lex-{uuid.uuid4()}",
                    "kind": "card_review",
                    "lang": "en",
                    "lemma": "entrench",
                    "rating": 3,
                },
                {
                    "event_id": f"deck-tc-{uuid.uuid4()}",
                    "kind": "thesis_review",
                    "thesis_card_id": tc_id,
                    "rating": 4,
                },
            ],
        },
    )
    assert fsrs_res.status_code == 200
    body = fsrs_res.json()
    assert body["applied"] == 2
    assert len(body["updated_items"]) == 2

    dossiers = api_client.get("/api/dossiers", params={"user_id": default_user_id}).json()
    updated_cards = [c for c in dossiers["thesis_cards"] if c["id"] == tc_id]
    assert len(updated_cards) == 1
    assert updated_cards[0]["fsrs_stability"] >= initial_stability


@pytest.mark.tier1
@pytest.mark.feature("F17")
def test_f17_tier1_v31_editorial_reader_and_word_lookup_parity(
    tmp_path: Path,
) -> None:
    bundle_v1_1 = get_canonical_study_bundle_v1_1()
    assert validate_study_bundle(bundle_v1_1) == []

    if resolve_subsystem("commute_ui") == "real":
        features_dir = repo_root() / "apps" / "client" / "src" / "features"
        for rel in (
            "reader/EditorialProseReader.tsx",
            "reader/WordContextSheet.tsx",
            "reader/FullTranslationView.tsx",
            "reader/ArticleOverviewSheet.tsx",
            "reader/wordLookupHelper.ts",
            "library/LibraryView.tsx",
            "me/MeView.tsx",
        ):
            assert (features_dir / rel).is_file(), f"Missing v3.1 UI module: {rel}"

        helper_ts = features_dir / "reader" / "wordLookupHelper.ts"
        probe = _run_ts_probe(
            helper_ts,
            """
import {
  getParagraphCohesiveTranslation,
  getSentenceTokens,
  isPlaceholderTranslation,
} from "./wordLookupHelper";

export default async function run() {
  const cfg = JSON.parse(process.env.PROBE_CFG || "{}");
  const para = cfg.bundle.paragraphs[0];
  const sent = para.sentences[0];
  const tokens = getSentenceTokens(sent, "en");
  return {
    cohesiveZh: getParagraphCohesiveTranslation(para),
    isPlaceholder: isPlaceholderTranslation(para.zhTranslation),
    tokenCount: tokens.length,
    reconstructed: tokens.map((t) => t.surface).join(""),
  };
}
""",
            tmp_path,
            env_extra={"PROBE_CFG": json.dumps({"bundle": bundle_v1_1})},
        )
        assert probe["isPlaceholder"] is False
        assert probe["cohesiveZh"] == bundle_v1_1["paragraphs"][0]["zhTranslation"]
        assert probe["tokenCount"] >= 2
        assert probe["reconstructed"] == bundle_v1_1["paragraphs"][0]["sentences"][0]["rawText"]


# ---------------------------------------------------------------------------
# F18: Desktop 3-Column Workbench (features/workbench/) (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F18")
def test_f18_tier1_deep_dive_inbox_lists_pending_and_prewarmed_flags(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/inbox-test.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Deep Dive Inbox Source",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    memo_b64 = base64.b64encode(b"OggS\x00\x02OpusHead-inbox-memo").decode("ascii")
    created = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "selected_text": "compress cross-border yen carry trade spreads",
            "audio_sec": 21.0,
            "track_hint": "both",
            "voice_memo_base64": memo_b64,
        },
    )
    assert created.status_code == 200
    fid = created.json()["flag"]["id"]

    pending = api_client.get(
        "/api/commute/inbox", params={"user_id": default_user_id, "inbox_status": "pending"}
    )
    assert pending.status_code == 200
    assert any(f["id"] == fid for f in pending.json()["flags"])

    _, prewarm_body = trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-flag-prewarmer", {"user_id": default_user_id}
    )
    assert fid in prewarm_body["flag_ids"]

    prewarmed = api_client.get(
        "/api/commute/inbox", params={"user_id": default_user_id, "inbox_status": "prewarmed"}
    )
    assert prewarmed.status_code == 200
    matched = [f for f in prewarmed.json()["flags"] if f["id"] == fid]
    assert len(matched) == 1
    assert matched[0]["prewarmed_blue_card"] is not None
    assert matched[0]["prewarmed_gold_card"] is not None
    assert matched[0]["voice_memo_transcript"]


@pytest.mark.tier1
@pytest.mark.feature("F18")
def test_f18_tier1_track_a_written_vs_spoken_and_false_friends(
    api_client: Any,
    default_user_id: str,
) -> None:
    en_res = api_client.post(
        "/api/workbench/track-a",
        json={
            "user_id": default_user_id,
            "selected_text": "The central bank faces mounting pressure to normalize policy rates.",
            "lang": "en",
        },
    )
    assert en_res.status_code == 200
    en_body = en_res.json()
    assert len(en_body["syntax_notes"]) >= 1
    assert en_body["written_text"].strip() != ""
    assert en_body["spoken_text"].strip() != ""
    assert isinstance(en_body["false_friends"], list)

    for lang, snippet, expected_term in (
        ("ja", "追加利上げに向けた環境整備を検討する。", "検討"),
        ("de", "Kapitalströme in Höhe von einer Billion Euro.", "Billion"),
    ):
        res = api_client.post(
            "/api/workbench/track-a",
            json={"user_id": default_user_id, "selected_text": snippet, "lang": lang},
        )
        assert res.status_code == 200
        body = res.json()
        assert len(body["false_friends"]) >= 1
        ff_terms = {ff["term"] for ff in body["false_friends"]}
        assert expected_term in ff_terms
        for ff in body["false_friends"]:
            assert {"term", "misleadingZh", "actualMeaning"}.issubset(ff.keys())


@pytest.mark.tier1
@pytest.mark.feature("F18")
def test_f18_tier1_track_a_tts_preview_dual_audio(
    api_client: Any,
) -> None:
    for lang in VALID_SUB_LANGS:
        for style, text in (
            ("news_written", "Policy normalization compresses duration spreads."),
            ("cafe_spoken", "Basically, higher rates squeeze expensive tech stocks."),
        ):
            res = api_client.post(
                "/api/tts/preview",
                json={"text": text, "lang": lang, "style": style},
            )
            assert res.status_code == 200
            body = res.json()
            assert body["mime_type"].startswith("audio/ogg")
            decoded = base64.b64decode(body["audio_base64"])
            assert len(decoded) > 0
            assert body["duration_sec"] > 0.0


@pytest.mark.tier1
@pytest.mark.feature("F18")
def test_f18_tier1_track_b_domain_chips_steelman_and_assumptions(
    api_client: Any,
    default_user_id: str,
) -> None:
    chip_cases = (
        ("finance", "transmission_path", "Trace the yen carry unwind transmission into US tech."),
        ("politics", "steelman", "What is the strongest counterargument to semiconductor export controls?"),
        ("ai", "sota_diff", "How does auxiliary-loss-free MoE routing differ from Switch Transformer?"),
    )
    for domain, chip_type, question in chip_cases:
        assert domain in VALID_DOMAINS
        res = api_client.post(
            "/api/workbench/track-b",
            json={
                "user_id": default_user_id,
                "domain": domain,
                "chip_type": chip_type,
                "question": question,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["answer_markdown"].strip() != ""
        assert isinstance(body["causal_points"], list) and len(body["causal_points"]) >= 1
        assert body["steelman_counter"].strip() != ""
        assert isinstance(body["assumptions"], list) and len(body["assumptions"]) >= 1


@pytest.mark.tier1
@pytest.mark.feature("F18")
def test_f18_tier1_bookmarklet_and_manual_url_ingest_pinned(
    api_client: Any,
    default_user_id: str,
) -> None:
    bm = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": default_user_id,
            "url": "https://www.brookings.edu/articles/industrial-policy-2026/",
            "title": "Brookings Industrial Policy Clipping",
            "content_text": "Supply chain diversification reshapes semiconductor trade corridors.",
            "domain": "politics",
            "lang": "en",
        },
    )
    assert bm.status_code == 200
    bm_body = bm.json()
    assert bm_body["article"]["ingest_origin"] == "bookmarklet"
    assert bm_body["article"]["is_pinned"] is True
    assert bm_body["article"]["expires_at"] is None
    assert validate_study_bundle(bm_body["bundle"]) == []

    manual = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bundesbank.de/de/presse/reden/2026-zinswende",
            "domain": "finance",
            "lang": "de",
            "title": "Bundesbank Zinswende",
            "is_pinned": True,
        },
    )
    assert manual.status_code == 200
    m_body = manual.json()
    assert m_body["article"]["ingest_origin"] == "manual_url"
    assert m_body["article"]["is_pinned"] is True
    assert m_body["article"]["expires_at"] is None
    assert validate_study_bundle(m_body["bundle"]) == []


@pytest.mark.tier1
@pytest.mark.feature("F18")
def test_f18_tier1_pdf_drag_drop_ingest_cpu_clean(
    api_client: Any,
    default_user_id: str,
) -> None:
    pdf_bytes = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF"
    res = api_client.post(
        "/api/ingest/pdf",
        data={"user_id": default_user_id, "domain": "ai", "title": "CPU Docling Test PDF"},
        files={"file": ("moe_paper.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["article"]["ingest_origin"] == "manual_pdf"
    assert body["article"]["is_pinned"] is True
    assert body["bundle"]["sourceMeta"]["hasLocalPdf"] is True
    assert validate_study_bundle(body["bundle"]) == []
    if "pdf_clean" in body:
        assert body["pdf_clean"]["cpu_only"] is True


# ---------------------------------------------------------------------------
# F19: Knowledge Vault (features/dossiers/, markdownExporter.ts) (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F19")
def test_f19_tier1_purify_creates_dossier_thesis_card_and_lexical(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/purify-1.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Purify Source",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    res = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "global-duration-repricing",
            "dossier_title": "Global Duration Repricing",
            "domain": "finance",
            "core_claim": "Japanese wage stickiness raises global discount rates.",
            "causal_dominoes": ["Services inflation", "JGB yield jump", "Tech multiple compression"],
            "counter_steelman": "AI capex productivity offsets higher real rates.",
            "key_foreign_expressions": ["entrench services inflation"],
            "lemmas": [
                {"lemma": "repricing", "lang": "en", "zh_core_gloss": "重新定价"},
                {"lemma": "利上げ", "lang": "ja", "zh_core_gloss": "加息"},
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["dossier"]["slug"] == "global-duration-repricing"
    assert body["thesis_card"]["source_article_id"] == aid
    assert body["thesis_card"]["paragraph_anchor"] == "p1"
    assert len(body["lexical_updates"]) == 2

    listed = api_client.get("/api/dossiers", params={"user_id": default_user_id}).json()
    assert any(d["id"] == body["dossier"]["id"] for d in listed["dossiers"])
    assert any(c["id"] == body["thesis_card"]["id"] for c in listed["thesis_cards"])


@pytest.mark.tier1
@pytest.mark.feature("F19")
def test_f19_tier1_purify_appends_to_existing_dossier_timeline(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/timeline-src.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Timeline Source",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    r1 = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p1",
            "dossier_slug": "shared-dossier-slug",
            "dossier_title": "Shared Dossier",
            "domain": "finance",
            "core_claim": "Claim 1: Yield curve steepens.",
            "causal_dominoes": ["Step A", "Step B"],
        },
    )
    r2 = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p2",
            "dossier_slug": "shared-dossier-slug",
            "dossier_title": "Shared Dossier",
            "domain": "finance",
            "core_claim": "Claim 2: Carry positions unwind.",
            "causal_dominoes": ["Step C", "Step D"],
        },
    )
    assert r1.status_code == 200 and r2.status_code == 200
    assert r1.json()["dossier"]["id"] == r2.json()["dossier"]["id"]

    listed = api_client.get("/api/dossiers", params={"user_id": default_user_id}).json()
    matching_dossiers = [d for d in listed["dossiers"] if d["slug"] == "shared-dossier-slug"]
    assert len(matching_dossiers) == 1
    did = matching_dossiers[0]["id"]
    cards = [c for c in listed["thesis_cards"] if c["dossier_id"] == did]
    assert len(cards) == 2


@pytest.mark.tier1
@pytest.mark.feature("F19")
def test_f19_tier1_export_markdown_wikilink_and_frontmatter(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/export-src.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Export Source",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    purify = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p4",
            "dossier_slug": "vault-export-check",
            "dossier_title": "Vault Export Check",
            "domain": "finance",
            "core_claim": "Front-end rate cuts steepen 2s10s spread.",
            "causal_dominoes": ["Short-end drop", "Term premium rise"],
            "counter_steelman": "Recession fear flattens long end.",
        },
    )
    assert purify.status_code == 200
    did = purify.json()["dossier"]["id"]

    exp_res = api_client.post(
        f"/api/dossiers/{did}/export-markdown",
        json={"user_id": default_user_id},
    )
    assert exp_res.status_code == 200
    body = exp_res.json()
    md = body["markdown"]
    assert md.startswith("---\n")
    assert "domain: finance" in md
    assert "slug: vault-export-check" in md
    assert f"[[{aid}#p4]]" in md
    assert "Short-end drop" in md
    assert "Recession fear flattens long end." in md
    assert body["exported_md_at"]
    assert Path(body["file_path"]).name == "vault-export-check.md"


@pytest.mark.tier1
@pytest.mark.feature("F19")
def test_f19_tier1_exporter_adapter_or_real_ts_module_contract(
    tmp_vault_dir: Path,
) -> None:
    exp = get_exporter_adapter(vault_dir=tmp_vault_dir)
    if isinstance(exp, Path):
        assert exp.is_file()
        ts_text = exp.read_text(encoding="utf-8")
        assert "export function buildDossierMarkdown" in ts_text
        assert "export async function exportDossierMarkdown" in ts_text
        assert "vault_export/" in ts_text
        assert "[[" in ts_text and "#" in ts_text
        dossiers_dir = repo_root() / "apps" / "client" / "src" / "features" / "dossiers"
        assert dossiers_dir.is_dir()
        assert any(dossiers_dir.rglob("*.ts*"))
    else:
        aid = str(uuid.uuid4())
        res = exp.export_dossier_markdown(
            {
                "id": str(uuid.uuid4()),
                "slug": "macro-rates-vault",
                "title": "Macro Rates Vault",
                "domain": "finance",
                "evolving_synthesis": "Synthesis line.",
            },
            [
                {
                    "core_claim": "Higher neutral rate persists.",
                    "source_article_id": aid,
                    "paragraph_anchor": "p2",
                    "causal_dominoes": ["Deficits", "Term premium"],
                    "counter_steelman": "Demographics cap r*.",
                }
            ],
        )
        out_file = Path(res["file_path"])
        assert out_file.is_file()
        assert out_file.parent == tmp_vault_dir
        content = out_file.read_text(encoding="utf-8")
        assert f"[[{aid}#p2]]" in content
        assert "Demographics cap r*." in content


@pytest.mark.tier1
@pytest.mark.feature("F19")
def test_f19_tier1_dossier_steelman_and_expressions_preserved(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.csis.org/analysis/steelman-test",
            "lang": "en",
            "domain": "politics",
            "title": "Steelman Test Article",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    steelman = "Export controls may accelerate indigenous lithography substitutes."
    expressions = ["de-risking supply corridors", "chokepoint leverage"]
    res = api_client.post(
        "/api/dossiers/purify",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_anchor": "p7",
            "dossier_slug": "semiconductor-geopolitics",
            "dossier_title": "Semiconductor Geopolitics",
            "domain": "politics",
            "core_claim": "Allied export alignment constrains advanced node capacity.",
            "causal_dominoes": ["EUV restriction", "Fab capex delay"],
            "counter_steelman": steelman,
            "key_foreign_expressions": expressions,
        },
    )
    assert res.status_code == 200
    listed = api_client.get("/api/dossiers", params={"user_id": default_user_id}).json()
    card = next(c for c in listed["thesis_cards"] if c["id"] == res.json()["thesis_card"]["id"])
    assert card["counter_steelman"] == steelman
    assert card["key_foreign_expressions"] == expressions


# ---------------------------------------------------------------------------
# F20: 4 Bloomberg Dashboards & 92 Kana / DE Phonics Matrix (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F20")
def test_f20_tier1_dashboard_metrics_all_four_panels_schema(
    api_client: Any,
    default_user_id: str,
) -> None:
    api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/dash-seed.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Dashboard Seed",
        },
    )
    res = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id})
    assert res.status_code == 200
    body = res.json()
    assert set(body.keys()) >= {
        "escape_curve",
        "scissors_metrics",
        "concept_heatmap",
        "transfer_audit",
        "kana_phonics_matrix",
    }
    assert len(body["escape_curve"]) >= 1
    pt = body["escape_curve"][0]
    assert pt["target_95"] == 95.0
    assert pt["target_98"] == 98.0
    assert len(body["scissors_metrics"]) >= 1
    assert "scaffolds_per_1k" in body["scissors_metrics"][0]
    assert "reading_wpm" in body["scissors_metrics"][0]


@pytest.mark.tier1
@pytest.mark.feature("F20")
def test_f20_tier1_concept_heatmap_27_cells_trilingual_domain_depth(
    api_client: Any,
    default_user_id: str,
) -> None:
    res = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id})
    assert res.status_code == 200
    heatmap = res.json()["concept_heatmap"]
    assert len(heatmap) == 27
    expected_coords = {
        (lang, dom, lvl)
        for lang in ("en", "ja", "de")
        for dom in ("finance", "politics", "ai")
        for lvl in (1, 2, 3)
    }
    actual_coords = {(c["lang"], c["domain"], c["depth_level"]) for c in heatmap}
    assert actual_coords == expected_coords
    assert all(isinstance(c["count"], int) and c["count"] >= 0 for c in heatmap)


@pytest.mark.tier1
@pytest.mark.feature("F20")
def test_f20_tier1_escape_curve_and_scissors_reflect_tier3_mastery(
    api_client: Any,
    default_user_id: str,
) -> None:
    mastered_words = ["persistent", "tightening", "pressures"]
    events = [
        {
            "event_id": f"master-{i}-{uuid.uuid4()}",
            "kind": "slash_mastered",
            "lang": "en",
            "lemma": word,
        }
        for i, word in enumerate(mastered_words)
    ]
    fsrs_res = api_client.post("/api/fsrs/events", json={"user_id": default_user_id, "events": events})
    assert fsrs_res.status_code == 200
    assert fsrs_res.json()["applied"] == 3

    # v3.1 honest coverage metrics derive from ingested article bundles (no synthetic fallback at 0 articles).
    ingest = api_client.post(
        "/api/ingest/bookmarklet",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/dash-mastery-seed.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Dashboard Mastery Seed",
            "content_text": (
                "Persistent tightening pressures shape the market rate and bond price for the bank today."
            ),
        },
    )
    assert ingest.status_code == 200

    metrics = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id}).json()
    audit = metrics["transfer_audit"]
    assert audit["total_lemmas"] >= 3
    assert audit["tier3_mastered"] >= 3
    assert audit["median_half_life_days"] > 0.0
    assert 0.0 < metrics["escape_curve"][0]["coverage_pct"] <= 100.0


@pytest.mark.tier1
@pytest.mark.feature("F20")
def test_f20_tier1_kana_92_and_de_phonics_24_matrix_contract(
    api_client: Any,
    default_user_id: str,
) -> None:
    metrics = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id}).json()
    matrix = metrics["kana_phonics_matrix"]
    assert matrix["total_kana"] == 92
    assert matrix["total_phonemes"] == 24
    assert isinstance(matrix["unlocked_kana"], list)
    assert isinstance(matrix["unlocked_phonemes"], list)

    dash = get_dashboard_adapter()
    if isinstance(dash, Path):
        assert dash.is_dir()
        files = list(dash.rglob("*.ts*"))
        assert len(files) >= 1
        combined = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in files)
        assert re.search(r"92", combined)
        assert re.search(r"unlocked_kana|unlockedKana", combined)
        assert re.search(r"unlocked_phonemes|unlockedPhonemes", combined)
    else:
        dash.unlock_phonemes(default_user_id, "ja", ["に", "ち", "ぎ", "ん"])
        dash.unlock_phonemes(default_user_id, "de", ["ie", "ch", "ä", "z"])
        computed = dash.compute_metrics(default_user_id)
        km = computed["kana_phonics_matrix"]
        assert set(["に", "ち", "ぎ", "ん"]).issubset(km["unlocked_kana"])
        assert set(["ie", "ch", "ä", "z"]).issubset(km["unlocked_phonemes"])


@pytest.mark.tier1
@pytest.mark.feature("F20")
def test_f20_tier1_transfer_audit_and_cross_lingual_leverage(
    api_client: Any,
    default_user_id: str,
) -> None:
    # Seed ingest + FSRS lexical items so dashboard metrics reflect real ledger state
    trigger_pipeline_and_wait(
        api_client, "/api/pipelines/run-ingest", {"user_id": default_user_id, "max_l2": 1}
    )
    api_client.post(
        "/api/fsrs/events",
        json={
            "user_id": default_user_id,
            "events": [
                {
                    "event_id": f"lev-{uuid.uuid4()}",
                    "kind": "card_review",
                    "lang": "en",
                    "lemma": "carry_trade",
                    "rating": 3,
                }
            ],
        },
    )
    metrics = api_client.get("/api/dashboard/metrics", params={"user_id": default_user_id}).json()
    audit = metrics["transfer_audit"]
    assert 0.0 <= audit["cross_lingual_leverage_pct"] <= 100.0
    assert audit["total_lemmas"] >= 1
    assert audit["median_half_life_days"] >= 0.0

    dash = get_dashboard_adapter()
    if not isinstance(dash, Path):
        dash.supabase.ensure_default_profile(default_user_id)
        dash.supabase.upsert_concept(
            {
                "user_id": default_user_id,
                "canonical_key": "yield_curve_inversion",
                "domain": "finance",
                "depth_level": 2,
                "trilingual_terms": {
                    "en": "Yield Curve Inversion",
                    "ja": "逆イールド",
                    "de": "Inverse Zinsstrukturkurve",
                },
            }
        )
        dash.supabase.upsert_lexical_entry(
            {
                "user_id": default_user_id,
                "lang": "en",
                "lemma": "inversion",
                "zh_core_gloss": "倒挂",
                "scaffold_tier": 3,
                "fsrs_stability": 30.0,
            }
        )
        d_metrics = dash.compute_metrics(default_user_id)
        assert d_metrics["transfer_audit"]["cross_lingual_leverage_pct"] > 0.0
        assert any(
            c["lang"] == "ja" and c["domain"] == "finance" and c["depth_level"] == 2 and c["count"] >= 1
            for c in d_metrics["concept_heatmap"]
        )
