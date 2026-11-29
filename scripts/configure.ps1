#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$DeepWriteExe,
    [Parameter(Mandatory)][string]$CloudflaredExe,
    [string]$RuntimeDirectory = (Join-Path $PSScriptRoot '../runtime'),
    [ValidateRange(1024,65535)][int]$Port = 18745,
    [string]$PluginDirectory,
    [string]$NativeEntry
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'These deployment scripts require Windows and PowerShell 7.' }
$nodeCommand = Get-Command node -ErrorAction Stop
$nodeVersion = & $nodeCommand.Source -p 'process.versions.node'
if ($LASTEXITCODE -ne 0 -or [int]($nodeVersion.Split('.')[0]) -lt 22) { throw 'Node.js 22 or newer is required.' }
$deepWritePath = (Get-Item -LiteralPath $DeepWriteExe -ErrorAction Stop).FullName
$cloudflaredPath = (Get-Item -LiteralPath $CloudflaredExe -ErrorAction Stop).FullName
if (-not (Test-Path -LiteralPath $deepWritePath -PathType Leaf) -or -not (Test-Path -LiteralPath $cloudflaredPath -PathType Leaf)) { throw 'Both executable paths must be files.' }
if ($PluginDirectory) {
    $PluginDirectory = (Resolve-Path -LiteralPath $PluginDirectory -ErrorAction Stop).Path
    foreach ($name in @('mcp.cjs','mcp-client.cjs')) {
        if (-not (Test-Path -LiteralPath (Join-Path $PluginDirectory $name) -PathType Leaf)) { throw "Missing optional plugin file: $name" }
    }
}
if ($NativeEntry) { $NativeEntry = [IO.Path]::GetFullPath($NativeEntry) }
$runtimePath = [IO.Path]::GetFullPath($RuntimeDirectory)
if ($runtimePath.TrimEnd('\','/') -eq [IO.Path]::GetPathRoot($runtimePath).TrimEnd('\','/')) { throw 'Do not use a drive root as the private runtime directory.' }
if (Test-Path -LiteralPath $runtimePath) {
    if (@(Get-ChildItem -LiteralPath $runtimePath -Force).Count) { throw 'Runtime directory is not empty. Reuse its config or select a new empty directory; nothing was overwritten.' }
} else { New-Item -ItemType Directory -Path $runtimePath -ErrorAction Stop | Out-Null }
if ((Get-Item -LiteralPath $runtimePath).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Use a real private directory, not a junction or symbolic link.' }
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
# Replace the DACL, including any pre-existing explicit Users/Everyone entries.
$privateAcl = [Security.AccessControl.DirectorySecurity]::new()
$privateAcl.SetAccessRuleProtection($true,$false)
$inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
foreach ($sid in @($userSid,$systemSid)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$inheritance,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
    $privateAcl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $runtimePath -AclObject $privateAcl -ErrorAction Stop
$checkedAcl = Get-Acl -LiteralPath $runtimePath
$rules = @($checkedAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
if (-not $checkedAcl.AreAccessRulesProtected -or $rules.Count -ne 2 -or
    @($rules | Where-Object { $_.IsInherited -or $_.AccessControlType -ne 'Allow' -or $_.IdentityReference.Value -notin @($userSid.Value,$systemSid.Value) -or $_.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl }).Count) {
    throw 'Private directory ACL validation failed; no configuration was written.'
}
New-Item -ItemType Directory -Path (Join-Path $runtimePath 'session-state'),(Join-Path $runtimePath 'backups') | Out-Null
function New-PrivateToken {
    [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_')
}
$config = [ordered]@{
    publicUrl = "http://127.0.0.1:$Port"; port = $Port
    deepwriteExe = $deepWritePath; cloudflaredExe = $cloudflaredPath
    clientId = ('gemini-bridge-' + [guid]::NewGuid().ToString('N'))
    clientSecret = New-PrivateToken; approvalKey = New-PrivateToken; staticAccessToken = New-PrivateToken
    sessionStateFile = (Join-Path $runtimePath 'session-state/sessions.private.json')
    transportTraceFile = (Join-Path $runtimePath 'transport-trace.jsonl')
}
if ($PluginDirectory) { $config.pluginDirectory = $PluginDirectory }
if ($NativeEntry) { $config.nativeEntry = $NativeEntry }
$configPath = Join-Path $runtimePath 'config.json'
$bytes = [Text.UTF8Encoding]::new($false).GetBytes(($config | ConvertTo-Json -Depth 8))
$stream = [IO.File]::Open($configPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
Write-Output "Configuration created: $configPath"
Write-Output 'New credentials were generated locally. Their values are not printed.'
