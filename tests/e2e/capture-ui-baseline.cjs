#!/usr/bin/env node
'use strict'

/**
 * codeHub UI 基线：采集与对照（迁移阶段 0，见 docs/codehub/migration-plan.md）。
 *
 * 在架构迁移开始前，用确定性的条件把四家 Provider 的真实 Electron 窗口截图和
 * 结构性事实冻结下来；后续任何阶段的失败都能与迁移前逐项对照。
 *
 *   node tests/e2e/capture-ui-baseline.cjs capture --out <dir> [--bin <exe>] [--themes dark,light] [--providers a,b]
 *   node tests/e2e/capture-ui-baseline.cjs compare <dirA> <dirB> [--report <json>]
 *
 * 确定性条件：
 *   - 固定沙箱目录（%TEMP%/mindcraft-ui-baseline），每个主题采集前清空重建；
 *   - 隔离的 HOME / USERPROFILE / userData；不触发登录，不发送任何对话；
 *   - 占位凭据（.invalid 顶级域）只用于让界面进入“已配置”状态，不会发出请求；
 *   - Claude / Codex 的已有会话由合成 transcript 种子产生，时间相对“现在”生成，
 *     避免侧栏的日期分组随采集日期漂移；
 *   - 窗口使用应用默认尺寸；实际的 innerWidth / innerHeight / devicePixelRatio 记入 manifest。
 *
 * 约束：零依赖；不修改产品代码。E2E 钩子（electron/e2eSmokeHook.js）在写就绪信号前
 * 会打开一个浏览器预览标签并探测终端，本脚本在截图前关闭这些噪音。
 *
 * “迁移前”的两个参照：
 *   - 被否决的 1.4.9-wb.3 打包产物：--bin dist_electron/win-unpacked/MindCraft-Agent.exe
 *   - 当前工作区：先 npm run build，再不带 --bin 运行（dev electron）
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { spawn, spawnSync } = require('node:child_process')
const driver = require('./e2e-driver.cjs')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const DEFAULT_SANDBOX = path.join(os.tmpdir(), 'mindcraft-ui-baseline')
const THEMES = ['dark', 'light', 'blue', 'brown']
const READY_TIMEOUT_MS = 150000
const NAV_TIMEOUT_MS = 20000

const PROVIDER_ORDER = ['claude-code', 'codex', 'antigravity', 'workbuddy']
const PROVIDERS = {
  'claude-code': { picker: 'Claude Code', settingsTab: 'Claude Code', icon: 'icon-mindcraft-claude1', core: true, history: true, seededProject: true },
  codex: { picker: 'GPT Codex', settingsTab: 'GPT Codex', icon: 'icon-ChatGPT', core: true, history: true, seededProject: true },
  antigravity: { picker: 'Antigravity', settingsTab: 'Antigravity', icon: 'agent-icon-antigravity' },
  workbuddy: { picker: 'WorkBuddy', settingsTab: 'WorkBuddy', icon: 'agent-icon-workbuddy' },
}

const CLAUDE_SESSION_ID = 'b1a2e000-0000-4000-8000-00000000c1ad'
const CODEX_THREAD_ID = '0b1a2e00-0000-4000-8000-00000000c0de'
const DRAFT_TEXT = 'Summarize the changes in src/main.js and list the follow-up tasks.\n第二行：请同时给出中文说明。'
const USER_PROMPT = 'Read src/main.js and summarize what the function does.'
const ASSISTANT_ANSWER = '`greet(name)` returns a greeting string that embeds the given name.\n\n- Input: `name`\n- Output: `hello <name>`\n\nIt is a pure function with no side effects.'
const MAIN_JS = 'export function greet(name) {\n  return `hello ${name}`\n}\n'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex')
const pad = n => String(n).padStart(2, '0')

// ---------------------------------------------------------------------------
// 沙箱与种子
// ---------------------------------------------------------------------------

function createSandbox(root) {
  fs.rmSync(root, { recursive: true, force: true })
  const home = path.join(root, 'home')
  const userData = path.join(root, 'userData')
  const project = path.join(root, 'project')
  for (const dir of [home, userData, path.join(project, 'src')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(project, 'README.md'), '# baseline project\n\nDeterministic workspace for the codeHub UI baseline.\n', 'utf8')
  fs.writeFileSync(path.join(project, 'src', 'main.js'), MAIN_JS, 'utf8')
  return { root, home, userData, project, readyFile: path.join(root, 'ready.json') }
}

/**
 * Claude / Codex 的选目录 IPC（claude/uiUtilsIpc.js、codex/environmentIpc.js）各自注册，
 * 总是弹出真实的系统对话框，不支持 E2E 的确定性目录桩。因此这两家与仓库内其他 e2e
 * 脚本一致：启动前往 userData 写入 cwdLocked 的项目，由面板在启动时恢复。
 * 面板状态里只放项目，不放会话——会话列表走真实的官方 transcript 扫描路径。
 */
function seedPanelStates(sandbox) {
  const project = { id: 'p-baseline', name: 'project', cwd: sandbox.project, cwdLocked: true, chats: [] }
  const state = { projects: [project], activeProjectId: project.id, activeChatId: null, lastCwd: sandbox.project }
  for (const file of ['claude-panel-state.json', 'codex-panel-state.json']) {
    fs.writeFileSync(path.join(sandbox.userData, file), JSON.stringify(state), 'utf8')
  }
}

function claudeProjectSlug(cwd) {
  // 与 claudeAgent.js getClaudeProjectsRootDir 一致：非字母数字一律替换为 “-”。
  return String(cwd).split('').map(ch => (/[a-zA-Z0-9]/.test(ch) ? ch : '-')).join('')
}

/**
 * 种子会话的时钟固定在当天的特定时刻（而不是“现在减 N 分钟”）：
 * 侧栏条目的元信息显示的是“时:分 · 文件大小”，用相对时间会让同一状态的截图每次都不同。
 * 只有在凌晨 00:30 之前运行时才退回到前一天 23:55（此时日期分组会变成“昨天”）。
 */
function seedClock(hour, minute) {
  const now = new Date()
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
  if (at.getTime() > now.getTime() - 30 * 60 * 1000) at.setDate(at.getDate() - 1)
  return at.getTime()
}

