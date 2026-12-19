'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')

test('Claude APISetting uses the shared channel list whose copy rows are new repository rows', () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/claudeCode/components/APISetting.vue'),
    'utf8',
  )
  assert.match(source, /<ProviderChannelsSettings/)
  assert.match(source, /:adapter="claudeChannelAdapter"/)
  const shared = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue'),
    'utf8',
  )
  const listModel = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/agentCommon/utils/channelListModel.mjs'),
    'utf8',
  )
  assert.match(shared, /buildCopyRow\(cleanProvider\(source\), index/)
  assert.match(listModel, /const copy = JSON\.parse\(JSON\.stringify\(source \|\| \{\}\)\)/)
  assert.match(listModel, /delete copy\.id/)
  assert.ok(listModel.indexOf('delete copy.id') < listModel.indexOf('copy.copyFromId = source.id'))
})

test('CodeX APISetting uses the shared channel list whose copy rows are new repository rows', () => {
  const codexSetting = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/codeX/components/APISetting.vue'),
    'utf8',
  )
  const shared = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue'),
    'utf8',
  )
  const listModel = fs.readFileSync(
    path.join(repoRoot, 'packages/agent/src/components/agentCommon/utils/channelListModel.mjs'),
    'utf8',
  )
  assert.match(codexSetting, /<ProviderChannelsSettings/)
  assert.match(codexSetting, /:adapter="codexChannelAdapter"/)
  assert.match(shared, /buildCopyRow\(cleanProvider\(source\), index/)
  assert.match(listModel, /const copy = JSON\.parse\(JSON\.stringify\(source \|\| \{\}\)\)/)
  assert.match(listModel, /delete copy\.id/)
  assert.ok(listModel.indexOf('delete copy.id') < listModel.indexOf('copy.copyFromId = source.id'))
})
