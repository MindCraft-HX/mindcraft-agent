# 历史资料归档

> 更新：2026-12-17  
> 范围：已经被现行文档取代的方案与阶段性验收记录。  
> 原则：只用于追溯，不是当前架构入口，也不能指导新实现。

## 1. 使用规则

- 本目录下的文件都是历史记录。文中的“主路径”“已完成”“验收通过”“无 effort”“独有鉴权”等措辞，只代表其标注日期和版本当时的情况。
- 与现行文档冲突时，以 [../codehub/README.md](../codehub/README.md) 列出的当前权威文档和可复现的证据为准。
- 不在这里新增方案。现行方案需要调整时，修改现行文档；被取代的内容移入本目录，并在顶部标明历史状态和对应的现行文档。
- 文件内容按原样保留，只修正因移动而失效的路径。
- 入口索引在 [../index.md](../index.md) 第 4 节。

## 2. 文件

| 文件 | 日期 | 内容 | 现行替代 |
| --- | --- | --- | --- |
| [codebuddy-provider-plan.md](./codebuddy-provider-plan.md) | 2026-11-19 起 | WorkBuddy（原 CodeBuddy）的调研、协议实测与历史接入过程 | [../provider-onboarding-guide.md](../provider-onboarding-guide.md)、[../provider-runtime-dependency-policy.md](../provider-runtime-dependency-policy.md) |
| [antigravity-provider-plan.md](./antigravity-provider-plan.md) | 2026-12-15 起 | Antigravity 的 ACP 调研、协议实测与历史部署方案 | [../codehub/architecture.md](../codehub/architecture.md)、[../codehub/migration-plan.md](../codehub/migration-plan.md) |
| [codehub-expansion-acceptance.md](./codehub-expansion-acceptance.md) | 2026-12-16 | 首轮扩展的阶段性验收记录；首轮 Beta 已被否决 | [../codehub/migration-plan.md](../codehub/migration-plan.md) |
| [codehub-auth-provider-remediation.md](./codehub-auth-provider-remediation.md) | 2026-12-16 至 2026-12-17 | 鉴权、多渠道与 UI 整改记录；`1.4.9-wb.3` 的 UI 已被否决 | [../codehub/ui-contract.md](../codehub/ui-contract.md)、[../codehub/migration-plan.md](../codehub/migration-plan.md) |

## 3. 仍有参考价值的证据

历史文件里的一部分实测结论至今仍被现行文档引用。引用时注明日期和 CLI 版本，并在对应的现行文档里登记。例如 Antigravity 的 `agy usage` 与登录态耦合的记录（R9、B5），见 [migration-plan.md](../codehub/migration-plan.md) 附录 B。
