# codeHub 多 Agent 文档导航

> 更新：2026-12-17  
> 范围：编程 Agent 的开放扩展架构、Provider 接入、共性 UI、Metrics 与迁移验收。  
> 原则：现行契约、目标设计和历史记录分开维护，不把计划写成已完成能力。

## 1. 当前权威文档

| 主题 | 文档 | 用途 |
| --- | --- | --- |
| 总体架构 | [architecture.md](./architecture.md) | 无限 Provider 扩展、分层、鉴权、思考强度、UI 与 Metrics 边界 |
| Provider 接入 | [../provider-onboarding-guide.md](../provider-onboarding-guide.md) | 新 Agent 的 manifest、adapter、存储、IPC、测试和交付清单 |
| UI 与交互 | [ui-contract.md](./ui-contract.md) | Composer、Provider Settings、Task Surface、TopDock 与系统 taskbar 的共性和差异 |
| Token Metrics | [../token-metrics-contract.md](../token-metrics-contract.md) | Provider 翻译层、标准样本、状态归属、表示层及各 Provider 计算契约 |
| Metrics 实施备注 | [../token-metrics.md](../token-metrics.md) | 当前实现约束与调试入口，不另建一套公式 |
| 迁移与兼容 | [migration-plan.md](./migration-plan.md) | Claude Code / Codex 防回归、分阶段迁移、门禁和回退 |
| 打包 runbook | [packaging.md](./packaging.md) | 会话型打包：同源测试证据复用 + 打包增量验收（唯一权威） |
| 项目级架构 | [../agent-architecture.md](../agent-architecture.md) | Host、Main、Preload、Renderer、会话身份和数据归属 |
| 运行时依赖 | [../provider-runtime-dependency-policy.md](../provider-runtime-dependency-policy.md) | SDK、外部 CLI、传输协议与升级政策 |

## 2. 文档状态约定

- **现行契约**：代码已经遵守且有测试或稳定行为支撑，修改必须评估兼容性。
- **目标设计**：后续实现必须遵守的方向，不代表已经落地。
- **迁移方案**：当前执行顺序、门禁与回退办法，完成后更新状态而不是改写历史结果。
- **历史记录**：某日期、版本或分支的方案与实测，只用于追溯，不能指导新实现。

同一文档不得再用“已有 / 待建”混排而不标日期和证据。能力是否完成，以代码、行为测试和真实 Electron 验收为准，不以文档声明为准。

## 3. 历史资料

以下文件保留方案演变和实测证据，统一存放在 `docs/archive/`，**均不是当前架构入口**：

- [../archive/codebuddy-provider-plan.md](../archive/codebuddy-provider-plan.md)：WorkBuddy / CodeBuddy 的调研、协议实测与历史接入过程。
- [../archive/antigravity-provider-plan.md](../archive/antigravity-provider-plan.md)：Antigravity 的 ACP 调研、协议实测与历史部署方案。
- [../archive/codehub-expansion-acceptance.md](../archive/codehub-expansion-acceptance.md)：2026-12-16 首轮扩展的阶段性记录，首轮结论已否决。
- [../archive/codehub-auth-provider-remediation.md](../archive/codehub-auth-provider-remediation.md)：2026-12-16 鉴权与多渠道整改及 `wb.3` 被否决的后续记录。

历史文件中的“主路径”“已完成”“验收通过”“无 effort”“独有鉴权”等措辞，必须结合其日期和顶部的历史标记理解；与当前权威文档冲突时，以当前权威文档和可复现证据为准。

## 4. 按任务阅读

### 新增 Agent

1. [architecture.md](./architecture.md)
2. [../provider-onboarding-guide.md](../provider-onboarding-guide.md)
3. [ui-contract.md](./ui-contract.md)
4. [../token-metrics-contract.md](../token-metrics-contract.md)
5. [migration-plan.md](./migration-plan.md) 的验收矩阵

### 修改共性 UI

先读 [ui-contract.md](./ui-contract.md)，再读迁移方案。不得从某个 Provider 目录复制页面作为第二套公共实现。

### 修改 Metrics

先读 [../token-metrics-contract.md](../token-metrics-contract.md)。Provider 原始字段只能在翻译层解释；表示层不得新增各家 token 公式。

### 修改 Claude Code / Codex 公共实现

先读 [migration-plan.md](./migration-plan.md)。两家核心 Agent 的既有会话、权限、配置和 Metrics 必须独立通过基线门禁，不允许以“架构统一”为理由跳过一次真实对话回归。
