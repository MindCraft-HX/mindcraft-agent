# Codex Metrics 样本 fixtures

> 建立日期：2026-12-17（迁移阶段 0）。
> 来源：**不是**真实 CLI 输出的录制。`token-count-samples.json` 的数值原本内联在契约测试里，这里只是把它们落成不可变的外部文件；`rollout-baseline.jsonl` 是合成的 rollout，结构仿照 codex-cli 0.162.0 的 `sessions/<年>/<月>/<日>/rollout-*.jsonl`。
> 用途：`tests/metrics-baseline.test.cjs` 用这些样本固定 Codex 翻译层（归一化、`token_count` 的 live 指标、终态 usage 的 final 指标、Home 汇总）的预期输出，预期值在 `tests/baseline/metrics/expected/codex.json`。
> 注意：rollout 同时是真实 Electron UI 基线的种子来源——`tests/e2e/capture-ui-baseline.cjs` 用同一个构造函数生成种子会话，测试会校验二者一致。

| 文件 | 来源 | 固定的行为 |
| --- | --- | --- |
| `token-count-samples.json` | `tests/codex-turn-tokens.test.cjs` 中的内联数值，逐条标注原用例名 | `cacheRead` 依次取 `cached_input_tokens` 等字段；`in = 输入 − 缓存命中 + cache creation`；有 turn 起点总量时按差分取值；`last_token_usage` 的缓存为 0 时不得回退到总量；final 在与 session 总量不兼容时回退到 live 快照或判定为歧义，不造假 |
| `rollout-baseline.jsonl` | 合成：`session_meta` → 用户消息 → `turn_context` → `task_started` → reasoning → `shell` 函数调用及输出 → 助手消息 → `token_count` → `task_complete` | Home 当日汇总按累计值差分：输入 400（1200 − 800）、输出 150、缓存 800 |

合成 rollout 的固定参数：`cwd = C:\mindcraft-baseline\project`，首条时间 `2026-12-17T00:10:00Z`，各条目相对首条偏移固定的秒数。内容与机器、时区无关。

修改任何样本都必须同步更新预期快照（`UPDATE_METRICS_BASELINE=1 node --test tests/metrics-baseline.test.cjs`），并在提交说明里写明原因。
