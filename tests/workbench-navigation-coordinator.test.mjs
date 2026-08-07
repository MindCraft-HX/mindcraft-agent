// 导航协调器合约（设计 docs/workbench-split-and-terminal.md 4.4）：
// - 每次事务分配单调 navigationEpoch，origin 三选一（external-route /
//   sidebar / workbench-projection），未知 origin 直接拒绝；
// - requestId 幂等：TTL 窗口内重复 requestId 拒绝，过期后视为新请求；
// - 路由回声按 pending 事务登记归类 origin/epoch，未登记的变化一律
//   归类 external-route；
// - projection 走 router.replace 且归类 workbench-projection；
// - expectedEpoch 令牌过期即 stale-epoch 拒绝；
// - 目标 fullPath 与最近确认路由一致时 already-active 短路（不发导航、
//   不涨 epoch）。
// 只 import 纯工厂 navigationCoordinator.mjs — 生产单例文件依赖
// '@/router'（vite alias），node --test 不可解析。

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  createNavigationCoordinator,
  NAVIGATION_ORIGIN,
} from '../src/workbench/navigationCoordinator.mjs'
import { resolveIntentRoute } from '../src/workbench/navigationIntent.mjs'

function toFullPath(route) {
  const query = route.query && Object.keys(route.query).length
    ? '?' + Object.entries(route.query).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
    : ''
  return route.path + query
}

function createMockRouter() {
  const hooks = new Set()
  const replaced = []
  const pushed = []
  const confirm = (route) => {
    const fullPath = route.fullPath || toFullPath(route)
    for (const hook of [...hooks]) hook({ path: route.path, fullPath })
  }
  return {
    replaced,
    pushed,
    confirm,
    afterEach(hook) {
      hooks.add(hook)
      return () => hooks.delete(hook)
    },
    resolve(route) {
      return { path: route.path, fullPath: toFullPath(route) }
    },
    async replace(route) {
      replaced.push(route)
      confirm(route)
    },
    async push(route) {
      pushed.push(route)
      confirm(route)
    },
  }
}

function createHarness({ now, ...options } = {}) {
  const router = createMockRouter()
  const dispatched = []
  // 模拟 legacy adapter：按 intent 解析路由并 push（真实 router.push 会触发
  // afterEach 回声，与生产行为一致）
  const adapter = {
    dispatch: async (intent) => {
      dispatched.push(intent)
      await router.push(resolveIntentRoute(intent))
      return { accepted: true, requestId: intent.requestId }
    },
  }
  const coordinator = createNavigationCoordinator({ router, adapter, now, ...options })
  return { router, coordinator, dispatched }
}

test('origin is required and must be one of the three navigation origins', async () => {
  const { coordinator } = createHarness()
  for (const origin of [undefined, 'unknown-origin', 'router-push']) {
    const result = await coordinator.dispatch(
      { requestId: `r-${origin}`, type: 'focus-chat' },
      origin === undefined ? {} : { origin },
    )
    assert.equal(result.accepted, false)
    assert.equal(result.reason, 'invalid-origin')
  }
  assert.equal(coordinator.getEpoch(), 0, '被拒绝的事务不得消耗 epoch')
})

test('each accepted transaction gets a monotonically increasing epoch and origin is classified', async () => {
  const { coordinator, router } = createHarness()

  const first = await coordinator.dispatch(
    { requestId: 'n1', type: 'focus-chat' },
    { origin: NAVIGATION_ORIGIN.SIDEBAR },
  )
  assert.equal(first.accepted, true)
  assert.equal(first.epoch, 1)
  let last = coordinator.getLastNavigation()
  assert.equal(last.epoch, 1)
  assert.equal(last.origin, 'sidebar')
  assert.equal(last.path, '/main/chat')

  const second = await coordinator.dispatch(
    { requestId: 'n2', type: 'open-document', resourceId: 'D:/repo/a.md' },
    { origin: NAVIGATION_ORIGIN.EXTERNAL_ROUTE },
  )
  assert.equal(second.epoch, 2)
  last = coordinator.getLastNavigation()
  assert.equal(last.epoch, 2)
  assert.equal(last.origin, 'external-route')
  assert.equal(last.fullPath, '/main/mdViewer')

  // 未登记的路由变化（用户直接跳转等）归类 external-route，沿用当前 epoch
  router.confirm({ path: '/main/plugin/market', fullPath: '/main/plugin/market' })
  last = coordinator.getLastNavigation()
  assert.equal(last.origin, 'external-route')
  assert.equal(last.epoch, 2)
  assert.equal(coordinator.getEpoch(), 2, '外部路由回声不得消耗 epoch')
})

