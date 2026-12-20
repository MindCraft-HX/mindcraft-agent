'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')

const {
  buildManagedProviderToml,
  mergeManagedProviderToml,
  syncCodexConfigTomlFromProvider,
  syncCodexRuntimeConfFromProvider,
} = require('../packages/agent/electron/codex/configSync')
const { buildDirectProviderCodexConfig } = require('../packages/agent/electron/codex/configManager')
const { serializeConfigOverrides } = require('../packages/agent/electron/codex/cliTransport')
const { createCodexProviderChannelHandlers } = require('../packages/agent/electron/codex/providerChannels')

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-config-sync-'))
}

const DIRTY_CONFIG = `model = "deepseek-flash"
model_provider = "deepseek"
model_reasoning_effort = "high"
api_format = "responses"

[model_providers.deepseek]
name = "deepseek"
base_url = "https://api.mindcraft.com.cn/v1"
wire_api = "responses"
experimental_bearer_token = "placeholder-old-mindcraft-token"

[model_providers.keep]
name = "keep"
base_url = "https://keep.invalid/v1"
wire_api = "responses"

[projects.'d:\\proj']
trust_level = "trusted"

[tui]
notifications = true
`

const KIMI_PROVIDER = {
  name: 'kimi-coding-plan',
  model: 'k3.1-pro',
  url: 'https://api.kimi.com/coding/v1',
  reasoningEffort: 'high',
  apiFormat: 'responses',
  key: 'placeholder-kimi-token',
}

