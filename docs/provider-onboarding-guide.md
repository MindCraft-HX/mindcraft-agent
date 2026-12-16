# Provider 接入指南（codeHub Agent 接入契约）

> Created: 2026-12-15
> Status: **Draft – 现状与目标态混排**。对应 `docs/antigravity-provider-plan.md` 的阶段「P0.5 codeHub 底座平台化」。
> 每一项都标注现状：**已有**（今天就能这样用）或 **待建**（P0.5 交付）。P0.5 每落地一项，把对应状态改过来。
> 第 4 节（主进程声明）与第 5 节（横向能力）已按 P0.5c 的落地结果对齐并写明现状，字段名以 `packages/agent/electron/providers/*.js` 的代码为准；其余部分的工厂名与字段名仍是**建议命名**，以落地时的代码为准。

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

纯数据/薄逻辑声明文件，经 `createCliAgentPanelProfile()` 归一。完整可运行范例是 `codeBuddy/panelProfile.mjs`；Antigravity 的核心形状如下（`ipc` 填 **preload 方法名**，不是裸 channel 字符串）：

```js
export default createCliAgentPanelProfile({
  provider: 'antigravity',
  agentKey: 'antigravity',
  title: 'Antigravity',
  sessionPrefix: 'antigravity-session-',
  runtimeField: '_antigravityRuntimeState',
  logTag: 'antigravity',
  iconClass: 'agent-icon-antigravity',
  ipc: {
    agentQuery: 'antigravityAgentQuery', agentAbort: 'antigravityAgentAbort',
    onAgentMessage: 'onAntigravityAgentMessage', onAgentDone: 'onAntigravityAgentDone',
    onAgentMetrics: 'onAntigravityAgentMetrics', getActiveRuns: 'antigravityAgentActiveRuns',
    getSessionCapabilities: 'antigravityGetSessionCapabilities',
    setMode: 'antigravitySetMode', setModel: 'antigravitySetModel',
    setConfigOption: 'antigravitySetConfigOption',
    scanSessions: 'antigravityScanSessions', getSession: 'antigravityGetSession',
  },
  query: { runModeField: 'runMode', payloadLabel: 'antigravityAgentQuery' },
  runModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }],
  defaultRunMode: 'default',
  effort: { source: 'acp-runtime', configOption: 'thought_level', modelsOption: 'availableModels' },
  getEffortRuntime({ tab }) {
    // 薄逻辑：只从 tab 上的 ACP models/configOptions 计算，不提供静态兜底。
    return { options: deriveRuntimeThoughtLevels(tab?._sessionCapabilities, tab?.model) }
  },
  onRunModeChange({ tab, mode, invoke }) {
    return invoke('setMode', { sessionId: tab.sessionId, modeId: mode })
  },
  onEffortChange({ tab, effort, invoke }) {
    return invoke('setConfigOption', { sessionId: tab.sessionId, configId: 'thought_level', value: effort })
  },
  capabilities: { images: true, approvals: true, plan: true, thought: true },
  composables: { stream: useAgentStream, tabs: useTabs, history: useHistory },
  runtime: { /* createSessionLifecycle 的运行态钩子 */ },
  history: { /* 官方 transcript 转换、水合与持久化策略 */ },
  navigation: { jumpTargets: { claude: 'claudeCode', codex: 'codex' } },
})
```

设置页组件作为 `settingsComponent` 单独传给 `CliAgentPanelShell`，避免面板 profile 与设置页互相 import。`runModes` 可给每项声明 `labelKey/queryValue`；`onRunModeChange` / `onEffortChange` 是可选的 provider 运行时钩子，异步错误由钩子处理。`getEffortRuntime` 未返回档位时选择器为空，不猜测默认值。

**模式与 effort 必须各读各的声明**。`CliAgentPanelShell` 只负责渲染 profile 给出的档位、当前值与更新事件，不得在内置模板里放一份三家共用的 run mode / effort 列表，也不得用其它 provider 的缺省值兜底：

| provider | run mode / 权限档位声明 | thinking / effort 档位声明 |
|---|---|---|
| Claude Code | `edit_automatically` / `plan_mode` | 静态声明 `low` / `medium` / `high` / `xhigh` / `max`；`max` 用选项的 `models` 限制到实际支持的模型 |
| Codex | 不复用 Claude 的 run mode；独立声明 `sandboxModes: ['read-only', 'danger-full-access']` | `source: 'cli-version'`：基础档位为 `minimal` / `low` / `medium` / `high` / `xhigh`；`gatedOptions` 声明 `max` / `ultra` 与最低 CLI 版本，由该 provider 的能力证据放行，不得改由 Claude 的列表驱动 |
| WorkBuddy | `readonly` / `auto` | 已核实当前 CLI 无该能力：`effort: { source: 'none', options: [] }`，壳不渲染 effort 选择器 |
| Antigravity | `default` / `accept-edits` / `plan`，不展示 `auto` | **不写死**：`source: 'acp-runtime'`，从 `session/new` / `session/load` 与 `config_option_update` 的 `configOptions.thought_level` 和 `availableModels` 读取；模型切换后按当前模型重新计算可选值 |

`effort.source` 支持 `none / static / cli-version / acp-runtime`。`static` 的选项可用 `models` 做模型门控；`cli-version` 由 provider 注入 `supportsOption` 或 `supportedOptions`；`acp-runtime` 只消费 `getEffortRuntime()` 从 `session/new` / `session/load` 与 `config_option_update` 的 `configOptions.thought_level`、`availableModels` 派生的当前模型档位。

静态列表只描述该 provider 当前已支持的能力，新增模型导致能力变化时应改对应 provider 的声明或运行时解析，而不是改共享壳。ACP 数据未就绪时选择器显示加载态或禁用；空列表不猜测、不回退到 Codex / Claude 档位。运行态、profile 与主进程注册项的 `runMode.default` 要有单一映射关系，T2/T3 应断言各 provider 的档位集合互不被覆盖。

### 3.4 设置页（R5）

环境检测 / 安装指引 / 路径 / 检查更新这一块用共享组件 `CliEnvironmentSetting`（已有，WorkBuddy 已消费），传 `profile.settings.environment`（`resultKey`、CLI 显示名、preload IPC、双语 key、安装/更新开关）与确认对话框钩子；行为在 `useCliEnvironmentSetting`。其余块（鉴权、渠道、模型、默认模式）是 provider 差异，手写。Antigravity 保留反代端点 + key 主卡片、AI Studio key 可选卡片、订阅登录检测，以及模型 / `thought_level` / 三档模式；不引入 WorkBuddy 的应用内 OAuth 或渠道移植块。

### 3.5 tab adapter 与 history adapter（R6）

目标态是参数化工厂各一行：

```js
createTabAdapter({ sessionPrefix: 'antigravity-session-', abort: (id) => window.electronAPI.antigravityAgentAbort(id), defaults: { runMode: 'default' } })
createHistoryAdapter({ buildPanelState, normalizeMessages, applyProjects, loadState, saveState, saveStateSync, flushSkipsStreaming: true })
```

