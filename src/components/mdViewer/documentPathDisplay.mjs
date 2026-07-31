/**
 * 文档工具栏路径展示（边界14）。
 *
 * 完整绝对路径在窄分页（secondary ~50% 宽）下挤压工具栏按钮区；CSS 尾省略
 * 又恰好丢掉最有信息量的尾段（文件名已在 tab 标签上，工具栏路径的价值是
 * 定位"在哪个目录"）。收敛为确定性紧凑形式：末两段 + … 前缀，完整路径留
 * 在 title tooltip，点击经 reveal-in-folder 上抛打开所在文件夹。
 */

/**
 * 紧凑化文件路径：超过两段时只保留「父目录\文件名」，前缀 … 表示截断。
 * 分隔符跟随原路径（Windows \ / POSIX /）；短路径（≤2 段）原样返回。
 * @param {string} filePath
 * @returns {string}
 */
export function compactDocumentPath(filePath = '') {
  const value = String(filePath || '').trim()
  if (!value) return ''
  const separator = value.includes('\\') ? '\\' : '/'
  const segments = value.split(/[\\/]/).filter(Boolean)
  if (segments.length <= 2) return value
  return `…${separator}${segments.slice(-2).join(separator)}`
}
