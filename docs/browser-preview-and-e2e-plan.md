# 浏览器预览模块 + E2E 强化 · 实施计划

> 状态：**线 A（B1–B6）全部完成**（2026-08-01 确认 · 2026-08-02 收尾，gate 全绿） · 线 B（E1–E3 E2E 强化）：**E1/E2/E3 全部完成**（2026-08-02，双冒烟全绿） · **验收反馈 #5/#6 修复完成**（2026-08-02，gate + e2e 全绿，见台账 §10.15/§10.16） · **验收 Q1 浏览器全屏/分页 toggle 完成**（2026-08-02：与文档模块一致的全屏合并态↔分页 toggle，侧栏入口 + 内页工具栏按钮双入口；三边界提交 f84ec95/251539e/916ae53，gate + dev e2e 32/32 全绿，见台账 §10.17） · **验收 D 线终端 URL 联动完成**（2026-08-02：终端 URL 普通单击即打开 app 内浏览器 + dev 不自动弹系统浏览器 + 带 URL 打开强制分屏联动；三边界提交 be4060e/814dcf1/+D3，gate + dev e2e 33/33 全绿，见台账 §10.18） · **验收 E 线每项目独立终端完成**（2026-08-02：终端会话按项目 workspaceKey 隔离——切项目恢复其上次活跃 PowerShell、没开过终端的项目自动建首个、项目关闭回收其终端；E1 主进程侧提交 373cc92 + E2 renderer 侧提交 6632976，gate：npm test 371 / contract 808 / build / dev e2e 35/35（新增 Phase 9），见台账 §10.19/§10.20）
> 原型：`docs/prototypes/browser-preview-prototype.html`
> 关联：`docs/workbench-split-and-terminal.md`（Workbench / 终端架构，浏览器模块沿用其 6.x 原生 view 管线）
> 实施台账：`docs/local/workbench-phase2a-todo.md` §10.1–10.11（B1–B6 每边界记录）

---

## 1. 背景与目标

MindCraft 需要在工作区内直接查看**交互式 Web 应用**（agent 产物，如 dev server / 生成的页面）与任意 http(s) 页面，并补齐更细粒度的 E2E 自动化（具体操作 + 截图）。

两个功能，两条独立交付线：

- **线 A · 浏览器预览模块**：在导航与分页体系中新增“浏览器”模块，提供全套浏览器交互。
- **线 B · E2E 强化第一层**：扩展现有 smoke harness，支持具体 UI 操作与截图，零新依赖。Playwright 明确后置（可选第二层）。

---

## 2. 需求确认记录（2026-08-01 原型对齐）

| # | 需求点 | 结论 |
| --- | --- | --- |
| P1 | 模块入口形态 | 侧栏“浏览器”入口 + 组合 tab strip 中模块级 tab（与文档模块一致） |
| P2 | 地址栏能力 | 可直接输入任意 http(s) URL；同时提供 agent 产物（localhost）快捷打开入口 |
| P3 | 预览标签上限 | 8（对齐终端 8/窗口） |
| P4 | 起始页 | 空白页，V1 不做内置起始页 |
| P5 | URL 鉴权 | 仅放行 http/https；**file:// 不放行**（本地 HTML 预览走文档模块既有能力） |
| P6 | 工具栏按钮集 | 后退/前进/刷新/主页/地址栏/新标签 + 复制链接/在系统浏览器打开/开发者工具 |
| P7 | V1 不做 | 书签、多窗口、下载管理（V1.1 已加入：页签会话恢复 + 可开关的最近浏览历史，2026-10-14） |
| P8 | 与 agent 集成 | 消息内 URL 链接提供“在浏览器中打开”入口 → 送入浏览器模块 |
| P9 | 侧栏“插件”入口 | **隐藏**（当前用不到） |

---

## 3. 参考设计

### 3.1 `reference_project/open-design`

