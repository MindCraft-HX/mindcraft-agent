/**
 * T2 同级能力覆盖矩阵契约测试（codeHub 底座平台化 P0.5a 立，P0.5c 契约升级）
 *
 * 依据 docs/provider-onboarding-guide.md 第 5 节（横向能力 H1–H22 权威清单）、第 7 节 T2。
 * 对注册表 AGENT_DEFINITIONS 里的每个 provider（不写死三家）逐项检查是否有接入点。
 * provider 清单以渲染端 agentRegistry 为准，并与主进程注册表（electron/providers）逐一对账：
 * mainDir = electron/<runtime.provider>，agentFile = electron/<runtime.provider>Agent.js。
 *
 * 判定方式（P0.5c 契约升级后）：主进程能力一律经注册表做行为断言——真 require 模块、取注册项、
 * 调用导出函数、mock ipcRenderer 执行 preload 桥、用探针替换 agent 的 setup/reset 后经注册项调用、
 * 把 Vue 组件里的函数源码取出真跑。只有确实没有可编程入口的才退到源码文本断言，并在该能力项
 * 注明原因：
 *   H2（agentRegistryComponents 依赖 vue 与 .vue，Node 下不可加载）；
 *   H7 的编排器 dep 注册（兼容注入路径，随编排收敛步骤升级）；
 *   H6 里根 electron/main.js 与 registerAgentIPCs 的平台级调用（线性启动脚本，纯 Node 无法 require；
 *     断言的是平台级函数名，不含任何 provider 名）。
 *
 * 已知缺口基线（baseline 模式）：断言「实际缺口集合 == 基线集合」。新增缺口 → 失败并报出
 * provider/能力项；缺口修掉 → 失败并提示缩小基线。基线只减不增，逐项登记在
 * docs/provider-onboarding-guide.md「现状缺口登记表」。不用 skip/todo 掩盖。
 *
 * 环境变量 PROVIDER_GAP_REPORT=1 时打印当前缺口清单（默认无控制台噪音）。
 *
 * 变异验证（2026-12-15，已执行并撤销）：
 *   1. 临时删除 src/locales/zh-CN.json 的 agent.codexDesc → H21 报出 codex 缺 zh-CN key；
 *   2. 临时注释 packages/agent/electron/index.js 的 setupCodebuddyCliHandlers 调用 →
 *      H6 报出 codeBuddy 未在生产入口挂载 setup（P0.5a 版本）；
 *   3. P0.5c：临时把注册项 codebuddy 的 setupHandlers 改成不调用 agent 的 setup →
 *      H6 报出 codeBuddy 的注册项未调用 setupCodebuddyCliHandlers()；撤销后恢复全绿。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, it, before } from 'node:test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const req = (rel) => require(path.join(ROOT, rel))
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const GAP_REPORT = process.env.PROVIDER_GAP_REPORT === '1'

const { AGENT_DEFINITIONS, getRegisteredProviders, validateAllAgentDefinitions } = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/registry/agentRegistry.js')).href
)
const protocol = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/components/agentCommon/runtime/agentProtocol.mjs')).href
)
const capabilities = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs')).href
)
const { AGENT_COMPONENTS } = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/registry/agentRegistryComponents.js')).href
).catch(() => ({ AGENT_COMPONENTS: null })) // 依赖 vue/.vue，Node 下不可加载 → H2 走文本断言（见下）

// ── provider 清单（从注册表派生）──
const PROVIDERS = AGENT_DEFINITIONS.map((d) => ({
  key: d.key, // 渲染端 key（claudeCode / codex / codeBuddy）
  id: d.runtime.provider, // 主进程 id（claude / codex / codebuddy）
  def: d,
  mainDir: `packages/agent/electron/${d.runtime.provider}`,
  agentFile: `packages/agent/electron/${d.runtime.provider}Agent.js`,
  rendererDir: `packages/agent/src/components/${d.key}`,
}))
// 既有两组的通道名是历史横线格式（claude-verb-noun / codex-verb-noun），按指南 4.3 不改名；
// 其余 provider（含全部新增）的通道名必须是 <provider>:<verb>-<noun>。
const LEGACY_HYPHEN_CHANNEL_GROUPS = new Set(['claude', 'codex'])

// ── 可加载模块（全部在 before 里真加载，失败即测试环境错误而非缺口）──
let M // modules
let gaps // Array<{provider, cap, detail}>
const gap = (p, cap, detail) => gaps.push({ provider: p, cap, detail })
const firstLine = (e) => String(e?.message || e).split('\n')[0]

before(() => {
  M = {
    channels: req('packages/agent/shared/ipcChannels'),
    registry: req('packages/agent/electron/providers'),
    agentEntry: req('packages/agent/electron/index.js'),
    schema: req('packages/agent/electron/db/schema'),
    sessionIndex: req('packages/agent/electron/codehubSessionIndex'),
    sessionRegistry: req('packages/agent/electron/sessionRegistry'),
    normalizer: req('packages/agent/electron/tokenMetrics/normalizer'),
    ccSwitch: req('packages/agent/electron/db/import/ccSwitch'),
    orchestrator: req('packages/agent/electron/claude/orchestrator'),
    providerStorage: req('packages/agent/electron/db/providerStorage/index'),
    localeHelper: req('packages/agent/electron/localeHelper'),
  }
  for (const p of PROVIDERS) p.main = M.registry.getProvider(p.id)
  gaps = []
  const locales = {
    'zh-CN': JSON.parse(read('src/locales/zh-CN.json')),
    en: JSON.parse(read('src/locales/en.json')),
  }
  const flatKeys = (obj) => {
    const keys = new Set()
    ;(function walk(o, prefix) {
      for (const k of Object.keys(o)) {
        const v = o[k]
        const key = prefix ? `${prefix}.${k}` : k
        if (v && typeof v === 'object') walk(v, key)
        else keys.add(key)
      }
    })(obj, '')
    return keys
  }
  const localeKeys = { 'zh-CN': flatKeys(locales['zh-CN']), en: flatKeys(locales.en) }
  const hasKey = (lang, key) => localeKeys[lang].has(key)

  // ══ H1 注册表定义与校验（行为：validateAllAgentDefinitions + 两处注册表逐一对账）══
  const validation = validateAllAgentDefinitions()
  if (!validation.valid) {
    for (const e of validation.errors) gap(e.key, 'H1', `注册表校验失败: ${e.errors.join('; ')}`)
  }
  for (const p of PROVIDERS) {
    if (!p.main) gap(p.key, 'H1', `主进程注册表（electron/providers）没有 '${p.id}' 的注册项`)
  }
  for (const id of M.registry.getProviderIds()) {
    if (!PROVIDERS.some((p) => p.id === id)) gap(`(main) ${id}`, 'H1', '主进程注册表有该 provider，渲染端注册表没有对应定义')
  }

  // ══ H2 组件映射（文本断言：agentRegistryComponents.js 依赖 vue 与 .vue SFC，
  //    Node 下无法真加载——无其它可编程入口。断言每个 provider 有 panel+settings 条目。）══
  const componentsSrc = read('packages/agent/src/registry/agentRegistryComponents.js')
  for (const p of PROVIDERS) {
    const entry = componentsSrc.match(new RegExp(`^\\s{2}${p.key}:\\s*\\{([\\s\\S]*?)\\}`, 'm'))
    if (!entry) { gap(p.key, 'H2', 'agentRegistryComponents.js 无该 provider 的组件映射条目'); continue }
    if (!entry[1].includes('panel:')) gap(p.key, 'H2', '组件映射缺 panel')
    if (!entry[1].includes('settings:')) gap(p.key, 'H2', '组件映射缺 settings')
  }
  void AGENT_COMPONENTS // 记录尝试过行为加载

  // ══ H3 协议域校验（行为：validateAgentEventEnvelope 真函数对每个 provider 的 agent 值
  //    不报「agent must be one of」——VALID_AGENTS 未导出，用公开校验函数做行为断言）══
  {
    const validate = protocol.validateAgentEventEnvelope
    if (typeof validate !== 'function') {
      for (const p of PROVIDERS) gap(p.key, 'H3', 'agentProtocol.mjs 未导出 validateAgentEventEnvelope')
    } else {
      for (const p of PROVIDERS) {
        const r = validate({ agent: p.key })
        const errs = r?.errors ?? []
        if (errs.some((e) => /agent must be one of/.test(e))) {
          gap(p.key, 'H3', 'agentProtocol 校验拒绝该渲染端 key（VALID_AGENTS 未收录）')
        }
      }
    }
  }

  // ══ H4 IPC 通道组（行为：注册项的 channels 即 IPC 注册表里该 provider 的组；非空、冻结、
  //    全部通道进了 ALL_CHANNELS；新 provider 的命名符合 <provider>:<verb>-<noun>）══
  for (const p of PROVIDERS) {
    const group = p.main?.channels
    if (!group || Object.keys(group).length === 0) { gap(p.key, 'H4', `注册项 '${p.id}' 无 channels 通道组或为空`); continue }
    if (!Object.isFrozen(group)) gap(p.key, 'H4', `注册项 '${p.id}' 的通道组未冻结`)
    if (M.channels.getChannelGroup(p.id) !== group) gap(p.key, 'H4', `IPC 注册表里 '${p.id}' 的通道组与注册项不是同一张表`)
    const unregistered = Object.values(group).filter((ch) => !M.channels.ALL_CHANNELS.has(ch))
    if (unregistered.length) gap(p.key, 'H4', `通道未进 ALL_CHANNELS: ${unregistered[0]}`)
    if (!LEGACY_HYPHEN_CHANNEL_GROUPS.has(p.id)) {
      const misnamed = Object.values(group).filter((ch) => !String(ch).startsWith(`${p.id}:`))
      if (misnamed.length) gap(p.key, 'H4', `通道名须为 <provider>:<verb>-<noun>: ${misnamed[0]}`)
    }
  }

  // ══ H5 preload 桥（行为：mock ipcRenderer 执行 createAgentBridge，比对每个 provider
  //    通道组被桥引用的通道值 ≥1；声明式桥逐条核对确实调用到自己的通道）══
  let preloadBridge = null
  let usedChannels = new Set()
  {
    const { createAgentBridge } = req('packages/agent/preload/index.js')
    const mockIpc = {
      invoke: (ch) => { usedChannels.add(ch); return Promise.resolve(null) },
      send: (ch) => { usedChannels.add(ch) },
      sendSync: (ch) => { usedChannels.add(ch); return null },
      on: (ch) => { usedChannels.add(ch); return () => {} },
      removeListener: () => {}, removeAllListeners: () => {},
    }
    preloadBridge = createAgentBridge(mockIpc)
    for (const fn of Object.values(preloadBridge)) {
      if (typeof fn !== 'function') continue
      try {
        // 事件订阅型桥方法需要回调；传一个 noop。返回值若是退订函数也执行一次以覆盖 remove 路径。
        const off = fn(() => {})
        if (typeof off === 'function') off()
      } catch { /* 参数形状不符的方法不影响通道收集（invoke 已记录） */ }
    }
    for (const p of PROVIDERS) {
      const group = p.main?.channels
      if (!group) continue // H4 已报
      const hit = Object.values(group).filter((ch) => usedChannels.has(ch))
      if (hit.length === 0) gap(p.key, 'H5', 'preload 桥未引用该 provider 通道组的任何通道')
      const declared = M.channels.getChannelGroups().find((entry) => entry.id === p.id)?.bridges || []
      for (const declaration of declared) {
        const fn = preloadBridge[declaration.api]
        if (typeof fn !== 'function') { gap(p.key, 'H5', `声明式桥 ${declaration.api} 未出现在 preload`); continue }
        if (!usedChannels.has(group[declaration.channel])) gap(p.key, 'H5', `声明式桥 ${declaration.api} 未调用通道 ${group[declaration.channel]}`)
      }
    }
  }

  // ══ H6 生产入口挂载（行为：注册项经探针调用后必须命中 agent 模块自己的 setup*Handlers /
  //    reset*Runtime；导出的平台挂载/回收函数存在。平台级调用点是文本断言，见文件头说明：
  //    断言的是 mountProviderHandlers / resetAllProviderRuntimes 这些不含 provider 名的函数名。）══
  {
    const mainSrc = read('electron/main.js')
    const entrySrc = read('packages/agent/electron/index.js')
    const mountWired = typeof M.agentEntry.mountProviderHandlers === 'function'
      && /mountProviderHandlers\(\{ onWorkspaceOpened, isWorkspaceAuthorized, getParentWindow \}\)/.test(entrySrc)
    const resetWired = typeof M.agentEntry.resetAllProviderRuntimes === 'function'
      && (mainSrc.match(/resetAllProviderRuntimes\?\.\('(?:app-quit|update-install)'\)/g) || []).length === 2
    for (const p of PROVIDERS) {
      if (!mountWired) gap(p.key, 'H6', 'registerAgentIPCs 未经 mountProviderHandlers 遍历注册项挂载 handler')
      if (!resetWired) gap(p.key, 'H6', '根 electron/main.js 未在退出与升级前各调用一次 resetAllProviderRuntimes')
      const item = p.main
      if (!item) continue // H1 已报
      if (typeof item.setupHandlers !== 'function') { gap(p.key, 'H6', `注册项 '${p.id}' 缺 setupHandlers`); continue }
      if (typeof item.resetRuntime !== 'function') { gap(p.key, 'H6', `注册项 '${p.id}' 缺 resetRuntime`); continue }
      let agentExports
      try { agentExports = req(p.agentFile) } catch (e) {
        gap(p.key, 'H6', `${p.agentFile} 无法加载: ${firstLine(e)}`); continue
      }
      const setupName = Object.keys(agentExports).find((k) => /^setup.*Handlers$/.test(k))
      const resetName = Object.keys(agentExports).find((k) => /^reset.*Runtime$/.test(k))
      if (!setupName || !resetName) {
        gap(p.key, 'H6', `${p.agentFile} 没有 setup*Handlers / reset*Runtime 导出`); continue
      }
      // 探针替换 agent 模块的 setup / reset，经注册项调用后必须各自命中探针（不真正启动 agent）
      const hits = []
      const originals = [agentExports[setupName], agentExports[resetName]]
      agentExports[setupName] = (options) => { hits.push(['setup', options]) }
      agentExports[resetName] = (reason) => { hits.push(['reset', reason]) }
      let thrown = null
      try {
        item.setupHandlers({ onWorkspaceOpened: () => {} })
        item.resetRuntime('t2-probe')
      } catch (e) {
        thrown = e
      } finally {
        agentExports[setupName] = originals[0]
        agentExports[resetName] = originals[1]
      }
      if (thrown) { gap(p.key, 'H6', `注册项 '${p.id}' 的 setup/reset 调用抛错: ${firstLine(thrown)}`); continue }
      if (!hits.some(([kind]) => kind === 'setup')) gap(p.key, 'H6', `注册项 '${p.id}'.setupHandlers 未调用 ${setupName}()`)
      if (!hits.some(([kind, reason]) => kind === 'reset' && reason === 't2-probe')) {
        gap(p.key, 'H6', `注册项 '${p.id}'.resetRuntime 未把 reason 传给 ${resetName}()`)
      }
    }
  }

  // ══ H7 编排器（行为：PROVIDERS 与注册项 deps 惰性声明；旧三家兼容注入保留文本断言）══
  for (const p of PROVIDERS) {
    if (!M.orchestrator.PROVIDERS.includes(p.id)) {
      gap(p.key, 'H7', 'orchestrator.js PROVIDERS 不含该 provider')
    }
    if (typeof p.main?.orchestration?.deps === 'function') continue
    const src = read(p.agentFile)
    if (!/initOrchestrator\(|registerOrchestratorProvider\(/.test(src)) {
      gap(p.key, 'H7', `${p.agentFile} 未向编排器注册 dep，注册项也未声明 orchestration.deps`)
    }
  }

  // ══ H8 providerStorage shape（行为：注册项声明 storage.shape；daoToLegacyProvider /
  //    legacyToDaoProvider 按该 agentType 真执行且返回形状正确）══
  for (const p of PROVIDERS) {
    const shape = p.main?.storage?.shape
    if (typeof shape?.daoToLegacy !== 'function' || typeof shape?.legacyToDao !== 'function') {
      gap(p.key, 'H8', `注册项 '${p.id}' 缺 storage.shape（daoToLegacy / legacyToDao）`); continue
    }
    try {
      const legacy = M.providerStorage.daoToLegacyProvider({ agentType: p.id, id: `t2-${p.id}`, name: 'T2', config: {}, metadata: {} })
      if (!legacy || typeof legacy !== 'object' || legacy.id !== `t2-${p.id}`) gap(p.key, 'H8', 'daoToLegacyProvider 未返回带 id 的 legacy provider 对象')
      const dao = M.providerStorage.legacyToDaoProvider({ id: `t2-${p.id}`, name: 'T2', key: 'k', url: 'https://t2.invalid' }, p.id)
      if (!dao || typeof dao !== 'object' || !dao.config || typeof dao.config !== 'object') gap(p.key, 'H8', 'legacyToDaoProvider 未返回带 config 的 DAO 对象')
    } catch (e) {
      gap(p.key, 'H8', `providerStorage 分派对 ${p.id} 抛错: ${firstLine(e)}`)
    }
  }

  // ══ H9 db 枚举（行为：VALID_AGENT_TYPES 含该 provider，且与主进程注册表的 id 集合一致）══
  for (const p of PROVIDERS) {
    if (!M.schema.VALID_AGENT_TYPES.includes(p.id)) gap(p.key, 'H9', 'db/schema.js VALID_AGENT_TYPES 不含该 provider')
  }
  for (const id of M.registry.getProviderIds()) {
    if (!M.schema.VALID_AGENT_TYPES.includes(id)) gap(`(main) ${id}`, 'H9', 'db/schema.js VALID_AGENT_TYPES 不含主进程已注册的 provider')
  }

  // ══ H10 配置导入导出（行为：注册项 SQL 钩子生成可回读行；渲染端注册声明进入统一清单）══
  {
    const sql = req('packages/agent/electron/db/export/providerSql')
    const rendererDefinitions = capabilities.getImportExportDefinitions()
    for (const p of PROVIDERS) {
      const hook = p.main?.importExport
      if (typeof hook?.toProviderSql !== 'function' || typeof hook?.fromProviderRow !== 'function') {
        gap(p.key, 'H10', `注册项 '${p.id}' 缺少 importExport SQL / ccSwitch 钩子`)
        continue
      }
      if (!rendererDefinitions.some((definition) => definition.settings?.keyNamespace === p.id)) {
        gap(p.key, 'H10', `渲染端 importExport 清单不含 '${p.id}'`)
      }
      const insert = hook.toProviderSql({ name: 'matrix-provider' }, 0, { includeSecrets: false })
      const parsed = M.ccSwitch.parseCcSwitchExport(insert)
      if (parsed.providers.length !== 1 || parsed.providers[0].agentType !== p.id) {
        gap(p.key, 'H10', `注册项 SQL 不能经 ccSwitch 回读为 '${p.id}'`)
      }
      const suffix = p.id.charAt(0).toUpperCase() + p.id.slice(1)
      if (typeof sql[`build${suffix}ProviderInsert`] !== 'function') {
        gap(p.key, 'H10', `providerSql 未派生旧兼容入口 build${suffix}ProviderInsert`)
      }
    }
  }

  // ══ H11 ccSwitch 映射（行为：mapCcSwitchRow 对该 provider 不返回 __skipped）══
  for (const p of PROVIDERS) {
    const row = M.ccSwitch.mapCcSwitchRow({ app_type: p.id, providers: '[]' })
    if (!row || row.__skipped) gap(p.key, 'H11', `ccSwitch mapCcSwitchRow 不支持 app_type='${p.id}'`)
  }

  // ══ H12 会话控制台统一索引（行为：id/别名 → 渲染端 key 映射；注册项声明的 panelStateFile
  //    对任意 userDataDir 给出该目录下的文件路径。读取循环本身由 T3 桩 provider 用例执行验证。）══
  for (const p of PROVIDERS) {
    const mapped = M.sessionIndex.__test__.toCodeHubAgentType(p.id)
    if (mapped !== p.key) gap(p.key, 'H12', `codehubSessionIndex 未把 '${p.id}' 映射到 '${p.key}'（实际: ${mapped}）`)
    const panelStateFile = p.main?.sessionIndex?.panelStateFile
    if (typeof panelStateFile !== 'function') { gap(p.key, 'H12', `注册项 '${p.id}' 未声明 sessionIndex.panelStateFile`); continue }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2-panel-state-'))
    try {
      const file = panelStateFile(dir)
      if (typeof file !== 'string' || !file.startsWith(dir)) gap(p.key, 'H12', `panelStateFile(dir) 未返回该 userDataDir 下的路径: ${file}`)
    } catch (e) {
      gap(p.key, 'H12', `panelStateFile 抛错: ${firstLine(e)}`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  // ══ H13 共享设置通知（行为：取出 SharedSettings.vue 的 notifyProviderActivated 真跑——
  //    每个注册 provider 都收到 mindcraft-provider-activated，未注册的 provider 不派发）══
  {
    const src = read('packages/agent/src/components/codeHub/SharedSettings.vue')
    const start = src.indexOf('function notifyProviderActivated(agentType) {')
    const end = src.indexOf('\n}', start)
    if (start < 0 || end < start) {
      for (const p of PROVIDERS) gap(p.key, 'H13', 'SharedSettings.vue 的 notifyProviderActivated 无法定位')
    } else {
      const events = []
      const notify = new Function('window', 'getRegisteredProviders', 'CustomEvent', `${src.slice(start, end + 2)}\nreturn notifyProviderActivated;`)(
        { dispatchEvent: (event) => { events.push(event) } },
        getRegisteredProviders,
        class { constructor(type, options) { this.type = type; this.detail = options.detail } },
      )
      for (const p of PROVIDERS) {
        events.length = 0
        notify(p.id)
        if (!events.some((e) => e.type === 'mindcraft-provider-activated' && e.detail?.agentType === p.id)) {
          gap(p.key, 'H13', `notifyProviderActivated('${p.id}') 未派发 mindcraft-provider-activated`)
        }
      }
      events.length = 0
      notify('unregistered-provider')
      notify('')
      if (events.length) gap('(all)', 'H13', 'notifyProviderActivated 向未注册的 provider 派发了事件')
    }
  }

  // ══ H14 会话注册表 provider 枚举与 chatKey 前缀（行为：makeProviderKeys 归一化）══
  for (const p of PROVIDERS) {
    const keys = M.sessionRegistry.makeProviderKeys(p.id, { cliSessionId: 't2-probe' })
    if (!keys.some((k) => k.startsWith(`${p.id}:session:`))) {
      gap(p.key, 'H14', `sessionRegistry makeProviderKeys('${p.id}') 未归一到 '${p.id}:session:' 前缀`)
    }
  }

  // ══ H15 标题提取（行为：extractLastAssistantSummary 真函数 + 各 provider 样例行）══
  {
    const { extractLastAssistantSummary } = (() => {
      // sessionTitleUtils 导出表探测（行为加载）
      const m = req('packages/agent/electron/sessionTitleUtils')
      return m.__test__ ?? m
    })()
    if (typeof extractLastAssistantSummary !== 'function') {
      for (const p of PROVIDERS) gap(p.key, 'H15', 'sessionTitleUtils 未导出 extractLastAssistantSummary')
    } else {
      // 每家造真实形态的 transcript（readTailLines 会跳过首行——它按「尾部块可能截断
      // 首行」设计，所以样例需要两行，标题在第二行）
      const sampleRows = {
        claude: [
          { type: 'user', message: { content: [{ type: 'text', text: '问题' }] } },
          { type: 'assistant', message: { content: [{ type: 'text', text: '标题探针' }] } },
        ],
        codex: [
          { type: 'turn_context', payload: {} },
          { type: 'event_msg', payload: { type: 'agent_message', message: '标题探针' } },
        ],
        codebuddy: [
          { type: 'message', role: 'user', content: [{ type: 'text', text: '问题' }] },
          { type: 'message', role: 'assistant', content: [{ type: 'text', text: '标题探针' }] },
        ],
        antigravity: [
          { type: 'USER_INPUT', content: '问题' },
          { type: 'PLANNER_RESPONSE', content: '标题探针' },
        ],
      }
      const tmpDir = fs.mkdtempSync(path.join(ROOT, 'logs', 'p05a', 't2-title-'))
      for (const p of PROVIDERS) {
        const rows = sampleRows[p.id]
        if (!rows) { gap(p.key, 'H15', 'T2 缺该 provider 的 transcript 样例（新 provider 需补样例行）'); continue }
        const fp = path.join(tmpDir, `${p.id}.jsonl`)
        fs.writeFileSync(fp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
        const title = extractLastAssistantSummary(fp, p.id)
        if (!title.includes('标题探针')) gap(p.key, 'H15', `extractLastAssistantSummary 对 ${p.id} 样例行未提取出标题`)
      }
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  // ══ H16 首页用量（行为：模块可加载，各注册项声明完整扫描 / 解析 / 成本策略；
  //    真实桩转录的端到端断言见 T3 与 home-metrics-provider-registry。）══
  {
    const homeMetrics = req('packages/agent/electron/homeMetrics')
    for (const p of PROVIDERS) {
      if (typeof homeMetrics.getTodayStats !== 'function' || typeof homeMetrics.getTokenTrend !== 'function') {
        gap(p.key, 'H16', 'homeMetrics 未导出今日 / 趋势聚合入口')
        continue
      }
      const declared = p.main?.homeMetrics
      const transcript = declared?.transcript
      if (!transcript) { gap(p.key, 'H16', '注册项未声明 homeMetrics.transcript'); continue }
      if (typeof transcript.root !== 'function') gap(p.key, 'H16', 'homeMetrics.transcript.root 必须是扫描根回调')
      if (!Number.isInteger(transcript.depth) || transcript.depth < 0) gap(p.key, 'H16', 'homeMetrics.transcript.depth 无效')
      if (!['tail', 'forward'].includes(transcript.scanMode)) gap(p.key, 'H16', 'scanMode 必须是 tail / forward')
      if (transcript.scanMode === 'forward' && typeof transcript.createAccumulator !== 'function') {
        gap(p.key, 'H16', 'forward 扫描必须声明 createAccumulator')
      }
      if (transcript.scanMode === 'tail' && typeof transcript.readUsageRow !== 'function') {
        gap(p.key, 'H16', 'tail 扫描必须声明 readUsageRow')
      }
      if (typeof declared.estimateCost !== 'function') gap(p.key, 'H16', '注册项未声明成本估算策略（不估算也应显式返回 0）')
    }
  }

  // ══ H17 编排面板标注与删除链路（行为：标注、跳转、runMode、删除参数全部经注册声明取值；
  //    删除调用落在 preload 上真实存在的桥方法）══
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2-delete-'))
    for (const p of PROVIDERS) {
      const declared = p.def.orchestration
      if (!declared || typeof declared.shortName !== 'string' || !declared.shortName.trim()) {
        gap(p.key, 'H17', '注册项未声明 orchestration.shortName（面板 provider 标注）'); continue
      }
      if (capabilities.getProviderShortName(p.id) !== declared.shortName) gap(p.key, 'H17', '面板标注未取到注册项的 shortName')
      if (typeof declared.canJump !== 'boolean') gap(p.key, 'H17', '注册项未声明 orchestration.canJump（是否显示跳转）')
      if (!declared.deleteSession?.api || !['filePath', 'session'].includes(declared.deleteSession.argument)) {
        gap(p.key, 'H17', '注册项未声明 orchestration.deleteSession（api + argument）'); continue
      }
      const call = capabilities.buildProviderSessionDeleteCall({
        provider: p.id, chatKey: `${p.id}-session-t2`, filePath: path.join(tmpDir, 't2.jsonl'),
      })
      if (!call) { gap(p.key, 'H17', 'buildProviderSessionDeleteCall 对已落盘会话返回 null'); continue }
      if (typeof preloadBridge?.[call.api] !== 'function') gap(p.key, 'H17', `删除链路指向的 preload 桥 ${call.api} 不存在`)
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // ══ H18 活动项目登记通道（行为：注册项必须显式声明 orchestration.activeProject——
  //    `{ api }` 表示登记到该 preload 桥，`false` 表示有意不登记；声明登记的 provider：
  //    通道、preload 桥、CodeHub 实际调用逐项核对。取出 codeHub/index.vue 的
  //    noteActiveOrchestratorProject 真跑，不锁三元表达式原文。）══
  {
    const hub = read('packages/agent/src/components/codeHub/index.vue')
    const start = hub.indexOf('function noteActiveOrchestratorProject(tab) {')
    const end = hub.indexOf('\n}', start)
    let note = null
    const calls = []
    if (start >= 0 && end > start) {
      const electronAPI = new Proxy({}, {
        get: (_target, api) => (cwd) => { calls.push([api, cwd]); return Promise.resolve(true) },
      })
      note = new Function('window', 'indexRestored', 'getActiveProjectApi', `${hub.slice(start, end + 2)}\nreturn noteActiveOrchestratorProject;`)(
        { electronAPI }, { value: true }, capabilities.getActiveProjectApi,
      )
    }
    for (const p of PROVIDERS) {
      const declared = p.def.orchestration
      if (!declared || !('activeProject' in declared)) {
        gap(p.key, 'H18', '注册项未声明 orchestration.activeProject（显式 false 表示有意不登记，不得缺省）'); continue
      }
      if (declared.activeProject === false) continue // 显式不登记：决策已登记在注册项，不是缺口
      const apiName = capabilities.getActiveProjectApi(p.key)
      const group = p.main?.channels
      if (!apiName) { gap(p.key, 'H18', 'activeProject 声明缺 api'); continue }
      if (!group || !('ORCHESTRATE_ACTIVE_PROJECT' in group)) gap(p.key, 'H18', '通道组缺 ORCHESTRATE_ACTIVE_PROJECT')
      if (typeof preloadBridge?.[apiName] !== 'function') gap(p.key, 'H18', `preload 缺 ${apiName} 桥方法`)
      if (!note) { gap(p.key, 'H18', 'codeHub/index.vue 的 noteActiveOrchestratorProject 无法定位'); continue }
      calls.length = 0
      note({ agentType: p.key, cwd: 'D:/t2-probe' })
      if (!calls.some(([api, cwd]) => api === apiName && cwd === 'D:/t2-probe')) {
        gap(p.key, 'H18', `激活 ${p.key} 标签未向 ${apiName} 登记活动项目`)
      }
    }
    // 显式不登记的 provider：激活其标签不得登记到任何 provider 的路由
    if (note) {
      for (const p of PROVIDERS.filter((x) => x.def.orchestration?.activeProject === false)) {
        calls.length = 0
        note({ agentType: p.key, cwd: 'D:/t2-probe' })
        if (calls.length) gap(p.key, 'H18', `已声明不登记，却向 ${calls[0][0]} 登记了活动项目`)
      }
    }
  }

  // ══ H19 tokenMetrics normalizer（行为：normalizeUsage 对该 provider 返回合法四字段）══
  for (const p of PROVIDERS) {
    const r = M.normalizer.normalizeUsage({ provider: p.id, usage: { input_tokens: 10, output_tokens: 5 } })
    if (!r || typeof r.inputTokens !== 'number' || typeof r.outputTokens !== 'number') {
      gap(p.key, 'H19', `normalizer 对 ${p.id} 未返回归一四字段`)
    }
  }

  // ══ H20 环境检测 / 安装 / 路径 / 更新（行为：通道组含环境检测键且 preload 桥确实调用到它；
  //    CLI 型 provider 的注册项声明候选可执行名；主进程环境模块文件存在）══
  for (const p of PROVIDERS) {
    const group = p.main?.channels
    if (!group || !('CHECK_ENVIRONMENT' in group)) gap(p.key, 'H20', `通道组缺 CHECK_ENVIRONMENT 通道`)
    else if (!usedChannels.has(group.CHECK_ENVIRONMENT)) gap(p.key, 'H20', `preload 桥未调用环境检测通道 ${group.CHECK_ENVIRONMENT}`)
    // 主进程环境模块：codex/codebuddy 是 environmentIpc.js；claude 在 environment.js + claudeAgent.js
    const envCandidates = [`${p.mainDir}/environmentIpc.js`, `${p.mainDir}/environment.js`]
    if (!envCandidates.some((f) => fs.existsSync(path.join(ROOT, f)))) {
      gap(p.key, 'H20', '主进程缺 environment/environmentIpc 模块')
    }
    if (p.def.transport !== 'sdk') {
      const names = p.main?.environment?.candidateNames
      if (!Array.isArray(names?.win32) || !names?.win32.length || !Array.isArray(names?.posix) || !names?.posix.length) {
        gap(p.key, 'H20', `注册项 '${p.id}' 未声明 environment.candidateNames（win32 / posix）`)
      }
      if (typeof p.main?.runtime?.executablePathKey !== 'string') gap(p.key, 'H20', `注册项 '${p.id}' 未声明 runtime.executablePathKey`)
    }
  }

  // ══ H21 i18n（行为：zh-CN/en 双 JSON 的 descriptionKey + 面板目录引用的全部 t() key；
  //    主进程 localeHelper.t() 对 <provider>.* 前缀 key 双语可取。
  //    已知现状：codeX/HistorySidebar.vue 引用 'agent.refreshList' / 'agent.rename'，
  //    实际词条在 chat.* 下（重命名/刷新列表的悬浮提示，codeBuddy 跨目录借用同一组件）。
  //    这是真实的 i18n key 错配缺口，登记基线，清零阶段 P0.5d（组件上提时改 key）。）══
  {
    // 面板目录 t('...') / $t('...') 字面量提取（正则只用于「提取 key 字面量」，
    // key 存在性判定是对 JSON 的行为查询；这里不是用正则判定模块引用）
    for (const p of PROVIDERS) {
      if (!hasKey('zh-CN', p.def.descriptionKey)) gap(p.key, 'H21', `zh-CN.json 缺 descriptionKey '${p.def.descriptionKey}'`)
      if (!hasKey('en', p.def.descriptionKey)) gap(p.key, 'H21', `en.json 缺 descriptionKey '${p.def.descriptionKey}'`)
      const dir = path.join(ROOT, p.rendererDir)
      const keyLiterals = new Set()
      if (fs.existsSync(dir)) {
        const files = []
        ;(function walk(d) {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name)
            if (e.isDirectory()) walk(full)
            else if (/\.(vue|js|mjs)$/.test(e.name)) files.push(full)
          }
        })(dir)
        for (const f of files) {
          const src = fs.readFileSync(f, 'utf8')
          for (const m of src.matchAll(/(?:\$t|[^a-zA-Z]t)\(\s*'([a-zA-Z][a-zA-Z0-9_.]+)'/g)) keyLiterals.add(m[1])
        }
      }
      for (const key of keyLiterals) {
        if (!hasKey('zh-CN', key)) gap(p.key, 'H21', `zh-CN.json 缺面板引用的 key '${key}'`)
        if (!hasKey('en', key)) gap(p.key, 'H21', `en.json 缺面板引用的 key '${key}'`)
      }
      // 主进程词条：<providerId>.* 前缀（codebuddy.* / claude.* / codex.*）
      const mainSrc = read(p.agentFile)
      const mainKeys = new Set([...mainSrc.matchAll(new RegExp(`'${p.id}\\.[a-zA-Z]+'`, 'g'))].map((m) => m[0].slice(1, -1)))
      for (const key of mainKeys) {
        for (const lang of ['zh', 'en']) {
          M.localeHelper.setLocale(lang)
          if (M.localeHelper.t(key) === key) gap(p.key, 'H21', `主进程 localeHelper MSG[${lang}] 缺 '${key}'`)
        }
      }
      M.localeHelper.setLocale('zh')
    }
  }

  // ══ H22 图标资源（行为：注册表 iconClass 的每个类在 css 里有定义。
  //    字体图标在宿主 src/assets/iconfont*/**；agent-icon-* 图片型在包内 registry/agentIcons.css）══
  {
    const cssFiles = [
      'src/assets/iconfont/iconfont.css',
      'src/assets/iconfont.css',
      'src/assets/iconfont_floatwin/iconfont.css',
      'packages/agent/src/registry/agentIcons.css',
    ].filter((f) => fs.existsSync(path.join(ROOT, f)))
    const cssAll = cssFiles.map((f) => read(f)).join('\n')
    for (const p of PROVIDERS) {
      for (const cls of String(p.def.iconClass || '').split(/\s+/).filter(Boolean)) {
        // 字体框架基础类（icon / iconfont / mindcraft-flow-win-iconfont）与字形类分别校验：
        // 框架类允许以「属性选择器」形式定义（[class^="icon-"] 等，无需独立 .icon 规则），
        // 字形类必须有 .cls 选择器定义。
        const isFrameworkClass = /^(icon|iconfont|mindcraft-flow-win-iconfont)$/.test(cls)
        const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const defined = new RegExp(`\\.${escaped}[\\s{,:]`).test(cssAll)
          || (isFrameworkClass && new RegExp(`class[*^$]?=["'][^"']*${escaped}`).test(cssAll))
        if (!defined) gap(p.key, 'H22', `图标类 '.${cls}' 在 ${cssFiles.join(' / ')} 中无定义`)
      }
      // 图片型图标：url() 引用的资源必须存在（agentIcons.css 与 assets 同目录）
      if (String(p.def.iconClass).includes('agent-icon-')) {
        const css = read('packages/agent/src/registry/agentIcons.css')
        for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
          const asset = path.resolve(ROOT, 'packages/agent/src/registry', m[1])
          if (!fs.existsSync(asset)) gap(p.key, 'H22', `agentIcons.css 引用的图片不存在: ${m[1]}`)
        }
      }
    }
  }

  if (GAP_REPORT) {
    console.log(`\n[T2 gap report] 共 ${gaps.length} 项缺口`)
    for (const g of gaps) console.log(`  ${g.provider} ${g.cap}: ${g.detail}`)
  }
})

// ── 已知缺口基线（只减不增；修复后必须同步缩小）──
// 逐项见 docs/provider-onboarding-guide.md「现状缺口登记表」。
// 形如 'provider|CAP|detail 前缀'——detail 用前缀匹配以容忍行号/文案微调，cap+provider 精确。
// C2–C5 已清零：HistorySidebar 使用已有的 chat.refreshList / chat.rename。
// C6 已清零：Antigravity 渲染端 R1/R2、设置页、删除链路与 H10/H11 均已接入。
const BASELINE = []

describe('T2 同级能力覆盖矩阵（基线模式）', () => {
  it('H1–H22 每个已注册 provider 都有接入点（实际缺口 == 已知基线）', () => {
    const actual = gaps.map((g) => `${g.provider}|${g.cap}|${g.detail}`)
    const matchedBaseline = new Set()
    const newGaps = []
    for (const a of actual) {
      const hit = BASELINE.find((b) => {
        const [bp, bc, bd] = b.split('|')
        const [ap, ac, ad] = a.split('|')
        return bp === ap && bc === ac && ad.startsWith(bd)
      })
      if (hit) matchedBaseline.add(hit)
      else newGaps.push(a)
    }
    const healed = BASELINE.filter((b) => !matchedBaseline.has(b))
    const lines = []
    if (newGaps.length) {
      lines.push('【新增能力缺口：新 provider 漏接入点，或既有接入点被删】')
      for (const g of newGaps) lines.push('  + ' + g.replace('|', ' ').replace('|', ': '))
    }
    if (healed.length) {
      lines.push('【以下基线缺口已修复，请把基线同步缩小】')
      for (const g of healed) lines.push('  - ' + g)
    }
    assert.ok(newGaps.length === 0 && healed.length === 0,
      lines.join('\n') || `缺口集合与基线不一致（实际 ${actual.length} 项 / 基线 ${BASELINE.length} 项）`)
  })

  it('provider 清单来自注册表且数量与注册表一致（不写死三家）', () => {
    assert.ok(PROVIDERS.length === AGENT_DEFINITIONS.length)
    assert.ok(PROVIDERS.length >= 1, '注册表为空时本测试应失败而不是空转')
  })
})

// ══ T2b 四家 UI 声明 ↔ migration-plan 附录 M 能力矩阵（2026-12-19，E.16 收口）══
// 真读四家 panelProfile.mjs 的声明，逐项对照附录 M.5 的目标表（列顺序与注册表一致：
// claude / codex / antigravity / codebuddy）。底座公共件的「声明才渲染」由源码门控 + 桩契约测试兜底。
{
  const TABLE_ORDER = ['claude', 'codex', 'antigravity', 'codebuddy']
  const panelProfiles = {}
  for (const id of TABLE_ORDER) {
    const p = PROVIDERS.find((item) => item.id === id)
    assert.ok(p, `注册表缺 provider ${id}`)
    const file = path.join(ROOT, p.rendererDir, 'panelProfile.mjs')
    const mod = await import(pathToFileURL(file).href)
    panelProfiles[id] = mod.default
  }

  const T = (claude, codex, antigravity, codebuddy) => ({ claude, codex, antigravity, codebuddy })
  const profileRows = [
    ['capabilities.images', T(true, true, true, true), (p) => p.capabilities.images],
    ['capabilities.topBar', T(true, true, true, true), (p) => p.capabilities.topBar],
    ['capabilities.sessionInstruction', T(true, true, false, false), (p) => p.capabilities.sessionInstruction],
    ['capabilities.thinking', T(true, false, false, false), (p) => p.capabilities.thinking],
    ['capabilities.compact', T(true, false, false, false), (p) => p.capabilities.compact],
    ['capabilities.sessionModel', T(false, false, true, false), (p) => p.capabilities.sessionModel],
    ['runModes', T(
      ['auto', 'edit_automatically', 'ask_before_edits', 'plan_mode'],
      ['danger-full-access', 'read-only'],
      ['auto', 'accept-edits', 'default', 'plan'],
      ['auto', 'readonly'],
    ), (p) => p.runModes.map((m) => m.id)],
    ['defaultRunMode', T('auto', 'danger-full-access', 'auto', 'auto'), (p) => p.defaultRunMode],
    ['entries.plugins', T(true, true, false, false), (p) => Boolean(p.entries.plugins?.apiPrefix)],
    ['entries.skills', T(true, true, false, false), (p) => Boolean(p.entries.skills?.apiPrefix)],
    ['entries.sessionInstruction', T(true, true, false, false), (p) => Boolean(p.entries.sessionInstruction)],
    ['toolbar.runMode', T(true, true, true, true), (p) => p.toolbar.runMode],
    ['toolbar.effort', T(true, true, true, true), (p) => p.toolbar.effort],
    ['toolbar.sessionOptions', T(true, true, false, false), (p) => p.toolbar.sessionOptions],
    ['sessionControls', T(
      ['permissionPolicy:readonly'],
      ['networkAccess:toggle', 'webSearchMode:select'],
      [],
      [],
    ), (p) => p.sessionControls.controls.map((c) => `${c.id}:${c.kind}`)],
    ['commands.local', T(
      ['/memory', '/plugins', '/skills', '/commands'],
      ['/new', '/model', '/plan', '/init', '/review', '/diff', '/status', '/goal', '/rename', '/memories', '/permissions', '/plugins', '/skills'],
      [],
      [],
    ), (p) => p.commands.local.map((c) => c.cmd)],
    ['commands.hidden', T(['clear'], ['clear'], [], ['model', 'model:lite', 'model:reasoning']), (p) => p.commands.hidden],
    ['commands.unsupported', T(
      [],
      [],
      [],
      ['model:lite', 'model:reasoning'],
    ), (p) => p.commands.unsupported.map((c) => c.cmd)],
    ['slashPopup.visible', T('always', 'always', 'always', 'always'), (p) => p.slashPopup.visible],
    ['slashPopup.loading', T(true, true, false, false), (p) => p.slashPopup.loading],
    ['modelPalette.showThinking', T(true, false, false, false), (p) => p.modelPalette.showThinking],
    ['effort.source', T('static', 'cli-version', 'acp-runtime', 'static'), (p) => p.effort.source],
    ['effort.options', T(
      ['low', 'medium', 'high', 'xhigh', 'max'],
      ['minimal', 'low', 'medium', 'high', 'xhigh'],
      [],
      ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    ), (p) => (p.effort.options || []).map((o) => o.id)],
    ['effort.gatedOptions', T([], ['max', 'ultra'], [], []), (p) => (p.effort.gatedOptions || []).map((o) => o.id)],
    ['taskSurface', T(true, false, false, false), (p) => Boolean(p.taskSurface)],
    ['history.formatTitle', T(true, false, false, false), (p) => typeof p.history?.formatTitle === 'function'],
    ['history.deferred', T(false, true, false, false), (p) => Boolean(p.history?.deferred)],
    ['projectSettings', T(false, true, false, false), (p) => p.projectSettings],
    ['projectSettingsHooks', T(false, true, false, false), (p) => Boolean(p.projectSettingsHooks)],
    ['planOverview.enabled', T(false, true, false, false), (p) => p.planOverview.enabled],
    ['firstUseCheck', T(true, false, false, false), (p) => Boolean(p.firstUseCheck)],
    ['statusBar.modelDisplay', T('short', 'short', 'short', 'short'), (p) => p.statusBar.modelDisplay],
    ['statusBar.showDuration', T(true, true, true, true), (p) => p.statusBar.showDuration],
    ['statusBar.backgroundTaskCount', T(true, false, false, false), (p) => typeof p.statusBar.backgroundTaskCount === 'function'],
    ['listPolicy.onDeleteActive', T('activate-adjacent', 'activate-adjacent', 'none', 'none'), (p) => p.listPolicy.onDeleteActive],
    ['channelDefaults.defaultAuthMode', T('apiKey', 'apiKey', 'apiKey', 'account'), (p) => p.channelDefaults.defaultAuthMode],
    ['channelDefaults.model', T('', '', 'gemini-4-carbon', ''), (p) => p.channelDefaults.model],
    ['channelDefaults.models', T(
      [],
      [],
      ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
      [],
    ), (p) => p.channelDefaults.models],
    ['channel.apiFormats', T([], ['responses', 'chat'], [], ['openai-completions', 'openai-responses']), (p) => p.channel?.apiFormats || []],
    ['keyApplyUrl', T(
      'https://www.mindcraft.com.cn/#/apiKeys',
      'https://www.mindcraft.com.cn/#/apiKeys',
      'https://www.mindcraft.com.cn/#/apiKeys',
      'https://www.mindcraft.com.cn/#/apiKeys',
    ), (p) => p.keyApplyUrl],
    ['avatarLetter', T(undefined, undefined, undefined, undefined), (p) => p.avatarLetter],
    ['settings.usageMethod.enabled', T(false, false, true, true), (p) => p.settings.usageMethod.enabled],
    ['settings.usageMethod.defaultAuthMode', T('apiKey', 'apiKey', 'apiKey', 'account'), (p) => p.settings.usageMethod.defaultAuthMode],
    ['settings.accountLogin.enabled', T(false, false, true, true), (p) => p.settings.accountLogin.enabled],
    ['settings.options.enabled', T(true, true, false, false), (p) => p.settings.options.enabled],
    ['settings.channelRepair.enabled', T(true, true, false, false), (p) => Boolean(p.settings.channelRepair?.enabled)],
    ['settings.environment.showPathRow', T(true, true, true, true), (p) => p.settings.environment.showPathRow],
    ['settings.environment.showNpm', T(true, true, true, true), (p) => p.settings.environment.showNpm],
    ['settings.environment.forceRefreshOnManual', T(true, true, true, true), (p) => p.settings.environment.forceRefreshOnManual],
    ['settings.environment.installProgress', T(false, false, true, false), (p) => Boolean(
      p.settings.environment.ipc?.installProgress && p.settings.environment.ipc?.cancelInstall && p.settings.environment.i18n?.installErrors,
    )],
    ['settings.environment.note', T(false, false, true, true), (p) => Boolean(p.settings.environment.i18n?.note)],
    ['channelAdapter', T(true, true, true, true), (p) => ['read', 'write', 'validate', 'clean'].every((k) => typeof p.channelAdapter?.[k] === 'function')],
  ]

  describe('T2b 四家 UI 声明 ↔ 附录 M 能力矩阵', () => {
    it('四家 panelProfile 的每一项声明与附录 M.5 目标表一致', () => {
      const mismatches = []
      for (const [field, expected, pick] of profileRows) {
        for (const id of TABLE_ORDER) {
          const actual = pick(panelProfiles[id])
          const want = expected[id]
          if (JSON.stringify(actual) !== JSON.stringify(want)) {
            mismatches.push(`${id} ${field}: 实际 ${JSON.stringify(actual)} ≠ 目标 ${JSON.stringify(want)}`)
          }
        }
      }
      assert.deepEqual(mismatches, [])
    })

    it('附录 M.5 能力矩阵表与四家 profile 声明的关键行一致', () => {
      const doc = read('docs/codehub/migration-plan.md')
      const section = doc.slice(doc.indexOf('### M.5'), doc.indexOf('### M.6'))
      const rows = new Map()
      for (const line of section.split('\n')) {
        if (!line.startsWith('|')) continue
        const cells = line.split('|').slice(1, -1).map((cell) => cell.trim())
        if (cells.length !== 5) continue
        rows.set(cells[0], cells.slice(1))
      }
      const cellDeclared = (cell) => {
        const text = String(cell || '').trim()
        if (text.startsWith('不声明')) return false
        if (text.startsWith('已取消') || text.startsWith('无')) return false
        return text.includes('声明')
      }
      const docChecks = [
        ['输入框：附件（图片）', (p) => p.capabilities.images],
        ['输入框：`/` 按钮与菜单', (p) => p.slashPopup.visible === 'always'],
        ['输入框：公共本地命令 `/model`', () => true],
        ['输入框：模型按钮与「模型与思考强度」弹窗', () => true],
        ['输入框：运行模式', (p) => p.toolbar.runMode],
        ['输入框：会话选项弹层', (p) => p.toolbar.sessionOptions],
        ['输入框：思考强度（档位）', (p) => p.toolbar.effort],
        ['输入框：Thinking 开关', (p) => p.capabilities.thinking],
        ['输入框：插件 / 技能 / 指令入口（加号菜单）', (p) => Boolean(p.entries.plugins?.apiPrefix || p.entries.skills?.apiPrefix || p.entries.sessionInstruction)],
        ['输入框：会话指令开关', (p) => p.capabilities.sessionInstruction && Boolean(p.entries.sessionInstruction)],
        ['输入框：登录失效提示', (p) => p.settings.accountLogin.enabled],
        ['顶栏：目录条（`PanelTopBar`）', (p) => p.capabilities.topBar],
        ['顶栏：跨 Agent 切换（已取消）', () => false],
        ['侧栏：项目设置（额外目录）', (p) => p.projectSettings],
        ['任务条（Task Surface）', (p) => Boolean(p.taskSurface)],
        ['计划总览（planOverview）', (p) => p.planOverview.enabled],
        ['安全模式 / 延迟历史', (p) => Boolean(p.history?.deferred)],
        ['状态栏：模型 pill 短名', (p) => p.statusBar.modelDisplay === 'short'],
        ['状态栏：后台任务计数', (p) => typeof p.statusBar.backgroundTaskCount === 'function'],
        ['状态栏：手动压缩（compact）', (p) => p.capabilities.compact],
        ['状态栏：用时', (p) => p.statusBar.showDuration],
        ['设置：环境区路径行', (p) => p.settings.environment.showPathRow],
        ['设置：环境区 npm 检测', (p) => p.settings.environment.showNpm],
        ['设置：环境区 note（说明文字：Antigravity 的含安装命令提示与指南链接，WorkBuddy 的是 CLI 名称说明）', (p) => Boolean(p.settings.environment.i18n?.note)],
        ['设置：环境区安装进度与取消', (p) => Boolean(p.settings.environment.ipc?.installProgress && p.settings.environment.ipc?.cancelInstall && p.settings.environment.i18n?.installErrors)],
        ['设置：恢复本地配置（修复…配置，渠道区标题右侧 `#title-actions` 插槽）', (p) => Boolean(p.settings.channelRepair?.enabled)],
        ['设置：选项区容器 + 本家专属行', (p) => p.settings.options.enabled],
        ['设置：使用方式（账号登录 / API Key 渠道）', (p) => p.settings.usageMethod.enabled],
        ['设置：账号登录区（登录态 / URL / 粘贴 / 错误）', (p) => p.settings.accountLogin.enabled],
        ['设置：获取模型列表 / 测试连接', () => true],
        ['设置：首次使用检查（`checkFirstTimeSetup`）', (p) => Boolean(p.firstUseCheck)],
      ]
      const problems = []
      for (const [label, pick] of docChecks) {
        const cells = rows.get(label)
        if (!cells) { problems.push(`附录 M.5 缺行：${label}`); continue }
        TABLE_ORDER.forEach((id, index) => {
          const want = Boolean(pick(panelProfiles[id]))
          const got = cellDeclared(cells[index])
          if (want !== got) problems.push(`M.5「${label}」${id}: 文档 ${got ? '声明' : '不声明'} ≠ profile ${want ? '声明' : '不声明'}`)
        })
      }
      const authCells = rows.get('设置：默认使用方式（默认 `authMode`）')
      if (!authCells) problems.push('附录 M.5 缺行：设置：默认使用方式（默认 `authMode`）')
      else {
        if (!authCells[2].includes('apiKey')) problems.push('M.5 默认 authMode 行 Antigravity 应写 apiKey')
        if (!authCells[3].includes('account')) problems.push('M.5 默认 authMode 行 WorkBuddy 应写 account')
      }
      assert.deepEqual(problems, [])
    })

    it('不声明不渲染、不灰显占位：公共壳与设置公共件按声明门控', () => {
      const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
      assert.match(shell, /<PanelTopBar\s+v-if="profile\.capabilities\.topBar"/)
      assert.match(shell, /v-if="profile\.capabilities\.images"/)
      assert.match(shell, /<ComposerPlusMenu\s+v-if="plusMenuEntries\.length"/)
      assert.match(shell, /<div v-if="showRunModeControl"/)
      assert.match(shell, /<div v-if="availableSessionControls\.length"/)
      assert.match(shell, /v-if="profile\.entries\?\.plugins\?\.apiPrefix"/)
      assert.match(shell, /v-if="profile\.entries\?\.skills\?\.apiPrefix"/)
      assert.match(shell, /v-if="profile\.capabilities\.sessionInstruction"/)
      assert.match(shell, /:show-project-settings="Boolean\(profile\.projectSettings\)"/)
      const plusMenu = read('packages/agent/src/components/agentCommon/components/ComposerPlusMenu.vue')
      assert.match(plusMenu, /v-if="entries && entries\.length"/)
      const usage = read('packages/agent/src/components/agentCommon/components/UsageMethodSection.vue')
      assert.match(usage, /<section v-if="enabled"/)
      const options = read('packages/agent/src/components/agentCommon/components/SettingsOptionsSection.vue')
      assert.match(options, /v-if="enabled && \$slots\.default"/)
      const env = read('packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue')
      assert.match(env, /<span v-if="showNpm"/)
      assert.match(env, /<template v-if="showPathRow">/)
      assert.match(env, /v-if="profile\.i18n\.note"/)
      assert.match(env, /v-if="envInstalling && canCancelInstall"/)
    })
  })
}
