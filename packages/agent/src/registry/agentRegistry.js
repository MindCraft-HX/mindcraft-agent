/**
 * Agent 注册表 — 纯数据定义
 *
 * 此文件不包含任何 Vue 导入，可被 router、test、preload 等任意模块安全引用。
 * 组件引用在 agentRegistryComponents.js 中单独管理。
 *
 * 2026-06-24：扩展为 Agent 接入契约，新增 kind / runtime / protocol / capabilities。
 */

import { AgentDomain } from '../components/agentCommon/runtime/agentProtocolConstants.mjs'

export const AGENT_DEFINITIONS = [
  {
    key: 'claudeCode',
    name: 'Claude Code',
    kind: 'coding-agent',
    iconClass: 'mindcraft-flow-win-iconfont icon-mindcraft-claude1',
    iconStyle: { color: '#D97757' },
    description: 'Anthropic 出品的编程智能体，支持代码编写、调试和重构',
    descriptionKey: 'agent.claudeDesc',
    routeAlias: 'claudeCode',
    transport: 'sdk',
    sessionKeyPrefix: 'session-',
    settings: { keyNamespace: 'claude', importExportOrder: 1 },
    orchestration: {
      shortName: 'Claude',
      canJump: true,
      defaultRunMode: 'edit_automatically',
      activeProject: { api: 'claudeOrchestratorNoteActiveProject' },
      ensureSession: { api: 'onClaudeOrchestrateEnsureSession' },
      activeRuns: { api: 'claudeGetActiveRuns' },
      deleteSession: { api: 'claudeDeleteSessionFile', argument: 'filePath', requiresFilePath: true },
    },

    runtime: {
      location: 'local',
      provider: 'claude',
      defaultTransport: 'ipc',
    },

    capabilities: {
      projectWorkspace: true,
      tools: true,
      fileRead: true,
      fileWrite: true,
      shell: true,
      images: true,
      webSearch: false,
      approvals: false,
      remote: false,
      resumable: true,
      longRunning: false,
    },

    protocol: {
      commandVersion: 1,
      eventVersion: 1,
      domains: [
        AgentDomain.TURN_STARTED,
        AgentDomain.STREAM_ACTIVITY,
        AgentDomain.TURN_TERMINAL,
        AgentDomain.RUN_DONE,
        AgentDomain.METRICS_UPDATED,
        AgentDomain.BINDING_UPDATED,
        AgentDomain.ERROR,
      ],
    },
  },
  {
    key: 'codex',
    name: 'GPT Codex',
    kind: 'coding-agent',
    iconClass: 'icon iconfont icon-ChatGPT',
    iconStyle: { fontSize: '18px', color: '#74AA9C' },
    description: 'OpenAI 编程智能体，支持多种语言代码生成和调试',
    descriptionKey: 'agent.codexDesc',
    routeAlias: 'codex',
    transport: 'stream-json',
    sessionKeyPrefix: 'codex-session-',
    settings: { keyNamespace: 'codex', importExportOrder: 0 },
    orchestration: {
      shortName: 'CodeX',
      canJump: false,
      defaultRunMode: null,
      activeProject: { api: 'codexOrchestratorNoteActiveProject' },
      ensureSession: { api: 'onCodexOrchestrateEnsureSession' },
      activeRuns: { api: 'codexGetActiveRuns' },
      deleteSession: { api: 'codexDeleteSessionFile', argument: 'filePath', requiresFilePath: true },
    },

    runtime: {
      location: 'local',
      provider: 'codex',
      defaultTransport: 'ipc',
    },

    capabilities: {
      projectWorkspace: true,
      tools: true,
      fileRead: true,
      fileWrite: true,
      shell: true,
      images: true,
      webSearch: true,
      approvals: false,
      remote: false,
      resumable: true,
      longRunning: false,
    },

    protocol: {
      commandVersion: 1,
      eventVersion: 1,
      domains: [
        AgentDomain.TURN_STARTED,
        AgentDomain.STREAM_ACTIVITY,
        AgentDomain.TURN_TERMINAL,
        AgentDomain.RUN_DONE,
        AgentDomain.METRICS_UPDATED,
        AgentDomain.BINDING_UPDATED,
        AgentDomain.ERROR,
      ],
    },
  },
  {
    key: 'antigravity',
    name: 'Antigravity',
    kind: 'coding-agent',
    iconClass: 'agent-icon-antigravity',
    iconStyle: { fontSize: '18px' },
    description: 'Google Antigravity 编程智能体，通过 ACP 支持流式对话、工具、图片与会话续聊',
    descriptionKey: 'agent.antigravityDesc',
    routeAlias: 'antigravity',
    transport: 'acp',
    sessionKeyPrefix: 'antigravity-session-',
    settings: { keyNamespace: 'antigravity', importExportOrder: 3 },
    orchestration: {
      shortName: 'Antigravity',
      canJump: true,
      defaultRunMode: 'auto',
      activeProject: false,
      ensureSession: { api: 'onAntigravityOrchestrateEnsureSession' },
      activeRuns: { api: 'antigravityAgentActiveRuns' },
      deleteSession: { api: 'antigravityDeleteSession', argument: 'filePath', requiresFilePath: true },
    },

    runtime: {
      location: 'local',
      provider: 'antigravity',
      defaultTransport: 'ipc',
    },

    capabilities: {
      projectWorkspace: true,
      tools: true,
      fileRead: true,
      fileWrite: true,
      shell: true,
      images: true,
      webSearch: false,
      approvals: true,
      remote: false,
      resumable: true,
      longRunning: false,
    },

    protocol: {
      commandVersion: 1,
      eventVersion: 1,
      domains: [
        AgentDomain.TURN_STARTED,
        AgentDomain.STREAM_ACTIVITY,
        AgentDomain.TURN_TERMINAL,
        AgentDomain.RUN_DONE,
        AgentDomain.METRICS_UPDATED,
        AgentDomain.BINDING_UPDATED,
        AgentDomain.ERROR,
      ],
    },
  },
  {
    key: 'codeBuddy',
    // 2026-12-15 品牌更名：用户可见名称 CodeBuddy → WorkBuddy（腾讯把 CodeBuddy 产品品牌升级为
    // WorkBuddy）。key / provider / routeAlias / descriptionKey 等内部标识保持不变——
    // 官方 CLI 仍叫 codebuddy，改名需要对不上 CLI 或做数据迁移。
    name: 'WorkBuddy',
    kind: 'coding-agent',
    // 图片型品牌图标（WorkBuddy 官方 logo）：类定义在同目录 agentIcons.css，由渲染端的
    // agentRegistryComponents.js 引入——本文件是纯数据，Node 下的测试会直接 import，不能引 CSS。
    // 盒子 1em × 1em，尺寸只由 fontSize 决定；图片自带颜色，所以不给 color。
    iconClass: 'agent-icon-workbuddy',
    iconStyle: { fontSize: '18px' },
    description: '腾讯 WorkBuddy 编程智能体（原 CodeBuddy），官方云端模型含免费额度，支持自备渠道',
    descriptionKey: 'agent.codeBuddyDesc',
    routeAlias: 'codeBuddy',
    transport: 'stream-json',
    sessionKeyPrefix: 'codebuddy-session-',
    settings: { keyNamespace: 'codebuddy', importExportOrder: 2, extendedImportSummary: true },
    orchestration: {
      shortName: 'WorkBuddy',
      canJump: false,
      defaultRunMode: null,
      // H18：保持既有行为，WorkBuddy 不错误登记到 Claude/Codex 项目路由。
      activeProject: false,
      ensureSession: { api: 'onCodebuddyOrchestrateEnsureSession' },
      activeRuns: { api: 'codebuddyGetActiveRuns' },
      deleteSession: { api: 'codebuddyDeleteSession', argument: 'session', requiresFilePath: false },
    },

    runtime: {
      location: 'local',
      provider: 'codebuddy',
      defaultTransport: 'ipc',
    },

    capabilities: {
      projectWorkspace: true,
      tools: true,
      fileRead: true,
      fileWrite: true,
      shell: true,
      images: true,
      webSearch: false,
      approvals: false,
      remote: false,
      resumable: true,
      longRunning: false,
    },

    protocol: {
      commandVersion: 1,
      eventVersion: 1,
      domains: [
        AgentDomain.TURN_STARTED,
        AgentDomain.STREAM_ACTIVITY,
        AgentDomain.TURN_TERMINAL,
        AgentDomain.RUN_DONE,
        AgentDomain.METRICS_UPDATED,
        AgentDomain.BINDING_UPDATED,
        AgentDomain.ERROR,
      ],
    },
  },
]

