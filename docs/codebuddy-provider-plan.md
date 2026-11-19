# CodeBuddy Provider 集成开发方案

> Created: 2026-11-19
> Status: Approved for implementation（按阶段推进，每阶段过测试门禁）
> 参照政策: `docs/provider-runtime-dependency-policy.md`

## 0. 结论摘要

新增第三个编程 agent provider：腾讯 CodeBuddy CLI（`@tencent-ai/codebuddy-code`，命令 `codebuddy` / `cbc`）。

- **集成形态**：仿照 Codex 的**直接外部 CLI transport** 模式（spawn 子进程 + JSONL 流解析），不捆绑其闭源 SDK。
- **核心依据**：CodeBuddy CLI headless 协议官方声明"对齐 Anthropic Claude Code 的命名与协议"（`-p`、`--output-format stream-json`、init/result 消息、`--resume/-r`、`--continue/-c`、`--allowedTools`、`--permission-mode`、`--mcp-config`），事件解析可大量复用 claude 侧既有管线。
- **不集成 WorkBuddy**：WorkBuddy 是闭源桌面办公工作台，无 CLI、无公开 API，不可编排；腾讯系插件能力走 MCP/Skill 开放标准，不依赖 WorkBuddy。
- **腾讯生态为正交路线**（P4，独立于 provider 接入）：企微 MCP（Bot ID+Secret）、腾讯文档开放平台 MCP（OAuth 个人身份）、WecomTeam 技能包进现有技能市场。接入后所有 provider 会话均可调用，不限 codebuddy。

## 1. 背景调研事实

### 1.1 产品区分

| | CodeBuddy | WorkBuddy |
|---|---|---|
| 定位 | 编程智能体（IDE 插件 / IDE / CLI 三形态） | 办公智能体桌面工作台 |
| 可编排性 | CLI headless + Python/TS SDK + HTTP API + ACP | 无 CLI、无公开 API（不集成） |
| 开源 | 闭源，npm 分发 | 闭源桌面应用 |

### 1.2 CodeBuddy CLI headless 协议关键事实（来自官方文档 codebuddy.cn/docs/cli/headless）

与 Claude Code CLI 兼容项：
- `-p` / `--print` 非交互执行；`--output-format text|json|stream-json`；`--input-format stream-json`（stdin jsonl 多轮，附图片 base64，需 `conversationRequestId`：32 位小写 UUIDv7 十六进制）
- `--resume <sessionId>` / `-r`、`--continue` / `-c`，可与 `-p` 组合
- `--allowedTools` / `--disallowedTools`、`--permission-mode acceptEdits`、`--append-system-prompt`、`--mcp-config servers.json`、`--settings '{"model":...}'`
- stream-json 输出以 `init` 消息开始、以含统计的 `result` 结束；`system`/`subtype:"usage_update"` 用量事件（结构对齐 CC 的 TaskUsage）；长连接下后台任务事件 `task_started/task_progress/task_updated/task_notification`
- rewind 协议（`rewind_files`）字段/语义声明严格对齐 CC

已知差异项（实现时必须处理）：
1. **非交互模式必须带 `-y`**（`--dangerously-skip-permissions`），否则文件读写/命令执行被阻止；即使 `-y`，HIGH/CRITICAL 危险命令仍可能要求确认。
2. **`--permission-prompt-tool` 不支持** → MindCraft 的权限确认 UI（canUseTool 式双向通道）不可用；P0 需实测权限交互在 stream-json 下的真实行为，决定 run_mode 映射策略（可能只能支持全自动/仅拒绝两档，UI 上降级提示）。
3. cbc 扩展了运行时 `rewind`（scope: Code/Conversation/CodeAndConversation）与部分成功语义（`fileRewindError`）。
4. 环境变量：`CODEBUDDY_IS_SANDBOX=1`、`CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS=1`。
5. 隐藏 flag：`--rewind-files <msg-id>`、`--resume-session-at <msg-id>`、`--dry-run`。
6. 运行要求 Node.js 18+；纯 `-p` 单发模式不支持后台任务（长驻 stdin 模式才支持）。

