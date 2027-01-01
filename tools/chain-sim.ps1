# PowerShell 5.1 / 7. Offline XML preparation and verification. Never opens a PLC connection.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Folder,[switch]$Draft)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$Folder=(Get-Item -LiteralPath $Folder).FullName
$plan=Join-Path $Folder 'plan.json'
$p=Get-Content -LiteralPath $plan -Raw -Encoding utf8 |ConvertFrom-Json
$b=$p.binding
if($p.profile -cne 'LF_Chain/v1' -or $p.plc -cnotmatch '^[A-Za-z][A-Za-z_0-9]{0,47}$' -or $b.producer.block -cnotmatch '^FC\d+$' -or $b.consumer.block -cnotmatch '^FC\d+$' -or $b.consumer.obNetwork -ge $b.producer.obNetwork -or $b.overwrite.network -le $b.consumer.network -or
 (Get-FileHash -LiteralPath "$Folder/design.json").Hash -ne $p.designHash -or (Get-FileHash -LiteralPath "$Folder/bench.scl").Hash -ne $p.sourceHash){throw 'Chain plan mismatch'}
$hashes=[ordered]@{}
function Read-Block([string]$file,[string]$kind,[string]$name,[int]$number) {
 $settings=[Xml.XmlReaderSettings]::new()
 $settings.DtdProcessing='Prohibit'
 $settings.XmlResolver=$null
 $settings.MaxCharactersInDocument=8388608
 $reader=[Xml.XmlReader]::Create((Join-Path $Folder $file),$settings)
 $doc=[xml]::new()
 $doc.XmlResolver=$null
 try{$doc.Load($reader)}finally{$reader.Dispose()}
 $block=$doc.SelectSingleNode("/Document/SW.Blocks.$kind")
 if($doc.Document.Engineering.version -cne 'V18' -or $doc.SelectNodes('/Document/*[starts-with(name(),"SW.")]').Count -ne 1 -or !$block -or $block.AttributeList.Number -ne [string]$number -or $block.AttributeList.Name -cne $name -or $block.AttributeList.ProgrammingLanguage -cne 'LAD'){throw "Unexpected block $file"}
 if($kind -eq 'FC'){
  $members=@($block.SelectNodes('AttributeList/Interface//*[local-name()="Member"]'))
  if($members.Count -ne 1 -or $members[0].GetAttribute('Name') -cne 'Ret_Val' -or $members[0].GetAttribute('Datatype') -cne 'Void'){throw 'Only parameterless FCs with void return are supported'}
 }
 if($block.SelectNodes('.//SW.Blocks.CompileUnit').Count -ne $block.SelectNodes('ObjectList/SW.Blocks.CompileUnit').Count){throw 'Nested networks are unsupported'}
 $hashes[$file]=(Get-FileHash -LiteralPath (Join-Path $Folder $file)).Hash
 return $block
}
function Get-Net($block,[int]$n){
 $units=@($block.SelectNodes('ObjectList/SW.Blocks.CompileUnit'))
 if($n -lt 1 -or $n -gt $units.Count){throw 'Network missing'}
 $source=$units[$n-1].AttributeList.NetworkSource
 if($source.ChildNodes.Count -ne 1 -or $source.FirstChild.LocalName -cne 'FlgNet'){throw 'Expected a single LAD network'}
 return $source.FirstChild
}
function Assert-Shape($net,$expected){
 $clone=$net.CloneNode($true)
 foreach($c in $clone.SelectNodes('.//*[@Name and (local-name()="Component" or local-name()="CallInfo")]')){$c.SetAttribute('Name','X')}
 $sha=[Security.Cryptography.SHA256]::Create()
 try {
  $digest=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($clone.OuterXml))).Replace('-','')
 } finally { $sha.Dispose() }
 if($digest -cne $expected){throw "Unsupported V18 wiring $digest"}
}
function Set-Boundary($net,[int]$uid,[string]$expected,[string]$replacement){
 $a=$net.Parts.Access|Where-Object UId -eq $uid
 if($a.Scope -cne 'GlobalVariable' -or ($a.Symbol.Component.Name -join '.') -cne $expected){throw "Pin $uid mismatched"}
 $components=@($a.Symbol.Component)
 foreach($part in $components|Select-Object -Skip 1){[void]$a.Symbol.RemoveChild($part)}
 $components[0].Name=$replacement
}
function Get-NormalForm($net){
 # TIA regenerates UIds on import. Preserve all identifier references and their order.
 $copy=$net.CloneNode($true)
 $ids=@{}
 foreach($x in $copy.SelectNodes('./*/*[@UId]')){
  $id=$x.GetAttribute('UId')
  if($ids.ContainsKey($id)){throw 'Duplicate UId'}
  $ids[$id]=[string]($ids.Count+21)
 }
 foreach($x in $copy.SelectNodes('.//*[@UId]')){
  $id=$x.GetAttribute('UId')
  if(!$ids.ContainsKey($id)){throw 'Unknown wire'}
  $x.SetAttribute('UId',$ids[$id])
 }
 return $copy.OuterXml
}
if($b.plc -cne $p.plc -or $b.consumer.block -cne $p.block -or $b.consumer.network -ne $p.network -or $b.overwrite.block -cne $b.consumer.block -or $b.overwrite.obNetwork -ne $b.consumer.obNetwork -or $b.producer.block -ceq $b.consumer.block){throw 'Inconsistent chain identities'}
$main=Read-Block 'OB1.xml' OB ($p.plc+' Main') 1
foreach($ref in $b.consumer,$b.producer){
 $call=Get-Net $main $ref.obNetwork
 Assert-Shape $call 'B757AE24A28BE30B893AACB1D82D505D2923D985D0115EB028A5740387717EC7'
 if($call.Parts.Call.CallInfo.Name -cne $ref.name){throw 'OB1 call order differs'}
}
$producer=Read-Block ($b.producer.block+'.xml') FC $b.producer.name ([int]$b.producer.block.Substring(2))
$consumer=Read-Block ($b.consumer.block+'.xml') FC $b.consumer.name ([int]$b.consumer.block.Substring(2))
Assert-Shape (Get-Net $producer $b.producer.network) '6F42F3CF37D8A19F806A3F4CA8AD715B38AA78AFE7E45BBEBA7FD948C886EADD'
Assert-Shape (Get-Net $consumer $b.consumer.network) '7CC53859A692C0C4BA3C9F63392E5A476389D93A296EDFD537ABDC903E465367'
Assert-Shape (Get-Net $consumer $b.overwrite.network) '8E69A3E8891B6D8AF80667C6544976484D5B4F802084740817D32B39A12758E0'
$timer=(Get-Net $consumer $b.consumer.network).SelectSingleNode('.//*[local-name()="Instance"]/*[local-name()="Component"]')
if($b.gate.op -cne 'TOF' -or $b.gate.preset -ne 200 -or $timer.GetAttribute('Name') -cne $b.gate.instance){throw 'Timer boundary differs from the indexed network'}
# Match each direct call exactly once. A second call changes scan semantics.
foreach($ref in $b.consumer,$b.producer){
 $matchesForBlock=@($main.SelectNodes('.//*[local-name()="CallInfo"]') | Where-Object { $_.GetAttribute('Name') -ieq $ref.name })
 if($matchesForBlock.Count -ne 1){throw 'Unexpected call count'}
}
if($Draft){New-Item -ItemType Directory "$Folder/draft" | Out-Null}
foreach($id in 91,92,93){
 $name=@('LF_Add','LF_ReadBefore','LF_ReadAfter')[$id-91]
 $base=if($id -eq 91){$producer}else{$consumer}
 $doc=$base.OwnerDocument.CloneNode($true)
 $fc=$doc.Document.'SW.Blocks.FC'
 $fc.AttributeList.Number=[string]$id
 $fc.AttributeList.Name=$name
 $fc.AttributeList.AutoNumber='false'
 $indices=if($id -eq 91){$b.producer.network}else{$b.consumer.network;$b.overwrite.network}
 $units=@($fc.SelectNodes('ObjectList/SW.Blocks.CompileUnit'))
 for($i=0;$i -lt $units.Count;$i++){if(($i+1) -notin $indices){[void]$units[$i].ParentNode.RemoveChild($units[$i])}}
 $net=Get-Net $fc 1
 if($id -eq 91){
  Set-Boundary $net 21 $b.left 'LF_Left'
  Set-Boundary $net 22 $b.right 'LF_Right'
  Set-Boundary $net 23 $b.intermediate 'LF_Sum'
 }else{
  $out=if($id -eq 92){'LF_Before'}else{'LF_After'}
  # Replace the original trigger and TOF by a single internal enable contact.
  foreach($part in @($net.Parts.ChildNodes)){if($part.UId -in 22,23,24,31,32){[void]$net.Parts.RemoveChild($part)}}
  foreach($wire in @($net.Wires.Wire)){if($wire.UId -in 39,40,41,42,43,44){[void]$net.Wires.RemoveChild($wire)}}
  $port=$net.Wires.Wire[2].NameCon[1]
  $port.SetAttribute('UId','34')
  $port.SetAttribute('Name','en')
  $net.Parts.Access[0].Symbol.Component.Name='LF_Enable'
  Set-Boundary $net 25 $b.reject 'LF_Reject'
  Set-Boundary $net 26 $b.accept 'LF_Accept'
  Set-Boundary $net 27 $b.intermediate 'LF_Sum'
  Set-Boundary $net 29 $b.term $out
  $clear=Get-Net $fc 2
  Set-Boundary $clear 21 $b.reset 'LF_Clear'
  Set-Boundary $clear 23 $b.term $out
 }
 if($Draft){
  $doc.Save("$Folder/draft/$name.xml")
 }else{
  $actual=Read-Block "read-$name.xml" FC $name $id
  $count=@($indices).Count
  if($actual.SelectNodes('ObjectList/SW.Blocks.CompileUnit').Count -ne $count){throw "Extra networks $name"}
  for($i=1;$i -le $count;$i++){
   if((Get-NormalForm (Get-Net $fc $i)) -cne (Get-NormalForm (Get-Net $actual $i))){throw "Unexpected readback $name N$i"}
  }
 }
}
if(!$Draft){
 $hashes['read-'+$p.plc+' Main.xml']=& "$PSScriptRoot/check-sim-entry.ps1" -Plan $plan -Exports $Folder
 [ordered]@{state='matched';profile=$p.profile;runId=$p.runId;files=$hashes}|ConvertTo-Json -Depth 4
}else{Write-Output 'Draft only'}
