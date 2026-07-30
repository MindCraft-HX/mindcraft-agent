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
  // 模板：flag 关闭时整块不渲染；路由不在三元组时仍回落 router-view
  assert.match(main, /<WorkbenchShell v-if="workbenchUiEnabled" :visible="onWorkbenchRoute" \/>/)
  assert.match(main, /const workbenchUiEnabled = isWorkbenchUiEnabled\(\)/)
  assert.match(main, /const onWorkbenchRoute = computed\(\(\) => isWorkbenchRoutePath\(route\.path\)\)/)
})

test('the workbench UI flag defaults to off and is build-time only', () => {
  assert.match(flag, /defaultValue:\s*false/)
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

test('document domain is hosted by real surfaces with a typed adapter (P3-5d)', () => {
  const itemHost = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchItemHost.vue'), 'utf8')
  // document-home / document 均为真实宿主，占位映射清零
  assert.match(itemHost, /'document-home': DocumentHomeSurface/)
  assert.match(itemHost, /document: DocumentItemSurface/)

  // document:home：DocumentHome 以 external 呈现（隐藏内部 tab 条，单层 tab 红线）
  const homeSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.match(homeSurface, /import DocumentHome from '@\/documents\/DocumentHome\.vue'/)
  assert.match(homeSurface, /tab-presentation="external"/)
  const documentHome = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(documentHome, /tabPresentation !== 'external' && tabs\.length/)

  // document:*：DocumentItemView 纯视图复用，状态全部经运行时投影
  const itemSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentItemSurface.vue'), 'utf8')
  assert.match(itemSurface, /import DocumentItemView from '@\/documents\/DocumentItemView\.vue'/)
  assert.match(itemSurface, /getDocumentWorkbenchRuntime/)

  // 运行时：controller 唯一事实源 + typed adapter 绑定（按类型 'document'）
  const runtime = fs.readFileSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs'), 'utf8')
  assert.match(runtime, /createDocumentController/)
  assert.match(runtime, /createDocumentWorkbenchAdapter/)
  assert.match(runtime, /bindAdapter\(ITEM_TYPE\.DOCUMENT/)
  // shell 装配 typed adapter 订阅（document 域快照进组合 strip 投影）
  assert.match(shell, /resolveTypedAdapter\(ITEM_TYPE\.DOCUMENT\)/)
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

test('openDocTabs one-shot migration is wired into the document runtime (P3-6b)', () => {
  const runtime = fs.readFileSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs'), 'utf8')
  assert.match(runtime, /selectOpenDocTabsForMigration/)
  assert.match(runtime, /migrationMarkerPayload/)
  const migration = fs.readFileSync(path.join(root, 'src', 'documents', 'documentTabsMigration.mjs'), 'utf8')
  assert.match(migration, /migratedTo:\s*WORKBENCH_MIGRATION_MARKER/)
  // 旧写路径保留至 flag 移除边界：mdViewer 的 openDocTabs 读写不被动
  const mdViewer = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(mdViewer, /DOC_TABS_STORE_KEY = 'openDocTabs'/)
})

test('shortcut/focus governance keeps hidden surfaces passive (P3-6c)', () => {
  // 程序化输入聚焦必须经 isPanelActive 闸门（设计 3.3：非 active surface
  // 不抢焦点）；helper 定义外不得残留直接 inputEl focus 调用
  for (const rel of [
    ['packages', 'agent', 'src', 'components', 'claudeCode', 'index.vue'],
    ['packages', 'agent', 'src', 'components', 'codeX', 'index.vue'],
  ]) {
    const source = fs.readFileSync(path.join(root, ...rel), 'utf8')
    assert.match(source, /function focusChatInput\(\) \{\s*if \(!isPanelActive\.value\) return/)
    const directCalls = source.match(/inputEl\.value\??\.focus\(\)/g) || []
    assert.equal(directCalls.length, 1, `${rel.join('/')}: 直接 inputEl focus 只能存在于 focusChatInput helper 内`)
  }
  // group 内容区 pointerdown → 显式激活 group（点击即焦点归属）
  assert.match(shell, /activateGroupCommand/)
  assert.match(shell, /@pointerdown\.capture="onGroupPointerDown\(PRIMARY_GROUP_ID\)"/)
  assert.match(shell, /@pointerdown\.capture="onGroupPointerDown\(SECONDARY_GROUP_ID\)"/)
  // 文档 surface 的 Ctrl+S 仅 active 生效
  const itemSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentItemSurface.vue'), 'utf8')
  assert.match(itemSurface, /if \(!props\.surfaceState\.active\) return/)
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

test('cross-group tab move is the explicit split/merge entry (P3-7a)', () => {
  // item tab 也可拖（跨栏移动），strip 成为移动 drop target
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
  // 单 group 拖 tab 时亮出空 secondary 作分屏 drop target（完整 v-show 表达式含 7b parked 项，由 7b 锁定）
  assert.match(shell, /showSecondaryDropTarget/)
  // 纯命令：agent 项目 tab 映射整个 slot；primary 不搬空
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /tab\.kind === 'agent-project'\) itemId = AGENT_ITEM_ID/)
  assert.match(model, /reason: 'primary-not-empty'/)
})

test('narrow-shell parking folds secondary without rewriting ownership (P3-7b)', () => {
  // shell：ResizeObserver 判定 + parked 时 secondary/splitter 隐藏、primary 占满
  // （边界2 起模板收敛到 computed：表达式主体仍在 secondaryVisible/splitterVisible 内）
  assert.match(shell, /new ResizeObserver\(\(\) => updateNarrowParked\(\)\)/)
  assert.match(shell, /const secondaryVisible = computed\(\(\) =>\s*\(\(twoGroups\.value && !narrowParked\.value\) \|\| showSecondaryDropTarget\.value\)/)
  assert.match(shell, /const splitterVisible = computed\(\(\) =>\s*twoGroups\.value && !narrowParked\.value/)
  assert.match(shell, /v-if="splitterVisible"/)
  assert.match(shell, /v-show="secondaryVisible"/)
  assert.match(shell, /parkedGroupId: narrowParked\.value \? SECONDARY_GROUP_ID : null/)
  // parked 提升：导航命中 parked item 经 queueMicrotask 移入 primary（不重入 dispatch）
  assert.match(shell, /resolveParkedPromotion\(next\.layout\)/)
  assert.match(shell, /queueMicrotask/)
  // 纯函数：2×320 阈值 + 仅 secondary 被激活才提升
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /MIN_GROUP_WIDTH_PX = 320/)
  assert.match(model, /containerWidthPx < minGroupPx \* 2/)
  assert.match(model, /layout\.activeGroupId !== SECONDARY_GROUP_ID\) return null/)
  // host 计划：parked group 的 surface visible/active=false，anchor 不改写
  const hostModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchItemHostModel.mjs'), 'utf8')
  assert.match(hostModel, /groupId !== parkedGroupId/)
})

test('item caps are enforced with an explicit user notice (P3-7c)', () => {
  // 预检与 openItem 同口径（单一口径源，上限不产生静默拒绝）
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /export function openItemBlockReason\(/)
  assert.match(layoutModel, /if \(openItemBlockReason\(layout, itemId, item\)\) return normalizeLayout\(layout\)/)
  // 两条打开路径都先预检再写 store；超限经 notifier 明确提示
  const navAdapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(navAdapter, /openItemBlockReason\(store\.getSnapshot\(\)\.layout/)
  assert.match(navAdapter, /notifyWorkbenchLimit\(blockReason\)/)
  const docRuntime = fs.readFileSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs'), 'utf8')
  assert.match(docRuntime, /openItemBlockReason\(\s*store\.getSnapshot\(\)\.layout/)
  assert.match(docRuntime, /notifyWorkbenchLimit\(blockReason\)/)
  // notifier 由 shell 注册 ElMessage 实现（i18n 文案），卸载时清理；未注册降级 warn 不静默
  assert.match(shell, /setWorkbenchNotifier\(reason =>/)
  assert.match(shell, /reason === 'documents-limit' \? 'workbench\.documentsLimit' : 'workbench\.itemsLimit'/)
  const notices = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNotices.mjs'), 'utf8')
  assert.match(notices, /console\.warn/)
  // i18n 文案双语就位
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"itemsLimit"/)
  assert.match(zh, /"documentsLimit"/)
  assert.match(en, /"itemsLimit"/)
  assert.match(en, /"documentsLimit"/)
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

test('document open/migration paths cannot silently lose intents (R3)', () => {
  const docRuntime = fs.readFileSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs'), 'utf8')
  // booting 期间 dispatch 静默丢弃：openFilePayload 与 migrateOpenDocTabs 都先等 boot
  const bootWaits = docRuntime.match(/if \(typeof store\.boot === 'function'\) await store\.boot\(\)/g) || []
  assert.equal(bootWaits.length, 2, 'openFilePayload 与 migrateOpenDocTabs 都必须先 await store.boot()')
  // openFilePayload：store.open 后落位校验；未落位回收孤儿文档 + 明确提示（TOCTOU）
  assert.match(docRuntime, /store\.open\(itemId, descriptor, \{ target \}\)/)
  assert.match(docRuntime, /if \(!store\.getSnapshot\(\)\.layout\.items\[itemId\]\)/)
  assert.match(docRuntime, /await controller\.requestClose\(resourceId, \{ decideDirty: \(\) => 'discard' \}\)/)
  // migrateOpenDocTabs：逐 tab 上限预检 + 超限明确提示（legacy 50 tab > 16/20 上限）
  const migration = docRuntime.slice(docRuntime.indexOf('async function migrateOpenDocTabs'))
  assert.match(migration, /openItemBlockReason\(/)
  assert.match(migration, /notifyWorkbenchLimit\(blockReason\)/)
  assert.match(migration, /break/)
  // store：并发 boot 共享同一次 load
  const store = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchStore.mjs'), 'utf8')
  assert.match(store, /bootPromise/)
  assert.match(store, /if \(!bootPromise\)/)
})

test('openDocTabs migration barrier lives in a dedicated setting (R4)', () => {
  // 屏障在独立 setting（workbenchMigrations）：legacy persistDocTabs 覆写
  // openDocTabs（serializeDocTabs 丢弃未知字段）也摧毁不了它，不会复活迁移
  const migration = fs.readFileSync(path.join(root, 'src', 'documents', 'documentTabsMigration.mjs'), 'utf8')
  assert.match(migration, /MIGRATION_STATE_SETTING_KEY = 'workbenchMigrations'/)
  assert.match(migration, /export function isOpenDocTabsMigrationDone\(/)
  assert.match(migration, /export function needsMigrationBarrierBackfill\(/)
  const docRuntime = fs.readFileSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs'), 'utf8')
  // 运行时读写独立屏障 + 旧方案标记回填 + 选择函数带屏障入参
  const reads = docRuntime.match(/getSetting\?\.\(MIGRATION_STATE_SETTING_KEY\)/g) || []
  assert.ok(reads.length >= 1)
  const writes = docRuntime.match(/setSetting\?\.\(MIGRATION_STATE_SETTING_KEY, migrationStatePayload\(migrationState\)\)/g) || []
  assert.equal(writes.length, 2, '回填与迁移完成两处都必须写独立屏障')
  assert.match(docRuntime, /needsMigrationBarrierBackfill\(raw, migrationState\)/)
  assert.match(docRuntime, /selectOpenDocTabsForMigration\(raw, migrationState\)/)
})

test('item host Teleport defers target resolution past initial mount', () => {
  // anchor 由 WorkbenchGroup 渲染在同一子树内：初次挂载时 wb-shell 根元素
  // 尚未插入 document，同步 querySelector 必失败（Teleport target null →
  // component update 崩溃）。Vue 3.5+ deferred teleport 在子树挂载完成后解析。
  const host = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchItemHost.vue'), 'utf8')
  assert.match(host, /<Teleport defer :to="`#\$\{state\.anchorId\}`">/)
})

test('move-tab rejection is surfaced and the unfulfillable drop target is hidden (R8)', () => {
  // 拖源是 primary 唯一 item 时搬空必被拒（primary-not-empty 不变式）：
  // 不亮出注定无法落子的 secondary drop target
  assert.match(shell, /primary\.itemIds\.length === 1 && primary\.itemIds\[0\] === itemId/)
  // 拒绝不静默：onMoveTab 消费 moveTabCommand 的 status 并明确提示
  assert.match(shell, /result\?\.status === 'rejected' && result\.reason === 'primary-not-empty'/)
  assert.match(shell, /ElMessage\.warning\(i18n\.global\.t\('workbench\.primaryNotEmpty'\)\)/)
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"primaryNotEmpty"/)
  assert.match(en, /"primaryNotEmpty"/)
})

test('Ctrl+W ignores key auto-repeat (R7)', () => {
  // 长按 Ctrl+W 的自动重复不得连关 tab：每次击键只关一个
  assert.match(shell, /if \(event\.repeat\) return/)
  assert.match(shell, /closeActiveTabCommand\(\{/)
})

test('in-flight splitter drag is cancelled when the splitter unmounts (R6)', () => {
  // narrowParked 翻转销毁 splitter（v-if），在途拖拽不取消则 dragState 残留、
  // 布局冻结在 dragSize（pointermove/up 随元素销毁丢失）
  assert.match(shell, /watch\(narrowParked, parked => \{\s*if \(parked\) cancelSplitterDrag\(\)/)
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

test('restored/migrated documents describe by real filePath and failures surface (F1)', () => {
  const docRuntime = fs.readFileSync(path.join(root, 'src', 'documents', 'documentWorkbenchRuntime.mjs'), 'utf8')
  // canonical key 带 file: 前缀且 case-fold——不能当路径 describe。
  // 打开/迁移/恢复三条路径的 descriptor 都必须带真实 filePath。
  assert.match(docRuntime, /const descriptor = \{ type: ITEM_TYPE\.DOCUMENT, resourceId, filePath: identity\.filePath \}/)
  assert.match(docRuntime, /filePath: identity\.filePath,\s*\n\s*\}/)
  // ensureItemOpen：用布局里的真实路径 describe（旧布局剥 scheme 回落）
  assert.match(docRuntime, /store\.getSnapshot\(\)\.layout\.items\[itemId\]\?\.filePath/)
  assert.match(docRuntime, /replace\(\/\^file:\/, ''\)/)
  // error 状态允许重试（不早退）
  assert.match(docRuntime, /existing && existing\.status !== 'error'/)
  // 失败不再被 upsert 条目吞掉：opened.ok 为准
  assert.match(docRuntime, /if \(!opened\?\.ok && !document\?\.baseText\) throw/)
  // 布局 schema 白名单 filePath
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /if \(typeof raw\.filePath === 'string' && raw\.filePath\.length <= 1024\) item\.filePath = raw\.filePath/)
  // 加载失败不再渲染成空 "0 lines 0 B"：错误卡 + 重试入口
  const itemView = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentItemView.vue'), 'utf8')
  assert.match(itemView, /v-else-if="tab\.isLoadError"/)
  assert.match(itemView, /@click="emit\('retry'\)"/)
  const itemSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentItemSurface.vue'), 'utf8')
  assert.match(itemSurface, /@retry="void runtime\.ensureItemOpen\(itemId\)"/)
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
})

test('item tabs carry type icons and the agent iconfont is sized by font (F3)', () => {
  // model 投影 icon 字段：document 按 viewer 类型分，chat/docs 固定语义
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export function iconForItem\(itemId\)/)
  assert.match(model, /resolveDocumentViewerType\(\{ filePath: documentTitleFromItemId\(itemId\) \}\)/)
  assert.match(model, /icon: iconForItem\(itemId\),/)
  // strip 渲染类型图标；agent iconfont 按字号渲染（不是 background-image）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /class="wb-tab-file-icon"/)
  assert.match(tabs, /\.wb-tab-agent-icon \{\s*font-size: 14px/)
  assert.doesNotMatch(tabs, /\.wb-tab-agent-icon \{[^}]*background-size/s)
})

test('agent slot is pinned first in its group and the strip shows a zone separator (P4-1)', () => {
  // 主辅分区：agent 恒为所在 group 首个 item（move/backfill/merge 三路落位
  // + normalize 防御归位），辅助分页永远排在其后
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.match(layoutModel, /function enforceAgentFirst\(group\)/)
  assert.match(layoutModel, /if \(itemId === 'agent:codehub'\) target\.itemIds\.unshift\(itemId\)/)
  assert.match(layoutModel, /group\.itemIds\.unshift\('agent:codehub'\)/)
  assert.match(layoutModel, /for \(const group of groups\) enforceAgentFirst\(group\)/)
  // strip 在 agent 区与辅助分页区之间渲染分区界标
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /class="wb-zone-separator"/)
  assert.match(tabs, /agentZoneCount = computed\(\(\) => props\.tabs\.filter\(tab => tab\.type === 'agent'\)\.length\)/)
  assert.match(tabs, /\.wb-zone-separator \{/)
})

test('view mode is a route-derived projection over one batch of tabs (P4-2)', () => {
  // 双视图红线：分页只有一批，docs/project 是同一布局的两种投影——
  // 不存在第二套 tab 系统；viewMode 由路由派生，不落布局持久化
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export const VIEW_MODE = Object\.freeze\(\{ PROJECT: 'project', DOCS: 'docs' \}\)/)
  assert.match(model, /return path === '\/main\/mdViewer' \? VIEW_MODE\.DOCS : VIEW_MODE\.PROJECT/)
  assert.match(model, /export function filterTabsForView\(tabs, viewMode\)/)
  assert.match(model, /export function groupHasViewItems\(group, viewMode\)/)
  assert.match(model, /export function effectiveActiveItemId\(group, viewMode\)/)
  // 命令按视图内有效 active 路由（不激活/关闭看不见的 tab）
  assert.match(model, /export function activateGroupCommand\(\{ store, layout, groupId, viewMode = VIEW_MODE\.PROJECT \}/)
  assert.match(model, /export async function closeActiveTabCommand\(\{ layout, registry, store, adapter, parkedGroupId = null, viewMode = VIEW_MODE\.PROJECT/)

  // host 计划：viewFilter 门控 visible——被过滤 item 保持挂载（会话保活）
  const hostModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchItemHostModel.mjs'), 'utf8')
  assert.match(hostModel, /viewFilter = null/)
  assert.match(hostModel, /const inView = typeof viewFilter === 'function' \? viewFilter : \(\) => true/)
  assert.match(hostModel, /groupId !== parkedGroupId && inView\(itemId\)\)/)

  // shell：路由派生 viewMode + strip 过滤 + 无视图内分页的 group 整组隐藏 +
  // docs 视图保底开文档主页；命令调用点透传 viewMode
  assert.match(shell, /const viewMode = computed\(\(\) => viewModeForRoutePath\(route\.path\)\)/)
  assert.match(shell, /filterTabsForView\(tabs, viewMode\.value\)/)
  assert.match(shell, /groupHasViewItems\(group, viewMode\.value\)/)
  assert.match(shell, /store\.open\(DOCUMENT_HOME_ITEM_ID, \{ type: ITEM_TYPE\.DOCUMENT_HOME, singleton: true \}\)/)
  assert.match(shell, /activateGroupCommand\(\{ store, layout: snapshot\.value\.layout, groupId, viewMode: viewMode\.value \}\)/)
  assert.match(shell, /viewMode: viewMode\.value,/)
  // 视图状态不得写进布局 schema（UI 会话态，不持久化）
  const layoutModel = fs.readFileSync(path.join(root, 'src', 'workbench', 'layoutModel.mjs'), 'utf8')
  assert.doesNotMatch(layoutModel, /viewMode/)
})

test('document open stays in the current view and the sidebar shows a pending badge (P4-3)', () => {
  // 双视图语义（边界3）：真实文档打开原地留在当前视图（project=分页嵌入 /
  // docs=全屏文档），仅"文档"导航入口进入全屏 docs 视图；路由词汇唯一事实源
  // 在 navigationIntent
  const intent = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationIntent.mjs'), 'utf8')
  assert.match(intent, /export const WORKBENCH_ROUTE_PATHS = Object\.freeze\(\['\/main\/codeHub', '\/main\/mdViewer', '\/main\/chat'\]\)/)
  assert.match(intent, /export const LEGACY_DOCUMENT_HOME_RESOURCE_ID = 'legacy:\/\/document-viewer'/)
  assert.match(intent, /export function resolveIntentRoute\(intent, \{ currentPath \} = \{\}\)/)
  assert.match(intent, /isWorkbenchRoutePath\(currentPath\) \? currentPath : '\/main\/codeHub'/)
  // legacy adapter（flag 关）不传 currentPath——历史映射 /main/mdViewer 不变
  assert.match(intent, /const route = resolveIntentRoute\(intent\)/)

  // workbench adapter 与 coordinator 同口径消费 currentPath；原地打开跳过冗余导航
  const adapter = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchNavigationAdapter.mjs'), 'utf8')
  assert.match(adapter, /const currentPath = router\.currentRoute\?\.value\?\.path/)
  assert.match(adapter, /resolveIntentRoute\(intent, \{ currentPath \}\)/)
  const coordinator = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationCoordinator.mjs'), 'utf8')
  assert.match(coordinator, /keepDocumentInCurrentView = false/)
  assert.match(coordinator, /const willNavigate = router\.currentRoute\?\.value\?\.fullPath !== fullPath/)
  const instance = fs.readFileSync(path.join(root, 'src', 'workbench', 'navigationCoordinatorInstance.mjs'), 'utf8')
  assert.match(instance, /keepDocumentInCurrentView: isWorkbenchUiEnabled\(\)/)

  // 文档主页固定 docs 视图首页（投影层排序，不改布局）
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export \{ WORKBENCH_ROUTE_PATHS, isWorkbenchRoutePath \} from '\.\/navigationIntent\.mjs'/)
  assert.match(model, /tab\.type === 'document-home' \? 0 : 1/)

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
test('split-right button moves the context document between groups (P4-4)', () => {
  // 向右拆分（边界4，设计 126）：文档工具栏按钮作用于"当前上下文文档"
  // （最近 active 的 document:* item），primary→secondary 为拆分、
  // secondary→primary 为移回；moveItem 复用，不变式由纯命令前置校验兜底
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /export function splitItemCommand\(\{ itemId, store, layout \} = \{\}\)/)
  assert.match(model, /const targetGroupId = source\.id === PRIMARY_GROUP_ID \? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID/)
  assert.match(model, /return moveTabCommand\(\{ tab: \{ kind: 'item', itemId \}, targetGroupId, store, layout \}\)/)

  // 工具栏按钮只在 external 呈现（Workbench 宿主）且有上下文文档时出现；
  // legacy mdViewer（internal 呈现）不受影响——splitTarget 默认 '' 门控
  const home = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(home, /splitTarget: \{ type: String, default: '' \}/)
  assert.match(home, /'split-right',/)
  assert.match(home, /v-if="tabPresentation === 'external' && splitTarget"/)
  assert.match(home, /@click="emit\('split-right'\)"/)
  assert.match(home, /\$t\(splitTarget === 'left' \? 'doc\.mergeLeft' : 'doc\.splitRight'\)/)

  // 宿主接线：方向跟随上下文文档所在 group，点击走纯命令（store 不持文档态）
  const surface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.match(surface, /import \{ splitItemCommand \} from '@\/workbench\/workbenchShellModel\.mjs'/)
  assert.match(surface, /const splitTarget = computed\(\(\) => \{/)
  assert.match(surface, /return group\.id === PRIMARY_GROUP_ID \? 'right' : 'left'/)
  assert.match(surface, /splitItemCommand\(\{ itemId, store, layout: store\.getSnapshot\(\)\.layout \}\)/)
  assert.match(surface, /:split-target="splitTarget"/)
  assert.match(surface, /@split-right="onSplitRight"/)

  // i18n 双语 key
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"splitRight": "向右拆分"/)
  assert.match(zh, /"mergeLeft": "移回左侧"/)
  assert.match(en, /"splitRight": "Split Right"/)
  assert.match(en, /"mergeLeft": "Move to Left"/)
})
test('document chrome follows each document; doc home is docs-view landing only (P4-5)', () => {
  // 边界5（真机验收反馈）：①文档工具栏跟随每个文档 surface（看文档时
  // 保存/拆分/全屏按钮可见）②--doc-* 主题级联在 workbench 宿主层补齐
  // ③strip 横向滚动 ④文档主页只是 docs 落地页（project 视图不投影）
  const model = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchShellModel.mjs'), 'utf8')
  assert.match(model, /return type !== 'document-home'/)
  assert.match(model, /if \(viewMode !== VIEW_MODE\.DOCS\) return tabs\.filter\(tab => tab\.type !== 'document-home'\)/)

  // strip：竖向滚轮映射横向滚动（同 legacy onTabsWheel 口径）
  const tabs = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchTabs.vue'), 'utf8')
  assert.match(tabs, /ref="tabsScrollRef" class="wb-tabs-scroll" @wheel="onTabsWheel"/)
  assert.match(tabs, /el\.scrollLeft \+= event\.deltaY/)

  // 主题级联：唯一事实源 docTheme.css，legacy scoped 导入 + workbench 脚本侧导入
  const theme = fs.readFileSync(path.join(root, 'src', 'documents', 'docTheme.css'), 'utf8')
  assert.match(theme, /\.doc-viewer,\n\.wb-document-surface,\n\.wb-document-home \{/)
  assert.match(theme, /--doc-code-surface-bg: var\(--cc-bg-code-deep, #111827\)/)
  const legacy = fs.readFileSync(path.join(root, 'src', 'components', 'mdViewer', 'index.vue'), 'utf8')
  assert.match(legacy, /@import '@\/documents\/docTheme\.css';/)
  assert.doesNotMatch(legacy, /--doc-code-surface-bg: var\(--cc-bg-code-deep.*\n\s+--doc-code-surface-text/) // 变量块已抽走
  assert.match(shell, /import '@\/documents\/docTheme\.css'/)

  // DocumentHome：全屏按钮（external 门控 + 方向感知文案 + emit）
  const home = fs.readFileSync(path.join(root, 'src', 'documents', 'DocumentHome.vue'), 'utf8')
  assert.match(home, /fullscreenTarget: \{ type: String, default: '' \}/)
  assert.match(home, /'fullscreen',/)
  assert.match(home, /v-if="tabPresentation === 'external' && fullscreenTarget"/)
  assert.match(home, /\$t\(fullscreenTarget === 'project' \? 'doc\.backToProject' : 'doc\.fullscreen'\)/)

  // 文档工具栏跟随文档：DocumentItemSurface 挂 external 工具栏，拆分/保存/
  // 模式作用于自身 itemId；全屏=双视图路由切换（与侧栏导航同级直推）
  const surface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentItemSurface.vue'), 'utf8')
  assert.match(surface, /import DocumentHome from '@\/documents\/DocumentHome\.vue'/)
  assert.match(surface, /tab-presentation="external"/)
  assert.match(surface, /:fullscreen-target="fullscreenTarget"/)
  assert.match(surface, /splitItemCommand\(\{ itemId: props\.itemId, store, layout: store\.getSnapshot\(\)\.layout \}\)/)
  assert.match(surface, /router\.push\(inDocsView\.value \? '\/main\/codeHub' : '\/main\/mdViewer'\)/)

  // 文档主页：空态给出打开入口 + 全屏按钮接线（主页仅 docs 视图可见）
  const homeSurface = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'DocumentHomeSurface.vue'), 'utf8')
  assert.match(homeSurface, /@click="runtime\.openFilesViaPicker"/)
  assert.match(homeSurface, /:fullscreen-target="fullscreenTarget"/)

  // i18n 双语 key
  const zh = fs.readFileSync(path.join(root, 'src', 'locales', 'zh-CN.json'), 'utf8')
  const en = fs.readFileSync(path.join(root, 'src', 'locales', 'en.json'), 'utf8')
  assert.match(zh, /"fullscreen": "全屏"/)
  assert.match(zh, /"backToProject": "返回分页"/)
  assert.match(en, /"fullscreen": "Fullscreen"/)
  assert.match(en, /"backToProject": "Back to Tabs"/)
})
