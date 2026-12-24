# 会话编排（Session Orchestration）

> 状态：P1 已落地（2026-11-13，双 provider + 指挥控制台 + 预激活；beta.30 起支持
> 跨项目目标与"最近激活"面板；beta.31 起 send 自动新建兜底 + 派发启动窗口 +
> 编排总开关 + 空活动隐藏控制台；beta.32 起控制台行带最近任务摘要；
> **beta.33 起完成推送**（攒批合并注入指挥会话）与**会话排队**
> （when_busy:"queue"，turn done 自动按序发送）；**beta.35 起运行中插队**
> （claude 专属 when_busy:"interrupt"，streamInput 并入当前轮）；**beta.36 起
> 图片附件**（image_paths，双 provider）；**1.5.0 起编排指定模型与思考强度**
> （`orchestrate_send` 可选 `model`/`effort`、`orchestrate_list_sessions` 返回当前激活渠道 `modelControl`、
> 设置中心独立开关 `app.orchestrationModelControlEnabled` 默认开启））。
> 本文是该能力的架构契约，改动编排行为前先读本文。
> 关联代码：`packages/agent/electron/shared/orchestrator.js`（编排核心，provider 无关）、
> `packages/agent/electron/orchestratorBridge/`（CodeX / CodeBuddy / Antigravity 触发面）、
> `claudeAgent.js` / `codexAgent.js` / `antigravityAgent.js` / `codebuddyAgent.js`（驱动层接线）、
> `packages/agent/src/components/agentCommon/OrchestratorPanel.vue`（控制台面板）、
> `tests/orchestrator.core.test.js`、`tests/orchestrator.panel.test.js`、
> `tests/orchestrator-model-control.test.mjs`、`tests/orchestration-wiring-contract.test.cjs`。

## 1. 能力定义

一个"指挥"会话（普通 ClaudeCode 或 CodeX 会话）可以驱动**其他会话（两种 provider
皆可，beta.30 起含跨项目会话）**：注入用户消息、查询状态、等待完成、中止运行。
被驱动的会话在 UI 上获得与手动输入完全一致的实时效果（流式消息、运行状态、权限
弹窗），全程不需要切换会话、不模拟鼠标键盘。人也可以通过"指挥控制台"面板以同样
链路直接分派。

动机：多会话并行实验场景（如 gt-font-factory 的 V3 实验线）此前只能靠人工在会话间
中转指令，或用 RPA 模拟键鼠，既慢又不可审计。

## 2. 架构分层（三触发面，一编排核心，双驱动层）

```text
触发层 ① ClaudeCode 会话：createSdkMcpServer 进程内 MCP（零子进程/零网络）
       ② CodeX 会话：mcp_servers 注入 → mcpStdioServer.js 子进程
          → 127.0.0.1 HTTP bridge（随机端口 + 随机 token）
       ③ 指挥控制台面板：CORE_CHANNELS.ORCHESTRATOR_PANEL_* IPC（人直接分派）
           ↓ 三面共用 buildToolSpecs() 单一事实源 + dispatchOrchestratorTool
编排核心 packages/agent/electron/claude/orchestrator.js（不 require 任一 agent）
           目标解析 / busy 互斥 / scan 会话认领 / wait 聚合 / 断环 / 预激活元数据
           ↓ registerOrchestratorProvider('claude'|'codex', dep) 依赖注入
驱动层 claude：runClaudeAgentQueryProgrammatic → handleClaudeAgentQuery（与 AGENT_QUERY 同实现）
       codex：runCodexAgentQueryProgrammatic → handleCodexAgentQuery（同上）
           ↓ 现有链路：resume → query()/exec → agentSessions/codexSessions → safeSend
UI      useClaudeAgentStream / useCodexAgentStream 的 onAgentMessage 按 chatKey 路由
        （与激活 tab 无关）；_orchestrated user 气泡带"来自指挥"徽标
```

硬规则：

- 编排核心不 require `claudeAgent.js` / `codexAgent.js`（避免环依赖）；运行时能力由
  各 agent 在 setup 时注入：`listProjectSessions / runProgrammaticQuery /
  getRuntimeState / claimSession / abortSession / log`。
- 程序化入口与 IPC handler 共用同一 handler 实现；合成 event 只含 `sender`。
  CodeHub 在用户实际激活 agent 项目标签时同步登记 `cwd → webContents`（在
  `activateTab` 内执行；派生 key watcher 仅补充 cwd 水合时序），程序化 query
  按目标 cwd 选择该项目所在窗口；后台恢复/扫描不登记，未登记时保留原来的首个
  存活窗口兜底。不得改成向所有窗口广播（避免重复权限弹窗与会话状态写入）。
  handler 内对 event 的使用全部是 `event.sender` / 整体赋值。
