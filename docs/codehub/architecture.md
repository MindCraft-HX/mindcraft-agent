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

渲染端的 UI 面板还有一份纯数据 profile（`<provider>/panelProfile.mjs`，经 `agentCommon/components/cliAgentPanelProfile.mjs` 的 `createCliAgentPanelProfile()` 校验 / 归一；可被 Node 直接 import，不 import `.vue`）。自 2026-12-19 四家 UI 对称统一（migration-plan E.16）起，profile 除既有 `capabilities` / `runModes` / `effort` / `channel` / `metrics` 外还声明：`toolbar`、`entries`（加号菜单）、`sessionControls`（会话选项弹层）、`commands`（本地命令与分派）、`slashPopup`、`modelPalette`、`thinking`、`taskSurface`、`statusBar`、`history.formatTitle/deferred`、`projectSettings` + hooks、`planOverview`、`firstUseCheck`、`avatarLetter`、`listPolicy`、`channelDefaults`、`channelAdapter`、`keyApplyUrl`、`settings.{usageMethod,accountLogin,options,channelRepair,environment}` 与 `ipc` 桥名。字段全部可选，缺省等于不声明（不渲染、不灰显占位）；公共壳与公共设置件只按声明渲染，不出现 Provider 名称分支。声明契约与逐项取值见 `test-results/ui-symmetry/contract.md`（不入库）与 migration-plan 附录 M.5。自 2026-12-21 起，`runModes[].semantic` 使用 `agentCommon/utils/runModePresentation.mjs` 的共享显示语义与顺序（Claude Code / Antigravity 声明 `auto / ask / plan` 三档，Codex / WorkBuddy 声明 `auto / readOnly` 两档）；Provider 自己保留存储 id 和请求映射，自动模式在有声明时永远为第一项及默认/fallback。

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

**2026-12-19 新增的渠道 IPC（Wave 1 B3，几何集中在 `packages/agent/shared/ipcChannels.js` 与 `preload/index.js`，已过 `ipc-channel-registry` / `provider-stub-registration`）**：

| 通道 | 家 | preload 桥 | 用途 |
| --- | --- | --- | --- |
| `CLAUDE_CHANNELS.PROBE_CHANNEL` (`claude-probe-channel`) | Claude | `claudeProbeChannel(payload)` | `api.probe({ providerId?, url?, key? })`：已存渠道验证只传 `providerId` / `url`（不传 key，主进程按 id 取已存 Key）；表单草稿测试 / 获取模型列表可传新输入的 `key`。公共 `electron/shared/channelProbe.js` 只提供 `protocol: 'anthropic' \| 'openai' \| 'gemini'` 的协议核心，每家 handler 读自己的已存渠道再调用；返回 `{ ok, status, elapsed, models, error }`，返回值与日志都不含 Key |
| `CODEX_CHANNELS.PROBE_CHANNEL` (`codex-probe-channel`) | Codex | `codexProbeChannel(payload)` | 同上（`openai` 协议，读 Codex 原始 provider 行） |
| `CLAUDE_CHANNELS.GET_PROVIDERS_PUBLIC` (`claude-get-providers-public`) | Claude | `claudeGetPublicProviders()` | 公开形状：`key:''`、`hasApiKey`，脱敏 `config.env` 的凭据，保留未知字段 |
| `CLAUDE_CHANNELS.GET_SUPPORTED_MODELS` (`claude-get-supported-models`) | Claude | `claudeGetSupportedModels()` | 短生命周期 SDK `query()`（指向系统 CLI）+ `supportedModels()`；超时 4s、按 CLI 路径 / 版本缓存（成功 30 分钟 / 失败 10 秒）、静态兜底 `haiku/sonnet/opus/fable`；不传 Key、不发模型请求；返回 `{ ok, tiers, source, cliVersion, error? }` |
| `CODEX_CHANNELS.GET_PROVIDERS_PUBLIC` / `ACTIVATE_PROVIDER` | Codex | `codexGetPublicProviders()` / `codexActivateProvider(data)` | 公开渠道形状（脱敏内嵌 bearer token）；`ACTIVATE_PROVIDER` 是唯一改 activeIdx 的通道（`SET_PROVIDERS` 保留旧适配但只写表） |

