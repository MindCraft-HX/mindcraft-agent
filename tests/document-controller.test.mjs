import assert from 'node:assert/strict'
import test from 'node:test'
import { createDocumentController } from '../src/documents/documentController.mjs'

const identity = (signature = { mtimeMs: 1, size: 3, ino: 7 }) => ({
  filePath: 'D:/repo/readme.md',
  lexicalDocumentKey: 'lexical:d:/repo/readme.md',
  canonicalDocumentKey: 'file:d:/repo/readme.md',
  signature,
})

test('document controller deduplicates aliases and exposes only a lightweight snapshot', async () => {
  let reads = 0
  const controller = createDocumentController({
    async readDocument() { reads += 1; return { text: 'one', signature: identity().signature } },
    async writeDocument() { return { ok: true, signature: identity({ mtimeMs: 2, size: 3, ino: 7 }).signature } },
  })

  const result = await controller.open(identity(), { title: 'README.md' })
  assert.equal(result.ok, true)
  assert.equal(reads, 1)
  assert.deepEqual(controller.getSnapshot(), [{
    itemId: 'document:file%3Ad%3A%2Frepo%2Freadme.md',
    canonicalDocumentKey: 'file:d:/repo/readme.md',
    filePath: 'D:/repo/readme.md',
    title: 'README.md',
    status: 'ready',
    dirty: false,
    conflict: false,
    aliasConflictWith: null,
  }])
  assert.equal(controller.updateDraft('lexical:d:/repo/readme.md', 'two'), true)
  assert.equal(controller.getSnapshot()[0].dirty, true)
})

test('external changes never overwrite a dirty draft and save performs compare-and-save', async () => {
  const writes = []
  const controller = createDocumentController({
    async readDocument() { return { text: 'base', signature: identity().signature } },
    async writeDocument(current, text) {
      writes.push({ current, text })
      return { ok: true, signature: { mtimeMs: 2, size: text.length, ino: 7 } }
    },
  })
  await controller.open(identity())
  controller.updateDraft('file:d:/repo/readme.md', 'draft')
  const conflict = await controller.refreshForExternalChange(identity({ mtimeMs: 3, size: 4, ino: 7 }))
  assert.deepEqual(conflict, { ok: false, reason: 'dirty-conflict' })
  assert.equal(controller.getDocument('file:d:/repo/readme.md').draftText, 'draft')
  assert.deepEqual(await controller.save('file:d:/repo/readme.md'), { ok: false, reason: 'conflict' })
  assert.equal(writes.length, 0)
})

test('close asks the document domain rather than the Workbench and can save first', async () => {
  let saved = 0
  const controller = createDocumentController({
    async readDocument() { return { text: 'base', signature: identity().signature } },
    async writeDocument(_current, text) { saved += 1; return { ok: true, signature: { mtimeMs: 2, size: text.length, ino: 7 } } },
  })
  await controller.open(identity())
  controller.updateDraft('file:d:/repo/readme.md', 'updated')
  assert.deepEqual(await controller.requestClose('file:d:/repo/readme.md', { decideDirty: () => 'cancel' }), { status: 'cancel' })
  assert.equal(controller.getSnapshot().length, 1)
  assert.deepEqual(await controller.requestClose('file:d:/repo/readme.md', { decideDirty: () => 'save' }), { status: 'ready' })
  assert.equal(saved, 1)
  assert.equal(controller.getSnapshot().length, 0)
})

test('failed document reads leave a visible error state instead of a permanent loading item', async () => {
  const controller = createDocumentController({
    async readDocument() { return { ok: false, reason: 'file-too-large' } },
    async writeDocument() { return { ok: true, signature: identity().signature } },
  })

  assert.deepEqual(await controller.open(identity()), {
    ok: false,
    reason: 'file-too-large',
    itemId: 'document:file%3Ad%3A%2Frepo%2Freadme.md',
  })
  assert.equal(controller.getSnapshot()[0].status, 'error')
})

test('discard resets a draft without closing its document item', async () => {
  const controller = createDocumentController({
    async readDocument() { return { text: 'base', signature: identity().signature } },
    async writeDocument() { return { ok: true, signature: identity().signature } },
  })
  await controller.open(identity())
  controller.updateDraft('file:d:/repo/readme.md', 'draft')
  assert.equal(controller.discardDraft('file:d:/repo/readme.md'), true)
  assert.equal(controller.getDocument('file:d:/repo/readme.md').draftText, 'base')
  assert.equal(controller.getSnapshot().length, 1)
})

// C2: 双 dirty alias → 显式 alias-conflict，禁止自动选一份覆盖（设计 4.1）。
const identityFor = (name, { lexical = `lexical:d:/repo/${name}`, canonical = `file:d:/repo/${name}`, mtimeMs = 1 } = {}) => ({
  filePath: `D:/repo/${name}`,
  lexicalDocumentKey: lexical,
  canonicalDocumentKey: canonical,
  signature: { mtimeMs, size: 3, ino: 7 },
})

