'use strict'

// beta.51 Provider 模型归属校验（切 provider 后历史会话模型失效 → "模型不能调用"）
//
// 覆盖三层：
//   1. 共享规则 shared/providerModelGuard（.cjs 主进程 / .mjs 渲染端孪生）的行为；
//   2. 主进程发送链路接线（claudeAgent.js / codexAgent.js）——UI 发送、编排派发、
//      排队重放、汇报推送都经这两个 handler，是权威校验点；
//   3. 渲染端激活对齐（claudeCode/index.vue、codeX/index.vue）——把状态栏 / 模型
//      面板的显示提前对齐到当前 provider，并用同一规则。
//
// 规则：会话记录的模型不在当前 provider 的可用集合里 → 换成当前 provider 的默认档
// 模型（与切 provider 时写给当前会话 / 未发送草稿的默认值同源）；会话在旧 provider
// 上选的档位不跨 provider 保留；对齐静默进行，不追加系统消息。
//
// .vue 按仓库惯例不做 SFC 编译 / 不挂载 DOM：接线用源码契约断言，对齐函数则从
// 源码抽出函数体、注入桩依赖后真实执行。

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { test } = require('node:test')

const root = path.resolve(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n/g, '\n')

const cjsPath = path.join(root, 'packages', 'agent', 'shared', 'providerModelGuard.cjs')
const mjsPath = path.join(root, 'packages', 'agent', 'shared', 'providerModelGuard.mjs')
const guard = require(cjsPath)

// 激活 provider 的运行时形态（tier 表 / 默认 tier / 默认模型）
const GLM = { tierModels: { haiku: 'GLM-5.3-Flash', sonnet: 'GLM-5.3', opus: 'GLM-5.4', fable: 'GLM-5.4' }, selectedTier: 'opus', model: 'GLM-5.4' }

const claudeResolve = (overrides = {}) => guard.resolveClaudeSessionModel({
  requestedTier: '',
  activeTierModels: GLM.tierModels,
  activeSelectedTier: GLM.selectedTier,
  fallbackModel: GLM.model,
  ...overrides,
})

// ── 1. 双模块孪生 ─────────────────────────────────────────────────────────

test('providerModelGuard.mjs is a mechanical twin of the .cjs (only the exports line differs)', () => {
  const cjs = fs.readFileSync(cjsPath, 'utf8').replace(/\r\n/g, '\n')
  const mjs = fs.readFileSync(mjsPath, 'utf8').replace(/\r\n/g, '\n')
  assert.equal(
    mjs,
    cjs.replace('module.exports = {', 'export {'),
    'providerModelGuard.mjs 必须是 .cjs 的机械孪生（仅 exports 行不同）——改一边必须同步另一边',
  )
  assert.equal(cjs.split('module.exports = {').length, 2, '.cjs 必须恰好有一处 module.exports')
})

test('the .mjs twin imports in the renderer runtime and resolves identically', async () => {
  const mjs = await import(pathToFileURL(mjsPath).href)
  for (const key of ['CLAUDE_MODEL_TIERS', 'CODEX_MODEL_SLOT_FALLBACKS', 'buildCodexActiveModelSet', 'resolveClaudeSessionModel', 'resolveCodexSessionModel']) {
    assert.ok(mjs[key], `missing export ${key}`)
    assert.ok(guard[key], `missing cjs export ${key}`)
  }
  const input = { requestedModel: 'k3.1-pro', requestedTier: 'sonnet', activeTierModels: GLM.tierModels, activeSelectedTier: 'sonnet', fallbackModel: 'GLM-5.3' }
  assert.deepEqual({ ...mjs.resolveClaudeSessionModel(input) }, { ...guard.resolveClaudeSessionModel(input) })
})

// ── 2. Claude 规则 ────────────────────────────────────────────────────────

test('claude: model owned by the active provider is kept and gets its tier filled in', () => {
  assert.deepEqual(claudeResolve({ requestedModel: 'GLM-5.3', requestedTier: 'sonnet' }), { model: 'GLM-5.3', tier: 'sonnet', remapped: false })
  assert.deepEqual(claudeResolve({ requestedModel: ' GLM-5.3-Flash ', requestedTier: '' }), { model: 'GLM-5.3-Flash', tier: 'haiku', remapped: false })
})

test('claude: a stale model is remapped to the provider default tier model', () => {
  // 会话原 tier 是 sonnet：不保留，换成当前 provider 默认档（opus）的模型
  assert.deepEqual(claudeResolve({ requestedModel: 'k3.1', requestedTier: 'sonnet' }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'k3.1' })
  // 没记 tier / 记了别的 tier / 哪个 provider 都不认识的模型：结果都一样
  assert.deepEqual(claudeResolve({ requestedModel: 'k3.1-pro', requestedTier: '' }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'k3.1-pro' })
  assert.deepEqual(claudeResolve({ requestedModel: 'k3.1-pro', requestedTier: 'haiku' }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'k3.1-pro' })
  assert.deepEqual(claudeResolve({ requestedModel: 'totally-unknown' }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'totally-unknown' })
})

test('claude: the remap target follows the provider default tier, not the session tier', () => {
  // provider 默认档是 sonnet：原本 opus 档的会话降到 sonnet
  assert.deepEqual(
    claudeResolve({ requestedModel: 'k3.1-pro', requestedTier: 'opus', activeSelectedTier: 'sonnet', fallbackModel: 'GLM-5.3' }),
    { model: 'GLM-5.3', tier: 'sonnet', remapped: true, previousModel: 'k3.1-pro' },
  )
  // 会话 tier 与默认档相同：结果相同
  assert.deepEqual(claudeResolve({ requestedModel: 'k3.1-pro', requestedTier: 'opus' }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'k3.1-pro' })
})