`fetchModels` 不新增独立通道：与“测试连接”共用各家的 `PROBE_CHANNEL` 返回的 `models`。`GET_PROVIDERS`（Claude/Codex 旧形状，含明文 key）在 C 块切设置页后保留兼容，待旧页面调用方清零后删除。旧 `VALIDATE_KEY` 同样保留兼容，新页面一律用 `probe`。

**2026-12-22 新增的渠道额度与订阅查询 IPC（`packages/agent/electron/shared/channelQuota.js`）**：

| 通道 | 家 | preload 桥 | 用途 |
| --- | --- | --- | --- |
| `CLAUDE_CHANNELS.QUERY_QUOTA` (`claude-query-quota`) | Claude | `claudeQueryQuota(payload)` | 按当前激活渠道查询套餐层级、窗口配额与余额；渲染端仅传 `{ force?: boolean, model?: string }`（`model` 为当前会话模型，公共壳经 `quotaQueryModel` 透传；缺省时主进程回落 `payload?.model \|\| runtime.model`），不传密钥；四家通道同一入参约定 |
| `CODEX_CHANNELS.QUERY_QUOTA` (`codex-query-quota`) | Codex | `codexQueryQuota(payload)` | 同上（读取 Codex 当前激活渠道或本地激活凭据） |
| `ANTIGRAVITY_CHANNELS.QUERY_QUOTA` (`antigravity:query-quota`) | Antigravity | `antigravityQueryQuota(payload)` | `account` 模式按只读登录态门控调用 `agy usage --json`；`apiKey` 模式读取当前激活渠道查询 |
| `CODEBUDDY_CHANNELS.QUERY_QUOTA` (`codebuddy:query-quota`) | WorkBuddy | `codebuddyQueryQuota(payload)` | `apiKey` 模式读取当前激活渠道查询；`account` 模式无公开剩余总额度命令时如实返回 `unsupported` |

**额度查询缓存契约（六要素，与 `TurnStore` / `StatusBarMetrics` 严格解耦）**：

