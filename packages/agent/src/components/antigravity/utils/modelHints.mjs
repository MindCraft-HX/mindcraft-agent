// Antigravity 渠道表单的型号提示（纯函数，不依赖 Vue）。
// 背景：AGY CLI 1.5.31 在 API Key 模式的 ACP 会话里只提供内置 Gemini 型号；官方 Claude 型号
// 只在 Google 账号/ADC 登录且账号可用时由目录提供，自定义型号（customModelsConfig）在 ACP 下
// 也不会进入会话选项。渠道里声明 Claude 型号时明确提示，不把它伪装成可用。
const CLAUDE_MODEL_ID = /^claude-(?:sonnet|opus|haiku)-/i

export function isClaudeModelId(value) {
  return CLAUDE_MODEL_ID.test(String(value || '').trim())
}

function idOf(item) {
  return String(typeof item === 'string' ? item : (item?.id ?? item?.value ?? item?.modelId ?? '')).trim()
}

/** 渠道表单草稿（默认模型 / 其他模型 / 已声明清单）里出现的 Claude 型号 ID，去重保序。 */
export function claudeModelsInChannelDraft(draft = {}) {
  const raw = []
  if (typeof draft?.model === 'string') raw.push(draft.model)
  for (const list of [draft?.otherModels, draft?.extras, draft?.models, draft?.modelOptions]) {
    if (Array.isArray(list)) raw.push(...list)
  }
  const seen = new Set()
  const ids = []
  for (const item of raw) {
    const id = idOf(item)
    if (!id || seen.has(id) || !isClaudeModelId(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}