/** 合成的 Claude Code transcript（结构仿照真实 CLI 输出）。UI 基线的种子与 Metrics 基线的样本共用这一个构造函数。 */
function buildClaudeTranscriptLines({ cwd, t0 }) {
  const ts = offset => new Date(t0 + offset * 1000).toISOString()
  const sid = CLAUDE_SESSION_ID
  const u = n => `b1a2e000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const usage = (input, creation, read, output) => ({ input_tokens: input, cache_creation_input_tokens: creation, cache_read_input_tokens: read, output_tokens: output })
  return [
    { type: 'user', uuid: u(1), parentUuid: null, sessionId: sid, timestamp: ts(0), cwd, version: '2.1.214', gitBranch: '', userType: 'external', message: { role: 'user', content: USER_PROMPT } },
    { type: 'assistant', uuid: u(2), parentUuid: u(1), sessionId: sid, timestamp: ts(2), cwd, requestId: 'req_b1a2e001', message: { id: 'msg_b1a2e001', role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'I will read the file first.' }], usage: usage(8, 1200, 0, 12) } },
    { type: 'assistant', uuid: u(3), parentUuid: u(2), sessionId: sid, timestamp: ts(3), cwd, requestId: 'req_b1a2e002', message: { id: 'msg_b1a2e002', role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'tool_use', id: 'toolu_b1a2e001', name: 'Read', input: { file_path: path.join(cwd, 'src', 'main.js') } }], usage: usage(4, 300, 1208, 48) } },
    { type: 'user', uuid: u(4), parentUuid: u(3), sessionId: sid, timestamp: ts(4), cwd, message: { role: 'user', content: [{ tool_use_id: 'toolu_b1a2e001', type: 'tool_result', content: MAIN_JS, is_error: false }] } },
    { type: 'assistant', uuid: u(5), parentUuid: u(4), sessionId: sid, timestamp: ts(6), cwd, requestId: 'req_b1a2e003', message: { id: 'msg_b1a2e003', role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: ASSISTANT_ANSWER }], usage: usage(260, 0, 1516, 64) } },
    { type: 'result', subtype: 'success', is_error: false, duration_ms: 4200, num_turns: 3, result: ASSISTANT_ANSWER, sessionId: sid, timestamp: ts(8), cwd, total_cost_usd: 0.0042, usage: usage(272, 1500, 2724, 124), modelUsage: { 'claude-sonnet-4-5': { inputTokens: 272, cacheCreationInputTokens: 1500, cacheReadInputTokens: 2724, outputTokens: 124 } } },
  ]
}

function seedClaudeSession(sandbox) {
  const cwd = sandbox.project
  const dir = path.join(sandbox.home, '.claude', 'projects', claudeProjectSlug(cwd))
  fs.mkdirSync(dir, { recursive: true })
  const lines = buildClaudeTranscriptLines({ cwd, t0: seedClock(0, 5) })
  const file = path.join(dir, `${CLAUDE_SESSION_ID}.jsonl`)
  fs.writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8')
  return { file, sessionId: CLAUDE_SESSION_ID }
}

/** 合成的 Codex rollout（结构仿照 codex-cli 0.162.0 的 sessions/<年>/<月>/<日>/rollout-*.jsonl）。 */
function buildCodexRolloutLines({ cwd, t0 }) {
  const ts = offset => new Date(t0 + offset * 1000).toISOString()
  const tokens = (input, cached, output, reasoning) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output })
  return [
    { timestamp: ts(0), ordinal: 0, type: 'session_meta', payload: { session_id: CODEX_THREAD_ID, id: CODEX_THREAD_ID, timestamp: ts(0), cwd, runtime_workspace_roots: [cwd], originator: 'codex_cli_rs', cli_version: '0.162.0', source: 'cli', thread_source: 'user', model_provider: 'baseline', base_instructions: null } },
    { timestamp: ts(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: USER_PROMPT }] } },
    { timestamp: ts(1), type: 'turn_context', payload: { cwd, approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write', network_access: false, writable_roots: [cwd] }, model: 'gpt-5.2', effort: 'medium', summary: 'auto' } },
    { timestamp: ts(1), type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn_b1a2e001', model_context_window: 272000 } },
    { timestamp: ts(2), type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'The user wants a summary of one function; read it first.' }], content: null, encrypted_content: null } },
    { timestamp: ts(2), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['cat', 'src/main.js'] }), call_id: 'call_b1a2e001' } },
    { timestamp: ts(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_b1a2e001', output: MAIN_JS } },
    { timestamp: ts(4), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: ASSISTANT_ANSWER }] } },
    { timestamp: ts(4), type: 'event_msg', payload: { type: 'agent_message', message: ASSISTANT_ANSWER } },
    { timestamp: ts(4), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: tokens(1200, 800, 150, 60), last_token_usage: tokens(1100, 800, 90, 30), model_context_window: 272000 }, rate_limits: null } },
    { timestamp: ts(5), type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn_b1a2e001', last_agent_message: ASSISTANT_ANSWER } },
  ]
}

function seedCodexSession(sandbox) {
  const cwd = sandbox.project
  const t0 = seedClock(0, 10)
  const started = new Date(t0)
  // 与真实布局一致：sessions/<年>/<月>/<日>/rollout-<本地时间>-<id>.jsonl（本地日期）。
  const dir = path.join(sandbox.home, '.codex', 'sessions', String(started.getFullYear()), pad(started.getMonth() + 1), pad(started.getDate()))
  fs.mkdirSync(dir, { recursive: true })
  const stamp = `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}T${pad(started.getHours())}-${pad(started.getMinutes())}-${pad(started.getSeconds())}`
  const lines = buildCodexRolloutLines({ cwd, t0 })
  const file = path.join(dir, `rollout-${stamp}-${CODEX_THREAD_ID}.jsonl`)
  fs.writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8')
  return { file, threadId: CODEX_THREAD_ID }
}

// 占位凭据：仅用于进入“已配置”状态，域名使用保留的 .invalid 顶级域。
function providerSeeds() {
  const claudeTierModels = { haiku: 'claude-haiku-4-5', sonnet: 'claude-sonnet-4-5', opus: 'claude-opus-4-1', reasoning: '' }
  const claude = [
    { name: 'Baseline Claude A', key: 'baseline-claude-a', url: 'https://claude-a.invalid', note: '', selectedTier: 'sonnet', effortLevel: 'medium', tierModels: { ...claudeTierModels } },
    { name: 'Baseline Claude B', key: 'baseline-claude-b', url: 'https://claude-b.invalid', note: 'phase-0', selectedTier: 'opus', effortLevel: 'high', tierModels: { ...claudeTierModels } },
  ]
  const codex = [
    { name: 'Baseline Codex A', key: 'baseline-codex-a', url: 'https://codex-a.invalid/v1', model: 'gpt-5.2', reasoningEffort: 'medium', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '' },
    { name: 'Baseline Codex B', key: 'baseline-codex-b', url: 'https://codex-b.invalid/v1', model: 'gpt-5.2-codex', reasoningEffort: 'high', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '' },
  ]
  // 第二条渠道多带几个模型：编辑弹窗里的“其他模型”与输入框的模型下拉都是多模型状态。
  const antigravity = [
    { name: 'Baseline AG A', key: 'baseline-ag-a', url: 'https://ag-a.invalid', model: 'gemini-3.1-pro', thoughtLevel: 'low', runMode: 'default', noProxy: true },
    { name: 'Baseline AG B', key: 'baseline-ag-b', url: 'https://ag-b.invalid', model: 'gemini-3.1-pro-preview', models: ['gemini-3.1-pro-preview', 'gemini-3.1-pro', 'gemini-3.1-flash-preview', 'gemini-3-flash'], thoughtLevel: 'high', runMode: 'plan', noProxy: true },
  ]
  const workbuddy = [
    { name: 'Baseline WB A', key: 'baseline-wb-a', url: 'https://wb-a.invalid/v1/chat/completions', model: 'gpt-5.2', api: 'openai-completions', effort: 'low', permissionMode: 'readonly' },
    { name: 'Baseline WB B', key: 'baseline-wb-b', url: 'https://wb-b.invalid/v1/chat/completions', model: 'gpt-5.2', models: ['gpt-5.2', 'gpt-5.2-codex', 'glm-5.4', 'minimax-m4'], api: 'openai-completions', effort: 'xhigh', permissionMode: 'auto' },
  ]
  return {
    // 种子只让第一条渠道处于使用中；“使用中”的第二条随后由设置页上的“启用”按钮产生，
    // 这样面板走的是真实的激活事件，而不是被 IPC 直接改写状态。
    'claude-code': async page => {
      await evaluate(page, `window.electronAPI.claudeSetProviders(${json({ providers: claude, activeIdx: -1 })})`)
      return evaluate(page, `window.electronAPI.claudeActivateProvider(${json({ providers: claude, activeIdx: 0, selectedTier: 'sonnet', tierModels: claudeTierModels, model: claudeTierModels.sonnet, effortLevel: 'medium' })})`)
    },
    codex: async page => evaluate(page, `window.electronAPI.codexSetProviders(${json({ providers: codex, activeIdx: 0 })})`),
    antigravity: async page => evaluate(page, `window.electronAPI.antigravityActivateProvider(${json({ providers: antigravity, activeIdx: 0 })})`),
    workbuddy: async page => evaluate(page, `window.electronAPI.codebuddyActivateProvider(${json({ providers: workbuddy, activeIdx: 0 })})`),
  }
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

/**
 * Chromium 开关：窗口被其他窗口遮挡时，默认会降低后台节流并停止为被遮挡的窗口出帧，
 * webContents.capturePage() 于是返回旧画面（实测同一画面连续返回三次；只关节流时仍出现过
 * DOM 已切换 700ms、连拍两次仍是上一张图的情况）。前三项关掉节流，第四项关掉 Windows 的
 * 原生遮挡检测。这些只是本进程的命令行开关，不改动应用代码；截图是否真的新鲜另有正向证明
 * （见 captureFresh）。测试版（NODE_ENV=testing）的更新检查本身不联网，autoDownload 为 false，
 * 不存在采集过程中被自动更新覆盖的风险。
 */
const CHROMIUM_SWITCHES = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  // Windows 上 Chromium 会检测窗口是否被其他窗口完全遮挡，遮挡时按“不可见”处理并停止出帧，
  // capturePage 因而返回旧画面（上面三项节流开关管不到这一条）。
  '--disable-features=CalculateNativeWinOcclusion',
]

/**
 * 从宿主环境里去掉凭据类变量再启动沙箱：开发机 / CI 可能带着 ANTHROPIC_AUTH_TOKEN、
 * MINDCRAFT_API_KEY 等环境变量，主进程的鉴权状态读取会把这些当成“已配置”，
 * 于是“未配置渠道”的基线状态被宿主环境污染（实测 Claude 的未配置提示与模型按钮因此对不上）。
 * 只删凭据类键；值不会写进日志或清单，清单只记被删的键名。
 */
const CREDENTIAL_ENV = /(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SECRET_KEY|CLIENT_SECRET|PASSWORD)$|^(?:ANTHROPIC|OPENAI|GEMINI|GOOGLE|CLAUDE|CODEBUDDY|MINDCRAFT|DEEPSEEK|AZURE|MISTRAL|GROQ|XAI|OPENROUTER)_/i

function sandboxEnv(extra) {
  const env = { ...process.env }
  const strippedEnv = []
  for (const key of Object.keys(env)) {
    if (!CREDENTIAL_ENV.test(key)) continue
    delete env[key]
    strippedEnv.push(key)
  }
  return { env: { ...env, ...extra }, strippedEnv: strippedEnv.sort() }
}

async function launch({ sandbox, binary }) {
  const packedBinary = binary ? path.resolve(binary) : ''
  const electron = packedBinary || path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  if (!fs.existsSync(electron)) throw new Error(`Electron binary not found: ${electron}`)
  let stderr = ''
  const { env, strippedEnv } = sandboxEnv({
    MINDCRAFT_USER_DATA_DIR: sandbox.userData,
    MINDCRAFT_E2E_TEST: 'ui-baseline',
    MINDCRAFT_E2E_READY_FILE: sandbox.readyFile,
    MINDCRAFT_E2E_NO_TRAY: '1',
    MINDCRAFT_E2E_SELECT_DIRECTORY: sandbox.project,
    HOME: sandbox.home,
    USERPROFILE: sandbox.home,
  })
  const child = spawn(electron, [...CHROMIUM_SWITCHES, ...(packedBinary ? [] : ['.'])], {
    cwd: packedBinary ? path.dirname(electron) : ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', () => {})
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  await driver.waitFor(() => fs.existsSync(sandbox.readyFile), { timeout: READY_TIMEOUT_MS, interval: 250, message: 'Electron readiness' })
  const ready = JSON.parse(fs.readFileSync(sandbox.readyFile, 'utf8'))
  if (!ready.driverPort) throw new Error(`E2E hook exposed no driver port: ${JSON.stringify(ready).slice(0, 200)}`)
  return {
    child,
    ready,
    strippedEnv,
    page: createWebContentsProxy(ready.driverPort, 'win'),
    stderrTail: () => stderr.slice(-2000),
    async stop() {
      try { child.kill() } catch { /* best-effort */ }
      // Windows：钩子探测阶段会拉起 PTY 宿主，整棵进程树一起回收。
      if (process.platform === 'win32' && child.pid) {
        try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* best-effort */ }
      }
      await Promise.race([exited, sleep(5000)])
    },
  }
}

// ---------------------------------------------------------------------------
// 页面侧片段（都运行在渲染进程里）
// ---------------------------------------------------------------------------

const WRAP = `[...document.querySelectorAll('.cc-wrap')].find(w => w.getBoundingClientRect().width > 0)`

function PANEL_FACTS() {
  const vis = el => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden'
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  const txt = el => (vis(el) ? norm(el.textContent) : null)
  const wrap = [...document.querySelectorAll('.cc-wrap')].find(w => w.getBoundingClientRect().width > 0)
  const tabs = [...document.querySelectorAll('.wb-tab')].map(tab => ({
    title: norm(tab.querySelector('.wb-tab-title')?.textContent),
    active: tab.classList.contains('active'),
    agentIcon: [...(tab.querySelector('.wb-tab-agent-icon')?.classList || [])].filter(c => /icon/.test(c)).join(' '),
  }))
  const activeTab = tabs.find(tab => tab.active) || null
  if (!wrap) return { error: 'no-visible-panel', tabs, activeTab }
  const q = s => wrap.querySelector(s)
  const qa = s => [...wrap.querySelectorAll(s)].filter(vis)
  const options = el => [...el.options].map(o => norm(o.textContent))
  const ta = q('.cc-input-area textarea')
  const cut = (s, n) => norm(s).slice(0, n)
  return {
    tabs,
    activeTab,
    wrapClass: norm(wrap.className),
    placeholder: { title: txt(q('.cc-ph-title')), subs: qa('.cc-ph-sub').map(txt).filter(Boolean), browseVisible: vis(q('.cc-browse-btn')) },
    sidebar: {
      header: txt(q('.sidebar-header')),
      newChat: q('.sidebar-new-chat') ? { disabled: q('.sidebar-new-chat').disabled, text: txt(q('.sidebar-new-chat')) } : null,
      loading: vis(q('.loading-state')),
      empty: txt(q('.empty-state')),
      dateHeaders: qa('.date-header').map(txt).filter(Boolean),
      items: qa('.sidebar-item').map(el => ({
        title: cut(el.querySelector('.sidebar-item-title')?.textContent, 80),
        meta: cut(el.querySelector('.sidebar-item-meta')?.textContent, 40),
        active: el.classList.contains('active'),
      })),
    },
    toolbar: { cwd: txt(q('.cc-toolbar .cwd-text')), placeholder: !!q('.cc-toolbar .cwd-text.placeholder'), buttons: qa('.cc-toolbar button').map(b => b.title) },
    composer: {
      textarea: ta ? { placeholder: ta.placeholder, disabled: ta.disabled, value: ta.value } : null,
      send: q('.send-btn') ? { disabled: q('.send-btn').disabled, title: q('.send-btn').title } : null,
      abortVisible: vis(q('.abort-btn')),
      toolbarButtons: qa('.cc-input-area .toolbar-left .toolbar-btn, .cc-input-area .composer-plus-trigger').map(b => ({ title: b.title, testid: b.getAttribute('data-testid'), disabled: b.disabled })),
      modelButton: q('.cli-model-btn') ? { text: cut(q('.cli-model-btn').textContent, 40) || null, title: q('.cli-model-btn').title, disabled: q('.cli-model-btn').disabled, placeholder: q('.cli-model-btn').classList.contains('placeholder') } : null,
      runModeButton: q('[data-testid="composer-run-mode"]') ? { text: cut(q('[data-testid="composer-run-mode"]').textContent, 40), title: q('[data-testid="composer-run-mode"]').title, disabled: q('[data-testid="composer-run-mode"]').disabled } : null,
      sessionOptionsButton: q('[data-testid="composer-session-options"]') ? { text: cut(q('[data-testid="composer-session-options"]').textContent, 40), title: q('[data-testid="composer-session-options"]').title, disabled: q('[data-testid="composer-session-options"]').disabled } : null,
      selects: qa('.cc-input-area select, .cb-model-select').map(s => ({ title: s.title, cls: cut(s.className, 60), value: s.value, selectedText: s.selectedOptions[0] ? norm(s.selectedOptions[0].textContent) : '', disabled: s.disabled, options: options(s) })),
      runModeGroups: qa('.run-mode-control, .cb-runmode').map(g => [...g.querySelectorAll('button')].filter(vis).map(b => ({ text: norm(b.textContent), cls: cut(b.className, 60), disabled: b.disabled }))),
      statusHint: q('.cli-composer-status') ? { text: cut(q('.cli-composer-status').textContent, 160), action: q('.cli-composer-status').getAttribute('data-action'), button: cut(q('.cli-composer-status button')?.textContent, 40) } : null,
      plusMenu: {
        trigger: q('[data-testid="composer-plus"]') ? { disabled: q('[data-testid="composer-plus"]').disabled, title: q('[data-testid="composer-plus"]').title } : null,
        open: vis(q('.composer-plus-popup')) ? {
          items: qa('.composer-plus-item-action').map(el => ({ id: el.getAttribute('data-entry'), text: cut(el.textContent, 40) })),
          toggles: qa('.composer-plus-switch').map(el => ({ id: el.getAttribute('data-toggle'), checked: el.getAttribute('aria-checked') === 'true', title: el.title })),
        } : null,
      },
      sessionOptions: vis(q('.session-options-popover')) ? {
        title: txt(q('.session-options-popover .sop-title')),
        rows: qa('.session-options-popover .sop-row').map(row => ({
          id: row.getAttribute('data-control-id'),
          kind: [...row.classList].find(c => c.startsWith('sop-row--')) || '',
          label: cut(row.querySelector('.sop-label')?.textContent, 60),
          hint: cut(row.querySelector('.sop-hint')?.textContent, 100),
          value: norm(row.querySelector('.sop-value')?.textContent) || norm(row.querySelector('select')?.selectedOptions?.[0]?.textContent || '') || (row.querySelector('.mini-toggle') ? (row.querySelector('.mini-toggle').classList.contains('active') ? 'on' : 'off') : ''),
          options: row.querySelector('select') ? [...row.querySelector('select').options].map(o => norm(o.textContent)) : undefined,
        })),
      } : null,
    },
    messages: {
      user: qa('.cc-messages-body .user-msg').length,
      assistant: qa('.cc-messages-body .msg-assistant').map(el => cut(el.textContent, 100)),
      tools: qa('.cc-messages-body .msg-tool').map(el => ({ cls: [...el.classList].filter(c => /^tool-/.test(c)).join(' '), text: cut(el.textContent, 100) })),
      system: qa('.cc-messages-body .msg-system').map(el => ({ cls: cut(el.className, 80), text: cut(el.textContent, 100) })),
    },
    status: {
      left: qa('.status-bar-metrics .sb-left .sb-group').map(el => ({ text: txt(el), cls: cut(el.className, 60) })),
      right: qa('.status-bar-metrics .sb-right .sb-group').map(txt),
    },
    popups: {
      slash: vis(q('.composer-slash-popup')) ? {
        items: qa('.composer-slash-popup .composer-slash-item').map(el => cut(el.textContent, 100)),
        hasModelGroup: !!(q('.composer-slash-popup .slash-model-row') || q('.composer-slash-popup .slash-model-group')),
        loading: vis(q('.composer-slash-loading-bar')),
      } : null,
      modelPalette: vis(q('.model-palette-overlay')) ? {
        title: txt(q('.model-palette-title')),
        rows: qa('.model-palette-row').map(r => ({ name: norm(r.querySelector('.model-palette-name')?.textContent), model: norm(r.querySelector('.model-palette-model')?.textContent), active: r.classList.contains('active'), checked: !!r.querySelector('.model-palette-check') })),
        efforts: qa('.model-palette-dot').map(d => ({ active: d.classList.contains('active'), title: d.title, disabled: d.disabled })),
        effortLabel: txt(q('.model-palette-effort-value')),
        effortNote: txt(q('.model-palette-effort-note')),
        thinking: q('.model-palette-thinking-toggle') ? { checked: q('.model-palette-thinking-toggle').classList.contains('active') } : null,
        empty: txt(q('.model-palette-empty')),
        versionHint: txt(q('.model-palette-version-hint')),
      } : null,
      mention: vis(q('.mention-popup')),
      cliMention: vis(q('.composer-mention-popup')) ? { header: txt(q('.composer-mention-popup .composer-mention-header')), items: qa('.composer-mention-popup .composer-mention-item').map(el => cut(el.textContent, 80)) } : null,
      overlays: [...document.querySelectorAll('.pf-overlay, .cc-confirm-overlay, .model-palette-overlay, .settings-overlay:not(.settings-overlay--embedded)')].filter(vis).map(el => cut(el.className, 60)),
    },
  }
}

function SETTINGS_FACTS() {
  const vis = el => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden'
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  const txt = el => (vis(el) ? norm(el.textContent) : null)
  const cut = (s, n) => norm(s).slice(0, n)
  const overlay = [...document.querySelectorAll('.shared-settings-overlay')].find(vis)
  if (!overlay) return { error: 'no-settings' }
  const panel = [...overlay.querySelectorAll('.settings-overlay--embedded')].find(vis) || null
  const q = s => panel?.querySelector(s)
  const qa = s => (panel ? [...panel.querySelectorAll(s)] : []).filter(vis)
  const card = overlay.querySelector('.shared-settings-card')?.getBoundingClientRect()
  const describeInput = i => ({ tag: i.tagName.toLowerCase(), type: i.type || '', cls: cut(i.className, 50), value: i.type === 'password' ? '<password>' : String(i.value).slice(0, 40), options: i.tagName === 'SELECT' ? [...i.options].map(o => norm(o.textContent)) : undefined })
  const dialog = [...document.querySelectorAll('.pf-overlay')].find(vis) || null
  const channelEditor = [...document.querySelectorAll('[data-testid="channel-editor"]')].find(vis) || null
  const confirm = [...document.querySelectorAll('.cc-confirm-overlay')].find(vis) || null
  const dialogGroups = dialog ? [...dialog.querySelectorAll('.setting-group, .cf-group')].filter(vis) : []
  const usageSection = qa('.usage-method-section')[0] || null
  const accountSection = qa('.account-login-section')[0] || null
  const optionsSection = qa('.settings-options-section')[0] || null
  const envBar = qa('.env-status-bar')[0] || null
  return {
    tabs: [...overlay.querySelectorAll('.shared-settings-tab')].map(el => ({ label: norm(el.textContent), active: el.classList.contains('active') })),
    card: card ? { width: Math.round(card.width), height: Math.round(card.height) } : null,
    blocks: panel ? [panel, ...panel.children].flatMap(top => [top, ...top.children]).filter(vis)
      .map(el => ({ cls: cut(el.className, 60), text: cut(el.textContent, 140) })) : [],
    sectionTitles: qa('.settings-section-title').map(el => cut(el.querySelector(':scope > span')?.textContent ?? el.textContent, 80)),
    environment: envBar ? {
      items: [...envBar.querySelectorAll('.env-item')].filter(vis).map(el => ({ text: txt(el), cls: cut(el.className, 60) })).filter(x => x.text),
      note: txt(envBar.querySelector('.cli-note')),
      pathText: txt(envBar.querySelector('.env-path-hint:not(.cli-note)')),
      pathInput: envBar.querySelector('.env-path-input') ? String(envBar.querySelector('.env-path-input').value).slice(0, 160) : null,
      pathRow: vis(envBar.querySelector('.env-path-row')),
      buttons: [...envBar.querySelectorAll('button')].filter(vis).map(b => ({ text: norm(b.textContent), title: b.title, disabled: b.disabled })),
    } : null,
    usageMethod: usageSection ? {
      title: cut(usageSection.querySelector('.settings-section-title')?.textContent, 40),
      options: [...usageSection.querySelectorAll('.usage-method-option')].filter(vis).map(b => ({ text: norm(b.textContent), mode: b.getAttribute('data-mode'), active: b.classList.contains('active') })),
    } : null,
    accountLogin: accountSection ? {
      title: txt(accountSection.querySelector('.account-title')),
      badge: txt(accountSection.querySelector('.account-badge')),
      badgeCls: cut(accountSection.querySelector('.account-badge')?.className, 60),
      modelText: txt(accountSection.querySelector('.account-model')),
      hint: txt(accountSection.querySelector('.account-hint')),
      buttons: [...accountSection.querySelectorAll('button')].filter(vis).map(b => ({ text: norm(b.textContent), title: b.title, testid: b.getAttribute('data-testid') })),
      urlCard: vis(accountSection.querySelector('.account-url-card')),
      urlHint: txt(accountSection.querySelector('.account-url-hint')),
      paste: vis(accountSection.querySelector('.account-paste')),
      error: txt(accountSection.querySelector('.account-error')),
      warning: txt(accountSection.querySelector('.account-warning')),
    } : null,
    optionsSection: optionsSection ? {
      title: cut(optionsSection.querySelector('.settings-section-title')?.textContent, 40),
      rows: [...optionsSection.querySelectorAll('.theme-row')].filter(vis).map(row => ({
        label: norm(row.querySelector('.theme-label')?.textContent),
        options: [...row.querySelectorAll('.theme-option, .mini-toggle, .toggle-hint, input, select')].filter(vis)
          .map(el => ({ tag: el.tagName.toLowerCase(), cls: cut(el.className, 50), text: cut(el.textContent, 40), active: el.classList.contains('active'), value: 'value' in el && el.tagName !== 'BUTTON' ? String(el.value).slice(0, 40) : undefined })),
      })),
    } : null,
    themeRows: qa('.theme-row').map(row => ({
      label: norm(row.querySelector('.theme-label')?.textContent),
      options: [...row.querySelectorAll('.theme-option, .mini-toggle, .toggle-hint, input, select, .mode-select')].filter(vis)
        .map(el => ({ tag: el.tagName.toLowerCase(), cls: cut(el.className, 50), text: cut(el.textContent, 40), active: el.classList.contains('active'), value: 'value' in el && el.tagName !== 'BUTTON' ? String(el.value).slice(0, 40) : undefined })),
    })),
    envItems: envBar ? [...envBar.querySelectorAll('.env-item')].filter(vis).map(el => ({ text: txt(el), cls: cut(el.className, 60) })).filter(x => x.text) : [],
    rows: qa('.sp-item, .channel-row').map(row => ({
      cls: cut(row.className, 80),
      avatar: cut(row.querySelector('.sp-item-avatar')?.textContent, 8),
      name: cut(row.querySelector('.sp-item-name, .channel-name')?.textContent ?? row.querySelector('.channel-summary')?.textContent, 60),
      detail: cut(row.querySelector('.sp-item-url, .channel-meta, .channel-summary')?.textContent, 120),
      badges: [...row.querySelectorAll('.sp-inuse-badge, [class*="badge"], [class*="inuse"], [class*="using"]')].map(b => norm(b.textContent)).filter(Boolean),
      buttons: [...row.querySelectorAll('button')].filter(vis).map(b => ({ cls: cut(b.className, 60), text: norm(b.textContent), title: b.title, disabled: b.disabled })),
    })),
    channelsTitleActions: qa('.settings-section .settings-section-action button').map(b => ({ cls: cut(b.className, 60), text: norm(b.textContent), title: b.title })),
    channelsEmpty: txt(q('.sp-empty')),
    addButtons: qa('.sp-add-btn, .channel-heading .channel-btn.primary').map(b => ({ cls: cut(b.className, 60), text: norm(b.textContent) })),
    dialog: dialog ? {
      title: txt(dialog.querySelector('.pf-title')),
      avatar: txt(dialog.querySelector('.pf-avatar')),
      // 名称 | 备注 两列一行时，两个组在弹窗里上下位置相同
      pairRows: [...dialog.querySelectorAll('.setting-pair')].filter(vis).map(pair => [...pair.querySelectorAll('.setting-group .setting-label, .cf-group .cf-label')].map(el => {
        const rect = el.getBoundingClientRect()
        return { label: norm(el.textContent), top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width) }
      })),
      // 只取最外层字段组（嵌套的 ChannelFieldSelect 等由外层组一起带出输入）
      groups: dialogGroups.filter(g => !dialogGroups.some(other => other !== g && other.contains(g)))
        .map(g => ({
          label: cut(g.querySelector('.setting-label, .cf-label')?.textContent, 80),
          inputs: [...g.querySelectorAll('input, select, textarea')].map(describeInput),
          hint: cut(g.querySelector('.setting-tip')?.textContent, 120),
          buttons: [...g.querySelectorAll('button')].filter(vis).map(b => ({ text: norm(b.textContent), title: b.title, disabled: b.disabled })),
        })),
      // 字段顺序（按 DOM 顺序的所有可见标签，包含地址行右侧的 API 格式等内联字段）
      fieldOrder: [...dialog.querySelectorAll('.setting-label, .cf-label')].filter(vis).map(el => cut(el.textContent, 60)).filter(Boolean),
      // 多模型表单：组标题下的从属标签、右侧的文字动作、“其他模型”的标签
      sublabels: [...dialog.querySelectorAll('.setting-sublabel')].filter(vis).map(el => cut(el.textContent, 60)),
      labelActions: [...dialog.querySelectorAll('.setting-label-actions button')].filter(vis).map(b => ({ text: norm(b.textContent), disabled: b.disabled })),
      chips: [...dialog.querySelectorAll('.model-chip')].filter(vis).map(el => cut(el.textContent, 60)),
      modelGroup: dialog.querySelector('.model-group') ? {
        defaultModel: dialog.querySelector('[data-testid="channel-default-model"]') ? String(dialog.querySelector('[data-testid="channel-default-model"]').value).slice(0, 100) : null,
        otherModels: [...dialog.querySelectorAll('[data-testid="channel-extra-model"]')].map(el => cut(el.querySelector('.model-chip-id')?.textContent, 60)),
        fetchModels: vis(dialog.querySelector('[data-testid="channel-fetch-models"]')),
        testConnection: vis(dialog.querySelector('[data-testid="channel-test-connection"]')),
        apiFormat: dialog.querySelector('[data-testid="channel-api-format"]') ? String(dialog.querySelector('[data-testid="channel-api-format"]').value) : null,
      } : null,
      tierMapping: dialog.querySelector('details.tier-mapping') ? {
        summary: txt(dialog.querySelector('details.tier-mapping summary')),
        open: dialog.querySelector('details.tier-mapping').open,
        rows: [...dialog.querySelectorAll('details.tier-mapping .tier-row')].filter(vis).map(row => ({
          label: cut(row.querySelector('.tier-row-label')?.textContent, 40),
          input: row.querySelector('.tier-row-input') ? String(row.querySelector('.tier-row-input').value).slice(0, 60) : null,
          placeholder: row.querySelector('.tier-row-input')?.placeholder || '',
          resolved: cut(row.querySelector('.tier-row-resolved')?.textContent, 80),
        })),
        mainTierOptions: dialog.querySelector('[data-testid="tier-main-select"]') ? [...dialog.querySelector('[data-testid="tier-main-select"]').options].map(o => norm(o.textContent)) : [],
      } : null,
      // 弹窗正文是否需要滚动：内容高度超过可视高度
      scrolls: (() => { const body = dialog.querySelector('.pf-body'); return body ? body.scrollHeight > body.clientHeight + 1 : null })(),
      footer: [...dialog.querySelectorAll('.pf-footer button')].map(b => ({ cls: cut(b.className, 60), text: norm(b.textContent), disabled: b.disabled })),
    } : null,
    channelEditor: channelEditor ? {
      labels: [...channelEditor.querySelectorAll('label, .setting-label, .channel-label')].map(el => cut(el.textContent, 60)),
      inputs: [...channelEditor.querySelectorAll('input, select, textarea')].map(describeInput),
      actions: [...channelEditor.querySelectorAll('.channel-editor-actions button, .channel-btn')].filter(vis).map(b => ({ cls: cut(b.className, 60), text: norm(b.textContent) })),
    } : null,
    confirm: confirm ? { text: cut(confirm.textContent, 200), buttons: [...confirm.querySelectorAll('button')].map(b => ({ cls: cut(b.className, 60), text: norm(b.textContent) })) } : null,
  }
}

/** 首页：入口卡片、“最近项目”条目、当日用量汇总与版本号——以可见叶子文本的形式记录。 */
function HOME_FACTS() {
  const vis = el => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden'
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  const page = [...document.querySelectorAll('.home-page')].find(vis)
  if (!page) return { error: 'no-home' }
  const texts = [...page.querySelectorAll('*')].filter(el => el.children.length === 0 && vis(el)).map(el => norm(el.textContent)).filter(Boolean)
  return { texts: texts.slice(0, 90), version: texts.find(text => /^v\d+\.\d/.test(text)) || '' }
}

// ---------------------------------------------------------------------------
// 采集上下文与导航
// ---------------------------------------------------------------------------

function json(value) {
  return JSON.stringify(value)
}

/** 在渲染进程里执行表达式；页面内抛出的异常带回真实信息，而不是只有 “Script failed to execute”。 */
async function evaluate(page, expression) {
  const value = await driver.evalInPage(page, `(() => {
    try {
      return Promise.resolve((${expression})).then(v => v, e => ({ __pageError: String((e && (e.stack || e.message)) || e) }))
    } catch (e) {
      return { __pageError: String((e && (e.stack || e.message)) || e) }
    }
  })()`)
  if (value && typeof value === 'object' && typeof value.__pageError === 'string') {
    throw new Error(`page: ${value.__pageError.split('\n').slice(0, 3).join(' | ')}`)
  }
  return value
}

/** 清单会进仓库：仓库内的路径只记相对仓库的形式（正斜杠分隔），仓库外的保留绝对路径。 */
function shownPath(abs) {
  const resolved = path.resolve(abs)
  const rel = path.relative(ROOT, resolved)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : resolved
}

function makeNormalizer(sandbox) {
  // Claude CLI 把路径里每个非字母数字的字符写成“-”，它的项目目录名里会留下本机用户名，所以编码后的形式也一并替换。
  const claudeEncoded = value => path.resolve(value).split('').map(ch => (/[a-zA-Z0-9]/.test(ch) ? ch : '-')).join('')
  const pairs = [
    [sandbox.root, '<SANDBOX>'],
    [os.homedir(), '<HOME>'],
    [os.tmpdir(), '<TMP>'],
    [claudeEncoded(sandbox.project), '<SANDBOX_PROJECT_DIR>'],
    [claudeEncoded(os.homedir()), '<HOME_DIR>'],
  ].filter(([needle]) => needle).sort((a, b) => b[0].length - a[0].length)
  return value => JSON.parse(JSON.stringify(value, (_key, val) => {
    if (typeof val !== 'string') return val
    let out = val
    for (const [needle, token] of pairs) {
      if (!out.includes(needle) && !out.includes(needle.replace(/\\/g, '/'))) continue
      out = out.split(needle).join(token).split(needle.replace(/\\/g, '/')).join(token)
    }
    return out
  }))
}

async function waitFor(page, expression, message, timeout = NAV_TIMEOUT_MS) {
  return driver.waitFor(() => evaluate(page, expression), { timeout, interval: 100, message })
}

/**
 * 等一段页面文本停止变化再继续（连续三次轮询相同）。
 * 用于异步填充的内容：斜杠弹层的命令说明是从本机 CLI 异步读取的，出现后还会再变一次。
 * 超时返回 false，由调用方决定是否记录。
 */
async function settle(page, expression, { timeout = 8000, interval = 400 } = {}) {
  const deadline = Date.now() + timeout
  let previous = null
  let same = 0
  while (Date.now() < deadline) {
    const current = JSON.stringify(await evaluate(page, expression))
    same = current === previous ? same + 1 : 0
    previous = current
    if (same >= 2) return true
    await sleep(interval)
  }
  return false
}

async function clickText(page, selector, text) {
  const clicked = await evaluate(page, `(() => {
    const el = [...document.querySelectorAll(${json(selector)})].find(node => node.textContent.trim() === ${json(text)} && node.getBoundingClientRect().width > 0)
    if (!el) return false
    el.click()
    return true
  })()`)
  if (!clicked) throw new Error(`missing ${selector} with text "${text}"`)
}

async function dismissToasts(page) {
  await evaluate(page, `(() => { document.querySelectorAll('.el-message').forEach(el => el.remove()); return true })()`)
}

/**
 * 首次使用检查（仅 Claude Code 声明）在“没有 API Key”的全新环境里会弹确认框
 * “检测到以下问题：… 是否前往设置？”，挡住面板。沙箱把宿主凭据环境变量去掉后，
 * 这个弹框是预期出现的真实状态；基线要拍它后面的界面，所以像用户点“稍后 / Later”关掉，
 * 并把关闭过的事实记进 observations（不把它偷偷抹掉）。
 */
async function dismissFirstUseDialog(ctx) {
  const message = await evaluate(ctx.page, `(() => {
    const overlay = [...document.querySelectorAll('.cc-confirm-overlay')].find(el => el.getBoundingClientRect().width > 0)
    if (!overlay) return ''
    const msg = overlay.querySelector('.cc-confirm-message')?.textContent || ''
    const btn = [...overlay.querySelectorAll('.cc-confirm-btn')].find(b => /^(稍后|Later)$/.test((b.textContent || '').trim()))
    if (!btn) return ''
    btn.click()
    return msg.replace(/\\s+/g, ' ').trim().slice(0, 160)
  })()`)
  if (message) await sleep(350)
  return message
}

/** 关闭 E2E 钩子在就绪前制造的噪音（浏览器预览标签、终端视图等）。 */
async function stageCleanup(ctx) {
  const { page } = ctx
  await waitFor(page, `!!document.querySelector('.sidebar-item')`, 'host shell mounted', READY_TIMEOUT_MS)
  for (let round = 0; round < 5; round += 1) {
    const closed = await evaluate(page, `(() => {
      let n = 0
      for (const tab of document.querySelectorAll('.wb-tab')) {
        const title = tab.querySelector('.wb-tab-title')?.textContent || ''
        if (!/浏览器|Browser/.test(title)) continue
        tab.querySelector('.wb-tab-close')?.click()
        n += 1
      }
      document.querySelectorAll('.el-message').forEach(el => el.remove())
      return n
    })()`)
    if (!closed) break
    await sleep(500)
    await evaluate(page, `(() => { const box = document.querySelector('.el-message-box, .el-dialog__wrapper:not([style*="display: none"]) .el-dialog'); const ok = document.querySelector('.el-message-box__btns .el-button--primary, .el-dialog__footer .el-button--primary'); if (box && ok) ok.click(); return !!box })()`)
  }
  await sleep(800)
  ctx.stage = await evaluate(page, `(() => ({
    route: location.hash,
    tabs: [...document.querySelectorAll('.wb-tab')].map(tab => (tab.querySelector('.wb-tab-title')?.textContent || '').trim()),
    openDialogs: [...document.querySelectorAll('.el-message-box, .el-dialog')].filter(el => el.getBoundingClientRect().width > 0).map(el => el.className),
    toasts: document.querySelectorAll('.el-message').length,
  }))()`)
  // E2E 钩子在写就绪信号前，用自己的消毒器用例往沙箱 ~/.claude/settings.json 写入了
  // skipWebFetchPreflight:true。这不是全新机器的样子，会让 Claude 设置页的“WebFetch 预检”
  // 显示成“跳过验证”；删除它，并把这件事记进 manifest。
  ctx.normalizations = []
  const claudeSettings = path.join(ctx.sandbox.home, '.claude', 'settings.json')
  if (fs.existsSync(claudeSettings)) {
    fs.rmSync(claudeSettings, { force: true })
    ctx.normalizations.push('removed ~/.claude/settings.json written by the e2e hook')
  }
  ctx.scan = await collectScan(ctx)
  if (process.env.UI_BASELINE_DEBUG) console.log('[ui-baseline:debug] stage', JSON.stringify(ctx.stage), 'scan', JSON.stringify(ctx.scan))
}

/** 记录两家核心 Agent 的会话扫描对种子 transcript 的实际结果（与侧栏是否列出相互印证）。 */
async function collectScan(ctx) {
  const { page, sandbox } = ctx
  const result = await evaluate(page, `(async () => {
    const cwd = ${json(sandbox.project)}
    const describe = value => {
      if (!Array.isArray(value)) return { shape: value && typeof value === 'object' ? Object.keys(value) : typeof value, value: typeof value === 'object' ? undefined : String(value) }
      return {
        count: value.length,
        firstKeys: value[0] ? Object.keys(value[0]) : [],
        items: value.map(s => ({ id: String(s.sessionId || s.id || s.cliSessionId || ''), name: String(s.name || s.summary || s.firstMessage || s.title || '').slice(0, 60), filePath: String(s.filePath || '') })),
      }
    }
    const safe = async fn => { try { return await fn() } catch (e) { return { error: String((e && e.message) || e) } } }
    return {
      claude: describe(await safe(() => window.electronAPI.claudeScanProjectsSessions(cwd))),
      codex: describe(await safe(() => window.electronAPI.codexListSessionsByCwd(cwd))),
    }
  })()`)
  return ctx.normalize(result)
}

async function setTheme(ctx, name) {
  if (!THEMES.includes(name)) throw new Error(`unknown theme: ${name}`)
  const { page } = ctx
  const current = await evaluate(page, `(document.querySelector('.codehub-wrap')?.className || '').match(/theme-[a-z]+/)?.[0] || ''`)
  if (current === `theme-${name}`) return
  const opened = await evaluate(page, `(() => { const el = [...document.querySelectorAll('.sidebar-item')].find(n => /^(主题|Theme)/.test(n.title || '')); if (!el) return false; el.click(); return true })()`)
  if (!opened) throw new Error('theme trigger not found in sidebar')
  await waitFor(page, `[...document.querySelectorAll('.theme-option')].some(el => el.querySelector('.theme-name') && el.getBoundingClientRect().width > 0)`, 'theme popover opens')
  await evaluate(page, `(() => { const opts = [...document.querySelectorAll('.theme-option')].filter(el => el.querySelector('.theme-name')); opts[${THEMES.indexOf(name)}].click(); return true })()`)
  await waitFor(page, `(document.querySelector('.codehub-wrap')?.className || '').includes(${json(`theme-${name}`)})`, `theme ${name} applied`)
  // 关闭弹层：点击内容区空白处。关不掉只记录，不让整轮采集失败（截图前会再次检查）。
  await evaluate(page, `(() => { document.querySelector('.codehub-content')?.click(); document.body.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true })()`)
  try {
    await driver.waitFor(async () => !(await evaluate(page, `[...document.querySelectorAll('.theme-option')].some(el => el.querySelector('.theme-name') && el.getBoundingClientRect().width > 0)`)), { timeout: 5000, message: 'theme popover closes' })
  } catch (error) {
    ctx.errors.push({ theme: ctx.theme, provider: 'shared', step: 'theme-popover-close', error: error.message.split('\n')[0] })
  }
}

async function openSharedSettings(ctx) {
  const { page } = ctx
  if (await evaluate(page, `!!document.querySelector('.shared-settings-overlay')`)) return
  await evaluate(page, `(() => {
    const items = [...document.querySelectorAll('.sidebar-item')]
    const target = items.find(item => item.querySelector('.el-icon') && item.title)
    if (!target) return false
    target.click()
    return true
  })()`)
  await waitFor(page, `!!document.querySelector('.shared-settings-overlay')`, 'shared settings opens')
  await waitFor(page, `document.querySelectorAll('.shared-settings-tab').length >= 7`, 'settings tabs render')
}

/** 设置弹层里是否还有“环境检测中”的痕迹：转圈 / 加载类元素，或“检测中”文案。 */
const SETTINGS_BUSY = `(() => {
  const overlay = document.querySelector('.shared-settings-overlay')
  if (!overlay) return false
  const busy = [...overlay.querySelectorAll('[class*="spinner"], [class*="loading"], [class*="checking"], [class*="detecting"], .is-loading, [aria-busy="true"]')]
    .some(el => el.getBoundingClientRect().width > 0)
  if (busy) return true
  return /检测中|checking|detecting/i.test((overlay.textContent || '').replace(/\\s+/g, ''))
})()`

/**
 * 每次打开设置页都会重新检测 CLI 环境；等检测结束再截图，避免把“检测中…”当成基线。
 * 首次打开时检测最慢（实测开发态 700ms 后仍在检测），所以共享弹层的第一张也要等。
 */
async function waitEnvironmentCheck(ctx, label) {
  try {
    await driver.waitFor(async () => !(await evaluate(ctx.page, SETTINGS_BUSY)), { timeout: 20000, interval: 200, message: 'environment check settles' })
  } catch (error) {
    ctx.errors.push({ theme: ctx.theme, provider: 'shared', step: `settings-env-check(${label})`, error: error.message.split('\n')[0] })
  }
  // 环境检测之外还有异步填充的内容（账号登录状态、渠道列表）；等弹层文本停止变化。
  await settle(ctx.page, `document.querySelector('.shared-settings-card')?.textContent.replace(/\\s+/g, ' ')`, { timeout: 8000, interval: 500 })
  await sleep(400)
}

async function openSettingsTab(ctx, label) {
  await openSharedSettings(ctx)
  await clickText(ctx.page, '.shared-settings-tab', label)
  await waitFor(ctx.page, `document.querySelector('.shared-settings-tab.active')?.textContent.trim() === ${json(label)}`, `settings tab ${label} active`)
  await sleep(600)
  await waitEnvironmentCheck(ctx, label)
}

async function closeSettings(ctx) {
  const { page } = ctx
  if (!(await evaluate(page, `!!document.querySelector('.shared-settings-overlay')`))) return
  await evaluate(page, `(() => { document.querySelector('.shared-settings-close')?.click(); return true })()`)
  await waitFor(page, `!document.querySelector('.shared-settings-overlay')`, 'shared settings closes')
}

const ACTIVE_TAB_IS = icon => `(() => { const tab = document.querySelector('.wb-tab.active'); return !!tab && tab.querySelector('.wb-tab-agent-icon')?.classList.contains(${json(icon)}) })()`

async function activateProviderTab(ctx, id) {
  const { page } = ctx
  const def = PROVIDERS[id]
  await closeSettings(ctx)
  if (await evaluate(page, ACTIVE_TAB_IS(def.icon))) return
  const clicked = await evaluate(page, `(() => {
    const tab = [...document.querySelectorAll('.wb-tab')].find(t => t.querySelector('.wb-tab-agent-icon')?.classList.contains(${json(def.icon)}))
    if (!tab) return false
    tab.click()
    return true
  })()`)
  if (!clicked) throw new Error(`no workbench tab for ${id}`)
  await waitFor(page, ACTIVE_TAB_IS(def.icon), `${id} tab active`)
  await sleep(500)
}

const BROWSE_VISIBLE = `(() => { const btn = ${WRAP}?.querySelector('.cc-browse-btn'); return !!btn && btn.getBoundingClientRect().width > 0 })()`

async function openProviderProject(ctx, id, { onPlaceholder } = {}) {
  const { page } = ctx
  const def = PROVIDERS[id]
  // 先确认活动标签确实是该 Provider 的面板：切换是异步的，上一个面板可能仍可见一瞬间。
  const onOwnProjectTab = await evaluate(page, ACTIVE_TAB_IS(def.icon))
  if (!onOwnProjectTab || (await evaluate(page, BROWSE_VISIBLE))) {
    if (!(await evaluate(page, `!!document.querySelector('.codehub-picker-option')`))) {
      await driver.click(page, '.wb-tab-add')
      await waitFor(page, `!!document.querySelector('.codehub-picker-option')`, 'agent picker opens')
    }
    await clickText(page, '.picker-option-name', def.picker)
    await waitFor(page, ACTIVE_TAB_IS(def.icon), `${id} tab active after picker`)
    await waitFor(page, `!document.querySelector('.codehub-picker-local')`, 'agent picker closes')
  }
  if (await evaluate(page, BROWSE_VISIBLE)) {
    await sleep(700)
    if (onPlaceholder) await onPlaceholder()
    if (def.seededProject) {
      // 占位标签只是用来截“首次进入”的状态；关掉它，回到启动时恢复的项目标签。
      await evaluate(page, `(() => { document.querySelector('.wb-tab.active .wb-tab-close')?.click(); return true })()`)
      await sleep(600)
      await activateProviderTab(ctx, id)
      const own = await evaluate(page, `[...document.querySelectorAll('.wb-tab')].filter(t => t.querySelector('.wb-tab-agent-icon')?.classList.contains(${json(def.icon)})).length`)
      if (own !== 1) throw new Error(`${id} expected one project tab after closing the placeholder, found ${own}`)
    } else {
      // Antigravity / WorkBuddy：E2E 模式下主进程直接返回沙箱 project。
      // CLI 面板没有显示路径的工具栏，“已锁定”以活动标签标题不再是“未选择文件夹”为准。
      await evaluate(page, `(() => { ${WRAP}.querySelector('.cc-browse-btn').click(); return true })()`)
      await waitFor(page, `(() => { const title = document.querySelector('.wb-tab.active .wb-tab-title')?.textContent || ''; return !/未选择文件夹/.test(title) && title.trim().length > 0 })()`, `${id} folder locked`)
    }
  }
  await waitFor(page, `(() => { const wrap = ${WRAP}; return !!wrap && !((wrap.querySelector('.cc-init-overlay')?.getBoundingClientRect().width || 0) > 0) })()`, `${id} panel initialised`)
  if (!(await evaluate(page, ACTIVE_TAB_IS(def.icon)))) throw new Error(`${id} panel lost activation while opening project`)
  if (await evaluate(page, BROWSE_VISIBLE)) throw new Error(`${id} project folder is not locked`)
  await sleep(800)
}

/** 点击第 index 行渠道上的某个操作按钮：类名 → 按钮文字 → 行摘要，依次兜底（两家核心 Agent 与 CLI 面板的类名不同）。 */
async function clickRowAction(ctx, index, { cls, text, summary = false }) {
  const clicked = await evaluate(ctx.page, `(() => {
    const row = [...document.querySelectorAll('.shared-settings-overlay .sp-item, .shared-settings-overlay .channel-row')].filter(el => el.getBoundingClientRect().width > 0)[${index}]
    if (!row) return 'no-row'
    if (${json(cls || '')}) {
      const btn = row.querySelector(${json(cls)})
      if (btn && btn.getBoundingClientRect().width > 0) { btn.click(); return 'class' }
    }
    if (${json(text || '')}) {
      const btn = [...row.querySelectorAll('button')].find(b => b.textContent.trim() === ${json(text || '')} && b.getBoundingClientRect().width > 0)
      if (btn) { btn.click(); return 'text' }
    }
    if (${summary}) { row.click(); return 'row' }
    return 'no-button'
  })()`)
  if (clicked === 'no-row' || clicked === 'no-button') throw new Error(`row action not found (index ${index}, ${cls || text}): ${clicked}`)
}

async function clickAddChannel(ctx) {
  const clicked = await evaluate(ctx.page, `(() => {
    for (const selector of ['.sp-add-btn', '.channel-heading .channel-btn.primary']) {
      const el = document.querySelector(selector)
      if (el && el.getBoundingClientRect().width > 0) { el.click(); return selector }
    }
    const byText = [...document.querySelectorAll('.shared-settings-overlay button')].find(b => /添加|Add/.test(b.textContent) && b.getBoundingClientRect().width > 0)
    if (byText) { byText.click(); return 'text' }
    return ''
  })()`)
  if (!clicked) throw new Error('add-channel button not found')
}

const EDITOR_OPEN = `!![...document.querySelectorAll('.pf-overlay, [data-testid="channel-editor"]')].find(el => el.getBoundingClientRect().width > 0)`

async function closeEditor(ctx, id) {
  await evaluate(ctx.page, `(() => {
    const cancel = [...document.querySelectorAll('.pf-footer .settings-btn.cancel, .channel-editor-actions .channel-btn')].find(b => !b.classList.contains('primary') && b.getBoundingClientRect().width > 0)
    cancel?.click()
    return !!cancel
  })()`)
  await driver.waitFor(async () => !(await evaluate(ctx.page, EDITOR_OPEN)), { timeout: 8000, message: `${id} editor closes` })
}

async function startNewChat(ctx, { force = false } = {}) {
  const { page } = ctx
  // CLI 面板在选中目录时会自动建一个草稿会话；此时不再点“新对话”，避免侧栏出现两个草稿。
  // Claude / Codex 打开已有会话后输入框同样可用，必须真实点击才会产生“新建对话”状态。
  const alreadyEnabled = await evaluate(page, `(() => { const ta = ${WRAP}?.querySelector('.cc-input-area textarea'); return !!ta && !ta.disabled })()`)
  if (alreadyEnabled && !force) return
  await evaluate(page, `(() => { const wrap = ${WRAP}; const btn = wrap?.querySelector('.sidebar-new-chat'); if (!btn || btn.disabled) return false; btn.click(); return true })()`)
  await waitFor(page, `(() => { const ta = ${WRAP}?.querySelector('.cc-input-area textarea'); return !!ta && !ta.disabled })()`, 'composer enabled for a new chat')
  await sleep(400)
}

/** 回到未发送的草稿会话（标题“新对话”）；没有草稿时才新建。激活渠道会更新当前会话与未发送草稿的默认值。 */
async function focusDraftOrNewChat(ctx) {
  const { page } = ctx
  const focused = await evaluate(page, `(() => {
    const draft = [...${WRAP}.querySelectorAll('.sidebar-item')].find(el => (el.querySelector('.sidebar-item-title')?.textContent || '').trim() === '新对话')
    if (!draft) return false
    draft.click()
    return true
  })()`)
  if (!focused) {
    await evaluate(page, `(() => { const btn = ${WRAP}?.querySelector('.sidebar-new-chat'); if (!btn || btn.disabled) return false; btn.click(); return true })()`)
  }
  await waitFor(page, `(() => { const ta = ${WRAP}?.querySelector('.cc-input-area textarea'); return !!ta && !ta.disabled })()`, 'composer enabled on a draft chat')
  await sleep(500)
}

async function setTextarea(ctx, value) {
  await evaluate(ctx.page, `(() => {
    const ta = ${WRAP}.querySelector('.cc-input-area textarea')
    ta.focus()
    ta.value = ${json(value)}
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return ta.value
  })()`)
  await sleep(350)
}

/**
 * 打开「模型与思考强度」弹窗：点工具栏右侧的模型按钮（data-testid=composer-model）。
 * 旧版是输入 `/` 后点私有 SlashPopup 里的模型组；统一后 `/` 只列命令，模型按钮是唯一主入口。
 * 未配置渠道时按钮是 disabled 的，调用方在已配置状态再打开。
 */
async function openModelPalette(ctx) {
  const { page } = ctx
  const clicked = await evaluate(page, `(() => {
    const btn = ${WRAP}?.querySelector('[data-testid="composer-model"]')
    if (!btn || btn.disabled) return false
    btn.click()
    return true
  })()`)
  if (!clicked) throw new Error('model button missing or disabled')
  await waitFor(page, `!!${WRAP}?.querySelector('.model-palette-overlay .model-palette')`, 'model palette opens')
  await sleep(350)
}

async function closeModelPalette(ctx) {
  const { page } = ctx
  await evaluate(page, `(() => {
    const overlay = ${WRAP}?.querySelector('.model-palette-overlay')
    if (overlay) overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const panel = ${WRAP}?.querySelector('.model-palette')
    if (panel) panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    return true
  })()`)
  await sleep(200)
  if (await evaluate(page, `!!${WRAP}?.querySelector('.model-palette-overlay')`)) {
    await evaluate(page, `(() => {
      const panel = ${WRAP}?.querySelector('.model-palette')
      panel?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return true
    })()`)
  }
  await driver.waitFor(async () => !(await evaluate(page, `!!${WRAP}?.querySelector('.model-palette-overlay')`)), { timeout: 5000, message: 'model palette closes' })
  await setTextarea(ctx, '')
}

/**
 * 设置页默认鉴权方式由 profile 声明：Antigravity 默认 API Key 渠道（直接显示渠道列表），
 * WorkBuddy 默认账号登录（先显示账号登录区，渠道列表不渲染）。
 * 采集渠道列表 / 表单 / 弹窗前，像用户一样点「使用方式」里的「API Key 渠道」切过去；
 * 返回是否发生了切换（记进 observations）。
 */
async function ensureApiKeyChannelsView(ctx) {
  const { page } = ctx
  const hasChannels = await evaluate(page, `(() => {
    const o = document.querySelector('.shared-settings-overlay')
    if (!o) return false
    return !!o.querySelector('.sp-list') || !!o.querySelector('.sp-add-btn')
  })()`)
  if (hasChannels) return false
  const clicked = await evaluate(page, `(() => {
    const btn = document.querySelector('.shared-settings-overlay .usage-method-option[data-mode="apiKey"]')
    if (!btn || btn.disabled || btn.getBoundingClientRect().width <= 0) return false
    btn.click()
    return true
  })()`)
  if (!clicked) return false
  await waitFor(page, `(() => {
    const o = document.querySelector('.shared-settings-overlay')
    return !!o && (!!o.querySelector('.sp-list') || !!o.querySelector('.sp-add-btn'))
  })()`, 'api key channel view shown')
  await sleep(700)
  return true
}

// ---------------------------------------------------------------------------
// 截图与事实
// ---------------------------------------------------------------------------

/**
 * 截图里用于证明“画面是新鲜的”的标记：视口左上角一个 4×4 CSS 像素的实心方块，
 * 每次尝试用不同的颜色。最终保存的图片里不含它（见 captureFresh）。
 */
const FRAME_MARK_CSS = { x: 4, y: 4, inset: 3 }
const FRAME_MARK_ID = 'ui-baseline-frame-mark'

function frameMarkStyle(nonce) {
  const { x, y, inset } = FRAME_MARK_CSS
  // 纯色且 R + G = 271、B = 0：任何灰阶背景（含纯白 255,255,255 和纯黑）都不可能撞上。
  return `position:fixed;left:${inset}px;top:${inset}px;width:${x}px;height:${y}px;background:rgb(${nonce},${271 - nonce},0);z-index:2147483647;pointer-events:none;`
}

/** 当前主题的视口（CSS 像素）与 DPR，每个主题启动后读取一次；标记位置由它换算成图片像素。 */
let VIEWPORT = { width: 0, height: 0, dpr: 1 }

/** 截图里标记中心点是否正是这个序号的标记颜色（逐通道允许 ±2 的编码误差）。 */
function isFrameMark(abs, nonce) {
  const png = decodePng(fs.readFileSync(abs))
  const dpr = VIEWPORT.width ? png.width / VIEWPORT.width : 1
  const center = FRAME_MARK_CSS.inset + FRAME_MARK_CSS.x / 2
  const px = Math.min(png.width - 1, Math.floor(center * dpr))
  const i = (px * png.width + px) * 4
  return Math.abs(png.data[i] - nonce) <= 2 && Math.abs(png.data[i + 1] - (271 - nonce)) <= 2 && png.data[i + 2] <= 2
}

/**
 * 取一张与当前 DOM 一致的截图，并证明它不是旧画面。
 *
 * webContents.capturePage() 在窗口被遮挡时可能返回上一次出的旧帧（实测：DOM 已切换并等待 700ms，
 * 连拍两次仍逐字节等于上一张截图）。“连拍到稳定”兜不住这种情况。这里改为正向证明：
 *   1. 放一个颜色带本次尝试序号的标记，截图，解码检查标记位置确实是这个颜色——说明这一帧
 *      是标记放置之后生成的；
 *   2. 移除标记，再截图，检查标记颜色已经不在——说明这一帧是移除之后生成的（画面不会倒退，
 *      所以也不可能是一张更早的、本来就没有标记的旧帧）。
 * 每一步最多连拍 8 次，仍不成立则抛错（记为步骤错误，而不是悄悄存下一张旧图）。
 */
async function captureFresh(page, abs) {
  // 序号 16..215：R 与 271−R 都离 0 和 255 足够远，任何自然背景都不会被判成标记。
  const nonce = 16 + Math.floor(Math.random() * 200)
  await evaluate(page, `(() => {
    let el = document.getElementById(${json(FRAME_MARK_ID)})
    if (!el) { el = document.createElement('div'); el.id = ${json(FRAME_MARK_ID)}; document.body.appendChild(el) }
    el.setAttribute('style', ${json(frameMarkStyle(nonce))})
    return true
  })()`)
  await captureUntil(page, abs, () => isFrameMark(abs, nonce))
  await evaluate(page, `(() => { document.getElementById(${json(FRAME_MARK_ID)})?.remove(); return true })()`)
  await captureUntil(page, abs, () => !isFrameMark(abs, nonce))
  return sha256(fs.readFileSync(abs))
}

/**
 * 连拍直到条件成立；最多 8 次，仍不成立则抛错。
 * 画面新鲜时一次就过；画面恒定滞后一帧时（实测出现过）第二次就过——因为标记在两次检查内不变，
 * 滞后的那一帧迟早会把当前状态送来。
 */
async function captureUntil(page, abs, done) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await driver.capturePage(page, abs)
    if (done()) return
    await sleep(150)
  }
  throw new Error('stale frame: mark never reached the expected state')
}

/**
 * 截图前消除三类与界面本身无关的像素波动。只作用于被采集的页面显示，不改变任何应用逻辑。
 *   1. 悬停状态：脚本用 DOM 的 click()，不移动指针；机器上真实的鼠标指针如果停在窗口里，
 *      指针下方的按钮 / 会话行就会带悬停样式（实测：侧栏折叠按钮变橙色、会话行露出操作按钮）。
 *      这里把指针合成移动到内容区右下角（状态栏末端，没有任何悬停样式）。
 *   2. 文本光标闪烁：由 installCaptureNormalizations 注入的样式隐藏。
 *   3. 墙上时钟：侧栏条目的时间取自文件修改时间或草稿创建时刻，改写成 00:00。
 * 返回被改写的文本节点数，记进 manifest（volatileTextMasked）。
 */
async function stabilizeForCapture(page) {
  const size = await evaluate(page, `({ width: window.innerWidth, height: window.innerHeight })`)
  await driver.input(page, [{ type: 'mouseMove', x: Math.max(0, size.width - 2), y: Math.max(0, size.height - 2) }])
  return evaluate(page, `(() => {
    const clock = /\\b\\d{1,2}:\\d{2}\\b/g
    let masked = 0
    for (const el of document.querySelectorAll('.sidebar-item-meta')) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!clock.test(node.nodeValue)) continue
        clock.lastIndex = 0
        node.nodeValue = node.nodeValue.replace(clock, '00:00')
        masked += 1
      }
    }
    return masked
  })()`)
}

async function installCaptureNormalizations(ctx) {
  await evaluate(ctx.page, `(() => {
    const style = document.createElement('style')
    style.id = 'ui-baseline-normalizations'
    style.textContent = '* { caret-color: transparent !important; }'
    document.head.appendChild(style)
    return true
  })()`)
  ctx.normalizations.push('注入样式：隐藏所有文本光标（闪烁相位不可重复）')
  ctx.normalizations.push('每张截图前：把指针合成移动到内容区右下角，消除真实鼠标指针造成的悬停状态')
  ctx.normalizations.push('每张截图前：侧栏条目里的时间文本 HH:mm 改写为 00:00（取自文件修改时间 / 草稿创建时刻）')
}

async function shot(ctx, { provider, state, describe, factsKind = 'panel' }) {
  const { page } = ctx
  await dismissToasts(page)
  const firstUse = await dismissFirstUseDialog(ctx)
  if (firstUse) ctx.observations.push({ theme: ctx.theme, provider, state, name: 'first-use-dialog-dismissed', value: firstUse })
  const volatileTextMasked = await stabilizeForCapture(page)
  await sleep(450)
  const index = (ctx.counters[provider] = (ctx.counters[provider] || 0) + 1)
  // id 带上主题：两个主题的状态名相同，合并进同一份 manifest 后必须仍能区分。
  const id = `${ctx.theme}/${provider}/${pad(index)}-${state}`
  const rel = `${id}.png`
  const abs = path.join(ctx.outDir, ...rel.split('/'))
  const digest = await captureFresh(page, abs)
  const facts = await evaluate(page, `(${(factsKind === 'settings' ? SETTINGS_FACTS : factsKind === 'home' ? HOME_FACTS : PANEL_FACTS).toString()})()`)
  const entry = {
    id,
    file: rel,
    describe,
    bytes: fs.statSync(abs).size,
    sha256: digest,
    facts: ctx.normalize(facts),
    ...(volatileTextMasked ? { volatileTextMasked } : {}),
  }
  // 可疑陈旧帧：画面与本主题此前的某一张逐字节相同，但结构事实变了。供人工复核，不自动判定失败。
  const samePixels = ctx.shots.find(item => item.sha256 === digest)
  if (samePixels && JSON.stringify(samePixels.facts) !== JSON.stringify(entry.facts)) {
    entry.staleSuspect = samePixels.id
  }
  ctx.shots.push(entry)
  await writeManifest(ctx)
  console.log(`[ui-baseline] ${id} (${entry.bytes} bytes)`)
  return entry
}

async function collectEnvironment(ctx, binary) {
  const { page, sandbox } = ctx
  const fromPage = await evaluate(page, `(async () => {
    let appVersion = null
    try { appVersion = await window.electronAPI?.getAppVersion?.() } catch { appVersion = null }
    return {
      userAgent: navigator.userAgent,
      language: navigator.language,
      dpr: window.devicePixelRatio,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      appVersion,
      theme: (document.querySelector('.codehub-wrap')?.className || '').match(/theme-[a-z]+/)?.[0] || '',
    }
  })()`);
  const git = args => {
    try { return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim() } catch { return '' }
  }
  const status = git(['status', '--short'])
  let packed = null
  if (binary) {
    const abs = path.resolve(binary)
    const stat = fs.statSync(abs)
    packed = { path: shownPath(abs), bytes: stat.size, mtime: stat.mtime.toISOString(), sha256: sha256(fs.readFileSync(abs)) }
  }
  return {
    capturedAt: new Date().toISOString(),
    mode: binary ? 'packed' : 'dev',
    packed,
    git: { head: git(['rev-parse', 'HEAD']), branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), trackedModified: status.split('\n').filter(line => line && !line.startsWith('??')).length, untracked: status.split('\n').filter(line => line.startsWith('??')).length },
    node: process.version,
    platform: `${process.platform} ${os.release()}`,
    chromiumSwitches: CHROMIUM_SWITCHES,
    electronUserAgent: fromPage.userAgent,
    appVersion: fromPage.appVersion,
    language: fromPage.language,
    viewport: { innerWidth: fromPage.innerWidth, innerHeight: fromPage.innerHeight, devicePixelRatio: fromPage.dpr },
    // 沙箱位置只记占位符（与 facts 同一套替换规则），清单里不出现本机用户名。
    sandbox: ctx.normalize({ root: sandbox.root, project: sandbox.project }),
    hookReady: { route: ctx.app.ready.route, phasesErrored: ctx.app.ready.phasesErrored || [] },
    strippedEnv: ctx.app.strippedEnv || [],
    seed: { claudeSessionId: CLAUDE_SESSION_ID, codexThreadId: CODEX_THREAD_ID },
  }
}

async function writeManifest(ctx) {
  const manifest = {
    schema: 1,
    tool: 'tests/e2e/capture-ui-baseline.cjs',
    label: ctx.label,
    theme: ctx.theme,
    environment: ctx.environment || null,
    stage: ctx.stage || null,
    normalizations: ctx.normalizations || [],
    scan: ctx.scan || null,
    observations: ctx.observations || [],
    shots: ctx.shots,
    providerSeeds: ctx.seeds || [],
    errors: ctx.errors,
  }
  // 每个主题一份，避免后跑的主题覆盖先跑的；总表在 capture 命令结束时合并写出。
  const file = path.join(ctx.outDir, `manifest-${ctx.theme}.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf8')
}

