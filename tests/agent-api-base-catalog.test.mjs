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
  // antigravity 拼 /v1beta/…，codebuddy 拼 /chat/completions 或 /responses。
  const cliOwnsTheTail = {
    claude: /\/(v1|messages)$/,
    codex: /\/(responses|chat\/completions)$/,
    antigravity: /\/(v1beta|models)$/,
    codebuddy: /\/(chat\/completions|responses|models)$/,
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
  // WorkBuddy 两种格式都有：chat（OpenAI Chat Completions）和 responses（OpenAI Responses），每条显式写。
  for (const item of getApiBasePresets('codebuddy')) assert.ok(API_FORMATS.includes(item.apiFormat), `${item.id} 必须显式写 apiFormat`)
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
  // 两家的地址都是基址：Antigravity 由 CLI 拼 /v1beta，WorkBuddy 由 CLI 拼 /chat/completions 或 /responses。
  const antigravity = getApiBasePresets('antigravity')
  assert.deepEqual(antigravity.map(item => item.id), ['mindcraft-antigravity', 'gemini'])
  // 显示名与另外三家的 MindCraft 预设一致（2026-12-19 用户决定）；id 与地址不变，关键词里不再有内部部署的叫法。
  assert.deepEqual(antigravity[0], {
    id: 'mindcraft-antigravity', agentType: 'antigravity', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn/antigravity',
    verified: 'live', keywords: ['mindcraft', 'mc'],
  })
  assert.equal(antigravity[1].url, 'https://generativelanguage.googleapis.com')

  const codebuddy = getApiBasePresets('codebuddy')
  assert.deepEqual(codebuddy.map(item => item.id), [
    'glm-coding-plan-codebuddy', 'glm-codebuddy', 'deepseek-codebuddy', 'kimi-codebuddy', 'kimi-coding-plan-codebuddy',
    'minimax-codebuddy', 'siliconflow-codebuddy', 'bailian-codebuddy', 'bailian-coding-plan-codebuddy',
    'bailian-token-plan-codebuddy', 'volcengine-codebuddy', 'volcengine-coding-plan-codebuddy',
    'volcengine-agent-plan-codebuddy', 'qianfan-codebuddy', 'tencent-coding-plan-codebuddy', 'stepfun-step-plan-codebuddy',
    'openai-codebuddy', 'openrouter-codebuddy', 'therouter-codebuddy', 'mindcraft-api-codebuddy',
    'glm-responses-codebuddy', 'deepseek-responses-codebuddy', 'kimi-responses-codebuddy',
    'kimi-coding-plan-responses-codebuddy', 'minimax-responses-codebuddy', 'bailian-responses-codebuddy',
    'bailian-token-plan-responses-codebuddy', 'volcengine-responses-codebuddy', 'volcengine-coding-plan-responses-codebuddy',
    'volcengine-agent-plan-responses-codebuddy', 'qianfan-responses-codebuddy', 'stepfun-step-plan-responses-codebuddy',
    'openai-responses-codebuddy', 'openrouter-responses-codebuddy', 'therouter-responses-codebuddy',
  ])
  assert.deepEqual(codebuddy[0], {
    id: 'glm-coding-plan-codebuddy', agentType: 'codebuddy', label: 'GLM CodingPlan',
    url: 'https://open.bigmodel.cn/api/coding/paas/v4', apiFormat: 'chat', verified: 'live',
    keywords: ['zhipu', 'glm', 'bigmodel', '智谱', 'coding', 'plan'],
  })
  // 智谱通用 API 的 Chat 端点，与 Coding Plan 的编程端点是两个地址。
  assert.equal(pick('codebuddy', 'glm-codebuddy').url, 'https://open.bigmodel.cn/api/paas/v4')
  // 前 20 条是 Chat（原有清单，顺序不变），后 15 条是 Responses。
  assert.deepEqual(codebuddy.slice(0, 20).map(item => item.apiFormat), Array(20).fill('chat'))
  assert.deepEqual(codebuddy.slice(20).map(item => item.apiFormat), Array(15).fill('responses'))
  assert.equal(codebuddy.length, 35)
})

