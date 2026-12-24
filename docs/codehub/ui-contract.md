# codeHub UI 与交互契约

> 更新：2026-12-22  
> 状态：现行契约。四家 UI 对称统一（附录 M / E.16）已落地：四家面板都使用 `CliAgentPanelShell` + `<provider>/panelProfile.mjs`，设置页都使用公共设置件；实现归属与剩余差异见 `migration-plan.md` 的 E.16、G.1.1、附录 B。  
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
输入区：框内顶层待发送图片/文件胶片条（无附件时不占高） + textarea / 草稿 / 发送或停止
工具区：左侧固定：📎 附件 / @ 引用 / `/` 命令（输入框可用时始终渲染） / 加号菜单（仅声明了 entries 的家）
        右侧固定：模型按钮（恒有） / 运行模式（声明了 toolbar.runMode 的家） / 会话选项…（声明了 toolbar.sessionOptions 的家）
        不再用原生下拉选模型 / 档位
状态区：仅在需要时出现配置、加载或错误反馈（未配置 / 去配置、账号未登录 / 去登录、拦截提示）
顶部：目录条（capabilities.topBar 声明时渲染 PanelTopBar；未选目录显示占位、已选显示路径，点击打开 / 选择）；
      不设“跨 Agent 切换”按钮（2026-12-19 取消）
