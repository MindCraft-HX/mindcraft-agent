# codeHub UI 与交互契约

> 更新：2026-12-19  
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

被用户停止的那一轮在对话里留一条“已中断”系统标记，已经收到的回复原样保留，重开后仍在（2026-12-18 用户决定）。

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

鉴权方式（账号登录 / API Key 渠道）未设置时默认 API Key 渠道模式，之后记住用户在设置页选的值；只有点过“账号登录”才写入并记住账号模式（2026-12-18 用户决定）。前两行因此不重叠：“未配置鉴权”指 API Key 渠道模式下没有带 Key 的可用渠道，全新环境属于这一行；“账号模式未登录”指用户选择了账号登录但尚未登录。“已切换 API 配置，当前对话将继续使用新模型。”只在当前会话实际使用的渠道或型号变了时才显示（会话自己固定了型号时，以它固定的型号为准）：添加、复制、删除无关的渠道，只改名字或备注，恢复出来的会话重读配置，都不显示；没有带 Key 的可用渠道时也不显示——没有可切换的配置，状态区只保留原有的提示行（“未配置 + 去配置”，或账号模式的“去登录”），不出现互相矛盾的两行（2026-12-18 用户决定）。发送被拦截的那条消息保留在对话里，但气泡上标明“未发送”，不伪装成已经发出；拦截原因按真实原因说——没有任何渠道被启用时不说成“没有 API Key”（2026-12-18 用户决定）。

登录态由主进程用现成的只读检查提供给 Composer（Antigravity：`agy login --status`；WorkBuddy：登录标志条目在不在），Composer 不发起登录，也不调用会启动 CLI 进程的探活；只有明确返回已登录才算已登录，CLI 未安装或读取失败都按未登录。账号模式下确实未登录时，模型与思考强度显示“登录后可选”并禁用，状态区常驻“去登录”入口（只打开设置页，登录在那里完成，登录成功后重读）；已登录后不再显示“登录后可选”，模型与思考强度仍只来自真实来源，没有真实来源时显示“未配置”并禁用，不列静态档位（2026-12-18 用户决定）。API Key 渠道下 CLI 虽然接受、但到不了请求的档位也不算真实来源（WorkBuddy 现状，见 migration-plan 附录 I.4）：按型号配置落地之前，思考强度控件禁用并说明“当前渠道的推理强度由模型服务端决定”，不列写死的档位，渠道表单里同样只留说明；运行时返回的档位（Antigravity）不受影响（2026-12-18 用户决定）。例外是 WorkBuddy 渠道选了 OpenAI Responses：这种渠道的档位到得了请求，输入框列出主进程为它声明的档位、可选，渠道表单里同样可选（2026-12-19 用户决定）。

一轮对话的报错是鉴权失败（HTTP 401 / 403）时，对话里补一句清楚的说明（“API Key 无效或没有权限，请检查当前渠道。”）并带“去配置”入口，出错卡片标明是鉴权失败；原始报错原样保留，只认报错性质的消息，正常回复里提到 401 不算。渠道表单的“测试连接 / 获取模型列表”遇到 401 / 403 同样说人话，不显示端点返回的原始 JSON；其它错误码保持原样（2026-12-18 用户决定）。

输入框里选的型号属于这个会话，与 Claude Code / Codex / Antigravity 的输入框一致：从下一次发送起生效，一直保留到用户再选。WorkBuddy 上在 Responses 渠道里选的推理强度同理：选过的档位和“用户显式选过”的标记随面板状态落盘，重开后仍在；没选过的会话不落档位，恢复后照旧跟随渠道的默认值。控件仍只在声明了档位的渠道上可选：Chat 渠道照旧禁用，在那里选不了，也就不写档位；旧的面板状态文件没有这两个字段时按没选过处理。型号随每次启动 CLI 下发、由共用壳按渠道对齐默认值的那一家（WorkBuddy）另外按下面的规则：新会话从启用渠道的默认型号开始；启用的渠道换了以后（换成账号登录模式同理，按当时的型号清单判断），新配置也提供这个型号就保留，不提供就回到新配置的默认型号并清掉“用户显式选过”的标记；运行中的会话和排队发送的那一轮按同一规则，在实际发送前对齐；回合进行中报上来的“这一轮实际用的型号”只记在这一轮上，不改会话的选择（2026-12-19，修复 WorkBuddy 输入框换型号不生效时定下）。

