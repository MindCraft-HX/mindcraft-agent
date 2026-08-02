import { normalizePreviewUrl } from './previewUrlPolicy.mjs'

const INTENT_TYPES = new Set(['focus-agent', 'open-document', 'focus-chat', 'open-preview'])
const TARGETS = new Set(['active', 'beside'])

/** Workbench 正式 UI 的宿主路由（单一工作区，边界6b）：文档/对话是工作区
 *  内的模块 tab，不再是独立整页；flag 开时 /main/mdViewer 与 /main/chat
 *  由 router guard 重定向到此（见 router.js）。 */
export const WORKBENCH_WORKSPACE_PATH = '/main/codeHub'

/** 历史"打开文档浏览"占位 resourceId（侧栏/首页文档入口 = 聚焦文档模块 tab）。 */
export const LEGACY_DOCUMENT_HOME_RESOURCE_ID = 'legacy://document-viewer'

function boundedString(value, max = 1024) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

export function normalizeWorkbenchIntent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!INTENT_TYPES.has(raw.type)) return null
  const requestId = boundedString(raw.requestId, 128)
  if (!requestId) return null
  const target = TARGETS.has(raw.target) ? raw.target : 'active'
  const intent = { requestId, type: raw.type, target, source: boundedString(raw.source, 128) || 'unknown' }
  if (raw.type === 'open-document') {
    const resourceId = boundedString(raw.resourceId)
    if (!resourceId) return null
    intent.resourceId = resourceId
  }
  if (raw.type === 'open-preview') {
    // P1 侧栏"浏览器"入口以空白起始页打开（P4）——url 可选；仅当显式传入
    // 时才要求合法 http(s)（P2/P5：file:// 等非法 scheme 归一化返回 '' → 拒绝）。
    if (raw.url !== undefined && raw.url !== null) {
      const url = normalizePreviewUrl(raw.url)
      if (!url) return null
      intent.url = url
    }
  }
  if (boundedString(raw.workspaceKey)) intent.workspaceKey = raw.workspaceKey
  if (raw.agentTarget && typeof raw.agentTarget === 'object' && !Array.isArray(raw.agentTarget)) {
    intent.agentTarget = {
      agent: boundedString(raw.agentTarget.agent, 64),
      projectId: boundedString(raw.agentTarget.projectId, 256),
      chatId: boundedString(raw.agentTarget.chatId, 256),
      sessionId: boundedString(raw.agentTarget.sessionId, 256),
    }
  }
  if (raw.chatTarget && typeof raw.chatTarget === 'object' && !Array.isArray(raw.chatTarget)) {
    intent.chatTarget = { sessionId: boundedString(raw.chatTarget.sessionId, 256) }
  }
  return intent
}

/**
 * Renderer 侧 pending intent 队列：requestId 幂等去重 + 上限 + TTL 驱逐。
 * TTL 与 main mdRouting PAYLOAD_TTL_MS（60s）对齐：同一 requestId 只在
 * TTL 窗口内去重，过期后视为新 intent；pending 项与 seen 记录同步过期，
 * seen 不会随运行时间无界增长。
 */
export function createIntentQueue({ limit = 20, ttlMs = 60_000, now = () => Date.now() } = {}) {
  let pending = []
  const seen = new Map()
  const max = Math.max(1, Math.min(100, Number(limit) || 20))
  const ttl = Math.max(1, Number(ttlMs) || 60_000)

  function evictExpired() {
    const cutoff = now() - ttl
    pending = pending.filter(entry => entry.enqueuedAt >= cutoff)
    for (const [requestId, firstSeenAt] of seen) {
      if (firstSeenAt < cutoff) seen.delete(requestId)
    }
  }

  return {
    push(raw) {
      const intent = normalizeWorkbenchIntent(raw)
      if (!intent) return false
      evictExpired()
      if (seen.has(intent.requestId)) return false
      seen.set(intent.requestId, now())
      pending.push({ intent, enqueuedAt: now() })
      if (pending.length > max) pending.shift()
      return true
    },
    drain() {
      evictExpired()
      const intents = pending.splice(0, pending.length).map(entry => entry.intent)
      return intents
    },
    clear() {
      pending.length = 0
      seen.clear()
    },
    get size() {
      evictExpired()
      return pending.length
    },
  }
}

/**
 * intent → 公开兼容路由（设计 4.4：route 只表达导航意图，不编码 group/item）。
 * 独立导出供 navigation coordinator 在 dispatch 前解析目标 fullPath
 * （pending 事务登记与 afterEach 回声归类都依赖它）。
 *
 * 单一工作区（边界6b）：opts.workspace=true（Workbench 正式 UI）时所有
 * intent 恒映射 /main/codeHub——文档/对话是工作区内模块 tab，导航层只负责
 * 跳到工作区，模块聚焦由 workbench adapter 经 store.open 完成。
 * workspace 缺省（legacy 调用方）保持历史映射（mdViewer/chat 整页路由）。
 */
