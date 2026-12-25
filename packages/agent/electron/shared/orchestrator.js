'use strict'

// 会话编排核心（平台设施）：让"指挥"会话通过底层调用驱动同项目的其他 provider 会话。
//
// 设计要点（docs/session-orchestration.md 为完整契约）：
// - 本模块不 require 任何 agent 模块（避免环依赖）；provider 运行时能力由各 agent 在
//   setup 时通过 registerOrchestratorProvider() 注入，或由注册项 orchestration.deps 惰性提供。
// - provider 清单、回退范围、chatKey 前缀、新建前缀、启动窗口、返回形状、run_mode /
//   interrupt 能力与工具目录文案一律从主进程注册项（electron/providers）派生，见下方「provider 表」。
// - 双触发面，共享同一份工具定义（buildToolSpecs）：
//   1) SDK 型进程内 MCP（createSdkMcpServer，零子进程/零网络/不写官方目录）；
//   2) CLI 型 stdio MCP 子进程（orchestratorBridge/mcpStdioServer.js）经 127.0.0.1
//      HTTP bridge 转发到 dispatchOrchestratorTool()（外部 CLI 无法进程内接入）。
// - 断环：由编排驱动的 turn（payload._orchestration）只注入只读工具（allowWrite=false），
//   避免 A 驱动 B、B 又驱动 A 的递归编排。
// - SDK 型触发面的权限门禁免费获得：MCP 工具名不在 canUseTool 的 safeTools 白名单内，
//   模型每次调用都会在指挥会话 UI 弹确认。CLI 型 exec 单向模式无审批回路，
//   MCP server 以 default_tools_approval_mode="approve" 预放行（与其会话级
//   approval_policy=never 的既有行为一致），busy/自指保护仍在核心层兜底。
// - AGENT_DONE 不保证触发（崩溃场景），等待采用"done 事件 + 轮询兜底"双通道。
//
// 已知限制：目标会话若从未在本窗口打开过，渲染进程没有对应 chat 对象，流式消息
// 会被丢弃（transcript 仍完整落盘）。程序化入口发送 ORCHESTRATE_ENSURE_SESSION
// 让渲染端预创建目标会话（见各 agent 的程序化入口接线）。

const { getProvider, getProviders, subscribeProviders } = require('../providers')
const {
  discoverKnownProjects,
  normalizeCwdKey: normalizeProjectCwdKey,
  projectDisplayName: discoverProjectDisplayName,
  resolveTargetProjectCwd,
} = require('./orchestratorProjectDiscovery')
// ETA 纯函数（预期区间 + 同模型近期实测去噪校准）；校准表纯内存，见下方 etaCalibrationStore
const { estimateTaskEta, recordCompletedSample } = require('./orchestratorEta')

const ORCHESTRATOR_MCP_SERVER_NAME = 'mindcraft-orchestrator'
const ORCHESTRATOR_READONLY_MCP_SERVER_NAME = 'mindcraft-orchestrator-readonly'
const ORCHESTRATOR_MCP_VERSION = '1.3.3'
const CHAT_KEY_TAIL_MIN_LEN = 6
const DEFAULT_WAIT_TIMEOUT_MS = 30 * 60 * 1000
const MAX_WAIT_TIMEOUT_MS = 60 * 60 * 1000
const WAIT_POLL_INTERVAL_MS = 2000
// 完成推送攒批窗口（beta.33）：窗口内多个子会话完成合并成一条汇报注入指挥
// 会话（子会话结果间可能有顺序关联，逐条唤醒会漏用兄弟结论）
const ORCH_REPORT_COALESCE_MS = 5000
// 推送注入失败重试上限（防风暴；失败明细落 orchestrate-report-push-error 日志）
const ORCH_REPORT_MAX_ATTEMPTS = 3
// 会话排队（beta.33）：when_busy:"queue" 的派发指令进入目标会话 FIFO 队列，
// turn 结束自动按序发送下一条（各 provider 均支持——队列在主进程，不受
// CLI 单轮串行限制）。上限防失控，内存态不持久化（与登记表同红线）
const ORCH_DISPATCH_QUEUE_LIMIT = 5
// 图片附件上限（beta.36）：防滥用（base64 体积放大，provider 侧转 dataUrl）
const ORCH_IMAGE_ATTACH_LIMIT = 4
// 编排统一思考强度阶梯（低 → 高）：跨 provider 精确匹配与临近夹紧基准（1.5.0）
const ORCH_EFFORT_ORDER = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const MODEL_TIER_ALIASES = Object.freeze(['haiku', 'sonnet', 'opus', 'fable'])

let _modelControlEnabledGetter = null
function setModelControlEnabledGetterForTest(fn) {
  _modelControlEnabledGetter = typeof fn === 'function' ? fn : null
}
function isModelControlEnabled() {
  if (_modelControlEnabledGetter) {
    try { return Boolean(_modelControlEnabledGetter()) } catch (_) { return true }
  }
  try {
    return require('../settingsFacade').getOrchestrationModelControlEnabled()
  } catch (_) {
    return true
  }
}

// —— provider 表：从主进程注册项派生（P0.5c；指南 4.5 / H7）——
// 参与编排的 provider = 注册项带 orchestration 声明的那些。PROVIDERS 与
// LEGACY_FALLBACK_PROVIDERS 是活数组（随后续登记增长）；内建三家的取值与逐家
// 手写时逐字一致（claude / codex / codebuddy；legacy 回退池 claude / codex）。
// 注册项 orchestration 声明的字段（只在本模块消费）：
//   default                    true：缺省 provider（未传 provider、chatKey 前缀无法识别时的回落）
//   legacyFallback             true：属于 legacy 回退池——这些 provider 的指挥会话只在彼此之间回退
//   fallbackScope              'legacy'（缺省）| 'all'：本 provider 指挥会话的"其余池"范围
//   createPrefix               编排新建会话的 chatKey 前缀（如 session-orch-cdx-）
//   startupWindowMs            派发启动窗口（缺省 3s）
//   launchResult               'exitCode'（缺省）| 'ok' | 'accepted'：runProgrammaticQuery 的返回形状（秒败判定）
//   runMode                    { values, aliases?, default, payloadField?, intentMap? }：支持 run_mode 参数及取值；缺省 = 不支持。
//                              intentMap 把统一编排意图映射到该 provider 的原生值；未声明时仅接受 values 里的原生值。
//   supportsInterrupt          true：支持 when_busy:"interrupt"
//   interruptUnsupportedReason 不支持插队时的准确原因（文案）
//   label / displayName        工具目录与 MCP instructions 里的名称
//   deps                       () => dep：运行时 dep 的惰性来源（注册项不在加载期触碰 agent 模块）
// chatKey 前缀取注册项顶层字段 sessionKeyPrefix（H14，与 sessionRegistry 同源）。
const PROVIDERS = []
const LEGACY_FALLBACK_PROVIDERS = []
let _chatKeyPrefixTable = null
let _jsonSchemaCache = null // zod → JSON Schema 缓存（stdio tools/list 用），provider 表变化时失效

function orchestrationOf(provider) {
  return getProvider(provider)?.orchestration || null
}

function syncProviderTables() {
  PROVIDERS.length = 0
  LEGACY_FALLBACK_PROVIDERS.length = 0
  _chatKeyPrefixTable = null
  _jsonSchemaCache = null
  for (const provider of getProviders()) {
    if (!provider.orchestration) continue
    PROVIDERS.push(provider.id)
    if (provider.orchestration.legacyFallback === true) LEGACY_FALLBACK_PROVIDERS.push(provider.id)
  }
}

/** 缺省 provider：注册项显式声明 default 的那家；否则注册顺序里的第一家。 */
function defaultProvider() {
  return getProviders().find((provider) => provider.orchestration?.default === true)?.id || PROVIDERS[0] || ''
}

/** 跨 provider 回退池：同项目保留旧 legacy 兼容语义；显式跨项目/全局查询四家平等互通。 */
function fallbackPoolFor(provider, { allProviders = false } = {}) {
  return allProviders || orchestrationOf(provider)?.fallbackScope === 'all' ? PROVIDERS : LEGACY_FALLBACK_PROVIDERS
}

function supportsRunMode(provider) {
  return Boolean(orchestrationOf(provider)?.runMode)
}

/**
 * 编排意图 → 目标 provider 原生模式。run_mode 可以来自另一家 provider，绝不能原样透传：
 * auto/edit_automatically/accept-edits=自动执行；ask_before_edits/default/readonly=逐步确认；
 * plan/plan_mode=计划（WB 无 plan，使用只读）。
 */
function runModeIntent(runMode) {
  const value = String(runMode || '').trim()
  if (value === 'auto' || value === 'edit_automatically' || value === 'accept-edits') return 'auto'
  if (value === 'ask_before_edits' || value === 'default' || value === 'readonly') return 'ask'
  if (value === 'plan' || value === 'plan_mode') return 'plan'
  return ''
}

function mapOrchestrationRunMode(provider, runMode) {
  const declaration = orchestrationOf(provider)?.runMode
  if (!declaration) return { payload: {} }
  const value = String(runMode || '').trim()
  const field = declaration.payloadField || 'runMode'
  let mapped = value
  if (declaration.intentMap && !(declaration.values || []).includes(value)) {
    const intent = runModeIntent(value)
    mapped = intent ? declaration.intentMap[intent] : ''
  }
  if (!mapped || !(declaration.values || []).includes(mapped)) {
    return { error: `执行模式 "${value}" 无法映射到 ${provider}；请使用 auto/edit_automatically、ask_before_edits、plan，或该 provider 显式声明的原生档位` }
  }
  return { payload: { [field]: mapped } }
}

function runModePayload(provider, runMode) {
  const mapped = mapOrchestrationRunMode(provider, runMode)
  if (mapped.error) throw new Error(mapped.error)
  return mapped.payload
}

function runModeProviders() {
  return PROVIDERS.filter(supportsRunMode)
}

/** run_mode 取值集合：各 provider 声明值的有序并集。 */
function runModeValues() {
  const values = []
  for (const provider of runModeProviders()) {
    for (const value of [...(orchestrationOf(provider).runMode.values || []), ...(orchestrationOf(provider).runMode.aliases || [])]) {
      if (!values.includes(value)) values.push(value)
    }
  }
  return values
}

function defaultRunMode(provider = defaultProvider()) {
  return orchestrationOf(provider)?.runMode?.default
    || orchestrationOf(defaultProvider())?.runMode?.default
    || ''
}

function supportsInterrupt(provider) {
  return orchestrationOf(provider)?.supportsInterrupt === true
}

function interruptProviders() {
  return PROVIDERS.filter(supportsInterrupt)
}

syncProviderTables()
subscribeProviders(syncProviderTables)

// zod 由 claude-agent-sdk 依赖并扁平安装；loader 在运行环境注入（测试可替换）。
let _zod = null
function z() {
  if (!_zod) _zod = require('zod')
  return _zod.z || _zod
}

// —— 运行时注入（按 provider 注册）——
const providerDeps = new Map()
const REQUIRED_DEPS = ['listProjectSessions', 'runProgrammaticQuery', 'getRuntimeState', 'claimSession', 'log']

/**
 * @param {string} provider  注册项 id
 * @param {object} dep
 * @param {Function} dep.listProjectSessions  (cwd) => Promise<Array>  扫描摘要（含 chatKey/title/cliSessionId/filePath/resumeAllowed）
 * @param {Function} dep.runProgrammaticQuery (payload) => Promise      程序化 AGENT_QUERY（合成 event）
 * @param {Function} dep.getRuntimeState      (chatKey) => ({ running, runId, resultReceived, model } | null)
 * @param {Function} dep.claimSession         (chatKey, cliSessionId, filePath) => ({ ok, error })
 * @param {Function} [dep.abortSession]       (chatKey) => boolean
 * @param {Function} dep.log                  (event, data) => void     取证日志
 * @param {Function} [dep.deleteSessionArtifacts] (filePath) => Promise  删除会话产物（编排面板删除链路；
 *        与 provider 侧 DELETE_SESSION 同一清理链路，内建三家均已注入）
 * @param {Function} [dep.peekRunRouting]     (chatKey) => object|null   运行路由快照（仅 SDK 型注入，
 *        用于 run 归属判定；其它 provider 缺省时跳过该判定）
 * @param {Function} [dep.getModelCatalog]    () => Promise<object|null>|object|null  当前激活渠道可选模型与档位目录（1.5.0）
 * @param {Function} [dep.getSessionPreference] (chatKey, meta?) => Promise<object|null>|object|null  会话持久化模型/思考强度偏好（1.5.0）
 */
function registerOrchestratorProvider(provider, dep) {
  if (!provider || !dep) return
  providerDeps.set(String(provider), dep)
}

/** 向后兼容：P0 时代的 claude 单 provider 注入。 */
function initOrchestrator(dep) {
  registerOrchestratorProvider('claude', dep)
}

function missingDeps(dep) {
  return REQUIRED_DEPS.filter((name) => typeof dep?.[name] !== 'function')
}

// 注册项声明的惰性 dep 来源：新 provider 只需在注册项写 orchestration.deps，
// 不必再在 agent setup 里调 registerOrchestratorProvider。首次取用时校验 dep 契约。
function loadDeclaredDeps(id) {
  const loader = orchestrationOf(id)?.deps
  if (typeof loader !== 'function') return null
  const dep = loader()
  const missing = missingDeps(dep)
  if (missing.length) {
    throw new Error(`orchestrator deps for provider "${id}" missing: ${missing.join(', ')}`)
  }
  providerDeps.set(id, dep)
  return dep
}

function resolveDeps(provider) {
  const id = String(provider || defaultProvider())
  const dep = providerDeps.get(id) || loadDeclaredDeps(id)
  if (!dep) throw new Error(`orchestrator runtime not initialized for provider "${provider}"`)
  return dep
}

// —— turn 完成订阅（各 agent 的 safeSend AGENT_DONE observer 调用；崩溃兜底靠轮询）——
const turnDoneListeners = new Map() // chatKey -> Set<(payload) => void>

function subscribeTurnDone(chatKey, fn) {
  if (!chatKey || typeof fn !== 'function') return () => {}
  let set = turnDoneListeners.get(chatKey)
  if (!set) {
    set = new Set()
    turnDoneListeners.set(chatKey, set)
  }
  set.add(fn)
  return () => {
    set.delete(fn)
    if (set.size === 0) turnDoneListeners.delete(chatKey)
  }
}

/** agent 侧在发送 AGENT_DONE 时调用（正常 done 与 fallback done 两个发送点都要经过）。 */
function notifyOrchestratorTurnDone(payload) {
  const chatKey = payload?.sessionId || ''
  if (!chatKey) return
  const entry = orchestratedTargets.get(chatKey)
  if (entry) {
    const cliSessionId = String(payload?.cliSessionId || '').trim()
    const filePath = String(payload?.filePath || '').trim()
    if (cliSessionId) entry.cliSessionId = cliSessionId
    if (filePath) entry.filePath = filePath
    entry.updatedAt = Date.now()
    // 回合结束收尾：正常完成 → 记上轮耗时并入同模型校准样本；叫停 / 失败 → 只清起点不入样本
    finishOrchestratedRun(chatKey, payload?.reason === 'aborted' ? 'stopped'
      : (payload?.reason === 'completed' ? 'completed' : 'failed'))
    orchestratedTargets.set(chatKey, entry)
  }
  // 完成推送入批（beta.33）：非编排目标/关闭推送的面板派活在内部自行过滤
  try { queueOrchDoneReport(payload) } catch (_) { /* 推送失败不影响 done 分发 */ }
  // 队列消费（beta.33）：turn 结束自动发送该会话排队的下一条指令
  try { void drainDispatchQueue(chatKey) } catch (_) { /* 队列失败不影响 done 分发 */ }
  scheduleBroadcastOrchestratorActivity({ reason: 'turn-done' })
  const set = turnDoneListeners.get(chatKey)
  if (!set || set.size === 0) return
  for (const fn of [...set]) {
    try { fn(payload) } catch (_) {}
  }
}

// —— 目标解析 ——

function normalizeHint(value) {
  return String(value || '').trim().toLowerCase()
}

function chatKeyTailMatches(hint, chatKey) {
  if (!hint || !chatKey) return false
  if (hint === chatKey.toLowerCase()) return true
  const idx = chatKey.toLowerCase().lastIndexOf(hint)
  return idx > 0 && idx + hint.length === chatKey.length && hint.length >= CHAT_KEY_TAIL_MIN_LEN
}

/**
 * 在项目会话列表中解析目标。匹配优先级：
 * chatKey 精确/尾号 > cliSessionId 精确 > title 精确（忽略大小写）> title 前缀
 * > title 包含（中缀简称，仅唯一命中）。多命中视为歧义错误并返回候选清单。
 */
function matchSession(hint, sessions) {
  const q = normalizeHint(hint)
  if (!q) return { error: '目标会话不能为空' }
  const list = Array.isArray(sessions) ? sessions : []

  const byKey = list.find(s => s.chatKey && (s.chatKey.toLowerCase() === q || chatKeyTailMatches(q, s.chatKey)))
  if (byKey) return { session: byKey }

  const byCli = list.find(s => s.cliSessionId && s.cliSessionId.toLowerCase() === q)
  if (byCli) return { session: byCli }

  const byTitleExact = list.filter(s => normalizeHint(s.title) === q)
  if (byTitleExact.length === 1) return { session: byTitleExact[0] }
  if (byTitleExact.length > 1) {
    return { error: `标题 "${hint}" 命中 ${byTitleExact.length} 个会话，请用更长的标题或 chatKey 尾号`, candidates: byTitleExact }
  }

  const byPrefix = list.filter(s => {
    const t = normalizeHint(s.title)
    return t && t.startsWith(q)
  })
  if (byPrefix.length === 1) return { session: byPrefix[0] }
  if (byPrefix.length > 1) {
    return { error: `前缀 "${hint}" 命中 ${byPrefix.length} 个会话，请提供更长前缀`, candidates: byPrefix }
  }

  // 包含匹配（最后一级，仅唯一命中）：支持"优化2"这类中缀简称。
  const byContains = list.filter(s => {
    const t = normalizeHint(s.title)
    return t && t.includes(q)
  })
  if (byContains.length === 1) return { session: byContains[0] }
  if (byContains.length > 1) {
    return { error: `"${hint}" 命中 ${byContains.length} 个会话，请提供更完整的标题`, candidates: byContains }
  }
  return { error: `未找到会话 "${hint}"` }
}

/**
 * 跨 provider 目标解析（beta.41；P3 多 provider 泛化）：指挥官常被旧上下文误导
 * 传错 provider——实测场景（gt-font-factory）：worker 实为 codex 会话且用户已在
 * 侧栏改名，指挥官却按旧认知查 claude 列表/send，看到的是另一批从未改名的 claude
 * 会话，双方各说各话；更糟的是"无命中→自动新建"兜底会按新名静默分裂出
 * 一个同名 claude 会话。指定池未命中时在**其余 provider** 的解析池里找：
 *   - 恰有一个 provider 精确命中 → 返回 { matched, provider, sessions, crossProvider }，
 *     调用方按目标 provider 路由（send/stop 直接作用到正确会话）。
 *   - 多个 provider 均精确命中 → matched 附 altHint 列出各 provider 候选，
 *     按歧义处理，不自动跨（跨 provider 自动路由在多候选下不可靠）。
 *   - 命中 provider 池内歧义（candidates）→ matched 附 altHint（候选清单），
 *     按歧义处理，不自动新建。
 *   - 其余 provider 均无命中 → 原样返回（保持既有 create 自动兜底语义）。
 * 回退范围（补充项）：provider 为 claude/codex 时"其余 provider"恒只有另一个
 * 老 provider（LEGACY_FALLBACK_PROVIDERS），codebuddy 池不参与——与 codebuddy
 * 接入前的行为逐字一致（另一池唯一命中即 beta.41 原语义并跟随路由；只有另一
 * 池的近似候选才算歧义，不因 codebuddy 池里有会话而报"多个 provider 均命中"
 * 或阻止自动新建）。provider 为 codebuddy 时回退到 claude、codex 两个池，
 * 多池命中按歧义处理。文案与返回结构逐字保持。
 */
