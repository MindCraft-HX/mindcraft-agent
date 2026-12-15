/**
 * 任务结束提示取证（beta.51）。
 *
 * 背景：用户反馈"任务结束时提示状态和提示音时有时无"，而提示链路此前不留
 * 任何事实——闸门是否放行、音频上下文有没有恢复、完成提醒为什么没置，事后
 * 都无从判断。这里把这几个事实点单向 send 给主进程，由主进程白名单过滤后
 * 追加到 logs/agent-run-lifecycle.log（512KB × 2 轮转，上限不变）。
 *
 * 约束：只记录，不参与任何提醒判定；发送失败一律吞掉，绝不能影响提醒本身。
 * 不上报任何密钥 / 路径 / 消息内容。
 */

function send(payload) {
  try {
    window.electronAPI?.logNotifyDiagnostic?.(payload)
  } catch (_) {
    // 取证失败不能影响提醒本身
  }
}

/** 事件时间戳 → 面板处理时刻的延迟（ms）；无有效时间戳时不记。 */
function eventAgeMs(event) {
  const at = Date.parse(event?.timestamp)
  return Number.isFinite(at) ? Math.max(0, Date.now() - at) : undefined
}

function pageState() {
  if (typeof document === 'undefined') return { vis: undefined, focus: undefined }
  return {
    vis: document.visibilityState,
    focus: typeof document.hasFocus === 'function' ? document.hasFocus() : undefined,
  }
}

/** 面板处理一条结束事件时的基础事实（默认 gate = ok，即闸门放行）。 */
export function soundDiagnostic(panel, event) {
  return {
    event: 'ui:notify-sound',
    panel,
    agent: event?.agent,
    chatKey: event?.chatKey,
    kind: event?.terminal?.kind,
    hasOut: event?.terminal?.hasAssistantOutput !== false,
    gate: 'ok',
    ageMs: eventAgeMs(event),
    ...pageState(),
  }
}

/**
 * 闸门未放行（not-eligible / duplicate）：没响的原因可能就在这里。
 * 每次结束还会收到一条 agent.run.done（按设计就不放行）——它不是"没响"的线索，不记。
 */
export function logSoundGate(panel, event, gate) {
  if (event?.domain !== 'agent.turn.terminal') return
  send({ ...soundDiagnostic(panel, event), gate })
}

/** 提示音实际走到播放时的事实：由 playToneSequence 填好后在结束时上报。 */
export function logSoundPlayed(facts) {
  send({ event: 'ui:notify-sound', ...facts })
}

/**
 * 完成提醒（任务栏闪烁 + Tab 高亮）的判定事实。
 * notified = 本次是否真的置了提醒。
 */
export function logTaskDone({ agent, chatKey, reason, hasTab, hasOwner, ownerActive, panelActive, notified }) {
  send({
    event: 'ui:task-done',
    agent,
    chatKey,
    reason,
    hasTab,
    hasOwner,
    ownerActive,
    panelActive,
    notified,
  })
}
