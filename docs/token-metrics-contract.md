# Token Metrics Contract

> Last updated: 2026-12-22
> Purpose: 以严格的数据契约保护各 Provider 已稳定的 token 计算方式，同时统一表示层。覆盖 Claude Code、Codex、WorkBuddy、Antigravity 及后续 Provider。
> 多 Agent 架构与迁移门禁：`docs/codehub/architecture.md`、`docs/codehub/migration-plan.md`。

## 1. Decision

Token metrics must be contract-driven. UI code must not interpret provider raw usage directly.**统一表示层不等于统一各家的计算公式。**

Canonical pipeline:

```text
provider raw event/jsonl
  -> provider metrics translator（Provider 专属翻译层）
  -> canonical MetricSample
  -> turn/session/home state owner
  -> presentation snapshot（公共表示层快照）
  -> StatusBar / TokenMetaRow / History / Home
```

Allowed responsibilities:

| Layer | Responsibility | Forbidden |
| --- | --- | --- |
| Provider translator | 理解本 Provider 原始字段、单轮/累计、delta/snapshot、final、context 与时间语义 | 把其他 Provider 的公式套过来；把 session 累计冒充当前 turn |
| Canonical normalizer | 将翻译结果约束为标准 `MetricSample` 的字段、scope、ownership 和可用性 | 知道 Vue 组件状态；重新解释 Provider 原始字段 |
| State owner（TurnStore 或已登记等价路径） | 维护 current/final/session-context、去重、恢复与路由 | 让 final/live/session 值互相覆盖；让旧请求写入新 turn |
| Presentation | 消费标准快照，负责格式化、状态和真实样本间动画 | 解析 provider usage 或新增各家的 token 公式 |

现有 Claude Code / Codex 的翻译和状态语义是兼容基线。WorkBuddy / Antigravity 只新增各自翻译 adapter，不改变前两家的计算结果。公共化先发生在标准样本和表示层，不重写稳定 transport 或公式。

## 2. Public UI Semantics

| UI field | Meaning |
| --- | --- |
| `in` | Current turn billable input side: regular input + cache creation; excludes cache read |
| `out` | Current turn assistant output tokens |
| `cache` | Current turn cache read tokens |
| `context` | Current session context occupancy; independent from `in/out/cache` |
| `duration` | Current/final turn elapsed time (`durationMs`), formatted as `⏱ 9.0s` / `⏱ 1m 23s` |
| `completedAt` | Final turn real completion epoch ms; rendered in `TokenMetaRow` as local `🕘 HH:mm` (cross-day `MM-DD HH:mm`, tooltip `YYYY-MM-DD HH:mm:ss`); omitted if absent or invalid (`< 2000-01-01`, never fabricated from scan time) |

Consumer boundaries:

| Consumer | Reads | Must not read |
| --- | --- | --- |
| StatusBarMetrics | Current turn live/final snapshot + session context | Session cumulative totals as current turn; transcript/session aggregate token totals |
| TokenMetaRow | Final turn snapshot | Live samples after finalization |
| Compact icon | Session context snapshot | Current turn `in/out/cache` |
| History/Home aggregate | Historical final snapshots / provider aggregate | Current live StatusBar state |
| Panel state | Session UI state such as model/context/git/draft | Persisted current-turn `in/out/cache/duration/cost/completedAt` |

Clarification:
- `StatusBarMetrics` and `TokenMetaRow` are not the same UI, and they must not be forced to show the same thing at the same time.
- They do share the same normalized snapshot contract and turn ownership rules.
- The difference is consumer scope:
  - `TokenMetaRow` renders one finalized snapshot for one completed assistant turn.
  - `StatusBarMetrics` renders the active session's current live snapshot while running, and the latest finalized snapshot for that same session when idle.
- "Shared source" means shared normalized snapshot family, not shared renderer state and not identical display semantics.
- Starting a new turn may carry forward only the same session's last confirmed `context/contextWindow`. It must not carry forward previous-turn `in/out/cache/duration/completedAt`.

## 3. Provider Source Semantics

### ClaudeCode

