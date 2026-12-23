const {
  app,
  protocol,
  BrowserWindow,
  globalShortcut,
  dialog,
  Menu,
  MenuItem,
  clipboard,
  nativeImage,
  ipcMain,
  shell,
  session,
  webContents,
  systemPreferences,
  Tray,
  WebContentsView,
  utilityProcess,
  screen,
} = require("electron");
const { autoUpdater } = require("electron-updater");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const { exec } = require('child_process');
const { CORE_CHANNELS } = require("../packages/agent/shared/ipcChannels");
const { init: initSettingsFacade, flush: flushSettings, getMisc: getSettingsMisc } = require("../packages/agent/electron/settingsFacade");
const { persistDb } = require("../packages/agent/electron/db");

const packageJson = require(path.join(app.getAppPath(), 'package.json'));
const APP_USER_MODEL_ID = (packageJson.build && packageJson.build.appId) || 'com.mindcraft.agent'
if (typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId(APP_USER_MODEL_ID)
}
 
let NODE_ENV = "production"
if(!app.isPackaged) {
    NODE_ENV = "development"
    // Object.defineProperty(app, 'isPackaged', { 
    //   get: () => true, 
    // }); 
} else {
    NODE_ENV = packageJson.mode
}
const NODE_PLATFORM = packageJson.platform || (process.platform === 'darwin' ? 'IOS' : 'WIN')

function configureUserDataPath() {
  const override = String(process.env.MINDCRAFT_USER_DATA_DIR || '').trim()
  if (override) {
    app.setPath('userData', path.resolve(override))
    console.log('[main] userData override:', app.getPath('userData'))
    return
  }
  if (NODE_ENV === 'development') {
    app.setPath('userData', path.join(app.getPath('appData'), 'mindcraft-agent-dev'))
    console.log('[main] dev userData:', app.getPath('userData'))
  }
}

configureUserDataPath()

const { setupIpcHandlers, setupHostIpcHandlers } = require("./mainModules/ipcHandlers");
const { setupAutoUpdater } = require("./mainModules/autoUpdate");
const { loadRegistry, scanAndValidate, scanDevPlugins, registerIPCHandlers: registerPluginHandlers, getInstalledPlugins } = require("./mainModules/pluginManager");

const { registerAgentIPCs, resetAllProviderRuntimes } = require("../packages/agent/electron");
const { installExitForensics, installPowerForensics } = require("./mainModules/exitForensics");
const { openClaudeWin } = require("./claudeWindow/index.js");
const { openCodexWin } = require("./codexWindow/index.js");
const {
  findAssociatedMarkdownPath,
  resolveMarkdownFileUrl,
  describeArgumentKind,
} = require('./fileAssociation');
const { logRunLifecycleEvent } = require('../packages/agent/electron/agentRunLifecycleLog');

const { openMdInMain, setMainWindow, registerMdViewerHandlers } = require("./mdRouting.js");

// ---- Extracted Phase 7 modules ----
const { loadThemeFromFile, saveThemeToFile, VALID_THEMES } = require('./themeStore');
const { createDesktopToastManager, wakeAndFocusWindow } = require('./desktopToastWindow');
const { createTray } = require('./tray');
const { fetchImage } = require('./fetchImage');
const { setupDragOptimization } = require('./dragPerformance');
const { registerContextMenu } = require('./contextMenu');
const { createLayoutRepository } = require('./workbench/layoutRepository')
const { validateWorkbenchLayout } = require('./workbench/layoutSchema')
const { registerLayoutIpc } = require('./workbench/layoutIpc')
const { WINDOW_ROLES, createWindowRoleRegistry } = require('./workbench/windowRoles')
const { createCloseHandshake, shouldProceedWithQuit } = require('./workbench/closeHandshake')
const { createDocumentRepository } = require('./documents/documentRepository')
const { registerDocumentIpc } = require('./documents/documentIpc')
const { createDocumentWatchManager } = require('./documents/documentWatchManager')
const { initWorkspaceAccess, registerOpenedWorkspace, isWorkspaceAuthorizedCwd, getWorkspaceRegistry } = require('./workbench/workspaceAccess')
const { createSurfaceCoordinator } = require('./surfaces/nativeSurfaceCoordinator')
const { createTerminalBroker } = require('./terminal/terminalBroker')
const { createTerminalViewManager } = require('./terminal/terminalViewManager')
const { createTerminalHostSupervisor } = require('./terminal/terminalHostSupervisor')
const { registerTerminalIpc } = require('./terminal/terminalIpc')
const { createPreviewViewManager } = require('./browser-preview/previewViewManager')
const { registerPreviewIpc } = require('./browser-preview/previewIpc')

const windowRoles = createWindowRoleRegistry()
// authorized workspace registry（B8/C4）：项目打开才登记，workspace 级通道
// 按注册表鉴权。必须在 registerAgentIPCs 之前初始化（回调注入闭包引用）。
initWorkspaceAccess()
let nextWorkbenchWindowInstance = 0
// 预览视图的 webContents 集合（B6 review A1）：全局"外链默认系统浏览器打开"
// 处理器（web-contents-created）必须跳过预览视图——预览视图自带导航鉴权
// （previewViewManager 的 will-navigate/will-redirect），全局处理器会拦截
// 其页内导航并重复外链。createView 创建预览视图时登记，处理器回调时查表。
const previewWebContents = new Set()

