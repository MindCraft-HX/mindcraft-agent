import { createI18n } from 'vue-i18n'
import zhCN from './locales/zh-CN.json'
import en from './locales/en.json'

function detectLocale() {
  // 1. 检查用户持久化偏好 (localStorage)
  try {
    const stored = JSON.parse(localStorage.getItem('mindcraft_locale') || 'null')
    if (stored?.locale === 'zh' || stored?.locale === 'en') return stored.locale
  } catch (_) {}
  // 2. 跟随系统语言
  const navLang = (navigator.language || '').toLowerCase()
  return navLang.startsWith('zh') ? 'zh' : 'en'
}

export const i18n = createI18n({
  legacy: false,
  locale: detectLocale(),
  fallbackLocale: 'zh',
  messages: { zh: zhCN, en },
  missingWarn: false,
  fallbackWarn: false,
})

// dev HMR：新增文案写入 locale JSON 后，热更新组件时 i18n 仍持有启动时的旧 messages，
// 会直接显示原始 key（如 agent.loginLogout）。接受 locale JSON 热更新并替换 messages。
if (import.meta.hot) {
  const applyLocaleMessages = (locale, mod) => {
    const messages = mod?.default ?? mod
    if (messages && typeof messages === 'object') {
      try { i18n.global.setLocaleMessage(locale, messages) } catch (_) {}
    }
  }
  import.meta.hot.accept('./locales/zh-CN.json', mod => applyLocaleMessages('zh', mod))
  import.meta.hot.accept('./locales/en.json', mod => applyLocaleMessages('en', mod))
}
