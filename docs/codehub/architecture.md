# codeHub 多 Agent 总体架构

> 更新：2026-12-19  
> 状态：现行边界与目标设计分开标注。目标设计不代表已经实现。  
> 核心目标：支持不设固定数量上限的多 Agent 扩展，同时保留每家协议、交互和计算方式的特色。

## 1. 架构定位

codeHub 不是“四个 Agent 的集合”，而是一个开放式 Agent 平台。Claude Code、Codex、Antigravity、WorkBuddy 是内建 Provider，不是架构允许的全部 Provider。

“无限扩容”指：

- 注册表、协议枚举、设置页、能力矩阵和 UI 不写死 Provider 数量；
- 新增 Provider 不需要在公共组件里增加 `if (provider === ...)`；
- 新能力通过 manifest、adapter 和命名扩展槽接入；
- 测试使用未内置的桩 Provider 验证开放性。

它不指无限并发或无限资源。并发、进程数、内存和速率限制属于独立的资源策略。

## 2. 不变的设计原则

1. **共性交交互换实现，Provider 差异显式声明。** 不复制整个面板或设置页。
2. **统一使用思路，不抹平特色。** 相同能力的位置、状态和操作语义一致；不同能力通过扩展槽呈现。
3. **协议适配与 UI 分离。** ACP、SDK、stream-json 不进入 Vue 组件。
4. **静态声明、运行时能力、会话选择分离。** 不用静态 fallback 冒充运行时能力。
5. **原始数据由 Provider 翻译层解释。** Metrics 和事件渲染不得各自猜测原始字段。
6. **核心 Provider 可独立回退。** 架构迁移不得要求 Claude Code / Codex 同时切换运行时实现。

## 3. 分层

```text
Host / Workbench
  └─ Agent Registry + Component Registry
      └─ Common Feature Domains
         ├─ Composer
         ├─ Provider Settings
         ├─ Metrics Presentation
         ├─ Task Surface / TopDock
         └─ Session / History / Orchestration
            └─ Provider Manifest + Renderer Adapters + Optional Slots
               └─ Main-process Provider Adapters
                  ├─ Auth / Runtime Projection
                  ├─ Request / Event / History Translation
                  ├─ Metrics Translation
                  └─ SDK / CLI / ACP Transport
```

### 3.1 平台层

只包含 Provider 无关能力：

- 注册、IPC 声明、preload 桥、生命周期和资源回收；
- 会话身份、项目、历史、草稿、编排；
- Composer、Provider Settings、Metrics、Task Surface 的公共契约；
- SQLite Provider 渠道、脱敏、导入导出和运行时失效；
- 主题、控件、布局、状态反馈和键盘交互。

### 3.2 Provider 声明层

每个 Provider 提供一份逻辑 manifest，声明：

- 稳定 id、renderer key、显示名、图标、别名和路由兼容；
- transport 类型和会话前缀；
- 鉴权能力及实现状态；
- 模型、思考强度、运行模式的来源与适配器；
- 图片、权限、续聊、编排、Task Surface 等静态能力；
- 设置字段和真正的个性 UI slot；
- Metrics、History、Home、Import/Export 等主进程钩子。

Manifest 是能力索引，不应重新长成一个包含全部业务代码的巨型文件。复杂逻辑放在被引用的 adapter 中。

### 3.3 Provider 适配层

适配器保留每家真实差异：

- SDK / CLI / ACP 连接和进程生命周期；
- 登录、账号状态、API Key 注入；
- 请求参数、模型和思考强度映射；
- 原始事件、历史 transcript、metrics 的翻译；
- 权限、工具卡和专属任务内容。

Provider 不得 import 另一个 Provider 作为“公共底座”。共性代码只能上提到平台层。

### 3.4 IPC：通道组、preload 桥与公共组件怎么取用

通道名只在通道组里登记一次，规则写在 `packages/agent/shared/ipcChannels.js` 的文件头：新 Provider 的通道组是纯数据模块（`packages/agent/shared/channels/<provider>.js`），经 `defineChannelGroup` 生成 `<provider>:<verb>-<noun>` 形式的通道名，每一条同时声明它在 preload 上的桥（`{ api, kind }`，`kind` 缺省是 `invoke`）。两条与公共组件有关的既有事实：