// 主进程退出/异常取证（beta.10）：越早挂越能覆盖启动阶段异常
installExitForensics()

let initUrl = path.join(__dirname, "../dist/index.html")
// 开发模式：优先使用 Vite dev server（HMR 支持）
if (process.env.VITE_DEV_SERVER_URL) {
  initUrl = process.env.VITE_DEV_SERVER_URL
  // dev 守护：Vite 进程退出后（如 Ctrl+C 未能联动杀掉 Electron），自动退出避免孤儿进程
  let devServerMisses = 0;
  setInterval(() => {
    fetch(initUrl, { method: 'HEAD' })
      .then(() => { devServerMisses = 0; })
      .catch(() => {
        if (++devServerMisses >= 2) {
          console.log('[main] dev server gone, exiting');
          app.quit();
        }
      });
  }, 3000);
}
let win = null
let isAppQuitting = false
let isQuittingForUpdate = false
let mainRendererReady = false
const pendingAssociatedMarkdownPaths = []
let quitPersistenceStarted = false
let quitPersistenceFinished = false
let closeHandshake = null
let closeHandshakeApproved = false
let documentWatchManager = null
// Phase 4 终端三层（设计 6.x）：whenReady 内装配
let terminalSupervisor = null
let terminalBroker = null
let terminalViewManager = null
// Phase 2A 线A：浏览器预览模块（B2：main view 层）
let previewViewManager = null
let desktopToastManager = null
let terminalOpenPreviewSeq = 0

/**
 * 系统转交的启动参数里若有 Markdown 文档，排队等主窗口就绪后打开。
 * 返回识别到的文档路径（没有则 null）。
 */
function queueAssociatedMarkdown(commandLine, workingDirectory) {
  const filePath = findAssociatedMarkdownPath(commandLine, {
    existsSync: fs.existsSync,
    cwd: workingDirectory,
  })
  if (!filePath) return null
  if (!pendingAssociatedMarkdownPaths.includes(filePath)) pendingAssociatedMarkdownPaths.push(filePath)
  return filePath
}

/** 转交取证：只记参数形态与识别结果，不落参数原文（可能带任意内容）。 */
function describeForwardedLaunch(commandLine, recognizedPath) {
  const args = Array.isArray(commandLine) ? commandLine : []
  return {
    pid: process.pid,
    argc: args.length,
    argKinds: args.map(describeArgumentKind).join(','),
    doc: recognizedPath || '',
  }
}

/** 日志用：只报 URL 的类别（协议 + file 类型带扩展名），不落 URL 原文。 */
function describeUrlKind(url) {
  const value = String(url || '')
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value)
  if (!scheme) return 'relative'
  if (/^file$/i.test(scheme[1])) return `file:${path.extname(value).toLowerCase() || '(none)'}`
  return `${scheme[1].toLowerCase()}:`
}

/**
 * 交给系统打开。系统没有对应处理器时 shell.openExternal 会 reject
 * （"Failed to open: 系统找不到指定的文件。 (0x2)"），必须接住，否则主进程
 * 落一条 main:unhandled-rejection 且看不出是谁触发的。
 */
function openExternalUrl(url) {
  shell.openExternal(url).catch((error) => {
    const message = String((error && error.message) || error).slice(0, 300)
    console.error('[main] openExternal failed:', describeUrlKind(url), message)
    logRunLifecycleEvent('main:open-external-failed', { kind: describeUrlKind(url), message })
  })
}

function openQueuedAssociatedMarkdown() {
  if (!mainRendererReady || !win || win.isDestroyed()) return
  while (pendingAssociatedMarkdownPaths.length) {
    const filePath = pendingAssociatedMarkdownPaths.shift()
    openMdInMain({ filePath, name: path.basename(filePath) })
  }
}

