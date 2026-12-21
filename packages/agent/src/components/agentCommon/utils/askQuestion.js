export function parseAgentAskQuestions(msg) {
  try {
    const obj = JSON.parse(msg?.text || '{}')
    const questions = Array.isArray(obj?.questions) ? obj.questions : []
    return questions.map(q => ({
      id: q?.id || '',
      prompt: q?.question || q?.prompt || '',
      header: q?.header || '',
      multiSelect: q?.multiSelect === true || q?.is_multi_select === true,
      options: Array.isArray(q?.options) ? q.options.map(option => (
        typeof option === 'string'
          ? { label: option, description: '', preview: '' }
          : {
              label: option?.label || '',
              description: option?.description || '',
              preview: option?.preview || '',
            }
      )) : [],
    }))
  } catch (_) {
    return []
  }
}