| Source | Semantics | StatusBar use |
| --- | --- | --- |
| SDK `assistant.message.usage` | Real live request usage if SDK emits it | Allowed through adapter/normalizer; current-turn `in/out/cache` may accumulate samples, context may use the latest single-sample estimate |
| SDK `result.usage` | Final turn-consumption usage | Allowed as final sample for `in/out/cache/duration/cost` |
| SDK `query.getContextUsage()` | Official current context-window snapshot | Not used for automatic sampling: local validation showed it can block around 60s before init and fail after assistant/result on the current transport |
| JSONL assistant usage | Transcript request sample for turn `in/out/cache`; latest single sample can estimate context | Allowed only after boundary guard |
| compact boundary | Confirmed transcript context fallback | Context only |
| system context_usage | Legacy/defensive transcript parser branch; not observed as a reliable ClaudeCode source in current samples | Context only if present |

Rules:
- Claude assistant/message `usage` has two different consumers:
  - Current-turn consumption: accumulate request samples within the same user turn for `in/out/cache`, because tool-heavy turns can produce multiple real usage records.
  - Current context estimate: use only the latest single assistant/message usage sample, computed as `inputTokens + cacheReadTokens + outputTokens`; never sum multiple samples for context.
- Claude assistant/result `usage` normalizes current-turn tokens as `in = input_tokens + cache_creation_input_tokens`, `cache = cache_read_input_tokens`, `out = output_tokens`; it must not emit context because result usage may be current-turn accumulated consumption, not a single request context snapshot.
- Claude transcript restore must identify user-turn boundaries. Without an explicit `tokenSinceMs`, JSONL metrics may summarize only the latest user turn for StatusBar; they must never sum the whole transcript as current-turn `in/out/cache`.
- Claude history/footer restore must aggregate all assistant usage samples inside the same user turn and attach the final `_turnTokens` (including real transcript `durationMs` and `completedAt` from `entry.timestamp` when present; omitted when absent) to the last renderable assistant message in that turn. Tool-result-only `user` entries are not new turn boundaries.
- Live Claude `result` finalization records `completedAt = Date.now()` and falls back `durationMs` to `completedAt - sessionRun.startedAt` when `result.duration_ms` is absent; `TurnStore.buildFinalSnapshot` forwards `completedAt` to the final snapshot.
- Claude context may also update from explicit context samples. Current reliable transcript source is `compact_boundary`; the legacy `system context_usage` branch is accepted only if the provider emits it. SDK `query.getContextUsage()` must stay manual/diagnostic until proven non-blocking in the app runtime.
- Context samples carry `contextSampleAt`, the provider event timestamp. TurnStore uses it to reject delayed pre-compaction samples and to allow real post-compaction usage to resume growth after a `compact_boundary` reset. Arrival order alone is not authoritative because the 1s JSONL poll can finish after a newer SDK event.
- `compact_boundary` must enter TurnStore through the main-process adapter. Renderer stream handlers may render the compact message, but must not maintain a second context value or update whichever tab happens to be active.
- `result.usage` must not be used as context. If `result.usage` is missing token fields, finalization must preserve the live/request aggregate instead of replacing it with zeros.
- Do not call `query.getContextUsage()` from 1s polling or live usage events. It is a control request over the active CLI transport, not a cheap metric getter in the current integration.
- If no valid live SDK/JSONL usage exists before turn end, UI must not fake token growth.

### CodeX

| Source | Semantics | StatusBar use |
| --- | --- | --- |
| `token_count.last_token_usage` | Last model-request usage sample | Fallback only when turn-start totals are unavailable |
| `token_count.total_token_usage` | Session cumulative total | Never direct; delta only when start totals are known |
| `turn.completed.usage` | Final fallback; may be empty/unstable | Allowed only through adapter/normalizer |
| `model_context_window` / context fields | Context capacity/occupancy | Context only |

Rules:
- If `total_token_usage` and turn-start totals exist, current-turn `in/out/cache` must use `total_token_usage - turnStartTotals`. This covers multi-request/tool-heavy turns and naturally deduplicates repeated `token_count` rows.
- If turn-start totals are unavailable, `last_token_usage` may be used only as a degraded latest-request fallback. A zero field is valid.
- `last_token_usage.cached_input_tokens = 0` must not fallback to `total_token_usage.cached_input_tokens`.
- `total_token_usage` must never be displayed directly as current-turn tokens.
- `turn.completed.usage` must not be treated as per-turn final when it looks session-cumulative and no current-turn live authority exists. In that case, degrade conservatively instead of fabricating precise turn tokens.
- Running StatusBar queries must not fall back to historical JSONL final turns. During `thinking=true`, CodeX token fields may come only from a fresh current-turn TurnStore snapshot; JSONL/session aggregate may supplement context only.
- Live CodeX terminal finalization (`turn.completed` / `turn.failed` / `task_complete`) records real `completedAt` and `durationMs` (falling back to elapsed run duration when absent). History restore (`readSessionFileRange`) derives per-turn `durationMs` and `completedAt` strictly from rollout timestamps (`task_started` / `user_message` → `task_complete` / assistant message timestamp); turns without valid timestamps omit them.

