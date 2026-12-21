# Provider 接入指南（codeHub Agent 接入契约）

> 更新：2026-12-17  
> 状态：当前接入指南。明确区分已经具备的主进程设施与待完成的 UI/开放扩展契约。  
> 架构说明：[codehub/architecture.md](./codehub/architecture.md)  
> 迁移门禁：[codehub/migration-plan.md](./codehub/migration-plan.md)

## 1. 接入目标

新增一个 Agent 时，接入者应只提供：

1. **Manifest**：身份、能力、鉴权、模型、思考强度、UI slot 和生命周期声明。
2. **Renderer Adapter**：运行时选项、事件和个性 UI 的适配。
3. **Main Adapter**：transport、鉴权、请求、历史、Metrics 和存储转换。
4. **差异测试与证据**：真实 fixtures、行为测试、真实 Electron 和 CLI 验收。

目标是不设 Provider 数量上限，不在公共代码里增加 Provider 名称分支。当前主进程注册已较完整，但 renderer 组件映射、Composer 和 Settings 尚未全部自动派生，不能宣称“一行注册后整个产品自动出现”。

## 2. Provider 类型与传输

| 类型 | 例子 | 适配重点 |
| --- | --- | --- |
| SDK 型 | Claude Code | 官方 SDK 控制面、外部 CLI、权限和 session ownership |
| CLI stream-json 型 | Codex、WorkBuddy | 子进程、JSONL、请求参数、终态和 transcript |
| ACP 型 | Antigravity | 长驻 stdio JSON-RPC、authenticate、session 和运行时 capabilities |

新类型可以增加。平台只依赖生命周期和归一事件接口，不要求所有 Provider 伪装成 ACP 或 stream-json。

## 3. 逻辑 Manifest

以下是逻辑字段，不要求一次性塞入同一个文件。现有注册表和 panel profile 通过兼容 adapter 逐步映射到这些契约。

```js
{
  id: 'stable-provider-id',
  rendererKey: 'stableRendererKey',
  displayName: 'Provider',
  aliases: [],
  transport: 'sdk' | 'stream-json' | 'acp' | 'custom',
  sessionKeyPrefix: 'provider-session-',

  auth: {
    account: {
      officialSupport: 'yes' | 'no' | 'unknown',
      implementation: 'implemented' | 'not-implemented' | 'not-applicable',
      credentialOwner: 'cli' | 'secure-host'
    },
    apiKey: { implementation: 'implemented', multiProvider: true }
  },

  capabilities: {
    images: true,
    approvals: true,
    resumable: true,
    orchestration: true
  },

  reasoning: {
    source: 'static' | 'cli-runtime' | 'acp-runtime' | 'model-config' | 'none',
    queryField: 'provider-specific-field'
  },

  ui: {
    composerActions: [],
    settingsFields: [],
    // 接入公共置顶 TaskPanel 时声明 createStandardTaskSurface()；无待办/计划工具的 Provider 传 null
    taskSurface: createStandardTaskSurface()
  },

  adapters: {
    renderer: () => rendererAdapter,
    runtime: () => runtimeAdapter,
    metrics: () => metricsTranslator,
    history: () => historyAdapter
  }
}
```

### 声明规则

- `officialSupport`、`implementation` 和 UI 可见性不能混为一谈。
- 静态 capabilities 只声明“支持什么”，运行时模型和 reasoning 由 adapter 返回。
- 未实现的功能不展示假按钮、假状态或静态成功文案。
- Manifest 只索引 adapter，不承载全部业务代码。
- Provider id 一旦用于 IPC、SQLite 或会话绑定，就不能随品牌改名。

## 4. 鉴权接入

所有 Provider 都按 `usageMode = account | apiKey` 设计，即使当前只实现其中一种。

### 账号模式

提供真实适配器：

- `getStatus()`：返回脱敏状态和可选的 active account 摘要；
- `startLogin()` / `cancelLogin()`：只有用户明确操作时调用；
- `submitAuthorization()`：仅在官方流程需要时提供；
- `logout()`：只能由明确用户操作触发；
- `buildAccountRuntime()`：生成不借 API Key 的运行时。

