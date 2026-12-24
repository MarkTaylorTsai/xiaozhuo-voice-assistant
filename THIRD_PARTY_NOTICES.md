# 第三方授權

本專案的程式碼是 MIT。下面是用到的別人的東西。安裝檔裡的套件授權全文在 `packaging/third-party-assistant.txt` 和 `packaging/third-party-desktop.txt`（安裝後在程式資料夾的 `third-party-licenses.txt`）。

## 附在安裝檔裡的

| 項目 | 授權 | 說明 |
|---|---|---|
| [Electron](https://github.com/electron/electron) 43.8.10 | MIT | 內含 Chromium、Node.js、FFmpeg 等，全文在安裝資料夾的 `LICENSE.electron.txt` 和 `LICENSES.chromium.html`。FFmpeg（`ffmpeg.dll`，LGPL-2.1）是可以替換的獨立檔案，原始碼由 [Electron](https://github.com/electron/electron) 和 [Chromium](https://chromium.googlesource.com/chromium/third_party/ffmpeg) 提供 |
| [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript) | Apache-2.0 | 呼叫 Claude API。沒有附 Claude Code 或 Claude Agent SDK |
| [@huggingface/transformers](https://github.com/huggingface/transformers.js) | Apache-2.0 | 執行 Whisper |
| [onnxruntime](https://github.com/microsoft/onnxruntime) | MIT | 執行模型。沒有附 DirectML、dxcompiler、dxil |
| [msedge-tts](https://github.com/Migushthe2nd/MsEdgeTTS) | MIT | 只有你打開「線上語音」才會用到 |
| [opencc-js](https://github.com/nk2028/opencc-js) | MIT AND Apache-2.0 | 簡繁轉換 |
| [qrcode](https://github.com/soldair/node-qrcode)、[ws](https://github.com/websockets/ws)、[zod](https://github.com/colinhacks/zod) | MIT | |
| [jsQR](https://github.com/cozmo/jsQR) | Apache-2.0 | 桌面版掃配對碼 |
| 其他間接用到的套件 | MIT、ISC、BSD、Apache-2.0、CC0 | 見全文檔 |

安裝程式由 [electron-builder](https://github.com/electron-userland/electron-builder)（MIT）和 [NSIS](https://nsis.sourceforge.io/License)（zlib 等）產生。

原本會一起裝的圖片處理套件 `sharp`（帶有 LGPL 的 libvips）用不到，換成空殼，沒有附。

## 不附、使用時才從原作者下載的模型

| 模型 | 授權 | 什麼時候下載 |
|---|---|---|
| [Xenova/whisper-small](https://huggingface.co/Xenova/whisper-small)（OpenAI Whisper 轉檔） | Apache-2.0 | 第一次啟動 |
| [openWakeWord](https://github.com/dscripka/openWakeWord) 的 `hey_jarvis` 等三個模型 | **CC BY-NC-SA 4.0，只能非商業使用** | 你打開喚醒詞並同意之後 |
| [3D-Speaker CAM++](https://github.com/modelscope/3D-Speaker)（[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 轉檔） | Apache-2.0 | 你登記聲紋時 |

## 字型、圖示、聲音

- 字型：只用系統裡已經有的，沒有附任何字型檔。
- 圖示：本專案自己用幾何圖形畫的（`desktop/scripts/make-icons.js`），MIT。iPhone 版的介面圖示用 Apple 系統內建的 SF Symbols，沒有附檔案。
- 聲音：提示音是程式即時產生的，沒有附錄音。

## 商標

Claude 和 Anthropic 是 Anthropic, PBC 的商標。其他產品名稱屬於各自的擁有者。本專案和它們都沒有關係。
