// 跑全部測試：npm test。每一支都用暫存的家目錄，不會碰到你正在用的設定和資料。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIST = ['safety', 'unit', 'claudetest', 'providers', 'endpointtest', 'filestest', 'textfmttest', 'fronttest', 'phonetest', 'phonetaskstest', 'credtest', 'backgroundtest', 'listentest'];
const only = process.argv.slice(2);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaozhuo-tests-'));
let bad = 0;
for (const name of only.length ? only : LIST) {
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(process.execPath, [path.join(HERE, name + '.mjs')], { cwd: HERE, encoding: 'utf8', timeout: 400000, env });
  const lines = (r.stdout || '').trim().split('\n');
  console.log(`${r.status === 0 ? '通過' : '失敗'}  ${name}  ${lines.at(-1)}`);
  if (r.status !== 0) { bad++; console.log(lines.slice(-15).join('\n') + '\n' + (r.stderr || '').slice(-3000)); }
}
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
process.exit(bad ? 1 : 0);
