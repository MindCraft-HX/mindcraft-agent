# Antigravity Provider 集成开发方案（开发前评估）

> Created: 2026-12-15
> Status: **Draft – 评估中，待 P0 实测**
> 参照政策: `docs/provider-runtime-dependency-policy.md`
> 接入契约: `docs/provider-onboarding-guide.md`（目标态，随 P0.5 落地）
> 估算基准: `docs/codebuddy-provider-plan.md`（P0 → 独立验收，77 提交 / 20,861 行 / 6 个日历日）
> P0 实测: 已另行派发（会话「Antigravity P0实测」），产出 `docs/local/antigravity-p0/report.md`；本文附录 A 只保留计划清单
> 盘点原始记录: `docs/local/antigravity-eval/inventory.md`（不入库）
> 分支: `feature/codehub-expansion`。WorkBuddy（原 CodeBuddy）更名与 Antigravity 在同一分支开发，统一验收后合回 `develop`

## 标注约定

| 标注 | 含义 |
|---|---|
| 【文档】 | 来自官方文档，附录 C 给出页面 URL（2026-12-15 抓取） |
| 【实测】 | 本机或仓库实测（2026-12-15；含用户提供的实测事实，注明来源） |
| 【盘点】 | 2026-12-15 的只读盘点，原始记录在 `docs/local/antigravity-eval/inventory.md` |
| 【非官方】 | 第三方集成包 readme 或 issue，仅作旁证 |
| 【推断】 | 本文的推断，**未经实测，不作为结论** |
| 【待P0】 | 必须 P0 实测后才能定稿 |

> 工作树在撰写期间处于 develop 合并与品牌更名进行中，行号是观察值，结构以合并后的代码为准。

## 0. 结论摘要

### 0.1 定位

本次不是「再接一个 provider」，而是**先把 codeHub 做成扎实的多 Agent 底座，再基于底座接入 provider**。已开发的 WorkBuddy（原 CodeBuddy）收敛到底座上，Antigravity 是首个按标准设施接入的 provider。

### 0.2 「底座够扎实」的可验证定义

| # | 标准 | 怎么验证 | 交付 |
|---|---|---|---|
| 1 | **接入契约成文**。`docs/provider-onboarding-guide.md` 列出一个 agent 接入 codeHub 需要提供的全部声明与差异模块 | 覆盖测试的权威清单（指南第 5 节 H1–H24）逐项可定位到接入点 | P0.5a |
| 2 | **声明式注册**。新增一个 CLI 型 provider 时，平台文件零改动，或只加一行注册 | 桩 provider 测试：注册一个假 provider，断言全部横向能力自动出现 | P0.5c |
| 3 | **标准设施 provider 无关**。落在 `agentCommon/**` 与 `packages/agent/electron/shared/**`，命名不带 provider | 静态扫描：共享模块不 import provider 目录；provider 目录之间不互相 import | P0.5a 立测试，P0.5d 清零 |
| 4 | **既有实现收敛**。WorkBuddy 必须收敛；Codex 的 CLI 型骨架收敛；Claude 不破坏 | 被收敛 provider 的既有测试文件零改动通过 | P0.5e、P0.5f |
| 5 | **同级能力有覆盖**。每个已注册 provider 在每项横向能力里都有接入点 | 矩阵测试：缺哪项直接报出来 | P0.5a |
| 6 | **门禁与可回退**。每个收敛步骤独立提交 | 全量四道门禁 + 变异验证 + 真实应用冒烟 | 全程 |

### 0.3 收敛清单

**A. 新建标准设施（13 项）**：`cliEnvironment`、`cliHelpParser`、`panelStateStore`、`secretMask`、`cliEnvironmentIpc` + `CliEnvironmentSetting`、`cliOrchestrationDeps`、`conversationLog`、`jsonlHeadSummary`、ACP 客户端、stream-json transport 骨架、`createAgentStreamComposable`、历史水合对位、`CliAgentPanelShell` + profile。明细见 2.5。

**B. 既有重复收敛**：WorkBuddy 16 处、Codex 11 处，明细见 2.6。`agentCommon` 与 `electron/shared` 现有的 `sessionRuntimeState`、`jsonlScan`、`cliExecutor`、`shellPathHelper`、`localDerivedCache` 直接消费，不重造。

**C. 平台表驱动化（6 处）**：主进程 provider 注册项与通道组工厂；preload 桥由通道组生成；生产入口循环挂载；编排器的 provider 列表、回退、前缀表、zod enum 从注册项派生；横向能力（导入导出、ccSwitch、providerStorage、db 枚举、会话索引、首页用量、标题提取、共享设置通知、编排面板、活动项目登记）遍历注册项；i18n 双语与图标资源校验。

**D. 契约测试（4 项）**：架构边界扫描、同级能力覆盖矩阵、桩 provider 测试、既有缺口修补（contract 模式纳入 codebuddy 测试、通道注册表扫描全部通道组、补 `agent.codeBuddyDesc`）。

### 0.4 新估算

不含 P0 与 P4：约 **93–128 提交、21–25 个 AI 会话、660–895 轮、74–98 小时**。其中底座平台化（P0.5）约 44–61 提交，是最大的一块。底座建成后，新增一个 CLI 型 provider 的稳态成本预计 **3.5–5.5k 行、15–25 提交、20–30 小时**，对照 codebuddy 的约 20k 行、77 提交。均为推断，依据见 4.3。

### 0.5 Antigravity 的集成形态与鉴权

- **集成形态：ACP（`agy acp`）为主通道**，作为底座的标准 transport 之一；headless stream-json 只作 P0 对照与降级预案；不采用 Python SDK。决定性依据：图片输入是硬要求，headless 的 stdin 只接受 text block【文档】，ACP 支持附件【文档】。
- **鉴权双通道并重**：订阅账号登录（`agy login`，`agy login --status` 检测复用）与 API key（AI Studio 的 `GEMINI_API_KEY` + `modelProvider: gemini` + 自定义端点）。界面写明两者的计费区别。网关的 Gemini 原生入口降为 API key 通道的可选增强。
- **会话历史改为 MindCraft 自持会话日志**【推断，P0 后定稿】：agy 的会话库是未文档化的 SQLite，仓库没有任何 SQLite 读取引擎【盘点】，ACP 的 `session/load` 又不回放历史【文档】。

### 0.6 最大不确定性

1. **两条鉴权通道在国内网络下的可达性都没有实测**。API key 通道的默认端点直连超时【实测】；订阅通道的推理端点是否可达尚未测过。
2. **ACP 下 agy 是否上报 token 用量**，官方文档只字未提。
3. **Codex 与 WorkBuddy 的重复度还没有量化**，Codex 的收敛深度要等这组数字。

## 1. 背景调研事实

### 1.1 产品表面

| 表面 | 要点 | 来源 |
|---|---|---|
| CLI `agy` | Windows 安装 `irm https://antigravity.google/cli/install.ps1 \| iex`，装到 `%LOCALAPPDATA%\agy\bin`；最新 v1.5.30（2026-12-12），三周内从 v1.5.16 迭代 14 版 | 【文档】 |
| 子命令 | `acp`、`login`（`--no-browser`、`--status`）、`logout`、`models`、`agents`、`conversations`（list/clean/compact）、`usage`（`--json`）、`mcp`、`plugin`、`update`、`changelog`、`remote-control` | 【文档】reference |
| ACP | `agy acp` 启动 stdio 上的 JSON-RPC 服务，自报 `Antigravity ACP Server`，protocol version 1 | 【文档】ide/extensions/acp |
| Python SDK | `google-antigravity` v0.1.24，2026-11-19 发布，`Development Status :: 3 - Alpha`，Apache-2.0，Python ≥3.10，win_amd64 wheel 42.8 MB | 【文档】PyPI |

### 1.2 CLI 启动参数【文档】reference

| 参数 | 默认 | 说明 |
|---|---|---|
| `-p` / `--print` / `--prompt` | — | headless 单发 |
| `--output-format` | `text` | `text` / `json` / `stream-json` |
| `--input-format` | `text` | `text` / `stream-json` |
| `--mode` | 未设 | `accept-edits` / `auto` / `default` / `plan`（不是 `--permission-mode`） |
| `--model`、`--effort` | — | `--effort` 取 `low`…`max`（随模型） |
| `-c` / `--continue`、`--conversation <id>` | — | 续聊；每次 resume 起新进程 |
| `--settings` | 空 | inline JSON 或文件路径，**仅本会话生效、不落盘**，按 schema 校验 |
| `--print-timeout` | `0s` | 0 表示不限时 |
| `--json-schema`、`--disable-slash-commands`、`--add-dir`、`--agent`、`--sandbox`、`--dangerously-skip-permissions`、`--log-file` | — | 见 reference |

口径差异：任务书提到 `-r/--resume`（v1.5.16 加入），reference 页只列 `-c/--continue` 与 `--conversation`【待P0】以 `agy --help` 为准。

环境变量【文档】：`GEMINI_API_KEY`（`modelProvider` 为 `gemini` 时生效）、`AGY_CLI_DISABLE_AUTO_UPDATE=true`（关闭自动更新）。

### 1.3 headless 模式【文档】cli/headless

- 输出事件三种，以顶层 `event` 区分：`init`、`step_update`、`result`。文档的 jq 示例是 `.step_update.text_delta`、`.result.usage`，暗示 payload 嵌套在以事件名命名的键下【待P0】。
- `result` 与 `json` 信封同形：`conversation_id`、`status`、`response`、`error`、`duration_seconds`、`num_turns`、`structured_output`、`json_schema`、`usage{input_tokens, output_tokens, thinking_tokens, cache_read_tokens, total_tokens}`。
- `status` 取值：`SUCCESS` / `ERROR` / `CANCELED` / `INTERRUPTED` / `INVALID` / `WAITING` / `RUNNING`。成功 exit 0，失败非零。
- stdin 流式会话：`{"event":"user","message":{"content":"..."}}`；`content` 只支持 text block，其它 block 类型以 ERROR 结束（exit 1）。`response` 是当前轮，`num_turns` / `usage` / `duration_seconds` 是**会话累计**。
- 没有 `session_id`（叫 `conversation_id`）、没有 cost、没有 `is_error` / `subtype`、没有 thinking 增量事件。

### 1.4 ACP【文档】ide/extensions/acp + 公开 schema

- 公开 schema（`@zed-industries/agent-client-protocol@0.4.5`【实测】经 CDN 取得并解析）里的方法：`initialize`、`authenticate`、`session/new`、`session/load`、`session/prompt`、`session/cancel`、`session/update`、`session/request_permission`、`session/set_mode`、`session/set_model`、`fs/*`、`terminal/*`。
- **不在公开 schema 内**（Antigravity 扩展或 SDK 2.x 新增）：`session/fork`、会话列表、`session/set_config_option`（`model` / `thought_level` / `mode`）。
- `session/update` 变体：`user_message_chunk`、`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`、`plan`、`available_commands_update`、`current_mode_update`。
- `tool_call` 字段：`toolCallId`、`title`、`kind`（read/edit/delete/move/search/execute/think/fetch/switch_mode/other）、`status`（pending/in_progress/completed/failed）、`content`、`locations`、`rawInput`、`rawOutput`。
- `session/prompt` 响应：`stopReason`（`end_turn` / `max_tokens` / `max_turn_requests` / `refusal` / `cancelled`）+ `_meta`。
- 权限请求：`{sessionId, toolCall, options[{optionId, name, kind}]}`，`kind` 为 `allow_once` / `allow_always` / `reject_once` / `reject_always`；取消 turn 时客户端必须以 `{outcome:'cancelled'}` 回应所有挂起的权限请求。
- prompt 输入块：`text`、`image{data(base64), mimeType}`、`audio`、`resource_link`、`resource`。图片需 agent 在 `initialize` 时声明 `promptCapabilities.image`。
- Antigravity 侧：`session/load`、`session/fork`、steering、elicitation 表单、附件（图片、音频、视频、PDF、工作区文件）；flags `--add-dir`、`--agent`、`--sandbox`、`--dangerously-skip-permissions`、`--process-per-session`、`--login`、`--log-file`、`--disable-telemetry`、`--ide-mcp-port`。
- 鉴权方法：`oauth-personal`、`gemini-api-key`（读环境变量 `GEMINI_API_KEY`，或客户端在 `_meta` 里传入）、`agent-platform`（ADC）、`terminal-login`。未认证返回 `-32000`。
- **不能列出、加载或 fork App / IDE 的会话**（`-32002`）。
- 官方页**没有**说明 ACP 下如何上报 usage / cost、超时值、`_meta` 扩展内容。