### WorkBuddy

| Source | Semantics | Presentation use |
| --- | --- | --- |
| `system/usage_update` 的 `_meta['codebuddy.ai/turnUsage']` | CLI 的 turn usage 更新，包含 `kind` 与 `total.usage`；由 CodeBuddy stream transformer 读取 | 翻译成当前 turn 样本，保留 live/final 边界 |
| `result.usage` | 会话累计量：续聊（`-r`）轮次里是之前各轮加本轮，不是本轮值（E.3；阶段 3 三轮实测 `phase3-turn2/3`：51776 / 77793 = 各轮之和）；`kind:'final'` 由主进程补充 | final 样本在 `result` 事件到达时产出，但四个用量字段取本轮最后一条 `usage_update`（本轮值），不取 `result.usage` 的累计量（提交 `3c8a065`）；本轮一次 `usage_update` 都没出现过时才沿用 `result.usage` |
| transcript assistant usage / Home reader | 历史和首页聚合来源 | 不得直接冒充正在运行的当前 turn |

Rules:
- 原始字段只在 `codebuddy/streamTransform.js` 等主进程翻译模块解释：`input_tokens`、`output_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`。
- `usage_update` 与 `result` 是不同来源，必须按当前实现的样本边界去重和收尾；不能把每次更新都累加为新的 turn。
- WorkBuddy 的进程退出码不能表达 metrics final；final 以真实 `result` 事件为准，但它的值是本轮最后一条 `usage_update` 的 `total.usage`，不是 `result.usage`（后者是会话累计量，提交 `3c8a065`）。
- 首页/历史聚合与当前 turn 表示分开，具体实现对齐 `tests/codebuddy-*` 和 Home fixtures。
- 2026-12-19（E.16，提交 `e28b544`）：有 `duration_ms` 时 WorkBuddy 的 `final` 样本与 `AGENT_METRICS` 补 `durationMs`（终值样本 15 处、页脚派生 golden 同步重录，原为 0，是有意变化）；上下文窗口字段（`modelUsage[model].contextWindow`）尚未由主进程转发，状态栏上下文环仍不显示（无数据不显示，见 migration-plan 附录 B）。
- 2026-12-22：WorkBuddy 实时 `final` 样本在 `result` 到达时记录真实 `completedAt`（`Date.now()`）并在 `result.duration_ms` 缺失时用 `completedAt - run.startTime` 兜底 `durationMs`；历史恢复（`codebuddy/historyReader.js`）在主进程按轮聚合 `readCodebuddyAssistantUsage` 与真实行 `timestamp`（跳过缺失或 `< 2000-01-01` 的合成时间戳），随归一事件下发 `_turnTokens`，渲染端不解析原始 usage。

### Antigravity

| Source | Semantics | Presentation use |
| --- | --- | --- |
| ACP `session/prompt.result.usage` | 当前 prompt 的最终 ACP usage | `prompt_result` / `turn-final` |
| `usage_update._meta.antigravity.turnUsage` | ACP turn usage 快照 | `usage_update` / `turn-final`，与 prompt result 按既有 merge 规则处理 |
| `usage_update.used/size` | 当前上下文占用和窗口 | context 样本；没有 turnUsage 时可为 live context |
| headless step / `PLANNER_RESPONSE` usage | 与 ACP 字段不同的 headless/transcript 请求口径；最后一步请求亦可还原空闲历史会话的 `contextUsed` | 只能走主进程 headless/transcript 翻译路径、历史水合 `meta.metricsSnapshot` 和 Home 聚合 |

