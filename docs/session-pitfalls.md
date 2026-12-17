# 会话管理陷阱全景图

> 日期：2026-06-11
> 范围：ClaudeCode + Codex 会话管理（`packages/agent/`）
> 用途：**任何会话相关 bug 排查的第一入口。先看本文，再走专题文档。**

---

## 0. 为什么需要这份文档

Claude 和 Codex 的会话 bug 排查历史上是各自独立的——两篇专题文档互不引用，修复策略各自演进。但实际上它们共享同一套架构，同样的陷阱在两边以不同形态反复出现。

本文提炼**跨 Agent 共通的陷阱 pattern**，让你在排查新 bug 时先识别属于哪个 pattern，再走对应专题文档。

---

## 1. 核心架构速览

### 1.1 双身份模型（Claude / Codex 通用）

每个会话有两层身份：

| 层 | Claude | Codex | 所在 |
|----|--------|-------|------|
| UI 本地 | `chat.sessionId` (`session-chat-N-ts`) | 同 | 渲染进程内存 + `*-panel-state.json` |
| 磁盘持久 | `cliSessionId` (UUID) → `.jsonl` 文件 | 同 | `~/.claude/projects/<cwd-hash>/` 或 Codex equivalents |

这两层身份**不是事务性绑定**的——绑定发生在多个异步事件中（`onAgentDone`、扫描领养、Provider 切换等），这就构成了所有陷阱的基础。

### 1.2 主进程全局 Map（所有窗口共享）

```
claudeAgent.js               codexAgent.js
─────────────────            ─────────────────
agentSessions (Map)          codexSessions (Map)    ← 活跃查询
cliSessionIds (Map)          cliSessionIds (Map)    ← resume 映射
sessionModels (Map)          —                       ← 上次使用的模型
metricsPollers (Map)         metricsPollers (Map)    ← 轮询器
compactSummaries (Map)       —                       ← 压缩上下文
```

**关键事实**：独立窗口和 codeHub 嵌入面板共享同一个主进程 → 共享这些 Map → `resetAgentRuntime()` 清空全局状态时影响所有窗口。

### 1.3 消息的双重来源

每条 chat 的 `messages` 数组有两个可能的来源：

| 来源 | 何时 | 可靠性 |
|------|------|--------|
| 内存 | `sendMessage()` → 流式 IPC 事件追加 | 运行时实时，但中断会丢失 |
| 磁盘 | `ensureChatMessagesLoaded()` → 读 JSONL | 持久化，但可能滞后 |

同步策略：有 `filePath` 时**优先信任磁盘**，无 `filePath` 时**保留内存**。

**这就是陷阱的基础——当"优先信任磁盘"和"保留内存"发生冲突时，bug 就产生了。**

### 1.4 会话生命周期状态机

```
                    ┌──────────┐
         createChat │ PENDING  │ _pendingSessionBinding=true
                    │          │ cliSessionId=null, filePath=''
                    └────┬─────┘
                         │ sendMessage()
                         ▼
                    ┌──────────┐
                    │ RUNNING  │ thinking=true
                    │          │ (messages 流式追加)
                    └────┬─────┘
                         │ 正常完成 / 错误 / 中断
                         ▼
                    ┌──────────┐
                    │  BOUND   │ cliSessionId 已设置
                    │          │ filePath 已设置
                    └──────────┘

    崩溃重启后：thinking 总是 false（不保存）
              _messagesLoaded 总是 undefined（不保存）
              消息可能来自内存（filePath=''）或为空（filePath 已设置）
```

---

## 2. 五大陷阱 Pattern

### Trap 1：主进程全局状态无窗口隔离

**症状**：Provider 切换后所有对话断连；一个窗口的操作影响另一个窗口。

**根源**：`resetAgentRuntime()` 清空全局 Map → 渲染侧只恢复当前活跃 tab。

**影响**：
- Claude：根因 B（`cliSessionIds.clear()` → 无法 resume → 重复 JSONL）
- Codex：未直接对应，但 `codexSessions` 同样全局共享

**涉及文件**：
- 主进程：`claudeAgent.js:1809-1821`, `codexAgent.js` 对应位置
- 渲染：`index.vue:2258-2266` (handleProviderActivated)

**排查入口**：检查 `resetAgentRuntime` 的所有调用点 → 检查每次调用后哪些 Map 被清空 → 检查渲染侧恢复逻辑的覆盖范围。

➡️ 按本节的 runtime reset 检查入口排查。

---

### Trap 2：异步绑定无匹配依据

**症状**：多个新对话同时创建后，会话内容互串。

**根源**：`findPendingClaudeSessionForAdoption` 用"最近创建的 pending chat"做启发式匹配——没有文件级匹配依据。当 pending chat 的创建顺序与 JSONL 文件的更新顺序不一致时，领养到错误的 chat。

**为什么难修**：渲染进程在 `onAgentDone` 之前不知道 `cliSessionId`。主进程在流式首条消息就拿到了，但从不主动推送。

**影响**：
- Claude：根因 A（多 pending 盲匹配）
- Codex：同一 `sessionId` 多 run 竞态（第二轮根因）——不同形态但同一本质：多个执行上下文竞争同一个身份

**涉及文件**：
- Claude：`pendingSessionBinding.mjs:24-36`, `index.vue:1597-1619`
- Codex：`codexAgent.js` 的 `canStartCodexSessionRun` / `runId` 机制

**排查入口**：检查 `findPendingClaudeSessionForAdoption` 的调用上下文 → 检查 "领养" 和 "onAgentDone" 之间的时序。

➡️ 检查 pending adoption、provider identity map 与 transcript binding。

---

### Trap 3：运行时保护机制阻止崩溃恢复

**症状**：应用崩溃/关闭后重启，会话无法渲染，甚至整个进程卡死。

**根源**：五个正确的设计组合成死锁：

```
shouldReloadClaudeChatFromDisk  → 保护 pending 工具不被覆盖（运行正常 ✓）
                                → 阻止崩溃恢复后的消息清理（崩溃后 ✗）

adoptScannedClaudeSession       → 领养 pending chat（运行正常 ✓）
    + continue                  → 跳过消息清理（崩溃后 ✗）

switchChat                      → 仅 messages.length===0 时从磁盘加载（运行正常 ✓）
                                → 阻止崩溃后替换部分消息（崩溃后 ✗）

扫描 else 分支（fileSize 未变）  → 无消息清理（崩溃后 ✗）
```

**本质**：这是一类 **"正确于正常，致命于崩溃"** 的 pattern。每个机制单独看都是正确的优化/保护——但组合在一起，崩溃后形成了无法逃脱的 trap。

**Codex 中的同类问题**：`doneSent` 早于二进制真正退出（`codex-conversation-interruption.md` R1 路径 A）。`doneSent=true` 允许新 run 启动，但旧 run 的 catch 块（无 run ownership 守卫）仍能发 abort 消息杀死新 run 的 UI 状态。

**排查入口**：
1. 确认崩溃前的 chat 状态（pending? bound? 有 pending 工具?）
2. 追踪崩溃后的完整恢复路径：`loadHistory` → 扫描领养 → `switchChat`
3. 检查 `_messagesLoaded` 和 `messages.length` 在每一步的值

➡️ 检查 provider map 的清理与恢复顺序。

---

### Trap 4：磁盘 JSONL 与内存消息的同步缺口

**症状**：切换到历史对话后看到旧内容；新消息不显示；消息丢失。

**根源**：消息的"权威来源"在 `filePath` 有无之间切换——有 `filePath` 时信任磁盘，无 `filePath` 时信任内存。但这个切换不是原子的。

**当前共享规则**：运行中 chat（Claude `thinking=true`；Codex `thinking=true` 或 `_awaitingDone=true`）如果已经有可渲染的内存消息，则**以内存为准**，禁止 refresh / switch / hydrate 用磁盘整段覆盖；只有会话回到稳定态后，才重新允许磁盘成为权威来源。统一实现在 `packages/agent/src/components/agentCommon/utils/historyHydrationAuthority.mjs`。

**Claude 表现**：
- 已修复：`shouldReloadClaudeChatFromDisk` 保护 pending 工具不被磁盘覆盖（正常运行时）
- 仍存在：中断恢复后，`_messagesLoaded` 未重置 + `messages.length > 0` → 跳过磁盘加载（根因 E）
- 仍存在：`hasPendingNewChat` 预计算过时 → 未匹配 JSONL 被延迟发现（根因 D）

**Codex 表现**：
- 已修复：`isCodexTurnLocked` / `shouldHydrateHistoryFromDisk` 保护运行中会话不被磁盘覆盖
- 仍存在：`doneSent` 早于二进制退出 → 新 run 启动时旧 run 仍在写 JSONL → 文件争抢

**排查入口**：
1. 检查 `filePath` 何时被设置、何时被清空
2. 检查 `_messagesLoaded` 标记的生命周期
3. 对比"内存中的消息"和"磁盘 JSONL 中的消息"是否一致

➡️ 检查 run ownership、done 边界和 provider identity map。

---

### Trap 5：done 信号与实际终止之间的时间窗口

The stable CodeX contract and the external CLI migration plan now live in
`docs/codex-runtime-lifecycle.md`. Treat a logical terminal event, transport
closure, transcript reconciliation, and `agent_done` as separate milestones.

**症状**：收尾阶段（token_count、rollout 写入）与下一轮启动重叠，导致状态污染。

**根源**：`doneSent` 在结果到达时立即发送 → 渲染进程立刻可以发下一轮 → 但主进程的旧流仍在收尾（可能持续几百毫秒到数秒）。

**影响**：
- Codex：catch 块无 run ownership 守卫（`codex-conversation-interruption.md` R1 路径 A）
- Codex：rollout 文件可能被两个二进制争抢（R1 路径 B）
- Claude：暂无直接对应（Claude SDK 的 query.close() 可能不同），但 `onAgentDone` 覆盖逻辑有类似的时序问题

**排查入口**：
1. 检查 `doneSent` 和 `resultReceived` 的设置时机 vs 流的真正退出时机
2. 检查 done 后是否有 `_queuedInput` flush
3. 检查旧 run 的 catch/finally 是否有 run ownership 守卫
4. 若答案已完成但随后十分钟超时，检查外部 CLI 的 stdout/子进程树是否在
   `terminal_seen` 后仍未关闭；此时只能在短 grace 后关闭该 run 的 owned tree
5. renderer 收到 error 或 `session_close_timeout` 时只能停止可见 thinking，必须保持
   `_awaitingDone`，禁止定时重试；排队消息等待匹配的 `agent_done`

➡️ 检查 thread/run ownership 与流关闭边界。

---

### Trap 6：UI 标记在项目重建时丢失

**症状**：关闭项目 Tab 再重新打开后，自定义会话命名全部消失；反复修复无效。

**根源**：项目 Tab 关闭时，`deleteProject` 将项目从 `panel-state.json` 中移除。重新打开时，`selectDir` 从 JSONL 扫描重建全部 chat 对象——这是**完全的重新构建**，不是增量更新。如果构建时遗漏了某个 UI 标记字段（如 `_userRenamed`），该标记就永久丢失。

**机制详解**：

```
关闭 Tab:
  deleteProject → 项目从 projects[] 移除 → saveHistory()
  → panel-state.json 中不再有这个项目

重新打开:
  onAgentSelected → createProject → newProject (空项目，chats=[])
  → 用户选目录 → selectDir(dir)
  → loadProjectSessions(dir) 扫描 JSONL ✅
      → 返回 sessions 含 _userRenamed: Boolean(s.isCustomTitle) ✅
  → 构建 chat 对象 → ❌ 漏传 _userRenamed
  → saveHistory() → panel-state.json 写入 _userRenamed=false
  → 后台扫描 → !cached._userRenamed → true → 覆盖自定义名
```

