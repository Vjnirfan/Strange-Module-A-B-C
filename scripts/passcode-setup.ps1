# scripts/passcode-setup.ps1
# One-time setup: stores a passcode in Windows Credential Manager under a
# project-specific target name. Run this once before using passcode-unlock.ps1.

$ErrorActionPreference = 'Stop'

$Target = 'ClaudeCode:StrangeMCP-TradingView'

Write-Host ""
Write-Host "Claude Code passcode setup" -ForegroundColor Cyan
Write-Host "Target: $Target" -ForegroundColor DarkGray
Write-Host ""

$pass1 = Read-Host "Enter new passcode" -AsSecureString
$pass2 = Read-Host "Confirm passcode"   -AsSecureString

$bstr1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pass1)
$bstr2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pass2)
try {
    $plain1 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr1)
    $plain2 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr2)

    if ([string]::IsNullOrEmpty($plain1)) {
        Write-Host "Passcode cannot be empty." -ForegroundColor Red
        exit 1
    }
    if ($plain1 -ne $plain2) {
        Write-Host "Passcodes do not match." -ForegroundColor Red
        exit 1
    }

    # cmdkey stores under Generic credentials, readable via Win32 CredRead.
    & cmdkey /generic:$Target /user:claude-code /pass:$plain1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "cmdkey failed with exit code $LASTEXITCODE" -ForegroundColor Red
        exit 1
    }
} finally {
    if ($bstr1 -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr1) }
    if ($bstr2 -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr2) }
}

Write-Host ""
Write-Host "Passcode stored in Windows Credential Manager." -ForegroundColor Green
Write-Host "Manage it via: Control Panel > Credential Manager > Windows Credentials > '$Target'" -ForegroundColor DarkGray
Write-Host "Next: run scripts/passcode-unlock.ps1 before opening Claude Code." -ForegroundColor DarkGray
