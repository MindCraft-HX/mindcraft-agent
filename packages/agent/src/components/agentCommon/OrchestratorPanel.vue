<template>
  <div class="orch-panel">
    <div v-if="firstLoadDone && visibleRows.length === 0" class="orch-panel__empty">
      {{ tWithFallback('agent.orchPanelEmpty', '暂无编排活动：向其他会话派发任务后，这里会显示最近编排的会话（含跨项目）', 'No orchestration activity yet — sessions you dispatch to (including cross-project) will appear here') }}
    </div>
    <div
      v-for="row in visibleRows"
      :key="row.provider + ':' + row.chatKey"
      class="orch-card"
      :class="{ 'is-running': row.running, 'is-overtime': viewOf(row).overtime }"
    >
      <!-- 第一层：身份（Provider 徽章 / 跨项目标签 / 标题 / 模型·思考强度）+ 图标化操作栏 -->
      <div class="orch-card__head">
        <span class="orch-card__provider" :class="`is-${row.provider}`" :title="row.provider">
          <span class="orch-card__brand-dot" aria-hidden="true"></span>{{ getProviderShortName(row.provider) }}
        </span>
        <span
          v-if="row.cwd && row.cwd !== props.cwd"
          class="orch-card__project"
          :title="row.cwd"
        >{{ row.projectName || row.cwd }}</span>
        <!-- 重命名态：标题位替换为内联输入（Enter 确认 / Esc 取消） -->
        <input
          v-if="renameKey === rowKey(row)"
          ref="renameInputRef"
          class="orch-card__rename-input"
          type="text"
          :value="renameDraft"
          :placeholder="tWithFallback('agent.orchPanelRenamePlaceholder', '输入新名称，回车确认', 'New name, Enter to confirm')"
          @input="renameDraft = $event.target.value"
          @keydown.enter.prevent="confirmRename(row)"
          @keydown.esc.stop="cancelRename"
          @blur="confirmRename(row)"
        />
        <span v-else class="orch-card__title" :title="row.title">{{ row.title }}</span>
        <span
          v-if="row.model || row.effort"
          class="orch-card__model"
          :title="formatModelTooltip(row, k => $t(k))"
        >
          <span v-if="row.model" class="orch-card__model-name">{{ shortModelName(row.model) }}</span>
          <span v-if="row.model && row.effort" class="orch-card__model-sep">·</span>
          <span v-if="row.effort" class="orch-card__model-effort">{{ formatEffortLabel(row.effort, k => $t(k)) }}</span>
        </span>
        <!-- 图标化操作栏：跳转 / 运行中停止 常显；追派 / 改名 / 删除 hover 显示（监控为主） -->
        <div class="orch-card__actions">
          <button
            v-if="canJumpToProvider(row.provider)"
            type="button"
            class="orch-card__btn is-icon"
            :title="tWithFallback('agent.orchPanelJump', '跳转', 'Open')"
            :aria-label="tWithFallback('agent.orchPanelJump', '跳转', 'Open')"
            @click="$emit('jump', row)"
          >↗</button>
          <button
            v-if="row.running"
            type="button"
            class="orch-card__btn is-icon is-danger"
            :disabled="stopping.has(rowKey(row))"
            :title="tWithFallback('agent.orchPanelStop', '停止', 'Stop')"
            :aria-label="tWithFallback('agent.orchPanelStop', '停止', 'Stop')"
            @click="stopRow(row)"
          >■</button>
          <button
            v-if="!row.running"
            type="button"
            class="orch-card__btn is-icon is-reveal"
            :class="{ 'is-open': dispatchKey === rowKey(row) }"
            :title="tWithFallback('agent.orchPanelDispatchTask', '派任务', 'Dispatch')"
            :aria-label="tWithFallback('agent.orchPanelDispatchTask', '派任务', 'Dispatch')"
            @click="toggleDispatch(row)"
          >＋</button>
          <!-- beta.39 行管理：重命名（✎）+ 删除（×，两步确认防误触） -->
          <button
            v-if="renameKey !== rowKey(row)"
            type="button"
            class="orch-card__btn is-icon is-reveal"
            :disabled="renaming.has(rowKey(row))"
            :title="tWithFallback('agent.orchPanelRename', '重命名', 'Rename')"
            :aria-label="tWithFallback('agent.orchPanelRename', '重命名', 'Rename')"
            @click="startRename(row)"
          >✎</button>
          <button
            v-if="!row.running"
            type="button"
            class="orch-card__btn is-icon is-reveal"
            :class="{ 'is-armed is-open': confirmDeleteKey === rowKey(row) }"
            :disabled="deleting.has(rowKey(row))"
            :title="deleteTitle(row)"
            :aria-label="deleteTitle(row)"
            @click="deleteRow(row)"
          >{{ confirmDeleteKey === rowKey(row) ? deleteTitle(row) : '×' }}</button>
        </div>
      </div>

      <!-- 第二层：实时耗时 + 预期区间 + 底部 3px 渐进进度轨（零循环动画，1s tick + width 过渡） -->
      <div v-if="row.running || row.lastDurationMs > 0" class="orch-card__timeline">
        <template v-if="row.running">
          <span class="orch-card__status is-running">
            <span class="orch-card__dot" aria-hidden="true"></span>{{ tWithFallback('agent.orchPanelRunning', '运行中', 'Running') }}<span v-if="viewOf(row).elapsedText" class="orch-card__elapsed">{{ viewOf(row).elapsedText }}</span>
          </span>
          <span
            v-if="viewOf(row).eta"
            class="orch-card__eta"
            :class="{ 'is-overtime': viewOf(row).overtime }"
            :title="viewOf(row).etaTitle"
          >
            <svg
              class="orch-card__eta-icon"
              width="11"
              height="11"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6.1" />
              <path d="M8 4.6V8l2.3 1.5" />
            </svg>{{ viewOf(row).etaText }}
          </span>
        </template>
        <span v-else-if="row.lastDurationMs > 0" class="orch-card__status is-done">✓ {{ tWithFallback('agent.orchPanelLastDuration', '上轮耗时 {duration}', 'Last run {duration}', { duration: formatDuration(row.lastDurationMs) }) }}</span>
        <div
          v-if="row.running && viewOf(row).eta"
          class="orch-card__progress-track"
          :class="{ 'is-overtime': viewOf(row).overtime }"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="Math.round(viewOf(row).progressPercent)"
        >
          <span class="orch-card__progress-bar" :style="{ width: viewOf(row).progressPercent + '%' }"></span>
        </div>
      </div>

      <!-- 第三层：实时动作微视窗（本地流式活动 / 跨项目派发任务摘要） -->
      <div class="orch-card__activity" :title="activityText(row)">
        <span v-if="activityText(row)" class="orch-card__activity-text">{{ activityText(row) }}</span>
        <span v-else class="orch-card__activity-muted">—</span>
      </div>

      <div v-if="dispatchKey === rowKey(row)" class="orch-card__dispatch">
        <input
          class="orch-card__input"
          type="text"
          :value="drafts[rowKey(row)] || ''"
          :placeholder="tWithFallback('agent.orchPanelDispatchPlaceholder', '输入指令，发送到该会话…', 'Type an instruction to send…')"
          @input="setDraft(row, $event)"
          @keydown.enter.prevent="sendRow(row)"
          @keydown.esc.stop="dispatchKey = null"
        />
        <button
          type="button"
          class="orch-card__btn is-send"
          :disabled="!drafts[rowKey(row)]?.trim() || sending.has(rowKey(row))"
          @click="sendRow(row)"
        >{{ tWithFallback('agent.orchPanelDispatch', '发送', 'Send') }}</button>
        <button type="button" class="orch-card__btn" @click="dispatchKey = null">{{ tWithFallback('common.cancel', '取消', 'Cancel') }}</button>
      </div>
      <div v-if="errors[rowKey(row)]" class="orch-card__error">{{ errors[rowKey(row)] }}</div>
    </div>
  </div>
