# `~/.claude/settings.json` 污染分析

> 创建：2026-06-15 | 最后更新：2026-12-15 (v7)
> 关联：v1.0.7+ ClaudeCode 工具栏多模块异常
> Schema 来源：`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` Settings interface（权威来源，非网络文档）
> **状态**：T118/T119 实施完成；2026-07-01 补强写入净化防线

## 验证方法

所有字段判定依据 **SDK 源码类型定义**（`sdk.d.ts:3493~4789` `Settings` interface），而非网络文档。网络文档可能不完整或滞后。

## 问题定性

`~/.claude/settings.json` 是 **Claude Code SDK 的配置文件**。App 代码有多个路径将非 SDK 字段写入此文件，导致 SDK 读取到预期之外的配置。

## 证据：用户实际文件 vs SDK 源码

```
~/.claude/settings.json（本机示例，2026-06-15）
SDK 基线：@anthropic-ai/claude-agent-sdk v0.3.214
```

| 字段 | 值 | SDK Settings interface | 判定 |
|------|-----|------------------------|------|
| `env.*` | API keys/URLs | ✅ | SDK 字段 |
| `model` | `"sonnet"` | ✅ | SDK 字段。⚠️ T198 解耦：现写入实际模型 ID（如 `deepseek-v4-pro`），非 tier 名（`sonnet/haiku/opus`）。tier 追踪移至 `app-settings.json` 的 `claudePrefs.selectedTier` |
| `enabledPlugins` | `{...}` | ✅ | SDK 字段 |
| `skipWebFetchPreflight` | `true` | ✅ | SDK 字段 |
| `language` | `"zh-CN"` | ✅ 字段存在 (L4509) | **语义冲突：SDK 用它做 Claude 回复语言 + 语音听写语言，App 用它做 UI 语言** |
| `effortLevel` | `"max"` | ⚠️ 持久化与运行时类型不一致 (见下文) | **v7 起允许 `max` 原样透传；`Settings` 仅声明四档，但运行时 `EffortLevel` 含 `max`，SDK 对不支持的模型自行降级。** |
| `autoCompactWindow` | `200000` | ✅ 字段存在 (L4632) | **合法 SDK 字段**（原文档误判为 APP 专属） |
| `theme` | `"dark-daltonized"` | ❌ 不存在 | **APP 专属**（已修复：theme 存 `theme.json`） |
| `permissionPolicy` | `"ask"` | ❌ 不存在 | **APP 专属**（SDK 用 `permissions.allow/deny/ask` 数组 + `permissions.defaultMode`） |

### `effortLevel: "max"` 详细分析

SDK 源码中持久化与运行时定义不一致（当前安装 `0.3.214`）：

| 位置 | 行号 | 类型 | 包含 `max`？ |
|------|:---:|------|:---:|
| `Settings.effortLevel` | L6240 | `'low' \| 'medium' \| 'high' \| 'xhigh'` | ❌ |
| `EffortLevel` (类型别名) | L539 | `'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'` | ✅ |
| `Options.effort` | L1637 | `EffortLevel` | ✅ |

`Settings` interface（持久化到 settings.json 的格式）不含 `max`，但运行时 `EffortLevel` 类型含 `max`，且 `ModelInfo.supportedEffortLevels` 可描述模型实际支持的档位。v7 不再用 MindCraft 的强制映射掩盖这一上游 schema 差异：设置、provider 默认值与 session metadata 均保留 `max`，请求经 `Options.effort` 透传，由 SDK 对不支持的模型降级。当前 renderer 尚未接入 `Query.supportedModels()`，所以 UI 先提供全部五档；接入模型清单后再按模型过滤。

### 关键更正：`autoCompactWindow` 是合法 SDK 字段

**原文档（v1）错误判定为 APP 专属**。SDK 源码 L4632：
```typescript
/**
 * Auto-compact window size
 */
autoCompactWindow?: number;
```

该字段通过 `writeGlobalSettings()` 写入 settings.json 是**正确行为**，SDK 原生读取。CLAUDE.md 中相关禁令已修正。

## 修正后的污染清单

### 真正需迁出的字段（5 个）→ 全部已迁移

| 字段 | 污染类型 | SDK 存在？ | 目标存储 | 状态 |
|------|:---:|:---:|------|:---:|
| `permissionPolicy` | 字段污染 | ❌ | `claude-internal.json` | ✅ |
| `pathToClaudeCodeExecutable` | 字段污染 | ❌ | `claude-internal.json` | ✅ |
| `theme` | 字段污染 | ❌ | `theme.json` | ✅ |
| `gitMirrorUrl` | 字段污染 | ❌ | `claude-internal.json` | ✅ |
| `memoryInjectMode` | 字段污染 | ❌ | `claude-internal.json` | ✅ |
| `language` | **语义冲突** | ✅ | App UI 语言迁出，SDK 回复语言保留 | ✅ |

