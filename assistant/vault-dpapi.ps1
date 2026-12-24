# XiaoZhuo 帳密保管庫的加解密小幫手：用 Windows DPAPI（目前登入的使用者範圍）加密或解密。
# 標準輸入：一行 JSON {"op":"protect"|"unprotect","items":["<base64>",...]}；標準輸出：一行 JSON {"items":["<base64>",...]}。
# 只處理 base64，不會把內容寫進任何檔案或紀錄；出錯只回錯誤種類，不帶內容。
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $req = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $entropy = [Text.Encoding]::UTF8.GetBytes('xiaozhuo-credential-vault-v1')
  $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($b in @($req.items)) {
    $bytes = [Convert]::FromBase64String([string]$b)
    if ($req.op -eq 'protect') { $r = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, $scope) }
    elseif ($req.op -eq 'unprotect') { $r = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, $scope) }
    else { throw 'unknown op' }
    $out.Add([Convert]::ToBase64String($r))
    [Array]::Clear($bytes, 0, $bytes.Length)
    [Array]::Clear($r, 0, $r.Length)
  }
  [Console]::Out.Write((@{ items = $out.ToArray() } | ConvertTo-Json -Compress))
} catch {
  [Console]::Out.Write((@{ error = $_.Exception.GetType().Name } | ConvertTo-Json -Compress))
  exit 1
}
