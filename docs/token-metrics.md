# Token Metrics Notes

> Status: legacy entry point.
> Authoritative contract: `docs/token-metrics-contract.md`.

This file intentionally stays short. The previous long note had stale formulas
and mojibake text, which repeatedly caused fixes to mix turn usage and context
usage. New work must start from `docs/token-metrics-contract.md`.

Current decisions:

- Metrics are split into a provider translation layer, canonical samples/state owners, and a shared presentation layer. UI parity does not imply formula parity.
- Turn metrics (`in/out/cache/duration/cost`) come from normalized provider usage.
- ClaudeCode assistant/message `usage` has two consumers: per-turn
  `in/out/cache` accumulates request samples within one user turn; context uses
  only the latest single usage sample as an estimate.
- CodeX context and turn deltas follow its own token-count/context-window contract; do not copy ClaudeCode rules into CodeX.
- WorkBuddy `usage_update` and `result.usage`, and Antigravity ACP/headless usage, have separate source semantics. Their translators must not reuse ClaudeCode or CodeX totals blindly.
- ACP and headless Antigravity totals are intentionally different; replayed context updates must not overwrite a live turn. Idle session history hydration (`GET_SESSION`) reconstructs `meta.metricsSnapshot` (`contextUsed` / `contextSize` and latest turn tokens) in the main process (`antigravity/usageNormalizer.js` + `antigravity/historyReader.js`) and feeds `adapter.project` without renderer-side raw token formulas.
- Unknown is not zero. Cost/context/cache fields that a provider cannot supply must remain unavailable rather than fabricated.
- ClaudeCode explicit context sources still win by order when newer:
  `compact_boundary` is confirmed; `system context_usage` is defensive if a
  provider emits it. SDK `query.getContextUsage()` exists but must not be used
  for automatic sampling until it is proven non-blocking in the app runtime.
- New-turn context may carry forward only the same session's last confirmed
  `contextUsage/contextWindow`. Do not carry forward previous-turn
  `in/out/cache/duration`.
- Dynamic token animation may only interpolate between real samples. Missing
  provider samples must not be replaced with fake growth.

Cleanup tracker:

- Keep provider raw usage interpretation in main-process adapters/normalizers.
- Do not add renderer-side formulas for `input_tokens`, `cached_input_tokens`,
  `cache_read_input_tokens`, or `cache_creation_input_tokens`.
- If a metric bug regresses three times in the same path, add or update a
  contract test before changing the formula again.
