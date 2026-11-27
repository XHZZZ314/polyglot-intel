"""Tier 1 isolated happy-path tests for F21 (Android Media3), F22 (CI APK), and F23 (Compliance/BYOK)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import pytest

from harness.target_adapter import (
    get_compliance_scanner,
    get_contract_path,
    get_pyproject_path,
    get_target_mode,
    inspect_sql_ddl,
    parse_env_file,
    repo_root,
    resolve_subsystem,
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


def _run_ts_probe(target_ts: Path, entry_body: str, tmp_path: Path) -> dict[str, Any]:
    node_bin = shutil.which("node")
    assert node_bin is not None, "node executable is required to run TypeScript E2E probes"

    repo_client_dir = Path(__file__).resolve().parents[3] / "apps" / "client"
    target_esbuild = (
        target_ts.parents[2] / "node_modules" / "esbuild"
        if len(target_ts.parents) > 2
        else Path("__nonexistent__")
    )
    esbuild_dir = target_esbuild if target_esbuild.is_dir() else (repo_client_dir / "node_modules" / "esbuild")
    assert esbuild_dir.is_dir(), f"esbuild package directory not found: {esbuild_dir}"

    target_contracts = (
        target_ts.parents[4] / "packages" / "contracts" / "types.ts"
        if len(target_ts.parents) > 4
        else Path("__nonexistent__")
    )
    fallback_contracts = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "types.ts"
    contracts_ts = target_contracts if target_contracts.is_file() else fallback_contracts
    assert contracts_ts.is_file(), f"contracts types.ts not found: {contracts_ts}"

    node_paths = [
        str(p)
        for p in (
            target_ts.parents[2] / "node_modules" if len(target_ts.parents) > 2 else Path("__nonexistent__"),
            repo_client_dir / "node_modules",
        )
        if p.is_dir()
    ]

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


def _scan_keystore_script_secrets(script_text: str) -> list[str]:
    violations: list[str] = []
    if re.search(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----", script_text):
        violations.append("Detected embedded PEM private key header")
    if re.search(r"AIza[0-9A-Za-z\-_]{20,}", script_text):
        violations.append("Detected embedded Google API key")
    if re.search(r"sk_live_[0-9A-Za-z]{12,}", script_text):
        violations.append("Detected embedded live secret key")

    for m in re.finditer(r"-(storepass|keypass)\s+([^\s\\`]+)", script_text):
        flag = m.group(1)
        token = m.group(2).strip("\"'")
        if token and not token.startswith(("$", "%", ":env", ":file")):
            violations.append(f"Hardcoded -{flag} literal detected")

    assign_re = re.compile(
        r"^\s*(?:export\s+)?(\$?(?:KEYSTORE_PASSWORD|KEY_PASSWORD|ANDROID_KEYSTORE_PASSWORD|STORE_PASS|KEY_PASS|StorePass|KeyPass))\s*=\s*(.+?)\s*(?:#.*)?$"
    )
    for line in script_text.splitlines():
        m = assign_re.match(line)
        if not m:
            continue
        var_name = m.group(1)
        rhs = m.group(2).strip().strip("\"'")
        if rhs and not rhs.startswith(("$", "Read-Host", "(Read-Host", "[System.", "$(", "read ", "%")):
            violations.append(f"Hardcoded password assignment for {var_name}")
    return violations

# ---------------------------------------------------------------------------
# F21: Capacitor 7 + Media3 Android Shell (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F21")
def test_f21_tier1_android_manifest_foreground_media_playback() -> None:
    manifest_path = get_contract_path("android_manifest_xml")
    assert manifest_path.is_file()
    manifest_text = manifest_path.read_text(encoding="utf-8")
    assert "FOREGROUND_SERVICE_MEDIA_PLAYBACK" in manifest_text

    if resolve_subsystem("android") == "real":
        root = ET.fromstring(manifest_text)
        assert root.tag == "manifest"
        assert "android.permission.FOREGROUND_SERVICE" in manifest_text
        assert "android.permission.WAKE_LOCK" in manifest_text
        assert 'foregroundServiceType="mediaPlayback"' in manifest_text
        assert "CommuteMediaService" in manifest_text
    else:
        normalized = manifest_text.replace(
            "<manifest>",
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
            1,
        )
        root = ET.fromstring(normalized)
        assert root.tag == "manifest"


@pytest.mark.tier1
@pytest.mark.feature("F21")
def test_f21_tier1_commute_media_service_kotlin_media3_contract() -> None:
    service_path = get_contract_path("commute_media_service_kt")
    assert service_path.is_file()
    kt_text = service_path.read_text(encoding="utf-8")
    assert "package com.polyglot.intel" in kt_text
    assert "class CommuteMediaService" in kt_text

    if resolve_subsystem("android") == "real":
        assert "androidx.media3" in kt_text
        assert "MediaSessionService" in kt_text
        assert "ExoPlayer" in kt_text
        assert "onMediaButtonEvent" in kt_text


@pytest.mark.tier1
@pytest.mark.feature("F21")
def test_f21_tier1_native_audio_bridge_plugin_and_ts_parity(tmp_path: Path) -> None:
    plugin_path = get_contract_path("native_audio_bridge_plugin_kt")
    assert plugin_path.is_file()
    kt_text = plugin_path.read_text(encoding="utf-8")
    assert "package com.polyglot.intel" in kt_text
    assert "class NativeAudioBridgePlugin" in kt_text

    expected_methods = (
        "loadAndPlay",
        "pause",
        "resume",
        "seekTo",
        "getPosition",
        "startVoiceMemo",
        "stopVoiceMemo",
    )
    expected_events = ("onDoubleTapFlag", "onPlaybackProgress")

    if resolve_subsystem("android") == "real":
        assert "@CapacitorPlugin" in kt_text
        assert 'name = "NativeAudioBridge"' in kt_text
        for sym in (*expected_methods, *expected_events):
            assert sym in kt_text, f"Missing {sym} in NativeAudioBridgePlugin.kt"

    check_bridge, bridge_ts = _should_check_real_bridge()
    if check_bridge:
        ts_text = bridge_ts.read_text(encoding="utf-8")
        for sym in (*expected_methods, *expected_events):
            assert sym in ts_text, f"Missing {sym} in nativeAudioBridge.ts"

        probe = _run_ts_probe(
            bridge_ts,
            """
