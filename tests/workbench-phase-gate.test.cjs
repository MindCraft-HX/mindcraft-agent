'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '..')
const main = fs.readFileSync(path.join(root, 'src', 'Main.vue'), 'utf8')
const shell = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchShell.vue'), 'utf8')
const flag = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchFeatureFlag.mjs'), 'utf8')

test('the stable routed UI is preserved verbatim as the default surface', () => {
  assert.match(main, /<router-view v-if="!workbenchUiEnabled \|\| !onWorkbenchRoute" v-slot="\{ Component \}">/)
  assert.match(main, /<keep-alive :include="\['codeHub', 'mdViewer', 'chat'\]">/)
})

test('the Workbench shell is mounted only behind the build-time flag', () => {
  // 模板：flag 关闭时整块不渲染；路由不在工作区时仍回落 router-view
  assert.match(main, /<WorkbenchShell v-if="workbenchUiEnabled" :visible="onWorkbenchRoute" \/>/)
  assert.match(main, /const workbenchUiEnabled = isWorkbenchUiEnabled\(\)/)
  // 单一工作区（边界6b）：shell 只在 /main/codeHub 显示
  assert.match(main, /const onWorkbenchRoute = computed\(\(\) => route\.path === WORKBENCH_WORKSPACE_PATH\)/)
})

test('the workbench UI flag defaults to ON and is build-time only (边界15)', () => {
  // 边界15（验收发货）：默认翻转为开启——打包/开发不再需要任何环境变量，
  // 仅显式 VITE_WORKBENCH_UI=0 回退旧 UI（逃生舱，随 flag 移除一并删除）
  assert.match(flag, /defaultValue:\s*true/)
  assert.match(flag, /VITE_WORKBENCH_UI !== '0'/)
  assert.match(flag, /VITE_WORKBENCH_UI/)
  // flag 纪律（设计 10.0）：不经 localStorage / 运行时切换（注释中的否定性提及不算使用）
  assert.doesNotMatch(flag, /localStorage\.\w/)
})

test('business views mount only inside flag-gated item hosts, never in Main.vue', () => {
  // shell 自身不 import 业务视图——真实宿主隔离在 surface 组件中
  assert.doesNotMatch(shell, /import\s+.*(?:CodeHub|mdViewer|ChatView|DocumentItemView)/)
  // Main.vue 只挂 WorkbenchShell，不直接 import 任何业务视图
  assert.doesNotMatch(main, /import\s+.*(?:CodeHub|mdViewer|ChatView|DocumentItemView)/)

  // agent 真实宿主（P3-5b）：唯一 CodeHub 经 item host 挂载，external 单层 tab
  const agentSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'AgentSurface.vue'), 'utf8')
  assert.match(agentSurface, /import \{ CodeHub \} from '@mindcraft\/agent'/)
  assert.match(agentSurface, /tab-presentation="external"/)
  assert.match(agentSurface, /createWorkbenchAdapter/)
  assert.match(agentSurface, /bindAdapter\(AGENT_ITEM_ID/)
  // item host 的 agent 类型映射到真实宿主
  const itemHost = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchItemHost.vue'), 'utf8')
  assert.match(itemHost, /agent: AgentSurface/)

  // chat 真实宿主（P3-5c）：唯一 ChatView 经 item host 挂载
  const chatSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'ChatSurface.vue'), 'utf8')
  assert.match(chatSurface, /import \{ ChatView \} from '@mindcraft\/agent'/)
  assert.match(chatSurface, /createWorkbenchAdapter/)
  assert.match(chatSurface, /bindAdapter\(CHAT_ITEM_ID/)
  assert.match(itemHost, /chat: ChatSurface/)
})