- `specs/2026-04-29-live-artifacts/spec.md` — 交互 Web 应用预览设计：预览多 tab（Preview/Source/Data/Provenance）、sandbox iframe + 限制性 CSP、数据驱动渲染。**借鉴其“预览多 tab + 沙箱 + 不落敏感数据”的模型**；其 daemon/template+data 绑定属更大产品范围，V1 不做。
- `apps/desktop/src/main/runtime.ts` — 桌面运行时自动化：`executeJavaScript`（click(selector)/eval/console 收集）+ `webContents.capturePage()`（截图）。**印证线 B 零依赖路线可行**，直接作为 E2E 驱动 helper 的接口模板。
- `design-systems/arc/DESIGN.md` — 浏览器 UI 形态参考（工具栏/标签/地址栏）。

### 3.2 现有 Workbench 架构（可复用底座）

- 模块级 singleton item 体系：`workbenchRegistry.mjs`（类型策略 + adapter port）、`layoutModel.mjs`（持久化 descriptor）、`navigationIntent.mjs`（typed intent + beside 分屏）。
- 原生 view 管线（终端 Phase 4 已验证）：`terminalViewManager`（纯逻辑状态机 absent→loading→ready-hidden→visible，epoch 防迟到）、`NativeSurfaceCoordinator`（纯逻辑，factors+bounds 合成可见性 + revision 校验）、沙箱 WebContentsView + 内联 channel preload、控制面/数据面分离、`shell.openExternal` 注入为 port。
- 打包基建：asarUnpack node-pty 先例；E2E 双冒烟（dev + packaged exe）。

---

## 4. 技术形态总览

### 4.1 浏览器预览模块（线 A）

```
侧栏/消息链接 ──open-preview intent──▶ workbench 打开 `web:preview` 模块 item
                                        │
  模块内多预览标签（tab 上限 8，复刻 DocumentHome 的 tab 模型）
  每个标签 = 一个 URL 会话（标题=页面 title，关闭/新建/激活）
                                        │
  main 侧 previewViewManager（沿用 terminalViewManager 状态机模式）
  独立沙箱 WebContentsView + 内联 preload（标题/URL 状态上报，无 Node）
                                        │
  DOM item host rect ──▶ submitBounds（NativeSurfaceCoordinator 复用）
  URL 鉴权：http/https allowlist · will-navigate 拦截 · 外链注入 shell.openExternal
```

**“chromium 现成可复用”结论**：Electron 即 Chromium，`WebContentsView` 即现成内容容器（终端已验证）。全套浏览器 = 自建 host DOM 外壳（工具栏/标签栏/状态栏）+ WebContentsView 内核，**不引入任何第三方浏览器组件**。

### 4.2 E2E 强化第一层（线 B）

open-design desktop runtime 模式，扩展 `e2eSmokeHook.js` + 新增测试侧驱动 helper：

```
main 侧 hook 暴露：capturePage(file) · input(events) · eval(expr) · findRect(selector)
renderer/测试侧：waitFor(condition, timeout) · 轮询
截图 → test-results/（已在 .gitignore）
```

---

## 5. 浏览器预览模块设计

### 5.1 职责分层

| 层 | 职责 | 约束 |
| --- | --- | --- |
| renderer（workbench） | 模块 item 注册、UI chrome（工具栏/标签栏/状态栏）、多标签状态模型、bounds 桥接（item host rect → 控制面 IPC） | 不接触页面字节；URL/标题仅经控制面 |
| main | `previewViewManager`（view 生命周期 owner）、URL 鉴权、控制面 IPC（navigate/back/forward/reload/stop/state/title/url/bounds/visibility） | 不记录 URL 历史；`shell.openExternal` 注入 |
| view（sandboxed WebContentsView） | 真实页面渲染 | `sandbox:true, contextIsolation:true, nodeIntegration:false, webSecurity:true`；最小 preload 只上报标题/URL/加载态 |

### 5.2 URL 鉴权策略（核心安全点）

- 地址栏/导航目标必须解析为 `http:` / `https:`；其他 scheme（含 `file://`）拒绝（P5）。
- `will-navigate`：跨源导航拦截（当前 URL 与目标同源放行，异源转 `shell.openExternal`）；同源站内跳转正常。
- `setWindowOpenHandler`：`_blank` 新窗口一律不创建浏览器窗口——http(s) 走 `shell.openExternal`，其余 deny（借鉴 open-design `isAllowedChildWindowUrl` 思路，但我们 V1 不在 APP 内开子窗口）。
- 页面内下载：V1 不提供下载管理（P7），交系统默认行为。
- **不记录**浏览 URL、标题、历史、输入到任何日志/store（沿用红线）。

