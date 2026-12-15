'use strict';

/** ACP 与 JSON-RPC 的共享常量。具体 agent 的扩展值由调用方按 initialize 结果处理。 */
const ACP_PROTOCOL_VERSION = 1;

const ACP_METHODS = Object.freeze({
  INITIALIZE: 'initialize',
  AUTHENTICATE: 'authenticate',
  SESSION_NEW: 'session/new',
  SESSION_LOAD: 'session/load',
  SESSION_LIST: 'session/list',
  SESSION_PROMPT: 'session/prompt',
  SESSION_CANCEL: 'session/cancel',
  SESSION_UPDATE: 'session/update',
  SESSION_REQUEST_PERMISSION: 'session/request_permission',
  SESSION_SET_MODE: 'session/set_mode',
  SESSION_SET_MODEL: 'session/set_model',
  SESSION_SET_CONFIG_OPTION: 'session/set_config_option',
});

const SESSION_UPDATE_TYPES = Object.freeze({
  AVAILABLE_COMMANDS_UPDATE: 'available_commands_update',
  USAGE_UPDATE: 'usage_update',
  SESSION_INFO_UPDATE: 'session_info_update',
  CURRENT_MODE_UPDATE: 'current_mode_update',
  CONFIG_OPTION_UPDATE: 'config_option_update',
  AGENT_MESSAGE_CHUNK: 'agent_message_chunk',
  AGENT_THOUGHT_CHUNK: 'agent_thought_chunk',
  TOOL_CALL: 'tool_call',
  TOOL_CALL_UPDATE: 'tool_call_update',
  USER_MESSAGE_CHUNK: 'user_message_chunk',
});

const SESSION_UPDATE_TYPE_LIST = Object.freeze(Object.values(SESSION_UPDATE_TYPES));

const TOOL_KINDS = Object.freeze({
  READ: 'read',
  EDIT: 'edit',
  DELETE: 'delete',
  MOVE: 'move',
  SEARCH: 'search',
  EXECUTE: 'execute',
  THINK: 'think',
  FETCH: 'fetch',
  SWITCH_MODE: 'switch_mode',
  OTHER: 'other',
});

const TOOL_STATUSES = Object.freeze({
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
  FAILED: 'failed',
});

const STOP_REASONS = Object.freeze({
  END_TURN: 'end_turn',
  MAX_TOKENS: 'max_tokens',
  MAX_TURN_REQUESTS: 'max_turn_requests',
  REFUSAL: 'refusal',
  CANCELLED: 'cancelled',
});

const PERMISSION_OPTION_KINDS = Object.freeze({
  ALLOW_ONCE: 'allow_once',
  ALLOW_ALWAYS: 'allow_always',
  REJECT_ONCE: 'reject_once',
  REJECT_ALWAYS: 'reject_always',
});

const PERMISSION_OUTCOMES = Object.freeze({
  SELECTED: 'selected',
  CANCELLED: 'cancelled',
});

const JSON_RPC_ERROR_CODES = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  AUTHENTICATION_REQUIRED: -32000,
  SESSION_NOT_FOUND: -32002,
});

module.exports = {
  ACP_PROTOCOL_VERSION,
  ACP_METHODS,
  SESSION_UPDATE_TYPES,
  SESSION_UPDATE_TYPE_LIST,
  TOOL_KINDS,
  TOOL_STATUSES,
  STOP_REASONS,
  PERMISSION_OPTION_KINDS,
  PERMISSION_OUTCOMES,
  JSON_RPC_ERROR_CODES,
};
