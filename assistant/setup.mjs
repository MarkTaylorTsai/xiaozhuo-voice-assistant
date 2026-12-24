// 設定 API 金鑰的視窗：選一家、貼上金鑰、測試、加密存起來。
// 金鑰只從這個視窗經 IPC 進主程式，用 Windows DPAPI（Electron safeStorage）加密後寫進資料夾的 keys.json，不寫進紀錄檔。
import path from 'node:path';
import { BrowserWindow, ipcMain, safeStorage, shell } from 'electron';
import { PROVIDERS, saveKey, setKeyCipher } from './providers.mjs';
import { claudeCheckKey } from './anthropic.mjs';
import { ApiError, joinUrl } from './llm.mjs';

export const LOGIN_WHY = '還沒有設定 API 金鑰，或金鑰不能用（右鍵系統匣的小桌圖示 → 設定 API 金鑰）';
export const LOGIN_SAY = '我還沒有可以用的 API 金鑰，所以現在沒辦法回答你。請右鍵系統匣的小桌圖示，選設定 API 金鑰，存好我就會自己恢復。';
const SHOWN = ['anthropic', 'openai', 'gemini', 'xai', 'groq', 'openrouter', 'mistral'].filter((id) => PROVIDERS[id]);

export function useOsEncryption() {
  if (!safeStorage.isEncryptionAvailable()) return;
  setKeyCipher({ encrypt: (s) => safeStorage.encryptString(s).toString('base64'), decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')) });
}

// 金鑰能不能用：只列模型，不花錢。回傳 '' = 可以；其他是給使用者看的原因。
export async function checkKey(id, key, cfg = {}, fetchImpl) {
  const base = cfg.providers?.[id]?.baseURL || PROVIDERS[id].baseURL;
  try {
    if (PROVIDERS[id].api === 'anthropic') await claudeCheckKey({ apiKey: key, baseURL: base }, fetchImpl);
    else {
      const r = await (fetchImpl || fetch)(joinUrl(base, 'models'), { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new ApiError(r.status, await r.text().catch(() => ''));
    }
    return '';
  } catch (e) {
    if (e.status === 401 || e.status === 403 || (e.status === 400 && /key/i.test(e.message))) return '這把金鑰被拒絕了，請確認有沒有複製完整、有沒有選對供應商。';
    return e.status ? `伺服器回應 HTTP ${e.status}，請稍後再試。` : '連不上伺服器，請檢查網路。';
  }
}

let win = null, ctx = null;
export function openSetup(o) {
  ctx = o;
  if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
  win = new BrowserWindow({ width: 520, height: 560, title: '小桌：設定 API 金鑰', autoHideMenuBar: true, maximizable: false,
    webPreferences: { preload: path.join(o.here, 'setup-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  win.setContentProtection(true);          // 看螢幕、錄影都截不到你正在貼的金鑰
  win.on('closed', () => { win = null; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(o.here, 'web', 'setup.html'));
}
const mine = (e) => win && !win.isDestroyed() && e.sender === win.webContents;

ipcMain.handle('setup:get', (e) => (mine(e) ? { current: ctx.cfg.provider, providers: SHOWN.map((id) => ({ id, name: PROVIDERS[id].name })) } : null));
ipcMain.handle('setup:link', (e, id) => { if (mine(e) && SHOWN.includes(id)) shell.openExternal(PROVIDERS[id].keyUrl); });
ipcMain.handle('setup:save', async (e, { id, key } = {}) => {
  if (!mine(e) || !SHOWN.includes(id)) return { ok: false, error: '選項不對' };
  key = String(key || '').trim();
  if (!/^[\x21-\x7e]{8,500}$/.test(key)) return { ok: false, error: '這看起來不像金鑰，請重新複製一次。' };
  const why = await checkKey(id, key, ctx.cfg);
  if (why) return { ok: false, error: why };
  try { saveKey(ctx.dataDir, id, key); } catch (err) { return { ok: false, error: '存不起來：' + err.message }; }
  if (ctx.cfg.provider !== id) { ctx.cfg.provider = id; ctx.cfg.providerModel = ''; ctx.saveSetting('provider', id); ctx.saveSetting('providerModel', ''); }
  ctx.log('API 金鑰：存好了（' + id + '）');
  ctx.onSaved();
  setTimeout(() => win?.close(), 1500);
  return { ok: true };
});
