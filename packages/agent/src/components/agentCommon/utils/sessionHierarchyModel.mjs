/**
 * Pure view-state model for the single-level history-session hierarchy.
 *
 * A relation stores identity aliases rather than a CLI-owned field. This lets a
 * runtime chatKey and its later cliSessionId/scan id converge without touching
 * transcripts, run state, or provider session records.
 */

export const SESSION_HIERARCHY_VERSION = 1
export const SESSION_HIERARCHY_MAX_RELATIONS = 500
export const SESSION_HIERARCHY_STORAGE_PREFIX = 'mindcraft.sessionHierarchy.v1'

const asArray = value => Array.isArray(value) ? value : []

function normalizedKeys(value) {
  const result = []
  for (const raw of asArray(value)) {
    const key = String(raw || '').trim()
    if (key && !result.includes(key)) result.push(key)
  }
  return result
}

function unionKeys(...lists) {
  const result = []
  for (const list of lists) {
    for (const key of normalizedKeys(list)) {
      if (!result.includes(key)) result.push(key)
    }
  }
  return result
}

function keysIntersect(left, right) {
  const a = normalizedKeys(left)
  const b = new Set(normalizedKeys(right))
  return a.some(key => b.has(key))
}

export function sessionKeyVariants(rawKey) {
  const variants = []
  let key = String(rawKey || '').trim()
  if (!key) return variants
  const add = value => {
    if (value && !variants.includes(value)) variants.push(value)
  }
  add(key)
  for (let guard = 0; guard < 8; guard += 1) {
    let next = ''
    if (key.startsWith('session-')) {
      next = key.slice('session-'.length)
    } else {
      const prefixed = key.match(/^[a-z0-9][a-z0-9_-]*?-session-(.+)$/i)
      if (prefixed) next = prefixed[1]
    }
    if (!next || next === key) break
    key = next
    add(key)
  }
  return variants
}

function isPlaceholderCliId(session) {
  const cli = String(session?.cliSessionId || '').trim()
  if (!cli) return true
  const sessionId = String(session?.sessionId || '').trim()
  if (!sessionId) return false
  if (cli === sessionId) return true
  const sessionVariants = sessionKeyVariants(sessionId)
  const looksOrchestrated = sessionVariants.some(
    variant => variant.startsWith('session-orch-') || variant.startsWith('orch-'),
  )
  if (!looksOrchestrated) return false
  return sessionKeyVariants(cli).some(variant => sessionVariants.includes(variant))
}

/** Collect every stable alias by which a sidebar row may be known over time. */
export function sessionIdentityKeys(sessionOrKey) {
  if (typeof sessionOrKey === 'string' || typeof sessionOrKey === 'number') {
    return sessionKeyVariants(sessionOrKey).map(key => `session:${key}`)
  }
  const session = sessionOrKey && typeof sessionOrKey === 'object' ? sessionOrKey : {}
  const keys = []
  const add = key => {
    if (key && !keys.includes(key)) keys.push(key)
  }
  for (const variant of sessionKeyVariants(session.sessionId)) add(`session:${variant}`)
  for (const variant of sessionKeyVariants(session.chatKey)) add(`session:${variant}`)
  const id = String(session.id || '').trim()
  if (id) {
    add(`id:${id}`)
    if (id.startsWith('chat-')) {
      for (const variant of sessionKeyVariants(id.slice('chat-'.length))) add(`session:${variant}`)
    }
  }
  const cli = String(session.cliSessionId || '').trim()
  if (cli && !isPlaceholderCliId(session)) add(`sid:${cli}`)
  const expected = String(session._expectedCliSessionId || '').trim()
  if (expected) add(`sid:${expected}`)
  const filePath = typeof session.filePath === 'string'
    ? session.filePath.replace(/\\/g, '/').trim().toLowerCase()
    : ''
  if (filePath) add(`path:${filePath}`)
  return keys
}