test('duplicate requestId inside the TTL window is rejected and expires after TTL', async () => {
  let clock = 1_000
  const { coordinator } = createHarness({ now: () => clock, dedupTtlMs: 60_000 })

  const first = await coordinator.dispatch(
    { requestId: 'dup-1', type: 'focus-chat' },
    { origin: 'sidebar' },
  )
  assert.equal(first.accepted, true)

  clock += 1_000
  const dup = await coordinator.dispatch(
    { requestId: 'dup-1', type: 'focus-chat' },
    { origin: 'sidebar' },
  )
  assert.deepEqual(dup, { accepted: false, reason: 'duplicate-request', requestId: 'dup-1' })

  clock += 61_000
  const afterTtl = await coordinator.dispatch(
    { requestId: 'dup-1', type: 'focus-chat' },
    { origin: 'sidebar' },
  )
  assert.equal(afterTtl.accepted, true, 'TTL 过期后同一 requestId 视为新请求')
})

test('already-active navigation short-circuits without bumping the epoch or re-navigating', async () => {
  const { coordinator, dispatched } = createHarness()

  const first = await coordinator.dispatch(
    { requestId: 'a1', type: 'open-document', resourceId: 'D:/repo/a.md' },
    { origin: 'sidebar' },
  )
  assert.equal(first.accepted, true)
  assert.equal(coordinator.getEpoch(), 1)
  assert.equal(dispatched.length, 1)

  const again = await coordinator.dispatch(
    { requestId: 'a2', type: 'open-document', resourceId: 'D:/repo/b.md' },
    { origin: 'sidebar' },
  )
  assert.equal(again.accepted, true)
  assert.equal(again.reason, 'already-active')
  assert.equal(coordinator.getEpoch(), 1, '重复导航不涨 epoch')
  assert.equal(dispatched.length, 1, 'legacy 模式重复导航不再下发 adapter')
})

test('workspace 模式：already-active 短路不吞 adapter 交付（侧栏假死回归）', async () => {
  // 复现现场（验收回归）：回过首页/插件页再点"项目"后，lastNavigation
  // 停在裸工作区路由 /main/codeHub；此后侧栏"对话/文档"的目标 fullPath
  // 与确认路由一致。workspace 模式下路由不编码目标模块，短路若吞掉
  // adapter 交付，store.open 永不执行——侧栏图标点击假死，重启才恢复。
  const router = createMockRouter()
  const dispatched = []
  // 模拟真实 workbench adapter：原地（目标即当前路由）不 push，只做内容激活
  const adapter = {
    dispatch: async (intent) => {
      dispatched.push(intent)
      return { accepted: true, requestId: intent.requestId }
    },
  }
  const coordinator = createNavigationCoordinator({ router, adapter, workspaceRouting: true })
  // 初始确认：裸工作区路由（等价于"首页 → 项目"后的状态）
  router.confirm({ path: '/main/codeHub' })

  const chat = await coordinator.dispatch(
    { requestId: 'w1', type: 'focus-chat' },
    { origin: 'sidebar' },
  )
  assert.equal(chat.accepted, true)
  assert.equal(dispatched.length, 1, 'workspace 模式 already-active 不得吞掉 adapter 交付')
  assert.equal(dispatched[0].type, 'focus-chat')
  assert.equal(router.pushed.length, 0, '原地导航不发 router.push')
  assert.equal(coordinator.getEpoch(), 0, '原地导航不涨 epoch')

  const docs = await coordinator.dispatch(
    { requestId: 'w2', type: 'open-document', resourceId: 'legacy://document-viewer' },
    { origin: 'sidebar' },
  )
  assert.equal(docs.accepted, true)
  assert.equal(dispatched.length, 2)
  assert.equal(dispatched[1].type, 'open-document')
})

