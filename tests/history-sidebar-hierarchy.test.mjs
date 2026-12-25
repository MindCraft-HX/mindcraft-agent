import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as hierarchy from '../packages/agent/src/components/agentCommon/utils/sessionHierarchyModel.mjs'
import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  renderComponent,
} from './helpers/sfc-ssr.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HISTORY = 'packages/agent/src/components/agentCommon/components/HistorySidebar.vue'
const APP = 'src/App.vue'
const DOCUMENT_HOME = 'src/documents/DocumentHome.vue'
const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const locales = loadLocales()
const visibleUserMessages = await import('../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs')
const sidebar = loadSfc(HISTORY, 'history-sidebar-hierarchy', {
  'vue-i18n': { useI18n: () => ({ t: key => key }) },
  '../utils/visibleUserMessages.mjs': visibleUserMessages,
  '../../../composables/useKeyboardShortcuts.js': {
    useKeyboardShortcuts: () => ({ register: () => () => {} }),
  },
})

function chat(id, updatedAt, extra = {}) {
  return {
    id: `chat-${id}`,
    sessionId: `session-${id}`,
    name: id,
    updatedAt,
    messages: [],
    fileSize: 100,
    ...extra,
  }
}

function visibleRows(projection) {
  return projection.units.flatMap(unit => [
    unit.parent,
    ...(unit.collapsed ? [] : unit.visibleChildren),
  ])
}

test('automatic assignment bridges sessionId/chatKey/id and later cliSessionId aliases without losing the relation', () => {
  const parent = chat('orch-parent', 10)
  const child = chat('orch-child', 20)
  let state = hierarchy.setSessionParent(null, child, parent, [parent, child], {
    automatic: true,
    now: 100,
  })
  assert.equal(state.relations.length, 1)
  assert.equal(state.relations[0].manualDetached, false)

  const boundParent = { ...parent, cliSessionId: 'cli-parent-1' }
  const boundChild = {
    ...child,
    id: 'chat-orch-child-scanned',
    cliSessionId: 'cli-child-1',
    filePath: 'D:/sessions/cli-child-1.jsonl',
  }
  state = hierarchy.reconcileSessionHierarchy(state, [boundParent, boundChild])
  assert.ok(state.relations[0].childKeys.includes('sid:cli-child-1'))
  assert.ok(state.relations[0].parentKeys.includes('sid:cli-parent-1'))
  assert.ok(state.relations[0].childKeys.some(key => key.startsWith('path:d:/sessions/')))

  // A later scan may know only the CLI id and a completely different local id.
  const scanOnlyParent = { id: 'scan-p', cliSessionId: 'cli-parent-1', name: 'parent' }
  const scanOnlyChild = { id: 'scan-c', cliSessionId: 'cli-child-1', name: 'child' }
  const projection = hierarchy.buildSessionHierarchyProjection(
    [scanOnlyParent, scanOnlyChild],
    state,
  )
  assert.equal(projection.units.length, 1)
  assert.equal(projection.units[0].parent, scanOnlyParent)
  assert.deepEqual(projection.units[0].children, [scanOnlyChild])
})

test('automatic assignment never overrides an existing parent or a manual detach; manual reassignment still works', () => {
  const p1 = chat('p1', 1)
  const p2 = chat('p2', 2)
  const child = chat('child', 3)
  const sessions = [p1, p2, child]
  let state = hierarchy.setSessionParent(null, child, p1, sessions, { automatic: true, now: 10 })
  state = hierarchy.setSessionParent(state, child, p2, sessions, { automatic: true, now: 20 })
  let projection = hierarchy.buildSessionHierarchyProjection(sessions, state)
  assert.equal(projection.units.find(unit => unit.parent === p1).children.length, 1)
  assert.equal(projection.units.find(unit => unit.parent === p2).children.length, 0)

  state = hierarchy.detachSessionToStandalone(state, child, sessions, { now: 30 })
  assert.equal(state.relations[0].manualDetached, true)
  state = hierarchy.setSessionParent(state, child, p1, sessions, { automatic: true, now: 40 })
  state = hierarchy.setSessionParent(state, child, p2, sessions, { automatic: true, now: 50 })
  projection = hierarchy.buildSessionHierarchyProjection(sessions, state)
  assert.equal(projection.units.length, 3, 'detached child remains a top-level session')
  assert.equal(state.relations[0].manualDetached, true)

  state = hierarchy.setSessionParent(state, child, p2, sessions, { now: 60 })
  projection = hierarchy.buildSessionHierarchyProjection(sessions, state)
  assert.equal(projection.units.length, 2)
  assert.deepEqual(projection.units.find(unit => unit.parent === p2).children, [child])
  assert.equal(state.relations[0].manualDetached, false)
})