现状已有 `createTabAdapter` / `createHistoryAdapter` 通用工厂；六个旧命名工厂仅作为 `@deprecated` 兼容配置别名保留，WorkBuddy 两个 composable 已直接消费参数化工厂。history 工厂收敛保存冷却、异常边界、加载回退与结果通知，序列化和恢复策略仍按 provider 注入。

### 3.6 i18n（R7）

`src/locales/zh-CN.json` 与 `en.json` 必须同时有 key。主进程词条在 `packages/agent/electron/localeHelper.js` 的 `MSG` 表。校验测试（待建）会遍历注册表定义里的 `descriptionKey` 与面板 profile 引用的 key，两种语言缺一即失败。

### 3.7 图标（R8）

`iconClass` 里出现的每个类，都要在 `src/assets/iconfont/iconfont.css`、`src/assets/iconfont.css` 或 `src/assets/iconfont_floatwin/iconfont.css` 里有定义。校验测试（待建）做静态扫描。

## 4. 主进程声明

### 4.1 provider 注册项（M1）

**现状（P0.5c 已落地）**：每个 provider 一个注册项文件 `packages/agent/electron/providers/<id>.js`，参照其中的 `claude.js` / `codex.js` / `codebuddy.js`。注册项是纯数据加惰性 loader，加载期不触碰 Electron 与 agent 模块（组合根加载时可能跑在纯 Node 进程里）。已实现的字段：

```js
const { getChannelGroup } = require('../../shared/ipcChannels')
const { registerCliProvider } = require('./registry')      // registerProvider 的别名

registerCliProvider({
  id: 'antigravity',                       // 小写；文件名即 id
  rendererKey: 'antigravity',              // 渲染端注册表的 key（R1），会话索引据此映射
  displayName: 'Antigravity',
  aliases: ['agy'],                        // 可选；别名按小写归一解析
  runtime: { confName: 'mindcraft-antigravity', executablePathKey: 'antigravityExecutablePath' },
  environment: { candidateNames: { win32: ['agy.exe', 'agy.cmd'], posix: ['agy'] } },
  channels: getChannelGroup('antigravity'),            // 通道组在 ipcChannels.js 登记一行后取同一张表（4.3）
  sessionKeyPrefix: 'antigravity-session-',            // 顶层字段：会话库建键（H14）与编排前缀表（H7）同源
  orchestration: {                         // 见 4.5；编排核心只消费这些声明，不写 provider 分支
    legacyFallback: false,
    fallbackScope: 'all',                  // 缺省 'legacy'：指挥会话只在 legacy 回退池内回退
    createPrefix: 'session-orch-ag-',      // 编排新建会话的 chatKey 前缀
    startupWindowMs: 8000,
    launchResult: 'accepted',              // 'exitCode'（缺省）| 'ok' | 'accepted'：runProgrammaticQuery 的返回形状
    runMode: { values: ['default', 'accept-edits', 'plan'], default: 'default', descriptions: { /* 取值 → 说明 */ } },
    supportsInterrupt: false,
    interruptUnsupportedReason: '…',
    label: 'Antigravity 会话',             // 工具目录文案里的名称
    deps: () => dep,                       // 运行时 dep 的惰性来源，首次取用时校验契约（4.5）
  },
  storage: { shape: { daoToLegacy, legacyToDao } },                 // 见 4.4
  sessionRegistry: { normalizeRuntime, shouldPersistPanelChat },    // 可选
  sessionIndex: { panelStateFile },        // (userDataDir) => 路径；读取循环以无参调用，userDataDir 自己取（4.7）
  usage: { normalize, isNativeModel },     // normalize(usage, { model, toSafeInt }) => 归一四字段（H19）
  title: { extractTextFromRow },           // transcript 行 => assistant 文本（H15）
  homeMetrics: {                           // 首页用量（4.7 / H16）
    transcript: {
      root: () => transcriptRoot,           // 扫描根；惰性取值，测试可改 os.homedir()
      depth: 2,                            // 根目录下还能向下遍历几层
      scanMode: 'tail',                    // 独立请求行：尾部倒扫 + 新增字节
      isUsageCandidate: (buf, s, e) => true, // 可选字节预筛，只允许多解析、不允许漏解析
      readUsageRow: (row) => ({             // 非用量行返回 null；原始 usage 只在这里解释
        ts: row.timestamp, input: 0, output: 0, cacheRead: 0, cacheCreation: 0,
      }),
      // 累计用量等必须顺序解释的格式改用 scanMode:'forward'，并声明：
      // createAccumulator: ({ addToDate, formatDateLocal, hasUsageFields, createJsonlHeadSummary }) =>
      //   ({ pushParsed, result })             // result() 返回 { input, output, cacheRead, cacheCreation, dateMap, ... }
    },
    trend: { includeCacheCreation: true },  // 趋势行是否暴露 <id>CacheCreation
    estimateCost: (input, output, cacheRead, cacheCreation) => 0, // 不估算也显式声明返回 0
    // recentProject 可选：stateFiles / agentType / agentName / agentColor / projectName
  },
  setupHandlers: (ctx) => { /* 注册 ipcMain.handle；ctx = { onWorkspaceOpened, isWorkspaceAuthorized, getParentWindow } */ },
  resetRuntime: (reason) => { /* 中止全部 run、清运行态 */ },
})
```

注册项字段的消费现状与余项见第 12.7 节；`importExport`（4.6）已由 SQL、IPC、ccSwitch 与渲染端统一消费。

平台启动时遍历全部注册项（`electron/index.js` 的 `mountProviderHandlers`、`resetAllProviderRuntimes`）：挂载 handler、退出前回收运行态、派生 db 枚举（4.4）与编排的 provider 表 / 回退池 / 前缀表 / zod enum / 工具文案（4.5），并从注册项取会话索引、标题提取、用量归一的回调（4.7）。

**新增一个 CLI 型 provider 要写的全部东西**（T3 桩 provider 测试就是按这条流程验证的，见 `tests/provider-stub-registration.test.cjs`）：

1. 通道组：纯数据模块 `packages/agent/shared/channels/<id>.js`，导出条目对象；
2. `packages/agent/shared/ipcChannels.js`「额外通道组登记」处加一行（4.3）；
3. 注册项 `packages/agent/electron/providers/<id>.js`；
4. 组合根 `packages/agent/electron/providers/index.js` 加一行 `require('./<id>')`；
5. 渲染端注册表定义（第 3 节）与 provider 自己的差异模块（4.2）。

除第 2、4 步各一行登记外，平台文件零改动。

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

**现状（P0.5c 已落地）**：`defineChannelGroup(id, entries)` 生成通道名并携带桥接声明；`registerChannelGroup(id, group)` 登记后，`getChannelGroups()` 的条目带 `bridges` 与 `offApi`，preload 的 `createDeclaredBridges` 据此生成方法（`on` 桥返回退订函数，带 `on` 的组自动生成 `off<Provider>AgentListeners`）。新 provider 在 `ipcChannels.js` 末尾「额外通道组登记」处加一行：

