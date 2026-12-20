param([string]$Group)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!$Group) { $Group=Read-Host '请输入小组序号' }
if ($Group -notmatch '^(\d{1,5}|小组序号)$') {throw '请输入数字序号'}
$rar=(Get-ItemProperty 'HKLM:/SOFTWARE/Microsoft/Windows/CurrentVersion/App Paths/WinRAR.exe').Path
$rar=Join-Path $rar 'rar.exe'
New-Item -ItemType Directory -Force -Path '提交包' | Out-Null
foreach($i in 1,2){
    $file="提交包/$Group`_报告$i.rar"
    if (!(Test-Path "实验$i.txt")) {continue}
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    & $rar a -idq '-x*__pycache__*' $file app.py market.py local.py verify.py data static .deps deploy .env.example requirements.txt TEAM.txt README.md 启动演示.cmd Dockerfile compose.yaml .dockerignore "实验$i.txt" 重新打包.ps1
    if ($LASTEXITCODE) {throw "压缩失败 $file"}
    & $rar t -idq $file
    if ($LASTEXITCODE) {throw "校验失败 $file"}
    Write-Output "已校验 $file"
}