**为什么以前修了七八次都没成功**：之前的修复全在"扫描防覆盖"上——每次在 `refreshProjectSessionsInBackground` 的各个分支里加 `if (!cached._userRenamed)` 检查。但这些检查依赖 `_userRenamed` 标记本身存在于 chat 对象上。而 `selectDir` 重建 chat 时从未设置这个标记——chat 对象从一开始就丢失了它，所有下游保护自然失效。

**本质**：这是一类 **"上游丢失，下游白补"** 的 pattern。当数据流中有重新构建步骤（不仅是增量更新），必须确保构建产物包含所有必要的 UI 状态字段。

**修复**：在 `selectDir` 的 chat 对象构建中加上 `_userRenamed: Boolean(s._userRenamed)`（一行改动）。

**排查入口**：
1. 追踪项目 Tab 的完整生命周期：关闭 → 删除 → 重建 → selectDir
2. 比对 "扫描返回的数据结构" 和 "chat 对象构建出的数据结构"
3. 找到缺失的字段 → 补上

➡️ 检查 session registry 的单一写入 owner。

---

### Trap 7：系统标签剥离白名单不同步

**症状**：用户 bubble 显示 SDK 注入的系统上下文（完整 AGENTS.md 内容、环境变量、`<INSTRUCTIONS>` 块等），而非仅显示用户实际输入。

**根源**：Claude 和 Codex 各有独立的 `stripSystemContextTags` / `stripCodexSystemContextTags`，使用**硬编码标签白名单**。SDK 新增标签类型（如 `<INSTRUCTIONS>`, `<task-notification>`）时，两边需要手动同步。`useClaudeHistory.js` 和 `useCodexHistory.js` 里还有额外 4 处硬编码标签检查——总共 6 处各自维护标签列表，必然遗漏。

**为什么会复现**：这不是新引入的 bug，而是结构性的维护缺陷。之前会话绑定有 bug（T046），历史加载经常失败，消息走的是本地内存（不含 SDK 注入内容），把 UI 问题"遮住"了。T046 修好后，`ensureChatMessagesLoaded()` 更可靠地加载历史，暴露了白名单不完整的问题。

**白名单漂移案例**：

| 标签 | Claude | Codex | useClaudeHistory | useCodexHistory |
|------|--------|-------|-----------------|-----------------|
| `<system-reminder>` | ✅ | ✅ | ✅ startsWith | ❌ |
| `<environment_context>` | ✅ | ✅ | ✅ startsWith | ✅ includes |
| `<ide_*>` | ✅ | ✅ | ✅ startsWith | ❌ |
| `<task-notification>` | ✅ 临时补 | ❌ | ❌ includes | ❌ |
| `<INSTRUCTIONS>` | ❌ | ❌ | ❌ | ❌ |

**修复**：将 6 处硬编码标签检查统一替换为共享的 `stripSystemContextTags()`（`helpers.js`），用标签**命名模式匹配**替代白名单：
- Pass 1：含 `_` 或 `-` 的标签名（snake_case / kebab-case）
- Pass 2：≥5 字符全大写标签名（ALLCAPS）

两份 regex，互补覆盖所有已知和未来的 SDK 系统标签，同时排除标准 HTML 标签（`div`, `span`, `code` 等不含分隔符的短单词）。

**陷阱变体：调用语义不一致**（T053）

即使剥离函数本身正确（helpers.js 模式匹配可处理所有已知标签），CodeX 的 `filterCodexSystemMessages` 存在一个更隐蔽的问题：

- `stripCodexSystemContextTags` 被调用**仅用于 `hasRealText` 过滤判断**（决定是否丢弃整条消息）
- **从不修改消息的 `m.text` / `m.content`**——系统标签原封不动保留
- 消息通过过滤后直接展示，含全部系统上下文 ❌

对比 ClaudeCode 的 normalize 函数，它们在构建输出消息时使用剥离后的文本（`out.push({text: cleaned, ...})`）✅。

**教训**：统一剥离函数只是第一步。需要审查每个调用点**如何使用**剥离结果——是仅用于判断，还是实际用于修改消息内容。

**陷阱变体：内部 meta prompt 被误当成用户消息**（T148）

即使系统标签剥离本身是对的，Claude transcript 仍可能把 skill 展开的内部提示写成：

- `type: 'user'`
- `message.role: 'user'`
- `isMeta: true`

典型内容包括 `Review target: --effort high`、`## Phase 0 — Gather the diff`、`/simplify → 4 cleanup agents...`。这类记录不是用户真实输入，但如果历史归一化只按 `role==='user'` 恢复、不检查 `isMeta`，就会直接进入用户 bubble。

这和 `<INSTRUCTIONS>` / `AGENTS.md` 标签泄漏不是同一个根因：前者是**系统标签剥离缺口**，后者是**消息语义分类缺口**。

**修复**：在 Claude 历史归一化和 panel-state restore 层统一过滤 `isMeta:true` 的内部 user prompt；不要在主进程 transcript 读取层直接粗暴删除，避免影响标题扫描和诊断。

**排查入口**：
1. 到 transcript 搜 `isMeta":true`、`Review target:`、`Phase 0 — Gather the diff`
2. 确认该条记录是否同时满足 `type:'user'` / `message.role:'user'`
3. 检查历史恢复函数是否只按 role 恢复，而没有额外的 meta 过滤

**排查入口**：
1. 打开任意旧 Codex/Claude 会话 → 观察用户 bubble 是否含 `<INSTRUCTIONS>` 或 AGENTS.md 内容
2. grep `stripSystemContextTags` / `stripCodexSystemContextTags` → 检查标签列表是否与 helpers.js 同步
3. 如果 SDK 新增了不符合 snake_case/kebab-case/ALLCAPS 规则的标签 → 更新 helpers.js 的模式

➡️ 如需保留本机排查记录，请放入忽略的 `docs/local/` 或 `docs/tmp/`，不要在公开文档中引用个人路径。

---

### Trap 8：Session Registry ownership 中间态

**症状**：同一 provider transcript 对应多个 MindCraft session record；侧栏重复出现同一会话；修复合并后旧 record 文件仍残留；重启或重新扫描后重复会话又出现。

**根源**：T201 之前，provider scan、done、panel sync、restore 和 repair 都可能写 JSON registry，形成多个 provider binding owner。T201 初次收口又遗漏了 title 与 binding 的同事务写入，以及 sql.js 退出落盘，导致重启后仍可能失去身份关联。

**为什么是重构后更容易暴露**：

重构把 `chatKey / cliSessionId / filePath` 的语义拆清楚了，也把 registry 作为 MindCraft 自有数据的落点建立起来了。但 Phase 2 的早期策略曾明确“panel state 仍是 UI 恢复来源，registry 旁路同步，不改变恢复主路径”。这在迁移期是低风险做法，后续如果不继续收口，就会留下多个事实来源。

当前身份与 runtime 写入已经收口到 SQLite DAO/repository：`sessions`、`session_bindings`、`session_runtime` 是权威；title 与 provider binding 同事务写入；同一 provider key 不允许属于两个 `chatKey`；正常退出统一持久化 sql.js。旧 JSON registry 不再执行 panel sync 或启动 repair，仅保留 draft/instruction 以及兼容窗口内的读取/删除 fallback。

**排查入口**：

1. 对同一个 `agent + cliSessionId/filePath`，检查 SQLite `session_bindings` 是否只指向一个 `chat_key`。
2. 检查 `sessions.title_source` 是否为 `user`，以及 title 写入时是否同时存在两种 provider key。
3. 旧 `session-registry/sessions/*.json` 只能用于兼容读取，不能反向覆盖 SQLite 或 panel state。
4. 如果发现同一函数第三次补丁仍在修重复会话，停止点状修复，重画 repository/DAO 边界并补契约测试。

➡️ 身份边界和恢复规则以本文及 `docs/agent-architecture.md` 为准。

---

### Trap 9：本地会话时间被旧 provider summary 回滚

**症状**：发送消息或 agent 完成后，侧栏时间会更新；但切换项目 / session tab 再回来，部分会话时间又回到旧值。不是所有 session 都复现，通常集中在已经绑定 `cliSessionId/filePath`、会被官方 transcript scan summary 匹配上的会话。

**根源**：MindCraft 本地 `panel-state.json` 已经在发送 / done 边界写入新的 `updatedAt`，但后续 `loadProjectChatsFromCodexSessions()` 或 `refreshProjectSessionsInBackground()` 合并扫描结果时，如果直接执行 `cached.updatedAt = summary.updatedAt`，就可能用旧 scan cache / 旧 JSONL mtime summary 覆盖本地新时间。

这类问题不能用“每次切 tab 重新扫描官方 transcript”修正。正确主链路是：

- 发送消息时更新内存 `updatedAt`，并强制写 MindCraft 本地 panel state。
- done 后只补写最终 `fileSize/mtime` 等终态元数据。
- provider summary 合并到已有 chat 时，只允许更晚的 provider `updatedAt` 覆盖本地值，禁止时间回退。
- 官方 JSONL scan 只能作为显式刷新 / 冷启动 / 历史修复兜底，不应成为 tab activation 热路径的正确性依赖。

**已知修复点（2026-07-06）**：

- `useAgentHistory.saveHistory({ force: true })`：允许发送 / done 这类事实边界绕过 500ms cooldown。
- CodeX 发送路径使用 `saveHistory({ immediate: true, force: true })`，保证本地 panel state 立即落盘。
- CodeX `onAgentDone` 获取 `codexGetFileStat(filePath)` 后强制保存 `fileSize` 和更新的 `mtime`。
- `mergeCodexUpdatedAt(local, provider)` 统一约束：provider 时间只有更新时才能覆盖本地时间。

**排查入口**：

1. 对比内存 chat、`codex-panel-state.json`、session-registry、官方 JSONL summary 的 `updatedAt/fileSize`。
2. 如果发送后 UI 变新、切 tab 后变旧，优先查合并路径是否把 `cached.updatedAt` 直接赋成 `summary.updatedAt`。
3. 如果只有部分 session 复现，检查它们是否已有 `filePath/cliSessionId`，从而会进入 provider summary merge。
4. 不要把 full scan 放回 tab activation 同步段；先确认本地 save 是否被 cooldown 跳过，以及 scan merge 是否允许时间回退。

---

## 3. 排查决策树

遇到会话相关 bug 时，按以下顺序排查：

