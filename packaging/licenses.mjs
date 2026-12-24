// 產生第三方授權全文：node packaging/licenses.mjs <專案資料夾> <輸出檔>
// 只列會跟著安裝檔出去的套件（package-lock.json 裡不是 dev 的），從 node_modules 讀出版本、授權和授權檔全文。
import fs from 'node:fs';
import path from 'node:path';

const [dir, out] = process.argv.slice(2);
const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
const rows = [], missing = [];
for (const [key, p] of Object.entries(lock.packages)) {
  if (!key || p.dev || p.link) continue;
  const at = path.join(dir, key);
  if (!fs.existsSync(at)) continue;                       // 別的作業系統才會裝的
  const pkg = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8'));
  const lic = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type || (pkg.licenses || []).map((x) => x.type).join(' OR ') || '';
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || pkg.homepage || '';
  const files = fs.readdirSync(at).filter((f) => /^(licen[sc]e|copying|notice|third.?party)/i.test(f) && fs.statSync(path.join(at, f)).isFile());
  if (!lic) missing.push(key);
  rows.push({ name: pkg.name, version: pkg.version, lic, repo, texts: files.map((f) => `[${f}]\n` + fs.readFileSync(path.join(at, f), 'utf8').trim()) });
}
rows.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const seen = new Set(), uniq = rows.filter((r) => { const k = r.name + '@' + r.version; if (seen.has(k)) return false; seen.add(k); return true; });
fs.writeFileSync(out, `第三方套件授權全文（自動產生，共 ${uniq.length} 個）\nThird-party package licences (generated)\n\n`
  + uniq.map((r) => `${'='.repeat(78)}\n${r.name} ${r.version}\nLicense: ${r.lic || '?'}\n${r.repo}\n\n${r.texts.join('\n\n') || '（套件裡沒有附授權檔，授權以 package.json 的宣告為準）'}\n`).join('\n'));
const count = {}; for (const r of uniq) count[r.lic] = (count[r.lic] || 0) + 1;
console.log(uniq.length, count, missing.length ? '沒寫授權：' + missing : '', '沒附授權檔：', uniq.filter((r) => !r.texts.length).map((r) => `${r.name}(${r.lic})`).join(', '));
