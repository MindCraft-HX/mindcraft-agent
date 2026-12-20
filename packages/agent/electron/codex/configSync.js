'use strict'

/**
 * 激活渠道 → ~/.codex/config.toml（managed provider 投影）与 runtime conf 同步。
 *
 * 背景：codeHub 设置页迁移到公共渠道表单后，激活渠道只写 SQLite active flag，
 * 不再像旧版 APISetting.applyProvider 那样重建 managed TOML 写回 config.toml。
 * 旧 config.toml 里残留的 `model_provider = "deepseek"` / `[model_providers.deepseek]`
 * 会覆盖 `--config openai_base_url`：Codex CLI 对自定义 provider 使用该 provider 的
 * base_url，导致激活 Kimi Coding Plan 时请求仍被发到 MindCraft API。
 *
 * 本模块把激活 provider 的字段投影为 managed TOML（镜像 renderer
 * codeX/utils/providerToml.mjs 的 build/merge 规则），保留用户其它 provider 段、
 * [projects.*]、[tui] 等所有非托管内容。只写文件，不打印/记录任何 key。
 */

const fs = require('fs')
const path = require('path')
const { normalizeCodexReasoningEffort } = require('../../src/components/codeX/utils/normalizeReasoningEffort.cjs')

const DEFAULT_PROVIDER_NAME = 'mindcraft'
const BARE_TOML_KEY_RE = /^[A-Za-z0-9_-]+$/
const MANAGED_ROOT_KEY_RE = /^(model|model_provider|model_reasoning_effort|wire_api|api_format)\s*=/

function normalizeProviderName(name) {
  const value = String(name || '').trim()
  return value || DEFAULT_PROVIDER_NAME
}

function quoteTomlString(value) {
  const text = String(value ?? '')
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function quoteTomlKey(key) {
  const text = String(key ?? '')
  return BARE_TOML_KEY_RE.test(text) ? text : quoteTomlString(text)
}

function readTomlDottedKey(pathText) {
  const parts = []
  let current = ''
  let quoted = false
  let escaped = false
  for (const ch of String(pathText || '').trim()) {
    if (escaped) { current += ch; escaped = false; continue }
    if (quoted && ch === '\\') { escaped = true; continue }
    if (ch === '"') { quoted = !quoted; continue }
    if (!quoted && ch === '.') { parts.push(current.trim()); current = ''; continue }
    current += ch
  }
  if (current || pathText) parts.push(current.trim())
  return parts
}

function parseTomlStringValue(rawValue) {
  const value = String(rawValue ?? '').trim()
  if (!value.startsWith('"')) return value
  let out = ''
  let escaped = false
  for (let i = 1; i < value.length; i += 1) {
    const ch = value[i]
    if (escaped) { out += ch; escaped = false; continue }
    if (ch === '\\') { escaped = true; continue }
    if (ch === '"') return out
    out += ch
  }
  return out
}

function readTomlAssignments(lines, startIndex = 0, endIndex = lines.length) {
  const result = {}
  for (let i = startIndex; i < endIndex; i += 1) {
    const line = String(lines[i] || '').replace(/\r$/, '')
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || /^\[.*\]$/.test(trimmed)) continue
    const match = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/)
    if (!match) continue
    result[match[1]] = parseTomlStringValue(match[2])
  }
  return result
}

function findFirstSectionIndex(lines) {
  const index = lines.findIndex(line => /^\[.*\]$/.test(String(line || '').trim()))
  return index >= 0 ? index : lines.length
}

function findManagedProviderSection(lines, preferredProviderKey = '') {
  let providerKey = ''
  let start = -1
  const preferred = String(preferredProviderKey || '').trim()
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = String(lines[i] || '').trim()
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/)
    if (!sectionMatch) continue
    const keys = readTomlDottedKey(sectionMatch[1])
    if (keys.length !== 2 || keys[0] !== 'model_providers') continue
    if (preferred && keys[1] !== preferred) continue
    start = i
    providerKey = keys[1]
    break
  }
  let end = lines.length
  if (start >= 0) {
    for (let i = start + 1; i < lines.length; i += 1) {
      const trimmed = String(lines[i] || '').trim()
      if (/^\[.*\]$/.test(trimmed)) { end = i; break }
    }
  }
  return { providerKey, start, end }
}

