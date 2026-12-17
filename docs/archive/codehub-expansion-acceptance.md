# codeHub 首轮扩展验收记录（历史）

> **历史记录，不是当前验收结论（2026-12-17 修订）**：下文只保留首轮自动化与聚焦实测。首轮 Beta 已被否决，后续 `wb.3` 的 Composer、设置排版和渠道交互也已被否决。任何“通过”只代表当时对应测试范围，不代表产品最终验收。当前架构见 `docs/codehub/architecture.md`，现行迁移与验收门禁见 `docs/codehub/migration-plan.md`，后续问题记录见 `docs/archive/codehub-auth-provider-remediation.md`。

- 验收日期：2026-12-16
- 功能分支：`feature/codehub-expansion`
- 合入结果：已 fast-forward 合回 `develop`，功能树 HEAD 为 `1073c67`
- 范围：WorkBuddy（原 CodeBuddy）品牌与面板收敛、Antigravity provider、codeHub 声明式注册与横向能力表驱动化

## 1. 自动化门禁

在合入前对功能树实际执行以下命令，日志保存在本地 `docs/tmp/gate-unified-final.log`（不入库）：

| 门禁 | 实测结果 |
| --- | --- |
| `npm test` | 第一段 **1318/1319 通过，1 跳过**；第二段 **500/500 通过** |
| `npm run test:contract` | **1510/1510 通过** |
| `npm run build` | **通过**，Vite 构建退出码 0 |
| `npm run test:e2e` | **36/36 通过** |

此前的图标契约与首页用量差分失败已分别改为多图片 provider 契约、第四 provider 零值统计期望，并实跑通过。E2E 排查中曾出现终端 DOM 读取、预览捕获和系统剪贴板的时序/环境失败；未用放宽断言的方式掩盖，最终干净完整运行为 36/36。

## 2. 真实 Electron 应用复验

真实窗口、隔离 userData、真实 preload/IPC、CLI 与模型的聚焦复验记录见本地 `docs/local/acceptance/report-post-fix.md` 及后续修复提交。已验证：

- Antigravity：流式文本与工具卡、图片输入、默认模型/effort 跟随、显式选择保护、连续多轮、会话续聊、用户拒绝命令、权限请求中止清理、编排停止、create/send 物化。
- WorkBuddy：官方图标与品牌、create/send、真实回复、删除后重启不复活、历史恢复与续聊。
- Claude：有效渠道不误报缺少 key，隔离缺 key 状态仍有提示；既有 max effort 证据保持有效。
- 跨 provider：标签激活同步、鉴权提示刷新、历史与删除链路。

Codex 渠道本轮仍为 `model_not_found` 阻断，未将其伪记为通过；Codex 订阅/渠道反代按既定范围暂缓。

## 3. Antigravity 写权限的边界（必须如实理解）

`default` 模式下，当前 agy 工作区的 `write_file` 实测可由上游直接自动编辑：没有 `session/request_permission`，文件直接落盘。独立 ACP 探针在 initial default、重复 `set_mode(default)`、`accept-edits` 下得到一致结果；`run_command` 的权限请求、用户拒绝和中止清理均已真实通过。

因此本记录**不声称“写文件用户确认通过”**。MindCraft 的行为是原样透传 run mode，并处理上游实际到达的权限请求；不会在工具已经执行后伪造权限卡。工作区自动编辑、非工作区路径及 ask/deny 规则的最终边界由 agy 上游权限策略决定，详见 `docs/archive/antigravity-provider-plan.md` 的权限语义复核。

## 4. 底座与配置能力

- provider 注册项驱动编排、通道、首页用量、会话索引、存储、导入/导出及 ccSwitch；桩 provider 契约覆盖自动派生能力。
- WorkBuddy 面板使用共享 `CliAgentPanelShell`，差异集中在 `panelProfile.mjs`；官方 SVG 图标在 agent 包内，契约校验无脚本、无外链。
- 导入/导出与 ccSwitch 已从注册表派生，保留旧字段和旧 IPC 的兼容层。

## 5. 内部KEY（前期已发布）

mindcraft-web / mindcraft-drf 的独立“内部KEY”模块 v2 已上线：无归属字段，支持渠道多选；支持新建、禁用、重新签发、删除与审计。生产发布证据保存在本地 `docs/local/internal-keys-work/deploy-prod.md`，本次合并不重复部署。

## 6. 未纳入本次完成声明的事项

- Codex 渠道与订阅反代。
- agy 上游在工作区自动编辑行为本身的改变，以及官方登录流程的产品化。
- 生产环境的再次发布；本次仅完成代码合回与验收记录。
