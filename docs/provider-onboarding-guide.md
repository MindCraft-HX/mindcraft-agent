# Provider 接入指南（codeHub Agent 接入契约）

> Created: 2026-12-15
> Status: **Draft – 目标态**。对应 `docs/antigravity-provider-plan.md` 的阶段「P0.5 codeHub 底座平台化」。
> 每一项都标注现状：**已有**（今天就能这样用）或 **待建**（P0.5 交付）。P0.5 每落地一项，把对应状态改过来。
> 文中的工厂名与字段名是**建议命名**，以 P0.5 落地时的代码为准。

## 0. 这份指南回答什么

1. 一个 agent 接入 codeHub 需要提供什么（第 2–4 节）。
2. 哪些东西由平台自动派生，不需要手改平台文件（第 5 节）。
3. 怎么验证接全了（第 7 节）。
4. 什么不允许做（第 8 节）。

目标：**新增一个 provider 时，平台代码零改动，或只加一行注册。** 接入者只写两类东西——声明（配置）和差异模块（这个 agent 特有的协议与行为）。

## 1. 两类 provider

| 类型 | 特征 | 例子 | transport |
|---|---|---|---|
| SDK 型 | 通过官方 SDK 的双向控制面运行，MindCraft 消费 SDK 的类型化接口 | Claude Code | `sdk` |
| CLI 型 | MindCraft 自己持有子进程，解析它的输出 | CodeX、WorkBuddy（原 CodeBuddy）、Antigravity | `stream-json` 或 `acp` |

CLI 型的两种标准 transport：

- **stream-json**：spawn 子进程，逐行解析 JSONL。可以每轮一个进程（CodeX、WorkBuddy 现状），也可以长驻。
- **acp**：长驻子进程，stdio 上的 ndjson JSON-RPC，session 级生命周期（Antigravity）。

新 provider 默认按 CLI 型接入。

## 2. 接入清单总览

「平台派生」一栏：**自动**表示平台从注册项派生，接入者不用碰；**手动**表示接入者要提供一个文件或一行声明。

### 渲染端

| # | 项 | 提供什么 | 放哪 | 平台派生 | 现状 |
|---|---|---|---|---|---|
| R1 | 注册表定义 | 一条 `AGENT_DEFINITIONS` 条目 | `packages/agent/src/registry/agentRegistry.js` | 手动（一条） | 已有 |
| R2 | 组件映射 | 一条 `{ panel, settings }` | `packages/agent/src/registry/agentRegistryComponents.js` | 手动（一条） | 已有 |
| R3 | 面板 profile | 会话前缀、IPC 名、run mode 档位、能力开关 | `<provider>/panelProfile.mjs` | 手动（一个纯数据文件） | 待建 |
| R4 | 面板 | 消费共享壳的薄壳 | `<provider>/index.vue` | 待建的壳承接公共部分 | 待建 |
| R5 | 设置页 | 环境检测块用共享组件；只写差异块（鉴权、渠道、模型等） | `<provider>/components/APISetting.vue` | 环境检测块自动；差异块手动 | 待建 |
| R6 | tab adapter、history adapter | 参数化工厂各一行 | `<provider>/composables/use<Provider>Tabs.js`、`use<Provider>History.js` | 手动（两行） | 待建（现在是每家一个命名工厂） |
| R7 | i18n | 两种语言的词条 + 主进程词条 | `src/locales/zh-CN.json`、`en.json`、`packages/agent/electron/localeHelper.js` | 手动；有测试校验双语都存在 | 词条手动已有；校验待建 |
| R8 | 图标 | iconfont 类，且在 css 里有定义 | `src/assets*/iconfont*/iconfont.css` | 手动；有测试校验 | 校验待建 |

### 主进程

| # | 项 | 提供什么 | 放哪 | 平台派生 | 现状 |
|---|---|---|---|---|---|
| M1 | provider 注册项 | 一个对象，见 4.1 | `packages/agent/electron/providers/<provider>.js` | 手动（一处） | 待建 |
| M2 | 差异模块 | 环境探测配置、能力规则、transport、事件转换、历史读取、用量归一 | `packages/agent/electron/<provider>/` | 手动 | 各家已有，形态不一 |
| M3 | providerStorage shape | `normalize…` / `…ProviderStorageShape` / `to…Runtime` | `packages/agent/electron/db/providerStorage/<provider>Shape.js` | 手动（一个文件） | 已有（claude、codebuddy） |
| M4 | db 枚举 | `VALID_AGENT_TYPES` 加一项 | `packages/agent/electron/db/schema.js` | 待建：从注册项派生 | 硬编码列表 |
| M5 | 编排 dep | 注册项里的 `orchestration` 字段 | — | 自动 | 待建（现在每家手写注册与程序化入口） |
| M6 | 导入导出、ccSwitch | 注册项里的 `importExport` 钩子 | — | 自动 | 待建（现在每家贯穿全文手写分支） |
| M7 | 会话索引读取器 | 注册项里的 `sessionIndex` | — | 自动 | 待建（现在每家一个 try 块） |
| M8 | 首页用量解析器 | 注册项里的 `homeMetrics` | — | 自动 | 待建（现在三套累加器） |
| M9 | 标题提取 | 注册项里的 `title` | — | 自动 | 待建 |
| M10 | preload 桥 | 无，由通道组定义生成 | `packages/agent/preload/index.js` | 自动 | 待建（现在逐方法手写） |
| M11 | 生产入口挂载 | 无，启动时遍历注册项 | `packages/agent/electron/index.js`、根 `electron/main.js` | 自动 | 待建（现在逐家手写） |

