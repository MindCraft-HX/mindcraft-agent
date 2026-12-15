'use strict';

/** Mask credentials before CLI error text reaches IPC payloads or logs. */

const PRIVATE_KEY_BLOCK = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g;
const AUTH_HEADER = /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:bearer|basic|token|apikey|mac|hmac)?\s*[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER_TOKEN = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const NAMED_SECRET = /\b([a-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|credentials?|private[_-]?key)["']?\s*[:=]\s*["']?)([^\s"',;&\\]{6,})/gi;
const URL_SECRET = /([?&](?:key|api[_-]?key|apikey|access[_-]?token|token|sig|signature|secret)=)([^&\s#]{6,})/gi;
const PREFIXED_KEY = /\bsk-[A-Za-z0-9_-]{10,}/g;
const MASK = '***';

function maskSecret(text, secret) {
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

function tailOfText(text, maxChars) {
  const out = String(text ?? '');
  if (!Number.isFinite(maxChars) || maxChars <= 0 || out.length <= maxChars) return out;
  return `…${out.slice(-maxChars)}`;
}

module.exports = { maskSecret, tailOfText };