```js
registerChannelGroup('antigravity', defineChannelGroup('antigravity', require('./channels/antigravity')))
```

两点注意：

- preload 与主进程是两个进程，各持一份 `ipcChannels` 实例。preload 桥只能看到 `ipcChannels.js` 里静态登记的组，所以这一行不能省；主进程注册项用 `getChannelGroup('<id>')` 取同一张表（对同一对象再次 `registerChannelGroup` 是幂等的）。
- 通道组模块须导出纯数据对象。登记行在 `ipcChannels.js` 初始化期间执行，模块若反过来从 `ipcChannels.js` 导入 `defineChannelGroup`，会形成加载环，应用启动即崩（T3 变异验证中实测）。`ipcChannels.js` 里现有的示例注释写的是旧写法，以本节为准。
- legacy 组需要补公开运行时配置桥时，可在登记时传 `{ apiConfigBridge: true }`。注册器按组 id 派生 `<id>GetApiConfig`，避免在 `preload/index.js` 或通道表新增一份 provider 硬编码；新 provider 仍应在条目里直接声明 `GET_API_CONFIG` 的 `api`。

既有三家的桥仍是 `preload/index.js` 里的手写兼容实现，尚未迁移到声明式（第 12.7 节）。

### 4.4 providerStorage shape 与 db 枚举（M3、M4）

shape 文件导出 `normalize<Provider>…` 与 `to<Provider>Runtime`，`db/providerStorage/index.js` 的 `daoToLegacyProvider` / `legacyToDaoProvider` 按 agentType 分派。目标态由注册项的 `storage.shape` 登记，不再在 `index.js` 里手写分支；`VALID_AGENT_TYPES` 同理。

**现状（P0.5c 已落地）**：`daoToLegacyProvider` / `legacyToDaoProvider` 按 agentType 取注册项的 `storage.shape`，没有登记 shape 时抛错；`VALID_AGENT_TYPES` 就是注册项 id 的集合，随后续登记增长。shape 文件（`db/providerStorage/<provider>Shape.js`）本身由各家注册项惰性引用。

### 4.5 编排（M5）

**现状（P0.5c 已落地）**：编排核心是 `packages/agent/electron/shared/orchestrator.js`（平台设施；`claude/orchestrator.js` 保留为 re-export 垫片）。provider 列表、legacy 回退池、chatKey 前缀表、新建前缀、启动窗口、返回形状、run_mode、interrupt 能力、工具目录文案与 zod enum 全部从注册项的 `orchestration` 声明派生（字段见 4.1），随后续登记实时增长。`docs/session-orchestration.md` 是完整契约。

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

dep 有两个来源：注册项的 `orchestration.deps: () => dep`（惰性，编排核心首次取用时校验上表的必需项——新 provider 用这个）；`registerOrchestratorProvider(provider, dep)`（内建三家仍由各 agent 在 setup 时调用，兼容路径）。

程序化派发的前置步骤（cwd 校验、ensure-session 物化、指令气泡、图片读取与超限提示、启动失败补发 `AGENT_DONE`）目标由共享样板完成，provider 只实现发起一轮的入口。**现状**：样板（`cliOrchestrationDeps`）尚未建，三家各有一份。

`run_mode` 缺省值按目标 provider 的 `runMode.default` 取值；目标未声明 `runMode` 时保持旧回退，取缺省 provider 的声明。T3 用声明自有档位与缺省值的桩 provider 做硬断言；内建三家的行为不变。

### 4.6 导入导出与 ccSwitch（M6）

注册项的 `importExport` 钩子声明：`createDeps()` / `adaptLegacyDeps()` 存储与运行时桥、`toProviderSql()` provider → SQL、`fromProviderRow()` + `ccSwitchType` SQL → provider、可选的运行时渠道合成与 `toRuntime()` 写回转换，以及计数、完整性检查和顺序声明。`providerSql.js`、`systemExportIpc.js`、`systemImportIpc.js`、`ccSwitch.js`、`ImportConfig.vue`、`ExportConfirmDialog.vue` 均遍历注册项；`electron/index.js` 同样遍历 `createDeps()` 注入共享 DB 与各 provider deps。

**现状（S2/S3 已清零）**：四家 SQL 与 DB 往返、脱敏、单引号转义、运行时写回保持原契约。CodeBuddy / Antigravity 的脱敏导入仍落 SQLite，但不会清空正在使用的运行时 key；CC Switch 激活标记只用于选择本次写回的渠道，不改变 MindCraft 的 activeIdx。旧 `build<Provider>ProviderInsert`、`<id>Count`、运行时辅助函数与计数 props 由动态兼容层保留。渲染端分组、计数和 `*WithCodebuddy` / `*WithAntigravity` 汇总 key 由 `getImportExportDefinitions()` 派生；基础两家数量不变时仍使用旧文案。T3 用桩 provider 真跑导出预览、SQL、导入预览、SQLite 提交与运行时写回，H10/H11 均为硬断言。

### 4.7 会话索引、首页用量、标题提取（M7–M9）

`codehubSessionIndex.js`、`homeMetrics.js`、`sessionTitleUtils.js` 各自从注册项取回调，不再按 provider 名写分支。

**现状**：三项的通用路径均已表驱动。会话索引遍历 `sessionIndex.panelStateFile()`（无参调用，userDataDir 由注册项自己取）；标题提取调用 `title.extractTextFromRow`。首页遍历 `homeMetrics`：扫描根 / 深度、`tail` 独立请求行或 `forward` 顺序累计、usage 解析、趋势 cacheCreation 字段与成本策略全部由注册项声明，今日按 provider id 命名的结果键、趋势 `<id>Input/Output/CacheRead[/CacheCreation]` 与合计键保持原契约；`recentProject` 可选声明最近项目的 panel-state 候选与展示信息。文件签名、尾部 / 增量扫描和 30 秒趋势缓存由平台共享实现，缓存命中只读。provider 专属的头部标题 / 会话元数据提取函数仍留在 `sessionTitleUtils.js`（12.7）。

## 5. 横向能力与接入点一览

这是「同级能力覆盖测试」的权威清单。新 provider 一注册，缺哪项测试直接报出来。

「声明方式」一列写的是**现状**（P0.5c 之后），不再是目标态；还没做到的用**粗体**标出并指向第 12.7 节。「护航测试」里的 T3 表示 T3 对该项有探测：已由注册项派生的做硬断言，未派生的登记为缺口。