test('config.toml sync projects the active Kimi provider and preserves unrelated sections', () => {
  const dir = makeTempDir()
  const file = path.join(dir, 'config.toml')
  fs.writeFileSync(file, DIRTY_CONFIG, 'utf8')

  const result = syncCodexConfigTomlFromProvider(KIMI_PROVIDER, { configTomlFile: file })
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)

  const written = fs.readFileSync(file, 'utf8')
  assert.match(written, /^model = "k3\.1-pro"$/m)
  assert.match(written, /^model_provider = "kimi-coding-plan"$/m)
  assert.match(written, /^\[model_providers\.(?:"kimi-coding-plan"|kimi-coding-plan)\]$/m)
  assert.match(written, /^\s*base_url = "https:\/\/api\.kimi\.com\/coding\/v1"$/m)
  assert.match(written, /^\s*wire_api = "responses"$/m)
  assert.match(written, /^\s*experimental_bearer_token = "placeholder-kimi-token"$/m)

  // 用户其它 provider 段与 projects/tui 均保留
  assert.match(written, /^\[model_providers\.keep\]$/m)
  assert.match(written, /^\s*base_url = "https:\/\/keep\.invalid\/v1"$/m)
  assert.match(written, /^\[projects\.'d:\\proj'\]$/m)
  assert.match(written, /^trust_level = "trusted"$/m)
  assert.match(written, /^\[tui\]$/m)
  assert.match(written, /^notifications = true$/m)

  // 旧的激活 provider（deepseek/MindCraft）段被替换，避免 CLI model_provider_id 劫持
  assert.doesNotMatch(written, /^\[model_providers\.deepseek\]$/m)
  assert.doesNotMatch(written, /api\.mindcraft\.com\.cn/)
  assert.doesNotMatch(written, /placeholder-old-mindcraft-token/)

  // 重复同步幂等
  const again = syncCodexConfigTomlFromProvider(KIMI_PROVIDER, { configTomlFile: file })
  assert.equal(again.ok, true)
  assert.equal(again.changed, false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('config.toml sync keeps an existing key when the provider key is empty', () => {
  const dir = makeTempDir()
  const file = path.join(dir, 'config.toml')
  const existing = `model_provider = "kimi-coding-plan"

[model_providers."kimi-coding-plan"]
name = "kimi-coding-plan"
base_url = "https://api.kimi.com/coding/v1"
wire_api = "responses"
experimental_bearer_token = "placeholder-existing-kimi-token"
`
  fs.writeFileSync(file, existing, 'utf8')

  const result = syncCodexConfigTomlFromProvider({ ...KIMI_PROVIDER, key: '' }, { configTomlFile: file })
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  const written = fs.readFileSync(file, 'utf8')
  assert.match(written, /experimental_bearer_token = "placeholder-existing-kimi-token"/)
  // 空 key 时绝不写空 token 覆盖已存密钥
  assert.doesNotMatch(written, /experimental_bearer_token = ""/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('config.toml sync falls back to the provider tomlText when key fields are empty', () => {
  const dir = makeTempDir()
  const file = path.join(dir, 'config.toml')
  const result = syncCodexConfigTomlFromProvider({
    ...KIMI_PROVIDER,
    key: '',
    tomlText: `[model_providers."kimi-coding-plan"]\nexperimental_bearer_token = "placeholder-from-provider-toml"\n`,
  }, { configTomlFile: file })
  assert.equal(result.ok, true)
  const written = fs.readFileSync(file, 'utf8')
  assert.match(written, /experimental_bearer_token = "placeholder-from-provider-toml"/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('runtime conf sync mirrors active provider fields without dropping existing settings', () => {
  const current = { sandboxMode: 'workspace-write', runtime: { apiKey: 'placeholder-old', model: 'gpt-old' } }
  const runtimeConf = {
    get(key, fallback) { return Object.prototype.hasOwnProperty.call(current, key) ? current[key] : fallback },
    set(key, value) { current[key] = value },
  }
  const result = syncCodexRuntimeConfFromProvider(KIMI_PROVIDER, { runtimeConf })
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.equal(current.sandboxMode, 'workspace-write')
  assert.deepEqual(current.runtime, {
    apiKey: 'placeholder-kimi-token',
    model: 'k3.1-pro',
    baseURL: 'https://api.kimi.com/coding/v1',
    reasoningEffort: 'high',
    apiFormat: 'responses',
  })
  // 相同内容再次同步不重写
  assert.equal(syncCodexRuntimeConfFromProvider(KIMI_PROVIDER, { runtimeConf }).changed, false)
})

test('provider activation/save syncs the active row (with restored key) into config.toml', async () => {
  const dir = makeTempDir()
  const configFile = path.join(dir, '.codex', 'config.toml')
  fs.mkdirSync(path.dirname(configFile), { recursive: true })
  fs.writeFileSync(configFile, DIRTY_CONFIG, 'utf8')

  let stored = { providers: [], activeIdx: -1 }
  const rowA = {
    id: 'row-a', name: 'MindCraft API', key: 'placeholder-mindcraft-key', url: 'https://api.mindcraft.com.cn/v1',
    model: 'deepseek-flash', reasoningEffort: 'high', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '',
    alternativeModels: ['gpt-6-astra', '', ''],
  }
  const rowB = {
    id: 'row-b', name: 'kimi-coding-plan', key: 'placeholder-kimi-key', url: 'https://api.kimi.com/coding/v1',
    model: 'k3.1-pro', reasoningEffort: 'high', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '',
    alternativeModels: ['kimi-k3', 'kimi-k2.7-code', 'kimi-for-coding'],
  }
  const runtime = { runtime: {} }
  const runtimeConf = {
    get: key => runtime[key],
    set: (key, value) => { runtime[key] = value },
  }
  const handlers = createCodexProviderChannelHandlers({
    readProviders: async () => stored,
    writeProviders: async data => {
      stored = { providers: data.providers.map(p => ({ ...p })), activeIdx: data.activeIdx }
      return true
    },
    syncActiveProviderConfig: provider => {
      syncCodexConfigTomlFromProvider(provider, { configTomlFile: configFile })
      syncCodexRuntimeConfFromProvider(provider, { runtimeConf })
    },
  })

  await handlers.setProviders(null, { providers: [rowA, rowB], activeIdx: 0 })
  assert.match(fs.readFileSync(configFile, 'utf8'), /^model_provider = "MindCraft API"$/m)

  // 激活 Kimi Coding Plan：公开形状 key 为空，主进程按来源行保留 key，并投影到 config.toml
  const publicRows = stored.providers.map(p => ({ ...p, key: '' }))
  await handlers.activateProvider(null, { providers: publicRows, activeIdx: 1 })
  const written = fs.readFileSync(configFile, 'utf8')
  assert.match(written, /^model = "k3\.1-pro"$/m)
  assert.match(written, /^model_provider = "kimi-coding-plan"$/m)
  assert.match(written, /^\s*base_url = "https:\/\/api\.kimi\.com\/coding\/v1"$/m)
  assert.match(written, /^\s*experimental_bearer_token = "placeholder-kimi-key"$/m)
  assert.equal(runtime.runtime.model, 'k3.1-pro')
  assert.equal(runtime.runtime.baseURL, 'https://api.kimi.com/coding/v1')

  // 保存当前激活行（改模型/地址）也会同步
  await handlers.setProviders(null, {
    providers: [
      stored.providers[0],
      { ...stored.providers[1], key: '', model: 'GLM-5.4', url: 'https://api.example.invalid/v1' },
    ],
    activeIdx: 1,
  })
  const saved = fs.readFileSync(configFile, 'utf8')
  assert.match(saved, /^model = "GLM-5\.4"$/m)
  assert.match(saved, /^\s*base_url = "https:\/\/api\.example\.invalid\/v1"$/m)
  assert.match(saved, /^\s*experimental_bearer_token = "placeholder-kimi-key"$/m)
  assert.match(saved, /^\[model_providers\.keep\]$/m)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('managed provider TOML keeps hyphenated model ids verbatim', () => {
  for (const model of ['kimi-k3.1-pro', 'minimax-m4-highspeed', 'GLM-5.4', 'qwen4-max']) {
    const toml = buildManagedProviderToml({ name: 'test', model, url: 'https://x.invalid/v1' })
    assert.match(toml, new RegExp(`^model = "${model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"$`, 'm'))
  }
  assert.equal(typeof mergeManagedProviderToml, 'function')
})

function resolveInstalledCodexExe() {
  if (process.platform !== 'win32') return 'codex'
  const candidates = [
    process.env.MINDCRAFT_CODEX_EXE,
    path.join(
      process.env.APPDATA || '', 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai',
      'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe',
    ),
    path.join(process.env.APPDATA || '', 'npm', 'codex.cmd'),
  ].filter(Boolean)
  return candidates.find(candidate => fs.existsSync(candidate)) || ''
}

const REAL_CODEX_EXE = resolveInstalledCodexExe()

function runMockCodex({ exe, codexHome, cwd, args }) {
  return new Promise(resolve => {
    const env = {
      ...process.env,
      CODEX_HOME: codexHome,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      OPENAI_API_KEY: 'placeholder-cli-key',
      CODEX_API_KEY: 'placeholder-cli-key',
    }
    const useShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)
    const child = useShim
      ? spawn('cmd.exe', ['/c', exe, ...args], { cwd, env, windowsHide: true })
      : spawn(exe, args, { cwd, env, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.on('error', () => resolve({ code: -1 }))
    child.stdout.on('data', chunk => { stdout += chunk.toString() })
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.stdin.on('error', () => {})
    child.stdin.end('say hi only')
    const timer = setTimeout(() => { try { child.kill() } catch (_) {} }, 15000)
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) })
  })
}

test('Codex CLI actually routes to the active provider base_url and preserves kimi-k3.1-pro', { skip: !REAL_CODEX_EXE }, async () => {
  const recorded = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch (_) {}
      recorded.push({
        url: req.url,
        authScheme: String(req.headers.authorization || '').split(' ')[0] || '',
        hasAuth: Boolean(req.headers.authorization),
        model: String(body.model || ''),
      })
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'mock-stop' } }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const root = makeTempDir()
  const homeA = path.join(root, 'home-a')
  const homeB = path.join(root, 'home-b')
  const cwd = path.join(root, 'cwd')
  for (const dir of [homeA, homeB, cwd]) fs.mkdirSync(dir, { recursive: true })
  const activeBase = `http://127.0.0.1:${port}/v1`
  const staleConfig = [
    'model = "deepseek-flash"',
    'model_provider = "deepseek"',
    '',
    '[model_providers.deepseek]',
    'name = "deepseek"',
    `base_url = "http://127.0.0.1:${port}/stale/v1"`,
    'wire_api = "responses"',
    'experimental_bearer_token = "placeholder-stale-key"',
    '',
  ].join('\n')
  fs.writeFileSync(path.join(homeA, 'config.toml'), staleConfig, 'utf8')

  try {
    // 1) 旧参数形态（仅 openai_base_url）：CLI 被 config.toml 里的 custom provider 劫持到 /stale
    await runMockCodex({
      exe: REAL_CODEX_EXE, codexHome: homeA, cwd,
      args: ['exec', '--json', '--config', `openai_base_url="${activeBase}"`, '--model', 'kimi-k3.1-pro', '--skip-git-repo-check', '--sandbox', 'read-only', '-'],
    })
    assert.ok(recorded.some(req => req.url === '/stale/v1/responses'), 'stale config.toml provider should hijack openai_base_url')
    assert.equal(recorded.at(-1).model, 'kimi-k3.1-pro')

    // 2) 本次修复：每轮 provider 覆盖（model_provider + model_providers.<id>）落回激活地址
    recorded.length = 0
    const directConfigArgs = serializeConfigOverrides(buildDirectProviderCodexConfig(activeBase))
      .flatMap(value => ['--config', value])
    await runMockCodex({
      exe: REAL_CODEX_EXE, codexHome: homeA, cwd,
      args: ['exec', '--json', ...directConfigArgs, '--config', `openai_base_url="${activeBase}"`, '--model', 'kimi-k3.1-pro', '--skip-git-repo-check', '--sandbox', 'read-only', '-'],
    })
    assert.ok(recorded.some(req => req.url === '/v1/responses'), 'per-turn provider override must target the active base_url')
    assert.equal(recorded.at(-1).model, 'kimi-k3.1-pro')
    assert.equal(recorded.at(-1).hasAuth, true)
    assert.equal(recorded.at(-1).authScheme, 'Bearer')

    // 3) 激活/自愈后的 config.toml：Kimi Coding Plan 的 k3.1-pro 发到 Kimi 地址
    recorded.length = 0
    syncCodexConfigTomlFromProvider({
      name: 'kimi-coding-plan',
      model: 'k3.1-pro',
      url: activeBase,
      reasoningEffort: 'high',
      apiFormat: 'responses',
      key: 'placeholder-kimi-key',
    }, { configTomlFile: path.join(homeB, 'config.toml') })
    await runMockCodex({
      exe: REAL_CODEX_EXE, codexHome: homeB, cwd,
      args: ['exec', '--json', '--model', 'k3.1-pro', '--skip-git-repo-check', '--sandbox', 'read-only', '-'],
    })
    assert.ok(recorded.every(req => req.url === '/v1/responses'), JSON.stringify(recorded))
    assert.equal(recorded.at(-1).model, 'k3.1-pro')
    assert.equal(recorded.at(-1).hasAuth, true)
  } finally {
    server.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
