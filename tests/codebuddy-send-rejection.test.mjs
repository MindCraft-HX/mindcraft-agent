import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import { resolveCodebuddySendRejection } from '../packages/agent/src/components/codeBuddy/utils/sendRejectionModel.mjs'
import { shouldQueueRejectedCodexInput } from '../packages/agent/src/components/codeX/utils/queuedInputFlush.mjs'

/**
 * 上线前审查 D6：真实错误被吞。
 * 修复前主进程对 CLI 缺失 / 版本不兼容走 reject，面板 catch(_) 把一切非排队拒绝
 * 都提示成「CodeBuddy 会话正在运行」。现在主进程回 { accepted:false, reason, error }，
 * 面板按它出文案。本文件锁：提示决策（纯函数）、面板接线、两份 locale、主进程文案。
 */

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
const load = (file) => JSON.parse(fs.readFileSync(new URL(`../src/locales/${file}`, import.meta.url), 'utf8'))

test('D6: a readable reason from the main process is shown verbatim', () => {
  assert.deepEqual(
    resolveCodebuddySendRejection({ accepted: false, reason: 'cli_incompatible', error: 'CodeBuddy CLI v1.2.3 与本应用不兼容：缺少参数 -r/--resume。' }),
    { busy: false, reason: 'cli_incompatible', detail: 'CodeBuddy CLI v1.2.3 与本应用不兼容：缺少参数 -r/--resume。' },
  )
  assert.deepEqual(
    resolveCodebuddySendRejection({ accepted: false, reason: 'cli_not_found', error: '未找到 CodeBuddy CLI' }),
    { busy: false, reason: 'cli_not_found', detail: '未找到 CodeBuddy CLI' },
  )
  // 文本两端空白不算内容
  assert.equal(resolveCodebuddySendRejection({ accepted: false, reason: 'x', error: '  boom  ' }).detail, 'boom')
})

test('D6: an IPC throw surfaces its real message with the Electron invoke wrapper stripped', () => {
  const err = new Error("Error invoking remote method 'codebuddy:agent-query': Error: spawn ENOENT")
  assert.deepEqual(resolveCodebuddySendRejection(null, err), { busy: false, reason: '', detail: 'Error: spawn ENOENT' })
  assert.equal(resolveCodebuddySendRejection(null, 'plain string failure').detail, 'plain string failure')
  assert.equal(resolveCodebuddySendRejection(null, undefined).busy, true)
})

test('D6: without any readable reason the panel keeps its existing busy message', () => {
  // 修复前的唯一文案在「确实只是忙」时继续使用
  assert.deepEqual(
    resolveCodebuddySendRejection({ accepted: false, reason: 'session_already_running' }),
    { busy: true, reason: 'session_already_running', detail: '' },
  )
  assert.deepEqual(resolveCodebuddySendRejection({ accepted: false }), { busy: true, reason: '', detail: '' })
  assert.deepEqual(resolveCodebuddySendRejection(null), { busy: true, reason: '', detail: '' })
  assert.deepEqual(resolveCodebuddySendRejection(undefined, ''), { busy: true, reason: '', detail: '' })
})

test('D6: a reason code with no error text is shown instead of being masked as busy', () => {
  assert.deepEqual(
    resolveCodebuddySendRejection({ accepted: false, reason: 'some_new_reason' }),
    { busy: false, reason: 'some_new_reason', detail: 'some_new_reason' },
  )
})

test('D6: the busy reasons are exactly the ones queued rather than warned', () => {
  // 排队判定（共享的 shouldQueueRejectedCodexInput）先于提示：被排队的 reason 不该走到提示分支
  for (const reason of ['session_already_running', 'session_close_timeout']) {
    assert.equal(shouldQueueRejectedCodexInput({ reason }), true)
    assert.equal(resolveCodebuddySendRejection({ accepted: false, reason }).busy, true)
  }
  for (const reason of ['cli_not_found', 'cli_incompatible', 'cli_probe_failed']) {
    assert.equal(shouldQueueRejectedCodexInput({ reason }), false)
    assert.equal(resolveCodebuddySendRejection({ accepted: false, reason, error: `detail ${reason}` }).busy, false)
  }
})