function writeCombinedManifest(outDir, manifests) {
  const combined = {
    schema: 1,
    tool: 'tests/e2e/capture-ui-baseline.cjs',
    label: manifests[0].label,
    themes: manifests.map(item => item.theme),
    environments: Object.fromEntries(manifests.map(item => [item.theme, item.environment])),
    stage: manifests[0].stage,
    normalizations: manifests[0].normalizations,
    scan: manifests[0].scan,
    observations: manifests.flatMap(item => item.observations),
    providerSeeds: manifests.flatMap(item => item.providerSeeds),
    errors: manifests.flatMap(item => item.errors),
    shots: manifests.flatMap(item => item.shots),
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(combined, null, 2), 'utf8')
  return combined
}

// ---------------------------------------------------------------------------
// 每个 Provider 的状态序列
// ---------------------------------------------------------------------------

/** 状态栏左侧出现了 token 用量分组（“in … / out …”）——即恢复的 Metrics 已经显示。 */
const STATUS_TOKENS_VISIBLE = `(() => {
  const groups = [...(${WRAP}?.querySelectorAll('.status-bar-metrics .sb-left .sb-group') || [])]
    .filter(group => group.getBoundingClientRect().width > 0)
  return groups.some(group => group.textContent.includes('/out'))
})()`