Rules:
- ACP：`inputTokens = 原始 inputTokens + cachedWriteTokens`，`outputTokens` 为输出，`cachedReadTokens` 为 cache read；`calculatedTotalTokens` 按现有 ACP 公式保留。
- Headless/transcript 使用另一套原始字段和 total 公式，不能与 ACP `totalTokens` 混算。
- `usage_update` 的历史 replay 不得覆盖当前 turn；只有当前会话、当前所有权的样本能进入表示层。
- `used/size` 表达 context，不等同于当前 turn 的 `in/out/cache`。
- 实现依据为 `antigravity/usageNormalizer.js`、`acpSessionTransform.js` 与对应 fixtures，后续修改必须保持这些 golden cases。
- 2026-12-22：Antigravity 实时回合结束时由 `antigravityAgent.js` 采集真实 `completedAt` 与 `durationMs`（`completedAt - run.startedAt`），既随 `transformer.complete(result, { sessionId, durationMs, completedAt })` 写入 `prompt_result`，也经 `source: 'turn-duration'`（`scope: 'turn-final'`）广播；`antigravityMetricsAdapter.finalSource` 对该来源返回 `'final-merge'`，页脚合并更新 `durationMs`/`completedAt` 而不擦除 `usage_update` 已落盘的 token 用量。历史恢复由 `antigravity/historyReader.js` 在主进程按轮聚合 `PLANNER_RESPONSE` 用量与真实 `created_at` 时间戳生成 `_turnTokens`，缺失时间戳时不伪造。
- 2026-12-22（会话容量水合与窗口兜底）：`antigravity/usageNormalizer.js` 提供 `getAntigravityContextWindowForModel(model)`（原生 `gemini-*` 与反代桥接 `claude-{opus,sonnet}-5-5*` 返回 `1048576`，未知型号返回 `0` 不编造），`emitMetrics` 在 `prompt_result` / `turn-duration` 等未携带 `contextSize` 的主进程指标事件上按 `run.model` 补齐 `contextSize`；`GET_SESSION`（官方 `transcript_full.jsonl` 经 `historyReader.js` 取最后一条有效 `PLANNER_RESPONSE` 的 `inputTokens + cacheReadTokens + outputTokens` 为 `contextUsed`，以及 `conversation_log` 回退取尾部 `type: 'metrics'`）统一产出主进程已归一的 `meta.metricsSnapshot`，由 `CliAgentPanelShell.vue` 在会话空闲时经 `profile.metrics.adapter.project` 水合到 `tab.metrics`。

### 所有 Provider 的公共可用性规则

- 字段缺失表示 unknown，不自动等于真实 0；现有公式中合法的显式 0 必须保留。
- cost、context、cache 等不支持或不可用时可以隐藏/显示未知，不能编造精确值。
- `MetricSample` 至少携带 `provider/source/scope/sessionId`，有 turn 时必须带 turn ownership；需要时间或累计差分时还要带 Provider 时间戳/序列依据。
- 表示层只能看到归一字段和可用性，不得读取 `_meta`、原始 snake_case token 或 Provider 专属 total 字段。

## 4. 实施与迁移记录

以下 Phase 0–3 是最初治理 Metrics 的历史顺序，不是当前多 Agent 迁移排期；当前实施顺序以 `docs/codehub/migration-plan.md` 为准。已稳定的公式和 fixtures 继续作为兼容基线。

### Phase 0: Stop The Bleeding

Goal: fix known clearly wrong values without changing UI behavior.

- Fix CodeX total/last mixing that displayed session cumulative cache as current-turn cache.
- Add regression fixture for `last_token_usage.cached_input_tokens = 0` with huge `total_token_usage.cached_input_tokens`.
- Keep dynamic animation unchanged until data correctness is stable.

### Phase 1: Data-Layer Contract Guards

Goal: make invalid source/consumer combinations hard to express.

Status: started. TurnStore now accepts an explicit `scope` (`turn-live`, `turn-final`, `session-context`, `session-total`). Session context/total samples are stripped of turn token fields before they can update live snapshots.
Claude history restore is now also part of this boundary: the main process annotates transcript assistant entries with normalized `_turnTokens`, and the renderer consumes that payload only. Renderer-side raw `message.usage` formulas are forbidden.

- Introduce or formalize `MetricSample` fields:
  - `scope`: `turn-live` / `turn-final` / `session-context` / `session-total`
  - `source`: provider source name
  - `provider`: `claude` / `codex`
  - `contextSampleAt`: provider event timestamp used only for context ordering
- TurnStore should accept current-turn tokens only from `turn-live` or `turn-final` samples.
- Session context updates must not carry `in/out/cache`.
- Frontend metrics updates must consume snapshots, not raw usage.
- Session/file aggregate helpers may provide `contextUsage/contextWindow`, but they must not feed StatusBar `inputTokens/outputTokens/cacheReadTokens`.

### Phase 2: Golden Fixtures

Goal: validate real provider transcripts before UI validation.

Add fixtures for:
- Claude normal turn.
- Claude tool-heavy turn.
- Claude compact boundary then continuing assistant usage.
- Claude third-party provider with high cache read.
- CodeX long session with huge totals and zero last cache.
- CodeX first turn with no cache.
- CodeX repeated token_count events.