```
1. 是 Claude 还是 Codex？
   ├─ Claude → 检查 pending adoption、provider map 和 transcript binding
   └─ Codex  → 检查 thread/run ownership、done 边界和 transcript binding

2. 症状分类：
   ├─ 侧栏出现重复/分支的对话
   │   → Trap 2 (异步绑定无匹配) + Trap 8 (registry ownership 中间态)
   │   → 检查 pending chat 数量、扫描时序、provider index 与 sessions/*.json 是否一致
   │
   ├─ 对话内容互串/发到错误的对话
   │   → Trap 2 (多 pending 盲匹配)
   │   → 检查 findPendingClaudeSessionForAdoption 返回值
   │
   ├─ 崩溃/关闭后重启，会话无法渲染或进程卡死
   │   → Trap 3 (运行时保护阻止恢复)
   │   → 检查 _messagesLoaded、messages.length、pending 工具状态
   │
   ├─ 切换 Provider 后对话无法继续
   │   → Trap 1 (全局状态无隔离)
   │   → 检查 cliSessionIds Map 是否被清空
   │
   ├─ 回答中途被"已中断"覆盖
   │   → Trap 5 (done 与终止之间的窗口) + Codex R1 路径 A
   │   → 检查 runId ownership、catch 块守卫
   │
   ├─ 对话无声停止（无错误提示但停了）
   │   → Trap 5 (done 与终止之间的窗口) + Codex R1 路径 B
   │   → 检查 cleanup 日志的 resultReceived/doneSent 状态
   │
   ├─ 关闭 Tab 重开后自定义命名/设置丢失
       │   → Trap 6 (UI 标记在项目重建时丢失)
       │   → 检查 selectDir / loadProjectChats 的 chat 构建是否完整
       │
       ├─ 发送后侧栏时间变新，切 tab 后又回到旧时间
       │   → Trap 9 (本地会话时间被旧 provider summary 回滚)
       │   → 检查 saveHistory cooldown、panel-state 是否落盘、scan merge 是否允许 updatedAt 回退
       │
       ├─ 发送消息后无响应（不是网络问题）
       │   → Trap 4 (磁盘/内存同步) 或 Trap 5
       │   → 检查 agentSessions/codexSessions 中的 session 状态
       │
       └─ 用户消息气泡包含系统指令/项目文档/环境变量
           → Trap 7 (系统标签剥离白名单不同步)
           → 检查 helpers.js 的 stripSystemContextTags 模式是否覆盖当前 SDK 标签

3. 确认后：对照对应 Trap 的"排查入口"做细致验证 → 写针对性测试 → 修复
```

---

## 4. 跨 Agent 共用的修复原则

这些原则是从 Claude 和 Codex 的修复历史中提炼的，适用于两个 Agent 的会话管理：

1. **主进程全局状态操作前，必须先确认影响范围。** 如果操作会影响所有窗口，必须在所有窗口中恢复，不能只恢复当前窗口。

2. **异步绑定时必须有确定性的匹配依据。** 不能靠"最近创建"、"最新更新"等启发式排序。

3. **"运行时保护"和"崩溃恢复"是两种不同的场景。** 一个机制不能同时服务两者而不引入矛盾。

4. **磁盘是权威来源，但加载时机必须精确。** `_messagesLoaded` 标记比 `messages.length` 更可靠。

5. **done 信号不应该在流真正终止前发出。** 如果做不到，必须在 done 之后到流终止之前的窗口内做好隔离。

6. **任何跨窗口共享的状态变更，必须有对应的恢复路径。** 不能假设"只有当前窗口需要这个状态"。

7. **Claude 和 Codex 之间的共享逻辑必须物理上只有一份代码。** 分布式白名单（同一逻辑在多个文件各自维护标签列表）必然漂移。一旦发现两边有重复的函数体，立即提取到 helpers.js 等共享模块。

---

## 5. 文档索引

| 文档 | 覆盖 |
|------|------|
| `docs/session-pitfalls.md`（本文） | **跨 Agent 陷阱全景，排查第一入口** |
| `docs/agent-architecture.md` | 目录边界、IPC 接线、状态持久化（含会话管理章节） |

---

## 6. 未覆盖的已知风险

以下已识别但尚未在专题文档中充分展开：

1. **多窗口同时扫描同一目录** → 两个窗口各自扫描 `~/.claude/projects/<hash>/`，可能同时创建/修改 chat 条目。当前无跨窗口协调。
2. **/clear 旧结论已废弃** -> MindCraft 不提供 /clear；CLI clear 语义由新建会话/删除会话承接。禁止为 /clear 清空 messages、重置 cliSessionId/filePath、隐藏官方 JSONL 或写 registry tombstone。
3. **Codex slash 命令对活跃会话的干扰** -> `codex-list-slash-commands` 可能对活跃会话 `resumeThread`，触发竞态。
4. **排队消息 flush 覆盖用户草稿** → flush `_queuedInput` 时借道 `inputText.value` 和全局 active 状态切换，可能与用户并发操作冲突。
5. **Session Registry ownership 未完全收口** → 已登记 T165；不要再把重复 session 只当作 orphan cleanup 或 panel state 小补丁处理。

---
## 7. 补丁叠加的回归风险（开发实践警告）

> ⚠️ 本节不是关于代码本身的 bug，而是关于**开发过程中反复打补丁引入新 bug 的模式**。

### 7.1 为什么补丁容易引入回归

T046 的修复历史暴露了一个危险模式：

```
原始代码（一行 set）
    ↓
补丁 1：展开为多行 block + 新增 safeSend 调用
    ↓
    忘了把被引用变量的声明一起提上来 → TDZ 回归
```

这不是孤例。以下 pattern 在大型补丁中反复出现：

| Pattern | 案例 | 后果 |
|---------|------|------|
| 展开单行为 block，新增变量引用 | T046 P0-A → TDZ 回归 | 首次对话崩溃 |
| 添加 `continue` / `return` 但不检查后续代码 | T046 根因 E：adopt + continue 跳过清理 | 崩溃恢复死锁 |
| 全局状态操作不检查影响范围 | T046 根因 B：`resetAgentRuntime` 清空全局 Map | Provider 切换丢失 resume |
| 异步通知添加了新 IPC 通道但不检查接收端 | 暂未出现 | 潜在风险 |
| 对象重建时遗漏字段，只在下游加防护 | T049 `selectDir` 漏传 `_userRenamed`，7+ 轮修复全补在扫描侧 | 关闭 Tab 后自定义名丢失 |

### 7.2 补丁前自检清单

在已有复杂函数中打补丁时，执行以下检查：

1. **变量声明扫描**：新增的任何变量引用，确认其在**当前作用域内的声明位置**在引用之前（`const`/`let` TDZ 检查）
2. **控制流中断检查**：新增的 `continue` / `break` / `return` / `throw`，确认它跳过的代码中**没有本次补丁依赖的逻辑**（如消息清理、状态重置）
3. **全局状态影响分析**：对全局 Map / Set 的写操作，确认**所有窗口/所有 tab** 的恢复路径
4. **异步通知闭环**：新增的 IPC `safeSend`，确认渲染侧有对应的**监听和错误处理**
5. **分支覆盖测试**：补丁涉及的每个 `if` 分支是否都有机会在开发环境被触发（此处 TDZ 仅首次消息触发，常规测试可能漏掉）

### 7.3 已知的补丁回归记录