### 1.5 Python SDK【文档】sdk/*

- 架构：wheel 内置 Go 二进制 `localharness`，Python 经本地 WebSocket 与之通信，不依赖 `agy` CLI。
- 能力面比 CLI 宽，但 `LocalOpenAIAgentConfig` **只支持 Chat Completions 且没有 `api_key` 字段**，连不上需要鉴权头的远程渠道；会话存储格式与 CLI / App 会话是否互通都未文档化。

### 1.6 鉴权、配置与网络

**订阅账号通道**【文档】reference / ide/extensions/acp / troubleshooting

- `agy login`（浏览器 Google OAuth）、`agy login --no-browser`（打印 URL，粘贴授权码）、`agy login --status`（已登录 exit 0，否则 exit 1）、`agy logout`；凭据存系统 keyring（Windows 是 Credential Manager）；App / CLI / IDE 共享登录态。`login` / `logout` 子命令是 v1.5.28 才加的。
- ACP 下对应 `oauth-personal`（"Opens the unified browser sign-in flow"）与 `terminal-login`；另有 `agy acp --login`（粘贴授权码后退出，可在 SSH 下用）。
- 计费：走 Antigravity 套餐配额。plans 页只给刷新节奏不给数字——Ultra 与付费 Pro 每 5 小时刷新并有周上限，Pro 试用额度更低且模型更少，Free 与 Plus 按周刷新；可开 AI credits 做超额。

**API key 通道**【文档】settings / plans

- `settings.json` 里 `"modelProvider":"gemini"` + `GEMINI_API_KEY`；自定义端点用 `GOOGLE_GEMINI_BASE_URL`；`customModels` 的 `modelName` 形如 `gemini-api://<base_url>/models/<model>`。官方口径是「只设环境变量无效」【待P0】；另两条候选注入路径是 `--settings '{"modelProvider":"gemini"}'`（不落盘）与 ACP `authenticate{methodId:'gemini-api-key'}`。
- 边界：仅个人账号；「applies to local conversations and commit message generation only」；App 不支持 BYO endpoint（CLI 支持）。
- 计费：走 Gemini API 的按量计费，不走套餐配额。两条通道是否完全互不占用配额，文档没有明说【待P0】；界面上的计费说明以官方计费页为准。

**配置与更新**【文档】settings / troubleshooting

- `~/.gemini/antigravity-cli/settings.json`（有 schema），只写与默认值不同的键；`--settings` 的覆盖不保存。hooks / MCP / plugins 在 `~/.gemini/config/` 或 `<workspace>/.agents/`。
- 权限规则：`action(target)`，`deny > ask > allow`；动作有 `read_file`、`write_file`、`read_url`、`execute_url`、`download_url`、`command`、`mcp`。
- 自动更新默认开启，`AGY_CLI_DISABLE_AUTO_UPDATE=true` 关闭。

**网络**

- 【实测，用户提供】`antigravity.google` 可达（安装脚本与 schema 均 200）；`generativelanguage.googleapis.com` 直连超时；本机没有代理环境变量。
- 【实测】`agentclientprotocol.com` 与 `raw.githubusercontent.com` 不可达（ECONNREFUSED / ECONNRESET），`cdn.jsdelivr.net` 可达。
- 【待P0】订阅通道的推理端点在国内是否可达，没有任何实测。【非官方】`pi-antigravity` 的 readme 提到 agy 会直连 `cloudcode-pa` 端点，与 `generativelanguage.googleapis.com` 不是同一个域名。
- 【实测，用户提供】MindCraft 生产网关 `api.mindcraft.com.cn` 的 `/v1beta/*` 返回 404，`/v1/*` 返回 401。

### 1.7 权限模式与沙箱【文档】permissions / sandbox

| 模式 | 行为 |
|---|---|
| `default` | 改文件前要求交互式确认；命令按 `toolPermission`（默认 `request-review`）评估 |
| `accept-edits` | 自动批准工作区内文件改动，命令仍按策略评估 |
| `auto` | 自动批准工作区文件改动、工作区外读、沙箱内的安全命令；不可逆操作仍需批准。自动启用 terminal sandbox |
| `plan` | 先规划后执行 |

- v1.5.7 起未指定时 `-p` 默认 `auto`，不可用时回落 `default`。headless 无法批准的动作是**软拒绝**：运行继续、exit 0、stderr 提示。
- `auto` 的前提：Windows v1.4.4+ 且 terminal sandbox 可用；**商业 / 企业账号不可用**。Windows sandbox「Requires Windows 11 24H2 or later with the August 2026 update or later」。
- 本机 Windows 11 build 26300【实测】，高于 24H2 的最低 build；是否已装 2026-08 更新未确认【待P0】。

### 1.8 会话存储与配额【文档】

- 会话存在 SQLite 数据库（不是 jsonl），位于 app data directory，**文档未给路径与表结构**；≥10 MB 可 compact；按 cwd 作用域。`agy conversations list` 只读列出 ID / SIZE / MODIFIED / STATUS / TITLE。`/docs/cli/artifacts` 只讲终端内的产物审阅，没有落盘路径。
- 配额查询：`agy usage --json`（v1.5.22+）。

### 1.9 第三方集成旁证【非官方】（npm readme，2026-12-15）

| 包 | 版本 | 与本方案相关的结论 |
|---|---|---|
| `pi-antigravity` | 0.17.0 | 严格走 `agy acp`；经 `session/load` 恢复；`agent_thought_chunk` 流式思考 |
| `@estebanforge/pi-antigravity-bridge` | 1.23.3 | 双引擎（ACP 默认、stream-json 回退）；称在 agy 1.5.3 上 ACP 有「exact token usage」；stream-json 引擎经 `--agent` 走，曾被按 4× 计配额后于 2026-11-30 回滚（`antigravity-cli#1890`） |
| `@ycodium-ai/agent-antigravity` | 0.2.7729 | Google 登录流程：启动 `acp --login` → 展示链接 → 用户把授权码或回调地址经 stdin 送回；可为每个 provider 指定私有账号目录 |
| `dsh-bundle-antigravity-acp` | 2.1.3 | `agy` 最低 1.5.28、实测基线 1.5.30；设置页提供「出网代理地址」；额度展示为「5 小时 / 每周」百分比窗口 |

### 1.10 本机与仓库现状【实测】

- 本机：`agy` 未安装；Node v22.11.0；Python 3.12.7；Electron 36.9.2。
- 仓库没有任何 ACP 客户端基础设施，也没有任何 Python 运行时依赖或打包先例。
- 仓库**没有 SQLite 读取引擎**：`packages/agent/electron/db` 没有引用 `better-sqlite3` / `sqlite3` / `node:sqlite`。
- 渠道体系 `apiFormat` 只有 `chat` / `responses` / `openai` / `anthropic`，没有 `gemini`。
- codebuddy 基准核实：`develop..HEAD` 77 提交、119 文件、20,861 行插入；提交日为 11-19（14）、11-23（32）、11-24（31）。测试 **10,028 行**（不是约 8 千）；专属模块 8,550 行。

### 1.11 codeHub 现状【盘点】

原始记录见 `docs/local/antigravity-eval/inventory.md`。

**规模**

| 部分 | 文件 | 行数 |
|---|---|---|
| `packages/agent/electron/shared/` | 10 | 1579 |
| `packages/agent/shared/` | 6 | 1158 |
| `packages/agent/src/components/agentCommon/` | 74 | 12605 |
| `claudeCode/` 面板 | 58 | 16752（`index.vue` 4537） |
| `codeX/` 面板 | 49 | 13044（`index.vue` 3815） |
| `codeBuddy/` 面板 | 11 | 4488（`index.vue` 2210） |
| `electron/claude/`、`electron/codex/`、`electron/codebuddy/` | 21 / 31 / 16 | 4137 / 6946 / 2954 |
| `claudeAgent.js` / `codexAgent.js` / `codebuddyAgent.js` | — | 4803 / 4930 / 1166 |

**可直接消费的既有设施**：`jsonlScan.js`（382 行，有界内存的 JSONL 行扫描）、`cliExecutor.js`（50 行，cmd shim + `execFile`）、`shellPathHelper.js`（238）、`localDerivedCache.js`（202）、`createRuntimeConf.js`（43）、`orchestratorSenderRouter.js`（62）；`agentCommon` 的 `sessionRuntimeState.mjs`（354，唯一真正参数化的骨架）、`useAgentTabs` / `useAgentHistory` 以及 TopDock、OrchestratorPanel、StatusBarMetrics 等约 50 个组件与 composable。

**13 项 CLI 型公共骨架的现状**

| # | 骨架 | 现状 | 各家份数与行数 |
|---|---|---|---|
| 1 | CLI 路径探测 / 健康检查 | 缺失通用件 | `codex/environment.js` 197、`codebuddy/environment.js` 220，近乎逐行拷贝 |
| 2 | `--help` 能力探测 | 缺失通用件 | `codex/cliCapabilities.js` 79、`codebuddy/cliCapabilities.js` 160 |
| 3 | panel state 原子写 | 半通用 | `codebuddy/panelState.js` 81；`sessionRegistry.js` 有未导出的 `writeJsonAtomic` |
| 4 | 密钥打码 | 仅 codebuddy 有 | `codebuddy/secretMask.js` 74，实现通用 |
| 5 | 运行态 / 会话生命周期 | **有，已参数化** | `agentCommon/utils/sessionRuntimeState.mjs` 354 |
| 6 | 编排 dep 样板 | 核心无关，样板三家各一份 | `claudeAgent` / `codexAgent` / `codebuddyAgent` 各一段 |
| 7 | 流式事件 → 消息 composable | 缺失 | `useCodexAgentStream` 914、`useCodebuddyAgentStream` 475、`useClaudeAgentStream` 853 |
| 8 | 历史水合对位 | 只有判据 | `historyHydrationAuthority.mjs` 18；对位逻辑 codeX 内联在 `index.vue`，codeBuddy 在 `codebuddyHistoryHydration.mjs` 210 |
| 9 | 面板壳 | 部分通用 | `ProjectTabs` 322、`HistorySidebar` 1003、`MessageList` 207 **只在 codeX 目录** |
| 10 | 设置页环境检测块 | 缺失 | 三份 `APISetting` 各一段；主进程 `environmentIpc.js` 三份 |
| 11 | tab adapter 工厂 | 三个命名工厂 | `tabProviderAdapter.mjs` 144 |
| 12 | history adapter 工厂 | 三个命名工厂 | `historyProviderAdapter.mjs` 553，codex 与 codebuddy 的辅助函数重复 |
| 13 | IPC 通道 / preload / 生产入口 | 全部手写 | `ipcChannels.js` 四组字面量；`preload/index.js` 405 行逐方法；`electron/index.js` 与根 `electron/main.js` 逐家挂载与 reset |

**跨 provider 引用**：codeBuddy 面板引用 codeX 目录 10 个文件（`codeBuddy/index.vue:235-300` 等）；codeX 又引用 claudeCode 的 `ManagePlugins` / `ManageSkills` / `ToolAgent`。

**codeHub 容器**：面板挂载、设置页签、路由重定向已是表驱动；组件映射每个 provider 一条；仍有硬编码——`codeHub/index.vue:316` 兜底 `'claudeCode'`、`:501-505` 活动项目登记只认 claudeCode / codex、`SharedSettings.vue:106` 通知白名单。注册表的 `capabilities` 字段**没有任何运行时读取方**。

**测试守护**：`test` 是显式文件列表；`CONTRACT_PATTERNS` 不匹配任何 `codebuddy-*.test.*`；`ipc-channel-registry` 只扫 `CLAUDE|CODEX|CORE` 三组；「共享模块不得 import provider 目录」「provider 之间不得互相 import」「同级能力覆盖」「i18n 双语」「图标资源」这五类测试都不存在。

**codebuddy 目录之外的接线点**：34 个源码文件 + 34 个测试文件。`CODEBUDDY_CHANNELS` 36 个通道、preload 35 个方法、i18n 专属词条 70 个 × 2 语言。

### 1.12 Codex 与 WorkBuddy 的重复骨架【盘点】

量化对比（相似度百分比）**待补**：该项盘点在会话结束时被中止，没有产出。已知的只有行数与定性：