- `kind: 'on'` 的桥返回解绑函数。四家另各有一份 `off<Provider>AgentListeners()`（Antigravity 的由 `defineChannelGroup` 生成，另三家是 `preload/index.js` 里手写的），它对这个组里每个推送通道执行 `removeAllListeners`，清掉的是本窗口渲染进程里的全部监听，别的组件挂的也在内。共用壳在面板卸载时调它（`CliAgentPanelShell.vue` 经 `profile.ipc.offAgentListeners`），同一窗口里共享设置页挂的监听会一起没了；需要长期监听的公共组件要自己在合适的时机重新订阅。
- 公共渲染端文件里不写 Provider 专属的通道名，也不与四家 id 比较；桥的名字由 panel profile 以字符串声明，公共组件经 profile 取用（守卫用例在 `tests/cli-environment-install-progress.test.mjs`）。

以“CLI 安装 / 更新”为例（2026-12-19 现状，Antigravity；`ebd531b`、`6c8f803`、`3cac7ed`）：

| 键 | 通道 | preload 桥（`window.electronAPI.*`） | 方向与形状 |
| --- | --- | --- | --- |
| `INSTALL_CLI` | `antigravity:install-cli` | `antigravityInstallCli` | 渲染端 → 主进程。五种返回值见下 |
| `INSTALL_PROGRESS` | `antigravity:install-progress` | `onAntigravityInstallProgress`，返回解绑函数 | 主进程 → 渲染端，广播到所有窗口 |
| `CANCEL_INSTALL` | `antigravity:cancel-install` | `antigravityCancelInstall` | 渲染端 → 主进程，返回 `{ ok: true }`，没有进行中的安装时 `{ ok: false }` |

`INSTALL_PROGRESS` 的事件有两种。下载进度 `{ phase: 'download', received, total }`：`received` 是字节、只增不减，相邻两次至少隔 400 毫秒，响应体收完时补报一次最终值；`total` 取响应头的 Content-Length，服务端没有声明时是 `null`。结束 `{ phase: 'end', outcome, reason?, code?, message? }`：`outcome` 是 `success`、`cancelled`、`failed` 之一，失败时带的 `reason`、`code`、`message` 与 `INSTALL_CLI` 的返回值相同——没有发起这次安装、只是旁观的设置实例靠它显示失败原因。顺序是先广播 `end`，再返回 `INSTALL_CLI` 的结果。广播而不是只回给发起的那个窗口，是因为共享设置页关掉时实例就被销毁，下载却还在主进程里继续，重新打开的设置页要能看到进度并取消。

`INSTALL_CLI` 的五种返回值：

| 结果 | 形状 |
| --- | --- |
| 成功 | `{ success: true, path, version }` |
| 取消 | `{ success: false, cancelled: true, reason: 'cancelled' }` |
| 失败 | `{ success: false, reason, code, message }`。`reason` 是稳定标识，由 `release.js` 的 `installFailureReason` 给出：`firstByteTimeout`（等到响应头之前到点）、`idleTimeout`（相邻两块数据之间到点）、`tooLarge`、`httpStatus`、`checksumMismatch`、`connectionReset`（连接类错误码、`AbortError`、`aborted`）、`unknown`（其余，保留原始 message） |
| 已在安装 | `{ success: false, inProgress: true, message }` |
| 有运行中的会话 | `{ success: false, message }` |

配套的两处：公共环境检测骨架 `registerCliEnvironmentIpc`（`packages/agent/electron/shared/cliEnvironmentIpc.js`）的返回值多一个 `installing: boolean`，表示此刻是否有安装在进行，别处发起的也算；现在走这个骨架的是 Antigravity 与 WorkBuddy，Claude Code、Codex 的环境检测各自实现（`claudeAgent.js`、`codex/environmentIpc.js`），返回值里没有这个字段；目前只有声明了进度能力的公共环境区读它。下载的上限与超时在 `packages/agent/electron/antigravity/release.js`：上限 1 GiB（响应头的 Content-Length 超限先拒绝，再按累计字节截断），等到响应头 30 秒、之后相邻两块数据之间空闲 60 秒，没有总时限；清单那一次请求仍是 15 秒总时限、64 KiB 上限。

一条既有行为（没有改）：应用内安装固定写官方默认位置 `%LOCALAPPDATA%\agy\bin\agy.exe`（主进程环境变量下的路径，是 `installAntigravityCli` 的 `executablePath` 缺省值，handler 调用时不传），与设置里手动指定的可执行文件路径无关；装完之后应用继续用手动指定的那一个。要不要改见 [migration-plan.md](./migration-plan.md) 附录 B。界面一侧的状态与文案见 [ui-contract.md](./ui-contract.md) §4.4。

## 4. 鉴权：所有 Provider 的对称抽象

### 4.1 产品模型

理论上，每个 Agent 都可以具有两类使用方式：