- **Owner**：主进程 `packages/agent/electron/shared/channelQuota.js` 进程内有界 `Map`（不入 SQLite、不写 `panelState`、不进入 `MetricSample` / `TurnStore`）。
- **Key**：`sha256(provider + '|' + authMode + '|' + activeChannelId + '|' + normalizedBaseUrl + '|' + sha256(secretOrAccount))`；密钥明文不进缓存键，旋转密钥或切换渠道自动派生新键。`codingplan_v1`（`/codingplan_v1` 与 `/antigravity` 内部反代，adapter `mindcraft-internal-antigravity`）是多供应商共享池，缓存键额外追加 `|model`（会话模型小写）这一维：同一把 Key 下 `glm-5.4`、`gpt-5.4`、`claude-sonnet-5-5` 各自独立缓存、互不覆盖；其余 adapter 的额度与模型无关，不追加该维。
- **Source of truth**：当前生效鉴权模式下的上游实时配额/余额端点（`apiKey` 模式按 `baseUrl` 路由 Kimi Coding Plan `/coding/v1/usages`、智谱 GLM `/api/monitor/usage/quota/limit` + `/api/biz/customer-package-reset/list`、MiniMax Coding Plan、DeepSeek/Moonshot/MindCraft `/user/balance` 及 Antigravity 内部反代快照结构；`account` 模式仅走对应官方只读账号配额命令，严守 `account | apiKey` 互斥，不再在 `claudeMetrics.pollMetrics` 中无条件暗查 `~/.claude/.credentials.json`）。
- **`codingplan_v1` 共享池选池（`selectQuotaPoolItem`，防串台）**：池内 `items[]` 按 `provider` 归一（别名与 `zhipu-coding-plan` / `kimi-coding` / `codex-plan` 等套餐后缀均归到标准 provider key；`provider` 缺失时依次按 `provider_label` / `plan_label` 推断厂商）后，用会话模型分三级选条目：① 可用条目（非 `disabled` / `error`）按 `supported_models` → 厂商打分取最高分并优先非 `exhausted`；② 可用条目全 0 分时回退全量再打分，目标厂商条目即使处于 `error` / `disabled` 也如实返回它自身；③ 全量仍 0 分、模型可明确识别厂商且池内条目都显式声明了别家厂商时，返回该厂商的 `auth_or_plan_mismatch` 错误态（`planName` 仍为该厂商套餐名）。任何一级都不得静默回落到 `items[0]` / `activeItems[0]` 把别家套餐（如 `ChatGPT Plus`）当成当前模型的额度展示；池内存在无 `provider` 的旧版兼容条目时维持旧行为（按 Antigravity 池处理）。
- **智谱额度解析口径**（直连 `parseZhipuCodingPayload` 与池内 `targetProvider === 'zhipu'` 共用）：周窗口 = `unit === 6`，或 `number === 7 && unit !== 3`（含 `unit` 4 / 5 的天单位 × 7，以及无 `unit` 的 7），5 小时窗口 = `unit === 3` 或无 `unit` 且 `number === 5`，二者互斥，周窗口不得因无 5h 槽位而落入 `five_hour`；`currentValue` 缺失按 `usage − remaining` 推导，上游 `percentage` 为整数截断的 `0` 而已用量 > 0 时改用 `current / usage` 保留小数百分比；`nextResetTime` 兼容毫秒时间戳与 `'YYYY-MM-DD HH:mm:ss'` / ISO 字符串。池条目未带任何窗口数组但自带原生 `data.limits` / `limits` 时直接复用直连解析器。池内 `quotas[]` 行在未带 `window` 时依次参考 `unit` / `number`、`label` 里的明确周期词（本周额度 / 5 小时额度 / 每日额度 / 每小时额度 / 总额度），最后才回落数组名 `sourceHint`，避免周额度被当成第二个 5 小时分桶。重置卡：`reset_cards_reported: false` 且 `reset_cards` 为空数组视为「上游未上报」，不渲染「重置卡库存 / 暂无可用重置卡」；`reset_cards_reported: true`、非空数组与原生 `bankedResets` 维持原样。
- **Timeout & Limit**：单次网络/CLI 请求超时 8s；成功结果 TTL 60s；`force: true` 手动刷新受 10s 最小防抖冷却保护（HTTP 429 遵守 `Retry-After`，上限 5 分钟）；LRU 容量上限 24 条；并发请求经 `trackDedup()` 按缓存键合并。
- **Invalidation**：切换启用渠道（`ACTIVATE_PROVIDER`）、保存渠道列表（`SET_PROVIDERS`）、切换 `authMode` 或登出账号时调用 `invalidateProviderQuotaCache(provider)` 立即失效；渲染端收到 `providerActivated` 同步清空当前浮层旧快照。**切换会话模型**（公共壳 `quotaQueryModel` 变化）时渲染端同步作废旧快照（请求序号 +1，在途旧响应丢弃）并按新模型重算缓存键：同一会话内切模型且额度浮层打开时立即按新模型自动刷新；浮层关闭时零自动请求，切到模型不同的会话同样只作废旧快照、不自动请求（浮层随后被会话切换关闭），守住切会话零网络开销契约。
- **Mutation policy**：纯只读查询（绝不触发 `POST /use` 消耗重置卡或发起交互登录）；命中缓存不写磁盘、不触发会话扫描或额外 IPC；所有返回值与错误文本经秘密脱敏，绝不回显 API Key、前缀、后缀或长度。

**2026-12-25 双向弹性历史按页加载与 DOM 回收缓存契约（`packages/agent/src/components/agentCommon/utils/elasticHistoryWindow.mjs`）**：

四家智能体在公共壳 `CliAgentPanelShell.vue` 上统一采用「尾窗首屏 + 上滑/点击按页加载 + 零跳动视口锚定 + 回底/发送/切会话自动回收 DOM」模型；后端分页（Claude Code / Codex `readSessionFileRange` 按页透传，Codex 统一采用尾向 UI 消息边界切片）与全量尾窗分流（Antigravity / WorkBuddy）共用同一缓冲契约：