- 触发面 ① 的 MCP server 每个 turn 新建实例，闭包绑定 `(cwd, commander)`；构建失败
  降级为无编排工具，不阻断会话。触发面 ② 的注入失败同样降级 warn。
- 面板分派/停止**必须**经 `dispatchOrchestratorPanelSend/Stop` 复用
  `orchestrate_send / orchestrate_stop` 全链路（busy 互斥、scan 认领、预激活、
  `_orchestrated` 气泡全部生效），禁止旁路直调 agent handler。

### 2.1 CodeX 触发面配方（实测验证，勿凭记忆改）

codex CLI 外部进程，进程内 MCP 不可能。注入方式（每 turn 的 `-c` config 覆盖，
不污染 `~/.codex/config.toml`）：

```toml
[mcp_servers.mindcraft_orchestrator]
command = "<process.execPath>"
args = ["<mcpStdioServer.js 绝对路径>"]
default_tools_approval_mode = "approve"   # 枚举 auto/prompt/writes/approve
# env 注入走 thread 级 extraEnv（cliTransport 合并进 spawn env，不进 CLI 参数）：
#   ELECTRON_RUN_AS_NODE=1, ORCH_BRIDGE_PORT, ORCH_BRIDGE_TOKEN, ORCH_CTX(JSON)
```

- `default_tools_approval_mode="approve"` 是唯一能让 MCP 工具在
  `approval_policy=never`（exec 单向模式固定值）下放行的取值。
- 打包态：`orchestratorBridge` 经 electron-builder `asarUnpack` 解包，
  `resolveOrchestratorServerScript()` 把 `.asar` 重写为 `.asar.unpacked`
  （ELECTRON_RUN_AS_NODE 模式读不了 asar 内脚本）。
- bridge 安全边界：仅监听 127.0.0.1、随机端口、`crypto.randomBytes(24)` token
  （仅经 env 注入子进程）、请求体上限 1MB。

### 2.2 权限门禁差异（两 provider 不同，产品上可接受）

- ClaudeCode：在默认 `edit_automatically`（UI 展示为“自动模式”）下，`canUseTool` 宿主自动放行编排 MCP 与命令调用，避免指挥或子会话无声挂起；当用户在会话中显式切换为 `ask_before_edits`（编辑前询问）且渠道策略为 `ask` 时，编辑、MCP 工具与非白名单 Bash 会在对应工具卡上展开人工确认（允许/拒绝）。编排派发给 Claude 的默认 `run_mode` 为 `edit_automatically`（传入 `auto` 或 `accept-edits` 同归一为 `edit_automatically`）。
- CodeX：exec 单向模式无审批回路，MCP 工具以 `approve` 预放行（与会话级
  `approval_policy=never` 既有行为一致）。防护依赖核心层：busy 互斥、自指拒绝、
  断环（被编排驱动的 codex turn `allowWrite=false`，写工具直接拒绝）。

## 3. 工具集（server 名：`mindcraft-orchestrator`）

| 工具 | 类型 | 说明 |
| --- | --- | --- |
| `orchestrate_list_sessions` | 只读 | 列出项目指定 provider 的会话（标题、chatKey 尾 8 位、运行状态、是否可 resume） |
| `orchestrate_status` | 只读 | 查询单个/全部会话运行状态 |
| `orchestrate_send` | 写 | 注入消息。参数 `session`、`prompt`、`run_mode`（声明了执行模式的 provider，默认取目标 provider 的自动档）、`create`、`wait`、`timeout_seconds`、`provider`（默认同指挥会话） |
| `orchestrate_stop` | 写 | 中止运行中的会话（等价 UI 停止按钮） |

目标 provider 是 codex 时不发送 `runMode`（exec 单向模式无 run_mode 语义）。

### 3.1 按需建会话（create 模式，beta.29 起，beta.30 双 provider，beta.31 自动兜底）

`orchestrate_send` 目标会话不存在时，以 `session` 为名称**新建会话**并直接
派发（worker 按需扩张：新任务开新会话，不必先让用户去 UI 手动建）。
claude / codex 双 provider 同构：

- 新 chatKey 由核心层生成（claude：`session-orch-<uniq>`；codex：
  `session-orch-cdx-<uniq>`，36 进制时间戳+随机尾段，渲染端
  ORCHESTRATE_ENSURE_SESSION 物化对格式无假设）；
- `sessionName` 随 query 透传 → transcript 落 `<mindcraft_session_name>` 标签，
  扫描标题即用户可读名（与 UI 建会话一致，双端标题提取最优先读该标签）；
