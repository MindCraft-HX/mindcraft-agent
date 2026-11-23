/**
 * 渠道移植「预览 → 写入」的配对规则（上线前审查 D8）。
 *
 * 预览卡片展示的是「发起预览时选中的那个渠道」的协议 / URL / 环境变量名；
 * 写入必须落在同一个渠道上。此前写入用的是「点击写入那一刻」下拉里的选中项：
 * 选 A → 预览 → 改选 B → 写入，卡片仍是 A 的预览，实际写入的却是 B 的 key / URL。
 *
 * 规则：预览结果只属于发起预览时的渠道对象；下拉选中项不再是它，结果作废、不得写入。
 */

/**
 * 预览所针对的渠道是否仍是下拉当前选中项。
 * 按对象身份比较：渠道列表重载后即使内容相同也是另一个对象，旧预览同样作废。
 * @param {{ sources: object[], selectedIndex: number, requestedSource: object|null }} input
 * @returns {boolean}
 */
export function isPortPreviewCurrent({ sources, selectedIndex, requestedSource }) {
  if (!requestedSource || !Array.isArray(sources)) return false
  const idx = Number(selectedIndex)
  return Number.isInteger(idx) && sources[idx] === requestedSource
}

/**
 * 点击「写入」时该用哪个渠道：预览时的那个渠道，且提交时仍是下拉选中项。
 * @param {{ sources: object[], selectedIndex: number, previewSource: object|null }} input
 * @returns {object|null} null = 没有可写入的预览（没预览过 / 已改选），调用方直接返回
 */
export function resolvePortCommitSource({ sources, selectedIndex, previewSource }) {
  return isPortPreviewCurrent({ sources, selectedIndex, requestedSource: previewSource })
    ? previewSource
    : null
}
