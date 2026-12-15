'use strict';

const { PERMISSION_OPTION_KINDS, PERMISSION_OUTCOMES } = require('./acpSchema');

const PERMISSION_POLICIES = Object.freeze({
  ALLOW: 'allow',
  DENY: 'deny',
  CALLBACK: 'callback',
});

function selectedOutcome(optionId) {
  return { outcome: { outcome: PERMISSION_OUTCOMES.SELECTED, optionId } };
}

function cancelledOutcome() {
  return { outcome: { outcome: PERMISSION_OUTCOMES.CANCELLED } };
}

function optionIdFor(options, preferredKinds) {
  for (const kind of preferredKinds) {
    const match = options.find(option => option?.kind === kind);
    if (match && typeof match.optionId === 'string') return match.optionId;
  }
  return null;
}

/**
 * session/request_permission 策略与挂起请求登记表。
 * 此模块只返回 result 的内容，JSON-RPC id 与信封由连接层处理。
 */
class AcpPermissionHandler {
  constructor({ policy = PERMISSION_POLICIES.DENY, onRequest } = {}) {
    if (!Object.values(PERMISSION_POLICIES).includes(policy)) {
      throw new TypeError(`Unknown permission policy: ${policy}`);
    }
    if (policy === PERMISSION_POLICIES.CALLBACK && typeof onRequest !== 'function') {
      throw new TypeError('Permission callback policy requires onRequest');
    }
    this.policy = policy;
    this.onRequest = onRequest;
    this.pending = new Map();
  }

  handle(params = {}, context = {}) {
    if (this.policy !== PERMISSION_POLICIES.CALLBACK) {
      const allow = this.policy === PERMISSION_POLICIES.ALLOW;
      const optionId = optionIdFor(params.options || [], allow
        ? [PERMISSION_OPTION_KINDS.ALLOW_ONCE, PERMISSION_OPTION_KINDS.ALLOW_ALWAYS]
        : [PERMISSION_OPTION_KINDS.REJECT_ONCE, PERMISSION_OPTION_KINDS.REJECT_ALWAYS]);
      return Promise.resolve(optionId ? selectedOutcome(optionId) : cancelledOutcome());
    }

    let resolve;
    const resultPromise = new Promise(done => { resolve = done; });
    const sessionId = String(params.sessionId || '');
    const key = `${typeof context.id}:${JSON.stringify(context.id)}:${this.pending.size}`;
    const entry = {
      key,
      sessionId,
      resolve,
      settled: false,
      publicRequest: null,
    };
    const finish = outcome => {
      if (entry.settled) return false;
      entry.settled = true;
      this.#remove(entry);
      resolve(outcome);
      return true;
    };
    const publicRequest = {
      id: context.id,
      sessionId: params.sessionId,
      toolCall: params.toolCall,
      options: params.options || [],
      params,
      get settled() { return entry.settled; },
      respond: optionId => {
        if (entry.settled) return false;
        if (!publicRequest.options.some(option => option?.optionId === optionId)) {
          throw new RangeError(`Unknown permission optionId: ${optionId}`);
        }
        return finish(selectedOutcome(optionId));
      },
      cancel: () => finish(cancelledOutcome()),
    };
    entry.publicRequest = publicRequest;
    this.pending.set(key, entry);

    let decision;
    try { decision = this.onRequest(publicRequest); } catch (_) {
      finish(cancelledOutcome());
      return resultPromise;
    }
    if (decision && typeof decision.then === 'function') {
      Promise.resolve(decision).then(
        value => this.#applyDecision(entry, value, finish),
        () => finish(cancelledOutcome()),
      );
    } else {
      this.#applyDecision(entry, decision, finish);
    }
    return resultPromise;
  }

  getPendingRequests(sessionId) {
    const expected = sessionId === undefined ? null : String(sessionId || '');
    return [...this.pending.values()]
      .filter(entry => expected === null || entry.sessionId === expected)
      .map(entry => entry.publicRequest);
  }

  cancelSession(sessionId) {
    const expected = String(sessionId || '');
    let count = 0;
    for (const entry of [...this.pending.values()]) {
      if (entry.sessionId !== expected) continue;
      if (entry.publicRequest.cancel()) count += 1;
    }
    return count;
  }

  cancelAll() {
    let count = 0;
    for (const entry of [...this.pending.values()]) {
      if (entry.publicRequest.cancel()) count += 1;
    }
    return count;
  }

  #applyDecision(entry, decision, finish) {
    if (entry.settled || decision === undefined) return;
    if (decision === null || decision?.outcome === PERMISSION_OUTCOMES.CANCELLED) {
      finish(cancelledOutcome());
      return;
    }
    const optionId = typeof decision === 'string' ? decision : decision?.optionId;
    if (optionId && entry.publicRequest.options.some(option => option?.optionId === optionId)) {
      finish(selectedOutcome(optionId));
    } else {
      // 非法 UI 决策不能让 agent 永久等待，也不能被当成允许。
      finish(cancelledOutcome());
    }
  }

  #remove(entry) {
    this.pending.delete(entry.key);
  }
}

module.exports = {
  AcpPermissionHandler,
  PERMISSION_POLICIES,
  selectedOutcome,
  cancelledOutcome,
  optionIdFor,
};
