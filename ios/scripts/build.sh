#!/bin/zsh
# 在 Mac 上建置。用法：
#   scripts/build.sh sim            模擬器 Debug 版（測試用，有 xiaozhuoapp://debug 網址）
#   scripts/build.sh adhoc          Release 版、ad hoc 簽章，輸出 build/XiaoZhuo.ipa（只有註冊過的 iPhone 裝得起來）
#   scripts/build.sh install        adhoc 之後直接裝到用線或同網路連著的 iPhone
# 開發者團隊編號從環境變數 XIAOZHUO_TEAM 來，不寫在專案裡。
set -euo pipefail
cd "$(dirname "$0")/.."
: "${XIAOZHUO_TEAM:?設定 XIAOZHUO_TEAM（Apple 開發者團隊編號）}"
ICON=XiaoZhuo/Assets.xcassets/AppIcon.appiconset/icon.png
[[ -f art/icon.png && ( ! -f $ICON || art/icon.png -nt $ICON ) ]] && sips -s format png -z 1024 1024 art/icon.png --out $ICON >/dev/null
BUILD=${BUILD_NUMBER:-$(date +%Y%m%d%H%M)}
DD=build/dd
case "${1:-sim}" in
  sim)
    xcodebuild -project XiaoZhuo.xcodeproj -scheme XiaoZhuo -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
      -derivedDataPath $DD CURRENT_PROJECT_VERSION=$BUILD DEVELOPMENT_TEAM=$XIAOZHUO_TEAM build -quiet
    echo "$DD/Build/Products/Debug-iphonesimulator/XiaoZhuo.app" ;;
  adhoc|install)
    rm -rf build/XiaoZhuo.xcarchive build/export
    xcodebuild -project XiaoZhuo.xcodeproj -scheme XiaoZhuo -configuration Release -destination 'generic/platform=iOS' -derivedDataPath $DD \
      -archivePath build/XiaoZhuo.xcarchive CURRENT_PROJECT_VERSION=$BUILD DEVELOPMENT_TEAM=$XIAOZHUO_TEAM -allowProvisioningUpdates archive -quiet
    xcodebuild -exportArchive -archivePath build/XiaoZhuo.xcarchive -exportPath build/export -exportOptionsPlist scripts/ExportOptions.plist -allowProvisioningUpdates -quiet
    cp build/export/XiaoZhuo.ipa build/XiaoZhuo.ipa
    VER=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' build/XiaoZhuo.xcarchive/Info.plist)
    printf '{"bundleId":"com.example.xiaozhuo","version":"%s","build":"%s"}\n' "$VER" "$BUILD" > build/info.json
    echo "build/XiaoZhuo.ipa（$VER，$BUILD）"
    if [[ "$1" == install ]]; then
      DEV=$(xcrun devicectl list devices 2>/dev/null | awk '/iPhone/ && /(available|connected)/ {for(i=1;i<=NF;i++) if ($i ~ /^[0-9A-F]{8}-/) {print $i; exit}}')
      [[ -n "$DEV" ]] || { echo '找不到連著的 iPhone'; exit 1; }
      xcrun devicectl device install app --device "$DEV" build/export/XiaoZhuo.ipa
    fi ;;
  *) echo "不認得：$1"; exit 2 ;;
esac
