# Codex 原生 Subagent 与会话编排的区分及兼容性注意事项

> 状态：**已实施**（2026-11-13，纵深防御五层 + v6 存量清理 + 兜底名尾 8 位，
> 见 §7 实施记录；测试 `tests/codex-subagent-filter.test.cjs`）。
> 原诊断（2026-11-13，gt-font-factory 实测复盘）保留如下；改动集中在
> **扫描层 / SQLite 注册表 / 渲染层 / 面板状态**，不涉及 `orchestrator.js` 编排核心。
> 证据来源：`~/.codex/sessions/2026/11/13/` 与 `2026/11/10/` 的 rollout-*.jsonl 实测解析。

## 1. 现象复盘（为什么 gt-font-factory "自己跑起来了"）

时间线（本地时间 2026-11-13）：

1. 08:55 起：「矢量字库算法V3指挥」（Claude 会话）通过 **MindCraft 会话编排**
   （`orchestrate_send`）驱动 worker2 / worker3（Codex 会话，11-10 创建的
   `01a1c4df-*` 顶层线程）。这条链路按设计工作（侧栏绿点 = `session.thinking`，
   worker 文件当天从 1.4MB 增长到 32MB+）。
2. 08:59:57：worker2 内部的 Codex CLI（0.162.0）**自行调用原生 `spawn_agent`
   工具**，同秒 spawn 了 4 个 subagent 线程（nickname：Rawls / Lovelace /
   Pauli / Jason），各自落盘独立 rollout-*.jsonl（cwd 与父线程相同）。
3. MindCraft 会话扫描把全部 16 个新 jsonl 按 cwd 归入 gt-font-factory 项目，
   其中 4 个 subagent 线程以兜底名 `session 01a1d26b-xxxx` 出现在侧栏；
   父线程通过 `send_input` 向运行中的 subagent 注入纠偏指令，每次注入触发
   `turn_aborted`，transcript 里被中止的 turn 没有最终 assistant 文本，
   UI 观感即「内容中断」。

结论：**多会话确实在跑，但由两套独立机制叠加** —— 编排（MindCraft）驱动
worker，worker 又用 Codex 原生 subagent 开了 4 个子线程。侧栏乱名与内容
中断都不是编排代码的 bug，而是**扫描/UI 层对 Codex 原生 subagent 不认识**。

## 2. 官方命名与触发机制对照

| | Codex 原生 subagent | MindCraft 会话编排（Session Orchestration） |
| --- | --- | --- |
| 官方名 | subagent（agent 工具族，Codex CLI 内置，0.162.0 实测） | 会话编排，见 `docs/session-orchestration.md` |
| 触发方式 | 模型在会话内调用内置工具 `spawn_agent`（参数 `fork_context`、`items`），完全由 CLI 进程自治 | 指挥会话调用 MCP 工具 `orchestrate_send`（server：`mindcraft-orchestrator`），或人经指挥控制台面板分派 |
| 配套工具 | `wait_agent` / `send_input` / `resume_agent` / `close_agent` | `orchestrate_list_sessions` / `orchestrate_status` / `orchestrate_send` / `orchestrate_stop` |
| 进程模型 | 父 CLI 进程的子线程，同进程树内调度 | MindCraft 主进程 → `handleXxxAgentQuery` → 新 `codex exec resume` |
| MindCraft 可见性 | 仅通过扫描落盘文件事后可见；生命周期不可控、无审计 | 全链路可见：UI 流式、面板快照、`logRunLifecycleEvent` 审计 |
| 向运行中会话注入 | `send_input` 直接注入 → 触发 `turn_aborted` 后重启 turn（无互斥） | busy 互斥拒绝（`running && !resultReceived` 返回 busy 错误） |

### 2.1 数据层判别（写代码时用这个表）

读取 rollout 文件首行 `session_meta`（`extractCodexSessionSummary` 已解析该行，
加字段零成本）：

| 字段 | subagent 线程 | 顶层（用户/编排目标）会话 |
| --- | --- | --- |
| `thread_source` | `"subagent"` | `"user"` |
| `parent_thread_id` | 存在（指向父线程 UUID） | 无 |
| `agent_nickname` | 有（Rawls、Lovelace…） | 无 |
| `originator` | `codex_exec`（两者相同，**不能**用它区分） | `codex_exec` |

