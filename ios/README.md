# 小桌 iPhone App（原始碼）

跟電腦上的小桌助理聊天、互傳檔案、通話。這裡只有原始碼，沒有可以直接安裝的檔案：每個人要用自己的 Apple 帳號簽章。

一支手機可以配對好幾台電腦，每台的網址從配對 QR code 或手動輸入來，程式裡沒有寫死任何主機。金鑰在手機的 Secure Enclave 產生，每個請求都簽章。

## 需要什麼

- Mac、Xcode 26 以上，iOS 17 以上的 iPhone
- 電腦上的小桌助理已經打開 `phone.enabled`，而且有一個手機連得到的 **HTTPS** 網址（例如 Cloudflare Tunnel 轉到 `127.0.0.1:28792`）

## 自己編譯

1. 把專案裡所有的 `com.example.xiaozhuo` 換成你自己的代號，例如 `com.yourname.xiaozhuo`（包含 `group.com.example.xiaozhuo`）：

   ```sh
   grep -rl com.example.xiaozhuo . | xargs sed -i '' 's/com\.example\.xiaozhuo/com.yourname.xiaozhuo/g'
   ```

2. 用 Xcode 打開 `XiaoZhuo.xcodeproj`，三個 target（XiaoZhuo、XiaoZhuoWidgets、XiaoZhuoShare）的 Signing & Capabilities 都選你的 Team。
3. 接上 iPhone，選它當目標，按 Run。

只想在模擬器看看：`xcodebuild -project XiaoZhuo.xcodeproj -scheme XiaoZhuo -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`

有付費開發者帳號也可以用 `XIAOZHUO_TEAM=<團隊編號> scripts/build.sh adhoc` 產生給自己裝置用的 ipa。

## 三條路的差別

| | 自己用 Xcode 編 | TestFlight | App Store |
|---|---|---|---|
| 費用 | 免費 Apple 帳號就能試，但 7 天到期要重裝、最多 3 台裝置；付費會員沒有這個限制 | 付費會員，每年 99 美元 | 付費會員，每年 99 美元 |
| 審查 | 沒有 | 給外部測試者的第一版要審 | 每一版都要審 |
| 誰能裝 | 自己的裝置 | 最多 10,000 人，可以用公開連結；每一版只能用 90 天 | 所有人 |
| 要改什麼 | 只要換代號和 Team。免費帳號不能用推播，要把 Push Notifications 拿掉 | 換代號、填測試說明和審查資訊、給審查員一台連得上的示範電腦 | 上面全部，再加隱私權政策、隱私標示、第三方 AI 的明確同意畫面、完整的示範模式 |

App Store 審查比較可能卡住的地方：要提供能完整試用的示範帳號或模式（2.1）、把個人資料交給第三方 AI 前要取得同意（5.1.2）、遠端看螢幕要符合遠端桌面的規定（4.2.7，要求在區域網路內連線）。

來源（2026-12-24 查閱）：[會員比較](https://developer.apple.com/support/compare-memberships/)、[會員內容和費用](https://developer.apple.com/programs/whats-included/)、[TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview)、[審查指南](https://developer.apple.com/app-store/review/guidelines/)

## 推播

App 關著時的通知要用你自己開發者帳號的 APNs 金鑰，填在電腦 `config.json` 的 `phone.apns`。沒有設定就只有打開 App 時會更新。
