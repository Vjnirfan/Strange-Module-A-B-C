# scripts/passcode-trust-this-pc.ps1
# Marks the current Windows machine as trusted, so Claude Code in this repo
# skips the passcode prompt on this PC. Other PCs still need the passcode.
#
# Identity = SHA-256(salt + Windows MachineGuid). The raw GUID never touches
# disk in this repo; only the salted hash does.

$ErrorActionPreference = 'Stop'

$RepoDir    = Split-Path -Parent $PSScriptRoot
$TrustFile  = Join-Path $RepoDir '.claude\trusted-machines.json'
$Salt       = 'ClaudeCode:StrangeMCP-TradingView:v1'

function Get-MachineHash {
    $guid = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid).MachineGuid
    if ([string]::IsNullOrWhiteSpace($guid)) { throw "Could not read Windows MachineGuid." }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes("${Salt}:${guid}")
    $sha   = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLower()
    } finally { $sha.Dispose() }
}

$hash = Get-MachineHash
$label = Read-Host "Label for this PC (e.g. 'home desktop', or blank for hostname)"
if ([string]::IsNullOrWhiteSpace($label)) { $label = $env:COMPUTERNAME }

$claudeDir = Join-Path $RepoDir '.claude'
if (-not (Test-Path $claudeDir)) { New-Item -ItemType Directory -Path $claudeDir | Out-Null }

$trusted = @()
if (Test-Path $TrustFile) {
    $raw = Get-Content -Raw -Path $TrustFile
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $trusted = @(ConvertFrom-Json $raw)
    }
}

if ($trusted | Where-Object { $_.hash -eq $hash }) {
    Write-Host "This PC is already trusted (label: $(($trusted | Where-Object { $_.hash -eq $hash }).label))." -ForegroundColor Yellow
    exit 0
}

$trusted += [pscustomobject]@{
    hash    = $hash
    label   = $label
    addedAt = (Get-Date).ToString('o')
}

$trusted | ConvertTo-Json -Depth 3 | Out-File -FilePath $TrustFile -Encoding utf8 -Force

Write-Host ""
Write-Host "This PC is now trusted as '$label'." -ForegroundColor Green
Write-Host "Trust list: $TrustFile" -ForegroundColor DarkGray
Write-Host "Commit it so other clones of this repo know which machines are trusted." -ForegroundColor DarkGray
