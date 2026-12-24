'use strict'

/**
 * T3 桩 provider 注册测试（codeHub 底座平台化 P0.5c 门禁）
 *
 * 依据 docs/provider-onboarding-guide.md 第 5 节（H 列表）、第 7 节 T3；
 * docs/archive/antigravity-provider-plan.md 0.2「底座够扎实」第 2 条：
 *   声明式注册——新增一个 CLI 型 provider 时，平台文件零改动，或只加一行注册。
 *
 * 怎么验证（两部分）
 *
 * A. 注册一个桩 provider，断言横向能力自动出现（行为断言，不做源码文本断言）
 *    桩 = 主进程注册项 stubprobe（CLI 型；可执行文件指向不存在的路径）+ 渲染端注册表定义
 *    stubProbe。注册只走公开入口：defineChannelGroup / registerChannelGroup（生产里是
 *    ipcChannels.js「额外通道组登记」处的一行）、registerProvider（electron/providers/registry.js）、
 *    registerAgentDefinition（渲染端 agentRegistry.js）。除此之外不改任何平台文件。
 *    已由注册项派生、在这里做硬断言的能力见 PROBE_GROUPS；
 *    尚未由注册项派生、本测试如实登记的能力见 GAP_GROUPS。
 *
 * B. 静态扫描平台文件：不得出现按 provider id 写死的分支
 *    真 AST（vue/compiler-sfc 切块 + @babel/parser），覆盖 .vue 的 script 与模板表达式。
 *    被扫描的 provider 标识取自注册表（主进程 id / 别名 + 渲染端 key，不写死三家），外加
 *    本测试的桩——把桩的 id 写进平台文件同样会被报出。
 *
 * 运行方式与隔离
 *   - 本文件被 node --test 当测试文件运行时是「测试进程」：只读文件、派生子进程、断言报告，
 *     不向任何注册表写入。
 *   - 子进程 = 本文件带 `--provider-stub-probe <group>` 参数：在全新进程里 stub electron、
 *     注册桩、逐项探测，向 stdout 打印一行 `T3_REPORT {json}` 后退出。注册项只存在于该
 *     子进程，进程结束即消失——所以不需要（平台也没有提供）注销钩子：测试之间、测试之后、
 *     其它测试文件读到的仍是内建三家。每组探测一个子进程，组间互不影响。
 *
 * 豁免清单（静态扫描不报，理由如下）
 *   E1 import / require / require.resolve / 动态 import / export-from 的模块路径字符串。
 *      平台文件可以 require 兼容别名（如 claude/orchestrator.js 垫片），组合根里有
 *      `require('./claude')` 这样的登记行——模块依赖边归 T1 管，这里只管「按 provider id
 *      写死的分支」。
 *   E2 注释。AST 扫描天然不含注释。
 *   E3 通道组登记行里的 provider id：registerChannelGroup(<id>, …) 与 defineChannelGroup(<id>, …)
 *      的第一个参数。这正是新 provider 在 ipcChannels.js 里要加的那「一行注册」——
 *      registerChannelGroup('<id>', defineChannelGroup('<id>', require('./channels/<id>')))——
 *      是标准允许的改动。注意通道组模块须导出纯数据对象：登记行在 ipcChannels.js 初始化期间
 *      执行，模块若反过来从 ipcChannels.js 导入 defineChannelGroup 会形成加载环（启动即崩）。
 *
 * 静态扫描的基线（只减不增）
 *   做不到零字面量的平台文件逐个登记在 PLATFORM_FILES 的 baseline（处数 + 指纹摘要）里，
 *   写明剩余内容与清零阶段，并与指南第 12.7 节一致。断言「实际硬编码集合 == 基线」：
 *   新增一处即失败并报出文件与行号；修掉若干处同样失败，提示缩小基线。
 *   对账：PROVIDER_GAP_REPORT=1 node --test tests/provider-stub-registration.test.cjs
 *         （=all 时再逐行列出全部硬编码，供审计与回写指南）
 *
 * 变异验证（2026-12-15，已执行并撤销，工作树恢复干净）
 *   1. 在零基线文件 codehubSessionIndex.js 加一行 `if (provider.id === 'codex') …` →
 *      「零字面量」用例失败，报出该文件与行号；
 *   2. 在已登记文件 homeMetrics.js 加一行 `if (p === 'codex') …` → 「已登记文件」用例失败，
 *      报出该文件（处数 +1、指纹变化）并列出全部现存硬编码；
 *   3. 按新 provider 的真实流程加「一个纯数据通道模块 + ipcChannels.js 一行登记」→ T3 全部
 *      34 条仍通过，基线不变（标准允许的「只加一行注册」）；
 *      同一行若写成 require 一个自行调用 defineChannelGroup 的模块，则形成加载环、子进程全部
 *      启动失败——登记行的正确写法见豁免 E3。
 *   4. 在 OrchestratorPanel.vue 模板里加 `row.provider === 'stubProbe' ? … : …` → 「零字面量」
 *      用例失败，报出该文件第 14 行 [condition] 'stubProbe'（模板表达式与桩 id 都在扫描范围内）。
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const ROOT = path.resolve(__dirname, '..')
const PROBE_FLAG = '--provider-stub-probe'
const IS_PROBE = process.argv.includes(PROBE_FLAG)
const GAP_REPORT = ['1', 'all'].includes(process.env.PROVIDER_GAP_REPORT)
const GAP_REPORT_ALL = process.env.PROVIDER_GAP_REPORT === 'all'
const REPORT_PREFIX = 'T3_REPORT '
const SPAWN_TIMEOUT_MS = 120000

// 桩 provider 的标识。主进程 id 必须小写（registry.js 的 ID_PATTERN）；渲染端 key 的形态
// 与内建的 codebuddy / codeBuddy 一致。
const STUB = Object.freeze({ id: 'stubprobe', rendererKey: 'stubProbe' })
const STUB_INTERRUPT_REASON = '桩 CLI 没有运行中注入通道'
const STUB_STARTUP_WINDOW_MS = 40

// ── 探测项清单：测试进程据此断言报告，子进程据此命名。两边共用，少一项即失败 ──
const P = Object.freeze({
  h4: 'H4 通道组：登记一行即进入 IPC 注册表',
  h5: 'H5 preload 桥：由通道组声明生成并真调到桩的通道',
  h6: 'H6 生产入口：registerAgentIPCs 遍历到桩，渲染端经桥调到桩的 handler',
  h6reset: 'H6 退出回收：resetAllProviderRuntimes 遍历到桩',
  h20: 'H20 环境检测：通道与 preload 桥自动出现',
  h7table: 'H7 provider 表：PROVIDERS 按注册项派生，未知 provider 的报错列出桩',
  h7prefix: 'H7 chatKey 前缀表：按前缀识别桩的会话与编排新建会话',
  h7schema: 'H7 zod enum / JSON Schema / 工具目录文案认识桩',
  h7dispatch: 'H7 派发：list_sessions / send 经注册项声明的 deps 到达桩',
  h7launch: 'H7 启动结果判定：按桩声明的 launchResult 把「可执行文件不存在」判为启动失败',
  h7panel: 'H7 面板分派：dispatchOrchestratorPanelSend / 面板快照 / 停止到达桩',
  h7interrupt: 'H7 运行中插队：按桩声明的 interruptUnsupportedReason 报错',
  h7runMode: 'H7 run_mode 缺省值：取目标 provider 自己的 runMode.default',
  h8: 'H8 providerStorage：daoToLegacyProvider / legacyToDaoProvider 分派到桩的 shape',
  h9: 'H9 db 枚举：VALID_AGENT_TYPES 包含桩',
  h12: 'H12 会话控制台索引：id / 别名映射，读取循环调到桩的 panelStateFile',
  h14: 'H14 会话库：别名归一、chatKey 前缀、runtime 归一走桩的声明',
  h15: 'H15 标题提取：extractLastAssistantSummary 调到桩的 title 钩子',
  h19: 'H19 用量归一：normalizeUsage 调到桩的 usage 钩子',
  h16: 'H16 首页用量：扫描与 usage 解析走桩的 homeMetrics 声明并纳入汇总',
  h10: 'H10 配置导入导出：桩 SQL / IPC 预览 / 提交 / 运行时写回均由注册声明驱动',
  h11: 'H11 ccSwitch 映射：mapCcSwitchRow 走桩的 fromProviderRow 声明',
  h1: 'H1 渲染端注册表：registerAgentDefinition 后全部定义仍通过校验',
  h3: 'H3 协议域校验：VALID_AGENTS 派生出桩',
  h13: 'H13 共享设置通知：notifyProviderActivated 对桩派发事件',
  h17: 'H17 编排面板：标注 / 跳转 / run_mode / 删除链路按桩的注册声明取值',
  h18: 'H18 活动项目登记：激活桩的标签时调到桩声明的 API',
})

// 尚未由注册项派生的能力：子进程如实报告 automatic 与否，测试进程与这张清单对账。
// 修掉一项 → 对应探测变为 automatic → 必须把它从这张清单移到 PROBE_GROUPS（改为硬断言）。
// 同 T1/T2 的基线机制：只减不增。
const G = Object.freeze({})

const PROBE_GROUPS = Object.freeze({
  ipc: [P.h4, P.h5, P.h6, P.h6reset, P.h20],
  orchestrator: [P.h7table, P.h7prefix, P.h7schema, P.h7dispatch, P.h7launch, P.h7panel, P.h7interrupt, P.h7runMode],
  storage: [P.h8, P.h9, P.h12, P.h14, P.h15, P.h19],
  renderer: [P.h1, P.h3, P.h13, P.h17, P.h18],
  notYetDerived: [P.h16, P.h10, P.h11],
})
const GAP_GROUPS = Object.freeze({
  ipc: [],
  orchestrator: [],
  storage: [],
  renderer: [],
  notYetDerived: [],
})

// ═══════════════════════════════════════════════════════════════════════════
// 平台文件清单（静态扫描对象）= 方案 2.4 / 3.1 列出的「今天手改的平台文件」
// ═══════════════════════════════════════════════════════════════════════════
// baseline: null = 必须保持零字面量；{ count, digest } = 已登记的剩余硬编码（处数 + 指纹摘要）。
// 登记项的 note / stage 写明剩余内容与清零阶段，与指南第 12.7 节一致。
// 处数为 2026-12-15 实测；修掉任何一处后按对账命令回填（基线只减不增）。
const PLATFORM_FILES = Object.freeze([
  // ── 零字面量（新增一个 provider 不需要改这些文件）──
  { file: 'packages/agent/electron/providers/index.js', baseline: null },
  { file: 'packages/agent/electron/claude/orchestrator.js', baseline: null },
  { file: 'packages/agent/electron/codehubSessionIndex.js', baseline: null },
  { file: 'packages/agent/electron/homeMetrics.js', baseline: null },
  { file: 'packages/agent/electron/sessionRegistry.js', baseline: null },
  { file: 'packages/agent/electron/db/providerStorage/index.js', baseline: null },
  { file: 'packages/agent/src/components/agentCommon/OrchestratorPanel.vue', baseline: null },
  { file: 'packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs', baseline: null },
  { file: 'packages/agent/src/components/agentCommon/runtime/agentProtocol.mjs', baseline: null },

  // ── 已登记的剩余硬编码 ──
  {
    file: 'packages/agent/electron/index.js',
    baseline: { count: 9, digest: '55777b23c0' },
    note: '单家 reset 的兼容导出（新 provider 不需要加）；导入导出 deps 已由注册项遍历注入',
    stage: '兼容导出随调用方迁移后删除（P0.5g）',
  },
  {
    file: 'electron/main.js',
    baseline: { count: 6, digest: 'bd6d9fa8c8' },
    note: 'Claude / Codex 独立窗口的打开入口（openClaudeWin / openCodexWin）。WorkBuddy 接入时没有同类入口，不是新 provider 的必改项；退出回收已改走 resetAllProviderRuntimes',
    stage: 'P5（随「Claude 面板是否纳入壳」决策）',
  },
  {
    file: 'packages/agent/shared/ipcChannels.js',
    // 2026-12-18：WorkBuddy「渠道移植」按用户要求移除（−2 处 PORT_CHANNEL 字面量），渠道探测补 1 处 PROBE_CHANNEL。
    // 2026-12-19：B3 主进程 probe/fetch/IPC 新增 claude/codex 的 PROBE_CHANNEL / GET_SUPPORTED_MODELS / GET_PROVIDERS_PUBLIC / ACTIVATE_PROVIDER（+6 处）。
    // 2026-12-20：WorkBuddy 账号登出新增 CODEBUDDY_CHANNELS.LOGOUT（+1 处）。
    // 2026-12-21：WorkBuddy 上下文窗口新增 GET_CONTEXT_WINDOW / SET_CONTEXT_WINDOW（+2 处）。
    // 2026-12-21：Codex CLI 能力后台探测新增合法通道字面量 GET_CLI_CAPABILITIES（+1 处，49cbc49）。
    // 2026-12-22：诊断日志清理下线 claude-freeze-diag-get-enabled / claude-freeze-diag-set-enabled（−2 处）。
    baseline: { count: 284, digest: 'f32ddbccab' },
    note: '内建三组通道的既有字面量与常量名（claude-verb-noun / codex-verb-noun 历史命名，T1-c N5：不改名、保留兼容别名）。Antigravity 标准声明新增 3 处派生符号（P3 契约升级）；新 provider 走 defineChannelGroup + 一行登记，不受影响',
    stage: 'N5：保留；统一验收后再评估',
  },
  {
    file: 'packages/agent/preload/index.js',
    // 2026-12-18：WorkBuddy「渠道移植」按用户要求移除（−4 处 PORT_CHANNEL 桥），按对账输出回填。
    // 2026-12-19：B3 主进程 probe/fetch/IPC 新增手写桥 claudeProbeChannel/claudeGetSupportedModels/claudeGetPublicProviders/
    // codexProbeChannel/codexActivateProvider/codexGetPublicProviders/codexGetApiConfig 与 claudeCheckEnvironment 透传参数（+14 处）。
    // 2026-12-20：WorkBuddy 账号登出新增手写桥 codebuddyLogout（+2 处）。
    // 2026-12-21：WorkBuddy 上下文窗口新增 codebuddyGetContextWindow / codebuddySetContextWindow（各含方法名与通道符号，+4 处）。
    // 2026-12-21：Codex CLI 能力后台探测新增手写桥 codexGetCliCapabilities（方法名 + CODEX_CHANNELS 符号，+2 处，49cbc49）。
    // 2026-12-22：诊断日志清理下线 claudeFreezeDiagGetEnabled / claudeFreezeDiagSetEnabled（−4 处）。
    baseline: { count: 478, digest: '4f0a9796a9' },
    note: '内建三家的手写兼容桥（逐方法）与 ipcChannels 加载失败时的 fallback 字面量。声明式桥已可用，既有三家尚未迁移',
    stage: '待排期（建议 P0.5g：既有三家手写桥迁移到声明式）',
  },
  {
    file: 'packages/agent/electron/shared/orchestrator.js',
    baseline: { count: 3, digest: '086fe3b443' },
    note: '两处兼容别名：initOrchestrator(dep)（P0 时代的 claude 单 provider 注入）与 CODEBUDDY_DISPATCH_STARTUP_WINDOW_MS（既有用例按此名取值）',
    stage: 'P0.5g（调用方与用例迁移后删除）',
  },
  {
    file: 'packages/agent/electron/sessionTitleUtils.js',
    baseline: { count: 20, digest: '028495e5e2' },
    note: 'provider 专属的头部标题 / 会话元数据提取（extractClaudeSessionTitle、extractCodexSessionSummary、codex subagent 线程判定）仍留在平台文件并导出给各家 agent；通用路径 extractLastAssistantSummary 已表驱动',
    stage: 'P0.5f（Codex 收敛）/ P5（Claude）',
  },
  {
    file: 'packages/agent/electron/tokenMetrics/normalizer.js',
    baseline: { count: 12, digest: '3581bb45e5' },
    note: '按 provider 命名的兼容导出（normalizeClaudeUsage / normalizeCodexUsage / normalizeClaudeUsageForUi / isNativeClaudeModel）',
    stage: 'P0.5g（消费方迁移后删除）',
  },
  {
    file: 'packages/agent/electron/db/schema.js',
    baseline: { count: 1, digest: '622b50c6aa' },
    note: 'chat_threads.provider 列建表缺省值 DEFAULT \'claude\'（历史表 DDL；VALID_AGENT_TYPES 已由注册项派生）',
    stage: '不单独处理（改 DDL 需迁移）；随 db 侧下次 schema 变更评估',
  },
  {
    file: 'packages/agent/electron/db/export/providerSql.js',
    baseline: null,
  },
  {
    file: 'packages/agent/electron/db/export/systemExportIpc.js',
    baseline: null,
  },
  {
    file: 'packages/agent/electron/db/import/systemImportIpc.js',
    baseline: null,
  },
  {
    file: 'packages/agent/electron/db/import/ccSwitch.js',
    baseline: null,
  },
  {
    file: 'packages/agent/src/components/codeHub/SharedSettings.vue',
    baseline: null,
  },
  {
    file: 'packages/agent/src/components/codeHub/index.vue',
    baseline: { count: 5, digest: '79d93b773f' },
    note: '无激活标签时的缺省 agent 写死 \'claudeCode\'（渲染端注册表没有缺省 provider 声明）；主题 store 以 Claude 命名（useClaudeThemeStore / claudeTheme，不是 provider 分支）',
    stage: '缺省 agent：P0.5d；主题 store 命名：P5',
  },
  {
    file: 'packages/agent/src/components/agentCommon/components/ImportConfig.vue',
    baseline: { count: 2, digest: '961c61a354' },
    note: '仅保留既有主题 store 的 Claude 命名；导入导出分组、计数与汇总已由渲染端注册表派生',
    stage: '主题 store 命名随 P5 统一评估',
  },
  {
    file: 'packages/agent/src/components/agentCommon/components/ExportConfirmDialog.vue',
    baseline: null,
  },
])

// 入口分派放在文件末尾（见文件底部）：runProbe 依赖下方声明的全部常量与函数。

// ═══════════════════════════════════════════════════════════════════════════
// 测试进程
// ═══════════════════════════════════════════════════════════════════════════
function runTests() {
  const { describe, it, before } = require('node:test')
  const assert = require('node:assert/strict')
  const sfc = require('vue/compiler-sfc')
  const scan = createScanner(sfc)
  const tail = (text) => String(text || '').trim().split('\n').slice(-15).join('\n')

  const runGroup = (group) => {
    const spawned = spawnSync(process.execPath, [__filename, PROBE_FLAG, group], {
      cwd: ROOT, encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS,
    })
    const line = String(spawned.stdout || '').split('\n').find((candidate) => candidate.startsWith(REPORT_PREFIX))
    if (!line) {
      return { fatal: `子进程未给出报告（status=${spawned.status} signal=${spawned.signal}）\n${tail(spawned.stderr)}` }
    }
    return JSON.parse(line.slice(REPORT_PREFIX.length))
  }

  describe('T3-A 桩 provider 注册后横向能力自动出现', () => {
    const reports = {}
    before(() => {
      for (const group of Object.keys(PROBE_GROUPS)) reports[group] = runGroup(group)
    })

    for (const group of Object.keys(PROBE_GROUPS)) {
      describe(`探测组 ${group}（独立子进程）`, () => {
        it('子进程正常完成，探测项与缺口项清单同本文件一致', () => {
          const report = reports[group]
          assert.ok(!report.fatal, `${group} 子进程异常：\n${report.fatal}`)
          assert.equal(report.group, group)
          assert.deepEqual(Object.keys(report.probes).sort(), [...PROBE_GROUPS[group]].sort(),
            `${group} 的探测项清单与 PROBE_GROUPS 不一致`)
          assert.deepEqual(Object.keys(report.gaps).sort(), [...GAP_GROUPS[group]].sort(),
            `${group} 的缺口探测项清单与 GAP_GROUPS 不一致`)
        })
        for (const name of PROBE_GROUPS[group]) {
          it(name, () => {
            const result = reports[group].probes[name]
            assert.ok(result, '子进程没有这一项的报告')
            assert.ok(result.ok, `子进程断言失败：\n${result.error}`)
          })
        }
      })
    }

    it('尚未由注册项派生的能力 == 已登记清单（只减不增）', () => {
      const baseline = Object.values(GAP_GROUPS).flat()
      const newGaps = []
      const healed = []
      for (const group of Object.keys(GAP_GROUPS)) {
        for (const [name, result] of Object.entries((reports[group] && reports[group].gaps) || {})) {
          if (result.automatic) healed.push(name)
          else if (baseline.includes(name)) continue
          else newGaps.push(`${name}：${result.detail}`)
        }
      }
      const lines = []
      if (newGaps.length) {
        lines.push('【出现未登记的能力缺口：某项横向能力不再由注册项派生】')
        for (const line of newGaps) lines.push(`  + ${line}`)
      }
      if (healed.length) {
        lines.push('【以下能力已改为由注册项派生：请把对应探测从 GAP_GROUPS 移到 PROBE_GROUPS（改为硬断言）】')
        for (const name of healed) lines.push(`  - ${name}`)
      }
      assert.deepEqual(lines, [], lines.join('\n'))
    })
  })

  describe('T3-B 平台文件没有按 provider id 写死的分支', () => {
    let tokens = new Set()
    let testProcessRegistries = { main: [], renderer: [] }
    const results = {}
    before(async () => {
      tokens = await collectProviderTokens()
      for (const entry of PLATFORM_FILES) {
        const source = fs.readFileSync(path.join(ROOT, entry.file), 'utf8')
        results[entry.file] = scan(entry.file, source, tokens)
      }
      if (GAP_REPORT) printGapReport(results)
    })

    it('隔离：桩没有泄漏到测试进程的注册表（测试之间、测试之后互不污染）', () => {
      // 测试进程为了取被扫描的 provider 标识，会只读地加载两个注册表；此时它们仍只有内建三家。
      // 其它测试文件由 node --test 各自跑在独立进程，读到的同样是内建三家。
      assert.ok(!testProcessRegistries.main.includes(STUB.id), '测试进程的主进程注册表里出现了桩')
      assert.ok(!testProcessRegistries.renderer.includes(STUB.rendererKey), '测试进程的渲染端注册表里出现了桩')
    })

    it('平台文件清单都存在且都解析出了脚本（防清单与实现脱节）', () => {
      for (const entry of PLATFORM_FILES) {
        assert.ok(results[entry.file], `${entry.file} 未被扫描`)
        assert.ok(results[entry.file].parsed > 0, `${entry.file} 没有解析出任何脚本（SFC 切块失败？）`)
      }
    })

    it('扫描器自检：条件判断、字面量、provider 命名符号都被报出；三类豁免不报', () => {
      const source = [
        "// if (agent === 'codex') { dispatch(CHAPTERS) }   ← 注释（E2）",
        "const { CLAUDE_CHANNELS } = require('./claude/channels')          // require 路径（E1）",
        "registerChannelGroup('codex', CLAUDE_CHANNELS)                    // 登记行（E3）",
        "registerChannelGroup('stubprobe', defineChannelGroup('stubprobe', require('./channels/stubprobe')))  // 新 provider 的一行（E1 + E3）",
        "if (agent === 'codex') { dispatch(CHAPTERS) }",
        "if (kind === 'claudeCode' && ready) { run() }",
        'const roots = { codeBuddy: 1 }',
        "const dir = path.join(home, '.codebuddy', 'projects')",
        "const { CODEX_CHANNELS } = require('../shared/ipcChannels')",
      ].join('\n')
      const result = scan('self-check.cjs', source, tokens)
      assert.equal(result.parsed, 1)
      assert.deepEqual(result.byKind, { condition: 2, literal: 1, symbol: 4 })
    })

    it('零字面量的平台文件保持为零', () => {
      const offenders = []
      for (const entry of PLATFORM_FILES.filter((candidate) => candidate.baseline === null)) {
        for (const hit of results[entry.file].occurrences) {
          offenders.push(`${entry.file}:${hit.line} [${hit.kind}] ${hit.text}`)
        }
      }
      assert.deepEqual(offenders, [], '零字面量的平台文件里出现了按 provider id 写死的代码：\n  ' + offenders.join('\n  '))
    })

    it('已登记文件的硬编码集合 == 基线（只减不增）', () => {
      const lines = []
      for (const entry of PLATFORM_FILES.filter((candidate) => candidate.baseline)) {
        const actual = results[entry.file]
        const expected = entry.baseline
        if (actual.count === expected.count && actual.digest === expected.digest) continue
        const direction = actual.count > expected.count
          ? `新增了 ${actual.count - expected.count} 处`
          : actual.count < expected.count
            ? `减少了 ${expected.count - actual.count} 处（请按对账命令缩小基线）`
            : '处数相同但内容变化（可能新增一处同时移除一处）'
        lines.push(`【${entry.file}】${direction}；基线 ${expected.count} 处 / ${expected.digest}，实际 ${actual.count} 处 / ${actual.digest}`)
        for (const hit of actual.occurrences) lines.push(`    ${hit.line} [${hit.kind}] ${hit.text}`)
      }
      assert.deepEqual(lines, [], '平台文件的 provider 硬编码与基线不一致：\n' + lines.join('\n'))
    })

    async function collectProviderTokens() {
      // 主进程：id 与别名（注册表是源头，不写死三家）；渲染端：注册表 key；外加本测试的桩
      const registry = require(path.join(ROOT, 'packages/agent/electron/providers/index.js'))
      const { AGENT_DEFINITIONS } = await import(pathToFileURL(path.join(ROOT, 'packages/agent/src/registry/agentRegistry.js')).href)
      const set = new Set([STUB.id, STUB.rendererKey])
      for (const provider of registry.getProviders()) {
        set.add(provider.id)
        for (const alias of provider.aliases || []) set.add(String(alias).toLowerCase())
      }
      for (const definition of AGENT_DEFINITIONS) set.add(definition.key)
      testProcessRegistries = { main: registry.getProviderIds(), renderer: AGENT_DEFINITIONS.map((definition) => definition.key) }
      return set
    }

    function printGapReport(table) {
      console.log('\n[T3 gap report] 平台文件里的 provider 硬编码（处数 / 指纹 / 分类 / 文件）')
      for (const entry of PLATFORM_FILES) {
        const result = table[entry.file]
        const kinds = Object.entries(result.byKind).map(([kind, count]) => `${kind} ${count}`).join(' ') || '-'
        console.log(`  ${String(result.count).padStart(4)}  ${result.digest.padEnd(10)}  ${kinds.padEnd(26)} ${entry.file}${entry.baseline ? '' : '  （须为零）'}`)
      }
      // PROVIDER_GAP_REPORT=all：逐文件列出登记说明与全部硬编码（审计 / 回写指南用）
      if (GAP_REPORT_ALL) {
        for (const entry of PLATFORM_FILES) {
          const result = table[entry.file]
          if (!result.count) continue
          console.log(`\n  ${entry.file}（${result.count} 处）\n    剩余：${entry.note}\n    清零：${entry.stage}`)
          for (const hit of result.occurrences) console.log(`    ${hit.line} [${hit.kind}] ${hit.text}`)
        }
      }
    }
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// 通用 AST 遍历（Babel AST 是 plain object；跳过 loc / comments 等元数据）
// ═══════════════════════════════════════════════════════════════════════════
const AST_SKIP_KEYS = new Set(['loc', 'range', 'extra', 'errors', 'tokens', 'comments', 'leadingComments', 'trailingComments', 'innerComments'])

function walkAst(node, parents, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, parents, visit)
    return
  }
  if (typeof node.type === 'string') visit(node, parents)
  const ancestors = typeof node.type === 'string' ? [...parents, node] : parents
  for (const key of Object.keys(node)) {
    if (AST_SKIP_KEYS.has(key)) continue
    const value = node[key]
    if (value && typeof value === 'object') walkAst(value, ancestors, visit)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 静态扫描器（测试进程；AST 级）
// ═══════════════════════════════════════════════════════════════════════════
function createScanner(sfc) {
  const parse = (code) => sfc.babelParse(code, { sourceType: 'unambiguous', plugins: ['jsx'] })
  // 处在这些容器里不改变「是否处在条件判断里」：沿父链继续上溯
  const TRANSPARENT = new Set([
    'BinaryExpression', 'LogicalExpression', 'MemberExpression', 'OptionalMemberExpression', 'ChainExpression',
    'CallExpression', 'NewExpression', 'AwaitExpression', 'UnaryExpression', 'ArrayExpression',
    'ObjectExpression', 'ObjectProperty', 'SequenceExpression', 'ConditionalExpression',
    'TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression',
  ])

  /** child 在 parent 里所处的位置：test（条件判断）/ pass（继续上溯）/ stop（普通取值位置）。 */
  function roleOf(parent, child) {
    if (parent.test === child) return 'test'
    const type = parent.type || ''
    if (type === 'SwitchCase' || type === 'VariableDeclarator' || type === 'ObjectMethod' || type === 'TemplateLiteral'
      || type.endsWith('Statement') || type.startsWith('Export') || /Function|Arrow|ClassBody/.test(type)) {
      return 'stop'
    }
    return TRANSPARENT.has(type) ? 'pass' : 'stop'
  }

  function inTest(node, parents) {
    let child = node
    for (let index = parents.length - 1; index >= 0; index--) {
      const role = roleOf(parents[index], child)
      if (role === 'test') return true
      if (role === 'stop') return false
      child = parents[index]
    }
    return false
  }

  /** .vue 模板里要按表达式扫描的片段：插值、指令表达式、动态参数。 */
  function templateExpressions(ast) {
    const out = []
    ;(function walk(node) {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(walk); return }
      // compiler-dom 节点类型：1 ELEMENT / 4 SIMPLE_EXPRESSION / 5 INTERPOLATION / 7 DIRECTIVE
      if (node.type === 5) out.push(node.content)
      if (node.type === 1) {
        for (const prop of node.props || []) {
          if (prop.type !== 7) continue
          if (prop.exp) out.push(prop.exp)
          if (prop.arg && prop.arg.type === 4 && !prop.arg.isStatic) out.push(prop.arg)
        }
      }
      for (const key of ['children', 'branches']) if (node[key]) walk(node[key])
    })(ast)
    return out.filter((expr) => expr && expr.type === 4 && typeof expr.content === 'string' && expr.content.trim())
  }

  function parseFile(file, source) {
    if (path.extname(file) !== '.vue') {
      return [{ code: source, lineOffset: 0, shift: 0, ast: parse(source) }]
    }
    const { descriptor, errors } = sfc.parse(source, { filename: file })
    if (errors && errors.length) throw new Error(`SFC parse errors in ${file}: ${errors.map((e) => e.message).join('; ')}`)
    const out = []
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
      if (block) out.push({ code: block.content, lineOffset: block.loc.start.line - 1, shift: 0, ast: parse(block.content) })
    }
    for (const expr of templateExpressions(descriptor.template && descriptor.template.ast)) {
      let ast = null
      try {
        ast = parse(`(${expr.content})`)
      } catch (_) { /* v-for 之类不是表达式：降级为原文扫描 */ }
      out.push({ code: expr.content, lineOffset: expr.loc.start.line - 1, shift: 1, ast, raw: !ast })
    }
    return out
  }

  /**
   * @param {string} file 仓库相对路径
   * @param {string} source 文件内容
   * @param {Set<string>} tokens provider 标识（小写；多段标识如 code-buddy 按词序列匹配）
   */
  return function scan(file, source, tokens) {
    // 标识与被扫描文本用同一套分词：驼峰 / 下划线 / 连字符 / 点都切开，大小写不敏感
    const splitWords = (segment) => String(segment)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
    const tokenWords = [...tokens].map(splitWords)
    const segmentHits = (segment) => {
      const words = splitWords(segment)
      return tokenWords.some((wordsOfToken) => {
        for (let start = 0; start + wordsOfToken.length <= words.length; start++) {
          if (wordsOfToken.every((word, offset) => words[start + offset] === word)) return true
        }
        return false
      })
    }
    const stringHits = (value) => String(value).split(/[^A-Za-z0-9]+/).some(segmentHits)
    const nameHits = (name) => segmentHits(String(name))
    const clip = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, 100)
    // 非表达式片段的降级扫描：引号字符串与标识符
    const rawHits = (code, line) => {
      const hits = []
      for (const match of code.matchAll(/'([^'\n]*)'|"([^"\n]*)"|[A-Za-z_$][A-Za-z0-9_$]*/g)) {
        const literal = match[1] ?? match[2] ?? null
        const text = literal === null ? match[0] : literal
        if (stringHits(text)) hits.push({ kind: 'literal', line, text: clip(text) })
      }
      return hits
    }

    const occurrences = []
    const scripts = parseFile(file, source)
    for (const script of scripts) {
      if (script.raw) {
        occurrences.push(...rawHits(script.code, script.lineOffset + 1))
        continue
      }
      const exempt = new Set()
      walkAst(script.ast, [], (node) => {
        if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)
          && node.source && node.source.type === 'StringLiteral') {
          exempt.add(node.source) // E1
        }
        if (node.type !== 'CallExpression') return
        const callee = node.callee
        const first = node.arguments[0]
        if (first && first.type === 'StringLiteral') {
          const isRequire = callee.type === 'Identifier' && callee.name === 'require'
          const isRequireResolve = callee.type === 'MemberExpression' && !callee.computed
            && callee.object.type === 'Identifier' && callee.object.name === 'require' && callee.property.name === 'resolve'
          if (isRequire || isRequireResolve || callee.type === 'Import') exempt.add(first) // E1
          if (callee.type === 'Identifier' && ['registerChannelGroup', 'defineChannelGroup'].includes(callee.name)) exempt.add(first) // E3
        }
      })
      const seen = new Set()
      walkAst(script.ast, [], (node, parents) => {
        let sourceText = null
        if (node.type === 'Identifier') {
          if (!nameHits(node.name)) return
          sourceText = node.name
        } else if (node.type === 'StringLiteral') {
          if (exempt.has(node) || !stringHits(node.value)) return
        } else if (node.type === 'TemplateElement') {
          const cooked = node.value && (node.value.cooked != null ? node.value.cooked : node.value.raw)
          if (cooked == null || !stringHits(cooked)) return
        } else {
          return
        }
        const start = node.start - script.shift
        const key = `${script.lineOffset}:${start}:${node.type}`
        if (seen.has(key)) return
        seen.add(key)
        occurrences.push({
          kind: inTest(node, parents) ? 'condition' : node.type === 'Identifier' ? 'symbol' : 'literal',
          line: script.lineOffset + node.loc.start.line,
          text: clip(sourceText === null ? script.code.slice(start, node.end - script.shift) : sourceText),
        })
      })
    }
    occurrences.sort((left, right) => left.line - right.line || left.text.localeCompare(right.text))
    const fingerprints = occurrences.map((hit) => `${hit.kind}|${hit.text}`).sort()
    const byKind = {}
    for (const hit of occurrences) byKind[hit.kind] = (byKind[hit.kind] || 0) + 1
    return {
      occurrences,
      count: occurrences.length,
      digest: crypto.createHash('sha1').update(fingerprints.join('\n')).digest('hex').slice(0, 10),
      byKind,
      parsed: scripts.length,
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 子进程：stub electron → 注册桩 provider → 逐项探测 → 输出报告
// ═══════════════════════════════════════════════════════════════════════════
async function runProbe(group) {
  const assert = require('node:assert/strict')
  const req = (rel) => require(path.join(ROOT, 'packages/agent', rel))
  const imp = (rel) => import(pathToFileURL(path.join(ROOT, 'packages/agent', rel)).href)
  const read = (rel) => fs.readFileSync(path.join(ROOT, 'packages/agent', rel), 'utf8')

  // 所有落盘都指向临时目录：app.getPath('userData'/'home') 与 os.homedir() 都改道
  const tmp = {
    userData: fs.mkdtempSync(path.join(os.tmpdir(), 't3-stub-userdata-')),
    home: fs.mkdtempSync(path.join(os.tmpdir(), 't3-stub-home-')),
  }
  const cleanup = () => {
    for (const dir of Object.values(tmp)) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) { /* 临时目录清理失败不影响结论 */ }
    }
  }

  // ── electron stub：必须先于任何 require('electron') 的模块装载 ──
  const transport = createIpcTransport()
  const electronStub = {
    app: {
      getPath: (name) => (name === 'home' ? tmp.home : tmp.userData),
      getName: () => 'mindcraft-agent-t3-stub',
      getVersion: () => '0.0.0',
      isReady: () => true,
      on() {},
      whenReady: () => Promise.resolve(),
    },
    ipcMain: transport.ipcMain,
    BrowserWindow: { getAllWindows: () => [] },
    webContents: { getAllWebContents: () => [] },
    dialog: {},
    shell: {},
    nativeTheme: {},
  }
  const electronResolved = require.resolve('electron', { paths: [path.join(ROOT, 'packages/agent/electron')] })
  require.cache[electronResolved] = { id: electronResolved, filename: electronResolved, loaded: true, exports: electronStub, children: [], paths: [] }
  os.homedir = () => tmp.home

  const report = { group, probes: {}, gaps: {} }
  const state = { builtin: [] }
  // 内建三家的 agent setup / reset 以探针替换：各家有专门的测试；这里只验证平台遍历到桩，
  // 也不让真实 setup 在桩场景里启动守护进程、探测 CLI 或读写用户目录。
  for (const [rel, setupName, resetName] of [
    ['electron/claudeAgent.js', 'setupClaudeHandlers', 'resetClaudeRuntime'],
    ['electron/codexAgent.js', 'setupCodexCliHandlers', 'resetCodexRuntime'],
    ['electron/codebuddyAgent.js', 'setupCodebuddyCliHandlers', 'resetCodebuddyRuntime'],
  ]) {
    const agentModule = req(rel)
    agentModule[setupName] = () => { state.builtin.push(['setup', rel]) }
    agentModule[resetName] = (reason) => { state.builtin.push(['reset', rel, reason]) }
  }

  const api = {
    assert, req, imp, read, tmp, state, transport, report,
    async check(name, fn) {
      try {
        await fn()
        report.probes[name] = { ok: true }
      } catch (error) {
        const stack = String((error && error.stack) || error)
        report.probes[name] = { ok: false, error: stack.split('\n').slice(0, 8).join('\n') }
      }
    },
    gap(name, automatic, detail) {
      report.gaps[name] = { automatic: Boolean(automatic), detail: String(detail) }
    },
  }

  try {
    if (!GROUP_RUNNERS[group]) throw new Error(`未知探测组 ${JSON.stringify(group)}`)
    await GROUP_RUNNERS[group](api)
  } catch (error) {
    report.fatal = String((error && error.stack) || error)
  }
  cleanup()
  process.stdout.write(`${REPORT_PREFIX}${JSON.stringify(report)}\n`)
  process.exit(report.fatal ? 2 : 0)
}

