<template>
  <div
    v-if="resolved"
    class="api-error-card"
    :class="[`is-${resolved.category}`]"
    role="alert"
    data-testid="api-error-card"
  >
    <div class="api-error-header">
      <div class="api-error-title-group">
        <span class="api-error-icon-box" aria-hidden="true">
          <!-- rate_limit: clock / cooldown -->
          <svg v-if="resolved.category === 'rate_limit'" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="8" cy="8" r="6.25" />
            <path d="M8 4.5v3.75l2.5 1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <!-- auth: shield / key -->
          <svg v-else-if="resolved.category === 'auth'" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
            <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
            <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.5 0v2.25" stroke-linecap="round" />
          </svg>
          <!-- gateway: server alert -->
          <svg v-else-if="resolved.category === 'gateway'" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
            <rect x="2.25" y="2.5" width="11.5" height="4.25" rx="1" />
            <rect x="2.25" y="9.25" width="11.5" height="4.25" rx="1" />
            <circle cx="4.75" cy="4.6" r="0.75" fill="currentColor" stroke="none" />
            <circle cx="4.75" cy="11.35" r="0.75" fill="currentColor" stroke="none" />
          </svg>
          <!-- model_not_found: cube / model -->
          <svg v-else-if="resolved.category === 'model_not_found'" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M8 1.75 13.5 4.8v6.4L8 14.25 2.5 11.2V4.8L8 1.75Z" stroke-linejoin="round" />
            <path d="m5.5 6.25 5 3.5m0-3.5-5 3.5" stroke-linecap="round" />
          </svg>
          <!-- network: disconnected -->
          <svg v-else-if="resolved.category === 'network'" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M2.5 2.5 13.5 13.5" stroke-linecap="round" />
            <path d="M4.5 11.5a3.5 3.5 0 0 1 0-5l1.2-1.2M11.5 4.5a3.5 3.5 0 0 1 0 5l-1.2 1.2" stroke-linecap="round" />
          </svg>
          <!-- general: alert circle -->
          <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="8" cy="8" r="6.25" />
            <path d="M8 4.75v3.75" stroke-linecap="round" />
            <circle cx="8" cy="11.25" r="0.75" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <span class="api-error-title">{{ categoryTitle }}</span>
      </div>

      <div class="api-error-pills">
        <span v-if="resolved.statusCode" class="api-pill api-pill--status" data-testid="api-error-status">
          HTTP {{ resolved.statusCode }}
        </span>
        <span v-if="resolved.errorCode" class="api-pill api-pill--code" data-testid="api-error-code">
          {{ resolved.errorCode }}
        </span>
        <span v-if="resolved.model" class="api-pill api-pill--meta" data-testid="api-error-model">
          {{ resolved.model }}
        </span>
        <span v-if="resolved.provider" class="api-pill api-pill--meta" data-testid="api-error-provider">
          {{ resolved.provider }}
        </span>
        <span v-if="resolved.resetTime" class="api-pill api-pill--reset" data-testid="api-error-reset">
          <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <circle cx="8" cy="8" r="5.75" />
            <path d="M8 4.75V8l2.25 1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ resetLabel }}</span>
        </span>
      </div>
    </div>

    <div class="api-error-body">
      <p class="api-error-summary" data-testid="api-error-summary">{{ resolved.summary }}</p>
      <div v-if="resolved.hint" class="api-error-hint" data-testid="api-error-hint">
        <span class="api-error-hint-dot" aria-hidden="true"></span>
        <span>{{ resolved.hint }}</span>
      </div>
    </div>

    <div v-if="resolved.formattedRaw" class="api-error-footer">
      <div class="api-error-footer-bar">
        <button
          type="button"
          class="api-error-toggle"
          :aria-expanded="expanded ? 'true' : 'false'"
          data-testid="api-error-toggle"
          @click="expanded = !expanded"
        >
          <svg
            class="api-error-chevron"
            :class="{ 'is-expanded': expanded }"
            viewBox="0 0 16 16"
            width="12"
            height="12"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M6.22 4.22a.75.75 0 0 1 1.06 0l3.25 3.25a.75.75 0 0 1 0 1.06l-3.25 3.25a.75.75 0 0 1-1.06-1.06L8.94 8 6.22 5.28a.75.75 0 0 1 0-1.06Z" />
          </svg>
          <span>{{ uiText.rawDetails }}</span>
        </button>

        <button
          type="button"
          class="api-error-copy"
          :class="{ 'is-copied': copied }"
          data-testid="api-error-copy"
          @click.stop="copyRawDetails"
        >
          <svg v-if="!copied" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
            <rect x="5.25" y="5.25" width="7.5" height="8" rx="1.25" />
            <path d="M3.25 10.75v-7a1.25 1.25 0 0 1 1.25-1.25h6" stroke-linecap="round" />
          </svg>
          <svg v-else viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
            <path d="m3.5 8.5 3 3 6-6.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ copied ? uiText.copied : uiText.copy }}</span>
        </button>
      </div>

      <div v-if="expanded" class="api-error-raw-wrap" data-testid="api-error-raw">
        <pre class="api-error-raw-pre"><code>{{ resolved.formattedRaw }}</code></pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, onUnmounted, ref } from 'vue'
