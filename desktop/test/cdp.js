// 驗收用的小工具：連到用 --remote-debugging-port 開的小桌桌面版，在畫面裡執行一段 JavaScript，印出結果。
// 用法：node test/cdp.js <埠> "<JavaScript 運算式>"
'use strict';
const WebSocket = require('ws');

(async () => {
  const [port, expr] = process.argv.slice(2);
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((p) => p.type === 'page' && /index\.html/.test(p.url));
  if (!page) throw new Error('找不到小桌的畫面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  if (expr.startsWith('shot:')) {                     // shot:<檔名>：把畫面存成 PNG
    ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
    const m = await new Promise((r) => ws.on('message', (d) => { const x = JSON.parse(d); if (x.id === 1) r(x); }));
    require('node:fs').writeFileSync(expr.slice(5), Buffer.from(m.result.data, 'base64'));
    ws.close();
    console.log('存好了', expr.slice(5));
    return;
  }
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  const msg = await new Promise((r) => ws.on('message', (d) => { const m = JSON.parse(d); if (m.id === 1) r(m); }));
  ws.close();
  const res = msg.result?.result;
  if (msg.result?.exceptionDetails) { console.error('錯誤：', msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text); process.exit(1); }
  console.log(typeof res?.value === 'string' ? res.value : JSON.stringify(res?.value, null, 1));
})().catch((e) => { console.error(e.message); process.exit(1); });
