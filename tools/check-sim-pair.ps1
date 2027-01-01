# Read-only desktop adapter. Operates on the original export and three reopened test blocks.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$file = Join-Path $Folder 'plan.json'
$plan = Get-Content -LiteralPath $file -Raw -Encoding utf8 | ConvertFrom-Json
if ($plan.profile -cne 'LF_Proof/v2' -or $plan.block -cnotmatch '^FC[0-9]+$') { throw 'Invalid paired trial' }
$result = & "$PSScriptRoot/check-sim-network.ps1" -Plan $file -Original (Join-Path $Folder ($plan.block+'.xml')) -Normal (Join-Path $Folder 'read-LF_Ref.xml') -Fault (Join-Path $Folder 'read-LF_Mut.xml') | ConvertFrom-Json
if ($result.state -ne 'matched' -or $result.block -cne $plan.block -or $result.network -ne $plan.network) { throw 'Unexpected V18 network' }
$entry = & "$PSScriptRoot/check-sim-entry.ps1" -Plan $file -Exports $Folder
$result.sha256 | Add-Member -NotePropertyName 'OB1' -NotePropertyValue $entry
[ordered]@{ state='matched'; profile=$plan.profile; runId=$plan.runId; files=$result.sha256 } | ConvertTo-Json -Depth 4