Expected outputs must separate:

```js
{
  statusBarLive: { inputTokens, outputTokens, cacheReadTokens, contextUsage },
  finalTurn: { inputTokens, outputTokens, cacheReadTokens, durationMs },
  context: { contextUsage, contextWindow }
}
```

### Phase 3: UI And Animation

Goal: restore dynamic display only after contract correctness.

- StatusBar can animate only between real increasing samples.
- If a provider emits no intermediate usage, StatusBar shows time/context during run and final tokens after result.
- No fake token growth, no reuse of previous turn tokens.
- Dynamic display does not mean continuous growth. Stepwise jumps are acceptable when provider samples are sparse.
- ClaudeCode and CodeX have different live sample ceilings: CodeX can usually advance on `token_count`; ClaudeCode can advance only when SDK `assistant.message.usage` or isolated current-turn JSONL usage exists before final result.
- Next implementation step is consumer convergence, not visual interpolation: ClaudeCode runtime metrics should route by `sessionId` like CodeX, instead of depending on `activeTab` during live updates.

## 5. Live Sample Diagnostics

Use this only for debugging why StatusBar live tokens do or do not move.

- Recommended: enable diagnostics from the app System Settings toggle. This also enables `diagnostics.tokenMetricsDebug` automatically.
- Manual fallback: set `diagnostics.tokenMetricsDebug = true` in `app-settings.json`.
- Run the app in `dev`, reproduce one ClaudeCode turn or one CodeX turn, then inspect `token-metrics-diagnostics.log`.
- Each completed turn now writes one `turn-sample-summary` line.

Interpretation:

- `codex.tokenCount > 0` but live UI still does not move: the problem is in our routing/render path, not in provider sample availability.
- `claude.sdkLive = 0` and `claude.jsonlPoll = 0`: that turn had no real live token sample before final result; UI should not fabricate growth.
- `jsonlPoll > 0` but `sawLiveTurnTokens = false`: transcript polling saw session activity/context, but not isolated current-turn token growth.

## 6. Acceptance Criteria

- CodeX long sessions never show session cumulative totals as current-turn `in/cache`.
- Claude compact context never pollutes current-turn tokens.
- Claude context resets to `compact_boundary.postTokens`, rejects delayed pre-compact samples, and then accepts newer post-compact usage growth.
- StatusBar and TokenMetaRow share the same final snapshot contract for completed turns, but remain different consumers.
- Refreshing a session does not convert historical aggregate into current turn metrics.
- Starting a new CodeX turn does not briefly revive the previous turn's `in/out/cache` while waiting for the first live sample.
- Dynamic token growth appears only when real live samples exist.

## 6.1 Dirty State Audit

When metrics look unstable, check these in order before changing provider formulas:

1. `panel state`
   - Must not persist current-turn fields: `inputTokens/outputTokens/cacheReadTokens/cacheCreationTokens/durationMs/costUsd/completedAt`.
   - Allowed only: model, git, context snapshot, draft, session UI state.
2. `TurnStore current/final`
   - `session-context` samples may update only `context/duration`.
   - Context-only snapshots must not win over a real final turn snapshot.
3. `history/jsonl restore`
   - Footer/history must come from finalized `_turnTokens` or finalized snapshot reconstruction.
   - Session aggregate helpers must not be treated as current-turn tokens.
4. `renderer tab.metrics`
   - Repeated identical payloads should not rewrite state.
   - Idle tab restore must not trigger perpetual refresh loops.
5. `main-process pollers`
   - A run-scoped poller must stop once `streamClosed`, `doneSent`, or `resultReceived` is true.
   - Same `sessionId` must not keep more than one active poller.

## 6.2 Performance Guardrails

- `1s` polling is acceptable only for active runs or bounded done-retry windows.
- Idle sessions may query once on switch/restore/history load, but must not keep polling forever.
- If diagnostics show repeated `jsonl-poll` rows for the same idle `sessionId`, treat it as a lifecycle bug, not a rendering issue.

## 6.3 Renderer Convergence Gap

Current status:

- Main-process semantics are mostly converged: `normalizer -> TurnStore -> snapshot`.
- Renderer semantics are not fully converged yet, especially on first hydrate and live routing.
- 2026-12-19（E.16）：Claude Code 与 Codex 面板已切到公共壳 `CliAgentPanelShell`，状态栏 golden 通过（只更新 `panel` 元数据为 `CliAgentPanelShell.vue`，steps 未变）；语义差异仍以 E.15 / E.16 记录的既定口径为准。

