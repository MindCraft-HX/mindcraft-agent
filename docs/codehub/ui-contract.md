# codeHub UI 与交互契约

> 更新：2026-12-18  
> 状态：目标设计；用于整改和后续公共实现，不代表现有页面已经符合。  
> 基准：Claude Code / Codex 已成熟的使用思路，加上各 Provider 的真实能力差异。

## 1. 原则

1. 相同能力具有相同的位置、状态、操作语义和键盘行为。
2. 不支持的控件不渲染，但不能为了“看起来满”伪造功能。
3. 个性化通过命名 slot 和 adapter，不通过自由复制页面。
4. 先统一设计 token、控件和状态，再组合业务模块；不能只统一颜色。
5. 截图生成、元素存在和 IPC 成功都不等于视觉与交互验收通过。

## 2. 公共 UI 基础

公共实现至少统一：

- 控件高度、圆角、间距、字体、焦点和禁用状态；
- Select / Dialog / Button / Toggle / Badge / EmptyState；
- 设置行、环境状态区、列表行和弹窗；
- loading / empty / ready / error / saving / disabled 状态；
- 浅色、深色及其他主题的对比度；
- 窗口缩放、窄宽度、溢出和键盘操作。

公共组件放在 `agentCommon`，Provider 不得直接依赖 Claude Code / Codex 目录来获得“公共风格”。逐部件的公共实现路径、允许 Provider 自带的部分和守卫规则见 [migration-plan.md](./migration-plan.md) 附录 G。

## 3. Composer

### 3.1 公共骨架

```text
输入区：textarea / 附件 / 草稿 / 发送或停止
工具区：左侧真实操作            右侧模型 / 运行模式 / 思考强度
状态区：仅在需要时出现配置、加载或错误反馈
```

底座负责：

- 输入、自动增高、草稿、粘贴、拖放和附件；
- 发送、停止、排队、历史输入和失败恢复；
- 控件布局、弹层、键盘和焦点；
- 模型、run mode、reasoning 的统一选项结构；
- 未配置、加载中、已就绪、失败、会话运行中等状态。

Provider adapter 负责：

- 声明可用操作；
- 加载运行时能力；
- 获取/设置模型、run mode 和 reasoning；
- 将选择映射到真实请求。

### 3.2 模型与思考强度状态

必须明确区分：

| 状态 | 展示 | 禁止 |
| --- | --- | --- |
| 未配置鉴权 | 保留 Composer；显示去配置入口和未配置状态 | 用单项 fallback 冒充可用模型 |
| 账号模式未登录 | 保留 Composer；显示登录入口；模型与思考强度显示“登录后可选” | 自动发起登录；用静态列表冒充 |
| 能力加载中 | 显示加载状态，保留已有草稿 | 把旧能力标成当前已就绪 |
| 已就绪 | 显示真实模型、模式和 reasoning | 再显示“运行时选项待加载” |
| 加载失败 | 显示错误和重试；发送前仍由主进程校验 | 静默回退账号或其他渠道 |
| 会话运行中 | 按真实能力允许排队或停止 | 重置显式模型选择 |

已配置 Provider 必须在首次发送前加载能力，账号登录后主动读取一次。模型列表来自运行时的真实来源，不写死在代码里。账号模式以只读登录状态为闸门：未登录时不读取，也不发起登录。读取与缓存由主进程统一执行；切换 Provider、账号或会话时要作废旧请求结果，防止旧 capabilities 覆盖新状态。具体规则见 [migration-plan.md](./migration-plan.md) 附录 A.2。

### 3.3 个性能力

`@`、`/`、插件、技能、权限按钮等只在真实支持时出现。它们的缺失不能改变其他公共控件的交互逻辑。

共用壳（Antigravity / WorkBuddy）的现状（2026-12-18）：

| 能力 | 入口 | 事实来源 |
| --- | --- | --- |
| 附件 | 左侧回形针（`agent.selectFile`），与 Claude Code / Codex 同一图标、同一句提示；选择、拖入、粘贴都可以 | 面板 profile 的 `capabilities.images` |
| `@` 文件引用 | 左侧 `@` 按钮，或直接输入 `@`；弹层列项目目录的相对路径（逐级 / 平铺），选中后插入 `@相对路径` | 公共 `localSearchFiles`；两家 CLI 都按路径读取引用的文件（2026-12-18 用真实 CLI 实测） |
| `/` 命令 | 左侧 `/` 按钮，或以 `/` 开头输入；弹层只列 CLI 报告过的命令，选中后插入 `/命令名 `，照常发送 | Antigravity：会话能力数据里的 `availableCommands`（ACP `available_commands_update`），新会话在第一条消息之前由只读能力探测取得；WorkBuddy：每一轮启动消息里的 `slash_commands`。一次都没报告过时不显示按钮 |
| 插件、技能、指令 | 不提供 | Claude Code 自己的生态与会话机制；Antigravity 的技能以命令形式出现在 `/` 清单里 |