async function matchSessionWithFallback(cwd, provider, hint, { allowCross = true, allProviders = false, registeredCwd = '' } = {}) {
  const sessions = await resolveSessionPool(cwd, provider, { registeredCwd })
  const matched = matchSession(hint, sessions)
  if (!matched.error) {
    // beta.42：命中的是登记表跨 provider 条目（解析池含跨项目/跨 provider
    // 编排目标）→ 跟随条目真实 provider，否则 send/status/stop/rename 会按
    // 请求 provider 的 runtime 错路由（真实故障：claude 池直接命中 codex
    // 登记条目，指令被发往 claude runtime）
    const regProvider = matched.session?.provider
    if (regProvider && PROVIDERS.includes(regProvider) && regProvider !== provider) {
      if (!allowCross) {
        return {
          matched: {
            ...matched,
            altHint: `命中目标实际属于 provider "${regProvider}"（尾号 ${String(matched.session.chatKey).slice(-8)}）——请显式传 provider: "${regProvider}"`,
          },
          provider, sessions,
        }
      }
      return {
        matched,
        provider: regProvider,
        sessions,
        crossProvider: { from: provider, to: regProvider, reason: '登记表条目属于另一 provider' },
      }
    }
    return { matched, provider, sessions }
  }
  // P3 泛化：逐个其余 provider 池查找（dep 未注册的 provider 视为无会话，
  // 静默跳过——三 provider 渐进接入互不阻塞）。精确命中与近似候选分开收集。
  // 回退范围：只有显式 codebuddy 才看全部其余池；其余（claude/codex）只在两个
  // 老 provider 间回退，机器上存在 codebuddy 会话不改变 claude/codex 的解析结果。
  const fallbackPool = fallbackPoolFor(provider, { allProviders })
  const altHits = []
  for (const other of fallbackPool) {
    if (other === provider) continue
    let altSessions = null
    try { altSessions = await resolveSessionPool(cwd, other, { registeredCwd }) } catch (_) { altSessions = null }
    if (!altSessions || !altSessions.length) continue
    const alt = matchSession(hint, altSessions)
    if (alt.session) {
      altHits.push({ other, altSessions, alt, kind: 'exact' })
    } else if (Array.isArray(alt.candidates) && alt.candidates.length) {
      altHits.push({ other, altSessions, alt, kind: 'candidates' })
    }
  }
  const exactHits = altHits.filter(h => h.kind === 'exact')
  if (exactHits.length === 1) {
    const { other, altSessions, alt } = exactHits[0]
    if (!allowCross) {
      // 提示模式（多目标查询等可能混 provider 的调用方）：不切换路由，
      // 但把另一 provider 的精确匹配告知指挥官，由其显式指定
      return {
        matched: {
          ...matched,
          altHint: `provider "${other}" 下有精确匹配 "${alt.session.title}"（尾号 ${String(alt.session.chatKey).slice(-8)}）——目标在另一 provider，请显式传 provider: "${other}"`,
        },
        provider, sessions,
      }
    }
    return {
      matched: { session: alt.session },
      provider: other,
      sessions: altSessions,
      crossProvider: { from: provider, to: other, reason: matched.error },
    }
  }
  if (exactHits.length > 1) {
    // 多 provider 同时精确命中：自动路由不可靠（选错 provider 指令落错执行器），
    // 列出全部候选让指挥官显式指定 provider
    const list = exactHits
      .map(h => `provider "${h.other}" 下有精确匹配 "${h.alt.session.title}"（尾号 ${String(h.alt.session.chatKey).slice(-8)}）`)
      .join('；')
    return {
      matched: {
        ...matched,
        altHint: `${list}——多个 provider 均命中，请显式传 provider 指定目标`,
      },
      provider, sessions,
    }
  }
  const candHits = altHits.filter(h => h.kind === 'candidates')
  if (candHits.length >= 1) {
    const { other, alt } = candHits[0]
    const list = alt.candidates.slice(0, 5)
      .map(s => `"${s.title}"（尾号 ${String(s.chatKey).slice(-8)}）`).join('、')
    const moreNote = candHits.length > 1 ? `（另有 ${candHits.length - 1} 个 provider 也有近似会话）` : ''
    return {
      matched: {
        ...matched,
        altHint: `provider "${provider}" 未找到，但 provider "${other}" 下有 ${alt.candidates.length} 个近似会话：${list}${moreNote}——目标可能在另一 provider，请显式传 provider: "${other}" 或改用尾号精确引用`,
      },
      provider, sessions,
    }
  }
  return { matched, provider, sessions }
}

/** 指挥会话自身不可作为目标（同 provider 且同 chatKey 才算自指）。 */
function isSelfReference(commander, ctx, target) {
  return Boolean(commander?.chatKey &&
    String(commander.provider || defaultProvider()) === String(ctx.provider || defaultProvider()) &&
    target?.chatKey === commander.chatKey)
}

/**
 * 编排建新会话的 chatKey（beta.29 create 模式）。格式与渲染端
 * `session-${id}-${Date.now()}` 同族（provider 自己的 chatKey 前缀 + 唯一尾段），
 * 渲染端物化（ORCHESTRATE_ENSURE_SESSION）对格式无假设，仅要求全局唯一；
 * 尾段 ≥12 位（36 进制），chatKey 尾号匹配（≥6 位）可正常引用。
 * 前缀取注册项 orchestration.createPrefix（codex `session-orch-cdx-`、codebuddy
 * `session-orch-cbb-` 等带 provider 区分段，便于日志/取证区分；功能上无约束，
 * inferProviderFromChatKey 据此识别编排新建的会话）。
 */
function createChatKeyForOrchestration(provider) {
  const uniq = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  return `${orchestrationOf(provider)?.createPrefix || 'session-orch-'}${uniq}`
}

// —— 派发启动窗口（beta.31 wait:false 语义修复）——
// runProgrammaticQuery 的 promise 要等目标会话整轮完成才 resolve（双 provider
// 的 handleXxxAgentQuery 全程 await），而 codex CLI 对 MCP tools/call 有 300s
// 硬超时——长任务派发必然超时（gt-font-factory 实测：worker 派发全量
// "timed out awaiting tools/call after 300s"，登记表空、面板空、编排日志 0 条，
// 但目标 turn 实际在跑）。修复：send/create 派发只等一个短启动窗口——
// 窗口内 reject = 启动失败（上报调用方）；resolve = turn 秒级完成；
// 超窗仍在跑 = 派发成功异步执行（后台失败落日志，状态经 status/完成推送/UI 查询）。
const ORCH_DISPATCH_STARTUP_WINDOW_MS = 3000
// provider 可用自己的窗口覆盖缺省值（注册项 orchestration.startupWindowMs）：例如首次派发前
// 有 CLI 能力探测（冷缓存经 cmd shim 跑 --version/--help，单次上限 5s），3s 可能在探测结束前
// 到期——之后才到的「拒绝接收」（accepted:false）就成了超窗结果，无法再上报调用方。
// 未声明 startupWindowMs 的 provider 仍是 3s。

/**
 * 窗口内完成的 run 是否"启动即败"（beta.45）。返回形状由注册项 orchestration.launchResult 声明：
 *   'exitCode'（缺省）resolve(exitCode)，如 SDK 型 query；
 *   'ok'         resolve({ok,error})；
 *   'accepted'   立即 resolve({accepted, runId, reason?, error?})（异步驱动 turn，不等整轮）——
 *                accepted:false 即拒绝接收：运行中互斥（session_already_running）或发送前检查
 *                失败（cli_not_found / cli_incompatible / cli_probe_failed，带可读 error）。
 * 正常秒完成的任务（exitCode 0 / ok:true / accepted:true）返回 null（派发成功）。
 */
function programmaticLaunchFailed(provider, value) {
  try {
    const shape = orchestrationOf(provider)?.launchResult || 'exitCode'
    if (shape === 'ok') {
      if (value && typeof value === 'object' && value.ok === false) {
        return `目标会话启动后立即退出：${value.error || '未知错误'}`
      }
      return null
    }
    if (shape === 'accepted') {
      if (value && typeof value === 'object' && value.accepted === false) {
        if (value.reason === 'session_already_running') {
          return '目标会话拒绝接收指令：会话已在运行中（先 orchestrate_stop 或等本轮完成，或派发时传 when_busy:"queue"）'
        }
        const reason = String(value.reason || '')
        const error = String(value.error || '').trim()
        if (error) return `目标会话拒绝接收指令：${reason ? `${reason} — ` : ''}${error}`
        return `目标会话拒绝接收指令：${reason || '未知原因'}`
      }
      return null
    }
    if (typeof value === 'number' && value !== 0) {
      return `目标会话启动后立即退出（exitCode ${value}，常见原因：resume 的会话文件不存在 / CLI 启动失败）`
    }
  } catch (_) { /* 形状异常按成功处理，交由 status/完成推送兜底 */ }
  return null
}

function launchQueryWithStartupWindow(rt, provider, payload, windowMs = ORCH_DISPATCH_STARTUP_WINDOW_MS) {
  return new Promise((resolve) => {
    // 未显式传 windowMs（等于缺省值）的调用按 provider 自己声明的窗口；
    // 显式传了 windowMs 的调用方（测试）按传入值
    const declaredWindowMs = orchestrationOf(provider)?.startupWindowMs
    const effectiveWindowMs = windowMs === ORCH_DISPATCH_STARTUP_WINDOW_MS && declaredWindowMs
      ? declaredWindowMs
      : windowMs
    // 'accepted' 形状的拒绝可能晚于启动窗口才到（异步接收），超窗后的拒绝转日志取证
    const acceptsAsync = orchestrationOf(provider)?.launchResult === 'accepted'
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null) // 派发成功（异步执行中）
    }, effectiveWindowMs)
    if (typeof timer.unref === 'function') timer.unref() // 不 hold 事件循环（测试/CLI 场景）
    Promise.resolve(rt.runProgrammaticQuery(payload)).then(
      (value) => {
        if (settled) {
          // 窗口外才到的「拒绝接收」（accepted:false）：状态已按「派发成功
          // 异步执行」返回调用方，改不了口——转日志取证（与下方 reject 分支一致）
          if (acceptsAsync) {
            const lateFailure = programmaticLaunchFailed(provider, value)
            if (lateFailure) {
              try {
                rt.log(`${provider}:orchestrate-send-async-rejected`, {
                  commander: payload?._orchestration?.by || '',
                  targetChatKey: payload?.sessionId || '',
                  error: lateFailure,
                })
              } catch (_) { /* 日志失败不影响主流程 */ }
            }
          }
          return
        }
        settled = true
        clearTimeout(timer)
        // beta.45 窗口内完成 ≠ 必然成功：CLI 启动即退（如 resume 找不到会话——
        // "No conversation found" exitCode -1）时 runProgrammaticQuery 也 resolve，
        // 此前一律算"派发成功"返回 sent:true 假成功（真实故障：指挥官以为指令
        // 已送达，反复重发无果，最终弃 codex 侧换 claude 新建，worker 全体漂移）。
        // 秒败如实上报，send/report-push/queue 各调用方走既有失败分支。
        resolve(programmaticLaunchFailed(provider, value))
      },
      (err) => {
        if (settled) {
          // 窗口外后台失败：转日志取证（不吞异常）
          try {
            rt.log(`${provider}:orchestrate-send-async-error`, {
              commander: payload?._orchestration?.by || '',
              targetChatKey: payload?.sessionId || '',
              error: String(err?.message || err),
            })
          } catch (_) { /* 日志失败不影响主流程 */ }
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(String(err?.message || err)) // 启动失败：上报调用方
      },
    )
  })
}

// —— 等待 ——

function waitOnce(chatKey, timeoutMs, provider) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    let poller = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (poller) clearInterval(poller)
      unsubscribe()
      resolve(result)
    }
    const unsubscribe = subscribeTurnDone(chatKey, (payload) => {
      finish({ chatKey, done: true, reason: payload?.reason || 'completed' })
    })
    // 兜底轮询：AGENT_DONE 不保证触发（崩溃/被替换），runtime 消失也视为结束。
    poller = setInterval(() => {
      const state = resolveDeps(provider).getRuntimeState(chatKey)
      if (!state || !state.running) {
        finish({ chatKey, done: true, reason: state?.aborted ? 'aborted' : 'completed' })
      }
    }, WAIT_POLL_INTERVAL_MS)
    timer = setTimeout(() => finish({ chatKey, done: false, reason: 'timeout' }), timeoutMs)
  })
}

async function waitForChatKeys(chatKeys, timeoutMs, provider) {
  const boundedTimeout = Math.min(Math.max(Number(timeoutMs) || DEFAULT_WAIT_TIMEOUT_MS, 1000), MAX_WAIT_TIMEOUT_MS)
  const results = await Promise.all(chatKeys.map(k => waitOnce(k, boundedTimeout, provider)))
  return results
}

// —— 跨项目编排活动登记（beta.30 面板"最近激活"数据源）——
// 每次 orchestrate_send 成功（含 create / 面板分派，统一经 toolSend）登记目标
// 会话。面板快照与工具的目标解析池据此跨项目：面板从"当前项目全部会话"
// 改为"最近编排的会话"；send/stop/status 的解析池 = 本项目扫描 ∪ 登记
// 表（按 chatKey 去重）。运行状态经 provider runtime 全局查询，与项目是否
// 在 UI 打开无关；项目未打开时 transcript 照常落盘，点击跳转才按需打开。
const orchestratedTargets = new Map() // chatKey -> entry
const ORCHESTRATED_TARGETS_LIMIT = 30
const ORCH_ACTIVITY_BROADCAST_DEBOUNCE_MS = 60
let orchActivityBroadcastTimer = null
let orchActivityBroadcastReasons = new Set()

/**
 * 编排活动变更主进程推送：所有窗口共享同一登记表/运行态，折叠面板也靠它
 * 跨 provider 即时对账。纯 Node 单测没有 Electron webContents 时静默跳过。
 */
function scheduleBroadcastOrchestratorActivity({ reason = '' } = {}) {
  const label = String(reason || '').trim()
  if (label) orchActivityBroadcastReasons.add(label)
  if (orchActivityBroadcastTimer) clearTimeout(orchActivityBroadcastTimer)
  orchActivityBroadcastTimer = setTimeout(() => {
    orchActivityBroadcastTimer = null
    const reasons = [...orchActivityBroadcastReasons]
    orchActivityBroadcastReasons = new Set()
    try {
      const { webContents } = require('electron')
      const { CORE_CHANNELS } = require('../../shared/ipcChannels')
      const payload = { reason: reasons.join(','), at: Date.now() }
      for (const contents of webContents?.getAllWebContents?.() || []) {
        if (contents?.isDestroyed?.()) continue
        contents?.send?.(CORE_CHANNELS.ORCHESTRATOR_ACTIVITY_CHANGED, payload)
      }
    } catch (_) { /* 无 Electron / 窗口销毁竞态：不改变编排主流程 */ }
  }, ORCH_ACTIVITY_BROADCAST_DEBOUNCE_MS)
  orchActivityBroadcastTimer.unref?.()
}

// 会话扫描的轻量标题索引：toolSend 已扫描过指挥 provider 的会话池，复用该结果
// 补齐来源标题，避免仅为气泡展示再发一次昂贵的 transcript 扫描。
const sessionTitleCache = new Map() // chatKey -> title
const sessionCwdCache = new Map() // chatKey -> cwd（跨项目来源快照的轻量补全索引）
const SESSION_TITLE_CACHE_LIMIT = 200

function rememberSessionTitle(chatKey, title) {
  const key = String(chatKey || '')
  const value = String(title || '').trim()
  if (!key || !value) return
  sessionTitleCache.delete(key)
  sessionTitleCache.set(key, value)
  if (sessionTitleCache.size > SESSION_TITLE_CACHE_LIMIT) {
    sessionTitleCache.delete(sessionTitleCache.keys().next().value)
  }
}

function resolveFolderBasename(cwd) {
  const raw = String(cwd || '').trim().replace(/[\\/]+$/, '')
  if (!raw) return ''
  const parts = raw.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] || ''
}

function projectDisplayName(cwd) {
  return resolveFolderBasename(cwd) || '(未知项目)'
}

function rememberSessionCwd(chatKey, cwd) {
  const key = String(chatKey || '').trim()
  const value = String(cwd || '').trim()
  if (!key || !value) return
  sessionCwdCache.delete(key)
  sessionCwdCache.set(key, value)
  if (sessionCwdCache.size > SESSION_TITLE_CACHE_LIMIT) {
    sessionCwdCache.delete(sessionCwdCache.keys().next().value)
  }
}

function sessionRecordFromDatabase(db, chatKey) {
  if (!db || !chatKey) return null
  try { return require('../db/dao/sessions').getSession(db, chatKey) || null } catch (_) { return null }
}

/** 同步可得的上下文先补齐；真实 SQLite 的异步补全由 flush/drain 在发送前完成。 */
function knownSessionCwd(chatKey) {
  const key = String(chatKey || '').trim()
  if (!key) return ''
  const registered = String(orchestratedTargets.get(key)?.cwd || '').trim()
  if (registered) return registered
  const cached = String(sessionCwdCache.get(key) || '').trim()
  if (cached) return cached
  const record = sessionRecordFromDatabase(_projectDiscoveryOptionsForTest?.db, key)
  const cwd = String(record?.cwd || '').trim()
  if (cwd) rememberSessionCwd(key, cwd)
  return cwd
}

function projectCwdSnapshot(cwd, otherCwd = '') {
  const value = String(cwd || '').trim()
  const other = String(otherCwd || '').trim()
  return {
    ...(value ? { cwd: value, projectName: resolveFolderBasename(value) } : {}),
    isCrossProject: Boolean(value && other && normalizeProjectCwdKey(value) !== normalizeProjectCwdKey(other)),
  }
}

async function hydrateSessionCwd(chatKey) {
  const key = String(chatKey || '').trim()
  if (!key || knownSessionCwd(key)) return knownSessionCwd(key)
  let db = _projectDiscoveryOptionsForTest?.db || null
  try {
    if (!db) {
      const { getDb } = require('../db')
      db = await getDb({ userDataDir: resolveDbUserDataDir() })
    }
    const record = sessionRecordFromDatabase(db, key)
    const cwd = String(record?.cwd || '').trim()
    if (cwd) {
      rememberSessionCwd(key, cwd)
      const entry = orchestratedTargets.get(key)
      if (entry && !entry.cwd) {
        entry.cwd = cwd
        entry.projectName = resolveFolderBasename(cwd)
        orchestratedTargets.set(key, entry)
      }
    }
    return cwd
  } catch (_) {
    return ''
  }
}

async function hydrateSessionCwds(chatKeys) {
  const keys = [...new Set((chatKeys || []).map(key => String(key || '').trim()).filter(Boolean))]
  await Promise.all(keys.map(hydrateSessionCwd))
}

/** 派发 prompt 摘要（单行化 + 截断，供面板跨项目行展示）。 */
function normalizeLastPrompt(prompt) {
  return String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 90)
}

/** send/create 成功后登记（或刷新）编排目标。 */
function recordOrchestratedTarget(entry) {
  const chatKey = entry?.chatKey
  if (!chatKey) return
  const previous = orchestratedTargets.get(chatKey)
  const title = entry.title || previous?.title || sessionTitleCache.get(chatKey) || '(未命名)'
  const by = entry.by || previous?.by || ''
  const cwd = String(entry.cwd || previous?.cwd || knownSessionCwd(chatKey) || '').trim()
  const byCwd = String(entry.byCwd || previous?.byCwd || knownSessionCwd(by) || '').trim()
  rememberSessionTitle(chatKey, title)
  rememberSessionCwd(chatKey, cwd)
  rememberSessionCwd(by, byCwd)
  const resolvedCliSessionId = entry.cliSessionId || previous?.cliSessionId || ''
  const resolvedFilePath = entry.filePath || previous?.filePath || ''
  orchestratedTargets.set(chatKey, {
    provider: String(entry.provider || previous?.provider || defaultProvider()),
    chatKey,
    title,
    titleLocked: entry.titleLocked === true || Boolean(previous?.titleLocked),
    cwd,
    projectName: resolveFolderBasename(cwd),
    ...(resolvedCliSessionId ? { cliSessionId: String(resolvedCliSessionId) } : {}),
    ...(resolvedFilePath ? { filePath: String(resolvedFilePath) } : {}),
    resumeAllowed: entry.resumeAllowed !== false,
    updatedAt: entry.updatedAt || Date.now(),
    fileSizeBytes: entry.fileSizeBytes || 0,
    by,
    // 派发者上下文（beta.33 完成推送）：byCwd = 指挥会话自己的项目目录（跨项目
    // 派发时与目标 cwd 不同，注入指挥会话必须用它）；notifyDone=false 不推送
    ...(byCwd ? { byCwd } : {}),
    notifyDone: entry.notifyDone !== false,
    // 最近派发的任务摘要（beta.32）：跨项目/跨 provider 行的"实质内容"——
    // 面板本地 chats 摘要只覆盖当前项目，登记行带 prompt 摘要兜底展示
    lastPrompt: normalizeLastPrompt(entry.lastPrompt),
    lastAt: Date.now(),
    // 运行计时 / 预期 / 上轮耗时由派发与收尾写点维护（markOrchestratedRun* / finishOrchestratedRun）：
    // 登记刷新时原样承接——运行中排队（when_busy:"queue"）与插队会再次登记，不能把本轮起点与 ETA 抹掉
    ...(previous?.runStartedAt > 0 ? { runStartedAt: previous.runStartedAt } : {}),
    ...(previous?.runIdleAt > 0 ? { runIdleAt: previous.runIdleAt } : {}),
    ...(previous?.eta ? { eta: previous.eta } : {}),
    ...(previous?.activeModel ? { activeModel: previous.activeModel } : {}),
    ...(previous?.lastDurationMs > 0 ? { lastDurationMs: previous.lastDurationMs } : {}),
  })
  // 上限淘汰最旧（lastAt 升序删除），防长期运行无限增长
  if (orchestratedTargets.size > ORCHESTRATED_TARGETS_LIMIT) {
    const stale = [...orchestratedTargets.entries()]
      .sort((a, b) => (a[1].lastAt || 0) - (b[1].lastAt || 0))
      .slice(0, orchestratedTargets.size - ORCHESTRATED_TARGETS_LIMIT)
    for (const [k] of stale) orchestratedTargets.delete(k)
  }
  scheduleBroadcastOrchestratorActivity({ reason: 'target-recorded' })
}