</template>

<script setup>
// 编排指挥舱（Mission Control）面板（前"指挥控制台"内容区，beta.24 起 header/折叠由 TopDock 统一持有）：
// 监控为主——双列自适应仪表盘微卡片，每卡片三层：身份 + 图标化操作 / 实时耗时 + 预期区间 +
// 渐进进度轨 / 实时动作微视窗；人工派活收进卡片操作（hover「＋」展开内联输入），复用
// orchestrate_send / orchestrate_stop 全链路（busy 互斥、scan 认领、预激活、_orchestrated 气泡均生效）。
// 数据源（beta.30）：主进程编排活动登记表（orchestratorPanelSnapshot，跨项目、
// 跨 provider 的"最近编排会话"，3s 轮询）；跨项目行带项目 chip，派活/停止落
// 目标项目 cwd；本地已打开 chats 仅补充"当前动作/最新输出/耗时起点"（纯内存
// 计算），跨项目行无本地 chat，回落登记行 lastPrompt（beta.32 最近派发任务摘要）。
import { computed, getCurrentInstance, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  buildProviderSessionDeleteCall,
  canJumpToProvider,
  getProviderRunMode,
  getProviderShortName,
} from './runtime/providerCapabilities.mjs'
import { effortLabelKey, shortModelName } from './utils/modelDisplay.mjs'
import { stripMarkdownForSingleLine } from './components/messages/tools/orchestratorCard.mjs'

const props = defineProps({
  cwd: { type: String, default: '' },
  // 当前（指挥）会话 chatKey：从面板列表中排除自身
  activeChatKey: { type: String, default: '' },
  // 当前项目的本 provider chats（仅用于活动摘要，不参与面板数据源）
  chats: { type: Array, default: () => [] },
  panelActive: { type: Boolean, default: true },
  expanded: { type: Boolean, default: true },
})

