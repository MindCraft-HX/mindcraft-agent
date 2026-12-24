/**
 * Shared tool metadata resolver.
 *
 * Consumed by both ClaudeCode and Codex for:
 *   - tool icon key
 *   - display label
 *   - semantic group (for CSS color stripe)
 *   - CSS class suffix
 *   - detailKind (for local detail-component routing)
 *
 * Accepts either a string or an object:
 *   resolveToolMeta('bash')
 *   resolveToolMeta({ toolName: msg.toolName, rawType: msg.rawType })
 */

import { parseOrchestratorToolIdentity } from '../components/messages/tools/orchestratorCard.mjs'
import { parseSubagentToolIdentity } from '../components/messages/tools/subagentCard.mjs'

// ── Normalize ────────────────────────────────────────────────

/**
 * @param {string} name
 * @returns {string}
 */
export function normalizeToolName(name) {
  if (!name) return ''
  return String(name).toLowerCase().trim()
}

// ── Semantic group definitions ───────────────────────────────

const GROUP = {
  write: 'write',
  edit: 'edit',
  read: 'read',
  terminal: 'terminal',
  search: 'search',
  think: 'think',
  plan: 'plan',
  todo: 'todo',
  question: 'question',
  plugin: 'plugin',
  change: 'change',
  agent: 'agent',
  error: 'other',
  other: 'other',
}

const DETAIL_KIND = {
  write: 'write',
  read: 'read',
  terminal: 'terminal',
  think: 'think',
  plan: 'plan',
  todo: 'todo',
  question: 'question',
  agent: 'agent',
  orchestrator: 'orchestrator',
  webSearch: 'webSearch',
  generic: 'generic',
}

// ── Tool name → { group, icon, label, detailKind } ───────────

/**
 * Master mapping table. Keys are normalized tool names.
 * Each entry defines the canonical semantic classification.
 */