/**
 * mock 的 ipcMain / ipcRenderer。语义对齐 Electron：
 * - handle 同一通道两次注册抛错；invoke 没有 handler 的通道抛 "No handler registered for '…'"。
 * - 渲染端 invoke → 主进程 handler(event, …args)；event.sender.send(channel, payload) 即
 *   主进程向渲染端推送，会送到 ipcRenderer.on 登记的回调。
 */
function createIpcTransport() {
  const handlers = new Map()
  const listeners = new Map()
  const emit = (channel, payload) => {
    for (const listener of listeners.get(channel) || []) listener({}, payload)
  }
  const invokeHandler = (channel, ...args) => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`No handler registered for '${channel}'`)
    return handler({ sender: { send: emit } }, ...args)
  }
  const ipcMain = {
    handle(channel, handler) {
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
      handlers.set(channel, handler)
    },
    on(channel, handler) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(handler)
    },
    once() {},
    removeHandler(channel) { handlers.delete(channel) },
  }
  const renderer = {
    invoke: (channel, ...args) => Promise.resolve().then(() => invokeHandler(channel, ...args)),
    send() {},
    sendSync: () => undefined,
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(listener)
      return () => renderer.removeListener(channel, listener)
    },
    removeListener(channel, listener) { listeners.get(channel)?.delete(listener) },
    removeAllListeners(channel) { listeners.delete(channel) },
    emit, // 测试辅助：模拟主进程 webContents.send
  }
  return { ipcMain, renderer, handlers, invokeHandler }
}