```

底座负责：

- 输入、自动增高、草稿、粘贴、拖放和附件；
- 发送、停止、排队、历史输入和失败恢复；
- 控件布局、弹层、键盘和焦点；
- 模型、run mode、reasoning 的统一选项结构；
- 未配置、加载中、已就绪、失败、会话运行中等状态。

输入框下方工具栏与模型区的统一形态见 §3.4（2026-12-19 与用户讨论后定；四家逐项决定见 [migration-plan.md](./migration-plan.md) 附录 M）。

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

鉴权方式（账号登录 / API Key 渠道）未设置时按 profile 的默认使用方式：Antigravity 默认 API Key 渠道，WorkBuddy 默认账号登录（2026-12-19 决定，覆盖 2026-12-18 的统一默认 apiKey 描述）；无存储选择时不落盘，只有用户显式切换才写入并记住（主进程与 profile 声明一致）。之后记住用户在设置页选的值；只有点过“账号登录 / API Key 渠道”切换才写。前两行因此不重叠：“未配置鉴权”指 API Key 渠道模式下没有带 Key 的可用渠道，全新环境属于这一行；“账号模式未登录”指用户选择了账号登录但尚未登录。“已切换 API 配置，当前对话将继续使用新模型。”只在当前会话实际使用的渠道或型号变了时才显示（会话自己固定了型号时，以它固定的型号为准）：添加、复制、删除无关的渠道，只改名字或备注，恢复出来的会话重读配置，都不显示；没有带 Key 的可用渠道时也不显示——没有可切换的配置，状态区只保留原有的提示行（“未配置 + 去配置”，或账号模式的“去登录”），不出现互相矛盾的两行（2026-12-18 用户决定）。发送被拦截的那条消息保留在对话里，但气泡上标明“未发送”，不伪装成已经发出；拦截原因按真实原因说——没有任何渠道被启用时不说成“没有 API Key”（2026-12-18 用户决定）。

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

上表是 2026-12-18 的现状；其中“`/` 一次都没报告过时不显示按钮”和“插件、技能、指令不提供”两处已由 [migration-plan.md](./migration-plan.md) 附录 M 取代：`/` 按钮输入框可用时四家都显示，插件、技能、指令等入口收进 `/` 或加号菜单，按声明出现（见 §3.4）。

### 3.4 输入框下方工具栏与模型区（2026-12-19 与用户讨论后定；已落地，见 E.16）

**工具栏。** 四家统一（用户 2026-12-19 决定，见 [migration-plan.md](./migration-plan.md) 附录 M.3）：

- 左侧固定：📎 附件（`capabilities.images`）、@ 引用、`/` 命令（输入框可用时始终渲染；未配置 / 账号未登录 / 不可输入时禁用，不再随 `slashCommands.length` 显隐）；其余入口（插件、技能、会话指令及启用开关）收进 `/` 之后的**加号菜单**（`ComposerPlusMenu`，`profile.entries` 声明；未声明的家不渲染 `+` 按钮、不灰显）。插件 / 技能管理器与会话指令弹窗已移到 `agentCommon/components/managers/`，由壳挂载，打开后刷新命令清单。
- 右侧固定：额度按钮（仅 `ipc.queryQuota` 声明的家渲染；点击弹出轻量额度浮层 `ComposerQuotaPopover`，切会话/首屏零自动请求）→ 模型按钮（恒有；显示当前模型短名或占位原因，点开统一的「模型与思考强度」弹窗）→ 运行模式（仅 `toolbar.runMode` 且有运行时选项时渲染自定义菜单，**不用原生 select**）→ 会话选项按钮（仅 `toolbar.sessionOptions` 且 `sessionControls.controls` 非空时渲染）。额度、运行模式、会话选项都是声明了才出现，不声明不渲染、不灰显。
- **额度与余额浮层**（`ComposerQuotaPopover` + 公共本地命令 `/quota`）：
  - 触发方式：点击工具栏右侧「额度」按钮，或在输入框输入/选择公共本地命令 `/quota`（仅在 `ipc.queryQuota` 声明时注入公共命令清单并本地拦截打开浮层，**绝不发给 CLI / 模型**）；点击浮层外部或按 `Esc` 关闭；浮层头部提供手动刷新按钮 `↻`（带 10s 最小防抖冷却，缓存 60s TTL）。
  - 百分比与个性化卡片组合：不把各家差异化字段削平进死板的两栏模板，而是按数据语义组合渲染：① **MindCraft 内部池 / Antigravity 订阅**展示订阅层级徽章（如 `Google AI Pro` / `Google AI Ultra` + `Code Assist` 副层级）、账号与号池状态标签，以及按模型子族动态聚合的 N 个模型分组（如 `Gemini 4 / Pro`、`Gemini Flash`、`Claude / GPT` + 共享模型数提示）各自的 `已用 xx%` 进度条、独立重置时间与 `Banked Resets`（含可用态与适用范围）；② **智谱 GLM Coding Plan** 展示 `Max / Pro / Lite` 等级徽章、5h/周 `已用 xx%` 旁专属点数胶囊（如 `0 / 28,000`、`140,029 / 140,000`）与未激活计时说明，以及「重置卡库存」区块（5 小时卡 / 周卡张数、到期与上次重置时间）；③ **Kimi Coding Plan** 展示 5h / 7d `已用 xx%` 与倒计时及专属「加油包钱包（`booster_wallet`）」启用状态与余额；④ **DeepSeek / Moonshot 按量付费**不渲染空进度条，切换为现金账单大数字卡片（总可用余额 + 充值/赠金或现金/代金券分项胶囊）。进度条着色统一 `<80%` 常规色、`80%~95%` 预警色、`≥95%` 告警色。
  - 失败与不支持反馈：非 Coding Plan 密钥、鉴权失效或暂不支持直查的中转渠道，不弹全局报错弹窗，统一在浮层内温和说明原因并提供「去配置」快捷入口。
- **运行模式统一语义（2026-12-21）**：`agentCommon/utils/runModePresentation.mjs` 只负责显示语义、双语文案和排序，Provider profile 以 `semantic` 声明真实能力子集，保留各自存储 id 与 transport 映射。支持交互审批的 Claude Code / Antigravity 统一提供三档：`auto`（自动模式 / Auto）→ `ask`（编辑前询问 / Ask Before Edits）→ `plan`（计划模式 / Plan）；Codex / WorkBuddy 提供两档：`auto`（自动模式 / Auto）→ `readOnly`（只读模式 / Read Only），不展示单独的中间档“接受编辑（Accept Edits）”（Claude 底层字段沿用 `edit_automatically` 映射为 `auto` 全自动模式，Antigravity 会话/配置层用 `auto` 并在 ACP 传输层映射 `accept-edits` + 宿主自动放行，ACP 原生 `accept-edits` 不单独渲染为下拉选项）。有 `auto` 的 Provider 必须以其为未配置、非法值、新会话和新配置的默认/fallback；用户显式选择的其他合法模式持续保持，不得每轮重置。Codex 原“文件访问”从会话选项移入同一运行模式控件，会话选项只保留网络与网页搜索；不伪造 Codex 原生计划模式，也不把需要交互审批的 `workspace-write` 作为可选项。按钮、菜单和 tooltip 不得回退显示 native id/name。
- **会话选项弹层**（`SessionOptionsPopover`）：按 `profile.sessionControls.controls` 的 `toggle` / `select` / `readonly` 控件渲染；点击外关闭、Esc 关闭；`set()` 返回拒绝（`false` / `{ok:false}`）不更新视图。Claude Code：权限策略只读（跟随当前渠道默认权限策略，暂不支持按会话覆盖，带提示）；Codex：网络访问（toggle）、网页搜索模式（select）；Antigravity / WorkBuddy：不声明，无按钮。
- **模型与思考强度弹窗**（`ModelPalette`）：模型行列出渠道声明 / 运行时提供的模型（默认模型 + 其他模型，按出现顺序），当前项打 ✓；离散滑块刻度累积高亮（打开期间 `efforts` / `currentEffort` 异步刷新时自动重同步选中刻度，不因初始单档占位退回首档），标签四家共用 `slashCmd.effort*` 中文名（低 / 中 / 高 / 超高 / 最大 / 极低 / Ultra），发给 CLI 的值仍为英文；`effortNoteKey` 非空时用说明替代档位（如 WorkBuddy API Key 渠道“由模型服务端决定”）；版本门控提示显示在档位下方；`showThinking` 仅 `capabilities.thinking` 的家（Claude Code）渲染“思考”开关行；模型为空时显示禁用原因占位（未配置 / 登录后可选 / 加载中 / 加载失败 / 选择模型）且不能确认。点击模型行立即确认，Enter 确认 hovered 行 + 当前档位，Esc 取消，↑↓ 移动。**弹窗只展示与回传，不写 IPC**；写回走壳的 `setModel` / `setEffort` / `profile.thinking.set`（未改动档位时确认模型不把会话档位误标为显式锁定；切换模型收窄档位时立即按新模型可用档位夹紧）。
- `/model`：四家都作为本地命令打开同一个弹窗（公共 `/model` 永远是菜单首项，选中或手输带参数都打开弹窗，**绝不发给 CLI**）。Claude Code、Codex 现状已是本地 `/model`；Antigravity 由应用新增本地 `/model`（CLI 报告的 12 个命令里没有 `model`）；WorkBuddy 的 `model`、`model:lite`、`model:reasoning` 只在 CLI 的交互终端有效，`codebuddy -p` 下会被当普通提示词发给模型，所以由应用拦下 `/model` 打开弹窗，`model` / `model:lite` / `model:reasoning` 从菜单隐藏，`model:lite`、`model:reasoning` 手输时本地提示“暂不支持该命令：…”并返回，不得透传（`test-results/model-research/report.md` 第 2 节，2026-12-19，不入库）。
- **`/` 弹窗**（`ComposerSlashPopup`）：只列命令（公共 `/model` → 各家 `commands.local` → CLI 报告的命令，按命令名去重、本地优先）；不再内嵌模型组（无 `#model-group` 槽 / `showModelGroup`）；顶部显示分组标题“命令”，`loading=true` 时底部显示加载条（Claude Code / Codex 声明 `slashPopup.loading:true`）；`hidden`（公共默认含 `clear/exit/quit` 并追加各家声明）过滤 CLI 同名命令；`unsupported` 从菜单隐藏、手输本地拦截提示。按键优先级统一为 mention → slash → 输入历史 → 发送。
- **本地命令结果协议**：壳 `sendMessage` 在 trim 后、附件读取前分派 `/` 输入；四种结果 `done`（应用内处理 / toast / 系统消息，不发送）、`passthrough`（原样或改写后发送）、`inject`（替换提示词发送）、`inject_async`（发送前 await handler 得到提示词）；`dispatch` 抛错按 `done` + toast 处理，错误文本绝不发给模型。分派先于回合锁定判定。Claude Code 的 `/memory` `/plugins` `/skills` `/commands` 与 `/clear` `/compact`；Codex 的 13 条（`/new` `/model` `/plan` `/init` `/review` `/diff` `/status` `/goal` `/rename` `/memories` `/permissions` `/plugins` `/skills` + dispatch `/compact` `/clear`）；Antigravity / WorkBuddy 只有公共 `/model` 与 CLI 报告命令（WB 隐藏 `model*`）。
- **占位与空状态**：输入框占位统一 `agent.sendPlaceholderWithEnter` 模板（`发送给 {name}… (Enter 发送，Shift+Enter 换行)`，`name` 为 `profile.placeholderName || profile.title`）；未选目录 / 无会话 / 回合锁定分别用 `agent.selectFolderFirst` / `agent.selectOrNewChat` / `agent.queueMsg`；空状态与延迟历史占位沿用 profile 驱动。发送被拦截的消息保留在对话里并标 `agent.messageNotSent`；配置 / 就绪类拒绝显示 `agent.composerConfigureBeforeSend` + 去配置；账号模式未登录显示登录提示 + 去登录。
- **状态栏**（`StatusBarMetrics`）：模型 pill **四家统一短名**（`statusBar.modelDisplay` 默认 `short`；规则去 `claude-/_` 前缀、截 `-YYYYMMDD`、超 20 截断；旧 `'claude-short'` 兼容映射为 `'short'`）；后台任务计数（仅 Claude Code 声明）、上下文环与用时由真实数据驱动，无数据自然不显示（不灰显）；手动压缩只在 `capabilities.compact`（Claude Code）可点。