test('API Base catalog: WorkBuddy Responses presets are the bases whose official docs state Responses support', () => {
  // 依据与 Codex 的 responses 条目相同：每一条 WorkBuddy Responses 预设，都能在 Codex 的 responses 条目里找到同一地址。
  const codexResponsesUrls = new Set(getApiBasePresets('codex', 'responses').map(item => item.url))
  const responses = getApiBasePresets('codebuddy', 'responses')
  assert.equal(responses.length, 15)
  for (const item of responses) {
    assert.ok(codexResponsesUrls.has(item.url), `${item.id}: ${item.url} 在 Codex 的 responses 条目里应有同一地址`)
    // 核实等级沿用同一地址的 Codex 条目
    const codex = getApiBasePresets('codex').find(preset => preset.url === item.url && preset.apiFormat === 'responses')
    assert.equal(item.verified, codex.verified, item.id)
  }
  // 智谱的 Responses 专用端点是 /api/v1（与 Chat 的 /api/paas/v4 不同），是唯一实测过的。
  assert.deepEqual(pick('codebuddy', 'glm-responses-codebuddy'), {
    id: 'glm-responses-codebuddy', agentType: 'codebuddy', label: '智谱 GLM',
    url: 'https://open.bigmodel.cn/api/v1', apiFormat: 'responses', verified: 'live',
    keywords: ['zhipu', 'glm', 'bigmodel', '智谱', 'responses'],
  })
  // 只支持 Chat Completions 的四家不进 Responses 清单；MindCraft 网关不做成 WorkBuddy 预设（migration-plan 附录 I.3）。
  const labels = responses.map(item => item.label)
  for (const label of ['硅基流动', '阿里云百炼 Coding', '腾讯云 CodingPlan', 'GLM CodingPlan', 'MindCraft API']) {
    assert.equal(labels.includes(label), false, `${label} 不应出现在 Responses 预设里`)
  }
  // 地址不重复：两种格式各自的清单里，同一地址只出现一次
  for (const apiFormat of ['chat', 'responses']) {
    const urls = getApiBasePresets('codebuddy', apiFormat).map(item => item.url)
    assert.equal(new Set(urls).size, urls.length, `${apiFormat} 清单里的地址不应重复`)
  }
})

test('API Base catalog: the apiFormat filter narrows a list to one protocol; omitted, it changes nothing', () => {
  assert.equal(getApiBasePresets('codebuddy').length, 35)
  assert.equal(getApiBasePresets('codebuddy', 'chat').length, 20)
  assert.equal(getApiBasePresets('codebuddy', 'responses').length, 15)
  // Codex 同样可以按协议筛（16 条 responses、3 条 chat）；未知协议返回空
  assert.equal(getApiBasePresets('codex', 'responses').length, 16)
  assert.equal(getApiBasePresets('codex', 'chat').length, 3)
  assert.deepEqual(getApiBasePresets('codebuddy', 'grpc'), [])
  // 不带协议字段的两家：不传 apiFormat 时与原来一样；传了就是空清单（它们没有这个字段）
  assert.equal(getApiBasePresets('claude').length, 19)
  assert.equal(getApiBasePresets('antigravity').length, 2)
  assert.deepEqual(getApiBasePresets('claude', 'chat'), [])
  // 搜索同样按协议筛
  assert.deepEqual(searchApiBasePresets('codebuddy', '智谱').map(item => item.id), [
    'glm-coding-plan-codebuddy', 'glm-codebuddy', 'glm-responses-codebuddy',
  ])
  assert.deepEqual(searchApiBasePresets('codebuddy', '智谱', 'responses').map(item => item.id), ['glm-responses-codebuddy'])
  assert.deepEqual(searchApiBasePresets('codebuddy', '智谱', 'chat').map(item => item.id), ['glm-coding-plan-codebuddy', 'glm-codebuddy'])
  assert.deepEqual(searchApiBasePresets('codebuddy', 'kimi', 'responses').map(item => item.id), ['kimi-responses-codebuddy', 'kimi-coding-plan-responses-codebuddy'])
  // 空串等同不筛；首尾空白不算问题
  assert.equal(getApiBasePresets('codebuddy', '').length, 35)
  assert.equal(getApiBasePresets('codebuddy', ' responses ').length, 15)
  // 这个函数常被直接当作数组回调用（如本文件的 all()）：数组方法多传进来的下标不能被当成协议
  assert.equal(AGENT_TYPES.flatMap(getApiBasePresets).length, 19 + 19 + 2 + 35)
  assert.deepEqual(['codebuddy', 'codex'].map(getApiBasePresets).map(list => list.length), [35, 19])
})

