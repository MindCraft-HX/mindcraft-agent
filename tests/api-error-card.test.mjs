import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  isApiErrorMessage,
  parseApiError,
  redactErrorSecrets,
} from '../packages/agent/src/components/agentCommon/utils/apiErrorParser.mjs'
import {
  ROOT,
  checkStyle,
  checkTemplate,
  loadSfc,
  renderComponent,
} from './helpers/sfc-ssr.mjs'

// 附图与本机真实日志（61f6e15f...jsonl）中的原始双层转义 + 网关截断 429 助手文本
const REAL_AGY_429_ASSISTANT_TEXT = '\n⚠ agent executor error: generating and executing: Error 429, Message: {"error":{"code":"model_cooldown","last_upstream_error":"{\\n  \\"error\\": {\\n    \\"code\\": 429,\\n    \\"message\\": \\"5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 8m17s.\\",\\n    \\"status\\": \\"RESOURCE_EXHAUSTED\\",\\n    \\"details\\": [\\n      {\\n        \\"@type\\": \\"type.googl...","message":"All credentials for model claude-opus-5-5-high are cooling down via provider antigravity (last error: {\\n  \\"error\\": {\\n    \\"code\\": 429,\\n    \\"message\\": \\"5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 8m17s.\\",\\n    \\"status\\": \\"RESOURCE_EXHAUSTED\\",\\n    \\"details\\": [\\n      {\\n        \\"@type\\": \\"type.googl...)","model":"claude-opus-5-5-high","provider":"antigravity","reset_seconds":195,"reset_time":"3m15s"}}, Status: 429 Too Many Requests, Details: []\n'