const emit = defineEmits([
  'jump', 'running-count', 'count',
  // 整体剩余预期（运行中子会话剩余时间最大值）：null = 当前无可估时的运行中会话
  'eta-summary',
])

// 文案兜底：语言包词条晚于组件合入时也不显示裸 key（沿用 ToolAgent 的全局 $t 探测方式，
// 不直接依赖 useI18n——裸挂载测试只注入 $t 也能渲染）
const i18nGlobal = getCurrentInstance()?.appContext?.config?.globalProperties || {}
function isZhLocale() {
  const rawLocale = i18nGlobal.$i18n?.locale
  const locale = typeof rawLocale === 'string' ? rawLocale : rawLocale?.value
  if (typeof locale === 'string' && locale) return locale.toLowerCase().startsWith('zh')
  return /[一-鿿]/.test(String(i18nGlobal.$t?.('agent.thinkingEffort') || ''))
}
function tWithFallback(key, zhFallback, enFallback = zhFallback, params = undefined) {
  // 先 $te 再 $t：词条尚未合入语言包时不触发 vue-i18n 的「key 缺失」告警
  // （行视图每秒重算，直接调 $t 会在开发模式逐秒刷警告）
  const translate = typeof i18nGlobal.$t === 'function' ? i18nGlobal.$t : null
  const exists = typeof i18nGlobal.$te === 'function' ? i18nGlobal.$te(key) : Boolean(translate)
  const resolved = translate && exists ? (params === undefined ? translate(key) : translate(key, params)) : ''
  if (resolved && resolved !== key) return String(resolved)
  const template = isZhLocale() ? zhFallback : enFallback
  return String(template).replace(/\{(\w+)\}/g, (match, name) => (
    params && name in params ? String(params[name]) : match
  ))
}

const POLL_INTERVAL_MS = 3000
const rows = shallowRef([])
// 空态只在首个快照完成后出现。不能用"每次刷新都翻转的 loading"控制空态：
// 3s 轮询会让空态节点随 loading 卸载/重挂，展开的空面板每 3s 抖一下（beta.51）。
const firstLoadDone = ref(false)
const drafts = ref({})   // rowKey -> 文本草稿（快照刷新不丢）
const errors = ref({})   // rowKey -> 错误文本
const sending = ref(new Set())
const stopping = ref(new Set())
const dispatchKey = ref(null) // 展开内联派活输入的卡片
// beta.39 行管理：重命名内联输入 + 删除两步确认
const renameKey = ref(null)
const renameDraft = ref('')
const renaming = ref(new Set())
const confirmDeleteKey = ref(null) // 第一击武装（变"确认删除？"），4s 超时还原
const deleting = ref(new Set())
let confirmDeleteTimer = null
let renameInputRef = ref(null)
let pollTimer = null
let errorTimers = new Map()
let elapsedTimer = null
let offOrchestratorActivityChanged = null
const nowTick = ref(Date.now())

function rowKey(row) { return row.provider + ':' + row.chatKey }

// 删除按钮文案：第一击武装后变"确认删除？"（两步确认），4s 超时还原
function deleteTitle(row) {
  return confirmDeleteKey.value === rowKey(row)
    ? tWithFallback('agent.orchPanelDeleteConfirm', '确认删除？', 'Confirm delete?')
    : tWithFallback('agent.orchPanelDelete', '删除会话（含底层 transcript，不可恢复）', 'Delete session (incl. transcript, irreversible)')
}

function formatEffortLabel(effort, tSimple) {
  const key = effortLabelKey(effort)
  return key ? tSimple(key) : String(effort || '').trim()
}

function formatModelTooltip(row, tSimple) {
  const parts = []
  if (row?.model) parts.push(row.model)
  if (row?.effort) parts.push(formatEffortLabel(row.effort, tSimple))
  return parts.join(' · ')
}

const visibleRows = computed(() => rows.value.filter(r => r.chatKey !== props.activeChatKey))
const runningCount = computed(() => visibleRows.value.filter(r => r.running).length)

watch(visibleRows, (list) => emit('count', Array.isArray(list) ? list.length : 0), { immediate: true })
watch(runningCount, (n) => emit('running-count', n), { immediate: true })

// 本地活动摘要：chatKey -> { text, thinkingStart }。
// 改为按定时 tick / 快照刷新采样而非 computed 深度追踪每条 chat.messages[].text，
// 避免后台流式输出每 chunk 反向触发编排面板全量重算与重渲。
const activityByKey = shallowRef(new Map())