transcript 内容判别（次级证据）：subagent 的 head 有
`response_item/message role=developer`（任务指令）行。

## 3. 已证实的落盘行为（写过滤/展示逻辑前必读）

1. **subagent 一定落盘独立 session 文件**：与顶层会话同目录
   （`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`）、同 cwd。文件名内嵌
   线程 UUID。父线程 spawn 多少个，目录里就多多少个文件（今天一场实验
   16 个）。**数量不可预测、不可由 MindCraft 控制。**
2. **exec 模式的会话文件里没有 `event_msg` 的 `user_message` / `agent_message`
   行**（实测两个版本会话均如此）：user/assistant 内容全部以
   `response_item/message` 行落盘。因此
   `sessionTitleUtils.js#extractCodexSessionSummary` 的标题提取
   （只认 `event_msg`）**必然失败**，所有未被用户手动重命名的 exec 会话
   100% 落入兜底名 `session ${meta.id.slice(0,13)}`。
3. **兜底名前缀必然撞车**：Codex 线程 ID 是 UUIDv7 风格（时间前缀），同一
   时间窗内创建的会话前 8 位 hex 相同（实测 4 个会话都是 `01a1d26b-`）。
   截前 13 位做名字既无语义又无法区分。
4. **`send_input` 注入运行中的线程会先中止当前 turn**：transcript 模式为
   `response_item/message user` → `event_msg/turn_aborted` →
   `event_msg/task_started`。被中止的 turn 没有最终 assistant 文本，只剩
   工具调用与 token 统计。父线程密集 steering 时（实测 8 次注入、3 次
   abort），subagent 的 transcript 呈碎片状。
5. Claude 侧早有同类防御先例：`claudeAgent.js:629`「只扫描顶层 .jsonl
   （不递归，避免把 subagents 的 jsonl 当作独立对话）」。Codex 侧
   （`listCodexJsonlFiles` → `extractSessionSummary` → `listSessionsByCwd`）
   目前**无任何过滤**。

## 4. SQLite 注册表影响分析（回答「是否存在注入/修改不兼容」）

先澄清：**不存在 SQL 注入风险**（DAO 全部参数化）。真实风险是
**记录污染与生命周期冲突**，按严重度排序：

### R1（最危险）认领 + resume 与父进程并发写同一文件

`claimScannedProviderBinding`（`sessionRepository.js:745`）是 scan 记录变为
可 resume 的唯一路径。当前它不检查 `thread_source` —— 用户（或指挥会话经
`orchestrate_send`，见下 R4）可以认领一个 subagent 线程并 resume。此时：

- MindCraft 起 `codex exec resume <threadId>` 新进程；
- 父 CLI 仍在用 `send_input` 驱动同一线程；
- 两个进程各自持有分叉的历史视图，向同一 jsonl 交错写入。

后果：transcript 顺序错乱、互相触发 `turn_aborted`、token 统计与去重
混乱 —— 这是「内容中断」的最恶劣形态，且**静默发生**。

### R2 编排目标污染

`orchestrate_list_sessions` / 指挥控制台面板的数据源就是
`listProjectSessions(cwd) → listSessionsByCwd`（`codexAgent.js:3709`），
subagent 线程会以 `session 01a1d26b-xxxx` 形式出现在指挥会话的可选目标里。
指挥会话（模型）完全可能选中它们 → 触发 R1。`matchSession` 的标题中缀/
前缀匹配还会因兜底名撞前缀而多命中报错。

### R3 存量僵尸记录

`ensureFromProviderScan`（`sessionRepository.js:581`）为每个扫描到的文件
建 `codex::scan-<ts>-<rand>` 记录 + 2 条 binding（cliSessionId 键 +
filePath 键），并随文件 mtime 持续 bump `updatedAt`。今天已入库 4 条
subagent 记录。若将来只在扫描层加过滤，这些记录不会被自动清除
（`findByProviderScan` 按 providerKey 仍可命中），任何未来按 registry
列会话的功能都会让它们复活。

### R4 无限累积

父会话每次 spawn 都产生新文件 → 新记录。长期跑实验的目录，SQLite 与
侧栏会被 subagent 线程淹没（今天 6 分钟 16 个）。

### 建议处理（纵深防御，改动面小）