// ═══════════════════════════════════════════════════════════════════════════
// 桩 provider（一个 CLI 型 provider 接入时要写的全部东西）
// ═══════════════════════════════════════════════════════════════════════════
function createStubProvider({ req, tmp }) {
  const ipcChannels = require(path.join(ROOT, 'packages/agent/shared/ipcChannels.js'))
  const registry = req('electron/providers/index.js')
  const hooks = { hits: [], setup: [], reset: [], queries: [], listed: [], aborted: [], panelStateFile: [] }
  const note = (name) => hooks.hits.push(name)

  // 1) 通道组：纯数据 + 桥接声明（生产里是独立模块 shared/channels/<id>.js）。名字自动生成为
  //    <provider>:<verb>-<noun>。ipcChannels.js 里已登记过这一组时，取同一张表（与生产注册项的
  //    写法 getChannelGroup('<id>') 一致）。
  const channels = ipcChannels.getChannelGroup(STUB.id) || ipcChannels.defineChannelGroup(STUB.id, {
    AGENT_QUERY: { api: 'stubprobeAgentQuery' },
    AGENT_ABORT: { api: 'stubprobeAgentAbort' },
    AGENT_DONE: { api: 'onStubprobeAgentDone', kind: 'on' },
    CHECK_ENVIRONMENT: { api: 'stubprobeCheckEnvironment' },
    GET_EXECUTABLE_PATH: { api: 'stubprobeGetExecutablePath' },
    ORCHESTRATE_ACTIVE_PROJECT: { api: 'stubprobeOrchestratorNoteActiveProject' },
    DELETE_SESSION: { api: 'stubprobeDeleteSession' },
  })
  // 2) 那一行登记。生产里它写在 ipcChannels.js「额外通道组登记」处（通道组模块导出纯数据）：
  //      registerChannelGroup('<id>', defineChannelGroup('<id>', require('./channels/<id>')));
  //    preload 与主进程是两个进程、各持一份 ipcChannels 实例，preload 桥只能看到 ipcChannels.js 里
  //    静态登记的组——所以这一行是标准允许的「只加一行注册」。仓库里没有桩的这一行，这里等价地
  //    直接调用它的 API；preload 桥、ALL_CHANNELS 与通道校验据此派生，preload/index.js 不需要改。
  ipcChannels.registerChannelGroup(STUB.id, channels)

  // 可执行文件：指向不存在的路径（CLI 未安装）。install() 放一个空文件当作「已安装」，从不执行它。
  const executablePath = path.join(tmp.userData, 'not-installed', process.platform === 'win32' ? 'stubprobe.cmd' : 'stubprobe')
  const isInstalled = () => { try { return fs.existsSync(executablePath) } catch (_) { return false } }

  // 3) 编排 dep：注册项声明惰性来源，编排核心首次取用时加载并校验契约。
  //    runProgrammaticQuery 的返回形状对应注册项的 launchResult: 'accepted'。
  const dep = {
    running: new Set(),
    async listProjectSessions(cwd) {
      hooks.listed.push(cwd)
      return [{ chatKey: 'stubprobe-session-aaaa11', title: '桩会话', cwd, resumeAllowed: true, filePath: path.join(tmp.userData, 'stub-aaaa11.jsonl') }]
    },
    async runProgrammaticQuery(payload) {
      hooks.queries.push(payload)
      if (!isInstalled()) return { accepted: false, reason: 'cli_not_found', error: `桩的可执行文件不存在：${executablePath}` }
      return { accepted: true, runId: `stub-run-${hooks.queries.length}` }
    },
    getRuntimeState(chatKey) { return { running: dep.running.has(chatKey), runId: 'stub-run', resultReceived: false } },
    claimSession() { return { ok: true } },
    abortSession(chatKey) { hooks.aborted.push(chatKey); dep.running.delete(chatKey); return true },
    log() {},
  }

  // 4) 主进程注册项：指南 4.1 的形状。只写桩自己的差异，不含任何平台代码。
  const definition = registry.registerProvider({
    id: STUB.id,
    rendererKey: STUB.rendererKey,
    displayName: 'StubProbe',
    aliases: ['stub-probe'],
    runtime: { confName: 'mindcraft-stubprobe', executablePathKey: 'stubprobeExecutablePath' },
    environment: { candidateNames: { win32: ['stubprobe.cmd', 'stubprobe.exe'], posix: ['stubprobe'] } },
    channels,
    sessionKeyPrefix: `${STUB.id}-session-`,
    orchestration: {
      createPrefix: 'session-orch-stub-',
      startupWindowMs: STUB_STARTUP_WINDOW_MS,
      launchResult: 'accepted',
      supportsInterrupt: false,
      interruptUnsupportedReason: STUB_INTERRUPT_REASON,
      label: '桩探针会话',
      displayName: 'StubProbe',
      runMode: { values: ['stub_mode'], default: 'stub_mode', descriptions: { stub_mode: '桩模式' } },
      deps: () => dep,
    },
    storage: {
      shape: {
        daoToLegacy: (row, base) => { note('storage.daoToLegacy'); return { ...base, stubModel: row.config?.model || 'stub-1' } },
        legacyToDao: (legacy) => { note('storage.legacyToDao'); return { name: legacy.name, config: { model: legacy.stubModel || '' }, metadata: {} } },
      },
    },
    sessionRegistry: {
      normalizeRuntime: (chat) => ({ stubField: chat.stubField || null }),
      shouldPersistPanelChat: () => true,
    },
    sessionIndex: {
      // 读取循环以无参调用（userDataDir 由注册项自己取，平台不注入）
      panelStateFile: (userDataDir) => {
        hooks.panelStateFile.push(userDataDir)
        return path.join(userDataDir || req('electron/userDataPath.js').getMindCraftUserDataDir(), 'stubprobe-panel-state.json')
      },
    },
    usage: {
      normalize: (usage, { toSafeInt }) => {
        note('usage.normalize')
        return { inputTokens: toSafeInt(usage.raw_in), outputTokens: toSafeInt(usage.raw_out), cacheReadTokens: 0, cacheCreationTokens: 0 }
      },
    },
    title: {
      extractTextFromRow: (row) => { note('title.extractTextFromRow'); return row.kind === 'stub-answer' ? String(row.text || '') : '' },
    },
    homeMetrics: {
      transcript: {
        root: () => path.join(tmp.home, 'stubprobe-metrics'),
        depth: 2,
        scanMode: 'tail',
        readUsageRow: (row) => {
          if (row.kind !== 'stub-usage') return null
          note('homeMetrics.readUsageRow')
          return { ts: row.timestamp, input: row.raw_in, output: row.raw_out, cacheRead: row.raw_read, cacheCreation: row.raw_create }
        },
      },
      trend: { includeCacheCreation: true },
      estimateCost: () => { note('homeMetrics.estimateCost'); return 0.5 },
    },
    importExport: {
      readRuntime: () => {
        note('importExport.readRuntime')
        return { apiKey: 'stub-runtime-key', baseUrl: 'https://stub.invalid', model: 'stub-runtime-model' }
      },
      writeRuntime: () => { note('importExport.writeRuntime') },
      buildRuntimeProvider: (readRuntime) => {
        note('importExport.buildRuntimeProvider')
        const runtime = readRuntime()
        return { name: 'StubProbe', key: runtime.apiKey, url: runtime.baseUrl, model: runtime.model }
      },
      toProviderSql: (provider, sortIndex, { includeSecrets = true, isActive = false } = {}) => {
        note('importExport.toProviderSql')
        return req('electron/db/export/providerSql.js').buildProviderInsertRow({
          appType: STUB.id,
          name: provider.name || 'StubProbe',
          settingsConfig: {
            key: includeSecrets ? provider.key || '' : '',
            url: provider.url || '',
            model: provider.model || '',
          },
          meta: { source: 'mindcraft' },
          sortIndex,
          isActive,
        })
      },
      fromProviderRow: ({ settings }) => {
        note('importExport.fromProviderRow')
        return { config: { key: String(settings.key || ''), url: String(settings.url || ''), model: String(settings.model || '') } }
      },
      toExistingConfig: provider => ({ key: provider.key || '', url: provider.url || '', model: provider.model || '' }),
      toRuntime: config => ({ apiKey: config.key || '', baseUrl: config.url || '', model: config.model || '' }),
      ccSwitchType: STUB.id,
    },
    setupHandlers: (ctx) => {
      hooks.setup.push(ctx)
      const { ipcMain } = require(electronModuleId())
      ipcMain.handle(channels.AGENT_QUERY, async (event, payload) => {
        dep.running.add(payload.sessionId)
        event?.sender?.send?.(channels.AGENT_DONE, { sessionId: payload.sessionId, provider: STUB.id })
        return { accepted: true, runId: `stub-run-${hooks.queries.length + 1}`, provider: STUB.id }
      })
      ipcMain.handle(channels.AGENT_ABORT, (_event, payload) => ({ ok: dep.running.delete(payload.sessionId) }))
      ipcMain.handle(channels.CHECK_ENVIRONMENT, () => ({ installed: isInstalled(), executablePath }))
      ipcMain.handle(channels.GET_EXECUTABLE_PATH, () => executablePath)
      ipcMain.handle(channels.ORCHESTRATE_ACTIVE_PROJECT, (_event, cwd) => ({ ok: true, cwd }))
      ipcMain.handle(channels.DELETE_SESSION, (_event, payload) => ({ ok: true, payload }))
    },
    resetRuntime: (reason) => { hooks.reset.push(reason); dep.running.clear() },
  })
  return {
    definition, channels, dep, hooks, ipcChannels, executablePath,
    install: () => { fs.mkdirSync(path.dirname(executablePath), { recursive: true }); fs.writeFileSync(executablePath, '') },
    uninstall: () => { try { fs.rmSync(path.dirname(executablePath), { recursive: true, force: true }) } catch (_) { /* 已不存在 */ } },
  }
}