app.on('before-quit', (event) => {
  // Phase 2A CloseCoordinator：真正 quit（托盘退出 / dev 关窗）
  // 先过 renderer dirty 守卫。ready 或握手基础设施错误（timeout 等）放行；
  // cancel / participant error 中止本次退出，应用保持运行。
  // 更新安装路径除外：prepareForUpdateInstall 已销毁托盘/快捷键，
  // 握手若被取消会让应用处于半拆解状态，该路径直接放行。
  if (!closeHandshakeApproved && closeHandshake && !isQuittingForUpdate) {
    event.preventDefault()
    // 托盘退出时窗口常处于隐藏/最小化：先还原窗口，否则 dirty 确认
    // 对话框不可见，握手只能空等超时并 fail-open 丢弃未保存内容。
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) win.show()
      win.focus()
    }
    closeHandshake.requestClose('quit').then(result => {
      if (shouldProceedWithQuit(result)) {
        closeHandshakeApproved = true
        app.quit()
      }
    }).catch(() => {
      // 握手自身异常（如 renderer 已崩溃）不阻塞退出。
      closeHandshakeApproved = true
      app.quit()
    })
    return
  }
  isAppQuitting = true
  flushSettings()
  // 退出前回收 agent 子进程：Windows 上 Electron 退出不会自动回收 spawn 的
  // 子进程（无 Job Object），带 turn 退出会把 codex/claude CLI 及其 shell
  // 孙进程（bash/gcc 等）留成孤儿常驻，长期累积拖慢系统。两者均为同步
  // fire-and-forget（内部 taskkill /t），不阻塞下方持久化退出流程。
  try { resetAllProviderRuntimes?.('app-quit') } catch (_) {}
  try { documentWatchManager?.dispose() } catch (_) {}
  try { desktopToastManager?.destroy() } catch (_) {}
  // 终端宿主优雅退出（设计 6.2）：先发 shutdown 等 ack（短超时强杀），
  // 不阻塞 persistDb 的退出挂起流程。
  try {
    if (terminalSupervisor && terminalSupervisor.isAlive()) {
      const terminalShutdown = terminalSupervisor.shutdown({ graceMs: 1500 })
      terminalBroker?.shutdownHost()
      terminalShutdown.catch(() => {})
    }
  } catch (_) {}
  if (quitPersistenceFinished) return
  event.preventDefault()
  if (quitPersistenceStarted) return
  quitPersistenceStarted = true
  // sql.js keeps the authority in memory. Hold normal shutdown until it is
  // exported, then resume Electron's standard quit flow.
  persistDb().finally(() => {
    quitPersistenceFinished = true
    app.quit()
  })
})

// 单实例锁（仅生产模式，dev 模式允许多开调试）
if (NODE_ENV !== 'development') {
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    // 走到这里时 requestSingleInstanceLock() 已把本进程的命令行同步转交给
    // 主实例（其 second-instance 处理器已执行完毕），本进程的任务已结束，
    // 必须立即退出。不能用 app.quit()：它只是发起退出请求，本文件余下的
    // 启动流程照样跑一遍——创建主窗口、向与主实例共享的 userData 写
    // Chromium profile / 设置 / DB 导出，并在生命周期日志留下无 pid 的
    // 退出事件。app.exit() 不发 before-quit/will-quit，ready 之前同样立即生效。
    logRunLifecycleEvent('main:second-instance-forwarded', describeForwardedLaunch(
      process.argv,
      findAssociatedMarkdownPath(process.argv, { existsSync: fs.existsSync }),
    ));
    app.exit(0);
  } else {
    app.on("second-instance", (_event, commandLine, workingDirectory) => {
      const filePath = queueAssociatedMarkdown(commandLine, workingDirectory)
      logRunLifecycleEvent('main:second-instance', describeForwardedLaunch(commandLine, filePath))
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
      openQueuedAssociatedMarkdown()
    });
  }
}

queueAssociatedMarkdown(process.argv)

