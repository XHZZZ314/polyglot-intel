[CmdletBinding()]
param(
    [string]$KeystorePath = "",
    [string]$Alias = "",
    [int]$ValidityDays = 10000,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($KeystorePath)) {
    $KeystorePath = Join-Path $RepoRoot ".local_data\keystore\polyglot-intel-release.jks"
}
if ([string]::IsNullOrWhiteSpace($Alias)) {
    $Alias = if (-not [string]::IsNullOrWhiteSpace($env:KEY_ALIAS)) { $env:KEY_ALIAS } else { "polyglot-intel" }
}

function Resolve-Keytool {
    $cmd = Get-Command keytool -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    if (-not [string]::IsNullOrWhiteSpace($env:JAVA_HOME)) {
        $candidate = Join-Path $env:JAVA_HOME "bin\keytool.exe"
        if (Test-Path $candidate) {
            return $candidate
        }
    }
    return $null
}

$KeytoolExe = Resolve-Keytool
if (-not $KeytoolExe) {
    Write-Error @"
[ERROR] 'keytool' was not found on PATH or under JAVA_HOME.
Install Temurin JDK 21 before generating your Android release keystore:
  winget install EclipseAdoptium.Temurin.21.JDK
Then restart your terminal (or set JAVA_HOME) and re-run scripts\init-keystore.ps1.
"@
    exit 1
}

if ((Test-Path $KeystorePath) -and (-not $Force)) {
    Write-Error "[ERROR] Keystore already exists at '$KeystorePath'. Pass -Force to overwrite."
    exit 1
}

$ParentDir = Split-Path -Parent $KeystorePath
if (-not [string]::IsNullOrWhiteSpace($ParentDir) -and (-not (Test-Path $ParentDir))) {
    New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null
}

if ((Test-Path $KeystorePath) -and $Force) {
    Remove-Item -Path $KeystorePath -Force
}

$StorePass = $env:KEYSTORE_PASSWORD
if ([string]::IsNullOrWhiteSpace($StorePass)) {
    $secStore = Read-Host -Prompt "Enter new KEYSTORE_PASSWORD (min 6 chars)" -AsSecureString
    $StorePass = [System.Net.NetworkCredential]::new("", $secStore).Password
}
if ([string]::IsNullOrWhiteSpace($StorePass) -or $StorePass.Length -lt 6) {
    Write-Error "[ERROR] KEYSTORE_PASSWORD must be at least 6 characters."
    exit 1
}

$KeyPass = $env:KEY_PASSWORD
if ([string]::IsNullOrWhiteSpace($KeyPass)) {
    $secKey = Read-Host -Prompt "Enter KEY_PASSWORD (min 6 chars, or press Enter to reuse KEYSTORE_PASSWORD)" -AsSecureString
    $KeyPass = [System.Net.NetworkCredential]::new("", $secKey).Password
    if ([string]::IsNullOrWhiteSpace($KeyPass)) {
        $KeyPass = $StorePass
    }
}
if ($KeyPass.Length -lt 6) {
    Write-Error "[ERROR] KEY_PASSWORD must be at least 6 characters."
    exit 1
}

$hadStoreEnv = Test-Path Env:KEYSTORE_PASSWORD
$prevStoreEnv = $env:KEYSTORE_PASSWORD
$hadKeyEnv = Test-Path Env:KEY_PASSWORD
$prevKeyEnv = $env:KEY_PASSWORD

$env:KEYSTORE_PASSWORD = $StorePass
$env:KEY_PASSWORD = $KeyPass

try {
    & $KeytoolExe `
        -genkeypair `
        -v `
        -keystore $KeystorePath `
        -alias $Alias `
        -keyalg RSA `
        -keysize 2048 `
        -validity $ValidityDays `
        -storetype PKCS12 `
        -dname "CN=Polyglot Intel, OU=Personal, O=Polyglot, L=Local, ST=Local, C=US" `
        -storepass:env KEYSTORE_PASSWORD `
        -keypass:env KEY_PASSWORD

    if ($LASTEXITCODE -ne 0) {
        throw "keytool failed with exit code $LASTEXITCODE"
    }

    $Base64Path = "$KeystorePath.base64.txt"
    $Bytes = [System.IO.File]::ReadAllBytes($KeystorePath)
    $Base64Text = [System.Convert]::ToBase64String($Bytes)
    [System.IO.File]::WriteAllText($Base64Path, $Base64Text, [System.Text.Encoding]::ASCII)

    Write-Host ""
    Write-Host "Keystore generated successfully:"
    Write-Host "  JKS file    : $KeystorePath"
    Write-Host "  Base64 file : $Base64Path"
    Write-Host ""
    Write-Host "Configure these GitHub Actions Repository Secrets:"
    Write-Host "  ANDROID_KEYSTORE_BASE64 = <contents of $Base64Path>"
    Write-Host "  KEYSTORE_PASSWORD       = <your keystore password>"
    Write-Host "  KEY_ALIAS               = $Alias"
    Write-Host "  KEY_PASSWORD            = <your key password>"
    Write-Host ""
    Write-Warning "NEVER commit .jks, .keystore, or .base64.txt files to git!"
}
finally {
    if ($hadStoreEnv) { $env:KEYSTORE_PASSWORD = $prevStoreEnv } else { Remove-Item Env:KEYSTORE_PASSWORD -ErrorAction SilentlyContinue }
    if ($hadKeyEnv) { $env:KEY_PASSWORD = $prevKeyEnv } else { Remove-Item Env:KEY_PASSWORD -ErrorAction SilentlyContinue }
    $StorePass = $null
    $KeyPass = $null
}