### 1.3 鉴权（P0 待实测项）

登录方式（多方来源交叉确认）：
- 微信扫码（国内主路径：CLI 生成链接/二维码，浏览器打开后扫码授权）
- Google / GitHub 账号登录（国际版场景）
- 设备码授权（Device Code Flow，CloudBase 配合场景）
- 手机号/账号密码（VS Code 插件版）

免腾讯账号路径（对内网/企业客户关键）：`~/.codebuddy/models.json`（或项目级 `.codebuddy/models.json`）支持自定义模型 + 自备 API Key：
- 仅支持 OpenAI 接口格式（`url` 一般以 `/chat/completions` 结尾；`api:"openai-responses"` 走 Responses API）
- `apiKey`/`url` 支持 `${VAR_NAME}` 环境变量引用（CLI 启动时解析）；建议文件权限 600
- 官方示例：OpenRouter、DeepSeek、本地 Ollama（`http://localhost:11434/v1/chat/completions`）
- 模型选择环境变量：`CODEBUDDY_SMALL_FAST_MODEL`（lite）、`CODEBUDDY_BIG_SLOW_MODEL`（reasoning）、`CODEBUDDY_CODE_SUBAGENT_MODEL`（子代理）
- 注意：官方未明示配置自定义模型后能否完全跳过平台登录——P0 必须实测

**双通道并重，均为一等特性：**
- **账号登录通道（差异化特性）**：官方云端模型免费额度（混元/DeepSeek），用户体验入口是**应用内登录（In-App Login）**——登录全程在 MindCraft UI 内完成（授权 URL/二维码渲染在应用内弹窗/面板），绝不引导用户打开终端 CLI。此能力为 codebuddy provider 独有（claude/codex 无账号登录概念），是产品差异化亮点。登录态落盘后所有会话复用，设置页展示登录账号状态与过期提示。
- **自备 key 通道（models.json 渠道移植）**：对齐 claude/codex 的设置页配置模式，面向内网/企业客户与已有渠道用户，不依赖腾讯账号。

需实测：
- **主路径**：仅配置 models.json + 自备 key（不登录平台账号）能否完整跑通 headless 全流程（含工具调用、会话 resume）
- 主路径 key 来源（渠道移植，优先级从高到低）：a) MindCraft 渠道体系中已配置的 OpenAI 兼容渠道（codex provider 中转等）直接复用；b) 智谱 GLM Coding Plan 等 Anthropic 协议渠道 → 转换为同厂商 OpenAI 兼容端点（智谱双协议：Anthropic 兼容给 claude 用，OpenAI 兼容端点给 codebuddy 用，同一账号/套餐）；c) 向用户索取或本地 Ollama。注意：部分套餐条款限定"官方支持的指定工具"（如 GLM Coding Plan），渠道移植的合规性由用户自行确认，UI 不做隐藏。
- **产品特性（P2）**：codebuddy 设置页接入 MindCraft 现有渠道体系——用户从已配置渠道列表一键选择 → 自动协议判定/端点转换 → 生成 models.json（apiKey 走 `${VAR}` 环境变量注入，不明文落盘）
- 登录态存放位置（用户目录下配置文件？）与 Electron 托管子进程复用（后置验证，非阻塞）
- token 过期行为与错误信号（用于 UI 提示）（后置验证，非阻塞）
- MindCraft 托管环境下注入 models.json + 环境变量的产品化方案（UI 配置 → 生成文件）

### 1.4 腾讯系插件生态结论