import { nativeAudioBridge } from "./nativeAudioBridge";

export default async function run() {
  const methods = [
    "loadAndPlay",
    "pause",
    "resume",
    "seekTo",
    "getPosition",
    "startVoiceMemo",
    "stopVoiceMemo",
  ];
  const callableMethods = methods.filter(
    (m) => typeof (nativeAudioBridge as unknown as Record<string, unknown>)[m] === "function"
  );
  const doubleTaps: unknown[] = [];
  const sub = await nativeAudioBridge.addListener("onDoubleTapFlag", (evt) => {
    doubleTaps.push(evt);
  });
  try {
    nativeAudioBridge.emitSimulatedDoubleTapFlag({
      articleId: "art-1",
      paragraphId: "p2",
      currentPositionSec: 12.5,
      timestampMs: 1764156000000,
    });
    await sub.remove();
    return { callableMethods, doubleTaps };
  } finally {
    nativeAudioBridge.resetForTesting();
  }
}
""",
            tmp_path,
        )
        assert set(probe["callableMethods"]) == set(expected_methods)
        assert len(probe["doubleTaps"]) == 1
        assert probe["doubleTaps"][0]["articleId"] == "art-1"
        assert probe["doubleTaps"][0]["paragraphId"] == "p2"
        assert probe["doubleTaps"][0]["currentPositionSec"] == pytest.approx(12.5)

    if resolve_subsystem("contracts") == "real":
        types_text = get_contract_path("contracts_types_ts").read_text(encoding="utf-8")
        for sym in (*expected_methods, *expected_events, "NativeAudioBridgePlugin"):
            assert sym in types_text


@pytest.mark.tier1
@pytest.mark.feature("F21")
def test_f21_tier1_capacitor_config_and_bridge_client_implementation(tmp_path: Path) -> None:
    manifest_text = get_contract_path("android_manifest_xml").read_text(encoding="utf-8")
    assert "FOREGROUND_SERVICE_MEDIA_PLAYBACK" in manifest_text
    service_text = get_contract_path("commute_media_service_kt").read_text(encoding="utf-8")
    assert "CommuteMediaService" in service_text
    plugin_text = get_contract_path("native_audio_bridge_plugin_kt").read_text(encoding="utf-8")
    assert "NativeAudioBridgePlugin" in plugin_text

    check_bridge, bridge_ts = _should_check_real_bridge()
    if check_bridge:
        ts_text = bridge_ts.read_text(encoding="utf-8")
        assert re.search(
            r'registerPlugin\b[^;]*\(\s*["\']NativeAudioBridge["\']\s*\)',
            ts_text,
        )
        probe = _run_ts_probe(
            bridge_ts,
            """