账号凭据由 CLI 或安全宿主管理，renderer 不读取 token。

### API Key 模式

使用公共多渠道模型：

```text
providers + activeIdx
```

必须实现：

- 列表、添加、编辑、复制、删除、启用；
- 递归脱敏与留空保留秘密；
- 主进程复制完整配置和秘密；
- active Provider 到 request runtime 的唯一投影；
- 无 active 或无 Key 时 fail closed；
- 配置变化后的 transport 失效。

### 互斥

账号模式不得读取 API 渠道，API 模式不得探查或回退账号。切换模式不删除渠道、不自动登出。Claude Code / Codex 的账号登录当前未产品化，只表示实现尚未开始，不表示官方不支持或底座不允许。

## 5. 模型、Run Mode 与 Reasoning

### 5.1 三类数据分开

- **声明能力**：是否支持模型选择、run mode、reasoning。
- **运行时能力**：CLI/ACP 当前返回的选项与约束。
- **会话选择**：当前会话的显式值或跟随默认。

不得用别家的静态列表兜底，也不得把静态 fallback 标记为运行时 ready。

运行模式的公共显示语义由 `agentCommon/utils/runModePresentation.mjs` 定义。Provider 在 `runModes` 用 `semantic` 声明真实支持项，保持自己的存储 id 与 transport 映射；自动模式若声明则必须排第一并作为缺省/非法值 fallback。不得把 native id、原生英文枚举或 i18n key 直接当用户文案，也不得为追求四家一致而虚构计划、只读或自动审批能力。

### 5.2 Reasoning 是必查能力

新 Provider 必须给出思考强度的证据和映射，不得在尚未调研时写 `source:'none'`。

| 来源 | 使用条件 |
| --- | --- |
| `static` | 有稳定证据的固定档位，可带模型门控 |
| `cli-runtime` | 由 CLI 版本、help 或能力探测决定 |
| `acp-runtime` | 由会话 `configOptions` / `availableModels` 等决定 |
| `model-config` | 由当前模型配置决定 |
| `none` | 仅在确认当前 Provider/模型确实没有能力时使用 |

内建当前基线：

- Claude Code：保留现有 `effortLevel` 和模型门控。
- Codex：保留 `reasoningEffort`、CLI 版本门控及 `max/ultra` 语义。
- Antigravity：读取 ACP `thought_level` 和当前模型能力。
- WorkBuddy：支持 `minimal/low/medium/high/xhigh/max`，通过 `--effort` 透传；`minimal` 不是无 effort。

能力必须在首次发送前加载。显式选择进入真实请求；切换 Provider 后，只有未显式选择的会话跟随新默认。

## 6. Composer 与 Settings

接入者不重写公共页面，只提供：

- Composer 可用操作和运行时 adapter；
- Provider 专属设置字段；
- 账号授权流程的个性部分；
- 真正独特的 Task Surface slot。

公共契约见 [codehub/ui-contract.md](./codehub/ui-contract.md)。特别禁止：

- 从 Claude Code / Codex 复制页面形成第二套“公共组件”；
- 产品文案出现“像 CC Switch 一样”；
- 复制渠道时清空 Key；
- 用内联大表单替代统一弹窗；
- 用模型单项 fallback 冒充模型列表已加载。

## 7. Metrics 翻译器

每个 Provider 只负责把自己的原始事件/transcript 翻译成标准 `MetricSample`，不得让 renderer 解释原始字段。

```text
raw provider event
  → provider metrics translator
  → canonical MetricSample
  → turn/session/home owner
  → presentation snapshot
```

适配器必须说明：

- 当前轮、单次请求、session 累计分别是哪个字段；
- delta、snapshot、final 的关系；
- context 与 turn tokens 的关系；
- 时间戳、turnId/sessionId 和去重依据；
- unknown、estimated 和真实零值；
- live/final 和历史恢复规则。

