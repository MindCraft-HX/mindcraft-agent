<template>
  <div class="ga-panel">
    <!-- 外观与语言 -->
    <section class="ga-section">
      <div class="ga-section-title">{{ $t('settings.appearanceSection') }}</div>

      <div class="ga-block">
        <div class="ga-block-label">{{ $t('settings.themeColor') }}</div>
        <div class="ga-theme-grid">
          <button
            v-for="item in themeCards"
            :key="item.id"
            type="button"
            class="ga-theme-card"
            :class="{ active: themeStore.theme === item.id }"
            :data-testid="`theme-card-${item.id}`"
            @click="themeStore.setTheme(item.id)"
          >
            <div class="ga-theme-preview" :class="`ga-theme-preview--${item.id}`">
              <span class="ga-tp-sidebar"></span>
              <span class="ga-tp-canvas">
                <span class="ga-tp-line ga-tp-line--short"></span>
                <span class="ga-tp-bubble"></span>
                <span class="ga-tp-line"></span>
              </span>
            </div>
            <div class="ga-theme-footer">
              <span class="ga-theme-name">{{ $t(themeStore.themeLabelKey(item.id)) }}</span>
              <span v-if="themeStore.theme === item.id" class="ga-theme-check">✓</span>
            </div>
          </button>
        </div>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.interfaceLanguage') }}</div>
          <div class="ga-row-desc">{{ $t('settings.interfaceLanguageDesc') }}</div>
        </div>
        <div class="ga-segmented">
          <button
            v-for="lang in languageOptions"
            :key="lang.key"
            type="button"
            class="ga-seg-btn"
            :class="{ active: currentLocale === lang.key }"
            @click="switchLocale(lang.key)"
          >{{ lang.label }}</button>
        </div>
      </div>
    </section>

    <!-- 字号与代码排版 -->
    <section class="ga-section">
      <div class="ga-section-header">
        <div class="ga-section-title">{{ $t('settings.typographySection') }}</div>
        <button
          v-if="hasCustomTypography"
          type="button"
          class="ga-reset-link"
          @click="appPrefs.resetAppearanceDefaults()"
        >{{ $t('settings.restoreDefaultTypography') }}</button>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.chatFontSize') }}</div>
          <div class="ga-row-desc">{{ $t('settings.chatFontSizeDesc') }}</div>
        </div>
        <div class="ga-segmented">
          <button
            v-for="opt in chatFontOptions"
            :key="opt.size"
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.chatFontSize === opt.size }"
            :data-testid="`chat-font-${opt.size}`"
            @click="appPrefs.updatePreferences({ chatFontSize: opt.size })"
          >{{ $t(opt.labelKey) }} {{ opt.size }}px</button>
        </div>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.codeFontSize') }}</div>
          <div class="ga-row-desc">{{ $t('settings.codeFontSizeDesc', { size: appPrefs.resolvedCodeFontSize }) }}</div>
        </div>
        <div class="ga-segmented">
          <button
            v-for="mode in codeFontModes"
            :key="mode.value"
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.codeFontSizeMode === mode.value }"
            :data-testid="`code-font-${mode.value}`"
            @click="appPrefs.updatePreferences({ codeFontSizeMode: mode.value })"
          >{{ mode.isFollow ? $t('settings.codeFontFollow') : `${mode.value}px` }}</button>
        </div>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.codeFontFamily') }}</div>
          <div class="ga-row-desc">{{ $t('settings.codeFontFamilyDesc') }}</div>
        </div>
        <select
          class="ga-select"
          :value="appPrefs.codeFontFamily"
          data-testid="code-font-family-select"
          @change="appPrefs.updatePreferences({ codeFontFamily: $event.target.value })"
        >
          <option v-for="f in fontFamilyOptions" :key="f.id" :value="f.id">{{ $t(f.labelKey) }}</option>
        </select>
      </div>

      <!-- 实时排版预览块 -->
      <div class="ga-preview-card" data-testid="typography-live-preview">
        <div class="ga-preview-tag">{{ $t('settings.livePreview') }}</div>
        <div class="ga-preview-user">{{ $t('settings.previewUserPrompt') }}</div>
        <div class="ga-preview-assistant">
          <span>{{ $t('settings.previewAssistantText') }}</span>
          <code class="ga-preview-inline">useAppPreferences()</code>
        </div>
        <pre class="ga-preview-code"><code>function greet(agent = 'MindCraft') {
  return `Ready: ${agent} (${window.innerWidth}px)`
}</code></pre>
      </div>
    </section>

    <!-- 工具操作工作台 -->
    <section class="ga-section">
      <div class="ga-section-title">{{ $t('settings.toolDisplaySection') }}</div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.toolDisplayMode') }}</div>
          <div class="ga-row-desc">{{ $t('settings.toolDisplayModeDesc') }}</div>
        </div>
        <div class="ga-segmented">
          <button
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.toolDisplayMode === 'workbench' }"
            data-testid="tool-display-workbench"
            @click="appPrefs.updatePreferences({ toolDisplayMode: 'workbench' })"
          >{{ $t('settings.toolDisplayWorkbench') }}</button>
          <button
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.toolDisplayMode === 'classic' }"
            data-testid="tool-display-classic"
            @click="appPrefs.updatePreferences({ toolDisplayMode: 'classic' })"
          >{{ $t('settings.toolDisplayClassic') }}</button>
        </div>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.toolWorkbenchSortOrder') }}</div>
          <div class="ga-row-desc">{{ $t('settings.toolWorkbenchSortOrderDesc') }}</div>
        </div>
        <div class="ga-segmented">
          <button
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.toolWorkbenchSortOrder === 'desc' }"
            data-testid="tool-workbench-sort-desc"
            @click="appPrefs.updatePreferences({ toolWorkbenchSortOrder: 'desc' })"
          >{{ $t('settings.toolWorkbenchSortDesc') }}</button>
          <button
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.toolWorkbenchSortOrder === 'asc' }"
            data-testid="tool-workbench-sort-asc"
            @click="appPrefs.updatePreferences({ toolWorkbenchSortOrder: 'asc' })"
          >{{ $t('settings.toolWorkbenchSortAsc') }}</button>
        </div>
      </div>
    </section>

    <!-- 输入与系统行为 -->
    <section class="ga-section">
      <div class="ga-section-title">{{ $t('settings.interactionSection') }}</div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.sendShortcut') }}</div>
          <div class="ga-row-desc">{{ $t('settings.sendShortcutDesc') }}</div>
        </div>
        <div class="ga-segmented">
          <button
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.sendShortcut === 'enter' }"
            data-testid="send-shortcut-enter"
            @click="appPrefs.updatePreferences({ sendShortcut: 'enter' })"
          >{{ $t('settings.sendByEnter') }}</button>
          <button
            type="button"
            class="ga-seg-btn"
            :class="{ active: appPrefs.sendShortcut === 'ctrlEnter' }"
            data-testid="send-shortcut-ctrl-enter"
            @click="appPrefs.updatePreferences({ sendShortcut: 'ctrlEnter' })"
          >{{ isMac ? $t('settings.sendByCmdEnter') : $t('settings.sendByCtrlEnter') }}</button>
        </div>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.selectionCopy') }}</div>
          <div class="ga-row-desc">{{ $t('settings.selectionCopyDesc') }}</div>
        </div>
        <button
          type="button"
          class="ga-toggle"
          :class="{ active: appPrefs.selectionCopyEnabled }"
          role="switch"
          :aria-checked="appPrefs.selectionCopyEnabled ? 'true' : 'false'"
          data-testid="selection-copy-toggle"
          @click="appPrefs.updatePreferences({ selectionCopyEnabled: !appPrefs.selectionCopyEnabled })"
        >
          <span class="ga-toggle-knob"></span>
        </button>
      </div>

      <div class="ga-row">
        <div class="ga-row-info">
          <div class="ga-row-label">{{ $t('settings.autoStartOnBoot') }}</div>
          <div class="ga-row-desc">{{ $t('settings.autoStartOnBootDesc') }}</div>
        </div>
        <button
          type="button"
          class="ga-toggle"
          :class="{ active: autoStartEnabled }"
          role="switch"
          :aria-checked="autoStartEnabled ? 'true' : 'false'"
          data-testid="auto-start-toggle"
          @click="toggleAutoStart"
        >
          <span class="ga-toggle-knob"></span>
        </button>
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '../../../stores/appTheme.js'
import { useAppPreferencesStore } from '../../../stores/useAppPreferencesStore.js'
import { DEFAULT_APP_PREFERENCES } from '../../../settings/appPreferences.mjs'