| # | 能力 | 接入点 | 声明方式（现状） | 护航测试 |
|---|---|---|---|---|
| H1 | 注册表定义与校验 | `agentRegistry.js` | R1；`registerAgentDefinition()` 可在运行时追加 | T2、T3、T6 |
| H2 | 组件映射 | `agentRegistryComponents.js` | R2（每个 provider 自己的面板与设置页，不由注册项派生） | T2 |
| H3 | 协议域校验 | `agentProtocol.mjs` `VALID_AGENTS` | 从 R1 派生（`getAgentKeys()`，实时） | T2、T3 |
| H4 | IPC 通道组 | `shared/ipcChannels.js` | M1 的 `channels` + `ipcChannels.js` 一行登记（4.3） | T2、T3、T4 |
| H5 | preload 桥 | `preload/index.js` | 新 provider：由 `channels` 的桥接声明生成；既有三家：手写兼容桥，未迁移（12.7） | T2、T3、T5 |
| H6 | 生产入口挂载（setup、reset） | `electron/index.js`、根 `electron/main.js` | 自动（`mountProviderHandlers` / `resetAllProviderRuntimes`） | T2、T3 |
| H7 | 编排器（provider 列表、回退、前缀表、新建前缀、启动窗口、返回形状、run_mode、interrupt、zod enum、工具描述、dep） | `electron/shared/orchestrator.js` | 从 M1 的 `orchestration` 派生；dep 用 `orchestration.deps` 惰性提供；run_mode 缺省值取目标 provider 的声明 | T2、T3 |
| H8 | providerStorage shape | `db/providerStorage/` | M1 的 `storage.shape` | T2、T3 |
| H9 | db 枚举 | `db/schema.js` | 从 M1 派生 | T2、T3 |
| H10 | 配置导入导出 | `ImportConfig.vue`、`ExportConfirmDialog.vue`、`systemExportIpc.js`、`systemImportIpc.js`、`providerSql.js` | M1 的 `importExport`；SQL / IPC / deps / 渲染端分组与计数均从注册项派生，旧字段与旧函数名动态兼容 | T2、T3 |
| H11 | ccSwitch 映射 | `db/import/ccSwitch.js` | M1 的 `importExport.ccSwitchType` + `fromProviderRow` | T2、T3 |
| H12 | 会话控制台统一索引 | `codehubSessionIndex.js` | M1 的 `sessionIndex.panelStateFile` | T2、T3 |
| H13 | 共享设置通知 | `codeHub/SharedSettings.vue` | 从 R1 派生（白名单已取消）；残留一处 codex 图标字号特判（12.7） | T2、T3 |
| H14 | 会话注册表的 provider 枚举与 chatKey 前缀 | `sessionRegistry.js` | M1 的 `sessionKeyPrefix` 与别名；渲染端定义的同名字段供删除链路剥 `cliSessionId` | T2、T3 |
| H15 | 标题提取 | `sessionTitleUtils.js` | M1 的 `title.extractTextFromRow`（通用路径）；provider 专属的头部 / 元数据提取仍在平台文件（12.7） | T2、T3 |
| H16 | 首页用量 | `homeMetrics.js` | M1 的 `homeMetrics`（扫描根 / 转录解析 / 趋势字段 / 成本策略；可选 `recentProject`） | T2、T3 |
| H17 | 编排面板标注与删除链路 | `agentCommon/OrchestratorPanel.vue` | 从 R1 派生 | T2、T3 |
| H18 | 活动项目登记通道 | `codeHub/index.vue` | 从 R1 派生；残留无激活标签时缺省 agent 写死（12.7） | T2、T3 |
| H19 | tokenMetrics normalizer | `electron/tokenMetrics/normalizer.js` | M1 的 `usage.normalize` | T2、T3 |
| H20 | 环境检测、安装、路径、检查更新 | 设置页环境检测块 + `environmentIpc` | 通道与桥来自 M1 的 `channels`，候选名来自 `environment`；handler 是 provider 差异模块，消费共享 `cliEnvironment` / `cliEnvironmentIpc` | T2、T3 |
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
| `CliEnvironmentSetting` + `useCliEnvironmentSetting` | `agentCommon/components/`、`agentCommon/composables/` | 设置页环境检测块 | **已有**：消费共享 `cliEnvironmentIpc` 对应的 preload 桥；WorkBuddy 已切换，含行为测试 |
| `cliOrchestrationDeps`（dep 样板 + 程序化派发前置） | `electron/shared/` | 三家 agent 里各一份的程序化入口 | 待建 |
| `conversationLog`（MindCraft 自持会话日志） | `electron/shared/` | — | **已有**：追加、尾窗、截断及单测已交付，未接 provider |
| `jsonlHeadSummary`（头部摘要 + 缓存） | `electron/shared/` | `codebuddy/sessionScan.js` 的头读与 LRU | **已有**：WorkBuddy 已消费 |
| ACP 客户端 | `electron/shared/acp/` | — | 待建（Antigravity 需要） |
| stream-json transport 骨架 | `electron/shared/` | `codex/cliTransport.js`、`codebuddy/cliTransport.js` 的公共部分 | **已有**：WorkBuddy 已消费；Codex 待 P0.5f |
| `createAgentStreamComposable` | `agentCommon/composables/` | `useCodexAgentStream`、`useCodebuddyAgentStream` | **已有**：WorkBuddy 已消费；Codex 因 compact / metrics / 文件预览 / proxy 耦合本期保持原样，理由见 12.6 |
| 历史水合对位 | `agentCommon/utils/historyHydration.mjs` | `codebuddyHistoryHydration.mjs` | **已有**：按未接收标记与裁剪提示字段参数化，WorkBuddy 原路径保留兼容；Codex 分页挂载不同构，不强复用 |
| `ProjectTabs`、`HistorySidebar`、`MessageList` | `agentCommon/components/` | 原来只在 codeX 目录，codeBuddy 跨目录借用 | **已有（上提）**：消息依赖闭包一并上提，codeX 原路径兼容，WorkBuddy 已切换 |
| `CliAgentPanelShell` + `createCliAgentPanelProfile` | `agentCommon/components/` | `codeX/index.vue`、`codeBuddy/index.vue` 的公共部分 | **已有**：WorkBuddy 已切换为 32 行薄壳 + `panelProfile.mjs`；Codex 待 P0.5f，Antigravity 按 3.3 接入 |
| 参数化的 tab / history adapter 工厂 | `agentCommon/composables/` | 六个命名工厂 | **已有**：WorkBuddy 已直接消费参数化工厂；旧名仅为 `@deprecated` 配置别名 |
| provider 注册项与通道组工厂 | `electron/providers/` | 四组手写字面量、逐方法 preload、逐家入口挂载 | 待建 |

## 7. 护航测试

