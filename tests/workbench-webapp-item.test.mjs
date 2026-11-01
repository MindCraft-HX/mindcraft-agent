import test from 'node:test'
import assert from 'node:assert/strict'

import {
  closeItem,
  createDefaultLayout,
  normalizeLayout,
  openItem,
  openItemBlockReason,
} from '../src/workbench/layoutModel.mjs'
import {
  CLOSE_KIND,
  ITEM_TYPE,
  capabilitiesForItem,
  createWorkbenchRegistry,
  descriptorForItem,
  typeForItem,
} from '../src/workbench/workbenchRegistry.mjs'
import { iconForItem, requestItemClose } from '../src/workbench/workbenchShellModel.mjs'
import { validateWorkbenchLayout } from '../electron/workbench/layoutSchema.js'

const WEBAPP_ID = 'webapp:zhijiang-erp'
const WEBAPP_ID_2 = 'webapp:customer-ops'

function dummyAdapter() {
  return {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    activate: () => Promise.resolve({ accepted: true }),
    deactivate: () => ({ status: 'ok' }),
    requestClose: () => Promise.resolve({ status: 'ok' }),
  }
}

// ---------------------------------------------------------------------------
// layoutModel：webapp 多实例 item
// ---------------------------------------------------------------------------

test('layout：webapp item 打开/持久化/关闭（多实例，close 即真实移除）', () => {
  const base = createDefaultLayout()
  const opened = openItem(base, WEBAPP_ID, { type: 'webapp', workspaceKey: WEBAPP_ID }, { target: 'beside' })
  const second = openItem(opened, WEBAPP_ID_2, { type: 'webapp', workspaceKey: WEBAPP_ID_2 }, { target: 'beside' })
  assert.ok(second.items[WEBAPP_ID])
  assert.ok(second.items[WEBAPP_ID_2])
  assert.equal(second.items[WEBAPP_ID].type, 'webapp')
  assert.equal(second.items[WEBAPP_ID].singleton, undefined)

  // normalize 持久化往返保留 webapp item
  const roundTrip = normalizeLayout(JSON.parse(JSON.stringify(second)))
  assert.ok(roundTrip.items[WEBAPP_ID])
  assert.ok(roundTrip.items[WEBAPP_ID_2])

  // 两个实例同时存在（多实例），关闭其一不影响另一个
  const closed = closeItem(roundTrip, WEBAPP_ID)
  assert.equal(closed.items[WEBAPP_ID], undefined)
  assert.ok(closed.items[WEBAPP_ID_2])

  // 上限预检同口径
  assert.equal(openItemBlockReason(base, WEBAPP_ID, { type: 'webapp', workspaceKey: WEBAPP_ID }), null)
})

test('layout：webapp itemId 形态防线（前缀 + 小写 slug，非法丢弃）', () => {
  const layout = createDefaultLayout()
  assert.equal(openItemBlockReason(layout, 'webapp:Under_Score', { type: 'webapp' }), 'invalid-item')
  assert.equal(openItemBlockReason(layout, 'webapp:', { type: 'webapp' }), 'invalid-item')
  assert.equal(openItemBlockReason(layout, 'chat:webapp:x', { type: 'webapp' }), 'invalid-item')
  // 类型与 itemId 不一致：普通 itemId 挂 webapp 类型被拒
  assert.equal(openItemBlockReason(layout, 'some-app', { type: 'webapp' }), 'invalid-item')
  // 持久化防线：手工构造的坏载荷在 normalize 时丢弃
  const dirty = createDefaultLayout()
  dirty.items['webapp:BAD ID'] = { type: 'webapp' }
  const cleaned = normalizeLayout(dirty)
  assert.equal(cleaned.items['webapp:BAD ID'], undefined)
})

// ---------------------------------------------------------------------------
// registry：类型策略 + 多实例 adapter 绑定
// ---------------------------------------------------------------------------

test('registry：webapp 类型策略（type/capabilities/descriptor）', () => {
  assert.equal(typeForItem(WEBAPP_ID), ITEM_TYPE.WEBAPP)
  assert.equal(typeForItem('webapp:nope_id'), null)
  assert.equal(typeForItem('webapp:-bad'), null)
  // 大小写不敏感归一：Webapp:ERP → webapp:erp（合法）
  assert.equal(typeForItem('webapp:ERP'), ITEM_TYPE.WEBAPP)

  const caps = capabilitiesForItem(WEBAPP_ID)
  assert.deepEqual(caps, { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.REMOVE })

  assert.deepEqual(descriptorForItem(WEBAPP_ID), { type: 'webapp', workspaceKey: WEBAPP_ID })
  // singleton descriptor 不变
  assert.deepEqual(descriptorForItem('chat:simple'), { type: 'chat', singleton: true })
})

