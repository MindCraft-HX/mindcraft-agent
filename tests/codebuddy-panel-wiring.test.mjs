import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

/**
 * CodeBuddy 面板接线核对（上线前审查 P3-1 / P3-7 / P3-8 / P3-11 的回归测试）。
 *
 * 这几处修复都在 .vue 的模板 / 事件处理里，node 下跑不了组件，这里核对「接了哪根线」；
 * 能脱离组件跑的纯逻辑另有行为测试：
 *   - P3-7：loginStatusModel.mjs 的进度归一（codebuddy-login-status-model.test.mjs）、
 *           主进程 already_running / GET_STATUS 带回进度（codebuddy-agent-resume.test.cjs）
 *   - P3-11：这里把 _normCwd 抠出来真跑一遍
 */

const PANEL_DIR = '../packages/agent/src/components/codeBuddy/'

/** 读源码并统一成 LF（工作区里不少文件是 CRLF，片段的结束标记按 LF 写） */
const read = (rel) => fs.readFileSync(new URL(PANEL_DIR + rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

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
  const tag = slice(panel, '<APISetting', '</APISetting>')
  assert.match(tag, /v-if="!embedded"/)
  assert.match(tag, /@providerActivated="handleProviderActivated"/)
  assert.equal((panel.match(/<APISetting\b/g) || []).length, 1, '面板模板里只有一个设置页实例')

  // 非嵌入形态：面板自己的实例负责，照旧直接 emit
  const open = slice(panel, 'function openSettings() {', FUNCTION_END)
  assert.match(open, /if \(embedded\) \{\s+openSharedSettings\?\.\(\)\s+\} else \{\s+apiSettingRef\.value\?\.openSettings\?\.\(\)/)

  // 嵌入形态的唯一路径：共享设置 → window 事件 → 同一个处理函数
  const via = slice(panel, 'function onMindCraftProviderActivated(event) {', FUNCTION_END)
  assert.match(via, /event\?\.detail\?\.agentType !== 'codebuddy'\) return/)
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
  const call = fn.indexOf('codebuddyDeleteSession?.(')
  assert.ok(call >= 0, '应调用 codebuddyDeleteSession')
  // 从调用所在行的行首截起（返回值接在行首的 const 上）
  const after = fn.slice(fn.lastIndexOf('\n', call) + 1)
  // 修复前：返回值不检查、条目直接移除——磁盘记录还在，下次扫描又「复活」
  assert.match(after, /^\s+const deleteResult = await window\.electronAPI\.codebuddyDeleteSession\?\.\(\{\n/)
  const guard = after.indexOf('if (deleteResult.ok === false && deleteResult.error) {')
  const removal = after.indexOf('p.chats.findIndex(c => c.id === chat.id)')
  assert.ok(guard >= 0, '应检查删除结果')
  assert.ok(removal > guard, '失败时先 return，再谈移除侧栏条目')
  // 守卫分支只做两件事：提示、return（移除条目的代码在它之后）
  const guardBody = slice(after, 'if (deleteResult.ok === false && deleteResult.error) {', 'const p = activeProject.value')
  assert.match(guardBody, /ElMessage\.error\(t\('agent\.codebuddyDeleteFailed', \{ reason: String\(deleteResult\.error\) \}\)\)/)
  assert.match(guardBody, /\n +return\n/)
  assert.doesNotMatch(guardBody, /splice|switchChat|newChat/)
  // 不带原因的 ok:false = 本来就没有可删的记录（从未发过消息的新会话），照常移除
  assert.doesNotMatch(fn, /if \(deleteResult\.ok === false\) \{/)
})

// ---------------------------------------------------------------------------
// P3-11：编排 ensure-session 按归一化后的 cwd 找项目
// ---------------------------------------------------------------------------

test('P3-11: 编排 ensure-session 用 findProjectByCwd（斜杠方向 / 尾斜杠 / 大小写写法不同也能命中）', () => {
  const panel = read('index.vue')
  const fn = slice(panel, 'async function onOrchestrateEnsureSession(data) {', FUNCTION_END)
  assert.match(fn, /const project = cwd \? findProjectByCwd\(cwd\) : null/)
  // 修复前：裸 toLowerCase 比对，编排传来的 cwd 与侧栏写法不一致时找不到项目 →
  // 物化失败 → 后续流消息全被丢弃
  assert.doesNotMatch(fn, /p\.cwd\.toLowerCase\(\) === cwd\.toLowerCase\(\)/)
  assert.match(fn, /if \(!project\) return/)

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
})
