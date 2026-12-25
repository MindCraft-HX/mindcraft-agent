'use strict'

/**
 * 渠道与账号额度/订阅层级统一查询核心（四家 Provider 共用主进程模块）。
 *
 * 架构与安全契约（docs/codehub/architecture.md §3.4）：
 *   1. 与 TurnStore / StatusBarMetrics 严格解耦：仅做按需只读查询，不写 SQLite / panelState。
 *   2. 严守 account | apiKey 鉴权互斥：account 模式只查对应官方登录态，apiKey 模式只查当前激活渠道。
 *   3. 零密钥泄漏：缓存键对秘密做 SHA-256，所有返回值与错误消息经 scrubQuotaText 清洗，
 *      绝不暴露任何 API Key 明文、前缀、后缀或长度。
 *   4. 百分比统一口径：窗口型配额统一归一化为 `usedPercent`（0–100，「已用 xx%」）。
 */

const crypto = require('crypto')
const { execFile } = require('child_process')
const { trackDedup } = require('./localDerivedCache')
const { resolveExecutableCommand } = require('./cliEnvironment')

const DEFAULT_TIMEOUT_MS = 8000
const DEFAULT_CACHE_TTL_MS = 60 * 1000
const DEFAULT_FORCE_COOLDOWN_MS = 10 * 1000
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000
const MAX_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000
const MAX_CACHE_ENTRIES = 24
const MAX_QUOTA_WINDOW_MODELS = 128
const ERROR_TEXT_LIMIT = 200
const EPOCH_MS_THRESHOLD = 1_000_000_000_000

/** 与 mindcraft-drf/llm/services/internal_key_quotas.py 保持同源映射 */
const CLOUDCODE_PLAN_LABELS = Object.freeze({
  'g1-pro-tier': 'Google AI Pro',
  'g1-ultra-tier': 'Google AI Ultra',
  'g1-plus-tier': 'Google AI Plus',
  'standard-tier': 'Free / Standard',
})

const CLOUDCODE_TIER_BADGES = Object.freeze({
  'g1-pro-tier': 'Pro',
  'g1-ultra-tier': 'Ultra',
  'g1-plus-tier': 'Plus',
  'standard-tier': 'Standard',
})

const ZHIPU_LEVEL_BADGES = Object.freeze({
  max: 'Max',
  maxplan: 'Max',
  pro: 'Pro',
  proplan: 'Pro',
  lite: 'Lite',
  liteplan: 'Lite',
  plus: 'Plus',
  plusplan: 'Plus',
  free: 'Free',
})

const POOL_PROVIDER_DEFAULT_PLAN_NAMES = Object.freeze({
  antigravity: 'Antigravity',
  codex: 'OpenAI Codex',
  zhipu: 'GLM Coding Plan',
  kimi: 'Kimi Coding Plan',
  minimax: 'MiniMax Coding Plan',
  bailian: '百炼 Coding Plan',
  volcengine: '方舟 Coding Plan',
  deepseek: 'DeepSeek Coding Plan',
  hunyuan: '混元 Coding Plan',
  stepfun: '阶跃 Coding Plan',
  ernie: '千帆 Coding Plan',
  yi: '零一 Coding Plan',
  siliconflow: 'SiliconFlow Coding Plan',
})

const QUOTA_MODEL_EFFORT_SUFFIX_RE = /-(?:minimal|low|medium|high|xhigh|max|ultra|thinking)$/i
const GENERIC_SINGLE_BUCKET_LABEL_RE = /^(?:5h|5-hour|five_hour|5\s*小时(?:额度)?|daily|24h|1d|day|daily_limit|每日额度|日额度|24\s*小时额度|hourly|1h|hour|hourly_limit|60m|每小时额度|小时额度|weekly|week|7d|weekly_limit|每?周额度|7\s*天额度|total|total_limit|month_total|monthly_total|overall|总额度|general|tokens?|credits?)$/i

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex')
}

/**
 * 清洗上游文本：抹除所有已知秘密、邮箱、长随机令牌串，绝不回显 Key 或其片段。
 */
function scrubQuotaText(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of Array.isArray(secrets) ? secrets : []) {
    const trimmed = String(secret || '').trim()
    if (trimmed) out = out.split(trimmed).join('***')
  }
  out = out.replace(/sk-[A-Za-z0-9_-]+/gi, '***')
  out = out.replace(/MC-[A-Za-z0-9_-]+/g, '***')
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
  out = out.replace(/[A-Za-z0-9._~+/=-]{28,}/g, (token) => {
    if (/^\d{4}-\d{2}-\d{2}T[\d:.+-]+Z?$/.test(token)) return token
    return '***'
  })
  return out.replace(/\s+/g, ' ').trim().slice(0, ERROR_TEXT_LIMIT)
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isFinite(n) ? n : null
}

/** 依次尝试多个字段别名，返回第一个能解析为有限数值的值（空串 / 非数字占位不阻断后续别名）。 */
function firstFiniteNumber(...values) {
  for (const value of values) {
    const n = toFiniteNumber(value)
    if (n !== null) return n
  }
  return null
}

function clampPercent(value) {
  const n = toFiniteNumber(value)
  if (n === null) return null
  const clamped = Math.max(0, Math.min(100, n))
  return Math.round(clamped * 10) / 10
}

function extractResetTime(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    const ms = value >= EPOCH_MS_THRESHOLD ? value : value * 1000
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  const str = String(value).trim()
  if (!str) return null
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    return extractResetTime(Number(str))
  }
  const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(str)
    ? str.replace(' ', 'T')
    : str
  const d = new Date(normalized)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * 把重置时间统一折算为毫秒 epoch 供排序：兼容毫秒/秒时间戳、'YYYY-MM-DD HH:mm:ss' 与 ISO 串；无法解析返回 null。
 */
function toEpochMs(value) {
  const direct = toFiniteNumber(value)
  if (direct !== null) return direct
  const iso = extractResetTime(value)
  const ms = iso ? Date.parse(iso) : NaN
  return Number.isFinite(ms) ? ms : null
}

function parseHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed
  } catch (_) {
    return null
  }
}

function normalizeTierBadge(raw, map = {}) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const lower = text.toLowerCase()
  if (map[lower]) return map[lower]
  if (text.length <= 16) {
    return text.charAt(0).toUpperCase() + text.slice(1)
  }
  return text.slice(0, 16)
}

function createBaseSnapshot({
  ok = false,
  kind = 'error',
  adapter = 'unsupported',
  channelName = '',
  planName = '',
  planTier = '',
  subTierLabel = '',
  accountStatus = '',
  poolSummary = null,
  warningNote = '',
  windows = [],
  resetCards = null,
  wallet = null,
  balances = [],
  summaryText = '',
  reason = '',
  error = '',
  queriedAt = Date.now(),
  cached = false,
} = {}) {
  return {
    ok: Boolean(ok),
    kind,
    adapter,
    channelName: String(channelName || '').trim(),
    planName: String(planName || '').trim(),
    planTier: String(planTier || '').trim(),
    subTierLabel: String(subTierLabel || '').trim(),
    accountStatus: String(accountStatus || '').trim(),
    poolSummary: poolSummary || null,
    warningNote: String(warningNote || '').trim(),
    windows: Array.isArray(windows) ? windows : [],
    resetCards: resetCards || null,
    wallet: wallet || null,
    balances: Array.isArray(balances) ? balances : [],
    summaryText: String(summaryText || '').trim(),
    reason: String(reason || '').trim(),
    error: String(error || '').trim(),
    queriedAt,
    cached: Boolean(cached),
  }
}

const QUOTA_MODEL_TOKEN_LABELS = Object.freeze({
  gpt: 'GPT',
  oss: 'OSS',
  glm: 'GLM',
  ai: 'AI',
  api: 'API',
  mcp: 'MCP',
  tts: 'TTS',
  deepseek: 'DeepSeek',
  minimax: 'MiniMax',
  qwen: 'Qwen',
  qwq: 'QwQ',
  doubao: 'Doubao',
  hunyuan: 'Hunyuan',
  ernie: 'ERNIE',
  chatgpt: 'ChatGPT',
  openai: 'OpenAI',
  claude: 'Claude',
  gemini: 'Gemini',
  kimi: 'Kimi',
  codex: 'Codex',
  coder: 'Coder',
  instruct: 'Instruct',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  ultra: 'Ultra',
  pro: 'Pro',
  flash: 'Flash',
  lite: 'Lite',
  mini: 'Mini',
  nano: 'Nano',
  carbon: 'Carbon',
  neon: 'Neon',
  hydrogen: 'Hydrogen',
  sonar: 'Sonar',
  image: 'Image',
  thinking: 'Thinking',
  preview: 'Preview',
  exp: 'Exp',
  max: 'Max',
  plus: 'Plus',
  turbo: 'Turbo',
  vision: 'Vision',
  audio: 'Audio',
  realtime: 'Realtime',
  embedding: 'Embedding',
})

const QUOTA_MODEL_VERSION_PREFIX_TOKENS = new Set([
  'gemini', 'claude', 'gpt', 'opus', 'sonnet', 'haiku', 'glm', 'qwen', 'qwq', 'deepseek', 'kimi', 'minimax',
  'doubao', 'hunyuan', 'ernie', 'pro', 'flash', 'ultra', 'v',
])

const QUOTA_MODEL_DERIVATIVE_WEIGHTS = Object.freeze([
  ['thinking', 1],
  ['preview', 2],
  ['exp', 2],
  ['experimental', 2],
  ['beta', 2],
  ['alpha', 2],
  ['sonar', 3],
  ['lite', 4],
  ['mini', 4],
  ['nano', 4],
  ['image', 5],
  ['vision', 5],
  ['audio', 5],
  ['tts', 5],
  ['video', 5],
  ['realtime', 5],
  ['embedding', 6],
  ['embed', 6],
])

/**
 * 轻量美化配额分桶内的模型名称：
 * - 若条目已是含空格/大小写的可读显示名（如 `Gemini 3 Flash`），保持原样仅做空白规整；
 * - 若条目是纯小写连字符原始 ID（如 `gemini-4-hydrogen-sonar`、`claude-opus-5-5`、`gpt-5.4-codex`），
 *   转换为统一规范的可读名称，便于双列网格紧凑展示。
 */
