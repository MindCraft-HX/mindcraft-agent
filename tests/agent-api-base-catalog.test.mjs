import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  getApiBasePresets,
  searchApiBasePresets,
} from '../packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs'

const AGENT_TYPES = ['claude', 'codex', 'antigravity', 'codebuddy']
const VERIFIED_LEVELS = ['live', 'reachable', 'docs']
const API_FORMATS = ['chat', 'responses']
// 文档原文就带末尾斜杠的地址。Claude Code 拼 /v1/messages，带不带斜杠请求路径相同。
const TRAILING_SLASH_ALLOWED = new Set(['kimi-coding-plan-anthropic'])

const all = () => AGENT_TYPES.flatMap(getApiBasePresets)
const ids = agentType => getApiBasePresets(agentType).map(item => item.id)
const pick = (agentType, id) => {
  const item = getApiBasePresets(agentType).find(preset => preset.id === id)
  assert.ok(item, `${agentType} 的预设里应有 ${id}`)
  return item
}

test('API Base catalog: every preset carries complete, well-formed fields', () => {
  const seen = new Set()
  for (const agentType of AGENT_TYPES) {
    const presets = getApiBasePresets(agentType)
    assert.ok(presets.length > 0, `${agentType} 应有预设`)
    const idsInType = new Set()
    for (const item of presets) {
      assert.equal(item.agentType, agentType)
      for (const field of ['id', 'label', 'url']) {
        assert.ok(typeof item[field] === 'string' && item[field] && item[field].trim() === item[field], `${item.id}: ${field}`)
      }
      assert.ok(Array.isArray(item.keywords) && item.keywords.length > 0, `${item.id}: keywords`)
      assert.ok(item.keywords.every(keyword => typeof keyword === 'string' && keyword), `${item.id}: keywords 不能有空值`)
      assert.ok(VERIFIED_LEVELS.includes(item.verified), `${item.id}: verified 只能是 ${VERIFIED_LEVELS.join(' / ')}`)
      if ('apiFormat' in item) assert.ok(API_FORMATS.includes(item.apiFormat), `${item.id}: apiFormat 只能是 ${API_FORMATS.join(' / ')}`)
      assert.ok(!idsInType.has(item.id), `${agentType} 下 id 重复：${item.id}`)
      assert.ok(!seen.has(item.id), `${item.id} 与其他 agentType 的预设重名`)
      idsInType.add(item.id)
      seen.add(item.id)

      const url = new URL(item.url)
      assert.equal(url.protocol, 'https:', `${item.id}: 只收 https`)
      assert.equal(url.username + url.password + url.search + url.hash, '', `${item.id}: url 不带账号、查询串、锚点`)
      assert.ok(!/\s/.test(item.url), `${item.id}: url 不能有空白`)
      if (!TRAILING_SLASH_ALLOWED.has(item.id)) assert.ok(!item.url.endsWith('/'), `${item.id}: url 不带末尾斜杠`)
    }
  }
})

test('API Base catalog: a url stops where the CLI takes over', () => {
  // 各家 CLI 自己拼的协议路径不能出现在预设里：claude 拼 /v1/messages，codex 拼 /responses 或 /chat/completions，
  // antigravity 拼 /v1beta/…，codebuddy 拼 /chat/completions。
  const cliOwnsTheTail = {
    claude: /\/(v1|messages)$/,
    codex: /\/(responses|chat\/completions)$/,
    antigravity: /\/(v1beta|models)$/,
    codebuddy: /\/(chat\/completions|models)$/,
  }
  for (const agentType of AGENT_TYPES) {
    for (const item of getApiBasePresets(agentType)) assert.doesNotMatch(item.url, cliOwnsTheTail[agentType], item.id)
  }
})

test('API Base catalog: the protocol is explicit wherever the CLI has a choice', () => {
  const responses = [
    'mindcraft-api', 'openai', 'volcengine-coding-plan-codex', 'volcengine-agent-plan-codex', 'doubao-seed-codex',
    'deepseek', 'zhipu', 'bailian', 'bailian-token-plan', 'kimi-api', 'kimi-coding-plan', 'minimax',
    'openrouter', 'therouter', 'qianfan', 'stepfun-step-plan',
  ]
  // 只支持 Chat Completions 的三家：硅基流动的 API 手册没有 Responses；百炼 Coding Plan 与腾讯云 Coding Plan 的 Codex 文档写 wire_api = "chat"。
  const chat = ['siliconflow', 'bailian-coding-plan', 'tencent-coding-plan']
  assert.deepEqual(ids('codex').filter(id => !responses.includes(id) && !chat.includes(id)), [], '每条 Codex 预设都应归到 responses 或 chat')
  for (const item of getApiBasePresets('codex')) {
    assert.equal(item.apiFormat, responses.includes(item.id) ? 'responses' : 'chat', item.id)
  }
  // WorkBuddy 目前只确认 OpenAI Chat Completions；协议查证有了结果再按这个字段筛选、增补。
  for (const item of getApiBasePresets('codebuddy')) assert.equal(item.apiFormat, 'chat', item.id)
  // Claude Code 只说 Anthropic Messages，Antigravity 只说 Gemini 原生，不写协议字段。
  for (const agentType of ['claude', 'antigravity']) {
    for (const item of getApiBasePresets(agentType)) assert.ok(!('apiFormat' in item), `${agentType}/${item.id} 只有一种协议`)
  }
})

