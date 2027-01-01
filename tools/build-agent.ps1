#requires -Version 7.0
# Run from a checkout of the reviewed release. The build reads HEAD only.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (Test-Path -LiteralPath $Output) { throw 'Use a new release directory' }
$dest = (New-Item -ItemType Directory -Path $Output).FullName
$stage = Join-Path $env:TEMP ('lf-agent-' + [guid]::NewGuid().ToString('N'))
$src = Join-Path $stage 'source'
New-Item -ItemType Directory -Path $stage | Out-Null
Push-Location (Split-Path $PSScriptRoot)
try {
    git archive --format=zip --output="$stage/source.zip" HEAD -- desktop docs tools tiaxmz-tgdwjp LICENSE
    if ($LASTEXITCODE) { throw 'git archive failed' }
    Expand-Archive -LiteralPath "$stage/source.zip" -DestinationPath $src
    Set-Location -LiteralPath $src
    $scripts = 'tiaxmz-tgdwjp/scripts'
    $version = node -p "require('./$scripts/agent-core.cjs').version"
    if ($LASTEXITCODE -or $version -notmatch '^\d+\.\d+\.\d+-alpha\.\d+$') { throw 'Unexpected Agent version' }
    $label = "v$version"
    $appName = "LogicForge-Desktop-$label-Windows"
    $cliName = "LogicForge-Agent-$label"
    $app = Join-Path $stage $appName
    $cli = Join-Path $stage $cliName
    dotnet publish desktop/LogicForge.csproj -c Release -p:DebugSymbols=false -p:DebugType=None -o $app --nologo
    if ($LASTEXITCODE) { throw 'Desktop build failed' }
    Copy-Item -LiteralPath tiaxmz-tgdwjp/locales -Destination "$app/skill" -Recurse
    New-Item -ItemType Directory -Path "$cli/scripts", "$cli/tools", "$app/demo" | Out-Null
    Get-ChildItem -LiteralPath $scripts -File -Filter '*.cjs' |
        Where-Object Name -ne 'desk-agent.cjs' | Copy-Item -Destination "$cli/scripts"
    foreach ($item in 'build-chain-reader.ps1','chain-sim.ps1','check-sim-entry.ps1','check-sim-network.ps1',
        'read-chain-table.cs','stage-sim.ps1','verify-sim.ps1') {
        Copy-Item -LiteralPath "tools/$item" -Destination "$cli/tools"
    }
    # Generate the only allowed PLC fragments from the public synthetic fixture.
    node -e "require('./$scripts/agent-demo.cjs').chainExample(process.argv[1])" "$app/demo"
    if ($LASTEXITCODE) { throw 'Demo generation failed' }
    Copy-Item -LiteralPath tools/demo-probes.json -Destination "$app/demo/probes.json"
    Copy-Item -LiteralPath "$app/demo" -Destination "$cli/demo" -Recurse

    $base = "https://github.com/Wangjiapeng0630/LogicForge-PLC/blob/$label"
    $report = 'TEST-REPORT-' + ($version -split '-',2)[1] + '.md'
    $guides = @{ 'DESKTOP.md' = 'desktop/README.md'; 'AGENT-V3.md' = 'docs/AGENT-V3.md' }
    $guides[$report] = "docs/$report"
    foreach ($name in $guides.Keys) {
        $md = Get-Content -LiteralPath $guides[$name] -Raw -Encoding utf8
        if (!$md.Contains($label)) { throw "Missing release label in $name" }
        $md = $md.Replace('](../desktop/README.md', "](DESKTOP.md").Replace('](../docs/', '](')
        $md = $md.Replace('](benchmark-v2.0.md)', "]($base/desktop/benchmark-v2.0.md)")
        $online = $md.Replace('](images/', "]($base/docs/images/")
        foreach ($guide in $guides.Keys) {
            $online = $online.Replace("]($guide", "]($base/$($guides[$guide])")
        }
        Set-Content -LiteralPath "$dest/$name" -Value $online -NoNewline -Encoding utf8
        foreach ($dir in $app, $cli) {
            Set-Content -LiteralPath "$dir/$name" -Value $md -NoNewline -Encoding utf8
        }
    }
    foreach ($dir in $app, $cli) {
        Copy-Item -LiteralPath LICENSE -Destination $dir
        New-Item -ItemType Directory -Path "$dir/images" | Out-Null
        foreach ($img in 'agent-alpha10.png','desktop-22.png','lf-health.png','lf-trace.png') {
            Copy-Item -LiteralPath "docs/images/$img" -Destination "$dir/images"
        }
    }
    [IO.Compression.ZipFile]::CreateFromDirectory($app, "$dest/$appName.zip", 'Optimal', $true)
    [IO.Compression.ZipFile]::CreateFromDirectory($cli, "$dest/$cliName.zip")
    $sums = Get-ChildItem -LiteralPath $dest -File | Sort-Object Name | ForEach-Object {
        (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant() + '  ' + $_.Name
    }
    Set-Content -LiteralPath "$dest/SHA256SUMS.txt" -Value $sums -Encoding ascii
    $sums
} finally {
    Pop-Location
    $temp = (Get-Item -LiteralPath $env:TEMP).FullName.TrimEnd('\')
    $resolved = (Get-Item -LiteralPath $stage).FullName
    if ((Split-Path $resolved) -eq $temp -and (Split-Path $resolved -Leaf) -match '^lf-agent-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
