'use strict';

/**
 * 错误文本进入 IPC 载荷 / 日志之前的打码（独立验收 TR8 之后补的洞）。
 *
 * CLI 的 stderr 什么 都可能打：网关把鉴权头原样回显、调试输出把环境变量整段打印、
 * 配置文件解析失败时把那一行贴出来。这些文本此前会原样进 system/error 消息、落到
 * 面板状态文件。这里做两层：
 *   1. 精确替换：当前渠道的 API Key 原样出现 → ***
 *   2. 形态兜底：按凭据的常见写法打码——不是当前 Key 也一样（CLI 自己存的凭据、
 *      Basic/Bearer 头、JWT、sk- 前缀、URL 里的 key/token 参数、私钥块）
 * 形态规则宁可多打不可漏打：误伤的只是报错里的一个词，漏掉的是一把钥匙。
 */

/** 私钥块（PEM）：整块替换，避免多行内容在各条规则之间被拆开漏网 */
const PRIVATE_KEY_BLOCK = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g;
/** 鉴权头：Authorization[:=] [Bearer|Basic|…] <凭据>。先于「名字: 值」规则，否则只打掉 Bearer 三个词 */
const AUTH_HEADER = /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:bearer|basic|token|apikey|mac|hmac)?\s*[A-Za-z0-9._~+/=-]{8,}/gi;
/** 裸 JWT（三段 base64url，首段以 eyJ 开头） */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
/** Bearer <token>（不带头名） */
const BEARER_TOKEN = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
/**
 * 「名字: 值 / 名字=值」：名字以 api[_-]?key / token / secret / password / passwd /
 * credential(s) / private[_-]?key 结尾（前面可以带前缀：CODEBUDDY_API_KEY、X-Auth-Token、
 * access_token、client_secret…）。值至少 6 个连续的非空白非引号字符——"password: hunter2"
 * 这种短值不动，"tokens used: 12345" / "tokenId: 12345678" 这种复数 / 另起一个词的结构不匹配。
 */
const NAMED_SECRET = /\b([a-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|credentials?|private[_-]?key)["']?\s*[:=]\s*["']?)([^\s"',;&\\]{6,})/gi;
/** URL 查询串里的凭据参数 */
const URL_SECRET = /([?&](?:key|api[_-]?key|apikey|access[_-]?token|token|sig|signature|secret)=)([^&\s#]{6,})/gi;
/** 带固定前缀的厂商 Key（OpenAI / Anthropic / DeepSeek 等 sk- 形态） */
const PREFIXED_KEY = /\bsk-[A-Za-z0-9_-]{10,}/g;

const MASK = '***';

/**
 * @param {unknown} text
 * @param {string} [secret] 当前渠道的 API Key（原样出现时替换）
 * @returns {string}
 */
function maskCodebuddySecret(text, secret) {
  let out = String(text ?? '');
  if (!out) return out;
  const key = String(secret || '');
  if (key) out = out.split(key).join(MASK);
  if (/PRIVATE KEY-----/.test(out)) out = out.replace(PRIVATE_KEY_BLOCK, MASK);
  if (/authorization/i.test(out)) out = out.replace(AUTH_HEADER, `$1${MASK}`);
  out = out.replace(JWT, MASK);
  out = out.replace(BEARER_TOKEN, `$1 ${MASK}`);
  out = out.replace(NAMED_SECRET, `$1${MASK}`);
  out = out.replace(URL_SECRET, `$1${MASK}`);
  out = out.replace(PREFIXED_KEY, `sk-${MASK}`);
  return out;
}

/**
 * 只保留文本的最后一截（错误信息给用户看的是「为什么失败」，而失败原因几乎总在末尾；
 * CLI 的 stderr 可能是几千行调试输出，整段进 IPC 消息和面板状态文件没有意义）。
 * 按字符截、不按行对齐：截断点那一行可能正是报错本身（一整行 JSON），宁可开头难看也不丢内容。
 * @param {unknown} text
 * @param {number} [maxChars]
 * @returns {string}
 */
function tailOfText(text, maxChars) {
  const out = String(text ?? '');
  if (!Number.isFinite(maxChars) || maxChars <= 0 || out.length <= maxChars) return out;
  return `…${out.slice(-maxChars)}`;
}

module.exports = {
  maskCodebuddySecret,
  tailOfText,
};