**渠道表单的模型区。** 四家统一为「默认模型 + 其他模型（chips，可删）」；渠道表单录入的模型清单就是运行时可选清单（Antigravity 另与会话目录取并集，现状不变）。Codex 的「备选模型 1–3」并入「其他模型」，内置的三条兜底不再显示；Claude Code 的主选择同此，它的 SDK 档位映射折叠为「分档映射（高级）」，槽位改为按 SDK 的 `supportedModels()` 返回的数据驱动（2026-12-19 调研，见附录 M.2；去掉 `reasoning` 槽位，旧数据兼容迁移；新增 `fable` 槽位与 `ANTHROPIC_DEFAULT_FABLE_MODEL`）。「获取模型列表 / 测试连接」升为公共能力，四家都有，位置在模型区右上；两者共用各家 `PROBE_CHANNEL`（同一 `api.probe` 返回值里的 `models`），不新增独立通道：Claude Code 走 Anthropic `GET {base}/v1/models`（去尾 `/v1`、`/messages`），Codex 走 `GET {base}/models`，Antigravity 走 `GET {base}/v1beta/models`，WorkBuddy 走 `GET {base}/models`。

## 4. Provider Settings

四家的逐项对称决定（用词、模型区、环境区、渠道行等）见 [migration-plan.md](./migration-plan.md) 附录 M；下面只记交互契约里随那次决定变了的部分。

