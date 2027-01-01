# Compare only the restricted StructuredText produced by the LF_Proof/v2 and LF_Chain/v1 generators.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Plan,
    [Parameter(Mandatory)][string]$Exports
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$job = Get-Content -LiteralPath $Plan -Encoding utf8 -Raw | ConvertFrom-Json
if ($job.profile -cnotin 'LF_Proof/v2','LF_Chain/v1' -or $job.plc -cnotmatch '^[A-Za-z][A-Za-z0-9_]{0,47}$') { throw 'Unsupported plan' }
$entry = Join-Path $Exports ('read-' + $job.plc + ' Main.xml')
$source = Join-Path (Split-Path -Parent (Get-Item -LiteralPath $Plan).FullName) 'bench.scl'
if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $job.sourceHash) { throw 'SCL digest changed' }
$expected = (Get-Content -LiteralPath $source -Raw -Encoding utf8) -split '(?m)^BEGIN\r?\n|^END_ORGANIZATION_BLOCK'
if ($expected.Count -ne 3) { throw 'Unexpected OB structure' }
$settings = [Xml.XmlReaderSettings]::new()
$settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
$settings.XmlResolver = $null
$settings.MaxCharactersInDocument = 8388608
$stream = [IO.File]::OpenRead((Get-Item -LiteralPath $entry).FullName)
$reader = [Xml.XmlReader]::Create($stream,$settings)
try {
    $doc = [Xml.XmlDocument]::new()
    $doc.XmlResolver = $null
    $doc.Load($reader)
    $stream.Position = 0
    $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
} finally {
    $reader.Dispose()
    $stream.Dispose()
}
$ob = $doc.Document.'SW.Blocks.OB'
if ($doc.Document.Engineering.version -cne 'V18' -or
    @($doc.SelectNodes('/Document/*[starts-with(name(), "SW.")]')).Count -ne 1 -or
    $ob.AttributeList.Number -ne 1 -or $ob.AttributeList.Name -cne ($job.plc + ' Main') -or
    $ob.AttributeList.ProgrammingLanguage -cne 'SCL' -or @($ob.ObjectList.'SW.Blocks.CompileUnit').Count -ne 1) { throw 'Invalid OB1' }
$parts = foreach ($node in $ob.ObjectList.'SW.Blocks.CompileUnit'.AttributeList.NetworkSource.StructuredText.ChildNodes) {
    switch -CaseSensitive ($node.LocalName) {
        'Token' { $node.GetAttribute('Text') }
        'Blank' {}
        'NewLine' {}
        'Access' {
            switch -CaseSensitive ($node.Scope) {
                'GlobalVariable' { '"' + $node.Symbol.Component.Name + '"' }
                'LiteralConstant' { $node.Constant.ConstantValue.InnerText }
                'Call' {
                    $call = $node.CallInfo
                    if ($call.BlockType -cne 'FC' -or $call.ChildNodes.Count -ne 3 -or
                        $call.Instance.Scope -cne 'GlobalVariable' -or ($call.Token.Text -join '') -cne '()') { throw 'Unexpected call' }
                    '"' + $call.Instance.Component.Name + '"()'
                }
                default { throw 'Unknown SCL access' }
            }
        }
        default { throw 'Unknown SCL token' }
    }
}
if (($parts -join '') -cne ($expected[1] -replace '\s','')) { throw 'OB1 readback differs from the planned stimulus' }
$hash