test('open-preview 即使路由已 active 仍下发 adapter（B4：二次消息链接 URL 不被吞）', async () => {
  const { coordinator, dispatched } = createHarness()

  // 第一次：工作区路由尚未 active → 正常下发
  const first = await coordinator.dispatch(
    { requestId: 'pv-1', type: 'open-preview', url: 'http://a.test/' },
    { origin: 'sidebar' },
  )
  assert.equal(first.accepted, true)
  assert.equal(coordinator.getEpoch(), 1)
  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].url, 'http://a.test/')

  // 第二次：open-preview 路由恒为工作区（lastNavigation 已是工作区 fullPath），
  // 不得 already-active 短路——URL 必须送达 adapter（否则消息链接二次点击被吞）
  const second = await coordinator.dispatch(
    { requestId: 'pv-2', type: 'open-preview', url: 'http://b.test/' },
    { origin: 'sidebar' },
  )
  assert.equal(second.accepted, true)
  assert.equal(second.reason, undefined, 'open-preview 不得 already-active 短路')
  assert.equal(dispatched.length, 2, 'open-preview 仍须下发 adapter')
  assert.equal(dispatched[1].url, 'http://b.test/')
  assert.equal(coordinator.getEpoch(), 2, 'open-preview 下发改动 epoch（新事务）')
})

test('expectedEpoch token rejects late transactions with stale-epoch', async () => {
  const { coordinator } = createHarness()

  await coordinator.dispatch({ requestId: 'e1', type: 'focus-chat' }, { origin: 'sidebar' })
  assert.equal(coordinator.getEpoch(), 1)

  const stale = await coordinator.dispatch(
    { requestId: 'e2', type: 'focus-chat' },
    { origin: 'sidebar', expectedEpoch: 0 },
  )
  assert.deepEqual(stale, { accepted: false, reason: 'stale-epoch', epoch: 1 })

  const fresh = await coordinator.dispatch(
    { requestId: 'e3', type: 'focus-agent' },
    { origin: 'sidebar', expectedEpoch: 1 },
  )
  assert.equal(fresh.accepted, true)
  assert.equal(fresh.epoch, 2)
})

test('projection uses router.replace and classifies the echo as workbench-projection', async () => {
  const { coordinator, router } = createHarness()

  const result = await coordinator.project({ path: '/main/codeHub', query: { agent: 'claude' } })
  assert.equal(result.accepted, true)
  assert.equal(result.epoch, 1)
  assert.equal(router.replaced.length, 1, '投影必须走 router.replace')
  assert.equal(router.pushed.length, 0, '投影不得走 push')

  const last = coordinator.getLastNavigation()
  assert.equal(last.origin, 'workbench-projection')
  assert.equal(last.epoch, 1)
  assert.equal(last.fullPath, '/main/codeHub?agent=claude')

  // projection 同样支持 expectedEpoch 令牌与 already-active 短路
  const stale = await coordinator.project({ path: '/main/chat' }, { expectedEpoch: 0 })
  assert.deepEqual(stale, { accepted: false, reason: 'stale-epoch', epoch: 1 })
  const active = await coordinator.project({ path: '/main/codeHub', query: { agent: 'claude' } })
  assert.equal(active.reason, 'already-active')
  assert.equal(coordinator.getEpoch(), 1)
})

test('route echo falls back to path matching when a guard rewrites the query', async () => {
  const { coordinator, router } = createHarness()

  // 手工驱动 adapter：登记 pending 但不触发回声，再以不同 query 确认
  const silent = createNavigationCoordinator({
    router,
    adapter: { dispatch: async () => ({ accepted: true }) },
  })
  const dispatched = await silent.dispatch(
    { requestId: 'g1', type: 'focus-chat', chatTarget: { sessionId: 's1' } },
    { origin: 'sidebar' },
  )
  assert.equal(dispatched.accepted, true)

  // guard redirect 改写 query 后的回声仍能按 path 归类为 sidebar
  router.confirm({ path: '/main/chat', fullPath: '/main/chat?sessionId=rewritten' })
  const last = silent.getLastNavigation()
  assert.equal(last.origin, 'sidebar')
  assert.equal(last.epoch, 1)
  coordinator.dispose()
})

