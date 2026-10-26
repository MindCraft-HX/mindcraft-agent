/**
 * markdown-it 源行映射插件：块级 token 标注 `data-source-line`（1-based）。
 *
 * 用途：文档查看器的行号定位（docs/readme.md:120 → 滚动到源 120 行所在块）。
 * markdown-it 的 token.map 是 [startLine, endLine]（0-based），此处 +1 对齐
 * 编辑器的 1-based 行号语义。
 *
 * 命名注意：代码块行号 span 已占用 `data-line`（MarkdownIt.js 高亮规则），
 * 源行映射必须用独立属性 `data-source-line`，两者不得混用。
 *
 * 只加 attr 不改 token 结构，与 heading slugify / local-path linkify /
 * task-list 等既有 core 规则零冲突。近似性：公式保护占位、HTML 块内部的
 * 行号有偏移，定位落点是"≤目标行的最近块级锚点"，可接受。
 */
export function markdownItSourceLinePlugin(md) {
  md.core.ruler.push('mindcraft-source-line', (state) => {
    for (const token of state.tokens) {
      // nesting === -1 是闭合 token（无属性渲染面）；map 缺失的 token 不可定位
      if (!token.map || token.nesting === -1) continue
      token.attrSet('data-source-line', String(token.map[0] + 1))
    }
  })
}

export default markdownItSourceLinePlugin
