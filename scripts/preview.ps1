[CmdletBinding()]
param(
    [switch]$Demo,
    [int]$Port = 1313,
    [string]$VaultPath = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$SiteRoot = Split-Path -Parent $PSScriptRoot
$freshUserPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
$freshMachPath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
foreach ($extraDir in @((Join-Path $env:LOCALAPPDATA "Programs\dart-sass"), (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links"))) {
    if ((Test-Path $extraDir) -and ($env:Path -notlike "*$extraDir*")) {
        $env:Path = "$extraDir;$env:Path"
    }
}
if (-not (Get-Command "hugo" -ErrorAction SilentlyContinue)) {
    $env:Path = "$env:Path;$freshUserPath;$freshMachPath"
}

foreach ($tool in @("hugo", "node", "sass")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "未找到必需工具 '$tool'，请检查环境变量 PATH。"
    }
}

$PreviewRoot = Join-Path $SiteRoot ".preview"
$PreviewContent = Join-Path $PreviewRoot "content"

if (Test-Path $PreviewContent) {
    Remove-Item -Recurse -Force $PreviewContent
}
New-Item -ItemType Directory -Path $PreviewContent -Force | Out-Null

# Copy base site pages (_index.md, page/*) into isolated preview content dir
Get-ChildItem -Path (Join-Path $SiteRoot "content") -Force | ForEach-Object {
    if ($_.Name -ne "post") {
        Copy-Item -Path $_.FullName -Destination (Join-Path $PreviewContent $_.Name) -Recurse -Force
    }
}

$exportArgs = @(
    (Join-Path $PSScriptRoot "export-obsidian.mjs"),
    "--preview",
    "--output-content", $PreviewContent
)

if ($Demo) {
    $demoVault = Join-Path $PreviewRoot "demo-vault"
    & node (Join-Path $PSScriptRoot "demo-fixtures.mjs") $demoVault
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $exportArgs += @("--vault", $demoVault)
    Write-Host "`n[预览模式] 使用隔离中文样例库（不影响真实写作库与正式构建）" -ForegroundColor Cyan
} elseif ($VaultPath) {
    $exportArgs += @("--vault", $VaultPath)
}

& node @exportArgs
if ($LASTEXITCODE -ne 0) {
    Write-Error "预览导出失败，请先处理以上报错。"
    exit $LASTEXITCODE
}

$url = "http://127.0.0.1:$Port/"
Write-Host "`n本地预览已启动（仅监听本机）: $url" -ForegroundColor Green
Write-Host "按 Ctrl+C 停止预览服务器。`n" -ForegroundColor DarkGray

Push-Location $SiteRoot
try {
    & hugo server `
        --bind "127.0.0.1" `
        --baseURL $url `
        --port $Port `
        --contentDir $PreviewContent `
        --disableFastRender `
        --noHTTPCache
} finally {
    Pop-Location
}
