<template>
  <div v-if="visible" class="quota-popover-layer">
    <div class="quota-popover-backdrop" @click="$emit('update:visible', false)"></div>
    <div
      class="quota-popover"
      role="dialog"
      :aria-label="$t('agent.quotaTitle')"
      tabindex="-1"
      data-testid="composer-quota-popover"
      @click="onPopoverBodyClick"
      @keydown.esc.prevent="onPopoverEsc"
    >
      <div class="qp-header">
        <div class="qp-header-left">
          <span class="qp-title">{{ $t('agent.quotaTitle') }}</span>
          <span v-if="displayChannelName" class="qp-channel-tag" :title="displayChannelName">{{ displayChannelName }}</span>
        </div>
        <div class="qp-header-actions">
          <span v-if="updatedLabel && !loading" class="qp-updated">{{ updatedLabel }}</span>
          <button
            type="button"
            class="qp-icon-btn"
            data-testid="composer-quota-refresh"
            :disabled="loading"
            :aria-label="$t('agent.quotaRefresh')"
            :title="$t('agent.quotaRefresh')"
            @click="$emit('refresh')"
          >
            <svg class="qp-refresh-icon" :class="{ spinning: loading }" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
              <polyline points="21 3 21 9 15 9"/>
            </svg>
          </button>
          <button
            type="button"
            class="qp-close"
            :aria-label="$t('common.close')"
            :title="$t('common.close')"
            @click="$emit('update:visible', false)"
          >×</button>
        </div>
      </div>

      <div v-if="hasPlanBanner" class="qp-plan-banner" data-testid="composer-quota-plan">
        <div class="qp-plan-main">
          <span v-if="snapshot?.planName" class="qp-plan-name">{{ snapshot.planName }}</span>
          <div class="qp-plan-badges">
            <span
              v-if="snapshot?.accountStatus"
              class="qp-status-pill"
              :class="`status--${snapshot.accountStatus}`"
              data-testid="composer-quota-account-status"
            >{{ formatAccountStatus(snapshot.accountStatus) }}</span>
            <span
              v-if="snapshot?.planTier"
              class="qp-plan-badge"
              :class="tierBadgeClass(snapshot.planTier)"
              data-testid="composer-quota-tier"
            >{{ snapshot.planTier }}</span>
          </div>
        </div>
        <div v-if="snapshot?.subTierLabel || snapshot?.poolSummary" class="qp-plan-sub-row">
          <span v-if="snapshot?.subTierLabel" class="qp-plan-sub">{{ snapshot.subTierLabel }}</span>
          <div v-if="snapshot?.poolSummary" class="qp-pool-tags" data-testid="composer-quota-pool">
            <span class="qp-pool-pill">
              {{ $t('agent.quotaPoolSummary', { ready: snapshot.poolSummary.readyCount, total: snapshot.poolSummary.total }) }}
            </span>
            <span v-if="snapshot.poolSummary.stale" class="qp-stale-pill">{{ $t('agent.quotaStaleTag') }}</span>
          </div>
        </div>
        <div v-if="snapshot?.warningNote" class="qp-plan-warning">
          {{ snapshot.warningNote }}
        </div>
      </div>

      <div v-if="loading && !snapshot" class="qp-loading" data-testid="composer-quota-loading">
        <span class="qp-spinner" aria-hidden="true"></span>
        <span>{{ $t('agent.quotaLoading') }}</span>
      </div>

      <template v-else-if="snapshot && snapshot.ok">
        <div v-if="snapshot.kind === 'windowed_plan'" class="qp-body">
          <!-- 个性化布局 A：按模型分组的动态 N 组配额池（MindCraft 内部 Key / Antigravity 订阅池） -->
          <template v-if="isModelGroupedPlan">
            <div
              v-for="section in groupedModelSections"
              :key="section.key"
              class="qp-group-section"
              :data-section-key="section.key"
            >
              <div class="qp-group-section-head">
                <span class="qp-group-section-title">{{ section.title }}</span>
              </div>
              <div class="qp-group-list">
                <div
                  v-for="win in section.items"
                  :key="win.id"
                  class="qp-model-group"
                  :class="{
                    unavailable: win.unavailable,
                    'has-open-models': isSharedModelsOpen(win),
                  }"
                  :data-window-id="win.id"
                  @mouseleave="onModelsHoverLeave(win)"
                >
                  <div class="qp-window-head">
                    <div class="qp-model-title-wrap">
                      <span class="qp-model-name">{{ win.label || formatWindowTitle(win) }}</span>
                      <button
                        v-if="win.modelCount > 0 && hasSharedModelsList(win)"
                        type="button"
                        class="qp-model-count is-interactive"
                        :class="{
                          'is-open': isSharedModelsOpen(win),
                          'is-pinned': isSharedModelsPinned(win),
                        }"
                        :aria-expanded="isSharedModelsOpen(win) ? 'true' : 'false'"
                        data-testid="composer-quota-model-count"
                        @mouseenter="onModelsHoverEnter(win, $event)"
                        @click.stop="onModelsTogglePin(win, $event)"
                      >
                        <span>{{ $t('agent.quotaSharedModels', { count: win.modelCount }) }}</span>
                        <svg
                          class="qp-model-chevron"
                          :class="{ 'is-open': isSharedModelsOpen(win) }"
                          width="10"
                          height="10"
                          viewBox="0 0 12 12"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.6"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="3 4.5 6 7.5 9 4.5" />
                        </svg>
                      </button>
                      <span
                        v-else-if="win.modelCount > 0"
                        class="qp-model-count"
                      >{{ $t('agent.quotaSharedModels', { count: win.modelCount }) }}</span>
                    </div>
                    <span
                      class="qp-window-pct"
                      :class="usageLevelClass(win)"
                      data-testid="composer-quota-used-pct"
                    >
                      {{ win.unavailable ? '—' : $t('agent.quotaUsedPercent', { pct: formatPctNumber(win.usedPercent) }) }}
                    </span>
                  </div>
                  <div v-if="!win.unavailable" class="qp-progress-track">
                    <div
                      class="qp-progress-fill"
                      :class="usageLevelClass(win)"
                      :style="{ width: `${clampBarWidth(win.usedPercent)}%` }"
                    ></div>
                  </div>
                  <div class="qp-window-meta">
                    <span class="qp-reset-text">{{ formatWindowReset(win) }}</span>
                    <span v-if="!win.unavailable && win.remainingPercent != null" class="qp-points-text">
                      {{ $t('agent.quotaRemainingHint', { pct: formatPctNumber(win.remainingPercent) }) }}
                    </span>
                  </div>
                  <div
                    v-if="isSharedModelsOpen(win) && hasSharedModelsList(win)"
                    class="qp-shared-models-panel"
                    :class="[
                      `placement--${getSharedModelsPlacement(win)}`,
                      { 'is-pinned': isSharedModelsPinned(win) },
                    ]"
                    role="region"
                    :aria-label="win.label || formatWindowTitle(win)"
                    data-testid="composer-quota-shared-models-panel"
                    @mouseenter="onModelsPanelEnter(win)"
                    @mouseleave="onModelsPanelLeave(win)"
                    @click.stop
                  >
                    <div class="qp-shared-models-head">
                      <span class="qp-shared-models-title">
                        {{ win.label || formatWindowTitle(win) }} · {{ getSharedModels(win).length }}
                      </span>
                      <div class="qp-shared-models-actions">
                        <span
                          class="qp-shared-models-status"
                          :class="{ 'is-pinned': isSharedModelsPinned(win) }"
                        >{{ isSharedModelsPinned(win)
                          ? tWithFallback('agent.quotaSharedModelsPinned', '已固定', 'Pinned')
                          : tWithFallback('agent.quotaSharedModelsClickPin', '点击固定', 'Click to pin') }}</span>
                        <button
                          v-if="isSharedModelsPinned(win)"
                          type="button"
                          class="qp-shared-models-close"
                          :aria-label="$t('common.close')"
                          @click.stop="closeSharedModelsPanel"
                        >×</button>
                      </div>
                    </div>
                    <div class="qp-shared-models-grid">
                      <span
                        v-for="modelName in getSharedModels(win)"
                        :key="modelName"
                        class="qp-shared-model-item"
                        :title="modelName"
                      >{{ modelName }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </template>

          <!-- 个性化布局 B / C：周期窗口套餐（智谱带专属点数胶囊与未激活说明 / Kimi 5h+7d / MiniMax） -->
          <template v-else>
            <div
              v-for="win in snapshot.windows"
              :key="win.id"
              class="qp-window"
              :class="{ unavailable: win.unavailable }"
              :data-window-id="win.id"
            >
              <div class="qp-window-head">
                <span class="qp-window-label">{{ formatWindowTitle(win) }}</span>
                <div class="qp-window-stats">
                  <span
                    v-if="!win.unavailable && hasExplicitPoints(win)"
                    class="qp-points-pill"
                    :class="pointsPillClass(win)"
                    data-testid="composer-quota-points"
                  >{{ formatExplicitPoints(win) }}</span>
                  <span
                    class="qp-window-pct"
                    :class="usageLevelClass(win)"
                    data-testid="composer-quota-used-pct"
                  >
                    {{ win.unavailable ? '—' : $t('agent.quotaUsedPercent', { pct: formatPctNumber(win.usedPercent) }) }}
                  </span>
                </div>
              </div>
              <div v-if="!win.unavailable" class="qp-progress-track">
                <div
                  class="qp-progress-fill"
                  :class="usageLevelClass(win)"
                  :style="{ width: `${clampBarWidth(win.usedPercent)}%` }"
                ></div>
              </div>
              <div class="qp-window-meta">
                <span class="qp-reset-text" :class="{ 'is-inactive': win.inactive && !win.resetsAt }">
                  {{ formatWindowReset(win) }}
                </span>
                <span v-if="!win.unavailable && !hasExplicitPoints(win) && formatWindowRightHint(win)" class="qp-points-text">
                  {{ formatWindowRightHint(win) }}
                </span>
              </div>
            </div>
          </template>

          <div v-if="snapshot.summaryText" class="qp-summary-box">
            {{ snapshot.summaryText }}
          </div>

          <!-- 个性化重置卡区块：区分 Banked Resets（带可用态与适用范围）与 智谱重置卡库存（5h卡 · 周卡 · 上次重置时间） -->
          <div v-if="snapshot.resetCards?.reported" class="qp-extra-section" data-testid="composer-quota-reset-cards">
            <div class="qp-extra-head">
              <span class="qp-extra-title">
                {{ isBankedResetCards ? $t('agent.quotaBankedResetsTitle') : $t('agent.quotaResetCardsInventory') }}
              </span>
              <span v-if="snapshot.resetCards.lastResetAt" class="qp-last-reset" data-testid="composer-quota-last-reset">
                {{ $t('agent.quotaLastResetAt', { time: formatShortDate(snapshot.resetCards.lastResetAt) }) }}
              </span>
            </div>

            <div v-if="isBankedResetCards && snapshot.resetCards.items?.length" class="qp-banked-list">
              <div
                v-for="card in snapshot.resetCards.items"
                :key="card.id"
                class="qp-banked-card"
              >
                <div class="qp-banked-top">
                  <span class="qp-reset-label">{{ formatResetCardLabel(card) }}</span>
                  <div class="qp-banked-right">
                    <span
                      class="qp-claim-pill"
                      :class="isCardUsable(card) ? 'is-ready' : 'is-off'"
                    >{{ isCardUsable(card) ? $t('agent.quotaCardClaimable') : $t('agent.quotaCardNotClaimable') }}</span>
                    <strong class="qp-reset-count">{{ formatResetCardCount(card.availableCount) }}</strong>
                  </div>
                </div>
                <div v-if="card.expiresAt || formatCardScopes(card)" class="qp-banked-meta">
                  <span v-if="formatCardScopes(card)">{{ formatCardScopes(card) }}</span>
                  <span v-if="card.expiresAt">{{ $t('agent.quotaExpiresAt', { time: formatShortDate(card.expiresAt) }) }}</span>
                </div>
              </div>
            </div>

            <div v-else-if="snapshot.resetCards.items?.length" class="qp-inventory-grid">
              <div
                v-for="card in snapshot.resetCards.items"
                :key="card.id"
                class="qp-inventory-card"
                :class="{ 'has-stock': Number(card.availableCount) > 0 }"
              >
                <div class="qp-inventory-top">
                  <span class="qp-reset-label">{{ formatResetCardLabel(card) }}</span>
                  <strong class="qp-reset-count">{{ formatResetCardCount(card.availableCount) }}</strong>
                </div>
                <div v-if="card.availableCount > 0 && card.expiresAt" class="qp-reset-exp">
                  {{ $t('agent.quotaExpiresAt', { time: formatShortDate(card.expiresAt) }) }}
                </div>
              </div>
            </div>

            <div v-else class="qp-extra-empty">{{ $t('agent.quotaResetCardsEmpty') }}</div>
          </div>

          <!-- 个性化 Kimi 专属「加油包钱包」状态与余额区块 -->
          <div v-if="snapshot.wallet" class="qp-wallet-card" data-testid="composer-quota-wallet">
            <div class="qp-wallet-left">
              <span class="qp-extra-title">{{ $t('agent.quotaBoosterWallet') }}</span>
              <span
                class="qp-wallet-status"
                :class="snapshot.wallet.enabled ? 'is-enabled' : 'is-disabled'"
                data-testid="composer-quota-wallet-status"
              >{{ snapshot.wallet.enabled ? $t('agent.quotaWalletEnabled') : $t('agent.quotaWalletDisabled') }}</span>
            </div>
            <strong class="qp-wallet-balance">{{ snapshot.wallet.balanceText }}</strong>
          </div>
        </div>

        <!-- 个性化布局 D：按量付费现金账单大数字卡片（DeepSeek / Moonshot / MindCraft 积分） -->
        <div v-else-if="snapshot.kind === 'cash_balance'" class="qp-body">
          <div
            v-for="(item, idx) in snapshot.balances"
            :key="`${item.currency}-${idx}`"
            class="qp-bill-card"
            data-testid="composer-quota-balance"
          >
            <div class="qp-bill-head">
              <span class="qp-balance-label">{{ $t('agent.quotaAvailableBalance') }}</span>
              <span
                v-if="!item.unlimited && item.isAvailable !== undefined"
                class="qp-bill-tag"
                :class="item.isAvailable ? 'is-ok' : 'is-low'"
              >{{ item.isAvailable ? $t('agent.quotaBillAvailableTag') : $t('agent.quotaBillDepletedTag') }}</span>
            </div>
            <strong class="qp-bill-hero">{{ formatBalanceMain(item) }}</strong>
            <div v-if="!item.unlimited && (item.toppedUpBalance !== '' || item.grantedBalance !== '')" class="qp-bill-pills">
              <span v-if="item.toppedUpBalance !== ''" class="qp-bill-pill">
                {{ formatToppedUpLabel(item) }}
              </span>
              <span v-if="item.grantedBalance !== ''" class="qp-bill-pill">
                {{ formatGrantedLabel(item) }}
              </span>
            </div>
          </div>
        </div>
      </template>

      <div v-else-if="snapshot" class="qp-notice" :class="`qp-notice--${snapshot.kind}`" data-testid="composer-quota-notice">
        <p class="qp-notice-text">{{ formatFailureMessage(snapshot) }}</p>
        <p v-if="snapshot.error && snapshot.error !== 'timeout'" class="qp-notice-detail">{{ snapshot.error }}</p>
        <button
          v-if="showOpenSettingsAction"
          type="button"
          class="qp-settings-btn"
          data-testid="composer-quota-open-settings"
          @click="$emit('open-settings')"
        >
          {{ snapshot.reason === 'not_logged_in' ? $t('agent.composerOpenLogin') : $t('agent.composerOpenSettings') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const HOVER_CLOSE_DELAY_MS = 120

const props = defineProps({
  visible: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  snapshot: { type: Object, default: null },
  fallbackChannelName: { type: String, default: '' },
})

const emit = defineEmits(['update:visible', 'refresh', 'open-settings'])

const i18n = useI18n()
const { t } = i18n

const hoveredModelsWindowId = ref('')
const pinnedModelsWindowId = ref('')
const panelPlacementMap = ref({})
let hoverCloseTimer = null

const activeModelsWindowId = computed(() => pinnedModelsWindowId.value || hoveredModelsWindowId.value)

const isZhLocale = computed(() => {
  const rawLocale = String(i18n?.locale?.value || i18n?.locale || '').toLowerCase()
  if (rawLocale) return rawLocale.startsWith('zh')
  return /[\u4e00-\u9fff]/.test(String(t('agent.quotaTitle') || ''))
})

function tWithFallback(key, zhFallback, enFallback) {
  if (typeof i18n?.te === 'function' && i18n.te(key)) {
    return t(key)
  }
  return isZhLocale.value ? zhFallback : enFallback
}

function clearHoverCloseTimer() {
  if (hoverCloseTimer !== null) {
    clearTimeout(hoverCloseTimer)
    hoverCloseTimer = null
  }
}

function closeSharedModelsPanel() {
  clearHoverCloseTimer()
  hoveredModelsWindowId.value = ''
  pinnedModelsWindowId.value = ''
}

function getSharedModels(win) {
  if (!Array.isArray(win?.models)) return []
  return win.models.map(item => String(item || '').trim()).filter(Boolean)
}

function hasSharedModelsList(win) {
  return getSharedModels(win).length > 0
}

function isSharedModelsPinned(win) {
  return Boolean(win?.id && pinnedModelsWindowId.value === win.id)
}

function isSharedModelsOpen(win) {
  return Boolean(win?.id && activeModelsWindowId.value === win.id)
}

function getSharedModelsPlacement(win) {
  return panelPlacementMap.value[win?.id] || 'bottom'
}

function updatePanelPlacement(win, event) {
  if (!win?.id || typeof window === 'undefined') return
  const targetEl = event?.currentTarget
  const cardEl = targetEl && typeof targetEl.closest === 'function'
    ? targetEl.closest('.qp-model-group')
    : null
  if (!cardEl || typeof cardEl.getBoundingClientRect !== 'function') return
  const rect = cardEl.getBoundingClientRect()
  const spaceBelow = window.innerHeight - rect.bottom
  const placement = spaceBelow < 205 && rect.top > 205 ? 'top' : 'bottom'
  if (panelPlacementMap.value[win.id] !== placement) {
    panelPlacementMap.value = { ...panelPlacementMap.value, [win.id]: placement }
  }
}

function onModelsHoverEnter(win, event) {
  if (!hasSharedModelsList(win)) return
  clearHoverCloseTimer()
  if (!pinnedModelsWindowId.value) {
    updatePanelPlacement(win, event)
    hoveredModelsWindowId.value = win.id
  }
}

function onModelsHoverLeave(win) {
  clearHoverCloseTimer()
  hoverCloseTimer = setTimeout(() => {
    hoverCloseTimer = null
    if (hoveredModelsWindowId.value === win?.id) {
      hoveredModelsWindowId.value = ''
    }
  }, HOVER_CLOSE_DELAY_MS)
}

function onModelsPanelEnter(win) {
  clearHoverCloseTimer()
  if (!pinnedModelsWindowId.value && win?.id) {
    hoveredModelsWindowId.value = win.id
  }
}

function onModelsPanelLeave(win) {
  onModelsHoverLeave(win)
}

function onModelsTogglePin(win, event) {
  if (!hasSharedModelsList(win)) return
  clearHoverCloseTimer()
  if (pinnedModelsWindowId.value === win.id) {
    pinnedModelsWindowId.value = ''
    hoveredModelsWindowId.value = ''
    return
  }
  updatePanelPlacement(win, event)
  pinnedModelsWindowId.value = win.id
  hoveredModelsWindowId.value = ''
}

function onPopoverBodyClick() {
  if (pinnedModelsWindowId.value || hoveredModelsWindowId.value) {
    closeSharedModelsPanel()
  }
}

function onPopoverEsc() {
  if (pinnedModelsWindowId.value || hoveredModelsWindowId.value) {
    closeSharedModelsPanel()
    return
  }
  emit('update:visible', false)
}

watch(() => props.visible, (visible) => {
  if (!visible) closeSharedModelsPanel()
})

watch(() => props.snapshot, () => {
  closeSharedModelsPanel()
})

onBeforeUnmount(() => {
  clearHoverCloseTimer()
})

const displayChannelName = computed(() => {
  return String(props.snapshot?.channelName || props.fallbackChannelName || '').trim()
})

const hasPlanBanner = computed(() => {
  return Boolean(
    props.snapshot?.planName
    || props.snapshot?.planTier
    || props.snapshot?.subTierLabel
    || props.snapshot?.accountStatus
    || props.snapshot?.poolSummary,
  )
})

const isModelGroupedPlan = computed(() => {
  const wins = props.snapshot?.windows
  if (!Array.isArray(wins) || !wins.length) return false
  return wins.some(w => Boolean(w?.groupItem) || Number(w?.modelCount) > 0)
})

function resolveGroupedWindowFamilyRank(win) {
  const rawFamily = String(win?.family || '').trim().toLowerCase()
  if (rawFamily === 'gemini' || rawFamily.startsWith('gemini') || rawFamily === '1p') return 1
  if (rawFamily === 'partner' || rawFamily === '3p' || rawFamily === 'claude' || rawFamily === 'gpt') return 2
  const probe = `${win?.label || ''} ${win?.id || ''} ${Array.isArray(win?.models) ? win.models.join(' ') : ''}`.toLowerCase()
  if (probe.includes('gemini')) return 1
  if (/claude|gpt|partner|sonnet|opus|haiku|\b3p\b/.test(probe)) return 2
  return 3
}

function sortGroupedCycleItems(list) {
  return list
    .map((win, idx) => ({ win, idx }))
    .sort((a, b) => (resolveGroupedWindowFamilyRank(a.win) - resolveGroupedWindowFamilyRank(b.win)) || (a.idx - b.idx))
    .map(entry => entry.win)
}

const groupedModelSections = computed(() => {
  const wins = Array.isArray(props.snapshot?.windows) ? props.snapshot.windows : []
  const unconfirmed = sortGroupedCycleItems(wins.filter(w => w.windowType === 'current_unconfirmed'))
  const five = sortGroupedCycleItems(wins.filter(w => w.windowType === 'five_hour'))
  const daily = sortGroupedCycleItems(wins.filter(w => w.windowType === 'daily_limit'))
  const hourly = sortGroupedCycleItems(wins.filter(w => w.windowType === 'hourly_limit'))
  const weekly = sortGroupedCycleItems(wins.filter(w => w.windowType === 'weekly_limit'))
  const other = wins.filter(w => (
    w.windowType !== 'current_unconfirmed'
    && w.windowType !== 'five_hour'
    && w.windowType !== 'daily_limit'
    && w.windowType !== 'hourly_limit'
    && w.windowType !== 'weekly_limit'
  ))
  const sections = []
  if (unconfirmed.length) {
    sections.push({
      key: 'current_unconfirmed',
      title: t('agent.quotaGroupSectionUnconfirmed'),
      items: unconfirmed,
    })
  }
  if (five.length) sections.push({ key: '5h', title: t('agent.quotaGroupSection5h'), items: five })
  if (daily.length) {
    sections.push({
      key: 'daily',
      title: tWithFallback('agent.quotaWindowDaily', '每日额度', 'Daily Quota'),
      items: daily,
    })
  }
  if (hourly.length) {
    sections.push({
      key: 'hourly',
      title: tWithFallback('agent.quotaWindowHourly', '每小时额度', 'Hourly Quota'),
      items: hourly,
    })
  }
  if (weekly.length) sections.push({ key: 'weekly', title: t('agent.quotaGroupSectionWeekly'), items: weekly })
  if (other.length) sections.push({ key: 'models', title: t('agent.quotaGroupSectionModels'), items: other })
  return sections
})

const isBankedResetCards = computed(() => {
  const items = props.snapshot?.resetCards?.items
  if (!Array.isArray(items) || !items.length) return Boolean(isModelGroupedPlan.value)
  return items.some(c => c && Object.prototype.hasOwnProperty.call(c, 'claimable'))
})

const showOpenSettingsAction = computed(() => {
  const reason = props.snapshot?.reason || ''
  return reason === 'not_configured' || reason === 'not_logged_in' || reason === 'auth_or_plan_mismatch'
})

const updatedLabel = computed(() => {
  const ts = Number(props.snapshot?.queriedAt || 0)
  if (!ts) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 15) return t('agent.quotaUpdatedJustNow')
  if (diffSec < 60) return t('agent.quotaUpdatedAgo', { time: `${diffSec}s` })
  const min = Math.floor(diffSec / 60)
  if (min < 60) return t('agent.quotaUpdatedAgo', { time: `${min}m` })
  return t('agent.quotaUpdatedAgo', { time: `${Math.floor(min / 60)}h` })
})

function tierBadgeClass(tier) {
  const lower = String(tier || '').trim().toLowerCase()
  if (lower === 'ultra') return 'tier--ultra'
  if (lower === 'max') return 'tier--max'
  if (lower === 'pro' || lower === 'plus') return 'tier--pro'
  return 'tier--standard'
}

function formatAccountStatus(status) {
  switch (String(status || '').toLowerCase()) {
    case 'active': return t('agent.quotaAccountStatusActive')
    case 'warning': return t('agent.quotaAccountStatusWarning')
    case 'exhausted': return t('agent.quotaAccountStatusExhausted')
    case 'disabled': return t('agent.quotaAccountStatusDisabled')
    case 'error': return t('agent.quotaAccountStatusError')
    default: return status
  }
}

function formatPctNumber(val) {
  const n = Number(val)
  if (!Number.isFinite(n)) return '0'
  const rounded = Math.round(n * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function clampBarWidth(val) {
  const n = Number(val)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(100, Math.max(2, n))
}

function usageLevelClass(win) {
  if (!win || win.unavailable) return 'is-muted'
  const pct = Number(win.usedPercent || 0)
  if (pct >= 95) return 'is-danger'
  if (pct >= 80) return 'is-warning'
  return 'is-normal'
}

const EXPLICIT_VALUE_UNITS = new Set(['points', 'calls', 'requests', 'rpm', 'tokens', 'cny', 'usd'])

function hasExplicitPoints(win) {
  if (String(win?.valueText || '').trim()) return true
  return EXPLICIT_VALUE_UNITS.has(String(win?.valueUnit || '').toLowerCase())
    && win.limitValue != null
    && win.limitValue > 0
    && win.usedValue != null
}

function formatCompactTokenValue(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  const abs = Math.abs(n)
  if (abs < 1000) return formatNumberLocale(n)
  const divisor = abs >= 1e9 ? 1e9 : (abs >= 1e6 ? 1e6 : 1e3)
  const suffix = abs >= 1e9 ? 'B' : (abs >= 1e6 ? 'M' : 'K')
  const compact = (n / divisor).toFixed(1).replace(/\.0$/, '')
  return `${compact}${suffix}`
}

function formatCurrencyPair(used, limit, symbol) {
  const format = value => `${symbol}${Number(value).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
  return `${format(used)} / ${format(limit)}`
}

function formatExplicitPoints(win) {
  const valueText = String(win?.valueText || '').trim()
  if (valueText) return valueText
  const unit = String(win?.valueUnit || '').toLowerCase()
  if (unit === 'tokens') {
    return `${formatCompactTokenValue(win.usedValue)} / ${formatCompactTokenValue(win.limitValue)} Tokens`
  }
  if (unit === 'cny') return formatCurrencyPair(win.usedValue, win.limitValue, '¥')
  if (unit === 'usd') return formatCurrencyPair(win.usedValue, win.limitValue, '$')
  return t('agent.quotaPointsDetail', {
    used: formatNumberLocale(win.usedValue),
    limit: formatNumberLocale(win.limitValue),
  })
}

function pointsPillClass(win) {
  if (!win) return ''
  const hasComparableValues = win.usedValue != null && Number(win.limitValue) > 0
  if ((hasComparableValues && Number(win.usedValue) >= Number(win.limitValue)) || Number(win.usedPercent) >= 95) return 'is-danger'
  if (Number(win.usedPercent) >= 80) return 'is-warning'
  return ''
}

function formatWindowTitle(win) {
  let baseLabel = ''
  if (win.windowType === 'five_hour') baseLabel = t('agent.quotaWindow5h')
  else if (win.windowType === 'daily_limit') baseLabel = tWithFallback('agent.quotaWindowDaily', '每日额度', 'Daily Quota')
  else if (win.windowType === 'hourly_limit') baseLabel = tWithFallback('agent.quotaWindowHourly', '每小时额度', 'Hourly Quota')
  else if (win.windowType === 'total_limit') baseLabel = t('agent.quotaWindowTotal')
  else if (win.windowType === 'weekly_limit') {
    baseLabel = t(win.cycleKind === '7d' ? 'agent.quotaWindow7d' : 'agent.quotaWindowWeekly')
  } else if (win.windowType === 'monthly') baseLabel = t('agent.quotaWindowMonthly')
  else if (win.windowType === 'current_unconfirmed') baseLabel = t('agent.quotaGroupSectionUnconfirmed')
  if (win.label && baseLabel && !win.label.includes(baseLabel)) {
    return `${baseLabel} · ${win.label}`
  }
  return win.label || baseLabel || win.id
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatShortDate(isoOrDate) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate)
  if (!isoOrDate || Number.isNaN(d.getTime())) return ''
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function isSameLocalCalendarDay(a, b) {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate()
}

function formatWindowReset(win) {
  if (win.unavailable) return t('agent.quotaWindowUnavailable')
  if (win.inactive && !win.resetsAt) return t('agent.quotaInactiveWindow')
  if (!win.resetsAt) return ''
  const target = new Date(win.resetsAt)
  if (Number.isNaN(target.getTime())) return ''
  const nowDate = new Date()
  const diffMs = target.getTime() - nowDate.getTime()
  if (diffMs > 0 && diffMs <= 24 * 3600 * 1000) {
    const totalMin = Math.max(1, Math.round(diffMs / 60000))
    const h = Math.floor(totalMin / 60)
    const m = totalMin % 60
    const span = h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`
    const clockText = isSameLocalCalendarDay(target, nowDate)
      ? `${pad2(target.getHours())}:${pad2(target.getMinutes())}`
      : formatShortDate(target)
    return `${t('agent.quotaResetsIn', { time: span })} (${clockText})`
  }
  return t('agent.quotaResetsAt', { time: formatShortDate(target) })
}

function formatNumberLocale(num) {
  const n = Number(num)
  if (!Number.isFinite(n)) return ''
  return n.toLocaleString()
}

function formatWindowRightHint(win) {
  if (win.remainingPercent != null) {
    return t('agent.quotaRemainingHint', { pct: formatPctNumber(win.remainingPercent) })
  }
  return ''
}

function formatResetCardLabel(card) {
  if (card.id === 'five_hour') return t('agent.quotaResetCard5h')
  if (card.id === 'weekly_limit') return t('agent.quotaResetCardWeek')
  return card.label || t('agent.quotaResetCardsTitle')
}

function formatResetCardCount(count) {
  if (count === null || count === undefined) return '—'
  return t('agent.quotaResetCardCount', { count })
}

function isCardUsable(card) {
  if (!card) return false
  if (card.claimable === false) return false
  return card.availableCount == null || Number(card.availableCount) > 0
}

function formatCardScopes(card) {
  const scopes = Array.isArray(card?.scopes) ? card.scopes : []
  if (!scopes.length) return ''
  const labels = scopes.map((raw) => {
    const s = String(raw || '').toLowerCase()
    if (s.includes('week')) return t('agent.quotaScopeWeekly')
    if (s.includes('5h') || s.includes('hour')) return t('agent.quotaScope5h')
    return raw
  })
  return [...new Set(labels)].join(' · ')
}

function formatCurrencyAmount(currency, rawAmount) {
  const curr = String(currency || '').toUpperCase()
  const num = Number(rawAmount)
  const formatted = Number.isFinite(num)
    ? (curr === 'POINTS' ? Math.round(num).toLocaleString() : num.toFixed(2))
    : String(rawAmount || '0')
  if (curr === 'POINTS') return t('agent.quotaPointsUnit', { amount: formatted })
  if (curr === 'CNY') return `¥${formatted}`
  if (curr === 'USD') return `$${formatted}`
  return `${formatted} ${currency || ''}`.trim()
}

function formatBalanceMain(item) {
  if (item?.unlimited) return t('agent.quotaUnlimitedPoints')
  return formatCurrencyAmount(item?.currency, item?.totalBalance)
}

function formatToppedUpLabel(item) {
  const amount = formatCurrencyAmount(item?.currency, item?.toppedUpBalance)
  if (item?.subKind === 'moonshot') return t('agent.quotaBalanceCash', { amount })
  return t('agent.quotaBalanceToppedUp', { amount })
}

function formatGrantedLabel(item) {
  const amount = formatCurrencyAmount(item?.currency, item?.grantedBalance)
  if (item?.subKind === 'moonshot') return t('agent.quotaBalanceVoucher', { amount })
  return t('agent.quotaBalanceGranted', { amount })
}

function formatFailureMessage(snap) {
  switch (snap?.reason) {
    case 'not_configured': return t('agent.quotaNotConfigured')
    case 'not_logged_in': return t('agent.quotaNotLoggedIn')
    case 'internal_proxy_admin_only': return t('agent.quotaInternalProxyHint')
    case 'workbuddy_account_unsupported': return t('agent.quotaWorkbuddyAccountHint')
    case 'auth_or_plan_mismatch': return t('agent.quotaAuthOrPlanMismatch')
    case 'rate_limited': return t('agent.quotaRateLimited')
    case 'network_error': return t('agent.quotaNetworkError')
    case 'parse_error': return t('agent.quotaParseError')
    default: return t('agent.quotaUnsupportedChannel')
  }
}
</script>

<style scoped>
.quota-popover-layer { position: static; }
.quota-popover-backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
  background: transparent;
}
.quota-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 56;
  width: 332px;
  max-width: calc(100vw - 24px);
  padding: 10px 12px 12px;
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  border: 1px solid var(--cc-border-strong);
  border-radius: 9px;
  box-shadow: 0 8px 24px var(--cc-shadow);
  outline: none;
}
.qp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--cc-border-light);
}
.qp-header-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.qp-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
  white-space: nowrap;
}
.qp-channel-tag {
  font-size: 10.5px;
  color: var(--cc-text-secondary);
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  border-radius: 4px;
  padding: 1px 5px;
  max-width: 118px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qp-header-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.qp-updated {
  font-size: 10.5px;
  color: var(--cc-text-dim);
  white-space: nowrap;
}
.qp-icon-btn,
.qp-close {
  border: none;
  background: transparent;
  color: var(--cc-text-muted);
  cursor: pointer;
  padding: 2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
}
.qp-close {
  font-size: 15px;
  line-height: 1;
  padding: 0 3px;
}
.qp-icon-btn:hover:not(:disabled),
.qp-close:hover {
  color: var(--cc-text);
  background: var(--cc-bg-secondary);
}
.qp-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.qp-refresh-icon.spinning {
  animation: qp-spin 0.85s linear infinite;
}
@keyframes qp-spin {
  to { transform: rotate(360deg); }
}

.qp-plan-banner {
  margin-top: 8px;
  padding: 6px 8px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.qp-plan-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.qp-plan-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
}
.qp-plan-badges {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.qp-plan-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--cc-primary);
  color: var(--cc-btn-primary-text, #fff);
  letter-spacing: 0.2px;
}
.qp-plan-badge.tier--ultra {
  background: #7c3aed;
  color: #fff;
}
.qp-plan-badge.tier--max {
  background: #d97706;
  color: #fff;
}
.qp-plan-badge.tier--standard {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
  border: 1px solid var(--cc-border-strong);
}

.qp-status-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-light);
  background: var(--cc-bg-elevated);
  color: var(--cc-text-secondary);
}
.qp-status-pill.status--active {
  color: #16a34a;
  border-color: rgba(22, 163, 74, 0.35);
}
.qp-status-pill.status--warning {
  color: #d97706;
  border-color: rgba(217, 119, 6, 0.35);
}
.qp-status-pill.status--exhausted,
.qp-status-pill.status--error {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.35);
}