| ID | 测试 | 断言什么 | 现状 |
|---|---|---|---|
| T1 | `provider-architecture-boundary` | `agentCommon/**`、`electron/shared/**`、`packages/agent/shared/**` 不 import 任何 provider 目录；provider 目录之间不互相 import；共享设施的文件名与导出名不含 provider 名；`electron/providers/` 的注册项只引用自己 provider 的实现 | **已有（基线模式）**：`tests/provider-architecture-boundary.test.mjs`。真 AST 解析（vue/compiler-sfc + @babel/parser），覆盖 .vue script 块与模板组件引用；断言「实际缺口 == 已知基线」，新缺口报错、缺口消除提示缩小基线。基线见第 12 节（3 条跨 provider 引用 + 5 个命名缺口文件；`electron/providers/` 按设计以 provider 命名，登记为命名规则的豁免；`@deprecated` 兼容别名不作为有效共享 API 计缺口） |
| T2 | `provider-capability-matrix` | 对注册表里每个 provider，H1–H22 每项都有接入点；`descriptionKey` 与面板引用的 i18n key 两种语言都存在；图标类有定义 | **已有（基线模式）**：`tests/provider-capability-matrix.test.mjs`。优先行为断言（真加载模块、调用校验函数、mock ipcRenderer 执行 preload 桥、探针替换 agent 的 setup/reset 后经注册项调用）；Antigravity 的 H7 注册项 dep / H12 / H15 / H16 已清零，渲染端 R1 暂留 1 项 P2 阶段基线，见第 12.4 节。H10 已升级为注册声明 + SQL 回读行为断言，H16 已升级为注册声明行为断言，端到端桩解析由 T3 覆盖 |
| T3 | `provider-stub-registration` | 在测试里注册一个桩 provider（假的可执行文件），断言 H4–H19 自动生效、平台文件没有被改动 | **已有（基线模式）**：`tests/provider-stub-registration.test.cjs`。桩 provider（`stubprobe`，CLI 型，可执行文件不存在）只在独立子进程里注册，测试进程与其它测试文件读到的仍是内建注册项。两部分：**A** 全部能力探测均为硬断言，覆盖 H1、H3–H20 中已声明的平台能力（含 H10 的导出预览 / SQL / 导入预览 / SQLite 提交 / 运行时写回与 H11 的 ccSwitch 映射）；**B** 对 25 个平台文件做 AST 级静态扫描（含 .vue 模板表达式），14 个文件保持零字面量，11 个文件的剩余硬编码按处数与指纹登记为基线。未派生能力清单已清零；变异验证覆盖 SQL、ccSwitch 与运行时写回。基线见第 12.7 节 |
| T4 | `ipc-channel-registry`（扩展） | 全部通道组都参与 preload / main 对等与去重扫描 | **已有**：P0.5a 起 alternation 覆盖 `CLAUDE\|CODEX\|CODEBUDDY\|CORE` 四组 |
| T5 | preload 桥 parity | 桥的方法与通道组一一对应，mock 与真实 preload 一致 | 部分已有：新 provider 的声明式桥由 T3 的 H5 覆盖（通道组工厂与声明式桥另有单测 `provider-channel-groups`）；内建三家的手写桥未迁移 |
| T6 | `agent-registry-contract`（改写） | 从「恰好 3 个 agent」改为行为断言：每个注册项完整、可加载 | **已改写（P0.5c）**：断言注册表非空、key 唯一、`agentRegistryMap` 与定义同步，不再写死数量 |
| T7 | fixture 契约 | 每个 provider 的事件转换用真实录制的 fixture 锁 schema | 已有（codebuddy 做法），保持 |
| — | `no-undef` 门禁 | 渲染端与主进程没有未定义引用 | 已有，路径要随新目录登记 |

「被收敛 provider 的既有测试文件零改动通过」是 P0.5 每一步的门禁。例外只有一种：断言里锁了手写分支**原文**的测试（例如 `shared-settings-provider-notification.test.mjs` 锁定白名单表达式、`agent-registry-contract` 断言恰好 3 个）。这类测试在表驱动化之后必然要改，改法是放宽为行为断言，逐个登记、单独提交，不算绕过。

P0.5c 登记的契约升级（每个一处单独提交，提交信息注明「契约升级」）：`agent-registry-contract`（不再断言数量）、`shared-settings-provider-notification`（白名单表达式 → 真跑 `notifyProviderActivated`）、`orchestration-wiring-contract`（H17/H18、编排核心上提后的路径与 chatKey 前缀、插队报错文案 → 行为断言）、`provider-capability-matrix`（T2 矩阵改经注册表做行为断言）、`codehub-session-index-loader`、`workbench-workspace-access`，以及 `codebuddy-agent-resume`（按路径 stub 的编排器位置跟随模块上提，断言未动）。

P0.5d 的契约升级为单独提交 `0bef36f`：8 个模板 / i18n / 文件链接测试文件只把实现读取路径从 codeX 改到 agentCommon，模板、CSS、品牌默认值与 `agentKey` 行为断言未改；其余既有测试文件零改动。

T1/T2/T3 的基线机制：三道测试都内置「已知缺口基线」，断言实际缺口集合与基线完全一致。新增缺口立即失败并报出位置；缺口被修掉同样失败，提示把基线同步缩小——基线只减不增，不会被人遗忘。`PROVIDER_GAP_REPORT=1 node --test tests/provider-architecture-boundary.test.mjs tests/provider-capability-matrix.test.mjs tests/provider-stub-registration.test.cjs` 可打印当前缺口清单用于对账（T3 加 `=all` 时逐行列出全部硬编码）。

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
2. 写 M1 注册项（通道组模块、`ipcChannels.js` 一行登记、注册项、组合根一行，见 4.1）与 M2 差异模块，用录制的 fixture 锁事件 schema（D1）。
3. 写 M3 shape；db 枚举由平台派生。
4. 写 R1 注册表定义、R2 组件映射、R3 面板 profile。
5. 写 R5 设置页差异块、R4 面板薄壳、R6 两个 adapter。
6. 补 R7 词条（两种语言 + 主进程）与 R8 图标。
7. 跑 T2，按报出的缺项补齐。
8. 跑 T3：桩 provider 的各项能力探测应全绿。如果你为此改了平台文件，T3 的静态扫描会报出按 provider id 写死的分支（4.1 的两行登记除外）。
9. 全量门禁 + 真实应用冒烟。
10. 更新第 11 节与本指南状态、政策文档决策行、架构文档数据归属。

## 11. 现状与差距