function formatQuotaModelName(rawModel) {
  const cleaned = String(rawModel || '').trim().replace(/^models\//i, '').replace(/\s+/g, ' ')
  if (!cleaned) return ''
  const isRawLowerSlug = !/\s/.test(cleaned) && /[-_]/.test(cleaned) && cleaned === cleaned.toLowerCase()
  if (!isRawLowerSlug) return cleaned

  const rawTokens = cleaned.split(/[-_]+/).filter(Boolean)
  if (!rawTokens.length) return cleaned

  const merged = []
  for (let i = 0; i < rawTokens.length; i += 1) {
    const cur = rawTokens[i]
    const next = rawTokens[i + 1]
    const prev = merged.length ? merged[merged.length - 1] : ''
    if (
      /^\d{1,2}$/.test(cur)
      && typeof next === 'string'
      && /^\d{1,2}$/.test(next)
      && QUOTA_MODEL_VERSION_PREFIX_TOKENS.has(prev)
    ) {
      merged.push(`${cur}.${next}`)
      i += 1
    } else {
      merged.push(cur)
    }
  }

  const formattedTokens = merged.map((tok) => {
    if (Object.prototype.hasOwnProperty.call(QUOTA_MODEL_TOKEN_LABELS, tok)) {
      return QUOTA_MODEL_TOKEN_LABELS[tok]
    }
    if (/^\d+(?:\.\d+)?o$/.test(tok)) return tok
    if (/^\d+(?:\.\d+)?[bkm]$/.test(tok)) return tok.toUpperCase()
    if (/^[kmrv]\d+(?:\.\d+)?$/.test(tok)) return tok.toUpperCase()
    if (/^o\d+$/.test(tok)) return tok
    if (/^\d+(?:\.\d+)*$/.test(tok)) return tok
    return tok.charAt(0).toUpperCase() + tok.slice(1)
  })

  let out = ''
  for (let i = 0; i < formattedTokens.length; i += 1) {
    const cur = formattedTokens[i]
    const prev = i > 0 ? formattedTokens[i - 1] : ''
    if (!out) {
      out = cur
    } else if (
      (prev === 'GPT' && (cur === 'OSS' || /^\d/.test(cur)))
      || (prev === 'GLM' && /^\d/.test(cur))
    ) {
      out += `-${cur}`
    } else {
      out += ` ${cur}`
    }
  }
  return out
}

function parseQuotaModelSortKey(rawModel) {
  const clean = String(rawModel || '').trim().replace(/^models\//i, '').replace(/\s+/g, ' ')
  const lower = clean.toLowerCase()

  let familyRank = 99
  if (/\bgemini\b/.test(lower)) familyRank = 1
  else if (/\b(?:claude|opus|sonnet|haiku)\b/.test(lower)) familyRank = 2
  else if (/\b(?:gpt|chatgpt|codex|o[134](?:[\s_-]|$))/.test(lower)) familyRank = 3
  else if (/\bglm\b/.test(lower)) familyRank = 4
  else if (/\b(?:kimi|moonshot)\b|\bk\d/.test(lower)) familyRank = 5
  else if (/\bdeepseek\b/.test(lower)) familyRank = 6
  else if (/\b(?:minimax|abab)\b/.test(lower)) familyRank = 7
  else if (/\b(?:qwen|qwq|tongyi)/.test(lower)) familyRank = 8
  else if (/\b(?:doubao|seed)\b/.test(lower)) familyRank = 9
  else if (/\bhunyuan\b/.test(lower)) familyRank = 10
  else if (/\b(?:ernie|wenxin)\b/.test(lower)) familyRank = 11
  else if (/\bstep/.test(lower)) familyRank = 12
  else if (/\byi\b/.test(lower)) familyRank = 13

  const verProbe = lower
    .replace(/\b20\d{4,6}\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?[bkm]\b/g, ' ')
    .replace(/\b(qwen|qwq|glm|kimi|doubao|hunyuan|ernie)(?=\d)/g, '$1-')
  let versionMajor = -1
  let versionMinor = -1
  let versionSub = 0
  const dottedMatch = /(?:^|[\s_-])(?:k|v|m|r|o)?(\d{1,2})\.(\d{1,2})(?=$|[\s_-]|[a-z])/i.exec(verProbe)
  if (dottedMatch) {
    versionMajor = Number(dottedMatch[1])
    versionMinor = Number(dottedMatch[2])
  } else {
    const dashedMatch = /(?:^|[\s_-])(\d{1,2})-(\d{1,2})(?=$|[\s_-])/.exec(verProbe)
    if (dashedMatch) {
      versionMajor = Number(dashedMatch[1])
      versionMinor = Number(dashedMatch[2])
    } else {
      const singleMatch = /(?:^|[\s_-])(?:k|v|m|r|o)?(\d{1,2})(o)?(?=$|[\s_-])/i.exec(verProbe)
      if (singleMatch) {
        versionMajor = Number(singleMatch[1])
        versionMinor = 0
        versionSub = singleMatch[2] ? 1 : 0
      }
    }
  }

  const tokens = new Set(lower.split(/[^a-z0-9.]+/).filter(Boolean))
  let maxDerivativeWeight = 0
  let derivativeCount = 0
  for (const [marker, weight] of QUOTA_MODEL_DERIVATIVE_WEIGHTS) {
    if (tokens.has(marker)) {
      derivativeCount += 1
      if (weight > maxDerivativeWeight) maxDerivativeWeight = weight
    }
  }
  const isDerivative = derivativeCount > 0 ? 1 : 0
  const derivativePenalty = maxDerivativeWeight * 10 + derivativeCount

  let tierRank = 7
  if (tokens.has('ultra')) tierRank = 1
  else if (tokens.has('opus')) tierRank = 2
  else if (tokens.has('max')) tierRank = 3
  else if (tokens.has('pro')) tierRank = 4
  else if (tokens.has('carbon')) tierRank = 5
  else if (tokens.has('neon')) tierRank = 6
  else if (tokens.has('hydrogen')) tierRank = 7
  else if (tokens.has('sonnet')) tierRank = 8
  else if (tokens.has('codex')) tierRank = 9
  else if (tokens.has('plus')) tierRank = 10
  else if (tokens.has('flash')) tierRank = 11
  else if (tokens.has('haiku')) tierRank = 12
  else if (tokens.has('oss')) tierRank = 20

  return {
    familyRank,
    versionMajor,
    versionMinor,
    versionSub,
    isDerivative,
    tierRank,
    derivativePenalty,
    lower,
  }
}

/**
 * 确定性模型排序与去重：
 * 1. 按家族分组（Gemini / Claude / GPT / GLM / Kimi / DeepSeek / MiniMax / 其他）；
 * 2. 同家族内按代际与版本号从新到旧倒序（如 4 > 3.8 > 3.7 > 3.5 > 3.1 > 3 > 2.5）；
 * 3. 同代内主力/旗舰编码模型优先，衍生专用变体（Thinking/Preview/Sonar/Lite/Image）靠后；
 * 4. 默认附带轻量名称美化，并按标准化名称去重。
 */
function sortQuotaModels(models, { format = true } = {}) {
  if (!Array.isArray(models) || !models.length) return []
  const seen = new Map()
  for (const raw of models) {
    const trimmed = String(raw || '').trim()
    if (!trimmed) continue
    const display = format ? formatQuotaModelName(trimmed) : trimmed
    if (!display) continue
    const dedupKey = formatQuotaModelName(trimmed).toLowerCase()
    const existing = seen.get(dedupKey)
    if (!existing) {
      seen.set(dedupKey, {
        display,
        isRawSlug: !/\s/.test(trimmed) && trimmed === trimmed.toLowerCase(),
        sortKey: parseQuotaModelSortKey(trimmed),
      })
    } else if (existing.isRawSlug && !(!/\s/.test(trimmed) && trimmed === trimmed.toLowerCase())) {
      existing.display = display
      existing.isRawSlug = false
    }
  }

  return [...seen.values()]
    .sort((a, b) => {
      const ka = a.sortKey
      const kb = b.sortKey
      if (ka.familyRank !== kb.familyRank) return ka.familyRank - kb.familyRank
      if (ka.versionMajor !== kb.versionMajor) return kb.versionMajor - ka.versionMajor
      if (ka.versionMinor !== kb.versionMinor) return kb.versionMinor - ka.versionMinor
      if (ka.versionSub !== kb.versionSub) return kb.versionSub - ka.versionSub
      if (ka.isDerivative !== kb.isDerivative) return ka.isDerivative - kb.isDerivative
      if (ka.tierRank !== kb.tierRank) return ka.tierRank - kb.tierRank
      if (ka.derivativePenalty !== kb.derivativePenalty) return ka.derivativePenalty - kb.derivativePenalty
      const la = a.display.toLowerCase()
      const lb = b.display.toLowerCase()
      if (la < lb) return -1
      if (la > lb) return 1
      return 0
    })
    .map(item => item.display)
}

function normalizeQuotaValueUnit(rawUnit = '') {
  const lower = String(rawUnit || '').trim().toLowerCase()
  if (lower === 'rmb') return 'cny'
  return lower
}

function makeWindow({
  id,
  windowType = 'other',
  cycleKind = '',
  family = '',
  bucketId = '',
  label = '',
  usedPercent = null,
  remainingPercent = null,
  usedValue = null,
  limitValue = null,
  remainingValue = null,
  valueUnit = '',
  valueText = '',
  resetsAt = null,
  inactive = false,
  unavailable = false,
  groupItem = false,
  modelCount = 0,
  models = [],
} = {}) {
  const used = unavailable ? null : clampPercent(usedPercent)
  const remaining = unavailable
    ? null
    : (remainingPercent !== null && remainingPercent !== undefined
      ? clampPercent(remainingPercent)
      : (used !== null ? clampPercent(100 - used) : null))
  const normalizedModels = !unavailable && Array.isArray(models)
    ? sortQuotaModels(models).slice(0, MAX_QUOTA_WINDOW_MODELS)
    : []
  const resolvedModelCount = unavailable
    ? 0
    : (Number.isFinite(modelCount) && modelCount > 0 ? modelCount : normalizedModels.length)
  return {
    id: String(id || windowType || 'window'),
    windowType,
    cycleKind: String(cycleKind || '').trim(),
    family: String(family || '').trim(),
    bucketId: String(bucketId || '').trim(),
    label: String(label || '').trim(),
    usedPercent: used,
    remainingPercent: remaining,
    usedValue: toFiniteNumber(usedValue),
    limitValue: toFiniteNumber(limitValue),
    remainingValue: toFiniteNumber(remainingValue),
    valueUnit: normalizeQuotaValueUnit(valueUnit),
    valueText: scrubQuotaText(valueText),
    resetsAt: unavailable ? null : extractResetTime(resetsAt),
    inactive: Boolean(inactive),
    unavailable: Boolean(unavailable),
    groupItem: Boolean(groupItem),
    modelCount: resolvedModelCount,
    models: normalizedModels,
  }
}

// ---------------------------------------------------------------------------
// 路由识别：根据 (provider, authMode, baseUrl, apiKeyPrefix) 判定适配器
// ---------------------------------------------------------------------------

function resolveQuotaRoute({ provider = '', authMode = 'apiKey', baseUrl = '', hasKey = false } = {}) {
  const normalizedProvider = String(provider || '').trim().toLowerCase()
  const mode = authMode === 'account' ? 'account' : 'apiKey'

  if (mode === 'account') {
    if (normalizedProvider === 'antigravity') {
      return { adapter: 'antigravity-account' }
    }
    if (normalizedProvider === 'codebuddy') {
      return { adapter: 'codebuddy-account' }
    }
    return { adapter: 'account-unsupported' }
  }

  if (!hasKey) {
    return { adapter: 'not-configured' }
  }

  const parsed = parseHttpUrl(baseUrl)
  if (!parsed) {
    return { adapter: 'unsupported' }
  }

  const host = parsed.hostname.toLowerCase()
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
  const origin = `${parsed.protocol}//${parsed.host}`

  if (host === 'api.kimi.com' || (host.endsWith('.kimi.com') && pathname.toLowerCase().startsWith('/coding'))) {
    return {
      adapter: 'kimi-coding-plan',
      origin,
      quotaUrl: `${origin}/coding/v1/usages`,
    }
  }

  if (host.includes('bigmodel.cn') || host === 'api.z.ai' || host.endsWith('.z.ai')) {
    const quotaOrigin = host.includes('bigmodel.cn') ? 'https://open.bigmodel.cn' : 'https://api.z.ai'
    return {
      adapter: 'zhipu-coding-plan',
      origin: quotaOrigin,
      quotaUrl: `${quotaOrigin}/api/monitor/usage/quota/limit`,
      resetCardsUrl: `${quotaOrigin}/api/biz/customer-package-reset/list?targetType=PERSONAL`,
    }
  }

  if (host.includes('minimaxi.com') || host.includes('minimax.cn') || host.includes('minimax.io')) {
    const quotaOrigin = host.includes('minimax.io') ? 'https://api.minimax.io' : 'https://api.minimaxi.com'
    return {
      adapter: 'minimax-coding-plan',
      origin: quotaOrigin,
      quotaUrl: `${quotaOrigin}/v1/api/openplatform/coding_plan/remains`,
    }
  }

  const lowerPath = pathname.toLowerCase()
  if (lowerPath === '/codingplan_v1' || lowerPath.startsWith('/codingplan_v1/')) {
    const proxyBase = `${origin}/antigravity`
    const codingPlanBase = `${origin}/codingplan_v1`
    return {
      adapter: 'mindcraft-internal-antigravity',
      origin,
      proxyBase,
      quotaUrl: `${codingPlanBase}/quotas`,
      fallbackQuotaUrl: `${proxyBase}/quotas`,
    }
  }

  if (lowerPath === '/antigravity' || lowerPath.startsWith('/antigravity/')) {
    const proxyBase = `${origin}/antigravity`
    return {
      adapter: 'mindcraft-internal-antigravity',
      origin,
      proxyBase,
      quotaUrl: `${proxyBase}/quotas`,
    }
  }

  if (host === 'api.mindcraft.com.cn' || host.endsWith('.mindcraft.com.cn')) {
    return {
      adapter: 'mindcraft-balance',
      origin,
      quotaUrl: `${origin}/user/balance`,
    }
  }

  if (host === 'api.deepseek.com' || host.endsWith('.deepseek.com')) {
    return {
      adapter: 'deepseek-balance',
      origin: 'https://api.deepseek.com',
      quotaUrl: 'https://api.deepseek.com/user/balance',
    }
  }

  if (host === 'api.moonshot.cn' || host === 'api.moonshot.ai') {
    return {
      adapter: 'moonshot-balance',
      origin,
      quotaUrl: `${origin}/v1/users/me/balance`,
    }
  }

  return { adapter: 'unsupported', origin }
}

// ---------------------------------------------------------------------------
// 各供应商响应解析器（纯函数，便于单测直接覆盖所有边界）
// ---------------------------------------------------------------------------

function parseKimiCodingPayload(body, { channelName = '', queriedAt = Date.now() } = {}) {
  if (!body || typeof body !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'kimi-coding-plan', channelName,
      planName: 'Kimi Coding Plan', reason: 'parse_error', queriedAt,
    })
  }

  const windows = []
  const limit5hRatio = toFiniteNumber(body?.usages?.limit_5h?.used_ratio)
  const limitsArr = Array.isArray(body.limits) ? body.limits : []

  if (limitsArr.length > 0) {
    limitsArr.forEach((item, idx) => {
      const detail = item && typeof item.detail === 'object' ? item.detail : null
      if (!detail && limit5hRatio === null) return
      const limit = toFiniteNumber(detail?.limit)
      const remaining = toFiniteNumber(detail?.remaining)
      const usedFromDetail = toFiniteNumber(detail?.used)
      const computedUsed = usedFromDetail !== null
        ? usedFromDetail
        : (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null)
      const pctFromRatio = idx === 0 && limit5hRatio !== null ? limit5hRatio * 100 : null
      const pctFromDetail = limit !== null && limit > 0 && computedUsed !== null
        ? (computedUsed / limit) * 100
        : null
      const usedPct = pctFromRatio !== null ? pctFromRatio : pctFromDetail
      if (usedPct === null) return
      windows.push(makeWindow({
        id: idx === 0 ? 'five_hour' : `five_hour_${idx}`,
        windowType: 'five_hour',
        usedPercent: usedPct,
        usedValue: computedUsed,
        limitValue: limit,
        remainingValue: remaining,
        resetsAt: body?.usages?.limit_5h?.reset_time ?? detail?.resetTime,
      }))
    })
  } else if (limit5hRatio !== null) {
    windows.push(makeWindow({
      id: 'five_hour',
      windowType: 'five_hour',
      usedPercent: limit5hRatio * 100,
      resetsAt: body?.usages?.limit_5h?.reset_time,
    }))
  }

  const monthTotalObj = body?.usages?.limit_month_total
    ?? body?.usages?.limit_total
    ?? body?.usages?.limit_month_code
    ?? null
  const totalRatio = toFiniteNumber(monthTotalObj?.used_ratio)
  const limit7dRatio = toFiniteNumber(body?.usages?.limit_7d?.used_ratio)
  const usageObj = body.usage && typeof body.usage === 'object' ? body.usage : null

  if (totalRatio !== null) {
    windows.push(makeWindow({
      id: 'total_limit',
      windowType: 'total_limit',
      usedPercent: totalRatio * 100,
      resetsAt: monthTotalObj?.reset_time ?? monthTotalObj?.resetTime,
    }))
  } else if (!monthTotalObj && limit7dRatio !== null) {
    const limit = toFiniteNumber(usageObj?.limit)
    const remaining = toFiniteNumber(usageObj?.remaining)
    const usedFromObj = toFiniteNumber(usageObj?.used)
    const computedUsed = usedFromObj !== null
      ? usedFromObj
      : (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null)
    windows.push(makeWindow({
      id: 'weekly_limit',
      windowType: 'weekly_limit',
      cycleKind: '7d',
      usedPercent: limit7dRatio * 100,
      usedValue: computedUsed,
      limitValue: limit,
      remainingValue: remaining,
      resetsAt: body?.usages?.limit_7d?.reset_time ?? usageObj?.resetTime,
    }))
  } else if (!monthTotalObj && usageObj) {
    const limit = toFiniteNumber(usageObj.limit)
    const remaining = toFiniteNumber(usageObj.remaining)
    const usedFromObj = toFiniteNumber(usageObj.used)
    const computedUsed = usedFromObj !== null
      ? usedFromObj
      : (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null)
    const pctFromObj = limit !== null && limit > 0 && computedUsed !== null
      ? (computedUsed / limit) * 100
      : null
    if (pctFromObj !== null) {
      windows.push(makeWindow({
        id: 'total_limit',
        windowType: 'total_limit',
        usedPercent: pctFromObj,
        usedValue: computedUsed,
        limitValue: limit,
        remainingValue: remaining,
        resetsAt: usageObj.resetTime ?? usageObj.reset_time,
      }))
    }
  }

  if (windows.length === 0) {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'kimi-coding-plan', channelName,
      planName: 'Kimi Coding Plan', reason: 'auth_or_plan_mismatch', queriedAt,
    })
  }

  const rawTier = body?.plan?.tier || body?.plan?.name || body?.subscription?.tier || body?.subscription?.name || body?.tier || body?.level || ''
  const planTier = normalizeTierBadge(rawTier)
  const wallet = parseBoosterWallet(body.booster_wallet)

  return createBaseSnapshot({
    ok: true,
    kind: 'windowed_plan',
    adapter: 'kimi-coding-plan',
    channelName,
    planName: 'Kimi Coding Plan',
    planTier,
    windows,
    wallet,
    queriedAt,
  })
}

function parseBoosterWallet(bw) {
  if (!bw || typeof bw !== 'object') return null
  const status = String(bw.status || '').trim()
  const enabled = typeof bw.enabled === 'boolean'
    ? bw.enabled
    : Boolean(status && status !== 'STATUS_DISABLED' && !/disabled|inactive|off/i.test(status))
  const leftCents = toFiniteNumber(
    bw.price_in_cents
    ?? bw.priceInCents
    ?? bw.combinedMoneyLeft?.priceInCents
    ?? bw.combined_money_left?.price_in_cents,
  )
  const directBalance = toFiniteNumber(bw.raw_balance ?? bw.rawBalance ?? bw.balance)
  const rawBalance = leftCents !== null
    ? Math.round(leftCents) / 100
    : (directBalance !== null ? directBalance : 0)
  const rawCurrency = String(
    bw.currency
    || bw.combinedMoneyLeft?.currency
    || bw.combined_money_left?.currency
    || 'CNY',
  ).toUpperCase()
  const currency = rawCurrency.includes('USD') ? 'USD' : 'CNY'
  const symbol = currency === 'USD' ? '$' : '¥'
  const customText = typeof bw.balance_text === 'string' && bw.balance_text.trim()
    ? bw.balance_text.trim()
    : (typeof bw.balanceText === 'string' && bw.balanceText.trim() ? bw.balanceText.trim() : '')
  return {
    reported: true,
    enabled,
    status: enabled ? 'enabled' : 'disabled',
    currency,
    rawBalance,
    balanceText: customText || `${symbol}${rawBalance.toFixed(2)}`,
  }
}

function parseZhipuResetCards(cardsBody) {
  if (!cardsBody || typeof cardsBody !== 'object') return null
  if (cardsBody.success === false) return null
  const code = toFiniteNumber(cardsBody.code)
  if (code !== null && code !== 200) return null
  const data = cardsBody.data
  if (!data || typeof data !== 'object') return null

  const hasFields = Array.isArray(data.fiveHourResets) || Array.isArray(data.weekResets)
  if (!hasFields) return null

  const summarizePool = (id, list) => {
    const arr = Array.isArray(list) ? list : []
    const available = arr.filter(card => card && (card.available === true || card.available === undefined))
    const sortedExpiry = available
      .map(card => toFiniteNumber(card.expireTime) ?? extractResetTime(card.expireTime))
      .map(val => extractResetTime(val))
      .filter(Boolean)
      .sort()
    return {
      id,
      availableCount: available.length,
      totalCount: arr.length,
      expiresAt: sortedExpiry[0] || null,
    }
  }

  const lastFiveHourResetAt = extractResetTime(data.lastFiveHourResetTime)
  const lastWeekResetAt = extractResetTime(data.lastWeekResetTime)
  return {
    reported: true,
    items: [
      summarizePool('five_hour', data.fiveHourResets),
      summarizePool('weekly_limit', data.weekResets),
    ],
    lastFiveHourResetAt,
    lastWeekResetAt,
    lastResetAt: lastWeekResetAt || lastFiveHourResetAt || null,
  }
}