/** 读取 TOML 文本里某 provider 的 managed 字段（用于 key 为空时按已存配置保留）。 */
function extractProviderDraftFromToml(tomlText = '', preferredProviderKey = '') {
  const lines = String(tomlText || '').split('\n').map(line => line.replace(/\r$/, ''))
  const root = readTomlAssignments(lines, 0, findFirstSectionIndex(lines))
  const preferred = String(preferredProviderKey || root.model_provider || '').trim()
  const section = findManagedProviderSection(lines, preferred)
  const providerFields = section.start >= 0
    ? readTomlAssignments(lines, section.start + 1, section.end)
    : {}
  const providerName = String(root.model_provider || providerFields.name || section.providerKey || preferred || '').trim()
  const apiKey = String(
    providerFields.experimental_bearer_token
    || providerFields.auth_token
    || providerFields.api_key
    || root.experimental_bearer_token
    || root.auth_token
    || ''
  ).trim()
  return {
    name: providerName,
    model: String(root.model || '').trim(),
    reasoningEffort: normalizeCodexReasoningEffort(root.model_reasoning_effort || root.reasoning_effort),
    apiFormat: String(providerFields.api_format || root.api_format || '').trim(),
    url: String(providerFields.base_url || root.base_url || '').trim(),
    apiKey,
  }
}

function buildManagedProviderToml(provider = {}) {
  const name = normalizeProviderName(provider.name)
  const model = String(provider.model || '').trim()
  const url = String(provider.url || '').trim()
  const apiKey = String(provider.key || provider.apiKey || '').trim()
  const reasoningEffort = normalizeCodexReasoningEffort(provider.reasoningEffort || provider.effort || '')
  const apiFormat = String(provider.apiFormat || provider.api || '').trim()

  const out = []
  if (reasoningEffort) out.push(`model_reasoning_effort = ${quoteTomlString(reasoningEffort)}`)
  out.push(`model = ${quoteTomlString(model)}`)
  out.push(`model_provider = ${quoteTomlString(name)}`)
  if (apiFormat) out.push(`api_format = ${quoteTomlString(apiFormat)}`)
  out.push('')
  out.push(`[model_providers.${quoteTomlKey(name)}]`)
  out.push(`name = ${quoteTomlString(name)}`)
  out.push(`base_url = ${quoteTomlString(url)}`)
  out.push('wire_api = "responses"')
  if (apiKey) out.push(`experimental_bearer_token = ${quoteTomlString(apiKey)}`)
  out.push('')
  return out.join('\n')
}

function mergeManagedProviderToml(existingToml = '', providerToml = '') {
  const current = String(existingToml || '')
  const nextBlock = String(providerToml || '').trim()
  if (!current.trim()) return `${nextBlock}\n`

  const nextLines = nextBlock.split('\n')
  const nextRoot = readTomlAssignments(nextLines, 0, findFirstSectionIndex(nextLines))
  const nextSection = findManagedProviderSection(nextLines, nextRoot.model_provider)
  const managedProviderKey = String(nextRoot.model_provider || nextSection.providerKey || '').trim()
  const lines = current.split('\n')
  const currentRoot = readTomlAssignments(lines, 0, findFirstSectionIndex(lines))
  const currentProviderKey = String(currentRoot.model_provider || '').trim()
  const replaceProviderKeys = new Set([managedProviderKey, currentProviderKey].filter(Boolean))

  const out = []
  let skipManagedSection = false
  let inTopLevel = true
  for (const rawLine of lines) {
    const line = String(rawLine || '').replace(/\r$/, '')
    const trimmed = line.trim()
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/)
    const sectionKeys = sectionMatch ? readTomlDottedKey(sectionMatch[1]) : []
    if (sectionKeys.length === 2 && sectionKeys[0] === 'model_providers' && replaceProviderKeys.has(sectionKeys[1])) {
      skipManagedSection = true
      inTopLevel = false
      continue
    }
    if (skipManagedSection && /^\[.*\]$/.test(trimmed)) skipManagedSection = false
    if (skipManagedSection) continue
    if (/^\[.*\]$/.test(trimmed)) inTopLevel = false
    if (inTopLevel && MANAGED_ROOT_KEY_RE.test(trimmed)) continue
    if (!skipManagedSection) out.push(line)
  }

  const rest = out.join('\n').replace(/^\s+|\s+$/g, '')
  if (!rest) return `${nextBlock}\n`

  const splitRootFromSections = (text) => {
    const splitLines = String(text || '').split('\n')
    const firstSection = splitLines.findIndex(l => /^\[.*\]$/.test(l.trim()))
    const rootLines = firstSection === -1 ? splitLines : splitLines.slice(0, firstSection)
    const sectionLines = firstSection === -1 ? [] : splitLines.slice(firstSection)
    return {
      root: rootLines.join('\n').replace(/^\s+|\s+$/g, ''),
      sections: sectionLines.join('\n').replace(/^\s+|\s+$/g, ''),
    }
  }
  const nextParts = splitRootFromSections(nextBlock)
  const restParts = splitRootFromSections(rest)
  const rootLevel = [nextParts.root, restParts.root].filter(Boolean).join('\n')
  const body = [rootLevel, nextParts.sections, restParts.sections].filter(Boolean).join('\n\n')
  return `${body}\n`
}

