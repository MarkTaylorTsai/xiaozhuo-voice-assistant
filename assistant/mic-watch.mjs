// 你是不是正在通話或開會：看有沒有「別的程式」正在收麥克風（mic-watch.ps1，問 Windows 音訊系統；只看誰在用，不碰聲音）。
// 讀不到（不是 Windows、程式起不來）就當作沒有在通話，跟以前一樣。
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';

export class MicWatch extends EventEmitter {
  // ownPids()：小桌自己的程序編號；ignore：不算通話的程式名稱（設定檔 callIgnore）；holdMs：別的程式放開麥克風多久後才算講完
  constructor({ here, ownPids = () => [], ignore = [], log = () => {}, holdMs = 10000, platform = process.platform, start = spawn }) {
    super();
    Object.assign(this, { here, ownPids, log, holdMs, platform, spawn: start });
    this.ignore = [/^electron$/i, /^xiaozhuo/i, ...ignore.map((s) => new RegExp('^' + String(s).replace(/\.exe$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i'))];
    this.apps = [];
    this.inCall = false;
    this.fails = 0;
  }
  start() {
    if (this.platform !== 'win32' || this.closed) return this;
    let p;
    try {
      p = this.child = this.spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.here, 'mic-watch.ps1'), '-ParentId', String(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) { this.retry(e.message); return this; }
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { const row = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (row) this.feed(row); }
    });
    p.on('error', (e) => this.retry(e.message));
    p.on('exit', (code) => this.retry('結束了（' + code + '）'));
    return this;
  }
  retry(why) {
    if (this.closed || this.timer) return;
    this.feed('[]');
    this.fails++;
    if (this.fails <= 3) this.log('通話偵測：' + why + '，等一下再試');
    this.timer = setTimeout(() => { this.timer = null; this.start(); }, Math.min(600000, 5000 * 2 ** Math.min(this.fails, 7)));
    this.timer.unref?.();
  }
  feed(row) {
    let list;
    try { list = JSON.parse(row); } catch { return; }
    const own = new Set(this.ownPids());
    this.apps = list.filter((a) => a?.pid && !own.has(a.pid) && !this.ignore.some((r) => r.test(a.name || ''))).map((a) => a.name);
    clearTimeout(this.off);
    if (this.apps.length) { if (!this.inCall) this.set(true); }
    else if (this.inCall) { this.off = setTimeout(() => this.set(false), this.holdMs); this.off.unref?.(); }
  }
  set(v) { this.inCall = v; this.log(v ? `通話中：${this.apps.join('、')} 正在用麥克風` : '通話結束：沒有別的程式在用麥克風了'); this.emit('change', v); }
  stop() { this.closed = true; clearTimeout(this.timer); clearTimeout(this.off); try { this.child?.kill(); } catch {} }
}
