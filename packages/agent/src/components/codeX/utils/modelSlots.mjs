// Codex 模型选择器的候选（统一为「默认模型 + 其他模型」）。
// beta.51：内置兜底常量仍由 shared/providerModelGuard 单源导出（主进程模型归属校验
// 使用同一常量），但按 UI 对称统一契约 M.2：兜底模型不再显示在选择器里，备用模型
// 并入「其他模型」chips。
import { CODEX_MODEL_SLOT_FALLBACKS as SHARED_CODEX_MODEL_SLOT_FALLBACKS } from '../../../../shared/providerModelGuard.mjs'

export const CODEX_MODEL_SLOT_FALLBACKS = SHARED_CODEX_MODEL_SLOT_FALLBACKS

function normalizeProvidersState(stored) {
  const providers = Array.isArray(stored)
    ? stored
    : (Array.isArray(stored?.providers) ? stored.providers : [])
  const activeIdx = Array.isArray(stored)
    ? 0
    : (Number.isInteger(stored?.activeIdx) ? stored.activeIdx : 0)
  const activeProvider = activeIdx >= 0 && activeIdx < providers.length ? providers[activeIdx] : providers[0]
  return { providers, activeIdx, activeProvider }
}

function pushModel(list, seen, value) {
  const id = String(value || '').trim()
  if (!id || seen.has(id)) return
  seen.add(id)
  list.push(id)
}

/**
 * 解析激活 provider 的模型候选：默认模型 + 其他模型（models 与旧 alternativeModels 合并，
 * 去重保序）。不显示内置兜底模型。
 */
export function buildCodexModelSlots({
  storedProviders,
  sessionModel = '',
  runtimeModel = '',
  defaultModel = '',
} = {}) {
  const { providers, activeProvider } = normalizeProvidersState(storedProviders)
  const currentModel = String(sessionModel || runtimeModel || defaultModel || '').trim()
  const primaryProvider = activeProvider || providers[0] || null
  const primaryDefault = String(primaryProvider?.model || runtimeModel || currentModel || '').trim()
  const seen = new Set()
  const ids = []
  const declared = [
    ...(Array.isArray(primaryProvider?.models) ? primaryProvider.models : []),
    ...(Array.isArray(primaryProvider?.alternativeModels) ? primaryProvider.alternativeModels : []),
  ]
  for (const value of declared) pushModel(ids, seen, typeof value === 'string' ? value : value?.id)
  if (primaryDefault && !seen.has(primaryDefault)) {
    seen.add(primaryDefault)
    ids.unshift(primaryDefault)
  }
  if (!ids.length) pushModel(ids, seen, primaryDefault || currentModel)

  const resolvedDefault = primaryDefault && ids.includes(primaryDefault) ? primaryDefault : (ids[0] || '')
  return {
    currentModel,
    items: ids.map(id => ({ id, slot: id === resolvedDefault ? 'default' : 'other' })),
    activeProvider: primaryProvider,
  }
}