/** 支持 DB 行（{ name, config }）与扁平 provider 两种输入。 */
function normalizeProviderForSync(provider = {}) {
  const source = provider && typeof provider === 'object' ? provider : {}
  const config = source.config && typeof source.config === 'object' ? source.config : {}
  const authJson = source.authJson || config.authJson || {}
  const tomlText = typeof source.tomlText === 'string'
    ? source.tomlText
    : (typeof config.tomlText === 'string' ? config.tomlText : '')
  const name = String(source.name || config.name || '').trim()
  const draft = tomlText ? extractProviderDraftFromToml(tomlText, name) : {}
  const keyCandidates = [
    source.key,
    source.apiKey,
    config.key,
    config.apiKey,
    authJson && typeof authJson.OPENAI_API_KEY === 'string' ? authJson.OPENAI_API_KEY : '',
    draft.apiKey,
  ]
  const apiKey = keyCandidates.map(value => String(value ?? '').trim()).find(Boolean) || ''
  const firstText = (...values) => {
    for (const value of values) {
      const text = String(value ?? '').trim()
      if (text) return text
    }
    return ''
  }
  return {
    name: name || draft.name || '',
    model: firstText(source.model, config.model, draft.model),
    url: firstText(source.url, config.url, draft.url),
    reasoningEffort: normalizeCodexReasoningEffort(firstText(
      source.reasoningEffort, config.reasoningEffort, source.effort, draft.reasoningEffort
    )),
    apiFormat: firstText(source.apiFormat, source.api, config.apiFormat, draft.apiFormat) || 'responses',
    key: apiKey,
    tomlText,
    authJson,
  }
}

/**
 * 把激活 provider 投影到 config.toml（保留其它段）。key 为空时按 provider 自带
 * tomlText / 现有 config.toml 同名 provider 段保留，不写空 key 覆盖已有值。
 *
 * @returns {{ changed: boolean, ok: boolean }}
 */
function syncCodexConfigTomlFromProvider(provider, { configTomlFile } = {}) {
  const file = String(configTomlFile || '').trim()
  if (!file) return { ok: false, changed: false }

  const normalized = normalizeProviderForSync(provider)
  if (!normalized.name && !normalized.model && !normalized.url) {
    return { ok: true, changed: false }
  }
  let existing = ''
  try {
    if (fs.existsSync(file)) existing = fs.readFileSync(file, 'utf8')
  } catch (_) {
    existing = ''
  }

  let key = normalized.key
  if (!key) {
    const existingDraft = existing ? extractProviderDraftFromToml(existing, normalized.name) : {}
    key = existingDraft.apiKey || ''
  }
  const freshToml = buildManagedProviderToml({ ...normalized, key })
  const merged = mergeManagedProviderToml(existing, freshToml)
  if (merged === existing) return { ok: true, changed: false }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, merged, 'utf8')
    return { ok: true, changed: true }
  } catch (_) {
    return { ok: false, changed: false }
  }
}

/** 同步旧版 runtime conf（供 fallback 读取与旧设置页展示），不打印任何凭据。 */
function syncCodexRuntimeConfFromProvider(provider, { runtimeConf } = {}) {
  if (!runtimeConf || typeof runtimeConf.get !== 'function' || typeof runtimeConf.set !== 'function') {
    return { ok: false, changed: false }
  }
  try {
    const normalized = normalizeProviderForSync(provider)
    const current = runtimeConf.get('runtime')
    const runtime = current && typeof current === 'object' ? { ...current } : {}
    const next = { ...runtime }
    if (normalized.key) next.apiKey = normalized.key
    next.baseURL = normalized.url
    next.model = normalized.model
    next.reasoningEffort = normalized.reasoningEffort
    next.apiFormat = normalized.apiFormat
    if (JSON.stringify(next) === JSON.stringify(runtime)) return { ok: true, changed: false }
    runtimeConf.set('runtime', next)
    return { ok: true, changed: true }
  } catch (_) {
    return { ok: false, changed: false }
  }
}

module.exports = {
  DEFAULT_PROVIDER_NAME,
  buildManagedProviderToml,
  mergeManagedProviderToml,
  extractProviderDraftFromToml,
  normalizeProviderForSync,
  syncCodexConfigTomlFromProvider,
  syncCodexRuntimeConfFromProvider,
}
