# 专题：响应中打字卡顿修复 — metrics 轮询器持续负载

> 状态：**P1 已实现（A1 + B1），待实测验收**（B2 降级为实测后可选）
> 日期：2026-08-02
> 相关版本：当前 v1.4.1
> 症状：agent 响应期间，即使界面没有任何新增内容，在输入框打字仍会卡顿。

---

## 0. 结论先行

「没新增内容也卡」与内容渲染无关——之前所有渲染路径探针都是快的（`onAgentMessage` 0.02ms、`autosize` 0.08ms、`renderContent` 仅 1 次 miss）。

真凶是**响应期间每秒运行的 metrics 轮询器**，它带来两处持续负载：

1. **主进程**（主要）：每秒同步全量重读 session JSONL + JSON.parse 每一行。流式期间文件持续增长 → 缓存签名永远失配 → **每秒都全量重读**，长会话单次 50~300ms 阻塞主进程事件循环，延迟 SDK 事件转发与所有 IPC。
2. **渲染进程**（次要叠加）：状态栏每秒重渲染 + token 数字在思考期跑 60fps rAF 动画，渲染进程主线程持续忙碌，输入事件排队。

**关键参照**：CodeX 的轮询器早已用「transcript 推进检查 + 尾部读取 + 聚合缓存」三件套解决了同一问题（见 §3.1），Claude 未对齐。修复方向就是**把 Claude 轮询器对齐 CodeX 的成熟模式**，而非发明新东西。

---

## 1. 症状与证据链

### 1.1 用户观察

- 「响应中」输入文字卡顿；**界面没有任何新增内容时也一样卡**。
- 实机 perf 探针（渲染进程）：所有被探针路径都极快，排除了内容渲染。

### 1.2 代码链路（完整证据）

**主进程 1s 轮询器**（claudeAgent.js）：

```
claudeAgent.js:3218  setInterval(..., CLAUDE_METRICS_POLL_INTERVAL_MS)   // =1000ms，claudeAgent.js:47
  └─ claudeMetrics.pollMetrics(cliId, cwd, model, true, { tokenSinceMs: pollStart })
       ├─ getTokenMetrics()   → readJsonlLines() → fs.statSync + fs.readFileSync(整个 .jsonl) + JSON.parse 每行
       ├─ getSpeedMetrics()   → readJsonlLines() → 再全量读 + 再 parse 一遍
       ├─ await getGitInfo()  → 30s 缓存；冷时 spawn 3 个 git 子进程
       └─ emitClaudeMetricsViaStore → IPC → 渲染进程 onMetricsUpdate
```

**缓存为何每秒失效**（claudeMetrics.js / localDerivedCache.js）：

- `jsonlLineCache` 签名 `mtimeMs`（claudeMetrics.js:73），`localDerivedCache.get()` 每次 `fs.statSync` 重比对（localDerivedCache.js:65-86）。
- 流式响应期间 JSONL **持续追加写入** → mtime（及 size）每秒都在变 → 缓存**永远 miss** → 每秒全量同步重读。
- T183 建的 `_claudeAggregateCache`（claudeMetrics.js:82）同样用 `mtimeMs+size` 签名，流式期间同样 miss；且 **`pollMetrics` 直接调 `getTokenMetrics`/`getSpeedMetrics`，完全绕过它**——缓存只服务手动刷新 `refreshMetricsForChat` 路径。

**渲染进程每秒刷新**（claudeCode/index.vue + StatusBarMetrics.vue）：

```
onMetricsUpdate (index.vue:665)
  ├─ applyMetricsToTab → tab.metrics = 新对象      // ClaudeCode 未传 areMetricsEquivalent，每秒无条件替换
  ├─ syncActiveMetricsFromTab → mutate metricsData  // 触发 StatusBarMetrics watchers
  └─ syncMetricsTimerForClaudeTab → liveDurationMs 每秒 setInterval (useAgentMetricsController.js:115)
StatusBarMetrics 每秒重渲染 + token 数字 useAnimatedNumber rAF 动画
  └─ watch inputTokens/outputTokens → update(..., { snap: !thinking })  // 思考期 snap=false → 动画模式
     → rAF tick 每秒启动，token 持续增长 → 动画持续 ~60fps 运行整个响应
```

### 1.3 归属判定（哪些是 v1.4 引入）

