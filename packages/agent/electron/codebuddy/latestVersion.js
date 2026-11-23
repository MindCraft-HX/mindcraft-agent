'use strict';

/**
 * 查询 CodeBuddy CLI 的最新版本号（npm registry：镜像站优先，官方源兜底）。
 *
 * 上线前审查 E3：原来的 https.get 没有任何时限——网络不通 / DNS 挂起时，设置页的
 * 「检查更新」永远停在「检查中」；状态码也不看（404 / 5xx 一律报「解析失败」）。
 * 这里给每次请求和整体都加上时限，检查状态码与响应体大小。
 *
 * 本模块不依赖 electron，https 实现由参数注入（单测用假实现，不发真实请求）。
 */

/** 镜像站优先（国内网络），任何失败（超时 / 状态码 / 解析）都换下一个源 */
const REGISTRY_URLS = [
  'https://registry.npmmirror.com/@tencent-ai/codebuddy-code/latest',
  'https://registry.npmjs.org/@tencent-ai/codebuddy-code/latest',
];
/** 单次请求的时限（建连 / 首字节 / 停顿共用——到点即判超时） */
const PER_REQUEST_TIMEOUT_MS = 5000;
/** 整体上限（含所有源）：用户点一次「检查更新」最多等这么久 */
const TOTAL_TIMEOUT_MS = 8000;
/** /latest 的 JSON 只有几百字节；超过这个大小说明拿到的不是预期内容 */
const MAX_BODY_BYTES = 256 * 1024;

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** 单个 URL： resolves 解析后的 JSON；任何失败都 reject（带 code） */
function fetchJsonFrom(https, url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const settle = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };
    const fail = (err) => {
      settle(reject, err);
      try { req.destroy(); } catch (_) {}
    };
    timer = setTimeout(() => {
      fail(makeError('ETIMEDOUT', `timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) {
        const err = makeError('ERR_HTTP_STATUS', `HTTP ${res.statusCode}`);
        // 把响应体读掉再断开，不让套接字吊着
        try { res.resume(); } catch (_) {}
        fail(err);
        return;
      }
      let data = '';
      let bytes = 0;
      try { res.setEncoding('utf8'); } catch (_) {}
      res.on('data', (chunk) => {
        bytes += Buffer.byteLength(String(chunk));
        if (bytes > MAX_BODY_BYTES) {
          fail(makeError('ERR_BODY_TOO_LARGE', 'response body too large'));
          return;
        }
        data += chunk;
      });
      res.on('end', () => {
        try {
          settle(resolve, JSON.parse(data));
        } catch (_) {
          settle(reject, makeError('ERR_PARSE', 'parse failed'));
        }
      });
      res.on('error', (err) => fail(err));
      res.on('aborted', () => fail(makeError('ERR_ABORTED', 'response aborted')));
    });
    req.on('error', (err) => settle(reject, err));
  });
}

/** 错误 → 对外的原因码（IPC 层据此取提示文案） */
function classifyError(err) {
  const code = String(err?.code || '');
  if (code === 'ETIMEDOUT') return 'timeout';
  if (code === 'ERR_PARSE') return 'parse';
  return 'network';
}

/**
 * @param {object} [options]
 * @param {object} [options.https]              Node https 模块（测试注入）
 * @param {string[]} [options.urls]             依次尝试的源
 * @param {number} [options.totalTimeoutMs]     整体时限
 * @param {number} [options.perRequestTimeoutMs] 单次请求时限（要小于整体时限，
 *                                              第一个源挂住时第二个源才有机会）
 * @returns {Promise<{ ok: true, version: string } | { ok: false, reason: 'timeout'|'parse'|'network', error: string }>}
 */
async function fetchCodebuddyLatestVersion({
  https = require('https'),
  urls = REGISTRY_URLS,
  totalTimeoutMs = TOTAL_TIMEOUT_MS,
  perRequestTimeoutMs = PER_REQUEST_TIMEOUT_MS,
} = {}) {
  const deadline = Date.now() + totalTimeoutMs;
  let lastError = makeError('ETIMEDOUT', 'no registry to query');
  for (const url of urls) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      lastError = makeError('ETIMEDOUT', `timeout after ${totalTimeoutMs}ms`);
      break;
    }
    try {
      const json = await fetchJsonFrom(https, url, Math.min(perRequestTimeoutMs, remaining));
      const version = json && typeof json.version === 'string' ? json.version.trim() : '';
      // 没有 version 的 200 响应不算成功：换下一个源，别让用户看到「失败：」后面空着
      if (version) return { ok: true, version };
      lastError = makeError('ERR_PARSE', 'registry response has no version field');
    } catch (err) {
      lastError = err;
    }
  }
  return {
    ok: false,
    reason: classifyError(lastError),
    error: String(lastError?.message || lastError),
  };
}

module.exports = {
  REGISTRY_URLS,
  PER_REQUEST_TIMEOUT_MS,
  TOTAL_TIMEOUT_MS,
  fetchCodebuddyLatestVersion,
};