test('parses real AGY 429 double-escaped truncated JSON assistant error cleanly without duplicate JSON soup', () => {
  const msg = {
    id: 42,
    role: 'assistant',
    text: REAL_AGY_429_ASSISTANT_TEXT,
  }
  const parsed = parseApiError(msg)
  assert.ok(parsed, 'should recognize AGY executor error envelope')
  assert.equal(parsed.isApiError, true)
  assert.equal(parsed.category, 'rate_limit')
  assert.equal(parsed.statusCode, 429)
  assert.equal(parsed.statusText, 'Too Many Requests')
  assert.equal(parsed.errorCode, 'model_cooldown')
  assert.equal(parsed.upstreamCode, 'RESOURCE_EXHAUSTED')
  assert.equal(parsed.model, 'claude-opus-5-5-high')
  assert.equal(parsed.provider, 'antigravity')
  assert.equal(parsed.resetTime, '3m15s')
  assert.equal(parsed.resetSeconds, 195)

  // summary 必须干净可读，包含外层冷却说明与内层限额原因，且不含转义 JSON 残片
  assert.match(parsed.summary, /All credentials for model claude-opus-5-5-high are cooling down via provider antigravity/)
  assert.match(parsed.summary, /5-hour third-party usage limit reached/)
  assert.doesNotMatch(parsed.summary, /last error:\s*\{/i)
  assert.doesNotMatch(parsed.summary, /\\"error\\"/)

  // hint 提炼切换模型与上游重置时间建议
  assert.match(parsed.hint, /Switch to Gemini models or wait for your limit to reset/i)
  assert.match(parsed.hint, /8m17s/)

  // formattedRaw 为美化缩进后的合法 JSON，内部 last_upstream_error 已解包为对象而非双层转义字符串
  const rawObj = JSON.parse(parsed.formattedRaw)
  assert.equal(rawObj.status, '429 Too Many Requests')
  assert.equal(rawObj.error.code, 'model_cooldown')
  assert.equal(typeof rawObj.error.last_upstream_error, 'object')
  assert.equal(rawObj.error.last_upstream_error.error.status, 'RESOURCE_EXHAUSTED')
  assert.doesNotMatch(parsed.formattedRaw, /\\\\n/)
})

test('parses Anthropic Claude Code API Error JSON, OpenAI Codex stream error, model_not_found, and network errors', () => {
  // 1. Anthropic 401 auth error
  const claudeAuth = parseApiError({
    role: 'assistant',
    text: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
  })
  assert.ok(claudeAuth)
  assert.equal(claudeAuth.category, 'auth')
  assert.equal(claudeAuth.statusCode, 401)
  assert.equal(claudeAuth.errorCode, 'authentication_error')
  assert.equal(claudeAuth.summary, 'invalid x-api-key')

  // 2. OpenAI / Codex stream quota error via explicit error object
  const codexQuota = parseApiError({
    type: 'error',
    message: '{"error":{"message":"You exceeded your current quota. Please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}',
  })
  assert.ok(codexQuota)
  assert.equal(codexQuota.category, 'rate_limit')
  assert.equal(codexQuota.errorCode, 'insufficient_quota')
  assert.match(codexQuota.summary, /You exceeded your current quota/)
  assert.match(codexQuota.hint, /Please check your plan and billing details/)

  // 3. Model not found 404
  const modelErr = parseApiError({
    isError: true,
    text: 'API Error: 404 {"error":{"message":"The model \'claude-unknown-99\' does not exist or you do not have access to it.","type":"invalid_request_error","code":"model_not_found"}}',
  })
  assert.ok(modelErr)
  assert.equal(modelErr.category, 'model_not_found')
  assert.equal(modelErr.statusCode, 404)
  assert.equal(modelErr.model, 'claude-unknown-99')

  // 4. AGY network disconnect error
  const netErr = parseApiError({
    role: 'assistant',
    text: 'API error (attempt 1): doRequest: error sending request: Post "https://api.mindcraft.com.cn/antigravity/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse": read tcp 127.0.0.1:4477->127.0.0.1:7897: wsarecv: An existing connection was forcibly closed by the remote host.',
  })
  assert.ok(netErr)
  assert.equal(netErr.category, 'network')
  assert.equal(netErr.model, 'gemini-4-carbon')
  assert.match(netErr.summary, /forcibly closed by the remote host/)
})

test('parses Nginx 502 and OpenResty 504 HTML gateway error responses', () => {
  const nginx502Html = [
    '<html>',
    '<head><title>502 Bad Gateway</title></head>',
    '<body>',
    '<center><h1>502 Bad Gateway</h1></center>',
    '<hr><center>nginx/1.24.0</center>',
    '</body>',
    '</html>',
  ].join('\n')

  const fromAssistant = parseApiError({ role: 'assistant', text: nginx502Html })
  assert.ok(fromAssistant, 'raw gateway HTML error page should be recognized')
  assert.equal(fromAssistant.category, 'gateway')
  assert.equal(fromAssistant.statusCode, 502)
  assert.equal(fromAssistant.statusText, 'Bad Gateway')
  assert.equal(fromAssistant.provider, 'nginx/1.24.0')
  assert.match(fromAssistant.summary, /502 Bad Gateway/)
  assert.match(fromAssistant.summary, /nginx\/1\.24\.0/)

  const fromClaudePrefix = parseApiError({
    role: 'assistant',
    text: 'API Error: 504 <html><head><title>504 Gateway Time-out</title></head><body><center><h1>504 Gateway Time-out</h1></center><hr><center>openresty</center></body></html>',
  })
  assert.ok(fromClaudePrefix)
  assert.equal(fromClaudePrefix.category, 'gateway')
  assert.equal(fromClaudePrefix.statusCode, 504)
  assert.equal(fromClaudePrefix.provider, 'openresty')
})

test('redacts sk-*, Bearer, Gemini AIza*, URL query keys, JWTs, and long tokens without mangling UUIDs or model IDs', () => {
  const fakeSk = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWxYz123456'].join('-')
  const fakeGemini = ['AIza', 'SyDa1234567890abcdefghijklmnopqr'].join('')
  const fakeBearer = ['Bearer', 'tok_LiveSecretValue9876543210xyz'].join(' ')
  const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.')
  const fakeLongToken = 'McLive9f8A7b6C5d4E3f2A1b0C9d8E7f6A5b4C'
  const sessionUuid = '91fc9f67-6367-4345-8b9a-04a1b55d9ad4'

  const dirtyPayload = {
    type: 'error',
    text: `API Error: 401 {"error":{"code":"RESOURCE_EXHAUSTED","model":"claude-opus-5-5-high","session":"${sessionUuid}","message":"Auth failed for ${fakeSk} and ${fakeBearer}; url=https://example.com/v1?key=${fakeGemini}&trace=1; jwt=${fakeJwt}; raw=${fakeLongToken}","api_key":"my-inline-secret-value"}}`,
  }

  const parsed = parseApiError(dirtyPayload)
  assert.ok(parsed)

  for (const field of [parsed.summary, parsed.hint, parsed.formattedRaw]) {
    assert.equal(field.includes(fakeSk), false, 'sk-* must be redacted')
    assert.equal(field.includes(fakeGemini), false, 'AIza* must be redacted')
    assert.equal(field.includes('tok_LiveSecretValue'), false, 'Bearer token must be redacted')
    assert.equal(field.includes(fakeJwt), false, 'JWT must be redacted')
    assert.equal(field.includes(fakeLongToken), false, 'high-entropy long token must be redacted')
    assert.equal(field.includes('my-inline-secret-value'), false, 'api_key value must be redacted')
  }

  // 非敏感元数据完好保留
  assert.equal(parsed.model, 'claude-opus-5-5-high')
  assert.equal(parsed.errorCode, 'RESOURCE_EXHAUSTED')
  assert.ok(parsed.formattedRaw.includes(sessionUuid), 'UUID should not be mangled')
  assert.equal(redactErrorSecrets(`Authorization: ${fakeBearer}`), 'Authorization: Bearer [REDACTED]')
})

test('never misclassifies normal AI replies discussing errors, JSON examples, code blocks, or lightweight system notices', () => {
  const normalReplies = [
    // 1. 含 JSON 错误示例的普通 AI 回复（带代码块）
    {
      role: 'assistant',
      text: '当你遇到网关 429 报错时，服务端通常会返回如下 JSON 结构：\n\n```json\n{"error":{"code":"model_cooldown","message":"All credentials are cooling down","status":429}}\n```\n\n建议在客户端增加指数退避重试。',
    },
    // 2. 解释 agent executor error 的普通 AI 回复
    {
      role: 'assistant',
      text: '这个 `⚠ agent executor error: Error 429` 提示说明当前反代节点上的 `claude-opus-5-5-high` 凭证池正在冷却，切回 Gemini 模型即可继续。',
    },
    // 3. 以 API Error: 开头但紧跟多段条目解释的教学回复
    {
      role: 'assistant',
      text: 'API Error: 429 在大模型调用中通常有以下原因：\n1. RPM（每分钟请求数）超限\n2. TPM（每分钟 Token 数）超限\n3. 第三方中转池进入冷却期',
    },
    // 4. AI 直接贴一段裸 JSON 示例（非显式 error，无执行器错误信封前缀）
    {
      role: 'assistant',
      text: '{"error":{"code":429,"message":"Example rate limit payload"}}',
    },
    // 5. 含 502 HTML 代码块示例的普通 AI 回复
    {
      role: 'assistant',
      text: 'Nginx 默认的 502 页面如下所示：\n```html\n<html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1></body></html>\n```',
    },
    // 6. 用户自己粘贴报错文本提问（role === 'user' 绝不渲染成助手错误卡）
    {
      role: 'user',
      text: REAL_AGY_429_ASSISTANT_TEXT,
    },
    // 7. 普通工具执行失败（bash / read_file 等走各自的 ToolMessageCard，不被当成 API 错误卡）
    {
      role: 'tool',
      toolName: 'bash',
      status: 'error',
      text: 'API Error: 429 {"error":{"message":"curl test"}}',
    },
    // 8. 普通单行系统提示（非 API 错误）
    {
      role: 'system',
      text: '⚠️ 更早的对话没有显示（仅加载最近 60 条消息）',
    },
    {
      role: 'system',
      text: '⚠️ 当前会话不提供 model "gemini-4-argon"，本轮已改用 "gemini-4-carbon"。',
    },
  ]

  for (const sample of normalReplies) {
    assert.equal(parseApiError(sample), null, `should NOT match normal message: ${sample.text.slice(0, 60)}`)
    assert.equal(isApiErrorMessage(sample), false)
  }
})

test('ApiErrorCard.vue compiles cleanly, uses CSS variables defined in all 4 themes, and supports expand + copy', async () => {
  const relative = 'packages/agent/src/components/agentCommon/components/messages/ApiErrorCard.vue'
  checkTemplate(relative, 'api-error-card-tpl')
  const loaded = loadSfc(relative, 'api-error-card', {
    '../../utils/apiErrorParser.mjs': { parseApiError },
  })
  checkStyle(loaded.descriptor, loaded.filename, 'api-error-card')

  // 校验组件样式引用的每一个 --cc-* 变量在四套主题（dark / blue / brown / light）中均已定义
  const styleSource = loaded.descriptor.styles.map(s => s.content).join('\n')
  const usedCcVars = [...new Set([...styleSource.matchAll(/var\((--cc-[a-z0-9-]+)\)/gi)].map(m => m[1]))]
  assert.ok(usedCcVars.length > 0)
  for (const theme of ['dark', 'blue', 'brown', 'light']) {
    const themeCss = fs.readFileSync(path.join(ROOT, `src/styles/cc-theme-${theme}.css`), 'utf8')
    for (const cssVar of usedCcVars) {
      assert.ok(
        themeCss.includes(`${cssVar}:`),
        `Theme cc-theme-${theme}.css is missing CSS variable ${cssVar} used by ApiErrorCard.vue`,
      )
    }
  }

  // SSR 默认折叠态渲染验证（中文）
  const htmlZh = await renderComponent(loaded.component, {
    msg: { role: 'assistant', text: REAL_AGY_429_ASSISTANT_TEXT },
  })
  assert.match(htmlZh, /请求频率或模型冷却受限/)
  assert.match(htmlZh, /HTTP 429/)
  assert.match(htmlZh, /model_cooldown/)
  assert.match(htmlZh, /claude-opus-5-5-high/)
  assert.match(htmlZh, /antigravity/)
  assert.match(htmlZh, /3m15s 后重置/)
  assert.match(htmlZh, /5-hour third-party usage limit reached/)
  assert.match(htmlZh, /aria-expanded="false"/)
  assert.doesNotMatch(htmlZh, /data-testid="api-error-raw"/, 'raw details must be collapsed by default')

  // 英文 locale 渲染验证
  const htmlEn = await renderComponent(loaded.component, {
    msg: { role: 'assistant', text: REAL_AGY_429_ASSISTANT_TEXT },
    locale: 'en',
  })
  assert.match(htmlEn, /Rate Limit or Model Cooldown/)
  assert.match(htmlEn, /Resets in 3m15s/)
  assert.match(htmlEn, /Raw Error Details/)

  // 展开态 SSR 渲染验证
  const htmlExpanded = await renderComponent(loaded.component, {
    msg: { role: 'assistant', text: REAL_AGY_429_ASSISTANT_TEXT },
    defaultExpanded: true,
  })
  assert.match(htmlExpanded, /aria-expanded="true"/)
  assert.match(htmlExpanded, /data-testid="api-error-raw"/)
  assert.match(htmlExpanded, /&quot;code&quot;: &quot;model_cooldown&quot;/)

  // 交互态验证（执行编译后的组件 setup + 内联模板 VNode 渲染：点击展开原始详情 + 一键复制脱敏文本）
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let copiedText = ''
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (txt) => { copiedText = txt },
      },
    },
  })

  try {
    let toggleHandler = null
    let copyHandler = null
    const collectHandlers = (node) => {
      if (!node || typeof node !== 'object') return
      const propsObj = node.props || {}
      if (propsObj['data-testid'] === 'api-error-toggle' && typeof propsObj.onClick === 'function') {
        toggleHandler = propsObj.onClick
      }
      if (propsObj['data-testid'] === 'api-error-copy' && typeof propsObj.onClick === 'function') {
        copyHandler = propsObj.onClick
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) collectHandlers(child)
      }
    }

    const renderFn = loaded.component.setup(
      {
        error: null,
        msg: { role: 'assistant', text: REAL_AGY_429_ASSISTANT_TEXT },
        explicitError: false,
        defaultExpanded: false,
        locale: 'zh-CN',
      },
      { expose: () => {} },
    )
    const cache = []
    const tree1 = renderFn({}, cache)
    collectHandlers(tree1)
    assert.equal(typeof toggleHandler, 'function')
    assert.equal(typeof copyHandler, 'function')
    assert.equal(JSON.stringify(tree1).includes('api-error-raw'), false, 'collapsed initially')

    // 点击展开
    toggleHandler()
    const tree2 = renderFn({}, cache)
    assert.equal(JSON.stringify(tree2).includes('api-error-raw'), true, 'clicking toggle should reveal raw details block')

    // 点击复制
    await copyHandler({ stopPropagation() {} })
    assert.match(copiedText, /"status": "429 Too Many Requests"/)
    assert.match(copiedText, /"code": "model_cooldown"/)
    const tree3 = renderFn({}, cache)
    assert.equal(JSON.stringify(tree3).includes('已复制'), true, 'copy button should transition to copied label')
  } finally {
    if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator)
  }
})

