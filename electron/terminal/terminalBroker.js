'use strict'

/**
 * main 侧 terminal broker（设计 6.2/6.3）——授权、renderer owner mapping、
 * terminal descriptor、active id 和 host 生命周期的唯一事实源。
 *
 * 边界：
 * - 本模块是纯状态机，不 import electron/node-pty；IPC 接线在 T3
 *   （terminalIpc.js）。调用方必须保证 viewId 已按 event.sender 解析——
 *   broker 不信任 renderer 自报的 owner，T3 会把 webContents.id 绑定到
 *   已注册 view，renderer 无法伪造他人 viewId。
 * - cwd 只来自 authorized workspace registry（resolveWorkspace 注入），
 *   不接受 renderer 自报 cwd；cwdToken 一次性 + 短时 + 绑定
 *   ownerHostWindowId/ownerTerminalViewId/workspaceKey。
 * - 输出只单播给 owner terminal view（pushToView），控制面投影
 *   TERMINAL_VIEW_STATE 给 owner 窗口的 workbench renderer
 *   （pushToRenderer）；不向其他窗口/视图广播。
 * - 旧 hostEpoch 的事件一律丢弃；host 崩溃时全部 descriptor 标 crashed
 *   并投影，V1 不自动恢复 shell。
 * - 日志只记录分类与非敏感短标识（设计 6.4.10）：不记录输入/输出内容、
 *   完整 cwd、token 值或命令历史。
 */

const { PROTOCOL_VERSION, LIMITS, TerminalProtocolError, validateHostCommand, validateHostEvent } = require('./terminalHostProtocol')
const { validateCwd, validateWorkspaceKey, validateRequestId, validateViewId } = require('./terminalValidation')
const { resolveShellCandidates } = require('./shellResolver')

// wire 字符串与 packages/agent/shared/ipcChannels.js 的 CORE_CHANNELS
// 保持一致（terminalIpc/terminalPreload 用同一组常量收发）——改动任一侧
// 都会被 tests/terminal-channels-parity.test.cjs 拦下。
const BROKER_CHANNELS = Object.freeze({
  // broker -> terminal view（单播）
  CREATE_GRANT: 'terminal-create-grant',
  ACTIVATE: 'terminal-activate',
  DATA: 'terminal-data',
  EXIT: 'terminal-exit',
  HOST_CRASHED: 'terminal-host-crashed',
  // broker -> workbench renderer（控制面投影，按 owner 窗口单播）
  VIEW_STATE: 'terminal-view-state',
})

