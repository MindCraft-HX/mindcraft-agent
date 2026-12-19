import {
  claudeRuntime,
  getActiveProject,
  getActiveTab,
  pushSystemMessage,
  saveHistoryNow,
} from './claudePanelRuntime.mjs'

/** 本地命令表（公共 `/model` 由 useComposerCommands 自动注入）。 */
export const CLAUDE_LOCAL_COMMANDS = [
  { cmd: '/memory', descKey: 'slashCmd.memory' },
  { cmd: '/plugins', descKey: 'slashCmd.plugins' },
  { cmd: '/skills', descKey: 'slashCmd.skills' },
  { cmd: '/commands', descKey: 'slashCmd.commandsDesc' },
]

function translate(ctx, key, params) {
  const t = ctx?.t || claudeRuntime.t
  try {
    return typeof t === 'function' ? t(key, params) : key
  } catch (_) {
    return key
  }
}

function systemRowsToText(rows) {
  return rows.map(r => {
    if (r.type === 'title' || r.type === 'empty' || r.type === 'section') return r.text
    if (r.type === 'row') {
      return r.meta ? `  [${r.meta}] ${r.cmd}  ·  ${r.desc}` : `  ${r.cmd}  ·  ${r.desc}`
    }
    return r.text || ''
  }).join('\n')
}

async function handleMemoryCommand(ctx, tab, input) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  const cwd = ctx?.project?.cwd || getActiveProject()?.cwd || ''
  const rawArgs = Array.isArray(input?.args) ? input.args : String(input?.rest || '').trim().split(/\s+/).filter(Boolean)
  const isSystem = rawArgs.includes('--system') || rawArgs.includes('-s')
  const filteredArgs = rawArgs.filter(a => a !== '--system' && a !== '-s')
  const subCmd = filteredArgs[0] || ''
  const scope = isSystem ? 'system' : undefined
  const t = (key, params) => translate(ctx, key, params)
  const push = (text, extra = {}) => {
    pushSystemMessage(tab, text, extra)
    saveHistoryNow()
  }

  if (!subCmd || subCmd === 'list') {
    const projectMems = await api?.claudeMemoryList?.(cwd) || []
    const systemMems = await api?.claudeMemoryList?.(cwd, 'system') || []
    const mode = await api?.claudeMemoryGetInjectMode?.() || 'system'
    const systemListRows = [{ type: 'title', text: `Memory · inject: ${mode}` }]
    if (systemMems.length) {
      systemListRows.push({ type: 'section', text: `── System (${systemMems.length}) ──` })
      for (const m of systemMems) {
        systemListRows.push({ type: 'row', cmd: m.filename, meta: m.type, desc: `${m.name}: ${m.description}` })
      }
    }
    if (projectMems.length) {
      systemListRows.push({ type: 'section', text: `── Project (${projectMems.length}) ──` })
      for (const m of projectMems) {
        systemListRows.push({ type: 'row', cmd: m.filename, meta: m.type, desc: `${m.name}: ${m.description}` })
      }
    }
    if (!systemMems.length && !projectMems.length) {
      systemListRows.push({ type: 'empty', text: t('agent.memory.noMemories') })
    }
    push(systemRowsToText(systemListRows), { systemListBlock: true, systemListRows })
    return { outcome: 'done' }
  }

  if (subCmd === 'add') {
    const type = filteredArgs[1] || 'project'
    const name = filteredArgs[2] || ''
    if (!name) {
      push(t('agent.memory.addUsage'))
      return { outcome: 'done' }
    }
    const body = filteredArgs.slice(3).join(' ') || ''
    if (!body) {
      push(t('agent.memory.needContent', { type, name }))
      return { outcome: 'done' }
    }
    const filename = `${type}_${name}`
    const res = await api?.claudeMemoryWrite?.({ cwd, filename, name, description: body.slice(0, 60), type, body, scope })
    push(res?.ok
      ? t('agent.memory.saved', { scope: isSystem ? t('agent.memory.scopeSystem') : t('agent.memory.scopeProject'), filename: res.filename })
      : t('agent.memory.saveFailed', { message: res?.message || t('agent.memory.unknownError') }))
    return { outcome: 'done' }
  }

  if (subCmd === 'delete' || subCmd === 'rm') {
    const filename = filteredArgs[1] || ''
    if (!filename) {
      push(t('agent.memory.deleteUsage'))
      return { outcome: 'done' }
    }
    const res = await api?.claudeMemoryDelete?.({ cwd, filename, scope })
    push(res?.ok
      ? t('agent.memory.deleted', { scope: isSystem ? t('agent.memory.scopeSystem') : t('agent.memory.scopeProject'), filename })
      : t('agent.memory.deleteFailed'))
    return { outcome: 'done' }
  }

  if (subCmd === 'show') {
    const filename = filteredArgs[1] || ''
    if (!filename) {
      push(t('agent.memory.showUsage'))
      return { outcome: 'done' }
    }
    const mem = await api?.claudeMemoryRead?.({ cwd, filename, scope })
    if (!mem) push(t('agent.memory.notFound', { filename }))
    else push(`[${mem.type}] ${mem.name}\n${mem.description}\n---\n${mem.body}`)
    return { outcome: 'done' }
  }

  if (subCmd === 'inject') {
    const mode = filteredArgs[1] || ''
    if (!['system', 'user', 'off'].includes(mode)) {
      const current = await api?.claudeMemoryGetInjectMode?.() || 'system'
      push(t('agent.memory.injectUsage', { current }))
      return { outcome: 'done' }
    }
    await api?.claudeMemorySetInjectMode?.(mode)
    push(t('agent.memory.injectSwitched', { mode }))
    return { outcome: 'done' }
  }

  push(t('agent.memory.helpText'))
  return { outcome: 'done' }
}