### 差异模块的最低要求

| # | 要求 |
|---|---|
| D1 | 事件 schema 用真实录制的 fixture 做契约测试（沿用 codebuddy 的做法） |
| D2 | 事件转换的输出是归一事件（`assistant` / `item.*` / `turn.completed` / `system`），与现有渲染端同构 |
| D3 | 原始 token 字段只在主进程的归一模块里解释；渲染端不碰原始字段 |
| D4 | 密钥不落明文；进入 IPC 载荷与日志的错误文本先打码 |
| D5 | MindCraft 自有数据只放 `userData`；不写 provider 官方目录，不在官方 transcript 旁放 sidecar |
| D6 | run ownership：每个 run 有 `runId`，收尾有上限，旧 finalizer 不碰替换后的 run |
| D7 | 不确定的数字不伪造（token、进度、上下文占用） |

## 3. 渲染端声明

### 3.1 注册表定义（R1）

现有字段：`key`、`name`、`kind`、`iconClass`、`iconStyle`、`description`、`descriptionKey`、`routeAlias`、`runtime{location, provider, defaultTransport}`、`capabilities{11 个布尔}`、`protocol{commandVersion, eventVersion, domains}`。`validateAllAgentDefinitions()` 在契约测试里校验。

目标态新增（建议）：

| 字段 | 用途 |
|---|---|
| `transport` | `'sdk'` / `'stream-json'` / `'acp'`，面板壳据此选行为 |
| `sessionKeyPrefix` | 例如 `antigravity-session-`，会话注册表与编排器的前缀推断从这里取 |
| `orchestration.createInfix` | 编排新建会话的 chatKey 中缀 |
| `orchestration.legacyFallback` | 是否属于只在 claude / codex 之间回退的 legacy 池 |
| `settings.keyNamespace` | i18n key 的前缀，供双语校验测试定位 |

`capabilities` 现状没有任何运行时读取方（只有校验函数和一个契约测试）。目标态由面板壳读取：`images` 决定图片附件入口是否出现，`approvals` 决定权限卡片是否启用，`resumable` 决定续聊入口，等等。

### 3.2 组件映射（R2）

`agentRegistryComponents.js` 一条。面板用 `defineAsyncComponent`（体积大，避免拖入 SharedSettings 的 chunk），设置页用静态 import（SharedSettings 打开时要立即可用，async 会引发 `openSettings()` 竞态）。同级能力覆盖测试断言每个已注册 provider 的 `panel` 与 `settings` 都非空。

### 3.3 面板 profile（R3，CLI 型）

纯数据文件，建议形态：

```js
export default {
  provider: 'antigravity',
  sessionKeyPrefix: 'antigravity-session-',
  runtimeField: '_antigravityRuntimeState',
  ipc: { query: '…', abort: '…', done: '…', message: '…', metrics: '…', activeRuns: '…', ensureSession: '…' },
  runModes: [{ id: 'auto', labelKey: '…' }, { id: 'plan', labelKey: '…' }, { id: 'readonly', labelKey: '…' }],
  defaultRunMode: 'auto',
  capabilities: { images: true, approvals: false, plan: true, thought: true },
  i18nNamespace: 'antigravity',
  logTag: 'antigravity-stream',
}
```

### 3.4 设置页（R5）

环境检测 / 安装指引 / 路径 / 检查更新这一块用共享组件 `CliEnvironmentSetting`（待建），只传 IPC 名、安装命令、文案 key。其余块（鉴权、渠道、模型、默认模式）是 provider 差异，手写。

### 3.5 tab adapter 与 history adapter（R6）

目标态是参数化工厂各一行：

```js
createTabAdapter({ sessionPrefix: 'antigravity-session-', runtimeField: '_antigravityRuntimeState', abort: (id) => window.electronAPI.antigravityAgentAbort(id), defaults: { runMode: 'auto' } })
createHistoryAdapter({ loadState, saveState, saveStateSync, runtimeField })
```

