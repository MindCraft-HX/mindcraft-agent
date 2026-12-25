# codeHub 架构迁移、兼容与验收方案

> 更新：2026-12-19  
> 状态：当前迁移方案。  
> 前提：`1.4.9-wb.3` 的 Antigravity / WorkBuddy UI 已被用户否决，不把此前的结构测试记录视为 UI 验收通过。

## 1. 迁移目标

- 建立可无限扩展的 Provider manifest、adapter 和扩展槽体系；
- 统一 Composer、Provider Settings、Metrics Presentation 和 Task Surface；
- 保留所有 Provider 的真实特色、协议和计算方式；
- 让 Claude Code / Codex 在整个迁移期间继续可用；
- 让后续新增 Agent 不再复制整套面板、设置和 Metrics 展示。

## 2. 不可破坏的兼容基线

### 2.1 对外契约

除非有独立迁移方案，以下保持兼容：

- Provider id、renderer key、route alias 和现有 IPC / preload 方法；
- `chatKey`、`cliSessionId/thread id`、`filePath` 的身份语义；
- SQLite schema、已有 Provider 行、activeIdx 和秘密保留；
- 既有配置导入导出与旧 CC Switch 数据；
- 官方目录、transcript、登录态和用户配置的所有权；
- 独立 Claude Code / Codex 窗口和 codeHub 路由。

内部品牌 WorkBuddy 继续使用既有 `codebuddy` id、IPC 和文件兼容层，不在架构整改中改名迁移。

### 2.2 Claude Code / Codex 行为基线

每家至少锁定：

- 已有会话打开、连续多轮、中断和续聊；
- 新建会话、图片、工具卡、权限和运行模式；
- 模型与 reasoning 显式选择、默认值和重开恢复；
- 多渠道添加、编辑、复制、启用和秘密保留；
- Metrics live/final、历史恢复、context 和 Home 汇总；
- 官方 transcript、session binding 和删除后不复活；
- 真实打包应用中的启动和发送。

当前稳定的 transport、权限、session ownership 和 Metrics 公式不得因 UI 底座化而重写。

## 3. 风险判断

| 改动 | 对 Claude Code / Codex 的风险 | 处理 |
| --- | --- | --- |
| 文档、manifest 字段补充 | 低 | 保留旧字段适配和默认值 |
| 公共 UI 视觉抽取 | 中 | 先建立兼容组件，不同时切换两家生产面板 |
| Composer 状态统一 | 高 | 保留 provider adapter，逐家迁移并做真实发送 |
| Provider CRUD 改语义命令 | 高 | 保留旧 IPC 适配；秘密和 active 事务单独验收 |
| Metrics 表示层收敛 | 高 | 公式不动，先做 snapshot 等价测试 |
| Transport / session runtime 重写 | 极高 | 不在本轮进行；另立专项 |

“公共化”不能作为一次修改四家运行时的理由。

## 4. 分阶段迁移（Strangler）

### 阶段 0：冻结基线与补齐契约

- 保存四家当前真实窗口截图和核心行为基线；
- 为 Claude Code / Codex 补齐缺失的 characterization 测试；
- 将稳定 Metrics fixture 和预期快照列为不可变基线；
- 新 manifest 字段只增加声明，不改变运行时；
- 明确当前实现与目标能力，不修改历史验收结果。

**退出条件**：基线可重复执行；任何后续失败能与迁移前对照。

### 阶段 1：建立公共 UI 契约和兼容组件

- 从现有 Claude Code / Codex 的成熟交互提取设计 token、控件和骨架；
- 建立公共 Composer、Provider List/Form Dialog、Metrics Presentation 和 Task Surface 接口；
- 原 Claude Code / Codex 页面暂不切换，避免两家核心 Agent 同时成为首批迁移对象；
- 用独立组件测试验证公共件的所有状态。

**退出条件**：公共件独立测试通过，原两家生产路径未发生变化。

补完阶段 1 的实施清单见附录 L：范围、测试手段、公共件的目标形态、里程碑 M0–M10 和各自的证明都在那里。

### 阶段 2：迁移 Antigravity / WorkBuddy 的被否决 UI

- 用公共 Provider Settings 替换当前 `channel-*` 交互；
- 用公共 Composer 骨架替换当前分散工具栏；
- 修复首次发送前 capabilities 加载和模型/reasoning 选择；
- 复制操作下沉主进程，保留秘密和未知字段；
- 账号/API 继续严格互斥；
- 不重写 ACP、CodeBuddy CLI transport 或 Metrics 公式。

**退出条件**：两家真实 Electron 交互和真实 CLI 通过，用户完成视觉对照验收。

### 阶段 3：Metrics 表示层接入公共契约

- 先定义 `MetricSample -> Presentation Snapshot` 等价关系；
- Claude Code / Codex 翻译公式和状态归属保持不变；
- 每次只接一个表示消费者，例如先 StatusBar，再 TokenMetaRow，再 Home；
- WorkBuddy / Antigravity 只增加各自翻译 adapter，不套用 Claude/Codex 公式；
- unknown 不得变成 0，session total 不得变成当前 turn。

**退出条件**：四家 golden fixtures、实时一轮、历史恢复和 Home 对账达到基线。

实施清单见附录 K：先 StatusBar，再 TokenMetaRow，再 Home；现状、等价关系、每一步的回退边界和证据清单都在那里；K.5 列的事已在 K.7 逐条代定（2026-12-19 主会话代定，用户可改）。阶段 3 先于阶段 1 补完的冻结面基线采集，顺序见 K.7。

### 阶段 4：逐家迁移 Claude Code / Codex 公共 UI

- 每次只选择一家；
- 通过兼容 adapter 接入公共 UI，旧实现保留一个可回退边界；
- 一家完成全量与真实回归后，才开始下一家；
- 若任何既有核心流程退化，停止扩展并回退该家的 UI 接线，不影响其他 Provider。

部件归属见附录 G。每一家切换之前公共件必须覆盖的状态、切换步骤、回退边界、真实回归清单和旧实现的删除条件见附录 H：先 Codex，后 Claude Code。

四家 UI 对称统一的方向与逐项决定见附录 M（2026-12-19 与用户讨论后定）：先调研，再定稿文档、做公共件，先切 Codex，再切 Claude Code，Antigravity / WorkBuddy 跟随。**2026-12-19 已完成阶段 4 与四家 UI 对称统一**：四家面板都改用 `CliAgentPanelShell` + `<provider>/panelProfile.mjs`，设置页都改用公共设置件；Wave 1/2 提交、行为差异与门禁证据见 E.16。

**退出条件**：一家全部基线通过且无需用户用新版本承担基础功能排查。

### 阶段 5：统一开放扩展与文档生成

- 收敛 renderer manifest、组件映射和 panel profile 的重复声明；
- 桩 Provider 增加 Composer、Settings、Metrics、Task Surface 的挂载契约；
- 能力矩阵从 manifest 生成或由测试强校验；
- 旧实现和兼容层按调用方清零情况逐步删除。

2026-12-19 已先行加入 `tests/provider-stub-contract.test.mjs`（只靠 profile 声明渲染公共能力）与 `tests/provider-capability-matrix.test.mjs` 的附录 M 对照（E.16）；剩余旧文件名（被测试当源码读取的私有文件）与兼容层见附录 B、G.1.1。

**退出条件**：未内置桩 Provider 能按声明得到完整公共 UI 和真实生命周期，不需要添加 Provider 名称分支。

## 5. 每阶段门禁

### 自动化

- `npm test`
- `npm run test:contract`
- `npm run build`
- `npm run test:e2e`
- 相关 Provider 的 golden fixtures 与行为测试

全绿只代表对应覆盖范围，不代表视觉和真实渠道已通过。

### 真实 Electron

- 隔离 userData 的首次配置；
- 已有用户配置的只读迁移副本；
- 四家同主题、同窗口的 UI 对照；
- 添加、编辑、复制、删除、启用和重开；
- 未配置、加载失败和正常状态；
- 首次发送前模型/reasoning 可选；
- 已有会话恢复和连续发送。

### 真实 CLI / 渠道

- 每个被迁移 Provider 至少完成一轮真实回复；
- 验证 active Provider、模型和 reasoning 的实际请求；
- 权限、图片和中断按该 Provider 的支持矩阵验收；
- 账号/API 不互借凭据；
- 不自动触发账号登录，不输出秘密。

## 6. 回退策略

- 公共 UI 与 Provider 接线分离，回退接线不需要回退整个平台；
- 每家迁移独立提交，不与另一家核心 Agent 捆绑；
- 保留旧 IPC、旧配置适配和官方目录行为；
- Metrics 表示层回退不得修改翻译层公式；
- 任何 Claude Code / Codex 基线失败都阻断新 Beta，而不是交给用户先测。

## 7. 完成定义

架构整改完成必须同时满足：

1. 共性 UI 只有一个公共实现，Provider 差异通过 adapter/slot 注入。
2. 未内置桩 Provider 能验证公共 UI、Metrics 和生命周期接入。
3. Claude Code / Codex 的核心行为没有退化。
4. Antigravity / WorkBuddy 的 UI 经用户真实对照验收。
5. 四家 Metrics 在各自口径下与基线一致。
6. 当前文档、能力矩阵和代码一致，历史文档不再冒充现行规范。
7. 新 Beta 使用新的版本号，不覆盖已被否决的安装包。

## 附录 A：阶段 2 实施细则与工作区现状（2026-12-17）

本附录记录 2026-12-17 对齐后的结论，供阶段 1、阶段 2 执行时使用；不改变上文各阶段的顺序和门禁。

### A.1 阶段 2 的现状与目标

| 位置 | 现状（`wb.3`，已被否决） | 目标 |
| --- | --- | --- |
| Composer 工具区 | 独立工具栏，图片、模型、运行模式、档位平均撑开；常驻“运行时选项待加载”提示 | 左侧真实操作，右侧模型 / 运行模式 / 思考强度三个统一控件；状态提示仅在需要时出现 |
| 模型来源 | 静态单项兜底 | 运行时返回的真实列表；拿不到时禁用并说明原因 |
| 设置页 | 环境区固定四行；标题与“使用方式”重复；大空状态框；内联表单 | 环境栏、使用方式、账号登录或渠道列表；添加/编辑走统一弹窗 |
| 复制 | 打开表单并清空 Key | 立即生成相邻副本，主进程按来源 id 复制秘密 |

### A.2 模型与思考强度能力的读取规则

**状态：已确认（2026-12-17）。** 用户决定：账号登录后主动获取一次；列表以官方当前返回的为准，随官方模型更新而更新。不自动触发登录，账号与 API Key 二选一使用。

模型列表不得写死在代码里。两家的运行时协议不同，读取方式各自适配，但闸门、缓存和状态语义一致。

#### 闸门、时机与缓存（两家共用）

| 场景 | 规则 |
| --- | --- |
| API Key 模式，active 渠道有 Key | 允许读取 |
| 账号模式，已登录 | 允许读取；登录成功后、打开面板时主动读取一次 |
| 账号模式，未登录 | 不读取；显示“登录后可选模型”和登录入口；不发起登录 |
| 会话已有数据 | 以会话自己的返回为准，面板级结果不覆盖 |
| 读取失败 | 显示失败与重试入口；发送前仍由主进程校验，不回退到账号或其他渠道 |

- 账号模式以只读的登录状态检查作为闸门，不启动模型请求，也不触发登录。Antigravity 用 `agy login --status`（退出码 0 表示已登录）；WorkBuddy 用登录标志条目是否存在（见下文）。
- 传输层一旦检测到登录输出必须立即终止进程并标记该配置，重新登录成功后解除标记。
- 面板不直接发起读取，由主进程统一执行和缓存，结果只放在主进程内存，不落盘。每次启动应用后第一次使用时重新读取，所以列表始终是官方本次启动时的列表。
- 缓存键为 CLI 标识（路径与版本）、鉴权方式与凭据版本、项目目录；同一项目打开多个标签页只读取一次。切换使用方式、切换 active 渠道、登录成功或 CLI 升级后失效。
- 发送时主进程判定所选项不在列表里（`AGY_INVALID_SELECTION`，说明官方列表已变）时丢弃缓存并提示重新读取。
- 旧请求的结果作废：切换使用方式、渠道或项目后，不得用旧结果覆盖新状态；失败后 30 秒内不自动重试。

#### Antigravity：ACP 会话返回（实测，CLI 1.5.31）

模型与思考强度只能在建立会话时拿到：`session/new` 返回 `models.availableModels`、`configOptions`（`model`、`thought_level`）和 `modes.availableModes`。面板级读取用一个临时会话完成，账号模式与 API Key 模式是同一机制。

2026-12-17 在隔离 HOME、API Key 模式下实测，全程不发送对话内容：

| 观察项 | 结果 |
| --- | --- |
| 单次读取 | 约 1.4 秒；25 个模型；`model` / `thought_level` / `mode` 三个配置项；`default` / `accept-edits` / `plan` 三种模式 |
| 历史列表 | 空的临时会话不出现在 `session/list`，读取前后数量不变，不污染历史侧栏 |
| 磁盘残留 | 每次读取留下一个约 416 KB 的 `conversations/<id>.db` 和空的 `brain/<id>/` 目录 |
| 清理 | `agy conversations clean --yes <id>` 约 0.3 秒，删除该会话并回收 416 KB，只留下空目录。它在未登录、无 Key 的环境里成功，是不依赖登录态的本地操作。参数必须放在会话 id 之前，否则 `--yes` 被当成 id，报 `conversation "--yes" not found` |
| 隔离 | agy 按 HOME / USERPROFILE 定位数据目录，隔离环境下真实用户目录没有被写入 |

规则：

- 读取成功后，主进程在后台对本次临时会话执行清理，失败忽略；仅在 CLI 的 `conversations` 帮助文本含 `clean` 时执行。不直接删除官方目录里的文件。
- 真实对话建立时，主进程已经把该会话自己的 `models` / `configOptions` / `modes` 随 `init` 消息发给面板，面板用它覆盖面板级结果。

#### WorkBuddy：读取 CLI 自己保存的官方目录（实测，CLI 2.185.0）

WorkBuddy 没有在建立会话时返回模型列表的协议。它的 CLI 在登录后把官方返回的账号能力目录保存到 `~/.codebuddy/local_storage/` 的登录标志条目（不小于 2048 字节且含 `userId` 的 `entry_*.info`，值是 JSON）。

2026-12-17 在已登录的开发机上只读检查该条目的结构（只输出字段名与模型 id，未输出 userId 等字段）：

| 字段 | 内容 |
| --- | --- |
| `data.agents[0].models` | CLI 可选的模型 id，18 个，与 `codebuddy --help` 声明的列表完全一致 |
| `data.models[]` | 35 个模型的元数据：显示名、是否支持思考、各模型支持的档位与默认档位、是否支持图片与工具、输入输出上限、积分系数 |
| `data.ts` | 最近一次同步时间。本机为当天，且同目录的另外三个条目也在同一秒被重写，说明 CLI 运行时会刷新它，不只是登录时写一次；具体刷新时机未测（见附录 C） |
| 其他 | 模型促销、功能开关、按模型的限流配置 |

规则：

- 账号模式直接读这个条目：只读文件，不启动进程、不联网、不触发登录。每次打开面板都重新读。
- 列表的新鲜度等于 CLI 最近一次同步的官方目录。不为刷新列表而启动 CLI，新目录随下一次真实对话到达。
- API Key 模式只用 active 渠道声明的模型，不读这个条目。
- 条目是 CLI 的内部存储格式，没有文档承诺。解析必须防御：读不到或结构不符时显示“模型列表不可用”和重试，不回退到代码里的静态列表。
- 登录是否过期只能由真实对话判断。现有设置页的探活会启动一次真实的 CLI 运行，面板不得调用它。条目在但登录已过期时，列表照常显示，发送失败后给出重新登录入口。
- 代码里写死的 `OFFICIAL_MODELS`（16 个，2026-11-19 的快照）已经过时：缺 `minimax-m4`、`minimax-m4-highspeed`、`glm-5.4`、`step-5`，多出已不在目录里的 `minimax-m2.7`、`step-5-preview`。阶段 2 按 A.2 改读目录并删除它。

账号模式下仍需真实账号配合的验证项见附录 C。

### A.3 已写代码与契约的差距

2026-12-17 在阅读本方案之前已有一部分实现，均未运行测试、未编译验证。须在阶段 1 按契约重做，再进入阶段 2：

| 文件 | 状态 | 与契约的差距 |
| --- | --- | --- |
| `packages/agent/electron/shared/providerChannelHandlers.js` | 已改 | 无；复制时由主进程按来源 id 恢复秘密，符合 UI 契约 4.2 |
| `packages/agent/electron/codebuddyAgent.js` | 已改 | 公开配置增加当前渠道声明的模型列表；但 `LIST_AVAILABLE_MODELS` 仍返回写死的 16 个旧清单，`codeBuddy/panelProfile.mjs` 仍声明单项 `fallbackModelOptions`，两者按 A.2 在阶段 2 替换 |
| `packages/agent/src/components/agentCommon/components/ProviderChannelForm.vue` | 新增 | 约 5 处按 agent 类型分支，违反“公共组件不按 Provider 名称增加分支”；应改由 adapter 或 slot 提供字段 |
| `packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue` | 重写 | 2 处按 agent 类型分支（字段归一化、空地址显示）；应由调用方传入 |
| `packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue` | 重写 | 无；由各 Provider 的 profile 声明驱动 |
| `packages/agent/src/components/antigravity/components/APISetting.vue`、`packages/agent/src/components/codeBuddy/components/APISetting.vue` | 重写 | 未按契约独立测试 |
| `packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue` | 半完成 | 工具区模板已换，控件样式未写、占位文字未定义、读取时机未接入；当前不可用于查看或验收 |

未配置渠道时，除禁用占位外还必须提供“去配置”入口（见 `ui-contract.md` 3.2）。

**约束：阶段 1 的公共件独立测试通过之前，此工作区不得打包。**

2026-12-17 晚的例外：应用户要求，在阶段 1 开始之前从这个工作区打了 `1.4.9-wb.4`，记录见 E.11。上表里“半完成”的 `CliAgentPanelShell.vue` 此时已经补上控件样式和占位文字（E.8），读取时机仍未接入；其余条目的状态没有变。

### A.4 Antigravity 账号模式的两个前提（2026-12-17 实测）

**登录资格按 Google 账号的归属国家判定，与网络出口无关。** [官方 FAQ](https://antigravity.google/docs/faq) 写明：“Your account must be associated with a country or territory where Antigravity is available.” 新加坡、日本、韩国、美国、台湾、香港、澳门在支持名单内，中国大陆不在。同一 FAQ 还列出另外两项条件：年满 18 岁；个人账号可以直接使用，工作或学校账号由管理员控制。

开发机当前的 Google 账号登录时，浏览器完成授权后 CLI 报错退出，不保存登录态：

```text
Error: Your current account is not eligible for Antigravity, because it is not currently available in your location.
```

因此 Antigravity 账号模式的真实验证需要归属在支持名单内的个人账号。

**agy 只认环境变量里的代理。** agy 是 Go 程序，程序文件里有 Go 的环境变量代理解析组件，没有读取 Windows 系统代理设置的组件。代理软件处于系统代理模式时，浏览器能访问 Google，但应用启动的 agy 不带代理环境变量，连不上。这一条是对程序文件的检查加间接证据，运行时的对照实验还没有做（见附录 C）。

对阶段 2 的要求：

- 登录失败时把 CLI 的真实原因显示给用户，例如账号归属地区不受支持、网络不可达、被管理员关闭；不能只显示“未登录”。
- 账号模式启动 CLI 时要让它能连上 Google。具体方式待定：自动沿用系统代理，还是在设置里由用户填写代理。
- `agy login --status` 是本地快速检查（实测约 0.36 秒），不联网。它只说明有没有保存登录态，不说明网络是否可达。

## 附录 B：后续事项

下列事项已与用户对齐，不在阶段 1、2 内实现，按触发时机推进。第 5 到 10 行来自 2026-12-18 的查证与回归（见附录 I），第 11 行起来自 2026-12-19 的真实验证、型号查证、打包与独立回归（见附录 I、附录 J、E.13、E.14），最后 26 行来自同日主会话的核对、阶段 3 与阶段 1 补完的盘点（见附录 J.9、附录 K、附录 L）、应用内安装修复后的复盘（`test-results/agy-release-limit/report.md`、`test-results/agy-install-ux/report.md`，不入库）、阶段 3 执行中确认的跟进项（见 E.15，`test-results/phase3/report.md`，不入库）与四家 UI 对称统一开工前调研的测试工具跟进（`test-results/model-research/report.md`，不入库）；是否做、何时做以主会话与用户的对齐为准，还没对齐过的，“计划”一栏写“待定”。其中“WorkBuddy 的 effort 控件”一行补充上面“WorkBuddy 思考强度按模型门控”一行：那一行写的“API Key 模式保持静态”，实测是六档到不了请求（附录 I.4）。

| 事项 | 现状 | 计划 | 触发时机 |
| --- | --- | --- | --- |
| Claude Code 单次任务步数上限 | 已移除写死的 `maxTurns: 200`，用户已确认。它是修复“长任务达到边界后无提示停止、反而通知完成”时一并移除的（见 `session-pitfalls.md` 2026-12-16 条目）。四家均无应用层步数上限；触达上限时如实显示“已达到最大执行步数”，不再当作完成 | 做成设置项：默认不限制，可设数值；放在 Claude Code 设置页，与“自动压缩窗口”同一行式样；主进程读取后传给 SDK | 阶段 4 迁移 Claude Code 设置页时一并做；如需提前，作为独立小改动，只涉及设置页与 `claudeAgent.js` |
| 用量上限 | 无 | 优先按 token 用量而不是美元：四家通用，且与第三方渠道单价无关。SDK 的 `maxBudgetUsd` 仅 Claude 可用，其计价口径未验证 | 步数上限之后 |
| 账号额度展示 | Claude Code 已实现：订阅账号下读取 5 小时与 7 天窗口的已用百分比和重置时间，状态栏显示 5 小时窗口百分比，超过 80% 变警告色。Antigravity 有 `agy usage --json`（CLI 1.5.22 起）但未接入。WorkBuddy（CLI 2.185.0）与 Codex（CLI 0.162.0）当前命令列表没有额度命令；WorkBuddy 的账号目录里有每个模型的积分系数和限流配置，但没有剩余额度 | 作为 Metrics Presentation 公共表示层的一部分：公共展示加各家 adapter。额度只在账号模式下存在；API Key 渠道没有套餐额度，不展示，也不把请求计数当作剩余额度 | 阶段 3 |
| WorkBuddy 思考强度按模型门控 | 现为固定的六档（`minimal` 到 `max`），不随模型变化。账号目录的 `data.models[].reasoning.supportedEfforts` 因模型而异：例如 `hy4std` 只有 `high`，`minimax-m4` 是 `low` 到 `max` 五档，部分模型为空 | 是否按目录收窄可选项需要用户决定；决定前保持六档不变。若做，账号模式按目录、API Key 模式保持静态，来源记为 `model-config` | 账号模式真实验证之后 |
| WorkBuddy 主进程加闸：Key 在、地址空 | Key 非空而基址为空时主进程照常启动会话：`setEnvironmentKey` 对空地址是删掉 `CODEBUDDY_BASE_URL`，CLI 的基址落到 `https://www.codebuddy.ai/v2`，Key 被发给 CodeBuddy 官方网关。表单要求填地址，但 `providers/codebuddy.js` 的 `isIncomplete` 只在 Key 和地址都没有时为真，导入出来的“有 Key 没地址”的行算完整（附录 I.5） | 主进程加一道闸：Key 非空而基址为空时拒绝启动 WorkBuddy 会话，不把 Key 交给 CLI 自己决定发去哪 | 未排期 |
| WorkBuddy 渠道的“API 格式”选项 | 已实现：渠道表单可选 Chat Completions（默认，存量渠道不变）或 OpenAI Responses，随渠道存 `api`。六个提交：`a14a1c0` 运行时按渠道的 `api` 分流，Responses 用环境变量 `ACC_PRODUCT_CONFIG_V3` 内联型号配置，不写用户目录，Key 不进型号配置；`866b078` 地址预设按格式筛选，Responses 新增 15 条；`6c60382` 渠道表单的“API 格式”下拉；`e4c5b61` 模型列表探测认 Responses 渠道的地址；`5f5756e` Responses 渠道下输入框的推理强度可选；`bc5a091` 智谱 Responses 端点的模型列表形态。用真实 Key 经智谱 Responses 端点在应用里实测通过（附录 I.2） | 无（Anthropic Messages 不提供） | 已完成（2026-12-19） |
| WorkBuddy 的 effort 控件（API Key 模式） | 已按格式分开：Responses 渠道走型号配置并声明六档，输入框与渠道表单可选推理强度且到得了请求（5f5756e）；Chat 渠道保持控件禁用并说明“当前渠道的推理强度由模型服务端决定”（88eb705） | 无 | 已完成（2026-12-19） |
| MindCraft 模型服务对 CodeBuddy 系统提示词回 429 | CLI 经模型服务的 Chat 与 Responses 请求都能到达正确入口、鉴权通过，但模型服务的上游对 CodeBuddy 自带系统提示词里的一段文字回 429；换掉那一段之后是 504 或流不结束。至今没有拿到经 CLI 加模型服务的真实回复（附录 I.3） | 服务侧处理那一段文字触发的 429 和之后的超时；处理之前不把 OpenAI 兼容基址 `https://api.mindcraft.com.cn/antigravity/v1` 上预设 | 服务侧处理之后 |
| Codex 表单：选预设后协议不回切 | Codex 的添加 / 编辑表单里，先手动选了 chat，再选一条不带 `apiFormat` 的预设，不会切回 responses。现在 Codex 预设全部显式带协议，走预设不会再碰到；手动改过协议的仍要注意（附录 I.6） | 公共表单接入 Codex 时，选预设要同时写入协议，不沿用这个行为 | 阶段 4 换 Codex 设置页时（H.2 第 6 步） |
| WorkBuddy 账号模式已登录时的模型列表 | 账号模式已登录时模型显示“未配置”，没有列出官方型号目录（2026-12-18 回归的发现） | 按 A.2：账号模式已登录时读取 CLI 保存的官方目录并列出型号 | 账号模式的真实回归（阶段 2 退出条件） |
| Antigravity：三个不可用的型号在 MindCraft 模型服务侧加别名（型号别名） | 会话清单里的 `gemini-4-argon`、`gemini-3.7-flash`、`gemini-3.6-flash` 请求 MindCraft 模型服务时是 400 `model_not_found`，CLI 把它当成一条普通助手消息返回，应用拦不住；现在靠应用侧按渠道端点过滤（`67cb680`，附录 J.3、J.6） | MindCraft 模型服务侧给这三个型号加别名：`gemini-4-argon → gemini-4-carbon`、`gemini-3.7-flash → gemini-3.8-flash`、`gemini-3.6-flash → gemini-3.8-flash`；加完后撤掉应用侧的过滤。`gemini-3.1-pro-preview` 在这个服务上由 Flash 档（`gemini-3.8-flash-tiered`）应答，这个别名要不要改由用户定 | 待定（服务端的决定，未做） |
| `tests/acp-connection.test.cjs` 在整套运行里偶发 cancelledByParent | 已修复（2026-12-19，提交 `0beecf4`）：问题在测试自身——forced close 一条用的是不发 exit 的假 child，`close()` 只靠 unref 的定时器等待，整套运行到这一条时前面留下的 taskkill 进程已经退出、事件循环为空，node:test 在第一次 await 后就把它和后面没轮到的 taskkill 一条记为 cancelled（单独跑该文件 10 / 10，是因为那时残留进程还活着）；现在给这一条挂一个 ref 的保活句柄，修复前整套第一段 10 轮里 8 轮复现，修复后 15 轮整套 0 轮，产品模块未改 | 无 | 已完成（2026-12-19） |
| `npm test` 两段用 `&&` 串联，第一段失败时第二段不跑 | 已修复（2026-12-19，提交 `caebf71`）：`npm test` 改经 `tests/run-npm-test.cjs` 运行，两段无论各自结果都跑完，任何一段退出非 0 或没跑出汇总则整体退出非 0，末尾分别打印两段的数字；文件清单仍是 package.json 的单一来源（`test:segment1` / `test:segment2`，可单独重跑），行为由 `tests/run-npm-test.test.cjs` 守卫 | 无 | 已完成（2026-12-19） |
| `test:e2e` 的剪贴板子测试在锁屏时必然失败 | 已修复（2026-12-19，提交 `1eabc6e`）：Phase 10「右键路径锚点弹出三项菜单，复制路径写入剪贴板」开头先探测系统剪贴板能不能读（只判断可读性，内容不输出），读不到时把这一条标成 skip 并写明原因，计入 skipped、不算通过，其余 35 条照常；机器锁着时实测两遍均为 35 通过 / 1 跳过，解锁后这一条实跑通过（E.14 补记） | 无 | 已完成（2026-12-19） |
| Antigravity 输入框的推理强度在第一轮对话之前是禁用的 | 档位来自会话：新会话第一轮对话之前，推理强度控件是“请选择”、禁用（模型已有 4 项可选）；第一轮之后推理强度才可选（附录 J.7） | 待定 | 未排期 |
| Antigravity 渠道表单的“本地回环地址不使用系统代理”在地址不是回环地址时也显示 | 这个复选框默认勾选，地址为空、选了预设的真实地址 `https://api.mindcraft.com.cn/antigravity` 时都照常显示（附录 J.7） | 待定 | 未排期 |
| `ACC_PRODUCT_CONFIG_V3` 是没有正式文档的内部接口 | WorkBuddy 的 Responses 渠道靠它内联型号配置（`a14a1c0`）；只在 CodeBuddy CLI 2.185.0 上实测过，CLI 升级后可能变化（附录 C） | CLI 升级后复测 Responses 渠道：型号配置是否仍被读入、`--effort` 是否仍到得了请求 | CLI 升级后 |
| WorkBuddy 输入框里换型号不生效 | 已修复（2026-12-19）。原因有三处：共用壳在每次发送前和设置变更后把会话的型号一律对齐到渠道默认值，不看“用户显式选过”（`836cfa9`）；运行中的一轮报上来的型号会写回会话，盖掉刚选的值（`26df8a0`）；WorkBuddy 的面板状态没有存“显式选过”的标记，重开后选择丢失（`4143517`）。规则见 ui-contract §3.2：选的型号从下一次发送起生效并一直保留；新会话从渠道默认型号开始；换了渠道或换成账号模式后，新配置仍提供就保留，不提供就回到它的默认型号并清掉标记。独立复验（r5，2026-12-19，`test-results/provider-seed/regression-report-r5.md` 第 4–6 节，不入库）：在 `d3442ea` 上（与打包所用 `673e36f` 产品代码相同）按新规则的七条逐条通过，第 13 项检查项 11 / 11；八轮都是真实回复，三处来源逐轮一致——转发层记到的请求型号、CLI 命令行上的 `--model`、回合后的输入框下拉与状态栏（型号是脚本改下拉的值并触发 `change`，走的处理函数与界面选择相同）。同一次复验里，Responses 渠道显式选的推理强度在退出重开后仍在，请求体里的 `reasoning.effort` 仍是 `high`（第 14 项 4 / 4）。Antigravity 只换型号、不选档位的路径没有变：五轮与 r4 逐轮相同（`thinkingLevel` 依次是 HIGH、HIGH、HIGH、HIGH，手动选 Low 后是 LOW），r5 跑过的六项在转发层的请求汇总与 r4 逐项相同。安装包本身没有装、没有跑，复验用的是同一产品代码的源码构建 | 无 | 已完成（2026-12-19） |
| WorkBuddy 发送前的 CLI 能力探测偶发失败，会把那一条消息拦下 | 发送前应用并行跑一次 `codebuddy --version` 和 `--help`，各 5 秒超时（`packages/agent/electron/shared/cliHelpParser.js`）；探测抛错时缓存条目被删掉，下次发送重新探测。r5 补跑的那一遍（`wb-r5e`）第 2 项里出现过一次 `--help` 没成功：那条消息被拦下，气泡带“未发送”，提示条是“WorkBuddy 未能接收这条消息：Command failed: … codebuddy.cmd --help”，内部命令行直接带了出来，转发层没有请求；随后的发送正常。r4 的 4 遍和 r5 其余各次发送都没有出现，没有复现，原因按现象判断是进程启动慢或超时（r5 第 8 节） | 两点可改：提示条不带内部命令行；探测失败不丢那条消息 | 未排期 |
| 点“新对话”后不发送，历史里会留下“新对话 / 草稿”条目 | 两家都是：新建会话不发消息，左侧历史里就多一条草稿；r5 在 WorkBuddy 第 13 项多次新建会话后左侧有 5 条；重开后这些草稿不再出现（r4 起有记录，r5 第 8 节） | 待定 | 未排期 |
| WorkBuddy 的 Chat 渠道下，CLI 命令行每轮都带一个不生效的 `--effort medium` | 界面上推理强度控件禁用、写着“由模型服务端决定”，CLI 命令行上仍是 `--model <型号> --effort medium`；`medium` 是面板 profile 的默认值（`codeBuddy/panelProfile.mjs` 的 `effort.default`），这些会话从没选过档位。请求体里没有 `reasoning.effort`、`reasoning_effort`、`thinking.type`（r5 补跑的 6 次 Chat 请求，只看了这三个字段名；附录 I.4），不影响请求，只是多一个参数（r5 第 8 节） | 待定 | 未排期 |
| `terminateProcessTree` 起的 `taskkill.exe` 没有 `unref` | `packages/agent/electron/shared/acp/jsonRpcConnection.js` 的 `terminateProcessTree` 在 Windows 上用 `execFile` 起 `taskkill.exe`，返回的子进程没有 `unref`：`taskkill.exe` 卡住时，裸 Node 进程会陪它不退出；Electron 主进程不受影响。产品代码没有改。相关但没有查明的一次：CPU 压力实验里 `tests/acp-connection.test.cjs` 的测试进程存活 12 分钟不结束，没有留下进程树，之后带看门狗再压 4 轮没有复现，“`taskkill.exe` 没退出”只是未验证的猜测。Codex 传输层的 `terminateOwnedChild`（`codex/cliTransport.js`）是同一写法。来源 `test-results/gate-honesty/report.md` 第 2 节（不入库） | 待定 | 未排期 |
| 应用内“安装 / 更新 Antigravity CLI”的下载上限与总时限撑不到官方二进制下完 | 已修复（2026-12-19）。原来 `packages/agent/electron/antigravity/release.js` 把下载限制在 256 MiB（官方二进制 1.5.31 是 308,200,680 字节、1.6.1 是 325,098,784 字节）并设 15 秒总时限，两个限制由 `ebd531b` 修掉：二进制边下载边写 staging 文件、SHA-512 在流上算；上限提到 1 GiB（响应头的 Content-Length 超限先拒绝，再按累计字节截断）；超时改为等到响应头 30 秒加相邻两块数据之间空闲 60 秒，没有总时限；失败时不留 staging 文件、不碰已有的可执行文件。下载进度、取消、中英文报错由 `6c8f803`（主进程）与 `3cac7ed`（渲染端与文案）补上，契约见 architecture §3.4、ui-contract §4.4。证据：修复前用假 https 复现了两种失败（264 MiB 的响应报 `ERR_BODY_TOO_LARGE`；持续出数据但总耗时超过 15 秒的响应在 15,010 毫秒报 `ETIMEDOUT`）；release 用例 3 → 20 → 33 条（`tests/antigravity-release.test.cjs`），handler 级 16 条（`tests/antigravity-install-cli.test.cjs`），渲染端 17 条（`tests/cli-environment-install-progress.test.mjs`），三个文件都登记进 `npm test` 第一段；真实应用里在隔离 userData 下拿到进度 / 取消 / 失败三种状态的截图（真实网络下到“安装中 1% / 已下载 3.2 / 310 MiB”后取消；离线注入的两张是深色主题“安装中 54%”、浅色主题“安装中 59%”；连接重置后气泡与环境区各一行“安装失败：网络连接中断，请检查网络后重试”），真实的 `%LOCALAPPDATA%\agy` 前后逐字节一致。来源 `test-results/agy-release-limit/report.md`、`test-results/agy-install-ux/report.md`（不入库）。仍然没做的：整包真实链路验证（325,098,784 字节、SHA-512 与清单一致；当天实测链路约 0.1 MiB/s，预算内不可能）；成功落地那一步没有在真实应用里走（按约束），只由 handler 级用例在沙箱里证明 | 无 | 已完成（2026-12-19）；整包验证未做，见下面“应用内安装的整包真实链路验证没有做”一行 |
| 四家设置页的用词不一致 | 2026-12-19 主会话看 wb.7 截图得出（`test-results/wb7/wb7-blue/blue/` 下四家的设置页，不入库），与代码一致。分区标题四家都是“API 渠道”（`settings.sectionChannels`）。弹窗标题：Claude Code 是“新增配置 / 编辑配置”（`settings.addConfig` / `editConfig`，`claudeCode/components/ProviderForm.vue`），Codex、Antigravity、WorkBuddy 是“新增供应商 / 编辑供应商”（`settings.addProvider` / `editProvider`，`codeX/components/ProviderForm.vue`、`agentCommon/components/ProviderChannelForm.vue`）。删除确认：Claude Code、Codex 是“确定删除配置”，两份语言文件里都没有 `settings.confirmDeleteProvider` 这个键，用的是写死的中文（`claudeCode/components/APISetting.vue`、`codeX/components/APISetting.vue`）；Antigravity、WorkBuddy 是“确定删除渠道”（`agent.deleteChannelConfirm`，`ProviderChannelsSettings.vue`） | 待用户定用哪个词。定了之后 Antigravity / WorkBuddy 在公共表单里改（阶段 1 补完，附录 L），Claude Code / Codex 在阶段 4 切换时改 | 待定 |
| 四家渠道行的操作按钮与副文案不一致 | 按钮有两套实现：Claude Code 与 Codex 各自的渠道行是启用、编辑、复制、从本地配置覆盖、验证、删除（`claudeCode/components/APISetting.vue` 第 147–163 行、`codeX/components/APISetting.vue` 第 176–192 行）；Antigravity / WorkBuddy 走公共列表 `agentCommon/components/ProviderChannelsSettings.vue`（第 20–36 行），没有“从本地配置覆盖”，其余相同。副文案：Claude Code 显示地址（没有地址时显示“默认地址”），Codex 显示型号，公共列表显示地址——地址为空时 Antigravity 显示 Gemini 官方地址、WorkBuddy 显示型号（`rowDetail`，第 178–181 行）；界面基线给 WorkBuddy 种的地址本身带 `/chat/completions`，所以看起来是“完整地址” | 能力差异的部分保持；其余在阶段 1 补完的 M5b（`#row-actions`、`#title-actions` 插槽与 `listPolicy.rowDetail`）与阶段 4 统一（附录 L） | 待定 |
| 新建渠道时地址的占位符不一致 | 四家新建渠道的地址都是空的（草稿里 `url: ''`），没有一家预填；差别只在占位符：Claude Code 是 `https://api.mindcraft.com.cn`（`claudeCode/components/ProviderForm.vue` 第 37 行），Codex 是 `https://api.mindcraft.com.cn/v1`（`codeX/components/ProviderForm.vue` 第 39 行），Antigravity 是 `https://generativelanguage.googleapis.com`（地址留空按 Gemini 官方端点处理，`ProviderChannelForm.vue` 第 244–248 行），WorkBuddy 是 `https://api.example.com/v1`（同处） | 待定 | 待定 |
| 中文界面里的英文与写死文案 | Claude Code 输入框的运行模式下拉在中文界面显示 “Edit automatically”：三个选项写死英文（`claudeCode/components/InputToolbar.vue` 第 88–90 行）。Claude Code、Codex 模型弹窗里的档位文字写死英文（`X-High`、`XHigh`：`claudeCode/components/SelectModel.vue` 第 66–67 行、`codeX/components/SelectModel.vue` 第 78 行），`/` 弹层里同一个档位走 i18n，中文界面是“超高”。Claude 的本地命令说明写死中文（`claudeCode/composables/useSlashCommands.js` 第 5–11 行；Codex 的走 i18n），`/clear` 的提示“`/clear` 已停用。请使用新建会话或删除会话。”两家都写死中文（`claudeCode/index.vue` 第 3507 行、`codeX/index.vue` 第 910 行） | 阶段 1 补完的公共件一律走 i18n（附录 L）；阶段 4 切换时这两家跟着变，写进那次的切换说明 | 阶段 1 补完、阶段 4 |
| `ProviderChannelForm` 没有声明 `channel-defaults` prop | `ProviderChannelsSettings.vue` 第 53 行给表单传了 `:channel-defaults="channelDefaults"`，`ProviderChannelForm.vue` 的 props（第 205–240 行）里没有这一项，它落成表单根元素上的一个属性，没有代码读它。默认值本身是生效的：列表的 `addProvider()` 在打开弹窗前就把默认型号与“其他模型”写进了草稿（第 211–224 行），真实验证里新渠道弹窗的初始值就是它（附录 J.7、J.9） | 阶段 1 补完的 M5b 处理（表单与列表在这一步接 adapter，附录 L） | 阶段 1 补完的 M5b |
| 共用壳的 `@` 平铺缓存作废时机与输入框聚焦 | `agentCommon/composables/useComposerAssist.js` 的 `allFilesCache`（第 37 行）只在换项目目录（第 76–84 行）或切换平铺模式（第 115–117 行）时作废，`clearMention()`（第 106–114 行）不清它：一次会话里 Agent 新建的文件要重开项目才出现在引用列表里；Claude Code、Codex 都是弹层关闭即清缓存。另外共用壳的 `setComposerText` 直接 `el.focus()`（`CliAgentPanelShell.vue` 第 2099–2104 行），没有两家核心面板都有的“面板激活才聚焦”闸门（`codeX/index.vue` 第 275–281 行的注释写明了这条规则） | 阶段 1 补完的 M2 之后单独修（缓存的入口是 M2 给 `useComposerAssist` 加的 `mentionCachePolicy` 依赖项）：会改变 Antigravity / WorkBuddy 的行为，不改变像素（附录 L） | 阶段 1 补完的 M2 之后 |
| Claude 查询冷路径的推送把 `sessionId` 填成了 `cliSessionId` | 已修复（2026-12-19，提交 `d5a8188`）。核对属实：聚合缓存未命中时，后台聚合完的那次推送把 `sessionId` 填成了 CLI 会话 id，渲染端按应用的会话键找会话，找不到就丢（与 E.7 第 1 项对得上）。修法只动主进程的接线：新增 `findClaudeChatKeyByCliSessionId`，按渲染端登记的“会话键 → CLI 会话 id”反查，冷路径的推送改用会话键；翻译公式没动。新增 `tests/metrics-claude-query-route.test.cjs`（4 项，登记进第一段）。真实验证（隔离 HOME 与 userData，冷缓存下打开历史会话，状态栏出现该会话最后一轮的值）：修复前两个场景各 0 / 8，修复后各 8 / 8，数值相同。可见影响：修复前这次推送被丢，回合结束后状态栏停在 `sdk-result` 的定稿值；修复后被 transcript 聚合覆盖，与重开后一致——于是 Claude（经 Anthropic 兼容端点）回合结束后状态栏与页脚不相等，两者口径不同的根因在翻译层，不在阶段 3 的范围。细节见 `test-results/phase3/report.md` 第 1 步（不入库） | 无 | 已完成（2026-12-19） |
| WorkBuddy 的终值是会话累计量 | 已修复（2026-12-19，提交 `3c8a065`）。先用 CLI 2.185.0 直接录了三轮定口径：`usage_update` 的 `total.usage` 是本轮值；`result.usage` 在续聊轮次是“之前各轮加本轮”，是会话累计（与 E.3 的 resume-stream 样本一致）。修法只动翻译层的终值这一处：本轮已有 live 用量样本时，`kind: 'final'` 的样本取本轮最后一条 live 用量，不再采用 `result.usage` 的累计值。`tests/codebuddy-stream-transform.test.cjs` 11 → 17 项，新增三轮真实录制做 fixture；golden 里只有 `resume-stream` 与 `official-resume-stream` 两份的 final 变了，是修完之后重录的，原因写在提交说明里。真实验证（应用内同一会话四轮）：修复前第 2 轮的 final 是前两轮之和、第 4 轮是四轮之和；修复后四轮的 final 都等于本轮最后一条 live。细节见 `test-results/phase3/report.md` 第 2 步（不入库） | 无 | 已完成（2026-12-19） |
| Antigravity、WorkBuddy 重开后状态栏与页脚是空的 | 两家没有查询 IPC，历史读取不读用量，`session/load` 回放不产生样本（E.3、K.5 第 5 条） | 阶段 3 以空为基线（K.7 第 5 条）。恢复路径另做，是新功能：读官方 transcript，或读 Antigravity 主进程已经记下的 metrics 事件（`antigravityAgent.js` 第 163 行） | 恢复路径未排期 |
| `npm test` 会静默少跑测试文件 | `node --test a b` 只要 a 存在，b 当时解析不到就一声不响地跳过：退出码 0，汇总里只有 a 的数字，没有任何提示。`tests/run-npm-test.cjs` 只看退出码和有没有打印汇总行，不核对列出的每个文件都产出了结果。两段都是一次 `node --test` 带一百多个文件，多会话共享工作区时文件可能瞬时读不到，门禁就会少跑而无人察觉。来源 `test-results/agy-install-ux/report.md` 第 3.3 节的实验（不入库；在 `cli-environment-setting` 后面带一个不存在的文件名，结果仍是 `# tests 2 # pass 2`）。同一次还遇到 5 轮合并运行里 runner 没有执行渲染端的测试文件、汇总写 55 / 55 且没有任何报错，之后 21 轮没有复现，原因没有查清 | 修复中：另一个会话在修（运行前核对文件存在且非空，运行后核对每个文件都有结果），结果以它的提交为准 | 修复中 |
| 应用内安装的落地位置与设置里手动指定的路径脱节 | `installAntigravityCli` 的 `executablePath` 缺省是主进程环境变量下的 `%LOCALAPPDATA%\agy\bin\agy.exe`，handler 调用它时不传这个参数；`SET_EXECUTABLE_PATH` 只写 `antigravityExecutablePath` 配置（检测与运行时用）。所以应用内安装固定写官方默认位置，与设置里手动指定的路径无关，装完之后应用继续用手动指定的那一个。既有行为，不是 `ebd531b`、`6c8f803` 引入的（`test-results/agy-install-ux/report.md` 第 2 节末，不入库；architecture §3.4） | 待定：是否把配置的可执行文件路径作为落地位置，或装完之后提示 | 待定 |
| 安装失败的原因只留在当时活着的设置实例里 | 失败文案存在环境区组件的本地状态，经结束事件也能带到同一窗口里别的设置实例，但不跨实例持久：关掉设置页再打开就看不到了（`3cac7ed` 的已知范围，`test-results/agy-install-ux/report.md` 第 6 节，不入库） | 可以在主进程留最近一次失败，随环境检测带出来 | 待定 |
| 应用内安装的下载与落地还有四处可改进 | 断点续传：官方对象支持 Range（`Accept-Ranges: bytes`，HEAD 实测），配合清理旧的 staging 文件可以续传。落地：校验通过后用 `copyFile` 直接覆盖目标，不是原子替换，复制阶段中途失败（例如磁盘满）可能留下不完整的目标，这一点没有实测。清单的 `version` 没有做字符白名单就进了 staging 文件名。staging 目录里以前崩溃留下的半截文件不会被清理（文件名带 pid，不冲突，但一直占着空间）。都是既有行为，取消与失败现在会删掉自己那一份（`test-results/agy-release-limit/report.md` 第 10 节，不入库） | 待定 | 待定 |
| 安装中的按钮与进度条的两处视觉问题 | 安装中的按钮沿用既有的禁用态（不透明度 0.45）：浅色主题下“安装中 59%”对比度偏低；进度条的轨道在默认深色主题下几乎看不见，1% 时像一段孤立的短线（主会话看 `test-results/agy-install-ux/shots/` 的截图得出，不入库） | 属视觉打磨，下一个包之前处理 | 下一个包之前 |
| 应用内安装的整包真实链路验证没有做 | “整包 325,098,784 字节、SHA-512 与清单一致”目前只由假流用例证明（`tests/antigravity-release.test.cjs` 的 264 MiB 用例）。两次真实验证都没有走完：`ebd531b` 之后用真实 `https` 对官方地址跑修复后的安装函数，17 分钟下到 154.8 MiB、中途掉到约 68 KB/s，主动中止；`3cac7ed` 之后实测约 0.1 MiB/s，15 分钟预算内不可能（`test-results/agy-release-limit/report.md` 第 9 节、`test-results/agy-install-ux/report.md` 第 6 节，不入库） | 网络好的时候跑 `node test-results/agy-release-limit/real-download.cjs`（可执行文件路径与 staging 都在临时目录，跑完删除，不碰真实的 `%LOCALAPPDATA%\agy`） | 网络好的时候 |
| 临时目录里留着一份应用数据库的副本 | `%LOCALAPPDATA%\Temp\mindcraft-db-live-c0A6Ct`（2026-12-19 13:52:04 创建）是读渠道 Key 时复制出来的数据库副本，含真实 Key；推测是某个会话在复制与删除之间被中途结束留下的（`test-results/agy-install-ux/report.md` 第 6 节，不入库）。这里只作记录，没有动它 | 归属由主会话确认后清理 | 待主会话确认 |
| Claude 状态栏与页脚口径不同 | 状态栏是 transcript 聚合（查询路径），页脚是 `sdk-result` 定稿的快照（主进程写进 result 消息的 `msg._turnTokens`，不带 `costUsd`）；同一轮两者数值不同（第 1 步修好查询冷路径的推送 `d5a8188` 后，回合结束后状态栏被 transcript 聚合覆盖，差异仍在）。重开后两者都变成 transcript 聚合。根因在翻译层/渠道，不在阶段 3 的表示层接线（E.15；`test-results/phase3/report.md` 第 3、4 步，不入库） | 本阶段不修，作为基线记入页脚 golden（第 4 步）；后续再对齐两处口径 | 待定 |
| Claude 回合结束后状态栏型号消失、重开后又出现 | 回合结束后状态栏的型号一段消失，重开应用打开历史会话后又出现（现状，E.15） | 本阶段保持现状、作为基线进 golden；后续处理 | 待定 |
| WorkBuddy 刚激活后前三次发送被拒 | 新激活 WorkBuddy 渠道后前几次发送被拒（`codebuddy.cmd --help` 能力探测失败的既有问题，与上面“发送前的 CLI 能力探测偶发失败”同一现象）：前三次被拦下，第 4 次变成“未发送”行，0 条载荷；`step4` 录制遇到，换 DeepSeek Flash 渠道后的 `step4b` 与第 5 步 `home5` 都没再出现（E.15） | 既有问题，本阶段不修；连同提示不带内部命令行、探测失败不丢消息一起处理 | 未排期 |
| WorkBuddy、Antigravity 的 `source` / `scope` 停在第一条数值相同的载荷上 | 等效判定不比较 `source` / `scope` 时，状态栏保留的这两个字段停在第一条数值相同的载荷上（例如同一轮 `usage_update` 与 `prompt_result` 数值相同，先到的留下）；`_runId` 不进等效判定 | 保持现状（不进等效判定），后续处理 | 待定 |
| 行尾换行隐患（`core.autocrlf=true`、仓库没有 `.gitattributes`） | 仓库没有 `.gitattributes`，开发机的 Git 配置 `core.autocrlf=true`：文本文件提交/检出时行尾会被转换，容易产生整文件差异或混合行尾（阶段 3 的 `fixtures-lock.json`、`expected/*.json` 等每次写文件都提示 LF 将变 CRLF；E.15） | 本阶段不新增 `.gitattributes`；后续统一行尾策略 | 待定 |
| Codex 回合结束后时长先归零再恢复 | 回合结束后状态栏的时长先闪成 0 再恢复成该轮时长；显式的 0 按 K.7 第 1 条原样写入（E.15） | 保持现状（K.7 第 1 条）；后续处理 | 待定 |
| Claude、Codex 第 2 轮运行中先显示上一轮数值 | 同一会话第 2 轮运行中，面板自己的查询把上一轮聚合并进新回合，状态栏先显示上一轮的数值再被本轮 live 值替换；根因在查询路径，不在阶段 3 的表示层接线（E.15） | 本阶段不修；后续在查询路径处理 | 待定 |
| Antigravity Home 同日 transcript 被重复累加 | 一轮会话在 `~/.gemini/antigravity-cli/brain/<会话>/.system_generated/logs/` 下同时写内容相同的 `transcript.jsonl` 与 `transcript_full.jsonl`，另有 `logs/chunks/**` 副本；`homeMetrics.js` 的 `walkDir(root, depth 3)` 把 `logs` 下两份各扫一遍，Home 当日汇总与 `sessionCount` 都是两倍（`ag-home5`：单份 14493 / 1249 / 9473，`getTodayStats().antigravity` 是 28986 / 2498 / 18946、`sessionCount 2`；E.15）。既有行为，不是阶段 3 引入 | 修它要改 `homeMetrics.js` 的扫描或 Antigravity 目录约定，超出 K.3.3“不改产品代码”；待定 | 待定 |
| 阶段 3 的录制脚本绕过界面激活渠道，截图里 WorkBuddy 的模型控件显示“未配置” | 不是产品 bug（`test-results/model-research/report.md` 第 3 节，不入库）。阶段 3 真实一轮的录制脚本（`test-results/phase3/record-payloads.cjs`）直接调 `window.electronAPI.codebuddyActivateProvider` 写库，没有派发 `mindcraft-provider-activated` 事件，渲染端的 `providerDefaults` 停在首次挂载时的空快照（`hasApiKey: false`、`model: ''`），所以 `test-results/acceptance-p3/side-by-side/10-real-turn-done.png` 右下格的模型下拉显示“未配置”而状态栏 / 页脚是 `deepseek-flash` 且有用量；真实 UI 路径（`ProviderChannelsSettings.persist()` → `emit('changed')` → `emit('providerActivated')` → `SharedSettings.notifyProviderActivated()` → `mindcraft-provider-activated`）正常，主进程发送时自己从 DB 读渠道 | 测试工具跟进：录制脚本在激活成功后派发 `mindcraft-provider-activated` 事件，或改走设置页的激活路径；不列产品问题，不据此改产品逻辑 | 待定 |

| 四家 UI 对称统一（E.16）后续：壳缺 provider 专属 `scanSessions` / `getSession` / `agentQuery` / `onAgentMetrics` 桥 | `CliAgentPanelShell` 的 `invoke/listen` 只按 `profile.ipc` 查 `window.electronAPI`，没有可注入的 invoke/listen 钩子；contextBridge 的 `electronAPI` frozen，Claude 与 Codex 的 `shellAdapters.mjs` 只能把 `*Shell*` 桥临时以非枚举属性挂到 `electronAPI` 的原型（Electron 下即 `Object.prototype`），卸载时按值删除（已实测卸载干净） | **D 阶段必须替换**：公共壳/profile 提供 `ipc` 桥工厂或原生 provider 专属 IPC 声明后移除该 workaround | 下一阶段（D 阶段） |
| 四家 UI 对称统一（E.16）后续：壳 `onAgentEvent` 无诊断上报 | 公共壳只做 `shouldPlayNotificationSound + playDoneSound`，没有 Claude 私有面板的 `soundDiagnostic / logSoundGate` 诊断；Codex/Claude 侧无法在不重复播放的前提下补 | 壳统一补诊断上报 | 待排期 |
| 四家 UI 对称统一（E.16）后续：`resolveEffortOptions` 的 `supportsOption` 读写不一致 | `cliAgentPanelProfile.mjs` 的 `resolveEffortOptions` 对 `cli-version` 读的是 `runtime.supportsOption`，不是契约 §1.1 写的 `profile.effort.supportsOption`；Codex 在 `getEffortRuntime()` 额外返回 `supportsOption` 绕过 | 统一 profile.effort.supportsOption 与 runtime 约定（并同步契约 / 测试） | 待排期 |
| 四家 UI 对称统一（E.16）后续：`buildCodexActiveModelSet` 只扫前 3 个 `alternativeModels` 与兜底模型 | `packages/agent/shared/providerModelGuard.mjs` 仍把三条内置兜底模型视为已知，且只扫描前 3 个 `alternativeModels`；UI 已不显示兜底，若渠道声明超过 3 个其他模型，主进程 guard 对第 4 个及之后可能视为未知并回退主模型（本波未改共享文件） | 改为扫描完整 `models` 并移除兜底模型基线 | 待排期 |
| 四家 UI 对称统一（E.16）后续：`ProviderChannelsSettings` adapter 方法名 `cleanProvider` vs 契约 `clean` / 旧 `kind` 兼容 shim | 公共件实际调用 `adapter.cleanProvider`（契约 §2.8 表格写 `clean`），四家 adapter 同时提供两者；`ProviderChannelsSettings.vue` 仍保留 `legacyKind === 'antigravity'/legacyKind === 'codebuddy'` 的旧调用方分支、`legacyRead/Write/RunModeOptions/PermissionOptions` 与 `props.kind`（C-agy/C-wb 已不传 `kind`），公共件里仍有 provider 名字面量 | 统一方法名契约，删除旧 shim 与 provider 名分支，并同步 `provider-channel-settings-ui.test.mjs` / `agent-channel-form-model.test.mjs` 对应段落 | 待排期 |
| 四家 UI 对称统一（E.16）后续：壳 `handleProviderActivated` 对未锁定会话一律应用默认选择 | 共用壳没有 provider 级 eligibility hook，激活渠道后对全部未锁定会话调用 `applyCliAgentDefaultSelections`；Codex 旧语义只同步草稿/未开始会话（`shouldApplyCodexProviderDefaultsToChat`） | 评估是否给 profile 增加会话同步范围声明并恢复 Codex 旧语义（或确认新语义） | 待主会话/用户确认 |
| 四家 UI 对称统一（E.16）后续：`codex-apply-patch-preview` 基线失败 2 例 | `tests/codex-apply-patch-preview.test.mjs`（`useCodexAgentStream` apply_patch preview 用例）在 C-cx 之前即失败，非本波引入；该文件未登记进门禁 | 单独排查修复后再纳入门禁 | 未排期 |
| 四家 UI 对称统一（E.16）后续：录制脚本未派发 `mindcraft-provider-activated` | 阶段 3 录制脚本直接调 `codebuddyActivateProvider` 写库、未派发事件（本附录上一行）；E.16 的截图/复验脚本仍依赖同一测试工具路径 | 录制 / 截图脚本在激活成功后派发 `mindcraft-provider-activated`，或改走设置页激活路径 | 待排期 |
| 四家 UI 对称统一（E.16）后续：语言包缺失键 | Claude profile 引用但语言包缺失：`agent.claudeAutoCompactDesc`、`agent.claudeHistoryTailOnly`、`agent.claudeHistoryLoadFailed`、`agent.claudePersistFailed`、`agent.claudeDeleteFailed`、`agent.claudeQueuedWithAttachments`、`agent.claudeQueued`、`agent.claudeBusy`、`agent.claudeSendRejected`、`agent.claudeExecError`、`agent.claudeCommand`、`settings.fablePlaceholder`、`settings.tierFable`（`ChannelTierMapping` 对缺失占位已用 `te()` 回退）；Codex profile 引用但缺失：`agent.codexHistoryTailOnly`、`agent.codexHistoryLoadFailed`、`agent.codexPersistFailed`、`agent.codexDeleteFailed`、`agent.codexQueuedWithAttachments`、`agent.codexSendRejected`、`agent.codexExecError`。补齐前相关错误/提示显示原始 key | 由语言包 owner 一次补齐中英文并保持扁平键集合一致（`tests/codebuddy-i18n.test.mjs`） | 下一个包之前 |
| 四家 UI 对称统一（E.16）后续：Claude 公共壳功能缺口 | 壳硬编码公共 `MessageList/MessageItem`（无 messageItemComponent 注入点，Claude 临时改 `MessageList.props.messageItemComponent.default` 注入，卸载恢复）；壳无 metrics 查询 IPC、无历史 load-more / 裁剪提示分页路径；状态栏 `:compacting="false"` 固定；`ManagePlugins/ManageSkills` ref 未暴露给 `commands.dispatch`（Claude/Codex 在 `#dialogs` 另挂实例）；`firstUseCheck` 独立窗口无 openSettings fallback；壳无 composer 非图片文件内容发送能力 | 公共壳增可注入点 / 查询 IPC / 分页能力 / 管理实例 ref 暴露后移除各家绕过 | 待排期 |
| 四家 UI 对称统一（E.16）后续：WorkBuddy 上下文环仍无数据 | CLI 原始 `result` 事件带 `_meta['codebuddy.ai/contextUsed']` 与 `modelUsage[model].contextWindow`，但主进程 `codebuddy/streamTransform.js` 的 `onMetrics` / `AGENT_METRICS` 未转发 `contextUsage/contextWindow`；`codebuddyMetricsAdapter.mapPayload` 被 `metrics-snapshot.test.mjs` 锁为 `null` | 主进程 metrics 映射层补 `contextUsed → contextUsage`、`contextWindow → contextWindow` 后自动显示（无数据时不显示） | 待排期 |
| 四家 UI 对称统一（E.16）后续：Antigravity 页脚 `durationMs` 缺口 | `turn-duration` 与 `prompt_result` 分开到达，公共 `finalRank` 只在 `prompt_result` / `usage_update` 判终值；状态栏用时已显示，页脚六字段的 `durationMs` 仍取决于 `prompt_result` 是否带时长（当前不带） | 主进程在 prompt_result 回合终值样本补时长，或在公共页脚安全合并 turn-duration | 待排期 |
| 四家 UI 对称统一（E.16）后续：公共样式 / 账号区小缺口 | `UsageMethodSection` 缺 `.theme-options--lead` 样式（AGY 在 APISetting 用 `:deep()` 绕过）；`AccountLoginSection` 动作固定为 3 个（打开授权页 / 复制链接 / 在系统浏览器中打开），AGY 旧 UI 仅 2 个、当前把 open 与 open-system 同绑；WB 账号登录 IPC 仍直接写 `window.electronAPI.codebuddy*` 桥名；公共 profile 校验未强制 `settings.accountLogin.enabled` 时 `usageMethod.defaultAuthMode==='account'` | 样式收口到公共件；按需提供动作显示条件 prop/slot；账号 IPC 收敛走 profile 逻辑键；补 profile 校验或文档说明 | 待排期 |
| 四家 UI 对称统一（E.16）后续：仍被测试当源码读取的旧私有文件 | 以下 7 个旧文件已无生产引用，但被测试直接读取 / import，按 D1 规则未删除：`claudeCode/components/{SelectModel,SlashPopup,ProviderForm}.vue`、`claudeCode/composables/useSlashCommands.js`（`claude-reasoning-effort` / `claude-settings-boundary` / `claude-slash-model-state`）；`codeX/components/{SelectModel,SlashPopup,ProviderForm}.vue`（`codex-reasoning-effort`） | 把这些测试断言迁到新 `ChannelTierMapping` / `ClaudeChannelFields` / `CodexChannelFields` / `panelProfile` / 公共 `ModelPalette` 后再删除旧文件 | 待排期 |
| 四家 UI 对称统一（E.16）后续：E.15 基线有意变化说明 | `e28b544` 重录 WorkBuddy 终值样本与页脚 golden：终值 15 处新增真实 `durationMs`（原 0），页脚派生记录 `sample.durationMs` / `turnTokens.durationMs` 同步（其余字段零变化）；`fbc3fa6` / `5bac172` 仅更新 status-bar golden 的 `panel` 元数据为 `CliAgentPanelShell.vue`（steps 未变）；`fixtures-lock.json` 未变 | 无（已记录原因与提交号） | 已完成（2026-12-19） |
账号额度的既有证据在历史方案 `docs/archive/antigravity-provider-plan.md`：R9、B5 记录 API Key 模式下 `agy usage` 与登录态耦合、不可假定可查；B3 记录已登录与过期状态未验证；B10 记录订阅账号下的真实输出未测。

## 附录 C：待验证事项

以下各项在历史调研或本轮均已标记为未验证，不要当作已知结论引用。

- `agy usage` 在已登录账号下的真实输出，以及未登录时的退出码和是否会触发登录流程（需要在已登录账号的机器上验证）。
- `agy login --status` 在登录态过期时的表现。过期时发起读取会触发登录输出，传输层会终止进程并标记该配置，直到重新登录成功。
- Antigravity 账号模式下的临时会话读取：模型数量与内容是否与 API Key 模式一致，登录态过期时读取的表现，以及清理命令在真实账号下的行为（已证明不依赖登录态，未在真实账号下运行）。当前受阻：需要归属在支持名单内的个人账号（见 A.4）。
- agy 每次被强制结束进程树后，`crashes/` 下是否都会留下一个 0 字节日志。隔离实测的每次运行都留下一个，来源未查。
- agy 不带代理环境变量时能否连通 Google。对程序文件的检查指向不能（见 A.4）；需要用可登录的账号，在带与不带代理环境变量的情况下各读一次做对照。
- `maxTurns` 不传时的实际表现（未用真实长任务验证；SDK 类型定义中它是可选项，未写默认值）。
- SDK `maxBudgetUsd` 的计价口径，以及它与第三方渠道实际价格的关系。
- Codex 是否能通过其他接口读取订阅额度。
- WorkBuddy 账号目录的刷新时机（CLI 启动时刷新，还是按时间间隔），以及登录过期后条目是否保留。
- WorkBuddy 账号目录里的 18 个模型对当前账号是否全部可用。目录里有限流配置和促销信息，尚未逐一实测。
- Codex CLI 版本基线不一致：本机是 `codex-cli 0.162.0`，`docs/provider-runtime-dependency-policy.md` 的测试基线写的是 0.144.5。尚未处理，需要确认按哪个版本验收，再更新依赖政策。
- 针对已被否决的 `1.4.9-wb.3` 安装包，通用冒烟 `tests/e2e/smoke-boot` 有 4 项未通过（终端提示符就绪与回显、预览截图、剪贴板），与 Provider UI 无关，尚未闭环。证据见 `docs/archive/codehub-auth-provider-remediation.md`。
- MindCraft 模型服务为什么对 CodeBuddy 自带系统提示词里的那一段文字回 429（上游的安全策略，还是服务自己的规则），以及绕开之后的 504 和流不结束。本机只能定位到“哪一段文字触发”；经 CLI 加模型服务的真实回复至今没有拿到（附录 I.3）。
- GLM 的 Chat 接口是否理会 `reasoning_effort`：带了 `reasoning_effort: "high"` 回复正常且有推理，没有对比不同取值的输出差异（附录 I.4）。
- Chat 格式下的思考开关声明（`supportsReasoning`、`compat.thinkingFormat`）只对 `models.json` 条目做过；`ACC_PRODUCT_CONFIG_V3` 注入的 Chat 型号没有测（附录 I.4）。
- `ACC_PRODUCT_CONFIG_V3` 的稳定性：只在 2.185.0 上实测过，没有正式文档（CHANGELOG 2.105.0 提到过“`ACC_PRODUCT_CONFIG_V3` 注入的模型”）；2.191.3 的包里对 V1、V2 带型号的情况加了报错，V3 没有运行验证。
- CodeBuddy CLI 2.191.3 没有运行，只做了静态核对（附录 I.1）。
- WorkBuddy 桌面版用的 `codebuddy-lite-wb.mjs` 没有动态测；应用走的是 `codebuddy -p`，即 headless 包。静态上它同样只有两种格式。
- `models.json` 条目里的 `maxInputTokens`、`supportsImages`、`relatedModels` 等字段没有逐一验证。
- “导入会产生有 Key 没地址的 WorkBuddy 渠道”是读代码得出的（附录 I.5 第 2 条），没有实际构造导入来验证。
- MiniMax 的旧域名 `api.minimaxi.com` 目前仍在线、行为与新域名相同，以后会不会停用没有官方说法（附录 I.6）。
- Codex 的 chat 格式预设依赖应用内的协议转换代理（本机 Codex CLI 0.162.0 只认 Responses），没有逐条实测代理（附录 I.6）。

## 附录 D：服务条款提示（2026-12-17 查阅）

[Antigravity 官方 FAQ](https://antigravity.google/docs/faq) 对第三方软件的说法，要点如下：

- 不允许把 Antigravity 的额度或凭据直接用于官方运行时之外的第三方软件；不允许修改或绕过运行时，或把它当作裸模型代理供外部的代理循环、推理后端使用；不允许在多个用户之间共享、汇集或转售额度。违规可能被暂停 Antigravity 访问权限。
- 通过官方支持的接口运行未经修改的 Antigravity 是允许的，包括用第三方 UI 包装它（FAQ 举例 Agent Client Protocol），以及以 headless 方式调用 CLI。

对本项目的含义：

- 账号模式通过 ACP 驱动官方 CLI，属于允许的方式。
- 按历史调研的描述，现用的内部账号反代是把订阅账号包装成模型端点，供多个渠道使用，与上面列出的不允许形态一致。是否继续用于开发和测试，需要用户决定。

## 附录 E：阶段 0 记录（2026-12-17）

> 执行会话：codehub扩展开发2。范围见第 4 节“阶段 0”。E.1–E.7、E.9 是阶段 0 的交付记录；E.8 是用户在阶段 0 执行中途追加的界面改造，不在原定“不动产品代码”的范围内，单独列出；E.10、E.11 是收尾：需要用户知悉的事项与打包记录。

### E.1 门禁起点

| 门禁 | 工作区（阶段 0 起点） | HEAD `d1622d4`（干净 worktree） |
| --- | --- | --- |
| `npm test` 第 1 段 | 1379 项：1374 通过 / 4 失败 / 1 跳过 | 1319 项：1317 通过 / 1 失败 / 1 跳过 |
| `npm test` 第 2 段 | 500 / 500（`&&` 在第 1 段失败处短路，单独运行所得） | 500 / 500 |
| `npm run test:contract` | 1534 / 1534 | 1510 / 1510 |
| `npm run build` | 通过 | — |
| `npm run test:e2e` | 36 / 36（开发态） | — |

工作区 4 项失败的来源。都是未提交的半成品，属于附录 A.3 清单；阶段 0 不修这些文件，也不改测试：

- `tests/cli-agent-composer-fallback.test.mjs` 395 / 397 / 401：`panelCapabilities is not defined`。来源文件：`packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue`。
- `tests/provider-channel-settings-ui.test.mjs` 1211：测试要求 `ProviderChannelsSettings.vue` 含 `function openNew(`、`draft.hasApiKey`、`type="password"`；当前源码已改为 `addProvider()`、`draftHadApiKey`，密码输入移到了 `ProviderChannelForm.vue`。来源文件：`ProviderChannelsSettings.vue`、`ProviderChannelForm.vue`、`antigravity/components/APISetting.vue`、`codeBuddy/components/APISetting.vue`。

提交前的处理（2026-12-17 晚）：这 4 项已清零，`npm test` 整条链路恢复通过。没有为了测试改产品代码——`panelCapabilities` 在组件里本来就有定义，失败的是两份测试还在按 wb.3 的契约断言：`cli-agent-composer-fallback.test.mjs` 期望写死的静态兜底模型和单项的 `configured: [providerDefaults.value.model`，求值壳代码片段时也没有提供后来新增的 `panelCapabilities`；`provider-channel-settings-ui.test.mjs` 期望已被重写掉的 `openNew`、`draft.hasApiKey` 和列表里的 `type="password"`。两份测试现在按现行契约（A.1、ui-contract 3.2）断言：拿不到模型时保留控件并说明原因，不伪造静态模型；配置的模型既是显示值也是请求值；渠道列表只知道“这一行是否已存有 Key”，密码输入在公共表单里默认掩码。

HEAD 上的 1 项失败是 `tests/acp-connection.test.cjs:183`（期望 `ACP_CONNECTION_CLOSED`，得到 `ACP_REQUEST_TIMEOUT`），3 次 worktree 运行失败 2 次；在主工作区连续 12 次通过。按偶发记录，未处理。

HEAD 是 wb.1 时期的代码（`package.json` 版本 `1.4.9-wb.1`）；`1.4.9-wb.3` 安装包构建自当时未提交的工作区。Claude Code / Codex 的源码文件都早于 wb.3 的构建时间，所以这两家在源码层面 wb.3 ≡ 工作区；Antigravity / WorkBuddy 的面板源码在打包之后又改过（见 E.4 的跨产物对照）。门禁日志在 `test-results/phase0-baseline/`（已被 gitignore）。

### E.2 新增的行为基线测试

`package.json` 未改。`tests/metrics-baseline.test.cjs` 的文件名匹配契约集的 `metrics.*\.test\.(mjs|cjs)$` 模式，所以已经被 `npm run test:contract` 选中（起点 1534 项，之后 1541 项，多出的正是它的 7 项——对照两次运行的用例名确认过）。`tests/provider-handlers-characterization.test.cjs` 不在任何门禁的选择范围里，需要单独运行：`node --test tests/provider-handlers-characterization.test.cjs`。两个文件的内容：

- `tests/metrics-baseline.test.cjs`（7 项，见 E.3）。
- `node --test tests/provider-handlers-characterization.test.cjs`（10 项）。通过桩替换 `electron` 与 `electron-conf`，从生产入口 `registerAgentIPCs` 挂上真实的 handler，把 Claude Code / Codex 的 `GET_PROVIDERS` / `SET_PROVIDERS` / `ACTIVATE_PROVIDER` 现在的行为固定下来，包括与 4.2 目标不一致的地方：
  - 没有渠道时两家 `GET_PROVIDERS` 都返回 `null`；有渠道时 key 以明文回传渲染端（Antigravity / WorkBuddy 走 `publicPayload` 脱敏，两家核心 Agent 没有）。
  - Claude：`SET_PROVIDERS` 不能改变使用中的渠道（必须走 `ACTIVATE`，否则返回 `Active provider changes require activation`）；编辑时 key 留空保留原秘密；激活会把 `model`、`effortLevel` 与 `env` 写进官方 `~/.claude/settings.json`。
  - Codex：`SET_PROVIDERS` 是整表直写，可以直接改变使用中的渠道；key 留空会被存成空串；不会生成 `~/.codex/config.toml`。

  这两点差异（谁能改变使用中的渠道、留空的 key 是否保留秘密）是第 3 节“Provider CRUD 改语义命令”这一高风险项的直接输入。

### E.3 Metrics 不可变基线

- 样本：`tests/fixtures/{claude,codex,antigravity,codebuddy}/`。Claude Code 与 Codex 此前没有任何外部样本文件，数值内联在契约测试里；现已落成文件（`usage-samples.json`、`transcript-baseline.jsonl`、`token-count-samples.json`、`rollout-baseline.jsonl`，各目录有 README 说明来源）。
- 内容锁：`tests/baseline/metrics/fixtures-lock.json`，37 个样本文件的 sha256 与来源分类（31 个真实录制、4 个内联数值样本、2 个合成会话）。
- 预期快照：`tests/baseline/metrics/expected/{claude,codex,workbuddy,antigravity}.json`，是各家翻译层对全部样本的输出。
- 有意更新：`UPDATE_METRICS_BASELINE=1 node --test tests/metrics-baseline.test.cjs`，并在提交说明里写明原因。

快照固定的是现在的行为，包括看起来不对的地方：

- WorkBuddy：`resume-stream` 样本的阶段 / 快照值（23467 / 71 / 23296）与终态值（46858 / 111 / 46592）来自 `result.usage` 的会话累计量，恰好是前者的 2 倍。
- Antigravity：每一轮会发出两条相同的 `turn-final`（`usage_update` 与 `prompt_result` 各一条）；`session/load` 回放不产生任何 Metrics 样本。
- Codex：基线 rollout 的 live 指标为输入 300 / 输出 90 / 缓存 800，上下文 1190 / 272000。
- Claude：基线终态为 1772 / 124 / 2724 / 1500；两条合成会话的 Home 当日汇总之和为输入 2172 / 输出 274 / 缓存 3524，与真实首页显示的 2.2K / 274 / 3.5K 对账一致。

基线在加载翻译层之前把主目录指向空目录：Claude 的上下文窗口分母会读取真实 `~/.claude/settings.json` 的 `autoCompactWindow`，否则结果依赖开发机的个人设置。已验证在 UTC、America/New_York、Asia/Tokyo 三个时区下输出一致。

另有 5 个已有的 Metrics 测试不在任何门禁的选择范围里：`persisted-metrics`、`turn-tokens-attachment`、`statusbar-dirty-panel-state`、`claude-runtime-state`、`codex-runtime-state`。未处理，记录在此。

### E.4 界面基线

工具 `tests/e2e/capture-ui-baseline.cjs`（`capture` / `compare`），资产在 `tests/baseline/codehub-ui/`（清单与对照报告）和 `docs/local/baseline/phase0-ui/`（截图，本地证据目录）；采集条件、状态清单与读法见该目录的 README。要点：

- 每个主题 47 张（共享 3、Claude Code 13、Codex 13、Antigravity 9、WorkBuddy 9），暗色 + 亮色共 94 张。Electron 36.9.2，视口 1220×916，DPR 2，zh-CN。
- 每个主题独立启动，用户数据目录与 HOME 都在每次重建的沙箱里，渠道凭据全部是占位字符串。
- 可重复性靠四项只影响显示的处理（隐藏光标、固定侧栏时间文本、把指针移出界面、删除钩子写入的 settings.json）和“画面新鲜”的正向证明。被遮挡窗口的 `capturePage()` 会返回旧画面——实测 DOM 已切换 700ms 后连拍两次仍是上一张图——所以不能只靠“连拍到稳定”。
- 可重复性结果（最终版工具）：开发态两次独立采集 94 张里 92 张逐字节相同；打包 wb.3 暗色 47 张逐字节相同。两处不同都是异步状态的时机：设置弹层首次打开时拍到了“检测中…”（已加等待，之后与 wb.3 一致），以及 WorkBuddy 登录状态里的一个内部值到得晚（见 E.7）。
- 跨产物对照：开发态对打包 wb.3，Claude Code 26 张、Codex 26 张、共享 6 张全部一致；Antigravity 18 张、WorkBuddy 18 张全部不同。差异全部对应 A.3 清单里的文件。
- 界面改造（E.8）之后，同一工作区的对照基准改为 `wt-after`（暗色 + 亮色 94 张）；`compare-wt-before-vs-after.json` 是改造前后的逐张对照。
- 打包 `1.4.9-wb.4` 对 `wt-after`：94 张里 92 张逐字节一致，Antigravity、WorkBuddy 也是；不同的是两种主题的首页，只差版本号（见 E.11）。

### E.5 §2.2 行为基线：Claude Code / Codex 的覆盖

| §2.2 行 | Claude Code | Codex | 阶段 0 补充 | 仍缺（按优先级） |
| --- | --- | --- | --- | --- |
| 已有会话打开、连续多轮、中断、续聊 | 部分 | 部分 | 界面基线：历史会话打开（含 E.7 的状态栏竞态） | 真实 CLI 的多轮 / 中断 / 续聊 |
| 新建会话、图片、工具卡、权限、运行模式 | 部分 | 部分 | 界面基线：新建、工具卡、运行模式控件 | 图片链路；Codex 运行模式链路；权限往返（handler 级） |
| 模型与 reasoning 显式选择、默认值、重开恢复 | 部分 | 部分 | 界面基线：模型面板（配置前 / 配置后） | 重开恢复 |
| 多渠道添加、编辑、复制、启用、秘密保留 | 部分 | 部分 | handler 行为基线（E.2） | 渲染端增删改启用的完整往返 |
| Metrics live / final、历史恢复、context、Home | 充分 | 充分 | 不可变基线（E.3） | 5 个测试不在门禁内 |
| 官方 transcript、session binding、删除后不复活 | 部分 | 充分 | — | 删除后不复活 |
| 真实打包应用中的启动和发送 | 部分 | 部分 | 打包 wb.3 的界面基线 | 真实发送（待附录 D 的渠道决定） |

### E.6 manifest 现状与目标差距

- 没有任何一家的 manifest 有严格 schema；`effort.source` 的实际枚举是 `{ none, static, cli-version, acp-runtime }`，与 `architecture.md` 第 5 节的写法不一致。
- `orchestration.*` 键仍在使用；`homeMetrics`、`importExport`、`sessionRegistry` 的钩子按“是否存在”激活。
- Claude Code / Codex 没有面板 profile；T2 脚本按 `components/codex` 推导目录，实际目录是 `codeX`，依赖文件系统不区分大小写。
- “新 manifest 字段只增加声明，不改变运行时”一条**未执行**：阶段 0 不动产品代码，字段留到阶段 1 随公共组件一起声明。

### E.7 阶段 0 发现的产品问题

记录的是发现时的状态。第 3、4、5、6 项和第 2 项的文案部分已在 E.8 的界面改造里修复，其余未动。

1. **Claude 打开历史会话时状态栏指标可能一直不出现。** `refreshMetricsForChat`（`claudeCode/index.vue`）对 `switch-chat` 发起一次不等待的查询；主进程聚合缓存未命中时立即回 `null`，后台聚合完再经 `AGENT_METRICS` 推送。实测推送在点击后约 30ms 就带着正确数值到达渲染端，但状态栏没有显示，20 秒内也不再出现；再点一次会话约 130ms 后恢复。成功的那些次约 130–175ms 出现且期间没有推送（查询直接命中缓存）。出现比例随时机变化（单面板采集 7 次里 2 次，双面板采集 3 次里 3 次）。延迟 3 秒再点开仍会出现，“扫描替换了会话对象”的推测已被否定，确切原因未定位。界面基线把“首次打开是否出现”和“再点一次后的耗时”记为观察项，迁移前后可以量化对比。
2. **斜杠弹层的内容不是封闭的。** 命令说明异步取自本机 Claude CLI，首次渲染后还会变一次；沙箱里出现了开发机真实的自定义命令（`/deep-research`）。弹层里还有未走 i18n 的英文（Model / Switch model… / Effort / Thinking / Commands）。
3. **Codex 的“文件访问权限”下拉框对新建对话显示空白。** 值可以是 `workspace-write`（旧配置的 `ask` 迁移而来），选项里没有这一项。
4. **Antigravity / WorkBuddy 输入框工具栏没有样式。** 面板壳模板用的是 Claude Code / Codex 工具栏的类名，壳的样式表里只有上一代的 `.cb-*` 规则；模板还引用了两个未定义的变量（`modelSelectorPlaceholder`、`effortSelectorPlaceholder`）。
5. **WorkBuddy 账号区在未登录时显示内部值 `default-model`**（`loginStatus.model` 原样以等宽字体显示）。
6. **Claude 编辑配置弹窗的标签重复**：“官网链接 (可选)(可选)”。
7. 恢复的项目标签切回来时侧栏是空的，需要手动点“会话扫描”（Claude 每次如此，Codex 不会）。
8. Claude Code / Codex 的“选择目录” IPC 没有 E2E 桩，会弹真实的系统对话框；界面基线因此改为直接写面板状态文件。
9. 现有 e2e 脚本只用一次 `capturePage()`，在窗口被遮挡时可能拿到旧画面。

### E.8 追加的界面改造（设置页与输入框）

> 历史记录：本节按当时的做法原样保留，包括 2026-12-18 的两段“追加”；不改写，也不作为现行规则引用。现行规则见附录 G.3。

用户在阶段 0 执行中途要求把设置页和输入框的界面调好。改造前的基线即 E.4 的 `wt-before`。方向以 `ui-contract.md` 第 3、4 节为准，以 Claude Code / Codex 已有的版式为基准：四家设置页统一为同一张居中卡片、渠道行统一为按钮式操作、添加 / 编辑统一弹窗；输入框统一为“左侧真实操作、右侧模型 / 运行模式 / 思考强度”，状态行只在需要时出现。同时修掉 E.7 的第 3、4、5、6 项。

改动都在渲染层（Vue 组件与语言包），主进程、preload、IPC 没有动，`package.json` 没有改。按区域：

- **面板壳（Antigravity / WorkBuddy 的输入框）** `agentCommon/components/CliAgentPanelShell.vue`：样式表补上模板已经在用的 `.cli-toolbar` 一组规则——左侧附件按钮、右侧模型 / 运行模式 / 思考强度三个下拉，尺寸与配色取自 Claude Code 的输入框；删掉已无引用的 `.cb-*` 旧规则；补上模板引用但未定义的 `modelSelectorPlaceholder` / `effortSelectorPlaceholder`（E.7 第 4 项）。
- **Codex 输入框** `codeX/components/InputToolbar.vue`：“文件访问”下拉在值为 `workspace-write` 时显示“工作区可写”（E.7 第 3 项）；右侧三个控件的尺寸与 Claude Code 一致；8 处写死的中文提示改走 i18n。
- **侧栏** `agentCommon/components/HistorySidebar.vue`、`claudeCode/components/HistorySidebar.vue`：没有用户消息的新对话显示“草稿”，不再显示创建时刻。
- **斜杠弹层** `claudeCode/components/SlashPopup.vue`、`codeX/components/SlashPopup.vue`：分组名与档位名改走 i18n（E.7 第 2 项的文案部分）。
- **设置页（Antigravity / WorkBuddy）** `antigravity/components/APISetting.vue`、`codeBuddy/components/APISetting.vue`：嵌入设置卡片时不再通栏，改为与 Claude Code / Codex 相同的居中 650px 卡片；“使用方式”行与账号区收成紧凑的设置行；未登录时不再显示 `loginStatus.model`（E.7 第 5 项）。
- **环境区** `agentCommon/components/CliEnvironmentSetting.vue`：与 Claude Code 相同的结构——版本徽标 + “检查更新”、一行安装提示、始终可见的路径行（浏览 / 保存），“保存”用主题色。
- **渠道行** `claudeCode/components/APISetting.vue`、`codeX/components/APISetting.vue`、`agentCommon/components/ProviderChannelsSettings.vue`：行内“启用 / 编辑 / 复制 / 删除”由 10px 文字链接改为 24px 高的按钮（纯 CSS，三处是同一段规则）；Codex 的操作组允许换行。
- **添加 / 编辑弹窗** `claudeCode/components/ProviderForm.vue`、`codeX/components/ProviderForm.vue`、`agentCommon/components/ProviderChannelForm.vue`：统一为 640px 宽、12px 标签、13px 输入、30px 按钮（纯 CSS）；Codex 的原生下拉补上箭头；Claude 的“官网链接”去掉重复的“(可选)”（E.7 第 6 项）。
- **Codex 设置页** `codeX/components/APISetting.vue`：路径行与上下文窗口的“保存”由蓝色改为主题色，与另外三家一致。
- **语言包** `src/locales/zh-CN.json`、`src/locales/en.json`：新增上述用到的键。

验证：

- `npm run build` 通过；改造后的采集与门禁都基于这次构建。
- 界面基线重采为 `wt-after`（暗色 + 亮色 94 张，0 张出错、0 张可疑陈旧帧），与 `wt-before` 逐张对照（`tests/baseline/codehub-ui/compare-wt-before-vs-after.json`）：86 张不同、8 张逐字节一致、0 张缺失。每一张都能对应到上面的改动：
  - 一致的 8 张：两种主题下的首页，以及 Claude Code 的项目占位页、历史会话页、未配置设置页。Claude Code 自己的输入框没有改，这几张画面里没有任何被改动的部分。
  - Claude Code 其余 10 张：侧栏里草稿的元信息由时间改为“草稿”（5 张，各约 0.01% 像素）、斜杠弹层文案（1 张）、设置页渠道行按钮（2 张）、添加 / 编辑弹窗（2 张）。
  - Codex 13 张全部不同：输入框“文件访问”由空白变为“工作区可写”并统一了控件尺寸（8 张含输入框的画面）；设置页 5 张是渠道行按钮、保存按钮配色、弹窗尺寸。
  - Antigravity、WorkBuddy 各 9 张全部不同：输入框工具栏有了样式与占位文案，设置页换成居中卡片。
  - 共享的 Agent 选择页与设置总览在两种主题下都不同：画面里带着 Codex 的输入框 / 设置页。
  - 像素变化占比最大的是 Codex 的添加 / 编辑弹窗（亮色主题 12.5%，宽度 720 → 640）。
- 门禁，与 E.1 的起点对照：

| 门禁 | 起点（E.1） | 改造后 |
| --- | --- | --- |
| `npm test` 第 1 段 | 1374 通过 / 4 失败 / 1 跳过 | 1374 通过 / 4 失败 / 1 跳过（同样的 4 项：395 / 397 / 401 / 1211） |
| `npm test` 第 2 段 | 500 / 500 | 500 / 500 |
| `npm run test:contract` | 1534 / 1534 | 1541 / 1541（多出的 7 项是 `tests/metrics-baseline.test.cjs`，见 E.2） |
| `npm run test:e2e` | 36 / 36 | 第 1 次 33 / 36；紧接着重跑两次都是 36 / 36 |

e2e 第 1 次失败的 3 项是 Phase 5 的两项真实 PTY 回显往返和 Phase 7 的预览页截图，都不经过被改动的界面。按偶发记录，未处理。日志在 `test-results/phase0-baseline/after-*.log`。

这次没有做的：

- E.7 第 1 项（Claude 打开历史会话时状态栏指标不出现）、第 7、8、9 项，以及第 2 项的另一半（斜杠弹层的命令说明取自本机 Claude CLI）。
- Claude 模型面板（`SelectModel.vue`）的思考强度档位仍是 Low / Medium / High / X-High / Max，没有判断它算不算产品术语，未动。
- `refreshPanelCapabilities()` 已定义但没有调用点（A.3 说的“读取时机未接入”）：运行时模型列表目前只在建立会话之后才有，之前显示的是渠道里配置的模型。
- `tests/e2e/provider-auth-ux.cjs`（`npm run test:e2e:provider-ux`，不在门禁内）是按被否决的 wb.3 输入框写的——`.cb-toolbar > .cb-runmode` 按钮组、`.cb-model-select`、`.cb-toolbar-btn` 都已不存在——需要在阶段 2 按新输入框重写。本次没有运行。

提交前顺手做的（不改行为）：Codex 斜杠弹层、模型面板和渠道表单里的版本门槛提示改走 i18n（`agent.maxUltraVersionHint`）；两份 `HistorySidebar.vue` 的“昨天”改走 `time.yesterday`；`tests/claude-agent-done-payload.test.cjs` 的期望路径改为按当前用户目录计算；界面基线清单里的沙箱路径、Claude 编码后的项目目录名和二进制路径改为占位符或相对仓库的路径，清单里不再出现本机用户名；E.1 的 4 项失败已清零（见 E.1）。

资产：`tests/baseline/codehub-ui/wt-after/`（清单与采集摘要）与 `compare-wt-before-vs-after.json`（逐张对照）；截图在 `docs/local/baseline/phase0-ui/wt-after/`。之后同一工作区的界面对照以 `wt-after` 为准。

**追加（2026-12-18）：共用壳的 `/` 命令与 `@` 文件引用。** 用户验收 wb.4 后要求 Antigravity / WorkBuddy 的输入框与 Claude Code / Codex 对齐：“有支持的最好支持一下”。事实依据（真实 CLI 实测，只读）：提示词里的 `@相对路径`，两家 CLI 都会读取引用的文件；`/` 命令清单两家都有真实来源——Antigravity 的 ACP `available_commands_update`，WorkBuddy 启动消息里的 `slash_commands`（本机 79～80 条）。据此：

- 新增公共件：`agentCommon/utils/composerAssist.mjs`（纯函数）、`agentCommon/composables/useComposerAssist.js`（输入框状态）、`agentCommon/components/ComposerSlashPopup.vue` 与 `ComposerMentionPopup.vue`（观感与 Claude Code 的弹层一致）。
- `CliAgentPanelShell.vue`：左侧工具栏在附件按钮之后加 `@`、`/` 两个按钮；附件按钮统一为 Claude Code / Codex 的回形针与提示语。`/` 只在拿到清单时出现，清单有三个来源：当前会话自己拿到的、本面板同一项目下其它会话报告过的（缓存）、profile 声明的只读探测。按键顺序为“命令 / 文件提示 → 输入历史 → 发送”。
- Antigravity：`antigravity/acpTransport.js` 记录 `available_commands_update` 并经 `getCapabilities()` 暴露；`antigravityAgent.js` 的 init 消息带上 `availableCommands`，能力探测（`GET_SESSION_CAPABILITIES`）等清单到达后再返回（只在 API 渠道模式下探测，账号模式不探测）；渲染端把 `capabilities` 系统消息并入会话能力数据。
- WorkBuddy：`codebuddy/streamTransform.js` 把启动消息里的 `slash_commands` 原样转成 init 消息的 `slashCommands`；渲染端保存在会话的内存字段里，不落盘。
- 默认不列入菜单的命令是纯数据 `HIDDEN_SLASH_COMMANDS`（`clear` / `exit` / `quit`），未经实测；主进程不过滤。
- 没有加“指令”按钮：Claude Code 的会话指令经 SDK 的 system prompt 注入，Antigravity（ACP）与 WorkBuddy（每轮一个进程）没有对应的注入口，改成拼进用户提示词属于另一种语义，需要单独决定。插件 / 技能按钮不加（Claude Code 自己的生态）。
- 测试：新增 `tests/cli-agent-composer-assist.test.mjs`（已登记进 `npm test` 第 1 段）。
- 未经真实 CLI 验证、待确认：清单里的命令在应用的非交互模式下哪些真正生效；WorkBuddy 在应用启动后、任何一轮发送之前新会话没有 `/` 按钮（CLI 每轮才启动一次进程）。

**追加（2026-12-18）：WorkBuddy 渠道移植移除，AGY / WB 渠道表单改为多模型。** 按用户要求：“渠道一键移植肯定删掉，跟 codex/claudecode 对齐即可”。

- 移除：WorkBuddy 设置页的“渠道一键移植”区块、`codebuddy/channelPort.js`、`PORT_CHANNEL_COMMIT` 等 IPC、preload 桥、`codeBuddy/utils/channelPortModel.mjs`、`agent.cbPort*` 文案与两个专项测试。
- 渠道表单（`ProviderChannelForm.vue` / `ProviderChannelsSettings.vue` / `ApiBaseInput.vue`）：字段顺序与 Codex 一致（名称、备注、Key、地址预设、默认模型 + 其他模型、默认档位）；新增“获取模型列表”“测试连接”与列表行内“验证”。探测在主进程 `shared/channelProbe.js`，Key 留空时用已保存的 Key，任何返回与日志都不含 Key。
- 地址预设按真实 Key 实测（2026-12-18，命令行直接调用 CLI 与端点）：WorkBuddy 的 `CODEBUDDY_BASE_URL` 是 OpenAI Chat Completions 基址，GLM CodingPlan 为 `https://open.bigmodel.cn/api/coding/paas/v4`（Anthropic 兼容地址在它这里不通）；AGY 为 Gemini 原生协议，“MindCraft API” `https://api.mindcraft.com.cn/antigravity`（预设显示名在 `52b32a8` 统一成“MindCraft API”，地址不变）。
- 渲染端模型下拉包含渠道声明的全部模型（AGY 的公开运行配置新增 `modelOptions`）。
- 现状仍是多套：Claude Code / Codex 各自的 `ProviderForm.vue`、`InputToolbar.vue`、`SlashPopup.vue`、`MentionPopup.vue` 尚未并入公共件（待办）。

### E.9 未覆盖项与退出条件

未覆盖：真实发送与真实 CLI 基线（待附录 D 的渠道决定）；Antigravity / WorkBuddy 的历史会话状态；打包流程本身；blue / brown 主题；窄宽度、键盘与焦点路径。

退出条件对照：

- “基线可重复执行”——门禁起点（E.1）、Metrics 内容锁与快照（E.3）、handler 行为（E.2）、界面采集与对照（E.4）都有确定的命令和可重复的结果。
- “任何后续失败能与迁移前对照”——门禁数字、Metrics 快照、94 张截图清单与对照报告都保存在仓库或本地证据目录，并记录了来源文件与已知失败。
- 未达成的部分：E.5 “仍缺”一列的行为没有基线，迁移到这些路径时失败无法与迁移前对照。

### E.10 需要用户知悉或决定

- 截图（约 70MB，`wt-before`、`wb3`、`wt-after`、`wb4` 四组）在 `docs/local/baseline/phase0-ui/`，不进 git；打包 wb.3 已被否决，这一组截图无法再生。
- `tests/provider-handlers-characterization.test.cjs`（E.2，10 项）没有加入任何门禁（`package.json` 未改）；`tests/metrics-baseline.test.cjs` 已随契约集运行。是否把前者加入门禁，请在阶段 1 决定。
- 阶段 0 与界面改造的产物已提交到 `fix/codehub-provider-auth-ux`（连同此前几个会话留在工作区的改动，见 E.11）。界面方向如果要调整，文件清单在 E.8。
- `npm run test:e2e` 里 Phase 5 的两项真实 PTY 回显在本机偶发失败：每次构建后的第一次运行失败（33 / 36 或 34 / 36），紧接着重跑两次都是 36 / 36。与界面改动无关，未处理。

### E.11 打包记录：`1.4.9-wb.4`（2026-12-17）

用户要求在阶段 1 开始之前提交、清理工作区并打包。A.3 的约束这一次没有执行，已在原处注明。

- 提交：`f3499fa`（此前几个会话留在工作区的改动 + 阶段 0 的产物 + 界面改造）和 `3fac0cf`（版本号改为 `1.4.9-wb.4`）。打包源就是这两个提交之后的工作区，当时只剩文档没有提交。之后的文档提交（`ddc4b7c` 起）收录了本附录和打包后的核验资产；分支 `fix/codehub-provider-auth-ux` 已整体推送到 Gitee（`origin`），按 `docs/github-publication.md` 没有推送 GitHub。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.4.exe`（168554215 字节，sha256 `63b87eab8997adbf9f4c14dca9bb2bfa0b9b2d9b9de36e1d96297c54ccbbbb34`）和更新清单 `dist_electron/wb.yml`（通道 `wb`）。没有上传到 COS。
- 提交前的门禁：`npm test` 第 1 段 1379 项 1378 通过 / 0 失败 / 1 跳过，第 2 段 500 / 500；`test:contract` 1541 / 1541；`npm run build` 通过；`test:e2e` 第一次 34 / 36（Phase 5 的 PTY 回显两项），重跑两次都是 36 / 36。
- 构建源与产物核验（`docs/build-and-deploy.md` §2）：
  - `win-unpacked/resources/app.asar` 里 `dist/`、`electron/`、`packages/agent/` 共 654 个文件与工作区逐字节一致，没有多也没有少；asar 内 `package.json` 的版本是 `1.4.9-wb.4`。
  - 用打包后的应用重新采集界面基线（`wb4`，94 张，0 张出错、0 张可疑陈旧帧），与 `wt-after` 对照：92 张逐字节一致，包括 Antigravity、WorkBuddy；不同的是两种主题的首页，只差版本号。资产在 `tests/baseline/codehub-ui/wb4/` 和 `compare-wt-after-vs-wb4.json`。
- 没有做的验收：真实发送、账号登录、安装后首次启动（只运行了 `win-unpacked` 里的程序，没有实际安装）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续（之前的本地 beta 构建也是这样）；A.3 表里的差距原样存在，`refreshPanelCapabilities()` 仍没有调用点。

### E.12 打包记录：`1.4.9-wb.5`（2026-12-18）

- 打包所用提交是 `8d2796a`（`test(e2e): keep the e2e window producing frames when it is occluded`），版本号提交是 `cdeb460`（`chore(release): bump version to 1.4.9-wb.5`，三处版本一致）。`8d2796a` 只改 `tests/e2e/smoke-boot.cjs` 的启动开关，不进安装包。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.5.exe`（168535240 字节，sha256 `8eb3a14a4b26fb06df83c438aa1dec2800a1ff5505eb8aad3e52af2c3d6f653b`）和更新清单 `dist_electron/wb.yml`。没有上传 COS。构建脚本去掉了 `package.json` / `package-lock.json` 的末尾换行，已按原样补回。
- 门禁（在 `8d2796a` 上）：`npm test` 第 1 段 1404 项 1403 通过 / 0 失败 / 1 跳过，第 2 段 500 / 500；`test:contract` 189 文件 1540 / 1540；`npm run build` 通过；`test:e2e` 完整两遍均 36 / 36。
- `test:e2e` 的过程数字：在 `cdeb460` 上首跑与重跑都是 33 / 36，失败为 T19 / T21 / T28（Phase 5 PTY 回显两项、Phase 7 预览截图）；单独重跑 3 轮结果相同。取证结论：PTY 字节流里 marker 完整回显、DOM dump 正常，只有子视图渲染产出为空——用户白天使用机器时 e2e 窗口被完全遮挡，Chromium 对完全遮挡窗口停止出帧；`smoke-boot.cjs` 随后补上与截图基线工具相同的遮挡开关（提交 `8d2796a`），在用户仍在使用机器的情况下连过两遍。取证记录在本机 `test-results/ui-baseline/e2e-investigation.md`（不入库）。
- 构建源与产物核验（`docs/build-and-deploy.md` §2，`node test-results/ui-baseline/verify-asar.cjs`）：`win-unpacked/resources/app.asar` 里 `dist/`、`electron/`、`packages/agent/` 共 660 个文件与工作区逐字节一致，没有多也没有少；asar 内 `package.json` 的版本是 `1.4.9-wb.5`。
- 打包产物截图对照（blue 主题 49 张，`compare-wb5-vs-pass5.json`）：43 张逐字节一致，5 张像素零差异（Claude Code 的 5 张，PNG 字节编码差异），1 张不同——`shared/01-home`，差异只有 footer 版本号 `v1.4.9-wb.4` → `v1.4.9-wb.5`（108 / 4470080 像素，bbox 11×15）。采集 0 step errors、0 stale-frame。资产在本机 `test-results/ui-baseline/wb5-blue/`（不入库）。
- 真实 Key 实测（验收会话已完成，`test-results/provider-seed/acceptance-report.md`）：Antigravity（“MindCraft API”）与 WorkBuddy（“GLM CodingPlan”）两家各完成真实回复、`@文件`、获取模型列表与测试连接，均走配置的端点（AGY `POST {端点}/v1beta/models/<型号>:streamGenerateContent`，WB `POST {端点}/chat/completions`），返回 200。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.13 打包记录：`1.4.9-wb.6`（2026-12-19）

- 版本号提交是 `4dcdd61`（`chore(release): bump version to 1.4.9-wb.6`，三处版本一致），打包所用提交即 `4dcdd61`（基于 `4ab6f33`）。本版内容：七项体验修补、WorkBuddy 渠道支持 OpenAI Responses 格式（API 格式下拉、预设按格式筛选、Responses 下推理强度生效）、Antigravity 默认型号改为 Gemini 4（carbon / neon / hydrogen）。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.6.exe`（168550992 字节，sha256 `6d247f538c2176f9be4b32257d75a238d232a1c55461d5034015bc4c80379273`）和更新清单 `dist_electron/wb.yml`。没有上传 COS。构建脚本去掉了 `package.json` / `package-lock.json` 的末尾换行，已按原样补回。
- 门禁（在 `4dcdd61` 上，日志在本机 `test-results/wb6/`，不入库）：
  - `npm test` 两轮整套均为 1488 项 1485 通过 / 0 失败 / 1 跳过 / 2 cancelled（exit 1）——cancelled 的只有已知的 `tests/acp-connection.test.cjs` 两项（forced close、taskkill，cancelledByParent 偶发）；单独重跑该文件三次均 10 / 10。
  - `test:contract` 190 文件 1590 / 1590。
  - `npm run build` 通过。
  - `test:e2e` 完整两遍均 35 / 36：唯一失败是 Phase 10「右键路径锚点弹出三项菜单，复制路径写入剪贴板」。打包时机器处于锁屏状态（LogonUI），系统剪贴板不可用——两轮运行前后用 PowerShell `Get-Clipboard -Raw` 检测均读取失败（只记录可读性，未读取内容）。按环境阻塞记录，其余 35 项（含 PTY 回显、Phase 7 截图）两遍全过。
- 构建源与产物核验（`node test-results/ui-baseline/verify-asar.cjs`）：`win-unpacked/resources/app.asar` 里 `dist/`、`electron/`、`packages/agent/` 共 664 个文件与工作区逐字节一致，没有多也没有少；asar 内 `package.json` 的版本是 `1.4.9-wb.6`。
- 打包产物截图对照（blue 主题 49 张，与同一提交的源码构建基线对照，`test-results/wb6/compare-wb6-vs-pass6.json`）：**49 张全部逐字节一致**，0 差异、0 缺失。源码与打包两次采集均 0 step errors、0 stale-frame。资产在本机 `test-results/wb6/pass6-blue/`、`wb6-blue/`（不入库）。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测（本版功能未重测，沿用 E.12 引用的验收事实）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

**主会话复核（2026-12-19）。** 上面 `npm test` 一条有两处不准确，以这里为准：

- `npm test` 脚本是“第一段 && 第二段”。打包时的两轮（02:20、02:26，`test-results/wb6/npm-test-run{1,2}.log`）和此前的 02:03 一轮（`test-results/agy-defaults/out/gate-npm-test.log`）都只跑了第一段：各有 2 项 cancelled（`tests/acp-connection.test.cjs` 的 forced close、taskkill 两项，`cancelledByParent`），第一段 exit 1，第二段的 500 项被 `&&` 跳过、没有跑。所以“两轮整套”实际只是第一段。日志在本机，不入库。
- “已知的偶发”不准确：12-18 20:50 到 22:24 的九轮整套（`test-results/provider-seed/fix7/` 下的 `npm-test-{1,2,3,4,5,6,7,4b,4c}.log`）两段都是 0 cancelled（第一段 1439 到 1464 项，第二段各 500 项）；连续出现三次是从 12-19 02:03 起的。
- 02:50 起在 `89e90ea` 上重跑（与 `4dcdd61` 只差本文件）：第一段 1488 项 1487 通过 / 0 失败 / 0 cancelled / 1 跳过（exit 0）；第二段单独跑，500 / 500。两段都通过。这一轮的数字由主会话提供，本机 `test-results/` 下没有它的日志。
- `test:e2e` 的 35 / 36：锁屏下的结果。解锁后的实机结果见 E.14 补记——在 wb.7 打包所用的构建上跑了一遍，36 通过 / 0 失败 / 0 跳过；wb.6 所用的构建没有在解锁后单独重跑的记录。

### E.14 打包记录：`1.4.9-wb.7`（2026-12-19）

- 版本号提交是 `673e36f`（`chore(release): bump version to 1.4.9-wb.7`，三处版本一致），打包所用提交即 `673e36f`（基于 `ffaf9d5`；`caebf71`–`ffaf9d5` 四个提交只改测试脚本与文档，不进安装包）。本版产品内容：WorkBuddy 输入框里换型号现在生效（选过的型号属于会话，从下一次发送起用它；换到不提供它的渠道时回到默认；选过的推理强度随面板状态保存）。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.7.exe`（168548677 字节，sha256 `6a256636e86129c197a82d9dfe9c2f50f642c7c8a0538c0396021e34a869a0a2`）和更新清单 `dist_electron/wb.yml`。没有上传 COS。构建脚本去掉了 `package.json` / `package-lock.json` 的末尾换行，已按原样补回。
- 门禁（在 `673e36f` 上，新门禁脚本 `node tests/run-npm-test.cjs`，日志在本机 `test-results/wb7/`，不入库）：
  - `npm test`：第一段 143 文件 1503 项，1502 通过 / 0 失败 / 0 cancelled / 1 跳过（本机不允许建符号链接的那条）；第二段 50 文件 517 项全部通过；两段都跑完，整体 PASS。
  - `test:contract` 190 文件 1595 / 1595。
  - `npm run build` 通过。
  - `test:e2e` 完整两遍均 35 通过 / 0 失败 / 1 跳过，退出码 0。跳过行原文：`ok 35 - Phase 10: 右键路径锚点弹出三项菜单，复制路径写入剪贴板 # SKIP clipboard unavailable: session locked (Get-Clipboard threw ExternalException; LogonUI running)`。打包时机器仍处于锁屏状态（LogonUI）。
  - E.13 复核里留的“解锁后完整 36/36”仍未实机验证：本记录的两遍是锁屏下按新门禁跳过剪贴板子测试的结果（0 失败），解锁后的 36/36（剪贴板子测试实跑）尚未在任何提交上重跑。
- 构建源与产物核验（`node test-results/ui-baseline/verify-asar.cjs`）：`win-unpacked/resources/app.asar` 里 `dist/`、`electron/`、`packages/agent/` 共 664 个文件与工作区逐字节一致，没有多也没有少；asar 内 `package.json` 的版本是 `1.4.9-wb.7`。
- 打包产物截图对照（blue 主题 49 张，与同一提交的源码构建基线对照，`test-results/wb7/compare-wb7-vs-pass7.json`）：**49 张全部逐字节一致**，0 差异、0 缺失。源码与打包两次采集均 0 step errors、0 stale-frame。资产在本机 `test-results/wb7/pass7-blue/`、`wb7-blue/`（不入库）。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测（本版功能未重测，沿用 E.12 引用的验收事实）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

**补记（2026-12-19 09:45）。** 机器解锁后（09:44 检查时 `LogonUI.exe` 已不在运行），`npm run test:e2e` 跑了一遍：36 通过 / 0 失败 / 0 跳过，退出码 0，31 秒；锁屏期间被跳过的 Phase 10 剪贴板子测试这次实跑并通过。跑的是仓库根的 `dist/`（08:43 的构建，即 wb.7 打包所用的渲染层）加仓库里的开发版 Electron（代码是 `d3442ea` 的工作区，产品代码与 `673e36f` 相同），隔离的临时 userData，不需要真实 Key；日志 `test-results/provider-seed/e2e-r5.log`（不入库）。至此锁屏时 35 通过 / 1 跳过、解锁后 36 / 36 两种情况都有实机结果，上面“解锁后的 36/36 尚未在任何提交上重跑”一句以这里为准。安装包本身没有装、没有跑。同一轮独立复验（r5）在 `d3442ea` 的源码构建上用真实 Key 重跑了本版功能，结论记在附录 B“WorkBuddy 输入框里换型号不生效”一行（`test-results/provider-seed/regression-report-r5.md`、`acceptance-index-wb7.md`，不入库）。

### E.15 阶段 3 记录（2026-12-19）

阶段 3（Metrics 表示层接入公共契约，附录 K）的退出条件按 K.4 逐条给出证据。执行明细、每步的现状与事故记录在 `test-results/phase3/report.md`（不入库）。真实录制所用渠道：Claude = DeepSeek 官方 `https://api.deepseek.com/anthropic`、`deepseek-flash`；Codex = 应用里激活的 `deepseek` 行（`https://api.mindcraft.com.cn/v1`、`deepseek-flash`）；WorkBuddy = DeepSeek 官方 `https://api.deepseek.com`、`deepseek-flash`（智谱 CodingPlan 额度用完，本轮未使用、未重试）；Antigravity = MindCraft、`gemini-4-carbon`。

**提交（均已推送）**：K.7 第 8 条 `d0355f0`；K.7 第 9 条 `d5a8188`；K.7 第 2 条 `3c8a065`；K.3.1 `4f2ac63`、`8ab83a7`、`d81751c`、`02144bc`、`6b9691a`（公共件 `metricsSnapshot.mjs` 与四家 adapter、四家状态栏接线、Claude 4 个额度字段进等效判定、Antigravity 上下文映射）；K.3.2 `2028407`、`ee889d5`、`fc6a347`、`f76df21`、`ba65879`、`e24c5f8`（终值来源 `finalSource`、四个页脚挂载处、WorkBuddy / Antigravity 共用壳页脚挂载与不新建空助手消息）；K.3.3 `22259d4`、`bcc36bb`、`ab92160`（WorkBuddy 真实 transcript 样本、四家 Home 快照与内容锁、页脚 golden 重录）。同期另一个会话提交 `0609b41`（`npm test` 入口核对每个文件都真的跑了）。

| # | 条件 | 证据 |
| --- | --- | --- |
| 1 | 四家 golden fixtures | `tests/metrics-baseline.test.cjs` 11 项（原 7 项 + K.3.3 四家 Home 快照）；四类 golden 四家齐全：① 翻译层 `expected/{claude,codex,workbuddy,antigravity}.json`；② 状态栏 `expected/status-bar/<provider>.json` 与 `payloads/<provider>.jsonl`（真实载荷录制，`tests/metrics-status-bar-golden.test.mjs`；等价 `tests/metrics-snapshot.test.mjs`）；③ 页脚 `expected/turn-tokens/<provider>.json`（`tests/metrics-turn-tokens-golden.test.mjs` 8 项、`tests/metrics-turn-tokens-mounts.test.mjs` 3 项、`tests/turn-tokens-attachment.test.mjs` 的四家来源判定）；④ Home `expected/home/<provider>.json`（已进 `fixtures-lock.json`，`kind: home-snapshot`）。有意变化都在提交说明里写明原因：`expected/turn-tokens/{workbuddy,antigravity}.json`（`f76df21` 前页脚为空，修复后出现终值）、`expected/workbuddy.json` 新增 `transcript-workbuddy-home.jsonl` 条目（0 条 metrics，`22259d4`）、`expected/turn-tokens/workbuddy.json` 新增同一 fixture 条目（`bcc36bb`）、`fixtures-lock.json`（新样本、README、home-snapshot 锁）。其余快照无未说明变化。 |
| 2 | 实时一轮 | 四家各真实回复（记录 `test-results/phase3/payloads/`：`payloads/*.json`、`*.payloads.jsonl`、日志、`shots/<记录>/` 截图）。页脚与同一时刻状态栏：Codex、WorkBuddy 逐项相等；Claude 是附录 B 第一行的既定口径差（第 1、2 轮都不同，重开后两者都变成 transcript 聚合）；Antigravity 页脚 = `prompt_result` 终值（如 14465 / 1154 / 9480），状态栏上下文环来自 `contextUsed/contextSize → contextUsage/contextWindow`（K.7 第 3 条，预期变化），页面 in/out 读数是数字动画中间值、对照以载荷与回放台为准（决定第 6 条）。四家五轮页脚文本与回放台逐字相等（`step4-verify.txt`）。Antigravity 首轮曾出现“只有页脚的空气泡”，`ba65879` 让共用壳不再新建空助手消息后消失。WorkBuddy 在旧 GLM 渠道的 `step4` 因 `codebuddy.cmd --help` 探测失败三次被拒（第 4 次成“未发送”行、0 条载荷，附录 B 跟进项），换 DeepSeek Flash 后 `step4b`、`home5` 正常。真实 `~/.codex` 没有新增 rollout（`real-codex-*.txt`）。 |
| 3 | 历史恢复 | 界面基线对照（`test-results/phase3/ui-before` 对 `ui-after5`，HEAD `e24c5f8`）：dark / light 的 `claude-code/02-history-session` 与 `codex/02-history-session` 事实逐项一致——Claude 状态栏 `📊 in 1.8k / out 124 / cache 2.7k`、上下文 1%、用时 6s；Codex `🤖gpt-5.2`、`📊 in 300 / out 90 / cache 800`、上下文 0%（1.2k / 272.0k）、用时 1s；`history-statusbar-metrics-first-open` 两次都是 true。真实重开录制：Claude、Codex 状态栏与历史一致；Antigravity、WorkBuddy 的状态栏用量以空为基线（K.7 第 5 条）——Antigravity 重开后只有型号与上下文环 1%（13.0k / 1048.6k tokens）、用量为空；WorkBuddy 重开后状态栏只有型号、用量为空。98 张静态界面截图没有 Metrics 变化（差异都查清为采集抖动/动画帧/后台扫描，见 `report.md` 第 4 步末）。 |
| 4 | Home 对账 | 静态（`home-static-reconcile.txt`）：隔离 HOME 种入两条合成 transcript，`getTodayStats().combined` = 手算 2172 / 274 / 3524 = 真实应用首页 `ui-after5` 读数 2.2K / 274 / 3.5K。动态（`home-reconcile.txt`，四家各一轮 `home5`）：运行前全 0；运行后 Claude 44147 / 596 / 29440 / 0、Codex 2691 / 5455 / 160128 / 0、WorkBuddy 24857 / 57 / 24576 / 0、Antigravity 28986 / 2498 / 18946 / 0（sessionCount 2）；增量 = 官方 transcript 今日新增行按 Home 口径的手算值（Antigravity 按 Home 实际扫描深度只取 `logs` 下两份，见附录 B 最后一行），`combined` 与 7 日趋势最后一行都等于该家。重开（`home.afterReopen`）：四家逐项等于重开前。 |
| 5 | 门禁 | 最终提交 `ab92160`（2026-12-19 17:18–17:20，日志 `test-results/phase3/gate/step5-*.log`，不入库）：`npm test` 第一段 156 个文件 1647 项（1646 通过 / 1 跳过，跳过的是环境不允许建符号链接的 `copySkillDirAtomic` 用例）、第二段 50 个文件 528 / 528，`PASS - 2/2 segments ran to completion`；`npm run test:contract` 1667 / 1667；`npm run build` 通过；`npm run test:e2e` 36 / 36（锁屏时该子测试按原因跳过，35 通过 / 1 跳过）。K.7 第 8 条的 5 个测试已随 `d0355f0` 在 `test:segment1` 里。 |

**实际与原文的两处出入（照实记，不自行改原文，待主会话定）**：1）K.3.2 真实验证末句的“Antigravity、WorkBuddy 现状没有页脚”是修复前的情况；`f76df21` / `ba65879` 之后两家重开后页脚仍在且数值不变（WorkBuddy `50.5k / 250 / 25.2k`，Antigravity `14.5k / 1.2k / 9.5k`），状态栏用量仍为空（Antigravity 只有型号与上下文环）。是否清掉或改 K.3.2 原句未定。2）Codex 重开后页脚只剩最后一轮那条（改动前的 `base` 录制也如此，不是阶段 3 引入）。另：Antigravity Home 同日两份 transcript 重复累加是既有行为，列入附录 B 最后一行。

### E.16 四家 UI 对称统一记录（2026-12-19）

Wave 1（公共底座）、Wave 2（四家切公共壳 / 公共设置件）、Wave 3 D1（契约测试 / 文档 / 旧文件删除 / 门禁）完成。执行契约与逐项决定见 `test-results/ui-symmetry/contract.md`（不入库），调研稿 `matrix.md`、各波次报告 `wave1-*.md` / `wave2-*.md` / `wave3-d1.md`（均不入库）。

**提交（均已推送 `fix/codehub-provider-auth-ux`）**：

- Wave 1：P-B0 搬家 `279d309`、清单收口 `fc58b8e`；A1 语言键 `b81e403`、壳与模型弹窗 `da5ff25`；A2 `0aa3e9d`、`4bc4875`；B1 `7d36387`；B2 `665866b`；B3 `e3cc84d`；检查点基线重录 `e28b544`。
- Wave 2：C-cx `735dfc3`、`fbc3fa6`、`79d12a2`、`e7faaaa`、`fc664aa`；C-agy `f779b48`；C-wb `0829894`；C-cc `e2402ff`、`dce1789`、`5bac172`。
- Wave 3 D1：旧文件删除与守卫收口 `dd3c63d`；契约测试与 `package.json` 登记 `e82909b`；脚本式测试登记 `e5359a1`；文档提交（本提交，见 `test-results/ui-symmetry/wave3-d1.md`）。

| # | 交付项 | 证据 |
| --- | --- | --- |
| 1 | 公共件（21 个新增 + managers 3 个搬家 + 壳/设置件改造） | `279d309`、`da5ff25`、`0aa3e9d`、`4bc4875`、`7d36387`、`665866b`、`fc58b8e`；`tests/codehub-common-ownership.test.mjs` 清单与目录一一对应；`tests/provider-architecture-boundary.test.mjs` 共享目录无 provider 名义导出 |
| 2 | profile 声明契约（§1 全部新字段 / 缺省 / 校验） | `da5ff25`；`tests/cli-agent-panel-profile.test.mjs` 覆盖；四家 `panelProfile.mjs`（`735dfc3`、`f779b48`、`0829894`、`e2402ff`、`dce1789`） |
| 3 | 主进程 probe / fetchModels / supportedModels / tierModels / 新通道 | `e3cc84d`；`tests/agent-probe-protocol.test.cjs`、`tests/claude-supported-models.test.cjs`、`tests/claude-tier-models-migration.test.mjs`、`tests/agent-channel-probe.test.cjs`、`tests/provider-channel-handlers.test.cjs`、`tests/codex-provider-channel-handlers.test.cjs`、`tests/ipc-channel-registry.test.cjs`、`tests/provider-channel-groups.test.cjs` |
| 4 | 四家切公共壳 / 公共设置件 | 四家 `index.vue` 都是 `<CliAgentPanelShell :profile="…">` wrapper；四家 `APISetting.vue` 都用公共设置件（`SettingsPageShell` / `CliEnvironmentSetting` / `ProviderChannelsSettings` + 声明的选项区 / 使用方式区）；断言见 `tests/renderer-convergence-contract.test.mjs`、`tests/*-panel-profile.test.mjs` |
| 5 | 桩 Provider 契约测试 | `tests/provider-stub-contract.test.mjs`：只用 stub profile 声明渲染顶栏 / 模型弹窗 / 会话选项 / 加号菜单 / `/` 弹窗 / 命令四种结果 / 会话指令 / 设置区 / 渠道列表与表单 / 状态栏短名；文件内不出现内建 Provider 名 |
| 6 | 能力矩阵对照 | `tests/provider-capability-matrix.test.mjs` T2b：四家 `panelProfile.mjs` 声明 ↔ 附录 M.5 逐项对照（含文档表行解析），并锁定“不声明不渲染、不灰显占位”的壳 / 设置公共件门控 |
| 7 | 旧私有文件删除 | `dd3c63d` 删除无引用且无测试读取的 9 个旧文件（claudeCode/codeX `InputToolbar`、`MentionPopup`，claudeCode `ClaudeToolbar`、`HistorySidebar`、`ProjectTabs`、`ConfirmDialog`，codeX `CodexToolbar`）；`KNOWN_DEBT.copy` 17 → 14；仍被测试当源码读取的 7 个旧文件保留（列附录 B） |
| 8 | 测试登记 | `e82909b`：`package.json` `test:segment1` 登记 Wave 1/2/3 新增与改动测试（去重、无跨段重叠）；helper `tests/helpers/sfc-ssr.mjs` 不登记 |
| 9 | 基线 / 有意变化 | `e28b544`：WorkBuddy 终值样本与页脚 golden 新增真实 `durationMs`（原为 0，来源 `result.duration_ms`；由用户决定“AGY/WB 用时能补则补”）；`fbc3fa6` / `5bac172`：status-bar golden 的 `panel` 元数据更新为 `CliAgentPanelShell.vue`（steps 未变）；Claude `onAgentPermission` 唤醒修复；`claude-task-stream-sync` 补 `costUsd: 0` 断言 |
| 10 | 门禁（最终） | `npm test` 两段：第一段 189 文件 1924 项（1923 通过 / 1 环境跳过：`copySkillDirAtomic` 符号链接用例），第二段 50 文件 529 / 529；`npm run test:contract` 1714 / 1714；`npm run build` 通过（renderer + electron main/preload 均 built）；`npm run test:e2e` 36 / 36。日志 `test-results/ui-symmetry/wave3-d1-*.log`（不入库）。 |

**行为差异清单（来自 Wave 2 报告，供真实回归）**：

- **Claude Code**：任务条仍用私有 `ClaudeTaskBar` 经壳 `#task-surface` 挂载；模型槽位改为“默认模型 + 其他模型”，SDK 分档折叠为「分档映射（高级）」的 haiku/sonnet/opus/fable，移除 `reasoning` 与 `ANTHROPIC_REASONING_MODEL`；渠道启用只写 DB（修复 / 本地覆盖仍读写 `settings.json`）；输入在 abort pending 时才排队；消息卡经壳 MessageList 的临时 mutation 注入 Claude 私有卡片；历史首屏 60 条、壳无“加载更多/裁剪提示”；首次使用检查改声明式；metrics 由 runtime 主动查询回调；壳缺 `soundDiagnostic/logSoundGate`；临时 `Object.prototype` 桥（见附录 B）。
- **Codex**：安全模式改为每会话 `history.deferred` 占位（不再整页跳过历史恢复，延迟期间禁用输入）；壳的 `handleProviderActivated` 对所有未锁定会话应用默认选择（旧语义只对草稿）；模型候选不再显示内置兜底三条，旧备选 1–3 并入其他模型；渠道启用只写 DB、不再自动重写 `config.toml`（修复配置 / 本地覆盖保留）；空 DB 不再合成 default 渠道；行验证走 `codexProbeChannel`；`/compact` 走公共 toast；`/plugins` `/skills` 由 `#dialogs` 实例打开；重命名走 `renameSession`；页脚 `finalRank` 已修（golden 通过）；临时 `Object.prototype` 桥。
- **Antigravity**：新增公共 `PanelTopBar`；`/` 常驻且菜单只列命令；模型按钮 + `ModelPalette`（短名 pill）；`ModelPalette` 档位中文标签；占位/状态行统一；设置页使用 `UsageMethodSection` / `AccountLoginSection`（URL 卡片三动作：打开授权页 / 复制链接 / 在系统浏览器中打开，AGY 将 open 与 open-system 同绑 `openExternalWindow`）；渠道表单统一字段顺序与 §2.8 字段组件，专属思考强度 / 默认运行模式 / noProxy；删除当前渠道不留 active；状态栏显示短名与用时（主进程 `turn-duration`），页脚 `durationMs` 仍有缺口（见附录 B）。
- **WorkBuddy**：新增公共 `PanelTopBar`；工具栏右侧模型按钮 + 公共下拉菜单（无会话选项按钮）；`/` 命令隐藏 `model/model:lite/model:reasoning`，`:lite/:reasoning` 本地提示不支持；设置页使用公共使用方式 / 账号登录展示（URL 文本不再点击复制，等待提示移到底部，刷新在 starting 时禁用）；渠道表单统一字段顺序，推理强度 Chat 渠道显示“由模型服务端决定”、Responses 显示档位下拉（公共中文名），默认权限档保留；默认鉴权方式默认 `account`（仅显式切换落盘）；环境区显式声明路径行 / npm / 强制刷新；状态栏短名与用时；上下文环仍无数据（CLI 录制无窗口大小，无数据不显示）；公共件旧 `kind` shim 仍在（附录 B）。

**公共件缺口与后续项**：详见附录 B 末尾新增条目（壳临时桥 / 诊断上报 / `supportsOption` 读写不一致 / `buildCodexActiveModelSet` / `cleanProvider` 命名 / `handleProviderActivated` 语义 / 语言包缺键 / MessageList 注入 / metrics 查询 IPC / WB 上下文环 / AGY 页脚 durationMs / 旧文件与旧 shim 等）。

## 附录 F：复盘（2026-12-18）

用户在验收 wb.4 后指出这一轮没有按本方案推进，要求停下复盘。以下是对照本方案、`architecture.md`、`ui-contract.md` 和代码得出的事实；F.4 的纠正顺序已于 2026-12-18 经用户确认，第 1、2 条的落地见附录 G、附录 H。

### F.1 偏离方案的地方

| # | 方案要求 | 实际做法 | 后果 |
| --- | --- | --- | --- |
| 1 | §5 真实 CLI / 渠道：每个被迁移 Provider 至少完成一轮真实回复；ui-contract §1 第 5 条：截图和门禁全绿不等于验收通过 | wb.4 只做了截图和自动化门禁，Antigravity / WorkBuddy 没有发过一条真实消息就交给了用户 | 到用户验收时才发现渠道连通性从未被验证 |
| 2 | 阶段 1：公共件从 Claude Code / Codex 的成熟交互提取；§7 第 1 条、architecture §6：共性 UI 只有一个公共实现 | 给 Antigravity / WorkBuddy 另写了 `ComposerSlashPopup`（52 行）和一份新的 `ProviderChannelForm`，没有以 Claude Code / Codex 的现有实现为底本提取，也没有为切换两家做准备 | 斜杠 / `@` 弹层和渠道表单现在各有三份（Claude Code、Codex、agentCommon） |
| 3 | 阶段 4：每次只选一家，旧实现保留可回退边界，一家真实回归通过后再做下一家；§3：不同时切换两家生产面板 | 被指出后，又安排两个会话按“部件”同时切换 Claude Code 和 Codex 并立即删除旧实现 | 两个会话在动手前已停下，工作区无改动 |
| 4 | 先有计划条目再实施 | 这一轮的界面改动都是做完以后补记在 E.8 | 做什么、做到哪算完，事前没有边界 |

### F.2 方案文档本身的问题

核心部分（§1–§7、architecture §6 / §9、ui-contract §1）清楚且仍然成立，不需要重写。缺的是三样：

1. 没有部件归属表：哪些 UI 必须只有 `agentCommon` 一份、哪些允许各 Provider 自带，没有清单，“有没有基于底座”只能靠人读代码判断。
2. 阶段 4 没有拆解：没有列出切换一家之前公共件必须具备的状态，也没有逐家的验收清单。
3. 没有自动化约束：在 `claudeCode` / `codeX` / `antigravity` / `codeBuddy` 目录下再写一份公共件的副本，测试不会报。

另外 E.8 已经变成按日期追加的工作日志，和前面的“当前方案”混在一个文件里。

### F.3 现状盘点（2026-12-18，按代码统计）

已在底座上的：Antigravity（14 个文件 / 1544 行）和 WorkBuddy（11 个文件 / 1605 行）只剩 profile、adapter 和设置页；四家共用的还有历史、标签页、Metrics、图片附件、滚动、提示音等 composable，以及 `StatusBarMetrics`、`GitChangesDrawer`、`OrchestratorPanel`、`TopDock` 和设置页样式骨架。

还没在底座上的：

| 部件 | Claude Code | Codex | 公共件现状 |
| --- | --- | --- | --- |
| 面板 / Composer | `index.vue` 4532 行 | `index.vue` 3828 行 | `CliAgentPanelShell` 只有 Antigravity / WorkBuddy 在用 |
| 工具栏、`/`、`@` | `InputToolbar` `SlashPopup` `MentionPopup` `useSlashCommands` | 同名一套，另有 `SelectModel` | `ComposerSlashPopup` `ComposerMentionPopup` 只覆盖 Antigravity / WorkBuddy |
| 渠道列表与表单 | `APISetting` 1076 行 + `ProviderForm` 648 行 | 861 行 + 452 行 | `ProviderChannelsSettings` `ProviderChannelForm` 只有 Antigravity / WorkBuddy 在用 |
| 历史侧栏 | 私有 `HistorySidebar` 860 行 | 已用公共的 | 公共 `HistorySidebar` |
| 技能 / 插件 / 任务条 | `ManageSkills` 1037 行、`ManagePlugins` 550 行、`ClaudeTaskBar` 369 行 | 无 | 没有公共件 |

四家 `APISetting.vue` 的模板仍各写各的，这一轮只统一了样式骨架。主进程各家的 runtime 各自独立，§3 已明确不在本轮重写。

### F.4 纠正办法（2026-12-18 用户已确认顺序）

1. 先补文档再写代码：在本文件增加部件归属表和阶段 4 的逐家清单；之后的实施记录不再往本文件追加日志，改为引用提交号。
2. 增加一条守卫测试：四家目录下出现与公共件同名的组件即失败。
3. 补完阶段 1：以 Claude Code 的现有实现为底本，把 Composer 辅助（`/`、`@`）和渠道列表 / 表单提取进 `agentCommon`，公共件的独立测试覆盖 Claude Code / Codex 的全部状态；此时不切换任何一家。实施清单见附录 L。
4. 收口阶段 2：Antigravity 在应用内完成一次真实回复（WorkBuddy 当天已通过），然后打 `1.4.9-wb.5` 交用户做视觉验收，作为对 wb.4 反馈的验收版。
5. 阶段 4 逐家做：先 Codex（体量小，已用公共历史侧栏），后 Claude Code；每家保留旧实现作为回退边界，真实回归通过后再删。
6. 开发方式：不使用子代理，按任务开独立会话；真实 Key 的实测只在收尾会话里做。

## 附录 G：部件归属表与公共件规则（2026-12-18）

本附录是 F.2 第 1、3 项和 F.4 第 1、2 条的落地：哪些部件必须只有 `agentCommon` 一份、各 Provider 可以自带什么、现在还欠着什么，以及守住这条线的测试和记录规则。统计对象是提交 `3189909` 的代码。行数按文件换行符个数计（`wc -l`），F.3 的数字每个文件比这里大 1：Antigravity 14 个文件 / 1530 行、WorkBuddy 11 个文件 / 1594 行，即 F.3 的 1544 / 1605。路径省略前缀 `packages/agent/src/components/`。

### G.1 部件归属表

“公共实现”一列是唯一路径，都在 `agentCommon/` 下；写“无”的部件还没有公共实现。“允许自带”一列是 adapter、panel profile 和各家的设置页外壳。“欠着的私有副本”一列写出文件、行数和它与公共件的差别。

| 能力域 / 部件 | 公共实现 | 允许各 Provider 自带 | 欠着的私有副本 |
| --- | --- | --- | --- |
| Composer：面板壳 | `components/CliAgentPanelShell.vue`（2673 行；整块面板：项目标签页、历史侧栏、消息区、输入区、状态栏，经 `profile` 和 `settingsComponent` 两个 prop 接入）；声明的校验 `components/cliAgentPanelProfile.mjs`（150 行） | `<provider>/index.vue` 入口；`<provider>/panelProfile.mjs`（由 `createCliAgentPanelProfile()` 生成，声明 composables、runtime、history、IPC 方法名、capabilities、effort、runModes、i18n） | `claudeCode/index.vue`（4531 行）、`codeX/index.vue`（3827 行）：各自是一整块面板。只有 Antigravity / WorkBuddy 在用公共壳。公共壳没有 `<slot>`。面板顶栏（当前目录、切换到另一家）没有公共件：`claudeCode/components/ClaudeToolbar.vue`（109 行）、`codeX/components/CodexToolbar.vue`（112 行） |
| Composer：项目标签页 | `components/ProjectTabs.vue`（322 行）；`composables/useAgentTabs.js`、`tabProviderAdapter.mjs`；`utils/projectTabSummary.mjs`、`tabHelpers.mjs` | `<provider>/composables/use<Provider>Tabs.js`（调公共的 `createTabAdapter()` 与 `useAgentTabs()`） | `claudeCode/components/ProjectTabs.vue`（321 行，与公共版相差 3 行）；`codeX/components/ProjectTabs.vue` 是转发壳 |
| Composer：输入区、附件 | `composables/useTextareaAutosize.js`、`useInputHistory.js`、`useSessionDraft.js`、`useStreamingText.js`、`useScrollBottom.js`、`useChatScrollState.js`、`useImageAttachments.js`；`components/ImageAttachmentBar.vue`（109 行）、`ImageLightbox.vue`（79 行）、`ScrollToBottom.vue`、`ScrollToPrevMsg.vue`；`utils/localDraft.mjs`、`queuedInputFlush.mjs` | 无，直接引用 | `claudeCode/components/ImageAttachmentBar.vue`（107 行，相差 4 行）、`ImageLightbox.vue`（78 行，相差 3 行）；转发壳 `claudeCode/composables/useImageAttachments.js`、`useScrollBottom.js`、`codeX/utils/queuedInputFlush.mjs` |
| Composer：工具栏 | 在 `components/CliAgentPanelShell.vue` 的模板里（第 166–230 行）：左侧附件、`@`、`/`，右侧模型 / 运行模式 / 思考强度三个下拉；第 231–240 行是“发送前先配置”的状态行（目标形态已由附录 M 取代：M.3） | profile 的 `capabilities`（如 `images`）、`runModes`、`effort.source`；另见附录 M 的会话选项声明 | `claudeCode/components/InputToolbar.vue`（239 行）、`codeX/components/InputToolbar.vue`（357 行）。两份私有工具栏里有而公共壳没有的入口：插件、技能、“指令”按钮与启用开关；Claude 的运行模式下拉；Codex 的网络访问开关、文件访问权限下拉、网页搜索模式下拉（附录 M：收进统一的“会话选项”弹层） |
| Composer：`/` 与 `@` 辅助 | `components/ComposerSlashPopup.vue`（52 行）、`ComposerMentionPopup.vue`（123 行）；`composables/useComposerAssist.js`（221 行）；`utils/composerAssist.mjs`（110 行） | profile 的 `getSessionSlashCommands`、`loadSlashCommands` 两个钩子；把 CLI 报告的清单带进会话数据的 `<provider>/composables/use<Provider>AgentStream.js` | `claudeCode/components/SlashPopup.vue`（145 行）、`MentionPopup.vue`（120 行）、`composables/useSlashCommands.js`（220 行）；`codeX/components/SlashPopup.vue`（119 行）、`MentionPopup.vue`（125 行）。它们与公共件不同名，守卫测试查不到，由本表登记。私有实现里公共件没有的状态见附录 H.2、H.3（附录 M：`/` 按钮四家都显示，菜单 = 公共本地命令 `/model` + 各家本地命令 + CLI 报告的命令，见 M.3、M.4） |
| Composer：模型与档位弹窗 | 无 | — | `claudeCode/components/SelectModel.vue`（294 行）、`codeX/components/SelectModel.vue`（255 行）（已由附录 M 取代：四家统一「模型与思考强度」弹窗，入口是模型按钮与 `/model`，见 M.2、M.3） |
| Provider Settings：渠道列表 | `components/ProviderChannelsSettings.vue`（283 行）。读、写、启用、验证都经 `api` prop（`get` / `set` / `activate` / `probe`） | 传给 `api` 的主进程 IPC 适配 | Claude Code 与 Codex 的渠道列表写在各自的 `components/APISetting.vue` 里（1075 / 860 行），没有拆成文件；比公共列表多“从本地配置覆盖”（附录 M：行内图标集合与副文案四家统一，见 M.4） |
| Provider Settings：渠道表单 | `components/ProviderChannelForm.vue`（484 行）、`ApiBaseInput.vue`（149 行）；`utils/apiBaseCatalog.mjs`（59 行，四家的地址预设）、`channelFormModel.mjs`（63 行） | 表单的 `kind`、`modelOptions`、`effortOptions`、`api` | `claudeCode/components/ProviderForm.vue`（647 行）、`codeX/components/ProviderForm.vue`（451 行）。与公共件不同名。公共表单在本提交里仍按 `kind` 分支 10 处，`ProviderChannelsSettings.vue` 4 处（A.3 记为约 5 处和 2 处）（附录 M：模型区统一为“默认模型 + 其他模型”，“获取模型列表 / 测试连接”升公共能力，见 M.2、M.4） |
| Provider Settings：环境区 | `components/CliEnvironmentSetting.vue`（88 行）；`composables/useCliEnvironmentSetting.js`（165 行） | profile 的 `cliName`、`supportsUpdates`、`supportsInstall`、`requiresNode`、`i18n`。2026-12-19 起另有三个可选声明 `ipc.installProgress`、`ipc.cancelInstall`、`i18n.installErrors`（安装的下载进度、取消、失败原因的文案；缺省等于原行为，Antigravity 声明，WorkBuddy 不声明；`6c8f803`、`3cac7ed`）。契约见 architecture §3.4、ui-contract §4.4 | Claude Code 与 Codex 的环境区写在各自的 `components/APISetting.vue` 里（Node、npm、CLI 的检测，检查更新，一键安装，路径）（附录 M：四家都用公共环境区，路径行 / 安装命令提示按 profile 声明；“恢复本地配置（修复…配置）”在 API 渠道区块标题右侧的 `#title-actions` 插槽、仅 Claude Code / Codex 声明，见 M.4） |
| Provider Settings：设置页骨架 | 样式 `styles/settings-page.scss`（404 行）、`styles/settings-env.scss`（179 行），四家设置页都已引用；`components/ConfirmDialog.vue`（106 行） | 各家的 `components/APISetting.vue` 作为设置页外壳（公共壳的 `settingsComponent`，注册表的 `settings`），以及本家专属的选项行与修复操作：Claude 的 WebFetch 预检、自动压缩窗口，Codex 的默认文件权限、默认网络访问、默认网页搜索、上下文窗口 | 四家 `APISetting.vue` 的模板各写各的（E.8）；只有 Antigravity / WorkBuddy 嵌入了公共的渠道列表与环境区。`claudeCode/components/ConfirmDialog.vue`（107 行）与公共版只差确认按钮的文案键（附录 M：各家专属行保留，装进同一公共容器、同一行样式，无选项的家不显示区块，见 M.4） |
| 历史侧栏 | `components/HistorySidebar.vue`（1015 行）；数据侧 `composables/useAgentHistory.js`、`historyProviderAdapter.mjs`、`useChunkedHistoryMount.js`、`useScheduledSessionRefresh.js`、`useSessionRefresh.js`；`utils/historyHelpers.mjs`、`historyHydration.mjs`、`historyHydrationAuthority.mjs`、`chatRecency.mjs` | `<provider>/composables/use<Provider>History.js`（调公共的 `createHistoryAdapter()` 与 `useAgentHistory()`）；`<provider>/utils/` 下的历史事件与 hydration 适配器，如 `antigravity/utils/historyEvents.mjs`、`codeBuddy/utils/codebuddyHistoryEvents.mjs`，以及调公共 `createHistoryHydration()` 的 `antigravity/utils/historyHydration.mjs`、`codeBuddy/utils/codebuddyHistoryHydration.mjs` | `claudeCode/components/HistorySidebar.vue`（859 行）。公共版多“项目设置（额外目录）”一块，“刷新”的文案键不同，脚本相差 174 行。Codex 的同名文件是转发壳；Antigravity 的 `utils/historyHydration.mjs` 是适配器，只是与公共件同名（附录 M：四家统一侧栏骨架，项目设置仅声明者显示，会话扫描同位置同开关，见 M.4） |
| Task Surface：任务条 | 无 | — | `claudeCode/components/taskBar/ClaudeTaskBar.vue`（368 行）、`claudeCode/composables/useClaudeTaskState.mjs`（715 行）。只挂在 Claude Code 的 TopDock 里，与编排面板是同一排的两个页签；其余三家没有任务条（附录 M：做成公共件里“声明了才出现”的能力，不为两家 CLI 补造，见 M.4、M.5） |
| Task Surface：技能与插件 | 无 | — | `claudeCode/components/ManageSkills.vue`（1036 行）、`ManagePlugins.vue`（549 行）。Codex 没有自己的实现，经 `../claudeCode/components/` 引用这两份（T1 基线里的跨 Provider 引用）。入口按钮只在两份私有的 `InputToolbar.vue` 里（附录 M：同上，入口收进 `/` 或加号菜单，位置统一） |
| Task Surface：会话指令 | `components/SessionInstructionDialog.vue`（329 行），Claude Code 与 Codex 在用 | — | 入口（“指令”按钮与启用开关）只在两份私有的 `InputToolbar.vue` 里。公共壳既没有入口，也没有挂这个对话框（附录 M：同上，入口收进 `/` 或加号菜单，位置统一） |
| Task Surface：编排与顶部信息坞 | `TopDock.vue`（192 行）、`OrchestratorPanel.vue`（578 行）；`utils/orchestrationMaterialization.mjs` | — | 无。四家都在用公共的 `TopDock` 与 `OrchestratorPanel`；Claude Code 把任务条与编排面板做成同一排的两个页签，其余三家只挂编排面板 |
| Metrics 展示 | `components/StatusBarMetrics.vue`（402 行）、`TokenMetaRow.vue`（70 行）；`composables/useAgentMetricsController.js`、`useAnimatedNumber.js`；`utils/agentMetricsMerge.mjs`（39 行）、`metricsDedupHelper.js`、`turnTokensAttachment.mjs`、`persistedMetrics.mjs`、`utils/metricsSnapshot.mjs`（183 行；阶段 3 新增：公共键 15 个与各家附加键的声明、`createMetricsAdapter()`（额外键、显示键、载荷映射、终值来源 `finalSource`）、`projectMetricsPayload`、`pickTurnTokenFields` / `pickTurnTokens`、等效判定；测试 `tests/metrics-snapshot.test.mjs`，已登记 `PUBLIC_MANIFEST`） | 主进程的各家翻译层（§3：公式不在本轮重写）；四家的指标 adapter（阶段 3 新增，名字不同、由本表登记）：`claudeCode/utils/claudeMetricsAdapter.mjs`（26 行，4 个额度附加键，`finalSource: 'given'`）、`codeX/utils/codexMetricsAdapter.mjs`（17 行，`finalSource: 'given'`）、`codeBuddy/utils/codebuddyMetricsAdapter.mjs`（19 行，`source`/`scope`/`_runId`，终值 `scope === 'turn-final'`）、`antigravity/utils/antigravityMetricsAdapter.mjs`（47 行，`contextUsed/contextSize → contextUsage/contextWindow` 映射，`source`/`scope`/`_runId` 等附加键，终值 `prompt_result` 优先、否则 `usage_update` 的 `turn-final`） | 四家都直接用公共的 `StatusBarMetrics`，没有同名副本。一处不同名的私有实现：`claudeCode/utils/claudeMetricsMerge.mjs`（41 行）的等效键比公共的 `agentMetricsMerge.mjs` 多 4 个账号额度字段。`codeX/utils/codexMetricsMerge.mjs` 是转发壳 |

不在五个能力域里、同样只有一份的公共件：

| 部件 | 公共实现 | 欠着的私有副本 |
| --- | --- | --- |
| 消息列表与工具卡 | `components/messages/` 下 18 个文件：`MessageList.vue`（209 行）、`MessageItem.vue`、`AssistantMessageBubble.vue`、`UserMessageBubble.vue`、`SystemMessageCard.vue`、`ToolMessageCard.vue`、`CurrentPlanOverview.vue`，`tools/` 下 8 个工具卡和 3 个 `.mjs`；`components/ToolIcon.vue`、`ToolStatusBadge.vue`、`DiffModal.vue`、`DiffSplitView.vue`、`SelectionCopyBtn.vue`；`tools/toolMeta.js`、`toolIcons.js`；`render.js` | Claude Code 有 12 个同名私有副本，都已分叉（按行比较相差 2 到 364 行）：`messages/MessageList.vue`（229 行）、`MessageItem.vue`（62 行）、`AssistantMessageBubble.vue`（105 行）、`UserMessageBubble.vue`（315 行）、`SystemMessageCard.vue`（174 行）、`ToolMessageCard.vue`（251 行），`messages/tools/` 下 `ToolBash.vue`（73 行）、`ToolGeneric.vue`（104 行）、`ToolRead.vue`（51 行）、`ToolThinking.vue`（37 行）、`ToolTodo.vue`（96 行）、`ToolWrite.vue`（65 行）。另有 7 个没有公共对应物的 Claude 专属文件：`messages/AskQuestionDialog.vue`（249 行）、`PlanReviewDialog.vue`（122 行）、`SpecialContentCard.vue`（319 行），`messages/tools/` 下 `ToolAgent.vue`（61 行）、`ToolAskQuestion.vue`（48 行）、`ToolPlan.vue`（77 行）、`ToolPowerShell.vue`（82 行）。Codex 的 20 个同名文件是转发壳，自有的只有 `messages/tools/ToolAskQuestion.vue`（43 行）、`updatePlanOverview.mjs`（37 行） |

`agentCommon/AgentPicker.vue`（107 行）在渲染端没有有效的引用方（`claudeCode/index.vue` 里的 import 已注释，`tests/agent-registry-contract.test.mjs` 仍读取它的源码）。`claudeCode/components/ClaudeSidebar.vue`（227 行）在全仓没有引用方；`claudeCode/components/BusyBanner.vue`（55 行）仍被 `claudeCode/index.vue` import，模板里的引用已注释掉。后两个文件不在归属表里。

### G.1.1 最终状态（2026-12-19，E.16 之后）

下面的归属表以最终代码为准（取代上文 2026-12-18 的现状快照；历史表格保留不改写）。公共实现都在 `agentCommon/` 下，并已登记进 `tests/codehub-common-ownership.test.mjs` 的 `PUBLIC_MANIFEST`（清单与目录一一对应，E.16 收口）。

| 能力域 / 部件 | 公共实现（最终） | 各 Provider 自带（最终） | 剩余欠账 |
| --- | --- | --- | --- |
| Composer：面板壳与声明 | `components/CliAgentPanelShell.vue`、`components/cliAgentPanelProfile.mjs`、`components/PanelTopBar.vue`、`components/ModelPalette.vue`、`components/SessionOptionsPopover.vue`、`components/ComposerQuotaPopover.vue`、`components/ComposerPlusMenu.vue`、`components/ComposerSlashPopup.vue`、`components/ComposerMentionPopup.vue`、`composables/{useModelPalette,useComposerCommands,useComposerAssist,useSessionInstruction}.js`、`utils/{modelDisplay,slashCommandSources,composerAssist,runModePresentation}.mjs` | 四家 `index.vue` 均为 `<CliAgentPanelShell :profile="…">` wrapper（`profile.ipc` 原生支持字符串桥名与函数适配器双模，壳显式接收 `messageItemComponent` prop）；各家 `panelProfile.mjs`；`claudeCode/`、`codeX/` 另有 `shellAdapters.mjs`（函数适配器直传 `profile.ipc`，零 `Object.prototype` 修改）与 `utils/*PanelRuntime.mjs`；CC 额外有 `utils/{claudeCommands,claudeHistoryMessages,claudeHistoryHydration,claudeToolMessage,sendRejection}.mjs`；CX 额外有 `utils/{codexCommands,codexPrompts,codexHistoryHydration,codexHistoryMessages,sendRejectionModel}.mjs`；CC/CX 的 AskQuestion / PlanReview 等经 `#dialogs` 挂载 | `onAgentEvent` 无诊断上报；`resolveEffortOptions` supportsOption 读写不一致；`handleProviderActivated` 统一应用默认选择；CC/CX 语言包缺键 |
| Composer：项目标签页 / 输入区 / 附件 / 历史侧栏 | `components/{ProjectTabs,HistorySidebar,ImageAttachmentBar,ImageLightbox,ScrollToBottom,ScrollToPrevMsg}.vue`、`composables/{useAgentTabs,useAgentHistory,useChunkedHistoryMount,useScheduledSessionRefresh,useSessionRefresh,useImageAttachments,useInputHistory,useTextareaAutosize,useSessionDraft,useStreamingText,useScrollBottom,useChatScrollState}.js`、`composables/{tabProviderAdapter,historyProviderAdapter}.mjs`、`utils/{projectTabSummary,tabHelpers,historyHelpers,historyHydration,historyHydrationAuthority,chatRecency,runtimeMessageTrim,localDraft,queuedInputFlush}.mjs`；managers：`components/managers/{ManagePlugins,ManageSkills,SessionInstructionDialog}.vue` | 各家用 `composables/use<Provider>{Tabs,History}.js` + 各家 history/metrics adapter；CC 保留 `components/messages/**` 共 10 个仍在生产闭包中的私有副本（旧 `MessageList`、`ToolAskQuestion` 与 `useImageAttachments` / `useScrollBottom` 转发壳已删除）；CX 仅保留 `utils/{functionCallToolPreview,sessionRouting,visibleUserMessages}.mjs` 3 个流/历史纯函数转发壳（`components/` 下全部 Vue 转发壳已删除）；AGY `utils/historyHydration.mjs` 为适配器 | CC 消息区 10 个同名副本（`KNOWN_DEBT.copy`）；CX 3 个流/历史工具转发壳（`KNOWN_DEBT.forwarder`）；CC 私有历史分页/裁剪提示与壳缺 load-more |
| Provider Settings：设置页与渠道 | `components/{SettingsPageShell,UsageMethodSection,AccountLoginSection,SettingsOptionsSection,ProviderChannelsSettings,ProviderChannelForm,CliEnvironmentSetting,ConfirmDialog}.vue`、`components/channelFields/ChannelField{Text,Secret,Url,Select,ModelSlots,Code}.vue`、`composables/useCliEnvironmentSetting.js`、`utils/{channelFormModel,channelFormDraft,channelListModel,apiBaseCatalog}.mjs`、`styles/{settings-page,settings-env}.scss` | 四家 `components/APISetting.vue` 改用公共设置件；新增各家 `utils/channelAdapter.mjs`（CC/CX/AGY/WB，四家均提供 read/write/validate/cleanProvider/clean）；CC 新增 `components/{ChannelTierMapping,ClaudeChannelFields}.vue`；CX 新增 `components/CodexChannelFields.vue`；CC/CX 旧 `ProviderForm.vue` / `SelectModel.vue` / `SlashPopup.vue` 历史死文件已删且测试断言已迁入真实适配器 | `ProviderChannelsSettings` 旧 `kind` shim 与 provider 名字面量仍待删（附录 B）；`cleanProvider` vs 契约 `clean` 命名；`UsageMethodSection` lead 样式；`AccountLoginSection` 固定 3 动作 |
| Task Surface：任务条 / 技能 / 插件 / 指令 / TopDock | `components/TopDock.vue`、`TaskPanel.vue`、`OrchestratorPanel.vue`、`AgentPicker.vue`、`utils/taskPanelState.mjs`、`managers/{ManagePlugins,ManageSkills,SessionInstructionDialog}.vue`（P-B0 搬家） | 四家统一声明 `taskSurface: createStandardTaskSurface()` 由壳默认渲染公共 `TaskPanel.vue`（旧 `ClaudeTaskBar.vue` 已删除，模板契约测试已迁至公共 `TaskPanel.vue`）；CC/CX 的插件 / 技能管理入口由壳加号菜单与 `#dialogs` 实例提供；CC 的 `AskQuestionDialog` / `PlanReviewDialog` 在 `#dialogs` | `ManageSkills.vue` 内既有 `codexSkills` 进度分支字面量待后续去品牌 |
| Metrics 展示 | `components/{StatusBarMetrics,TokenMetaRow}.vue`、`composables/{useAgentMetricsController,useAnimatedNumber}.js`、`utils/{agentMetricsMerge,metricsDedupHelper,turnTokensAttachment,persistedMetrics,metricsSnapshot,modelDisplay}.mjs/.js` | 四家 `utils/*MetricsAdapter.mjs`；`claudeCode/utils/claudeMetricsMerge.mjs`；各家状态栏都走公共壳的 `StatusBarMetrics` | WB 上下文环无数据（主进程未转发窗口大小）；AGY 页脚 `durationMs` 缺口；`buildCodexActiveModelSet` 只扫前 3 个 alternativeModels 与兜底模型 |
| 消息列表与工具卡 | `components/messages/` 公共文件（含 `ApiErrorCard.vue`、`ToolWorkbenchCard.vue`、`tools/ToolAgent.vue`、`tools/ToolAskQuestion.vue`、`tools/ToolOrchestrator.vue`、`tools/orchestratorCard.mjs`、`tools/subagentCard.mjs` 与 `OrchestrationReportContent.vue`）+ `ToolIcon/ToolStatusBadge/DiffModal/DiffSplitView/SelectionCopyBtn` + `tools/{toolMeta,toolIcons}.js`、`utils/{askQuestion.js,apiErrorParser.mjs,fileChangeDiff.mjs,toolWorkbenchModel.mjs}`、`composables/useRichMarkdownEnhancer.js`、`markdown/{mermaidBlock,mermaidRuntime,mathParser,mathRuntime}.js`、`render.js` 等 | CC 经 `:message-item-component="ClaudeMessageItem"` 显式挂载仍在生产闭包中的 10 个私有消息/工具卡副本（直接引用公共 `ApiErrorCard.vue` / `apiErrorParser.mjs`）+ 4 个 Claude 专属文件（`AskQuestionDialog` / `PlanReviewDialog` / `ToolPlan` / `ToolPowerShell`）；CX/AGY/WB 直接走公共 `MessageList` / `ToolMessageCard` / `ToolAgent` / `ApiErrorCard` | CC 仍在生产闭包中的 10 个消息/工具卡副本待后续第二档收敛 |

**新公共文件与 `PUBLIC_MANIFEST`（E.16 收口）**：契约 §2.1 的 21 个新增文件 + managers 搬家 2 个（`ManagePlugins.vue`、`ManageSkills.vue`）+ 已在清单的 `SessionInstructionDialog.vue` 全部登记；P-B0 的 `fc58b8e` 登记时共 23 个新增 / 搬家条目，D1 的 `dd3c63d` 缩小 KNOWN_DEBT 后清单仍与 `agentCommon` 目录一一对应。

### G.2 守卫测试的已知欠账基线

提交 `3189909` 上，四家目录下与公共件同名的文件共 45 个，全部登记在守卫测试的基线里：

2026-12-19（E.16 之后，提交 `dd3c63d`）实际为 42 个（私有副本 14、转发壳 27、适配器 1）：私有副本从 17 减为 14（`claudeCode/components/ConfirmDialog.vue`、`HistorySidebar.vue`、`ProjectTabs.vue` 已删除），其余条目不变。以下保留 3189909 时的原始分类记录：

- 私有副本 17 个，都在 `claudeCode/`：`components/ConfirmDialog.vue`、`HistorySidebar.vue`、`ImageAttachmentBar.vue`、`ImageLightbox.vue`、`ProjectTabs.vue`，以及 `components/messages/` 下的 12 个（见 G.1）。
- 转发壳 27 个，只把公共件转出去、不含实现：`codeX/` 下 25 个（`components/HistorySidebar.vue`、`ProjectTabs.vue`、`components/messages/` 下 18 个、`utils/` 下 5 个），`claudeCode/composables/useImageAttachments.js`、`useScrollBottom.js`。Codex 的 `MessageList.vue`、`MessageItem.vue`、`ToolMessageCard.vue` 三个各包一层公共组件，其中 `ToolMessageCard.vue` 注入的是 Claude Code 的 `ToolAgent.vue`。
- 适配器 1 个：`antigravity/utils/historyHydration.mjs`。

2026-12-21 同步（`8ae21a0` 的公共件登记；只改测试/文档，不影响已打包的 `1.4.9-wb.11` 产物）：

- `PUBLIC_MANIFEST`「消息列表与工具卡」新增 `ToolAskQuestion.vue`（`components/messages/tools/`）与 `askQuestion.js`（`utils/`）；两者均在 `agentCommon` 且无 provider 硬编码。
- `PUBLIC_MANIFEST`「Task Surface」新增公共置顶任务面板 `TaskPanel.vue`（`components/`）与跨四家归一化状态机 `taskPanelState.mjs`（`utils/`），四家统一接入 `taskSurface`，Codex 原列表内嵌 `planOverview` 并入置顶 `TaskPanel`。
- 登记后同名守卫命中 CC/CX 目录下旧 `ToolAskQuestion.vue`，`KNOWN_DEBT.copy` 增 2 条：`claudeCode/components/messages/tools/ToolAskQuestion.vue`、`codeX/components/messages/tools/ToolAskQuestion.vue`。两文件当前已不再被公共卡引用，待后续删除时同步缩小基线。
- `tests/codehub-common-ownership.test.mjs` 全通过；本登记为 `1.4.9-wb.11` 全量门禁中该失败项的事后补齐。

2026-12-21 自动编排汇报完整性修复同步：

- `PUBLIC_MANIFEST`「消息列表与工具卡」新增 `OrchestrationReportContent.vue`（`components/messages/`），统一长汇报的显式预览与“展开查看完整汇报”交互；完整原文仍保存在消息数据中。
- Claude 私有 `UserMessageBubble.vue` 与公共 `UserMessageBubble.vue` 均只引用该公共件，没有新增同名私有副本，`KNOWN_DEBT` 不增加。

2026-12-21 统一权限 / 执行模式 UI 同步：

- `PUBLIC_MANIFEST`「Composer」新增 `runModePresentation.mjs`（`utils/`），只含 Provider 无关的显示语义、locale key 与排序；四家原生 id 仍留在各自 profile / adapter，`KNOWN_DEBT` 不增加。

2026-12-22 多会话编排一等公民卡片同步：

- `PUBLIC_MANIFEST`「消息列表与工具卡」新增 `ToolOrchestrator.vue` 与 `orchestratorCard.mjs`（`components/messages/tools/`），统一四家流式与历史恢复下 `mindcraft-orchestrator` / `mindcraft-orchestrator-readonly` 全套 6 个工具的专属视觉卡片与点击跳转；Provider 图标与标签动态取自 `agentRegistry`，`KNOWN_DEBT` 不增加。

2026-12-22 多会话高并发与长回合性能同步：

- `PUBLIC_MANIFEST`「历史侧栏」新增 `runtimeMessageTrim.mjs`（`utils/`），为 `CliAgentPanelShell.vue` 提供长回合（100+ 步工具调用）运行期高低水位迟滞裁剪纯函数（保留 `pending` / `requestId` 交互审批卡与当前流式气泡，自动维护裁剪提示条），`KNOWN_DEBT` 不增加。

2026-12-22 第一档公共底座收敛与死代码清理同步：

- **消除全局副作用**：`cliAgentPanelProfile.mjs` / `CliAgentPanelShell.vue` 支持 `profile.ipc` 字符串桥名与函数适配器双模直传，彻底移除 `claudeCode/shellAdapters.mjs` 与 `codeX/shellAdapters.mjs` 对 `window.electronAPI` / 原型链的 `Object.defineProperty` 注入；`CliAgentPanelShell.vue` 显式透传 `messageItemComponent` 至 `<MessageList>`，移除 `claudeCode/index.vue` 中 `ClaudePanelMessageBridge` 对 `PublicMessageList.props.messageItemComponent.default` 的全局静态篡改。
- **跨 Provider 越界引用清零**：`ToolAgent.vue` 下沉至 `agentCommon/components/messages/tools/ToolAgent.vue` 并登记入 `PUBLIC_MANIFEST`「消息列表与工具卡」，`tests/provider-architecture-boundary.test.mjs` 的 `BASELINE.crossProvider` 收紧至 `0`。
- **死文件清理与 `KNOWN_DEBT` 收敛**：经全仓生产入口闭包核验，清理 `claudeCode/**` 与 `codeX/**` 下 39 个 100% 零生产可达的历史死文件与空转发壳（3,545 行，外加 `ToolAgent.vue` 61 行下沉公共目录）；`tests/codehub-common-ownership.test.mjs` 的 `KNOWN_DEBT` 从 41 项缩减至 14 项（`copy` `13 -> 10`、`forwarder` `27 -> 3`、`adapter` `1 -> 1`，`FORWARDER_MAX_LINES` `10 -> 8`）。

2026-12-22 公共结构化报错卡片同步：

- `PUBLIC_MANIFEST`「消息列表与工具卡」新增 `ApiErrorCard.vue`（`components/messages/`）与 `apiErrorParser.mjs`（`utils/`），统一拆解四家执行器/API/反代网关报错（含双层转义与截断 JSON、502/504 HTML 与密钥脱敏）并适配四套主题，公共与 Claude 消息组件共同引用，`KNOWN_DEBT` 不增加。

2026-12-22 公共应用更新状态机同步（`1.5.1` 热修复）：

- `PUBLIC_MANIFEST`「Provider Settings」新增 `useAppUpdater.js`（`composables/`），统一首页（`src/views/Home.vue`）与设置页（`SystemSettings.vue`）的手动检查更新状态机、最小 loading 展示时长、最新检查时间与 watchdog 兜底，`KNOWN_DEBT` 不增加。

2026-12-23 本地离线流式语音输入公共组件同步：

- `PUBLIC_MANIFEST`「Composer」新增 `VoiceMicButton.vue`（`components/`）与 `useVoiceDictation.js`（`composables/`），统一项目「对话输入」（`CliAgentPanelShell.vue`）、「单独问」（`SideAskComposer.vue`）及轻量对话输入框的离线流式听写、光标感知拼接、两段式静音收麦、`Alt+V` 轻敲连续/长按对讲与按需模型下载浮层；「Provider Settings」新增 `VoiceInputSettings.vue`（`components/`）接入 `SharedSettings.vue`「语音输入」专栏，`KNOWN_DEBT` 不增加。

2026-12-24 方案 B 工具操作工作台同步：

- `PUBLIC_MANIFEST`「消息列表与工具卡」新增 `ToolWorkbenchCard.vue`（`components/messages/`）与 `toolWorkbenchModel.mjs`（`utils/`）。纯函数投影只在渲染层聚合连续底层工具，保留思考、编排、子智能体、计划、提问和协议错误独立成行；卡片复用四家既有详情，提供运行中单舞台、完成摘要、左目录右舞台、分类筛选及默认倒序/正序切换，`KNOWN_DEBT` 不增加。

2026-12-24 子智能体卡片公共模型同步：

- `PUBLIC_MANIFEST`「消息列表与工具卡」补充登记 `subagentCard.mjs`（`components/messages/tools/`），与既有公共 `ToolAgent.vue` 归属一致，`KNOWN_DEBT` 不增加。

2026-12-24 对话 JSON 结构化视图同步：

- `PUBLIC_MANIFEST`「消息列表与工具卡」新增 `markdown/jsonBlock.js`，统一四家项目会话、轻量对话、编排与子代理卡片的 JSON 双视图 HTML、层级折叠和全局偏好交互；Provider 无私有副本，`KNOWN_DEBT` 不增加。

2026-12-24 四家后台任务顶部面板同步：

- `PUBLIC_MANIFEST`「Task Surface」新增 `BackgroundTasksPanel.vue`（`components/`）与 `backgroundTasksModel.mjs`（`utils/`）。公共纯函数统一 Claude Code 显式运行态和四家消息流中的后台命令、后台子代理与定时任务生命周期，`TopDock` 与状态栏共用同一计数；面板使用纯静态状态点并支持定位来源工具卡片，`KNOWN_DEBT` 不增加。

2026-12-24 历史会话子母集折叠树同步：

- `PUBLIC_MANIFEST`「历史侧栏」新增 `sessionHierarchyModel.mjs`（`utils/`），以会话身份别名维护纯视觉单层子母关系、折叠记忆、防环拍平、聚合活跃排序与手动解除保护；项目状态与本地镜像双写，不改 CLI 会话文件，`KNOWN_DEBT` 不增加。

2026-12-25 双向弹性历史按页加载与 DOM 回收同步：

- `PUBLIC_MANIFEST`「历史侧栏」新增 `elasticHistoryWindow.mjs`（`utils/`），以非响应式有界 LRU 缓冲池（8 会话 × 1200 条）统一四家面板的首屏尾窗分流、运行期裁剪入池恢复、上拉/点击按页加载与回底/发送/切会话自动回收到 60 条 DOM；不写入 `panel-state` / SQLite，`KNOWN_DEBT` 不增加。

### G.3 规则

1. **新的界面能力先落到 `agentCommon`。** 先在公共件里实现并补独立测试，再由各家的 adapter、panel profile 或命名 slot 接入。四家目录里不新增公共件的副本，也不从另一家目录引用组件来获得“公共风格”（architecture §3.3、ui-contract §2）。新增公共件时同步改两处：G.1 的归属表和守卫测试里的清单。
2. **守卫测试。** `tests/codehub-common-ownership.test.mjs`，登记在 `npm test` 第 1 段，纯文件扫描，不加载项目模块。四条规则：
   - 清单与目录一一对应。清单是 `agentCommon` 下全部 `.vue` / `.js` / `.mjs` 的文件名（提交 `3189909` 上 116 个），按能力域分组。目录里出现未登记的公共件、清单里的文件名已不存在、两个公共件重名，都失败。
   - 四家目录下出现与清单同名的 `.vue` / `.js` / `.mjs` 文件即失败，报出文件和对应的公共件。
   - 已知欠账基线必须与实际命中完全一致：多出来的文件失败，基线里已不存在的条目也失败。欠账只能减不能漏。
   - 标为转发壳的条目必须不含 `<style>` 且不超过 8 行，防止在已登记的同名文件里写实现。

   守卫只查文件名。与公共件不同名的私有实现（`InputToolbar.vue`、`SlashPopup.vue`、`MentionPopup.vue`、`ProviderForm.vue`、`claudeMetricsMerge.mjs` 等）由 G.1 登记，不在守卫里；样式文件和 `.cjs` 也不查。import 关系由 `tests/provider-architecture-boundary.test.mjs` 管。
3. **记录方式。** 实施过程不再往本方案追加按日期的日志；做了什么、做到哪，以提交号为准。阶段记录只在退出条件达成时写一段：对照该阶段的退出条件逐条给出证据（提交号、门禁数字、真实回归结果）；没达成的不写。
4. **E.8 的处理。** E.8 里 2026-12-18 的两段“追加”和此前的做法记录保留为历史，原样不改写。它们说明当时改了什么，不作为现行规则引用；现行规则是本节和 §3–§6。

## 附录 H：阶段 4 逐家清单（2026-12-18）

本附录把 §4 的阶段 4 拆到每一家，依据是 §3、§4、§6 和对提交 `3189909` 的代码统计；顺序按 F.4 第 5 条，先 Codex，后 Claude Code。F.4 第 3 条的阶段 1 没有补完之前不开始。清单里的状态都来自两家现有的实现；做没做到以提交号和真实回归结果为证，不往本方案追加过程日志（G.3）。

### H.1 两家共同的做法

- **一次只切一家。** Codex 的两步都切换完、真实回归通过之后，才开始 Claude Code（§4：一家完成全量与真实回归后才开始下一家）。两家的改动不放进同一个提交。
- **接入处只有一处。** 四家的面板和设置页只在 `packages/agent/src/registry/agentRegistryComponents.js` 里登记：`panel` 一行指向 `<provider>/index.vue`，`settings` 一行指向 `<provider>/components/APISetting.vue`。面板对宿主暴露的方法是 `projectTabData`、`activeProjectId`、`createProject`、`switchProject`、`deleteProject`、`refreshSessions`、`cancelScheduledRefresh`、`ready`，公共壳与两家私有面板相同。
- **每家分两步，各自一个提交。** 第一步换面板入口，第二步换设置页。公共壳对设置页只用 `openSettings()` 和 `providerActivated` 事件，两家现有的 `APISetting.vue` 都有，所以第一步原样带着旧的设置页。
- **回退边界。** 切换提交只改接入处那一行：旧实现的文件一个都不动，新实现以新增文件进入该家目录。回退就是把那一行改回去，或者还原那一个提交，不涉及公共件、主进程和另一家。旧文件保留到各家的删除条件满足。
- **切换前先补基线。** E.5“仍缺”一列里被这次切换触及的行为，先在旧实现上记下操作步骤和预期结果，否则切换后的失败无法与切换前对照（阶段 0 的退出条件）。E.7 里这一家仍未处理的问题也一并记下现状。
- **按源码断言的测试随这家一起迁移。** 这些测试读取旧面板的源码，切换后要改为对公共件或 adapter 的断言，不能直接删掉。读 `codeX/index.vue` 的有 8 个，读 `codeX/components/` 的有 10 个；读 `claudeCode/index.vue` 的有 11 个，读 `claudeCode/components/` 的有 11 个。
- **换设置页之前先改 handler。** 公共渠道列表和表单依赖主进程的语义，两家现在的 handler 与它不一致（E.2；`tests/provider-handlers-characterization.test.cjs` 固定了现状）：
  - 编辑时 Key 留空保留原秘密。Claude 已满足；Codex 现在把留空的 Key 存成空串。
  - 复制由主进程按来源 id 复制秘密。两家现在都是渲染端拿着明文 Key 复制整行再写回；按 `copyFromId` 复制的处理只在 `shared/providerChannelHandlers.js`，只有 Antigravity / WorkBuddy 的 handler 在用。
  - `SET` 不改变使用中的渠道，只有 `ACTIVATE` 改变。Claude 已满足；Codex 的 `SET_PROVIDERS` 是整表直写。

  这是 §3 的“Provider CRUD 改语义命令”：保留旧 IPC 适配，秘密和 active 事务单独验收。handler 的改动放在单独的提交里，先于换设置页；那个测试不在任何门禁里，改 handler 前后各单独运行一次。

  Codex handler 已对齐（提交号见 `git log -1 --format=%h -- packages/agent/electron/codex/providerChannels.js`）：留空保留原秘密、按来源 id 复制都复用 `shared/providerChannelHandlers.js` 的 `mergeProviderSecrets`（`codex/providerChannels.js`）；`SET_PROVIDERS` 按 id 跟踪使用中的渠道，旧设置页经显式 `activeIdx` 启用是保留的旧 IPC 适配（Codex 无 ACTIVATE 通道）；GET 仍明文回传，换设置页时切 `publicPayload`（注意 `tomlText` 内嵌的 token）。用例在 `tests/codex-provider-channel-handlers.test.cjs`（`npm test` 与 contract 都跑）。

### H.2 Codex（先做）

**切换面板之前公共件必须覆盖的状态。** 每一条都是 Codex 现有实现里有、公共件在 `3189909` 上还没有的；缺任何一条就不切换。

| # | Codex 现有实现里的状态 | 现有实现 | 公共件现状 |
| --- | --- | --- | --- |
| 1 | 工具栏右侧：网络访问开关；文件访问权限下拉（`read-only`、`danger-full-access`，当前值是旧配置迁移来的 `workspace-write` 时如实多出这一项）；网页搜索模式下拉（`disabled`、`cached`、`live`） | `codeX/components/InputToolbar.vue` | 公共壳工具栏固定是模型 / 运行模式 / 思考强度三个下拉，profile 必须声明 `runModes`；Codex 没有运行模式 |
| 2 | 工具栏左侧：插件、技能按钮，“指令”按钮与启用开关 | 同上 | 公共壳只有附件、`@`、`/` |
| 3 | 面板顶栏：点当前目录在文件管理器里打开；切换到 Claude Code | `codeX/components/CodexToolbar.vue` | 公共壳没有顶栏 |
| 4 | 输入恰为 `/` 时弹层显示模型分组：切换模型、Reasoning 档位（随 CLI 版本变化，不支持 `max` / `ultra` 时显示版本提示） | `codeX/components/SlashPopup.vue` | `ComposerSlashPopup.vue` 只有命令列表 |
| 5 | 模型与 Reasoning 的选择弹窗 | `codeX/components/SelectModel.vue` | 无 |
| 6 | 应用内命令：`/new`、`/model`、`/plugins`、`/skills`、`/compact` 在应用内处理，`/plan` 切换计划模式，`/init`、`/review` 注入指令，`/clear` 提示已停用 | `codeX/index.vue` 的 `dispatchLocalSlashCommand` | `useComposerAssist.js` 的命令清单只来自 CLI 的报告，没有应用内命令 |
| 7 | 大历史的“安全模式”：先不加载，显示“安全模式”和“加载历史”“新建对话”按钮，期间输入框禁用 | `codeX/index.vue` 的 `isActiveTabHistoryDeferred`、`loadDeferredHistory`；`codeX/utils/historyLoadSafety.mjs` | 公共壳没有这个状态 |
| 8 | 消息列表上方的当前计划总览，可跳转、可关闭 | `codeX/index.vue` 的 `currentPlanOverview`、`dismissPlanOverview`、`jumpToMessage`；`codeX/components/messages/tools/updatePlanOverview.mjs` | 公共壳给消息列表固定传 `:currentPlanOverview="null"` |
| 9 | 历史侧栏里项目额外目录的添加与移除 | `codeX/index.vue` 的 `addProjectDirectory`、`removeProjectDirectory` | 公共 `HistorySidebar.vue` 已有 `projectAdditionalDirs` 和 `addDirectory`，公共壳没有接 |

**换设置页之前要定下来的。** Codex 的渠道表单（`codeX/components/ProviderForm.vue`）里有、公共 `ProviderChannelForm.vue` 里没有的：备用模型三项，API 格式（`responses`、`chat`），`auth.json` 与 `config.toml` 编辑区和格式化按钮，Key 旁边的“申请 Key”链接。两边都有的是名称、Key（显隐）、地址预设、模型、Reasoning。渠道列表的“从本地配置覆盖”、设置页的“修复 CLI 配置”是进公共件还是留作 Codex 专有，也要在切换前定下来。

**切换步骤（Codex）：**

1. 上表 9 条在公共件里补齐，各有独立测试（F.4 第 3 条的阶段 1）；`npm test`、`npm run test:contract` 通过。
2. 按 H.1 补基线。E.5 里 Codex 仍缺基线的几项这次都要走到：真实 CLI 的多轮 / 中断 / 续聊，图片链路，运行模式链路，权限往返，重开恢复，渲染端增删改启用的完整往返，删除后不复活。
3. 按 Antigravity / WorkBuddy 的接法，在 `codeX/` 下新增 panel profile 和面板入口：`createCliAgentPanelProfile()` 的 composables 接现有的 `useCodexAgentStream.js`、`useCodexTabs.js`、`useCodexHistory.js`，`effort.source` 用公共 profile 已支持的 `cli-version`；设置页先传现有的 `codeX/components/APISetting.vue`。
4. 切换提交只改 `agentRegistryComponents.js` 里 `codex.panel` 的一行。Claude Code 的文件不动。
5. 跑下面的回归清单。
6. 换设置页（H.1 的 handler 条件满足之后）：新的设置页以新增文件进入 `codeX/components/`，嵌入公共的 `ProviderChannelsSettings`、`ProviderChannelForm`、`CliEnvironmentSetting`。Codex 专有、可以留在这一页的：默认文件权限、默认网络访问、默认网页搜索、上下文窗口，“修复 CLI 配置”。切换提交只改 `codex.settings` 一行，以及新入口传给公共壳的 `settingsComponent`。

**回退（Codex）。** 面板这一步把 `codex.panel` 改回 `../components/codeX/index.vue`；设置页这一步把 `codex.settings` 和 `settingsComponent` 改回 `codeX/components/APISetting.vue`。handler 的提交单独回退。

**真实回归清单（Codex）。** 自动化门禁（§5）之外，全部通过并记下提交号才算这一家走完：

- 真实 Electron（§5）：隔离 userData 的首次配置；已有用户配置的只读迁移副本；与 Claude Code 同主题、同窗口的 UI 对照；添加、编辑、复制、删除、启用和重开；未配置、加载失败和正常状态；首次发送前模型 / reasoning 可选；已有会话恢复和连续发送。
- 真实 CLI / 渠道（§5）：至少一轮真实回复；验证 active Provider、模型和 reasoning 的实际请求；权限、图片和中断按 Codex 的支持矩阵；账号 / API 不互借凭据；不自动触发账号登录，不输出秘密。
- §2.2 逐行：已有会话打开、连续多轮、中断和续聊；新建会话、图片、工具卡、权限和运行模式；模型与 reasoning 显式选择、默认值和重开恢复；多渠道添加、编辑、复制、启用和秘密保留；Metrics live / final、历史恢复、context 和 Home 汇总；官方 transcript、session binding 和删除后不复活；真实打包应用中的启动和发送。
- 上表的状态在真实界面里各走一遍：三个开关在真实会话里生效；`/plan` 与计划总览；大历史的安全模式；项目额外目录。

**旧实现什么时候才能删（Codex）。**

- 对象：`codeX/index.vue`；`codeX/components/` 下的 `InputToolbar.vue`、`SlashPopup.vue`、`MentionPopup.vue`、`SelectModel.vue`、`CodexToolbar.vue`、`ProviderForm.vue`、`APISetting.vue`；切换后不再被引用的 `codeX/utils/`、`codeX/composables/` 文件。
- 条件：两步都已切换；上面的回归清单全部通过并记下了提交号，其中包含真实打包应用里的启动和发送；除了这些旧文件之外，没有别的源码或测试再引用它们。
- 删除是单独的提交，只含这一家的旧文件、守卫基线的缩小（删掉转发壳条目）和 G.1 的更新。
- Codex 现在经 `../claudeCode/components/` 引用 Claude Code 的 `ManagePlugins.vue`、`ManageSkills.vue`、`ToolAgent.vue`。切换后这三处引用在哪里，在切换提交的说明里写明。T1 基线登记的是 `codeX/index.vue` 的行号，引用处换了文件就同步改那条基线的文本，不算新增缺口。

### H.3 Claude Code（后做）

**切换面板之前公共件必须覆盖的状态。** 每一条都是 Claude Code 现有实现里有、公共件在 `3189909` 上还没有的；缺任何一条就不切换。

| # | Claude Code 现有实现里的状态 | 现有实现 | 公共件现状 |
| --- | --- | --- | --- |
| 1 | 工具栏：运行模式下拉（`ask_before_edits`、`edit_automatically`、`plan_mode`）；插件、技能按钮；“指令”按钮与启用开关 | `claudeCode/components/InputToolbar.vue` | 公共壳的运行模式下拉按 profile 的 `runModes` 生成；没有插件、技能、指令入口 |
| 2 | 面板顶栏：当前目录；切换到 Codex | `claudeCode/components/ClaudeToolbar.vue` | 公共壳没有顶栏 |
| 3 | `/` 弹层的模型分组：切换模型、五档档位（`low` 到 `max`）、Thinking 开关；远程命令加载中的提示 | `claudeCode/components/SlashPopup.vue`、`claudeCode/composables/useSlashCommands.js` | `ComposerSlashPopup.vue` 只有命令列表 |
| 4 | 命令清单：应用内 5 条（`/model`、`/memory`、`/plugins`、`/skills`、`/commands`）与本机 Claude CLI 的命令、本地技能合并，`/clear` 过滤掉 | `claudeCode/composables/useSlashCommands.js` | `useComposerAssist.js` 的命令清单只来自 CLI 的报告 |
| 5 | 等级选择弹窗（Haiku、Sonnet、Opus、Reasoning；只选等级，不改模型） | `claudeCode/components/SelectModel.vue` | 无 |
| 6 | 任务条：后台任务、计划项、执行项，与编排面板同排两个页签 | `claudeCode/components/taskBar/ClaudeTaskBar.vue`、`claudeCode/composables/useClaudeTaskState.mjs` | 任务条没有公共件；公共壳只挂编排面板 |
| 7 | 消息区：Claude 专属的工具卡与对话框（提问、计划评审、子 Agent、PowerShell）、专有内容卡；压缩摘要的处理；历史里应用内命令回显的过滤 | `claudeCode/components/messages/` 下 19 个文件；`claudeCode/index.vue` 的 `extractCompactSummary`、`isLocalCommandWrapper`、`stripLocalCommandTags` | 公共 `MessageList.vue` 没有这些内容的挂载点，公共壳没有 `<slot>` |
| 8 | 历史侧栏 | `claudeCode/components/HistorySidebar.vue` | 公共版的模板比它多“项目设置（额外目录）”一块，“刷新”的文案键不同，脚本相差 174 行；公共壳传 `:show-project-settings="false"` |
| 9 | Metrics 的等效判定含 4 个账号额度字段 | `claudeCode/utils/claudeMetricsMerge.mjs` | 公共 `agentMetricsMerge.mjs` 的等效键不含这 4 个字段，公共壳用的是公共版 |
| 10 | 状态栏：后台任务数、短格式的模型名 | `claudeCode/index.vue` 传给 `StatusBarMetrics` 的 `background-task-count`、`model-display` | 公共 `StatusBarMetrics.vue` 已有这两个 prop，公共壳没有传 |

**换设置页之前要定下来的。** Claude 的渠道表单（`claudeCode/components/ProviderForm.vue`）里有、公共 `ProviderChannelForm.vue` 里没有的：官网链接，分级模型四项（Haiku、Sonnet、Opus、Reasoning），主档位，权限策略（`ask`、`allow_all`、`read_only`），默认语言，config.json 编辑区（格式化按钮和 `hideAttribution`、`teammates`、`toolSearch`、`disableAutoUpgrade` 四个开关），Key 旁边的“申请 Key”链接。两边都有的是名称、备注、Key（显隐）、地址预设、Reasoning。设置页的 WebFetch 预检、自动压缩窗口、“修复 ClaudeCode 配置”和渠道列表的“从本地配置覆盖”，是进公共件还是留作 Claude 专有，也要在切换前定下来。附录 B 的“单次任务步数上限”设置项排在这一步一并做，或者提前作为独立小改动；动手前二选一。

**切换步骤（Claude Code）：**

1. Codex 的两步都已切换，H.2 的回归清单全部通过并记下了提交号。
2. 上表 10 条在公共件里补齐，各有独立测试；`npm test`、`npm run test:contract` 通过。
3. 按 H.1 补基线。E.5 里 Claude 仍缺基线的几项这次都要走到：真实 CLI 的多轮 / 中断 / 续聊，图片链路，权限往返，重开恢复，渲染端增删改启用的完整往返，删除后不复活。E.7 第 1 项（打开历史会话时状态栏指标可能不出现）、第 7 项（恢复的项目标签切回来时侧栏为空）记下现状。
4. 按 Antigravity / WorkBuddy 的接法，在 `claudeCode/` 下新增 panel profile 和面板入口；设置页先传现有的 `claudeCode/components/APISetting.vue`。
5. 切换提交只改 `agentRegistryComponents.js` 里 `claudeCode.panel` 的一行。
6. 跑下面的回归清单。
7. 换设置页（H.1 的 handler 条件满足之后）：新的设置页以新增文件进入 `claudeCode/components/`，嵌入公共的渠道列表、渠道表单与环境区，Claude 专有的选项行与修复操作留在这一页。切换提交只改 `claudeCode.settings` 一行，以及新入口传给公共壳的 `settingsComponent`。

**回退（Claude Code）。** 面板这一步把 `claudeCode.panel` 改回 `../components/claudeCode/index.vue`；设置页这一步把 `claudeCode.settings` 和 `settingsComponent` 改回 `claudeCode/components/APISetting.vue`。handler 的提交单独回退。

**真实回归清单（Claude Code）。** 与 H.2 相同的三组（真实 Electron、真实 CLI / 渠道、§2.2 逐行，UI 对照的另一方换成 Codex），另加在真实界面里各走一遍：

- 三种运行模式与权限策略在真实会话里生效；Thinking 开关。
- `/` 弹层里的模型分组；本机 CLI 的命令与本地技能出现在清单里。
- 任务条；提问与计划评审对话框；自动压缩窗口。
- 订阅账号下状态栏的账号额度显示（额度只在账号模式下有，见附录 B）。

**旧实现什么时候才能删（Claude Code）。**

- 对象：`claudeCode/index.vue`；G.1 里列出的私有副本与 Claude 专属文件；`claudeCode/utils/claudeMetricsMerge.mjs`；切换后不再被引用的 `claudeCode/utils/`、`claudeCode/composables/` 文件。
- 条件与 Codex 相同：两步都已切换；回归清单全部通过并记下了提交号，其中包含真实打包应用里的启动和发送；没有别的引用。删除是单独的提交，并更新守卫基线和 G.1。
- `ManagePlugins.vue`、`ManageSkills.vue`、`messages/tools/ToolAgent.vue` 在 Codex 还引用它们的时候不算“这一家的旧实现”。Codex 切换后如果还在引用，这三个文件上提为公共件（G.3 第 1 条），或者保留到阶段 5 随 T1 基线的三条跨 Provider 引用一起处理。

## 附录 I：WorkBuddy 协议与端点事实（2026-12-18）

本附录记录 2026-12-18 两项查证的结论：WorkBuddy（CodeBuddy CLI）支持哪些请求格式、`--effort` 的去向、经 MindCraft 模型服务的结果，以及四家 API 地址预设的核对。只写结论、证据位置和出处。查证对象是本机 npm 全局的 `@tencent-ai/codebuddy-code` 2.185.0；下文的“行 : 列”都指它的 `dist/codebuddy-headless.js`，应用侧的行号按提交 `cd83526`。端到端结果来自隔离 HOME 下的真实 Key 实测。脚本和脱敏输出在 `test-results/wb-protocol/report.md`、`test-results/api-presets/report.md` 及其同目录（git 忽略目录，不含 Key）；括号里的用例编号指那里的用例。

### I.1 三种格式的结论

应用现在的调用方式是 `codebuddy -p --output-format stream-json --verbose --model <型号>`，只注入 `CODEBUDDY_API_KEY`、`CODEBUDDY_BASE_URL` 两个环境变量（`packages/agent/electron/codebuddy/cliTransport.js:115-116`）。

| 格式 | 结论 | 怎么选 | 证据 |
| --- | --- | --- | --- |
| OpenAI Chat Completions | 支持，是默认。应用现在的注入方式永远走它 | 不用选。请求是 `POST {CODEBUDDY_BASE_URL}/chat/completions` | 格式只看型号配置的 `api` 字段，认的值是 `openai-responses`、`openai-codex-responses`、`azure-openai-responses`（5372:391122）；别的值或没有型号配置都按 Chat 处理（`createModelChain` 1932:96248 起；`isOpenAIResponsesApi` 5372:391202）。只给两个环境变量时发出的请求都是 OpenAI Chat 请求体（接收池用例 S1–S5、S8–S13） |
| OpenAI Responses | 支持，有条件：必须有一条型号配置把 `api` 写成上面三个值之一。只给环境变量选不了 | `models.json` 条目，或环境变量 `ACC_PRODUCT_CONFIG_V3` 内联同样的条目；请求发往 `{url}/responses` | 模型实现只有 `OpenAIChatCompletionsModel` 和 `OpenAIResponsesModel` 两个类（9356:518372），Responses 的请求路径在 `responses.create`（9356:303474）；型号配置由 `CustomModelsProductProvider`（7163:79831）和 ACC 提供者（7163:89098）读入。端到端 R1、X1b、X2、X3 回复 “OK”；只给环境变量的 E3 发的是 `/api/v1/chat/completions`，403 |
| Anthropic Messages | 不支持：没有开关、环境变量或参数，安装包里没有 Anthropic 客户端 | 无。把地址改到 `/v1/messages` 也只会发出 OpenAI Chat 的请求体 | `dist/` 下 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`/v1/messages`、`anthropic-version` 都是 0 处；`ANTHROPIC_API_KEY` 只有 1 处，在日志打码的敏感变量名单里（1524:10324）。`anthropic-messages` 出现 333 次，全部是内置型号目录的元数据（5372 行），没有代码拿它做比较。端到端 A1–A4 都拿不到回复 |

**取基址、取 Key、放鉴权头**（`createModelChain` 1932:95972 起）：型号配置里有 `url` 就用 `url`；否则有 `CODEBUDDY_BASE_URL` 就原样用它，不拼 `/v2`，带子路径就接在子路径后，已经带 `/chat/completions` 时不重复；都没有才落到产品端点加 `/v2`（`resolveModelBaseURL` 1932:92098）。Key 的取值顺序是型号配置的 `apiKey`、登录态、`settings.env.CODEBUDDY_API_KEY`、进程环境 `CODEBUDDY_API_KEY`（`resolveConfiguredApiKey` 1932:39364）。请求同时带 `Authorization: Bearer` 和 `X-API-Key` 两个头，值相同（1932:41903；常量 `API_KEY_HEADER` 7120:54011）。

**出处：**

- 包内自带文档 `dist/web-ui/docs/en%2Fcli%2Fmodels.md` 第 100 行：“Currently only supports OpenAI interface format API”。同文件第 92、353–387 行是 `models.json` 和 `"api": "openai-responses"` 的写法。
- 包内 `CHANGELOG.md` 2.163.0（2026-10-09）：自定义模型支持 OpenAI Responses API，`models.json` 中的模型可设置 `"api": "openai-responses"`，请求改发 `{url}/responses`。
- 包内 `env-vars.md` 第 412 行的 DeepSeek 例子写着“兼容 Anthropic 协议”，但例子给的基址实测发的是 `{基址}/chat/completions`（S10）；2.191.3 的文档里这句已经没有了。以代码为准。
- 历史方案 `docs/archive/codebuddy-provider-plan.md` 的 A.7（纯环境变量路径）、A.8（`models.json` 的 `api:"openai-responses"`）与本次结论一致。

**其它注入入口，逐项查过：**

- 只给 `ANTHROPIC_*` 或 `OPENAI_*` 环境变量：CLI 不读，一个请求都没发出，基址落到自家网关 `https://www.codebuddy.ai/v2`，结果 “Authentication required”（S6、S7）。
- `--settings '{"env":{…}}'` 和 `~/.codebuddy/settings.json` 的 `env`：等价于设那两个环境变量，同样只会 Chat（S8、S13）。`settings.json` 的全部合法键（3390:100652）里没有协议相关的键。
- 命令行：没有选协议的参数，相关的只有 `-H/--header`、`--settings`、`--system-prompt`、`--model`、`--effort`（`codebuddy --help`）。
- 型号配置里 `useCustomProtocol: true`：只让 `url` 原样使用，请求体仍是 Chat（A2）。
- 内置产品配置（`product.json` 的 `models`）：22 个内置型号都没有 `api` 字段，走自家网关 `{endpoint}/v2/chat/completions`。
- `ACC_PRODUCT_CONFIG` 和 `_V2` 会把 `models` 删掉（7163:90491），只有 `_V3` 能带型号。

最新版核对：npm 最新 2.191.3（2026-12-15 发布）只做了静态核对，结论相同：`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`/v1/messages`、`anthropic-version` 仍是 0 处，`anthropic-messages` 仍只出现在型号目录里，自带文档仍写同一句。2.191.3 没有运行。

### I.2 端到端结果（真实 Key）

端到端结果如下。其中的三个失败都是 CLI 在基址后拼了 `/chat/completions`：

| 配置 | 实际请求 | 结果 |
| --- | --- | --- |
| 仅两个环境变量，基址 `https://open.bigmodel.cn/api/coding/paas/v4`，GLM-5.4 | `POST …/api/coding/paas/v4/chat/completions` | 回复 “OK”（E1） |
| 仅两个环境变量，基址 `https://open.bigmodel.cn/api/anthropic` | `POST …/api/anthropic/chat/completions`，Chat 请求体 | 智谱回 HTTP 200 加错误体 `{"code":500,"msg":"404 NOT_FOUND"}`，CLI 报 “No response received from model”（E2） |
| 仅两个环境变量，基址 `https://open.bigmodel.cn/api/v1` | `POST …/api/v1/chat/completions` | 403 “No permission to access model”（E3） |
| 仅两个环境变量，基址 `https://api.mindcraft.com.cn/antigravity` | `POST …/antigravity/chat/completions` | 404，少了 `/v1`（P3，见 I.3） |
| 型号配置 `"api":"openai-responses"`，`url` 为 `https://open.bigmodel.cn/api/v1`，GLM-5.4 | `POST …/api/v1/responses` | 回复 “OK”（R1） |

Chat Completions 加智谱 coding 端点、OpenAI Responses 加智谱 `/api/v1`，GLM-5.4 都回复了 “OK”，两种格式都抓到了请求并拿到真实回复。Anthropic 地址在两种格式下都拿不到回复：`api` 写成 `anthropic-messages` 按 Chat 处理（A1）；`useCustomProtocol` 把地址透传到 `/v1/messages` 之后，请求体仍是 OpenAI Chat，端点回 400（A2、A3）。

Responses 的四种给法都通过：用户级 `models.json`（R1）、项目级 `models.json`（X3）、`CODEBUDDY_CONFIG_DIR` 加 `models.json`（X2）、`ACC_PRODUCT_CONFIG_V3`（X1b）。`CODEBUDDY_CONFIG_DIR` 会把整个 CLI 配置目录挪走，设置、会话、日志都跟着走。`ACC_PRODUCT_CONFIG_V3` 不落盘，但里面的 `apiKey` 不展开 `${VAR}`，去掉它、靠 `CODEBUDDY_API_KEY` 给 Key 才行（X1 的反例）。型号配置里可以完全不写 Key（X4，Chat 格式）。用户级 `models.json` 是官方写法，限制是多个渠道用同一个型号名时只能留一条，而且要往用户的 Provider 目录里写文件。

**在应用里实测（2026-12-19，经本机转发层到智谱，记录在 `test-results/wb-responses/out/live-blue-mxt8aho8.json`，不入库）。** Responses 预设“智谱 GLM”（`https://open.bigmodel.cn/api/v1`）：“获取模型列表”请求 `GET https://open.bigmodel.cn/api/v1/models`，返回 `{ models: [{ slug, display_name, … }] }`（glm-5.4、glm-5.3、glm-5.3-flash、glm-5-turbo），不是 OpenAI 的 `{ data: [{ id }] }`，应用此前认不出，`bc5a091` 补上。GLM CodingPlan 的 Key 在 `https://open.bigmodel.cn/api/v1/responses` 上可用：三次 `POST` 都是 HTTP 200、回复 “OK”，请求体 `reasoning.effort` 随输入框的档位变化——渠道里没存档位时是 `medium`，选 low、high 时分别是 `low`、`high`。同一个 Key 填进 Chat 预设“GLM CodingPlan”（`POST /api/coding/paas/v4/chat/completions`）同样是 200、回复 “OK”，输入框的推理强度控件禁用并说明“当前渠道的推理强度由模型服务端决定”。

### I.3 MindCraft 模型服务（`https://api.mindcraft.com.cn/antigravity`）

不经 CLI 直接探测（2026-12-18）：

| 路径 | 结果 |
| --- | --- |
| `GET /antigravity/v1/models` | 200，39 个模型 id |
| `GET /antigravity/v1beta/models` | 200，39 个。Antigravity 渠道在用的 Gemini 原生入口 |
| `POST /antigravity/v1/chat/completions` | 200，回复 “OK”。响应里的 `model` 是 `gemini-3.8-flash-tiered`，请求写的是 `gemini-3.1-pro-preview`，反代做了改写 |
| `POST /antigravity/v1/responses` | 200，`status: completed` |
| `POST /antigravity/v1/messages` | 200 |
| `POST /antigravity/{messages,responses,chat/completions}` | 404 |
| `/v1/*`（根路径，另一条产品线） | 401，反代的 Key 不通用 |

三个入口都存在。WorkBuddy 的 OpenAI 兼容基址要带 `/v1`：`https://api.mindcraft.com.cn/antigravity/v1`。

**CLI 经反代。** 只给环境变量、基址带 `/v1` 时发 `POST /antigravity/v1/chat/completions`；`models.json` 或 `ACC_PRODUCT_CONFIG_V3` 的 Responses 条目发 `POST /antigravity/v1/responses`。两种格式都到达了正确入口，鉴权通过（不通过是 401），但全部 429，换 5 个模型名也一样（P1、Q1–Q3、Z1、Z2、44 号）。型号 `id` 写成自造的名字时反代回 400 `unknown provider for model`（P2），型号名必须是端点认识的真实型号名。拿不到回复的原因在反代上游，不在格式。

**429 的定因。** 把 CLI 发出的那条真实请求直连反代重放，每次只改一个维度：

| 改动 | 结果 |
| --- | --- |
| 去掉 `tools` | 429 |
| `tools` 换成 24 个极简工具 | 429 |
| `system` 截到 300 字 | 200 |
| `system` 换成同长度的中性文本 | 200 |
| `system` 只留真实内容的前一半 | 429 |
| `system` 只留真实内容的后一半 | 200 |
| 对前一半再二分 | 触发段在 `system` 的第 1129–2259 个字符（1130 字符）：只留前 1129 个字符是 200，带上这一段是 429 |

触发段是 CodeBuddy 自带系统提示词里的安全规则条文，是 CLI 产品的文字，不是用户数据。反代上游（`provider antigravity`）看到这一段就回 429，与请求大小、工具无关；Responses 格式带同一段同样 429。为什么回 429 在反代侧，本机查不到（附录 C）。

**绕开之后。** 用 `--system-prompt` 把系统提示词换成一句中性话，再让 CLI 经反代跑：Chat 回 504 Gateway Time-out（38 秒），Responses 是 HTTP 200、流开始，但 150 秒内没有结束。本轮没有拿到经 CLI 加反代的真实回复。

### I.4 `--effort` 的去向

- 应用把六档原样传给 CLI：`cliTransport.js:31-33` 在取值合法时加 `--effort`。CLI 收下它（`buildCliSettings` 3390:64050，日志 `CLI --effort option set: high`），合法值是 `minimal, low, medium, high, xhigh, max`（1395:8766）。
- 应用现在的注入方式下它到不了请求。`--model GLM-5.4` 不在 CLI 的任何清单里，CLI 用只有 `id`、`name` 的空型号配置继续（`computeModel` 1482:87268，日志 “trusting user selection” 1482:88382）；配置思考的第一句是“型号配置没有 `supportsReasoning` 就删掉思考设置并返回”（`configureThinkingSettings` 1395:10988、1395:11030），日志 `[ModelConfig] thinking=off`。带不带 `--effort`，请求体逐字段相同（S2、S11、S12）。
- `thinking=off` 只说明 CLI 没发思考参数，不说明模型没在想：GLM-5.4 在 coding 端点默认就带推理输出（E1、C1 的响应流里有 `reasoning_content` 增量）。
- 要让档位生效，型号配置里要声明 `supportsReasoning`。GLM-5.4 的实测：

| 格式 | 型号配置里的声明 | 请求体 | GLM-5.4 的表现 |
| --- | --- | --- | --- |
| Chat | `supportsReasoning: true`，`compat: {thinkingFormat: "zai"}` | `thinking: {type:"enabled"}`，不带 `reasoning_effort`；`--effort low` 与 `max` 的请求体一模一样 | 有推理。Chat 接口只有开 / 关，没有档位 |
| Chat | 同上，另设 `alwaysThinkingEnabled: false` | `thinking: {type:"disabled"}` | 推理增量 0 条 |
| Chat | 只写 `supportsReasoning: true`，不写 `compat` | `reasoning_effort: "high"` | 200，有推理；是否按这个值调档没有对比（附录 C） |
| Responses | `supportsReasoning: true`，`reasoning: {defaultEffort, supportedEfforts}` | `reasoning: {summary:"auto", effort:<值>}` | 推理增量 low 0 条、medium 4 条、high 11 条 |

- 规则细节：不声明 `reasoning.supportedEfforts` 时 `max`、`xhigh` 被压成 `high`（`deriveReasoningCapabilities` 5372:1030114）；不带 `--effort` 时落到 `reasoning.defaultEffort`。取值顺序是会话覆盖、设置 `reasoningEffort`（`--effort` 在这里）、`reasoning.defaultEffort`、`reasoning.effort`（1395:12127）。`compat.thinkingFormat: "zai"` 是 CLI 内置的转换规则（`CompatibilityRequestProcessor` 1956:16956 → `adaptChatCompletionsBody` 5372:1031994 → `ThinkingFormatTranslatorRule` 5372:1044639，`zai` 分支 5372:1045487）；CLI 内置目录的 `zai-coding-cn` 只有 glm-4.6v 到 glm-5.3 的 10 个型号（5372:1023552），没有 GLM-5.4，所以要自己写 `compat`。

### I.5 应用侧发现

2026-12-19 更新：第 1 条由 `a14a1c0` 改掉（Responses 渠道另注入 `ACC_PRODUCT_CONFIG_V3`）；第 2 条由 `e630ed7` 加了启动闸；第 3 条在 Responses 渠道上由 `5f5756e` 解决，Chat 渠道由 `88eb705` 改为禁用并说明。下面的内容是 12-18 在 `cd83526` 上读到的事实，行号不变。

1. **存储里的 `api` 字段，运行时不看。** `packages/agent/electron/db/providerStorage/codebuddyShape.js:65` 读 `api`（默认 `openai-completions`），第 89 行在导出配置时对 `openai-responses` 做了区分；但 `toCodebuddyRuntime`（第 176–187 行）只返回 `apiKey`、`baseUrl`、`model`、`permissionMode`、`effort` 和固定的 `authMode`，`codebuddy/cliTransport.js:115-116` 只注入两个环境变量。一个 `api: openai-responses` 的渠道（例如导入的 Codex 渠道，基址 `…/api/v1`）会被当成 Chat 跑，必然 403。
2. **Key 在、地址空时，Key 会被发给 CodeBuddy 官方网关。** `setEnvironmentKey`（`packages/agent/electron/shared/envCredentials.js:9-13`）对空值是“删掉这个变量”；CLI 没有 `CODEBUDDY_BASE_URL` 时基址落到 `https://www.codebuddy.ai/v2`。设置页表单要求填地址（`ProviderChannelForm.vue:317-320`），但主进程发送前不再检查；`providers/codebuddy.js:146` 的 `isIncomplete` 只在 Key 和地址都没有时为真，导入出来的“有 Key 没地址”的行算完整。有一次把 GLM 的 Key 发到了 CodeBuddy 官方网关，已请用户决定是否轮换。
3. **API Key 模式下 effort 控件无效**（I.4）。
4. **CLI 发往第三方端点的请求带两份 Key 和自家网关的头。** Key 同时放在 `Authorization: Bearer` 和 `X-API-Key` 里；另有 `X-Agent-*`、`X-IDE-*`、`X-Conversation-*`、`X-Request-Id`、`X-User-Id`、`X-Product`、`X-Private-Data`、`X-CodeBuddy-Request`、`traceparent`、`b3`，以及 OpenAI SDK 的 `x-stainless-*`。非自定义型号的请求体还带 `extra_vars`、`cache_retention`。GLM 不在意，对接严格的网关时要知道。
5. **环境变量名没有注错。** `CODEBUDDY_API_KEY`、`CODEBUDDY_BASE_URL` 就是 CLI 读的那两个（1932:39364、1932:92098）。

### I.6 四家 API 地址预设的核对

预设目录从 29 条扩到 60 条（提交 `cd83526`）。原有 29 条逐条对照现行官方文档：21 条地址、协议不变，更正 8 条；新增 31 条。Claude Code 19 条（原 13）、Codex 19 条（原 13）、Antigravity 2 条、WorkBuddy 20 条（原 1）。数据在 `packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs`（193 行），每条的来源页面链接写在它的注释里；用例是 `tests/agent-api-base-catalog.test.mjs`（契约集）。

更正的 8 条：

| 原条目 | 更正 | 依据（官方文档） |
| --- | --- | --- |
| MiniMax（Claude Code）`https://api.minimaxi.com/anthropic` | 域名改为 `https://api.minimax.cn/anthropic` | https://platform.minimaxi.com/docs/guides/quickstart-preparation ；https://platform.minimaxi.com/docs/m-plan/claude-code ；https://platform.minimaxi.com/docs/api-reference/text-chat-anthropic |
| MiniMax（Codex）`https://api.minimaxi.com/v1`，chat | 域名改为 `https://api.minimax.cn/v1`；协议改为 responses | https://platform.minimaxi.com/docs/m-plan/codex （`wire_api = "responses"`）；https://platform.minimaxi.com/docs/api-reference/responses-create |
| 火山 AgentPlan（Claude Code）`…/api/coding` | `/api/coding` 是 Coding Plan 的地址，Agent Plan 在 `/api/plan`，两个套餐的地址和 Key 各自专属。改名“火山 CodingPlan”，id 改为 `volcengine-coding-plan`；另加“火山 AgentPlan” | https://docs.volcengine.com/docs/zh/ark/coding-plan-personal-ai-claude-code ；https://docs.volcengine.com/docs/zh/ark/agent-plan-personal-faq |
| 火山 AgentPlan（Codex）`…/api/coding/v3`，chat | 同上改名、改 id；协议改为 responses；另加 AgentPlan（`/api/plan/v3`，responses） | https://docs.volcengine.com/docs/zh/ark/coding-plan-personal-ai-codex |
| 豆包 Seed（Codex）`…/api/v3`，chat | 协议改为 responses | https://docs.volcengine.com/docs/zh/ark/ai-tools-codex ：“按量计费模型服务支持 Responses API” |
| 阿里云百炼（Codex）`…/compatible-mode/v1`，chat | 协议改为 responses | https://help.aliyun.com/zh/model-studio/codex ：按量计费的配置是 `wire_api = "responses"` |
| Kimi API（Codex）`https://api.moonshot.cn/v1`，chat | 协议改为 responses | https://platform.kimi.com/docs/guide/codex-kimi ：“Kimi 开放平台原生支持 Codex 使用的 Responses API” |
| Kimi Coding Plan（Codex）`https://api.kimi.com/coding/v1`，chat | 协议改为 responses | https://www.kimi.com/code/docs/third-party-tools/codex ：`wire_api` 必须是 `"responses"` |

- Codex 里仍是 chat 的 3 条：硅基流动（API 手册只有 Chat Completions，没有 Responses 接口）、阿里云百炼 Coding（https://help.aliyun.com/zh/model-studio/codex ：“Coding Plan 使用 Chat Completions API”）、腾讯云 CodingPlan（https://cloud.tencent.com/document/product/1823/130098 ：“新版本 Codex 采用 Responses API 接口，暂不支持 Chat/Completions API”）。`mindcraft-api`、`deepseek`、`zhipu` 三条原来不写 `apiFormat`，现在显式写成 `responses`。
- MiniMax 域名复核：现行官方文档写的都是 `api.minimax.cn`；文档索引 https://platform.minimaxi.com/docs/llms.txt 和已下载的 8 个页面（Claude Code、Codex、Cursor、OpenCode、other-tools、quickstart-preparation、m-plan/faq、faq/about-apis）里 `api.minimaxi.com` 出现 0 次，没有找到域名迁移或停用公告。不带 Key 的请求对两个域名的返回一致，旧域名仍在线，已保存的旧地址渠道不受影响。
- WorkBuddy 的 20 条都带 `apiFormat: 'chat'`，与 I.1 一致。厂家的 WorkBuddy 接入文档：
  - 阿里云 https://help.aliyun.com/zh/model-studio/workbuddy ：“接口地址填写 Base URL 即可，结尾无需包含 /chat/completions。自定义模型仅支持 OpenAI 兼容的 Chat Completions 协议，不支持 Responses API 与 Anthropic 协议。”
  - 火山 https://docs.volcengine.com/docs/zh/ark/ai-tools-workbuddy ：“自定义协议”开关关闭（默认）时“使用标准 /chat/completions 路径”。
  - 阶跃 https://platform.stepfun.com/docs/zh/guides/developer/integrations/workbuddy ：“当前版本会在接口地址后自动拼接 /chat/completions，填写 Base URL 即可。”
  - 智谱 https://docs.bigmodel.cn/cn/coding-plan/tool/workbuddy ：WorkBuddy 内置“Coding Plan → 智谱 Coding Plan”预设，端点是 `https://open.bigmodel.cn/api/coding/paas/v4`。
- WorkBuddy 的“获取模型列表”走 `GET {基址}/models`：不带 Key 时 17 条返回 401 / 403；阿里云百炼 Coding 和 OpenRouter 的模型列表是公开的（200）；OpenAI 本机连不上。
- 没有收录的：海外站点（Z.ai、api.moonshot.ai、api.minimax.io、dashscope-intl）、Google 的 OpenAI 兼容端点、xAI、Mistral，原因是没查到对应协议的官方说明，或文档在本机网络打不开。阿里云按量计费的 WorkBuddy 地址，文档给的是带业务空间 ID 的域名，做不成预设，收的是旧域名。

核实等级只用于数据和测试，界面不显示：

| 等级 | 条数 | 含义 | 条目 |
| --- | --- | --- | --- |
| live | 5 | 2026-12-18 用真实 Key 请求模型列表通过 | Claude Code 的智谱 GLM；Codex 的智谱 GLM；Antigravity 的 MindCraft API；WorkBuddy 的 GLM CodingPlan、智谱 GLM |
| reachable | 52 | 2026-12-18 不带 Key 请求，拿到 401 / 403，不是域名解析或连接失败 | 其余条目 |
| docs | 3 | 只有官方文档，本机网络连不上 | Codex 的 OpenAI；Antigravity 的 Gemini 官方；WorkBuddy 的 OpenAI |

**Antigravity 的 Coding Plan。** 逐家查了官方文档，没有一家提供 Gemini 原生（`/v1beta/…:generateContent`）端点，Antigravity 维持 2 条（Gemini 官方，docs；MindCraft API，live）。

| 厂家 | 查的页面 | 结果 |
| --- | --- | --- |
| 智谱 GLM Coding Plan | https://docs.bigmodel.cn/cn/coding-plan/tool/others （编程端点表、接入工具清单），以及同目录的 claude、codex、workbuddy 三页；索引 https://docs.bigmodel.cn/llms.txt | 端点只有三种：Anthropic Messages `/api/anthropic`、OpenAI Chat Completions `/api/coding/paas/v4`、OpenAI Responses `/api/v1`。索引和已下载各页里 gemini、antigravity 出现 0 次 |
| Kimi Code | https://www.kimi.com/code/docs/kimi-code/models.html （协议与 Base URL 表）；third-party-tools 下只有 claude-code、opencode、codex、hermes；索引 https://platform.moonshot.cn/docs/llms.txt | “Kimi Code API 支持 OpenAI（Responses / Chat Completions）和 Anthropic 协议”。gemini、antigravity 0 次 |
| MiniMax M Plan | https://platform.minimaxi.com/docs/m-plan/intro 、m-plan/other-tools；索引 https://platform.minimaxi.com/docs/llms.txt | 两种兼容协议：OpenAI 兼容、Anthropic 兼容。gemini、antigravity 0 次 |
| 火山方舟 Coding Plan、Agent Plan | https://docs.volcengine.com/docs/zh/ark/coding-plan-personal-ai-other-tools 、agent-plan-personal-other-tools；索引 https://docs.volcengine.com/docs/zh/ark/llms.txt | “支持 OpenAI 和 Anthropic 接口协议”。索引全文 gemini、antigravity 0 次 |
| 阿里云百炼 | https://help.aliyun.com/zh/model-studio/more-tools 、qwen-code；“接入AI工具”导航的全部链接；`/gemini-cli` 返回 404 | OpenAI 协议用 `compatible-mode/v1` 或 `/v1`，Anthropic 协议用 `/apps/anthropic`。Qwen Code 走 OpenAI 协议。没有 Gemini CLI 页 |
| 阶跃星辰 | 索引 https://platform.stepfun.com/docs/llms.txt 的 integrations 清单 | 有 Claude Code、Codex CLI、WorkBuddy、Cline、Cursor 等，没有 Gemini CLI、Antigravity |
| 腾讯云 Coding Plan | https://cloud.tencent.com/document/product/1823/130092 | OpenAI 兼容协议 `https://api.lkeap.cloud.tencent.com/coding/v3`，Anthropic 兼容协议 `…/coding/anthropic` |
| 百度千帆 | https://cloud.baidu.com/doc/qianfan-docs 侧栏的 78 页 | Anthropic 兼容 `/anthropic`；OpenAI `/v2`（`chat/completions`、`responses`）。没有 Gemini |
| OpenRouter | 索引 https://openrouter.ai/docs/llms.txt | gemini 的 3 处都是 Gemini 模型的教程和迁移指南，没有 Gemini CLI 或 Gemini 原生端点的页面 |
| TheRouter | https://therouter.ai/docs/guides/guides/coding-tools 、claude-code-integration、cc-switch-integration | 写了“Gemini-native clients follow the Gemini base URL rules documented in the dedicated guide”，但没有找到那一页，也没有写出基址；不收录 |

## 附录 J：Antigravity 型号事实与默认值（CLI 1.5.31，2026-12-18 查证）

本附录记录 Antigravity CLI 1.5.31 在 API Key 模式下会话型号与档位的事实、在 MindCraft 模型服务上的可用性、官方文档核对，以及应用据此做的决定和实现。只写结论、证据位置和提交号，不写过程。查证对象是本机 `%LOCALAPPDATA%\agy\bin\agy.exe`（1.5.31）；实测经 MindCraft 模型服务 `https://api.mindcraft.com.cn/antigravity`、这个服务的 Key（只在内存里，产出里 0 命中）；官方端点没有带 Key 实测。完整报告、脚本和脱敏输出在 `test-results/agy-models/report.md` 及其同目录（git 忽略目录，不入库）；下表“证据”一栏的“§”指那份报告的小节。A.2 里“25 个模型”是 `models.availableModels` 的“基名-档位”条目数，可选的型号基名是 8 个（J.1）。J.1–J.8 是 1.5.31 与 2026-12-18 的查证；2026-12-19 对 CLI 1.6.1 与 Gemini Helium 的补记在 J.9。

### J.1 会话型号与默认值

| 事实 | 证据 |
| --- | --- |
| 会话可选的型号有 8 个，按顺序是 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-4-argon`、`gemini-3.8-flash`、`gemini-3.7-flash`、`gemini-3.6-flash`、`gemini-3.1-pro`，即 `session/new` 返回的 `configOptions[model].options`；同一份返回里的 `models.availableModels` 是 25 个“基名-档位” | §1.1 |
| 这 8 个来自 CLI 内置目录（程序里的 `jetski/models/geminimodels.Catalog`，开放给 `gemini-api-key` 鉴权的那几族），与端点清单无关：建会话期间发出的端点请求是 0 个，拦住外网和放开外网两种情况下清单逐字节相同 | §1.1、§1.2 |
| CLI 自己的默认是 `gemini-3.1-pro`、档位 `low`（`models.currentModelId = gemini-3.1-pro-low`） | §1.1 |
| 目录随 CLI 版本变：官方 2026-12-18 发布的 `gemini-helium` 不在 1.5.31 里，最新的 1.6.1 里也没有（J.9）。应用以会话返回的清单为准；`configOptions[model].currentValue` 随选择变，`models.currentModelId` 不随选择更新 | §1.2、§2.3.2 |
| 应用能下发的只有基名：`session/set_config_option {configId:"model", value:<基名>}`。带档位后缀的 id（`gemini-4-carbon-high`）CLI 认、但不在 `options` 里，应用判为无效选择（`AGY_INVALID_SELECTION`）；端点清单里独有的名字（`gemini-3.1-pro-preview`）CLI 回 `-32602 Unknown model ID` | §2.2、§4.1 |
| `agy acp` 不接受 `--model`、`--effort`、`--settings`：进程直接退出（`flags provided but not defined`）。HOME 里 `settings.json` 的 `model` 键改不了 ACP 会话的默认型号；没有能选型号的环境变量；`customModelsConfig` 里的自定义型号不进 ACP 会话的选项 | §2.3.2–§2.3.4、§4.3 |
| headless（`agy -p`）认 `--model <基名>` 和 `--effort`；应用走的是 `agy acp`，这条路用不上 | §2.3.1 |

### J.2 档位

| 事实 | 证据 |
| --- | --- |
| 档位不进型号名：`-low`、`-medium`、`-high`、`-xhigh` 对应请求体 `generationConfig.thinkingConfig.thinkingLevel` 的 `LOW`、`MEDIUM`、`HIGH`、`XHIGH`，请求路径始终是 `/v1beta/models/<基名>:streamGenerateContent` | §2.1、§2.4 |
| carbon、argon、3.8-flash、3.7-flash、3.6-flash 各三档（low / medium / high）；neon、hydrogen 四档（多 xhigh）；`gemini-3.1-pro` 只有 low / high，用的是数值预算（`thinkingBudget: 1024` / `-1`） | §1.1、§2.4 |
| 只换型号、不动档位时当前档位被保留：新会话默认是 low，切到 carbon、neon、hydrogen、3.8-flash 仍是 low。当前档位新型号不提供时落到 high（`medium` → `gemini-3.1-pro` 得 high，neon 的 xhigh → carbon 得 high） | §2.3.2、§4.3 |
| 给型号设它不提供的档位，CLI 回 `-32602 Thinking level "…" is not offered for model "…"` | §2.3.2、§4.3 |
| 官方文档的档位表与 CLI 会话逐项一致（3.1-pro 除外：官方是 low / medium / high）。官方默认档位：carbon、3.8-flash 是 medium，neon、hydrogen 是 high | §7.2 |
| 三个 Gemini 4 型号的全部 11 个“型号 × 档位”组合各真实回复一次：全部 HTTP 200、回复 “OK”，耗时 3.4–12.1 秒 | §2.1 |

### J.3 MindCraft 模型服务上的可用性

| 事实 | 证据 |
| --- | --- |
| 会话 8 个里在反代上能用的只有 5 个：`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-3.8-flash`、`gemini-3.1-pro` | §2.1、§2.5、§6 |
| `gemini-4-argon`、`gemini-3.7-flash`、`gemini-3.6-flash` 是 400 `model_not_found`（`unknown provider for model …`）。CLI 接受选择，第一句就回一条以“⚠ agent executor error”开头的助手文字，`stopReason` 仍是 `end_turn`，不重试、没有 usage；应用从 `stopReason` 上看不出异常，拦不住。出错后会话没有坏，切回 carbon 照常回复 | §2.5 |
| `gemini-3.1-pro` 在反代上名不副实：CLI 发出去的是 `gemini-3.1-pro-preview`，反代用 `gemini-3.8-flash-tiered` 应答（反代清单里它的 displayName 就是 “Gemini 3.8 Flash”），这是反代自己配的别名。不带 `-preview` 的 `gemini-3.1-pro` 在反代和官方都不存在 | §3、§6 |
| `gemini-3.8-flash` 在反代上的响应 `modelVersion` 也是 `gemini-3.8-flash-tiered`；`gemini-4-neon` 的 medium 档有三次响应的 `modelVersion` 是 `gemini-4-neon-control`（应是上游的灰度分组，请求路径没变） | §2.1、§2.5、§8 |
| 反代清单（`GET /v1beta/models`）：2026-12-18 直接探测是 39 个，2026-12-19 在应用里“获取模型列表”是 46 个，其中 7 个是 `gemini-helium*`。清单里没有 `gemini-4-argon`、`gemini-3.7-flash`、`gemini-3.6-flash`，也没有不带 `-preview` 的 `gemini-3.1-pro`。带档位后缀的名字在清单里是独立型号，直接请求能 200，但 CLI 只发基名加 `thinkingLevel`，从不发这些名字 | §6；`test-results/agy-defaults/out/live-blue-mxt9-rescued.json` |
| 每轮请求约 50 KB（系统提示约 2.35 万字符、15 个工具）。上游延迟波动大：多数 3–12 秒，偶尔 80 多秒（neon 一次 82.9 秒，默认的 3.1-pro 一次 84.3 秒） | §2.1、§8 |
| 新会话的第一轮另有一次 `gemini-3.1-flash-lite` 的标题生成请求，之后各轮没有 | §8 |

### J.4 官方文档核对（官方端点未带 Key 实测）

| 事实 | 证据 |
| --- | --- |
| `gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen` 就是官方 Gemini API 的型号 ID，分别于 2026-11-10、2026-11-18、2026-11-12 发布，都没有下线日期 | §7.2 |
| `gemini-4-argon` 已于 2026-12-15 弃用：旧项目的请求自动改路由到 `gemini-4-carbon`，新项目不能调用 | §7.2 |
| `gemini-3.1-pro-preview`（2026-02-19 发布）列在现行的 Preview models 表里，没有下线、没有弃用，也没有改路由的说明；官方没有不带 `-preview` 的 `gemini-3.1-pro` | §7.2 |
| `gemini-3.7-flash` 的官方端点不关停，请求自动改路由到 `gemini-3.8-flash`；`gemini-3.6-flash` 现行，没有下线日期 | §7.2 |
| `gemini-helium` 于 2026-12-18 发布，没有下线日期；CLI 1.5.31 的目录里没有它，1.6.1 里也没有（J.9） | §1.2、§7.2；J.9 |
| 官方端点没有带 Key 实测：系统代理没有运行，不带 Key 的探测也没拿到状态码（2026-12-19 仍不通，J.9）。按文档推算，官方渠道上 `gemini-3.1-pro` 拿到的应是真正的 3.1 Pro，与模型服务上拿到 Flash 档不同；这一点待带 Key 实测确认 | §7.1、§4.4；J.9 |

出处是 `ai.google.dev/gemini-api/docs` 的 models、deprecations、thinking 三页，摘录在 `test-results/agy-models/out/official-docs.md`。

### J.5 思考摘要

| 事实 | 证据 |
| --- | --- |
| 经这个反代，Gemini 4 三个型号的响应流里没有 `thought: true` 的 part，ACP 也没有发出 `agent_thought_chunk`：`usage.thoughtTokens` 有计数（“只回复 OK”下 0–39，推理题下 33–95），但界面上不会有思考文字 | §2.4、§4.3 |
| 不是解析问题：同一链路上 CLI 发给 `gemini-3.1-flash-lite` 的标题生成请求回了思考 part（报告里 14–18 个，J.7 的验证记录里 13–17 个） | §2.4、§8 |

### J.6 应用的决定与实现

| 决定 | 实现 |
| --- | --- |
| 渠道表单可勾选的型号优先列 CLI 会话实际提供的清单，端点清单排在后面并标明来源 | `135db76`（2026-12-18，`agentCommon/utils/channelFormModel.mjs` 的分组，`sessionModels` prop） |
| 渠道和会话都没存档位时，换完型号显式下发 `high`（5 个可用型号都提供）；用户自己选过的档位优先；只对 API Key 渠道生效，账号模式的目录由 CLI 和账号决定 | `67cb680`（`antigravity/acpTransport.js` 的 `applySelections`） |
| 会话型号清单按渠道端点过滤：MindCraft 模型服务不列 `gemini-4-argon`、`gemini-3.7-flash`、`gemini-3.6-flash`；Gemini 官方（含基址留空）只不列 `gemini-4-argon`；其他自定义端点不过滤。只隐藏清单，不改任何存着的值，已经在用这三个型号的旧渠道照旧下发 | `67cb680`（`antigravity/sessionModels.js`） |
| 新渠道的默认型号是 `gemini-4-carbon`，其他型号 `gemini-4-neon`、`gemini-4-hydrogen`、`gemini-3.8-flash`；`gemini-3.1-pro` 保留为兼容项，不再当默认、默认不勾选。拿不到会话能力时的建议值（`fallbackModelOptions`、`fallbackEffortOptions`）同步改为这五个型号和 low / medium / high；不改存储格式，已有渠道存着的型号与档位不动 | `bb78f28`（`antigravity/panelProfile.mjs`；`ProviderChannelsSettings` 的 `channelDefaults`） |
| 渠道表单里端点返回的型号只读：只列名字、不可勾选，说明为“仅供核对，CLI 不认这些名字，不能在这里选”；会话清单拿不到时同样只读；端点独有的名字不进默认模型的候选。“获取模型列表”与“测试连接”照旧 | `a782132`（`agentCommon/components/ProviderChannelForm.vue` 的 `endpointModelsReadOnly`） |

### J.7 真实验证（2026-12-19，经反代，在应用里）

记录在 `test-results/agy-defaults/out/live-blue-mxt9-rescued.json`（不入库）；下表的“状态”指记录 `facts` 里的状态号。真实 CLI 1.5.31、真实反代 Key、真实请求；`errors` 为空；隔离的 CLI 目录与 userData 里 Key 命中都是 0；沙箱已删除。

| 事实 | 证据 |
| --- | --- |
| 新渠道表单的初始值：默认型号 `gemini-4-carbon`，其他型号 `gemini-4-neon`、`gemini-4-hydrogen`、`gemini-3.8-flash`；候选清单另有 `gemini-3.1-pro` | 状态 1 |
| 预设“MindCraft API”上“获取模型列表”和“测试连接”都是“连接成功：46 个模型”；端点返回的那一组只读、没有复选框，CLI 会话认的那一组 5 个可勾选 | 状态 2、4 |
| 新会话第一轮对话之前，输入框的模型有 4 项（carbon、neon、hydrogen、3.8-flash），推理强度是“请选择”、禁用；第一轮之后模型 5 项（多 `gemini-3.1-pro`），推理强度是 High | 状态 5 |
| 预设的真实地址上，`gemini-4-carbon` 收到真实回复 “OK” | 状态 5 |
| 本机转发层渠道（自定义端点，上游仍是反代）：carbon、neon、hydrogen、3.8-flash 各一轮只换型号，请求 `POST /antigravity/v1beta/models/<基名>:streamGenerateContent?alt=sse` 都是 200，`thinkingLevel` 是 `HIGH`，`maxOutputTokens` 65536，回复都是 “OK”；响应 `modelVersion` 依次是 `gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen`、`gemini-3.8-flash-tiered`；`thoughtParts` 都是 0，思考 token 依次 24、13、24、30 | 状态 7、9、10、12 |
| hydrogen 上用户选 Low：请求 `thinkingLevel` 是 `LOW`，回复 “OK” | 状态 11 |
| 自定义端点不过滤：转发层渠道的输入框模型下拉列出全部 8 个，含 argon、3.7-flash、3.6-flash | 状态 8 |
| 渠道表单的“本地回环地址不使用系统代理”复选框默认勾选，地址为空、选了预设的真实地址、填了回环地址三种情况下都显示 | 状态 1、2、6 |
| 官方端点没有带 Key 实测（本机没有 Google 官方 Key） | 记录顶层 `officialEndpoint` |

### J.8 反代侧建议（未做，待定）

- 给 `gemini-4-argon → gemini-4-carbon`、`gemini-3.7-flash → gemini-3.8-flash`、`gemini-3.6-flash → gemini-3.8-flash` 加别名（官方对前两个就是这样处理的：旧项目的请求自动改路由）。加完之后会话的 8 个在反代上全部可用，应用侧的过滤（`67cb680`）可以撤掉。
- `gemini-3.1-pro-preview` 在反代上指向 Flash 档（`gemini-3.8-flash-tiered`），这个别名要不要改需要产品层面决定。
- 以上两条都还没有做，记在附录 B。

### J.9 补记：Gemini Helium 与 CLI 1.6.1（2026-12-19）

来源是 `test-results/agy-helium/report.md` 及其同目录的脚本与输出（git 忽略目录，不入库；下表“证据”一栏的“§”指那份报告的小节）。对象有三样：官方文档的六个页面（不缓存重取）；CLI 1.6.1（官方清单 `…/manifests/windows_amd64.json` 的最新版本，325,098,784 字节，下载后 sha512 与清单一致，只在隔离 HOME 下运行——HOME、APPDATA、LOCALAPPDATA、TEMP 都指到沙箱，鉴权用占位串，端点指向本机黑洞代理；本机的 1.5.31 没有动）；MindCraft 模型服务 `https://api.mindcraft.com.cn/antigravity`（真实 Key 只在内存里）。

**官方事实（§2）。**

| 事实 | 出处 |
| --- | --- |
| 型号 ID 是 `gemini-helium`，稳定版别名相同；显示名 “Gemini Helium”，不带“4” | 型号页 `ai.google.dev/gemini-api/docs/models/gemini-helium` |
| 2026-12-18 发布，没有公布下线日期 | deprecations 页 “Gemini 4 models” 表；model card |
| 档位 `minimal`、`low`、`medium`、`high`（默认）、`xhigh`；`minimal` 只有 Helium 和 3.5 Flash-Lite 支持 | 型号页、choosing-a-model 页、whats-new 页 |
| 列入 Gemini 4 一族：models 页的 “Gemini 4” 区块是 carbon、neon、helium，“All Gemini 4 models” 表里 Helium 排在 Neon 之后、Hydrogen 之前。官方说它 “adapted from Gemini 4 Hydrogen”、“succeeds Gemini Hydrogen”，从 Gemini 4 其他型号迁移只需改型号 ID | models 页、choosing-a-model 页、model card、whats-new 页 |
| 免费层和付费层都可用；付费 $1.50 / $7.50 每 1M token（输入 / 输出）；1M 窗口（1,048,576），每次请求默认输出上限 65,536 | 型号页、choosing-a-model 页、whats-new 页 |
| 两处要留意：输出上限 model card 写 128K、其余三页写 64K，以 API 文档为准；choosing-a-model 页的 “the Antigravity agent runs on `gemini-4-hydrogen` by default” 说的是 API 里的托管 agent，不是 CLI | §2 |

取官方页面要关缓存：读取工具会返回旧快照，deprecations 页的 `.md` 变体即使不缓存也是旧版（§2）。

**CLI 1.6.1，API Key 模式（§3）。**

| 事实 | 证据 |
| --- | --- |
| `session/new` 的 `configOptions[model].options` 还是 J.1 那 8 个，顺序不变，没有 `gemini-helium`；默认型号 `gemini-3.1-pro`、档位 `low`；`models.availableModels` 25 个，没有 helium。1.5.31 的目录同样没有它（J.1）；两份二进制里 `gemini-helium`、`gemini-4-helium` 的字符串都是 0 命中（旁证） | §3 |
| 点名 `gemini-helium`、`gemini-helium-high`、`gemini-4-helium`（`session/set_config_option`、`session/set_model`）一律回 `-32602 Unknown model ID` | §3 |
| `initialize` 的 `authMethods` 是 `oauth-personal`、`gemini-api-key`、`agent-platform`；`session/new` 的 `configOptions` 是 `model`、`thought_level`、`mode` 三个 | §3 |
| `agy acp --help` 26 个选项，比 1.5.31 多了 `--agent`、`--app-data-dir`、`--cloud_code_endpoint`、`--disable-telemetry`、`--worker` 等 | §3 |
| `agy changelog` 1919 行、117 个版本标题，最新条目是 1.6.0；提到 helium 的行 0；1.5.32、1.6.0 两条里没有 API Key 模式型号目录的新增 | §3 |
| 账号登录（OAuth）模式的会话目录没有测（不能触发登录）。“没有已发布版本提供”只对 API Key 模式成立 | §3 |

**模型服务（§5）。**

| 事实 | 证据 |
| --- | --- |
| `GET /v1beta/models` 是 200（1657 毫秒），46 个型号，一页取完；名字里带 helium 的 7 个：`gemini-helium`、`-low`、`-medium`、`-high`、`-xhigh`、`-tiered-high`、`-tiered-xhigh` | §5 |
| `gemini-helium` 及 `-low`、`-medium`、`-high`、`-xhigh` 的最小生成都是 200（1.8–7.2 秒），响应的 `modelVersion` 是 `gemini-4-helium`；`-tiered-high` 也是 200，`modelVersion` 是 `gemini-helium-tiered-high`；`-tiered-xhigh` 没有测 | §5 |

模型服务这一侧已经就绪，卡点只在 CLI 的内置目录。

**决定：默认清单不加 Helium（§4）。** `52b32a8` 只改了地址预设的显示名（Antigravity 的预设改叫 “MindCraft API”，`id` `mindcraft-antigravity` 与地址不变），`antigravity/panelProfile.mjs` 的默认型号清单没有动。理由：加了就是“选得上、用不了”，CLI 不认这个名字。到时怎么加——先确认所用 CLI 版本的会话目录里出现了 `gemini-helium`（`antigravity/sessionModels.js` 的会话能力探测会给出来），然后：

- `channel.defaults.models` 里把 `gemini-helium` 加在 `gemini-4-carbon` 之后，`fallbackModelOptions` 同步加 `{ id: 'gemini-helium', name: 'Gemini Helium' }`；
- 同时加 CLI 版本门槛（`antigravity/cliCapabilities.js` 已能取到 CLI 版本）：`fallbackModelOptions` 是拿不到会话能力时的建议清单，旧版 CLI 上也会显示，不加门槛又回到“选得上、用不了”；
- 改 `tests/cli-agent-composer-fallback.test.mjs`、`tests/provider-channel-settings-ui.test.mjs` 的清单断言；
- Helium 多一个 `minimal` 档，`fallbackEffortOptions`（现在 low / medium / high）要不要跟着加，到时定。

现在不动也不影响使用：渠道编辑弹窗与输入框下拉以 CLI 会话实际返回的目录为准，CLI 开放后会自动多出这一项。

**Gemini 官方端点：2026-12-19 仍不通（§6）。** 系统代理 127.0.0.1:7897 没有在监听（注册表 `ProxyEnable=0`），直连 `GET /v1beta/models` 20 秒超时；没有带 Key 发任何请求。Key 的读取已就绪：`test-results/provider-seed/lib.cjs` 的 `loadGeminiOfficialKey()` 只读 `mindcraft-api/env/config.py` 里 `MODEL_API_KEY` 字典 “Gemini” 项的一个值，不打印、不落盘。代理开了以后重跑 `node test-results/agy-helium/02-official-endpoint.cjs`（先不带 Key 探直连和代理，通了才带 Key 发请求）。应用内 Gemini 官方渠道的整段验证因此没有做，仍待验证（J.4）。

**应用内验证（模型服务这一路，§9）。** 真实应用、真实 Key（只在内存里）、蓝色主题；沙箱 userData 与隔离 HOME 用完已删，产出里 Key 命中 0。脚本 `30-app-verify.cjs`，九张截图在 `test-results/agy-helium/shots/`。

| 步骤 | 看到的 | 截图 |
| --- | --- | --- |
| 设置页 Antigravity 标签 | 初始状态，没有任何渠道 | `01-settings-antigravity.png` |
| 新建渠道 | 使用方式是 API Key；默认型号 `gemini-4-carbon`，“其他模型”预勾 `gemini-4-neon`、`gemini-4-hydrogen`、`gemini-3.8-flash` | `02-add-dialog-defaults.png` |
| 地址预设菜单 | 两项：`MindCraft API`（`https://api.mindcraft.com.cn/antigravity`）、`Gemini 官方`（`https://generativelanguage.googleapis.com`）；选中后地址自动填入 | `03-preset-menu.png` |
| 获取模型列表 | “连接成功：46 个模型（1506 毫秒）”；端点返回的一组只读，含 7 个 helium 名字 | `04-fetch-models.png` |
| 测试连接 | “连接成功：46 个模型（1035 毫秒）” | `05-test-connection.png` |
| 保存 | 渠道行是 “MindCraft API 验证”，地址 `https://api.mindcraft.com.cn/antigravity`，标记“使用中” | `06-settings-saved.png` |
| 再打开编辑弹窗 | 会话清单 5 个：`gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-3.8-flash`、`gemini-3.1-pro`（argon、3.7、3.6 已隐藏，没有 helium） | `07-edit-session-models.png` |
| 输入框下拉 | 模型：carbon、neon、hydrogen、3.8-flash，值 `gemini-4-carbon`；思考强度在会话起来前是禁用的 | `08-composer-ready.png` |
| 真实回合 | 发“只回复 OK”，35 秒，回复 `OK`；此时思考强度下拉是 High；状态栏 `gemini-4-carbon in 11.7k / out 26` | `09-chat-reply.png` |

每一步的界面文字里都没有“反代”。`52b32a8` 上的门禁（§10）：`npm test` 第一段 1503 项（1502 通过、1 跳过）、第二段 517 / 517，契约集 1596 / 1596，构建通过；构建产物里含“反代”的文件 0 个。没有做的两段：Gemini 官方端点那一路（端点不通），Helium 经 CLI 发一轮（CLI 不支持）。

### J.10 补记：MindCraft 模型服务下 Claude Sonnet 5.5 / Opus 5.5 本地回环透明桥接（2026-12-22）

- **技术基线**（`test-results/agy-models/report.md` §2.1 & §10.2）：MindCraft 模型服务端点原生支持通过 Gemini `:generateContent` / `:streamGenerateContent` 协议调用 `claude-sonnet-5-5-{low,medium,high}` 与 `claude-opus-5-5-{low,medium,high}`（HTTP 200，`thinkingConfig.thinkingLevel: "LOW" | "MEDIUM" | "HIGH"` 兼容；无后缀基名与 `-xhigh` / `-max` 报 400 `model_not_found`），此前仅因 `agy.exe acp`（v1.5.31）在 `gemini-api-key` 模式下本地硬编码了 `gemini-*` 白名单而无法直接下发 `claude-*`。
- **主进程流式回环桥**（`packages/agent/electron/antigravity/claudeRelayProxy.js`、`acpTransport.js`、`sessionModels.js`）：当 API Key 渠道为 `relay`（`api.mindcraft.com.cn/antigravity`）或非官方网关声明了 `claude-sonnet-5-5` / `claude-opus-5-5` 时，传给 `agy.exe` 的 `GOOGLE_GEMINI_BASE_URL` 指向本机 `http://127.0.0.1:<port><basePath>`，流式零整包缓冲透传 SSE、零密钥/前缀/长度日志，在 `transport.close()` 时干净关闭。当会话选择 `claude-sonnet-5-5` 或 `claude-opus-5-5`（兼容旧带后缀配置自动拆为基名 + 档位，`xhigh` 等自动夹紧到 `high`）时，ACP 层向 CLI 下发同具三档的载体模型 `gemini-4-carbon` + `thought_level`，回环桥**仅在路径匹配载体段 `models/gemini-4-carbon` 时**改写为 `models/${baseClaudeModel}-${effort}`，首轮标题生成 `models/gemini-3.1-flash-lite` 与 `/v1beta/models` 探测请求保持原样透传；切回原生 Gemini 模型时立即清空映射目标（`targetModel = ''`）。
- **前端免后缀选型、三档滑块联动与状态防污染**（`acpRuntime.mjs`、`panelProfile.mjs`、`modelHints.mjs`、`APISetting.vue`、`antigravityAgent.js`）：端点探测与渠道配置将 6 个带后缀变体归并为 `claude-sonnet-5-5`（`Claude Sonnet 5.5`）与 `claude-opus-5-5`（`Claude Opus 5.5`）；`ModelPalette` 悬停或选中两者时正常可切换（`disabled: false`）并联动展示 `低 / 中 / 高` 三档滑块；仅在直连 Google 官方 `generativelanguage.googleapis.com` 端点时保留不支持警告；CLI 回报载体 `currentValue = 'gemini-4-carbon'` 在传输层与渲染层双重屏蔽，绝不覆盖 `tab.model`、`sessionSelections` 或 `StatusBarMetrics`。

## 附录 K：阶段 3 实施清单（2026-12-19）

本附录把 §4 的阶段 3（Metrics 表示层接入公共契约）拆成先有、后做的条目，做法同附录 H 之于阶段 4。依据是 §3、§4、§6、`docs/token-metrics-contract.md`、E.3 和对提交 `29e38c5` 的代码阅读，行号都按这个提交。K.1、K.2 是读代码得出的事实；K.3 起是计划；K.5 列的事已在 K.7 逐条代定（2026-12-19 主会话代定，用户可改）。做没做到以提交号和真实回归结果为证，不往本方案追加过程日志（G.3 第 3 条）。本附录不授权改任何一家的翻译公式。

### K.1 现状

**K.1.1 渲染端公共件。** 都在 `packages/agent/src/components/agentCommon/` 下，四家直接共用，没有同名副本（状态栏只有一个实现，由 `tests/renderer-convergence-contract.test.mjs` 固定）。

| 文件 | 行数 | 现在做什么 | 谁在用 |
| --- | --- | --- | --- |
| `components/StatusBarMetrics.vue` | 402 | 状态栏。读 `metrics` 的 `model`、`in / out / cache`、`contextUsage / contextWindow`、`thinking`、`durationMs`、`speedOutputPerSec`、`gitBranch / gitChanges`、`usageApiSessionPct`（模板 1–110 行），不读 `cacheCreationTokens`、`costUsd`。各项都是大于 0 才显示（151–174 行）；上下文环只在 `contextWindow > 0` 时出现（19 行） | 四家：`claudeCode/index.vue:244`、`codeX/index.vue:217`、共用壳 `agentCommon/components/CliAgentPanelShell.vue:249`（Antigravity、WorkBuddy） |
| `components/TokenMetaRow.vue` | 70 | 消息下方的页脚。六个 props：`inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheCreationTokens`、`durationMs`、`costUsd`（13–20 行），取自消息上的 `_turnTokens` | 公共 `messages/AssistantMessageBubble.vue:6`（Antigravity、WorkBuddy 走共用壳；Codex 的同名文件是转发壳）、`claudeCode/components/messages/AssistantMessageBubble.vue:6`、`chat/MessageBubble.vue:90`（`ChatView`，直连 API 的对话，不是四家之一） |
| `composables/useAgentMetricsController.js` | 201 | 状态栏对象的默认形状 `createDefaultAgentMetrics()`（3–22 行，15 个字段）；新回合清零（24–36 行）；合并（56–73 行）；由 `tab.metrics` 生成状态栏对象 `buildStatusBarMetricsView`（75–93 行）；每秒计时（95–127 行） | 三个面板：`claudeCode/index.vue:665-680`、`codeX/index.vue:2923-2934`、`CliAgentPanelShell.vue:2169-2180` |
| `composables/useAnimatedNumber.js` | 105 | 只在两次真实样本之间动画；值回退、切会话、非运行态都直接跳到新值（39–88 行） | 只有 `StatusBarMetrics.vue` |
| `utils/agentMetricsMerge.mjs` | 39 | 合并（后值覆盖前值）与等效判定，等效键 15 个（15–39 行） | 共用壳；`codeX/utils/codexMetricsMerge.mjs`（6 行，原样重导出） |
| `utils/metricsDedupHelper.js` | 29 | 同一会话的 Metrics 查询在飞时去重 | `claudeCode/index.vue:685`、`codeX/index.vue:701`、`CliAgentPanelShell.vue:508` |
| `utils/turnTokensAttachment.mjs` | 55 | 把回合用量规范成 `_turnTokens` 的六个字段（1–11 行），挂到当前用户回合最后一条可渲染的助手消息上（25–55 行） | `CliAgentPanelShell.vue:367`、`claudeCode/composables/useClaudeAgentStream.js:350`、`codeX/composables/useCodexAgentStream.js:62`、`codeX/index.vue:356` |
| `utils/persistedMetrics.mjs` | 20 | 落盘前删掉当前回合的六个字段、`thinking` 置为 false（`token-metrics-contract.md` 第 7 节） | `agentCommon/utils/sessionRuntimeState.mjs:325`（共用壳；Codex 经 `codeX/utils/sessionLifecycle.mjs:80`）、`claudeCode/utils/claudeRuntimeState.mjs:178` |

**K.1.2 主进程：四家各自的翻译层与状态归属。**

| 家 | 翻译层（公式所在） | 输入 | 状态归属 | 推给渲染端的载荷（`AGENT_METRICS`） |
| --- | --- | --- | --- | --- |
| Claude Code | `tokenMetrics/normalizer.js:39-53` 按登记项分发，登记项在 `providers/claude.js:134-139`，公式在 `src/components/claudeCode/utils/normalizeClaudeUsage.cjs:15-30`（`in = input_tokens + cache_creation_input_tokens`）。回合内累加在 `claudeAgent.js:316-338`，请求样本与 compact 边界的提取在 259–304 行，transcript 的解释在 `claudeMetrics.js`（1310 行） | SDK 的 `assistant.message.usage`（`sdk-live`：同一用户回合内累加，上下文取最新一条的 `in + cache + out`）；JSONL 轮询（`jsonl-poll`，按 `tokenSinceMs` 隔离到当前回合）；SDK 的 `result.usage`（`sdk-result`）；`compact_boundary`（`context-snapshot`） | `tokenMetrics/turnStore.js`（522 行）：每个会话键一份 store，`beginTurn` 开始回合、`turn-final` 定稿，定稿后 live 不能再覆盖（400–417 行）；`session-context` 样本不带回合用量（390–398 行）；上下文接不接受看来源权威和 `contextSampleAt`（117–189 行） | `emitClaudeMetricsViaStore`（`claudeAgent.js:374-426`）：`{sessionId, model, thinking, 四个用量字段, contextUsage, contextWindow, durationMs, costUsd, 附加}`。`jsonl-poll` 附 `speedOutputPerSec / gitBranch / gitChanges`，`sdk-result` 附 `numTurns`。不带 `source`、`scope`、`turnId` |
| Codex | `providers/codex.js:206-221`（缓存读依次认 `cache_read_input_tokens`、`cached_input_tokens`、`input_tokens_details.cached_tokens`；`in = max(0, input − cacheRead) + cacheCreation`）。回合公式在 `codexAgent.js:1092-1324` | `token_count`（累计量减回合起点；起点取首个 `total − last`，1231–1253、1271–1281 行；没有起点才用 `last_token_usage`，1258–1266 行）；终态 `turn.completed.usage`（已有 live 快照就不采用；形似会话累计又没有起点时丢弃，1174–1223 行）；JSONL 轮询 | 同一个 `turnStore.js`（`codexAgent.js:2599`） | `emitCodexMetricsViaStore`（`codexAgent.js:374-423`），与 Claude 同形 |
| WorkBuddy | `codebuddy/streamTransform.js:58-69`（`system/usage_update` 里的 `_meta['codebuddy.ai/turnUsage']`）与 189–203 行（`result.usage`，`kind: 'final'`）；登记项 `providers/codebuddy.js:82-89` 是四个字段的直通 | 只有用量：每个样本是 `{kind, 四个用量字段}`，没有上下文、时长、费用 | 没有状态归属层：不经 TurnStore，主进程直接推，渲染端按先后覆盖合并进 `tab.metrics`（`codebuddyAgent.js:916-930`，共用壳 2208–2229 行） | `{sessionId, model, source: 'usage_update', scope, 四个用量字段, _runId}`；`scope` 是 `turn-final`（`kind` 为 `final`）或 `turn-live`。没有 `thinking` |
| Antigravity | `antigravity/usageNormalizer.js:8-31`（ACP：`in = inputTokens + cachedWriteTokens`，`calculatedTotalTokens = input + output + cacheRead`）与 33–50 行（headless 和 transcript 口径，总量不含缓存读）。样本产生在 `antigravity/acpSessionTransform.js:159-166`（`usage_update`）和 196 行（`session/prompt` 的结果） | ACP 口径的样本：四个用量字段加 `calculatedTotalTokens`；带 `totalTokens` 时多 `reportedTotalTokens`、`totalMatches`；带 `used / size` 时多 `contextUsed`、`contextSize`、`contextMatchesTotal`。回放不产生样本（160 行） | 没有状态归属层：`emitMetrics` 直接推（`antigravityAgent.js:150-163`）；每轮有两条相同的 `turn-final`（E.3） | `{sessionId, model, source, scope, 样本的全部字段, _runId}`。上下文的字段名是 `contextUsed / contextSize`，不是 `contextUsage / contextWindow` |

三处要留意：

- Codex 的 `jsonl-poll` 样本在调用处标的是 `scope: 'turn-live'`（`codexAgent.js:2906-2918`），但 `emitCodexMetricsViaStore` 不转交 `scope` 和 `allowTurnTokens`（375–389 行），TurnStore 按 `source` 把它推断成 `session-context`（`turnStore.js:100-101`），用量字段被清零，只更新上下文、时长、费用。Codex 运行中的 `in / out / cache` 只来自 `token-count`（`codexAgent.js:3159`）。这与 `token-metrics-contract.md` 第 3 节“JSONL 只补上下文”一致，写等价测试时按 TurnStore 实际认定的 scope 来。
- Claude 的归一化公式有三处文本：主进程经登记项用的 `normalizeClaudeUsage.cjs`，同目录下没有任何引用方的 `normalizeClaudeUsage.mjs`（32 行），以及 `tokenMetrics/normalizer.js:30-37` 给没有登记项时用的直通分支。数值相同；阶段 3 不合并它们（合并属于动翻译层）。
- WorkBuddy、Antigravity 现在没有“状态层”（`architecture.md` 第 7 节的 Turn / Session / Home state owner），这一层的工作现在由渲染端的 `tab.metrics` 和运行态承担。

**K.1.3 Claude 的等效判定比公共版多的 4 个字段。** `claudeCode/utils/claudeMetricsMerge.mjs`（41 行）的等效键是 19 个：公共版的 15 个之外多 `usageApiSessionPct`、`usageApiWeeklyPct`、`usageApiSessionReset`、`usageApiWeeklyReset`（28–31 行）。它们是订阅账号的额度，来自 `claudeMetrics.js:1035` 的 `fetchUsageApiData`（180 秒缓存），只有 Claude 的面板把它们放进状态栏对象（`StatusBarMetrics.vue:104-107` 只显示 `usageApiSessionPct`）。公共壳用的是公共版，等效判定里没有这四个字段（H.3 第 9 条）。

**K.1.4 四家怎么走到三个消费者。**

| | Claude Code | Codex | WorkBuddy | Antigravity |
| --- | --- | --- | --- | --- |
| 状态栏：实时一轮 | 推送 `onClaudeAgentMetrics` 进 `onMetricsUpdate`（`claudeCode/index.vue:695-718`）：按 `sessionId` 找到会话，写 `tab.metrics`，是当前会话才同步到状态栏 | 同左（`codeX/index.vue:3111-3140`，`onCodexAgentMetrics`） | 共用壳的 `onMetricsUpdate`（`CliAgentPanelShell.vue:2208-2229`） | 同 WorkBuddy。`contextUsed / contextSize` 没有映射成 `contextUsage / contextWindow`，渲染端没有任何地方读它们，所以状态栏不出上下文环 |
| 状态栏：切会话与历史恢复 | 查询 `claudeAgentQueryMetrics`（`claudeCode/index.vue:813-903`）到主进程 `claudeAgent.js:4165-4222`：聚合缓存命中就返回 transcript 最后一个用户回合的聚合值（`claudeMetrics.js:140`、864–952 行），不经 TurnStore；未命中回 `null`，后台聚合完再推送一次 | 查询 `codexAgentQueryMetrics`（`codeX/index.vue:2963-3084`）到 `queryCodexStatusBarMetrics`（`codexAgent.js:295-369`）：运行中只认本轮的新鲜 TurnStore 快照；空闲时 TurnStore 快照优先，没有再取 rollout 里最后一个 `task_complete` 回合（192–285 行），上下文等取自整份 rollout | 没有查询 IPC（`CliAgentPanelShell.vue:2168` 的注释：仅推送），重开后状态栏是空的 | 同 WorkBuddy |
| 页脚：实时一轮 | `sdk-result` 定稿的快照写进 `msg._turnTokens`（`claudeAgent.js:3751-3760`），`useClaudeAgentStream.js:350` 挂到消息上 | 查询结果里的回合用量以 `replace: true` 挂到最后一条助手消息（`codeX/index.vue:3040`、3073 行）；主进程扫描历史时也挂（`codexAgent.js:1702`、1844、2042 行） | 载荷到达且会话不在运行时，把合并后的 `tab.metrics` 挂上（`CliAgentPanelShell.vue:2220-2222`） | 同 WorkBuddy |
| 页脚：历史恢复 | 主进程 `claude/historyReader.js:112-190` 按用户回合聚合 transcript 并标注到消息；渲染端只读 `entry._turnTokens`（`claudeCode/index.vue:1358-1367`） | 与“切会话”同一路 | 无 | 无 |

**K.1.5 Home 读的是哪份数据。** 首页不读 TurnStore，也不读面板状态，和状态栏、页脚是两套口径。主进程 `homeMetrics.js`（628 行）的 `getTodayStats`（377–417 行）和 `getTokenTrend`（423–496 行）直接扫四家的官方 transcript：每个文件按家调用登记项里的 `homeMetrics.transcript` 钩子逐行解释、按日累加，当日汇总只取修改时间是今天的文件。

| 家 | 扫哪里 | 一行怎么算 | 登记处 |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/projects`，深度 2，倒着扫 | 每条带 usage 的 assistant 行：`in = input + cache creation`，逐行相加。是逐请求行，不是逐回合的终值 | `providers/claude.js:150-189` |
| Codex | `~/.codex/sessions`，深度 3，顺着扫 | `token_count` 的累计量做顺序差分 | `providers/codex.js:238-248` |
| WorkBuddy | `~/.codebuddy/projects`，深度 2，倒着扫 | assistant 行（`{ type: 'message', role: 'assistant', message: { usage } }`）的四个字段逐行相加；成本记 0 | `providers/codebuddy.js:99-108`、`codebuddy/transcriptRows.js`（56 行） |
| Antigravity | `antigravity/historyReader.getAntigravityBrainRoot()`，深度 3，倒着扫 | `PLANNER_RESPONSE` 行按 headless 口径（总量不含缓存读）；成本记 0 | `providers/antigravity.js:83-93`、`usageNormalizer.js:61-73` |

渲染端不在 `packages/agent` 里，在仓库根的 `src/`：`src/views/Home.vue` 用 `src/components/Home/useHomeData.js`（185 行），当日汇总只取 `combined` 的 `inputTokens / outputTokens / cacheReadTokens`（91–97 行）；趋势图 `src/components/Home/TokenChart.vue` 只画 `totalInput / totalOutput / totalCache`（103–129 行）。Home 与历史恢复、重开后的对账无关：它每次重扫文件，重开应用前后数值不变。

**K.1.6 E.3 的基线现在覆盖了什么。** `tests/metrics-baseline.test.cjs`（333 行，7 项，在契约集里）：

| 家 | 样本 | 快照固定的函数 | 没覆盖的 |
| --- | --- | --- | --- |
| Claude Code | `usage-samples.json` 7 个数值样本，`transcript-baseline.jsonl` 一条合成会话；没有真实录制 | `normalizeClaudeUsageForUi`、`extractClaudeLiveUsageMetricsFromSdkMessage`、`buildClaudeFinalTurnMetricsFromResultUsage`、`extractClaudeCompactBoundaryMetricsFromSdkMessage`、`annotateClaudeHistoryMessagesWithTurnTokens`、`collectClaudeTokenMetricsFromLines`、首页的 `parseClaudeLines` 与成本 | 按 `tokenSinceMs` 隔离的 `pollMetrics`；查询 IPC 的返回值 |
| Codex | `token-count-samples.json` 10 个，`rollout-baseline.jsonl` 一条合成会话；没有真实录制 | `normalizeCodexUsage`、`buildCodexMetricsFromTokenCountPayload`、`buildCodexPerTurnTokens`、`buildCodexFinalTurnMetricsFromTerminalUsage`、首页的 `parseCodexLines` 与成本 | `getCodexSessionMetricsByFile`、`queryCodexStatusBarMetrics` |
| WorkBuddy | 样本目录 23 个文件（含 README 等非样本文件）进内容锁，其中 15 份 `.jsonl` 录制回放进快照 | `createCodebuddyStreamTransformer` 对每份录制的样本序列 | 首页口径没有 golden（`tests/home-metrics.test.cjs` 里有 4 个内联断言） |
| Antigravity | 样本目录 8 个文件（含 README）进内容锁，4 份进快照：`multiturn`、`tools-permissions`、`modes-models`、`load-list`（回放的样本数固定为 0） | `createAcpSessionTransformer` 的样本序列 | `transcript-full.jsonl` 没进 Metrics 快照；首页口径只在 `tests/orchestrator-antigravity.test.cjs` 里有一条断言 |

四家都没覆盖的：`turnStore.js` 有自己的用例（`tokenMetrics/turnStore.test.cjs`，22 项，在契约集里），但“同一串样本经 TurnStore 得到的快照”没有 golden；从主进程载荷到渲染端 `tab.metrics`、状态栏对象、`_turnTokens` 的整条链路没有任何 golden；Home 的四家汇总只有一个锚点（两条合成会话之和 2172 / 274 / 3524 对首页 2.2K / 274 / 3.5K，`metrics-baseline.test.cjs:318-333`）。E.3 列的 5 个门禁外的测试在 `29e38c5` 时仍在门禁外：`persisted-metrics`、`turn-tokens-attachment`、`statusbar-dirty-panel-state`、`claude-runtime-state`、`codex-runtime-state`；`d0355f0` 已把它们登记进 `test:segment1`（K.7 第 8 条）。

### K.2 等价关系

**K.2.1 样本：主进程里一份用量的归一结果。** 没有一个四家通用的样本类型，各家的形状如下。这里只归纳现有形状，不新增字段。

| 字段 | Claude Code、Codex（进 TurnStore 的样本，`claudeAgent.js:375-392`） | WorkBuddy（`streamTransform.js:58-69`、197–203 行） | Antigravity（`acpSessionTransform.js:159-166`、196 行） |
| --- | --- | --- | --- |
| 归属 | `provider`、`chatKey`（应用的会话键）、`providerSessionId`（CLI 的会话 id） | 样本本身不带；主进程推送时补上 `sessionId`（会话键）和 `_runId` | 同 WorkBuddy |
| 来源与范围 | Claude 的 `source`：`sdk-live`、`jsonl-poll`、`sdk-result`、`context-snapshot`；Codex：`token-count`、`jsonl-poll`、`sdk-result`。`scope` 是 `turn-live`、`turn-final`、`session-context` 之一，缺省时按 `source` 推断（`turnStore.js:92-105`） | 样本带 `kind`（基线里出现过 `stage`、`snapshot`、`final`）；推送时换成 `source: 'usage_update'` 和 `scope`（`final` 是 `turn-final`，其余是 `turn-live`） | 样本不带，由 `onMetrics(sample, meta)` 的第二个参数给：`source`（`usage_update` 或 `prompt_result`）、`scope`（`turn-final` 或 `turn-live`）、`replay` |
| `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheCreationTokens` | 有 | 有，样本只有这四个 | 有 |
| `contextUsage`、`contextWindow` | 有，另带 `contextSource`、`contextSampleAt` | 没有 | 字段名是 `contextUsed`、`contextSize`，只在 `usage_update` 带 `used / size` 时有 |
| `durationMs`、`costUsd` | 有 | 没有 | 没有 |
| 本家专有 | Claude 的 `allowTurnTokens`（`jsonl-poll` 是否已隔离到当前回合） | 无 | `calculatedTotalTokens`、`reportedTotalTokens`、`totalMatches`、`contextMatchesTotal` |

**K.2.2 表示快照：三个消费者各自消费的对象。**

| 字段 | 状态栏（`tab.metrics` 经 `buildStatusBarMetricsView`，`useAgentMetricsController.js:3-22`、75–93 行） | 页脚（`_turnTokens`，`turnTokensAttachment.mjs:1-11`） | Home（`homeMetrics.js:377-496`） |
| --- | --- | --- | --- |
| 归属 | `sessionId`（会话键）、`model` | 无（挂在消息上，随会话） | 无（按日聚合，不分会话；当日汇总另有每家的 `sessionCount`） |
| 用量 | `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheCreationTokens` | 同左 | 当日汇总是同样四个字段；趋势是前三个，登记项声明了才加第四个（Claude 不加）。都是逐请求行的累加，不是回合值 |
| 上下文 | `contextUsage`、`contextWindow` | 无 | 无 |
| 时间与费用 | `durationMs`、`costUsd`（状态栏不显示费用；运行中的时长由每秒计时器给） | `durationMs`、`costUsd` | `costUsd`（Claude、Codex 是估算，另两家记 0；首页不显示） |
| 运行态 | `thinking`、`compacting` | 无 | 无 |
| 其它 | `speedOutputPerSec`、`gitBranch`、`gitChanges`；Claude 另有 K.1.3 的 4 个额度字段 | 无 | 趋势的每行：每家一组 `<provider>Input / Output / CacheRead`（声明了才加 `CacheCreation`），另有 `totalInput / totalOutput / totalCache` |
| 各家多带进 `tab.metrics` 的 | WorkBuddy、Antigravity：`source`、`scope`、`_runId`；Antigravity 还有 K.2.1 最后一行的字段 | 无 | 无 |

**K.2.3 逐字段不变量。**

| 字段 | 不变量 | 现在的出处 |
| --- | --- | --- |
| `inputTokens` | 恒等于常规输入加 cache creation，不含 cache read。Claude、WorkBuddy、Antigravity 是 `input + cache_creation`；Codex 的 `input_tokens` 本身含缓存读，所以是 `max(0, input − cacheRead) + cacheCreation` | `providers/claude.js:134-139`；`providers/codebuddy.js:82-89`；`usageNormalizer.js:10`；`providers/codex.js:206-221` |
| 回合值与会话累计 | 回合内的四个用量只能来自 `turn-live`、`turn-final` 样本；`session-context`、`session-total` 样本即使带了用量也在进快照前清零。Codex 的回合值是累计量减回合起点，`total_token_usage` 不直接显示；Claude 在同一用户回合内累加请求样本，transcript 恢复只取最后一个用户回合 | `turnStore.js:388-398`；`codexAgent.js:1225-1253`、1174–1223 行；`claudeAgent.js:316-338`；`claudeMetrics.js:952` |
| `contextUsage`、`contextWindow` | 与回合用量无关：回合用量清零时上下文可以照旧。只来自上下文样本或 live 样本的上下文部分，`result.usage` 不当上下文用。新回合只继承同一会话上一回合的上下文。接不接受看来源的权威等级（`compact-boundary` 4、`system-context` 3、`usage-estimate` 2、`carry-forward` 1）和 `contextSampleAt` 不倒退；同为估算时值不能变小 | `turnStore.js:117-232`、337–363 行；`token-metrics-contract.md` 第 3 节 |
| `durationMs` | 是这一回合的耗时。运行中状态栏显示的是渲染端的计时器，不写回快照 | `useAgentMetricsController.js:95-127`；`StatusBarMetrics.vue:168-172` |
| `costUsd` | 各家自己的数：Claude 取 SDK 的 `total_cost_usd`，Codex 是 `estimateCodexCostUsd`，WorkBuddy、Antigravity 不提供 | `claudeAgent.js:3746`；`codexAgent.js:1311` |
| `thinking` | Claude、Codex 的推送里它表示 TurnStore 快照是否还是 live；WorkBuddy、Antigravity 的推送不带，运行态只由消息事件决定 | `claudeAgent.js:413`；`codebuddyAgent.js:919-929`；`agentCommon/utils/sessionRuntimeState.mjs:270-294` |
| `sessionId` | 是应用的会话键，不是 CLI 的会话 id。合并、路由、TurnStore 分 store 都按它 | `claudeAgent.js:374-377`；`CliAgentPanelShell.vue:2210` |
| 定稿之后 | `turn-final` 之后这一回合的用量不再变；重复的终值样本不覆盖已经挂上的页脚 | `turnStore.js:400-417`；`CliAgentPanelShell.vue:2220-2222` |
| 落盘 | 当前回合的六个字段不进面板状态；恢复时先清洗再赋值 | `persistedMetrics.mjs:1-18`；`sessionRuntimeState.mjs:325` |
| 未知 | 现有形状里没有“未知”：缺字段在每一层都变成 0，界面用“0 不显示”表达。见 K.5 第 1 条 | `tokenMetrics/normalizer.js:21-24`；`turnStore.js:234-250`；`StatusBarMetrics.vue:151` |

**K.2.4 “等价”指什么。** 四条，每一条都是“同一串输入，新接线与现状得到的表示快照逐字段相同”：

1. 实时一轮（状态栏）：同一串按时间到达的样本，并进 `tab.metrics` 再经 `buildStatusBarMetricsView` 的结果。Claude、Codex 的现状路径是 TurnStore 快照的投影（`claudeAgent.js:410-423`、`codexAgent.js:407-420`）；WorkBuddy、Antigravity 是按先后覆盖的合并。
2. 历史恢复（状态栏）：同一份 transcript，查询返回的对象。Claude 是最后一个用户回合的聚合值（`claudeMetrics.js:864-952`）；Codex 是 K.1.4 第二行的三级来源（`codexAgent.js:295-369`）；WorkBuddy、Antigravity 没有这条路径。
3. 页脚：同一份终值，`_turnTokens` 的六个字段。四个来源见 K.1.4 第三、四行。
4. Home：同一批 transcript 文件，`getTodayStats` 与 `getTokenTrend` 的返回对象（`homeMetrics.js:377-496`）。

### K.3 逐消费者的步骤

**三步共同的做法。**

- 先固定现状，再动接线。每一步的第一件事是用 E.3 的样本和真实一轮录下的载荷生成 golden，锁住现在的输出；接线改完 golden 不变，才算等价。
- 只动接线。改动只在“载荷或查询结果到表示对象”的接线上：三个面板的 `onMetricsUpdate`、查询结果的合并、页脚的挂载。K.1.2 第二列的翻译层文件、`turnStore.js`、`StatusBarMetrics.vue`、`TokenMetaRow.vue` 都不改。
- 一步之内每家一个提交。哪一家的 golden 或真实回归不过，只回退那一家的接线提交（§6：回退不改翻译层公式）。
- 新增的公共件按 G.3 第 1 条办：先有独立测试，同步登记 G.1 的归属表和 `tests/codehub-common-ownership.test.mjs` 的清单；四家目录里不新增副本。

**K.3.1 第一步：StatusBar。**

缺口（K.1.4 第一、二行）：状态栏组件四家已经共用，缺的是上游。载荷到 `tab.metrics` 的合并在三个面板里各写一遍，等效判定有两份（K.1.3），Antigravity 的上下文字段名对不上、状态栏不出上下文环。

| 改哪些文件 | 新增的 golden 与等价测试 | 回退边界 |
| --- | --- | --- |
| 新增 `agentCommon/utils/metricsSnapshot.mjs`（名称实施时可定）：把一份载荷投影成“并进 `tab.metrics` 的增量”的纯函数，进快照的字段在一处声明；按这份字段清单生成等效判定。公共版的 15 个键做底，各家的附加键由各家声明 | `tests/baseline/metrics/payloads/<provider>.jsonl`：每家一段按时间排序的真实 `AGENT_METRICS` 载荷，进内容锁。Claude、Codex 用界面基线工具已有的 `instrumentMetricsPushes` 录（`capture-ui-baseline.cjs:1041-1058`），WorkBuddy、Antigravity 的两个通道补上同样的监听 | 投影函数是新增文件；接线每家一个提交 |
| 三个面板的 `onMetricsUpdate` 与查询结果合并处改调它：`claudeCode/index.vue:695-718`、856–891 行；`codeX/index.vue:3111-3140`、3022–3080 行；`CliAgentPanelShell.vue:2208-2229` | `tests/baseline/metrics/expected/status-bar/<provider>.json`：逐份载荷并进 `tab.metrics` 之后 `buildStatusBarMetricsView` 的输出，由改动前的代码生成 | 回退只还原那一家的接线提交；公共件、翻译层、TurnStore、另一家都不动 |
| `claudeCode/utils/claudeMetricsMerge.mjs` 改成“公共键加本家键”（K.7 第 6 条：在这一步收进） | `tests/agent-metrics-controller.test.mjs`（现有 6 项）加四家表驱动的“载荷序列到状态栏对象”；`tests/claude-metrics-merge.test.mjs`、`tests/codex-metrics-merge.test.mjs` 加“公共键是本家键的子集”和“附加键变了会触发替换” | 同上 |

四家各自要加的 adapter（只声明进快照的附加键，其余照旧）：

| 家 | 附加键 | 保持不变的现状 |
| --- | --- | --- |
| Claude Code | 4 个额度字段 | 查询期间丢弃推送（`_refreshingMetrics`）；`model-display="claude-short"`；后台任务数 |
| Codex | 无（`codexMetricsMerge.mjs` 继续重导出公共版） | 查询结果先挂页脚再并状态栏；`sameThinkingCycle` 不同就不写 |
| WorkBuddy | `source`、`scope`、`_runId` | 载荷没有 `thinking`、上下文、时长：缺的字段保持原值，不写成 0 |
| Antigravity | `source`、`scope`、`_runId` 和 K.2.1 最后一行的字段 | `contextUsed / contextSize` 映射成 `contextUsage / contextWindow`，写在 adapter 里（K.7 第 3 条）；状态栏会多出上下文环，是预期的可见变化 |

Claude、Codex 另加一条 TurnStore 的 golden：同一串样本经 `applySample` 后的 `getCurrentSnapshot`，与同一串样本推出的载荷逐字段对应。载荷就是快照去掉 `provider`、`chatKey`、`providerSessionId`、`turnId`、`contextSource`、`contextAuthority`、`contextSampleAt`、`sources`、`updatedAt`、`finalizedAt`，`phase` 换名 `thinking`。

真实验证：

- 实时一轮：每家用真实 CLI 或渠道发一轮会产生多次 live 样本的请求。运行中至少看到一次 live 值；结束后记下状态栏的 `in / out / cache`、上下文百分比、时长，与主进程同一轮的 `turn-sample-summary` 日志对照（`tokenMetrics/diagnostics.js`；打开方式见 `token-metrics-contract.md` 第 5 节）。
- 历史恢复：重开应用，打开这一轮的会话。Claude、Codex 的状态栏应显示该会话最后一个用户回合的值；界面基线工具已有 `history-statusbar-metrics-first-open` 观察项和 `history-session` 截图（`capture-ui-baseline.cjs:1020-1141`）。Antigravity、WorkBuddy 的现状是空，以空为基线（K.7 第 5 条）。
- 截图对照：阶段 0 的界面基线里带状态栏的截图逐字节不变；唯一的例外是 Antigravity 多出上下文环（K.7 第 3 条），相关截图重采并在提交说明里写明。

**K.3.2 第二步：TokenMetaRow。**

缺口（K.1.4 第三、四行）：页脚组件四家共用，挂载函数是公共的，但“哪一份样本是这个回合的终值”各家各定，挂载处有四处；Antigravity 每轮有两条相同的终值。

| 改哪些文件 | 新增的 golden 与等价测试 | 回退边界 |
| --- | --- | --- |
| 在 K.3.1 的新文件里加一个纯函数：按各家声明的终值来源，从载荷里取六个字段（`normalizeTurnTokens` 已做规范化，这里只补来源判定） | `tests/baseline/metrics/expected/turn-tokens/<provider>.json`：每家“终值样本到 `_turnTokens`”。Claude、Codex 直接取 E.3 快照里已有的 `finalResult`、`final`；WorkBuddy、Antigravity 从各自快照的样本序列里取终值那一条 | 页脚的接线与状态栏的接线是两个提交，页脚回退不影响状态栏 |
| 四个挂载处改调它：`CliAgentPanelShell.vue:2182-2222`、`codeX/index.vue:2936-2949`、`codeX/composables/useCodexAgentStream.js:62`、`claudeCode/composables/useClaudeAgentStream.js:350` | `tests/turn-tokens-attachment.test.mjs`（现有 3 项）加四家的来源判定。它已由 `d0355f0` 纳入 `test:segment1`（K.7 第 8 条） | 同上 |

四家的 adapter（声明终值来源）：

| 家 | 终值来源 | 备注 |
| --- | --- | --- |
| Claude Code | `sdk-result` 定稿的快照（主进程已写进 `msg._turnTokens`）；恢复时用 `claude/historyReader.js` 的标注 | 不变 |
| Codex | 查询结果里的回合用量；主进程扫描历史时挂的同样保留 | 不变 |
| WorkBuddy | `scope === 'turn-final'` 的载荷 | 它来自 `result.usage`，E.3 记着是会话累计量；口径另立提交修，修完再录 golden（K.7 第 2 条） |
| Antigravity | 以 `source === 'prompt_result'` 的那一条为准，没有时才用 `usage_update` 的 | 两条数值相同；两条不一致时以 `prompt_result` 为准，规则写进 golden、测试与 adapter（K.7 第 4 条） |

真实验证：实时一轮结束后，该轮最后一条助手消息下方的页脚与同一时刻状态栏的 `in / out / cache` 逐项相等（四家）；重开应用后 Claude、Codex 的历史消息页脚仍在且数值不变，Antigravity、WorkBuddy 现状没有页脚。

**K.3.3 第三步：Home。**

缺口（K.1.5、K.1.6）：Home 自成一路。四家里只有 Claude、Codex 有对账锚点，WorkBuddy 只有内联断言，Antigravity 没有 golden；渲染端在仓库根的 `src/`，不在 `packages/agent` 里。

| 做什么 | 新增的 golden | 回退边界 |
| --- | --- | --- |
| 不改产品代码。`homeMetrics.js`、四家的 `homeMetrics` 钩子、`useHomeData.js`、`TokenChart.vue` 保持原样。四家的 adapter 已经有了，就是 `providers/*.js` 里的 `homeMetrics`（根目录、扫描方式、逐行解释、成本、趋势） | `tests/baseline/metrics/expected/home/<provider>.json`：每家 transcript 样本的当日汇总与 7 日趋势，由 `getTodayStats`、`getTokenTrend` 的现行代码生成；样本不够的先补（下表） | 只加测试与样本，没有接线可回退 |
| `tests/metrics-baseline.test.cjs` 加四家 Home 的快照，进同一个内容锁；`tests/home-metrics.test.cjs` 里 WorkBuddy 的内联断言原样保留 | 同上 | K.5 第 1 条若定了“0 不显示成数字”要落到首页，另起一个只改 `useHomeData.js` 展示的提交 |

| 家 | 现有样本 | 要补的 |
| --- | --- | --- |
| Claude Code | `transcript-baseline.jsonl`；锚点 1772 / 124 / 2724 / 1500 | 趋势的期望 |
| Codex | `rollout-baseline.jsonl`；锚点 400 / 150 / 800 / 0 | 趋势的期望 |
| WorkBuddy | 无。首页读的是 `~/.codebuddy/projects` 下的行，样本目录里只有 stream-json 录制，现有的 4 个断言用内联构造的行 | 一份真实 transcript 的录制，以及它的当日汇总与趋势的期望 |
| Antigravity | `transcript-full.jsonl` 已在样本目录，没进 Metrics 快照 | 当日汇总与趋势的期望 |

真实验证（Home 对账）：

- 静态：隔离 HOME 下种入已知 transcript（界面基线工具已有 `seedClaudeSession`、`seedCodexSession`，`capture-ui-baseline.cjs:125-166`），首页“今日”的三个数与主进程 `getTodayStats().combined` 逐项相等，并等于按 Home 口径手算的值。
- 动态：四家各真实一轮，运行前后各取一次 `getTodayStats`。当日汇总的增量等于这一轮在官方 transcript 里新增的行按 Home 口径的累加。Home 是逐请求行累加，不等于状态栏的回合值，期望值按 Home 口径算。
- 重开：Home 不读面板状态也不读 TurnStore，重开应用前后数值不变；对账时顺带确认。

### K.4 退出条件的证据清单

§4 的退出条件是“四家 golden fixtures、实时一轮、历史恢复和 Home 对账达到基线”。达成时按 G.3 第 3 条在附录 E 写一段阶段记录，逐条给出证据：

| # | 条件 | 证据 |
| --- | --- | --- |
| 1 | 四家 golden fixtures | `tests/metrics-baseline.test.cjs` 的 11 项通过（原 7 项 + K.3.3 的四家 Home 快照）；`expected/*.json` 与 `fixtures-lock.json` 在阶段 3 的提交里没有未说明的变化，有变化的在提交说明里写明原因；K.3 新增的载荷、状态栏、页脚、Home 四类 golden 四家齐全，全部在 `npm test` 或契约集里 |
| 2 | 实时一轮 | 四家各至少一轮真实回复：状态栏的 live 值与终值、页脚，与主进程同一轮的诊断日志一致。记下提交号与记录路径 |
| 3 | 历史恢复 | 四家重开应用后打开该会话：Claude、Codex 的状态栏与页脚等于基线（界面基线的 `history-session` 截图与 `history-statusbar-metrics-*` 观察项）；Antigravity、WorkBuddy 的状态栏用量以空为基线（K.7 第 5 条）：Antigravity 重开后只有型号与上下文环，用量为空；WorkBuddy 重开后状态栏只有型号，用量为空 |
| 4 | Home 对账 | K.3.3 的静态、动态、重开三项各有记录；两条合成会话之和 2172 / 274 / 3524 对首页 2.2K / 274 / 3.5K 的锚点仍成立 |
| 5 | 门禁 | `npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e` 全绿（§5）；E.3 列的 5 个测试已由 `d0355f0` 登记进 `test:segment1`，随 `npm test` 一起跑 |

### K.5 做之前要用户知道或决定的事

逐条的决定在 K.7（2026-12-19 主会话代定，用户可改）；下面保留问题与依据的原文。

1. **“unknown 不得变成 0”和现有形状对不上。** 现在的数据里没有“未知”这个表示：缺字段在归一化（`tokenMetrics/normalizer.js:21-24`）、快照（`turnStore.js:234-250`）、状态栏默认值（`useAgentMetricsController.js:3-22`）里都变成 0；唯一的显式空值是 Claude 的 `usageApiSessionPct: null`；界面靠“0 不显示”表达未知。要定：阶段 3 只守住“0 不显示成数字、缺字段的样本不用 0 覆盖已知值”（不改形状；Codex 的终值样本已经这样处理，`turnStore.js:262-265`），还是引入显式的未知值（四家的形状和落盘都要动）。
2. **WorkBuddy 的终值是会话累计量。** `result.usage` 以 `turn-final` 推送，E.3 记着 `resume-stream` 样本的终态值恰好是阶段值的 2 倍，也就是回合结束后状态栏和页脚显示的是会话累计。这与 §4“session total 不得变成当前 turn”直接冲突。公式不在本阶段改，所以要定：当作基线固定下来（golden 里注明），还是另立修复（改 `streamTransform.js` 的终值口径，属于翻译层）。
3. **Antigravity 的状态栏现在不显示上下文。** 载荷里是 `contextUsed / contextSize`，公共组件读的是 `contextUsage / contextWindow`，渲染端没有任何映射。要定：做映射（Antigravity 的状态栏会多出上下文环，是可见的变化，要进真实回归），还是保持不显示。
4. **Antigravity 每轮两条相同的终值**（`usage_update`、`prompt_result` 各一条，E.3）。等价测试取哪一条为准要写明；两条数值不一致时以哪条为准，现在没有规则。
5. **Antigravity、WorkBuddy 重开后状态栏与页脚是空的。** 两家没有查询 IPC，历史读取不读用量，`session/load` 回放不产生样本（E.3）。要定：以“空”为这一阶段的基线，还是补恢复路径。补恢复是新功能（读官方 transcript，或读 Antigravity 主进程已经记在 `antigravity/conversations/*.jsonl` 里的 `metrics` 事件，`antigravityAgent.js:163`），不在这份清单里。
6. **Claude 的 4 个额度字段什么时候收进公共判定。** H.3 第 9 条把它列在阶段 4 切 Claude 面板之前，K.3.1 也可以先收。额度只在账号模式下有，附录 B“账号额度展示”另有安排。二选一。
7. **第五个消费者不在“四家”里。** `chat/MessageBubble.vue`（`ChatView`，直连 API 的对话）也用 `TokenMetaRow`，`_turnTokens` 由 `src/composables/useChatStream.js:512` 写。阶段 3 不碰它；`TokenMetaRow` 的 props 一变它就受影响，所以 K.3 不改这个组件。
8. **5 个门禁外的 Metrics 测试要不要先纳入门禁。** E.3 列的 `persisted-metrics`、`turn-tokens-attachment`、`statusbar-dirty-panel-state`、`claude-runtime-state`、`codex-runtime-state` 正好覆盖这一阶段要动的页脚与落盘清洗。建议在 K.3.1 之前纳入 `npm test`。
9. **Claude 查询冷路径的推送到不了面板（读代码得出，没有实测）。** 聚合缓存未命中时，后台聚合完的那次推送把 `sessionId` 填成了 `cliSessionId`（`claudeAgent.js:4204`），而渲染端按会话键找会话（`claudeCode/index.vue:690-697`）；会话键是应用生成的，扫描出来的会话也另生成一个（`claudeCode/index.vue:2575`），不等于 `cliSessionId`。这与 E.7 第 1 项（打开历史会话时状态栏指标可能一直不出现，推送带着正确数值到达却不显示）对得上。Codex 的同一路径不受影响：冷路径先回 TurnStore 的轻结果，推送带会话键（`codexAgent.js:4017-4038`）。历史恢复的等价测试会碰到它，先核对；修不修由主会话定，修的话属于主进程的接线，不属于翻译公式。
10. **附录 C 里与 Metrics 相关的待验证项**，原文不改，在这里引用：`agy usage` 在已登录账号下的真实输出，以及未登录时的退出码和是否会触发登录流程；SDK `maxBudgetUsd` 的计价口径，以及它与第三方渠道实际价格的关系；Codex 是否能通过其他接口读取订阅额度。

### K.6 明确不做的

- 不重写主进程翻译公式：K.1.2 第二列的文件这一阶段不提交改动。唯一的例外是 K.7 第 2 条的 WorkBuddy 终值口径：另立提交，只动 `codebuddy/streamTransform.js` 的终值这一处，条目在附录 B。
- 不做账号额度展示的新功能：附录 B“账号额度展示”一行另有安排。这一阶段只保证 Claude 已有的 4 个额度字段在等效判定里不丢。
- 不切 Claude Code、Codex 的页面：那是阶段 4（附录 H）。阶段 3 只动三个面板里 Metrics 的接线处，面板入口 `agentRegistryComponents.js` 不动。
- 不改对外的 IPC 与落盘格式：`AGENT_METRICS`、`AGENT_QUERY_METRICS`、`HOME_GET_TODAY_STATS`、`HOME_GET_TOKEN_TREND` 的载荷字段和面板状态文件保持原样（§2.1）；K.7 第 1 条定了不引入显式的未知值。
- 不碰 `ChatView` 的 Metrics（`useChatStream.js`）：它不是四家之一；`TokenMetaRow` 的 props 不变（K.7 第 7 条）。

### K.7 决定（2026-12-19 主会话代定，用户可改）

K.5 的十条由主会话代定如下，用户可以改；改了就同步改 K.3、K.4 里对应的行。

| K.5 | 决定 | 落到哪里 |
| --- | --- | --- |
| 1 | 未知与 0：不改数据形状与落盘格式，不引入显式的未知值。只守两条——“0 不显示成数字”“缺字段的样本不用 0 覆盖已知值”（Codex 的终值样本已经这样处理，`turnStore.js:262-265`）。§4 的“unknown 不得变成 0”按这两条执行 | K.2.3“未知”一行、K.6 第 4 条；写进 K.3.1 的等价测试 |
| 2 | WorkBuddy 的终值是会话累计量：不当作基线。另立提交修口径（翻译层，只动这一处）：本轮已有 live 用量样本时不采用 `result.usage` 的累计值，或按回合起点差分，以实测为准；修完再录 WorkBuddy 的 golden | 附录 B“WorkBuddy 的终值是会话累计量”一行；K.3.1、K.3.2 的 WorkBuddy 行；K.6 第 1 条的例外 |
| 3 | Antigravity 上下文：做映射 `contextUsed / contextSize → contextUsage / contextWindow`，放在 adapter 里。状态栏会多出上下文环，是预期的可见变化：进真实回归；界面基线里 Antigravity 的相关截图只允许这一处差异，重采并写明 | K.3.1 的 Antigravity 行与真实验证第三条 |
| 4 | Antigravity 每轮两条终值：以 `prompt_result` 那条为准；没有 `prompt_result` 时才用 `usage_update` 那条；两条不一致时以 `prompt_result` 为准。规则写进 golden、测试与 adapter | K.3.2 的 Antigravity 行 |
| 5 | 重开后的状态栏用量以空为基线：Antigravity 重开后只有型号与上下文环，用量为空；WorkBuddy 重开后状态栏只有型号，用量为空。恢复路径另立条目（附录 B），不在阶段 3 | K.3.1 真实验证第二条、K.4 第 3 条；附录 B“Antigravity、WorkBuddy 重开后状态栏与页脚是空的”一行；实际记录见 E.15 |
| 6 | Claude 的 4 个额度字段：在 K.3.1 收进等效判定（公共键加本家键），不等阶段 4 | K.3.1 第三行 |
| 7 | ChatView 不碰；`TokenMetaRow` 的 props 不变 | K.6 最后一条 |
| 8 | 5 个门禁外测试在 K.3.1 之前纳入 `npm test`：已做。`d0355f0` 把五个登记进 `test:segment1`（第一段 148 个文件 1526 项，1525 通过 / 1 跳过；第二段 517 / 517） | K.1.6 末句、K.4 第 5 条 |
| 9 | Claude 查询冷路径：先写测试核对，属实就修（主进程接线，单独提交，真实验证） | 附录 B“Claude 查询冷路径的推送把 `sessionId` 填成了 `cliSessionId`”一行；K.3.1 的 Claude 这一步之前 |
| 10 | 附录 C 的待验证项不阻塞阶段 3：原文不改，不等它们验证 | — |

**顺序。** 阶段 3 先做；阶段 1 补完（附录 L）的冻结面基线在阶段 3 的提交之后采。原因：`StatusBarMetrics.vue`、`TokenMetaRow.vue`、`useAgentMetricsController.js`、`agentMetricsMerge.mjs`、`metricsDedupHelper.js`、`persistedMetrics.mjs` 与 `claudeCode/index.vue`、`codeX/index.vue` 都在阶段 1 的 191 个冻结文件里（L.1），阶段 3 要改其中两家的 `index.vue` 和 `claudeCode/utils/claudeMetricsMerge.mjs`，先采的基线会被阶段 3 的提交弄脏。

## 附录 L：阶段 1 补完实施清单（2026-12-19）

本附录把 F.4 第 3 条（补完阶段 1）拆成里程碑，体例同附录 K。依据是 §4 的阶段 1、F.4、G.3 第 1、2 条、H.2、H.3 的“切换面板之前公共件必须覆盖的状态”，以及对提交 `29e38c5` 的盘点。盘点的完整报告在 `test-results/phase1/plan.md`（git 忽略目录，不入库；下文的“计划 §x”指那份文件的小节），逐文件清单、逐项差别和状态编号（C-01…C-34、X-01…X-25）在同目录的 `inventory.md`，191 个冻结文件的清单在同目录的 `frozen-surface-29e38c5.txt`；这两个文件同样不入库，正文不复制它们。L.1、L.2 是读代码得出的事实；L.3 起是计划，决定在 L.8（2026-12-19 主会话代定，用户可改）；其中 L.8 第 1、2 条与 L.3 的部分句子已被附录 M 取代，被取代的句子保留原文并就地注明。另：计划 §8 第 1 条说“`ProviderChannelsSettings` 给表单传了 `channel-defaults`、`ProviderChannelForm` 没声明这个 prop，所以 Antigravity 的‘新渠道初始型号’实际没有生效”——已核实有误（2026-12-19，`test-results/ui-symmetry/matrix.md` §7 第 5 条，不入库）：默认型号由列表的 `addProvider()` 写进草稿生效（`ProviderChannelsSettings.vue` 第 211–224 行），未声明的 `:channel-defaults` 只是多传了一个无害的 prop，见附录 M 与附录 B 同名一行。做没做到以提交号和截图对照报告为证，不往本方案追加过程日志（G.3 第 3 条）。

### L.1 结论与范围

1. 要补的不只是 F.4 第 3 条字面上的“`/`、`@` 和渠道列表 / 表单”。按 H.2 的 9 条和 H.3 的 10 条，两家现有实现里公共件还没有的状态分布在 12 个能力域；要做到“切换提交只改注册表一行”（H.1），公共壳必须在阶段 1 结束时把这些状态全部接住。
2. 两家核心 Agent 的生产路径依赖 191 个文件：`claudeCode/` 53、`codeX/` 32、公共件（`agentCommon/`）97、其它 9，是四个入口（`claudeCode/index.vue`、`codeX/index.vue`、两家的 `APISetting.vue`）的传递 import 闭包。公共件里只有 15 个是两家核心 Agent 不依赖、只被共用壳用的：`CliAgentPanelShell.vue`、`CliEnvironmentSetting.vue`、`ComposerMentionPopup.vue`、`ComposerSlashPopup.vue`、`ProviderChannelForm.vue`、`ProviderChannelsSettings.vue`、`cliAgentPanelProfile.mjs`、`createAgentStreamComposable.mjs`、`useCliEnvironmentSetting.js`、`useComposerAssist.js`、`channelFormModel.mjs`、`composerAssist.mjs`、`historyHydration.mjs`、`orchestrationMaterialization.mjs`、`turnFailureModel.mjs`。做法因此是：新增公共件，只改这 15 个；97 个冻结公共件里只允许一处加一个可选 prop。
3. 硬约束（计划 §1）：
   - T1（`tests/provider-architecture-boundary.test.mjs`）：公共件不得 import 任何 Provider 目录，文件名与导出名不得含四家的名字。被 Node 测试直接 import 的 `panelProfile.mjs` 这类文件不能引 `.vue`，Provider 专属的 Vue 内容只能经插槽或组件 prop 注入。
   - 新增公共件必须登记 `tests/codehub-common-ownership.test.mjs` 的 `PUBLIC_MANIFEST`，欠账基线只减不增；所以公共件不能叫 `useSlashCommands.js`（与 Claude 的私有文件同名会被判成新增欠账）。
   - 新测试不会自动进门禁：`npm test` 两段和 `test:contract` 的匹配规则都是显式的，新测试要加进 `package.json` 的 `test:segment1`。
   - 三份测试从壳的源码里切出片段执行（`cli-agent-composer-fallback`、`cli-agent-composer-assist`、`cli-agent-runtime-selectors`），依赖锚点原文（`const panelCapabilities = ref(null)`、`async function sendMessage(`、`if (!profile.getRunModeRuntime) return profile.runModes` 等）：改壳时保住这些锚点，或在同一个提交里同步改测试。
   - 共用壳和两家核心面板的 `<style>` 都不是 scoped，类名重名，后加载的覆盖先加载的。
4. 体量与证明。拆成 10 个里程碑（M0–M9）加 1 个可选（M10）：约 22 个新文件、约 20 个修改文件，约 2,300 行新增、约 1,150 行改动（不含测试代码），约 350 个用例。每一步的证明是同一套：门禁全绿、冻结面哈希不变、Claude Code / Codex / 共享界面的 58 张截图逐字节一致；动了共用壳的步骤另加 Antigravity / WorkBuddy 的 36 张逐字节一致（L.4）。
5. 与阶段 3 的先后：阶段 3 先做；M0 的参考截图与冻结面基线必须在阶段 3 的提交之后采（K.7）。

### L.2 测试手段

没有 vitest 和浏览器；`jsdom`、`@vue/test-utils` 在依赖里但没有任何测试在用，也没有能 import `.vue` 的 loader。沿用三种做法：

| 对象 | 做法 | 先例 |
| --- | --- | --- |
| 纯函数、composable | 直接 import；`globalThis.window.electronAPI` 打桩 | `tests/claude-slash-model-state.test.mjs`、`tests/cli-agent-composer-assist.test.mjs` |
| SFC | `vue/compiler-sfc` 编译必须无错；模板编译成渲染函数，用 `createSSRApp` + `renderToString` 渲染成 HTML 断言；模板用到的状态用一个普通对象当 `setup()` 的返回值注入，子组件用桩 | `tests/cli-agent-composer-assist.test.mjs` 第 495–528 行 |
| 面板里的逻辑 | 从源码切出一段用 `new Function` 执行 | `tests/cli-agent-composer-fallback.test.mjs` |

SSR 那一段提成共享辅助 `tests/helpers/sfc-ssr.mjs`（带 i18n 实例，读真实的 `zh-CN.json`、`en.json`），不引入新依赖。覆盖不到的是焦点、真实键盘事件、IME、弹层定位和像素，靠截图对照（L.4 的 P3、P5）和可选的 M10。所以每个公共件都按“逻辑进 composable 或纯模块，SFC 只做展示”来拆，状态用例尽量落在前两层。

### L.3 公共件的目标形态

总原则四条：现有 15 个共用壳专属的公共件只做向后兼容的增量，新 prop、插槽、钩子缺省时不渲染任何东西、不发任何 IPC，Antigravity / WorkBuddy 的调用方不改就没有变化；两家核心 Agent 依赖的 97 个公共件默认不动，唯一的例外是 `HistorySidebar.vue` 加一个可选的标题派生 prop（`formatTitle`）；新的公共件谁都不引用，先建好、测好，等阶段 4 接入；profile 只放数据与函数（可以被 Node 直接 import），Provider 专属的 Vue 内容经壳的命名插槽或组件 prop 进来——各家的 `index.vue` 在阶段 4 会从一整块面板变成“壳 + profile + 几个插槽”。

| 公共件 | 要点 |
| --- | --- |
| 面板 profile（`cliAgentPanelProfile.mjs`） | 新增字段全部可选，缺省等于现在的行为，只做声明与校验：`capabilities.topBar`、`capabilities.sessionInstruction`、`runModes` 允许为空（Codex 没有运行模式）、`toolbar`（型号 / 运行模式 / 档位三个开关）、`entries`（插件与技能入口）、`sessionControls`（开关与下拉的数据）、`commands` 与 `commands.dispatch`（分发协议的四种结果：`done`、`passthrough`、`inject`、`inject_async`）、`slashPopup.visibleWhen`、`taskSurface`、`history.loadGuard` / `deferred` / `deriveTitle`、`projectSettings`、`planOverview`、`statusBar`（`backgroundTaskCount`、`modelDisplay`）、`sessionInstruction`、`settings.environment` 的追加选项 |
| 面板壳（`CliAgentPanelShell.vue`） | 新插槽 `#dialogs`（本家对话框）、`#slash-model-group`（`/` 弹层的模型分组）、`#task-surface`；新 prop `messageItemComponent`（消息项组件）。其余按 profile 渲染：顶栏、工具栏入口与会话控件、任务页签、安全模式占位、计划总览、额外目录、状态栏附加入参、指令入口 |
| `/` 与 `@`（改 `useComposerAssist.js`、`ComposerSlashPopup.vue`；新增 `utils/slashCommandSources.mjs`、`composables/useComposerCommands.js`） | 命令合并是纯函数，Claude 与 Codex 的三种来源、两种描述风格都是入参；清单的状态机管本地 220 毫秒、远程 800 毫秒的防抖与进行中不重复。`useComposerAssist` 增 `deps.localCommands`（有应用内命令时 `/` 按钮常驻）、`keyOrder`（`'mention-first'` 维持现状，`'slash-first'` 给 Codex）、`searchFallback`、`mentionCachePolicy`，后三项缺省等于现在的行为。`ComposerSlashPopup` 增 `#model-group` 插槽、分组标签、加载条，不传时 DOM 不变。**已由附录 M 取代**：`/` 按钮输入框可用时四家都显示；菜单 = 公共本地命令（`/model`）+ 各家本地命令 + CLI 报告的命令（M.3、M.4） |
| 工具栏（留在壳的模板里，改由 profile 驱动） | 左侧附件、`@`、`/`、插件与技能、指令按钮与启用开关，三个新入口全部 `v-if`，两家 CLI 不声明就不出现；右侧型号 / 运行模式 / 档位按 `toolbar` 显示，其后按 `sessionControls` 渲染。控件尺寸取自 Claude 的 `InputToolbar.vue`（按钮 28×24、圆角 5、下拉高 24）；运行模式的选项文字改走 i18n。**已由附录 M 取代**：左侧固定附件、`@`、`/`，其余入口收进 `/` 或加号菜单；右侧固定模型按钮、运行模式（有该能力的家）与会话选项，不再用原生下拉选模型 / 档位（M.3） |
| 模型与档位弹窗（新增 `ModelPalette.vue`、`useModelPalette.js`） | 以 Claude 的 `SelectModel.vue` 为底本：宽 420，行是名称 + 型号 + 当前对勾，档位圆点累积高亮；只回传选择，不写 IPC，`open()` 的返回值兑现成 `{ id, effort }` 或 `null`；Codex 的型号说明、版本提示行、按 CLI 版本门控的档位经 props 给。**已由附录 M 取代**：四家统一一个「模型与思考强度」弹窗，入口是模型按钮与 `/model`；模型录入统一为“默认模型 + 其他模型”，Claude 的分档槽位按 SDK 返回的数据驱动（M.2、M.3） |
| 控件与顶栏（新增 `EffortDots.vue`、`ToggleSwitch.vue`、`PanelTopBar.vue`、`styles/composer-controls.scss`） | 圆点两种形态（弹窗里累积、`/` 弹层里只当前档）；开关两种尺寸；顶栏以 Claude 的 `ClaudeToolbar.vue` 为底本，按 `capabilities.topBar` 与 `profile.navigation.jumpTargets` 渲染；颜色只用 `--cc-*` 变量 |
| 渠道列表（改 `ProviderChannelsSettings.vue`；新增 `utils/channelListModel.mjs`） | 删除后的 active 边界、头像字母、行摘要、默认名、副本命名是纯函数，策略是入参、不按 Provider 分支。新 prop `listPolicy`（`onDeleteActive` 取 `'activate-adjacent'` 或 `'none'`，另有 `avatarLetter`、`rowDetail`、`defaultName` 等）与 `adapter`（`readRow` / `writeRow`，替换现在按 `kind` 的分支与 `settingsConfig` 回写）；新插槽 `#title-actions`（“修复 … 配置”的按钮位）、`#row-actions`（“从本地配置覆盖”的按钮位），行为留在各家。公共列表只认 `api.probe`（主进程取已保存的 Key，不回传）；两家现在传明文 Key 的 `validateKey` 在阶段 4 换设置页时由 handler 改造替换（H.1 已列）。**已由附录 M 补充**：行内图标集合与副文案四家统一（M.4） |
| 渠道表单（改 `ProviderChannelForm.vue`；新增 6 个字段组件与 `utils/channelFormDraft.mjs`） | 公共对话框骨架 + 简单渠道的默认字段组（Antigravity / WorkBuddy 继续用默认字段组，DOM 不变）。新 prop `adapter`（`read(provider) → draft`、`write(draft) → row`、`validate(draft) → errorKey`）、`copy`（地址标题、提示、占位等文案键）、`keyApplyUrl`；新插槽 `#fields`（替换整个字段区）、`#before-fields`、`#after-fields`。字段组件在 `agentCommon/components/channelFields/`：`ChannelFieldText`、`ChannelFieldSecret`、`ChannelFieldUrl`、`ChannelFieldSelect`、`ChannelFieldModelSlots`（命名固定的型号槽位：Claude 的四级、Codex 的主型号加备用 1–3）、`ChannelFieldCode`。草稿打开时 `read`、保存前 `write` 与 `validate`，校验失败不关窗；Claude 与 Codex 的表单在阶段 4 由各自的设置页用这些组件在 `#fields` 里拼出来，校验规则是各自 adapter 里的函数。**已由附录 M 取代**：模型区四家统一为“默认模型 + 其他模型（chips）”，Codex 的备选模型 1–3 并入“其他模型”，Claude 的 SDK 档位槽位折叠为“分档映射（高级）”；“获取模型列表 / 测试连接”升为公共能力（M.2、M.4） |
| 环境区（改 `CliEnvironmentSetting.vue`、`useCliEnvironmentSetting.js`） | 按 `settings.environment` 的新选项渲染：行数（Claude 不显示 npm）、路径行常驻或折叠、重新检测是否强制、自定义路径的初值来源、安装与更新成功的文案键；缺省等于现状。**已由附录 M 补充**：四家都用公共环境区，版本徽章、路径行（可选）、安装 / 更新、安装命令提示（有就显示）、说明文字（Antigravity 的安装命令提示与指南链接、WorkBuddy 的 CLI 名称说明）按 profile 声明；“恢复本地配置（修复…配置）”在 API 渠道区块标题右侧的 `#title-actions` 插槽、仅 Claude Code / Codex 声明，位置文案统一（M.4） |
| Task Surface（新增 `utils/taskSurfaceState.mjs`、`components/TaskSurfaceBar.vue`、`composables/useSessionInstruction.js`） | 任务项模型与状态机的公共部分（解析 TodoWrite / plan 载荷的留在 Claude）；任务条以 `ClaudeTaskBar.vue` 的模板与样式为底本，类名去掉 `claude` 前缀；`profile.taskSurface.view()` 非空时顶部信息坞多一个“任务”页签，新任务出现时切到它并展开。`useSessionInstruction.js` 是两家 `index.vue` 里逐行相同的那一段（当前会话的启用状态、读取失败按未启用、开关写入后重读、发送前取指令） |
| 消息列表与工具卡 | 只留挂载点：壳的 `messageItemComponent` prop 透传给公共 `MessageList`。Claude 的 12 个私有副本、7 个专属文件、compact 摘要剥离与本地命令回显过滤留到阶段 4；`ManageSkills` / `ManagePlugins`（1,585 行）同样留到阶段 4（L.8 第 6 条） |
| Metrics 展示 | 只定接口，实现在阶段 3（附录 K）：表示层只消费标准快照，消费者就是现有的 `StatusBarMetrics`、`TokenMetaRow`、`useAgentMetricsController`，入参已经够用；等效判定的键由各家的翻译层给（K.7 第 6 条），状态栏的 `backgroundTaskCount` / `modelDisplay` 由壳的 `statusBar` 钩子传 |

不进公共件的差别，各留各家：`/memory`、`/commands`、`/diff`、`/init`、`/review`、`/plan` 的命令体（各家 adapter 的 `commands.dispatch`，公共件只认分发协议的四种结果）；Claude 的 config.json 双向同步与四个开关、Codex 的 config.toml 格式化与 auth.json 联动（各家的自定义字段或 adapter，是各家配置文件的形状）；Claude 的“等级”（Haiku / Sonnet / Opus / Reasoning）与“只选等级不改模型”、Thinking 开关；Codex 的档位名与随 CLI 版本的门控；Codex 的网络访问 / 文件访问权限 / 网页搜索三个名字（`sessionControls` 的数据，公共工具栏只有开关和下拉两种形态；**已由附录 M 取代**：收进统一的“会话选项”弹层，且会话选项弹层是声明了才出现的公共能力）；Claude 专属的工具卡、对话框、专有内容卡与任务载荷解析（architecture §3.3 划给 Provider 适配层）；账号登录 / 使用方式区块（两家 CLI 的设置页，两家核心 Agent 的账号登录未产品化，architecture §4.1；**已由附录 M 取代**：使用方式做成公共可选区块，支持的家声明后显示两个选项，目前只有 Antigravity / WorkBuddy）。

底本里不照搬的四处，Claude Code 在阶段 4 切换时会有可见变化，逐条写进那次的切换说明：`/` 弹层打开时 ↑↓ 归弹层，不归输入历史；写死的文案一律走 i18n 键；运行模式下拉跟随工具栏的禁用态；模型弹窗只回传选择、不写 IPC。

### L.4 里程碑

每个里程碑单独提交、单独过证明。证明五项：

- P1 门禁：`npm test`、`npm run test:contract`、`npm run build`、`npm run test:e2e` 全绿（§5）。
- P2 冻结面：`node --test tests/codehub-core-frozen-surface.test.mjs`（M0 建立）——191 个文件的内容哈希与文件集合不变，`agentRegistryComponents.js` 里两家的 `panel` / `settings` 四行原文不变。Claude Code / Codex 目录下的文件一个字节都不能变；冻结的公共件只允许 M4a 那一处可选 prop（在那一步更新基线并在提交说明里写明）。
- P3 截图（Claude Code / Codex / 共享界面）：按正序与反序各采一次（反序是先打开两家 CLI，让共用壳的非 scoped 样式先加载，专门盯样式泄漏），两份对照里 `shared/*`、`claude-code/*`、`codex/*` 共 58 张全部 `identical`，`differs` 与 `missing` 都是 0。采集与对照用 `tests/e2e/capture-ui-baseline.cjs`；清单与对照报告放 `tests/baseline/codehub-ui/phase1-before/`（入库），截图放 `docs/local/baseline/phase1-ui/`（本地）。
- P4 读两家面板与设置页源码的 35 个测试文件一个都不用改（它们读的文件没变）。
- P5（动了共用壳、渠道表单、环境区时）：反序那一份里 `antigravity/*`、`workbuddy/*` 共 36 张也全部 `identical`。

| 里程碑 | 做什么 | 用例 | 证明 | 体量 |
| --- | --- | --- | --- | --- |
| M0 护栏与参考（不改产品代码） | 冻结面守卫 `tests/codehub-core-frozen-surface.test.mjs`（纯文件扫描，登记进 `test:segment1`；基线 `tests/baseline/codehub-core-frozen-surface.json` 记 191 个文件的 sha256 与来源入口，多一个、少一个、内容变了都失败并报出文件，`UPDATE_CORE_FROZEN_SURFACE=1` 重采）；参考截图与冻结面基线按 P3 的两种顺序各采一次、各再采一次验证可重复，先验证反序采集确实让共用壳的样式先加载了；把 4 份不在门禁里的基线测试加进 `test:segment1`（L.8 第 7 条） | 守卫 4 项 | 建立参考 | 1 个测试（约 140 行）、1 个基线 JSON、`package.json` 1 行 |
| M1 设计 token 与控件 | `ui-contract.md` §2 加 token 对照表；新增 `composer-controls.scss`、`EffortDots.vue`、`ToggleSwitch.vue`、`PanelTopBar.vue` | 约 25 项（`tests/composer-controls.test.mjs`）：编译无错；圆点、开关、顶栏各状态的 SSR 渲染；源码里只有 `--cc-*` 变量 | P1–P4 | 新增 4 个文件（约 370 行），不改产品代码 |
| M2 `/` 与 `@` | 新增 `slashCommandSources.mjs`、`useComposerCommands.js`；改 `useComposerAssist.js`、`ComposerSlashPopup.vue`。壳暂不接线，两家 CLI 不受影响 | 约 90 项（`tests/composer-command-sources.test.mjs`、`tests/composer-assist-coverage.test.mjs`）：命令合并、清单状态机、按键优先级、`@` 的回退与缓存、弹层渲染；现有 41 项 `cli-agent-composer-assist` 与 10 项 `cli-agent-composer-fallback` 不变 | P1–P4 | 新增 2 个（约 280 行），改 2 个（+105 行） |
| M3 模型与档位弹窗 | 新增 `ModelPalette.vue`、`useModelPalette.js` | 约 30 项（`tests/model-palette.test.mjs`）：对勾、空列表、当前型号不在列表时高亮第一项、档位下标、取消、键盘；源码里不出现 `window.electronAPI` | P1–P4 | 新增 2 个（约 350 行） |
| M4a profile 字段与壳的插槽、钩子 | 改 `cliAgentPanelProfile.mjs`、`CliAgentPanelShell.vue`；`HistorySidebar.vue` 加可选的 `formatTitle`。两家 CLI 的 profile 不声明新字段，渲染不变 | 约 30 项（`tests/cli-agent-shell-extensions.test.mjs`，用照 Claude 形状与照 Codex 形状的两个桩 profile 驱动）：字段校验、安全模式占位、计划总览、额外目录、状态栏入参、四种分发结果、标题派生；现有 34 项不变 | P1–P5 | 改 3 个文件（约 +330 / −25 行） |
| M4b 工具栏按 profile 扩展 | 只改壳的模板：入口、`toolbar` 开关、`sessionControls`；新增 `useSessionInstruction.js`；语言包加运行模式三个选项等新键 | 约 15 项（`tests/composer-toolbar-entries.test.mjs`）：入口随 profile 出现与消失、禁用态传递到每个控件、指令状态；“不声明时与 M4a 之前逐节点相同” | P1–P5（36 张逐字节一致是硬门槛） | 改 2 个（+200 / −30 行），新增 1 个（约 70 行） |
| M5a 渠道列表与表单的纯逻辑 | 新增 `channelListModel.mjs`、`channelFormDraft.mjs` | 约 40 项（`tests/provider-channel-list-policy.test.mjs`、`tests/provider-channel-form-draft.test.mjs`）：删除边界、相邻激活的下标、副本命名、草稿读写、校验失败不关窗 | P1–P4 | 新增 2 个（约 200 行） |
| M5b 渠道表单的字段组件与环境区 | 新增 6 个字段组件；改 `ProviderChannelForm.vue`、`ProviderChannelsSettings.vue`、环境区两个文件、profile 的 `settings.environment` 校验。两家 CLI 的调用方不改，DOM 不变 | 约 80 项（`tests/provider-channel-fields.test.mjs`，扩展 `cli-environment-setting.test.mjs`）：用 Claude 形状与 Codex 形状两个夹具拼出两家的表单与校验（Codex 的选预设带出协议，按附录 B 里那条的正确做法做）；每个字段组件的状态；环境区的各选项 | P1–P5 | 新增 6 个（约 500 行），改 5 个（+280 / −110 行） |
| M7 Task Surface | 新增 `taskSurfaceState.mjs`、`TaskSurfaceBar.vue`；改壳（任务页签、自动切换并展开、关闭）与 profile（`taskSurface` 校验） | 约 25 项（`tests/task-surface.test.mjs`）：状态机的每个操作与空态、视图模型、任务条渲染、页签徽标 | P1–P5 | 新增 2 个（约 520 行），改 2 个（+80 行） |
| M6 去掉公共件里的 `kind` 分支 | `ProviderChannelForm.vue` 10 处、`ProviderChannelsSettings.vue` 4 处改为调用方传入（`copy`、`fields`、`adapter`）；改 `antigravity/panelProfile.mjs`、`codeBuddy/panelProfile.mjs` 与两家的 `APISetting.vue`（改为传数据）；守卫加第 5 条规则：`ProviderChannel*.vue`、`CliAgentPanelShell.vue`、`Composer*.vue` 的脚本与模板里不得出现与四家 id 字面量的相等比较 | 约 8 项（扩展 `provider-channel-settings-ui.test.mjs`） | P1–P5 | 改 6 个文件（+150 / −90 行） |
| M9 文档与退出条件 | `ui-contract.md` 加“面板 profile 与壳的插槽”“Metrics Presentation 接口”两节；`architecture.md` §8 的“尚未完成”改成现状；本文件 G.1、G.2 按最终状态核对，按 G.3 第 3 条写阶段 1 的退出记录（对照退出条件逐条给证据：提交号、门禁数字、两份对照报告的 `identical` 数） | 0 | 汇总证据 | 3 个文档 |
| M10（可选）开发态陈列页 | 一条只在 `import.meta.env.DEV` 下注册的路由，把每个公共件按状态并排列出（左边 Claude 的形状、右边 Codex 的形状），数据全是桩；生产构建里核实没有这个 chunk。不改截图采集流程，是否给采集工具加一组“公共件 × 状态”另行决定（加就意味着整体重采，单独成提交） | — | 生产构建里没有 | 1 个页面与其数据（约 450 行） |

做完 M4b 时 H.2 的 9 条全部有了承接；H.3 的 10 条里第 6 条在 M7、第 7 条只留挂载点、第 9 条只定接口，其余都有了承接。渠道与环境区的状态（C-19–C-27、X-14–X-18）在 M5。

### L.5 顺序与依赖

`M0 → M1 → M2 → M3 → M4a → M4b → M5a → M5b → M7 → M6 → M9 →（M10）`。

- M1–M3、M5a 只新增文件，风险最低，先做；它们之间没有依赖，可以换序。
- M4a 依赖 M2、M3 的接口定稿；M4b、M7 依赖 M4a；M5b 依赖 M5a。
- M6 排在最后：它是唯一要动 Antigravity / WorkBuddy 目录的一步，前置是那边的并行改动已提交、主会话同意动两家的设置页。
- 任何一个里程碑的截图对照出现 `differs`，先查清再继续，不带着差异往下做。
- M0 的参考截图与冻结面基线必须在阶段 3 的提交之后采（L.1 第 5 条）；首页带版本号，中途打了新包要在新基线提交上重采参考。

### L.6 明确不做的

- 不切换任何一家：`agentRegistryComponents.js` 里四家各自的 `panel` / `settings` 两行不动；Claude Code / Codex 不声明 profile、不写 adapter、不改 `index.vue`；`claudeCode/`、`codeX/` 目录下的文件一个都不动（包括不修 E.7 里属于这两家的问题）。
- 不改主进程、preload、IPC、handler（H.1 里“换设置页之前先改 handler”是阶段 4 的前置提交）；不重写 transport、会话运行、鉴权（§3 的极高风险项）。
- 不合并 Claude 的 12 个消息私有副本与 7 个专属文件；不上提 `ManageSkills` / `ManagePlugins`；T1 基线的三条跨 Provider 引用不变。
- 不动冻结面里的公共件（`ApiBaseInput.vue`、`apiBaseCatalog.mjs`、`StatusBarMetrics.vue`、`agentMetricsMerge.mjs`、`messages/*` 等），唯一例外是 `HistorySidebar.vue` 的一个可选 prop。
- 不实现 Metrics 表示层，不写 `MetricSample → Presentation Snapshot` 的代码（阶段 3）；不把工具栏拆成独立组件，不拆共用壳（阶段 5）。
- 不改 Antigravity / WorkBuddy 的界面与行为：M6 只是把分支换成它们传入的数据，要求截图逐字节一致；不碰账号登录 / 使用方式区块。
- 不新增 Provider，不改 manifest、注册表、能力矩阵（T2 / T3），不做 ui-contract §4.3 的账号登录产品化。
- 不做附录 B 里的任何事项（步数上限、用量上限、额度展示、WorkBuddy 按模型门控等）；不做 Claude 的“首次使用检查”弹窗（H.3 未列）。
- 不引入新的测试依赖（不用 jsdom、test-utils、vitest），不做视觉回归框架。
- 不改界面基线工具的采集流程与状态清单（README 规定改了要整体重采）；M10 若给采集工具加状态，单独提交并整体重采。
- 不新增公共件的同名副本，不向欠账基线里加条目。

### L.7 风险

1. 共用壳与渠道表单就是 Antigravity / WorkBuddy 的生产路径，wb.7 刚打好、视觉验收可能还没出结论，而 M4a、M4b、M5b、M6、M7 都在改它们。缓解：所有新增都缺省不渲染；每一步要求两家 CLI 的 36 张截图逐字节一致；用户的验收没出结论时，把这几步排到结论之后。
2. 样式按加载顺序泄漏：现有采集顺序是 Claude Code → Codex → 两家 CLI，拍两家核心时壳的样式还没加载，看不到泄漏。缓解：从 M0 起每次用正反两种顺序采集对照。
3. 独立测试到不了像素和交互（焦点、键盘、IME、弹层定位），公共件在阶段 4 之前没有真实界面。缓解：逻辑尽量下沉到 composable 与纯模块；做 M10；阶段 4 切换前先在陈列页里并排截图。
4. 范围比字面大：约 3,400 行改动、约 350 个用例，分布在 10 个提交里，其中 5 个要动正在被使用的壳或表单。缓解：严格按里程碑切分，任何一步的截图出现 `differs` 就停。
5. 底本的缺陷会变成 Claude 的可见变化（L.3 末尾的四处），阶段 4 切换 Claude 时才显现，不先定下来届时会被当成回归。结论已在 L.8 第 2、3 条。
6. 与并行会话的冲突：每个新增公共件的里程碑都要改 G.1（同一份文件）；冻结面守卫落地后，别人对两家闭包里文件的正当改动也要重采基线。缓解：G.1 的改动只限追加和替换自己那几行；M0 与 M6 等那边提交后再做；守卫的失败提示写明重采办法。
7. 参考截图会过期：首页带版本号，打一次新包参考就对不上。缓解：打了新包就在新基线提交上重采两份参考，再继续后面的里程碑。
8. 读壳源码的测试依赖原文锚点，断了以后表现为 `new Function` 里的引用错误，不易读。缓解：保住锚点原文，或在同一个提交里同步改测试并说明。

### L.8 决定（2026-12-19 主会话代定，用户可改）

计划 §5 的八件事由主会话代定如下：

1. 入口机制：公共壳只提供“按声明出现”的入口与公共任务条；Claude Code、Codex 声明，两家 CLI 不声明。不替两家 CLI 决定要不要加。**（已由附录 M 取代：工具栏改为左侧固定附件、`@`、`/`，其余入口收进 `/` 或加号菜单，右侧固定模型按钮、运行模式与会话选项；底座可以多做一些功能，对用不到的家按声明不显示、不灰显——入口由声明决定，见 M.3、M.5。）**
2. 模型与档位弹窗以 Claude Code 为底本（宽 420，只回传选择、不写 IPC）。代价是 Codex 切换时弹窗从 440 变 420，确认后的写入从弹窗内挪到 Codex 的 adapter；Codex 的型号说明、版本提示行、按 CLI 版本门控的档位经 props 给。**（已由附录 M 取代：四家统一一个「模型与思考强度」弹窗，入口是模型按钮与 `/model`；模型录入统一为“默认模型 + 其他模型”，Claude Code 的 SDK 档位槽位按 SDK 返回的数据驱动——见 M.2、M.3。）**
3. “/”弹层优先于输入历史（Codex 与现有公共实现的做法）。Claude 切换时这一处会变，写进切换说明。
4. 渠道表单：公共对话框骨架 + 公共字段组件 + 插槽 + 各家 adapter（`read` / `write` / `validate`）。不采用“一家一份 JSON”的声明式字段 schema：它更适合两家 CLI 这种简单表单，但 Claude 的 JSON 双向同步、Codex 的 TOML 联动最后还是要落到自定义组件。
5. 删除使用中渠道后的策略由调用方声明（`listPolicy.onDeleteActive`）；两家核心 Agent 保持“启用相邻”（§2.2 的基线），两家 CLI 保持现状（不启用并提示）。
6. 消息列表与工具卡阶段 1 只留挂载点；`ManageSkills` / `ManagePlugins` 留到阶段 4 做 Codex 那一步时处理那三条跨 Provider 引用。不这样做的话，阶段 1 要多出约 4,100 行的搬迁。
7. 4 份门禁外基线测试加进 `npm test`：`claude-slash-model-state`、`provider-copy-identity`、`provider-handlers-characterization`、`current-plan-overview-state`，共 13 项，现在都能过；E.10 把这个问题留给阶段 1，在 M0 做。
8. 冻结面守卫进 `npm test` 第 1 段；M10 陈列页做最小版（不改截图采集流程，是否给采集工具加状态另行决定）。

## 附录 M：四家 UI 对称统一与能力矩阵（2026-12-19 与用户讨论后定）

阶段 3 完成后（E.15），四家 UI 并不对称：只有 Antigravity / WorkBuddy 在公共壳上，Claude Code / Codex 仍是各自原来的面板和表单；现行规划（L.8 第 1、2 条等）本身就保留了差异。用户看完 `test-results/acceptance-p3/side-by-side/`（四家并排，不入库；说明在同目录 `README.md`）后指出两处最主要的问题，同意主会话给的统一建议，并补充一条原则：底座可以多做一些功能，对用不到的家按声明不显示（不灰显）。用户还要求开工之前把不熟悉的功能调查清楚、规划好；两个调研会话的结论出来后再补进本附录。

两项调研已完成（2026-12-19）：模型调研的结论补进 M.2、M.3、M.6（`test-results/model-research/report.md`，不入库）；对称盘点的逐项执行清单（77 项差异、50 行能力矩阵、13 个工作块、待拍板项）在 `test-results/ui-symmetry/matrix.md`（不入库，机器可读版是同目录的 `matrix.json`），其中纯事实的纠正与补行进 M.4 和能力矩阵，`matrix.md` §10 的待拍板项等用户确认后再补进本附录。

本附录是 2026-12-19 与用户讨论后定下的方向与逐项决定（用户可改）。M.1 是截图与代码里的事实，其余各节是决定。被本附录取代的旧条目（L.8 第 1、2 条，L.3 与 G.1 的相关句子）保留原文并就地注明“已由附录 M 取代”。Claude Agent SDK 的事实是 2026-12-19 的调研在隔离 HOME、占位凭据、黑洞端点下探测核对的（`test-results/model-research/report.md` 第 1 节），未用真实 Key、未触发登录。

### M.1 现状缺口（事实）

阶段 3 只统一了指标显示（状态栏、页脚、Home 四家同一口径，E.15）。输入框下方工具栏、新增渠道的模型选择等四家各不相同（证据：`test-results/acceptance-p3/side-by-side/` 的 01–09 并排图与 `test-results/acceptance-p3/README.md`，不入库）。三处主要的：

- **工具栏左侧**：Claude Code / Codex 有 📎 附件、@、`/`，以及插件、技能、“指令”按钮与启用开关（`claudeCode/components/InputToolbar.vue`、`codeX/components/InputToolbar.vue`）；Antigravity / WorkBuddy 只有 📎 与 @，会话开始后 CLI 报上命令才多出 `/`（`agentCommon/components/CliAgentPanelShell.vue`；`side-by-side/02-composer-unconfigured.png`、`09-composer-configured.png`）。
- **工具栏右侧**：Claude Code 是运行模式下拉，中文界面里也显示英文 `Edit automatically`（`claudeCode/components/InputToolbar.vue` 第 88–90 行）；Codex 是 网络 / 工作区可写 / 缓存搜索；Antigravity 是 模型 / 运行模式 / 思考强度（截图中是 `gemini-3.1-pro-preview`、`默认`、`high`）；WorkBuddy 是 模型 / 只读 / “当前渠道的推理强度由模型服务端决定”（`side-by-side/09-composer-configured.png`）。
- **新增渠道的模型区**：Claude Code 是「分档模型」四个输入（Haiku / Sonnet / Opus / 推理模型）加「主模型层级」（`claudeCode/components/ProviderForm.vue`）；Codex 是主模型加「备选模型 1–3」（`codeX/components/ProviderForm.vue`）；Antigravity / WorkBuddy 是「默认模型」加「其他模型」chips，右上角有「获取模型列表 / 测试连接」（`agentCommon/components/ProviderChannelForm.vue`）（`side-by-side/07-settings-add-dialog.png`）。

> 以上是 2026-12-19 开工前的现状；实施后的最终状态、差异与证据见 M.7 与 E.16。

### M.2 模型录入与选择统一

- 四家统一为「默认模型 + 其他模型（chips，可删）」。Codex 的「备选模型 1–3」并入「其他模型」，内置的三条兜底（`CODEX_MODEL_SLOT_FALLBACKS`：`gpt-5.6-terra`、`gpt-5.6-sol`、`gpt-5.6-luna`，`packages/agent/shared/providerModelGuard.mjs` 第 30 行）不再显示。Claude Code 的主选择同此，它的 SDK 档位映射折叠为「分档映射（高级）」。
- 通道与运行时联动：渠道表单录入的模型清单就是运行时可选清单（Antigravity 另与会话目录取并集，现状不变，附录 J.6）。
- **Claude Code 的模型槽位（2026-12-19 调研结论，`test-results/model-research/report.md` 第 1 节，不入库；探测在隔离 HOME、占位凭据、黑洞端点下做，未触发登录、未用真实 Key）：**
  - `supportedModels()` 在主进程可拿到，且不依赖网络与登录。做法：短生命周期的 `query()`（空 prompt generator，不发任何对话）加 `pathToClaudeCodeExecutable` 指向应用实际用的系统 CLI（本机 `claude` 2.1.306），约 0.56 秒返回 CLI 自带的静态清单（完全不设 API Key 也成功，非请求 Anthropic API）。
  - 清单是 5 行：`default`、`opus`、`fable`、`sonnet`、`haiku`；系统 CLI 2.1.306 下的解析结果是 `fable → claude-fable-5-1`、`default → claude-opus-5-5`、`sonnet → claude-sonnet-5-5`、`haiku → claude-haiku-5-5`。每项带 `resolvedModel`、`displayName`、`description`、`supportedEffortLevels`（`low / medium / high / xhigh / max`）等，并反映 `ANTHROPIC_DEFAULT_*_MODEL` 的映射（设了映射值时 `resolvedModel` / `displayName` 跟着变）。
  - 必须指向应用实际用的那份 CLI：不传 `pathToClaudeCodeExecutable` 时 SDK 用它内置的旧 CLI，返回的是另一份旧目录（`default / opus[1m] / sonnet / sonnet[1m] / haiku`，`opus-4-8 / sonnet-5 / haiku-4-5`，约 1.4 秒）。所以结果要按 CLI 路径 / 版本缓存，并保留静态兜底。
  - 别名由 CLI 在本地解析成具体型号 ID 再发给端点（回环抓包实测：`--model fable` 发 `model: "claude-fable-5-1"`，`--model sonnet` 发 `claude-sonnet-5-5`）；`ANTHROPIC_DEFAULT_FABLE_MODEL` 存在并可用：设了之后 `--model fable` 发映射值，`sonnet` / `opus` / `haiku` 同理。所以第三方端点可以把 `fable` 槽位映射到端点认识的模型 ID；不映射时会发 `claude-fable-5-1`，第三方端点大概率没有这个模型。
  - `reasoning` 槽位与 `ANTHROPIC_REASONING_MODEL`：来自基线导入 `cbd6ae3`（2026-06-10），没有说明；SDK 0.3.214 完全不用它（包里 0 次出现），Claude Code CLI 2.1.306 也没有这一档（`supportedModels()` 的清单里没有 reasoning；`--model reasoning` 时 CLI 把字面量 `reasoning` 原样发给端点并输出 `[claude-code:unrecognized_model]` 警告，同时设 `ANTHROPIC_REASONING_MODEL` 也无效）。
  - `fallbackModel`（`Options` 里可写逗号分隔的多个，管理设置 `Settings` 里是数组；CLI 2.1.306 有 `--fallback-model`）是主模型过载 / 不可用时的自动回退链，与 Codex 的手动“备选模型槽位”不等价；不做对称。
- **决定（2026-12-19 调研后）：**
  - 槽位按 `supportedModels()` 返回的 `value` 驱动，静态兜底为 `haiku / sonnet / opus / fable`；按 CLI 路径 / 版本缓存，失败时回退到静态表。
  - 新增 `fable` 槽位，并在 env 映射中加 `ANTHROPIC_DEFAULT_FABLE_MODEL`（旧版 CLI 没有 fable 时隐藏或标注不可用）；第三方渠道未映射的槽位不作为可选项冒充可用模型（或标注需映射）。`supportedModels()` 是 CLI 的别名目录，不是第三方端点的模型清单，每个槽位映射到端点真实模型 ID 仍靠渠道的 `tierModels`。
  - 从界面与 env 下发中去掉 `reasoning` 槽位；旧数据的 `tierModels.reasoning` 与 `selectedTier='reasoning'` 兼容读入并迁移（归一为默认档或普通模型映射），避免把 `selectedTier='reasoning'` 误当具体模型。
  - `fallbackModel` 不用于对称：它做的是自动回退，不做成 Codex 那样的手动备选槽位。

### M.3 输入框下方工具栏统一

- 左侧固定：📎 附件、@ 引用、`/` 命令；其余入口（插件、技能、指令开关等）收进 `/` 或加号菜单。
- 右侧固定：模型按钮（显示当前模型名，点开统一的「模型与思考强度」弹窗）+ 运行模式（有该能力的家）+ …；Codex 的网络 / 工作区可写 / 缓存搜索、Claude Code 的权限策略等收进统一的「会话选项」弹层。
- 不再用原生下拉做模型 / 档位选择。
- `/model`：四家都作为本地命令打开同一个弹窗。Claude Code、Codex 现状已是本地 `/model`（`claudeCode/index.vue` 第 3521 行、`codeX/index.vue` 第 925 行）。Antigravity CLI 报告的 12 个命令（`goal`、`compact`、`schedule`、`browser`、`plan`、`grill-me`、`learn`、`agy-customizations`、`antigravity-guide`、`run-workflow`、`swarm`、`usage`；`test-results/provider-seed/acceptance-report.md`，不入库）里没有 `model`；CLI 的二进制里其实有 `/model`（1.5.31 与 1.6.1 都有，见 `test-results/agy-models/report.md`、`test-results/agy-helium/report.md`），ACP 不报告它，所以由应用新增本地 `/model` 无冲突，切换走现有的 `session/set_config_option`（`antigravity/panelProfile.mjs` 的 `getModelRuntime` / `onModelChange` 已走这条路）。WorkBuddy（CodeBuddy CLI 2.185.0）报告的 79 个命令（`test-results/phase3/wb-rec/turn-1-stream.jsonl` 启动消息里的 `slash_commands`）里有 `model`、`model:lite`、`model:reasoning`：这三个是 CLI 内置交互终端的 slash 命令，在 `codebuddy -p`（非交互）下 `model` 不会被当命令执行，而是被当普通提示词发给模型（实测请求里是 `<user_query>/model deepseek-flash</user_query>`，模型不切换；`model:lite`、`model:reasoning` 同样透传）。决定：应用拦下 `/model` 打开统一模型弹窗，不发往 CLI；`model:lite`、`model:reasoning` 从菜单隐藏或在本地提示“暂不支持”，不得透传给模型（`test-results/model-research/report.md` 第 2 节，不入库）。专用模型按钮是主入口，`/model` 是同一弹窗的别名。
- **已落地细则（2026-12-19，E.16）：** 公共 `/model` 由 `useComposerCommands` 为四家自动注入且绝不发给 CLI；`/` 按钮在输入框可用时始终渲染（未配置/账号未登录时禁用），`/` 弹窗只列命令，旧的内嵌模型组与 `#model-group` 槽已删除；插件 / 技能 / 会话指令入口收进加号菜单（`ComposerPlusMenu`，`profile.entries` 声明，Antigravity / WorkBuddy 不声明时不渲染 `+` 按钮）；`profile.sessionControls` 声明的控件在工具栏右侧的「会话选项」弹层里渲染（Claude Code 只读权限策略、Codex 网络访问/工作区可写/网页搜索、Antigravity/WorkBuddy 不声明）；思考强度与 Thinking 开关进入统一的「模型与思考强度」弹窗（`ModelPalette`，仅 `capabilities.thinking` 的 Claude Code 渲染思考行）；四家模型 pill 统一短名（`StatusBarMetrics.modelDisplay='short'`，兼容旧 `*-short` 映射）。

### M.4 逐项对称表

| 项目 | 现状 | 决定 |
| --- | --- | --- |
| 顶部目录条 | 只有 Claude Code、Codex 有独立的一行（`ClaudeToolbar.vue`、`CodexToolbar.vue`，显示路径或“点击选择工作目录”）；Antigravity / WorkBuddy 只在项目页签的标题上显示目录名（`ProjectTabs.vue`） | 统一：四家都用公共顶栏（`PanelTopBar`）——未选时“点击选择工作目录”，已选显示路径；去掉页签栏里的目录下拉。**跨 Agent 切换按钮已取消并删除**：原私有 toolbar 里的 `switch-agent` 按钮从未实际显示（`v-if="!embedded"`），按 2026-12-19 用户更正不设 `PanelTopBar` action，原 `ClaudeToolbar` / `CodexToolbar` 与 `switchToCodex` / `switchToClaude` 已删除（契约 §7 第 1 条） |
| 侧栏 | Codex 多「项目设置」（额外目录）；「会话扫描」四家都有（Codex 经 `codeX/components/HistorySidebar.vue` 转发到公共 `HistorySidebar.vue`，2026-12-19 核实；标题文案键不同） | 统一骨架：新对话、搜索、项目设置（仅声明者显示）、会话列表；会话扫描同位置同开关 |
| 未配置状态 | 只有 Antigravity / WorkBuddy 有提示行“尚未配置可用的 API Key 渠道，模型与推理强度暂不可选。”+「去配置」 | 统一公共空状态，四家都显示，点击跳到对应设置标签 |
| `/` 按钮 | Claude Code / Codex 一直显示；Antigravity / WorkBuddy 等会话报上命令才出现 | 统一：输入框可用时四家都显示；**菜单只列命令** = 公共本地命令（`/model`）+ 各家本地命令 + CLI 报告的命令；内嵌模型组收敛删除；未配置 / 账号未登录时统一禁用；插件 / 技能 / 会话指令入口进加号菜单（仅声明的家） |
| 输入框占位文案 | 两种写法：`给 Claude 发消息… (Enter 发送，Shift+Enter 换行)` / `给 Codex 发消息… (…)`（`agent.sendMsgClaude`、`agent.sendMsgCodex`），与 `发送给 Antigravity…` / `发送给 WorkBuddy…`（`agent.antigravitySendPlaceholder`、`agent.sendMsgCodebuddy`） | 统一同一个 i18n 模板（带 Enter 提示） |
| 英文文案 | Claude Code 的运行模式在中文界面显示 `Edit automatically`（`claudeCode/components/InputToolbar.vue` 第 88–90 行）；Antigravity 的档位显示 `high`（并排图 09） | 全部走 i18n；档位中文名四家共用（低 / 中 / 高 / 超高 / 最大），发给 CLI 的值仍是英文 |
| 选项区 | Claude Code 有 WebFetch 预检、自动压缩窗口；Codex 有默认文件权限、默认网络、默认搜索、上下文窗口；Antigravity / WorkBuddy 没有 | 各家专属行保留，装进同一公共容器、同一行样式；无选项的家不显示区块 |
| 环境区 | Claude Code 无路径行（已安装后有可展开可执行文件路径的按钮，是否保留见 `matrix.md` §10）；Antigravity 有安装命令提示与指南链接；WorkBuddy 有 CLI 官方名称说明（note）加路径行 | 公共环境区：**四家都显示 Node / npm / CLI 三项**（Claude Code 补 npm 检测，路径行四家都声明 `showPathRow:true`），手动 ↻ 四家都强制刷新；安装 / 更新；说明文字（note 槽：Antigravity 的安装命令提示与指南链接、WorkBuddy 的 CLI 名称说明）；安装进度与取消（仅 Antigravity 声明），位置文案统一（契约 §7 第 3 条已定） |
| 恢复本地配置（修复…配置） | 不在环境区：在 API 渠道区块标题右侧（Claude Code `claudeCode/components/APISetting.vue` 第 132–133 行“修复 ClaudeCode 配置”，Codex `codeX/components/APISetting.vue` 第 160–162 行“修复 Codex CLI 配置”）；Antigravity / WorkBuddy 没有 | **位置确认留在渠道区标题右侧 `#title-actions` 插槽，不搬环境区**（契约 §7 第 2 条）；仅 Claude Code / Codex 声明；位置与文案统一 |
| 弹窗用词 | “配置”（Claude Code：新增配置 / 编辑配置）对“供应商”（Codex、Antigravity、WorkBuddy：新增供应商 / 编辑供应商）；“删除配置”对“删除渠道” | 统一叫“渠道”：新增渠道 / 编辑渠道 / 确定删除渠道（Claude Code / Codex 在切换时改） |
| 头像首字母圈 | Codex / Antigravity / WorkBuddy 有，Claude Code 没有 | 公共对话框骨架统一带；头像字母回退统一为“名称首字母 → 地址首字母（去协议）→ profile `avatarLetter` → `?`”，**不再用列表序号数字** |
| API Key 行 | Claude Code、Codex 有「申请 API Key →」（Codex 是短文案「申请 API Key」），Antigravity / WorkBuddy 没有 | 统一提示格式（`settings.apiKeyHintUnified`）四家都带申请链接（`keyApplyUrl` 默认 `https://www.mindcraft.com.cn/#/apiKeys`）；「官网链接 / 默认语言」字段仅 Claude Code 保留为专属行 |
| 获取模型列表 / 测试连接 | 只有 Antigravity / WorkBuddy 有 | 升为公共能力，四家都加（共用各家 `PROBE_CHANNEL`；Claude 走 Anthropic `GET /v1/models`，Codex 走 `/v1/models`，Antigravity / WorkBuddy 现状）；位置统一在模型区右上 |
| 使用方式（账号登录 / API Key 渠道） | 只有 Antigravity / WorkBuddy 有 | 公共可选区块：支持的家显示两个选项（目前 Antigravity / WorkBuddy）；Claude Code / Codex 目前只有 API Key 方式；**默认使用方式由 profile 声明：Antigravity `apiKey`、WorkBuddy `account`**；无存储选择时按声明默认，只有用户显式切换才落盘（契约 §7 第 4 条） |
| 各家专属字段 | 各不相同（并排图 07） | 保留，统一顺序：弹窗头（字母头像 + 新增渠道/编辑渠道 + 关闭）→ 名称 | 备注 → API Key → 地址（+ API 格式）→ 模型区（默认模型 + 其他模型 chips + 获取/测试）→ 专属选项（Antigravity：推理强度 / 默认运行模式 / noProxy / Gemini 端点；WorkBuddy：推理强度 / 默认权限档；Codex：Reasoning Effort / auth.json / config.toml；Claude Code：官网链接 / 默认语言 / 推理强度 / 配置 JSON + 4 开关）→ 权限 → 取消/保存（保存按钮 `:disabled="saving"`） |
| 渠道行操作 | 行内图标与副文案不齐（四家都有验证图标；Claude Code / Codex 另有“从本地配置覆盖”） | 统一图标集合与顺序：使用中/启用 → 编辑 → 复制 →（Claude Code / Codex 的「从本地配置覆盖」）→ 验证 → 删除；副文案统一“地址 · 默认模型”；验证统一走公共 `api.probe`（主进程取已存 Key，不回传 Key）；删除当前渠道策略由 `listPolicy` 声明：Claude Code / Codex 激活相邻，Antigravity / WorkBuddy 不留 active 并提示 |
| Antigravity / WorkBuddy 独有的额外能力 | 获取模型列表 / 测试连接、账号登录、默认权限档、API 格式、默认运行模式、CLI 命令集 | 通用的（列表 / 测试、账号登录区块）升公共；专属语义留各家专属行；CLI 命令集直接进 `/` 菜单，不追求一致，公共只锁 `/model` |
| Claude Code / Codex 独有的额外能力 | 插件 / 技能管理器、指令开关、任务条、计划总览、额外目录、WebFetch 预检、自动压缩窗口、上下文窗口、Thinking 开关 | 不为 Antigravity / WorkBuddy 补造功能；做成公共件里“声明了才出现”的能力，位置统一。**TaskBar 结案**：`agentCommon/components/TaskBar.vue` 全仓不存在；`ClaudeTaskBar` 与 `useClaudeTaskState` 留在 `claudeCode/`，经壳 `#task-surface` 槽挂载（契约 §7 第 9 条） |

### M.5 底座原则（用户补充）与能力矩阵

- 通用能力放底座，按 profile 声明出现；不声明不渲染，也不灰显占位；同一种能力在任何一家的位置与样式相同。
- 2026-12-21 运行模式补充：共享 `runModePresentation.mjs` 统一 `auto / acceptEdits / ask / readOnly / plan` 的显示语义、locale 与排序；自动永远第一并作为默认/fallback。Provider 仅声明真实能力子集并保留自己的 native 映射，公共 UI 不显示 native id/name。
- 只有一家用的语义留在那家目录，底座只给钩子 / 挂载点，不写“如果是某一家”。例子：Claude 的分档映射、Codex 的档位版本门控与 API 格式取值（`responses` / `chat`）、WorkBuddy 的 API 格式取值（`openai-completions` / `openai-responses`）与权限档等。
- 能力矩阵：底座的每个能力 × 四家（声明 / 不声明）写进文档（下表）；新增能力必须填这一行。
- 桩 Provider 契约测试兜底：只靠声明就能跑通每个能力，证明底座不依赖具体某一家（`tests/provider-stub-contract.test.mjs`，2026-12-19 D1）。

下表是 2026-12-19 最终态（已按契约 §7 与用户决定更新：顶栏跨 Agent 切换取消、CC 路径行 / npm 声明、模型 pill 短名四家、`/` 只命令 + 加号菜单、`/model` 本地命令、WB 默认 authMode=account、TaskBar 结案；无“待拍板”项）。`tests/provider-capability-matrix.test.mjs` 的 T2b 逐行对照四家 `panelProfile.mjs` 的实际声明，并由 `provider-stub-contract.test.mjs` 验证“不声明不渲染、不灰显占位”。

| 底座能力 | Claude Code | Codex | Antigravity | WorkBuddy |
| --- | --- | --- | --- | --- |
| 输入框：附件（图片） | 声明 | 声明 | 声明 | 声明 |
| 输入框：`@` 文件引用 | 声明 | 声明 | 声明 | 声明 |
| 输入框：`/` 按钮与菜单 | 声明（常驻；加载态） | 声明（常驻；加载态） | 声明（常驻） | 声明（常驻） |
| 输入框：公共本地命令 `/model` | 声明 | 声明 | 声明 | 声明 |
| 输入框：额度浮层与公共本地命令 `/quota` | 声明 | 声明 | 声明 | 声明 |
| 输入框：模型按钮与「模型与思考强度」弹窗 | 声明（含思考开关） | 声明 | 声明 | 声明 |
| 输入框：运行模式 | 声明（4 项：自动 / 接受编辑 / 编辑前询问 / 计划） | 声明（2 项：自动 / 只读） | 声明（4 项：自动 / 接受编辑 / 编辑前询问 / 计划） | 声明（2 项：自动 / 只读） |
| 输入框：会话选项弹层 | 声明（权限策略只读） | 声明（网络访问、缓存搜索；文件访问已升入运行模式） | 不声明 | 不声明 |
| 输入框：思考强度（档位） | 声明（static：low–max） | 声明（cli-version：minimal–xhigh + max/ultra 门控） | 声明（acp-runtime） | 声明（static 六档 + API Key 渠道说明） |
| 输入框：Thinking 开关 | 声明 | 不声明 | 不声明 | 不声明 |
| 输入框：插件 / 技能 / 指令入口（加号菜单） | 声明 | 声明 | 不声明 | 不声明 |
| 输入框：会话指令开关 | 声明 | 声明 | 不声明 | 不声明 |
| 输入框：未配置状态（提示行 + 去配置） | 声明 | 声明 | 声明 | 声明 |
| 输入框：发送拦截提示（queued / notSent 气泡与提示） | 声明 | 声明 | 声明 | 声明 |
| 输入框：登录失效提示 | 不声明 | 不声明 | 声明 | 声明 |
| 顶栏：目录条（`PanelTopBar`） | 声明 | 声明 | 声明 | 声明 |
| 顶栏：跨 Agent 切换（已取消） | 已取消（不声明） | 已取消（不声明） | 已取消（不声明） | 已取消（不声明） |
| 侧栏：新对话 / 搜索 / 分组 / 折叠 | 声明 | 声明 | 声明 | 声明 |
| 侧栏：会话扫描 | 声明 | 声明 | 声明 | 声明 |
| 侧栏：项目设置（额外目录） | 不声明 | 声明 | 不声明 | 不声明 |
| 任务条（Task Surface） | 声明 | 声明 | 声明 | 声明 |
| 计划总览（planOverview） | 不声明 | 不声明（已并入置顶 Task Surface） | 不声明 | 不声明 |
| 安全模式 / 延迟历史 | 不声明 | 声明 | 不声明 | 不声明 |
| 状态栏：模型 pill 短名 | 声明（`short` 公共短名） | 声明（`short` 公共短名） | 声明（`short` 公共短名） | 声明（`short` 公共短名） |
| 状态栏：后台任务计数 | 声明 | 不声明 | 不声明 | 不声明 |
| 状态栏：手动压缩（compact） | 声明 | 不声明 | 不声明 | 不声明 |
| 状态栏：上下文环 | 声明 | 声明 | 声明 | 声明（数据缺：CLI 未带窗口大小，无数据不显示） |
| 状态栏：用时 | 声明（无数据不显示） | 声明（无数据不显示） | 声明（主进程补 durationMs） | 声明（主进程补 durationMs） |
| 设置：公共设置页骨架 | 声明 | 声明 | 声明 | 声明 |
| 设置：公共环境区 | 声明 | 声明 | 声明 | 声明 |
| 设置：环境区路径行 | 声明 | 声明 | 声明 | 声明 |
| 设置：环境区 npm 检测 | 声明 | 声明 | 声明 | 声明 |
| 设置：环境区强制刷新（手动 ↻） | 声明（`forceRefreshOnManual:true`） | 声明（`forceRefreshOnManual:true`） | 声明（`forceRefreshOnManual:true`） | 声明（`forceRefreshOnManual:true`） |
| 设置：环境区 note（说明文字：Antigravity 的含安装命令提示与指南链接，WorkBuddy 的是 CLI 名称说明） | 不声明 | 不声明 | 声明 | 声明 |
| 设置：环境区安装进度与取消 | 不声明 | 不声明 | 声明 | 不声明 |
| 设置：恢复本地配置（修复…配置，渠道区标题右侧 `#title-actions` 插槽） | 声明 | 声明 | 不声明 | 不声明 |
| 设置：选项区容器 + 本家专属行 | 声明（WebFetch 预检、自动压缩窗口） | 声明（默认文件权限、默认网络、默认搜索、上下文窗口） | 不声明 | 不声明 |
| 设置：使用方式（账号登录 / API Key 渠道） | 不声明 | 不声明 | 声明 | 声明 |
| 设置：账号登录区（登录态 / URL / 粘贴 / 错误） | 不声明 | 不声明 | 声明 | 声明 |
| 设置：默认使用方式（默认 `authMode`） | 不声明（只有 API Key） | 不声明（只有 API Key） | 声明（`apiKey`） | 声明（`account`） |
| 设置：获取模型列表 / 测试连接 | 声明 | 声明 | 声明 | 声明 |
| 设置：渠道行的「从本地配置覆盖」 | 声明 | 声明 | 不声明 | 不声明 |
| 设置：渠道行的验证 Key（统一走公共 `api.probe`，主进程取已存 Key、不回传） | 声明 | 声明 | 声明 | 声明 |
| 设置：渠道表单的 API 格式 | 不声明 | 声明（`responses` / `chat`） | 不声明 | 声明（`openai-completions` / `openai-responses`） |
| 设置：渠道表单模型区（默认模型 + 其他模型） | 声明（+ 分档映射（高级），haiku/sonnet/opus/fable） | 声明 | 声明 | 声明 |
| 设置：渠道表单推理强度 | 声明 | 声明 | 声明 | 声明（note） |
| 设置：渠道表单默认运行模式 / 默认权限档 | 不声明 | 不声明 | 声明（默认运行模式） | 声明（默认权限档） |
| 设置：渠道表单 noProxy（不走系统代理） | 不声明 | 不声明 | 声明 | 不声明 |
| 设置：渠道表单端点模型只读 | 不声明 | 不声明 | 声明 | 不声明 |
| 设置：渠道表单官网链接 / 默认语言 | 声明 | 不声明 | 不声明 | 不声明 |
| 设置：渠道表单配置文件片段（配置 JSON / auth.json + TOML） | 声明 | 声明 | 不声明 | 不声明 |
| 设置：首次使用检查（`checkFirstTimeSetup`） | 声明 | 不声明 | 不声明 | 不声明 |
| 设置：渠道删除后的 active 策略（`listPolicy.onDeleteActive`） | 声明（`activate-adjacent`） | 声明（`activate-adjacent`） | 声明（`none`） | 声明（`none`） |
| 共享：快捷键 / 系统设置 / 导入导出 / 应用更新 / 主题 / 语言 | 声明 | 声明 | 声明 | 声明 |

> 补充（契约 §7 冲突修正记录）：① 顶栏跨 Agent 切换按用户更正取消并删除（`PanelTopBar` 不设 action；原 `ClaudeToolbar` / `CodexToolbar` 与 switch 函数已删）；② 恢复本地配置留在 API 渠道区块标题右侧 `#title-actions`；③ Claude Code 环境区补 npm 检测、四家都声明路径行；④ WorkBuddy 默认 `authMode='account'`（Antigravity `'apiKey'`），无存储选择按 profile 默认、仅显式切换落盘；⑤ 模型 pill 短名四家统一；⑥ `/` 只列命令、入口进加号菜单；⑦ `/model` 四家本地命令（WorkBuddy 的 `model/model:lite/model:reasoning` 隐藏，`:lite/:reasoning` 本地提示不支持、不透传）；⑧ `fallbackModel` 不做对称；`reasoning` 槽位移除并兼容迁移为普通模型/默认模型，新增 `fable` 槽位与 `ANTHROPIC_DEFAULT_FABLE_MODEL`；⑨ `TaskBar.vue` 全仓不存在，`ClaudeTaskBar` / `useClaudeTaskState` 留 `claudeCode/` 经 `#task-surface` 挂载（结案）；⑩ 能力矩阵已随最终声明更新，原有“待拍板”项均已定稿（见 E.16 与 `test-results/ui-symmetry/contract.md` §7）。

### M.6 流程与调研结论

**顺序**：调研 3 项已完成（结论见下与 M.2、M.3）→ 文档定稿 → 公共件 → 先切 Codex → 再切 Claude Code → Antigravity / WorkBuddy 跟随。实现阶段按文件所有权多会话并行：底座公共件一个会话，各家目录各自一个会话。逐项执行清单（77 项差异、50 行能力矩阵、13 个工作块、待拍板项）在 `test-results/ui-symmetry/matrix.md`（不入库）；`matrix.md` §10 的待拍板项等用户确认后再补进本附录。

**调研结论（原待调研 3 项；来源 `test-results/model-research/report.md`，不入库）：**

1. Claude Agent SDK 的 `supportedModels()`：不联网、不要 Key，在主进程用短生命周期 `query()` 加 `pathToClaudeCodeExecutable` 指向系统 CLI 即可拿到（约 0.56 秒）；返回的是 CLI 自带的静态别名目录（`default / opus / fable / sonnet / haiku`），与官方端点还是第三方兼容端点无关，并反映 `ANTHROPIC_DEFAULT_*_MODEL` 的映射。`fable` 别名与 `ANTHROPIC_DEFAULT_FABLE_MODEL` 在第三方端点可用：别名由 CLI 本地解析成具体型号 ID 再发给端点，映射后发的是用户给的模型 ID。`reasoning` 槽位不保留（去掉，旧数据兼容迁移）。`fallbackModel` 是自动回退链，不与 Codex 手动槽位对称，不做。详见 M.2。
2. WorkBuddy 的 `/model`、`/model:lite`、`/model:reasoning` 只在 CLI 内置交互终端有效；`codebuddy -p` 下会被当普通提示词发给模型，模型不切换。决定见 M.3：`/model` 由应用拦下打开弹窗，`model:lite`、`model:reasoning` 隐藏或本地提示“暂不支持”，不得透传。
3. 真实一轮截图里 WorkBuddy 工具栏的模型控件显示“未配置”而状态栏 / 页脚是 `deepseek-flash`：不是产品 bug。阶段 3 的录制脚本直接调 `codebuddyActivateProvider` 写库，没有派发 `mindcraft-provider-activated` 事件，渲染端的 `providerDefaults` 停在首次挂载时的空快照；真实 UI 路径（设置页保存 / 激活 → `provider-activated` → `mindcraft-provider-activated`）正常，主进程发送时自己从 DB 读渠道。只记附录 B 一条测试工具跟进（录制脚本补派发事件或改走设置页），不列产品问题。

## 附录 M 补充：M.7 实施结果与契约 §7 冲突修正（2026-12-19，E.16）

四家 UI 对称统一按契约 `test-results/ui-symmetry/contract.md`（不入库）执行完毕。M.5 已按最终声明更新；此处只记与开工前附录 M / `matrix.md` §10 的冲突修正与最终决定（均已在 M.3–M.5 与 `ui-contract.md` 落地）：

1. **顶栏跨 Agent 切换取消并删除**：原 `ClaudeToolbar.vue` / `CodexToolbar.vue` 的 switch-agent 按钮带 `v-if="!embedded"`，在 codeHub 内从未显示；`PanelTopBar` 不设 action / 槽，原 toolbar 与 `switchToCodex` / `switchToClaude` 已删除（契约 §7 第 1 条）。
2. **恢复本地配置位置**：留在 API 渠道区块标题右侧 `#title-actions`，不搬环境区（契约 §7 第 2 条）。
3. **Claude Code 环境区**：补 npm 检测（主进程 `CHECK_ENVIRONMENT` 已返回 npm）；路径行四家都声明 `showPathRow:true`；预加载 `claudeCheckEnvironment` 透传 `forceRefresh`（契约 §7 第 3 条）。
4. **WorkBuddy 默认 authMode**：profile 与主进程一致默认 `account`（Antigravity `apiKey`）；无存储选择时用声明默认，只有用户显式切换才落盘（覆盖 2026-12-18“统一默认 apiKey”的旧描述；契约 §7 第 4 条）。
5. **模型 pill 短名**：四家统一 `modelDisplay:'short'`（兼容旧 `*-short` 映射）；`'claude-short'` 映射为 `'short'`（契约 §7 第 5 条）。
6. **`/` 菜单与加号菜单**：`/` 按钮输入可用时四家常驻，弹窗只列命令（删除内嵌模型组与 `#model-group` 槽）；插件 / 技能 / 会话指令入口进加号菜单（仅声明者渲染）；`/model` 四家本地命令（契约 §7 第 6 条）。
7. **`/model` WorkBuddy**：CLI 报告的 `model/model:lite/model:reasoning` 全部从菜单隐藏；`/model`（含参数）本地打开弹窗；`:lite/:reasoning` 本地提示 `agent.commandUnsupported`，绝不透传（契约 §7 第 7 条）。
8. **`fallbackModel` 与 `reasoning`→`fable`**：`fallbackModel` 不做对称；Claude 的 `reasoning` 槽位与 `ANTHROPIC_REASONING_MODEL` 移除并兼容迁移为普通模型/默认模型，新增 `fable` 槽位与 `ANTHROPIC_DEFAULT_FABLE_MODEL`（契约 §7 第 8 条）。
9. **TaskBar 结案**：`agentCommon/components/TaskBar.vue` 全仓不存在；`ClaudeTaskBar` / `useClaudeTaskState` 留 `claudeCode/`，经壳 `#task-surface` 挂载（契约 §7 第 9 条）。
10. **能力矩阵 CAP 行更新**：topBar 跨 Agent 切换改为“已取消”、CC 路径行 / npm 改为声明、模型 pill 短名四家声明、`/` 只命令 + 加号菜单、WB 默认 `account`、用时 AGY/WB 声明（主进程补 `durationMs`）、环境区 npm/强制刷新行新增；原“待拍板”项已清零（契约 §7 第 11–12 条）。
11. **任务条 / TopDock**：`TopDock.vue` 不改；CC 任务条经壳声明式挂载，其余三家无任务页签（契约 §7 第 10 条）。

### E.17 打包记录：`1.4.9-wb.8`（2026-12-20）

- 版本号提交是 `7a8fd30`（`chore(release): bump version to 1.4.9-wb.8`，三处版本一致），打包所用提交即 `7a8fd30`（基于 `ce8f7ae`）。本版是四家 UI 对称统一（附录 M / E.16）之后的首个安装包。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.8.exe`（168548074 字节，sha256 `a74b12559cfea7bbcc06659e7d91a1563d1cb4dc4fe6e5064997fa5eabb91a11`）和更新清单 `dist_electron/wb.yml`。没有上传 COS。构建脚本去掉了 `package.json` / `package-lock.json` 的末尾换行，已按原样补回；旧包 `1.4.9-wb.7` 的 exe 与 blockmap 已移入 `dist_electron/archive/`。
- 门禁（在 `7a8fd30` 上，日志在本机 `test-results/wb8/`，不入库）：
  - `npm test`：第一段 189 文件 1926 项，1925 通过 / 0 失败 / 0 cancelled / 1 跳过（本机不允许建符号链接的那条）；第二段 50 文件 529 项全部通过；两段都跑完，整体 PASS。
  - `test:contract` 199 文件 1714 / 1714。
  - `npm run build` 通过。
  - `test:e2e` 完整两遍均 36 通过 / 0 失败 / 0 跳过，退出码 0。打包时机器未锁屏（LogonUI 未运行、系统剪贴板可读），此前锁屏时被跳过的 Phase 10 剪贴板子测试这次实跑并通过。
- 构建源与产物核验（`node test-results/ui-baseline/verify-asar.cjs`）：`win-unpacked/resources/app.asar` 里 `dist/`、`electron/`、`packages/agent/` 共 699 个文件与工作区逐字节一致，没有多也没有少；asar 内 `package.json` 的版本是 `1.4.9-wb.8`。
- 打包产物截图对照（blue 主题 69 张，同一提交源码构建 vs 打包版，`test-results/wb8/compare-wb8-vs-pass8.json`）：
  - 第一轮：58 张逐字节一致，10 张像素零差异（PNG 编码差异），1 张不同——`claude-code/07-settings-configured`；结构事实 0 差异，像素差只在窗口控制区（最小化按钮悬停高亮）与聊天发送按钮（焦点环），属采集瞬时状态。
  - 补充对照：打包版自身两轮采集（claude-code 20 张）逐字节一致；源码第二轮（claude-code 20 张）对打包 18 一致 + 1 像素零差异 + 1 不同（`claude-code/17-composer-mention-popup`，弹层文字灰度/次像素抗锯齿差异，结构事实 0 差异）；源码第三轮完整采集 68 张与打包第一轮 68 / 68 逐字节一致（`claude-code/05-settings-unconfigured` 该轮采集失败 `capture-empty`，该张在第一轮为一致）。资产在本机 `test-results/wb8/`（不入库）。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测（未做）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.18 打包记录：`1.4.9-wb.9`（2026-12-20）

- 版本号提交是 `97c517f`（`chore(release): bump version to 1.4.9-wb.9`，三处版本一致），打包所用提交即 `97c517f`（基于 `361989a`）。本版包含 wb.8 之后的所有修复：Codex IPC Proxy 不可用修复、密钥显示回退、设置页 UI、会话去重、登录/权限、WB 账号模型与思考强度、模型弹层滚动与常驻思考强度、AGY 登录确认与重复提示、WB 官方积分/套餐入口、工作区 v5 三态布局（左侧全屏/分栏/右侧全屏）、无内容自动打开文档主页、Codex 启动回填恢复等。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.9.exe`（168544445 字节，sha256 `94351898f07b9de91c925f2ee4703ec200e9a028005a98c7c6ddeeb805547b92`）和更新清单 `dist_electron/wb.yml`（通道 `wb`）。没有上传 COS。构建脚本去掉了 `package.json` / `package-lock.json` 的末尾换行，已按原样补回；旧包 `1.4.9-wb.8` 的 exe 与 blockmap 已移入 `dist_electron/archive/`。`beta.yml` / `latest.yml` / `media.yml` 是其他通道的旧清单，本次未变。
- 门禁（在 `97c517f` 上，日志在本机 `test-results/wb9/`，不入库）：
  - `npm test`：**未通过**。第一段 190 文件 2015 项，2012 通过 / 2 失败 / 0 cancelled / 1 跳过（本机不允许建符号链接的那条）；第二段 50 文件 533 项全部通过；两段都跑完，整体 FAIL（第一段 exit 1）。两项失败是 `packages/agent/electron/db/db.test.js` 的 `T163 parseCcSwitchExport handles ANTHROPIC_API_KEY variant` 与 `T174 Claude SQL export omits MindCraft app language and permission policy from settings_config`：均断言 `config.model` 应为 `sonnet`，实际是档位具体型号（`claude-sonnet-cc` / `claude-sonnet-export`）；单独跑该文件同样 55/57、这两项失败。原因是 `357bffc`（恢复旧版四档模型设置并新增 fable 档）把 config.model 与 ANTHROPIC_MODEL 改为主档位的真实型号 ID，未同步更新这两条断言。按打包会话的约束未修改产品代码和测试。
  - `test:contract` 204 文件 1788 / 1788。
  - `npm run build` 通过。
  - `test:e2e` 完整两遍均 36 通过 / 0 失败 / 0 跳过，退出码 0。
- 构建源与产物核验（`node test-results/ui-baseline/verify-asar.cjs`）：`win-unpacked/resources/app.asar` 里 `dist/`、`electron/`、`packages/agent/` 共 702 个文件与工作区逐字节一致，没有多也没有少；asar 内 `package.json` 的版本是 `1.4.9-wb.9`；exe 版本资源 ProductName=MindCraft-Agent、FileVersion=1.4.9-wb.9；`wb.yml` 的 version / url / size / sha512 与安装包一致。
- 打包产物截图对照（blue 主题 69 张，同一提交源码构建 vs 打包版，`test-results/wb9/compare-wb9-vs-pass9.json`）：
  - 第一轮（源码 `pass9-blue-r2` vs 打包 `wb9-blue`）：54 张逐字节一致，10 张像素零差异（PNG 编码差异），1 张 clock-noise（`claude-code/07-settings-configured`，610 px，发送按钮焦点环），4 张不同：`claude-code/01-project-placeholder`（源码该轮出现首次使用弹框“检测到以下问题：API Key 未配置”，其它轮次没有）、`claude-code/12-composer-configured`、`13-composer-plus-menu`、`14-slash-popup`（打包该轮输入框没有焦点环，源码三轮与打包第二轮都有）。
  - 补充对照：源码 `pass9-blue`（第一轮，含 1 次 `theme-popover-close` step error）与源码第二轮有 `01-project-placeholder` 及 `shared/01-home` 不同（第一轮瞬时状态）；打包 `wb9-blue` 与打包 `wb9-blue-r2`（claude-code 20 张）有 01 弹框与 12/13/14 焦点环不同（第一轮瞬时状态）；源码 `pass9-blue-r3` 与打包 `wb9-blue-r2`（claude-code 20 张）19 张一致、仅 01（该轮打包有弹框）不同。12/13/14 在源码第三轮与打包第二轮一致，确认第一轮的焦点环差异与 01 弹框均为采集瞬时状态，未见打包产物与源码构建的系统性差异。资产在本机 `test-results/wb9/`（不入库）。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.19 打包记录：`1.4.9-wb.10`（2026-12-21）

- 版本号提交是 `05e9a91`（`chore(release): bump version to 1.4.9-wb.10`，三处版本一致），打包所用源码状态为 `a453ef5`（含 wb.9 之后全部修复：`cf0048e` Codex 激活渠道同步/每轮覆盖 config.toml 与启动自愈、`aca1c33` 四家 provider 工作状态与助手头像、`b1fede0` 模型胶囊文字裁切、`5e0f9b0` WB 全局上下文窗口、`4905b17` AGY 渠道声明模型过滤、`a5a6c64` AGY Claude 型号不可用说明、`114a105` db.test.js 断言同步、`a453ef5` 关闭 Codex 项目后启动恢复不再复活）。runbook 见 `docs/build-and-deploy.md` §2「打包 runbook」（提交 `b5c3b04`，纯文档，不影响全量证据）。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.10.exe`（168549182 字节，sha256 `50a1979decbf624f0e684a28a19d1325b00713a46a619efb137c56697376019d`）和更新清单 `dist_electron/wb.yml`（通道 `wb`）。没有上传 COS。构建脚本去掉的两处末尾换行已补回；旧包 `1.4.9-wb.9` 已归档 `dist_electron/archive/`。
- 全量门禁（在 `a453ef5` + runbook 文档提交 `b5c3b04` 上跑，日志 `test-results/wb10/`，不入库）：
  - `npm test`：第一段 190 文件 2028 项，2025 通过 / 2 失败 / 0 cancelled / 1 跳过（环境符号链接）；第二段 50 文件 535 项全部通过。两项失败是既有断言/基线冲突：`Codex：SET_PROVIDERS 不生成官方 config.toml`（`cf0048e` 引入的启动自愈生成官方 config.toml，与旧断言相反）、`T3-B 平台文件没有按 provider id 写死的分支`（`5e0f9b0` 在 ipcChannels.js / preload/index.js 新增通道字面量，基线未更新）。未修改产品代码或测试。
  - `test:contract`：1816 项，1815 通过 / 1 失败（同 T3-B 基线守卫）。
  - `npm run build` 通过。
  - `test:e2e` 36 通过 / 0 失败 / 0 跳过，退出码 0（每轮只跑一次；本次另有一遍同结果是旧流程习惯多跑的一遍，非新规要求）。
- 说明：`test-results/wb10/pre-*.log` 是暂停前旧一轮（在 `05e9a91` 上）的日志，保留作参考，不计入本次唯一全量证据。
- 产物核验：`verify-asar.cjs` 705 个文件与工作区逐字节一致（0 多 0 少）；asar 内 package.json version=1.4.9-wb.10；exe 版本资源 ProductName=MindCraft-Agent、FileVersion=1.4.9-wb.10；`wb.yml` 的 version / url / size / sha512 与安装包实算一致。
- 增量验收（按 runbook 只覆盖本轮变更）：
  - 打包版隔离冒烟（`test-results/wb10/packaged-smoke.cjs`）：win-unpacked exe 以隔离 userData/HOME 启动，主进程 readyData.appVersion 与渲染端 `getAppVersion()` 均为 `1.4.9-wb.10`，主窗口加载正常，临时目录已清理。
  - Kimi Coding Plan 激活渠道路由（`test-results/wb10/verify-routing.cjs`，真实 Codex CLI + 本地 mock 上游 + 临时 CODEX_HOME）：9/9 检查通过——旧 MindCraft provider 路由劫持 base_url、每轮直连覆盖路由到激活渠道、Kimi 激活配置同步后 model_provider=kimi-coding-plan、model=k3.1-pro 原样保留；真实 `~/.codex/config.toml` 未改动。
  - 关闭 Codex 项目后启动恢复不复活（`tests/codex-panel-state-close-restart.test.cjs` + `tests/codex-panel-state-backfill.test.cjs`，真实生产 IPC + 隔离 userData/HOME/SQLite/registry）：12/12 通过（关闭单个/全部在重复重启后保持关闭、删除聊天不复活、显式重开解除墓碑、缺文件首次迁移恢复保留）。
  - 增量截图对照（blue 主题，仅本轮 UI 变更相关 Codex / Antigravity / WorkBuddy，源码 `pass10-final` vs 打包 `wb10-final`，`test-results/wb10/compare-final.json`）：**51 张全部逐字节一致**，0 差异、0 缺失。两次采集均 0 step errors、0 stale-frame。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.20 打包记录：`1.4.9-wb.11`（2026-12-21）

- 版本号提交是 `f715030`（`chore(release): bump version to 1.4.9-wb.11`，三处版本一致），打包所用源码状态为 `1eb4abb`（含 wb.10 之后全部修复：`8ae21a0` Claude AskUserQuestion 权限卡与 SDK 响应、`49cbc49`/`44ea3a6`/`e291b5b`/`8a04848` Codex 加载性能、`1edbeef` AGY accept-edits runMode 恢复/同步、`ae9c2d3` AGY 编排 MCP + idle 超时分类、`30d85b3` 删除模型可见 orchestrate_wait、`5d93e81` WorkBuddy 编排 MCP、`9778a0c` AGY 权限超时/模式竞态/update_steps 任务卡、`1eb4abb` 测试基线同步）。流程按 `docs/codehub/packaging.md` 执行。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.11.exe`（168560532 字节，sha256 `87dc798423bcf140fb5c50d2ba6b40618842201c3776f601587931e4521c7a80`）和更新清单 `dist_electron/wb.yml`（通道 `wb`）。没有上传 COS。构建脚本去掉的两处末尾换行已补回；旧包 `1.4.9-wb.10` 已归档 `dist_electron/archive/`。
- 全量门禁（在 `f715030` 上跑一次，日志 `test-results/wb11/`，不入库）：
  - `npm test`：第一段 191 文件 2055 项，2053 通过 / 1 失败 / 0 cancelled / 1 跳过（环境符号链接）；第二段 50 文件 535 项全部通过；整体 FAIL（第一段 exit 1）。失败项是 `tests/codehub-common-ownership.test.mjs` 的「公共组件文件名清单与 agentCommon 目录一一对应」：`8ae21a0` 新增的公共件 `ToolAskQuestion.vue`（`agentCommon/components/messages/tools/`）与 `askQuestion.js`（`agentCommon/utils/`）未登记进 `PUBLIC_MANIFEST`（G.2 也需同步）。属测试/文档登记，打包会话未改测试。
  - `test:contract`：214 文件 1851 / 1851。
  - `npm run build` 通过。
  - `test:e2e` 单次 36 通过 / 0 失败 / 0 跳过，退出码 0（每轮只跑一次）。
- 产物核验：`verify-asar.cjs` 710 个文件与工作区逐字节一致（0 多 0 少）；asar 内 package.json version=1.4.9-wb.11；exe 版本资源 ProductName=MindCraft-Agent、FileVersion=1.4.9-wb.11；`wb.yml` 的 version / url / size / sha512 与安装包实算一致。
- 增量验收（按 `docs/codehub/packaging.md` 只覆盖本轮变更）：
  - 打包版隔离冒烟：win-unpacked exe 隔离 userData/HOME 启动，主进程 readyData.appVersion 与渲染端 `getAppVersion()` 均为 `1.4.9-wb.11`，主窗口加载正常，临时目录已清理。
  - Claude AskUserQuestion 卡（打包版 exe，适配 `tests/e2e/verify-claude-permission-ui.cjs`）：卡片显示题干、2 个选项、`可多选` 标记，无普通允许/拒绝按钮；点「回答」弹窗打开（题干/选项/确认按钮）；截图 `test-results/wb11/claude-permission-ui/ask-card-fixed.png`、`ask-dialog-fixed.png`。
  - 编排 MCP 与 orchestrate_wait（用打包 exe 的 `ELECTRON_RUN_AS_NODE=1` 直接加载 app.asar 内模块）：22 / 22 检查通过——工具目录无 `orchestrate_wait`（完整目录 `orchestrate_list_sessions/status/send/stop/rename_session/delete_session`；worker 目录仅 list/status）；AGY 与 WB 的 MCP 配置 server 名为 `mindcraft-orchestrator`、脚本路径重写为 `app.asar.unpacked/.../mcpStdioServer.js`、env 仅桥接四项（无模型 API Key）、`ORCH_CTX` provider / allowWrite 矩阵（normal=true、worker=false、report=true）正确。
  - AGY 权限超时/任务卡与 accept-edits runMode（聚焦测试）：`antigravity-agent` / `antigravity-renderer` / `antigravity-orchestration` / `agent-stream-composable` / `acp-client` / `acp-permission` / Claude 权限与提问相关测试 102 / 102 通过；Codex 加载与编排相关聚焦测试 226 / 226 通过。
  - Codex 加载性能（合成数据探针 `loading-performance-probe.cjs synthetic chain`）：loading 关键路径估算 617.73 ms（含历史争用）/ 547.58 ms（无争用）；`deferredCliCapabilities` 1177.36 ms 后台不阻塞；`activeProjectScanColdPostReady` 763.65 ms（ready 后后台）。探针与 asar 内容逐字节一致（verify-asar）。
  - 增量截图对照（blue 主题，源码 `pass11-blue` vs 打包 `wb11-blue`，仅本轮相关 `claude-code` / `antigravity` / `codex`，共 53 张）：**53 张全部逐字节一致**，0 差异、0 缺失；两次采集均 0 step errors、0 stale-frame。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测（未运行 `smoke-provider-live.cjs`）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.21 打包记录：`1.4.9-wb.12`（2026-12-21）

- **develop 已 fast-forward 合并**：本轮起点 HEAD `9227036`（`fix(antigravity): auto-allow built-in orchestrator MCP permissions`）经 `git push origin HEAD:develop` fast-forward 更新内部主干（`0a8aae0..9227036`），无 merge commit、未强推。版本号提交是 `b1937e8`（`chore(release): bump version to 1.4.9-wb.12`，三处版本一致），feature 与 develop 均已同步推送。打包所用源码状态为 `9227036`（含 `a580847` 公共件清单登记修复）。流程按 `docs/codehub/packaging.md` 执行。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.12.exe`（168560696 字节，sha256 `8b591c7d4fde9737daa8ed791c14f7cbb40328e5489430975b87431b3eb4b55a`）和更新清单 `dist_electron/wb.yml`（通道 `wb`）。没有上传 COS。构建脚本去掉的两处末尾换行已补回；旧包 `1.4.9-wb.11` 已归档 `dist_electron/archive/`。
- 全量门禁（在 `b1937e8` 上跑一次，日志 `test-results/wb12/`，不入库）：
  - `npm test`：第一段 191 文件 2057 项，2056 通过 / 0 失败 / 0 cancelled / 1 跳过（环境符号链接）；第二段 50 文件 535 项全部通过；整体 PASS。
  - `test:contract`：214 文件 1851 / 1851。
  - `npm run build` 通过。
  - `test:e2e` 单次 36 通过 / 0 失败 / 0 跳过，退出码 0（每轮只跑一次）。
- 产物核验：`verify-asar.cjs` 710 个文件与工作区逐字节一致（0 多 0 少）；asar 内 package.json version=1.4.9-wb.12；exe 版本资源 ProductName=MindCraft-Agent、FileVersion=1.4.9-wb.12；`wb.yml` 的 version / url / size / sha512 与安装包实算一致。
- 增量验收（按 runbook 只覆盖本轮变更）：
  - 打包版隔离冒烟：win-unpacked exe 隔离 userData/HOME 启动，主进程 readyData.appVersion 与渲染端 `getAppVersion()` 均为 `1.4.9-wb.12`，主窗口加载正常，临时目录已清理。
  - **AGY 内置编排 MCP 权限自动放行矩阵**（用打包 exe 的 `ELECTRON_RUN_AS_NODE=1` 直接加载 app.asar 内 `antigravity/orchestratorMcp.js`）：25 / 25 检查通过——只读 list/status 在普通与 worker turn 均自动放行；写工具 send/stop/rename/delete 仅在 allowWrite=true 自动放行，worker turn（allowWrite=false）不自动放行；第三方 MCP 与 run_command 仍询问；未注入内置 MCP 时不放行；`orchestrate_wait` 不在工具目录；AGY server 脚本路径重写为 `app.asar.unpacked/.../mcpStdioServer.js` 且文件存在。
  - 编排 MCP 配置复验（同 wb.11 的 `verify-orchestration-packaged.cjs`）：22 / 22 通过（AGY/WB server 名、asar.unpacked 路径、env 无模型 Key、allowWrite 矩阵、无 orchestrate_wait）。
  - 增量截图对照（blue 主题，仅本轮相关 antigravity，源码 `pass12-blue` vs 打包 `wb12-blue`）：**19 张全部逐字节一致**（antigravity 16 + shared 3），0 差异、0 缺失；两次采集均 0 step errors、0 stale-frame。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测（未运行 `smoke-provider-live.cjs`）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.22 打包记录：`1.4.9-wb.13`（2026-12-21）

- 版本号提交是 `8ba7a6d`（`chore(release): bump version to 1.4.9-wb.13`，三处版本一致），打包所用源码状态为 `296308a`（`fix(antigravity): avoid idle kills and preserve channel default model`，AGY/Codex/WorkBuddy 共享 10 分钟 idle 看门狗、AGY idle 随 ACP 活动重置且权限等待暂停、临时 ACP 探测不覆盖 API Key 渠道默认模型）。流程按 `docs/codehub/packaging.md` 执行。本轮在 `develop` 分支直接推进（ahead 1，origin/develop 起点 `296308a`）。
- 命令：`npm run electron:build-beta-win`。产物是 `dist_electron/MindCraft-Agent Setup 1.4.9-wb.13.exe`（168552879 字节，sha256 `ed82bc6d1cf1dc9c0e308cbd9b14af99d449704fa068e5f1604aedb1cb09c1af`）和更新清单 `dist_electron/wb.yml`（通道 `wb`）。没有上传 COS。构建脚本去掉的两处末尾换行已补回；旧包 `1.4.9-wb.12` 已归档 `dist_electron/archive/`。
- 全量门禁（在 `8ba7a6d` 上跑，日志 `test-results/wb13/`，不入库）：
  - `npm test`：第一段 192 文件 2062 项，2061 通过 / 0 失败 / 0 cancelled / 1 跳过（环境符号链接）；第二段 50 文件 535 项全部通过；整体 PASS。
  - `test:contract`：1852 / 1852。
  - `npm run build` 通过。
  - `test:e2e` 单次 36 通过 / 0 失败 / 0 跳过，退出码 0（每轮只跑一次）。
  - **环境行尾副作用处理**：`core.autocrlf=true` 把工作区 `tests/baseline/metrics/**`、`tests/fixtures/**` 的样本/快照检出为 CRLF，导致首轮 `npm test` 两项 TurnStore golden、`test:contract` 10 项翻译层/Home 快照/内容锁失败（actual LF vs 磁盘 CRLF）。定位为环境行尾副作用（与本轮 AGY 改动无关）后，按 fixtures-lock 期望逐文件恢复行尾（19 个快照 LF、30 个真实录制样本 CRLF），重跑 `npm test` 与 `test:contract` 全绿；`git diff`/`git diff --cached` 为空（内容与索引一致，无可提交变更）。
- 产物核验：`verify-asar.cjs` 711 个文件与工作区逐字节一致（0 多 0 少）；asar 内 package.json version=1.4.9-wb.13；exe 版本资源 ProductName=MindCraft-Agent、FileVersion=1.4.9-wb.13；`wb.yml` 的 version / url / size / sha512 与安装包实算一致。
- 增量验收（按 runbook 只覆盖本轮变更）：
  - 打包版隔离冒烟：win-unpacked exe 隔离 userData/HOME 启动，主进程 readyData.appVersion 与渲染端 `getAppVersion()` 均为 `1.4.9-wb.13`，主窗口加载正常，临时目录已清理。
  - **AGY idle 与新对话模型**（用打包 exe 的 `ELECTRON_RUN_AS_NODE=1` 直接加载 app.asar 内模块）：17 / 17 检查通过——共享 idle 默认 600000ms、`normalizeTurnIdleTimeoutMs` 归一化（0/-1/NaN/undefined→默认，5000→5000）；acpTransport 的 resetIdle 监听 sessionUpdate/permissionRequest/permissionSettled、仅 `pendingPermissionRequests.size===0` 才武装 idle、超时置 idleTimedOut 并 abort；codexAgent/codebuddyAgent 共用同一默认；panelProfile 的 applyRuntimeCapabilities 保留 API Key 渠道默认模型（非 account 模式且未显式选模型时用 `defaults.model || tab.model`）。
  - AGY idle/模型保留行为级聚焦测试（`turn-idle-timeout-policy`/`antigravity-transport`/`antigravity-agent`/`antigravity-renderer`）：70 / 70 通过。
  - 增量截图对照（blue 主题，仅本轮相关 antigravity，源码 `pass13-blue` vs 打包 `wb13-blue`）：**19 张全部逐字节一致**（antigravity 16 + shared 3），0 差异、0 缺失；两次采集均 0 step errors、0 stale-frame。
- 没有做的验收：安装后首次启动（只运行了 `win-unpacked` 里的程序）、账号登录、用户的视觉验收、真实 Key 实测（未运行 `smoke-provider-live.cjs`）。
- 和上一版相同的地方：`plugins/vendors` 不在工作区里，构建日志提示 “file source doesn't exist” 后继续。

### E.23 打包记录：`1.4.9-beta.2`（2026-12-22）

- 依据：[`docs/codehub/packaging.md`](./packaging.md)。源码基线为 `develop` 分支 `1e3e4d6f202e291a2369968642cda3554151f05c`（收口 Claude/AGY 三档权限模式与审批弹窗修复、AGY 模型思考强度档位与多段思考流累积、四家卡片标题双语本地化与统一置顶 `TaskPanel` 公共底座、编排只读/读写 MCP 独立命名引导与 AGY 会话名锁定）；版本号提交 `ae40a08`（`chore(release): bump version to 1.4.9-beta.2`，仅三处版本文件变更）。
- 同源门禁证据复用（零重测，日志位于本机 `test-results/verify-1.4.9-beta.2/`）：`npm test` 2642 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1857 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 35 pass / 0 fail / 1 skipped（`test-e2e.log`，锁屏环境下 Phase 10 剪贴板子项预期跳过）。
- 构建产物（`npm run electron:build-beta-win`，日志 `pack.log`）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.4.9-beta.2.exe`（**168,559,867 字节**，sha256 `bfc2991c8c2a8a2f79934efc415fe1f8c6ab58e926b681d9aa0e3858d65aac0e`）；`.blockmap` 176,430 字节。
  - 更新清单：`dist_electron/beta.yml`（version=`1.4.9-beta.2`，size=`168559867`，sha512 `yYfmzSpAaHHLGz0fJbAblYfgKpWq52PpmCFPbl5sYiGIrW0EejZerwKUQ4qfuTxUj67/KUzvoRGrVmYtE7zRoA==` 与实算一致，releaseDate `2026-12-21T16:33:03.937Z`）。
  - 归档：旧 `1.4.9-beta.1` 安装包、blockmap 与 `1.4.9-beta.1-beta.yml` 已归档至 `dist_electron/archive/`（早先 12-13 同名历史包已加 `-20261213` 后缀保留）。未安装、未触碰真实用户数据、未上传 COS。
- 产物核验与增量验收：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（126,665,098 字节）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **715 / 715** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` version=`1.4.9-beta.2`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.4.9-beta.2`。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `getAppVersion()` 均为 `1.4.9-beta.2`，临时目录已清理。
  - 打包内模块契约（`verify-packaged-modules.log`，`ELECTRON_RUN_AS_NODE=1`）：8 / 8 通过（Claude 三档运行模式映射、AGY 指挥 `mindcraft-orchestrator` 与只读子会话 `mindcraft-orchestrator-readonly` 物理目录隔离、`app.asar.unpacked` 下 `mcpStdioServer.js` 路径存在、内置编排 MCP 权限放行矩阵与系统提示引导）。
  - 按需增量截图（`ui-beta2-blue/`，限定 `blue` 主题 `claude-code,antigravity`）：**36 张**（shared 3 + claude-code 17 + antigravity 16），0 step errors、0 stale-frame；工具卡中文本地化标题、三档运行模式及 AGY 模型与思考强度展示正常（未跑全量 69 张）。

### E.24 打包记录：`1.4.9-beta.3`（2026-12-22）

- 依据：[`docs/codehub/packaging.md`](./packaging.md)。源码基线为 `develop` 分支 `442de830221beb1f5910bed87ba5b051b194ccc8`（回归左侧项目导航运行态动画与跨 Provider 运行数单一真源聚合、统一四家用户气泡原位代码块排版与自适应图片画廊、重构左右树形设置中心并彻底清理 6 项常驻诊断日志开销）；版本号提交 `3a7275ba`（`chore(release): bump version to 1.4.9-beta.3`，仅三处版本文件变更）。
- 同源门禁证据复用（零重测，日志位于本机 `test-results/verify-1.4.9-beta.3/`）：`npm test` 2630 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1822 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npm run electron:build-beta-win`，日志 `pack.log`）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.4.9-beta.3.exe`（**168,552,490 字节**，sha256 `10a1d20146ff4e6b9c473879a280594fefad21128863d541f0f6d2ec86f8ac6d`）；`.blockmap` 176,533 字节。
  - 更新清单：`dist_electron/beta.yml`（version=`1.4.9-beta.3`，size=`168552490`，sha512 `XXWoFaj5/CMLXB0vTEOhOgVv/xcnG/5VhhLD5RqsOenUk/ln+9ZFwwYym/VCnqrl3tVBHCntqwkANtKupIs4Mg==` 与实算一致，releaseDate `2026-12-22T02:35:11.801Z`）。
  - 归档：旧 `1.4.9-beta.2` 安装包、blockmap 与 `1.4.9-beta.2-beta.yml` 已归档至 `dist_electron/archive/`。未安装、未触碰真实用户数据、未上传 COS。
- 产物核验与增量验收：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（126,808,763 字节）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **716 / 716** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` version=`1.4.9-beta.3`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.4.9-beta.3`。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `getAppVersion()` 均为 `1.4.9-beta.3`，临时目录已清理。
  - 打包内模块核验（`verify-packaged-modules.log`，`ELECTRON_RUN_AS_NODE=1`）：10 / 10 通过（已删除的常驻诊断模块与 Claude 私有气泡/图片重复组件在 `app.asar` 中不存在，`tempCacheCleaner` 正常加载，`agentRunLifecycleLog` 默认无标志零落盘）。
  - 按需增量截图（`ui-targeted/`，仅限本次变更页面）：**7 张**帧刷新验证截图（`01` 用户气泡紧凑双图画廊与原位实心底色代码块、`02` 折叠紧凑历史侧栏、`03`–`07` 左右树形设置中心的智能体分组、通用与外观、通知与提示音、编排与工作台、关于与更新 `v1.4.9-beta.3`），7 / 7 独立帧哈希，无弹窗遮挡（未跑全量 69 张）。

### E.25 打包记录：`1.4.9-beta.4`（2026-12-22）

- 依据：[`docs/codehub/packaging.md`](./packaging.md)。源码基线为 `develop` 分支 `a1b4f52e8d3c3c30022920db9904e9ffccced997`（额度订阅查看、编排专属卡片、自绘桌面悬浮通知卡、AGY 直用 Claude 模型与 `codingplan_v1` 统一地址适配、真 Diff 修复与多会话百兆转录深度性能优化、公共底座第一档死代码清理）；版本号提交 `a36db216`（`chore(release): bump version to 1.4.9-beta.4`，仅三处版本文件变更）；交付前原位 CSS 微调提交 `2fefac39`（`fix(agent): align composer quota button pill layout and styling`，仅 `CliAgentPanelShell.vue` 中 `.cli-toolbar .quota-btn` 布局、紧凑次级胶囊态及窄容器规则）。
- 门禁证据（基线同源证据复用零全量重测 + `2fefac39` 局部改动关联补测，日志位于本机 `test-results/verify-1.4.9-beta.4/`）：
  - 基线同源证据：`npm test` 2637 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1837 pass / 0 fail（`test-contract.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
  - 局部 CSS 微调关联补测（按 `packaging.md` §1 第 4 条）：`node --test tests/channel-quota.test.mjs tests/renderer-convergence-contract.test.mjs` 21 pass / 0 fail（`targeted-quota-tests.log`），`npm run test:undef` PASS（`test-undef.log`），`npm run build` PASS（`build.log`）。
- 构建产物（`npm run electron:build-beta-win`，日志 `pack.log`，已恢复三处版本文件末尾换行）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.4.9-beta.4.exe`（**168,651,079 字节**，sha256 `30503ddbdcd4b5b61936175df70002fb283a7bbec33619c62319ed456168f509`）；`.blockmap` 176,634 字节。
  - 更新清单：`dist_electron/beta.yml`（version=`1.4.9-beta.4`，size=`168651079`，sha512 `zJAG4lboACxF7LCWg8UzY3ezqmEriLd33Mk+oSQFELq7A37T5ALAiMr/Bz6XKMig+dxb3VLSzqc2+V57xRQaWg==` 与实算一致，releaseDate `2026-12-22T11:32:35.132Z`）。
  - 归档：旧 `1.4.9-beta.3` 安装包、blockmap 与 `1.4.9-beta.3-beta.yml` 已归档至 `dist_electron/archive/`。未安装、未触碰真实用户数据、未上传 COS、未 push 远端。
- 产物核验与增量验收：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（127,216,924 字节，14,181 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **686 / 686** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` version=`1.4.9-beta.4`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.4.9-beta.4`。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `getAppVersion()` 均为 `1.4.9-beta.4`，临时目录已清理。
  - 打包内模块核验（`verify-packaged-modules.log`，`ELECTRON_RUN_AS_NODE=1`）：15 / 15 通过（自绘桌面悬浮通知窗 HTML/preload/window 模块、`channelQuota`、AGY `claudeRelayProxy` 载体路径改写、`codingplan_v1` 地址归一化、新增编排卡片与额度弹层公共件均在 `app.asar` 内且可加载，已清理的 Codex 旧转发壳与私有旧文件在 `app.asar` 中不存在）。
  - 按需增量截图（`ui-targeted/`，仅限本次增量页面）：重拍 **6 张**帧刷新验证截图（`01`/`02` 真 Diff 分栏卡片 + `ToolOrchestrator` 会话列表雷达与新建派发卡片、`03` `额度与订阅状态` 弹层、`04` 设置中心桌面右下角悬浮通知卡与预览按钮、`05` AGY `codingplan_v1` 渠道直配 `claude-sonnet-5-5-high`、`06` 关于与更新 `v1.4.9-beta.4`），6 / 6 独立帧哈希（未跑全量 69 张）。目视确认 `01`/`03` 底部 `[额度]` 紧凑次级胶囊图标与文字单行垂直居中、无折行裁切与多余原生下拉箭头，`03` 展开高亮态与弹层正常。

### E.26 打包记录：`1.5.0`（Windows 正式版，2026-12-22）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `6de46844ba23444103050eff732eab26a45bec03`（`release/release-1.5.0.md` 已落盘）；版本号与发布配置提交 `cdbf1b91`（`chore(release): bump version to 1.5.0`，仅 `package.json`、`package-lock.json`、`src/utils/config.json`、`build/builder.prod.json`、`build/builder.prod.ios.json` 五处版本与 `releaseNotesFile` 变更）。
- 同源门禁证据复用（零重测，日志位于本机 `test-results/verify-1.5.0/`）：`npm test` 2640 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1853 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npm run electron:build-prod`，配置 `build/builder.prod.json`，日志 `pack.log`，已恢复版本与构建配置文件原始格式）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.0.exe`（**169,487,103 字节**，sha256 `1908a797434abde69eba26f72b1564779da0f68a68b03fbd286d697301e78ef6`）；`.blockmap` 177,397 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.0`，size=`169487103`，sha512 `xpZPHU63e3gDGYkjZ8FqHFjdWsvtwQdM33B41CoMtfCMRSgBHh8+quf1AmA94Eq99dlZ9zJPgoWudCfhBMIXtA==` 与实算一致，已内嵌完整 `release/release-1.5.0.md` 的 `releaseNotes`，releaseDate `2026-12-22T14:39:15.581Z`）。
  - 归档：旧 `1.4.9-beta.4` 安装包、blockmap 与 `1.4.9-beta.4-beta.yml` 已归档至 `dist_electron/archive/`。未安装、未触碰真实用户数据、未上传 COS、未 push 远端。
- 产物核验与冒烟：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（130,587,843 字节，14,232 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **737 / 737** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.0"`、`mode="production"`、`platform="WIN"`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.5.0`。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `getAppVersion()` 均为 `1.5.0`（`ok=true`），临时目录已清理。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.27 打包记录：`1.5.1`（Windows 正式版，2026-12-22）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `784e9d711f61d39e383b3eabf2a66d71b601c46f`（`release/release-1.5.1.md` 已落盘）；版本号与发布配置提交 `f0b6b247`（`chore(release): bump version to 1.5.1`，仅 `package.json`、`package-lock.json`、`src/utils/config.json`、`build/builder.prod.json`、`build/builder.prod.ios.json` 五处版本与 `releaseNotesFile` 变更）。
- 同源门禁证据复用（零重测，日志位于本机 `test-results/verify-1.5.1/`）：`npm test` 2641 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1853 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 35 pass / 0 fail / 1 skipped 锁屏剪贴板（`test-e2e.log`）。
- 构建产物（`npm run electron:build-prod`，配置 `build/builder.prod.json`，日志 `pack.log`，已恢复版本与构建配置文件原始格式）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.1.exe`（**169,484,283 字节**，sha256 `743df3f795d43ee8dd5df68c8d89c11de243bfd8d408bf959217ae46a03dd99f`）；`.blockmap` 176,909 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.1`，size=`169484283`，sha512 `VdoNmu0i8bhtyt9K97mYHu6wwpDf3fwZtNp4cwh8N0WzRihCJNLLt0pwHckGdFwjxnRKBTNyVsA3ri9vQN7huQ==` 与实算一致，已内嵌完整 `release/release-1.5.1.md` 的 `releaseNotes`，releaseDate `2026-12-22T15:40:55.112Z`）。
  - 归档：旧 `1.5.0` 安装包、blockmap 与 `1.5.0-latest.yml` 已归档至 `dist_electron/archive/`。未安装、未触碰真实用户数据、未上传 COS、未 push 远端。
- 产物核验与冒烟：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（130,606,963 字节，14,233 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **738 / 738** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.1"`、`mode="production"`、`platform="WIN"`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.5.1`。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `uiVersion` 均为 `1.5.1`（`ok=true`），临时目录已清理。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.28 打包记录：`1.5.2`（Windows 正式版，2026-12-23）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `27617031db9703a4fb3efb38b763d4311f2484c6`（`release/release-1.5.2.md` 已落盘）；版本号与发布配置提交 `957eddbe`（`chore(release): bump version to 1.5.2`）；原位 UI 渲染微调提交 `6205c681`（`feat(agent): 补齐编排卡片与会话控制台模型及思考强度UI渲染`，局部关联单测 141/141、`npm run test:undef` 与前端构建 PASS）。
- 同源门禁证据复用（零全量重测，日志位于本机 `test-results/verify-1.5.2/`）：`npm test` 2646 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1855 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npm run electron:build-prod`，配置 `build/builder.prod.json`，日志 `pack.log`，已恢复版本与构建配置文件原始格式）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.2.exe`（**169,493,369 字节**，sha256 `88d3300c013d3f4d252b5a56a636ed73445521ec0623702378e90db469481f04`）；`.blockmap` 177,434 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.2`，size=`169493369`，sha512 `bk6pWDaAlNtKfQCkguqYCBXHWftICd1kMRRTHe7w+avazLxG6Kdt3M1OLb5grAx7pQ6tdgixvCWMcFzIKI2/vQ==` 与实算一致，已内嵌完整 `release/release-1.5.2.md` 的 `releaseNotes`，releaseDate `2026-12-23T04:58:12.822Z`）。
  - 归档：旧 `1.5.1` 安装包、blockmap 与 `1.5.1-latest.yml` 已归档至 `dist_electron/archive/`。未安装、未触碰真实用户数据、未上传 COS、未 push 远端。
- 产物核验与增量验收：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（130,909,688 字节，14,239 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **744 / 744** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.2"`、`mode="production"`、`platform="WIN"`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.5.2`。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `uiVersion` 均为 `1.5.2`（`ok=true`），临时目录已清理。
  - 按需增量截图（`ui-targeted/`，按需覆盖本次增量页面）：**4 张**帧刷新验证截图（`01-input-dock-three-tabs.png` 输入框顶部「对话输入 / 单独问 / 终端」三图标页签、`02-side-ask-active-composer.png` 点击「单独问」激活专属输入面板并附带上下文提示、`03-lightweight-chat-module.png` 侧栏打开轻量「对话」工作区分屏新界面、`04-channel-edit-enabled-models-star-list.png` 渠道编辑「已启用模型」有序星标列表），4 / 4 独立帧哈希已目视核验通过（未跑全量 69 张）。

### E.29 打包记录：`1.5.3`（Windows 正式版，2026-12-23）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `389bda4d6c1026184955045e8b72665a78663c8b`（`release/release-1.5.3.md` 已落盘）；版本号与发布配置提交 `83c3eba2`（`chore(release): bump version to 1.5.3`，仅 `package.json`、`package-lock.json`、`src/utils/config.json`、`build/builder.prod.json`、`build/builder.prod.ios.json` 五处版本与 `releaseNotesFile` 变更）。
- 同源门禁证据复用（零重测，日志位于本机 `test-results/verify-1.5.3/`）：`npm test` 2648 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1874 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npm run electron:build-prod`，配置 `build/builder.prod.json`，日志 `pack.log`，已恢复版本与构建配置文件原始格式）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.3.exe`（**175,427,372 字节**，sha256 `02fc0cb945e92f95407f47511d9a4f4307c2523cae5b489c4405ddb3a9563f1a`）；`.blockmap` 182,401 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.3`，size=`175427372`，sha512 `UpGl780GrjwHQcHSapPqnE1o/DlbqZZXujBXnpoKim3v7OzBqS1ywMMVdBQmqc32C/BQ3YrJeEwIxgE4YQMHhw==` 与实算一致，已内嵌完整 `release/release-1.5.3.md` 的 `releaseNotes`，releaseDate `2026-12-23T09:42:23.588Z`）。
  - 归档：旧 `1.5.2` 安装包、blockmap 与 `1.5.2-latest.yml` 已归档至 `dist_electron/archive/`。未安装、未触碰真实用户数据、未上传 COS、未 push 远端。
- 产物核验与增量验收：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（131,264,268 字节，14,279 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **758 / 758** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.3"`、`mode="production"`、`platform="WIN"`；Setup.exe 与 win-unpacked exe 的 ProductName=`MindCraft-Agent`、FileVersion=`1.5.3`。
  - 语音原生模块解包专项核验：`dist_electron/win-unpacked/resources/app.asar.unpacked/` 下 `node_modules/sherpa-onnx-node`、`node_modules/sherpa-onnx-win-x64`（含 `sherpa-onnx.node`、`sherpa-onnx-c-api.dll`、`onnxruntime.dll` 等）及 `packages/agent/electron/voice/asrWorker.js` 完整存在，且经 `ELECTRON_RUN_AS_NODE=1` 运行 `dist_electron/win-unpacked/MindCraft-Agent.exe` 动态加载 `sherpa-onnx-node` 成功（`version: 2.0.4`，零报错）。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `uiVersion` 均为 `1.5.3`（`ok=true`），临时目录已清理。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.30 打包记录：`1.5.4`（Windows 正式版，2026-12-23）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `a687bce8a3cc6434513d334cab83d6fcc61e5bed`（`release/release-1.5.4.md` 已落盘）；版本号与发布配置提交 `95d5075f`（`chore(release): bump version to 1.5.4`）；交付前增量修复提交 `83a8499d`（`fix(quota): 适配Kimi Coding Plan 5小时额度与总额度官方新规`，仅 6 个文件，关联 42/42 单测与 `npm run test:undef` 通过）。
- 同源门禁证据复用（零全量重测，日志位于本机 `test-results/verify-1.5.4/`）：`npm test` 2654 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1877 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`npm-build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npm run electron:build-prod`，配置 `build/builder.prod.json`，日志 `pack.log`，已恢复版本与构建配置文件原始格式）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.4.exe`（**175,416,684 字节**，sha256 `ca7f00b26173a188e27335544f2cac493dad04a7ea1f53c6f7d53ea3f95078b6`）；`.blockmap` 182,406 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.4`，size=`175416684`，sha512 `tnnUOHFhotm9PN/J0vIkyTPdqsKMF60KRRuUeURXb3+noIWloubwaaz9b9IOCKfL9qqo08wBIIVWfdV4vpCLSw==` 与实算一致，已内嵌完整含 Kimi 条目的 `release/release-1.5.4.md` `releaseNotes`，releaseDate `2026-12-23T12:33:11.021Z`）。
  - 归档：旧 `1.5.3` 安装包、blockmap 与 `1.5.3-latest.yml` 已归档至 `dist_electron/archive/`。
- 产物核验与冒烟：
  - `verify-asar.cjs`（`verify-asar.log`）：`app.asar`（131,359,593 字节，14,279 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **758 / 758** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.4"`、`mode="production"`、`platform="WIN"`。
  - 语音原生模块解包核验：`dist_electron/win-unpacked/resources/app.asar.unpacked/` 下 `node_modules/sherpa-onnx-node`、`node_modules/sherpa-onnx-win-x64` 及 `packages/agent/electron/voice/asrWorker.js` 完整存在，且经 `ELECTRON_RUN_AS_NODE=1` 运行 `MindCraft-Agent.exe` 动态加载 `sherpa-onnx-node` 成功（`version: 2.0.4`，零报错）。
  - 隔离冒烟（`packaged-smoke.log`）：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData`/`HOME` 启动，主进程 `readyAppVersion` 与渲染端 `uiVersion` 均为 `1.5.4`（`ok=true`），临时目录已清理。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.31 打包记录：`1.5.5`（Windows 正式版，2026-12-24）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `ec874e547dac707875aa81d9fde1eee8a5c4777e`（`release/release-1.5.5.md` 已落盘）；版本号与发布配置提交 `03008723`（`chore(release): bump version to 1.5.5`）。
- 同源门禁证据复用（零全量重测，日志位于本机 `test-results/verify-1.5.5/`）：`npm test` 2760 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1878 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npx cross-env NODE_ENV=production NODE_PLATFORM=WIN npx vite build --mode prod` + `npx electron-builder --config=./build/builder.prod.json`）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.5.exe`（**175,343,108 字节**，sha256 `7e418a8c16da2baa78d838b0b4d1c659e754bba52de21553c49c60ff29b472b3`）；`.blockmap` 182,404 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.5`，size=`175343108`，sha512 `8exMDhJihB8PG25JkTMt0vHcKPjnAhqnN7CkvARXuTunHuYAqllaGq0EcJOTBnqmELReyh+89m6j/TD4N0Qmew==` 与实算一致，已内嵌完整 `release/release-1.5.5.md` `releaseNotes`）。
  - 归档：旧 `1.5.4` 安装包、blockmap 与 `1.5.4-latest.yml` 已归档至 `dist_electron/archive/`。
- 产物核验与冒烟：
  - `verify-asar.cjs`：`app.asar`（131,792,757 字节，14,287 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **766 / 766** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.5"`。
  - 语音原生模块解包核验：`dist_electron/win-unpacked/resources/app.asar.unpacked/node_modules/sherpa-onnx-node` 完整存在且可正常加载（零报错）。
  - 隔离冒烟：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData` 启动，主进程 `readyAppVersion="1.5.5"` 与渲染端 `uiVersion="1.5.5"` 均通过（`ok=true`）。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.32 打包记录：`1.5.6`（Windows 正式版，2026-12-24）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `ce93e4907dc0f81479cf3a64a760b37eda7ecc65`（`release/release-1.5.6.md` 已落盘）；版本号与发布配置提交 `f99c01e6`（`chore(release): bump version to 1.5.6`）。
- 同源门禁证据复用（零全量重测，日志位于本机 `test-results/verify-1.5.6/`）：`npm test` 2785 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1879 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 35 pass / 0 fail / 1 skipped（`test-e2e.log`）。
- 构建产物（`npx cross-env NODE_ENV=production NODE_PLATFORM=WIN npx vite build --mode prod` + `npx electron-builder --config=./build/builder.prod.json`）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.6.exe`（**175,354,921 字节**，sha256 `385aec541f972e0e9649fdb31b19e72369fad225baa3c5dbee4f4cf282673b0d`）；`.blockmap` 182,788 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.6`，size=`175354921`，sha512 `bppR/0CbJw7Jd+2jAxsPcaoH3sXLyQlu1aVI+7xsDIyv6Gc1x+JWVhoi89AZgg5rvPp+KmWvXZNeZc27S4OwjQ==` 与实算一致，已内嵌完整 `release/release-1.5.6.md` `releaseNotes`）。
  - 归档：旧 `1.5.5` 安装包、blockmap 与 `1.5.5-latest.yml` 已归档至 `dist_electron/archive/`。
- 产物核验与冒烟：
  - `verify-asar.cjs`：`app.asar`（131,890,343 字节，14,288 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **767 / 767** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.6"`。
  - 语音原生模块解包核验：`dist_electron/win-unpacked/resources/app.asar.unpacked/node_modules/sherpa-onnx-node` 完整存在且可正常加载（`OK`）。
  - 隔离冒烟：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData` 启动，主进程 `readyAppVersion="1.5.6"` 与渲染端 `uiVersion="1.5.6"` 均通过（`ok=true`）。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.33 打包记录：`1.5.7`（Windows 正式版，2026-12-24）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `6068ed15d4507bc056141d11cf3fad06f0aa6360`（`release/release-1.5.7.md` 已落盘，版本号与 `build/builder.prod*.json` 已为 `1.5.7`）。
- 同源门禁证据复用（零全量重测，日志位于本机 `test-results/verify-1.5.7/`）：`npm test` 2797 pass / 0 fail / 1 skipped，`npm run test:contract` 1879 pass / 0 fail，`npm run build` PASS，`npm run test:e2e` 35 pass / 0 fail / 1 skipped。
- 构建产物（`npx cross-env NODE_ENV=production NODE_PLATFORM=WIN npx vite build --mode prod` + `npx electron-builder --config=./build/builder.prod.json`）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.7.exe`（**175,374,015 字节**，sha256 `a8575185ae93c268c65c33bc924c1e18a4c24937f671f045335eb505436993b8`）；`.blockmap` 182,589 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.7`，size=`175374015`，sha512 `CqPPbGJ/xQjZftD091TkhpmbTDQrTfLc0S7mVYwtv418Tq+HHP7LXK5e7BWygr+8u892mJA1UAt/APDeK6pokQ==` 与实算一致，已内嵌完整 `release/release-1.5.7.md` `releaseNotes`）。
  - 清理：本地 `dist_electron/archive/`、`dist_electron/media-legacy/`、`dist_electron/media.yml` 及旧版 `1.5.6` 安装包已清理，释放磁盘空间 **4.9 GB**（76 个文件）。
- 产物核验与冒烟：
  - `verify-asar.cjs`：`app.asar`（131,937,737 字节，14,288 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **767 / 767** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.7"`。
  - 语音原生模块解包核验：`dist_electron/win-unpacked/resources/app.asar.unpacked/node_modules/sherpa-onnx-node` 完整存在且可正常加载（`OK`）。
  - 隔离冒烟：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData` 启动，主进程 `readyAppVersion="1.5.7"` 与渲染端 `uiVersion="1.5.7"` 均通过（`ok=true`）。
  - 截图：按派发指令跳过 UI 截图脚本。

### E.34 打包记录：`1.5.8`（Windows 正式版，2026-12-25）

- 依据：[`docs/codehub/packaging.md`](./packaging.md) 与 [`docs/build-and-deploy.md`](../build-and-deploy.md) §3/§4。源码基线为 `develop` 分支 `03e972bf4e429e9299b20782719b61bc563a2cee`（`release/release-1.5.8.md` 已落盘）；版本号与发布配置提交 `6c330af2`（`chore(release): bump version to 1.5.8`，保留 `build/builder.prod.json` `MindCraft.Markdown` / `mdx` 文件关联配置）。
- 同源门禁证据复用（零全量重测，日志位于本机 `test-results/verify-1.5.8/`）：`npm test` 2921 pass / 0 fail / 1 skipped（`npm-test.log`），`npm run test:contract` 1913 pass / 0 fail（`test-contract.log`），`npm run build` PASS（`build.log`），`npm run test:e2e` 36 pass / 0 fail（`test-e2e.log`）。
- 构建产物（`npx cross-env NODE_ENV=production NODE_PLATFORM=WIN npx vite build --mode prod` + `npx electron-builder --config=./build/builder.prod.json`）：
  - 安装包：`dist_electron/MindCraft-Agent Setup 1.5.8.exe`（**175,410,813 字节**，sha256 `5b9149688eff8ceffc64d42bdfc26efd8688ea54357b42f5c5e01209bd5f4bd9`）；`.blockmap` 182,411 字节。
  - 更新清单：`dist_electron/latest.yml`（version=`1.5.8`，size=`175410813`，sha512 `8xVBaiRInAYbZ1s6JaB4gsgj9zjZE9Ij/o0+kUD3+GSyVyNZnU6KXcSxHsQJcRHvkfe7ml14amSiOP8Cxmrn1Q==` 与实算一致，已内嵌完整 `release/release-1.5.8.md` `releaseNotes`）。
  - 清理：打包前已清理 `dist_electron/` 下旧版 `1.5.7` 安装包、`.blockmap` 与 `latest.yml`。
- 产物核验与冒烟：
  - `verify-asar.cjs`：`app.asar`（132,110,204 字节，14,290 entries）与工作区 `dist/`、`electron/`、`packages/agent/` 共 **769 / 769** 个文件逐字节一致（0 多 0 少），asar 内 `package.json` `version="1.5.8"`。
  - 语音原生模块解包核验：`dist_electron/win-unpacked/resources/app.asar.unpacked/node_modules/sherpa-onnx-node` 完整存在，经 `ELECTRON_RUN_AS_NODE=1` 动态加载成功（`OK`）。
  - 隔离冒烟：`win-unpacked/MindCraft-Agent.exe` 隔离 `userData` 启动，主进程 `readyAppVersion="1.5.8"` 与渲染端 `uiVersion="1.5.8"` 均通过（`ok=true`）。
  - 截图：按派发指令跳过 UI 截图脚本。
