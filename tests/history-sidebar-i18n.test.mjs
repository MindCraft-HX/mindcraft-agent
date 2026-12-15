import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const componentPath = [
  'packages/agent/src/components/agentCommon/components/HistorySidebar.vue',
  'packages/agent/src/components/codeX/components/HistorySidebar.vue',
].map(relative => path.join(ROOT, relative)).find(candidate => fs.existsSync(candidate))

function locale(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', name), 'utf8'))
}

test('HistorySidebar uses the existing chat namespace for refresh and rename', () => {
  assert.ok(componentPath, 'HistorySidebar component exists')
  const source = fs.readFileSync(componentPath, 'utf8')
  assert.match(source, /\$t\('chat\.refreshList'\)/)
  assert.match(source, /\$t\('chat\.rename'\)/)
  assert.doesNotMatch(source, /\$t\('agent\.(?:refreshList|rename)'\)/)
})

test('HistorySidebar refresh and rename translations exist in both languages', () => {
  for (const name of ['zh-CN.json', 'en.json']) {
    const dict = locale(name)
    assert.equal(typeof dict.chat?.refreshList, 'string')
    assert.ok(dict.chat.refreshList.trim())
    assert.equal(typeof dict.chat?.rename, 'string')
    assert.ok(dict.chat.rename.trim())
  }
})
