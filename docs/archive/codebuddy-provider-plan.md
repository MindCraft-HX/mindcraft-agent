# WorkBuddy（原 CodeBuddy）Provider 历史方案与实测记录

> Created: 2026-11-19  
> Status: **历史资料，不是现行架构或最新验收结论**。保留协议调研、接入过程与 fixtures 证据；现行架构见 `docs/codehub/architecture.md`，接入契约见 `docs/provider-onboarding-guide.md`，迁移门禁见 `docs/codehub/migration-plan.md`。  
> 2026-12-17 修订：删除“Claude/Codex 无账号登录概念”的错误概括；明确 WorkBuddy 支持六档 effort。文中的“独有”“主路径”“已完成”“待建”均只代表当时阶段。  
> 运行时依赖政策：`docs/provider-runtime-dependency-policy.md`  
> 品牌名：**WorkBuddy（原 CodeBuddy）**。官方 CLI 与内部稳定 id 仍为 codebuddy。

## 品牌更名记录（2026-12-15）：CodeBuddy → WorkBuddy

- **用户可见名称**：腾讯把 CodeBuddy 的产品品牌升级为 WorkBuddy——桌面版 WorkBuddy v5.11.x，官网 workbuddy.ai / workbuddy.cn，配置根 `~/.workbuddy`（启动时迁移 `~/.codebuddy` 的 legacy local_storage）。MindCraft 里一切用户可见的品牌展示由 CodeBuddy 改为 **WorkBuddy**：agent 名称与描述、Agent 选择器、共享设置页签、WorkBuddy 面板、编排面板徽章、会话提示、渠道移植、导入 / 导出、应用内登录窗口。
- **图标**：换成 WorkBuddy 官方 logo（绿色渐变圆角方块 + 白色猫形吉祥物）。用的是矢量版，原样取自桌面版安装目录 `resources/app.asar` 内的 `renderer/assets/workbuddy-app-icon-*.svg`；接入方式与消费方核对见 A.5 更名条目。
- **官方 CLI 没有改名**：npm 包仍是 `@tencent-ai/codebuddy-code`（latest 2.191.1，2026-12-15 仍在发版），命令仍是 `codebuddy` / `cbc`，环境变量仍是 `CODEBUDDY_*`，默认配置目录仍是 `~/.codebuddy`；npm 上不存在任何 `@tencent-ai/workbuddy*` 包；WorkBuddy 桌面版内置的 CLI 也叫 `resources\app.asar.unpacked\cli\bin\codebuddy`。本 provider 是通过官方 CLI 集成的（见政策文档），由此定下两条规则：
  - **文案规则**：指代 MindCraft 的 agent / 面板 / 会话 / 渠道 / 腾讯账号登录时写 **WorkBuddy**；指代 CLI 可执行程序本体（安装 / 更新 / 探测 / 启动失败 / 版本不兼容）时保留 **CodeBuddy CLI**。设置页环境检测区有一句说明：WorkBuddy 的命令行工具官方名称仍为 CodeBuddy CLI（命令 `codebuddy` / `cbc`）。
  - **内部标识保留不变**（改了就对不上 CLI，或需要做数据迁移）：provider 标识 `codebuddy`、agent key `codeBuddy`、routeAlias、IPC 通道 `codebuddy:*`、i18n 的 key 名、文件与目录名（`codebuddy/`、`codeBuddy/`、`codebuddyAgent.js`、`tests/codebuddy-*`、本文档文件名）、SQLite 的 provider 枚举值、`userData/codebuddy/`、`MC_CB_*` 环境变量、chatKey 前缀 `session-orch-cbb-*`、编排完成推送的 `[codebuddy]` 标注（与 `provider` 参数的枚举值同源）。
- **兼容**：导出文件新写显示名 `WorkBuddy`；更名前的导出文件里写的是 `CodeBuddy`，导入侧按 agentType 识别渠道、不按名称匹配，旧文件照常可用（`tests/codebuddy-config-export-import.test.cjs` 有回归用例）。

## 0. 结论摘要

新增第三个编程 agent provider：腾讯 CodeBuddy CLI（`@tencent-ai/codebuddy-code`，命令 `codebuddy` / `cbc`；界面品牌名为 WorkBuddy，原 CodeBuddy）。

- **集成形态**：仿照 Codex 的**直接外部 CLI transport** 模式（spawn 子进程 + JSONL 流解析），不捆绑其闭源 SDK。
- **核心依据**：CodeBuddy CLI headless 协议官方声明"对齐 Anthropic Claude Code 的命名与协议"（`-p`、`--output-format stream-json`、init/result 消息、`--resume/-r`、`--continue/-c`、`--allowedTools`、`--permission-mode`、`--mcp-config`），事件解析可大量复用 claude 侧既有管线。
- **与 WorkBuddy 的关系（2026-12-15 修订）**：WorkBuddy 是 CodeBuddy 的品牌继任者——桌面工作台 + 与 CLI 共用的运行时；本 provider 在界面上以 WorkBuddy 命名。集成对象仍是官方 CLI（`@tencent-ai/codebuddy-code`），不是桌面应用：桌面版是闭源应用、没有公开的可编排 API，本方案不直接驱动它，与桌面版的会话互通列为后续增强（见 A.10）。腾讯系插件能力走 MCP/Skill 开放标准，不依赖桌面版。
- **腾讯生态为正交路线**（P4，独立于 provider 接入）：企微 MCP（Bot ID+Secret）、腾讯文档开放平台 MCP（OAuth 个人身份）、WecomTeam 技能包进现有技能市场。接入后所有 provider 会话均可调用，不限 codebuddy。

## 思考强度现行事实（2026-12-17）

WorkBuddy 并非没有 effort。CodeBuddy CLI 2.185.0 的 help 和真实请求链路已确认 `--effort` 支持：

```text
minimal / low / medium / high / xhigh / max
```

`minimal` 表示极低思考强度，不是无思考强度。设置中的 active provider、会话显式选择、`AGENT_QUERY` 与 CLI 参数必须保持同一映射；不同模型仍有自己的 supported/default efforts，不能用其他 Agent 的列表覆盖。现行契约见 `docs/provider-onboarding-guide.md` 第 5 节。

## 1. 背景调研事实

### 1.1 产品区分（2026-12-15 修订）

| | CodeBuddy | WorkBuddy |
|---|---|---|
| 关系 | 原品牌名；官方 CLI 沿用此名（`@tencent-ai/codebuddy-code`，命令 `codebuddy` / `cbc`） | CodeBuddy 的品牌继任者（2026-12 桌面版 v5.11.x；官网 workbuddy.ai / workbuddy.cn） |
| 定位 | 编程智能体命令行工具（原 IDE 插件 / IDE / CLI 三形态） | 桌面工作台 + 与 CLI 共用的运行时；配置根 `~/.workbuddy`，启动时迁移 `~/.codebuddy` 的 legacy local_storage |
| 可编排性 | CLI headless + Python/TS SDK + HTTP API + ACP | 桌面应用本身无公开 API；内置的 CLI 仍叫 `codebuddy`，独立调用需要单独认证（见 A.10） |
| 本方案的集成对象 | **是**（MindCraft `CodebuddyCliTransport` → 外部 `codebuddy`） | 否（不直接驱动桌面应用）；界面品牌名使用 WorkBuddy |
| 开源 | 闭源，npm 分发 | 闭源桌面应用 |

> 初版（2026-11-19）这张表写的是「WorkBuddy：办公智能体桌面工作台，无 CLI、无公开 API（不集成）」，第 0 节与 2.4 节据此写了「不集成 WorkBuddy」。品牌更名后的事实是：WorkBuddy 是 CodeBuddy 的品牌继任者，桌面版内置的 CLI 仍叫 `codebuddy`，npm 包与命令名都没有变。结论改为「集成官方 CLI，界面品牌名用 WorkBuddy」。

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
- **账号登录通道（当时实现）**：官方云端模型免费额度，用户体验入口是应用内登录。账号/API 两类鉴权在现行底座中对所有 Provider 对称建模；Claude Code / Codex 当前未产品化账号登录只是实现范围，不是“无账号概念”，详见 `docs/codehub/architecture.md`。登录态由 CLI 管理，设置页只展示脱敏状态。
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

- 开发分支：`feature/codehub-expansion`（2026-12-15 由 `feature/codebuddy-provider` 改名）。该分支承载「codehub 扩展」任务：WorkBuddy provider（原 CodeBuddy，即本方案）+ Antigravity provider（`docs/archive/antigravity-provider-plan.md`）。在主工作目录检出开发（自 `develop` 切出，方案文档已随分支提交）。
- 按阶段分批提交，提交信息遵循项目现有风格（`feat(codebuddy): ...` / `fix(codebuddy): ...`；品牌更名之后的改动用 `feat(workbuddy): ...` / `fix(workbuddy): ...` / `docs(workbuddy): ...` 前缀）。
- 不 push。`develop` 是主线：develop 有新提交就合并进本分支。WorkBuddy 不再单独验收，与 Antigravity 一起作为「codehub 扩展」统一验收后合回 develop。

### 2.4 明确不做

- 不捆绑/热更新 CodeBuddy 运行时（用户自装，含引导安装 UI 可后置）。
- 不直接驱动 WorkBuddy 桌面应用（闭源，没有公开的可编排 API）。集成对象是官方 CLI，界面品牌名使用 WorkBuddy；与桌面版的会话互通是后续增强（见 A.10），不在本方案范围。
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
- `codebuddy/historyReader.js` — 本地会话文件读取（P0 已定型：transcript 在 `~/.codebuddy/projects/<cwd-dash>/<sessionId>.jsonl`，**Responses 风格条目** message/reasoning/function_call/function_call_result，与 CC 落盘格式不同，须独立实现转换，见附录 A.3-9）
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

**P2 实现形态标注（2026-11-23 批次 B 落地后回写）**：
- **tokenMetrics 接入**：落地为 AGENT_METRICS 直推链路——streamTransform 的 usage_update 归一为 `{inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens}`（scope: turn-live/turn-final）→ 渲染端 `applyCodebuddyMetrics` → 复用 agentCommon 的 `StatusBarMetrics` 展示。`electron/tokenMetrics/` 聚合模块（turnStore/diagnostics）为 claude 专属；codex 与 codebuddy 同构走直推，不接该模块。
- **登录额度展示**：CLI 未暴露额度查询接口（A.6：token 由 CLI/daemon 内部管理），设置页展示账号状态（official 徽章 / apiKeySource / 探活 model）为当前可达上限；额度展示列为 CLI 能力缺口，不阻塞 P2 关门。
- **授权页打开方式**：落地为应用内 BrowserWindow（`codebuddy:open-auth-window`，白名单域 `copilot.tencent.com` 与 `*.tencent.com`/`*.codebuddy.cn`，sandbox 收紧、无地址栏防钓鱼）+ 系统浏览器回退；二维码重渲染未做（需引入 qrcode 新依赖，按开发规则未引入，URL 卡片复制链接等价可用）。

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

> 2026-12-15 起 WorkBuddy 不再单独验收：以下标准与 Antigravity 一起作为「codehub 扩展」统一验收时核对，通过后合回 develop。

1. 设置页可探测/配置 CodeBuddy CLI 路径，健康检查含版本展示。
2. 新建 codebuddy 会话：流式输出、工具调用渲染、图片输入、abort、resume 全链路可用。
3. 侧栏会话管理（列表/删除/重命名/标题提取）对 codebuddy 会话生效。
4. mindcraft-orchestrator 可 send/wait/stop/rename codebuddy 会话，跨 provider 编排（claude↔codex↔codebuddy）可用。
5. 全量 `npm test`、`npm run test:contract`、`npm run build` 通过；政策文档更新含 CodeBuddy 决策行。

## 附录 A：P0 协议实测记录（2026-11-19，CLI v2.185.0，win32）

> 实测环境：`@tencent-ai/codebuddy-code` 2.185.0（npm 全局，`codebuddy`/`cbc` 双命令，win32 npm cmd shim）。鉴权走**免登录主路径**：项目级 `.codebuddy/models.json` 自定义模型（OpenAI Chat Completions 兼容中转，`apiKey: "${MC_CB_KEY}"` 环境变量引用），全程未登录腾讯账号。fixtures 归档于 `tests/fixtures/codebuddy/`（含 README 说明每个文件的录制条件与锁定行为）。

### A.1 鉴权结论（R1 解答）