function parseZhipuCodingPayload(body, cardsBody = null, { channelName = '', secrets = [], queriedAt = Date.now() } = {}) {
  if (!body || typeof body !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'zhipu-coding-plan', channelName,
      planName: 'GLM Coding Plan', reason: 'parse_error', queriedAt,
    })
  }

  const code = toFiniteNumber(body.code)
  if (body.success === false || (code !== null && code !== 200)) {
    const msg = scrubQuotaText(body.msg || body.message || '', secrets)
    const isRateLimit = code === 429 || /频率|限流|frequent|rate\s*limit/i.test(msg)
    return createBaseSnapshot({
      ok: false,
      kind: 'error',
      adapter: 'zhipu-coding-plan',
      channelName,
      planName: 'GLM Coding Plan',
      reason: isRateLimit ? 'rate_limited' : 'auth_or_plan_mismatch',
      error: msg,
      queriedAt,
    })
  }

  const data = body.data
  if (!data || typeof data !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'zhipu-coding-plan', channelName,
      planName: 'GLM Coding Plan', reason: 'auth_or_plan_mismatch', queriedAt,
    })
  }

  const rawLimits = Array.isArray(data.limits) ? data.limits : []
  let fiveHourEntry = null
  let weeklyEntry = null
  const unclassified = []
  let mcpWindow = null

  for (const item of rawLimits) {
    if (!item || typeof item !== 'object') continue
    const typeUpper = String(item.type || '').trim().toUpperCase()
    const total = toFiniteNumber(item.usage)
    const remaining = toFiniteNumber(item.remaining)
    // currentValue 缺失时按「总量 − 剩余」推导已用
    let current = toFiniteNumber(item.currentValue)
    if (current === null && total !== null && remaining !== null) {
      current = Math.max(0, total - remaining)
    }
    const pctRaw = toFiniteNumber(item.percentage)
    let computedPct = pctRaw
    if (total !== null && total > 0 && current !== null && (pctRaw === null || (pctRaw === 0 && current > 0))) {
      // 上游 percentage 缺失，或为整数截断后的 0（真实可能是 0.6%）：用 current / total 还原小数百分比
      computedPct = (current / total) * 100
    }

    if (typeUpper === 'TIME_LIMIT' || typeUpper === 'MCP_LIMIT') {
      if (computedPct !== null && !mcpWindow) {
        mcpWindow = makeWindow({
          id: 'mcp_monthly',
          windowType: 'monthly',
          label: 'MCP',
          usedPercent: computedPct,
          usedValue: current,
          limitValue: total,
          remainingValue: remaining,
          valueUnit: 'calls',
          resetsAt: item.nextResetTime,
        })
      }
      continue
    }

    if (typeUpper !== 'TOKENS_LIMIT' && typeUpper !== 'CREDIT_LIMIT') continue
    if (computedPct === null) continue

    const unit = toFiniteNumber(item.unit)
    const num = toFiniteNumber(item.number)
    // nextResetTime 可能是毫秒时间戳，也可能是 'YYYY-MM-DD HH:mm:ss' / ISO 字符串：统一折算后参与兜底排序
    const resetMs = toFiniteNumber(item.nextResetTime) ?? toEpochMs(item.nextResetTime)
    const entry = {
      usedPercent: computedPct,
      usedValue: current,
      limitValue: total,
      remainingValue: remaining,
      resetsAt: item.nextResetTime,
      resetMs,
      unit,
      num,
    }

    // 5 小时窗口：unit 3（小时）/ 无 unit 但 number 5。
    // 周窗口：unit 6（周）/ 天单位 × 7（unit 4、5 且 number 7）/ 无 unit 但 number 7——统一写作
    // `unit === 6 || (num === 7 && unit !== 3)`，与 5 小时判定互斥；否则 7 天周窗口在没有 5h 槽位时
    // 会落入 unclassified，被兜底启发式误当成 five_hour。
    const isFiveHourRow = unit === 3 || (unit === null && num === 5)
    const isWeeklyRow = unit === 6 || (num === 7 && unit !== 3)
    if (isFiveHourRow && !fiveHourEntry) {
      fiveHourEntry = entry
    } else if (isWeeklyRow && !weeklyEntry) {
      weeklyEntry = entry
    } else {
      unclassified.push(entry)
    }
  }

  // 兜底启发式（对齐 cc-switch）：无 nextResetTime 的优先归 five_hour，其余按 resetMs 升序填空槽
  unclassified.sort((a, b) => {
    const av = a.resetMs === null ? -1e15 : a.resetMs
    const bv = b.resetMs === null ? -1e15 : b.resetMs
    return av - bv
  })
  for (const entry of unclassified) {
    if (!fiveHourEntry) fiveHourEntry = entry
    else if (!weeklyEntry) weeklyEntry = entry
  }

  const windows = []
  if (fiveHourEntry) {
    const resetsAt = extractResetTime(fiveHourEntry.resetsAt)
    windows.push(makeWindow({
      id: 'five_hour',
      windowType: 'five_hour',
      usedPercent: fiveHourEntry.usedPercent,
      usedValue: fiveHourEntry.usedValue,
      limitValue: fiveHourEntry.limitValue,
      remainingValue: fiveHourEntry.remainingValue,
      valueUnit: 'points',
      resetsAt,
      inactive: resetsAt === null && clampPercent(fiveHourEntry.usedPercent) === 0,
    }))
  }
  if (weeklyEntry) {
    windows.push(makeWindow({
      id: 'weekly_limit',
      windowType: 'weekly_limit',
      usedPercent: weeklyEntry.usedPercent,
      usedValue: weeklyEntry.usedValue,
      limitValue: weeklyEntry.limitValue,
      remainingValue: weeklyEntry.remainingValue,
      valueUnit: 'points',
      resetsAt: weeklyEntry.resetsAt,
    }))
  }
  if (mcpWindow) {
    windows.push(mcpWindow)
  }

  if (windows.length === 0) {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'zhipu-coding-plan', channelName,
      planName: 'GLM Coding Plan', reason: 'auth_or_plan_mismatch', queriedAt,
    })
  }

  const planTier = normalizeTierBadge(data.level, ZHIPU_LEVEL_BADGES)
  const resetCards = parseZhipuResetCards(cardsBody)

  return createBaseSnapshot({
    ok: true,
    kind: 'windowed_plan',
    adapter: 'zhipu-coding-plan',
    channelName,
    planName: 'GLM Coding Plan',
    planTier,
    windows,
    resetCards,
    queriedAt,
  })
}

function parseMinimaxCodingPayload(body, { channelName = '', secrets = [], queriedAt = Date.now() } = {}) {
  if (!body || typeof body !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'minimax-coding-plan', channelName,
      planName: 'MiniMax Coding Plan', reason: 'parse_error', queriedAt,
    })
  }

  const statusCode = toFiniteNumber(body?.base_resp?.status_code)
  if (statusCode !== null && statusCode !== 0) {
    return createBaseSnapshot({
      ok: false,
      kind: 'error',
      adapter: 'minimax-coding-plan',
      channelName,
      planName: 'MiniMax Coding Plan',
      reason: 'auth_or_plan_mismatch',
      error: scrubQuotaText(body?.base_resp?.status_msg || '', secrets),
      queriedAt,
    })
  }

  const remains = Array.isArray(body.model_remains) ? body.model_remains : []
  const general = remains.find(item => String(item?.model_name || '').toLowerCase() === 'general') || remains[0]
  if (!general || typeof general !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'minimax-coding-plan', channelName,
      planName: 'MiniMax Coding Plan', reason: 'auth_or_plan_mismatch', queriedAt,
    })
  }

  const windows = []
  const rem5h = toFiniteNumber(general.current_interval_remaining_percent)
  if (rem5h !== null) {
    windows.push(makeWindow({
      id: 'five_hour',
      windowType: 'five_hour',
      usedPercent: 100 - rem5h,
      remainingPercent: rem5h,
      resetsAt: general.end_time,
    }))
  }
  if (toFiniteNumber(general.current_weekly_status) === 1) {
    const remWeek = toFiniteNumber(general.current_weekly_remaining_percent)
    if (remWeek !== null) {
      windows.push(makeWindow({
        id: 'weekly_limit',
        windowType: 'weekly_limit',
        usedPercent: 100 - remWeek,
        remainingPercent: remWeek,
        resetsAt: general.weekly_end_time,
      }))
    }
  }

  if (!windows.length) {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: 'minimax-coding-plan', channelName,
      planName: 'MiniMax Coding Plan', reason: 'auth_or_plan_mismatch', queriedAt,
    })
  }

  const planTier = normalizeTierBadge(body.plan_name || body.tier || body.level || '')
  return createBaseSnapshot({
    ok: true,
    kind: 'windowed_plan',
    adapter: 'minimax-coding-plan',
    channelName,
    planName: 'MiniMax Coding Plan',
    planTier,
    windows,
    queriedAt,
  })
}

function parseCashBalancePayload(body, {
  adapter = 'deepseek-balance',
  planName = 'API',
  channelName = '',
  queriedAt = Date.now(),
} = {}) {
  if (!body || typeof body !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter, channelName, planName, reason: 'parse_error', queriedAt,
    })
  }

  // DeepSeek / MindCraft DRF 与 codingplan_v1 混合池均兼容 snake_case / camelCase 余额条目。
  const rawBalanceInfos = Array.isArray(body.balance_infos)
    ? body.balance_infos
    : (Array.isArray(body.balances) ? body.balances : [])
  if (rawBalanceInfos.length > 0) {
    const subKind = adapter === 'mindcraft-balance' ? 'mindcraft' : 'deepseek'
    const balances = rawBalanceInfos.filter(info => info && typeof info === 'object').map((info) => {
      const currency = String(info.currency || body.currency || 'CNY').trim()
      const rawTotal = info.total_balance
        ?? info.totalBalance
        ?? info.available_balance
        ?? info.availableBalance
        ?? info.topped_up_balance
        ?? info.toppedUpBalance
        ?? 0
      const numVal = toFiniteNumber(rawTotal)
      const isAvailable = info.is_available ?? info.isAvailable ?? body.is_available ?? body.isAvailable ?? true
      const unlimited = currency.toLowerCase() === 'points' && isAvailable && numVal !== null && numVal < 0
      const toppedUp = info.topped_up_balance ?? info.toppedUpBalance
      const granted = info.granted_balance ?? info.grantedBalance
      return {
        currency,
        totalBalance: String(rawTotal ?? '0'),
        toppedUpBalance: toppedUp != null ? String(toppedUp) : '',
        grantedBalance: granted != null ? String(granted) : '',
        unlimited,
        isAvailable: Boolean(isAvailable),
        subKind,
      }
    })
    if (balances.length > 0) {
      return createBaseSnapshot({
        ok: true,
        kind: 'cash_balance',
        adapter,
        channelName,
        planName,
        planTier: '',
        balances,
        queriedAt,
      })
    }
  }

  const directTotal = body.total_balance ?? body.totalBalance ?? body.available_balance ?? body.availableBalance
  if (toFiniteNumber(directTotal) !== null) {
    const currency = String(body.currency || 'CNY').trim()
    const isAvailable = Boolean(body.is_available ?? body.isAvailable ?? Number(directTotal) > 0)
    const toppedUp = body.topped_up_balance ?? body.toppedUpBalance
    const granted = body.granted_balance ?? body.grantedBalance
    return createBaseSnapshot({
      ok: true,
      kind: 'cash_balance',
      adapter,
      channelName,
      planName,
      balances: [{
        currency,
        totalBalance: String(directTotal),
        toppedUpBalance: toppedUp != null ? String(toppedUp) : '',
        grantedBalance: granted != null ? String(granted) : '',
        unlimited: currency.toLowerCase() === 'points' && isAvailable && Number(directTotal) < 0,
        isAvailable,
        subKind: adapter === 'mindcraft-balance' ? 'mindcraft' : 'deepseek',
      }],
      queriedAt,
    })
  }

  // Moonshot `/v1/users/me/balance` shape: { data: { available_balance, cash_balance, voucher_balance } }
  const moonData = body.data && typeof body.data === 'object' ? body.data : null
  if (moonData && toFiniteNumber(moonData.available_balance) !== null) {
    const avail = Number(moonData.available_balance)
    const cash = toFiniteNumber(moonData.cash_balance)
    const voucher = toFiniteNumber(moonData.voucher_balance)
    return createBaseSnapshot({
      ok: true,
      kind: 'cash_balance',
      adapter,
      channelName,
      planName,
      balances: [{
        currency: 'CNY',
        totalBalance: avail.toFixed(2),
        toppedUpBalance: cash !== null ? cash.toFixed(2) : '',
        grantedBalance: voucher !== null ? voucher.toFixed(2) : '',
        unlimited: false,
        isAvailable: avail > 0,
        subKind: 'moonshot',
      }],
      queriedAt,
    })
  }

  return createBaseSnapshot({
    ok: false, kind: 'error', adapter, channelName, planName, reason: 'parse_error', queriedAt,
  })
}

/**
 * 解析 Antigravity 配额与订阅套餐层级。
 * 同时兼容两种结构：
 *   A) mindcraft-drf `internal_key_quotas.py` 快照（`items[0]` 或单账号对象：`plan_type`, `plan_label`,
 *      `current_tier_type`, `current_tier_label`, `quotas[]`, `weekly_quotas[]`, `reset_cards[]`）
 *   B) Google Cloud Code / `agy usage --json` 原生结构（`paidTier`/`paid_tier`, `currentTier`,
 *      `groups[].buckets[]`, `models[id].quotaInfo`, `bankedResets`/`banked_resets`）
 */
function resolveAntigravityPlanInfo(obj = {}) {
  const targetProvider = resolveQuotaPoolItemProvider(obj)
  const isNonAgyProvider = Boolean(targetProvider && targetProvider !== 'antigravity')
  const paidRaw = obj.paidTier || obj.paid_tier || obj.plan || null
  const currentRaw = obj.currentTier || obj.current_tier || null

  let paidId = ''
  let paidName = ''
  if (paidRaw && typeof paidRaw === 'object') {
    paidId = String(paidRaw.id || paidRaw.type || '').trim()
    paidName = String(paidRaw.name || paidRaw.displayName || paidRaw.label || '').trim()
  } else if (typeof paidRaw === 'string') {
    paidId = paidRaw.trim()
  }
  if (!paidId && typeof obj.plan_type === 'string') paidId = obj.plan_type.trim()
  if (!paidName && typeof obj.plan_label === 'string') paidName = obj.plan_label.trim()
  if (!paidName && typeof obj.planLabel === 'string') paidName = obj.planLabel.trim()
  if (!paidName && typeof obj.tierDisplayName === 'string') paidName = obj.tierDisplayName.trim()
  if (!paidId && typeof obj.g1Tier === 'string') paidId = obj.g1Tier.trim()

  const providerLabel = String(obj.provider_label || obj.providerLabel || '').trim()
  const planName = isNonAgyProvider
    ? (paidName || providerLabel || CLOUDCODE_PLAN_LABELS[paidId] || POOL_PROVIDER_DEFAULT_PLAN_NAMES[targetProvider] || targetProvider)
    : (paidName || CLOUDCODE_PLAN_LABELS[paidId] || 'Antigravity')

  const explicitTierRaw = String(obj.plan_tier || obj.planTier || obj.level || obj.tier || paidId || '').trim()
  let planTier = ''
  if (targetProvider === 'zhipu') {
    planTier = normalizeTierBadge(explicitTierRaw, ZHIPU_LEVEL_BADGES)
  } else if (isNonAgyProvider) {
    planTier = CLOUDCODE_TIER_BADGES[explicitTierRaw]
      || (explicitTierRaw && explicitTierRaw.toLowerCase() !== planName.toLowerCase() && explicitTierRaw.toLowerCase() !== targetProvider
        ? normalizeTierBadge(explicitTierRaw, ZHIPU_LEVEL_BADGES)
        : '')
  } else {
    planTier = CLOUDCODE_TIER_BADGES[paidId] || (paidId && !CLOUDCODE_PLAN_LABELS[paidId] ? normalizeTierBadge(paidId) : '')
  }

  let currentId = ''
  let currentName = ''
  if (currentRaw && typeof currentRaw === 'object') {
    currentId = String(currentRaw.id || '').trim()
    currentName = String(currentRaw.name || currentRaw.displayName || '').trim()
  } else if (typeof currentRaw === 'string') {
    currentId = currentRaw.trim()
  }
  if (!currentId && typeof obj.current_tier_type === 'string') currentId = obj.current_tier_type.trim()
  if (!currentName && typeof obj.current_tier_label === 'string') currentName = obj.current_tier_label.trim()
  const resolvedCurrent = currentName || CLOUDCODE_PLAN_LABELS[currentId] || currentId
  const explicitSubTier = String(obj.sub_tier_label || obj.subTierLabel || '').trim()
  const subTierLabel = explicitSubTier
    || (resolvedCurrent && resolvedCurrent !== planName && currentId !== paidId
      ? (isNonAgyProvider ? resolvedCurrent : `Code Assist: ${resolvedCurrent}`)
      : '')

  return { planName, planTier, subTierLabel }
}

const QUOTA_MODEL_SNAPSHOT_SUFFIX_RE = /(?:-(?:latest|202\d{5}|0\d{3}|1[0-2]\d{2})|-(?:minimal|low|medium|high|xhigh|max|ultra|thinking))$/i