function sampleActivityByKey() {
  const prev = activityByKey.value
  const map = new Map()
  let changed = false
  for (const chat of props.chats || []) {
    const key = typeof chat?.sessionId === 'string' ? chat.sessionId : ''
    if (!key) continue
    const msgs = chat.messages
    if (!Array.isArray(msgs) || msgs.length === 0) continue
    let text = ''
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m?.role === 'tool') { text = `🔧 ${m.toolName || m.rawType || 'tool'} · ${m.status || ''}`.trim(); break }
      if (m?.role === 'assistant' && typeof m.text === 'string' && m.text.trim()) {
        text = stripMarkdownForSingleLine(m.text).slice(0, 90)
        break
      }
    }
    const thinkingStart = chat.thinking ? (chat._thinkingStart || 0) : 0
    map.set(key, { text, thinkingStart })
    const old = prev.get(key)
    if (!old || old.text !== text || old.thinkingStart !== thinkingStart) changed = true
  }
  if (changed || map.size !== prev.size) {
    activityByKey.value = map
  }
}

sampleActivityByKey()
watch([rows, () => props.chats?.length || 0], () => sampleActivityByKey())

// 活动摘要：本地已打开的 chat 有实时"当前动作"（tool/assistant 流式内存）；
// 跨项目/跨 provider 行本地无 chat，回落登记行自带的最近派发任务摘要
// （beta.32，orchestrator.js recordOrchestratedTarget.lastPrompt）
function activityText(row) {
  return activityByKey.value.get(row.chatKey)?.text
    || (row.lastPrompt ? `📋 ${stripMarkdownForSingleLine(row.lastPrompt).slice(0, 90)}` : '')
}