test('registry：webapp 多实例绑定与单例绑定并存', async () => {
  const registry = createWorkbenchRegistry()
  const adapterA = dummyAdapter()
  const adapterB = dummyAdapter()
  const unbindA = registry.bindAdapter(WEBAPP_ID, adapterA)
  const unbindB = registry.bindAdapter(WEBAPP_ID_2, adapterB)

  assert.equal(registry.resolveAdapter(WEBAPP_ID), adapterA)
  assert.equal(registry.resolveAdapter(WEBAPP_ID_2), adapterB)
  // 同一 workspaceId 重复绑定：后者生效
  const adapterA2 = dummyAdapter()
  const unbindA2 = registry.bindAdapter(WEBAPP_ID, adapterA2)
  assert.equal(registry.resolveAdapter(WEBAPP_ID), adapterA2)

  unbindA2()
  assert.equal(registry.resolveAdapter(WEBAPP_ID), null)
  // 旧 unbind 不误删新绑定（按 adapter 身份比对）
  unbindA()
  assert.equal(registry.resolveAdapter(WEBAPP_ID_2), adapterB)
  unbindB()
  assert.equal(registry.resolveAdapter(WEBAPP_ID_2), null)

  // 非法键仍拒绝（注意 workspaceId 大小写归一：'webapp:BAD' 会变成合法 'webapp:bad'）
  assert.throws(() => registry.bindAdapter('webapp:Bad Id', dummyAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter('chat:custom', dummyAdapter()), /unknown binding key/)
})

test('registry：activateWhenBound 对 webapp 实例同样排队/交付', async () => {
  const registry = createWorkbenchRegistry()
  const deferred = await registry.activateWhenBound(WEBAPP_ID, { mode: 'report' })
  assert.deepEqual(deferred, { accepted: true, deferred: true })

  let received = null
  const adapter = { ...dummyAdapter(), activate: context => { received = context; return Promise.resolve({ accepted: true }) } }
  registry.bindAdapter(WEBAPP_ID, adapter)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(received, { mode: 'report' })

  // 绑定后直接激活
  const direct = await registry.activateWhenBound(WEBAPP_ID, { mode: 'work' })
  assert.equal(direct.deferred, false)
  assert.equal(direct.accepted, true)
  // 非法 item 拒绝（'-bad' 不满足 slug 首字符约束）
  const rejected = await registry.activateWhenBound('webapp:-bad', {})
  assert.equal(rejected.accepted, false)
})

// ---------------------------------------------------------------------------
// shellModel：REMOVE 关闭分发与 tab 图标
// ---------------------------------------------------------------------------

test('shell：requestItemClose 按 REMOVE 分发 store.close（webapp 实例真实移除）', () => {
  const calls = []
  const store = {
    hide: itemId => calls.push(['hide', itemId]),
    close: itemId => calls.push(['close', itemId]),
  }
  const verdict = requestItemClose({ itemId: WEBAPP_ID, store })
  assert.deepEqual(verdict, { status: 'closed' })
  assert.deepEqual(calls, [['close', WEBAPP_ID]])

  // hide 语义不变：chat 关闭仍走 hide
  calls.length = 0
  requestItemClose({ itemId: 'chat:simple', store })
  assert.deepEqual(calls, [['hide', 'chat:simple']])
  // agent 不可关闭
  assert.equal(requestItemClose({ itemId: 'agent:codehub', store }).status, 'rejected')

  assert.equal(iconForItem(WEBAPP_ID), 'webapp')
})

// ---------------------------------------------------------------------------
// main 进程 schema：webapp item 持久化校验（与 renderer 同口径）
// ---------------------------------------------------------------------------

test('main schema：接受合法 webapp item，拒绝坏形态 id', () => {
  const rendererLayout = openItem(
    createDefaultLayout(),
    WEBAPP_ID,
    { type: 'webapp', workspaceKey: WEBAPP_ID },
    { target: 'beside' },
  )
  const persisted = validateWorkbenchLayout(JSON.parse(JSON.stringify(rendererLayout)))
  assert.ok(persisted)
  assert.ok(persisted.items[WEBAPP_ID])
  assert.equal(persisted.items[WEBAPP_ID].type, 'webapp')

  const dirty = JSON.parse(JSON.stringify(rendererLayout))
  dirty.items['webapp:BAD ID'] = { type: 'webapp' }
  dirty.groups[1].itemIds.push('webapp:BAD ID')
  assert.equal(validateWorkbenchLayout(dirty), null)
})