- 与 UI 新建会话首条消息同路径，身份绑定由既有链路自动闭环：
  - claude：SDK 流首 `session_id` 早注册（AGENT_EARLY_CLI_SESSION）+ binding repair；
  - codex：`startThread` 新线程 → 首个 `thread.started` 事件经
    `bindCodexThreadIdentity` 绑定 identity 并写 registry；
  - 双端渲染端扫描刷新按 chatKey 索引对账，回填 filePath/cliSessionId，无重复条目；
- `runMode` 仅 claude 透传（codex exec 单向模式无 run_mode 语义）；
- **自动兜底（beta.31）**：目标不存在且**无近似会话**（candidates 空）时，
  未传 `create` 也自动走新建路径，返回体标注 `autoCreated: true` 与
  `note`（模型可感知可纠正）。实测依据：beta.30 下模型拿到 hint 也不传
  `create`（gaotongfont-web 指挥会话七次重试全部丢失该参数，transcript
  取证），"显式开关"依赖模型执行可靠度不成立；
- 多命中歧义（candidates 非空，如标题中缀命中多个会话）**不**自动新建：
  报错并列出候选要求精确引用，防止打错的标题静默建出错误会话。

### 3.1.1 派发启动窗口（beta.31，wait:false 语义兑现）

`runProgrammaticQuery` 的 promise 要等目标会话**整轮**完成才 resolve（双
provider 的 handleXxxAgentQuery 全程 await），而 codex CLI 对 MCP
tools/call 有 **300s 硬超时**——beta.30 实测（gt-font-factory）：长任务派发
全量 `timed out awaiting tools/call after 300s`，登记表空、面板空、编排日志
0 条，但目标 turn 实际在跑（UI 蓝点）。修复：send/create 派发只等
`ORCH_DISPATCH_STARTUP_WINDOW_MS`（3s）启动窗口——窗口内 reject = 启动
失败（上报调用方）；resolve = turn 秒级完成；超窗仍在跑 = 派发成功异步执行
（`orchestrate-send-async-error` 落日志，状态经 status/完成推送/UI 查询）。
登记（面板可见）在窗口后立即发生，不再等整轮。

### 3.1.2 编排总开关（beta.31）

设置 → 会话编排（`app-settings.json` 的 `app.orchestrationEnabled`，**缺省
开启**——MindCraft 核心能力，安装即用；关闭是显式选择）。关闭后：

- claude 会话不注入编排 MCP（`buildOrchestratorMcpServersForQuery` 每 turn
  现查，即时生效，无需重启会话）；
- codex 会话不注入 stdio MCP（`mcp_servers` config 覆盖不加）；
- 指挥控制台 tab 隐藏（双视图）；面板 send/stop IPC 直接拒绝；
- 进行中的编排任务不受影响（只挡新注入/新分派入口）。

### 3.1.2a 编排指定模型与思考强度（1.5.0）

指挥会话在派发任务时可为目标会话指定 `model` 与 `effort`（覆盖新建与已有会话派发两类场景；不新增独立工具，也不支持无 `prompt` 的纯切模型调用）：

- **设置开关**：设置 → 工作台 → 「允许编排指定模型与思考强度」（`app-settings.json` 的 `app.orchestrationModelControlEnabled`，**默认开启 `true`**，依赖总开关 `orchestrationEnabled`）。关闭后：
  - `orchestrate_send` 工具 schema 隐藏 `model` / `effort` 参数；
  - `orchestrate_list_sessions` 不返回 `modelControl` 清单；
  - 若指挥官因旧缓存仍传入 `model` / `effort`，核心层不报错、直接忽略并在返回体 `note` 中提示；
  - AGY 侧将 `modelControl` 布尔写入 `ORCH_CTX`，切换开关时 `antigravityConfigFingerprint` 变化并驱动 ACP 刷新 `<appDataDir>/mcp/mindcraft-orchestrator/*.json` 懒加载 schema 缓存，消除新旧 schema 漂移。`mindcraft-orchestrator-readonly`（worker 只读模式）恒不暴露写参数与 `modelControl`。
- **零硬编码与渠道边界**：可选模型**仅来自目标 Provider 当前激活渠道里用户自己添加的模型**（由各 provider 注入的 `getModelCatalog()` 实时提供，不拉取端点全量 `/models`，也不在 `list_sessions` 里同步阻塞拉起新 ACP/CLI 进程）：
  - Claude Code：`resolveEffectiveRuntimeConfig()` 的 `models` + `tierModels`（兼容 `haiku`/`sonnet`/`opus`/`fable` 档位别名），默认档位 `low/medium/high/xhigh/max`；
  - Codex：当前激活渠道 `models` + `alternativeModels` + `model`（同时补入 `resolveCodexSessionModel(..., activeModels)` 避免被重映射），档位按已探测 CLI 版本由 `getCodexReasoningEfforts(cliVersion)` 计算；
  - Antigravity：API Key 模式取 `runtimeConfig.readPublicConfig().modelOptions`（桥接 Claude 始终暴露干净基名 `claude-sonnet-5-5`/`claude-opus-5-5`，绝不泄露载体 `gemini-4-carbon`，档位固定 `low/medium/high`），Account 模式仅复用已存活 transport 能力快照并标记 `dynamic: true`；
  - WorkBuddy（CodeBuddy）：API Key 模式取当前渠道 `models`（Responses 协议暴露 `RESPONSES_SUPPORTED_EFFORTS`，Chat/Anthropic 协议标记 `supportsEffort: false`）；Account 模式取 CLI 本地账号目录 `modelIds`/`modelDetails`。