test('API Base catalog: Claude Code presets are Anthropic Messages bases, MindCraft first', () => {
  const claude = getApiBasePresets('claude')
  assert.equal(claude[0].id, 'mindcraft-api-anthropic')
  assert.deepEqual(claude[0], {
    id: 'mindcraft-api-anthropic', agentType: 'claude', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn',
    verified: 'reachable', keywords: ['mindcraft', 'mc'],
  })
  assert.equal(pick('claude', 'anthropic').url, 'https://api.anthropic.com')
  // 核对后更正的两条：MiniMax 现行文档的域名是 api.minimax.cn；火山的 /api/coding 是 Coding Plan，Agent Plan 在 /api/plan。
  assert.equal(pick('claude', 'minimax-anthropic').url, 'https://api.minimax.cn/anthropic')
  assert.equal(pick('claude', 'volcengine-coding-plan').url, 'https://ark.cn-beijing.volces.com/api/coding')
  assert.equal(pick('claude', 'volcengine-agent-plan').url, 'https://ark.cn-beijing.volces.com/api/plan')
  // Kimi Code 文档原文带末尾斜杠；Kimi 开放平台在 api.moonshot.cn/anthropic，两个平台不通用。
  assert.deepEqual(pick('claude', 'kimi-coding-plan-anthropic'), {
    id: 'kimi-coding-plan-anthropic', agentType: 'claude', label: 'Kimi Coding Plan', url: 'https://api.kimi.com/coding/',
    verified: 'reachable', keywords: ['kimi', 'coding', 'plan', '月之暗面'],
  })
  assert.equal(pick('claude', 'kimi-api-anthropic').url, 'https://api.moonshot.cn/anthropic')
  // 硅基流动的接口是 https://api.siliconflow.cn/v1/messages，基址不带 /v1。
  assert.equal(pick('claude', 'siliconflow-anthropic').url, 'https://api.siliconflow.cn')
  assert.equal(claude.length, 19)
})

test('API Base catalog: Codex presets are base_urls, MindCraft first', () => {
  const codex = getApiBasePresets('codex')
  assert.equal(codex[0].id, 'mindcraft-api')
  assert.deepEqual(codex[0], {
    id: 'mindcraft-api', agentType: 'codex', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn/v1',
    apiFormat: 'responses', verified: 'reachable', keywords: ['mindcraft', 'mc'],
  })
  const expected = {
    openai: ['https://api.openai.com/v1', 'responses'],
    'volcengine-coding-plan-codex': ['https://ark.cn-beijing.volces.com/api/coding/v3', 'responses'],
    'volcengine-agent-plan-codex': ['https://ark.cn-beijing.volces.com/api/plan/v3', 'responses'],
    'doubao-seed-codex': ['https://ark.cn-beijing.volces.com/api/v3', 'responses'],
    deepseek: ['https://api.deepseek.com', 'responses'],
    // 智谱 Responses 专用端点是 /api/v1，与 Chat 的 /api/paas/v4、Coding Plan 的 /api/coding/paas/v4 不同。
    zhipu: ['https://open.bigmodel.cn/api/v1', 'responses'],
    bailian: ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'responses'],
    'bailian-coding-plan': ['https://coding.dashscope.aliyuncs.com/v1', 'chat'],
    'bailian-token-plan': ['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'responses'],
    'kimi-api': ['https://api.moonshot.cn/v1', 'responses'],
    'kimi-coding-plan': ['https://api.kimi.com/coding/v1', 'responses'],
    minimax: ['https://api.minimax.cn/v1', 'responses'],
    siliconflow: ['https://api.siliconflow.cn/v1', 'chat'],
    openrouter: ['https://openrouter.ai/api/v1', 'responses'],
    therouter: ['https://api.therouter.ai/v1', 'responses'],
    qianfan: ['https://qianfan.baidubce.com/v2', 'responses'],
    'tencent-coding-plan': ['https://api.lkeap.cloud.tencent.com/coding/v3', 'chat'],
    'stepfun-step-plan': ['https://api.stepfun.com/step_plan/v1', 'responses'],
  }
  for (const [id, [url, apiFormat]] of Object.entries(expected)) {
    assert.equal(pick('codex', id).url, url, id)
    assert.equal(pick('codex', id).apiFormat, apiFormat, id)
  }
  assert.equal(codex.length, 19)
})