function normalizeQuotaModelForms(rawModel = '') {
  const exact = String(rawModel || '').trim().toLowerCase().replace(/^models\//, '')
  if (!exact) return { exact: '', base: '', slug: '', familyStem: '' }
  const base = exact.replace(QUOTA_MODEL_EFFORT_SUFFIX_RE, '') || exact
  const tail = exact.includes('/') ? exact.slice(exact.lastIndexOf('/') + 1) : exact
  let slug = tail.replace(/:[^:\s/]+$/, '')
  while (QUOTA_MODEL_SNAPSHOT_SUFFIX_RE.test(slug)) {
    const next = slug.replace(QUOTA_MODEL_SNAPSHOT_SUFFIX_RE, '')
    if (!next || next === slug) break
    slug = next
  }
  slug = slug || base || exact
  const familyStem = slug.replace(/[-_.]?(?:v?\d+(?:\.\d+)*.*)$/, '') || slug
  return { exact, base, slug, familyStem }
}

const QUOTA_POOL_PROVIDER_ALIASES = Object.freeze({
  glm: 'zhipu',
  bigmodel: 'zhipu',
  zhipuai: 'zhipu',
  'zhipu-ai': 'zhipu',
  chatglm: 'zhipu',
  zai: 'zhipu',
  'z.ai': 'zhipu',
  'z-ai': 'zhipu',
  'zai-org': 'zhipu',
  'glm-coding': 'zhipu',
  'glm-coding-plan': 'zhipu',
  'zhipu-coding': 'zhipu',
  'zhipu-coding-plan': 'zhipu',
  moonshot: 'kimi',
  moonshotai: 'kimi',
  minimaxai: 'minimax',
  minimaxi: 'minimax',
  openai: 'codex',
  chatgpt: 'codex',
  bailian: 'bailian',
  dashscope: 'bailian',
  aliyun: 'bailian',
  qwen: 'bailian',
  qwq: 'bailian',
  tongyi: 'bailian',
  volc: 'volcengine',
  ark: 'volcengine',
  doubao: 'volcengine',
  'deepseek-ai': 'deepseek',
  tencent: 'hunyuan',
  lkeap: 'hunyuan',
  qianfan: 'ernie',
  wenxin: 'ernie',
  lingyi: 'yi',
  '01ai': 'yi',
  '01-ai': 'yi',
  step: 'stepfun',
  'stepfun-ai': 'stepfun',
})

/** 池内厂商的标准 provider key（与 POOL_PROVIDER_DEFAULT_PLAN_NAMES 同源）。 */
const QUOTA_POOL_KNOWN_PROVIDERS = Object.freeze(new Set(Object.keys(POOL_PROVIDER_DEFAULT_PLAN_NAMES)))

/** 池条目中应忽略的泛化占位厂商值。 */
const QUOTA_POOL_GENERIC_PROVIDER_PLACEHOLDERS = Object.freeze(new Set([
  'codingplan',
  'codingplan-v1',
  'codingplan_v1',
  'mindcraft',
  'internal',
  'pool',
  'default',
  'custom',
]))

/** 厂商 + 套餐后缀写法：`zhipu-coding-plan` / `kimi-coding` / `codex-plan` 等。 */
const QUOTA_POOL_PROVIDER_SUFFIX_RE = /-(?:coding-plan|coding|plan)$/

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function normalizeQuotaPoolProvider(rawProvider = '') {
  const lower = String(rawProvider || '').trim().toLowerCase().replace(/[\s_.]+/g, '-')
  if (!lower) return ''
  if (hasOwn(QUOTA_POOL_PROVIDER_ALIASES, lower)) return QUOTA_POOL_PROVIDER_ALIASES[lower]
  if (QUOTA_POOL_KNOWN_PROVIDERS.has(lower)) return lower
  // 去掉套餐后缀后命中已知厂商（zhipu / kimi / minimax / bailian / volcengine / deepseek / hunyuan /
  // stepfun / ernie / yi / siliconflow / codex / antigravity …）即归一到标准 provider key
  const stripped = lower.replace(QUOTA_POOL_PROVIDER_SUFFIX_RE, '')
  if (stripped && stripped !== lower) {
    if (hasOwn(QUOTA_POOL_PROVIDER_ALIASES, stripped)) return QUOTA_POOL_PROVIDER_ALIASES[stripped]
    if (QUOTA_POOL_KNOWN_PROVIDERS.has(stripped)) return stripped
  }
  return lower
}

function matchConcreteQuotaProvider(text = '') {
  if (!text) return ''
  if (/(?:^|[-_./\s])(?:glm|codegeex|chatglm|cogview|charglm)|zhipu|bigmodel|智谱/i.test(text)) return 'zhipu'
  if (/(?:^|[-_./\s])(?:kimi|moonshot|k[123](?:\.\d+|p\d+|-thinking|-instruct|-turbo|-pro|-chat|-coding|$))|月之暗面/i.test(text)) return 'kimi'
  if (/minimax|(?:^|[-_./\s])(?:abab|hailuo|m[123](?:\.\d+|-her|-plus|-pro|-mini|$))|稀宇/i.test(text)) return 'minimax'
  if (/deepseek|深度求索/i.test(text)) return 'deepseek'
  if (/bailian|dashscope|aliyun|(?:^|[-_./\s])(?:qwen|qwq|qvq|tongyi|coder-plus|coder-turbo)|百炼|通义|阿里云/i.test(text)) return 'bailian'
  if (/doubao|(?:^|[-_./\s])(?:seed[-_.\d]|skylark|ep-(?:m-)?20\d{6})|volcengine|(?:^|[-_./\s])(?:volc|ark)(?:$|[-_./\s])|火山|方舟/i.test(text)) return 'volcengine'
  if (/hunyuan|lkeap|tencent|混元|腾讯/i.test(text)) return 'hunyuan'
  if (/stepfun|(?:^|[-_./\s])step(?:-|\d)|阶跃/i.test(text)) return 'stepfun'
  if (/ernie|qianfan|wenxin|千帆|文心/i.test(text)) return 'ernie'
  if (/lingyi|01ai|01-ai|(?:^|[-_./\s])yi(?:[-_.]|\d)|零一/i.test(text)) return 'yi'
  if (/(?:^|[-_./\s])(?:gpt|o[134](?:$|[-_.])|codex|chatgpt)/i.test(text)) return 'codex'
  if (/(?:^|[-_./\s])(?:gemini|claude)/i.test(text)) return 'antigravity'
  return ''
}

function inferQuotaPoolProvider(rawModel = '') {
  const m = String(rawModel || '').trim().replace(/^models\//i, '').toLowerCase()
  if (!m) return ''
  // 带命名空间斜杠（如 Pro/deepseek-ai/DeepSeek-V3、siliconflow/deepseek-v3、codingplan/kimi-k2.5）时优先识别末段具体模型家族
  if (m.includes('/')) {
    const lastSeg = m.slice(m.lastIndexOf('/') + 1).replace(/:[^:\s/]+$/, '')
    const segHit = matchConcreteQuotaProvider(lastSeg)
    if (segHit) return segHit
  }
  const fullHit = matchConcreteQuotaProvider(m.replace(/:[^:\s/]+$/, ''))
  if (fullHit) return fullHit
  if (/siliconflow|硅基/i.test(m)) return 'siliconflow'
  return ''
}

function inferQuotaPoolProviderFromUrl(rawUrl = '') {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) return ''
  const parsed = parseHttpUrl(trimmed)
  const host = parsed ? parsed.hostname.toLowerCase() : trimmed.toLowerCase()
  if (host.includes('bigmodel.cn') || host === 'z.ai' || host.endsWith('.z.ai')) return 'zhipu'
  if (host.includes('kimi.com') || host.includes('moonshot')) return 'kimi'
  if (host.includes('minimaxi.com') || host.includes('minimax.cn') || host.includes('minimax.io')) return 'minimax'
  if (host.includes('dashscope') || host.includes('aliyuncs.com')) return 'bailian'
  if (host.includes('volces.com') || host.includes('volcengine')) return 'volcengine'
  if (host.includes('deepseek.com')) return 'deepseek'
  if (host.includes('lkeap.cloud.tencent.com')) return 'hunyuan'
  if (host.includes('stepfun.com')) return 'stepfun'
  if (host.includes('baidubce.com')) return 'ernie'
  if (host.includes('siliconflow')) return 'siliconflow'
  if (host.includes('lingyiwanwu.com')) return 'yi'
  return ''
}

function pushQuotaModelEntries(targetSet, value) {
  if (!value) return
  if (typeof value === 'string') {
    for (const part of value.split(',')) {
      const trimmed = part.trim()
      if (trimmed) targetSet.add(trimmed)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') {
        pushQuotaModelEntries(targetSet, entry)
      } else if (entry && typeof entry === 'object') {
        for (const field of [entry.id, entry.model, entry.slug, entry.name]) {
          if (typeof field === 'string' && field.trim()) targetSet.add(field.trim())
        }
      }
    }
    return
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value)) {
      const trimmed = String(key || '').trim()
      if (trimmed && !trimmed.startsWith('tab_')) targetSet.add(trimmed)
    }
  }
}

function collectQuotaItemSupportedModels(item) {
  if (!item || typeof item !== 'object') return []
  const out = new Set()
  for (const field of [
    item.supported_models,
    item.supportedModels,
    item.models,
    item.model_list,
    item.modelList,
    item.available_models,
    item.availableModels,
    item.model_ids,
    item.modelIds,
    item.model_patterns,
    item.modelPatterns,
    item.model,
    item.default_model,
    item.defaultModel,
  ]) {
    pushQuotaModelEntries(out, field)
  }
  for (const list of [
    item.current_quotas,
    item.currentQuotas,
    item.unconfirmed_quotas,
    item.unconfirmedQuotas,
    item.window_quotas,
    item.windowQuotas,
    item.quotas,
    item.weekly_quotas,
    item.weeklyQuotas,
    item.total_quotas,
    item.totalQuotas,
    item.extra_windows,
    item.extraWindows,
  ]) {
    if (!Array.isArray(list)) continue
    for (const row of list) {
      if (!row || typeof row !== 'object') continue
      pushQuotaModelEntries(out, row.models)
      if (typeof row.model === 'string') pushQuotaModelEntries(out, row.model)
    }
  }
  return [...out]
}

/**
 * 池内条目显式/隐式厂商识别：
 *   1) 忽略泛化占位值（codingplan / codingplan_v1 / mindcraft / internal / pool / default / custom）；
 *   2) 依次检查 provider / provider_type / vendor / platform / channel_type / account_type / source；
 *   3) 再按 inferQuotaPoolProvider 检查 provider_label / plan_label / plan_name / plan_type / name / title；
 *   4) 再检查 base_url / upstream_url 域名；
 *   5) 最后兜底：若条目支持的模型中所有可识别模型的厂商唯一，则归属该厂商；都没有返回空串（旧版兼容条目）。
 */
function resolveQuotaPoolItemProvider(item) {
  if (!item || typeof item !== 'object') return ''

  const structuredFields = [
    item.provider,
    item.provider_type,
    item.providerType,
    item.vendor,
    item.platform,
    item.channel_type,
    item.channelType,
    item.account_type,
    item.accountType,
    item.source,
  ]
  for (const raw of structuredFields) {
    const trimmed = String(raw || '').trim()
    if (!trimmed) continue
    const lowerRaw = trimmed.toLowerCase()
    const normalized = normalizeQuotaPoolProvider(trimmed)
    if (
      QUOTA_POOL_GENERIC_PROVIDER_PLACEHOLDERS.has(lowerRaw)
      || QUOTA_POOL_GENERIC_PROVIDER_PLACEHOLDERS.has(normalized)
    ) {
      continue
    }
    if (QUOTA_POOL_KNOWN_PROVIDERS.has(normalized)) return normalized
    const inferred = inferQuotaPoolProvider(trimmed)
    if (inferred) return inferred
  }

  for (const raw of [
    item.provider_label,
    item.providerLabel,
    item.plan_label,
    item.planLabel,
    item.plan_name,
    item.planName,
    item.plan_type,
    item.planType,
  ]) {
    const inferred = inferQuotaPoolProvider(raw || '')
    if (inferred) return inferred
  }
  for (const raw of [item.name, item.title]) {
    const text = String(raw || '').trim()
    if (!text || /^[^\s@]+@[^\s@]+$/.test(text)) continue
    const inferred = inferQuotaPoolProvider(text)
    if (inferred) return inferred
  }

  for (const rawUrl of [item.base_url, item.baseUrl, item.upstream_url, item.upstreamUrl]) {
    const fromUrl = inferQuotaPoolProviderFromUrl(rawUrl)
    if (fromUrl) return fromUrl
  }

  const modelProviders = new Set()
  for (const modelName of collectQuotaItemSupportedModels(item)) {
    const p = inferQuotaPoolProvider(modelName)
    if (p) modelProviders.add(p)
    if (modelProviders.size > 1) break
  }
  if (modelProviders.size === 1) {
    return [...modelProviders][0]
  }

  const directRaw = String(item.provider || '').trim()
  if (directRaw) {
    const directNorm = normalizeQuotaPoolProvider(directRaw)
    if (
      !QUOTA_POOL_GENERIC_PROVIDER_PLACEHOLDERS.has(directRaw.toLowerCase())
      && !QUOTA_POOL_GENERIC_PROVIDER_PLACEHOLDERS.has(directNorm)
    ) {
      return directNorm
    }
  }
  return ''
}