1. **过滤主点**：`extractCodexSessionSummary` 解析出 meta 后，若
   `thread_source === 'subagent'`（或存在 `parent_thread_id`）直接返回
   `null`（成本最低，扫描/入库/侧栏/编排列表一处全拦）。
2. **入库防御**：`ensureFromProviderScan` 对 subagent 拒绝建 record
   （防未来其他扫描路径绕过）。
3. **claim 防御**：`claimScannedProviderBinding` 校验文件 meta
   `thread_source`，subagent 拒绝认领并返回明确错误文案。
4. **存量清理**：一次性迁移 —— 扫 SQLite 中 `agent='codex'` 且
   `source='scan'` 的 binding，读文件首行 meta，subagent 的删 record
   + bindings（幂等，可重跑）。
5. 不需要动 `orchestrator.js`（数据源干净后编排自然干净）。

## 5. UI 显示注意事项（渲染层交接重点）

### 5.1 侧栏 / 会话列表

- **必须过滤 subagent**（§4 R2/R4）；若产品上想展示，只能作为父会话的
  折叠子项，且明确标注「Codex subagent」，绝不可与顶层会话平级混排。
- **running 状态只能信 runtime 态**（`session.thinking` /
  `getRuntimeState`），**禁止用文件 mtime 新鲜度推断「运行中」**：父进程
  steering 会让 subagent 文件持续变化，mtime 永远「新鲜」。
- 兜底名若保留，改用 **chatKey/线程 ID 尾 8 位**（编排工具入参本来就认
  尾号）或 `agent_nickname`（Rawls 等本身可读）；前 13 位前缀必撞
  （UUIDv7 时间前缀，§3.3）。
- fileSize 展示注意：subagent 文件分钟级涨到 MB 级，刷新频率与格式化
  （KB/MB）需复核。

### 5.2 消息视图

- **`turn_aborted` 必须有显式终态标记**（「本轮已中止」badge，与
  completed / failed 三态区分）。当前 `codexUiEventMapper.mjs:127` 把
  aborted 当终止事件处理但无视觉标记，用户看到的是「空回复 + token
  脚注」，即本次「内容中断」观感的直接来源。
- **中止轮的 token 脚注错位**：`attachTurnTokensToLastAssistantMessage`
  （`codexAgent.js:1684`）会把中止轮的统计挂到**上一条** assistant 消息
  上（回溯找最近 assistant）。中止轮无 assistant 文本时，脚注视觉位置与
  实际归属不符，需在渲染或归档时修正（例如挂到「中止」占位条目上）。
- subagent 线程若开放查看（折叠子项方案），其 head 的
  `response_item/message role=developer` 行应按系统消息过滤，不作为
  用户消息渲染。
- `send_input` 注入的消息与编排注入的消息在 transcript 里同为
  `response_item/message role=user`，渲染层无法区分来源 —— 如需区分，
  只能靠所属会话是否 subagent（§2.1 判别），不要试图从消息行本身猜。

### 5.3 编排面板 / 编排工具

- 面板快照与 `orchestrate_list_sessions` 同源，扫描过滤后自然干净；
  但「跳转」目标若已被过滤（subagent），需兜底提示而不是静默无动作。
- 契约测试（`tests/orchestrator.panel.test.js` 快照行字段白名单）不需要
  为 subagent 加字段 —— 过滤是数据源行为，不是面板 schema 变化。

### 5.4 历史加载

- 现有 `MAX_MESSAGES=60` + 尾读分页（`readSessionFileRange`）对大文件
  的策略可沿用；安全模式 `_historyLoadDeferred` 默认关闭，不是本次
  中断观感的原因，无需改动。

## 6. 建议验收测试点

1. 构造含 `thread_source:"subagent"` 的 rollout 文件 →
   `listSessionsByCwd` 不返回；`ensureFromProviderScan` 不建 record；
   侧栏/面板/`orchestrate_list_sessions` 均不可见。
2. 存量清理迁移：预置 2 条 subagent scan 记录 → 迁移后消失，用户自建
   会话记录不受影响；迁移幂等（重跑无变化）。
3. `claimScannedProviderBinding` 对 subagent 文件返回明确错误。
4. `turn_aborted` 后的 transcript 恢复：UI 出现「本轮已中止」标记，
   token 脚注不错位。
5. 回归：正常顶层会话（`thread_source:"user"`）扫描/认领/resume/编排
   全链路行为与过滤前一致。

## 7. 实施记录（2026-11-13，已落地）