- **向前兼容与档位夹紧（新模型发布而软件未更新时“可以不准、不能不可用”）**：
  - `model` 匹配顺序：忽略大小写精确命中 → Claude 档位别名 → 唯一子串命中；不在当前渠道已添加清单里则报错并附候选清单；目录为动态/未知（如 AGY Account 冷态）时原样透传不拦截。
  - `effort` 统一排序轴 `minimal < low < medium < high < xhigh < max < ultra`：优先精确命中目标模型可用档位 → 否则按轴距离夹紧到最接近档位（等距取更高档）→ 模型不支持或未知时忽略 `effort` 照常派发（或动态透传），并在返回体 `applied` 字段回显 `{ model, effort, clampedFrom, ignoredEffort }`。
- **并发与持久化边界**：
  - 目标 busy + `when_busy:"reject"` 直接报错，不改目标会话模型；
  - 目标 busy + `when_busy:"queue"` 先校验再入队，队列项携带 `model`/`effort`/`modelTier`，出队 `drainDispatchQueue` 透传；
  - Claude `when_busy:"interrupt"` 若要求切换与当前运行轮不同的 `model`/`effort` 直接拒绝并提示改用 `queue`；
  - 单会话持久化统一写入 MindCraft 自有 SQLite `session_runtime` 表（绝不写 `~/.claude` / `~/.codex` / `~/.gemini` / `~/.codebuddy`），四家 `run*AgentQueryProgrammatic` 通过 `ORCHESTRATE_ENSURE_SESSION` 透传 `model`/`effort`/`modelTier` 到渲染端 `CliAgentPanelShell.vue` 同步 `tab.model`/`tab.effort` 与 `_modelExplicit`/`_effortExplicit`（绝不触碰 `tab.metrics`）。

### 3.1.3 完成推送（beta.33，攒批合并注入指挥会话）

`orchestrate_send` 默认 `notify:true`：目标 turn 结束时自动把汇报注入**指挥会话**
（agent-to-agent 闭环，指挥官无需轮询）。核心行为（`queueOrchDoneReport` /
`flushOrchReports`，挂在 `notifyOrchestratorTurnDone` 单点 observer 上）：

- **攒批（coalescing）**：5s 窗口（`ORCH_REPORT_COALESCE_MS`）内多个子会话完成
  合并成**一条**推送、指挥会话一个 turn 通盘处理——子会话结果间可能有顺序关联
  （3 号结论对 2 号的处置有用），逐条唤醒会漏用兄弟结论；
- **busy 续攒**：指挥会话运行中不注入，继续攒到空闲（新到达的完成自动并入同批）；
- **不丢信息**：每个目标带 transcript 尾部提取的最后一条 assistant **完整回复**（
  `extractLastAssistantSummary(..., { full:true })`，claude/codex/codebuddy/antigravity），
  不在汇报生成、IPC 或面板状态存储层做 500 字硬截断；长汇报在聊窗仅显示层默认折叠，
  提供“展开查看完整汇报”入口，完整原文仍注入指挥官模型且可随时展开查看。提取失败提示"打开
  目标会话查看"；汇报还附**仍在运行的其他子会话**清单（辅助叫停/再派决策）；
  注入失败重入批重试 ≤3 次（`ORCH_REPORT_MAX_ATTEMPTS`），超限落
  `orchestrate-report-push-error` 日志（dropped:true）；
- **断环豁免**：推送注入的 turn 带 `_orchestration.report:true`——它是"指挥官被
  唤醒的决策 turn"，双 provider 的断环规则（被编排驱动只给只读工具）必须豁免，
  指挥官保留完整编排权；注入渲染复用 `_orchestrated` 气泡（by=orchestration-report）；
- **跳过推送**：面板派活（by=console，人自己在看控制台）、`notify:false`（send
  参数按次关闭）、登记行无 `byCwd`（无法定位指挥会话项目，宁可不推不错推）；
- **嵌套语义**：指挥 B 本身被 A 驱动时，B 的 worker 完成同样推给 B（B 空闲后注入，
  report turn 有全权）；`by` 为最近派发者——多指挥官场景"谁最后派的活谁收汇报"。