function createWindow() {
  win = new BrowserWindow({
    useContentSize: true,
    width: 1220,
    height: 915,
    minWidth: 920,
    minHeight: 600,
    show: false,
    frame: false,               // 无边框窗口（Edge 风格）
    titleBarStyle: 'hidden',    // macOS 隐藏标题栏
    title: "MindCraft-Agent", // 设置窗口标题
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), //引进preload
      webSecurity: false, 
      sandbox: false,
      // ignoreCertificateErrors: true,
      nodeIntegrationInWorker: true,
      devTools: true,
      contextIsolation: true, //禁用上下文隔离
      nodeIntegration: true, //启用Node集合
      // enableRemoteModule: true, //打开remote模块
    },
  });
  windowRoles.registerWindow(win, WINDOW_ROLES.MAIN_WORKBENCH)

  //设置ICON
  win.setIcon(path.join(__dirname, "../dist/logo-white.png"));
  //设置居中
  win.center();
  //隐藏菜单栏
  win.setMenu(null);

  // 窗口控制 IPC（无边框模式）
  ipcMain.on(CORE_CHANNELS.WINDOW_MINIMIZE, () => win?.minimize());
  ipcMain.on(CORE_CHANNELS.WINDOW_MAXIMIZE, () => {
    if (win?.isMaximized()) win.unmaximize();
    else win?.maximize();
  });
  ipcMain.on(CORE_CHANNELS.WINDOW_CLOSE, () => win?.close());
  ipcMain.handle(CORE_CHANNELS.WINDOW_IS_MAXIMIZED, () => win?.isMaximized() ?? false);
  ipcMain.on(CORE_CHANNELS.EDITOR_SEARCH_ENABLED, (event, enabled) => {
    if (BrowserWindow.fromWebContents(event.sender) === win) {
      win._editorSearchEnabled = Boolean(enabled)
    }
  })
  // 主窗口就绪握手：渲染端（Main.vue onMounted）注册完 OPEN_MD_VIEWER 监听后通知，
  // 此后才投递排队的关联文档（冷启动参数 / 窗口就绪前转交的 second-instance）。
  // ready-to-show 只负责显示窗口：它在首帧就触发，早于懒加载的 Main.vue 挂载
  // 100~500 ms，那时推送无人接收、会被静默丢弃（应用未运行时双击 .md 有时打不开）。
  // 只认主窗口自身的 webContents（预览视图等不算）。
  ipcMain.on(CORE_CHANNELS.MAIN_RENDERER_READY, (event) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return
    mainRendererReady = true
    openQueuedAssociatedMarkdown()
  })

  // ── 窗口拖拽性能优化（extracted to dragPerformance.js）──
  const { clearDragState } = setupDragOptimization(win)

  // 开发模式从 dev server 加载（支持 HMR），生产模式从 dist 文件加载
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(initUrl);
  } else {
    win.loadFile(initUrl);
  }
  // 加载失败时打印详细错误
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('[main] Page load failed:', errorCode, errorDescription, validatedURL);
  });
  win.webContents.on('did-finish-load', () => {
    console.log('[main] Page finished loading');
    // dev 自检：3 秒后打印路由与内容量，白屏问题可直接从终端看出
    if (NODE_ENV === 'development') {
      setTimeout(() => {
        if (!win || win.isDestroyed()) return;
        win.webContents.executeJavaScript('location.hash + " | #app len=" + (document.getElementById("app")||{innerHTML:""}).innerHTML.length')
          .then(s => console.log('[main] route check:', s))
          .catch(() => {});
      }, 3000);
    }
  });
  // DevTools: 开发模式自动打开（仅首次页面加载完成后）。
  // 不能在 createWindow 里同步 openDevTools：主页面与 detached DevTools 两个
  // renderer 同时初始化时，DevTools renderer 内部的 BROWSER_NONSANDBOX_LOAD
  // 同步 IPC 可能拿到非数组返回值，Electron 会报
  // "renderer.bundle.js script failed to run / TypeError: object is not iterable"。
  // 等主页面 did-finish-load 后再开，避免两个 renderer 的启动期 IPC 竞争。
  if (NODE_ENV === 'development') {
    win.webContents.once('did-finish-load', () => {
      if (!win || win.isDestroyed()) return;
      win.webContents.openDevTools({ mode: 'detach' });
    });
  }
  // Electron 36: console-message 事件改为单事件对象，level 为字符串而非数字
  win.webContents.on('console-message', (...args) => {
    let level, message, source, line;
    const ev = args[0];
    if (ev && typeof ev === 'object' && 'message' in ev) {
      level = ev.level; message = ev.message; source = ev.sourceId; line = ev.lineNumber;
    } else {
      level = args[1]; message = args[2]; line = args[3]; source = args[4];
    }
    const important = level === 'warning' || level === 'error' || (typeof level === 'number' && level >= 2);
    if (important) console.log('[renderer]', level, message, source ? `(${source}:${line})` : '');
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[main] renderer gone:', JSON.stringify(details));
  });
  // 关闭窗口时清理拖拽计时器 + 所属终端视图（PTY 随 owner 窗口回收，设计 6.2）
  const mainWindowTerminalId = `win-${win.webContents.id}`
  win.on('closed', () => {
    clearDragState()
    // 新窗口（macOS activate 重建）必须重新握手才投递排队文档
    mainRendererReady = false
    try { terminalViewManager?.destroyWindow(mainWindowTerminalId) } catch (_) {}
    try { previewViewManager?.destroyWindow(mainWindowTerminalId) } catch (_) {}
    try { desktopToastManager?.closeWindow() } catch (_) {}
  })

  // 关闭窗口：开发模式退出（先经 CloseCoordinator dirty 守卫），生产模式隐藏到托盘
  win.on('close', (e) => {
    if (NODE_ENV === 'development') {
      if (!closeHandshakeApproved) {
        // 拦住本次关窗，改走 before-quit → CloseCoordinator 握手；
        // 放行后 app.quit() 会再次触发 close，那时 closeHandshakeApproved 已为 true。
        e.preventDefault()
        app.quit()
        return
      }
      globalShortcut.unregisterAll()
      win = null
      app.quit()
      return
    }
    if (isQuittingForUpdate || isAppQuitting) {
      return
    }
    e.preventDefault();
    win.hide();
  })

  // DevTools: 开发模式自动打开，所有环境支持 Ctrl+Shift/I
  // 使用窗口级快捷键（before-input-event）替代 globalShortcut.register，
  // 避免生产版和开发版同时运行时全局快捷键互相抢占导致只有一个窗口能打开 DevTools。

  win.webContents.on('before-input-event', (event, input) => {
    // input.key 在不同平台可能返回大小写不一致，统一用大写比较
    const key = (input.key || '').toUpperCase()
    const ctrlOrMeta = input.control || input.meta

    // Ctrl+Shift+I / Cmd+Shift+I：打开 DevTools（所有环境）
    if (key === 'I' && input.shift && ctrlOrMeta && !input.alt) {
      win.webContents.openDevTools({ mode: 'detach' })
      event.preventDefault()
      return
    }

    // An active CodeMirror owns Ctrl+F/H for the whole document editor surface.
    if (win._editorSearchEnabled && (key === 'F' || key === 'H') && ctrlOrMeta && !input.shift && !input.alt) {
      event.preventDefault()
      win.webContents.send(CORE_CHANNELS.EDITOR_OPEN_SEARCH)
      return
    }

    // 开发模式额外：Ctrl+R / Cmd+R 刷新页面
    if (NODE_ENV === 'development' && key === 'R' && ctrlOrMeta && !input.shift && !input.alt) {
      win.reload()
      event.preventDefault()
    }
  })

  // 复制粘贴（extracted to contextMenu.js）
  registerContextMenu(win, fetchImage)
}

