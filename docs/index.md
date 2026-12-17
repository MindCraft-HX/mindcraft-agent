# MindCraft Agent Documentation

本目录是长期工程文档。现行契约、目标设计、迁移方案和日期化历史记录分开维护；历史方案与阶段性验收不得冒充当前架构或最终验收结论。

## 1. 架构入口

| 主题 | 文档 |
| --- | --- |
| 项目架构、所有权与数据边界 | [agent-architecture.md](./agent-architecture.md) |
| codeHub 文档导航 | [codehub/README.md](./codehub/README.md) |
| 开放式多 Agent 总体架构 | [codehub/architecture.md](./codehub/architecture.md) |
| Provider 接入契约 | [provider-onboarding-guide.md](./provider-onboarding-guide.md) |
| Composer / Settings / Task Surface UI 契约 | [codehub/ui-contract.md](./codehub/ui-contract.md) |
| 架构迁移、Claude Code / Codex 兼容与回退 | [codehub/migration-plan.md](./codehub/migration-plan.md) |
| Provider runtime dependency and upgrade policy | [provider-runtime-dependency-policy.md](./provider-runtime-dependency-policy.md) |

## 2. 稳定领域契约

| 主题 | 文档 |
| --- | --- |
| Session identity and recovery | [session-pitfalls.md](./session-pitfalls.md) |
| Session orchestration | [session-orchestration.md](./session-orchestration.md) |
| Codex runtime lifecycle and external CLI | [codex-runtime-lifecycle.md](./codex-runtime-lifecycle.md) |
| Token metrics contract（翻译层、状态层、表示层） | [token-metrics-contract.md](./token-metrics-contract.md) |
| Token metrics implementation notes | [token-metrics.md](./token-metrics.md) |
| SDK capabilities and limits | [sdk-feature-gaps.md](./sdk-feature-gaps.md) |
| Settings safety | [settings-json-pollution.md](./settings-json-pollution.md) |
| Plugin/skill cache invalidation | [skill-plugin-cache-invalidation.md](./skill-plugin-cache-invalidation.md) |

## 3. 工作台与发布

| 主题 | 文档 |
| --- | --- |
| IDE main layout, split view, and project terminal | [workbench-split-and-terminal.md](./workbench-split-and-terminal.md) |
| Clickable split-view UI prototype | [workbench-ui-demo.html](./workbench-ui-demo.html) |
| Build and release | [build-and-deploy.md](./build-and-deploy.md) |
| Gitee and GitHub publication | [github-publication.md](./github-publication.md) |
| Contributor workflow | [../CONTRIBUTING.md](../CONTRIBUTING.md) |
| Security reporting | [../SECURITY.md](../SECURITY.md) |

## 4. 历史方案与验收记录

以下文档只用于追溯，统一存放在 `docs/archive/`，阅读时先确认顶部的历史标记：

- [codebuddy-provider-plan.md](./archive/codebuddy-provider-plan.md)
- [antigravity-provider-plan.md](./archive/antigravity-provider-plan.md)
- [codehub-expansion-acceptance.md](./archive/codehub-expansion-acceptance.md)
- [codehub-auth-provider-remediation.md](./archive/codehub-auth-provider-remediation.md)

Private planning、一次性验收原始记录和本机资料放在被忽略的 `docs/local/`、`docs/private/` 或 `docs/tmp/`，不进入当前权威文档索引。
