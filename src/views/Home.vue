<template>
  <div class="home-page" :class="themeClass">
    <div class="home-hero">
      <div class="hero-main">
        <h1 class="hero-title">{{ $t('home.welcome') }}</h1>
        <p class="hero-subtitle">{{ $t('home.subtitle') }}</p>
      </div>
      <div class="hero-actions">
        <!-- 运行态状态胶囊：静态翠绿圆点（红线：不新增无限循环动画），点击直达项目工作区 -->
        <button
          v-if="runningSessionCount > 0"
          type="button"
          class="hero-running-pill"
          data-testid="home-running-sessions"
          @click="openAgentHub"
        >
          <span class="hero-running-dot" aria-hidden="true"></span>
          <span>{{ $t('home.sessionsRunningBadge', { n: runningSessionCount }) }}</span>
        </button>
        <!-- 快捷入口：回到项目工作区，并联动打开项目启动面板 -->
        <button
          type="button"
          class="hero-new-project"
          data-testid="home-quick-new-project"
          @click="quickNewProject"
        >
          <span class="hero-new-project-plus" aria-hidden="true">+</span>
          <span>{{ $t('home.quickNewProject') }}</span>
        </button>
      </div>
    </div>

    <!-- 四大板块 Bento 网格：每格 = home-card + home-card-<slot>（project / doc / chat / browser）。
         后续多模态 Studio 等新板块以 home-card-<slot> 追加一格，列模板在 .home-cards 单点扩展，
         既有板块无需改动；窄屏自动折为两列。 -->
    <div class="home-cards">
      <!-- 开始项目对话 -->
      <div class="home-card home-card-project" data-testid="home-card-project" @click="openAgentHub">
        <div class="card-head">
          <div class="card-icon-wrap">
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="11 8 5 16 11 24"/>
              <polyline points="21 8 27 16 21 24"/>
            </svg>
          </div>
          <span class="card-title">{{ $t('home.startProject') }}</span>
        </div>

        <div class="card-body">
          <template v-if="projectLoading">
            <div class="card-skeleton">
              <div class="skeleton-line" style="width:75%"></div>
              <div class="skeleton-line" style="width:55%"></div>
              <div class="skeleton-line" style="width:65%"></div>
            </div>
          </template>
          <template v-else-if="recentProject.hasRecent">
            <div class="project-list">
              <div
                v-for="proj in recentProject.projects.slice(0, 4)"
                :key="`${proj.agentType}:${proj.projectId}:${proj.chatId || proj.sessionId || proj.chatName}`"
                class="project-entry"
                @click.stop="openProjectEntry(proj)"
              >
                <span class="badge" :style="{ background: proj.agentColor }">
                  {{ proj.agentName }}
                </span>
                <span class="project-entry-name">{{ proj.projectName }}</span>
                <span class="project-entry-meta" v-if="proj.chatName">
                  {{ proj.chatName }} · {{ formatTime(proj.updatedAt) }}
                </span>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="empty-state">
              <div class="empty-icon">
                <svg width="36" height="36" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M18 8v12"/>
                  <path d="M12 20l6-6 6 6"/>
                  <path d="M12 26h12"/>
                </svg>
              </div>
              <p class="empty-text">{{ $t('home.noRecentProjects') }}</p>
              <p class="empty-hint">{{ $t('home.clickToStart') }}</p>
            </div>
          </template>
        </div>

        <div class="card-foot">
          <span class="card-action">{{ $t('home.enterProject') }}</span>
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <polyline points="6 3 12 9 6 15"/>
          </svg>
        </div>
      </div>

      <!-- 浏览文档 -->
      <div class="home-card home-card-doc" data-testid="home-card-doc" @click="openDocBrowser">
        <div class="card-head">
          <div class="card-icon-wrap">
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 4H8.5a2.5 2.5 0 0 0-2.5 2.5v19a2.5 2.5 0 0 0 2.5 2.5h15a2.5 2.5 0 0 0 2.5-2.5V12l-6-8z"/>
              <polyline points="18 4 18 12 26 12"/>
            </svg>
          </div>
          <span class="card-title">{{ $t('home.browseDocs') }}</span>
        </div>

        <div class="card-body">
          <template v-if="docsLoading">
            <div class="card-skeleton">
              <div class="skeleton-line" style="width:75%"></div>
              <div class="skeleton-line" style="width:55%"></div>
              <div class="skeleton-line" style="width:65%"></div>
            </div>
          </template>
          <template v-else-if="recentDocs.length">
            <div class="doc-list">
              <div
                v-for="doc in recentDocs.slice(0, 3)"
                :key="doc.filePath"
                class="doc-entry"
                @click.stop="openRecentDoc(doc)"
              >
                <span class="doc-ext-badge">{{ doc.ext || 'file' }}</span>
                <div class="doc-info">
                  <span class="doc-name">{{ doc.name || $t('home.unnamedFile') }}</span>
                  <span class="doc-path">{{ dirPath(doc.filePath) }}</span>
                </div>
                <span class="doc-time">{{ formatTime(doc.openedAt) }}</span>
              </div>
            </div>
          </template>
          <template v-else>
            <!-- 文档模块真实支持的格式（与文档查看器一致，不再展示未支持的 Office 徽章） -->
            <div class="format-row">
              <span class="fmt-badge">MD</span>
              <span class="fmt-badge">CODE</span>
              <span class="fmt-badge">PNG · SVG</span>
              <span class="fmt-badge">PDF</span>
            </div>
            <p class="feature-text">{{ $t('home.openLocalFolder') }}</p>
          </template>
        </div>

        <div class="card-foot">
          <span class="card-action">{{ $t('home.browseDocs') }}</span>
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <polyline points="6 3 12 9 6 15"/>
          </svg>
        </div>
      </div>

      <!-- 开始对话 -->
      <div class="home-card home-card-chat" data-testid="home-card-chat">
        <div class="card-head" @click="openChatHome">
          <div class="card-icon-wrap">
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 6h16a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H11l-6 5V10a4 4 0 0 1 4-4z"/>
            </svg>
          </div>
          <span class="card-title">{{ $t('home.startChat') }}</span>
        </div>

        <div class="card-body">
          <template v-if="recentChatsLoading">
            <div class="card-skeleton">
              <div class="skeleton-line" style="width:72%"></div>
              <div class="skeleton-line" style="width:58%"></div>
              <div class="skeleton-line" style="width:66%"></div>
            </div>
          </template>
          <template v-else-if="recentChats.length">
            <div class="project-list">
              <div
                v-for="chat in recentChats.slice(0, 4)"
                :key="chat.id"
                class="project-entry"
                @click.stop="openChat(chat)"
              >
                <span class="project-entry-name">{{ chat.title || $t('home.newChat') }}</span>
                <span class="project-entry-meta">{{ formatTime(chat.updatedAt) }}</span>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="feature-text">{{ $t('home.noProjectChat') }}</div>
            <div class="feature-text feature-text-sub">{{ $t('home.reuseApi') }}</div>
          </template>
        </div>

        <div class="card-foot" @click="openChatHome">
          <span class="card-action">{{ $t('home.enterChat') }}</span>
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <polyline points="6 3 12 9 6 15"/>
          </svg>
        </div>
      </div>

      <!-- 内置浏览器（第四板块）：头部 / 空白处 / 底栏打开浏览器，单条直达对应地址 -->
      <div
        class="home-card home-card-browser"
        data-testid="home-card-browser"
        @click="openBrowserHome"
      >
        <div class="card-head">
          <div class="card-icon-wrap">
            <!-- 地球线性图标，与 Main.vue 侧栏浏览器图标同一风格 -->
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="16" cy="16" r="11.2"/>
              <path d="M4.8 16h22.4"/>
              <path d="M16 4.8c2.6 2.6 4 7.1 4 11.2s-1.4 8.6-4 11.2c-2.6-2.6-4-7.1-4-11.2s1.4-8.6 4-11.2z"/>
            </svg>
          </div>
          <span class="card-title">{{ $t('home.browseWeb') }}</span>
        </div>

        <div class="card-body">
          <template v-if="browserLoading">
            <div class="card-skeleton">
              <div class="skeleton-line" style="width:75%"></div>
              <div class="skeleton-line" style="width:58%"></div>
              <div class="skeleton-line" style="width:66%"></div>
            </div>
          </template>
          <template v-else-if="recentBrowserItems.length">
            <div class="browser-list">
              <div
                v-for="item in recentBrowserItems"
                :key="`${item.isOpenTab ? 'tab' : 'history'}:${item.url}`"
                class="browser-entry"
                :title="item.url"
                @click.stop="openBrowserUrl(item)"
              >
                <span class="browser-host-badge" :class="{ 'is-local': item.isLocal }">{{ item.hostLabel }}</span>
                <span class="browser-entry-title">{{ item.displayTitle }}</span>
                <span class="browser-entry-status" :class="{ 'is-open': item.isOpenTab }">
                  {{ item.isOpenTab ? $t('home.browserTabOpen') : item.statusText }}
                </span>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="format-row">
              <span class="fmt-badge">LOCALHOST</span>
              <span class="fmt-badge">DOCS</span>
              <span class="fmt-badge">WEB</span>
            </div>
            <p class="feature-text">{{ $t('home.browserEmptyHint') }}</p>
          </template>
        </div>

        <div class="card-foot">
          <span class="card-action">{{ $t('home.enterBrowser') }}</span>
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <polyline points="6 3 12 9 6 15"/>
          </svg>
        </div>
      </div>
    </div>

    <!-- 用量统计 -->
    <div class="home-stats">
      <div class="stats-header">
        <h2 class="stats-title">{{ $t('home.stats') }}</h2>
        <div class="stats-controls">
          <div class="trend-toggle">
            <button :class="{ active: trendDays === 1 }" @click="setTrendDays(1)">{{ $t('home.today') }}</button>
            <button :class="{ active: trendDays === 7 }" @click="setTrendDays(7)">{{ $t('home.days7') }}</button>
            <button :class="{ active: trendDays === 30 }" @click="setTrendDays(30)">{{ $t('home.days30') }}</button>
          </div>
          <!-- 图层开关：含缓存 | 仅输入/输出（关闭缓存后 Y 轴缩放到真实输入 + 输出量级） -->
          <div
            class="trend-toggle trend-toggle--compact"
            role="group"
            :aria-label="$t('home.chartWithCache')"
            data-testid="home-chart-cache-toggle"
          >
            <button :class="{ active: includeCache }" :aria-pressed="includeCache" @click="includeCache = true">{{ $t('home.chartWithCache') }}</button>
            <button :class="{ active: !includeCache }" :aria-pressed="!includeCache" @click="includeCache = false">{{ $t('home.chartInputOutputOnly') }}</button>
          </div>
          <!-- 单位切换器：万/亿 | K/M/B（auto 时跟随当前语言高亮，点击后显式持久化） -->
          <div
            class="trend-toggle trend-toggle--compact"
            role="group"
            :aria-label="$t('home.unitWanYi')"
            data-testid="home-token-unit-toggle"
          >
            <button :class="{ active: activeUnitSystem === 'cjk' }" :aria-pressed="activeUnitSystem === 'cjk'" @click="setUnitPreference('cjk')">{{ $t('home.unitWanYi') }}</button>
            <button :class="{ active: activeUnitSystem === 'intl' }" :aria-pressed="activeUnitSystem === 'intl'" @click="setUnitPreference('intl')">{{ $t('home.unitKMB') }}</button>
          </div>
        </div>
      </div>

      <div class="stats-body">
        <div v-if="summaryLoading" class="stats-today-skeleton">
          <div class="stats-stat-skeleton">
            <div class="skeleton-line skeleton-label"></div>
            <div class="skeleton-line skeleton-value"></div>
          </div>
          <div class="stats-stat-skeleton">
            <div class="skeleton-line skeleton-label"></div>
            <div class="skeleton-line skeleton-value"></div>
          </div>
          <div class="stats-stat-skeleton">
            <div class="skeleton-line skeleton-label"></div>
            <div class="skeleton-line skeleton-value"></div>
          </div>
        </div>
        <div v-else class="stats-today">
          <!-- 左侧汇总与图表当前周期联动：今天取今日汇总，7 / 30 天对趋势各天累加 -->
          <div class="stats-period-label">{{ periodTitle }}</div>

          <!-- 总消耗主指标 + 缓存占比（仅有缓存读取时展示） -->
          <div class="stat-item stat-item-total" :title="formatExactTokens(periodSummary.totalTokens)">
            <span class="stat-label">{{ $t('home.totalTokens') }}</span>
            <div class="stat-total-row">
              <span class="stat-value stat-value-total" data-testid="home-total-tokens">{{ formatTokens(periodSummary.totalTokens) }}</span>
              <span
                v-if="showCacheShare"
                class="cache-share-pill"
                data-testid="home-cache-share"
              >{{ $t('home.cacheHitRate', { rate: periodSummary.cacheSharePercent }) }}</span>
            </div>
          </div>

          <div class="stat-detail-row">
            <div class="stat-item" :title="formatExactTokens(periodSummary.inputTokens)">
              <span class="stat-label">{{ $t('home.input') }}</span>
              <span class="stat-value">{{ formatTokens(periodSummary.inputTokens) }}</span>
            </div>
            <div class="stat-item" :title="formatExactTokens(periodSummary.outputTokens)">
              <span class="stat-label">{{ $t('home.output') }}</span>
              <span class="stat-value">{{ formatTokens(periodSummary.outputTokens) }}</span>
            </div>
            <div class="stat-item" :title="formatExactTokens(periodSummary.cacheReadTokens)">
              <span class="stat-label">{{ $t('home.cache') }}</span>
              <span class="stat-value">{{ formatTokens(periodSummary.cacheReadTokens) }}</span>
            </div>
          </div>

          <p v-if="showTodayFootnote" class="stats-today-footnote">
            {{ $t('home.todayFootnote', { value: formatTokens(periodSummary.todayTotal) }) }}
          </p>
        </div>
        <div class="stats-chart">
          <div v-if="trendLoading" class="chart-skeleton">
            <div class="skeleton-line chart-line-lg"></div>
            <div class="skeleton-line chart-line-md"></div>
            <div class="skeleton-line chart-line-lg"></div>
            <div class="skeleton-line chart-line-sm"></div>
          </div>
          <TokenChart
            v-else-if="trendData.length"
            :data="trendData"
            :unit-system="activeUnitSystem"
            :include-cache="includeCache"
          />
          <div v-else class="chart-empty">{{ $t('home.noTrendData') }}</div>
        </div>
      </div>
    </div>

    <div class="home-footer" data-testid="home-footer">
      <div class="footer-left"></div>
      <div class="footer-right">
        <span class="footer-version" data-testid="home-app-version">v{{ appVersion || '…' }}</span>

        <!-- 检查状态反馈提示（与设置页共享同一套状态机） -->
        <span
          v-if="updateState === 'not-available' && isDevMode"
          class="footer-dev-mode"
          :title="$t('settings.devModeUpdateHint')"
          data-testid="home-update-status"
        >{{ $t('settings.devMode') }}</span>
        <span
          v-else-if="updateState === 'not-available' && manualCheckFeedback === 'up-to-date'"
          class="footer-status-ok"
          data-testid="home-update-status"
        >{{ homeUpToDateLabel }}</span>
        <span
          v-else-if="updateState === 'available'"
          class="footer-new-version"
          :title="releaseNotes"
          data-testid="home-update-status"
        >{{ $t('settings.appUpdateAvailable', { version: newVersion }) }}</span>
        <span
          v-else-if="updateState === 'error'"
          class="footer-status-err"
          :title="errorMessage || $t('settings.appUpdateFailed')"
          data-testid="home-update-status"
        >{{ $t('settings.appUpdateFailed') }}</span>

        <!-- idle / not-available（含开发/测试构建）：始终保留检查应用更新入口 -->
        <button
          v-if="updateState === 'idle' || updateState === 'not-available'"
          type="button"
          class="footer-update-btn"
          data-testid="home-check-update-btn"
          @click="checkForUpdate"
        >
          {{ $t('settings.checkAppUpdate') }}
        </button>

        <!-- checking：带 spinner 的禁用按钮 -->
        <button
          v-else-if="updateState === 'checking'"
          type="button"
          class="footer-update-btn"
          data-testid="home-check-update-btn"
          disabled
        >
          <span class="footer-spinner"></span>{{ $t('settings.checking') }}
        </button>

        <!-- available：下载按钮 -->
        <button
          v-else-if="updateState === 'available'"
          type="button"
          class="footer-update-btn footer-download-btn"
          data-testid="home-check-update-btn"
          @click="handleDownloadUpdate"
        >
          {{ $t('settings.downloadUpdate') }}
        </button>

        <!-- downloading：紧凑进度条 -->
        <div v-else-if="updateState === 'downloading'" class="footer-progress">
          <div class="footer-progress-bar">
            <div
              class="footer-progress-fill"
              :class="{ 'footer-progress-indeterminate': downloadProgress === 0 }"
              :style="{ width: downloadProgress > 0 ? Math.round(downloadProgress) + '%' : '30%' }"
            ></div>
          </div>
          <span class="footer-progress-text">
            {{ downloadProgress > 0 ? Math.round(downloadProgress) + '%' : $t('settings.downloading') }}
          </span>
        </div>

        <!-- downloaded：重启安装按钮 -->
        <button
          v-else-if="updateState === 'downloaded'"
          type="button"
          class="footer-update-btn footer-install-btn"
          data-testid="home-check-update-btn"
          @click="handleInstallUpdate"
        >
          {{ $t('settings.restartToInstall') }}
        </button>

        <!-- error：可重试 -->
        <button
          v-else-if="updateState === 'error'"
          type="button"
          class="footer-update-btn footer-error-btn"
          :title="errorMessage || $t('settings.appUpdateFailed')"
          data-testid="home-check-update-btn"
          @click="checkForUpdate"
        >
          {{ $t('common.retry') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, inject, onMounted, onUnmounted, onActivated, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { useClaudeThemeStore, useAppUpdater, formatUpdateCheckTime } from '@mindcraft/agent'
import { useHomeData, formatTime } from '@/components/Home/useHomeData.js'
import {
  computeHomePeriodSummary,
  formatExactTokens,
  formatTokenCount,
  resolveTokenUnitSystem,
} from '@/components/Home/tokenUnitFormat.mjs'
import { createIntentDispatcher } from '@/workbench/navigationIntent.mjs'
import { getNavigationCoordinator } from '@/workbench/navigationCoordinatorInstance.mjs'
import { isWorkbenchUiEnabled } from '@/workbench/workbenchFeatureFlag.mjs'

const TokenChart = defineAsyncComponent(() => import('@/components/Home/TokenChart.vue'))

// 首页入口统一走 typed navigation intent（设计 4.4），共享导航协调器
// （sidebar origin），不直接操作路由/写 localStorage
const dispatchNavIntent = createIntentDispatcher({
  adapter: getNavigationCoordinator(),
  source: 'home',
  origin: 'sidebar',
})

const openAgentHub = () => dispatchNavIntent({ type: 'focus-agent' })
// beside 分屏打开（边界7）：文档/对话模块在右栏分屏出现，agent 恒在左栏；
// 模块已在布局时 reveal（与侧栏入口同一语义，legacy 路由忽略 target 零变化）
const openDocBrowser = () => dispatchNavIntent({ type: 'open-document', resourceId: 'legacy://document-viewer', target: 'beside' })
const openChatHome = () => dispatchNavIntent({ type: 'focus-chat', target: 'beside' })
// 内置浏览器（第四板块）：同窗分屏打开，与 Main.vue 侧栏「浏览器」入口同一 intent
const openBrowserHome = () => dispatchNavIntent({ type: 'open-preview', target: 'beside' })
function openBrowserUrl(item) {
  if (!item?.url) {
    openBrowserHome()
    return
  }
  dispatchNavIntent({ type: 'open-preview', url: item.url, target: 'beside' })
}
const claudeTheme = useClaudeThemeStore()
const themeClass = computed(() => `cc-theme-${claudeTheme.theme}`)

const {
  recentProject,
  recentDocs,
  recentBrowserItems,
  browserLoading,
  summaryStats,
  trendData,
  trendDays,
  setTrendDays,
  projectLoading,
  docsLoading,
  statsLoading,
  trendLoading,
} = useHomeData()

// 顶栏运行态：Main.vue provide 的实时运行会话数（未 provide 时静默降级为不展示）
const codehubRunningCount = inject('codehubRunningCount', null)
const runningSessionCount = computed(() => {
  const raw = codehubRunningCount && typeof codehubRunningCount === 'object'
    ? codehubRunningCount.value
    : codehubRunningCount
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
})

// 「+ 打开 / 新建项目」：先回到项目工作区，再联动打开项目启动面板
// （面板由 CodeHub 监听 mindcraft-open-project-picker 事件打开；60ms 等工作区挂载）
function quickNewProject() {
  openAgentHub()
  setTimeout(() => {
    window.dispatchEvent(new CustomEvent('mindcraft-open-project-picker'))
  }, 60)
}

// 最近对话会话
const recentChats = ref([])
const recentChatsLoading = ref(true)
let hasLoadedRecentChats = false
let lastRecentChatsRefreshAt = 0

async function loadRecentChats({ silent = false } = {}) {
  const now = Date.now()
  if (silent && now - lastRecentChatsRefreshAt < 800) return
  lastRecentChatsRefreshAt = now
  if (!silent || !hasLoadedRecentChats) recentChatsLoading.value = true
  try {
    const api = window.electronAPI || {}
    const result = await api.chatListSessions?.()
    const sessions = Array.isArray(result?.sessions) ? result.sessions : []
    recentChats.value = [...sessions]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  } catch (_) {}
  hasLoadedRecentChats = true
  recentChatsLoading.value = false
}

function handleHomeChatsFocusOrVisible() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  void loadRecentChats({ silent: true })
}

onMounted(() => {
  requestAnimationFrame(() => {
    setTimeout(() => {
      void loadRecentChats({ silent: false })
    }, 0)
  })
  window.addEventListener('focus', handleHomeChatsFocusOrVisible)
  document.addEventListener('visibilitychange', handleHomeChatsFocusOrVisible)
})

onActivated(() => {
  if (hasLoadedRecentChats) {
    void loadRecentChats({ silent: true })
  }
})

const { t, locale } = useI18n()

// ---- 用量统计：单位体系（万/亿 | K/M/B）----
// 'auto' 跟随当前语言（中文 → 万/亿），点击后显式持久化为 'cjk' | 'intl'
const TOKEN_UNIT_PREF_KEY = 'mindcraft_home_token_unit'
function readUnitPreference() {
  try {
    const stored = localStorage.getItem(TOKEN_UNIT_PREF_KEY)
    return stored === 'cjk' || stored === 'intl' ? stored : 'auto'
  } catch (_) {
    return 'auto'
  }
}
const unitPreference = ref(readUnitPreference())
const activeUnitSystem = computed(() => resolveTokenUnitSystem(unitPreference.value, locale.value))
function setUnitPreference(system) {
  unitPreference.value = system
  try {
    localStorage.setItem(TOKEN_UNIT_PREF_KEY, system)
  } catch (_) {}
}
const formatTokens = (value) => formatTokenCount(value, { system: activeUnitSystem.value })

// ---- 用量统计：图层开关 + 周期联动汇总 ----
const includeCache = ref(true)
const periodSummary = computed(() => computeHomePeriodSummary({
  trendDays: trendDays.value,
  summaryStats: summaryStats.value,
  trendData: trendData.value,
}))
// 周期 > 1 天时汇总来自趋势数据：趋势重载期间与图表同步显示骨架，避免新标题下闪现旧周期数值
const summaryLoading = computed(() => statsLoading.value || (trendDays.value > 1 && trendLoading.value))
const periodTitle = computed(() => {
  if (trendDays.value === 1) return t('home.todayRange')
  if (trendDays.value === 7) return t('home.days7Range')
  if (trendDays.value === 30) return t('home.days30Range')
  return t('home.statsRange', { days: trendDays.value })
})
const showCacheShare = computed(() => periodSummary.value.cacheReadTokens > 0)
const showTodayFootnote = computed(() => trendDays.value > 1 && periodSummary.value.todayTotal > 0)

// 版本号 + 更新检测（与 SystemSettings.vue 共用 useAppUpdater 状态机）
const {
  appVersion,
  updateState,
  newVersion,
  downloadProgress,
  releaseNotes,
  isDevMode,
  errorMessage,
  checkedAt,
  manualCheckFeedback,
  start: startUpdater,
  stop: stopUpdater,
  checkForUpdate,
  downloadUpdate: handleDownloadUpdate,
  installUpdate: handleInstallUpdate,
} = useAppUpdater()

const homeUpToDateLabel = computed(() => {
  const checkedTime = formatUpdateCheckTime(checkedAt.value)
  if (checkedTime) return t('settings.appUpToDateCheckedAt', { time: checkedTime })
  return t('settings.appUpToDate')
})

onMounted(() => {
  // 监听器必须在任何异步 IPC 之前同步注册
  startUpdater()
})

onUnmounted(() => {
  window.removeEventListener('focus', handleHomeChatsFocusOrVisible)
  document.removeEventListener('visibilitychange', handleHomeChatsFocusOrVisible)
  stopUpdater()
})

function openRecentDoc(doc) {
  if (!doc?.filePath) {
    openDocBrowser()
    return
  }
  if (typeof window.electronAPI?.openMdWin === 'function') {
    void window.electronAPI.openMdWin({
      name: doc.name || '',
      filePath: doc.filePath,
      source: 'home',
    })
    return
  }
  dispatchNavIntent({
    type: 'open-document',
    resourceId: doc.filePath,
    target: 'beside',
  })
}

function openChat(chat) {
  // typed intent 携带 sessionId，由 ChatView 从路由 query 消费并切换内部会话
  dispatchNavIntent({ type: 'focus-chat', chatTarget: { sessionId: chat.id } })
}

function resolveAgentTargetProjectId(proj) {
  const rawId = proj?.projectId != null ? String(proj.projectId) : ''
  if (!rawId) return ''
  const agent = proj?.agentType ? String(proj.agentType) : ''
  // Workbench 组合 tab 的 projectId 规范形态为 `${agentType}:${projectId}`，
  // 防止不同智能体同名 `proj-1` 在 activateProject 中撞到排序靠前的另一家。
  if (isWorkbenchUiEnabled() && agent && !rawId.startsWith(`${agent}:`)) {
    return `${agent}:${rawId}`
  }
  return rawId
}

function openProjectEntry(proj) {
  dispatchNavIntent({
    type: 'focus-agent',
    agentTarget: {
      agent: proj.agentType,
      projectId: resolveAgentTargetProjectId(proj),
      chatId: proj.chatId != null ? String(proj.chatId) : '',
      sessionId: proj.sessionId ? String(proj.sessionId) : '',
    },
  })
}

function dirPath(filePath) {
  if (!filePath) return ''
  const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return lastSep > 0 ? filePath.slice(0, lastSep) : filePath
}
</script>

<style lang="scss" scoped>
.home-page {
  flex: 1;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  overflow-y: auto;
  padding: 22px 32px 16px;
  background: var(--cc-bg-secondary, #1e1e1e);
  display: flex;
  flex-direction: column;
}

/* ===== Hero ===== */
.home-hero {
  margin-bottom: 16px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.hero-main {
  min-width: 0;
}

.hero-title {
  font-size: 20px;
  font-weight: 700;
  color: var(--cc-text, #e0e0e0);
  margin: 0;
}

.hero-subtitle {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--cc-text-dim, #888);
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 运行态状态胶囊：静态翠绿圆点，不做循环动画 */
.hero-running-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--cc-success, #10b981) 38%, transparent);
  background: color-mix(in srgb, var(--cc-success, #10b981) 12%, transparent);
  color: var(--cc-success, #10b981);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;

  &:hover {
    background: color-mix(in srgb, var(--cc-success, #10b981) 20%, transparent);
    border-color: color-mix(in srgb, var(--cc-success, #10b981) 58%, transparent);
  }
}

.hero-running-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cc-success, #10b981);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--cc-success, #10b981) 20%, transparent);
  flex-shrink: 0;
}

/* 紧凑按钮：+ 打开 / 新建项目 */
.hero-new-project {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--cc-border, #2a2a2a);
  background: var(--cc-bg, #1a1a1a);
  color: var(--cc-text, #e0e0e0);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, box-shadow 0.15s;

  &:hover {
    border-color: var(--cc-primary, #c6613f);
    color: var(--cc-primary, #c6613f);
    box-shadow: 0 0 0 1px var(--cc-primary, #c6613f);
  }
}

.hero-new-project-plus {
  font-size: 15px;
  font-weight: 600;
  line-height: 1;
}

/* ===== Bento cards ===== */
/* 宽屏非对称四列：信息密度最高的「开始项目对话」最宽；窄屏（< 1220px）折为两列。
   新板块（如多模态 Studio）在下方列模板单点扩展。 */
.home-cards {
  display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 0.96fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 14px;
  margin-bottom: 16px;
  min-height: 240px;
  height: clamp(240px, calc(100vh - 430px), 340px);
  flex-shrink: 0;
}

@media (max-width: 1220px) {
  .home-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: none;
    height: auto;
  }

  .home-card {
    min-height: 220px;
  }
}

.home-card {
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--cc-border, #2a2a2a);
  background: var(--cc-bg, #1a1a1a);
  cursor: pointer;
  transition: border-color 0.18s, background 0.18s, box-shadow 0.18s;
  user-select: none;
  overflow: hidden;

  &:hover {
    border-color: var(--cc-primary, #c6613f);
    box-shadow: 0 0 0 1px var(--cc-primary, #c6613f);

    .card-foot {
      color: var(--cc-primary, #c6613f);
      background: var(--cc-primary-bg, #1c1408);

      svg {
        transform: translateX(2px);
      }
    }
  }

  &:active {
    transform: scale(0.995);
  }
}

/* Card head */
.card-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 18px 20px 12px;
}

.card-icon-wrap {
  width: 44px;
  height: 44px;
  border-radius: 9px;
  background: var(--cc-primary-bg, #1c1408);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--cc-primary, #c6613f);
  flex-shrink: 0;
}

.card-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--cc-text, #e0e0e0);
}

/* Card body — main preview area */
.card-body {
  flex: 1;
  padding: 0 20px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 0;
}

.card-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* Project list */
.project-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.project-entry {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--cc-bg-secondary, #1e1e1e);
  transition: background 0.12s;

  &:hover {
    background: var(--cc-panel-item-hover, #252525);
  }
}

.badge {
  display: inline-block;
  font-size: 9px;
  font-weight: 600;
  color: #fff;
  padding: 2px 7px;
  border-radius: 3px;
  letter-spacing: 0.3px;
  white-space: nowrap;
  flex-shrink: 0;
}

.project-entry-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text, #e0e0e0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 0;
}

.project-entry-meta {
  font-size: 10px;
  color: var(--cc-text-dim, #888);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
}

/* Empty state */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.empty-icon {
  color: var(--cc-text-dim, #555);
  opacity: 0.5;
}

.empty-text {
  font-size: 13px;
  color: var(--cc-text-muted, #bbb);
  margin: 0;
}

.empty-hint {
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  margin: 0;
}

/* Doc list */
.doc-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.doc-entry {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--cc-bg-secondary, #1e1e1e);
  transition: background 0.12s;

  &:hover {
    background: var(--cc-panel-item-hover, #252525);
  }
}

.doc-ext-badge {
  font-size: 9px;
  font-weight: 700;
  color: var(--cc-text-muted, #bbb);
  background: var(--cc-bg-elevated, #2a2a2a);
  padding: 1px 5px;
  border-radius: 3px;
  letter-spacing: 0.5px;
  text-transform: uppercase;
  flex-shrink: 0;
  margin-top: 1px;
}

.doc-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.doc-name {
  font-size: 12px;
  color: var(--cc-text, #e0e0e0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}

.doc-path {
  font-size: 10px;
  color: var(--cc-text-dim, #888);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.doc-time {
  font-size: 10px;
  color: var(--cc-text-dim, #888);
  flex-shrink: 0;
  margin-top: 1px;
}

/* Initial state for docs / browser */
.format-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.fmt-badge {
  font-size: 10px;
  font-weight: 600;
  color: var(--cc-text-muted, #bbb);
  background: var(--cc-bg-secondary, #1e1e1e);
  border: 1px solid var(--cc-border, #2a2a2a);
  padding: 3px 9px;
  border-radius: 4px;
  letter-spacing: 0.3px;
}

.feature-text {
  font-size: 12px;
  color: var(--cc-text-muted, #bbb);
  margin: 0;
  line-height: 1.5;
}

.feature-text-sub {
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  margin-top: 4px;
}

/* Browser list（内置浏览器：打开中的页签 + 最近历史） */
.browser-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.browser-entry {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 9px;
  border-radius: 6px;
  background: var(--cc-bg-secondary, #1e1e1e);
  transition: background 0.12s;

  &:hover {
    background: var(--cc-panel-item-hover, #252525);
  }
}

.browser-host-badge {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  color: var(--cc-text-muted, #bbb);
  background: var(--cc-bg-elevated, #2a2a2a);
  padding: 2px 6px;
  border-radius: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 96px;
  flex-shrink: 0;

  &.is-local {
    color: var(--cc-primary, #c6613f);
    background: var(--cc-primary-bg, #1c1408);
  }
}

.browser-entry-title {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--cc-text, #e0e0e0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.browser-entry-status {
  font-size: 10px;
  color: var(--cc-text-dim, #888);
  white-space: nowrap;
  flex-shrink: 0;

  &.is-open {
    color: var(--cc-success, #10b981);
    font-weight: 600;
  }
}

/* Card foot */
.card-foot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px 20px;
  border-top: 1px solid var(--cc-border, #2a2a2a);
  margin-top: auto;
  font-size: 13px;
  font-weight: 500;
  color: var(--cc-text-muted, #bbb);
  transition: all 0.18s;

  svg {
    transition: transform 0.18s;
  }
}

/* ===== Stats ===== */
.home-stats {
  border-radius: 10px;
  border: 1px solid var(--cc-border, #2a2a2a);
  background: var(--cc-bg, #1a1a1a);
  overflow: hidden;
  flex-shrink: 0;
}

.stats-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 12px;
  padding: 16px 20px 0;
}

.stats-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--cc-text, #e0e0e0);
  margin: 0;
}

.stats-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.trend-toggle {
  display: flex;
  gap: 2px;
  background: var(--cc-bg-secondary, #1e1e1e);
  border-radius: 6px;
  padding: 2px;

  button {
    padding: 4px 14px;
    font-size: 12px;
    font-weight: 500;
    color: var(--cc-text-muted, #bbb);
    background: transparent;
    border: none;
    border-radius: 5px;
    cursor: pointer;
    transition: all 0.15s;
    white-space: nowrap;

    &:hover {
      color: var(--cc-text, #e0e0e0);
    }

    &.active {
      color: var(--cc-btn-primary-text, #fff);
      background: var(--cc-primary, #c6613f);
    }
  }
}

/* 图层开关 / 单位切换器：紧凑内边距 */
.trend-toggle--compact button {
  padding: 4px 10px;
}

.stats-body {
  display: grid;
  grid-template-columns: 188px 1fr;
  gap: 24px;
  padding: 14px 20px 20px;
}

.stats-today {
  display: flex;
  flex-direction: column;
  gap: 10px;
  justify-content: center;
}

.stats-period-label {
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  margin-bottom: 2px;
}

.stats-today-skeleton {
  display: flex;
  flex-direction: column;
  gap: 18px;
  justify-content: center;
}

.stats-stat-skeleton {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.stat-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.stat-label {
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  letter-spacing: 0.3px;
}

.stat-value {
  font-size: 20px;
  font-weight: 700;
  color: var(--cc-text, #e0e0e0);
  font-variant-numeric: tabular-nums;
}

/* 总消耗主指标 + 缓存占比胶囊 */
.stat-item-total {
  gap: 3px;
}

.stat-total-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
}

.stat-value-total {
  font-size: 24px;
  line-height: 1.15;
}

.cache-share-pill {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--cc-success, #10b981);
  background: color-mix(in srgb, var(--cc-success, #10b981) 12%, transparent);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* 输入 / 输出 / 缓存 三项并排 */
.stat-detail-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;

  .stat-value {
    font-size: 14px;
    white-space: nowrap;
  }
}

.stats-today-footnote {
  margin: 0;
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  font-variant-numeric: tabular-nums;
}

.stats-chart {
  min-height: 200px;
  position: relative;
}

.chart-skeleton {
  height: 200px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14px;
  opacity: 0.92;
}

.chart-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 200px;
  color: var(--cc-text-dim, #888);
  font-size: 13px;
}

.home-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 4px 0;
  border-top: 1px solid var(--cc-border, rgba(255,255,255,0.06));
  margin-top: auto;
  flex-shrink: 0;
}

.home-footer .footer-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.home-footer .footer-version {
  font-size: 11px;
  color: var(--cc-text-muted, #777);
  font-family: monospace;
}

.home-footer .footer-update-btn {
  padding: 3px 10px;
  border-radius: 4px;
  border: 1px solid var(--cc-border, rgba(255,255,255,0.08));
  background: transparent;
  color: var(--cc-text-dim, #888);
  font-size: 11px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}
.home-footer .footer-update-btn:hover:not(:disabled) {
  color: var(--cc-primary, #4a9eff);
  border-color: var(--cc-primary, #4a9eff);
}
.home-footer .footer-update-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 开发模式提示：低调灰色，不抢眼 */
.home-footer .footer-dev-mode {
  font-size: 10px;
  color: var(--cc-text-dim, #666);
  opacity: 0.72;
  cursor: default;
  user-select: none;
}

.home-footer .footer-status-ok {
  font-size: 11px;
  color: var(--cc-success, #4caf50);
  white-space: nowrap;
}

.home-footer .footer-status-err {
  font-size: 11px;
  color: var(--cc-error, #f56c6c);
  white-space: nowrap;
}

/* 检查中 spinner */
.home-footer .footer-spinner {
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--cc-border, rgba(255,255,255,0.2));
  border-top-color: var(--cc-primary, #4a9eff);
  border-radius: 50%;
  animation: footer-spin 0.7s linear infinite;
  display: inline-block;
  margin-right: 5px;
  vertical-align: middle;
}
@keyframes footer-spin {
  to { transform: rotate(360deg); }
}

/* 新版本号提示 */
.home-footer .footer-new-version {
  font-size: 10px;
  color: var(--cc-warning, #f0a020);
  white-space: nowrap;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 下载按钮 */
.home-footer .footer-download-btn {
  color: var(--cc-primary, #4a9eff) !important;
  border-color: var(--cc-primary, #4a9eff) !important;
}

/* 安装按钮 */
.home-footer .footer-install-btn {
  color: var(--cc-success, #4caf50) !important;
  border-color: var(--cc-success, #4caf50) !important;
}

/* 错误重试按钮 */
.home-footer .footer-error-btn {
  color: var(--cc-error, #f56c6c) !important;
  border-color: var(--cc-error, #f56c6c) !important;
}

/* 下载进度条 */
.home-footer .footer-progress {
  display: flex;
  align-items: center;
  gap: 8px;
}

.home-footer .footer-progress-bar {
  width: 80px;
  height: 4px;
  background: var(--cc-border, rgba(255,255,255,0.12));
  border-radius: 2px;
  overflow: hidden;
}

.home-footer .footer-progress-fill {
  height: 100%;
  background: var(--cc-primary, #4a9eff);
  border-radius: 2px;
  transition: width 0.3s ease;
}

.home-footer .footer-progress-indeterminate {
  animation: footer-progress-pulse 1.2s ease-in-out infinite;
  opacity: 0.6;
}

@keyframes footer-progress-pulse {
  0%   { opacity: 0.3; }
  50%  { opacity: 0.8; }
  100% { opacity: 0.3; }
}

.home-footer .footer-progress-text {
  font-size: 10px;
  color: var(--cc-text-dim, #888);
  font-variant-numeric: tabular-nums;
  min-width: 36px;
  white-space: nowrap;
}

.skeleton-line {
  height: 10px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--cc-bg-secondary, #1e1e1e) 0%,
    rgba(198, 97, 63, 0.22) 35%,
    var(--cc-panel-item-hover, #252525) 50%,
    rgba(198, 97, 63, 0.16) 65%,
    var(--cc-bg-secondary, #1e1e1e) 100%
  );
  background-size: 200% 100%;
  animation: skeleton-shimmer var(--mc-loading-shimmer-duration) ease-in-out infinite;
}

.skeleton-label {
  width: 44px;
  height: 8px;
}

.skeleton-value {
  width: 86px;
  height: 22px;
}

.chart-line-lg {
  width: 92%;
}

.chart-line-md {
  width: 76%;
}

.chart-line-sm {
  width: 61%;
}

@keyframes skeleton-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
</style>
