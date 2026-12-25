import { workspaceKeyFromCwd } from './workspaceContext.mjs'

function shallowEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * Public host port for the one CodeHub surface. It intentionally projects
 * project tabs instead of exposing provider panels, chats, or Vue refs.
 */
export function createAgentWorkbenchAdapter({
  getTabs,
  getActiveProject,
  activateProject,
  closeProject,
  reorderProjects,
  createProject,
  showAgentPicker,
  getSurfaceState,
  getInputDock,
  setInputDockMode,
  getPickerOpen,
  openProjectInAgent,
  closeIdleProjects,
  getRegisteredAgents,
  focus,
  requestClose,
} = {}) {
  if (typeof getTabs !== 'function' || typeof activateProject !== 'function') {
    throw new Error('agent workbench adapter requires tab and activation ports')
  }
  const listeners = new Set()
  let lastSnapshot = null

  function getWorkspaceContext() {
    const active = (getTabs() || []).find(tab => String(tab.id) === String(getActiveProject?.()))
    const cwd = String(active?.cwd || '')
    const workspaceKey = workspaceKeyFromCwd(cwd)
    if (!workspaceKey) return null
    return {
      workspaceKey,
      cwd,
      label: String(active?.name || ''),
      agentType: String(active?.agentType || ''),
      source: 'agent-codehub',
    }
  }

  function getSnapshot() {
    const rawTabs = getTabs() || []
    const tabs = rawTabs.slice(0, 20).map(tab => ({
      id: String(tab.id || ''),
      projectId: String(tab.projectId || ''),
      agentType: String(tab.agentType || ''),
      title: String(tab.name || ''),
      running: Number(tab.runningCount || 0) > 0,
      pending: Boolean(tab.hasPendingTool),
      notification: Boolean(tab.hasDoneNotification),
      iconClass: String(tab.iconClass || ''),
      iconStyle: tab.iconStyle && typeof tab.iconStyle === 'object' ? { ...tab.iconStyle } : {},
      // E 线（每项目独立终端）：每 tab 的 workspaceKey（归一化 cwd，完整路径
      // 无截断——只加 `cwd:` 前缀）——供 terminalDockController 对"项目关闭"
      // 做 diff-reap（被关闭项目的 workspaceKey 从集合消失 → 回收其全部终端）。
      workspaceKey: workspaceKeyFromCwd(tab?.cwd),
      // 顶栏页签的轻量附加字段（纯字符串，不含会话/消息/provider 内部状态）：cwd 供
      // title 路径提示与右键「用其他智能体打开此目录」；agentName 供收纳浮层提示。
      cwd: String(tab?.cwd || ''),
      agentName: String(tab?.agentName || ''),
    })).filter(tab => tab.id)
    return {
      itemId: 'agent:codehub',
      kind: 'agent',
      activeProjectId: String(getActiveProject?.() || ''),
      surfaceState: getSurfaceState?.() || null,
      workspaceContext: getWorkspaceContext(),
      // 输入 dock 轻量投影（T4）：mode/activeAnchorId 供 host 定位 chrome
      // 与计算可见性因子；pickerOpen 供 occlusion 因子。不暴露 composer
      // 内容、草稿或 provider 内部状态。
      inputDock: typeof getInputDock === 'function' ? getInputDock() || null : null,
      pickerOpen: typeof getPickerOpen === 'function' ? Boolean(getPickerOpen()) : false,
      tabs,
      // E 线（关闭回收）：全量 workspaceKey 集合（不截断——tabs 上限 20 只
      // 约束投影体积；关闭 diff 必须覆盖全部打开项目，否则第 21+ 个项目的
      // 终端会因从未进投影而永不回收、或因滚出上限被误回收其仍在运行的会话）。
      workspaceKeys: [...new Set(rawTabs.map(tab => workspaceKeyFromCwd(tab?.cwd)).filter(Boolean))],
    }
  }

  function publish() {
    const next = getSnapshot()
    if (lastSnapshot && shallowEqual(next, lastSnapshot)) return
    lastSnapshot = next
    for (const listener of listeners) listener(next)
  }

  return {
    getSnapshot,
    subscribe(listener) {
      if (typeof listener !== 'function') throw new Error('listener must be a function')
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    activate(context = {}) {
      const projectId = context.projectId || context.agentTarget?.projectId
      if (projectId) activateProject(projectId, context.agentTarget || null)
      focus?.()
      publish()
    },
    deactivate() {},
    requestClose(reason) {
      return typeof requestClose === 'function' ? requestClose(reason) : Promise.resolve({ status: 'ready' })
    },
    closeProject(projectId) {
      return typeof closeProject === 'function' ? closeProject(projectId) : false
    },
    reorderProjects(fromIndex, toIndex) {
      return typeof reorderProjects === 'function' ? reorderProjects(fromIndex, toIndex) : false
    },
    createProject(agentType) {
      return typeof createProject === 'function' ? createProject(agentType) : false
    },
    /** 打开现有 Agent picker（组合 strip 的 "+" 按钮；host 不得自建选择器）。 */
    showAgentPicker() {
      if (typeof showAgentPicker === 'function') showAgentPicker()
    },
    /**
     * 顶栏右键「用其他智能体打开此目录」：复用 CodeHub 的免选目录直开（已打开同目录
     * 页签则直接切换）。返回是否受理；port 缺失返回 false。
     */
    openProjectInAgent(agentType, cwd) {
      return typeof openProjectInAgent === 'function' ? openProjectInAgent(agentType, cwd) : false
    },
    /** 顶栏右键「收起闲置项目」：运行中 / 等待确认的页签由 CodeHub 自动保留。返回关闭数量。 */
    closeIdleProjects(options) {
      return typeof closeIdleProjects === 'function' ? closeIdleProjects(options) : 0
    },
    /** 已注册智能体的轻量清单 [{ key, name, iconClass, iconStyle }]（顶栏右键菜单用）。 */
    getRegisteredAgents() {
      return typeof getRegisteredAgents === 'function' ? getRegisteredAgents() || [] : []
    },
    /** 输入 dock 模式切换（T4：host chrome 的模式标签唯一入口）。 */
    setInputDockMode(mode) {
      return typeof setInputDockMode === 'function'
        ? setInputDockMode(mode)
        : { ok: false, reason: 'adapter-missing' }
    },
    publish,
    dispose() {
      listeners.clear()
      lastSnapshot = null
    },
    getWorkspaceContext,
  }
}
