// 四家统一的后台任务投影。只读取当前 tab 的内存运行态与工具消息，不做 IPC、
// 不推断磁盘进程是否仍存活；冷历史宁可少报，也绝不把旧命令误报为正在运行。

const TERMINAL_TASK_STATUSES = new Set([
  'completed', 'complete', 'done', 'failed', 'error', 'stopped', 'cancelled', 'canceled', 'killed', 'exited',
])

function text(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function singleLine(value, max = 180) {
  return text(value).replace(/\s+/g, ' ').trim().slice(0, max)
}

function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  const raw = text(value).trim()
  if (!raw.startsWith('{') || raw.length > 65536) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (_) {
    return null
  }
}

function readInput(msg) {
  for (const candidate of [
    msg?.input, msg?.args, msg?.arguments, msg?.parameters, msg?.toolInput,
    msg?.rawInput, msg?._input, msg?._diffInput, msg?.text,
  ]) {
    const parsed = parseObject(candidate)
    if (parsed) return parsed
  }
  return {}
}

function field(input, ...names) {
  if (!input || typeof input !== 'object') return undefined
  for (const name of names) {
    if (input[name] !== undefined && input[name] !== null) return input[name]
  }
  const entries = Object.entries(input)
  for (const name of names) {
    const lower = name.toLowerCase()
    const hit = entries.find(([key, value]) => key.toLowerCase() === lower && value !== undefined && value !== null)
    if (hit) return hit[1]
  }
  return undefined
}

function boolField(input, ...names) {
  const value = field(input, ...names)
  return value === true || (typeof value === 'string' && value.toLowerCase() === 'true')
}

function outputOf(msg) {
  const values = [
    msg?.toolResultContent, msg?.bashOutput, msg?.newContent, msg?.output,
    msg?.aggregated_output, msg?.content, msg?.summary,
  ]
  return values.map((value) => {
    if (typeof value === 'string') return value
    if (value === undefined || value === null) return ''
    try { return JSON.stringify(value) } catch (_) { return String(value) }
  }).filter(Boolean).join('\n')
}

function toolNameOf(msg) {
  const primary = text(msg?.toolName || msg?.rawType).trim().toLowerCase()
  if (primary && primary !== 'mcp_tool' && primary !== 'custom_tool_call') return primary
  return text(msg?.mcpToolName || primary).trim().toLowerCase()
}

function isTool(msg, ...names) {
  const value = toolNameOf(msg)
  return names.some((name) => (
    value === name || value.endsWith(`__${name}`) || value.endsWith(`/${name}`) || value.endsWith(`.${name}`)
  ))
}

const BACKGROUND_TOOL_NAMES = Object.freeze([
  'bash', 'shell', 'run_command', 'exec_command', 'manage_task', 'write_stdin',
  'killshell', 'kill_shell', 'close_agent', 'wait', 'agent', 'task', 'spawn_agent',
  'invoke_subagent', 'schedule', 'task_notification',
])

// Reactive-dependency firewall: assistant/user/thinking and ordinary file tools return before
// any text/content getter is touched. Only lifecycle/background tools enter the parser below.
function isBackgroundTaskMessage(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.role === 'assistant' || msg.role === 'user') return false
  const subtype = text(msg.subtype || msg.rawType || msg.type).toLowerCase()
  if (subtype === 'task_notification') return true
  if (msg.role !== 'tool') return false
  return isTool(msg, ...BACKGROUND_TOOL_NAMES)
}

const backgroundDescriptorCache = new WeakMap()
const backgroundMemoObjectIds = new WeakMap()
let nextBackgroundMemoObjectId = 1

function backgroundMemoPart(value) {
  if (typeof value === 'string') return `s:${value.length}:${value.slice(0, 48)}:${value.slice(-48)}`
  if (value && typeof value === 'object') {
    let id = backgroundMemoObjectIds.get(value)
    if (!id) {
      id = nextBackgroundMemoObjectId++
      backgroundMemoObjectIds.set(value, id)
    }
    return `o:${id}`
  }
  return `${typeof value}:${String(value ?? '')}`
}