| 文件对 | 行数（codex / codebuddy） | 定性 |
|---|---|---|
| `environment.js` | 197 / 220 | 近乎逐行拷贝 |
| `cliCapabilities.js` | 79 / 160 | 执行与版本归一重复，解析规则不同 |
| `cliTransport.js` | 待补 / 423 | shim 处理、进程树终止、有界收尾、stderr 尾窗同构；终态判定与 env 注入不同 |
| `codexAgent.js` / `codebuddyAgent.js` | 4930 / 1166 | 后者是前者的裁剪版 |
| `codeX/index.vue` / `codeBuddy/index.vue` | 3815 / 2210 | 后者以前者为蓝本 |
| `useCodexAgentStream.js` / `useCodebuddyAgentStream.js` | 914 / 475 | 后者是前者的子集 |

Codex 侧已知特有、不应强行动的逻辑：Chat-Completions proxy、`config.toml`、`providers.json`、`apiFormat`、reasoning effort、sandbox mode、模型列表、thread resume、SQLite panel state 回填链路。逐项核对代码待补。

## 2. 架构决策

### 2.1 总体路线：先底座，后 provider

今天的接入方式是「以某个既有面板为蓝本复制一份再改」：codeBuddy 面板复制 codeX，跨目录引用 codeX 的 10 个文件；主进程接线在 34 个源码文件里逐家加分支。每加一个 agent 或更新一次都要定制，测试也锁不住。所以顺序改为：

```text
P0 协议实测（并行，只读）
  → P0.5 codeHub 底座平台化
      → ACP 客户端（底座的标准 transport 之一）
          → Antigravity provider
              → 审查与统一验收
```

开发基础是 codeHub 的 **Agent 接入契约**（`docs/provider-onboarding-guide.md`）与**标准设施**（`agentCommon` + `electron/shared`，命名不带 provider）。WorkBuddy 与 Codex 的重复骨架收敛，Antigravity 作为首个按标准设施接入的 provider。

### 2.2 「底座够扎实」的可验证定义

| # | 标准 | 验证方式 | 交付 |
|---|---|---|---|
| a | **接入契约成文**。接入清单覆盖渲染端 8 项（R1–R8）、主进程 11 项（M1–M11）、差异模块最低要求 7 项（D1–D7）、横向能力 24 项（H1–H24） | 覆盖测试的权威清单逐项可定位到接入点 | P0.5a |
| b | **声明式注册**。主进程参照 `orchestrator.js` 的 `registerOrchestratorProvider` 模式，把「新增一个 CLI 型 provider 需要手改的平台文件」收敛为一份注册项（环境探测配置、IPC 通道组、handler 工厂、编排 dep、生产入口挂载） | 桩 provider 测试：平台文件零改动，横向能力自动出现 | P0.5c |
| c | **标准设施 provider 无关**。落点 `agentCommon/**` 与 `electron/shared/**`，命名不带 provider；先盘点既有设施，能直接消费的不重造 | 静态扫描（T1） | P0.5a 立测试，P0.5d 清零 |
| d | **既有实现收敛**。WorkBuddy 必须收敛；Codex 的 CLI 型骨架一并收敛，特有逻辑不强行动；Claude 本期不动内部逻辑，只要求不破坏。顺序：先建标准设施并让 WorkBuddy 消费 → Codex 消费 → 全量回归 | 既有测试文件零改动通过 | P0.5e、P0.5f |
| e | **契约测试护航**。架构契约、同级能力覆盖、fixture 锁 schema | T1–T7（2.7） | P0.5a 起 |
| f | **门禁**。每个收敛步骤独立提交；全量 `npm test` / `test:contract` / `build` / `test:e2e`；WorkBuddy 面板收敛后在真实应用按 `docs/codebuddy-provider-plan.md` A.9 冒烟回归；行为保持的重构做变异验证 | — | 全程 |

### 2.3 接入契约

成文在 `docs/provider-onboarding-guide.md`，目标态。要点：

- 两类 provider：SDK 型（Claude）与 CLI 型（transport 为 `stream-json` 或 `acp`）。
- 渲染端 8 项声明、主进程 11 项声明（其中 6 项由平台派生）、差异模块 7 条最低要求。
- 横向能力 24 项是「同级能力覆盖测试」的权威清单。来源是 codebuddy 接入时的「同级补全项」5 项（会话摘要扫描、会话控制台统一索引、共享设置通知、配置导出导入、首页用量）、A.9 冒烟清单的 #17–19，以及对 34 个源码接线点的盘点；不是凭印象列的。

### 2.4 声明式注册

**主进程**。一处注册项（指南 4.1），平台启动时遍历：

| 今天手改的平台文件 | 目标态 |
|---|---|
| `packages/agent/electron/index.js`（逐家 setup、导入导出 deps 注入、导出 reset） | 循环挂载注册项 |
| 根 `electron/main.js`（逐家 reset） | `resetAllProviderRuntimes()` |
| `packages/agent/shared/ipcChannels.js`（四组手写字面量） | 通道组工厂；新 provider 用 `<provider>:<verb>-<noun>`，既有两组不改名 |
| `packages/agent/preload/index.js`（405 行逐方法手写） | 由通道组定义生成 |
| `claude/orchestrator.js`（`PROVIDERS`、`LEGACY_FALLBACK_PROVIDERS`、`fallbackPool` 写死 `provider === 'codebuddy'`、前缀表、新建中缀、启动窗口、zod enum、工具描述） | 从注册项的 `orchestration` 字段派生 |
| `db/schema.js` 的 `VALID_AGENT_TYPES`、`db/providerStorage/index.js` 的分支 | 从注册项派生 |
| `codehubSessionIndex.js`、`homeMetrics.js`、`sessionTitleUtils.js`、`sessionRegistry.js`、`tokenMetrics/normalizer.js` | 从注册项取回调 |

**渲染端**。注册表定义 + 组件映射已是表驱动，保持「每个 provider 一条」。目标态给注册表定义加 `transport`、`sessionKeyPrefix`、`orchestration`、`settings.keyNamespace`，并让 `capabilities` 真正被面板壳读取（现在没有运行时读取方）。

**验证**。桩 provider 测试在测试里注册一个假 provider，断言 H4–H19 自动生效。

### 2.5 标准设施清单与落点

| # | 设施 | 落点 | 替代的重复 | 消费方 |
|---|---|---|---|---|
| 1 | `cliEnvironment`（路径探测 + 健康检查） | `electron/shared/` | 两份 `environment.js` | WorkBuddy、Codex、Antigravity |
| 2 | `cliHelpParser`（选项簇解析 + 版本归一） | `electron/shared/` | 两份 `cliCapabilities.js` 的公共部分 | 同上 |
| 3 | `panelStateStore`（原子写 JSON） | `electron/shared/` | `codebuddy/panelState.js`、未导出的 `writeJsonAtomic` | WorkBuddy、Antigravity |
| 4 | `secretMask` | `electron/shared/` | `codebuddy/secretMask.js` | WorkBuddy、Antigravity |
| 5 | `cliEnvironmentIpc` + `CliEnvironmentSetting` | `electron/shared/`、`agentCommon/components/` | 三份 `environmentIpc.js`、三份设置页环境检测块 | 三家 CLI 型 |
| 6 | `cliOrchestrationDeps`（dep 样板 + 程序化派发前置） | `electron/shared/` | 三家 agent 里各一份的程序化入口 | 全部 |
| 7 | `conversationLog`（MindCraft 自持会话日志） | `electron/shared/`，建在 `jsonlScan` 上 | — | Antigravity |
| 8 | `jsonlHeadSummary`（头部摘要 + 缓存） | `electron/shared/`，建在 `jsonlScan` 与 `localDerivedCache` 上 | `codebuddy/sessionScan.js` 的头读与 LRU、整读文件的历史读取 | WorkBuddy、Antigravity |
| 9 | ACP 客户端 | `electron/shared/acp/` | — | Antigravity；后续 WorkBuddy |
| 10 | stream-json transport 骨架 | `electron/shared/` | `codex/cliTransport.js`、`codebuddy/cliTransport.js` 的公共部分 | WorkBuddy、Codex（深度待定） |
| 11 | `createAgentStreamComposable` | `agentCommon/composables/` | `useCodexAgentStream`、`useCodebuddyAgentStream` | WorkBuddy、Codex、Antigravity |
| 12 | 历史水合对位 | `agentCommon/utils/` | `codebuddyHistoryHydration.mjs`、codeX 面板内联版 | 同上 |
| 13 | `CliAgentPanelShell` + profile；`ProjectTabs` / `HistorySidebar` / `MessageList` 上提 | `agentCommon/components/` | `codeX/index.vue`、`codeBuddy/index.vue` 的公共部分；跨目录借用 | 同上 |

另有参数化的 tab / history adapter 工厂（`agentCommon/composables/`，替代六个命名工厂）。

**直接消费、不重造**：`sessionRuntimeState.mjs`、`jsonlScan.js`、`cliExecutor.js`、`shellPathHelper.js`、`localDerivedCache.js`、`createRuntimeConf.js`、`orchestratorSenderRouter.js`、`useAgentTabs` / `useAgentHistory`。

### 2.6 既有实现收敛

**WorkBuddy（原 CodeBuddy）——必须收敛**

| 现状 | 收敛到 |
|---|---|
| `codebuddy/environment.js` 220、`cliCapabilities.js` 160 | `cliEnvironment`、`cliHelpParser`，各家只剩候选名与规则配置 |
| `codebuddy/panelState.js` 81、`secretMask.js` 74、`environmentIpc.js` 196 | `panelStateStore`、`secretMask`、`cliEnvironmentIpc` |
| `codebuddyAgent.js` 的编排 dep 与程序化派发（约 190 行） | `cliOrchestrationDeps` |
| `codebuddy/sessionScan.js` 278 的头读与 LRU、`historyReader.js` 288 的读取骨架 | `jsonlHeadSummary`，建在 `jsonlScan` 上（现在同步版是整读文件） |
| `codeBuddy/index.vue` 2210 | `CliAgentPanelShell` + profile，公共部分上提 |
| `codeBuddy/components/APISetting.vue` 927 的环境检测块 | `CliEnvironmentSetting` |
| `useCodebuddyAgentStream.js` 475、`codebuddyHistoryHydration.mjs` 210 | `createAgentStreamComposable`、历史水合对位 |
| `tabProviderAdapter` / `historyProviderAdapter` 的 codebuddy 工厂 | 参数化工厂 |
| 对 codeX 目录的 10 个跨 provider 引用 | `ProjectTabs` / `HistorySidebar` / `MessageList` 与 `queuedInputFlush` / `sessionRouting` / `toolNameMatchers` / `codexMetricsMerge` / `visibleUserMessages` / `functionCallToolPreview` 上提到 `agentCommon` |

保持为 provider 差异、不收敛：`streamTransform.js`、`codebuddyHistoryEvents.mjs`、`loginHost.js`、`loginStreamParser.js`、`authWindow.js`、`channelPort.js`、`loginStatusModel.mjs`、`channelPortModel.mjs`。`cliTransport.js` 是否收敛到 stream-json 骨架，与 Codex 一起定。

**Codex——分三档，深度等量化结果后定**

| 档 | 内容 | 建议 | 风险 |
|---|---|---|---|
| 1 | `codex/environment.js` 197、`cliCapabilities.js` 79、`environmentIpc.js` 192、编排 dep 与程序化派发、设置页环境检测块 | 做 | 低 |
| 2 | tab / history adapter 的 codex 工厂；`useCodexAgentStream.js` 914（多出的事件类型作为扩展点）；历史对位内联版；`ProjectTabs` / `HistorySidebar` / `MessageList` 上提 | 做 | 中 |
| 3 | `codeX/index.vue` 3815 → `CliAgentPanelShell` | 做，排在 WorkBuddy 之后 | 高 |
| 不动 | Chat-Completions proxy、`config.toml`、`providers.json`、`apiFormat`、reasoning effort、sandbox mode、模型列表、thread resume | 不强行动 | — |
| 待定 | `codex/cliTransport.js` 是否收敛到 stream-json 骨架；SQLite panel state 回填链路是否动 | 等相似度数字 | 中 |

codeX 对 claudeCode 的引用（`ManagePlugins` / `ManageSkills` / `ToolAgent`）本期不处理，随「Claude 面板是否纳入」一并决策。

**Claude Code——不动**

claudeCode 面板 16,752 行、`index.vue` 4,537 行、`claudeAgent.js` 4,803 行，有自有的 `claudeRuntimeState`（182）与 `useClaudeAgentStream`（853）。本期不动内部逻辑，只要求两点：不破坏（既有测试与全量门禁通过）；纳入同级能力覆盖矩阵。

**顺序**：先建标准设施并让 WorkBuddy 消费 → Codex 消费 → 全量回归。

### 2.7 契约测试护航

直接回应「测试不稳定」。