// ── 实时耗时 + 预期区间（ETA）──
// 两个起点各司其职：
// - 耗时显示起点：本地 chat 的 thinkingStart 优先（跨智能体指挥 / AGY 里指挥 Claude Code 也
//   100% 实时跳秒），否则回落主进程快照的 runStartedAt（跨项目 / 跨 provider 行的唯一来源）；
// - 预期锚点：优先 runStartedAt（ETA 与同模型校准样本都按"派发 → done"度量，锚点必须一致）。
function elapsedStartOf(row) {
  return activityByKey.value.get(row.chatKey)?.thinkingStart || row.runStartedAt || 0
}
function etaStartOf(row) {
  return row.runStartedAt > 0 ? row.runStartedAt : (activityByKey.value.get(row.chatKey)?.thinkingStart || 0)
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m ${String(s).padStart(2, '0')}s`
}

// 渐进阻尼进度：0 → 预估秒数推进到 78%（先快后慢的阻尼曲线），预估 → 预估上限线性推进到 94%，
// 超过预估上限定格 96% 转柔和琥珀色（静态，零循环动画）
function progressPercentOf(etaElapsedMs, eta) {
  const estimateMs = eta.estimatedSeconds * 1000
  const limitMs = eta.maxMinutes * 60_000
  if (etaElapsedMs >= limitMs) return 96
  if (etaElapsedMs >= estimateMs) return 78 + 16 * ((etaElapsedMs - estimateMs) / Math.max(1, limitMs - estimateMs))
  const x = etaElapsedMs / Math.max(1, estimateMs)
  return 78 * (1 - (1 - x) * (1 - x))
}

const EMPTY_VIEW = Object.freeze({ elapsedText: '', eta: null, overtime: false, etaText: '', etaTitle: '', progressPercent: 0 })

function buildRowView(row, nowMs) {
  const eta = row.running && row.eta?.estimatedSeconds > 0 ? row.eta : null
  if (!eta) return { ...EMPTY_VIEW, elapsedText: row.running && elapsedStartOf(row) > 0 ? formatDuration(nowMs - elapsedStartOf(row)) : '' }
  const etaElapsedMs = Math.max(0, nowMs - etaStartOf(row))
  // 「超出预估」与整体剩余预期同口径：已运行时长超过预估上限（maxMinutes）
  const overtime = etaElapsedMs > eta.maxMinutes * 60_000
  const etaText = overtime
    ? tWithFallback('agent.orchPanelEtaOvertime', '已超出预估 · 仍在执行', 'Past estimate · still running')
    : tWithFallback('agent.orchPanelEta', '预计 ~{range}m', 'Est. ~{range}m', {
      range: eta.maxMinutes > eta.minMinutes ? `${eta.minMinutes}-${eta.maxMinutes}` : `${eta.minMinutes}`,
    })
  const etaTitle = eta.calibratedCount > 0
    ? tWithFallback('agent.orchPanelEtaTitleCalibrated', '已结合近期同模型实测耗时校准', 'Calibrated with recent measured runs of the same model')
    : tWithFallback('agent.orchPanelEtaTitle', '预期作业时间参考', 'Estimated job time, for reference')
  return {
    elapsedText: elapsedStartOf(row) > 0 ? formatDuration(nowMs - elapsedStartOf(row)) : '',
    eta,
    overtime,
    etaText,
    etaTitle,
    progressPercent: progressPercentOf(etaElapsedMs, eta),
  }
}

// 行视图每秒重算一次（模板只读，不在表达式里重复计算）
const rowViews = computed(() => {
  const nowMs = nowTick.value
  const map = new Map()
  for (const row of visibleRows.value) map.set(rowKey(row), buildRowView(row, nowMs))
  return map
})
function viewOf(row) { return rowViews.value.get(rowKey(row)) || EMPTY_VIEW }

// ── 整体剩余预期（顶栏胶囊 + @eta-summary）──
// 取并行子会话剩余时间（相对各自预估上限）的最大值，至少 1 分钟；全部超出则 overtime。
function etaSummaryOf(snapshot, nowMs) {
  let estimatedCount = 0
  let overtimeCount = 0
  let remainingMs = 0
  for (const row of snapshot) {
    const maxSec = Number(row?.eta?.maxMinutes) * 60
    if (!row?.running || !(row.runStartedAt > 0) || !(row.eta?.estimatedSeconds > 0) || !(maxSec > 0)) continue
    estimatedCount += 1
    const leftMs = row.runStartedAt + maxSec * 1000 - nowMs
    if (leftMs <= 0) overtimeCount += 1
    else remainingMs = Math.max(remainingMs, leftMs)
  }
  if (estimatedCount === 0) return { estimatedCount: 0, remainingMinutes: 0, overtime: false }
  if (overtimeCount === estimatedCount) return { estimatedCount, remainingMinutes: 0, overtime: true }
  return { estimatedCount, remainingMinutes: Math.max(1, Math.ceil(remainingMs / 60000)), overtime: false }
}
function etaSummaryText(summary) {
  if (summary.estimatedCount === 0) return ''
  return summary.overtime
    ? tWithFallback('agent.orchPanelEtaSummaryOvertime', '已超出预估', 'Past estimate')
    : tWithFallback('agent.orchPanelEtaSummary', '预计还需 ~{n}m', 'Est. ~{n}m left', { n: summary.remainingMinutes })
}

// 顶栏联动（零壳层改动）：TopDock provide('topDockSetTabMeta', (tabKey, meta) => 宿主 tabKey)。
// 面板只在所属 tab 展开时挂载，所以副标签交给 TopDock 持有；这里推送「按秒求值」的闭包，
// 折叠 / 切 tab 后面板卸载了，顶栏仍能自行续算剩余时间。宿主 tab 的 key 首次由 TopDock
// 解析并回传（壳层会话 tab 的 key 不是字面的 'orch'），之后一律按回传的 key 精确更新。
const setDockTabMeta = inject('topDockSetTabMeta', null)
let hostTabKey = ''
let lastEmittedEtaSignature = '' // 初值取"无可估时会话"的签名：挂载时不发无意义的 null

function publishEtaSummary({ live = isPollingEligible() } = {}) {
  const snapshot = visibleRows.value
  const summary = etaSummaryOf(snapshot, nowTick.value)
  // @eta-summary：有可估时的运行中子会话才给结论；文本变化才 emit（不逐秒刷屏）
  const payload = summary.estimatedCount > 0
    ? { text: etaSummaryText(summary), remainingMinutes: summary.remainingMinutes, overtime: summary.overtime, estimatedCount: summary.estimatedCount }
    : null
  const signature = payload ? `${payload.text}|${payload.overtime}|${payload.estimatedCount}` : ''
  if (signature !== lastEmittedEtaSignature) {
    lastEmittedEtaSignature = signature
    emit('eta-summary', payload)
  }
  if (!setDockTabMeta) return
  if (summary.estimatedCount === 0) {
    pushDockMeta(null)
    return
  }
  // 停止轮询 / 卸载后没有新数据：闭包只在预估计耗尽前有效，之后自动隐去（无数据源不挂过期结论）
  const liveUntilMs = Math.max(...snapshot
    .filter(row => row.running && row.runStartedAt > 0 && row.eta?.estimatedSeconds > 0)
    .map(row => row.runStartedAt + row.eta.maxMinutes * 60_000))
  pushDockMeta({
    subLabel: (nowMs) => ((!live && nowMs > liveUntilMs) ? '' : etaSummaryText(etaSummaryOf(snapshot, nowMs))),
  })
}
function pushDockMeta(meta) {
  const resolved = setDockTabMeta?.(hostTabKey || 'orch', meta)
  if (resolved) hostTabKey = resolved
}

watch(visibleRows, () => publishEtaSummary(), { immediate: true })

function toggleDispatch(row) {
  const key = rowKey(row)
  dispatchKey.value = dispatchKey.value === key ? null : key
}

function setDraft(row, ev) {
  drafts.value = { ...drafts.value, [rowKey(row)]: ev?.target?.value || '' }
}

function showError(row, text) {
  const key = rowKey(row)
  errors.value = { ...errors.value, [key]: String(text).slice(0, 160) }
  if (errorTimers.has(key)) clearTimeout(errorTimers.get(key))
  errorTimers.set(key, setTimeout(() => {
    const next = { ...errors.value }
    delete next[key]
    errors.value = next
    errorTimers.delete(key)
  }, 6000))
}

async function refresh() {
  // beta.30：快照数据源=主进程编排活动登记表；beta.37：按 props.cwd 过滤
  // 发起项目——只显示当前项目指挥的会话（含指挥到其他项目的目标行）
  if (!window.electronAPI?.orchestratorPanelSnapshot) {
    firstLoadDone.value = true
    return
  }
  try {
    const res = await window.electronAPI.orchestratorPanelSnapshot(props.cwd)
    rows.value = Array.isArray(res) ? res : []
  } catch (err) {
    // 快照失败保持旧数据，不打断面板（后台轮询失败不能让卡片闪没）
    console.warn('[orchestrator-panel] snapshot failed:', err?.message || err)
  } finally {
    firstLoadDone.value = true
  }
}

async function sendRow(row) {
  const key = rowKey(row)
  const prompt = (drafts.value[key] || '').trim()
  if (!prompt || row.running || sending.value.has(key)) return
  sending.value = new Set(sending.value).add(key)
  try {
    const res = await window.electronAPI.orchestratorPanelSend({
      // 跨项目行用目标自己的 cwd（transcript/物化落目标项目）
      cwd: row.cwd || props.cwd,
      // beta.37：发起面板项目（登记 byCwd，控制台按它过滤"当前项目指挥的会话"）
      originCwd: props.cwd,
      session: row.chatKey,
      prompt,
      provider: row.provider,
      ...(getProviderRunMode(row.provider) ? { runMode: getProviderRunMode(row.provider) } : {}),
    })
    const text = res?.content?.[0]?.text || ''
    if (res?.isError) {
      showError(row, text || 'send failed')
    } else {
      drafts.value = { ...drafts.value, [key]: '' }
      dispatchKey.value = null
      row.running = true
      rows.value = [...rows.value]
      void refresh()
    }
  } catch (err) {
    showError(row, err?.message || String(err))
  } finally {
    const next = new Set(sending.value)
    next.delete(key)
    sending.value = next
  }
}

async function stopRow(row) {
  const key = rowKey(row)
  if (stopping.value.has(key)) return
  stopping.value = new Set(stopping.value).add(key)
  try {
    const res = await window.electronAPI.orchestratorPanelStop({
      cwd: row.cwd || props.cwd,
      session: row.chatKey,
      provider: row.provider,
    })
    if (res?.isError) showError(row, res?.content?.[0]?.text || 'stop failed')
    else void refresh()
  } catch (err) {
    showError(row, err?.message || String(err))
  } finally {
    const next = new Set(stopping.value)
    next.delete(key)
    stopping.value = next
  }
}

// ── beta.39 行管理：重命名 / 删除 ────────────────────────────────
// 重命名：登记表 + SQLite（title_source='user'，扫描合并时 registry 优先，
// 侧栏/下次启动后的控制台同步显示新名）
function startRename(row) {
  renameKey.value = rowKey(row)
  renameDraft.value = row.title || ''
  nextTick(() => {
    const el = Array.isArray(renameInputRef.value) ? renameInputRef.value[0] : renameInputRef.value
    el?.focus()
    el?.select?.()
  })
}

function cancelRename() {
  renameKey.value = null
  renameDraft.value = ''
}

async function confirmRename(row) {
  const key = rowKey(row)
  if (renameKey.value !== key || renaming.value.has(key)) return
  const newName = renameDraft.value.trim()
  const oldName = row.title || ''
  if (!newName || newName === oldName) { cancelRename(); return }
  renaming.value = new Set(renaming.value).add(key)
  try {
    const res = await window.electronAPI.orchestratorPanelRenameSession({
      provider: row.provider,
      chatKey: row.chatKey,
      title: newName,
    })
    if (!res?.ok) {
      showError(row, res?.error || '重命名失败')
    } else {
      row.title = newName
      rows.value = [...rows.value]
      cancelRename()
      // degraded=登记表已改但 SQLite 写失败：提示但不回滚（显示已生效）
      if (res.degraded) showError(row, res.error || '已重命名（本次未持久化到会话库，重启后可能回退）')
    }
  } catch (err) {
    showError(row, err?.message || String(err))
  } finally {
    const next = new Set(renaming.value)
    next.delete(key)
    renaming.value = next
  }
}

// 删除：两步确认（第一击武装变"确认删除？"，4s 超时还原；第二击执行）。
// 链路：先 DELETE_SESSION_FILE（transcript + SQLite record + 运行回收，
// 双 provider 既有 IPC），再注销编排登记表（行消失 + 各窗口清内存 chats）
async function deleteRow(row) {
  const key = rowKey(row)
  if (deleting.value.has(key)) return
  if (confirmDeleteKey.value !== key) {
    confirmDeleteKey.value = key
    if (confirmDeleteTimer) clearTimeout(confirmDeleteTimer)
    confirmDeleteTimer = setTimeout(() => { confirmDeleteKey.value = null }, 4000)
    return
  }
  if (confirmDeleteTimer) { clearTimeout(confirmDeleteTimer); confirmDeleteTimer = null }
  confirmDeleteKey.value = null
  deleting.value = new Set(deleting.value).add(key)
  try {
    // 1) 按注册声明删除底层会话产物；尚未落盘时跳过，异常不阻断登记注销。
    const deleteCall = buildProviderSessionDeleteCall(row)
    if (deleteCall) {
      try {
        await window.electronAPI?.[deleteCall.api]?.(...deleteCall.args)
      } catch (_) {}
    }
    // 2) 注销编排登记表（内部兜底拒绝运行中目标 + 广播各窗口清 chats）
    const res = await window.electronAPI.orchestratorPanelDeleteSession({
      provider: row.provider,
      chatKey: row.chatKey,
    })
    if (!res?.ok) {
      showError(row, res?.error || '删除失败')
      return
    }
    rows.value = rows.value.filter(r => rowKey(r) !== key)
    void refresh()
  } catch (err) {
    showError(row, err?.message || String(err))
  } finally {
    const next = new Set(deleting.value)
    next.delete(key)
    deleting.value = next
  }
}

function isPollingEligible() {
  if (!props.panelActive || !props.expanded) return false
  if (typeof document !== 'undefined' && document.hidden) return false
  return true
}

function stopTimers() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null }
}

function syncPollingLifecycle({ immediateRefresh = true } = {}) {
  // 轮询资格变化 → 顶栏胶囊的闭包同步在"实时续算 / 有界只读"间切换
  publishEtaSummary()
  if (!isPollingEligible()) {
    stopTimers()
    return
  }
  if (immediateRefresh) {
    nowTick.value = Date.now()
    sampleActivityByKey()
    void refresh()
  }
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      if (document.hidden) return
      void refresh()
    }, POLL_INTERVAL_MS)
  }
  if (!elapsedTimer) {
    elapsedTimer = setInterval(() => {
      if (document.hidden) return
      nowTick.value = Date.now()
      sampleActivityByKey()
    }, 1000)
  }
}

function onVisibilityChange() {
  syncPollingLifecycle({ immediateRefresh: true })
}

watch(
  () => [props.panelActive, props.expanded],
  ([active, expanded], [prevActive, prevExpanded] = []) => {
    const becameVisible = Boolean(active && expanded) && !(prevActive && prevExpanded)
    syncPollingLifecycle({ immediateRefresh: becameVisible })
  },
)

watch(() => props.cwd, () => {
  if (isPollingEligible()) void refresh()
})

// 面板经 TopDock 内容区挂载：仅在 panelActive && expanded && !document.hidden 时刷新 + 轮询，隐藏/折叠时立即停表
onMounted(() => {
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  offOrchestratorActivityChanged = window.electronAPI?.onOrchestratorActivityChanged?.(() => {
    if (isPollingEligible()) void refresh()
  }) || null
  syncPollingLifecycle({ immediateRefresh: true })
})

onBeforeUnmount(() => {
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  stopTimers()
  // 卸载后无数据源：顶栏胶囊退化为有界只读闭包（预估计耗尽即自动隐去），不留下过期结论
  publishEtaSummary({ live: false })
  offOrchestratorActivityChanged?.()
  offOrchestratorActivityChanged = null
  if (confirmDeleteTimer) { clearTimeout(confirmDeleteTimer); confirmDeleteTimer = null }
  for (const t of errorTimers.values()) clearTimeout(t)
  errorTimers.clear()
})

defineExpose({ refresh })
</script>

<style scoped>
/* Mission Control 双列自适应仪表盘：宽屏多会话并排，窄屏自动回落单列 */
.orch-panel {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 8px;
}
.orch-panel__empty {
  grid-column: 1 / -1;
  color: var(--cc-text-muted);
  font-size: 12px;
  padding: 8px 4px;
  text-align: center;
}

.orch-card {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-bg);
  padding: 8px 10px 9px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.orch-card.is-running {
  border-color: color-mix(in srgb, var(--cc-accent, #e8a23d) 55%, var(--cc-border));
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--cc-accent, #e8a23d) 10%, transparent);
}
.orch-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
/* 四家统一品牌色徽章（左侧品牌色微圆点 + 高辨识胶囊） */
.orch-card__provider {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.4px;
  border-radius: 5px;
  padding: 1.5px 7px;
  border: 1px solid var(--cc-border);
  color: var(--cc-text-secondary);
  background: color-mix(in srgb, var(--cc-text-muted) 6%, transparent);
}
.orch-card__brand-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
.orch-card__provider.is-codex { color: #2f9e8f; border-color: rgba(47, 158, 143, 0.45); background: rgba(47, 158, 143, 0.08); }
.orch-card__provider.is-claude { color: var(--cc-accent, #e8a23d); border-color: rgba(232, 162, 61, 0.45); background: rgba(232, 162, 61, 0.08); }
.orch-card__provider.is-antigravity { color: #5B7CFA; border-color: rgba(91, 124, 250, 0.45); background: rgba(91, 124, 250, 0.08); }
.orch-card__provider.is-codebuddy { color: #2E90FA; border-color: rgba(46, 144, 250, 0.45); background: rgba(46, 144, 250, 0.08); }
/* 跨项目行 chip（beta.30）：目标会话不在当前项目时标注来源项目 */
.orch-card__project {
  flex: none;
  max-width: 120px;
  font-size: 10px;
  color: var(--cc-text-muted);
  border: 1px dashed var(--cc-border);
  border-radius: 5px;
  padding: 1px 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-card__title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-card__model {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 170px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  font-size: 10.5px;
  white-space: nowrap;
}
.orch-card__model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
}
.orch-card__model-sep {
  flex-shrink: 0;
  opacity: 0.55;
}
.orch-card__model-effort {
  flex-shrink: 0;
  font-weight: 600;
  color: var(--cc-tool-color-agent, var(--cc-primary, var(--cc-text-secondary)));
}
.orch-card__actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
}

/* 第二层：耗时 + 预期区间 + 进度轨 */
.orch-card__timeline {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 16px;
}
.orch-card__status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.orch-card__status.is-done { color: var(--cc-text-muted); }
.orch-card__status.is-running { color: var(--cc-accent, #e8a23d); }
/* 运行中状态点：静态高亮（零循环动画） */
.orch-card__dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: currentColor;
  flex: none;
}
.orch-card__elapsed {
  color: var(--cc-text-muted);
  font-variant-numeric: tabular-nums;
}
.orch-card__eta {
  flex: none;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 7px;
  border-radius: 8px;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--cc-text-secondary);
  background: color-mix(in srgb, var(--cc-text-muted) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--cc-text-muted) 18%, transparent);
}
/* 超出预估：温和琥珀色提示，不报错不焦虑 */
.orch-card__eta.is-overtime {
  color: #c98a2e;
  background: rgba(232, 162, 61, 0.10);
  border-color: rgba(232, 162, 61, 0.30);
}
.orch-card__eta-icon {
  flex-shrink: 0;
  opacity: 0.85;
}
/* 底部 3px 渐进进度轨：宽度由 1s tick 驱动 + 线性过渡衔接，无循环动画 */
.orch-card__progress-track {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: color-mix(in srgb, var(--cc-text-muted) 12%, transparent);
}
.orch-card__progress-bar {
  display: block;
  height: 100%;
  background: color-mix(in srgb, var(--cc-accent, #e8a23d) 70%, transparent);
  transition: width 1s linear;
}
.orch-card__progress-track.is-overtime .orch-card__progress-bar {
  background: rgba(232, 162, 61, 0.45);
}

.orch-card__btn {
  flex: none;
  font-size: 11px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  border-radius: 6px;
  padding: 2px 8px;
  cursor: pointer;
}
.orch-card__btn:hover:not(:disabled) { color: var(--cc-text); border-color: var(--cc-text-muted); }
.orch-card__btn:disabled { opacity: 0.5; cursor: default; }
.orch-card__btn.is-danger { color: #d9534f; border-color: rgba(217, 83, 79, 0.45); }
.orch-card__btn.is-send { color: var(--cc-accent, #e8a23d); border-color: rgba(232, 162, 61, 0.45); }
/* 次要操作（追派 / 改名 / 删除）默认半隐，hover / 展开 / 焦点时全显（监控为主的视觉层级） */
.orch-card__btn.is-reveal { opacity: 0; transition: opacity 0.12s ease; }
.orch-card:hover .orch-card__btn.is-reveal,
.orch-card__btn.is-reveal.is-open,
.orch-card:focus-within .orch-card__btn.is-reveal { opacity: 1; }
/* 图标按钮：窄、等宽、易点；删除武装态保持常显 + 红底警示 */
.orch-card__btn.is-icon {
  min-width: 22px;
  height: 20px;
  padding: 0 6px;
  line-height: 1.2;
  font-size: 12px;
  text-align: center;
}
.orch-card__btn.is-icon.is-armed {
  color: #fff;
  background: #d9534f;
  border-color: #d9534f;
  font-size: 11px;
}
.orch-card__rename-input {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-accent, #e8a23d);
  border-radius: 6px;
  padding: 2px 8px;
  outline: none;
}

/* 第三层：实时动作微视窗 */
.orch-card__activity {
  font-size: 11px;
  color: var(--cc-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-height: 14px;
}
.orch-card__activity-muted { color: var(--cc-text-muted); }

.orch-card__dispatch {
  display: flex;
  gap: 6px;
  align-items: center;
}
.orch-card__input {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--cc-text);
  background: var(--cc-bg-secondary);
  border: 1px solid var(--cc-border);
  border-radius: 6px;
  padding: 4px 8px;
  outline: none;
}
.orch-card__input:focus { border-color: var(--cc-accent, #e8a23d); }
.orch-card__input:disabled { opacity: 0.55; }
.orch-card__error {
  font-size: 11px;
  color: #d9534f;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
