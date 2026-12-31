# Offline preflight. Only process exports from a reopened disposable project.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$plan = Join-Path $Folder 'plan.json'
$job = Get-Content -LiteralPath $plan -Raw -Encoding utf8 | ConvertFrom-Json
if ($job.profile -cnotin 'LF_Proof/v2','LF_Chain/v1' -or $job.block -cnotmatch '^FC[0-9]+$' -or
    $job.designHash -cnotmatch '^[a-f0-9]{64}$' -or
    (Get-FileHash -LiteralPath (Join-Path $Folder 'design.json')).Hash -ne $job.designHash) {
    throw 'Invalid autonomous design'
}
if (Test-Path -LiteralPath (Join-Path $Folder 'events.jsonl')) { throw 'Trial already started' }
if ($job.profile -ceq 'LF_Chain/v1') {
    $net = & (Join-Path $PSScriptRoot 'chain-sim.ps1') -Folder $Folder
    $net | Set-Content -LiteralPath (Join-Path $Folder 'networks.json') -Encoding utf8
    Write-Output 'PASS: offline V18 chain readback checks only'
    return
}
$net = & (Join-Path $PSScriptRoot 'check-sim-network.ps1') -Plan $plan -Original (Join-Path $Folder ($job.block+'.xml')) -Normal (Join-Path $Folder 'read-LF_Ref.xml') -Fault (Join-Path $Folder 'read-LF_Mut.xml')
$hash = & (Join-Path $PSScriptRoot 'check-sim-entry.ps1') -Plan $plan -Exports $Folder
$net | Set-Content -LiteralPath (Join-Path $Folder 'networks.json') -Encoding utf8
$hash | Set-Content -LiteralPath (Join-Path $Folder 'OB1.sha256') -Encoding utf8
Write-Output 'PASS: offline V18 readback checks only'