test('API Base catalog: Antigravity and WorkBuddy presets are bases the CLI completes itself', () => {
  // 两家的地址都是基址：Antigravity 由 CLI 拼 /v1beta，WorkBuddy 由 CLI 拼 /chat/completions。
  const antigravity = getApiBasePresets('antigravity')
  assert.deepEqual(antigravity.map(item => item.id), ['mindcraft-antigravity', 'gemini'])
  assert.equal(antigravity[0].url, 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(antigravity[1].url, 'https://generativelanguage.googleapis.com')

  const codebuddy = getApiBasePresets('codebuddy')
  assert.deepEqual(codebuddy.map(item => item.id), [
    'glm-coding-plan-codebuddy', 'glm-codebuddy', 'deepseek-codebuddy', 'kimi-codebuddy', 'kimi-coding-plan-codebuddy',
    'minimax-codebuddy', 'siliconflow-codebuddy', 'bailian-codebuddy', 'bailian-coding-plan-codebuddy',
    'bailian-token-plan-codebuddy', 'volcengine-codebuddy', 'volcengine-coding-plan-codebuddy',
    'volcengine-agent-plan-codebuddy', 'qianfan-codebuddy', 'tencent-coding-plan-codebuddy', 'stepfun-step-plan-codebuddy',
    'openai-codebuddy', 'openrouter-codebuddy', 'therouter-codebuddy', 'mindcraft-api-codebuddy',
  ])
  assert.deepEqual(codebuddy[0], {
    id: 'glm-coding-plan-codebuddy', agentType: 'codebuddy', label: 'GLM CodingPlan',
    url: 'https://open.bigmodel.cn/api/coding/paas/v4', apiFormat: 'chat', verified: 'live',
    keywords: ['zhipu', 'glm', 'bigmodel', '智谱', 'coding', 'plan'],
  })
  // 智谱通用 API 的 Chat 端点，与 Coding Plan 的编程端点是两个地址。
  assert.equal(pick('codebuddy', 'glm-codebuddy').url, 'https://open.bigmodel.cn/api/paas/v4')
})

test('API Base catalog: the verified level records what was actually checked', () => {
  const live = all().filter(item => item.verified === 'live').map(item => item.id).sort()
  const docs = all().filter(item => item.verified === 'docs').map(item => item.id).sort()
  // live：2026-12-18 用真实 Key 请求模型列表通过的端点（智谱 GLM 的四个端点、MindCraft 反代）。
  assert.deepEqual(live, ['glm-codebuddy', 'glm-coding-plan-codebuddy', 'mindcraft-antigravity', 'zhipu', 'zhipu-anthropic'])
  // docs：只有官方文档，本机网络连不上（OpenAI、Google）。
  assert.deepEqual(docs, ['gemini', 'openai', 'openai-codebuddy'])
})

test('API Base catalog supports case-insensitive fuzzy lookup by name, URL, and aliases', () => {
  assert.deepEqual(searchApiBasePresets('codex', 'router').map(item => item.id), ['openrouter', 'therouter'])
  assert.deepEqual(searchApiBasePresets('claude', '智谱').map(item => item.id), ['zhipu-anthropic'])
  assert.deepEqual(searchApiBasePresets('codex', 'siliconflow.cn/v1').map(item => item.id), ['siliconflow'])
  assert.deepEqual(searchApiBasePresets('codex', 'coding plan').map(item => item.id), [
    'volcengine-coding-plan-codex', 'bailian-coding-plan', 'kimi-coding-plan', 'tencent-coding-plan',
  ])
  assert.deepEqual(searchApiBasePresets('codex', 'kimi coding plan').map(item => item.id), ['kimi-coding-plan'])
  assert.deepEqual(searchApiBasePresets('claude', 'mindcraft').map(item => item.id), ['mindcraft-api-anthropic'])
  assert.deepEqual(searchApiBasePresets('codex', 'mindcraft').map(item => item.id), ['mindcraft-api'])
  assert.deepEqual(searchApiBasePresets('codebuddy', 'mindcraft').map(item => item.id), ['mindcraft-api-codebuddy'])
  assert.deepEqual(searchApiBasePresets('antigravity', '反代').map(item => item.id), ['mindcraft-antigravity'])
  assert.deepEqual(searchApiBasePresets('codebuddy', '智谱').map(item => item.id), ['glm-coding-plan-codebuddy', 'glm-codebuddy'])
  assert.deepEqual(searchApiBasePresets('claude', 'minimax').map(item => item.id), ['minimax-anthropic'])
  assert.deepEqual(searchApiBasePresets('codex', '火山').map(item => item.id), ['volcengine-coding-plan-codex', 'volcengine-agent-plan-codex'])
})

test('API Base catalog does not advertise unsupported agent types', () => {
  assert.deepEqual(getApiBasePresets('gemini'), [])
  assert.deepEqual(searchApiBasePresets('gemini', 'openai'), [])
})

test('API Base input shows label, protocol and url only; the verified level stays out of the UI', () => {
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/ApiBaseInput.vue', import.meta.url),
    'utf8',
  )
  assert.match(source, /preset\.label/)
  assert.match(source, /preset\.apiFormat/)
  assert.match(source, /preset\.url/)
  assert.doesNotMatch(source, /verified/)
})