test('document module is the whole legacy mdViewer embedded as document:home (P3-5d/边界6a)', () => {
  const itemHost = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchItemHost.vue'), 'utf8')
  // document-home 为真实宿主；文件级 document:* 映射已随模块级收敛删除
  assert.match(itemHost, /'document-home': DocumentHomeSurface/)
  assert.doesNotMatch(itemHost, /DocumentItemSurface/)

  // document:home 模块宿主：完整 legacy mdViewer 整页嵌入（内部文件 tab 条
  // 保留——模块是原完整模块的嵌入，strip 只有模块 tab），adapter 按
  // singleton itemId 绑定（与 AgentSurface/ChatSurface 同一接线模式）
  const homeSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.match(homeSurface, /import MdViewer from '@\/components\/mdViewer\/index\.vue'/)
  assert.match(homeSurface, /createWorkbenchAdapter/)
  assert.match(homeSurface, /bindAdapter\(DOCUMENT_HOME_ITEM_ID/)
  assert.doesNotMatch(homeSurface, /getDocumentWorkbenchRuntime/)

  // mdViewer 自持文档域全部职责（controller/dirty guard/外部变更/退出保护），
  // 并对宿主暴露 workbench adapter
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /createDocumentController/)
  assert.match(mdViewer, /createDocumentWorkbenchAdapter/)
  assert.match(mdViewer, /defineExpose\(\{ createWorkbenchAdapter \}\)/)

  // 文件级投影层已删除（模块级收敛 边界6a）
  assert.ok(!fs.existsSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs')))
  assert.ok(!fs.existsSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntimeModel.mjs')))
  assert.ok(!fs.existsSync(path.join(root, 'src', 'components', 'workbench', 'DocumentItemSurface.vue')))
  // shell 订阅 document:home 的 singleton adapter（不再是 typed document adapter）
  assert.match(shell, /resolveAdapter\(DOCUMENT_HOME_ITEM_ID\)/)
  assert.doesNotMatch(shell, /resolveTypedAdapter\(ITEM_TYPE\.DOCUMENT\)/)
})

test('navigation coordinator switches to the workbench adapter behind the flag (P3-6a)', () => {
  const instance = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationCoordinatorInstance.mjs'), 'utf8')
  // flag 关 → legacy adapter；flag 开 → workbench adapter（设计 4.4 切换点）
  assert.match(instance, /isWorkbenchUiEnabled\(\)/)
  assert.match(instance, /createWorkbenchNavigationAdapter/)
  assert.match(instance, /createLegacyNavigationAdapter/)
  // workbench adapter 消费 store.open 与域 adapter，不 import 业务视图
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(adapter, /store\.open\(AGENT_ITEM_ID|openSingleton\(AGENT_ITEM_ID/)
  assert.match(adapter, /openSingleton\(CHAT_ITEM_ID/)
  assert.match(adapter, /openSingleton\(DOCUMENT_HOME_ITEM_ID/)
  assert.doesNotMatch(adapter, /import\s+.*(?:CodeHub|mdViewer|ChatView|DocumentItemView)/)
})

test('openDocTabs stays owned by the embedded mdViewer module (P3-6b superseded by 边界6a)', () => {
  // openDocTabs→items 一次性迁移随文件级分页退役：模块级收敛后文档模块
  // 内部的文件 tab 由 legacy mdViewer 的 openDocTabs 持久化自持（唯一 owner），
  // 不再需要迁移层
  assert.ok(!fs.existsSync(path.join(root, 'src', 'documents', 'documentTabsMigration.mjs')))
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /DOC_TABS_STORE_KEY = 'openDocTabs'/)
  assert.match(mdViewer, /restoreDocTabs/)
  assert.match(mdViewer, /persistDocTabs/)
})

test('shortcut/focus governance keeps hidden surfaces passive (P3-6c)', () => {
  // 程序化输入聚焦必须经 isPanelActive 闸门（设计 3.3：非 active surface
  // 不抢焦点）；helper 定义外不得残留直接 inputEl focus 调用
  const shellPanel = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
  for (const rel of [
    ['packages', 'agent', 'src', 'components', 'claudeCode', 'index.vue'],
    ['packages', 'agent', 'src', 'components', 'codeX', 'index.vue'],
  ]) {
    const indexSource = fs.readFileSync(path.join(root, ...rel), 'utf8')
    // 已切到公共壳的 provider：闸门与唯一直接 focus 在公共壳里，wrapper 只渲染壳、自身不得直接聚焦输入框
    const isShellWrapper = /<CliAgentPanelShell\b/.test(indexSource)
    if (isShellWrapper) {
      assert.match(indexSource, /<CliAgentPanelShell\b/, `${rel.join('/')}: wrapper 必须渲染公共壳 CliAgentPanelShell`)
      assert.doesNotMatch(indexSource, /inputEl\.value\??\.focus\(\)/, `${rel.join('/')}: 壳 wrapper 自身不得直接调用 inputEl focus`)
    }
    const source = isShellWrapper ? shellPanel : indexSource
    assert.match(source, /function focusChatInput\(\) \{\s*if \(!isPanelActive\.value\) return/)
    const directCalls = source.match(/inputEl\.value\??\.focus\(\)/g) || []
    assert.equal(directCalls.length, 1, `${rel.join('/')}: 直接 inputEl focus 只能存在于 focusChatInput helper 内`)
  }
  // group 内容区 pointerdown → 显式激活 group（点击即焦点归属）
  assert.match(shell, /activateGroupCommand/)
  assert.match(shell, /@pointerdown\.capture="onGroupPointerDown\(PRIMARY_GROUP_ID\)"/)
  assert.match(shell, /@pointerdown\.capture="onGroupPointerDown\(SECONDARY_GROUP_ID\)"/)
  // 文档模块的 Ctrl+S/Ctrl+Tab 仅 active 生效（嵌入模式经 surfaceState 显式
  // 激活协议门控，驻车/隐藏 surface 不抢快捷键——设计 3.3）
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /props\.surfaceState \? Boolean\(props\.surfaceState\.active\) : _isDocActive\.value/)
})

test('agent cluster drag reorder delegates to the CodeHub adapter (P3-6d)', () => {
  // strip：命令经 reorder 事件上抛（可拖集合在 P3-7a 扩到 item tab，draggable 表达式由 7a 锁定）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /emit\('reorder', dragTab\.value, tab\)/)
  // group 透传 reorder；shell 以 AGENT adapter 分发纯命令
  const group = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchGroup.vue'), 'utf8')
  assert.match(group, /@reorder="\(tab, targetTab\) => emit\('reorder', tab, targetTab\)"/)
  assert.match(shell, /@reorder="onReorder"/)
  assert.match(shell, /reorderTabCommand\(\{ tab, targetTab, adapter: registry\.resolveAdapter\(AGENT_ITEM_ID\) \}\)/)
  // 纯命令只委托，不自行排序（顺序事实源是 CodeHub）
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /adapter\.reorderProjects\(tab\.clusterIndex, targetTab\.clusterIndex\)/)
})

test('cross-group tab move is rejected under v5 invariant while strip wiring stays (P3-7a)', () => {
  // item tab 仍可拖起（拖拽协议保留），但强不变式下跨栏移动一律拒绝：
  // 左侧只允许 Agent、内容固定在 secondary，不再亮空 secondary drop target。
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /:draggable="tab\.kind === 'agent-project' \|\| tab\.kind === 'item'"/)
  assert.match(tabs, /emit\('move-tab', props\.draggedTab\)/)
  assert.match(tabs, /emit\('tab-drag-start', tab\)/)
  // group 携带自身 id 透传；shell 维护拖源状态并下发"另一组的拖源"
  const group = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchGroup.vue'), 'utf8')
  assert.match(group, /@move-tab="tab => emit\('move-tab', tab, group\.id\)"/)
  assert.match(shell, /:dragged-tab="draggedTabFor\(PRIMARY_GROUP_ID\)"/)
  assert.match(shell, /:dragged-tab="draggedTabFor\(SECONDARY_GROUP_ID\)"/)
  assert.match(shell, /moveTabCommand\(\{ tab, targetGroupId, store, layout: snapshot\.value\.layout \}\)/)
  // 单 group 拖 tab 不再亮出空 secondary drop target（强不变式下没有可落子的跨栏移动）
  assert.match(shell, /const showSecondaryDropTarget = computed\(\(\) => \{[\s\S]*?return false/)
  // 纯命令：agent 项目 tab 映射整个 slot；内容/Agent 固定角色拒绝
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /tab\.kind === 'agent-project'\) itemId = AGENT_ITEM_ID/)
  assert.match(model, /reason: 'agent-fixed-primary'/)
  assert.match(model, /reason: 'content-fixed-secondary'/)
  assert.doesNotMatch(model, /reason: 'primary-not-empty'/)
})

test('narrow-shell parking and three-state visibility without rewriting ownership (P3-7b)', () => {
  // shell：ResizeObserver 判定 + 三态展示可见性（agent/split/content）+ 窄屏 parked
  assert.match(shell, /new ResizeObserver\(\(\) => updateNarrowParked\(\)\)/)
  assert.match(shell, /const primaryVisible = computed\(\(\) =>\s*presentationMode\.value === LAYOUT_MODES\.AGENT \|\| presentationMode\.value === LAYOUT_MODES\.SPLIT/)
  assert.match(shell, /const secondaryVisible = computed\(\(\) =>\s*presentationMode\.value === LAYOUT_MODES\.CONTENT\s*\|\| presentationMode\.value === LAYOUT_MODES\.SPLIT\s*\|\| showSecondaryDropTarget\.value/)
  assert.match(shell, /const splitterVisible = computed\(\(\) =>\s*twoGroups\.value && !narrowParked\.value && presentationMode\.value === LAYOUT_MODES\.SPLIT/)
  assert.match(shell, /v-show="primaryVisible"/)
  assert.match(shell, /v-if="splitterVisible"/)
  assert.match(shell, /v-show="secondaryVisible"/)
  // host 计划：agent 隐藏 secondary、content 隐藏 primary、split 两侧可见；窄屏 parked 由 effectiveLayoutMode 退化
  assert.match(shell, /const parkedGroupId = presentationMode\.value === LAYOUT_MODES\.AGENT\s*\?\s*SECONDARY_GROUP_ID\s*:\s*presentationMode\.value === LAYOUT_MODES\.CONTENT\s*\?\s*PRIMARY_GROUP_ID\s*:\s*null/)
  assert.match(shell, /parkedGroupId,/)
  assert.match(shell, /watch\(narrowParked, parked => \{\s*if \(parked\) cancelSplitterDrag\(\)[\s\S]*?advanceHostPlan\(\)/)
  assert.doesNotMatch(shell, /resolveParkedPromotion/)
  // 纯函数：2×320 阈值 + parked 不再把内容搬入 primary（兼容查询恒 null）
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /MIN_GROUP_WIDTH_PX = 320/)
  assert.match(model, /containerWidthPx < minGroupPx \* 2/)
  assert.match(model, /export function resolveParkedPromotion\(\) \{\s*return null/)
  // 展示模式：split + narrowParked 退化为 agent 展示，持久化 layoutMode 不被改写
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /export function effectiveLayoutMode\(layout, \{ narrowParked = false \} = \{\}\)/)
  assert.match(layoutModel, /if \(normalized\.ui\.layoutMode === LAYOUT_MODES\.SPLIT\) \{\s*return narrowParked \? LAYOUT_MODES\.AGENT : LAYOUT_MODES\.SPLIT/)
  // host 计划：parked group 的 surface visible/active=false，anchor 不改写
  const hostModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchItemHostModel.mjs'), 'utf8')
  assert.match(hostModel, /groupId !== parkedGroupId/)
})

test('item caps are enforced with an explicit user notice (P3-7c)', () => {
  // 预检与 openItem 同口径（单一口径源，上限不产生静默拒绝）
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /export function openItemBlockReason\(/)
  assert.match(layoutModel, /if \(openItemBlockReason\(layout, itemId, item\)\) return normalizeLayout\(layout\)/)
  // 打开路径先预检再写 store；超限经 notifier 明确提示
  const navAdapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(navAdapter, /openItemBlockReason\(store\.getSnapshot\(\)\.layout/)
  assert.match(navAdapter, /notifyWorkbenchLimit\(blockReason\)/)
  // notifier 由 shell 注册 ElMessage 实现（i18n 文案），卸载时清理；未注册降级 warn 不静默。
  // 模块级收敛（边界6c）后只有 20 item 总上限——16 document 上限随类型退役
  assert.match(shell, /setWorkbenchNotifier\(\(\) =>/)
  assert.match(shell, /i18n\.global\.t\('workbench\.itemsLimit'\)/)
  assert.doesNotMatch(shell, /documents-limit|documentsLimit/)
  assert.doesNotMatch(layoutModel, /MAX_DOCUMENT_ITEMS|documents-limit/)
  const notices = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNotices.mjs'), 'utf8')
  assert.match(notices, /console\.warn/)
  // i18n 文案双语就位（documentsLimit 已删除）
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"itemsLimit"/)
  assert.doesNotMatch(zh, /"documentsLimit"/)
  assert.match(en, /"itemsLimit"/)
  assert.doesNotMatch(en, /"documentsLimit"/)
})

test('Ctrl+W routes by the active combined-tab kind (P3-7d)', () => {
  // shell 根级 keydown（焦点在 shell 内任意 surface 时冒泡到达）
  assert.match(shell, /@keydown="onShellKeydown"/)
  assert.match(shell, /closeActiveTabCommand\(\{/)
  assert.match(shell, /parkedGroupId: narrowParked\.value \? SECONDARY_GROUP_ID : null/)
  // 纯命令：agent slot 关 CodeHub 当前项目；其余走 closeTabCommand 三分发；
  // parked/不存在 group normalize 到 primary
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /adapter\?\.getSnapshot\?\.\(\)\?\.activeProjectId/)
  assert.match(model, /groupId === parkedGroupId \|\| !layout\.groups\?\.some/)
})

test('document open path cannot silently lose intents (R3)', () => {
  // 模块级收敛（边界6a）：open-document intent 聚焦 document:home 模块 tab，
  // 真实文件经 main 的 md-content 通道送达嵌入的 mdViewer（legacy 交付通道）。
  // booting 期间 dispatch 静默丢弃：adapter 先等 boot 再碰布局
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(adapter, /if \(typeof store\.boot === 'function'\) await store\.boot\(\)/)
  // mdViewer 的 payload 队列保序 + pending 队列在挂载时 drain（不丢文件）
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /window\.electronAPI\?\.onMdContent\?\.\(enqueuePayload\)/)
  assert.match(mdViewer, /await drainPendingPayloads\(\)/)
  // store：并发 boot 共享同一次 load
  const store = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchStore.mjs'), 'utf8')
  assert.match(store, /bootPromise/)
  assert.match(store, /if \(!bootPromise\)/)
})

test('item host Teleport defers target resolution past initial mount', () => {
  // anchor 由 WorkbenchGroup 渲染在同一子树内：初次挂载时 wb-shell 根元素
  // 尚未插入 document，同步 querySelector 必失败（Teleport target null →
  // component update 崩溃）。Vue 3.5+ deferred teleport 在子树挂载完成后解析。
  const host = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchItemHost.vue'), 'utf8')
  assert.match(host, /<Teleport defer :to="`#\$\{state\.anchorId\}`">/)
})

test('move-tab rejection is surfaced with role-fixed reasons and drop target stays hidden (R8)', () => {
  // 强不变式下所有跨栏移动被拒：不亮出 secondary drop target，也不静默吃掉拖拽
  assert.match(shell, /const showSecondaryDropTarget = computed\(\(\) => \{[\s\S]*?return false/)
  assert.match(shell, /result\?\.status === 'rejected'/)
  assert.match(shell, /result\.reason === 'agent-fixed-primary'/)
  assert.match(shell, /ElMessage\.warning\(i18n\.global\.t\('workbench\.agentPinnedPrimary'\)\)/)
  assert.match(shell, /result\.reason === 'content-fixed-secondary'/)
  assert.match(shell, /ElMessage\.warning\(i18n\.global\.t\('workbench\.contentPinnedSecondary'\)\)/)
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"agentPinnedPrimary"/)
  assert.match(zh, /"contentPinnedSecondary"/)
  assert.match(en, /"agentPinnedPrimary"/)
  assert.match(en, /"contentPinnedSecondary"/)
  assert.doesNotMatch(zh, /"primaryNotEmpty"/)
  assert.doesNotMatch(en, /"primaryNotEmpty"/)
})

test('Ctrl+W ignores key auto-repeat (R7)', () => {
  // 长按 Ctrl+W 的自动重复不得连关 tab：每次击键只关一个
  assert.match(shell, /if \(event\.repeat\) return/)
  assert.match(shell, /closeActiveTabCommand\(\{/)
})

test('in-flight splitter drag is cancelled when the splitter unmounts (R6)', () => {
  // narrowParked 翻转销毁 splitter（v-if），在途拖拽不取消则 dragState 残留、
  // 布局冻结在 dragSize（pointermove/up 随元素销毁丢失）；三态切换销毁
  // splitter（splitterVisible 翻 false）——同一取消收口
  assert.match(shell, /watch\(narrowParked, parked => \{\s*if \(parked\) cancelSplitterDrag\(\)/)
  assert.match(shell, /watch\(presentationMode, \(\) => \{\s*cancelSplitterDrag\(\)/)
  assert.match(shell, /function cancelSplitterDrag\(\) \{\s*if \(!dragState\) return/)
  assert.match(shell, /removeEventListener\('pointerup', onSplitterUp\)/)
})

test('navigation dispatch never rejects and waits for store boot (R5)', () => {
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  // booting 期间 dispatch 静默丢弃：路由成功后先等 boot，再碰布局
  assert.match(adapter, /if \(typeof store\.boot === 'function'\) await store\.boot\(\)/)
  // dispatch 永不 reject：下游异常归一为 { accepted:false, reason }（dispatch-failed 兜底）
  assert.match(adapter, /catch \(error\) \{\s*return \{ accepted: false, requestId: intent\.requestId, reason: error\?\.message \|\| 'dispatch-failed' \}/)
})

test('document load failures surface with a retry affordance (F1)', () => {
  // 模块级收敛（边界6a）：文档打开/恢复全部回到 legacy mdViewer 通道
  // （payload 恒带真实 filePath describe；openDocTabs 持久化真实路径）。
  // 加载失败不再渲染成空 "0 lines 0 B"：错误卡 + 重试入口
  const itemView = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentItemView.vue'), 'utf8')
  assert.match(itemView, /v-else-if="tab\.isLoadError"/)
  assert.match(itemView, /@click="emit\('retry'\)"/)
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"loadFailed": "文档加载失败"/)
  assert.match(en, /"loadFailed": "Failed to load document"/)
})

test('tab strip reserves the window-controls area and exposes a drag region (F2)', () => {
  // 无边框窗口：控制按钮（3×46px，mac 0）固定在 strip 右上，滚动区外的
  // spacer 兄弟节点保证 tab 再多也滑不到按钮底下（同 DocumentHome 方案）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /class="wb-tabs-window-spacer"/)
  assert.match(tabs, /\.wb-tabs-window-spacer \{[^}]*flex: 0 0 var\(--mc-window-controls-width, 138px\)/s)
  // strip 空白区整体可拖窗口；可交互元素（tab / "+"）退出拖拽区
  assert.match(tabs, /\.wb-tabs \{[^}]*-webkit-app-region: drag/s)
  assert.match(tabs, /\.wb-tab,\s*\n\.wb-tab-add \{\s*-webkit-app-region: no-drag/)
  // 边界9 回归修复（窗口按钮"只有上方可点击"）→ 边界13 容器化：双区改造后
  // zone 不 flex-grow，右端工具区（分页按钮 + spacer）收进同一 trailing
  // 容器，单条 margin-left:auto 钉在 strip 最右端（原"双 auto + 相邻复位"
  // 三规则，插入/换序即静默破版——评审清理）；且仅最右可见 group 渲染
  // spacer（shell 判定下发，其余栏位不白吃 138px）
  assert.match(tabs, /class="wb-tabs-trailing"/)
  assert.match(tabs, /\.wb-tabs-trailing \{[^}]*margin-left: auto/s)
  assert.doesNotMatch(tabs, /\.wb-tab-paged-toggle \+ \.wb-tabs-window-spacer/)
  assert.doesNotMatch(tabs, /\.wb-tabs-window-spacer \{[^}]*margin-left/s)
  assert.match(tabs, /v-if="reserveWindowControls"/)
  const group = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchGroup.vue'), 'utf8')
  assert.match(group, /:reserve-window-controls="reserveWindowControls"/)
  // 边界13：双 group 下"最右可见"= secondaryVisible 本身，直接绑布尔，
  // 不再绕道 rightmostVisibleGroupId 的 id 比较（评审简化）
  const shell = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchShell.vue'), 'utf8')
  assert.match(shell, /:reserve-window-controls="!secondaryVisible"/)
  assert.match(shell, /:reserve-window-controls="secondaryVisible"/)
  assert.doesNotMatch(shell, /rightmostVisibleGroupId/)
})

test('item tabs carry type icons and the agent iconfont is sized by font (F3)', () => {
  // model 投影 icon 字段：singleton 模块固定语义图标（chat/docs）；
  // 文件级 viewer 图标随 document 类型退役（边界6c）
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export function iconForItem\(itemId\)/)
  assert.match(model, /icon: iconForItem\(itemId\),/)
  assert.doesNotMatch(model, /resolveDocumentViewerType|documentTitleFromItemId/)
  // strip 渲染类型图标；agent iconfont 按字号渲染（不是 background-image）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /class="wb-tab-file-icon"/)
  assert.match(tabs, /\.wb-tab-agent-icon \{\s*font-size: 14px/)
  assert.doesNotMatch(tabs, /\.wb-tab-agent-icon \{[^}]*background-size/s)
})

test('agent slot is pinned first in its group and the strip shows a zone separator (P4-1 / v5 强不变式)', () => {
  // 强不变式：primary 恒为 ['agent:codehub']；旧 primary 内容 tab 迁入 secondary
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /const movedFromPrimary = rawPrimary\.itemIds\.filter\(itemId => itemId !== AGENT_ITEM_ID\)/)
  assert.match(layoutModel, /activeItemId: AGENT_ITEM_ID,\s*itemIds: \[AGENT_ITEM_ID\],/)
  assert.match(layoutModel, /强不变式：Agent 恒在 primary 且为 active/)
  assert.match(layoutModel, /primary\.activeItemId = AGENT_ITEM_ID/)
  // strip 在 agent 区与辅助分页区之间渲染分区界标（边界8b：两区独立滚动容器，
  // 双区共存时各占至多 50% 可见宽度）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /class="wb-zone-separator"/)
  assert.match(tabs, /agentTabs = computed\(\(\) => props\.tabs\.filter\(tab => tab\.type === 'agent'\)\)/)
  assert.match(tabs, /\.wb-zone-separator \{/)
  assert.match(tabs, /\.wb-tabs\.has-dual-zones \.wb-tabs-zone \{/)
})

test('single workspace: dual-view projection machinery is gone (P4-2/边界6b)', () => {
  // 单一工作区（边界6b 用户决策①②）：文档/对话是工作区内模块 tab，
  // 不再是独立整页——双视图投影机械（VIEW_MODE/视图过滤/viewFilter）
  // 整体删除，分页只有一批，布局 schema 不含任何视图状态
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.doesNotMatch(model, /VIEW_MODE|viewModeForRoutePath|itemInView|filterTabsForView|groupHasViewItems|effectiveActiveItemId/)
  // 命令恒作用于布局 active（无视图参数）
  assert.match(model, /export function activateGroupCommand\(\{ store, layout, groupId \} = \{\}\)/)
  assert.match(model, /export async function closeActiveTabCommand\(\{ layout, store, adapter, parkedGroupId = null \} = \{\}\)/)

  // host 计划：viewFilter 参数删除——visible 只看布局 active + parked
  const hostModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchItemHostModel.mjs'), 'utf8')
  assert.doesNotMatch(hostModel, /viewFilter|inView/)
  assert.match(hostModel, /group\.activeItemId === itemId/)

  // shell：无路由派生视图、无 docs 保底 watch、strip 不过滤
  assert.doesNotMatch(shell, /viewMode|viewFilter|filterTabsForView|groupHasViewItems|effectiveActiveItemId/)
  assert.doesNotMatch(shell, /useRoute/)

  // 视图状态不得写进布局 schema（红线保持）
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.doesNotMatch(layoutModel, /viewMode/)
})

test('sidebar entries converge to the single workspace and show a pending badge (P4-3/边界6b)', () => {
  // 单一工作区路由词汇（边界6b）：workspace 模式所有 intent 恒映射
  // /main/codeHub；占位与真实路径同一语义（模块聚焦由 adapter 完成）
  const intent = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationIntent.mjs'), 'utf8')
  assert.match(intent, /export const WORKBENCH_WORKSPACE_PATH = '\/main\/codeHub'/)
  assert.match(intent, /export const LEGACY_DOCUMENT_HOME_RESOURCE_ID = 'legacy:\/\/document-viewer'/)
  assert.match(intent, /export function resolveIntentRoute\(intent, \{ workspace = false \} = \{\}\)/)
  assert.match(intent, /return \{ path: workspace \? WORKBENCH_WORKSPACE_PATH : '\/main\/mdViewer' \}/)
  // legacy adapter（flag 关）不开 workspace——历史映射 /main/mdViewer 不变
  assert.match(intent, /const route = resolveIntentRoute\(intent\)/)

  // workbench adapter 恒 workspace 解析；原地激活跳过冗余导航（fullPath 精确
  // 比较：coordinator 透传的已激活 intent 不再制造 redundant push）
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(adapter, /const currentRoute = router\.currentRoute\?\.value/)
  assert.match(adapter, /targetFullPath === currentRoute\?\.fullPath/)
  assert.match(adapter, /resolveIntentRoute\(intent, \{ workspace: true \}\)/)
  const coordinator = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationCoordinator.mjs'), 'utf8')
  assert.match(coordinator, /workspaceRouting = false/)
  assert.match(coordinator, /resolveIntentRoute\(intent, \{ workspace: workspaceRouting \}\)/)
  const instance = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationCoordinatorInstance.mjs'), 'utf8')
  assert.match(instance, /workspaceRouting: isWorkbenchUiEnabled\(\)/)

  // router guard：flag 开时旧文档/对话整页路由重定向到工作区
  const routerSource = fs.readFileSync(path.join(root, 'src', 'router.js'), 'utf8')
  assert.match(routerSource, /isWorkbenchUiEnabled\(\) && \(to\.path === '\/main\/mdViewer' \|\| to\.path === '\/main\/chat'\)/)
  assert.match(routerSource, /next\(\{ path: '\/main\/codeHub', replace: true \}\)/)

  // 侧栏"项目"待处理徽标：Main.vue 提供 ref + has-pending 层级（running >
  // pending > notification），codeHub 按 unifiedTabs.hasPendingTool 更新
  const mainSource = fs.readFileSync(path.join(root, 'src', 'Main.vue'), 'utf8')
  assert.match(mainSource, /provide\("codehubHasPending", codehubHasPending\)/)
  assert.match(mainSource, /'has-pending': !codehubHasRunning && codehubHasPending && activeIndex !== '\/main\/codeHub'/)
  assert.match(mainSource, /&\.has-pending::after \{/)
  const codehub = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'codeHub', 'index.vue'), 'utf8')
  assert.match(codehub, /const codehubHasPending = inject\('codehubHasPending', null\)/)
  assert.match(codehub, /unifiedTabs\.value\.some\(t => t\.hasPendingTool\)/)
})
test('module fullscreen/paged button toggles split ↔ content for document module (P4-4/边界6a)', () => {
  // 模块内“全屏模式/分页”文字按钮：内容模块恒在 secondary，点击统一映射
  // 三态 split ↔ content（持久化布局模式，不再有运行时最大化/跨组移动）
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export function splitItemCommand\(\{ itemId, store, layout \} = \{\}\)/)
  assert.match(model, /if \(source\.id !== SECONDARY_GROUP_ID\) return \{ status: 'rejected', reason: 'content-fixed-secondary' \}/)
  assert.match(model, /const nextMode = currentMode === LAYOUT_MODES\.CONTENT \? LAYOUT_MODES\.SPLIT : LAYOUT_MODES\.CONTENT/)
  assert.match(model, /setLayoutModeCommand\(\{ store, layout: currentLayout, mode: nextMode \}\)/)
  assert.match(model, /return \{ status: 'toggled', layoutMode: nextMode \}/)

  // 工具栏按钮由宿主下发 splitTarget 门控；边界8d：按钮文案表达目标模式
  const home = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(home, /splitTarget: \{ type: String, default: '' \}/)
  assert.match(home, /'split-right',/)
  assert.match(home, /v-if="splitTarget"/)
  assert.match(home, /@click="emit\('split-right'\)"/)
  assert.match(home, /\$t\(splitTarget === 'left' \? 'doc\.toggleFull' : 'doc\.togglePaged'\)/)

  // 宿主接线：内容固定在 secondary，content → 'right'（分页），其余 → 'left'（全屏模式）
  const surface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.match(surface, /import \{ LAYOUT_MODES, SECONDARY_GROUP_ID \} from '@\/workbench\/layoutModel\.mjs'/)
  assert.match(surface, /import \{[^}]*splitItemCommand[^}]*\} from '@\/workbench\/workbenchShellModel\.mjs'/)
  assert.match(surface, /candidate\.itemIds\.includes\(DOCUMENT_HOME_ITEM_ID\)/)
  assert.match(surface, /if \(!group \|\| group\.id !== SECONDARY_GROUP_ID\) return ''/)
  assert.match(surface, /return layout\.ui\?\.layoutMode === LAYOUT_MODES\.CONTENT \? 'right' : 'left'/)
  assert.match(surface, /splitItemCommand\(\{ itemId: DOCUMENT_HOME_ITEM_ID, store, layout: store\.getSnapshot\(\)\.layout \}\)/)
  assert.match(surface, /:split-target="splitTarget"/)
  assert.match(surface, /@split-right="onSplitRight"/)

  // i18n 双语 key（边界8d：togglePaged/toggleFull 取代 splitRight/mergeLeft）
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"togglePaged": "分页"/)
  assert.match(zh, /"toggleFull": "全屏模式"/)
  assert.match(en, /"togglePaged": "Paged"/)
  assert.match(en, /"toggleFull": "Fullscreen"/)
  assert.doesNotMatch(zh, /"splitRight"|"mergeLeft"/)
  assert.doesNotMatch(en, /"splitRight"|"mergeLeft"/)
})

test('document module keeps its own chrome; strip scrolls horizontally (P4-5/边界6a)', () => {
  // 模块级收敛（边界6a）：文档 chrome（工具栏 + 内部文件 tab 条）内聚在
  // 嵌入的 mdViewer 模块自身——不再有"chrome 跟随文件级 surface"的双层
  // 工具栏（边界5 的文件级方案随文件级分页退役）

  // strip：竖向滚轮映射横向滚动（同 legacy 口径；边界8b 起按分区各自接管）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /class="wb-tabs-zone"/)
  assert.match(tabs, /@wheel="onZoneWheel\(\$event, zone\.id\)"/)
  assert.match(tabs, /el\.scrollLeft \+= event\.deltaY/)

  // 主题级联：唯一事实源 docTheme.css，mdViewer scoped 导入即覆盖模块全域
  const theme = fs.readFileSync(path.join(root, 'src', 'documents', 'docTheme.css'), 'utf8')
  assert.match(theme, /--doc-code-surface-bg: var\(--cc-bg-code-deep, #111827\)/)
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /@import '@\/documents\/docTheme\.css';/)
  assert.doesNotMatch(mdViewer, /--doc-code-surface-bg: var\(--cc-bg-code-deep.*\n\s+--doc-code-surface-text/) // 变量块已抽走

  // 全屏按钮已随双视图退役（边界6b）：prop/emit/i18n 全部移除
  const home = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.doesNotMatch(home, /fullscreenTarget|fullscreen/)
  assert.match(mdViewer, /const emit = defineEmits\(\['split-right'\]\)/)

  // 宿主接线：mdViewer 接收 surfaceState/split props（无 fullscreen 透传）
  const surface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.match(surface, /:surface-state="moduleSurfaceState"/)
  assert.match(surface, /:split-target="splitTarget"/)
  assert.doesNotMatch(surface, /fullscreen/)

  // 全屏 i18n key 已删除
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.doesNotMatch(zh, /"fullscreen"|"backToProject"/)
  assert.doesNotMatch(en, /"fullscreen"|"backToProject"/)
})

test('file-level document item type machinery is fully retired (P4-6/边界6c)', () => {
  // 模块级收敛收尾（边界6 决策①）：workbench item 只有 singleton 模块
  // （agent/chat/document-home）。文件级 document 类型及其专属机械整体删除：
  // - layoutModel：MAX_DOCUMENT_ITEMS/documents-limit/filePath 白名单
  // - registry：ITEM_TYPE.DOCUMENT/documentItemId/parseDocumentItemId/typed
  //   adapter 绑定/DIRTY 关闭语义
  // - shellModel：documentTitleFromItemId/viewer 图标/dirty guard 分发
  // 旧持久化布局的 document:* item 由 normalize 按未知类型丢弃（迁移自动完成，
  // 单测锁定），main 进程 schema 与 renderer 同一类型集合。
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /new Set\(\['agent', 'chat', 'document-home', 'web-preview'\]\)/)
  assert.doesNotMatch(layoutModel, /MAX_DOCUMENT_ITEMS|documents-limit|filePath/)
  assert.doesNotMatch(layoutModel, /'document'/)

  const schema = fs.readFileSync(path.join(root, 'electron', 'workbench', 'layoutSchema.js'), 'utf8')
  assert.match(schema, /new Set\(\['agent', 'chat', 'document-home', 'web-preview'\]\)/)
  assert.doesNotMatch(schema, /documentCount/)
  assert.doesNotMatch(schema, /'document'/)

  const registry = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchRegistry.mjs'), 'utf8')
  assert.match(registry, /export const ITEM_TYPE = Object\.freeze\(\{\s*AGENT: 'agent',\s*CHAT: 'chat',\s*DOCUMENT_HOME: 'document-home',\s*WEB_PREVIEW: 'web-preview',\s*\}\)/)
  assert.doesNotMatch(registry, /documentItemId|parseDocumentItemId|typedAdapters|resolveTypedAdapter|DOCUMENT_ITEM_PREFIX|DIRTY/)
  assert.doesNotMatch(registry, /'document'/)

  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export function requestItemClose\(\{ itemId, store \} = \{\}\)/)
  assert.doesNotMatch(model, /documentTitleFromItemId|parseDocumentItemId|resolveDocumentViewerType|adapter\.requestClose|resolveAdapter/)

  // DocumentHome 的 external 呈现残留随文件级 surface 一并清除
  const home = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.doesNotMatch(home, /tabPresentation/)
})

test('sidebar module entries open beside as a VSCode-style split; document landing shows recent docs (P4-7/边界7)', () => {
  // 边界7（用户真机反馈）：侧栏/首页"文档/对话"点击不再是切换当前 pane 的
  // active tab（已激活时纯回声=用户感知"没反应"），而是 target:'beside'——
  // 模块在右栏分屏打开，agent 对话恒留左栏；两栏各自顶部 tab 条（布局引擎
  // openItem beside 路径早已支持，本边界接通入口）。模块已在布局时 reveal。
  const main = fs.readFileSync(path.join(root, 'src', 'Main.vue'), 'utf8')
  assert.match(main, /openChatHome = \(\) => dispatchNavIntent\(\{ type: 'focus-chat', target: 'beside' \}\)/)
  assert.match(main, /openMdBrowser = \(\) => dispatchNavIntent\(\{ type: 'open-document', resourceId: 'legacy:\/\/document-viewer', target: 'beside' \}\)/)

  const homeView = fs.readFileSync(path.join(root, 'src', 'views', 'Home.vue'), 'utf8')
  assert.match(homeView, /openDocBrowser = \(\) => dispatchNavIntent\(\{ type: 'open-document', resourceId: 'legacy:\/\/document-viewer', target: 'beside' \}\)/)

  // agent 消息里点文档链接同一语义：对话旁分屏看文档
  const intent = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationIntent.mjs'), 'utf8')
  const payloadFn = intent.slice(intent.indexOf('export function documentPayloadToIntent'))
  assert.ok(payloadFn.includes("target: 'beside'"), 'documentPayloadToIntent must open beside')

  // 文档模块落地页（"从首页进去是空的"修复）：空态不再是死图标——
  // 最近文档列表（recentDocs setting，与 App 首页同源）点击直接打开
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /class="doc-landing"/)
  assert.match(mdViewer, /v-for="doc in recentDocs"/)
  assert.match(mdViewer, /function openRecentDoc\(/)
  assert.match(mdViewer, /function loadRecentDocs\(/)

  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"recentDocs"/)
  assert.match(en, /"recentDocs"/)
})

test('three-mode v5 defaults to split 30/70 with VSCode-style focus/attention colors; sidebar doc icon toggles split ↔ content (P4-8/边界8)', () => {
  // 新开 secondary 默认 30/70（split 预设），不再保留 50/50 标准分屏。
  // v1 旧默认 0.62/0.38 的迁移判定保留（避免误伤手动值）；v1–v4 迁移受测于 layout 单测。
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /primary\.size = FOCUS_SPLIT_PRIMARY_SIZE/)
  assert.match(layoutModel, /defaultGroup\(SECONDARY_GROUP_ID, 1 - FOCUS_SPLIT_PRIMARY_SIZE\)/)
  assert.doesNotMatch(layoutModel, /primary\.size = 0\.5|defaultGroup\(SECONDARY_GROUP_ID, 0\.5\)/)
  assert.doesNotMatch(layoutModel, /primary\.size = 0\.62|defaultGroup\(SECONDARY_GROUP_ID, 0\.38\)/)
  assert.match(layoutModel, /export const WORKBENCH_LAYOUT_VERSION = 5/)
  assert.match(layoutModel, /raw\.version === LEGACY_LAYOUT_VERSION\s*&&\s*primaryRaw\?\.size === 0\.62 && secondaryRaw\?\.size === 0\.38/)

  // ② 焦点表达 VSCode 化：pane 内容区不描蓝边；非 active 组的 active tab
  // 底线灰化（焦点栏一眼可辨）
  const group = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchGroup.vue'), 'utf8')
  assert.doesNotMatch(group, /box-shadow/)
  assert.match(group, /:is-active-group="isActiveGroup"/)
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /\.wb-tabs\.group-inactive \.wb-tab\.active \{/)
  // ③ 提醒色三分：pending=琥珀 --cc-warning，task-done=绿 --cc-success，active=蓝
  assert.match(tabs, /\.wb-tab\.task-done:not\(\.active\) \{\s*color: var\(--cc-success/)
  assert.match(tabs, /'session-pending': tab\.pending && !tab\.active/)
  assert.match(tabs, /\.wb-tab\.session-pending:not\(\.active\) \{[^}]*var\(--cc-warning/s)
  assert.match(tabs, /\.wb-status-dot\.pending \{[^}]*var\(--cc-warning/s)
  assert.doesNotMatch(tabs, /\.wb-tab\.session-pending[^{]*\{[^}]*--cc-danger/s)

  // ④ 侧栏“文档”图标：文档模块已是 secondary active 时再点 = 右侧全屏
  // （split ↔ content 持久化三态）；真实文件路径 intent 永不 toggle。
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(adapter, /intent\.resourceId === LEGACY_DOCUMENT_HOME_RESOURCE_ID && intent\.target === 'beside'/)
  assert.match(adapter, /toggleDocumentHomePagedCommand\(\{ store, layout: store\.getSnapshot\(\)\.layout \}\)/)
  assert.match(adapter, /toggled\.status === 'blocked'/)
  const shellModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  // 泛化手势（验收 Q1：浏览器/对话/文档共用同一 toggleItemPagedCommand）
  assert.match(shellModel, /export function toggleItemPagedCommand\(\{ itemId, store, layout \} = \{\}\)/)
  assert.match(shellModel, /group && group\.id === SECONDARY_GROUP_ID && group\.activeItemId === itemId/)
  assert.match(shellModel, /const nextMode = currentMode === LAYOUT_MODES\.CONTENT \? LAYOUT_MODES\.SPLIT : LAYOUT_MODES\.CONTENT/)
  assert.match(shellModel, /setLayoutModeCommand\(\{ store, layout: normalized, mode: nextMode \}\)/)
  assert.doesNotMatch(shellModel, /store\.move\(itemId, targetGroupId\)/)
  // reveal/open 收口进命令——同一预检 + 上限提示，不再两处实现
  assert.match(shellModel, /openItemBlockReason\(normalized, itemId, descriptor\)/)
  assert.match(shellModel, /notifyWorkbenchLimit\(blockReason\)/)
  assert.match(shellModel, /store\.open\(itemId, descriptor, \{ target: 'beside' \}\)/)
  // 文档模块专用薄包装：侧栏“文档”入口沿用（委托泛化命令）
  assert.match(shellModel, /toggleItemPagedCommand\(\{ itemId: DOCUMENT_HOME_ITEM_ID, store, layout \}\)/)
  // descriptor 唯一事实源在 registry（评审清理：字面量第 4 份拷贝消除）
  const registrySrc = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchRegistry.mjs'), 'utf8')
  assert.match(registrySrc, /export function descriptorForItem\(itemId\)/)
  assert.doesNotMatch(adapter, /ITEM_TYPE\.DOCUMENT_HOME, singleton: true \}\)/)
})

test('strip paged icon is removed; the fixed three-key layout switch replaces it (P4-9/边界11 → v5 三态)', () => {
  // 红框 .wb-tab-paged-toggle 与 pagedToggle 管线彻底删除（文档/浏览器/对话
  // 的“全屏模式/分页”文字按钮保留并统一映射三态）。
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  const group = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchGroup.vue'), 'utf8')
  const shell = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchShell.vue'), 'utf8')
  for (const source of [tabs, group, shell]) {
    assert.doesNotMatch(source, /wb-tab-paged-toggle|pagedToggle|toggle-paged|toggleDocumentHomePagedCommand/)
    assert.doesNotMatch(source, /wb-split-mode|splitModeOptions|select-split-mode|SPLIT_MODES/)
  }
  // Tabs：三键分段控件（左侧全屏 / 分栏 / 右侧全屏）位于 trailing 区
  assert.match(tabs, /class="wb-tabs-trailing"/)
  assert.match(tabs, /\.wb-tabs-trailing \{[^}]*margin-left: auto/s)
  assert.match(tabs, /class="wb-layout-mode-switch"/)
  assert.match(tabs, /data-testid="workbench-layout-mode-switch"/)
  assert.match(tabs, /:data-testid="`workbench-layout-mode-\$\{option\.id\}`"/)
  assert.match(tabs, /@click\.stop="onSelectLayoutMode\(option\.id\)"/)
  assert.match(tabs, /:disabled="Boolean\(option\.disabled\)"/)
  assert.match(tabs, /aria-pressed/)
  assert.match(tabs, /role="group"/)
  assert.match(group, /:layout-mode="layoutMode"[\s\S]*@select-layout-mode="mode => emit\('select-layout-mode', mode\)"/)
  // Shell：三键固定最右可见 group（不随 activeGroup 跳动），映射三态
  assert.match(shell, /const LAYOUT_MODE_ORDER = Object\.freeze\(\['agent', 'split', 'content'\]\)/)
  assert.match(shell, /const modeControlGroupId = computed\(\(\) => \{/)
  assert.match(shell, /if \(!twoGroups\.value \|\| presentationMode\.value === LAYOUT_MODES\.AGENT\) return PRIMARY_GROUP_ID/)
  assert.match(shell, /:layout-mode="modeControlFor\(PRIMARY_GROUP_ID\)"/)
  assert.match(shell, /:layout-mode="modeControlFor\(SECONDARY_GROUP_ID\)"/)
  assert.match(shell, /@select-layout-mode="onSelectLayoutMode"/)
  assert.match(shell, /setLayoutModeCommand\(\{\s*store,\s*layout: snapshot\.value\.layout,\s*mode,\s*narrowParked: narrowParked\.value,\s*\}\)/)
  // 用户叫法 i18n：zh/en 三键文案 + 禁用原因；废弃 splitMode 旧 key 清理
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"layoutModeAgent": "左侧全屏"/)
  assert.match(zh, /"layoutModeSplit": "分栏"/)
  assert.match(zh, /"layoutModeContent": "右侧全屏"/)
  assert.match(zh, /"layoutModeOpensDocsHome"/)
  assert.match(zh, /"layoutModeTooNarrow"/)
  assert.doesNotMatch(zh, /"layoutModeNeedsContent"/)
  assert.match(en, /"layoutModeAgent": "Left fullscreen"/)
  assert.match(en, /"layoutModeSplit": "Split"/)
  assert.match(en, /"layoutModeContent": "Right fullscreen"/)
  assert.doesNotMatch(zh, /"splitModeFocus"|"splitModeStandard"|"splitModeSingle"|"splitModeSwitch"/)
  assert.doesNotMatch(en, /"splitModeFocus"|"splitModeStandard"|"splitModeSingle"|"splitModeSwitch"/)
})

test('browser/chat module in-page toggle buttons map to split ↔ content (验收 Q1)', () => {
  // 浏览器模块内页工具栏全屏/分页按钮（验收 Q1，镜像 DocumentHome 内页按钮）：
  // 内容模块恒在 secondary，layoutMode=content → 'right'（分页，回分栏），
  // 否则 'left'（全屏模式，进右侧全屏）；点击走 splitItemCommand 三态切换。
  const chrome = fs.readFileSync(path.join(root, 'src', 'workbench', 'preview', 'BrowserPreviewChrome.vue'), 'utf8')
  assert.match(chrome, /import \{[^}]*shallowRef[^}]*\} from 'vue'/)
  assert.match(chrome, /import \{[^}]*splitItemCommand[^}]*\} from '@\/workbench\/workbenchShellModel\.mjs'/)
  assert.match(chrome, /import \{ LAYOUT_MODES, SECONDARY_GROUP_ID \} from '@\/workbench\/layoutModel\.mjs'/)
  assert.match(chrome, /const \{ registry, store \} = getWorkbench\(\)/)
  assert.match(chrome, /class="bp-btn bp-toggle"/)
  assert.match(chrome, /v-if="splitTarget"/)
  assert.match(chrome, /\$t\(splitTarget === 'left' \? 'preview\.toggleFull' : 'preview\.togglePaged'\)/)
  assert.match(chrome, /splitItemCommand\(\{ itemId: WEB_PREVIEW_ITEM_ID, store, layout: store\.getSnapshot\(\)\.layout \}\)/)
  assert.match(chrome, /store\.subscribe\(next => \{ storeSnapshot\.value = next \}\)/)
  assert.match(chrome, /if \(!group \|\| group\.id !== SECONDARY_GROUP_ID\) return ''/)
  assert.match(chrome, /return layout\.ui\?\.layoutMode === LAYOUT_MODES\.CONTENT \? 'right' : 'left'/)
  assert.doesNotMatch(chrome, /maximizedGroupId/)

  // 对话模块内页按钮同样统一映射三态
  const chat = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'ChatSurface.vue'), 'utf8')
  assert.match(chat, /import \{ LAYOUT_MODES, SECONDARY_GROUP_ID \} from '@\/workbench\/layoutModel\.mjs'/)
  assert.match(chat, /return layout\.ui\?\.layoutMode === LAYOUT_MODES\.CONTENT \? 'right' : 'left'/)
  assert.match(chat, /splitItemCommand\(\{ itemId: CHAT_ITEM_ID, store, layout: store\.getSnapshot\(\)\.layout \}\)/)

  // 侧栏“浏览器”入口（无 URL + beside）→ toggleItemPagedCommand 复用同一状态机；
  // 携带 URL 的打开（消息/终端链接）永不 toggle
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(adapter, /toggleItemPagedCommand\(\{ itemId: WEB_PREVIEW_ITEM_ID, store, layout: store\.getSnapshot\(\)\.layout \}\)/)
  assert.match(adapter, /!intent\.url && intent\.target === 'beside'/)
  assert.match(adapter, /toggled\.status === 'blocked'/)

  // i18n 双语 key（与 doc.togglePaged/toggleFull 同文案，preview 命名空间自持）
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"togglePaged": "分页",\s*"toggleFull": "全屏模式"/)
  assert.match(en, /"togglePaged": "Paged",\s*"toggleFull": "Fullscreen"/)
})

test('document toolbar path is compact and click reveals the containing folder (P4-10/边界14)', () => {
  // 边界14（真机反馈：全路径在窄分页下太占位置）：工具栏路径收敛为末两段
  // 紧凑显示（完整路径留 title），点击经 reveal-in-folder 上抛 → shell
  // showItemInFolder 选中文件本身；DocumentHome 不触达 IPC 的红线不变
  const home = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(home, /compactDocumentPath/)
  assert.match(home, /class="doc-path doc-path-button"/)
  assert.match(home, /@click="emit\('reveal-in-folder'\)"/)
  assert.match(home, /'reveal-in-folder',/)
  assert.match(home, /\.doc-path-button \{[^}]*-webkit-app-region: no-drag/s) // 工具栏是 drag 区域
  assert.doesNotMatch(home, /electronAPI/)
  const shell = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(shell, /@reveal-in-folder="revealCurrentTabInFolder"/)
  assert.match(shell, /showItemInFolder\?\.\(tab\.filePath\)/)
  // IPC 三层齐备：通道常量 → main handler（shell.showItemInFolder）→ preload
  const channels = fs.readFileSync(path.join(root, 'packages', 'agent', 'shared', 'ipcChannels.js'), 'utf8')
  assert.match(channels, /SHOW_ITEM_IN_FOLDER: 'show-item-in-folder'/)
  const ipcHandlers = fs.readFileSync(path.join(root, 'electron', 'mainModules', 'ipcHandlers.js'), 'utf8')
  assert.match(ipcHandlers, /ipcMain\.handle\(CORE_CHANNELS\.SHOW_ITEM_IN_FOLDER/)
  assert.match(ipcHandlers, /shell\.showItemInFolder\(filePath\)/)
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8')
  assert.match(preload, /showItemInFolder: \(filePath\) =>/)
  // i18n tooltip 提示双语齐备
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"revealInFolder"/)
  assert.match(en, /"revealInFolder"/)
})

test('Ctrl+Arrow cycles workbench items; Ctrl+Tab stays module-internal (P4-11/边界18)', () => {
  // 边界18（用户实机反馈后定稿）：回退边界16 的 Ctrl+Tab 到底跨界——模块内部 tab
  // 与模块切换分离；跨模块由壳层 Ctrl+←/→ 显式承担。
  // 模块侧不得残留跨界回调（onTabBoundary 彻底移除）
  const codeHub = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'codeHub', 'index.vue'), 'utf8')
  assert.doesNotMatch(codeHub, /onTabBoundary/)
  assert.match(codeHub, /\(idx \+ 1\) % unifiedTabs\.value\.length/)
  assert.doesNotMatch(codeHub, /src\/workbench/)
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.doesNotMatch(mdViewer, /onTabBoundary/)
  const agentSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'AgentSurface.vue'), 'utf8')
  assert.doesNotMatch(agentSurface, /on-tab-boundary|onTabBoundary/)
  const docSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.doesNotMatch(docSurface, /on-tab-boundary|onTabBoundary/)
  // 壳层：Ctrl+←/→ 循环模块（命令仍是边界16 的 cycleWorkbenchItemCommand，复用不回退）；
  // 可编辑元素让路（输入框/xterm 的按词跳光标不得抢）；不得再抢 Ctrl+Tab
  const shellModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(shellModel, /export function cycleWorkbenchItemCommand/)
  const shellVue = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchShell.vue'), 'utf8')
  // 边界18b：div 级 handler 收不到 body 焦点的键盘事件——必须是 document 捕获阶段监听。
  // 边界18c（用户定稿）：切模块优先于文本编辑——不得再有可编辑守卫（项目页点击聚焦
  // 必落消息输入框，守卫=切换永久失效）；壳隐藏不响应；Ctrl+Shift+←/→ 留给按词选择
  assert.match(shellVue, /document\.addEventListener\('keydown', onShellGlobalKeydown, true\)/)
  assert.match(shellVue, /document\.removeEventListener\('keydown', onShellGlobalKeydown, true\)/)
  assert.match(shellVue, /if \(!props\.visible\) return/)
  assert.match(shellVue, /event\.key !== 'ArrowLeft' && event\.key !== 'ArrowRight'/)
  assert.match(shellVue, /event\.stopPropagation\(\)/)
  assert.match(shellVue, /cycleWorkbenchItemCommand\(\{/)
  assert.doesNotMatch(shellVue, /isContentEditable|xterm-helper-textarea/)
  assert.doesNotMatch(shellVue, /event\.key === 'Tab'/)
  // DocumentHome 的裸方向键 tab 导航加修饰键守卫：Ctrl+← 不得双触发
  const docHome = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(docHome, /function onTabKeydown\(e, idx\) \{\s*if \(e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey\) return/)
})
test('workbench shell chrome must not leak doc-domain theme variables (P4-12/边界17)', () => {
  // 边界17：strip/shell/group 是壳层 chrome，不在 docTheme.css 级联作用域
  // （.doc-viewer/.wb-document-surface/.wb-document-home）内——引用 --doc-* 永远吃
  // 硬编码亮色回落，深色主题下 active tab 糓成白块。壳层组件一律禁用
  // --doc-bg/--doc-accent/--doc-line/--doc-muted/--doc-text；active 高亮用 --cc-info
  // （保住用户定稿的 active 蓝族系，与 pending 琥珀/done 绿区分）
  for (const name of ['WorkbenchTabs.vue', 'WorkbenchShell.vue', 'WorkbenchGroup.vue', 'WorkbenchItemPlaceholder.vue']) {
    const source = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', name), 'utf8')
    assert.doesNotMatch(source, /--doc-(bg|accent|line|muted|text)/, `${name} must not reference doc-domain variables`)
  }
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /\.wb-tab\.active \{[^}]*background: var\(--cc-bg, #ffffff\)/s)
  assert.match(tabs, /\.wb-tab\.active \{[^}]*border-bottom: 2px solid var\(--cc-primary, #2563eb\)/s)
})

test('agent adapter publishes background tab state changes; strip active uses theme primary (P4-13/边界19)', () => {
  // 边界19①：审批等待琥珀提示在 strip 失效——根因是 CodeHub 只在 adapter.activate()
  // 内 publish，unifiedTabs/activeTabId 的后台变化从不发布。必须有专门 watcher：
  const codeHub = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'codeHub', 'index.vue'), 'utf8')
  assert.match(codeHub, /watch\(\s*\[\(\) => unifiedTabs\.value, activeTabId\],/)
  assert.match(codeHub, /\(\) => workbenchAdapter\?\.publish\(\)/)
  // adapter 快照映射保留（pending/notification 来自 hasPendingTool/hasDoneNotification）
  const adapter = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'workbench', 'agentAdapter.mjs'), 'utf8')
  assert.match(adapter, /pending: Boolean\(tab\.hasPendingTool\)/)
  assert.match(adapter, /notification: Boolean\(tab\.hasDoneNotification\)/)
  // 边界19②：strip 与文档模块内部 tab 的选中特效统一主题主色（用户定稿
  // “文档里这种下划线也够了”）——壳层不得再用 --cc-info 做高亮
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.doesNotMatch(tabs, /--cc-info/)
  assert.match(tabs, /\.wb-tab\.active \{[^}]*color: var\(--cc-primary, #2563eb\)/s)
  const docHome = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(docHome, /\.doc-tab\.active \{[^}]*border-bottom: 2px solid var\(--doc-accent\)/s)
})

test('T4: input dock Teleport wiring + control-plane-only lock + panel anchor/v-show', () => {
  // ① AgentSurface：dock chrome 经 defer Teleport 落入 provider 输入区 anchor
  // （anchorId === DOM id 契约，host 零共享 import 直接 '#'+id 选 target）；
  // chrome 随 activeAnchorId 切换移动不重建（PTY 不中断）。
  const agentSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'AgentSurface.vue'), 'utf8')
  assert.match(agentSurface, /<Teleport v-if="dockAnchorTarget && boundAdapter" defer :to="dockAnchorTarget">/)
  assert.match(agentSurface, /<TerminalDockChrome :adapter="boundAdapter" :surface-state="codeHubSurfaceState" \/>/)
  assert.match(agentSurface, /adapterSnapshot\.value\?\.inputDock\?\.activeAnchorId/)
  assert.match(agentSurface, /adapter\.subscribe\?\.\(snapshot => \{\s*adapterSnapshot\.value = snapshot\s*\}\)/)
  // ② 控制器/Chrome 只走控制面 API（红线：主渲染进程无数据面——无 write/data/attach）。
  const controller = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'useTerminalDockController.js'), 'utf8')
  for (const method of ['terminalEnsureView', 'terminalSetVisibility', 'terminalSetBounds', 'terminalNew', 'terminalSelect', 'terminalKillActive', 'terminalFocusView', 'terminalActivateWorkspace', 'terminalReapWorkspace', 'onTerminalViewState', 'onTerminalViewError']) {
    assert.ok(controller.includes(`api.${method}`) || controller.includes(`api?.${method}`), `controller must use control-plane ${method}`)
  }
  assert.doesNotMatch(controller, /terminalWrite|terminalData|terminalAttach|terminalBridge/)
  const chrome = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'TerminalDockChrome.vue'), 'utf8')
  assert.doesNotMatch(chrome, /terminalWrite|terminalData|terminalAttach|terminalBridge/)
  // ③ 数据面 channel 字符串在整个 src/ 渲染域绝迹（view 与 main 之间的字节
  // 通道只存在于 electron/ 与终端 view 沙箱内）
  const srcFiles = []
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(vue|js|mjs|cjs)$/.test(entry.name)) srcFiles.push(full)
    }
  }
  walk(path.join(root, 'src'))
  for (const file of srcFiles) {
    const source = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(source, /'terminal-(write|data|attach)'/, `${path.relative(root, file)} must not touch data-plane channels`)
  }
  // ④ CodeHub 拥有 dock shell 并 provide 给 panel；adapter 携带 dock 投影端口
  const codeHub = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'codeHub', 'index.vue'), 'utf8')
  assert.match(codeHub, /provide\('codehubInputDock', \{/)
  assert.match(codeHub, /createInputDockShell|createInputDockShell\(\)/)
  assert.match(codeHub, /getInputDock: \(\) => \(\{/)
  assert.match(codeHub, /setInputDockMode: mode => inputDock\.setMode\(mode\)/)
  assert.match(codeHub, /getPickerOpen: \(\) => showAgentPicker\.value/)
  // ⑤ 两个 provider panel：anchor 注册/注销 + 对话输入区 v-show 互斥（草稿不丢）
  const shellPanel = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
  for (const [file, agentKey] of [['claudeCode', 'claudeCode'], ['codeX', 'codex']]) {
    const indexSource = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', file, 'index.vue'), 'utf8')
    const isShellWrapper = /<CliAgentPanelShell\b/.test(indexSource)
    if (isShellWrapper) {
      assert.match(indexSource, /<CliAgentPanelShell\b/, `${file} wrapper must render the shared shell`)
    }
    const panel = isShellWrapper ? shellPanel : indexSource
    assert.match(panel, new RegExp(`inject\\('codehubInputDock', null\\)`), `${file} must inject the dock`)
    // 壳内 anchor id 由 profile.agentKey 派生（各 provider profile.agentKey 即对应 agentKey）；未切壳的 panel 直接写死自身 key
    assert.match(panel, isShellWrapper
      ? /inputDockAnchorId\(profile\.agentKey\)/
      : new RegExp(`inputDockAnchorId\\('${agentKey}'\\)`), `${file} must register its anchor`)
    assert.match(panel, isShellWrapper
      ? /registerAnchor\?\.\(dockAnchorId, profile\.agentKey\)/
      : /registerAnchor\?\.\(dockAnchorId/, `${file} must register on mount`)
    assert.match(panel, /unregisterAnchor\?\.\(dockAnchorId\)/, `${file} must unregister on unmount`)
    assert.match(panel, /<div class="cc-dock-anchor" :id="dockAnchorId"><\/div>/, `${file} must render the anchor div`)
    assert.match(panel, /v-show="dockMode !== 'terminal'"/, `${file} composer must v-show (not v-if) against terminal mode`)
  }
})

test('T5: shortcuts via store + 4-theme xterm map + drag-resize persistence + theme control plane', () => {
  // ① 快捷键接入全局 shortcut store（设计 7.1：不各自监听键盘）；toggle/new
  // 带 event.repeat 守卫 + enabled 门控（surface 隐藏不截获）；store 把原始
  // event 传给 handler（repeat 守卫的数据来源）
  const shortcuts = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'settings', 'defaultShortcuts.js'), 'utf8')
  assert.match(shortcuts, /'terminal\.toggle': \{[^}]*keys: 'Ctrl\+`'/s)
  assert.match(shortcuts, /'terminal\.new': \{[^}]*keys: 'Ctrl\+Shift\+`'/s)
  assert.match(shortcuts, /terminal: '终端'/)
  const controller = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'useTerminalDockController.js'), 'utf8')
  assert.match(controller, /shortcutStore\.register\?\.\('terminal\.toggle', event => \{\s*if \(event\?\.repeat\) return/)
  assert.match(controller, /shortcutStore\.register\?\.\('terminal\.new', event => \{\s*if \(event\?\.repeat\) return/)
  assert.match(controller, /shortcutEnabled/)
  assert.match(controller, /unregisterToggle\?\.\(\)/)
  assert.match(controller, /unregisterNew\?\.\(\)/)
  const shortcutStore = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'stores', 'useShortcutStore.js'), 'utf8')
  assert.match(shortcutStore, /bestEntry\.handler\(event\)/)
  // ② 主题是控制面：controller 用 terminalSetTheme，仍无数据面；
  // 渲染器四主题键 ⊆ main sanitize allowlist（否则键被静默丢弃）
  assert.ok(controller.includes('api.terminalSetTheme') || controller.includes('api?.terminalSetTheme'))
  assert.doesNotMatch(controller, /terminalWrite|terminalData|terminalAttach|terminalBridge/)
  assert.match(controller, /xtermThemeFor\(claudeTheme\.theme\)/)
  const themeSrc = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalTheme.js'), 'utf8')
  const allowed = new Set([...themeSrc.matchAll(/'(\w+)'/g)].map(m => m[1]))
  const dockModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'terminalDockModel.mjs'), 'utf8')
  const themeKeys = new Set([...dockModel.matchAll(/\b(\w+): '#[0-9a-fA-F]/g)].map(m => m[1]))
  for (const key of themeKeys) {
    assert.ok(allowed.has(key), `xterm theme key "${key}" must be inside terminalTheme ALLOWED_KEYS`)
  }
  // ③ expandedSizePx 持久化链路（设计 8.1）：op + OPS 注册 + store typed
  // 公共入口 + controller 调用；拖拽手柄存在且 pointerup 持久化
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /export function setInputDockExpandedSize/)
  const store = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchStore.mjs'), 'utf8')
  assert.match(store, /setInputDockExpandedSize: \(layout, \[px\]\)/)
  assert.match(store, /setInputDockExpandedSize\(px\) \{ return dispatch\('setInputDockExpandedSize', \[px\]\) \}/)
  assert.match(controller, /store\?\.setInputDockExpandedSize\?\.\(clamped\)/)
  const chrome = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'TerminalDockChrome.vue'), 'utf8')
  assert.match(chrome, /class="terminal-dock-resize"/)
  assert.match(chrome, /@pointerdown="onResizeStart"/)
  assert.match(chrome, /applyExpandedHeight\(startHeight \+ \(startY - e\.clientY\), \{ persist: true \}\)/)
  // ④ main 侧：viewManager per-window 缓存 + ready 重放；preload/view 接线
  const viewManager = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalViewManager.js'), 'utf8')
  assert.match(viewManager, /function setTheme\(\{ windowId, theme \}\)/)
  assert.match(viewManager, /themes\.get\(record\.windowId\)/)
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8')
  assert.match(preload, /terminalSetTheme: \(payload\) => ipcRenderer\.invoke\(CORE_CHANNELS\.TERMINAL_SET_THEME, payload\)/)
  const viewRenderer = fs.readFileSync(path.join(root, 'electron', 'terminal-renderer', 'terminal.js'), 'utf8')
  assert.match(viewRenderer, /bridge\.onTheme\(payload => applyTheme\(payload && payload\.theme\)\)/)
  // ⑤ 多 tab 语义落点（设计 7.2）：broker 标题编号去重 + 上限截断；Chrome
  // tab strip 渲染 terminalTabs 投影（机制在 T4 已接线，T5 锁定存在性）
  const broker = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalBroker.js'), 'utf8')
  assert.match(broker, /function titleWithNumbering\(descriptor, shellLabel\)/)
  assert.match(broker, /`\$\{base\} \(\$\{n\}\)`/)
  assert.match(chrome, /v-for="tab in dock\.terminalTabs\.value"/)
})

test('T5b: 验收反馈修复——tab 无 cwd 前缀 + 容器化 dock + 主题同步底色 + env 放宽', () => {
  // ① tab 名固定 shell 名+编号：broker 标题不再拼 workspace label
  // （cwd 恒为项目文件夹，路径重复且会被 profile OSC 动态标题污染）
  const broker = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalBroker.js'), 'utf8')
  assert.doesNotMatch(broker, /`\$\{descriptor\.label\}: \$\{shellLabel\}`/)
  // ② dock 对齐原型：终端模式单容器（描边+圆角+overflow hidden），
  // viewport 不再有独立 margin/radius/黑底（--cc-terminal-bg 绝迹）
  const chrome = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'TerminalDockChrome.vue'), 'utf8')
  assert.match(chrome, /\.terminal-dock\.is-terminal \{[^}]*border-radius: 10px[^}]*overflow: hidden/s)
  assert.match(chrome, /\.is-terminal \.terminal-dock-bar \{[^}]*border-bottom/s)
  assert.match(chrome, /\.terminal-dock-mode\.active \{[^}]*box-shadow: inset 0 -2px var\(--cc-primary/s)
  assert.doesNotMatch(chrome, /--cc-terminal-bg/)
  // ③ 沙箱 view 的 body 背景跟随主题（xterm 填不满的缝隙不露黑框）
  const viewRenderer = fs.readFileSync(path.join(root, 'electron', 'terminal-renderer', 'terminal.js'), 'utf8')
  assert.match(viewRenderer, /document\.body\.style\.background = theme\.background/)
  // ④ env allowlist 放宽含 profile 依赖的标准变量，密钥仍不进
  const resolver = fs.readFileSync(path.join(root, 'electron', 'terminal', 'shellResolver.js'), 'utf8')
  for (const key of ['USERPROFILE', 'HOMEDRIVE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'PSModulePath']) {
    assert.ok(resolver.includes(`'${key}'`), `WIN_ENV_ALLOWLIST must include ${key}`)
  }
})