token 提示：推送会自动开启指挥会话新 turn（消费 token），闭环长任务链可按次
`notify:false` 关闭。模型侧不再暴露独立的 `orchestrate_wait` 工具：同步等待由
完成推送（push）承担，程序化等待（`orchestrate_send` 的 `wait:true` 与内部
`waitForChatKeys`）保留在核心层。

### 3.1.4 会话排队（beta.33，when_busy:"queue"）

`orchestrate_send` 目标 busy（运行中）时的行为由 `when_busy` 决定：

- **`reject`（默认，beta.33 前的既有行为）**：报错 + hint（换会话/排队/等待完成推送）。
  默认不静默排队——拿到 `sent:true` 但指令实际排在半小时后会扰乱模型时间线
  认知，且排着的指令可能因前一条结果而过期；排队必须是**指挥官的显式选择**；
- **`queue`**：指令进目标会话 FIFO（`dispatchQueues`，主进程 Map，上限
  `ORCH_DISPATCH_QUEUE_LIMIT=5`），返回 `{ queued:true, position }`；登记行
  lastPrompt 刷新为排队任务（面板摘要可见最新安排）。**双 provider 均支持**——
  队列在主进程，不受 codex CLI 单轮串行/无法注入的限制；
- **消费**：turn done（`notifyOrchestratorTurnDone` 单点）自动按序发送队首
  （链式——该 turn 的 done 再消费下一条）；done 瞬间仍在跑（竞态）不抢跑；
  出队发送落 `orchestrate-queue-dispatch` 日志，启动失败丢弃该条并落
  `orchestrate-queue-dispatch-error`；
- **可见/可取消**：`orchestrate_status` 行带 `queuedDispatches` 数；
  `orchestrate_stop` 叫停语义含"别再干新活"——连带清空该会话队列并在返回中
  标注 `clearedQueue`；
- 内存态不持久化（红线一致），应用重启即清。

### 3.1.5 运行中插队（beta.35，when_busy:"interrupt"，claude 专属）

UI 在运行中的会话发消息，本就走 `handleClaudeAgentQuery` 的 existing 分支
`query.streamInput`（往当前轮并入一条 user 消息，**不打断原工作**，agent 在
同一轮内通盘考虑原任务与新指令）。beta.35 把这条路暴露给编排层：

- **`when_busy:"interrupt"`**：先经 provider deps 的 `peekRunRouting(chatKey)`
  预检（复用路由纯函数 `resolveClaudeRunRouting`，用 run 自身 runtime 值比对，
  `runtimeChanged` 恒 false）。预检 `action==='stream-input'` → 走统一派发路径
  （底层自动 streamInput 并入），返回 `{ interrupted:true, mode:'stream-input' }`，
  落 `orchestrate-send-interrupt` 取证日志，`_orchestration.interrupt` 标记随
  payload 下发；该轮结束照常走完成推送（notify）；
- **不可安全注入时如实报错**（不静默换方式）：预检 `reject`（查询正在中止/
  无 Query）或 `replace`（**SDK 已见过任意 result**——此时 streamInput 会在写入
  后立即关闭 stdin，权限问答通道断裂；或权限控制流已断裂）→ 报错带 routing
  原因，hint 引导改用 `queue`/等待完成推送。打断重启（replace 的真实动作）**不是**
  插队，不代模型做主；
- **codex 明确不支持**：exec 单轮串行，注入消息会被 CLI 丢弃——直接报错引导
  `queue`（队列在主进程，不受 CLI 限制）；
- **竞态**：busy 检查与预检之间目标恰好空闲（`idle`）→ 按普通发送直接送达
  （不报错），返回注明"未插队"；
- **断环语义**：streamInput 不重建 Query，目标轮的 MCP 工具集保持不变——
  `interrupt` 标记不参与断环判定（`orchestrationDriven` 只在新建查询时计算）。
  即被并入的轮保持原有权限模式；若该轮由用户手动开启，则不受编排断环保护，
  指挥官注入的指令由模型在同一轮内自行权衡。

### 3.1.6 图片附件（beta.36，image_paths，双 provider）

`orchestrate_send` 可随指令附带本地图片（绝对路径数组，≤4 张）——设计稿/
截图直接给目标会话看：

- **存在性在编排层校验**（`fs.existsSync`）：不存在即报错列出缺失项，不静默
  丢图（指挥官拿到 sent:true 却没图会误判）；超上限报错；
- **形状转换在双 provider 程序化入口**（与 UI 粘贴图片同链路）：
  claude `loadLocalImageAsDataUrl` → `{ dataUrl, mediaType }`（buildContent 消费；
  读失败跳过并落 `orchestrate-image-load-failed` 日志）；codex → `{ path }`
  （`resolveImageInputPath` 对存在的系统路径直传，不落临时文件）；
