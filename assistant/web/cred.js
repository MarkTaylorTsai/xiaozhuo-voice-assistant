// 帳密表單：填好送出、選第三方登入、或這次不要。值只交給 preload 的 credForm.answer，不留在頁面以外的地方。
const $ = (id) => document.getElementById(id);
let busy = false;

function setBusy(on, text) {
  busy = on;
  for (const b of document.querySelectorAll('button')) b.disabled = on;
  $('msg').textContent = text || '';
}

async function send(a) {
  if (busy) return;
  setBusy(true, '送出中…');
  const r = await window.credForm.answer(a);
  if (r && r.ok) {
    for (const i of document.querySelectorAll('input')) i.value = '';
    setBusy(true, a.action === 'save' ? '✓ 存好了，小桌會接著登入。' : a.action === 'thirdparty' ? '✓ 好，小桌會改用第三方登入。' : '✓ 好，這次不登入。');
  } else setBusy(false, '✗ ' + ((r && r.error) || '沒送出去'));
}

async function main() {
  const r = await window.credForm.load();
  if (!r) { $('title').textContent = '這張表單已經處理過了'; $('form').hidden = true; $('decline').hidden = true; return; }
  document.title = '小桌需要登入：' + r.service;
  $('title').textContent = r.update ? '小桌要更新帳密' : '小桌需要登入';
  $('service').textContent = r.service;
  $('reason').textContent = r.reason || '';
  $('name').textContent = r.name;
  $('phone').textContent = r.phone ? '手機小桌 App 也可以填，哪邊先填都可以。' : '';
  const box = $('fields');
  r.fields.forEach((f, i) => {
    const l = document.createElement('label');
    l.textContent = f.label;
    l.htmlFor = 'f_' + f.key;
    const inp = document.createElement('input');
    inp.id = 'f_' + f.key;
    inp.name = f.key;
    inp.type = f.secret ? 'password' : 'text';
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    if (i === 0) inp.autofocus = true;
    box.append(l, inp);
  });
  if (r.thirdParty.length) {
    $('third').hidden = false;
    for (const p of r.thirdParty) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '用 ' + p.label + ' 登入';
      b.addEventListener('click', () => send({ action: 'thirdparty', provider: p.key }));
      $('providers').append(b);
    }
  }
  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const values = {};
    for (const f of r.fields) { const v = $('f_' + f.key).value; if (v) values[f.key] = v; }
    if (!Object.keys(values).length) { $('msg').textContent = '✗ 至少要填一個欄位'; return; }
    send({ action: 'save', values });
  });
  $('decline').addEventListener('click', () => send({ action: 'decline' }));
  const first = box.querySelector('input');
  if (first) first.focus();
}
main();
