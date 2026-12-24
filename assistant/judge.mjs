// 插話判斷：小桌正在做事或說話時聽到有人說話，交給一個又小又快的模型判斷要怎麼處理。
// 每一句問一次，沒有任何工具，只回一個詞。
import { askOnce } from './ask.mjs';
import { ApiError } from './llm.mjs';

export const ACTIONS = ['STOP', 'CUT_IN', 'LATER', 'IGNORE', 'SAY'];

const SYSTEM = `你是語音助理小桌的「插話判斷員」。小桌正在處理事情或正在說話時，麥克風聽到了一句話（已經轉成文字，可能有錯字）。
你要判斷這句話該怎麼處理，只能回覆下面其中一個詞，不要寫任何其他字（只有 SAY 後面要接回答）：

STOP：使用者要小桌停下來、別說了、安靜、算了、不用了。
CUT_IN：使用者在對小桌說話，而且要他立刻改變正在做的事：糾正他（「不對」「不是那個」「我是說…」）、改需求、補上會讓目前這件事做法不同的資訊、或是很急的新要求。
LATER：使用者在對小桌說話，但不需要打斷目前的事：另一個獨立的要求或問題、「順便也幫我…」、閒聊。等小桌這一輪做完再處理。
IGNORE：不是對小桌說的或沒有意義：旁人聊天、講電話、電視或影片的聲音、小桌自己聲音的回音（內容跟小桌正在說的話很像）、只有「嗯」「喔」「對對」之類的附和、不完整的片段。

SAY：<回答>：只有題目附了「目前的狀態」時才能用。使用者在問小桌的進度、現在在做什麼、做到哪裡、做好了沒，或是在確認他聽不聽得到、還在不在。只根據題目給的狀態，用一兩句口語的台灣繁體中文直接回答，寫在「SAY：」後面，不要條列、不要符號。小桌手上的事不會停。狀態裡沒有的事不要編；要查東西、要動手才答得出來的，選 LATER。

判斷原則：
- 使用者有叫「小桌」或內容明顯在回應小桌正在說的話，就是在對他說。對小桌剛說的內容有反應（評論、驚訝、懷疑、抱怨、罵他笨、反問他）也是在對他說：要他改做法選 CUT_IN，其他選 LATER，不要選 IGNORE。
- CUT_IN 只用在「跟小桌正在做的這件事直接相關」的糾正或改變。跟目前工作無關的話，就算句子裡有「你」、是問句，也不是 CUT_IN：有叫小桌或明顯在交代小桌做事的選 LATER，其他（例如問「你晚餐要吃什麼」「你明天有空嗎」這種人跟人之間的話）選 IGNORE。
- 小桌正在說話時，使用者要他別講這個、換個講法、講短一點、改講別的（「不用介紹了，講重點就好」）→ CUT_IN，不要自己用 SAY 回答。SAY 只用來回答進度和「還在不在」。
- 打斷的代價很高（正在做的事會停掉），寧可選 LATER，小桌做完還是會看到這句話。
- 拿不準是不是對小桌說的，選 IGNORE。拿不準要不要打斷，選 LATER。

例子（小桌正在整理會議記錄）：
「不對，是上週的」→ CUT_IN；「報告改存成 Word」→ CUT_IN；「停，不用了」→ STOP；
「對了，順便提醒我五點開會」→ LATER；「小桌等一下幫我查天氣」→ LATER；
「欸你晚餐要吃什麼？」→ IGNORE；「喂，我晚點回你電話」→ IGNORE；「嗯嗯」→ IGNORE。
（小桌正在說明管理員和業務的權限）「好像都是全能的耶」→ LATER；「你不是很笨嗎？」→ LATER；「不是這個頁面啦」→ CUT_IN。
- 題目寫了「聲紋確認是使用者本人」時：除非明顯是在跟別人講話或講電話，不然就是對小桌說的，不要選 IGNORE。
- 每一題都是獨立的，只看這一題給的資料。`;

export function parseAction(text) {
  const m = String(text || '').toUpperCase().match(/STOP|CUT_IN|CUT IN|LATER|IGNORE/);
  return m ? m[0].replace(' ', '_') : 'IGNORE';
}

// 判斷員的回覆 → { action, say }。SAY 要有內容才算。
export function parseReply(text) {
  const m = String(text || '').match(/^\s*SAY\s*[：:]\s*([\s\S]+)/i);
  const say = m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return say ? { action: 'SAY', say } : { action: parseAction(text), say: '' };
}

export class Judge {
  constructor(cfg, log = () => {}, ask = askOnce) {
    this.cfg = cfg;
    this.log = log;
    this.askOnce = ask;
    this.chain = Promise.resolve();
  }

  // ctx = { doing, saying, lastUser, heard } → 'STOP' | 'CUT_IN' | 'LATER' | 'IGNORE'
  decide(ctx) { return this.decideFull(ctx).then((r) => (r.action === 'SAY' ? 'LATER' : r.action)); }

  // 有附 status（目前的狀態）時，判斷員可以直接回答進度：→ { action, say }
  decideFull(ctx) {
    const job = this.chain.then(() => this.ask(ctx)).then((r) => {
      const b = checkStop(r.action, ctx.heard);
      if (b !== r.action) this.log(r.action === 'SAY' ? `插話判斷想直接回答，但「${ctx.heard}」是要他改做法，改成打斷` : `插話判斷說要停，但「${ctx.heard}」裡沒有要他停的字，改成等一下再看`);
      return { ...r, action: b };
    });
    this.chain = job.catch(() => {});
    return job;
  }