function electronModuleId() {
  return require.resolve('electron', { paths: [path.join(ROOT, 'packages/agent/electron')] })
}

// 渲染端注册表定义（指南 3.1 R1）：与主进程注册项分属两个注册表，各自登记一次。
function createStubRendererDefinition(AgentDomain) {
  return {
    key: STUB.rendererKey,
    name: 'StubProbe',
    kind: 'coding-agent',
    iconClass: 'icon iconfont icon-stub-probe',
    description: 'T3 桩 provider',
    descriptionKey: 'agent.stubProbeDesc',
    routeAlias: STUB.rendererKey,
    transport: 'stream-json',
    sessionKeyPrefix: `${STUB.id}-session-`,
    settings: { keyNamespace: STUB.id, importExportOrder: 9 },
    orchestration: {
      shortName: '桩',
      canJump: true,
      defaultRunMode: 'stub_mode',
      activeProject: { api: 'stubprobeOrchestratorNoteActiveProject' },
      deleteSession: { api: 'stubprobeDeleteSession', argument: 'session', requiresFilePath: false },
    },
    runtime: { location: 'local', provider: STUB.id, defaultTransport: 'ipc' },
    capabilities: {
      projectWorkspace: true, tools: true, fileRead: true, fileWrite: true, shell: true, images: true,
      webSearch: false, approvals: false, remote: false, resumable: true, longRunning: false,
    },
    protocol: {
      commandVersion: 1, eventVersion: 1,
      domains: [AgentDomain.TURN_STARTED, AgentDomain.STREAM_ACTIVITY, AgentDomain.TURN_TERMINAL, AgentDomain.RUN_DONE],
    },
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 各探测组
// ═══════════════════════════════════════════════════════════════════════════
const GROUP_RUNNERS = {
  // ── IPC：通道组、preload 桥、生产入口 ──
  async ipc({ assert, req, check, state, transport, tmp }) {
    const stub = createStubProvider({ req, tmp })
    const bridge = req('preload/index.js').createAgentBridge(transport.renderer)
    const { ipcChannels, channels, hooks } = stub

    await check(P.h4, async () => {
      assert.equal(ipcChannels.getChannelGroup(STUB.id), channels, 'getChannelGroup 未取到桩的通道组')
      const entry = ipcChannels.getChannelGroups().find((group) => group.id === STUB.id)
      assert.ok(entry, 'getChannelGroups 里没有桩的组')
      assert.deepEqual(entry.bridges.map((declaration) => declaration.api).sort(),
        ['onStubprobeAgentDone', 'stubprobeAgentAbort', 'stubprobeAgentQuery', 'stubprobeCheckEnvironment',
          'stubprobeDeleteSession', 'stubprobeGetExecutablePath', 'stubprobeOrchestratorNoteActiveProject'].sort(),
        '桩声明的桥接方法与登记的不一致')
      assert.equal(entry.offApi, 'offStubprobeAgentListeners', "带 'on' 桥的组应自动生成 off<Provider>AgentListeners")
      for (const [key, name] of Object.entries(channels)) {
        assert.ok(name.startsWith(`${STUB.id}:`), `通道 ${key} 的名字不是 <provider>:<verb>-<noun>：${name}`)
        assert.ok(ipcChannels.ALL_CHANNELS.has(name), `通道 ${key}=${name} 未进入 ALL_CHANNELS`)
      }
    })

    await check(P.h5, async () => {
      for (const api of ['stubprobeAgentQuery', 'stubprobeCheckEnvironment', 'stubprobeGetExecutablePath', 'stubprobeDeleteSession']) {
        assert.equal(typeof bridge[api], 'function', `preload 桥没有 ${api}`)
      }
      assert.equal(typeof bridge.onStubprobeAgentDone, 'function', "preload 桥没有 'on' 桥 onStubprobeAgentDone")
      assert.equal(typeof bridge.offStubprobeAgentListeners, 'function', 'preload 桥没有自动生成的 offStubprobeAgentListeners')
      // invoke 桥确实打到桩的通道：handler 未注册时与 Electron 一致地报 "No handler registered"
      await assert.rejects(() => bridge.stubprobeAgentQuery({ prompt: 'x' }), /No handler registered/, 'invoke 桥没有打到桩的通道')
      transport.handlers.set(channels.AGENT_QUERY, async (_event, payload) => ({ echo: payload.prompt }))
      assert.deepEqual(await bridge.stubprobeAgentQuery({ prompt: '桥接探针' }), { echo: '桥接探针' })
      transport.handlers.delete(channels.AGENT_QUERY)
      // 'on' 桥：主进程推送 → 渲染端回调；返回退订函数；off* 清除该组全部监听
      const seen = []
      const off = bridge.onStubprobeAgentDone((data) => seen.push(data))
      assert.equal(typeof off, 'function', "'on' 桥应返回退订函数")
      transport.renderer.emit(channels.AGENT_DONE, { sessionId: 's1' })
      assert.deepEqual(seen, [{ sessionId: 's1' }], '主进程推送到桩的通道后，on 桥的回调没有收到')
      bridge.offStubprobeAgentListeners()
      transport.renderer.emit(channels.AGENT_DONE, { sessionId: 's2' })
      assert.deepEqual(seen, [{ sessionId: 's1' }], 'offStubprobeAgentListeners 之后不应再收到推送')
    })

    let entry
    await check(P.h6, async () => {
      entry = req('electron/index.js')
      const productionCtx = { onWorkspaceOpened() {}, isWorkspaceAuthorized: () => true, getParentWindow: () => null }
      entry.registerAgentIPCs(transport.ipcMain, productionCtx)
      assert.equal(hooks.setup.length, 1, '桩的 setupHandlers 应被 registerAgentIPCs 恰好调用一次')
      const received = hooks.setup[0]
      assert.deepEqual(Object.keys(received).sort(), Object.keys(productionCtx).sort(), 'setupHandlers 收到的 ctx 字段与生产入口传入的不一致')
      for (const name of Object.keys(productionCtx)) {
        assert.equal(received[name], productionCtx[name], `setupHandlers 收到的 ctx.${name} 不是生产入口传入的那个回调`)
      }
      const builtinSetup = state.builtin.filter(([kind]) => kind === 'setup').map(([, rel]) => rel)
      assert.deepEqual(builtinSetup, ['electron/claudeAgent.js', 'electron/codexAgent.js', 'electron/codebuddyAgent.js'],
        '内建三家的 setup 顺序应保持不变（桩排在它们之后，即注册顺序）')
      // 渲染端 → preload 桥 → mock ipcRenderer → ipcMain handler（桩注册的）
      assert.deepEqual(await bridge.stubprobeAgentQuery({ prompt: '经入口', sessionId: 'stubprobe-session-entry01' }),
        { accepted: true, runId: 'stub-run-1', provider: STUB.id })
      assert.deepEqual(await bridge.stubprobeCheckEnvironment(), { installed: false, executablePath: stub.executablePath })
      // 桩的 handler 经 event.sender.send 推送 AGENT_DONE → on 桥收到
      const seen = []
      bridge.onStubprobeAgentDone((data) => seen.push(data))
      await bridge.stubprobeAgentQuery({ prompt: '再来', sessionId: 'stubprobe-session-entry02' })
      assert.deepEqual(seen, [{ sessionId: 'stubprobe-session-entry02', provider: STUB.id }], '桩 handler 的推送没有经 on 桥到达渲染端回调')
    })

    await check(P.h6reset, async () => {
      const failures = entry.resetAllProviderRuntimes('t3-probe-exit')
      assert.deepEqual(hooks.reset, ['t3-probe-exit'], '桩的 resetRuntime 没有收到退出原因')
      assert.deepEqual(state.builtin.filter(([kind]) => kind === 'reset'), [
        ['reset', 'electron/claudeAgent.js', 't3-probe-exit'],
        ['reset', 'electron/codexAgent.js', 't3-probe-exit'],
        ['reset', 'electron/codebuddyAgent.js', 't3-probe-exit'],
      ], '内建三家的 reset 应各自被调用一次')
      assert.deepEqual(failures, [])
    })

    await check(P.h20, async () => {
      // 环境检测 handler 属于 provider 差异模块（消费共享 cliEnvironment / cliEnvironmentIpc）；
      // 平台派生的是通道与桥。
      assert.ok('CHECK_ENVIRONMENT' in channels, '通道组没有 CHECK_ENVIRONMENT')
      assert.ok('GET_EXECUTABLE_PATH' in channels, '通道组没有 GET_EXECUTABLE_PATH')
      assert.equal(await bridge.stubprobeGetExecutablePath(), stub.executablePath)
      assert.equal(stub.definition.environment.candidateNames.posix.join(), 'stubprobe')
    })
  },

  // ── 编排核心 ──
  async orchestrator({ assert, req, check, tmp }) {
    const stub = createStubProvider({ req, tmp })
    const orchestrator = req('electron/shared/orchestrator.js')
    const registry = req('electron/providers/index.js')
    const cwd = tmp.userData
    const ctx = { cwd, provider: STUB.id, commander: { provider: 'ui', chatKey: 'console' } }
    const textOf = (result) => JSON.parse(result.content[0].text)

    await check(P.h7table, async () => {
      assert.deepEqual([...orchestrator.PROVIDERS], registry.getProviders().filter((p) => p.orchestration).map((p) => p.id),
        'PROVIDERS 应等于带 orchestration 声明的注册项（按注册顺序）')
      const unknown = await orchestrator.dispatchOrchestratorTool('orchestrate_status', { provider: `${STUB.id}-nope` }, ctx)
      assert.equal(unknown.isError, true)
      assert.match(unknown.content[0].text, new RegExp(`^未知 provider .*（支持 .*${STUB.id}）$`), '未知 provider 的报错应列出桩')
    })

    await check(P.h7prefix, async () => {
      assert.equal(orchestrator._internal.inferProviderFromChatKey(`${STUB.id}-session-abc123`), STUB.id, '未按 sessionKeyPrefix 识别桩的会话')
      const created = orchestrator._internal.createChatKeyForOrchestration(STUB.id)
      assert.ok(created.startsWith('session-orch-stub-'), `编排新建的 chatKey 应带桩声明的 createPrefix：${created}`)
      assert.equal(orchestrator._internal.inferProviderFromChatKey(created), STUB.id, '未按 createPrefix 识别编排新建的会话')
      const defaultId = registry.getProviders().find((p) => p.orchestration?.default === true)?.id
      assert.equal(orchestrator._internal.inferProviderFromChatKey('session-plain'), defaultId, '无法识别的 chatKey 应回落到缺省 provider')
      assert.equal(orchestrator._internal.startupWindowMsOf(STUB.id), STUB_STARTUP_WINDOW_MS, '启动窗口应取桩声明的 startupWindowMs')
    })

    await check(P.h7schema, async () => {
      const specs = orchestrator._internal.buildToolSpecs()
      const withProvider = specs.filter((spec) => spec.inputSchema.provider)
      assert.ok(withProvider.length >= 5, '带 provider 参数的工具太少')
      for (const spec of withProvider) {
        assert.equal(spec.inputSchema.provider.safeParse(STUB.id).success, true, `${spec.name} 的 provider enum 不接受桩`)
        assert.equal(spec.inputSchema.provider.safeParse(`${STUB.id}-nope`).success, false, `${spec.name} 的 provider enum 不应接受任意字符串`)
        assert.ok(JSON.stringify(orchestrator._internal.toolSpecToJsonSchema(spec).properties.provider).includes(`"${STUB.id}"`),
          `${spec.name} 的 JSON Schema provider enum 不含桩`)
      }
      const send = specs.find((spec) => spec.name === 'orchestrate_send')
      assert.match(String(send.inputSchema.provider.description), new RegExp(`${STUB.id}=${'桩探针会话'}`), 'provider 参数说明应列出桩的 label')
      assert.match(String(send.inputSchema.run_mode.description), new RegExp(`仅 [^，]*${STUB.id}[^，]* provider，默认`), 'run_mode 参数说明应列出桩')
      assert.equal(send.inputSchema.run_mode.safeParse('stub_mode').success, true, 'run_mode enum 应含桩声明的取值')
      assert.match(send.description, new RegExp(`create（[^）]*${orchestrator.PROVIDERS.join('/')} 均支持`), 'send 的 create 说明应列出全部 provider')
    })

    await check(P.h7dispatch, async () => {
      stub.install()
      const listed = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', { provider: STUB.id }, ctx)
      assert.deepEqual(stub.hooks.listed, [cwd], 'list_sessions 没有调到桩的 listProjectSessions(cwd)')
      assert.equal(JSON.stringify(textOf(listed)), JSON.stringify({
        provider: STUB.id, cwd, project: path.basename(cwd), isCrossProject: false, count: 1,
        sessions: [{ title: '桩会话', chatKeyTail: 'n-aaaa11', running: false, resumeAllowed: true, updatedAt: 0, fileSizeBytes: 0 }],
      }))
      const sent = await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'aaaa11', prompt: '桩指令', run_mode: 'stub_mode' }, ctx)
      assert.equal(sent.isError, false, sent.content[0].text)
      assert.equal(textOf(sent).provider, STUB.id)
      const payload = stub.hooks.queries.at(-1)
      assert.equal(payload.prompt, '桩指令')
      assert.equal(payload.sessionId, 'stubprobe-session-aaaa11', 'send 应把桩会话的 chatKey 作为 sessionId 交给桩')
      assert.equal(payload.runMode, 'stub_mode', '桩声明了 runMode，run_mode 应透传给桩')
    })

    await check(P.h7launch, async () => {
      stub.uninstall()
      const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: '不存在的会话', prompt: 'x', create: true, run_mode: 'stub_mode' }, ctx)
      assert.equal(res.isError, true)
      assert.equal(res.content[0].text, `创建并发送失败：目标会话拒绝接收指令：cli_not_found — 桩的可执行文件不存在：${stub.executablePath}`)
      assert.equal(orchestrator._internal.programmaticLaunchFailed(STUB.id, { accepted: true }), null)
      assert.match(orchestrator._internal.programmaticLaunchFailed(STUB.id, { accepted: false, reason: 'session_already_running' }), /会话已在运行中/)
      stub.install()
    })

    await check(P.h7panel, async () => {
      stub.dep.running.clear()
      const sent = await orchestrator.dispatchOrchestratorPanelSend({ cwd, session: '面板任务', prompt: '面板下发', provider: STUB.id, runMode: 'stub_mode' })
      assert.equal(sent.isError, false, sent.content[0].text)
      const payload = JSON.parse(sent.content[0].text)
      assert.equal(payload.provider, STUB.id)
      assert.equal(payload.sent, true)
      const snapshot = await orchestrator.getOrchestratorPanelSnapshot(cwd)
      const row = snapshot.find((item) => item.provider === STUB.id)
      assert.ok(row, '面板快照里没有桩的目标行')
      assert.equal(row.title, '面板任务')
      assert.match(row.chatKey, /^session-orch-stub-/)
      stub.dep.running.add(row.chatKey)
      const stopped = await orchestrator.dispatchOrchestratorPanelStop({ cwd, session: row.chatKeyTail, provider: STUB.id })
      assert.equal(stopped.isError, false, stopped.content[0].text)
      assert.deepEqual(JSON.parse(stopped.content[0].text), { stopped: true, target: { title: '面板任务', chatKeyTail: row.chatKeyTail } })
      assert.deepEqual(stub.hooks.aborted, [row.chatKey], '面板停止没有调到桩的 abortSession')
    })

    await check(P.h7interrupt, async () => {
      stub.dep.running.add('stubprobe-session-aaaa11')
      const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'aaaa11', prompt: '插队', when_busy: 'interrupt', run_mode: 'stub_mode' }, ctx)
      assert.equal(res.isError, true)
      assert.deepEqual(JSON.parse(res.content[0].text).error, `${STUB.id} 不支持运行中插队（${STUB_INTERRUPT_REASON}）`,
        '不支持插队的报错应带桩声明的 interruptUnsupportedReason')
    })

    await check(P.h7runMode, async () => {
      // 不传 run_mode：目标 provider 收到的缺省值必须来自它自己的 runMode.default，
      // 不能沿用缺省 provider（claude）的 edit_automatically。
      stub.dep.running.clear()
      const before = stub.hooks.queries.length
      const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'aaaa11', prompt: '缺省 run_mode' }, ctx)
      assert.equal(result.isError, false, result.content[0].text)
      assert.equal(stub.hooks.queries.length, before + 1)
      assert.equal(stub.hooks.queries.at(-1).runMode, 'stub_mode')
    })
  },

  // ── 存储、会话库、会话索引、标题、用量 ──
  async storage({ assert, req, check, tmp }) {
    const stub = createStubProvider({ req, tmp })
    const { hooks } = stub

    await check(P.h8, async () => {
      const providerStorage = req('electron/db/providerStorage/index.js')
      const hitsBefore = hooks.hits.length
      const legacy = providerStorage.daoToLegacyProvider({ agentType: STUB.id, id: 'stub-row-1', name: '桩渠道', config: { model: 'm-9' }, metadata: {} })
      assert.deepEqual(hooks.hits.slice(hitsBefore), ['storage.daoToLegacy'], 'daoToLegacyProvider 没有分派到桩的 shape.daoToLegacy')
      assert.deepEqual(legacy, { id: 'stub-row-1', name: '桩渠道', key: '', url: '', stubModel: 'm-9' })
      const dao = providerStorage.legacyToDaoProvider({ id: 'stub-row-1', name: '桩渠道', stubModel: 'm-9' }, STUB.id)
      assert.deepEqual(hooks.hits.slice(hitsBefore), ['storage.daoToLegacy', 'storage.legacyToDao'], 'legacyToDaoProvider 没有分派到桩的 shape.legacyToDao')
      const { name, config, metadata } = dao
      assert.deepEqual({ name, config, metadata }, { name: '桩渠道', config: { model: 'm-9' }, metadata: {} })
    })

    await check(P.h9, async () => {
      const { VALID_AGENT_TYPES } = req('electron/db/schema.js')
      assert.ok(VALID_AGENT_TYPES.includes(STUB.id), 'VALID_AGENT_TYPES 不含桩')
      assert.deepEqual([...VALID_AGENT_TYPES].sort(), req('electron/providers/index.js').getProviderIds().sort(), 'VALID_AGENT_TYPES 应与主进程注册项集合一致')
    })

    await check(P.h12, async () => {
      const sessionIndex = req('electron/codehubSessionIndex.js')
      assert.equal(sessionIndex.__test__.toCodeHubAgentType(STUB.id), STUB.rendererKey, 'id 未映射到桩的渲染端 key')
      assert.equal(sessionIndex.__test__.toCodeHubAgentType('stub-probe'), STUB.rendererKey, '别名未映射到桩的渲染端 key')
      fs.writeFileSync(stub.definition.sessionIndex.panelStateFile(), JSON.stringify({
        projects: [{ id: 'sp1', cwd: 'D:/stub', chats: [{ id: 'c1', name: '桩聊天' }] }],
      }))
      hooks.panelStateFile.length = 0
      const { tabs, warnings } = await sessionIndex.loadCodehubSessionIndex()
      assert.deepEqual(warnings, [])
      assert.ok(hooks.panelStateFile.length >= 1, '读取循环没有调到桩的 sessionIndex.panelStateFile')
      assert.deepEqual(tabs.map((tab) => [tab.agentType, tab.id, tab.cwd]), [[STUB.rendererKey, `${STUB.rendererKey}:sp1`, 'D:/stub']])
    })

    await check(P.h14, async () => {
      const sessionRegistry = req('electron/sessionRegistry.js')
      const record = sessionRegistry.buildSessionRecordFromChat('stub-probe', { id: 'sp1' }, { sessionId: `${STUB.id}-session-abc`, name: '桩会话', stubField: 'kept' })
      assert.ok(record, '会话记录未生成')
      assert.equal(record.agent, STUB.id, '别名应归一为注册项 id')
      assert.equal(record.runtime.stubField, 'kept', 'runtime 归一没有走桩声明的 sessionRegistry.normalizeRuntime')
      assert.deepEqual(sessionRegistry.makeProviderKeys('stub-probe', { cliSessionId: 'c9' }), [`${STUB.id}:session:c9`], 'provider 键应按注册项 id 归一')
    })

    await check(P.h15, async () => {
      const { extractLastAssistantSummary } = req('electron/sessionTitleUtils.js')
      const filePath = path.join(tmp.userData, 'stub-title.jsonl')
      fs.writeFileSync(filePath, [
        { kind: 'stub-question', text: '问题' },
        { kind: 'stub-answer', text: '桩标题探针' },
      ].map((row) => JSON.stringify(row)).join('\n') + '\n')
      const hitsBefore = hooks.hits.length
      assert.equal(extractLastAssistantSummary(filePath, STUB.id), '桩标题探针', '标题提取没有走桩声明的 title.extractTextFromRow')
      assert.ok(hooks.hits.slice(hitsBefore).includes('title.extractTextFromRow'))
    })

    await check(P.h19, async () => {
      const { normalizeUsage } = req('electron/tokenMetrics/normalizer.js')
      assert.deepEqual(normalizeUsage({ provider: STUB.id, usage: { raw_in: 7, raw_out: 3 } }),
        { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0 }, '用量归一没有走桩声明的 usage.normalize')
      assert.ok(hooks.hits.includes('usage.normalize'))
    })
  },

  // ── 渲染端 ──
  async renderer({ assert, imp, read, check, req, transport, tmp }) {
    const builtinIds = req('electron/providers/index.js').getProviderIds()
    const stub = createStubProvider({ req, tmp })
    const bridge = req('preload/index.js').createAgentBridge(transport.renderer)
    const registry = await imp('src/registry/agentRegistry.js')
    const protocol = await imp('src/components/agentCommon/runtime/agentProtocol.mjs')
    const capabilities = await imp('src/components/agentCommon/runtime/providerCapabilities.mjs')
    const { AgentDomain } = await imp('src/components/agentCommon/runtime/agentProtocolConstants.mjs')
    const definition = createStubRendererDefinition(AgentDomain)
    // P2 阶段基线：antigravity 主进程已注册，渲染端 R1/R2 尚未接入。只豁免这一已知
    // 阶段差；桩与既有三家仍逐项严格对账，P2 接上后本过滤不影响全集合断言。
    const withoutPendingP2 = ids => ids.filter(id => id !== 'antigravity')
    assert.deepEqual(withoutPendingP2(registry.getRegisteredProviders()), withoutPendingP2(builtinIds), '注册前渲染端与主进程的 provider 集合应一致（antigravity P2 阶段基线除外）')

    await check(P.h1, async () => {
      registry.registerAgentDefinition(definition)
      assert.equal(registry.getAgent(STUB.rendererKey), definition, 'getAgent 未取到桩的定义')
      assert.deepEqual(withoutPendingP2(registry.getRegisteredProviders()), withoutPendingP2(req('electron/providers/index.js').getProviderIds()), '注册后渲染端与主进程的 provider 集合应一致（antigravity P2 阶段基线除外）')
      assert.deepEqual(registry.validateAllAgentDefinitions(), { valid: true, errors: [] }, '注册桩之后注册表校验失败')
    })

    await check(P.h3, async () => {
      const envelope = { version: 1, eventId: 'e1', timestamp: '2026-12-15T00:00:00.000Z', agent: STUB.rendererKey, domain: AgentDomain.RUN_DONE, chatKey: 'k' }
      // 只断言 agent 域：信封其它字段的校验不在本测试范围
      const errors = protocol.validateAgentEventEnvelope(envelope).errors ?? []
      assert.deepEqual(errors.filter((e) => /agent must be one of/.test(e)), [], '协议校验拒绝了桩的 agent')
      const rejected = protocol.validateAgentEventEnvelope({ ...envelope, agent: 'not-registered' })
      assert.match(rejected.errors.join('\n'), new RegExp(`agent must be one of .*${STUB.rendererKey}`), 'VALID_AGENTS 的报错清单应包含桩')
    })

    await check(P.h13, async () => {
      const notify = extractVueFunction(read('src/components/codeHub/SharedSettings.vue'), 'notifyProviderActivated')
      const events = []
      const dispatch = new Function('window', 'getRegisteredProviders', 'CustomEvent', `${notify}\nreturn notifyProviderActivated;`)(
        { dispatchEvent: (event) => { events.push(event) } },
        registry.getRegisteredProviders,
        class { constructor(type, options) { this.type = type; this.detail = options.detail } },
      )
      dispatch(STUB.id)
      assert.deepEqual(events.map((event) => [event.type, event.detail.agentType]), [['mindcraft-provider-activated', STUB.id]],
        '共享设置没有对桩派发 mindcraft-provider-activated')
      events.length = 0
      dispatch('not-registered')
      assert.deepEqual(events, [], '未注册的 provider 不应收到通知')
    })

    await check(P.h17, async () => {
      const { getProviderShortName, canJumpToProvider } = capabilities
      assert.equal(getProviderShortName(STUB.id), '桩', '面板标注没有取到桩声明的 shortName')
      assert.equal(canJumpToProvider(STUB.id), true, '跳转按钮没有取到桩声明的 canJump')
      // 真跑面板的 sendRow / deleteRow：从 SFC 的 script 里按 AST 取出函数源码
      const panel = read('src/components/agentCommon/OrchestratorPanel.vue')
      const sendRow = extractVueFunction(panel, 'sendRow')
      const deleteRow = extractVueFunction(panel, 'deleteRow')
      const sent = []
      const deleted = []
      const electronAPI = {
        orchestratorPanelSend: async (payload) => { sent.push(payload); return { content: [{ type: 'text', text: 'ok' }] } },
        orchestratorPanelDeleteSession: async (payload) => { deleted.push(['unregister', payload]); return { ok: true } },
        stubprobeDeleteSession: async (...args) => { deleted.push(['delete', ...args]); return { ok: true } },
      }
      const ref = (value) => ({ value })
      const refs = {
        drafts: ref({ 'stubprobe:stubprobe-session-abc123': ' 桩任务 ' }), sending: ref(new Set()), stopping: ref(new Set()),
        deleting: ref(new Set()), confirmDeleteKey: ref(null), dispatchKey: ref(null), rows: ref([]),
      }
      const state = new Function(
        'window', 'rowKey', 'drafts', 'sending', 'stopping', 'deleting', 'confirmDeleteKey', 'dispatchKey', 'rows', 'props',
        'getProviderRunMode', 'buildProviderSessionDeleteCall', 'showError', 'refresh', 'confirmDeleteTimer', 'setTimeout', 'clearTimeout',
        `${sendRow}\n${deleteRow}\nreturn { sendRow, deleteRow };`,
      )(
        { electronAPI }, (row) => row.provider + ':' + row.chatKey, refs.drafts, refs.sending, refs.stopping, refs.deleting,
        refs.confirmDeleteKey, refs.dispatchKey, refs.rows, { cwd: 'D:/stub' },
        capabilities.getProviderRunMode, capabilities.buildProviderSessionDeleteCall, (row, text) => { throw new Error(`showError: ${text}`) },
        () => {}, null, () => 0, () => {},
      )
      const row = { provider: STUB.id, chatKey: `${STUB.id}-session-abc123`, cwd: 'D:/stub', running: false }
      await state.sendRow(row)
      assert.deepEqual(sent, [{
        cwd: 'D:/stub', originCwd: 'D:/stub', session: `${STUB.id}-session-abc123`, prompt: '桩任务', provider: STUB.id, runMode: 'stub_mode',
      }], '面板派发应带上桩的 provider 与它声明的 defaultRunMode')
      await state.deleteRow(row) // 第一击：武装确认
      assert.deepEqual(deleted, [], '第一击不应删除')
      await state.deleteRow(row) // 第二击：执行
      assert.deepEqual(deleted, [
        ['delete', { chatKey: `${STUB.id}-session-abc123`, cliSessionId: 'abc123', filePath: undefined }],
        ['unregister', { provider: STUB.id, chatKey: `${STUB.id}-session-abc123` }],
      ], '删除链路应调到桩声明的 API，并按桩的 sessionKeyPrefix 剥出 cliSessionId')
    })

    await check(P.h18, async () => {
      const note = extractVueFunction(read('src/components/codeHub/index.vue'), 'noteActiveOrchestratorProject')
      const calls = []
      const electronAPI = new Proxy({}, { get: (_target, api) => (cwd) => { calls.push([api, cwd]); return Promise.resolve(true) } })
      const dispatch = new Function('window', 'indexRestored', 'getActiveProjectApi', `${note}\nreturn noteActiveOrchestratorProject;`)(
        { electronAPI }, { value: true }, capabilities.getActiveProjectApi,
      )
      dispatch({ agentType: STUB.rendererKey, cwd: 'D:/stub' })
      assert.deepEqual(calls, [['stubprobeOrchestratorNoteActiveProject', 'D:/stub']], '激活桩的标签没有向桩声明的 API 登记活动项目')
      assert.equal(typeof bridge.stubprobeOrchestratorNoteActiveProject, 'function', '登记指向的 preload 桥不存在')
    })
  },

  // ── 尚未由注册项派生的能力（如实报告，不放宽） ──
  async notYetDerived({ req, check, gap, transport, tmp, assert }) {
    const stub = createStubProvider({ req, tmp })
    const { hooks } = stub

    await check(P.h16, async () => {
      // H16：桩真实提供一份转录；平台必须调用注册项解析器并把结果并入今日 / 趋势。
      const homeMetrics = req('electron/homeMetrics.js')
      const root = stub.definition.homeMetrics.transcript.root()
      fs.mkdirSync(path.join(root, 'project'), { recursive: true })
      fs.writeFileSync(path.join(root, 'project', 'session.jsonl'), `${JSON.stringify({
        kind: 'stub-usage', timestamp: Date.now(), raw_in: 7, raw_out: 3, raw_read: 2, raw_create: 1,
      })}\n`)
      const hitsBefore = hooks.hits.length
      const stats = await homeMetrics.getTodayStats()
      assert.deepEqual(stats[STUB.id], {
        inputTokens: 7, outputTokens: 3, cacheReadTokens: 2, cacheCreationTokens: 1, costUsd: 0.5, sessionCount: 1,
      })
      assert.equal(stats.combined.inputTokens, 7)
      assert.equal(stats.combined.costUsd, 0.5)
      const hits = hooks.hits.slice(hitsBefore)
      assert.ok(hits.includes('homeMetrics.readUsageRow'), '平台没有调用桩的 readUsageRow')
      assert.ok(hits.includes('homeMetrics.estimateCost'), '平台没有调用桩的成本策略')
      const [trend] = await homeMetrics.getTokenTrend(1)
      assert.equal(trend[`${STUB.id}Input`], 7)
      assert.equal(trend[`${STUB.id}Output`], 3)
      assert.equal(trend[`${STUB.id}CacheRead`], 2)
      assert.equal(trend[`${STUB.id}CacheCreation`], 1)
      assert.equal(trend.totalInput, 7)
    })
    await check(P.h10, async () => {
      // H10：生产入口只遍历注册声明；真跑导出预览、SQL、导入预览、DB 提交与运行时写回。
      req('electron/claudeAgent.js').getClaudeProviderStorage = () => ({
        confGet: () => null,
        confSet: () => {},
        getMindCraftUserDataDir: () => tmp.userData,
        readRuntimeConfigFromUserSettingsFile: () => ({}),
      })
      req('electron/codexAgent.js').getCodexProviderStorage = () => ({
        readProviders: () => ({ providers: [], activeIdx: -1 }),
        readCodexConfigTomlRaw: () => '',
      })
      req('electron/index.js').registerAgentIPCs(transport.ipcMain, {})
      const channels = stub.ipcChannels.CORE_CHANNELS
      const preview = await transport.invokeHandler(channels.CONFIG_EXPORT_PREVIEW)
      assert.equal(preview.ok, true, preview.error)
      assert.equal(preview.counts[STUB.id], 1, '导出预览没有合成桩的运行时渠道')
      assert.ok(hooks.hits.includes('importExport.buildRuntimeProvider'), '导出预览没有走桩的运行时合成声明')

      const provider = { name: '桩渠道', key: 'stub-secret', url: 'https://stub.invalid/imported', model: 'stub-model' }
      const sql = req('electron/db/export/providerSql.js').buildProviderSqlExport({
        providerPayloads: { [STUB.id]: { providers: [provider], activeIdx: -1 } },
      })
      assert.ok(hooks.hits.includes('importExport.toProviderSql'), 'SQL 导出没有调用桩的 toProviderSql')
      const filePath = path.join(tmp.userData, 'stub-import.sql')
      fs.writeFileSync(filePath, sql)
      const importPreview = await transport.invokeHandler(channels.CONFIG_IMPORT_PREVIEW, { source: 'cc-switch', filePath })
      assert.equal(importPreview.ok, true, importPreview.warnings?.join('\n'))
      assert.equal(importPreview.summary[STUB.id], 1)
      const imported = importPreview.providers.find(item => item.agentType === STUB.id)
      assert.ok(imported, '导入预览没有按桩类型分组')
      const committed = await transport.invokeHandler(channels.CONFIG_IMPORT_COMMIT, {
        source: 'cc-switch', filePath, providers: [{ tempId: imported.tempId, action: 'add' }],
      })
      assert.equal(committed.ok, true, committed.warnings?.join('\n'))
      assert.equal(committed.details[STUB.id].imported, 1)
      assert.equal(committed.details[STUB.id].runtimeApplied, true)
      assert.ok(hooks.hits.includes('importExport.writeRuntime'), '导入提交没有调用桩的运行时写回声明')
      const db = await req('electron/db/index.js').getDb({ userDataDir: tmp.userData })
      const stored = req('electron/db/providerStorage/index.js').getProviders(db, STUB.id)
      assert.equal(stored.providers.length, 1, 'commitImport 后桩 provider 未落 SQLite')
    })
    await check(P.h11, async () => {
      // H11：ccSwitch 类型与字段映射均来自桩的注册声明。
      const { mapCcSwitchRow } = req('electron/db/import/ccSwitch.js')
      const mapped = mapCcSwitchRow({
        app_type: STUB.id,
        name: '桩渠道',
        settings_config: JSON.stringify({ key: 'stub-key', model: 'stub-model' }),
      })
      assert.equal(mapped.__skipped, undefined, mapped.reason)
      assert.equal(mapped.agentType, STUB.id)
      assert.deepEqual(mapped.config, { key: 'stub-key', url: '', model: 'stub-model' })
      assert.ok(hooks.hits.includes('importExport.fromProviderRow'), 'ccSwitch 没有调用桩的 fromProviderRow')
    })
  },
}

/** 从 .vue 的 script 块里按 AST 取出指定函数的源码（不靠花括号计数）。 */
function extractVueFunction(source, name) {
  const sfc = require('vue/compiler-sfc')
  const { descriptor, errors } = sfc.parse(source, { filename: `t3-${name}.vue` })
  if (errors && errors.length) throw new Error(`SFC parse errors: ${errors.map((e) => e.message).join('; ')}`)
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (!block) continue
    let found = null
    walkAst(sfc.babelParse(block.content, { sourceType: 'unambiguous', plugins: ['jsx'] }), [], (node) => {
      if (node.type === 'FunctionDeclaration' && node.id && node.id.name === name) found = node
    })
    if (found) return block.content.slice(found.start, found.end)
  }
  throw new Error(`SFC 里找不到函数 ${name}`)
}

// ── 入口分派（必须在全部声明之后）──
if (IS_PROBE) {
  runProbe(process.argv[process.argv.indexOf(PROBE_FLAG) + 1])
} else {
  runTests()
}