| ID | 测试 | 断言什么 |
|---|---|---|
| T1 | 架构边界 | `agentCommon/**`、`electron/shared/**`、`packages/agent/shared/**` 不 import 任何 provider 目录；provider 目录之间不互相 import；共享设施文件名与导出名不含 provider 名 |
| T2 | 同级能力覆盖矩阵 | 对注册表里每个 provider，H1–H22 每项都有接入点：注册表定义与校验、组件映射、IPC 通道注册、preload 桥、**生产入口挂载**（防止 WorkBuddy 当年漏挂 `registerAgentIPCs` 那类问题）、编排 dep、providerStorage shape 与 db 枚举、导入导出 / ccSwitch、会话控制台统一索引、共享设置通知、首页用量、i18n 两种语言都存在、图标资源存在 |
| T3 | 桩 provider | 注册一个假 provider，平台文件零改动，横向能力自动出现 |
| T4 | `ipc-channel-registry`（扩展） | 全部通道组参与扫描 |
| T5 | preload 桥 parity | 桥与通道组一一对应 |
| T6 | `agent-registry-contract`（改写） | 从「恰好 3 个 agent」改为行为断言 |
| T7 | fixture 契约 | 每个 provider 的事件转换用真实录制锁 schema（已有做法，保持） |

「既有测试零改动通过」只有一种例外：断言里锁了手写分支**原文**的测试（`shared-settings-provider-notification.test.mjs` 锁定白名单表达式、`agent-registry-contract` 断言恰好 3 个）。表驱动化之后这类测试必然要改，改法是放宽为行为断言，逐个登记、单独提交。这需要用户认可（5.2）。

顺带修补的既有缺口：`CONTRACT_PATTERNS` 纳入 `codebuddy-*.test.*`；`ipc-channel-registry` 扫描全部通道组；补 `agent.codeBuddyDesc`；`orchestrator.js` 的 dep 契约 JSDoc 补上 `deleteSessionArtifacts` 与 `peekRunRouting`。

### 2.8 集成形态：ACP 主通道

| 维度 | CLI headless stream-json | ACP（`agy acp`） | Python SDK |
|---|---|---|---|
| 图片输入 | 不支持（stdin 只收 text block）【文档】 | 支持【文档】 | 支持【文档】 |
| 进程模型 | 每轮一个进程，或 stdin 长驻 | 长驻进程 + 多 session；可 `--process-per-session` 隔离 | Python 进程 + `localharness` 子进程 |
| 续聊 | `--conversation <id>`，每次新进程 | `session/load`，不回放历史 | `save_dir` + `conversation_id` |
| 权限确认 | 无（软拒绝） | `session/request_permission` | `policy.ask_user(handler)` |
| 运行时切换模式 / 模型 | 不支持 | `session/set_mode`、`session/set_model`、扩展的 `set_config_option` | 需新建 Agent |
| 用量上报 | `result.usage`【文档】 | **未文档化**【待P0】 | `usage_metadata`【文档】 |
| 新增运行时依赖 | 无 | 无 | **Python 运行时 + 42.8 MB 二进制** |
| MindCraft 现有基础 | 与 codebuddy 同构 | 零基础，需新建客户端 | 零基础，且无 Python 先例 |

对照 `docs/provider-runtime-dependency-policy.md`：

1. **用户自装的外部可执行文件**：CLI 与 ACP 都满足。SDK 要在 Electron 应用里引入 Python 解释器与 `localharness`。
2. **保留 MindCraft 自己的 run ownership、transcript 恢复与生命周期对账**：SDK 是完整的 agent 循环封装，会把这三件事让渡给外部库，这正是政策否决 Codex SDK 的理由。
3. **SDK 随 MindCraft 升级且走门禁**：SDK 仍是 Alpha（0.1.24，自 2026-05 的 0.1.0 起 7 个月仍在 0.1.x）。
4. **CLI 探测 `--version` 与 help**：ACP 沿用，探测 `agy --version` 与 `agy acp --help`。
5. **渠道移植**：现有渠道以 OpenAI Chat / Responses 与 Anthropic 协议为主。CLI 的 API key 模式只说 Gemini 协议；SDK 的 `LocalOpenAIAgentConfig` 只有 Chat Completions 且没有 `api_key` 字段。无论哪条路线，「把 Antigravity 的 agent 壳跑在 MindCraft 现有渠道上」都不能开箱即得。

**降级预案**：若 P0 证明 ACP 在关键项上不可用（不上报用量、`session/load` 不可靠、API key 模式下 ACP 不可认证），回到 stream-json，图片输入需要另行决策。

**ACP 客户端的实现**：自写零依赖的最小 JSON-RPC 客户端【推断：约 600–800 行含测试】，用 P0 的真实录制做契约测试。备选是官方 `@agentclientprotocol/sdk` 2.15.0（peer：`zod ^3.25.76 || ^4.0.0` 与项目的 zod 4.4.3 兼容；`@modelcontextprotocol/server ^2.4.0` 与项目固定的 `@modelcontextprotocol/sdk 1.29.0` 是不同的包）。若采用，按政策的 Application SDK 门禁处理。

### 2.9 ACP 客户端：底座的标准 transport 之一

放在 `packages/agent/electron/shared/acp/`，不出现 agy 专属逻辑，用 P0 的真实录制做契约测试。WorkBuddy 以后切到 `codebuddy-acp-server`（`@tencent-ai/codebuddy-code` 的 bin 之一）列为后续独立评估项，不计入本次范围。

| 模块 | 职责 |
|---|---|
| `jsonRpcConnection.js` | spawn 任意 ACP agent；ndjson 分帧；请求 id 关联与超时；通知分发；agent→client 请求的分发；进程退出、stderr 尾窗、关闭 |
| `acpClient.js` | `initialize` / `authenticate` / `session/new` / `session/load` / `session/prompt` / `session/cancel` / `set_mode` / `set_model`；按 session 订阅 `session/update`；挂起权限请求的取消语义 |
| `acpPermission.js` | 权限请求策略：自动允许 / 自动拒绝 / 转交 UI；`allow_always` 的记忆写 MindCraft 自有配置 |
| `acpSchema.js` | 方法名、`sessionUpdate` 变体、`ToolKind`、`ToolStatus`、`StopReason` 常量 |

与 claude 侧 `Query` 生命周期对齐：逻辑 terminal、transport 关闭、`agent_done` 是三个边界；每个 run 持有 `runId`，旧 finalizer 不碰替换后的 run。

### 2.10 会话历史：MindCraft 自持会话日志【推断，P0 后定稿】

ACP 恢复会话不回放历史，agy 的会话库又是未文档化的 SQLite，仓库也没有 SQLite 读取引擎。建议落点 `<userData>/antigravity/conversations/<conversation_id>.jsonl`，由主进程适配层在事件到达时追加写，内容是与实时流同构的归一事件，读取建在 `jsonlScan` 上。

- 与数据归属规则一致：MindCraft 自有数据在 `userData`，不写 `~/.gemini`。需要在 `docs/agent-architecture.md` §4.1 / §4.2 增加 Antigravity 一行。
- 代价：用户在 MindCraft 之外（终端、IDE、App）产生的 Antigravity 会话不会出现在 MindCraft 里；agy 侧的记录由用户用 `agy conversations clean` 自行管理，界面要说明。
- 备选：只读 agy 的 SQLite。前提是 P0 查清路径、WAL 模式、表结构、并发只读的可行性，且仓库要引入读取能力。只作为 P4 的「导入外部会话」增强项评估。

### 2.11 鉴权：双通道并重

| | 订阅账号通道 | API key 通道 |
|---|---|---|
| 用户操作 | 应用内发起 `agy login`，或自行在终端完成 | 填入 AI Studio 的 Key |
| 登录态检测 | `agy login --status`（exit 0 / 1，v1.5.28+；旧版本降级为「无法检测」） | Key 存在性 |
| 凭据存放 | 系统凭据管理器，MindCraft 不读凭据本体 | MindCraft 自有 conf，只回传存在性，不回明文 |
| ACP 鉴权方法 | `oauth-personal` | `gemini-api-key` |
| 计费 | Antigravity 套餐配额（5 小时 / 每周刷新，随档位） | Gemini API 按量计费 |
| 配额展示 | `agy usage --json` | 不适用（或展示 API 用量，P0 确认） |
| 功能边界 | 完整（auto 模式需个人账号 + 沙箱） | 「local conversations」，无 Remote Agents 等 |
| 国内网络 | 推理端点可达性【待P0】 | 默认端点直连超时【实测】 |

- **应用内登录**【待P0 确认输出格式】：spawn `agy login --no-browser` → 解析它打印的 URL → 应用内授权窗口或系统浏览器打开 → 用户粘贴授权码 → 写入子进程 stdin。这是标准 OAuth，不需要像 WorkBuddy 那样用 pty 托管 TUI。授权窗口复用 `codebuddy/authWindow.js` 的加固做法（独立 partition、权限全拒、弹窗改道系统浏览器、导航只放行 https），上提为共享设施。
- **`modelProvider` 的生效方式**按优先级实测后选定：ACP `authenticate{methodId:'gemini-api-key'}` → `--settings '{"modelProvider":"gemini"}'`（不落盘）→ 写 `settings.json`。只有前两条都不成立才写官方文件，且只写这一个键。
- **界面**：设置页两个并列卡片，各自写明计费方式、配额来源、可用功能差异；状态栏显示当前通道；两通道可切换，切换时是否互相影响【待P0】。

### 2.12 渠道方案

网关的 Gemini 原生入口降为 **API key 通道的可选增强**，不阻塞主流程。

| 选项 | 定位 | 客户端成本 | 风险 |
|---|---|---|---|
| A. 自有 Key + 代理 | API key 通道的开发验证路径 | 低。spawn 已透传完整环境变量，只需设置页加一个可选的「代理地址」 | agy 是否遵循 `HTTPS_PROXY` 未经官方确认；【非官方】`dsh-bundle-antigravity-acp` 提供「出网代理地址」设置，是正面旁证 |
| B. 网关新增 Gemini 原生协议入口 | API key 通道的可选增强（自定义端点的一个预设） | 中。新增 `apiFormat: 'gemini'`（渠道表单、shape、导入导出、ccSwitch 枚举） | 网关要兼容 agy 实际调用的路径、鉴权头、SSE 形态，以 P0 抓包为准 |
| C. 第三方 Gemini 协议中转 | 兜底 | 零。自定义端点 + Key 两个字段天然覆盖 | 密钥交给第三方 |
| D. 本地协议转换代理 | 不做 | 最高 | agy 的系统提示与工具集面向 Gemini，换模型后工具循环质量不可控 |

订阅账号通道不涉及渠道选择，但同样受国内网络可达性影响（1.6）。

### 2.13 用量归一

UI 语义固定：`in = regular input + cache creation`，`out`，`cache`，`context`。

| UI 字段 | 建议归一 | 依据与待确认 |
|---|---|---|
| `in` | `input_tokens - cache_read_tokens`（若 input 含 cache read）或 `input_tokens` | 文档样例 `input 10415 + output 657 = total 11072`，判断不了 input 是否含 cache read【待P0】 |
| `out` | `output_tokens + thinking_tokens`（若 output 不含 thinking） | 样例里 thinking 不在 total 中【待P0】 |
| `cache` | `cache_read_tokens` | — |
| cache creation | 恒 0 | agy 没有这个字段 |
| `context` | 不展示 | agy 不提供；不伪造 |

两个前提都要 P0 确认：ACP 下 usage 报在哪里，以及是每轮值还是会话累计。归一模块放在主进程，作为注册项的一部分，供 tokenMetrics normalizer 使用。

### 2.14 权限模式映射【推断，待P0】

| MindCraft run_mode | agy 模式 | 说明 |
|---|---|---|
| `auto` | `--mode auto` 或 `accept-edits` + 自动批准 | 对齐 WorkBuddy 的 `auto`；`auto` 需要沙箱与个人账号 |
| `plan` | `--mode plan` | 与 claude 的 plan 档同义 |
| `readonly` | `default` + `--settings '{"permissions":{"deny":["command(*)"]}}'` | 实现方式待实测 |

权限确认是顺带获得的增强项，不是硬要求（现有三个 provider 的 `capabilities.approvals` 都是 `false`）。P2 先内置「权限请求一律拒绝」的默认处理器，P4 再做权限卡片，届时把 `approvals` 置为 `true`，面板壳按能力声明启用。

### 2.15 Git 与分支

- 分支 `feature/codehub-expansion`，WorkBuddy 更名与 Antigravity 同一分支，统一验收后合回 `develop`。
- 提交信息前缀：`feat(platform)`、`refactor(agentCommon)`、`refactor(shared)`、`feat(acp)`、`feat(antigravity)`。
- P0.5b 之后的每一步都必须等 develop 合并与品牌更名完成、全量基线全绿之后才能开始。

