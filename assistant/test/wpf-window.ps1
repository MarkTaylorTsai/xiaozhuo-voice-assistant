# 測試用的 WPF 視窗（background-control-test.mjs 開的）。狀態寫進 -State 指定的檔案。
param([string]$State, [double]$X = 100, [double]$Y = 100)
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
$w = [Windows.Markup.XamlReader]::Parse('<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" Title="XiaoZhuo WPF 測試" Width="340" Height="300" Topmost="True" ShowActivated="False"><StackPanel Margin="10"><Button x:Name="b" Height="30">按鈕</Button><TextBox x:Name="t" Height="28" Margin="0,8"/><PasswordBox x:Name="p" Height="28"/><ListBox x:Name="l" Height="110" Margin="0,8"/></StackPanel></Window>')
$w.Left = $X; $w.Top = $Y
$b = $w.FindName('b'); $t = $w.FindName('t'); $p = $w.FindName('p'); $l = $w.FindName('l')
0..60 | ForEach-Object { [void]$l.Items.Add("項目 $_") }
$script:n = 0; $b.Add_Click({ $script:n++ })
function Get-Mid($e) { $q = $e.PointToScreen((New-Object Windows.Point ($e.ActualWidth / 2), ($e.ActualHeight / 2))); , @([int]$q.X, [int]$q.Y) }
function Get-Scroll($e) { for ($i = 0; $i -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($e); $i++) { $c = [Windows.Media.VisualTreeHelper]::GetChild($e, $i); if ($c -is [Windows.Controls.ScrollViewer]) { return $c }; $r = Get-Scroll $c; if ($r) { return $r } } }
$k = New-Object Windows.Threading.DispatcherTimer; $k.Interval = [TimeSpan]::FromMilliseconds(150)
$k.Add_Tick({
  $e = { param($s) [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }
  $j = @{ clicks = $script:n; text = (& $e $t.Text); pw = (& $e $p.Password); listTop = [int](Get-Scroll $l).VerticalOffset; at = @{ btn = (Get-Mid $b); text = (Get-Mid $t); pw = (Get-Mid $p); list = (Get-Mid $l) } }
  try { [IO.File]::WriteAllText($State, (ConvertTo-Json $j -Depth 4)) } catch {}
})
$k.Start(); [void]$w.ShowDialog()