function matchesQuotaModelWildcard(pattern, queryForms) {
  const cleaned = String(pattern || '').trim().toLowerCase().replace(/^models\//, '')
  if (!cleaned || !cleaned.includes('*')) return false
  if (cleaned.replace(/[^a-z0-9]/gi, '').length < 2) return false
  const escaped = cleaned.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  const re = new RegExp(`^${escaped}$`, 'i')
  return [queryForms.exact, queryForms.base, queryForms.slug].some(form => Boolean(form) && re.test(form))
}

function scoreQuotaPoolMatch(item, queryForms, rawModel = '') {
  if (!item || typeof item !== 'object' || !queryForms?.exact) return 0
  const supportedModels = collectQuotaItemSupportedModels(item)
  let score = 0
  for (const candidate of supportedModels) {
    if (candidate.includes('*')) {
      if (matchesQuotaModelWildcard(candidate, queryForms)) score = Math.max(score, 700)
      continue
    }
    const forms = normalizeQuotaModelForms(candidate)
    if (forms.exact === queryForms.exact) score = Math.max(score, 1000)
    else if (forms.slug && forms.slug === queryForms.slug) score = Math.max(score, 900)
    else if (forms.base && forms.base === queryForms.base) score = Math.max(score, 800)
  }
  if (score >= 700) return score

  const inferredProvider = inferQuotaPoolProvider(rawModel)
  if (!inferredProvider) return 0
  const itemProvider = resolveQuotaPoolItemProvider(item)
  if (itemProvider === inferredProvider) return 600
  if (supportedModels.some(candidate => inferQuotaPoolProvider(candidate) === inferredProvider)) return 550
  if (!itemProvider && inferredProvider === 'antigravity') return 400
  return 0
}

/**
 * 多供应商共享池（codingplan_v1 `items[]`）里按当前会话模型挑条目，严防串台：
 *   1) 先在可用条目（非 disabled / error）里按 supported_models → 厂商打分，取最高分并优先非 exhausted；
 *   2) 可用条目全部 0 分时，目标厂商的条目可能正处于 error / disabled——退回全量再打分，命中即返回该条目
 *      （由调用方如实展示它自己的错误 / 状态），绝不静默回落到 activeItems[0] 的别家套餐；
 *   3) 全量仍 0 分且模型可明确识别厂商、池内条目又都显式声明了别家厂商 → 返回 `_poolMismatch` 标记，
 *      由调用方给出该厂商的「套餐不匹配」错误态；存在无显式厂商的旧版兼容条目时维持旧行为。
 */
function selectQuotaPoolItem(itemsList, rawModel = '') {
  const list = Array.isArray(itemsList)
    ? itemsList.filter(item => item && typeof item === 'object')
    : []
  if (!list.length) return {}
  const activeItems = list.filter(item => !item.disabled && !item.error)
  const pickPreferred = (candidates) => (
    candidates.find(item => String(item?.status || '').toLowerCase() !== 'exhausted')
    || candidates[0]
    || null
  )
  const queryForms = normalizeQuotaModelForms(rawModel)
  if (!queryForms.exact) return activeItems[0] || list[0] || {}

  const scoreAll = (candidates) => candidates
    .map(item => ({ item, score: scoreQuotaPoolMatch(item, queryForms, rawModel) }))
  const bestScoreOf = (scored) => scored.reduce((best, entry) => Math.max(best, entry.score), 0)
  const pickBest = (scored) => {
    const bestScore = bestScoreOf(scored)
    if (bestScore <= 0) return null
    return pickPreferred(scored.filter(entry => entry.score === bestScore).map(entry => entry.item))
  }

  if (activeItems.length > 0) {
    const activePick = pickBest(scoreAll(activeItems))
    if (activePick) return activePick
  }
  const fullPick = pickBest(scoreAll(list))
  if (fullPick) return fullPick

  const inferredProvider = inferQuotaPoolProvider(rawModel)
  if (inferredProvider && !list.some(item => !resolveQuotaPoolItemProvider(item))) {
    return { provider: inferredProvider, _poolMismatch: true }
  }
  return activeItems[0] || list[0] || {}
}

function normalizeSingleBucketWindowLabel(rawLabel, target, planName) {
  const trimmed = String(rawLabel || '').trim()
  if (!trimmed) return ''
  if (GENERIC_SINGLE_BUCKET_LABEL_RE.test(trimmed)) return ''
  const lower = trimmed.toLowerCase()
  const ignored = new Set([
    String(target?.provider || '').trim().toLowerCase(),
    String(target?.provider_label || target?.providerLabel || '').trim().toLowerCase(),
    String(planName || '').trim().toLowerCase(),
  ])
  if (ignored.has(lower)) return ''
  return trimmed
}

function normalizeExtraWindowType(rawType = '') {
  const lower = String(rawType || '').trim().toLowerCase()
  if (UNCONFIRMED_WINDOW_TOKENS.has(lower)) return 'current_unconfirmed'
  if (lower === 'total' || lower === 'total_limit' || lower === 'month_total' || lower === 'monthly_total' || lower === 'overall') {
    return 'total_limit'
  }
  if (lower === 'monthly' || lower === 'month' || lower === 'mcp_monthly' || lower === '30d') return 'monthly'
  if (lower === 'daily' || lower === '24h' || lower === '1d' || lower === 'day' || lower === 'daily_limit') return 'daily_limit'
  if (lower === 'hourly' || lower === '1h' || lower === 'hour' || lower === 'hourly_limit' || lower === '60m') return 'hourly_limit'
  if (lower === 'five_hour' || lower === '5h' || lower === '5-hour' || lower === 'five-hour') return 'five_hour'
  if (lower === 'weekly_limit' || lower === 'weekly' || lower === 'week' || lower === '7d') return 'weekly_limit'
  return lower || 'other'
}

const EXPLICIT_CYCLE_BUCKET_ID_RE = /(?:^|[-_:\s.])(?:1h|60m|hour(?:ly)?|5h|5-hour|five[_-]?hour|daily|24h|1d|day|week(?:ly)?|7d)(?:$|[-_:\s.])/i
const UNCONFIRMED_WINDOW_TOKENS = new Set([
  'unknown',
  'unconfirmed',
  'current_unconfirmed',
  'current',
  'undetermined',
  'unspecified',
])

function extractExplicitBucketId(row = {}) {
  if (!row || typeof row !== 'object') return ''
  const direct = String(row.bucket_id ?? row.bucketId ?? '').trim()
  if (direct) return direct
  const rawId = String(row.id ?? '').trim()
  if (rawId && EXPLICIT_CYCLE_BUCKET_ID_RE.test(rawId)) return rawId
  return ''
}

function hasExplicitCycleBucketId(rawBucketId = '', row = null) {
  if (row && (row.cycle_confirmed === true || row.cycleConfirmed === true)) return true
  const trimmed = String(rawBucketId || '').trim()
  if (!trimmed || UNCONFIRMED_WINDOW_TOKENS.has(trimmed.toLowerCase())) return false
  return EXPLICIT_CYCLE_BUCKET_ID_RE.test(trimmed)
}

function classifyAntigravityFamily(rawText = '') {
  const lower = String(rawText || '').toLowerCase()
  if (
    lower.includes('claude')
    || lower.includes('gpt')
    || lower.includes('partner')
    || lower.includes('sonnet')
    || lower.includes('opus')
    || lower.includes('haiku')
    || /(?:^|[-_:\s])3p(?:$|[-_:\s])/.test(lower)
  ) {
    return { family: 'partner', subFamily: 'partner', label: 'Claude / GPT' }
  }
  if (lower.includes('gemini') || /(?:^|[-_:\s])1p(?:$|[-_:\s])/.test(lower)) {
    if (lower.includes('flash') || lower.includes('lite')) {
      return { family: 'gemini', subFamily: 'gemini-flash', label: 'Gemini Flash' }
    }
    if (lower.includes('pro') || lower.includes('ultra') || lower.includes('thinking')) {
      const verMatch = /gemini[-\s]*(\d+(?:\.\d+)?)/i.exec(rawText)
      const ver = verMatch ? verMatch[1] : ''
      return {
        family: 'gemini',
        subFamily: ver ? `gemini-${ver}-pro` : 'gemini-pro',
        label: ver ? `Gemini ${ver} / Pro` : 'Gemini Pro',
      }
    }
    return { family: 'gemini', subFamily: 'gemini', label: 'Gemini' }
  }
  return { family: 'other', subFamily: 'other', label: String(rawText || '').trim() || 'Models' }
}

function defaultLabelForAntigravityFamily(family = '') {
  if (family === 'gemini') return 'Gemini'
  if (family === 'partner') return 'Claude / GPT'
  return 'Models'
}

function resolveAntigravityRowFamily(row = {}, fallbackText = '') {
  if (!row || typeof row !== 'object') {
    return classifyAntigravityFamily(fallbackText).family
  }
  const rawFamily = String(row.family ?? row.model_family ?? row.modelFamily ?? '').trim().toLowerCase()
  if (rawFamily === 'gemini' || rawFamily.startsWith('gemini') || rawFamily === '1p') return 'gemini'
  if (rawFamily === 'partner' || rawFamily === '3p' || rawFamily === 'claude' || rawFamily === 'gpt' || rawFamily === 'claude_gpt') {
    return 'partner'
  }

  const bucketLower = extractExplicitBucketId(row).toLowerCase()
  if (bucketLower.startsWith('3p') || /partner|claude|gpt/.test(bucketLower)) return 'partner'
  if (bucketLower.startsWith('1p') || /gemini/.test(bucketLower)) return 'gemini'

  const models = Array.isArray(row.models)
    ? row.models.map(m => String(m || '').trim().toLowerCase()).filter(Boolean)
    : []
  if (models.length > 0) {
    if (models.every(m => m.includes('gemini'))) return 'gemini'
    if (models.every(m => /claude|gpt|sonnet|opus|haiku/.test(m))) return 'partner'
  }

  const probeText = [
    row.label,
    row.displayName,
    row.display_name,
    row.name,
    fallbackText,
  ].filter(Boolean).join(' ')
  return classifyAntigravityFamily(probeText).family
}

/**
 * 行标签里的明确周期词（后端只把行放进 quotas[] 却没带 window 时的兜底）。顺序敏感：
 * 「5 小时额度」「24 小时额度」必须先于泛化的「小时额度」命中。
 */
const QUOTA_ROW_LABEL_WINDOW_RULES = Object.freeze([
  [/本周额度|每周额度|周额度|7\s*天额度/i, 'weekly_limit'],
  [/5\s*小时额度/i, 'five_hour'],
  [/每日额度|日额度|24\s*小时额度/i, 'daily_limit'],
  [/每小时额度|小时额度/i, 'hourly_limit'],
  [/总额度/i, 'total_limit'],
])

function classifyQuotaRowLabelWindow(row = {}) {
  const label = String(row?.label || '').trim()
  if (!label) return ''
  for (const [pattern, windowType] of QUOTA_ROW_LABEL_WINDOW_RULES) {
    if (pattern.test(label)) return windowType
  }
  return ''
}

function classifyQuotaRowWindow(row = {}, {
  sourceHint = '',
  isAntigravity = false,
  family = '',
  targetProvider = '',
} = {}) {
  const bucketId = extractExplicitBucketId(row)
  const rawWindow = String(
    row.window
    ?? row.window_type
    ?? row.windowType
    ?? row.cycle
    ?? row.cycle_type
    ?? row.cycleType
    ?? row.period
    ?? row.refreshWindowLabel
    ?? row.refresh_window_label
    ?? '',
  ).trim().toLowerCase()
  // 去掉分隔符的紧凑写法：'7_days' / '7 days' → '7days'，'week_limit' → 'weeklimit'
  const windowKey = rawWindow.replace(/[\s_-]+/g, '')
  const explicitCycleKind = String(row.cycle_kind ?? row.cycleKind ?? '').trim()

  if (
    UNCONFIRMED_WINDOW_TOKENS.has(rawWindow)
    || row.cycle_confirmed === false
    || row.cycleConfirmed === false
    || row.unconfirmed === true
  ) {
    return { windowType: 'current_unconfirmed', cycleKind: explicitCycleKind, bucketId }
  }

  const resolvedFamily = family || (isAntigravity ? resolveAntigravityRowFamily(row) : '')
  const hasCycleBucket = hasExplicitCycleBucketId(bucketId, row)
  const bucketLower = bucketId.toLowerCase()

  const isDaily = rawWindow === 'daily'
    || rawWindow === '24h'
    || rawWindow === '1d'
    || rawWindow === 'day'
    || rawWindow === 'daily_limit'
    || /(?:^|[-_:\s.])(?:daily|24h|1d)(?:$|[-_:\s.])/i.test(bucketLower)
  if (isDaily) {
    return { windowType: 'daily_limit', cycleKind: explicitCycleKind || '24h', bucketId }
  }

  const isHourly = rawWindow === 'hourly'
    || rawWindow === '1h'
    || rawWindow === 'hour'
    || rawWindow === 'hourly_limit'
    || rawWindow === '60m'
    || /(?:^|[-_:\s.])(?:1h|hourly|60m)(?:$|[-_:\s.])/i.test(bucketLower)
  if (isHourly) {
    return { windowType: 'hourly_limit', cycleKind: explicitCycleKind || '1h', bucketId }
  }

  // Antigravity 下无明确周期 bucket_id 的 Gemini 额度（即使后端传了 window === '5h' 或未传）统一归入「当前额度（周期未确认）」
  if (isAntigravity && resolvedFamily === 'gemini' && !hasCycleBucket && !row.unavailable) {
    return { windowType: 'current_unconfirmed', cycleKind: explicitCycleKind, bucketId }
  }

  const isTotal = rawWindow === 'total'
    || rawWindow === 'total_limit'
    || rawWindow === 'month_total'
    || rawWindow === 'monthly_total'
    || rawWindow === 'overall'
    || sourceHint === 'total_limit'
    || bucketLower === 'total'
    || bucketLower === 'total_limit'
    || bucketLower === 'month_total'
    || /(?:^|[-_:\s.])(?:month_total|total)(?:$|[-_:\s.])/i.test(bucketLower)
  if (isTotal) {
    return { windowType: 'total_limit', cycleKind: explicitCycleKind, bucketId }
  }

  if (rawWindow === 'monthly' || rawWindow === 'month' || rawWindow === 'mcp_monthly' || rawWindow === '30d') {
    return { windowType: 'monthly', cycleKind: explicitCycleKind, bucketId }
  }

  const is7d = rawWindow === '7d'
    || windowKey === '7d'
    || windowKey === '7days'
    || rawWindow.includes('7d')
    || /(?:^|[-_:\s.])7d(?:$|[-_:\s.])/i.test(bucketLower)
  const isWeekly = is7d
    || rawWindow === 'weekly'
    || rawWindow === 'week'
    || rawWindow === 'weekly_limit'
    || windowKey === 'weeklimit'
    || windowKey === '1w'
    || rawWindow.includes('week')
    || /(?:^|[-_:\s.])week(?:ly)?(?:$|[-_:\s.])/i.test(bucketLower)
  if (isWeekly) {
    const cycleKind = explicitCycleKind || ((is7d || targetProvider === 'kimi') ? '7d' : '')
    return { windowType: 'weekly_limit', cycleKind, bucketId }
  }

  const isFiveHour = rawWindow === '5h'
    || rawWindow === '5-hour'
    || rawWindow === 'five_hour'
    || rawWindow === 'five-hour'
    || rawWindow.includes('5h')
    || rawWindow.includes('5-hour')
    || rawWindow.includes('five_hour')
    || rawWindow.includes('five-hour')
    || rawWindow.includes('hour')
    || /(?:^|[-_:\s.])(?:5h|5-hour|five[_-]?hour|hour(?:ly)?)(?:$|[-_:\s.])/i.test(bucketLower)
  if (isFiveHour) {
    return { windowType: 'five_hour', cycleKind: explicitCycleKind, bucketId }
  }

  // 以上显式信号全部未命中（典型：后端把周额度行放进 quotas[]，只靠 sourceHint 兜底会被误判成第二个 five_hour）：
  // 先看智谱原生 unit / number（与直连 parseZhipuCodingPayload 同口径），再看行标签里的明确周期词（仅 rawWindow 为空时），
  // 最后才回落 sourceHint。
  const unit = toFiniteNumber(row.unit)
  const unitNum = toFiniteNumber(row.number)
  const isWeeklyByUnit = unit === 6
    || (unitNum === 7 && unit !== 3 && (unit === null || unit === 4 || unit === 5))
  if (isWeeklyByUnit) {
    return { windowType: 'weekly_limit', cycleKind: explicitCycleKind, bucketId }
  }
  if (unit === 3) {
    return { windowType: 'five_hour', cycleKind: explicitCycleKind, bucketId }
  }
  if (!rawWindow) {
    const labelWindowType = classifyQuotaRowLabelWindow(row)
    if (labelWindowType === 'weekly_limit' || labelWindowType === 'five_hour' || labelWindowType === 'total_limit') {
      return { windowType: labelWindowType, cycleKind: explicitCycleKind, bucketId }
    }
    if (labelWindowType === 'daily_limit') {
      return { windowType: 'daily_limit', cycleKind: explicitCycleKind || '24h', bucketId }
    }
    if (labelWindowType === 'hourly_limit') {
      return { windowType: 'hourly_limit', cycleKind: explicitCycleKind || '1h', bucketId }
    }
  }

  if (sourceHint === 'weekly_limit') {
    const cycleKind = explicitCycleKind || (targetProvider === 'kimi' ? '7d' : '')
    return { windowType: 'weekly_limit', cycleKind, bucketId }
  }
  if (sourceHint === 'five_hour') {
    return { windowType: 'five_hour', cycleKind: explicitCycleKind, bucketId }
  }
  if (sourceHint === 'current_unconfirmed') {
    return { windowType: 'current_unconfirmed', cycleKind: explicitCycleKind, bucketId }
  }

  return {
    windowType: normalizeExtraWindowType(rawWindow || sourceHint || 'other'),
    cycleKind: explicitCycleKind,
    bucketId,
  }
}

/**
 * 当上游只给了笼统标签（如多个 Gemini 分桶都标 `Gemini 模型`）但附带 `models[]` 时，
 * 按分桶内真实模型组合提炼更精准的分组名（如 `Gemini 4 / Pro`、`Gemini Flash`、`Claude / GPT`）。
 */
function refineModelGroupLabel(rawLabel = '', models = [], splitSameFamily = false, family = '') {
  const trimmed = String(rawLabel || '').trim()
  const list = Array.isArray(models) ? models.map(m => String(m || '').trim()).filter(Boolean) : []
  const fallbackLabel = defaultLabelForAntigravityFamily(family)
  const isGenericGemini = !trimmed || /^gemini(?:\s*(?:模型|models?))?$/i.test(trimmed)
  if (!list.length) return trimmed || fallbackLabel
  if (!isGenericGemini && !splitSameFamily) return trimmed

  const lowerList = list.map(m => m.toLowerCase())
  const allPartner = lowerList.every(m => /claude|gpt|sonnet|opus|haiku/.test(m))
  if (allPartner) {
    const hasClaude = lowerList.some(m => /claude|sonnet|opus|haiku/.test(m))
    const hasGpt = lowerList.some(m => /gpt/.test(m))
    return hasClaude && hasGpt ? 'Claude / GPT' : (hasClaude ? 'Claude' : 'GPT')
  }

  const allGemini = lowerList.every(m => m.includes('gemini'))
  if (allGemini) {
    const allFlash = lowerList.every(m => /flash|lite/.test(m) && !/\bpro\b|ultra/.test(m))
    const allPro = lowerList.every(m => /\bpro\b|ultra|thinking/.test(m) && !/flash|lite/.test(m))
    const versions = [...new Set(
      list.map(m => (/gemini[-\s]*(\d+(?:\.\d+)?)/i.exec(m) || [])[1]).filter(Boolean),
    )]
    const verLabel = versions.length === 1 ? versions[0] : ''
    if (allFlash) return verLabel ? `Gemini ${verLabel} Flash` : 'Gemini Flash'
    if (allPro) return verLabel ? `Gemini ${verLabel} / Pro` : 'Gemini Pro'
    if (list.length === 1) return list[0]
    return trimmed || 'Gemini'
  }
  return trimmed || (list.length === 1 ? list[0] : fallbackLabel)
}

function normalizeAntigravityGroupedWindows(rawWindows = []) {
  if (!Array.isArray(rawWindows) || !rawWindows.length) return []

  const getFamily = (win) => win.family || resolveAntigravityRowFamily(win)
  const getFamilyRank = (win) => {
    const fam = getFamily(win)
    if (fam === 'gemini') return 1
    if (fam === 'partner') return 2
    return 3
  }

  const unconfirmed = rawWindows
    .filter(w => w.windowType === 'current_unconfirmed')
    .map((w, idx) => ({ w, idx }))
    .sort((a, b) => (getFamilyRank(a.w) - getFamilyRank(b.w)) || (a.idx - b.idx))
    .map(entry => entry.w)

  const buildExplicitCycleList = (windowType, idPrefix) => {
    const cycleItems = rawWindows.filter(w => w.windowType === windowType)
    const pickFamilyItems = (family, defaultLabel) => {
      const matched = cycleItems.filter(w => getFamily(w) === family)
      const live = matched.filter(w => !w.unavailable)
      if (live.length > 0) return live
      if (matched.length > 0) return [matched[0]]
      return [makeWindow({
        id: `${idPrefix}:${family}:unavailable`,
        windowType,
        family,
        label: defaultLabel,
        unavailable: true,
        groupItem: true,
      })]
    }
    const otherItems = cycleItems.filter((w) => {
      const fam = getFamily(w)
      return fam !== 'gemini' && fam !== 'partner'
    })
    return [
      ...pickFamilyItems('gemini', 'Gemini'),
      ...pickFamilyItems('partner', 'Claude / GPT'),
      ...otherItems,
    ]
  }

  const others = rawWindows.filter(w => (
    w.windowType !== 'current_unconfirmed'
    && w.windowType !== 'five_hour'
    && w.windowType !== 'weekly_limit'
  ))

  return [
    ...unconfirmed,
    ...buildExplicitCycleList('five_hour', '5h'),
    ...buildExplicitCycleList('weekly_limit', 'weekly'),
    ...others,
  ]
}

/**
 * codingplan_v1 池条目直接透传智谱原生快照时，还原成直连智谱解析器可读的请求体：
 *   - `{ code?, success?, msg?, data: { level, limits } }`（条目内嵌 data）；
 *   - 条目顶层直接平铺 `limits` / `level`。
 * 不带 limits 数组时返回 null（交给既有 path A / B / C）。
 */
function buildZhipuNativeBody(target) {
  if (!target || typeof target !== 'object') return null
  const dataObj = target.data && typeof target.data === 'object' && !Array.isArray(target.data)
    ? target.data
    : null
  if (dataObj && Array.isArray(dataObj.limits)) {
    const body = { data: dataObj }
    if (toFiniteNumber(target.code) !== null) body.code = target.code
    if (typeof target.success === 'boolean') body.success = target.success
    const msg = target.msg ?? target.message
    if (typeof msg === 'string' && msg.trim()) body.msg = msg
    return body
  }
  if (Array.isArray(target.limits)) {
    return { data: target }
  }
  return null
}

function hasKimiUsagesObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false
  const u = obj.usages
  if (!u || typeof u !== 'object' || Array.isArray(u)) return false
  return Boolean(u.limit_5h || u.limit_month_total || u.limit_total || u.limit_month_code || u.limit_7d)
}

