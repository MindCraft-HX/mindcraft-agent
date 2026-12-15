# ACP 真实录制 fixtures

这些文件来自 2026-12-15 的 P0 实测，原始录制只读保存在 `docs/local/antigravity-p0/raw/`。归档的是报告用 `summary.json` 中的关键往返，不是重新编造的协议样例。

## 录制条件

- CLI：agy **v1.5.31**，Windows 11。
- 真实模型往返：经本机 CLIProxyAPI v8.1.27（`127.0.0.1:8317`）到真实模型；不是 mock。
- 未认证往返：第一阶段在未注入凭据的环境执行，只用于锁 initialize 与 `-32000`，不发起模型调用。
- 传输：ACP 长驻 stdio、ndjson JSON-RPC。
- 脱敏：会话 UUID 统一替换为确定性的保留 UUID；工作区路径替换为 `/workspace/recording`、`D:\workspace` 或 `/D:/workspace`。未归档 key、token、OAuth 数据、反代配置或图片 base64。
- 原始录制的完整证据与用量结论见 `docs/local/antigravity-p0/report-phase2.md`；本目录只保留共享 ACP 层需要的协议事实。

## 文件清单

| 文件 | 原始来源 | 锁定的行为 |
| --- | --- | --- |
| `initialize-and-errors.json` | `raw/acp/acp-unauth-{init,session-new}.summary.json` | protocol version 1；agent/client capabilities；authMethods；未认证 `session/new` 返回 `-32000 Authentication required` |
| `multiturn.json` | `raw/phase2/a1-multiturn/summary.json` | 同一 session 三轮上下文；长回复的 message/thought 增量；`usage_update`；`totalTokens = input + output + cachedRead`；`session/new` 的 models/modes/configOptions |
| `tools-permissions.json` | `raw/phase2/b1-tools-permissions/summary.json` | `tool_call → tool_call_update`；read/edit/execute；rawInput/rawOutput/content/locations；diff content；权限 options 只有 `allow(allow_once)` / `deny(reject_once)`；允许 completed、拒绝 failed |
| `cancel.json` | `raw/phase2/{b2d3-cancel,d3b-cancel-partial}/summary.json` | 权限挂起时 cancel、尚无产出时 cancel、已有分片后 cancel；三者 prompt 都返回 `stopReason:cancelled`，只有后两种是否有 usage 的差异按录制保留 |
| `modes-models.json` | `raw/phase2/d2-modes-models/summary.json` | set_mode/set_model 返回 `{}`；set_config_option 返回全量 configOptions；current_mode/config_option 通知；非法模式 `-32602`；权限未决时其它方法仍能应答 |
| `load-list.json` | `raw/phase2/d4-load-list/summary.json` | session/list 结构与 cwd 不过滤的实测；session/load 回放 user/agent/thought；load 返回与 new 同构能力；不存在 session 返回 `-32002`；load 后多轮上下文继续 |
| `transcript-full.jsonl` | `raw/phase2/f-transcript/{b1-read-file,h-series}/transcript_full.jsonl` | 官方 full transcript 的 USER_INPUT / PLANNER_RESPONSE / GENERIC / SYSTEM_MESSAGE 四类行、包装剥离、工具参数与输出；路径已脱敏 |

这些 fixtures 由 `tests/acp-fixtures.test.cjs` 直接做 schema 与行为断言；假 ACP server 契约测试则验证客户端实际收发、关联、取消与回放标记。二者分工是「真实形态」与「客户端行为」分别锁定。