```text
usageMode = account | apiKey

accountState = {
  status,
  activeAccount?,
  credentialOwner,
  implementationState
}

apiKeyState = {
  providers: [...],
  activeIdx: number
}
```

- **账号登录**：使用官方账号、订阅或组织身份。凭据由 CLI 或安全的账号宿主管理，不进入 renderer。
- **API Key 渠道**：使用 active Provider 的 Key、端点、模型和连接配置。官方端点、自定义端点和内部部署端点都属于这一类。
- “反代”是部署方式，不是与账号/API Key 并列的第三种产品鉴权。

当前产品主要使用第三方 API，因此 Claude Code / Codex 的账号登录尚未产品化；这是实现范围，不是底座限制，也不是“它们没有账号概念”。

### 4.2 能力声明必须区分三件事

```text
officialSupport: yes | no | unknown
implementation: implemented | not-implemented | not-applicable
visibility: 仅由实现状态与产品开关派生
```

不得把 `not-implemented` 写成 `officialSupport=no`。未实现账号登录时隐藏入口，不展示假的“未登录”或“已登录”。

本期账号适配器可以只支持 CLI 自己管理的一个活动账号；公共模型不假设未来永远只有单账号，也不在当前提供多账号管理 UI。

### 4.3 运行时互斥是硬契约

- `account` 模式只使用账号适配器，清理 API Key 环境，不读取 active API 渠道。
- `apiKey` 模式只使用 active Provider，不调用账号探针，不回退官方账号登录。
- 无 active Provider 或 active Provider 缺 Key 时 fail closed。
- 切换模式不删除渠道，也不自动登出账号。
- transport fingerprint 必须覆盖鉴权方式、凭据版本、端点和代理相关配置；变化后旧 transport 不得复用。
- CC Switch `official` 账号卡不能导入成 API Provider；API 导入也不能伪造账号登录状态。
- 读取模型与思考强度能力不得触发账号登录：账号模式先用只读的登录状态做闸门，未登录不发起读取；传输层检测到登录输出必须立即终止进程。读取规则见 [migration-plan.md](./migration-plan.md) 附录 A.2。

## 5. 模型与思考强度是一等能力

公共领域使用 `reasoning` 表示思考/推理强度，Provider 可映射为自己的名称：

| Provider | 当前映射与来源 | 契约 |
| --- | --- | --- |
| Claude Code | `effortLevel` / 静态声明与模型门控 | 保留既有档位和会话选择语义 |
| Codex | `reasoningEffort`，受 CLI 版本与模型能力约束 | `max` / `ultra` 等不能由别家列表决定 |
| Antigravity | ACP `thought_level` / `configOptions` 与 `availableModels` | 运行时返回为权威，模型变化后重新计算 |
| WorkBuddy | CLI `--effort` | CLI 2.185.0 已实测支持 `minimal/low/medium/high/xhigh/max`。账号目录里各模型支持的档位不同，是否按模型门控待用户决定（见 migration-plan.md 附录 B） |

`minimal` 是极低思考强度，不是“没有 effort”。WorkBuddy 的六档必须保留。实测（2026-12-18）：CLI 收下这六个值，但应用的 API Key 渠道只注入两个环境变量，`--effort` 到不了请求；要让档位生效先得有型号配置，见 [migration-plan.md](./migration-plan.md) 附录 I.4。

公共 `reasoning.source` 可包括：

- `static`：有证据的固定选项；
- `cli-runtime`：由 CLI 版本、help 或能力探测决定；
- `acp-runtime`：由 ACP 会话能力决定；
- `model-config`：由当前模型配置决定；
- `none`：只有确认当前 Provider/模型确实没有该能力时才允许使用。

不得再用 `none` 作为未调研时的默认值。新 Provider 必须给出思考强度的能力证据；未加载时显示加载/不可用状态，不能猜测或借用其他 Agent 的档位。

模型和 reasoning 的运行时能力必须在首次发送前可加载；用户显式选择要进入真实请求，未显式选择的会话才跟随 Provider 新默认值。账号模式未登录时无法读取，此时显示“登录后可选”；这是实现边界，不是回退到静态列表。

模型列表不写死在代码里：账号登录后主动读取一次，以运行时返回的真实来源为准。Antigravity 读取 ACP 会话返回；WorkBuddy 在账号模式读取 CLI 保存的官方目录，在 API Key 模式使用渠道声明。读取规则与实测证据见 [migration-plan.md](./migration-plan.md) 附录 A.2。Antigravity 的会话清单在交给界面前按渠道端点隐藏在 MindCraft 模型服务上不可用的型号（`67cb680`）；型号、档位、默认值的事实和理由见同一文件的附录 J。