| 项 | 今天 | 目标态 | 交付阶段 |
|---|---|---|---|
| 接入契约 | 没有成文；接入点散落在 34 个源码文件里 | 本指南 | P0.5a |
| 主进程注册 | **已有**：每个 provider 一个注册项（`electron/providers/<id>.js`），生产入口循环挂载、退出统一回收；导入导出 IPC 的 deps 也遍历注册项注入 | 一处注册项 | P0.5c；S2/S3 已收尾 |
| 渲染端注册 | 注册表条目 + 组件映射，各一条 | 不变（已是表驱动） | — |
| IPC 通道 | **已有**：通道组工厂 `defineChannelGroup` / `registerChannelGroup`，新 provider 一行登记；内建两组的历史命名保留（N5） | 通道组工厂 | P0.5c |
| preload 桥 | **新 provider 已由通道组生成**（声明式桥）；内建三家的手写兼容桥未迁移 | 由通道组生成 | P0.5c；余项待排期（12.7） |
| 编排器 | **已有**：编排核心上提为 `electron/shared/orchestrator.js`，provider 表、回退池、前缀表、新建前缀、启动窗口、返回形状、run_mode、interrupt、zod enum、工具描述全部从注册项派生；dep 可由注册项惰性提供 | 从注册项派生 | P0.5c |
| 横向能力 | **已派生**：生产入口、providerStorage、db 枚举、会话索引、会话库、标题提取通用路径、用量归一、共享设置通知、编排面板、活动项目登记、首页用量、配置导入导出、ccSwitch | 遍历注册项 | P0.5c；S2/S3 已收尾 |
| 环境探测、help 解析、panel state、secretMask | 各家一份 | 共享设施 | P0.5b |
| 流式 composable、历史对位、面板组件、adapter、面板壳与设置环境块 | **已有共享设施**：WorkBuddy 已全部消费；codeX 原路径保留兼容。Codex 流式内核与面板壳切换留 P0.5f | 共享设施 + provider profile | P0.5d 已完成；Codex 见 P0.5f |
| 架构契约测试 | **已有（基线模式）**：T1，3 条跨 provider 引用（B3–B5）+ 5 个命名缺口文件登记在基线；WorkBuddy → codeX 已清零，N1/N2 已清零，N3 旧兼容文件仍在；`electron/providers/` 登记为命名豁免并守住「注册项只引用自己 provider 的实现」 | T1 基线清零 | P0.5a 立测试，P0.5c/d 逐步清零 |
| 同级能力覆盖测试 | **已有（基线模式）**：T2，Antigravity 的 H7 / H12 / H15 / H16 已清零；渲染端 R1 暂留 1 项 P2 阶段基线。H10、H16 均已升级为注册声明行为断言 | P2 清零渲染端基线；其余既有缺口保持为零 | P0.5a 立测试，P0.5c/d 逐步清零；Antigravity P2/P3 收尾 |
| 桩 provider 测试 | **已有（基线模式）**：T3，能力探测全部为硬断言，未派生清单为 0；11 个平台文件的剩余硬编码登记在基线 | T3 基线清零 | P0.5c；S2/S3 已收尾 |
| CodeBuddy | 对 codeX 的跨目录引用已清零；`index.vue` 已为 32 行薄壳，panelProfile、参数化 adapters、共享环境设置块均已消费 | 消费标准设施；真实应用冒烟与主进程编排 dep 收尾 | P0.5e（部分完成） |
| Codex | 与 CodeBuddy 重复的 CLI 型骨架 | 消费标准设施（深度见方案文档） | P0.5f |
| Claude Code | SDK 型，自成一套 | 不动，纳入 T2 矩阵 | — |

## 12. 现状缺口登记表

P0.5a（2026-12-15）由 T1/T2 实测跑出并固化为测试基线；P0.5c（2026-12-15）按 T1/T2/T3 的实测结果对账。每项写明缺口内容、来源文件、计划清零阶段。
**基线只减不增**：修复任何一项后，对应测试会失败并提示同步缩小基线；新增缺口会立即报出。
对账命令：`PROVIDER_GAP_REPORT=1 node --test tests/provider-architecture-boundary.test.mjs tests/provider-capability-matrix.test.mjs tests/provider-stub-registration.test.cjs`。

### 12.1 T1-a：共享目录 → provider 目录引用

现状为零，基线为空，必须保持为零。

### 12.2 T1-b：provider 目录互相 import（3 条 import 语句）

| # | 方向 | 来源文件：行 | 引用目标 | 清零阶段 |
|---|---|---|---|---|
| B1 | codex → claude | `packages/agent/electron/codexAgent.js:47` | `./claude/orchestrator` | **已清零（P0.5c）**：编排核心上提为 `electron/shared/orchestrator.js`，codexAgent / codebuddyAgent 改引 shared 路径；`claude/orchestrator.js` 保留为 re-export 垫片 |
| B2 | codebuddy → claude | `packages/agent/electron/codebuddyAgent.js:76` | 同上 | **已清零（P0.5c）**，同上 |
| B3 | codex → claude | `packages/agent/src/components/codex/index.vue:296` | `claudeCode/components/ManagePlugins.vue` | P5（随「Claude 面板是否纳入壳」决策，方案 5.3 第 1/8 项） |
| B4 | codex → claude | `packages/agent/src/components/codex/index.vue:297` | `claudeCode/components/ManageSkills.vue` | P5 |
| B5 | codex → claude | `packages/agent/src/components/codex/components/messages/ToolMessageCard.vue:7` | `claudeCode/components/messages/tools/ToolAgent.vue` | P5；P0.5d 共享 ToolMessageCard 改为 `toolAgentComponent` 注入，codeX 兼容层保留这条原有跨目录引用 |
| B6–B13 | codebuddy → codex | `packages/agent/src/components/codeBuddy/index.vue:235,236,237,262,286,288,297,300` | codeX 的 `ProjectTabs.vue` / `HistorySidebar.vue` / `messages/MessageList.vue` / `queuedInputFlush.mjs` / `sessionRouting.mjs` / `toolNameMatchers.mjs` / `codexMetricsMerge.mjs` / `visibleUserMessages.mjs` | **已清零（P0.5d）**：组件、消息依赖闭包与 utils 上提 agentCommon，WorkBuddy 全部改引共享路径，codeX 原路径保留兼容 |
| B14–B15 | codebuddy → codex | `codeBuddy/composables/useCodebuddyAgentStream.js:5,6` | `sessionRouting.mjs`、`functionCallToolPreview.mjs` | **已清零（P0.5d）**：先改引共享 utils，随后流式 composable 改消费 `createAgentStreamComposable` |
| B16 | codebuddy → codex | `codeBuddy/composables/useCodebuddyHistory.js:5` | `visibleUserMessages.mjs` | **已清零（P0.5d）** |
| B17 | codebuddy → codex | `codeBuddy/utils/codebuddyHistoryEvents.mjs:1` | `functionCallToolPreview.mjs` | **已清零（P0.5d）** |
| B18 | codebuddy → codex | `codeBuddy/utils/codebuddyHistoryHydration.mjs:1` | `visibleUserMessages.mjs` | **已清零（P0.5d）**：历史水合整体上提为参数化工厂，原模块为 WorkBuddy 配置兼容层 |

注：盘点记录（inventory.md）只列了渲染端 codeBuddy → codeX 的 10 个文件与 codeX → claudeCode 的 3 处；T1 实测新增发现主进程 B1/B2 两条（codexAgent / codebuddyAgent 反向 require claude 的编排器）。P0.5c 清零 B1/B2，P0.5d 清零 B6–B18；当前基线只剩 B3–B5 三条 codex → claude 引用，WorkBuddy → codeX 为零。

### 12.3 T1-c：共享设施命名带 provider 名（5 个文件）

