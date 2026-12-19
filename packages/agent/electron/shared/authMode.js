'use strict'

/**
 * 鉴权方式（“账号登录” / “API Key 渠道”）未设置时的默认值解析。
 *
 * 默认值由调用方按自己的产品声明传入（shared 不存 provider 名字）：
 *   Antigravity 传 'apiKey'，WorkBuddy 传 'account'（2026-12-19 决定）。
 * 无存储选择时只在内存里解析、不落盘；只有用户显式切换才写入并记住。
 * 已有存储值优先（由调用方先判断）。
 */
const DEFAULT_AUTH_MODE = 'apiKey'

function resolveAuthModeDefault(defaultMode = DEFAULT_AUTH_MODE) {
  return String(defaultMode || '').trim() === 'account' ? 'account' : 'apiKey'
}

module.exports = { DEFAULT_AUTH_MODE, resolveAuthModeDefault }