模型与档位的录入四家统一为「默认模型 + 其他模型」，选择入口统一为输入框右侧的模型按钮与 `/model` 打开的「模型与思考强度」弹窗（2026-12-19 与用户讨论后定，见 [migration-plan.md](./migration-plan.md) 附录 M）。Claude Code 的模型槽位改由 Agent SDK 的 `supportedModels()` 返回的数据驱动（2026-12-19 调研，`test-results/model-research/report.md` 第 1 节：主进程用短生命周期 `query()` 加 `pathToClaudeCodeExecutable` 指向系统 CLI 即可拿到，不联网、不要 Key；返回 `default / opus / fable / sonnet / haiku`，反映 `ANTHROPIC_DEFAULT_*_MODEL` 映射；新增 `fable` 槽位，去掉应用里的 `reasoning` 槽位与 `ANTHROPIC_REASONING_MODEL`，旧数据兼容迁移），Codex 的备用模型并入“其他模型”，内置的三条兜底不再显示。

## 6. 共性 UI 与个性扩展

Composer、Provider Settings、Metrics Presentation 和 Task Surface 都是平台能力域。每个能力域拥有：

- 一个公共 UI 骨架；
- 一个明确的状态/controller 契约；
- 一组 Provider adapter；
- 必要的命名 slot。

具体交互见 [ui-contract.md](./ui-contract.md)。

不得创建一个包含所有 Provider 分支的超大设置组件或 Composer。Provider 的特色通过 adapter 和 slot 接入，不通过复制页面或公共组件内的名称判断接入。

底座可以多做一些功能，对用不到的家按声明不显示（不渲染，也不灰显占位）；同一种能力在任何一家的位置与样式相同（2026-12-19 用户补充）。只有一家用的语义留在那家目录，底座只给钩子或挂载点，不写“如果是某一家”。底座的每个能力在四家的声明情况记在 [migration-plan.md](./migration-plan.md) 附录 M 的能力矩阵里，新增能力必须填这一行。

## 7. Metrics：翻译层与表示层分离

```text
Provider raw event / transcript
  → Provider Metrics Translator
  → Canonical MetricSample
  → Turn / Session / Home state owner
  → Presentation Snapshot
  → StatusBar / TokenMetaRow / Home / History
```

- **翻译层**保留每家的原始字段、累计/单轮、delta/snapshot、context 和时间语义。
- **状态层**维护 turn/session 边界、live/final、去重、恢复和所有权。
- **表示层**只消费标准快照，负责展示、格式化和动画，不理解 Provider 原始字段。

统一 UI 语义不等于统一计算公式。Claude Code / Codex 当前已稳定的公式必须作为兼容基线，不得为了接入公共表示层而重写。详细契约见 [../token-metrics-contract.md](../token-metrics-contract.md)。

## 8. 当前现状与目标差距

### 已有基础

- 主进程 Provider 注册、声明式通道和 preload 桥已具规模；
- 编排、存储、DB、导入导出、会话索引、首页用量等数据面能力已大量表驱动；
- WorkBuddy / Antigravity 已使用部分公共面板设施；
- Metrics 已有稳定的 Provider 语义和公共展示组件。

### 尚未完成

- Renderer 组件映射、panel profile、Composer 和 Settings 仍有独立手工接入；
- Claude Code / Codex 的面板、工具栏、`/` 与 `@` 弹层、渠道表单仍是各自的私有实现，任务条、技能、插件还没有公共件；逐部件的公共实现路径、允许 Provider 自带的部分、欠着的私有副本和守卫规则见 [migration-plan.md](./migration-plan.md) 附录 G；
- 现有桩 Provider 测试主要覆盖主进程和数据面，不等于 UI 自动接入；
- Composer 的运行时模型首次加载、Provider CRUD 交互和视觉一致性未形成统一契约；
- Task Surface / Taskbar 需要统一术语和扩展边界；
- 能力矩阵尚未完整覆盖 UI、会话 Metrics 和真实 Electron 生命周期。

因此，`BASELINE=[]`、注册测试全绿或 H 系列清单无缺口，只能说明其声明范围，不能宣称“新 Provider 注册后整个产品自动接入”。

## 9. 兼容与迁移

迁移采用 strangler 方式：公共契约先行、适配器隔离、每次只切换一个 Provider、旧实现可回退。Claude Code / Codex 的稳定 transport、鉴权、会话和 Metrics 公式不是本轮重写对象。

具体阶段、门禁与回退见 [migration-plan.md](./migration-plan.md)。