### 5.3 bounds 桥接（主要新增工作量）

- 终端 dock 位于窗口底部固定区，bounds 简单；分页内容区 item 是响应式的。
- 方案：监听模块 item host 的 DOM rect（ResizeObserver + 布局变更事件）→ 换算 ContentView DIP 坐标（考虑 zoomFactor/DPI）→ 经控制面 `previewSetBounds` → `coordinator.submitDesiredState`。
- splitter 拖动、parked 折叠、跨栏移动、窗口 resize 全程同步；item 隐藏/关闭时 `setVisible(false)`（遮挡协议复用）。

### 5.4 控制面 IPC（版本化协议，仿终端 CORE_CHANNELS）

| 方向 | 事件 | 载荷 |
| --- | --- | --- |
| R→M | `preview-open` | `{ requestId, url, workspaceKey }`（grant 由 workspace 注册表校验） |
| R→M | `preview-navigate/back/forward/reload/stop` | `{ previewId }` |
| R→M | `preview-set-bounds/visibility` | `{ previewId, viewEpoch, visibilityRevision, bounds/factors }` |
| M→R | `preview-state` | `{ previewId, url, title, loading, canGoBack, canGoForward }`（单播） |

view 与 main 之间经内联 channel（`terminalPreload` 模式）上报 `did-navigate` / `page-title-updated` / `did-start/stop-loading`。

### 5.5 与 agent 集成（P8）

- 消息内 URL 链接：右键/悬停菜单新增“在浏览器中打开” → `open-preview` intent（携带 url，default target `beside`）。
- 复用 `navigationIntent.mjs`：新增 `open-preview` type，加 URL 归一化与长度上限；`resolveIntentRoute` 映射到工作区路径。

---

## 6. E2E 强化第一层设计（线 B）

### 6.1 驱动 helper（测试侧新增模块，如 `tests/e2e/e2e-driver.cjs`）

```
capturePage(webContents, outPath)   — webContents.capturePage → PNG，输出 test-results/
eval(webContents, expr)             — executeJavaScript
findRect(webContents, selector)     — querySelector → getBoundingClientRect（DIP）
click(webContents, selector)        — 优先 element.click()；需真实坐标时 Input.dispatchMouseEvent
type/input(webContents, events)     — sendInputEvent（keyDown/char/keyUp）
waitFor(fn, { timeout, interval })  — 通用轮询（对齐现有 promptReady 轮询模式）
consoleCollect(webContents)         — 收集 console 条目（open-design runtime 同款）
```

### 6.2 用例范围（第一批）

- 打开浏览器模块 → 加载 localhost 页面 → 断言标题/URL 状态 → 截图。
- 多预览标签：新建/切换/关闭 → 状态断言 + 截图。
- 工具栏：后退/前进/刷新/主页状态机。
- 地址栏鉴权：`file://` 被拒、异源外链转系统浏览器（main 侧桩断言）。

### 6.3 不引入 Playwright（P 决议）

- Playwright 对 WebContentsView surface 覆盖不可靠；本项目终端/预览 view 仍需 `executeJavaScript` 探针。
- 依赖成本与项目“最小依赖”取向。线 B 完全复用现有 node:test + hook 结构。

---

## 7. 实施边界拆分

沿用既有工作协议：**每边界一个 commit + 显式 `git add -- <files>` + gate（npm test / test:contract / build，涉 Electron/IPC/DOM 时 + e2e）+ 台账记录 + `Co-Authored-By: Claude`**。不夹带无关未提交文件。

### 线 A · 浏览器预览模块（建议顺序，可调）

