# Antigravity Provider 集成开发方案（开发前评估）

> Created: 2026-12-15
> Status: **P1、P2、P3 与统一验收完成，已合回 develop（2026-12-16）**
> 参照政策: `docs/provider-runtime-dependency-policy.md`
> 接入契约: `docs/provider-onboarding-guide.md`（目标态，随 P0.5 落地）
> 估算基准: `docs/codebuddy-provider-plan.md`（P0 → 独立验收，77 提交 / 20,861 行 / 6 个日历日）
> P0 实测: **已完成（agy v1.5.31，两阶段）**。第一阶段 `docs/local/antigravity-p0/report.md`，真实模型第二阶段 `docs/local/antigravity-p0/report-phase2.md`，逐项修订依据 `docs/local/antigravity-p0/plan-deltas.md`；脱敏录制在 `docs/local/antigravity-p0/raw/`（含 `raw/phase2/`），后续按报告归档建议迁入 `tests/fixtures/antigravity/`。反代对接报告：`docs/local/antigravity-proxy/report.md`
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

**A. 新建标准设施（13 项）**：`cliEnvironment`、`cliHelpParser`、`panelStateStore`、`secretMask`、`cliEnvironmentIpc` + `CliEnvironmentSetting`、`cliOrchestrationDeps`、备选的 `conversationLog`、`jsonlHeadSummary`、ACP 客户端、stream-json transport 骨架、`createAgentStreamComposable`、历史水合对位、`CliAgentPanelShell` + profile。明细见 2.5。P0 后 Antigravity 的主历史来源已改为官方 transcript，自持日志不再是必建主路径。

**B. 既有重复收敛**：WorkBuddy 16 处、Codex 11 处，明细见 2.6。`agentCommon` 与 `electron/shared` 现有的 `sessionRuntimeState`、`jsonlScan`、`cliExecutor`、`shellPathHelper`、`localDerivedCache` 直接消费，不重造。

**C. 平台表驱动化（6 处）**：主进程 provider 注册项与通道组工厂；preload 桥由通道组生成；生产入口循环挂载；编排器的 provider 列表、回退、前缀表、zod enum 从注册项派生；横向能力（导入导出、ccSwitch、providerStorage、db 枚举、会话索引、首页用量、标题提取、共享设置通知、编排面板、活动项目登记）遍历注册项；i18n 双语与图标资源校验。

**D. 契约测试（4 项）**：架构边界扫描、同级能力覆盖矩阵、桩 provider 测试、既有缺口修补（contract 模式纳入 codebuddy 测试、通道注册表扫描全部通道组、补 `agent.codeBuddyDesc`）。

### 0.4 新估算

不含 P0 与 P4：约 **93–128 提交、21–25 个 AI 会话、660–895 轮、74–98 小时**。其中底座平台化（P0.5）约 44–61 提交，是最大的一块。底座建成后，新增一个 CLI 型 provider 的稳态成本预计 **3.5–5.5k 行、15–25 提交、20–30 小时**，对照 codebuddy 的约 20k 行、77 提交。均为推断，依据见 4.3。

### 0.5 Antigravity 的集成形态与鉴权

- **集成形态：ACP（`agy acp`）为主通道，已经真实模型验证**。agy v1.5.31 经账号反代验证了多轮上下文、长回复分片、工具调用与 diff、权限双向确认、取消、图片输入、思考块、运行时切换模型/模式、`session/load` 历史回放与 `session/list` 全量会话列表。headless stream-json 定位为辅助通道（环境/能力探测、只读一次性任务）；图片输入与权限批准只能走 ACP【实测：P0 第二阶段】。
- **鉴权主路径：账号反代（服务器集中部署、内部使用）+ AI Studio API key（可选）+ 订阅登录检测（兼容）**。CLIProxyAPI v8.1.27 已完成 15 次 agy 运行、0 次 OAuth；客户端注入 `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL`，headless 另加 `--settings` 与 `--print-timeout 30s`，不写用户 settings.json【实测：反代报告 §6、P0 `plan-deltas.md` §2/§7】。
- **会话历史主路径：官方 `transcript_full.jsonl` + `session/load` 回放 + `session/list`**。P0 证实 `session/load` 实际会回放用户、回复与思考，`session/list` 可列全量会话；文本 transcript 可读，无需解析 SQLite protobuf。MindCraft 自持会话日志降为备选【实测：P0 第二阶段 §6、§8】。

### 0.6 当前主要不确定性

1. **ACP 用量问题已解决**：每轮用量位于 `session/prompt.result.usage`，回合末 `usage_update._meta.antigravity.turnUsage` 与其一致，`usage_update.used/size` 可驱动上下文占用；headless 与 ACP 的 total 口径不同，必须分别归一【实测：P0 第二阶段 §10】。
2. **国内网络的模型流量阻塞已由账号反代解除**：agy 经反代时无需直连 Google，反代不可达会重试到超时，所以发送前必须探活；真实官方 Gemini 端点（非反代）行为仍未验证【实测：反代报告 §6.6/§6.8】。
3. **仍未验证**：真实 `agy login/logout` 及登录态落盘位置、官方端点、`session/fork`、elicitation、子代理、`accept-edits`、`--dangerously-skip-permissions`、`--json-schema`、多 agy 并发、无控制台未认证 headless、间歇性启动挂起成因（完整清单见附录 A）。
4. **Codex 与 WorkBuddy 的重复度仍待量化**，Codex 的收敛深度要等这组数字。

## 1. 背景调研事实

### 1.1 产品表面

| 表面 | 要点 | 来源 |
|---|---|---|
| CLI `agy` | Windows 安装 `irm https://antigravity.google/cli/install.ps1 \| iex`，装到 `%LOCALAPPDATA%\agy\bin`；文档抓取时最新 v1.5.30，**P0 实际安装并验证 v1.5.31**（单文件 exe，Google 签名）。三周内从 v1.5.16 快速迭代 | 【文档 + 实测】 |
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

P0 已用 `agy --help` 核实：`-r/--resume` 存在；`--mode` 的帮助只列 `accept-edits, auto, plan`，显式传 `--mode default` 会警告（default 由空值/`agentMode:""` 表示）。help 输出在 **stderr**；多余位置参数可能被忽略并直接执行，transport 不得拼接未校验参数【实测：第一阶段 §2】。

环境变量：P0 实测使用 `GEMINI_API_KEY`、`GOOGLE_GEMINI_BASE_URL`；`AGY_CLI_DISABLE_AUTO_UPDATE` 未找到可用的关闭开关，不纳入实现假设。自动更新检查实测 TTL 为 **15 分钟**，能力探测结果不得长期缓存【实测：第一阶段 §4】。

### 1.3 headless 模式【文档】cli/headless

- 输出事件三种，以顶层 `event` 区分：`init`、`step_update`、`result`。P0 已确认每行是**嵌套** `{"event":"…","conversation_id":"…","<event>":{…}}`，载荷取同名键【实测：第一阶段 §8】。
- `result` 与 `json` 信封同形：`conversation_id`、`status`、`response`、`error`、`duration_seconds`、`num_turns`、`structured_output`、`json_schema`、`usage{input_tokens, output_tokens, thinking_tokens, cache_read_tokens, total_tokens}`；软拒绝另有 `denied_actions`。
- `status` 取值：`SUCCESS` / `ERROR` / `CANCELED` / `INTERRUPTED` / `INVALID` / `WAITING` / `RUNNING`。成功 exit 0，失败非零。
- stdin 流式会话：`{"event":"user","message":{"content":"..."}}`；`content` 只支持 text block，图片块实测 `ERROR` + exit 1。`response` 是当前轮，`num_turns` / `usage` / `duration_seconds` 是**会话累计**；当轮用量取最后一个 step。
- `step_type` 除 `user_input/agent_response/tool/checkpoint` 外，实测 resume/continue 还有 `system_message`；模型发起工具调用时先出现无 `text_delta` 的 `agent_response` 步，再到 tool 步。
- 没有 `session_id`（叫 `conversation_id`）、没有 cost、没有 `is_error` / `subtype`、没有 thinking 增量事件。

### 1.4 ACP【文档】ide/extensions/acp + 公开 schema + P0 实测

**P0 对 agy v1.5.31 的实测补充/纠偏**：`initialize` 返回 protocolVersion 1、`promptCapabilities.image:true` 与 `sessionCapabilities{resume,close,load,list,fork,additionalDirectories}`；`session/new` 直接返回 25 个模型、三档模式和 configOptions。实测到 10 种 `session/update`：available_commands_update、usage_update、session_info_update、current_mode_update、config_option_update、agent_message_chunk、agent_thought_chunk、tool_call、tool_call_update、user_message_chunk。**agy 的权限 options 只有 allow_once/reject_once**，没有公开 schema 中的 always 选项；**`session/load` 实际回放历史**；`session/list` 存在但不按 cwd 过滤；usage 位于 `session/prompt.result.usage` 与 `usage_update._meta.antigravity.turnUsage`。这些以 P0 录制为准。

以下为文档与公开 schema 的原始事实：- 公开 schema（`@zed-industries/agent-client-protocol@0.4.5`【实测】经 CDN 取得并解析）里的方法：`initialize`、`authenticate`、`session/new`、`session/load`、`session/prompt`、`session/cancel`、`session/update`、`session/request_permission`、`session/set_mode`、`session/set_model`、`fs/*`、`terminal/*`。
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

- `settings.json` 里 `"modelProvider":"gemini"` + `GEMINI_API_KEY`；自定义端点用 `GOOGLE_GEMINI_BASE_URL`；`customModels` 的 `modelName` 形如 `gemini-api://<base_url>/models/<model>`。P0 已证实：headless 用 `--settings '{"modelProvider":"gemini"}'` 即可，ACP 只需环境变量（`authenticate` 可省），**都不写 settings.json**。
- 边界：仅个人账号；「applies to local conversations and commit message generation only」；App 不支持 BYO endpoint（CLI 支持）。
- 计费：走 Gemini API 的按量计费，不走套餐配额；与订阅套餐配额的具体关系以官方计费页为准，真实官方端点行为未实测。

**配置与更新**【文档】settings / troubleshooting

- `~/.gemini/antigravity-cli/settings.json`（有 schema），只写与默认值不同的键；`--settings` 的覆盖不保存。hooks / MCP / plugins 在 `~/.gemini/config/` 或 `<workspace>/.agents/`。
- 权限规则：`action(target)`，`deny > ask > allow`；动作有 `read_file`、`write_file`、`read_url`、`execute_url`、`download_url`、`command`、`mcp`。
- 自动更新检查实测 TTL 为 **15 分钟**；P0 未找到关闭开关，不能假设存在禁用更新环境变量【实测：第一阶段 §4】。

**网络**

- 【实测，用户提供】`antigravity.google` 可达（安装脚本与 schema 均 200）；`generativelanguage.googleapis.com` 直连超时；本机没有代理环境变量。
- 【实测】`agentclientprotocol.com` 与 `raw.githubusercontent.com` 不可达（ECONNREFUSED / ECONNRESET），`cdn.jsdelivr.net` 可达。
- 【实测】账号反代已解除主路径的模型流量阻塞：agy 经 `GOOGLE_GEMINI_BASE_URL` 指向反代后，模型请求只到反代，不需直连 Google；15 次 agy 运行 0 次 OAuth。反代自身到 Google 的上游代理在服务端配置。真实官方端点（非反代）行为仍未验证。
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
- 本机 Windows 11 build 26300，P0 的 ACP `session/new` 只返回 default / accept-edits / plan，`set_mode(auto)` 返回 **-32602**；因此产品不展示 auto。headless auto 与沙箱本体仍未单独实测【实测：P0 第二阶段 §5】。

### 1.8 会话存储与配额【文档 + P0 实测】

- P0 已定位三类存储：每会话 `conversations/<id>.db`（WAL + protobuf blob）、全局 `conversation_summaries.db`（WAL，标题/preview/workspace_uris/FTS5）、每会话文本 `brain/<id>/.system_generated/logs/{transcript.jsonl,transcript_full.jsonl}`。首版只使用 ACP `session/list` 与 `transcript_full.jsonl`，不解析 protobuf。
- `transcript_full.jsonl` 的 `tool_calls.args` 类型正常；普通 `transcript.jsonl` 会过度转义。图片原文件在 `brain/<id>/.user_uploaded/`，由 `USER_INPUT.media` 关联。
- `agy conversations list` 可列 ID / SIZE / MODIFIED / STATUS / TITLE；ACP `session/list` 返回 sessionId/cwd/title/updatedAt 且不按 cwd 过滤。
- 配额查询：`agy usage --json`（v1.5.22+）。反代 v8.1.27 没有 Antigravity 配额提供方，只能提供请求级计数，不能把计数当成套餐剩余额度【实测：反代报告 §4.4】。

### 1.9 第三方集成旁证【非官方】（npm readme，2026-12-15）