- 企微 AI 开放能力（work.weixin.qq.com/nl/index/aicli）：11 类能力（消息/邮件/文档/表格/智能文档/待办/日程/会议/微盘/通讯录），标准 Agent Skill 包 `WecomTeam/wecom-cli`（CLI 版）/ `WecomTeam/wecom-unified`（对话版）+ MCP 双通道；Bot ID+Secret 鉴权；明确支持企业自研智能体。
- 腾讯文档开放平台 MCP（docs.qq.com/open/document/mcp）：基于 Open API 兼容 MCP，OAuth（QQ/微信个人身份）；配额：免费 2000 次/天、超级会员 2 万/天、Plus 4 万/天。企微文档接口限制：编辑仅限机器人创建的文档。
- 结论：这些能力任何 MCP client 均可接，与 provider 无关；MindCraft 接入后全 provider 受益，强于 WorkBuddy 的封闭模式。

## 2. 架构决策

### 2.1 集成形态：直接 CLI transport

对齐 `docs/provider-runtime-dependency-policy.md` 的 Codex 决策逻辑：
- CodeBuddy 的 TS/Python SDK 与其 CLI 版本强耦合、闭源；引入 SDK = 引入捆绑运行时 + 双重升级链，违背既有政策。
- MindCraft 已有的 run ownership / transcript recovery / lifecycle reconciliation 不能让渡给外部 SDK。
- 直接 transport 接受任意用户自装可执行文件（npm 全局装、或手动指定路径），探测方式照抄 codex/environment.js 模式。

新增决策记录（合并进 provider-runtime-dependency-policy.md，P1 完成）：
| Provider | Production integration | Decision |
| --- | --- | --- |
| CodeBuddy | MindCraft `CodebuddyCliTransport` -> 外部 `codebuddy -p --output-format stream-json` | 直接外部 CLI transport，不用其 SDK |

### 2.3 Git 约定

- 开发分支：`feature/codebuddy-provider`（自 `develop` 切出，方案文档已随分支提交）。
- 按阶段分批提交，提交信息遵循项目现有风格（`feat(codebuddy): ...` / `fix(codebuddy): ...`）。
- 不 push、不合回 develop，除非用户明确要求。

### 2.4 明确不做

- 不捆绑/热更新 CodeBuddy 运行时（用户自装，含引导安装 UI 可后置）。
- 不集成 WorkBuddy。
- P1-P3 不动腾讯系 MCP（正交，P4 单独做）。
- 不实现 cbc 特有 rewind 扩展的 UI（协议字段透传保留即可）。

## 3. 改动清单（按层，文件级）

### 3.1 Electron 主进程（packages/agent/electron/）

新建 `codebuddy/` 模块（结构参照 `codex/`）：
- `codebuddy/environment.js` — CLI 路径探测：PATH 扫描（win32: `codebuddy.cmd/codebuddy.exe/codebuddy.bat` 与 `cbc.cmd/...` 两组名）、`--version` 健康检查（含 cmd shim 处理，照抄 codex/environment.js 的 isExecutableHealthy/Async 模式）、用户可配置路径（`codebuddyExecutablePath`）、安装态标记
- `codebuddy/cliCapabilities.js` — 版本能力探测（对齐 codex/cliCapabilities.js）
- `codebuddy/transformStream.js` — stream-json 事件 → MindCraft 统一消息模型；**优先复用 claude 侧解析**（协议同源），差异点：usage_update 事件、fileRewindError、后台任务事件
- `codebuddy/transformRequest.js` — 请求组装：`-p -y --output-format stream-json` 基线、run_mode 映射（见 2.1 差异项 2）、图片 base64、conversationRequestId 生成（UUIDv7 小写 32 hex）
- `codebuddy/runLifecycle.js` — 会话生命周期、abort、resume（`--resume <id>`）
- `codebuddy/historyReader.js` — 本地会话文件读取（P0 实测确认其 transcript 落盘位置与格式后定型）
- `codebuddy/index.js` — leaf IPC 注册（参照 claude/index.js 的 registerClaudeLeafIpcs 拆分模式）
- `codebuddyAgent.js`（根，参照 codexAgent.js 体量做减法）— 主 IPC handler、DB 挂接、编排挂接

### 3.2 IPC 与共享层

