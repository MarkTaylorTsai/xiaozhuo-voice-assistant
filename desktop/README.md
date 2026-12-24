# 小桌桌面版

用打字跟小桌助理聊天、傳檔案、看背景工作和待辦的桌面程式。它自己沒有 AI，要連到正在跑的小桌助理（`../assistant`）。怎麼連見上一層的 README。

```powershell
npm ci
npm start
npm test             # 需要旁邊的 ../assistant 已經 npm ci
npm run dist:win     # 先執行 node ../packaging/licenses.mjs . ../packaging/third-party-desktop.txt
```

Mac：`bash scripts/build-mac.sh`（ad hoc 簽章；公開版還沒在 Mac 上實際測過）。

配對用的私鑰在這台電腦產生，用作業系統加密保存在 `%APPDATA%\XiaoZhuo Desktop`；每個請求都會簽章。