详细口径及内建 Provider 的稳定公式见 [token-metrics-contract.md](./token-metrics-contract.md)。不能为了公共表示层统一而修改这些公式。

## 8. 主进程注册与数据面

当前内建 Provider 的注册入口：

- `packages/agent/electron/providers/<id>.js`
- `packages/agent/electron/providers/index.js` 的组合根登记
- `packages/agent/shared/channels/<id>.js`
- `packages/agent/shared/ipcChannels.js` 的通道组登记
- `packages/agent/src/registry/agentRegistry.js`
- `packages/agent/src/registry/agentRegistryComponents.js`

当前可从注册项派生的主要数据面能力：

- handler 挂载与 runtime reset；
- 编排、Provider storage 和 DB 枚举；
- 配置导入导出与 CC Switch；
- 会话索引、标题、首页用量与归一 usage；
- 声明式通道和新 Provider preload 桥。

既有 Claude Code / Codex IPC、preload 和官方配置适配必须保留兼容。新 Provider 不复制旧常量名，旧名称也不因品牌整改而删除。

## 9. 存储与导入导出

- MindCraft 自有数据只写 userData 或 app 自有配置。
- 官方 transcript/config 只按官方所有权读写，不增加 sidecar。
- `chatKey`、Provider session id 和 transcript path 不得混用。
- 渠道秘密不明文返回 renderer，不写日志，不进入测试报告。
- CC Switch codec 保留未知字段、模型配置和官方账号卡语义。
- 已有 active 不被导入文件随意覆盖；无 active 时才按明确规则选择导入渠道。

## 10. 测试契约

### 10.1 必须有

- 真实事件与 transcript fixtures；
- 请求参数、终态、取消和 resume 测试；
- 鉴权互斥、秘密脱敏、复制和 active 事务测试；
- 模型/reasoning 能力加载与真实请求测试；
- Metrics 翻译和 golden snapshots；
- 历史恢复、删除和 session binding 测试；
- 真实 Electron UI 与真实 CLI 验收。

### 10.2 现有测试的边界

当前 T1/T2/T3 和 registry 测试主要保障主进程与数据面：

- 组件映射部分仍存在源码文本断言；
- 桩 Provider 未完整挂载 Composer、Settings、会话 Metrics 和 Task Surface；
- mock IPC 不等于真实 preload/contextBridge；
- `BASELINE=[]` 只表示已声明清单无缺口，不代表整个产品自动接入。

目标态必须补充可挂载桩 Provider 的 UI 与 renderer 生命周期契约，并保留真实 Electron 门禁。

## 11. 新 Provider 交付清单

1. 确认官方能力、传输、鉴权、模型、run mode、reasoning 和 Metrics 证据。
2. 注册稳定 id、renderer key、通道和组件映射。
3. 提供 manifest 与 transport/runtime adapter。
4. 提供 account/API 的实现状态；未实现不伪造 UI。
5. 提供模型/reasoning 运行时 adapter，首次发送前可加载。
6. 提供公共 Composer/Settings 所需差异字段和 slot。
7. 提供 request/event/history/metrics 翻译器及 fixtures。
8. 提供存储、导入导出、会话索引、Home 等声明。
9. 补齐双语、图标和错误文案。
10. 通过自动化、桩 Provider、真实 Electron 和真实 CLI 验收。
11. 更新能力矩阵与当前文档；历史方案只保留证据，不代替现行契约。

## 12. 禁止事项

- Provider 之间互相 import 或复制整套实现。
- 公共组件按 Provider 名称增加业务分支。
- 把某家当前未实现的能力写成官方永远不支持。
- 把 WorkBuddy 写成没有 effort，或把 `minimal` 当成无思考强度。
- 把账号反代、内部部署或自定义 Gemini 端点做成第三种鉴权类别。
- 把 session 累计 metrics 当当前 turn，把 unknown 当 0。
- 为架构统一重写 Claude Code / Codex 稳定 transport 或 Metrics 公式。
- 仅凭单测、正则检查或旧安装包宣称产品验收通过。