function readBackgroundDescriptor(msg) {
  const sig = [
    msg?.toolName, msg?.rawType, msg?.mcpToolName, msg?.status,
    msg?.input, msg?.args, msg?.arguments, msg?.parameters, msg?.toolInput,
    msg?.rawInput, msg?._input, msg?._diffInput, msg?.text,
    msg?.toolResultContent, msg?.bashOutput, msg?.newContent, msg?.output,
    msg?.aggregated_output, msg?.content, msg?.summary,
    msg?.bashCmd, msg?.command, msg?.commandLine, msg?.description, msg?.agentType,
    msg?.toolUseId, msg?.taskId, msg?.task_id, msg?.tool_use_id,
    msg?.sessionId, msg?.session_id, msg?.agentId, msg?.agent_id,
  ].map(backgroundMemoPart).join('|')
  const cached = backgroundDescriptorCache.get(msg)
  if (cached?.sig === sig) return cached.parsed
  const input = readInput(msg)
  const output = outputOf(msg)
  const parsed = { input, output, lowerOutput: output.toLowerCase() }
  backgroundDescriptorCache.set(msg, { sig, parsed })
  return parsed
}

function commandTitle(msg, input) {
  const raw = field(input, 'CommandLine', 'commandLine', 'command', 'cmd', 'Command', 'shell_command')
  return singleLine(
    msg?.bashCmd || msg?.command || msg?.commandLine
    || (Array.isArray(raw) ? raw.join(' ') : raw),
  )
}

function subagentTitle(msg, input) {
  return singleLine(
    field(input, 'description', 'role', 'subagent_type', 'subagentType', 'agent_type', 'agentType', 'name', 'task')
    || msg?.description || msg?.agentType || msg?.toolName || 'Subagent',
  )
}

function messageSourceId(msg) {
  return msg?.id === undefined || msg?.id === null || msg?.id === '' ? undefined : String(msg.id)
}

function makeCandidate(msg, kind, id, title, subtitle = '', { daemon = false, aliases = [] } = {}) {
  const taskId = singleLine(id || msg?.toolUseId || msg?.taskId || msg?.id, 240)
  if (!taskId) return null
  return {
    msg,
    kind,
    taskId,
    title: singleLine(title || msg?.toolName || msg?.rawType || 'Background task'),
    subtitle: singleLine(subtitle, 260),
    daemon,
    ended: false,
    aliases: new Set([
      taskId,
      text(msg?.toolUseId),
      text(msg?.taskId),
      text(msg?.task_id),
      ...aliases.map(text),
    ].filter(Boolean)),
  }
}

function terminateMatching(candidates, ids) {
  const targets = new Set((Array.isArray(ids) ? ids : [ids]).map(text).filter(Boolean))
  if (!targets.size) return
  for (const candidate of candidates.values()) {
    if ([...candidate.aliases].some((id) => targets.has(id))) candidate.ended = true
  }
}

function taskIdentifiers(input, msg) {
  return [
    field(input, 'TaskId', 'taskId', 'task_id', 'session_id', 'sessionId', 'shell_id', 'shellId',
      'agent_id', 'agentId', 'AgentId', 'id', 'Id'),
    msg?.taskId, msg?.task_id, msg?.toolUseId, msg?.tool_use_id,
    msg?.sessionId, msg?.session_id, msg?.agentId, msg?.agent_id,
  ].map(text).filter(Boolean)
}

function isTaskNotification(msg) {
  const subtype = text(msg?.subtype || msg?.rawType || msg?.type).toLowerCase()
  return subtype === 'task_notification' || toolNameOf(msg) === 'task_notification'
}