- `packages/agent/shared/ipcChannels.js`：新增 `CODEBUDDY_CHANNELS`（Object.freeze，命名 `codebuddy:<verb>-<noun>`，遵循现有约定）：CHECK_ENVIRONMENT / GET_ENVIRONMENT / SET_EXECUTABLE_PATH / BROWSE_EXECUTABLE / CHAT_SEND / CHAT_ABORT / SCAN_SESSIONS / GET_SESSION / DELETE_SESSION / RENAME_SESSION / GET_MODELS / SET_MODEL / GET_METRICS / GET_SKILLS_STATE 等（以 codex 通道清单为基线裁剪）

### 3.3 存储层

- `packages/agent/electron/db/providerStorage/`：`codebuddyShape.js`（参照 claudeShape.js）+ `index.js` 注册
- `packages/agent/electron/db/dao/providers.js`：provider 枚举扩展
- `sessionRegistry.js` / `sessionRepository.js`：`codebuddy` provider 分支（deleteSessionRecordsByProvider / findSessionRecordByProvider 已按 provider 参数化，扩展枚举与扫描）

### 3.4 前端（packages/agent/src/components/）

- 新建 `codeBuddy/`（参照 `codeX/` 目录结构）：`index.vue` + `composables/useCodebuddyAgentStream.js`（参照 useCodexAgentStream.js）+ `utils/`
- `agentCommon/`：OrchestratorPanel.vue、historyProviderAdapter.mjs、run mode 面板的 provider 适配
- 入口/路由/侧栏注册；`src/locales/zh-CN.json`、`en.json` 新词条（provider 名、环境检测、权限模式降级提示文案）

### 3.5 编排器

- `packages/agent/electron/claude/orchestrator.js`（mindcraft-orchestrator MCP）：provider 枚举 `claude|codex|codebuddy`；send/status/stop/wait/rename/delete 的 codebuddy 分支；transcript 发现路径（P0 实测后补）

### 3.6 测试（tests/）

参照 codex 系列：`codebuddy-provider-defaults.test.mjs`、`codebuddy-provider-activation-order.test.mjs`、`codebuddy-provider-form-new-config.test.mjs`、`codebuddy-provider-toml` 不需要（无 toml）、stream transform 单测（用真实录制的 stream-json fixture）、编排 wiring 契约测试扩展。

## 4. 实施阶段

### P0 — CLI 协议实测（本机，不动产品代码）
1. `npm install -g @tencent-ai/codebuddy-code`（已完成，v2.185.0）。**免登录主路径优先**：先配置 models.json + 自备 key 验证全流程；官方账号登录验证后置为可选步骤，需用户协助扫码时单独申请。
2. 录制并归档 fixtures：`-p` 单发 text/json/stream-json；`--input-format stream-json` 长驻多轮；`--resume`；带/不带 `-y` 的权限行为；abort（SIGINT/SIGTERM）；图片输入；transcript 落盘位置与格式；`--version` 输出；**免登录路径**（仅 models.json + 自备 key 跑通 headless 全流程）。
3. **登录流程侦察（恢复为一等优先级）**：未登录态下 spawn 交互式 `codebuddy`，捕获登录输出的机器形态（授权 URL？终端 ASCII 二维码？轮询接口？），确认登录态落盘位置/格式/过期字段——这决定 In-App Login 的实现方式（URL 渲染 vs 二维码重绘 vs 直接嵌入）。需要真实扫码拿到登录态后：录制官方模型全链路 fixtures、观察 token 刷新行为。
4. 产出《P0 协议实测记录》补充进本文件附录：真实事件 schema、鉴权落点、登录流程形态、与 CC 的差异清单核实。
5. **门禁**：fixtures 齐全（含免登录 + 官方登录两条通道）、差异清单定稿、In-App Login 实现路径明确。若协议与文档严重不符（事件结构对不上），回到方案层重估。

### P1 — Provider 骨架（主进程可跑通）
environment 探测 + ipcChannels + codebuddyAgent 最小闭环（check-env、chat-send、chat-abort、scan-sessions）+ providerStorage + 单测。决策记录合并进政策文档。
- **门禁**：`npm test` 全绿；Electron 手动冒烟：设置页能探测到 CLI、能发起一轮 `-p` 对话并渲染流式消息。