- **免登录路径完全可用**：仅 models.json + 环境变量 key，`-p`/stream-json/长驻多轮/`--resume`/图片/工具调用全链路验证通过，无需任何腾讯账号登录。models.json 支持用户级 `~/.codebuddy/models.json` 与项目级 `<workspace>/.codebuddy/models.json`（后者优先），支持热重载（1s 防抖）。
- models.json 关键字段：`{ models:[{id,name,vendor,apiKey,url,api,maxInputTokens,maxOutputTokens,supportsToolCall,supportsImages,relatedModels}], availableModels:[...] }`；`url` 必须是完整 endpoint（一般以 `/chat/completions` 结尾）；`api:"openai-responses"` 走 Responses API（`url` 填 base URL）；`apiKey`/`url` 支持 `${VAR}` 环境变量引用（CLI 启动时解析）。
- **鉴权错误信号**（未登录/key 失效）：进程退出码仍为 **0**；text/json 模式输出固定文案 `Authentication required. Please use /login command to sign in to your account`；stream-json 模式 assistant 消息文本与 `result.errors[]` 均含该文案，`result.subtype="error_during_execution"`、`is_error=true`。UI 判断重新登录/检查 key 依据：`result.is_error && errors.join().includes("Authentication required")`。
- `init.apiKeySource` 字段存在（免登录自备 key 时仍显示 `www.codebuddy.ai`，不能用它区分鉴权方式，只能看 models.json 配置）。

### A.2 stdout stream-json 事件 schema（真实事件序列）

正常 turn：`system/init → system/status → system/usage_update(kind=delta,带 stage) → assistant* → system/usage_update(kind=snapshot,带 total/stages) → result`。

- **init**：CC 兼容字段齐全（session_id/tools/mcp_servers/model/permissionMode/slash_commands/output_style），扩展 `uuid`、`apiKeySource`、`__timestamp`。自定义模型显示为 `model:"custom-local:<id>"`。
- **system/status**：CBC 特有（`status:null` 占位），transform 层忽略即可。
- **usage_update**：CBC 特有，`_meta["codebuddy.ai/turnUsage"]` 含 `{version,scope:"turn",kind:"delta"|"snapshot",requestId,total:{usage,creditStatus},stages}`；delta 带 `stage`/`delta`，snapshot 带 `total`/`stages`。tokenMetrics 可从 snapshot 的 `total.usage` 取。
- **assistant**：`message.content[]` 类型观察到 `text`/`thinking`/`tool_use`；`message.usage` 为 CC 结构。thinking 为独立 content 块（kimi 实测；CC 是 thinking 块签名不同——`{type:"thinking",thinking:"..."}`）。
- **user**（tool_result 回流）：`message.content[].tool_result.content` 为 `[{type:"text",text}]` 数组，CC 同构。
- **file-history-snapshot**：CBC 特有，**stdout 流上也会输出**（工具改动文件时，`{messageId,isSnapshotUpdate,snapshot:{trackedFileBackups}}`），transform 层忽略或用于文件快照 UI（不做）。
- **result**：`subtype:"success"|"error_during_execution"`、`is_error`、`errors[]`（**数组**，CC 是 `error` 字符串）、`permission_denials[]`、`duration_ms/duration_api_ms/num_turns/total_cost_usd/usage/modelUsage`、`_meta["codebuddy.ai/turnUsage"]`。

### A.3 与 CC 的差异清单（定稿，transform 实现依据）

1. **退出码恒 0**：鉴权失败、权限拒绝、正常完成全部 exit 0。错误判定必须解析 result（不能靠进程退出码，codex transport 的 exitCode 判定逻辑不适用）。
2. `result.errors[]` 数组 vs CC `error` 字符串；`result.permission_denials[]` 新增。
3. CBC 特有事件：`system/status`、`system/usage_update`、`file-history-snapshot`（stdout 流上出现）。未知事件类型需容忍透传（R6 缓解措施确认必要）。
4. **权限模型**：`-p` 模式下**无挂起等待确认态**——不带 `-y` 时工具调用直接以 `tool_result(is_error=true)` 拒绝（文案含"非交互模式下无法弹出授权确认"），turn 仍以 `result/success` 结束、`permission_denials=[]`。**run_mode 映射定案：仅两档**——`auto`（`-y` 全自动）与 `read-only`（不带 `-y`，工具全拒）；UI 需降级提示（R2 定案）。`--permission-prompt-tool` 确认不存在于 help。
5. **abort 无优雅事件**：turn 进行中被外部终止（SIGINT/SIGTERM/taskkill）时 stdout 无任何收尾事件（无 result/abort 类消息）。MindCraft abort 实现 = `taskkill /pid <pid> /t /f` 杀进程树（Windows cmd shim 包装，codex `terminateOwnedChild` 同款）+ MindCraft 自构 abort 系统消息。
6. **stdin EOF 后长驻进程不退出**：`--input-format stream-json` 模式收到 result 后进程继续等待下一条输入。MindCraft transport 生命周期：turn 完成 = 收到 `result` 事件（UI 层面），进程复用或由 MindCraft 主动管理关闭（与 codex 的 stdin `-` 单发模式不同，codebuddy 可做真长驻复用，P2 决策）。
7. **stdin 多条消息一次性写入会上下文隔离**：第二条消息看不到第一条的对话（各自独立 turn 处理，即使串行输出）。**正确姿势：等上一轮 `result` 事件后再写下一条**（此时上下文正确延续，session_id 不变）。transport 必须串行排队发送。
8. `conversationRequestId`：客户端生成的请求关联 id（32 位小写 UUIDv7 十六进制）；CBC 每轮在 result 的 `_requestId` 自动生成新 id，客户端 rid 相同与否不影响行为（对照组实测一致）。图片消息与 rid 组合无特殊要求。
9. **transcript 落盘格式与 CC 完全不同**（修正 3.1 节预判）：落盘位置 `~/.codebuddy/projects/<cwd 连字符映射>/<sessionId>.jsonl`（同 CC 目录模式），但事件是 Responses 风格独立条目：`message`（role + `content:[{type:"input_text"|...}]`）、`reasoning`（parentId 关联，providerData 带 model/stepSeq）、`function_call`、`function_call_result`、`session-meta`、`file-history-snapshot`。**historyReader 不能复用 claude 侧 reader，必须独立实现 transcript→统一消息模型的转换**（3.1 节 historyReader.js 定型依据）。
10. 图片输入：CC 兼容 `{type:"image",source:{type:"base64",media_type,data}}`（stdin stream-json 实测识别成功）。
11. resume：`-r <sessionId>` 与 `-p` 组合正常，session_id 不变、上下文恢复。另有 `--session-id <uuid>` 可预指定会话 id、`--resume-create-missing`（job worker 复活路径）、`--fork-session`、`--no-session-persistence`。
12. help 确认的 CC 兼容面：`-p/--output-format/--input-format/--include-partial-messages/--allowedTools/--disallowedTools/--permission-mode(acceptEdits|bypassPermissions|default|plan|dontAsk|auto——比 CC 多 dontAsk/auto)/--append-system-prompt/--system-prompt/--mcp-config/--strict-mcp-config/--settings/--add-dir/--max-turns/--effort/--model/--fallback-model/--autocompact`。CBC 特有：`--tools`、`--channels`、`--replay-user-messages`、`--bg/--background`、`--acp`、`--serve`、`--sandbox`、rewind 隐藏 flag。
13. `--include-partial-messages`：SSE 增量输出（本次未录制，P2 渲染优化时按需补录）。

### A.4 差异项处理决策（进 P1 实现规格）

| 差异 | 决策 |
|---|---|
| 退出码恒 0 | transport 不依赖 exitCode 判错；以 result.is_error / result.errors 为准；stdout 提前关闭且无 result 视为传输异常 |
| run_mode 两档 | `auto → -y`；其余（ask/手动确认）→ 不带 `-y`（工具拒绝，UI 明示限制文案） |
| abort | taskkill /t /f + 自构 abort 消息（照抄 codex terminateOwnedChild） |
| 长驻复用 | P1 先做每 turn 一个 `-p` 进程（含 `-r` resume），进程复用模式（stdin 长驻）作为 P2 优化项评估 |
| historyReader | 独立实现（message/reasoning/function_call/function_call_result 四类转换） |
| usage_update | tokenMetrics 从 snapshot 事件的 `total.usage` 与 result.usage 双路取数 |
| 未知事件 | 容忍 + debug 日志透传 |

### A.6 登录流程侦察定案（In-App Login 实现路径，P0 步骤 3 完成）

**pty 实测机器形态**（node-pty@1.1.0 托管真 TTY，Windows ConPTY，fixtures：`tests/fixtures/codebuddy/login-tty-{raw.bin,clean.txt}`）：

1. TUI 启动首先弹**文件夹信任对话框**（"Do you trust the files in this folder?"，4 选项）——MindCraft 托管时需先回车确认（或用 `--setting-sources`/settings 预信任规避，P2 验证）。
2. `/login` → **登录方式菜单**四选一：Chinese Site / International Site / Enterprise Domain / iOA (Tencent only)。
3. 回车（默认第一项）→ 输出 `Generating login URL...` → 进入 **`Waiting for auth... (Press ESC to cancel)` 轮询等待**（CLI 内部轮询，界面持续重绘）。
4. 输出 `Browser didn't open? Use the url below to sign in:` + **授权 URL**（可正则提取的纯文本）：
   `https://copilot.tencent.com/login?platform=CLI&state=<uuid>&version=2.185.0`（OAuth state 防 CSRF）
5. URL 旁渲染**小型 ASCII 二维码**（约 160 个 █▀▄ block 字符）。
6. TUI 另起本地 **Web UI 服务**（`http://127.0.0.1:<port>`）——注意与登录无关，勿误当回调地址。
7. spawn+pipe（非 TTY）下 TUI **零输出**——In-App Login 必须用 pty（node-pty）托管，普通 spawn 捕获路线不可行。

**源码佐证**：OAuth2 风格 `deviceCode` flow + `authorizationUrl`（含 `tokenUrl`/`refreshUrl`/`pkce_required`/`scopes`，protobuf-ts 结构）；SSO 端点 `https://tencent.sso.codebuddy.cn/v2`。

**登录态落盘（真实扫码实证，修正源码推断）**：实际落盘 **`~/.codebuddy/local_storage/entry_<md5>.info`**（CLI 的类 localStorage KV 存储，key=md5 哈希，value=JSON 或 base64(gzip(JSON))），而非源码 `getAuthSavePath` 推断的 `auth/` 目录（实测不存在）。已定性的 4 个 entry：

| entry（md5 前缀） | 内容 | 与登录的关系 |
|---|---|---|
| `3bab4ce6…` | `"internal"`（平台标识） | 无 |
| `4348632e…` | productFeatures 开关 | 无 |
| `d43e9699…`（22KB） | `[{userId, data:{agents(16 官方模型清单), models, productFeatures…}, ts}]` | **登录成功标志**（账户能力目录，扫码后出现） |
| `ebd97dbb…`（149KB gzip） | 产品配置（endpoint/authentication 属性/链接） | 无 |

**token 本体位置（追查定案）**：不在 `~/.codebuddy` 任何明文文件（全目录清点）、不在 Windows 凭据管理器（24 条无 Tencent/CodeBuddy 条目）。源码认证读取链为：`CODEBUDDY_AUTH_TOKEN` 环境变量 → 内联 JSON → 文件的 `.env.CODEBUDDY_AUTH_TOKEN` 字段 → `ACC_PRODUCT_CONFIG_PATH` 产品配置；另有 `CODEBUDDY_CREDENTIALS_IN_MEMORY`、`CODEBUDDY_AUTH_TOKEN_FILE_DESCRIPTOR`（fd 传递）机制——**token 由 CLI/daemon 内部管理（内存持有 + 内部持久化）**。**结论：MindCraft 不读 token 本体**，登录态检测用权威信号 `init.apiKeySource`（见下）。**`CODEBUDDY_AUTH_TOKEN`** 环境变量仍可注入平台令牌（企业/自定义场景）。

**In-App Login 实现路径（定案，扫码已实证可行）**：node-pty 托管 TUI → `loginStreamParser.js`（已落地，见下）状态机提取授权 URL → MindCraft 用 URL 重新生成二维码图（`qrcode` 库）或应用内 BrowserWindow 打开 `copilot.tencent.com/login?...` → CLI 自行轮询并持久化 token → 登录成功检测（按优先级）：① TUI 输出登录成功文案（loginStreamParser 捕获）② `local_storage/` 出现含 userId 的大 entry（`d43e9699…` 形态）③ `codebuddy -p` 探活且 `init.apiKeySource==='copilot.tencent.com'`（**权威**，P2 environment.js 采用，与 codex 探测模式同构）。过朷新息：遇到 `result.is_error` 且 errors 含 "Authentication required" 时引导重新登录（刷新由 CLI 内部自动处理）。

