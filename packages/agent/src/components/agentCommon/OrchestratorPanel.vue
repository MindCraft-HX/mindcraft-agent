<template>
  <div class="orch-panel">
    <div v-if="firstLoadDone && visibleRows.length === 0" class="orch-panel__empty">
      {{ $t('agent.orchPanelEmpty') }}
    </div>
    <div
      v-for="row in visibleRows"
      :key="row.provider + ':' + row.chatKey"
      class="orch-card"
      :class="{ 'is-running': row.running }"
    >
      <div class="orch-card__head">
        <span class="orch-card__provider" :class="`is-${row.provider}`">
          {{ getProviderShortName(row.provider) }}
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
          :placeholder="$t('agent.orchPanelRenamePlaceholder')"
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
        <span class="orch-card__status" :class="row.running ? 'is-running' : 'is-idle'">
          <span class="orch-card__dot"></span>{{ row.running ? $t('agent.orchPanelRunning') : $t('agent.orchPanelIdle') }}
          <span v-if="row.running && elapsedText(row)" class="orch-card__elapsed">{{ elapsedText(row) }}</span>
        </span>
        <!-- 派活收进卡片操作（监控为主）：hover 显示，点击展开内联输入 -->
        <button
          v-if="!row.running"
          type="button"
          class="orch-card__btn is-dispatch-toggle"
          :class="{ 'is-open': dispatchKey === rowKey(row) }"
          @click="toggleDispatch(row)"
        >{{ $t('agent.orchPanelDispatchTask') }}</button>
        <button
          v-if="canJumpToProvider(row.provider)"
          type="button"
          class="orch-card__btn"
          @click="$emit('jump', row)"
        >{{ $t('agent.orchPanelJump') }}</button>
        <button
          v-if="row.running"
          type="button"
          class="orch-card__btn is-danger"
          :disabled="stopping.has(rowKey(row))"
          @click="stopRow(row)"
        >{{ $t('agent.orchPanelStop') }}</button>
        <!-- beta.39 行管理：重命名（✎）+ 删除（×，两步确认防误触） -->
        <button
          v-if="renameKey !== rowKey(row)"
          type="button"
          class="orch-card__btn is-icon is-dispatch-toggle"
          :disabled="renaming.has(rowKey(row))"
          :title="$t('agent.orchPanelRename')"
          @click="startRename(row)"
        >✎</button>
        <button
          v-if="!row.running"
          type="button"
          class="orch-card__btn is-icon is-dispatch-toggle"
          :class="{ 'is-armed is-open': confirmDeleteKey === rowKey(row) }"
          :disabled="deleting.has(rowKey(row))"
          :title="confirmDeleteKey === rowKey(row) ? $t('agent.orchPanelDeleteConfirm') : $t('agent.orchPanelDelete')"
          @click="deleteRow(row)"
        >{{ confirmDeleteKey === rowKey(row) ? $t('agent.orchPanelDeleteConfirm') : '×' }}</button>
      </div>

      <div class="orch-card__activity" :title="activityText(row)">
        <span v-if="activityText(row)" class="orch-card__activity-text">{{ activityText(row) }}</span>
        <span v-else class="orch-card__activity-muted">—</span>
      </div>

      <div v-if="dispatchKey === rowKey(row)" class="orch-card__dispatch">
        <input
          class="orch-card__input"
          type="text"
          :value="drafts[rowKey(row)] || ''"
          :placeholder="$t('agent.orchPanelDispatchPlaceholder')"
          @input="setDraft(row, $event)"
          @keydown.enter.prevent="sendRow(row)"
          @keydown.esc.stop="dispatchKey = null"
        />
        <button
          type="button"
          class="orch-card__btn is-send"
          :disabled="!drafts[rowKey(row)]?.trim() || sending.has(rowKey(row))"
          @click="sendRow(row)"
        >{{ $t('agent.orchPanelDispatch') }}</button>
        <button type="button" class="orch-card__btn" @click="dispatchKey = null">{{ $t('common.cancel') }}</button>
      </div>
      <div v-if="errors[rowKey(row)]" class="orch-card__error">{{ errors[rowKey(row)] }}</div>
    </div>
  </div>