- **Owner**：每个 `CliAgentPanelShell` 实例持有的 `createElasticHistoryWindow({ maxSessions: 8, maxBufferedPerSession: 1200, baseLimit: 60, expandedLimit: 1200 })` 纯内存实例（绝不写入 `panel-state` / SQLite）。
- **Key**：`chat.id`（字符串化）。
- **Source of truth**：磁盘 transcript + 当前会话已生成但被窗口回收的早期 UI 消息（运行期高水位裁剪或回底回收的头部消息按时间顺序并入该会话 `olderBuffer` 尾部，按 `id` 去重）。
- **Invalidation**：会话删除、删除项目、关闭全部项目、清空/重置或面板卸载时清除对应或全部条目；LRU 淘汰后用户再次上滑时自动走 `getSession` 从磁盘重新水合并对齐前缀。
- **Limit**：LRU 最多保留 `8` 个会话、单会话缓冲池上限 `1200` 条非响应式消息对象（超出时裁剪最早头部并标记 `bufferTruncated = true`），展开态 DOM 上限 `MAX_EXPANDED_MESSAGES = 1200`；点击「↓ 回到底部」、发送新消息或切走会话 Tab 时自动回收到基础窗口 `60` 条并将多余头部放回 `olderBuffer`，上滑阅读展开态期间免受普通 `60` 条运行期裁剪。
- **Mutation policy**：通过 `toRaw` / `markRaw` 脱离 Vue 响应式持有纯消息对象数组，缓冲池命中零磁盘写入、零额外扫描、零 IPC（`<1ms` 恢复）。

**公共渲染端如何取桥与临时桥债务**：公共壳 / 公共组件不写通道名，只用 profile 的 `ipc` 逻辑键（如 `getProviders`、`probeChannel`、`setAuthMode`、`getLoginStatus`、`startLogin` 等）经 `invoke(...)` 查 `window.electronAPI[profile.ipc[name]]`。当前 `CliAgentPanelShell.vue` 没有可注入的 invoke/listen 钩子，而 Electron contextBridge 暴露的 `electronAPI` 是 frozen / non-extensible；Claude 与 Codex 的 `shellAdapters.mjs` 因此把 provider 专属 `*Shell*` 桥（`scanSessions` / `getSession` / `agentQuery` / `onAgentMetrics`）临时以非枚举属性挂到 `electronAPI` 的原型（Electron 下即 `Object.prototype`），卸载时按值删除。**这是临时 workaround，下一阶段（D 阶段）必须在公共壳/profile 提供桥工厂或原生 IPC 声明后替换并移除**（migration-plan 附录 B）。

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
- **默认使用方式由 profile 声明（2026-12-19）**：Antigravity 默认 `apiKey`，WorkBuddy 默认 `account`；无存储选择时不落盘，只有用户显式切换才持久化（主进程 `shared/authMode.js` 的 `resolveAuthModeDefault(defaultMode)` 与 profile 声明一致；覆盖早期“统一默认 apiKey”的旧描述）。Claude Code / Codex 不声明使用方式区（只有 API Key 渠道）。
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
| Claude Code | `effortLevel`；profile `effort.source='static'`，五档 `low / medium / high / xhigh / max` | 保留既有档位和会话选择语义；Thinking 开关在公共 `ModelPalette` 内（`capabilities.thinking`） |
| Codex | `reasoningEffort`；profile `effort.source='cli-version'`，基础 `minimal / low / medium / high / xhigh` + `gatedOptions`：`max` / `ultra`（`minVersion 0.162.0`，`supportsCodexMaxUltraReasoningEffort`） | `max` / `ultra` 等不能由别家列表决定；版本门控提示显示在弹窗档位下方 |
| Antigravity | ACP `thought_level` / `configOptions` 与 `availableModels`；profile `effort.source='acp-runtime'`（`configOption:'thought_level'`、`modelsOption:'availableModels'`） | 运行时返回为权威：ACP `session/new`（含只读能力探测）从内置 `gemini-3.1-pro · low` 启动时，`configOptions[thought_level].options` 仅含初始模型的两档，按模型可选档位须由 `configOptions[model].options` 基名与 `models.availableModels`（「基名-档位」）联合推导并按强度升序排列；只读探测回灌未绑定会话时不得覆盖渠道默认思考强度（API Key 渠道未指定时跟随默认 `high`）或会话显式选择；档位标签走公共 `slashCmd.effort*` |
| WorkBuddy | CLI `--effort`；profile `effort.source='static'` 六档 + `apiKeyModeNote:'agent.effortDecidedByServer'`（API Key / Chat 渠道档位到不了请求，服务端决定；Responses 渠道可用） | CLI 2.185.0 已实测支持 `minimal/low/medium/high/xhigh/max`。账号目录里各模型支持的档位不同，是否按模型门控待用户决定（见 migration-plan.md 附录 B）；`fallbackModel` 不做对称 |