**官方登录通道实测（2026-11-19，用户扫码协助完成）**：
- 登录全程在托管 TUI 内完成：`/login` → Chinese Site → 授权 URL 提取（`login-standalone.mjs` 独立进程实证，Esc+分开发送 `/login`+`\r`+重试 5 次+状态驱动菜单确认的时序稳定）→ 扫码 → CLI 自动完成握手与持久化。
- 官方免费模型直连验证：`--model hy4flash-free`（混元，16 官方模型之一）自报身份正确。
- **事件序列与免登录通道完全一致**（init → … → result），fixtures：`tests/fixtures/codebuddy/official-{basic,toolcall,resume,noy}-stream.jsonl`；`-y` 工具调用、`-r` resume、无 `-y` 权限拒绝行为均同 A.2/A.3。
- **`init.apiKeySource` 区分鉴权通道**：官方登录 = `copilot.tencent.com`；免登录自备 key = `www.codebuddy.ai`（models.json/环境变量路径）。P2 状态栏可用此字段显示当前鉴权通道。
- 16 官方模型清单（entry `d43e9699` agents.models）：`hy4std`、`hy4flash-free`、`hy4flash`、`deepseek-v4.1-flash`、`glm-5.3`、`glm-5.3-flash`、`glm-5.2`、`space-bunny`、`minimax-m3.1-flash`、`minimax-m2.7`、`kimi-k3.1-pro`、`kimi-k3-1`、`kimi-k2.8-preview`、`deepseek-v4-pro`、`step-5-preview`、`mimo-v2.6-pro`。

**已落地可复用模块**：`packages/agent/electron/codebuddy/loginStreamParser.js` —— 纯函数状态机（DETECTING → METHOD_MENU → GENERATING → WAITING_AUTH → URL_READY），滚动缓冲容忍 ANSI 重绘与任意分块；`nextInput()` 给出各状态应发送的按键。单测 `tests/codebuddy-login-stream-parser.test.mjs`（6 用例全绿，含真实 URL 形态与分块切割）。P2 的登录 UI 直接消费此模块。

### A.7 免登录注入方式补充（P1 实现直接采用）

除 models.json 外，实测确认**纯环境变量路径**同样全量可用：`CODEBUDDY_API_KEY`（-p 非交互模式始终使用）+ `CODEBUDDY_BASE_URL`（覆盖 API 端点），任意 `--model` 名直接透传给端点。与 codex transport 的 `env.CODEX_API_KEY` 注入完全同构——**P1 的 CodebuddyCliTransport 首选此方式注入**（无文件写入、每会话独立、与 codex 实现对称）；models.json 生成（`${VAR}` 引用）保留为 P2 渠道移植特性（用户自定义多模型场景）。

**P1 实测补充**：`-p` 无位置参数时 CLI 从 **stdin 读取 prompt**（`echo '…' | codebuddy -p --output-format stream-json` 实测可行）——transport 据此走 `stdin.end(prompt)`（与 codex 同款），避免长 prompt 撞 Windows 命令行长度限制。

**apiKeySource 语义修正（P1 实测）**：该字段反映 **CLI 当前生效的鉴权通道**而非本次所用模型的通道——官方登录态下调用 models.json 自定义模型时 `apiKeySource` 仍为 `copilot.tencent.com`。P2 状态栏显示"当前通道"时应理解为会话级而非模型级。

### A.8 渠道移植侦察（1.3 节"渠道体系整体可移植"策略的 P0 实测）

**MindCraft 渠道体系盘点**（SQLite providers 表，两个开发实例，脱敏；密钥零落盘）：

| 渠道 | 协议（apiFormat） | 端点 | 移植判定 |
|---|---|---|---|
| GLM Codingplan（主实例 active） | OpenAI Responses | `open.bigmodel.cn/api/v1` | **直接移植 ✅ 已实测**（`api:"openai-responses"`） |
| kimi-coding-plan / kimi-codingplan | OpenAI Chat / Responses | `api.kimi.com/coding/v1` | **直接移植 ✅ 已实测**（chat 格式） |
| MindCraft 官方中转（default/MindCraft） | OpenAI Responses | `api.mindcraft.com.cn/v1` | 直接移植（与 GLM 同类型，未单测） |
| MindCraft-Gray | OpenAI Responses | `grayapi.mindcraft.com.cn/v1` | 直接移植（同上） |
| deepseek（dev 实例） | OpenAI Chat | `api.mindcraft.com.cn/v1` | 直接移植（与 kimi 同类型） |
| claude 侧全部渠道 | Anthropic | mindcraft 中转 / `open.bigmodel.cn/api/anthropic` / `api.deepseek.com/anthropic` / `api.kimi.com/coding/` / 豆包 `ark.../api/coding` | **无需逐条转换**：智谱/kimi/MindCraft 中转三家在 codex 侧已有同 key 的 OpenAI 端点（双协议并存），移植时优先匹配同厂商 codex 渠道 |
| DouBaoSeed（claude 侧） | Anthropic | `ark.cn-beijing.volces.com/api/coding` | 候选：火山引擎 OpenAI 兼容端点（`/api/v3` 系列）——**未经确认，P2 实现时列候选让用户选择，不猜 URL** |

**移植验证记录**（模型名必须传端点认识的真名，不能用自定义 id）：
- ✅ kimi chat：`url=api.kimi.com/coding/v1/chat/completions`，自定义 id 需 `--model <id>` 选中但**发往端点的 model 名透传 id**——自定义 id 时端点必须接受任意名（kimi 中转接受）；GLM responses 端点**不接受**自定义名（返回 `finish_reason=error` 空流），**必须用渠道配置的真实模型名（如 GLM-5.3）作为 models.json 的 id**。
- ✅ GLM responses：`api:"openai-responses"` + `url=open.bigmodel.cn/api/v1` + 渠道 key（与 claude 侧 GLM-CodingPlan 同 key，智谱双协议同账号通用得到实证）。

**渠道移植转换模块规格（P2 设置页直接复用，P1 不实现）**：
- 输入：MindCraft provider 行（agent_type/name/config_json）+ 用户选择。
- 判定链：`config.apiFormat==='chat'` → chat 条目（url 补 `/chat/completions`）；`apiFormat==='responses'|'openai'` → `api:"openai-responses"` 条目（url 原样）；`(anthropic)` → 按 base_url 域名匹配同厂商 codex 渠道（bigmodel→api/v1、kimi→coding/v1、mindcraft→/v1），无匹配时列候选端点让用户确认。
- 输出：models.json 条目（`id` 用渠道真实模型名、`apiKey` 用 `${MC_CB_<HASH>}` 环境变量引用）+ 需注入的环境变量清单（MindCraft 托管子进程时随 spawn env 注入，不落明文文件）。
- 命名建议：`packages/agent/electron/codebuddy/channelPort.js`（纯函数：provider row → {modelsEntry, envBindings}，方便单测）。

### A.5 变更记录

- 2026-11-19 P0：初版。附录 A 落盘；3.1 节 historyReader 由"复用后定"修正为"独立实现"（依据 A.3 第 9 条）；R1/R2 定案（免登录路径可用、run_mode 两档）。官方账号登录路径（微信扫码）fixtures 待用户协助后补录（不阻塞 P1-P3，登录态存放位置与过期行为后置验证）。
- 2026-11-19 P0 补充：登录流程侦察完成（A.6）——TUI 捕获不可行、协议为 OAuth2 deviceCode+authorizationUrl、落盘 `~/.codebuddy/auth/*.info`；纯环境变量注入路径验证通过并定为 P1 首选（A.7）。
- 2026-11-19 P0 官方通道完成（用户扫码协助）：**A.6 登录态落盘位置修正**——实际为 `~/.codebuddy/local_storage/entry_<md5>.info`（源码推断的 `auth/` 目录不存在）；token 本体不在文件系统明文与凭据管理器（追查定案：CLI/daemon 内部管理，MindCraft 用 `init.apiKeySource` 作权威登录信号）；官方通道 4 fixtures 录制（事件序列与免登录一致）；`init.apiKeySource` 区分鉴权通道（`copilot.tencent.com` vs `www.codebuddy.ai`）；16 官方模型清单入 A.6。**P0 门禁全部达成**：两条鉴权通道 fixtures 齐全、差异清单定稿、In-App Login 真实扫码实证。
- 2026-11-19 P1 完成：provider 骨架落地（`CODEBUDDY_CHANNELS` 26 通道、environment/cliCapabilities/cliTransport/streamTransform/sessionScan/environmentIpc 六模块 + codebuddyAgent.js 最小闭环 + 存储层枚举注册）。实测补充两项进 A.7（stdin 传 prompt、apiKeySource 会话级语义）。npm test 全量 440 绿（含 codebuddy 44 用例）；门禁冒烟 `tests/e2e/smoke-codebuddy-p1.cjs` 真实 CLI 全链路 SMOKE OK（探测/配置/对话流式/工具 item/metrics/abort）。**注**：门禁中"设置页探测/流式渲染"的 UI 部分属 P2 前端范围，P1 以主进程级 IPC 冒烟等价覆盖。
- 2026-11-19 P0 补充 2（渠道策略升级）：渠道体系整体盘点 + 双协议移植验证（A.8）——kimi(chat) 与 GLM(responses) 两类 OpenAI 兼容渠道实测移植成功；Anthropic 渠道优先匹配同厂商 codex 侧端点而非自行转换；豆包等无 OpenAI 端点渠道列候选交用户确认；channelPort.js 转换模块规格定型（P2 用）。
- 2026-11-19 P0 补充 3（登录一等特性）：A.6 升级为定案——node-pty 实测登录机器形态（信任对话框 → 四选一菜单 → 轮询等待 → 可提取授权 URL + ASCII 二维码）；`loginStreamParser.js` 解析模块落地 + 6 用例单测全绿（P2 In-App Login 直接消费）；真实扫码后的官方通道 fixtures 与 token 刷新观察列入用户协助清单。
- 2026-11-19 P2 批次 A 完成（e055450，主进程地基）：`historyReader.js`（transcript → 与 streamTransform 同构归一事件，历史恢复与实时流共用渲染）、`channelPort.js`（A.8 三类转换落地，modelsMode 输出 `${MC_CB_PORT_<HASH>}` 引用）、`loginHost.js`（pty 托管状态机：信任对话框确认 → `/login`+`\r` 分步重试 → URL 提取 → 成功双信号 TUI 文案/local_storage userId entry + `probeCodebuddyLoginChannel` 权威探活；全依赖注入可 mock）、cliTransport 图片输入（stdin `--input-format stream-json` + CC 兼容 base64 blocks）、codebuddyAgent 会话生命周期（GET_SESSION/GET_SESSION_TITLE/DELETE_SESSION/RENAME_SESSION）+ LOGIN/PORT 通道 + AGENT_QUERY images。测试 +34 用例，全量 1158 绿，泄漏扫描 CLEAN。
- 2026-11-19 渲染端接线完成（bb4965e）：`agentRegistry.js` codeBuddy 定义注册（provider 白名单 +codebuddy、图标 `icon-mindcraft-kaifazhepingtai`、webSearch/approvals=false）、`agentProtocol.mjs` VALID_AGENTS +codeBuddy、preload 28 个 `codebuddy*` 桥接方法（含 LOGIN_STATE 推送监听，mock parity 验证）、`tabProviderAdapter.mjs` `createCodebuddyTabAdapter`（run_mode 两档，默认 readonly）。2026-11-23 合并 develop（beta.46，7eb43a5）后全量 719+440 绿。
- 2026-11-23 2.3 节修正（35aba27）+ 合并 develop beta.48（c2bd097，test 脚本并集、version 1.4.8-beta.48）+ 三 agent 契约测试（13a0cb3，注册表 codeBuddy 定义字段锁定）。
- 2026-11-23 P2 批次 B 完成（5 提交，全量 766+440 绿 / contract 925 绿 / build 退出码 0）：
  1. `7e10646` refactor(agentCommon)：codeX sessionLifecycle 263 行状态机行为保持抽取到 `agentCommon/utils/sessionRuntimeState.mjs`（createSessionLifecycle({runtimeField}) 工厂），codeX 退化为委托薄壳，codex 全部既有测试护航；
  2. `820292a` feat(codebuddy) 主进程：panel state 纯 JSON 原子写存储（userData/codebuddy/panel-state.json）、SCAN_SESSIONS 会话 summaries（chatKey=cliSessionId/cwd/title/updatedAt）、SELECT_DIRECTORY 工作区目录选择、panel state 通道命名修正为 `codebuddy:<verb>-<noun>` 约定；
  3. `22c6390` feat(codebuddy) 渲染端模块：codebuddyRuntimeState 薄壳、codebuddyEventsToMessages 历史事件映射（call_id pending 合并）、loginStatusModel 登录状态模型（payload 归一/徽章/重授权判定）、tab/history/stream 三 composables、createCodebuddyHistoryAdapter；
  4. `82a50ef` feat(codebuddy) 面板与设置页：codeBuddy/index.vue（多 tab、扫描恢复懒加载、resume/abort/删除/重命名、图片输入、发送排队、metrics 推送、git 抽屉、编排跳转、run_mode 内联切换）+ APISetting.vue 五块（环境检测安装/In-App Login 卡片/环境变量渠道表单/模型选择/渠道一键移植预览确认）+ 注册表/HistorySidebar（showProjectSettings prop）/OrchestratorPanel（显示名+删除链路+徽章配色）接线 + i18n 52 词条；
  5. `710f4c0` test(codebuddy)：4 测试文件 32 用例 + package.json 登记。