function buildKimiNativeBody(target) {
  if (!target || typeof target !== 'object') return null
  const dataObj = target.data && typeof target.data === 'object' && !Array.isArray(target.data)
    ? target.data
    : null
  if (dataObj && hasKimiUsagesObject(dataObj)) return dataObj
  if (hasKimiUsagesObject(target)) return target
  return null
}

function buildMinimaxNativeBody(target) {
  if (!target || typeof target !== 'object') return null
  const dataObj = target.data && typeof target.data === 'object' && !Array.isArray(target.data)
    ? target.data
    : null
  if (dataObj && Array.isArray(dataObj.model_remains)) {
    return {
      ...(target.base_resp && !dataObj.base_resp ? { base_resp: target.base_resp } : {}),
      ...dataObj,
    }
  }
  if (Array.isArray(target.model_remains)) return target
  return null
}

function parseCloudCodeQuotaPayload(rawPayload, {
  adapter = 'antigravity-account',
  channelName = '',
  model = '',
  queriedAt = Date.now(),
} = {}) {
  if (!rawPayload || typeof rawPayload !== 'object') {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter, channelName, planName: 'Antigravity', reason: 'parse_error', queriedAt,
    })
  }

  // 若是 mindcraft-drf / codingplan_v1 `{ items: [...] }` 结构，支持按当前 model 智能命中对应供应商池
  const itemsList = Array.isArray(rawPayload.items) ? rawPayload.items.filter(Boolean) : null
  const target = itemsList
    ? selectQuotaPoolItem(itemsList, model)
    : rawPayload

  const targetProvider = resolveQuotaPoolItemProvider(target)
  const isNonAgyProvider = Boolean(targetProvider && targetProvider !== 'antigravity')
  const isAntigravity = !isNonAgyProvider
  const effectiveAdapter = targetProvider === 'zhipu' ? 'zhipu-coding-plan' : adapter

  let { planName, planTier, subTierLabel } = resolveAntigravityPlanInfo(target)
  const rawWindows = []

  // 路径 A：mindcraft-drf / codingplan_v1 的 current_quotas / window_quotas / quotas / weekly_quotas
  const pathASources = [
    [target.current_quotas, 'current_unconfirmed'],
    [target.currentQuotas, 'current_unconfirmed'],
    [target.unconfirmed_quotas, 'current_unconfirmed'],
    [target.unconfirmedQuotas, 'current_unconfirmed'],
    [target.window_quotas, ''],
    [target.windowQuotas, ''],
    [target.quotas, 'five_hour'],
    [target.weekly_quotas, 'weekly_limit'],
    [target.weeklyQuotas, 'weekly_limit'],
    [target.total_quotas, 'total_limit'],
    [target.totalQuotas, 'total_limit'],
  ]
  const hasPathAArrays = pathASources.some(([arr]) => Array.isArray(arr))
  // 路径 Z：codingplan_v1 直接透传智谱 / Kimi / MiniMax 原生快照，且没有任何 path A 数组——
  // 复用直连解析器还原窗口与套餐层级，同时保留池条目的 planName / poolSummary / 错误状态。
  const zhipuNativeBody = !hasPathAArrays && targetProvider === 'zhipu'
    ? buildZhipuNativeBody(target)
    : null
  const zhipuNative = zhipuNativeBody
    ? parseZhipuCodingPayload(zhipuNativeBody, null, { channelName, queriedAt })
    : null
  const kimiNativeBody = !hasPathAArrays && !zhipuNative
    ? buildKimiNativeBody(target)
    : null
  const kimiNative = kimiNativeBody
    ? parseKimiCodingPayload(kimiNativeBody, { channelName, queriedAt })
    : null
  const minimaxNativeBody = !hasPathAArrays && !zhipuNative && !kimiNative
    ? buildMinimaxNativeBody(target)
    : null
  const minimaxNative = minimaxNativeBody
    ? parseMinimaxCodingPayload(minimaxNativeBody, { channelName, queriedAt })
    : null
  const nativeSnapshot = zhipuNative || kimiNative || minimaxNative || null
  if (nativeSnapshot?.ok) {
    planTier = nativeSnapshot.planTier || planTier
    if (!targetProvider && planName === 'Antigravity' && nativeSnapshot.planName) {
      planName = nativeSnapshot.planName
    }
  }

  if (hasPathAArrays) {
    const parsedRows = []
    const seenRowSigs = new Set()

    for (const [arr, sourceHint] of pathASources) {
      if (!Array.isArray(arr)) continue
      for (const q of arr) {
        if (!q || typeof q !== 'object') continue
        // 网关归一字段优先；同时兼容智谱原生行（usage / currentValue / remaining / percentage / nextResetTime）
        let usedVal = firstFiniteNumber(q.used_value, q.usedValue, q.current_value, q.currentValue, q.used)
        const limitVal = firstFiniteNumber(q.limit_value, q.limitValue, q.usage, q.limit)
        const remVal = firstFiniteNumber(q.remaining_value, q.remainingValue, q.remaining)
        const valUnit = String(q.value_unit ?? q.valueUnit ?? ((targetProvider === 'zhipu' && limitVal !== null) ? 'points' : '')).trim()
        const valText = String(q.value_text ?? q.valueText ?? '').trim()
        const remPct = toFiniteNumber(q.remaining_percent ?? q.remainingPercent)
          ?? (toFiniteNumber(q.remaining_fraction ?? q.remainingFraction) !== null ? Number(q.remaining_fraction ?? q.remainingFraction) * 100 : null)
        // percentage（智谱原生「已用百分比」）是最低优先级来源：有 used_percent / remaining_percent 时以它们为准
        let usedPct = firstFiniteNumber(q.used_percent, q.usedPercent)
          ?? (remPct !== null ? 100 - remPct : null)
          ?? toFiniteNumber(q.percentage)
        if (usedPct === null && limitVal !== null && limitVal > 0 && remVal !== null) {
          // 只给了额度与剩余：先补齐已用值，再推导百分比
          if (usedVal === null) usedVal = Math.max(0, limitVal - remVal)
          usedPct = (usedVal / limitVal) * 100
        }
        if (usedPct === null && limitVal !== null && limitVal > 0 && usedVal !== null) {
          usedPct = (usedVal / limitVal) * 100
        }
        if (usedPct === 0 && usedVal !== null && usedVal > 0 && limitVal !== null && limitVal > 0) {
          // 上游百分比整数截断成 0（真实如 0.6%）：用已用 / 总量还原小数百分比
          usedPct = (usedVal / limitVal) * 100
        }
        if (usedPct === null && !q.unavailable) continue

        const family = isAntigravity
          ? resolveAntigravityRowFamily(q)
          : String(q.family || '').trim().toLowerCase()
        const { windowType, cycleKind, bucketId } = classifyQuotaRowWindow(q, {
          sourceHint,
          isAntigravity,
          family,
          targetProvider,
        })
        const rawReset = q.reset_at ?? q.resetTime ?? q.resets_at ?? q.resetsAt ?? q.next_reset_time ?? q.nextResetTime
        const qModels = Array.isArray(q.models) ? q.models : []
        const sigModels = qModels.map(m => String(m || '').trim().toLowerCase()).filter(Boolean).sort().join(',')
        const dedupSig = [
          windowType,
          family,
          bucketId,
          String(q.label || '').trim(),
          usedPct !== null ? Math.round(usedPct * 1000) : 'na',
          extractResetTime(rawReset) || '',
          sigModels,
          Boolean(q.unavailable),
        ].join('|')
        if (seenRowSigs.has(dedupSig)) continue
        seenRowSigs.add(dedupSig)

        const inactive = Boolean(q.inactive)
          || (targetProvider === 'zhipu' && !extractResetTime(rawReset) && clampPercent(usedPct) === 0 && !q.unavailable)

        parsedRows.push({
          q,
          family,
          windowType,
          cycleKind,
          bucketId,
          usedVal,
          limitVal,
          remVal,
          valUnit,
          valText,
          remPct,
          usedPct,
          rawReset,
          inactive,
          unavailable: Boolean(q.unavailable),
          qModels,
        })
      }
    }

    const windowTypeCounts = {}
    const familyCountsByWindow = {}
    const modelsByFamily = new Map()
    for (const entry of parsedRows) {
      windowTypeCounts[entry.windowType] = (windowTypeCounts[entry.windowType] || 0) + 1
      if (entry.family) {
        const wfKey = `${entry.windowType}:${entry.family}`
        familyCountsByWindow[wfKey] = (familyCountsByWindow[wfKey] || 0) + 1
        if (!entry.unavailable && entry.qModels.length > 0) {
          const prev = modelsByFamily.get(entry.family) || []
          modelsByFamily.set(entry.family, [...new Set([...prev, ...entry.qModels])])
        }
      }
    }
    const hasMultiBucketCycle = Object.values(windowTypeCounts).some(count => count > 1)
    const useGroupedLayout = isAntigravity || hasMultiBucketCycle

    let singleFiveIdx = 0
    let singleWeekIdx = 0
    for (const entry of parsedRows) {
      const {
        q, family, windowType, cycleKind, bucketId,
        usedVal, limitVal, remVal, valUnit, valText, remPct, usedPct, rawReset, inactive, unavailable, qModels,
      } = entry

      if (useGroupedLayout) {
        const inheritedModels = !unavailable && qModels.length === 0 && family && modelsByFamily.has(family)
          ? modelsByFamily.get(family)
          : qModels
        const splitSame = Boolean(family && familyCountsByWindow[`${windowType}:${family}`] > 1)
        const refinedLabel = refineModelGroupLabel(q.label || '', inheritedModels, splitSame, family)
        const idPrefix = windowType === 'five_hour'
          ? '5h'
          : (windowType === 'weekly_limit'
            ? 'weekly'
            : (windowType === 'current_unconfirmed' ? 'unconfirmed' : windowType))
        rawWindows.push(makeWindow({
          id: `${idPrefix}:${family || refinedLabel}:${bucketId || rawWindows.length}`,
          windowType,
          cycleKind,
          family,
          bucketId,
          label: refinedLabel,
          usedPercent: usedPct,
          remainingPercent: remPct,
          usedValue: usedVal,
          limitValue: limitVal,
          remainingValue: remVal,
          valueUnit: valUnit,
          valueText: valText,
          resetsAt: rawReset,
          inactive,
          unavailable,
          groupItem: true,
          modelCount: toFiniteNumber(q.model_count ?? q.modelCount) || inheritedModels.length,
          models: inheritedModels,
        }))
      } else {
        let singleId = windowType
        if (windowType === 'five_hour') {
          singleId = singleFiveIdx === 0 ? 'five_hour' : `five_hour_${singleFiveIdx}`
          singleFiveIdx += 1
        } else if (windowType === 'weekly_limit') {
          singleId = singleWeekIdx === 0 ? 'weekly_limit' : `weekly_limit_${singleWeekIdx}`
          singleWeekIdx += 1
        }
        rawWindows.push(makeWindow({
          id: singleId,
          windowType,
          cycleKind,
          family,
          bucketId,
          label: normalizeSingleBucketWindowLabel(q.label, target, planName),
          usedPercent: usedPct,
          remainingPercent: remPct,
          usedValue: usedVal,
          limitValue: limitVal,
          remainingValue: remVal,
          valueUnit: valUnit,
          valueText: valText,
          resetsAt: rawReset,
          inactive,
          unavailable,
          groupItem: false,
          modelCount: 0,
        }))
      }
    }
  }

  // 附加窗口（如智谱 mcp_monthly 等 extra_windows）；与已解析窗口同 id 的不重复追加
  const extraRows = Array.isArray(target.extra_windows)
    ? target.extra_windows
    : (Array.isArray(target.extraWindows) ? target.extraWindows : [])
  const takenWindowIds = new Set(rawWindows.map(w => w.id))
  for (const ew of nativeSnapshot?.ok ? nativeSnapshot.windows : []) takenWindowIds.add(ew.id)
  for (const ew of extraRows) {
    if (!ew || typeof ew !== 'object') continue
    const rawId = String(ew.id || ew.window_type || ew.windowType || `extra_${rawWindows.length}`).trim()
    if (takenWindowIds.has(rawId)) continue
    takenWindowIds.add(rawId)
    const winType = normalizeExtraWindowType(ew.window_type || ew.windowType || ew.window || rawId)
    const usedVal = toFiniteNumber(ew.used_value ?? ew.usedValue)
    const limitVal = toFiniteNumber(ew.limit_value ?? ew.limitValue)
    const remVal = toFiniteNumber(ew.remaining_value ?? ew.remainingValue)
    const defaultUnit = /mcp/i.test(`${rawId} ${ew.label || ''}`) && limitVal !== null ? 'calls' : ''
    const valUnit = String(ew.value_unit ?? ew.valueUnit ?? defaultUnit).trim()
    const remPct = toFiniteNumber(ew.remaining_percent ?? ew.remainingPercent)
      ?? (toFiniteNumber(ew.remaining_fraction ?? ew.remainingFraction) !== null ? Number(ew.remaining_fraction ?? ew.remainingFraction) * 100 : null)
    let usedPct = toFiniteNumber(ew.used_percent ?? ew.usedPercent) ?? (remPct !== null ? 100 - remPct : null)
    if (usedPct === null && limitVal !== null && limitVal > 0 && usedVal !== null) {
      usedPct = (usedVal / limitVal) * 100
    }
    if (usedPct === null && !ew.unavailable) continue
    rawWindows.push(makeWindow({
      id: rawId,
      windowType: winType,
      cycleKind: String(ew.cycle_kind || ew.cycleKind || (winType === 'daily_limit' ? '24h' : (winType === 'hourly_limit' ? '1h' : ''))).trim(),
      label: String(ew.label || (/mcp/i.test(rawId) ? 'MCP' : '')).trim(),
      usedPercent: usedPct,
      remainingPercent: remPct,
      usedValue: usedVal,
      limitValue: limitVal,
      remainingValue: remVal,
      valueUnit: valUnit,
      valueText: String(ew.value_text ?? ew.valueText ?? '').trim(),
      resetsAt: ew.reset_at ?? ew.resetTime ?? ew.resets_at ?? ew.resetsAt,
      inactive: Boolean(ew.inactive),
      unavailable: Boolean(ew.unavailable),
      groupItem: isAntigravity,
      modelCount: 0,
    }))
  }

  // 路径 B & C：Google Cloud Code / `agy usage --json` 的 `models` 字典（fetchAvailableModels）与 `groups[].buckets[]`（retrieveUserQuotaSummary）
  // （国产厂商原生快照已由路径 Z 解析，不再走 Google 结构）
  if (!hasPathAArrays && !nativeSnapshot) {
    const modelPools = []
    const modelsFromDictByFamily = new Map()
    if (target.models && typeof target.models === 'object' && !Array.isArray(target.models)) {
      const grouped = new Map()
      for (const [modelId, modelObj] of Object.entries(target.models)) {
        if (modelId.startsWith('tab_') || !modelObj || typeof modelObj !== 'object') continue
        const info = modelObj.quotaInfo || modelObj.quota_info || {}
        const remFrac = toFiniteNumber(info.remainingFraction ?? info.remaining_fraction)
        if (remFrac === null) continue
        const displayName = String(modelObj.displayName || modelId)
        const { family, label } = classifyAntigravityFamily(`${modelId} ${displayName}`)
        const { windowType, cycleKind, bucketId } = classifyQuotaRowWindow(info, {
          sourceHint: 'five_hour',
          isAntigravity,
          family,
          targetProvider,
        })
        const resetAt = info.resetTime || info.reset_time || null
        const key = `${windowType}|${family}|${bucketId}|${Math.round(remFrac * 1e6)}|${resetAt || ''}`
        if (!grouped.has(key)) {
          grouped.set(key, {
            family,
            windowType,
            cycleKind,
            bucketId,
            label,
            remPct: Math.max(0, Math.min(100, remFrac * 100)),
            resetAt,
            models: [],
            modelIds: [],
          })
        }
        grouped.get(key).models.push(displayName)
        grouped.get(key).modelIds.push(modelId)

        if (family) {
          const prev = modelsFromDictByFamily.get(family) || []
          if (!prev.includes(displayName)) prev.push(displayName)
          modelsFromDictByFamily.set(family, prev)
        }
      }
      for (const g of grouped.values()) {
        modelPools.push(g)
      }
    }

    const groupWindows = []
    const explicitCycleFamiliesFromGroups = new Set()
    const explicitWindowFamiliesFromGroups = new Set()
    const groups = Array.isArray(target.groups)
      ? target.groups
      : (Array.isArray(target.buckets) ? [{ displayName: '', buckets: target.buckets }] : [])
    for (const grp of groups) {
      if (!grp || typeof grp !== 'object') continue
      const groupTitle = String(grp.displayName || grp.display_name || grp.name || grp.label || '').trim()
      const grpModels = Array.isArray(grp.models) ? grp.models.map(String) : []
      const buckets = Array.isArray(grp.buckets) ? grp.buckets : (Array.isArray(grp.items) ? grp.items : [])
      for (const b of buckets) {
        if (!b || typeof b !== 'object') continue
        const remFrac = toFiniteNumber(b.remainingFraction ?? b.remaining_fraction)
        const remPct = toFiniteNumber(b.remainingPercent ?? b.remaining_percent)
          ?? (remFrac !== null ? remFrac * 100 : null)
        const directUsed = toFiniteNumber(b.usedPercent ?? b.used_percent ?? b.utilization)
        const usedPct = directUsed !== null ? directUsed : (remPct !== null ? 100 - remPct : null)
        if (usedPct === null && !b.unavailable) continue

        const bucketModelsRaw = Array.isArray(b.models) && b.models.length ? b.models.map(String) : grpModels
        const family = resolveAntigravityRowFamily(
          {
            ...b,
            family: b.family || grp.family,
            label: b.displayName || b.display_name || groupTitle,
            models: bucketModelsRaw,
          },
          `${groupTitle} ${grp.description || ''}`,
        )
        const { windowType, cycleKind, bucketId } = classifyQuotaRowWindow(b, {
          sourceHint: '',
          isAntigravity,
          family,
          targetProvider,
        })
        if (family && (windowType === 'five_hour' || windowType === 'weekly_limit')) {
          explicitCycleFamiliesFromGroups.add(family)
          explicitWindowFamiliesFromGroups.add(`${windowType}:${family}`)
        }
        const inheritedModels = bucketModelsRaw.length
          ? bucketModelsRaw
          : (family && modelsFromDictByFamily.has(family) ? modelsFromDictByFamily.get(family) : [])
        const rawBucketLabel = String(
          b.displayName || b.display_name || groupTitle || defaultLabelForAntigravityFamily(family),
        ).trim()
        const bucketLabel = refineModelGroupLabel(rawBucketLabel, inheritedModels, false, family)
        groupWindows.push(makeWindow({
          id: `${windowType}:${family}:${bucketId || groupWindows.length}`,
          windowType,
          cycleKind,
          family,
          bucketId,
          label: bucketLabel,
          usedPercent: usedPct,
          remainingPercent: remPct,
          usedValue: b.used_value ?? b.usedValue,
          limitValue: b.limit_value ?? b.limitValue,
          remainingValue: b.remaining_value ?? b.remainingValue,
          valueUnit: b.value_unit ?? b.valueUnit ?? '',
          valueText: b.value_text ?? b.valueText ?? '',
          resetsAt: b.resetTime || b.reset_time || b.resetsAt || b.resets_at,
          unavailable: Boolean(b.unavailable),
          groupItem: true,
          modelCount: toFiniteNumber(b.modelCount ?? b.model_count) || inheritedModels.length,
          models: inheritedModels,
        }))
      }
    }

    for (const g of modelPools) {
      // 若 retrieveUserQuotaSummary 已为该家族返回明确周期桶（如 3p-5h 或未来 gemini-5h/gemini-weekly），不再由 fetchAvailableModels 重复生成
      if (g.windowType === 'current_unconfirmed' && g.family && explicitCycleFamiliesFromGroups.has(g.family)) {
        continue
      }
      if (g.family && explicitWindowFamiliesFromGroups.has(`${g.windowType}:${g.family}`)) {
        continue
      }
      const uniqueModels = [...new Set(g.models)]
      const basePoolLabel = g.family === 'gemini' || g.family === 'partner' ? '' : g.label
      const refinedLabel = refineModelGroupLabel(
        basePoolLabel,
        g.modelIds.length ? g.modelIds : uniqueModels,
        true,
        g.family,
      )
      const idPrefix = g.windowType === 'current_unconfirmed'
        ? 'unconfirmed'
        : (g.windowType === 'five_hour' ? '5h' : g.windowType)
      rawWindows.push(makeWindow({
        id: `${idPrefix}:${g.family || refinedLabel}:${rawWindows.length}`,
        windowType: g.windowType,
        cycleKind: g.cycleKind,
        family: g.family,
        bucketId: g.bucketId,
        label: refinedLabel,
        usedPercent: 100 - g.remPct,
        remainingPercent: g.remPct,
        resetsAt: g.resetAt,
        groupItem: true,
        modelCount: uniqueModels.length,
        models: uniqueModels,
      }))
    }

    rawWindows.push(...groupWindows)
  }

  // 原生快照（智谱 / Kimi / MiniMax）：窗口以直连解析器结果为准，仅追加未重复的 extra_windows
  const windows = nativeSnapshot?.ok
    ? [...nativeSnapshot.windows, ...rawWindows]
    : (isAntigravity && rawWindows.length > 0 ? normalizeAntigravityGroupedWindows(rawWindows) : rawWindows)

  // 解析 Banked Resets / 智谱库存型 reset_cards
  let resetCards = null
  const resetCardsObj = target.reset_cards && !Array.isArray(target.reset_cards) && typeof target.reset_cards === 'object'
    ? target.reset_cards
    : null
  if (resetCardsObj && (Array.isArray(resetCardsObj.fiveHourResets) || Array.isArray(resetCardsObj.weekResets) || resetCardsObj.data)) {
    resetCards = parseZhipuResetCards(resetCardsObj.data ? resetCardsObj : { code: 200, success: true, data: resetCardsObj })
  } else {
    const rawCards = Array.isArray(target.reset_cards)
      ? target.reset_cards
      : (Array.isArray(resetCardsObj?.items)
        ? resetCardsObj.items
        : (Array.isArray(target.bankedResets)
          ? target.bankedResets
          : (Array.isArray(target.banked_resets) ? target.banked_resets : null)))
    // 显式 `reset_cards_reported: false` + 空数组 = 上游没有上报重置卡（ChatGPT Plus / Kimi 等套餐默认携带），
    // 不得当成「已上报且库存为 0」渲染出「重置卡库存 / 暂无可用重置卡」；reported: true、非空数组或原生 bankedResets 维持原样。
    const explicitlyNotReported = target.reset_cards_reported === false
      && resetCardsObj?.reported !== true
      && Array.isArray(rawCards) && rawCards.length === 0
    const reported = !explicitlyNotReported && Boolean(
      target.reset_cards_reported
      || resetCardsObj?.reported
      || rawCards !== null
      || Object.prototype.hasOwnProperty.call(target, 'bankedResets')
      || Object.prototype.hasOwnProperty.call(target, 'banked_resets'),
    )
    if (reported) {
      const cardsCarryBankedFields = (rawCards || []).some(c => c && typeof c === 'object' && (
        Object.prototype.hasOwnProperty.call(c, 'claimable')
        || Array.isArray(c.bucket_ids)
        || Array.isArray(c.bucketIds)
      ))
      const useInventoryShape = targetProvider === 'zhipu' || (isNonAgyProvider && !cardsCarryBankedFields)
      if (useInventoryShape) {
        const items = (rawCards || []).filter(c => c && typeof c === 'object').map((card, index) => {
          const rawCardId = String(card.id || card.window || card.type || '').trim().toLowerCase()
          const id = (rawCardId === '5h' || rawCardId === 'five_hour' || rawCardId.includes('five'))
            ? 'five_hour'
            : ((rawCardId === 'weekly' || rawCardId === 'week' || rawCardId === '7d' || rawCardId === 'weekly_limit')
              ? 'weekly_limit'
              : (rawCardId || `card_${index}`))
          const count = toFiniteNumber(
            card.available_count ?? card.availableCount ?? card.remaining_count ?? card.remainingCount ?? card.count,
          )
          const avail = count !== null ? Math.max(0, Math.floor(count)) : 0
          const total = toFiniteNumber(card.total_count ?? card.totalCount) ?? avail
          const label = String(card.display_label || card.displayLabel || card.label || '').trim()
          return {
            id,
            ...(label ? { label } : {}),
            availableCount: avail,
            totalCount: Math.max(0, Math.floor(total)),
            expiresAt: extractResetTime(card.expires_at || card.expiresAt || card.expireTime || card.expire_time),
          }
        })
        const lastResetAt = extractResetTime(
          resetCardsObj?.last_reset_at
          || resetCardsObj?.lastResetAt
          || target.last_reset_at
          || target.lastResetAt
          || target.reset_cards_last_reset_at
          || target.last_week_reset_time
          || target.last_five_hour_reset_time,
        )
        resetCards = {
          reported: true,
          items,
          ...(lastResetAt ? { lastResetAt } : {}),
        }
      } else {
        const items = (rawCards || []).filter(c => c && typeof c === 'object').map((card, index) => {
          const count = toFiniteNumber(card.remaining_count ?? card.remainingCount ?? card.available_count ?? card.availableCount)
          const buckets = Array.isArray(card.bucket_ids)
            ? card.bucket_ids
            : (Array.isArray(card.bucketIds) ? card.bucketIds : [])
          return {
            id: `banked_${index}`,
            label: String(card.display_label || card.displayLabel || card.label || 'Banked Reset').trim(),
            availableCount: count !== null ? Math.max(0, Math.floor(count)) : null,
            expiresAt: extractResetTime(card.expires_at || card.expiresAt || card.expireTime || card.expire_time),
            claimable: card.claimable !== false,
            scopes: buckets.map(String),
          }
        })
        resetCards = { reported: true, items }
      }
    }
  }

  const wallet = parseBoosterWallet(target.booster_wallet || target.boosterWallet || target.wallet)
    || (kimiNative?.ok ? kimiNative.wallet : null)

  const summaryText = String(target.description || target.summary || '').trim()

  const validStatuses = new Set(['active', 'warning', 'exhausted', 'disabled', 'error'])
  let accountStatus = String(target.status || '').trim().toLowerCase()
  if (!validStatuses.has(accountStatus)) {
    if (target.disabled) {
      accountStatus = 'disabled'
    } else {
      const liveWindows = windows.filter(w => !w.unavailable && w.usedPercent !== null)
      if (liveWindows.some(w => w.usedPercent >= 100)) accountStatus = 'exhausted'
      else if (liveWindows.some(w => w.usedPercent >= 80)) accountStatus = 'warning'
      else if (liveWindows.length > 0) accountStatus = 'active'
      else accountStatus = ''
    }
  }

  let poolSummary = null
  const distinctProviders = new Set(
    (itemsList || []).map(item => resolveQuotaPoolItemProvider(item)).filter(Boolean),
  )
  const isHeterogeneousPool = distinctProviders.size > 1
  const itemStatsObj = (target.statistics && typeof target.statistics === 'object')
    ? target.statistics
    : ((target.pool_summary && typeof target.pool_summary === 'object') ? target.pool_summary : null)
  const statsObj = itemStatsObj || (!isHeterogeneousPool && rawPayload.statistics && typeof rawPayload.statistics === 'object' ? rawPayload.statistics : null)
  const scopedItems = isHeterogeneousPool && itemsList
    ? itemsList.filter(i => resolveQuotaPoolItemProvider(i) === targetProvider)
    : itemsList

  if (statsObj && toFiniteNumber(statsObj.total) > 0) {
    const total = Math.max(0, Math.floor(Number(statsObj.total)))
    const activeCount = Math.max(0, Math.floor(toFiniteNumber(statsObj.active_count ?? statsObj.activeCount) ?? 0))
    const warningCount = Math.max(0, Math.floor(toFiniteNumber(statsObj.warning_count ?? statsObj.warningCount) ?? 0))
    const exhaustedCount = Math.max(0, Math.floor(toFiniteNumber(statsObj.exhausted_count ?? statsObj.exhaustedCount) ?? 0))
    const directReady = toFiniteNumber(statsObj.ready_count ?? statsObj.readyCount)
    poolSummary = {
      total,
      readyCount: directReady !== null ? Math.min(total, Math.max(0, Math.floor(directReady))) : Math.min(total, activeCount + warningCount),
      activeCount,
      warningCount,
      exhaustedCount,
      stale: Boolean(target.stale ?? rawPayload.stale),
      refreshing: Boolean(target.refreshing ?? rawPayload.refreshing),
    }
  } else if (scopedItems && scopedItems.length > 1) {
    const total = scopedItems.length
    const readyCount = scopedItems.filter(i => !i.disabled && !i.error && i.status !== 'exhausted').length
    poolSummary = {
      total,
      readyCount,
      activeCount: readyCount,
      warningCount: 0,
      exhaustedCount: scopedItems.filter(i => i.status === 'exhausted').length,
      stale: Boolean(target.stale ?? rawPayload.stale),
      refreshing: Boolean(target.refreshing ?? rawPayload.refreshing),
    }
  }

  const warningNote = scrubQuotaText(target.summary_error || target.plan_error || rawPayload.proxy_error || '')

  if (!windows.length) {
    const cashBalance = parseCashBalancePayload(target, {
      adapter: effectiveAdapter,
      planName,
      channelName,
      queriedAt,
    })
    if (cashBalance.ok) {
      return createBaseSnapshot({
        ok: true,
        kind: 'cash_balance',
        adapter: effectiveAdapter,
        channelName,
        planName,
        planTier,
        subTierLabel,
        accountStatus,
        poolSummary,
        warningNote,
        balances: cashBalance.balances,
        summaryText,
        queriedAt,
      })
    }
  }

  // 错误态如实归位（绝不张冠李戴回落到别家套餐）：
  //   - `_poolMismatch`：池内条目都显式声明了别家厂商，当前模型对应的套餐不在池里 → 套餐 / 鉴权不匹配；
  //   - 智谱原生快照自身报错（code != 200 等）→ 沿用其 reason 与错误文本；
  //   - 命中的条目没有窗口却带 error → 429 / 频率 / 限流字样按限流，其余按网络错误。
  const nativeError = nativeSnapshot && !nativeSnapshot.ok ? nativeSnapshot : null
  if (target._poolMismatch || nativeError || (!windows.length && target.error)) {
    return createBaseSnapshot({
      ok: false,
      kind: 'error',
      adapter: effectiveAdapter,
      channelName,
      planName,
      planTier,
      subTierLabel,
      accountStatus,
      poolSummary,
      warningNote,
      reason: target._poolMismatch
        ? 'auth_or_plan_mismatch'
        : (nativeError?.reason
          || (/429|rate|频率|限流/i.test(String(target.error)) ? 'rate_limited' : 'network_error')),
      error: scrubQuotaText(nativeError?.error || target.error || ''),
      summaryText,
      queriedAt,
    })
  }

  if (!windows.length && !summaryText) {
    return createBaseSnapshot({
      ok: false, kind: 'error', adapter: effectiveAdapter, channelName, planName, planTier, subTierLabel,
      accountStatus, poolSummary, warningNote, reason: 'parse_error', queriedAt,
    })
  }

  return createBaseSnapshot({
    ok: true,
    kind: 'windowed_plan',
    adapter: effectiveAdapter,
    channelName,
    planName,
    planTier,
    subTierLabel,
    accountStatus,
    poolSummary,
    warningNote,
    windows,
    resetCards,
    wallet,
    summaryText,
    queriedAt,
  })
}