| 边界 | 内容 | 交付物 | gate |
| --- | --- | --- | --- |
| B1 | 纯逻辑底座 | registry 加 `web:preview`（capabilities/closeKind）+ layoutModel singleton 常量 + navigationIntent 加 `open-preview` + URL policy 纯逻辑模块（`isHttpUrl`/`normalizePreviewUrl`/`isAllowedPreviewUrl`）+ parity 契约测试 | npm test + contract |
| B2 | main 进程 view 层 | `previewViewManager`（仿 terminalViewManager 状态机/epoch/coordinator）+ 沙箱 view 创建 + 控制面 IPC + URL 鉴权（will-navigate/window-open/外链注入）+ 每窗口生命周期清理 | + build |
| B3 | renderer UI 接线 | `BrowserPreviewChrome.vue`（工具栏/标签栏/状态栏/viewport anchor）+ 多标签状态模型 + 布局接线 + bounds 桥接 + 遮挡协议 | + e2e |
| B4 | agent 集成 | 消息内 URL“在浏览器中打开”入口 → `open-preview` | + e2e |
| B5 | 验收打磨 | 对齐原型细节、错误态（加载失败/超时/拒绝）、快捷键、主题 | + e2e |
| B6 | 收尾 | code-review、设计文档状态回写、台账、打包冒烟（win） | 全量 |

### 线 B · E2E 强化第一层

| 边界 | 内容 | 交付物 | gate |
| --- | --- | --- | --- |
| E1 | 驱动 helper | `tests/e2e/e2e-driver.cjs`（capturePage/eval/findRect/click/input/waitFor）+ 单测 | npm test |
| E2 | hook 扩展 + 首用例 | `e2eSmokeHook.js` 暴露驱动端口；浏览器模块 2–3 条用例（加载/标签/截图） | + e2e 双冒烟 |
| E3 | 截图规范 | `test-results/` 输出、失败附截图、文档 | + e2e |

线 B 不依赖线 A（可先行，为线 A 验收铺路）；线 A 验收使用线 B 的截图能力。

### 7.1 `test-results/` 约定（E3）

| 类别 | 文件名 | 说明 |
| --- | --- | --- |
| 成功模式 | `phase7-browser-chrome.png` / `phase7-preview-page.png` | 固定名，每次运行覆盖——预期模式的验收依据 |
| 失败模式 | `failure-renderer-<stamp>.png` | 主 renderer 截图（浏览器 chrome 可见），时间戳后缀不覆盖历史 |
| 失败模式 | `failure-preview-<stamp>.png` | 浏览器模块 active tab 截图（best effort，无预览 tab 时跳过） |
| 失败模式 | `failure-renderer-<stamp>.json` | 结构性 DOM 摘要（元素计数/挂载标志；P 红线 3：不含 URL/标题/地址栏值） |
| 失败模式 | `failure-summary.txt` | 本次捕获清单 + route（人工快速定位入口） |

捕获时机与判据：suite 任一用例失败且 app 仍存活时，`after()` 在杀进程前自动落盘。
判据 = 用例体抛未捕获异常（断言失败/超时）；跳过/正常返回不落盘。node:test 的
`TestContext.passed` 在用例体内恒为实时态（false），不能用于 try/finally，故
`smoke-boot.cjs` 以包装器 `captureIt` 包裹每个 `it`（catch 后置位再 rethrow）。
重启用例（Phase 3b）后外层 `readyData` 跟随最新实例，保证诊断打当前存活的 driverPort。

保留策略：`test-results/` 已 gitignore，本地保留便于诊断；CI 保留最近一次运行产物。

> **线 B 实施状态（2026-08-02）**：E1 完成，commit `9f9071c`（`tests/e2e/e2e-driver.cjs` 零依赖驱动 helper：capturePage/evalInPage/findRect/click/input/type/waitFor/consoleCollect，Electron 36 console-message 新签名兼容 + 测试桩 Buffer/NativeImage 双兼容；`tests/e2e/e2e-driver.test.cjs` 9 用例），gate：npm test 341、contract 799。坑：Node 扩展名省略 require 不自动补 `.cjs`，须显式 `require('./e2e-driver.cjs')`。E2 完成（commit 见 §10.13 台账）：`e2eSmokeHook.js` 暴露 HTTP 驱动端口（127.0.0.1 随机端口，POST /rpc eval/capture/input，target win | preview-active）+ `previewViewManager.getTabWebContents` 探针访问器 + `tests/e2e/e2e-hook-client.cjs` webContents-like 代理（E1 driver 直接复用）+ smoke-boot Phase 7 三条用例（加载/多标签/截图落 test-results/）。**同时修复真实产品 bug**：`navigationCoordinator.dispatch` 的 already-active 短路豁免 `open-preview`（否则模块已是当前路由时二次消息链接 URL 被吞）。gate 全绿：npm test 342、dev 冒烟 29/29（含 Phase 7）、打包冒烟 29/29。