### 4.1 公共列表

统一使用（四家 `APISetting.vue` 均改用公共设置件，见 `migration-plan.md` G.1.1）：

- **设置页结构**（`SettingsPageShell`）：顶部（独立窗口）标题 + 关闭；embedded 下不显示 header。区块顺序：运行环境（`CliEnvironmentSetting`）→ 使用方式（仅声明 `usageMethod` 的家）或选项区（仅声明 `options` 的家）→ API 渠道（`ProviderChannelsSettings`）。无选项 / 无使用方式的家不渲染对应区块。
- **头像**：字母圈，回退规则统一为“名称首字母 → 地址首字母（去协议取首字符）→ profile `avatarLetter` → `?`”（大写）；**不再显示列表序号数字**。
- **行内容**：名称（`adapter.name` / 行名称 / `settings.defaultProvider`）与副文案（`adapter.rowDetail` 或“地址 · 默认模型”，缺项单显，兜底 `settings.defaultAddress`）。
- **行操作顺序**：使用中徽章或「启用」→ 编辑 → 复制 → `#row-actions`（Claude Code / Codex 的「从本地配置覆盖」，固定在复制与验证之间）→ 验证（`settings.validateKey`；验证中显示 `settings.validating` 文字 + 转圈，只禁用该按钮）→ 删除。无 `api.probe` 时不渲染验证按钮；`#title-actions`（Claude Code / Codex 的「修复…配置」）仅在声明者渲染。
- 列表底部唯一的“＋ 添加”入口；添加/编辑弹窗及统一的取消、保存和错误反馈；保存按钮 `saving` 时禁用。弹窗用词四家统一为“渠道”：新增渠道 / 编辑渠道 / 确定删除渠道。
- 不保留重复大标题、产品内“像 CC Switch 一样”的说明、顶部与底部重复添加入口、巨大的空状态框和无限向下展开的内联表单。