let tray = null;

function prepareForUpdateInstall() {
  isQuittingForUpdate = true
  isAppQuitting = true
  flushSettings()
  try { globalShortcut.unregisterAll() } catch (_) {}
  try { resetAllProviderRuntimes?.('update-install') } catch (e) { console.warn('[main] reset provider runtimes before update failed:', e?.message || e) }
  try {
    if (tray && !tray.isDestroyed?.()) tray.destroy()
  } catch (_) {}
  tray = null
}

// ─── 应用设置/主题存储（原生 JSON 文件，替代 electron-conf）──
const { getSetting, setSetting } = require('./mainModules/settingsStore')

// 暴露给渲染进程：通过 IPC 读写设置
ipcMain.handle('get-setting', (_e, key) => getSetting(key))
ipcMain.handle('set-setting', (_e, key, value) => setSetting(key, value))

function createStore() {
  // 设置存储就绪（异步信号给渲染进程）
  BrowserWindow.getAllWindows().forEach(w => {
    if (!w.isDestroyed() && !w.__mindcraftAuxiliaryWindow) w.webContents.send('settings-store-ready')
  })
}

//打开邮箱
ipcMain.on(CORE_CHANNELS.OPEN_EMAIL, (event, emailAddress) => {
  const mailtoLink = `mailto:${emailAddress}`;
  shell.openExternal(mailtoLink);
});
// 添加以下代码以实现主进程的自动重新加载
// if (process.env.NODE_ENV === 'development') {
//   require('electron-reload')(__dirname, {
//     electron: require(`${__dirname}/node_modules/electron`),
//   });
// }

ipcMain.handle(CORE_CHANNELS.OPEN_MD_WIN, (_event, payload) => openMdInMain(payload))
registerMdViewerHandlers()


