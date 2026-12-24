<template>
  <CliAgentPanelShell
    ref="panelRef"
    :profile="shellProfile"
    :settings-component="APISetting"
    :message-item-component="ClaudeMessageItem"
  >
    <!-- 保留 Claude 私有 above-dock 扩展位，但不再渲染重复定位条。
         旧 v-if="pendingInteraction" 与 panelRef.value?.jumpToMessage?.(msg.id, { behavior: 'smooth' })
         已由 CliAgentPanelShell 的四家共用定位条统一承接。 -->
    <template #above-dock></template>
    <template #dialogs>
      <ManagePlugins :ref="setPluginsRef" api-prefix="plugins" @plugin-toggled="onCommandsChanged" />
      <ManageSkills :ref="setSkillsRef" api-prefix="skills" :cwd="activeCwd" @skills-changed="onCommandsChanged" />
      <AskQuestionDialog
        ref="askDialogRef"
        :visible="askDialogVisible"
        :questions="askDialogQuestions"
        :themeClass="themeClass"
        :submitting="Boolean(askDialogToolMsg?.askSubmitting)"
        :responseError="askDialogResponseError"
        @answer="handleAskDialogAnswer"
        @cancel="handleAskDialogCancel(askDialogToolMsg)"
        @close="handleAskDialogClose"
      />
      <PlanReviewDialog
        :visible="planReviewVisible"
        :plan="planReviewPlan"
        :planFilePath="planReviewFilePath"
        :themeClass="themeClass"
        :submitting="planReviewSubmitting"
        :responseError="planReviewResponseError"
        @accept="handlePlanAccept"
        @reject="handlePlanReject"
        @feedback="handlePlanFeedback"
        @close="closePlanReview"
      />
    </template>
  </CliAgentPanelShell>
</template>

