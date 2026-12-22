const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const componentPath = path.resolve(
  __dirname,
  '../packages/agent/src/components/agentCommon/components/TaskPanel.vue',
)

test('TaskPanel uses a non-interactive header and keeps action buttons isolated', () => {
  const source = fs.readFileSync(componentPath, 'utf8')

  assert.doesNotMatch(
    source,
    /<header[^>]*class="mc-task-panel__header"[^>]*role="button"/,
  )
  assert.match(
    source,
    /<header[^>]*class="mc-task-panel__header"[^>]*>/,
  )
  assert.match(
    source,
    /class="mc-task-panel__summary"[\s\S]*role="button"[\s\S]*@click="\$emit\('toggle-collapsed'\)"[\s\S]*@keydown\.enter\.prevent="\$emit\('toggle-collapsed'\)"[\s\S]*@keydown\.space\.prevent="\$emit\('toggle-collapsed'\)"/,
  )
  assert.match(
    source,
    /class="mc-task-panel__action"[\s\S]*@click\.stop="\$emit\('toggle-collapsed'\)"/,
  )
  assert.match(
    source,
    /class="mc-task-panel__action is-close"[\s\S]*@click\.stop="\$emit\('close'\)"/,
  )
})

test('TaskPanel can show plan items and execution items together', () => {
  const source = fs.readFileSync(componentPath, 'utf8')

  assert.match(
    source,
    /<section\s+v-if="resolvedPlanItems\.length"[\s\S]*class="mc-task-panel__section"/,
  )
  assert.match(
    source,
    /<section\s+v-if="fallbackExecutionItems\.length"[\s\S]*class="mc-task-panel__section is-subtle"/,
  )
  assert.doesNotMatch(
    source,
    /v-else-if="fallbackExecutionItems\.length"/,
  )
})