.qp-plan-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.qp-plan-sub {
  font-size: 11px;
  color: var(--cc-text-dim);
}
.qp-pool-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.qp-pool-pill,
.qp-stale-pill {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-light);
  color: var(--cc-text-secondary);
}
.qp-stale-pill {
  color: #d97706;
}
.qp-plan-warning {
  font-size: 10.5px;
  color: #d97706;
  line-height: 1.35;
}

.qp-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 4px 8px;
  font-size: 12px;
  color: var(--cc-text-secondary);
}
.qp-spinner {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 2px solid var(--cc-border-strong);
  border-top-color: var(--cc-primary);
  animation: qp-spin 0.8s linear infinite;
}

.qp-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 9px;
}

/* 模型分组池（Antigravity / MindCraft Internal Pool） */
.qp-group-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qp-group-section + .qp-group-section {
  padding-top: 7px;
  border-top: 1px dashed var(--cc-border-light);
}
.qp-group-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.qp-group-section-title {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--cc-text-dim);
  letter-spacing: 0.2px;
}
.qp-group-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.qp-model-group {
  position: relative;
  z-index: 1;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.qp-model-group.has-open-models {
  z-index: 65;
}
.qp-model-group.unavailable {
  opacity: 0.72;
}
.qp-model-title-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex-wrap: wrap;
}
.qp-model-name {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cc-text);
}
.qp-model-count {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  line-height: 1.45;
  color: var(--cc-text-dim);
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-light);
  border-radius: 4px;
  padding: 0 5px;
  font-family: inherit;
}
.qp-model-count.is-interactive {
  cursor: pointer;
  color: var(--cc-text-secondary);
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}
.qp-model-count.is-interactive:hover,
.qp-model-count.is-interactive.is-open {
  border-color: var(--cc-primary);
  color: var(--cc-primary);
  background: var(--cc-primary-bg, var(--cc-bg-hover));
}
.qp-model-count.is-interactive.is-pinned {
  border-color: var(--cc-primary);
  color: var(--cc-primary);
  background: var(--cc-primary-bg, var(--cc-bg-hover));
  box-shadow: 0 0 0 1px var(--cc-primary);
}
.qp-model-chevron {
  flex-shrink: 0;
  opacity: 0.75;
  transition: transform 0.16s ease;
}
.qp-model-chevron.is-open {
  transform: rotate(180deg);
  opacity: 1;
}
.qp-shared-models-panel {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 66;
  box-sizing: border-box;
  width: 100%;
  padding: 7px 8px 8px;
  border-radius: 7px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-strong);
  box-shadow: 0 8px 22px var(--cc-shadow);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qp-shared-models-panel::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 8px;
}
.qp-shared-models-panel.placement--bottom {
  top: calc(100% + 4px);
}
.qp-shared-models-panel.placement--bottom::before {
  top: -8px;
}
.qp-shared-models-panel.placement--top {
  bottom: calc(100% + 4px);
}
.qp-shared-models-panel.placement--top::before {
  bottom: -8px;
}
.qp-shared-models-panel.is-pinned {
  border-color: var(--cc-primary);
}
.qp-shared-models-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--cc-border-light);
}
.qp-shared-models-title {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--cc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qp-shared-models-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.qp-shared-models-status {
  font-size: 9.5px;
  color: var(--cc-text-dim);
  white-space: nowrap;
}
.qp-shared-models-status.is-pinned {
  color: var(--cc-primary);
  font-weight: 600;
}
.qp-shared-models-close {
  border: none;
  background: transparent;
  color: var(--cc-text-muted);
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  padding: 0 2px;
  border-radius: 3px;
}
.qp-shared-models-close:hover {
  color: var(--cc-text);
  background: var(--cc-bg-secondary);
}
.qp-shared-models-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 6px;
  max-height: 180px;
  overflow-y: auto;
  padding-right: 1px;
  scrollbar-width: thin;
  scrollbar-color: var(--cc-scrollbar-thumb) transparent;
}
.qp-shared-models-grid::-webkit-scrollbar {
  width: 5px;
}
.qp-shared-models-grid::-webkit-scrollbar-track {
  background: transparent;
}
.qp-shared-models-grid::-webkit-scrollbar-thumb {
  background: var(--cc-scrollbar-thumb);
  border-radius: 999px;
}
.qp-shared-models-grid::-webkit-scrollbar-thumb:hover {
  background: var(--cc-scrollbar-thumb-hover, var(--cc-border-strong));
}
.qp-shared-model-item {
  min-width: 0;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--cc-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: border-color 0.14s ease, color 0.14s ease, background-color 0.14s ease;
}
.qp-shared-model-item:hover {
  border-color: var(--cc-border-strong);
  color: var(--cc-text);
  background: var(--cc-bg-tertiary);
}