/**
 * 在侧栏里点开种子会话，等历史消息渲染，再等状态栏出现恢复的 Metrics。
 * 返回从点击到指标出现的毫秒数；8 秒内没出现返回 -1。
 *
 * 为什么要等：Claude 打开历史会话时只发一次不等待的查询（refreshMetricsForChat，reason
 * 'switch-chat'）。聚合缓存未命中时主进程立刻回 null，后台聚合完再经 AGENT_METRICS 推送。
 * 实测是双峰的：要么 200ms 内出现，要么 20 秒都不来（原因尚未定位，推测是推送被丢弃或
 * 写到了一个随即被会话扫描替换掉的 chat 对象上）。再点一次会话会重新发起 'switch-chat' 查询。
 */
/**
 * 只读地监听主进程推送的会话 Metrics（AGENT_METRICS），记录到达时刻，用来还原打开历史会话时的时序。
 * UI_BASELINE_DIAG=1 时另外尝试给 claudeAgentQueryMetrics 包一层，记录每次查询发出的时刻
 * （预加载对象若不允许改写则自动放弃，不影响采集）。
 */
async function instrumentMetricsPushes(ctx) {
  return evaluate(ctx.page, `(() => {
    if (!window.__uiBaselineMetrics) {
      window.__uiBaselineMetrics = []
      const record = entry => { window.__uiBaselineMetrics.push({ t: Date.now(), ...entry }) }
      window.electronAPI?.onClaudeAgentMetrics?.(data => record({ push: 'claude', cliSessionId: String((data && data.sessionId) || ''), input: (data && data.inputTokens) || 0, durationMs: (data && data.durationMs) || 0 }))
      window.electronAPI?.onCodexAgentMetrics?.(data => record({ push: 'codex', input: (data && data.inputTokens) || 0 }))
    }
    let patched = false
    ${process.env.UI_BASELINE_DIAG === '1' ? `
    try {
      const api = window.electronAPI
      const original = api.claudeAgentQueryMetrics
      if (typeof original === 'function' && !original.__uiBaselineWrap) {
        const wrapped = payload => { window.__uiBaselineMetrics.push({ t: Date.now(), query: 'claude', cliSessionId: String((payload && payload.cliSessionId) || '') }); return original(payload) }
        wrapped.__uiBaselineWrap = true
        api.claudeAgentQueryMetrics = wrapped
        patched = api.claudeAgentQueryMetrics === wrapped
      }
    } catch (_) { patched = false }` : ''}
    return { patched }
  })()`)
}