- 2026-11-23 P2 补齐（auth window）：`codebuddy:open-auth-window` 应用内授权窗口（白名单域 + sandbox 收紧单例，A.6 定案「应用内 BrowserWindow 打开」落地），openAuthUrl 失败回退系统浏览器；isCodebuddyAuthUrl/单例复用 7 用例单测。P2 全清单逐项核对完成（冒烟清单见附录 A.9）。
- 2026-11-23 P3 完成（编排器接入）：orchestrator 三 provider 泛化——`PROVIDERS` 注册表 +`codebuddy`、providerDeps 按 provider 注册（claude 向后兼容入口 `initOrchestrator` 不变）、`matchSessionWithFallback` 升级为跨 provider 唯一匹配（指定池未命中 → 遍历其余 provider 池：恰一个精确命中自动跟随 + crossProvider 标注；多个命中报错列候选要求显式传 provider；近似候选列 altHint）、zod schema/工具描述三 provider 化。**chatKey 不歧义方案**（为什么不用"裸 cliSessionId"）：codebuddy 扫描池 chatKey 是裸 cliSessionId（UUID），按既有推断规则会被判成 claude 发错执行器——定案为「dep 层规范化前缀 + 编排新建中缀 + 登记表显式优先」三件套：①`listCodebuddySessionsForOrchestration` 把扫描池 chatKey 规范成 `codebuddy-session-<cliSessionId>`（与渲染端 `buildChatFromSessionSummary` 派生的 `chat.sessionId` 同族，面板删除/跳转共用）；②编排新建会话用 `session-orch-cbb-*` 中缀（对齐 codex `-cdx-`）；③`commanderProviderOf` 登记表显式 provider 优先、`inferProviderFromChatKey` 表驱动前缀兜底（claude/codex 判定行为逐字保持，beta.45 wiring contract 锁定形态不动）。send/status/wait/stop/rename/delete/list_sessions 全走统一 provider dep（codebuddy dep 注册 7 方法：listProjectSessions/runProgrammaticQuery/getRuntimeState/claimSession/abortSession/deleteSessionArtifacts/log）；create 派发 cwd 为空时 dep 层明确报错不静默落目录；run_mode 仅 claude 透传；when_busy interrupt 报错文案按实际 provider 给准确原因；image_paths 经 dep 入口转 base64 blocks（成本同 UI 图片输入）；完成推送复用 beta.33 机制 `[codebuddy]` 标注。共享逻辑单实现：DELETE_SESSION 抽 `deleteCodebuddySessionRecords` 共享函数（IPC 与 dep 同链路）、AGENT_QUERY 抽 `handleCodebuddyAgentQuery` 具名函数（IPC 与编排入口零分叉）、渲染端运行态对账抽 `reconcileCodebuddyActiveRuns`。修复 P2 遗留 bug：`listActiveCodebuddyRuns` 字段名 `{sessionId}` → `{chatKey, runId, cliSessionId, startedAt}`（共享 restoreActiveRuns 按 run.chatKey 匹配，原字段名导致恢复对账全 miss 运行态永不点亮）。测试：新增 `tests/orchestrator-codebuddy.test.cjs` 36 用例（orchestrator 层 mock dep 注入，不依赖真实 CLI；登记 npm test 第一段）+ wiring contract 新增 codebuddy 接线断言块（dep 注册/AGENT_DONE observer/物化通道/chatKey 规范化/cwd 门，既有断言零改动）。门禁：npm test 两段 814+440=1254 绿（orchestrator-codebuddy 36 用例在第一段）/ test:contract 925 绿 / vite build 退出码 0。编排器冒烟项追加 A.9（#14-16，只能合并后真实应用验证）。
- 2026-11-23 P3 期间修复（41f489b，P3 核对时发现）：**生产入口漏挂 codebuddy 主进程 IPC**——`registerAgentIPCs` 此前只装载 claude/codex，`setupCodebuddyCliHandlers` 仅被 P1 冒烟脚本直调，真实应用中全部 `codebuddy:*` 通道（AGENT_QUERY/SCAN_SESSIONS/LOGIN/panel state/PORT 等）未注册。即 **P1-P2 的 codebuddy 功能在真实应用里不可用**（单测全绿是因为测试直调模块，接线缺口被掩盖；P1 门禁冒烟脚本绕过了生产入口）。修复：electron/index.js 的 registerAgentIPCs 调用 setupCodebuddyCliHandlers({ getParentWindow })，main.js 传 getParentWindow，app-quit 与更新前 reset 对称补 resetCodebuddyRuntime。**验收须知**：A.9 冒烟清单 #1-13 的"P1-P2 功能不可用"结论均源于此缺口，合并后按清单重验即可。
- 2026-11-23 同级补全完成（P3 核对通过后，对齐 claude/codex 的 5 个同级能力缺口，纯加法改动、claude/codex 分支与既有测试断言零改动）：
  1. `9c0c0b2` perf(codebuddy) 会话摘要扫描性能：`readTranscriptHead` 只读头部 64KB（此前 fs.readFileSync 整文件读入内存才按 maxLines 截断）、filePath+mtimeMs+size 摘要缓存（LRU 500 淘汰最旧）、cwd→映射目录软预筛（映射目录存在只扫它、不存在回退全扫 + 行内 cwd 精筛；映射规则：冒号删除+分隔符折叠 `-`+盘符小写，dirName→cwd 有损故只作粗筛）；SCAN_SESSIONS / GET_SESSION_TITLE / 编排 dep `listCodebuddySessionsForOrchestration` 三入口共用同一优化（首条 user 消息超出头部时标题降级为空）；+9 用例（尾部追加大块内容只读头部、spy 证明第二次扫描不读盘等）；
  2. `66f35cf` feat(codebuddy) 会话控制台统一索引：codehubSessionIndex `AGENT_TYPE_MAP` +codebuddy（映射渲染端注册 key `'codeBuddy'`）、`readCodebuddyPanelState` 走 `getCodebuddyPanelStatePath` 权威路径（panelState.js 单一来源）、`loadCodehubSessionIndex` Phase 4 提取——重启后统一 Tab 栏无需挂载 codebuddy 面板即出现其项目；+4 用例；
  3. `8ae473f` fix(codebuddy) 共享设置通知放行：SharedSettings `notifyProviderActivated` 门禁 +codebuddy 分支（claude/codex 行为不变），codeBuddy/index.vue 既有的 `mindcraft-provider-activated` 监听自此能收到 agentType==='codebuddy' 事件；+2 用例，shared-settings 测试文件顺带登记 npm test 第一段（此前游离）；
  4. `cb22894` feat(codebuddy) 配置导出导入补 codebuddy 渠道：`providerSql.buildCodebuddyProviderInsert`（settings_config 平铺 `{key,url,model,permissionMode}`、website/note 放 meta；密钥与 claude/codex 同规则——includeSecrets=false 清空，无新的明文密钥落盘路径）、systemExportIpc/systemImportIpc 三家汇总与 `codebuddyDecisions` 分派（details.codebuddy 上报）、ccSwitch `mapCcSwitchRow` supportedTypes +codebuddy 解析还原（config 四字段 + metadata.website/note）、ImportConfig.vue 第三组渲染 + ExportConfirmDialog 可选 codebuddyCount prop、zh-CN/en 词条；13 用例（SQL 往返 / DB 往返 commitImport→getProviders / 脱敏导入 / 单引号转义 / IPC+UI 布线契约）；
  5. `9233812` feat(codebuddy) 首页用量统计接入：homeMetrics `parseCodebuddyLines`（assistant 行 `message.usage` 四字段归一，与 streamTransform `extractTurnUsage` 同源；timestamp 数字毫秒优先兼容 ISO；逐行累加同 Claude 语义）、getTodayStats/getTokenTrend 加 codebuddy 扫描块（`~/.codebuddy/projects`，结构同构 claude；combined/total 改三家之和）、成本不估算（第三方渠道单价各异，costUsd 恒 0）；当前 src/views/Home.vue 无用量卡片消费这两个 IPC，按约定只做数据层不新造卡片；+4 用例，home-metrics.test.cjs 顺带登记 npm test 第一段（此前游离）。

  门禁：npm test 两段 846+440=1286 绿 / test:contract 940 绿 / vite build 退出码 0。冒烟项追加 A.9（#17-19）。
- 2026-11-23 上线前审查 · 补充项（编排跨 provider 回退收紧）：`matchSessionWithFallback` 的"本池未命中"回退循环自 P3 起遍历 `PROVIDERS` 全部其余池（含 codebuddy），claude/codex 指挥会话因此与 develop 产生三种结果差异——①本池与老 provider 池均未命中、codebuddy 池唯一命中：develop 自动新建，被路由到 codebuddy；②老 provider 唯一命中、codebuddy 也唯一命中：develop 能跨过去，报"多个 provider 均命中"；③codebuddy 池只有近似候选：develop 自动新建，报错且不新建。修复：新增 `LEGACY_FALLBACK_PROVIDERS = ['claude','codex']`，回退循环改为 `fallbackPool = provider === 'codebuddy' ? PROVIDERS : LEGACY_FALLBACK_PROVIDERS`——claude/codex 指挥会话只在两个老 provider 间回退（与 develop 逐项一致），codebuddy 池只在显式 `provider:"codebuddy"` 时参与（此时回退到 claude/codex 的现状保持）；"命中的登记表条目属于另一 provider 则跟随"分支、工具描述文案、返回结构均未动。测试：`tests/orchestrator-codebuddy.test.cjs` 35→42 用例（原"claude 池未命中 → codebuddy 池唯一命中自动跟随"改为断言不回退、保持自动新建；补 codex 指挥会话同款、老 provider 与 codebuddy 各唯一命中时照常跨到老 provider、codebuddy 近似候选不阻止自动新建、codebuddy 指挥会话回退 claude/codex 各一条、`session-orch-cdx-*` 指挥会话按 codex 推送汇报）；变异验证：回退循环改回 `PROVIDERS` 后新增的 4 条 claude/codex 用例全部失败。orchestrator 四套件 42+45+26+28 全绿（claude/codex 既有用例零改动）。A.9 #15 预期同步修正。
- 2026-11-23 上线前审查 · 第一批（`0ffaa80`，修复影响 claude / codex 的三处共享代码回归）：
  - S1 codeX `HistorySidebar` 的历史会话快捷键门禁写死 `AGENT_KEY='codex'`，codeBuddy 面板复用该组件却没传 agent key——codeBuddy 面板先挂载时，codex 激活态下两个侧栏实例都认为自己启用，`history.nextSession / prevSession / openSession` 被隐藏的 codeBuddy 侧栏抢走。新增 prop `agentKey`（默认 `'codex'`），codeBuddy 传 `agent-key="codeBuddy"`，codeX 不传、行为不变。
  - S2 codeBuddy/index.vue 全局样式引用了不存在的变量 `--cc-hljs-built_in`（应为 `--cc-hljs-built-in`）。该规则非 scoped 且带 `!important`，CodeBuddy 标签打开过一次后会压掉 claude / codex 代码块的内置函数高亮。
  - S3 `settings.importSuccessSummary` / `settings.exportDone` 两个既有 key 被改值，claude / codex 的导入导出提示固定多出「CodeBuddy 0 项」。恢复 develop 原文，新增 `importSuccessSummaryWithCodebuddy` / `exportDoneWithCodebuddy`，ImportConfig 仅在 codebuddy 数量 > 0 时使用新 key。
  - 测试：shared-settings-provider-notification +2（S1 用真实 shortcut store 做行为回归，覆盖两种挂载顺序；S2 校验全局高亮规则引用的变量在四个主题中都有定义）、codebuddy-config-export-import +1。