现状是每家一个命名工厂（`createClaudeTabAdapter` / `createCodexTabAdapter` / `createCodebuddyTabAdapter`，history 同理），只差前缀和 IPC 名。

### 3.6 i18n（R7）

`src/locales/zh-CN.json` 与 `en.json` 必须同时有 key。主进程词条在 `packages/agent/electron/localeHelper.js` 的 `MSG` 表。校验测试（待建）会遍历注册表定义里的 `descriptionKey` 与面板 profile 引用的 key，两种语言缺一即失败。

### 3.7 图标（R8）

`iconClass` 里出现的每个类，都要在 `src/assets/iconfont/iconfont.css`、`src/assets/iconfont.css` 或 `src/assets/iconfont_floatwin/iconfont.css` 里有定义。校验测试（待建）做静态扫描。

## 4. 主进程声明

### 4.1 provider 注册项（M1）

参照 `packages/agent/electron/claude/orchestrator.js` 的 `registerOrchestratorProvider(provider, dep)` 模式，扩成覆盖整个平台的注册项。建议形态：

```js
registerCliProvider({
  id: 'antigravity',
  displayName: 'Antigravity',
  runtime: { confName: 'mindcraft-antigravity', executablePathKey: 'antigravityExecutablePath' },
  environment: {
    candidateNames: { win32: ['agy.exe', 'agy.cmd'], posix: ['agy'] },
    versionArgs: ['--version'],
  },
  capabilities: { probe: 'acpHelp', required: ['acp'] },
  channels: ANTIGRAVITY_CHANNELS,            // 通道组定义，preload 桥由它生成
  setupHandlers: (ctx) => { /* 注册 ipcMain.handle */ },
  resetRuntime: () => { /* 中止全部 run、清运行态 */ },
  orchestration: {
    legacyFallback: false,
    sessionKeyPrefix: 'antigravity-session-',
    createInfix: 'session-orch-ag-',
    startupWindowMs: 8000,
    deps: { listProjectSessions, runProgrammaticQuery, getRuntimeState, claimSession, abortSession, deleteSessionArtifacts, log },
  },
  storage: { shape: antigravityShape },
  importExport: { readRuntime, writeRuntime, toProviderSql, fromProviderRow, ccSwitchType: null },
  sessionIndex: { readPanelState },
  homeMetrics: { parseLines, scan },
  title: { extractSummary },
})
```

平台启动时遍历全部注册项：挂载 handler、生成 preload 桥、登记编排 dep、派生 db 枚举与 zod enum、汇总导入导出钩子。

### 4.2 差异模块（M2）

| 模块 | 职责 | 现状 |
|---|---|---|
| 环境探测配置 | 候选名、安装目录、版本参数；探测逻辑用共享 `cliEnvironment` | 探测逻辑各家一份，待收敛 |
| 能力规则 | `--help` 里必须出现的选项簇；解析用共享 `cliHelpParser` | 同上 |
| transport | stream-json 型用共享骨架 + 参数；ACP 型用共享 ACP 客户端 + 配置 | 待建 |
| 事件转换 | provider 原始事件 → 归一事件 | 各家已有 |
| 历史读取 | 官方 transcript 或 MindCraft 自持日志 → 归一事件；读取建在 `electron/shared/jsonlScan.js` 上 | 各家已有，建在整读文件上 |
| 用量归一 | provider 原始 usage → `{inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens}` | 各家已有 |

### 4.3 IPC 通道组（M10）

新 provider 的通道名用 `<provider>:<verb>-<noun>`（codebuddy 的约定）。既有两组（`claude-verb-noun`、`codex-verb-noun`）不改名——改名会破坏既有契约测试与 preload 的 fallback 字面量。通道组定义里带每个通道的桥接方式（`invoke` / `on` / `sendSync`），preload 桥据此生成。

### 4.4 providerStorage shape 与 db 枚举（M3、M4）

shape 文件导出 `normalize<Provider>…` 与 `to<Provider>Runtime`，`db/providerStorage/index.js` 的 `daoToLegacyProvider` / `legacyToDaoProvider` 按 agentType 分派。目标态由注册项的 `storage.shape` 登记，不再在 `index.js` 里手写分支；`VALID_AGENT_TYPES` 同理。

### 4.5 编排（M5）

dep 契约（`orchestrator.js` 的 JSDoc 现在漏了两项，这里补全）：