test('shared and Claude AssistantMessageBubble & SystemMessageCard wire ApiErrorCard while preserving TokenMetaRow and ordinary replies', async () => {
  const { ref } = await import('vue')
  const apiErrorCardLoaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/ApiErrorCard.vue',
    'wired-api-error-card',
    { '../../utils/apiErrorParser.mjs': { parseApiError } },
  )
  const stubTokenMetaRow = {
    props: ['inputTokens', 'outputTokens'],
    render() {
      return `FOOTER:${this.inputTokens}/${this.outputTokens}`
    },
  }

  const sharedBubble = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/AssistantMessageBubble.vue',
    'wired-shared-assistant-bubble',
    {
      '../../render.js': { renderContent: txt => `<p>${txt}</p>` },
      '../../composables/useStreamingText.js': { useStreamingText: getter => ({ displayText: ref(getter()), isStreaming: ref(false) }) },
      '../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => {} },
      '../../utils/apiErrorParser.mjs': { parseApiError },
      '../TokenMetaRow.vue': stubTokenMetaRow,
      './ApiErrorCard.vue': apiErrorCardLoaded.component,
      '../../markdown.css': {},
    },
  )

  const claudeBubble = loadSfc(
    'packages/agent/src/components/claudeCode/components/messages/AssistantMessageBubble.vue',
    'wired-claude-assistant-bubble',
    {
      '../../../agentCommon/render.js': { renderContent: txt => `<p>${txt}</p>` },
      '../../../agentCommon/composables/useStreamingText.js': { useStreamingText: getter => ({ displayText: ref(getter()), isStreaming: ref(false) }) },
      '../../../agentCommon/composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => {} },
      '../../../agentCommon/utils/apiErrorParser.mjs': { parseApiError },
      '../../../agentCommon/components/TokenMetaRow.vue': stubTokenMetaRow,
      '../../../agentCommon/components/messages/ApiErrorCard.vue': apiErrorCardLoaded.component,
      '../../../agentCommon/markdown.css': {},
    },
  )

  for (const [label, comp] of [['shared', sharedBubble.component], ['claude', claudeBubble.component]]) {
    const errHtml = await renderComponent(comp, {
      msg: {
        role: 'assistant',
        text: REAL_AGY_429_ASSISTANT_TEXT,
        _turnTokens: { inputTokens: 120, outputTokens: 30 },
      },
    })
    assert.match(errHtml, /data-testid="api-error-card"/, `${label} bubble should render ApiErrorCard on executor error`)
    assert.match(errHtml, /HTTP 429/, label)
    assert.match(errHtml, /FOOTER:120\/30/, `${label} bubble must preserve TokenMetaRow footer`)

    const normalHtml = await renderComponent(comp, {
      msg: {
        role: 'assistant',
        text: '正常解释 API Error: 429 的原因：\n```json\n{"error":{"code":429}}\n```',
      },
    })
    assert.doesNotMatch(normalHtml, /data-testid="api-error-card"/, `${label} bubble must NOT render ApiErrorCard on normal reply`)
    assert.match(normalHtml, /正常解释 API Error: 429/, label)
  }

  const sharedSystem = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/SystemMessageCard.vue',
    'wired-shared-system-card',
    {
      '../../render.js': { renderContent: txt => String(txt) },
      '../../utils/apiErrorParser.mjs': { parseApiError },
      './ApiErrorCard.vue': apiErrorCardLoaded.component,
    },
  )
  const sysErrHtml = await renderComponent(sharedSystem.component, {
    msg: {
      role: 'system',
      text: '⚠️ Error 502: <html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1><center>nginx</center></body></html>',
    },
  })
  assert.match(sysErrHtml, /data-testid="api-error-card"/)
  assert.match(sysErrHtml, /HTTP 502/)

  const sysNoticeHtml = await renderComponent(sharedSystem.component, {
    msg: { role: 'system', text: '⚠️ 更早的对话没有显示' },
  })
  assert.doesNotMatch(sysNoticeHtml, /data-testid="api-error-card"/)
  assert.match(sysNoticeHtml, /更早的对话没有显示/)
})
