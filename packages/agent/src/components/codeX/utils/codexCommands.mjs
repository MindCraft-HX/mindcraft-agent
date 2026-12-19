import { INIT_PROMPT, PLAN_MODE_INSTRUCTIONS, REVIEW_PROMPT_UNCOMMITTED } from './codexPrompts.mjs'
import {
  codexRuntime,
  getActiveProject,
  pushNewCodexChat,
  pushSystemMessage,
  saveHistoryNow,
} from './codexPanelRuntime.mjs'

/** 本地命令表（公共 `/model` 由 useComposerCommands 合并为同类首项；这里保留同一菜单项文案）。 */
export const CODEX_LOCAL_COMMANDS = [
  { cmd: '/new', descKey: 'slashCmd.new' },
  { cmd: '/model', descKey: 'slashCmd.model' },
  { cmd: '/plan', descKey: 'slashCmd.plan' },
  { cmd: '/init', descKey: 'slashCmd.agents' },
  { cmd: '/review', descKey: 'slashCmd.review' },
  { cmd: '/diff', descKey: 'slashCmd.diff' },
  { cmd: '/status', descKey: 'slashCmd.status' },
  { cmd: '/goal', descKey: 'slashCmd.goal' },
  { cmd: '/rename', descKey: 'slashCmd.rename' },
  { cmd: '/memories', descKey: 'slashCmd.memory' },
  { cmd: '/permissions', descKey: 'slashCmd.permissions' },
  { cmd: '/plugins', descKey: 'slashCmd.plugins' },
  { cmd: '/skills', descKey: 'slashCmd.skills' },
]

function translate(ctx, key) {
  const t = ctx?.t || codexRuntime.t
  return typeof t === 'function' ? t(key) : key
}


async function runGitDiff(ctx) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  const cwd = ctx?.project?.cwd || getActiveProject()?.cwd || ''
  const runner = api?.codexRunGitDiff
  if (typeof runner !== 'function') return null
  try {
    return await runner(cwd || undefined)
  } catch (_) {
    return null
  }
}

/**
 * Codex 本地命令分派（契约 §1.4 协议）。
 * input = parseSlashInput(text) → { cmd, name, args, rest, text }
 * ctx   = useComposerCommands 传入的上下文（tab/project/t/invoke/message/saveHistory/getCtx）
 */
export async function dispatchCodexCommand(input, ctx = {}) {
  const cmd = String(input?.cmd || '')
  const tab = ctx.tab || ctx.activeTab || null
  const t = (key) => translate(ctx, key)
  const persist = () => (typeof ctx.saveHistory === 'function' ? ctx.saveHistory() : saveHistoryNow())

  if (cmd === '/clear') {
    if (tab) pushSystemMessage(tab, '/clear 已停用。请使用新建会话或删除会话。')
    persist()
    return { outcome: 'done' }
  }

  if (cmd === '/new') {
    const project = ctx.project || getActiveProject()
    if (project) pushNewCodexChat(project)
    return { outcome: 'done' }
  }

  if (cmd === '/model') return null

  if (cmd === '/plan') {
    if (!tab) return { outcome: 'done' }
    codexRuntime.planModeActive = !codexRuntime.planModeActive
    pushSystemMessage(
      tab,
      codexRuntime.planModeActive ? t('agent.planModeActivated') : t('agent.planModeDeactivated'),
    )
    persist()
    return { outcome: 'done' }
  }

  if (cmd === '/init') {
    codexRuntime.suppressPlanInjection = true
    return { outcome: 'inject', prompt: INIT_PROMPT }
  }

  if (cmd === '/review') {
    const custom = String(input?.rest || input?.args || '').trim()
    codexRuntime.suppressPlanInjection = true
    if (custom) return { outcome: 'inject', prompt: custom }
    return {
      outcome: 'inject_async',
      handler: async () => {
        const result = await runGitDiff(ctx)
        let diffText = ''
        if (result?.isGitRepo && result?.diff) {
          diffText = `\n\nGit diff:\n\`\`\`diff\n${result.diff}\n\`\`\``
        }
        return `${REVIEW_PROMPT_UNCOMMITTED}${diffText}`
      },
    }
  }

  if (cmd === '/diff') {
    if (!tab) return { outcome: 'done' }
    void (async () => {
      pushSystemMessage(tab, t('agent.fetchingGitDiff'))
      try {
        const result = await runGitDiff(ctx)
        if (!result?.isGitRepo) {
          pushSystemMessage(tab, '`/diff` — ' + t('slashCmd.noGit'))
        } else if (!result?.diff) {
          pushSystemMessage(tab, '`/diff` — ' + t('slashCmd.noChanges'))
        } else {
          pushSystemMessage(tab, result.diff, { _isDiffBlock: true })
        }
      } catch (e) {
        pushSystemMessage(tab, t('slashCmd.diffFailed') + ': ' + (e?.message || e))
      }
      persist()
    })()
    return { outcome: 'done' }
  }

  if (cmd === '/plugins') {
    codexRuntime.managerRefs.plugins?.open?.()
    return { outcome: 'done' }
  }

  if (cmd === '/skills') {
    codexRuntime.managerRefs.skills?.open?.()
    return { outcome: 'done' }
  }

  if (cmd === '/compact') {
    const message = t('agent.codexAutoCompactDesc')
    if (typeof ctx.message === 'function') {
      try {
        ctx.message({ type: 'info', message, showClose: true, duration: 4000 })
        return { outcome: 'done' }
      } catch (_) {}
    }
    return { outcome: 'done', toastKey: 'agent.codexAutoCompactDesc' }
  }

  // /status /goal /rename /memories /permissions 保持现状：原样交给 CLI/模型。
  return null
}

export { PLAN_MODE_INSTRUCTIONS }