const TOOL_MAP = {
  // Write
  write_file:      { group: GROUP.write, icon: 'write', label: '写入文件', labelKey: 'tool.write', detailKind: DETAIL_KIND.write },
  write:           { group: GROUP.write, icon: 'write', label: '写入文件', labelKey: 'tool.write', detailKind: DETAIL_KIND.write },
  create_file:     { group: GROUP.write, icon: 'write', label: '创建文件', labelKey: 'tool.create', detailKind: DETAIL_KIND.write },
  writefile:       { group: GROUP.write, icon: 'write', label: '写入文件', labelKey: 'tool.write', detailKind: DETAIL_KIND.write },

  // Edit
  edit_file:       { group: GROUP.edit, icon: 'edit', label: '编辑文件', labelKey: 'tool.edit', detailKind: DETAIL_KIND.write },
  edit:            { group: GROUP.edit, icon: 'edit', label: '编辑文件', labelKey: 'tool.edit', detailKind: DETAIL_KIND.write },
  str_replace:     { group: GROUP.edit, icon: 'edit', label: '编辑文件', labelKey: 'tool.edit', detailKind: DETAIL_KIND.write },
  str_replace_editor:       { group: GROUP.edit, icon: 'edit', label: '编辑文件', labelKey: 'tool.edit', detailKind: DETAIL_KIND.write },
  str_replace_based_edit:   { group: GROUP.edit, icon: 'edit', label: '编辑文件', labelKey: 'tool.edit', detailKind: DETAIL_KIND.write },

  // Read
  read_file:       { group: GROUP.read, icon: 'read', label: '读取文件', labelKey: 'tool.read', detailKind: DETAIL_KIND.read },
  read:            { group: GROUP.read, icon: 'read', label: '读取文件', labelKey: 'tool.read', detailKind: DETAIL_KIND.read },
  view_file:       { group: GROUP.read, icon: 'read', label: '读取文件', labelKey: 'tool.read', detailKind: DETAIL_KIND.read },

  // Terminal
  bash:            { group: GROUP.terminal, icon: 'terminal', label: '执行命令', labelKey: 'tool.execute', detailKind: DETAIL_KIND.terminal },
  shell:           { group: GROUP.terminal, icon: 'terminal', label: '执行命令', labelKey: 'tool.execute', detailKind: DETAIL_KIND.terminal },
  shell_command:   { group: GROUP.terminal, icon: 'terminal', label: '执行命令', labelKey: 'tool.execute', detailKind: DETAIL_KIND.terminal },
  execute:         { group: GROUP.terminal, icon: 'terminal', label: '执行命令', labelKey: 'tool.execute', detailKind: DETAIL_KIND.terminal },
  run_command:     { group: GROUP.terminal, icon: 'terminal', label: '执行命令', labelKey: 'tool.execute', detailKind: DETAIL_KIND.terminal },
  command_execution: { group: GROUP.terminal, icon: 'terminal', label: '执行命令', labelKey: 'tool.execute', detailKind: DETAIL_KIND.terminal },
  powershell:      { group: GROUP.terminal, icon: 'terminal', label: 'PowerShell', labelKey: 'tool.powershell', detailKind: DETAIL_KIND.terminal },

  // Search
  grep:            { group: GROUP.search, icon: 'search', label: '搜索内容', labelKey: 'tool.search', detailKind: DETAIL_KIND.generic },
  grep_search:     { group: GROUP.search, icon: 'search', label: '搜索内容', labelKey: 'tool.search', detailKind: DETAIL_KIND.generic },
  glob:            { group: GROUP.search, icon: 'search', label: '搜索文件', labelKey: 'tool.searchFiles', detailKind: DETAIL_KIND.generic },
  find_by_name:    { group: GROUP.search, icon: 'search', label: '搜索文件', labelKey: 'tool.searchFiles', detailKind: DETAIL_KIND.generic },
  list_files:      { group: GROUP.search, icon: 'search', label: '列出文件', labelKey: 'tool.listFiles', detailKind: DETAIL_KIND.generic },
  list_dir:        { group: GROUP.search, icon: 'search', label: '列出目录', labelKey: 'tool.listDir', detailKind: DETAIL_KIND.generic },
  ls:              { group: GROUP.search, icon: 'search', label: '列出目录', labelKey: 'tool.listDir', detailKind: DETAIL_KIND.generic },
  web_search:      { group: GROUP.search, icon: 'search', label: '网页搜索', labelKey: 'tool.webSearch', detailKind: DETAIL_KIND.webSearch },
  websearch:       { group: GROUP.search, icon: 'search', label: '网页搜索', labelKey: 'tool.webSearch', detailKind: DETAIL_KIND.webSearch },
  search_web:      { group: GROUP.search, icon: 'search', label: '网页搜索', labelKey: 'tool.webSearch', detailKind: DETAIL_KIND.webSearch },

  // Thinking
  thinking:        { group: GROUP.think, icon: 'think', label: '思考过程', labelKey: 'tool.thinking', detailKind: DETAIL_KIND.think },
  reasoning:       { group: GROUP.think, icon: 'think', label: '思考过程', labelKey: 'tool.thinking', detailKind: DETAIL_KIND.think },

  // Plan
  enterplanmode:   { group: GROUP.plan, icon: 'plan', label: '进入计划模式', labelKey: 'tool.plan', detailKind: DETAIL_KIND.plan },
  enter_plan_mode: { group: GROUP.plan, icon: 'plan', label: '进入计划模式', labelKey: 'tool.plan', detailKind: DETAIL_KIND.plan },
  exitplanmode:    { group: GROUP.plan, icon: 'plan', label: '退出计划模式', labelKey: 'tool.exitPlan', detailKind: DETAIL_KIND.plan },
  exit_plan_mode:  { group: GROUP.plan, icon: 'plan', label: '退出计划模式', labelKey: 'tool.exitPlan', detailKind: DETAIL_KIND.plan },
  update_plan:     { group: GROUP.plan, icon: 'plan', label: '执行计划', labelKey: 'tool.execPlan', detailKind: DETAIL_KIND.plan },
  schedule:        { group: GROUP.plan, icon: 'plan', label: '定时任务', labelKey: 'tool.schedule', detailKind: DETAIL_KIND.generic },

  // Todo / Task
  todowrite:       { group: GROUP.todo, icon: 'todo', label: '更新待办', labelKey: 'tool.updateTodo', detailKind: DETAIL_KIND.todo },
  todo_write:      { group: GROUP.todo, icon: 'todo', label: '更新待办', labelKey: 'tool.updateTodo', detailKind: DETAIL_KIND.todo },
  taskcreate:      { group: GROUP.todo, icon: 'todo', label: '创建任务', labelKey: 'tool.createTask', detailKind: DETAIL_KIND.todo },
  task_create:     { group: GROUP.todo, icon: 'todo', label: '创建任务', labelKey: 'tool.createTask', detailKind: DETAIL_KIND.todo },
  taskupdate:      { group: GROUP.todo, icon: 'todo', label: '更新任务', labelKey: 'tool.updateTask', detailKind: DETAIL_KIND.todo },
  task_update:     { group: GROUP.todo, icon: 'todo', label: '更新任务', labelKey: 'tool.updateTask', detailKind: DETAIL_KIND.todo },
  taskdelete:      { group: GROUP.todo, icon: 'todo', label: '删除任务', labelKey: 'tool.deleteTask', detailKind: DETAIL_KIND.todo },
  task_delete:     { group: GROUP.todo, icon: 'todo', label: '删除任务', labelKey: 'tool.deleteTask', detailKind: DETAIL_KIND.todo },
  tasklist:        { group: GROUP.todo, icon: 'todo', label: '任务列表', labelKey: 'tool.taskList', detailKind: DETAIL_KIND.todo },
  task_list:       { group: GROUP.todo, icon: 'todo', label: '任务列表', labelKey: 'tool.taskList', detailKind: DETAIL_KIND.todo },
  todo_list:       { group: GROUP.todo, icon: 'todo', label: '任务列表', labelKey: 'tool.taskList', detailKind: DETAIL_KIND.todo },
  update_steps:    { group: GROUP.todo, icon: 'todo', label: '更新步骤', labelKey: 'tool.updateSteps', detailKind: DETAIL_KIND.todo },
  acp_plan:        { group: GROUP.todo, icon: 'todo', label: '更新步骤', labelKey: 'tool.updateSteps', detailKind: DETAIL_KIND.todo },
  manage_task:     { group: GROUP.terminal, icon: 'terminal', label: '后台任务', labelKey: 'tool.backgroundTask', detailKind: DETAIL_KIND.generic },

  // Question
  ask_question:    { group: GROUP.question, icon: 'question', label: '询问用户', labelKey: 'tool.askUser', detailKind: DETAIL_KIND.question },
  askquestion:     { group: GROUP.question, icon: 'question', label: '询问用户', labelKey: 'tool.askUser', detailKind: DETAIL_KIND.question },
  ask_user_question: { group: GROUP.question, icon: 'question', label: '询问用户', labelKey: 'tool.askUser', detailKind: DETAIL_KIND.question },
  askuserquestion: { group: GROUP.question, icon: 'question', label: '询问用户', labelKey: 'tool.askUser', detailKind: DETAIL_KIND.question },

  // Plugin / Skill / MCP
  skill:           { group: GROUP.plugin, icon: 'plugin', label: '技能', labelKey: 'tool.skill', detailKind: DETAIL_KIND.generic },
  mcp_tool:        { group: GROUP.plugin, icon: 'plugin', label: '插件', labelKey: 'tool.plugin', detailKind: DETAIL_KIND.generic },
  mcp_tool_call:   { group: GROUP.plugin, icon: 'plugin', label: '插件', labelKey: 'tool.plugin', detailKind: DETAIL_KIND.generic },
  call_mcp_tool:   { group: GROUP.plugin, icon: 'plugin', label: '插件', labelKey: 'tool.plugin', detailKind: DETAIL_KIND.generic },
  list_resources:  { group: GROUP.plugin, icon: 'plugin', label: 'MCP 资源', labelKey: 'tool.mcpResource', detailKind: DETAIL_KIND.generic },
  read_resource:   { group: GROUP.plugin, icon: 'plugin', label: 'MCP 资源', labelKey: 'tool.mcpResource', detailKind: DETAIL_KIND.generic },

  // Change (Codex-specific: file_change, apply_patch)
  file_change:     { group: GROUP.change, icon: 'change', label: '文件变更', labelKey: 'tool.fileChange', detailKind: DETAIL_KIND.write },
  apply_patch:     { group: GROUP.change, icon: 'change', label: '代码变更', labelKey: 'tool.codeChange', detailKind: DETAIL_KIND.write },

  // Agent
  agent:           { group: GROUP.agent, icon: 'agent', label: '子代理', labelKey: 'tool.subAgent', detailKind: DETAIL_KIND.agent },
  task:            { group: GROUP.agent, icon: 'agent', label: '子代理', labelKey: 'tool.subAgent', detailKind: DETAIL_KIND.agent },
  multi_agent_v1:  { group: GROUP.agent, icon: 'agent', label: '子代理', labelKey: 'tool.subAgent', detailKind: DETAIL_KIND.agent },
  invoke_subagent: { group: GROUP.agent, icon: 'agent', label: '子代理', labelKey: 'tool.subAgent', detailKind: DETAIL_KIND.generic },
  define_subagent: { group: GROUP.agent, icon: 'agent', label: '定义子代理', labelKey: 'tool.defineSubAgent', detailKind: DETAIL_KIND.generic },
  manage_subagents: { group: GROUP.agent, icon: 'agent', label: '管理子代理', labelKey: 'tool.manageSubAgents', detailKind: DETAIL_KIND.generic },
  send_message:    { group: GROUP.agent, icon: 'agent', label: '代理消息', labelKey: 'tool.agentMessage', detailKind: DETAIL_KIND.generic },
  swarm:           { group: GROUP.agent, icon: 'agent', label: '协作集群', labelKey: 'tool.swarm', detailKind: DETAIL_KIND.generic },
  run_workflow:    { group: GROUP.agent, icon: 'agent', label: '运行工作流', labelKey: 'tool.runWorkflow', detailKind: DETAIL_KIND.generic },

  // Generic / Error
  tool:            { group: GROUP.other, icon: 'tool', label: '工具', labelKey: 'tool.generic', detailKind: DETAIL_KIND.generic },
  error:           { group: GROUP.other, icon: 'error', label: '错误', labelKey: 'tool.error', detailKind: DETAIL_KIND.generic },
}

