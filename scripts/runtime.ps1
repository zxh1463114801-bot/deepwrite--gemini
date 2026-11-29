# Shared by start.ps1 and stop.ps1. Loading this file performs no process changes.
function Read-BridgeContext([string]$ConfigPath) {
    $resolvedConfig = (Get-Item -LiteralPath $ConfigPath -ErrorAction Stop).FullName
    $configuration = Get-Content -LiteralPath $resolvedConfig -Raw | ConvertFrom-Json
    if ($configuration.port -lt 1024 -or $configuration.port -gt 65535 -or -not $configuration.staticAccessToken) { throw 'Invalid runtime configuration.' }
    $runtimePath = Split-Path -Parent $resolvedConfig
    $expectedState = [IO.Path]::GetFullPath((Join-Path $runtimePath 'session-state/sessions.private.json'))
    if ([IO.Path]::GetFullPath($configuration.sessionStateFile) -ne $expectedState) { throw 'Session state must be inside this private runtime directory.' }
    [pscustomobject]@{
        Config = $configuration; ConfigPath = $resolvedConfig; Runtime = $runtimePath
        Server = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../bridge/server.cjs'))
        Node = (Get-Command node -ErrorAction Stop).Source
    }
}
function Find-BridgeProcess($Context) {
    $listeners = @(Get-NetTCPConnection -LocalPort $Context.Config.port -State Listen -ErrorAction SilentlyContinue)
    if (-not $listeners.Count) { return $null }
    if (@($listeners | Where-Object LocalAddress -ne '127.0.0.1').Count -or @($listeners.OwningProcess | Select-Object -Unique).Count -ne 1) { throw 'Port belongs to another service; no process was stopped.' }
    $candidate = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0].OwningProcess)"
    if ($candidate.ExecutablePath -ne $Context.Node -or
        $candidate.CommandLine.IndexOf($Context.Server,[StringComparison]::OrdinalIgnoreCase) -lt 0 -or
        $candidate.CommandLine.IndexOf($Context.ConfigPath,[StringComparison]::OrdinalIgnoreCase) -lt 0) { throw 'Port belongs to another service; no process was stopped.' }
    $candidate
}
function Find-TunnelProcess($Context) {
    $pidFile = Join-Path $Context.Runtime 'tunnel.pid'
    if (-not (Test-Path -LiteralPath $pidFile)) { return $null }
    $savedPid = [IO.File]::ReadAllText($pidFile).Trim()
    if ($savedPid -notmatch '^\d+$') { throw 'Invalid tunnel PID file; no process was stopped.' }
    $candidate = Get-CimInstance Win32_Process -Filter "ProcessId=$savedPid"
    if (-not $candidate) { return $null }
    $expectedUrl = [regex]::Escape("http://127.0.0.1:$($Context.Config.port)")
    if ($candidate.ExecutablePath -ne $Context.Config.cloudflaredExe -or $candidate.CommandLine -notmatch "$expectedUrl(?:\s|`"|$)") { throw 'Saved tunnel PID belongs to another process; no process was stopped.' }
    $candidate
}
