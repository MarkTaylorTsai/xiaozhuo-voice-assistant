// 修 electron-builder 25 安裝程式範本的一個錯：它從 Windows 配置的一小塊記憶體固定讀 16 KB，
// 有時會讀過頭，安裝程式一打開就當掉（0xC0000005）。改成只複製到字串結尾。
// 用法：node packaging/patch-nsis.mjs <專案資料夾>（npm run dist 會自動先跑）
import fs from 'node:fs';
import path from 'node:path';

const file = path.join(process.argv[2] || '.', 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'multiUser.nsh');
const bad = "System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'";
const good = "System::Call 'kernel32::lstrcpynW(w .s, p r2, i ${NSIS_MAX_STRLEN})'";
const s = fs.readFileSync(file, 'utf8');
if (s.includes(bad)) fs.writeFileSync(file, s.replace(bad, good));
else if (!s.includes(good)) throw new Error('electron-builder 的範本跟預期不一樣，先確認這個錯還在不在：' + file);