test('self-links and persisted cycles are broken; legacy nesting is flattened to one level', () => {
  const a = chat('a', 1)
  const b = chat('b', 2)
  const c = chat('c', 3)
  const sessions = [a, b, c]
  const self = hierarchy.setSessionParent(null, a, a, sessions)
  assert.equal(self.relations.length, 0)

  const cyclic = {
    relations: [
      { childKeys: hierarchy.sessionIdentityKeys(a), parentKeys: hierarchy.sessionIdentityKeys(b) },
      { childKeys: hierarchy.sessionIdentityKeys(b), parentKeys: hierarchy.sessionIdentityKeys(c) },
      { childKeys: hierarchy.sessionIdentityKeys(c), parentKeys: hierarchy.sessionIdentityKeys(a) },
    ],
  }
  const safe = hierarchy.reconcileSessionHierarchy(cyclic, sessions)
  const cyclicProjection = hierarchy.buildSessionHierarchyProjection(sessions, safe)
  assert.equal(cyclicProjection.units.length, 3)
  assert.ok(cyclicProjection.units.every(unit => unit.children.length === 0))
  assert.equal(visibleRows(cyclicProjection).length, 3, 'no row disappears in a cycle')

  const nested = {
    relations: [
      { childKeys: hierarchy.sessionIdentityKeys(a), parentKeys: hierarchy.sessionIdentityKeys(b) },
      { childKeys: hierarchy.sessionIdentityKeys(b), parentKeys: hierarchy.sessionIdentityKeys(c) },
    ],
  }
  const flat = hierarchy.buildSessionHierarchyProjection(sessions, nested)
  assert.equal(flat.units.length, 1)
  assert.equal(flat.units[0].parent, c)
  assert.deepEqual(new Set(flat.units[0].children), new Set([a, b]))
})

test('moving a parent flattens its children into the destination and rejects assignment beneath its own child', () => {
  const parent = chat('parent', 1)
  const child = chat('child', 2)
  const target = chat('target', 3)
  const sessions = [parent, child, target]
  let state = hierarchy.setSessionParent(null, child, parent, sessions, { now: 10 })
  const rejected = hierarchy.setSessionParent(state, parent, child, sessions, { now: 20 })
  assert.equal(hierarchy.sessionHierarchyChanged(state, rejected), false)

  state = hierarchy.setSessionParent(state, parent, target, sessions, { now: 30 })
  const projection = hierarchy.buildSessionHierarchyProjection(sessions, state)
  assert.equal(projection.units.length, 1)
  assert.equal(projection.units[0].parent, target)
  assert.deepEqual(new Set(projection.units[0].children), new Set([parent, child]))
  assert.equal(hierarchy.isSessionCollapsed(state, target, sessions), false, 'manual grouping expands the target')
})

test('deleting a parent releases children without deleting them; deleting a child prunes only its own relation', () => {
  const parent = chat('parent', 1)
  const childA = chat('child-a', 2)
  const childB = chat('child-b', 3)
  let sessions = [parent, childA, childB]
  let state = hierarchy.setSessionParent(null, childA, parent, sessions, { now: 10 })
  state = hierarchy.setSessionParent(state, childB, parent, sessions, { now: 20 })

  state = hierarchy.removeSessionFromHierarchy(state, parent, [childA, childB])
  const orphanProjection = hierarchy.buildSessionHierarchyProjection([childA, childB], state)
  assert.equal(orphanProjection.units.length, 2)
  assert.ok(orphanProjection.units.every(unit => unit.children.length === 0))

  sessions = [parent, childA, childB]
  state = hierarchy.setSessionParent(null, childA, parent, sessions, { now: 10 })
  state = hierarchy.setSessionParent(state, childB, parent, sessions, { now: 20 })
  state = hierarchy.removeSessionFromHierarchy(state, childA, [parent, childB])
  assert.equal(state.relations.length, 1)
  const projection = hierarchy.buildSessionHierarchyProjection([parent, childB], state)
  assert.deepEqual(projection.units[0].children, [childB])
})