### 2.16 明确不做

- 不集成 Python SDK，不打包 Python 运行时。
- 不读 agy 的 SQLite 会话库作为首版历史来源，不引入原生 SQLite 依赖。
- 不捆绑或热更新 `agy`。
- 不写 `~/.gemini` 下的官方配置，除非 2.11 的前两条注入路径都不成立。
- 本期不动 Claude Code 的内部逻辑；不强行动 Codex 的特有逻辑。
- WorkBuddy 迁移到 `codebuddy-acp-server`、导入 App / IDE 会话、本地协议转换代理，均不在本次范围。

### 2.17 与 codebuddy 的差异清单（逐项）

| # | 维度 | codebuddy 现状 | Antigravity（ACP） | 对实现的影响 |
|---|---|---|---|---|
| 1 | 传输与进程模型 | 每轮 spawn，prompt 经 stdin，`result` 后有界收尾 | 长驻 `agy acp`，一个进程可服务多个 session | 运行态从「每轮一个进程」变成「进程 + session」两级 |
| 2 | 事件 schema | Claude Code 同源：`assistant`（完整文本块）、`tool_result`、`result` | `session/update`：文本与思考都是增量；工具是「卡」模型 | 事件转换独立实现（附录 B） |
| 3 | 会话标识 | `session_id`，从 `system/init` 回读 | `conversation_id`（UUID）；没有 `session_id` | 三层身份不变；换绑检测靠 `session/load` 是否报 `-32002` |
| 4 | 错误判定 | 退出码恒 0，靠 `result.is_error` | JSON-RPC error + `stopReason` + 进程退出码 | 多源判定 |
| 5 | 用量字段 | 四字段齐全，本轮值 | 五字段，无 cache creation；ACP 下上报位置未知 | 按 2.13 归一；`context` 不展示【待P0】 |
| 6 | 权限模式与软拒绝 | 两档 `run_mode`，无权限通道 | 四种模式；headless 软拒绝；ACP 权限请求暂停 turn | `readonly` 档重新定义（2.14） |
| 7 | 图片输入 | stdin 里的 base64 image block | ACP prompt 的 `image{data, mimeType}`；headless 不支持 | 图片附件组件照常使用 |
| 8 | 会话落盘 | jsonl 目录，删文件即删会话 | 未文档化的 SQLite；无删除子命令 | 历史改为自持日志（2.10） |
| 9 | 续聊 | `-r <sessionId>`，新进程 | `session/load`，不回放历史 | 历史从自持日志渲染 |
| 10 | 登录 | pty 托管 TUI 提取授权 URL | 标准 OAuth（`agy login --no-browser`）+ 授权码 | 不需要 pty 托管【待P0】 |
| 11 | 配额 | CLI 未暴露查询接口 | `agy usage --json` | 可以展示 |
| 12 | 配置目录 | `~/.codebuddy/` | `~/.gemini/antigravity-cli/settings.json` 等 | MindCraft 不写 |
| 13 | 模型清单 | 硬编码 16 个官方模型 | `agy models`；`--effort` 五档；`session/set_model` | 模型列表改为探测【待P0】 |
| 14 | 自动更新 | 无 | 默认开启 | 新增漂移风险源 |
| 15 | 网络 | 腾讯与自定义端点 | Google 端点 | 前置阻塞项 |

会话库需要实测的表结构问题（对应附录 A 的 E1–E5）：文件路径；journal 模式；表与列；消息体是 JSON 文本还是二进制 blob；agy 运行中只读查询是否可行；compact 之后历史是否完整；`agy conversations list` 的输出字段；headless 与 ACP 产生的会话是否同库；App / IDE 会话是否同库；多目录会话的 cwd 归属。

## 3. 改动清单（文件级）

工厂与文件名为建议命名，以 P0.5 落地时为准。

### 3.1 平台化：声明式注册与表驱动化

| 文件 | 改动 |
|---|---|
| `packages/agent/electron/providers/registry.js`（新建） | `registerCliProvider({...})`；启动时遍历注册项 |
| `packages/agent/electron/providers/<provider>.js`（新建） | 每个 CLI 型 provider 一个注册项 |
| `packages/agent/electron/index.js` | `registerAgentIPCs` 改为循环挂载；导出 `resetAllProviderRuntimes` |
| 根 `electron/main.js` | 三处逐家 reset 改为一个调用 |
| `packages/agent/shared/ipcChannels.js` | 通道组工厂；既有四组不改名 |
| `packages/agent/preload/index.js` | 由通道组定义生成桥 |
| `packages/agent/electron/claude/orchestrator.js` | `PROVIDERS`、回退池、前缀表、新建中缀、启动窗口、zod enum、工具描述从注册项派生；dep 契约 JSDoc 补全 |
| `packages/agent/electron/db/schema.js`、`db/providerStorage/index.js`、`db/export/providerSql.js`、`db/export/systemExportIpc.js`、`db/import/systemImportIpc.js`、`db/import/ccSwitch.js` | 枚举与分支改为遍历注册项 |
| `packages/agent/electron/codehubSessionIndex.js`、`homeMetrics.js`、`sessionRegistry.js`、`sessionTitleUtils.js`、`tokenMetrics/normalizer.js` | 从注册项取回调 |
| `packages/agent/src/registry/agentRegistry.js`、`agentRegistryComponents.js`、`agentCommon/runtime/agentProtocol.mjs` | 定义新增 `transport` / `sessionKeyPrefix` / `orchestration` 字段；`VALID_PROVIDERS`、`VALID_AGENTS` 从定义派生 |
| `packages/agent/src/components/codeHub/SharedSettings.vue`、`codeHub/index.vue`、`agentCommon/OrchestratorPanel.vue` | 白名单、活动项目登记、标注与删除链路改为按注册表 |
| `packages/agent/src/components/agentCommon/components/ImportConfig.vue`、`ExportConfirmDialog.vue` | 分组与计数改为遍历注册表 |

### 3.2 标准设施：主进程（`packages/agent/electron/shared/`）

`cliEnvironment.js`、`cliHelpParser.js`、`panelStateStore.js`、`secretMask.js`、`cliEnvironmentIpc.js`、`cliOrchestrationDeps.js`、`conversationLog.js`、`jsonlHeadSummary.js`、`acp/`（`jsonRpcConnection.js`、`acpClient.js`、`acpPermission.js`、`acpSchema.js`）、stream-json transport 骨架、`authWindow.js`（从 `codebuddy/authWindow.js` 上提，参数化白名单域）。

### 3.3 标准设施：渲染端（`packages/agent/src/components/agentCommon/`）

`components/CliAgentPanelShell.vue`、`components/CliEnvironmentSetting.vue`、上提的 `ProjectTabs.vue` / `HistorySidebar.vue` / `MessageList.vue`、`composables/createAgentStreamComposable.mjs`、参数化的 tab / history adapter 工厂、`utils/historyHydration.mjs`、上提的 `queuedInputFlush` / `sessionRouting` / `toolNameMatchers` / `functionCallToolPreview` / `visibleUserMessages` 等 codeX 工具。

### 3.4 契约测试（`tests/`）

`provider-architecture-boundary`（T1）、`provider-capability-matrix`（T2）、`provider-stub-registration`（T3）；扩展 `ipc-channel-registry`（T4）；改写 `agent-registry-contract`（T6）；`tests/run-contract-tests.cjs` 的模式纳入 `codebuddy-*.test.*` 与新测试；`package.json` 的 `test` / `test:undef` 登记。

### 3.5 WorkBuddy（原 CodeBuddy）收敛

按 2.6 的清单。`packages/agent/electron/codebuddy/` 与 `packages/agent/src/components/codeBuddy/` 退化为差异模块 + 配置；旧路径保留 re-export 直到统一验收后一个版本。品牌名已是 WorkBuddy，内部标识仍是 `codebuddy`，收敛不改标识。

### 3.6 Codex 收敛

按 2.6 的三档。`packages/agent/electron/codex/environment.js`、`cliCapabilities.js`、`environmentIpc.js` 退化为配置；`codeX/index.vue`、`useCodexAgentStream.js`、两个 adapter 的 codex 工厂改为消费共享设施。特有逻辑不动。

### 3.7 Antigravity provider

`packages/agent/electron/antigravity/`（差异模块）：

| 文件 | 职责 | 来源 |
|---|---|---|
| `environment` 配置 | 候选名 `agy` / `agy.exe` / `agy.cmd`，安装目录 `%LOCALAPPDATA%\agy\bin` | 配置 |
| `capabilities` 规则 | `agy acp --help` 必须出现的选项；`agy login --status` 是否存在 | 配置 |
| `acpTransport.js` | 共享 ACP 客户端 + agy 专属部分：spawn 参数、env 注入、认证方法选择、`set_config_option` | 新写 |
| `streamTransform.js` | `session/update` → 归一事件（附录 B） | 新写 |
| `usageNormalizer.js` | agy usage → 四字段 | 新写 |
| `login.js` | `agy login --no-browser` 的托管：URL 提取、授权码回写、`--status` 检测 | 新写 |
| `quota.js` | `agy usage --json` 解析 | 新写 |
| `historyEvents.js` | 自持日志事件 → 消息 | 新写 |
| `panelProfile.mjs` | 面板 profile | 新写 |
| 设置页差异块 | 双通道卡片、模型与 effort、默认模式、配额 | 新写 |

`packages/agent/electron/providers/antigravity.js`（注册项）、`packages/agent/electron/db/providerStorage/antigravityShape.js`、`packages/agent/src/components/antigravity/`（面板薄壳、设置页、两个 adapter 各一行）、`tests/fixtures/antigravity/`（P0 产出）。

IPC 通道 `antigravity:<verb>-<noun>`，以 WorkBuddy 的 36 个为基线：去掉渠道移植 2 个，登录相关收敛为 `LOGIN_START` / `LOGIN_CANCEL` / `LOGIN_GET_STATUS`，新增 `GET_QUOTA`；`RESPOND_PERMISSION` 留到 P4。

### 3.8 编排器

Antigravity 接入时 `orchestrator.js` **零改动**（由 3.1 派生）。注册项里声明：`legacyFallback: false`、`sessionKeyPrefix: 'antigravity-session-'`、`createInfix: 'session-orch-ag-'`、`startupWindowMs: 8000`。

### 3.9 文档

`docs/provider-onboarding-guide.md`（已落盘，目标态）；`docs/provider-runtime-dependency-policy.md` 增加 Antigravity 决策行与 ACP transport 的说明；`docs/agent-architecture.md` §2 目录边界补充 `electron/shared/` 与 `electron/providers/`，§4.1 / §4.2 增加 Antigravity 的数据归属；`docs/index.md` 与 `CLAUDE.md` 的路由表登记接入指南。

## 4. 实施阶段与门禁

### 4.1 阶段

**P0 — 协议实测**（并行，只读；另行派发，本文不执行）

范围见附录 A。**门禁**：ACP 路线成立需要同时满足——至少一条鉴权通道可认证并完成一轮对话；图片输入可用；`session/load` 可恢复；用量有上报位置；`agy acp --help` 能力面清楚。任何一项不成立，回到 2.8 重估并上报用户。

**P0.5 — codeHub 底座平台化**（新增的独立阶段）

| 子阶段 | 内容 | 门禁 |
|---|---|---|
| P0.5a 契约成文与护航骨架 | `provider-onboarding-guide.md`；T1、T2 落地 | **已完成（2026-12-15）**：指南落盘；T1（`tests/provider-architecture-boundary.test.mjs`）与 T2（`tests/provider-capability-matrix.test.mjs`）以基线模式进门禁并全绿，对现有三家跑出现状缺口并固化为基线——T1 跨 provider 引用 18 条 + 命名缺口 7 个文件，T2 能力缺口 5 项；缺口登记表见指南第 12 节。变异验证通过（临时跨目录 import、删 i18n key、注释生产挂载均被准确报出）。既有缺口修补 4 项完成（contract 模式纳入 codebuddy、通道扫描覆盖全部组、codeBuddyDesc 核实无需修、orchestrator dep JSDoc 补全）。全量门禁不退化：npm test 1617 用例（+6）、contract 168 文件 1400 用例（+352）、build 通过 |
| P0.5b 主进程标准设施 | 2.5 的第 1–8 项与 stream-json 骨架；WorkBuddy 切为消费方 | 每项设施独立提交；WorkBuddy 既有 27 个测试文件零改动通过；全量四道门禁 |
| P0.5c 声明式注册与表驱动化 | 2.4 全部；T3 | 桩 provider 测试通过；claude / codex 指挥会话的既有编排用例零改动通过；通道注册表扫描覆盖全部通道组 |
| P0.5d 渲染端标准设施 | 2.5 的第 11–13 项与 adapter 参数化工厂；WorkBuddy、Codex 面板切为消费方 | 每项带变异验证；WorkBuddy 对 codeX 目录的跨 provider 引用清零；全量四道门禁 |
| P0.5e WorkBuddy 收尾与真实冒烟 | 面板、设置页、编排 dep 全部消费标准设施 | `docs/codebuddy-provider-plan.md` A.9 冒烟清单在真实应用回归无行为差异 |
| P0.5f Codex 收敛与全量回归 | 2.6 的 Codex 三档 | codex 既有测试零改动通过；全量四道门禁；codex 真实冒烟（新建、续聊、中止、删除、导入导出） |
| P0.5g 契约文档定稿 | 指南与实现对齐 | 指南每一项的状态与代码一致 |

