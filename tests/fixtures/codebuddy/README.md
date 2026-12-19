# CodeBuddy CLI P0 协议实测 fixtures

> 录制环境：CodeBuddy CLI v2.185.0（`@tencent-ai/codebuddy-code`），Windows 11 x64，Git Bash spawn。
> 鉴权：**免登录路径** —— 项目级 `.codebuddy/models.json` 自定义模型（`mc-p0-kimi` → OpenAI Chat Completions 兼容中转）+ `apiKey: "${MC_CB_KEY}"` 环境变量注入。未登录腾讯账号。
> 用途：`tests/codebuddy-*.test.mjs` 以这些真实输出锁协议行为（事件 schema、字段名、错误信号）。
> 注意：`image-stream.jsonl` 中的 base64 已替换为 `<BASE64_IMAGE_PLACEHOLDER>`；所有文件均经密钥泄漏检查。

| 文件 | 录制条件 | 锁定的行为 |
|---|---|---|
| `version.txt` | `codebuddy --version` | 版本输出格式（`2.185.0` 单行） |
| `basic-text.txt` | `-p --output-format text` | 纯文本单发输出 |
| `basic-json.json` | `-p --output-format json` | 单结果 JSON 结构 |
| `basic-stream.jsonl` | `-p --output-format stream-json` | 正常事件序列：init → status → usage_update(delta) → assistant* → usage_update(snapshot) → result/success |
| `unauth-stream-json.jsonl` | 未配置 key/未登录 | 鉴权失败事件链：init → status → assistant(错误文本) → usage_update → result(error_during_execution, is_error=true, errors[]) |
| `unauth-json.txt` | 同上，text 格式 | 鉴权错误文本输出 |
| `toolcall-y-stream.jsonl` | `-y` + "创建文件并读出" | 工具调用全链路：thinking → tool_use → **file-history-snapshot** → user(tool_result) → … → result |
| `toolcall-noy-stream.jsonl` | 无 `-y` + "创建文件" | 权限拒绝形态：tool_use → user(tool_result **is_error=true**) → 模型文本解释失败；**result 仍是 success、permission_denials=[]** |
| `resume-stream.jsonl` | `-r <sessionId>` | resume：session_id 不变、上下文恢复、事件序列同单发 |
| `multiturn-difrid-stream.jsonl` | `--input-format stream-json` 长驻，串行两轮（等前一轮 result），不同 conversationRequestId | 多轮上下文延续；每轮一个 init；session_id 不变；stdin EOF 后进程不退出 |
| `multiturn-samerid-stream.jsonl` | 同上，两轮相同 conversationRequestId | 行为与不同 rid 一致（CBC 每轮自动生成内部 `_requestId`） |
| `stdin-multi.jsonl` | multiturn 实验的 stdin 输入样本 | stream-json 输入格式（user/message/content[]/conversationRequestId） |
| `abort-sigint-stream.jsonl` | turn 进行中 SIGINT（cmd wrapper） | 被杀时无任何优雅事件（连 result 都没有） |
| `abort-taskkill-stream.jsonl` | turn 完成后 taskkill /t /f | Windows 进程树终止路径（MindCraft abort 实现方式） |
| `image-stream.jsonl` | stdin stream-json + base64 PNG | CC 兼容图片输入：`{type:"image",source:{type:"base64",media_type,data}}`；assistant 正确识别 |
| `red16.png` | 图片输入用的 16x16 红色 PNG | 配合 image-stream 重放 |
| `login-tty-raw.bin` / `login-tty-clean.txt` | node-pty 托管 TUI：信任对话框 → `/login` → 方式菜单 → Chinese Site → 授权 URL + ASCII 二维码（未扫码，30s 后杀进程） | In-App Login 机器形态：授权 URL 正则可提取（`copilot.tencent.com/login?platform=CLI&state=...`）、`Waiting for auth` 轮询、`loginStreamParser.js` 的真实回归数据 |
| `official-basic-stream.jsonl` | **官方登录通道**：`-p --model hy4flash-free --output-format stream-json -y`（扫码登录后） | 官方通道事件序列与免登录一致；`init.apiKeySource === "copilot.tencent.com"`（区别于免登录的 `www.codebuddy.ai`） |
| `official-toolcall-stream.jsonl` | 官方通道 + `-y` 创建文件并读出 | 官方通道工具调用全链路同 A.2/A.3（thinking → tool_use → file-history-snapshot → tool_result → result） |
| `official-resume-stream.jsonl` | 官方通道 + `-r <sessionId>` 续问 | 官方通道 resume 上下文恢复 |
| `official-noy-stream.jsonl` | 官方通道、无 `-y` 创建文件 | 官方通道权限拒绝形态同免登录（tool_result is_error=true，result 仍 success） |
| `phase3-turn1-new-session-stream.jsonl` | 2026-12-19，CLI 2.185.0，API Key 模式（环境变量 `CODEBUDDY_API_KEY` + `CODEBUDDY_BASE_URL`，隔离 HOME，未登录），`-p --output-format stream-json --verbose --model glm-5.4`，“只回复 OK” | 同一会话三轮的第 1 轮（新会话）。`usage_update` 的 `total.usage` 是本轮值；`result.usage` 此时等于本轮值 |
| `phase3-turn2-resume-stream.jsonl` | 同上，`-r <第 1 轮的 session_id>` 续聊，“从 1 数到 40” | 三轮的第 2 轮。**`result.usage` 是会话累计**（= 第 1 轮 + 本轮：51776 / 129 / 25856 / 0），本轮值在最后一条 `usage_update`（snapshot：25907 / 125 / 25856 / 0） |
| `phase3-turn3-resume-stream.jsonl` | 同上，`-r` 续聊，“一句话说明 2 + 2” | 三轮的第 3 轮。`result.usage` = 三轮之和（77793 / 297 / 51712 / 0）；本轮值 26017 / 168 / 25856 / 0。与 E.3 的四份多轮录制（2026-11-19）结论相同 |
| `transcript-workbuddy-home.jsonl` | 2026-12-19，阶段 3 第 5 步（K.3.3）真实回合的**官方会话 transcript**（`~/.codebuddy/projects/<项目>/<sessionId>.jsonl`，隔离 HOME；渠道为 DeepSeek 官方 OpenAI 兼容 `deepseek-flash`）。**不是 CLI stream 事件**，是 WorkBuddy 写进 `~/.codebuddy/projects` 的历史行：user 消息 → file-history-snapshot → session-meta → reasoning → 两次 Read 工具调用与结果 → 末尾一条带 `message.usage` 的 assistant 消息（24857 / 57 / 24576 / 0）。路径脱敏为 `C:\mindcraft-baseline\project`，UUID 与 hex id 按出现顺序替换为确定性占位 id，时间戳与用量原样 | Home 首页当日汇总的读取对象（`tests/baseline/metrics/expected/home/workbuddy.json`）：按 `type === 'message' && role === 'assistant'` 的 `message.usage` 四字段逐行累加。`decode` 外的 stream 事件采样不适用本文件（`translateWorkbuddy` 走它只得到 0 条 metrics，快照里保留这一事实） |

`phase3-*` 三份是阶段 3 为 WorkBuddy 的终值口径录的（`docs/codehub/migration-plan.md` 附录 K.5 第 2 条）：同一会话连续三轮，每轮一个 CLI 进程，`session_id` 不变。录制经密钥泄漏检查，不含 Key。

`transcript-workbuddy-home.jsonl` 是阶段 3 第 5 步（K.3.3）补的真实 transcript 样本：此前 WorkBuddy 的 Home 汇总只有 `tests/home-metrics.test.cjs` 里的内联合成行，没有真实录制。生成脚本与原始录制见 `test-results/phase3/`（不入库）；脱敏只替换路径、UUID、hex id，不改变用量与行结构。