test('claude: the default model resolves in the provider defaults order (selected tier model → default model → first configured tier)', () => {
  const partialTiers = { sonnet: '', opus: 'GLM-5.4' }
  // 默认 tier 未配置模型：取默认模型（claudeGetModel）
  assert.deepEqual(
    claudeResolve({ requestedModel: 'k3.1', activeSelectedTier: 'sonnet', activeTierModels: partialTiers, fallbackModel: 'GLM-5.4' }),
    { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'k3.1' },
  )
  // 默认模型也没有：退到第一个已配置的档
  assert.deepEqual(
    claudeResolve({ requestedModel: 'k3.1', activeSelectedTier: 'sonnet', activeTierModels: partialTiers, fallbackModel: '' }),
    { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'k3.1' },
  )
  // 默认模型是 legacy 具体模型（不在任何 tier 槽）：仍用它，tier 记默认 tier
  assert.deepEqual(
    claudeResolve({ requestedModel: 'k3.1', activeSelectedTier: 'sonnet', activeTierModels: { opus: 'GLM-5.4' }, fallbackModel: 'glm-legacy' }),
    { model: 'glm-legacy', tier: 'sonnet', remapped: true, previousModel: 'k3.1' },
  )
})

test('claude: nothing is invented when the active provider has no tier models', () => {
  assert.deepEqual(claudeResolve({ requestedModel: 'k3.1-pro', requestedTier: 'opus', activeTierModels: {}, fallbackModel: '' }), { model: 'k3.1-pro', tier: 'opus', remapped: false })
  assert.deepEqual(claudeResolve({ requestedModel: '', activeTierModels: {}, fallbackModel: 'legacy-model' }), { model: 'legacy-model', tier: '', remapped: false })
})

test('claude: models declared by the active channel (default model + other models) are accepted', () => {
  // 渠道“默认模型 + 其他模型”里的模型即使没出现在 tier 表里也必须保留
  assert.deepEqual(claudeResolve({ requestedModel: 'other-model', activeModel: 'GLM-5.4', activeModels: ['GLM-5.4', 'other-model'] }), {
    model: 'other-model', tier: '', remapped: false,
  })
  assert.deepEqual(claudeResolve({
    requestedModel: 'Other-Model',
    requestedTier: 'sonnet',
    activeTierModels: {},
    activeSelectedTier: '',
    fallbackModel: 'default-model',
    activeModel: 'default-model',
    activeModels: ['default-model', 'Other-Model'],
  }), { model: 'Other-Model', tier: 'sonnet', remapped: false })
  // 默认模型本身也在合法集合里（不再被静默当作失效模型重映射）
  assert.deepEqual(claudeResolve({ requestedModel: 'GLM-5.4' }), { model: 'GLM-5.4', tier: 'opus', remapped: false })
  // 渠道只声明了默认模型 + 其他模型、没有 tier 表时：合法模型保留，未知模型仍回默认模型
  assert.deepEqual(claudeResolve({
    requestedModel: 'other-model',
    activeTierModels: {},
    activeSelectedTier: '',
    fallbackModel: '',
    activeModel: 'default-model',
    activeModels: ['default-model', 'other-model'],
  }), { model: 'other-model', tier: '', remapped: false })
  assert.deepEqual(claudeResolve({
    requestedModel: 'stale-model',
    activeTierModels: {},
    activeSelectedTier: '',
    fallbackModel: '',
    activeModel: 'default-model',
    activeModels: ['default-model', 'other-model'],
  }), { model: 'default-model', tier: '', remapped: true, previousModel: 'stale-model' })
  // tier 别名仍按别名规则解析，不会被同名声明模型吞掉
  assert.deepEqual(claudeResolve({ requestedModel: 'sonnet', activeModel: 'default-model', activeModels: ['default-model', 'sonnet'] }), { model: 'GLM-5.3', tier: 'sonnet', remapped: false })
})

test('claude: fable tier is a first-class slot and legacy reasoning is never returned as a model', () => {
  assert.deepEqual(claudeResolve({ requestedModel: 'fable-model', requestedTier: 'fable', activeTierModels: { haiku: 'h', fable: 'fable-model' } }), { model: 'fable-model', tier: 'fable', remapped: false })
  assert.deepEqual(claudeResolve({ requestedModel: 'reasoning', requestedTier: 'reasoning', activeTierModels: { opus: 'GLM-5.4' } }), { model: 'GLM-5.4', tier: 'opus', remapped: false })
  assert.deepEqual(claudeResolve({ requestedModel: 'stale', requestedTier: 'reasoning', activeTierModels: { opus: 'GLM-5.4' } }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'stale' })
})

test('claude: empty requests and tier aliases resolve without remapping', () => {
  // 没记模型：一律默认档（会话记的 tier 不参与，与 getClaudeTabModel 的回落一致）
  assert.deepEqual(claudeResolve({ requestedModel: '', requestedTier: '' }), { model: 'GLM-5.4', tier: 'opus', remapped: false })
  assert.deepEqual(claudeResolve({ requestedModel: '', requestedTier: 'sonnet', activeSelectedTier: 'opus' }), { model: 'GLM-5.4', tier: 'opus', remapped: false })
  // tier 别名（历史数据里 model 存 tier 名）：别名档已配置则取别名档的模型
  assert.deepEqual(claudeResolve({ requestedModel: 'sonnet' }), { model: 'GLM-5.3', tier: 'sonnet', remapped: false })
  // 别名档未配置：默认档
  assert.deepEqual(claudeResolve({ requestedModel: 'reasoning', activeTierModels: { opus: 'GLM-5.4' } }), { model: 'GLM-5.4', tier: 'opus', remapped: false })
})

// ── 3. CodeX 规则 ─────────────────────────────────────────────────────────

