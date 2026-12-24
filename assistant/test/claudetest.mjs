// Claude（Anthropic Messages API）那條路的測試：用假的伺服器，不連網、不花錢。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ApiBrain } from '../api-brain.mjs';
import { askOnce } from '../ask.mjs';
import { toClaude } from '../anthropic.mjs';
import { loadConfig } from '../config.mjs';
import { brainChain, loadKeys, saveKey, setKeyCipher } from '../providers.mjs';
import { Judge } from '../judge.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-test-'));
let passed = 0;
const t = async (name, fn) => { try { await fn(); passed++; console.log('通過  ' + name); } catch (e) { console.log('失敗  ' + name + '\n' + e.stack); process.exitCode = 1; } };

const reqs = [], script = [];
const server = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => { b += d; });
  req.on('end', () => { reqs.push({ url: req.url, headers: req.headers, body: b ? JSON.parse(b) : null }); (script.shift() || ((r) => { r.writeHead(500); r.end('{}'); }))(res); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port;
const reply = (blocks, stop = 'end_turn') => (res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    if (b.type === 'text') { ev('content_block_start', { index, content_block: { type: 'text', text: '' } }); ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } }); }
    else if (b.type === 'thinking') { ev('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } }); ev('content_block_delta', { index, delta: { type: 'signature_delta', signature: b.signature } }); }
    else { ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }); ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }); }
    ev('content_block_stop', { index });
  });
  ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  ev('message_stop', {});
  res.end();
};
const cfg = { ...loadConfig(path.join(dir, 'none')), cwd: dir, providers: { anthropic: { baseURL: url } } };
const target = brainChain(cfg, { keys: { anthropic: 'sk-ant-test' }, env: {} }).chain[0];
const run = (b, text) => new Promise((r) => { b.once('done', r); b.send(text); });

await t('預設就是 Claude API 金鑰；沒有金鑰時不會連線，回報要設定金鑰', async () => {
  assert.equal(loadConfig(path.join(dir, 'none')).provider, 'anthropic');
  const none = brainChain(cfg, { keys: {}, env: { ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'y' } }).chain[0];
  assert.equal(none.ok, false);
  const b = new ApiBrain(cfg, null, { role: 'worker', target: none }); b.start();
  const r = await run(b, '嗨');
  assert.equal(r.ok, false); assert.equal(r.login, true); assert.equal(reqs.length, 0);
});

await t('只送使用者填的 API 金鑰，環境裡的其他登入憑證不會用到', async () => {
  process.env.ANTHROPIC_AUTH_TOKEN = 'oauth-should-not-be-used';
  script.push(reply([{ type: 'text', text: '你好' }]));
  const b = new ApiBrain(cfg, null, { role: 'worker', target }); b.start();
  const r = await run(b, '嗨');
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  assert.equal(r.ok, true); assert.equal(r.result, '你好');
  const q = reqs.at(-1);
  assert.equal(q.url, '/v1/messages'); assert.equal(q.headers.authorization, 'Bearer sk-ant-test');
  assert.equal(q.body.model, 'claude-sonnet-5-5'); assert.equal(q.body.output_config.effort, 'medium');
  assert.ok(q.body.system.at(-1).cache_control);
});

await t('刪檔案：先問；不同意就沒刪，同意才刪。工具用到一半時思考內容原樣送回', async () => {
  for (const yes of [false, true]) {
    const f = path.join(dir, 'x.txt'); fs.writeFileSync(f, '1');
    const cmd = process.platform === 'win32' ? { name: 'PowerShell', input: { command: `Remove-Item '${f}'` } } : { name: 'Bash', input: { command: `rm '${f}'` } };
    script.push(reply([{ type: 'thinking', signature: 'SIG' }, { type: 'tool_use', id: 'tu1', ...cmd }], 'tool_use'), reply([{ type: 'text', text: '好了' }]), reply([{ type: 'text', text: '嗯' }]));
    const b = new ApiBrain(cfg, null, { role: 'worker', target }); let asked = 0;
    b.confirm = async () => { asked++; return yes; };
    b.start();
    await run(b, '刪掉 x.txt');
    assert.equal(asked, 1); assert.equal(fs.existsSync(f), !yes);
    const m = reqs.at(-1).body.messages;
    assert.equal(m[1].content[0].signature, 'SIG');
    assert.equal(m[2].content[0].type, 'tool_result'); assert.equal(m[2].content[0].tool_use_id, 'tu1');
    await run(b, '再來');                                     // 下一輪：舊的思考內容拿掉
    assert.ok(!JSON.stringify(reqs.at(-1).body.messages).includes('SIG'));
  }
});

await t('覆蓋已經有內容的檔案也先問；新檔案不用', async () => {
  const f = path.join(dir, 'old.txt'); fs.writeFileSync(f, '原本的');
  script.push(reply([{ type: 'tool_use', id: 'a', name: 'Write', input: { file_path: 'old.txt', content: '新' } }, { type: 'tool_use', id: 'b', name: 'Write', input: { file_path: 'new.txt', content: '新' } }], 'tool_use'), reply([{ type: 'text', text: '好' }]));
  const b = new ApiBrain(cfg, null, { role: 'worker', target }); let asked = 0; b.confirm = async () => { asked++; return false; }; b.start();
  await run(b, '寫');
  assert.equal(asked, 1); assert.equal(fs.readFileSync(f, 'utf8'), '原本的'); assert.equal(fs.readFileSync(path.join(dir, 'new.txt'), 'utf8'), '新');
});

await t('被截斷的工具參數不執行；金鑰被拒絕會回報', async () => {
  script.push(reply([{ type: 'tool_use', id: 'c', name: 'Write', input: { file_path: 'cut.txt', content: '一半' } }], 'max_tokens'), reply([{ type: 'text', text: '好' }]));
  const b = new ApiBrain(cfg, null, { role: 'worker', target }); b.start();
  await run(b, '寫');
  assert.ok(!fs.existsSync(path.join(dir, 'cut.txt')));
  script.push((res) => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'); });
  const r = await run(b, '嗨');
  assert.equal(r.login, true); assert.equal(r.ok, false);
});

await t('圖片、PDF 轉成 Claude 的格式', () => {
  const c = toClaude([{ role: 'system', content: 's' }, { role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'image_url', image_url: { url: 'data:application/pdf;base64,BBB' } }] }]);
  assert.deepEqual(c.messages[0].content.map((x) => x.type), ['text', 'image', 'document']);
});

await t('小工作（插話判斷）走同一把金鑰、用指定的模型', async () => {
  script.push(reply([{ type: 'text', text: 'STOP' }]));
  const j = new Judge(cfg, () => {}, (o) => askOnce({ ...o, cfg: { ...cfg, providers: { anthropic: { baseURL: url, apiKey: 'sk-ant-test' } } } }));
  assert.equal((await j.decideFull({ heard: '停' })).action, 'STOP');
  assert.equal(reqs.at(-1).body.model, cfg.judgeModel); assert.equal(reqs.at(-1).body.tools, undefined);
});

await t('金鑰加密存檔，檔案裡看不到明文', () => {
  setKeyCipher({ encrypt: (s) => Buffer.from(s).reverse().toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').reverse().toString() });
  saveKey(dir, 'anthropic', 'sk-ant-secret');
  assert.ok(!fs.readFileSync(path.join(dir, 'keys.json'), 'utf8').includes('sk-ant-secret'));
  assert.equal(loadKeys(dir).anthropic, 'sk-ant-secret');
});

server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(process.exitCode ? 'Claude 測試有失敗' : `Claude 測試 ${passed} 項全部通過`);
process.exit(process.exitCode || 0);