- 2026-11-23 上线前审查 · C 批（会话生命周期，6 提交）：
  1. `0674445` C1 续聊 resume 原 CLI 会话：AGENT_QUERY payload 带 cliSessionId（绑定只在主进程内存，重启后旧会话的第一条消息此前会新开会话、丢掉全部上下文）。新会话首轮 system/init 的 session_id 立即写回 tab 并节流落盘（不等 AGENT_DONE）；AGENT_DONE 按最终 cliSessionId 重新定位 transcript 并带 filePath，空值不清掉已有绑定；续聊目标在 CLI 侧不存在时，只在「system/init 回了另一个 session_id」这一可靠形态回落到新会话并推送提示，CLI 报错 / 崩溃 / 无 result 事件按失败给出明确错误。新增 `tests/codebuddy-agent-resume.test.cjs`（真实 codebuddyAgent + stub CLI，不启动 CLI、不发模型请求）与 `tests/codebuddy-agent-stream.test.mjs`。
  2. `da55ac7` C2 spawn 失败不再永久挂起：child 'error' 时一并结束 exit promise（spawn 失败时 Node 只发 'error' 不发 'exit'，修复前会话锁永不释放）；spawn 错误包一层写明可执行文件路径与工作目录的说明（不带 env，密钥不进错误文本）；child.stdin 加 'error' 监听，EPIPE / EOF 不再成为主进程未捕获异常。
  3. `d26f867` C3 侧栏改名不再因登记表无记录而必败：RENAME_SESSION 查不到登记表记录返回 `success:true + registryUpdated:false`，名字落在面板状态；`inheritCodebuddyUserTitles` 按 cliSessionId 把用户改名带到扫描重建的 chat 对象上。
  4. `a550a4f` C4 实时工具卡完成事件不带 arguments 时不再清空预览（只推进状态；与历史映射 codebuddyHistoryEvents 同款规则）。
  5. `7d0f552` C5 能力探测窗口内点「停止」不再丢失中止：AGENT_QUERY 在 await 能力探测之前先登记 run；探测期间已中止则不启动 CLI，直接补发 AGENT_DONE(aborted)；探测失败撤掉登记、不留幽灵运行态。
  6. `575229f` C6 导入 / 导出与运行时渠道配置打通：导出时 SQLite 无 codebuddy 行则从运行时 conf 合成一条（includeSecrets=false 时 key 照既有规则清空）；导入提交成功后把本次导入的激活渠道写进运行时 conf，脱敏文件（key 为空）不清掉正在使用的 key，只落 SQLite 并给出提示；`writeCodebuddyRequestRuntime` 抽出共用。claude / codex 路径不变。
- 2026-11-24 上线前审查 · D 批（主进程 / 设置页 / 面板，12 提交）：
  1. `c4d2e8d` D1 应用内授权窗口加固：独立内存 partition（`codebuddy-auth`，不与主窗口共享 cookie / 存储 / 权限授予），该 session 的权限请求与权限检查一律拒绝；setWindowOpenHandler 一律 deny（https 链接改道系统浏览器，其余丢弃）；导航 / 重定向只放行 https；page-title-updated 不生效；登录成功 / 取消 / 失败 / 超时统一关窗。
  2. `e892c32` D2 / D3：登录失败原因留在界面——LOGIN_START 如实返回 `{ ok:false, reason:'login_failed', failureReason, error }`（此前同步失败被顶成 `{ ok:true, state:'exited' }`），start() 抛错时释放 loginHostInstance，渲染端失败时原地保留原因直到用户下次操作（+5 个 codebuddy 专属 i18n key）；登录 ② 信号加指纹基线（`readLoginStorageFingerprint`：文件名 / 大小 / mtime / 摘要，不含内容本身），只在「从无到有」或「内容变化」时成立。
  3. `d7ad671` D4 / D5：SCAN_SESSIONS 透传 cwd，先按映射目录预筛再截断（此前渲染端不带 cwd，全局 top-100 会被别的项目里较新的会话占满）；`isCodebuddyTranscriptPath`（绝对路径 + .jsonl + realpath 后位于 `~/.codebuddy/projects/` 之内，Windows 不区分大小写），删除链路对「存在且不合规」的 transcript 路径整条拒绝（`invalid_transcript_path`，不留半删状态）。
  4. `b68b952` D7 能力探测按选项簇匹配（长短名顺序、分隔符、占位符、缩进换行风格不影响判定），结果增加 `missing`，不兼容提示带版本号与缺失参数；不兼容结果只缓存 30s（CLI 升级后不必重启应用）。
  5. `b968485` D6 发送前检查失败回 `accepted:false`（reason ∈ cli_not_found | cli_incompatible | cli_probe_failed）并如实显示原因（`agent.codebuddySendRejected`，进入 IPC 前对当前 API Key 打码）；编排目标会话补一条可见原因并补发 AGENT_DONE(failed)；编排器仅 codebuddy 分支的启动窗口放宽到 8s，claude / codex 仍是 3s、运行中互斥文案逐字不变。
  6. `7301304` D10 输入 dock 锚点改用注册表 agent key（`codeBuddy`），终端 dock 可附着到输入区；仅改 codebuddy 面板自身。
  7. `c57c536` D12 实时视图里非 0 退出的 shell 命令标红（`exit_code === 1` 视为 failed，与历史映射同一判定）；applyToolResult 改按本卡的作用域 id（runId:call_id）回填（此前永远查不到、整个回填空转）。
  8. `38b52eb` D9 preload `onCodebuddyLoginState` 返回解绑函数，设置页卸载时监听不再泄漏（此前每开关一次共享设置页多泄漏一个，之后每次登录成功多弹一条 toast）。
  9. `c004f3e` D8 渠道移植「预览 A、写入 B」：预览时记下所针对的渠道，写入只落在它身上；下拉改选 / 渠道列表重载清掉旧预览卡片与「写入」按钮；在途预览迟到的结果作废。判定抽成纯函数 `channelPortModel.mjs`。
  10. `760d459` P2-1 / E7 设置里改默认模型 / 移植渠道后，已有会话跟着用新模型：新默认模型写回所有项目的所有空闲会话，运行中的会话不动；发送前与当前默认模型对齐。此前旧模型 ID 在新渠道上不存在，会话直接不可用。
  11. `ed90769` D11 品牌文案不再指向 Codex / Claude：设置页安装 / 更新 / 检查新版本 / 路径占位符、状态栏压缩提示、空态改用 CodeBuddy 专属 key（zh / en 各 9 个，全部新增）；错误气泡的兜底文案走 i18n；复用的 codeX `MessageList` 增加 3 个可选 prop（默认值 = codeX 原样）。新增 `tests/codebuddy-i18n.test.mjs`。
  12. `9079775` D13 历史视图：call_id 配对只在当前轮次内找（不再把新一轮的工具并进前一轮的同名卡）；轮次收尾时没等到完成事件的工具卡按「已结束」显示（被中止 / 崩溃的轮次不再永远转圈）。
- 2026-11-24 上线前审查 · E 批与 P3 收尾（6 提交）：
  1. `d9b553b` P3-7 登录进行中重开设置页不丢授权卡片（LOGIN_GET_STATUS 新增 `loginProgress`，already_running 同样带回进度）；P3-1 embedded（共享设置）下面板不再常驻第二个设置页实例（此前一次登录成功触发两遍 handleProviderActivated）；P3-8 删除失败如实提示并保留侧栏条目（`agent.codebuddyDeleteFailed`，此前条目直接移除、下次扫描又「复活」）；P3-11 编排 ensure-session 用 `findProjectByCwd`（斜杠方向 / 尾斜杠 / 大小写归一）找项目。新增 `tests/codebuddy-panel-wiring.test.mjs`。
  2. `84cc7a6` E6 / E5：AGENT_ABORT 对已收尾的会话回 `{ ok:false, reason:'not_running' }` 且不发任何消息，停止进行中重复点回 `already_aborting`（此前对已结束的会话点停止会下发 system/abort，之后再没有 AGENT_DONE，标签页永久锁在收尾中）；`abortActiveCodebuddyRun` 在 streamClosed 时直接返回。run 收尾后置空 thread（放手 CLI 客户端的环境变量副本 / 鉴权 / stderr 缓冲），条目保留到会话删除。
  3. `dfa52f4` E1 长会话历史截断保留最新的一段：historyReader 超过 maxLines（20000 行）时保留最新的行（此前保留最早的行，聊得久的会话重新打开只能看到会话开头），窗口起点对齐到第一条 user 消息、整轮起显示；meta 增加 `totalLines / skippedLines / truncated`；同步与流式两个读取口共用 `ingestTranscriptWindow`。抽查 34.5 MB / 10.8 万行的合成 transcript：同步 85 ms、流式 163 ms，两者事件与 meta 一致。
  4. `0fa4cfe` E2 / E3 / E4：会话列表落盘失败不再被吞掉（`writePanelState` 返回 `{ ok, error }`，连续失败只报第一次，`agent.codebuddyPersistFailed`）；「检查更新」带时限（新模块 `latestVersion.js`：单请求 5s、整体 8s，非 200 / 响应体超 256KB / JSON 解析失败都算失败，镜像站失败自动换官方源）；编排附件单图上限 20MB（超限的先看大小、不读入内存，并在目标会话留一条 system/notice）。新增 `tests/codebuddy-latest-version.test.mjs`。
  5. `75fb601` P3-9 历史懒加载：加载失败不再当成空会话（保持未加载、提示原因 `agent.codebuddyHistoryLoadFailed`，切回这个会话 / 本轮结束时重试）；加载期间扣住目标会话的消息流（AGENT_DONE 也扣）并按原顺序回放，空闲后只把更早的磁盘历史按用户轮次对位接到内存消息前面（内存消息一条不动）；界面只保留最近 60 条，长会话 / 被截断的 transcript 在顶部给「更早的对话没有显示」提示（`agent.codebuddyHistoryTailOnly`），接上旧历史时视口停在原来在看的那条消息上；懒加载期间用户已切走则不抢回容器 / 滚动 / 焦点。规则抽成纯模块 `codebuddyHistoryHydration.mjs`，新增 `tests/codebuddy-history-hydration.test.mjs`。
  6. `750d32b` P3-11 收尾：输入法组字时到期的排队消息改为 compositionend 之后再发（此前先把排队内容取走再发送、被挡回后这条消息就没了；这期间被停止或会话被删除的不再发）；运行中带图片 / 文件的消息不排队、内容原样留在输入框（`agent.codebuddyQueuedWithAttachments`）；主进程回 `not_running` 时停止直接回到空闲（不再等永远不会来的 AGENT_DONE）；面板卸载时清掉流 composable 里未到点的节流落盘。新增 `tests/codebuddy-composer-runtime.test.mjs`（把面板里的排队发送 / 停止函数抠出来真跑）。

  门禁：各提交落地前都跑过受影响的测试文件，多数另做了变异核对（把修复撤掉后，对应用例按预期失败）；`750d32b` 时 codebuddy 相关 27 个测试文件共 410 用例全绿，vite build 退出码 0。全量门禁与独立验收的复测结果见后续记录。

