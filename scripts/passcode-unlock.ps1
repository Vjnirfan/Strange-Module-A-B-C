# scripts/passcode-unlock.ps1
# Prompts for the passcode, validates it against the value stored in Windows
# Credential Manager, and writes a TTL'd unlock token under .claude/.
# Run this once per session/day before using Claude Code in this repo.

$ErrorActionPreference = 'Stop'

$Target  = 'ClaudeCode:StrangeMCP-TradingView'
$RepoDir = Split-Path -Parent $PSScriptRoot
$Token   = Join-Path $RepoDir '.claude\.session-unlock'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CredMgr {
    [DllImport("Advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool CredRead(string target, uint type, uint flag, out IntPtr cred);
    [DllImport("Advapi32.dll", SetLastError=true)]
    private static extern void CredFree(IntPtr cred);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct CREDENTIAL {
        public uint Flags; public uint Type;
        public string TargetName; public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint BlobSize; public IntPtr Blob;
        public uint Persist; public uint AttributeCount; public IntPtr Attributes;
        public string TargetAlias; public string UserName;
    }
    public static string Read(string target) {
        IntPtr p;
        if (!CredRead(target, 1u, 0u, out p)) return null;
        try {
            var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
            if (c.BlobSize == 0 || c.Blob == IntPtr.Zero) return string.Empty;
            return Marshal.PtrToStringUni(c.Blob, (int)c.BlobSize / 2);
        } finally { CredFree(p); }
    }
}
"@ -ErrorAction SilentlyContinue

$stored = [CredMgr]::Read($Target)
if ($null -eq $stored) {
    Write-Host "No stored passcode for '$Target'." -ForegroundColor Red
    Write-Host "Run scripts/passcode-setup.ps1 first." -ForegroundColor DarkGray
    exit 1
}

$attempt = Read-Host "Passcode" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($attempt)
try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    if ($plain -ne $stored) {
        Write-Host "Incorrect passcode." -ForegroundColor Red
        exit 1
    }
} finally {
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

$claudeDir = Join-Path $RepoDir '.claude'
if (-not (Test-Path $claudeDir)) { New-Item -ItemType Directory -Path $claudeDir | Out-Null }

$ttlHours = 8
$expires  = (Get-Date).AddHours($ttlHours).ToString('o')
@{ expires = $expires; created = (Get-Date).ToString('o') } |
    ConvertTo-Json |
    Out-File -FilePath $Token -Encoding utf8 -Force

Write-Host ""
Write-Host "Unlocked. Token valid until $expires (~${ttlHours}h)." -ForegroundColor Green
Write-Host "Token: $Token" -ForegroundColor DarkGray