| 包 | 版本 | 与本方案相关的结论 |
|---|---|---|
| `pi-antigravity` | 0.17.0 | 严格走 `agy acp`；经 `session/load` 恢复；`agent_thought_chunk` 流式思考 |
| `@estebanforge/pi-antigravity-bridge` | 1.23.3 | 双引擎（ACP 默认、stream-json 回退）；称在 agy 1.5.3 上 ACP 有「exact token usage」；stream-json 引擎经 `--agent` 走，曾被按 4× 计配额后于 2026-11-30 回滚（`antigravity-cli#1890`） |
| `@ycodium-ai/agent-antigravity` | 0.2.7729 | Google 登录流程：启动 `acp --login` → 展示链接 → 用户把授权码或回调地址经 stdin 送回；可为每个 provider 指定私有账号目录 |
| `dsh-bundle-antigravity-acp` | 2.1.3 | `agy` 最低 1.5.28、实测基线 1.5.30；设置页提供「出网代理地址」；额度展示为「5 小时 / 每周」百分比窗口 |

### 1.10 本机与仓库现状【实测】

- 本机：P0 前 `agy` 未安装；现已在 `%LOCALAPPDATA%\agy\bin\agy.exe` 安装并实测 **v1.5.31**。Node v22.11.0；Python 3.12.7；Electron 36.9.2。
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

**落地结果（P0.5c + 主进程余项，2026-12-15）**。上表除「导入导出 / ccSwitch」外均已落地：

- 主进程注册项落在 `packages/agent/electron/providers/<id>.js`，组合根 `providers/index.js`；通道组工厂 `defineChannelGroup` / `registerChannelGroup` 落在 `ipcChannels.js`，新 provider 的 preload 桥由通道组的桥接声明生成（既有三家的手写桥未迁移）。
- 编排核心上提为 `packages/agent/electron/shared/orchestrator.js`，`claude/orchestrator.js` 保留为 re-export 垫片；T1 的 B1/B2（codex / codebuddy 反向引用 claude）随之清零。
- 会话索引、会话库、标题提取的通用路径、用量归一、共享设置通知、编排面板、活动项目登记均按注册表派生。
- T3（`tests/provider-stub-registration.test.cjs`）的结论：注册一个假 provider 后，26 项能力探测全绿；H10 导入导出、H11 ccSwitch 仍未由注册项派生并登记为基线。「run_mode 缺省值取目标 provider」与 H16 首页用量表驱动均已修复并转为硬断言。逐项见指南第 4、5、12.7 节。
- 新增一个 CLI 型 provider 的实际步骤（通道组模块 + `ipcChannels.js` 一行登记 + 注册项 + 组合根一行 + 渲染端定义）见指南 4.1；通道组登记行的写法有一个加载环陷阱，见指南 4.3。

### 2.5 标准设施清单与落点

| # | 设施 | 落点 | 替代的重复 | 消费方 |
|---|---|---|---|---|
| 1 | `cliEnvironment`（路径探测 + 健康检查） | `electron/shared/` | 两份 `environment.js` | WorkBuddy、Codex、Antigravity |
| 2 | `cliHelpParser`（选项簇解析 + 版本归一） | `electron/shared/` | 两份 `cliCapabilities.js` 的公共部分 | 同上 |
| 3 | `panelStateStore`（原子写 JSON） | `electron/shared/` | `codebuddy/panelState.js`、未导出的 `writeJsonAtomic` | WorkBuddy、Antigravity |
| 4 | `secretMask` | `electron/shared/` | `codebuddy/secretMask.js` | WorkBuddy、Antigravity |
| 5 | `cliEnvironmentIpc` + `CliEnvironmentSetting` | `electron/shared/`、`agentCommon/components/` | 三份 `environmentIpc.js`、三份设置页环境检测块 | 三家 CLI 型 |
| 6 | `cliOrchestrationDeps`（dep 样板 + 程序化派发前置） | `electron/shared/` | 三家 agent 里各一份的程序化入口 | 全部 |
| 7 | `conversationLog`（**备选**的 MindCraft 自持会话日志） | `electron/shared/`，建在 `jsonlScan` 上 | — | Antigravity（仅官方 transcript 不可用时；主路径见 2.10） |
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

### 2.8 集成形态：ACP 主通道（P0 已验证）

**P0 定案**：主通道是长驻 stdio 的 `agy acp`。真实模型已经验证多轮、工具、权限、图片、`session/load` 回放、`session/list`、取消与用量；headless 仅用于环境/能力探测（`--version`、help、`login --status`）与 CI 式只读一次性任务。**图片输入和需要权限批准的操作只能走 ACP**：headless stdin 图片块会 `ERROR` + exit 1，需要批准的操作会经 `result.denied_actions` 软拒绝【实测：`plan-deltas.md` §1/§3/§4】。

| 维度 | CLI headless stream-json（辅助） | ACP（`agy acp`，主通道） | Python SDK（不采用） |
|---|---|---|---|
| 图片输入 | 不支持，stdin 只收 text block【实测】 | `{type:'image',data,mimeType}` 已识别真实图片【实测】 | 支持【文档】 |
| 进程模型 | 每轮一个进程，或 stdin 长驻；每轮 CLI + 内嵌 language server | 长驻进程 + 多 session；`--process-per-session` 的隔离行为仍未验证 | Python 进程 + `localharness` 子进程 |
| 续聊 | `--conversation <id>` / `-c`，同 id、上下文延续 | `session/load`，**实际回放历史**且上下文完整【实测】 | `save_dir` + `conversation_id` |
| 权限确认 | 无；软拒绝后 exit 0 | `session/request_permission` 双向应答，允许/拒绝均已实测【实测】 | `policy.ask_user(handler)` |
| 运行时切换模式 / 模型 | 不支持 | `session/set_mode`、`session/set_model`、`set_config_option` 已实测 | 需新建 Agent |
| 用量上报 | step 级本轮、result 会话累计 | `session/prompt.result.usage` 本轮；`usage_update._meta.antigravity.turnUsage`【实测】 | `usage_metadata`【文档】 |
| 新增运行时依赖 | 无 | 无 | **Python 运行时 + 42.8 MB 二进制** |
| MindCraft 现有基础 | spawn + JSONL 可复用部分骨架，但 transform 独立 | 共享 ACP 客户端已另行开工 | 零基础，且无 Python 先例 |

对照 `docs/provider-runtime-dependency-policy.md`：

1. **用户自装的外部可执行文件**：CLI 与 ACP 都满足。SDK 要在 Electron 应用里引入 Python 解释器与 `localharness`。
2. **保留 MindCraft 自己的 run ownership、transcript 恢复与生命周期对账**：SDK 是完整的 agent 循环封装，会把这三件事让渡给外部库，这正是政策否决 Codex SDK 的理由。
3. **SDK 随 MindCraft 升级且走门禁**：SDK 仍是 Alpha（0.1.24，自 2026-05 的 0.1.0 起 7 个月仍在 0.1.x）。
4. **CLI 探测 `--version` 与 help**：ACP 能力直接读 `initialize`（protocolVersion、agentCapabilities、authMethods），模型/模式读 `session/new`，不必用 `agy models` 试跑。
5. **渠道移植**：现有渠道以 OpenAI Chat / Responses 与 Anthropic 协议为主；agy 需要 Gemini 原生协议。账号反代提供该协议，MindCraft 客户端只配置自定义端点与 key，不把现有 OpenAI 端点误当作 agy 端点。

**transform 分两套、共用消息模型**：`acpSessionTransform` 处理 ACP JSON-RPC 与 10 种 `session/update`；`headlessStreamTransform` 处理嵌套的 `init/step_update/result`（含 `system_message`、`denied_actions`）。事件与 usage 口径不同，不共用解析器【实测：`plan-deltas.md` §1/§6】。

**ACP 客户端的实现**：自写零依赖的最小 JSON-RPC 客户端【估算：约 600–800 行含测试】，用 P0 的真实录制做契约测试。备选是官方 `@agentclientprotocol/sdk` 2.15.0；若采用，按政策的 Application SDK 门禁处理。

### 2.9 ACP 客户端：底座的标准 transport 之一

放在 `packages/agent/electron/shared/acp/`，不出现 agy 专属逻辑，用 P0 的真实录制做契约测试。WorkBuddy 以后切到 `codebuddy-acp-server`（`@tencent-ai/codebuddy-code` 的 bin 之一）列为后续独立评估项，不计入本次范围。

| 模块 | 职责 |
|---|---|
| `jsonRpcConnection.js` | spawn 任意 ACP agent；ndjson 分帧；请求 id 关联与超时；通知分发；agent→client 请求的分发；进程退出、stderr 尾窗、关闭 |
| `acpClient.js` | `initialize` / `authenticate` / `session/new` / `session/load` / `session/prompt` / `session/cancel` / `set_mode` / `set_model`；按 session 订阅 `session/update`；挂起权限请求的取消语义 |
| `acpPermission.js` | 权限请求策略：自动允许 / 自动拒绝 / 转交 UI；agy 只提供 `allow_once` / `reject_once`，「本会话不再询问」由 MindCraft 的会话级策略实现，不写 agent 官方 settings |
| `acpSchema.js` | 方法名、`sessionUpdate` 变体、`ToolKind`、`ToolStatus`、`StopReason` 常量 |

与 claude 侧 `Query` 生命周期对齐：逻辑 terminal、transport 关闭、`agent_done` 是三个边界；每个 run 持有 `runId`，旧 finalizer 不碰替换后的 run。

### 2.10 会话历史：官方 transcript + ACP 回放与列表（P0 后定稿）

**主路径改为「`transcript_full.jsonl` 读历史 + `session/load` 恢复并渲染回放 + `session/list` 建会话索引」**，不再以 MindCraft 自持会话日志为主。依据：P0 第二阶段 §6 证实 `session/load` 会回放 `user_message_chunk`、整条 `agent_message_chunk` 与 `agent_thought_chunk`，load 后上下文完整；§6 同时证实 `session/list` 返回全量会话；§8 证实文本 transcript 已足够恢复工具、思考与媒体，无需解析 SQLite protobuf。官方文档「load 不回放历史」的说法以本机 agy v1.5.31 实测为准【实测：`plan-deltas.md` §4/§5】。

| 职责 | 实测结论与实现决策 |
|---|---|
| 会话列表 | ACP `session/list` 返回 `{sessions:[{sessionId,cwd,title,updatedAt}]}`；**传 cwd 也不过滤**，MindCraft 按 cwd 自行过滤。agy 自动标题可直接使用；摘要库 `conversation_summaries.db` 只作后备 |
| 历史文件 | 每会话 `~/.gemini/antigravity-cli/brain/<conversation_id>/.system_generated/logs/transcript_full.jsonl`，作为 `filePath` 与 historyReader 主来源 |
| transcript 版本 | `transcript.jsonl` 的 `tool_calls.args` 会字符串化并过度转义；**选 `transcript_full.jsonl`**，其 args 类型正常。只有拿不到 full 时才对普通版做去转义 |
| 历史步骤 | 按 `USER_INPUT`、`PLANNER_RESPONSE`（文本、thinking、tool_calls、token 字段）、`GENERIC`（工具结果，DONE/ERROR/CANCELED）、`SYSTEM_MESSAGE` 四类映射到统一消息模型 |
| 用户文本与媒体 | `USER_INPUT.content` 里的 `<USER_REQUEST>`、`<ADDITIONAL_METADATA>`、`<USER_SETTINGS_CHANGE>` 包装通过共享 `stripSystemContextTags()` 体系统一剥离；图片按 `media:[{mime_type,uri}]` 从 `brain/<id>/.user_uploaded/` 还原 |
| 恢复会话 | `session/load` 返回与新会话相同的 models/modes/configOptions，并回放历史。回放通知必须标为历史、与磁盘历史/当前内存消息去重，不能当成新生成再追加一次；不存在的 id 返回 `-32002`，再按失败/新建策略处理 |
| SQLite | 每会话 `conversations/<id>.db` 为 WAL + protobuf blob，**不解析**。若后备读取摘要库，只用 `mode=ro` + `busy_timeout`，不用 `immutable=1`；只读打开 WAL 仍会创建/更新 `-shm`。主路径直接读追加写的 transcript 文本 |

**MindCraft 自持会话日志降为备选**：只在官方 transcript 缺失、版本漂移导致不可读，或需要保存 agy 未落盘的 MindCraft 编排上下文时启用；不再作为 T 阶段的必建主路径。用户在 MindCraft 之外使用同一 CLI 数据目录产生的 ACP/headless 会话，可通过 `session/list` 发现；App/IDE 会话不能列出或加载的限制不变【文档 + P0 实测】。

**数据归属**：官方 transcript、会话库与上传媒体仍由 agy 持有，MindCraft 只读，不往 `~/.gemini` 写 sidecar；会话标题、映射与 UI 状态仍写 MindCraft `userData`。`docs/agent-architecture.md` §4.1 / §4.2 按此补 Antigravity 一行。

### 2.11 鉴权与就绪判定：账号反代主路径

**主路径 = 账号反代（服务器集中部署，内部使用）+ AI Studio API key（可选）+ 订阅登录检测（兼容）**。不再把「在每台机器上完成 Google OAuth」作为产品主路径。

