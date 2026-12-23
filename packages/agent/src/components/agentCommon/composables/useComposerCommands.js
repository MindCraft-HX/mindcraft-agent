import { computed } from 'vue'

import {
  findUnsupportedCommand,
  isHiddenSlashCommand,
  mergeSlashCommands,
  normalizeCommandName,
  normalizeDispatchResult,
  parseSlashInput,
} from '../utils/slashCommandSources.mjs'

function readList(source) {
  let value = typeof source === 'function' ? source() : source
  if (value && typeof value === 'object' && !Array.isArray(value) && 'value' in value) value = value.value
  return Array.isArray(value) ? value : []
}

function readTab(getActiveTab) {
  if (typeof getActiveTab === 'function') return getActiveTab()
  if (getActiveTab && typeof getActiveTab === 'object' && 'value' in getActiveTab) return getActiveTab.value
  return getActiveTab || null
}

/**
 * `/` 命令的合并清单与本地分派（契约 §1.4 / §2.4）。
 *
 * deps:
 *   profile            含 profile.commands = { local, hidden, unsupported, dispatch }
 *   getCliCommands     返回（或直接是 ref/computed/getter）CLI 报告的命令清单
 *   getActiveTab       返回当前会话（函数或 ref）
 *   getActiveProject   返回当前项目（函数或 ref）
 *   openModelPalette   打开公共 ModelPalette（`/model` 的唯一去向，绝不发给 CLI）
 *   invoke, saveHistory, getCtx, t  传给 dispatch/_open_ 的上下文与文案
 *   message            Element-Plus 兼容的 toast 回调：({ type, message }) => void（可选）
 *
 * 返回 { mergedCommands, execute, isLocalCommand }。
 *
 * 分派顺序：`/model` → profile.commands.dispatch → unsupported 拦截 → hidden 拦截 → passthrough。
 * `execute` 返回契约 §1.4 的四种 CommandResult 之一（done / passthrough / inject / inject_async）。
 */