| # | 文件 | 缺口 | 清零阶段 |
|---|---|---|---|
| N1 | `agentCommon/composables/tabProviderAdapter.mjs` | 导出名 `createClaudeTabAdapter` / `createCodexTabAdapter` / `createCodebuddyTabAdapter` | **已清零（P0.5d）**：新增 `createTabAdapter`，旧名仅为 `@deprecated` 配置别名；T1 只对显式废弃别名豁免，新增有效 provider 导出仍报错 |
| N2 | `agentCommon/composables/historyProviderAdapter.mjs` | 导出名 `createClaudeHistoryAdapter` / `createCodexHistoryAdapter` / `createCodebuddyHistoryAdapter` | **已清零（P0.5d）**：新增 `createHistoryAdapter`，策略与 IPC 参数化，旧名仅为 `@deprecated` 配置别名 |
| N3 | `agentCommon/utils/codexEmptyDraft.cjs` / `.mjs` | 文件名带 codex；导出名 `isDefaultCodexDraftTitle` / `isMeaningfulCodexLocalDraft` / `isEmptyCodexLocalDraft` | **部分完成（P0.5d）**：通用 `localDraft.cjs/.mjs` 与通用导出名已落地，渲染端已切换，旧导出名标为 `@deprecated`；但主进程 `electron/providers/codex.js` 仍 require 旧 CJS 路径，本期禁止改主进程，因此两个旧文件保留，N3 文件名缺口未清零 |
| N4 | `packages/agent/shared/providerModelGuard.cjs` / `.mjs` | 导出名 `CLAUDE_MODEL_TIERS` / `CODEX_MODEL_SLOT_FALLBACKS` / `buildCodexActiveModelSet` / `resolveClaudeSessionModel` / `resolveCodexSessionModel` | **未清零**：原计划 P0.5c 按注册项派生，本轮未做，待排期 |
| N5 | `packages/agent/shared/ipcChannels.js` | 导出名 `CLAUDE_CHANNELS` / `CODEX_CHANNELS` / `CODEBUDDY_CHANNELS`（每组一个命名导出的手写结构） | P0.5c 通道组工厂落地后保留既有常量名作兼容别名（改名破坏 preload fallback 与既有契约），届时重新评估。**现状**：工厂已落地，三个常量名按本条保留；既有三组的通道名字面量另登记在 12.7 |

豁免（P0.5c 登记）：`packages/agent/electron/providers/` 的注册项按设计以 provider 命名（文件名即 id，见 4.1）。T1 把这个目录登记为命名规则（c 项）的豁免，并作为交换守住一条真实边界——注册项之间不互相引用，注册项只引用自己 provider 的实现。豁免只对这个目录生效：共享设施目录里出现以 provider 命名的文件仍由 c 项报出。

### 12.4 T2：能力覆盖缺口（1 项，P2 阶段基线）

| # | provider | 能力项 | 缺口 | 清零阶段 |
|---|---|---|---|---|
| C1 | codeBuddy | H18 活动项目登记通道 | **已解决（P0.5c）**：`codeHub/index.vue` 的 `noteActiveOrchestratorProject` 改为按渲染端注册表的 `orchestration.activeProject` 声明决定是否登记、登记到哪个 API；codeBuddy 在注册表定义里显式声明 `activeProject: false`（保持既有行为：不登记，避免错登记到别家路由）。T2 把「显式 false」视为已登记的设计决策，不再计为缺口。原缺口：`CODEBUDDY_CHANNELS` 无 `ORCHESTRATE_ACTIVE_PROJECT`，preload 无 `codebuddyOrchestratorNoteActiveProject`，`noteActiveOrchestratorProject` 只认 claudeCode / codex | 已解决 |
| C2–C5 | codex | H21 i18n | **已清零（P0.5d）**：HistorySidebar 改用双语已有的 `chat.refreshList` / `chat.rename`，组件随后上提 agentCommon；`history-sidebar-i18n.test.mjs` 在共享路径继续防回归，T2 既有基线为空 | 已解决（提交 41432f9） |
| C6 | antigravity | H1 渲染端注册 | 主进程 P1/P3 注册已生效，渲染端 R1/R2 与设置页尚未接入；T2 只登记 `(main) antigravity H1` 一项，T3 的渲染桩对账也只豁免这一已知阶段差。P3 负责的 H7（含注册项 dep）、H12、H15、H16 均已补齐并有行为覆盖，不计缺口 | **P2 清零**；接入渲染注册后必须删除该基线 |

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

**P0.5d 渲染端设施对账（第一部分，不含 CliAgentPanelShell）**

- 通用 utils、流式内核、历史水合、tab/history 工厂与面板组件均已落地；WorkBuddy 对 codeX 的 13 条 import 全部清零，codeX 原路径保留兼容。
- 流式工厂参数化运行态、工具 handler、系统消息扩展、done 绑定、错误文案与日志标签。Codex 的 compact / metrics / fileStat / 文件预览 / Chat-Completions proxy 副作用与 WorkBuddy 不同，且部分分支缺 characterization 覆盖，本期不强抽，`useCodexAgentStream.js` 保持原样。
- Codex 历史是分页窗口替换 + 分片挂载，没有 WorkBuddy 的用户轮次后缀对位、`disk_behind` 与流扣留回放；两者不同构，本期只上提 WorkBuddy 这份并按 UI 标记参数化。
- 变异验证覆盖 utils 回退引用、流式工厂断开、历史对位失效、deprecated 别名失效、i18n key 回退与 WorkBuddy 组件回退，均被对应测试准确报出。
- WorkBuddy + Codex 相关测试实跑 696 条，694 通过；剩余 2 条为重构前已复现的 `codex-apply-patch-preview.test.mjs` 失败（该文件不在常规两道测试门禁中），没有新增失败。组件模板聚焦套件 123/123。
- 全量门禁：npm test 1218 + 500 条通过（合计 1718，0 失败，1 跳过）；contract 185 个文件 1492/1492；build 通过。
- 提交：`cf94c8c`、`4d93c8a`、`bd897ab`、`d7f794b`、`41432f9`、`ff38d89`、`0bef36f`（8 个路径锁定型测试文件的契约升级）。

**P0.5d 渲染端设施对账（第二部分：面板壳、profile 与设置环境块，2026-12-16）**

- `CliAgentPanelShell` 持有项目/会话、滚动与消息列表、图片输入、排队发送、历史懒加载、编排跳转、运行态与 metrics；`createCliAgentPanelProfile` 声明身份、preload IPC、run mode、effort、能力、文案与差异钩子。WorkBuddy `index.vue` 从 2210 行降为 32 行，差异集中在 `panelProfile.mjs`；tab/history 实际调用已切到参数化工厂，旧命名别名不变。
- effort 支持 `none / static / cli-version / acp-runtime`，静态模型门控、CLI 版本门控与 ACP 运行时档位互不兜底。WorkBuddy 已核实只声明 `readonly / auto` 且无 effort；Antigravity 通过 `getEffortRuntime` 与 `onEffortChange` 接 ACP 运行时。
- `CliEnvironmentSetting` + `useCliEnvironmentSetting` 已落地并被 WorkBuddy `APISetting.vue` 消费；检测、路径、安装与更新走环境 profile 的 preload 桥，登录、渠道、模型、默认模式与渠道移植差异块保留。`cbCliNameNote` 仍在共享组件中按 profile 渲染，品牌护栏已同步升级并实跑通过。
- 既有测试仅做实现位置/接口契约升级：`92e22d1` 涉及 10 个文件，提交信息逐项登记；没有删除用例、skip 或降低行为预期。环境块品牌契约在同一 i18n 文件中继续按共享模板 + profile 实际值断言。
- 变异验证：移除排队实际发送后 `codebuddy-composer-runtime` 对应用例如期失败；移除路径保存 IPC 后 `cli-environment-setting` 对应用例如期失败，均自动恢复并复测通过。
- 受影响测试 731/731 通过（含 WorkBuddy、CodeX、共享面板与 T1；不含下述两个非本次范围项）。扩大口径 734 条为 731 通过、3 失败：2 条为重构前已有的 `codex-apply-patch-preview` 失败，1 条为 Antigravity P2 尚未注册渲染端的 T2 H1。T1 既有基线保持 3 条跨 provider 引用 + 5 个命名缺口文件，未新增；T2 不扩大基线，Antigravity H1 由 P2 清零。
- 提交：`d9a813f`（壳与 profile）、`92e22d1`（WorkBuddy 薄壳与契约升级）、`7feea7c`（设置环境块与运行时钩子）。