| 路径 | 定位与实测状态 | 就绪判定 | 计费与凭据边界 |
|---|---|---|---|
| **账号反代** | 主路径。CLIProxyAPI v8.1.27 + Pro 订阅账号，agy headless/ACP 共 15 次运行 **0 次 OAuth**；P0 第二阶段又通过真实模型验证完整 ACP 能力 | 反代探活 + key 存在；`agy login --status` 仍可显示未登录，属于正常的两套登录态 | 消耗反代所绑订阅账号的套餐配额。OAuth 凭据由服务器持有；MindCraft 不读 token 本体，只保存/注入分发的反代 key |
| **AI Studio API key** | 可选。注入方式已用 mock 与反代验证；**真实官方 Gemini 端点未验证** | key 存在 + 端点探活；默认官方端点国内直连超时 | Gemini API 按量计费；Key 只回传存在性，不回明文 |
| **订阅登录检测** | 兼容项，不做应用内 OAuth 产品化 | `agy login --status`（exit 0 已登录 / 1 未登录）；已登录、过期、登出行为仍未实测 | 用户若已自行登录，可复用 agy 缓存登录态；MindCraft 不读凭据本体 |

**统一注入方式**：

```text
GEMINI_API_KEY=<反代 key 或 AI Studio key>
GOOGLE_GEMINI_BASE_URL=<服务基址，不带 /v1beta>
agy acp
agy -p … --settings '{"modelProvider":"gemini"}' --print-timeout 30s
```

- ACP 有环境 key 时 `authenticate{gemini-api-key}` 可省；headless 必须带会话级 `--settings`。**不写用户的 `~/.gemini/antigravity-cli/settings.json`**【实测：`plan-deltas.md` §2】。
- **transport 必须内置就绪判定与 OAuth 守护**：未就绪时绝不 spawn headless 对话进程。未登录且非 API Key 模式的 10 种 `-p` 组合都打印 OAuth 链接并挂起、stdout 为零，与官方「快速失败」文档相反；守护需监视 stderr 的 `Authentication required` / `Please visit the URL`，命中即杀整棵进程树、标记该配置且不重试。守护只是兜底，不能阻止 agy 同时自行打开浏览器。
- **反代探活前置**：反代不可达时 agy 会重试到 `--print-timeout`（exit 3），不退回登录；发送前探活失败应立即给出明确错误，不让用户等到超时。真实模型 5–20 秒，headless 默认 `--print-timeout 30s`，长输出/旗舰模型再放宽。
- **启动看门狗**：曾观察到间歇性启动挂起（连 `--version` 也无输出，成因未定），transport 对「启动后 N 秒无输出」要有超时、杀进程树与可读错误。
- ACP 未认证时 `session/new` 返回 `-32000 Authentication required`，不触发 OAuth，界面直接报凭据未就绪。
- `GOOGLE_GEMINI_BASE_URL` **不带 `/v1beta`**；agy 自拼 `/v1beta/models/<基名>:streamGenerateContent?alt=sse`。反代必须认识 agy 默认模型基名 `gemini-3.1-pro-preview`（配置 `fork:true` 别名）或显式选择受支持模型；agy 请求 URL 只带基名，不带思考档位。
- agy 经反代时模型流量无需直连 Google；遥测/更新检查可走系统代理，可选 `NO_PROXY=127.0.0.1,localhost` 保持回环直连。反代自身到 Google 的上游代理由服务端配置，不由 MindCraft 客户端猜测。

### 2.12 渠道方案：服务器集中部署账号反代

按用户最新决定，形态定为：**在服务器集中部署 CLIProxyAPI，订阅账号登录一次，按人 / 按机器分发 key，供用户自己的多台机器与员工内部使用，不对外公开**。多账号轮询由服务端用于额度扩容。它不是「把请求转换给别的模型」的本地协议转换代理，而是把订阅账号包装成 Gemini 原生端点，agy 仍运行自己的 agent 循环。

| 层 | 方案 |
|---|---|
| MindCraft 客户端 | 只配置**自定义端点 + key**，经 `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL` 注入；发送前探活。无需在各客户端重复做 Google OAuth，也无需为反代单独发明一套渠道 UI |
| 服务端 | 集中部署 CLIProxyAPI，持有 OAuth 凭据、管理订阅账号与模型别名、执行多账号轮询、按人/机器签发和吊销 key、记录用量与可用性。仅绑定受控内网地址并配置访问控制，不暴露到公网 |
| 管理界面 | **先用反代自带管理页**；若未来自研管理界面，放在 **mindcraft-web 的 admin 模块**（mindcraft-admin 已合并进 mindcraft-web），不在桌面端堆一套服务器管理功能 |
| 个人用户备选 | 本地 sidecar 形式的 CLIProxyAPI（回环端点 + 本地登录 + 本机 key），作为没有集中服务器时的备选；其二进制管理、进程托管与凭据保护另行做产品化评估，不是 P1 前置 |
| 可选增强 | AI Studio 官方 key 直连（真实官方端点未验证）；MindCraft 网关未来新增 Gemini 原生协议入口，作为自定义端点的另一预设，仍不阻塞本次交付 |
| 不做 | 把 agy 请求转换到现有 OpenAI / Anthropic 渠道上的本地协议转换代理（agy 的工具集与系统提示面向 Gemini，换模型后质量不可控） |

**对接约束已实测**：基址不带 `/v1beta`；agy 实际调用 `POST /v1beta/models/<基名>:streamGenerateContent?alt=sse`，不先 `countTokens` 或列模型；默认模型基名必须有别名或显式换模型；反代不可达时 agy 重试到超时，客户端必须提前探活。

**服务端风险必须明示**：CLIProxyAPI 是非官方第三方接入，存在服务条款、账号风控与供应链风险；OAuth refresh token 以明文 JSON 存于服务端，scope 含 `cloud-platform`，需做服务器文件权限、备份与访问控制；工具默认绑定全部网卡，集中部署前必须改成受控监听并启用管理鉴权。多账号轮询只用于内部额度扩容，不构成绕过服务限制的对外服务。产品化前需法务/商务评估，详见反代报告 §8。

### 2.13 用量归一（P0 实测定稿）

UI 语义固定：`in = regular input + cache creation`，`out`，`cache`，`context`。agy 的 **input 已扣除缓存读、output 已含 thoughts**，不要再减 cache 或重复加 thinking；`cachedWriteTokens` / cache creation 实测恒 0。

| UI 字段 | headless | ACP |
|---|---|---|
| `in` | `input_tokens`（= `promptTokenCount − cachedContentTokenCount`） | `inputTokens` |
| `out` | `output_tokens`（= candidates + thoughts） | `outputTokens`（已含 `thoughtTokens`） |
| `cache` | `cache_read_tokens` | `cachedReadTokens` |
| cache creation | 0 | `cachedWriteTokens`，实测恒 0 |
| `context` | 无当前上下文指标，不展示 | `usage_update.used / size`（实测 `size = 1048576`）直接驱动上下文指示 |

**取数位置与累计口径**：

| 通道 | 当轮用量 | 累计值 / 校验 |
|---|---|---|
| headless | **最后一个 step 的 `step_update.usage`**；长回复按 `step_index` 聚合 ACTIVE 分片 | `result.usage`、`num_turns`、`duration_seconds` 是会话累计（`--conversation` 与 stdin 多轮均如此），不得用于当轮状态栏。`result.response` 仍是当轮 |
| ACP | `session/prompt.result.usage`；回合末 `usage_update._meta.antigravity.turnUsage` 与其一致 | `totalTokens = inputTokens + outputTokens + cachedReadTokens`，且 `usage_update.used == totalTokens` |

两条通道的 total **只用于一致性校验，不直接喂 UI**：

- headless：`total_tokens = input_tokens + output_tokens`，**不含缓存读**。
- ACP：`totalTokens = inputTokens + outputTokens + cachedReadTokens`，**含缓存读**。

同一会话若混用两个 total，会差一个 `cachedReadTokens`。归一模块放在主进程，按通道分别实现，作为注册项的一部分供 tokenMetrics normalizer 使用【实测：P0 第二阶段 §10、`plan-deltas.md` §6】。

### 2.14 权限模式映射（P0 实测定稿）

**run_mode 只提供三档：`default` / `accept-edits` / `plan`，不展示 `auto`**。本机 agy v1.5.31 的 `session/new` 只返回这三档，`set_mode(auto)` 实测返回 `-32602 "Auto mode is not available: it needs the OS terminal sandbox and may not be rolled out to you yet"`【实测：P0 第二阶段 §5】。

| MindCraft run_mode | agy 行为 | UI 说明 |
|---|---|---|
| `default` | 模式描述为按权限设置询问；2026-12-16 的 ACP workspace `write_file` 实测未发请求便直接落盘 | 只在 agy 实际发出 `request_permission` 时显示权限卡；直接落盘不记为“用户确认通过” |
| `accept-edits` | 自动批准工作区文件编辑，命令仍按策略处理 | 本次实测 workspace 写入同样直接完成；命令请求仍须交给用户 |
| `plan` | 先规划；ACP `current_mode_update=plan` 已透传，但本次上游仍允许 `write_file` 直接完成 | 不把 plan 当成只读强制执行边界，也不把 plan 伪装成 default |

**2026-12-16 写权限语义复核**：在不经过 MindCraft 的真实 ACP 探针中，initial default、重复 `set_mode(default)`、`accept-edits` 的 workspace `write_file` 均为 `in_progress → completed`，没有 pending / `session/request_permission` 且文件真实创建；`plan` 有真实 `current_mode_update=plan`，但在该上游环境中也直接写入。官方 `permissions.md` 同时说明 active project 内读写可免提示、`write_file` 为 “Ask (Auto-allowed in workspace)”；CLI settings 又描述 default 的 interactive diff review，因此不能仅凭模式文案推断 ACP 一定请求写确认。P0 原始录制 `raw/phase2/b1-tools-permissions/acp.io.jsonl` 也证明另一工作区/权限上下文里 default `write_file` 可以真实发出请求。结论是 MindCraft 必须原样透传模式并处理**实际到达**的请求，不能在工具执行后伪造权限卡，也不能把 workspace 自动编辑或 plan 直接写入夸大为写权限确认通过；非工作区、ask/deny 规则等场景仍由上游权限规则决定。

**权限请求只有两项**：`allow (allow_once)` 与 `deny (reject_once)`，没有 `allow_always` / `reject_always`。客户端应答形态为 `result:{outcome:{outcome:'selected',optionId:'allow'|'deny'}}`。未决时 turn 挂起，但其它 ACP 方法仍可应答；transport 必须保证无 UI 时也能默认拒绝，不能让会话永久等待。

- **「本会话不再询问」由 MindCraft 策略实现**：会话级自动允许 / 自动拒绝规则保存在 MindCraft 自有配置，不写 agy settings；也可以由用户显式选择 `--dangerously-skip-permissions` 的受控运行方式（该 flag 本身尚未实测）。
- 权限卡片是 ACP 顺带获得的增强项，不是 headless 可替代能力。P2 先实现不挂起的 allow/deny 应答链路与保守默认；P4 再完善权限卡片和「本会话不再询问」UI，届时把 `capabilities.approvals` 置为 `true`，面板壳按能力声明启用。
- headless 的权限结果另按 `result.denied_actions:[{action,display_name}]` 显示软拒绝：exit 0、response 可能为空、工具步不一定有 error，不能按退出码或 `tool_info.error` 判定【实测：P0 第二阶段 §7】。

### 2.15 Git 与分支

- 分支 `feature/codehub-expansion`，WorkBuddy 更名与 Antigravity 同一分支，统一验收后合回 `develop`。
- 提交信息前缀：`feat(platform)`、`refactor(agentCommon)`、`refactor(shared)`、`feat(acp)`、`feat(antigravity)`。
- P0.5b 之后的每一步都必须等 develop 合并与品牌更名完成、全量基线全绿之后才能开始。

### 2.16 明确不做

- 不集成 Python SDK，不打包 Python 运行时。
- 不解析 agy 每会话 SQLite 库里的 protobuf，也不引入原生 SQLite 依赖；主历史来源是 `transcript_full.jsonl`。摘要库若作后备只读，按 2.10 的 WAL 约束执行。
- 不把 MindCraft 自持会话日志作为首版主历史来源；它只保留为官方 transcript 不可用时的备选。
- 不捆绑或热更新 `agy`。
- 不写 `~/.gemini` 下的官方配置；API Key / 反代模式经环境变量与会话级 `--settings` 注入已实测可行。
- 不把应用内 Google OAuth 作为产品主路径；订阅登录只检测兼容，账号反代的登录在服务端完成。
- 本期不动 Claude Code 的内部逻辑；不强行动 Codex 的特有逻辑。
- WorkBuddy 迁移到 `codebuddy-acp-server`、恢复 App / IDE 会话、把 agy 请求转换到其它模型协议的本地代理，均不在本次范围。

### 2.17 与 codebuddy 的差异清单（逐项）