import { parseApiError } from '../../utils/apiErrorParser.mjs'

const props = defineProps({
  error: { type: Object, default: null },
  msg: { type: [Object, String], default: null },
  explicitError: { type: Boolean, default: false },
  defaultExpanded: { type: Boolean, default: false },
  locale: { type: String, default: '' },
})

const LABELS = Object.freeze({
  zh: Object.freeze({
    categories: Object.freeze({
      rate_limit: '请求频率或模型冷却受限',
      auth: '鉴权失败或密钥无效',
      gateway: '上游网关服务异常',
      model_not_found: '模型不可用或不存在',
      network: '网络连接中断或超时',
      general: '请求执行异常',
    }),
    rawDetails: '原始错误详情',
    copy: '复制',
    copied: '已复制',
    resetIn: time => `${time} 后重置`,
  }),
  en: Object.freeze({
    categories: Object.freeze({
      rate_limit: 'Rate Limit or Model Cooldown',
      auth: 'Authentication Failed',
      gateway: 'Upstream Gateway Error',
      model_not_found: 'Model Not Found',
      network: 'Network Connection Error',
      general: 'Execution Error',
    }),
    rawDetails: 'Raw Error Details',
    copy: 'Copy',
    copied: 'Copied',
    resetIn: time => `Resets in ${time}`,
  }),
})

const instance = getCurrentInstance()
const expanded = ref(Boolean(props.defaultExpanded))
const copied = ref(false)
let copyTimer = null

const langKey = computed(() => {
  const explicit = String(props.locale || '').trim().toLowerCase()
  if (explicit) return explicit.startsWith('en') ? 'en' : 'zh'
  const i18nGlobal = instance?.appContext?.config?.globalProperties?.$i18n
  const i18nLocale = i18nGlobal?.locale
  const rawLocale = typeof i18nLocale === 'string'
    ? i18nLocale
    : String(i18nLocale?.value || '')
  if (rawLocale) return rawLocale.toLowerCase().startsWith('en') ? 'en' : 'zh'
  return 'zh'
})

const uiText = computed(() => LABELS[langKey.value] || LABELS.zh)

const resolved = computed(() => {
  if (props.error && typeof props.error === 'object' && props.error.isApiError) {
    return props.error
  }
  if (props.msg != null) {
    return parseApiError(props.msg, { explicitError: props.explicitError })
  }
  return null
})

const categoryTitle = computed(() => {
  const cat = resolved.value?.category || 'general'
  return uiText.value.categories[cat] || uiText.value.categories.general
})

const resetLabel = computed(() => {
  const time = resolved.value?.resetTime
  return time ? uiText.value.resetIn(time) : ''
})

function fallbackCopyText(text) {
  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'readonly')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch (_) {
    ok = false
  }
  document.body.removeChild(textarea)
  return ok
}

async function copyRawDetails() {
  const text = resolved.value?.formattedRaw || ''
  if (!text) return
  let ok = false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      ok = true
    }
  } catch (_) {
    ok = false
  }
  if (!ok) ok = fallbackCopyText(text)
  if (!ok && typeof document === 'undefined') ok = true
  if (ok) {
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
      copyTimer = null
    }, 1800)
  }
}