- 2026-11-24 独立验收复验与收尾修复（`6152288` → `47937ff`）：
  1. `6152288` B.1：补上 `isMeaningfulCodexLocalDraft` 的真实 import，消除面板启动即 ReferenceError；新增渲染端 no-undef 门禁。
  2. `188cddb` TR8：CLI 崩溃 / 网关错误文本进入 IPC 前打码，stderr 只保留末尾一段，避免密钥经由错误流泄漏。
  3. `b0127fa` TR4 / TR3 / M6：轮次收尾不再无限等待 stdout EOF / 进程退出；空闲超时按 failed 收尾并释放会话。
  4. `352f7c4` R6 / R5：AGENT_DONE 换绑到另一 CLI id 且未携带新 filePath 时作废旧 transcript 路径；编排 ensure-session 的 cwd 归一增加首尾空白处理。
  5. `39d8519` O2：编排会话池与渲染端统一 cwd 的大小写、斜杠、尾分隔符及空白归一，避免同项目会话被误滤。
  6. `0bbedd0` + `c590cbb` B3-1/2/3：历史裁减提示按实际保留条数计算，包含 MAX_MESSAGES 二次裁减；提示有专用标记且占一个消息名额，后续 trim 保留且不重复。
  7. `b30602b` B3-4：历史对位由轮数改为归一化用户文本的最长连续后缀；磁盘落后、内容不同、附件-only 或可能重复时保守等待，非排队拒收气泡不参与对位。
  8. `559951f` + `47937ff` B3-5/6 与观察项：exists:false / 空事件保持可重试；已删除会话不弹加载失败；连续失败只提示首次，成功后复位；真实 saveHistory 载荷保留 `_messagesLoaded`，重启后继续补接旧历史。

  独立验收已覆盖主进程 stub 场景与真实面板接线 harness，包括重复指令、拒收气泡、磁盘落后、长历史提示、保存→重启→切回全链路；上述场景最终均 PASS。独立报告见 `.claude/notes/codebuddy-review/qa-tmp/final-00c6469-report.md`：有效场景 300/300，聚焦测试 522/522，no-undef 与 secret/API key 扫描均通过；未使用全局变量测试绕行。

  最终全量门禁由主会话在独立验收结束后串行执行：`npm test` 两段共 1526 通过、1 跳过、0 失败；`npm run test:contract` 948/948 通过（含 no-undef）；`npm run build` 的 Vue、Electron main 与 preload 构建全部成功。构建检查不等于安装包打包，也不替代真实应用冒烟。

  **已知局限（记录在案）**：① 用户在应用之外（自己的终端里用 CodeBuddy CLI）产生的对话，应用运行期间不会重新读取，重启后才出现；② 界面是最近 60 条消息的滚动窗口，不是完整历史，窗口起点可能落在轮次中间，顶部会给出提示；③ 最新内存轮次只有附件、没有可比较文本时，历史对位保守保持未加载，等后续可比较轮次再试，不猜测接点；④ 登录额度 / 配额展示（CLI 未暴露查询接口）、登录二维码在应用内另行渲染、Skills / MCP 同步属于 P4（未开始，等明确指示）；⑤ LOGIN_STATE 没有做多窗口广播（单窗口不受影响）；⑥ 编排派发到运行中会话仍按 claude/codex 既有 busy 回执处理，不伪造 AGENT_DONE，运行中指令的额外可见性提示本轮未单独增强；codex 面板旧问题按约定不因 CodeBuddy 改动。

- 2026-12-15 合并 develop + 分支改名 + 品牌更名（合并提交 `c8d1b4e`）：
  - **合并 develop**（1.4.9-beta.2，`533e9cd`）：内容冲突只有 package.json——test 脚本取并集（按 `&&` 分段，develop 在前、本分支新增的追加，test 153 项 / test:undef 12 项，两边都无缺失）；版本号参照 media 分支的做法用独立后缀 `1.4.9-wb.1`（package.json 与 src/utils/config.json 同步）。三处语义冲突（git 自动合并通过，但两边改动相互影响）：
    1. `homeMetrics`：develop 把首页统计改成「尾部倒扫 + 新增字节」并删除了整份读取的 `readJsonlLinesCached`，CodeBuddy 的扫描块仍在调用它——`~/.codebuddy/projects` 有当天转录的机器上 `getTodayStats` / `getTokenTrend` 整体抛 ReferenceError，被 IPC 兜底成全 0，Claude / Codex 的首页数字一起消失（原有测试只覆盖纯函数，`npm test` 全绿但抓不到）。把 Claude 的尾部扫描抽成 provider 工厂 `createTailScannedDateMaps`（Claude 循环体逐字保留），CodeBuddy 接入同一机制；行识别与用量取数放 `codebuddy/transcriptRows.js`（与 `claude/transcriptRows.js` 对称，取数口径与改动前逐项一致）。
    2. `tests/home-metrics-tail-scan.test.cjs`：develop 的差分测试用 deepEqual 对比「改动前的整份解析」，基准没有 CodeBuddy，合并后 contract 门禁 1 项失败。基准与夹具补齐 CodeBuddy，新增 CodeBuddy 的窗口 / 增量 / 半行 / 截断 / 同大小替换 / 旧文件差分；`tests/home-metrics.test.cjs` 补一条扫描路径回归（隔离 HOME，走真实入口）。7 个变异（含合并缺陷原型）全部被抓住。
    3. CodeHub 活动项目登记：develop 新增的 `noteActiveOrchestratorProject` 是「非 claudeCode 即 codex」的二分法，合并后多了 codeBuddy 标签——激活它会把工作目录登记成 Codex 的路由目标，多窗口下同目录的 codex 面板收不到编排派发。改为只认 claudeCode / codex，`orchestration-wiring-contract` 增加行为契约（抠出函数真跑）。
  - **分支改名**：`feature/codebuddy-provider` → `feature/codehub-expansion`，承载「codehub 扩展」任务（WorkBuddy provider + Antigravity provider）。
  - **验收策略**：WorkBuddy 不再单独验收，与 Antigravity 一起作为「codehub 扩展」统一验收后合回 develop。A.9 冒烟清单保留（界面文案按更名后的写法更新，并追加 #57–#59），统一验收时一并执行。
  - **品牌更名**（用户可见名称 CodeBuddy → WorkBuddy，规则与依据见文首「品牌更名记录」）：
    - 注册表 `agentRegistry.js`：name、description。
    - `src/locales/zh-CN.json` 26 处 value、`en.json` 27 处（key 名不变），另各新增 2 个词条（`agent.codeBuddyDesc`、`agent.cbCliNameNote`）。
    - 主进程：`localeHelper.js`（zh / en 各 3 条）、授权窗口标题、导出合成行的显示名与导入提示、环境更新提示、编排器 provider 参数描述、流兜底错误、会话索引告警、渠道移植写进 models.json 的默认名。
    - 渲染端：编排面板显示名、面板空态 / 占位标题、设置页环境栏（该栏检测的是命令行工具，所以写「CodeBuddy CLI」，并在下方加一句说明）。
    - 保留 "CodeBuddy CLI" 的：安装 / 更新 / 探测类提示、CLI 启动失败 / 不兼容 / 登录进程类提示、`cliTransport` 等错误文本。
    - 合计 15 个文件 78 处「CodeBuddy」被改写（65 处 → WorkBuddy，13 处 → CodeBuddy CLI）。
  - **图标**：换成 WorkBuddy 官方 logo 的矢量版；资源与样式都放在 agent 包内，宿主层零改动。候选来自桌面版 `resources/app.asar`：`logo-workbuddy-*.svg`（64px）没有 viewBox，缩到 16–30px 会被裁切；选用带 `viewBox` 的 `workbuddy-app-icon-*.svg`（48 × 48，与安装目录 `Assets/Square44x44Logo.targetsize-256.png` 是同一图形；纯矢量，不含脚本 / 位图 / 外链），原样拷贝为 `packages/agent/src/registry/assets/workbuddy-logo.svg`。样式在 `packages/agent/src/registry/agentIcons.css`：`.agent-icon-workbuddy` 是 1em × 1em 的盒子，品牌图由 `::before` 绘制（宿主自带底色 / 边框时也不会被盖掉）。引入点是渲染端的注册表 `agentRegistryComponents.js`——`agentRegistry.js` 是纯数据，Node 下的测试直接 import 它，不能引 CSS；`agentRegistryComponents.js` 在包的公共入口 `packages/agent/src/index.js` 的静态依赖里，而宿主 `src/router.js` 启动时静态引入公共入口，所以图标样式进启动 chunk、随应用启动全局生效（产物里类定义在 `dist/index.html` 引用的入口样式表，图片单独发成 `assets/workbuddy-logo-*.svg`）。注册表只把 `iconClass` 换成 `agent-icon-workbuddy`、`iconStyle` 去掉 color 保留 `fontSize: '18px'`；六个消费方（含宿主的 `WorkbenchTabs.vue`）零改动——字体图标和图片图标走同一个约定 `<div :class="agent.iconClass" :style="agent.iconStyle">`，尺寸只由 `iconStyle.fontSize` 决定。面板里三处写死的旧 CodeBuddy 字体图标（空态 / 思考头像 / 占位）一并换成新类。核对方式：用构建产物里的真实 CSS（含 scoped 属性）搭出各消费方的 DOM，以应用同款 Chromium 离屏渲染——两种主题下图标盒子与 codex 完全同尺寸、与相邻文字的垂直居中偏差 ≤ 0.01px（CodeHub 标签栏 18px、共享设置页签 16px、工作台标签 18px、空态 30px、占位 28px、思考头像 chip 24px），并在每个图标位置数到品牌绿像素；`agent-registry-contract` 的「品牌图标契约」把资源、类定义、引入链路、宿主零改动、消费方成对透传固化为断言（17 个变异全部被抓）。截图与数据在 `docs/tmp/`，不进仓库。
  - **顺带修复**：注册表 `descriptionKey: 'agent.codeBuddyDesc'` 此前在两份 locale 里都不存在（AgentPicker 与 CodeHub 的「新增 agent」选择器显示的是原始 key），补齐 zh / en 词条并加契约。
  - **测试**：同步 `codebuddy-i18n`（措辞规则拆成 agent / CLI 两组、全量「CodeBuddy 只以 CodeBuddy CLI 出现」规则、descriptionKey、环境检测说明、面板占位与图标）、`agent-registry-contract`（名称 / 图标字段、样式类与资源、引入链路、宿主零改动、消费方成对透传、claude / codex 图标不变）、`codebuddy-config-export-import`（显示名 + 更名前导出文件的兼容用例）、`codebuddy-auth-window`、`codebuddy-agent-resume`、`codebuddy-send-rejection`、`codebuddy-agent-stream`。
  - **门禁**（更名与图标之后）：`npm test` 两段 1110 + 500 = 1610 通过、1 跳过、0 失败（跳过的是 `copySkillDirAtomic rejects symlinks…`，本机不允许创建符号链接；合并前基线 1086 + 440 = 1526 通过、1 跳过）；`npm run test:contract` 1048 / 1048（含 eslint no-undef；合并前 948）；`npm run build` 退出码 0（Vue、Electron main、preload），产物含 `workbuddy-logo-*.svg`。构建检查不等于安装包打包，也不替代真实应用冒烟。
  - **门禁抖动修复（develop 带来的用例，与更名 / 图标无关）**：`tests/browser-preview-session-restore.test.mjs` 第 1 条用例在全量契约门禁里间歇失败（4 次里 3 次，单跑稳定通过），断言读到的是初始存储值（`title: 'B'`）而不是恢复终笔（`title: ''`）。原因是用例用固定 `settle(12ms)` 等待终笔落盘，而终笔走 `setTimeout(persistDelayMs)`、恢复链路靠微任务推进：事件循环在「排定 settle 定时器」与「微任务排空」之间被换出十几毫秒时（契约门禁并发跑 141 个测试进程，本机另有两个会话在跑），settle 会先于终笔醒来。用同步忙等模拟被换出，稳定复现同一失败；44 个忙循环压满 22 核各跑 40 次，修复前 8/40 失败、修复后 0/40。修法是让落盘类断言等到 `openPreviewTabs` 真正 `setSetting` 之后再断言（`waitForTabsPersist`），断言内容不变。
  - **已知未做**：WorkBuddy 面板里每条助手消息的头像是共享 codeX 组件的默认字形（`MessageItem` 不传 `type`，codex 面板同样如此），不由注册表图标驱动，本次未动——要改需要给 `MessageList` / `MessageItem` / `AssistantMessageBubble` 加可选 prop。WorkBuddy 桌面版会话互通见 A.10。

### A.9 冒烟清单（须在真实应用验证；统一验收时一并执行）

以下每条含操作步骤与预期结果。P2 代码级门禁（npm test / test:contract / build）已全绿。WorkBuddy 不再单独验收：本清单保留，与 Antigravity 一起作为「codehub 扩展」统一验收时一并执行，通过后合回 develop。清单里界面上的名称、徽章、提示文案按 2026-12-15 品牌更名后的文案写（WorkBuddy）；指代命令行工具本体的仍是 CodeBuddy CLI。