async function openSeededSession(ctx, id) {
  const clickedAt = Date.now()
  // 优先选种子会话（标题来自首条用户消息），避免误点“新对话”留下的草稿。
  await evaluate(ctx.page, `(() => {
    const items = [...${WRAP}.querySelectorAll('.sidebar-item')]
    const target = items.find(el => /summarize/.test(el.querySelector('.sidebar-item-title')?.textContent || '')) || items[0]
    target.click()
    return true
  })()`)
  await waitFor(ctx.page, `${WRAP}?.querySelectorAll('.cc-messages-body .user-msg').length >= 1`, `${id} history renders`)
  let waitMs = -1
  try {
    await driver.waitFor(async () => evaluate(ctx.page, STATUS_TOKENS_VISIBLE), { timeout: 8000, interval: 100, message: `${id} history status-bar metrics` })
    waitMs = Date.now() - clickedAt
  } catch {
    waitMs = -1
  }
  const events = await evaluate(ctx.page, `(window.__uiBaselineMetrics || []).filter(entry => entry.t >= ${clickedAt}).map(entry => ({ at: entry.t - ${clickedAt}, ...entry, t: undefined }))`)
  return { waitMs, events }
}

async function captureProvider(ctx, id) {
  const def = PROVIDERS[id]
  const step = async (name, fn) => {
    try {
      await dismissFirstUseDialog(ctx)
      return await fn()
    } catch (error) {
      ctx.errors.push({ theme: ctx.theme, provider: id, step: name, error: String(error.message || error).split('\n')[0] })
      console.warn(`[ui-baseline] ${ctx.theme} ${id} step "${name}" failed: ${String(error.message || error).split('\n')[0]}`)
      return null
    }
  }

  await step('project-placeholder', () => openProviderProject(ctx, id, {
    onPlaceholder: () => shot(ctx, { provider: id, state: 'project-placeholder', describe: '首次进入的占位状态（未选择文件夹）' }),
  }))

  if (def.history) {
    await step('history-session', async () => {
      // 面板重新可见时不会自动扫描（onActivated 只恢复弹窗与滚动位置；扫描按项目冷却计划执行）。
      // 启动时恢复、但启动后尚未激活过的项目标签，切回来时侧栏可能仍是空的，需要用户点“会话扫描”。
      // 这里如实记录是否需要手动触发，再继续。
      let manualRefresh = false
      try {
        await waitFor(ctx.page, `${WRAP}?.querySelectorAll('.sidebar-item').length >= 1`, `${id} seeded session listed`, 8000)
      } catch (error) {
        manualRefresh = true
        await evaluate(ctx.page, `(() => { ${WRAP}?.querySelector('.sidebar-refresh-btn')?.click(); return true })()`)
        try {
          await waitFor(ctx.page, `${WRAP}?.querySelectorAll('.sidebar-item').length >= 1`, `${id} seeded session listed after manual scan`, 30000)
        } catch (retryError) {
          const state = await evaluate(ctx.page, `(() => { const w = ${WRAP}; return { wrapClass: w?.className, sidebarText: (w?.querySelector('.cc-sidebar')?.textContent || '').replace(/\\s+/g, ' ').slice(0, 300) } })()`)
          retryError.message += ` | scan=${JSON.stringify(ctx.scan)} | sidebar=${JSON.stringify(ctx.normalize(state))}`
          throw retryError
        }
      }
      ctx.observations.push({ theme: ctx.theme, provider: id, name: 'restored-project-tab-needed-manual-scan', value: manualRefresh })
      await driver.waitFor(async () => !(await evaluate(ctx.page, `(() => { const w = ${WRAP}; return !w || !!w.querySelector('.loading-state') })()`)), { timeout: 15000, message: `${id} sidebar scan settles` })
      // 状态栏的 Metrics 不是随消息一起渲染的（见 openSeededSession）。正常情况下点开后 200ms 内出现；
      // Claude 有时点开后一直不来（竞态，见附录记录）。基线要的是“恢复后的指标”这个稳定状态，
      // 所以没出现时像用户那样再点一次会话，并把两次的结果都如实记下——迁移前后用同一把尺子量这个竞态。
      await instrumentMetricsPushes(ctx)
      // 诊断用：UI_BASELINE_CLICK_DELAY_MS=<n> 在侧栏就绪后、点开会话前多等 n 毫秒。
      // 默认 0：列表一出现就点，与真实用户的操作一致，这样每次采集都会量到下面的竞态。
      const clickDelay = Number(process.env.UI_BASELINE_CLICK_DELAY_MS || 0)
      if (clickDelay > 0) await sleep(clickDelay)
      const firstOpen = await openSeededSession(ctx, id)
      const observe = (name, open) => {
        ctx.observations.push({ theme: ctx.theme, provider: id, name, value: open.waitMs, events: open.events })
      }
      observe('history-statusbar-metrics-first-open', { ...firstOpen, waitMs: firstOpen.waitMs >= 0 })
      ctx.observations.push({ theme: ctx.theme, provider: id, name: 'history-statusbar-metrics-wait-ms', value: firstOpen.waitMs })
      if (firstOpen.waitMs < 0) {
        observe('history-statusbar-metrics-after-reclick', await openSeededSession(ctx, id))
      }
      await sleep(900)
      await shot(ctx, { provider: id, state: 'history-session', describe: '打开已有会话：历史消息、工具卡与恢复的 Metrics（未配置渠道）' })
    })
  }

  await step('composer-unconfigured', async () => {
    await startNewChat(ctx, { force: def.core })
    await sleep(400)
    await shot(ctx, { provider: id, state: 'composer-unconfigured', describe: '新建对话后的 Composer（未配置渠道；默认鉴权方式按声明）' })
  })

  await step('composer-draft', async () => {
    await setTextarea(ctx, DRAFT_TEXT)
    await shot(ctx, { provider: id, state: 'composer-draft', describe: '输入多行草稿后的 Composer' })
    await setTextarea(ctx, '')
  })

  await step('settings-unconfigured', async () => {
    await openSettingsTab(ctx, def.settingsTab)
    await shot(ctx, { provider: id, state: 'settings-unconfigured', describe: 'Provider 设置页（未配置渠道；打开时的默认鉴权方式按声明）', factsKind: 'settings' })
  })

  // 统一后的未配置提示要求处于 API Key 渠道模式：WorkBuddy 打开设置默认账号登录，这里像用户一样切到 API Key 渠道，
  // 再回输入框补一张“未配置渠道 + 去配置”的对照（CC/CX/AGY 默认已是 API Key，只是原样再拍一张）。
  await step('composer-unconfigured-apikey', async () => {
    const switched = await ensureApiKeyChannelsView(ctx)
    ctx.observations.push({ theme: ctx.theme, provider: id, name: 'settings-switched-to-api-key', value: switched })
    await closeSettings(ctx)
    await activateProviderTab(ctx, id)
    await focusDraftOrNewChat(ctx)
    await sleep(300)
    await shot(ctx, { provider: id, state: 'composer-unconfigured-apikey', describe: 'API Key 渠道模式下未配置渠道的 Composer（统一提示 + 去配置）' })
  })

  await step('seed-providers', async () => {
    const result = await providerSeeds()[id](ctx.page)
    ctx.seeds.push({ theme: ctx.theme, provider: id, result: ctx.normalize(result) })
    await closeSettings(ctx)
  })

  await step('settings-configured', async () => {
    await openSettingsTab(ctx, def.settingsTab)
    await ensureApiKeyChannelsView(ctx)
    await waitFor(ctx.page, `document.querySelectorAll('.shared-settings-overlay .sp-item, .shared-settings-overlay .channel-row').length >= 2`, `${id} seeded channels listed`, 15000)
    // 与用户操作一致：在设置页上点第二条渠道的“启用”。
    await clickRowAction(ctx, 1, { cls: '.sp-item-btn.use', text: '启用' })
    await waitFor(ctx.page, `(() => {
      const rows = [...document.querySelectorAll('.shared-settings-overlay .sp-item, .shared-settings-overlay .channel-row')].filter(el => el.getBoundingClientRect().width > 0)
      if (rows.length < 2) return false
      const enable = row => [...row.querySelectorAll('button')].some(b => b.textContent.trim() === '启用' && b.getBoundingClientRect().width > 0)
      return enable(rows[0]) && !enable(rows[1])
    })()`, `${id} second channel becomes active`)
    await sleep(700)
    await shot(ctx, { provider: id, state: 'settings-configured', describe: 'Provider 设置页（两条渠道，点击“启用”后第二条使用中）', factsKind: 'settings' })
  })

  await step('settings-edit-dialog', async () => {
    await clickRowAction(ctx, 1, { cls: '.sp-item-btn.edit', text: '编辑', summary: true })
    await waitFor(ctx.page, EDITOR_OPEN, `${id} edit dialog opens`)
    await sleep(500)
    await shot(ctx, { provider: id, state: 'settings-edit-dialog', describe: '编辑“使用中”渠道的弹窗', factsKind: 'settings' })
    await closeEditor(ctx, id)
  })

  await step('settings-add-dialog', async () => {
    await clickAddChannel(ctx)
    await waitFor(ctx.page, EDITOR_OPEN, `${id} add dialog opens`)
    await sleep(500)
    await shot(ctx, { provider: id, state: 'settings-add-dialog', describe: '添加渠道的空白弹窗', factsKind: 'settings' })
    await closeEditor(ctx, id)
  })

  await step('settings-model-section', async () => {
    await clickRowAction(ctx, 1, { cls: '.sp-item-btn.edit', text: '编辑', summary: true })
    await waitFor(ctx.page, EDITOR_OPEN, `${id} edit dialog opens`)
    await sleep(400)
    await evaluate(ctx.page, `(() => {
      const dialog = [...document.querySelectorAll('.pf-overlay')].find(el => el.getBoundingClientRect().width > 0)
      const group = dialog?.querySelector('.model-group')
      if (group) group.scrollIntoView({ block: 'center' })
      const details = dialog?.querySelector('details.tier-mapping')
      if (details && !details.open) details.querySelector('summary')?.click()
      return true
    })()`)
    await sleep(600)
    await shot(ctx, { provider: id, state: 'settings-model-section', describe: '渠道表单模型区：默认模型 + 其他模型、获取模型列表 / 测试连接；Claude Code 展开分档映射（高级）', factsKind: 'settings' })
    await closeEditor(ctx, id)
  })

  await step('settings-delete-confirm', async () => {
    await dismissFirstUseDialog(ctx)
    await clickRowAction(ctx, 1, { cls: '.sp-item-btn.del, .channel-btn.danger', text: '删除' })
    const DELETE_CONFIRM = `(() => {
      const o = [...document.querySelectorAll('.cc-confirm-overlay')].find(el => el.getBoundingClientRect().width > 0)
      if (!o) return null
      const msg = o.querySelector('.cc-confirm-message')?.textContent || ''
      return /删除|Delete/.test(msg) ? o : null
    })()`
    await waitFor(ctx.page, `!!${DELETE_CONFIRM}`, `${id} delete confirmation opens`)
    await sleep(500)
    await shot(ctx, { provider: id, state: 'settings-delete-confirm', describe: '删除渠道的确认弹窗', factsKind: 'settings' })
    await evaluate(ctx.page, `(() => {
      const o = ${DELETE_CONFIRM}
      if (!o) return false
      const cancel = o.querySelector('.cc-confirm-btn.cancel') || [...o.querySelectorAll('.cc-confirm-btn')].find(b => !b.classList.contains('ok'))
      cancel?.click()
      return !!cancel
    })()`)
    await driver.waitFor(async () => !(await evaluate(ctx.page, `!!${DELETE_CONFIRM}`)), { timeout: 8000, message: `${id} delete confirmation closes` })
  })

  await step('composer-configured', async () => {
    await activateProviderTab(ctx, id)
    await focusDraftOrNewChat(ctx)
    await shot(ctx, { provider: id, state: 'composer-configured', describe: '在设置页启用渠道后，未发送草稿的 Composer（已配置）' })
  })

  await step('composer-plus-menu', async () => {
    const opened = await evaluate(ctx.page, `(() => {
      const btn = ${WRAP}?.querySelector('[data-testid="composer-plus"]')
      if (!btn || btn.disabled) return false
      btn.click()
      return true
    })()`)
    if (opened) {
      await waitFor(ctx.page, `!!${WRAP}?.querySelector('.composer-plus-popup')`, `${id} plus menu opens`)
      await sleep(300)
    }
    await shot(ctx, { provider: id, state: 'composer-plus-menu', describe: opened ? '点工具栏“+”后的加号菜单（插件 / 技能 / 会话指令）' : '工具栏无“+”按钮（未声明 entries，按声明不渲染）' })
    if (opened) {
      await evaluate(ctx.page, `(() => { ${WRAP}?.querySelector('[data-testid="composer-plus"]')?.click(); return true })()`)
      await sleep(200)
    }
  })

  await step('slash-popup', async () => {
    await setTextarea(ctx, '/')
    await waitFor(ctx.page, `!!${WRAP}?.querySelector('.composer-slash-popup')`, `${id} slash popup`)
    const settled = await settle(ctx.page, `${WRAP}?.querySelector('.composer-slash-popup')?.textContent.replace(/\\s+/g, ' ')`)
    ctx.observations.push({ theme: ctx.theme, provider: id, name: 'slash-popup-text-settled', value: settled })
    await sleep(400)
    await shot(ctx, { provider: id, state: 'slash-popup', describe: '输入 “/” 后的命令弹层（只列命令，无内嵌模型组）' })
    await setTextarea(ctx, '')
    await sleep(300)
  })

  await step('model-picker-configured', async () => {
    await openModelPalette(ctx)
    await shot(ctx, { provider: id, state: 'model-picker-configured', describe: '点模型按钮打开「模型与思考强度」弹窗（已配置渠道）' })
    await closeModelPalette(ctx)
  })

  await step('session-options-popover', async () => {
    const opened = await evaluate(ctx.page, `(() => {
      const btn = ${WRAP}?.querySelector('[data-testid="composer-session-options"]')
      if (!btn || btn.disabled) return false
      btn.click()
      return true
    })()`)
    if (opened) {
      await waitFor(ctx.page, `!!${WRAP}?.querySelector('.session-options-popover')`, `${id} session options opens`)
      await sleep(300)
    }
    await shot(ctx, { provider: id, state: 'session-options-popover', describe: opened ? '点工具栏“会话选项…”打开的弹层' : '工具栏无会话选项按钮（未声明 sessionControls，按声明不渲染）' })
    if (opened) {
      await evaluate(ctx.page, `(() => { ${WRAP}?.querySelector('.session-options-popover .sop-close')?.click(); return true })()`)
      await sleep(200)
      await driver.waitFor(async () => !(await evaluate(ctx.page, `!!${WRAP}?.querySelector('.session-options-popover')`)), { timeout: 5000, message: `${id} session options closes` })
    }
  })

  await step('composer-mention-popup', async () => {
    await evaluate(ctx.page, `(() => { ${WRAP}.querySelector('[data-testid="composer-mention"]')?.click(); return true })()`)
    await waitFor(ctx.page, `!!${WRAP}?.querySelector('.composer-mention-popup .composer-mention-item')`, `${id} mention popup`, 15000)
    await sleep(500)
    await shot(ctx, { provider: id, state: 'composer-mention-popup', describe: '点工具栏的“@”后的文件引用弹层（项目目录，逐级）' })
    await setTextarea(ctx, '')
    await driver.waitFor(async () => !(await evaluate(ctx.page, `!!${WRAP}?.querySelector('.composer-mention-popup')`)), { timeout: 5000, message: `${id} mention popup closes` })
  })
}

