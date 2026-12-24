# 從原始碼安裝並啟動小桌。用法：powershell -ExecutionPolicy Bypass -File .\install.ps1
# 只在這個資料夾裡安裝套件，不改系統設定。加 -NoStart 只安裝、不啟動。
param([switch]$NoStart)
$ErrorActionPreference = 'Stop'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host '找不到 Node.js。請先到 https://nodejs.org/ 安裝 22 以上的版本，重新開一個 PowerShell 再執行一次。'; exit 1 }
$version = (& node -v).TrimStart('v')
if ([int]($version.Split('.')[0]) -lt 22) { Write-Host "Node.js 是 $version，要 22 以上。"; exit 1 }
Push-Location (Join-Path $PSScriptRoot 'assistant')
try {
  Write-Host '安裝套件（要幾分鐘，大約下載 500 MB）…'
  & npm.cmd ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Write-Host '安裝套件失敗，請檢查網路再執行一次。'; exit 1 }
  & node scripts\ensure-electron.mjs
  if ($LASTEXITCODE -ne 0) { Write-Host 'Electron 下載失敗，請檢查網路再執行一次。'; exit 1 }
  Write-Host '裝好了。'
  if (-not $NoStart) { Write-Host '啟動小桌。之後要再開：在 assistant 資料夾執行 npm start'; & npm.cmd start }
} finally { Pop-Location }