**T — ACP 客户端与自持会话日志**（底座的标准 transport 之一）

`electron/shared/acp/` 四个模块；`conversationLog.js`（建在 `jsonlScan` 上）。
**门禁**：T7 用 P0 的真实录制锁协议；`electron/shared/acp/` 不含 agy 专属逻辑（T1 对此生效）；全量四道门禁。

**P1 — Antigravity 骨架（主进程可跑通）**

注册项；差异模块中的环境配置、能力规则、`acpTransport`、`streamTransform`、`usageNormalizer`；最小闭环（check-env、chat-send、chat-abort、metrics、会话日志追加写）；shape；单测。
**门禁**：`npm test` 全绿；主进程级冒烟脚本**经生产入口** `registerAgentIPCs` 注册（WorkBuddy 当年漏挂生产入口，单测全绿但真实应用不可用），跑通探测、配置、一轮流式对话、工具卡、用量、中止；T2 对 antigravity 全绿。

**P2 — Antigravity 完整会话体验**

会话历史（自持日志读写、尾窗截断、懒加载对位）；续聊（`session/load`，`-32002` 时回落新建并提示）；删除 / 重命名；中止的有界收尾；长驻进程崩溃后的重连与会话恢复；tokenMetrics 接入；双通道设置页（含应用内登录）；i18n；图标。
**门禁**：`npm test` + `npm run build` + 手动冒烟（新建 / 恢复 / 中止 / 删除会话、图片输入、重启后续聊不分叉、两条鉴权通道各跑通一轮、CLI 路径错误时原因可见）。

**P3 — Antigravity 编排接入**

注册项的 `orchestration` 字段；wiring 契约测试增加 antigravity 断言块。
**门禁**：`npm run test:contract`；claude / codex / WorkBuddy 既有编排用例零改动通过；从指挥会话向 antigravity 会话 send / wait / stop / rename / delete。

**审查与统一验收**

范围比 WorkBuddy 单独验收大：底座重构波及三个既有 provider，再加一个新 provider。
**门禁**：全量 `npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e`；WorkBuddy A.9 冒烟；codex 真实冒烟；Claude Code 不受影响的回归；Antigravity 冒烟清单；T1–T7 全绿。

**P4 — 增强**

权限确认卡片；`plan` 与 `thought chunk` 的渲染深化；steering；配额展示进状态栏；`session/fork`；网关 Gemini 入口的客户端部分（如做）；只读 SQLite 导入外部会话。

**P5 — 后续独立评估项**

WorkBuddy 迁移到 `codebuddy-acp-server`；Claude 面板是否纳入壳；本地协议转换代理。

### 4.2 关键路径与并行

- **关键路径**：P0.5a → P0.5b → P0.5d → P0.5e → 审查验收；Antigravity 这条线是 T → P1 → P2 → P3 → 审查验收，其中 T 依赖 P0 的真实录制，P1 依赖 P0.5b 与 P0.5c。
- **P0 与 P0.5 并行**：P0 只读、不改产品代码，P0.5 不等 P0 的结论。
- **P0.5 内部**：P0.5b 与 P0.5c 可分两个会话并行（接口先定：注册项的形状）；P0.5d 依赖 P0.5b 的产物；P0.5e 与 P0.5f 串行（用户指定的顺序：先 WorkBuddy 消费，再 Codex 消费）。
- **Antigravity 与 P0.5 后半并行**：T 可在 P0 录制到手后立即开始，只依赖 `electron/shared/acp/` 是新目录，不碰任何既有 provider；P1 等 P0.5b、P0.5c 完成。P2 的主进程部分与渲染端部分可分两个会话并行。
- **前置阻塞项**：P0 需要至少一条鉴权通道可用。API key 通道的默认端点不可达，订阅通道的端点可达性未测，所以「网络 / 端点方案」仍是 P0 的前置确认项（5.2）。

### 4.3 工作量估算（按 AI 开发周期）

估算方法【推断】：按阶段自下而上估轮次与会话，再与 codebuddy 的实际提交数、行数对照校准，不是实测记录。codebuddy 当时用了多少会话与轮次没有留下记录，这两项无法直接比对。

| 阶段 | 会话 | 轮次 | 小时 | 提交 | 约行数 |
|---|---|---|---|---|---|
| P0（并行，只读） | 1 | 40–55 | 6–8 | — | fixtures |
| P0.5a 契约成文与护航骨架 | 1–2 | 35–50 | 4–6 | 4–6 | 1.5k（文档 + 测试） |
| P0.5b 主进程标准设施 | 2 | 60–80 | 7–9 | 7–9 | 3k |
| P0.5c 声明式注册与表驱动化 | 2 | 65–90 | 8–10 | 7–10 | 3k |
| P0.5d 渲染端标准设施 | 3 | 90–120 | 10–13 | 10–13 | 4k（多为移动） |
| P0.5e WorkBuddy 收敛与真实冒烟 | 2 | 60–80 | 7–9 | 7–10 | 净 -1.5k |
| P0.5f Codex 收敛与全量回归 | 2–3 | 70–100 | 8–11 | 8–11 | 净 -1k |
| P0.5g 契约文档定稿 | 1 | 15–20 | 2 | 1–2 | — |
| **P0.5 小计** | **13–15** | **395–540** | **46–60** | **44–61** | **净 +9k** |
| T ACP 客户端与自持会话日志 | 1–2 | 45–60 | 5–7 | 5–7 | 2.5k |
| P1 Antigravity 骨架 | 1 | 30–40 | 4–5 | 4–6 | 2.5k |
| P2 Antigravity 完整会话体验 | 2 | 60–80 | 8–10 | 8–10 | 4.5k |
| P3 Antigravity 编排接入 | 1 | 10–15 | 1–2 | 2–4 | 1k |
| 审查与统一验收 | 3–4 | 120–160 | 10–14 | 30–40 | 4k |
| **合计（不含 P0、P4）** | **21–25** | **660–895** | **74–98** | **93–128** | **净增约 20–24k（测试约 10k）** |

- **日历跨度**【推断】：约 7–10 个提交日（WorkBuddy 单独是 3 个提交日分布在 6 个日历日内；本次范围是它的两倍多，且 P0.5e、P0.5f 必须串行）。实际受 P0 结论、网络方案与验收窗口影响。
- **相比「只接 Antigravity」多出来的部分**全部在 P0.5：WorkBuddy 之前那套（登录托管、渠道移植、编排）省下来的工作量，被底座平台化用掉了还有余。

**底座建成后，新增一个 CLI 型 provider 的预期成本**【推断】

以 codebuddy 的 8,550 行专属模块为参照，按底座建成后还剩什么来拆：

| codebuddy 专属模块 | 行数 | 底座建成后 |
|---|---|---|
| `environment`、`cliCapabilities`、`environmentIpc`、`panelState`、`secretMask`、`latestVersion` | 867 | 配置，约 100 行 |
| `cliTransport` | 423 | 骨架进底座，差异约 80 行 |
| `sessionScan` | 278 | 头读与缓存进底座，差异约 60 行 |
| `codebuddyAgent.js` | 1166 | handler 工厂与 dep 样板承接约 900 行，差异约 250 行 |
| `index.vue`、`useCodebuddyAgentStream`、历史对位、两个 composable | 2999 | 壳与 composable 承接，profile 约 100 行 |
| `APISetting.vue` | 925 | 环境检测块进底座，差异约 400 行 |
| 登录托管、渠道移植 | 830 | provider 特有，按需（标准 OAuth 托管进底座后更少） |
| `streamTransform`、`historyReader`、历史事件映射、运行态薄壳、登录状态模型等 | 1062 | 保持为差异模块 |
| codebuddy 目录之外的 34 个源码文件接线 | — | 0 |

合计约 **3.5–5.5k 行（测试 1.5–2.5k）、15–25 提交、3–5 会话、20–30 小时**，约为 codebuddy 的 1/4–1/6 行数、1/3–1/5 提交。

Antigravity 自身预计约 8k 行、14–20 提交，高于稳态值，因为它同时带来 ACP transport 与自持会话日志两项新设施——这两项计入 T 阶段，是给底座添的东西。

### 4.4 平台化的控制手段

| 手段 | 做法 |
|---|---|
| 分步 | P0.5 拆成 a–g 七个子阶段，每个子阶段内每个收敛点独立提交，可单独 revert |
| 契约测试先行 | P0.5a 先立 T1、T2，把现状缺口固化成清单，再动代码；之后每一步都受 T1、T2 约束 |
| 既有测试零改动 | 被收敛 provider 的测试文件不改一行即可通过，是行为保持的直接证据 |
| 变异验证 | 行为保持的重构，撤掉重构后对应用例按预期失败 |
| 真实冒烟 | WorkBuddy 面板收敛后按 A.9 的 56 项回归；Codex 收敛后做真实冒烟 |
| 可回退 | 旧路径保留 re-export 到统一验收后一个版本；面板切换到壳是单个提交；整条分支验收后才合回 `develop` |
| 范围封顶 | 以桩 provider 测试通过为「底座够扎实」的完成判据，达标即停，其余进 P5 |

## 5. 风险与开放问题

### 5.1 风险清单

