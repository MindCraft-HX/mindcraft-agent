const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const cjsPath = path.join(root, 'packages', 'agent', 'shared', 'systemContextTags.cjs')
const mjsPath = path.join(root, 'packages', 'agent', 'shared', 'systemContextTags.mjs')

// 双运行时共享模块（vite dev 不做 CJS 源码 interop；本地 node 22.11 无
// require(esm)）：.cjs 供 Node/Electron 主进程 require，.mjs 供 renderer
// ESM import。.mjs 是 .cjs 的机械孪生——唯一允许的差异是 exports 行
// （module.exports = { → export {），其余逐字节一致。
const cjs = fs.readFileSync(cjsPath, 'utf8').replace(/\r\n/g, '\n')
const mjs = fs.readFileSync(mjsPath, 'utf8').replace(/\r\n/g, '\n')
assert.equal(
  mjs,
  cjs.replace('module.exports = {', 'export {'),
  'systemContextTags.mjs 必须是 .cjs 的机械孪生（仅 exports 行不同）——改一边必须同步另一边',
)

// 运行时等价抽查：.cjs 可 require 且行为正确（剥离系统上下文标签）
const mod = require(cjsPath)
for (const key of [
  'DELIMITED_SYSTEM_TAG_PATTERN',
  'UPPERCASE_SYSTEM_TAG_PATTERN',
  'INSTRUCTION_MARKER_PATTERN',
  'stripSystemContextTags',
]) {
  assert.ok(mod[key], `missing export ${key}`)
}
assert.equal(mod.stripSystemContextTags('<system_note>secret</system_note> hello'), 'hello')

console.log('agent shared dual module tests passed')