defineProps({
  embedded: { type: Boolean, default: false },
})

const { locale } = useI18n()
const themeStore = useThemeStore()
const appPrefs = useAppPreferencesStore()

const isMac = typeof window !== 'undefined' && Boolean(window.electronAPI?.isMac)
const autoStartEnabled = ref(false)

const themeCards = [
  { id: 'dark' },
  { id: 'light' },
  { id: 'blue' },
  { id: 'brown' },
]

const languageOptions = [
  { key: 'zh', label: '简体中文' },
  { key: 'en', label: 'English' },
]

const chatFontOptions = [
  { size: 12, labelKey: 'settings.fontCompact' },
  { size: 13, labelKey: 'settings.fontStandard' },
  { size: 14, labelKey: 'settings.fontComfortable' },
  { size: 15, labelKey: 'settings.fontLarge' },
  { size: 16, labelKey: 'settings.fontExtraLarge' },
]

const codeFontModes = [
  { value: 'follow', isFollow: true },
  { value: '11', isFollow: false },
  { value: '12', isFollow: false },
  { value: '13', isFollow: false },
  { value: '14', isFollow: false },
  { value: '15', isFollow: false },
]

const fontFamilyOptions = [
  { id: 'default', labelKey: 'settings.codeFontDefault' },
  { id: 'cascadia', labelKey: 'settings.codeFontCascadia' },
  { id: 'jetbrains', labelKey: 'settings.codeFontJetbrains' },
  { id: 'fira', labelKey: 'settings.codeFontFira' },
  { id: 'consolas', labelKey: 'settings.codeFontConsolas' },
]

