// 代填帳密的電腦端：接上保管庫（vault.mjs）、推播到手機、刪除前在手機上確認、系統匣選單。
// 小桌要帳密時送到配對過的小桌 App（對話裡的表單卡片 + 推播），這台電腦不會自動跳視窗。
// 填寫視窗只在使用者自己從系統匣「帳密保管庫」點開時才出現（例如在電腦前要更新某一筆）。
// 視窗是 Electron 自己的 BrowserWindow（不經過 PowerShell 或主控台，所以不會跳黑色視窗）；
// 開了 setContentProtection，小桌看螢幕時截不到你正在填的內容。
// 值從視窗經 IPC 直接交給保管庫加密，不寫進 log。
import path from 'node:path';
import { BrowserWindow, ipcMain } from 'electron';
import { Vault, CredRequests, credRoutes, describeResult, phoneReadiness, PROVIDERS } from './vault.mjs';
import { alertAll } from './phone-push.mjs';

// o：{ dataDir, here, control, cfg（config.json 的 credentials）,
//      phone（沒有就 null）, apns, extras（phone-extras，刪除確認用）, log, notify, brain()（主對話）,
//      onAnswered({ name, service, result, via, text })（小桌開的表單使用者回了：主程式叫小桌接著做；沒給就只記一筆給大腦） }
// config.json 的 credentials（都可以不寫）：requirePasswordField（預設 true）
export function startCredentials(o) {
  const { dataDir, here, control, log = () => {}, notify = () => {} } = o;
  const c = o.cfg || {};
  const vault = new Vault({ dir: dataDir, log });
  const requests = new CredRequests({ vault, log, file: path.join(vault.dir, 'requests.json') });
  const wins = new Map();       // webContents.id → { win, id }

  // 哪些配對過的手機 App 看得到帳密表單（舊版 App 看不到：不送表單，回「請先更新 App」，不退回電腦視窗）。
  const readiness = phoneReadiness({ file: path.join(vault.dir, 'phone-ready.json'), devices: () => o.phone?.devices, log });
  const markSeen = (dev) => readiness.markSeen(dev);
  const phoneStatus = () => readiness.status();
  const FROM_XIAOZHUO = new Set(['小桌', '背景工作']);    // 小桌自己開的表單（不是使用者從系統匣、手機按「更新」開的）

  const openWindow = (r) => {
    for (const w of wins.values()) if (w.id === r.id && !w.win.isDestroyed()) { w.win.show(); w.win.focus(); return; }
    const win = new BrowserWindow({
      width: 460, height: 560, title: '小桌需要登入：' + r.service, autoHideMenuBar: true, alwaysOnTop: true, minimizable: true, maximizable: false,
      webPreferences: { preload: path.join(here, 'cred-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, devTools: false },
    });
    win.setContentProtection(true);
    const wc = win.webContents.id;
    wins.set(wc, { win, id: r.id });
    win.on('closed', () => wins.delete(wc));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadFile(path.join(here, 'web', 'cred.html'));
  };
  const closeWindows = (id) => { for (const w of [...wins.values()]) if (w.id === id && !w.win.isDestroyed()) w.win.close(); };

  // 視窗只能問、答「自己那一張」表單（看是哪個視窗送來的，不信任視窗傳來的編號）。
  const mine = (e) => wins.get(e.sender.id);
  ipcMain.handle('cred:get', (e) => {
    const w = mine(e);
    const r = w && requests.get(w.id);
    if (!r) return null;
    const p = requests.pub(r);
    return { name: p.name, service: p.service, fields: p.fields, thirdParty: p.thirdParty, reason: p.reason, update: p.update, phone: !!o.phone?.devices?.size };
  });
  ipcMain.handle('cred:answer', async (e, a) => {
    const w = mine(e);
    if (!w) return { ok: false, error: '這個視窗沒有對應的表單' };
    const action = String(a?.action || '');
    const values = {};
    if (action === 'save' && a.values && typeof a.values === 'object') for (const [k, v] of Object.entries(a.values)) if (typeof v === 'string') values[k] = v;
    const r = await requests.answer(w.id, { action, values, provider: a?.provider, via: 'desktop' });
    for (const k of Object.keys(values)) values[k] = '';
    if (!r.ok) return { ok: false, error: r.error };
    setTimeout(() => closeWindows(w.id), 900);
    return { ok: true };
  });

  const ctx = () => ({ phone: o.phone, apns: o.apns, log });
  const changed = () => { try { o.onChange?.(); } catch {} };
  // App 的對話卡片：表單多一張、填好、過期都通知一聲（事件裡沒有任何內容，App 自己再來拿 /phone/creds）。
  requests.on('change', () => { changed(); try { o.phone?.broadcast?.({ type: 'creds' }); } catch {} });
  const sweep = setInterval(() => requests.list(), 60000);     // 過期的表單準時收掉，卡片才會變成「逾時」
  sweep.unref?.();
  // 新表單：電腦上不跳視窗，只推播到手機（使用者自己從系統匣或手機開的就不用推播）。
  requests.on('request', (r) => {
    if (!FROM_XIAOZHUO.has(requests.get(r.id)?.source)) return;
    if (o.phone?.devices?.size) {
      alertAll(ctx(), { title: '要你填帳密：' + r.service.slice(0, 50), body: `小桌要登入 ${r.service}（${r.name}）。點一下直接到對話裡填，或選第三方登入、這次不要。`, kind: 'creds', id: r.id })
        .catch((e) => log('帳密表單推播失敗：' + e.message));
    }
  });
  requests.on('settled', ({ request: r, result, via, source }) => {
    closeWindows(r.id);
    const where = via === 'phone' ? '（從小桌 App）' : via === 'desktop' ? '（在電腦上）' : '';
    if (result.action !== 'expired') notify('小桌帳密保管庫', `${r.name}：${{ saved: '存好了', thirdparty: '改用 ' + (PROVIDERS[result.provider] || '') + ' 登入', declined: '這次不登入' }[result.action] || result.action}${where}`);
    if (result.action === 'expired' || !FROM_XIAOZHUO.has(source)) return;
    // request_credential 早就回去了（不等表單）：把結果交給主程式，叫小桌接著做。
    const text = `帳密表單 ${r.name}（${r.service}）使用者回了${where}：${describeResult(r.name, result)}`;
    try {
      if (o.onAnswered) o.onAnswered({ name: r.name, service: r.service, result, via, source, text });
      else o.brain?.()?.note(text);
    } catch (e) { log('帳密表單結果轉告失敗：' + e.message); }
  });

  // 刪除：一律送到手機「待你決定」，使用者按同意才刪。
  const askDelete = async (name, reason = '', from = '小桌') => {
    const x = vault.get(name);
    if (!x) return { sent: false, why: '沒有存過 ' + name };
    if (!o.extras || !o.phone?.devices?.size) return { sent: false, why: '沒有配對的手機，沒辦法在手機上確認' };
    o.extras.consent({ question: `刪除帳密 ${x.name}（${x.service}）？`, detail: `刪掉保管庫裡的 ${x.name}，之後要登入 ${x.service} 得重新填`, source: from === 'tray' ? '電腦系統匣' : '小桌', what: reason || '小桌要刪掉一筆存好的帳密' },
      async ({ yes }) => {
        if (!yes) { log(`帳密保管庫：${x.name} 的刪除被拒絕`); return; }
        vault.remove(x.name);
        changed();
        notify('小桌帳密保管庫', `已經刪掉 ${x.name}`);
        try { o.brain?.()?.note(`使用者在手機上同意了，帳密 ${x.name} 已經刪掉`); } catch {}
      });
    return { sent: true };
  };

  const svc = {
    vault, requests, askDelete, phoneStatus,
    requirePasswordField: c.requirePasswordField !== false,
    typeSecret: (v) => { if (!control) throw new Error('這個環境不能操作鍵盤'); return control.typeSecret(v); },
    focus: () => control.focus(),
  };

  return {
    svc, vault, requests,
    routes: credRoutes({ vault, requests, onSeen: markSeen, deviceName: (id) => o.phone?.devices?.get(id)?.name || '', onDelete: (name) => { notify('小桌帳密保管庫', `已經從手機刪掉 ${name}`); changed(); } }),
    // 系統匣的「帳密保管庫」選單：只列名稱和服務，不列值。
    menu: () => {
      const list = vault.list();
      const open = requests.list();
      return [
        { label: list.length ? `已存 ${list.length} 筆（值都用 Windows DPAPI 加密）` : '還沒有存任何帳密', enabled: false },
        ...open.map((r) => ({ label: `等你填：${r.name}（打開表單）`, click: () => openWindow(r) })),
        ...list.map((x) => ({ label: `${x.name}（${x.service.slice(0, 30)}）${x.thirdParty ? '・用 ' + PROVIDERS[x.thirdParty] + ' 登入' : ''}`, submenu: [
          { label: '更新（重新填）', click: () => { const r = requests.create({ name: x.name, service: x.service, fields: x.fields.length ? x.fields.map((f) => f.key) : undefined, thirdParty: ['google', 'apple'], update: true, source: '系統匣' }); openWindow(requests.pub(r)); } },
          { label: '刪除（到手機上確認）', click: async () => { const r = await askDelete(x.name, '從電腦系統匣要求刪除', 'tray'); notify('小桌帳密保管庫', r.sent ? `已經送到手機，按同意才會刪掉 ${x.name}` : '沒送出去：' + r.why); } },
        ] })),
      ];
    },
    // 還沒填的表單留著（requests.json），重開後卡片還在。
    stop: () => { clearInterval(sweep); for (const w of wins.values()) try { w.win.close(); } catch {} },
  };
}