> **线 B 实施状态（2026-08-02）— E3 完成**（commit 见 §10.14 台账）：截图规范落地。`test-results/` 约定见 §7.1；捕获判据 = 用例体抛未捕获异常（断言失败/超时）即置位，跳过/正常返回不置位（node:test 的 `TestContext.passed` 在用例体内恒为 false，故以包装器 `captureIt` 包裹每个 it）。失败注入模拟验证：dev 冒烟强制失败 → `failure-renderer-*.png`（166KB）/ `failure-preview-*.png` / `failure-renderer-*.json` / `failure-summary.txt` 正常落盘，DOM 摘要确认无 URL/标题/地址栏值。gate 全绿：npm test 342、dev 冒烟 29/29、打包冒烟 29/29，成功路径不产生失败件。

> **验收反馈修复（2026-08-02）— #5 空白新标签页 + #6 终端 web-link → app 内浏览器**（commit 见台账 §10.15/§10.16）：① 点工具栏"+"立即创建可见空白伪 tab（`blank ⇔ !viewEpoch`，原生 view 延后到真实 URL 提交），不再隐性只聚焦地址栏；② 终端 Ctrl/Cmd+点击 http(s) 链接不再走系统外链，而是经 TERMINAL_OPEN_IN_APP → windowId 反查 → OPEN_PREVIEW → workbench 浏览器模块打开（localhost/dev server 主场景），TERMINAL_OPEN_EXTERNAL 通道保留（浏览器模块自身异源外链仍转系统浏览器）。e2e 新增 target 'terminal' + Phase 8（#6 全链路）/ Phase 8b（#5 空白 tab）。gate 全绿：npm test 352、contract 802、build、dev 冒烟 31/31。

> **验收 Q1（2026-08-02）— 浏览器全屏/分页 toggle**（commit 见台账 §10.17，三边界 `f84ec95`/`251539e`/`916ae53`）：浏览器模块补齐与文档模块一致的**全屏合并态（primary）↔ 分页（secondary）toggle**。入口双份：侧栏"浏览器"入口 toggle + 浏览器内页工具栏按钮。实现 = 文档 toggle 状态机泛化为 `toggleItemPagedCommand({ itemId, store, layout })`（判定只看所在 group 的 activeItemId），文档入口变薄包装；携带 URL 的打开（消息/终端链接）永不 toggle——必须 reveal + 交付 URL。e2e 新增 Phase 8c（内页按钮驱动模块 primary↔secondary 往返 + strip 归属断言，文案 locale 无关）。gate 全绿：npm test 355、contract 806、build、dev 冒烟 32/32。

> **验收 D 线（2026-08-02）— 终端 URL 点击 → app 内浏览器联动开发**（commit 见台账 §10.18，三边界 `be4060e`/`814dcf1`/+D3）：针对用户实测 `npm run dev` 反馈"链接不可点 / 直接弹新窗口"。① D1 终端 URL **普通单击即打开**（WebLinksAddon 移除 ctrl/meta guard，`term.hasSelection()` 时除外 → `bridge.openInApp({url})`）；② D2 `buildTerminalEnv` 固定注入 `BROWSER: 'none'`（Vite/CRA 等遵守的"禁用自动 open"约定，allowlist 不透传宿主值，原生客户端不走 BROWSER 不受影响）；③ D3 带 URL 的 open-preview 若浏览器模块在 primary（全屏合并态）先 `store.move` 回 secondary 再交付 URL——**编辑器+预览左右联动**。e2e 新增 Phase 8d（primary 全屏 → terminalBridge.openInApp → 断言 .bp-tab active + 模块移回 secondary strip）。gate 全绿：npm test 356、contract 807、build、dev 冒烟 33/33。