| 方法 | 必需 | 说明 |
|---|---|---|
| `listProjectSessions(cwd)` | 是 | 扫描摘要，含 `chatKey` / `title` / `cliSessionId` / `filePath` / `resumeAllowed` |
| `runProgrammaticQuery(payload)` | 是 | 程序化发起一轮 |
| `getRuntimeState(chatKey)` | 是 | `{ running, runId, resultReceived, model }` 或 `null` |
| `claimSession(chatKey, cliSessionId, filePath)` | 是 | `{ ok, error }` |
| `abortSession(chatKey)` | 否 | 返回 boolean |
| `log(event, data)` | 是 | 取证日志 |
| `deleteSessionArtifacts(filePath)` | 否 | 删除会话产物 |
| `peekRunRouting` | 否 | 仅 claude 使用 |

程序化派发的前置步骤（cwd 校验、ensure-session 物化、指令气泡、图片读取与超限提示、启动失败补发 `AGENT_DONE`）由共享样板完成，provider 只实现发起一轮的入口。

### 4.6 导入导出与 ccSwitch（M6）

注册项的 `importExport` 钩子提供：读运行时配置、写运行时配置、provider 行 ↔ SQL 的转换、ccSwitch 类型映射。`providerSql.js`、`systemExportIpc.js`、`systemImportIpc.js`、`ccSwitch.js`、`ImportConfig.vue`、`ExportConfirmDialog.vue` 改为遍历注册项。

### 4.7 会话索引、首页用量、标题提取（M7–M9）

`codehubSessionIndex.js`、`homeMetrics.js`、`sessionTitleUtils.js` 各自从注册项取回调，不再按 provider 名写分支。

## 5. 横向能力与接入点一览

这是「同级能力覆盖测试」的权威清单。新 provider 一注册，缺哪项测试直接报出来。

| # | 能力 | 接入点 | 声明方式（目标态） | 护航测试 |
|---|---|---|---|---|
| H1 | 注册表定义与校验 | `agentRegistry.js` | R1 | T2、T6 |
| H2 | 组件映射 | `agentRegistryComponents.js` | R2 | T2 |
| H3 | 协议域校验 | `agentProtocol.mjs` `VALID_AGENTS` | 从 R1 派生 | T2 |
| H4 | IPC 通道组 | `shared/ipcChannels.js` | M1 的 `channels` | T2、T4 |
| H5 | preload 桥 | `preload/index.js` | 由 `channels` 生成 | T2、T5 |
| H6 | 生产入口挂载（setup、reset、导出） | `electron/index.js`、根 `electron/main.js` | 自动 | T2、T3 |
| H7 | 编排器（provider 列表、回退、前缀表、新建中缀、zod enum、工具描述、dep） | `claude/orchestrator.js` | M1 的 `orchestration` | T2、T3 |
| H8 | providerStorage shape | `db/providerStorage/` | M1 的 `storage.shape` | T2 |
| H9 | db 枚举 | `db/schema.js` | 从 M1 派生 | T2 |
| H10 | 配置导入导出 | `ImportConfig.vue`、`ExportConfirmDialog.vue`、`systemExportIpc.js`、`systemImportIpc.js`、`providerSql.js` | M1 的 `importExport` | T2 |
| H11 | ccSwitch 映射 | `db/import/ccSwitch.js` | M1 的 `importExport.ccSwitchType` | T2 |
| H12 | 会话控制台统一索引 | `codehubSessionIndex.js` | M1 的 `sessionIndex` | T2 |
| H13 | 共享设置通知 | `codeHub/SharedSettings.vue` | 从 R1 派生（白名单取消） | T2 |
| H14 | 会话注册表的 provider 枚举与 chatKey 前缀 | `sessionRegistry.js` | 从 R1 的 `sessionKeyPrefix` 派生 | T2 |
| H15 | 标题提取 | `sessionTitleUtils.js` | M1 的 `title` | T2 |
| H16 | 首页用量 | `homeMetrics.js` | M1 的 `homeMetrics` | T2 |
| H17 | 编排面板标注与删除链路 | `agentCommon/OrchestratorPanel.vue` | 从 R1 派生 | T2 |
| H18 | 活动项目登记通道 | `codeHub/index.vue` | 从 R1 派生 | T2 |
| H19 | tokenMetrics normalizer | `electron/tokenMetrics/normalizer.js` | M1 的 usage 归一 | T2 |
| H20 | 环境检测、安装、路径、检查更新 | 设置页环境检测块 + `environmentIpc` | M1 的 `environment` | T2 |
| H21 | i18n（两种语言 + 主进程） | `src/locales/*.json`、`electron/localeHelper.js` | R7 | T2 |
| H22 | 图标资源 | `src/assets*/iconfont*/iconfont.css` | R8 | T2 |
| H23 | 测试登记 | `package.json` 的 `test` / `test:undef`、`tests/run-contract-tests.cjs` | 约定：测试文件名匹配 contract 模式 | 人工 |
| H24 | 文档 | 政策文档决策行、架构文档数据归属、本指南状态 | 人工 | 人工 |