- **排队任务图片随队保留**（queue item 存 `imagePaths`，出队派发原样带上）；
  插队（interrupt）路径经统一 launch payload 同样透传；
- token 提示：图片体积会显著增加目标会话输入 token（base64 放大），指挥官
  应节制使用。

### 3.2 跨项目目标（beta.30）

指挥会话可以驱动**其他项目**的会话（此前限同 cwd）：

- **登记表**（`orchestratedTargets`，主进程 Map，chatKey→entry，LRU 30）：
  每次 `orchestrate_send` 成功（普通 + create + 面板分派，统一经 `toolSend`）
  登记目标会话（provider/title/cwd/projectName/cliSessionId/filePath/by/lastAt）。
  内存态不持久化（红线：编排不新增持久化），应用重启后为空——"本次/最近激活"语义；
- **解析池**（`resolveSessionPool`）：`send/status/stop` 的目标解析 =
  本项目扫描 ∪ 登记表（按 chatKey 去重）。顺带修复 registry 缺失 chatKey 的
  本项目会话被静默跳过的老问题；
- **视野隔离**（beta.37）：`list_sessions` 默认列表 = 本项目扫描 ∪ **本指挥官**
  编排过的登记条目（`by` 匹配 commander chatKey 且 provider 一致）——登记表是
  全局共享的，不过滤会把其他指挥官/面板（`by='console'`）编排的目标串进无关
  指挥官的列表。send 解析池**不隔离**（全局）：跨指挥官目标经 `recent:true`
  发现后仍可直接指挥；无 commander 上下文的调用退化为全局视图；
- **面板视野**（beta.37）：指挥控制台快照按 **byCwd**（发起项目）过滤——
  只显示当前项目指挥的会话（含指挥到其他项目的目标行，`byCwd` 与目标 `cwd`
  分离：面板跨项目派发带 `originCwd`，MCP 派发 `byCwd`=指挥会话项目）。
  cwd 缺省（旧调用方）退化为全局视图；
- **跨项目执行**：目标 summary 带 `cwd` 时，`payload.cwd` / ensure / transcript
  落**目标项目**（本项目会话无 cwd 字段，回落指挥会话 cwd）；日志记录
  `targetCwd` 取证；
- **发现入口**：`orchestrate_list_sessions { recent: true }` 列登记表会话
  （跨 provider，带 `project`/`cwd`/完整 `chatKey` 标注，title 跨项目可能撞名）；
- **预激活边界**：`ORCHESTRATE_ENSURE_SESSION` 渲染端按 cwd 找项目物化。WorkBuddy /
  Antigravity 的共享 CLI 壳在目标项目未打开时会同步创建锁定 cwd 的项目并激活目标
  chat；已有项目只后台接收，不抢切当前项目。项目与 chat 必须先于任何扫描等待完成
  物化，避免后续指令气泡和流事件无处接收。Claude / Codex 未打开项目时仍保留原有
  懒恢复边界；
- **运行状态**：面板与 `status` 经 provider runtime 全局查询，与目标项目是否
  在 UI 打开无关。

### 3.2.1 项目发现派生缓存（1.5.5）

`orchestratorProjectDiscovery.js` 只发现轻量项目摘要，不把面板消息树或完整会话表带入编排路径：

- **面板文件缓存六要素**：owner 为 `orchestratorProjectDiscovery.js`；key 为 `panel-state.json` 绝对路径；source of truth 始终是磁盘文件；以 `statSync` 的 `mtimeMs + size` 为失效签名，文件缺失或读取/解析失败立即淘汰；LRU 上限 16 个文件路径、无额外 TTL；缓存仅含 `[{ cwd, projectName, updatedAt }]`，读取时克隆返回且禁止调用方修改内部值。命中时只允许一次 `statSync`，不得 `readFileSync` / `JSON.parse`，更不得常驻整份 projects/chats/messages 树。
- **SQLite 聚合**：有 `exec()` 的 sql.js/数据库实现优先执行 `SELECT agent, cwd, MAX(updated_at) ... GROUP BY agent, cwd`，只反序列化项目发现需要的三列；不支持 `exec()` 或聚合失败的测试/旧实现平滑回退 `sessionsDao.listSessions(db)`，不改变目标解析语义。
- 项目目录存在性仍以每次调用时的 `statSync(cwd)` 为准，不进入文件派生缓存；显式编排目标继续以内存登记表为事实来源。

## 4. 关键语义

### 4.1 目标解析（`matchSession`）

优先级：chatKey 精确 > chatKey 尾号（≥6 位，右锚定）> cliSessionId > 标题精确
（忽略大小写）> 标题前缀 > 标题包含（中缀简称，仅唯一命中）。多命中返回错误并附
候选列表，不猜测。自指判定：commander 与目标**同 provider 且同 chatKey** 才算自指
（跨 provider 永不自指）。