四家模型录入与选择统一为「默认模型 + 其他模型」，入口是工具栏模型按钮与 `/model` 打开的公共「模型与思考强度」弹窗（`ModelPalette`；只展示和回传，写回由壳走 `profile.onModelChange` / `onEffortChange`）；档位标签四家共用 `slashCmd.effort*`，发给 CLI 的值仍为英文。Claude Code 的模型槽位改由 Agent SDK `supportedModels()` 驱动（`haiku / sonnet / opus / fable`），`reasoning` 槽位与 `ANTHROPIC_REASONING_MODEL` 已移除并兼容迁移，新增 `fable` 与 `ANTHROPIC_DEFAULT_FABLE_MODEL`；Codex 的备用模型并入其他模型、内置三条兜底不再显示。

`minimal` 是极低思考强度，不是“没有 effort”。WorkBuddy 的六档必须保留。实测（2026-12-18）：CLI 收下这六个值，但应用的 API Key 渠道只注入两个环境变量，`--effort` 到不了请求；要让档位生效先得有型号配置，见 [migration-plan.md](./migration-plan.md) 附录 I.4。

公共 `reasoning.source` 可包括：

- `static`：有证据的固定选项；
- `cli-runtime`：由 CLI 版本、help 或能力探测决定；
- `acp-runtime`：由 ACP 会话能力决定；
- `model-config`：由当前模型配置决定；
- `none`：只有确认当前 Provider/模型确实没有该能力时才允许使用。

不得再用 `none` 作为未调研时的默认值。新 Provider 必须给出思考强度的能力证据；未加载时显示加载/不可用状态，不能猜测或借用其他 Agent 的档位。

模型和 reasoning 的运行时能力必须在首次发送前可加载；用户显式选择要进入真实请求，未显式选择的会话才跟随 Provider 新默认值。账号模式未登录时无法读取，此时显示“登录后可选”；这是实现边界，不是回退到静态列表。

模型列表不写死在代码里：账号登录后主动读取一次，以运行时返回的真实来源为准。Antigravity 读取 ACP 会话返回；WorkBuddy 在账号模式读取 CLI 保存的官方目录，在 API Key 模式使用渠道声明。读取规则与实测证据见 [migration-plan.md](./migration-plan.md) 附录 A.2。Antigravity 的会话清单在交给界面前按渠道端点隐藏在 MindCraft 模型服务上不可用的型号（`67cb680`）；当 API Key 渠道指向 MindCraft 模型服务或声明了桥接 Claude 型号时，主进程通过本地 `127.0.0.1` 流式回环桥（`antigravity/claudeRelayProxy.js`）以三档载体模型 `gemini-4-carbon` 透明映射 `claude-sonnet-5-5`（`Claude Sonnet 5.5`）与 `claude-opus-5-5`（`Claude Opus 5.5`）及其 `low / medium / high` 后缀，界面与状态栏全程保持真实 Claude 基名而不被载体名回写污染；型号、档位、默认值的事实和理由见同一文件的附录 J。

模型与档位的录入四家统一为「默认模型 + 其他模型」，选择入口统一为输入框右侧的模型按钮与 `/model` 打开的「模型与思考强度」弹窗（2026-12-19 与用户讨论后定，见 [migration-plan.md](./migration-plan.md) 附录 M）。Claude Code 的模型槽位改由 Agent SDK 的 `supportedModels()` 返回的数据驱动（2026-12-19 调研，`test-results/model-research/report.md` 第 1 节：主进程用短生命周期 `query()` 加 `pathToClaudeCodeExecutable` 指向系统 CLI 即可拿到，不联网、不要 Key；返回 `default / opus / fable / sonnet / haiku`，反映 `ANTHROPIC_DEFAULT_*_MODEL` 映射；新增 `fable` 槽位，去掉应用里的 `reasoning` 槽位与 `ANTHROPIC_REASONING_MODEL`，旧数据兼容迁移），Codex 的备用模型并入“其他模型”，内置的三条兜底不再显示。