清单来源：codebuddy 接入时的「同级补全项」5 项、`docs/codebuddy-provider-plan.md` A.9 冒烟清单的 #17–19，以及 2026-12-15 对 codebuddy 目录之外 34 个源码接线点的盘点（记录在 `docs/local/antigravity-eval/inventory.md` 第 D 节）。

## 6. 标准设施

落点只有两处：`packages/agent/src/components/agentCommon/**`（渲染端）与 `packages/agent/electron/shared/**`（主进程）。命名不带 provider 名。

| 设施 | 落点 | 替代的重复 | 现状 |
|---|---|---|---|
| `sessionRuntimeState`（`createSessionLifecycle({runtimeField})`） | `agentCommon/utils/` | 三家的会话运行态状态机 | **已有** |
| `jsonlScan`（有界内存 JSONL 行扫描） | `electron/shared/` | — | **已有**，新设施建在它上面 |
| `cliExecutor`、`shellPathHelper`、`localDerivedCache`、`createRuntimeConf` | `electron/shared/` | — | **已有** |
| `cliEnvironment`（路径探测 + 健康检查） | `electron/shared/` | `codex/environment.js`、`codebuddy/environment.js` | **已有**：WorkBuddy 已消费；Codex 待 P0.5f |
| `cliHelpParser`（选项簇解析 + 版本归一） | `electron/shared/` | 两份 `cliCapabilities.js` 的公共部分 | **已有**：WorkBuddy 已消费；Codex 待 P0.5f |
| `panelStateStore`（原子写 JSON） | `electron/shared/` | `codebuddy/panelState.js`、`sessionRegistry` 里未导出的 `writeJsonAtomic` | **已有**：WorkBuddy 已消费 |
| `secretMask` | `electron/shared/` | `codebuddy/secretMask.js` | **已有**：WorkBuddy 原路径保留兼容导出 |
| `cliEnvironmentIpc` | `electron/shared/` | 各 CLI provider 的主进程 `environmentIpc.js` | **已有**：WorkBuddy 已消费 |
| `CliEnvironmentSetting` | `agentCommon/components/` | 设置页环境检测块 | 待建（P0.5d） |
| `cliOrchestrationDeps`（dep 样板 + 程序化派发前置） | `electron/shared/` | 三家 agent 里各一份的程序化入口 | 待建 |
| `conversationLog`（MindCraft 自持会话日志） | `electron/shared/` | — | **已有**：追加、尾窗、截断及单测已交付，未接 provider |
| `jsonlHeadSummary`（头部摘要 + 缓存） | `electron/shared/` | `codebuddy/sessionScan.js` 的头读与 LRU | **已有**：WorkBuddy 已消费 |
| ACP 客户端 | `electron/shared/acp/` | — | 待建（Antigravity 需要） |
| stream-json transport 骨架 | `electron/shared/` | `codex/cliTransport.js`、`codebuddy/cliTransport.js` 的公共部分 | **已有**：WorkBuddy 已消费；Codex 待 P0.5f |
| `createAgentStreamComposable` | `agentCommon/composables/` | `useCodexAgentStream`、`useCodebuddyAgentStream` | 待建 |
| 历史水合对位 | `agentCommon/utils/` | `codebuddyHistoryHydration.mjs`、codeX 面板里的内联版 | 待建 |
| `ProjectTabs`、`HistorySidebar`、`MessageList` | `agentCommon/components/` | 现在只在 codeX 目录，codeBuddy 跨目录借用 | 待建（上提） |
| `CliAgentPanelShell` + profile | `agentCommon/components/` | `codeX/index.vue`、`codeBuddy/index.vue` 的公共部分 | 待建 |
| 参数化的 tab / history adapter 工厂 | `agentCommon/composables/` | 六个命名工厂 | 待建 |
| provider 注册项与通道组工厂 | `electron/providers/` | 四组手写字面量、逐方法 preload、逐家入口挂载 | 待建 |

## 7. 护航测试