const currentLocale = computed(() => (locale.value === 'en' ? 'en' : 'zh'))

const hasCustomTypography = computed(() =>
  appPrefs.chatFontSize !== DEFAULT_APP_PREFERENCES.chatFontSize
  || appPrefs.codeFontSizeMode !== DEFAULT_APP_PREFERENCES.codeFontSizeMode
  || appPrefs.codeFontFamily !== DEFAULT_APP_PREFERENCES.codeFontFamily,
)

function switchLocale(nextLocale) {
  if (nextLocale !== 'zh' && nextLocale !== 'en') return
  locale.value = nextLocale
  try { window.electronAPI?.saveLocale?.(nextLocale) } catch (_) {}
  try { localStorage.setItem('mindcraft_locale', JSON.stringify({ locale: nextLocale })) } catch (_) {}
}

async function loadAutoStart() {
  try {
    const enabled = await window.electronAPI?.getLoginItemSettings?.()
    autoStartEnabled.value = Boolean(enabled)
  } catch (_) {}
}

async function toggleAutoStart() {
  const next = !autoStartEnabled.value
  autoStartEnabled.value = next
  try {
    const res = await window.electronAPI?.setLoginItemSettings?.(next)
    if (res !== undefined) autoStartEnabled.value = Boolean(res)
  } catch (_) {
    autoStartEnabled.value = !next
  }
}

function openSettings() {
  void appPrefs.hydrateFromMain()
  void loadAutoStart()
}

onMounted(() => {
  openSettings()
})

defineExpose({ openSettings })
</script>

<style lang="scss" scoped>
@use '../styles/settings-page' as sp;

.ga-panel {
  padding: 20px 28px 28px;
  color: var(--cc-text);
}

.ga-section {
  padding-bottom: 20px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--cc-border-light);
  &:last-child {
    border-bottom: none;
    margin-bottom: 0;
    padding-bottom: 0;
  }
}

.ga-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.ga-section-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--cc-text-dim);
  margin-bottom: 12px;
}
.ga-section-header .ga-section-title {
  margin-bottom: 0;
}

.ga-reset-link {
  border: none;
  background: none;
  color: var(--cc-primary);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  &:hover {
    background: var(--cc-bg-hover);
  }
}

.ga-block {
  margin-bottom: 14px;
}
.ga-block-label {
  font-size: 13px;
  color: var(--cc-text);
  margin-bottom: 8px;
}

.ga-theme-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.ga-theme-card {
  display: flex;
  flex-direction: column;
  padding: 8px;
  border-radius: 10px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  cursor: pointer;
  transition: border-color 0.14s, background 0.14s, box-shadow 0.14s;
  text-align: left;
  &:hover {
    border-color: var(--cc-border-focus);
  }
  &.active {
    border-color: var(--cc-primary);
    box-shadow: 0 0 0 1px var(--cc-primary);
    background: var(--cc-primary-bg);
  }
}