async function captureTheme({ theme, outDir, binary, providerIds, label }) {
  const sandbox = createSandbox(DEFAULT_SANDBOX)
  seedClaudeSession(sandbox)
  seedCodexSession(sandbox)
  seedPanelStates(sandbox)
  const app = await launch({ sandbox, binary })
  const ctx = { app, page: app.page, sandbox, theme, outDir, label, normalize: makeNormalizer(sandbox), shots: [], counters: {}, errors: [], seeds: [], observations: [] }
  try {
    await stageCleanup(ctx)
    await setTheme(ctx, theme)
    await installCaptureNormalizations(ctx)
    VIEWPORT = await evaluate(ctx.page, `({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio })`)
    ctx.environment = await collectEnvironment(ctx, binary)

    await stepShared(ctx, 'home', async () => {
      await evaluate(ctx.page, `location.hash = '#/main/home'`)
      await waitFor(ctx.page, `!!document.querySelector('.home-page')`, 'home view')
      await sleep(900)
      await shot(ctx, { provider: 'shared', state: 'home', describe: '首页（隔离 HOME 下仅含两条种子会话的用量汇总）', factsKind: 'home' })
    })
    await stepShared(ctx, 'agent-picker', async () => {
      await evaluate(ctx.page, `location.hash = '#/main/codeHub'`)
      await waitFor(ctx.page, `!!document.querySelector('.wb-tab-add')`, 'workbench tab strip')
      if (!(await evaluate(ctx.page, `!!document.querySelector('.codehub-picker-option')`))) {
        await driver.click(ctx.page, '.wb-tab-add')
      }
      await waitFor(ctx.page, `!!document.querySelector('.codehub-picker-option')`, 'agent picker opens')
      await sleep(700)
      await shot(ctx, { provider: 'shared', state: 'agent-picker', describe: 'Agent 选择界面' })
      await evaluate(ctx.page, `(() => { document.querySelector('.codehub-picker-close')?.click(); document.querySelector('.codehub-picker-local')?.click(); return true })()`)
      await waitFor(ctx.page, `!document.querySelector('.codehub-picker-local')`, 'agent picker closes')
    })
    await stepShared(ctx, 'settings-layout', async () => {
      await openSharedSettings(ctx)
      await waitEnvironmentCheck(ctx, 'layout')
      await shot(ctx, { provider: 'shared', state: 'settings-layout', describe: '共享设置弹层（默认停在第一个标签）', factsKind: 'settings' })
      await closeSettings(ctx)
    })

    for (const id of providerIds) {
      try {
        await captureProvider(ctx, id)
      } catch (error) {
        ctx.errors.push({ theme, provider: id, step: 'provider', error: String(error.message || error).split('\n')[0] })
      }
    }
  } finally {
    await writeManifest(ctx)
    await app.stop()
  }
  return ctx
}