function createTwoFileController() {
  const writes = []
  const controller = createDocumentController({
    async readDocument(id) { return { text: `base:${id.canonicalDocumentKey}`, signature: id.signature } },
    async writeDocument(id, text) { writes.push({ id, text }); return { ok: true, signature: { mtimeMs: 2, size: text.length, ino: 7 } } },
  })
  return { controller, writes }
}

test('two dirty aliases of one resource enter explicit alias-conflict and neither draft is picked', async () => {
  const { controller, writes } = createTwoFileController()
  // A 经路径 P 打开并改脏；B 经自己的路径打开并改脏。
  await controller.open(identityFor('a.md'))
  controller.updateDraft('file:d:/repo/a.md', 'draft-a')
  await controller.open(identityFor('b.md'))
  controller.updateDraft('file:d:/repo/b.md', 'draft-b')

  // 竞态：P 现在解析到 B 的真实文件（symlink 重定向）。
  const result = await controller.open(identityFor('b.md', { lexical: 'lexical:d:/repo/a.md', mtimeMs: 3 }))
  assert.equal(result.ok, false)

  const snapshot = controller.getSnapshot()
  const a = snapshot.find(item => item.canonicalDocumentKey === 'file:d:/repo/a.md')
  const b = snapshot.find(item => item.canonicalDocumentKey === 'file:d:/repo/b.md')
  assert.equal(a.status, 'alias-conflict')
  assert.equal(b.status, 'alias-conflict')
  assert.equal(a.conflict, true)
  assert.equal(b.conflict, true)
  assert.equal(a.aliasConflictWith, 'file:d:/repo/b.md')
  assert.equal(b.aliasConflictWith, 'file:d:/repo/a.md')

  // alias 未被偷走：经旧 lexical 的编辑仍落到 A。
  assert.equal(controller.updateDraft('lexical:d:/repo/a.md', 'draft-a2'), true)
  assert.equal(controller.getDocument('file:d:/repo/a.md').draftText, 'draft-a2')

  // 两侧都禁止保存（禁止自动选一份覆盖）。
  assert.deepEqual(await controller.save('file:d:/repo/a.md'), { ok: false, reason: 'alias-conflict' })
  assert.deepEqual(await controller.save('file:d:/repo/b.md'), { ok: false, reason: 'alias-conflict' })
  assert.equal(writes.length, 0)

  // 显式解除：丢弃 A 的草稿后两侧同时解除，B 恢复可保存。
  assert.equal(controller.discardDraft('file:d:/repo/a.md'), true)
  const after = controller.getSnapshot()
  assert.equal(after.find(item => item.canonicalDocumentKey === 'file:d:/repo/a.md').status, 'ready')
  assert.equal(after.find(item => item.canonicalDocumentKey === 'file:d:/repo/b.md').status, 'ready')
  assert.equal(after.every(item => item.aliasConflictWith === null), true)
  const saved = await controller.save('file:d:/repo/b.md')
  assert.equal(saved.ok, true)
  assert.equal(writes.length, 1)
})

test('a single dirty alias remap follows file-system truth without a conflict', async () => {
  const { controller } = createTwoFileController()
  await controller.open(identityFor('a.md'))
  controller.updateDraft('file:d:/repo/a.md', 'draft-a')
  await controller.open(identityFor('b.md'))

  // B 干净：alias 重映射到新 canonical，A 的 dirty 草稿仍按 canonical 可达。
  const result = await controller.open(identityFor('b.md', { lexical: 'lexical:d:/repo/a.md', mtimeMs: 3 }))
  assert.equal(result.ok, true)
  const snapshot = controller.getSnapshot()
  assert.equal(snapshot.every(item => item.status === 'ready'), true)
  assert.equal(controller.updateDraft('lexical:d:/repo/a.md', 'hits-b'), true)
  assert.equal(controller.getDocument('file:d:/repo/b.md').draftText, 'hits-b')
  assert.equal(controller.getDocument('file:d:/repo/a.md').draftText, 'draft-a')
})

test('closing a conflicted document with discard lifts the flag on its peer', async () => {
  const { controller } = createTwoFileController()
  await controller.open(identityFor('a.md'))
  controller.updateDraft('file:d:/repo/a.md', 'draft-a')
  await controller.open(identityFor('b.md'))
  controller.updateDraft('file:d:/repo/b.md', 'draft-b')
  await controller.open(identityFor('b.md', { lexical: 'lexical:d:/repo/a.md', mtimeMs: 3 }))

  // save 决策被 alias-conflict 拒绝 → 取消关闭；discard 决策删除 A 并解除 B。
  const saveAttempt = await controller.requestClose('file:d:/repo/a.md', { decideDirty: () => 'save' })
  assert.deepEqual(saveAttempt, { status: 'cancel', reason: 'alias-conflict' })
  assert.equal(controller.getSnapshot().length, 2)

  const discarded = await controller.requestClose('file:d:/repo/a.md', { decideDirty: () => 'discard' })
  assert.deepEqual(discarded, { status: 'ready' })
  const snapshot = controller.getSnapshot()
  assert.equal(snapshot.length, 1)
  assert.equal(snapshot[0].canonicalDocumentKey, 'file:d:/repo/b.md')
  assert.equal(snapshot[0].status, 'ready')
  assert.equal(snapshot[0].aliasConflictWith, null)
})