export function useComposerCommands({
  profile,
  getCliCommands,
  getActiveTab,
  getActiveProject,
  openModelPalette,
  openQuotaPopover,
  openSideAsk,
  invoke,
  message,
  t,
  saveHistory,
  getCtx,
} = {}) {
  const translate = (key, params) => {
    if (typeof t !== 'function') return key
    try {
      return t(key, params)
    } catch (_) {
      return key
    }
  }

  const commandsConfig = () => (profile && profile.commands && typeof profile.commands === 'object') ? profile.commands : {}
  const supportsQuotaCommand = () => Boolean(
    (profile && profile.ipc && (
      typeof profile.ipc.queryQuota === 'function'
      || (typeof profile.ipc.queryQuota === 'string' && profile.ipc.queryQuota.trim())
    ))
    || typeof openQuotaPopover === 'function',
  )

  const localCommands = computed(() => {
    const local = commandsConfig().local
    return (Array.isArray(local) ? local : []).map(item => {
      if (!item || typeof item !== 'object') return item
      const desc = item.descKey ? translate(item.descKey) : (item.desc || '')
      return { ...item, desc }
    })
  })

  const mergedCommands = computed(() => {
    const common = [{
      cmd: '/model',
      descKey: 'slashCmd.model',
      desc: translate('slashCmd.model'),
      input: '',
      source: 'common',
      immediate: true,
    }]
    if (supportsQuotaCommand()) {
      common.push({
        cmd: '/quota',
        descKey: 'slashCmd.quota',
        desc: translate('slashCmd.quota'),
        input: '',
        source: 'common',
        immediate: true,
      })
    }
    common.push({
      cmd: '/btw',
      descKey: 'slashCmd.btw',
      desc: translate('slashCmd.btw'),
      input: '',
      source: 'common',
      immediate: false,
    })
    const cfg = commandsConfig()
    return mergeSlashCommands({
      common,
      local: localCommands.value,
      cli: readList(getCliCommands),
      hidden: cfg.hidden || [],
      unsupported: cfg.unsupported || [],
    })
  })

  function buildCtx(ctx) {
    const tab = readTab(getActiveTab)
    const project = typeof getActiveProject === 'function' ? getActiveProject() : getActiveProject
    const base = typeof getCtx === 'function' ? (getCtx() || {}) : {}
    return {
      profile,
      invoke,
      t,
      saveHistory,
      tab,
      activeTab: tab,
      project,
      ...base,
      ...(ctx && typeof ctx === 'object' ? ctx : {}),
    }
  }

  /** 该命令是否需要进入本地分派（公共 /model、公共 /quota、profile 本地命令、hidden、unsupported 命中时为 true）。 */
  function isLocalCommand(cmd) {
    const name = normalizeCommandName(cmd).toLowerCase()
    if (!name) return false
    const cfg = commandsConfig()
    if (name === 'model') return true
    if (name === 'quota' && supportsQuotaCommand()) return true
    if (name === 'btw') return true
    const localList = Array.isArray(cfg.local) ? cfg.local : []
    if (localList.some(item => normalizeCommandName(item && typeof item === 'object' ? item.cmd : item).toLowerCase() === name)) return true
    if (findUnsupportedCommand(cfg.unsupported, name)) return true
    return isHiddenSlashCommand(cfg.hidden, name)
  }

  async function execute(text, ctx) {
    const input = parseSlashInput(text)
    if (!input) return { outcome: 'passthrough' }

    const cfg = commandsConfig()
    const finalCtx = buildCtx(ctx)

    // 1. 公共 /model：打开同一 ModelPalette，绝不发给 CLI。
    if (input.name.toLowerCase() === 'model') {
      if (typeof openModelPalette === 'function') {
        try {
          await openModelPalette(finalCtx)
        } catch (_) {}
      }
      return { outcome: 'done' }
    }

    // 1b. 公共 /quota：打开额度与订阅浮层，绝不发给 CLI / 模型。
    if (input.name.toLowerCase() === 'quota' && supportsQuotaCommand()) {
      if (typeof openQuotaPopover === 'function') {
        try {
          await openQuotaPopover(finalCtx)
        } catch (_) {}
      }
      return { outcome: 'done' }
    }

    // 1c. 公共 /btw：单独问（旁白快问）——切到「单独问」或直接发往右侧「对话」，绝不透传给 CLI。
    if (input.name.toLowerCase() === 'btw') {
      if (typeof openSideAsk === 'function') {
        try {
          await openSideAsk({ text: input.rest || '', ctx: finalCtx })
        } catch (_) {}
      }
      return { outcome: 'done' }
    }

    // 2. profile 自己的分派：返回 null/undefined 视为未处理；抛错按 done + toast 处理，绝不把错误文本发给模型。
    if (typeof cfg.dispatch === 'function') {
      try {
        const raw = await cfg.dispatch(input, finalCtx)
        if (raw != null) {
          const result = normalizeDispatchResult(raw)
          if (result) return result
        }
      } catch (err) {
        const textValue = String((err && err.message) || err || '')
        if (typeof message === 'function') {
          try {
            message({ type: 'error', message: textValue })
          } catch (_) {}
          return { outcome: 'done' }
        }
        return { outcome: 'done', message: textValue }
      }
    }

    // 3. unsupported：本地拦截提示「暂不支持」。
    const unsupported = findUnsupportedCommand(cfg.unsupported, input.cmd)
    if (unsupported) {
      return {
        outcome: 'done',
        toastKey: unsupported.messageKey,
        toastParams: { cmd: `/${normalizeCommandName(input.cmd)}` },
      }
    }

    // 4. hidden（含公共默认 clear/exit/quit）：本地拦截提示，不透传。
    if (isHiddenSlashCommand(cfg.hidden, input.cmd)) {
      return {
        outcome: 'done',
        toastKey: 'agent.commandUnsupported',
        toastParams: { cmd: `/${normalizeCommandName(input.cmd)}` },
      }
    }

    // 5. 其余原样交给 CLI。
    return { outcome: 'passthrough' }
  }

  return {
    mergedCommands,
    execute,
    isLocalCommand,
  }
}