| # | 维度 | codebuddy 现状 | Antigravity（ACP） | 对实现的影响 |
|---|---|---|---|---|
| 1 | 传输与进程模型 | 每轮 spawn，prompt 经 stdin，`result` 后有界收尾 | 长驻 `agy acp`，一个进程可服务多个 session | 运行态从「每轮一个进程」变成「进程 + session」两级 |
| 2 | 事件 schema | Claude Code 同源：`assistant`（完整文本块）、`tool_result`、`result` | `session/update`：文本与思考都是增量；工具是「卡」模型 | 事件转换独立实现（附录 B） |
| 3 | 会话标识 | `session_id`，从 `system/init` 回读 | `conversation_id`（UUID）；没有 `session_id` | 三层身份不变；换绑检测靠 `session/load` 是否报 `-32002` |
| 4 | 错误判定 | 退出码恒 0，靠 `result.is_error` | JSON-RPC error + `stopReason` + 进程退出码 | 多源判定 |
| 5 | 用量字段 | 四字段齐全，本轮值 | ACP `result.usage` 本轮；headless step 本轮、result 累计；两通道 total 口径不同 | 按 2.13 分通道归一；ACP `used/size` 驱动上下文 |
| 6 | 权限模式与软拒绝 | 两档 `run_mode`，无权限通道 | ACP 三档 default / accept-edits / plan，权限请求暂停 turn；headless 软拒绝到 `denied_actions` | 不展示 auto；权限只有 allow/deny，会话级免再问由 MindCraft 实现 |
| 7 | 图片输入 | stdin 里的 base64 image block | ACP prompt 的 `image{data, mimeType}`；headless 不支持 | 图片附件组件照常使用，必须走 ACP |
| 8 | 会话落盘 | jsonl 目录，删文件即删会话 | 每会话 SQLite（WAL + protobuf）+ 官方 `transcript_full.jsonl` + 上传媒体目录 | 历史以官方 full transcript 为主，列表用 `session/list`；不解 protobuf |
| 9 | 续聊 | `-r <sessionId>`，新进程 | `session/load`，**实测回放历史**且上下文完整 | 回放标历史并去重，不当新生成追加 |
| 10 | 登录 | pty 托管 TUI 提取授权 URL | 主路径是服务端账号反代；AI Studio key 可选；agy 订阅登录仅检测兼容 | 不做应用内 OAuth；反代与 agy 是两套登录态 |
| 11 | 配额 | CLI 未暴露查询接口 | `agy usage --json`；反代只有请求计数、无 Antigravity 配额提供方 | 配额能力按实际通道降级，不伪造剩余额度 |
| 12 | 配置目录 | `~/.codebuddy/` | `~/.gemini/antigravity-cli/` 等 | MindCraft 不写；headless 用会话级 `--settings` |
| 13 | 模型清单 | 硬编码 16 个官方模型 | ACP `session/new` 返回 25 个模型及 thought_level；`set_model` 可切换 | 模型列表直接读 ACP，无需 `agy models` |
| 14 | 自动更新 | 无 | 默认开启，检查 TTL 15 分钟；未找到关闭开关 | 能力缓存不超过 TTL，按真实 fixture 锁协议 |
| 15 | 网络 | 腾讯与自定义端点 | Google 官方端点国内不可直达；账号反代已实测可解 | 主路径用集中反代，客户端发送前探活 |

会话库的实测结构已明确：每会话 WAL SQLite 的 payload 是 protobuf blob，摘要库存标题、cwd、preview 与 FTS；首版无需解析它们。后续仍需关注 compact 后 transcript 完整性、App / IDE 会话不可见限制、以及多目录会话的 cwd 归属（附录 A 标出未验证项）。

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

`cliEnvironment.js`、`cliHelpParser.js`、`panelStateStore.js`、`secretMask.js`、`cliEnvironmentIpc.js`、`cliOrchestrationDeps.js`、备选的 `conversationLog.js`、`jsonlHeadSummary.js`、`acp/`（`jsonRpcConnection.js`、`acpClient.js`、`acpPermission.js`、`acpSchema.js`）、stream-json transport 骨架、`authWindow.js`（从 `codebuddy/authWindow.js` 上提，参数化白名单域）。Antigravity 的官方 transcript 读取复用 `jsonlScan`，不再把 `conversationLog.js` 列为 T 阶段必建项。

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
| `environment` 配置 | 候选名 `agy` / `agy.exe` / `agy.cmd`，安装目录 `%LOCALAPPDATA%\agy\bin\agy.exe`；help 在 stderr | 配置 |
| `capabilities` 规则 | `--version`、help、`login --status` 快速探测；ACP 能力以 `initialize`、模型/模式以 `session/new` 为准；能力缓存不超过 15 分钟更新 TTL | 新写 |
| `readiness.js` | 反代探活 + key 存在、`login --status` 订阅登录检测；OAuth 守护、启动无输出看门狗；未就绪不启动 headless 对话 | 新写 |
| `acpTransport.js` | 共享 ACP 客户端 + agy 专属部分：spawn 参数、`GEMINI_API_KEY` / `GOOGLE_GEMINI_BASE_URL` 注入、`set_config_option`；进程树管理 | 新写 |
| `acpSessionTransform.js` | 10 种 `session/update` + 工具/权限/load 回放 → 归一事件 | 新写 |
| `headlessStreamTransform.js` | 辅助通道的嵌套 `init/step_update/result`，含 `system_message` 与 `denied_actions` | 新写 |
| `usageNormalizer.js` | 按 ACP / headless 两通道归一；step 级当轮、result 累计、ACP `used/size` 上下文 | 新写 |
| `historyReader.js` | 读取官方 `transcript_full.jsonl`，按四类 step 映射、剥包装、还原 media；不解 SQLite protobuf | 新写 |
| `sessionIndex.js` | ACP `session/list` + cwd 过滤 + 标题；后备摘要库只读 | 新写 |
| `quota.js`（P4 可选） | `agy usage --json` 或反代请求计数；不把请求计数伪装成套餐配额 | 新写 |
| `panelProfile.mjs` | 面板 profile；run_mode 仅 default / accept-edits / plan | 新写 |
| 设置页差异块 | 反代端点/key 主卡片、AI Studio key 可选卡片、订阅登录检测、模型与 thought_level、三档模式 | 新写 |

`packages/agent/electron/providers/antigravity.js`（注册项）、`packages/agent/electron/db/providerStorage/antigravityShape.js`、`packages/agent/src/components/antigravity/`（面板薄壳、设置页、两个 adapter 各一行）。P0 脱敏录制当前在 `docs/local/antigravity-p0/raw/`，按两阶段报告的归档建议整理为 `tests/fixtures/antigravity/`（区分真实模型与 mock 响应）。

IPC 通道 `antigravity:<verb>-<noun>`，以 WorkBuddy 的 36 个为基线：去掉渠道移植 2 个与应用内 OAuth 登录托管，保留 `LOGIN_GET_STATUS`（仅订阅登录检测），新增 `GET_QUOTA`（P4 可选）与 `RESPOND_PERMISSION`（P2 最小 allow/deny 链路，P4 完整权限卡片）。

### 3.8 编排器

Antigravity 接入时 `orchestrator.js` **零改动**（由 3.1 派生）。注册项里声明：`legacyFallback: false`、`sessionKeyPrefix: 'antigravity-session-'`、`createInfix: 'session-orch-ag-'`、`startupWindowMs: 8000`。

落地后的字段名（P0.5c）：`sessionKeyPrefix` 是注册项的顶层字段（不放在 `orchestration` 里），上文的 `createInfix` 在代码里叫 `createPrefix`；完整形状见指南 4.1。原 S4 已修复：编排核心在调用方不传 `run_mode` 时按目标 provider 的 `runMode.default` 取值，目标未声明时保持旧回退；Antigravity 的 default / accept-edits / plan 可独立声明。

### 3.9 文档

`docs/provider-onboarding-guide.md`（已落盘，目标态）；`docs/provider-runtime-dependency-policy.md` 增加 Antigravity 决策行与 ACP transport 的说明；`docs/agent-architecture.md` §2 目录边界补充 `electron/shared/` 与 `electron/providers/`，§4.1 / §4.2 增加 Antigravity 的数据归属；`docs/index.md` 与 `CLAUDE.md` 的路由表登记接入指南。

## 4. 实施阶段与门禁

### 4.1 阶段

**P0 — 协议实测（已完成：两阶段 / 9 项关键结论，agy v1.5.31）**

第一阶段完成安装、help/settings、未认证形态、OAuth 守护依据、mock 请求与事件、目录/SQLite/transcript；第二阶段经账号反代完成真实模型的 ACP 多轮、工具/权限、取消、图片、思考/模式/模型、load/list、headless 对照、transcript 与用量口径验证。报告：`docs/local/antigravity-p0/report.md`、`report-phase2.md`；逐项结论与 P1 决策：`plan-deltas.md`。录制在 `raw/` 与 `raw/phase2/`，后续按报告归档建议整理为 `tests/fixtures/antigravity/`。

**门禁结果**：ACP 路线成立——反代通道可认证并完成真实对话；图片输入可用；`session/load` 可恢复且回放历史；用量位置与口径已定；`agy acp --help` 与 `initialize` 能力面已录制。headless 图片/权限限制、auto 不可用等约束已回写，不再按原文档假设开发。

**P0.5 — codeHub 底座平台化**（新增的独立阶段）

| 子阶段 | 内容 | 门禁 |
|---|---|---|
| P0.5a 契约成文与护航骨架 | `provider-onboarding-guide.md`；T1、T2 落地 | **已完成（2026-12-15）**：指南落盘；T1（`tests/provider-architecture-boundary.test.mjs`）与 T2（`tests/provider-capability-matrix.test.mjs`）以基线模式进门禁并全绿，对现有三家跑出现状缺口并固化为基线——T1 跨 provider 引用 18 条 + 命名缺口 7 个文件，T2 能力缺口 5 项；缺口登记表见指南第 12 节。变异验证通过（临时跨目录 import、删 i18n key、注释生产挂载均被准确报出）。既有缺口修补 4 项完成（contract 模式纳入 codebuddy、通道扫描覆盖全部组、codeBuddyDesc 核实无需修、orchestrator dep JSDoc 补全）。全量门禁不退化：npm test 1617 用例（+6）、contract 168 文件 1400 用例（+352）、build 通过 |
| P0.5b 主进程标准设施 | 2.5 的第 1–8 项与 stream-json 骨架；WorkBuddy 切为消费方 | 每项设施独立提交；WorkBuddy 既有 27 个测试文件零改动通过；全量四道门禁 |
| P0.5c 声明式注册与表驱动化 | 2.4 全部；T3 | **已完成（2026-12-15，按范围封顶判据：T3 通过 + 全量门禁绿），未竟项登记为基线**。已落地：主进程 provider 注册项与组合根（`electron/providers/`）、通道组工厂与声明式 preload 桥、生产入口循环挂载与统一回收、编排核心上提为 `electron/shared/orchestrator.js` 并从注册项派生、providerStorage shape / db 枚举 / 会话索引 / 会话库 / 标题提取通用路径 / 用量归一 / 共享设置通知 / 编排面板 / 活动项目登记按注册表派生。门禁：T3 落地并全绿（`tests/provider-stub-registration.test.cjs`，34 条 = 24 项能力探测 + 静态扫描基线，变异验证 4 项）；claude / codex 指挥会话的既有编排用例零改动通过（`orchestrator.core` / `orchestrator.panel` / `orchestrator-codebuddy`，117/117）；通道注册表扫描覆盖全部通道组。清零的缺口：T1 B1/B2（跨 provider 引用 18 → 16 条）、T2 C1（5 → 4 项）。新登记的基线：T3 的 4 项未派生能力（H16 首页用量、H10 导入导出、H11 ccSwitch、run_mode 缺省值）与 17 个平台文件的剩余硬编码；T1-c 的 N4（`providerModelGuard` 按注册项派生）原计划在本阶段，未做。契约升级涉及 7 个既有测试文件（锁原文 → 行为断言），逐个单独提交。全量门禁：npm test 1699 用例通过（+34）、contract 179 文件 1475 用例（+34）、build 通过。余项清单见指南 12.3、12.7 |
| P0.5d 渲染端标准设施 | 2.5 的第 11–13 项、`CliEnvironmentSetting` 与 adapter 参数化工厂；WorkBuddy 切为消费方 | **已完成（2026-12-16）**：第一部分完成通用 utils、`createAgentStreamComposable`、参数化历史水合、tab/history 工厂与共享消息组件；第二部分落地 `CliAgentPanelShell` + `createCliAgentPanelProfile`、`CliEnvironmentSetting` + `useCliEnvironmentSetting`。WorkBuddy 已切换为 32 行薄壳 + profile，参数化 adapters 与环境设置块均消费共享设施；run mode 与 `none / static / cli-version / acp-runtime` effort 声明分离，ACP 运行时档位不写死。T1 保持 3 条跨 provider 引用 + 5 个命名缺口文件，未新增；T2 不扩大基线，Antigravity H1 留 P2。受影响测试 731/731 通过，两项行为变异验证均按预期失败并恢复。既有源码契约升级逐项登记，未删除或 skip 用例。详见指南 3.3、6、12.6 |
| P0.5e WorkBuddy 收尾与真实冒烟 | 面板、设置页、编排 dep 全部消费标准设施 | **部分完成（2026-12-16）**：面板薄壳 + profile、参数化 adapters、设置环境块已切换并通过受影响测试。仍待 `docs/codebuddy-provider-plan.md` A.9 真实应用冒烟，以及主进程 `cliOrchestrationDeps` 收尾；未把这两项记为完成 |
| P0.5f Codex 收敛与全量回归 | 2.6 的 Codex 三档 | codex 既有测试零改动通过；全量四道门禁；codex 真实冒烟（新建、续聊、中止、删除、导入导出） |
| P0.5g 契约文档定稿 | 指南与实现对齐 | 指南每一项的状态与代码一致 |