| 问题 | 引入 | 是不是 1.4 新增 |
|---|---|---|
| 1s 轮询器 `CLAUDE_METRICS_POLL_INTERVAL_MS` | commit 4765945（6/24） | ✅ 是——「没新增也卡」的直接原因 |
| 轮询器每秒全量同步重读 JSONL | 轮询器触发老的低效实现 | ⚠️ 半新：老代码被新轮询器每秒触发 |
| 状态栏 rAF 动画 + 每秒重渲染 | metrics 链路连带 | ✅ 随 metrics 链路变活跃 |
| ToolBash 懒挂载缺口 / smooth scroll / v-html 节流 | 基线就有 | ❌ 不是 1.4 回归，且与「没新增也卡」无关 |

---

## 2. 修复方案总览

按「收益 / 风险」排布，**每个方案独立可回滚**：

| 编号 | 方案 | 层 | 改动量 | 风险 | 收益 | 状态 |
|---|---|---|---|---|---|---|
| A1 | transcript 推进检查（没新增不读） | 主进程 | 小 | 极低 | ★★★ 直接消除「没新增也卡」 | ✅ 已实现 |
| B1 | 渲染进程 metrics 去重（areMetricsEquivalent） | 渲染进程 | 小 | 低 | ★★ 减少每秒对象替换与 watcher | ✅ 已实现 |
| B2 | 思考期 token 数字 snap（关 rAF 动画） | 渲染进程 | 小 | 低 | ★★ 减少渲染进程持续 rAF | ⏸ 实测后可选 |
| A3 | poller 走带 turn 隔离的后台聚合缓存 | 主进程 | 中 | 中 | ★★☆ 替代 A2 的低风险选项 | 待定 |
| A2 | JSONL 尾部增量读取 | 主进程 | 中 | 中高 | ★★★ 根治「有新增时」阻塞 | 待定 |
| C | 轮询间隔 1s → 2~3s | 主进程 | 极小 | 极低 | ★ 过渡缓解（非根治） | 待定 |

建议实施顺序：**P1 = A1 + B1**（已完成，低风险、直接对症）→ **实测**：若仍卡，优先 A3/A2（主进程根治）→ B2 仅在探针证明渲染进程 rAF 是剩余元凶时再做（会牺牲数字动画）。

> **关于 B2 的决策依据**（2026-08-02 评审确认）：`useAnimatedNumber` 动画只在 token 值变化时启动；纯思考/等待期 token 不增长，动画本就不跑。「没新增也卡」场景渲染进程侧主要是 `liveDurationMs` 每秒 1 次重渲染（极便宜）。因此 B2 收益有限，**优先保留动画体验**，先验证 A1+B1 是否已解决卡顿。

---

## 3. 方案详述与副作用评估

### 3.1 方案 A1：transcript 推进检查（推荐，P1）

**做法**：对齐 CodeX `didCodexTranscriptAdvance`（codexAgent.js:2704-2708）。Claude poller 每秒先 `fs.statSync` 对比 `{ size, mtimeMs }`：

- **无推进** → 跳过 JSONL 读取与聚合，仅按需刷新 git/usage（走各自缓存），或直接 return。
- **有推进** → 才执行完整 `pollMetrics`。

**副作用评估**：

| 项 | 评估 |
|---|---|
| 状态栏时长 | 无影响。`liveDurationMs` 是渲染进程自己的 1s 定时器（useAgentMetricsTimer），不依赖主进程 poller |
| 状态栏 token/context | 无影响。无新增时 token 本就不变，跳过一次 poll 不丢信息 |
| git 分支/改动数 | 需确认：无推进时是否刷新 git。建议对齐 CodeX——仅在推进时刷新（Claude 现有 30s 缓存已足够，可不改） |
| compact boundary 快照 | 需确认：无推进时跳过 `compactBoundarySampleAt` 检查不会漏掉边界事件（边界事件必然伴随文件追加，有推进） |
| 首次 poll 边界 | 初始化 `s.__transcriptStat` 需在 poller 启动时先 stat 一次，避免首秒误判"推进"后触发一次全量读（无害但可省） |
| 正确性风险 | **极低**。纯提前返回优化，未改变任何读取/聚合逻辑 |

**改动文件**：`claudeAgent.js`（poller 内加 stat 对比）、`claudeMetrics.js`（如需暴露 stat 工具）。

### 3.2 方案 A2：JSONL 尾部增量读取（根治，P3）

> 2026-12-07 已实施（实施时主进程改为完全不整份读取转录，而不只是轮询器增量），记录见 §3.8。