> **验收 E 线（2026-08-02）— 每项目独立终端**（commit 见台账 §10.19/§10.20，E1 主进程侧 `373cc92` + E2 renderer 侧 `6632976`）：用户反馈"切换项目后仍是原来项目的 PowerShell"，要求**每个项目自己的独立 PowerShell（跟输入框内容一样）**。实现按项目 `workspaceKey` 隔离终端会话：E1 主进程——broker 每项目记忆槽 `activeByWorkspace` + `activateWorkspace({workspaceKey, autoCreate})`（恢复记忆槽/自动建首个）+ `reapWorkspace`（项目关闭回收）+ VIEW_STATE 投影补 workspaceKey；E2 renderer——`projectTerminalTabs(viewState, workspaceKey)` 严格过滤、`watch(workspaceKey)` → activateWorkspace、`reapClosedWorkspaces` tabs diff 回收、adapter tabs 补 workspaceKey。e2e 新增 Phase 9（IPC 真机链路：两 workspace 各自动建首个 → 切回恢复同一会话 → 投影带 workspaceKey）。gate 全绿：npm test 371、contract 808、build、dev 冒烟 35/35。

> **实施状态（2026-08-02）**：线 A B1–B6 全部完成，commit `c172b97`（原型+计划）→ `74bf549`（B2）→ `1aa74a3`（B4）→ `56aee7a`（B5）→ `2889edd`（B6）。B6 为 code-review 收尾（`119bbd3..HEAD` 全分支 8 角度 + 自核验），9 项修复（A1 全局外链处理器跳过预览视图 / A2 日志去 URL / A3 补 will-redirect / A4 adapter.dispose / B1 pending 溢出明确拒绝 / B2 drain 微任务归一 / C2 requestId 全路径回显 / C6 syncState merge / G5 图标），gate 全绿：npm test 332、contract 799、build、e2e 26（含 Phase 6 浏览器模块断言）。线 A 验收遗留：win 打包冒烟见台账 §10.11。

---

## 8. 红线与安全（沿用 + 新增）

沿用既有红线（详见 workbench-split-and-terminal.md §14.3）：单一 CodeHub 实例；`packages/agent` 不得 import `src/workbench`；store 不存 PTY output / document text；DocumentHome 不触碰 IPC；纯逻辑模块不 require electron/node-pty/业务域；env allowlist 不含 provider key；不记录输入输出/token/cwd-full；broker 单播；host 不得 DOM piercing 隐藏 composer；可见性只经 `computeDockVisibilityFactors`。

新增（浏览器模块专属）：

1. 预览 view 只加载 http/https；`file://` 与其他 scheme 一律拒绝。
2. 主 renderer 不接触预览 view 的 DOM/字节/console；只经控制面拿 URL/标题/加载态。
3. **不记录** URL、标题、浏览历史、地址栏输入到**日志**（任何情况下 URL/标题绝不落日志）。
   **（2026-10-14 修订）** 本地持久化按产品决策放开两项、仅限 settings KV（`app-settings.json` misc 段）：
   - 页签会话 `openPreviewTabs`（≤8 条 `{url,title}` + activeIndex，恢复时 URL 重新过 `isAllowedPreviewUrl`，tabId 永不持久化，懒加载恢复）；
   - 「记录浏览历史」开关开启（默认开、设置页可关可清，`previewHistoryEnabled`）时的最近历史 `previewHistory`（≤200 条，最新在前）。
   地址栏输入**仍然永不持久化**；开关关闭即停止记录（已存数据保留至用户清空）。契约见 `src/workbench/preview/browserPreviewPersistence.mjs`。
4. 外部链接一律经注入的 `shell.openExternal`，不在 APP 内开子浏览器窗口。
5. 预览 view 全沙箱，无 preload 特权（仅标题/URL 上报 channel）。

---

## 9. 风险与对策

