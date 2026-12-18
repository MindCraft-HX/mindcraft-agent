'use strict'

/**
 * 鉴权方式（“账号登录” / “API Key 渠道”）未设置时的默认值。Antigravity 与 WorkBuddy 的主进程
 * 解析处共用这一个常量，两家的默认值不会各自漂移。
 *
 * 用户决定（2026-12-18）：第一次默认 API Key 模式，之后记住上次的；只有用户在设置页点过
 * “账号登录”才写入并记住 account。此前“什么都没配”会被自动写成 account，全新环境于是显示
 * “登录后可选”（ui-contract 3.2）。
 */
const DEFAULT_AUTH_MODE = 'apiKey'

module.exports = { DEFAULT_AUTH_MODE }
