const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')
const { resolveClaudeModelContextEnv } = require(path.join(repoRoot, 'packages/agent/electron/claude/environment.js'))
const claudeAgentPath = path.join(repoRoot, 'packages/agent/electron/claudeAgent.js')

/** 取出源码里每个 buildSystemClaudeEnv({...}) 的对象字面量正文（按花括号配对，不依赖格式）。 */
function claudeEnvCallBodies(source) {
  const bodies = []
  const needle = 'buildSystemClaudeEnv({'
  let from = 0
  while (true) {
    const start = source.indexOf(needle, from)
    if (start < 0) break
    from = start + needle.length
    const open = start + needle.length - 1
    let depth = 0
    let end = -1
    for (let i = open; i < source.length; i += 1) {
      const ch = source[i]
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) { end = i; break }
      }
    }
    bodies.push(source.slice(open, end + 1))
  }
  return bodies
}

test('claude model context env declares a compact window above the CLI default as the model window', () => {
  assert.deepEqual(resolveClaudeModelContextEnv(500000, {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
  assert.deepEqual(resolveClaudeModelContextEnv(300000, {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '300000' })
  assert.deepEqual(resolveClaudeModelContextEnv(1000000, {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1000000' })
  assert.deepEqual(resolveClaudeModelContextEnv(200001, {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '200001' })
})

test('claude model context env stays empty when the setting is missing, invalid, or at/below the CLI default', () => {
  for (const value of [undefined, null, '', '   ', 0, -1, NaN, 10000, 199999, 200000, 'abc', {}, [], true]) {
    assert.deepEqual(
      resolveClaudeModelContextEnv(value, {}),
      {},
      `autoCompactWindow=${String(value)} must not declare a model window`,
    )
  }
})

test('claude model context env accepts numeric strings and rounds decimals', () => {
  assert.deepEqual(resolveClaudeModelContextEnv('500000', {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
  assert.deepEqual(resolveClaudeModelContextEnv(' 480000 ', {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '480000' })
  assert.deepEqual(resolveClaudeModelContextEnv(350000.6, {}), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '350001' })
})

test('claude model context env never overrides an explicitly configured window and leaves other variables alone', () => {
  for (const explicit of ['300000', '1000000', '150000']) {
    assert.deepEqual(
      resolveClaudeModelContextEnv(500000, { CLAUDE_CODE_MAX_CONTEXT_TOKENS: explicit }),
      {},
      `explicit ${explicit} must win`,
    )
  }
  // 空串 / 纯空白等同未设置
  for (const blank of ['', '   ']) {
    assert.deepEqual(
      resolveClaudeModelContextEnv(500000, { CLAUDE_CODE_MAX_CONTEXT_TOKENS: blank }),
      { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' },
    )
  }
  // 返回值只含这一个变量，其它环境变量不在其内（调用方用展开方式合并）
  assert.deepEqual(resolveClaudeModelContextEnv(500000, { PATH: 'x', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }), {
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000',
  })
  const baseEnv = { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '300000' }
  resolveClaudeModelContextEnv(500000, baseEnv)
  assert.deepEqual(baseEnv, { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '300000' }, 'must not mutate the base environment')
})

test('claude model context env tolerates a missing base environment', () => {
  // 省略 baseEnv 时实现会回退到 process.env。本测试进程可能正跑在 MindCraft 启动的 Claude Code 里
  // （它自己就会声明 CLAUDE_CODE_MAX_CONTEXT_TOKENS），先临时摘掉，断言才只验证“缺省入参”这一行为
  const saved = process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS
  delete process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS
  try {
    assert.deepEqual(resolveClaudeModelContextEnv(500000, undefined), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = saved
  }
  assert.deepEqual(resolveClaudeModelContextEnv(500000, null), { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
})

test('claude agent injects the declared model window into every Claude Code subprocess environment', () => {
  const source = fs.readFileSync(claudeAgentPath, 'utf8')

  assert.match(
    source,
    /buildSystemClaudeEnv,\s*resolveClaudeModelContextEnv,\s*setClaudeConfRef,[\s\S]{0,120}\} = require\('\.\/claude\/environment'\)/,
    'expected claudeAgent to import resolveClaudeModelContextEnv from the environment leaf module',
  )
  assert.match(
    source,
    /function buildClaudeModelContextEnv\(\) \{\s*try \{\s*return resolveClaudeModelContextEnv\(readGlobalSettings\(\)\?\.autoCompactWindow\)/,
    'expected the declared window to come from settings.json autoCompactWindow',
  )

  const bodies = claudeEnvCallBodies(source)
  assert.equal(bodies.length, 2, 'expected exactly two Claude Code subprocess launch sites')
  for (const body of bodies) {
    assert.match(
      body,
      /\.\.\.buildClaudeModelContextEnv\(\),\s*\}$/,
      'every Claude Code subprocess environment must end with the declared model window',
    )
  }
  const trailingComment = String.raw`(?:\/\/[^\n]*\n\s*)?`
  assert.match(bodies[0], new RegExp(String.raw`\.\.\.runtime\.tierEnv,\s*${trailingComment}\.\.\.buildClaudeModelContextEnv\(\),\s*\}$`))
  assert.match(bodies[1], new RegExp(String.raw`\.\.\.tierEnv,\s*${trailingComment}\.\.\.buildClaudeModelContextEnv\(\),\s*\}$`))

  // 主 run：必须在 run 启动的 autoCompactWindow 回填之后再取值（回填默认值 200K → 不声明）
  const refillAt = source.indexOf("logRunLifecycleEvent('claude:settings-autocompact-refill'")
  const mainEnvAt = source.indexOf('buildSystemClaudeEnv({')
  assert.ok(refillAt > 0 && mainEnvAt > refillAt, 'main run env must be built after the autoCompactWindow refill')
})