### 值处理（v7 契约升级）

| 字段 | 当前 | 目标 | 理由 | 状态 |
|------|------|------|------|:---:|
| `effortLevel` | `"max"` | `"max"` | 运行时 `EffortLevel` 支持；不再由 MindCraft 削顶，SDK 按模型降级 | ✅ |

### 保留不动（1 个）

| 字段 | 说明 |
|------|------|
| `autoCompactWindow` | SDK 合法字段，当前实现正确 |

---

## 已实施（T118/T119，2026-06-16）

### 1. `permissionPolicy` → `internalConf.set('claudePermissionPolicy', val)` ✅

- **调用链**：APISetting.vue → `claudeSetPermissionPolicy` IPC → `confSet` → `internalConf`
- **SDK 对比**：SDK 使用 `permissions.allow/deny/ask` 数组 + `permissions.defaultMode`，无 `permissionPolicy` 字段
- **实施**：`confSet` 中 `internalConf.set('claudePermissionPolicy', val); return`，不碰 settings.json

### 2. `language` → `internalConf.set('claudeLanguage', val)` ✅

- **调用链**：APISetting.vue → `claudeSetLanguage` IPC → `confSet` → `internalConf`
- **问题**：字段名合法，但 App 用它做 UI 语言（zh-CN/en-US），SDK 用它做 Claude 回复语言 + 语音听写语言。写入同一字段互相干扰。
- **实施**：`confSet` 中 `internalConf.set('claudeLanguage', val); return`，与 SDK `language` 字段分离

### 3. `pathToClaudeCodeExecutable` → `internalConf.set('claudeExecutablePath', val)` ✅

- **调用链**：APISetting.vue → `claudeSetExecutablePath` IPC → `confSet` → `internalConf`
- **SDK 对比**：无此字段
- **实施**：`confSet` 中 `internalConf.set('claudeExecutablePath', val); return`

### 4. `autoCompactWindow` → 无需改动 ✅

- **原判定（v1）**：误判为 APP 专属
- **更正（v2）**：SDK 原生字段 (`sdk.d.ts:4632`)，当前实现正确，保留
- **生效补强（v6）**：Claude Code 对非 `claude-` 前缀的模型一律按 200K 模型窗口计算，并把自动压缩窗口封顶其内（设 500K 仍在不到 200K 处压缩）。现 run 启动时若压缩窗口设置 > 200000 且环境未显式声明，则在 Claude Code 子进程环境写入 `CLAUDE_CODE_MAX_CONTEXT_TOKENS=设置值`（`claude/environment.js` `resolveClaudeModelContextEnv`），不写入 `settings.json`；`claude-` 前缀模型 Claude Code 按自带窗口表计算，设置超过模型自身窗口时不生效

### 5. `effortLevel` → `max` 原样透传（v7 契约升级）✅

- **历史实现（v1-v6）**：曾将 SelectModel、ProviderForm、APISetting、SlashPopup、useSlashCommands 等处的 `max` 统一映射为 `xhigh`，并在启动迁移时改写旧值。
- **当前实现（v7）**：上述强制映射全部移除，设置页接受 `low/medium/high/xhigh/max`；provider defaults、session metadata、runtime settings patch 与 `Options.effort` 同步保留 `max`。SDK 对当前模型不支持的档位自行降级。
- **schema 备注**：`Settings.effortLevel` 的 d.ts 仍只有前四档，故这里是有记录的运行时/持久化类型差异，不再宣称 `max` 已进入 `Settings` 类型。
- **既有链路**：provider 重构后 effortLevel 是 provider 配置字段（`active.effortLevel` / `runtimeConfig.effortLevel`），经 provider 更新链路写入，`confGet` 仍以 `s.effortLevel` 作兼容回退。

### 6. `theme` → 启动迁移清理 ✅

- 当前代码已正确使用 `%APPDATA%/mindcraft-agent/theme.json`
- **实施**：启动迁移自动删除 settings.json 中旧 theme

### 7. `gitMirrorUrl` → `internalConf.set('gitMirrorUrl', val)` ✅

- **位置**：`codexAgent.js` `getGitMirrorUrl()` 改为从 `claude-internal.json` 读取，fallback settings.json

### 7b. 写入净化防线（2026-07-01）✅

发现问题：`claudeReadSettingsJson()` 会为了 UI 兼容把 internal `gitMirrorUrl` 混入返回对象。如果后续修复/导入流程把这个对象整体写回 `~/.claude/settings.json`，虚拟字段可能重新污染官方配置。