**做法**：对齐 CodeX `readJsonlTailLines(filePath, 120)` + `extractLatestCodexLiveTurnMetricsFromJsonl`（codexAgent.js:961-990）。维护内存态 `{ lastSize, lastOffset }`，只读新增 tail，增量累计 token；context/duration 采用「最后一条胜出」语义。

**副作用评估**：

| 项 | 评估 |
|---|---|
| **语义复杂度（主要风险）** | Claude 聚合不是简单累加：`tokenSinceMs` 做当前 turn 隔离、context 取「最后一条 sample」、speed 按 user→assistant 配对、compact_boundary 单独处理。增量模式必须逐一迁移这些语义，**每一条都是 bug 温床** |
| 跨 turn 重置 | 需在 turn 边界（user 消息 / queue-operation）重置增量基线与 lastOffset |
| 与既有全量函数共存 | `refreshMetricsForChat`、`getCachedClaudeAggregate` 仍走全量，两条路径必须结果一致，需对拍测试 |
| 收益 | 有推进时也只读增量，流式期间主进程阻塞从 O(文件) 降到 O(新增行) |
| 正确性风险 | **中高**。建议单独评审、单独合入，且与 A1 解耦 |

**改动文件**：`claudeMetrics.js`（新增增量聚合 + 内存态）、`claudeAgent.js`（poller 传入增量态）。**风险最高，不建议作为 P1。**

### 3.3 方案 A3：poller 走带 turn 隔离的后台聚合缓存（替代 A2 的低风险选项，P2）

**做法**：对齐 CodeX `getCodexSessionMetricsByFile`（codexAgent.js:1273）——poller 改为**缓存优先**：

- cache 命中（文件未变）→ 直接返回已聚合结果。
- cache miss → **本秒跳过**，后台 `setImmediate` 异步聚合后写回缓存，下一秒生效。

**⚠️ 关键副作用（必须先决策）——turn 隔离语义**：

现有 poller 用 `tokenSinceMs: pollStart` 只统计**当前 turn**的 token（emit `scope: 'turn-live'`）。而 `_claudeAggregateCache` 是全量聚合。**若直接换缓存，状态栏 token 会从「当前轮次」变成「整个 session 累计」**——显示语义变了。

因此 A3 的聚合器**必须带 tokenSinceMs 入参**（或在 emit 前做差减），保证语义不变。这是 A3 与 CodeX 实现最大的差异点。

**副作用评估**：

| 项 | 评估 |
|---|---|
| 状态栏实时性 | 数字最多延迟 1 秒（miss 当秒跳过）——现有状态栏本就每秒刷新，感知不到 |
| 状态栏清零风险 | 需保证 poll 返回 null 时 `onMetricsUpdate` 不把 metricsData 清零（现有 merge 逻辑不会清零，但需回归验证） |
| turn 语义 | **必须保留** tokenSinceMs 隔离（见上），否则状态栏数字变全量累计 |
| 与 refreshMetricsForChat 共存 | 聚合缓存已存在，A3 只是让 poller 复用，无新增全局状态 |
| 正确性风险 | 中（主要来自 turn 语义），低于 A2 |

**改动文件**：`claudeMetrics.js`（聚合器支持 tokenSinceMs / poller 改缓存优先）、`claudeAgent.js`（poller 调用方式）。**如果 P1 后仍卡，优先做 A3 而非 A2。**

### 3.4 方案 B1：渲染进程 metrics 去重（推荐，P1）

**做法**：给 `useAgentMetricsController({ mergeMetrics, areMetricsEquivalent })` 传入 `areMetricsEquivalent`，使 `applyMetricsToTab` 在字段无变化时**不替换 `tab.metrics` 新对象**（useAgentMetricsController.js:174-181 已有该钩子，ClaudeCode 当前未传）。

**副作用评估**：

| 项 | 评估 |
|---|---|
| 比较函数正确性 | 需覆盖 `createDefaultAgentMetrics()` 全部字段；漏比较 → 该字段不刷新；误比较 → 每秒仍替换。建议字段级浅比较 |
| 受影响范围 | 仅 `tab.metrics` 引用替换频率降低，metricsData 的 mutate 仍在（B2 处理） |
| 正确性风险 | 低 |

### 3.5 方案 B2：思考期 token 数字 snap（推荐，P1）

