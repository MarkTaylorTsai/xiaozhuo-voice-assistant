import Foundation

// 遠端看螢幕的縮放計算（不碰畫面，單獨可以測）。
// 版面：截圖放在一個跟截圖同比例的框（box）裡，沒放大時剛好填滿。
// 放大 zoom 倍後，圖的中心離框的中心 pan 這麼遠。
enum ZoomMath {
    static let minZoom: CGFloat = 1
    static let maxZoom: CGFloat = 5
    static let doubleTapZoom: CGFloat = 2.5

    static func clampZoom(_ z: CGFloat) -> CGFloat { min(max(z, minZoom), maxZoom) }

    // 拖曳範圍：圖的邊不會拖進框裡面（不會露出空白）。
    static func clampPan(_ p: CGSize, box: CGSize, zoom: CGFloat) -> CGSize {
        let mx = max(0, (zoom - 1) * box.width / 2), my = max(0, (zoom - 1) * box.height / 2)
        return CGSize(width: min(max(p.width, -mx), mx), height: min(max(p.height, -my), my))
    }

    // 框裡的一點 → 沒放大時的位置（0...box）。
    static func unzoomed(_ q: CGPoint, box: CGSize, zoom: CGFloat, pan: CGSize) -> CGPoint {
        let cx = box.width / 2, cy = box.height / 2
        return CGPoint(x: (q.x - cx - pan.width) / zoom + cx, y: (q.y - cy - pan.height) / zoom + cy)
    }

    // 框裡點的位置 → 截圖上的像素（四捨五入，限制在截圖範圍內）。
    static func toPixel(_ q: CGPoint, box: CGSize, zoom: CGFloat, pan: CGSize, pixels: CGSize) -> CGPoint {
        let b = unzoomed(q, box: box, zoom: zoom, pan: pan)
        let x = (b.x * pixels.width / max(1, box.width)).rounded(), y = (b.y * pixels.height / max(1, box.height)).rounded()
        return CGPoint(x: min(max(x, 0), max(0, pixels.width - 1)), y: min(max(y, 0), max(0, pixels.height - 1)))
    }

    // 以框裡的某一點為中心改變倍率：那一點底下的內容留在原地。回傳新的 pan（已限制範圍）。
    static func zoomed(at q: CGPoint, box: CGSize, fromZoom z0: CGFloat, fromPan p0: CGSize, toZoom z1: CGFloat) -> CGSize {
        let b = unzoomed(q, box: box, zoom: z0, pan: p0)
        let cx = box.width / 2, cy = box.height / 2
        let p = CGSize(width: q.x - cx - z1 * (b.x - cx), height: q.y - cy - z1 * (b.y - cy))
        return clampPan(p, box: box, zoom: z1)
    }
}