/** Map<agentKey, definition> — O(1) 查找 */
export const agentRegistryMap = new Map(
  AGENT_DEFINITIONS.map((a) => [a.key, a])
)

/**
 * 按 key 获取 Agent 定义
 * @param {string} key
 * @returns {object|undefined}
 */
export function getAgent(key) {
  return agentRegistryMap.get(key)
}

/**
 * 获取所有已注册的 Agent key 列表
 * @returns {string[]}
 */
export function getAgentKeys() {
  return AGENT_DEFINITIONS.map((a) => a.key)
}

export function getRegisteredProviders() {
  return AGENT_DEFINITIONS.map((definition) => definition.runtime.provider)
}

/**
 * Register an additional renderer provider at runtime.
 * Production built-ins remain one declarative entry above; T3 and embedders use
 * this same path to prove that downstream capabilities need no platform edit.
 */
export function registerAgentDefinition(definition) {
  if (definition && (agentRegistryMap.has(definition.key)
    || AGENT_DEFINITIONS.some((item) => item.runtime?.provider === definition.runtime?.provider))) {
    throw new Error(`agent ${definition.key || '(unknown)'} or its provider is already registered`)
  }
  const { valid, errors } = validateAgentDefinition(definition, { allowNewProvider: true })
  if (!valid) throw new TypeError(`invalid agent definition: ${errors.join('; ')}`)
  AGENT_DEFINITIONS.push(definition)
  agentRegistryMap.set(definition.key, definition)
  return definition
}

