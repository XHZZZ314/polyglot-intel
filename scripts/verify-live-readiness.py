#!/usr/bin/env python3
"""Read-only external cloud, CI, toolchain, and device readiness probe for Polyglot Intel."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

ENV_LINE_RE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$")
NON_SECRET_DISPLAY_KEYS = frozenset({"LLM_PROVIDER", "OFFLINE_MODE", "R2_BUCKET", "VITE_USER_ID", "USER_ID"})


def _strip_env_value(raw_val: str) -> str:
    val = raw_val.strip()
    if not val:
        return ""
    if val[0] in ('"', "'"):
        quote = val[0]
        escaped = False
        for idx in range(1, len(val)):
            ch = val[idx]
            if quote == '"' and ch == "\\" and not escaped:
                escaped = True
                continue
            if ch == quote and not escaped:
                return val[1:idx].strip()
            escaped = False
        return val[1:].strip()
    if val.startswith("#"):
        return ""
    comment_match = re.search(r"\s+#", val)
    if comment_match:
        val = val[: comment_match.start()].strip()
    return val


def parse_env_presence(env_path: Path) -> tuple[bool, dict[str, bool], dict[str, str]]:
    """Parse .env file without storing or returning any secret values."""
    if not env_path.is_file():
        return False, {}, {}

    presence: dict[str, bool] = {}
    safe_settings: dict[str, str] = {}
    try:
        text = env_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False, {}, {}

    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = ENV_LINE_RE.match(raw_line)
        if not match:
            continue
        key = match.group(1).strip()
        raw_val = _strip_env_value(match.group(2))
        presence[key] = bool(raw_val)
        if key in NON_SECRET_DISPLAY_KEYS and raw_val:
            safe_settings[key] = raw_val

    return True, presence, safe_settings


def _is_key_set(key: str, env_file_presence: dict[str, bool]) -> bool:
    env_val = os.environ.get(key, "").strip()
    return bool(env_val) or bool(env_file_presence.get(key, False))


def _get_safe_setting(key: str, safe_env_settings: dict[str, str], default: str = "") -> str:
    if key not in NON_SECRET_DISPLAY_KEYS:
        return ""
    env_val = os.environ.get(key, "").strip()
    if env_val:
        return env_val
    return safe_env_settings.get(key, default)


def _run_cmd(args: list[str], cwd: Path | None = None, timeout: int = 8) -> tuple[int | None, str, str]:
    try:
        proc = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except (OSError, subprocess.SubprocessError):
        return None, "", ""


def _probe_python_module(python_exe: str, module_name: str) -> bool:
    rc, _, _ = _run_cmd([python_exe, "-c", f"import {module_name}"], timeout=6)
    return rc == 0


def _probe_gemini_cli() -> dict[str, Any]:
    cli_path = shutil.which("gemini-api")
    if not cli_path:
        return {
            "cli_present": False,
            "api_key_keyring_ready": False,
            "access_token_ready": False,
        }
    rc, stdout, _ = _run_cmd([cli_path, "whoami", "--output-format", "json"], timeout=10)
    if rc != 0 or not stdout:
        return {
            "cli_present": True,
            "api_key_keyring_ready": False,
            "access_token_ready": False,
        }
    try:
        payload = json.loads(stdout)
    except json.JSONDecodeError:
        return {
            "cli_present": True,
            "api_key_keyring_ready": False,
            "access_token_ready": False,
        }

    creds = payload.get("credentials") if isinstance(payload, dict) else {}
    if not isinstance(creds, dict):
        creds = {}

    api_key_info = creds.get("api-key") if isinstance(creds.get("api-key"), dict) else {}
    access_tok_info = creds.get("access-token") if isinstance(creds.get("access-token"), dict) else {}
    api_key_source = str(api_key_info.get("source", "unset"))
    access_tok_source = str(access_tok_info.get("source", "unset"))

    return {
        "cli_present": True,
        "api_key_keyring_ready": api_key_source not in ("", "unset", "none", "None"),
        "access_token_ready": access_tok_source not in ("", "unset", "none", "None"),
    }


def _probe_adb_devices(adb_path: str | None) -> list[str]:
    if not adb_path:
        return []
    rc, stdout, _ = _run_cmd([adb_path, "devices"], timeout=8)
    if rc != 0 or not stdout:
        return []
    devices: list[str] = []
    for line in stdout.splitlines()[1:]:
        line = line.strip()
        if not line or line.startswith("*"):
            continue
        parts = line.split()
        if len(parts) >= 2 and parts[1] == "device":
            devices.append("device_connected")
    return devices


def collect_readiness(repo_root: Path, env_file: Path) -> dict[str, Any]:
    env_exists, env_presence, safe_settings = parse_env_presence(env_file)

    worker_venv_py = repo_root / "services" / "worker" / ".venv" / "Scripts" / "python.exe"
    if not worker_venv_py.is_file():
        worker_venv_py = repo_root / "services" / "worker" / ".venv" / "bin" / "python"
    worker_venv_present = worker_venv_py.is_file()
    probe_py = str(worker_venv_py) if worker_venv_present else sys.executable

    node_path = shutil.which("node")
    npm_path = shutil.which("npm")
    ffmpeg_path = shutil.which("ffmpeg")
    node_rc, node_ver, _ = _run_cmd([node_path, "-v"]) if node_path else (None, "", "")
    node_major = 0
    if node_rc == 0 and node_ver.startswith("v"):
        try:
            node_major = int(node_ver[1:].split(".", 1)[0])
        except ValueError:
            node_major = 0

    ffmpeg_libopus = False
    if ffmpeg_path:
        rc, encoders_out, _ = _run_cmd([ffmpeg_path, "-hide_banner", "-encoders"])
        ffmpeg_libopus = rc == 0 and "libopus" in encoders_out

    toolchain = {
        "python_version": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "worker_venv_present": worker_venv_present,
        "node_present": bool(node_path),
        "node_gte_22": node_major >= 22,
        "npm_present": bool(npm_path),
        "ffmpeg_present": bool(ffmpeg_path),
        "ffmpeg_libopus_supported": ffmpeg_libopus,
        "apps_client_dist_present": (repo_root / "apps" / "client" / "dist" / "index.html").is_file(),
        "capacitor_config_present": (repo_root / "apps" / "client" / "capacitor.config.ts").is_file(),
        "android_project_present": (
            repo_root / "apps" / "client" / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
        ).is_file(),
        "android_workflow_present": (repo_root / ".github" / "workflows" / "build-apk.yml").is_file(),
    }

    gemini_cli = _probe_gemini_cli()
    llm_provider_setting = _get_safe_setting("LLM_PROVIDER", safe_settings, "antigravity")
    gemini_key_env_set = _is_key_set("GEMINI_API_KEY", env_presence) or _is_key_set("GOOGLE_API_KEY", env_presence)
    antigravity_pkg = _probe_python_module(probe_py, "google.antigravity")
    genai_pkg = _probe_python_module(probe_py, "google.genai")
    keyring_pkg = _probe_python_module(probe_py, "keyring")

    ai_credentials = {
        "env_file_present": env_exists,
        "llm_provider": llm_provider_setting,
        "google_antigravity_pkg": antigravity_pkg,
        "google_genai_pkg": genai_pkg,
        "python_keyring_pkg": keyring_pkg,
        "gemini_api_key_in_env_or_dotenv": gemini_key_env_set,
        "gemini_api_cli_present": gemini_cli["cli_present"],
        "gemini_api_cli_keyring_ready": gemini_cli["api_key_keyring_ready"],
        "gemini_api_cli_oauth_ready": gemini_cli["access_token_ready"],
        "worker_gemini_ready": genai_pkg and (gemini_key_env_set or (keyring_pkg and gemini_cli["api_key_keyring_ready"])),
        "worker_antigravity_ready": antigravity_pkg,
    }

    supabase_url_set = _is_key_set("SUPABASE_URL", env_presence)
    supabase_anon_set = _is_key_set("SUPABASE_ANON_KEY", env_presence)
    supabase_service_set = _is_key_set("SUPABASE_SERVICE_ROLE_KEY", env_presence)
    vite_supabase_url_set = _is_key_set("VITE_SUPABASE_URL", env_presence)
    vite_supabase_anon_set = _is_key_set("VITE_SUPABASE_ANON_KEY", env_presence)

    r2_endpoint_set = _is_key_set("R2_ENDPOINT", env_presence)
    r2_key_set = _is_key_set("R2_ACCESS_KEY_ID", env_presence)
    r2_secret_set = _is_key_set("R2_SECRET_ACCESS_KEY", env_presence)
    r2_bucket_set = _is_key_set("R2_BUCKET", env_presence)
    vite_r2_set = _is_key_set("VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT", env_presence)

    cloud_storage_db = {
        "supabase": {
            "SUPABASE_URL": supabase_url_set,
            "SUPABASE_ANON_KEY": supabase_anon_set,
            "SUPABASE_SERVICE_ROLE_KEY": supabase_service_set,
            "VITE_SUPABASE_URL": vite_supabase_url_set,
            "VITE_SUPABASE_ANON_KEY": vite_supabase_anon_set,
            "backend_ready": supabase_url_set and (supabase_service_set or supabase_anon_set),
            "client_build_ready": vite_supabase_url_set and vite_supabase_anon_set,
        },
        "cloudflare_r2": {
            "R2_ENDPOINT": r2_endpoint_set,
            "R2_ACCESS_KEY_ID": r2_key_set,
            "R2_SECRET_ACCESS_KEY": r2_secret_set,
            "R2_BUCKET": r2_bucket_set,
            "VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT": vite_r2_set,
            "backend_ready": r2_endpoint_set and r2_key_set and r2_secret_set and r2_bucket_set,
            "client_build_ready": vite_r2_set,
        },
    }

    git_path = shutil.which("git")
    gh_path = shutil.which("gh")
    git_initialized = False
    git_remote_configured = False
    if git_path:
        rc, _, _ = _run_cmd([git_path, "-C", str(repo_root), "rev-parse", "--is-inside-work-tree"])
        git_initialized = rc == 0
        if git_initialized:
            rc_rem, rem_out, _ = _run_cmd([git_path, "-C", str(repo_root), "remote"])
            git_remote_configured = rc_rem == 0 and bool(rem_out.strip())

    gh_auth_valid = False
    if gh_path:
        rc_gh, _, _ = _run_cmd([gh_path, "auth", "status"])
        gh_auth_valid = rc_gh == 0

    ci_signing_local_env = {
        "ANDROID_KEYSTORE_BASE64": _is_key_set("ANDROID_KEYSTORE_BASE64", env_presence),
        "KEYSTORE_PASSWORD": _is_key_set("KEYSTORE_PASSWORD", env_presence),
        "KEY_ALIAS": _is_key_set("KEY_ALIAS", env_presence),
        "KEY_PASSWORD": _is_key_set("KEY_PASSWORD", env_presence),
    }

    git_ci = {
        "gitignore_present": (repo_root / ".gitignore").is_file(),
        "git_repo_initialized": git_initialized,
        "git_remote_configured": git_remote_configured,
        "gh_cli_present": bool(gh_path),
        "gh_auth_valid": gh_auth_valid,
        "ci_signing_secrets_local_env": ci_signing_local_env,
        "ci_pipeline_ready_to_trigger": (
            toolchain["android_workflow_present"] and git_initialized and git_remote_configured and gh_auth_valid
        ),
    }

    java_path = shutil.which("java")
    keytool_path = shutil.which("keytool")
    adb_path = shutil.which("adb")
    android_home_set = bool(os.environ.get("ANDROID_HOME", "").strip() or os.environ.get("ANDROID_SDK_ROOT", "").strip())
    connected_devices = _probe_adb_devices(adb_path)

    android_device = {
        "java_present": bool(java_path),
        "keytool_present": bool(keytool_path),
        "android_sdk_env_set": android_home_set,
        "adb_present": bool(adb_path),
        "connected_device_count": len(connected_devices),
        "local_gradle_apk_build_ready": bool(java_path and android_home_set),
        "physical_device_adb_ready": bool(adb_path and len(connected_devices) > 0),
    }

    blocked_items: list[dict[str, str]] = []
    if not env_exists:
        blocked_items.append(
            {
                "item": ".env configuration",
                "reason": "Root .env file does not exist yet.",
                "action": "Copy .env.example to .env and populate SUPABASE_*, R2_*, GEMINI_API_KEY, and VITE_*.",
            }
        )
    if gemini_cli["api_key_keyring_ready"] and not gemini_key_env_set:
        blocked_items.append(
            {
                "item": "Worker GEMINI_API_KEY",
                "reason": "gemini-api CLI has api-key in OS keyring, but Python worker venv has no keyring module and GEMINI_API_KEY is unset in env/.env.",
                "action": "Set GEMINI_API_KEY in .env for services/worker.",
            }
        )
    if not cloud_storage_db["supabase"]["backend_ready"]:
        blocked_items.append(
            {
                "item": "Live Supabase PostgreSQL",
                "reason": "SUPABASE_URL or Supabase keys are unset in env/.env.",
                "action": "Populate SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_* in .env and GitHub Secrets.",
            }
        )
    if not cloud_storage_db["cloudflare_r2"]["backend_ready"]:
        blocked_items.append(
            {
                "item": "Live Cloudflare R2",
                "reason": "R2_ENDPOINT / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY are unset in env/.env.",
                "action": "Populate R2_* and VITE_R2_PUBLIC_OR_SIGNED_ENDPOINT in .env and GitHub Secrets.",
            }
        )
    if not git_ci["ci_pipeline_ready_to_trigger"]:
        blocked_items.append(
            {
                "item": "GitHub Actions Cloud APK Pipeline",
                "reason": "Repository is not initialized with a GitHub remote and valid gh auth token.",
                "action": "Create .gitignore, run git init + git remote add origin <repo>, authenticate gh auth login, and upload ANDROID_KEYSTORE_BASE64/KEYSTORE_PASSWORD/KEY_ALIAS/KEY_PASSWORD secrets.",
            }
        )
    if not android_device["keytool_present"]:
        blocked_items.append(
            {
                "item": "Local Keystore Generation (keytool)",
                "reason": "JDK keytool is not installed on this machine.",
                "action": "Install Temurin JDK 21 (`winget install EclipseAdoptium.Temurin.21.JDK`) then run scripts/init-keystore.ps1.",
            }
        )
    if not android_device["physical_device_adb_ready"]:
        blocked_items.append(
            {
                "item": "Physical Android Device Redline Verification",
                "reason": "No ADB-connected Android device detected.",
                "action": "Install polyglot-intel-release.apk on an Android phone and run the Flight-Mode 15-min lockscreen + double-tap flag checklist.",
            }
        )

    offline_ready = (
        toolchain["worker_venv_present"]
        and toolchain["node_gte_22"]
        and toolchain["apps_client_dist_present"]
        and toolchain["capacitor_config_present"]
        and toolchain["android_project_present"]
        and toolchain["android_workflow_present"]
    )
    live_cloud_ready = (
        cloud_storage_db["supabase"]["backend_ready"]
        and cloud_storage_db["cloudflare_r2"]["backend_ready"]
        and ai_credentials["worker_gemini_ready"]
        and git_ci["ci_pipeline_ready_to_trigger"]
    )

    manual_device_checklist = [
        "1. Install signed polyglot-intel-release.apk on Android phone and pull 2 English L2 bundles over Wi-Fi.",
        "2. Enable Airplane Mode, start audio playback, lock screen, and verify continuous Media3 playback for 15 minutes without OS kill.",
        "3. Double-tap wired/Bluetooth headset button (<=500ms) or lockscreen flag action twice; confirm 40ms haptic pulse and uninterrupted playback.",
        "4. Disable Airplane Mode, open Desktop 3-Column Workbench, and confirm Deep-Dive Inbox receives prewarmed Blue/Gold dual-track cards within 5s.",
    ]

    return {
        "schema_version": "1.0",
        "offline_local_ready": offline_ready,
        "live_cloud_ci_ready": live_cloud_ready,
        "toolchain": toolchain,
        "ai_credentials": ai_credentials,
        "cloud_storage_db": cloud_storage_db,
        "git_ci": git_ci,
        "android_device": android_device,
        "blocked_items": blocked_items,
        "manual_device_checklist": manual_device_checklist,
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append("# Polyglot Intel Live Readiness Report")
    lines.append("")
    lines.append(f"- **Offline Local Toolchain & Artifacts Ready**: `{report['offline_local_ready']}`")
    lines.append(f"- **Live Cloud / CI / Device Ready**: `{report['live_cloud_ci_ready']}`")
    lines.append("")

    lines.append("## 1. Local Toolchain & Build Artifacts")
    for k, v in report["toolchain"].items():
        lines.append(f"- `{k}`: `{v}`")
    lines.append("")

    lines.append("## 2. AI / LLM Credentials (Boolean Only)")
    for k, v in report["ai_credentials"].items():
        lines.append(f"- `{k}`: `{v}`")
    lines.append("")

    lines.append("## 3. Supabase & Cloudflare R2")
    lines.append(f"- Supabase backend ready: `{report['cloud_storage_db']['supabase']['backend_ready']}` | client build ready: `{report['cloud_storage_db']['supabase']['client_build_ready']}`")
    lines.append(f"- Cloudflare R2 backend ready: `{report['cloud_storage_db']['cloudflare_r2']['backend_ready']}` | client build ready: `{report['cloud_storage_db']['cloudflare_r2']['client_build_ready']}`")
    lines.append("")

    lines.append("## 4. Git / GitHub Actions / Android Device")
    for k, v in report["git_ci"].items():
        lines.append(f"- `{k}`: `{v}`")
    for k, v in report["android_device"].items():
        lines.append(f"- `{k}`: `{v}`")
    lines.append("")

    lines.append("## 5. Blocked External Items & Remediation")
    if not report["blocked_items"]:
        lines.append("- None — all external systems report ready.")
    else:
        for item in report["blocked_items"]:
            lines.append(f"- **{item['item']}**: {item['reason']} -> `{item['action']}`")
    lines.append("")

    lines.append("## 6. Physical Device Flight-Mode Redline Checklist")
    for step in report["manual_device_checklist"]:
        lines.append(f"- {step}")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify local, cloud, CI, and device readiness without printing secrets.")
    parser.add_argument("--json", action="store_true", help="Emit machine-readable JSON output.")
    parser.add_argument("--markdown", action="store_true", help="Emit Markdown summary output.")
    parser.add_argument("--out", type=Path, default=None, help="Optional output file path.")
    parser.add_argument("--env-file", type=Path, default=None, help="Path to .env file (default: <repo_root>/.env).")
    parser.add_argument("--strict", action="store_true", help="Exit 1 if live_cloud_ci_ready is False.")
    args = parser.parse_args(argv)

    repo_root = Path(__file__).resolve().parent.parent
    env_file = args.env_file if args.env_file is not None else (repo_root / ".env")
    report = collect_readiness(repo_root, env_file)

    if args.json:
        output = json.dumps(report, indent=2, ensure_ascii=False)
    else:
        output = render_markdown(report)

    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(output, encoding="utf-8")

    print(output)
    if args.strict and not report["live_cloud_ci_ready"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