| ID | 测试 | 断言什么 | 现状 |
|---|---|---|---|
| T1 | `provider-architecture-boundary` | `agentCommon/**`、`electron/shared/**`、`packages/agent/shared/**` 不 import 任何 provider 目录；provider 目录之间不互相 import；共享设施的文件名与导出名不含 provider 名 | **已有（基线模式）**：`tests/provider-architecture-boundary.test.mjs`。真 AST 解析（vue/compiler-sfc + @babel/parser），覆盖 .vue script 块与模板组件引用；断言「实际缺口 == 已知基线」，新缺口报错、缺口消除提示缩小基线。基线见第 12 节 |
| T2 | `provider-capability-matrix` | 对注册表里每个 provider，H1–H22 每项都有接入点；`descriptionKey` 与面板引用的 i18n key 两种语言都存在；图标类有定义 | **已有（基线模式）**：`tests/provider-capability-matrix.test.mjs`。优先行为断言（真加载模块、调用校验函数、mock ipcRenderer 执行 preload 桥）；生产入口挂载 H6 在覆盖内。基线见第 12 节 |
| T3 | `provider-stub-registration` | 在测试里注册一个桩 provider（假的可执行文件），断言 H4–H19 自动生效、平台文件没有被改动 | **不存在** |
| T4 | `ipc-channel-registry`（扩展） | 全部通道组都参与 preload / main 对等与去重扫描 | **已有**：P0.5a 起 alternation 覆盖 `CLAUDE\|CODEX\|CODEBUDDY\|CORE` 四组 |
| T5 | preload 桥 parity | 桥的方法与通道组一一对应，mock 与真实 preload 一致 | 部分已有 |
| T6 | `agent-registry-contract`（改写） | 从「恰好 3 个 agent」改为行为断言：每个注册项完整、可加载 | 已有，写死了数量 |
| T7 | fixture 契约 | 每个 provider 的事件转换用真实录制的 fixture 锁 schema | 已有（codebuddy 做法），保持 |
| — | `no-undef` 门禁 | 渲染端与主进程没有未定义引用 | 已有，路径要随新目录登记 |

「被收敛 provider 的既有测试文件零改动通过」是 P0.5 每一步的门禁。例外只有一种：断言里锁了手写分支**原文**的测试（例如 `shared-settings-provider-notification.test.mjs` 锁定白名单表达式、`agent-registry-contract` 断言恰好 3 个）。这类测试在表驱动化之后必然要改，改法是放宽为行为断言，逐个登记、单独提交，不算绕过。

T1/T2 的基线机制：两道测试都内置「已知缺口基线」，断言实际缺口集合与基线完全一致。新增缺口立即失败并报出位置；缺口被修掉同样失败，提示把基线同步缩小——基线只减不增，不会被人遗忘。`PROVIDER_GAP_REPORT=1 node --test tests/provider-architecture-boundary.test.mjs`（或 T2 文件名）可打印当前缺口清单用于对账。

## 8. 边界

- 共享模块不得 import 任何 provider 目录。
- provider 目录之间不得互相 import。需要共用的东西上提到 `agentCommon` 或 `electron/shared`。
- 不得在 provider 之间复制共享逻辑。
- 共享设施的文件名与导出名不带 provider 名。
- MindCraft 自有数据只放 `userData`；不写 provider 官方目录；不在官方 transcript 旁放 sidecar。
- `chatKey`、`cliSessionId`、`filePath` 是三层身份，不得混用。
- 渲染端不得解释 provider 的原始 token 字段；panel state 不得保存当前回合的 token。
- 不确定的数字不伪造。

## 9. 门禁与提交

- 每个收敛步骤独立提交，提交信息前缀 `refactor(agentCommon)`、`refactor(shared)`、`feat(platform)`、`feat(<provider>)`。
- 每一步都过：`npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e`。
- 被收敛 provider 的既有测试文件零改动通过（第 7 节的唯一例外除外）。
- 面板收敛后，在真实应用按 `docs/codebuddy-provider-plan.md` A.9 冒烟清单回归。
- 涉及行为保持的重构要做变异验证：撤掉重构后对应用例按预期失败。

## 10. 接入步骤

1. 确认是 SDK 型还是 CLI 型；CLI 型再确认 transport。
2. 写 M1 注册项与 M2 差异模块，用录制的 fixture 锁事件 schema（D1）。
3. 写 M3 shape；db 枚举由平台派生。
4. 写 R1 注册表定义、R2 组件映射、R3 面板 profile。
5. 写 R5 设置页差异块、R4 面板薄壳、R6 两个 adapter。
6. 补 R7 词条（两种语言 + 主进程）与 R8 图标。
7. 跑 T2，按报出的缺项补齐。
8. 跑 T3 确认平台文件没有改动。
9. 全量门禁 + 真实应用冒烟。
10. 更新第 11 节与本指南状态、政策文档决策行、架构文档数据归属。

## 11. 现状与差距

