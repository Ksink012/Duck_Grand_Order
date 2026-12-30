# 在 Windows 上打包，生成 shengbeisha.tar.gz，上传到服务器后运行 deploy/install.sh
# 用法（在项目文件夹里）：powershell -ExecutionPolicy Bypass -File deploy\pack.ps1 [-Build]
param([switch]$Build)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if ($Build -or !(Test-Path -LiteralPath 'client/dist/index.html' -PathType Leaf)) {
  npm --prefix client run build
  if ($LASTEXITCODE -ne 0) { throw "前端构建失败，退出码 $LASTEXITCODE" }
}
# 服务器上的脚本必须是 LF 换行，否则 bash 会报错
foreach ($f in Get-ChildItem -Path "$PSScriptRoot/*" -File -Include *.sh,*.service,*.timer) {
  $t = Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8
  if ($t -match "`r") {
    [IO.File]::WriteAllText($f.FullName, ($t -replace "`r`n?", "`n"), (New-Object Text.UTF8Encoding $false))
  }
}
$out = 'shengbeisha.tar.gz'
tar -czf $out index.html review.html deduce.html tutorial.html README.md server deploy assets engine client/dist
if ($LASTEXITCODE -ne 0) { throw "打包失败，退出码 $LASTEXITCODE" }
Write-Host "已生成 $out（$((Get-Item $out).Length) 字节）"
