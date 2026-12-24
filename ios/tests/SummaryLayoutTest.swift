// 待驗收摘要排版的測試（不用 Xcode）。兩個檔一起編時，有頂層程式碼的那個要叫 main.swift：
//   mkdir -p /tmp/stt && cp tests/SummaryLayoutTest.swift /tmp/stt/main.swift && swiftc -o /tmp/stt/st /tmp/stt/main.swift XiaoZhuo/SummaryLayout.swift && /tmp/stt/st
import Foundation
var fails = 0
func check(_ ok: Bool, _ name: String) { print((ok ? "通過  " : "失敗  ") + name); if !ok { fails += 1 } }
typealias L = SummaryLayout.Line

// 伺服器分好段的：空行分段、編號拆出記號
let p = SummaryLayout.paragraphs("照順序做：\n1. 付款 → 跟我說\n2. 註冊\n\n你買好後我接著做。")
check(p.count == 2, "空一行就是兩段")
check(p[0] == [L(marker: "", text: "照順序做："), L(marker: "1.", text: "付款 → 跟我說"), L(marker: "2.", text: "註冊")], "編號拆成記號和文字")
check(p[1] == [L(marker: "", text: "你買好後我接著做。")], "第二段")
// 舊伺服器的一整段：在連號的編號前斷開，11.17、5,000 不動
let old = SummaryLayout.paragraphs("做： 1. 付款（US$11.17/年）2. 免運 5,000 3. 完成")
check(old.count == 1 && old[0].count == 4, "一整段裡的 1. 2. 3. 斷開 \(old)")
check(old[0][1] == L(marker: "1.", text: "付款（US$11.17/年）"), "11.17 不當成編號")
check(old[0][2].text == "免運 5,000", "5,000 不動")
// 不是從 1 開始、只有一個編號的不拆
check(SummaryLayout.paragraphs("版本 3. 之後，4. 也是")[0].count == 1, "不是從 1 開始的不拆")
check(SummaryLayout.paragraphs("做了 1. 這件")[0].count == 1, "只有一個編號不拆")
// ・ 和 → 開頭
check(SummaryLayout.paragraphs("・第一點\n→ 下一步")[0] == [L(marker: "・", text: "第一點"), L(marker: "→", text: "下一步")], "・ 和 → 做成記號")
// 列表預覽：保留換行、空行併掉
check(SummaryLayout.preview("A\n1. x\n2. y\n\n\nB") == "A\n1. x\n2. y\nB", "預覽保留換行、空行併掉")
check(SummaryLayout.paragraphs("").isEmpty && SummaryLayout.paragraphs("\r\n\r\n").isEmpty, "空的摘要")
check(SummaryLayout.paragraphs("a\r\nb")[0].count == 2, "CRLF 也算換行")

print(fails == 0 ? "\n摘要排版測試全部通過" : "\n失敗 \(fails) 項")
exit(fails == 0 ? 0 : 1)