| 日期 | 原补丁 | 回归类型 | 症状 | 修复 |
|------|--------|---------|------|------|
| 2026-06-11 | T046 P0-A `claude-agent-early-cli-session` | TDZ：`sender` before init | 首次对话 ReferenceError | `const sender` 声明前移 1 行 |
| 2026-06-11 | T049 `_userRenamed` 反复修复 | 上游遗漏：`selectDir` 漏传字段，下游白补 | 关闭 Tab 后自定义名持续丢失（7+ 轮修复无效） | `selectDir` 加 1 行 `_userRenamed: Boolean(s._userRenamed)` |
| 2026-06-11 | T046 会话绑定修复后暴露白名单漂移 | Trap 7：Codex/Claude 6 处标签剥离各自维护，SDK 新增 `<INSTRUCTIONS>`/`<task-notification>` 遗漏 | 用户 bubble 显示完整 AGENTS.md + 环境上下文 | 统一为 helpers.js 的模式匹配（snake_case/kebab-case/ALLCAPS） |
| 2026-06-11 | T051 统一剥离函数后 CodeX 仍泄漏（T053） | Trap 7 变体：`filterCodexSystemMessages` 调用剥离函数仅做 `hasRealText` 判断，未修改消息 `m.text`/`m.content` | 统一后 ClaudeCode 正常、CodeX 仍显示完整系统上下文 | `filterCodexSystemMessages` 在 hasRealText 通过后显式剥离 `m.text` 和 `m.content` 各文本块 |
| 2026-07-17 | T201 SQLite title path | 重命名只保存标题，未同时保存 provider binding | 重启扫描无法关联原 thread，用户标题被扫描标题替换 | 将 title 与 `chatKey -> cliSessionId/filePath` binding 放入同一事务；启动时仅回填历史面板中显式用户重命名 |
| 2026-07-18 | Codex external CLI image resume | `exec --image <FILE>...` 是可变参数，但 transport 把 `resume <thread-id>` 放在图片参数之后 | CLI 将 `resume` 和 UUID 当成图片路径，已有会话带图发送时静默新建 thread；扫描再将新 transcript 识别为 external session，阻塞式确认框进一步干扰输入 | `resume <thread-id>` 必须排在所有 `--image` 之前；resume 返回不同 thread id 时失败并保留原绑定；发送即显式 claim，禁止在 composer 热路径使用 `window.confirm`；覆盖带图 resume、claim 失败保留草稿和 thread ownership 回归测试 |
| 2026-07-19 | Codex ownership guard + SQLite binding source | `9fbebf3` 将 scan chat 限制为仅 `source=user` 可注册，但运行时新建 thread 写成 `source=runtime`；同时 restore/rename/scan 对 `resumeAllowed` 与 ownership 的解释不一致 | 首次映射丢失后走 `startThread`；新 thread 完成后注册又被删除，后续每轮都创建无上下文 transcript，生产列表重复、dev 显示碎片 | 单 chat 单 thread；`scan` 只读、`user/runtime` owned；重命名保留 binding source；主进程发送前从 SQLite 恢复 owned binding；不同 `thread.started` 视为 resume 失败；repository 拒绝第二个 distinct owned thread；禁止聚合 transcript |
| 2026-07-19 | Codex ownership guard blocked historically corrupted chats | 单 thread guard 能阻止新污染，但旧 chat 已经含有一个 canonical binding 和多个历史 `runtime` fragment binding | 原会话内容仍完整，但发送前 claim 被 `different provider thread` 拒绝，用户无法继续旧会话 | 仅当目标就是确定的 canonical owned thread 时，事务内移除冲突的历史 `runtime` bindings；`user` 冲突继续 fail closed；不删除 provider transcript；claim 成功立即持久化 SQLite |
| 2026-07-19 | Claude SDK `0.2.141` -> `0.3.214` lifecycle gap | 新版会持久化后台任务；旧 Query 在 `TaskOutput` 等待中被 provider reset/崩溃关闭后，普通 resume 可能选回旧工具分支，产生 synthetic `No response requested.`，随后真实用户消息写入 transcript 但不进入模型 | 消息 `0.0s` 结束；首次 checkpoint 恢复成功后，下一轮普通 resume 仍可能重新选错旧分支 | 保持同一 `cliSessionId`；沿 transcript 当前尾部的 `parentUuid` 主链回溯，以最近完整 assistant 文本作为 `resumeSessionAt`；文件顺序不能代替分支顺序；禁止 fork/合并/写修复行；`background_tasks_changed` 驱动当前会话后台任务指示，旧版 edge 事件兜底 |
| 2026-07-20 | Claude stable `chatKey` accumulated multiple transcript heads | Claude runtime writes did not validate thread ownership; send trusted the in-memory UUID map; `msg.uuid` (message UUID) and a newest-file fallback could be mistaken for provider session identity; `No conversation found` retried without resume. A compact summary then made the contextless branch look superficially continuous. Dev/profile crossing could also leave the real transcript owned only by an ephemeral `claude::scan-*` row. | One logical chat appeared several times with independent JSONL files; restarting or rescanning changed which branch was registered; later branches began with the app-carried compact summary; replies could finish and then show `Provider key already belongs to claude::scan-*`. | Resolve the active Claude head from SQLite before send; accept only SDK `session_id`; reject resume rollover and `No conversation found` without creating a branch; remove newest-file adoption; keep superseded JSONL untouched but detach their bindings; scan and panel state dedupe by stable `chatKey`; atomically transfer only unrenamed scan-placeholder ownership to the stable chat. Codex ownership rules remain unchanged. |
| 2026-07-20 | Codex logical completion left external CLI transport open | `turn.completed` finished rendering, but the CLI adapter still waited for stdout EOF and child exit. Descendants spawned by commands such as Electron E2E could inherit handles; the ten-minute idle watchdog then misreported a completed turn as timeout. Renderer error handling separately cleared the lock and retried `session_close_timeout` every 1.2 seconds, resetting the footer timer. | A completed answer later showed timeout; subsequent sends collided with the still-owned run; the footer repeatedly returned to `运行中 0s` until restart. | Keep logical terminal and transport closure separate; replace the idle timeout with a five-second post-terminal grace; then terminate only that run's owned process tree and preserve completed/failed reason. Renderer terminal errors keep `_awaitingDone`; rejected input queues without polling and flushes only on matching `agent_done`. |
| 2026-07-21 | Claude manual abort resumed into an empty turn or invalid checkpoint | Resume recovery treated thinking-only and `text + stop_reason: tool_use` rows as safe, then used the latest JSONL row rather than the active parent chain; a completed assistant row after async Agent launch was also unsafe because SDK first replayed stopped-task notifications and consumed the human input. Abort simultaneously deleted the `chatKey` entry before the old Query finalizer exited. | `0.1s` empty assistant shell, transcript continued while APP stopped rendering, `No message found with message.uuid` for a UUID visibly present in an abandoned branch, or synthetic/stopped-task notifications appeared without a real answer. | Walk the latest graph head's `parentUuid` chain; track async launch IDs and task-notification completion, and roll back before the earliest unfinished launch. Each Query owns a `runId`; abort retains ownership and renderer lock until the owned finalizer releases it. A real SDK `forkSession` smoke test against the affected transcript returned `RECOVERY_OK/success` from the selected pre-launch checkpoint without modifying the original session. |
| 2026-07-22 | Claude interactive requests were renderer-completed before SDK acknowledgement | `AskUserQuestion`, permission, and plan resolvers lived in an unowned global map. The renderer hid prompts on deactivation, fabricated first-option answers on close/timeout, and marked cards done before the response IPC proved that the SDK permission stream was still open. | A question stopped being prominent after a tab switch; selecting an answer made the card look complete while Claude never continued. The transcript recorded `Tool permission stream closed before response received`. | Interactive requests are owned by `chatKey + runId + requestId + sender`; run abort/replacement/finalization cancels only its requests. Response IPC returns `{ ok }`, and Ask cards complete only after `{ ok: true }`. Closing only minimizes, active live prompts restore on activation, and timeout never fabricates an answer. |
| 2026-07-22 | Claude next input collided with post-result background cleanup | A Query remained alive after its main `result` while Claude Code reconciled a background Bash task. The app sent the next message through `streamInput()` because the Query still existed. On resume, Claude Code 2.1.214 first emitted `origin.kind=task-notification, num_turns=0, result=''`, then processed the real user turn; the app treated that cleanup result as terminal and released the Query before the real answer. | The human message was persisted in the same transcript but had no assistant child; the APP showed a `0.1s` empty turn and unlocked. A temporary-config A/B against the affected transcript reproduced the cleanup result followed by a normal one-turn answer. | Store `resultReceived` on the owned run and allow `streamInput()` only before the main result. Replace a trailing Query for the next input, keep the same provider session, preserve the latest completed answer after a background command, and ignore only the strict zero-turn task-notification cleanup result. Async Agent recovery remains conservative. No transcript fork or merge is introduced. |
| 2026-07-23 | Claude recovery overrode a normally completed SDK leaf | Recovery treated any historically unresolved async Agent as active and pinned every fresh resume, even after the SDK wrote a later completed answer and `last-prompt.leafUuid`. | A short follow-up such as "fix it" resumed from an older answer, lost the immediately preceding review, and showed a sharp cache drop. | Treat a trailing valid completed leaf marker as authoritative and leave normal resume unpinned; ignore stale markers followed by newer UUID-bearing entries and expand tail reads when the marked leaf is not loaded. |
| 2026-07-23 | Claude SDK `0.2.141` -> `0.3.214` exposed an incomplete Plan integration | The pre-upgrade prompt-driven Plan flow had worked in practice despite using `permissionMode: default` and an old bisect-disabled `PlanReviewDialog`. The 2026-07-18 SDK upgrade was not accompanied by Plan adaptation; Claude Code 2.1.214 can emit `ExitPlanMode.input = {}` instead of the older `{ plan, planFilePath }`, while runtime mode switching still changed only an app string. | A previously usable Plan workflow became unreliable: Claude could enter Plan mode, print a plan, then finish without a usable approval flow; when ExitPlanMode arrived, only a pending tool card could remain. | Map app run mode to native SDK `permissionMode: plan`, call `Query.setPermissionMode()` for a live turn, and own PlanReview by `chatKey + runId + requestId`. Reuse the streamed ExitPlanMode card, preview the preceding assistant plan for new CLI rows, wait for response IPC acknowledgement, and restore live review state after tab activation. |
| 2026-07-23 | Claude `AskUserQuestion` IPC raced its streamed tool row | When the ordinary assistant stream arrived first, it created a `running` card without `requestId`. The interactive IPC then built the request-owned `pending` card, but generic adjacent-message dedup discarded it as the same tool/text; deferred `nextTick()` lookup still found the non-interactive card. | The inline card showed `等待回答中` and `运行中` but had no answer button or dialog. About 55 seconds later Claude Code closed the unanswered permission stream; the transcript recorded `Tool permission stream closed before response received`, and subsequent `ExitPlanMode` attempts failed with `Stream closed`. | Carry SDK `toolUseID` on the interactive IPC, merge both arrival orders into one card by `toolUseId`, and pass that exact request-owned message directly to the dialog instead of re-querying the message tail. |
| 2026-07-27 | Claude abort left an interactive control stream permanently closed | A manual abort while `AskUserQuestion` was waiting closed the SDK permission stream. The app retained the same live Query and sent later input through `streamInput()`, but every later `AskUserQuestion`, permission prompt, and `ExitPlanMode` then failed immediately with `AbortError: Stream closed`. The Ask dialog also offered no explicit non-answer path, making abort the only way to leave an unwanted question. | A question card became `错误` while still saying `等待回答中`; later interactive tools failed in milliseconds, although ordinary read-only tools and text output could continue. | Ask dialogs provide `暂不回答`, acknowledged by the main process as a normal deny result rather than a fabricated answer. A `Tool permission request failed ... stream closed` tool result marks the owned Query's control stream broken, cancels its live requests, and forces the next input to create a fresh Query while resuming the same `cliSessionId`. |
| 2026-07-23 | Model-entered native Plan mode was not reflected in app state | A turn could start in SDK `default` mode and then call `EnterPlanMode`; the SDK switched modes internally, but the app selector retained its previous `runMode`. | The transcript was read-only and could ask planning questions while the toolbar still showed Edit automatically, making later input and final approval behavior ambiguous. | Consume the SDK-authoritative `system/init` and `system/status` `permissionMode: plan` fields and persist `tab.runMode = plan_mode`. Do not reverse-map `default`, because SDK `default` represents both app Ask-before-edits and Edit-automatically modes. |
| 2026-10-12 | Codex CLI 0.144.5 → 0.162.0 startup warnings as pre-turn error items | 0.162 每次 `exec` 进程启动都在 `turn.started` 之前发出 3 条 `item.completed` `type=error` 的配置/模型告警（id 固定 `item_0/1/2`）；应用每轮新开进程 + renderer 按裸 `toolUseId` upsert，id 跨轮复用同一张卡。非代理直连 provider 下真实工具项的 `item_N` id 也有同样碰撞。另外确认 0.162 rollout 的 `event_msg/item_completed` 镜像层变为 PascalCase（`AgentMessage` 等），但历史恢复依赖的 `response_item/*` 层仍是 snake_case，解析器无需改动。 | 红色 Error 卡钉死在对话顶部附近（"渲染到上面去"），之后每轮静默更新旧卡（"报错一次就不会报了"）；告警原文为用户 config.toml 的废弃 `api_format` 与未知模型 metadata。 | 主进程用 `turnStartedSeen` 识别 pre-turn error item，拦截后只记主进程日志（按会话/文本去重），不下发渲染——最初曾降级为 `system/startup_warning` 对话内 ⚠️ 提示，因每个新会话重复出现构成干扰（beta.1 用户反馈），beta.2 起完全抑制，renderer 收到该 subtype 亦一律忽略；item 事件转发附带 `_runId`，renderer upsert 键加 runId 前缀（代理链路全局唯一 id 行为不变）。回归测试 `tests/codex-startup-warning-runid.test.mjs`。 |
| 2026-10-14 | Claude 2026-07-22 后台清理 result 过滤补丁（`isClaudeBackgroundCleanupResult` 跳过不下发） | 状态分叉：app 侧 `resultReceived=false`（清理 result 被过滤），SDK 侧 `firstResultReceived=true`（任意 result 都计数）。下一条消息经 `canStreamInputToClaudeRun` 判定通过走 `streamInput()`，但 SDK 的 `streamInput` 在 `waitForFirstResult()` 立即满足后**无条件 `transport.endInput()`** 关闭 stdin；而权限问答走 `--permission-prompt-tool stdio`（CLI→stdout 请求、宿主→stdin 应答），stdin EOF 后 CLI 将所有 pending 权限请求立即 reject（`inputClosed` + `Tool permission stream closed`）。 | 概率性：弹窗从未出现（请求死在 CLI 内部，到不了 canUseTool/UI），工具秒报 `Tool permission request failed: AbortError: Stream closed`；只读命令正常（CLI 侧自动放行，无问答往返）；用户再发一条消息即恢复（既有 controlStreamBroken 检测触发重建查询）——与"用户守着窗口也没用"的观察一致。 | 路由决策提取为纯函数 `resolveClaudeRunRouting`（runOwnership.js）：sessionRun 新增 `sawAnySdkResult`，在**两个** result 落点置真（被过滤的零轮清理 result 分支 + 正常 result 分支，与 SDK `firstResultReceived` 语义对齐）；`sawAnySdkResult=true` 强制走 replace（新建查询 resume 同一 cliSessionId，新进程=新 stdin），消息不丢弃。回归测试 `tests/claude-session-run-ownership.test.cjs`（含"sawAnySdkResult 单独触发 replace"核心用例）。 |
| 2026-10-14 | 聊天内本地路径点击直达：`/docs/…` 根相对路径与文件夹候选解析落空（documentLocator） | ① Windows 上 `path.resolve(workspaceRoot, '/docs/…')` 把以 `/` 开头的 Unix 风格路径当盘符根相对，**丢弃 base**，workspace/cwd 相对拼接永远落空，绝对路径探测（`\<盘>:\docs\…`）也不存在 → not-found；② rg 后备 `--files` 只列**文件**，`pickFallbackMatches` 只做等于/后缀匹配，文件夹候选（无扩展名、只作为父路径出现）永远 0 命中 → 文件夹打不开；③ `inferOpenMode` 只看扩展名，带扩展名的目录（`changelog.md/`）会被误路由进 mdViewer。 | 聊天里的 `/docs/hmi-engine/widgets-basic` 这类路径已渲染为链接（`data-path-candidate`），点击只弹"未找到对应文件"或无反应；`docs/xxx` 无前缀斜杠且恰好在 workspace 根下时正常——表现"时灵时不灵"。 | `resolveCandidatePath`：`stripRootRelativeVariants` 为 `/` 开头候选追加去斜杠变体参与 workspace/cwd 拼接与后备匹配；新增 `pickDirectoryFallbackMatches` 按"文件位于候选目录之下"（路径段包含，保留完整前缀）推导目录，唯一命中 → `rg-directory-fallback`，多个 → multiple-matches（文件级精确匹配优先）。`openDocumentCandidate`：新增 `statPath` 注入，`statIsDirectoryAtPath` 判定目录一律走 system-default（`shell.openPath` 资源管理器打开）。提示文案改"文件或文件夹"。回归测试 `tests/document-locator.test.cjs`（17→27 用例）。 |