.ga-theme-preview {
  height: 48px;
  border-radius: 6px;
  overflow: hidden;
  display: flex;
  border: 1px solid var(--cc-border-light);
  margin-bottom: 7px;
}
.ga-tp-sidebar {
  width: 22%;
  height: 100%;
}
.ga-tp-canvas {
  flex: 1;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.ga-tp-line {
  height: 5px;
  width: 72%;
  border-radius: 3px;
  opacity: 0.45;
}
.ga-tp-line--short {
  width: 45%;
}
.ga-tp-bubble {
  align-self: flex-end;
  width: 52%;
  height: 10px;
  border-radius: 4px;
}

.ga-theme-preview--dark {
  .ga-tp-sidebar { background: #111318; }
  .ga-tp-canvas { background: #1b1e24; }
  .ga-tp-line { background: #9ca3af; }
  .ga-tp-bubble { background: #c6613f; }
}
.ga-theme-preview--light {
  .ga-tp-sidebar { background: #ebe8e2; }
  .ga-tp-canvas { background: #faf9f6; }
  .ga-tp-line { background: #64748b; }
  .ga-tp-bubble { background: #c6613f; }
}
.ga-theme-preview--blue {
  .ga-tp-sidebar { background: #0d1829; }
  .ga-tp-canvas { background: #132238; }
  .ga-tp-line { background: #93c5fd; }
  .ga-tp-bubble { background: #3b82f6; }
}
.ga-theme-preview--brown {
  .ga-tp-sidebar { background: #211a15; }
  .ga-tp-canvas { background: #2c231d; }
  .ga-tp-line { background: #d6c3b3; }
  .ga-tp-bubble { background: #d4845a; }
}

.ga-theme-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 500;
}
.ga-theme-check {
  color: var(--cc-primary);
  font-weight: 700;
}

.ga-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 0;
}
.ga-row-info {
  min-width: 0;
  flex: 1;
}
.ga-row-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--cc-text);
}
.ga-row-desc {
  font-size: 12px;
  color: var(--cc-text-dim);
  margin-top: 2px;
  line-height: 1.45;
}

.ga-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--cc-bg-deep, var(--cc-panel-bg));
  border: 1px solid var(--cc-border);
  flex-shrink: 0;
}
.ga-seg-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
  &:hover {
    color: var(--cc-text);
  }
  &.active {
    background: var(--cc-bg-elevated);
    color: var(--cc-primary);
    border-color: var(--cc-border);
    font-weight: 600;
  }
}

.ga-select {
  @include sp.control-select;
  min-width: 210px;
}

.ga-toggle {
  position: relative;
  width: 38px;
  height: 21px;
  padding: 0;
  border: none;
  border-radius: 11px;
  background: var(--cc-border-strong, var(--cc-border));
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.18s;
  &.active {
    background: var(--cc-primary);
  }
}
.ga-toggle-knob {
  position: absolute;
  top: 2.5px;
  left: 2.5px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.18s;
}
.ga-toggle.active .ga-toggle-knob {
  transform: translateX(17px);
}

.ga-preview-card {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ga-preview-tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--cc-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.ga-preview-user {
  align-self: flex-end;
  padding: 6px 11px;
  border-radius: 10px 10px 3px 10px;
  background: var(--cc-user-bg);
  color: var(--cc-user-text);
  font-size: var(--mc-chat-font-size, 13px);
  line-height: 1.5;
}
.ga-preview-assistant {
  color: var(--cc-assistant-text, var(--cc-text));
  font-size: var(--mc-chat-font-size, 13px);
  line-height: 1.6;
}
.ga-preview-inline {
  margin-left: 4px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cc-assistant-inline-code-bg, var(--cc-bg-elevated));
  color: var(--cc-assistant-inline-code-text, var(--cc-primary));
  font-size: var(--mc-code-font-size, 12px);
  font-family: var(--mc-code-font-family, monospace);
}
.ga-preview-code {
  margin: 0;
  padding: 9px 12px;
  border-radius: 7px;
  background: var(--cc-assistant-code-bg, var(--cc-bg-elevated));
  border: 1px solid var(--cc-assistant-code-border, var(--cc-border));
  color: var(--cc-hljs-text, var(--cc-text));
  font-size: var(--mc-code-font-size, 12px);
  font-family: var(--mc-code-font-family, monospace);
  line-height: 1.55;
  overflow-x: auto;
}
</style>
