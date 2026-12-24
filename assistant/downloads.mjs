// 選用的模型：不放在專案和安裝檔裡，使用者要用時才從原作者的網址下載，並核對 SHA-256。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const OWW = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/';
// openWakeWord 的現成模型：CC BY-NC-SA 4.0，只能非商業使用。
export const WAKE_FILES = [
  { file: 'melspectrogram.onnx', url: OWW + 'melspectrogram.onnx', sha256: 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f' },
  { file: 'embedding_model.onnx', url: OWW + 'embedding_model.onnx', sha256: '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f' },
  { file: 'hey_jarvis_v0.1.onnx', url: OWW + 'hey_jarvis_v0.1.onnx', sha256: '94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb' },
];
// 3D-Speaker CAM++：Apache-2.0，sherpa-onnx 轉檔。
export const VOICE_FILES = [{ file: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx', sha256: '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b' }];

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const good = (dir, m) => { try { return sha(fs.readFileSync(path.join(dir, m.file))) === m.sha256; } catch { return false; } };
export const haveModels = (dir, list) => list.every((m) => good(dir, m));

export async function fetchModels(dir, list, log = () => {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const m of list) {
    if (good(dir, m)) continue;
    log('下載 ' + m.file);
    const r = await fetch(m.url, { signal: AbortSignal.timeout(10 * 60000) });
    if (!r.ok) throw new Error(`${m.file} 下載失敗：HTTP ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    if (sha(b) !== m.sha256) throw new Error(`${m.file} 的內容跟預期不一樣，沒有存下來`);
    fs.writeFileSync(path.join(dir, m.file + '.tmp'), b);
    fs.renameSync(path.join(dir, m.file + '.tmp'), path.join(dir, m.file));
  }
}
