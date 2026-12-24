# XiaoZhuo 的滑鼠鍵盤小幫手：從標準輸入一行一個指令，做完回一行 OK／ERR。
# 只用 Windows 內建的 user32，不需要另外安裝東西。座標是實體像素。
# 平常用 bg-input.cs 的背景做法（b 開頭的指令，不動游標、不搶焦點）；click／drag／scroll／key／text 是真的動滑鼠鍵盤，只當退路。
# 每個欄位都轉成數字或查表後才使用，不會把收到的文字當成指令執行。
$src = @"
using System;
using System.Runtime.InteropServices;
public static class JIn {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public INPUTUNION u; }

  static void Key(ushort vk, ushort scan, uint flags) {
    INPUT[] one = new INPUT[1];
    one[0].type = 1;
    one[0].u.ki.wVk = vk; one[0].u.ki.wScan = scan; one[0].u.ki.dwFlags = flags;
    SendInput(1, one, Marshal.SizeOf(typeof(INPUT)));
  }

  // 直接把文字當成鍵盤輸入送出去（Unicode），不經過剪貼簿，也不受輸入法影響。
  // fg 不是 0：打字途中前景視窗換掉就停，不會打到別的視窗。回傳有沒有打完。
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  public static bool TypeText(string text, long fg) {
    foreach (char c in text) {
      if (fg != 0 && GetAncestor(GetForegroundWindow(), 2).ToInt64() != fg) return false;
      if (c == '\r') continue;
      if (c == '\n') { Key(0x0D, 0, 0); Key(0x0D, 0, 2); }
      else if (c == '\t') { Key(0x09, 0, 0); Key(0x09, 0, 2); }
      else { Key(0, c, 4); Key(0, c, 4 | 2); }
      System.Threading.Thread.Sleep(4);
    }
    return true;
  }
}
"@
Add-Type -TypeDefinition $src
[void][JIn]::SetProcessDpiAwarenessContext([IntPtr](-4))
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -Path (Join-Path $PSScriptRoot 'bg-input.cs') -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Core
[JBg]::OwnerPid = [uint32](Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
function Get-Cursor { $p = New-Object JIn+POINT; [void][JIn]::GetCursorPos([ref]$p); $p }
# Move the real cursor back, unless the user has already taken it somewhere else.
function Restore-Cursor($was, $x, $y) {
  Start-Sleep -Milliseconds 60
  $n = Get-Cursor
  if ([Math]::Abs($n.X - $x) + [Math]::Abs($n.Y - $y) -le 6) { [void][JIn]::SetCursorPos($was.X, $was.Y) }
}
# An elevated window in front makes Windows silently drop our input: never press a button unless the cursor really arrived.
function Move-Cursor($x, $y) {
  [void][JIn]::SetCursorPos($x, $y)
  $n = Get-Cursor
  if ([Math]::Abs($n.X - $x) + [Math]::Abs($n.Y - $y) -gt 6) { throw 'INPUT_BLOCKED' }
}
function Assert-Window($x, $y, $root) { if ($root -and [JBg]::Hit($x, $y) -ne [long]$root) { throw 'WINDOW_CHANGED' } }
$Z = [UIntPtr]::Zero
$DOWN = @{ left = 0x0002; right = 0x0008; middle = 0x0020 }
$UP = @{ left = 0x0004; right = 0x0010; middle = 0x0040 }

[Console]::Out.WriteLine('READY')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $a = $line.Trim().Split(' ')
  $out = 'OK'
  try {
    switch ($a[0]) {
      'pos' {
        $p = New-Object JIn+POINT
        [void][JIn]::GetCursorPos([ref]$p)
        $out = "OK $($p.X) $($p.Y)"
      }
      'wins' { $out = 'OK ' + [JBg]::Wins() }
      'hit' { $out = 'OK ' + [JBg]::Hit([int]$a[1], [int]$a[2]) }
      'bclick' { $out = [JBg]::Click([int]$a[1], [int]$a[2], $a[3], [int]$a[4], [int]$a[5], [long]$a[6]) }
      'bscroll' { $out = [JBg]::Scroll([int]$a[1], [int]$a[2], [int]$a[3], [long]$a[4]) }
      'btext' { $out = [JBg]::Text([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($a[1])), $false, $false) }
      'bsecret' { $out = [JBg]::Text([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($a[1])), $true, ($a[2] -eq '1')) }
      'bkey' { $out = [JBg]::Keys([int[]]@($a[1].Split('+'))) }
      'bfocus' { $out = [JBg]::TargetFocus() }
      'bclear' { [JBg]::Clear() }
      'brelease' { [JBg]::Release() }
      'idle' { $out = 'OK ' + [JBg]::UserIdle() }
      'fg' { $out = 'OK ' + [JBg]::Fg() }
      'activate' { $out = if ([JBg]::Activate([long]$a[1])) { 'OK 1' } else { 'OK 0' } }
      'move' { [void][JIn]::SetCursorPos([int]$a[1], [int]$a[2]) }
      'click' {
        if (-not $DOWN.ContainsKey($a[3])) { throw 'unknown button' }
        Assert-Window ([int]$a[1]) ([int]$a[2]) $a[5]
        $was = Get-Cursor
        Move-Cursor ([int]$a[1]) ([int]$a[2])
        Start-Sleep -Milliseconds 80
        for ($i = 0; $i -lt [Math]::Min([int]$a[4], 3); $i++) {
          [JIn]::mouse_event($DOWN[$a[3]], 0, 0, 0, $Z)
          Start-Sleep -Milliseconds 30
          [JIn]::mouse_event($UP[$a[3]], 0, 0, 0, $Z)
          Start-Sleep -Milliseconds 70
        }
        if ($a[5]) { [JBg]::MarkOwn(); [JBg]::SetTarget([int]$a[1], [int]$a[2]); Restore-Cursor $was ([int]$a[1]) ([int]$a[2]) }
      }
      'drag' {
        $x1 = [int]$a[1]; $y1 = [int]$a[2]; $x2 = [int]$a[3]; $y2 = [int]$a[4]
        Assert-Window $x1 $y1 $a[5]
        $was = Get-Cursor; $px = $x1; $py = $y1
        Move-Cursor $x1 $y1
        Start-Sleep -Milliseconds 80
        [JIn]::mouse_event(0x0002, 0, 0, 0, $Z)
        try {
          for ($i = 1; $i -le 15; $i++) {
            $n = Get-Cursor
            if ([Math]::Abs($n.X - $px) + [Math]::Abs($n.Y - $py) -gt 40) { throw 'USER_MOVED' }
            $px = [int]($x1 + ($x2 - $x1) * $i / 15); $py = [int]($y1 + ($y2 - $y1) * $i / 15)
            [void][JIn]::SetCursorPos($px, $py)
            Start-Sleep -Milliseconds 15
          }
          Start-Sleep -Milliseconds 60
        } finally {
          [JIn]::mouse_event(0x0004, 0, 0, 0, $Z)
          [JBg]::MarkOwn()
        }
        if ($a[5]) { Restore-Cursor $was $x2 $y2 }
      }
      'scroll' {
        Assert-Window ([int]$a[1]) ([int]$a[2]) $a[4]
        $was = Get-Cursor
        Move-Cursor ([int]$a[1]) ([int]$a[2])
        Start-Sleep -Milliseconds 60
        [JIn]::mouse_event(0x0800, 0, 0, [int]$a[3] * 120, $Z)
        if ($a[4]) { Start-Sleep -Milliseconds 60; [JBg]::MarkOwn(); Restore-Cursor $was ([int]$a[1]) ([int]$a[2]) }
      }
      'key' {
        if ($a[2] -and [JBg]::Fg() -ne [long]$a[2]) { throw 'WINDOW_CHANGED' }
        $tick = [JBg]::LastInput()
        $vks = @($a[1].Split('+') | ForEach-Object { [byte][int]$_ })
        try {
          foreach ($vk in $vks) { [JIn]::keybd_event($vk, 0, 0, $Z); Start-Sleep -Milliseconds 20 }
        } finally {
          [array]::Reverse($vks)
          foreach ($vk in $vks) { [JIn]::keybd_event($vk, 0, 2, $Z); Start-Sleep -Milliseconds 20 }
          [JBg]::MarkOwn()
        }
        if ([JBg]::LastInput() -eq $tick) { throw 'INPUT_BLOCKED' }
      }
      'text' {
        # 文字用 base64（UTF-16LE）傳進來，不會被空白或換行切斷
        # a[2] = expected foreground window, a[3] = 1 means the focused element must be a password box at this moment
        if ($a[3] -eq '1') {
          $el = [System.Windows.Automation.AutomationElement]::FocusedElement
          if ($null -eq $el -or -not $el.Current.IsPassword) { throw 'NOT_PASSWORD' }
        }
        $fg = if ($a[2]) { [long]$a[2] } else { [long]0 }
        $tick = [JBg]::LastInput()
        $full = [JIn]::TypeText([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($a[1])), $fg)
        [JBg]::MarkOwn()
        if (-not $full) { throw 'WINDOW_CHANGED' }
        if ([JBg]::LastInput() -eq $tick) { throw 'INPUT_BLOCKED' }
      }
      'focus' {
        # 目前鍵盤焦點所在的元件（UI Automation）：是不是密碼框、是不是可以打字的輸入框。代填密碼前用來確認不會打到明文的地方。
        $el = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($null -eq $el) { $out = 'OK 0 0 none' }
        else {
          $c = $el.Current
          $pw = if ($c.IsPassword) { 1 } else { 0 }
          $ct = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
          $edit = if ($ct -eq 'Edit' -or $ct -eq 'Document' -or $ct -eq 'ComboBox') { 1 } else { 0 }
          $out = "OK $pw $edit $ct $($c.ProcessId)"
        }
      }
      default { $out = 'ERR unknown command' }
    }
  } catch {
    $out = 'ERR ' + ($_.Exception.Message -replace '\s+', ' ')
    if ($a[0] -eq 'bsecret' -or $a[3] -eq '1' -and $_.Exception.Message -notmatch '^(NOT_PASSWORD|WINDOW_CHANGED|INPUT_BLOCKED)$') { $out = 'ERR INPUT_FAILED' }
  }
  [Console]::Out.WriteLine($out)
}
