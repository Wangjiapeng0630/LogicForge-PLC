# Offline only. Compare Siemens V18 FC XML exports with LF_Proof/v1 readbacks.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Plan,
    [Parameter(Mandatory)][string]$Original,
    [Parameter(Mandatory)][string]$Normal,
    [Parameter(Mandatory)][string]$Fault
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Read-LadderExport([string]$File) {
    $settings = [System.Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 8388608
    $bytes = [IO.File]::ReadAllBytes((Get-Item -LiteralPath $File).FullName)
    $stream = [IO.MemoryStream]::new($bytes)
    $reader = [Xml.XmlReader]::Create($stream, $settings)
    try {
        $xml = [Xml.XmlDocument]::new()
        $xml.XmlResolver = $null
        $xml.Load($reader)
        $fc = @($xml.SelectNodes('/Document/SW.Blocks.FC'))
        if ($fc.Count -ne 1 -or $fc[0].AttributeList.ProgrammingLanguage -cne 'LAD') { throw "Expected one LAD FC" }
        $stream.Position = 0
        return @{
            Number = $fc[0].AttributeList.Number
            Name = $fc[0].AttributeList.Name
            Units = @($fc[0].SelectNodes('ObjectList/SW.Blocks.CompileUnit'))
            Hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
        }
    } finally {
        $reader.Dispose()
        $stream.Dispose()
    }
}
$job = Get-Content -LiteralPath $Plan -Encoding utf8 -Raw | ConvertFrom-Json
$src = Read-LadderExport $Original
if ($job.profile -cnotin 'LF_Proof/v1','LF_Proof/v2' -or $job.block -cne ('FC' + $src.Number) -or
    $job.network -isnot [int64] -and $job.network -isnot [int32] -or
    $job.network -lt 1 -or $job.network -gt $src.Units.Count) { throw 'Plan/network mismatch' }
$base = $src.Units[$job.network - 1].AttributeList.NetworkSource.FlgNet
if ($base.Parts.Part[0].Name -cne 'NContact' -or $base.Parts.Part[2].Equation -cne 'IN1 / IN2 * IN3') {
    throw 'Unsupported reference'
}
$hashes = [ordered]@{ original = $src.Hash }
foreach ($variant in 'Ref','Mut') {
    $file = if ($variant -eq 'Ref') { $Normal } else { $Fault }
    $id = if ($variant -eq 'Ref') { 91 } else { 92 }
    $copy = Read-LadderExport $file
    if ($copy.Units.Count -ne 1 -or $copy.Number -ne $id -or $copy.Name -cne "LF_$variant") { throw "Unexpected FC $variant" }
    $net = $base.CloneNode($true)
    $map = @{
        $job.signal = 'LF_Signal'
        $job.memory = "LF_Bit_$variant"
        $job.enable = 'LF_Enable'
        $job.numerator = 'LF_Good'
        $job.denominator = 'LF_Total'
        $job.term = "LF_Value_$variant"
    }
    foreach ($access in $net.Parts.Access) {
        if ($access.Scope -cne 'GlobalVariable') { continue }
        $key = $access.Symbol.Component.Name
        if ($key -cnotin $map.Keys) { throw 'Unexpected signal' }
        $access.Symbol.Component.Name = $map[$key]
        $map.Remove($key)
    }
    if ($map.Count) { throw 'Missing signal' }
    if ($variant -eq 'Mut') { $net.Parts.Part[0].Name = 'PContact' }
    $actual = $copy.Units[0].AttributeList.NetworkSource.FlgNet
    if ($net.OuterXml -cne $actual.OuterXml) { throw "Unexpected FlgNet difference in FC$id" }
    $hashes[$variant] = $copy.Hash
}
[ordered]@{ state = 'matched'; block = $job.block; network = $job.network; sha256 = $hashes } | ConvertTo-Json
