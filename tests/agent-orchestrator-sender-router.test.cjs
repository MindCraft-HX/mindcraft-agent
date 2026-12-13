'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  createOrchestratorSenderRouter,
  normalizeOrchestratorProjectCwd,
} = require('../packages/agent/electron/shared/orchestratorSenderRouter')

function sender(name, { destroyed = false } = {}) {
  return {
    name,
    isDestroyed: () => destroyed,
  }
}

test('cwd comparison accepts Windows slash, trailing slash and case differences', () => {
  assert.equal(normalizeOrchestratorProjectCwd('D:\\Work\\Project\\'), 'd:/work/project')
  assert.equal(normalizeOrchestratorProjectCwd('d:/work/project'), 'd:/work/project')
  assert.equal(normalizeOrchestratorProjectCwd(''), '')
})

test('registered target project wins; unrelated project keeps the legacy fallback', () => {
  const fallback = sender('fallback')
  const target = sender('target')
  const router = createOrchestratorSenderRouter({ getFallbackSender: () => fallback })

  assert.equal(router.noteProjectSender('D:\\work\\target\\', target), true)
  assert.equal(router.getSender('d:/work/target'), target)
  assert.equal(router.getSender('D:/work/other'), fallback)
})

test('multiple windows never receive the same run implicitly: latest project owner is the single sender', () => {
  const fallback = sender('fallback')
  const first = sender('first-window')
  const latest = sender('latest-window')
  const router = createOrchestratorSenderRouter({ getFallbackSender: () => fallback })

  router.noteProjectSender('D:/work/target', first)
  router.noteProjectSender('D:/work/target', latest)
  assert.equal(router.getSender('D:/work/target'), latest)
  assert.equal(router.size, 1)
})

test('a destroyed project owner is forgotten and falls back safely', () => {
  const fallback = sender('fallback')
  const target = sender('target', { destroyed: true })
  const router = createOrchestratorSenderRouter({ getFallbackSender: () => fallback })

  assert.equal(router.noteProjectSender('D:/work/target', target), false)
  assert.equal(router.getSender('D:/work/target'), fallback)
  assert.equal(router.size, 0)
})

test('project owner registry is bounded and evicts the least recently activated project', () => {
  const fallback = sender('fallback')
  const router = createOrchestratorSenderRouter({ getFallbackSender: () => fallback, maxProjects: 2 })
  const a = sender('a')
  const b = sender('b')
  const c = sender('c')

  router.noteProjectSender('D:/a', a)
  router.noteProjectSender('D:/b', b)
  router.noteProjectSender('D:/a', a) // refresh recency
  router.noteProjectSender('D:/c', c)

  assert.equal(router.size, 2)
  assert.equal(router.getSender('D:/a'), a)
  assert.equal(router.getSender('D:/c'), c)
  assert.equal(router.getSender('D:/b'), fallback)
})
