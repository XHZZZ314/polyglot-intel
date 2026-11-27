#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

KEYSTORE_PATH="${REPO_ROOT}/.local_data/keystore/polyglot-intel-release.jks"
ALIAS="${KEY_ALIAS:-polyglot-intel}"
VALIDITY_DAYS=10000
FORCE=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keystore)
      KEYSTORE_PATH="$2"
      shift 2
      ;;
    --alias)
      ALIAS="$2"
      shift 2
      ;;
    --validity)
      VALIDITY_DAYS="$2"
      shift 2
      ;;
    --force)
      FORCE=true
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--keystore PATH] [--alias ALIAS] [--validity DAYS] [--force]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if ! command -v keytool >/dev/null 2>&1; then
  echo "[ERROR] 'keytool' was not found on PATH." >&2
  echo "Install Temurin JDK 21 (e.g. 'sudo apt-get install -y openjdk-21-jdk' or 'brew install --cask temurin@21') and retry." >&2
  exit 1
fi

if [[ -f "${KEYSTORE_PATH}" && "${FORCE}" != "true" ]]; then
  echo "[ERROR] Keystore already exists at '${KEYSTORE_PATH}'. Pass --force to overwrite." >&2
  exit 1
fi

mkdir -p "$(dirname "${KEYSTORE_PATH}")"
if [[ -f "${KEYSTORE_PATH}" && "${FORCE}" == "true" ]]; then
  rm -f "${KEYSTORE_PATH}"
fi

if [[ -z "${KEYSTORE_PASSWORD:-}" ]]; then
  read -r -s -p "Enter new KEYSTORE_PASSWORD (min 6 chars): " KEYSTORE_PASSWORD
  echo ""
fi

if [[ ${#KEYSTORE_PASSWORD} -lt 6 ]]; then
  echo "[ERROR] KEYSTORE_PASSWORD must be at least 6 characters." >&2
  exit 1
fi

if [[ -z "${KEY_PASSWORD:-}" ]]; then
  read -r -s -p "Enter KEY_PASSWORD (min 6 chars, or press Enter to reuse KEYSTORE_PASSWORD): " KEY_PASSWORD
  echo ""
  if [[ -z "${KEY_PASSWORD}" ]]; then
    KEY_PASSWORD="${KEYSTORE_PASSWORD}"
  fi
fi

if [[ ${#KEY_PASSWORD} -lt 6 ]]; then
  echo "[ERROR] KEY_PASSWORD must be at least 6 characters." >&2
  exit 1
fi

export KEYSTORE_PASSWORD
export KEY_PASSWORD

keytool \
  -genkeypair \
  -v \
  -keystore "${KEYSTORE_PATH}" \
  -alias "${ALIAS}" \
  -keyalg RSA \
  -keysize 2048 \
  -validity "${VALIDITY_DAYS}" \
  -storetype PKCS12 \
  -dname "CN=Polyglot Intel, OU=Personal, O=Polyglot, L=Local, ST=Local, C=US" \
  -storepass:env KEYSTORE_PASSWORD \
  -keypass:env KEY_PASSWORD

BASE64_PATH="${KEYSTORE_PATH}.base64.txt"
if base64 --help 2>&1 | grep -q -- "-w"; then
  base64 -w 0 "${KEYSTORE_PATH}" > "${BASE64_PATH}"
else
  base64 "${KEYSTORE_PATH}" | tr -d '\r\n' > "${BASE64_PATH}"
fi

unset KEYSTORE_PASSWORD KEY_PASSWORD

echo ""
echo "Keystore generated successfully:"
echo "  JKS file    : ${KEYSTORE_PATH}"
echo "  Base64 file : ${BASE64_PATH}"
echo ""
echo "Configure these GitHub Actions Repository Secrets:"
echo "  ANDROID_KEYSTORE_BASE64 = <contents of ${BASE64_PATH}>"
echo "  KEYSTORE_PASSWORD       = <your keystore password>"
echo "  KEY_ALIAS               = ${ALIAS}"
echo "  KEY_PASSWORD            = <your key password>"
echo ""
echo "WARNING: NEVER commit .jks, .keystore, or .base64.txt files to git!"