**T — 共享 ACP 客户端（已并行开工，会话「共享ACP客户端」）**

`electron/shared/acp/` 四个模块；`conversationLog.js` 降为备选，不再随主路径强制交付。Antigravity 的历史读取直接使用官方 `transcript_full.jsonl`。
**门禁**：T7 用 P0 的真实录制锁协议（含 10 种 `session/update`、权限、load 回放、usage）；`electron/shared/acp/` 不含 agy 专属逻辑（T1 对此生效）；全量四道门禁。

**P1 — Antigravity 骨架（主进程可跑通）**

注册项；差异模块中的环境配置、能力规则、`readiness`、`acpTransport`、`acpSessionTransform`、辅助的 `headlessStreamTransform`、`usageNormalizer`；最小闭环（check-env、反代探活、chat-send、chat-abort、metrics、官方 transcript 定位与读取）；shape；单测。
**门禁**：`npm test` 全绿；主进程级冒烟脚本**经生产入口** `registerAgentIPCs` 注册（WorkBuddy 当年漏挂生产入口，单测全绿但真实应用不可用），跑通探测、反代配置与探活、一轮 ACP 流式对话、工具卡、权限应答、用量、取消；未就绪 headless 不启动、OAuth 守护与启动看门狗可触发；T2 对 antigravity 全绿。

**P1 实现状态（2026-12-15）**：主进程骨架与真实闭环已完成。环境/能力/就绪、ACP transport 与 OAuth 守护、10 种 update transform、跨 run 回放去重、用量归一、官方 transcript/media、provider row 运行时注入、panel state、storage shape、声明式通道与注册项均已落盘；模型、模式与 `thought_level` 仅从 ACP 运行时结果读取。33 项 Antigravity 单测通过；`tests/e2e/smoke-antigravity-p1.cjs` 经生产入口与声明式 preload 的真实反代冒烟 11/11 通过（流式文本、只读工具、写权限/diff、用量、中止、图片、历史媒体、列表过滤），OAuth 未触发。build 通过。T1 通过；T2/T3 全量门禁仍有阶段边界项：P2 渲染端注册尚未接入，P3 编排/首页/会话索引按范围未提前声明，且 T3 的 `ipcChannels` 硬编码指纹基线需要随标准新 provider 声明做契约升级。这些项不虚报为全绿，详见附录 D 的本阶段回写。

**P2 — Antigravity 完整会话体验**

会话历史（官方 `transcript_full.jsonl` 读取、四类 step 映射、包装剥离、media 还原、尾窗截断与懒加载对位）；`session/list` 会话索引；续聊（`session/load` 回放去重，`-32002` 时明确失败或经确认新建）；删除 / 重命名；`session/cancel` + 进程树兜底的有界收尾；长驻进程崩溃后的重连与会话恢复；tokenMetrics 分通道接入；反代端点/key 设置页 + AI Studio 可选 + 订阅登录检测；最小 allow/deny 权限链路；i18n；图标。
**门禁**：`npm test` + `npm run build` + 手动冒烟（新建 / 恢复 / 中止 / 删除会话、图片输入、权限允许与拒绝、load 回放不重复、重启后续聊不分叉、反代主路径跑通、反代不可达时立即报错、订阅登录状态如实展示、CLI 路径错误时原因可见）。

**P2 实现状态（2026-12-16）**：渲染端、设置页与横向缺口已接入。`antigravity/index.vue` 为 `CliAgentPanelShell + panelProfile.mjs` 薄壳，输入、图片、排队、状态栏与 metrics 全部复用共享基座；`sessionPrefix` 为 `antigravity-session-`，能力声明为 images/resumable=true、approvals=true，运行时只展示 default / accept-edits / plan。模型、模式与 effort 由 ACP `availableModels` / `availableModes` / `configOptions` 派生，effort 同时受当前模型基名对应的运行时档位约束，不写死档位；setter 分别走 `session/set_config_option` 与 `session/set_mode`。`session/load` 回放不重复生成可见消息，官方 `transcript_full.jsonl` 继续负责历史水合。

设置页复用 `CliEnvironmentSetting`，提供 agy 路径/版本/更新、默认反代端点 `https://api.mindcraft.com.cn/antigravity`、AI Studio 可选通道、key 存在性回显、只读订阅登录状态、代理与模型/effort/run mode 默认值；反代与 AI Studio 的计费差异有双语说明。官方图标取自 `https://antigravity.google/favicon.svg`，原始 SVG 入库。目录选择、删除、Windows x64/arm64 官方 release 安装已接线，下载二进制必须通过 manifest SHA-512 校验才写入目标。H10/H11 的 SQL 导入导出、ccSwitch 与脱敏往返已覆盖 Antigravity；T2 实际缺口清零。

自动化验收：Antigravity 64/64；WorkBuddy、共享面板及 wiring 受影响回归 459/459（既有 WorkBuddy 测试文件零改动）；T1/T2/T3 43/43；`codebuddy-i18n` 9/9；`npm run build` 通过（Vite 2803 modules，renderer/main/preload 均成功）。真实应用 UI 尚未以本分支构建执行，不能把脚本级 P1/P3 冒烟冒充 P2 面板验收；统一冒烟仍按本段门禁与 P3 清单执行。

**P3 — Antigravity 编排接入**

注册项的 `orchestration` 字段；wiring 契约测试增加 antigravity 断言块。
**门禁**：`npm run test:contract`；claude / codex / WorkBuddy 既有编排用例零改动通过；从指挥会话向 antigravity 会话 send / wait / stop / rename / delete。

**P3 实现状态（2026-12-16）**：主进程与脚本级真实编排已完成，真实应用 UI 验收留统一验收。注册项已声明 `antigravity-session-` / `session-orch-ag-`、8 秒启动窗口、`accepted` 返回形状、default / accept-edits / plan 三档与全集回退；dep 包含 listProjectSessions / runProgrammaticQuery / getRuntimeState / claimSession / abortSession / deleteSessionArtifacts / log，复用 P1 readiness、ACP transport 与 image block，编排单图上限 20 MiB。编排核心产品代码零改动；legacy claude/codex 仍只在两家间回退，Antigravity 与 WorkBuddy 使用全集。H12 panel-state、H15 官方 transcript 标题与 H16 官方 PLANNER_RESPONSE 用量已接入，首页今日 / 趋势有真实文件扫描测试。删除先走官方 `agy conversations clean --yes <id>`，再清除其校验过的 `brain/<id>`（agy clean 实测不清文本 transcript 与上传媒体），并清理 MindCraft 会话库与运行态。

测试：Antigravity 编排行为 17 项；wiring 契约 32 项（含 Antigravity 断言块）；claude / codex / WorkBuddy 既有编排 117 项通过，其中仅“三家精确数量”断言按指南第 7 节做单独契约升级，其余旧断言未改。T1/T2/T3 合计 43 项通过；T2 只保留 `(main) antigravity H1` 渲染注册这一项 P2 阶段基线，T3 的 `ipcChannels` 指纹随标准声明由 274 / `28d469d7da` 升级为 277 / `ad41a1f267`，未放宽静态扫描。真实反代脚本 `tests/e2e/smoke-antigravity-p3.cjs` 经生产入口与注册项 dep 跑通 21/21 检查：create/send/wait/stop/rename/delete、真实图片识别、ensure 与编排气泡回执、同一 chatKey 新名解析、官方 session/list 与 transcript 删除，OAuth 未触发，未调用 login/logout。

真实应用统一验收清单（当前运行应用为 develop 构建，不含本分支，不能用其冒充本分支验收）：
1. 用含本分支与 P2 面板的构建，从 Claude 指挥会话向 Antigravity create/send；目标项目与会话自动物化，用户指令、流式回复、工具 / 权限和运行状态可见，`wait` 回执与 UI 一致。
2. 长回复经 `orchestrate_stop` 中止，UI 停止态与 `wait` 的 aborted 回执一致；随后发送可继续使用同一 ACP 会话，不分裂 chatKey。
3. `orchestrate_rename_session` 后侧栏、控制台、recent 列表均显示新名，重启后仍可新名 / 尾号寻址；`orchestrate_delete_session(confirm:true)` 后 UI 行、官方 session/list、transcript 与上传媒体均清除。
4. `image_paths` 发送截图，目标 UI 显示附件且模型能识别；default / accept-edits / plan 分别按声明透传，不展示 auto；运行中 interrupt 给 ACP 不支持原因，queue 在 done 后自动出队。
5. 子会话完成推送带 `[antigravity]`，Claude / CodeX 指挥回退不查询 Antigravity，Antigravity / WorkBuddy 指挥使用全集；首页今日与趋势显示官方 transcript 用量，统一 Tab 重启后保留 Antigravity 项目。
6. 全程禁止 login/logout，确认 OAuth 未触发、反代不可达时错误可见、停止 / 删除后无 agy 孤儿进程。

提交：`b533cd2`、`f35cc6f`、`84f4380`、`26b1348`、`009853b`、`80c5002`，以及 P3 文档回写提交。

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
- **Antigravity 与 P0.5 后半并行**：T 已由会话「共享ACP客户端」并行开工，只依赖 `electron/shared/acp/` 新目录与已到手的 P0 真实录制，不碰既有 provider；P1 等 P0.5b、P0.5c 完成。P2 的主进程部分与渲染端部分可分两个会话并行。
- **P0 的前置网络阻塞已由账号反代解除**：反代链路已实测，后续开发可直接使用自定义端点 + key；真实官方端点与订阅登录的产品兼容仍按未验证项处理，不再阻塞主路径。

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
| T ACP 客户端（自持会话日志降为备选） | 1–2 | 45–60 | 5–7 | 5–7 | 2.5k |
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

Antigravity 自身预计约 8k 行、14–20 提交，高于稳态值，因为它同时带来 ACP transport 与官方 transcript 历史适配两项新工作；ACP transport 计入 T 阶段，是给底座添的能力。

**P0 后校准（不重算总估算）**：

- **减少**：主历史来源改为官方 `transcript_full.jsonl` + `session/list` + `session/load`，不再必须把自持日志设施、追加写与独立会话索引作为主路径交付；ACP 的多轮、工具、权限、图片、取消和 usage 已用真实模型验证，协议探索与降级方案的不确定性显著下降，测试可直接使用真实录制。
- **转移**：省下的工作量转为 `transcript_full` 四类 step 映射、包装剥离、media 还原、load 回放去重、两套 transform 与用量归一，以及反代探活、OAuth 守护、启动看门狗和进程树管理。账号反代采用集中服务端部署，避免把本地 sidecar 管理计入 P1。
- **结论**：4.3 的阶段小时、轮次与提交数保持不变；T/P1/P2 的内部构成按上述变化执行，剩余风险主要是 transcript 版本漂移与附录 A 的未验证项，而不是「ACP 能否工作」。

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

