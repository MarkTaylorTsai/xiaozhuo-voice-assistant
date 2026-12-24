// 縮放計算的測試（不用 Xcode）：swiftc -o /tmp/zt tests/ZoomMathTest.swift XiaoZhuo/ZoomMath.swift && /tmp/zt
import Foundation
var fails = 0
func check(_ ok: Bool, _ name: String) { print((ok ? "通過  " : "失敗  ") + name); if !ok { fails += 1 } }
let box = CGSize(width: 300, height: 200), px = CGSize(width: 1920, height: 1280)
// 沒放大：框的中心 → 截圖中心
let c = ZoomMath.toPixel(CGPoint(x: 150, y: 100), box: box, zoom: 1, pan: .zero, pixels: px)
check(c == CGPoint(x: 960, y: 640), "沒放大時中心對中心")
check(ZoomMath.toPixel(CGPoint(x: 0, y: 0), box: box, zoom: 1, pan: .zero, pixels: px) == CGPoint(x: 0, y: 0), "左上角")
// 放大 2 倍、沒平移：框的左上角 → 截圖的 1/4 處
check(ZoomMath.toPixel(CGPoint(x: 0, y: 0), box: box, zoom: 2, pan: .zero, pixels: px) == CGPoint(x: 480, y: 320), "放大兩倍左上角是四分之一處")
// 以某點縮放：那點底下的像素不變
let q = CGPoint(x: 60, y: 40)
let before = ZoomMath.toPixel(q, box: box, zoom: 1, pan: .zero, pixels: px)
let pan2 = ZoomMath.zoomed(at: q, box: box, fromZoom: 1, fromPan: .zero, toZoom: 2.5)
let after = ZoomMath.toPixel(q, box: box, zoom: 2.5, pan: pan2, pixels: px)
check(abs(before.x - after.x) <= 1 && abs(before.y - after.y) <= 1, "雙指或點兩下放大：手指下的位置不變 \(before) \(after)")
// 拖到底：右下角對到截圖右下角
let maxPan = ZoomMath.clampPan(CGSize(width: -9999, height: -9999), box: box, zoom: 3)
check(maxPan == CGSize(width: -300, height: -200), "拖曳範圍限制")
let br = ZoomMath.toPixel(CGPoint(x: 300, y: 200), box: box, zoom: 3, pan: maxPan, pixels: px)
check(br == CGPoint(x: 1919, y: 1279), "拖到最右下時點右下角 = 截圖右下角 \(br)")
// 放大後平移再點
let p = CGSize(width: 100, height: -50)
let hit = ZoomMath.toPixel(CGPoint(x: 150, y: 100), box: box, zoom: 2, pan: p, pixels: px)
check(hit == CGPoint(x: 640, y: 800), "放大平移後點中間 \(hit)")
check(ZoomMath.clampZoom(9) == 5 && ZoomMath.clampZoom(0.3) == 1, "倍率限制 1～5")
check(ZoomMath.clampPan(CGSize(width: 50, height: 50), box: box, zoom: 1) == .zero, "沒放大不能平移")
print(fails == 0 ? "縮放計算全部通過" : "有 \(fails) 項沒過")
exit(fails == 0 ? 0 : 1)