Known gap:

- ClaudeCode still has renderer paths that depend on `activeTab` timing more directly than CodeX.
- This can produce a split where history/footer is already correct, but the first `StatusBarMetrics` render for that session is empty until the user clicks the session again.

Required direction:

- ClaudeCode and CodeX renderer layers should both consume metrics by stable `sessionId/chatKey` ownership, not by incidental active-tab timing.
- First entry into a historical session must render the latest final snapshot without requiring a second manual click.
- Renderer convergence is a remaining architecture task, not an optional polish item.

Renderer acceptance:
- For one completed turn, that turn's `TokenMetaRow` shows that turn's own finalized snapshot only.
- For the active session, `StatusBarMetrics` shows:
  - running turn: current live snapshot for that turn
  - idle session after completion: latest finalized snapshot for that session
  - after refresh/reopen: reconstructed latest finalized snapshot for that session, not stale panel state and not session aggregate totals
- Refresh must not produce any of these split-brain states:
  - footer populated but StatusBar empty
  - footer correct but StatusBar showing panel-state leftovers
  - compact/context icon correct while StatusBar `in/out/cache` comes from session totals
- Starting a new turn must preserve the same session's last confirmed `context` until a stronger current-session context sample arrives; it must not briefly reset to a default placeholder.

Non-goals:
- Do not make `StatusBarMetrics` render every historical turn at once.
- Do not let `TokenMetaRow` subscribe to live token samples after the turn is finalized.

## 7. Incident Review: Persisted Panel Metrics

2026-06-27 root cause from the `token消耗展示` production session:

- The provider/TurnStore path was not the only StatusBar source.
- CodeX panel state had persisted dirty `tab.metrics` values such as huge `inputTokens` and `cacheReadTokens`.
- On reload, renderer restored those values before query/JSONL/TurnStore could replace them.
- Message footer looked correct because it consumed JSONL `_turnTokens`; bottom StatusBar looked wrong because it consumed restored panel state.
- Existing tests covered provider samples, TurnStore, JSONL fallback, and final turn snapshots, but did not cover dirty persisted renderer state.

Permanent contract:

- Panel state may persist session UI fields: model, effort, context snapshot, git snapshot, draft, active chat/project, registry mapping.
- Panel state must not persist current-turn token/cost/timing fields:
  - `inputTokens`
  - `outputTokens`
  - `cacheReadTokens`
  - `cacheCreationTokens`
  - `durationMs`
  - `costUsd`
  - `completedAt`
- Restore code must sanitize legacy panel state before assigning `tab.metrics`.
- Persist code must strip those fields before writing panel state.

Regression coverage:

- `tests/persisted-metrics.test.mjs` verifies the shared persisted metrics sanitizer.
- `tests/claude-runtime-state.test.mjs` verifies Claude persisted metrics exclude current-turn token fields.
- `tests/codex-runtime-state.test.mjs` verifies CodeX persisted metrics exclude current-turn token fields.

Debug rule:

- If StatusBar and message footer disagree after refresh, first inspect panel state restore/persist paths before changing provider formulas.

## 8. Transcript Reading: Tail + Incremental

Added 2026-12 after the long-session incident. `claudeMetrics` and `homeMetrics` read every provider
transcript with `readFileSync` + `split('\n')` and kept the line arrays resident forever. With a
481 MB session the main-process heap reached the 4 GB V8 limit: the main process exited at once and
every session disconnected. The official CLI does not read its transcript this way; it was
MindCraft-specific.

### 8.1 Permanent contract

- Main-process code must not read a provider transcript whole into memory and must not keep
  transcript lines resident. All transcript reads go through `packages/agent/electron/shared/jsonlScan.js`
  (byte-range chunks, at most one 4 MB chunk in memory; `*Sync` variants run to completion, async
  variants yield to the event loop between chunks).
- User-visible numbers do not change. The Claude turn result, the running-turn result
  (`tokenSinceMs`) and the home per-day totals equal the previous whole-file parsing. The old
  algorithm is embedded as the reference in `tests/claude-transcript-tail-scan.test.cjs` and
  `tests/home-metrics-tail-scan.test.cjs`; keep them green when touching this area.
- Provider transcripts are append-only from MindCraft's point of view: never written, never
  repaired, no sidecar files.

### 8.2 What is read

