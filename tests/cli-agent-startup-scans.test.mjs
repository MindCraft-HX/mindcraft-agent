import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const source = fs.readFileSync(SHELL, 'utf8').replace(/\r\n/g, '\n')
function extract(name) {
  const functionStart = source.indexOf(`function ${name}(`)
  const start = source.slice(functionStart - 6, functionStart) === 'async ' ? functionStart - 6 : functionStart
  const end = source.indexOf('\n}', functionStart)
  assert.ok(start >= 0 && end > start, `${name} must remain inspectable`)
  return source.slice(start, end + 2)
}
function project(id) {
  return { id, cwd: `D:/${id}`, cwdLocked: true, chats: [{ id: `restored-${id}`, messages: [] }] }
}
function loadScheduler(activeProject, projects, initialScanProjectId, refreshProjectSessionsInBackground) {
  return new Function(
    'activeProject', 'projects', 'initialScanProjectId', 'refreshProjectSessionsInBackground',
    `${extract('startInitialProjectScans')}\nreturn startInitialProjectScans`,
  )(activeProject, projects, initialScanProjectId, refreshProjectSessionsInBackground)
}

test('initial scans start only after ready and active-runs; slow active scan does not hold loading', async () => {
  const mounted = source.slice(source.lastIndexOf('onMounted(async () => {'))
  const activeRuns = mounted.indexOf('await reconcileActiveRuns()')
  const ready = mounted.indexOf('initializing.value = false')
  const scans = mounted.indexOf('startInitialProjectScans()')
  assert.ok(activeRuns > 0 && activeRuns < ready, 'active-runs is reconciled before ready')
  assert.ok(ready > 0 && ready < scans, 'restored panel becomes ready before any initial scan starts')
  assert.doesNotMatch(mounted, /await\s+(?:refreshProjectSessionsInBackground|startInitialProjectScans)/)
  assert.match(mounted, /void loadDeferredModelDefaults\(\)/)

  const active = project('active')
  const other = project('other')
  const projects = { value: [active, other] }
  const initialScanProjectId = { value: '' }
  const calls = []
  const gates = new Map()
  const refresh = item => {
    calls.push(item.id)
    return new Promise((resolve, reject) => gates.set(item.id, { resolve, reject }))
  }
  const start = loadScheduler({ value: active }, projects, initialScanProjectId, refresh)
  const pending = start()
  await Promise.resolve()
  assert.deepEqual(calls, ['active', 'other'], 'active scan is initiated first, then other projects')
  assert.equal(initialScanProjectId.value, 'active')

  gates.get('other').resolve({ totalCount: 1 })
  await pending[1]
  assert.equal(initialScanProjectId.value, 'active', 'another project finishing does not clear the active indicator')
  gates.get('active').resolve({ totalCount: 1 })
  await pending[0]
  assert.equal(initialScanProjectId.value, '')
  assert.deepEqual(calls, ['active', 'other'], 'each project is scanned exactly once')
})

test('initial scan rejection leaves restored projects intact and clears scanning state', async () => {
  const active = project('active')
  const other = project('other')
  const before = JSON.stringify([active, other])
  const initialScanProjectId = { value: '' }
  const start = loadScheduler(
    { value: active }, { value: [active, other] }, initialScanProjectId,
    async item => {
      if (item.id === 'active') throw new Error('synthetic scan failure')
      return { totalCount: 1 }
    },
  )
  const pending = start()
  await Promise.all(pending)
  assert.equal(initialScanProjectId.value, '')
  assert.equal(JSON.stringify([active, other]), before)

  // 直接验证原合并函数的失败出口：fetch reject 时不进入过滤/重建/saveHistory。
  const refresh = new Function(
    'profile', 'window', 'fetchScanSummaries',
    `${extract('refreshProjectSessionsInBackground')}\nreturn refreshProjectSessionsInBackground`,
  )(
    { ipc: { scanSessions: 'scanSessions' } },
    { electronAPI: { scanSessions: async () => [] } },
    async () => { throw new Error('synthetic IPC failure') },
  )
  const result = await refresh(active)
  assert.equal(result, null)
  assert.equal(JSON.stringify([active, other]), before)
})