test('orphan rows and ungrouped children stay visible as ordinary top-level sessions', () => {
  const parent = chat('parent', 1)
  const child = chat('child', 2)
  let state = hierarchy.setSessionParent(null, child, parent, [parent, child])
  let projection = hierarchy.buildSessionHierarchyProjection([child], state)
  assert.equal(projection.units.length, 1)
  assert.equal(projection.units[0].parent, child)

  state = hierarchy.ungroupSessionChildren(state, parent, [parent, child], { now: 50 })
  projection = hierarchy.buildSessionHierarchyProjection([parent, child], state)
  assert.equal(projection.units.length, 2)
  assert.equal(state.relations[0].manualDetached, true)
  state = hierarchy.setSessionParent(state, child, parent, [parent, child], { automatic: true })
  assert.equal(hierarchy.buildSessionHierarchyProjection([parent, child], state).units.length, 2)
})

test('aggregate recency keeps 16:05 and 15:58 directly below their 11:58 parent ahead of unrelated 16:00 hmi', () => {
  const now = Date.now()
  const parent = chat('time-manager', now - 4 * 60 * 60 * 1000)
  const childA = chat('16-05', now)
  const childB = chat('15-58', now - 7 * 60 * 1000)
  const hmi = chat('hmi', now - 5 * 60 * 1000)
  const sessions = [parent, hmi, childA, childB]
  let state = hierarchy.setSessionParent(null, childA, parent, sessions)
  state = hierarchy.setSessionParent(state, childB, parent, sessions)
  const projection = hierarchy.buildSessionHierarchyProjection(sessions, state)

  assert.equal(projection.units[0].parent, parent)
  assert.equal(projection.units[1].parent, hmi)
  assert.equal(projection.units[0].groupUpdatedAt, childA.updatedAt)
  assert.deepEqual(visibleRows(projection), [parent, childA, childB, hmi])
})

test('collapsed rows disappear from visible projection; active/search matches temporarily expand without erasing memory', () => {
  const parent = chat('parent', 1, { name: 'parent' })
  const running = chat('running', 2, { name: 'ordinary child', thinking: true })
  const needle = chat('needle', 3, { name: 'needle child' })
  const sessions = [parent, running, needle]
  let state = hierarchy.setSessionParent(null, running, parent, sessions)
  state = hierarchy.setSessionParent(state, needle, parent, sessions)
  state = hierarchy.setSessionCollapsed(state, parent, true, sessions)

  let projection = hierarchy.buildSessionHierarchyProjection(sessions, state)
  assert.equal(projection.units[0].collapsed, true)
  assert.equal(projection.units[0].hasRunningChildren, true)
  assert.deepEqual(visibleRows(projection), [parent])
  assert.equal(hierarchy.isSessionCollapsed(state, parent, sessions), true)

  projection = hierarchy.buildSessionHierarchyProjection(sessions, state, { activeId: needle.id })
  assert.equal(projection.units[0].collapsed, false)
  assert.deepEqual(visibleRows(projection), [parent, needle, running])
  assert.equal(hierarchy.isSessionCollapsed(state, parent, sessions), true, 'temporary active expansion is not persisted')

  projection = hierarchy.buildSessionHierarchyProjection(sessions, state, {
    searchQuery: 'needle',
    matches: session => session.name.includes('needle'),
  })
  assert.equal(projection.units[0].collapsed, false)
  assert.deepEqual(projection.units[0].visibleChildren, [needle])
  assert.deepEqual(visibleRows(projection), [parent, needle])
  assert.equal(hierarchy.isSessionCollapsed(state, parent, sessions), true)
})

test('localStorage mirror is bucketed by normalized agent+cwd, recovers state, and rejects malformed JSON', () => {
  const values = new Map()
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }
  const parent = chat('parent', 1)
  const child = chat('child', 2)
  let state = hierarchy.setSessionParent(null, child, parent, [parent, child])
  state = hierarchy.setSessionCollapsed(state, parent, true, [parent, child])
  assert.equal(hierarchy.writeSessionHierarchyMirror(storage, 'codeBuddy', 'D:\\Work\\Demo\\', state), true)
  const key = hierarchy.sessionHierarchyStorageKey('codeBuddy', 'D:/work/demo')
  assert.ok(values.has(key))
  assert.match(key, /^mindcraft\.sessionHierarchy\.v1:codebuddy:/)
  const restored = hierarchy.readSessionHierarchyMirror(storage, 'CODEBUDDY', 'd:/WORK/demo/')
  assert.equal(hierarchy.sessionHierarchyChanged(state, restored), false)

  values.set(key, '{broken')
  assert.deepEqual(hierarchy.readSessionHierarchyMirror(storage, 'codeBuddy', 'D:/work/demo'), {
    version: 1,
    relations: [],
    collapsedKeys: [],
  })
  assert.equal(hierarchy.writeSessionHierarchyMirror(null, 'codex', 'D:/x', state), false)
})

