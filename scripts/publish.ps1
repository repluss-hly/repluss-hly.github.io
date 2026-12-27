[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$LocalOnly,
    [string]$Message = "",
    [string]$VaultPath = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Invoke-Native {
    param(
        [string]$FilePath,
        [string[]]$ArgumentList
    )
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $FilePath @ArgumentList | Out-Host
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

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

foreach ($tool in @("hugo", "node", "sass", "git")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "未找到必需工具 '$tool'，请检查环境变量 PATH。"
    }
}

$exportArgs = @(
    (Join-Path $PSScriptRoot "export-obsidian.mjs")
)

if ($DryRun) {
    $exportArgs += "--dry-run"
} else {
    $exportArgs += "--apply"
}

if ($VaultPath) {
    $exportArgs += @("--vault", $VaultPath)
}

$exitCode = Invoke-Native -FilePath "node" -ArgumentList $exportArgs
if ($exitCode -ne 0) {
    Write-Error "导出校验未通过，已中止发布。"
    exit $exitCode
}

if ($DryRun) {
    Write-Host "`n[DryRun 完成] 以上为待同步清单与 Hugo 暂存构建校验结果；未修改站点文件，未执行 Git 提交或推送。" -ForegroundColor Cyan
    exit 0
}

# Formal production Hugo build verification (strictly excludes .preview/)
Write-Host "`n[构建检查] 正在执行正式 Hugo 构建..." -ForegroundColor Cyan
Push-Location $SiteRoot
try {
    $exitCode = Invoke-Native -FilePath "hugo" -ArgumentList @("--gc", "--minify")
    if ($exitCode -ne 0) {
        throw "正式 Hugo 构建失败，已中止提交。"
    }
    Write-Host "[构建通过] 正式站点构建成功（已排除样例与私有文件）。" -ForegroundColor Green

    if ($LocalOnly) {
        Write-Host "`n[本地完成] 已更新 content/post 并通过正式构建（-LocalOnly 模式，未执行 git commit/push）。" -ForegroundColor Yellow
        exit 0
    }

    # Check Git status (only website files tracked by site repo)
    $status = & git status --porcelain
    if (-not $status) {
        Write-Host "`n工作区无新增变更，无需提交。" -ForegroundColor Green
        exit 0
    }

    Write-Host "`n待提交的网站工程变更：" -ForegroundColor Cyan
    & git status --short

    if (-not $Message) {
        $Message = "chore(blog): publish posts ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
    }

    $exitCode = Invoke-Native -FilePath "git" -ArgumentList @("add", "-A")
    if ($exitCode -ne 0) { throw "Git add 失败。" }

    $exitCode = Invoke-Native -FilePath "git" -ArgumentList @("commit", "-m", $Message)
    if ($exitCode -ne 0) {
        throw "Git 提交失败。"
    }

    $remotes = & git remote
    if (-not $remotes) {
        Write-Host "`n[提示] 已在本地完成提交，但尚未配置 Git 远端仓库。确认公开上线后可先添加 origin 再推送。" -ForegroundColor Yellow
        exit 0
    }

    Write-Host "`n[推送] 正在推送到远端 origin main（将触发 GitHub Actions 自动部署）..." -ForegroundColor Cyan
    $exitCode = Invoke-Native -FilePath "git" -ArgumentList @("push", "origin", "main")
    if ($exitCode -ne 0) {
        throw "Git 推送失败，请检查网络或 Git 凭据。"
    }
    Write-Host "`n[发布成功] 已推送至远端，GitHub Actions 将在约 1 分钟内自动完成构建上线。" -ForegroundColor Green
} finally {
    Pop-Location
}
