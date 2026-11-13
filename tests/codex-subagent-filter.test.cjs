'use strict'

// Codex 原生 subagent 兼容性测试（纵深防御四层 + 兜底名尾号）。
// 背景：Codex CLI (>= 0.162) 的 spawn_agent 工具族会为每个 subagent 落盘
// 独立 rollout-*.jsonl（session_meta.thread_source === 'subagent'、
// parent_thread_id 存在）。MindCraft 扫描层此前把它们当普通会话入库，
// 导致侧栏兜底名撞车、编排目标污染、认领后 resume 与父 CLI 进程并发写
// 同一 transcript。修复策略见 docs/codex-subagent-vs-orchestration.md §4：
//   1. 主过滤点 extractCodexSessionSummary 返回 null（扫描/入库/侧栏/编排一处全拦）
//   2. ensureFromProviderScan 拒绝建 record（拦截绕过扫描层的调用路径）
//   3. claimScannedProviderBinding 明确拒绝（R1 并发写防线）
//   4. migrateV6 存量清理（幂等，只删注册表行，不碰官方 transcript 文件）
// 回归：正常顶层线程（thread_source === 'user'）全链路行为不变。

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  extractCodexSessionSummary,
  isCodexSubagentThreadFile,
  isCodexSubagentThreadMeta,
} = require('../packages/agent/electron/sessionTitleUtils')
const { createTestDb } = require('../packages/agent/electron/db')
const sessionsDao = require('../packages/agent/electron/db/dao/sessions')
const {
  claimScannedProviderBinding,
  ensureFromProviderScan,
  findByProviderScan,
  purgeCodexSubagentSessionRecords,
} = require('../packages/agent/electron/sessionRepository')

const PARENT_THREAD_ID = '01a1c4df-aaaa-7bbb-8ccc-000000000001'
const SUBAGENT_THREAD_ID = '01a1d26b-bbbb-7ccc-8ddd-1234567890ab'
const NORMAL_THREAD_ID = '01a1c4df-cccc-7ddd-8eee-000000000002'

function rolloutLine(type, payload) {
  return JSON.stringify({ timestamp: '2026-11-13T01:00:00.000Z', type, payload })
}

function writeRollout(filePath, metaPayload, extraLines = []) {
  const lines = [
    rolloutLine('session_meta', metaPayload),
    ...extraLines,
  ]
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8')
  return filePath
}

function subagentMeta(overrides = {}) {
  return {
    id: SUBAGENT_THREAD_ID,
    timestamp: '2026-11-13T01:00:00.000Z',
    cwd: 'D:/proj/gt-font-factory',
    originator: 'codex_exec',
    thread_source: 'subagent',
    parent_thread_id: PARENT_THREAD_ID,
    agent_nickname: 'Rawls',
    ...overrides,
  }
}

function normalMeta(overrides = {}) {
  return {
    id: NORMAL_THREAD_ID,
    timestamp: '2026-11-13T01:00:00.000Z',
    cwd: 'D:/proj/gt-font-factory',
    originator: 'codex_exec',
    thread_source: 'user',
    ...overrides,
  }
}

function withTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-subagent-'))
  return Promise.resolve()
    .then(() => run(dir))
    .finally(() => {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
    })
}

async function withTempDb(run) {
  const db = await createTestDb()
  try {
    await run(db)
  } finally {
    db.close()
  }
}

const noTailRisk = () => ({})

// ---------------------------------------------------------------------------
// 1. 主过滤点：extractCodexSessionSummary
// ---------------------------------------------------------------------------

