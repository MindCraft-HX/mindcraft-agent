'use strict'

/**
 * 各家 CLI 会话共用的“完全无活动”默认看门狗时长。
 * 只统一默认值；ACP / CLI 各自定义什么算活动、如何重置，以及权限等待如何暂停。
 */
const DEFAULT_TURN_IDLE_TIMEOUT_MS = 10 * 60 * 1000

/** 非正数/非数字使用默认；provider 自己的 prompt/transport 参数仍可另行约定 0 的含义。 */
function normalizeTurnIdleTimeoutMs(value, fallback = DEFAULT_TURN_IDLE_TIMEOUT_MS) {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

module.exports = {
  DEFAULT_TURN_IDLE_TIMEOUT_MS,
  normalizeTurnIdleTimeoutMs,
}