**做法**：`StatusBarMetrics.vue:137-139` 的 `useAnimatedNumber` 调用把 `{ snap: !thinking }` 改为思考期也 `snap: true`（即 `{ snap: true }`），关闭响应期间的数字 rAF 动画。

**副作用评估**：

| 项 | 评估 |
|---|---|
| 视觉效果 | token 数字从「平滑增长」变「每秒跳变」——**这是唯一可见变化**。需产品确认可接受 |
| 卡顿收益 | 直接消除渲染进程整个响应期间 60fps 的 rAF 重渲染 |
| 非思考期 | 非响应期保持原动画（数值回退、reset 等逻辑不变） |
| 正确性风险 | 极低 |

### 3.6 方案 C：轮询间隔 1s → 2~3s（过渡，可选）

**副作用**：状态栏 token/duration 动态感下降（视觉变化）；git 30s 缓存不受影响；不解决「有新增时」的单次全量读阻塞，仅降低频率。**适合作为 P1 落地前的临时缓解，不建议作为长期方案。**

---

## 3.7 实施记录（P1 已合入，2026-08-02）

### A1 — `claudeAgent.js` poller transcript 推进检查

- `claudeAgent.js:3217` 新增 `pollerTranscriptStat` 基线（`null` = 未建立）。
- poll 前 `fs.statSync` 对比 `{ size, mtimeMs }`（对齐 CodeX `didCodexTranscriptAdvance`）：
  - **无推进** → `perfCount('claude-metrics.poll-transcript-idle')` 后 return，跳过 JSONL 全量读取与 metrics IPC。
  - **有推进 / 基线未建立 / stat 失败** → 维持原逻辑完整 poll。
- `mainPerfProbe` import 补充 `perfCount`。
- 无推进时状态栏时长仍走渲染进程自己的 `liveDurationMs` 定时器，不受影响；git 走 30s 缓存、usage 走 180s 缓存，无推进时不刷新（响应无进展，可接受，下次推进即恢复）。

### B1 — `claudeCode/utils/claudeMetricsMerge.mjs` + `claudeCode/index.vue`

- 新增 `areClaudeMetricsEquivalent`（字段级比较，覆盖 `createDefaultAgentMetrics` 全部渲染字段 + usageApi 字段；`0` 与缺失视为等效，兼容思考期无 token 样本时字段被 `mergeAgentRuntimeMetrics` 删除）。
- `claudeCode/index.vue` 的 `useAgentMetricsController` 传入 `areMetricsEquivalent` → `applyMetricsToTab` 在字段无变化时不再替换 `tab.metrics` 新对象。
- 单测：`tests/claude-metrics-merge.test.mjs`（8 例，含 0 vs 缺失、usageApi、非渲染字段不触发）。

### 验证

- `npm run build` ✅
- `node --check claudeAgent.js / claudeMetrics.js` ✅
- metrics 相关测试子集（agent-metrics-controller / claude-metrics-merge / metrics-dedup-helper）✅ 19 例通过

### 待实测（人工验收）

见 §4.3 手工验收表。重点观察：主进程探针 `claude-metrics.readJsonlLines` 在「无新增内容」期间是否归零；响应中打字是否仍卡。

---

## 3.8 实施记录（A2 已合入，2026-12-07）

> 起因升级：2026-12 排查「长会话用着用着所有会话同时断开」，根因是主进程把转录整份读入并常驻
> （`claudeMetrics` 的 `jsonlLineCache`、`homeMetrics` 的 `_lineCache`）。481 MB 的会话把 V8 堆撑到
> 4 GB 上限后主进程瞬间退出。A2 从「降低轮询负载」升级为「主进程永不整份读取转录」。
> 长期契约见 `docs/token-metrics-contract.md` §8。

### 做法

- 新增 `shared/jsonlScan.js`：按字节范围分块读取、逐行回调（默认 4 MB 一块，异步版每块让出事件循环）。
- `claudeMetrics.js`：删掉整份行缓存，每个文件只保留一个小状态（读到的位置 + 累加器，不存任何行）。
  - 本轮指标：从末尾往前找到最后一条真实用户消息，从那里读到末尾；之后只喂新增字节。
  - 运行中（`tokenSinceMs`）：往前找到最后一条早于本次运行的请求，只回放它之后的区域。
  - 回看上一条上下文样本 / 上一条请求上限 64 MB；cwd 只读尾部 256 KB。
