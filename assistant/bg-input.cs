// XiaoZhuo 的背景操作：不移動使用者的滑鼠游標、不搶鍵盤焦點，直接對目標視窗動作。input-helper.ps1 載入。
// 做法（2026-12-22 實測後定的）：
//   - Chromium／Electron：對視窗送滑鼠鍵盤訊息。先送一次 WM_ACTIVATE，讓它以為自己在前景，
//     不然它收到點擊會自己把視窗叫到最前面、搶走焦點。真正的前景視窗沒有變。
//   - 一般 Windows 視窗：也是先送訊息（UI Automation 會讓 WinForms 之類的程式跳到最前面），文字框用 EM_REPLACESEL（跨程序有效，插在游標處）。
//   - WPF、UWP、工作列這些不看訊息的：用 UI Automation。帳密一律用綁定在那個元件上的做法，不是「目前焦點」。
//   - 做不到就回 NEED 加原因，由 control.mjs 決定要不要改用實體滑鼠。
// 只能用 C# 5 的語法（Windows PowerShell 5.1 內建的編譯器）。任何錯誤訊息都不可以帶到要輸入的內容。
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class JBg {
  [DllImport("user32.dll", EntryPoint = "PostMessageW", SetLastError = true)] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", SetLastError = true)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr SendText(IntPtr h, uint m, IntPtr w, string l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h, PT p, uint f);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref PT p);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out PT p);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RC r);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int InternalGetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GUI g);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint c, uint t);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int k);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII i);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  [StructLayout(LayoutKind.Sequential)] struct PT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct RC { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct LII { public uint size; public uint time; }
  [StructLayout(LayoutKind.Sequential)] struct GUI { public int size; public int flags; public IntPtr active, focus, capture, menu, move, caret; public RC rc; }

  public static uint OwnerPid;                    // XiaoZhuo 主程式（它自己的視窗不算目標）
  static IntPtr tRoot, tLeaf;                     // 目標：背景操作的「游標」在哪個視窗
  static AutomationElement tEl;
  static bool tAll;                               // 剛按過 ctrl+a
  static IntPtr faked;                            // 被我們告知「你在前景」的 Chromium 視窗
  static uint ownInput;                           // 我們自己最後一次送出實體輸入的時間

  static string Cls(IntPtr h) { StringBuilder s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  static string Title(IntPtr h) { StringBuilder s = new StringBuilder(512); InternalGetWindowText(h, s, 512); return s.ToString(); }
  static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  static IntPtr Pack(int x, int y) { return (IntPtr)((y << 16) | (x & 0xffff)); }
  static bool Has(string s, string part) { return s.IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0; }
  static bool Chromium(IntPtr h) { return Cls(h).StartsWith("Chrome_"); }
  static bool EditClass(IntPtr h) { return Has(Cls(h), "edit") && !Chromium(h); }
  // 這些介面不看視窗訊息裡的座標（WPF、UWP、WinUI、工作列、桌面），送訊息沒有用
  static bool NoMessages(IntPtr h) {
    string c = Cls(h);
    return c.StartsWith("HwndWrapper") || c.StartsWith("Windows.UI.") || c.StartsWith("ApplicationFrame") || c.StartsWith("Microsoft.UI.")
      || c.StartsWith("Shell_") || c == "Progman" || c == "WorkerW" || c.StartsWith("XamlExplorer") || c.StartsWith("Xaml");
  }

  // 截圖裡看不到的、會被點穿的視窗都不算
  static bool Skip(IntPtr h) {
    if (!IsWindowVisible(h) || IsIconic(h)) return true;
    int ex = GetWindowLong(h, -20);
    if ((ex & 0x20) != 0 && (ex & 0x80000) != 0) return true;
    int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
    uint aff; return GetWindowDisplayAffinity(h, out aff) && aff == 0x11;
  }
  static bool Inside(IntPtr h, int x, int y) { RC r; return GetWindowRect(h, out r) && x >= r.L && x < r.R && y >= r.T && y < r.B; }

  // 由上到下的視窗清單：「前景;視窗,程序,左,上,右,下,標題base64;…」
  public static string Wins() {
    StringBuilder s = new StringBuilder(); s.Append(GetAncestor(GetForegroundWindow(), 2).ToInt64());
    int n = 0;
    for (IntPtr h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero && n < 2000; h = GetWindow(h, 2), n++) {
      if (Skip(h)) continue;
      RC r; if (!GetWindowRect(h, out r) || r.R <= r.L || r.B <= r.T) continue;
      s.Append(';').Append(h.ToInt64()).Append(',').Append(Pid(h)).Append(',').Append(r.L).Append(',').Append(r.T).Append(',').Append(r.R).Append(',').Append(r.B)
        .Append(',').Append(Convert.ToBase64String(Encoding.UTF8.GetBytes(Title(h))));
    }
    return s.ToString();
  }

  static IntPtr RootAt(int x, int y, out bool covered) {
    PT p; p.X = x; p.Y = y; covered = false;
    IntPtr h = GetAncestor(WindowFromPoint(p), 2);
    if (h != IntPtr.Zero && !Skip(h)) return h;
    covered = true;     // 上面蓋著 XiaoZhuo 自己的視窗：往下找
    for (h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2)) if (!Skip(h) && Inside(h, x, y)) return h;
    return IntPtr.Zero;
  }
  public static long Hit(int x, int y) { bool c; return RootAt(x, y, out c).ToInt64(); }

  static IntPtr LeafAt(IntPtr root, int x, int y, bool covered) {
    PT p; p.X = x; p.Y = y;
    if (!covered) { IntPtr w = WindowFromPoint(p); if (GetAncestor(w, 2) == root) return w; }
    IntPtr h = root;
    for (int i = 0; i < 20; i++) { PT c = p; ScreenToClient(h, ref c); IntPtr k = ChildWindowFromPointEx(h, c, 7); if (k == IntPtr.Zero || k == h) break; h = k; }
    return h;
  }

  // ── 使用者多久沒動（扣掉我們自己送的） ──
  public static uint LastInput() { LII i = new LII(); i.size = 8; GetLastInputInfo(ref i); return i.time; }
  public static void MarkOwn() { ownInput = LastInput(); }
  public static long UserIdle() {
    uint t = LastInput();
    if (ownInput != 0 && unchecked((int)(t - ownInput)) <= 0) return 3600000;   // 最後一次輸入是我們自己送的
    return unchecked((uint)Environment.TickCount - t);
  }

  // ── 前景 ──
  public static long Fg() { return GetAncestor(GetForegroundWindow(), 2).ToInt64(); }
  public static bool Activate(long hwnd) {
    IntPtr h = (IntPtr)hwnd; if (!IsWindow(h)) return false;
    if (Fg() == hwnd) return true;
    uint x; uint me = GetCurrentThreadId(), fg = GetWindowThreadProcessId(GetForegroundWindow(), out x);
    bool a = fg != 0 && fg != me && AttachThreadInput(me, fg, true);
    try { SetForegroundWindow(h); } finally { if (a) AttachThreadInput(me, fg, false); }
    for (int i = 0; i < 10; i++) { if (Fg() == hwnd) return true; Thread.Sleep(30); }
    return false;
  }
  static void Fake(IntPtr root, bool on) {
    IntPtr r; SendMessageTimeout(root, 0x86, (IntPtr)(on ? 1 : 0), IntPtr.Zero, 2, 1000, out r); SendMessageTimeout(root, 6, (IntPtr)(on ? 1 : 0), IntPtr.Zero, 2, 1000, out r);
  }
  // 不再操作時，把「你在前景」收回來（真的在前景就不用）
  public static void Release() {
    IntPtr f = faked; faked = IntPtr.Zero;
    if (f != IntPtr.Zero && IsWindow(f) && GetForegroundWindow() != f) Fake(f, false);
  }
  static void Ready(IntPtr root) {
    if (!Chromium(root)) { if (faked != IntPtr.Zero && Pid(root) != Pid(faked)) Release(); return; }
    // 選單、下拉清單這類小視窗不能被「啟用」，不然原本的視窗會以為失焦、把選單收掉
    if ((GetWindowLong(root, -20) & 0x08000000) != 0 || (GetWindow(root, 4) != IntPtr.Zero && GetWindow(root, 4) == faked)) return;
    if (faked != root) Release();
    if (GetForegroundWindow() == root) return;
    Fake(root, true); faked = root; Thread.Sleep(40);
  }

  static bool denied;
  static bool Post(IntPtr h, uint m, long w, IntPtr l) {
    bool ok = PostMessage(h, m, (IntPtr)w, l);
    if (!ok && Marshal.GetLastWin32Error() == 5) denied = true;
    return ok;
  }

  // UI Automation 可能卡住（例如按下去跳出對話框），另開執行緒做，最多等 ms。回傳 false = 沒等到。
  static bool Timed(int ms, Action fn) {
    Exception err = null;
    Thread t = new Thread(delegate() { try { fn(); } catch (Exception e) { err = e; } });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
    if (!t.Join(ms)) return false;
    if (err != null) throw new InvalidOperationException(err.GetType().Name);   // 只帶種類，不帶內容
    return true;
  }
  static AutomationElement At(IntPtr root, IntPtr leaf, int x, int y) {
    AutomationElement e = null;
    try {
      Timed(3000, delegate {
        AutomationElement k = AutomationElement.FromPoint(new System.Windows.Point(x, y));
        if (k != null && Chromium(leaf) && k.Current.ControlType == ControlType.Pane) { Thread.Sleep(800); k = AutomationElement.FromPoint(new System.Windows.Point(x, y)); }   // 第一次問，網頁的無障礙樹還沒建好
        uint pid = (uint)k.Current.ProcessId;
        if (pid == Pid(root) || pid == Pid(leaf) || NoMessages(root)) e = k;
        if (pid == OwnerPid && Pid(root) != OwnerPid) e = null;
      });
    } catch { }
    return e;
  }

  // UI Automation 點一下。回傳用了哪一種，或 null。
  static string UiaClick(AutomationElement e, int x, int y) {
    string how = null;
    bool back = Timed(4000, delegate {
      AutomationElement k = e; object o;
      for (int i = 0; i < 4 && k != null; i++) {
        ControlType c = k.Current.ControlType;
        if (c == ControlType.Window || c == ControlType.Document || c == ControlType.Pane) break;
        if (i > 0 && !k.Current.BoundingRectangle.Contains(x, y)) break;
        if (!k.Current.IsEnabled) break;
        if (c == ControlType.Edit) break;
        if (k.TryGetCurrentPattern(InvokePattern.Pattern, out o)) { how = "Invoke"; ((InvokePattern)o).Invoke(); return; }
        if (k.TryGetCurrentPattern(TogglePattern.Pattern, out o)) { how = "Toggle"; ((TogglePattern)o).Toggle(); return; }
        if (k.TryGetCurrentPattern(SelectionItemPattern.Pattern, out o)) { how = "SelectionItem"; ((SelectionItemPattern)o).Select(); return; }
        if (k.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out o)) {
          ExpandCollapsePattern p = (ExpandCollapsePattern)o; how = "ExpandCollapse";
          if (p.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) p.Expand(); else p.Collapse(); return;
        }
        k = TreeWalker.ControlViewWalker.GetParent(k);
      }
    });
    return how == null ? null : back ? how : how + "（已觸發，程式還沒回應）";
  }

  static string Need(string why) { return "NEED " + why; }
  // 是不是使用者自己切到目標視窗的（正在按滑鼠鍵而且游標在上面，或按著 Alt、Win 切視窗）
  static bool UserWent(IntPtr root) {
    if (UserIdle() > 400) return false;
    PT p; GetCursorPos(out p);
    if (((GetAsyncKeyState(1) | GetAsyncKeyState(2)) & 0x8001) != 0 && GetAncestor(WindowFromPoint(p), 2) == root) return true;
    return ((GetAsyncKeyState(18) | GetAsyncKeyState(91)) & 0x8000) != 0;
  }
  static string Guarded(IntPtr root, Func<string> fn) {
    long before = Fg(); denied = false;
    // 有些做法（UI Automation 填值、按按鈕）會讓目標程式自己跳到前面。動作期間一直看著，一跳就馬上把焦點還回去。
    bool stop = false; int gave = 0;
    Thread watch = new Thread(delegate() {
      while (!Volatile.Read(ref stop)) {
        if (gave < 5 && Fg() == root.ToInt64() && !UserWent(root)) { gave++; Activate(before); }
        Thread.Sleep(3);
      }
    });
    watch.IsBackground = true;
    if (before != root.ToInt64() && before != 0) watch.Start();
    string r;
    try { r = fn(); Thread.Sleep(150); } finally { Volatile.Write(ref stop, true); }
    if (watch.IsAlive) watch.Join(1000);
    if (denied) return "ERR 這個視窗是用系統管理員權限開的，Windows 不讓 XiaoZhuo 操作它（實體滑鼠也一樣）。";
    if (before != root.ToInt64() && Fg() == root.ToInt64() && !UserWent(root)) r += " +搶焦點"; else if (gave > 0) r += " +還焦點";
    return r;
  }

  // 點擊。level 0 = 視窗訊息優先，1 = UI Automation。expect = 截圖時那個位置的視窗。
  public static string Click(int x, int y, string button, int count, int level, long expect) {
    bool covered; IntPtr root = RootAt(x, y, out covered);
    if (root.ToInt64() != expect || root == IntPtr.Zero) return "ERR 目標視窗在點擊前換掉了，請重新看螢幕。";
    if (!IsWindowEnabled(root)) return "ERR 這個視窗被它自己的對話框擋住了，先處理那個對話框。";
    IntPtr leaf = LeafAt(root, x, y, covered);
    return Guarded(root, delegate {
      bool left = button == "left";
      IntPtr nc; int hit = 1;
      if (SendMessageTimeout(root, 0x84, IntPtr.Zero, Pack(x, y), 2, 1000, out nc) != IntPtr.Zero) hit = (short)nc.ToInt64();
      if (left && count == 1 && !NoMessages(root) && (hit == 8 || hit == 9 || hit == 20)) {
        Post(root, 0x112, hit == 8 ? 0xF020 : hit == 20 ? 0xF060 : (GetWindowLong(root, -16) & 0x1000000) != 0 ? 0xF120 : 0xF030, IntPtr.Zero);
        return "OK 視窗按鈕";
      }
      Ready(root);
      AutomationElement el = covered ? null : At(root, leaf, x, y);
      tRoot = root; tLeaf = leaf; tEl = el; tAll = false;
      for (int step = level; step < 2; step++) {
        if (step == 1 || NoMessages(leaf) || NoMessages(root)) {
          if (!left || count != 1 || el == null) continue;
          string how = null;
          try { how = UiaClick(el, x, y); } catch { }
          if (how != null) return "OK UIA " + how;
          if (el != null && NoMessages(leaf)) {   // WPF 等的輸入框：不用點，記住它就能填
            object o; bool edit = false; try { edit = el.Current.ControlType == ControlType.Edit && el.TryGetCurrentPattern(ValuePattern.Pattern, out o); } catch { }
            if (edit && level == 0) return "OK 選定輸入框";
          }
        } else {
          if (hit != 1) continue;
          PT c; c.X = x; c.Y = y; ScreenToClient(leaf, ref c); IntPtr l = Pack(c.X, c.Y);
          uint d = left ? 0x201u : button == "right" ? 0x204u : 0x207u; int mk = left ? 1 : button == "right" ? 2 : 16;
          if (!Post(leaf, 0x200, 0, l)) return Need("視窗不收訊息");
          Thread.Sleep(30);
          // 連點要一口氣送完：中間停頓的話，真的游標不在那裡，視窗會插進「滑鼠離開」，就不算連點了
          for (int i = 0; i < count; i++) { Post(leaf, i == 1 ? d + 2 : d, mk, l); if (count == 1) Thread.Sleep(30); Post(leaf, d + 1, 0, l); }
          Thread.Sleep(40);
          return "OK 視窗訊息";
        }
      }
      return Need(!left || count != 1 ? "這種程式不收背景的右鍵或連點" : "這個位置沒有可以直接觸發的元件");
    });
  }

  // 這個位置能捲動的元件目前捲到百分之幾；不知道回 -1
  static double Percent(AutomationElement e) {
    double r = -1;
    if (e != null) try { Timed(1500, delegate {
      AutomationElement k = e; object o;
      for (int i = 0; i < 8 && k != null; i++) {
        if (k.TryGetCurrentPattern(ScrollPattern.Pattern, out o) && ((ScrollPattern)o).Current.VerticallyScrollable) { r = ((ScrollPattern)o).Current.VerticalScrollPercent; return; }
        k = TreeWalker.ControlViewWalker.GetParent(k);
      }
    }); } catch { r = -1; }
    return r;
  }
  public static string Scroll(int x, int y, int n, long expect) {
    bool covered; IntPtr root = RootAt(x, y, out covered);
    if (root.ToInt64() != expect || root == IntPtr.Zero) return "ERR 目標視窗在捲動前換掉了，請重新看螢幕。";
    IntPtr leaf = LeafAt(root, x, y, covered);
    return Guarded(root, delegate {
      bool post = !NoMessages(leaf) && !NoMessages(root);
      AutomationElement at = Chromium(leaf) || covered ? null : At(root, leaf, x, y);
      double p0 = post ? Percent(at) : -1;
      if (post) {
        Ready(root);
        for (int i = 0; i < Math.Abs(n); i++) { if (!Post(leaf, 0x20A, (long)((n > 0 ? 120 : -120) << 16), Pack(x, y))) return Need("視窗不收訊息"); Thread.Sleep(15); }
        if (p0 < 0) return "OK 視窗訊息";
        for (int i = 0; i < 5; i++) { Thread.Sleep(60); if (Percent(at) != p0) return "OK 視窗訊息"; }
        // 知道捲到哪、送了訊息卻沒動：改用 UI Automation
      }
      if (at != null) {
        AutomationElement e = at; bool done = false, edge = false, back = true;
        try {
          back = Timed(6000, delegate {
            for (int i = 0; i < 8 && e != null; i++) {
              object o;
              if (e.TryGetCurrentPattern(ScrollPattern.Pattern, out o)) {
                ScrollPattern p = (ScrollPattern)o;
                if (p.Current.VerticallyScrollable) {
                  double was = p.Current.VerticalScrollPercent;
                  if (n > 0 ? was <= 0 : was >= 100) { edge = true; return; }
                  // 一格大約捲可見範圍的六分之一；一次設到位，反應慢的程式也不會卡很久
                  double view = Math.Max(1, Math.Min(99, p.Current.VerticalViewSize)), to = was - n * view / 6 / (100 - view) * 100;
                  done = true; p.SetScrollPercent(ScrollPattern.NoScroll, Math.Max(0, Math.Min(100, to))); return;
                }
              }
              e = TreeWalker.ControlViewWalker.GetParent(e);
            }
          });
        } catch { }
        if (edge) return "OK 已經到底了";
        if (done) return back ? "OK UIA Scroll" : "OK UIA Scroll（已觸發，程式還沒回應）";
      }
      return Need("這個位置沒有可以直接捲動的元件");
    });
  }

  // ── 目標輸入框 ──
  // 點到的不一定就是拿到焦點的那個（例如點標籤、按 Tab 之後），所以打字前重新找目標視窗裡有焦點的元件。
  static AutomationElement Resolve() {
    if (tRoot == IntPtr.Zero || !IsWindow(tRoot)) return null;
    AutomationElement found = null;
    try {
      Timed(3000, delegate {
        if (tEl != null) { try { if (tEl.Current.ControlType == ControlType.Edit && (tEl.Current.HasKeyboardFocus || NoMessages(tLeaf))) { found = tEl; return; } } catch { tEl = null; } }
        if (Chromium(tLeaf)) {
          AutomationElement k = AutomationElement.FromHandle(tRoot);
          for (int i = 0; i < 4 && k != null; i++) {   // Document 本身也算有焦點，要往裡面找到最深的
            AutomationElement d = k.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.HasKeyboardFocusProperty, true));
            if (d == null) break; found = d; k = d;
          }
        } else {
          IntPtr f = FocusOf(tRoot); if (f != IntPtr.Zero && f != tRoot) { tLeaf = f; found = AutomationElement.FromHandle(f); }
        }
      });
    } catch { }
    if (found != null) tEl = found;
    return tEl;
  }
  static IntPtr FocusOf(IntPtr root) {
    uint pid; GUI g = new GUI(); g.size = Marshal.SizeOf(typeof(GUI));
    uint tid = GetWindowThreadProcessId(tLeaf != IntPtr.Zero && IsWindow(tLeaf) ? tLeaf : root, out pid);
    return GetGUIThreadInfo(tid, ref g) && g.focus != IntPtr.Zero && GetAncestor(g.focus, 2) == root ? g.focus : IntPtr.Zero;
  }
  public static void Clear() { tRoot = tLeaf = IntPtr.Zero; tEl = null; tAll = false; Release(); }
  // 實體滑鼠點過的地方也記成目標，之後打字一樣先試背景做法
  public static void SetTarget(int x, int y) { bool c; IntPtr r = RootAt(x, y, out c); if (faked != r) Release(); tRoot = r; tLeaf = LeafAt(r, x, y, c); tEl = c ? null : At(r, tLeaf, x, y); tAll = false; }
  static string Describe(AutomationElement el) {
    string r = "OK 0 0 none";
    if (el != null) try { Timed(3000, delegate {
      string t = el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "");
      r = "OK " + (el.Current.IsPassword ? 1 : 0) + " " + (t == "Edit" || t == "Document" || t == "ComboBox" ? 1 : 0) + " " + t + " " + el.Current.ProcessId;
    }); } catch { r = "OK 0 0 none"; }
    return r;
  }
  public static string TargetFocus() { return Describe(Resolve()); }

  static string Enc(string s) { return s.Replace("\r\n", "\n").Replace("\r", "\n"); }
  // 讀欄位現在的內容；讀不到回 null。
  static string Read(AutomationElement e) {
    string v = null;
    try { Timed(2000, delegate { object o; if (e.TryGetCurrentPattern(ValuePattern.Pattern, out o)) v = Enc(((ValuePattern)o).Current.Value ?? ""); }); } catch { }
    return v;
  }

  // 打字到目標輸入框。secret：只換掉整個欄位、只能走綁定在那個元件上的做法；mustPw：送出的那一刻還要是密碼框。
  public static string Text(string text, bool secret, bool mustPw) {
    if (tRoot == IntPtr.Zero || !IsWindow(tRoot)) return "ERR 要打字的視窗已經不在了，請重新看螢幕、點一下輸入框。";
    if (!IsWindowEnabled(tRoot)) return "ERR 這個視窗被它自己的對話框擋住了，先處理那個對話框。";
    text = Enc(text);
    return Guarded(tRoot, delegate {
      Ready(tRoot);
      AutomationElement el = Resolve();
      if (el == null) return secret ? "ERR 找不到輸入框，沒有輸入。" : NoMessages(tLeaf) ? Need("找不到輸入框") : Chars(text, null);
      bool pw = false, edit = false, enabled = true;
      Timed(2000, delegate { pw = el.Current.IsPassword; edit = el.Current.ControlType == ControlType.Edit || el.Current.ControlType == ControlType.ComboBox; enabled = el.Current.IsEnabled; });
      if (!enabled) return "ERR 這個輸入框目前不能輸入。";
      if (secret && mustPw && !pw) return "ERR 目標不是密碼框，沒有輸入。";
      if (secret && !edit) return "ERR 目標不是輸入框，沒有輸入。";
      if (!secret && pw) return "ERR 這是密碼框，不能用一般打字；密碼請用 type_credential。";

      if (EditClass(tLeaf)) {
        int st = GetWindowLong(tLeaf, -16);
        if ((st & 0x800) != 0) return "ERR 這個輸入框是唯讀的。";
        IntPtr r; bool multi = (st & 4) != 0;
        if (secret) SendMessageTimeout(tLeaf, 0xB1, IntPtr.Zero, (IntPtr)(-1), 2, 2000, out r);
        if (!multi && text.IndexOf('\n') >= 0 || text.IndexOf('\t') >= 0) return secret ? "ERR 內容有換行，沒有輸入。" : Chars(text, null);
        if (SendText(tLeaf, 0xC2, (IntPtr)1, text.Replace("\n", "\r\n"), 2, 5000, out r) == IntPtr.Zero) return Need("輸入框沒有回應");
        tAll = false; return "OK 文字框訊息";
      }

      // 網頁：輸入框有焦點就一個字一個字送，照游標位置插入，也不會搶焦點。帳密不走這條（要綁定在那個元件上）。
      if (!secret && Chromium(tLeaf) && edit) {
        bool here = false; Timed(1000, delegate { here = el.Current.HasKeyboardFocus; });
        if (here) { string r = Chars(text, el); if (!r.StartsWith("NEED")) return r; }
      }
      object o = null; bool ro = true;
      Timed(2000, delegate { if (el.TryGetCurrentPattern(ValuePattern.Pattern, out o)) ro = ((ValuePattern)o).Current.IsReadOnly; });
      string old = pw ? "" : Read(el);
      if (edit && o != null && !ro && text.IndexOf('\t') < 0 && (secret || tAll || old == "" || NoMessages(tLeaf))) {
        string want = (secret || tAll ? "" : old ?? "") + text, got = null;
        if (!Timed(5000, delegate {
          if (mustPw && !el.Current.IsPassword) throw new InvalidOperationException();
          ((ValuePattern)o).SetValue(want);
        })) return "ERR 輸入框沒有回應，不確定有沒有輸入進去，請看畫面確認。";
        if (pw) return "OK UIA Value";
        for (int i = 0; i < 8; i++) { got = Read(el); if (got == want) break; Thread.Sleep(60); }
        if (got == want) { tAll = false; return "OK UIA Value"; }
        if (secret) return "ERR 輸入框的內容跟要填的不一樣（網頁可能擋掉了），請看畫面確認。";
        if (got != old) return "OK UIA Value（網頁改過內容或格式，請看畫面確認）";
      }
      if (secret) return Need("這個輸入框不能在背景填入");
      if (NoMessages(tLeaf)) return Need("這個輸入框不能在背景輸入");
      return Chars(text, edit ? el : null);
    });
  }

  // 一個字一個字送訊息。check：送完確認內容真的有變。
  static string Chars(string text, AutomationElement check) {
    // 目標就是使用者正在用的視窗：他可能正在同一頁打字，等他停一下
    if (GetForegroundWindow() == tRoot && UserIdle() < 1500) return "ERR 使用者正在這個視窗裡操作，為了不跟他的輸入混在一起，這次沒有打字。";
    IntPtr h = Chromium(tLeaf) ? tLeaf : FocusOf(tRoot); if (h == IntPtr.Zero) h = tLeaf;
    string old = check == null ? null : Read(check);
    int n = 0;
    foreach (char c in text) {
      if (!IsWindow(h)) return "ERR 打到一半視窗關掉了。";
      if (c == '\n') { Thread.Sleep(30); Key(h, 13); Thread.Sleep(40); }
      else if (c == '\t') { Thread.Sleep(30); Key(h, 9); Thread.Sleep(60); if (!Chromium(tLeaf)) { h = FocusOf(tRoot); if (h == IntPtr.Zero) return "ERR 按 Tab 之後找不到下一個欄位。"; } }
      else if (!Post(h, 0x102, c, (IntPtr)1)) return Need("視窗不收訊息");
      if (++n % 25 == 0) Thread.Sleep(15);
    }
    tAll = false;
    if (check != null && old != null && text.Length > 0 && text.IndexOf('\t') < 0 && text.IndexOf('\n') < 0) {
      for (int i = 0; i < 10; i++) { Thread.Sleep(60); if (Read(check) != old) return "OK 視窗訊息"; }
      return Need("字沒有進到輸入框");
    }
    return "OK 視窗訊息";
  }
  static readonly HashSet<int> Ext = new HashSet<int> { 33, 34, 35, 36, 37, 38, 39, 40, 45, 46 };
  static bool Key(IntPtr h, int vk) {
    int l = 1 | ((int)MapVirtualKey((uint)vk, 0) << 16) | (Ext.Contains(vk) ? 1 << 24 : 0);
    bool ok = Post(h, 0x100, vk, (IntPtr)l); Thread.Sleep(25);
    return Post(h, 0x101, vk, (IntPtr)(l | unchecked((int)0xC0000000))) && ok;
  }

  // 按鍵：沒有修飾鍵的直接送訊息；ctrl+a 用選取的方式做；其他組合鍵背景做不到（程式看的是真的鍵盤狀態）。
  public static string Keys(int[] vks) {
    if (tRoot == IntPtr.Zero || !IsWindow(tRoot)) return "ERR 剛才操作的視窗已經不在了，請重新看螢幕、點一下要操作的地方。";
    if (!IsWindowEnabled(tRoot)) return "ERR 這個視窗被它自己的對話框擋住了，先處理那個對話框。";
    return Guarded(tRoot, delegate {
      Ready(tRoot);
      if (vks.Length == 2 && vks[0] == 17 && vks[1] == 65) {
        AutomationElement el = Resolve(); IntPtr r;
        if (EditClass(tLeaf)) { SendMessageTimeout(tLeaf, 0xB1, IntPtr.Zero, (IntPtr)(-1), 2, 2000, out r); return "OK 全選"; }
        bool ok = false;
        try { Timed(2000, delegate {
          object o; if (el != null && el.Current.ControlType == ControlType.Edit && el.TryGetCurrentPattern(TextPattern.Pattern, out o)) { ((TextPattern)o).DocumentRange.Select(); ok = true; }
        }); } catch { ok = false; }
        if (ok) { tAll = true; return "OK UIA 全選"; }
        return Need("這裡不能在背景全選");
      }
      if (vks.Length != 1) return Need("組合鍵要用真的鍵盤");
      if (NoMessages(tLeaf) || NoMessages(tRoot)) return Need("這種程式不收背景按鍵");
      if (GetForegroundWindow() == tRoot && UserIdle() < 1500) return "ERR 使用者正在這個視窗裡操作，這次沒有按鍵。";
      IntPtr h = Chromium(tLeaf) ? tLeaf : FocusOf(tRoot); if (h == IntPtr.Zero) h = tLeaf;
      int vk = vks[0]; tAll = false;
      if (!Key(h, vk)) return Need("視窗不收訊息");
      if (vk == 9) { Thread.Sleep(80); tEl = null; if (!Chromium(tLeaf)) { h = FocusOf(tRoot); if (h != IntPtr.Zero) tLeaf = h; } }
      return "OK 視窗訊息";
    });
  }
}