| # | 项 | 步骤 | 预期 |
|---|---|---|---|
| 1 | 新建会话与流式输出 | 切到 WorkBuddy 页签 → 选工作区 → 新建会话 → 发送一句话 | assistant 文本流式渲染；thinking 卡出现并收起；turn 完成后状态栏出现 token 统计（inputTokens/outputTokens/cache） |
| 2 | run_mode 两档 | 面板右上内联切换器 readonly ↔ auto 各发一轮带文件写入意图的指令 | readonly：CLI 拒绝改动工作区文件且有权限提示文案；auto：直接执行；重启面板后默认档沿用设置页「默认权限档」 |
| 3 | resume/会话恢复 | 发送数轮 → 新建会话 → 侧栏点回旧会话继续发问 | 回答延续旧上下文（主进程 prevCliId resumeThread）；重启应用后侧栏扫描出历史会话（按 cwd 过滤），点击懒加载历史消息且卡片形态与实时流一致 |
| 4 | abort 中断恢复 | 运行中点停止，锁释放后再次发送 | 流停止、输入解锁可立即再发送；再次发送仍绑定原 CLI 会话上下文 |
| 5 | 删除/重命名/标题 | 侧栏对 codebuddy 会话删除、重命名 | 删除：transcript 文件 + SQLite 记录同步清除（DELETE_SESSION 单 IPC）；重命名：改名持久化，重启后仍生效 |
| 6 | 图片输入 | 会话输入区粘贴/添加图片并发送 | CLI 收到 base64 blocks，回答正确识别图片内容 |
| 7 | In-App Login 全链路（**需用户协助扫码**） | 设置页登录卡 → 「应用内登录」→ 授权页完成扫码 | 授权 URL 在应用内窗口打开（copilot.tencent.com，白名单域）；复制链接与系统浏览器回退可用；扫码后 toast「WorkBuddy 登录成功」、徽章变「已登录（官方账号）」并显示探活 model；CLI 长驻轮询无需终端操作 |
| 8 | 过期重授权提示 | 官方登录态过期（或手动清 local_storage）后打开设置页 | 徽章转「未登录/环境变量渠道」；出现「登录已过期，请重新登录」提示 |
| 9 | 环境变量渠道配置 | 设置页填 CODEBUDDY_API_KEY + CODEBUDDY_BASE_URL 保存 → 新开会话对话 | 会话走该端点；重开设置页 API Key 输入框为空（只回 hasApiKey 存在性，不回明文） |
| 10 | 渠道一键移植 | 设置页「渠道一键移植」选 MindCraft 渠道 → 预览转换 → 确认移植 | 预览显示协议/baseUrl/envVarName（`${MC_CB_PORT_*}` 形态）/model/warnings；确认后 models.json 条目生成且 apiKey 为 `${VAR}` 引用不落明文；豆包类无 OpenAI 端点的 anthropic 渠道给出候选列表（火山方舟等），不猜 URL，用户确认后才提交 |
| 11 | 编排面板接入 | TopDock 打开编排面板观察 codebuddy 会话行 | 显示蓝色 WorkBuddy 徽章；跳转/停止/删除三分支均可操作 |
| 12 | 设置页环境检测 | 打开 WorkBuddy 设置页 | node/npm/CodeBuddy CLI 版本探测；环境栏下方有一句说明（WorkBuddy 的命令行工具官方名称仍为 CodeBuddy CLI，命令 codebuddy / cbc）；未装时一键安装可用；检查更新与手动路径（浏览/保存）可用 |
| 13 | token 统计展示 | 跑一轮带工具调用的会话 | 状态栏 token 数随 usage_update 实时更新（turn-live），turn 结束落定（turn-final）；重启面板后历史 tab 的 token 统计不残留本轮值（sanitize 持久化） |
| 14 | 编排器：指挥会话 → codebuddy 派发（P3，**合并后真实应用验证**） | 在 claude 指挥会话里用 orchestrate_send 派发到 codebuddy 会话（指定 provider:'codebuddy'），orchestrate_status/wait 观察轮次，orchestrate_stop 中断，orchestrate_rename_session 改名，orchestrate_delete_session 清理 | 派发后 codebuddy 会话 UI 实时渲染执行过程（_orchestrated 气泡）；wait 收到 done；stop 即断；rename/delete 生效；完成推送回到指挥会话且行首带 `[codebuddy]` 标注 |
| 15 | 编排器：跨 provider 回退范围与歧义报错（**2026-11-23 补充项后预期已修正**） | ①claude 指挥会话、claude 池无该名而 codebuddy 池有同名会话 → send 不传 provider；②同①但显式传 `provider:'codebuddy'`；③claude+codex 池各放一个同名会话、codebuddy 池也放一个同名会话 → claude 指挥会话 send 不传 provider；④codebuddy 指挥会话、codebuddy 池无该名而 claude/codex 池各放一个同名会话 → send 不传 provider | ①**不路由到 codebuddy**：按名称自动新建 claude 会话并派发（返回 autoCreated，与 develop 一致）；②按 codebuddy 执行器派发成功；③照常跨到 codex（返回 crossProvider 标注），不报"多个 provider 均命中"；④报错列出 claude/codex 全部命中并要求显式传 provider，不自动跨不新建 |
| 16 | 编排器：create 新建与排队 | orchestrate_send {create:true, provider:'codebuddy'}；目标运行中再发一条 when_busy:'queue' | 新会话 chatKey 为 `session-orch-cbb-*` 且登记表 provider=codebuddy（重启后前缀推断仍正确路由）；排队指令在 turn done 后自动出队派发；create 无工作区目录时报「编排目标缺少工作区目录（cwd）」不静默落目录 |
| 17 | 会话控制台统一索引：重启后 Tab 栏含 codebuddy（同级补全项 2） | 在 codebuddy 面板建过项目 → 完全重启应用 → 打开会话控制台统一 Tab 栏 | 无需先挂载 codebuddy 面板，统一 Tab 栏直接出现 codebuddy 项目 Tab（来自 panel-state.json 索引，图标为 WorkBuddy logo，尺寸与其他 agent 图标一致）；点击可切到 codebuddy 面板并恢复对应会话 |
| 18 | 共享设置切渠道后面板刷新（同级补全项 3） | 共享设置弹窗 → WorkBuddy 页签 → 激活/切换一个渠道 → 关闭弹窗回 codebuddy 面板 | 面板收到 `mindcraft-provider-activated`（agentType='codebuddy'）事件后自动刷新渠道状态与模型默认值，无需重开面板或重启应用；claude/codex 页签的原有刷新行为不变 |
| 19 | 配置导出导入含 codebuddy 渠道（同级补全项 4） | 设置页「导出配置」→ 确认弹窗观察计数 → 导出 .sql → 再走「导入」选同一 .sql 观察预览 → 提交 | 确认弹窗出现「WorkBuddy 提供商：N 项」（N>0 时）；导入预览出现 WorkBuddy 分组、可逐项 add/rename/skip；提交后 codebuddy 渠道还原（名称/URL/模型/权限档/官网/备注），「隐藏密钥后导出」时还原的 key 为空且无明文密钥落盘新路径 |
| 20 | 重启后续聊不分叉（C1，`0674445`） | 发两轮 → 完全退出应用 → 重开 → 侧栏点回该会话再发一句 | 懒加载出之前的两轮；新回答延续旧上下文（resume 原 CLI 会话，不是新开会话）；没有「CLI 未按原会话续聊」之类的提示 |
| 21 | 首轮进行中退出应用（C1） | 新会话发出第一条后等几秒（让面板状态落盘）→ 轮次还在跑时完全退出 → 重开 | 该会话仍在侧栏；点回去再发消息，续的是同一个 CLI 会话 |
| 22 | 工作目录被删 / 移走（C2，`da55ac7`） | 会话跑过一轮后，在资源管理器里把该会话的工作区目录改名或移走 → 回到该会话再发一条 | 给出写明可执行文件路径与工作目录的错误提示（不是裸 ENOENT）；会话解锁、不会一直转圈；错误文本里不出现任何密钥 |
| 23 | 发送前检查失败的原因可见（D6 / D7，`b968485` / `b68b952`） | 设置页把 CLI 路径改成一个不存在的路径后发消息；再改回正确路径 | 提示「WorkBuddy 未能接收这条消息：…」并写明原因（找不到 CLI / 版本不兼容及缺失的参数），输入内容保留、会话不会卡在运行中；改回后可正常发送（找不到 CLI 不缓存，版本不兼容的结果最多缓存 30 秒） |
| 24 | 冷启动后立刻停止（C5，`7d0f552`） | 应用启动后的第一个 codebuddy 会话直接发一条要跑一会儿的指令，发出后 1 秒内点停止 | 即使能力探测还在进行（冷缓存要几秒），停止也生效：CLI 不会被启动起来一路跑完，输入框解锁 |
| 25 | 工具卡完成后不空白（C4，`a550a4f`） | 让模型写一个文件 / 改一段代码 | 工具卡从运行中到完成，文件路径、改动内容 / diff 预览一直在，不会一完成就变空白 |
| 26 | 失败命令实时标红（D12，`c57c536`） | 让模型执行一条会失败的命令（例如列一个不存在的目录） | 这张命令卡实时标红并显示失败，与重启后历史里的显示一致（修复前实时绿标、重启后红标） |
| 27 | 历史里的工具卡不串轮、不永久转圈（D13，`9079775`） | 同一会话连续两轮各调用同名工具；再来一轮中途中止 | 历史里第二轮的工具在第二轮自己的卡片上（位置、命令、输出不串）；被中止那轮未完成的工具卡显示为已结束 |
| 28 | 改名持久化（C3，`d26f867`） | 侧栏给 codebuddy 会话改名 → 切到别的工作区再切回 → 完全重启应用 | 改名一直保留，改名不报错 |
| 29 | 对已结束的会话点停止 / 删除（E6 / P3-8，`84cc7a6` / `d9b553b`） | ①在一个已回答完的会话上点停止；②删除一个已结束的会话；③用 PowerShell 独占打开该会话的 transcript（`[IO.File]::Open('<路径>','Open','ReadWrite','None')`）后再点删除 | ①标签页不会卡在「收尾中」，输入框立即可用；②删除成功；③提示「删除 WorkBuddy 会话失败：…」且侧栏条目保留，不会下次扫描又冒出来 |
| 30 | 界面卡在运行中时点停止（`750d32b`） | 标签页显示运行中、但主进程里已经没有这个 run（例如窗口重载后没收到完成信号）时点停止 | 直接回到空闲、可以继续发消息（修复前要等一个不会再来的完成信号） |
| 31 | 输入法组字时排队消息不丢（`750d32b`） | 会话运行中，在排队框里输入一句话 → 本轮即将结束时用输入法在输入框打字、停在组字状态（拼音不上屏）→ 等本轮结束 → 上屏 | 排队的那句话不会消失：组字结束后自动发出，且只发一次 |
| 32 | 运行中带附件不排队（`750d32b`） | 会话运行中，在输入框输入一句话并粘贴一张图片 → 发送 | 提示「WorkBuddy 正在运行：带图片 / 文件的消息不排队…」；文字和图片都还在输入框；本轮结束后不会自动发出一条没有附件的消息 |
| 33 | 会话列表没存上会提示（E2，`0fa4cfe`） | 用另一个程序独占打开应用数据目录下的 `codebuddy/panel-state.json` → 新建一个会话或改一个会话名 → 释放文件后再操作一次 | 提示「WorkBuddy 会话列表保存失败（…），重启后可能丢失最近的会话」，连续失败只提示一次；释放后下一次保存成功、不再提示 |
| 34 | 长会话显示最新的一段（E1，`dfa52f4`） | 打开一个聊得很久的会话（transcript 超过 2 万行） | 显示的是最近聊到的内容（不是会话开头），首条是完整的一轮；顶部有「更早的对话没有显示」提示 |
| 35 | 旧历史接在新一轮前面（P3-9，`75fb601`） | 侧栏点一个从没打开过的历史会话，在它加载出来之前立刻发一条消息；另由指挥会话 orchestrate_send 派发到一个没打开过的历史会话 | 旧历史在新一轮的上方，不重复、不丢消息，视图停在原来在看的位置；本轮结束后正常解锁 |
| 36 | 历史加载失败可重试（P3-9） | 独占打开某个历史会话的 transcript → 切到该会话 → 释放文件 → 切走再切回 | 出现「WorkBuddy 会话「…」的本地记录加载失败：…（切回这个会话会重试）」的警告，会话不被当成空白会话；切回后历史正常加载 |
| 37 | 会话扫描按项目过滤（D4，`d7ad671`） | 在两个不同工作区各建若干会话，其中一个工作区会话很多 → 切到另一个工作区 | 该工作区自己的会话都列出来（不被别的项目的新会话挤掉） |
| 38 | 登录失败原因可见（D2，`e892c32`） | 触发一次登录失败（断网后点「应用内登录」，或在授权页取消） | 卡片上留下失败原因（不是回到空白的空闲态），下次操作时才清掉；随后能立刻重新发起登录（不会一直提示已在登录中） |
| 39 | 登录中重开设置页不丢授权卡片（P3-7 / P3-1，`d9b553b`；D1，`c4d2e8d`） | 点「应用内登录」→ 授权卡片出现后切到别的设置页签再切回；关掉共享设置弹窗重新打开；登录进行中再点一次「应用内登录」；最后分别完成一次扫码成功、取消 / 超时 | 授权卡片每次都还在（授权链接或「协商中」），不是空白；扫码成功后授权窗口自动关闭，取消 / 失败 / 超时也会关窗；「登录成功」toast 与「已切换 API」系统消息各只出现一条 |
| 40 | 授权窗口隔离（D1） | 在应用内授权窗口里点页面上的外链（新窗口形式）；观察窗口标题 | 新窗口请求不新开窗口：https 链接改道系统浏览器，其余丢弃；非 https 的导航被拦下；窗口标题不被页面改写 |
| 41 | 登录订阅不泄漏（D9，`38b52eb`） | 开关共享设置页 5 次 → 登录成功 | 「登录成功」toast 只弹一次 |
| 42 | 检查更新到点即返回（E3，`0fa4cfe`） | 断网后在设置页点「检查更新」→ 恢复网络再点一次 | 8 秒内返回失败 /「请求超时」提示，不会一直转圈；恢复后能正常拿到版本号 |
| 43 | 渠道移植预览与写入配对（D8，`c004f3e`） | 设置页「渠道一键移植」选渠道 A → 预览 → 不点写入，改选渠道 B → 重新预览 B → 写入 | 改选后 A 的预览卡片连同「写入」按钮一起消失；写入后生成的 models.json 条目对应的是 B，envVarName / model 与预览一致 |
| 44 | 改默认模型 / 移植渠道后旧会话可用（P2-1 / E7，`760d459`） | 已有若干会话 → 设置页把默认模型换成另一个（或移植到一个新渠道并切换）→ 回到一个旧的空闲会话发消息；对一个运行中的会话同样操作 | 空闲会话用新模型 / 新渠道回答（不会因为旧模型 ID 在新渠道上不存在而报错）；运行中的那一轮仍是旧模型，下一轮用新模型 |
| 45 | 导入的渠道可用于聊天（C6，`575229f`） | 设置页配好环境变量渠道并聊一轮 → 导出配置 → 在设置页把渠道换成另一条 → 导入刚才的文件；再用「隐藏密钥」导出的文件做一次 | 导出文件里有正在用的这条 codebuddy 渠道；导入提交后新开的会话走导入的渠道；「隐藏密钥」导入时正在使用的 key 不被清空且有提示 |
| 46 | 文案不再指向 Codex / Claude（D11，`ed90769`） | 切英文界面走一遍设置页的安装 / 检查更新 / 路径输入，触发一次压缩提示与一次报错 | 全部是 WorkBuddy 文案（安装 / 更新 / 探测类提示写 CodeBuddy CLI），没有「Codex 安装成功」「CodeX 正在自动压缩上下文」；英文界面没有冒出中文 |
| 47 | 编排附件单图超限（E4，`0fa4cfe`） | 从指挥会话 orchestrate_send 一张超过 20MB 的本地图片给 codebuddy 会话 | 目标会话里出现带文件名与原因的系统提示（图片未附上），指令本身照常执行 |
| 48 | 终端 dock 附着输入区（D10，`7301304`） | 在 codeBuddy 面板里把终端面板停靠到输入区（与其他 agent 面板同样的操作） | 能正常附着、激活（修复前锚点 id 写成 `codebuddy`，与注册表的 `codeBuddy` 对不上，找不到锚点） |
| 49 | claude / codex 不受影响（S1–S3，`0ffaa80`） | 先打开过 WorkBuddy 标签 → 回到 codex 面板按「下一个 / 上一个会话」快捷键；看 claude / codex 会话里代码块的内置函数高亮；各做一次导入 / 导出 | codex 侧栏切换的是 codex 自己的会话；高亮正常；导入导出提示里没有「WorkBuddy 0 项」 |
| 50 | 空闲超时与有界收尾（TR3 / TR4 / M6，`b0127fa`） | 让一轮 CLI 请求断网 / 卡住，分别观察空闲超时与停止后的收尾 | 到点后按失败结束并释放会话，错误原因可见，不无限等待 stdout EOF 或进程退出；输入解锁，可以重试；错误文本不含密钥 |
| 51 | 同项目 cwd 归一（R5 / O2，`352f7c4` / `39d8519`） | 用带首尾空白、尾分隔符、不同斜杠或 Windows 大小写差异的同一 cwd 调用编排 ensure-session / 查询会话 | 识别为同一项目，不重复建会话、不误过滤；不同目录仍严格隔离 |
| 52 | resume 换绑后删除不碰旧文件（R6，`352f7c4`） | 对已有会话继续发送，让 CLI 返回不同 session_id 且没有新 filePath，再删除当前会话 | 旧 transcript 路径已作废，不沿用旧路径加载或误删旧会话文件；当前会话的删除结果与提示一致 |
| 53 | 长历史二次裁减提示（B3-1/2/3，`0bbedd0` / `c590cbb`） | 打开超过面板 60 条容量的历史会话，再连续聊几轮、切换会话并返回 | 顶部「更早的对话没有显示」提示存在且只有一条；提示自身占一个名额，总数不超过 60；完成轮次、切换和后续 trim 后提示不消失、不重复 |
| 54 | 历史按内容安全接续（B3-4，`b30602b`） | 构造磁盘比内存少一轮、同轮数不同文本、重复「继续」、发送被拒但气泡保留、只有附件等情况，再切回会话 | 可唯一对位时旧历史完整接在前面；磁盘落后、内容不一致或附件无法对位时不猜接点、不复制消息；拒收气泡不参与磁盘对位，后续有可比较轮次时仍可补接 |
| 55 | 空历史与加载失败可恢复（B3-5/6，`559951f` / `47937ff`） | 首次读取返回文件不存在或空事件，随后写入历史再切回；另让加载连续失败两次、恢复成功后再失败一次；加载过程中删除会话 | 空结果不误标为已加载，后续完成轮次或切回能补接；连续失败只提示首次，成功复位后下次故障可再提示；会话已删除时不再弹无关错误 |
| 56 | 未接历史状态穿透重启（观察项，`47937ff`） | 让旧历史尚未接上就退出应用，重开后切回该会话 | 保存与恢复保留 `_messagesLoaded:false`，不会把已有内存消息误当成完整历史；切回后重新读取并补齐旧历史 |
| 57 | 品牌更名（2026-12-15）：界面显示 WorkBuddy | 浅色、深色主题各走一遍：CodeHub 标签栏与「新增 agent」选择器、共享设置页签、WorkBuddy 设置页、编排面板、渠道移植、导入 / 导出确认弹窗与完成提示；再切英文界面重复一遍 | agent 名称、页签、徽章、会话类提示全部显示 WorkBuddy，不出现裸的「CodeBuddy」；安装 / 更新 / 检测 / 启动失败类提示写 CodeBuddy CLI；设置页环境栏显示「CodeBuddy CLI v…」且下方有一句说明；选择器里 WorkBuddy 卡片的描述是正常文案（不是原始 key `agent.codeBuddyDesc`）；英文界面没有中文 |
| 58 | 图标换成 WorkBuddy 官方 logo（2026-12-15） | 在 #57 经过的每一处看图标：标签栏（18px）、共享设置页签（16px）、选择卡、面板空态与占位、思考行头像、工作台标签；浅色 / 深色各看一遍 | 都是 WorkBuddy 官方 logo（绿色渐变圆角方块 + 白色猫形），随所在位置缩放、不变形、不模糊，与相邻文字垂直居中；claude / codex 的字体图标外观不变 |
| 59 | 更名前的导出文件仍可导入（2026-12-15） | 用更名前版本导出的配置文件（codebuddy 行显示名为「CodeBuddy」）走「导入」→ 预览 → 提交；再导出一次 | 导入预览里它出现在 WorkBuddy 分组，提交后渠道落库且生效（新开会话走该渠道）；显示名原样保留，不被改写；新导出的合成行显示名为「WorkBuddy」 |