async function handleCommandsList(ctx, tab) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  const cwd = ctx?.project?.cwd || getActiveProject()?.cwd || ''
  const t = (key, params) => translate(ctx, key, params)
  const localSkills = await api?.claudeListLocalSkills?.({ cwd: cwd || undefined })
  const remote = await api?.claudeListSlashCommands?.({ cwd: cwd || undefined, sessionId: tab?.sessionId || undefined })
  const normName = (n) => String(n || '').trim().replace(/^\//, '')
  const all = []
  const seen = new Set()
  for (const c of (remote || [])) {
    const n = normName(c?.name)
    if (!n || n === 'clear') continue
    all.push({ name: n, desc: c.description || '', source: 'command' })
    seen.add(n)
  }
  for (const s of [...(localSkills?.system || []), ...(localSkills?.project || [])]) {
    const n = normName(s?.name)
    if (!n || seen.has(n) || n === 'clear') continue
    all.push({ name: n, desc: s.description || '', source: 'skill' })
    seen.add(n)
  }
  const builtins = [
    { name: 'model', desc: t('slashCmd.modelDesc') },
    { name: 'skills', desc: t('slashCmd.skills') },
    { name: 'commands', desc: t('slashCmd.commandsDesc') },
  ]
  for (const b of builtins) {
    const n = normName(b.name)
    if (seen.has(n)) continue
    all.push({ name: b.name, desc: b.desc, source: 'local' })
    seen.add(n)
  }
  const systemListRows = [{ type: 'title', text: `Commands (${all.length})` }]
  for (const item of all) {
    const n = (item.name || '').trim()
    const cmdStr = n.startsWith('/') ? n : `/${n}`
    systemListRows.push({ type: 'row', cmd: cmdStr, meta: item.source, desc: item.desc || '' })
  }
  if (!all.length) systemListRows.push({ type: 'empty', text: t('agent.noCommands') })
  pushSystemMessage(tab, systemRowsToText(systemListRows), { systemListBlock: true, systemListRows })
  saveHistoryNow()
  return { outcome: 'done' }
}

/**
 * Claude 本地命令分派（契约 §1.4 协议）。
 * input = parseSlashInput(text) → { cmd, name, args, rest, text }
 * ctx   = useComposerCommands 传入的上下文（tab/project/t/invoke/message/saveHistory/getCtx）
 */
export async function dispatchClaudeCommand(input, ctx = {}) {
  const cmd = String(input?.cmd || '')
  const tab = ctx.tab || ctx.activeTab || getActiveTab()
  const t = (key, params) => translate(ctx, key, params)

  if (cmd === '/clear') {
    if (tab) pushSystemMessage(tab, '/clear 已停用。请使用新建会话或删除会话。')
    saveHistoryNow()
    return { outcome: 'done' }
  }

  if (cmd === '/model') return null

  if (cmd === '/plugins') {
    claudeRuntime.managerRefs.plugins?.open?.()
    return { outcome: 'done' }
  }

  if (cmd === '/skills') {
    claudeRuntime.managerRefs.skills?.open?.()
    if (tab) {
      pushSystemMessage(tab, t('agent.openingSkills'))
      saveHistoryNow()
    }
    return { outcome: 'done' }
  }

  if (cmd === '/memory') {
    if (!tab) return { outcome: 'done' }
    return handleMemoryCommand(ctx, tab, input)
  }

  if (cmd === '/commands') {
    if (!tab) return { outcome: 'done' }
    return handleCommandsList(ctx, tab)
  }

  if (cmd === '/compact') {
    if (tab) tab._awaitingCompactResult = true
    return { outcome: 'passthrough' }
  }

  return null
}