test('failed adapter dispatch removes the pending transaction so the echo stays external', async () => {
  const router = createMockRouter()
  const coordinator = createNavigationCoordinator({
    router,
    adapter: { dispatch: async () => ({ accepted: false, reason: 'navigation-failed' }) },
  })
  const result = await coordinator.dispatch(
    { requestId: 'f1', type: 'focus-chat' },
    { origin: 'sidebar' },
  )
  assert.equal(result.accepted, false)
  // pending 已移除：之后同 path 的回声按未登记归类 external-route
  router.confirm({ path: '/main/chat', fullPath: '/main/chat' })
  assert.equal(coordinator.getLastNavigation().origin, 'external-route')
})

test('subscribe notifies confirmations and listener errors do not break navigation', async () => {
  const { coordinator } = createHarness()
  const records = []
  coordinator.subscribe(() => { throw new Error('listener bug') })
  const unsubscribe = coordinator.subscribe((record) => records.push(record))

  await coordinator.dispatch({ requestId: 's1', type: 'focus-chat' }, { origin: 'sidebar' })
  assert.equal(records.length, 1)
  assert.equal(records[0].origin, 'sidebar')

  unsubscribe()
  await coordinator.dispatch({ requestId: 's2', type: 'focus-agent' }, { origin: 'sidebar' })
  assert.equal(records.length, 1, '退订后不再通知')

  coordinator.dispose()
})

test('production wiring: Main.vue / Home.vue 共享导航协调器并按入口标注 origin', () => {
  const main = readFileSync(resolve(process.cwd(), 'src/Main.vue'), 'utf8')
  assert.ok(main.includes("import { getNavigationCoordinator } from '@/workbench/navigationCoordinatorInstance.mjs'"),
    'Main.vue 必须使用共享导航协调器单例')
  assert.ok(main.includes('const navigationCoordinator = getNavigationCoordinator()'))
  assert.ok(main.includes("origin: 'sidebar'"), '侧栏入口 origin = sidebar')
  assert.ok(main.includes("origin: 'external-route'"), '主进程 push 入口 origin = external-route')
  assert.equal(main.includes('createLegacyNavigationAdapter'), false,
    'Main.vue 不得再自建 legacy adapter（由协调器单例持有）')
  assert.equal(main.includes('navigationAdapter'), false,
    'Main.vue 不得残留已删除的 navigationAdapter 引用')

  const home = readFileSync(resolve(process.cwd(), 'src/views/Home.vue'), 'utf8')
  assert.ok(home.includes("import { getNavigationCoordinator } from '@/workbench/navigationCoordinatorInstance.mjs'"),
    'Home.vue 必须使用共享导航协调器单例')
  assert.ok(home.includes("origin: 'sidebar'"), '首页入口 origin = sidebar')
  assert.equal(home.includes('createLegacyNavigationAdapter'), false,
    'Home.vue 不得再自建 legacy adapter')

  const instance = readFileSync(resolve(process.cwd(), 'src/workbench/navigationCoordinatorInstance.mjs'), 'utf8')
  assert.ok(instance.includes("import router from '@/router'"), '生产单例装配真实 router')
  assert.ok(instance.includes('createLegacyNavigationAdapter'), '生产单例装配 legacy adapter')

  // 纯工厂模块不得 import '@/router'（node 可测性边界）
  const factory = readFileSync(resolve(process.cwd(), 'src/workbench/navigationCoordinator.mjs'), 'utf8')
  assert.equal(factory.includes('@/router'), false, '纯工厂不得依赖 vite alias router')
})