已配置 Provider 必须在首次发送前加载能力，账号登录后主动读取一次。模型列表来自运行时的真实来源，不写死在代码里。账号模式以只读登录状态为闸门：未登录时不读取，也不发起登录。读取与缓存由主进程统一执行；切换 Provider、账号或会话时要作废旧请求结果，防止旧 capabilities 覆盖新状态。具体规则见 [migration-plan.md](./migration-plan.md) 附录 A.2。

### 3.3 个性能力

`@`、`/`、插件、技能、权限按钮等只在真实支持时出现。它们的缺失不能改变其他公共控件的交互逻辑。

共用壳（Antigravity / WorkBuddy）的现状（2026-12-18）：

| 能力 | 入口 | 事实来源 |
| --- | --- | --- |
| 附件 | 左侧回形针（`agent.selectFile`），与 Claude Code / Codex 同一图标、同一句提示；选择、拖入、粘贴都可以 | 面板 profile 的 `capabilities.images` |
| `@` 文件引用 | 左侧 `@` 按钮，或直接输入 `@`；弹层列项目目录的相对路径（逐级 / 平铺），选中后插入 `@相对路径` | 公共 `localSearchFiles`；两家 CLI 都按路径读取引用的文件（2026-12-18 用真实 CLI 实测） |
| `/` 命令 | 左侧 `/` 按钮，或以 `/` 开头输入；弹层只列 CLI 报告过的命令，选中后插入 `/命令名 `，照常发送。命令的参数提示（如 `objective`）用弱化颜色跟在命令名后面，并与命令名留出清楚的间隔，不与命令名读成一个词（2026-12-18 用户决定） | Antigravity：会话能力数据里的 `availableCommands`（ACP `available_commands_update`），新会话在第一条消息之前由只读能力探测取得；WorkBuddy：每一轮启动消息里的 `slash_commands`。一次都没报告过时不显示按钮 |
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
- **API 格式（WorkBuddy）**：渠道表单的 Base URL 一栏带“API 格式”选择，只有 Chat Completions（默认，存量渠道不变）与 OpenAI Responses 两项，不提供 Anthropic Messages；随渠道保存（新增的可选字段 `api`，没有这个字段的旧渠道按 Chat）。地址下拉按格式筛选；Responses 渠道的输入框与渠道表单可选推理强度，Chat 渠道仍按 §3.2 只留说明；“获取模型列表 / 测试连接”在两种格式下都请求 `{基址}/models`（2026-12-19 用户决定）。
- **多模型**：AGY / WB 渠道支持多模型（默认模型 + 其他模型），输入框的模型下拉列出渠道声明的全部模型。
- **表单里的型号清单**：Antigravity 渠道表单里可勾选的型号只来自 CLI 会话实际提供的清单（会话能力返回的那份），每组的来源写在清单上方；“获取模型列表”返回的端点清单排在后面、只读——只列名字、不可勾选，说明为“仅供核对，CLI 不认这些名字，不能在这里选”，会话清单拿不到时（还没起过会话）同样只读；与 CLI 清单重名的不再重复列；两份都没有时不显示清单。WorkBuddy 不变：端点清单可勾选（2026-12-18、2026-12-19 用户决定）。

复制秘密必须由主进程按 source id 完成，不向 renderer 返回明文。完整未知字段也必须保留。

### 4.3 鉴权区域

所有 Provider 使用相同的“账号登录 / API Key 渠道”概念和互斥语义，但只展示已经实现的入口。