| Consumer | First access | Later | Bounds |
| --- | --- | --- | --- |
| Claude turn metrics (`getTokenMetricsByFile`, default) | Backward from EOF to the last real user-turn boundary, then forward from there to EOF | New bytes only | Lookback for the previous context sample and the previous request: 64 MB |
| Claude running turn (`tokenSinceMs`) | Backward to the last request older than `tokenSinceMs - 5 s` (or zero-IO start from `state.lastAssistantUsageEndOffset` when warm), then replay that region | New bytes only (single-pass `syncRun` feeds both `_transcriptStates` and `_runAccumulators`; partial trailing lines update `size + mtimeMs` without advancing `offset`, preventing repeated partial-tail re-reads) | The run's rows plus a few seconds of margin |
| Claude speed (`getSpeedMetricsByFile`) | Shares the turn state | Shared | Current turn only |
| Claude cwd (`getLatestSessionCwdByFile`) | Last 256 KB, growing ×4 | Not cached | 4 MB |
| Claude integrity (`analyzeClaudeJsonlFileIntegrity`) | Backward pairing of `tool_use` / `tool_result`, stops at a `result` row | Not cached | 64 MB |
| Home Claude per-day (`getClaudeDateMap`) | Backward until a chunk has no request at or after the window start | New bytes; a larger window reads further back | Stops after 16 consecutive chunks without requests |
| Home Codex per-day (`getCodexDateMap`) | Whole rollout streamed once (deltas of cumulative totals need file order). Rollouts live at `~/.codex/sessions/YYYY/MM/DD/`, three levels down | New bytes only | None needed: streamed, nothing retained |
| Codex session/turn metrics (`getCodexSessionMetricsByFile`) | Head 20 lines for `session_meta`/`turn_context` + backward from EOF to the latest turn boundary (`user_message` + prior `token_count` baseline in TUI rollouts, or latest `token_count` stopping across `task_started` into the prior turn in `codex exec` rollouts), then forward to EOF | New bytes only from `state.offset` | Backward lookback: 64 MB max (8 MB cap when no `user_message` exists) |

Why the tail is enough:

- The StatusBar restore wants the latest user turn, so only rows after the last real user-turn
  boundary matter. Rows before it are needed only as fallback facts (previous context sample,
  previous request timestamp), read by bounded lookback.
- `tokenSinceMs` is taken before the CLI process is spawned, so every request of the run is written
  after the run's own boundary row. Assistant-row timestamps increase with file order, so the run's
  rows start right after the last request older than `tokenSinceMs - 5 s`.
- Claude transcript timestamps are ISO strings, so the old numeric-only speed algorithm always
  returned `null` on real transcripts; the StatusBar speed comes from the `pollMetrics` fallback.

Row filtering (`claude/transcriptRows.js`) uses `peekTopLevelType` (depth-1 JSON head key scan on
rows `> 1 KB`, reading `<= 512 B`) to skip multi-MB `api-request-blob` / non-metric rows in `O(1)`
even when payload strings contain `"type":"assistant"`, and is only allowed to over-parse, never to
skip a relevant row: a `user` row is skipped only when its content array starts with a
`tool_result` block, has no later `text` block, and has no numeric timestamp. Measured on 31 real
transcripts: no boundary or metric row was skipped.

### 8.3 Cache registration

| Owner | Key | Source of truth | Content | Invalidation | Limit |
| --- | --- | --- | --- | --- | --- |
| `claudeMetrics` `_transcriptStates` | Transcript path; signature `size + mtimeMs` | Provider transcript (append-only) | Per file: read offset, "current turn" accumulators, a few file-level facts. No rows | File shrinks, or size unchanged with a new mtime (truncated/replaced) → dropped and rebuilt; `clearClaudeMetricsCaches()`; missing file removed on next access | 500 files; the whole map is cleared above that |
| `claudeMetrics` `_runAccumulators` | Transcript path; one `tokenSinceMs` per run | Same | Replay offset + running-turn accumulator | Replaced when `tokenSinceMs` changes; read failure drops it | One per file |
| `homeMetrics` `_claudeDateStates` / `_codexDateStates` | Transcript path; signature `size + mtimeMs` | Same | Per-day totals + scanned range (Claude) or running accumulator (Codex). No rows | Same signature rule; whole map cleared above 2000 entries | 2000 files |
| `codexAgent` `_codexTranscriptStates` | Rollout transcript path; signature `size + mtimeMs` | Official `~/.codex/sessions` rollout JSONL (append-only) | Read `offset` + latest-turn/context scalar accumulator (`createCodexTranscriptMetricsAccumulator`). No rows | File shrinks, or size unchanged with a new mtime → dropped and rebuilt; `clearCodexJsonlCaches()`; missing file removed on next access | 500 files; whole map cleared above that |