规则：命令清单不写死在代码里；默认不列入菜单的命令是一份纯数据（`agentCommon/utils/composerAssist.mjs` 的 `HIDDEN_SLASH_COMMANDS`：`clear`、`exit`、`quit`，未经实测）。清单里的命令在应用的非交互模式下哪些真正生效，以真实 CLI 的实测为准；清单本身不代表“一定可用”。WorkBuddy 的 CLI 每一轮才启动一次进程，所以应用启动后、任何一轮发送之前，新会话没有 `/` 按钮。

## 4. Provider Settings

### 4.1 公共列表

统一使用：

- 头像、名称、地址或模型摘要；
- “使用中”状态和启用操作；
- 编辑、复制、删除及 Provider 真实支持的验证操作；
- 列表底部唯一的“＋添加”入口；
- 添加/编辑弹窗及统一的取消、保存和错误反馈。

不保留重复大标题、产品内“像 CC Switch 一样”的说明、顶部与底部重复添加入口、巨大的空状态框和无限向下展开的内联表单。

### 4.2 操作语义

- **添加**：打开弹窗；取消不写库。
- **编辑**：打开同一弹窗；Key 留空保留原秘密。
- **复制**：立即在原项后生成副本，保留完整配置和秘密；不是打开一个清空 Key 的表单。
- **删除**：确认后删除，并明确处理 active 边界。
- **启用**：只改变 active Provider，不顺便覆盖其他配置。
- **验证**：仅在 Provider 有真实验证适配器时展示。AGY / WB 的渠道验证是一次真实的模型列表请求（AGY `GET {base}/v1beta/models`，WB `GET {base}/models`），Key 留空时由主进程取已保存的 Key，返回与日志都不含 Key。
- **多模型**：AGY / WB 渠道支持多模型（默认模型 + 其他模型），输入框的模型下拉列出渠道声明的全部模型。

复制秘密必须由主进程按 source id 完成，不向 renderer 返回明文。完整未知字段也必须保留。

### 4.3 鉴权区域

所有 Provider 使用相同的“账号登录 / API Key 渠道”概念和互斥语义，但只展示已经实现的入口。

- Claude Code / Codex 当前以第三方 API 为主，账号登录未产品化时不得显示假按钮或假状态。
- Antigravity / WorkBuddy 的账号流程可以有不同授权 UI，但状态、错误和切换原则一致。
- CC Switch 是导入导出兼容格式，不是产品文案或另一套页面交互。

## 5. Metrics Presentation

公共表示层负责：

- StatusBar、TokenMetaRow、History 和 Home 的格式化；
- live / final / idle / restored 状态；
- 真实样本之间的动画；
- unknown、estimated、zero 的不同展示；
- context 与 turn tokens 的视觉区分。

它不负责解释任何 Provider 原始 usage 字段。各家的计算方式见 [../token-metrics-contract.md](../token-metrics-contract.md)。

## 6. Task Surface、TopDock 与系统 Taskbar

这三个概念不得混用：

### Agent Task Surface

Provider 面板内的任务内容与交互，例如后台任务、权限状态或 Provider 专属动作。

公共底座负责：

- 任务 id、状态、进度、徽标和生命周期；
- 跳转、停止、菜单、空态和通知；
- 命名扩展槽。

Provider 可以保留不同任务内容和专属操作，但不能重新发明相同任务的状态语义。

### TopDock

TopDock 是布局容器，负责位置、折叠、高度、溢出和保活。它可以承载 Task Surface 或编排面板，但不等于某一家任务 UI。

没有内容时不展示空 Dock；有相同能力时入口位置和折叠行为保持一致。

### Native Taskbar

系统任务栏闪烁/通知是独立桌面能力，统一走宿主服务。它不属于 Vue Task Surface，也不能通过某个 Provider 的自定义组件各自调用窗口 API。

## 7. 真实验收契约

每个共性 UI 改动至少覆盖：

1. 未安装 CLI、未配置、加载失败和正常就绪状态。
2. 已配置后首次发送前的模型/effort 可选与真实请求参数。
3. 添加、编辑、复制、删除、启用，重开后的持久化和秘密边界。
4. 同窗口、同主题下与 Claude Code / Codex 的并列截图。
5. 键盘、焦点、窄宽度、长文本和溢出。
6. 任务运行、完成、失败、恢复及无任务空态。
7. 真实 Electron，而不只是源码正则、DOM 存在或 Node mock。

截图必须人工查看并对照交互基准；不能用“测试通过”替代设计判断。
