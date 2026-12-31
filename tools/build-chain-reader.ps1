# Build only. Do not open TIA, PLCSIM, a project or a connection.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
$file = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if ([IO.Path]::GetExtension($file) -ine '.exe' -or (Test-Path -LiteralPath $file)) { throw 'Choose a new .exe path' }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /target:exe /platform:x64 "/out:$file" /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:Accessibility.dll (Join-Path $PSScriptRoot 'read-chain-table.cs')
if ($LASTEXITCODE -ne 0) { throw 'Reader compilation failed' }