export function sameSessionIdentity(left, right) {
  return keysIntersect(sessionIdentityKeys(left), sessionIdentityKeys(right))
}

export function normalizeSessionHierarchy(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const relations = []
  for (const raw of asArray(source.relations).slice(0, SESSION_HIERARCHY_MAX_RELATIONS)) {
    if (!raw || typeof raw !== 'object') continue
    const childKeys = normalizedKeys(raw.childKeys || raw.childAliases)
    if (!childKeys.length) continue
    const stamp = Number(raw.updatedAt)
    relations.push({
      childKeys,
      parentKeys: normalizedKeys(raw.parentKeys || raw.parentAliases),
      manualDetached: raw.manualDetached === true,
      updatedAt: Number.isFinite(stamp) && stamp > 0 ? stamp : 0,
    })
  }
  return {
    version: SESSION_HIERARCHY_VERSION,
    relations,
    collapsedKeys: normalizedKeys(source.collapsedKeys || source.collapsedParentKeys),
  }
}

function sessionTime(session) {
  const value = session?.updatedAt || session?.createdAt
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

function findSessionIndex(sessions, identityOrKeys) {
  const keys = Array.isArray(identityOrKeys) && identityOrKeys.every(key => typeof key === 'string')
    ? normalizedKeys(identityOrKeys)
    : sessionIdentityKeys(identityOrKeys)
  if (!keys.length) return -1
  return sessions.findIndex(session => keysIntersect(keys, sessionIdentityKeys(session)))
}

export function findSessionByIdentity(sessions, identityOrKeys) {
  const list = asArray(sessions)
  const index = findSessionIndex(list, identityOrKeys)
  return index >= 0 ? list[index] : null
}

/**
 * Bridge newly learned aliases, merge duplicate rows, and repair malformed or
 * legacy states. Missing parents are deliberately retained: their children are
 * projected as top-level rows now and can rejoin if a delayed scan restores it.
 */
export function reconcileSessionHierarchy(input, sessions = []) {
  const list = asArray(sessions).filter(Boolean)
  const state = normalizeSessionHierarchy(input)
  const merged = []

  for (const relation of state.relations) {
    const childIndex = findSessionIndex(list, relation.childKeys)
    const matchIndex = merged.findIndex(other => {
      if (childIndex >= 0 && findSessionIndex(list, other.childKeys) === childIndex) return true
      return keysIntersect(relation.childKeys, other.childKeys)
    })
    if (matchIndex < 0) {
      merged.push({ ...relation, childKeys: [...relation.childKeys], parentKeys: [...relation.parentKeys] })
      continue
    }
    const previous = merged[matchIndex]
    const newest = relation.updatedAt >= previous.updatedAt ? relation : previous
    const sameParent = !relation.parentKeys.length || !previous.parentKeys.length
      || keysIntersect(relation.parentKeys, previous.parentKeys)
    merged[matchIndex] = {
      childKeys: unionKeys(previous.childKeys, relation.childKeys),
      parentKeys: sameParent
        ? unionKeys(previous.parentKeys, relation.parentKeys)
        : [...newest.parentKeys],
      manualDetached: newest.manualDetached,
      updatedAt: Math.max(previous.updatedAt, relation.updatedAt),
    }
  }

  for (const relation of merged) {
    const child = findSessionByIdentity(list, relation.childKeys)
    const parent = findSessionByIdentity(list, relation.parentKeys)
    if (child) relation.childKeys = unionKeys(relation.childKeys, sessionIdentityKeys(child))
    if (parent) relation.parentKeys = unionKeys(relation.parentKeys, sessionIdentityKeys(parent))
    if (keysIntersect(relation.childKeys, relation.parentKeys)) {
      relation.parentKeys = []
      relation.manualDetached = true
    }
  }

  const collapsed = new Set(state.collapsedKeys)
  for (const session of list) {
    const keys = sessionIdentityKeys(session)
    if (keys.some(key => collapsed.has(key))) {
      for (const key of keys) collapsed.add(key)
    }
  }

  // child index -> direct parent index. Only extant, non-detached relations join.
  const parentByChild = new Map()
  merged.forEach((relation, relationIndex) => {
    if (relation.manualDetached || !relation.parentKeys.length) return
    const childIndex = findSessionIndex(list, relation.childKeys)
    const parentIndex = findSessionIndex(list, relation.parentKeys)
    if (childIndex < 0 || parentIndex < 0 || childIndex === parentIndex) return
    parentByChild.set(childIndex, { parentIndex, relationIndex })
  })

  // Flatten legacy nesting to its top-level ancestor; break every cycle. This
  // guarantees a single visual level even for hand-edited/corrupt persisted data.
  for (const [childIndex, edge] of parentByChild) {
    const relation = merged[edge.relationIndex]
    if (!relation) continue
    const seen = new Set([childIndex])
    let cursor = edge.parentIndex
    let cycle = false
    while (parentByChild.has(cursor)) {
      if (seen.has(cursor)) {
        cycle = true
        break
      }
      seen.add(cursor)
      cursor = parentByChild.get(cursor).parentIndex
    }
    if (cycle || seen.has(cursor)) {
      relation.parentKeys = []
      relation.manualDetached = true
      continue
    }
    if (cursor !== edge.parentIndex && list[cursor]) {
      relation.parentKeys = sessionIdentityKeys(list[cursor])
    }
  }

  return {
    version: SESSION_HIERARCHY_VERSION,
    relations: merged.slice(0, SESSION_HIERARCHY_MAX_RELATIONS).map(relation => ({
      childKeys: normalizedKeys(relation.childKeys),
      parentKeys: normalizedKeys(relation.parentKeys),
      manualDetached: relation.manualDetached === true,
      updatedAt: Number(relation.updatedAt) || 0,
    })),
    collapsedKeys: [...collapsed],
  }
}

export function mergeSessionHierarchyStates(primary, mirror) {
  const left = normalizeSessionHierarchy(primary)
  const right = normalizeSessionHierarchy(mirror)
  return normalizeSessionHierarchy({
    relations: [...left.relations, ...right.relations],
    collapsedKeys: unionKeys(left.collapsedKeys, right.collapsedKeys),
  })
}

/** Assign manually, or automatically without overriding an existing/user-detached choice. */
export function setSessionParent(input, child, parent, sessions = [], options = {}) {
  const list = asArray(sessions).filter(Boolean)
  let state = reconcileSessionHierarchy(input, list)
  const childKeys = sessionIdentityKeys(child)
  const parentKeys = sessionIdentityKeys(parent)
  if (!childKeys.length || !parentKeys.length || keysIntersect(childKeys, parentKeys)) return state

  // A child/descendant of the source cannot become its new parent.
  const sourceChildren = state.relations.filter(relation => (
    !relation.manualDetached && keysIntersect(relation.parentKeys, childKeys)
  ))
  if (sourceChildren.some(relation => keysIntersect(relation.childKeys, parentKeys))) return state

  let relation = state.relations.find(item => keysIntersect(item.childKeys, childKeys))
  const automatic = options.automatic === true
  if (automatic && relation?.manualDetached) return state
  if (automatic && relation?.parentKeys.length) {
    const currentParent = findSessionByIdentity(list, relation.parentKeys)
    if (currentParent && !keysIntersect(relation.parentKeys, parentKeys)) return state
    if (currentParent && keysIntersect(relation.parentKeys, parentKeys)) return state
  }

  const now = Number(options.now) || Date.now()
  if (!relation) {
    if (state.relations.length >= SESSION_HIERARCHY_MAX_RELATIONS) return state
    relation = { childKeys: [], parentKeys: [], manualDetached: false, updatedAt: now }
    state.relations.push(relation)
  }
  relation.childKeys = unionKeys(relation.childKeys, childKeys)
  relation.parentKeys = [...parentKeys]
  relation.manualDetached = false
  relation.updatedAt = now

  // Moving a parent flattens its current children into the destination parent.
  if (!automatic) {
    for (const childRelation of sourceChildren) {
      if (keysIntersect(childRelation.childKeys, parentKeys)) continue
      childRelation.parentKeys = [...parentKeys]
      childRelation.manualDetached = false
      childRelation.updatedAt = now
    }
  }
  state = reconcileSessionHierarchy(state, list)
  if (!automatic && options.expandParent !== false) {
    state = setSessionCollapsed(state, parent, false, list)
  }
  return state
}

export function detachSessionToStandalone(input, child, sessions = [], options = {}) {
  const list = asArray(sessions).filter(Boolean)
  const state = reconcileSessionHierarchy(input, list)
  const childKeys = sessionIdentityKeys(child)
  const relation = state.relations.find(item => keysIntersect(item.childKeys, childKeys))
  if (!relation) return state
  relation.childKeys = unionKeys(relation.childKeys, childKeys)
  relation.manualDetached = true
  relation.updatedAt = Number(options.now) || Date.now()
  return reconcileSessionHierarchy(state, list)
}

export function ungroupSessionChildren(input, parent, sessions = [], options = {}) {
  const list = asArray(sessions).filter(Boolean)
  const state = reconcileSessionHierarchy(input, list)
  const parentKeys = sessionIdentityKeys(parent)
  const now = Number(options.now) || Date.now()
  for (const relation of state.relations) {
    if (relation.manualDetached || !keysIntersect(relation.parentKeys, parentKeys)) continue
    relation.manualDetached = true
    relation.updatedAt = now
  }
  return reconcileSessionHierarchy(state, list)
}

export function removeSessionFromHierarchy(input, removed, sessions = []) {
  const list = asArray(sessions).filter(Boolean)
  const state = reconcileSessionHierarchy(input, list)
  const removedKeys = sessionIdentityKeys(removed)
  if (!removedKeys.length) return state
  const relations = []
  for (const relation of state.relations) {
    if (keysIntersect(relation.childKeys, removedKeys)) continue
    if (keysIntersect(relation.parentKeys, removedKeys)) {
      // Attached orphans become ordinary independent sessions. A deliberately
      // detached row keeps its manual-independent protection.
      if (!relation.manualDetached) continue
      relation.parentKeys = []
    }
    relations.push(relation)
  }
  return reconcileSessionHierarchy({
    relations,
    collapsedKeys: state.collapsedKeys.filter(key => !removedKeys.includes(key)),
  }, list)
}

export function setSessionCollapsed(input, parent, collapsed, sessions = []) {
  const list = asArray(sessions).filter(Boolean)
  const state = reconcileSessionHierarchy(input, list)
  const parentKeys = sessionIdentityKeys(parent)
  const wasCollapsed = state.collapsedKeys.some(key => parentKeys.includes(key))
  const nextCollapsed = typeof collapsed === 'boolean' ? collapsed : !wasCollapsed
  return {
    ...state,
    collapsedKeys: nextCollapsed
      ? unionKeys(state.collapsedKeys, parentKeys)
      : state.collapsedKeys.filter(key => !parentKeys.includes(key)),
  }
}

export function isSessionCollapsed(input, parent, sessions = []) {
  const state = reconcileSessionHierarchy(input, sessions)
  const parentKeys = sessionIdentityKeys(parent)
  return state.collapsedKeys.some(key => parentKeys.includes(key))
}

export function normalizeSessionHierarchyCwd(cwd) {
  return String(cwd || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function sessionHierarchyStorageKey(agentKey, cwd) {
  const agent = String(agentKey || '').trim().toLowerCase() || 'agent'
  return `${SESSION_HIERARCHY_STORAGE_PREFIX}:${encodeURIComponent(agent)}:${encodeURIComponent(normalizeSessionHierarchyCwd(cwd))}`
}

export function readSessionHierarchyMirror(storage, agentKey, cwd) {
  if (!storage || typeof storage.getItem !== 'function') return normalizeSessionHierarchy()
  try {
    const raw = storage.getItem(sessionHierarchyStorageKey(agentKey, cwd))
    return raw ? normalizeSessionHierarchy(JSON.parse(raw)) : normalizeSessionHierarchy()
  } catch (_) {
    return normalizeSessionHierarchy()
  }
}

export function writeSessionHierarchyMirror(storage, agentKey, cwd, state) {
  if (!storage || typeof storage.setItem !== 'function') return false
  try {
    storage.setItem(
      sessionHierarchyStorageKey(agentKey, cwd),
      JSON.stringify(normalizeSessionHierarchy(state)),
    )
    return true
  } catch (_) {
    return false
  }
}

/**
 * Project merged sidebar sessions into top-level units. groupUpdatedAt is the
 * newest activity in the whole unit, so unrelated sessions cannot split a family.
 */
export function buildSessionHierarchyProjection(sessions, hierarchy, options = {}) {
  const list = asArray(sessions).filter(Boolean)
  const state = reconcileSessionHierarchy(hierarchy, list)
  const childrenByParent = new Map()
  const childIndexes = new Set()
  const parentByChild = new Map()

  for (const relation of state.relations) {
    if (relation.manualDetached || !relation.parentKeys.length) continue
    const childIndex = findSessionIndex(list, relation.childKeys)
    const parentIndex = findSessionIndex(list, relation.parentKeys)
    if (childIndex < 0 || parentIndex < 0 || childIndex === parentIndex) continue
    if (!childrenByParent.has(parentIndex)) childrenByParent.set(parentIndex, [])
    childrenByParent.get(parentIndex).push(childIndex)
    childIndexes.add(childIndex)
    parentByChild.set(childIndex, parentIndex)
  }

  const query = String(options.searchQuery || '').trim()
  const matches = typeof options.matches === 'function'
    ? options.matches
    : session => String(session?.name || '').toLowerCase().includes(query.toLowerCase())
  const units = []

  list.forEach((parent, parentIndex) => {
    if (childIndexes.has(parentIndex)) return
    const childIndexesForParent = (childrenByParent.get(parentIndex) || [])
      .filter((childIndex, index, all) => all.indexOf(childIndex) === index)
    const children = childIndexesForParent
      .map(childIndex => ({ session: list[childIndex], index: childIndex }))
      .sort((a, b) => sessionTime(b.session) - sessionTime(a.session) || a.index - b.index)
      .map(entry => entry.session)
    const allMembers = [parent, ...children]
    const parentMatches = query ? Boolean(matches(parent)) : true
    const matchingChildren = query ? children.filter(child => Boolean(matches(child))) : children
    if (query && !parentMatches && !matchingChildren.length) return

    const activeChild = children.some(child => child?.id && child.id === options.activeId)
    const parentKeys = sessionIdentityKeys(parent)
    const storedCollapsed = state.collapsedKeys.some(key => parentKeys.includes(key))
    const collapsed = !query && !activeChild && storedCollapsed
    const newest = allMembers.reduce((best, session) => {
      const time = sessionTime(session)
      return time > best.time ? { time, value: session.updatedAt || session.createdAt || null } : best
    }, { time: sessionTime(parent), value: parent.updatedAt || parent.createdAt || null })
    units.push({
      parent,
      children,
      visibleChildren: query ? matchingChildren : children,
      collapsed,
      activeChild,
      hasRunningChildren: children.some(child => Boolean(child?.thinking)),
      groupTime: newest.time,
      groupUpdatedAt: newest.value,
      parentIndex,
    })
  })

  units.sort((a, b) => b.groupTime - a.groupTime || a.parentIndex - b.parentIndex)
  return { state, units, parentByChild }
}

export function sessionHierarchyChanged(left, right) {
  return JSON.stringify(normalizeSessionHierarchy(left)) !== JSON.stringify(normalizeSessionHierarchy(right))
}
