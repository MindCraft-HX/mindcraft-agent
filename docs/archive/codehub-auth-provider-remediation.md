# codeHub 鉴权、多渠道与 UI 整改记录（2026-12-16 至 2026-12-17）

> 状态：**历史整改记录，不是当前架构方案或验收通过证明**。  
> 结果：真实 CLI 与数据面取得部分证据；`1.4.9-wb.3` 的 Composer、设置排版和渠道交互被用户否决，不能称为 provider UI 验收通过。  
> 当前权威文档：`docs/codehub/architecture.md`、`docs/provider-onboarding-guide.md`、`docs/codehub/ui-contract.md`、`docs/codehub/migration-plan.md`。  
> CC Switch 参考：main `b19e77be57ea66fde41bfd6b03aac584118f56b1`，仅只读参考，未执行其代码。

## 1. 已确认的问题

### 数据面与鉴权

1. 曾把部分字段导入导出误当成运行时多渠道。
2. 曾把内部部署方式误做成与账号/API Key 并列的产品类别。
3. 账号和 API 配置缺少统一互斥投影，存在环境凭据串用风险。
4. 自定义扁平 `settings_config` 不等于兼容 CC Switch 的真实结构。
5. 脱敏、复制、导入 active、runtime 失效和首次迁移存在边界缺口。

### UI 与验收

1. 把“元素存在、按钮可见、截图生成”误当成视觉和交互验收。
2. Composer 没有复用 Claude Code / Codex 的成熟布局，模型 fallback 被误报为真实可选。
3. 设置页重新发明 `channel-*` 列表和内联大表单，未使用既有列表与弹窗体系。
4. 复制操作实际清空 Key 并打开表单，不是现有产品语义的完整复制。
5. 产品文案不应出现“像 CC Switch 一样”。
6. `wb.3` 因此被否决；不得复用此前“provider 定向打包验收通过”的表述。

## 2. 正确的鉴权抽象

所有 Provider 都按两类使用方式设计：

```text
usageMode = account | apiKey
apiKeyState = { providers: [...], activeIdx: number }
accountState = CLI 或安全账号宿主管理的脱敏账号状态
```

| Provider | 账号登录当前实现 | API Key 多渠道 | 架构边界 |
| --- | --- | --- | --- |
| Claude Code | 尚未产品化 | 已有多渠道 | 官方/产品账号能力是后续可接入项，不是“无账号概念” |
| Codex | 尚未产品化 | 已有多渠道 | `authJson` 不等于完成账号登录产品化 |
| Antigravity | 已有应用内流程，真实登录需单独验收 | 已有多渠道 | API 模式显式选择 `gemini-api-key`，账号模式不借 Key |
| WorkBuddy | 已有 CLI 应用内登录 | 已有多渠道 | 内部 id 与 CLI 名仍为 codebuddy |

未产品化账号登录时不展示假按钮或假状态。账号模式不得读取 API 渠道，API 模式不得回退账号；无 active 或无 Key 必须 fail closed。切换模式不删除渠道、不自动登出。

Google 官方端点、自定义 Gemini 端点、内部部署端点与服务器账号反代分发的 Key 都属于 **API Key 渠道**。“反代”仅是部署方式。

## 3. WorkBuddy 思考强度纠错

WorkBuddy 有 effort。CLI 2.185.0 已确认支持：

```text
minimal / low / medium / high / xhigh / max
```

`minimal` 是极低思考强度，不是没有。面板、active provider、`AGENT_QUERY` 和 CLI `--effort` 必须一致。任何历史文档中“WorkBuddy 无 effort / `source:none`”的说法均作废。

所有 Agent 都必须调研思考强度，但不得假定名称、档位和模型支持完全一致。Antigravity 使用 ACP 运行时 `thought_level`，Codex 保留 CLI 版本门控，Claude Code 保留现有模型/effort 语义。

## 4. CC Switch 与秘密边界

- Antigravity：`app_type=agy`，结构化 `env + config + gateway`。
- WorkBuddy：`app_type=workbuddy`，`vendor/url/apiKey/api/models[]`；旧 `codebuddy` shape 保留。
- `category=official` 账号卡不能导入成 API Provider。
- 脱敏递归覆盖 Key、常见授权 header、嵌套 models、settingsConfig、customHeaders 和 meta。
- 编辑留空按 provider id 恢复原秘密；复制由主进程保留完整配置和秘密。
- 导入不能随意覆盖已有 active；无 active 时才按文件 current 或第一条选择运行时渠道。
- `openai-responses` URL 与 chat completions URL 分别处理。
- CC Switch 只负责格式兼容，不决定产品 UI 和交互。

## 5. 技术实测证据（仅证明对应范围）

2026-12-16 开发机记录：

- `npm test`：第一段 1379 项，1378 通过、1 跳过；第二段 500 项全部通过。
- `npm run test:contract`：1534 项全部通过。
- Antigravity：隔离 HOME/userData、未调用账号登录 IPC，真实 `agy 1.5.31` 通过 active API provider 完成显式 ACP API 鉴权、25 个模型能力协商和真实回复。
- WorkBuddy：隔离 HOME/userData、未调用账号登录 IPC，真实 CLI 2.185.0 返回助手消息和 `result/success`，生产主进程发出消息、指标和 `AGENT_DONE(completed)`。
- WorkBuddy 一度“CLI 成功但测试端无事件”，根因是测试 sender stub 缺少 `webContents.isDestroyed()`，不是生产 IPC 丢失；补齐标准接口后通过。
- 真实渠道测试未打印或写入秘密，原 SQLite 只读。

这些结果不覆盖视觉质量，也不证明所有 Provider、所有模型和所有账号流程通过。

## 6. 打包记录与未通过项

- `1.4.9-wb.3` 已生成，不能覆盖旧 `wb.1` / `wb.2`，但它也不是最终验收包。
- 打包后的 provider UX 脚本完成了结构、CRUD 数据和截图断言；用户随后否决实际 UI，因此这些断言只能保留为技术证据。
- 通用打包 smoke 为 32/36：终端渲染相关断言、预览截图和剪贴板共 4 项失败，当时未闭环。
- 用户安装后的真实评价优先级高于脚本“PASS”。

## 7. 后续现行方案

后续不再微调当前页面并宣称完成，而按以下文档执行：

1. `docs/codehub/ui-contract.md`：公共 Composer、Provider Settings、Task Surface 与真实 UI 验收。
2. `docs/codehub/migration-plan.md`：Claude Code / Codex 防回归、分阶段迁移和回退。
3. `docs/provider-onboarding-guide.md`：账号/API、reasoning、Metrics 和开放 Provider 接入。
4. `docs/token-metrics-contract.md`：保留各家稳定公式，分离翻译层与表示层。

新安装包必须使用新的 Beta 版本号，且不得以本记录中的技术证据代替用户视觉、交互和真实产品验收。
