'use strict'

function createAskQuestionPermissionResult(input, response, {
  cancelledRequest,
  userDeclined,
} = {}) {
  if (response === cancelledRequest) {
    return { behavior: 'deny', message: 'Interactive request cancelled' }
  }
  if (response === userDeclined) {
    return {
      behavior: 'deny',
      message: '用户选择暂不回答该问题，请基于已有信息继续，不要再次询问同一问题。',
    }
  }
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return { behavior: 'deny', message: 'Invalid AskUserQuestion answers' }
  }
  return { behavior: 'allow', updatedInput: { ...input, answers: response } }
}

function createToolPermissionResult(input, allowed, deniedMessage) {
  return allowed
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: deniedMessage }
}

module.exports = {
  createAskQuestionPermissionResult,
  createToolPermissionResult,
}