| 2026-10-14 | 路径点击 beta.5"实测仍失败"——非代码缺陷，交付验证缺失链路 | 用户点的 `/docs/hmi-engine/widgets-basic` 是交付消息里的**示例路径**，工作区（mindcraft-agent 仓库）下并无该目录（全盘核查 GT-HMI-Engine / gaotongfont-web 等工程也无——原始消息里它是文档站路由不是磁盘目录），not-found toast 是正确行为但**没说在哪找过**，用户无法区分"功能坏"和"路径不存在"。同期发现两个 e2e 基建 bug：① e2e-driver 坐标点击发的是 CDP 命名 `mousePressed/mouseReleased`，Electron `sendInputEvent` 只认 `mouseDown/mouseUp`（此前只对假 webContents 单测过，真机直接 "Invalid event object"）；② 想在页面里包装 `window.electronAPI.xxx` 记录 IPC 调用——contextBridge 暴露的对象属性**不可覆写**（赋值静默失败），探针失明但真实调用照常执行，误判为"点击没触发 IPC"。 | 点击文件夹链接弹"未找到对应文件或文件夹"，用户以为功能仍坏（"你不做e2e验证的吗"）；e2e 驱动的坐标点击从未在真 Electron 上成功过。 | ① 验证方法论：新增一次性 e2e 脚本 `tests/e2e/repro-path-folder-open.cjs`（复用 e2eSmokeHook 驱动端口，`--bin=` 可直跑打包 exe），真实鼠标点击 + OS 级观测（PowerShell 枚举 Explorer 窗口 LocationURL 证明文件夹真被打开），对 beta.5 打包产物 6/6 复现"功能正常、示例路径确实不存在"；② 修复 e2e-driver 事件名（mouseDown/mouseUp）+ 单测同步；③ not-found 结果带 `searchBase`，toast 显示"（已在 <工作区> 下查找）/（当前会话未关联工作区目录）"，把误会消灭在提示里；④ `collectFallbackMatches` 两段式：首轮 rg 尊重 ignore，落空后 `--no-ignore` 再兜一次（生成物目录常被 .gitignore 挡住），首轮命中不重试（防 node_modules 稀释 5000 条枚举上限）。回归测试 document-locator 27→30 用例。 |

| 2026-10-14 | 路径点击安全门一刀切拦截工作区外绝对路径（beta.7 收窄） | 初版安全门对 agent-message 来源的绝对路径一律要求 realpath 落在 workspace/cwd 内。但 agent 本就有全盘读写权限，产出物（截图等）常写到工作区外（D:\tmp\…），"在工作区外"本身不构成威胁；真正的风险面只有两类：① shell.openPath 对可执行扩展名会**直接执行**（提示注入 → 用户点击即运行任意程序）；② UNC 网络路径（`\\host\share`）任何文件系统探测（**连 existsSync 都算**）都会向目标主机发起 SMB 认证、泄露 NTLM 握手——旧实现"先探测解析、再拦截"本身已经完成泄露。另拦截提示是英文（"Absolute paths outside the workspace are blocked"），与全中文 UI 不符。 | 点击消息里 agent 写到工作区外的产出物路径（如 `D:\tmp\wasm-poc\layout-v2.png`）被拦，用户以为软件限制过死（"点击绝对路径被挡住…好像是软件限制"）。 | `openDocumentCandidate`：① 前置 UNC 拦截——归一化候选以 `\\`/`//` 开头即拒（blocked-network-path），在 resolveCandidatePath 任何 pathExists 之前（单测断言 pathExists/searchFiles 零调用）；② 工作区外绝对路径按落点分流：目录（资源管理器）、文本/MD（应用内只读查看器）、普通文件（系统默认打开方式）放行，仅 `SHELL_EXECUTABLE_EXTENSIONS`（26 个 .exe/.msi/.hta/.lnk/.reg/… 扩展名）拦截（blocked-executable-file）；realpath 防符号链接逃逸保留（工作区内链接指向工作区外 .exe 仍拦）；③ reason 对应 toast 全部中文化并带文件名。document-locator 30→37 用例；e2e 新增 H（工作区外目录 OS 级真实打开 Explorer）/I（.exe 拦截）/J（UNC 拦截）/K（真实点击 UNC 中文 toast），dev 与打包产物均 11/11。同轮 e2e 基建：injectAnchor 用 innerHTML 模板拼候选串，UNC 的 `\x` 落进 JS 字符串字面量成非法十六进制转义（SyntaxError）——改 DOM API 构造 + JSON.stringify 注入。 |

| 2026-10-15 | Claude 会话"无声断流"：CLI 子进程死亡无任何持久痕迹（beta.8 补齐取证） | GT-HMI 会话（0751ccf8）转录冻结在悬挂 tool_use，无 toolUseResult；shell-snapshots 无该命令 → CLI 进程在工具启动前 ~150ms 内死亡，应用侧 for-await 静默结束。三个叠加缺口：① CLI 进程由 SDK 内部 spawn，应用不持句柄，拿不到 exit 事件；② 主进程唯一痕迹是 console.warn——打包版里**根本没有**（无持久化日志）；③ 渲染端 onAgentDone 对非 completed 结束只做静默簿记（markOpenToolsInterrupted + `_hasDanglingToolRecovery` 死旗标，无任何消费方），用户只看到 agent"莫名停了"。 | 长任务跑一半 agent 停止响应，输入框解锁但无任何提示；事后想查原因，日志、提示、痕迹全无，无法判断是崩溃、被杀还是正常结束（"又断了一次，有办法判断出来吗"）。 | ① 新增 `packages/agent/electron/agentRunLifecycleLog.js`：always-on 单行 JSON 取证日志（不随诊断开关、512KB×2 轮转、永不抛错、不记 apiKey/baseURL），落 `<userData>/logs/agent-run-lifecycle.log`；claudeAgent.js 十处挂钩（handlers-ready/run-start/run-replaced/stream-input/run-abort×2/control-broken/run-error/run-end），run-end 带 reason/exitCode/resultReceived/sawAnySdkResult/abortRequested/controlStreamBroken/danglingToolUse/durationMs——下次断流看这一行即可判定"何时断、怎么断、谁杀的"；② 渲染端 useClaudeAgentStream 新增 notifyUnexpectedRunEnd：interrupted/failed 结束时推 `_interruptedNotice` 消息（"直接发送新消息即可恢复本会话"）+ warning toast（aborted=用户主动中止，保持安静）；③ 单测 488→498（lifecycle-log 5 用例 + interrupted-notice 5 用例），e2e 新增场景 L（boot 后断言日志文件末行 handlers-ready，dev 与打包产物均 12/12）。 |

| 2026-10-15 | 断流死因证据随子进程消失：CLI stderr 无人消费 + 内存水位无轨迹（beta.9 补齐观测） | beta.8 只记录了"何时断、怎么断的形态"（run-end reason/danglingToolUse），但死因原文仍拿不到：① SDK 内部 spawn 的 CLI 子进程死亡时（heap OOM/未捕获异常）会把致命错误打到 stderr，无人消费即随进程消失；② "会话规模→内存水位"假设无法验证——机器上每个 CLI 进程 300MB+（18MB 会话），断流当天上午系统还打过 RADAR_PRE_LEAK_64 内存泄漏嫌疑快照，但应用侧没有一条内存轨迹。另：排查中先入为主假设"beta.4 让进程活一整天导致泄漏"，读 runOwnership.js 后推翻——`resultReceived===true` 时下一条消息本就走 replace，CLI 本来就是一轮一换，**先读代码再立假设**。 | 断流若再发生，仍只能看到"断了"看不到"为什么断"，内存假设永远停留在猜测。 | ① SDK `Options.stderr` 回调（d.ts 明确：进程退出 stderr 关闭带短 grace，送达有保证）→ `recordClaudeStderrChunk`：致命特征（fatal/heap/uncaught/segfault/abort）即时落盘 `claude:stderr-hot`，全量 8KB 尾巴存 run 状态、finally flush `claude:stderr-tail`；② 新模块 claudeProcObserver：run-end 后异步 PowerShell Get-CimInstance 快照全部 claude.exe（pid/MB/--resume uuid）→ `claude:proc-observed`（inflight 防堆积、失败静默），实弹验证 1.9s 出结果且立刻有发现（GT-HMI CLI 362MB 在涨）。单测 498→506，e2e dev/打包均 12/12，asar 7/7。 |