async function stepShared(ctx, name, fn) {
  try {
    await fn()
  } catch (error) {
    ctx.errors.push({ theme: ctx.theme, provider: 'shared', step: name, error: String(error.message || error).split('\n')[0] })
    console.warn(`[ui-baseline] ${ctx.theme} shared step "${name}" failed: ${String(error.message || error).split('\n')[0]}`)
  }
}

// ---------------------------------------------------------------------------
// PNG 解码与像素差
// ---------------------------------------------------------------------------

function decodePng(buffer) {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(SIG)) return null
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('latin1', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType]
  if (bitDepth !== 8 || interlace !== 0 || !channels) return null
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? line[i - channels] : 0
      const b = prev[i]
      const c = i >= channels ? prev[i - channels] : 0
      let v = line[i]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      line[i] = v & 255
    }
    for (let x = 0; x < width; x += 1) {
      const s = x * channels
      const d = (y * width + x) * 4
      if (channels === 1) {
        out[d] = line[s]
        out[d + 1] = line[s]
        out[d + 2] = line[s]
        out[d + 3] = 255
      } else if (channels === 2) {
        out[d] = line[s]
        out[d + 1] = line[s]
        out[d + 2] = line[s]
        out[d + 3] = line[s + 1]
      } else if (channels === 3) {
        out[d] = line[s]
        out[d + 1] = line[s + 1]
        out[d + 2] = line[s + 2]
        out[d + 3] = 255
      } else {
        out[d] = line[s]
        out[d + 1] = line[s + 1]
        out[d + 2] = line[s + 2]
        out[d + 3] = line[s + 3]
      }
    }
    prev = line
  }
  return { width, height, data: out }
}