// —— 运行计时与预期时间（ETA）——
// 同模型近期真实正常完工耗时的校准表：纯内存（红线：编排不新增持久化），
// key = provider:model，每桶环形队列上限 10；应用重启后从零开始。
const etaCalibrationStore = new Map()
// 面板快照兜底收尾的宽限期：done 回调未到时，间隔 ≥ 宽限期连续两次观察到空闲才结算
const ORCH_RUN_SETTLE_GRACE_MS = 1500

/** 读目标会话当前实际运行的模型（runtime 态优先，回落调用方给的候选）。 */
function currentRunModel(rt, chatKey, fallback = '') {
  try { return String(rt?.getRuntimeState?.(chatKey)?.model || fallback || '').trim() } catch (_) { return String(fallback || '') }
}

/** 派发成功：记录本轮运行起点与 ETA。merged（运行中插队并入当前轮）时沿用已有的起点与预期，不重置计时。 */
function markOrchestratedRunStarted(chatKey, { eta, activeModel = '', merged = false, startedAt = 0 } = {}) {
  const entry = orchestratedTargets.get(chatKey)
  if (!entry) return null
  if (!(merged && entry.runStartedAt > 0)) {
    // startedAt = 真正发起 query 的时刻（启动窗口等待 / 落库之前的那一刻），计时才不偏晚
    entry.runStartedAt = startedAt > 0 ? startedAt : Date.now()
    entry.eta = eta
  }
  entry.runIdleAt = 0
  if (activeModel) entry.activeModel = activeModel
  return entry
}

/** 派发成功后计算本轮 ETA 并登记运行起点（provider/model 取最终路由后的目标与实际运行模型）。 */
function beginOrchestratedRun(chatKey, { rt, prompt, estimatedMinutes, model = '', merged = false, startedAt = 0 }) {
  const runModel = currentRunModel(rt, chatKey, model)
  const eta = estimateTaskEta({
    estimatedMinutes, prompt,
    provider: orchestratedTargets.get(chatKey)?.provider, model: runModel, store: etaCalibrationStore,
  })
  markOrchestratedRunStarted(chatKey, { eta, activeModel: runModel, merged, startedAt })
  return eta
}

/** toolSend 返回里的轻量 eta 字段（不暴露秒级与校准内部，仅作界面参考）。 */
function etaPayload(eta) {
  return eta ? { eta: { minMinutes: eta.minMinutes, maxMinutes: eta.maxMinutes, calibrated: eta.calibratedCount > 0 } } : {}
}

/**
 * 回合结束收尾（done 回调 / 快照兜底 / toolStop 共用，幂等）：算出上轮耗时并清起点。
 * outcome 仅 'completed' 记入校准样本——叫停（stopped）与失败不污染同模型实测。
 * endedAt 默认当前时刻；快照兜底传首次观察到空闲的时刻（真实结束时间最接近的上界）。
 */
function finishOrchestratedRun(chatKey, outcome, endedAt = Date.now()) {
  const entry = orchestratedTargets.get(chatKey)
  if (!entry || !(entry.runStartedAt > 0)) return false
  const durationMs = endedAt - entry.runStartedAt
  entry.runStartedAt = 0
  entry.runIdleAt = 0
  if (durationMs <= 0) return true
  entry.lastDurationMs = durationMs
  // hadUserWait：各 provider 的 AGENT_DONE 暂无"等用户输入"信号，先按 false；采样门禁已在 ETA 模块就位
  recordCompletedSample(etaCalibrationStore, {
    provider: entry.provider, model: entry.activeModel, durationMs, outcome, hadUserWait: false,
  })
  return true
}

/**
 * 面板快照兜底（AGENT_DONE 不保证触发）：发现运行中条目已空闲时结算上轮耗时。
 * 首次看到空闲只打时间戳，宽限期内若 done 回调到达则由它按真实结局收尾（避免把人工
 * 叫停误记为正常完工样本）；持续空闲超过宽限期仍无回调才按正常完成结算。
 */
function settleOrchestratedRunFromSnapshot(entry, running) {
  if (running) { entry.runIdleAt = 0; return }
  if (!(entry.runStartedAt > 0)) return
  if (!(entry.runIdleAt > 0)) { entry.runIdleAt = Date.now(); return }
  if (Date.now() - entry.runIdleAt >= ORCH_RUN_SETTLE_GRACE_MS) finishOrchestratedRun(entry.chatKey, 'completed', entry.runIdleAt)
}

// —— 完成推送（beta.33）：子会话 turn 结束 → 聚合汇报注入指挥会话 ——
// 攒批（coalescing）：窗口（ORCH_REPORT_COALESCE_MS）内多个子会话完成合并成
// 一条推送、指挥会话一个 turn 通盘处理；指挥会话 busy 则继续攒到空闲——避免
// 逐条唤醒导致"处理 2 号汇报时 3 号结论不在上下文"的信息浪费。汇报读取目标
// transcript 尾部的最后一条完整 assistant 回复；长内容仅聊窗显示层折叠，完整
// 原文仍注入指挥官并可通过“展开查看完整汇报”查看，不在生成/IPC/存储层截断。
// 推送 turn 标记 _orchestration.report=true：断环豁免（report turn 是指挥官的
// 决策 turn，保留完整编排权），且注入失败自动重试（≤3 次）。

const pendingReports = new Map() // commanderChatKey -> { byCwd, items: Map<targetChatKey, item>, timer, attempts }

/**
 * chatKey 前缀 → provider 推断（P3 表驱动，测试锁定）。前缀表从注册项派生：
 * 每家两个前缀——编排新建前缀（orchestration.createPrefix）与 UI 会话前缀
 * （sessionKeyPrefix），按前缀长度降序做最长前缀匹配，因此更具体的编排前缀
 * （如 session-orch-cdx-）总是先于通用前缀（如 session-）命中，与逐家手写时逐项一致。
 * 无法识别（空 / 裸 cliSessionId）回落缺省 provider——与 beta.45 前行为一致
 * （进入推送路由的指挥会话 chatKey 必然来自物化链路，形态可枚举）。
 */
function chatKeyPrefixTable() {
  if (_chatKeyPrefixTable) return _chatKeyPrefixTable
  const table = []
  for (const id of PROVIDERS) {
    const provider = getProvider(id)
    for (const prefix of [provider?.orchestration?.createPrefix, provider?.sessionKeyPrefix]) {
      if (prefix) table.push({ prefix: String(prefix), provider: id })
    }
  }
  table.sort((a, b) => b.prefix.length - a.prefix.length)
  _chatKeyPrefixTable = table
  return table
}

function inferProviderFromChatKey(chatKey) {
  const key = String(chatKey || '')
  const hit = chatKeyPrefixTable().find((row) => key.startsWith(row.prefix))
  return hit ? hit.provider : defaultProvider()
}

function commanderProviderOf(chatKey) {
  // beta.45 修复：codex 会话 chatKey 恒为 `codex-session-` 前缀（如
  // codex-session-chat-72-*、codex-session-1783*），claude 恒为 `session-` 前缀。
  // 此前误判 `'codex::'`（beta.33 笔误，该格式从未存在过）——codex 指挥官的
  // 完成汇报推送全部按 claude 路由，用 claude 执行器 resume codex 的 uuid
  // 必然 "No conversation found" 秒败，指挥官全天收不到任何 worker 汇报
  // （2026-11-14 实测 40+ 次推送无一成功，间接引发 worker 全体漂移 claude）。
  // P3：登记条目显式 provider 优先（比前缀推断权威——登记表记录了 send 时
  // 跟随后的真实 provider；指挥会话若曾作为编排目标被登记，推送路由按其
  // 真实 provider 走），前缀推断兜底。
  const entry = orchestratedTargets.get(String(chatKey || ''))
  if (entry?.provider && PROVIDERS.includes(entry.provider)) return entry.provider
  return inferProviderFromChatKey(chatKey)
}

/** 构造派发来源。标题优先取工具上下文、会话扫描缓存与编排登记表，缺失时由 UI 回退尾号。 */
function orchestrationDispatchSource(commander, cwd, targetCwd = '') {
  const by = String(commander?.chatKey || '')
  if (by === 'console') return { by, kind: 'console' }
  const registered = orchestratedTargets.get(by)
  const byProvider = String(commander?.provider || registered?.provider || commanderProviderOf(by) || '')
  const byTitle = String(commander?.title || sessionTitleCache.get(by) || registered?.title || '').trim()
  const byCwd = String(commander?.cwd || registered?.cwd || knownSessionCwd(by) || cwd || '').trim()
  return {
    by,
    kind: 'dispatch',
    sender: {
      provider: byProvider,
      title: byTitle,
      chatKey: by,
      chatKeyTail: by.slice(-8),
      ...projectCwdSnapshot(byCwd, targetCwd || cwd),
    },
  }
}

/** 出队时仅使用入队快照，避免目标空闲后指挥会话改名导致同一条指令来源漂移。 */
function queuedOrchestrationDispatchSource(item, targetCwd = '') {
  const by = String(item?.by || '')
  if (by === 'console') return { by, kind: 'console' }
  const byCwd = String(item?.byCwd || knownSessionCwd(by) || '').trim()
  return {
    by,
    kind: 'dispatch',
    sender: {
      provider: String(item?.byProvider || commanderProviderOf(by) || ''),
      title: String(item?.byTitle || ''),
      chatKey: by,
      chatKeyTail: by.slice(-8),
      ...projectCwdSnapshot(byCwd, targetCwd),
    },
  }
}

/** 目标 transcript 尾部提取最后一条完整 assistant 回复（失败返回空串，推送降级）。 */
function extractReportSummary(entry, payload) {
  const filePath = payload?.filePath || entry.filePath || ''
  if (!filePath) return ''
  try {
    const { extractLastAssistantSummary } = require('../sessionTitleUtils')
    return extractLastAssistantSummary(filePath, entry.provider, { full: true })
  } catch (_) { return '' }
}

/** AGENT_DONE 入批：同目标重复 done 取最新；面板派活（console）/notify 关闭跳过。 */
function queueOrchDoneReport(payload) {
  const chatKey = String(payload?.sessionId || '')
  const entry = chatKey ? orchestratedTargets.get(chatKey) : null
  if (!entry) return
  if (entry.notifyDone === false) return
  const by = entry.by || ''
  if (!by || by === 'console' || by === chatKey) return
  // byCwd 暂缺时仍先入批，flush 前从会话池 / SQLite 补全；无法定位时才放弃注入。
  const targetCwd = String(entry.cwd || knownSessionCwd(chatKey) || '').trim()
  const commanderCwd = String(entry.byCwd || knownSessionCwd(by) || '').trim()
  if (targetCwd && !entry.cwd) {
    entry.cwd = targetCwd
    entry.projectName = resolveFolderBasename(targetCwd)
  }
  if (commanderCwd) entry.byCwd = commanderCwd
  let batch = pendingReports.get(by)
  if (!batch) {
    batch = { byCwd: commanderCwd, items: new Map(), timer: null, attempts: 0 }
    pendingReports.set(by, batch)
  }
  batch.byCwd = commanderCwd || batch.byCwd || ''
  batch.items.set(chatKey, {
    targetChatKey: chatKey,
    title: entry.title,
    provider: entry.provider,
    cwd: targetCwd,
    reason: payload?.reason === 'aborted' ? 'aborted' : (payload?.reason === 'completed' ? 'completed' : 'failed'),
    doneAt: Date.now(),
    summary: extractReportSummary(entry, payload),
  })
  if (batch.timer) clearTimeout(batch.timer)
  batch.timer = setTimeout(() => { void flushOrchReports(by) }, ORCH_REPORT_COALESCE_MS)
  if (typeof batch.timer.unref === 'function') batch.timer.unref()
}

/** 攒批到期冲刷：指挥会话空闲 → 注入合并汇报；busy → 续攒等空闲。 */
async function flushOrchReports(commanderChatKey) {
  const batch = pendingReports.get(commanderChatKey)
  if (!batch || batch.items.size === 0) { pendingReports.delete(commanderChatKey); return }
  const provider = commanderProviderOf(commanderChatKey)
  let rt
  try { rt = resolveDeps(provider) } catch (_) { pendingReports.delete(commanderChatKey); return }
  let state = null
  try { state = rt.getRuntimeState(commanderChatKey) } catch (_) {}
  if (state?.running && !state.resultReceived) {
    // 指挥会话在跑：续攒（新到达的完成自动并入同一批，不丢）
    if (batch.timer) clearTimeout(batch.timer)
    batch.timer = setTimeout(() => { void flushOrchReports(commanderChatKey) }, ORCH_REPORT_COALESCE_MS)
    if (typeof batch.timer.unref === 'function') batch.timer.unref()
    return
  }
  pendingReports.delete(commanderChatKey)
  if (batch.timer) clearTimeout(batch.timer)
  const items = [...batch.items.values()].sort((a, b) => a.doneAt - b.doneAt)
  await hydrateSessionCwds([commanderChatKey, ...items.map(item => item.targetChatKey)])
  batch.byCwd = String(batch.byCwd || knownSessionCwd(commanderChatKey) || '').trim()
  for (const item of items) {
    item.cwd = String(item.cwd || knownSessionCwd(item.targetChatKey) || '').trim()
  }
  if (!batch.byCwd) {
    rt.log(`${provider}:orchestrate-report-push-error`, {
      commander: commanderChatKey,
      error: '无法从编排登记、会话池或 SQLite 补全指挥会话 cwd，已避免向未知项目注入',
      dropped: true,
    })
    return
  }
  const stillRunning = listRunningTargetsOf(commanderChatKey)
  const prompt = formatOrchReport(items, stillRunning, batch.byCwd)
  rt.log(`${provider}:orchestrate-report-push`, {
    commander: commanderChatKey,
    targets: items.map(i => `${i.provider}:${i.targetChatKey}`),
    count: items.length,
    attempt: (batch.attempts || 0) + 1,
    ...(stillRunning.length ? { stillRunning: stillRunning.map(s => s.title) } : {}),
  })
  const launchErr = await launchQueryWithStartupWindow(rt, provider, {
    prompt,
    cwd: batch.byCwd,
    sessionId: commanderChatKey,
    ...runModePayload(provider, defaultRunMode(provider)),
    _orchestration: {
      by: 'orchestration-report',
      kind: 'report',
      // 断环豁免标记：report turn 是指挥官的决策 turn，保留完整编排权
      report: true,
      targets: items.map(i => ({
        title: i.title || '',
        chatKey: i.targetChatKey || '',
        chatKeyTail: String(i.targetChatKey || '').slice(-8),
        provider: i.provider || '',
        reason: i.reason || 'completed',
        ...projectCwdSnapshot(i.cwd, batch.byCwd),
      })),
    },
  })
  if (launchErr) {
    // 注入失败不丢汇报：重入批重试（≤3 次），超限落日志（指挥会话可能已被删除）
    if ((batch.attempts || 0) + 1 < ORCH_REPORT_MAX_ATTEMPTS) {
      const retry = { byCwd: batch.byCwd, items: batch.items, timer: null, attempts: (batch.attempts || 0) + 1 }
      pendingReports.set(commanderChatKey, retry)
      retry.timer = setTimeout(() => { void flushOrchReports(commanderChatKey) }, ORCH_REPORT_COALESCE_MS)
      if (typeof retry.timer.unref === 'function') retry.timer.unref()
    }
    rt.log(`${provider}:orchestrate-report-push-error`, {
      commander: commanderChatKey,
      error: String(launchErr).slice(0, 300),
      dropped: (batch.attempts || 0) + 1 >= ORCH_REPORT_MAX_ATTEMPTS,
    })
  }
}

/** 该指挥官名下仍在运行的其他编排目标（汇报附全貌，辅助叫停/再派决策）。 */
function listRunningTargetsOf(commanderChatKey) {
  const out = []
  for (const entry of orchestratedTargets.values()) {
    if (entry.by !== commanderChatKey) continue
    let running = false
    try {
      const state = resolveDeps(entry.provider).getRuntimeState(entry.chatKey)
      running = Boolean(state?.running && !state.resultReceived)
    } catch (_) {}
    if (running) out.push({ title: entry.title, provider: entry.provider, chatKeyTail: String(entry.chatKey).slice(-8) })
  }
  return out
}

function formatOrchReport(items, stillRunning, byCwd = '') {
  const lines = items.map((it, idx) => {
    const tail = String(it.targetChatKey).slice(-8)
    const verdict = it.reason === 'aborted'
      ? '已被停止'
      : (it.reason === 'failed' ? '执行失败' : '已完成')
    const summary = it.summary
      ? `，结果：${it.summary}`
      : '（未能提取结果摘要，可打开该会话或用 orchestrate_status 查看）'
    const isCrossProject = Boolean(byCwd && it.cwd && normalizeProjectCwdKey(it.cwd) !== normalizeProjectCwdKey(byCwd))
    const projectLabel = isCrossProject
      ? ` · ${resolveFolderBasename(it.cwd) || it.projectName || '(未知项目)'}`
      : ''
    return `${idx + 1}. [${it.provider}${projectLabel}] ${it.title}（尾号 ${tail}）${verdict}${summary}`
  })
  const runningLine = stillRunning.length
    ? `\n\n仍在运行的子会话：${stillRunning.map(s => `${s.title}（${s.provider}，尾号 ${s.chatKeyTail}）`).join('、')}——完成后会自动推送汇报，也可用 orchestrate_status 查看或 orchestrate_stop 叫停。`
    : ''
  return `【编排汇报】以下 ${items.length} 个子会话本轮已结束，结果可能相互关联，请通盘考虑后再决定下一步（验收/追问/派发新任务）：\n${lines.join('\n')}${runningLine}`
}

// —— 模型与思考强度解析（1.5.0，零硬编码，按目标激活渠道动态校验）——

function normalizeEffortList(values) {
  if (!Array.isArray(values)) return null
  const out = []
  for (const item of values) {
    const id = String(typeof item === 'string' ? item : (item?.id ?? item?.value ?? '')).trim().toLowerCase()
    if (id && ORCH_EFFORT_ORDER.includes(id) && !out.includes(id)) out.push(id)
  }
  return out
}

function normalizeModelCatalog(raw) {
  if (!raw || typeof raw !== 'object') return null
  const defaultModel = String(raw.defaultModel ?? raw.model ?? '').trim()
  const tierModels = {}
  if (raw.tierModels && typeof raw.tierModels === 'object') {
    for (const tier of MODEL_TIER_ALIASES) {
      const id = String(raw.tierModels[tier] || '').trim()
      if (id) tierModels[tier] = id
    }
  }
  const models = []
  const byId = new Map()
  const pushModel = (entry) => {
    const isObj = entry && typeof entry === 'object'
    const id = String(isObj ? (entry.id ?? entry.model ?? entry.value ?? '') : (entry ?? '')).trim()
    if (!id) return
    const existing = byId.get(id)
    const efforts = isObj && entry.efforts !== undefined
      ? normalizeEffortList(entry.efforts)
      : null
    const supportsEffort = isObj && typeof entry.supportsEffort === 'boolean' ? entry.supportsEffort : undefined
    if (existing) {
      if (efforts !== null && existing.efforts === null) existing.efforts = efforts
      if (supportsEffort !== undefined && existing.supportsEffort === undefined) existing.supportsEffort = supportsEffort
      return
    }
    const normalized = {
      id,
      ...(efforts !== null ? { efforts } : { efforts: null }),
      ...(supportsEffort !== undefined ? { supportsEffort } : {}),
    }
    byId.set(id, normalized)
    models.push(normalized)
  }
  if (defaultModel) pushModel(defaultModel)
  if (Array.isArray(raw.models)) {
    for (const item of raw.models) pushModel(item)
  }
  for (const tier of MODEL_TIER_ALIASES) {
    if (tierModels[tier]) pushModel(tierModels[tier])
  }
  const providerEfforts = raw.efforts !== undefined ? normalizeEffortList(raw.efforts) : null
  const supportsEffort = typeof raw.supportsEffort === 'boolean'
    ? raw.supportsEffort
    : (providerEfforts !== null && providerEfforts.length === 0 ? false : undefined)
  return {
    defaultModel,
    models,
    efforts: providerEfforts,
    tierModels,
    ...(supportsEffort !== undefined ? { supportsEffort } : {}),
    ...(raw.dynamic === true ? { dynamic: true } : {}),
  }
}

async function readProviderModelCatalog(rt) {
  if (typeof rt?.getModelCatalog !== 'function') return null
  try {
    return normalizeModelCatalog(await rt.getModelCatalog())
  } catch (_) {
    return null
  }
}