export function resolveIntentRoute(intent, { workspace = false } = {}) {
  if (!intent || typeof intent !== 'object') return null
  if (intent.type === 'open-document') {
    return { path: workspace ? WORKBENCH_WORKSPACE_PATH : '/main/mdViewer' }
  }
  if (intent.type === 'focus-chat') {
    if (workspace) return { path: WORKBENCH_WORKSPACE_PATH }
    const sessionId = intent.chatTarget?.sessionId
    return sessionId ? { path: '/main/chat', query: { sessionId } } : { path: '/main/chat' }
  }
  if (intent.type === 'focus-agent') {
    // Query keys mirror what CodeHub consumes (route.query.agent /
    // projectId / chatId / sessionId).
    const query = {}
    if (intent.agentTarget?.agent) query.agent = intent.agentTarget.agent
    if (intent.agentTarget?.projectId) query.projectId = intent.agentTarget.projectId
    if (intent.agentTarget?.chatId) query.chatId = intent.agentTarget.chatId
    if (intent.agentTarget?.sessionId) query.sessionId = intent.agentTarget.sessionId
    return Object.keys(query).length ? { path: '/main/codeHub', query } : { path: '/main/codeHub' }
  }
  if (intent.type === 'open-preview') {
    // 浏览器预览模块只存在于 Workbench（模块级 tab）；workspace 模式
    // 恒映射工作区，模块聚焦由 workbench adapter 经 store.open 完成。
    return { path: WORKBENCH_WORKSPACE_PATH }
  }
  return null
}

/**
 * Adapts typed navigation intents to the currently routed UI.
 *
 * The adapter intentionally knows only route/query identities. Domain
 * components continue to own document/session activation and payload loading.
 */
export function createLegacyNavigationAdapter({ router } = {}) {
  if (!router || typeof router.push !== 'function') throw new Error('router.push is required')

  return {
    dispatch(raw) {
      const intent = normalizeWorkbenchIntent(raw)
      if (!intent) return Promise.resolve({ accepted: false, reason: 'invalid-intent' })
      const route = resolveIntentRoute(intent)
      if (!route) return Promise.resolve({ accepted: false, reason: 'unsupported-intent' })
      return Promise.resolve(router.push(route))
        .then(() => ({ accepted: true, requestId: intent.requestId, intent }))
        .catch(error => ({ accepted: false, requestId: intent.requestId, reason: error?.message || 'navigation-failed' }))
    },
  }
}

/**
 * Home / 侧栏等入口共用的 dispatch 工厂：集中 requestId 生成与 source
 * 标注，调用方只描述业务 intent（type / agentTarget / chatTarget /
 * resourceId）。requestId 由 时间戳 + 实例内序号 组成，同一 dispatcher
 * 内单调唯一，queue 幂等去重可直接依赖。
 */
export function createIntentDispatcher({ adapter, source, origin } = {}) {
  if (!adapter || typeof adapter.dispatch !== 'function') throw new Error('adapter.dispatch is required')
  const label = boundedString(source, 128) || 'unknown'
  let sequence = 0
  return function dispatchNavIntent(intent) {
    void adapter.dispatch({
      requestId: `${label}-${Date.now()}-${++sequence}`,
      source: label,
      ...intent,
    }, origin ? { origin } : undefined)
  }
}

export function documentPayloadToIntent(payload = {}) {
  const requestId = boundedString(payload.__mdRequestId, 128)
  const resourceId = boundedString(payload.filePath)
  if (!requestId || !resourceId) return null
  return normalizeWorkbenchIntent({
    requestId,
    type: 'open-document',
    // 边界7：agent 消息里点文档链接 = 对话旁分屏看文档（VSCode 语义）；
    // 文档模块已在布局时 openItem 只做 reveal，不会重复分屏
    target: 'beside',
    source: boundedString(payload.source, 128) || 'document-open',
    resourceId,
  })
}

let previewLinkSeq = 0

/**
 * 打开浏览器预览的负载 → 合法 open-preview intent（P8/B4 消息链接 + 验收
 * 反馈 #6：终端 web-link 经 main→renderer OPEN_PREVIEW 共用此工厂）。
 * URL 政策与 open-preview 共用 normalizePreviewUrl（P5 拒绝 file:// 等非法
 * scheme）；target 恒 beside（分屏打开，不顶掉 agent 对话）；source 由调用
 * 方经 __source 标注（缺省 agent-message-link）；requestId 可由调用方显式
 * 传入（__previewRequestId），缺省时按 时间戳+实例序号 自生成。
 */
export function previewLinkEventToIntent(payload = {}) {
  const url = typeof payload?.url === 'string' ? payload.url.trim() : ''
  if (!url) return null
  const explicitRequestId = boundedString(payload.__previewRequestId, 128)
  const requestId = explicitRequestId || `preview-link-${Date.now()}-${++previewLinkSeq}`
  const source = boundedString(payload.__source, 128) || 'agent-message-link'
  return normalizeWorkbenchIntent({
    requestId,
    type: 'open-preview',
    target: 'beside',
    source,
    url,
  })
}
