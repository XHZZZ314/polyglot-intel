"""Tier 2 boundary, edge, and negative tests for F21 (Android Media3), F22 (CI APK), and F23 (Compliance)."""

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

from harness import target_adapter
from harness.target_adapter import (
    get_compliance_scanner,
    get_contract_path,
    get_target_mode,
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


def _validate_android_manifest(xml_text: str, *, strict_media3: bool) -> list[str]:
    errors: list[str] = []
    parse_text = xml_text
    if not strict_media3 and "<manifest>" in parse_text and "xmlns:android=" not in parse_text:
        parse_text = parse_text.replace(
            "<manifest>",
            '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
            1,
        )
    try:
        root = ET.fromstring(parse_text)
    except ET.ParseError as exc:
        return [f"Malformed XML: {exc}"]
    if root.tag != "manifest":
        errors.append(f"Root tag must be 'manifest', got {root.tag!r}")
    if "FOREGROUND_SERVICE_MEDIA_PLAYBACK" not in xml_text:
        errors.append("Missing FOREGROUND_SERVICE_MEDIA_PLAYBACK permission")
    if strict_media3:
        for token in (
            "android.permission.FOREGROUND_SERVICE",
            "android.permission.WAKE_LOCK",
            'foregroundServiceType="mediaPlayback"',
            "CommuteMediaService",
        ):
            if token not in xml_text:
                errors.append(f"Missing required Media3 token: {token}")
    return errors


def _validate_ci_workflow(yml_text: str) -> list[str]:
    errors: list[str] = []
    if "ubuntu-latest" not in yml_text:
        errors.append("Workflow must run on ubuntu-latest")
    for secret in ("ANDROID_KEYSTORE_BASE64", "KEYSTORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD"):
        if secret not in yml_text:
            errors.append(f"Missing signing secret: {secret}")
    if not re.search(r"java-version\s*:\s*['\"]?21['\"]?", yml_text):
        errors.append("Workflow must configure Temurin JDK 21")
    if "cap sync android" not in yml_text:
        errors.append("Workflow must run npx cap sync android")
    if "polyglot-intel-release.apk" not in yml_text:
        errors.append("Workflow must upload polyglot-intel-release.apk")
    return errors


# ---------------------------------------------------------------------------
# F21 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F21")
def test_f21_tier2_reject_manifest_missing_media_playback_permission() -> None:
    manifest_text = get_contract_path("android_manifest_xml").read_text(encoding="utf-8")
    strict = resolve_subsystem("android") == "real"
    assert _validate_android_manifest(manifest_text, strict_media3=strict) == []

    incomplete_manifest = (
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android">'
        '<uses-permission android:name="android.permission.INTERNET"/>'
        "</manifest>"
    )
    errs = _validate_android_manifest(incomplete_manifest, strict_media3=True)
    assert any("FOREGROUND_SERVICE_MEDIA_PLAYBACK" in e for e in errs)
    assert any("WAKE_LOCK" in e for e in errs)

    malformed_errs = _validate_android_manifest("<manifest><unclosed>", strict_media3=False)
    assert any("Malformed XML" in e for e in malformed_errs)


@pytest.mark.tier2
@pytest.mark.feature("F21")
def test_f21_tier2_native_bridge_clamps_negative_seek_and_overlong_memo(
    api_client: Any,
    default_user_id: str,
    tmp_path: Path,
) -> None:
    check_bridge, bridge_ts = _should_check_real_bridge()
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
      articleId: "art-clamp",
      paragraphId: "p1",
      filePath: "seed://clamp",
      startSec: -12,
    });
    const afterNegStart = await nativeAudioBridge.getPosition();

    await nativeAudioBridge.seekTo({ positionSec: -5.5 });
    const afterNegSeek = await nativeAudioBridge.getPosition();

    const overStart = await nativeAudioBridge.startVoiceMemo({
      flagId: "f-over",
      maxDurationSec: 999,
    });
    const overStop = await nativeAudioBridge.stopVoiceMemo();

    const negStart = await nativeAudioBridge.startVoiceMemo({
      flagId: "f-neg",
      maxDurationSec: -5,
    });
    const negStop = await nativeAudioBridge.stopVoiceMemo();

    return { afterNegStart, afterNegSeek, delays, overStart, overStop, negStart, negStop };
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
        assert probe["overStart"]["started"] is True
        assert probe["negStart"]["started"] is True
        assert len(probe["delays"]) >= 2
        assert 1000 <= probe["delays"][0] <= 10000
        assert 1000 <= probe["delays"][1] <= 10000
        assert 0.0 < probe["overStop"]["durationSec"] <= 10.0
        assert 0.0 < probe["negStop"]["durationSec"] <= 10.0

    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/neg-seek.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    aid = ingest.json()["article"]["id"]

    neg_flag = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "audio_sec": -5.0,
            "track_hint": "both",
        },
    )
    assert neg_flag.status_code == 422


