# Claude Code Metrics 样本 fixtures

> 建立日期：2026-12-17（迁移阶段 0）。
> 来源：**不是**真实 CLI 输出的录制。`usage-samples.json` 的数值原本内联在契约测试里，这里只是把它们落成不可变的外部文件；`transcript-baseline.jsonl` 是合成 transcript，结构仿照 Claude Code CLI 2.1.x 的 JSONL。
> 用途：`tests/metrics-baseline.test.cjs` 用这些样本固定 Claude 翻译层（归一化、SDK live、final、历史恢复、Home 汇总）的预期输出，预期值在 `tests/baseline/metrics/expected/claude.json`。
> 注意：这两份文件同时也是真实 Electron UI 基线的种子来源——`tests/e2e/capture-ui-baseline.cjs` 用同一个构造函数生成种子会话，测试会校验二者一致。

| 文件 | 来源 | 固定的行为 |
| --- | --- | --- |
| `usage-samples.json` | `tests/claude-context-usage.test.cjs`、`tests/home-metrics.test.cjs` 中的内联数值，逐条标注出处 | `in = 常规输入 + cache creation`；`cache = cache read`；原生与第三方模型的上下文窗口；SDK live 的上下文估算 = `in + cacheRead + out`；final result 不带上下文估算；压缩边界的确认值；字段缺失时的现状 |
| `transcript-baseline.jsonl` | 合成：一次用户提问 → 助手文本 → `Read` 工具调用 → `tool_result` → 助手总结 → `result` | 历史恢复时同一用户轮聚合为一条 `_turnTokens`（1772 / 124 / 2724 / 1500，用时 6 秒）；Home 当日汇总取同一组数；状态栏上下文估算 |

合成 transcript 的固定参数：`cwd = C:\mindcraft-baseline\project`，首条时间 `2026-12-17T00:05:00Z`，各条目相对首条偏移固定的秒数。内容与机器、时区无关。

修改任何样本都必须同步更新预期快照（`UPDATE_METRICS_BASELINE=1 node --test tests/metrics-baseline.test.cjs`），并在提交说明里写明原因。