| # | 风险 / 实测状态 | 影响 | 缓解 / 当前结论 |
|---|---|---|---|
| R1 | 官方 Google 端点国内不可直达；**账号反代链路已实测可用**，真实官方端点仍未验证 | 官方直连仍可能不可用，但不阻塞反代主路径 | 主路径用集中反代；发送前探活；AI Studio 官方 key 仅可选 |
| R2 | `auto` 在本机 ACP 不可用，`set_mode(auto)` → **-32602**【已实测】 | 展示 auto 会直接报错 | UI 只提供 default / accept-edits / plan |
| R3 | CLI 迭代快、自动更新检查 TTL **15 分钟**，P0 未找到关闭开关 | 协议可能漂移，能力缓存过期 | 能力缓存不超过 15 分钟；记录版本/help/initialize；T7 用真实 fixture 锁协议，不追新 |
| R4 | 每会话 SQLite 是 WAL + protobuf，仓库无 SQLite 引擎【实测】 | 解析成本高且脆弱 | **已由官方 `transcript_full.jsonl` 解除**；不解析 protobuf，列表用 `session/list` |
| R5 | agy 文档称凭据在 keyring，但 P0 静态线索显示也可能落文件；真实登录态落盘位置未验证 | 登录兼容检测不能假设存储形态 | MindCraft 不读凭据本体，只用 `login --status`；反代凭据由服务端管理 |
| R6 | ACP 不能列出 / 恢复 App 与 IDE 的会话（`-32002`）【文档】 | 外部 App/IDE 会话不可见 | 界面说明；ACP/headless 同 CLI 数据目录会话用 `session/list` |
| R7 | Python SDK 是 Alpha | — | 不采用 |
| R8 | **已解决：ACP 确实上报用量**。位置为 `session/prompt.result.usage` 与 `usage_update._meta.antigravity.turnUsage`；`used/size` 驱动上下文 | headless 与 ACP total 口径不同，混用会错算 | 按 2.13 分通道归一；headless 当轮取 step，ACP 当轮取 result |
| R9 | API key 模式的 `agy models` / `agy usage` 行为曾与登录态耦合 | 模型列表与配额展示可能不可用 | 模型列表改从 ACP `session/new` 获取（实测 25 个）；配额按实际通道降级，不伪造 |
| R10 | 【非官方】stream-json 引擎曾因 `--agent` 被按 4× 计配额后回滚 | 走套餐账号时配额策略可能再变 | ACP 引擎不传 `--agent`；以真实 usage 与反代计数为准 |
| R11 | 反代、AI Studio key、agy 订阅登录之间的切换行为未完整实测 | 切换后可能不可用 | 设置页明确三套状态；发送前重新判定就绪，不只在启动时判定 |
| R12 | 核心 ACP 路径已实测，但仍有未验证面（见下） | 未验证功能不得写成已支持 | 附录 A 逐项标注；未验证项保持 feature flag / 后续阶段 |
| R14 | `--process-per-session`、多 agy 并发、崩溃恢复未实测 | 进程隔离与重连策略仍不确定 | 首版采用受控长驻进程模型；并发与崩溃恢复列专项测试 |
| R15 | 公开 schema 不是 agy 完整实现 | 仅按 schema 开发会漏扩展事件 | 以 P0 真实 `initialize` 与往返回放为准；未知 update 容忍透传 |
| R22 | 渠道体系没有 `gemini` 这个 `apiFormat`；网关没有 Gemini 入口 | 网关增强需要两侧排期 | 主路径只需自定义端点 + key，不依赖网关改造 |
| R23 | **未就绪 headless 会挂起并弹 OAuth**：10 种组合全部如此，stdout 为零，与文档相反 | 会话卡死、反复弹浏览器 | 未就绪绝不 spawn；transport 内置 OAuth 守护（stderr 命中即杀进程树、标记配置、不重试） |
| R24 | 曾出现间歇性启动挂起，连 `--version` 都无输出，成因未定 | 探测与会话可能无响应 | 启动后 N 秒无输出看门狗 + 杀进程树 + 可读错误 |
| R25 | headless 每轮 ≥1–2 个进程（CLI + 内嵌 language server），ACP 也需进程树管理 | 只杀根进程可能遗留子进程 | cancel 后按进程树杀兜底；运行态与 `runId` 对齐 |
| R26 | 反代不可达时 agy 重试到 `--print-timeout`（exit 3），不退回登录 | 用户长时间等待后才看到错误 | **发送前先探活反代**，失败立即报错；headless 默认 30s timeout |
| R27 | 反代为非官方第三方接入：服务条款/账号风控、无签名二进制、OAuth token 明文、默认绑定全网卡 | 集中部署有合规与凭据泄漏风险 | 内部使用、不公开；受控监听、管理鉴权、最小权限与凭据保护；产品化前法务/商务评估（反代报告 §8） |
| R28 | agy 默认模型基名在反代上未必存在；思考档位未稳定传到上游（成因未复核） | 默认对话可能 400，模型/档位行为不一致 | 配 `fork:true` 别名或显式选模型；模型兼容性列入冒烟，不把档位行为写成保证 |

**仍未验证项（按 `plan-deltas.md` §9 保留）**：elicitation（`ask_question` 表单）、`session/fork`、子代理、`accept-edits` 完整行为、`--dangerously-skip-permissions`、`--json-schema`、并发多 agy；真实官方端点（非反代）、登录态落盘位置（文件 vs 密钥链）、无控制台 spawn 时未认证 headless 是否快速失败、间歇性启动挂起成因；反代思考档位传递问题未专项复核。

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

**网络 / 端点方案（已决定并完成本机实测）**

主路径采用**服务器集中部署的账号反代（CLIProxyAPI）**：登录一次、按人/按机器发 key，供用户多台机器与员工内部使用，不对外公开；多账号轮询用于额度扩容。MindCraft 客户端只需自定义端点 + key。AI Studio 官方 key 为可选项；本地 sidecar 为个人用户备选；网关 Gemini 原生入口仍为可选增强。管理界面先用反代自带管理页，未来若自研放 mindcraft-web 的 admin 模块。详见 2.12。

**后续仍需决定或协助**

1. **集中服务器部署与分发**：生产服务器、受控监听、管理鉴权、上游代理、OAuth 凭据文件权限与备份、按人/机器的 key 签发/吊销流程；产品化前完成法务/商务评估。
2. **本地 sidecar 是否纳入后续版本**：个人用户无集中服务器时的备选，需另行评估二进制获取、进程托管和凭据保护，不阻塞 P1。
3. **权限界面节奏**：P2 先完成 allow/deny 不挂起链路，P4 完善权限卡片与「本会话不再询问」。
4. **合并与基线**：请指挥会话在 develop 合并与更名完成后给出全量基线数字。
5. **是否补做 Codex 相似度盘点**：建议补做一次小范围盘点（只比 `cliTransport`、`cliCapabilities`、panel state 三处，约 1 个会话），用来定 Codex 的收敛深度。
6. **验收协助**：真实反代服务下的多机/多用户冒烟与统一验收窗口。
7. **品牌素材**：现有 iconfont 里没有 Gemini / Antigravity / Google 相关的图标类，需要新增素材。
8. **P0 后续补测（不阻塞主路径）**：真实官方端点、订阅登录态、并发与崩溃恢复，以及附录 A 标注的其它未验证项。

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
10. 账号反代主路径可跑通：自定义端点 + key、探活失败立即报错、agy 无需本机 OAuth；AI Studio key 可选配置；订阅登录状态可检测且不与反代登录态混淆。界面如实说明计费与凭据归属，不做应用内 Google OAuth 主流程。
11. 新建 antigravity 会话：流式文本、思考卡、工具卡、图片输入、allow/deny 权限链路、取消、续聊全链路可用；长驻进程崩溃后会话可恢复，不出现永久「运行中」。
12. 侧栏会话管理基于 `session/list` 生效；历史从 `transcript_full.jsonl` 恢复，`session/load` 回放不重复；重启应用后历史可恢复且续聊不分叉。
13. token 统计按 2.13 的口径展示；headless 与 ACP total 不混用；ACP `used/size` 驱动上下文；任何数字都不估算。
14. `mindcraft-orchestrator` 可 send / wait / stop / rename / delete antigravity 会话；claude / codex 指挥会话的既有回退与歧义行为与 `develop` 逐项一致。
15. 共享 ACP 层不含 agy 专属逻辑，T7 用 P0 的真实录制护航。
16. `docs/provider-runtime-dependency-policy.md` 增加 Antigravity 决策行与 ACP transport 的说明；`docs/agent-architecture.md` §4.1 / §4.2 增加 Antigravity 的数据归属。

## 附录 A：P0 协议实测清单与结果（两阶段完成）

> 实测版本：agy v1.5.31，Windows 11，2026-12-15。第一阶段报告 `docs/local/antigravity-p0/report.md`，第二阶段真实模型报告 `docs/local/antigravity-p0/report-phase2.md`，修订清单 `plan-deltas.md`。
> 证据在 `docs/local/antigravity-p0/raw/` 与 `raw/phase2/`，均已脱敏；其中第一阶段 mock 的事件与请求由 agy 真实产生，但模型回复来自 mock。后续按报告 §11/§12 的归档建议整理到 `tests/fixtures/antigravity/`，必须保留「真实模型 / mock」标注。
> 状态口径：**完成** = 该项核心结论已实测；**部分完成** = 已覆盖主路径但仍有明确边界；**未验证** = 不得写成已支持。

**环境与网络**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| A1 | 安装与版本 | **完成** | v1.5.31 单文件 exe、Google 签名；安装于 `%LOCALAPPDATA%\agy\bin\agy.exe`；`-r/--resume` 存在；help 在 stderr；acp flag 已录制 |
| A2a | 订阅通道的端点 | **部分完成** | 反代到 Pro 订阅账号的全链路已通，agy 模型流量无需直连 Google；真实官方端点直连行为未验证 |
| A2b | API key 通道的端点 | **完成（反代 / mock）** | `POST /v1beta/models/<基名>:streamGenerateContent?alt=sse`、`x-goog-api-key`、SSE 与工具两跳已录；基址不带 `/v1beta`。官方 AI Studio 端点未验证 |
| A3 | 自动更新 | **部分完成** | 检查 TTL 15 分钟已确认；未找到关闭开关，`AGY_CLI_DISABLE_AUTO_UPDATE` 不作为可用假设 |

**鉴权：API key / 反代通道**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| B1 | `modelProvider` 生效方式 | **完成** | headless 用会话级 `--settings`；ACP 只需 `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL`，`authenticate` 可省；不写 settings.json |
| B2 | 未认证行为 | **完成** | 未登录非 key 模式的 10 种 headless 组合均打印 OAuth 链接并挂起、stdout 零输出；ACP `session/new` 返回 -32000 且不弹 OAuth |
| B4 | 自定义端点 | **完成** | `GOOGLE_GEMINI_BASE_URL` 已分别对 mock 与反代验证；反代不可达会重试到 timeout，必须发送前探活 |
| B5 | API key 模式边界 | **部分完成** | ACP `session/new` 可直接提供 25 个模型；`agy usage` / `agy models` 与登录态、反代能力相关，配额不能假定可查 |

**鉴权：agy 订阅登录（兼容项）**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| B3 | 登录态检测 | **部分完成** | 未登录时 `agy login --status` exit 1、快速返回；已登录与过期状态未验证。反代登录后该命令仍为未登录，属两套状态 |
| B6 | 登录的机器形态 | **部分完成** | OAuth URL、PKCE S256、授权码回调页与粘贴码形态已录；完整 `--no-browser` 成功流程未执行 |
| B7 | 登录成功 / 取消 / 超时 | **未验证** | P0 约束下未执行 `agy login` |
| B8 | 登出 | **未验证** | 未执行 `agy logout` |
| B9 | ACP 复用 agy 缓存登录态 | **未验证** | 仅验证反代/key 鉴权；`oauth-personal` 复用未测 |
| B10 | 订阅账号下模型与配额 | **未验证（agy 登录态）** | 反代已识别 Pro 账号，但 `agy usage` 的真实登录态输出与 `useG1Credits` 未测；反代无 Antigravity 配额提供方 |
| B11 | 账号类型对 auto 的影响 | **部分完成** | 反代绑定账号识别为 Pro；本机 ACP auto 不可用已确认，headless auto / 沙箱本体未单独验证 |
| B12 | 三条鉴权路径切换 | **未验证** | 不做静默切换；发送前重新判定就绪 |

**ACP 握手与会话**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| C1 | 握手 | **完成** | protocolVersion 1、image=true、load/list/fork 等 sessionCapabilities、authMethods 与 `_meta.antigravity` 已录 |
| C2 | 一轮 / 多轮对话 | **完成** | 多轮上下文、长回复分片、`end_turn`、usage_update 与 prompt result 已录 |
| C3 | 图片输入 | **完成** | base64 image block 被真实模型正确识别；原图落 `.user_uploaded/` |
| C4 | 工具调用 | **完成** | read/edit/execute、toolCallId、rawInput/rawOutput、locations、diff content、completed/failed 已录 |
| C5 | 思考与计划 | **完成** | `agent_thought_chunk` 存在；plan 输出是普通文本，无专门 plan 通知 |
| C6 | 续聊 | **完成** | `session/load` 回放用户/回复/思考且上下文完整；不存在 id → -32002。App/IDE 会话仍未覆盖 |
| C7 | 模式与模型 | **完成** | set_mode/set_model/set_config_option 已录；auto → -32602；通知可同步 UI |
| C8 | 中止 | **完成** | 权限挂起、无产出、有产出三种取消均录；prompt 返回 `stopReason:cancelled`，有产出后可带 usage |
| C9 | 权限请求 | **完成** | options 只有 allow_once/reject_once；允许与拒绝路径均实测；未决时 turn 挂起、其它方法可应答 |
| C10 | 进程模型 | **部分完成** | headless 每轮 ≥1–2 进程、进程树要求已确认；`--process-per-session`、多 agy 并发与隔离未验证 |
| C11 | 进程崩溃恢复 | **未验证** | load 本身已验证，但「杀掉运行中 agy 后重启恢复」未单独实测 |

**用量**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| D1 | usage 位置 | **完成** | ACP：`session/prompt.result.usage` + `usage_update._meta.antigravity.turnUsage`；headless：step 与 result |
| D2 | 口径 | **完成** | headless total 不含缓存读且 result 累计；ACP totalTokens 含缓存读且 result 为本轮；used==totalTokens，size=1048576 |

**会话落盘**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| E1 | 库位置 | **完成** | 每会话 WAL SQLite、摘要库、brain 下 transcript/transcript_full 与 `.user_uploaded/` 已定位 |
| E2 | 表结构 | **完成** | 摘要库与每会话库 schema 已只读导出；每会话 payload 为 protobuf blob；首版不解析 |
| E3 | 并发只读 | **部分完成** | `mode=ro` + busy_timeout 可用，WAL 只读会创建/更新 `-shm`，不能用 immutable=1；与长时间运行中的 agy 并发压力未测，主路径直接读 transcript |
| E4 | `agy conversations list` | **完成** | ID/SIZE/MODIFIED/STATUS/TITLE 已录；ACP `session/list` 字段与不过滤 cwd 行为也已录 |
| E5 | 会话可见范围 | **部分完成** | `session/list` 可列全量 CLI 会话，transcript 可读；App/IDE 会话仍不能假定可列出或恢复，多目录 cwd 归属未专项验证 |

