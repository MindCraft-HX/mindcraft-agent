import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applyPlanToolResult,
  applyPlanToolUse,
  applyTaskToolEvent,
  createEmptyTaskState,
  createStandardTaskSurface,
  ensureTaskState,
  getTaskViewModel,
  hydrateTaskStateFromMessages,
  isInlineCollapsibleTaskTool,
  prepareTaskStateForUserTurn,
} from '../packages/agent/src/components/agentCommon/utils/taskPanelState.mjs'
import {
  formatTaskToolInlineSummary,
  parseTodoListPayload,
} from '../packages/agent/src/components/agentCommon/components/messages/tools/todoList.mjs'
import { parseUpdatePlanPayload } from '../packages/agent/src/components/agentCommon/components/messages/tools/updatePlan.mjs'
import { checkStyle, loadLocales, loadSfc, renderComponent, translateWith } from './helpers/sfc-ssr.mjs'

test('taskPanelState normalizes v2 and v3 stored states and rejects v1', () => {
  const v3Tab = {
    taskState: {
      version: 3,
      visible: true,
      explanation: 'Migrate four providers',
      sourceMessageId: 'msg-42',
      items: [
        { title: 'Step A', status: 'done' },
        { title: 'Step B', status: 'skipped' },
      ],
      executionItems: [
        { id: 'bg-1', description: 'Subagent verification', status: 'completed' },
      ],
    },
  }
  const state = ensureTaskState(v3Tab)
  assert.equal(state.version, 2)
  assert.equal(state.phase, 'done')
  assert.equal(state.explanation, 'Migrate four providers')
  assert.equal(state.sourceMessageId, 'msg-42')
  assert.deepEqual(
    state.todos.map(i => ({ id: i.id, description: i.description, status: i.status })),
    [
      { id: 'step-1', description: 'Step A', status: 'completed' },
      { id: 'step-2', description: 'Step B', status: 'skipped' },
    ],
  )
  assert.equal(state.runtimeSteps.length, 1)

  const v1Tab = { taskState: { version: 1, visible: true, items: { a: { id: 'a' } } } }
  assert.equal(ensureTaskState(v1Tab).visible, false)
})

test('taskPanelState supports AGY update_steps, ACP plan, Codex update_plan/todo_list, and WB/CC TodoWrite', () => {
  // 1. AGY update_steps without ids + skipped/failed statuses
  const agyTab = { taskState: createEmptyTaskState() }
  applyTaskToolEvent(agyTab, {
    toolName: 'update_steps',
    toolUseId: 'agy-1',
    sourceMessageId: 'm-agy-1',
    input: JSON.stringify({
      steps: [
        { title: 'Inspect codebase', status: 'done' },
        { title: 'Optional migration', status: 'skipped' },
        { title: 'Verify build', status: 'failed' },
      ],
    }),
    now: 10,
  })
  const agyVm = getTaskViewModel(agyTab)
  assert.equal(agyTab.taskState.phase, 'done')
  assert.deepEqual(
    agyVm.planItems.map(i => ({ id: i.id, description: i.description, status: i.status })),
    [
      { id: 'step-1', description: 'Inspect codebase', status: 'completed' },
      { id: 'step-2', description: 'Optional migration', status: 'skipped' },
      { id: 'step-3', description: 'Verify build', status: 'failed' },
    ],
  )
  assert.equal(agyVm.summary.completed, 1)
  assert.equal(agyVm.summary.skipped, 1)
  assert.equal(agyVm.summary.failed, 1)

  // 2. ACP plan entries
  applyTaskToolEvent(agyTab, {
    toolName: 'acp_plan',
    toolUseId: 'acp-plan-1',
    input: {
      entries: [
        { content: 'Draft contract', status: 'completed', priority: 'high' },
        { content: 'Wire shell slot', status: 'in_progress', priority: 'medium' },
      ],
    },
    now: 20,
  })
  assert.equal(agyTab.taskState.phase, 'running')
  assert.equal(getTaskViewModel(agyTab).planItems[1].priority, 'medium')

  // 3. Codex update_plan with explanation + plan steps
  const codexTab = { taskState: createEmptyTaskState() }
  applyTaskToolEvent(codexTab, {
    toolName: 'update_plan',
    toolUseId: 'cx-1',
    sourceMessageId: 'm-cx-1',
    input: JSON.stringify({
      explanation: 'Unify sticky task panel across providers',
      plan: [
        { step: 'Extract shared state', status: 'completed' },
        { step: 'Connect Codex profile', status: 'in_progress' },
      ],
    }),
    now: 30,
  })
  const cxSurface = createStandardTaskSurface()
  const cxView = cxSurface.getView(codexTab)
  assert.equal(cxView.visible, true)
  assert.equal(cxView.badge, '1/2')
  assert.equal(cxView.explanation, 'Unify sticky task panel across providers')
  assert.equal(cxView.sourceMessageId, 'm-cx-1')

  // 4. Codex todo_list with boolean completed
  applyTaskToolEvent(codexTab, {
    toolName: 'todo_list',
    toolUseId: 'cx-2',
    input: {
      todos: [
        { id: 't1', text: 'First todo', completed: true },
        { id: 't2', text: 'Second todo', completed: false },
      ],
    },
    now: 40,
  })
  const cxView2 = cxSurface.getView(codexTab)
  assert.equal(cxView2.explanation, '')
  assert.equal(cxView2.badge, '1/2')
})