@pytest.mark.tier2
@pytest.mark.feature("F21")
def test_f21_tier2_bridge_contract_parity_in_types_ts() -> None:
    methods = (
        "loadAndPlay",
        "pause",
        "resume",
        "seekTo",
        "getPosition",
        "startVoiceMemo",
        "stopVoiceMemo",
    )
    events = ("onDoubleTapFlag", "onPlaybackProgress")

    check_bridge, bridge_path = _should_check_real_bridge()
    if check_bridge:
        bridge_ts = bridge_path.read_text(encoding="utf-8")
        for sym in (*methods, *events):
            assert sym in bridge_ts

    svc_text = get_contract_path("commute_media_service_kt").read_text(encoding="utf-8")
    plg_text = get_contract_path("native_audio_bridge_plugin_kt").read_text(encoding="utf-8")
    assert "CommuteMediaService" in svc_text
    assert "NativeAudioBridgePlugin" in plg_text

    if resolve_subsystem("contracts") == "real":
        types_text = get_contract_path("contracts_types_ts").read_text(encoding="utf-8")
        for sym in (*methods, *events, "DoubleTapFlagEvent", "PlaybackProgressEvent"):
            assert sym in types_text
    else:
        mat_types = get_contract_path("contracts_types_ts").read_text(encoding="utf-8")
        assert "StudyBundle" in mat_types


@pytest.mark.tier2
@pytest.mark.feature("F21")
def test_f21_tier2_kotlin_service_and_plugin_package_integrity() -> None:
    svc_text = get_contract_path("commute_media_service_kt").read_text(encoding="utf-8")
    plg_text = get_contract_path("native_audio_bridge_plugin_kt").read_text(encoding="utf-8")
    assert "package com.polyglot.intel" in svc_text
    assert "package com.polyglot.intel" in plg_text
    assert "class CommuteMediaService" in svc_text
    assert "class NativeAudioBridgePlugin" in plg_text

    if resolve_subsystem("android") == "real":
        assert "@CapacitorPlugin" in plg_text
        assert "MediaSession.Callback" in svc_text


@pytest.mark.tier2
@pytest.mark.feature("F21")
def test_f21_tier2_double_tap_flag_on_deleted_or_missing_article_fails_gracefully(
    api_client: Any,
    default_user_id: str,
) -> None:
    ingest = api_client.post(
        "/api/ingest/url",
        json={
            "user_id": default_user_id,
            "url": "https://www.bis.org/publ/qtrpdf/delete-me.htm",
            "lang": "en",
            "domain": "finance",
        },
    )
    assert ingest.status_code == 200
    aid = ingest.json()["article"]["id"]

    del_res = api_client.delete(f"/api/articles/{aid}", params={"user_id": default_user_id})
    assert del_res.status_code == 200

    flag_after_del = api_client.post(
        "/api/commute/flags",
        json={
            "user_id": default_user_id,
            "article_id": aid,
            "paragraph_id": "p1",
            "audio_sec": 12.0,
            "track_hint": "both",
        },
    )
    assert flag_after_del.status_code == 404


# ---------------------------------------------------------------------------
# F22 Boundaries (5 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F22")
def test_f22_tier2_ci_validator_rejects_missing_signing_secrets() -> None:
    bad_yml = (
        "jobs:\n  build:\n    runs-on: ubuntu-latest\n"
        "    steps:\n      - with:\n          java-version: '21'\n"
        "      - run: npx cap sync android\n"
        "      - run: echo polyglot-intel-release.apk\n"
    )
    errs = _validate_ci_workflow(bad_yml)
    assert len(errs) == 4
    assert all("Missing signing secret" in e for e in errs)

    if resolve_subsystem("ci") == "real":
        real_yml = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
        assert _validate_ci_workflow(real_yml) == []


