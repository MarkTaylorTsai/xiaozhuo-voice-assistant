# 測試用的一般 Windows 視窗（background-control-test.mjs 開的）。狀態寫進 -State 指定的檔案。
param([string]$State, [int]$X = 100, [int]$Y = 100)
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.IO; using System.Text; using System.Windows.Forms;
public class TW : Form {
  int clicks, dbl; string right = "0"; string file;
  Button b = new Button(); CheckBox c = new CheckBox(); TextBox t = new TextBox(), p = new TextBox(), m = new TextBox(); ListBox l = new ListBox(); Panel d = new Panel();
  protected override bool ShowWithoutActivation { get { return true; } }
  static string J(string s) { return "\"" + Convert.ToBase64String(Encoding.UTF8.GetBytes(s)) + "\""; }
  string R(Control k) { Rectangle r = k.RectangleToScreen(k.ClientRectangle); return "[" + (r.X + r.Width / 2) + "," + (r.Y + r.Height / 2) + "]"; }
  public TW(string file, int x, int y) {
    this.file = file; Text = "XiaoZhuo 一般視窗測試"; StartPosition = FormStartPosition.Manual; Location = new Point(x, y); ClientSize = new Size(380, 330); TopMost = true;
    b.Text = "按鈕"; b.SetBounds(10, 10, 100, 30); b.Click += delegate { clicks++; b.Text = "按了" + clicks; };
    c.Text = "勾選"; c.SetBounds(130, 10, 90, 30);
    t.SetBounds(10, 50, 200, 25); p.SetBounds(10, 85, 200, 25); p.UseSystemPasswordChar = true;
    m.Multiline = true; m.ScrollBars = ScrollBars.Vertical; m.SetBounds(10, 120, 200, 80); StringBuilder s = new StringBuilder(); for (int i = 0; i < 80; i++) s.Append("第" + i + "行\r\n"); m.Text = s.ToString();
    for (int i = 0; i < 60; i++) l.Items.Add("項目 " + i); l.SetBounds(230, 50, 130, 150); l.DoubleClick += delegate { dbl++; };
    d.BackColor = Color.LightGray; d.BorderStyle = BorderStyle.FixedSingle; d.SetBounds(10, 215, 350, 100); d.MouseUp += delegate(object o, MouseEventArgs e) { if (e.Button == MouseButtons.Right) right = "1"; };
    Controls.AddRange(new Control[] { b, c, t, p, m, l, d });
    Timer k = new Timer(); k.Interval = 100; k.Tick += delegate {
      int top = m.GetCharIndexFromPosition(new Point(3, 3));
      string j = "{\"clicks\":" + clicks + ",\"dbl\":" + dbl + ",\"right\":" + right + ",\"chk\":" + (c.Checked ? 1 : 0) + ",\"text\":" + J(t.Text) + ",\"pwLen\":" + p.Text.Length + ",\"pw\":" + J(p.Text)
        + ",\"top\":" + m.GetLineFromCharIndex(top) + ",\"listTop\":" + l.TopIndex + ",\"sel\":" + l.SelectedIndex + ",\"active\":" + (Form.ActiveForm == this ? 1 : 0)
        + ",\"at\":{\"btn\":" + R(b) + ",\"chk\":" + R(c) + ",\"text\":" + R(t) + ",\"pw\":" + R(p) + ",\"multi\":" + R(m) + ",\"list\":" + R(l) + ",\"panel\":" + R(d) + "}}";
      try { File.WriteAllText(file, j); } catch { }
    }; k.Start();
  }
}
"@
[System.Windows.Forms.Application]::Run((New-Object TW($State, $X, $Y)))