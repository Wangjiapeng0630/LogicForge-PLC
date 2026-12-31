# Offline only. Verify FC readbacks or draft a pair for independent review.
[CmdletBinding(DefaultParameterSetName='Verify')]
param(
    [Parameter(Mandatory)][string]$Plan,
    [Parameter(Mandatory)][string]$Original,
    [Parameter(Mandatory,ParameterSetName='Verify')][string]$Normal,
    [Parameter(Mandatory,ParameterSetName='Verify')][string]$Fault,
    [Parameter(Mandatory,ParameterSetName='Draft')][switch]$DraftPair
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
            Document = $xml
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
if ($PSCmdlet.ParameterSetName -eq 'Draft') {
    $root = Split-Path -Parent (Get-Item -LiteralPath $Plan).FullName
    $folder = Join-Path $root 'draft'
    if (!$DraftPair -or $job.profile -cne 'LF_Proof/v2' -or
        $job.designHash -cnotmatch '^[0-9a-f]{64}$' -or
        (Get-FileHash -LiteralPath (Join-Path $root 'design.json')).Hash -ne $job.designHash -or
        $src.Document.Document.Engineering.version -cne 'V18' -or
        @($src.Document.SelectNodes('/Document/*[starts-with(name(), "SW.")]')).Count -ne 1 -or
        (Test-Path -LiteralPath $folder)) { throw 'Expected a fresh V18 trial and one source FC' }
}
foreach ($variant in 'Ref','Mut') {
    $file = if ($variant -eq 'Ref') { $Normal } else { $Fault }
    $id = if ($variant -eq 'Ref') { 91 } else { 92 }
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
    if ($variant -eq 'Ref' -and $job.PSObject.Properties['designHash']) {
        # Pinned normalized V18 single-network topology, including wire endpoints and REAL literal.
        $digest = [Security.Cryptography.SHA256]::Create()
        try {
            $bytes = $digest.ComputeHash([Text.Encoding]::UTF8.GetBytes($net.OuterXml))
            if ([BitConverter]::ToString($bytes).Replace('-','') -cne '5CE8C6E9D4BC6530C25D8D543C7898C91819E32807216C22A93AD0DBE62D624C') {
                throw 'Unverified V18 topology or pin mapping'
            }
        } finally { $digest.Dispose() }
    }
    if ($variant -eq 'Mut') { $net.Parts.Part[0].Name = 'PContact' }
    if ($DraftPair) {
        if ($variant -eq 'Ref') { New-Item -ItemType Directory -Path $folder | Out-Null }
        $draft = $src.Document.CloneNode($true)
        $fc = $draft.Document.'SW.Blocks.FC'
        $fc.AttributeList.Name = "LF_$variant"
        $fc.AttributeList.Number = [string]$id
        $fc.AttributeList.AutoNumber = 'false'
        $units = @($fc.SelectNodes('ObjectList/SW.Blocks.CompileUnit'))
        foreach ($unit in $units) {
            if ($unit -ne $units[$job.network - 1]) {
                [void]$unit.ParentNode.RemoveChild($unit)
            } else {
                $old = $unit.AttributeList.NetworkSource.FlgNet
                [void]$old.ParentNode.ReplaceChild($draft.ImportNode($net,$true),$old)
            }
        }
        $file = Join-Path $folder "LF_$variant.xml"
        $writer = [IO.File]::Open($file,[IO.FileMode]::CreateNew)
        try { $draft.Save($writer) } finally { $writer.Dispose() }
    }
    $copy = Read-LadderExport $file
    if ($copy.Units.Count -ne 1 -or $copy.Number -ne $id -or $copy.Name -cne "LF_$variant") { throw "Unexpected FC $variant" }
    $actual = $copy.Units[0].AttributeList.NetworkSource.FlgNet
    if ($net.OuterXml -cne $actual.OuterXml) { throw "Unexpected FlgNet difference in FC$id" }
    $hashes[$variant] = $copy.Hash
}
$state = if ($DraftPair) { 'draft' } else { 'matched' }
[ordered]@{ state = $state; block = $job.block; network = $job.network; sha256 = $hashes } | ConvertTo-Json
