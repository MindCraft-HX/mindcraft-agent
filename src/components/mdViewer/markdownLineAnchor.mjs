/**
 * 行号锚点查找（纯函数，便于 node stub 测试）。
 *
 * MarkdownViewer 渲染的 HTML 中块级元素带 `data-source-line`（1-based 源行）。
 * `readme.md:120` 的 120 行可能落在某个块内部（不是块首行），返回
 * ≤targetLine 的最大行元素 = "120 行所在的或其上方最近的块"。
 */
export function findLineAnchor(root, targetLine) {
  if (!root || typeof root.querySelectorAll !== 'function') return null
  const target = Math.floor(Number(targetLine))
  if (!Number.isFinite(target) || target < 1) return null

  let best = null
  let bestLine = 0
  for (const el of root.querySelectorAll('[data-source-line]')) {
    const line = Math.floor(Number(el.getAttribute('data-source-line')))
    if (!Number.isFinite(line) || line < 1) continue
    if (line > target) continue
    if (line >= bestLine) {
      best = el
      bestLine = line
    }
  }
  return best
}