/* 常规与智谱点数窗口 */
.qp-window {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.qp-window.unavailable {
  opacity: 0.72;
}
.qp-window-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.qp-window-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--cc-text-secondary);
}
.qp-window-stats {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.qp-points-pill {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  color: var(--cc-text-secondary);
}
.qp-points-pill.is-warning {
  color: #d97706;
  border-color: rgba(217, 119, 6, 0.35);
}
.qp-points-pill.is-danger {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.35);
}
.qp-window-pct {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.qp-window-pct.is-warning { color: #d97706; }
.qp-window-pct.is-danger { color: #dc2626; }
.qp-window-pct.is-muted { color: var(--cc-text-dim); font-weight: 400; }

.qp-progress-track {
  height: 6px;
  border-radius: 999px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  overflow: hidden;
}
.qp-model-group .qp-progress-track {
  background: var(--cc-bg-elevated);
}
.qp-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--cc-primary);
  transition: width 0.22s ease;
}
.qp-progress-fill.is-warning { background: #d97706; }
.qp-progress-fill.is-danger { background: #dc2626; }

.qp-window-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: var(--cc-text-dim);
}
.qp-reset-text.is-inactive {
  color: var(--cc-text-secondary);
}
.qp-points-text {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.qp-summary-box {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--cc-text-secondary);
  background: var(--cc-bg-secondary);
  border-radius: 6px;
  padding: 7px 8px;
}

/* 智谱重置卡库存 & Antigravity Banked Resets */
.qp-extra-section {
  padding-top: 8px;
  border-top: 1px solid var(--cc-border-light);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qp-extra-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.qp-extra-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cc-text-secondary);
}
.qp-last-reset {
  font-size: 10px;
  color: var(--cc-text-dim);
  font-variant-numeric: tabular-nums;
}

.qp-inventory-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.qp-inventory-card {
  padding: 5px 7px;
  border-radius: 6px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.qp-inventory-card.has-stock {
  border-color: var(--cc-border-strong);
}
.qp-inventory-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 11px;
  color: var(--cc-text-secondary);
}

.qp-banked-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.qp-banked-card {
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.qp-banked-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.qp-banked-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.qp-claim-pill {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-light);
}
.qp-claim-pill.is-ready {
  color: #16a34a;
  border-color: rgba(22, 163, 74, 0.35);
}
.qp-claim-pill.is-off {
  color: var(--cc-text-dim);
}
.qp-banked-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10px;
  color: var(--cc-text-dim);
}
.qp-reset-count {
  color: var(--cc-text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.qp-reset-exp,
.qp-extra-empty {
  font-size: 10px;
  color: var(--cc-text-dim);
}

/* Kimi 专属加油包钱包区块 */
.qp-wallet-card {
  padding: 7px 9px;
  border-radius: 6px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.qp-wallet-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.qp-wallet-status {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-light);
}
.qp-wallet-status.is-enabled {
  color: #16a34a;
  border-color: rgba(22, 163, 74, 0.35);
  background: var(--cc-bg-elevated);
}
.qp-wallet-status.is-disabled {
  color: var(--cc-text-dim);
  background: var(--cc-bg-elevated);
}
.qp-wallet-balance {
  font-size: 13px;
  font-weight: 700;
  color: var(--cc-text);
  font-variant-numeric: tabular-nums;
}

/* DeepSeek / Moonshot 按量付费现金账单大数字卡片 */
.qp-bill-card {
  padding: 10px 11px;
  border-radius: 8px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.qp-bill-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.qp-balance-label {
  font-size: 11px;
  color: var(--cc-text-dim);
}
.qp-bill-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-light);
  background: var(--cc-bg-elevated);
}
.qp-bill-tag.is-ok {
  color: #16a34a;
  border-color: rgba(22, 163, 74, 0.35);
}
.qp-bill-tag.is-low {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.35);
}
.qp-bill-hero {
  font-size: 20px;
  line-height: 1.2;
  font-weight: 700;
  color: var(--cc-text);
  font-variant-numeric: tabular-nums;
}
.qp-bill-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}
.qp-bill-pill {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--cc-bg-elevated);
  border: 1px solid var(--cc-border-light);
  color: var(--cc-text-secondary);
}

.qp-notice {
  margin-top: 9px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border-light);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qp-notice-text {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--cc-text-secondary);
}
.qp-notice-detail {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--cc-text-dim);
  word-break: break-word;
}
.qp-settings-btn {
  align-self: flex-start;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-bg-elevated);
  color: var(--cc-primary);
  border-radius: 5px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}
.qp-settings-btn:hover {
  background: var(--cc-bg-tertiary);
}
</style>