@pytest.mark.tier2
@pytest.mark.feature("F22")
def test_f22_tier2_ci_validator_rejects_wrong_jdk_or_missing_cap_sync() -> None:
    wrong_jdk_yml = (
        "jobs:\n  build:\n    runs-on: ubuntu-latest\n"
        "    steps:\n      - with:\n          java-version: '17'\n"
        "      - run: ./gradlew assembleRelease\n"
        "      - env:\n          ANDROID_KEYSTORE_BASE64: a\n          KEYSTORE_PASSWORD: b\n"
        "          KEY_ALIAS: c\n          KEY_PASSWORD: d\n"
        "      - run: echo polyglot-intel-release.apk\n"
    )
    errs = _validate_ci_workflow(wrong_jdk_yml)
    assert any("JDK 21" in e for e in errs)
    assert any("cap sync android" in e for e in errs)

    if resolve_subsystem("ci") == "real":
        real_yml = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
        assert real_yml.index("cap sync android") < real_yml.index("assembleRelease")


@pytest.mark.tier2
@pytest.mark.feature("F22")
def test_f22_tier2_keystore_scripts_reject_hardcoded_prod_passwords() -> None:
    for key in ("init_keystore_ps1", "init_keystore_sh"):
        text = get_contract_path(key).read_text(encoding="utf-8")
        violations = _scan_keystore_script_secrets(text)
        assert violations == [], f"Unexpected secret/password leak in {key}: {violations}"

    safe_ps1 = (
        '$StorePass = Read-Host -AsSecureString\n'
        'keytool -genkeypair -keystore release.jks -storepass "$env:KEYSTORE_PASSWORD" -keypass "$env:KEY_PASSWORD"\n'
    )
    safe_sh = (
        '#!/usr/bin/env bash\n'
        'KEYSTORE_PASSWORD="${KEYSTORE_PASSWORD:-}"\n'
        'keytool -genkeypair -keystore release.jks -storepass "$KEYSTORE_PASSWORD" -keypass "$KEY_PASSWORD"\n'
    )
    assert _scan_keystore_script_secrets(safe_ps1) == []
    assert _scan_keystore_script_secrets(safe_sh) == []

    bad_pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE\n"
    bad_ps1 = 'keytool -genkeypair -keystore release.jks -storepass "HardcodedProdPass123!"\n'
    bad_sh = 'KEYSTORE_PASSWORD="MyProdPassword"\nkeytool -genkeypair -keypass HardcodedKey99\n'

    assert len(_scan_keystore_script_secrets(bad_pem)) >= 1
    assert any("storepass" in v for v in _scan_keystore_script_secrets(bad_ps1))
    sh_violations = _scan_keystore_script_secrets(bad_sh)
    assert any("KEYSTORE_PASSWORD" in v for v in sh_violations)
    assert any("keypass" in v for v in sh_violations)


@pytest.mark.tier2
@pytest.mark.feature("F22")
def test_f22_tier2_apk_artifact_name_contract() -> None:
    missing_apk_yml = (
        "jobs:\n  build:\n    runs-on: ubuntu-latest\n"
        "    steps:\n      - with:\n          java-version: '21'\n"
        "      - run: npx cap sync android\n"
        "      - env:\n          ANDROID_KEYSTORE_BASE64: a\n          KEYSTORE_PASSWORD: b\n"
        "          KEY_ALIAS: c\n          KEY_PASSWORD: d\n"
    )
    errs = _validate_ci_workflow(missing_apk_yml)
    assert any("polyglot-intel-release.apk" in e for e in errs)

    if resolve_subsystem("ci") == "real":
        real_yml = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
        assert "polyglot-intel-release.apk" in real_yml


@pytest.mark.tier2
@pytest.mark.feature("F22")
def test_f22_tier2_workflow_runs_on_ubuntu_not_windows_android_studio() -> None:
    yml_text = get_contract_path("build_apk_yml").read_text(encoding="utf-8")
    assert "ubuntu-latest" in yml_text
    assert "windows-latest" not in yml_text
    assert "android-studio" not in yml_text.lower()


# ---------------------------------------------------------------------------
# F23 Boundaries (6 Tier 2 tests)
# ---------------------------------------------------------------------------