Change policy: any new state derived from a transcript must be registered here with the same
columns, must store aggregates only, and must name its invalidation trigger.

### 8.4 Work map

| Priority | Path | Mode | Dedupe | Invalidation |
| --- | --- | --- | --- | --- |
| P0 | `pollMetrics` (1 s poller, running turn) | Async, yields per chunk | `_transcriptScans` / `_runScans` via `trackDedup(..., 0)` | Signature mismatch |
| P0 | `analyzeClaudeJsonlFileIntegrity` (done-payload reason) | Sync, tail only | Not needed (single pass) | Not cached |
| P1 | `getTokenMetrics` / `getSpeedMetrics` / `getLatestSessionCwd` (tab switch, restore, background aggregate) | Async, except the 256 KB cwd tail read | `_transcriptScans` | Signature mismatch |
| P2 | `getTodayStats` / `getTokenTrend` (home page) | Async | `_dateScans` | Signature mismatch, 30 s trend cache |
| P3 | `getCodexSessionMetricsByFile` (Codex session/turn aggregate) | Async tail + incremental byte-offset cursor | `_codexTranscriptScans` via `trackDedup(..., 0)` + `_metricsAggregateCache` (`mtimeMs+size`) | Signature mismatch / `clearCodexJsonlCaches()` |

Probes: `claude-metrics.getTokenMetrics` / `getSpeedMetrics` / `pollMetrics` `perfStartIpc` spans
remain and are still gated by `MCPF_PERF=1`. The `claude-metrics.readJsonlLines` probe was removed
together with the whole-file read.

### 8.5 Accepted differences from whole-file parsing

All of them are invisible or stale-by-construction; do not "fix" them by reading more:

- `compactBoundary*` in the default (restore) mode is `0` when the last compact boundary lies
  before the current turn. Only the running-turn poll uses these fields, and that mode is
  time-scoped, so it is unaffected.
- When the current turn has no context sample and the previous sample is more than 64 MB earlier,
  context is reported as `0` instead of the stale sample.
- The integrity check ignores dangling tool calls that are older than 64 MB (observed once in 31
  real transcripts: three 12-02 leftovers 157 MB before EOF of a 481 MB session).
- Home Claude per-day totals may include a few rows from the chunk where the backward scan stopped
  (rows older than the window); totals for dates inside the window are exact.

### 8.6 Coverage

- `tests/agent-shared-jsonl-scan.test.cjs`: chunked scan primitives (line boundaries, partial
  trailing lines, backward chunk start on a line boundary or inside a line, CRLF, multi-byte
  characters split across chunks, yielding, read accounting).
- `tests/claude-transcript-tail-scan.test.cjs`: seeded random transcripts (many boundary shapes,
  large `tool_result` rows, compact/context rows, unrelated rows, blank/broken rows, ISO and
  numeric timestamps, chunk sizes down to 29 bytes) versus the old algorithm; incremental appends
  with half-written lines; truncation and same-size replacement; concurrent callers share one scan;
  a 44 MB file reads 12 MB on first access with zero heap growth.
- `tests/home-metrics-tail-scan.test.cjs`: Claude window growth and incremental totals, Codex
  per-day totals with half-written lines and replacement, home "today" and trend equal the old
  implementation, old files are not read whole.
- `tests/claude-agent-done-payload.test.cjs`: integrity pairing across chunks, including `result`
  rows and out-of-order rows, equals whole-file parsing.
- `tests/cc-codex-multisession-perf.test.mjs`: `peekTopLevelType` `api-request-blob` fast skip,
  Claude partial-line single read (no 8× re-read loop) and single-pass `O(delta)` `tokenSinceMs`
  poll, `O(N)` multi-chunk tail page assembly, Codex `exec`/`ordinal` `O(tail)` + `O(delta)`
  transcript cursor and `compacted`/`item_completed` history skip.
- `tests/e2e/repro-claude-transcript-tail-scan.cjs` (manual, real app + real Claude Code CLI
  `--resume` against a seeded synthetic transcript, fake local API endpoint, isolated HOME): home
  totals, restored turn metrics, live metric pushes and post-run turn metrics equal the embedded
  old algorithm; main-process private memory stays flat (154 MB at 100 MB, 164 MB at 200 MB, versus
  651 → 867 MB for the previous build at 100 MB). Results and screenshots land in `test-results/`.