| 项 | 今天 | 目标态 | 交付阶段 |
|---|---|---|---|
| 接入契约 | 没有成文；接入点散落在 34 个源码文件里 | 本指南 | P0.5a |
| 主进程注册 | 逐家手写挂载、reset、导入导出注入 | 一处注册项 | P0.5c |
| 渲染端注册 | 注册表条目 + 组件映射，各一条 | 不变（已是表驱动） | — |
| IPC 通道 | 四组手写字面量，命名不一致 | 通道组工厂 | P0.5c |
| preload 桥 | 405 行逐方法手写 | 由通道组生成 | P0.5c |
| 编排器 | `PROVIDERS`、回退、前缀表、zod enum 硬编码 | 从注册项派生 | P0.5c |
| 横向能力 | 每项每家手写分支 | 遍历注册项 | P0.5c |
| 环境探测、help 解析、panel state、secretMask | 各家一份 | 共享设施 | P0.5b |
| 流式 composable、历史对位、面板壳、设置页环境检测块 | 各家一份；codeBuddy 跨目录借用 codeX | 共享设施 | P0.5d |
| 架构契约测试 | **已有（基线模式）**：T1，18 条跨 provider 引用 + 7 个命名缺口文件登记在基线 | T1 基线清零 | P0.5a 立测试，P0.5c/d 逐步清零 |
| 同级能力覆盖测试 | **已有（基线模式）**：T2，5 项能力缺口登记在基线 | T2 基线清零 | P0.5a 立测试，P0.5c/d 逐步清零 |
| 桩 provider 测试 | 不存在 | T3 | P0.5c |
| CodeBuddy | 自成一套，跨目录引用 codeX 10 个文件 | 消费标准设施 | P0.5e |
| Codex | 与 CodeBuddy 重复的 CLI 型骨架 | 消费标准设施（深度见方案文档） | P0.5f |
| Claude Code | SDK 型，自成一套 | 不动，纳入 T2 矩阵 | — |

## 12. 现状缺口登记表

P0.5a（2026-12-15）由 T1/T2 实测跑出并固化为测试基线。每项写明缺口内容、来源文件、计划清零阶段。
**基线只减不增**：修复任何一项后，对应测试会失败并提示同步缩小基线；新增缺口会立即报出。
对账命令：`PROVIDER_GAP_REPORT=1 node --test tests/provider-architecture-boundary.test.mjs tests/provider-capability-matrix.test.mjs`。

### 12.1 T1-a：共享目录 → provider 目录引用

现状为零，基线为空，必须保持为零。

### 12.2 T1-b：provider 目录互相 import（18 条 import 语句）

| # | 方向 | 来源文件：行 | 引用目标 | 清零阶段 |
|---|---|---|---|---|
| B1 | codex → claude | `packages/agent/electron/codexAgent.js:47` | `./claude/orchestrator`（编排核心目前住在 electron/claude/） | P0.5c（编排器上提为平台设施） |
| B2 | codebuddy → claude | `packages/agent/electron/codebuddyAgent.js:76` | 同上 | P0.5c |
| B3 | codex → claude | `packages/agent/src/components/codex/index.vue:295` | `claudeCode/components/ManagePlugins.vue` | P5（随「Claude 面板是否纳入壳」决策，方案 5.3 第 1/8 项） |
| B4 | codex → claude | `packages/agent/src/components/codex/index.vue:296` | `claudeCode/components/ManageSkills.vue` | P5 |
| B5 | codex → claude | `packages/agent/src/components/codex/components/messages/ToolMessageCard.vue:65` | `claudeCode/components/messages/tools/ToolAgent.vue` | P5 |
| B6–B13 | codebuddy → codex | `packages/agent/src/components/codeBuddy/index.vue:235,236,237,262,286,288,297,300` | codeX 的 `ProjectTabs.vue` / `HistorySidebar.vue` / `messages/MessageList.vue` / `queuedInputFlush.mjs` / `sessionRouting.mjs` / `toolNameMatchers.mjs` / `codexMetricsMerge.mjs` / `visibleUserMessages.mjs` | P0.5d（组件与 utils 上提 agentCommon） |
| B14–B15 | codebuddy → codex | `codeBuddy/composables/useCodebuddyAgentStream.js:5,6` | `sessionRouting.mjs`、`functionCallToolPreview.mjs` | P0.5d |
| B16 | codebuddy → codex | `codeBuddy/composables/useCodebuddyHistory.js:5` | `visibleUserMessages.mjs` | P0.5d |
| B17 | codebuddy → codex | `codeBuddy/utils/codebuddyHistoryEvents.mjs:1` | `functionCallToolPreview.mjs` | P0.5d |
| B18 | codebuddy → codex | `codeBuddy/utils/codebuddyHistoryHydration.mjs:1` | `visibleUserMessages.mjs` | P0.5d |

注：盘点记录（inventory.md）只列了渲染端 codeBuddy → codeX 的 10 个文件与 codeX → claudeCode 的 3 处；T1 实测新增发现主进程 B1/B2 两条（codexAgent / codebuddyAgent 反向 require claude 的编排器）。codeBuddy → codeX 涉及 10 个目标文件、13 条 import 语句（部分文件被多处引用）。