async function readSessionPreference(rt, chatKey, meta = null) {
  if (!chatKey || typeof rt?.getSessionPreference !== 'function') return null
  try {
    const pref = await rt.getSessionPreference(chatKey, meta)
    if (!pref || typeof pref !== 'object') return null
    const model = String(pref.model || '').trim()
    const effort = String(pref.effort ?? pref.reasoningEffort ?? pref.thoughtLevel ?? '').trim().toLowerCase()
    const modelTier = String(pref.modelTier || '').trim().toLowerCase()
    if (!model && !effort && !modelTier) return null
    return {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(modelTier ? { modelTier } : {}),
    }
  } catch (_) {
    return null
  }
}

function formatModelControlForList(catalog) {
  if (!catalog) return null
  if (!catalog.models.length && !catalog.defaultModel && catalog.dynamic !== true) return null
  const models = catalog.models.map((item) => ({
    id: item.id,
    ...(Array.isArray(item.efforts) && item.efforts.length ? { efforts: item.efforts } : {}),
    ...(item.supportsEffort === false ? { supportsEffort: false } : {}),
  }))
  return {
    defaultModel: catalog.defaultModel || (models[0]?.id || ''),
    models,
    ...(Array.isArray(catalog.efforts) && catalog.efforts.length ? { efforts: catalog.efforts } : {}),
    ...(catalog.supportsEffort === false ? { supportsEffort: false } : {}),
    ...(catalog.dynamic === true ? { dynamic: true } : {}),
  }
}

function findTierForModel(tierModels, modelId) {
  if (!tierModels || !modelId) return ''
  const target = String(modelId).trim().toLowerCase()
  for (const tier of MODEL_TIER_ALIASES) {
    if (tierModels[tier] && tierModels[tier].toLowerCase() === target) return tier
  }
  return ''
}

function resolveOrchestrationModel(requestedModel, catalog, provider) {
  const raw = String(requestedModel || '').trim()
  if (!raw) return { model: '', modelTier: '', modelEntry: null }
  // provider 未注入目录或声明 dynamic（如 AGY 账号模式尚未协商能力）：向前兼容直通
  if (!catalog) return { model: raw, modelTier: '', modelEntry: null }
  if (!catalog.models.length) {
    if (catalog.dynamic === true) return { model: raw, modelTier: '', modelEntry: null }
    return {
      error: `目标 ${provider} 当前激活渠道未添加任何可用模型，无法指定模型 "${raw}"`,
      candidates: [],
    }
  }
  const lower = raw.toLowerCase()
  // 1) 精确匹配（忽略大小写）
  const exact = catalog.models.find((m) => m.id.toLowerCase() === lower)
  if (exact) {
    return {
      model: exact.id,
      modelTier: findTierForModel(catalog.tierModels, exact.id),
      modelEntry: exact,
    }
  }
  // 2) 档位别名（haiku / sonnet / opus / fable）
  if (MODEL_TIER_ALIASES.includes(lower)) {
    const mapped = catalog.tierModels?.[lower]
    if (mapped) {
      const entry = catalog.models.find((m) => m.id.toLowerCase() === mapped.toLowerCase()) || { id: mapped, efforts: null }
      return { model: entry.id, modelTier: lower, modelEntry: entry }
    }
    if (orchestrationOf(provider)?.supportsTierAliases) {
      const label = getProvider(provider)?.displayName || provider
      return {
        error: `${label} 当前激活渠道未映射 "${lower}" 档位模型`,
        candidates: catalog.models.map((m) => m.id),
      }
    }
  }
  // 3) 唯一子串/短名匹配（忽略大小写）
  const partial = catalog.models.filter((m) => m.id.toLowerCase().includes(lower))
  if (partial.length === 1) {
    return {
      model: partial[0].id,
      modelTier: findTierForModel(catalog.tierModels, partial[0].id),
      modelEntry: partial[0],
    }
  }
  if (partial.length > 1) {
    return {
      error: `模型简称 "${raw}" 在 ${provider} 渠道命中多个候选（歧义），请传完整模型 ID`,
      candidates: partial.map((m) => m.id),
    }
  }
  return {
    error: `模型 "${raw}" 不在 ${provider} 当前激活渠道已添加的模型列表中`,
    candidates: catalog.models.map((m) => m.id),
  }
}

function clampEffortToAllowed(requested, allowed) {
  const targetRank = ORCH_EFFORT_ORDER.indexOf(requested)
  let best = ''
  let bestDist = Infinity
  for (const candidate of allowed) {
    const rank = ORCH_EFFORT_ORDER.indexOf(candidate)
    if (rank < 0) continue
    const dist = Math.abs(rank - targetRank)
    if (dist < bestDist || (dist === bestDist && rank > ORCH_EFFORT_ORDER.indexOf(best))) {
      best = candidate
      bestDist = dist
    }
  }
  return best
}

function resolveOrchestrationEffort(requestedEffort, { modelEntry = null, catalog = null } = {}) {
  const raw = String(requestedEffort || '').trim().toLowerCase()
  if (!raw) return { effort: '', note: '' }
  if (!ORCH_EFFORT_ORDER.includes(raw)) {
    return {
      error: `无效的思考强度 "${requestedEffort}"；合法词表：${ORCH_EFFORT_ORDER.join(' / ')}`,
    }
  }
  if (modelEntry?.supportsEffort === false) {
    return {
      effort: '',
      ignored: true,
      note: `目标模型不支持思考强度设置，已忽略 effort="${raw}" 并照常派发`,
    }
  }
  let allowed = null
  if (Array.isArray(modelEntry?.efforts)) {
    if (modelEntry.efforts.length === 0) {
      return {
        effort: '',
        ignored: true,
        note: `目标模型不支持思考强度设置，已忽略 effort="${raw}" 并照常派发`,
      }
    }
    allowed = modelEntry.efforts
  } else if (catalog?.supportsEffort === false) {
    return {
      effort: '',
      ignored: true,
      note: `目标渠道不支持思考强度设置，已忽略 effort="${raw}" 并照常派发`,
    }
  } else if (Array.isArray(catalog?.efforts)) {
    if (catalog.efforts.length === 0) {
      return {
        effort: '',
        ignored: true,
        note: `目标渠道不支持思考强度设置，已忽略 effort="${raw}" 并照常派发`,
      }
    }
    allowed = catalog.efforts
  }
  // 未知新模型或未声明档位清单：向前兼容直通归一化后的标准值
  if (!allowed) return { effort: raw, note: '' }
  if (allowed.includes(raw)) return { effort: raw, note: '' }
  const clamped = clampEffortToAllowed(raw, allowed)
  if (!clamped) {
    return {
      effort: '',
      ignored: true,
      note: `目标模型未提供可用的思考强度档位，已忽略 effort="${raw}" 并照常派发`,
    }
  }
  return {
    effort: clamped,
    clamped: true,
    note: `目标模型不支持 effort="${raw}"，已自动夹紧为 "${clamped}"（支持：${allowed.join('/')}）`,
  }
}

function modelSelectionPayload(provider, { model = '', effort = '', modelTier = '' } = {}) {
  const spec = orchestrationOf(provider)
  const out = {}
  if (model) out.model = model
  if (effort) {
    out.effort = effort
    if (spec?.effortPayloadField) out[spec.effortPayloadField] = effort
  }
  if (modelTier && spec?.tierPayloadField) out[spec.tierPayloadField] = modelTier
  return out
}

// —— 会话排队（beta.33）：when_busy:"queue" 的派发指令 FIFO，turn done 自动发下一条 ——

const dispatchQueues = new Map() // chatKey -> Array<{prompt, runMode, imagePaths, model, effort, modelTier, estimatedMinutes?, by, byProvider, byTitle, byCwd, notifyDone, queuedAt}>

/** turn 结束时消费队首：目标空闲则立即发送下一条（链式——该 turn 的 done 再消费下一条）。 */
async function drainDispatchQueue(chatKey) {
  const queue = dispatchQueues.get(chatKey)
  if (!queue || queue.length === 0) return
  const entry = orchestratedTargets.get(chatKey)
  // 登记行被 LRU 挤掉/不存在：队列失去路由依据，整队失效（日志留痕）
  if (!entry) {
    dispatchQueues.delete(chatKey)
    return
  }
  let rt
  try { rt = resolveDeps(entry.provider) } catch (_) { dispatchQueues.delete(chatKey); return }
  let state = null
  try { state = rt.getRuntimeState(chatKey) } catch (_) {}
  // 竞态保护：done 瞬间仍在跑（罕见），留给下一次 done 消费，不抢跑
  if (state?.running && !state.resultReceived) return
  const item = queue.shift()
  if (queue.length === 0) dispatchQueues.delete(chatKey)
  const applyQueuedModelControl = isModelControlEnabled()
  const modelFields = applyQueuedModelControl
    ? modelSelectionPayload(entry.provider, item)
    : {}
  await hydrateSessionCwds([chatKey, item.by])
  const targetCwd = String(entry.cwd || knownSessionCwd(chatKey) || '').trim()
  item.byCwd = String(item.byCwd || knownSessionCwd(item.by) || '').trim()
  if (targetCwd) {
    entry.cwd = targetCwd
    entry.projectName = resolveFolderBasename(targetCwd)
  }
  rt.log(`${entry.provider}:orchestrate-queue-dispatch`, {
    commander: item.by,
    targetChatKey: chatKey,
    promptChars: String(item.prompt).length,
    ...(Array.isArray(item.imagePaths) && item.imagePaths.length ? { imageCount: item.imagePaths.length } : {}),
    ...(modelFields.model ? { model: modelFields.model } : {}),
    ...(modelFields.effort ? { effort: modelFields.effort } : {}),
    remaining: queue.length,
  })
  scheduleBroadcastOrchestratorActivity({ reason: 'queue-dispatched' })
  const launchErr = await launchQueryWithStartupWindow(rt, entry.provider, {
    prompt: item.prompt,
    cwd: targetCwd,
    sessionId: chatKey,
    ...runModePayload(entry.provider, item.runMode || defaultRunMode(entry.provider)),
    ...modelFields,
    ...(Array.isArray(item.imagePaths) && item.imagePaths.length ? { imagePaths: item.imagePaths } : {}),
    _orchestration: {
      ...queuedOrchestrationDispatchSource(item, targetCwd),
      target: {
        title: entry.title,
        cliSessionId: entry.cliSessionId || '',
        filePath: entry.filePath || '',
        ...(entry.titleLocked ? { titleSource: 'user' } : {}),
      },
      queuedDispatch: true,
    },
  })
  if (launchErr) {
    // 启动失败该条丢弃（重试对已删会话无意义），明细落日志取证
    rt.log(`${entry.provider}:orchestrate-queue-dispatch-error`, {
      targetChatKey: chatKey,
      error: String(launchErr).slice(0, 300),
    })
    return
  }
  // 真正启动执行才算开跑：此刻才记运行起点与 ETA（入队时只是预估意图，不算作业时间）
  beginOrchestratedRun(chatKey, {
    rt, prompt: item.prompt, estimatedMinutes: item.estimatedMinutes, model: modelFields.model,
  })
}

/** 登记表条目转 matchSession 可用的 summary 形状（带 cwd，跨项目执行依据）。 */
function orchestratedTargetToSummary(entry) {
  return {
    chatKey: entry.chatKey,
    title: entry.title,
    ...(entry.titleLocked ? { titleSource: 'user' } : {}),
    // beta.42：条目真实 provider——解析池合并登记表跨 provider 目标（跨项目
    // 指挥设计），命中方需据此跟随路由，否则会按请求 provider 错发
    provider: entry.provider,
    cliSessionId: entry.cliSessionId || '',
    filePath: entry.filePath || '',
    resumeAllowed: entry.resumeAllowed,
    cwd: entry.cwd,
    updatedAt: entry.updatedAt,
    fileSize: entry.fileSizeBytes,
  }
}

/**
 * 目标解析池：本项目扫描结果 ∪ 登记表跨项目会话（按 chatKey 去重）。
 * 登记条目在扫描池缺位时补入（含本项目 registry 缺失场景），不产生歧义重复。
 * opts.commanderKey（视野隔离，beta.37）：提供时登记条目仅补入"该指挥官自己
 * 编排过的"（by 匹配）且 provider 一致的目标——其他指挥官/面板（by='console'）
 * 编排的会话不进入其列表视野（登记表是全局共享的，不过滤会串台）。仅
 * list_sessions 默认列表使用；send/status/stop 的解析池不传该参数
 * （保持全局：跨指挥官目标经 recent:true 发现后仍可直接指挥）。
 */
async function resolveSessionPool(ctxCwd, provider, opts = {}) {
  const rt = resolveDeps(provider)
  const sessions = await rt.listProjectSessions(ctxCwd)
  const pool = Array.isArray(sessions) ? sessions.slice() : []
  for (const session of pool) {
    rememberSessionTitle(session?.chatKey, session?.title)
    rememberSessionCwd(session?.chatKey, session?.cwd || ctxCwd)
  }
  const poolIndexByKey = new Map()
  pool.forEach((s, idx) => {
    if (s?.chatKey) poolIndexByKey.set(s.chatKey, idx)
  })
  const commanderKey = opts.commanderKey || ''
  for (const entry of orchestratedTargets.values()) {
    // beta.45 池按 provider 隔离（一线根治）：登记表是跨 provider 全局的，
    // 不过滤会混入异 provider 会话——真实故障：codex 指挥官 send(provider:'claude')
    // 在"claude 池"里命中 codex worker，指令被发往 claude 执行器（resume codex
    // uuid 秒败）。matchSessionWithFallback 的登记条目 provider 跟随（beta.42）
    // 是二线兜底，此处从源头保证池纯净。跨项目指挥不受影响：同 provider 的
    // 跨 cwd 条目照常补入；跨 provider 指挥仍走 beta.41 未命中兜底链路。
    if (entry.provider !== provider) continue
    if (opts.registeredCwd && normalizeProjectCwdKey(entry.cwd) !== normalizeProjectCwdKey(opts.registeredCwd)) continue
    if (commanderKey && entry.by !== commanderKey) continue
    if (!poolIndexByKey.has(entry.chatKey)) {
      poolIndexByKey.set(entry.chatKey, pool.length)
      pool.push(orchestratedTargetToSummary(entry))
    } else if (entry.titleLocked) {
      const idx = poolIndexByKey.get(entry.chatKey)
      const existing = pool[idx]
      if (existing?.titleSource === 'user' && existing.title) {
        entry.title = existing.title
      } else if (existing && entry.title) {
        // create:true / rename 显式锁定的用户级标题优先于 CLI 自动生成的摘要标题
        pool[idx] = { ...existing, title: entry.title, titleSource: 'user' }
      }
    }
  }
  return pool
}

// —— 工具实现 ——
// ctx = { cwd, provider, commander: { provider, chatKey } }
// 返回 CallToolResult：{ content: [{ type: 'text', text }], isError? }

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text) }], isError }
}

function sessionBrief(s, state, pref = null) {
  const model = String(state?.model || pref?.model || s.model || '').trim()
  const effort = String(state?.effort || pref?.effort || s.effort || '').trim()
  return {
    title: s.title || '(未命名)',
    chatKeyTail: String(s.chatKey || '').slice(-8),
    running: Boolean(state?.running),
    resumeAllowed: s.resumeAllowed !== false,
    updatedAt: s.updatedAt || 0,
    fileSizeBytes: s.fileSize || 0,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
  }
}

function resolveProviderArg(ctx, args) {
  const p = String(args?.provider || ctx.provider || defaultProvider())
  if (!PROVIDERS.includes(p)) return { error: `未知 provider "${p}"（支持 ${PROVIDERS.join('/')}）` }
  return { provider: p }
}

let _projectDiscoveryOptionsForTest = null
function projectDiscoveryOptions(extra = {}) {
  return {
    userDataDir: resolveDbUserDataDir(),
    orchestratedTargets: [...orchestratedTargets.values()],
    ...(_projectDiscoveryOptionsForTest || {}),
    ...extra,
  }
}

async function resolveToolProject(ctx, args, { allowCreateDir = false } = {}) {
  const explicit = Boolean(String(args?.project || '').trim() || String(args?.cwd || '').trim())
  if (!explicit) {
    return {
      ok: true,
      explicit: false,
      cwd: ctx.cwd,
      projectName: discoverProjectDisplayName(ctx.cwd),
      isCrossProject: false,
      createdDir: false,
    }
  }
  const resolved = await resolveTargetProjectCwd(projectDiscoveryOptions({
    currentCwd: ctx.cwd,
    project: args?.project,
    cwd: args?.cwd,
    createDir: allowCreateDir && args?.create_dir === true,
  }))
  return resolved.ok ? { ...resolved, explicit: true } : resolved
}

function toolProjectError(resolved) {
  const text = Array.isArray(resolved?.candidates) && resolved.candidates.length
    ? JSON.stringify({ error: resolved.error, candidates: resolved.candidates })
    : String(resolved?.error || '目标项目解析失败')
  return textResult(text, true)
}

