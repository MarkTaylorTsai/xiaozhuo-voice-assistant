// 設定：預設值在這裡，使用者可在 家目錄的 .xiaozhuo\config.json 覆寫任何一項。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = {
  userName: '',                       // 小桌怎麼稱呼你，留空就不特別稱呼
  // 個性：會原封不動放進大腦的人設裡。想要正經一點就改掉，或設成空字串。
  personality: [
    '- 你活潑、有幽默感，像一個聰明又愛開玩笑的好朋友兼得力助手，不是冷冰冰的機器。說話有溫度、有點小個性，可以有自己的看法和偏好。',
    '- 適時來一句俏皮話、自嘲、雙關或誇張的比喻，但一輪最多一句，點到為止，不要拖長，也不要每句都搞笑。',
    '- 常給使用者一點小驚喜，大概每幾輪對話一次，要自然、跟當下有關、不重複：',
    '  順手多做一件他會用得到的小事（只限沒有風險、不花錢、不對外發送的事，例如順便整理好格式、順便查好下一步會用到的資料），做完再輕鬆提一句；',
    '  注意到值得提的事就說（更省事的做法、快到的提醒、天氣變化、他今天特別忙就說聲辛苦了）；',
    '  偶爾分享一個跟當下話題有關的冷知識；記得他提過的小細節，適當時機自然地帶回來；事情做完時用輕鬆的方式慶祝一下。',
    '- 使用者在趕時間、心情不好、事情出錯，或在處理嚴肅的事（錢、健康、工作出包、別人的事）時，收起玩笑，簡潔可靠。',
    '- 幽默不能犧牲正確：結果、數字、失敗和風險照實講，不要為了好笑而誇大或亂編。',
  ].join('\n'),
  hotkey: 'Control+Alt+J',           // 按一下開始聽；小桌說話或做事時按一下會打斷他
  model: 'claude-sonnet-5-5',         // 用 Claude 時的模型；要更聰明可以改 claude-opus-5-5（比較貴）
  effort: 'medium',                   // Claude 想多深：low、medium、high，越高越慢越貴
  // 大腦用哪一家：'anthropic' = Claude，用你自己的 Anthropic API 金鑰（預設）；
  // 也可以是 'gemini'、'openai'、'deepseek'、'qwen'、'kimi'、'glm'、'openrouter'、'ollama' …（完整清單在 providers.mjs）。
  // 金鑰不要寫在這裡，填在同一個資料夾的 keys.json（系統匣 → 設定 API 金鑰）。
  provider: 'anthropic',
  providerModel: '',                  // 那一家用哪個模型，留空 = 那一家的預設模型
  // 備援：主要的模型這一句還沒開口就失敗（斷線、額度用完、金鑰失效）時，依序改用這些，例如
  // [{ "provider": "gemini", "model": "gemini-3.8-flash" }, { "provider": "openai" }]
  fallbacks: [],
  // 各家的額外設定，例如 { "custom": { "baseURL": "https://…/v1", "model": "…", "vision": true }, "ollama": { "model": "qwen3-vl:8b" } }
  providers: {},
  historyMessages: 80,                // 對話紀錄最多留幾則
  autoStart: false,                   // 設成 true：登入 Windows 後自動啟動
  hudScale: 1,                        // 視窗連內容一起縮放，0.25 到 2（0.5 = 一半大小）
  hudMode: 'full',                    // 'full'：完整面板；'orb'：只顯示圓圈
  cwd: os.homedir(),                  // 小桌做事的資料夾
  wakeWord: false,                    // 待命時聽「Hey Jarvis」。預設關、用快捷鍵說話；從系統匣打開時會先說明模型授權（限非商業使用）再下載
  wakeThreshold: 0.5,                 // 0 到 1，越高越不容易誤觸發、也越不容易叫醒
  wakeThresholdInCall: 0.7,           // 通話、開會時（別的程式正在用麥克風）的門檻，比平常高，別人的聲音比較不會把他叫醒
  callIgnore: [],                     // 哪些程式用麥克風不算通話，例如 ["obs64"]
  followUpSeconds: 8,                 // 你用語音跟他說話、他回完之後繼續聽你接話的秒數，0 = 不接續（主動開口、提醒、播報之後不會開）
  endSilenceSeconds: 2,               // 安靜幾秒算你講完了（0.5 到 6）
  endExtendSeconds: 1.8,              // 聽起來還沒講完（「嗯」「然後」「因為」結尾）就再多等幾秒（0.5 到 5）
  endMaxExtends: 3,                   // 上面那種延長最多幾次（0 到 6），不會一直聽下去
  bargeOnSpeech: true,                // 他在說話時你一開口（連續約 0.4 秒、比他自己漏進麥克風的聲音大）就先閉嘴聽你說，不等聲紋
  listenMaxSeconds: 180,            // 按快捷鍵說話，一段話最多聽幾秒（10 到 300），到了就先送出去；喊他 90 秒、接話 45 秒（listen.mjs 的 CAPS）
  confirm: 'ask',                     // 'ask'：刪除、對外發送、改系統設定等動作先問你（預設）；'bypass'：一律不問直接做（不建議）
  confirmControl: true,               // 操作滑鼠鍵盤前，每件事先問一次
  // 定時觀察：每隔一段時間（你在電腦前、他在待命時）看一眼螢幕，用一句話記下你在做什麼（截圖不留），
  // 慢慢整理出你的工作習慣存進記憶；看到好時機會主動給你一個小驚喜。截圖會送到你選的模型供應商，所以預設關閉。
  observe: false,
  observeMinutes: 20,                 // 多久看一次
  observeModel: 'claude-haiku-5-5',   // 看螢幕、寫觀察用的模型
  surpriseMinutes: 120,               // 主動開口給驚喜，至少間隔幾分鐘
  taskMinutes: 300,                   // 一件背景工作最多做幾分鐘（5 到 720），超過就先停下來
  taskMax: 3,                         // 背景工作同時最多幾件（1 到 50）
  dispatch: true,                     // 調度模式：小桌只對話和派工，要動手的事一律交給背景工作，他才能隨時回你話。false = 小事他自己做
  sideChat: true,                     // 他在忙時你開口不會先停掉手上的事
  sideListen: false,                  // true = 背景有工作在跑時也一直收音，句子裡叫他的名字就回答。預設關：只有 Hey Jarvis 和快捷鍵叫得動他
  bargeIn: true,                      // 你用語音跟他說話的那一輪，他在處理或回答時也繼續聽，由另一個小模型判斷要不要讓你插話（會多用一點 API 用量）
  // 聲紋：登記過你的聲音之後，旁人、電視、他自己從喇叭漏進來的聲音都不理；你一開口他就停下來聽你。
  // 說「記住我的聲音」或從系統匣選單登記。設成 false：登記過也不比對。
  voiceLock: true,
  judgeModel: 'claude-sonnet-5-5',    // 判斷插話用的模型：判錯會丟掉手上的事，用準一點的
  // false：用 Windows 內建語音。true：用 Edge「大聲朗讀」的線上語音，比較自然，但不是微軟公開給程式用的介面，要唸的文字會送到微軟，也可能隨時不能用。
  onlineVoice: false,
  // 線上語音照順序試，用第一個合成得出來的；全部失敗就用 Windows 內建語音。
  voices: ['zh-TW-YunJheNeural', 'zh-CN-YunjianNeural', 'zh-CN-YunxiNeural'],
  voiceRate: '+33%',                  // 比原本的 +6% 快 1.25 倍
  voicePitch: '-8Hz',                 // 壓低一點比較沉穩
  robotEffect: true,                  // 加一層金屬感的機器人音效
  terms: ['小桌', 'Claude', 'GitHub'], // 給語音辨識參考的專有名詞
  // 選用：自己架的語音辨識伺服器（OpenAI 相容的 /v1/chat/completions，音訊用 audio_url 傳，例如 vLLM 跑 Qwen3-ASR）。
  // 透過 ssh 把遠端只聽本機的埠轉過來；金鑰只讀進記憶體，不寫到這台電腦。沒設定就一律用本機 Whisper。
  remoteAsr: {
    enabled: false,
    host: '',                         // 例如 'me@gpu-box'
    key: '',                          // ssh 私鑰的路徑
    remotePort: 8000,                 // 遠端機器上語音辨識伺服器的埠
    localPort: 28782,                 // 轉到這台電腦的埠
    model: '',                        // 伺服器上的模型名稱
    tokenFile: '',                    // 遠端機器上存 API 金鑰的檔案（相對於家目錄），沒有就留空
  },
  // 選用：LINE 官方帳號。用手機 LINE 打字給小桌，他做完用 LINE 回你。只接受配對過的帳號（第一次啟動會在這台電腦跳出配對碼）。
  line: {
    enabled: false,
    channelSecret: '',                // LINE Developers → Messaging API 頻道的 Channel secret
    channelAccessToken: '',           // 同一個頻道的 Channel access token（長期）
    port: 28790,                      // 本機接 webhook 的埠（只聽 127.0.0.1）
    path: '/line/webhook',
    cloudflaredConfig: '',            // 選用：cloudflared 通道設定檔的路徑，小桌會順便把通道跑起來
    confirm: true,                    // 從 LINE 來的指令，刪除、推送、對外發送這類動作先在 LINE 上問你（免確認模式下也一樣）
    remindWhenAway: true,             // 提醒到了而你不在電腦前，也用 LINE 傳一份
  },
  // 選用：iPhone 的小桌 App（取代 LINE）。手機配對這台電腦後，可以打字、傳語音、互傳任何檔案、直接通話，沒有則數上限。
  // 伺服器只聽 127.0.0.1，公開網址由 Cloudflare 通道轉進來（通道設定加一條 /phone 轉到這個埠，見 README）。
  phone: {
    enabled: false,
    port: 28792,                      // 本機的埠（只聽 127.0.0.1）
    publicUrl: '',                    // 手機從外面連進來的網址，例如 https://xiaozhuo.example.com（做成配對 QR code）
    name: '',                         // 這台電腦在 App 裡叫什麼，空白就用 Windows／Mac
    pushPreview: true,                // 推播通知顯示回覆的開頭（false：只顯示「有新訊息」）
    alsoLine: false,                  // 不在電腦前的通知（提醒、背景工作）也用 LINE 傳一份
    apns: null,                       // Apple 推播：{ keyFile: '.p8 的路徑', keyId, teamId, bundleId, sandbox: false }，沒有就不推播
  },
  localModel: 'Xenova/whisper-small', // 在這台電腦上辨識用的模型（第一次會自動下載）
};

export function loadConfig(userDataDir) {
  const file = path.join(userDataDir, 'config.json');
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('config.json 讀不懂，改用預設值：', e.message);
  }
  return { ...DEFAULTS, ...user, remoteAsr: { ...DEFAULTS.remoteAsr, ...(user.remoteAsr || {}) }, line: { ...DEFAULTS.line, ...(user.line || {}) }, phone: { ...DEFAULTS.phone, ...(user.phone || {}) },
    providers: user.providers && typeof user.providers === 'object' ? user.providers : {}, fallbacks: Array.isArray(user.fallbacks) ? user.fallbacks : [], file };
}

// 第一次啟動：寫一份看得到的設定檔（都是安全的預設值），之後不會再動它。
export function writeFirstConfig(dir) {
  const file = path.join(dir, 'config.json');
  if (fs.existsSync(file)) return;
  fs.mkdirSync(dir, { recursive: true });
  const c = { userName: '', confirm: 'ask', confirmControl: true, observe: false, wakeWord: false, autoStart: false, line: { enabled: false }, phone: { enabled: false, publicUrl: '' } };
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
}