import { nativeAudioBridge } from "./nativeAudioBridge";

export default async function run() {
  const vibrated: number[] = [];
  const mediaActions: string[] = [];
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      vibrate: (ms: number) => {
        vibrated.push(ms);
        return true;
      },
      mediaSession: {
        metadata: null,
        setActionHandler: (action: string) => {
          mediaActions.push(action);
        },
      },
    },
  });
  try {
    await nativeAudioBridge.loadAndPlay({
      articleId: "art-cap",
      paragraphId: "p1",
      filePath: "seed://audio",
      startSec: 3,
      title: "Bridge Test",
    });
    const pos = await nativeAudioBridge.getPosition();
    await nativeAudioBridge.triggerHapticFlagFeedback();
    const memoStart = await nativeAudioBridge.startVoiceMemo({
      flagId: "flag-cap",
      maxDurationSec: 10,
    });
    const memoStop = await nativeAudioBridge.stopVoiceMemo();
    return { pos, vibrated, mediaActions, memoStart, memoStop };
  } finally {
    if (origNavDesc) {
      Object.defineProperty(globalThis, "navigator", origNavDesc);
    }
    nativeAudioBridge.resetForTesting();
  }
}
""",
            tmp_path,
        )
        assert probe["pos"]["isPlaying"] is True
        assert probe["pos"]["positionSec"] == pytest.approx(3.0)
        assert len(probe["vibrated"]) >= 1 and probe["vibrated"][0] > 0
        assert {"play", "pause", "seekto"}.issubset(set(probe["mediaActions"]))
        assert probe["memoStart"]["started"] is True
        assert probe["memoStop"]["filePath"] == "memos/flag-cap.opus"
        assert len(probe["memoStop"]["base64Data"]) > 0

    if resolve_subsystem("android") == "real":
        cap_cfg = repo_root() / "apps" / "client" / "capacitor.config.ts"
        assert cap_cfg.is_file()
        cfg_text = cap_cfg.read_text(encoding="utf-8")
        assert "com.polyglot.intel" in cfg_text
        assert "dist" in cfg_text


@pytest.mark.tier1
@pytest.mark.feature("F21")
def test_f21_tier1_double_tap_flag_event_persists_commute_flag(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/double-tap.htm",
            "lang": "en",
            "domain": "finance",
            "title": "Double Tap Flag Target",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    # Mirrors DoubleTapFlagEvent { articleId, paragraphId, currentPositionSec, timestampMs }
    evt = {
        "articleId": aid,
        "paragraphId": "p2",
        "currentPositionSec": 42.5,
        "timestampMs": 1764156000000,
    }
    flag_res = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "event_id": f"dtap-{evt['timestampMs']}",
            "article_id": evt["articleId"],
            "paragraph_id": evt["paragraphId"],
            "audio_sec": evt["currentPositionSec"],
            "track_hint": "both",
        },
    )
    assert flag_res.status_code == 200
    flag = flag_res.json()["flag"]
    assert flag["article_id"] == aid
    assert flag["paragraph_id"] == "p2"
    assert flag["audio_sec"] == pytest.approx(42.5)
    assert flag["track_hint"] == "both"

    articles = api_client.get("/api/articles", params={"user_id": default_user_id}).json()["articles"]
    parent = next(a for a in articles if a["id"] == aid)
    assert parent["is_pinned"] is True


# ---------------------------------------------------------------------------
# F22: GitHub Actions APK Pipeline & keytool Script (5 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F22")
def test_f22_tier1_build_apk_workflow_ubuntu_node22_jdk21() -> None:
    wf_path = get_contract_path("build_apk_yml")
    assert wf_path.is_file()
    yml_text = wf_path.read_text(encoding="utf-8")
    assert "ubuntu-latest" in yml_text
    assert "jobs:" in yml_text

    if resolve_subsystem("ci") == "real":
        assert "22" in yml_text
        assert "21" in yml_text
        assert "temurin" in yml_text.lower()
        assert "npm run build" in yml_text
        assert "npx cap sync android" in yml_text


@pytest.mark.tier1
@pytest.mark.feature("F22")
def test_f22_tier1_build_apk_workflow_signing_secrets_and_artifact() -> None:
    wf_path = get_contract_path("build_apk_yml")
    assert wf_path.is_file()
    yml_text = wf_path.read_text(encoding="utf-8")
    assert "name:" in yml_text
    assert "on:" in yml_text
    assert "jobs:" in yml_text
    assert "runs-on: ubuntu-latest" in yml_text

    required_secrets = (
        "ANDROID_KEYSTORE_BASE64",
        "KEYSTORE_PASSWORD",
        "KEY_ALIAS",
        "KEY_PASSWORD",
    )
    required_vite_envs = (
        "VITE_SUPABASE_URL",
        "VITE_SUPABASE_ANON_KEY",
        "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",
    )

    env_vars = parse_env_file(get_contract_path("env_example"))
    for env_key in required_vite_envs:
        assert env_key in env_vars, f"Missing {env_key} in .env.example"

    if resolve_subsystem("ci") == "real":
        for secret in required_secrets:
            assert secret in yml_text, f"Missing secret {secret} in build-apk.yml"
            assert re.search(rf"secrets\.{secret}\b", yml_text), (
                f"Secret {secret} must be referenced via GitHub secrets context"
            )
        for env_key in required_vite_envs:
            assert env_key in yml_text, f"Missing env {env_key} in build-apk.yml"
        assert "assembleRelease" in yml_text
        assert "polyglot-intel-release.apk" in yml_text


@pytest.mark.tier1
@pytest.mark.feature("F22")
def test_f22_tier1_init_keystore_ps1_script_present() -> None:
    ps1_path = get_contract_path("init_keystore_ps1")
    assert ps1_path.is_file()
    ps1_text = ps1_path.read_text(encoding="utf-8")
    assert len(ps1_text.strip()) > 0
    assert "keytool" in ps1_text

    if resolve_subsystem("ci") == "real":
        for flag in ("-genkeypair", "-keyalg", "-keystore", "-alias"):
            assert flag in ps1_text, f"Missing {flag} in init-keystore.ps1"


@pytest.mark.tier1
@pytest.mark.feature("F22")
def test_f22_tier1_init_keystore_sh_script_present() -> None:
    sh_path = get_contract_path("init_keystore_sh")
    assert sh_path.is_file()
    sh_text = sh_path.read_text(encoding="utf-8")
    assert sh_text.startswith("#!/usr/bin/env bash") or sh_text.startswith("#!/bin/bash")
    assert "keytool" in sh_text

    if resolve_subsystem("ci") == "real":
        for flag in ("-genkeypair", "-keyalg", "-keystore", "-alias"):
            assert flag in sh_text, f"Missing {flag} in init-keystore.sh"


@pytest.mark.tier1
@pytest.mark.feature("F22")
def test_f22_tier1_workflow_has_no_hardcoded_keystore_secrets() -> None:
    for key in ("build_apk_yml", "init_keystore_ps1", "init_keystore_sh"):
        text = get_contract_path(key).read_text(encoding="utf-8")
        violations = _scan_keystore_script_secrets(text)
        assert violations == [], f"Secret/password leak detected in {key}: {violations}"


# ---------------------------------------------------------------------------
# F23: Personal-Phase Compliance & BYOK Seams & Live Readiness (6 Tier 1 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier1
@pytest.mark.feature("F23")
def test_f23_tier1_no_forbidden_personal_phase_features(tmp_path: Path) -> None:
    scanner = get_compliance_scanner()
    if resolve_subsystem("compliance") == "real":
        hits = scanner.scan_forbidden_personal_features(repo_root())
    else:
        clean_dir = tmp_path / "clean_repo"
        clean_dir.mkdir(parents=True, exist_ok=True)
        (clean_dir / "main.py").write_text("def read_bundle(): return {'ok': True}\n", encoding="utf-8")
        hits = scanner.scan_forbidden_personal_features(clean_dir)
    assert hits == [], f"Forbidden personal-phase features detected: {hits}"


@pytest.mark.tier1
@pytest.mark.feature("F23")
def test_f23_tier1_no_cuda_packages_in_worker_pyproject() -> None:
    scanner = get_compliance_scanner()
    pyproject_path = get_pyproject_path()
    assert pyproject_path.is_file()
    violations = scanner.scan_cuda_dependencies(pyproject_path)
    assert violations == [], f"Forbidden CUDA packages found: {violations}"


@pytest.mark.tier1
@pytest.mark.feature("F23")
def test_f23_tier1_all_four_byok_seams_intact() -> None:
    scanner = get_compliance_scanner()
    if resolve_subsystem("compliance") == "real" and resolve_subsystem("llm") == "real":
        seams = scanner.scan_byok_seams(repo_root())
        assert seams["llm_provider_abc"] is True
        assert seams["user_id_all_8_tables"] is True
        assert seams["rls_comment_block"] is True
        assert seams["study_bundle_contract"] is True
        assert seams["externalized_profile"] is True
    else:
        # Check materialized seams + real SQL/contracts/config where already present
        sql_ddl = inspect_sql_ddl(get_contract_path("initial_schema_sql").read_text(encoding="utf-8"))
        assert sql_ddl["has_rls_in_comments"] is True
        assert sql_ddl["has_active_rls"] is False
        seams = scanner.scan_byok_seams() if resolve_subsystem("compliance") == "harness" else scanner.scan_byok_seams(repo_root())
        assert seams["user_id_all_8_tables"] is True
        assert seams["rls_comment_block"] is True
        assert seams["study_bundle_contract"] is True
        assert seams["externalized_profile"] is True
        assert seams["llm_provider_abc"] is True


@pytest.mark.tier1
@pytest.mark.feature("F23")
def test_f23_tier1_phase4_rls_disabled_in_personal_phase() -> None:
    sql_text = get_contract_path("initial_schema_sql").read_text(encoding="utf-8")
    ddl = inspect_sql_ddl(sql_text)
    assert ddl["has_rls_in_comments"] is True
    assert ddl["has_active_rls"] is False


@pytest.mark.tier1
@pytest.mark.feature("F23")
def test_f23_tier1_live_readiness_audit_returns_expected_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scanner = get_compliance_scanner()
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-placeholder")
    monkeypatch.setenv("R2_ENDPOINT", "https://example.r2.cloudflarestorage.com")
    monkeypatch.setenv("R2_ACCESS_KEY_ID", "test-r2-access-key")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-placeholder")

    readiness = scanner.audit_live_readiness()
    assert set(readiness.keys()) == {"supabase", "r2", "gemini_api", "ffmpeg", "node"}
    assert all(isinstance(v, bool) for v in readiness.values())
    assert readiness["supabase"] is True
    assert readiness["r2"] is True
    assert readiness["gemini_api"] is True


@pytest.mark.tier1
@pytest.mark.feature("F23")
def test_f23_tier1_health_endpoint_reports_cpu_only_and_mode(
    api_client: Any,
) -> None:
    res = api_client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["cpu_only"] is True
    assert body["mode"] in {"offline", "live"}
    assert isinstance(body["providers"], dict)
    assert len(body["providers"]) >= 1