</template>

<script setup>
// 会话监控面板（前"指挥控制台"内容区，beta.24 起 header/折叠由 TopDock 统一持有）：
// 监控为主——每卡片显示运行状态/耗时/当前动作/最近输出；人工派活收进卡片
// 操作（hover「派任务」展开内联输入），复用 orchestrate_send / orchestrate_stop
// 全链路（busy 互斥、scan 认领、预激活、_orchestrated 气泡均生效）。
// 数据源（beta.30）：主进程编排活动登记表（orchestratorPanelSnapshot，跨项目、
// 跨 provider 的"最近编排会话"，3s 轮询）；跨项目行带项目 chip，派活/停止落
// 目标项目 cwd；本地已打开 chats 仅补充"当前动作/最新输出/耗时起点"（纯内存
// 计算），跨项目行无本地 chat，回落登记行 lastPrompt（beta.32 最近派发任务摘要）。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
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

const emit = defineEmits(['jump', 'running-count', 'count'])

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

// 运行耗时（本地有 chat 才有起点；秒级 tick 与 3s 快照共同驱动刷新）
function elapsedText(row) {
  const startedAt = activityByKey.value.get(row.chatKey)?.thinkingStart
  if (!startedAt) return ''
  const sec = Math.max(0, Math.floor((nowTick.value - startedAt) / 1000))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m${String(s).padStart(2, '0')}s`
}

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
  offOrchestratorActivityChanged?.()
  offOrchestratorActivityChanged = null
  if (confirmDeleteTimer) { clearTimeout(confirmDeleteTimer); confirmDeleteTimer = null }
  for (const t of errorTimers.values()) clearTimeout(t)
  errorTimers.clear()
})

defineExpose({ refresh })
</script>

<style scoped>
.orch-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.orch-panel__empty {
  color: var(--cc-text-muted);
  font-size: 12px;
  padding: 8px 4px;
  text-align: center;
}

.orch-card {
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-bg);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.orch-card.is-running { border-color: color-mix(in srgb, var(--cc-accent, #e8a23d) 55%, var(--cc-border)); }
.orch-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.orch-card__provider {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.4px;
  border-radius: 5px;
  padding: 1px 6px;
  border: 1px solid var(--cc-border);
  color: var(--cc-text-secondary);
}
.orch-card__provider.is-codex { color: #2f9e8f; border-color: rgba(47, 158, 143, 0.45); }
.orch-card__provider.is-claude { color: var(--cc-accent, #e8a23d); border-color: rgba(232, 162, 61, 0.45); }
.orch-card__provider.is-codebuddy { color: #5b8def; border-color: rgba(91, 141, 239, 0.45); }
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
.orch-card__status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
}
.orch-card__status.is-idle { color: var(--cc-text-muted); }
.orch-card__status.is-running { color: var(--cc-accent, #e8a23d); }
.orch-card__dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: currentColor;
}
.orch-card__status.is-running .orch-card__dot {
  animation: orch-pulse 1.2s ease-in-out infinite;
}
@keyframes orch-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.orch-card__elapsed {
  color: var(--cc-text-muted);
  font-variant-numeric: tabular-nums;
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
/* 派活入口收进卡片操作：默认半隐，hover/展开时全显（监控为主的视觉层级） */
.orch-card__btn.is-dispatch-toggle { opacity: 0; transition: opacity 0.12s ease; }
.orch-card:hover .orch-card__btn.is-dispatch-toggle,
.orch-card__btn.is-dispatch-toggle.is-open,
.orch-card:focus-within .orch-card__btn.is-dispatch-toggle { opacity: 1; }
/* beta.39 行管理：✎/× 图标按钮（窄），删除武装态保持常显 + 红底警示 */
.orch-card__btn.is-icon { padding: 2px 6px; line-height: 1.2; }
.orch-card__btn.is-icon.is-armed {
  color: #fff;
  background: #d9534f;
  border-color: #d9534f;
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