标题来源（用户口中的会话名 → 目标的映射依据），按优先级：
1. **MindCraft 会话名标签**（`<mindcraft_session_name>`）：UI 显示名随用户消息
   落盘 transcript（主进程 query 入口统一拼装，编排/程序化路径不拼；历史读回
   双端剥离展示层）。用户改名后下一轮即生效，registry 重建也不丢；
2. 用户在 UI 手动重命名或编排显式新建指定名称（`orchestrate_send(create: true, session: "...")` / `orchestrate_rename_session`，`titleSource=user`，SQLite 优先输出并抑制 AGY ACP 自动英文摘要 `session_info_update` 覆盖）；
3. 首条真实用户消息：claude 一直可用；codex exec 会话从
   `response_item/message(user)` 提取（滤 CLI 注入的 AGENTS.md / skills 行）；
4. 兜底名：线程 ID 尾 8 位。
因此指挥会话说"让优化2跑一轮"，模型经 `orchestrate_list_sessions` 即可按
标题选中目标，无需记 sessionId / filePath。

### 4.2 busy 互斥

目标会话存在活跃 run（`running && !resultReceived`）时 `orchestrate_send` 默认
返回 busy 错误，提示换会话/排队或等待完成推送。不隐式中止、不隐式排队——编排方不
允许悄悄替换用户在看的 run。显式出路两条：`when_busy:"queue"`（排队，§3.1.4）、
`when_busy:"interrupt"`（claude 并入当前轮，§3.1.5）。面板分派走同一互斥。

### 4.3 scan 会话认领

目标 `resumeAllowed === false`（仅 scan 发现、无真实绑定）时，先走
`claimScannedProviderBinding`（source: scan → user），认领后 AGENT_QUERY 开头的
provider binding 解析自然拿到 cliSessionId 并 resume。唯一使 scan 绑定可 resume
的路径不变。claude 侧经 `claimClaudeSessionForOrchestration`，codex 侧经
`claimCodexSessionForOrchestration`（额外维护 `cliSessionIds` Map + persistDb）。

### 4.4 断环（防递归编排）

`orchestrate_send` 拒绝自指。程序化驱动的 turn 通过
`payload._orchestration = { by, target }` 标记：

- claude：其 MCP 工具集只含只读工具（`orchestrationDriven=true` 过滤写工具）；
- codex / codebuddy：ORCH_CTX 的 `allowWrite=false`，`tools/list` 仅返回只读工具且 bridge `call_tool` 分发时拒绝写工具；
- antigravity：worker turn（`allowWrite=false`）将 stdio MCP serverName 切换为 `mindcraft-orchestrator-readonly`，与指挥官 `mindcraft-orchestrator` 分离懒加载 schema 目录（防止 AGY CLI 同步 `<appDataDir>/mcp/<serverName>/*.json` 时裁剪正在运行的指挥官写工具 schema）；同时 stdio MCP `initialize` 返回 `instructions`，且在 ACP `agentCapabilities._meta.antigravity.systemPrompt.append === true` 时于 `session/new`、`session/load` 注入宿主编排语义提示词（明确区分 MindCraft 宿主会话编排 `mindcraft-orchestrator` 与 CLI 内置 `invoke_subagent`，不写官方配置目录、不污染 transcript）。

工作会话不能再驱动别的会话，从根本上断 A→B→A 环。指挥控制台面板的 commander 为
`{ provider: 'ui', chatKey: 'console' }`（provider 'ui' 不在 PROVIDERS 内，
永不触发自指保护），其气泡徽标显示"来自指挥控制台"。

### 4.5 内部等待双通道（程序化，模型工具面已移除 `orchestrate_wait`）

`AGENT_DONE` 不保证触发（崩溃场景，见 `session-pitfalls.md`）。内部等待 =
done 事件订阅（两侧 safeSend 的 AGENT_DONE observer 调
`notifyOrchestratorTurnDone`）+ 2s 轮询 `getRuntimeState`（runtime 消失视为结束）
双通道，任一先到即解除。超时上限 60min。该逻辑保留给 `orchestrate_send` 的
`wait:true`、完成推送与测试程序化调用；模型可见的 `orchestrate_wait` 工具已移除，
调用会被按未知工具拒绝。

### 4.6 预激活目标会话（P1 已实施，消除消息丢弃）

程序化发送前，主进程先发 `ORCHESTRATE_ENSURE_SESSION`（claude/codex 各自通道），
渲染端同步物化 chat：按 cwd 找项目 → 按 chatKey 找/建 chat（复用扫描物化形态，
`sessionId=chatKey`、cliSessionId、filePath、标题、已绑定态），不切换活跃会话。
`webContents.send` 保序，ensure 先于后续 AGENT_MESSAGE 到达。随后：