test('API Base catalog: the verified level records what was actually checked', () => {
  const live = all().filter(item => item.verified === 'live').map(item => item.id).sort()
  const docs = all().filter(item => item.verified === 'docs').map(item => item.id).sort()
  // live：2026-12-18 用真实 Key 请求模型列表通过的端点（智谱 GLM 的四个端点、MindCraft API 的 Antigravity 预设）。
  // WorkBuddy 的智谱 Responses 预设与 Codex 的 zhipu 是同一地址（/api/v1），等级沿用。
  assert.deepEqual(live, ['glm-codebuddy', 'glm-coding-plan-codebuddy', 'glm-responses-codebuddy', 'mindcraft-antigravity', 'zhipu', 'zhipu-anthropic'])
  // docs：只有官方文档，本机网络连不上（OpenAI、Google）。
  assert.deepEqual(docs, ['gemini', 'openai', 'openai-codebuddy', 'openai-responses-codebuddy'])
})

test('API Base catalog: the four MindCraft presets share one user-facing name, and no preset shows the old relay wording', () => {
  // 2026-12-19 用户决定：Antigravity 的预设从“MindCraft 反代”改叫“MindCraft API”，与 WorkBuddy、Codex 一致；
  // 用户能看到的任何文字里不出现“反代”两个字（预设的显示名、地址、关键词，以及两份语言文件）。
  const mindcraft = all().filter(item => /mindcraft/i.test(item.id))
  assert.deepEqual(mindcraft.map(item => item.id), ['mindcraft-api-anthropic', 'mindcraft-api', 'mindcraft-antigravity', 'mindcraft-api-codebuddy'])
  for (const item of mindcraft) {
    assert.equal(item.label, 'MindCraft API', item.id)
    assert.deepEqual(item.keywords, ['mindcraft', 'mc'], item.id)
  }
  assert.doesNotMatch(JSON.stringify(all()), /反代/, '预设里不出现“反代”')
  for (const locale of ['zh-CN', 'en']) {
    const dict = fs.readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')
    assert.doesNotMatch(dict, /反代/, `${locale}: 语言文件里不出现“反代”`)
  }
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
  assert.deepEqual(searchApiBasePresets('antigravity', 'mindcraft').map(item => item.id), ['mindcraft-antigravity'])
  // 预设改名后旧叫法搜不到（Antigravity 只剩 “MindCraft API” 这一个名字）
  assert.deepEqual(searchApiBasePresets('antigravity', '反代'), [])
  assert.deepEqual(searchApiBasePresets('codebuddy', '智谱').map(item => item.id), [
    'glm-coding-plan-codebuddy', 'glm-codebuddy', 'glm-responses-codebuddy',
  ])
  assert.deepEqual(searchApiBasePresets('codebuddy', 'responses').map(item => item.id), getApiBasePresets('codebuddy', 'responses').map(item => item.id))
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
  // 可选的 apiFormat 属性把下拉收窄到一种协议（WorkBuddy 的表单按渠道的 API 格式筛）；不传时与原来一样。
  assert.match(source, /apiFormat:\s*\{\s*type:\s*String,\s*default:\s*''\s*\}/)
  assert.match(source, /getApiBasePresets\(props\.agentType, props\.apiFormat\)/)
  assert.match(source, /searchApiBasePresets\(props\.agentType, props\.modelValue, props\.apiFormat\)/)
})
