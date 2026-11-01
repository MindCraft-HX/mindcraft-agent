// preload.js
const { ipcRenderer, contextBridge, clipboard, webUtils } = require("electron");
const path = require("path");
const os = require("os");
const { createAgentBridge } = require("../packages/agent/preload");
const { CORE_CHANNELS } = require("../packages/agent/shared/ipcChannels");

window.addEventListener("DOMContentLoaded", () => {
  const replaceText = (selector, text) => {
    const element = document.getElementById(selector);
    if (element) element.innerText = text;
  };

  for (const dependency of ["chrome", "node", "electron"]) {
    replaceText(`${dependency}-version`, process.versions[dependency]);
  }
});

// 渲染进程查看窗口大小变化
window.addEventListener("resize", () => {
  const { innerWidth, innerHeight } = window;
});

// 暴露
contextBridge.exposeInMainWorld("electronAPI", {
  selectAndReadFile: (option) => ipcRenderer.invoke(CORE_CHANNELS.SELECT_AND_READ_FILE,option),
  readFileByPath: (option) => ipcRenderer.invoke(CORE_CHANNELS.READ_FILE_BY_PATH,option),
  openFileDialog: (option) => ipcRenderer.invoke(CORE_CHANNELS.OPEN_FILE_DIALOG, option), //上传文件 拿到路径的
  readFileSync: (filePath) => ipcRenderer.invoke(CORE_CHANNELS.READ_FILE_SYNC, filePath),
  writeFileSync: (path, buffer) =>
    ipcRenderer.invoke(CORE_CHANNELS.WRITE_FILE_SYNC, path, buffer),
  unlinkFileSync: (path) => ipcRenderer.invoke(CORE_CHANNELS.UNLINK_FILE_SYNC, path),
  rmdirSync: (path) => ipcRenderer.invoke(CORE_CHANNELS.RMDIR_SYNC, path),
  existsSync: (path) => ipcRenderer.invoke(CORE_CHANNELS.EXISTS_FILE_SYNC, path),
  mkdirSync: (path) => ipcRenderer.invoke(CORE_CHANNELS.MKDIR_SYNC, path),
  copyFileSync: (srcPath, targetPath) =>
    ipcRenderer.invoke(CORE_CHANNELS.COPY_FILE_SYNC, srcPath, targetPath),
  renameSync: (oldPath, newPath) =>
    ipcRenderer.invoke(CORE_CHANNELS.RENAME_FILE_SYNC, oldPath, newPath),
  readdirSync: (dir) => ipcRenderer.invoke(CORE_CHANNELS.READ_DIR_SYNC, dir),
  createBuffer: (data) => Buffer.from(data),
  Buffer: (data, format, toFormat) =>
    Buffer.from(data, format).toString(toFormat),
  pathJoin: (aPath, bPath) => path.join(aPath, bPath),
  pathResolve: (aPath, bPath) => path.resolve(aPath, bPath),
  pathExtname: (file) => path.extname(file),
  pathDirname: (file) => path.dirname(file),
  pathBasename: (file) => path.basename(file),
  unCompressZipFile: (file, unCompressedPath, zipFileNameEncoding) =>
    ipcRenderer.invoke(
      CORE_CHANNELS.UNCOMPRESS_ZIP_FILE,
      file,
      unCompressedPath,
      zipFileNameEncoding
    ),
  getSystmpPath: () => os.tmpdir(),
  execCmd: (cmd, dir) => ipcRenderer.invoke(CORE_CHANNELS.EXEC_CMD, cmd, dir),
  send: (channel, data) => {
    let validChannels = ["toMain"];
    if (validChannels.includes(channel)) {
      ipcRenderer.send(channel, data);
    }
  },

  // 文件/文件夹操作
  openEmail: (emailAddress) => ipcRenderer.send(CORE_CHANNELS.OPEN_EMAIL, emailAddress),
  openFolder: async (folderPath) =>
    ipcRenderer.invoke(CORE_CHANNELS.OPEN_FOLDER, folderPath),
  showItemInFolder: (filePath) =>
    ipcRenderer.invoke(CORE_CHANNELS.SHOW_ITEM_IN_FOLDER, filePath),
  openFileWithDefault: (filePath) => ipcRenderer.invoke(CORE_CHANNELS.OPEN_FILE_WITH_DEFAULT, filePath),
  // 从 HTML5 File 对象获取真实文件路径（Electron 28+ webUtils API）
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // 文档浏览
  openMdWin: (payload) => ipcRenderer.invoke(CORE_CHANNELS.OPEN_MD_WIN, payload),
  resolveDocumentCandidate: (payload) => ipcRenderer.invoke(CORE_CHANNELS.RESOLVE_DOCUMENT_CANDIDATE, payload),
  openDocumentCandidate: (payload) => ipcRenderer.invoke(CORE_CHANNELS.OPEN_DOCUMENT_CANDIDATE, payload),
  // 路径右键菜单动作（复制路径/复制文件/打开所在文件夹）
  documentCandidateAction: (payload) => ipcRenderer.invoke(CORE_CHANNELS.DOCUMENT_CANDIDATE_ACTION, payload),
  describeDocument: (filePath) => ipcRenderer.invoke(CORE_CHANNELS.DOCUMENT_DESCRIBE, filePath),
  readDocument: (identity) => ipcRenderer.invoke(CORE_CHANNELS.DOCUMENT_READ, identity),
  writeDocument: (payload) => ipcRenderer.invoke(CORE_CHANNELS.DOCUMENT_WRITE, payload),
  watchDocument: (identity) => ipcRenderer.invoke(CORE_CHANNELS.DOCUMENT_WATCH, identity),
  unwatchDocument: (canonicalDocumentKey) => ipcRenderer.invoke(CORE_CHANNELS.DOCUMENT_UNWATCH, canonicalDocumentKey),
  onDocumentChanged: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.DOCUMENT_CHANGED, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.DOCUMENT_CHANGED, handler)
  },
  onMdContent: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.MD_CONTENT, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.MD_CONTENT, handler)
  },
  getPendingMdContent: () => ipcRenderer.invoke(CORE_CHANNELS.MD_VIEWER_READY),
  onOpenMdViewer: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.OPEN_MD_VIEWER, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.OPEN_MD_VIEWER, handler)
  },
  // 验收反馈（2026-08-02）：main -> renderer 打开浏览器预览模块
  // （终端 web-link 等 main 侧来源）；载荷 { url, requestId }
  onOpenPreview: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.OPEN_PREVIEW, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.OPEN_PREVIEW, handler)
  },
  onEditorOpenSearch: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.EDITOR_OPEN_SEARCH, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.EDITOR_OPEN_SEARCH, handler)
  },
  setEditorSearchEnabled: (enabled) => ipcRenderer.send(CORE_CHANNELS.EDITOR_SEARCH_ENABLED, Boolean(enabled)),
  getWindowRole: () => ipcRenderer.invoke(CORE_CHANNELS.WINDOW_ROLE_GET),
  loadWorkbenchLayout: () => ipcRenderer.invoke(CORE_CHANNELS.WORKBENCH_LAYOUT_LOAD),
  saveWorkbenchLayout: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WORKBENCH_LAYOUT_SAVE, payload),
  onCloseCoordinatorRequest: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.CLOSE_COORDINATOR_REQUEST, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.CLOSE_COORDINATOR_REQUEST, handler)
  },
  respondCloseCoordinator: (payload) => ipcRenderer.invoke(CORE_CHANNELS.CLOSE_COORDINATOR_RESPONSE, payload),

  // Agent 窗口
  openClaudeWin: () => ipcRenderer.invoke(CORE_CHANNELS.OPEN_CLAUDE_WIN),
  openCodexWin: () => ipcRenderer.invoke(CORE_CHANNELS.OPEN_CODEX_WIN),

  // Agent bridge (来自 packages/agent/preload)
  ...createAgentBridge(ipcRenderer),

  // 通用窗口
  openExternalWindow:(url) => ipcRenderer.send(CORE_CHANNELS.OPEN_EXTERNAL_WINDOW, url),
  openSystemSettings: () => ipcRenderer.send(CORE_CHANNELS.OPEN_SYSTEM_SETTINGS),


  // 设置（原生 JSON 存储，替代 electron-conf）
  getSetting: (key) => ipcRenderer.invoke('get-setting', key),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),

  // 旧接口兼容
  getLoginItemSettings: () => ipcRenderer.invoke('get-login-item-settings'),
  setLoginItemSettings: (settings) => ipcRenderer.invoke('set-login-item-settings', settings),
  openTabByName: (callback) => {
    ipcRenderer.on(CORE_CHANNELS.OPEN_TAB_BY_NAME, (event, progress) => {
      callback(progress);
    });
  },
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  clientUpdateInfoData: (callback) => {
    ipcRenderer.on(CORE_CHANNELS.CLIENT_UPDATE_INFO_DATA, (event, progress) => {
      callback(progress);
    });
  },
  getClientUpdateInfoData: () => ipcRenderer.send(CORE_CHANNELS.GET_UPDATE_INFO_DATA),
  onAppUpdateStatus: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on(CORE_CHANNELS.APP_UPDATE_STATUS, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.APP_UPDATE_STATUS, handler)
  },
  getAppUpdateStatus: () => ipcRenderer.invoke(CORE_CHANNELS.GET_APP_UPDATE_STATUS),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.send('install-update'),
  getAppVersion: () => ipcRenderer.invoke(CORE_CHANNELS.GET_APP_VERSION),
  getDiagnosticsEnabled: () => ipcRenderer.invoke(CORE_CHANNELS.GET_DIAGNOSTICS_ENABLED),
  setDiagnosticsEnabled: (enabled) => ipcRenderer.invoke(CORE_CHANNELS.SET_DIAGNOSTICS_ENABLED, { enabled }),

  // Clipboard
  clipboard: () => clipboard,

  // 页面搜索

  // 任务栏
  flashTaskbar: () => ipcRenderer.invoke(CORE_CHANNELS.FLASH_TASKBAR),
  appendTaskLog: (line) => ipcRenderer.invoke(CORE_CHANNELS.APPEND_TASK_LOG, line),

  // 平台信息
  isMac: process.platform === 'darwin',

  // 窗口控制（无边框模式）
  minimize: () => ipcRenderer.send(CORE_CHANNELS.WINDOW_MINIMIZE),
  maximize: () => ipcRenderer.send(CORE_CHANNELS.WINDOW_MAXIMIZE),
  close: () => ipcRenderer.send(CORE_CHANNELS.WINDOW_CLOSE),
  isMaximized: () => ipcRenderer.invoke(CORE_CHANNELS.WINDOW_IS_MAXIMIZED),

  // 窗口拖拽状态（性能优化：拖拽期间通知渲染端降低负载）
  onWindowPerformanceState: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.WINDOW_PERFORMANCE_STATE, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.WINDOW_PERFORMANCE_STATE, handler)
  },
  onWindowDragState: (callback) => {
    const handler = (_event, payload) => callback(Boolean(payload?.active && payload?.reason === 'drag'))
    ipcRenderer.on(CORE_CHANNELS.WINDOW_PERFORMANCE_STATE, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.WINDOW_PERFORMANCE_STATE, handler)
  },

  // ── 插件市场（MindCraft 原生插件，非 Claude/Codex SDK 插件）──
  pluginGetInstalled: () => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_GET_INSTALLED),
  pluginMarketListing: () => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_MARKETPLACE_LISTING),
  pluginMarketInstall: (pluginMeta) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_MARKETPLACE_INSTALL, pluginMeta),
  pluginMarketUninstall: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_MARKETPLACE_UNINSTALL, pluginId),
  pluginMarketEnable: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_MARKETPLACE_ENABLE, pluginId),
  pluginMarketDisable: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_MARKETPLACE_DISABLE, pluginId),
  pluginGetData: (pluginId, key) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_GET_DATA, pluginId, key),
  pluginSetData: (pluginId, key, value) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_SET_DATA, pluginId, key, value),
  pluginDeleteData: (pluginId, key) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_DELETE_DATA, pluginId, key),
  pluginReadAsset: (pluginId, relativePath) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_READ_ASSET, pluginId, relativePath),
  pluginReadEntry: (pluginId) => ipcRenderer.invoke(CORE_CHANNELS.PLUGIN_READ_ENTRY, pluginId),
  onPluginRegistryChanged: (callback) => {
    const handler = (_event, plugins) => callback(plugins)
    ipcRenderer.on(CORE_CHANNELS.PLUGIN_REGISTRY_CHANGED, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.PLUGIN_REGISTRY_CHANGED, handler)
  },
  // ── Phase 4 终端控制面（设计 6.3：数据面不经过本进程，只有轻量投影）──
  terminalEnsureView: () => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_ENSURE),
  terminalSetVisibility: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_VISIBILITY, payload),
  terminalSetBounds: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_BOUNDS, payload),
  terminalFocusView: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_FOCUS, payload),
  terminalNew: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_NEW, payload),
  terminalSelect: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_SELECT, payload),
  terminalKillActive: (payload = {}) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_KILL_ACTIVE, payload),
  terminalActivateWorkspace: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_ACTIVATE_WORKSPACE, payload),
  terminalReapWorkspace: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_VIEW_REAP_WORKSPACE, payload),
  terminalSetTheme: (payload) => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_SET_THEME, payload),
  onTerminalViewState: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.TERMINAL_VIEW_STATE, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.TERMINAL_VIEW_STATE, handler)
  },
  onTerminalViewError: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.TERMINAL_VIEW_ERROR, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.TERMINAL_VIEW_ERROR, handler)
  },

  // ── Browser preview 控制面（计划 5.3/5.4：只有控制面，无数据面通道；
  // 预览 view 全沙箱不加 preload，页面状态经 PREVIEW_VIEW_STATE 单播）──
  previewOpen: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_OPEN, payload),
  previewNavigate: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_NAVIGATE, payload),
  previewBack: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_BACK, payload),
  previewForward: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_FORWARD, payload),
  previewReload: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_RELOAD, payload),
  previewStop: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_STOP, payload),
  previewCloseTab: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_CLOSE_TAB, payload),
  previewDevTools: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_DEVTOOLS, payload),
  previewSetVisibility: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_VISIBILITY, payload),
  previewSetBounds: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_BOUNDS, payload),
  previewFocus: (payload) => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_FOCUS, payload),
  previewGetState: () => ipcRenderer.invoke(CORE_CHANNELS.PREVIEW_VIEW_STATE),
  onPreviewViewState: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.PREVIEW_VIEW_STATE, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.PREVIEW_VIEW_STATE, handler)
  },
  onPreviewViewError: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.PREVIEW_VIEW_ERROR, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.PREVIEW_VIEW_ERROR, handler)
  },

  // ── WebApp 受管应用工作区控制面（交接 §4）：一个 workspace 一个持久分区
  // 沙箱 view（无 preload、无数据面通道）；页面状态经 WEBAPP_VIEW_STATE 单播 ──
  webappOpen: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_OPEN, payload),
  webappNavigate: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_NAVIGATE, payload),
  webappBack: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_BACK, payload),
  webappForward: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_FORWARD, payload),
  webappReload: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_RELOAD, payload),
  webappStop: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_STOP, payload),
  webappClose: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_CLOSE, payload),
  webappDevTools: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_DEVTOOLS, payload),
  webappSetVisibility: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_VISIBILITY, payload),
  webappSetBounds: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_BOUNDS, payload),
  webappFocus: (payload) => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_FOCUS, payload),
  webappGetState: () => ipcRenderer.invoke(CORE_CHANNELS.WEBAPP_VIEW_STATE),
  onWebappViewState: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.WEBAPP_VIEW_STATE, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.WEBAPP_VIEW_STATE, handler)
  },
  onWebappViewError: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(CORE_CHANNELS.WEBAPP_VIEW_ERROR, handler)
    return () => ipcRenderer.removeListener(CORE_CHANNELS.WEBAPP_VIEW_ERROR, handler)
  },

});