function deriveMessageTasks(messages) {
  const candidates = new Map()

  for (const msg of messages) {
    if (!isBackgroundTaskMessage(msg)) continue
    const { input, output, lowerOutput } = readBackgroundDescriptor(msg)

    // 生命周期销账先于新任务登记：同一消息若既是结果又是通知，最终应保持结束。
    if (isTaskNotification(msg)) {
      const status = text(msg?.status || field(input, 'status')).toLowerCase()
      if (!status || TERMINAL_TASK_STATUSES.has(status)) terminateMatching(candidates, taskIdentifiers(input, msg))
    }

    if (isTool(msg, 'killshell', 'kill_shell', 'close_agent')) {
      terminateMatching(candidates, taskIdentifiers(input, msg))
    }

    if (isTool(msg, 'manage_task')) {
      const action = text(field(input, 'Action', 'action')).toLowerCase()
      const ids = taskIdentifiers(input, msg)
      if (action === 'kill' || action === 'cancel' || action === 'stop' || /\b(cancelled|canceled|killed|exited|completed)\b/i.test(output)) {
        terminateMatching(candidates, ids)
      }
    }

    if (isTool(msg, 'write_stdin')) {
      const sessionId = text(field(input, 'session_id', 'sessionId'))
      const stillRunning = /Process running with session ID\s+\S+/i.test(output)
      const exited = /Process exited\b|\bexit(?:ed)?(?:\s+with)?(?:\s+code)?\s*[:=]?\s*-?\d+\b|\bexit_code\s*["']?\s*[:=]\s*["']?-?\d+/i.test(output)
      if (sessionId && !stillRunning && exited) terminateMatching(candidates, sessionId)
    }

    if (isTool(msg, 'wait')) {
      const status = text(msg?.status).toLowerCase()
      if (status === 'done' || status === 'error' || status === 'failed') {
        terminateMatching(candidates, taskIdentifiers(input, msg))
      }
    }

    if (msg.role !== 'tool') continue

    const backgroundFlag = boolField(input, 'run_in_background', 'runInBackground', 'background')
    const daemon = boolField(input, 'IsDaemon', 'isDaemon', 'is_daemon')
    const commandTool = isTool(msg, 'bash', 'shell', 'exec_command', 'run_command')
    const antigravityTask = /running as a background task with task id:\s*([^\s]+)/i.exec(output)
    const claudeBackgroundTask = /running in background with(?:\s+task)?\s+id:\s*([^\s]+)/i.exec(output)
    const codexSession = /Process running with session ID\s+(\S+)/i.exec(output)

    if (commandTool && (backgroundFlag || daemon || antigravityTask || claudeBackgroundTask || codexSession)) {
      const id = antigravityTask?.[1] || claudeBackgroundTask?.[1] || codexSession?.[1] || text(field(input, 'taskId', 'task_id')) || msg.toolUseId || msg.id
      const command = commandTitle(msg, input)
      const key = `command:${id}`
      if (!candidates.has(key)) {
        candidates.set(key, makeCandidate(msg, 'command', id, command || 'Command', command, {
          daemon,
          aliases: [msg.toolUseId, msg.id],
        }))
      }
    }

    const subagentTool = isTool(msg, 'agent', 'task', 'spawn_agent', 'invoke_subagent')
    const spawnTool = isTool(msg, 'spawn_agent')
    const invokeTool = isTool(msg, 'invoke_subagent')
    if (subagentTool && (backgroundFlag || spawnTool || invokeTool)) {
      // invoke_subagent 已有明确结果时代表汇报已收尾；spawn/background Agent 的
      // done 只表示启动调用完成，后台生命周期仍由 close/wait/notification 决定。
      if (invokeTool && output.trim() && ['done', 'error', 'failed'].includes(text(msg?.status).toLowerCase())) continue
      const id = text(field(input, 'agent_id', 'agentId', 'AgentId', 'task_id', 'taskId')) || msg.toolUseId || msg.id
      const title = subagentTitle(msg, input)
      const key = `subagent:${id}`
      if (!candidates.has(key)) {
        candidates.set(key, makeCandidate(msg, 'subagent', id, title, title, {
          aliases: [msg.toolUseId, msg.id],
        }))
      }
    }

    if (isTool(msg, 'schedule')) {
      const cron = text(field(input, 'CronExpression', 'cronExpression', 'cron_expression')).trim()
      const duration = field(input, 'DurationSeconds', 'durationSeconds', 'duration_seconds')
      if (daemon || cron || (Number(duration) > 0)) {
        const id = text(field(input, 'TaskId', 'taskId', 'task_id', 'id')) || msg.toolUseId || msg.id
        const title = singleLine(field(input, 'description', 'name', 'title', 'command', 'CommandLine') || cron || 'Schedule')
        const key = `schedule:${id}`
        if (!candidates.has(key)) {
          candidates.set(key, makeCandidate(msg, 'schedule', id, title, cron || (Number(duration) > 0 ? `${duration}s` : ''), {
            daemon,
            aliases: [msg.toolUseId, msg.id],
          }))
        }
      }
    }

    // 某些 manage_task 输出与任务创建在同一卡片合并更新，最后再执行一次终态判定。
    if (isTool(msg, 'manage_task') && /\b(cancelled|canceled|killed|exited|completed)\b/i.test(lowerOutput)) {
      terminateMatching(candidates, taskIdentifiers(input, msg))
    }
  }

  return candidates
}

function normalizeExplicitTask(task, msg) {
  const taskId = text(task?.taskId || task?.task_id).trim()
  if (!taskId) return null
  const toolUseId = text(task?.toolUseId || task?.tool_use_id).trim()
  const source = msg || null
  const input = source ? readBackgroundDescriptor(source).input : {}
  const subagent = source ? isTool(source, 'agent', 'task', 'spawn_agent', 'invoke_subagent') : false
  const schedule = source ? isTool(source, 'schedule') : false
  const kind = subagent ? 'subagent' : (schedule ? 'schedule' : 'command')
  const sourceTitle = source
    ? (kind === 'subagent' ? subagentTitle(source, input) : (kind === 'command' ? commandTitle(source, input) : singleLine(field(input, 'description', 'name', 'title'))))
    : ''
  const description = singleLine(task?.description || task?.summary)
  const title = description || sourceTitle || singleLine(source?.toolName) || 'Background task'
  return {
    id: `background:${kind}:${taskId}`,
    kind,
    title,
    subtitle: sourceTitle && sourceTitle !== title ? sourceTitle : '',
    taskIdTail: taskId.slice(-8),
    status: 'running',
    ...(source && messageSourceId(source) !== undefined ? { sourceMessageId: messageSourceId(source) } : {}),
    _taskId: taskId,
    _toolUseId: toolUseId,
  }
}

function publicCandidate(candidate) {
  const sourceMessageId = messageSourceId(candidate.msg)
  return {
    id: `background:${candidate.kind}:${candidate.taskId}`,
    kind: candidate.kind,
    title: candidate.title,
    subtitle: candidate.subtitle,
    taskIdTail: candidate.taskId.slice(-8),
    status: 'running',
    ...(sourceMessageId !== undefined ? { sourceMessageId } : {}),
    _taskId: candidate.taskId,
    _toolUseId: text(candidate.msg?.toolUseId),
  }
}

/**
 * @param {object|null} tab 当前激活会话
 * @returns {Array<{id:string,kind:'command'|'subagent'|'schedule',title:string,subtitle:string,taskIdTail:string,status:'running',sourceMessageId?:string}>}
 */
export function deriveTabBackgroundTasks(tab) {
  if (!tab || typeof tab !== 'object') return []
  const messages = Array.isArray(tab.messages) ? tab.messages : []
  const toolMessageByUseId = new Map()
  for (const msg of messages) {
    if (!isBackgroundTaskMessage(msg)) continue
    if (msg.role === 'tool' && msg.toolUseId) toolMessageByUseId.set(String(msg.toolUseId), msg)
  }

  const activeTurn = Boolean(tab.thinking || tab._awaitingDone)
  const explicit = Array.isArray(tab._activeBackgroundTasks) ? tab._activeBackgroundTasks : []
  const result = []
  const seen = new Set()
  const push = (item) => {
    if (!item) return
    const keys = [item._taskId, item._toolUseId].filter(Boolean)
    if (keys.some((key) => seen.has(key))) return
    for (const key of keys) seen.add(key)
    const { _taskId, _toolUseId, ...publicItem } = item
    result.push(publicItem)
  }

  // 显式 SDK 运行态是权威来源，即使前台轮次已结束也保留。
  for (const task of explicit) {
    const toolUseId = text(task?.toolUseId || task?.tool_use_id)
    push(normalizeExplicitTask(task, toolMessageByUseId.get(toolUseId) || null))
  }

  const derived = deriveMessageTasks(messages)
  for (const candidate of derived.values()) {
    if (candidate.ended || candidate.msg?._fromHistory) continue
    if (!activeTurn && !candidate.daemon) continue
    push(publicCandidate(candidate))
  }
  return result
}