async function mapLimit(items, limit, worker) {
  const output = new Array(items.length)
  let cursor = 0
  async function run() {
    while (cursor < items.length) {
      const index = cursor++
      output[index] = await worker(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return output
}

function decorateSessionProject(session, provider, project) {
  return {
    ...session,
    provider: session?.provider || provider,
    cwd: session?.cwd || project?.cwd || '',
    projectName: session?.projectName || project?.projectName || discoverProjectDisplayName(session?.cwd || project?.cwd),
  }
}

/**
 * 同名会话防串仓：先只解析当前项目；当前项目无命中时才查其他已知项目。
 * 其他项目出现多个精确/近似候选时宁可报错，也绝不按标题盲猜目标仓库。
 */
async function matchSessionForTool(ctx, provider, hint, {
  targetProject = null, allowCross = true,
} = {}) {
  const targetCwd = targetProject?.cwd || ctx.cwd
  if (targetProject?.explicit) {
    const resolved = await matchSessionWithFallback(targetCwd, provider, hint, {
      allowCross, allProviders: true, registeredCwd: targetCwd,
    })
    if (resolved.matched?.session) {
      resolved.matched.session = decorateSessionProject(resolved.matched.session, resolved.provider, targetProject)
    }
    resolved.targetCwd = targetCwd
    return resolved
  }

  const current = await matchSessionWithFallback(ctx.cwd, provider, hint, {
    allowCross, registeredCwd: ctx.cwd,
  })
  if (!current.matched.error || current.matched.candidates?.length || current.matched.altHint) {
    if (current.matched?.session) current.matched.session = decorateSessionProject(current.matched.session, current.provider, { cwd: ctx.cwd })
    current.targetCwd = ctx.cwd
    return current
  }

  let knownProjects = []
  try { knownProjects = await discoverKnownProjects(projectDiscoveryOptions()) } catch (_) {}
  // 默认命令只在已经编排过的项目间扩展解析，避免为一次标题匹配扫描全部历史项目；
  // 全量已知项目扫描由 all_projects / 显式 project 查询承担。
  const implicitProjects = new Map()
  for (const entry of orchestratedTargets.values()) {
    if (!entry.cwd || normalizeProjectCwdKey(entry.cwd) === normalizeProjectCwdKey(ctx.cwd)) continue
    implicitProjects.set(normalizeProjectCwdKey(entry.cwd), {
      cwd: entry.cwd,
      projectName: entry.projectName || discoverProjectDisplayName(entry.cwd),
    })
  }
  const projectScopes = orchestratedTargets.size > 0
    ? knownProjects.filter(project => normalizeProjectCwdKey(project.cwd) !== normalizeProjectCwdKey(ctx.cwd))
    : [...implicitProjects.values()]
  const tasks = projectScopes.flatMap(project => fallbackPoolFor(provider).map(providerId => ({ project, providerId })))
  const found = await mapLimit(tasks, 4, async ({ project, providerId }) => {
    try {
      const pool = await resolveSessionPool(project.cwd, providerId, { registeredCwd: project.cwd })
      const matched = matchSession(hint, pool)
      const sessions = matched.session ? [matched.session] : (matched.candidates || [])
      return sessions.map(session => ({ ...decorateSessionProject(session, providerId, project), exact: Boolean(matched.session) }))
    } catch (_) {
      return []
    }
  })
  const byTarget = new Map()
  for (const session of found.flat()) {
    const key = `${session.provider}:${session.chatKey}`
    if (!byTarget.has(key)) byTarget.set(key, session)
    else byTarget.get(key).exact = byTarget.get(key).exact || session.exact
  }
  const candidates = [...byTarget.values()]
  const exact = candidates.filter(session => session.exact)
  if (exact.length === 1) {
    const session = exact[0]
    return {
      matched: { session },
      provider: session.provider,
      sessions: [session],
      targetCwd: session.cwd,
      ...(session.provider !== provider ? { crossProvider: { from: provider, to: session.provider, reason: '其他已知项目唯一命中' } } : {}),
      crossProject: { from: ctx.cwd, to: session.cwd, projectName: session.projectName },
    }
  }
  if (exact.length > 1 || candidates.length > 0) {
    const ambiguous = exact.length > 1 ? exact : candidates
    return {
      matched: {
        error: `会话 "${hint}" 在多个跨项目候选中存在歧义，绝不自动选择其他仓库；请显式传 project 或 chatKeyTail`,
        candidates: ambiguous,
        crossProjectCandidates: true,
      },
      provider,
      sessions: [],
      targetCwd: ctx.cwd,
    }
  }
  current.targetCwd = ctx.cwd
  return current
}

function sessionCandidateBrief(session) {
  return {
    ...sessionBrief(session, null),
    ...(session?.provider ? { provider: session.provider } : {}),
    ...(session?.projectName ? { project: session.projectName } : {}),
    ...(session?.cwd ? { cwd: session.cwd } : {}),
  }
}

function toolSessionMatchError(matched) {
  if (Array.isArray(matched?.candidates) && matched.candidates.length) {
    return textResult(JSON.stringify({
      error: matched.altHint ? `${matched.error}；${matched.altHint}` : matched.error,
      candidates: matched.candidates.map(sessionCandidateBrief),
      hint: '请显式传 project（或 cwd）限定目标项目，或使用 chatKey 尾号精确引用',
    }), true)
  }
  return textResult(matched.altHint ? `${matched.error}；${matched.altHint}` : matched.error, true)
}

async function toolListSessions(args) {
  const rp = resolveProviderArg(this, args)
  if (rp.error) return textResult(rp.error, true)
  // recent:true —— 跨项目模式（beta.30）：列出最近编排过的会话（登记表，
  // 跨 provider，带项目标注）。这些会话可直接作为 orchestrate_send 目标
  // （send 解析池自动含登记表），实现跨项目指挥。
  if (args?.recent === true) {
    const entries = [...orchestratedTargets.values()]
    const lines = await Promise.all(entries.map(async (e) => {
      let state = null
      let pref = null
      try {
        const targetRt = resolveDeps(e.provider)
        state = targetRt.getRuntimeState(e.chatKey)
        pref = await readSessionPreference(targetRt, e.chatKey, e)
      } catch (_) {}
      return {
        ...sessionBrief({ ...e, fileSize: e.fileSizeBytes }, state, pref),
        // 跨项目列表 title 可能撞名（不同项目同名会话），带完整 chatKey 保精确引用
        chatKey: e.chatKey,
        provider: e.provider,
        project: e.projectName,
        cwd: e.cwd,
      }
    }))
    return textResult(JSON.stringify({ scope: 'recent-orchestrated', cwd: this.cwd, count: lines.length, sessions: lines }))
  }
  if (args?.all_projects === true) {
    const projects = await discoverKnownProjects(projectDiscoveryOptions())
    const providerIds = args?.provider ? [rp.provider] : PROVIDERS
    const tasks = projects.flatMap(project => providerIds.map(providerId => ({ project, providerId })))
    const groups = await mapLimit(tasks, 4, async ({ project, providerId }) => {
      try {
        const targetRt = resolveDeps(providerId)
        const pool = await resolveSessionPool(project.cwd, providerId, { registeredCwd: project.cwd })
        const sessions = pool.slice(0, 20)
        return Promise.all(sessions.map(async session => {
          let state = null
          let pref = null
          try { state = targetRt.getRuntimeState(session.chatKey) } catch (_) {}
          pref = await readSessionPreference(targetRt, session.chatKey, session)
          return {
            ...sessionBrief(session, state, pref),
            chatKey: session.chatKey,
            provider: providerId,
            project: project.projectName,
            cwd: project.cwd,
          }
        }))
      } catch (_) {
        return []
      }
    })
    const sessions = groups.flat()
    return textResult(JSON.stringify({
      scope: 'all-projects',
      cwd: this.cwd,
      ...(args?.provider ? { provider: rp.provider } : {}),
      projects,
      count: sessions.length,
      sessions,
    }))
  }
  const targetProject = await resolveToolProject(this, args)
  if (!targetProject.ok) return toolProjectError(targetProject)
  const rt = resolveDeps(rp.provider)
  // 本项目扫描 ∪ 本指挥官编排过的登记条目（beta.37 视野隔离：其他指挥官/面板
  // 的目标不混入默认列表，跨项目指挥能力保留——仅限自己发起过的；无 commander
  // 上下文时不隔离，退化为全局视图）。send 解析池仍全局，与列表不必一一对应。
  const commanderKey = this.commander?.chatKey || ''
  const sessions = await resolveSessionPool(targetProject.cwd, rp.provider, {
    commanderKey,
    ...(targetProject.explicit ? { registeredCwd: targetProject.cwd } : {}),
  })
  const lines = await Promise.all(sessions.map(async (s) => {
    const state = rt.getRuntimeState(s.chatKey)
    const pref = await readSessionPreference(rt, s.chatKey, s)
    return sessionBrief(s, state, pref)
  }))
  const allowModelControl = isModelControlEnabled() && this.allowWrite !== false
  const modelControl = allowModelControl
    ? formatModelControlForList(await readProviderModelCatalog(rt))
    : null
  return textResult(JSON.stringify({
    provider: rp.provider,
    cwd: targetProject.cwd,
    project: targetProject.projectName,
    isCrossProject: targetProject.isCrossProject,
    count: lines.length,
    sessions: lines,
    ...(modelControl ? { modelControl } : {}),
  }))
}

async function toolSend(args) {
  const rp = resolveProviderArg(this, args)
  if (rp.error) return textResult(rp.error, true)
  let rt = resolveDeps(rp.provider)
  let provider = rp.provider
  const { session, prompt, wait = false, timeout_seconds: timeoutSeconds } = args || {}
  let runMode = args?.run_mode
  if (!session || !prompt) return textResult('参数缺失：需要 session 和 prompt', true)

  // beta.36 图片附件：随指令附带本地图片（绝对路径）。存在性在此校验（诚实
  // 报错——静默丢图会让指挥官误以为图已送达）；形状转换（claude=dataUrl /
  // codex=路径直传）在各自 programmatic 入口做，与 UI 粘贴图片同链路。
  const imagePaths = (Array.isArray(args?.image_paths) ? args.image_paths : [])
    .map(p => String(p || '').trim()).filter(Boolean)
  if (imagePaths.length) {
    if (imagePaths.length > ORCH_IMAGE_ATTACH_LIMIT) {
      return textResult(`图片最多 ${ORCH_IMAGE_ATTACH_LIMIT} 张（收到 ${imagePaths.length} 张）`, true)
    }
    let fs = null
    try { fs = require('fs') } catch (_) {}
    const missing = imagePaths.filter(p => {
      try { return !fs?.existsSync(p) } catch (_) { return true }
    })
    if (missing.length) {
      return textResult(JSON.stringify({
        error: `图片路径不存在：${missing.join('；')}`,
        hint: '请核对绝对路径（可用 Read/Glob 工具确认），路径必须在本机可访问',
      }), true)
    }
  }

  // 解析池：本项目扫描 ∪ 登记表跨项目会话（beta.30 跨项目指挥）。
  // beta.41 跨 provider 兜底：指定池未命中时查另一 provider（指挥官被旧
  // 上下文误导传错 provider 时，按新名直接命中目标会话，而不是撞上另一
  // provider 的同名旧会话、或在自动新建兜底里分裂出同名新会话）。显式
  // create:true 是明确的新建意图，保持不跨。
  const targetProject = await resolveToolProject(this, args, { allowCreateDir: true })
  if (!targetProject.ok) return toolProjectError(targetProject)
  const resolved = await matchSessionForTool(this, provider, session, {
    targetProject, allowCross: args?.create !== true,
  })
  let crossProvider = null
  if (resolved.crossProvider) {
    crossProvider = resolved.crossProvider
    provider = resolved.provider
    rt = resolveDeps(provider)
    try { rt.log('orchestrate-send-cross-provider', { ...crossProvider, hint: String(session) }) } catch (_) {}
  }
  if (runMode === undefined) runMode = defaultRunMode(provider)
  const runModeMapping = mapOrchestrationRunMode(provider, runMode)
  if (runModeMapping.error) return textResult(runModeMapping.error, true)
  const matched = resolved.matched
  // matchSessionWithFallback 已完成会话池扫描；这里复用其标题缓存，不增加 IPC/磁盘扫描。
  const orchestrationSource = orchestrationDispatchSource(this.commander, this.cwd, resolved.targetCwd || targetProject.cwd || this.cwd)

  // 1.5.0 模型与思考强度控制：必须在 matchSessionWithFallback 确定最终 provider 后执行。
  // 开关关闭时即便调用方因旧缓存（如 AGY Lazy schema 缓存窗口期）仍传了 model/effort，
  // 也静默忽略并在返回里说明，绝不报错阻断或偷渡切模型。
  const modelControlEnabled = isModelControlEnabled()
  const rawRequestedModel = args?.model !== undefined && args?.model !== null ? String(args.model).trim() : ''
  const rawRequestedEffort = args?.effort !== undefined && args?.effort !== null ? String(args.effort).trim() : ''
  const hasModelControlArgs = Boolean(rawRequestedModel || rawRequestedEffort)
  let ignoredModelControlNote = ''
  let resolvedModelSelection = { model: '', effort: '', modelTier: '' }
  let appliedModelInfo = null
  let existingSessionPref = null

  if (hasModelControlArgs && !modelControlEnabled) {
    ignoredModelControlNote = '设置中已关闭“允许编排指定模型与思考强度”，已忽略 model/effort 参数并沿用目标会话原配置'
  } else if (hasModelControlArgs && modelControlEnabled) {
    const catalog = await readProviderModelCatalog(rt)
    const modelRes = resolveOrchestrationModel(rawRequestedModel, catalog, provider)
    if (modelRes.error) {
      return textResult(JSON.stringify({
        error: modelRes.error,
        provider,
        ...(Array.isArray(modelRes.candidates) ? { candidates: modelRes.candidates } : {}),
        hint: '请先调用 orchestrate_list_sessions 查看目标 provider 的 modelControl.models，并从中选择可用模型',
      }), true)
    }
    let effectiveModelEntry = modelRes.modelEntry
    if (!effectiveModelEntry && catalog?.models?.length) {
      if (!matched.error && matched.session) {
        existingSessionPref = await readSessionPreference(rt, matched.session.chatKey, matched.session)
        const existingState = rt.getRuntimeState(matched.session.chatKey)
        const activeId = String(existingState?.model || existingSessionPref?.model || matched.session.model || catalog.defaultModel || '').trim()
        if (activeId) {
          effectiveModelEntry = catalog.models.find((m) => m.id.toLowerCase() === activeId.toLowerCase()) || null
        }
      } else if (catalog.defaultModel) {
        effectiveModelEntry = catalog.models.find((m) => m.id.toLowerCase() === catalog.defaultModel.toLowerCase()) || null
      }
    }
    const effortRes = resolveOrchestrationEffort(rawRequestedEffort, { modelEntry: effectiveModelEntry, catalog })
    if (effortRes.error) {
      return textResult(JSON.stringify({
        error: effortRes.error,
        provider,
        supportedEfforts: ORCH_EFFORT_ORDER,
      }), true)
    }
    resolvedModelSelection = {
      model: modelRes.model || '',
      effort: effortRes.effort || '',
      modelTier: modelRes.modelTier || '',
    }
    appliedModelInfo = {
      ...(resolvedModelSelection.model ? { model: resolvedModelSelection.model } : {}),
      ...(resolvedModelSelection.effort ? { effort: resolvedModelSelection.effort } : {}),
      ...(effortRes.ignored ? { effort: null } : {}),
      ...(effortRes.note ? { note: effortRes.note } : {}),
    }
  }

  const selectionPayload = modelSelectionPayload(provider, resolvedModelSelection)

  if (matched.error) {
    // create:true —— 目标不存在时按给定名称新建会话（worker 按需扩张，beta.29）。
    // 双 provider 同构：新会话 = 全新 chatKey 走程序化 query（与 UI 新建首条消息
    // 同路径）。claude：SDK query 新 transcript + 早注册绑定；codex：startThread
    // 新线程 + 首个 thread.started 事件绑定 identity 并写 registry（两侧均有
    // 既有链路自动闭环，扫描刷新按 chatKey 索引对账回填 filePath/cliSessionId）。
    // beta.31 自动兜底：beta.30 实测（gaotongfont-web 指挥会话）模型拿到 hint
    // 也不传 create，七次重试全部丢失该参数后幻觉"schema 过滤"放弃——依赖模型
    // 执行可靠度的显式开关在真实场景不成立。完全无匹配（无 candidates = 显然
    // 要新建）时服务端自动按 create 处理（返回 autoCreated 标注）；多命中
    // （candidates 非空 = 歧义）仍报错要求精确引用，不按打错的标题静默建会话。
    // beta.41：另一 provider 有近似会话（altHint）也视为歧义——目标很可能
    // 传错了 provider，自动新建会分裂出同名会话。
    const ambiguous = (Array.isArray(matched.candidates) && matched.candidates.length > 0) || Boolean(matched.altHint)
    if ((args?.create === true && !matched.crossProjectCandidates) || !ambiguous) {
      const explicitCreate = args?.create === true
      const name = String(session).trim().slice(0, 60)
      if (!name) return textResult('create 模式下 session 必须是新会话的名称', true)
      const chatKey = createChatKeyForOrchestration(rp.provider)
      rt.log(`${provider}:orchestrate-send-create`, {
        commander: this.commander,
        newChatKey: chatKey,
        title: name,
        promptChars: String(prompt).length,
        runMode,
        ...(selectionPayload.model ? { model: selectionPayload.model } : {}),
        ...(selectionPayload.effort ? { effort: selectionPayload.effort } : {}),
        ...(explicitCreate ? {} : { autoCreated: true, reason: matched.error }),
      })
      const dispatchedAt = Date.now()
      const launchErr = await launchQueryWithStartupWindow(rt, provider, {
        prompt,
        cwd: targetProject.cwd,
        sessionId: chatKey,
        ...runModePayload(provider, runMode),
        ...selectionPayload,
        ...(imagePaths.length ? { imagePaths } : {}),
        // transcript 落会话名标签：扫描提取标题即用户可读名（与 UI 建会话一致，
        // codex 侧标题提取最优先读该标签——sessionTitleUtils 双端已实现）
        sessionName: name,
        _orchestration: {
          ...orchestrationSource,
          target: { title: name, titleSource: 'user', cliSessionId: '', filePath: '' },
        },
      })
      if (launchErr) return textResult(`创建并发送失败：${launchErr}`, true)
      await persistOrchestratedCreateTitle({ provider, chatKey, title: name, cwd: targetProject.cwd })
      recordOrchestratedTarget({ provider, chatKey, title: name, titleLocked: true, cwd: targetProject.cwd, by: this.commander?.chatKey || '', byCwd: orchestrationSource.sender?.cwd || this.commander?.cwd || this.cwd, notifyDone: args?.notify !== false, lastPrompt: prompt })
      const createdEta = beginOrchestratedRun(chatKey, {
        rt, prompt, estimatedMinutes: args?.estimated_minutes, model: selectionPayload.model, startedAt: dispatchedAt,
      })
      return textResult(JSON.stringify({
        sent: true,
        created: true,
        ...(explicitCreate ? {} : { autoCreated: true, note: `${matched.error}；无近似会话，已按该名称自动新建并派发` }),
        ...(ignoredModelControlNote ? { modelControlNote: ignoredModelControlNote, ...(explicitCreate ? { note: ignoredModelControlNote } : {}) } : {}),
        ...(appliedModelInfo ? { applied: appliedModelInfo } : {}),
        ...etaPayload(createdEta),
        provider,
        cwd: targetProject.cwd,
        project: targetProject.projectName,
        ...(targetProject.createdDir ? { createdDir: true } : {}),
        target: { title: name, chatKeyTail: String(chatKey).slice(-8), cwd: targetProject.cwd },
        hint: '已按该名称新建会话并注入指令，目标会话 UI 会实时展示执行过程；稍后可用 orchestrate_status 查询，默认完成后会自动推送汇报'
          + (explicitCreate ? '' : '；若本意是发给某个已有会话，请先 orchestrate_list_sessions 核对标题'),
      }))
    }
    const candidates = (matched.candidates || []).map(sessionCandidateBrief)
    return textResult(JSON.stringify({
      error: matched.error,
      hint: matched.crossProjectCandidates
        ? '请根据 candidates 中的 project/provider/chatKeyTail 显式传 project（或 cwd）限定仓库；不会自动新建或跨仓发送'
        : 'orchestrate_send 只能发给已存在会话；若要按此名称新建会话并直接派发，请加参数 "create": true',
      ...(matched.altHint ? { crossProviderHint: matched.altHint } : {}),
      candidates,
    }), true)
  }
  const target = matched.session
  const crossNote = crossProvider
    ? `按 "${crossProvider.from}" 未命中，已跨 provider 匹配 ${provider} 目标会话（${crossProvider.reason}）`
    : ''
  if (isSelfReference(this.commander, this, target)) {
    return textResult('不能把指令发给自己所在的会话（禁止自指编排）', true)
  }

  const state = rt.getRuntimeState(target.chatKey)
  // interruptMode（beta.35 运行中插队）：'stream-input'=并入目标当前运行轮；
  // 'idle'=busy 检查与预检之间目标恰好空闲，按普通发送送达。两种都落到下方
  // 统一发送路径（launch 对 streamInput 立即返回，不影响启动窗口）。
  let interruptMode = null
  if (state?.running && !state.resultReceived) {
    const whenBusy = String(args?.when_busy || 'reject')
    // beta.34 运行中插队（claude 专属）：往目标正在跑的 turn 并入一条 user
    // 消息（复用 UI 插队通路 query.streamInput，不打断原工作，agent 在同一
    // 轮内通盘考虑原任务与新指令）。codex exec 单轮串行，注入无处安放。
    if (whenBusy === 'interrupt') {
      if (!supportsInterrupt(provider)) {
        // 按注册项声明的准确原因报错（未声明原因时只报不支持）。
        const reason = orchestrationOf(provider)?.interruptUnsupportedReason
        const interruptError = reason
          ? `${provider} 不支持运行中插队（${reason}）`
          : `${provider} 不支持运行中插队`
        return textResult(JSON.stringify({
          error: interruptError,
          hint: '请改用 when_busy:"queue" 排队（本轮结束后自动发送），或等待目标完成后由完成推送汇报',
        }), true)
      }
      // 1.5.0：运行中插队若要求切换与当前运行不同的模型或思考强度，拒绝并提示改用 queue
      // （Claude 侧 model 变更会触发 runtimeChanged → replace 中止旧查询，破坏不打断插队语义）
      if (modelControlEnabled && (resolvedModelSelection.model || resolvedModelSelection.effort)) {
        if (!existingSessionPref) {
          existingSessionPref = await readSessionPreference(rt, target.chatKey, target)
        }
        const runningModel = String(state?.model || existingSessionPref?.model || '').trim()
        const runningEffort = String(state?.effort || existingSessionPref?.effort || '').trim().toLowerCase()
        const modelDiffers = Boolean(
          resolvedModelSelection.model
          && (!runningModel || runningModel.toLowerCase() !== resolvedModelSelection.model.toLowerCase()),
        )
        const effortDiffers = Boolean(
          resolvedModelSelection.effort
          && (!runningEffort || runningEffort !== resolvedModelSelection.effort.toLowerCase()),
        )
        if (modelDiffers || effortDiffers) {
          return textResult(JSON.stringify({
            error: '运行中插队（when_busy:"interrupt"）不支持切换模型或思考强度（修改运行配置会中止当前查询）',
            hint: '请改用 when_busy:"queue" 排队（本轮结束后自动以新模型/思考强度发送下一轮），或省略 model/effort 参数插队',
          }), true)
        }
      }
      let peek = null
      try { peek = rt.peekRunRouting ? rt.peekRunRouting(target.chatKey) : null } catch (err) {
        peek = { action: 'error', error: err?.message || String(err) }
      }
      if (peek?.action !== 'stream-input' && peek?.action !== 'idle') {
        // reject：查询正在中止/已无 Query；replace：SDK 已见过 result 或权限
        // 控制流断裂——此时 streamInput 会断权限通道，并入即强制重启查询，
        // 都不是安全的"插队"，如实报错让指挥官改选 queue/等待完成。
        const reasonMap = {
          reject: '目标查询正在中止或已无活动 Query',
          replace: '目标查询已不可安全注入（权限控制流断裂 / SDK 已见过 result），并入将强制重启查询',
          error: `插队预检失败：${peek?.error || 'unknown'}`,
        }
        return textResult(JSON.stringify({
          error: `当前无法插队（routing=${peek?.action || 'unknown'}）：${reasonMap[peek?.action] || '未知状态'}`,
          hint: '可改用 when_busy:"queue" 排队，或等待本轮结束后再派发',
        }), true)
      }
      interruptMode = peek.action
    } else if (whenBusy !== 'queue') {
      // beta.33 排队：when_busy:"queue" 时指令进目标会话 FIFO（turn done 自动
      // 按序发送）；默认 reject 保持"busy 即报错"——排队是指挥官的显式选择，
      // 不静默排队（拿到 sent:true 实际排在半小时后会扰乱模型时间线认知）
      return textResult(JSON.stringify({
        error: `会话 "${target.title}" 正在运行中（runId=${state.runId}）`,
        hint: '可等待它完成（默认完成后会自动推送汇报）、换一个空闲会话，或传 when_busy:"queue" 把指令排入该会话队列（本轮结束后自动发送）'
          + (interruptProviders().length
            ? `；${interruptProviders().join('/')} 目标还可 when_busy:"interrupt" 插队（不打断地并入当前运行轮）`
            : ''),
      }), true)
    } else {
      const queue = dispatchQueues.get(target.chatKey) || []
      if (queue.length >= ORCH_DISPATCH_QUEUE_LIMIT) {
        return textResult(JSON.stringify({
          error: `会话 "${target.title}" 队列已满（${queue.length}/${ORCH_DISPATCH_QUEUE_LIMIT}）`,
          hint: '该会话积压任务过多，建议换一个空闲会话或用 create 新建 worker',
        }), true)
      }
      queue.push({
        prompt, runMode, imagePaths, by: this.commander?.chatKey || '',
        byProvider: orchestrationSource.sender?.provider || '',
        byTitle: orchestrationSource.sender?.title || '',
        byCwd: orchestrationSource.sender?.cwd || this.commander?.cwd || this.cwd,
        ...(resolvedModelSelection.model ? { model: resolvedModelSelection.model } : {}),
        ...(resolvedModelSelection.effort ? { effort: resolvedModelSelection.effort } : {}),
        ...(resolvedModelSelection.modelTier ? { modelTier: resolvedModelSelection.modelTier } : {}),
        // 预估分钟数随队保留：出队真正启动时才据此计算本轮 ETA
        ...(args?.estimated_minutes !== undefined && args?.estimated_minutes !== null
          ? { estimatedMinutes: args.estimated_minutes } : {}),
        notifyDone: args?.notify !== false,
        queuedAt: Date.now(),
      })
      dispatchQueues.set(target.chatKey, queue)
      // 刷新登记行：面板摘要显示最新（排队中的）任务；推送跟随最新指挥官
      recordOrchestratedTarget({
        provider,
        chatKey: target.chatKey,
        title: target.title,
        titleLocked: target.titleSource === 'user',
        cwd: target.cwd || targetProject.cwd,
        cliSessionId: target.cliSessionId,
        filePath: target.filePath,
        resumeAllowed: true,
        by: this.commander?.chatKey || '',
        byCwd: orchestrationSource.sender?.cwd || this.commander?.cwd || this.cwd,
        notifyDone: args?.notify !== false,
        lastPrompt: prompt,
      })
      rt.log(`${provider}:orchestrate-send-queued`, {
        commander: this.commander,
        targetChatKey: target.chatKey,
        position: queue.length,
        promptChars: String(prompt).length,
        ...(resolvedModelSelection.model ? { model: resolvedModelSelection.model } : {}),
        ...(resolvedModelSelection.effort ? { effort: resolvedModelSelection.effort } : {}),
      })
      return textResult(JSON.stringify({
        queued: true,
        position: queue.length,
        provider,
        ...(crossNote ? { crossProvider: crossNote } : {}),
        ...(ignoredModelControlNote ? { note: ignoredModelControlNote } : {}),
        ...(appliedModelInfo ? { applied: appliedModelInfo } : {}),
        target: { title: target.title, chatKeyTail: String(target.chatKey).slice(-8) },
        hint: `指令已排入队列第 ${queue.length} 位，目标会话当前轮结束后自动按序发送；orchestrate_status 可查队列长度，orchestrate_stop 会连带清空该会话队列`,
      }))
    }
  }

  // scan 发现、尚未被任何真实 chatKey 认领的会话：先认领为可 resume。
  if (target.resumeAllowed === false) {
    const claimed = await rt.claimSession(target.chatKey, target.cliSessionId, target.filePath)
    if (!claimed?.ok) {
      return textResult(`认领会话失败：${claimed?.error || 'unknown'}`, true)
    }
  }

  // 跨项目目标（登记表条目带 cwd）：query/ensure 用目标自己的项目目录，
  // transcript 落对项目、渲染端物化到正确项目（本项目会话 summary 无 cwd，
  // 回落到指挥会话目录）。
  const targetCwd = target.cwd || targetProject.cwd

  rt.log(`${provider}:orchestrate-send${interruptMode === 'stream-input' ? '-interrupt' : ''}`, {
    commander: this.commander,
    targetChatKey: target.chatKey,
    ...(targetCwd !== this.cwd ? { targetCwd } : {}),
    promptChars: String(prompt).length,
    runMode,
    ...(selectionPayload.model ? { model: selectionPayload.model } : {}),
    ...(selectionPayload.effort ? { effort: selectionPayload.effort } : {}),
    ...(interruptMode ? { interrupt: interruptMode } : {}),
  })

  // beta.31：只等启动窗口（3s；codebuddy 8s，覆盖 CLI 能力探测）——不等目标整轮（codex CLI 300s 硬超时会炸，
  // 见 launchQueryWithStartupWindow 注释）。启动失败立即上报；成功则登记
  // 后立即返回，目标 turn 异步执行（wait:true 再经 waitForChatKeys 阻塞）。
  // interrupt（beta.35）：目标有活跃 Query 时底层走 streamInput 并入当前轮
  // （handleClaudeAgentQuery 立即返回，不等整轮）；启动窗口语义不变。
  const dispatchedAt = Date.now()
  const launchErr = await launchQueryWithStartupWindow(rt, provider, {
    prompt,
    cwd: targetCwd,
    sessionId: target.chatKey,
    // 按目标注册声明映射为 runMode/permissionMode；不声明执行模式的 provider 不添加字段。
    ...runModePayload(provider, runMode),
    ...(interruptMode === 'stream-input' ? {} : selectionPayload),
    ...(imagePaths.length ? { imagePaths } : {}),
    _orchestration: {
      ...orchestrationSource,
      // 目标元数据：runProgrammaticQuery 先发 ORCHESTRATE_ENSURE_SESSION
      // 让渲染端物化 chat（未打开过的会话流式消息不会被丢弃）。
      target: {
        title: target.title || '',
        cliSessionId: target.cliSessionId || '',
        filePath: target.filePath || '',
        ...(target.titleSource === 'user' ? { titleSource: 'user' } : {}),
      },
      // 取证标注：本次派发经运行中插队（stream-input=并入当前轮；idle=预检
      // 时恰好空闲）。不影响断环判定——streamInput 不重建 Query，工具集不变。
      ...(interruptMode ? { interrupt: interruptMode } : {}),
    },
  })
  if (launchErr) return textResult(`发送失败：${launchErr}`, true)

  recordOrchestratedTarget({
    provider,
    chatKey: target.chatKey,
    title: target.title,
    titleLocked: target.titleSource === 'user',
    cwd: targetCwd,
    cliSessionId: target.cliSessionId,
    filePath: target.filePath,
    resumeAllowed: true,
    updatedAt: target.updatedAt,
    fileSizeBytes: target.fileSize,
    by: this.commander?.chatKey || '',
    byCwd: orchestrationSource.sender?.cwd || this.commander?.cwd || this.cwd,
    notifyDone: args?.notify !== false,
    lastPrompt: prompt,
  })
  // 派发成功：登记运行起点与 ETA（插队并入当前轮则沿用该轮既有计时，不重置）
  const runEta = beginOrchestratedRun(target.chatKey, {
    rt,
    prompt,
    estimatedMinutes: args?.estimated_minutes,
    model: selectionPayload.model || existingSessionPref?.model || target.model,
    merged: interruptMode === 'stream-input',
    startedAt: dispatchedAt,
  })

  // interrupt 结果标注：stream-input=已并入运行轮；idle=目标恰好空闲直接发送
  const interruptNote = interruptMode === 'stream-input'
    ? '指令已并入目标会话当前运行轮（不打断原工作，agent 会在同一轮内通盘考虑原任务与新指令）；该轮结束按 notify 设置推送汇报'
    : interruptMode === 'idle'
      ? '目标在预检时恰好已空闲，指令已直接发送（未插队）'
      : ''
  if (!wait) {
    return textResult(JSON.stringify({
      sent: true,
      ...(interruptMode === 'stream-input' ? { interrupted: true, mode: 'stream-input' } : {}),
      provider,
      ...(crossNote ? { crossProvider: crossNote } : {}),
      ...(ignoredModelControlNote ? { note: ignoredModelControlNote } : {}),
      ...(appliedModelInfo ? { applied: appliedModelInfo } : {}),
      ...etaPayload(runEta),
      target: { title: target.title, chatKeyTail: String(target.chatKey).slice(-8) },
      hint: interruptNote || '指令已注入，目标会话 UI 会实时展示执行过程；稍后可用 orchestrate_status 查询，默认完成后会自动推送汇报',
    }))
  }

  const timeoutMs = (Number(timeoutSeconds) || 0) * 1000
  const [result] = await waitForChatKeys([target.chatKey], timeoutMs, provider)
  return textResult(JSON.stringify({
    sent: true,
    ...(interruptMode === 'stream-input' ? { interrupted: true, mode: 'stream-input' } : {}),
    provider,
    ...(crossNote ? { crossProvider: crossNote } : {}),
    ...(ignoredModelControlNote ? { note: ignoredModelControlNote } : {}),
    ...(appliedModelInfo ? { applied: appliedModelInfo } : {}),
    ...etaPayload(runEta),
    target: { title: target.title, chatKeyTail: String(target.chatKey).slice(-8) },
    ...(interruptNote ? { note: ignoredModelControlNote ? `${interruptNote}；${ignoredModelControlNote}` : interruptNote } : {}),
    wait: result,
  }))
}

async function toolStatus(args) {
  const rp = resolveProviderArg(this, args)
  if (rp.error) return textResult(rp.error, true)
  let rt = resolveDeps(rp.provider)
  let provider = rp.provider
  const targetProject = await resolveToolProject(this, args)
  if (!targetProject.ok) return toolProjectError(targetProject)
  // 解析池 = 指定项目扫描 ∪ 该项目登记条目；无 project/cwd 时默认当前项目。
  const sessions = await resolveSessionPool(targetProject.cwd, rp.provider, { registeredCwd: targetProject.cwd })
  const hint = args?.session
  let list = sessions
  if (hint) {
    const resolved = await matchSessionForTool(this, rp.provider, hint, { targetProject })
    const matched = resolved.matched
    if (matched.error) {
      return toolSessionMatchError(matched)
    }
    if (resolved.crossProvider) {
      provider = resolved.provider
      rt = resolveDeps(provider)
    }
    list = [matched.session]
  }
  const lines = await Promise.all(list.map(async (s) => {
    const state = rt.getRuntimeState(s.chatKey)
    const pref = await readSessionPreference(rt, s.chatKey, s)
    const queue = dispatchQueues.get(s.chatKey)
    return {
      ...sessionBrief(s, state, pref),
      ...(queue && queue.length ? { queuedDispatches: queue.length } : {}),
      state: state
        ? {
            runId: state.runId,
            resultReceived: Boolean(state.resultReceived),
            model: state.model || pref?.model || '',
            ...(state.effort || pref?.effort ? { effort: state.effort || pref?.effort || '' } : {}),
          }
        : null,
    }
  }))
  return textResult(JSON.stringify({ provider, cwd: targetProject.cwd, project: targetProject.projectName, sessions: lines }))
}

async function toolStop(args) {
  const rp = resolveProviderArg(this, args)
  if (rp.error) return textResult(rp.error, true)
  let rt = resolveDeps(rp.provider)
  let provider = rp.provider
  const { session } = args || {}
  if (!session) return textResult('参数缺失：需要 session', true)
  const targetProject = await resolveToolProject(this, args)
  if (!targetProject.ok) return toolProjectError(targetProject)
  // 已登记且仍在运行的 chatKey/尾号直接停止，避免 ACP session/list 扫描窗口吞掉用户点击时的 abort。
  // 未命中或已空闲时保留原扫描与跨 provider 回退，不改变标题寻址和歧义语义。
  const hint = normalizeHint(session)
  const directCandidates = [...orchestratedTargets.values()].filter(entry => (
    entry.provider === rp.provider && chatKeyTailMatches(hint, entry.chatKey)
    && (!targetProject.explicit || normalizeProjectCwdKey(entry.cwd) === normalizeProjectCwdKey(targetProject.cwd))
  ))
  const direct = directCandidates.find(entry => normalizeProjectCwdKey(entry.cwd) === normalizeProjectCwdKey(targetProject.cwd))
    || (directCandidates.length === 1 ? directCandidates[0] : null)
  let resolved = null
  let matched
  if (directCandidates.length > 1 && !direct) {
    return toolSessionMatchError({
      error: `会话 "${session}" 命中多个跨项目运行目标，请显式传 project 或完整 chatKey`,
      candidates: directCandidates.map(entry => decorateSessionProject(orchestratedTargetToSummary(entry), entry.provider, entry)),
    })
  }
  if (direct && rt.getRuntimeState(direct.chatKey)?.running) {
    matched = { session: orchestratedTargetToSummary(direct) }
  } else {
    resolved = await matchSessionForTool(this, rp.provider, session, { targetProject })
    matched = resolved.matched
  }
  if (matched.error) {
    return toolSessionMatchError(matched)
  }
  if (resolved?.crossProvider) {
    provider = resolved.provider
    rt = resolveDeps(provider)
    try { rt.log('orchestrate-stop-cross-provider', { ...resolved.crossProvider, hint: String(session) }) } catch (_) {}
  }
  if (isSelfReference(this.commander, this, matched.session)) {
    return textResult('不能停止自己所在的会话', true)
  }
  if (typeof rt.abortSession !== 'function') {
    return textResult(`当前 provider（${provider}）不支持编排中止`, true)
  }
  const state = rt.getRuntimeState(matched.session.chatKey)
  // beta.33：叫停语义含"别再干新活"——连带清空该会话未发送的排队指令
  const queue = dispatchQueues.get(matched.session.chatKey)
  const clearedQueue = queue ? queue.length : 0
  if (queue) dispatchQueues.delete(matched.session.chatKey)
  if (!state?.running) {
    return textResult(JSON.stringify({ stopped: false, reason: 'not-running', ...(clearedQueue ? { clearedQueue } : {}) }))
  }
  const abortAccepted = rt.abortSession(matched.session.chatKey)
  if (abortAccepted === false) {
    return textResult(JSON.stringify({ stopped: false, reason: 'abort-rejected', ...(clearedQueue ? { clearedQueue } : {}) }))
  }
  // 编排叫停：本轮按 stopped 收尾（记上轮耗时，但不进同模型完工校准样本）
  finishOrchestratedRun(matched.session.chatKey, 'stopped')
  scheduleBroadcastOrchestratorActivity({ reason: 'session-stopped' })
  return textResult(JSON.stringify({
    stopped: true,
    target: { title: matched.session.title, chatKeyTail: String(matched.session.chatKey).slice(-8) },
    ...(clearedQueue ? { clearedQueue } : {}),
  }))
}

/**
 * 重命名会话（beta.42，MCP 工具）：指挥官 agent 直接改会话标题。
 * 与侧栏改名同链路——SQLite sessions 表写 title_source='user'（扫描合并时
 * 用户标题优先于文件摘要标题，侧栏/会话控制台/编排列表重启后仍显示新名），
 * 登记表同步刷新（recent 列表、控制台快照、跨项目匹配池立即生效）。
 * 目标解析与 send/status/stop 一致：跨 provider 兜底唯一命中自动跟随。
 * SQLite 写失败不阻塞登记表更新（degraded 标注，下次重命名可重试）。
 */
async function toolRenameSession(args) {
  const rp = resolveProviderArg(this, args)
  if (rp.error) return textResult(rp.error, true)
  const trimmed = String(args?.title || '').trim().slice(0, 120)
  if (!trimmed) return textResult('参数缺失：title（新标题，非空，≤120 字符）', true)
  const hint = String(args?.session || '').trim()
  if (!hint) return textResult('参数缺失：session（目标会话标题或 chatKey 尾号）', true)
  const targetProject = await resolveToolProject(this, args)
  if (!targetProject.ok) return toolProjectError(targetProject)
  const resolved = await matchSessionForTool(this, rp.provider, hint, { targetProject })
  const matched = resolved.matched
  if (matched.error) {
    return toolSessionMatchError(matched)
  }
  const provider = resolved.crossProvider ? resolved.provider : rp.provider
  const target = matched.session
  const previousTitle = target.title || ''
  // SQLite 持久化（与侧栏 AGENT_SET_SESSION_TITLE / 面板重命名同一写点）
  let dbError = ''
  try {
    const { getDb, persistDb } = require('../db')
    const { setSessionTitle } = require('../sessionRepository')
    const db = await getDb({ userDataDir: resolveDbUserDataDir() })
    const result = setSessionTitle(db, target.chatKey, trimmed, {
      agent: provider,
      cwd: target.cwd || this.cwd,
      cliSessionId: target.cliSessionId || '',
      filePath: target.filePath || '',
    })
    let finalResult = result
    if (!finalResult?.ok && (target.cliSessionId || target.filePath)) {
      const { findByProviderScan } = require('../sessionRepository')
      const owner = findByProviderScan(db, provider, {
        cliSessionId: target.cliSessionId || '',
        filePath: target.filePath || '',
      })
      if (owner?.chatKey && owner.chatKey !== target.chatKey) {
        finalResult = setSessionTitle(db, owner.chatKey, trimmed, {
          agent: provider,
          cwd: target.cwd || targetProject.cwd,
          cliSessionId: target.cliSessionId || '',
          filePath: target.filePath || '',
        })
      }
    }
    if (finalResult?.ok) await persistDb()
    else dbError = finalResult?.error || 'setSessionTitle failed'
  } catch (e) {
    dbError = e?.message || String(e)
  }
  refreshOrchestratedTargetTitle(target.chatKey, trimmed)
  broadcastSessionRenamed({
    provider,
    chatKey: target.chatKey,
    cliSessionId: target.cliSessionId || '',
    filePath: target.filePath || '',
    title: trimmed,
  })
  return textResult(JSON.stringify({
    renamed: true,
    ...(dbError ? { degraded: true, dbError } : {}),
    provider,
    target: { title: trimmed, chatKeyTail: String(target.chatKey).slice(-8) },
    ...(previousTitle && previousTitle !== trimmed ? { previousTitle } : {}),
    ...(resolved.crossProvider ? { crossProvider: resolved.crossProvider } : {}),
    note: '改名已生效（用户级标题，与侧栏手动改名等价）：侧栏、会话控制台与编排列表统一显示新名；后续编排用新名或尾号引用均可',
  }))
}

/**
 * orchestrate_delete_session（beta.44）：指挥官直接删除会话。
 * 与控制台面板"删除"（OrchestratorPanel.deleteRow）完全同链路：
 * 1) provider 侧 DELETE_SESSION_FILE 语义——dep.deleteSessionArtifacts
 *    （transcript 文件 + 会话库记录 + 运行回收，由各 agent 注入）
 * 2) 注销编排登记表 + 广播各窗口清理内存 chats（ORCHESTRATOR_SESSION_DELETED）
 * 安全门（比面板更严，agent 侧无 UI 两步确认）：
 * - confirm !== true 直接拒绝（删除不可恢复）
 * - 运行中拒绝（防孤儿进程；与 unregisterOrchestratorPanelSession 同兜底）
 * 目标解析与 send/status/stop/rename 一致：跨 provider 兜底唯一命中自动跟随。
 */
async function toolDeleteSession(args) {
  const rp = resolveProviderArg(this, args)
  if (rp.error) return textResult(rp.error, true)
  if (args?.confirm !== true) {
    return textResult('未确认：删除不可恢复（transcript 文件 + 会话库记录 + 界面会话行一并清除）。请显式传 confirm: true 后重试', true)
  }
  const hint = String(args?.session || '').trim()
  if (!hint) return textResult('参数缺失：session（目标会话标题或 chatKey 尾号）', true)
  const targetProject = await resolveToolProject(this, args)
  if (!targetProject.ok) return toolProjectError(targetProject)
  const resolved = await matchSessionForTool(this, rp.provider, hint, { targetProject })
  const matched = resolved.matched
  if (matched.error) {
    return toolSessionMatchError(matched)
  }
  const provider = resolved.crossProvider ? resolved.provider : rp.provider
  const target = matched.session
  const chatKey = target.chatKey
  // 运行中拒绝（与控制台面板删除同兜底；防孤儿进程）
  let rt = null
  try { rt = resolveDeps(provider) } catch (_) {}
  let state = null
  try { state = rt?.getRuntimeState?.(chatKey) } catch (_) {}
  if (state?.running && !state.resultReceived) {
    return textResult(`会话运行中（runId ${state.runId || ''}）：请先 orchestrate_stop 停止后再删除`, true)
  }
  // 1) transcript 文件 + 会话库记录 + 运行回收（与面板 DELETE_SESSION_FILE 同链路）
  const filePath = target.filePath || ''
  let fileDeleted = false
  let fileError = ''
  if (filePath && typeof rt?.deleteSessionArtifacts === 'function') {
    try { fileDeleted = await rt.deleteSessionArtifacts(filePath) }
    catch (e) { fileError = e?.message || String(e) }
  }
  // 2) 注销编排登记表 + 广播各窗口清内存 chats（不在登记表的扫描会话同样允许删）
  const wasRegistered = orchestratedTargets.has(chatKey)
  orchestratedTargets.delete(chatKey)
  broadcastSessionDeleted({ provider, chatKey, filePath })
  scheduleBroadcastOrchestratorActivity({ reason: 'session-deleted' })
  return textResult(JSON.stringify({
    deleted: true,
    ...(fileError ? { degraded: true, fileError } : {}),
    provider,
    target: { title: target.title || '', chatKeyTail: String(chatKey).slice(-8) },
    transcriptFileDeleted: fileDeleted,
    ...(wasRegistered ? { registryRemoved: true } : {}),
    ...(resolved.crossProvider ? { crossProvider: resolved.crossProvider } : {}),
    note: '删除已执行（与控制台面板删除同链路，不可恢复）：transcript 文件、会话库记录、编排登记表与各窗口会话行已清理',
  }))
}

// 删除广播：与 ORCHESTRATOR_PANEL_DELETE 处理器（electron/index.js）同通道同载荷，
// 各窗口渲染端 onOrchestratorSessionDeleted 清内存 chats。无 electron（纯 node
// 测试）时静默跳过。
function broadcastSessionDeleted({ provider, chatKey, filePath }) {
  try {
    const { webContents } = require('electron')
    const { CORE_CHANNELS } = require('../../shared/ipcChannels')
    for (const wc of webContents.getAllWebContents()) {
      wc.send(CORE_CHANNELS.ORCHESTRATOR_SESSION_DELETED, { provider, chatKey, filePath })
    }
  } catch (_) { /* 无 electron 环境：广播跳过 */ }
}

function broadcastSessionRenamed({ provider, chatKey, cliSessionId = '', filePath = '', title }) {
  const normalizedProvider = String(provider || '')
  const key = String(chatKey || '')
  const trimmed = String(title || '').trim().slice(0, 120)
  if (!key || !trimmed) return
  if (normalizedProvider) {
    try {
      const rt = resolveDeps(normalizedProvider)
      rt?.onSessionRenamed?.({
        chatKey: key,
        cliSessionId: String(cliSessionId || ''),
        filePath: String(filePath || ''),
        title: trimmed,
        titleSource: 'user',
      })
    } catch (_) { /* provider runtime 未初始化或未声明回调时静默跳过 */ }
  }
  try {
    const { webContents } = require('electron')
    const { CORE_CHANNELS } = require('../../shared/ipcChannels')
    for (const wc of webContents.getAllWebContents()) {
      wc.send(CORE_CHANNELS.ORCHESTRATOR_SESSION_RENAMED, {
        provider: normalizedProvider,
        chatKey: key,
        cliSessionId: String(cliSessionId || ''),
        filePath: String(filePath || ''),
        title: trimmed,
        titleSource: 'user',
      })
    }
  } catch (_) { /* 无 electron 环境：广播跳过 */ }
}

// —— 工具目录（单一事实源）——

const TOOL_WRITERS = new Set(['orchestrate_send', 'orchestrate_stop', 'orchestrate_rename_session', 'orchestrate_delete_session'])

// 工具目录文案里出现的 provider 清单与能力差异，全部从 provider 表派生（内建三家的
// 文案与逐家手写时逐字一致；新增 provider 自动进入清单）。
function providerCatalogText() {
  const ids = PROVIDERS.join('/')
  const legend = PROVIDERS.map((id) => `${id}=${orchestrationOf(id)?.label || id}`).join('，')
  const imageIds = PROVIDERS.filter((id) => orchestrationOf(id)?.images !== false).join('/')
  const runModeIds = runModeProviders().join('/')
  const interruptIds = interruptProviders().join('/')
  const runModeNotes = runModeValues()
    .map((value) => [value, runModeProviders().map((id) => orchestrationOf(id).runMode.descriptions?.[value]).find(Boolean)])
    .filter(([, note]) => note)
    .map(([value, note]) => `${value} ${note}`)
    .join('；')
  return { ids, legend, imageIds, runModeIds, interruptIds, runModeNotes }
}

function buildToolSpecs({ modelControlEnabled = isModelControlEnabled() } = {}) {
  const zz = z()
  const catalog = providerCatalogText()
  const sessionParam = zz.string().describe('目标会话：标题（完整或唯一前缀/简称）或 chatKey 尾号（≥6 位）')
  const timeoutParam = zz.number().int().positive().optional().describe('超时秒数，默认 1800，上限 3600')
  const providerParam = zz.enum(PROVIDERS.length ? PROVIDERS.slice() : ['none']).optional()
    .describe(`目标会话的 provider，默认与指挥会话相同（${catalog.legend}）。拿不准时可不传：send/status/stop 在指定 provider 下找不到会话时会自动到其余 provider 里唯一匹配（返回 crossProvider 标注；多个 provider 均命中时列候选要求显式指定）`)
  const projectParam = zz.string().optional().describe('目标项目：已知项目名（精确/唯一前缀/包含匹配）或绝对路径；不传默认当前项目。跨项目多候选会报错消歧，绝不盲选其他仓库')
  const cwdParam = zz.string().optional().describe('目标项目绝对路径（优先于 project）。支持首次接入本机已有目录；拒绝根目录、Home 根、系统/凭据目录与 UNC 路径')
  const createDirParam = zz.boolean().optional().describe('默认 false；目标 cwd 不存在且传 true 时自动递归创建空目录。需与 create: true 搭配完成新会话首次纳管')
  const runModeChoices = runModeValues()
  const runModeParam = zz.enum(runModeChoices.length ? runModeChoices : ['none']).optional()
    .describe(`仅 ${catalog.runModeIds} provider，默认 ${defaultRunMode()}；未传时取目标 provider 默认；跨 provider 的 auto/edit_automatically、ask_before_edits、plan（兼容旧别名 accept-edits）按目标注册声明映射`)
  const modelParam = zz.string().optional()
    .describe('可选：为目标会话指定模型（新建或切换，并保存为该会话偏好）。须从 orchestrate_list_sessions 返回的 modelControl.models 中选择（支持唯一短名，不支持的会报错并返回候选）。不传则沿用目标会话当前模型')
  const effortParam = zz.string().optional()
    .describe('可选：思考强度（minimal/low/medium/high/xhigh/max/ultra，不区分大小写）。目标模型不支持该档时自动夹紧到最接近档位；目标渠道不支持时忽略并照常派发，返回中注明实际生效值')
  const interruptClause = (tail) => (catalog.interruptIds
    ? `；interrupt：仅 ${catalog.interruptIds}${tail}`
    : '。')
  const runModeClause = catalog.runModeNotes
    ? `run_mode（仅 ${catalog.runModeIds}：${catalog.runModeNotes}）、`
    : ''
  const modelControlClause = modelControlEnabled
    ? 'model / effort（可选：从 list_sessions 的 modelControl.models 指定模型与思考强度并保存为目标会话偏好）、'
    : ''

  return [
    {
      name: 'orchestrate_list_sessions',
      description: '列出指定项目指定 provider 的会话（标题、chatKey 尾号、运行状态、是否可恢复），并附本指挥官最近编排过的跨项目会话。' +
        'project 可按已知项目名或目录查询；all_projects:true 返回本机已知项目清单并合并各项目会话（每项目每 provider 最近 20 条，带 provider/project/cwd）。' +
        '其他指挥官/面板编排过的目标不在默认列表（避免无关会话混入），可用 recent:true 查看（跨项目、跨 provider，带 project 标注）。编排前先调用它确认目标会话名称。',
      inputSchema: {
        provider: providerParam,
        project: projectParam,
        all_projects: zz.boolean().optional().describe('true：列出全部已知项目及跨项目会话摘要；不传 provider 时合并四家，单项目单 provider 上限 20 条'),
        recent: zz.boolean().optional().describe('true：列出最近编排过的会话（跨项目、跨 provider）'),
      },
      handler: toolListSessions,
      write: false,
    },
    {
      name: 'orchestrate_status',
      description: '查询指定会话（或全部会话）的运行状态。session 参数是标题或 chatKey 尾号。',
      inputSchema: { session: sessionParam.optional(), provider: providerParam, project: projectParam, cwd: cwdParam },
      handler: toolStatus,
      write: false,
    },
    {
      name: 'orchestrate_send',
      description: '向另一个会话注入一条用户消息（底层调用，无需切换界面；目标会话 UI 会实时展示执行过程）。' +
        '目标可为跨项目会话（list_sessions 里带 project/cwd 标注的会话可直接发送，transcript 落在目标项目）。' +
        'project/cwd 可显式指定任意本机项目；cwd + create_dir:true + create:true 会自动创建全新空目录、新建会话并首次纳管（后台物化不抢当前输入焦点）。' +
        `参数：session（标题或 chatKey 尾号）、prompt（完整指令文本）、${runModeClause}${modelControlClause}` +
        `create（目标不存在且无近似会话时自动以 session 为名新建会话并直接派发，${catalog.ids} 均支持，适合为新任务开新 worker；多命中歧义时报错并列出候选，需精确引用）` +
        'wait（默认 false 立即返回；true 则阻塞到目标会话本轮完成）、timeout_seconds（wait 模式超时，默认 1800）、' +
        'notify（默认 true：目标完成后自动推送汇报到本会话，多个子会话完成会合并成一条，无需轮询）、' +
        'image_paths（随指令附带的本地图片绝对路径数组，≤4 张，各 provider 均支持——设计稿/截图直接给目标会话看）、' +
        `when_busy（默认 reject：目标运行中报错；queue：把指令排入目标会话队列，本轮结束后自动按序发送，各 provider 均支持` +
        interruptClause('——立即并入目标当前运行轮，不打断原工作，agent 在同一轮内通盘考虑原任务与新指令）。') +
        '用户在侧栏改过的会话名即此处可用的标题（各 provider 均实时生效）；指定 provider 未命中时自动到其余 provider 里唯一匹配（返回 crossProvider 标注），不会误建同名新会话。' +
        '同会话运行中默认不可重复发送（返回 busy）。',
      inputSchema: {
        session: zz.string().describe('目标会话：标题（完整或唯一前缀/简称）或 chatKey 尾号（≥6 位）；create:true 时为新会话名称'),
        prompt: zz.string().min(1).describe('要注入的完整指令文本'),
        run_mode: runModeParam,
        ...(modelControlEnabled ? { model: modelParam, effort: effortParam } : {}),
        create: zz.boolean().optional().describe('默认 false；目标不存在且无近似会话时会自动新建并派发（返回 autoCreated），多命中歧义时仍报错需精确引用；显式传 true 强制按新建处理'),
        project: projectParam,
        cwd: cwdParam,
        create_dir: createDirParam,
        wait: zz.boolean().optional().describe('默认 false；true 时阻塞等待目标会话本轮完成'),
        timeout_seconds: timeoutParam,
        // 轻量可选参数：只影响界面进度参考，不改变派发语义；未传时按任务规模给默认预期
        estimated_minutes: zz.number().min(1).max(60).optional().describe('可选：预估完成分钟数（1-60），仅作界面进度参考'),
        notify: zz.boolean().optional().describe('默认 true：目标完成后推送汇报到本会话（多目标完成自动合并成一条推送），false 关闭'),
        image_paths: zz.array(zz.string()).optional().describe(`随指令附带的本地图片绝对路径（≤4 张，须存在；${catalog.imageIds} 均支持，排队任务图片随队保留）`),
        when_busy: zz.enum(['reject', 'queue', 'interrupt']).optional().describe(`默认 reject：目标运行中报错（提示换会话/排队）；queue：排入目标会话 FIFO 队列（上限 5 条），当前轮结束后自动按序发送，返回 queued/position；interrupt（仅 ${catalog.interruptIds}）：指令立即并入目标当前运行轮（不打断原工作，返回 interrupted/mode），若不可安全并入则报错回落提示 queue/换会话`),
        provider: providerParam,
      },
      handler: toolSend,
      write: true,
    },
    {
      name: 'orchestrate_stop',
      description: '中止一个正在运行的会话（等价于在 UI 点停止按钮）。参数：session（标题或 chatKey 尾号）。',
      inputSchema: { session: sessionParam, provider: providerParam, project: projectParam, cwd: cwdParam },
      handler: toolStop,
      write: true,
    },
    {
      name: 'orchestrate_rename_session',
      description: '重命名目标会话（beta.42）：把 session 改成新标题 title。与用户在侧栏手动改名完全等价（用户级标题）——' +
        '侧栏、会话控制台、编排列表（含 recent:true）统一显示新名，后续编排用新名或尾号引用均可。' +
        `适用于统一 worker 命名（如 Worker2-实现线）或修正自动摘要标题。目标可为 ${catalog.ids} 任一 provider 的会话；` +
        '指定 provider 未命中时自动到其余 provider 里唯一匹配（返回 crossProvider 标注）。',
      inputSchema: {
        session: zz.string().describe('目标会话：标题（完整或唯一前缀/简称）或 chatKey 尾号（≥6 位）'),
        title: zz.string().min(1).describe('新标题（非空，≤120 字符，首尾空格自动去除）'),
        provider: providerParam,
        project: projectParam,
        cwd: cwdParam,
      },
      handler: toolRenameSession,
      write: true,
    },
    {
      name: 'orchestrate_delete_session',
      description: '删除目标会话（beta.44，不可恢复）：transcript 文件、会话库记录、编排登记表与各窗口会话行一并清除，' +
        '与控制台面板"删除"完全同链路。安全门：必须显式传 confirm: true（等价面板两步确认）；运行中的会话拒绝删除' +
        `（先 orchestrate_stop）。目标可为 ${catalog.ids} 任一 provider；指定 provider 未命中时自动到其余 ` +
        'provider 里唯一匹配（返回 crossProvider 标注）。适用于清理误建/临时的 worker 会话；常规收尾建议保留会话记录以备审计。',
      inputSchema: {
        session: zz.string().describe('目标会话：标题（完整或唯一前缀/简称）或 chatKey 尾号（≥6 位）'),
        confirm: zz.boolean().describe('必须显式传 true 确认删除（不可恢复；等价面板两步确认）'),
        provider: providerParam,
        project: projectParam,
        cwd: cwdParam,
      },
      handler: toolDeleteSession,
      write: true,
    },
  ]
}
// —— 触发面 1：SDK 型进程内 MCP（createSdkMcpServer；由注册项声明 inProcessMcp 的 provider 承载）——

let _sdkLoader = null
function setSdkLoader(loader) { _sdkLoader = loader }
async function loadAgentSdkSafe() {
  // loader 为返回 SDK 模块（Promise）的函数，由承载进程内 MCP 的 agent 在 setup 时注入。
  if (typeof _sdkLoader !== 'function') throw new Error('orchestrator SDK loader not configured')
  const mod = await _sdkLoader()
  if (!mod?.createSdkMcpServer) throw new Error('SDK module has no createSdkMcpServer export')
  return mod
}

/** 承载进程内 MCP 的 provider（注册项 orchestration.inProcessMcp）；未声明时为缺省 provider。 */
function inProcessMcpProvider() {
  return PROVIDERS.find((id) => orchestrationOf(id)?.inProcessMcp === true) || defaultProvider()
}

function buildOrchestratorInstructions({ provider = defaultProvider(), allowWrite = true, modelControlEnabled } = {}) {
  const displayNameOf = (id) => orchestrationOf(id)?.displayName || id
  const selfLabel = displayNameOf(provider || defaultProvider())
  const providerNames = PROVIDERS.length ? PROVIDERS.map(displayNameOf).join(' / ') : (selfLabel || '已注册 Provider')
  if (!allowWrite) {
    return `MindCraft 会话编排（只读断环模式）：当前 ${selfLabel} 轮次由上级指挥会话编排驱动，` +
      '为防止递归编排仅开放 orchestrate_list_sessions 与 orchestrate_status 只读状态查询，写操作工具已禁用。' +
      '请直接完成被派发的本会话任务，不要尝试递归派发其他 MindCraft 会话。'
  }
  const mcEnabled = typeof modelControlEnabled === 'boolean' ? modelControlEnabled : isModelControlEnabled()
  const modelControlLines = mcEnabled
    ? '\n- 模型与思考强度按需选用：先从 orchestrate_list_sessions 的 modelControl 查看目标 Provider 当前渠道可用模型，勿臆造清单外模型名。' +
      '\n- 降本提速：打包、格式化、门禁提交、简单查证等常规子任务，优先指定轻量/便宜模型配合 low/medium 思考强度。' +
      '\n- 纠偏升级：当某子会话反复给出不理想结论或复杂排查受阻时，可在下次 orchestrate_send 指定更强模型或调高 effort（如 high/max）重试；切换后自动成为该会话偏好，后续无需重复传。'
    : ''
  return `MindCraft 宿主会话编排工具（${ORCHESTRATOR_MCP_SERVER_NAME}）：在 MindCraft-Agent 桌面宿主中驱动同项目或跨项目的其他会话（支持 ${providerNames}）并行执行任务，目标会话在宿主侧栏与面板实时展示执行过程。\n` +
    '- 语义区分（重要）：当用户提到“开新会话 / 多开几个会话 / 开子会话并行处理 / 派发给其他会话 / 查看或停止其他会话”时，指的是通过本 MCP 编排 MindCraft 宿主会话（先 orchestrate_list_sessions 查看已有会话，再用 orchestrate_send 派发或传 create:true 按指定名称新建会话），而不是调用 CLI 内置的进程内子智能体（如 invoke_subagent / spawn_agent / Task），除非用户明确要求使用内置 subagent。\n' +
    '- 推荐工作流：orchestrate_send 默认 wait:false 异步立即返回、notify:true 在子会话完成后自动攒批合并汇报回推到本指挥会话（无需轮询）；create:true 新建会话的 session 名称会作为用户级标题锁定；随时可用 orchestrate_status 查状态、orchestrate_stop 中止、orchestrate_rename_session 改名、orchestrate_delete_session（需 confirm:true）清理临时会话。' +
    '\n- 全项目编排：orchestrate_list_sessions 传 all_projects:true 查看四家在各已知项目的会话，传 project 查询单个项目；send/status/stop/rename/delete 均可传 project 或 cwd。未传时严格优先当前项目，跨项目同名多候选必须按返回清单消歧，禁止盲猜其他仓库。' +
    '\n- 新建空项目：向全新目录派活时传 cwd（绝对路径）+ create_dir:true + create:true，系统会先安全校验并递归建目录，再在目标项目中创建任意 Provider 会话并后台纳管；已有本机目录只需 cwd + create:true，无需预先在 MindCraft 打开。' +
    modelControlLines
}

/**
 * 每次 query() 调用前构造新实例；闭包绑定 cwd 与指挥会话身份。
 * @param {object} opts
 * @param {string} opts.cwd                 指挥会话的项目目录
 * @param {{provider:string, chatKey:string}} [opts.commander]  发起会话身份
 * @param {boolean} opts.orchestrationDriven 本 turn 本身由编排驱动 → 只给只读工具（断环）
 */
async function buildOrchestratorMcpServer({ cwd, commander, orchestrationDriven = false }) {
  const { createSdkMcpServer } = await loadAgentSdkSafe()
  const self = inProcessMcpProvider()
  const allowWrite = !orchestrationDriven
  const mcEnabled = allowWrite && isModelControlEnabled()
  const ctx = { cwd, provider: self, commander: commander || { provider: self, chatKey: '' }, allowWrite }
  const specs = buildToolSpecs({ modelControlEnabled: mcEnabled }).filter(t => allowWrite || !t.write)
  return createSdkMcpServer({
    name: ORCHESTRATOR_MCP_SERVER_NAME,
    version: ORCHESTRATOR_MCP_VERSION,
    alwaysLoad: true,
    instructions: buildOrchestratorInstructions({ provider: self, allowWrite, modelControlEnabled: mcEnabled }),
    tools: specs.map(s => ({
      name: s.name,
      description: s.description,
      inputSchema: s.inputSchema,
      handler: s.handler.bind(ctx),
    })),
  })
}

// —— 触发面 2：CodeX stdio MCP 经 HTTP bridge ——
// mcpStdioServer.js 启动时 POST __list_tools 获取目录（JSON Schema 形式，按
// allowWrite 过滤），call_tool 时 POST { tool, args, ctx }。ctx 由主进程在注入
// env（ORCH_CTX）时写死，包含 provider/cwd/commander/allowWrite。

/** zod shape -> JSON Schema（stdio tools/list 用）。失败的字段降级为 string。 */
function toolSpecToJsonSchema(spec, { cacheKeySuffix = '' } = {}) {
  if (!_jsonSchemaCache) _jsonSchemaCache = new Map()
  const cacheKey = cacheKeySuffix ? `${spec.name}:${cacheKeySuffix}` : spec.name
  if (_jsonSchemaCache.has(cacheKey)) return _jsonSchemaCache.get(cacheKey)
  const zz = z()
  const properties = {}
  const required = []
  for (const [key, shape] of Object.entries(spec.inputSchema || {})) {
    try {
      properties[key] = zz.toJSONSchema(shape, { unrepresentable: 'any' })
    } catch (_) {
      properties[key] = { type: 'string' }
    }
    const desc = shape?.description
    if (desc && typeof desc === 'string' && !properties[key].description) properties[key].description = desc
    // zod v4：optional 字段的 _zod.def.type === 'optional'，非 optional 即必填。
    const isOptional = shape?._zod?.def?.type === 'optional'
    if (!isOptional) required.push(key)
  }
  const schema = { type: 'object', properties, ...(required.length ? { required } : {}) }
  _jsonSchemaCache.set(cacheKey, schema)
  return schema
}

/** HTTP bridge __list_tools：JSON Schema 工具目录（按 allowWrite 与模型控制开关过滤）。 */
function describeOrchestratorTools(allowWrite = true, { modelControlEnabled } = {}) {
  const mcEnabled = Boolean(allowWrite)
    && (typeof modelControlEnabled === 'boolean' ? modelControlEnabled : isModelControlEnabled())
  const cacheKeySuffix = mcEnabled ? 'mc1' : 'mc0'
  return buildToolSpecs({ modelControlEnabled: mcEnabled })
    .filter(t => allowWrite || !t.write)
    .map(t => ({
      name: t.name,
      description: t.description,
      inputSchema: toolSpecToJsonSchema(t, { cacheKeySuffix }),
    }))
}

/** HTTP bridge call_tool 分发。ctx = { provider, cwd, commander, allowWrite }。 */
async function dispatchOrchestratorTool(tool, args, ctx) {
  const spec = buildToolSpecs().find(t => t.name === tool)
  if (!spec) return textResult(`未知编排工具 "${tool}"`, true)
  if (spec.write && ctx && ctx.allowWrite === false) {
    return textResult(`工具 "${tool}" 在当前上下文被禁用（编排驱动的 turn 不允许再次编排）`, true)
  }
  const bound = spec.handler.bind({
    cwd: ctx?.cwd || '',
    provider: ctx?.provider || defaultProvider(),
    commander: ctx?.commander || null,
    allowWrite: ctx?.allowWrite !== false,
  })
  return bound(args || {})
}

// —— 指挥控制台面板（渲染端 UI 触发面）——
// 面板不经过模型，直接以"人"的身份复用 orchestrate_send/stop 全链路
// （busy 互斥、scan 认领、预激活、_orchestrated 气泡全部生效）。

/** cwd 归一化（去尾斜杠 + 小写，Windows 盘符/分隔符容错）——byCwd 过滤比较基准。 */
function normalizeCwdKey(cwd) {
  return String(cwd || '').replace(/[\\/]+$/, '').toLowerCase()
}

/**
 * 指挥控制台面板快照（beta.30 起数据源改为编排活动登记表）。
 * 面板展示"最近编排的会话"（跨项目、跨 provider），不再列当前项目全部会话：
 * 用户需求——控制台只显示本次/最近激活的目标，支持跨项目会话调用。
 * beta.37 视野隔离：cwd 提供时仅展示**从该项目发起**的编排（byCwd 匹配，
 * 含指挥到其他项目的目标行）——登记表全局共享，不过滤会把其他项目指挥的
 * 会话混进本项目的控制台。cwd 为空（旧调用方/测试）退化为全局视图。
 * 运行状态经 provider runtime 全局查询，与目标项目是否在 UI 打开无关；
 * 项目未打开时 transcript 照常落盘（预激活物化按 cwd 找项目，未打开则跳过），
 * 点击跳转时渲染端按 cwd 切换/打开项目。
 * 登记表是主进程内存态（send 成功即登记，LRU 30），应用重启后为空——
 * "本次激活"语义，不引入持久化（红线：编排不新增持久化）。
 * @param {string} [cwd] 面板所在项目目录（发起方），提供时按 byCwd 过滤。
 * @returns {Promise<Array<{provider,title,chatKey,chatKeyTail,running,resumeAllowed,updatedAt,fileSizeBytes,cwd,projectName,lastPrompt,filePath,model,effort,runStartedAt,eta,lastDurationMs}>>}
 */
async function getOrchestratorPanelSnapshot(cwd) {
  const scopeKey = normalizeCwdKey(cwd)
  const rows = []
  for (const entry of orchestratedTargets.values()) {
    if (scopeKey && normalizeCwdKey(entry.byCwd) !== scopeKey) continue
    let rt
    try { rt = resolveDeps(entry.provider) } catch (_) { continue }
    let running = false
    let state = null
    try {
      state = rt.getRuntimeState(entry.chatKey)
      running = Boolean(state?.running && !state.resultReceived)
    } catch (_) { /* runtime 查询异常按空闲展示，行不丢 */ }
    // done 回调未到的回合：快照兜底结算上轮耗时（宽限期内留给回调按真实结局收尾）
    settleOrchestratedRunFromSnapshot(entry, running)
    const pref = await readSessionPreference(rt, entry.chatKey, entry)
    const model = String(state?.model || pref?.model || '').trim()
    const effort = String(
      state?.effort || state?.reasoningEffort || state?.thoughtLevel || pref?.effort || '',
    ).trim().toLowerCase()
    rows.push({
      provider: entry.provider,
      title: entry.title,
      chatKey: entry.chatKey,
      chatKeyTail: String(entry.chatKey).slice(-8),
      running,
      resumeAllowed: entry.resumeAllowed,
      updatedAt: entry.updatedAt || 0,
      fileSizeBytes: entry.fileSizeBytes || 0,
      cwd: entry.cwd || '',
      projectName: entry.projectName || projectDisplayName(entry.cwd),
      lastPrompt: entry.lastPrompt || '',
      // beta.39：会话控制台行操作（删除会话）需要底层 transcript 路径
      filePath: entry.filePath || '',
      model,
      effort,
      // 运行耗时起点（跨 provider / 跨项目行本地无 chat，面板据此实时跳秒）：
      // 编排派发的回合取派发起点；用户在目标会话里手动发起的回合回落最近派发时间
      runStartedAt: running ? (entry.runStartedAt || entry.lastAt || 0) : 0,
      // 预期区间只对编排派发的那一轮有效（手动发起的回合没有可信预期，不乱报）
      eta: entry.runStartedAt > 0 || !running ? (entry.eta || null) : null,
      lastDurationMs: entry.lastDurationMs || 0,
    })
  }
  // 运行中置顶，其余按最近更新倒序（"最近激活"排序语义）
  rows.sort((a, b) => (Number(b.running) - Number(a.running)) || ((b.updatedAt || 0) - (a.updatedAt || 0)))
  return rows
}

/** 面板快速分派：以控制台身份走 orchestrate_send。originCwd=面板所在项目（byCwd 登记依据）。 */
function dispatchOrchestratorPanelSend({ cwd, session, prompt, provider, runMode, originCwd }) {
  return dispatchOrchestratorTool('orchestrate_send', {
    session,
    prompt,
    ...(runMode ? { run_mode: runMode } : {}),
    ...(provider ? { provider } : {}),
    wait: false,
  }, {
    cwd,
    provider: provider || defaultProvider(),
    // provider 'ui' 不在 PROVIDERS 内 → 永不触发自指保护；
    // cwd=目标项目（跨项目行），commander.cwd=发起面板项目（登记 byCwd 用）
    commander: { provider: 'ui', chatKey: 'console', ...(originCwd ? { cwd: originCwd } : {}) },
  })
}

/** 面板停止：以控制台身份走 orchestrate_stop。 */
function dispatchOrchestratorPanelStop({ cwd, session, provider }) {
  return dispatchOrchestratorTool('orchestrate_stop', {
    session,
    ...(provider ? { provider } : {}),
  }, {
    cwd,
    provider: provider || defaultProvider(),
    commander: { provider: 'ui', chatKey: 'console' },
  })
}

/**
 * 登记表标题刷新（beta.40）：侧栏改名（AGENT_SET_SESSION_TITLE）写 SQLite
 * 成功后由 IPC 层回调，同步刷新编排登记表快照 title。登记表是
 * list_sessions recent:true 跨项目列表、会话控制台面板快照、跨项目 send
 * 匹配池（resolveSessionPool 登记条目补集）的数据源——不刷新则用户改名后
 * 编排侧继续显示/匹配旧标题。未登记的会话静默忽略（返回 false）。
 * 与 renameOrchestratorPanelSession 共用此写点，防两处逻辑漂移。
 */
function refreshOrchestratedTargetTitle(chatKey, title) {
  const key = String(chatKey || '')
  const trimmed = String(title || '').trim().slice(0, 120)
  if (!key || !trimmed) return false
  const entry = orchestratedTargets.get(key)
  if (!entry) return false
  entry.title = trimmed
  entry.titleLocked = true
  entry.updatedAt = Date.now()
  orchestratedTargets.set(key, entry)
  rememberSessionTitle(key, trimmed)
  scheduleBroadcastOrchestratorActivity({ reason: 'session-renamed' })
  return true
}

/** create/autoCreate 新建会话的显式名称直接以用户级标题（title_source='user'）落 SQLite，防止被 CLI 自动摘要覆盖。 */
async function persistOrchestratedCreateTitle({ provider, chatKey, title, cwd = '' }) {
  const key = String(chatKey || '').trim()
  const trimmed = String(title || '').trim().slice(0, 120)
  if (!key || !trimmed) return false
  try {
    const { getDb, persistDb } = require('../db')
    const { setSessionTitle } = require('../sessionRepository')
    const db = await getDb({ userDataDir: resolveDbUserDataDir() })
    if (!db) return false
    const result = setSessionTitle(db, key, trimmed, {
      agent: String(provider || defaultProvider()),
      cwd: String(cwd || ''),
    })
    if (result?.ok) {
      await persistDb()
      return true
    }
  } catch (_) { /* 纯 node 单测或 SQLite 不可用时不阻塞派发，由登记表 titleLocked 兜底 */ }
  return false
}

// beta.42：db userDataDir 解析（测试可注入隔离目录——sql.js 纯 WASM 在纯
// node 测试环境可真实加载，不隔离会把测试数据写进 ~/.mindcraft-agent 真实库）
let _dbUserDataDirOverride = null
function resolveDbUserDataDir() {
  if (typeof _dbUserDataDirOverride === 'string' && _dbUserDataDirOverride) return _dbUserDataDirOverride
  const { getMindCraftUserDataDir } = require('../userDataPath')
  return getMindCraftUserDataDir()
}
function setDbUserDataDirForTest(dir) { _dbUserDataDirOverride = dir || null }

/**
 * 面板重命名会话（beta.39）：登记表条目改标题 + SQLite sessions 表写
 * title_source='user'（扫描合并时 registry title 优先，侧栏/控制台同步生效）。
 * SQLite 写失败不阻塞登记表更新（文件名兜底仍在，下次重命名可重试）。
 */
async function renameOrchestratorPanelSession({ provider, chatKey, title }) {
  const key = String(chatKey || '')
  const trimmed = String(title || '').trim().slice(0, 120)
  if (!key || !trimmed) return { ok: false, error: '参数缺失：chatKey/title' }
  const entry = orchestratedTargets.get(key)
  if (!entry) return { ok: false, error: '会话不在编排登记表（先派发任务后可管理）' }

  refreshOrchestratedTargetTitle(key, trimmed)

  // SQLite 持久化（title_source='user'）：双端扫描合并 record.title 优先于
  // 文件摘要标题，故侧栏与下次启动后的控制台均显示用户重命名
  let dbError = ''
  try {
    const { getDb, persistDb } = require('../db')
    const { setSessionTitle } = require('../sessionRepository')
    const db = await getDb({ userDataDir: resolveDbUserDataDir() })
    const result = setSessionTitle(db, key, trimmed, {
      agent: entry.provider, cwd: entry.cwd || '',
      cliSessionId: entry.cliSessionId || '', filePath: entry.filePath || '',
    })
    let finalResult = result
    if (!finalResult?.ok && (entry.cliSessionId || entry.filePath)) {
      const { findByProviderScan } = require('../sessionRepository')
      const owner = findByProviderScan(db, entry.provider, {
        cliSessionId: entry.cliSessionId || '',
        filePath: entry.filePath || '',
      })
      if (owner?.chatKey && owner.chatKey !== key) {
        finalResult = setSessionTitle(db, owner.chatKey, trimmed, {
          agent: entry.provider, cwd: entry.cwd || '',
          cliSessionId: entry.cliSessionId || '', filePath: entry.filePath || '',
        })
      }
    }
    if (finalResult?.ok) await persistDb()
    else dbError = finalResult?.error || ''
  } catch (e) {
    dbError = e?.message || String(e)
  }
  broadcastSessionRenamed({
    provider: entry.provider,
    chatKey: key,
    cliSessionId: entry.cliSessionId || '',
    filePath: entry.filePath || '',
    title: trimmed,
  })
  // registry 写失败时登记表已更新（本进程内控制台立即生效），返回降级说明
  return dbError ? { ok: true, degraded: true, error: dbError } : { ok: true }
}

/**
 * 面板删除会话（beta.39）：从登记表注销（会话文件与 SQLite record 由渲染层
 * 先行调用 claude/codex 既有 DELETE_SESSION_FILE 链路清理——运行回收、
 * transcript 删除、record 删除一体）。注销后行即从快照消失。
 */
function unregisterOrchestratorPanelSession({ provider, chatKey }) {
  const key = String(chatKey || '')
  if (!key) return { ok: false, error: '参数缺失：chatKey' }
  const entry = orchestratedTargets.get(key)
  if (!entry) return { ok: false, error: '会话不在编排登记表' }
  // 运行中的目标不删（渲染层已隐藏入口，此处兜底拒绝，防孤儿进程）
  try {
    const rt = resolveDeps(entry.provider)
    const state = rt.getRuntimeState(key)
    if (state?.running && !state.resultReceived) {
      return { ok: false, error: '会话运行中，请先停止再删除' }
    }
  } catch (_) { /* runtime 查询异常放行（无运行态可回收） */ }
  orchestratedTargets.delete(key)
  scheduleBroadcastOrchestratorActivity({ reason: 'session-unregistered' })
  return { ok: true, provider: entry.provider, chatKey: key, filePath: entry.filePath || '' }
}

/**
 * 主进程 programmatic user 事件的统一显示载荷。
 * 仅存在于内存 IPC，不进入任何官方 CLI transcript；历史 transcript 由气泡按正文回退识别。
 */
function buildOrchestrationUserMessageFields(payload) {
  const source = payload?._orchestration || {}
  const rawBy = String(source.by || '')
  const report = source.report === true
    || rawBy === 'orchestration-report'
    || rawBy === 'n-report'
    || rawBy === 'report'
  const kind = report ? 'report' : (source.kind === 'console' || rawBy === 'console' ? 'console' : 'dispatch')
  const targets = (Array.isArray(source.targets) ? source.targets : []).map(target => {
    const chatKey = String(target?.chatKey || '')
    return {
      provider: String(target?.provider || ''),
      title: String(target?.title || ''),
      chatKey,
      chatKeyTail: String(target?.chatKeyTail || chatKey.slice(-8)),
      ...(target?.reason ? { reason: String(target.reason) } : {}),
      ...projectCwdSnapshot(target?.cwd, ''),
      ...(target?.projectName && !target?.cwd ? { projectName: String(target.projectName) } : {}),
      isCrossProject: target?.isCrossProject === true,
    }
  })
  let sender = null
  if (kind === 'dispatch') {
    const rawSender = source.sender && typeof source.sender === 'object' ? source.sender : {}
    const chatKey = String(rawSender.chatKey || rawBy || '')
    sender = {
      provider: String(rawSender.provider || (chatKey ? commanderProviderOf(chatKey) : '') || ''),
      title: String(rawSender.title || ''),
      chatKey,
      chatKeyTail: String(rawSender.chatKeyTail || chatKey.slice(-8)),
      ...(rawSender.cwd ? { cwd: String(rawSender.cwd) } : {}),
    }
  }
  const senderCwd = String(sender?.cwd || '')
  const targetCwd = String(payload?.cwd || '')
  const dispatchCrossProject = kind === 'dispatch' && Boolean(
    source.sender?.isCrossProject === true
    || (senderCwd && targetCwd && normalizeProjectCwdKey(senderCwd) !== normalizeProjectCwdKey(targetCwd)),
  )
  if (sender) {
    const projectName = resolveFolderBasename(senderCwd) || String(source.sender?.projectName || '')
    if (projectName) sender.projectName = projectName
    sender.isCrossProject = dispatchCrossProject
  }
  return {
    orchestrationReport: report,
    orchestratedBy: report ? 'report' : (kind === 'console' ? 'console' : rawBy.slice(-8)),
    orchestrationMeta: {
      kind,
      ...(dispatchCrossProject ? {
        cwd: senderCwd,
        projectName: sender.projectName,
        isCrossProject: true,
      } : {}),
      ...(sender ? { sender } : {}),
      targets,
    },
  }
}

module.exports = {
  ORCHESTRATOR_MCP_SERVER_NAME,
  ORCHESTRATOR_READONLY_MCP_SERVER_NAME,
  PROVIDERS,
  initOrchestrator,
  registerOrchestratorProvider,
  buildOrchestratorMcpServer,
  buildOrchestratorInstructions,
  describeOrchestratorTools,
  dispatchOrchestratorTool,
  getOrchestratorPanelSnapshot,
  dispatchOrchestratorPanelSend,
  dispatchOrchestratorPanelStop,
  renameOrchestratorPanelSession,
  unregisterOrchestratorPanelSession,
  refreshOrchestratedTargetTitle,
  broadcastSessionRenamed,
  setSdkLoader,
  notifyOrchestratorTurnDone,
  buildOrchestrationUserMessageFields,
  // 测试导出
  _internal: {
    matchSession,
    isSelfReference,
    chatKeyTailMatches,
    createChatKeyForOrchestration,
    launchQueryWithStartupWindow,
    ORCH_DISPATCH_STARTUP_WINDOW_MS,
    /** provider 自己声明的启动窗口（未声明即缺省窗口）。 */
    startupWindowMsOf: (provider) => orchestrationOf(provider)?.startupWindowMs || ORCH_DISPATCH_STARTUP_WINDOW_MS,
    // 兼容名：既有编排用例（tests/orchestrator-codebuddy.test.cjs）按此名取 codebuddy 的窗口；
    // 值已改由注册项 orchestration.startupWindowMs 派生。新代码用 startupWindowMsOf。
    get CODEBUDDY_DISPATCH_STARTUP_WINDOW_MS() {
      return getProvider('codebuddy')?.orchestration?.startupWindowMs || ORCH_DISPATCH_STARTUP_WINDOW_MS
    },
    subscribeTurnDone,
    waitForChatKeys,
    buildToolSpecs,
    mapOrchestrationRunMode,
    runModeIntent,
    toolSpecToJsonSchema,
    ORCHESTRATOR_MCP_VERSION,
    setDbUserDataDirForTest,
    // 测试隔离：登记表是模块级状态，用例间需显式清空（防跨用例泄漏）；ETA 校准表同为纯内存态，一并清空
    clearOrchestratedTargetsForTest: () => {
      orchestratedTargets.clear()
      sessionTitleCache.clear()
      sessionCwdCache.clear()
      etaCalibrationStore.clear()
    },
    // 预期时间（ETA）：纯函数直通 + 纯内存校准表观察点
    estimateTaskEtaForTest: (options = {}) => estimateTaskEta({ ...options, store: etaCalibrationStore }),
    getEtaCalibrationStoreForTest: () => etaCalibrationStore,
    ORCH_RUN_SETTLE_GRACE_MS,
    recordOrchestratedTarget,
    resolveFolderBasename,
    projectCwdSnapshot,
    hydrateSessionCwds,
    scheduleBroadcastOrchestratorActivity,
    ORCH_ACTIVITY_BROADCAST_DEBOUNCE_MS,
    getOrchestratedTargetsForTest: () => orchestratedTargets,
    resolveSessionPool,
    matchSessionForTool,
    setProjectDiscoveryOptionsForTest: options => { _projectDiscoveryOptionsForTest = options || null },
    // 完成推送（beta.33）：攒批/冲刷/格式化 + 测试隔离
    queueOrchDoneReport,
    flushOrchReports,
    formatOrchReport,
    ORCH_REPORT_COALESCE_MS,
    ORCH_REPORT_MAX_ATTEMPTS,
    // beta.45：汇报推送 provider 判定 + 派发秒败检测（P3：inferProviderFromChatKey 表驱动前缀推断）
    commanderProviderOf,
    programmaticLaunchFailed,
    orchestrationDispatchSource,
    queuedOrchestrationDispatchSource,
    buildOrchestrationUserMessageFields,
    inferProviderFromChatKey,
    getPendingReportsForTest: () => pendingReports,
    clearPendingReportsForTest: () => {
      for (const batch of pendingReports.values()) {
        if (batch.timer) clearTimeout(batch.timer)
      }
      pendingReports.clear()
    },
    // 会话排队（beta.33）
    drainDispatchQueue,
    ORCH_DISPATCH_QUEUE_LIMIT,
    ORCH_IMAGE_ATTACH_LIMIT,
    getDispatchQueuesForTest: () => dispatchQueues,
    clearDispatchQueuesForTest: () => dispatchQueues.clear(),
    // 模型与思考强度控制（1.5.0）
    ORCH_EFFORT_ORDER,
    setModelControlEnabledGetterForTest,
    resolveOrchestrationModel,
    resolveOrchestrationEffort,
    normalizeModelCatalog,
    formatModelControlForList,
    modelSelectionPayload,
  },
}