1. `_orchestrated` user 气泡（渲染端仅对带标记的 user 文本渲染，带"来自指挥"徽标）；
2. `handleXxxAgentQuery({ sender }, payload)` 走全链路。

claude 侧物化在 `claudeCode/index.vue` 的 `onOrchestrateEnsureSession`（新建 chat
含完整 runMode/taskState 形态）；codex 侧在 `codeX/index.vue`（复用
`buildChatFromSessionSummary`），这两家项目未打开时仍按原路径等待官方 JSONL 恢复。
WorkBuddy / Antigravity 共享 `CliAgentPanelShell`：已有 cwd 项目保持原选中状态；缺项目时
同步创建并激活项目，随后同步物化 chat、选中和强制保存，不能在 chat 创建前等待扫描。

已知边界：codeHub 按 agentType 懒挂载视图组件（`mountedMap` + `v-show` 常驻）。
跨 provider 编排（如 claude 指挥驱动 codex 目标）要求目标 provider 视图至少打开过
一次（监听器在其 onMounted 注册）；否则该 turn 的流式 UI 无处渲染，transcript 仍
完整落盘，打开目标会话时从官方 JSONL 恢复。这与编排之前的跨视图流式行为一致，
不是编排引入的回归。

### 4.7 指挥控制台面板

`agentCommon/OrchestratorPanel.vue`，挂 ClaudeCode 与 CodeX 两视图工具栏下方，
默认折叠。**beta.31 起无编排活动（登记表空）时整个控制台 tab 隐藏**（与任务
bar"有任务才出现"一致）——面板随 dock 卸载后内部轮询停转，视图侧独立 5s
轻量探测（`probeOrchActivity`，快照同源）驱动 tab 从无到有出现；编排总开关
关闭时同样隐藏（§3.1.2）。数据源 `ORCHESTRATOR_PANEL_SNAPSHOT`（**beta.30 起
为编排活动登记表**：
"本次/最近编排的会话"，跨项目跨 provider，不再列当前项目全部会话；轻量字段
白名单：provider/title/chatKey/chatKeyTail/running/resumeAllowed/updatedAt/
fileSizeBytes/cwd/projectName/lastPrompt，展开时 3s 轮询，document.hidden 跳过）；
运行中置顶、其余按 updatedAt 倒序。跨项目行带项目名 chip；面板派活/停止传
`row.cwd || props.cwd`（跨项目时 transcript 落目标项目）。活动摘要从本地已打开
chats 内存计算，**不**经 IPC 传完整 messages（性能红线）；跨项目/跨 provider 行
本地无 chat，**beta.32 起回落登记行自带的 `lastPrompt`**（最近派发任务的单行
截断摘要，send/create 登记时写入）。

跳转（beta.30 跨项目）：同 provider 先按 `row.cwd` 定位项目（`findProjectByCwd`，
未打开则按 cwd 新建项目并扫描）再选中目标会话；codex 侧选中优先级链含
`pendingJump`（跳转意图 > 运行中 > 上次查看 > 首个）；claude 侧经共用
`populateProjectChatsFromScan`。跨 provider 切视图。面板自身会话从列表排除。

## 5. 数据与红线

- 编排不新增持久化：目标解析走 SQLite sessions/scan 缓存 + 内存登记表
  （`orchestratedTargets`，LRU 30，重启即空），取证走
  `logRunLifecycleEvent`（`claude:orchestrate-send`、`codex:orchestrate-send`
  等），不写官方目录、不加 sidecar。
- 编排目标不含 Codex 原生 subagent 线程（`spawn_agent` 产生的 rollout）：
  扫描层 `extractCodexSessionSummary` 对 `thread_source==='subagent'` 返回
  null，入库/claim 另有防御，存量经 v6 迁移清理。subagent 由其父 CLI 进程
  管理，MindCraft 认领后 resume 会与父进程并发写同一 transcript（R1）。
  详见 `docs/codex-subagent-vs-orchestration.md`。
- Token metrics 不受影响：编排 turn 与普通 turn 走同一条
  `normalizer → TurnStore → snapshot` 链路，无新消费方。
- 会话身份三层模型（chatKey / cliSessionId / filePath）不混用；工具入参只接受
  标题/chatKey 尾号/cliSessionId，内部一律换算成 chatKey。
- 面板快照行字段受契约测试白名单约束（`tests/orchestrator.panel.test.js`），
  新增字段需同步白名单与文档。

## 6. 后续方向（未实施）

- 编排历史与复跑（编排元数据持久化，归属 MindCraft 自有数据）。
- CodeX 侧人工门禁（需 app-server 双向协议替代 exec 单向模式后才有审批回路）。
- 跨 provider 跳转的"切视图后自动选中目标会话"（当前跨 provider 只切视图）。