### 12.7 T3：未派生的能力与平台文件的剩余硬编码

由 T3（`tests/provider-stub-registration.test.cjs`，P0.5c 落地）注册桩 provider 后实测得出，2026-12-15 固化为基线。两类基线都只减不增：能力修掉后 T3 失败并提示把对应探测改成硬断言；平台文件的硬编码减少后 T3 失败并提示回填处数与指纹。

**尚未由注册项派生的能力（0 项）**

原 S2（H10 配置导入导出）已清零：四家注册项声明 SQL 转换、ccSwitch 还原、存储 / 运行时 deps、计数与运行时写回差异，平台 SQL / IPC / deps 与渲染端均遍历注册项；旧命名导出和旧 IPC 字段由动态兼容层保留。T3 桩 provider 已真跑导出预览、SQL、导入预览、SQLite 提交与运行时写回。原 S3（H11 ccSwitch 映射）已清零：`mapCcSwitchRow` 按 `ccSwitchType` 查找注册项并调用 `fromProviderRow`，T3 桩映射为硬断言。

原 S1（H16 首页用量）已清零：注册项 `homeMetrics` 成为扫描根、转录格式、usage 解析、趋势字段与成本策略的唯一声明处；平台遍历注册项完成尾部 / 顺序扫描与汇总，三家返回键和语义不变，真实桩转录已纳入 T3 硬断言，独立桩测试覆盖缓存命中零读盘。原 S4（H7 run_mode 缺省值）已清零：按目标 provider 的 `runMode.default` 取值，未声明时保持缺省 provider 回退；T3 桩用例已从未派生清单移为硬断言。

不在上表、但接入新 provider 时仍要自己写的（设计如此，不是缺口）：面板与设置页组件（H2）、环境检测 handler（H20 的 provider 侧，消费共享 `cliEnvironment` / `cliEnvironmentIpc`）、i18n 词条与图标（H21、H22）、程序化派发前置样板（`cliOrchestrationDeps` 待建，见 4.5）。

**平台文件里按 provider id 写死的代码（11 个文件）**

静态扫描对象是方案 2.4 / 3.1 列出的 25 个平台文件。14 个保持零字面量：`electron/providers/index.js`、`claude/orchestrator.js`、`codehubSessionIndex.js`、`homeMetrics.js`、`sessionRegistry.js`、`db/providerStorage/index.js`、`db/export/providerSql.js`、`db/export/systemExportIpc.js`、`db/import/systemImportIpc.js`、`db/import/ccSwitch.js`、`OrchestratorPanel.vue`、`providerCapabilities.mjs`、`agentProtocol.mjs`、`ExportConfirmDialog.vue`。其余 11 个的剩余硬编码登记如下（处数为 2026-12-16 S2/S3 表驱动化后实测，合计 800 处；实时数字以对账命令为准）：

| 文件 | 处数 | 剩余内容 | 清零阶段 |
|---|---|---|---|
| `packages/agent/preload/index.js` | 464 | 内建三家的手写兼容桥（逐方法）与 ipcChannels 加载失败时的 fallback 字面量；声明式桥已可用，既有三家尚未迁移 | 待排期（建议 P0.5g） |
| `packages/agent/shared/ipcChannels.js` | 277 | 内建三组通道的既有字面量与常量名（N5：不改名）。Antigravity 标准声明新增 3 处派生符号（P3 契约升级，不是放宽扫描）；新 provider 走 `defineChannelGroup` + 一行登记，不受影响 | N5：保留，统一验收后再评估 |
| `packages/agent/src/components/agentCommon/components/ImportConfig.vue` | 2 | 仅保留既有主题 store 的 Claude 命名；导入导出分组、计数与汇总已由渲染端注册表派生 | 主题 store 命名随 P5 统一评估 |
| `packages/agent/electron/index.js` | 9 | 单家 reset 的兼容导出（新 provider 不需要加）；导入导出 deps 已由注册项遍历注入 | 兼容导出随调用方迁移后删除（P0.5g） |
| `packages/agent/electron/sessionTitleUtils.js` | 20 | provider 专属的头部标题 / 会话元数据提取（`extractClaudeSessionTitle`、`extractCodexSessionSummary`、codex subagent 线程判定）；通用路径已表驱动 | P0.5f（Codex 收敛）/ P5（Claude） |
| `packages/agent/electron/tokenMetrics/normalizer.js` | 12 | 按 provider 命名的兼容导出（`normalizeClaudeUsage` / `normalizeCodexUsage` / `normalizeClaudeUsageForUi` / `isNativeClaudeModel`） | P0.5g（消费方迁移后删除） |
| `electron/main.js` | 6 | Claude / Codex 独立窗口的打开入口。WorkBuddy 接入时没有同类入口，不是新 provider 的必改项；退出回收已改走 `resetAllProviderRuntimes` | P5（随「Claude 面板是否纳入壳」决策） |
| `packages/agent/src/components/codeHub/index.vue` | 5 | 无激活标签时缺省 agent 写死 `'claudeCode'`（渲染端注册表没有缺省 provider 声明）；主题 store 以 Claude 命名（不是 provider 分支） | 缺省 agent：P0.5d；主题 store 命名：P5 |
| `packages/agent/electron/shared/orchestrator.js` | 3 | 兼容别名 `initOrchestrator(dep)`（P0 时代的 claude 单 provider 注入）与 `CODEBUDDY_DISPATCH_STARTUP_WINDOW_MS`（既有用例按此名取值） | P0.5g（调用方与用例迁移后删除） |
| `packages/agent/src/components/codeHub/SharedSettings.vue` | 1 | 设置页 tab 图标字号对 codex 的特判；注册表定义里已有 `iconStyle.fontSize`，属冗余 | P0.5d（随设置页收敛删除特判） |
| `packages/agent/electron/db/schema.js` | 1 | `chat_threads.provider` 建表缺省值 `DEFAULT 'claude'`（历史表 DDL；`VALID_AGENT_TYPES` 已由注册项派生） | 不单独处理；随 db 侧下次 schema 变更评估 |

豁免三类（扫描不报，理由写在测试文件头）：模块路径字符串（import / require / export-from）、注释、通道组登记行里的 provider id（`registerChannelGroup` / `defineChannelGroup` 的第一个参数，即新 provider 在 `ipcChannels.js` 里加的那一行）。