test('HistorySidebar SFC compiles and SSR renders aggregate order, child guides and hierarchy actions', async () => {
  checkTemplate(HISTORY, 'history-sidebar-hierarchy-template')
  checkStyle(sidebar.descriptor, sidebar.filename, 'history-sidebar-hierarchy')
  const now = Date.now()
  const parent = chat('time-manager', now - 10000, { name: '时间管理器' })
  const hmi = chat('hmi', now - 5000, { name: 'hmi' })
  const child = chat('worker', now, { name: '16:05' })
  const state = hierarchy.setSessionParent(null, child, parent, [parent, child])
  const html = await renderComponent(sidebar.component, {
    sessions: [parent, hmi, child],
    activeId: parent.id,
    sidebarOpen: true,
    hierarchyModel: hierarchy,
    sessionHierarchy: state,
  }, { locales })

  const parentAt = html.indexOf(`data-kb-sid="${parent.id}"`)
  const childAt = html.indexOf(`data-kb-sid="${child.id}"`)
  const hmiAt = html.indexOf(`data-kb-sid="${hmi.id}"`)
  assert.ok(parentAt >= 0 && childAt > parentAt && hmiAt > childAt)
  assert.match(html, /is-child-session/)
  assert.match(html, /data-parent-id="chat-time-manager"/)
  assert.match(html, /data-testid="sidebar-children-toggle"/)
  assert.match(html, /data-testid="sidebar-hierarchy-btn"/)
  assert.equal((html.match(/data-kb-sid="/g) || []).length, 3)
})

test('collapsed SSR hides child rows and shows a static running dot with zero new keyframes', async () => {
  const parent = chat('parent', Date.now() - 1000)
  const child = chat('child', Date.now(), { thinking: true })
  let state = hierarchy.setSessionParent(null, child, parent, [parent, child])
  state = hierarchy.setSessionCollapsed(state, parent, true, [parent, child])
  const html = await renderComponent(sidebar.component, {
    sessions: [parent, child],
    sidebarOpen: true,
    hierarchyModel: hierarchy,
    sessionHierarchy: state,
  }, { locales })
  assert.ok(html.includes(`data-kb-sid="${parent.id}"`))
  assert.equal(html.includes(`data-kb-sid="${child.id}"`), false)
  assert.match(html, /data-testid="hierarchy-running-dot"/)
  assert.match(html, /aria-expanded="false"/)

  const style = sidebar.descriptor.styles.map(block => block.content).join('\n')
  assert.equal((style.match(/@keyframes/g) || []).length, 3, 'only the three pre-existing animations remain')
  const staticDot = style.slice(style.indexOf('.hierarchy-running-dot {'))
  assert.ok(!staticDot.slice(0, staticDot.indexOf('}')).includes('animation'))
  assert.match(sidebar.source, /const flatSessionList = computed[\s\S]{0,240}visibleDateGroups\.value/)
})

test('active collapsed child is always rendered and highlighted for external jumps', async () => {
  const parent = chat('parent', 1)
  const child = chat('child', 2)
  let state = hierarchy.setSessionParent(null, child, parent, [parent, child])
  state = hierarchy.setSessionCollapsed(state, parent, true, [parent, child])
  const html = await renderComponent(sidebar.component, {
    sessions: [parent, child],
    activeId: child.id,
    sidebarOpen: true,
    hierarchyModel: hierarchy,
    sessionHierarchy: state,
  }, { locales })
  assert.ok(html.includes(`data-kb-sid="${child.id}"`))
  assert.match(html, /class="[^"]*active[^"]*"[^>]*data-kb-sid="chat-child"|data-kb-sid="chat-child"[^>]*class="[^"]*active/)
  assert.match(html, /aria-expanded="true"/)
})

test('App syncs the active cc-theme class to html and body for every Teleport surface', () => {
  const source = fs.readFileSync(path.join(ROOT, APP), 'utf8')
  assert.match(source, /import \{ useAppPreferencesStore, useClaudeThemeStore \} from '@mindcraft\/agent'/)
  assert.match(source, /const claudeTheme = useClaudeThemeStore\(\)/)
  assert.match(source, /watch\(\(\) => claudeTheme\.theme, \(theme\) => \{/)
  assert.match(source, /typeof document === 'undefined'/)
  assert.match(source, /document\.documentElement, document\.body/)
  assert.match(source, /element\.classList\.remove\(\.\.\.CC_THEME_CLASSES\)/)
  assert.match(source, /element\.classList\.add\(themeClass\)/)
  assert.match(source, /\{ immediate: true \}\)/)
  for (const theme of ['dark', 'light', 'blue', 'brown']) {
    assert.ok(source.includes(`'cc-theme-${theme}'`), theme)
  }

  const documentHome = fs.readFileSync(path.join(ROOT, DOCUMENT_HOME), 'utf8')
  assert.ok(documentHome.includes('color: var(--cc-menu-text, var(--cc-text, #e0e0e0))'))
  assert.ok(documentHome.includes('color: var(--cc-text-dim, #888)'))
})

test('hierarchy menu has opaque themed chrome, persistent row highlight and viewport-aware positioning', () => {
  const source = sidebar.source
  const style = sidebar.descriptor.styles.map(block => block.content).join('\n')
  const menuStart = style.indexOf('.sidebar-hierarchy-menu {')
  const menuEnd = style.indexOf('}', menuStart)
  const rootStyle = style.slice(menuStart, menuEnd)
  assert.ok(menuStart >= 0 && menuEnd > menuStart)
  assert.match(rootStyle, /width: 268px/)
  assert.match(rootStyle, /border-radius: 10px/)
  assert.match(rootStyle, /border: 1px solid var\(--cc-border-strong, #254a70\)/)
  assert.match(rootStyle, /background: var\(--cc-dialog-bg, #112240\)/)
  assert.match(rootStyle, /color: var\(--cc-text, #e2ecf5\)/)
  assert.match(rootStyle, /box-shadow: 0 16px 40px rgba\(0, 0, 0, 0\.45\), 0 2px 10px rgba\(0, 0, 0, 0\.22\)/)

  const hierarchyStyle = style.slice(menuStart, style.indexOf('/* 键盘导航高亮 */', menuStart))
  assert.doesNotMatch(hierarchyStyle, /font-size:\s*9px/)
  assert.match(hierarchyStyle, /\.sidebar-hierarchy-menu-header[\s\S]*background: var\(--cc-bg-secondary, #0c1826\)/)
  assert.ok(source.includes(':class="[hierarchyMenu.themeClass]"'))
  assert.ok(source.includes("'is-hierarchy-open': hierarchyMenu?.session?.id === session.id"))
  assert.match(source, /closest\?\.\('\[class\*="cc-theme-"\]'\) \|\| document\.body/)
  assert.match(source, /cc-theme-\(dark\|light\|blue\|brown\)/)
  assert.ok(source.includes('hierarchyMenuRef.value?.getBoundingClientRect?.()'))
  assert.ok(source.includes('rect.bottom > viewportHeight - 10'))
  assert.ok(source.includes('rect.right > viewportWidth - 10'))
  assert.match(style, /\.sidebar-item\.is-hierarchy-open \.sidebar-item-actions[\s\S]*?display: flex/)
  assert.equal((style.match(/@keyframes/g) || []).length, 3)
})

test('manage-children tab supports bidirectional batch assignment without closing and filters other parents', () => {
  const source = sidebar.source
  for (const anchor of [
    "mode: hasChildren ? 'children' : 'parent'",
    "function setHierarchyMode(mode)",
    "function toggleManagedChild(candidate)",
    'chat.groupManageChildren',
    'hierarchyVisibleParentCandidates',
    'hierarchyVisibleChildCandidates',
    'hierarchyCandidateTotal.value > 4',
    'unit !== currentUnit && unit.children.length === 0',
    '{ ...child, _hierarchyManaged: true }',
    '{ ...candidate, _hierarchyManaged: false }',
    'refreshHierarchyMenuSession()',
    'hierarchyMenu.value.hierarchy = next',
  ]) assert.ok(source.includes(anchor), anchor)

  const toggleStart = source.indexOf('function toggleManagedChild(candidate)')
  const toggleEnd = source.indexOf('function detachFromHierarchy()', toggleStart)
  const toggle = source.slice(toggleStart, toggleEnd)
  assert.ok(toggleStart >= 0 && toggleEnd > toggleStart)
  assert.match(toggle, /model\.detachSessionToStandalone/)
  assert.match(toggle, /model\.setSessionParent/)
  assert.match(toggle, /\{ expandParent: true \}/)
  assert.doesNotMatch(toggle, /closeHierarchyMenu\(\)/)

  const parent = chat('parent', 1)
  const childA = chat('child-a', 2)
  const childB = chat('child-b', 3)
  const sessions = [parent, childA, childB]
  let state = hierarchy.setSessionParent(null, childA, parent, sessions)
  state = hierarchy.setSessionParent(state, childB, parent, sessions, { expandParent: true })
  let unit = hierarchy.buildSessionHierarchyProjection(sessions, state).units[0]
  assert.deepEqual(new Set(unit.children), new Set([childA, childB]))
  state = hierarchy.detachSessionToStandalone(state, childA, sessions)
  const projection = hierarchy.buildSessionHierarchyProjection(sessions, state)
  unit = projection.units.find(item => item.parent === parent)
  assert.deepEqual(unit.children, [childB], 'detaching one child preserves earlier batch assignments')
  assert.ok(projection.units.some(item => item.parent === childA && item.children.length === 0))
})

test('zh-CN and en locale bundles have complete recursive key symmetry including grouping copy', () => {
  function collectKeys(value, prefix = '', result = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return result
    for (const [key, child] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key
      if (child && typeof child === 'object' && !Array.isArray(child)) collectKeys(child, path, result)
      else result.push(path)
    }
    return result.sort()
  }
  assert.deepEqual(collectKeys(locales.zh), collectKeys(locales.en))
  for (const key of [
    'groupManageChildren', 'groupMoveToOtherParent', 'groupSearchPlaceholder',
    'groupClearSearch', 'groupCloseMenu', 'groupRoleStandalone', 'groupRoleParent',
    'groupRoleChild', 'groupCurrentParent', 'groupNoChildCandidates', 'groupNoSearchResults',
  ]) {
    assert.equal(typeof locales.zh.chat[key], 'string', `zh ${key}`)
    assert.equal(typeof locales.en.chat[key], 'string', `en ${key}`)
    assert.ok(locales.zh.chat[key].trim() && locales.en.chat[key].trim(), key)
  }
})

test('menu, drag/drop, rename guard and all shared fallback copy keys are wired in the SFC', () => {
  const source = fs.readFileSync(path.join(ROOT, HISTORY), 'utf8')
  for (const anchor of [
    'data-testid="sidebar-hierarchy-menu"',
    'data-testid="sidebar-detach-dropzone"',
    'data-testid="sidebar-detach-menu-item"',
    'data-testid="sidebar-ungroup-menu-item"',
    '@click.stop="openHierarchyMenu(session, $event)"',
    '@dragstart="onSessionDragStart(session, $event)"',
    '@drop="onSessionDrop(session, $event)"',
    ':draggable="renamingId !== session.id"',
    '<Teleport to="body">',
    "document.addEventListener('keydown', onHierarchyDocumentKeydown, true)",
    "event.key === 'Escape'",
    "event.dataTransfer.setData('application/x-mindcraft-session'",
  ]) assert.ok(source.includes(anchor), anchor)
  for (const key of [
    'groupAssignTitle', 'groupMoveToParent', 'groupDetachStandalone', 'groupUngroupAll',
    'groupChildrenCount', 'groupExpandChildren', 'groupCollapseChildren', 'groupNoParentCandidates', 'groupDropHint',
  ]) assert.ok(source.includes(`chat.${key}`), key)
  assert.ok(source.includes('function tWithFallback(key, zhFallback, enFallback'))
})

test('shell wires dual persistence, same-provider auto assignment, delete cleanup, and all four provider payloads', () => {
  const shell = fs.readFileSync(path.join(ROOT, SHELL), 'utf8')
  for (const anchor of [
    ':session-hierarchy="activeSessionHierarchy"',
    ':hierarchy-model="sessionHierarchyModel"',
    '@update:sessionHierarchy="updateActiveSessionHierarchy"',
    'project.sessionHierarchy = next',
    'sessionHierarchyModel.writeSessionHierarchyMirror(',
    'sessionHierarchyModel.readSessionHierarchyMirror(',
    'sessionHierarchyModel.removeSessionFromHierarchy(',
    'if (parentProvider && !ownProviders.includes(parentProvider)) return',
    '{ automatic: true, expandParent: false }',
  ]) assert.ok(shell.includes(anchor), anchor)
  assert.equal((shell.match(/autoAssignOrchestratedSessionParent\(project,/g) || []).length, 3)

  for (const [file, channel] of [
    ['claudeAgent.js', 'CLAUDE_CHANNELS'],
    ['codexAgent.js', 'CODEX_CHANNELS'],
    ['antigravityAgent.js', 'ANTIGRAVITY_CHANNELS'],
    ['codebuddyAgent.js', 'CODEBUDDY_CHANNELS'],
  ]) {
    const source = fs.readFileSync(path.join(ROOT, 'packages/agent/electron', file), 'utf8')
    const start = source.indexOf(`safeSend(sender, ${channel}.ORCHESTRATE_ENSURE_SESSION`)
    const block = source.slice(start, start + 1800)
    assert.ok(start >= 0, file)
    assert.ok(block.includes('payload._orchestration && !payload._orchestration.report'), file)
    assert.ok(block.includes("!['console', 'orchestration-report'].includes"), file)
    assert.ok(block.includes('parentChatKey: String(payload._orchestration.sender?.chatKey || payload._orchestration.by'), file)
    assert.ok(block.includes('parentProvider: String(payload._orchestration.sender?.provider'), file)
    assert.ok(block.includes('parentTitle: String(payload._orchestration.sender?.title'), file)
  }
})

test('shell auto-assignment helper honors provider boundaries and delegates manual-detach protection to the model', () => {
  const source = fs.readFileSync(path.join(ROOT, SHELL), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('function autoAssignOrchestratedSessionParent(project, child, data) {')
  const end = source.indexOf('\n\nconst confirmDialogRef', start)
  assert.ok(start >= 0 && end > start)
  let state = hierarchy.normalizeSessionHierarchy()
  const writes = []
  const assign = new Function(
    'sessionHierarchyModel',
    'profile',
    'readProjectSessionHierarchy',
    'writeProjectSessionHierarchy',
    `${source.slice(start, end)}\nreturn autoAssignOrchestratedSessionParent;`,
  )(
    hierarchy,
    { provider: 'claude', agentKey: 'claudeCode' },
    () => state,
    (_project, next) => { state = next; writes.push(next) },
  )
  const parent = chat('parent', 1)
  const other = chat('other', 2)
  const child = chat('child', 3)
  const project = { chats: [parent, other, child] }
  assign(project, child, { parentChatKey: parent.sessionId, parentProvider: 'claude' })
  assert.equal(writes.length, 1)
  assert.equal(hierarchy.buildSessionHierarchyProjection(project.chats, state).units.length, 2)

  assign(project, child, { parentChatKey: other.sessionId, parentProvider: 'codex' })
  assert.equal(writes.length, 1, 'cross-provider parent is ignored')
  state = hierarchy.detachSessionToStandalone(state, child, project.chats)
  assign(project, child, { parentChatKey: other.sessionId, parentProvider: 'claude' })
  assert.equal(hierarchy.buildSessionHierarchyProjection(project.chats, state).units.length, 3)
})

test('sidebar item uses border-box and sidebar list hides horizontal overflow so child rows never clip actions', () => {
  const style = sidebar.descriptor.styles.map(block => block.content).join('\n')
  const listStart = style.indexOf('.sidebar-list {')
  const listEnd = style.indexOf('}', listStart)
  assert.ok(listStart >= 0 && listEnd > listStart, '.sidebar-list rule should exist')
  const listRule = style.slice(listStart, listEnd)
  assert.match(listRule, /overflow-x:\s*hidden/)

  const itemStart = style.indexOf('.sidebar-item {')
  const itemEnd = style.indexOf('}', itemStart)
  assert.ok(itemStart >= 0 && itemEnd > itemStart, '.sidebar-item rule should exist')
  const itemRule = style.slice(itemStart, itemEnd)
  assert.match(itemRule, /box-sizing:\s*border-box/)
})