<script setup>
import { computed, inject, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, provide, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import CliAgentPanelShell from '../agentCommon/components/CliAgentPanelShell.vue'
import ManagePlugins from '../agentCommon/components/managers/ManagePlugins.vue'
import ManageSkills from '../agentCommon/components/managers/ManageSkills.vue'
import { resolveToolMeta } from '../agentCommon/tools/toolMeta.js'
import { playAskSound } from '../agentCommon/utils/playAskSound.js'
import { cleanNotificationSummaryText, sendAgentDesktopNotification } from '../agentCommon/utils/desktopNotification.mjs'
import { createMetricsDedupTracker } from '../agentCommon/utils/metricsDedupHelper.js'
import APISetting from './components/APISetting.vue'
import AskQuestionDialog from './components/messages/AskQuestionDialog.vue'
import PlanReviewDialog from './components/messages/PlanReviewDialog.vue'
import ClaudeMessageItem from './components/messages/MessageItem.vue'
import { claudePanelProfile } from './panelProfile.mjs'
import {
  buildClaudeShellProfile,
  disposeClaudeShellAdapters,
} from './shellAdapters.mjs'
import {
  bindClaudeRuntime,
  claudeRuntime,
  clearClaudeDoneMetricsRetry,
  findChatBySessionId,
  getActiveProject,
  getActiveTab,
  nextMessageId,
  saveHistoryNow,
  touchTab,
  loadClaudeSupportedModels,
} from './utils/claudePanelRuntime.mjs'
import { configureClaudeHistoryMessages } from './utils/claudeHistoryMessages.mjs'
import { makeClaudeToolMessage } from './utils/claudeToolMessage.mjs'
import { markClaudeStreamActivity } from './utils/claudeRuntimeState.mjs'
import {
  useClaudeAskQuestion,
} from './composables/useClaudeAskQuestion.js'
import {
  useClaudePlanReview,
} from './composables/useClaudePlanReview.js'
import { useClaudeThemeStore } from '../../stores/claudeTheme.js'

defineOptions({ name: 'claudeCode' })

const { t } = useI18n()
const claudeTheme = useClaudeThemeStore()
const themeClass = computed(() => `cc-theme-${claudeTheme.theme}`)
const panelRef = ref(null)
const shellProfile = buildClaudeShellProfile(claudePanelProfile)
const codehubOpenSharedSettings = inject('codehubOpenSharedSettings', null)

const askDialogRef = ref(null)

// ── 工具匹配器（历史归一化用）────────────────────────────────────────────
function isWriteTool(name) { return resolveToolMeta(name).group === 'write' }
function isEditTool(name) { return resolveToolMeta(name).group === 'edit' }
function isBashTool(name) {
  if (!name) return false
  const n = String(name).toLowerCase()
  return n === 'bash' || n === 'shell' || n === 'execute' || n === 'powershell' || n === 'run_command'
}
function isReadTool(name) { return resolveToolMeta(name).group === 'read' }
function inferToolFailureFromText(text) {
  if (!text || typeof text !== 'string') return false
  const s = text.toLowerCase()
  if (s.includes('eacces') || s.includes('eperm')) return true
  if (s.includes('permission denied')) return true
  if (s.includes("haven't granted") || s.includes('尚未授予') || s.includes('未授予')) return true
  if (s.includes('requested permissions')) return true
  if (s.includes('outside the workspace') || s.includes('not allowed to')) return true
  if (s.includes('enoent')) return true
  return false
}

configureClaudeHistoryMessages({
  t,
  getCwd: () => getActiveProject()?.cwd || '',
  isWriteTool,
  isEditTool,
  isBashTool,
  isReadTool,
  inferToolFailureFromText,
})

bindClaudeRuntime({
  getShellExposed: () => panelRef.value,
  t,
  metricsDedupTracker: createMetricsDedupTracker(),
  openSettings: () => {
    if (codehubOpenSharedSettings) codehubOpenSharedSettings('claudeCode')
    else if (typeof claudeRuntime.openStandaloneSettings === 'function') claudeRuntime.openStandaloneSettings()
  },
})

// ── AskUserQuestion / PlanReview 弹窗（壳不承接，留在 Claude 面板）────────────
const {
  visible: askDialogVisible,
  questions: askDialogQuestions,
  toolMsg: askDialogToolMsg,
  responseError: askDialogResponseError,
  submit: submitAskAnswers,
  cancel: handleAskDialogCancel,
  answer: handleAskDialogAnswer,
  setDraftAnswer,
  close: handleAskDialogClose,
  reopen: reopenAskDialog,
  show: showAskDialog,
  syncActiveTab: syncActiveAskDialog,
  deactivate: deactivateAskDialog,
  activate: activateAskDialog,
} = useClaudeAskQuestion({
  getActiveTab: () => getActiveTab(),
  sendResponse: payload => window.electronAPI.claudeAskQuestionResponse(payload),
  notifyError: message => ElMessage.error(message),
})
provide('reopenAskDialog', reopenAskDialog)
provide('claudeAskActions', {
  updateDraft: (msg, question, option, index) => setDraftAnswer(msg, question, option, index),
  submitAnswer: (msg, answers) => submitAskAnswers(msg, answers),
  skipQuestion: msg => handleAskDialogCancel(msg),
  openZoomDialog: msg => reopenAskDialog(msg),
})

const {
  visible: planReviewVisible,
  plan: planReviewPlan,
  planFilePath: planReviewFilePath,
  submitting: planReviewSubmitting,
  responseError: planReviewResponseError,
  getPlanData: getInlinePlanData,
  show: showPlanReview,
  reopen: reopenPlanReview,
  close: closePlanReview,
  finish: finishPlanReview,
  syncActiveTab: syncActivePlanReview,
  deactivate: deactivatePlanReview,
  activate: activatePlanReview,
} = useClaudePlanReview({
  getActiveTab: () => getActiveTab(),
  sendResponse: payload => window.electronAPI.claudePlanReviewResponse(payload),
  onAccepted: (msg) => {
    const tab = findChatBySessionId(msg.sessionId)
    if (!tab) return
    tab.runMode = 'edit_automatically'
    saveHistoryNow()
  },
  notifyError: message => ElMessage.error(message),
})
provide('reopenPlanReview', reopenPlanReview)
provide('claudePlanActions', {
  getPlanData: msg => getInlinePlanData(msg),
  acceptPlan: msg => finishPlanReview({ type: 'accept' }, msg),
  rejectPlan: msg => finishPlanReview({ type: 'reject' }, msg),
  submitFeedback: (msg, feedback) => finishPlanReview({ type: 'feedback', feedback }, msg),
  openZoomPlan: msg => reopenPlanReview(msg),
})

function handlePlanAccept() {
  void finishPlanReview({ type: 'accept' })
}
function handlePlanReject() {
  void finishPlanReview({ type: 'reject' })
}
function handlePlanFeedback(feedbackText) {
  void finishPlanReview({ type: 'feedback', feedback: feedbackText })
}

watch(
  () => getActiveTab()?.sessionId,
  () => {
    nextTick(() => {
      syncActiveAskDialog?.()
      syncActivePlanReview?.()
    })
  },
)

// ── 本地命令打开的管理弹窗实例 ────────────────────────────────────────────
function setPluginsRef(el) { claudeRuntime.managerRefs.plugins = el }
function setSkillsRef(el) { claudeRuntime.managerRefs.skills = el }
const activeCwd = computed(() => {
  const project = getActiveProject()
  if (!project) return ''
  const tab = getActiveTab()
  return tab?.cwd || project.cwd || ''
})
async function onCommandsChanged() {
  try {
    await claudePanelProfile.refreshSlashCommands({
      project: getActiveProject(),
      tab: getActiveTab(),
      t,
    })
  } catch (_) {}
}

// ── 额外事件：EarlyCliSession / AskQuestion / PlanReview ──────────────────
let offEarlyCliSession = null
let offAskQuestion = null
let offPlanReview = null

function bindClaudeExtraEvents() {
  const api = window.electronAPI
  if (!api) return
  offEarlyCliSession = api.onClaudeAgentEarlyCliSession?.((data) => {
    claudeRuntime.stream?.onEarlyCliSession?.(data)
  })
  function notifyClaudeInteractivePrompt({
    sessionId = '',
    subKind = 'question',
    requestId = '',
    summaryText = '',
  } = {}) {
    const projectsList = claudeRuntime.history?.projects?.value || []
    const ownerProject = projectsList.find(p => (p?.chats || []).some(c => c.sessionId === sessionId)) || null
    const ownerTab = ownerProject?.chats?.find(c => c.sessionId === sessionId) || null
    const activeProj = getActiveProject()
    const activeTabObj = getActiveTab()
    const activeAgentKey = typeof window !== 'undefined' ? (window.__mindcraftActiveAgentKey || '') : ''
    const isBackgroundSession = Boolean(activeAgentKey && activeAgentKey !== 'claudeCode')
      || (ownerProject ? ownerProject.id !== activeProj?.id : false)
      || (sessionId ? activeTabObj?.sessionId !== sessionId : false)
    void playAskSound({ isBackgroundSession })
    const statusKey = subKind === 'plan'
      ? 'settings.desktopNotifyStatusPlan'
      : 'settings.desktopNotifyStatusQuestion'
    sendAgentDesktopNotification({
      kind: 'ask',
      subKind,
      agentTitle: 'Claude Code',
      cwd: ownerProject?.cwd || ownerTab?.cwd || '',
      projectName: ownerProject?.name || '',
      sessionTitle: ownerTab?.title || ownerTab?.name || '',
      statusLabel: t(statusKey),
      summaryText,
      bodyText: t('settings.desktopNotifyPendingApproval'),
      agentKey: 'claudeCode',
      projectId: ownerProject?.id || '',
      chatId: ownerTab?.id || '',
      chatKey: sessionId || '',
      requestId,
      isBackgroundSession,
    })
  }
  offAskQuestion = api.onClaudeAgentAskQuestion?.((data) => {
    const toolMsg = claudeRuntime.stream?.onAgentAskQuestion?.(data)
    if (data?.expired) {
      syncActiveAskDialog()
      return
    }
    const firstQuestion = Array.isArray(data?.questions) && data.questions[0]
      ? cleanNotificationSummaryText(data.questions[0].question || data.questions[0].header || '')
      : ''
    notifyClaudeInteractivePrompt({
      sessionId: toolMsg?.sessionId || data?.sessionId || '',
      subKind: 'question',
      requestId: data?.requestId || data?.toolUseId || '',
      summaryText: firstQuestion,
    })
    if (toolMsg && toolMsg.sessionId === getActiveTab()?.sessionId) showAskDialog(toolMsg)
  })
  offPlanReview = api.onClaudeAgentPlanReview?.((data) => {
    if (data?.expired) return
    notifyClaudeInteractivePrompt({
      sessionId: data?.sessionId || '',
      subKind: 'plan',
      requestId: data?.requestId || data?.toolUseId || '',
      summaryText: cleanNotificationSummaryText(data?.plan || ''),
    })
    const tab = (claudeRuntime.history?.projects?.value || [])
      .flatMap(p => p.chats || [])
      .find(c => c.sessionId === data.sessionId)
    if (!tab) return
    markClaudeStreamActivity(tab, data)
    const toolMsg = data.toolUseId
      ? tab.messages.find(msg => msg?.role === 'tool' && msg.toolUseId === data.toolUseId)
      : null
    const createToolMessage = makeClaudeToolMessage(nextMessageId)
    const reviewMsg = toolMsg || createToolMessage({
      toolName: data.toolName || 'exitplanmode',
      status: 'running',
      toolUseId: data.toolUseId || null,
      sessionId: data.sessionId,
      text: JSON.stringify(data.input || { plan: data.plan, planFilePath: data.planFilePath }, null, 2),
      expanded: true,
    })
    reviewMsg.status = 'pending'
    reviewMsg.requestId = data.requestId
    reviewMsg.sessionId = data.sessionId
    reviewMsg.planReview = true
    reviewMsg.expanded = true
    if (!toolMsg) tab.messages.push(reviewMsg)
    touchTab(tab)
    if (tab.sessionId === getActiveTab()?.sessionId) showPlanReview(reviewMsg)
    claudeRuntime.tabs?.scrollBottom?.(tab.id)
  })
}

onMounted(() => {
  bindClaudeExtraEvents()
  void loadClaudeSupportedModels()
})

onActivated(() => {
  activateAskDialog()
  activatePlanReview()
})

onDeactivated(() => {
  deactivateAskDialog()
  deactivatePlanReview()
})

onUnmounted(() => {
  try { if (typeof offEarlyCliSession === 'function') offEarlyCliSession() } catch (_) {}
  try { if (typeof offAskQuestion === 'function') offAskQuestion() } catch (_) {}
  try { if (typeof offPlanReview === 'function') offPlanReview() } catch (_) {}
  offEarlyCliSession = null
  offAskQuestion = null
  offPlanReview = null
  for (const sessionId of claudeRuntime.doneMetricsRetryTimers.keys()) clearClaudeDoneMetricsRetry(sessionId)
  claudeRuntime.managerRefs.plugins = null
  claudeRuntime.managerRefs.skills = null
  disposeClaudeShellAdapters()
})

const projectTabData = computed(() => panelRef.value?.projectTabData || [])
const activeProjectId = computed(() => panelRef.value?.activeProjectId || null)
const ready = computed(() => Boolean(panelRef.value?.ready))

defineExpose({
  projectTabData,
  activeProjectId,
  ready,
  createProject: (...args) => panelRef.value?.createProject(...args),
  switchProject: (...args) => panelRef.value?.switchProject(...args),
  deleteProject: (...args) => panelRef.value?.deleteProject(...args),
  refreshSessions: (...args) => panelRef.value?.refreshSessions(...args),
  cancelScheduledRefresh: (...args) => panelRef.value?.cancelScheduledRefresh(...args),
})
</script>
