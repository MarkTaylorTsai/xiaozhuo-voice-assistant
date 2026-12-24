# 小桌 XiaoZhuo

住在 Windows 桌面上的語音助理：按快捷鍵說話，它聽得懂中文，會回你話，也能幫你查資料、整理檔案、操作電腦。用你自己的 AI 模型 API 金鑰。

[English](README.en.md)

> **個人專案、非官方。** 和 Anthropic、Marvel、Disney、Microsoft、LINE、Apple 都沒有關係，也沒有得到它們認可。按現狀提供，沒有任何保證。文中提到的名稱都屬於各自的擁有者，只用來說明相容性。

## 能做什麼

- 用語音或打字對話，你一講完它就回答；中途可以按快捷鍵打斷
- 看你的螢幕、讀寫檔案、執行指令、查網頁、操作滑鼠鍵盤
- 把花時間的事交給背景去做，做完再告訴你
- 記住你的偏好、待辦和提醒（只存在你的電腦）
- 帳密保管庫：用 Windows 加密保存，助理只能代填，看不到內容（要先配對桌面版或 iPhone App，表單會送到那裡）
- 選用：桌面版 App、iPhone App（要自己編譯）、LINE 官方帳號

語音辨識預設在你的電腦上用 Whisper 跑，錄音不會送出去。

## 系統需求

- Windows 10 或 11，64 位元（x64）
- 記憶體 8 GB 以上，硬碟約 2 GB
- 麥克風、網路
- 一把 AI 模型的 API 金鑰（預設用 Anthropic 的 Claude，也可以用 OpenAI、Gemini、OpenRouter 或本機的 Ollama 等）

## 安裝（三步）