// ---------------------------------------------------------------------------
// 主查询服务工厂：带 60s TTL 缓存、10s 强制刷新防抖、LRU 与 trackDedup 并发合并
// ---------------------------------------------------------------------------

function createChannelQuotaService({
  fetchImpl = globalThis.fetch,
  execFileImpl = execFile,
  now = Date.now,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  forceCooldownMs = DEFAULT_FORCE_COOLDOWN_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxEntries = MAX_CACHE_ENTRIES,
} = {}) {
  /** @type {Map<string, { provider: string, snapshot: object, fetchedAt: number, blockedUntil: number }>} */
  const cache = new Map()
  /** @type {Map<string, Promise<object>>} */
  const inFlight = new Map()

  function buildCacheKey({
    provider = '',
    authMode = 'apiKey',
    channelId = '',
    baseUrl = '',
    secret = '',
    account = '',
    adapter = '',
    model = '',
  } = {}) {
    const credentialDigest = sha256Hex(authMode === 'account' ? `acct:${account}` : `key:${secret}`)
    const modelPart = adapter === 'mindcraft-internal-antigravity'
      ? String(model || '').trim().toLowerCase()
      : ''
    return sha256Hex([
      String(provider || '').trim().toLowerCase(),
      authMode === 'account' ? 'account' : 'apiKey',
      String(channelId || '').trim(),
      String(baseUrl || '').trim().replace(/\/+$/, ''),
      credentialDigest,
      ...(modelPart ? [modelPart] : []),
    ].join('|'))
  }

  function writeCache(cacheKey, provider, snapshot, blockedMs = 0) {
    const ts = now()
    if (cache.has(cacheKey)) cache.delete(cacheKey)
    cache.set(cacheKey, {
      provider: String(provider || '').trim().toLowerCase(),
      snapshot,
      fetchedAt: ts,
      blockedUntil: blockedMs > 0 ? ts + blockedMs : 0,
    })
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      cache.delete(oldestKey)
    }
  }

  function invalidateProvider(provider) {
    if (!provider) {
      cache.clear()
      return
    }
    const target = String(provider).trim().toLowerCase()
    for (const [key, entry] of cache.entries()) {
      if (entry.provider === target) cache.delete(key)
    }
  }

  async function fetchJson(url, headers, optionsOrTimeout = timeoutMs) {
    if (typeof fetchImpl !== 'function') {
      const err = new Error('fetch unavailable')
      err.code = 'NETWORK'
      throw err
    }
    const opts = typeof optionsOrTimeout === 'number'
      ? { reqTimeoutMs: optionsOrTimeout }
      : (optionsOrTimeout || {})
    const reqTimeoutMs = opts.reqTimeoutMs ?? timeoutMs
    const method = opts.method || 'GET'
    const response = await fetchImpl(url, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(reqTimeoutMs),
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch (_) { json = null }
    return { status: response.status, ok: response.ok, headers: response.headers, text, json }
  }

  function parseRetryAfterMs(headers) {
    try {
      const raw = headers && typeof headers.get === 'function' ? headers.get('retry-after') : null
      const sec = toFiniteNumber(raw)
      if (sec !== null && sec > 0) {
        return Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, Math.round(sec * 1000))
      }
    } catch (_) {}
    return DEFAULT_RATE_LIMIT_COOLDOWN_MS
  }

  async function runAntigravityCliUsage({ executablePath, channelName, env = process.env, platform = process.platform }) {
    const resolved = resolveExecutableCommand(executablePath, ['usage', '--json'], platform)
    return new Promise((resolve) => {
      execFileImpl(resolved.command, resolved.args, {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        env,
      }, (error, stdout, stderr) => {
        const ts = now()
        const rawOut = String(stdout || '').trim()
        const rawErr = String(stderr || error?.message || '').trim()
        if (error) {
          const combined = `${rawOut}\n${rawErr}`
          const notSignedIn = /sign in|not currently signed in|logged out/i.test(combined)
          return resolve(createBaseSnapshot({
            ok: false,
            kind: 'error',
            adapter: 'antigravity-account',
            channelName,
            planName: 'Antigravity',
            reason: notSignedIn ? 'not_logged_in' : 'network_error',
            error: scrubQuotaText(combined),
            queriedAt: ts,
          }))
        }
        let parsed = null
        try { parsed = JSON.parse(rawOut) } catch (_) { parsed = null }
        if (parsed && typeof parsed === 'object') {
          return resolve(parseCloudCodeQuotaPayload(parsed, {
            adapter: 'antigravity-account',
            channelName,
            queriedAt: ts,
          }))
        }
        if (rawOut) {
          return resolve(createBaseSnapshot({
            ok: true,
            kind: 'windowed_plan',
            adapter: 'antigravity-account',
            channelName,
            planName: 'Antigravity',
            summaryText: scrubQuotaText(rawOut),
            queriedAt: ts,
          }))
        }
        return resolve(createBaseSnapshot({
          ok: false,
          kind: 'error',
          adapter: 'antigravity-account',
          channelName,
          planName: 'Antigravity',
          reason: 'parse_error',
          queriedAt: ts,
        }))
      })
    })
  }

  async function executeUpstreamQuery(params, route) {
    const {
      channelName = '',
      apiKey = '',
      executablePath = '',
      accountLoggedIn = false,
      accountName = '',
      env,
      platform,
    } = params
    const secret = String(apiKey || '').trim()
    const secrets = secret ? [secret] : []
    const ts = now()

    if (route.adapter === 'not-configured') {
      return {
        snapshot: createBaseSnapshot({
          ok: false, kind: 'error', adapter: 'not-configured', channelName,
          reason: 'not_configured', queriedAt: ts,
        }),
      }
    }

    if (route.adapter === 'antigravity-account') {
      if (!accountLoggedIn) {
        return {
          snapshot: createBaseSnapshot({
            ok: false, kind: 'error', adapter: 'antigravity-account',
            channelName: accountName || channelName,
            planName: 'Antigravity',
            reason: 'not_logged_in',
            queriedAt: ts,
          }),
        }
      }
      if (!executablePath) {
        return {
          snapshot: createBaseSnapshot({
            ok: false, kind: 'error', adapter: 'antigravity-account',
            channelName: accountName || channelName,
            planName: 'Antigravity',
            reason: 'not_configured',
            queriedAt: ts,
          }),
        }
      }
      const snapshot = await runAntigravityCliUsage({
        executablePath,
        channelName: accountName || channelName,
        env,
        platform,
      })
      return { snapshot }
    }

    if (route.adapter === 'codebuddy-account') {
      return {
        snapshot: createBaseSnapshot({
          ok: false,
          kind: 'unsupported',
          adapter: 'codebuddy-account',
          channelName: accountName || channelName,
          planName: 'WorkBuddy',
          reason: 'workbuddy_account_unsupported',
          queriedAt: ts,
        }),
      }
    }

    if (route.adapter === 'unsupported' || route.adapter === 'account-unsupported') {
      return {
        snapshot: createBaseSnapshot({
          ok: false,
          kind: 'unsupported',
          adapter: route.adapter,
          channelName,
          reason: 'unsupported_channel',
          queriedAt: ts,
        }),
      }
    }

    try {
      if (route.adapter === 'kimi-coding-plan') {
        const res = await fetchJson(route.quotaUrl, {
          Authorization: `Bearer ${secret}`,
          Accept: 'application/json',
        })
        if (res.status === 429) {
          return {
            blockedMs: parseRetryAfterMs(res.headers),
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'Kimi Coding Plan', reason: 'rate_limited',
              error: scrubQuotaText(res.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (res.status === 401 || res.status === 403) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'Kimi Coding Plan', reason: 'auth_or_plan_mismatch',
              error: scrubQuotaText(res.json?.error?.message || res.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (!res.ok) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'Kimi Coding Plan', reason: 'network_error',
              error: `HTTP ${res.status}: ${scrubQuotaText(res.text, secrets)}`, queriedAt: ts,
            }),
          }
        }
        return { snapshot: parseKimiCodingPayload(res.json, { channelName, queriedAt: ts }) }
      }

      if (route.adapter === 'zhipu-coding-plan') {
        const [quotaRes, cardsRes] = await Promise.all([
          fetchJson(route.quotaUrl, {
            Authorization: secret,
            Accept: 'application/json',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          }),
          fetchJson(route.resetCardsUrl, {
            Authorization: `Bearer ${secret}`,
            Accept: 'application/json',
          }).catch(() => null),
        ])
        if (quotaRes.status === 429) {
          return {
            blockedMs: parseRetryAfterMs(quotaRes.headers),
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'GLM Coding Plan', reason: 'rate_limited',
              error: scrubQuotaText(quotaRes.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (quotaRes.status === 401 || quotaRes.status === 403) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'GLM Coding Plan', reason: 'auth_or_plan_mismatch',
              error: scrubQuotaText(quotaRes.json?.msg || quotaRes.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (!quotaRes.ok) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'GLM Coding Plan', reason: 'network_error',
              error: `HTTP ${quotaRes.status}: ${scrubQuotaText(quotaRes.text, secrets)}`, queriedAt: ts,
            }),
          }
        }
        const snapshot = parseZhipuCodingPayload(
          quotaRes.json,
          cardsRes && cardsRes.ok ? cardsRes.json : null,
          { channelName, secrets, queriedAt: ts },
        )
        return {
          blockedMs: snapshot.reason === 'rate_limited' ? DEFAULT_RATE_LIMIT_COOLDOWN_MS : 0,
          snapshot,
        }
      }

      if (route.adapter === 'minimax-coding-plan') {
        const res = await fetchJson(route.quotaUrl, {
          Authorization: `Bearer ${secret}`,
          Accept: 'application/json',
        })
        if (res.status === 429) {
          return {
            blockedMs: parseRetryAfterMs(res.headers),
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'MiniMax Coding Plan', reason: 'rate_limited',
              error: scrubQuotaText(res.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (res.status === 401 || res.status === 403) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'MiniMax Coding Plan', reason: 'auth_or_plan_mismatch',
              error: scrubQuotaText(res.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (!res.ok) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName: 'MiniMax Coding Plan', reason: 'network_error',
              error: `HTTP ${res.status}: ${scrubQuotaText(res.text, secrets)}`, queriedAt: ts,
            }),
          }
        }
        return { snapshot: parseMinimaxCodingPayload(res.json, { channelName, secrets, queriedAt: ts }) }
      }

      if (route.adapter === 'mindcraft-internal-antigravity') {
        const proxyHeaders = {
          Authorization: `Bearer ${secret}`,
          'x-goog-api-key': secret,
          Accept: 'application/json',
        }
        const proxyBase = route.proxyBase || route.quotaUrl.replace(/\/quotas$/, '')
        const requestedModel = String(params.model || '').trim()
        const withModelParam = (endpoint) => {
          if (!requestedModel || !endpoint) return endpoint
          const sep = endpoint.includes('?') ? '&' : '?'
          return `${endpoint}${sep}model=${encodeURIComponent(requestedModel)}`
        }

        // 1) 优先依次尝试聚合配额端点（兼容 /codingplan_v1/quotas 与 /antigravity/quotas，非空 model 附带 ?model=）
        const quotaCandidates = [...new Set([route.quotaUrl, route.fallbackQuotaUrl].filter(Boolean))]
        for (const quotaEndpoint of quotaCandidates) {
          const res = await fetchJson(withModelParam(quotaEndpoint), proxyHeaders).catch(() => null)
          if (res && (res.status === 401 || res.status === 403)) {
            return {
              snapshot: createBaseSnapshot({
                ok: false, kind: 'error', adapter: 'mindcraft-internal-antigravity', channelName,
                planName: 'Antigravity Proxy', reason: 'auth_or_plan_mismatch',
                error: scrubQuotaText(res.json?.error?.message || res.json?.error || res.text, secrets),
                queriedAt: ts,
              }),
            }
          }
          if (res && res.ok && res.json && typeof res.json === 'object') {
            return {
              snapshot: parseCloudCodeQuotaPayload(res.json, {
                adapter: 'mindcraft-internal-antigravity',
                channelName,
                model: requestedModel,
                queriedAt: ts,
              }),
            }
          }
        }

        // 2) 回退尝试官方 Cloud Code v1internal 透传路径（若反代侧开启了 v1internal:* 透传则自动生效）
        const postHeaders = { ...proxyHeaders, 'Content-Type': 'application/json' }
        const modelsRes = await fetchJson(`${proxyBase}/v1internal:fetchAvailableModels`, postHeaders, {
          method: 'POST',
          body: { project: 'aicode-consumers' },
        }).catch(() => null)

        if (modelsRes && (modelsRes.status === 401 || modelsRes.status === 403)) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: 'mindcraft-internal-antigravity', channelName,
              planName: 'Antigravity Proxy', reason: 'auth_or_plan_mismatch',
              error: scrubQuotaText(modelsRes.json?.error?.message || modelsRes.json?.error || modelsRes.text, secrets),
              queriedAt: ts,
            }),
          }
        }
        if (modelsRes && modelsRes.ok && modelsRes.json && typeof modelsRes.json === 'object') {
          const [planRes, summaryRes] = await Promise.all([
            fetchJson(`${proxyBase}/v1internal:loadCodeAssist`, postHeaders, {
              method: 'POST',
              body: {
                metadata: { ideType: 'ANTIGRAVITY' },
                mode: 'FULL_ELIGIBILITY_CHECK',
                cloudaicompanionProject: 'aicode-consumers',
              },
            }).catch(() => null),
            fetchJson(`${proxyBase}/v1internal:retrieveUserQuotaSummary`, postHeaders, {
              method: 'POST',
              body: { project: 'aicode-consumers' },
            }).catch(() => null),
          ])
          const merged = {
            ...(planRes?.ok && planRes.json && typeof planRes.json === 'object' ? planRes.json : {}),
            ...(summaryRes?.ok && summaryRes.json && typeof summaryRes.json === 'object' ? summaryRes.json : {}),
            ...modelsRes.json,
          }
          return {
            snapshot: parseCloudCodeQuotaPayload(merged, {
              adapter: 'mindcraft-internal-antigravity',
              channelName,
              model: requestedModel,
              queriedAt: ts,
            }),
          }
        }

        return {
          snapshot: createBaseSnapshot({
            ok: false,
            kind: 'unsupported',
            adapter: 'mindcraft-internal-antigravity',
            channelName,
            planName: 'Antigravity Proxy',
            reason: 'internal_proxy_admin_only',
            queriedAt: ts,
          }),
        }
      }

      if (route.adapter === 'mindcraft-balance' || route.adapter === 'deepseek-balance' || route.adapter === 'moonshot-balance') {
        const planNameMap = {
          'mindcraft-balance': 'MindCraft API',
          'deepseek-balance': 'DeepSeek API',
          'moonshot-balance': 'Moonshot API',
        }
        const planName = planNameMap[route.adapter] || 'API'
        const res = await fetchJson(route.quotaUrl, {
          Authorization: `Bearer ${secret}`,
          Accept: 'application/json',
        })
        if (res.status === 429) {
          return {
            blockedMs: parseRetryAfterMs(res.headers),
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName, reason: 'rate_limited',
              error: scrubQuotaText(res.text, secrets), queriedAt: ts,
            }),
          }
        }
        if (res.status === 401 || res.status === 403) {
          // 若在 MindCraft 根域名上配了一把 `sk-agp-` 内部反代 Key，/user/balance 会返 401
          if (route.adapter === 'mindcraft-balance' && /^sk-agp-/i.test(secret)) {
            return {
              snapshot: createBaseSnapshot({
                ok: false,
                kind: 'unsupported',
                adapter: 'mindcraft-internal-antigravity',
                channelName,
                planName: 'MindCraft Internal',
                planTier: 'Antigravity',
                reason: 'internal_proxy_admin_only',
                queriedAt: ts,
              }),
            }
          }
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName, reason: 'auth_or_plan_mismatch',
              error: scrubQuotaText(res.json?.detail || res.json?.error?.message || res.text, secrets),
              queriedAt: ts,
            }),
          }
        }
        if (!res.ok) {
          return {
            snapshot: createBaseSnapshot({
              ok: false, kind: 'error', adapter: route.adapter, channelName,
              planName, reason: 'network_error',
              error: `HTTP ${res.status}: ${scrubQuotaText(res.text, secrets)}`, queriedAt: ts,
            }),
          }
        }
        return {
          snapshot: parseCashBalancePayload(res.json, {
            adapter: route.adapter,
            planName,
            channelName,
            queriedAt: ts,
          }),
        }
      }
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      return {
        snapshot: createBaseSnapshot({
          ok: false,
          kind: 'error',
          adapter: route.adapter,
          channelName,
          reason: 'network_error',
          error: timedOut ? 'timeout' : scrubQuotaText(error?.message || error, secrets),
          queriedAt: ts,
        }),
      }
    }

    return {
      snapshot: createBaseSnapshot({
        ok: false, kind: 'unsupported', adapter: 'unsupported', channelName,
        reason: 'unsupported_channel', queriedAt: ts,
      }),
    }
  }

  async function queryQuota(params = {}) {
    const {
      provider = '',
      authMode = 'apiKey',
      channelId = '',
      channelName = '',
      baseUrl = '',
      apiKey = '',
      accountName = '',
      force = false,
    } = params
    const secret = String(apiKey || '').trim()
    const route = resolveQuotaRoute({
      provider,
      authMode,
      baseUrl,
      hasKey: Boolean(secret),
    })

    // 本地立即判定的静态状态不占缓存槽、不发网络
    if (route.adapter === 'not-configured' || route.adapter === 'unsupported' || route.adapter === 'account-unsupported' || route.adapter === 'codebuddy-account') {
      const { snapshot } = await executeUpstreamQuery(params, route)
      return snapshot
    }

    const cacheKey = buildCacheKey({
      provider,
      authMode,
      channelId,
      baseUrl,
      secret,
      account: accountName,
      adapter: route.adapter,
      model: params.model,
    })

    const ts = now()
    const existing = cache.get(cacheKey)
    if (existing) {
      if (existing.blockedUntil > ts) {
        return {
          ...existing.snapshot,
          cached: true,
          cooldownRemainingMs: existing.blockedUntil - ts,
        }
      }
      const ageMs = ts - existing.fetchedAt
      if (!force && existing.snapshot.ok && ageMs < cacheTtlMs) {
        return { ...existing.snapshot, cached: true }
      }
      if (force && existing.snapshot.ok && ageMs < forceCooldownMs) {
        return {
          ...existing.snapshot,
          cached: true,
          cooldownRemainingMs: forceCooldownMs - ageMs,
        }
      }
    }

    if (inFlight.has(cacheKey)) {
      return inFlight.get(cacheKey)
    }

    const task = (async () => {
      const { snapshot, blockedMs = 0 } = await executeUpstreamQuery(params, route)
      if (snapshot.ok || blockedMs > 0 || snapshot.reason === 'internal_proxy_admin_only') {
        writeCache(cacheKey, provider, snapshot, blockedMs)
      }
      return snapshot
    })()

    return trackDedup(inFlight, cacheKey, task, timeoutMs + 2000)
  }

  return {
    queryQuota,
    invalidateProvider,
    _cacheSize: () => cache.size,
  }
}

const defaultService = createChannelQuotaService()

module.exports = {
  CLOUDCODE_PLAN_LABELS,
  CLOUDCODE_TIER_BADGES,
  MAX_QUOTA_WINDOW_MODELS,
  ZHIPU_LEVEL_BADGES,
  clampPercent,
  collectQuotaItemSupportedModels,
  createChannelQuotaService,
  extractResetTime,
  formatQuotaModelName,
  inferQuotaPoolProvider,
  invalidateProviderQuotaCache: (provider) => defaultService.invalidateProvider(provider),
  normalizeQuotaModelForms,
  parseCashBalancePayload,
  parseCloudCodeQuotaPayload,
  parseKimiCodingPayload,
  parseMinimaxCodingPayload,
  parseZhipuCodingPayload,
  parseZhipuResetCards,
  queryChannelQuota: (params) => defaultService.queryQuota(params),
  resolveQuotaPoolItemProvider,
  resolveQuotaRoute,
  scoreQuotaPoolMatch,
  scrubQuotaText,
  selectQuotaPoolItem,
  sortQuotaModels,
}