test('D6: the panel wires the real reason into the warning and no longer swallows the catch', () => {
  const src = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
    + read('packages/agent/src/components/codeBuddy/panelProfile.mjs')
  assert.match(src, /import \{ resolveCodebuddySendRejection \} from '\.\/utils\/sendRejectionModel\.mjs'/)
  // catch 不再是 catch (_)
  assert.match(src, /queryResult = await invoke\('agentQuery', payload\)\s*\n\s*accepted = !queryResult \|\| queryResult\.accepted !== false\s*\n\s*\} catch \(e\) \{\s*\n\s*accepted = false\s*\n\s*queryError = String\(e\?\.message \|\| e \|\| ''\)/)
  assert.match(src, /const rejection = profile\.resolveSendRejection\(queryResult, queryError\)/)
  assert.match(src, /rejection\.busy\s*\n?\s*\?\s*t\(profile\.i18n\.busy\)\s*\n?\s*:\s*t\(profile\.i18n\.sendRejected, \{ reason: rejection\.detail \}\)/)
  // 排队判定仍在提示之前（运行中互斥的行为不变）
  const queueAt = src.indexOf('if (shouldQueueRejectedInput(queryResult)) {')
  const rejectAt = src.indexOf('const rejection = profile.resolveSendRejection(queryResult, queryError)')
  assert.ok(queueAt > 0 && rejectAt > queueAt, 'queue 分支先于提示分支')
  // 「会话正在运行」只剩 busy 兜底这一处，不再是无条件的通用提示
  assert.equal((src.match(/t\(profile\.i18n\.busy\)/g) || []).length, 1)
})

test('D6: agent.codebuddySendRejected exists in both locales with a {reason} slot and no other brand', () => {
  for (const [name, locale] of [['zh-CN', load('zh-CN.json')], ['en', load('en.json')]]) {
    const text = String(locale.agent?.codebuddySendRejected || '')
    assert.match(text, /\{reason\}/, `${name} needs the {reason} slot`)
    // 品牌更名：会话 / agent 叫 WorkBuddy（官方命令行工具才叫 CodeBuddy CLI）
    assert.match(text, /WorkBuddy/, `${name} names the product`)
    assert.doesNotMatch(text, /Codex|Claude|CodeX/i, `${name} brand mismatch`)
    assert.ok(locale.agent?.codebuddyBusy, `${name} keeps the busy fallback`)
  }
})

test('D6: main-process launch-failure messages name the version and the missing flags in both locales', () => {
  const require = createRequire(import.meta.url)
  const locale = require('../packages/agent/electron/localeHelper')
  const keys = ['codebuddy.cliNotFound', 'codebuddy.cliIncompatible', 'codebuddy.cliIncompatibleNoVersion', 'codebuddy.orchLaunchFailed']
  const seen = {}
  for (const loc of ['zh', 'en']) {
    locale.setLocale(loc)
    const incompatible = locale.t('codebuddy.cliIncompatible', { version: '1.2.3', missing: '-r/--resume' })
    assert.match(incompatible, /v1\.2\.3/)
    assert.match(incompatible, /-r\/--resume/)
    assert.doesNotMatch(incompatible, /\{version\}|\{missing\}/, `${loc}: all slots filled`)
    assert.match(locale.t('codebuddy.cliIncompatibleNoVersion', { missing: '-p/--print' }), /-p\/--print/)
    assert.match(locale.t('codebuddy.cliNotFound'), /CodeBuddy/)
    assert.match(locale.t('codebuddy.orchLaunchFailed', { reason: 'boom' }), /boom/)
    for (const key of keys) {
      const text = locale.t(key, { version: '1', missing: 'm', reason: 'r' })
      assert.notEqual(text, key, `${loc} missing ${key}`)
      assert.doesNotMatch(text, /Codex|Claude|CodeX/i, `${loc} ${key} brand mismatch`)
      seen[key] = (seen[key] || 0) + 1
    }
  }
  locale.setLocale('zh')
  assert.deepEqual(Object.values(seen), keys.map(() => 2), '每条文案 zh / en 都有')
})