### P2 — 完整会话体验
resume/continue、会话历史读写、删除/重命名、abort 中断恢复、tokenMetrics 接入、前端 codeBuddy/ 面板 + i18n + 表单配置（参照 codex-provider-form）。
**应用内登录（In-App Login，一等特性）**：托管 CLI 登录流程——spawn 交互式登录进程，捕获其输出的授权 URL/二维码（形态以 P0 侦察为准：URL 则应用内 BrowserWindow/内嵌 webview 打开或渲染二维码，ASCII 二维码则解析重渲染），登录成功后读取落盘登录态；设置页展示登录账号/额度状态，过期时提示重新授权。渠道配置（models.json 生成 + ${VAR} 注入）与登录状态同页管理。
- **门禁**：`npm test` + `npm run build` + 手动冒烟（新建/恢复/中断/删除会话、图片输入、应用内完成一次扫码登录）。

### P3 — 编排器接入
orchestrator.js 三 provider 化 + wiring 契约测试 + 面板 provider 标注。
- **门禁**：`npm run test:contract`；冒烟：从指挥会话向 codebuddy 会话 send/wait/stop。

### P4 — 腾讯生态 MCP/Skill（正交，可独立发版）
- 技能市场接入 WecomTeam 技能包（现有 shared/skills 基础设施直接支持 SKILL.md 约定）。
- MCP client 通道：企微 MCP（Bot ID+Secret 配置 UI）、腾讯文档 MCP（OAuth 流程 + 配额展示）。
- **门禁**：权限最小化审查（Bot Secret 加密存储）、真实企微机器人联调一条消息链路。

## 5. 风险与开放问题

| # | 风险/未知 | 影响 | 缓解 |
|---|---|---|---|
| R1 | 鉴权机制（登录态位置、过期行为、免登录边界） | 阻塞 P1 | 已确认登录方式含微信扫码/Google/GitHub/设备码；另有 models.json + 自备 key 的 OpenAI 兼容自定义模型路径（DeepSeek/Ollama 等本地模型可完全不依赖腾讯账号，待 P0 验证免登录边界）。产品策略：双通道——官方云端走一次登录，内网/自持模型走 API Key 配置 UI |
| R2 | 权限确认双向通道缺失（`--permission-prompt-tool` 不支持） | run_mode 只能降级映射 | P0 实测 `-y` 下高危命令真实行为；UI 明示该 provider 的权限模式限制 |
| R3 | 闭源且版本演进快，协议可能漂移 | 升级断裂 | 照抄政策文档升级门禁：记录 --version + help，契约测试锁事件 schema，不追新 |
| R4 | 腾讯文档个人 OAuth 配额（2000 次/天免费） | P4 用户体验 | 配额展示 + 会员引导文案（产品决策） |
| R5 | Windows 下 npm .cmd shim / Node 18+ 依赖 | 环境检测误报 | 沿用 codex environment 的 shim 处理与 Node 路径注入（getEnvWithNodePath） |
| R6 | cbc 与 CC 的事件细微差异（usage_update、fileRewindError、后台任务事件） | 解析层脏数据 | transform 单测用 P0 真实 fixtures 锁行为；未知事件类型容忍透传 |

## 6. 验收标准（整体）

1. 设置页可探测/配置 CodeBuddy CLI 路径，健康检查含版本展示。
2. 新建 codebuddy 会话：流式输出、工具调用渲染、图片输入、abort、resume 全链路可用。
3. 侧栏会话管理（列表/删除/重命名/标题提取）对 codebuddy 会话生效。
4. mindcraft-orchestrator 可 send/wait/stop/rename codebuddy 会话，跨 provider 编排（claude↔codex↔codebuddy）可用。
5. 全量 `npm test`、`npm run test:contract`、`npm run build` 通过；政策文档更新含 CodeBuddy 决策行。