### 4.2 操作语义

- **添加**：打开弹窗；取消不写库。首次新建且原 active 无效时激活新渠道。
- **编辑**：打开同一弹窗；Key 留空保留原秘密（公共形状不回传 Key，只带 `hasApiKey`）。
- **复制**：立即在原项后生成副本，保留完整配置和秘密；不是打开一个清空 Key 的表单。公共件走 `adapter.cleanProvider`（`clean` 别名）→ 去 id → 名称加“（副本）” → `copyFromId`；主进程按来源 id 复制秘密。
- **删除**：确认后删除，并按 `listPolicy.onDeleteActive` 处理 active：`activate-adjacent`（Claude Code / Codex）优先激活原下标相邻项、越界取末项；`none`（Antigravity / WorkBuddy）不留 active，删除的是当前项时提示 `agent.activeChannelDeleted`。
- **启用**：只改变 active Provider，不顺便覆盖其他配置（Claude/Codex 只写 DB；修复配置与本地配置覆盖仍各自读写官方配置文件）。
- **验证**：公共行验证调用 `api.probe({ providerId, url })`，**绝不传 key**；主进程按已存行取 Key，返回与日志都不含 Key；401/403 显示“API Key 无效或没有权限，请检查当前渠道。”类文案，不显示原始 JSON。2026-12-19 决定把「获取模型列表 / 测试连接」升为四家公共能力（见 §3.4、附录 M.4），表单内两者共用同一探测通道（`fetchModels` 不单设通道）。
- **渠道表单字段顺序（四家统一）**：弹窗头（字母圈头像 + 新增渠道 / 编辑渠道 + 关闭）→ 名称 | 备注（同排两列）→ API Key（统一提示 `settings.apiKeyHintUnified` + 申请链接 `settings.applyApiKey`，占位“已保存 Key；留空保持不变 / 输入 API Key”，eye 显隐）→ 地址（预设 / 自定义；API 格式选择放在地址标题行右侧，仅 `channel.apiFormats` 非空时渲染）→ 模型区（默认模型 + 其他模型 chips，右上「获取模型列表 / 测试连接」，picker 分组）→ 专属字段（各家 `#fields-extra`）→ 权限（`#permissions`；Claude Code 权限策略）→ footer（取消 / 保存）。
- **校验**：名称必填（`agent.channelNameRequired`）、Key 必填除非已有 Key（`agent.apiKeyRequired`）、`requireUrl` 时地址必填（`settings.pleaseSetBaseUrl`）；失败在表单内显示错误行（`data-testid="channel-form-error"`）并 toast，不关闭，不写库。adapter 的 `write` 必须保留未知字段（CC config JSON、CX tomlText/authJson、AGY settingsConfig/noProxy/runMode、WB settingsConfig/permissionMode/api 等）。
- **API 格式**：Codex 有两项 `responses` / `chat`；WorkBuddy 有两项 `openai-completions`（Chat Completions，默认，存量渠道不变）/ `openai-responses`（OpenAI Responses），不提供 Anthropic Messages；随渠道保存（可选字段 `api`，缺省按 Chat）。地址预设按格式筛选；Responses 渠道的输入框与渠道表单可选推理强度，Chat 渠道仍按 §3.2 只留说明；“获取模型列表 / 测试连接”两种格式都请求 `{基址}/models`。
- **多模型**：四家渠道都支持多模型（默认模型 + 其他模型，2026-12-19 决定，附录 M.2）；输入框的模型按钮与弹窗列出渠道声明的全部模型。
- **推理强度字段**：四家统一在专属字段区域；标签走公共 `slashCmd.effort*` 中文名（Claude Code 五档含 max；Codex 受 CLI 版本门控，含 max/ultra 版本提示；Antigravity ACP 运行时档位 + 跟随会话默认；WorkBuddy Chat 渠道显示“由模型服务端决定”说明，Responses 渠道可选档位）。
- **恢复本地配置 / 本地覆盖**：`#title-actions` 的修复按钮（仅声明 `settings.channelRepair` 的 Claude Code / Codex）；行内 `#row-actions` 的「从本地配置覆盖」位置固定；均不改公共表单字段顺序。
- **表单里的型号清单**：Antigravity 渠道表单里可勾选的型号只来自 CLI 会话实际提供的清单（会话能力返回的那份），每组的来源写在清单上方；“获取模型列表”返回的端点清单排在后面、只读——只列名字、不可勾选，说明为“仅供核对，CLI 不认这些名字，不能在这里选”，会话清单拿不到时（还没起过会话）同样只读；与 CLI 清单重名的不再重复列；两份都没有时不显示清单。WorkBuddy 不变：端点清单可勾选（2026-12-18、2026-12-19 用户决定）。