const importModelSlots = () => import(pathToFileURL(path.join(root, 'packages', 'agent', 'src', 'components', 'codeX', 'utils', 'modelSlots.mjs')).href)

test('codex: active model set mirrors the model picker slots including dedupe order', async () => {
  const { buildCodexModelSlots } = await importModelSlots()
  const configs = [
    { providers: [{ model: 'A', alternativeModels: [] }], activeIdx: 0 },
    { providers: [{ model: 'A', alternativeModels: ['B', 'C'] }], activeIdx: 0 },
    // 备选 i 与主模型重复：选择器去重（不再用兜底槽位补位）
    { providers: [{ model: 'A', alternativeModels: ['A', 'X'] }], activeIdx: 0 },
    { providers: [{ model: 'A', alternativeModels: ['B', 'B', 'C'] }], activeIdx: 0 },
    { providers: [{ model: ' ', alternativeModels: ['B'] }, { model: 'Z' }], activeIdx: 0 },
    { providers: [{ model: 'Z' }, { model: 'A', alternativeModels: ['gpt-5.6-terra', ''] }], activeIdx: 1 },
  ]
  for (const storedProviders of configs) {
    const { items } = buildCodexModelSlots({ storedProviders, runtimeModel: '', sessionModel: '' })
    const active = storedProviders.providers[storedProviders.activeIdx]
    // 主进程 guard 仍把内置兜底视为已知候选（兼容旧会话）；选择器只列 provider 声明的模型。
    const guardKnown = guard.buildCodexActiveModelSet({
      activeModel: active?.model || '',
      alternativeModels: active?.alternativeModels || [],
    })
    for (const item of items) {
      assert.ok(guardKnown.includes(item.id), `picker candidate ${item.id} must stay known to the guard`)
    }
    const declared = [active?.model, ...(active?.alternativeModels || [])]
      .map(v => String(v || '').trim())
      .filter(Boolean)
    const uniqueDeclared = [...new Set(declared)]
    assert.deepEqual(
      items.map(item => item.id),
      uniqueDeclared.filter(id => items.some(item => item.id === id)).slice(0, uniqueDeclared.length),
      `picker items failed for ${JSON.stringify(storedProviders)}`,
    )
    if (!uniqueDeclared.some(id => guard.CODEX_MODEL_SLOT_FALLBACKS.includes(id))) {
      assert.ok(items.every(item => !guard.CODEX_MODEL_SLOT_FALLBACKS.includes(item.id)),
        'picker must not pad with built-in fallback models')
    }
  }
})

