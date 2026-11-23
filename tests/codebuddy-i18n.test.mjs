import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * CodeBuddy 面板的文案核对（上线前审查 D11 / P3-10 的回归测试）。
 *
 * 1. 面板源码里出现的每个 i18n key 在 zh-CN / en 两份文案里都存在且非空
 * 2. 面板不得借用其它 agent 的品牌文案（"Codex 安装成功" / "手动输入 claude 路径" /
 *    "CodeX 正在自动压缩上下文" 这类 key 存在但指向别的产品的文案）
 * 3. 不再出现写死的中文兜底文案（'执行异常'）
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_DIR = path.join(ROOT, 'packages/agent/src/components/codeBuddy')
const locales = {
  zh: JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/zh-CN.json'), 'utf8')),
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en.json'), 'utf8')),
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(vue|js|mjs)$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = walk(PANEL_DIR).map((file) => ({
  file: path.relative(ROOT, file).replace(/\\/g, '/'),
  source: fs.readFileSync(file, 'utf8'),
}))

function lookup(dict, key) {
  return key.split('.').reduce((node, part) => (
    node && typeof node === 'object' ? node[part] : undefined
  ), dict)
}

/** 面板源码里出现的全部 i18n key：t('x') / $t('x') / compact-*-key="x" / 形如 agent.x、settings.x、common.x 的字符串字面量 */
function extractKeys(source) {
  const keys = new Set()
  for (const m of source.matchAll(/(?<![\w$])\$?t\(\s*'([A-Za-z0-9_.]+)'\s*[,)}]/g)) keys.add(m[1])
  for (const m of source.matchAll(/(?:compact-hint-key|compacting-key)="([A-Za-z0-9_.]+)"/g)) keys.add(m[1])
  for (const m of source.matchAll(/['"`]((?:agent|settings|common)\.[A-Za-z0-9_.]+)['"`]/g)) keys.add(m[1])
  return [...keys]
}

test('D11: 面板用到的每个 i18n key 在 zh-CN / en 里都存在且非空', () => {
  const problems = []
  let checked = 0
  for (const { file, source } of files) {
    for (const key of extractKeys(source)) {
      checked += 1
      for (const [lang, dict] of Object.entries(locales)) {
        const value = lookup(dict, key)
        if (typeof value !== 'string' || !value.trim()) {
          problems.push(`${lang} 缺少 ${key}（${file}）`)
        }
      }
    }
  }
  assert.ok(checked > 100, `应核对到足够多的 key（实际 ${checked}），提取规则失效时这里先报`)
  assert.deepEqual(problems, [])
})

test('D11: 面板不再借用其它 agent 的品牌文案', () => {
  // 这些 key 存在，但文案写的是 Codex / Claude / CodeX
  const OTHER_BRAND_KEYS = [
    /^settings\.codex/,
    /^settings\.claude/,
    'settings.manualPath',
    'settings.newVersionMsg',
    /^agent\.codexAutoCompact/,
  ]
  const offenders = []
  for (const { file, source } of files) {
    for (const key of extractKeys(source)) {
      if (OTHER_BRAND_KEYS.some((re) => (typeof re === 'string' ? key === re : re.test(key)))) {
        offenders.push(`${key}（${file}）`)
      }
    }
  }
  assert.deepEqual(offenders, [])

  // CodeBuddy 专属 key 的文案必须是 CodeBuddy 品牌
  for (const key of [
    'settings.codebuddyInstallSuccess', 'settings.codebuddyInstallSuccessRefresh',
    'settings.codebuddyNewVersionMsg', 'settings.codebuddyUpdatedTo', 'settings.codebuddyUpdateCompleteRefresh',
    'settings.codebuddyManualPath',
    'agent.codebuddyAutoCompactDesc', 'agent.codebuddyAutoCompacting',
    'agent.codebuddySendRejected', 'agent.codebuddyDeleteFailed', 'agent.codebuddyPersistFailed',
    'agent.codebuddyHistoryLoadFailed', 'agent.codebuddyHistoryTailOnly',
    'agent.codebuddyQueuedWithAttachments',
  ]) {
    for (const [lang, dict] of Object.entries(locales)) {
      const value = lookup(dict, key)
      assert.match(value, /codebuddy/i, `${lang} ${key} 应写明 CodeBuddy`)
      assert.doesNotMatch(value, /Codex|CodeX|Claude|ChatGPT/i, `${lang} ${key} 不得出现别的品牌`)
    }
  }
})

test('D11: 错误气泡的兜底文案不再写死中文（走 i18n）', () => {
  const stream = files.find((f) => f.file.endsWith('composables/useCodebuddyAgentStream.js'))
  const panel = files.find((f) => f.file.endsWith('codeBuddy/index.vue'))
  assert.ok(stream && panel)
  assert.doesNotMatch(stream.source, /'执行异常'/)
  assert.match(stream.source, /errorText/, 'composable 应接受面板传入的兜底文案')
  assert.match(panel.source, /errorText: \(\) => t\('agent\.codebuddyExecError'\)/)
})

test('D11: 复用的 codeX MessageList 品牌外观有默认值，codeBuddy 面板显式传入自己的', () => {
  const list = fs.readFileSync(
    path.join(ROOT, 'packages/agent/src/components/codeX/components/messages/MessageList.vue'),
    'utf8',
  )
  // 默认值 = codeX 原样（不传时渲染结果不变）
  assert.match(list, /emptyIconClass: \{ type: String, default: 'mindcraft-flow-win-iconfont icon-mindcraft-codex1' \}/)
  assert.match(list, /emptyTitle: \{ type: String, default: 'Codex' \}/)
  assert.match(list, /thinkingAvatarClass: \{ type: String, default: 'gpt-avatar icon iconfont icon-ChatGPT' \}/)
  assert.match(list, /class="empty-icon" :class="emptyIconClass"/)
  assert.match(list, /class="assistant-avatar" :class="thinkingAvatarClass"/)
  // codeX 自己不传 → 仍是默认外观
  const codex = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/codeX/index.vue'), 'utf8')
  assert.doesNotMatch(codex, /empty-icon-class|empty-title=|thinking-avatar-class/)
  // codeBuddy 面板传入
  const panel = files.find((f) => f.file.endsWith('codeBuddy/index.vue')).source
  const start = panel.indexOf('<MessageList')
  const tag = panel.slice(start, panel.indexOf('/>', start))
  assert.match(tag, /empty-icon-class="[^"]*icon-mindcraft-kaifazhepingtai"/)
  assert.match(tag, /empty-title="CodeBuddy"/)
  assert.match(tag, /thinking-avatar-class="[^"]*icon-mindcraft-kaifazhepingtai"/)
  assert.doesNotMatch(tag, /codex1|ChatGPT/)
})
