# 在 Windows 上打包，生成 shengbeisha.tar.gz，上传到服务器后运行 deploy/install.sh
# 用法（在项目文件夹里）：powershell -ExecutionPolicy Bypass -File deploy\pack.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
# 服务器上的脚本必须是 LF 换行，否则 bash 会报错
foreach ($f in @('deploy/install.sh', 'deploy/restore.sh', 'deploy/shengbeisha.service', 'deploy/shengbeisha-backup.service', 'deploy/shengbeisha-backup.timer')) {
  $t = [IO.File]::ReadAllText($f) -replace "`r`n", "`n"
  [IO.File]::WriteAllText($f, $t, (New-Object Text.UTF8Encoding $false))
}
$out = 'shengbeisha.tar.gz'
if (Test-Path $out) { Remove-Item $out }
tar -czf $out index.html review.html deduce.html README.md server deploy assets
Write-Host "已生成 $out（$([math]::Round((Get-Item $out).Length / 1KB)) KB）"