**headless 对照**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| F1 | 三种输出格式 | **完成** | text/json/stream-json 均有录制；stream-json 为嵌套事件，含 init/step_update/result |
| F2 | 续聊 | **完成** | `--conversation` 与 `-c` 同 id、上下文延续；step 本轮、result 累计；resume 插入 system_message |
| F3 | 图片 | **完成** | stdin 图片块 `ERROR` + exit 1，确认必须走 ACP |
| F4 | 软拒绝 | **完成** | `result.denied_actions` + 空 response + exit 0 + stderr 提示，不能靠 tool_info.error 或退出码 |
| F5 | 沙箱 / auto | **部分完成** | ACP auto → -32602 已确认；headless auto 与沙箱本体未单独实验 |

**稳定性**

| # | 目的 | 状态 | 实测结论 / 剩余边界 |
|---|---|---|---|
| G1 | 长任务 | **未验证（10 分钟阈值）** | 已录长输出与 62 秒 plan 回合；10 分钟以上任务未测。间歇性启动挂起发生过，成因未定 |
| G2 | 配额耗尽 | **未验证** | 未触发限额；反代也无套餐剩余额度提供方 |

**`plan-deltas.md` §9 保留的未验证项**：elicitation（`ask_question` 表单）、`session/fork`、子代理、`accept-edits` 完整行为、`--dangerously-skip-permissions`、`--json-schema`、并发多 agy；真实官方端点、登录态落盘位置、无控制台 spawn 时未认证 headless、间歇性启动挂起成因；反代思考档位传递未专项复核。

## 附录 B：ACP → 统一消息模型映射【P0 实测校准，agy v1.5.31】

输出与 WorkBuddy 的事件转换同构（`assistant` / `item.*` / `turn.completed` / `system`），渲染端沿用同一套卡片处理。`acpSessionTransform` 与 headless 解析分开，未知 update 类型容忍透传并记录，不把协议扩展当成错误。

### B.1 实测的 10 种 `session/update`

| `sessionUpdate` | 归一处理 |
|---|---|
| `available_commands_update` | 更新 slash command / capability 元数据，不生成聊天消息 |
| `usage_update` | `used/size` 更新上下文；回合末从 `_meta.antigravity.turnUsage` 生成 turn-final metrics |
| `session_info_update{title}` | 更新会话标题，不生成普通消息 |
| `current_mode_update{currentModeId}` | 同步当前 run_mode，可生成轻量模式变更提示 |
| `config_option_update{configOptions}` | 同步 model、thought_level、mode 选择器与当前值 |
| `agent_message_chunk` | 实时 turn：按 `messageId:"step-n"` 聚合文本 delta 为 assistant 消息；load 回放：一整条历史回复，标 `_historyReplay`，不重复追加 |
| `agent_thought_chunk` | 映射 reasoning / thinking 卡；load 回放时同样标历史 |
| `tool_call` | `item.started/updated`，`call_id = toolCallId`；保存 `name`、`args`、`kind`、`title`、`locations`、`rawInput` 与 status |
| `tool_call_update` | 按同一 `toolCallId` 更新状态；completed/failed 时回填 `rawOutput` 与 `content[]` |
| `user_message_chunk` | load 回放的用户原文（无 `<USER_REQUEST>` 包装），标 `_historyReplay`；与 transcript/内存用户消息去重 |

### B.2 工具卡字段

| agy 形态 | 统一工具卡 |
|---|---|
| `kind:'execute'` | `command_execution`；命令优先取 `rawInput` / `args`，输出取 `rawOutput` 或 text content |
| `kind:'edit'` | 文件变更卡；`locations[].path` 提供路径，`content:[{type:'diff',path,newText}]` 直接渲染 diff |
| `kind:'read'` 及其它 kind | 读文件或通用 `function_call` 卡；`name` / `args` / `title` 作标题与参数，`rawInput` 保留原始输入 |
| `status:pending/in_progress` | 工具运行中或等待权限；权限 pending 不得被误判为失败 |
| `status:completed` | `item.completed`；输出可来自 `rawOutput` 或 `{type:'content',content:{type:'text',text}}` |
| `status:failed` | 工具失败；权限拒绝的 rawOutput/content 是拒绝说明，回合仍可能 `end_turn`，不自动等同整轮失败 |

注意：进行中与完成时的路径分隔符可能不同；工具关联只用 `toolCallId`，不要用路径或工具名配对。

### B.3 会话方法、权限与终态

| ACP 方法 / 结果 | 处理 |
|---|---|
| `initialize` | 读取 protocolVersion、agentCapabilities、authMethods 与 `_meta.antigravity`，不通过试跑探测能力 |
| `session/new` / `session/load` result | 绑定 sessionId，读取 models、modes、configOptions；load 的通知按 B.1 的历史回放处理 |
| `session/list` | 建会话索引；自行按 cwd 过滤，agy 标题可沿用 |
| `session/request_permission` | 权限卡只有「允许 / 拒绝」；应答 `result:{outcome:{outcome:'selected',optionId:'allow'|'deny'}}`。没有 always；会话级免再问由 MindCraft 策略实现 |
| `session/cancel` | 发送取消通知并清理挂起权限，prompt 最终返回 `stopReason:'cancelled'`；进程树杀仅作兜底 |
| `stopReason:'end_turn'` | `turn.completed{success:true}`；权限拒绝导致的 failed 工具不必然推翻整轮成功 |
| `stopReason:'cancelled'` | `turn.completed{success:false,subtype:'aborted'}`；有产出后可带 usage，无产出时可能没有 usage |
| `stopReason:'refusal'/'max_tokens'/'max_turn_requests'` | `turn.completed{success:false}` + error item（这些值来自 schema，未逐一实测） |
| `-32000` | 凭据未就绪；不要触发 headless/OAuth 等待 |
| `-32002` | 会话不存在；续聊失败按明确策略处理，不静默换绑 |
| `-32602` | 非法或不可用模式（本机 auto 实测）；UI 不展示 auto |
| plan 模式输出 | 普通 `agent_message_chunk` 文本；不要等待专门的 `plan` 类型通知 |

### B.4 用量与 headless 软拒绝

- ACP 当轮 usage 在 `session/prompt.result.usage`；回合末 `usage_update._meta.antigravity.turnUsage` 与之一致。`totalTokens = inputTokens + outputTokens + cachedReadTokens`，`used == totalTokens`，`size = 1048576`。
- headless 当轮取最后一个 `step_update.usage`；`result.usage` 为会话累计。`total_tokens = input_tokens + output_tokens`，**不含缓存读**。详细 UI 映射见 2.13。
- headless 软拒绝映射为权限提示：`result.denied_actions:[{action,display_name}]` + 空 response + exit 0 + stderr 说明；不是退出码错误，也不要求 `tool_info.error` 存在。
- 官方历史恢复不经过实时 ACP 映射：另由 `historyReader` 读取 `transcript_full.jsonl`，处理 `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC` / `SYSTEM_MESSAGE`、包装标签与 media（见 2.10）。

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

**P0 两阶段与反代实测（agy v1.5.31，2026-12-15）**

- 第一阶段：`docs/local/antigravity-p0/report.md`——安装/help/settings、未认证与 OAuth 形态、mock 请求与事件、目录、SQLite schema、文本 transcript。
- 第二阶段：`docs/local/antigravity-p0/report-phase2.md`——经本机账号反代的真实模型：ACP 多轮/工具/权限/图片/取消/模式/load/list、headless 对照、transcript_full 与 usage 口径。
- 逐项修订依据：`docs/local/antigravity-p0/plan-deltas.md`；原始脱敏录制：`docs/local/antigravity-p0/raw/` 与 `raw/phase2/`。
- 账号反代：`docs/local/antigravity-proxy/report.md`——CLIProxyAPI v8.1.27 选型、部署、登录、四种协议验证、agy 15 次运行 0 OAuth、模型别名、网络与风险。

**仓库与实测**

- `docs/codebuddy-provider-plan.md` 及 WorkBuddy（原 CodeBuddy）源码、共享层、`orchestrator.js`、生产入口
- 2026-12-15 的只读盘点，原始记录在 `docs/local/antigravity-eval/inventory.md`：全仓接线点（34 个源码文件 + 34 个测试文件）、既有共享设施、13 项公共骨架现状、横向能力矩阵、测试基础设施
- 用户提供的本机网络与网关实测（2026-12-15）
- 本机环境：Node v22.11.0、Python 3.12.7、Electron 36.9.2；P0 前未安装 agy，现已安装并完成 v1.5.31 两阶段实测。

## 附录 D：变更记录

- 2026-12-15 初版：ACP 主通道、`GEMINI_API_KEY` 鉴权、`feature/codehub-expansion` 同分支开发；P0 实测另行派发；渠道方案建议。
- 2026-12-15 修订一（定位升级）：按用户要求把方案从「接一个 provider」改为「先把 codeHub 做成底座」。新增独立阶段 P0.5「codeHub 底座平台化」与「底座够扎实」的可验证定义；新增接入契约 `docs/provider-onboarding-guide.md`；新增 WorkBuddy 与 Codex 的收敛清单、平台化风险与取舍点；重排阶段并重算估算；鉴权改为双通道并重；网关 Gemini 入口降为 API key 通道的可选增强；P0 清单补订阅登录相关项。
- 2026-12-15 已知未完成：Codex 与 WorkBuddy 的重复骨架相似度没有量化（盘点在会话结束时中止），`docs/local/antigravity-eval/inventory.md` 第 C 节与本文 1.12 标「待补」；Codex 的收敛深度在补齐之前只承诺档 1。
- 2026-12-15 P0.5a 完成：T1/T2 以基线模式进门禁。实测修正两处盘点口径——① 跨 provider 引用比盘点多：除渲染端 codeBuddy→codeX（10 个目标文件 13 条 import）与 codeX→claudeCode（3 条）外，主进程还有 codexAgent.js 与 codebuddyAgent.js 各一条 require `./claude/orchestrator`，合计 18 条；② `agent.codeBuddyDesc` 双语词条已随更名提交补上，无需再修。T2 新发现真实 i18n 缺口：`codeX/HistorySidebar.vue` 引用 `agent.refreshList`/`agent.rename` 与实际词条 `chat.*` 错配（登记基线，P0.5d 清零）。T1 命名缺口新增登记 `ipcChannels.js` 的通道组常量（P0.5c 保留别名后再评估）。既有缺口修补：contract 模式纳入 25 个 codebuddy 测试文件（全绿）、通道扫描覆盖 CODEBUDDY 组（无新增硬错误）、orchestrator dep JSDoc 补 `deleteSessionArtifacts`/`peekRunRouting`。提交：631190c、df93541、9e6fb90、59ea9ee、a313900。
- 2026-12-15 P0 两阶段实测回写：Status 改为「P0 实测完成（两阶段），待开发」。依据 `plan-deltas.md`、第一阶段 `report.md`、真实模型第二阶段 `report-phase2.md` 与反代报告，定案：① ACP 主通道经真实模型验证，headless 仅作探测/只读辅助；② 历史主路径改为官方 `transcript_full.jsonl` + `session/load` 回放 + `session/list`，自持日志降备选；③ 鉴权主路径改为服务器集中部署的账号反代（内部按人/机器发 key），AI Studio key 可选、订阅登录仅检测兼容；④ ACP/headless 用量位置与等式定稿；⑤ run_mode 仅 default/accept-edits/plan，权限只有 allow/deny；⑥ 补入 OAuth 守护、启动看门狗、反代探活、进程树与 15 分钟更新 TTL 等 transport 必备约束；⑦ 附录 A 改逐项实测结果，附录 B 按真实 ACP 事件校正，4.3 增加 P0 后校准但不重算总估算。
- 2026-12-15 P0.5c 完成（范围封顶判据：T3 通过 + 全量门禁绿）：
  - **落地**：主进程 provider 注册项与组合根（`packages/agent/electron/providers/`，注册项 = 纯数据 + 惰性 loader）；通道组工厂 `defineChannelGroup` / `registerChannelGroup` 与声明式 preload 桥；生产入口循环挂载（`mountProviderHandlers`）与统一回收（`resetAllProviderRuntimes`）；编排核心由 `claude/orchestrator.js` 上提为 `electron/shared/orchestrator.js`（原路径 re-export），provider 表、legacy 回退池、chatKey 前缀表、新建前缀、启动窗口、返回形状、run_mode、interrupt、zod enum、工具文案全部从注册项派生；providerStorage shape、db 枚举、会话索引、会话库、标题提取通用路径、用量归一、共享设置通知、编排面板、活动项目登记按注册表派生。渲染端注册表定义新增 `transport` / `sessionKeyPrefix` / `settings` / `orchestration` 声明，`VALID_AGENTS` 从定义派生。
  - **缺口变化**：清零 T1 B1/B2（跨 provider 引用 18 → 16 条）、T2 C1（5 → 4 项；codeBuddy 在渲染端注册表显式声明 `activeProject: false`）；T1 把 `electron/providers/` 登记为命名规则的豁免，并守住「注册项只引用自己 provider 的实现」。新登记 T3 基线：4 项未派生能力（H16 首页用量、H10 导入导出、H11 ccSwitch、run_mode 缺省值）与 17 个平台文件的剩余硬编码（合计 1448 处，逐文件见指南 12.7）；8 个平台文件保持零字面量。
  - **契约升级**（锁源码原文 → 行为断言，逐个单独提交）：`agent-registry-contract`（fd7714b）、`shared-settings-provider-notification`（75e8a92）、`orchestration-wiring-contract` 的 H17/H18（6f778dc）与编排核心上提后的路径 / chatKey 前缀 / 插队文案（d8cd7e3）、`codehub-session-index-loader`（0a5960e）、`workbench-workspace-access`（cdebf96）、`provider-capability-matrix`（c416dfd）、`codebuddy-agent-resume`（5643c19，仅把按路径 stub 的编排器位置改到新路径，断言未动）。除此之外三家既有测试文件零改动。
  - **T3 发现的两个平台问题**（产品代码未改，已登记）：① 通道组登记行有加载环陷阱——通道组模块若从 `ipcChannels.js` 导入 `defineChannelGroup`，登记行在该模块初始化期间执行会得到 undefined，应用启动即崩；正确写法是模块导出纯数据、登记行写成 `registerChannelGroup('<id>', defineChannelGroup('<id>', require('./channels/<id>')))`。`ipcChannels.js` 里的示例注释仍是旧写法，待修正（指南 4.3 已写明）。② 编排核心在调用方不传 `run_mode` 时，缺省值取自缺省 provider 而不是目标 provider 的声明；内建三家无影响，新 provider 声明自有取值时会收到不合法的缺省值（指南 12.7 的 S4）。
  - **未竟项**（原在 2.4 / 2.5 / 3.1 清单内，转后续）：导入导出与 ccSwitch 表驱动化、`homeMetrics` 表驱动化、`cliOrchestrationDeps` 设施、`providerModelGuard` 按注册项派生（T1-c N4）、既有三家 preload 手写桥迁移到声明式。
  - **门禁**：npm test 1200 + 500 条（1199 + 500 通过，0 失败，1 跳过；较上一基线 +34，即 T3）；contract 179 文件 1475 条全过（+1 文件 +34）；build 通过。T3 变异验证 4 项：零基线文件加 codex 分支、已登记文件加 codex 分支、面板模板加 stubProbe 三元均被报出文件与行号；「纯数据通道模块 + 一行登记」全绿。
  - **提交**：c990932、f541efe、fd7714b、763b649、75e8a92、6f778dc、1cce541、f0f3a7c、a6300cf、7ad80f3、8a43505、0a5960e、a7e0ef7、cdebf96、c416dfd、9a39613、d8cd7e3、1d0288f、5643c19、e1948e3。
