// 新版 npm 預設不跑套件的安裝腳本，Electron 執行檔就不會下載：沒有的話在這裡補上。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(process.argv[2] || path.join(import.meta.dirname, '..'), 'node_modules', 'electron');   // 參數：專案資料夾（桌面版也用這支）
if (!fs.existsSync(path.join(dir, 'path.txt'))) execFileSync(process.execPath, [path.join(dir, 'install.js')], { stdio: 'inherit' });