app.whenReady().then(async () => {
  createWindow();
  setMainWindow(win);

  // 麦克风与媒体权限安全门禁：
  // - 预览外部网页视图（previewWebContents）请求 media / audioCapture 一律明确拒绝；
  // - 应用自身窗口（主窗口与独立 Agent 窗口）请求录音放行；macOS 首次录音按需请求系统麦克风授权。
  if (session && session.defaultSession) {
    let macMicrophoneAccessPromise = null;
    const isOwnAppWebContents = (wc) => {
      if (!wc || previewWebContents.has(wc)) return false;
      if (windowRoles.getRoleForSender(wc)) return true;
      if (win && !win.isDestroyed() && wc === win.webContents) return true;
      return false;
    };
    const isMediaOrAudioPermission = (permission) =>
      permission === 'media' || permission === 'audioCapture';

    session.defaultSession.setPermissionCheckHandler((wc, permission, _requestingOrigin, details) => {
      if (isMediaOrAudioPermission(permission)) {
        if (!isOwnAppWebContents(wc)) return false;
        if (permission === 'media' && details && details.mediaType && details.mediaType !== 'audio') {
          return false;
        }
        return true;
      }
      return !previewWebContents.has(wc);
    });

    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (isMediaOrAudioPermission(permission)) {
        if (!isOwnAppWebContents(wc)) {
          callback(false);
          return;
        }
        if (
          permission === 'media' &&
          Array.isArray(details?.mediaTypes) &&
          details.mediaTypes.length > 0 &&
          !details.mediaTypes.includes('audio')
        ) {
          callback(false);
          return;
        }
        if (process.platform === 'darwin' && typeof systemPreferences?.askForMediaAccess === 'function') {
          const status = typeof systemPreferences.getMediaAccessStatus === 'function'
            ? systemPreferences.getMediaAccessStatus('microphone')
            : 'not-determined';
          if (status === 'granted') {
            callback(true);
            return;
          }
          if (!macMicrophoneAccessPromise) {
            macMicrophoneAccessPromise = Promise.resolve(
              systemPreferences.askForMediaAccess('microphone')
            ).finally(() => {
              macMicrophoneAccessPromise = null;
            });
          }
          macMicrophoneAccessPromise
            .then((granted) => callback(Boolean(granted)))
            .catch(() => callback(false));
          return;
        }
        callback(true);
        return;
      }
      callback(!previewWebContents.has(wc));
    });
  }

  // T198: Initialize settings facade before any settings readers
  initSettingsFacade(app.getPath('userData'));

  ipcMain.handle(CORE_CHANNELS.WINDOW_ROLE_GET, event => windowRoles.getRoleForSender(event.sender))
  // 60s 上限与 renderer registry 的 45s participant 超时配套：
  // renderer 先回话（participant-timeout 中止退出），main 的 60s 只兜
  // renderer 挂死的基础设施超时（fail-open 放行）。
  closeHandshake = createCloseHandshake({ ipcMain, roles: windowRoles, getMainWindow: () => win, timeoutMs: 60_000 })
  const documentRepository = createDocumentRepository()
  documentWatchManager = createDocumentWatchManager({
    describe: documentRepository.describe,
    send: payload => {
      if (win && !win.isDestroyed()) win.webContents.send(CORE_CHANNELS.DOCUMENT_CHANGED, payload)
    },
  })
  registerDocumentIpc({ ipcMain, roles: windowRoles, repository: documentRepository, watchManager: documentWatchManager })
  registerLayoutIpc({
    ipcMain,
    roles: windowRoles,
    repository: createLayoutRepository({
      directory: app.getPath('userData'),
      validate: validateWorkbenchLayout,
      createDefault: () => ({
        version: 1,
        revision: 0,
        orientation: 'horizontal',
        activeGroupId: 'group-primary',
        groups: [{ id: 'group-primary', size: 1, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] }],
        items: { 'agent:codehub': { type: 'agent', singleton: true } },
        inputDock: { expandedSizePx: 420 },
      }),
    }),
    createWindowInstanceId: () => `workbench-${Date.now()}-${++nextWorkbenchWindowInstance}`,
  })

  // ── Phase 4 终端（设计 6.x）：view（沙箱 WebContentsView）↔ broker（main）
  // ↔ host（utilityProcess，node-pty 唯一宿主）。数据面字节不经过主 renderer。
  const pushTerminalToRenderer = (windowId, payload) => {
    const target = BrowserWindow.getAllWindows().find(w =>
      !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed() && `win-${w.webContents.id}` === windowId)
    if (target) target.webContents.send(payload.channel, payload)
  }
  const terminalLogger = scope => entry =>
    console.warn(`[terminal-${scope}]`, JSON.stringify(entry).slice(0, 300))
  const surfaceCoordinator = createSurfaceCoordinator()
  terminalSupervisor = createTerminalHostSupervisor({
    forkProcess: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
    entryPath: path.join(__dirname, 'terminal', 'terminalHostEntry.cjs'),
    onEvent: message => terminalBroker.handleHostEvent(message),
    onCrash: () => terminalBroker.hostCrashed(),
    logger: terminalLogger('host'),
  })
  terminalBroker = createTerminalBroker({
    sendToHost: command => {
      if (process.env.MINDCRAFT_TERMINAL_DEBUG) console.log('[terminal-debug] cmd->host:', command.type, command.terminalId || '')
      terminalSupervisor.send(command)
    },
    pushToView: (viewId, payload) => {
      if (process.env.MINDCRAFT_TERMINAL_DEBUG) console.log('[terminal-debug] push->view:', payload.channel, payload.terminalId || '', payload.seq || '')
      return terminalViewManager && terminalViewManager.sendToView(viewId, payload)
    },
    pushToRenderer: pushTerminalToRenderer,
    resolveWorkspace: key => {
      const registry = getWorkspaceRegistry()
      return registry ? registry.resolveWorkspace(key) : null
    },
    logger: terminalLogger('broker'),
  })
  terminalViewManager = createTerminalViewManager({
    createView: options => {
      const view = new WebContentsView(options)
      // 诊断：终端视图的 console / 加载失败直通主进程日志（不含数据面字节）
      view.webContents.on('console-message', (...args) => {
        const ev = args[0]
        const message = ev && typeof ev === 'object' && 'message' in ev ? ev.message : args[1]
        console.log('[terminal-view]', String(message).slice(0, 300))
      })
      view.webContents.on('did-fail-load', (_e, code, desc, url) => {
        console.warn('[terminal-view] did-fail-load:', code, desc, String(url).slice(0, 200))
      })
      return view
    },
    coordinator: surfaceCoordinator,
    broker: terminalBroker,
    preloadPath: path.join(__dirname, 'terminal', 'terminalPreload.js'),
    rendererPath: path.join(__dirname, 'terminal-renderer', 'index.html'),
    pushToRenderer: pushTerminalToRenderer,
    logger: terminalLogger('view'),
  })
  registerTerminalIpc({
    ipcMain,
    broker: terminalBroker,
    viewManager: terminalViewManager,
    roles: windowRoles,
    controlRoles: Object.values(WINDOW_ROLES),
    resolveWindow: sender => BrowserWindow.fromWebContents(sender),
    // T5d：终端 web-link 外链（shell.openExternal 在此注入，terminalIpc 保持纯逻辑）
    openExternal: url => shell.openExternal(url),
    // 验收反馈（2026-08-02）：终端 web-link → app 内浏览器预览模块。
    // openInApp(url, windowId) 向终端所属 windowId 的 workbench renderer 发
    // OPEN_PREVIEW；windowId 由 terminalViewManager.windowIdForSender 反查
    //（数据面 sender 是终端视图 webContents）。URL 已在 terminalIpc 过
    // sanitizeExternalUrl（http/https），renderer 侧再经 normalizePreviewUrl
    // 归一，双保险。
    openInApp: (url, windowId) => {
      const target = BrowserWindow.getAllWindows().find(w =>
        !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed() && `win-${w.webContents.id}` === windowId)
      if (!target) return
      if (target.isMinimized()) target.restore()
      target.show()
      target.focus()
      target.webContents.send(CORE_CHANNELS.OPEN_PREVIEW, {
        url,
        requestId: `terminal-open-preview-${Date.now()}-${++terminalOpenPreviewSeq}`,
      })
    },
    logger: terminalLogger('ipc'),
  })

  // ── Phase 2A 线A 浏览器预览（计划 5.x）：每个 tab 一个沙箱 WebContentsView，
  // 复用同一 surfaceCoordinator；页面状态经 webContents 事件在 main 采集后
  // 单播 renderer；shell.openExternal 注入为 port（previewViewManager 纯逻辑）。
  // 诊断日志默认 no-op（CLAUDE.md 无默认 dev 噪音），MINDCRAFT_PREVIEW_DEBUG 开启
  const previewLogger = scope => entry => {
    if (!process.env.MINDCRAFT_PREVIEW_DEBUG) return
    console.warn(`[preview-${scope}]`, JSON.stringify(entry).slice(0, 300))
  }
  previewViewManager = createPreviewViewManager({
    createView: options => {
      const view = new WebContentsView(options)
      previewWebContents.add(view.webContents)
      // 诊断：加载失败直通主进程日志（红线③：URL/标题不落日志——只记错误码与描述）
      view.webContents.on('did-fail-load', (_e, code, desc) => {
        console.warn('[preview-view] did-fail-load:', code, desc)
      })
      return view
    },
    coordinator: surfaceCoordinator,
    openExternal: url => shell.openExternal(url),
    pushToRenderer: pushTerminalToRenderer,
    logger: previewLogger('view'),
  })
  registerPreviewIpc({
    ipcMain,
    viewManager: previewViewManager,
    roles: windowRoles,
    controlRoles: Object.values(WINDOW_ROLES),
    resolveWindow: sender => BrowserWindow.fromWebContents(sender),
    logger: previewLogger('ipc'),
  })

  if (!process.env.MINDCRAFT_E2E_NO_TRAY) tray = createTray(win, __dirname)
  // 电源事件取证（powerMonitor 须 ready 后使用）：待机/恢复/AC 切换与
  // 应用死亡窗口的对齐依据（10-18 死亡#2 被 13:53-13:56 两次待机包住）
  installPowerForensics();
  createStore()
  setupIpcHandlers(NODE_ENV, NODE_PLATFORM);
  setupHostIpcHandlers();
  setupAutoUpdater(NODE_ENV, NODE_PLATFORM, win, { beforeInstall: prepareForUpdateInstall }); //更新文件

  // T196 E2E smoke hook — no-op unless MINDCRAFT_E2E_TEST env is set
  const { installE2EHook } = require('./e2eSmokeHook');
  installE2EHook(win, { terminalBroker, previewViewManager });

  // 插件系统：IPC handlers + 注册表立即加载（轻量），目录扫描延迟执行
  loadRegistry()
  registerPluginHandlers()
  // 延迟扫描：不阻塞首屏渲染，扫描完成后广播更新
  setImmediate(() => {
    scanAndValidate()
    scanDevPlugins()
    // 通知渲染进程插件列表已就绪
    const plugins = getInstalledPlugins()
    BrowserWindow.getAllWindows().forEach(w => {
      if (!w.isDestroyed() && !w.__mindcraftAuxiliaryWindow) w.webContents.send(CORE_CHANNELS.PLUGIN_REGISTRY_CHANGED, plugins)
    })
  })

  registerAgentIPCs(ipcMain, {
    // 项目打开（agent 扫描通道）即登记 workspace 授权；git/未来 terminal
    // 等 workspace 级通道按注册表鉴权（设计 4.x，B8/C4）。
    onWorkspaceOpened: registerOpenedWorkspace,
    isWorkspaceAuthorized: isWorkspaceAuthorizedCwd,
    // codebuddy 应用内授权窗口挂主窗口为非模态子窗口（A.6 In-App Login）
    getParentWindow: () => win,
  });
  ipcMain.handle(CORE_CHANNELS.OPEN_CLAUDE_WIN, () => {
    const agentWindow = openClaudeWin({ initUrl, env: NODE_ENV })
    if (agentWindow) {
      windowRoles.registerWindow(agentWindow, WINDOW_ROLES.STANDALONE_AGENT)
      const standaloneWindowId = `win-${agentWindow.webContents.id}`
      agentWindow.on('closed', () => {
        try { terminalViewManager?.destroyWindow(standaloneWindowId) } catch (_) {}
        try { previewViewManager?.destroyWindow(standaloneWindowId) } catch (_) {}
      })
    }
  });
  ipcMain.handle(CORE_CHANNELS.OPEN_CODEX_WIN, () => {
    const agentWindow = openCodexWin({ initUrl, env: NODE_ENV })
    if (agentWindow) {
      windowRoles.registerWindow(agentWindow, WINDOW_ROLES.STANDALONE_AGENT)
      const standaloneWindowId = `win-${agentWindow.webContents.id}`
      agentWindow.on('closed', () => {
        try { terminalViewManager?.destroyWindow(standaloneWindowId) } catch (_) {}
        try { previewViewManager?.destroyWindow(standaloneWindowId) } catch (_) {}
      })
    }
  });

  // 通用目录选择（claude 和 codex 共用）
  const { dialog } = require('electron')
  ipcMain.handle('select-directory', async (event) => {
    const win = require('electron').BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    const selected = result.canceled ? null : result.filePaths[0]
    // 原生对话框 = 用户手势授权：选中的目录直接登记为已打开项目
    if (selected) registerOpenedWorkspace({ cwd: selected, source: 'select-directory' })
    return selected
  })

  // 任务栏图标闪烁提醒（遵守通知设置中的 flashTaskbarEnabled 开关）
  ipcMain.handle(CORE_CHANNELS.FLASH_TASKBAR, (event) => {
    const uiPrefs = getSettingsMisc('uiPreferences')
    if (uiPrefs && uiPrefs.flashTaskbarEnabled === false) return false
    const targetWin = BrowserWindow.fromWebContents(event.sender)
    if (targetWin) targetWin.flashFrame(true)
    return true
  })

  // 自绘桌面右下角悬浮通知卡（懒创建，平时 0 额外 BrowserWindow，不干扰 E2E）
  desktopToastManager = createDesktopToastManager({
    BrowserWindow,
    screen,
    ipcMain,
    getMainWindow: () => win,
    getTheme: () => loadThemeFromFile(userDataPath) || 'dark',
    isEnabled: () => {
      const uiPrefs = getSettingsMisc('uiPreferences')
      return !(uiPrefs && uiPrefs.desktopNotificationEnabled === false)
    },
  })
  desktopToastManager.registerIpc()

  // 桌面通知横幅点击后唤醒并聚焦对应窗口
  ipcMain.handle(CORE_CHANNELS.FOCUS_MAIN_WINDOW, (event) => {
    const senderWin = BrowserWindow.fromWebContents(event.sender)
    const targetWin = (senderWin && !senderWin.__mindcraftAuxiliaryWindow ? senderWin : null) || win
    return wakeAndFocusWindow(targetWin)
  })


  // 只显示窗口。关联文档不在这里投递：见上方 MAIN_RENDERER_READY 握手。
  win.once("ready-to-show", () => {
    win.show();
  })

  app.on("activate", function () {
    if (BrowserWindow.getAllWindows().filter(w => !w.__mindcraftAuxiliaryWindow).length === 0) {
      createWindow();
    } else if (win && !win.isVisible()) {
      win.show();
    }
  });
});