复制秘密必须由主进程按 source id 完成，不向 renderer 返回明文。完整未知字段也必须保留。

### 4.3 鉴权区域

所有 Provider 使用相同的“账号登录 / API Key 渠道”概念和互斥语义，但只展示已经实现的入口（公共 `UsageMethodSection` / `AccountLoginSection`；`enabled=false` 时整个区块不渲染、不灰显）。

- Claude Code / Codex 当前以第三方 API 为主，账号登录未产品化时不得显示假按钮或假状态（profile 不声明 `settings.usageMethod` / `settings.accountLogin`）。
- Antigravity / WorkBuddy 的账号流程可以有不同授权 UI，但状态、错误和切换原则一致：状态机与 IPC 留在各家（`antigravity` / `codeBuddy`），公共件只展示；`AccountLoginSection` 渲染徽章、开始/取消、刷新、提示、授权 URL 卡片（打开授权页 / 复制链接 / 在系统浏览器中打开）、粘贴授权码、错误/提示。
- 默认使用方式由 profile 声明：Antigravity `defaultAuthMode='apiKey'`，WorkBuddy `defaultAuthMode='account'`（2026-12-19 决定）；无存储选择时不落盘，只有用户显式切换才写入（与主进程 `shared/authMode.js` 的 `resolveAuthModeDefault` 一致）。切换仍写 `setAuthMode` 桥并派发 `providerActivated`。
- CC Switch 是导入导出兼容格式，不是产品文案或另一套页面交互。

### 4.4 环境区：CLI 的安装 / 更新

环境区四家都已改用公共骨架（`agentCommon/components/CliEnvironmentSetting.vue` 与 `useCliEnvironmentSetting.js`，Claude Code / Codex 在 Wave 2 切换，见 [migration-plan.md](./migration-plan.md) E.16 / G.1.1）。公共骨架上的契约（2026-12-19）：