  async ask({ doing = '', saying = '', lastUser = '', heard = '', earlier = [], status = '', mine = false, viaLine = false }) {
    const prompt = `小桌現在的狀態：${doing || '處理中'}
使用者上一句交代小桌的話：${lastUser || '（沒有）'}
小桌最近說出口的話：${saying || '（還沒開口）'}
${earlier.length ? '在這之前聽到、還沒處理的話：' + earlier.map((h) => '「' + h.text + '」').join('') + '\n' : ''}剛才聽到的話：「${heard}」
${status ? '目前的狀態：\n' + status + '\n' : ''}${mine ? '聲紋確認是使用者本人說的。\n' : ''}${viaLine ? '這句話不是麥克風聽到的，是使用者本人用手機 LINE 傳給小桌的訊息，一定是對小桌說的，不要選 IGNORE。新的要求或另一件事選 LATER；只有要小桌停下或更改「他自己手上這件事」才選 STOP 或 CUT_IN，要更改背景工作的內容選 LATER。SAY 的回答會變成 LINE 文字訊息。\n' : ''}回覆 STOP、CUT_IN、LATER${status ? '、IGNORE，或「SAY：」加上回答' : ' 或 IGNORE'}。`;
    try { return parseReply(await this.askOnce({ cfg: this.cfg, model: this.cfg.judgeModel, system: SYSTEM, content: prompt, timeoutMs: 15000 })); }
    catch (e) {
      if (e instanceof ApiError && e.auth) this.onLogin?.();
      this.log('插話判斷沒有結果，當作略過：' + e.message);
      return { action: 'IGNORE', say: '' };
    }
  }
}

// 停下來會把正在做的事丟掉，代價最高。小模型偶爾會把旁人的話判成要停，所以句子裡完全沒有
// 要他停、安靜、算了這類字眼時，改成 LATER：不打斷，做完之後大腦還是會看到這句話。
const STOP_WORDS = /停|別[說講吵唸念做了]|不[用要必]了?|安靜|閉嘴|算了|夠了|好了|先這樣|取消|暫停|噓|stop|shut|quiet|cancel|enough/i;
const CHANGE_WORDS = /(不用|不要|別)再?(講|說|介紹|唸|念|解釋)|換個|[講說]短|[講說]重點|改[成講說用]/;
// SAY 只用來回答進度和「還在不在」。附了目前狀態時，判斷員偶爾會把旁人聊天（「晚餐要吃什麼」）也直接回答，
// 句子裡沒有問進度／在不在的字眼就不讓它開口：有叫小桌的等一下再處理，其他不理。
const PROGRESS_WORDS = /進度|做到|做好|做完|好了[沒嗎嘛]|完成|在做|在幹|在忙|做什麼|弄好|弄完|多久|還要|還在|在嗎|在不在|聽得到|聽到|聽見|狀況|狀態|怎麼樣了|怎樣了|結果|哪裡了|幾件|幾個/;
const NAMED_WORDS = /hey ?jarvis|小桌(?!子)|小卓|小濁|曉桌|小捉|小啄|小琢|小拙|xiao ?zhuo/i;
export function checkStop(action, heard) {
  if (action === 'SAY' && CHANGE_WORDS.test(String(heard || ''))) return 'CUT_IN';   // 「不用介紹了，改…」：不是問進度，是要他改做法
  if (action === 'SAY' && !PROGRESS_WORDS.test(String(heard || ''))) return NAMED_WORDS.test(String(heard || '').replace(/\s+/g, '')) ? 'LATER' : 'IGNORE';
  return action === 'STOP' && !STOP_WORDS.test(String(heard || '')) ? 'LATER' : action;
}

// 他忙完之後，把忙的時候聽到的話交給大腦（附上判斷員的看法）。
const VERDICT = { LATER: '判斷員覺得是對你說的，等你做完再處理', IGNORE: '判斷員覺得不是對你說的', CUT_IN: '判斷員覺得是對你說的', STOP: '判斷員覺得是叫你停' };
export const verdictText = (v) => VERDICT[v] || '還沒判斷';
export function overheardPrompt(items) {
  return `你剛才忙的時候，麥克風還聽到下面這些話（語音辨識的結果，旁邊是插話判斷員的看法，判斷員可能判斷錯）：
${items.map((h, i) => `${i + 1}.「${h.text}」（${h.saying ? `聽到時你正在說「${h.saying.slice(0, 60)}」；` : h.doing ? `聽到時你正在${h.doing.replace(/^正在/, '')}；` : ''}${verdictText(h.verdict)}）`).join('\n')}
這些話是你在回應使用者的時候聽到的，使用者多半就在旁邊聽你講話，所以預設是他對你說的（插嘴、評論、抱怨、罵你、反問、補充都算），要回應；聽不太懂的話就簡短問他剛才說什麼。只有明顯是旁人或別的聲音（講電話、跟別人聊跟你無關的事、電視影片）才不算。全部都不是對你說的，整個回覆只寫「〔略過〕」。`;
}

// 聽到的是不是小桌自己的聲音（喇叭的回音）：跟他最近說的話逐字比對，大部分的兩字組都出現過就算。
export function isEcho(heard, spoken) {
  const norm = (s) => String(s || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  const h = norm(heard), s = norm(spoken);
  if (!h || !s) return false;
  if (h.length <= 3) return s.includes(h);
  let hit = 0, n = 0;
  for (let i = 0; i < h.length - 1; i++) { n++; if (s.includes(h.slice(i, i + 2))) hit++; }
  return hit / n >= 0.6;
}