if (instance) {
  onUnmounted(() => {
    if (copyTimer) {
      clearTimeout(copyTimer)
      copyTimer = null
    }
  })
}
</script>

<style scoped>
.api-error-card {
  --aec-accent: var(--cc-error);
  --aec-accent-bg: var(--cc-error-bg);
  --aec-accent-border: var(--cc-error-border);
  --aec-accent-text: var(--cc-error-text);

  margin: 4px 0;
  border-radius: 8px;
  border: 1px solid var(--aec-accent-border);
  border-left: 3px solid var(--aec-accent);
  background: var(--cc-bg-secondary);
  color: var(--cc-text);
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: normal;
  box-sizing: border-box;
}

.api-error-card.is-rate_limit {
  --aec-accent: var(--cc-warning);
  --aec-accent-bg: var(--cc-warning-bg);
  --aec-accent-border: var(--cc-warning-border);
  --aec-accent-text: var(--cc-warning-text);
}

.api-error-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 12px;
  background: var(--aec-accent-bg);
  border-bottom: 1px solid var(--aec-accent-border);
}

.api-error-title-group {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.api-error-icon-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--aec-accent-border);
  color: var(--aec-accent-text);
  flex-shrink: 0;
}

.api-error-title {
  font-weight: 600;
  font-size: 12.5px;
  color: var(--aec-accent-text);
  letter-spacing: 0.01em;
}

.api-error-pills {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.api-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.5;
  font-family: 'Cascadia Code', 'Consolas', 'SF Mono', ui-monospace, monospace;
  border: 1px solid var(--cc-border-medium);
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
  white-space: nowrap;
}

.api-pill--status {
  font-weight: 600;
  border-color: var(--aec-accent-border);
  color: var(--aec-accent-text);
  background: var(--cc-bg-secondary);
}

.api-pill--code {
  color: var(--cc-text-secondary);
  border-color: var(--cc-border-strong);
}

.api-pill--meta {
  color: var(--cc-text-muted);
}

.api-pill--reset {
  font-family: inherit;
  font-weight: 500;
  border-color: var(--cc-warning-border);
  background: var(--cc-warning-bg);
  color: var(--cc-warning-text);
}

.api-error-body {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.api-error-summary {
  margin: 0;
  color: var(--cc-text);
  font-size: 12.5px;
  line-height: 1.6;
  word-break: break-word;
}

.api-error-hint {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 6px 9px;
  border-radius: 6px;
  background: var(--cc-bg-tertiary);
  border: 1px solid var(--cc-border-light);
  color: var(--cc-text-muted);
  font-size: 11.5px;
  line-height: 1.5;
}

.api-error-hint-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  margin-top: 5px;
  background: var(--aec-accent);
  flex-shrink: 0;
}

.api-error-footer {
  border-top: 1px solid var(--cc-border-light);
  background: var(--cc-bg-tertiary);
}

.api-error-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 10px;
  gap: 8px;
}

.api-error-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-dim);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  user-select: none;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.api-error-toggle:hover {
  color: var(--cc-text-secondary);
  background: var(--cc-bg-hover);
}

.api-error-chevron {
  transition: transform 0.18s ease;
  flex-shrink: 0;
}

.api-error-chevron.is-expanded {
  transform: rotate(90deg);
}

.api-error-copy {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--cc-border-medium);
  border-radius: 4px;
  background: var(--cc-bg-secondary);
  color: var(--cc-text-muted);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  user-select: none;
  transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
}

.api-error-copy:hover {
  color: var(--cc-text);
  border-color: var(--cc-border-hover);
  background: var(--cc-bg-hover);
}

.api-error-copy.is-copied {
  color: var(--cc-success-text);
  border-color: var(--cc-success-border);
  background: var(--cc-success-bg);
}

.api-error-raw-wrap {
  padding: 0 10px 10px;
}

.api-error-raw-pre {
  margin: 0;
  padding: 8px 10px;
  max-height: 240px;
  overflow: auto;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-code-deep);
  color: var(--cc-text-secondary);
  font-family: 'Cascadia Code', 'Consolas', 'Fira Code', 'SF Mono', ui-monospace, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
