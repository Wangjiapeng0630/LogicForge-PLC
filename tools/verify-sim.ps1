# Recheck exported files only. No connection to TIA, PLCSIM or a controller.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Plan,
    [Parameter(Mandatory)][string]$Capture,
    [Parameter(Mandatory)][string]$Exports,
    [Parameter(Mandatory)][string]$Output
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $root 'tiaxmz-tgdwjp/scripts/agent.cjs'
if (!(Test-Path -LiteralPath $cli)) { $cli = Join-Path $root 'scripts/agent.cjs' }
$job = Get-Content -LiteralPath $Plan -Encoding utf8 -Raw | ConvertFrom-Json
if ($job.block -cnotmatch '^FC[0-9]+$') { throw 'Invalid FC number' }
$before = (Get-FileHash -LiteralPath $Plan -Algorithm SHA256).Hash
if ($job.profile -ceq 'LF_Chain/v1') {
    if ((Get-Item -LiteralPath $Plan).FullName -ne (Get-Item -LiteralPath (Join-Path $Exports 'plan.json')).FullName) { throw 'Use the plan in the export folder' }
    $network = & (Join-Path $PSScriptRoot 'chain-sim.ps1') -Folder $Exports
} else {
    $network = & (Join-Path $PSScriptRoot 'check-sim-network.ps1') -Plan $Plan -Original (Join-Path $Exports ($job.block + '.xml')) -Normal (Join-Path $Exports 'read-LF_Ref.xml') -Fault (Join-Path $Exports 'read-LF_Mut.xml')
}
if ($job.profile -ceq 'LF_Proof/v2') {
    $entry = & (Join-Path $PSScriptRoot 'check-sim-entry.ps1') -Plan $Plan -Exports $Exports
    $result = $network | ConvertFrom-Json
    $result.sha256 | Add-Member -NotePropertyName 'OB1' -NotePropertyValue $entry
    $network = $result | ConvertTo-Json
}
& node $cli verify-sim $Plan $Capture $Output
if ($LASTEXITCODE -ne 0) { throw 'Monitor check failed' }
$report = Get-Content -LiteralPath (Join-Path $Output 'report.json') -Encoding utf8 -Raw | ConvertFrom-Json
if ($report.state -ne 'matched' -or $report.planHash -ne $before -or (Get-FileHash -LiteralPath $Plan -Algorithm SHA256).Hash -ne $before) { throw 'Plan changed or invalid result' }
$network | Set-Content -LiteralPath (Join-Path $Output 'networks.json') -Encoding utf8 -NoNewline
Write-Output 'PASS: verified network exports and paired monitor records'