@pytest.mark.tier2
@pytest.mark.feature("F23")
def test_f23_tier2_scanner_detects_forbidden_auth_billing_plaza(tmp_path: Path) -> None:
    bad_root = tmp_path / "forbidden_repo"
    (bad_root / "src").mkdir(parents=True)
    (bad_root / "src" / "routes.ts").write_text(
        "const a = 'api/auth/login'; const b = 'api/auth/signup';\n",
        encoding="utf-8",
    )
    (bad_root / "src" / "billing.py").write_text(
        "import stripe\nsubscription_billing = True\npublic_plaza = False\n",
        encoding="utf-8",
    )

    scanner = get_compliance_scanner()
    hits = scanner.scan_forbidden_personal_features(bad_root)
    patterns_hit = {h["pattern"] for h in hits}
    assert len(patterns_hit) == 5


@pytest.mark.tier2
@pytest.mark.feature("F23")
def test_f23_tier2_scanner_ignores_tests_venv_and_node_modules(tmp_path: Path) -> None:
    scoped_root = tmp_path / "ignored_dirs"
    for rel in ("tests/test_sample.py", ".venv/lib.py", "node_modules/pkg/index.ts"):
        p = scoped_root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("stripe subscription_billing public_plaza api/auth/login\n", encoding="utf-8")

    clean_src = scoped_root / "src" / "app.tsx"
    clean_src.parent.mkdir(parents=True, exist_ok=True)
    clean_src.write_text("export const App = () => 'polyglot';\n", encoding="utf-8")

    scanner = get_compliance_scanner()
    assert scanner.scan_forbidden_personal_features(scoped_root) == []


@pytest.mark.tier2
@pytest.mark.feature("F23")
def test_f23_tier2_cuda_scanner_flags_all_forbidden_cuda_packages(tmp_path: Path) -> None:
    bad_pyproject = tmp_path / "pyproject.toml"
    bad_pyproject.write_text(
        '[project]\ndependencies = ["vllm>=0.6", "torch+cu124", "mineru>=1.0"]\n',
        encoding="utf-8",
    )
    scanner = get_compliance_scanner()
    violations = scanner.scan_cuda_dependencies(bad_pyproject)
    found = {v["package"] for v in violations}
    assert {"vllm", "torch+cu", "mineru"}.issubset(found)


@pytest.mark.tier2
@pytest.mark.feature("F23")
def test_f23_tier2_byok_seams_fail_when_any_seam_missing(tmp_path: Path) -> None:
    scanner = get_compliance_scanner()
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    empty_seams = scanner.scan_byok_seams(empty_dir)
    assert all(v is False for v in empty_seams.values())

    partial = tmp_path / "partial"
    (partial / "services" / "worker" / "providers").mkdir(parents=True)
    (partial / "supabase" / "migrations").mkdir(parents=True)
    (partial / "services" / "worker" / "providers" / "llm_base.py").write_text(
        "class LLMProvider:\n    def generate_text(self, p: str) -> str: return p\n",
        encoding="utf-8",
    )
    (partial / "supabase" / "migrations" / "0001_initial_schema.sql").write_text(
        "CREATE TABLE user_profiles (user_id UUID PRIMARY KEY);\n"
        "ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;\n",
        encoding="utf-8",
    )
    partial_seams = scanner.scan_byok_seams(partial)
    assert partial_seams["llm_provider_abc"] is False
    assert partial_seams["rls_comment_block"] is False


@pytest.mark.tier2
@pytest.mark.feature("F23")
def test_f23_tier2_live_readiness_handles_missing_and_blank_env_vars(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for var in (
        "SUPABASE_URL",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ENDPOINT",
        "R2_ENDPOINT_URL",
        "R2_ACCESS_KEY_ID",
        "GEMINI_API_KEY",
    ):
        monkeypatch.setenv(var, "")

    scanner = get_compliance_scanner()
    readiness = scanner.audit_live_readiness()
    assert readiness["supabase"] is False
    assert readiness["r2"] is False
    assert readiness["gemini_api"] is False
    assert isinstance(readiness["ffmpeg"], bool)
    assert isinstance(readiness["node"], bool)


@pytest.mark.tier2
@pytest.mark.feature("F23")
def test_f23_tier2_unsupported_target_mode_raises_value_error(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("POLYGLOT_E2E_TARGET", "invalid_mode")
    with pytest.raises(ValueError):
        get_target_mode()

    monkeypatch.setenv("POLYGLOT_E2E_TARGET", "real")
    empty_repo = tmp_path / "missing_real_repo"
    empty_repo.mkdir()
    monkeypatch.setattr(target_adapter, "repo_root", lambda: empty_repo)
    with pytest.raises(RuntimeError):
        resolve_subsystem("android")