function defaultCreateId() {
  let counter = 0
  return prefix => `${prefix}-${Date.now().toString(36)}-${(++counter).toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function createTerminalBroker({
  sendToHost,
  pushToView,
  pushToRenderer,
  resolveWorkspace,
  validateCwdImpl = cwd => validateCwd(cwd),
  now = () => Date.now(),
  createId = defaultCreateId(),
  tokenTtlMs = LIMITS.TOKEN_TTL_MS,
  perWindowLimit = LIMITS.MAX_TERMINALS_PER_WINDOW,
  globalLimit = LIMITS.MAX_TERMINALS_GLOBAL,
  platform = process.platform,
  env = process.env,
  logger = () => {},
} = {}) {
  if (typeof sendToHost !== 'function' || typeof pushToView !== 'function' || typeof pushToRenderer !== 'function') {
    throw new Error('terminal broker requires sendToHost/pushToView/pushToRenderer ports')
  }
  if (typeof resolveWorkspace !== 'function') {
    throw new Error('terminal broker requires an authorized workspace resolver')
  }

  /** Map<viewId, { viewId, viewEpoch, ownerHostWindowId, terminalIds: string[], activeTerminalId: string|null }> */
  const views = new Map()
  /** Map<terminalId, descriptor> */
  const terminals = new Map()
  /** Map<`${viewId}::${requestId}`, token>（双击/重试去重） */
  const grantTokensByRequest = new Map()
  /** Map<token, { token, viewId, requestId, ownerHostWindowId, workspaceKey, cwd, label, expiresAt }> */
  const grantsByToken = new Map()

  let hostEpoch = 1

  function fail(code, message) {
    logger({ kind: 'terminal-reject', code })
    throw new TerminalProtocolError(code, message)
  }

  function getView(viewId) {
    const view = views.get(viewId)
    if (!view) fail('unknown-view', 'terminal view is not registered')
    return view
  }

  function getOwnedTerminal(viewId, terminalId) {
    const descriptor = terminals.get(String(terminalId || ''))
    if (!descriptor || descriptor.ownerTerminalViewId !== viewId) {
      fail('not-owner', 'terminal does not belong to this view')
    }
    return descriptor
  }

  function sendCommand(command) {
    // broker 出口统一过 schema：坏 cols/rows、超长 data 在状态变更前就被拒绝
    sendToHost(validateHostCommand({ version: PROTOCOL_VERSION, hostEpoch, ...command }))
  }

  function liveTerminalCount() {
    let count = 0
    for (const descriptor of terminals.values()) {
      if (descriptor.status === 'creating' || descriptor.status === 'running') count += 1
    }
    return count
  }

  function liveTerminalCountForWindow(windowId) {
    let count = 0
    for (const descriptor of terminals.values()) {
      if (descriptor.ownerHostWindowId === windowId && (descriptor.status === 'creating' || descriptor.status === 'running')) {
        count += 1
      }
    }
    return count
  }

  function pushViewState(view) {
    pushToRenderer(view.ownerHostWindowId, {
      channel: BROKER_CHANNELS.VIEW_STATE,
      viewId: view.viewId,
      // 轻量投影：无 cwd、无输入输出（设计 6.3 TERMINAL_VIEW_STATE）。
      // E 线：补 workspaceKey（renderer 按当前项目过滤 tab；只单播给 owner
      // 窗口 renderer，owner 已持当前 workspaceKey，无新增泄露）
      terminals: view.terminalIds
        .map(id => terminals.get(id))
        .filter(Boolean)
        .map(descriptor => ({
          terminalId: descriptor.terminalId,
          title: descriptor.title,
          status: descriptor.status,
          workspaceKey: descriptor.workspaceKey,
        })),
      activeTerminalId: view.activeTerminalId,
    })
  }

  function removeTerminal(descriptor, { notifyView = true } = {}) {
    terminals.delete(descriptor.terminalId)
    const view = views.get(descriptor.ownerTerminalViewId)
    if (!view) return
    view.terminalIds = view.terminalIds.filter(id => id !== descriptor.terminalId)
    // 每项目活跃槽：被删终端若是该项目的上次活跃，清掉该槽
    if (view.activeByWorkspace.get(descriptor.workspaceKey) === descriptor.terminalId) {
      view.activeByWorkspace.delete(descriptor.workspaceKey)
    }
    if (view.activeTerminalId === descriptor.terminalId) {
      // 只回退到同一项目的剩余终端，绝不跨项目跳到别的项目会话
      //（每项目独立终端语义，验收 E 线）
      const sameWorkspace = view.terminalIds.filter(id => {
        const other = terminals.get(id)
        return other && other.workspaceKey === descriptor.workspaceKey
      })
      view.activeTerminalId = sameWorkspace.length > 0 ? sameWorkspace[sameWorkspace.length - 1] : null
      // 同项目回退：terminal view 必须切到新 active 的缓冲（不 push ACTIVATE
      // 则 xterm 仍停在已退出会话，active id 与缓冲脱节）。reap/destroy 走
      // notifyView=false，由调用方自己管理投影/生命周期，不额外发。
      if (notifyView && view.activeTerminalId) {
        pushToView(view.viewId, { channel: BROKER_CHANNELS.ACTIVATE, terminalId: view.activeTerminalId })
      }
    }
    if (notifyView) pushViewState(view)
  }

  function evictExpiredGrants() {
    const cutoff = now()
    for (const [token, grant] of grantsByToken) {
      if (grant.expiresAt <= cutoff) {
        grantsByToken.delete(token)
        grantTokensByRequest.delete(`${grant.viewId}::${grant.requestId}`)
        // 同步清 per-workspace 待签发标记：该 grant 已作废，后续激活可重签
        const view = views.get(grant.viewId)
        if (view && view.pendingByWorkspace.get(grant.workspaceKey) === grant.requestId) {
          view.pendingByWorkspace.delete(grant.workspaceKey)
        }
      }
    }
  }

  // ---- view 生命周期（T3 由 terminalViewManager 驱动） ----

  function registerView({ viewId, viewEpoch, ownerHostWindowId }) {
    validateViewId(viewId)
    validateViewId(ownerHostWindowId)
    if (typeof viewEpoch !== 'number' || !Number.isInteger(viewEpoch) || viewEpoch < 1) {
      fail('schema', 'invalid viewEpoch')
    }
    const existing = views.get(viewId)
    if (existing && existing.viewEpoch !== viewEpoch) {
      // 同一 viewId 的新 epoch = 旧 view 已销毁重建：旧 PTY 全部回收
      destroyView(existing, { reason: 'view-recreated' })
    }
    // activeByWorkspace：每项目上次活跃终端（E 线：每项目独立终端语义）——
    // 切回某项目时恢复其会话，而不是全局单个 active 槽
    // pendingByWorkspace：每项目未消费 grant 的 requestId（duplicate-create
    // 去重——连续/并发 activateWorkspace 不得为同一项目签发两个 token）
    const view = { viewId, viewEpoch, ownerHostWindowId, terminalIds: [], activeTerminalId: null, activeByWorkspace: new Map(), pendingByWorkspace: new Map() }
    views.set(viewId, view)
    return { ...view, terminalIds: [], activeTerminalId: null }
  }

  function destroyView(viewOrId, { reason = 'view-destroyed' } = {}) {
    const view = typeof viewOrId === 'string' ? views.get(viewOrId) : viewOrId
    if (!view) return false
    logger({ kind: 'terminal-view-destroy', reason })
    for (const id of [...view.terminalIds]) {
      const descriptor = terminals.get(id)
      if (!descriptor) continue
      if (descriptor.status === 'creating' || descriptor.status === 'running') {
        sendCommand({ type: 'kill', terminalId: id })
      }
      removeTerminal(descriptor, { notifyView: false })
    }
    for (const [key, token] of grantTokensByRequest) {
      if (key.startsWith(`${view.viewId}::`)) {
        grantTokensByRequest.delete(key)
        grantsByToken.delete(token)
      }
    }
    views.delete(view.viewId)
    return true
  }

  function destroyWindow(windowId) {
    let destroyed = 0
    for (const view of [...views.values()]) {
      if (view.ownerHostWindowId === windowId && destroyView(view, { reason: 'window-destroyed' })) destroyed += 1
    }
    return destroyed
  }

  // ---- 控制面（workbench renderer -> broker；viewId/windowId 由 T3 按 sender 绑定） ----

  function requestCreateGrant({ viewId, requestId, workspaceKey }) {
    const view = getView(viewId)
    validateRequestId(requestId)
    validateWorkspaceKey(workspaceKey)
    evictExpiredGrants()

    const requestKey = `${viewId}::${requestId}`
    const existingToken = grantTokensByRequest.get(requestKey)
    if (existingToken && grantsByToken.has(existingToken)) {
      // 同一 requestId 重试幂等：重发同一 token，不重复占额度
      pushToView(viewId, { channel: BROKER_CHANNELS.CREATE_GRANT, requestId, cwdToken: existingToken })
      return { status: 'duplicate', requestId }
    }
    if (grantsByToken.size >= LIMITS.MAX_PENDING_GRANTS) fail('limit', 'too many pending grants')
    if (liveTerminalCountForWindow(view.ownerHostWindowId) >= perWindowLimit) fail('limit', 'per-window terminal limit')
    if (liveTerminalCount() >= globalLimit) fail('limit', 'global terminal limit')

    const workspace = resolveWorkspace(workspaceKey)
    if (!workspace || !workspace.cwd) fail('workspace-not-authorized', 'workspaceKey is not registered')
    let cwd
    try {
      cwd = validateCwdImpl(workspace.cwd)
    } catch {
      fail('cwd-invalid', 'workspace cwd is no longer a valid directory')
    }

    const token = createId('cwd')
    const grant = {
      token,
      viewId,
      requestId,
      ownerHostWindowId: view.ownerHostWindowId,
      workspaceKey,
      cwd,
      label: typeof workspace.label === 'string' && workspace.label ? workspace.label.slice(0, LIMITS.MAX_LABEL_CHARS) : workspaceKey.slice(0, LIMITS.MAX_LABEL_CHARS),
      expiresAt: now() + tokenTtlMs,
    }
    grantsByToken.set(token, grant)
    grantTokensByRequest.set(requestKey, token)
    // 登记 per-workspace 待签发标记（duplicate-create 去重依据）
    view.pendingByWorkspace.set(workspaceKey, requestId)
    pushToView(viewId, { channel: BROKER_CHANNELS.CREATE_GRANT, requestId, cwdToken: token })
    return { status: 'granted', requestId }
  }

  function selectTerminal({ viewId, terminalId }) {
    const view = getView(viewId)
    const descriptor = getOwnedTerminal(viewId, terminalId)
    if (view.activeTerminalId === terminalId) return { status: 'noop' }
    view.activeTerminalId = terminalId
    view.activeByWorkspace.set(descriptor.workspaceKey, terminalId)
    pushToView(viewId, { channel: BROKER_CHANNELS.ACTIVATE, terminalId })
    pushViewState(view)
    return { status: 'selected' }
  }

  function killActive({ viewId, workspaceKey }) {
    const view = getView(viewId)
    if (!view.activeTerminalId) return { status: 'noop' }
    const descriptor = terminals.get(view.activeTerminalId)
    if (!descriptor) return { status: 'noop' }
    // E 线（每项目独立终端）：kill 只对当前项目的 active 生效。切项目后
    // activeTerminalId 可能仍指向上一项目的会话（active seam）——不加守卫
    // 会在新项目里把别人项目的终端杀掉。workspaceKey 缺省（e2e 裸调用/旧
    // 调用方）保持旧行为：杀当前 active。
    if (workspaceKey != null) {
      validateWorkspaceKey(workspaceKey)
      if (descriptor.workspaceKey !== workspaceKey) {
        return { status: 'noop', reason: 'workspace-mismatch' }
      }
    }
    if (descriptor.status === 'creating' || descriptor.status === 'running') {
      sendCommand({ type: 'kill', terminalId: descriptor.terminalId })
    }
    return { status: 'kill-requested', terminalId: view.activeTerminalId }
  }

  /**
   * E 线（每项目独立终端）：切到某项目时恢复其上次活跃终端，无则自动建首个。
   * - 已存在该项目终端 → 选中（activeByWorkspace 记忆的项目内上次活跃，否则
   *   该项目最新），发 ACTIVATE 切 xterm 缓冲 + 投影。
   * - 不存在且 autoCreate → 复用 grant 流程（token → view 消费 → spawn），
   *   requestId 由 main 侧生成（renderer 无需先 know 无终端）。
   * - 不存在且 !autoCreate → { status: 'empty' }。
   * 限额/权限检查由 requestCreateGrant 兜底（per-window 8 / global 16）。
   */
  function activateWorkspace({ viewId, workspaceKey, autoCreate = true }) {
    const view = getView(viewId)
    validateWorkspaceKey(workspaceKey)
    // 先驱逐过期 grant：pending 检查不会命中已作废的 requestId（否则过期
    // token 的 pending 标记会残留，导致后续激活永远复用失效 grant）
    evictExpiredGrants()
    const candidates = view.terminalIds
      .map(id => terminals.get(id))
      .filter(descriptor => descriptor && descriptor.workspaceKey === workspaceKey)
    if (candidates.length > 0) {
      const remembered = view.activeByWorkspace.get(workspaceKey)
      const target = candidates.some(descriptor => descriptor.terminalId === remembered)
        ? remembered
        : candidates[candidates.length - 1].terminalId
      if (view.activeTerminalId !== target) {
        view.activeTerminalId = target
        view.activeByWorkspace.set(workspaceKey, target)
        pushToView(viewId, { channel: BROKER_CHANNELS.ACTIVATE, terminalId: target })
        pushViewState(view)
      }
      return { status: 'selected', terminalId: target }
    }
    if (!autoCreate) return { status: 'empty' }
    // duplicate-create 去重：同项目已有未消费 grant（连续/并发切换）时复用其
    // requestId，不重复签发第二个 token——否则一次切换会 spawn 出两个同项目终端
    const pending = view.pendingByWorkspace.get(workspaceKey)
    if (pending) {
      return { status: 'creating', requestId: pending, grantStatus: 'pending' }
    }
    const requestId = createId('ws-activate')
    const granted = requestCreateGrant({ viewId, requestId, workspaceKey })
    return { status: 'creating', requestId, grantStatus: granted.status }
  }

  /**
   * E 线（项目关闭回收）：杀掉并移除该项目在本视图的全部终端，释放
   * per-window 8 上限。kill 是异步的（host 稍后 exit 事件对已移除终端
   * 报 unknown-terminal，自然忽略）；active 若属于被回收项目则回退到
   * 同项目剩余（已空 → null，renderer 处于终端模式时自动重建）。
   */
  function reapWorkspace({ viewId, workspaceKey }) {
    const view = getView(viewId)
    validateWorkspaceKey(workspaceKey)
    let count = 0
    for (const id of [...view.terminalIds]) {
      const descriptor = terminals.get(id)
      if (!descriptor || descriptor.workspaceKey !== workspaceKey) continue
      if (descriptor.status === 'creating' || descriptor.status === 'running') {
        sendCommand({ type: 'kill', terminalId: id })
      }
      removeTerminal(descriptor, { notifyView: false })
      count += 1
    }
    view.activeByWorkspace.delete(workspaceKey)
    // 项目已关闭：其未消费 grant 一并作废（标记清除，待签发表不再指向它）
    view.pendingByWorkspace.delete(workspaceKey)
    if (view.activeTerminalId && !terminals.has(view.activeTerminalId)) {
      view.activeTerminalId = null
    }
    pushViewState(view)
    return { status: 'reaped', count }
  }

  function getViewState(viewId) {
    const view = getView(viewId)
    return {
      viewId,
      terminals: view.terminalIds
        .map(id => terminals.get(id))
        .filter(Boolean)
        .map(descriptor => ({
          terminalId: descriptor.terminalId,
          title: descriptor.title,
          status: descriptor.status,
          workspaceKey: descriptor.workspaceKey,
        })),
      activeTerminalId: view.activeTerminalId,
    }
  }

  // ---- 数据面（terminal view -> broker -> host） ----

  function handleViewCreate({ viewId, requestId, cwdToken, cols, rows }) {
    const view = getView(viewId)
    validateRequestId(requestId)
    evictExpiredGrants()
    const grant = grantsByToken.get(String(cwdToken || ''))
    if (!grant || grant.viewId !== viewId || grant.requestId !== requestId || grant.expiresAt <= now()) {
      fail('grant-invalid', 'cwdToken is invalid, expired, or bound to another view/request')
    }
    // A1-1：签发时检查过限额，但签发与真正 spawn 之间可能消耗大量 grant
    // （grant 囤积：每签发一个 token 若之前 live count 为 0，就能绕开 8/16
    // 上限拿到 32 个 token）。此处对真正的 PTY 创建再复核一次限额，超限
    // 拒绝且不消费 token（token 自然过期，无法囤积 spawn）。
    if (liveTerminalCountForWindow(view.ownerHostWindowId) >= perWindowLimit) fail('limit', 'per-window terminal limit')
    if (liveTerminalCount() >= globalLimit) fail('limit', 'global terminal limit')
    // 一次性 token：先消费再校验其余字段，失败也不可重放
    grantsByToken.delete(grant.token)
    grantTokensByRequest.delete(`${grant.viewId}::${grant.requestId}`)

    const terminalId = createId('term')
    // 先过 schema 再落 descriptor：坏 cols/rows 不得留下半初始化 Map entry
    // （设计 9.3：spawn 超时不保留半初始化 entry）
    const createCommand = validateHostCommand({
      version: PROTOCOL_VERSION,
      hostEpoch,
      type: 'create',
      terminalId,
      cwd: grant.cwd,
      cols,
      rows,
      shellCandidates: resolveShellCandidates({ platform, env }),
    })
    const descriptor = {
      terminalId,
      hostEpoch,
      ownerTerminalViewId: viewId,
      ownerHostWindowId: view.ownerHostWindowId,
      workspaceKey: grant.workspaceKey,
      cwd: grant.cwd,
      label: grant.label,
      title: grant.label,
      shell: '',
      status: 'creating',
      createdAt: now(),
      exitCode: null,
    }
    terminals.set(terminalId, descriptor)
    view.terminalIds.push(terminalId)
    view.activeTerminalId = terminalId
    // E 线：该项目上次活跃槽同步到新终端（切回项目时恢复本会话）
    view.activeByWorkspace.set(descriptor.workspaceKey, terminalId)
    // grant 已消费 → 清 per-workspace 待签发标记（该 workspace 现在有终端，
    // 后续 activateWorkspace 走 candidates 分支）
    view.pendingByWorkspace.delete(descriptor.workspaceKey)
    sendToHost(createCommand)
    pushViewState(view)
    return { status: 'creating', terminalId }
  }

  function handleViewAttach({ viewId, terminalId, lastSeq }) {
    getOwnedTerminal(viewId, terminalId)
    sendCommand({ type: 'attach', terminalId, lastSeq })
    return { status: 'attach-forwarded' }
  }

  function handleViewWrite({ viewId, terminalId, data }) {
    getOwnedTerminal(viewId, terminalId)
    sendCommand({ type: 'write', terminalId, data })
    return { status: 'write-forwarded' }
  }

  function handleViewResize({ viewId, terminalId, cols, rows }) {
    getOwnedTerminal(viewId, terminalId)
    sendCommand({ type: 'resize', terminalId, cols, rows })
    return { status: 'resize-forwarded' }
  }

  function handleViewKill({ viewId, terminalId }) {
    const descriptor = getOwnedTerminal(viewId, terminalId)
    if (descriptor.status === 'creating' || descriptor.status === 'running') {
      sendCommand({ type: 'kill', terminalId })
      return { status: 'kill-requested' }
    }
    // 已退出/崩溃的 terminal：host 侧已无 PTY，本地直接移除
    removeTerminal(descriptor)
    return { status: 'removed' }
  }

  // ---- host 事件（utility host -> broker） ----

  // T5b：tab 名固定为 shell 名 + 编号（"PowerShell"、"PowerShell (2)"）。
  // 不带 workspace 前缀——cwd 恒为项目文件夹，dock 模式按钮上已有项目名，
  // 路径重复且会被 profile 的 OSC 动态标题污染成 "cwd:d:/..."（验收反馈）。
  function titleWithNumbering(descriptor, shellLabel) {
    const base = shellLabel
    let title = base.slice(0, LIMITS.MAX_TITLE_CHARS)
    let n = 2
    const siblings = [...terminals.values()].filter(
      other => other.ownerHostWindowId === descriptor.ownerHostWindowId && other.terminalId !== descriptor.terminalId,
    )
    while (siblings.some(other => other.title === title)) {
      title = `${base} (${n})`.slice(0, LIMITS.MAX_TITLE_CHARS)
      n += 1
    }
    return title
  }

  function handleHostEvent(raw) {
    let event
    try {
      event = validateHostEvent(raw)
    } catch (err) {
      logger({ kind: 'terminal-host-event-reject', code: err && err.code, eventType: raw && raw.type, message: err && String(err.message || '').slice(0, 80) })
      return { status: 'rejected' }
    }
    if (event.type !== 'shutdownAck' && event.hostEpoch !== hostEpoch) {
      // 旧 hostEpoch 消息一律丢弃（设计 6.2）
      logger({ kind: 'terminal-stale-epoch' })
      return { status: 'stale-epoch' }
    }
    switch (event.type) {
      case 'spawned': {
        const descriptor = terminals.get(event.terminalId)
        if (!descriptor) return { status: 'unknown-terminal' }
        descriptor.status = 'running'
        descriptor.shell = event.shell
        descriptor.title = titleWithNumbering(descriptor, event.label)
        const view = views.get(descriptor.ownerTerminalViewId)
        if (view) pushViewState(view)
        return { status: 'running' }
      }
      case 'data': {
        const descriptor = terminals.get(event.terminalId)
        if (!descriptor) return { status: 'unknown-terminal' }
        // 只单播 owner terminal view（设计 6.2：不广播主 renderer/其他窗口）
        pushToView(descriptor.ownerTerminalViewId, {
          channel: BROKER_CHANNELS.DATA,
          terminalId: event.terminalId,
          seq: event.seq,
          data: event.data,
        })
        return { status: 'forwarded' }
      }
      case 'exit': {
        const descriptor = terminals.get(event.terminalId)
        if (!descriptor) return { status: 'unknown-terminal' }
        pushToView(descriptor.ownerTerminalViewId, {
          channel: BROKER_CHANNELS.EXIT,
          terminalId: event.terminalId,
          exitCode: event.exitCode,
          signal: event.signal,
        })
        removeTerminal(descriptor)
        logger({ kind: 'terminal-exit', code: event.exitCode })
        return { status: 'exited' }
      }
      case 'error': {
        const descriptor = event.terminalId ? terminals.get(event.terminalId) : null
        logger({ kind: 'terminal-host-error', code: event.code })
        if (!descriptor) return { status: 'unknown-terminal' }
        descriptor.status = 'crashed'
        const view = views.get(descriptor.ownerTerminalViewId)
        if (view) pushViewState(view)
        return { status: 'crashed' }
      }
      case 'shutdownAck':
        logger({ kind: 'terminal-host-shutdown-ack' })
        return { status: 'shutdown-ack' }
      default:
        return { status: 'rejected' }
    }
  }

  /** terminalHost 崩溃/退出：全部 descriptor 标 crashed 并投影，V1 不自动恢复。 */
  function hostCrashed() {
    hostEpoch += 1
    logger({ kind: 'terminal-host-crashed' })
    const affectedViews = new Set()
    for (const descriptor of terminals.values()) {
      if (descriptor.status === 'creating' || descriptor.status === 'running') {
        descriptor.status = 'crashed'
        affectedViews.add(descriptor.ownerTerminalViewId)
      }
    }
    for (const viewId of affectedViews) {
      pushToView(viewId, { channel: BROKER_CHANNELS.HOST_CRASHED })
      const view = views.get(viewId)
      if (view) pushViewState(view)
    }
    return { hostEpoch }
  }

  function getHostEpoch() {
    return hostEpoch
  }

  /** 退出路径（设计 6.2）：发 shutdown 命令，host 杀全部 PTY 后回 shutdownAck。 */
  function shutdownHost() {
    try {
      sendCommand({ type: 'shutdown' })
    } catch {
      // host 可能已死——退出路径尽力而为，不抛
    }
    return { status: 'shutdown-requested' }
  }

  return {
    registerView,
    destroyView,
    destroyWindow,
    requestCreateGrant,
    selectTerminal,
    killActive,
    activateWorkspace,
    reapWorkspace,
    getViewState,
    handleViewCreate,
    handleViewAttach,
    handleViewWrite,
    handleViewResize,
    handleViewKill,
    handleHostEvent,
    hostCrashed,
    shutdownHost,
    getHostEpoch,
  }
}

module.exports = { createTerminalBroker, BROKER_CHANNELS }
