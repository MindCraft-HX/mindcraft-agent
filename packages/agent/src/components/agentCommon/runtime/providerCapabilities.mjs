import { AGENT_DEFINITIONS, getAgent, getRegisteredProviders } from '../../../registry/agentRegistry.js'

export function isRegisteredProvider(provider) {
  return getRegisteredProviders().includes(provider)
}

export function getAgentByProvider(provider) {
  return AGENT_DEFINITIONS.find((definition) => definition.runtime?.provider === provider) || null
}

export function getProviderShortName(provider) {
  return getAgentByProvider(provider)?.orchestration?.shortName || provider || ''
}

export function canJumpToProvider(provider) {
  return getAgentByProvider(provider)?.orchestration?.canJump === true
}

export function getProviderRunMode(provider) {
  return getAgentByProvider(provider)?.orchestration?.defaultRunMode || null
}

export function getActiveProjectApi(agentKey) {
  const declaration = getAgent(agentKey)?.orchestration?.activeProject
  return declaration && typeof declaration.api === 'string' ? declaration.api : null
}

export function getOrchestrateEnsureSessionApi(agentKey) {
  const declaration = getAgent(agentKey)?.orchestration?.ensureSession
  return declaration && typeof declaration.api === 'string' ? declaration.api : null
}

export function getActiveRunsApi(agentKey) {
  const declaration = getAgent(agentKey)?.orchestration?.activeRuns
  return declaration && typeof declaration.api === 'string' ? declaration.api : null
}

/**
 * Build the provider-specific delete call without knowing any provider id.
 * Returns null when the declaration is absent or a required transcript path is
 * not materialized yet. The panel still unregisters the orchestration row in
 * that case, preserving the existing lifecycle.
 */
export function buildProviderSessionDeleteCall(row) {
  const definition = getAgentByProvider(row?.provider)
  const declaration = definition?.orchestration?.deleteSession
  if (!declaration?.api) return null
  if (declaration.requiresFilePath && !row.filePath) return null

  if (declaration.argument === 'session') {
    const prefix = definition.sessionKeyPrefix || ''
    const chatKey = String(row.chatKey || '')
    return {
      api: declaration.api,
      args: [{
        chatKey: row.chatKey,
        cliSessionId: row.cliSessionId || (prefix && chatKey.startsWith(prefix)
          ? chatKey.slice(prefix.length)
          : chatKey),
        filePath: row.filePath,
      }],
    }
  }

  return { api: declaration.api, args: [row.filePath] }
}

export function getImportExportDefinitions() {
  return AGENT_DEFINITIONS
    .filter((definition) => definition.settings?.keyNamespace)
    .slice()
    .sort((left, right) => (left.settings.importExportOrder ?? 0) - (right.settings.importExportOrder ?? 0))
}
