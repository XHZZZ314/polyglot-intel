#!/usr/bin/env python3
"""Comprehensive Milestone M5 (F21-F22) validation suite using pure Python stdlib unittest (also pytest-compatible)."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

try:
    import yaml  # type: ignore[import-untyped]
except ImportError:
    yaml = None

REPO_ROOT = Path(__file__).resolve().parent.parent
CLIENT_DIR = REPO_ROOT / "apps" / "client"
ANDROID_DIR = CLIENT_DIR / "android"
APP_MAIN_DIR = ANDROID_DIR / "app" / "src" / "main"
JAVA_PKG_DIR = APP_MAIN_DIR / "java" / "com" / "polyglot" / "intel"
WORKFLOW_PATH = REPO_ROOT / ".github" / "workflows" / "build-apk.yml"
PS1_PATH = REPO_ROOT / "scripts" / "init-keystore.ps1"
SH_PATH = REPO_ROOT / "scripts" / "init-keystore.sh"
READINESS_PATH = REPO_ROOT / "scripts" / "verify-live-readiness.py"
CONTRACTS_TYPES_PATH = REPO_ROOT / "packages" / "contracts" / "types.ts"


class TestM5CapacitorAndMedia3(unittest.TestCase):
    def test_package_json_and_capacitor_config(self) -> None:
        pkg = json.loads((CLIENT_DIR / "package.json").read_text(encoding="utf-8"))
        deps = pkg.get("dependencies", {})
        dev_deps = pkg.get("devDependencies", {})

        self.assertIn("@capacitor/core", deps)
        self.assertIn("@capacitor/android", deps)
        self.assertIn("@capacitor/cli", dev_deps)

        for name, ver in [
            ("@capacitor/core", deps["@capacitor/core"]),
            ("@capacitor/android", deps["@capacitor/android"]),
            ("@capacitor/cli", dev_deps["@capacitor/cli"]),
        ]:
            self.assertRegex(ver, r"^\^?7\.", f"{name} must stay on Capacitor 7, got {ver}")
            self.assertNotRegex(ver, r"^\^?8\.", f"{name} must never use Capacitor 8, got {ver}")

        cap_cfg = (CLIENT_DIR / "capacitor.config.ts").read_text(encoding="utf-8")
        self.assertIn('appId: "com.polyglot.intel"', cap_cfg)
        self.assertIn('appName: "Polyglot Intel"', cap_cfg)
        self.assertIn('webDir: "dist"', cap_cfg)
        self.assertIn('androidScheme: "https"', cap_cfg)
        self.assertIn("allowMixedContent: true", cap_cfg)

    def test_android_manifest_permissions_and_media_service(self) -> None:
        manifest_path = APP_MAIN_DIR / "AndroidManifest.xml"
        self.assertTrue(manifest_path.is_file(), "AndroidManifest.xml missing")

        tree = ET.parse(manifest_path)
        root = tree.getroot()
        ns = "{http://schemas.android.com/apk/res/android}"

        perms = {elem.attrib.get(f"{ns}name") for elem in root.findall("uses-permission")}
        expected_perms = {
            "android.permission.INTERNET",
            "android.permission.FOREGROUND_SERVICE",
            "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
            "android.permission.WAKE_LOCK",
            "android.permission.RECORD_AUDIO",
            "android.permission.VIBRATE",
            "android.permission.POST_NOTIFICATIONS",
        }
        self.assertTrue(expected_perms.issubset(perms), f"Missing permissions: {expected_perms - perms}")

        app = root.find("application")
        self.assertIsNotNone(app)
        assert app is not None
        self.assertEqual(app.attrib.get(f"{ns}networkSecurityConfig"), "@xml/network_security_config")

        services = app.findall("service")
        media_services = [
            svc for svc in services if svc.attrib.get(f"{ns}name") == "com.polyglot.intel.CommuteMediaService"
        ]
        self.assertEqual(len(media_services), 1)
        svc = media_services[0]
        self.assertEqual(svc.attrib.get(f"{ns}foregroundServiceType"), "mediaPlayback")
        self.assertEqual(svc.attrib.get(f"{ns}exported"), "true")

        svc_actions = {
            act.attrib.get(f"{ns}name")
            for filt in svc.findall("intent-filter")
            for act in filt.findall("action")
        }
        self.assertIn("androidx.media3.session.MediaSessionService", svc_actions)
        self.assertIn("android.intent.action.MEDIA_BUTTON", svc_actions)

        receivers = app.findall("receiver")
        self.assertTrue(
            any(r.attrib.get(f"{ns}name") == "androidx.media3.session.MediaButtonReceiver" for r in receivers)
        )

        # Verify network_security_config restricts cleartext strictly to 127.0.0.1 & localhost
        nsc_path = APP_MAIN_DIR / "res" / "xml" / "network_security_config.xml"
        self.assertTrue(nsc_path.is_file())
        nsc_root = ET.parse(nsc_path).getroot()
        base_cfg = nsc_root.find("base-config")
        self.assertIsNotNone(base_cfg)
        assert base_cfg is not None
        self.assertEqual(base_cfg.attrib.get("cleartextTrafficPermitted"), "false")

        self.assertTrue((APP_MAIN_DIR / "res" / "drawable" / "ic_commute_flag.xml").is_file())

    def test_gradle_kotlin_media3_and_safe_signing(self) -> None:
        gradle_props = (ANDROID_DIR / "gradle.properties").read_text(encoding="utf-8")
        self.assertIn("kotlin_version=2.0.21", gradle_props)

        root_gradle = (ANDROID_DIR / "build.gradle").read_text(encoding="utf-8")
        self.assertIn("kotlin_version = '2.0.21'", root_gradle)
        self.assertIn("org.jetbrains.kotlin:kotlin-gradle-plugin", root_gradle)

        app_gradle = (ANDROID_DIR / "app" / "build.gradle").read_text(encoding="utf-8")
        self.assertIn("apply plugin: 'kotlin-android'", app_gradle)
        self.assertIn("JavaVersion.VERSION_21", app_gradle)
        self.assertIn("jvmTarget = '21'", app_gradle)
        self.assertIn("androidx.media3:media3-exoplayer:1.6.1", app_gradle)
        self.assertIn("androidx.media3:media3-session:1.6.1", app_gradle)
        self.assertIn("androidx.media3:media3-ui:1.6.1", app_gradle)
        self.assertIn("ANDROID_KEYSTORE_PATH", app_gradle)
        self.assertIn("KEYSTORE_PASSWORD", app_gradle)
        self.assertIn("KEY_ALIAS", app_gradle)
        self.assertIn("KEY_PASSWORD", app_gradle)
        self.assertIn("hasReleaseKeystore", app_gradle)

    def test_kotlin_services_and_contracts_parity(self) -> None:
        service_kt = (JAVA_PKG_DIR / "CommuteMediaService.kt").read_text(encoding="utf-8")
        plugin_kt = (JAVA_PKG_DIR / "NativeAudioBridgePlugin.kt").read_text(encoding="utf-8")
        main_activity = (JAVA_PKG_DIR / "MainActivity.java").read_text(encoding="utf-8")
        contracts_ts = CONTRACTS_TYPES_PATH.read_text(encoding="utf-8")

        self.assertIn("package com.polyglot.intel", service_kt)
        self.assertIn("MediaSessionService()", service_kt)
        self.assertIn("ExoPlayer.Builder", service_kt)
        self.assertIn("C.USAGE_MEDIA", service_kt)
        self.assertIn("C.AUDIO_CONTENT_TYPE_SPEECH", service_kt)
        self.assertIn("setHandleAudioBecomingNoisy(true)", service_kt)
        self.assertIn("C.WAKE_MODE_NETWORK", service_kt)
        self.assertIn("onMediaButtonEvent", service_kt)
        self.assertIn("DOUBLE_TAP_WINDOW_MS = 500L", service_kt)
        self.assertIn("VibrationEffect.createOneShot(40L", service_kt)
        self.assertIn("magazine/$safeArticleId/narration.opus", service_kt)
        self.assertIn('trimmed.startsWith("seed://")', service_kt)
        self.assertIn("onTaskRemoved", service_kt)

        self.assertIn('@CapacitorPlugin', plugin_kt)
        self.assertIn('name = "NativeAudioBridge"', plugin_kt)
        for method in [
            "loadAndPlay",
            "pause",
            "resume",
            "seekTo",
            "getPosition",
            "startVoiceMemo",
            "stopVoiceMemo",
        ]:
            self.assertIn(f"{method}(", contracts_ts)
            self.assertIn(f"fun {method}(", plugin_kt)

        for event_name in ["onDoubleTapFlag", "onPlaybackProgress"]:
            self.assertIn(event_name, contracts_ts)
            self.assertIn(f'notifyListeners("{event_name}"', plugin_kt)

        self.assertIn("MediaRecorder.OutputFormat.OGG", plugin_kt)
        self.assertIn("MediaRecorder.AudioEncoder.OPUS", plugin_kt)
        self.assertIn("MediaRecorder.OutputFormat.MPEG_4", plugin_kt)
        self.assertIn("MediaRecorder.AudioEncoder.AAC", plugin_kt)
        self.assertIn("registerPlugin(NativeAudioBridgePlugin.class)", main_activity)

    def test_gap10_player_error_recovery_and_voice_memo_cleanup(self) -> None:
        service_kt = (JAVA_PKG_DIR / "CommuteMediaService.kt").read_text(encoding="utf-8")
        plugin_kt = (JAVA_PKG_DIR / "NativeAudioBridgePlugin.kt").read_text(encoding="utf-8")

        self.assertIn("import androidx.media3.common.PlaybackException", service_kt)
        error_match = re.search(
            r"override fun onPlayerError\(error: PlaybackException\) \{(.*?)\n            \}",
            service_kt,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(error_match, "CommuteMediaService.kt must override onPlayerError")
        assert error_match is not None
        error_body = error_match.group(1)
        self.assertIn("stopProgressTicker()", error_body)
        self.assertIn("snapshotIsPlaying = false", error_body)
        self.assertIn("emitProgress()", error_body)

        stop_match = re.search(
            r"fun stopVoiceMemo\(call: PluginCall\) \{(.*?)\n    \}",
            plugin_kt,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(stop_match, "NativeAudioBridgePlugin.kt missing stopVoiceMemo")
        assert stop_match is not None
        stop_body = stop_match.group(1)
        self.assertIn("activeMemoFile = null", stop_body)
        self.assertIn("finally", stop_body)
        self.assertIn("outFile.delete()", stop_body)

    def test_media3_unstable_api_optin_and_release_lint_safety(self) -> None:
        service_kt = (JAVA_PKG_DIR / "CommuteMediaService.kt").read_text(encoding="utf-8")
        plugin_kt = (JAVA_PKG_DIR / "NativeAudioBridgePlugin.kt").read_text(encoding="utf-8")
        app_gradle = (ANDROID_DIR / "app" / "build.gradle").read_text(encoding="utf-8")

        self.assertIn("import androidx.annotation.OptIn", service_kt)
        self.assertIn("import androidx.media3.common.util.UnstableApi", service_kt)
        self.assertIn("@OptIn(UnstableApi::class)", service_kt)

        self.assertIn("import androidx.annotation.OptIn", plugin_kt)
        self.assertIn("import androidx.media3.common.util.UnstableApi", plugin_kt)
        self.assertIn("@OptIn(UnstableApi::class)", plugin_kt)

        self.assertIn("-opt-in=androidx.media3.common.util.UnstableApi", app_gradle)
        self.assertIn("UnsafeOptInUsageError", app_gradle)

    def test_main_looper_safety_cold_start_queue_and_edge_case_regressions(self) -> None:
        service_kt = (JAVA_PKG_DIR / "CommuteMediaService.kt").read_text(encoding="utf-8")
        plugin_kt = (JAVA_PKG_DIR / "NativeAudioBridgePlugin.kt").read_text(encoding="utf-8")

        # Main-looper-safe snapshot and ExoPlayer thread isolation
        self.assertIn("@Volatile", service_kt)
        self.assertIn("snapshotPositionSec", service_kt)
        self.assertIn("snapshotIsPlaying", service_kt)
        self.assertIn("updateSnapshotOnMain()", service_kt)
        self.assertIn("onPositionDiscontinuity", service_kt)
        self.assertIn("Looper.myLooper() == Looper.getMainLooper()", service_kt)
        snapshot_match = re.search(
            r"fun getPlaybackSnapshot\(\): PlaybackSnapshot \{(.*?)\n    \}",
            service_kt,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(snapshot_match)
        assert snapshot_match is not None
        snapshot_body = snapshot_match.group(1)
        self.assertNotIn("player?.currentPosition", snapshot_body)
        self.assertNotIn("player?.isPlaying", snapshot_body)

        # Double-tap monotonic clock, 0ms burst window, notification 4201 cleanup, and isFile guard
        self.assertIn("import android.os.SystemClock", service_kt)
        self.assertIn("SystemClock.elapsedRealtime()", service_kt)
        self.assertIn("lastMediaTapMs > 0L && delta in 0L..DOUBLE_TAP_WINDOW_MS", service_kt)
        self.assertNotIn("delta in 1L..DOUBLE_TAP_WINDOW_MS", service_kt)
        self.assertIn("cancel(FALLBACK_NOTIFICATION_ID)", service_kt)
        self.assertIn("offlineOpus.isFile", service_kt)
        self.assertIn("candidate.isFile", service_kt)

        # NativeAudioBridgePlugin main-looper marshalling and deterministic cold-start queueing
        self.assertIn(".setApplicationLooper(Looper.getMainLooper())", plugin_kt)
        self.assertIn("pendingActions", plugin_kt)
        self.assertIn("flushPendingActions()", plugin_kt)
        self.assertNotIn("postDelayed({", plugin_kt)
        for method in ["loadAndPlay", "pause", "resume", "seekTo"]:
            method_match = re.search(
                rf"fun {method}\(call: PluginCall\) \{{(.*?)\n    \}}",
                plugin_kt,
                flags=re.DOTALL,
            )
            self.assertIsNotNone(method_match, f"Missing method body for {method}")
            assert method_match is not None
            self.assertIn("ensureServiceAndController", method_match.group(1))

    def test_capacitor_synced_assets_exist(self) -> None:
        assets_dir = APP_MAIN_DIR / "assets"
        self.assertTrue((assets_dir / "public" / "index.html").is_file(), "Synced web dist missing in Android assets")
        cap_json = json.loads((assets_dir / "capacitor.config.json").read_text(encoding="utf-8"))
        self.assertEqual(cap_json.get("appId"), "com.polyglot.intel")
        self.assertEqual(cap_json.get("appName"), "Polyglot Intel")


class TestM5WorkflowAndScripts(unittest.TestCase):
    def test_build_apk_workflow_structure_and_guards(self) -> None:
        self.assertTrue(WORKFLOW_PATH.is_file(), ".github/workflows/build-apk.yml missing")
        raw = WORKFLOW_PATH.read_text(encoding="utf-8")

        self.assertNotIn("windows-latest", raw.lower())
        self.assertNotIn("android-studio", raw.lower())
        self.assertIn("ubuntu-latest", raw)
        self.assertIn("node-version: '22'", raw)
        self.assertIn("java-version: '21'", raw)
        self.assertIn("temurin", raw.lower())
        self.assertIn("working-directory: apps/client", raw)
        self.assertIn("npm ci", raw)
        self.assertIn("npm run build", raw)
        self.assertIn("npx cap sync android", raw)
        self.assertIn("./gradlew assembleRelease", raw)
        self.assertIn("polyglot-intel-release.apk", raw)

        self.assertLess(raw.index("npx cap sync android"), raw.index("./gradlew assembleRelease"))

        for secret_name in [
            "secrets.ANDROID_KEYSTORE_BASE64",
            "secrets.KEYSTORE_PASSWORD",
            "secrets.KEY_ALIAS",
            "secrets.KEY_PASSWORD",
        ]:
            self.assertIn(secret_name, raw)

        for vite_var in [
            "VITE_SUPABASE_URL",
            "VITE_SUPABASE_ANON_KEY",
            "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT",
        ]:
            self.assertIn(vite_var, raw)

        if yaml is not None:
            parsed = yaml.safe_load(raw)
            self.assertIsInstance(parsed, dict)
            self.assertIn("jobs", parsed)
            self.assertIn("build-apk", parsed["jobs"])
            self.assertEqual(parsed["jobs"]["build-apk"]["runs-on"], "ubuntu-latest")
        else:
            self.assertRegex(raw, r"(?m)^name:\s+\S+")
            self.assertRegex(raw, r"(?m)^on:\s*$")
            self.assertRegex(raw, r"(?m)^jobs:\s*$")

    def test_keystore_scripts_and_zero_hardcoded_secrets(self) -> None:
        ps1_text = PS1_PATH.read_text(encoding="utf-8")
        sh_text = SH_PATH.read_text(encoding="utf-8")

        self.assertTrue(sh_text.startswith("#!/usr/bin/env bash") or sh_text.startswith("#!/bin/bash"))
        for label, content in [("init-keystore.ps1", ps1_text), ("init-keystore.sh", sh_text)]:
            for token in ["keytool", "-genkeypair", "-keyalg", "-keystore", "-alias"]:
                self.assertIn(token, content, f"{label} missing {token}")
            for match in re.finditer(r"-(?:storepass|keypass)(?::env)?\s+(\S+)", content):
                arg = match.group(1)
                if match.group(0).startswith("-storepass:env") or match.group(0).startswith("-keypass:env"):
                    self.assertIn(arg, {"KEYSTORE_PASSWORD", "KEY_PASSWORD"})
                else:
                    self.assertTrue(
                        arg.startswith("$") or arg.startswith('"$'),
                        f"{label} appears to pass literal password: {match.group(0)}",
                    )
            for match in re.finditer(r"(?m)^\s*(?:\$?KEYSTORE_PASSWORD|\$?KEY_PASSWORD|\$StorePass|\$KeyPass)\s*=\s*(.+?)\s*(?:#.*)?$", content):
                rhs = match.group(1).strip().strip("\"'")
                if rhs and not rhs.startswith(("$", "Read-Host", "(Read-Host", "[System.", "$(", "read ", "%")):
                    self.fail(f"{label} has hardcoded password assignment: {match.group(0)}")

    def test_verify_live_readiness_json_and_secret_non_leakage(self) -> None:
        sentinel_secret = "TEST_SECRET_DO_NOT_LEAK_XYZ123"
        sentinel_r2 = "TEST_R2_SECRET_SENTINEL_98765"
        with tempfile.TemporaryDirectory() as tmpdir:
            temp_env = Path(tmpdir) / ".env"
            temp_env.write_text(
                f"GEMINI_API_KEY={sentinel_secret}\nR2_SECRET_ACCESS_KEY={sentinel_r2}\nLLM_PROVIDER=gemini_api\n",
                encoding="utf-8",
            )
            env = os.environ.copy()
            env["GEMINI_API_KEY"] = sentinel_secret
            env["SUPABASE_SERVICE_ROLE_KEY"] = "SUPA_SENTINEL_SECRET_ABC"
            env["KEYSTORE_PASSWORD"] = "KEYSTORE_SENTINEL_PWD"

            proc = subprocess.run(
                [sys.executable, str(READINESS_PATH), "--json", "--env-file", str(temp_env)],
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertNotIn(sentinel_secret, proc.stdout)
            self.assertNotIn(sentinel_r2, proc.stdout)
            self.assertNotIn("SUPA_SENTINEL_SECRET_ABC", proc.stdout)
            self.assertNotIn("KEYSTORE_SENTINEL_PWD", proc.stdout)

            data = json.loads(proc.stdout)
            self.assertEqual(data["schema_version"], "1.0")
            self.assertIn("toolchain", data)
            self.assertIn("ai_credentials", data)
            self.assertIn("cloud_storage_db", data)
            self.assertIn("git_ci", data)
            self.assertIn("android_device", data)
            self.assertIn("manual_device_checklist", data)
            self.assertTrue(data["ai_credentials"]["gemini_api_key_in_env_or_dotenv"])
            self.assertIsInstance(data["ai_credentials"]["gemini_api_key_in_env_or_dotenv"], bool)

    def test_verify_live_readiness_env_inline_comments(self) -> None:
        spec = importlib.util.spec_from_file_location("verify_live_readiness", READINESS_PATH)
        self.assertIsNotNone(spec)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        with tempfile.TemporaryDirectory() as tmpdir:
            temp_env = Path(tmpdir) / ".env"
            temp_env.write_text(
                "\n".join(
                    [
                        "COMMENT_ONLY=   # inline comment only",
                        "HASH_ONLY=#comment",
                        "UNQUOTED_WITH_COMMENT=real_val # trailing comment",
                        'QUOTED_KEEP_HASH="val#keep"',
                        'QUOTED_WITH_TRAILING="val#keep" # after quote',
                        "SINGLE_QUOTED_HASH='single#keep' # after single quote",
                        'EMPTY_QUOTED=""',
                        "LLM_PROVIDER=gemini_api # inline comment",
                    ]
                ),
                encoding="utf-8",
            )
            exists, presence, safe_settings = mod.parse_env_presence(temp_env)
            self.assertTrue(exists)
            self.assertFalse(presence["COMMENT_ONLY"])
            self.assertFalse(presence["HASH_ONLY"])
            self.assertTrue(presence["UNQUOTED_WITH_COMMENT"])
            self.assertTrue(presence["QUOTED_KEEP_HASH"])
            self.assertTrue(presence["QUOTED_WITH_TRAILING"])
            self.assertTrue(presence["SINGLE_QUOTED_HASH"])
            self.assertFalse(presence["EMPTY_QUOTED"])
            self.assertEqual(safe_settings["LLM_PROVIDER"], "gemini_api")

    def test_personal_phase_guardrails_in_m5_files(self) -> None:
        forbidden = [
            "/auth/" + "login",
            "/auth/" + "signup",
            "stri" + "pe",
            "subscription" + "_billing",
            "public" + "_plaza",
        ]
        files_to_check = [
            CLIENT_DIR / "capacitor.config.ts",
            JAVA_PKG_DIR / "CommuteMediaService.kt",
            JAVA_PKG_DIR / "NativeAudioBridgePlugin.kt",
            JAVA_PKG_DIR / "MainActivity.java",
            WORKFLOW_PATH,
            PS1_PATH,
            SH_PATH,
            READINESS_PATH,
        ]
        for path in files_to_check:
            text = path.read_text(encoding="utf-8").lower()
            for token in forbidden:
                self.assertNotIn(token, text, f"Forbidden personal-phase token {token} found in {path}")


if __name__ == "__main__":
    unittest.main()
