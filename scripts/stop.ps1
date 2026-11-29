#Requires -Version 7.0
param([string]$ConfigPath = (Join-Path $PSScriptRoot '../runtime/config.json'))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runtime.ps1')
$context = Read-BridgeContext $ConfigPath
# Resolve both identities before stopping either process. An unrelated PID fails closed.
$bridgeProcess = Find-BridgeProcess $context
$tunnelProcess = Find-TunnelProcess $context
if ($bridgeProcess) { Stop-Process -Id $bridgeProcess.ProcessId -ErrorAction Stop }
if ($tunnelProcess) { Stop-Process -Id $tunnelProcess.ProcessId -ErrorAction Stop }
Write-Output 'Stopped matching bridge/tunnel processes only. DeepWrite and browsers were not closed.'
Write-Output 'Saved data and credentials remain. Restarting a Quick Tunnel may require a new Gemini URL.'
