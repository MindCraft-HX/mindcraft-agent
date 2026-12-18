'use strict'

/**
 * Antigravity 会话的型号清单按端点过滤，以及没有存档位时下发的默认档位。
 * 依据：AGY 默认型号查证报告 §2.5、§4.1、§4.2（test-results/agy-models/report.md，CLI 1.5.31，2026-12-18）。
 *
 * CLI 会话（API Key 模式）固定提供 8 个型号，是 CLI 内置目录，与端点无关。其中三个在 MindCraft 反代上
 * 不可用：gemini-4-argon、gemini-3.7-flash、gemini-3.6-flash 请求返回 400，而 CLI 把这个 400 当成一条普通的
 * 助手消息返回（stopReason 仍是 end_turn），应用拦不住。所以按渠道的基址把它们从交给渲染端的清单里隐藏：
 *   MindCraft 反代（api.mindcraft.com.cn/antigravity）       不列 argon、3.7-flash、3.6-flash
 *   Gemini 官方（generativelanguage.googleapis.com，基址留空也是它）  只不列 gemini-4-argon（官方已弃用，新项目不能调用）
 *   其他自定义端点                                              不过滤
 * 只隐藏清单，不改任何存着的值：已经在用这三个型号的旧渠道照旧把它们下发（CLI 认这些名字）。
 */

const RELAY_HOST = 'api.mindcraft.com.cn'
const RELAY_PATH = '/antigravity'
const OFFICIAL_HOST = 'generativelanguage.googleapis.com'
const RELAY_HIDDEN_MODELS = Object.freeze(['gemini-4-argon', 'gemini-3.7-flash', 'gemini-3.6-flash'])
const OFFICIAL_HIDDEN_MODELS = Object.freeze(['gemini-4-argon'])
const DEFAULT_EFFORT_SUFFIXES = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const MODEL_OPTION_ID = 'model'
const THOUGHT_OPTION_ID = 'thought_level'

/**
 * 没有存档位时下发的默认档位。新会话 CLI 默认 gemini-3.1-pro · low，只换型号会停在 low；
 * high 是会话里 5 个可用型号都提供的档位（报告 §4.2 第 2 条）。
 */
const ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL = 'high'

function optionValue(option) {
  return String(option?.value ?? option?.id ?? option?.modelId ?? '')
}

/** 渠道基址属于哪一类端点：relay（MindCraft 反代）/ official（Gemini 官方）/ custom（其它，含无法解析的）。 */
function antigravityEndpointKind(baseUrl = '') {
  const text = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
  if (!text) return 'official'
  let parsed
  try {
    parsed = new URL(text)
  } catch (_) {
    return 'custom'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'custom'
  const host = parsed.hostname.toLowerCase()
  const relayPath = parsed.pathname.replace(/\/+$/, '')
  if (host === RELAY_HOST && (relayPath === RELAY_PATH || relayPath.startsWith(`${RELAY_PATH}/`))) return 'relay'
  if (host === OFFICIAL_HOST) return 'official'
  return 'custom'
}

/** 这个端点上不列给用户的会话型号（基名）。 */
function hiddenSessionModels(baseUrl = '') {
  const kind = antigravityEndpointKind(baseUrl)
  if (kind === 'relay') return [...RELAY_HIDDEN_MODELS]
  if (kind === 'official') return [...OFFICIAL_HIDDEN_MODELS]
  return []
}

/** “基名-档位”去掉档位后缀（档位词表优先用会话自己报告的 thought_level 选项）。 */
function antigravityBaseModelName(modelId = '', effortSuffixes = []) {
  const id = String(modelId || '')
  const suffixes = [...new Set([...(Array.isArray(effortSuffixes) ? effortSuffixes : []), ...DEFAULT_EFFORT_SUFFIXES])]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const suffix = suffixes.find(value => id.endsWith(`-${value}`) && id.length > value.length + 1)
  return suffix ? id.slice(0, -(suffix.length + 1)) : id
}

function thoughtLevelOptionIds(configOptions) {
  const option = (Array.isArray(configOptions) ? configOptions : []).find(item => item?.id === THOUGHT_OPTION_ID)
  return (Array.isArray(option?.options) ? option.options : []).map(optionValue).filter(Boolean)
}

/**
 * 把会话能力（ACP session/new 的结果、config_options 更新、set_* 的返回）里不能列的型号去掉。
 * 只动清单：`configOptions[model].options` 与 `models.availableModels`；currentValue、currentModelId 原样保留。
 * 这个端点不需要过滤时原样返回同一个对象。
 */
function filterSessionCapabilities(capabilities, baseUrl = '') {
  if (!capabilities || typeof capabilities !== 'object') return capabilities
  const hidden = hiddenSessionModels(baseUrl)
  if (!hidden.length) return capabilities
  const levels = thoughtLevelOptionIds(capabilities.configOptions)
  let changed = false
  const configOptions = Array.isArray(capabilities.configOptions)
    ? capabilities.configOptions.map(option => {
      if (option?.id !== MODEL_OPTION_ID || !Array.isArray(option.options)) return option
      const options = option.options.filter(item => !hidden.includes(optionValue(item)))
      if (options.length === option.options.length) return option
      changed = true
      return { ...option, options }
    })
    : capabilities.configOptions
  const models = capabilities.models && typeof capabilities.models === 'object' && Array.isArray(capabilities.models.availableModels)
    ? (() => {
      const availableModels = capabilities.models.availableModels.filter(item => !hidden.includes(antigravityBaseModelName(item?.modelId ?? item?.id ?? item, levels)))
      if (availableModels.length === capabilities.models.availableModels.length) return capabilities.models
      changed = true
      return { ...capabilities.models, availableModels }
    })()
    : capabilities.models
  return changed ? { ...capabilities, configOptions, models } : capabilities
}

/** 会话更新（sessionUpdate 事件）里的 configOptions 同样过滤；不带 configOptions 的事件原样返回。 */
function filterSessionUpdate(event, baseUrl = '') {
  const update = event?.update
  if (!update || !Array.isArray(update.configOptions)) return event
  const filtered = filterSessionCapabilities({ configOptions: update.configOptions }, baseUrl)
  return filtered.configOptions === update.configOptions ? event : { ...event, update: { ...update, configOptions: filtered.configOptions } }
}

module.exports = {
  ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
  RELAY_HIDDEN_MODELS,
  OFFICIAL_HIDDEN_MODELS,
  antigravityBaseModelName,
  antigravityEndpointKind,
  filterSessionCapabilities,
  filterSessionUpdate,
  hiddenSessionModels,
}
