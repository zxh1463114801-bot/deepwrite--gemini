#Requires -Version 7.0
param([string]$ConfigPath = (Join-Path $PSScriptRoot '../runtime/config.json'), [switch]$LocalOnly)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runtime.ps1')
$context = Read-BridgeContext $ConfigPath
$bridgeProcess = Find-BridgeProcess $context
if (-not $LocalOnly) {
    $tunnelProcess = Find-TunnelProcess $context
    if (-not $tunnelProcess) {
        $tunnelProcess = Start-Process -FilePath $context.Config.cloudflaredExe -ArgumentList @('tunnel','--url',"http://127.0.0.1:$($context.Config.port)",'--no-autoupdate','--protocol','http2') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $context.Runtime 'tunnel.stdout.log') -RedirectStandardError (Join-Path $context.Runtime 'tunnel.stderr.log')
        [IO.File]::WriteAllText((Join-Path $context.Runtime 'tunnel.pid'),[string]$tunnelProcess.Id)
    }
    $publicOrigin = $null
    for ($attempt=0; $attempt -lt 80; $attempt++) {
        $logText = ''
        foreach ($name in @('tunnel.stdout.log','tunnel.stderr.log')) {
            $logPath = Join-Path $context.Runtime $name
            if (Test-Path -LiteralPath $logPath) { $logText += [IO.File]::ReadAllText($logPath) }
        }
        $matchesFound = [regex]::Matches($logText,'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($matchesFound.Count) { $publicOrigin = $matchesFound[$matchesFound.Count-1].Value; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $publicOrigin) { throw 'No public hostname found. Inspect the private tunnel.stderr.log; do not share a full connector URL.' }
    if ($context.Config.publicUrl -ne $publicOrigin) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
        Copy-Item -LiteralPath $context.ConfigPath -Destination (Join-Path $context.Runtime "backups/config-$stamp.private.json")
        # A new issuer cannot reuse sessions from the previous tunnel hostname.
        if ($bridgeProcess) { Stop-Process -Id $bridgeProcess.ProcessId -ErrorAction Stop; $bridgeProcess = $null }
        if (Test-Path -LiteralPath $context.Config.sessionStateFile) {
            Move-Item -LiteralPath $context.Config.sessionStateFile -Destination (Join-Path $context.Runtime "backups/sessions-$stamp.private.json")
        }
        $context.Config.publicUrl = $publicOrigin
        $temporaryConfig = $context.ConfigPath + '.tmp'
        [IO.File]::WriteAllText($temporaryConfig,($context.Config | ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
        [IO.File]::Move($temporaryConfig,$context.ConfigPath,$true)
    }
}
if (-not $bridgeProcess) {
    $arguments = '"{0}" "{1}"' -f $context.Server,$context.ConfigPath
    $started = Start-Process -FilePath $context.Node -ArgumentList $arguments -WorkingDirectory $context.Runtime -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $context.Runtime 'server.stdout.log') -RedirectStandardError (Join-Path $context.Runtime 'server.stderr.log')
    [IO.File]::WriteAllText((Join-Path $context.Runtime 'server.pid'),[string]$started.Id)
    for ($attempt=0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 200
        if ($started.HasExited) { throw 'Bridge exited; inspect private server.stderr.log.' }
        $bridgeProcess = Find-BridgeProcess $context
        if ($bridgeProcess) { break }
    }
    if (-not $bridgeProcess) { throw 'Bridge did not open its loopback port.' }
}
if (-not $LocalOnly) {
    $privateUrlPath = Join-Path $context.Runtime 'connection-url.private.txt'
    [IO.File]::WriteAllText($privateUrlPath,($context.Config.publicUrl + '/mcp/' + $context.Config.staticAccessToken),[Text.UTF8Encoding]::new($false))
    Write-Output "Public tunnel ready. Private connector URL file: $privateUrlPath"
    Write-Output 'After a tunnel hostname change, update the URL saved in Gemini.'
}
Write-Output "Bridge listening on 127.0.0.1:$($context.Config.port). This does not yet prove Gemini read/write success."