app.on("window-all-closed", function () {
  if (process.platform !== "darwin") app.quit();
});

// 外部链接默认游览器打开
app.on("web-contents-created", (event, contents) => {
  const handleMainWindowNavigation = (event, url) => {
    // 预览视图自带导航鉴权（previewViewManager），跳过全局外链处理
    if (previewWebContents.has(contents)) return
    const ownerWindow = contents.getOwnerBrowserWindow();
    // 只接管 createWindow 创建的主窗口，其余窗口维持默认行为
    if (!ownerWindow || ownerWindow.getTitle() !== "MindCraft-Agent") return
    event.preventDefault();
    // 主窗口里的本地 Markdown 导航（把 .md 拖进窗口非放置区、原生
    // <a href="file:///…">）改走应用内文档查看器。交给系统默认处理器只会
    // 再拉起一个 MindCraft 实例，由它把 file URL 当启动参数转交回这里。
    const markdownPath = resolveMarkdownFileUrl(url);
    if (markdownPath) {
      logRunLifecycleEvent('main:navigate-local-markdown', { doc: markdownPath })
      openMdInMain({ filePath: markdownPath, name: path.basename(markdownPath) })
      return;
    }
    // 其余（http/https 及别的本地文件）打开外部浏览器/系统默认应用
    openExternalUrl(url)
  };
  contents.on("new-window", handleMainWindowNavigation);
  contents.on("will-navigate", handleMainWindowNavigation);
});

// 主题持久化（IPC 文件存储，不依赖 Chromium localStorage）— extracted to themeStore.js
const userDataPath = app.getPath('userData')
ipcMain.on(CORE_CHANNELS.LOAD_THEME, (event) => { event.returnValue = loadThemeFromFile(userDataPath) })
ipcMain.on(CORE_CHANNELS.SAVE_THEME, (_, name) => {
  saveThemeToFile(userDataPath, name)
  try { desktopToastManager?.setTheme(name) } catch (_) {}
})