修复：
- 新增 `sanitizeClaudeSettingsForWrite()`，所有写入官方 `settings.json` 的路径统一剥离 MindCraft 自有字段。
- `claude-patch-settings-json`、`claude-repair-settings-json`、`writeGlobalSettings()` 写入前均经过净化。
- `gitMirrorUrl` 在净化时同步到 `internalConf.gitMirrorUrl`，但不落入官方文件。
- `memoryInjectMode` 也迁到 `internalConf.claudeMemoryInjectMode`，旧 settings 中的值仅作为兼容读取并在写入时清理。
- 新增 `tests/claude-settings-boundary.test.cjs` 防止回归。

### 8. 死代码清理 ✅

- `APISetting.vue` `writeSettingsJson()` — 已删除
- `claudeAgent.js` `claude-write-settings-json` IPC handler — 已删除
- `preload/index.js` `claudeWriteSettingsJson` bridge — 已删除

### 9. 补全 API ✅ → 已随 provider 重构移除

- ~~`claude-set-model` / `claude-set-selected-tier` IPC handlers — 已注册~~
- ~~`preload/index.js` `claudeSetModel` / `claudeSetSelectedTier` bridges — 已注册~~
- **后续（provider 重构 `da96739`）**：上述 handlers 与 bridges 已删除；模型/档位选择并入 provider 配置（`model` / `selectedTier` / `tierModels`），经 provider 更新链路持久化

### 10. 一次性启动迁移 ✅

- 启动时读取 settings.json → 迁移 app 专属字段到 `claude-internal.json` → 写回干净的 settings.json；v7 起不再把 `effortLevel:max` 改写为 `xhigh`
- 幂等：第二次启动 internalConf 已有值，跳过全部迁移

### 11. confGet 回退链 ✅

```
internalConf.get('claudePermissionPolicy') → s.permissionPolicy → 'ask'
internalConf.get('claudeLanguage')          → s.language          → 'zh-CN'
internalConf.get('claudeExecutablePath')    → s.pathToClaudeCodeExecutable → ''
internalConf.get('gitMirrorUrl')            → s.gitMirrorUrl      → ''
internalConf.get('claudeMemoryInjectMode')  → s.memoryInjectMode  → 'system'
```

---

## 正确架构

```
App 专属配置 → claude-internal.json（internalConf）
             或 app-settings.json（settingsStore）
             或 theme.json（主题）

SDK 配置     → ~/.claude/settings.json
              仅写入 SDK Settings interface 支持的字段
```

**关键原则**：
- 不写入 SDK Settings interface 不存在的字段
- 写入 SDK 字段时使用 SDK 认可的值域；`effortLevel:max` 是 v7 明确记录的运行时 `EffortLevel` / 持久化 `Settings` 类型差异，按运行时五档契约透传
- `language` 字段语义冲突：App UI 语言已迁到 `claude-internal.json`，与 SDK 的回复语言分离
- 所有对 `~/.claude/settings.json` 的读写通过统一入口（`confSet`/`confGet`），禁止新增直接读写路径
- 即使 UI 需要读取合并视图，写回官方 `settings.json` 前也必须经过 `sanitizeClaudeSettingsForWrite()`

## 版本记录

| 版本 | 日期 | 变更 |
|------|------|------|
| v1 | 2026-06-15 | 初版，基于网络文档 |
| v2 | 2026-06-16 | 基于 `sdk.d.ts` 重新验证；纠正 `autoCompactWindow` 判定；纠正 `effortLevel:max` 判定 |
| v3 | 2026-06-16 | T118/T119 实施完成：所有污染字段已迁移，effortLevel 已修正，死代码已清理，API 已补全 |
| v4 | 2026-07-01 | 补强官方 settings 写入净化防线；`gitMirrorUrl` / `memoryInjectMode` 写入前统一迁到 internalConf |
| v5 | 2026-11-23 | `autoCompactWindow` 影子值防护：历史"变回默认 200000"已定因为 2026-07-19 前设置页按模型表静默钳制（`066e359` 已修）。现 run 启动时字段缺失优先恢复 `internalConf.claudeAutoCompactWindowShadow`，恢复/回填记 `claude:settings-autocompact-refill` lifecycle 事件，外部整文件重写丢字段可自愈且可归因 |
| v6 | 2026-12-02 | 压缩窗口对任意模型生效：run 启动的 Claude Code 子进程环境声明 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`（设置 > 200000 且未显式声明时），修复第三方模型设 500K 仍在不到 200K 处自动压缩；回归测试 `tests/claude-model-context-env.test.cjs`、`tests/e2e/repro-claude-compact-window.cjs` |
| v7 | 2026-12-15 | effort 契约升级：`EffortLevel` 五档全部透传，移除 `max→xhigh` 强制映射与启动改写；保留 `Settings.effortLevel` 仅四档的上游 schema 差异说明，三 provider 档位事实见 `docs/sdk-feature-gaps.md` |
