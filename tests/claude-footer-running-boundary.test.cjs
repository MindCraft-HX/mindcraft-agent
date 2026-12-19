const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')
const shellPath = path.join(repoRoot, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
const adaptersPath = path.join(repoRoot, 'packages/agent/src/components/claudeCode/shellAdapters.mjs')

test('claude active-tab watcher resyncs footer running state when thinking changes', () => {
  const shell = fs.readFileSync(shellPath, 'utf8')
  assert.match(
    shell,
    /watch\(\s*\(\)\s*=>\s*\(\{\s*[\s\S]*thinking:\s*Boolean\(activeTab\.value\?\.thinking\),[\s\S]*thinkingStart:\s*activeTab\.value\?\._thinkingStart\s*\|\|\s*0,[\s\S]*syncMetricsTimerForActiveTab\(\)[\s\S]*syncActiveMetricsFromTab\(tab,/,
    'shared shell active-tab watcher must resync timer and metrics when run state changes',
  )
  const adapters = fs.readFileSync(adaptersPath, 'utf8')
  assert.match(
    adapters,
    /Boolean\(tab\?\.thinking\),[\s\S]*refreshMetricsForChat\(tab,\s*'active-tab-state-watch'\)/,
    'claude shell adapter must refresh metrics when active tab run state changes',
  )
})