## 6. 共性 UI 与个性扩展

Composer、Provider Settings、Metrics Presentation 和 Task Surface 都是平台能力域。每个能力域拥有：

- 一个公共 UI 骨架；
- 一个明确的状态/controller 契约；
- 一组 Provider adapter；
- 必要的命名 slot。

具体交互见 [ui-contract.md](./ui-contract.md)。

四家面板现已全部是 `<CliAgentPanelShell :profile="…" :settings-component="APISetting">` wrapper（2026-12-19，E.16）：公共壳提供 `#task-surface` 与 `#dialogs` 具名槽；设置页使用公共 `SettingsPageShell` / `CliEnvironmentSetting` / `SettingsOptionsSection` / `UsageMethodSection` / `AccountLoginSection` / `ProviderChannelsSettings` / `ProviderChannelForm` + `channelFields/*`；插件 / 技能 / 会话指令管理器在 `agentCommon/components/managers/`。各家只保留 profile、shellAdapters（CC/CX 临时桥）、`utils/*PanelRuntime.mjs`、各家 `utils/channelAdapter.mjs`、CC 的 `ChannelTierMapping.vue` / `ClaudeChannelFields.vue`、CX 的 `CodexChannelFields.vue` 与专属对话框、任务条等。归属与剩余欠账见 [migration-plan.md](./migration-plan.md) G.1.1。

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

- 主进程 Provider 注册、声明式通道和 preload 桥已具规模；新增渠道 probe / public providers / supportedModels / activate 通道（E.16）；
- 编排、存储、DB、导入导出、会话索引、首页用量等数据面能力已大量表驱动；
- 四家面板都已使用公共壳 `CliAgentPanelShell` + 各自 `panelProfile.mjs`，四家设置页都使用公共设置件（2026-12-19，migration-plan E.16 / G.1.1）；
- Metrics 已有稳定的 Provider 语义和公共展示组件；
- 新增桩 Provider 契约测试（只靠 profile 声明渲染公共 UI 能力）与四家 profile ↔ 附录 M.5 能力矩阵对照测试（D1）；能力矩阵里“不声明不渲染、不灰显占位”由壳 / 设置公共件门控测试锁定。

### 尚未完成

- 公共壳缺 provider 专属 `scanSessions/getSession/agentQuery/onAgentMetrics` 注入点，Claude/Codex 目前用临时 `Object.prototype` 桥（下一阶段必须替换）；
- 壳 `onAgentEvent` 缺诊断上报；`resolveEffortOptions` 的 `supportsOption` 读写不一致；`handleProviderActivated` 对所有未锁定会话统一应用默认选择；`ProviderChannelsSettings` 的 adapter 方法名 `cleanProvider` vs 契约 `clean` 与旧 `kind` 兼容 shim / provider 名字面量仍待清理；
- Claude/Codex 语言包缺键；Claude 公共壳的 MessageList 注入点、metrics 查询 IPC / 历史分页、compaction 状态、管理实例 ref、非图片附件发送等缺口；
- WorkBuddy 上下文环仍无数据；Antigravity 页脚 `durationMs` 缺口；`buildCodexActiveModelSet` 只扫描前 3 个 `alternativeModels` 与兜底模型；
- 仍被测试当源码读取的 7 个旧私有面板/表单文件待测试迁移后删除；
- 真实 Electron 生命周期（含截图 / 真实渠道回归）仍按 ui-contract §7 由验收环境覆盖，自动化测试全绿不等于视觉与真实渠道验收通过。

因此，`BASELINE=[]`、注册测试全绿或 H 系列清单无缺口，只能说明其声明范围，不能宣称“新 Provider 注册后整个产品自动接入”。详细跟进项见 [migration-plan.md](./migration-plan.md) 附录 B。

## 9. 兼容与迁移

迁移采用 strangler 方式：公共契约先行、适配器隔离、每次只切换一个 Provider、旧实现可回退。Claude Code / Codex 的稳定 transport、鉴权、会话和 Metrics 公式不是本轮重写对象。

具体阶段、门禁与回退见 [migration-plan.md](./migration-plan.md)。
