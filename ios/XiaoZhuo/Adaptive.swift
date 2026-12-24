import SwiftUI

// 版面跟著字體大小調整：一般字體橫排，系統設成「更大的字」（輔助使用尺寸）時改直排，
// 不然 iPhone SE 加最大字體時，一行塞好幾樣東西會擠成一個字一行、或被切掉。
struct AdaptiveStack<Content: View>: View {
    var spacing: CGFloat = 8
    var vAlign: VerticalAlignment = .center
    @ViewBuilder var content: Content
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing / 2))
            : AnyLayout(HStackLayout(alignment: vAlign, spacing: spacing))
        layout { content }
    }
}

// 一排按鈕：放得下就排在同一行，放不下（小螢幕、大字體）就自動換到下一行；每個按鈕都用完整寬度，文字不會被截成「不…」。
struct ButtonRow<Content: View>: View {
    var spacing: CGFloat = 8
    @ViewBuilder var content: Content
    // 一定是「圖示＋文字」：自動樣式在這種排法下會只剩圖示，看不出按鈕是什麼
    var body: some View { FlowLayout(spacing: spacing) { content }.labelStyle(.titleAndIcon) }
}

// 依序排，一行放不下就換行（每個子項用它原本需要的寬度，最寬不超過整行）。
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(proposal.width ?? .infinity, subviews)
        let w = rows.map { $0.width }.max() ?? 0
        let h = rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: proposal.width ?? w, height: h)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(bounds.width, subviews) {
            var x = bounds.minX
            for (i, size) in zip(row.items, row.sizes) {
                subviews[i].place(at: CGPoint(x: x, y: y + (row.height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }
    private struct Row { var items: [Int] = []; var sizes: [CGSize] = []; var width: CGFloat = 0; var height: CGFloat = 0 }
    private func arrange(_ maxW: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows: [Row] = [], cur = Row()
        for i in subviews.indices {
            var size = subviews[i].sizeThatFits(.unspecified)
            if size.width > maxW { size = subviews[i].sizeThatFits(ProposedViewSize(width: maxW, height: nil)) }
            let need = cur.items.isEmpty ? size.width : cur.width + spacing + size.width
            if !cur.items.isEmpty && need > maxW { rows.append(cur); cur = Row() }
            cur.width = cur.items.isEmpty ? size.width : cur.width + spacing + size.width
            cur.items.append(i); cur.sizes.append(size); cur.height = max(cur.height, size.height)
        }
        if !cur.items.isEmpty { rows.append(cur) }
        return rows
    }
}

extension View {
    // 捲動內容底部多留一點空間：最後一列不會貼在浮動的分頁列上，捲到底一定看得到。
    func bottomRoom(_ extra: CGFloat = 24) -> some View {
        contentMargins(.bottom, extra, for: .scrollContent)
    }
}

// 放在 AdaptiveStack 裡的空白：橫排時把兩邊推開，直排時不佔高度（一般的 Spacer 直排會撐出一大塊空白）。
struct FlexSpace: View {
    var minLength: CGFloat = 4
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        if !size.isAccessibilitySize { Spacer(minLength: minLength) }
    }
}