test('multi-turn lifecycle archives finished checklist on new turn but preserves unfinished checklist', () => {
  const surface = createStandardTaskSurface()
  const tab = { taskState: createEmptyTaskState() }

  // Turn 1: unfinished checklist (1/2 completed, 1/2 in_progress)
  applyPlanToolUse(tab, {
    toolName: 'TaskCreate',
    toolUseId: 'tc-1',
    input: { description: 'Step 1' },
    now: 1,
  })
  applyPlanToolResult(tab, {
    toolName: 'TaskCreate',
    toolUseId: 'tc-1',
    content: 'Task #1 created successfully',
    now: 2,
  })
  applyPlanToolUse(tab, {
    toolName: 'TaskCreate',
    toolUseId: 'tc-2',
    input: { description: 'Step 2' },
    now: 3,
  })
  applyPlanToolResult(tab, {
    toolName: 'TaskCreate',
    toolUseId: 'tc-2',
    content: 'Task #2 created successfully',
    now: 4,
  })
  applyPlanToolUse(tab, {
    toolName: 'TaskUpdate',
    toolUseId: 'tu-1',
    input: { taskId: '1', status: 'completed' },
    now: 5,
  })

  // Turn 2 starts while Step 2 is still pending -> must preserve unfinished checklist!
  const turn2 = prepareTaskStateForUserTurn(tab, { now: 10 })
  assert.equal(turn2.preservedUnfinished, true)
  assert.equal(surface.getView(tab).visible, true)
  assert.equal(surface.getView(tab).planItems.length, 2)

  // Turn 2 finishes Step 2 via incremental TaskUpdate (retains Step 2's description!)
  applyPlanToolUse(tab, {
    toolName: 'TaskUpdate',
    toolUseId: 'tu-2',
    input: { taskId: '2', status: 'completed' },
    now: 11,
  })
  assert.equal(surface.getView(tab).phase, 'done')
  assert.equal(surface.getView(tab).badge, '2/2')
  assert.equal(surface.getView(tab).planItems[1].description, 'Step 2')

  // Turn 3 starts after all items are done -> archives and hides stale completed checklist
  const turn3 = prepareTaskStateForUserTurn(tab, { now: 20 })
  assert.equal(turn3.archived, true)
  assert.equal(surface.getView(tab).visible, false)

  // If Turn 3 later creates a brand new task, archived items do not bleed into the new batch
  applyPlanToolUse(tab, {
    toolName: 'TaskCreate',
    toolUseId: 'tc-new',
    input: { description: 'Fresh turn 3 task' },
    now: 21,
  })
  assert.equal(surface.getView(tab).visible, true)
  assert.deepEqual(
    surface.getView(tab).planItems.map(i => i.description),
    ['Fresh turn 3 task'],
  )
})

test('hydrateTaskStateFromMessages derives state with O(1) cursor caching and respects dismiss until advance', () => {
  const surface = createStandardTaskSurface()
  const tab = {
    id: 'chat-hist',
    messages: [
      { id: 'u1', role: 'user', text: 'Build feature' },
      {
        id: 'm1',
        role: 'tool',
        toolName: 'update_steps',
        text: JSON.stringify({
          steps: [
            { title: 'Analyze', status: 'done' },
            { title: 'Implement', status: 'in_progress' },
          ],
        }),
      },
    ],
  }

  const first = hydrateTaskStateFromMessages(tab, { now: 100 })
  assert.equal(first.hydrated, true)
  assert.equal(first.cached, false)

  // Repeated P0 tab switch hits cursor cache without re-hydrating
  const second = hydrateTaskStateFromMessages(tab, { now: 101 })
  assert.equal(second.hydrated, false)
  assert.equal(second.cached, true)

  assert.equal(surface.getView(tab).visible, true)
  assert.equal(surface.getView(tab).badge, '1/2')

  // User dismisses current snapshot
  surface.dismiss(tab)
  assert.equal(surface.getView(tab).visible, false)

  // New message advances the plan -> automatically clears prior dismiss
  tab.messages.push({
    id: 'm2',
    role: 'tool',
    toolName: 'update_steps',
    text: JSON.stringify({
      steps: [
        { title: 'Analyze', status: 'done' },
        { title: 'Implement', status: 'done' },
      ],
    }),
  })
  const viewAfterAdvance = surface.getView(tab)
  assert.equal(viewAfterAdvance.visible, true)
  assert.equal(viewAfterAdvance.badge, '2/2')
  assert.equal(viewAfterAdvance.sourceMessageId, 'm2')
})

