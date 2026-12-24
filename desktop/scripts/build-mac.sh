#!/bin/bash
# 在 Mac 上建置 小桌桌面版：產生 ../dist/desktop/XiaoZhuo-Desktop-<版本>-<arm64|x64>.dmg 和 .zip。
# 用法：在 repo 資料夾執行  bash scripts/build-mac.sh          （只建置）
#                          bash scripts/build-mac.sh --install（建置完直接裝到「應用程式」並打開）
# 需要：Node.js 20 以上（建議 22），Xcode Command Line Tools（xcode-select --install）。
# 沒有 Apple 開發者簽章：用 ad-hoc 簽章，第一次打開要在 Finder 按右鍵 →「打開」，或執行下面的 xattr 指令。
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v node >/dev/null 2>&1; then
  echo "找不到 node。請先裝 Node.js（https://nodejs.org 或 brew install node）。" >&2
  exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 20 ]; then echo "Node.js 版本太舊（$(node -v)），要 20 以上。" >&2; exit 1; fi

arch=$(uname -m)                # arm64（Apple 晶片）或 x86_64（Intel）
[ "$arch" = "x86_64" ] && arch=x64
echo "▶ 安裝套件（第一次會下載 Electron，約 100 MB）"
npm ci --no-audit --no-fund || npm install --no-audit --no-fund

# Electron 本體是 npm 安裝後另外下載的，網路慢或中斷時會靜靜失敗，之後打包只會說「corrupted Electron dist」
ev=$(node -p 'require("./node_modules/electron/package.json").version')
electron_ok() { [ -f node_modules/electron/dist/Electron.app/Contents/Info.plist ]; }
if ! electron_ok; then
  # 旁邊 assistant 用的是同一版 Electron 就直接借用，不用再下載
  local_ev=$(node -p 'try{require("../assistant/node_modules/electron/package.json").version}catch{""}')
  if [ "$local_ev" = "$ev" ] && [ -f ../assistant/node_modules/electron/dist/Electron.app/Contents/Info.plist ]; then
    echo "▶ Electron 沒下載完整，改用 ../assistant 裡同版本的 Electron $ev"
    rm -rf node_modules/electron/dist
    ditto ../assistant/node_modules/electron/dist node_modules/electron/dist
    cp ../assistant/node_modules/electron/path.txt node_modules/electron/path.txt
  else
    echo "▶ Electron $ev 沒下載完整，重新下載"
    node node_modules/electron/install.js || true
  fi
fi
electron_ok || { echo "Electron $ev 下載不下來，檢查網路後再跑一次。" >&2; exit 1; }

echo "▶ 跑 API 測試（需要旁邊有 assistant 資料夾，沒有會自動略過）"
node test/apitest.js || { echo "API 測試沒過，停止建置。" >&2; exit 1; }

echo "▶ 建置 $arch 版"
# 沒有開發者憑證時不要去鑰匙圈找；electron-builder 會改用 ad-hoc 簽章（Apple 晶片一定要有簽章才能執行）
export CSC_IDENTITY_AUTO_DISCOVERY=false
# 先打包成 .app，簽好 ad-hoc 簽章，再用簽好的 .app 做 dmg 和 zip（不然安裝檔裡的 App 在 Apple 晶片上打不開）
npx electron-builder --mac dir --"$arch" --publish never

ver=$(node -p 'require("./package.json").version')
dmg="../dist/desktop/XiaoZhuo-Desktop-$ver-$arch.dmg"
app_dir=$(ls -d ../dist/desktop/mac*/XiaoZhuoDesktop.app | head -1)
if ! codesign --verify --deep "$app_dir" >/dev/null 2>&1; then
  echo "▶ 補上 ad-hoc 簽章"
  codesign --force --deep --sign - "$app_dir"
fi
codesign --verify --deep "$app_dir"
npx electron-builder --mac dmg zip --"$arch" --publish never --prepackaged "$app_dir"
echo "✔ 建好了：$dmg"

if [ "${1:-}" = "--install" ]; then
  echo "▶ 安裝到 /Applications"
  if [ -d "/Applications/XiaoZhuoDesktop.app" ]; then
    osascript -e 'tell application "XiaoZhuoDesktop" to quit' >/dev/null 2>&1 || true
    sleep 1
    mv "/Applications/XiaoZhuoDesktop.app" "/tmp/XiaoZhuoDesktop.app.old-$(date +%Y%m%d%H%M%S)"   # 舊版先移到 /tmp，不直接刪
  fi
  ditto "$app_dir" "/Applications/XiaoZhuoDesktop.app"
  xattr -dr com.apple.quarantine "/Applications/XiaoZhuoDesktop.app" 2>/dev/null || true
  open "/Applications/XiaoZhuoDesktop.app"
  echo "✔ 裝好也打開了。到「設定與配對」配對這台和 Windows 那台的小桌。"
fi