| 风险 | 对策 |
| --- | --- |
| bounds 桥接在 splitter 拖动/DPI/zoom 下抖动 | ResizeObserver + rAF 节流；DIP 换算集中到单一 helper；e2e 覆盖 resize 后截图断言 |
| 远程页面恶意行为（弹窗/下载/导航劫持） | URL 鉴权 + window-open deny + will-navigate 拦截；沙箱隔离 |
| 遮挡/焦点争抢（模态、切换 tab、hide） | 复用 coordinator 因子协议 + focus 队列（仿终端 T5c） |
| 预览 view 崩溃 | 复用 epoch 重建 + viewReady 重放（仿 terminalViewManager） |
| 打包后 WebContentsView 资源 | 无需 node-pty 类 unpack；确认 preview preload/renderer 在 asar 内可加载（沿用现有 electron/** 打包） |

---

## 10. 验收标准

- 侧栏“浏览器”入口 + 组合 tab strip 模块 tab 可进入/关闭，与文档模块行为一致。
- 地址栏可加载任意 http/https；`file://` 被拒；异源外链转系统浏览器。
- 多预览标签：新建/切换/关闭/上限 8 提示；标题跟随页面。
- 工具栏：后退/前进/刷新/主页/复制链接/系统浏览器打开/开发者工具状态正确。
- 分屏、splitter 拖动、parked 折叠、窗口 resize 下 view bounds 始终正确，隐藏不残留、不抢焦点。
- 消息内 URL 可“在浏览器中打开”送入浏览器模块。
- 终端回归不受影响（view 管线泛化不破坏 terminalViewManager 语义）。
- E2E 双冒烟（dev + packaged）通过；浏览器模块用例含截图，失败自动落盘诊断截图（约定见 §7.1）。

---

## 11. 明确不做（后续扩展）

- Playwright 第二层（定位器/报告/并行）——线 B 稳定后按需评估。
- open-design 的 template+data 数据绑定、connector、刷新链路、OAuth。
- 书签、多窗口、下载管理、起始页、内置开发者工具面板。（历史记录 + 页签会话恢复已于 V1.1 加入，2026-10-14；见 §8 红线③修订）
- 浏览器模块进入 dock（保持模块级，V1 不混入输入 dock）。

---

## 12. 执行与恢复指南（防上下文丢失）

> 每次开始/结束一个边界前阅读本节，把进度回写本文件与 `docs/local/workbench-phase2a-todo.md` §10，确保跨会话可恢复。

### 12.1 文档地图

| 文档 | 用途 |
| --- | --- |
| `docs/browser-preview-and-e2e-plan.md` | 本计划（需求/设计/边界/红线/验收） |
| `docs/prototypes/browser-preview-prototype.html` | 需求原型（P1–P9 确认结论） |
| `docs/local/workbench-phase2a-todo.md` §10 | 跨会话台账（进度/commit/坑） |
| `docs/workbench-split-and-terminal.md` §6/§14 | 原生 view 管线架构（terminalViewManager/coordinator 模式参考） |
| `reference_project/open-design/specs/2026-04-29-live-artifacts/spec.md` | 交互 Web 应用预览参考 |
| `reference_project/open-design/apps/desktop/src/main/runtime.ts` | E2E 驱动模式参考（线 B） |

### 12.2 关键决策备忘（勿忘）

- 浏览器 = WebContentsView 内核 + host DOM 外壳，不引第三方组件。
- 预览 view 只加载 http/https；file:// 拒（P5）；不记录 URL/标题/历史（红线）。
- 外链经注入 `shell.openExternal`，不在 APP 内开子窗口。
- E2E 零依赖：executeJavaScript + capturePage + sendInputEvent；Playwright 后置。
- 侧栏"插件"入口隐藏（P9）。
- 复用 terminalViewManager 状态机/NativeSurfaceCoordinator 模式，但浏览器模块独立实现、不 import 终端模块（解耦；两模块可并存于同一 coordinator）。

### 12.3 恢复点模板

```
状态：待开始 / 边界 X in_progress / 边界 X completed @ <commit>
边界 X 已完成：<文件清单> / <gate 结果> / <坑记录>
下一步：边界 Y（<首步动作>）
待用户拍板：<未决决策>
```

### 12.4 每边界开工 checklist

1. 读本计划 §7 对应边界 + 台账 §10.5 快照。
2. 建/切分支（见 §7 分支说明），确认工作树干净（排除用户打包副作用文件）。
3. 开工 → 完成 → 显式 `git add -- <files>` → gate（npm test / contract / build，涉 IPC/preload/DOM + e2e）→ 台账追加记录。
4. 提交信息末尾 `Co-Authored-By: Claude <noreply@anthropic.com>`。