1. 到 [Releases](https://github.com/MarkTaylorTsai/xiaozhuo-voice-assistant/releases/latest) 下載 `XiaoZhuo-Assistant-Setup-1.0.0.exe`，打開照著按。
2. 第一次打開會跳出「設定 API 金鑰」，選一家、貼上你的金鑰、按「測試並儲存」。
3. 按 `Ctrl+Alt+J`，開始說話。

第一次說話前會自動下載約 250 MB 的語音辨識模型，請等它下載完。

**安裝檔沒有數位簽章。** Windows 會跳出「Windows 已保護您的電腦」。先核對下載檔的 SHA-256 和 Release 頁面上的 `SHA256SUMS.txt` 一樣：

```powershell
Get-FileHash .\XiaoZhuo-Assistant-Setup-1.0.0.exe
```

一樣的話，按「其他資訊 → 仍要執行」。不放心就照下面的方法從原始碼執行。

### 從原始碼執行

先裝好 [Node.js 22 以上](https://nodejs.org/)和 [Git](https://git-scm.com/)，然後：

```powershell
git clone https://github.com/MarkTaylorTsai/xiaozhuo-voice-assistant.git
cd xiaozhuo-voice-assistant
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` 會安裝套件然後啟動。之後要再開：在 `assistant` 資料夾執行 `npm start`。

## API 金鑰和費用

小桌**不能用 Claude 訂閱（Pro、Max）登入，只能用 API 金鑰**。Anthropic 的規定是：第三方程式不可以提供 Claude.ai 登入，也不可以替使用者走訂閱方案的額度，要用 API 金鑰（[法律與合規](https://code.claude.com/docs/en/legal-and-compliance)、[Agent SDK 說明](https://code.claude.com/docs/en/agent-sdk/overview)，2026-12-24 查閱）。

- Claude 的金鑰在 [Claude Console](https://platform.claude.com/settings/keys) 建立，要先儲值。
- **費用由你選的那一家直接跟你算**，每次對話都會用到。看螢幕、背景工作用得比較多。請先在那一家的後台設定每月上限。
- 想省錢：系統匣 → 大腦模型，換便宜的模型；或用本機的 Ollama。
- 金鑰用 Windows 的加密功能存在這台電腦，只會送給你選的那一家。

## 安全和隱私

小桌能操作你的電腦，請當成一個有你權限的程式來看待。

- **預設會先問你**：常見的刪除、對外發送、改系統設定、裝軟體、覆蓋檔案的指令，還有讀金鑰檔、操作滑鼠鍵盤。
- **預設關閉**：免確認模式、定時觀察螢幕、喚醒詞、開機自動啟動、LINE、手機連線、線上語音。
- 確認的機制是比對指令內容，**不是沙箱**，少見的寫法可能比對不到，AI 也可能出錯或被網頁裡的文字誤導。重要的檔案請先備份，不要在放機密資料的電腦上用。
- 你說的話（轉成文字後）、它看的螢幕畫面和檔案內容，會送到你選的模型供應商。
- 沒有任何統計或回報，不會把資料送給作者。

會連到哪些地方，見 [SECURITY.md](SECURITY.md)。

## 設定

系統匣圖示按右鍵就能改大部分設定。其他的在「開啟設定檔」，位置是 `%USERPROFILE%\.xiaozhuo\config.json`；範例見 [config.example.json](config.example.json)，全部選項和說明在 [assistant/config.mjs](assistant/config.mjs)。改完要重新啟動。

- **比較自然的聲音**：預設用 Windows 內建語音。系統匣可以打開「線上語音」，那是 Edge 瀏覽器「大聲朗讀」用的服務，不是微軟公開給程式用的介面，要唸的文字會送到微軟，也可能隨時失效，用不用由你決定。
- **喚醒詞**：可以打開「Hey Jarvis」。這是 openWakeWord 專案現成的模型，授權是 CC BY-NC-SA 4.0，**只能非商業使用**，所以沒有附在這裡，你同意之後才會從原專案下載。名稱是那個模型訓練的詞，和本專案、Marvel 無關。
- **自己架的語音辨識**：填 `remoteAsr`（預設空白、關閉）。

## 桌面版 App（選用）

`XiaoZhuo-Desktop-Setup-1.0.0.exe` 是另一個程式：用打字聊天、傳檔案、看背景工作。它要連到正在跑的小桌助理。同一台電腦這樣連：

1. 在 `config.json` 設定 `"phone": { "enabled": true, "publicUrl": "http://127.0.0.1:28792" }`，重新啟動小桌助理。
2. 小桌助理的系統匣 →「iPhone（小桌 App）」→ 配對，會出現 QR code。
3. 桌面版 →「設定與配對」→「掃描螢幕上的 QR code」。

要從別台電腦或手機連，得自己準備一個 HTTPS 網址轉到 `127.0.0.1:28792`（例如 Cloudflare Tunnel），填在 `publicUrl`。**連得進來並配對過的裝置可以完全操作你的電腦**，請小心保管配對碼。

Mac 可以從原始碼建置桌面版（`desktop/scripts/build-mac.sh`），公開版還沒在 Mac 上實際測過。

## 手機版

- **iPhone**：只提供原始碼，沒有可以直接安裝的檔案。要有 Mac 和 Xcode，自己編譯裝到自己的手機，做法在 [ios/README.md](ios/README.md)。
- **Android**：沒有。

## 常見問題

**按了快捷鍵沒反應？** 可能被別的程式佔用，小桌會改用備用的快捷鍵，系統匣選單第一項會寫目前是哪一個。

**說「沒有聽到」？** 到 Windows 設定 → 隱私權與安全性 → 麥克風，允許桌面應用程式使用。

**聲音很機械，或唸不出中文？** 內建語音要先裝好：Windows 設定 → 時間與語言 → 語音 → 新增「中文（繁體，台灣）」。

**語音辨識很慢？** Whisper 在 CPU 上跑，舊電腦要等幾秒。可以把 `localModel` 改成 `Xenova/whisper-base`，快一點但比較不準。

**金鑰測試失敗？** 確認金鑰完整、帳戶有餘額，也確認選對供應商。

**可以商用嗎？** 本專案程式碼是 MIT，可以；但不要打開「Hey Jarvis」喚醒詞，那個模型限非商業使用。

## 移除

1. Windows 設定 → 應用程式 → 已安裝的應用程式，移除「小桌助理」和「小桌桌面版」（可能會留下空的程式資料夾，可以直接刪）。
2. 你的資料不會自動刪掉。不要了就自己刪 `%USERPROFILE%\.xiaozhuo`（設定、金鑰、記憶、對話、模型）和 `%APPDATA%\XiaoZhuo Desktop`（桌面版）。
3. 到供應商後台把那把 API 金鑰停用。

## 開發

```powershell
cd assistant
npm ci
npm test
npm run dist     # 建立安裝檔，先執行一次 node ../packaging/licenses.mjs . ../packaging/third-party-assistant.txt
```

資料夾：`assistant/` 主程式、`desktop/` 桌面版、`ios/` iPhone 版、`packaging/` 打包和授權清單。

## 授權

程式碼用 [MIT](LICENSE)。第三方套件和模型見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
