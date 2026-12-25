import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createCodebuddyHistoryAdapter } from '../packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs'
import { mergeScannedChatsPreservingRuntime } from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'

/**
 * CodeBuddy 面板接线核对（上线前审查 P3-1 / P3-7 / P3-8 / P3-9 / P3-11 / E2 的回归测试）。
 *
 * 这几处修复都在 .vue 的模板 / 事件处理里，node 下跑不了组件，这里核对「接了哪根线」；
 * 能脱离组件跑的纯逻辑另有行为测试：
 *   - P3-7：loginStatusModel.mjs 的进度归一（codebuddy-login-status-model.test.mjs）、
 *           主进程 already_running / GET_STATUS 带回进度（codebuddy-agent-resume.test.cjs）
 *   - P3-11：这里把 _normCwd 抠出来真跑一遍
 *   - E2：history adapter 不依赖组件，这里直接跑（存盘失败的去抖与回调）
 *   - P3-9：历史对位 / 裁剪 / 扣留回放（codebuddy-history-hydration.test.mjs）
 */

const PANEL_DIR = '../packages/agent/src/components/codeBuddy/'

/** 读源码并统一成 LF（工作区里不少文件是 CRLF，片段的结束标记按 LF 写） */
const read = (rel) => {
  if (rel === 'index.vue') {
    return ['../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', '../packages/agent/src/components/codeBuddy/panelProfile.mjs']
      .map(file => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
      .join('\n')
  }
  return fs.readFileSync(new URL(PANEL_DIR + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}

/** 面板之外的仓库源码（路径相对仓库根） */
const readRepo = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** 取 startMarker 起到 endMarker 之前的源码片段；任一标记找不到即失败（防止重构后静默空转） */
function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到 ${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到 ${endMarker}`)
  return source.slice(start, end)
}

const FUNCTION_END = '\n}\n'

// ---------------------------------------------------------------------------
// P3-1：embedded（共享设置）下面板不再常驻第二个设置页实例
// ---------------------------------------------------------------------------

test('P3-1: embedded 下只有共享设置那一个设置页实例——登录成功只处理一次', () => {
  const panel = read('index.vue')
  // 修复前：面板自己常驻一个永不显示的 APISetting；embedded 下共享设置弹层又挂一个，
  // 两个实例都订阅登录状态 → 一次登录成功触发两次 handleProviderActivated
  //（2 条「登录成功」toast + 当前会话里 2 条「已切换 API」系统消息）
  const tag = slice(panel, '<component :is="settingsComponent"', '/>')
  assert.match(tag, /v-if="!embedded"/)
  assert.match(tag, /@providerActivated="handleProviderActivated"/)
  assert.equal((panel.match(/<component :is="settingsComponent"/g) || []).length, 1, '共享壳里只有一个设置页实例')
  const wrapper = readRepo('packages/agent/src/components/codeBuddy/index.vue')
  assert.match(wrapper, /:settings-component="APISetting"/)

  // 非嵌入形态：面板自己的实例负责，照旧直接 emit。嵌入形态仍只走共享设置这一个实例，
  // 只是多传一个标签页键——从哪一家的输入框点进来就落到哪一家的设置页（2026-12-18 回归第 6 节第 1 条）。
  const open = slice(panel, 'function openSettings() {', FUNCTION_END)
  assert.match(open, /if \(embedded\) \{\s+(?:\/\/[^\n]*\n\s+)?openSharedSettings\?\.\([^)\n]*\)\s+\} else \{\s+apiSettingRef\.value\?\.openSettings\?\.\(\)/)

  // 嵌入形态的唯一路径：共享设置 → window 事件 → 同一个处理函数
  const via = slice(panel, 'function onMindCraftProviderActivated(event) {', FUNCTION_END)
  assert.match(via, /event\?\.detail\?\.agentType !== profile\.provider\) return/)
  assert.match(via, /void handleProviderActivated\(\)/)
})

// ---------------------------------------------------------------------------
// P3-7：登录进行中重开设置页，授权 URL 卡片不丢
// ---------------------------------------------------------------------------

test('P3-7: 设置页按主进程带回的登录进度恢复界面（already_running 与 GET_STATUS 两条路径）', () => {
  const s = read('components/APISetting.vue')

  // ① 登录中又点了一次「应用内登录」
  const startLogin = slice(s, 'async function startLogin() {', FUNCTION_END)
  const already = slice(startLogin, "if (reason === 'already_running') {", '// 主进程如实给出失败原因')
  assert.match(already, /resolveAlreadyRunningLoginState\(result\)/)
  assert.match(already, /loginState\.value = progress\.state/)
  assert.match(already, /if \(progress\.state === 'url-ready'\) authorizationUrl\.value = progress\.authorizationUrl/)
  // 修复前：一律 negotiating —— 授权 URL 卡片丢失，只能取消后重来
  assert.doesNotMatch(already, /loginState\.value = 'negotiating'/)

  // ② 登录中关掉又重开设置页：新实例打开时拉状态
  const refresh = slice(s, 'async function refreshLoginStatus() {', FUNCTION_END)
  assert.match(refresh, /restoreInProgressLogin\(status\?\.loginProgress\)/)
  const restore = slice(s, 'function restoreInProgressLogin(progress) {', FUNCTION_END)
  // 本实例已在跟踪这次登录（或用户刚点了登录按钮）：不覆盖它已经拿到的推送
  assert.match(restore, /if \(loginStarting\.value \|\| isBusyLoginState\(loginState\.value\)\) return/)
  assert.match(restore, /resolveAlreadyRunningLoginState\(progress\)/)
  assert.match(restore, /if \(!isBusyLoginState\(restored\.state\)\) return/)
  assert.match(restore, /loginState\.value = restored\.state/)
  assert.match(restore, /authorizationUrl\.value = restored\.authorizationUrl/)
})

// ---------------------------------------------------------------------------
// P3-8：删除会话失败不再被吞掉
// ---------------------------------------------------------------------------

test('P3-8: 删除会话——主进程给了原因的失败如实提示并保留条目', () => {
  const panel = read('index.vue')
  const fn = slice(panel, 'async function requestDeleteChat(chat) {', FUNCTION_END)
  const call = fn.indexOf("invoke('deleteSession', {")
  assert.ok(call >= 0, '应调用 profile 声明的 deleteSession IPC')
  // 从调用所在行的行首截起（返回值接在行首的 const 上）
  const after = fn.slice(fn.lastIndexOf('\n', call) + 1)
  // 修复前：返回值不检查、条目直接移除——磁盘记录还在，下次扫描又「复活」
  assert.match(after, /^\s+const deleteResult = await invoke\('deleteSession', \{\n/)
  const guard = after.indexOf('if (deleteResult.ok === false && deleteResult.error) {')
  const removal = after.indexOf('p.chats.findIndex(c => c.id === chat.id)')
  assert.ok(guard >= 0, '应检查删除结果')
  assert.ok(removal > guard, '失败时先 return，再谈移除侧栏条目')
  // 守卫分支只做两件事：提示、return（移除条目的代码在它之后）
  const guardBody = slice(after, 'if (deleteResult.ok === false && deleteResult.error) {', 'const p = activeProject.value')
  assert.match(guardBody, /ElMessage\.error\(t\(profile\.i18n\.deleteFailed, \{ reason: String\(deleteResult\.error\) \}\)\)/)
  assert.match(guardBody, /\n +return\n/)
  assert.doesNotMatch(guardBody, /splice|switchChat|newChat/)
  // 不带原因的 ok:false = 本来就没有可删的记录（从未发过消息的新会话），照常移除
  assert.doesNotMatch(fn, /if \(deleteResult\.ok === false\) \{/)

  // 独立验收 R6：路径没定位到（CLI 另起会话后旧路径已作废）时主进程按 id 找 transcript，
  // 照样会删磁盘上的会话记录——确认文案不能只看 filePath；删除请求必须带上 id
  assert.match(fn, /confirmDialogRef\.value\?\.open\(chat\.filePath \|\| chat\.cliSessionId\n {4}\? \{/)
  const callIndex = fn.indexOf("invoke('deleteSession', {")
  const payload = slice(fn.slice(callIndex), '{', '})')
  // slice 不含结束标记：截到收尾的 `})` 之前
  assert.match(payload, /^\{\n {4}chatKey: chat\.sessionId,\n {4}filePath: chat\.filePath \|\| '',\n {4}cliSessionId: chat\.cliSessionId \|\| '',\n {2}$/)
  assert.match(fn, /await saveHistory\(\{ immediate: true, force: true \}\)/,
    '官方删除成功后必须等待强制 panel-state 保存，不能受冷却影响')
})

// ---------------------------------------------------------------------------
// P3-11：编排 ensure-session 按归一化后的 cwd 找项目
// ---------------------------------------------------------------------------

test('P3-11: 编排 ensure-session 复用 cwd 项目；项目缺失时同步创建后再物化 chat', () => {
  const panel = read('index.vue')
  const fn = slice(panel, 'async function onOrchestrateEnsureSession(data) {', FUNCTION_END)
  assert.match(fn, /ensureCliAgentProjectForOrchestration\(\{/)
  assert.match(fn, /findExisting: findProjectByCwd/)
  assert.match(fn, /createAndActivate: createOrchestratedProject/)
  // 修复前：裸 toLowerCase 比对，或找不到项目立即 return，后续流消息全被丢弃。
  assert.doesNotMatch(fn, /p\.cwd\.toLowerCase\(\) === cwd\.toLowerCase\(\)/)
  assert.match(fn, /const \{ project, created \} =/)
  assert.match(fn, /if \(!project\) return/)
  const materialize = fn.indexOf('project.chats.unshift(chat)')
  assert.ok(materialize > 0)
  assert.doesNotMatch(fn.slice(0, materialize), /\bawait\b/,
    '项目与 chat 必须同步物化，不能先等扫描而错过紧随其后的编排消息')
  assert.match(fn, /if \(created && activeProjectId\.value === project\.id\) switchChat\(chat\.id\)/,
    '前台新建项目要打开目标会话；后台跨项目建项保持当前会话，不抢切用户焦点')
  assert.match(fn, /saveHistory\(\{ immediate: true, force: true \}\)/)
  // 独立验收 R5：cwd 先去掉首尾空白——否则物化出来的会话带着带空格的 cwd
  assert.match(fn, /const cwd = String\(data\?\.cwd \|\| ''\)\.trim\(\)/)

  // 归一规则真跑一遍（把 _normCwd 抠出来执行；片段不含结尾的 }，这里补上）
  const norm = slice(panel, 'function _normCwd(s) {', FUNCTION_END)
  const normalize = new Function(`${norm}\n}; return _normCwd`)()
  assert.equal(normalize('D:\\Work\\Demo\\'), 'd:/work/demo')
  assert.equal(normalize('d:/work/demo'), 'd:/work/demo')
  assert.equal(normalize('D:/Work/Demo'), 'd:/work/demo')
  assert.equal(normalize('\\\\server\\share\\repo\\'), '//server/share/repo')
  assert.equal(normalize(''), '')
  assert.equal(normalize(null), '')
  assert.equal(normalize(undefined), '')
  // 不是「归一过头」：不同路径仍然不同
  assert.notEqual(normalize('d:/work/demo'), normalize('d:/work/demo2'))
  assert.notEqual(normalize('d:/work/demo'), normalize('e:/work/demo'))
  // 独立验收 R5：首尾空白不算路径的一部分（修复前：' d:\\work\\demo ' 对不上项目，物化被丢）
  assert.equal(normalize(' d:\\work\\demo '), 'd:/work/demo')
  assert.equal(normalize('\tD:/work/demo\n'), 'd:/work/demo')
  assert.equal(normalize('   '), '')
  // 路径中间的空格是路径的一部分，不能动
  assert.equal(normalize('D:/my work/demo'), 'd:/my work/demo')
})

test('编排项目物化：已有项目不抢切，缺失项目只创建并激活一次', async () => {
  const { ensureCliAgentProjectForOrchestration } = await import(
    '../packages/agent/src/components/agentCommon/utils/orchestrationMaterialization.mjs'
  )
  const existing = { id: 'proj-existing', cwd: 'D:/Work/Demo', chats: [] }
  const existingResult = ensureCliAgentProjectForOrchestration({
    cwd: existing.cwd,
    findExisting: () => existing,
    createAndActivate: () => assert.fail('已有项目不得重复创建或抢切'),
  })
  assert.deepEqual(existingResult, { project: existing, created: false })

  const created = { id: 'proj-created', cwd: 'D:/Work/New', chats: [] }
  const calls = []
  const createdResult = ensureCliAgentProjectForOrchestration({
    cwd: created.cwd,
    findExisting: () => null,
    createAndActivate: cwd => { calls.push(cwd); return created },
  })
  assert.deepEqual(createdResult, { project: created, created: true })
  assert.deepEqual(calls, [created.cwd])

  const emptyResult = ensureCliAgentProjectForOrchestration({
    cwd: '',
    findExisting: () => null,
    createAndActivate: () => assert.fail('空 cwd 不得创建项目'),
  })
  assert.deepEqual(emptyResult, { project: null, created: false })
})

test('重启回归：官方空扫描淘汰已删除绑定，但保留正常历史与本地草稿', () => {
  const deleted = {
    id: 'chat-deleted', sessionId: 'codebuddy-session-deleted', cliSessionId: 'deleted-cli',
    filePath: 'D:/cb/deleted.jsonl', _restoredFromPanelState: true, _resumeAllowed: true,
    thinking: false,
  }
  const normal = {
    id: 'chat-normal', sessionId: 'codebuddy-session-normal', cliSessionId: 'normal-cli',
    filePath: 'D:/cb/normal.jsonl', _restoredFromPanelState: true, _resumeAllowed: true,
  }
  const localDraft = {
    id: 'chat-local', sessionId: 'codebuddy-session-local', cliSessionId: '', filePath: '',
    _restoredFromPanelState: true,
  }
  const merged = mergeScannedChatsPreservingRuntime(
    [deleted, normal, localDraft],
    [normal],
    { activeChatId: deleted.id },
  )
  assert.deepEqual(merged.map(chat => chat.id), [normal.id, localDraft.id])

  const panel = read('index.vue')
  const refresh = slice(panel, 'async function refreshProjectSessionsInBackground(project) {', FUNCTION_END)
  assert.doesNotMatch(refresh, /if \(!scoped\.length\)/,
    '成功的空扫描也必须进入共享合并，不能提前保留旧 panel-state')
  assert.match(refresh, /project\.chats = sortChatsByRecency\(mergedChats\)/,
    '合并结果为空时也不能回退到旧绑定列表')
  assert.doesNotMatch(refresh, /if \(project\.id !== activeProjectId\.value\) return null/,
    '启动时非活跃项目也要完成删除对账')
  const fetch = slice(panel, 'async function fetchScanSummaries(cwd', FUNCTION_END)
  assert.match(fetch, /Array\.isArray\(result\?\.sessions\) \? result\.sessions : null/,
    '扫描响应异常必须区别于权威空扫描，避免误删正常历史')
})

// ---------------------------------------------------------------------------
// E2：会话列表没存上要传到界面上
// ---------------------------------------------------------------------------

test('E2: 会话列表落盘失败——adapter 连续失败只报一次，成功后复位，IPC 抛错同样算失败', async () => {
  const reported = []
  const warns = []
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevWarn = console.warn
  let outcome = { ok: true }
  globalThis.window = {
    electronAPI: {
      codebuddySaveCodePanelState: async () => outcome,
      codebuddySaveCodePanelStateSync: () => outcome,
    },
  }
  console.warn = (...args) => warns.push(args.join(' '))
  try {
    const adapter = createCodebuddyHistoryAdapter({
      buildPersistableChat: c => c,
      isSuspiciousSlashChat: () => false,
      isMeaningfulCodebuddyLocalDraft: () => true,
      filterMessage: arr => arr,
      onSaveFailed: (error) => reported.push(String(error)),
    })
    const payload = { projects: [] }

    // 保存成功：不报
    await adapter.saveAsync(payload, { force: true })
    assert.deepEqual(reported, [])

    // 连续失败：保存按冷却连续触发，只提示第一次（日志也只记一次）
    // 修复前：主进程写失败恒回 true，这里永远收不到失败
    outcome = { ok: false, error: 'EPERM' }
    await adapter.saveAsync(payload, { force: true })
    await adapter.saveAsync(payload, { force: true })
    adapter.saveSync(payload)
    assert.deepEqual(reported, ['EPERM'])
    assert.equal(warns.length, 1)
    assert.match(warns[0], /EPERM/)

    // 成功一次后复位：下一次失败要再提示
    outcome = { ok: true }
    await adapter.saveAsync(payload, { force: true })
    outcome = { ok: false, error: 'ENOSPC' }
    adapter.saveSync(payload)
    assert.deepEqual(reported, ['EPERM', 'ENOSPC'])

    // IPC 本身抛错（invoke 被拒绝 / preload 断掉）同样算失败
    outcome = { ok: true }
    await adapter.saveAsync(payload, { force: true })
    globalThis.window.electronAPI.codebuddySaveCodePanelState = async () => { throw new Error('ipc broken') }
    await adapter.saveAsync(payload, { force: true })
    assert.equal(reported.at(-1), 'ipc broken')
    globalThis.window.electronAPI.codebuddySaveCodePanelState = async () => ({ ok: true })
    await adapter.saveAsync(payload, { force: true })
    globalThis.window.electronAPI.codebuddySaveCodePanelStateSync = () => { throw new Error('sync broken') }
    adapter.saveSync(payload)
    assert.deepEqual(reported, ['EPERM', 'ENOSPC', 'ipc broken', 'sync broken'])

    // 不在 Electron 里（没有 electronAPI）：不算落盘失败，也不抛
    globalThis.window = {}
    reported.length = 0
    await adapter.saveAsync(payload, { force: true })
    adapter.saveSync(payload)
    assert.deepEqual(reported, [])

    // 没接回调的面板照常工作
    const bare = createCodebuddyHistoryAdapter({ buildPersistableChat: c => c, onSaveFailed: null })
    globalThis.window = { electronAPI: { codebuddySaveCodePanelState: async () => ({ ok: false, error: 'EPERM' }) } }
    await bare.saveAsync(payload, { force: true })
  } finally {
    console.warn = prevWarn
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow)
    else delete globalThis.window
  }
})

test('E2: 落盘失败一路接到界面——主进程返回真实结果，面板提示里带上原因', () => {
  // 主进程：两个保存通道都原样返回 store 的 { ok, error }
  // 修复前：async 处理器隐式返回 true、sync 通道回 event.returnValue = true
  const agent = readRepo('packages/agent/electron/codebuddyAgent.js')
  const save = slice(agent, "ipcMain.handle(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE, (_, payload) =>", '\n')
  // 片段截到行尾：…(_, payload) => writeCodebuddyPanelState(payload));
  assert.match(save, /=> writeCodebuddyPanelState\(payload\)\);$/)
  assert.doesNotMatch(save, /return true/)
  const saveSync = slice(agent, 'ipcMain.on(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {', '\n  })')
  assert.match(saveSync, /event\.returnValue = writeCodebuddyPanelState\(payload\)/)
  assert.doesNotMatch(saveSync, /returnValue = true/)

  // 渲染端 composable：把面板的回调交给 adapter
  const composable = read('composables/useCodebuddyHistory.js')
  assert.match(composable, /onPersistFailed = null,/)
  assert.match(composable, /onSaveFailed: onPersistFailed,/)

  // 面板：失败时提示用户，文案里带失败原因
  const panel = read('index.vue')
  const call = slice(panel, 'useHistory({', '\n})')
  const handler = slice(call, 'onPersistFailed: (error) => {', '\n  },')
  assert.match(handler, /ElMessage\.warning\(\{/)
  assert.match(handler, /message: t\(profile\.i18n\.persistFailed, \{ reason: String\(error \|\| 'unknown'\) \}\)/)
  // 失败提示不能是「静默 console」
  assert.doesNotMatch(handler, /console\./)
})

// ---------------------------------------------------------------------------
// P3-9：历史懒加载——加载失败不再当成空会话；只补更早的历史、不替换内存消息
//（对位 / 裁剪 / 扣留回放的规则有行为测试：codebuddy-history-hydration.test.mjs）
// ---------------------------------------------------------------------------

test('P3-9: 历史懒加载——加载失败不再当成空会话；内存已有消息时只把更早的磁盘历史接到前面', () => {
  const panel = read('index.vue')
  const load = slice(panel, 'async function ensureSessionMessagesLoaded(chat) {', FUNCTION_END)

  // 同一会话同时只加载一次
  assert.match(load, /^ {2}if \(chat\._loadingMessages\) return\n {2}chat\._loadingMessages = true\n/m)

  // 修复前：catch 里直接 _messagesLoaded = true——读失败的会话在界面上就是一个空白会话，而且再也不重试
  const catchBlock = slice(load, '} catch (e) {', '\n  } finally {')
  assert.doesNotMatch(catchBlock, /^\s*chat\._messagesLoaded = true/m)
  assert.match(catchBlock, /ElMessage\.warning\(\{/)
  assert.match(catchBlock, /message: t\(profile\.i18n\.historyLoadFailed, \{ name: chat\.name \|\| '', reason: String\(e\?\.message \|\| e\) \}\)/)

  // 整段采用磁盘只在内存里没有消息时（头部多余消息入弹性缓冲池，界面保留最近 MAX_MESSAGES 条）
  // 修复前：运行中的会话也会先清空内存消息再整段替换——本轮刚产生的消息全丢
  const replaceBranch = slice(load, 'if (!memory.length) {', '\n      return\n    }')
  assert.match(replaceBranch, /const stashed = elasticHistory\.stashInitialTail\(chat\.id, diskMessages, \{/)
  assert.match(replaceBranch, /chunkedHistoryMount\.mountStaged\(chat, tailMessages/)
  assert.match(replaceBranch, /chat\.messages = tailMessages/)
  assert.match(replaceBranch, /const notice = buildHistoryCroppedNotice\(chat, \{/)
  assert.doesNotMatch(panel, /shouldResetMessagesForDiskReload/)
  assert.doesNotMatch(panel, /\._messagesLoaded = true\s+chat\.messages = /)

  // 内存里已有消息：运行中以内存为准不加载；空闲后只把更早的轮次接到前面
  const hydrateGuard = load.indexOf('if (!canHydrateChatFromDisk(chat, { hasIncomingDiskMessages: true })) return')
  const merge = load.indexOf('const merged = history.mergeOlder(memory, diskMessages)')
  assert.ok(hydrateGuard >= 0 && merge > hydrateGuard, '先判断能否水合，再合并')
  // 磁盘还没记到内存里的轮次：保持未加载，稍后重试——不能标成已加载
  const behind = load.indexOf("if (merged.status === 'disk_behind') return")
  const markLoaded = load.indexOf('chat._messagesLoaded = true', merge)
  assert.ok(behind > merge && markLoaded > behind, '顺序：合并 → disk_behind 直接返回 → 才标记已加载')
  assert.match(load, /prependHistory\(chat, olderToShow, chat\.hasMoreHistory \|\| chat\._diskTruncated \|\| chat\._bufferTruncated\)/)
  // 接上来的历史落在视口上方：用户正在看的那条消息不跳
  const prepend = slice(panel, 'function prependHistory(chat, older, cropped) {', FUNCTION_END)
  assert.match(prepend, /scrollEl\.scrollTop = oldScrollTop \+ \(scrollEl\.scrollHeight - oldScrollHeight\)/)
})

test('B3-1/2/3: 已显示条数包含内存消息；裁减保留专用提示并将溢出头部入弹性缓冲池', () => {
  const panel = read('index.vue')
  const load = slice(panel, 'async function ensureSessionMessagesLoaded(chat) {', FUNCTION_END)
  // B3-1：接上更早历史时按内存已有有效消息计算剩余槽位，超出 MAX_MESSAGES 的头部先入缓冲池
  assert.match(load, /const room = Math\.max\(0, MAX_MESSAGES - effectiveMemoryCount\)/)
  assert.match(load, /elasticHistory\.stashTrimmedHead\(chat\.id, olderToStash/)

  // B3-2：专用标记让 trimMessages 能识别并保留提示；普通 system 消息不参与
  const notice = slice(panel, 'function buildHistoryCroppedNotice(', FUNCTION_END)
  assert.match(notice, /\[history\.croppedNoticeField\]: true/)
  const trim = slice(panel, 'function trimMessages(tab, skipScrollCompensation) {', FUNCTION_END)
  assert.match(trim, /elasticHistory\.stashTrimmedHead\(tab\.id, dropped/)
  assert.match(trim, /const cutIdx = elasticHistory\.resolveCutIndex\(effective\)/)
  assert.match(trim, /const keptTail = effective\.slice\(cutIdx\)/)
  assert.match(trim, /tab\.messages\.splice\(0, tab\.messages\.length, \.\.\.\(notice \? \[notice\] : \[\]\), \.\.\.keptTail\)/)
  assert.doesNotMatch(trim, /const overflow = tab\.messages\.length - MAX_MESSAGES/)

  // B3-3 的上限不变量由 compose/cap 与弹性缓冲纯函数测试锁定；这里锁面板确实按 MAX_MESSAGES 限制
  const prepend = slice(panel, 'function prependHistory(chat, older, cropped) {', FUNCTION_END)
  assert.match(prepend, /limit: notice \? \(MAX_MESSAGES \+ 1\) : MAX_MESSAGES/)
})

test('B3-5: 真实 adapter 保存载荷保留 _messagesLoaded，旧 mock 缺字段时不强加默认值', () => {
  const adapter = createCodebuddyHistoryAdapter({
    buildPersistableChat: c => ({ ...c }),
    isSuspiciousSlashChat: () => false,
    isMeaningfulCodebuddyLocalDraft: () => true,
    filterMessage: arr => arr,
  })
  const build = chat => adapter.buildPanelState({
    projects: [{ id: 'proj-1', name: 'p', cwd: 'D:/work', chats: [chat] }],
    lastCwd: 'D:/work',
    skipStreaming: false,
  }).projects[0].chats[0]

  assert.equal(build({ id: 'chat-a', sessionId: 'a', _messagesLoaded: false })._messagesLoaded, false)
  assert.equal(build({ id: 'chat-b', sessionId: 'b', _messagesLoaded: true })._messagesLoaded, true)
  assert.equal(Object.hasOwn(build({ id: 'chat-c', sessionId: 'c' }), '_messagesLoaded'), false)
})

test('B3-5/6: 空结果保持可重试；删除后不提示，连续失败只提示一次并持久化加载进度', () => {
  const panel = read('index.vue')
  const load = slice(panel, 'async function ensureSessionMessagesLoaded(chat) {', FUNCTION_END)
  const empty = slice(load, 'if (!result?.exists || !Array.isArray(result.events) || !result.events.length) {', '\n    }')
  assert.doesNotMatch(empty, /_messagesLoaded = true/)

  const failed = slice(load, '  } catch (e) {', '\n  } finally {')
  assert.match(failed, /if \(!findChatBySessionKey\(chat\.sessionId\)\) return/)
  assert.match(failed, /if \(chat\._historyLoadFailureNotified\) return/)
  assert.match(failed, /chat\._historyLoadFailureNotified = true/)
  assert.equal((load.match(/chat\._historyLoadFailureNotified = false/g) || []).length, 2, '两条成功路径都复位连续失败提示')

  const restored = slice(panel, 'function makeRestoredChat(c, messages) {', FUNCTION_END)
  assert.match(
    restored,
    /_messagesLoaded: \(\(c\.cliSessionId \|\| c\.filePath\) && !msgs\.length\)\s*\?\s*false\s*:\s*\(typeof c\._messagesLoaded === 'boolean' \? c\._messagesLoaded : Boolean\(msgs\.length\)\)/,
  )
})

test('B3-4: 非排队拒收气泡带未接收标记，不参与后续磁盘历史对位', () => {
  const panel = read('index.vue')
  const send = slice(panel, 'async function sendMessage(textOverride = null, targetTab = null) {', FUNCTION_END)
  const rejected = slice(send, '// 非 queueable 拒绝：', '\n    saveHistory()')
  // 2026-12-18 真机验证后的更正：标记写在会话数组里取出来的那一份（storedMsg）上。原来写的是入栈前的原始对象，
  // 它不经过响应式代理，改了之后气泡不会重新渲染；行为测试在 tests/cli-agent-composer-assist.test.mjs。
  assert.match(rejected, /storedMsg\[history\.notAcceptedField\] = true/)
  assert.match(rejected, /storedMsg\[history\.notAcceptedField\] = true\n {4}runtime\.markIdle\(tab\)/)
})

test('P3-9: 懒加载期间扣住目标会话的消息流（AGENT_DONE 也扣）；接不上的会话在切回 / 编排物化 / 本轮结束时补做', () => {
  const panel = read('index.vue')
  const load = slice(panel, 'async function ensureSessionMessagesLoaded(chat) {', FUNCTION_END)
  const done = slice(panel, 'function onOrderedAgentDone(payload) {', FUNCTION_END)
  const message = slice(panel, 'function onAgentMessageOrdered(payload) {', FUNCTION_END)

  // 扣留规则在纯模块里（有行为测试）；面板只负责接线
  const gate = slice(panel, 'const heldStream = history.createHeldStream({', '\n})')
  assert.match(gate, /resolveChat: payload => findChatBySessionKey\(payload\?\.sessionId\)/)
  assert.match(gate, /applyMessage: onAgentMessage/)
  assert.match(gate, /applyDone: onOrderedAgentDone/)
  // 加载结束（无论成功失败）后回放
  assert.match(load, /\} finally \{\n {4}chat\._loadingMessages = false\n {4}heldStream\.replay\(chat\)/)
  // 两个入口都先过扣留，没扣下才真正处理
  assert.match(done, /^function onOrderedAgentDone\(payload\) \{\n {2}if \(heldStream\.done\(payload\)\) return\n {2}onAgentDone\(payload\)/)
  assert.match(message, /^function onAgentMessageOrdered\(payload\) \{\n {2}if \(heldStream\.message\(payload\)\) return\n {2}onAgentMessage\(payload\)/)
  // 监听器注册的是带扣留的入口
  assert.match(panel, /listen\('onAgentMessage', onAgentMessageOrdered\)/)
  assert.match(panel, /listen\('onAgentDone', onOrderedAgentDone\)/)

  // 本轮结束：上次加载失败的、或懒加载结果回来前会话已经在运行的——现在空闲了，补做
  assert.match(done, /const settledChat = payload\?\.sessionId \? findChatBySessionKey\(payload\.sessionId\) : null\n {2}if \(settledChat && !settledChat\._messagesLoaded\) void ensureSessionMessagesLoaded\(settledChat\)/)

  // 编排物化：目标会话已存在但历史没读过 → 趁指令气泡还没到先读历史
  const ensure = slice(panel, 'async function onOrchestrateEnsureSession(data) {', FUNCTION_END)
  const existingBranch = slice(ensure, 'if (existing) {', '\n  }')
  assert.match(existingBranch, /void ensureSessionMessagesLoaded\(existing\)/)

  // 切回会话：已有消息但历史还没接上的同样触发（修复前只有空会话才触发，接不上的永远不会再试）
  const switchChatFn = slice(panel, 'function switchChat(id) {', FUNCTION_END)
  assert.match(switchChatFn, /if \(\(chat\?\.cliSessionId \|\| chat\?\.filePath\) && !chat\._messagesLoaded\) \{/)
  assert.doesNotMatch(switchChatFn, /_messagesLoaded && !\(chat\.messages \|\| \[\]\)\.length\)/)
  // 懒加载期间用户已经切走：不把容器 / 滚动 / 焦点抢回那个会话
  const lazy = slice(switchChatFn, 'void ensureSessionMessagesLoaded(chat).finally(() => {', '\n      })')
  assert.match(lazy, /if \(activeChatId\.value !== chatId\) return/)
  // 删掉的空操作：_messagesLoaded = Boolean(有消息) && _messagesLoaded 恒不变，注释却写着「允许下次切回时重读」
  assert.doesNotMatch(panel, /cached\._messagesLoaded = Boolean\(/)
  assert.doesNotMatch(panel, /允许下次切回时重读/)
})