> **P3 冒烟项说明（#14-16）**：这三项只能在**真实应用**里验证——develop 构建不带 P3 代码，指挥会话的 MCP 工具定义（mindcraft-orchestrator server）在 develop 构建下也不含 codebuddy provider 分支的 schema/文案；代码级门禁已由 npm test 两段 846+440=1286 绿（orchestrator-codebuddy 36 用例在第一段，mock dep 注入）+ wiring contract 源码文本断言覆盖。统一验收时（从 `feature/codehub-expansion` 打包）建议按 #14 → #15 → #16 顺序冒烟。

> **同级补全冒烟项说明（#17-19）**：同级补全项 5（首页用量统计）为**数据层交付**——当前 src/views/Home.vue 无用量卡片消费 HOME_GET_TODAY_STATS / HOME_GET_TOKEN_TREND，无 UI 可冒烟，暂不列入表格；数据层已由 tests/home-metrics.test.cjs 覆盖，解析假设经本机真实 transcript 验证（assistant 行 `message.usage` 四字段、数字毫秒 timestamp），待首页卡片接入后自然进入冒烟范围。#17-19 依赖 41f489b 生产入口修复后的真实应用构建。

> **上线前审查修复冒烟项说明（#20-56）**：对应 A.5 中 `0ffaa80` … `47937ff` 的修复。代码级都有行为测试覆盖，但同样只能在真实应用里做最终确认。D5（删除只认会话目录内的 transcript）与 E5（run 收尾后释放 CLI 客户端）没有可手工操作的界面路径，由 `tests/codebuddy-session-scan.test.mjs`、`tests/codebuddy-agent-resume.test.cjs` 覆盖。develop 构建不含这些改动：统一验收时从 `feature/codehub-expansion` 打包后验证，WorkBuddy 与 Antigravity 一起统一验收后合回 develop。建议顺序：#20 → #29 → #35 → #39（续聊、停止、历史接续、登录是本轮改动最集中的几处），#50-56 作为收尾修复的专项回归，其余按表格顺序。

**已知能力缺口（不阻塞 P2 关门）**：登录额度/配额展示（CLI 未暴露查询接口，见 P2 实现形态标注）；官方登录 token 刷新全程由 CLI 内部处理，MindCraft 不读 token 本体。

### A.10 待办增强（不在本次范围）：WorkBuddy 桌面版会话互通

WorkBuddy 桌面版把会话写在 `~/.workbuddy/projects`（与 `~/.codebuddy/projects` 同结构）。MindCraft 当前的扫描根只有 `~/.codebuddy/projects`：桌面版里产生的对话不会出现在 WorkBuddy 面板的会话列表里，MindCraft 经官方 CLI 写在 `~/.codebuddy/projects` 的会话也不会出现在桌面版里。调研记录见本机私有笔记 `.claude/notes/codebuddy-review/qa-tmp/workbuddy-p0/report.md`（不进仓库）：

- **第 3 节**：WorkBuddy → MindCraft → WorkBuddy 双向会话闭环尚未开始。MindCraft 现有的 `historyReader` 已能读取真实的 WorkBuddy JSONL（提取 session id、归一化用户 / 助手消息并跳过 `file-history-snapshot`），但这只证明文件格式可读，不证明对话成功、CLI 已认证或双方 UI 自动发现。
- **第 6 节**：直接调用桌面版内置的官方 CLI 返回了认证要求——桌面端的登录态不会自动共享给独立调用的 CLI，原生 resume 仍受官方 CLI 认证阻塞。
- **第 7.2 节**：兼容性判定条件——文件可读（已满足）；原生 resume 需要匹配原生 session id、cwd / 项目映射和可用的官方认证（尚未实测通过）；MindCraft UI 自动发现需要把扫描根扩展到 `~/.workbuddy/projects`；无文件夹聊天（没有 cwd 映射）需要另取原生样本验证，现有扫描 / resume 路径不能直接兼容。

立项前要先回答：① 扫描根扩成多根（`~/.codebuddy/projects` + `~/.workbuddy/projects`）后，同一会话会不会在两个根下重复出现、如何去重；② 用官方 CLI resume 桌面版创建的 session 是否可行、需要什么认证；③ 桌面版与 CLI 的登录态 / 模型 / MCP / Skills 是否共享（均尚无实测结论）。
