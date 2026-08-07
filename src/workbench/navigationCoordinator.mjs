import { normalizeWorkbenchIntent, resolveIntentRoute } from './navigationIntent.mjs'

/**
 * 导航协调器（设计 docs/workbench-split-and-terminal.md 4.4）。
 *
 * 唯一导航事务入口：
 * - 每次事务分配单调 navigationEpoch，origin 三选一：
 *   external-route（深链接/第二实例/main push/未登记的直接路由）
 *   sidebar（侧栏与首页等宿主 UI 入口）
 *   workbench-projection（Workbench 内容激活 → 公开 path 的 router.replace 投影）
 * - requestId 幂等：TTL 窗口内同一 requestId 只受理一次（与 main
 *   mdRouting PAYLOAD_TTL_MS 60s 对齐），seen 记录带上限防无界增长。
 * - 回声归类：coordinator 自注册 router.afterEach，自己发起的事务按
 *   登记的 origin/epoch 归类；未登记的 route 变化一律 external-route。
 *   projection 回声因此只更新侧栏高亮，不会再次触发 open/focus。
 * - 迟到 epoch 不覆盖新激活项：dispatch/project 可携带 expectedEpoch
 *   令牌，与当前 epoch 不符即拒绝（stale-epoch）。
 * - 重复导航短路：目标 fullPath 与当前确认路由一致时不发 push/replace，
 *   避免 redundant navigation 噪音与 pending 泄漏。
 *
 * 本模块保持纯净（router/adapter/now 全部注入，node 可直接测）；
 * 生产单例见 navigationCoordinatorInstance.mjs。
 */

export const NAVIGATION_ORIGIN = Object.freeze({
  EXTERNAL_ROUTE: 'external-route',
  SIDEBAR: 'sidebar',
  WORKBENCH_PROJECTION: 'workbench-projection',
})
const VALID_ORIGINS = new Set(Object.values(NAVIGATION_ORIGIN))

