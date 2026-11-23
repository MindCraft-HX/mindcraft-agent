'use strict';

/**
 * 独立验收 TR8：CLI 的 stderr 可能带着凭据（网关回显的鉴权头、调试输出里的环境变量），
 * 这些文本会进 system/error 消息并落到面板状态文件。进入 IPC 之前必须打码。
 * 纯函数，不启动 CLI、不发请求。
 */

const test = require('node:test')
const assert = require('node:assert/strict')

const { maskCodebuddySecret: mask, tailOfText } = require('../packages/agent/electron/codebuddy/secretMask')

const KEY = 'cb-live-key-7f3a9c2e5b81'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'

test('当前渠道的 API Key 原样出现 → ***（多处、嵌在句子 / JSON / URL / 换行文本里）', () => {
  assert.equal(mask(`request failed for key ${KEY}`, KEY), 'request failed for key ***')
  assert.equal(mask(`${KEY} ... ${KEY}`, KEY), '*** ... ***')
  assert.equal(mask(`{"apiKey":"${KEY}","model":"gpt"}`, KEY), '{"apiKey":"***","model":"gpt"}')
  assert.equal(mask(`GET https://gw.example.com/v1/x?key=${KEY}&a=1`, KEY), 'GET https://gw.example.com/v1/x?key=***&a=1')
  assert.equal(mask(`line1\nline2 ${KEY}\nline3`, KEY), 'line1\nline2 ***\nline3')
})

test('没给 Key / 文本为空时的边界', () => {
  assert.equal(mask('nothing secret here', ''), 'nothing secret here')
  assert.equal(mask('Authorization: Bearer abcdefghijklmnop'), 'Authorization: ***', '没有 Key 也做形态打码')
  assert.equal(mask(null, KEY), '')
  assert.equal(mask(undefined, KEY), '')
  assert.equal(mask(0, KEY), '0')
})

test('鉴权头：Authorization / Proxy-Authorization，各种写法', () => {
  assert.equal(mask(`Authorization: Bearer ${JWT}`), 'Authorization: ***')
  assert.equal(mask('authorization=Basic dXNlcjpwYXNzOjEyMzQ='), 'authorization=***')
  assert.equal(mask('"Authorization":"Bearer abcdefghijkl.mnopqrstuvwxyz.0123456789"'), '"Authorization":"***"')
  assert.equal(mask("Proxy-Authorization: Token abcdefgh12345678"), 'Proxy-Authorization: ***')
  assert.equal(mask('headers: { authorization: \'Bearer siuja8Shae2oojie6Dah\' }'), "headers: { authorization: '***' }")
})

test('裸 JWT 与不带头名的 Bearer', () => {
  assert.equal(mask(`upstream said: ${JWT} is expired`), 'upstream said: *** is expired')
  assert.equal(mask('bearer abcdefghijklmnop.qrstuvwxyz.012345'), 'bearer ***')
})

test('「名字: 值」：环境变量、JSON、查询串里的 Key / token / secret / password', () => {
  assert.equal(mask('CODEBUDDY_API_KEY=Mo8aiFoh9cheit0ju4ie'), 'CODEBUDDY_API_KEY=***')
  assert.equal(mask('{"apiKey":"Mo8aiFoh9cheit0ju4ie","x":1}'), '{"apiKey":"***","x":1}')
  assert.equal(mask("'api_key': 'Mo8aiFoh9cheit0ju4ie'", ), "'api_key': '***'")
  assert.equal(mask('client_secret=Mo8aiFoh9cheit0ju4ie&grant_type=x'), 'client_secret=***&grant_type=x')
  assert.equal(mask('X-Auth-Token: eyJhbGciOiJIUzI1NiJ9', ), 'X-Auth-Token: ***')
  assert.equal(mask('access_token=abcdefgh123456789&refresh_token=zzzzzzzzzzzzzzz'), 'access_token=***&refresh_token=***')
  assert.equal(mask('password: hunter22!'), 'password: ***')
  assert.equal(mask('credentials = "Z2l0bGFiOmdpdGxhYi1wYXQteHl6"'), 'credentials = "***"', '复数形式的 credentials 同样处理')
})

test('URL 查询串里的凭据参数', () => {
  assert.equal(mask('https://gw.example.com/v1?api_key=abcdefgh123456&x=1'), 'https://gw.example.com/v1?api_key=***&x=1')
  assert.equal(mask('https://gw.example.com/v1?key=abcdefgh1234567890#frag'), 'https://gw.example.com/v1?key=***#frag')
  assert.equal(mask('retry url https://a.b/c?x=1&token=abcdefgh123456'), 'retry url https://a.b/c?x=1&token=***')
  assert.equal(mask('https://gw.example.com/v1?monkey=abcdefgh123456'), 'https://gw.example.com/v1?monkey=abcdefgh123456',
    '不是凭据参数名就不动')
})

test('厂商固定前缀的 Key', () => {
  assert.equal(mask('Incorrect API key provided: sk-abcdefghijklmnopqrstuvwx'), 'Incorrect API key provided: sk-***')
  assert.equal(mask('task-123 ran with risk-0123456789'), 'task-123 ran with risk-0123456789', '不是 sk- 前缀')
  assert.equal(mask('key sk-12345 too short'), 'key sk-12345 too short', '太短的不像 Key')
})

test('PEM 私钥块整块打掉', () => {
  const pem = [
    'config parse failed:',
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHd',
    'YW2vbcJPTMGZF5ruQHWmhRTJr8AqfMs9oJtsQIDAQABAoIBA',
    '-----END RSA PRIVATE KEY-----',
    'expected a string',
  ].join('\n')
  assert.equal(mask(pem), 'config parse failed:\n***\nexpected a string')
  assert.equal(mask('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----'), '***')
})

test('常见的非凭据文本不被误伤（报错里的病因要保留）', () => {
  const untouched = [
    'API key not found. Run: codebuddy login or set CODEBUDDY_API_KEY.',
    'Request failed: 401 {"error":{"message":"invalid x-api-key","type":"authentication_error"}}',
    'tokens used: 123456789, cache_read_input_tokens: 987654321',
    'input_tokens: 12345678',
    'tokenId: 12345678',
    "Error: EACCES: permission denied, open 'C:\\Users\\u\\.codebuddy\\config.json'",
    'Session not found: cli-abc12345 (resume failed)',
    'Authorization failed for model gpt-5-codex',
    'secret manager unavailable, falling back to file',
    'credentials: not found in keychain',
    'password: no',
    'cache key: abcdefgh12345678',
    'exited with code 1',
  ]
  for (const text of untouched) {
    assert.equal(mask(text, KEY), text)
    assert.equal(mask(text, ''), text)
  }
})

test('tailOfText：只留最后一截（按字符截，不对齐行），短文本原样', () => {
  assert.equal(tailOfText('short', 10), 'short')
  assert.equal(tailOfText('abcdef', 3), '…def')
  assert.equal(tailOfText('aaa\nbbb\nccc\nddd', 6), '…cc\nddd', '截断点落在半行上也不丢内容')
  assert.equal(tailOfText('abcdef', 0), 'abcdef')
  assert.equal(tailOfText('abcdef', -1), 'abcdef')
  assert.equal(tailOfText('abcdef', undefined), 'abcdef')
  assert.equal(tailOfText(null, 3), '')
  assert.equal(tailOfText(undefined, 3), '')
})
