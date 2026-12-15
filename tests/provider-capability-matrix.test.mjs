/**
 * T2 同级能力覆盖矩阵契约测试（codeHub 底座平台化 P0.5a）
 *
 * 依据 docs/provider-onboarding-guide.md 第 5 节（横向能力 H1–H22 权威清单）、第 7 节 T2。
 * 对注册表 AGENT_DEFINITIONS 里的每个 provider（不写死三家）逐项检查是否有接入点。
 * 主进程侧目前没有 provider 注册表（M1 待建，P0.5c 交付），provider 清单以渲染端
 * agentRegistry 为准：mainDir = electron/<runtime.provider>，agentFile = electron/<runtime.provider>Agent.js。
 *
 * 判定方式：优先可执行的行为断言（真 require/import 模块、调用导出函数、查映射表）；
 * 只有确实没有可编程入口的（Vue 组件分支、生产入口逐家手写挂载等）才退到源码文本断言，
 * 并在该能力项的注释里注明原因。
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
 *      H6 报出 codeBuddy 未在生产入口挂载 setup；
 *   撤销后恢复全绿。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, it, before } from 'node:test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const req = (rel) => require(path.join(ROOT, rel))
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const GAP_REPORT = process.env.PROVIDER_GAP_REPORT === '1'

const { AGENT_DEFINITIONS, validateAllAgentDefinitions } = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/registry/agentRegistry.js')).href
)
const protocol = await import(
  pathToFileURL(path.join(ROOT, 'packages/agent/src/components/agentCommon/runtime/agentProtocol.mjs')).href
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
// 主进程通道组名：CLAUDE/CODEX/CODEBUDDY 均 = runtime.provider 大写。
const channelGroupOf = (p) => `${p.id.toUpperCase()}_CHANNELS`

// ── 可加载模块（全部在 before 里真加载，失败即测试环境错误而非缺口）──
let M // modules
let gaps // Array<{provider, cap, detail}>
const gap = (p, cap, detail) => gaps.push({ provider: p, cap, detail })

before(() => {
  M = {
    channels: req('packages/agent/shared/ipcChannels'),
    schema: req('packages/agent/electron/db/schema'),
    sessionIndex: req('packages/agent/electron/codehubSessionIndex'),
    sessionRegistry: req('packages/agent/electron/sessionRegistry'),
    normalizer: req('packages/agent/electron/tokenMetrics/normalizer'),
    ccSwitch: req('packages/agent/electron/db/import/ccSwitch'),
    orchestrator: req('packages/agent/electron/claude/orchestrator'),
    providerStorage: req('packages/agent/electron/db/providerStorage/index'),
    localeHelper: req('packages/agent/electron/localeHelper'),
  }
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

  // ══ H1 注册表定义与校验（行为：validateAllAgentDefinitions）══
  const validation = validateAllAgentDefinitions()
  if (!validation.valid) {
    for (const e of validation.errors) gap(e.key, 'H1', `注册表校验失败: ${e.errors.join('; ')}`)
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

  // ══ H4 IPC 通道组（行为：加载 ipcChannels，检查组存在且非空）══
  for (const p of PROVIDERS) {
    const group = M.channels[channelGroupOf(p)]
    if (!group || Object.keys(group).length === 0) gap(p.key, 'H4', `ipcChannels.js 无 ${channelGroupOf(p)} 通道组或为空`)
  }

  // ══ H5 preload 桥（行为：mock ipcRenderer 执行 createAgentBridge，比对每个 provider
  //    通道组被桥引用的通道值 ≥1；并确认桥方法确实调用了 ipcRenderer）══
  {
    const { createAgentBridge } = req('packages/agent/preload/index.js')
    const usedChannels = new Set()
    const mockIpc = {
      invoke: (ch) => { usedChannels.add(ch); return Promise.resolve(null) },
      send: (ch) => { usedChannels.add(ch) },
      sendSync: (ch) => { usedChannels.add(ch); return null },
      on: (ch) => { usedChannels.add(ch); return () => {} },
      removeListener: () => {}, removeAllListeners: () => {},
    }
    const bridge = createAgentBridge(mockIpc)
    for (const fn of Object.values(bridge)) {
      if (typeof fn !== 'function') continue
      try {
        // 事件订阅型桥方法需要回调；传一个 noop。返回值若是退订函数也执行一次以覆盖 remove 路径。
        const off = fn(() => {})
        if (typeof off === 'function') off()
      } catch { /* 参数形状不符的方法不影响通道收集（invoke 已记录） */ }
    }
    for (const p of PROVIDERS) {
      const group = M.channels[channelGroupOf(p)]
      if (!group) continue // H4 已报
      const hit = Object.values(group).filter((ch) => usedChannels.has(ch))
      if (hit.length === 0) gap(p.key, 'H5', 'preload 桥未引用该 provider 通道组的任何通道')
    }
  }

  // ══ H6 生产入口挂载（文本断言：packages/agent/electron/index.js 的 registerAgentIPCs
  //    与根 electron/main.js 是逐家手写挂载，没有可编程的「已挂载 provider 清单」可查。
  //    这正是 P0.5c 要表驱动化的对象；文本断言锁定「setup 被调用 + reset 被导出且被
  //    main.js 消费」，WorkBuddy 当年漏挂的就是 registerAgentIPCs 里那一行调用。）══
  {
    const entrySrc = read('packages/agent/electron/index.js')
    const mainSrc = read('electron/main.js')
    // setup 函数名从各 *Agent.js 的真实导出推导（行为：加载导出表查到 setup* 函数名）
    for (const p of PROVIDERS) {
      let agentExports
      try { agentExports = req(p.agentFile) } catch (e) {
        gap(p.key, 'H6', `${p.agentFile} 无法加载: ${e.message.split('\n')[0]}`); continue
      }
      const setupName = Object.keys(agentExports).find((k) => /^setup.*Handlers$/.test(k))
      const resetName = Object.keys(agentExports).find((k) => /^reset.*Runtime$/.test(k))
      if (!setupName) gap(p.key, 'H6', `${p.agentFile} 没有 setup*Handlers 导出`)
      if (!resetName) gap(p.key, 'H6', `${p.agentFile} 没有 reset*Runtime 导出`)
      if (setupName) {
        // 调用行必须存在（不是仅 import）：`setupXxx(` 出现在 registerAgentIPCs 函数体内
        if (!new RegExp(`^\\s+${setupName}\\(`, 'm').test(entrySrc)) {
          gap(p.key, 'H6', `packages/agent/electron/index.js 的 registerAgentIPCs 未调用 ${setupName}()`)
        }
      }
      if (resetName) {
        if (!entrySrc.includes(resetName)) gap(p.key, 'H6', `electron/index.js 未导出 ${resetName}`)
        if (!mainSrc.includes(resetName)) gap(p.key, 'H6', `根 electron/main.js 未消费 ${resetName}（退出/升级前 reset）`)
      }
    }
  }

  // ══ H7 编排器（行为：orchestrator.PROVIDERS 真数组 + 各 agent 源码里注册调用）══
  for (const p of PROVIDERS) {
    if (!M.orchestrator.PROVIDERS.includes(p.id)) {
      gap(p.key, 'H7', 'orchestrator.js PROVIDERS 不含该 provider')
    }
    // dep 注册（文本断言：initOrchestrator/registerOrchestratorProvider 在 *Agent.js 内调用，
    // dep 对象在模块加载期经 setup 才注入，无独立可编程查询入口）
    const src = read(p.agentFile)
    if (!/initOrchestrator\(|registerOrchestratorProvider\(/.test(src)) {
      gap(p.key, 'H7', `${p.agentFile} 未向编排器注册 dep`)
    }
  }

  // ══ H8 providerStorage shape（行为：daoToLegacyProvider / legacyToDaoProvider
  //    对每个 agentType 可执行且返回对象）══
  for (const p of PROVIDERS) {
    try {
      const legacy = M.providerStorage.daoToLegacyProvider({ agentType: p.id, config: '{}' })
      if (!legacy || typeof legacy !== 'object') gap(p.key, 'H8', 'daoToLegacyProvider 未返回对象')
      const dao = M.providerStorage.legacyToDaoProvider({ agentType: p.id, config: '{}' })
      if (!dao || typeof dao !== 'object') gap(p.key, 'H8', 'legacyToDaoProvider 未返回对象')
    } catch (e) {
      gap(p.key, 'H8', `providerStorage 分派对 ${p.id} 抛错: ${e.message.split('\n')[0]}`)
    }
  }

  // ══ H9 db 枚举（行为：VALID_AGENT_TYPES）══
  for (const p of PROVIDERS) {
    if (!M.schema.VALID_AGENT_TYPES.includes(p.id)) gap(p.key, 'H9', 'db/schema.js VALID_AGENT_TYPES 不含该 provider')
  }

  // ══ H10 配置导入导出（文本断言为主：systemExportIpc/systemImportIpc 的 provider 分支
  //    依赖真实 Conf/db；可执行部分——providerSql 的导出函数按命名约定检查存在性）══
  {
    const exportSrc = read('packages/agent/electron/db/export/systemExportIpc.js')
    const importSrc = read('packages/agent/electron/db/import/systemImportIpc.js')
    const importVueSrc = read('packages/agent/src/components/agentCommon/components/ImportConfig.vue')
    const exportDialogSrc = read('packages/agent/src/components/agentCommon/components/ExportConfirmDialog.vue')
    const sql = req('packages/agent/electron/db/export/providerSql')
    for (const p of PROVIDERS) {
      // 大写首字母（codebuddy → Codebuddy，与 buildCodebuddyProviderInsert 一致）
      const Cap = p.id.charAt(0).toUpperCase() + p.id.slice(1)
      const fnName = `build${Cap}ProviderInsert`
      if (typeof sql[fnName] !== 'function') gap(p.key, 'H10', `providerSql.js 缺 ${fnName} 导出`)
      if (!exportSrc.toLowerCase().includes(p.id)) gap(p.key, 'H10', 'systemExportIpc.js 无该 provider 分支')
      if (!importSrc.toLowerCase().includes(p.id)) gap(p.key, 'H10', 'systemImportIpc.js 无该 provider 分支')
      if (!importVueSrc.toLowerCase().includes(p.id)) gap(p.key, 'H10', 'ImportConfig.vue 无该 provider 分组')
      if (!exportDialogSrc.toLowerCase().includes(p.id)) gap(p.key, 'H10', 'ExportConfirmDialog.vue 无该 provider 计数')
    }
  }

  // ══ H11 ccSwitch 映射（行为：mapCcSwitchRow 对该 provider 不返回 __skipped）══
  for (const p of PROVIDERS) {
    const row = M.ccSwitch.mapCcSwitchRow({ app_type: p.id, providers: '[]' })
    if (!row || row.__skipped) gap(p.key, 'H11', `ccSwitch mapCcSwitchRow 不支持 app_type='${p.id}'`)
  }

  // ══ H12 会话控制台统一索引（行为：toCodeHubAgentType 映射 + panel state 读取函数）══
  for (const p of PROVIDERS) {
    const mapped = M.sessionIndex.__test__.toCodeHubAgentType(p.id)
    if (mapped !== p.key) gap(p.key, 'H12', `codehubSessionIndex AGENT_TYPE_MAP 未把 '${p.id}' 映射到 '${p.key}'（实际: ${mapped}）`)
  }
  {
    // loadCodehubSessionIndex 的三个 try 块逐家读取（文本断言：无按 provider 查询的可编程入口）
    const src = read('packages/agent/electron/codehubSessionIndex.js')
    for (const p of PROVIDERS) {
      const Cap = p.id.charAt(0).toUpperCase() + p.id.slice(1)
      if (!src.includes(`read${Cap}PanelState`)) gap(p.key, 'H12', `codehubSessionIndex 缺 read${Cap}PanelState 接入`)
    }
  }

  // ══ H13 共享设置通知（文本断言：SharedSettings.vue 白名单逐家手写，无查询入口。
  //    注意 tests/shared-settings-provider-notification.test.mjs 锁该表达式原文，
  //    P0.5c 表驱动化时两个测试需同步改为行为断言。）══
  {
    const src = read('packages/agent/src/components/codeHub/SharedSettings.vue')
    for (const p of PROVIDERS) {
      if (!src.includes(`'${p.id}'`)) gap(p.key, 'H13', 'SharedSettings.vue notifyProviderActivated 白名单不含该 provider')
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

  // ══ H16 首页用量（行为：homeMetrics 可加载；文本断言：各 provider 的解析器与扫描块。
  //    parse 函数未导出，只能源码断言函数名 + 扫描目录注释）══
  {
    const src = read('packages/agent/electron/homeMetrics.js')
    for (const p of PROVIDERS) {
      const Cap = p.id.charAt(0).toUpperCase() + p.id.slice(1)
      if (!new RegExp(`function parse${Cap}Lines`).test(src)) gap(p.key, 'H16', `homeMetrics.js 缺 parse${Cap}Lines`)
      if (!src.includes(`codebuddyDateMaps`) && p.id === 'codebuddy') gap(p.key, 'H16', 'homeMetrics.js 缺 codebuddy 扫描状态')
      if (p.id !== 'codebuddy' && !new RegExp(`scan${Cap}|parse${Cap}`).test(src)) gap(p.key, 'H16', 'homeMetrics.js 缺该 provider 扫描/解析')
    }
  }

  // ══ H17 编排面板标注与删除链路（文本断言：OrchestratorPanel.vue 的 provider 三元与删除分支）══
  {
    const src = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
    for (const p of PROVIDERS) {
      if (!src.includes(`'${p.id}'`)) gap(p.key, 'H17', 'OrchestratorPanel.vue 标注/删除链路不含该 provider')
    }
  }

  // ══ H18 活动项目登记通道（文本断言：codeHub/index.vue 的 noteActiveOrchestratorProject
  //    逐家三元；通道存在性为行为断言。codeBuddy 现状无登记通道——有意设计，注释说明
  //    避免落到 codex 分支。登记为缺口，P0.5c 表驱动化时统一决策。）══
  {
    const src = read('packages/agent/src/components/codeHub/index.vue')
    for (const p of PROVIDERS) {
      const group = M.channels[channelGroupOf(p)]
      const hasChannel = group && 'ORCHESTRATE_ACTIVE_PROJECT' in group
      const Cap = p.id.charAt(0).toUpperCase() + p.id.slice(1)
      const preloadName = `${p.id}OrchestratorNoteActiveProject`
      const preloadSrc = read('packages/agent/preload/index.js')
      const hasPreload = preloadSrc.includes(preloadName)
      const wired = src.includes(`'${p.key}'`) && src.includes(preloadName)
      if (!hasChannel || !hasPreload || !wired) {
        gap(p.key, 'H18', `活动项目登记不完整（通道:${!!hasChannel} preload:${hasPreload} codeHub 接线:${wired}）`)
      }
      void Cap
    }
  }

  // ══ H19 tokenMetrics normalizer（行为：normalizeUsage 对该 provider 返回合法四字段）══
  for (const p of PROVIDERS) {
    const r = M.normalizer.normalizeUsage({ provider: p.id, usage: { input_tokens: 10, output_tokens: 5 } })
    if (!r || typeof r.inputTokens !== 'number' || typeof r.outputTokens !== 'number') {
      gap(p.key, 'H19', `normalizer 对 ${p.id} 未返回归一四字段`)
    }
  }

  // ══ H20 环境检测 / 安装 / 路径 / 更新（行为：通道组含环境检测键；主进程模块存在；
  //    设置页引用检测方法）══
  {
    const preloadSrc = read('packages/agent/preload/index.js')
    for (const p of PROVIDERS) {
      const group = M.channels[channelGroupOf(p)]
      if (!group || !('CHECK_ENVIRONMENT' in group)) gap(p.key, 'H20', `${channelGroupOf(p)} 缺 CHECK_ENVIRONMENT 通道`)
      // 主进程环境 IPC 模块：codex/codebuddy 是 environmentIpc.js；claude 在 environment.js + claudeAgent.js
      const envCandidates = [`${p.mainDir}/environmentIpc.js`, `${p.mainDir}/environment.js`]
      if (!envCandidates.some((f) => fs.existsSync(path.join(ROOT, f)))) {
        gap(p.key, 'H20', '主进程缺 environment/environmentIpc 模块')
      }
      // preload 环境检测桥方法（驼峰：claudeCheckEnvironment / codexCheckEnvironment / codebuddyCheckEnvironment）
      if (!preloadSrc.includes(`${p.id}CheckEnvironment`)) gap(p.key, 'H20', `preload 缺 ${p.id}CheckEnvironment 桥方法`)
    }
  }

  // ══ H21 i18n（行为：zh-CN/en 双 JSON 的 descriptionKey + 面板目录引用的全部 t() key；
  //    主进程 localeHelper.t() 对 <provider>.* 前缀 key 双语可取。
  //    已知现状：codeX/HistorySidebar.vue 引用 'agent.refreshList' / 'agent.rename'，
  //    实际词条在 chat.* 下（重命名/刷新列表的悬浮提示，代码 Buddy 跨目录借用同一组件）。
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
const BASELINE = [
  // codeBuddy 活动项目登记：有意未接（注释说明避免落到 codex 分支），P0.5c 统一决策。
  'codeBuddy|H18|活动项目登记不完整',
  // codeX/HistorySidebar.vue 引用的两个 i18n key 与实际词条命名空间不符
  // （'agent.refreshList'/'agent.rename' 实际是 chat.refreshList/chat.rename）。
  // 缺口归属 codex（组件所在目录）；codeBuddy 跨目录借用同一组件，但其自身目录
  // 不引用这两个 key，不产生独立缺口。清零阶段 P0.5d（组件上提时修 key）。
  "codex|H21|zh-CN.json 缺面板引用的 key 'agent.refreshList'",
  "codex|H21|en.json 缺面板引用的 key 'agent.refreshList'",
  "codex|H21|zh-CN.json 缺面板引用的 key 'agent.rename'",
  "codex|H21|en.json 缺面板引用的 key 'agent.rename'",
]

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