const LEGACY_GENERIC_ACTIVITY_LABELS = new Set([
  'ran',
  'read',
  'edited',
  'thinking',
  'steps',
  'searching',
  'planning',
  'tool',
  'error',
  '插件',
])

export function isLegacyGenericActivityLabel(label) {
  return LEGACY_GENERIC_ACTIVITY_LABELS.has(String(label || '').trim().toLowerCase())
}

// ── Resolvers ─────────────────────────────────────────────────

/**
 * Resolve full tool metadata from a string or object.
 *
 * @param {string|{toolName?:string, rawType?:string, activityLabel?:string}} input
 * @returns {{ name: string, label: string, labelKey: string, icon: string, group: string, className: string, detailKind: string }}
 */
export function resolveToolMeta(input) {
  let toolName = ''
  let rawType = ''
  let activityLabel = ''

  if (typeof input === 'string') {
    toolName = input
  } else if (input && typeof input === 'object') {
    toolName = input.toolName || ''
    rawType = input.rawType || ''
    activityLabel = String(input.activityLabel || '').trim()
  }

  const overrideLabel = activityLabel && !isLegacyGenericActivityLabel(activityLabel) ? activityLabel : ''
  const name = normalizeToolName(toolName)
  const type = normalizeToolName(rawType)

  const orchIdentity = parseOrchestratorToolIdentity(input)
  if (orchIdentity.isOrchestrator) {
    return {
      name: orchIdentity.toolName || type || name,
      label: '会话编排',
      labelKey: 'orchestratorCard.badge',
      overrideLabel,
      icon: 'orchestrate',
      group: GROUP.agent,
      className: `tool-group-${GROUP.agent}`,
      detailKind: DETAIL_KIND.orchestrator,
    }
  }

  const subagentIdentity = parseSubagentToolIdentity(input)
  if (subagentIdentity.isSubagent) {
    const entry = TOOL_MAP[subagentIdentity.toolName] || TOOL_MAP[name] || TOOL_MAP.agent
    return {
      name: subagentIdentity.toolName || type || name,
      label: entry?.label || '子代理',
      labelKey: entry?.labelKey || 'tool.subAgent',
      overrideLabel,
      icon: 'agent',
      group: GROUP.agent,
      className: `tool-group-${GROUP.agent}`,
      detailKind: DETAIL_KIND.agent,
    }
  }

  // Codex: try rawType first (e.g. rawType='file_change' when toolName might differ)
  // CC: rawType may be empty — fall back to toolName
  const entry = TOOL_MAP[type] || TOOL_MAP[name] || (name.startsWith('mcp__') ? TOOL_MAP.mcp_tool : null)

  if (entry) {
    return {
      name: type || name,
      label: entry.label,
      labelKey: entry.labelKey || '',
      overrideLabel,
      icon: entry.icon,
      group: entry.group,
      className: `tool-group-${entry.group}`,
      detailKind: entry.detailKind,
    }
  }

  // Unknown — classify as 'other'
  // Check for ide_* prefix
  if (name.startsWith('ide_')) {
    return {
      name,
      label: name,
      labelKey: '',
      overrideLabel,
      icon: 'tool',
      group: GROUP.other,
      className: 'tool-group-other',
      detailKind: DETAIL_KIND.generic,
    }
  }

  return {
    name,
    label: name, // caller may override with raw name
    labelKey: name ? '' : 'tool.generic',
    overrideLabel,
    icon: 'tool',
    group: GROUP.other,
    className: 'tool-group-other',
    detailKind: DETAIL_KIND.generic,
  }
}

/**
 * Get semantic group only.
 * @param {string|object} input
 * @returns {string}
 */
export function resolveToolGroup(input) {
  return resolveToolMeta(input).group
}

/**
 * Get display label only.
 * @param {string|object} input
 * @returns {string}
 */
export function resolveToolLabel(input) {
  const meta = resolveToolMeta(input)
  return meta.label
}

/**
 * Get icon key only.
 * @param {string|object} input
 * @returns {string}
 */
export function resolveToolIconKey(input) {
  return resolveToolMeta(input).icon
}

export { GROUP, DETAIL_KIND }