- **四家统一的三项**：Node / npm / CLI 版本徽章；`settings.environment.showNpm` 缺省 true，四家都声明 `true`（Claude Code 主进程 `CHECK_ENVIRONMENT` 已返回 npm）；路径行 `showPathRow` 缺省 true，四家都声明 `true`（可查看 / 修改 CLI 路径）；手动 ↻ 通过 `forceRefreshOnManual` 缺省 true（四家都强制刷新，预加载 `claudeCheckEnvironment(forceRefresh)` 已透传参数）。
- **按声明出现。** 下载进度、“取消”按钮、按原因给出的失败文案，只在 panel profile 的 `settings.environment` 声明了 `ipc.installProgress`、`ipc.cancelInstall`、`i18n.installErrors` 时才有；三项都是可选的，缺省等于原行为。Antigravity 声明了（安装是下载一个约 310 MiB 的文件，主进程报得出字节数）；WorkBuddy 没有声明（安装走 npm，没有字节数可报），仍是“安装中…”，没有进度行和“取消”。说明文字 `i18n.note` 按声明显示（Antigravity 安装命令提示 + `#note-append` 指南链接；WorkBuddy CLI 名称说明 `agent.cbCliNameNote`）；Claude Code / Codex 不声明。公共文件里不出现任何 Provider 专属的通道名，也不与四家 id 比较（守卫用例）。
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
- context 与 turn tokens 的视觉区分；
- **模型 pill 四家统一短名**（`modelDisplay='short'` 默认；`claude-opus-4-1-20250805 → opus-4-1`，`gpt-5.2-codex` / `gemini-3.1-pro-preview` 长度 ≤20 保持全名；`full` 显示完整 id；旧 `claude-short` 兼容映射为 `short`）；
- 状态栏上下文环与用时：由 metrics 数据驱动，**无数据自然不显示（不灰显）**。上下文环：Claude Code / Codex / Antigravity 有真实上下文样本；WorkBuddy 的 CLI 录制缺窗口大小，主进程未转发 `contextWindow`，当前不显示（见附录 B）。用时与完成时间（2026-12-22 统一）：四家 `TokenMetaRow` 页脚统一展示真实回合**运行用时**（`⏱ 9.0s` / `⏱ 1m 23s`）与**完成时本地电脑时间**（`🕘 19:45`，跨天显示 `12-22 19:45`，悬停 tooltip 为完整 `YYYY-MM-DD HH:mm:ss`），与 `in / out / cache` 同行紧凑排布、不撑高页脚；数据仅来自主进程真实回合样本或 transcript 真实时间戳（Antigravity `prompt_result` + `turn-duration` `final-merge` 与 `transcript_full.jsonl`；WorkBuddy `result` / `run.startTime` 与 transcript；Claude / Codex 实时与历史恢复），历史记录缺失真实时间戳时不显示、严禁以扫描时间伪造，且不落入 panel state。

它不负责解释任何 Provider 原始 usage 字段。各家的计算方式见 [../token-metrics-contract.md](../token-metrics-contract.md)。

### 5.1 公共助手消息 Markdown 富文本渲染（Mermaid & KaTeX）

四家 Provider 助手消息气泡、轻量 Chat 气泡、方案卡与编排汇报共用 `packages/agent/src/components/agentCommon/render.js` 与 `composables/useRichMarkdownEnhancer.js`：

- **Mermaid 图表（` ```mermaid `）**：
  - **动态懒加载**：通过 `markdown/mermaidRuntime.js` 动态 `import('mermaid')`，独立异步分包，绝不进首屏主包；普通消息（无闭合 Mermaid 块）经 O(1) DOM 检查直接返回，零引擎加载。
  - **流式与后台约束**：流式输出中未闭合的 ` ```mermaid ` 保持轻量源码占位卡片（`data-mermaid-pending="1"`，「生成中…」），不触发渲染也不写缓存；闭合后渲染一次。后台非活跃会话或隐藏容器（`isContainerVisible === false`）不加载也不渲染，切回可见时通过 `IntersectionObserver` 补渲。
  - **主题、缓存与熔断**：跟随四套主题（Dark / Blue / Brown / Light）配色，按 `${theme}:${contentHash}` 维护 LRU SVG 缓存（Owner：`mermaidRuntime.js`，上限 120 条，并发去重），切 Tab / 重新挂载不重复渲染。超过 48KB（`MERMAID_MAX_SOURCE_CHARS`）直接回退源码，与 `highlight.js` 48KB 熔断一致。
  - **安全与容错**：强制 `securityLevel: 'strict'` + SVG 二次纵深消毒（移除 `<script>` / `on*` / `javascript:` / 危险 `<style>`）；语法错误时自动切回源码视图并展示简短错误提示条，绝不阻塞或白屏整条消息。
  - **卡片交互**：右上角统一提供「图 / 源码」切换、放大灯箱（复用 `.cc-img-lightbox` 蒙层并支持缩放与 Esc 关闭）及一键复制原始 Mermaid 源码。
- **KaTeX 数学公式（`$...$` / `$$...$$` / `\(...\)` / `\[...\]`）**：
  - 通过 `markdown/mathRuntime.js` 动态 `import('katex')` 与样式，仅在消息出现真实公式占位时加载；`trust: false`，LRU 缓存上限 500 条（Owner：`mathRuntime.js`，键 `${D|I}:${tex}`）；流式未闭合块级公式按普通文本处理；严格规避货币金额（`$10`、`$100 and $200`）、环境变量（`$HOME`）与行内代码误判。
  - 离线优先原则下不引入需远程服务的 PlantUML 等渲染器。

