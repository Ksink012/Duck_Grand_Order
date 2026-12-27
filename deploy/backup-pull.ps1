# 把服务器上的存档备份下载到本机（只下载本机还没有的）
# 用法：powershell -ExecutionPolicy Bypass -File deploy\backup-pull.ps1 [-To 保存目录]
# 默认存到项目旁边的「圣杯杀备份」文件夹。备份里有账号数据（密码只存了加盐哈希），不要发给别人。
param(
  [string]$To = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSCommandPath)) '..\圣杯杀备份'),
  [string]$Server = 'ubuntu@43.161.236.199',
  [string]$Key = "$env:USERPROFILE\.ssh\id_ed25519_shengbeisha"
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $To | Out-Null
$To = (Resolve-Path $To).Path
$remote = ssh -i $Key $Server 'sudo ls -1 /var/backups/shengbeisha' | Where-Object { $_ -match '^game-\d{8}-\d{4}\.db\.gz$' }
if (-not $remote) { Write-Host '服务器上还没有备份'; exit 1 }
$have = @(Get-ChildItem $To -Filter 'game-*.db.gz' -ErrorAction SilentlyContinue | ForEach-Object Name)
$need = @($remote | Where-Object { $have -notcontains $_ })
foreach ($f in $need) {
  # 备份目录只有 root 和 shengbeisha 能读：先在服务器上复制一份到临时目录再下载
  ssh -i $Key $Server "sudo install -m 644 -o ubuntu /var/backups/shengbeisha/$f /tmp/$f"
  scp -q -i $Key "${Server}:/tmp/$f" (Join-Path $To $f)
  ssh -i $Key $Server "rm -f /tmp/$f"
  Write-Host "已下载 $f"
}
Write-Host ("服务器上 {0} 份，本机新下载 {1} 份，都在 {2}" -f @($remote).Count, $need.Count, $To)