### 12.3 T1-c：共享设施命名带 provider 名（7 个文件）

| # | 文件 | 缺口 | 清零阶段 |
|---|---|---|---|
| N1 | `agentCommon/composables/tabProviderAdapter.mjs` | 导出名 `createClaudeTabAdapter` / `createCodexTabAdapter` / `createCodebuddyTabAdapter` | P0.5d（参数化工厂取代） |
| N2 | `agentCommon/composables/historyProviderAdapter.mjs` | 导出名 `createClaudeHistoryAdapter` / `createCodexHistoryAdapter` / `createCodebuddyHistoryAdapter` | P0.5d |
| N3 | `agentCommon/utils/codexEmptyDraft.cjs` / `.mjs` | 文件名带 codex；导出名 `isDefaultCodexDraftTitle` / `isMeaningfulCodexLocalDraft` / `isEmptyCodexLocalDraft` | P0.5d（随 codeX utils 上提一并改名） |
| N4 | `packages/agent/shared/providerModelGuard.cjs` / `.mjs` | 导出名 `CLAUDE_MODEL_TIERS` / `CODEX_MODEL_SLOT_FALLBACKS` / `buildCodexActiveModelSet` / `resolveClaudeSessionModel` / `resolveCodexSessionModel` | P0.5c（按注册项派生） |
| N5 | `packages/agent/shared/ipcChannels.js` | 导出名 `CLAUDE_CHANNELS` / `CODEX_CHANNELS` / `CODEBUDDY_CHANNELS`（每组一个命名导出的手写结构） | P0.5c 通道组工厂落地后保留既有常量名作兼容别名（改名破坏 preload fallback 与既有契约），届时重新评估 |

### 12.4 T2：能力覆盖缺口（5 项）

| # | provider | 能力项 | 缺口 | 清零阶段 |
|---|---|---|---|---|
| C1 | codeBuddy | H18 活动项目登记通道 | `CODEBUDDY_CHANNELS` 无 `ORCHESTRATE_ACTIVE_PROJECT`，preload 无 `codebuddyOrchestratorNoteActiveProject`，`codeHub/index.vue` 的 `noteActiveOrchestratorProject` 只认 claudeCode / codex。现状为有意设计（注释说明避免落到 codex 分支导致路由错登记） | P0.5c（表驱动化时统一决策是否给 codeBuddy 补登记通道） |
| C2–C5 | codex | H21 i18n | `codeX/components/HistorySidebar.vue:9,126` 引用 `agent.refreshList` / `agent.rename`，实际词条在 `chat.refreshList` / `chat.rename`（双语都错配，悬浮提示 fallback 显示 key 原文）。codeBuddy 跨目录借用同一组件，同样受影响，但缺口归属组件所在的 codex | P0.5d（组件上提时修 key） |

### 12.5 P0.5a 顺带修补的既有缺口（已清零）

| 项 | 内容 | 状态 |
|---|---|---|
| `CONTRACT_PATTERNS` 纳入 `codebuddy-*.test.*` | 27 个文件中 25 个净新增进 contract 模式（2 个原已被 session 模式覆盖） | 已修（提交 9e6fb90） |
| `ipc-channel-registry` 扫描全部通道组 | alternation 补 CODEBUDDY；扩展后无未注册硬错误，新增软警告均为 `webContents.send` 推送型通道（与既有 claude/codex 流式通道同口径） | 已修（提交 59ea9ee） |
| `agent.codeBuddyDesc` 双语词条 | 更名提交已补上，T2 实测双语都在 | 无需修 |
| `orchestrator.js` dep 契约 JSDoc | 补 `deleteSessionArtifacts`（三家均注入）与 `peekRunRouting`（仅 claude 注入） | 已修（提交 a313900） |

### 12.6 P0.5b 主进程设施缺口对账

| 项 | 清零状态 |
|---|---|
| `cliEnvironment`、`cliHelpParser`、`panelStateStore`、`secretMask`、`cliEnvironmentIpc` | **已清零**：共享设施落地，WorkBuddy 对应叶子模块改为消费，公开导出名保持不变 |
| `conversationLog`、`jsonlHeadSummary`、stream-json transport 骨架 | **已清零**：设施与单测落地；WorkBuddy 已消费后两者，`conversationLog` 本阶段不接 provider |
| T1/T2 测试基线 | **无需调整**：上述收敛不消除 12.2–12.4 已登记的跨 provider 引用、共享命名或横向能力缺口；对账未新增缺口 |
| WorkBuddy 行为保持 | **通过**：既有 27 个测试文件零改动，381 个用例全绿；8 个共享设施新测试文件覆盖参数化行为并完成变异验证 |