function pixelDiff(a, b, tolerance = 24) {
  if (!a || !b) return { comparable: false, reason: 'unsupported-png' }
  if (a.width !== b.width || a.height !== b.height) return { comparable: false, reason: `size-mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}` }
  let changed = 0
  let minX = a.width
  let minY = a.height
  let maxX = -1
  let maxY = -1
  const { width } = a
  const total = a.data.length / 4
  for (let i = 0, p = 0; i < a.data.length; i += 4, p += 1) {
    if (Math.abs(a.data[i] - b.data[i]) <= tolerance
      && Math.abs(a.data[i + 1] - b.data[i + 1]) <= tolerance
      && Math.abs(a.data[i + 2] - b.data[i + 2]) <= tolerance
      && Math.abs(a.data[i + 3] - b.data[i + 3]) <= tolerance) continue
    changed += 1
    const x = p % width
    const y = (p - x) / width
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return {
    comparable: true,
    changedPixels: changed,
    totalPixels: total,
    ratio: total ? Number((changed / total).toFixed(6)) : 0,
    bbox: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
  }
}

function diffJson(a, b, pointer = '', out = []) {
  if (a === b) return out
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    out.push({ path: pointer, a, b })
    return out
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
  for (const key of keys) diffJson(a[key], b[key], pointer ? `${pointer}/${key}` : key, out)
  return out
}

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) args[key] = true
      else {
        args[key] = next
        i += 1
      }
    } else {
      args._.push(token)
    }
  }
  return args
}

function list(value, fallback) {
  if (value === undefined || value === true) return fallback
  return String(value).split(',').map(item => item.trim()).filter(Boolean)
}

async function commandCapture(args) {
  const label = typeof args.label === 'string' ? args.label : ''
  const outDir = path.resolve(args.out || path.join(ROOT, 'test-results', 'ui-baseline', label || 'run'))
  const binary = args.bin || process.env.MINDCRAFT_E2E_BIN || ''
  const themes = list(args.themes, ['dark', 'light']).filter(name => THEMES.includes(name))
  const providerIds = list(args.providers, PROVIDER_ORDER).filter(id => PROVIDERS[id])
  if (!themes.length || !providerIds.length) throw new Error('no valid --themes or --providers given')
  fs.mkdirSync(outDir, { recursive: true })
  const startedAt = new Date()
  const summary = { label, outDir: shownPath(outDir), binary: binary ? shownPath(binary) : '', themes, providers: providerIds, runs: [] }
  const manifests = []
  for (const theme of themes) {
    console.log(`[ui-baseline] === theme ${theme} ===`)
    const ctx = await captureTheme({ theme, outDir, binary, providerIds, label })
    summary.runs.push({ theme, shots: ctx.shots.length, errors: ctx.errors.length })
    if (ctx.errors.length) console.warn(`[ui-baseline] theme ${theme} finished with ${ctx.errors.length} step error(s); see manifest-${theme}.json`)
    manifests.push(JSON.parse(fs.readFileSync(path.join(outDir, `manifest-${theme}.json`), 'utf8')))
  }
  const combined = writeCombinedManifest(outDir, manifests)
  summary.staleSuspect = combined.shots.filter(shot => shot.staleSuspect).length
  summary.durationMs = Date.now() - startedAt.getTime()
  summary.totalShots = summary.runs.reduce((sum, run) => sum + run.shots, 0)
  summary.totalErrors = summary.runs.reduce((sum, run) => sum + run.errors, 0)
  fs.writeFileSync(path.join(outDir, 'capture-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  console.log(`[ui-baseline] ${summary.totalShots} shots -> ${outDir} (${summary.totalErrors} step errors, ${summary.staleSuspect} stale-frame suspects)`)
  if (summary.totalErrors || summary.staleSuspect) process.exitCode = 2
}

function loadManifest(dir) {
  const file = path.join(dir, 'manifest.json')
  if (!fs.existsSync(file)) throw new Error(`manifest not found: ${file}`)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/**
 * “墙上时钟”造成的事实差异：侧栏里草稿会话的元信息显示的是它被创建的时刻（“15:14 · ?”），
 * 首页的日期轴是采集当天。这类文本每次采集都会变，与界面本身是否变化无关。
 * 只有当一条差异的两边去掉时钟文本后完全相同时，才算作时钟噪音。
 */
const CLOCK_TEXT = /\b\d{1,2}:\d{2}\b/g
const DATE_TEXT = /\b\d{2}-\d{2}\b/g

function isClockNoise(diff) {
  if (typeof diff.a !== 'string' || typeof diff.b !== 'string') return false
  const strip = text => text.replace(CLOCK_TEXT, '<hh:mm>').replace(DATE_TEXT, '<mm-dd>')
  return strip(diff.a) === strip(diff.b)
}

/**
 * 逐张判定：
 *   identical    文件逐字节相同（事实必然相同）。
 *   same-pixels  字节不同，但解码后没有任何像素超出容差——栅格化噪音（实测出现过整张图只有
 *                一个像素、通道差 1–5 的情况），事实也相同。算通过，但单列出来，不与逐字节一致混淆。
 *   clock-noise  只有墙上时钟类文本不同，且像素变化不超过 0.02%（约 900 像素）。新采集已经在
 *                截图前把时间文本固定下来（见 stabilizeForCapture），正常不会走到这里；留作跨天
 *                日期文本等遗漏情况的安全网。
 *   differs      其余一切：事实有结构性差异，或像素有超出噪音范围的变化。
 */
const CLOCK_NOISE_MAX_RATIO = 0.0002

function classifyRow(a, b) {
  const factDiffs = diffJson(a.facts, b.facts)
  const structuralDiffs = factDiffs.filter(diff => !isClockNoise(diff))
  const byteIdentical = a.sha256 === b.sha256
  if (byteIdentical && !structuralDiffs.length) return { status: 'identical', byteIdentical: true, pixels: null, factDiffs, structuralDiffs }
  const pngA = decodePng(fs.readFileSync(path.join(a.__dir, a.file)))
  const pngB = decodePng(fs.readFileSync(path.join(b.__dir, b.file)))
  const pixels = pixelDiff(pngA, pngB)
  const row = { byteIdentical, pixels, factDiffs, structuralDiffs }
  if (structuralDiffs.length) return { ...row, status: 'differs' }
  if (pixels.comparable && pixels.changedPixels === 0) return { ...row, status: 'same-pixels' }
  if (pixels.comparable && pixels.ratio <= CLOCK_NOISE_MAX_RATIO) return { ...row, status: 'clock-noise' }
  return { ...row, status: 'differs' }
}

async function commandCompare(args) {
  const [dirA, dirB] = args._
  if (!dirA || !dirB) throw new Error('compare <dirA> <dirB>')
  const rootA = path.resolve(dirA)
  const rootB = path.resolve(dirB)
  const manifestA = loadManifest(rootA)
  const manifestB = loadManifest(rootB)
  const byId = (manifest, dir) => new Map(manifest.shots.map(shot => [shot.id, { ...shot, __dir: dir }]))
  const mapA = byId(manifestA, rootA)
  const mapB = byId(manifestB, rootB)
  const ids = [...new Set([...mapA.keys(), ...mapB.keys()])].sort()
  const rows = []
  for (const id of ids) {
    const a = mapA.get(id)
    const b = mapB.get(id)
    if (!a || !b) {
      rows.push({ id, status: a ? 'missing-in-b' : 'missing-in-a' })
      continue
    }
    rows.push({ id, ...classifyRow(a, b) })
  }
  const count = status => rows.filter(row => row.status === status).length
  const report = {
    a: { dir: rootA, label: manifestA.label, environment: summarizeEnvironment(manifestA) },
    b: { dir: rootB, label: manifestB.label, environment: summarizeEnvironment(manifestB) },
    statuses: {
      identical: '文件逐字节相同',
      'same-pixels': '字节不同，但解码后没有像素超出容差（栅格化噪音）',
      'clock-noise': '只有墙上时钟类文本不同，像素变化不超过 0.02%',
      differs: '事实有结构性差异，或像素有超出噪音范围的变化',
    },
    totals: {
      shots: rows.length,
      identical: count('identical'),
      samePixels: count('same-pixels'),
      clockNoise: count('clock-noise'),
      differs: count('differs'),
      missing: count('missing-in-a') + count('missing-in-b'),
    },
    rows,
  }
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true })
    fs.writeFileSync(args.report, JSON.stringify(report, (_key, value) => (_key === '__dir' ? undefined : value), 2), 'utf8')
  }
  for (const row of rows) {
    const detail = row.status === 'identical' || row.status.startsWith('missing') ? ''
      : `pixels=${row.pixels && row.pixels.comparable ? `${row.pixels.changedPixels} changed (${(row.pixels.ratio * 100).toFixed(4)}%)` : 'n/a'} structural-facts=${row.structuralDiffs.length}`
    console.log(`${row.status.padEnd(13)} ${row.id}${detail ? `  (${detail})` : ''}`)
  }
  for (const row of rows) {
    for (const diff of (row.structuralDiffs || []).slice(0, 12)) console.log(`    ${row.id}  ${diff.path}: ${String(JSON.stringify(diff.a)).slice(0, 160)} -> ${String(JSON.stringify(diff.b)).slice(0, 160)}`)
  }
  const t = report.totals
  console.log(`[ui-baseline] compare: ${t.identical} identical, ${t.samePixels} same-pixels, ${t.clockNoise} clock-noise only, ${t.differs} differs, ${t.missing} missing (of ${t.shots})`)
  if (t.differs || t.missing) process.exitCode = 1
}

function summarizeEnvironment(manifest) {
  // 单主题 manifest 用 environment，合并 manifest 用 environments（按主题）。
  const env = manifest.environment || (manifest.environments && manifest.environments.dark) || {}
  return {
    mode: env.mode,
    packedSha256: env.packed ? env.packed.sha256 : null,
    git: env.git,
    appVersion: env.appVersion,
    electronUserAgent: env.electronUserAgent,
    viewport: env.viewport,
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const command = args._.shift()
  if (command === 'capture') await commandCapture(args)
  else if (command === 'compare') await commandCompare(args)
  else {
    console.log('usage:\n  capture-ui-baseline.cjs capture --out <dir> [--bin <exe>] [--themes dark,light] [--providers a,b] [--label text]\n  capture-ui-baseline.cjs compare <dirA> <dirB> [--report <json>]')
    process.exitCode = 1
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[ui-baseline] FAIL: ${error.stack || error}`)
    process.exitCode = 1
  })
}

module.exports = { decodePng, pixelDiff, diffJson, makeNormalizer, providerSeeds, buildClaudeTranscriptLines, buildCodexRolloutLines, PROVIDERS, PROVIDER_ORDER, THEMES }