test('todoList, updatePlan, formatTaskToolInlineSummary, and collapsible tool guard', () => {
  const parsedTodo = parseTodoListPayload(JSON.stringify({
    steps: [
      { title: 'Done item', status: 'done' },
      { title: 'Skipped item', status: 'skipped' },
      { title: 'Failed item', status: 'failed' },
      { title: 'Active item', status: 'in_progress' },
    ],
  }))
  assert.equal(parsedTodo.isValid, true)
  assert.equal(parsedTodo.summary.completed, 1)
  assert.equal(parsedTodo.summary.skipped, 1)
  assert.equal(parsedTodo.summary.failed, 1)
  assert.equal(parsedTodo.summary.inProgress, 1)

  const parsedPlan = parseUpdatePlanPayload(JSON.stringify({
    explanation: 'Check edge cases',
    plan: [
      { step: 'S1', status: 'skipped' },
      { step: 'S2', status: 'failed' },
    ],
  }))
  assert.equal(parsedPlan.summary.skipped, 1)
  assert.equal(parsedPlan.summary.failed, 1)

  const summaryText = formatTaskToolInlineSummary({
    role: 'tool',
    toolName: 'update_steps',
    text: JSON.stringify({
      steps: [
        { title: 'Fix AGY model', status: 'done' },
        { title: 'Fix Claude permission hang', status: 'in_progress' },
        { title: 'Optional cleanup', status: 'skipped' },
      ],
    }),
  })
  assert.match(summaryText, /1\/3 已完成/)
  assert.match(summaryText, /已跳过 1/)
  assert.match(summaryText, /Fix Claude permission hang/)

  // Collapsible guard excludes Claude ExitPlanMode / EnterPlanMode review cards
  assert.equal(isInlineCollapsibleTaskTool('update_steps'), true)
  assert.equal(isInlineCollapsibleTaskTool('update_plan'), true)
  assert.equal(isInlineCollapsibleTaskTool('TodoWrite'), true)
  assert.equal(isInlineCollapsibleTaskTool('TaskUpdate'), true)
  assert.equal(isInlineCollapsibleTaskTool('todo_list'), true)
  assert.equal(isInlineCollapsibleTaskTool('ExitPlanMode'), false)
  assert.equal(isInlineCollapsibleTaskTool('EnterPlanMode'), false)
})

test('TaskPanel.vue and compact ToolTodo.vue compile and SSR-render all states without TASK SNAPSHOT bloat', async () => {
  const locales = loadLocales()
  const i18nStub = { useI18n: () => ({ t: translateWith(locales, 'zh') }) }

  const taskPanel = loadSfc(
    'packages/agent/src/components/agentCommon/components/TaskPanel.vue',
    'shared-task-panel',
    { 'vue-i18n': i18nStub },
  )
  checkStyle(taskPanel.descriptor, taskPanel.filename, 'shared-task-panel')

  // Non-interactive header accessibility contract (parity with ClaudeTaskBar)
  assert.doesNotMatch(taskPanel.source, /<header[^>]*class="mc-task-panel__header"[^>]*role="button"/)
  assert.match(taskPanel.source, /class="mc-task-panel__summary"[\s\S]*role="button"/)

  const panelHtml = await renderComponent(taskPanel.component, {
    bare: true,
    view: {
      visible: true,
      phase: 'running',
      collapsed: true, // In bare TopDock mode, body must still render when dock is open
      explanation: 'Executing multi-provider rollout',
      sourceMessageId: 'msg-99',
      planItems: [
        { id: '1', description: 'Phase 1 core', status: 'completed' },
        { id: '2', description: 'Optional legacy path', status: 'skipped' },
        { id: '3', description: 'Broken check', status: 'failed' },
      ],
      executionItems: [
        { id: 'bg-1', description: 'Subagent runner', status: 'in_progress' },
      ],
    },
  }, { locales })

  assert.ok(panelHtml.includes('Executing multi-provider rollout'))
  assert.ok(panelHtml.includes('Phase 1 core'))
  assert.ok(panelHtml.includes('已跳过'))
  assert.ok(panelHtml.includes('失败'))
  assert.ok(panelHtml.includes('Subagent runner'))
  assert.ok(panelHtml.includes('定位到原消息'))

  const toolTodo = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolTodo.vue',
    'shared-tool-todo',
    {
      'vue-i18n': i18nStub,
      './todoList.mjs': { parseTodoListPayload },
    },
  )
  checkStyle(toolTodo.descriptor, toolTodo.filename, 'shared-tool-todo')
  assert.equal(toolTodo.source.includes('TASK SNAPSHOT'), false, 'giant TASK SNAPSHOT hero removed')

  const todoHtml = await renderComponent(toolTodo.component, {
    msg: {
      id: 'm-todo',
      role: 'tool',
      toolName: 'update_steps',
      text: JSON.stringify({
        steps: [
          { title: 'Step one', status: 'done' },
          { title: 'Step two', status: 'skipped' },
          { title: 'Step three', status: 'failed' },
        ],
      }),
    },
  }, { locales })
  assert.ok(todoHtml.includes('1/3 已完成'))
  assert.ok(todoHtml.includes('已跳过'))
  assert.ok(todoHtml.includes('失败'))
})