// ── 契约验证（2026-06-24 新增） ──

const REQUIRED_TOP_FIELDS = ['key', 'name', 'kind', 'runtime', 'capabilities', 'protocol']
const VALID_KINDS = new Set(['coding-agent', 'chat-agent', 'custom-agent'])
const VALID_LOCATIONS = new Set(['local', 'remote'])
const VALID_PROVIDERS = { has: (provider) => getRegisteredProviders().includes(provider) }
const VALID_TRANSPORTS = new Set(['ipc', 'websocket', 'http'])
const VALID_AGENT_TRANSPORTS = new Set(['sdk', 'stream-json', 'acp'])
const REQUIRED_RUNTIME_FIELDS = ['location', 'provider', 'defaultTransport']
const REQUIRED_CAPABILITY_KEYS = [
  'projectWorkspace', 'tools', 'fileRead', 'fileWrite',
  'shell', 'images', 'webSearch', 'approvals',
  'remote', 'resumable', 'longRunning',
]

/**
 * 验证单个 Agent 定义的完整性
 * @param {object} def
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateAgentDefinition(def, { allowNewProvider = false } = {}) {
  const errors = []

  if (!def || typeof def !== 'object') {
    return { valid: false, errors: ['definition must be a non-null object'] }
  }

  for (const field of REQUIRED_TOP_FIELDS) {
    if (!(field in def)) {
      errors.push(`missing required field: ${field}`)
    }
  }

  if (def.key && typeof def.key !== 'string') {
    errors.push('key must be a string')
  }

  if (def.kind && !VALID_KINDS.has(def.kind)) {
    errors.push(`kind must be one of ${[...VALID_KINDS].join(', ')}, got "${def.kind}"`)
  }

  if (def.transport && !VALID_AGENT_TRANSPORTS.has(def.transport)) {
    errors.push(`transport must be one of ${[...VALID_AGENT_TRANSPORTS].join(', ')}, got "${def.transport}"`)
  }

  if (def.runtime) {
    for (const field of REQUIRED_RUNTIME_FIELDS) {
      if (!(field in def.runtime)) {
        errors.push(`runtime.${field} is required`)
      }
    }
    if (def.runtime.location && !VALID_LOCATIONS.has(def.runtime.location)) {
      errors.push(`runtime.location must be one of ${[...VALID_LOCATIONS].join(', ')}, got "${def.runtime.location}"`)
    }
    if (def.runtime.provider && !VALID_PROVIDERS.has(def.runtime.provider)
      && !(allowNewProvider && typeof def.runtime.provider === 'string')) {
      errors.push(`runtime.provider must be a registered provider, got "${def.runtime.provider}"`)
    }
    if (def.runtime.defaultTransport && !VALID_TRANSPORTS.has(def.runtime.defaultTransport)) {
      errors.push(`runtime.defaultTransport must be one of ${[...VALID_TRANSPORTS].join(', ')}, got "${def.runtime.defaultTransport}"`)
    }
  }

  if (def.capabilities && typeof def.capabilities !== 'object') {
    errors.push('capabilities must be an object')
  } else if (def.capabilities) {
    for (const key of REQUIRED_CAPABILITY_KEYS) {
      if (!(key in def.capabilities)) {
        errors.push(`capabilities.${key} is required`)
      } else if (typeof def.capabilities[key] !== 'boolean') {
        errors.push(`capabilities.${key} must be a boolean`)
      }
    }
  }

  if (def.protocol) {
    if (typeof def.protocol.commandVersion !== 'number') {
      errors.push('protocol.commandVersion must be a number')
    }
    if (typeof def.protocol.eventVersion !== 'number') {
      errors.push('protocol.eventVersion must be a number')
    }
    if (!Array.isArray(def.protocol.domains)) {
      errors.push('protocol.domains must be an array')
    } else {
      const validDomains = new Set(Object.values(AgentDomain))
      for (const d of def.protocol.domains) {
        if (!validDomains.has(d)) {
          errors.push(`protocol.domains contains unknown domain: "${d}"`)
        }
      }
    }
  }

  return { valid: errors.length === 0, errors }
}

/**
 * 批量验证所有注册的 Agent 定义
 * @returns {{ valid: boolean, errors: {key: string, errors: string[]}[] }}
 */
export function validateAllAgentDefinitions() {
  const results = []
  for (const def of AGENT_DEFINITIONS) {
    const { valid, errors } = validateAgentDefinition(def)
    if (!valid) {
      results.push({ key: def.key || '(unknown)', errors })
    }
  }
  return { valid: results.length === 0, errors: results }
}
