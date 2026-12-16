export const DEFAULT_ANTIGRAVITY_PROXY_URL = 'https://api.mindcraft.com.cn/antigravity'
export const DEFAULT_AI_STUDIO_URL = 'https://generativelanguage.googleapis.com'

export function detectAntigravityAuthMethod(config = {}) {
  return String(config.baseUrl || '').replace(/\/+$/, '') === DEFAULT_AI_STUDIO_URL
    ? 'aistudio'
    : 'proxy'
}

export function buildAntigravityConfigPatch(form = {}) {
  const patch = {
    baseUrl: String(form.baseUrl || '').trim(),
    model: String(form.model || '').trim(),
    thoughtLevel: String(form.thoughtLevel || '').trim(),
    runMode: ['default', 'accept-edits', 'plan'].includes(form.runMode) ? form.runMode : 'default',
    noProxy: form.noProxy !== false,
  }
  const apiKey = String(form.apiKey || '').trim()
  // 空输入表示保留已保存 key；公共读取只有 hasApiKey，不回传明文。
  if (apiKey) patch.apiKey = apiKey
  return patch
}

export function antigravityLoginBadge(status = {}) {
  if (status.loggedIn === true || status.status === 'logged_in') {
    return { className: 'ok', key: 'agent.antigravityLoginLoggedIn' }
  }
  if (status.status === 'cli_not_found') {
    return { className: 'err', key: 'agent.antigravityLoginCliNotFound' }
  }
  if (status.status === 'error') {
    return { className: 'err', key: 'agent.antigravityLoginCheckFailed' }
  }
  return { className: 'warn', key: 'agent.antigravityLoginLoggedOut' }
}