按 §4 建议的纵深防御实施，另加两层（面板状态剪枝、兜底名尾号），全部有测试：

| 层 | 位置 | 行为 |
| --- | --- | --- |
| 1. 扫描主过滤 | `sessionTitleUtils.js` `extractCodexSessionSummary` | meta 命中 `isCodexSubagentThreadMeta`（`thread_source==='subagent'` 或 `parent_thread_id` 存在）→ 返回 null；上游 `listSessionsByCwd` skip → 扫描/入库/侧栏/编排列表一处全拦 |
| 2. 入库防御 | `sessionRepository.js` `ensureFromProviderScan` | codex + subagent filePath → 拒绝建 record（拦缓存回放等绕过扫描层的路径） |
| 3. claim 防御（R1） | `sessionRepository.js` `claimScannedProviderBinding` | subagent 文件 → `{ok:false}`，错误文案明确"由父会话管理，不可认领/恢复" |
| 4. 存量清理（R3） | `sessionRepository.js` `purgeCodexSubagentSessionRecords` + `db/migrations/v1_initial.js` `migrateV6` | 一次性幂等迁移：codex 记录的 binding filePath 判别为 subagent → 删注册表行（级联 bindings/runtime；官方 jsonl 不动）；文件缺失不删（无证据不删）；PRAGMA user_version=6 守卫 |
| 5. 面板状态剪枝 | `codexAgent.js` `readPanelState` → `pruneCodexSubagentPanelChats` | 启动加载面板状态时剔除 subagent 聊天条目（渲染层 `isRestoredNonResumable` 保留分支会让僵尸条目长期滞留侧栏；渲染层无 fs，判别只能在主进程） |
| 6. 兜底名尾 8 位 | `sessionTitleUtils.js` + `codeX/index.vue`×3 | `slice(0,13)` → `slice(-8)`，消除 UUIDv7 时间前缀撞车，与编排工具 chatKey 尾号语义对齐 |
| 7. exec 模式语义标题（§3.2 根治） | `sessionTitleUtils.js` `extractCodexHeadCandidate` | 新增 `response_item/message` 提取：exec 模式不落 `event_msg user_message` 行，此前标题必然失败全落兜底名 → 编排/侧栏只剩无语义 `session 尾8位`，模型无法按用户口中的会话名匹配目标。现取首条真实用户消息（剥 MindCraft 指令 + 滤 CLI 注入：`# AGENTS.md instructions for` / `<skills_instructions>` / `<environment_context>` 等），实测 worker 会话标题变为「Worker4：P0-B 容量账本」等可匹配名称 |
| 8. MindCraft 会话名标签（标题最优先层） | `sessionTitleUtils.js` + 双 agent query 入口 + 双视图 payload + 双历史读回 | `<mindcraft_session_name>UI 显示名</mindcraft_session_name>` 随用户消息落盘官方 transcript（消息内容的一部分，不写官方目录外文件）：标题提取最优先读它（取最新出现，head+tail 双扫），改名下一轮即生效、registry 重建不丢；编排/程序化路径不拼装（指挥消息不冒充 worker 名）；历史读回在主进程剥标签（展示层无感） |
| 9. 首行超长读取修复 | `sessionTitleUtils.js` `readFirstJsonLine` | session_meta 首行内嵌 instructions 等大字段（实测 ~22.8KB；本地 154 个 rollout 首行全部 >8KB、104 个 >16KB），原 `readCodexSessionMetaFromFile` 固定 16KB 缓冲截断 → JSON.parse 失败 → 层 2/3/4/5 对真实数据静默失效（fixture 首行短暴露不了；2026-11-13 磁盘审计发现）。改为逐块读到换行（StringDecoder 处理跨块多字节字符，1MB 上限）。测试组 8 + 真实文件 5/5 验证 |

新增导出：`isCodexSubagentThreadMeta` / `readCodexSessionMetaFromFile` /
`isCodexSubagentThreadFile`（`sessionTitleUtils.js`）。
测试：`tests/codex-subagent-filter.test.cjs`（7 组：过滤/判别/入库/claim/
清理幂等/迁移/面板剪枝接线）+ `tests/session-title-utils.test.cjs`
（兜底名尾 8 位可区分同毫秒 UUIDv7）。`orchestrator.js` 未改一行——
数据源干净后编排自然干净。
