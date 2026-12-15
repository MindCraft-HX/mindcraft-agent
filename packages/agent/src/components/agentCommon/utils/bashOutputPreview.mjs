export const LARGE_BASH_OUTPUT_CHARS = 12000
export const LARGE_BASH_OUTPUT_LINES = 200
const PREVIEW_MAX_CHARS = 8000
const PREVIEW_MAX_LINES = 120

/** Build a bounded preview while preserving the original output statistics. */
export function buildBashOutputPreview(output, opts = {}) {
  const maxChars = opts.maxChars || PREVIEW_MAX_CHARS
  const maxLines = opts.maxLines || PREVIEW_MAX_LINES
  const totalChars = output.length
  const lines = output.split('\n')
  // Avoid overcount: split leaves a trailing "" when output ends with \n.
  const totalLines = lines.length - (lines.length > 1 && lines[lines.length - 1] === '' ? 1 : 0)
  let preview = ''
  let charCount = 0
  for (let i = 0; i < lines.length && i < maxLines && charCount < maxChars; i++) {
    const line = lines[i]
    const suffix = i < lines.length - 1 ? '\n' : ''
    if (charCount + line.length + suffix.length > maxChars) {
      preview += line.slice(0, maxChars - charCount)
      break
    }
    preview += line + suffix
    charCount += line.length + suffix.length
  }
  return { preview, totalChars, totalLines }
}
