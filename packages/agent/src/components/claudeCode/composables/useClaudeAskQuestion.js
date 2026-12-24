import { nextTick, ref } from 'vue'
import { parseAgentAskQuestions } from '../../agentCommon/utils/askQuestion.js'

export function parseClaudeAskQuestions(msg) {
  return parseAgentAskQuestions(msg)
}

export function findPendingClaudeAskMessage(tab) {
  const messages = Array.isArray(tab?.messages) ? tab.messages : []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    const name = String(msg?.toolName || '').toLowerCase()
    if (
      ['askuserquestion', 'ask_user_question'].includes(name) &&
      msg?.status === 'pending' &&
      !msg.askAnswered &&
      !msg.askCancelled &&
      msg.requestId
    ) return msg
  }
  return null
}

function questionKey(question, index) {
  return question?.prompt || question?.header || `q${index + 1}`
}

function formatAnswers(answers) {
  return Object.entries(answers).map(([key, value]) => `${key}: ${value}`).join('; ')
}

export function useClaudeAskQuestion({ getActiveTab, sendResponse, notifyError }) {
  const visible = ref(false)
  const questions = ref([])
  const toolMsg = ref(null)
  const dialogRef = ref(null)
  const answers = ref({})
  const responseError = ref('')

  function isActiveMessage(msg) {
    return Boolean(msg?.sessionId) && msg.sessionId === getActiveTab()?.sessionId
  }

  function show(msg, parsedQuestions = parseClaudeAskQuestions(msg)) {
    if (!msg || msg.status !== 'pending' || msg.askAnswered || msg.askCancelled || !isActiveMessage(msg)) return false
    if (!parsedQuestions.length) return false
    toolMsg.value = msg
    questions.value = parsedQuestions
    answers.value = { ...(msg.askDraftAnswers || {}) }
    responseError.value = msg.askResponseError || ''
    // 新交互默认留在消息流内联卡片中；只有 reopen（用户主动放大）才显示阅读窗。
    visible.value = false
    const answeredCount = Object.keys(answers.value).length
    nextTick(() => dialogRef.value?.reset?.(answeredCount))
    return true
  }

  function reopen(msg) {
    if (!show(msg, parseClaudeAskQuestions(msg))) return false
    msg.askDialogDismissed = false
    visible.value = true
    return true
  }

  async function submit(msg, submittedAnswers) {
    if (!msg?.requestId || msg.askSubmitting) return
    msg.askSubmitting = true
    msg.askResponseError = ''
    responseError.value = ''
    try {
      const result = await sendResponse({
        sessionId: msg.sessionId,
        requestId: msg.requestId,
        answers: { ...submittedAnswers },
      })
      if (!result?.ok) {
        const stale = result?.error === 'stale-request'
        const message = stale
          ? '该询问已失效，Claude 未收到回答。请重新发送消息。'
          : (result?.error || '回答提交失败，请重试。')
        msg.askResponseError = message
        responseError.value = message
        if (stale) {
          msg.status = 'error'
          visible.value = false
        }
        notifyError?.(message)
        return
      }
      msg.askAnswered = true
      msg.askAnswerText = formatAnswers(submittedAnswers)
      msg.askFinalAnswers = { ...submittedAnswers }
      msg.askDraftAnswers = null
      msg.askDialogDismissed = false
      msg.status = 'done'
      visible.value = false
    } catch (error) {
      const message = error?.message || '回答提交失败，请重试。'
      msg.askResponseError = message
      responseError.value = message
      notifyError?.(message)
    } finally {
      msg.askSubmitting = false
    }
  }

  async function cancel(msg) {
    if (!msg?.requestId || msg.askSubmitting) return
    msg.askSubmitting = true
    msg.askResponseError = ''
    responseError.value = ''
    try {
      const result = await sendResponse({
        sessionId: msg.sessionId,
        requestId: msg.requestId,
        cancelled: true,
      })
      if (!result?.ok) {
        const stale = result?.error === 'stale-request'
        const message = stale
          ? '该询问已失效，Claude 未收到操作。请重新发送消息。'
          : (result?.error || '操作提交失败，请重试。')
        msg.askResponseError = message
        responseError.value = message
        if (stale) {
          msg.status = 'error'
          visible.value = false
        }
        notifyError?.(message)
        return
      }
      msg.askCancelled = true
      msg.askDraftAnswers = null
      msg.askDialogDismissed = false
      msg.status = 'denied'
      visible.value = false
    } catch (error) {
      const message = error?.message || '操作提交失败，请重试。'
      msg.askResponseError = message
      responseError.value = message
      notifyError?.(message)
    } finally {
      msg.askSubmitting = false
    }
  }

  function setDraftAnswer(msg, question, option, index = 0) {
    if (!msg || msg.askSubmitting || msg.askAnswered || msg.askCancelled) return null
    const key = questionKey(question, index)
    const nextAnswers = { ...(msg.askDraftAnswers || {}), [key]: option.label }
    msg.askDraftAnswers = nextAnswers
    if (msg === toolMsg.value) answers.value = nextAnswers
    return nextAnswers
  }

  function answer(question, option) {
    const msg = toolMsg.value
    if (!msg || msg.askSubmitting) return
    const index = questions.value.indexOf(question)
    const nextAnswers = setDraftAnswer(msg, question, option, index < 0 ? 0 : index)
    if (!nextAnswers) return
    if (Object.keys(nextAnswers).length >= questions.value.length) {
      void submit(msg, nextAnswers)
    }
  }

  function close() {
    if (toolMsg.value) toolMsg.value.askDialogDismissed = true
    visible.value = false
  }

  function syncActiveTab() {
    const activeTab = getActiveTab()
    const pending = activeTab?.thinking ? findPendingClaudeAskMessage(activeTab) : null
    if (visible.value && toolMsg.value !== pending) visible.value = false
    if (pending) show(pending, parseClaudeAskQuestions(pending))
  }

  function deactivate() {
    visible.value = false
  }

  function activate() {
    // 切回会话只恢复内联待处理状态，不重新抢占焦点或自动弹窗。
    syncActiveTab()
  }

  return {
    visible,
    questions,
    dialogRef,
    toolMsg,
    responseError,
    submit,
    cancel,
    answer,
    setDraftAnswer,
    close,
    reopen,
    show,
    syncActiveTab,
    deactivate,
    activate,
  }
}