### 5.2 工具操作工作台（方案 B）

四家消息流统一由公共 `MessageList.vue` 经纯函数 `buildWorkbenchDisplayBlocks()` 投影工具操作，不修改 Provider 主进程、转录或面板持久化消息结构：

- `user` / `assistant` / `system`、协议错误、思考、会话编排、子智能体 / Swarm / Workflow、计划与提问保持独立行；其间连续的读搜、文件修改、命令和其他底层工具聚合为一个工作台，单条底层操作也采用同一形态。
- 运行中默认只挂载最新一步详情；用户查看历史并锁定后不被新步骤抢焦点，可一键回到最新。出现 `pending` 时强制展开并定位审批步骤；段落结束且未手动打开目录时默认收起为摘要条。
- 展开后为左侧步骤目录、右侧单详情舞台。目录默认倒序，可切换时间正序；`#1..#N` 永远表示真实执行次序，不随显示排序编号。分类胶囊直达该类最新步骤，改文件分类汇总增删行数。
- 舞台只复用公共或 Claude 私有 `MessageItem / ToolMessageCard` 的 `stageMode` 详情，不复制 Provider 的 Diff、终端、权限或弹窗逻辑。收起时挂载 0 个详情，展开时最多挂载 1 个。
- 全局外观偏好 `toolDisplayMode=workbench|classic`（默认 `workbench`）控制聚合 / 经典逐行；`toolWorkbenchSortOrder=desc|asc`（默认 `desc`）控制目录排序。组首消息保留既有 `data-msg-id`，组内 ID 通过 `data-msg-ids` 支持锚点回退查找；定位组内消息时同步展开双栏并选中对应步骤。
- 状态圆点动画仅使用 `opacity` / `transform`，四套主题只消费 `--cc-*` 变量；实现归属见 migration-plan 附录 G。
- 流式派生缓存（1.5.5）：`toolWorkbenchModel.mjs` 是工作台步骤 WeakMap 的 owner，key 为消息对象，事实来源仍是 `tab.messages`；签名只读工具身份、状态、路径/命令及正文/Diff 长度等轻量标量，签名变化立即重建，条目随消息对象回收，不设 TTL/容量上限，缓存值只读且 `stepNumber/messageIndex` 每次按分组位置重新组装。`MessageList.vue` 对工作台仅以稳定字符串 `memoKey + toolWorkbenchSortOrder` 驱动 `v-memo`，禁止空对象字面量。`subagentCard.mjs` / `orchestratorCard.mjs` 采用同样的单消息 WeakMap 只读记忆化，输入/结果身份或轻量边界签名变化即失效；编排相对时间的默认签名按分钟分桶，显式 `nowMs` 则按原值失效。
- 后台任务投影先行隔离：`deriveTabBackgroundTasks()` 对 assistant/user、thinking/reasoning 与普通读搜写工具，在读取 `text/content` 前退出；相关后台/销账工具的输入与输出描述符由 `backgroundTasksModel.mjs` 的 WeakMap 持有，key 为消息对象，事实来源为当前 tab 内存运行态，轻量签名变化即重建，随消息回收且无 TTL，缓存值不得被调用方修改。因此正文/思考流式追加本身不应标脏后台任务 computed。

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

没有内容时不展示空 Dock；有相同能力时入口位置和折叠行为保持一致。四家 Provider（Claude Code、Codex、Antigravity、WorkBuddy）均通过 `createStandardTaskSurface()` 声明 `taskSurface`：壳在 TopDock 增加「任务」页签（`getView` 返回 `visible: true` 时），`#task-surface` 插槽默认渲染公共 `agentCommon/components/TaskPanel.vue`（状态机为 `agentCommon/utils/taskPanelState.mjs`，统一消费 `TodoWrite`、`TaskCreate/TaskUpdate/TaskDelete/TaskList`、`update_steps`、ACP `plan`、`update_plan`、`todo_list`），出现新任务自动切到任务页签并展开；无计划/待办内容的普通会话不出现任务页签、不展示空 Dock。消息流内联进度工具卡默认折叠为单行状态轨迹（`ToolPlan.vue` 方案审批卡除外）。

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