- `homeMetrics.js`：删掉行缓存，只保留按日小计。Claude 从末尾往前读到时间窗之外；Codex 首次流式读一遍，之后增量。
- `claudeAgent.js` 的完整性检查、`codexAgent.js` 的会话指标改为流式读取。

### 验证

- 差分测试把改动前的整份解析算法内嵌为基准，数字逐字段相同：
  `tests/claude-transcript-tail-scan.test.cjs`、`tests/home-metrics-tail-scan.test.cjs`、
  `tests/claude-agent-done-payload.test.cjs`（完整性）、`tests/agent-shared-jsonl-scan.test.cjs`（扫描原语）。
  已知且可接受的几处差异见 `docs/token-metrics-contract.md` §8.5。
- 真实 E2E（`tests/e2e/repro-claude-transcript-tail-scan.cjs`）：隔离 HOME 里造合成转录，真实应用 + 真实
  Claude Code CLI `--resume` 续跑，API 指向本地假端点；主进程私有内存由独立 PowerShell 进程每秒采样。

| 转录大小 | 构建 | 首页「今日 / 30 天」耗时 | 主进程私有内存（首页统计后 → 打开大会话 + 续跑期间峰值） | 驱动调用最大耗时 | 数字 |
| --- | --- | --- | --- | --- | --- |
| 100 MB | beta.52 打包版（改动前） | 257 ms / 238 ms | 651 MB → 867 MB | 501 ms | 与基准相同 |
| 100 MB | 改动后 | 2 ms / 4 ms | 154 MB → 154 MB | 76 ms | 与基准相同 |
| 200 MB | 改动后 | 3 ms / 2 ms | 164 MB → 164 MB | 58 ms | 与基准相同 |

- 打开大会话取到本轮指标：改动前后都在 110 ms 内返回（改动前是因为首页统计已经把整份文件读进内存了）；
  改动后 86–101 ms。续跑一轮约 10 秒，运行中的指标推送与结束后的本轮数字均与基准相同。

### 探针变化

`claude-metrics.readJsonlLines` 探针随整份读取一起删除；`claude-metrics.getTokenMetrics` /
`getSpeedMetrics` / `pollMetrics` 仍然保留（`MCPF_PERF=1` 时输出）。

---

## 4. 验证与验收

### 4.1 自动化

- `npm test` + `npm run build` 全量回归。
- 若做 A2/A3：新增聚合对拍测试——**全量聚合 vs 增量/缓存聚合**结果一致（对同一份 JSONL fixture）。
- 若做 B1：`areMetricsEquivalent` 单测（字段变化矩阵）。

### 4.2 主进程探针（已有埋点）

改前/改后对比主进程 perf：

- `claude-metrics.pollMetrics` / `claude-metrics.readJsonlLines` / `claude-metrics.getTokenMetrics` / `claude-metrics.getSpeedMetrics`（claudeMetrics.js 已有 `perfStartIpc`）。
- 重点看 **`readJsonlLines` 的 fileSizeKB 与耗时** 在流式期间是否归零/降到尾部规模。

### 4.3 手工验收

| 场景 | 预期 |
|---|---|
| 响应中（有流式内容）打字 | 不再卡顿 |
| 响应中（思考/等待，无新增内容）打字 | 不再卡顿 |
| 状态栏 token/时长/context | 数字仍每秒更新，语义不变（当前 turn 累计） |
| git 分支/改动数 | 刷新行为与改动前一致 |
| compact 边界上下文 | 状态栏 context 快照不丢 |

---

## 5. 明确不做的（独立问题，另立专题）

以下问题存在但**不是本次「没新增也卡」的原因**，且改动都有独立副作用，本次不碰：

- **ClaudeCode ToolBash 懒挂载**（对齐 CodeX T176）——大输出首次挂载时 DOM 卡顿，属于「有新增内容时」的渲染问题；不影响「无新增也卡」。
- **smooth scroll / v-html 节流**——基线长存问题，与本次症状无关。
- **saveHistory**——已确认流式期间 `messages: []` 不序列化消息，不是持续负载源。

---

## 6. 回滚策略

每个方案独立小改动、独立 revert：

- A1：删除 stat 对比提前返回，恢复无条件 poll。
- A3/A2：poller 恢复直接调用 `getTokenMetrics`/`getSpeedMetrics`。
- B1：去掉 `areMetricsEquivalent` 入参（恢复每秒替换）。
- B2：`snap` 改回 `!thinking`。
- C：间隔改回 1000。

均无持久化状态或格式变更，回滚零残留。