> **维护原则**：每次打补丁后，在此表中追加一条。如果同一文件/同一函数连续出现 ≥3 次回归，考虑重写而非继续补丁。
| 2026-10-18 | "应用整体无声消失"四起死亡取证 + 主进程四个取证盲区（beta.10） | 10-15 两次 + 10-18 两次，生命周期日志指纹一致（run-start 后无 run-end + 紧跟新 handlers-ready）。系统层排除法：Application Error 1000 零条（无原生崩溃）、Resource-Exhaustion 零条（32GB 剩 13GB，用户猜的"内存溢出"无证据）、更新器 feed 404（无自动安装）、机器无重启。**NTFS 创建时间是安装取证的关键**（mtime 会被打包时刻保留）：app.asar CT=10-18 13:46:08 → beta.9 当天 13:46 才装入（此前 3 天跑的是 beta.8 老进程），13:45:24 那个 54 秒实例是安装过渡态；死亡#2（13:48-13:57，全新 beta.9）被两次 Modern Standby 待机循环（13:53:42-13:56:28）完整包住；10-15 死亡B窗口内有两次 AC 电源切换（15:54/15:56）。这台华为笔记本电源/驱动栈长期不稳：NDIS Wi-Fi 微端口致命电源转换错误（13:33）+ 每次待机进出都爆发 WHEA 124/LiveKernelEvent（10-15 全天周期性 WER 风暴 27/36/9/18/9/18 条）。主进程四个盲区：① 无 uncaughtException/unhandledRejection 兜底（JS 异常=静默终止整应用）；② render-process-gone 仅 console.error（打包版无人看见）；③ child-process-gone（GPU/待机驱动重置的落点）零记录；④ 电源事件不落日志，无法与死亡窗口对齐。 | agent 连任务在跑时整个软件消失，无崩溃对话框、无日志痕迹，用户只能猜"内存溢出？自动更新？"（10-18 中午两次）；10-15 死亡A（14:28-14:38）暂无电源事件直接覆盖窗口，诚实标注未归因。 | 新模块 `electron/mainModules/exitForensics.js`：① uncaughtException/unhandledRejection 落 `main:uncaught-exception`/`main:unhandled-rejection` 并**保持存活**（有意的行为变更——整应用带着 in-flight run 静默消失正是要消灭的形态）；② app 级 web-contents-created 全局挂 render-process-gone；③ child-process-gone（type/reason/exitCode）；④ before-quit/will-quit/window-all-closed 退出落痕——下次再跳：有 will-quit=走了正常退出路径，无任何退出事件=外部硬终止/硬崩溃，死亡窗口与 power:suspend/resume 重叠=待机路径；⑤ powerMonitor suspend/resume/on-ac/on-battery/lock/unlock（powerMonitor 必须 ready 后用，故分 installExitForensics 顶部 / installPowerForensics whenReady 两段）。依赖注入可测，单测 10 用例（`tests/exit-forensics.test.cjs`，430→440）。**构建保留策略变更：dist_electron 不再清空，保留最近 3-5 个旧安装包。** |
| 2026-10-18 | resume 后**首个 turn** 权限通道断裂：SDK 提前 `endInput` 关掉 stdin（beta.11） | beta.4 只修了"复用旧 Query 时不再 `streamInput`"（`sawAnySdkResult` 强制 replace），但没覆盖**新 Query 的首次输入**：本项目初始 prompt 用 async generator，SDK `streamInput()` 在处理完输入后因 `canUseTool` 触发 `hasBidirectionalNeeds()`，`await waitForFirstResult()` 一满足就**无条件 `transport.endInput()`**。resume 一个被异常终止的会话时，CLI 先吐零轮后台清理 result（`num_turns=0, result=''`），SDK 把它当首个 result → 立刻关 stdin；权限问答走 `--permission-prompt-tool stdio` 的同一根 stdin，于是本 turn 之后所有权限请求在 CLI 内部秒失败（`Tool permission request failed: AbortError: Stream closed`），UI 永远收不到弹窗。生命周期日志指纹：`run-start` → 5 秒后 `claude:control-broken cancelledRequests:0` → 工具全断。 | 用户"刚开会话就断"：新会话第一条消息就发权限工具时，弹窗不出现、工具秒报 Stream closed，只能再发一条消息（replace 重建 Query）才恢复；与并行 Codex 会话数量、内存水位无关。 | 新模块 `claude/endInputControl.js`：包装 `query.transport.endInput`，把关闭请求挂起（只记 `requested`），由调用方放行——① 主 turn `result` 到达时 `flush()`（零轮清理 result 在 `isClaudeBackgroundCleanupResult` 分支 `continue`，不会放行）；② `finally` 兜底 flush（abort/异常时不挂死 CLI）；③ `onDefer` 处理"主 result 已到、SDK 才请求关闭"的时序（直接放行），否则落 `claude:end-input-deferred-early`；④ run-end 新增 `endInputDeferralInstalled/endInputDeferredEarly/endInputFlushed` 取证字段。拿不到 transport/endInput 时返回 `installed=false` 失败即放行，绝不阻断正常流程。单测 `tests/claude-end-input-defer.test.cjs` 6 用例（幂等/重复安装/异常吞掉/降级/迟到请求）；另用真实 SDK + `spawnClaudeCodeProcess` 假 CLI 做 A/B 探针：未修复时零轮 cleanup result 同毫秒 stdin EOF、权限请求发不出，修复后权限请求/应答往返成功且 stdin 保持到主 result 之后。 |
| 2026-10-18 | beta 临时包命名/升级一致性：`builder.test.json` 的 `productName` 是 `MindCraft-Agent-Test`，直接构建会产出 `MindCraft-Agent-Test Setup …` 并可能装成第二个应用条目 | 用户明确要求临时包只保留 `-beta.N` 一种名字；且现场已安装的 beta.10 是 `MindCraft-Agent 1.4.5-beta.10`，卸载 GUID `a4f4d45b-…` 反推其 appId 为 `com.mindcraft.agent.test`（productName 被覆盖为 `MindCraft-Agent`）。直接按配置构建会与既有安装的 productName 不一致，产生 `MindCraft-Agent-Test` 第二套快捷方式。 | 构建命令显式覆盖：`npx electron-builder --config=./build/builder.test.json -c.productName=MindCraft-Agent`（保持 appId/卸载 key 不变，原地升级）；构建后删除带 `-Test` 的重复产物与 blockmap，只保留 `MindCraft-Agent Setup 1.4.5-beta.N.exe`；`build.js` 回写的源码版本号（package.json / package-lock.json / src/utils/config.json）在打包完成后恢复为 1.4.5，安装包版本已由打包时的 package.json 固化。 |
| 2026-10-18 | Codex 活跃轮 metrics 每秒全量重读 rollout JSONL → 主进程 OOM 静默退出 | `CODEX_METRICS_POLL_INTERVAL_MS=1000` 的 live poller 每 tick 调用 `getCodexSessionMetricsByFile`；活跃会话文件每秒增长，`_metricsAggregateCache`/`jsonlLineCache` 按 mtime+size 立即失效，于是每秒把整个 rollout（现场 64MB）重新流式读入 lines 数组并逐行 JSON.parse；`setInterval` 不等待 async，慢读还会并发叠加；`jsonlLineCache` 无容量上限，长期保留所有行 | 16:53:36 更新后实例启动 → 16:53:44 应用内 Codex 轮次开始（`diagnostics/codex-turns/…08-53-44…`）→ 活跃 rollout `rollout-2026-10-14…jsonl` 持续增长（mtime 16:55:39）→ 看门狗采样 main WorkingSet 从 174MB 涨到 3376MB / app 总计 3894MB（commit 32.6/35.6GB）→ 16:55:38–39 主进程消失，`main:before-quit`/`will-quit` 均为 0，`main-exited` 的 exitCode 不可得 → 16:59:25 用户手动重启后内存稳定在 ~277MB | 全量聚合限频 + 单飞：poller 内每 30s 至多一次 `getCodexSessionMetricsByFile`，用 `s.__aggregateInFlight` 阻止并发叠加；实时 token 继续由每秒尾部 120 行采样提供；>8MB 的 JSONL 不再进入 `jsonlLineCache`（避免巨型 rollout 常驻）；回归：`codex-git-metrics` / `codex-turn-tokens` / `codex-metrics-merge` / `codex-history-load-performance` 全绿。后续如仍见 main 内存爬升，优先检查 statusbar 冷路径 `scheduleBackgroundAggregate` 是否被高频触发 |
| 2026-10-18 | 打包版 e2e 有 3 个稳定假失败，单看 beta.12 退出码会误判回归 | 在 win-unpacked beta.12 与已安装 beta.11 上跑同一 `tests/e2e/smoke-boot.cjs`，均为 32/35，失败项**完全一致**：Phase 5 terminal `promptReady=false`/`echoed=false`（但 `recentOutput` 已包含 `E2E_TERMINAL_OK_*` 回显，属探针取样时序）、Phase 7 preview `capturePage` 15s 超时。其余 boot/preload/会话扫描/预览导航/多页签/终端链接全部通过。 | 只跑新包 e2e 会把环境/探针既有问题当成补丁引入的回归；旧包基线与新包必须用同一套件对照。 | 打包回归结论以"新旧包失败集合一致"为准；本次 OOM 修复另由 `tests/codex-aggregate-throttle.test.cjs`（8 用例）+ `npm test`（513 tests / 0 fail）覆盖；活跃 Codex turn 的内存曲线仍需实机多会话复核。 |
| 2026-10-19 | 聊天路径右键菜单（复制路径/复制文件/打开所在文件夹，beta.13） | ① Electron `clipboard.writeBuffer` 写不了 CF_HDROP——对任意 format 走 RegisterClipboardFormat 拿新注册的格式 ID，不是预定义格式 15，Explorer 永远认不出"剪贴板里有文件"；win32 必须走 PowerShell `Set-Clipboard -LiteralPath`（`electron/mainModules/fileClipboard.js`），darwin 走 osascript POSIX file。② 页面级 `contextmenu` 上 `preventDefault()` 会压制 webContents 原生 context-menu（electron/contextMenu.js 的编辑菜单）——路径锚点上正是所需，但别误伤普通文本。③ **`electron:build-beta` 脚本里的 `;` 在 Windows npm(cmd) 下不是命令分隔符**：`node ./build/build.js --version ; vite build --mode test && electron-builder` 实际把 `; vite build --mode test` 全吞成 build.js 的参数，vite 从未执行——打出来的包装的是旧 dist（beta.13 第一次构建就是这样，asar 里源码新、bundle 旧，e2e Phase 10 菜单不出现才暴露）。之后构建必须分开跑：`node build.js --version` → `npx vite build --mode test`（确认 dist/index.html 时间戳刷新）→ `npx electron-builder`。 | 右键路径链接想复制路径/文件时无入口，只能点开后手动找；beta.13 首包 e2e Phase 10 菜单不显示（bundle 是旧的）。 | 新 channel `document-candidate-action`（UNC 门在 resolve 之前拦截，可执行文件门不适用）；render.js 新增 mc-path-menu 浮层（复用 mc-link-menu CSS）。e2e Phase 10 真机验证：contextmenu → 菜单三项 → copy-path 剪贴板断言 + copy-file 经 `Get-Clipboard -Format FileDropList` 断言，36/36 全绿。验证剪贴板文件列表用 Get-Clipboard FileDropList，不要试图读 Electron clipboard 的 CF_HDROP。 |
| 2026-10-21 | 文件链接行号定位（app.js:42 → 打开后滚动+高亮，beta.14） | ① 属性命名冲突：`src/utils/MarkdownIt.js` 代码块行号 span 已用 `data-line`（.line-num 元素），md 源行映射必须用独立属性 `data-source-line`，否则语义混叠；anchor 的 `data-line` 只出现在 `a.md-file-link` 上，无冲突。② `electron/mdRouting.js` normalizeMdPayload 字段白名单是新字段必改点——不加白名单 payload.line 被静默丢弃且无日志。③ reveal vs restore 竞争：activeTabId watcher → restoreDocTabScroll（nextTick+双 rAF）会把 scrollTop 拉回记忆位置，与行定位双跳——restoreDocTabScroll 开头 `if (pendingLineReveals.has(tabId)) return` 抑制；noteLineReveal 与 activeTabId 赋值同一同步块（watcher pre-flush 在 microtask 后执行），顺序安全。④ finalizeDocumentTab 保留 `id: tab?.id`，pendingTab 分支 note 的 tabId 与 completePayloadAsync flush 的 completedTab.id 一致才能命中。⑤ `segment.line` 新字段破坏 tests/local-path-tokenizer.test.mjs 的 deepEqual 断言（对象键集合严格比较）——token 结构加字段必须同步更新既有 deepEqual。⑥ grep dist bundle 验证局部变量（如 pendingLineReveals）会 miss——minify 改名，只能 grep 字符串字面量/属性名（data-source-line、revealLine）。 | 点开带行号的路径链接总从顶部开始，行号信息在 renderer tokenizer 就被剥离丢弃。 | 全链路可选数字字段：tokenizer segment.line → anchor data-line → IPC payload line → openDocumentCandidate（显式参数 + rawText 尾缀兜底 extractCandidateLine，显式优先）→ mdRouting 白名单（整数 1..9_999_999）→ mdViewer pendingLineReveals（tabId 键控一次性 Map，不进持久化）→ DocumentItemView → CodeTextViewer（isEditable 轮询 CM 20×100ms / 只读 scrollToLine 复用虚拟滚动）→ CodeMirrorEditor revealLine（EditorSelection.cursor + scrollIntoView center，不 focus）。md 预览走 markdownSourceLinePlugin（token.map[0]+1 → data-source-line）+ findLineAnchor（≤目标行最近块）+ md-line-flash 2s 渐隐。e2e repro-doc-line-reveal.cjs 四场景（md 锚点+flash / CM 居中 LINE-120 / 同 tab 换行 180 / 大文件 .is-focused 15000）源码与打包产物双跑全过；smoke-boot 36/36。 |
| 2026-10-21 | 文档分页重开滚动置顶：workbench v-show 隐藏钳 0 + CM 滚动容器认错（beta.15） | ① WorkbenchItemHost 用 `v-show`（组件不销毁）——wb-tab-close 走 store.hide 后 display:none 折叠布局，浏览器把 .doc-body 的 scrollTop 钳为 0 且恢复显示不还原；onDeactivated/onBeforeUnmount 均不触发，"卸载时保存"的生命周期方案全部落空（探针实证 saveCurrentTabScroll 从未被调用）。② 塌缩后再读 scrollTop 恒为 0——**事后保存必然错过真实值，只能滚动时连续记录**（scroll 不冒泡但 capture 可拦截，根节点一个监听器覆盖 body/CM/只读容器全部滚动源）。③ tab.id 含时间戳随机数（`${filePath}_${Date.now()}_${random}`），文档模块重开后 tab 重建 id 全新，按 id 键的 scrollTops 永远匹配不上——持久化键必须用 filePath（scrollMemoryKey）。④ 这套布局下 code 分支真实滚动容器是 `.cm-editor-host`（height:100%+overflow:auto）；`.cm-scroller` 无高度约束随内容撑开，其 scrollTop 恒为 0——CodeTextViewer 读写 CM scrollDOM 的滚动记忆一直是静默 no-op，e2e 场景里表现为 jsBefore=0 空转。⑤ e2e 里对 CM 合成 `dispatchEvent(new Event('scroll'))` 会诱发 CM 光标锚定把宿主滚回顶，读数失真——程序化滚动直接赋值，原生 scroll 事件自然会触发监听。 | 文档分页关闭再打开（tab 还在）位置直接置顶；code 文件 tab 的滚动记忆从来没生效过。 | ① index.vue：根节点 capture+passive scroll 监听连续写 tabScrollTops + ResizeObserver 观察 viewerRootRef（contentRect 全 0=塌缩→补一次持久化；恢复尺寸→restoreDocTabScroll）；② scrollTops 持久化键 id→filePath（sanitizeScrollTops validFilePaths 过滤，旧 id 键条目自然丢弃，无需版本号迁移）；③ CodeMirrorEditor getScrollTop/setScrollTop 改读写 editorHost，CodeTextViewer 优先编辑器宿主访问器；④ completePayloadAsync 成功尾部 restoreDocTabScroll 兜底。契约测试 document-item-view.test.mjs 'scroll memory contract'（capture 监听/ResizeObserver/host 访问器/scrollDOM 旧路径必须移除）；e2e repro-doc-scroll-restore.cjs 双场景（md 4983→4983 / code host 8069→8069 且 CM 视口跟随渲染滚动区域），dev 与打包产物双跑全过；smoke-boot 36/36。 |
| 2026-10-21 | 外部修改文档不自动刷新（任务 #24）：功能已在但用户版本旧 + 无手动兜底（beta.16） | 排查结论：documentWatchManager（fs.watch + 150ms debounce + self-write token + rename rearm）→ DOCUMENT_CHANGED → handleDocumentChanged → refreshForExternalChange → tabReloadRevisions++ 全链路**本来就工作**——e2e 实证 direct-write/rename 原子替换/隐藏分页期间修改三场景全部自动刷新；打开路径全覆盖（agent 点击/文件选择/拖拽/重启恢复/懒加载全走 ensurePayloadContent → watchDocument）。用户看到"不刷新"最可能是手上安装（1.4.5 正式版，09-09）早于 watcher 引入（d268930，其后）。补的手动刷新按钮是确定性兜底：① md/code/html 复用 handleDocumentChanged 同路径（脏草稿先确认丢弃再置 isDirty=false 走干净重载分支，保留 state 对象结构避免破坏编辑链）；② pdf/图片等 legacy 类型重读 data + reloadRevision 强制重建；③ 手动刷新后 watchDocumentIdentity 重置通知基线（existing 分支会记 lastNotifiedSignature），防紧随的 fs 事件重复回报。 | "AI/第三方工具改完 md，文档页不自动刷新"（旧版行为）；watcher 万一失效（网络盘/特殊保存方式）时无兜底入口。 | DocumentHome 工具栏加 toolbar-btn-refresh（emit refresh 上抛，纯视图契约不变）；index.vue refreshActiveTab；**滚动位置闭包快照**：viewer 重建归零 scrollTop 会触发 scroll 捕获把 0 写进 Map——restoreDocTabScroll 加 savedOverride 参数，刷新前先取快照（tab.id, savedPos）恢复，不受时序影响；handleDocumentChanged 自动刷新路径同样受益。e2e repro-doc-external-refresh.cjs 四场景（direct-write/rename/hidden-edit/refresh-button）dev+打包双跑全过；契约测试 external refresh contract；smoke-boot 36/36。 |
| 2026-10-21 | SVG 图形预览（任务 #25，beta.17） | ① svg 原本在 CODE_TEXT_EXTS 里（纯文本源码显示，无图形预览）——独立 viewerType 后连带面必须逐个过：viewerRegistry/EDITABLE_VIEWER_TYPES/DocumentItemView VIEWER_MAP/DocumentHome modeSegmentButtons/usesDocumentController（controller watch+保存）/documentScrollPolicy（预览=body 滚动、源码=CM host）；main 侧 TEXT_EXTENSIONS 保留 .svg（openMode textViewer 不变，零改动）。② **e2e 实证踩坑：DocumentItemView currentViewerProps 的 editMode 投影白名单**（`editable && (md||html) ? props.editMode : PREVIEW_ONLY`）漏 svg 时症状极具迷惑性——段按钮点亮、body 切了 is-editor，但 viewer 永远收到 preview-only（源码模式按了没反应）；新增可编辑 viewerType 必须同步这处白名单，已加契约断言。③ 安全选型：SVG 预览用 img data URI（`encodeURIComponent`）而非 iframe srcdoc——img 上下文 SVG 内嵌脚本不执行、外部引用不加载（SVG 是常见 XSS 载体，比 HTML 预览的 sandbox+CSP 更硬一层）。④ CM 语言映射 `svg: xml` 早已存在（源码高亮白捡）。 | 打开 .svg 只见 XML 源码看不到图。 | 新 SvgViewer.vue（预览棋盘格舞台居中 contain + 空内容/渲染失败兜底提示 doc.svgEmpty/svgBroken；源码态复用 CodeMirrorEditor，dirty 草稿权威语义与 HtmlViewer 一致）；svg 无分屏（段按钮 [预览, 源码]，默认预览）。单测 440 全绿（registry/scroll-policy/edit-state/item-view 四处同步）；e2e repro-doc-svg-preview.cjs 四场景（data URI 渲染 naturalWidth=200/段按钮切源码见 `<svg`/切回预览/坏内容兜底）dev+打包双跑全过；smoke-boot 36/36。 |
| 2026-10-25 | Codex Provider 上下文窗口（任务 #26，beta.18） | ① **Vue 改动后 Electron dev e2e 必须先重建 dist**——dev Electron 加载的是 `dist` 产物不是 `src` 源码，改完 ProviderForm.vue 直接跑 e2e 会看到"新输入框不存在"的假象（DOM 截图确认旧 bundle）；先 `npx vite build --mode test` 刷新 dist 再跑。② Provider 配置字段全链路面（UI→TOML→SQLite→runtime→CLI argv→metrics）缺一环就是静默失效：本次 `contextWindow` 在 configManager normalizer、providerStorage、configIpc、import/export/ccSwitch、codexAgent sessionState/turn diagnostic/cliTransport config、metrics fallback 六层都要接，任漏一处 argv 或指标就回退默认。③ legacy 用户（无 DB Provider 记录）设置面板回显必须从 TOML 补读（`codexReadConfigToml` + `extractProviderDraftFromToml`），否则打开设置即意外清掉 TOML 里的既有值。④ **e2e 实时指标必须走 UI 真实数据源（AGENT_METRICS 推送）而非拉取式 queryMetrics**：拉取路径依赖 JSONL 聚合文件（假 CLI 不写 rollout 文件），且 lightOnly 冷路径只回 TurnStore 快照；推送路径在 `emitCodexMetricsViaStore` 里带 `snapshot.contextWindow`。⑤ 假 Codex CLI 的 `token_count` 事件必须带 `last_token_usage`（真实 CLI 同时发 total+last）——只发 `total_token_usage` 时 `inferCodexTurnStartTotals` 推不出 start totals、`buildCodexLiveTurnMetricsFromTotals` 全 0，`buildCodexMetricsFromTokenCountPayload` 直接返回 null，指标永远不推送。⑥ fallback 与事件优先级在同一断言里验证：无事件 `contextWindow===1048576`（configured），事件带 `model_context_window=200000` 时覆盖。 | 设置里填了上下文窗口但模型仍按默认窗口截断/状态栏窗口值不对。 | ProviderForm 新增正整数输入（留空=自动=0），`normalizeCodexContextWindow` 拒绝非正整数；codexAgent 按 `{...proxyConfig, ...(contextWindow ? { model_context_window: x } : {})}` 合并注入（Chat proxy 配置不被覆盖）；`buildCodexMetricsFromTokenCountPayload` 增加 `configuredContextWindow` fallback（事件值优先）；e2e repro-codex-context-window.cjs 12 场景 dev+打包双跑全过；npm test 978 pass。 |
| 2026-10-26 | Codex 上下文窗口改全局（任务 #27，beta.19） | ① **配置归属要跟语义走**：上下文窗口是模型能力不是渠道传输属性，挂在 Provider 表单（beta.18）切渠道即失效且提示被单一模型绑架——用户反馈后上移到设置页全局区（与默认网络/搜索同级），存储走 `mindcraft-codex` conf `runtime.contextWindow`（与 model/reasoningEffort 同路径），优先级 user>provider(legacy)>TOML。② **TOML merge 追加 rest 时根级键会掉进前一个 section**：mergeManagedProviderToml 保留旧根级 `model_context_window` 后按 `managed+rest` 拼接，rest 里的根级行排在 `[model_providers.*]` 之后被解析为段内键，根级 override 静默失效（effective 从 524288 变 0）——必须拆 root/sections 两部分，root 并回第一个 section 之前；e2e 场景"清空全局→TOML 兜底 argv"专防此坑。③ 范围校验三处一致（UI 表单/IPC setter/常量 200000–1048576 renderer+main 双份导出），Kimi 的 1M=1048576 而非 1000000，上限卡 1000000 会挡住推荐值。④ Codex 0.162 对第三方模型实测窗口=258400（kimi-k3/k3.1-pro/GLM/deepseek 全部），仅 gpt-5.6-terra=353400——设置页 hint 据实写"通常 258400"。⑤ contextWindow.js gpt-4o 死分支（gpt-4 先匹配）顺手修复。⑥ locale JSON 是 tab 缩进，json.dumps indent=2 会 reformat 全文件——必须 indent='\t'。 | 渠道切换后上下文 override 消失/TOML 根级配置被 provider 保存静默清掉。 | APISetting 全局行（step1000/min200000/max1048576+生效值显示）；ProviderForm 字段移除；e2e 14 场景（渠道表单负向/TOML 兜底/3 越界值/跨渠道 chat proxy/清空回退/纯自动）dev+打包双跑全过；npm test 978 pass；smoke 36/36。 |
| 2026-10-26 | beta.20 上下文窗口 UI 直观化：直接显示生效值 | 用户批评"自动"不直观（Claude Code 显示具体数值）+ 长文案增加理解成本 | 设置页输入框直接回填 saved>0?saved:effective；GET_CONTEXT_WINDOW 兜底 getCodexContextWindowForModel 按模型推断（第三方模型 258400）；pristine 标志防止回填值在 blur/保存按钮时被隐式写入显式配置 | UI 数值型配置优先展示"实际生效的具体数字"而非占位词；回填显示必须配 pristine/dirty 标志，否则加载即写库 |
| 2026-10-26 | smoke-boot 在"用户真实实例运行中"跑会稳定挂 4 项 OS 集成类检查 | 用户 21:20 启动正式版实例后，smoke 窗口被遮挡 → Chromium occlusion 节流冻结渲染循环：Phase 5 readScreen 读 .xterm-rows DOM 文本（xterm rAF 停摆，promptReady/echoed 轮询超时，screenSample 事后却有 marker——节流间歇才 flush）；Phase 7 capturePage 无合成帧；Phase 10 剪贴板与用户实时复制竞争 | beta.20 两次 smoke 均 32/36 同 4 项，疑似回归；用 7zip-bin 解包 beta.19 Setup.exe 在同环境跑对照，同样 32/36 完全同 4 项 → 环境干扰实锤，非版本回归 | 打包验收 smoke 必须在"无真实实例运行/前台无遮挡"时跑；疑似回归先做同环境旧版本对照（7za x Setup.exe 单层即出完整应用目录）；勿据"beta.19 全过、beta.20 挂"单一时间轴下结论 |
| 2026-11-19 | GLM 旧 Claude 会话切换到 Kimi 后 resume 返回无详因 400 | GLM 转录包含 Anthropic 服务端 MCP 历史块 `mcp_tool_use` / `mcp_tool_result`（如 `web_reader`）；Kimi Anthropic 兼容接口不接受这些块。该错误由 Claude Code 作为 `<synthetic>` assistant 消息发出，随后仍有 result，因此不会进入主进程 catch。完整 E2E 又发现两个最小用例未覆盖的问题：① 真实 `mcp_tool_result` 位于 assistant 消息，仅改名为普通 `tool_result` 会形成非法角色组合，需把 use/result 均转成保留输入与结果的历史文本；② `~/.claude/settings.json` 的 `env.ANTHROPIC_BASE_URL` 会覆盖子进程 `env`，只改进程环境会完全绕过代理，必须用 SDK `settings`（flag settings，用户可控最高优先级）注入回环地址。另核验到用户当时安装包的 asar 根本未包含新增模块和代理接线，不能据该包判断补丁效果。 | “网站优化汇总”“视频制作”换到 `k3.1-pro` 后失败；Kimi 密钥、基础请求和模型名正常，但旧会话无法继续。 | 新增 `claude/serverMcpHistoryProxy.js`：Kimi resume 且转录含服务端 MCP 块时启动本机回环代理，只把请求中的服务端 MCP use/result 转为历史文本，响应流式透传，普通请求不做 JSON 重写；同时在 `query.options.settings.env` 注入代理地址，避免 user settings 覆盖。官方 JSONL 与 UUID 不变，不保存/打印凭据，运行时重置统一关闭。真实 E2E `tests/e2e/repro-kimi-server-mcp-resume.cjs` 使用两个原 UUID 和完整 JSONL 分别续跑，均返回 `MCP_RESUME_OK` 且 result `isError:false`；随后 `tests/e2e/repro-kimi-server-mcp-packaged-ui.cjs` 在新构建的 app.asar 上隔离复制完整转录、settings 与 provider DB，通过真实 Electron UI 分别发送新 token，两会话均成功且日志均记录代理 `enabled:true`，截图在 `test-results/kimi-packed-*-pass.png`。`providerHistoryCompatibility.js` 的 synthetic 400 提示保留为兜底，不自动创建无 resume 分支。回归测试 `tests/claude-server-mcp-history-proxy.test.cjs` 与 `tests/claude-provider-history-compatibility.test.cjs`。 |
| 2026-12-03 | 隔离 Test 产品 `MindCraft-Agent-Test` 下线 | 误装/误判 | Test 包与常规 beta 只差产品名；残留的“…-Test”安装目录与失效快捷方式，让排障时把常规 beta 误认成 Test 版 | 移除 `electron:build-beta`、`electron:build-beta-ios`、`build/builder.test.json`、`build/builder.test.ios.json`；打包入口只剩 `electron:build-beta-win`（Windows beta）与 `electron:build-prod*`（正式版）；macOS 测试包入口一并移除，需要时另配不带 Test 名字的配置 |
| 2026-12-07 | 会话指标 / 首页统计整份读取转录并把行数组常驻 → 长会话主进程瞬间退出、所有会话同时断开 | `claudeMetrics` 的 `readJsonlLines` 与 `homeMetrics` 的 `readJsonlLinesCached` 都是 `readFileSync` + `split('\n')` 并按 mtime 永久缓存行数组；流式期间文件每秒都在变，缓存每秒失效、每秒重读整份（481MB 会话单次读 2.1s + 解析 1.5s，堆 +938MB 常驻）；首页一次 7 天趋势把时间窗内全部转录（本机 1.5GB 以上）常驻堆内。官方 CLI 不这样读，是 MindCraft 独有的问题 | 会话越长越卡，最后主进程堆到达 4GB 上限后无声退出：没有 run-end、没有崩溃对话框，所有会话同时断开 | 转录一律经 `shared/jsonlScan.js` 分块读取：会话指标只读“本轮起点之后 + 新增字节”（回看上一条上下文样本 / 请求最多 64MB），运行中轮询只回放本次运行的区域；首页只保留按日小计；完整性检查只看尾部 64MB。差分测试内嵌旧算法逐字段对齐（改写过程中它抓出了 5 个新实现自己的 bug：首次没从本轮起点读、回放起点提前停、result 行处理顺序 ×2、Codex 回退口径残留）。契约与工作图见 `docs/token-metrics-contract.md` §8，实施记录见 `docs/metrics-poller-live-lag.md` §3.8 |
| 2026-12-07 | 首页 Codex 统计一直是 0（随转录读取改造一并修复） | `homeMetrics` 用 `walkDir(sessions, 1)` 找文件，只往下 1 层；Codex 真实布局是 `sessions/<年>/<月>/<日>/rollout-*.jsonl`（第 3 层），本机 163 个 rollout 全在那里，一个都找不到。Claude 是 2 层布局，不受影响 | 首页“当日汇总 / 趋势”里 Codex 永远是 0，也没有任何报错 | 深度提成常量 `CODEX_SESSIONS_DEPTH = 3`；差分用例里放一个真实布局的文件并断言它被统计到（深度改回 1 用例会失败）。代价：时间窗内的 rollout 首次访问要流式读一遍（本机 7 天窗口 5 个文件共 703 MB，约 1–2 秒，不占内存，之后只读新增字节） |
| 2026-12-07 | 打包冒烟“新包 34/36、同环境旧包 36/36”差点被判成回归（beta.53 验收） | 挂的是 Phase 5 终端读屏两项，其余全过。测试钩子把就绪信号排在终端探针之后；测试窗口一旦被别的窗口完全盖住，主窗口和终端视图都变 hidden、rAF 冻结，`.xterm-rows` 不再更新，而 PTY 数据照常到达（诊断里 `recentOutput` 能看到回显、`screenSample` 只有一个空格）。是否被盖住取决于当时桌面的前台窗口，与包无关 | “启动到就绪”约 32 s（正常约 12 s）+ 终端两项失败；交替重跑时好时坏，首次对照恰好是“新包 2 败 / 旧包 1 过” | ①先看耗时特征：就绪 ≈ 32 s 就是终端探针等满超时，不是应用启动慢；②看失败诊断：数据面正常、屏为空 = 窗口不可见；③用**旧包**做遮挡对照（不抢焦点的置顶窗口盖 26 s）：同样 hidden、rAF 冻结、撤掉立即恢复，证明与改动无关；④新旧包 asar 按内容哈希 diff，把嫌疑范围精确到文件（本次只有改动涉及的 4 个文件 + 2 个新文件 + 版本号，终端与渲染层零差异）。工具坑：`@electron/asar` 的 `extractFile` 在 Windows 上要传反斜杠路径（传 `/` 会报 not found，像没进包）；包内 `package.json` 的 `build` 节点会被 electron-builder 删除，产品名以 exe 版本信息为准；与 `git show HEAD:` 比较要先统一 CRLF/LF |
| 2026-12-13 | 跨项目、跨 agent 派发后目标项目不显示会话/运行中，手动扫描后才出现 | 双 provider 的 programmatic query 都把 ensure、流式消息、权限事件发给 `BrowserWindow.getAllWindows()` 的第一个窗口，而不是目标项目窗口；后台仍在执行，所以扫描磁盘后能补回。另：按“项目扫描登记窗口”也不可靠——多个窗口会恢复同一项目，后扫描者会抢走路由 | 源项目派活成功，目标项目无任何实时变化；点“会话扫描”后才看到目标会话 | 只按 CodeHub **实际激活的 agent+cwd** 登记 `cwd → webContents`，后台恢复/扫描不登记，未登记保留旧兜底；不要广播全部窗口（会重复权限弹窗/状态写入）。双 provider 扫描结束补 active-runs 对账。`tests/e2e/repro-orchestrator-cross-project-window.cjs` 用真实两窗口 + 本地假端点验证：旧包 broken=刷新前缺失，新代码 fixed=会话/运行点/用户与 assistant 消息均实时到达。源码 E2E 改渲染端/preload 后必须先 `npm run build`，否则主进程新、界面旧，会误判修复无效 |
| 2026-12-13 | 上一项修复后 Claude → Codex 仍需刷新，Codex → Claude 却已通过 | 目标窗口登记只 watch 派生的 `agent+cwd` key；真实 Codex 目标两窗口 E2E 中 `activeTab` 与 SessionIndex 均正确，但路由器没有目标登记，事件仍走旧兜底。显式调用一次登记 IPC 后同场景立即全通过，证明不是 Codex 物化、active-runs 或假 CLI 问题 | 编排返回 created、Codex CLI 已执行，目标侧栏刷新前无新会话/运行点；不能拿反向 provider 的 E2E 代替验收 | 在实际 `activateTab(tab)` 中同步调用同一个幂等登记函数，watcher 保留用于 cwd 水合；不扩大广播、不让后台扫描参与。新增 `tests/e2e/repro-orchestrator-cross-project-codex-target.cjs`：隔离 userData/HOME/CODEX_HOME + 假 `codex.cmd`，覆盖刷新前会话、运行点、用户指令、assistant 回复及旧包 broken 对照 |
| 2026-12-16 | WorkBuddy 删除后重启从 panel-state 复活 | 官方 transcript、SQLite 和 registry 均已删除，但共享 CLI 壳对成功的空扫描提前 return；非空扫描若合并结果为空又回退旧 `project.chats`。删除后的 `{ immediate:true }` 保存还可能被 500ms 冷却跳过，非活跃项目的启动扫描也被 active guard 提前丢弃 | 即时删除成功、官方扫描为空，重启后自定义标题仍出现且 filePath 已不存在 | 成功空扫描也走 `mergeScannedChatsPreservingRuntime` 并接受空结果；扫描异常与权威空扫描分开；非活跃项目只对账不切换选中。删除后强制并等待 panel-state 保存。回归覆盖删除绑定、正常历史、本地草稿与保存 Promise |
| 2026-12-16 | Claude 长任务达到执行边界后无提示停止，反而通知“完成” | SDK `type=result` 只代表传输层终止，还有 `error_max_turns / error_during_execution / error_max_budget_usd` 等错误结果；旧代码不看 `is_error/subtype`，一律 `reason=completed` 并释放 run。之后 CLI 以异常退出时，catch 又因 run 已释放而提前 return，连 `run-error` 也不落 | 单轮大量工具调用后突然停在工具结果，`run-end` 同时出现 `resultReceived=true + exitCode=-1 + reason=completed`，UI 没有错误提示；与 CodeHub 无直接因果 | `claude/resultStatus.js` 分类 SDK result；错误结果 done=`failed` 并附 `errorInfo`（具体错误文本先打码），terminal/run-end 同步失败态，成功路径不变。渲染端复用既有异常结束提示，显示具体原因并明确原会话上下文可继续。新增 `claude:result-error` 只记录 subtype/kind/numTurns/errorCount，不落 errors 原文；覆盖 max-turns、执行、预算、结构化重试与成功回归。另按长任务需求移除应用层 `maxTurns: 200`，使用 SDK/CLI 默认机制，错误处理仍作兜底 |