- Claude Code / Codex 当前以第三方 API 为主，账号登录未产品化时不得显示假按钮或假状态。
- Antigravity / WorkBuddy 的账号流程可以有不同授权 UI，但状态、错误和切换原则一致。
- CC Switch 是导入导出兼容格式，不是产品文案或另一套页面交互。

### 4.4 环境区：CLI 的安装 / 更新

环境区的界面现在只有 Antigravity / WorkBuddy 用公共骨架（`agentCommon/components/CliEnvironmentSetting.vue` 与 `useCliEnvironmentSetting.js`）；Claude Code、Codex 的环境区仍写在各自的 `APISetting.vue` 里（[migration-plan.md](./migration-plan.md) 附录 G.1）。公共骨架上安装 / 更新这一段的契约（2026-12-19 现状，`ebd531b`、`6c8f803`、`3cac7ed`）：

- **按声明出现。** 下载进度、“取消”按钮、按原因给出的失败文案，只在 panel profile 的 `settings.environment` 声明了 `ipc.installProgress`、`ipc.cancelInstall`、`i18n.installErrors` 时才有；三项都是可选的，缺省等于原行为。Antigravity 声明了（安装是下载一个约 310 MiB 的文件，主进程报得出字节数）；WorkBuddy 没有声明（安装走 npm，没有字节数可报），仍是“安装中…”，没有进度行和“取消”。公共文件里不出现任何 Provider 专属的通道名，也不与四家 id 比较（守卫用例）。
- **安装中，总量已知**：按钮文字“安装中 {percent}%”，下面一行“已下载 {received} / {total} MiB”加一条细进度条，旁边是“取消”。更新进行中，进度与“取消”显示在更新按钮旁。
- **安装中，总量未知**（服务端没有声明 Content-Length）：按钮仍是“安装中…”，下面只有“已下载 {received} MiB”，没有进度条。
- **取消**：主进程销毁请求、删除 staging 文件，不读取也不改写已存在的可执行文件；气泡提示“已取消安装”，按钮恢复。下载结束到复制开始之间仍可取消；复制一旦开始就不再响应，复制完成即安装成功（复制进行中的取消没有用例，真实应用里没有验证）。
- **失败**：原因分七类（`firstByteTimeout`、`idleTimeout`、`tooLarge`、`httpStatus`、`checksumMismatch`、`connectionReset`、`unknown`），前六类各一句中英文文案，认不得的 `unknown` 保留原始 message。一键安装失败的气泡与环境区各一行“安装失败：…”，与“更新失败：…”的前缀一致；这句话留在环境区，直到下一次安装。
- **别处发起的安装**：进度事件广播到所有窗口。点安装时别处已在装，界面切到“安装中”，不弹提示；关掉设置页再打开、或换个标签页回来，仍能看到进度并取消——公共环境区每次环境检测（打开、↻、保存路径）时重新订阅进度，并与主进程对一次“是否有安装在进行”。失败原因不跨实例持久：关掉设置页再打开就看不到了。

文案键共 11 个，两份语言包（`src/locales/zh-CN.json`、`en.json`）各一份。公共的五个：`settings.installingPercent`、`settings.installProgress`、`settings.installProgressUnknownTotal`、`settings.installCancelled`、`settings.cancelInstall`（“取消”按钮的 title，按钮文字沿用 `settings.cancel`）。Antigravity 安装失败的六个：`settings.antigravityInstallFirstByteTimeout`、`settings.antigravityInstallIdleTimeout`、`settings.antigravityInstallTooLarge`、`settings.antigravityInstallHttpStatus`、`settings.antigravityInstallChecksumMismatch`、`settings.antigravityInstallConnectionReset`。主进程只归类原因，不持有文案键。

通道、事件与返回值的形状见 [architecture.md](./architecture.md) §3.4。实机截图在 `test-results/agy-install-ux/shots/`（不入库）：隔离 userData 的真实应用，进度 / 取消 / 失败三种状态，深浅两套主题。整包真实链路验证没有做、安装的落地位置与设置里手动指定的路径无关、两处视觉打磨等待办见 [migration-plan.md](./migration-plan.md) 附录 B。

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