export function createNavigationCoordinator({
  router,
  adapter,
  now = () => Date.now(),
  dedupTtlMs = 60_000,
  dedupLimit = 100,
  pendingLimit = 50,
  // 单一工作区（边界6b）：Workbench 正式 UI 下所有 intent 恒映射
  // /main/codeHub（文档/对话是工作区内模块 tab）；legacy（flag 关）
  // 保持 false，open-document/focus-chat 历史整页映射不变
  workspaceRouting = false,
} = {}) {
  if (!router || typeof router.afterEach !== 'function') throw new Error('router.afterEach is required')
  if (typeof router.resolve !== 'function') throw new Error('router.resolve is required')
  if (typeof router.replace !== 'function') throw new Error('router.replace is required')
  if (!adapter || typeof adapter.dispatch !== 'function') throw new Error('adapter.dispatch is required')

  const ttl = Math.max(1, Number(dedupTtlMs) || 60_000)
  const maxSeen = Math.max(1, Math.min(1000, Number(dedupLimit) || 100))
  const maxPending = Math.max(1, Math.min(500, Number(pendingLimit) || 50))

  let epoch = 0
  let routeRevision = 0
  const seen = new Map() // requestId -> firstSeenAt
  const pending = [] // coordinator 发起、等待 afterEach 确认的事务
  let lastNavigation = null // { epoch, origin, path, fullPath, revision }
  const listeners = new Set()

  function evictExpiredSeen() {
    const cutoff = now() - ttl
    for (const [requestId, firstSeenAt] of seen) {
      if (firstSeenAt < cutoff) seen.delete(requestId)
    }
  }

  function rememberRequest(requestId) {
    evictExpiredSeen()
    seen.set(requestId, now())
    if (seen.size > maxSeen) {
      const oldest = [...seen.entries()]
        .sort((a, b) => a[1] - b[1])
        .slice(0, seen.size - maxSeen)
      for (const [oldId] of oldest) seen.delete(oldId)
    }
  }

  function registerPending(tx) {
    pending.push(tx)
    if (pending.length > maxPending) pending.shift()
  }

  function removePending(txEpoch) {
    const idx = pending.findIndex(tx => tx.txEpoch === txEpoch)
    if (idx >= 0) pending.splice(idx, 1)
  }

  function notify(record) {
    for (const listener of [...listeners]) {
      try { listener(record) } catch (_) { /* 监听器异常不阻断导航 */ }
    }
  }

  function confirmNavigation({ txEpoch, origin, path, fullPath }) {
    routeRevision += 1
    lastNavigation = { epoch: txEpoch, origin, path, fullPath, revision: routeRevision }
    notify(lastNavigation)
    return lastNavigation
  }

  // router.afterEach 确认（coordinator 构造时自注册）：
  // 先按 fullPath 精确匹配 pending，退化为 path 匹配（guard redirect 会改
  // query）；都不命中则是未登记的外部路由变化。
  function handleRouteConfirmed(to) {
    const path = typeof to?.path === 'string' ? to.path : ''
    const fullPath = typeof to?.fullPath === 'string' ? to.fullPath : path
    let idx = pending.findIndex(tx => tx.fullPath === fullPath)
    if (idx < 0) idx = pending.findIndex(tx => tx.path === path)
    if (idx >= 0) {
      const [tx] = pending.splice(idx, 1)
      return confirmNavigation({ txEpoch: tx.txEpoch, origin: tx.origin, path, fullPath })
    }
    return confirmNavigation({ txEpoch: epoch, origin: NAVIGATION_ORIGIN.EXTERNAL_ROUTE, path, fullPath })
  }

  const disposeAfterEach = router.afterEach((to) => { handleRouteConfirmed(to) })

  function isAlreadyActive(fullPath) {
    return Boolean(lastNavigation) && lastNavigation.fullPath === fullPath
  }

  async function dispatch(raw, { origin, expectedEpoch } = {}) {
    if (!VALID_ORIGINS.has(origin)) return { accepted: false, reason: 'invalid-origin' }
    if (expectedEpoch !== undefined && expectedEpoch !== epoch) {
      return { accepted: false, reason: 'stale-epoch', epoch }
    }
    const intent = normalizeWorkbenchIntent(raw)
    if (!intent) return { accepted: false, reason: 'invalid-intent' }
    const route = resolveIntentRoute(intent, { workspace: workspaceRouting })
    if (!route) return { accepted: false, reason: 'unsupported-intent' }
    evictExpiredSeen()
    if (seen.has(intent.requestId)) {
      return { accepted: false, reason: 'duplicate-request', requestId: intent.requestId }
    }
    rememberRequest(intent.requestId)
    const fullPath = router.resolve(route).fullPath
    // open-preview 恒携带需经 adapter 交付的 URL（B4/P8：消息链接"在浏览器中
    // 打开"）；open-preview 路由恒为工作区（URL 在 intent 里不在路由里），
    // 工作区已是当前路由时若走 already-active 短路，第二次及以后的链接 URL
    // 会被静默吞掉。故 open-preview 豁免短路，确保 URL 确定性送达浏览器模块。
    // 其余 intent 的 already-active 短路保留（open-document 内容走 main 的
    // md-content 通道，不依赖 adapter 再交付）。
    const needsAdapterPayloadDelivery = intent.type === 'open-preview'
    if (!needsAdapterPayloadDelivery && isAlreadyActive(fullPath)) {
      // workspace 模式（Workbench 正式 UI）：路由不编码目标模块（全部 intent
      // 恒映射 /main/codeHub），模块聚焦经 adapter → store.open 完成——短路
      // 只能省冗余 router 导航，intent 仍须交付 adapter；否则"回过首页/插件
      // 页再点项目"后 lastNavigation 停在裸工作区路由，整侧栏激活被吞（图标
      // 点击假死、重启才恢复）。legacy 模式路由即内容，维持原短路语义不变。
      if (!workspaceRouting) {
        return { accepted: true, reason: 'already-active', requestId: intent.requestId, epoch }
      }
      const result = await adapter.dispatch(intent)
      return { ...(result || {}), requestId: intent.requestId, epoch }
    }
    epoch += 1
    const txEpoch = epoch
    // 原地打开（目标即当前路由）不会产生 afterEach 回声：不登记 pending，
    // 避免等待永不到来的确认（泄漏的 pending 会误归类后续同名路由）
    const willNavigate = router.currentRoute?.value?.fullPath !== fullPath
    if (willNavigate) registerPending({ txEpoch, origin, path: route.path, fullPath })
    const result = await adapter.dispatch(intent)
    if (!result?.accepted) removePending(txEpoch)
    return { ...result, epoch: txEpoch }
  }

  // Workbench 内容激活 → 公开 path 投影（设计 4.4 第 516 行）。
  // router.replace 只更新内容类型与允许的 Agent query，不编码 group/item；
  // 回声经 pending 归类为 workbench-projection，消费者不得再次 open/focus。
  // Phase 3 Workbench store 是唯一生产消费者；2A 先落地契约。
  async function project(route, { expectedEpoch } = {}) {
    if (expectedEpoch !== undefined && expectedEpoch !== epoch) {
      return { accepted: false, reason: 'stale-epoch', epoch }
    }
    if (!route || typeof route.path !== 'string' || !route.path) {
      return { accepted: false, reason: 'invalid-route' }
    }
    const fullPath = router.resolve(route).fullPath
    if (isAlreadyActive(fullPath)) {
      return { accepted: true, reason: 'already-active', epoch }
    }
    epoch += 1
    const txEpoch = epoch
    registerPending({ txEpoch, origin: NAVIGATION_ORIGIN.WORKBENCH_PROJECTION, path: route.path, fullPath })
    try {
      await router.replace(route)
      return { accepted: true, epoch: txEpoch }
    } catch (error) {
      removePending(txEpoch)
      return { accepted: false, reason: error?.message || 'navigation-failed', epoch: txEpoch }
    }
  }

  return {
    dispatch,
    project,
    // 当前事务 epoch：Phase 3 消费方在激活时取令牌，投影时回传
    // expectedEpoch，迟到投影即被 stale-epoch 拒绝。
    getEpoch: () => epoch,
    // 最近一次确认导航（含 origin/epoch/revision）；无确认前为 null。
    getLastNavigation: () => (lastNavigation ? { ...lastNavigation } : null),
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      if (typeof disposeAfterEach === 'function') disposeAfterEach()
      listeners.clear()
      pending.length = 0
      seen.clear()
    },
  }
}