- 2026-12-15 主进程余项 S4 完成：编排 `run_mode` 缺省值改取实际目标 provider 的 `runMode.default`（含跨 provider 命中后的目标；未声明时保持旧回退）。T3 桩 provider 的自有档位 / 缺省值探测由基线缺口升级为硬断言，Claude / CodeX 既有编排用例零改动通过。
- 2026-12-15 主进程余项 S1 完成：注册项 `homeMetrics` 成为扫描根、转录解析、趋势字段与成本策略的唯一声明处，平台按 `tail` / `forward` 声明驱动有界扫描、按日派生缓存和今日 / 趋势汇总；最近项目展示也改走可选注册声明。三家既有 home-metrics 与尾部差分用例零改动通过，新增桩 provider 真实 JSONL 用量、成本、趋势及缓存命中零读盘测试。T3 的 H16 转为硬断言，未派生能力 4 → 2；`homeMetrics.js` 静态硬编码 247 → 0，零字面量平台文件 8 → 9，剩余硬编码总量 1448 → 1201。
- 2026-12-15 P0.5d 第一部分（渲染端共享设施，不含面板壳）完成：
  - **落地**：六组 codeX utils 与依赖上提为通用模块；新增 `localDraft`、`createAgentStreamComposable`、`createHistoryHydration`、`createTabAdapter` / `createHistoryAdapter`；`ProjectTabs`、`HistorySidebar`、`MessageList` 与消息依赖闭包上提，codeX 原路径均保留兼容。WorkBuddy 全部改引 agentCommon，B6–B18 清零；N1/N2 旧工厂名改为 `@deprecated` 配置别名；C2–C5 改用正确的 `chat.*` 词条。
  - **保留差异**：Codex 流处理与 compact / metrics / fileStat / 文件预览 / proxy 耦合，本期不强抽；Codex 分页历史与 WorkBuddy 后缀对位不同构，不强复用。共享消息组件通过 `messageItemComponent` / `toolMessageComponent` / `toolAgentComponent` 注入兼容 codeX 的 ToolAgent，共享层不反向引用 claudeCode。
  - **缺口变化**：T1 跨 provider 引用 16 → 3（仅 B3–B5），命名缺口文件 7 → 5（N1/N2 清零）；T2 能力缺口 4 → 0。N3 的通用 `localDraft` 与导出名已落地，但旧 `codexEmptyDraft` 仍被主进程注册项引用，两个旧文件作为兼容保留，不能记为清零。
  - **测试**：六项行为变异验证均按预期失败并恢复；WorkBuddy + Codex 相关 696 条实跑为 694 通过、2 条重构前已存在的 apply-patch 用例失败，未新增失败。组件模板聚焦 123/123。全量 npm test 1218 + 500 条通过（1718，0 失败，1 跳过），contract 185 文件 1492/1492，build 通过。8 个路径锁定型测试文件以 `0bef36f` 单独做契约升级，其余既有测试零改动。
  - **面板壳接口约束**：profile 必须分别声明 run mode 与 thinking/effort 档位，共享壳不内置统一列表。Claude 为 `edit_automatically` / `plan_mode` 与 low / medium / high / xhigh；Codex 独立声明 sandbox 两档与 minimal / low / medium / high / xhigh（支持时按 Codex CLI 版本扩展 max / ultra）；WorkBuddy 为 readonly / auto 且无 effort 选择器；Antigravity 为 default / accept-edits / plan，effort 从 ACP `configOptions.thought_level` 与 `availableModels` 运行时读取，不写死。详见指南 3.3。
  - **提交**：`cf94c8c`、`4d93c8a`、`bd897ab`、`d7f794b`、`41432f9`、`ff38d89`、`0bef36f`。
- 2026-12-15 P1 主进程骨架落地：新增 `electron/antigravity/` 与 `antigravityAgent.js`、provider 注册项、storage shape、声明式通道/preload 和组合根登记。ACP 在 readiness 通过前不构造进程；stderr 命中 OAuth 即杀进程树并封锁同配置重试；共享启动看门狗 + turn 空闲看门狗 + cancel/杀树兜底 + 有界 finalizer；旧 finalizer 不碰替换 run。`session/load` 回放按批次出现序号跨 run 去重，保留历史中真实重复原文。官方 `transcript_full.jsonl` 四类行与媒体恢复、session/list cwd 本地过滤、ACP/headless 分通道 usage、provider row → env 注入均已实现。模型/模式/thinking 档位的接口是 `system/init` 与 `GET_SESSION_CAPABILITIES` 返回的 `models/modes/configOptions`，setter 为 `SET_MODE/SET_MODEL/SET_CONFIG_OPTION`；`thought_level` 可选值不写死。
- 2026-12-15 P1 验证回写：33 项 Antigravity 单测通过；真实冒烟脚本 `tests/e2e/smoke-antigravity-p1.cjs` 使用 `https://api.mindcraft.com.cn/antigravity`、本机 key_user（不打印）和 agy v1.5.31，经 `registerAgentIPCs` 与声明式 preload 跑通 11/11 检查，包含流式、工具卡、权限允许、用量、cancel、图片、官方历史媒体与列表，OAuth=未触发；禁止 login/logout，未启动 headless 对话。build 通过。T1 通过；全量 T2/T3 暂受 P2 渲染注册未接入、P3 横向声明按范围未做，以及 T3 `ipcChannels` 既有指纹基线需契约升级影响，不能记为全量全绿。提交：7380a58、42d9d9f、84a309c、1d99896、c966220、561ede0、8e4b669、223a508、a454cfe、5692c05、711186f、66c323f、6a36efd、957e3c3。
- 2026-12-16 P3 完成（主进程 + 脚本级真实编排）：注册项派生第四 provider、全集 / legacy 回退、run_mode、8 秒启动窗口与惰性 dep；H12 / H15 / H16 横向能力补齐。17 项 Antigravity 编排测试、32 项 wiring、117 项旧编排、43 项 T1/T2/T3 全过；T2 只留 P2 渲染注册基线。`tests/e2e/smoke-antigravity-p3.cjs` 真实反代 21/21 通过，含 create/send/wait/stop/rename/delete、图片、UI 回执及官方删除，OAuth=未触发。真实应用 UI 验收清单见 4.1 P3，待含 P2 的本分支构建统一验收。提交：b533cd2、f35cc6f、84f4380、26b1348、009853b、80c5002。
- 2026-12-16 P0.5d 第二部分（面板壳、profile 与设置环境块）完成：
  - **落地**：新增 `CliAgentPanelShell` / `createCliAgentPanelProfile` 与 `CliEnvironmentSetting` / `useCliEnvironmentSetting`。WorkBuddy `index.vue` 2210 → 32 行，项目/会话、滚动、输入与图片、排队、历史水合、编排、运行态由壳持有；sessionPrefix、preload IPC、run mode、effort、能力、文案、runtime/history/composable 钩子由 profile 声明。tab/history 实际调用切到参数化工厂，旧别名保留。设置环境检测、路径、安装与更新消费共享组件，登录、渠道、模型、默认模式、渠道移植保留差异。
  - **effort / ACP 接口**：支持 `none / static / cli-version / acp-runtime`，分别覆盖无能力、模型门控、CLI 版本门控与 ACP 运行时；WorkBuddy 只声明 `readonly / auto` 且无 effort。`getEffortRuntime` 提供当前运行时档位，`onRunModeChange` / `onEffortChange` 接 provider setter；无数据不回退其它 provider。P2 按指南 3.3 填 `thought_level + availableModels` 派生逻辑与 `SET_MODE` / `SET_CONFIG_OPTION`。
  - **契约与品牌**：`92e22d1` 对 10 个锁旧实现位置/函数名的测试文件逐项做契约升级，无删除、skip 或降低行为预期。环境块抽取后 `cbCliNameNote` 仍在共享组件中按 profile 渲染，`codebuddy-i18n` 改断言共享模板 + profile 实际值，品牌护栏实跑通过。
  - **验证**：受影响测试 731/731 通过（WorkBuddy、CodeX、共享面板与 T1；排除既有 `codex-apply-patch-preview` 两失败及 P2 尚未接入造成的 Antigravity T2 H1）。扩大口径曾实跑 734 条为 731 通过、上述 3 条失败。两项行为变异验证（撤掉排队发送、撤掉路径保存 IPC）均按预期失败并恢复。T1 保持 3 条跨 provider 引用 + 5 个命名缺口文件，未新增；T2 不扩大基线。
  - **阶段边界**：P0.5d 完成；P0.5e 仅完成渲染端收尾，A.9 真实应用冒烟与主进程 `cliOrchestrationDeps` 仍未完成。
  - **提交**：`d9a813f`、`92e22d1`、`7feea7c`。
- 2026-12-16 P2 完成（实现与自动化验收，真实应用 UI 待统一冒烟）：Antigravity 面板以薄壳复用共享输入、图片、排队、历史、状态栏与 metrics；ACP 运行时驱动模型、模式和按模型基名过滤的 effort，禁止静态档位与 auto。设置页接入反代/AI Studio、key 保密、订阅登录只读状态、代理和默认值；agy 目录/删除/更新 IPC 与 SHA-512 校验安装落盘。官方 favicon SVG 入库，双语渲染端与主进程词条齐全。SQL 导入导出、ccSwitch、脱敏与 providerStorage 往返补齐，T2 清零；T1 仅按指南 4.1 豁免纯数据通道声明的 provider 文件名，T3 对新增内建分支更新精确指纹，未放宽扫描。新增 renderer/runtime selectors/config transfer/release 测试并登记 npm test。最终 Antigravity 64/64、WorkBuddy 与共享回归 459/459、T1/T2/T3 43/43、codebuddy-i18n 9/9，build 2803 modules 通过；未执行真实 P2 应用冒烟，后续按 4.1 清单验收。
- 2026-12-16 P0.5c 余项 S2/S3 完成：四个主进程注册项补齐 `importExport`，SQL 构造、ccSwitch 映射、系统导入 / 导出 IPC、生产 deps、渲染端分组 / 计数 / 汇总全部按注册表驱动；旧 SQL 函数名、IPC 计数字段、辅助函数和计数 props 由动态兼容层保留。CodeBuddy / Antigravity 脱敏导入继续落库且不清空在用运行时 key；新增 Antigravity IPC 写回与脱敏用例。受影响 7 个测试文件 156/156 通过，build 2803 modules 通过。三项变异验证（移除 SQL 钩子、ccSwitch 映射、运行时写回）均按预期失败并恢复。T3 未派生能力 2 → 0，零字面量平台文件 9 → 14；本轮七个目标文件硬编码 552 → 11 处，当前 11 个残留文件合计 800 处。提交：`78b1df2`、`d4135ec`、`d74fc7b`、`dbc89ed`。