test('T5c: 模式按钮去项目名 + 进入即聚焦（pendingFocus 一次性兑现）', () => {
  // ① 终端模式按钮不拼项目名（已在项目 tab 上下文内，重复信息）
  const chrome = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'TerminalDockChrome.vue'), 'utf8')
  assert.doesNotMatch(chrome, /activeProjectTitle/)
  const controller = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'useTerminalDockController.js'), 'utf8')
  assert.doesNotMatch(controller, /activeProjectTitle/)
  // ② focus/visibility 竞态：focusView 对 not-visible 排队 one-shot
  // pendingFocus，可见性/边界提交使 view 转可见时兑现（进入即输入，
  // 不需要手点终端）；coordinator 的可见前拒 focus 语义不变
  const viewManager = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalViewManager.js'), 'utf8')
  assert.match(viewManager, /record\.pendingFocus = true/)
  assert.match(viewManager, /function flushPendingFocus\(record, result\)/)
  assert.match(viewManager, /if \(!record\.pendingFocus \|\| !result\.applied \|\| !result\.visible\) return/)
})

test('T5d: tab 视觉分层（药丸+分隔线）+ 按钮加大 + URL Ctrl/Cmd+点击打开外链', () => {
  // ① 两层导航分层：mode 保留下划线，终端实例 tab 改底色药丸（去双下划线），
  // 中间细分隔线；动作按钮命中区加大
  const chrome = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'TerminalDockChrome.vue'), 'utf8')
  assert.match(chrome, /class="terminal-dock-divider"/)
  assert.match(chrome, /\.terminal-dock-tab\.active \{[^}]*background: var\(--cc-bg-active/s)
  assert.doesNotMatch(chrome, /\.terminal-dock-tab\.active \{[^}]*box-shadow/s)
  assert.match(chrome, /\.terminal-dock-action \{[^}]*width: 2[6-9]px/s)
  // ② web-links：addon 脚本进 CSP 白名单（script-src 'self' 相对路径），
  // createInstance 加载且点击经 bridge.openInApp 上报（#6：终端 web-link →
  // app 内浏览器预览模块，不再走系统外链；D1：普通单击即打开——不再要求
  // Ctrl/Cmd 修饰键，正在选中文本时经 term.hasSelection() 守卫防误开）
  const indexHtml = fs.readFileSync(path.join(root, 'electron', 'terminal-renderer', 'index.html'), 'utf8')
  assert.match(indexHtml, /@xterm\/addon-web-links\/lib\/addon-web-links\.js/)
  const viewRenderer = fs.readFileSync(path.join(root, 'electron', 'terminal-renderer', 'terminal.js'), 'utf8')
  assert.match(viewRenderer, /new WebLinksAddon\.WebLinksAddon/)
  // D1：Ctrl/Cmd 门控必须已移除（普通单击即打开）；选中守卫在场
  assert.doesNotMatch(viewRenderer, /event\.ctrlKey \|\| event\.metaKey/)
  assert.match(viewRenderer, /term\.hasSelection\(\)/)
  assert.match(viewRenderer, /bridge\.openInApp\(\{ url: uri \}\)/)
  assert.match(viewRenderer, /typeof bridge\.openInApp === 'function'/)
  // ③ 通道 lockstep 三镜像 + preload 桥方法（外链面 T5d 保留，内链面 #6 新增）
  const ipcChannels = fs.readFileSync(path.join(root, 'packages', 'agent', 'shared', 'ipcChannels.js'), 'utf8')
  assert.match(ipcChannels, /TERMINAL_OPEN_EXTERNAL: 'terminal-open-external'/)
  assert.match(ipcChannels, /TERMINAL_OPEN_IN_APP: 'terminal-open-in-app'/)
  const terminalChannels = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalChannels.js'), 'utf8')
  assert.match(terminalChannels, /TERMINAL_OPEN_IN_APP: 'terminal-open-in-app'/)
  const preload = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalPreload.js'), 'utf8')
  assert.match(preload, /openExternal: payload => ipcRenderer\.send\(CORE_CHANNELS\.TERMINAL_OPEN_EXTERNAL, payload\)/)
  assert.match(preload, /openInApp: payload => ipcRenderer\.send\(CORE_CHANNELS\.TERMINAL_OPEN_IN_APP, payload\)/)
  // ④ main 侧校验 + 注入端口（terminalIpc 保持纯逻辑不 require electron）
  const validation = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalValidation.js'), 'utf8')
  assert.match(validation, /function sanitizeExternalUrl\(input\)/)
  const terminalIpc = fs.readFileSync(path.join(root, 'electron', 'terminal', 'terminalIpc.js'), 'utf8')
  assert.match(terminalIpc, /sanitizeExternalUrl\(payload && payload\.url\)/)
  // #6：内链面按 webContents sender 反查宿主窗口 windowId，再交给 openInApp 端口
  assert.match(terminalIpc, /windowIdForSender\(event\.sender\.id\)/)
  assert.match(terminalIpc, /openInApp\(url\.url, windowId\)/)
  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8')
  assert.match(main, /openExternal: url => shell\.openExternal\(url\)/)
  // #6：openInApp 注入端口——按 windowId 找宿主窗口，发 OPEN_PREVIEW（url+requestId）
  assert.match(main, /openInApp: \(url, windowId\) => \{/)
  assert.match(main, /CORE_CHANNELS\.OPEN_PREVIEW, \{/)
  assert.match(main, /requestId: `terminal-open-preview-/)
  const mainPreload = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8')
  assert.match(mainPreload, /onOpenPreview: \(callback\) => \{/)
})

test('E 线：每项目独立终端——dock 按 workspaceKey 过滤 + 切换激活/关闭回收控制面 + adapter 投影', () => {
  // ① 控制器：tab 投影按当前 workspaceKey 过滤（切项目即换一组终端）
  const controller = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'useTerminalDockController.js'), 'utf8')
  assert.match(controller, /projectTerminalTabs\(viewState\.value, workspaceKey\.value\)/)
  // ② 切换项目 → terminalActivateWorkspace(autoCreate: 仅终端模式下 true)：
  //    恢复记忆槽/自动建首个；chat 模式切项目不后台 spawn shell
  assert.match(controller, /watch\(workspaceKey, async ws => \{/)
  assert.match(controller, /terminalActivateWorkspace\(\{/)
  assert.match(controller, /autoCreate: terminalMode\.value/)
  // ③ 项目关闭 → 从 adapter 全量 workspaceKeys 集合 diff 消失项 →
  //    terminalReapWorkspace 回收（连续缺席≥2 快照防瞬时空投影误杀）
  assert.match(controller, /reapClosedWorkspaces\(snapshot\)/)
  assert.match(controller, /terminalReapWorkspace\(\{ workspaceKey: ws \}\)/)
  // ④ dock model：projectTerminalTabs 接受 workspaceKey 参数并做 scope 过滤
  const dockModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'terminal', 'terminalDockModel.mjs'), 'utf8')
  assert.match(dockModel, /export function projectTerminalTabs\(viewState, workspaceKey\)/)
  assert.match(dockModel, /entry\?\.workspaceKey/)
  // ⑤ adapter：每 tab 投影 workspaceKey（归一化 cwd，完整路径无截断）+ 全量
  //    workspaceKeys 集合（不截断）供关闭 diff
  const adapter = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'workbench', 'agentAdapter.mjs'), 'utf8')
  assert.match(adapter, /workspaceKey: workspaceKeyFromCwd\(tab\?\.cwd\)/)
  assert.match(adapter, /workspaceKeys: \[\.\.\.new Set/)
  // ⑥ 控制面仍无数据面（红线不变）
  assert.doesNotMatch(controller, /terminalWrite|terminalData|terminalAttach|terminalBridge/)
})
