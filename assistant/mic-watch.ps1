# 看現在有哪些程式正在收麥克風（Windows 的音訊工作階段，跟音量混音程式看到的一樣），有變才印一行 JSON。
# 只看「誰在收音」，不碰聲音內容。mic-watch.mjs 會開著它；XiaoZhuo 結束（ParentId 不在了）它就自己結束。
# 不用隱私權設定裡的麥克風使用紀錄：這台電腦上那份紀錄不會更新，視訊會議中也看不到。
param([int]$ParentId = 0, [int]$EveryMs = 2500, [switch]$Once)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class MicSessions {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator {}
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection c); }
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { [PreserveSig] int GetCount(out int n); [PreserveSig] int Item(int i, out IMMDevice d); }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 { [PreserveSig] int a(); [PreserveSig] int b(); [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator e); }
  [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator { [PreserveSig] int GetCount(out int n); [PreserveSig] int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object s); }
  [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int s);
    [PreserveSig] int c1(); [PreserveSig] int c2(); [PreserveSig] int c3(); [PreserveSig] int c4(); [PreserveSig] int c5(); [PreserveSig] int c6(); [PreserveSig] int c7(); [PreserveSig] int c8();
    [PreserveSig] int d1(); [PreserveSig] int d2();
    [PreserveSig] int GetProcessId(out uint pid);
  }
  public static int[] Active() {
    var pids = new List<int>();
    var en = (IMMDeviceEnumerator)(object)new Enumerator();
    IMMDeviceCollection devs; if (en.EnumAudioEndpoints(1, 1, out devs) != 0) return pids.ToArray();   // 1 = 收音裝置、1 = 使用中
    int n; devs.GetCount(out n);
    for (int i = 0; i < n; i++) {
      IMMDevice d; if (devs.Item(i, out d) != 0) continue;
      var iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"); object o;
      if (d.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) continue;
      IAudioSessionEnumerator se; if (((IAudioSessionManager2)o).GetSessionEnumerator(out se) != 0) continue;
      int m; se.GetCount(out m);
      for (int k = 0; k < m; k++) {
        object s; if (se.GetSession(k, out s) != 0) continue;
        var c = s as IAudioSessionControl2; int st; uint pid;
        if (c == null || c.GetState(out st) != 0 || st != 1) continue;
        if (c.GetProcessId(out pid) >= 0 && pid != 0 && !pids.Contains((int)pid)) pids.Add((int)pid);
      }
    }
    return pids.ToArray();
  }
}
'@
$last = $null
while ($true) {
  if ($ParentId -and -not (Get-Process -Id $ParentId -ErrorAction SilentlyContinue)) { exit 0 }
  $rows = @([MicSessions]::Active() | Sort-Object | ForEach-Object {
    $p = Get-Process -Id $_ -ErrorAction SilentlyContinue
    if ($p) { '{"pid":' + $_ + ',"name":"' + ($p.ProcessName -replace '[\\"]', '') + '"}' }
  })
  $line = '[' + ($rows -join ',') + ']'
  if ($line -ne $last) { [Console]::Out.WriteLine($line); [Console]::Out.Flush(); $last = $line }
  if ($Once) { exit 0 }
  [GC]::Collect()
  Start-Sleep -Milliseconds $EveryMs
}