**Antigravity 接入相关**

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | 国内网络可达性：API key 通道的默认端点直连超时【实测】；订阅通道的推理端点可达性未测【待P0】 | 阻塞 P0 与所有国内用户 | P0 两条通道都测；5.2 的网络方案 |
| R2 | `auto` 模式在 Windows 要求 Win11 24H2 + 2026-08 更新 + 个人账号 + terminal sandbox；商业 / 企业账号不可用【文档】 | 部分用户没有全自动档 | 能力探测后降级并提示 |
| R3 | 协议漂移：CLI 三周 14 版，默认自动更新；`session/fork`、会话列表、`set_config_option` 不在公开 schema | 升级后断裂 | 照政策的升级门禁：记录 `--version` 与 `agy acp --help`，T7 用真实 fixture 锁，不追新；设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true`【待P0】；设置页把当前版本与已验证基线对比 |
| R4 | 会话库是未文档化的 SQLite，仓库也没有 SQLite 引擎【盘点】 | 历史读取脆弱 | 2.10 自持日志；SQLite 只读列为 P4 可选项 |
| R5 | 订阅通道的凭据在系统凭据管理器【文档】 | — | MindCraft 不读凭据本体，只用 `agy login --status`；API Key 不落明文 |
| R6 | ACP 不能列出 / 恢复 App 与 IDE 的会话（`-32002`）【文档】 | 外部会话不可见 | 界面说明；MindCraft 自持会话索引 |
| R7 | SDK 是 Alpha | — | 不采用 |
| R8 | ACP 下是否上报 usage / cost 官方未说明；【非官方】称有「exact token usage」 | 可能没有 token 统计 | P0 必测；缺失时不展示，不估算 |
| R9 | API key 模式的功能边界（仅本地会话；`agy models`、`agy usage` 在该模式下的输出未知） | 模型列表与配额展示可能不可用 | P0 实测；不可用时模型列表退化为手工输入 |
| R10 | 【非官方】stream-json 引擎曾因 `--agent` 被按 4× 计配额后回滚 | 走套餐账号时配额策略可能再变 | ACP 引擎不传 `--agent`；用量以 `agy usage` 实测为准 |
| R11 | 两条鉴权通道切换时是否互相影响（`settings.json` 的 `modelProvider` 是否影响订阅通道） | 切换后不可用 | P0 实测；设置页切换前提示 |
| R12 | 本文的协议细节都来自文档与公开 schema，未经 agy 实测 | 设计可能落空 | 一切以 P0 为准；附录 A 列出每个设计点对应的实测项 |
| R14 | 长驻进程稳定性：一个 `agy acp` 进程服务多会话时的资源与串扰；`--process-per-session` 的隔离与回收策略不明 | 单会话崩溃波及全部会话 | P0 对比两种模式；run ownership 与重连按 claude 侧的 `runId` 模型 |
| R15 | 公开 schema 是 npm 包 0.4.5 的版本，不是 agy 的实现 | 扩展方法与字段名可能不同 | P0 录制 `initialize` 响应与全部往返；T7 用真实 fixture |
| R22 | 渠道体系没有 `gemini` 这个 `apiFormat`；网关没有 Gemini 入口 | 选项 B 需要两侧排期 | 已降为可选增强，不阻塞；P0 的端点抓包作为接口清单 |

**底座平台化相关**

| # | 风险 | 影响 | 控制 |
|---|---|---|---|
| R16 | 平台化是重构已有 provider 的面板与主进程接线，而 WorkBuddy 尚未真实验收 | 重构可能掩盖或引入行为差异 | 4.4 的七项手段：分步、契约测试先行、既有测试零改动、变异验证、真实冒烟、可回退、范围封顶 |
| R17 | 跨 provider 引用链（codeBuddy → codeX → claudeCode）在收敛过程中可能出现循环依赖或加载顺序问题 | 白屏、组件解析失败 | 上提分批，每批跑 `build` 与 `test:e2e`；T1 先对新增代码生效，再对存量生效 |
| R18 | 锁源码**原文**的既有测试（`shared-settings-provider-notification` 锁白名单表达式、`agent-registry-contract` 断言恰好 3 个、`orchestration-wiring-contract` 做源码切片）在表驱动化后必然要改 | 「既有测试零改动」与「表驱动化」冲突 | 列为「契约升级清单」，逐个登记、单独提交，改法放宽为行为断言；需用户认可（5.3 第 3 项） |
| R19 | 范围蔓延：底座化容易越做越大 | 工期失控 | 桩 provider 测试通过即停，其余进 P5 |
| R20 | 注册表的 `capabilities` 没有运行时读取方，面板行为按 provider 名硬编码【盘点】 | 改为按能力声明驱动会触及 codeX、codeBuddy 面板的大量分支 | 放在 P0.5d，逐项迁移，T2 护航 |
| R21 | Codex 的收敛深度缺少量化依据（相似度盘点未完成） | 承诺过多或过少 | 补齐之前只承诺档 1；档 2、3 等数字确认（5.2 第 6 项） |
| R13 | 工作树处于合并与更名进行中，另有会话在改 `homeMetrics`、`codeHub/index.vue` 与相关测试【实测】 | 平台化重构与并行改动在同一批文件上互相踩 | P0.5b 之后等合并完成、基线全绿再开始；P0.5 期间冻结既有 provider 的新功能（5.3 第 6 项） |

### 5.2 需要用户决定或协助的事项

**网络 / 端点方案（单列，P0 前置）**

| 选项 | 适用通道 | 需要什么 | 客户端成本 | 风险 |
|---|---|---|---|---|
| E. 订阅账号登录 + 代理 | 订阅 | 一个可用的 Google 账号；可用代理 | 低（应用内登录） | 推理端点可达性【待P0】；账号所在地区是否有权使用 Antigravity 由用户自查 |
| A. 自有 Google AI Studio Key + 代理 | API key | 一个 Key；可用代理 | 最低（spawn 已透传环境变量，设置页加一个可选的「代理地址」） | agy 是否遵循 `HTTPS_PROXY` 没有官方说明；【非官方】`dsh-bundle-antigravity-acp` 提供了「出网代理地址」设置，是正面旁证 |
| B. 网关新增 Gemini 原生协议入口 | API key 的可选增强 | 网关团队排期；P0 抓包给出路径、鉴权头、SSE 清单 | 中（新增 `apiFormat: gemini`） | 兼容面随 agy 版本变化 |
| C. 第三方 Gemini 协议中转 | API key 的兜底 | 无 | 零 | 密钥交给第三方 |
| D. 本地协议转换代理 | — | — | 最高 | 不做 |

**建议**：P0 把 E 与 A 两条都测，确认两条鉴权通道各自在国内网络下怎么跑通；B 作为可选增强另行排期，不绑定本次交付；C 零成本保留。需要用户确认：P0 用哪几条，以及是否推动 B。

**其它事项**

1. **本机安装 `agy`**：P0 的前置条件。官方脚本 `irm https://antigravity.google/cli/install.ps1 | iex`，装到 `%LOCALAPPDATA%\agy\bin`。需要用户授权安装。
2. **开发用凭据**：一个 Gemini API Key（API key 通道）；一个可用于登录的 Google 账号（订阅通道）。
3. **权限确认的顺序**：建议 P2 先对所有权限请求自动拒绝，P4 再做确认卡片。
4. **会话历史策略**：自持日志（推荐）还是只读 SQLite，P0 出结论后二选一。
5. **合并与基线**：请指挥会话在 develop 合并与更名完成后给出全量基线数字。
6. **是否补做 Codex 相似度盘点**：建议补做一次小范围的（只比 `cliTransport`、`cliCapabilities`、panel state 三处，约 1 个会话），用来定 Codex 的收敛深度。
7. **验收协助**：真实网络环境下的冒烟；统一验收的窗口。
8. **品牌素材**：现有 iconfont 里没有 Gemini / Antigravity / Google 相关的图标类，需要新增素材。
9. **顺带发现的缺口**（不阻塞，建议随 P0.5a 一并修）：`agent.codeBuddyDesc` 这个 i18n key 在注册表里被引用并被契约测试锁定，但两个 locale 文件里都不存在。

### 5.3 需要用户拍板的平台化取舍点

| # | 取舍点 | 选项 | 建议 | 理由 |
|---|---|---|---|---|
| 1 | Claude Code 面板是否纳入壳 | 纳入 / 不纳入 | 不纳入 | 16,752 行、SDK 型、有自有的运行态状态机与流式 composable；回归面是三个 provider 里最大的，而它没有「重复骨架」问题。只纳入 T2 矩阵，要求不破坏 |
| 2 | Codex 收敛深度 | 只做档 1 / 档 1+2 / 档 1+2+3 | 先承诺档 1；档 2、3 等相似度数字确认后做，默认全做 | 档 1 是叶子模块，风险低；档 3 动的是 3,815 行的面板，要有数字才好判断 |
| 3 | 「既有测试零改动」的例外 | 接受契约升级 / 不接受 | 接受 | 锁源码原文的测试在表驱动化后必然要改；改法是放宽为行为断言，比锁原文更稳 |
| 4 | `codex/cliTransport.js` 与 SQLite panel state 回填链路 | 收敛 / 不动 | 默认不动 | 前者是 codex 的核心路径且终态语义不同；后者与 codex 的会话一致性链路绑在一起 |
| 5 | 横向能力表驱动化的范围 | 含导入导出与 ccSwitch / 不含 | 含 | 这两处是 WorkBuddy 接入时「贯穿全文」的分支，不收敛的话下一个 provider 还要再写一遍 |
| 6 | P0.5 期间是否冻结既有 provider 的新功能 | 冻结 / 不冻结 | 冻结，只修 bug | 平台化与功能开发落在同一批文件上会互相踩 |
| 7 | 旧路径 re-export 的保留期 | 一个版本 / 立即删除 | 统一验收后一个版本 | 给回退留余地 |
| 8 | codeX 对 claudeCode 的引用（`ManagePlugins` / `ManageSkills` / `ToolAgent`） | 本期处理 / 随 Claude 的决策 | 随第 1 项，默认本期不处理 | 属于 claudeCode 组件的上提，动它等于动 Claude 面板 |
| 9 | 验收方式 | — | 用户已定：同一分支、统一验收 | 提醒：统一验收意味着 `develop` 要等整条分支，周期比 WorkBuddy 单独验收长 |

## 6. 验收标准（整体）

**底座**

1. `docs/provider-onboarding-guide.md` 每一项的状态与代码一致；按指南第 10 节的步骤接入一个桩 provider，平台文件零改动（T3）。
2. T1 全绿：`agentCommon/**`、`electron/shared/**`、`packages/agent/shared/**` 不 import 任何 provider 目录；provider 目录之间不互相 import；共享设施的文件名与导出名不含 provider 名。
3. T2 全绿：每个已注册 provider（Claude Code、Codex、WorkBuddy、Antigravity）在 H1–H22 每项都有接入点；i18n key 两种语言都存在；图标类有定义。
4. WorkBuddy 与 Codex 的既有测试文件零改动通过（契约升级清单内的除外，逐个登记）。
5. WorkBuddy 面板收敛后，`docs/codebuddy-provider-plan.md` A.9 冒烟清单在真实应用回归无行为差异；Codex 真实冒烟（新建、续聊、中止、删除、导入导出）通过。
6. Claude Code 行为不变：既有测试与全量门禁通过。
7. 全量 `npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e` 通过。
8. 接入指南登记到 `docs/index.md` 与 `CLAUDE.md` 的路由表；`docs/agent-architecture.md` 更新目录边界。

**Antigravity**

9. 设置页可探测 / 配置 `agy` 路径，健康检查含版本展示与已验证基线对比；未安装时有安装指引。
10. 两条鉴权通道各自可跑通一轮对话；设置页写明两者的计费区别、配额来源与功能差异；`agy login --status` 的检测结果可见；应用内登录可用（【待P0】确认可行后）。
11. 新建 antigravity 会话：流式文本、思考卡、工具卡、图片输入、中止、续聊全链路可用；长驻进程崩溃后会话可恢复，不出现永久「运行中」。
12. 侧栏会话管理（列表 / 删除 / 重命名 / 标题提取）对 antigravity 会话生效；重启应用后历史可恢复且续聊不分叉。
13. token 统计按 2.13 的口径展示；agy 不提供的量不显示；任何数字都不估算。
14. `mindcraft-orchestrator` 可 send / wait / stop / rename / delete antigravity 会话；claude / codex 指挥会话的既有回退与歧义行为与 `develop` 逐项一致。
15. 共享 ACP 层不含 agy 专属逻辑，T7 用 P0 的真实录制护航。
16. `docs/provider-runtime-dependency-policy.md` 增加 Antigravity 决策行与 ACP transport 的说明；`docs/agent-architecture.md` §4.1 / §4.2 增加 Antigravity 的数据归属。

## 附录 A：P0 协议实测清单（计划）

> 执行方：会话「Antigravity P0实测」，报告写入 `docs/local/antigravity-p0/report.md`，fixtures 写入 `tests/fixtures/antigravity/`（README 记录每个文件的录制条件与 agy 版本）。每项对应正文的一个设计点。

**环境与网络**