test('codex: fallback slot constants have a single source in the shared module', async () => {
  const { CODEX_MODEL_SLOT_FALLBACKS } = await importModelSlots()
  assert.deepEqual([...CODEX_MODEL_SLOT_FALLBACKS], [...guard.CODEX_MODEL_SLOT_FALLBACKS])
  assert.match(read('packages', 'agent', 'src', 'components', 'codeX', 'utils', 'modelSlots.mjs'), /from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/providerModelGuard\.mjs'/)
})

test('codex: stale model falls back to the active provider main model', () => {
  const base = { activeModel: 'gpt-5.6-terra', alternativeModels: ['gpt-5.6-sol'], runtimeModel: 'gpt-5.6-terra' }
  assert.deepEqual(guard.resolveCodexSessionModel({ ...base, requestedModel: 'gpt-5.6-terra' }), { model: 'gpt-5.6-terra', remapped: false })
  assert.deepEqual(guard.resolveCodexSessionModel({ ...base, requestedModel: 'gpt-5.6-sol' }), { model: 'gpt-5.6-sol', remapped: false })
  // 兜底槽位也是选择器候选：不改写
  assert.deepEqual(guard.resolveCodexSessionModel({ ...base, requestedModel: 'gpt-5.6-luna' }), { model: 'gpt-5.6-luna', remapped: false })
  assert.deepEqual(guard.resolveCodexSessionModel({ ...base, requestedModel: 'gpt-5.2-codex' }), { model: 'gpt-5.6-terra', remapped: true, previousModel: 'gpt-5.2-codex' })
})

test('codex: Kimi k3.1-pro stays verbatim on its own channel and remaps on a channel that does not declare it', () => {
  // Kimi Coding Plan 激活：k3.1-pro 是主模型，原样发送（绝不把带连字符/前缀的 id 截断或改名）
  const kimi = { activeModel: 'k3.1-pro', alternativeModels: ['kimi-k3', 'kimi-k2.7-code', 'kimi-for-coding'], runtimeModel: 'k3.1-pro' }
  assert.deepEqual(guard.resolveCodexSessionModel({ ...kimi, requestedModel: 'k3.1-pro' }), { model: 'k3.1-pro', remapped: false })
  // 切到 MindCraft API（主模型 deepseek-flash，备选 gpt-6-astra）：旧会话 k3.1-pro 不在候选集，回落主模型
  const mindcraft = { activeModel: 'deepseek-flash', alternativeModels: ['gpt-6-astra', '', ''], runtimeModel: 'deepseek-flash' }
  assert.deepEqual(guard.resolveCodexSessionModel({ ...mindcraft, requestedModel: 'k3.1-pro' }), { model: 'deepseek-flash', remapped: true, previousModel: 'k3.1-pro' })
  // 若 MindCraft 渠道显式声明了 kimi-k3.1-pro，它也是合法候选
  const mindcraftKimi = { activeModel: 'deepseek-flash', alternativeModels: ['kimi-k3.1-pro'], runtimeModel: 'deepseek-flash' }
  assert.deepEqual(guard.resolveCodexSessionModel({ ...mindcraftKimi, requestedModel: 'kimi-k3.1-pro' }), { model: 'kimi-k3.1-pro', remapped: false })
  // 其它带前缀/连字符/大小写模型同样原样透传
  for (const model of ['kimi-k3.1-pro', 'minimax-m4-highspeed', 'GLM-5.4', 'qwen4-max']) {
    assert.deepEqual(
      guard.resolveCodexSessionModel({ requestedModel: model, activeModel: model, alternativeModels: [], runtimeModel: model }),
      { model, remapped: false },
    )
  }
})

test('codex: without an active provider model nothing is judged or rewritten', () => {
  assert.deepEqual(guard.resolveCodexSessionModel({ requestedModel: 'gpt-5.2-codex', activeModel: '', runtimeModel: 'gpt-5.6-terra' }), { model: 'gpt-5.2-codex', remapped: false })
  assert.deepEqual(guard.resolveCodexSessionModel({ requestedModel: '', activeModel: '', runtimeModel: 'gpt-5.6-terra' }), { model: 'gpt-5.6-terra', remapped: false })
  assert.deepEqual(guard.resolveCodexSessionModel({ requestedModel: '', activeModel: 'A', runtimeModel: '' }), { model: 'A', remapped: false })
})

// ── 4. 主进程发送链路接线 ─────────────────────────────────────────────────

function extractHandler(source, signature) {
  const start = source.indexOf(signature)
  assert.ok(start >= 0, `${signature} not found`)
  const next = source.indexOf('\n  async function ', start + 1)
  return source.slice(start, next > 0 ? next : undefined)
}

test('claudeAgent: handleClaudeAgentQuery resolves the model through the guard before recording session meta', () => {
  const source = read('packages', 'agent', 'electron', 'claudeAgent.js')
  assert.match(source, /require\('\.\.\/shared\/providerModelGuard\.cjs'\)/)

  const handler = extractHandler(source, 'async function handleClaudeAgentQuery(')
  const guardCall = handler.indexOf('resolveClaudeSessionModel({')
  const metaRecord = handler.indexOf('pendingSessionMetaByChatKey.set(chatKey')
  assert.ok(guardCall >= 0, 'handleClaudeAgentQuery must call resolveClaudeSessionModel')
  assert.ok(metaRecord > guardCall, 'the guard must run before the session meta is recorded')

  const guardBlock = handler.slice(guardCall, metaRecord)
  assert.match(guardBlock, /requestedModel: modelOverride \|\| sessionMeta\.model \|\| runtime\.model,/)
  assert.match(guardBlock, /requestedTier: modelTierOverride \|\| sessionMeta\.modelTier \|\| '',/)
  assert.match(guardBlock, /activeTierModels: runtime\.tierModels,/)
  assert.match(guardBlock, /activeSelectedTier: runtime\.selectedTier,/)
  assert.match(guardBlock, /fallbackModel: runtime\.model,/)
  assert.match(guardBlock, /activeModel: runtime\.model,/)
  assert.match(guardBlock, /activeModels: runtime\.models,/)
  // 默认档规则不需要 provider 列表（不做 tier 推断）
  assert.doesNotMatch(guardBlock, /providers/)
  assert.match(guardBlock, /model: resolvedModel\.model,/)
  assert.match(guardBlock, /modelTier: resolvedModel\.tier,/)
  // 会话记录不再被直接当作请求模型（旧写法已删除）
  assert.doesNotMatch(guardBlock, /normalizeClaudeSessionMeta\(\{\s*\n\s*model: modelOverride/)
  // 改写留痕（只记模型名，不记凭据 / 端点）
  const afterRecord = handler.slice(metaRecord)
  assert.match(afterRecord, /logRunLifecycleEvent\('claude:model-remapped'/)
  const logBlock = afterRecord.slice(0, afterRecord.indexOf('})', afterRecord.indexOf('logRunLifecycleEvent')) + 2)
  assert.doesNotMatch(logBlock, /apiKey|baseURL/)
})

test('codexAgent: handleCodexAgentQuery resolves the model through the guard with the active provider slots', () => {
  const source = read('packages', 'agent', 'electron', 'codexAgent.js')
  assert.match(source, /require\('\.\.\/shared\/providerModelGuard\.cjs'\)/)
  assert.match(source, /require\('\.\/agentRunLifecycleLog'\)/)

  const handler = extractHandler(source, 'async function handleCodexAgentQuery(')
  assert.match(handler, /const \{ runtime, modelSlots, activeProvider \} = await readCodexRequestRuntimeWithModelSlots\(\)/)
  assert.match(handler, /if \(activeProvider\) syncCodexProviderConfig\(activeProvider\)/)
  assert.match(handler, /resolveCodexSessionModel\(\{[\s\S]*?requestedModel: modelOverride,[\s\S]*?activeModel: modelSlots\?\.model \|\| '',[\s\S]*?alternativeModels: modelSlots\?\.alternativeModels \|\| \[\],[\s\S]*?runtimeModel: runtime\.model \|\| '',[\s\S]*?\}\)/)
  assert.match(handler, /const model = resolvedModel\.model/)
  assert.match(handler, /logRunLifecycleEvent\('codex:model-remapped'/)
  // 直连 responses 时显式覆盖 model_provider + base_url，避免 ~/.codex/config.toml 的旧 provider 劫持上游
  assert.match(handler, /directCodexConfig = buildDirectProviderCodexConfig\(effectiveBaseUrl\)/)
  assert.match(handler, /const codexConfig = buildCodexModelConfig\(\r?\n\s*proxyCodexConfig \|\| directCodexConfig \|\| \{\},\r?\n\s*contextWindow,\r?\n\s*autoCompactWindow,\r?\n\s*\)/)
  const modelConfigStart = source.indexOf('function buildCodexModelConfig(')
  const modelConfigEnd = source.indexOf('\nfunction readConfiguredCodexAutoCompactWindow', modelConfigStart)
  assert.ok(modelConfigStart >= 0 && modelConfigEnd > modelConfigStart)
  assert.match(source.slice(modelConfigStart, modelConfigEnd), /\.\.\.\(baseConfig \|\| \{\}\)/,
    'provider overrides must survive context-window and auto-compaction config merging')
  assert.match(source, /buildDirectProviderCodexConfig,/)
  // 旧直通写法必须消失
  assert.doesNotMatch(handler, /modelOverride\?\.trim\(\) \|\| runtime\.model/)

  const readerStart = source.indexOf('async function readCodexRequestRuntimeWithModelSlots(')
  const wrapperStart = source.indexOf('async function readCodexRuntimeConfigForRequest(')
  assert.ok(readerStart >= 0 && wrapperStart > readerStart)
  const reader = source.slice(readerStart, wrapperStart)
  // modelSlots 来自激活 provider 行（与 getActiveCodexProviderRuntimeFromRows 同一判定）
  assert.match(reader, /rows\.find\(provider => provider\?\.isActive\)/)
  assert.match(reader, /model: String\(activeProviderRuntime\.model \|\| ''\)\.trim\(\)/)
  assert.match(reader, /alternativeModels: Array\.isArray\(activeProvider\.config\?\.alternativeModels\)/)
  // 无激活 provider / DB 不可用 → null（调用方视为无从判断）；runtime 形状不变
  assert.match(reader, /: null\n/)
  assert.match(reader, /return \{ runtime: fallbackRuntime, modelSlots: null, activeProvider: null \}/)
  assert.match(reader, /mergeCodexRequestRuntime\(fallbackRuntime, activeProviderRuntime\), modelSlots, activeProvider/)
  assert.match(source.slice(wrapperStart, wrapperStart + 160), /return \(await readCodexRequestRuntimeWithModelSlots\(\)\)\.runtime/)
})

test('provider activation keeps only the active chat and unsent drafts in sync (stale history is left for the guard)', () => {
  // 既有设计（4a0e21c / 634bc76）不变：切 provider 不改写历史会话，由上面的校验兜底。
  // Claude Code 也已切到共用壳：激活后由壳对未锁定的会话按 applyCliAgentDefaultSelections 同步默认模型/档位。
  const claudeWrapper = read('packages', 'agent', 'src', 'components', 'claudeCode', 'index.vue')
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  const shellSource = read('packages', 'agent', 'src', 'components', 'agentCommon', 'components', 'CliAgentPanelShell.vue')
  const handlerStart = shellSource.indexOf('async function handleProviderActivated()')
  const handlerEnd = shellSource.indexOf('\nfunction onMindCraftProviderActivated', handlerStart)
  const handler = shellSource.slice(handlerStart, handlerEnd)
  assert.match(handler, /applyCliAgentDefaultSelections\(chat, \{/)
  assert.match(handler, /locked: runtime\.isTurnLocked\(chat\)/)
  assert.match(handler, /sessionModel: Boolean\(profile\.capabilities\.sessionModel\)/)
})

test('the model remap notice is gone: silent alignment on both panels, no locale key left', () => {
  for (const locale of ['zh-CN', 'en']) {
    assert.equal(JSON.parse(read('src', 'locales', `${locale}.json`)).agent.modelRemappedToProvider, undefined)
  }
  for (const [source, name] of [
    [read('packages', 'agent', 'src', 'components', 'claudeCode', 'utils', 'claudePanelRuntime.mjs'), 'alignChatModelToActiveProvider'],
    [read('packages', 'agent', 'src', 'components', 'codeX', 'utils', 'codexPanelRuntime.mjs'), 'alignCodexTabModelToActiveProvider'],
  ]) {
    const body = extractAsyncFunction(source, name)
    assert.doesNotMatch(body, /messages\.push|pushTabMessage|modelRemappedToProvider/, `${name} must stay silent`)
    assert.doesNotMatch(source, /modelRemappedToProvider/)
  }
})

// ── 5. 渲染端激活对齐 ─────────────────────────────────────────────────────

function extractAsyncFunction(source, name) {
  const start = source.indexOf(`async function ${name}(`)
  assert.ok(start >= 0, `${name}() not found`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`unbalanced braces in ${name}()`)
}

function extractNamedFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `${name}() not found`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`unbalanced braces in ${name}()`)
}

function loadExtracted(functionText, deps) {
  const names = Object.keys(deps)
  const factory = new Function(...names, `"use strict"; return (${functionText})`)
  return factory(...names.map(name => deps[name]))
}

function createHub() {
  const calls = []
  return { calls, spy: name => (...args) => { calls.push([name, ...args]) }, names: () => calls.map(c => c[0]) }
}

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

// 把 api 的每个方法包一层调用记录（IPC 调用次数断言用）
function recordedApi(hub, impls) {
  const api = {}
  for (const [name, impl] of Object.entries(impls)) {
    api[name] = (...args) => { hub.calls.push([name]); return impl(...args) }
  }
  return api
}

const normalizeClaudeModelTier = value => {
  const tier = String(value || '').trim().toLowerCase()
  return ['haiku', 'sonnet', 'opus', 'fable'].includes(tier) ? tier : ''
}

const claudeSource = read('packages', 'agent', 'src', 'components', 'claudeCode', 'utils', 'claudePanelRuntime.mjs')
const claudeAdaptersSource = read('packages', 'agent', 'src', 'components', 'claudeCode', 'shellAdapters.mjs')

function createClaudeHarness(chat, apiImpls) {
  const hub = createHub()
  const activeTab = { value: chat }
  const projects = { value: [{ id: 'p1', cwd: 'D:/proj', chats: [chat] }] }
  const deps = {
    window: { electronAPI: recordedApi(hub, {
      claudeGetTierModels: async () => GLM.tierModels,
      claudeGetSelectedTier: async () => GLM.selectedTier,
      claudeGetModel: async () => GLM.model,
      claudeGetPublicProviders: async () => ({
        providers: [{
          model: GLM.model,
          models: [GLM.model, GLM.tierModels.haiku, GLM.tierModels.sonnet, GLM.tierModels.opus, 'extra-model'],
          tierModels: GLM.tierModels,
          selectedTier: GLM.selectedTier,
        }],
        activeIdx: 0,
      }),
      ...apiImpls,
    }) },
    resolveClaudeSessionModel: guard.resolveClaudeSessionModel,
    getActiveClaudePublicProvider: loadExtracted(extractNamedFunction(claudeSource, 'getActiveClaudePublicProvider'), {}),
    collectClaudeProviderModelIds: loadExtracted(extractNamedFunction(claudeSource, 'collectClaudeProviderModelIds'), {
      TIERS: ['haiku', 'sonnet', 'opus', 'fable'],
    }),
    normalizeClaudeModelTier,
    getActiveTab: () => activeTab.value,
    findProjectForChat: target => projects.value.find(p => p.chats.includes(target)) || null,
    activeTab,
    projects,
    persistClaudeTabMeta: hub.spy('persistClaudeTabMeta'),
    claudeModelState: { model: 'stale-display', effort: 'medium', tier: 'sonnet' },
    claudeRuntime: { lastAlignedModel: '' },
    saveHistoryNow: hub.spy('saveHistory'),
  }
  const align = loadExtracted(extractAsyncFunction(claudeSource, 'alignChatModelToActiveProvider'), deps)
  return { align, hub, deps }
}

const claudeChat = (overrides = {}) => ({
  id: 'c1',
  cliSessionId: 'cli-1',
  filePath: 'D:/proj/cli-1.jsonl',
  model: 'k3.1-pro',
  modelTier: null,
  thinking: false,
  messages: [],
  ...overrides,
})

test('claudeCode: activating a chat is wired to the alignment (same activation hook as metrics refresh)', () => {
  assert.match(claudeSource, /import \{ resolveClaudeSessionModel \} from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/providerModelGuard\.mjs'/)
  assert.match(claudeAdaptersSource, /refreshMetricsForChat\(tab, 'switch-chat'\)/)
  assert.match(claudeAdaptersSource, /void alignChatModelToActiveProvider\(tab\)/)
})

test('claudeCode: a stale model is silently aligned to the provider default tier and persisted once', async () => {
  const chat = claudeChat()
  // provider 默认档是 sonnet：会话换到默认档，而不是按旧 provider 的 opus 档映射
  const { align, hub, deps } = createClaudeHarness(chat, { claudeGetSelectedTier: async () => 'sonnet', claudeGetModel: async () => 'GLM-5.3' })
  await align(chat)

  assert.equal(chat.model, 'GLM-5.3')
  assert.equal(chat.modelTier, 'sonnet')
  assert.deepEqual(hub.names(), ['claudeGetTierModels', 'claudeGetSelectedTier', 'claudeGetModel', 'claudeGetPublicProviders', 'persistClaudeTabMeta', 'saveHistory'])
  assert.equal(hub.calls.find(c => c[0] === 'persistClaudeTabMeta')[1], chat, 'meta is written back for the chat')
  assert.equal(deps.claudeModelState.model, 'GLM-5.3')
  assert.equal(deps.claudeRuntime.lastAlignedModel, 'GLM-5.3')
  assert.deepEqual(chat.messages, [], 'alignment is silent: no system message is appended')

  // 再次激活：模型已属于当前 provider，不再改写
  hub.calls.length = 0
  await align(chat)
  assert.equal(chat.model, 'GLM-5.3')
  assert.deepEqual(hub.names(), ['claudeGetTierModels', 'claudeGetSelectedTier', 'claudeGetModel', 'claudeGetPublicProviders'])
})

test('claudeCode: a recorded session tier is replaced by the provider default tier without any provider list fetch', async () => {
  const chat = claudeChat({ model: 'k3.1', modelTier: 'sonnet' })
  const { align, hub } = createClaudeHarness(chat, {
    claudeGetProviders: async () => { throw new Error('the default tier rule must not fetch the provider list') },
  })
  await align(chat)
  assert.equal(chat.model, 'GLM-5.4')
  assert.equal(chat.modelTier, 'opus')
  assert.ok(!hub.names().includes('claudeGetProviders'))
  assert.deepEqual(chat.messages, [])
})

test('claudeCode: drafts, empty models and models already owned by the provider are left alone', async () => {
  const draft = claudeChat({ cliSessionId: null, filePath: '' })
  const draftRun = createClaudeHarness(draft)
  await draftRun.align(draft)
  assert.equal(draft.model, 'k3.1-pro')
  assert.deepEqual(draftRun.hub.names(), [], 'drafts never trigger IPC (provider activation handles them)')

  const empty = claudeChat({ model: null })
  const emptyRun = createClaudeHarness(empty)
  await emptyRun.align(empty)
  assert.deepEqual(emptyRun.hub.names(), [])

  const fresh = claudeChat({ model: 'GLM-5.3', modelTier: 'sonnet' })
  const freshRun = createClaudeHarness(fresh)
  await freshRun.align(fresh)
  assert.equal(fresh.model, 'GLM-5.3')
  assert.equal(fresh.modelTier, 'sonnet', 'a model still owned by the provider keeps its session tier')
  assert.deepEqual(fresh.messages, [])
  assert.deepEqual(freshRun.hub.names(), ['claudeGetTierModels', 'claudeGetSelectedTier', 'claudeGetModel', 'claudeGetPublicProviders'])
  assert.equal(freshRun.deps.claudeModelState.model, 'stale-display')
})

test('claudeCode: tier-mapped channel models are kept by alignment; non-tier extras fall back to the main tier model', async () => {
  for (const model of ['GLM-5.3', 'GLM-5.3-Flash', 'GLM-5.4']) {
    const chat = claudeChat({ model, modelTier: null })
    const { align, hub } = createClaudeHarness(chat)
    await align(chat)
    assert.equal(chat.model, model, `${model} is mapped by a channel tier slot and must not be remapped`)
    assert.deepEqual(chat.messages, [])
    assert.ok(!hub.names().includes('persistClaudeTabMeta'))
    assert.ok(!hub.names().includes('saveHistory'))
  }
  const extra = claudeChat({ model: 'extra-model', modelTier: null })
  const extraRun = createClaudeHarness(extra)
  await extraRun.align(extra)
  assert.equal(extra.model, 'GLM-5.4')
  assert.equal(extra.modelTier, 'opus')
})

test('claudeCode: public provider shape exposes tier-mapped models consistently with claudeGetTierModels', async () => {
  const { claudePanelProfile } = await import(pathToFileURL(path.join(root, 'packages', 'agent', 'src', 'components', 'claudeCode', 'panelProfile.mjs')).href)
  const runtime = await import(pathToFileURL(path.join(root, 'packages', 'agent', 'src', 'components', 'claudeCode', 'utils', 'claudePanelRuntime.mjs')).href)
  const activeProvider = {
    model: 'default-model',
    models: ['default-model', 'other-model', 'GLM-5.3', 'GLM-5.4'],
    tierModels: { haiku: '', sonnet: 'GLM-5.3', opus: 'GLM-5.4', fable: '' },
    selectedTier: 'opus',
  }
  assert.deepEqual(runtime.collectClaudeProviderModelIds(activeProvider), ['GLM-5.3', 'GLM-5.4'])
  const defaults = await runtime.loadClaudeModelDefaults(async (name) => ({
    getApiConfig: { hasApiKey: true, providerId: 'p1', baseUrl: 'https://api.example.invalid' },
    getModel: 'default-model',
    getEffortLevel: 'medium',
    getSelectedTier: 'opus',
    getTierModels: { haiku: '', sonnet: 'GLM-5.3', opus: 'GLM-5.4', fable: '' },
    getPermissionPolicy: 'ask',
    getThinkingEnabled: true,
    getPublicProviders: { providers: [activeProvider], activeIdx: 0 },
  }[name]))
  assert.deepEqual(defaults.models, ['GLM-5.3', 'GLM-5.4'])
  assert.equal(defaults.selectedTier, 'opus')
  const options = runtime.getClaudeModelOptionsRuntime({ tab: { model: 'other-model' } })
  assert.deepEqual(options.options.map(option => option.id), ['GLM-5.3', 'GLM-5.4'])
  assert.equal(options.currentValue, 'other-model')
  assert.equal(typeof claudePanelProfile.onModelChange, 'function')
})

test('claudeCode: nothing is touched while the chat is running', async () => {
  const chat = claudeChat({ thinking: true })
  const { align, hub } = createClaudeHarness(chat)
  await align(chat)
  assert.equal(chat.model, 'k3.1-pro')
  assert.deepEqual(chat.messages, [])
  assert.ok(!hub.names().includes('persistClaudeTabMeta'))
  assert.ok(!hub.names().includes('saveHistory'))
})

test('claudeCode: nothing is touched when the user already switched away or the model changed meanwhile', async () => {
  const gate = deferred()
  const chat = claudeChat()
  const { align, deps, hub } = createClaudeHarness(chat, { claudeGetTierModels: () => gate.promise })
  const pending = align(chat)
  deps.activeTab.value = { id: 'other' }
  gate.resolve(GLM.tierModels)
  await pending
  assert.equal(chat.model, 'k3.1-pro')
  assert.deepEqual(chat.messages, [])
  assert.ok(!hub.names().includes('saveHistory'))

  const gate2 = deferred()
  const chat2 = claudeChat()
  const run2 = createClaudeHarness(chat2, { claudeGetTierModels: () => gate2.promise })
  const pending2 = run2.align(chat2)
  chat2.model = 'GLM-5.3-Flash'
  gate2.resolve(GLM.tierModels)
  await pending2
  assert.equal(chat2.model, 'GLM-5.3-Flash')
  assert.deepEqual(chat2.messages, [])
})

test('claudeCode: an IPC failure never rejects the activation hook or rewrites the chat', async () => {
  const chat = claudeChat()
  const { align } = createClaudeHarness(chat, { claudeGetTierModels: async () => { throw new Error('ipc down') } })
  await assert.doesNotReject(align(chat))
  assert.equal(chat.model, 'k3.1-pro')
  assert.deepEqual(chat.messages, [])
})

const codexSource = read('packages', 'agent', 'src', 'components', 'codeX', 'utils', 'codexPanelRuntime.mjs')
const CODEX_PROVIDER = { model: 'gpt-5.6-terra', alternativeModels: ['gpt-5.6-sol'] }

function createCodexHarness(tab, apiImpls) {
  const hub = createHub()
  const deps = {
    window: { electronAPI: recordedApi(hub, {
      codexGetProviders: async () => ({ providers: [CODEX_PROVIDER], activeIdx: 0 }),
      codexGetModel: async () => 'gpt-5.6-terra',
      ...apiImpls,
    }) },
    resolveCodexSessionModel: guard.resolveCodexSessionModel,
    activeTab: { value: tab },
    getActiveTab: () => deps.activeTab.value,
    saveHistoryNow: hub.spy('saveHistory'),
  }
  const align = loadExtracted(extractAsyncFunction(codexSource, 'alignCodexTabModelToActiveProvider'), deps)
  return { align, hub, deps }
}

const codexTab = (overrides = {}) => ({
  id: 't1',
  cliSessionId: 'cx-1',
  filePath: 'D:/proj/rollout-1.jsonl',
  model: 'gpt-5.2-codex',
  metrics: {},
  thinking: false,
  messages: [],
  ...overrides,
})

test('codeX: activating a tab is wired to the alignment', () => {
  assert.match(codexSource, /import \{ resolveCodexSessionModel \} from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/providerModelGuard\.mjs'/)
  const adapters = read('packages', 'agent', 'src', 'components', 'codeX', 'shellAdapters.mjs')
  assert.match(adapters, /import \{[\s\S]*?alignCodexTabModelToActiveProvider[\s\S]*?\} from '\.\/utils\/codexPanelRuntime\.mjs'/)
  const watchStart = adapters.indexOf("watch(\n      () => activeId.value || '',")
  assert.ok(watchStart >= 0, 'shell tabs activeId watch not found')
  const watchBlock = adapters.slice(watchStart, adapters.indexOf('{ immediate: true }', watchStart))
  assert.match(watchBlock, /void alignCodexTabModelToActiveProvider\(tab\)/)
})

test('codeX: a stale model is silently aligned to the active provider main model and persisted once', async () => {
  const tab = codexTab()
  const { align, hub, deps } = createCodexHarness(tab)
  await align(tab)

  assert.equal(tab.model, 'gpt-5.6-terra')
  assert.deepEqual(tab.metrics, { model: 'gpt-5.6-terra' })
  assert.deepEqual(tab.messages, [], 'alignment is silent: no system message is appended')
  assert.equal(hub.names().filter(n => n === 'saveHistory').length, 1)

  hub.calls.length = 0
  await align(tab)
  assert.ok(!hub.names().includes('saveHistory'))
})

test('codeX: Kimi k3.1-pro is kept on Kimi and aligned to the new provider main model on MindCraft API', async () => {
  const kimiProvider = { model: 'k3.1-pro', alternativeModels: ['kimi-k3', 'kimi-k2.7-code', 'kimi-for-coding'] }
  const kimiTab = codexTab({ model: 'k3.1-pro' })
  const kimiRun = createCodexHarness(kimiTab, {
    codexGetPublicProviders: async () => ({ providers: [kimiProvider], activeIdx: 0 }),
  })
  await kimiRun.align(kimiTab)
  assert.equal(kimiTab.model, 'k3.1-pro')
  assert.ok(!kimiRun.hub.names().includes('saveHistory'))

  const mindcraftProvider = { model: 'deepseek-flash', alternativeModels: ['gpt-6-astra', '', ''] }
  const mindcraftTab = codexTab({ model: 'k3.1-pro' })
  const mindcraftRun = createCodexHarness(mindcraftTab, {
    codexGetPublicProviders: async () => ({ providers: [mindcraftProvider], activeIdx: 0 }),
  })
  await mindcraftRun.align(mindcraftTab)
  assert.equal(mindcraftTab.model, 'deepseek-flash')
  assert.deepEqual(mindcraftTab.metrics, { model: 'deepseek-flash' })
  assert.deepEqual(mindcraftTab.messages, [])
})

test('codeX: picker candidates (declared models and alternative slots) are kept', async () => {
  for (const model of ['gpt-5.6-sol', 'gpt-5.6-luna']) {
    const tab = codexTab({ model })
    const { align } = createCodexHarness(tab, {
      codexGetPublicProviders: async () => ({
        providers: [{ model: 'gpt-5.6-terra', models: ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna'], alternativeModels: ['gpt-5.6-sol', 'gpt-5.6-luna'] }],
        activeIdx: 0,
      }),
    })
    await align(tab)
    assert.equal(tab.model, model)
    assert.deepEqual(tab.messages, [])
  }
})

test('codeX: drafts, empty models and setups without an active provider model are left alone', async () => {
  const draft = codexTab({ cliSessionId: null, filePath: '' })
  const draftRun = createCodexHarness(draft)
  await draftRun.align(draft)
  assert.deepEqual(draftRun.hub.names(), [])

  const empty = codexTab({ model: null })
  const emptyRun = createCodexHarness(empty)
  await emptyRun.align(empty)
  assert.deepEqual(emptyRun.hub.names(), [])

  const noProviders = codexTab()
  const noProvidersRun = createCodexHarness(noProviders, { codexGetProviders: async () => null })
  await noProvidersRun.align(noProviders)
  assert.equal(noProviders.model, 'gpt-5.2-codex')
  assert.deepEqual(noProviders.messages, [])
})

test('codeX: nothing is touched while the tab is running, after switching away, or when IPC fails', async () => {
  const running = codexTab({ thinking: true })
  const runningRun = createCodexHarness(running)
  await runningRun.align(running)
  assert.equal(running.model, 'gpt-5.2-codex')
  assert.deepEqual(running.messages, [])

  const gate = deferred()
  const switched = codexTab()
  const switchedRun = createCodexHarness(switched, { codexGetProviders: () => gate.promise })
  const pending = switchedRun.align(switched)
  switchedRun.deps.activeTab.value = { id: 'other' }
  gate.resolve({ providers: [CODEX_PROVIDER], activeIdx: 0 })
  await pending
  assert.equal(switched.model, 'gpt-5.2-codex')
  assert.deepEqual(switched.messages, [])

  const failing = codexTab()
  const failingRun = createCodexHarness(failing, { codexGetProviders: async () => { throw new Error('ipc down') } })
  await assert.doesNotReject(failingRun.align(failing))
  assert.equal(failing.model, 'gpt-5.2-codex')
})

test('codeX: legacy array-shaped provider lists use the first row as active', async () => {
  const tab = codexTab()
  const { align } = createCodexHarness(tab, { codexGetProviders: async () => [CODEX_PROVIDER] })
  await align(tab)
  assert.equal(tab.model, 'gpt-5.6-terra')
  assert.deepEqual(tab.messages, [])
})
