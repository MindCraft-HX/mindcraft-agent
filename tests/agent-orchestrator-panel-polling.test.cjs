'use strict'

// beta.51 会话控制台（OrchestratorPanel）轮询契约
//
// 症状：空面板展开后每 3 秒"跳一下"。根因：空态由 `!loading && …` 控制，而每次
// 轮询刷新都会把 loading 翻成 true 再翻回 false，空态节点随 3s 轮询反复卸载/重挂，
// 承载它的 TopDock 面板高度跟着抖。
//
// 契约：空态只取决于"首个快照已完成"这个一次性标志 + 当前行数；后台刷新不再翻转
// 任何控制空态的状态，刷新失败保留旧数据。
//
// .vue 按仓库惯例不做 SFC 编译 / 不挂载 DOM：源码契约 + 抽出 refresh() 真实执行。

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'packages', 'agent', 'src', 'components', 'agentCommon', 'OrchestratorPanel.vue'), 'utf8').replace(/\r\n/g, '\n')

function extractFunction(name) {
  const start = source.indexOf(`async function ${name}(`)
  assert.ok(start >= 0, `${name}() not found`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`unbalanced braces in ${name}()`)
}

test('the empty state depends only on a one-shot first-load flag and the current row count', () => {
  assert.match(source, /v-if="firstLoadDone && visibleRows\.length === 0"/)
  assert.match(source, /class="orch-panel__empty"/)
  // 不允许再出现随每次刷新翻转的 loading 状态
  assert.doesNotMatch(source, /\bloading\.value\s*=/)
  assert.doesNotMatch(source, /v-if="[^"]*\bloading\b/)
})

test('polling stays at 3s, skips hidden documents and never re-creates the empty node', () => {
  assert.match(source, /const POLL_INTERVAL_MS = 3000\b/)
  assert.match(source, /pollTimer = setInterval\(\(\) => \{\s*\n\s*if \(document\.hidden\) return\s*\n\s*void refresh\(\)\s*\n\s*\}, POLL_INTERVAL_MS\)/)
})

test('refresh() only ever raises firstLoadDone and keeps stale rows on failure', async () => {
  const refreshText = extractFunction('refresh')
  assert.match(refreshText, /finally \{\s*\n\s*firstLoadDone\.value = true\s*\n\s*\}/)
  // 标志只会被置 true（绝不翻回 false）：空态节点不随轮询卸载/重挂
  assert.equal([...refreshText.matchAll(/firstLoadDone\.value = (\w+)/g)].map(m => m[1]).join(','), 'true,true')
  // 失败分支保持旧数据：不允许把行清空
  const catchBlock = refreshText.slice(refreshText.indexOf('catch (err) {'), refreshText.indexOf('finally {'))
  assert.doesNotMatch(catchBlock, /rows\.value\s*=/)

  // 抽出 refresh() 真实执行：轮询失败不清空已有行；空态标志只发生一次 false → true
  const props = { cwd: 'D:/proj' }
  const rows = { value: [{ chatKey: 'a' }] }
  let flagValue = false
  const transitions = []
  const firstLoadDone = {
    get value() { return flagValue },
    set value(v) { if (v !== flagValue) { flagValue = v; transitions.push(v) } },
  }
  let snapshot = async () => [{ chatKey: 'a' }, { chatKey: 'b' }]
  let missingApi = false
  const snapshotArgs = []
  const warns = []
  const windowStub = {
    get electronAPI() {
      return missingApi ? undefined : { orchestratorPanelSnapshot: (...args) => { snapshotArgs.push(args); return snapshot(...args) } }
    },
  }
  const deps = {
    window: windowStub,
    props,
    rows,
    firstLoadDone,
    console: { warn: (...args) => warns.push(args) },
  }
  const names = Object.keys(deps)
  const refresh = new Function(...names, `"use strict"; return (${refreshText})`)(...names.map(name => deps[name]))

  await refresh()
  assert.deepEqual(rows.value, [{ chatKey: 'a' }, { chatKey: 'b' }])
  assert.deepEqual(transitions, [true])
  assert.deepEqual(snapshotArgs, [[props.cwd]], 'snapshot is scoped to the launching project cwd')

  snapshot = async () => { throw new Error('snapshot down') }
  await refresh()
  await refresh()
  assert.deepEqual(rows.value, [{ chatKey: 'a' }, { chatKey: 'b' }], 'failed polls keep the previous rows')
  assert.equal(warns.length, 2)
  assert.deepEqual(transitions, [true], 'background polls never toggle the empty-state flag again')

  // 数据源缺失：视为首个快照完成（显示空态），不抛错
  missingApi = true
  rows.value = []
  await refresh()
  assert.deepEqual(rows.value, [])
  assert.deepEqual(transitions, [true])
})
