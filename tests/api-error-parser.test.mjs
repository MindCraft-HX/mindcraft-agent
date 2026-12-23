import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isApiErrorMessage,
  parseApiError,
} from '../packages/agent/src/components/agentCommon/utils/apiErrorParser.mjs'

test('parses Antigravity relay proxy 502 UNAVAILABLE (unpacked Go SDK envelope & raw JSON) cleanly without Error 0 / Status / Details noise', () => {
  // 1) AGY CLI Go SDK 解包后的 502 UNAVAILABLE 执行器信封
  const agyUnpacked502 = {
    role: 'assistant',
    text: '\n⚠ agent executor error: generating and executing: Error 502, Message: MindCraft Antigravity relay proxy upstream unavailable (ECONNRESET, retried 2x), Status: UNAVAILABLE, Details: []\n',
  }
  const parsedUnpacked = parseApiError(agyUnpacked502)
  assert.ok(parsedUnpacked)
  assert.equal(parsedUnpacked.isApiError, true)
  assert.equal(parsedUnpacked.category, 'gateway')
  assert.equal(parsedUnpacked.statusCode, 502)
  assert.equal(parsedUnpacked.statusText, 'Bad Gateway')
  assert.equal(parsedUnpacked.errorCode, 'UNAVAILABLE')
  assert.equal(parsedUnpacked.upstreamCode, 'ECONNRESET')
  assert.equal(
    parsedUnpacked.summary,
    'MindCraft Antigravity relay proxy upstream unavailable (ECONNRESET, retried 2x)',
  )
  assert.doesNotMatch(parsedUnpacked.summary, /Error\s+\d+|Status:|Details:\s*\[\]/i)
  assert.match(parsedUnpacked.hint, /回环桥|反代网关/)

  const rawUnpackedObj = JSON.parse(parsedUnpacked.formattedRaw)
  assert.equal(rawUnpackedObj.status, '502 Bad Gateway')
  assert.equal(rawUnpackedObj.error.code, 502)
  assert.equal(rawUnpackedObj.error.status, 'UNAVAILABLE')
  assert.equal(rawUnpackedObj.error.reason, 'ECONNRESET')

  // 2) 回环桥直接返回的 Google RPC + 通用兼容 JSON 结构
  const relayJson502 = {
    type: 'error',
    text: JSON.stringify({
      error: {
        code: 502,
        status: 'UNAVAILABLE',
        type: 'api_error',
        message: 'MindCraft Antigravity relay proxy upstream unavailable (UND_ERR_SOCKET, retried 2x)',
        details: [],
      },
    }),
  }
  const parsedJson = parseApiError(relayJson502)
  assert.ok(parsedJson)
  assert.equal(parsedJson.category, 'gateway')
  assert.equal(parsedJson.statusCode, 502)
  assert.equal(parsedJson.errorCode, 'UNAVAILABLE')
  assert.equal(parsedJson.upstreamCode, 'UND_ERR_SOCKET')
  assert.equal(
    parsedJson.summary,
    'MindCraft Antigravity relay proxy upstream unavailable (UND_ERR_SOCKET, retried 2x)',
  )
  assert.match(parsedJson.hint, /回环桥|反代网关/)
})

test('parses Antigravity relay proxy 504 DEADLINE_EXCEEDED idle timeout and historical legacy Error 0 messages cleanly', () => {
  // 1) 504 DEADLINE_EXCEEDED（AGY Go SDK 解包信封）
  const agy504 = {
    role: 'assistant',
    text: '⚠ agent executor error: generating and executing: Error 504, Message: MindCraft Antigravity relay proxy upstream idle timeout, Status: DEADLINE_EXCEEDED, Details: []',
  }
  const parsed504 = parseApiError(agy504)
  assert.ok(parsed504)
  assert.equal(parsed504.category, 'gateway')
  assert.equal(parsed504.statusCode, 504)
  assert.equal(parsed504.statusText, 'Gateway Timeout')
  assert.equal(parsed504.errorCode, 'DEADLINE_EXCEEDED')
  assert.equal(parsed504.summary, 'MindCraft Antigravity relay proxy upstream idle timeout')
  assert.doesNotMatch(parsed504.summary, /Status:|Details:\s*\[\]/i)
  assert.match(parsed504.hint, /空闲超时/)

  // 2) 504 DEADLINE_EXCEEDED（标准 JSON 载荷）
  const json504 = parseApiError({
    isError: true,
    text: JSON.stringify({
      error: {
        code: 504,
        status: 'DEADLINE_EXCEEDED',
        type: 'timeout_error',
        message: 'MindCraft Antigravity relay proxy upstream idle timeout',
        details: [],
      },
    }),
  })
  assert.ok(json504)
  assert.equal(json504.category, 'gateway')
  assert.equal(json504.statusCode, 504)
  assert.equal(json504.errorCode, 'DEADLINE_EXCEEDED')
  assert.equal(json504.summary, 'MindCraft Antigravity relay proxy upstream idle timeout')
  assert.match(json504.hint, /空闲超时/)

  // 3) 历史会话已落盘的旧版 `Error 0, Message: MindCraft Antigravity relay proxy request failed, Status: , Details: []`
  const legacyError0 = {
    role: 'assistant',
    text: '⚠ agent executor error: generating and executing: Error 0, Message: MindCraft Antigravity relay proxy request failed, Status: , Details: []',
  }
  assert.equal(isApiErrorMessage(legacyError0), true)
  const parsedLegacy = parseApiError(legacyError0)
  assert.ok(parsedLegacy)
  assert.equal(parsedLegacy.category, 'gateway')
  assert.equal(parsedLegacy.statusCode, 502)
  assert.equal(parsedLegacy.statusText, 'Bad Gateway')
  assert.equal(parsedLegacy.summary, 'MindCraft Antigravity relay proxy request failed')
  assert.doesNotMatch(parsedLegacy.summary, /Error 0|Status:|Details:/i)
  assert.doesNotMatch(parsedLegacy.formattedRaw, /Error 0|Status:\s*,/i)
  assert.match(parsedLegacy.hint, /回环桥|反代网关/)
})
