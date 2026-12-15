/**
 * Dependency-free protocol constants.
 *
 * Kept separate from agentProtocol.mjs so the renderer registry can consume
 * protocol domains while the protocol validators consume the registry without
 * forming an ESM initialization cycle.
 */
export const PROTOCOL_VERSION = 1

/** @enum {string} */
export const AgentDomain = {
  TURN_STARTED: 'agent.turn.started',
  STREAM_ACTIVITY: 'agent.stream.activity',
  TURN_TERMINAL: 'agent.turn.terminal',
  RUN_DONE: 'agent.run.done',
  METRICS_UPDATED: 'agent.metrics.updated',
  BINDING_UPDATED: 'agent.binding.updated',
  ERROR: 'agent.error',
}

/** @enum {string} */
export const TerminalKind = {
  COMPLETED: 'completed',
  FAILED: 'failed',
  ABORTED: 'aborted',
  INTERRUPTED: 'interrupted',
}

/** @enum {string} */
export const AgentCommand = {
  RUN_START: 'agent.run.start',
  RUN_ABORT: 'agent.run.abort',
  PERMISSION_RESOLVE: 'agent.permission.resolve',
  SESSION_LIST: 'agent.session.list',
  SESSION_RESUME: 'agent.session.resume',
  SESSION_RENAME: 'agent.session.rename',
  SESSION_DELETE: 'agent.session.delete',
  METRICS_QUERY: 'agent.metrics.query',
}