test('单一工作区（边界6b）：workspaceRouting 下 intent 恒映射 /main/codeHub，原地激活不登记 pending', async () => {
  const router = createMockRouter()
  router.currentRoute = { value: { path: '/main/codeHub', fullPath: '/main/codeHub' } }
  const dispatched = []
  // 模拟 workbench adapter：与生产同口径 workspace 解析，原地激活跳过冗余 push
  const adapter = {
    dispatch: async (intent) => {
      dispatched.push(intent)
      const route = resolveIntentRoute(intent, { workspace: true })
      if (route.path !== router.currentRoute.value.path) await router.push(route)
      return { accepted: true, requestId: intent.requestId }
    },
  }
  const coordinator = createNavigationCoordinator({ router, adapter, workspaceRouting: true })

  // 工作区内打开真实文档：原地激活——adapter 收到 intent，但不发导航、
  // 不登记 pending（无 afterEach 回声），epoch 仍单调递增
  const inplace = await coordinator.dispatch(
    { requestId: 'dv-1', type: 'open-document', resourceId: 'D:/repo/a.md' },
    { origin: NAVIGATION_ORIGIN.EXTERNAL_ROUTE },
  )
  assert.equal(inplace.accepted, true)
  assert.equal(dispatched.length, 1)
  assert.equal(router.pushed.length, 0, '原地激活不得发 router.push')
  assert.equal(coordinator.getEpoch(), 1)
  assert.equal(coordinator.getLastNavigation(), null, '原地激活无导航回声')

  // 后续同名路由的外部变化必须归类 external-route（无残留 pending 误归类）
  router.confirm({ path: '/main/codeHub', fullPath: '/main/codeHub' })
  assert.equal(coordinator.getLastNavigation().origin, 'external-route')
  assert.equal(coordinator.getLastNavigation().epoch, 1)

  // 非工作区当前路由（Home）：跳回工作区并正常登记/确认
  // （先外部确认 Home，避免 lastNavigation 停留在 codeHub 触发 already-active 短路）
  router.confirm({ path: '/main/home', fullPath: '/main/home' })
  router.currentRoute = { value: { path: '/main/home', fullPath: '/main/home' } }
  const fromHome = await coordinator.dispatch(
    { requestId: 'dv-2', type: 'open-document', resourceId: 'D:/repo/b.md' },
    { origin: NAVIGATION_ORIGIN.SIDEBAR },
  )
  assert.equal(fromHome.accepted, true)
  assert.deepEqual(router.pushed, [{ path: '/main/codeHub' }])
  assert.equal(coordinator.getLastNavigation().origin, 'sidebar')
  assert.equal(coordinator.getLastNavigation().epoch, 2)

  // 侧栏"对话"入口同样收敛工作区（chat 模块 tab 聚焦由 adapter 完成）
  router.confirm({ path: '/main/home', fullPath: '/main/home' })
  router.currentRoute = { value: { path: '/main/home', fullPath: '/main/home' } }
  const chat = await coordinator.dispatch(
    { requestId: 'dv-3', type: 'focus-chat', chatTarget: { sessionId: 's-1' } },
    { origin: NAVIGATION_ORIGIN.SIDEBAR },
  )
  assert.equal(chat.accepted, true)
  assert.deepEqual(router.pushed[router.pushed.length - 1], { path: '/main/codeHub' })

  coordinator.dispose()
})

test('workspaceRouting 缺省（legacy）时 open-document 恒映射 /main/mdViewer', async () => {
  const { coordinator, router } = createHarness()
  // 即使当前已在工作区路由，未开启 workspaceRouting 的协调器也不读 currentRoute
  router.currentRoute = { value: { path: '/main/codeHub', fullPath: '/main/codeHub' } }
  const result = await coordinator.dispatch(
    { requestId: 'lg-1', type: 'open-document', resourceId: 'D:/repo/a.md' },
    { origin: NAVIGATION_ORIGIN.SIDEBAR },
  )
  assert.equal(result.accepted, true)
  assert.deepEqual(router.pushed, [{ path: '/main/mdViewer' }])
  assert.equal(coordinator.getLastNavigation().path, '/main/mdViewer')
  coordinator.dispose()
})