| # | 目的 | 命令 / 做法 | 录制 | 要确认的结论 |
|---|---|---|---|---|
| A1 | 安装与版本 | `irm https://antigravity.google/cli/install.ps1 \| iex`；`agy --version`；`agy --help`；`agy acp --help` | `version.txt`、`help.txt`、`acp-help.txt` | 实际安装路径、是否为独立 exe、flag 清单（含 `-r` 是否存在） |
| A2a | 订阅通道的端点 | 代理下用订阅账号跑一轮对话，记录 agy 访问的域名与路径 | `endpoints-subscription.md` | 推理端点是否直连可达、是否需要代理（R1） |
| A2b | API key 通道的端点 | 代理下用 API key 跑一轮对话，记录域名、路径、鉴权头、SSE 形态 | `endpoints-apikey.md` | agy 是否遵循 `HTTPS_PROXY` / `NO_PROXY`；调用面清单（选项 B 的接口清单） |
| A3 | 自动更新 | 设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true` 后观察 | `auto-update.md` | 该变量是否生效、是否影响功能 |

**鉴权：API key 通道**

| # | 目的 | 做法 | 录制 | 结论 |
|---|---|---|---|---|
| B1 | `modelProvider` 生效方式 | 分别只设 `GEMINI_API_KEY`、加 `--settings '{"modelProvider":"gemini"}'`、ACP `authenticate{methodId:'gemini-api-key'}`、写 `settings.json` | 每种的输出 | 四条路径哪些可用（决定 2.11） |
| B2 | 未认证行为 | 无 Key 无登录态运行 | 输出与退出码 | 错误形态（headless 退出码、ACP `-32000`） |
| B4 | 自定义端点 | 设 `GOOGLE_GEMINI_BASE_URL` 指向本地记录型服务 | 请求样例 | 端点变量是否生效、请求路径与头 |
| B5 | API key 模式边界 | `agy models`、`agy usage --json` | 输出 | 该模式下模型列表与配额的可用性（R9） |

**鉴权：订阅账号通道**

| # | 目的 | 做法 | 录制 | 结论 |
|---|---|---|---|---|
| B3 | 登录态检测 | 已登录、未登录、凭据过期三种状态下跑 `agy login --status` | 输出与退出码 | 检测信号是否稳定 |
| B6 | 应用内登录的机器形态 | spawn `agy login --no-browser`，记录 stdout / stderr | `login-no-browser.txt` | URL 与提示语的格式、等待授权码的输入方式、超时；授权码与回调 URL 是否都能通过 stdin 接受 |
| B7 | 登录的结果形态 | 完成一次登录；再做一次取消与一次超时 | 输出与退出码 | 成功 / 取消 / 超时各自怎么表现（2.11 的应用内登录依据） |
| B8 | 登出 | `agy logout` 后跑 `agy login --status` 与一轮对话 | 输出 | 登出后两条通道的表现 |
| B9 | ACP 复用登录态 | 已登录状态下 `authenticate{methodId:'oauth-personal'}`，不触发浏览器流程 | 往返 | 是否复用缓存凭据 |
| B10 | 订阅账号下的模型与配额 | `agy models`、`agy usage --json`；开关 `useG1Credits` | 输出 | 模型清单、配额字段形态（设置页配额展示的依据） |
| B11 | 账号类型的影响 | 确认本机账号是个人还是商业 / 企业 | 记录 | 对 `auto` 模式与 `unsandboxed` 规则的影响（R2） |
| B12 | 两通道切换 | 先启用订阅通道再切 API key 通道，再切回 | 每步的输出 | `modelProvider` 是否影响订阅通道（R11） |

**ACP 握手与会话**

| # | 目的 | 做法 | 录制 | 结论 |
|---|---|---|---|---|
| C1 | 握手 | 最小 node 脚本 spawn `agy acp`，`initialize` | `acp-initialize.json` | `protocolVersion`、`agentCapabilities`（`loadSession`、`promptCapabilities.image`）、`authMethods`、`_meta` 扩展 |
| C2 | 一轮对话 | `session/new` → `session/prompt` → 收齐 `session/update` → 响应 | `acp-basic.jsonl`（完整往返） | 事件顺序、文本是否增量、`stopReason`、usage 报在哪里 |
| C3 | 图片输入 | prompt 带 `image{data,mimeType}` | `acp-image.jsonl` | 是否接受、模型是否识别图片内容 |
| C4 | 工具调用 | 让模型读文件、改文件、跑命令 | `acp-tools.jsonl` | `tool_call` / `tool_call_update` 的字段形态 |
| C5 | 思考与计划 | 触发 `agent_thought_chunk`、`plan` | `acp-thought.jsonl` | 增量形态与字段 |
| C6 | 续聊 | `session/load` 同一 `sessionId` | `acp-resume.jsonl` | 是否不回放历史；加载不存在 / App 会话时的 `-32002` |
| C7 | 模式与模型 | `session/set_mode`、`session/set_model`、`set_config_option` | `acp-mode-model.jsonl` | 各方法的参数名、可选值、是否生效 |
| C8 | 中止 | turn 进行中 `session/cancel` | `acp-cancel.jsonl` | 收尾事件形态、挂起权限请求是否需回 `cancelled` |
| C9 | 权限请求 | `default` 模式下触发需批准的操作 | `acp-permission.jsonl` | `session/request_permission` 的 options 形态；挂起时 turn 的表现 |
| C10 | 进程模型 | 默认与 `--process-per-session` 各开多个 session | `acp-process-model.md` | 进程数、空闲回收、单会话崩溃的影响面（R14） |
| C11 | 进程崩溃恢复 | 运行中杀掉 agy 进程后重启并 `session/load` | 记录 | 恢复是否可行、未落盘内容是否丢失 |

**用量**

| # | 目的 | 做法 | 录制 | 结论 |
|---|---|---|---|---|
| D1 | usage 位置 | 从 C2–C4 的往返里找 usage | 标注在 fixture README | ACP 下是否有 usage、报在 `_meta` 的哪个键 |
| D2 | 口径 | 对比多轮的 usage 数值 | `usage-samples.json` | `input_tokens` 是否含 `cache_read_tokens`；`output_tokens` 是否含 `thinking_tokens`；每轮值还是累计（2.13） |

**会话落盘**

| # | 目的 | 做法 | 录制 | 结论 |
|---|---|---|---|---|
| E1 | 库位置 | 运行后查找 `%APPDATA%`、`%LOCALAPPDATA%`、`~/.gemini` 下新增的文件 | `storage-location.md` | SQLite 文件路径、journal 模式 |
| E2 | 表结构 | 用只读方式打开，导出 schema | `storage-schema.sql` | 表、消息体编码（JSON 还是 blob） |
| E3 | 并发只读 | agy 运行中用只读连接查询 | 记录 | 是否可行（R4 的备选方案依据） |
| E4 | `agy conversations list` | 带 `--limit`、`--sort`，尝试 `--json` | `conversations-list.txt` | 输出字段、是否支持 JSON |
| E5 | 会话可见范围 | 两条通道产生的会话是否同库；headless 产生的会话能否被 ACP `session/load`；App / IDE 会话是否同库 | 记录 | 各表面的会话是否互通（R6） |

**headless 对照**

| # | 目的 | 命令 | 录制 | 结论 |
|---|---|---|---|---|
| F1 | 三种输出格式 | `agy -p "<prompt>" --output-format text` / `json` / `stream-json` | `basic-text.txt`、`basic-json.json`、`basic-stream.jsonl` | 信封是扁平还是嵌套；事件全集 |
| F2 | 续聊 | `--conversation <id>`、`-c` | `resume-stream.jsonl` | 是否延续上下文、`conversation_id` 是否不变 |
| F3 | 图片 | stdin stream-json 发 image block | `image-attempt.jsonl` | 确认被拒（exit 1） |
| F4 | 软拒绝 | `default` 模式下让模型跑命令 | `soft-deny.jsonl` | stderr 提示内容、turn 是否继续 |
| F5 | 沙箱可用性 | 本机 `auto` 模式是否可用 | `auto-mode.md` | 2026-08 更新与 sandbox 状态（R2） |

**稳定性**

| # | 目的 | 做法 | 录制 | 结论 |
|---|---|---|---|---|
| G1 | 长任务 | 跑 10 分钟以上的任务 | 记录 | 是否有超时、断流 |
| G2 | 配额耗尽 | （若可行）触发限额 | `quota-exhausted.jsonl` | 错误形态，用于界面提示 |

## 附录 B：ACP → 统一消息模型映射【推断，待P0 校准】

输出与 WorkBuddy 的事件转换同构（`assistant` / `item.*` / `turn.completed` / `system`），渲染端沿用同一套卡片处理。

| ACP 事件 | 归一事件 |
|---|---|
| `agent_message_chunk`（text） | `{type:'assistant', message:{content:[{type:'text', text}]}}`，按增量逐条追加 |
| `agent_thought_chunk` | `{type:'item.updated', item:{type:'reasoning', text}}` |
| `tool_call`，`kind=execute` | `item.started` + `command_execution`（`call_id = toolCallId`） |
| `tool_call`，`kind=edit` / `delete` / `move` | `item.started` + 文件变更卡（带 `locations` 与 diff 内容） |
| `tool_call`，其它 kind | `item.started` + `function_call` |
| `tool_call_update`，`status=completed/failed` | `item.completed`，按状态回填输出与失败标记 |
| `plan` | todo / 计划项（P4 深化） |
| `current_mode_update` | `system` 模式变更提示 |
| `session/prompt` 响应 `stopReason=end_turn` | `turn.completed{success:true}` |
| `stopReason=cancelled` | `turn.completed{success:false, subtype:'aborted'}` |
| `stopReason=refusal/max_tokens/max_turn_requests` | `turn.completed{success:false}` + error item |
| JSON-RPC error `-32000` / `-32002` / 其它 | `system/error`（打码后）+ `turn.completed{success:false}` |
| `session/request_permission` | P2：自动拒绝并落 system 提示；P4：权限卡片 |

## 附录 C：来源清单（2026-12-15 抓取）

**官方文档**

- `https://antigravity.google/docs/plans`、`/docs/settings?tab=cli`、`/docs/permissions`、`/docs/sandbox`
- `https://antigravity.google/docs/cli/reference`、`/docs/cli/headless`、`/docs/cli/using`、`/docs/cli/acp`、`/docs/cli/troubleshooting`、`/docs/cli/artifacts`
- `https://antigravity.google/docs/ide/extensions/acp`、`/docs/migration/claude-code`
- `https://antigravity.google/docs/sdk/reference`、`/docs/sdk/streaming`、`/docs/sdk/sessions`、`/docs/sdk/policies`、`/docs/sdk/lifecycle`、`/docs/sdk/local-models`、`/docs/sdk/models`
- `https://pypi.org/pypi/google-antigravity/json`
- 未抓到：`/docs/cli/best-practices`（抓取时限流）、`/docs/authenticate`（404）、`/docs/sdk/tools`（未抓取）

**协议 schema**

- `@zed-industries/agent-client-protocol@0.4.5` 的 `schema/schema.json`，经 `cdn.jsdelivr.net` 取得后本地只读解析。`agentclientprotocol.com` 与 `raw.githubusercontent.com` 本机不可达。

**非官方**

- npm readme：`pi-antigravity` 0.17.0、`@estebanforge/pi-antigravity-bridge` 1.23.3、`@ycodium-ai/agent-antigravity` 0.2.7729、`dsh-bundle-antigravity-acp` 2.1.3
- npm 元数据：`@agentclientprotocol/sdk` 2.15.0、`@tencent-ai/codebuddy-code` 2.191.1

**仓库与实测**

- `docs/codebuddy-provider-plan.md` 及 WorkBuddy（原 CodeBuddy）源码、共享层、`orchestrator.js`、生产入口
- 2026-12-15 的只读盘点，原始记录在 `docs/local/antigravity-eval/inventory.md`：全仓接线点（34 个源码文件 + 34 个测试文件）、既有共享设施、13 项公共骨架现状、横向能力矩阵、测试基础设施
- 用户提供的本机网络与网关实测（2026-12-15）
- 本机环境：`agy` 未安装、Node v22.11.0、Python 3.12.7、Electron 36.9.2

## 附录 D：变更记录

- 2026-12-15 初版：ACP 主通道、`GEMINI_API_KEY` 鉴权、`feature/codehub-expansion` 同分支开发；P0 实测另行派发；渠道方案建议。
- 2026-12-15 修订一（定位升级）：按用户要求把方案从「接一个 provider」改为「先把 codeHub 做成底座」。新增独立阶段 P0.5「codeHub 底座平台化」与「底座够扎实」的可验证定义；新增接入契约 `docs/provider-onboarding-guide.md`；新增 WorkBuddy 与 Codex 的收敛清单、平台化风险与取舍点；重排阶段并重算估算；鉴权改为双通道并重；网关 Gemini 入口降为 API key 通道的可选增强；P0 清单补订阅登录相关项。
- 2026-12-15 已知未完成：Codex 与 WorkBuddy 的重复骨架相似度没有量化（盘点在会话结束时中止），`docs/local/antigravity-eval/inventory.md` 第 C 节与本文 1.12 标「待补」；Codex 的收敛深度在补齐之前只承诺档 1。
- 2026-12-15 P0.5a 完成：T1/T2 以基线模式进门禁。实测修正两处盘点口径——① 跨 provider 引用比盘点多：除渲染端 codeBuddy→codeX（10 个目标文件 13 条 import）与 codeX→claudeCode（3 条）外，主进程还有 codexAgent.js 与 codebuddyAgent.js 各一条 require `./claude/orchestrator`，合计 18 条；② `agent.codeBuddyDesc` 双语词条已随更名提交补上，无需再修。T2 新发现真实 i18n 缺口：`codeX/HistorySidebar.vue` 引用 `agent.refreshList`/`agent.rename` 与实际词条 `chat.*` 错配（登记基线，P0.5d 清零）。T1 命名缺口新增登记 `ipcChannels.js` 的通道组常量（P0.5c 保留别名后再评估）。既有缺口修补：contract 模式纳入 25 个 codebuddy 测试文件（全绿）、通道扫描覆盖 CODEBUDDY 组（无新增硬错误）、orchestrator dep JSDoc 补 `deleteSessionArtifacts`/`peekRunRouting`。提交：631190c、df93541、9e6fb90、59ea9ee、a313900。