async function runExtractFilterTest() {
  await withTempDir(async (dir) => {
    const subagentFile = writeRollout(path.join(dir, `rollout-${SUBAGENT_THREAD_ID}.jsonl`), subagentMeta(), [
      rolloutLine('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '任务指令' }] }),
    ])
    const normalFile = writeRollout(path.join(dir, `rollout-${NORMAL_THREAD_ID}.jsonl`), normalMeta())

    // subagent → null（扫描层 skip，侧栏/编排/入库全链路不可见）
    assert.equal(extractCodexSessionSummary(subagentFile, noTailRisk), null)
    assert.equal(isCodexSubagentThreadFile(subagentFile), true)

    // 正常顶层线程 → 正常 summary；兜底名 = 线程 ID 尾 8 位
    const summary = extractCodexSessionSummary(normalFile, noTailRisk)
    assert.ok(summary, 'normal thread must still produce a summary')
    assert.equal(summary.cliSessionId, NORMAL_THREAD_ID)
    assert.equal(summary.cwd, 'D:/proj/gt-font-factory')
    assert.equal(summary.name, `session ${NORMAL_THREAD_ID.slice(-8)}`)
    assert.equal(isCodexSubagentThreadFile(normalFile), false)

    // 旧版无 thread_source 字段的顶层线程（无 parent_thread_id）不过滤
    const legacyPath = writeRollout(path.join(dir, 'rollout-legacy.jsonl'), normalMeta({ id: '01a1c4df-legacy-7000-8000-000000000009', thread_source: undefined }))
    const legacySummary = extractCodexSessionSummary(legacyPath, noTailRisk)
    assert.ok(legacySummary, 'legacy top-level thread without thread_source must not be filtered')
    assert.equal(isCodexSubagentThreadFile(legacyPath), false)
  })
}

// ---------------------------------------------------------------------------
// 2. meta 判别单元（§2.1 判别表）
// ---------------------------------------------------------------------------

function runMetaPredicateTest() {
  assert.equal(isCodexSubagentThreadMeta(subagentMeta()), true)
  assert.equal(isCodexSubagentThreadMeta(subagentMeta({ thread_source: 'user' })), true, 'parent_thread_id alone identifies subagent')
  assert.equal(isCodexSubagentThreadMeta(normalMeta()), false)
  assert.equal(isCodexSubagentThreadMeta(normalMeta({ originator: 'codex_exec' })), false, 'originator cannot distinguish')
  assert.equal(isCodexSubagentThreadMeta(null), false)
  assert.equal(isCodexSubagentThreadMeta({}), false)
  // 文件缺失 / 非法路径 → 无法判定 → false（不误删）
  assert.equal(isCodexSubagentThreadFile(''), false)
  assert.equal(isCodexSubagentThreadFile(path.join(os.tmpdir(), 'definitely-missing-file.jsonl')), false)
}

// ---------------------------------------------------------------------------
// 3. 入库防御：ensureFromProviderScan 拒绝 subagent
// ---------------------------------------------------------------------------

async function runEnsureDefenseTest() {
  await withTempDir(async (dir) => {
    await withTempDb(async (db) => {
      const subagentFile = writeRollout(path.join(dir, `rollout-${SUBAGENT_THREAD_ID}.jsonl`), subagentMeta())
      const normalFile = writeRollout(path.join(dir, `rollout-${NORMAL_THREAD_ID}.jsonl`), normalMeta())
      const project = { cwd: 'D:/proj/gt-font-factory', projectId: 'p1' }

      // subagent filePath → 拒绝建 record
      const rejected = ensureFromProviderScan(db, 'codex', {
        cliSessionId: SUBAGENT_THREAD_ID, filePath: subagentFile, name: 'sub',
      }, project)
      assert.equal(rejected, null)
      assert.equal(sessionsDao.listSessions(db, { agent: 'codex' }).length, 0)

      // 正常线程 → 建 record（回归）
      const created = ensureFromProviderScan(db, 'codex', {
        cliSessionId: NORMAL_THREAD_ID, filePath: normalFile, name: 'normal',
        createdAt: '2026-11-13T01:00:00.000Z', updatedAt: '2026-11-13T01:00:00.000Z',
      }, project)
      assert.ok(created, 'normal scan must still create a record')
      const found = findByProviderScan(db, 'codex', { cliSessionId: NORMAL_THREAD_ID, filePath: normalFile })
      assert.ok(found, 'normal record must be resolvable by provider scan keys')
    })
  })
}

// ---------------------------------------------------------------------------
// 4. claim 防御：认领 subagent → 明确错误（R1）
// ---------------------------------------------------------------------------

async function runClaimDefenseTest() {
  await withTempDir(async (dir) => {
    await withTempDb(async (db) => {
      const subagentFile = writeRollout(path.join(dir, `rollout-${SUBAGENT_THREAD_ID}.jsonl`), subagentMeta())
      const normalFile = writeRollout(path.join(dir, `rollout-${NORMAL_THREAD_ID}.jsonl`), normalMeta())

      // 模拟修复前已入库（甚至已认领）的 subagent 记录 —— R1 防线必须拦住
      const subagentChatKey = 'codex::scan-old-subagent'
      sessionsDao.upsertSession(db, {
        chatKey: subagentChatKey, agent: 'codex', projectId: 'p1',
        cwd: 'D:/proj/gt-font-factory', title: 'session 01a1d26b', titleSource: 'scan',
        createdAt: 1, updatedAt: 2, metadata: {},
      })
      sessionsDao.upsertSessionBinding(db, {
        chatKey: subagentChatKey, providerKey: `codex::${SUBAGENT_THREAD_ID}`,
        cliSessionId: SUBAGENT_THREAD_ID, filePath: subagentFile,
        source: 'scan', detached: false, resumeAllowed: true, updatedAt: 2,
      })

      const denied = claimScannedProviderBinding(db, {
        agent: 'codex', chatKey: subagentChatKey,
        cliSessionId: SUBAGENT_THREAD_ID, filePath: subagentFile,
      })
      assert.equal(denied.ok, false)
      assert.match(denied.error, /subagent/i)

      // 正常线程认领回归：scan → user 仍可用
      const normalChatKey = 'codex::scan-normal'
      sessionsDao.upsertSession(db, {
        chatKey: normalChatKey, agent: 'codex', projectId: 'p1',
        cwd: 'D:/proj/gt-font-factory', title: 'worker2', titleSource: 'scan',
        createdAt: 1, updatedAt: 2, metadata: {},
      })
      sessionsDao.upsertSessionBinding(db, {
        chatKey: normalChatKey, providerKey: `codex::${NORMAL_THREAD_ID}`,
        cliSessionId: NORMAL_THREAD_ID, filePath: normalFile,
        source: 'scan', detached: false, resumeAllowed: true, updatedAt: 2,
      })
      const claimed = claimScannedProviderBinding(db, {
        agent: 'codex', chatKey: normalChatKey,
        cliSessionId: NORMAL_THREAD_ID, filePath: normalFile,
      })
      assert.equal(claimed.ok, true, JSON.stringify(claimed))
    })
  })
}

// ---------------------------------------------------------------------------
// 5. 存量清理：purgeCodexSubagentSessionRecords + migrateV6 幂等
// ---------------------------------------------------------------------------

async function seedRecords(db, dir) {
  const sub1 = writeRollout(path.join(dir, 'rollout-sub-1.jsonl'), subagentMeta())
  const sub2 = writeRollout(path.join(dir, 'rollout-sub-2.jsonl'), subagentMeta({ id: '01a1d26b-eeee-7fff-8000-abc111222333', agent_nickname: 'Lovelace' }))
  const normalFile = writeRollout(path.join(dir, 'rollout-normal.jsonl'), normalMeta())

  const seed = [
    { chatKey: 'codex::scan-sub-1', agent: 'codex', filePath: sub1, cliSessionId: SUBAGENT_THREAD_ID, title: 'session 01a1d26b' },
    { chatKey: 'codex::scan-sub-2', agent: 'codex', filePath: sub2, cliSessionId: '01a1d26b-eeee-7fff-8000-abc111222333', title: 'session 01a1d26b' },
    { chatKey: 'codex::scan-normal', agent: 'codex', filePath: normalFile, cliSessionId: NORMAL_THREAD_ID, title: 'worker2' },
    // 文件已丢失的 scan 记录：无证据不删（保守）
    { chatKey: 'codex::scan-gone', agent: 'codex', filePath: path.join(dir, 'deleted.jsonl'), cliSessionId: 'gone-id', title: 'gone' },
    // 非 codex 记录不受影响
    { chatKey: 'claude::mine', agent: 'claude', filePath: path.join(dir, 'unused.jsonl'), cliSessionId: 'uuid-c', title: 'claude chat' },
  ]
  for (const s of seed) {
    sessionsDao.upsertSession(db, {
      chatKey: s.chatKey, agent: s.agent, projectId: 'p1', cwd: 'D:/proj',
      title: s.title, titleSource: 'scan', createdAt: 1, updatedAt: 2, metadata: {},
    })
    sessionsDao.upsertSessionBinding(db, {
      chatKey: s.chatKey, providerKey: `${s.agent}::${s.cliSessionId}`,
      cliSessionId: s.cliSessionId, filePath: s.filePath,
      source: 'scan', detached: false, resumeAllowed: true, updatedAt: 2,
    })
  }
  return seed.length
}

async function runPurgeTest() {
  await withTempDir(async (dir) => {
    await withTempDb(async (db) => {
      await seedRecords(db, dir)

      const first = purgeCodexSubagentSessionRecords(db)
      assert.equal(first.ok, true)
      assert.equal(first.purged, 2)
      assert.deepEqual(first.chatKeys.sort(), ['codex::scan-sub-1', 'codex::scan-sub-2'])

      const remaining = sessionsDao.listSessions(db).map(r => r.chatKey).sort()
      assert.deepEqual(remaining, ['claude::mine', 'codex::scan-gone', 'codex::scan-normal'])

      // 幂等：重跑无变化
      const second = purgeCodexSubagentSessionRecords(db)
      assert.equal(second.purged, 0)
      assert.equal(sessionsDao.listSessions(db).length, 3)
    })
  })
}

async function runMigrationTest() {
  const { migrateV6, getDbVersion } = require('../packages/agent/electron/db/migrations/v1_initial')
  await withTempDir(async (dir) => {
    await withTempDb(async (db) => {
      // createTestDb 已到 v6；回拨到 v5 模拟旧库 + 存量 subagent 记录
      await seedRecords(db, dir)
      db.run('PRAGMA user_version = 5')

      const result = migrateV6(db)
      assert.equal(result.ok, true)
      assert.equal(result.purged, 2)
      assert.equal(getDbVersion(db), 6)

      // 幂等（版本守卫）
      const rerun = migrateV6(db)
      assert.equal(rerun.ok, true)
      assert.equal(rerun.purged, 0)

      // 正常记录保留
      const remaining = sessionsDao.listSessions(db).map(r => r.chatKey).sort()
      assert.deepEqual(remaining, ['claude::mine', 'codex::scan-gone', 'codex::scan-normal'])
    })
  })
}

// ---------------------------------------------------------------------------
// 6. 面板状态剪枝（源码切片契约：readPanelState 在物化前清除 subagent 条目）
// ---------------------------------------------------------------------------

function runPanelPruneContractTest() {
  const fsSync = require('fs')
  const src = fsSync.readFileSync(
    path.join(__dirname, '..', 'packages/agent/electron/codexAgent.js'), 'utf8')

  // 剪枝函数存在且用文件 meta 判别（渲染层无 fs，只能主进程做）
  assert.match(src, /function pruneCodexSubagentPanelChats/, 'pruneCodexSubagentPanelChats must exist')
  const fnStart = src.indexOf('function pruneCodexSubagentPanelChats')
  const fnBody = src.slice(fnStart, fnStart + 1200)
  assert.match(fnBody, /isCodexSubagentThreadFile/, 'prune must判别 via isCodexSubagentThreadFile')
  assert.match(fnBody, /if \(!fp\) return true/, 'prune must keep chats without filePath (no evidence, no deletion)')

  // readPanelState 必须在 normalize 后立即剪枝（先于 return，渲染端拿到的即干净状态）
  const fnIdx = src.indexOf('async function readPanelState')
  const fnRegion = src.slice(fnIdx, fnIdx + 2500)
  const normIdx = fnRegion.indexOf('const normalized = normalizePanelState(parsed)')
  const pruneIdx = fnRegion.indexOf('pruneCodexSubagentPanelChats(normalized)')
  const returnIdx = fnRegion.indexOf('return normalized')
  assert.ok(fnIdx > 0, 'readPanelState must exist')
  assert.ok(normIdx > 0 && pruneIdx > normIdx && returnIdx > pruneIdx,
    'readPanelState must prune subagent chats after normalize and before return')
}

// ---------------------------------------------------------------------------
// 7. 真实世界首行超长（session_meta 内嵌 instructions，实测 ~22.8KB）
// ---------------------------------------------------------------------------

// 修复前 readCodexSessionMetaFromFile 固定读 16KB，首行超长 → JSON.parse
// 截断失败 → 返回 null → 四个二级防御层（入库/claim/清理/面板剪枝）对
// 真实数据全部静默失效。本地实测 154 个 rollout 首行全部 >8KB、104 个
// >16KB，测试 fixture 首行短暴露不了（2026-11-13 磁盘审计发现）。
async function runFatFirstLineTest() {
  await withTempDir(async (dir) => {
    const fatSubagentFile = writeRollout(
      path.join(dir, `rollout-${SUBAGENT_THREAD_ID}.jsonl`),
      subagentMeta({ instructions: 'x'.repeat(23000) }))
    const fatNormalFile = writeRollout(
      path.join(dir, 'rollout-fat-normal.jsonl'),
      normalMeta({ id: '01a1c4df-fat0-7000-8000-0000000000ff', instructions: 'y'.repeat(23000) }))

    // 二级防御层对真实数据必须生效
    assert.equal(isCodexSubagentThreadFile(fatSubagentFile), true, 'fat subagent first line must parse')
    assert.equal(isCodexSubagentThreadFile(fatNormalFile), false, 'fat normal first line must not be misjudged')
    assert.equal(extractCodexSessionSummary(fatSubagentFile, noTailRisk), null)

    // 入库防御 + 存量清理走同一文件判别，一并验证
    await withTempDb(async (db) => {
      const project = { cwd: 'D:/proj/gt-font-factory', projectId: 'p1' }
      assert.equal(ensureFromProviderScan(db, 'codex', {
        cliSessionId: SUBAGENT_THREAD_ID, filePath: fatSubagentFile, name: 'sub',
      }, project), null)

      const chatKey = 'codex::scan-fat-sub'
      sessionsDao.upsertSession(db, {
        chatKey, agent: 'codex', projectId: 'p1',
        cwd: 'D:/proj/gt-font-factory', title: 'session 01a1d26b', titleSource: 'scan',
        createdAt: 1, updatedAt: 2, metadata: {},
      })
      sessionsDao.upsertSessionBinding(db, {
        chatKey, providerKey: `codex::${SUBAGENT_THREAD_ID}`,
        cliSessionId: SUBAGENT_THREAD_ID, filePath: fatSubagentFile,
        source: 'scan', detached: false, resumeAllowed: true, updatedAt: 2,
      })
      const result = purgeCodexSubagentSessionRecords(db)
      assert.equal(result.purged, 1)
      assert.deepEqual(result.chatKeys, [chatKey])
    })
  })
}

// ---------------------------------------------------------------------------
// runner
// ---------------------------------------------------------------------------

async function main() {
  await runExtractFilterTest(); console.log('ok 1 - extract filter + tail-8 fallback name')
  runMetaPredicateTest(); console.log('ok 2 - meta predicate (thread_source / parent_thread_id)')
  await runEnsureDefenseTest(); console.log('ok 3 - ensureFromProviderScan rejects subagent')
  await runClaimDefenseTest(); console.log('ok 4 - claimScannedProviderBinding rejects subagent (R1)')
  await runPurgeTest(); console.log('ok 5 - purge idempotent, keeps normal/missing/claude records')
  await runMigrationTest(); console.log('ok 6 - migrateV6 purge + version guard')
  runPanelPruneContractTest(); console.log('ok 7 - panel state prune wiring (readPanelState)')
  await runFatFirstLineTest(); console.log('ok 8 - fat first-line session_meta (real-world 22KB+) detected')
}

main().catch((e) => { console.error(e); process.exit(1) })
