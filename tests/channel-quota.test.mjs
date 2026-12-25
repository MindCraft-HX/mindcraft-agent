import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { computed, effectScope, nextTick, ref, watch } from 'vue'
import { checkStyle, checkTemplate, loadLocales, loadSfc, read, renderComponent, textOf, translateWith } from './helpers/sfc-ssr.mjs'
import { useComposerCommands } from '../packages/agent/src/components/agentCommon/composables/useComposerCommands.js'
import { hasProfileIpc } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'

const require = createRequire(import.meta.url)
const {
  CLAUDE_CHANNELS,
  CODEX_CHANNELS,
  CODEBUDDY_CHANNELS,
  getChannelGroup,
} = require('../packages/agent/shared/ipcChannels.js')
const { createAgentBridge } = require('../packages/agent/preload/index.js')
const {
  MAX_QUOTA_WINDOW_MODELS,
  collectQuotaItemSupportedModels,
  createChannelQuotaService,
  formatQuotaModelName,
  inferQuotaPoolProvider,
  normalizeQuotaModelForms,
  parseCashBalancePayload,
  parseCloudCodeQuotaPayload,
  parseKimiCodingPayload,
  parseMinimaxCodingPayload,
  parseZhipuCodingPayload,
  resolveQuotaPoolItemProvider,
  resolveQuotaRoute,
  scoreQuotaPoolMatch,
  scrubQuotaText,
  selectQuotaPoolItem,
  sortQuotaModels,
} = require('../packages/agent/electron/shared/channelQuota.js')

test('resolveQuotaRoute routes Coding Plan, MindCraft, cash balance, account and unsupported channels', () => {
  assert.equal(
    resolveQuotaRoute({ provider: 'claude', authMode: 'apiKey', baseUrl: 'https://api.kimi.com/coding/', hasKey: true }).adapter,
    'kimi-coding-plan',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'codex', authMode: 'apiKey', baseUrl: 'https://api.kimi.com/coding/v1', hasKey: true }).quotaUrl,
    'https://api.kimi.com/coding/v1/usages',
  )

  const zhipuCn = resolveQuotaRoute({ provider: 'claude', authMode: 'apiKey', baseUrl: 'https://open.bigmodel.cn/api/anthropic', hasKey: true })
  assert.equal(zhipuCn.adapter, 'zhipu-coding-plan')
  assert.equal(zhipuCn.quotaUrl, 'https://open.bigmodel.cn/api/monitor/usage/quota/limit')
  assert.equal(zhipuCn.resetCardsUrl, 'https://open.bigmodel.cn/api/biz/customer-package-reset/list?targetType=PERSONAL')

  const zhipuIntl = resolveQuotaRoute({ provider: 'codex', authMode: 'apiKey', baseUrl: 'https://api.z.ai/api/paas/v4', hasKey: true })
  assert.equal(zhipuIntl.adapter, 'zhipu-coding-plan')
  assert.equal(zhipuIntl.origin, 'https://api.z.ai')

  assert.equal(
    resolveQuotaRoute({ provider: 'claude', authMode: 'apiKey', baseUrl: 'https://api.minimaxi.com/anthropic', hasKey: true }).adapter,
    'minimax-coding-plan',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'antigravity', authMode: 'apiKey', baseUrl: 'https://api.mindcraft.com.cn/antigravity', hasKey: true }).adapter,
    'mindcraft-internal-antigravity',
  )
  for (const provider of ['claude', 'codex', 'antigravity', 'codebuddy']) {
    const codingPlanRoute = resolveQuotaRoute({
      provider,
      authMode: 'apiKey',
      baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1/',
      hasKey: true,
    })
    assert.equal(codingPlanRoute.adapter, 'mindcraft-internal-antigravity', `${provider} codingplan_v1 must not fall into mindcraft-balance`)
    assert.equal(codingPlanRoute.quotaUrl, 'https://api.mindcraft.com.cn/codingplan_v1/quotas')
    assert.equal(codingPlanRoute.fallbackQuotaUrl, 'https://api.mindcraft.com.cn/antigravity/quotas')
    assert.equal(codingPlanRoute.proxyBase, 'https://api.mindcraft.com.cn/antigravity')
  }
  assert.equal(
    resolveQuotaRoute({ provider: 'codex', authMode: 'apiKey', baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1/responses', hasKey: true }).adapter,
    'mindcraft-internal-antigravity',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'codex', authMode: 'apiKey', baseUrl: 'https://api.mindcraft.com.cn/v1', hasKey: true }).adapter,
    'mindcraft-balance',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'claude', authMode: 'apiKey', baseUrl: 'https://api.deepseek.com/anthropic', hasKey: true }).adapter,
    'deepseek-balance',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'codex', authMode: 'apiKey', baseUrl: 'https://api.moonshot.cn/v1', hasKey: true }).adapter,
    'moonshot-balance',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'antigravity', authMode: 'account', baseUrl: '', hasKey: false }).adapter,
    'antigravity-account',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'codebuddy', authMode: 'account', baseUrl: '', hasKey: false }).adapter,
    'codebuddy-account',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'claude', authMode: 'apiKey', baseUrl: 'https://relay.example.org/v1', hasKey: true }).adapter,
    'unsupported',
  )
  assert.equal(
    resolveQuotaRoute({ provider: 'claude', authMode: 'apiKey', baseUrl: 'https://api.kimi.com/coding/', hasKey: false }).adapter,
    'not-configured',
  )
})

test('parseKimiCodingPayload prioritizes 5h + limit_month_total (ignoring frozen legacy usage), supports legacy limit_7d, and extracts booster wallet', () => {
  // 1. Official new Kimi Coding Plan shape: frozen top-level usage (100/100) + limits[0] + usages.limit_5h + usages.limit_month_total + limit_month_code
  const newShape = parseKimiCodingPayload({
    usage: { limit: '100', remaining: '100', resetTime: '2026-12-27T08:00:39.887490Z' },
    limits: [
      {
        window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
        detail: { limit: '100', used: '18', remaining: '82', resetTime: '2026-12-23T15:00:39.887490Z' },
      },
    ],
    usages: {
      limit_5h: { used_ratio: 0.1834, reset_time: '2026-12-23T15:00:39Z' },
      limit_month_total: { used_ratio: 0.0147, reset_time: '2027-01-19T08:00:39Z' },
      limit_month_code: { used_ratio: 0.0147, reset_time: '2027-01-19T08:00:39Z' },
    },
    booster_wallet: {
      status: 'STATUS_ENABLED',
      combinedMoneyLeft: { currency: 'CNY', priceInCents: '2550' },
    },
  }, { channelName: 'kimi-codingplan' })

  assert.equal(newShape.ok, true)
  assert.equal(newShape.kind, 'windowed_plan')
  assert.equal(newShape.planName, 'Kimi Coding Plan')
  assert.equal(newShape.windows.length, 2)
  assert.equal(newShape.windows[0].id, 'five_hour')
  assert.equal(newShape.windows[0].windowType, 'five_hour')
  assert.equal(newShape.windows[0].usedPercent, 18.3)
  assert.equal(newShape.windows[0].remainingPercent, 81.7)
  assert.equal(newShape.windows[0].usedValue, 18)
  assert.equal(newShape.windows[0].limitValue, 100)
  assert.equal(newShape.windows[1].id, 'total_limit')
  assert.equal(newShape.windows[1].windowType, 'total_limit')
  assert.equal(newShape.windows[1].cycleKind, '')
  assert.equal(newShape.windows[1].usedPercent, 1.5)
  assert.equal(newShape.windows[1].remainingPercent, 98.5)
  assert.equal(newShape.windows[1].resetsAt, '2027-01-19T08:00:39.000Z')
  assert.equal(
    newShape.windows.some(w => w.windowType === 'weekly_limit' || w.cycleKind === '7d'),
    false,
    'must ignore deprecated frozen top-level usage when limit_month_total is present',
  )
  assert.equal(newShape.wallet?.reported, true)
  assert.equal(newShape.wallet?.enabled, true)
  assert.equal(newShape.wallet?.balanceText, '¥25.50')

  // 2. Legacy compatibility: explicit limit_7d without limit_month_* still yields weekly_limit (7d)
  const legacy7d = parseKimiCodingPayload({
    usage: { limit: '100', used: '2', remaining: '98', resetTime: '2026-12-27T08:00:39.887Z' },
    limits: [
      {
        window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
        detail: { limit: '100', used: '9', remaining: '91', resetTime: '2026-12-22T04:00:39.887Z' },
      },
    ],
    usages: {
      limit_5h: { used_ratio: 0.094, reset_time: '2026-12-22T04:00:39Z' },
      limit_7d: { used_ratio: 0.019, reset_time: '2026-12-27T08:00:39Z' },
    },
  }, { channelName: 'kimi-legacy' })
  assert.equal(legacy7d.ok, true)
  assert.equal(legacy7d.windows.length, 2)
  assert.equal(legacy7d.windows[0].windowType, 'five_hour')
  assert.equal(legacy7d.windows[0].usedPercent, 9.4)
  assert.equal(legacy7d.windows[1].windowType, 'weekly_limit')
  assert.equal(legacy7d.windows[1].cycleKind, '7d')
  assert.equal(legacy7d.windows[1].usedPercent, 1.9)

  // 3. Fallback when neither limit_month_* nor limit_7d is present: top-level usage maps to total_limit, not 7d
  const usageOnlyFallback = parseKimiCodingPayload({
    usage: { limit: '100', used: '12', remaining: '88', resetTime: '2027-01-19T08:00:39Z' },
  })
  assert.equal(usageOnlyFallback.ok, true)
  assert.equal(usageOnlyFallback.windows.length, 1)
  assert.equal(usageOnlyFallback.windows[0].id, 'total_limit')
  assert.equal(usageOnlyFallback.windows[0].windowType, 'total_limit')
  assert.equal(usageOnlyFallback.windows[0].cycleKind, '')
  assert.equal(usageOnlyFallback.windows[0].usedPercent, 12)

  const disabledWalletResult = parseKimiCodingPayload({
    usages: {
      limit_5h: { used_ratio: 0.12, reset_time: '2026-12-22T04:00:39Z' },
      limit_month_total: { used_ratio: 0.05, reset_time: '2027-01-19T08:00:39Z' },
    },
    booster_wallet: {
      status: 'STATUS_DISABLED',
      combinedMoneyLeft: { currency: 'PRICE_CURRENCY_CNY', priceInCents: '0' },
    },
  })
  assert.equal(disabledWalletResult.wallet?.reported, true, 'disabled booster_wallet is preserved so UI shows status + ¥0.00')
  assert.equal(disabledWalletResult.wallet?.enabled, false)
  assert.equal(disabledWalletResult.wallet?.currency, 'CNY')
  assert.equal(disabledWalletResult.wallet?.balanceText, '¥0.00')
})

test('parseZhipuCodingPayload maps plan tier, classifies 5h/weekly by unit, parses reset cards and catches HTTP 200 business 401', () => {
  const okResult = parseZhipuCodingPayload({
    code: 200,
    success: true,
    data: {
      level: 'max',
      limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 28000, currentValue: 0, remaining: 28000, percentage: 0 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 140029, remaining: 0, percentage: 100, nextResetTime: 1798082591993 },
      ],
    },
  }, {
    code: 200,
    success: true,
    data: {
      targetType: 'PERSONAL',
      fiveHourResets: [
        { recordId: 1, available: true, expireTime: 1798500000000 },
        { recordId: 2, available: false, expireTime: 1798400000000 },
      ],
      weekResets: [],
      lastWeekResetTime: '2026-12-03 11:23:12',
    },
  }, { channelName: 'GLM-CodingPlan' })

  assert.equal(okResult.ok, true)
  assert.equal(okResult.planName, 'GLM Coding Plan')
  assert.equal(okResult.planTier, 'Max')
  assert.equal(okResult.windows.length, 2)
  assert.equal(okResult.windows[0].windowType, 'five_hour')
  assert.equal(okResult.windows[0].usedPercent, 0)
  assert.equal(okResult.windows[0].inactive, true)
  assert.equal(okResult.windows[0].limitValue, 28000)
  assert.equal(okResult.windows[1].windowType, 'weekly_limit')
  assert.equal(okResult.windows[1].usedPercent, 100)
  assert.equal(okResult.windows[1].limitValue, 140000)
  assert.equal(okResult.resetCards?.reported, true)
  assert.equal(okResult.resetCards?.items[0].availableCount, 1)
  assert.equal(okResult.resetCards?.items[1].availableCount, 0)

  const failResult = parseZhipuCodingPayload({
    code: 401,
    msg: '令牌已过期或验证不正确',
    success: false,
  }, null, { channelName: 'Zhipu-Payg' })

  assert.equal(failResult.ok, false)
  assert.equal(failResult.reason, 'auth_or_plan_mismatch')
  assert.equal(failResult.error, '令牌已过期或验证不正确')
})

test('parseMinimaxCodingPayload inverts remaining percent to usedPercent and gates weekly window by status', () => {
  const result = parseMinimaxCodingPayload({
    base_resp: { status_code: 0, status_msg: '' },
    plan_name: 'Pro',
    model_remains: [
      { model_name: 'video', current_interval_remaining_percent: 10 },
      {
        model_name: 'general',
        current_interval_remaining_percent: 64.5,
        end_time: 1756812345000,
        current_weekly_status: 3,
        current_weekly_remaining_percent: 100,
      },
    ],
  })

  assert.equal(result.ok, true)
  assert.equal(result.planTier, 'Pro')
  assert.equal(result.windows.length, 1)
  assert.equal(result.windows[0].usedPercent, 35.5)
  assert.equal(result.windows[0].remainingPercent, 64.5)
})

test('parseCloudCodeQuotaPayload supports mindcraft-drf internal_key_quotas snapshot and cloudcode groups/models', () => {
  const internalSnapshot = parseCloudCodeQuotaPayload({
    items: [{
      id: 'auth-1',
      name: 'su***@example.com',
      plan_type: 'g1-ultra-tier',
      plan_label: 'Google AI Ultra',
      current_tier_type: 'standard-tier',
      current_tier_label: 'Antigravity',
      quotas: [
        { family: 'gemini', label: 'Gemini 模型', window: '5h', remaining_percent: 93.3, reset_at: '2026-12-22T05:27:10Z', model_count: 4 },
        { family: 'partner', label: 'Claude / GPT', window: '5h', remaining_percent: 80, reset_at: '2026-12-22T05:45:38Z', model_count: 2 },
      ],
      weekly_quotas: [
        { family: 'partner', label: 'Claude / GPT', window: 'weekly', remaining_percent: 72.5, reset_at: '2026-12-29T06:14:11Z' },
      ],
      reset_cards_reported: true,
      reset_cards: [
        { display_label: 'Weekly quota reset', remaining_count: 2, expires_at: '2027-01-01T00:00:00Z', claimable: true, bucket_ids: ['3p-weekly'] },
      ],
    }],
  }, { adapter: 'mindcraft-internal-antigravity', channelName: 'mindcraft' })

  assert.equal(internalSnapshot.ok, true)
  assert.equal(internalSnapshot.planName, 'Google AI Ultra')
  assert.equal(internalSnapshot.planTier, 'Ultra')
  assert.equal(internalSnapshot.subTierLabel, 'Code Assist: Antigravity')
  assert.equal(internalSnapshot.windows.length, 5)
  assert.deepEqual(
    internalSnapshot.windows.map(w => `${w.windowType}:${w.family}:${w.unavailable ? 'na' : w.usedPercent}`),
    [
      'current_unconfirmed:gemini:6.7',
      'five_hour:gemini:na',
      'five_hour:partner:20',
      'weekly_limit:gemini:na',
      'weekly_limit:partner:27.5',
    ],
  )
  assert.equal(internalSnapshot.resetCards?.items[0].availableCount, 2)

  const cliSnapshot = parseCloudCodeQuotaPayload({
    paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
    models: {
      'gemini-4-pro': { displayName: 'Gemini 4 Pro', quotaInfo: { remainingFraction: 0.6, resetTime: '2026-12-22T06:00:00Z' } },
      'gemini-4-pro-thinking': { displayName: 'Gemini 4 Pro Thinking', quotaInfo: { remainingFraction: 0.6, resetTime: '2026-12-22T06:00:00Z' } },
      'gemini-2.5-flash': { displayName: 'Gemini 2.5 Flash', quotaInfo: { remainingFraction: 0.92, resetTime: '2026-12-22T06:30:00Z' } },
      'claude-sonnet-4-5': { displayName: 'Claude Sonnet 4.5', quotaInfo: { remainingFraction: 0.75, resetTime: '2026-12-22T05:15:00Z' } },
      'gpt-oss-120b': { displayName: 'GPT-OSS 120B', quotaInfo: { remainingFraction: 0.75, resetTime: '2026-12-22T05:15:00Z' } },
    },
  }, { adapter: 'antigravity-account' })

  assert.equal(cliSnapshot.ok, true)
  assert.equal(cliSnapshot.planName, 'Google AI Pro')
  assert.equal(cliSnapshot.planTier, 'Pro')
  const cliUnconfirmed = cliSnapshot.windows.filter(w => w.windowType === 'current_unconfirmed')
  assert.equal(cliUnconfirmed.length, 2, 'Gemini quotaInfo without cycle fields dynamically groups into current_unconfirmed')
  assert.deepEqual(cliUnconfirmed.map(w => w.label), ['Gemini 4 / Pro', 'Gemini 2.5 Flash'])
  assert.equal(cliUnconfirmed[0].usedPercent, 40)
  assert.equal(cliUnconfirmed[0].modelCount, 2)
  assert.equal(cliUnconfirmed[1].usedPercent, 8)
  const cliFive = cliSnapshot.windows.filter(w => w.windowType === 'five_hour')
  assert.equal(cliFive[0].label, 'Gemini')
  assert.equal(cliFive[0].unavailable, true)
  assert.equal(cliFive[1].label, 'Claude / GPT')
  assert.equal(cliFive[1].usedPercent, 25)
})

test('parseCashBalancePayload handles DeepSeek CNY balance and MindCraft unlimited negative points', () => {
  const ds = parseCashBalancePayload({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '226.86', topped_up_balance: '226.86', granted_balance: '0.00' }],
  }, { adapter: 'deepseek-balance', planName: 'DeepSeek API' })
  assert.equal(ds.ok, true)
  assert.equal(ds.kind, 'cash_balance')
  assert.equal(ds.balances[0].totalBalance, '226.86')
  assert.equal(ds.balances[0].unlimited, false)

  const mcUnlimited = parseCashBalancePayload({
    is_available: true,
    balance_infos: [{ currency: 'points', topped_up_balance: -99999 }],
  }, { adapter: 'mindcraft-balance', planName: 'MindCraft API' })
  assert.equal(mcUnlimited.ok, true)
  assert.equal(mcUnlimited.balances[0].unlimited, true)
})

test('service caches 60s TTL, enforces 10s force cooldown, deduplicates concurrent calls, invalidates per provider and never leaks secrets', async () => {
  let clock = 1_000_000
  let fetchCount = 0
  const fakeSecret = 'TEST_ONLY_SYNTHETIC_CREDENTIAL_998877'

  const service = createChannelQuotaService({
    now: () => clock,
    fetchImpl: async (url) => {
      fetchCount += 1
      await new Promise(r => setTimeout(r, 15))
      if (url.includes('deepseek')) {
        return {
          status: 401,
          ok: false,
          headers: new Map(),
          text: async () => `Invalid key ${fakeSecret} for user@example.com`,
        }
      }
      return {
        status: 200,
        ok: true,
        headers: new Map(),
        text: async () => JSON.stringify({
          usages: {
            limit_5h: { used_ratio: 0.25, reset_time: '2026-12-22T04:00:00Z' },
            limit_7d: { used_ratio: 0.1, reset_time: '2026-12-27T08:00:00Z' },
          },
        }),
      }
    },
  })

  // 1. Concurrent deduplication
  const [r1, r2] = await Promise.all([
    service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'c1', baseUrl: 'https://api.kimi.com/coding/', apiKey: fakeSecret }),
    service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'c1', baseUrl: 'https://api.kimi.com/coding/', apiKey: fakeSecret }),
  ])
  assert.equal(fetchCount, 1, 'concurrent calls share one in-flight request')
  assert.equal(r1.ok, true)
  assert.equal(r2.windows[0].usedPercent, 25)

  // 2. 60s TTL cache hit
  clock += 5_000
  const cachedHit = await service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'c1', baseUrl: 'https://api.kimi.com/coding/', apiKey: fakeSecret })
  assert.equal(fetchCount, 1)
  assert.equal(cachedHit.cached, true)

  // 3. Force refresh within 10s cooldown returns cached with cooldownRemainingMs
  const debouncedForce = await service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'c1', baseUrl: 'https://api.kimi.com/coding/', apiKey: fakeSecret, force: true })
  assert.equal(fetchCount, 1)
  assert.equal(debouncedForce.cached, true)
  assert.equal(debouncedForce.cooldownRemainingMs, 5_000)

  // 4. Force refresh after 10s cooldown hits upstream
  clock += 6_000
  const freshForce = await service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'c1', baseUrl: 'https://api.kimi.com/coding/', apiKey: fakeSecret, force: true })
  assert.equal(fetchCount, 2)
  assert.equal(freshForce.cached, false)

  // 5. Provider-scoped invalidation
  await service.queryQuota({ provider: 'codex', authMode: 'apiKey', channelId: 'cx1', baseUrl: 'https://api.kimi.com/coding/v1', apiKey: fakeSecret })
  assert.equal(fetchCount, 3)
  service.invalidateProvider('claude')
  await service.queryQuota({ provider: 'codex', authMode: 'apiKey', channelId: 'cx1', baseUrl: 'https://api.kimi.com/coding/v1', apiKey: fakeSecret })
  assert.equal(fetchCount, 3, 'codex cache remains intact after claude invalidation')
  await service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'c1', baseUrl: 'https://api.kimi.com/coding/', apiKey: fakeSecret })
  assert.equal(fetchCount, 4, 'claude cache refetches after invalidation')

  // 6. Zero secret leakage when upstream echoes secret in error body
  const errSnap = await service.queryQuota({ provider: 'claude', authMode: 'apiKey', channelId: 'ds1', baseUrl: 'https://api.deepseek.com/anthropic', apiKey: fakeSecret })
  assert.equal(errSnap.ok, false)
  assert.equal(errSnap.reason, 'auth_or_plan_mismatch')
  assert.equal(JSON.stringify(errSnap).includes(fakeSecret), false, 'secret never appears in serialized snapshot')
  assert.equal(scrubQuotaText(`Bearer ${fakeSecret}`, [fakeSecret]).includes(fakeSecret), false)
})

test('ComposerQuotaPopover compiles cleanly and renders usedPercent, subscription tier badges, reset cards, balances and notices in zh/en', async () => {
  const rel = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
  const locales = loadLocales()
  checkTemplate(rel, 'quota-popover-tpl')
  const zhLoaded = loadSfc(rel, 'quota-popover-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  checkStyle(zhLoaded.descriptor, zhLoaded.filename, 'quota-popover-zh')

  // 1. Zhipu GLM Max Coding Plan: tier badge + explicit points pills (0 / 28,000 & 140,029 / 140,000) + inactive hint + reset card inventory + last reset time
  const zhipuSnap = parseZhipuCodingPayload({
    code: 200,
    success: true,
    data: {
      level: 'max',
      limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 28000, currentValue: 0, remaining: 28000, percentage: 0 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 140029, remaining: 0, percentage: 100, nextResetTime: Date.now() + 3600_000 },
      ],
    },
  }, {
    code: 200,
    success: true,
    data: {
      fiveHourResets: [{ available: true, expireTime: Date.now() + 86400_000 }],
      weekResets: [],
      lastWeekResetTime: '2026-12-03 11:23:12',
    },
  }, { channelName: 'GLM-CodingPlan' })

  const zhipuHtml = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: zhipuSnap,
  }, { locales, lang: 'zh' })
  const zhipuText = textOf(zhipuHtml)
  assert.match(zhipuText, /GLM Coding Plan/)
  assert.match(zhipuText, /Max/)
  assert.match(zhipuText, /0 \/ 28,000/)
  assert.match(zhipuText, /140,029 \/ 140,000/)
  assert.match(zhipuText, /待首次请求后开始 5 小时周期计时/)
  assert.match(zhipuText, /已用 0%/)
  assert.match(zhipuText, /已用 100%/)
  assert.match(zhipuText, /重置卡库存/)
  assert.match(zhipuText, /上次重置：12-03/)
  assert.match(zhipuText, /5 小时卡/)
  assert.match(zhipuText, /1 张/)
  assert.match(zhipuText, /周卡/)

  // 2. MindCraft Internal / Antigravity Pool: Ultra badge + account/pool status tags + dynamic 3 model groups + Banked Resets
  const agySnap = parseCloudCodeQuotaPayload({
    statistics: { total: 4, active_count: 2, warning_count: 1, exhausted_count: 1, error_count: 0 },
    stale: true,
    items: [{
      status: 'warning',
      plan_type: 'g1-ultra-tier',
      plan_label: 'Google AI Ultra',
      current_tier_type: 'standard-tier',
      current_tier_label: 'Antigravity',
      quotas: [
        { family: 'gemini', label: 'Gemini 模型', window: '5h', remaining_percent: 88.5, reset_at: '2026-12-22T06:00:00Z', models: ['gemini-4-pro', 'gemini-4-pro-thinking'], model_count: 2 },
        { family: 'gemini', label: 'Gemini 模型', window: '5h', remaining_percent: 96, reset_at: '2026-12-22T06:20:00Z', models: ['gemini-2.5-flash'], model_count: 1 },
        { family: 'partner', label: 'Claude / GPT', window: '5h', remaining_percent: 18, reset_at: '2026-12-22T05:30:00Z', models: ['claude-sonnet-4-5', 'gpt-oss'], model_count: 2 },
      ],
      weekly_quotas: [
        { family: 'partner', label: 'Claude / GPT', window: 'weekly', remaining_percent: 70, reset_at: '2026-12-29T06:00:00Z' },
      ],
      reset_cards_reported: true,
      reset_cards: [
        { display_label: 'Weekly Quota Reset', remaining_count: 2, claimable: true, expires_at: '2027-01-15T00:00:00Z', bucket_ids: ['partner-weekly'] },
      ],
    }],
  })
  const agyHtml = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: agySnap,
  }, { locales, lang: 'zh' })
  const agyText = textOf(agyHtml)
  assert.match(agyText, /Google AI Ultra/)
  assert.match(agyText, /Ultra/)
  assert.match(agyText, /额度偏低/)
  assert.match(agyText, /共享池 3\/4 可用/)
  assert.match(agyText, /历史缓存/)
  assert.match(agyText, /Code Assist: Antigravity/)
  assert.match(agyText, /Gemini 4 \/ Pro/)
  assert.match(agyText, /Gemini 2\.5 Flash/)
  assert.match(agyText, /Claude \/ GPT/)
  assert.match(agyText, /2 模型共享/)
  assert.match(agyText, /当前额度（周期未确认）/)
  assert.match(agyText, /已用 11\.5%/)
  assert.match(agyText, /已用 4%/)
  assert.match(agyText, /已用 82%/)
  assert.match(agyText, /已用 30%/)
  assert.match(agyText, /上游未单独返回/)
  assert.match(agyText, /重置卡 · Banked Resets/)
  assert.match(agyText, /可用/)
  assert.match(agyText, /每周窗口/)

  // 3. Kimi Coding Plan: 5h + total_limit usedPercent (ignoring frozen legacy usage) + Booster Wallet status & balance
  const kimiSnap = parseKimiCodingPayload({
    usage: { limit: '100', remaining: '100', resetTime: '2026-12-27T08:00:39.887490Z' },
    limits: [
      {
        window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
        detail: { limit: '100', used: '18', remaining: '82', resetTime: '2026-12-23T15:00:39.887490Z' },
      },
    ],
    usages: {
      limit_5h: { used_ratio: 0.1834, reset_time: '2026-12-23T15:00:39Z' },
      limit_month_total: { used_ratio: 0.0147, reset_time: '2027-01-19T08:00:39Z' },
      limit_month_code: { used_ratio: 0.0147, reset_time: '2027-01-19T08:00:39Z' },
    },
    booster_wallet: {
      status: 'STATUS_ENABLED',
      combinedMoneyLeft: { currency: 'PRICE_CURRENCY_CNY', priceInCents: '3680' },
    },
  }, { channelName: 'Kimi-Coding' })
  const kimiHtml = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: kimiSnap,
  }, { locales, lang: 'zh' })
  const kimiText = textOf(kimiHtml)
  assert.match(kimiText, /5 小时额度/)
  assert.match(kimiText, /总额度/)
  assert.doesNotMatch(kimiText, /7 天额度/)
  assert.doesNotMatch(kimiText, /已用 0%/)
  assert.match(kimiText, /已用 18\.3%/)
  assert.match(kimiText, /已用 1\.5%/)
  assert.match(kimiText, /加油包钱包/)
  assert.match(kimiText, /已启用/)
  assert.match(kimiText, /¥36\.80/)

  // 4. DeepSeek & Moonshot Cash Bill Hero Cards (no empty progress bars)
  const dsSnap = parseCashBalancePayload({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '226.86', topped_up_balance: '200.00', granted_balance: '26.86' }],
  }, { adapter: 'deepseek-balance', planName: 'DeepSeek API' })
  const dsHtml = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: dsSnap,
  }, { locales, lang: 'zh' })
  assert.doesNotMatch(dsHtml, /qp-progress-track/, 'cash balance card never draws empty progress bars')
  const dsText = textOf(dsHtml)
  assert.match(dsText, /正常可用/)
  assert.match(dsText, /¥226\.86/)
  assert.match(dsText, /充值：¥200\.00/)
  assert.match(dsText, /赠金：¥26\.86/)

  const moonSnap = parseCashBalancePayload({
    data: { available_balance: 100, cash_balance: 80, voucher_balance: 20 },
  }, { adapter: 'moonshot-balance', planName: 'Moonshot API' })
  const moonHtml = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: moonSnap,
  }, { locales, lang: 'zh' })
  const moonText = textOf(moonHtml)
  assert.match(moonText, /¥100\.00/)
  assert.match(moonText, /现金：¥80\.00/)
  assert.match(moonText, /代金券：¥20\.00/)

  // 5. Antigravity proxy notice & Kimi Total Quota label in English
  const enLoaded = loadSfc(rel, 'quota-popover-en', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'en') }) },
  })
  const kimiEnHtml = await renderComponent(enLoaded.component, {
    visible: true,
    loading: false,
    snapshot: kimiSnap,
  }, { locales, lang: 'en' })
  assert.match(textOf(kimiEnHtml), /Total Quota/)
  const proxyHtml = await renderComponent(enLoaded.component, {
    visible: true,
    loading: false,
    snapshot: {
      ok: false,
      kind: 'unsupported',
      planName: 'Antigravity Proxy',
      reason: 'internal_proxy_admin_only',
    },
  }, { locales, lang: 'en' })
  assert.match(textOf(proxyHtml), /Antigravity account proxy/)
})

test('*/antigravity proxy automatically queries official v1internal:* passthrough when /quotas returns 404', async () => {
  const called = []
  const service = createChannelQuotaService({
    fetchImpl: async (url, init) => {
      called.push(`${init?.method || 'GET'} ${url}`)
      if (url.endsWith('/antigravity/quotas')) {
        return { status: 404, ok: false, headers: new Map(), text: async () => '' }
      }
      if (url.endsWith('/v1internal:fetchAvailableModels')) {
        return {
          status: 200,
          ok: true,
          headers: new Map(),
          text: async () => JSON.stringify({
            models: {
              'gemini-4-pro': { displayName: 'Gemini 4 Pro', quotaInfo: { remainingFraction: 0.7, resetTime: '2026-12-22T06:00:00Z' } },
              'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', quotaInfo: { remainingFraction: 0.85, resetTime: '2026-12-22T05:30:00Z' } },
            },
          }),
        }
      }
      if (url.endsWith('/v1internal:loadCodeAssist')) {
        return {
          status: 200,
          ok: true,
          headers: new Map(),
          text: async () => JSON.stringify({
            paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
            currentTier: { id: 'standard-tier', name: 'Free / Standard' },
          }),
        }
      }
      if (url.endsWith('/v1internal:retrieveUserQuotaSummary')) {
        return {
          status: 200,
          ok: true,
          headers: new Map(),
          text: async () => JSON.stringify({
            groups: [{
              displayName: 'Claude / GPT',
              buckets: [
                { bucketId: 'partner-5h', window: '5h', remainingFraction: 0.85, resetTime: '2026-12-22T05:30:00Z' },
                { bucketId: 'partner-weekly', window: 'weekly', remainingFraction: 0.9, resetTime: '2026-12-29T06:00:00Z' },
              ],
            }],
            bankedResets: [{ displayLabel: 'Weekly Reset', remainingCount: 1, claimable: true, bucketIds: ['partner-weekly'] }],
          }),
        }
      }
      return { status: 404, ok: false, headers: new Map(), text: async () => '' }
    },
  })

  const snap = await service.queryQuota({
    provider: 'antigravity',
    authMode: 'apiKey',
    channelId: 'mc-agy',
    channelName: 'mindcraft',
    baseUrl: 'https://api.mindcraft.com.cn/antigravity',
    apiKey: 'TEST_ONLY_PROXY_KEY',
  })

  assert.equal(snap.ok, true)
  assert.equal(snap.planName, 'Google AI Pro')
  assert.equal(snap.planTier, 'Pro')
  assert.equal(snap.subTierLabel, 'Code Assist: Free / Standard')
  assert.equal(snap.windows.length, 5, '1 unconfirmed Gemini pool + fixed 5h (Gemini unavailable + Claude/GPT) + fixed weekly (Gemini unavailable + Claude/GPT)')
  assert.deepEqual(snap.windows.map(w => `${w.windowType}:${w.label}:${w.unavailable ? 'na' : w.usedPercent}`), [
    'current_unconfirmed:Gemini 4 / Pro:30',
    'five_hour:Gemini:na',
    'five_hour:Claude / GPT:15',
    'weekly_limit:Gemini:na',
    'weekly_limit:Claude / GPT:10',
  ])
  assert.equal(snap.resetCards?.items[0].availableCount, 1)
  assert.equal(called.length, 4)
})

test('all four providers declare queryQuota IPC, register /quota local command, and CliAgentPanelShell has zero hardcoded provider branches', async () => {
  assert.equal(CLAUDE_CHANNELS.QUERY_QUOTA, 'claude-query-quota')
  assert.equal(CODEX_CHANNELS.QUERY_QUOTA, 'codex-query-quota')
  assert.equal(CODEBUDDY_CHANNELS.QUERY_QUOTA, 'codebuddy:query-quota')
  assert.equal(getChannelGroup('antigravity')?.QUERY_QUOTA, 'antigravity:query-quota')

  const invoked = []
  const bridge = createAgentBridge({
    invoke: async (channel, payload) => {
      invoked.push([channel, payload])
      return { ok: true }
    },
    send: () => {},
    sendSync: () => null,
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  })

  const profileSpecs = [
    { provider: 'claude', rel: 'packages/agent/src/components/claudeCode/panelProfile.mjs', exportName: 'claudePanelProfile' },
    { provider: 'codex', rel: 'packages/agent/src/components/codeX/panelProfile.mjs', exportName: 'codexPanelProfile' },
    { provider: 'antigravity', rel: 'packages/agent/src/components/antigravity/panelProfile.mjs', exportName: 'antigravityPanelProfile' },
    { provider: 'codebuddy', rel: 'packages/agent/src/components/codeBuddy/panelProfile.mjs', exportName: 'codeBuddyPanelProfile' },
  ]
  const expectedChannels = {
    claude: 'claude-query-quota',
    codex: 'codex-query-quota',
    antigravity: 'antigravity:query-quota',
    codebuddy: 'codebuddy:query-quota',
  }
  for (const spec of profileSpecs) {
    const profileSrc = read(spec.rel)
    const match = /queryQuota:\s*'([A-Za-z0-9_]+)'/.exec(profileSrc)
    assert.ok(match, `${spec.rel} declares ipc.queryQuota`)
    let profile = { provider: spec.provider, ipc: { queryQuota: match[1] } }
    try {
      const mod = await import(`../${spec.rel}`)
      if (mod[spec.exportName]) profile = mod[spec.exportName]
    } catch (_) {
      // Fallback to extracted profile metadata if a sibling session is mid-edit on a transitive stream module
    }
    assert.equal(typeof profile.ipc.queryQuota, 'string')
    assert.ok(profile.ipc.queryQuota.endsWith('QueryQuota'), `${profile.provider} declares *QueryQuota bridge`)
    assert.equal(typeof bridge[profile.ipc.queryQuota], 'function', `preload bridge exposes ${profile.ipc.queryQuota}`)
    await bridge[profile.ipc.queryQuota]({ force: true })
    assert.deepEqual(invoked.at(-1), [expectedChannels[profile.provider], { force: true }])

    let openedCount = 0
    const commands = useComposerCommands({
      profile,
      getCliCommands: () => [{ name: 'compact', description: 'compact' }],
      openModelPalette: async () => {},
      openQuotaPopover: async () => { openedCount += 1 },
      t: key => key,
    })
    const cmdNames = commands.mergedCommands.value.map(item => item.cmd)
    assert.equal(cmdNames[0], '/model')
    assert.equal(cmdNames[1], '/quota')
    assert.equal(commands.isLocalCommand('/quota'), true)
    assert.deepEqual(await commands.execute('/quota'), { outcome: 'done' })
    assert.deepEqual(await commands.execute('  /QUOTA now  '), { outcome: 'done' })
    assert.equal(openedCount, 2, `/quota opens quota popover locally for ${profile.provider}`)
  }

  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shell, /<div v-if="hasQuotaSupport" class="toolbar-quota-wrap">/)
  assert.match(shell, /<ComposerQuotaPopover/)
  assert.doesNotMatch(shell, /claudeQueryQuota|codexQueryQuota|antigravityQueryQuota|codebuddyQueryQuota/)
})

test('codingplan_v1 quota queries probe /codingplan_v1/quotas -> /antigravity/quotas -> /antigravity/v1internal:* and never hit /user/balance', async () => {
  const sampleItems = {
    items: [{
      plan_type: 'g1-pro-tier',
      plan_label: 'Google AI Pro',
      quotas: [{ family: 'partner', label: 'Claude / GPT', window: '5h', remaining_percent: 82, reset_at: '2026-12-22T12:00:00Z' }],
    }],
  }

  // 1) /codingplan_v1/quotas returns 404, /antigravity/quotas returns 200 -> succeeds without calling v1internal or /user/balance
  const callsFallbackQuotas = []
  const svc1 = createChannelQuotaService({
    fetchImpl: async (url, init) => {
      callsFallbackQuotas.push(`${init?.method || 'GET'} ${url}`)
      if (url.endsWith('/codingplan_v1/quotas')) {
        return { status: 404, ok: false, headers: new Map(), text: async () => '' }
      }
      if (url.endsWith('/antigravity/quotas')) {
        return { status: 200, ok: true, headers: new Map(), text: async () => JSON.stringify(sampleItems) }
      }
      return { status: 404, ok: false, headers: new Map(), text: async () => '' }
    },
  })
  const snap1 = await svc1.queryQuota({
    provider: 'codex',
    authMode: 'apiKey',
    channelId: 'cp-1',
    channelName: 'MindCraft CodingPlan',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'TEST_ONLY_SYNTHETIC_KEY',
  })
  assert.equal(snap1.ok, true)
  assert.equal(snap1.planName, 'Google AI Pro')
  assert.equal(snap1.windows[0].label, 'Gemini')
  assert.equal(snap1.windows[0].unavailable, true)
  assert.equal(snap1.windows[1].label, 'Claude / GPT')
  assert.equal(snap1.windows[1].usedPercent, 18)
  assert.deepEqual(callsFallbackQuotas, [
    'GET https://api.mindcraft.com.cn/codingplan_v1/quotas',
    'GET https://api.mindcraft.com.cn/antigravity/quotas',
  ])

  // 2) Both /quotas endpoints return 404, /antigravity/v1internal:* returns 404 -> degrades cleanly to internal_proxy_admin_only (never /user/balance 401)
  const callsUnsupported = []
  const svc2 = createChannelQuotaService({
    fetchImpl: async (url, init) => {
      callsUnsupported.push(`${init?.method || 'GET'} ${url}`)
      return { status: 404, ok: false, headers: new Map(), text: async () => '' }
    },
  })
  const snap2 = await svc2.queryQuota({
    provider: 'claude',
    authMode: 'apiKey',
    channelId: 'cp-2',
    channelName: 'MindCraft CodingPlan',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'TEST_ONLY_SYNTHETIC_KEY',
  })
  assert.equal(snap2.ok, false)
  assert.equal(snap2.kind, 'unsupported')
  assert.equal(snap2.adapter, 'mindcraft-internal-antigravity')
  assert.equal(snap2.reason, 'internal_proxy_admin_only')
  assert.equal(callsUnsupported.some(item => item.includes('/user/balance')), false, 'must never hit /user/balance')
  assert.deepEqual(callsUnsupported, [
    'GET https://api.mindcraft.com.cn/codingplan_v1/quotas',
    'GET https://api.mindcraft.com.cn/antigravity/quotas',
    'POST https://api.mindcraft.com.cn/antigravity/v1internal:fetchAvailableModels',
  ])
})

test('codingplan_v1 multi-provider items[] selects matching pool by model (antigravity/zhipu/kimi/codex), appends ?model=, and restores points/reset_cards/booster_wallet for ComposerQuotaPopover', async () => {
  const multiProviderPayload = {
    items: [
      {
        id: 'agy-1',
        provider: 'antigravity',
        provider_label: 'Antigravity',
        plan_type: 'g1-ultra-tier',
        plan_label: 'Google AI Ultra',
        current_tier_type: 'standard-tier',
        current_tier_label: 'Antigravity',
        supported_models: ['gemini-4-carbon', 'claude-sonnet-5-5', 'claude-opus-5-5'],
        quotas: [
          { family: 'gemini', label: 'Gemini 模型', window: '5h', remaining_percent: 90, reset_at: '2026-12-22T12:00:00Z', models: ['gemini-4-carbon', 'gemini-4-neon'], model_count: 2 },
          { family: 'partner', label: 'Claude / GPT', window: '5h', remaining_percent: 75, reset_at: '2026-12-22T12:00:00Z', models: ['claude-sonnet-5-5', 'claude-opus-5-5'], model_count: 2 },
        ],
        weekly_quotas: [
          { family: 'partner', label: 'Claude / GPT', window: 'weekly', remaining_percent: 68, reset_at: '2026-12-29T12:00:00Z' },
        ],
        reset_cards_reported: true,
        reset_cards: [
          { display_label: 'Weekly Quota Reset', remaining_count: 2, claimable: true, bucket_ids: ['partner-weekly'] },
        ],
      },
      {
        id: 'codex-1',
        provider: 'codex',
        provider_label: 'OpenAI Codex',
        plan_type: 'pro',
        plan_label: 'ChatGPT Pro',
        supported_models: ['gpt-5.4', 'gpt-5.3-codex'],
        quotas: [
          { window: '5h', used_percent: 14.5, reset_at: '2026-12-22T13:00:00Z', models: ['gpt-5.4'] },
        ],
        weekly_quotas: [
          { window: 'weekly', used_percent: 31, reset_at: '2026-12-28T13:00:00Z' },
        ],
      },
      {
        id: 'zhipu-1',
        provider: 'zhipu',
        provider_label: '智谱 GLM',
        plan_type: 'max',
        plan_label: 'GLM Coding Plan',
        supported_models: ['glm-5.4', 'glm-5.3'],
        quotas: [
          { window: '5h', used_percent: 25, used_value: 7000, limit_value: 28000, remaining_value: 21000, value_unit: 'points', reset_at: '2026-12-22T14:00:00Z', models: ['glm-5.4', 'glm-5.3'], model_count: 2 },
        ],
        weekly_quotas: [
          { window: 'weekly', used_percent: 50, used_value: 70000, limit_value: 140000, remaining_value: 70000, value_unit: 'points', reset_at: '2026-12-28T14:00:00Z' },
        ],
        extra_windows: [
          { id: 'mcp_monthly', window_type: 'monthly', label: 'MCP', used_percent: 10, used_value: 400, limit_value: 4000, value_unit: 'calls', reset_at: '2027-01-01T00:00:00Z' },
        ],
        reset_cards_reported: true,
        last_reset_at: '2026-12-15 10:30:00',
        reset_cards: [
          { id: 'five_hour', available_count: 2, total_count: 2, expires_at: '2027-01-10T00:00:00Z' },
          { id: 'weekly_limit', available_count: 1, total_count: 1, expires_at: '2027-01-10T00:00:00Z' },
        ],
      },
      {
        id: 'kimi-1',
        provider: 'kimi',
        provider_label: 'Kimi',
        plan_type: 'plus',
        plan_label: 'Kimi Coding Plan',
        quotas: [
          { window: '5h', used_percent: 16, reset_at: '2026-12-22T15:00:00Z' },
        ],
        weekly_quotas: [
          { window: '7d', cycle_kind: '7d', used_percent: 8.5, reset_at: '2026-12-27T15:00:00Z' },
        ],
        booster_wallet: {
          enabled: true,
          status: 'STATUS_ENABLED',
          currency: 'CNY',
          price_in_cents: 4250,
        },
      },
    ],
  }

  const seenUrls = []
  const service = createChannelQuotaService({
    fetchImpl: async (url) => {
      seenUrls.push(url)
      return {
        status: 200,
        ok: true,
        headers: new Map(),
        text: async () => JSON.stringify(multiProviderPayload),
      }
    },
  })

  // 1) Antigravity / Claude Code base-name match: claude-sonnet-5-5-high matches supported_models 'claude-sonnet-5-5'
  const agySnap = await service.queryQuota({
    provider: 'claude',
    authMode: 'apiKey',
    channelId: 'cp-multi',
    channelName: 'MindCraft CodingPlan',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'TEST_ONLY_SYNTHETIC_KEY',
    model: 'claude-sonnet-5-5-high',
  })
  assert.equal(seenUrls.at(-1), 'https://api.mindcraft.com.cn/codingplan_v1/quotas?model=claude-sonnet-5-5-high')
  assert.equal(agySnap.ok, true)
  assert.equal(agySnap.planName, 'Google AI Ultra')
  assert.equal(agySnap.planTier, 'Ultra')
  assert.equal(agySnap.windows.some(w => w.groupItem), true, 'AGY multi-bucket cycle uses grouped model layout')
  assert.equal(agySnap.resetCards?.items[0].claimable, true)

  // 2) Zhipu match (supported_models 'GLM-5.4' case-insensitive): single-bucket layout + points pills + MCP extra window + inventory reset cards
  const zhipuSnap = await service.queryQuota({
    provider: 'codebuddy',
    authMode: 'apiKey',
    channelId: 'cp-multi',
    channelName: 'MindCraft CodingPlan',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'TEST_ONLY_SYNTHETIC_KEY',
    model: 'GLM-5.4',
  })
  assert.equal(seenUrls.at(-1), 'https://api.mindcraft.com.cn/codingplan_v1/quotas?model=GLM-5.4')
  assert.equal(zhipuSnap.ok, true)
  assert.equal(zhipuSnap.adapter, 'zhipu-coding-plan')
  assert.equal(zhipuSnap.planName, 'GLM Coding Plan')
  assert.equal(zhipuSnap.planTier, 'Max')
  assert.equal(zhipuSnap.windows.every(w => w.groupItem === false && w.modelCount === 0), true, 'single-bucket Zhipu enters windowed plan layout')
  assert.equal(zhipuSnap.windows.length, 3)
  assert.equal(zhipuSnap.windows[0].usedValue, 7000)
  assert.equal(zhipuSnap.windows[0].limitValue, 28000)
  assert.equal(zhipuSnap.windows[0].valueUnit, 'points')
  assert.equal(zhipuSnap.windows[2].id, 'mcp_monthly')
  assert.equal(zhipuSnap.windows[2].valueUnit, 'calls')
  assert.equal(zhipuSnap.resetCards?.reported, true)
  assert.equal('claimable' in zhipuSnap.resetCards.items[0], false, 'Zhipu inventory reset cards omit claimable so UI renders inventory grid')

  // 3) Kimi prefix inference ('k2.7-code' -> provider 'kimi' even without supported_models): booster_wallet + 7d cycle
  const kimiSnap = await service.queryQuota({
    provider: 'claude',
    authMode: 'apiKey',
    channelId: 'cp-multi',
    channelName: 'MindCraft CodingPlan',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'TEST_ONLY_SYNTHETIC_KEY',
    model: 'k2.7-code',
  })
  assert.equal(seenUrls.at(-1), 'https://api.mindcraft.com.cn/codingplan_v1/quotas?model=k2.7-code')
  assert.equal(kimiSnap.ok, true)
  assert.equal(kimiSnap.planName, 'Kimi Coding Plan')
  assert.equal(kimiSnap.planTier, 'Plus')
  assert.equal(kimiSnap.windows[1].cycleKind, '7d')
  assert.equal(kimiSnap.wallet?.enabled, true)
  assert.equal(kimiSnap.wallet?.balanceText, '¥42.50')

  // 4) Codex match ('o3-pro' prefix -> provider 'codex' & 'gpt-5.4' -> supported_models): planName uses plan_label, not 'Antigravity'
  const codexSnap = parseCloudCodeQuotaPayload(multiProviderPayload, {
    adapter: 'mindcraft-internal-antigravity',
    model: 'o3-pro',
  })
  assert.equal(codexSnap.ok, true)
  assert.equal(codexSnap.planName, 'ChatGPT Pro')
  assert.equal(codexSnap.planTier, 'Pro')
  assert.equal(codexSnap.windows.every(w => w.groupItem === false && w.modelCount === 0), true)
  assert.equal(codexSnap.windows[0].usedPercent, 14.5)
  assert.equal(codexSnap.windows[1].usedPercent, 31)

  // 5) SSR render verification in untouched ComposerQuotaPopover.vue for Zhipu & Kimi snapshots
  const rel = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
  const locales = loadLocales()
  const zhLoaded = loadSfc(rel, 'quota-popover-multi-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  const zhipuText = textOf(await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: zhipuSnap }, { locales, lang: 'zh' }))
  assert.match(zhipuText, /GLM Coding Plan/)
  assert.match(zhipuText, /7,000 \/ 28,000/)
  assert.match(zhipuText, /70,000 \/ 140,000/)
  assert.match(zhipuText, /400 \/ 4,000/)
  assert.match(zhipuText, /重置卡库存/)
  assert.match(zhipuText, /5 小时卡/)

  const kimiText = textOf(await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: kimiSnap }, { locales, lang: 'zh' }))
  assert.match(kimiText, /Kimi Coding Plan/)
  assert.match(kimiText, /7 天额度/)
  assert.match(kimiText, /加油包钱包/)
  assert.match(kimiText, /¥42\.50/)

  // 5b) Internal key pool provider:'kimi' with window:'total' & total_quotas renders 总额度
  const kimiPoolTotalByWindow = parseCloudCodeQuotaPayload({
    items: [{
      id: 'kimi-total-1',
      provider: 'kimi',
      plan_label: 'Kimi Coding Plan',
      quotas: [
        { window: '5h', used_percent: 18.3, reset_at: '2026-12-23T15:00:39Z', models: ['kimi-k2.5'] },
        { window: 'total', used_percent: 1.5, reset_at: '2027-01-19T08:00:39Z' },
      ],
    }],
  }, { adapter: 'mindcraft-internal-antigravity', model: 'kimi-k2.5' })
  assert.equal(kimiPoolTotalByWindow.ok, true)
  assert.equal(kimiPoolTotalByWindow.windows.length, 2)
  assert.equal(kimiPoolTotalByWindow.windows[0].windowType, 'five_hour')
  assert.equal(kimiPoolTotalByWindow.windows[1].windowType, 'total_limit')
  assert.equal(kimiPoolTotalByWindow.windows[1].usedPercent, 1.5)
  const kimiPoolWindowText = textOf(await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: kimiPoolTotalByWindow }, { locales, lang: 'zh' }))
  assert.match(kimiPoolWindowText, /5 小时额度/)
  assert.match(kimiPoolWindowText, /总额度/)
  assert.doesNotMatch(kimiPoolWindowText, /7 天额度/)

  const kimiPoolTotalQuotas = parseCloudCodeQuotaPayload({
    items: [{
      id: 'kimi-total-2',
      provider: 'kimi',
      plan_label: 'Kimi Coding Plan',
      quotas: [
        { window: '5h', used_percent: 18.3, reset_at: '2026-12-23T15:00:39Z' },
      ],
      total_quotas: [
        { used_percent: 1.5, reset_at: '2027-01-19T08:00:39Z', models: ['kimi-k2.5'] },
      ],
    }],
  }, { adapter: 'mindcraft-internal-antigravity', model: 'kimi-k2.5' })
  assert.equal(kimiPoolTotalQuotas.ok, true)
  assert.equal(kimiPoolTotalQuotas.windows.length, 2)
  assert.equal(kimiPoolTotalQuotas.windows[1].id, 'total_limit')
  assert.equal(kimiPoolTotalQuotas.windows[1].windowType, 'total_limit')
  const kimiPoolTotalText = textOf(await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: kimiPoolTotalQuotas }, { locales, lang: 'zh' }))
  assert.match(kimiPoolTotalText, /总额度/)
  assert.match(kimiPoolTotalText, /已用 1\.5%/)

  // 6) Verify all four *Agent.js QUERY_QUOTA handlers forward payload?.model || runtime?.model
  for (const agentRel of [
    'packages/agent/electron/antigravityAgent.js',
    'packages/agent/electron/claudeAgent.js',
    'packages/agent/electron/codexAgent.js',
    'packages/agent/electron/codebuddyAgent.js',
  ]) {
    const src = read(agentRel)
    assert.match(src, /QUERY_QUOTA[\s\S]{0,1400}payload\?\.model\s*\|\|/, `${agentRel} forwards model to queryQuota`)
  }
})

test('channelQuota removes 12-model truncation and caps safely at MAX_QUOTA_WINDOW_MODELS (128)', () => {
  assert.equal(MAX_QUOTA_WINDOW_MODELS, 128)
  const sixteenModels = [
    'Gemini 2.5 Flash',
    'Gemini 2.5 Pro',
    'Gemini 3 Flash',
    'Gemini 3.1 Flash Image',
    'Gemini 3.1 Flash Lite',
    'Gemini 3.1 Pro',
    'Gemini 3.5 Flash',
    'Gemini 3.5 Flash Lite',
    'Gemini 3.7 Pro',
    'Gemini 3.8 Pro',
    'gemini-4-flash',
    'gemini-4-flash-lite',
    'gemini-4-hydrogen',
    'gemini-4-hydrogen-sonar',
    'gemini-4-neon',
    'gemini-4-carbon',
  ]
  const snap = parseCloudCodeQuotaPayload({
    items: [{
      plan_type: 'g1-ultra-tier',
      plan_label: 'Google AI Ultra',
      quotas: [{
        family: 'gemini',
        label: 'Gemini 模型',
        window: '5h',
        remaining_percent: 98.8,
        reset_at: '2026-12-23T08:00:00Z',
        model_count: sixteenModels.length,
        models: sixteenModels,
      }],
    }],
  }, { adapter: 'mindcraft-internal-antigravity', channelName: 'mindcraft' })

  assert.equal(snap.ok, true)
  assert.equal(snap.windows[0].windowType, 'current_unconfirmed')
  assert.equal(snap.windows[0].modelCount, 16)
  assert.equal(snap.windows[0].models.length, 16, 'models list with >12 items must not be truncated at 12')
  assert.equal(snap.windows[0].models[0], 'Gemini 4 Carbon', 'newest flagship Gemini 4 model sorts first')
  assert.equal(snap.windows[0].models.at(-1), 'Gemini 2.5 Flash', 'oldest lower-tier Gemini model sorts last')

  const oversized = Array.from({ length: 150 }, (_, i) => `gemini-4-variant-${String(i + 1).padStart(3, '0')}`)
  const cappedSnap = parseCloudCodeQuotaPayload({
    items: [{
      plan_type: 'g1-ultra-tier',
      quotas: [{
        family: 'gemini',
        label: 'Gemini 模型',
        window: '5h',
        remaining_percent: 90,
        model_count: oversized.length,
        models: oversized,
      }],
    }],
  }, { adapter: 'mindcraft-internal-antigravity' })
  assert.equal(cappedSnap.windows[0].models.length, MAX_QUOTA_WINDOW_MODELS)
})

test('sortQuotaModels and formatQuotaModelName prioritize newest generations, flagship models before derivatives, and clean raw IDs', () => {
  // 1. Clean formatting for raw lowercase hyphenated IDs while preserving already readable display names
  assert.equal(formatQuotaModelName('gemini-4-hydrogen-sonar'), 'Gemini 4 Hydrogen Sonar')
  assert.equal(formatQuotaModelName('claude-opus-5-5'), 'Claude Opus 5.5')
  assert.equal(formatQuotaModelName('claude-3-7-sonnet'), 'Claude 3.7 Sonnet')
  assert.equal(formatQuotaModelName('gpt-5.4-codex'), 'GPT-5.4 Codex')
  assert.equal(formatQuotaModelName('gpt-4o-mini'), 'GPT-4o Mini')
  assert.equal(formatQuotaModelName('gpt-oss-120b'), 'GPT-OSS 120B')
  assert.equal(formatQuotaModelName('Gemini 3.1 Flash Lite'), 'Gemini 3.1 Flash Lite')
  assert.equal(formatQuotaModelName('models/gemini-4-carbon'), 'Gemini 4 Carbon')

  // 2. Gemini: newest version first (4 > 3.8 > 3.7 > 3.5 > 3.1 > 3 > 2.5), flagship before derivatives within same gen
  const sortedGemini = sortQuotaModels([
    'Gemini 2.5 Flash',
    'Gemini 3 Flash',
    'Gemini 3.1 Flash Image',
    'Gemini 3.1 Flash Lite',
    'Gemini 3.1 Flash',
    'Gemini 3.5 Flash Lite',
    'Gemini 3.7 Pro',
    'Gemini 3.8 Pro',
    'gemini-4-hydrogen-sonar',
    'gemini-4-pro-thinking',
    'gemini-4-flash-preview',
    'gemini-4-flash',
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-pro',
    'Gemini 4 Pro', // duplicate in display casing -> deduped
  ])
  assert.deepEqual(sortedGemini, [
    'Gemini 4 Pro',
    'Gemini 4 Carbon',
    'Gemini 4 Neon',
    'Gemini 4 Hydrogen',
    'Gemini 4 Flash',
    'Gemini 4 Pro Thinking',
    'Gemini 4 Hydrogen Sonar',
    'Gemini 4 Flash Preview',
    'Gemini 3.8 Pro',
    'Gemini 3.7 Pro',
    'Gemini 3.5 Flash Lite',
    'Gemini 3.1 Flash',
    'Gemini 3.1 Flash Lite',
    'Gemini 3.1 Flash Image',
    'Gemini 3 Flash',
    'Gemini 2.5 Flash',
  ])

  // 3. Claude & GPT mixed pool: grouped by family, newest generation first, flagship before thinking/mini/oss
  const sortedPartner = sortQuotaModels([
    'gpt-oss-120b',
    'gpt-4o-mini',
    'gpt-4o',
    'gpt-5',
    'gpt-5.4',
    'gpt-6',
    'gpt-6.3',
    'claude-3-7-sonnet',
    'claude-sonnet-4',
    'claude-sonnet-4-5',
    'claude-opus-4-6',
    'claude-opus-5-5-thinking',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
  ])
  assert.deepEqual(sortedPartner, [
    'Claude Opus 5.5',
    'Claude Sonnet 5.5',
    'Claude Opus 5.5 Thinking',
    'Claude Opus 4.6',
    'Claude Sonnet 4.5',
    'Claude Sonnet 4',
    'Claude 3.7 Sonnet',
    'GPT-6.3',
    'GPT-6',
    'GPT-5.4',
    'GPT-5',
    'GPT-4o',
    'GPT-4o Mini',
    'GPT-OSS 120B',
  ])
})

test('ComposerQuotaPopover removes native truncated title on model badge and provides 2-column hover + click pin panel', async () => {
  const rel = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
  const src = read(rel)
  const locales = loadLocales()

  checkTemplate(rel, 'quota-popover-models-tpl')
  const zhLoaded = loadSfc(rel, 'quota-popover-models-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  checkStyle(zhLoaded.descriptor, zhLoaded.filename, 'quota-popover-models-zh')

  // 1. Native truncated join(' · ') tooltip is completely removed from .qp-model-count
  assert.doesNotMatch(src, /win\.models\?\.length\s*\?\s*win\.models\.join/, 'native concatenated title must be removed')
  assert.doesNotMatch(src, /class="qp-model-count[\s\S]{0,200}:title=/, '.qp-model-count must not carry a native title attribute')

  // 2. Hover + Click dual-trigger structure & Esc / blank-click dismiss wiring
  assert.match(src, /data-testid="composer-quota-model-count"/)
  assert.match(src, /@mouseenter="onModelsHoverEnter\(win,\s*\$event\)"/)
  assert.match(src, /@mouseleave="onModelsHoverLeave\(win\)"/)
  assert.match(src, /@click\.stop="onModelsTogglePin\(win,\s*\$event\)"/)
  assert.match(src, /data-testid="composer-quota-shared-models-panel"/)
  assert.match(src, /@mouseenter="onModelsPanelEnter\(win\)"/)
  assert.match(src, /@mouseleave="onModelsPanelLeave\(win\)"/)
  assert.match(src, /const HOVER_CLOSE_DELAY_MS = 120/)
  assert.match(src, /@click="onPopoverBodyClick"/)
  assert.match(src, /@keydown\.esc\.prevent="onPopoverEsc"/)

  // 3. Two-column vertical grid, scroll cap, and popover-contained width styling
  assert.match(src, /\.qp-shared-models-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
  assert.match(src, /\.qp-shared-models-grid\s*\{[\s\S]*?max-height:\s*180px[\s\S]*?overflow-y:\s*auto/)
  assert.match(src, /\.qp-shared-models-panel\s*\{[\s\S]*?left:\s*0;[\s\S]*?right:\s*0;/)

  // 4. SSR render: badge with models renders interactive button without title; badge without models array stays static span
  const snap = parseCloudCodeQuotaPayload({
    items: [{
      plan_type: 'g1-ultra-tier',
      plan_label: 'Google AI Ultra',
      quotas: [
        {
          family: 'gemini',
          label: 'Gemini 模型',
          window: '5h',
          remaining_percent: 98.8,
          models: ['Gemini 3 Flash', 'gemini-4-hydrogen-sonar', 'gemini-4-carbon'],
          model_count: 3,
        },
        {
          family: 'partner',
          label: 'Claude / GPT',
          window: '5h',
          remaining_percent: 100,
          model_count: 6,
        },
      ],
    }],
  })
  const html = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: snap,
  }, { locales, lang: 'zh' })

  assert.match(html, /<button[^>]*class="qp-model-count is-interactive"[^>]*data-testid="composer-quota-model-count"/)
  assert.doesNotMatch(html, /data-testid="composer-quota-model-count"[^>]*title=/)
  assert.match(html, /<span[^>]*class="qp-model-count"[^>]*>6 模型共享<\/span>/)
  assert.match(textOf(html), /3 模型共享/)
  assert.match(textOf(html), /6 模型共享/)
})

test('Antigravity quota contract: unconfirmed Gemini current quota, window:unknown, native quotaInfo, forward-compatible explicit Gemini bucket_id, fixed family order, local timezone resets, and 100% locale symmetry', async () => {
  const pad2 = n => String(n).padStart(2, '0')
  const formatExpectedLocalShortDate = (iso) => {
    const d = new Date(iso)
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }

  // 1) Current gateway shape: Gemini has window: '5h' without bucket_id + reset_at 5 days later; Claude / GPT has 3p-5h & 3p-weekly
  const fiveDaysLaterIso = new Date(Date.now() + 5 * 24 * 3600 * 1000 + 2 * 3600 * 1000).toISOString()
  const twoHoursLaterSameOrNextDay = new Date(Date.now() + 2 * 3600 * 1000).toISOString()
  const sevenDaysLaterIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()

  const currentGatewaySnap = parseCloudCodeQuotaPayload({
    items: [{
      provider: 'antigravity',
      plan_type: 'g1-ultra-tier',
      plan_label: 'Google AI Ultra',
      quotas: [
        {
          family: 'gemini',
          label: 'Gemini 模型',
          window: '5h',
          remaining_fraction: 0.988,
          reset_at: fiveDaysLaterIso,
          models: ['gemini-4-carbon', 'gemini-4-neon', 'Gemini 3 Flash'],
          model_count: 3,
        },
        {
          family: 'partner',
          bucket_id: '3p-5h',
          label: 'Claude / GPT',
          window: '5h',
          remaining_fraction: 0.84,
          reset_at: twoHoursLaterSameOrNextDay,
          models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-oss-120b'],
          model_count: 3,
        },
      ],
      weekly_quotas: [
        {
          family: 'partner',
          bucket_id: '3p-weekly',
          label: 'Claude / GPT',
          window: 'weekly',
          remaining_fraction: 0.72,
          reset_at: sevenDaysLaterIso,
        },
      ],
    }],
  }, { adapter: 'mindcraft-internal-antigravity', channelName: 'MindCraft AGY' })

  assert.equal(currentGatewaySnap.ok, true)
  assert.equal(currentGatewaySnap.windows.length, 5)

  const [unconfirmedGem, fiveGem, fivePartner, weekGem, weekPartner] = currentGatewaySnap.windows
  assert.equal(unconfirmedGem.windowType, 'current_unconfirmed')
  assert.equal(unconfirmedGem.family, 'gemini')
  assert.equal(unconfirmedGem.usedPercent, 1.2)
  assert.equal(unconfirmedGem.remainingPercent, 98.8)
  assert.equal(unconfirmedGem.unavailable, false)
  assert.equal(unconfirmedGem.resetsAt, fiveDaysLaterIso)
  assert.deepEqual(unconfirmedGem.models, ['Gemini 4 Carbon', 'Gemini 4 Neon', 'Gemini 3 Flash'])
  assert.equal(unconfirmedGem.modelCount, 3)

  assert.equal(fiveGem.windowType, 'five_hour')
  assert.equal(fiveGem.family, 'gemini')
  assert.equal(fiveGem.label, 'Gemini')
  assert.equal(fiveGem.unavailable, true)
  assert.equal(fiveGem.usedPercent, null, 'must never fake 0% or duplicate current_unconfirmed into 5h')
  assert.equal(fiveGem.resetsAt, null)

  assert.equal(fivePartner.windowType, 'five_hour')
  assert.equal(fivePartner.family, 'partner')
  assert.equal(fivePartner.bucketId, '3p-5h')
  assert.equal(fivePartner.label, 'Claude / GPT')
  assert.equal(fivePartner.usedPercent, 16)
  assert.equal(fivePartner.unavailable, false)

  assert.equal(weekGem.windowType, 'weekly_limit')
  assert.equal(weekGem.family, 'gemini')
  assert.equal(weekGem.label, 'Gemini')
  assert.equal(weekGem.unavailable, true)
  assert.equal(weekGem.usedPercent, null, 'must never fake 0% or duplicate current_unconfirmed into weekly')

  assert.equal(weekPartner.windowType, 'weekly_limit')
  assert.equal(weekPartner.family, 'partner')
  assert.equal(weekPartner.bucketId, '3p-weekly')
  assert.equal(weekPartner.label, 'Claude / GPT')
  assert.equal(weekPartner.usedPercent, 28)
  assert.equal(weekPartner.unavailable, false)

  // 2) Future gateway shape: window: 'unknown' & unified quotas[] / window_quotas[] mixing unknown + 5h + weekly
  const unknownWindowSnap = parseCloudCodeQuotaPayload({
    items: [{
      provider: 'antigravity',
      plan_type: 'g1-ultra-tier',
      window_quotas: [
        { family: 'partner', bucket_id: '3p-weekly', label: 'Claude / GPT', window: 'weekly', remaining_fraction: 0.65, reset_at: sevenDaysLaterIso },
        { family: 'partner', bucket_id: '3p-5h', label: 'Claude / GPT', window: '5h', remaining_fraction: 0.8, reset_at: twoHoursLaterSameOrNextDay },
        { family: 'gemini', window: 'unknown', remaining_fraction: 0.988, reset_at: fiveDaysLaterIso, models: ['gemini-4-carbon'] },
      ],
    }],
  }, { adapter: 'mindcraft-internal-antigravity' })

  assert.deepEqual(
    unknownWindowSnap.windows.map(w => `${w.windowType}:${w.family}:${w.unavailable ? 'na' : w.usedPercent}`),
    [
      'current_unconfirmed:gemini:1.2',
      'five_hour:gemini:na',
      'five_hour:partner:20',
      'weekly_limit:gemini:na',
      'weekly_limit:partner:35',
    ],
  )

  // 3) Native Google fetchAvailableModels quotaInfo only (remainingFraction + resetTime, no cycle field)
  const nativeQuotaInfoOnlySnap = parseCloudCodeQuotaPayload({
    paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' },
    models: {
      'gemini-4-carbon': {
        displayName: 'Gemini 4 Carbon',
        quotaInfo: { remainingFraction: 0.988, resetTime: fiveDaysLaterIso },
      },
      'gemini-3-flash': {
        displayName: 'Gemini 3 Flash',
        quotaInfo: { remainingFraction: 0.988, resetTime: fiveDaysLaterIso },
      },
    },
  }, { adapter: 'antigravity-account' })

  assert.equal(nativeQuotaInfoOnlySnap.ok, true)
  const nativeUnconfirmed = nativeQuotaInfoOnlySnap.windows.filter(w => w.windowType === 'current_unconfirmed')
  assert.equal(nativeUnconfirmed.length, 1)
  assert.equal(nativeUnconfirmed[0].usedPercent, 1.2)
  assert.equal(nativeUnconfirmed[0].resetsAt, fiveDaysLaterIso)
  const nativeFive = nativeQuotaInfoOnlySnap.windows.filter(w => w.windowType === 'five_hour')
  const nativeWeekly = nativeQuotaInfoOnlySnap.windows.filter(w => w.windowType === 'weekly_limit')
  assert.equal(nativeFive[0].label, 'Gemini')
  assert.equal(nativeFive[0].unavailable, true)
  assert.equal(nativeWeekly[0].label, 'Gemini')
  assert.equal(nativeWeekly[0].unavailable, true)

  // 4) Forward compatibility: future Gemini with explicit cycle bucket_id ('gemini-5h' & 'gemini-weekly')
  const futureExplicitGeminiSnap = parseCloudCodeQuotaPayload({
    items: [{
      provider: 'antigravity',
      plan_type: 'g1-ultra-tier',
      quotas: [
        { family: 'partner', bucket_id: '3p-5h', label: 'Claude / GPT', window: '5h', remaining_fraction: 0.75, reset_at: twoHoursLaterSameOrNextDay },
        { family: 'gemini', bucket_id: 'gemini-5h', label: 'Gemini', window: '5h', remaining_fraction: 0.91, reset_at: twoHoursLaterSameOrNextDay, models: ['gemini-4-carbon', 'gemini-3-flash'] },
      ],
      weekly_quotas: [
        { family: 'partner', bucket_id: '3p-weekly', label: 'Claude / GPT', window: 'weekly', remaining_fraction: 0.6, reset_at: sevenDaysLaterIso },
        { family: 'gemini', bucket_id: 'gemini-weekly', label: 'Gemini', window: 'weekly', remaining_fraction: 0.85, reset_at: sevenDaysLaterIso },
      ],
    }],
  }, { adapter: 'mindcraft-internal-antigravity' })

  assert.equal(
    futureExplicitGeminiSnap.windows.some(w => w.windowType === 'current_unconfirmed'),
    false,
    'no unconfirmed item when Gemini reports explicit 5h & weekly bucket_ids',
  )
  assert.deepEqual(
    futureExplicitGeminiSnap.windows.map(w => `${w.windowType}:${w.family}:${w.usedPercent}`),
    [
      'five_hour:gemini:9',
      'five_hour:partner:25',
      'weekly_limit:gemini:15',
      'weekly_limit:partner:40',
    ],
    'Gemini always sorts #1 and Claude / GPT #2 in both 5h and weekly sections even when upstream sends partner first',
  )

  // 5) ComposerQuotaPopover SSR verification (zh & en): 3-section order, Gemini #1 / Claude-GPT #2, unavailable placeholder, local timezone date
  const rel = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
  const locales = loadLocales()
  const zhLoaded = loadSfc(rel, 'quota-popover-agy-contract-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  const enLoaded = loadSfc(rel, 'quota-popover-agy-contract-en', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'en') }) },
  })

  const zhHtml = await renderComponent(zhLoaded.component, {
    visible: true,
    loading: false,
    snapshot: currentGatewaySnap,
  }, { locales, lang: 'zh' })
  const zhText = textOf(zhHtml)

  // Section order: current_unconfirmed -> 5h -> weekly
  const idxUnconfirmed = zhHtml.indexOf('data-section-key="current_unconfirmed"')
  const idx5h = zhHtml.indexOf('data-section-key="5h"')
  const idxWeekly = zhHtml.indexOf('data-section-key="weekly"')
  assert.ok(idxUnconfirmed > -1 && idx5h > idxUnconfirmed && idxWeekly > idx5h, 'renders 3 sections in strict order: current_unconfirmed -> 5h -> weekly')

  // Within 5h and weekly sections, Gemini appears before Claude / GPT
  const section5hHtml = zhHtml.slice(idx5h, idxWeekly)
  const sectionWeeklyHtml = zhHtml.slice(idxWeekly)
  assert.ok(section5hHtml.indexOf('Gemini') < section5hHtml.indexOf('Claude / GPT'), '5h section renders Gemini #1 and Claude / GPT #2')
  assert.ok(sectionWeeklyHtml.indexOf('Gemini') < sectionWeeklyHtml.indexOf('Claude / GPT'), 'weekly section renders Gemini #1 and Claude / GPT #2')

  // Unavailable placeholders show "上游未单独返回" & "—", never "已用 0%", and draw no progress bar
  assert.match(zhText, /当前额度（周期未确认）/)
  assert.match(zhText, /已用 1\.2%/)
  assert.match(zhText, /3 模型共享/)
  assert.match(zhText, /上游未单独返回/)
  assert.doesNotMatch(zhText, /已用 0%/)

  // 5-day-later reset time formats strictly in local timezone with MM-DD HH:mm
  const expectedLocalFiveDays = formatExpectedLocalShortDate(fiveDaysLaterIso)
  assert.ok(
    zhText.includes(`重置：${expectedLocalFiveDays}`),
    `expected local timezone reset "重置：${expectedLocalFiveDays}" in "${zhText}"`,
  )

  // Cross-midnight within 24h reset time also includes MM-DD HH:mm so tomorrow's clock is never mistaken for today
  const nowDate = new Date()
  const tomorrowMorningLocal = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() + 1,
    0,
    15,
    0,
    0,
  )
  if (tomorrowMorningLocal.getTime() - nowDate.getTime() <= 24 * 3600 * 1000) {
    const crossMidnightSnap = parseCloudCodeQuotaPayload({
      items: [{
        provider: 'antigravity',
        quotas: [{
          family: 'gemini',
          window: 'unknown',
          remaining_fraction: 0.5,
          reset_at: tomorrowMorningLocal.toISOString(),
        }],
      }],
    })
    const crossHtml = await renderComponent(zhLoaded.component, {
      visible: true,
      loading: false,
      snapshot: crossMidnightSnap,
    }, { locales, lang: 'zh' })
    assert.ok(
      textOf(crossHtml).includes(formatExpectedLocalShortDate(tomorrowMorningLocal.toISOString())),
      'cross-midnight <24h reset time includes local MM-DD HH:mm',
    )
  }

  // English SSR check
  const enHtml = await renderComponent(enLoaded.component, {
    visible: true,
    loading: false,
    snapshot: currentGatewaySnap,
  }, { locales, lang: 'en' })
  const enText = textOf(enHtml)
  assert.match(enText, /Current Quota \(Cycle Unconfirmed\)/)
  assert.match(enText, /Not separately reported upstream/)
  assert.ok(enText.includes(`Resets: ${expectedLocalFiveDays}`))

  // 6) Full recursive key parity between zh-CN.json and en.json
  const zhJson = JSON.parse(read('src/locales/zh-CN.json'))
  const enJson = JSON.parse(read('src/locales/en.json'))
  const collectRecursiveKeys = (obj, prefix = '') => {
    const keys = []
    for (const key of Object.keys(obj).sort()) {
      const path = prefix ? `${prefix}.${key}` : key
      const val = obj[key]
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        keys.push(...collectRecursiveKeys(val, path))
      } else {
        keys.push(path)
      }
    }
    return keys
  }
  assert.deepEqual(collectRecursiveKeys(zhJson), collectRecursiveKeys(enJson), 'zh-CN.json and en.json must maintain 100% recursive key parity')
})

test('codingplan_v1 domestic provider inference selects Bailian, Volcengine, DeepSeek and other Chinese AI pools precisely', () => {
  const cases = [
    { provider: 'BAILIAN', providerLabel: '阿里云百炼', model: 'qwen3-coder-plus', planName: '阿里云百炼' },
    { provider: 'volcengine', model: 'doubao-seed-2.0-code', planName: '方舟 Coding Plan' },
    { provider: 'deepseek', model: 'deepseek-v3.2', planName: 'DeepSeek Coding Plan' },
    { provider: 'hunyuan', model: 'hunyuan-code', planName: '混元 Coding Plan' },
    { provider: 'stepfun', model: 'step-3', planName: '阶跃 Coding Plan' },
    { provider: 'ernie', model: 'ernie-4.5-turbo', planName: '千帆 Coding Plan' },
    { provider: 'yi', model: 'yi-large', planName: '零一 Coding Plan' },
    { provider: 'siliconflow', model: 'siliconflow-auto', planName: 'SiliconFlow Coding Plan' },
  ]
  const payload = {
    items: cases.map((entry, index) => ({
      id: `domestic-${index}`,
      provider: entry.provider,
      ...(entry.providerLabel ? { provider_label: entry.providerLabel } : {}),
      quotas: [{ window: 'daily', used_percent: index + 1 }],
    })),
  }

  for (const entry of cases) {
    const snap = parseCloudCodeQuotaPayload(payload, {
      adapter: 'mindcraft-internal-antigravity',
      model: entry.model,
    })
    assert.equal(snap.ok, true, `${entry.model} selects a valid pool`)
    assert.equal(snap.planName, entry.planName, `${entry.model} hits ${entry.provider}`)
    assert.equal(snap.windows[0].windowType, 'daily_limit')
    assert.equal(snap.windows[0].usedPercent, cases.indexOf(entry) + 1)
  }

  const bailianExactBase = parseCloudCodeQuotaPayload({
    items: [
      { provider: 'deepseek', quotas: [{ window: 'daily', used_percent: 90 }] },
      { provider: 'bailian', supported_models: ['qwen3-coder-plus'], quotas: [{ window: 'daily', used_percent: 12 }] },
    ],
  }, { model: 'qwen3-coder-plus-high' })
  assert.equal(bailianExactBase.planName, '百炼 Coding Plan')
  assert.equal(bailianExactBase.windows[0].usedPercent, 12)
})

test('codingplan_v1 recognizes daily/24h and hourly/1h aliases and bucket IDs without false model grouping', () => {
  const cases = [
    { window: 'daily', expectedType: 'daily_limit', expectedCycle: '24h', label: '每日额度' },
    { window: '24h', expectedType: 'daily_limit', expectedCycle: '24h', label: '日额度' },
    { window: '1d', expectedType: 'daily_limit', expectedCycle: '24h', label: 'daily_limit' },
    { window: 'day', expectedType: 'daily_limit', expectedCycle: '24h', label: 'daily' },
    { window: 'other', bucketId: 'qwen-daily', expectedType: 'daily_limit', expectedCycle: '24h', label: '24h' },
    { window: 'hourly', expectedType: 'hourly_limit', expectedCycle: '1h', label: '每小时额度' },
    { window: '1h', expectedType: 'hourly_limit', expectedCycle: '1h', label: '小时额度' },
    { window: 'hour', expectedType: 'hourly_limit', expectedCycle: '1h', label: 'hourly_limit' },
    { window: '60m', expectedType: 'hourly_limit', expectedCycle: '1h', label: '1h' },
    { window: 'other', bucketId: 'qwen-hourly', expectedType: 'hourly_limit', expectedCycle: '1h', label: 'hourly' },
  ]

  for (const entry of cases) {
    const snap = parseCloudCodeQuotaPayload({
      items: [{
        provider: 'bailian',
        quotas: [{
          window: entry.window,
          ...(entry.bucketId ? { bucket_id: entry.bucketId } : {}),
          label: entry.label,
          used_percent: 20,
        }],
      }],
    }, { model: 'qwen3-coder-plus' })
    assert.equal(snap.ok, true)
    assert.equal(snap.windows.length, 1)
    assert.equal(snap.windows[0].windowType, entry.expectedType, `${entry.window} / ${entry.bucketId || ''}`)
    assert.equal(snap.windows[0].cycleKind, entry.expectedCycle)
    assert.equal(snap.windows[0].label, '', 'generic cycle label is not mistaken for a model family')
    assert.equal(snap.windows[0].groupItem, false)
    assert.equal(snap.windows[0].modelCount, 0)
  }
})

test('ComposerQuotaPopover renders daily/hourly titles, tokens/currency/calls/requests/value_text pills and grouped cycle sections', async () => {
  const snap = parseCloudCodeQuotaPayload({
    items: [{
      provider: 'bailian',
      plan_label: '百炼 Coding Plan',
      quotas: [
        { window: 'daily', label: '每日额度', used_value: 12500000, limit_value: 50000000, value_unit: 'TOKENS' },
        { window: 'hourly', label: '每小时额度', used_value: 18.5, limit_value: 100, value_unit: 'RMB' },
        { window: 'weekly', used_value: 3.2, limit_value: 20, value_unit: 'USD' },
        { window: 'total', used_value: 450, limit_value: 2000, value_unit: 'calls' },
        { window: 'monthly', label: 'MCP', used_percent: 7, value_text: '已使用 18 次 / 共 100 次' },
      ],
      extra_windows: [
        { id: 'api_requests', window_type: 'monthly', label: 'API', used_value: 75, limit_value: 300, value_unit: 'requests' },
        { id: 'rpm_limit', window_type: 'monthly', label: 'RPM', used_value: 12, limit_value: 60, value_unit: 'rpm' },
      ],
    }],
  }, { model: 'qwen3-coder-plus' })

  assert.equal(snap.ok, true)
  assert.equal(snap.windows.every(w => !w.groupItem && w.modelCount === 0), true)
  assert.equal(snap.windows[0].valueUnit, 'tokens')
  assert.equal(snap.windows[1].valueUnit, 'cny')
  assert.equal(snap.windows[2].valueUnit, 'usd')
  assert.equal(snap.windows[4].valueText, '已使用 18 次 / 共 100 次')
  assert.equal(snap.windows[5].valueUnit, 'requests')
  assert.equal(snap.windows[6].valueUnit, 'rpm')

  const rel = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
  const locales = loadLocales()
  const zhLoaded = loadSfc(rel, 'quota-popover-domestic-units-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  const zhHtml = await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: snap }, { locales, lang: 'zh' })
  const zhText = textOf(zhHtml)
  assert.match(zhText, /每日额度/)
  assert.match(zhText, /每小时额度/)
  assert.match(zhText, /12\.5M \/ 50M Tokens/)
  assert.match(zhText, /¥18\.50 \/ ¥100\.00/)
  assert.match(zhText, /\$3\.20 \/ \$20\.00/)
  assert.match(zhText, /450 \/ 2,000/)
  assert.match(zhText, /75 \/ 300/)
  assert.match(zhText, /12 \/ 60/)
  assert.match(zhText, /已使用 18 次 \/ 共 100 次/)

  const enLoaded = loadSfc(rel, 'quota-popover-domestic-units-en', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'en') }) },
  })
  const enText = textOf(await renderComponent(enLoaded.component, { visible: true, loading: false, snapshot: snap }, { locales, lang: 'en' }))
  assert.match(enText, /Daily Quota/)
  assert.match(enText, /Hourly Quota/)
  assert.match(enText, /12\.5M \/ 50M Tokens/)

  const groupedSnap = parseCloudCodeQuotaPayload({
    items: [{
      provider: 'bailian',
      quotas: [
        { window: 'daily', family: 'qwen', label: 'Qwen Coder', used_percent: 20, models: ['qwen3-coder-plus'] },
        { window: 'daily', family: 'qwq', label: 'QwQ', used_percent: 30, models: ['qwq-32b'] },
        { window: 'hourly', family: 'qwen', label: 'Qwen Coder', used_percent: 10, models: ['qwen3-coder-plus'] },
      ],
    }],
  }, { model: 'qwen3-coder-plus' })
  const groupedHtml = await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: groupedSnap }, { locales, lang: 'zh' })
  assert.match(groupedHtml, /data-section-key="daily"/)
  assert.match(groupedHtml, /data-section-key="hourly"/)
  assert.doesNotMatch(groupedHtml, /data-section-key="models"/)
  assert.deepEqual(groupedSnap.windows[0].models, ['Qwen3 Coder Plus'])
})

test('codingplan_v1 balance-only providers return cash_balance cards with plan, account and pool metadata', async () => {
  const payload = {
    items: [
      {
        provider: 'bailian',
        quotas: [{ window: 'daily', used_percent: 10 }],
      },
      {
        provider: 'deepseek',
        plan_label: 'DeepSeek 余额套餐',
        plan_tier: 'pro',
        status: 'warning',
        statistics: { total: 3, active_count: 2, warning_count: 1 },
        is_available: true,
        balances: [{ currency: 'CNY', totalBalance: '88.60', toppedUpBalance: '80.00', grantedBalance: '8.60' }],
      },
      {
        provider: 'hunyuan',
        available_balance: '12.30',
        currency: 'USD',
        topped_up_balance: '10.00',
        granted_balance: '2.30',
      },
    ],
  }
  const deepseekSnap = parseCloudCodeQuotaPayload(payload, { model: 'deepseek-v3.2', queriedAt: 123456 })
  assert.equal(deepseekSnap.ok, true)
  assert.equal(deepseekSnap.kind, 'cash_balance')
  assert.equal(deepseekSnap.planName, 'DeepSeek 余额套餐')
  assert.equal(deepseekSnap.planTier, 'Pro')
  assert.equal(deepseekSnap.accountStatus, 'warning')
  assert.equal(deepseekSnap.poolSummary.readyCount, 3)
  assert.equal(deepseekSnap.poolSummary.total, 3)
  assert.equal(deepseekSnap.queriedAt, 123456)
  assert.deepEqual(deepseekSnap.balances[0], {
    currency: 'CNY',
    totalBalance: '88.60',
    toppedUpBalance: '80.00',
    grantedBalance: '8.60',
    unlimited: false,
    isAvailable: true,
    subKind: 'deepseek',
  })

  const hunyuanSnap = parseCloudCodeQuotaPayload(payload, { model: 'hunyuan-code' })
  assert.equal(hunyuanSnap.kind, 'cash_balance')
  assert.equal(hunyuanSnap.planName, '混元 Coding Plan')
  assert.equal(hunyuanSnap.balances[0].currency, 'USD')
  assert.equal(hunyuanSnap.balances[0].totalBalance, '12.30')
  assert.equal(hunyuanSnap.windows.length, 0)

  const rel = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
  const locales = loadLocales()
  const zhLoaded = loadSfc(rel, 'quota-popover-domestic-balance-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  const html = await renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot: deepseekSnap }, { locales, lang: 'zh' })
  const text = textOf(html)
  assert.match(text, /DeepSeek 余额套餐/)
  assert.match(text, /额度偏低/)
  assert.match(text, /共享池 3\/3 可用/)
  assert.match(text, /¥88\.60/)
  assert.match(text, /充值：¥80\.00/)
  assert.match(text, /赠金：¥8\.60/)
  assert.doesNotMatch(html, /qp-progress-track/)
})

test('domestic model display names and sort keys handle Qwen, QwQ, Doubao, GLM, DeepSeek, Kimi and ERNIE naturally', () => {
  assert.equal(formatQuotaModelName('qwen3-coder-plus'), 'Qwen3 Coder Plus')
  assert.equal(formatQuotaModelName('qwq-32b'), 'QwQ 32B')
  assert.equal(formatQuotaModelName('doubao-seed-2.0-code'), 'Doubao Seed 2.0 Code')
  assert.equal(formatQuotaModelName('glm-5.1'), 'GLM-5.1')
  assert.equal(formatQuotaModelName('deepseek-v3.2'), 'DeepSeek V3.2')
  assert.equal(formatQuotaModelName('kimi-k2.5'), 'Kimi K2.5')
  assert.equal(formatQuotaModelName('ernie-4.5-turbo'), 'ERNIE 4.5 Turbo')
  assert.equal(formatQuotaModelName('hunyuan-2.0-instruct'), 'Hunyuan 2.0 Instruct')

  assert.deepEqual(sortQuotaModels([
    'qwen2.5-coder-plus',
    'qwen3-coder-plus',
    'qwen3.5-coder-plus',
  ]), [
    'Qwen3.5 Coder Plus',
    'Qwen3 Coder Plus',
    'Qwen2.5 Coder Plus',
  ])
  assert.deepEqual(sortQuotaModels(['deepseek-v3', 'deepseek-v3.2']), ['DeepSeek V3.2', 'DeepSeek V3'])
  assert.deepEqual(sortQuotaModels(['kimi-k2', 'kimi-k2.5']), ['Kimi K2.5', 'Kimi K2'])
})

// ═══════════════════════ 智谱 CodingPlan 额度修复回归 ═══════════════════════
// 实机问题：codingplan_v1 多供应商共享池下把会话模型切到 glm-5.4 后点 [额度]，浮层却显示
// ChatGPT Plus（5 小时额度 / 本周额度 · ChatGPT / Codex）与「重置卡库存：暂无可用重置卡」。

const SHELL_SFC = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const POPOVER_SFC = 'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue'
const POOL_RESET_AT = '2026-12-22T14:00:00Z'
const POOL_WEEK_RESET_AT = '2026-12-28T14:00:00Z'
const settle = () => new Promise(resolve => setImmediate(resolve))

/** 智谱原生 5 小时窗口行（unit 3 = 小时 × 5）。 */
const ZHIPU_NATIVE_5H = Object.freeze({
  type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 28000, currentValue: 168, remaining: 27832, percentage: 0,
  nextResetTime: 1769089200000,
})
/** 智谱原生周窗口行（unit 6 = 周），重置时间为 'YYYY-MM-DD HH:mm:ss' 字符串。 */
const ZHIPU_NATIVE_WEEK = Object.freeze({
  type: 'TOKENS_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 70000, remaining: 70000, percentage: 50,
  nextResetTime: '2026-12-28 00:00:00',
})

const codexPlusPoolItem = () => ({
  id: 'codex-plus',
  provider: 'codex',
  provider_label: 'OpenAI Codex',
  plan_type: 'plus',
  plan_label: 'ChatGPT Plus',
  quotas: [{ window: '5h', used_percent: 14.5, reset_at: '2026-12-22T13:00:00Z', models: ['gpt-5.4'] }],
  weekly_quotas: [{ window: 'weekly', used_percent: 31, reset_at: '2026-12-28T13:00:00Z' }],
  reset_cards: [],
  reset_cards_reported: false,
})

const agyUltraPoolItem = () => ({
  id: 'agy-ultra',
  provider: 'antigravity',
  provider_label: 'Antigravity',
  plan_type: 'g1-ultra-tier',
  plan_label: 'Google AI Ultra',
  quotas: [{ family: 'partner', label: 'Claude / GPT', window: '5h', remaining_percent: 75, reset_at: POOL_RESET_AT, models: ['claude-sonnet-5-5'] }],
})

const quotaOfPool = (payload, model) => parseCloudCodeQuotaPayload(payload, {
  adapter: 'mindcraft-internal-antigravity',
  channelName: 'MindCraft CodingPlan',
  model,
})

/**
 * 从公共壳截出「额度与订阅浮层」状态块，用真实 computed / ref / watch 驱动（不挂载 5000+ 行的整个 SFC）。
 * 块内自由变量：hasProfileIpc / profile / runtimeModelValue / activeTab / invoke。
 */
function mountShellQuotaState({ invoke, runtimeModelValue = ref(''), activeTab = computed(() => null) }) {
  const source = read(SHELL_SFC)
  const start = source.indexOf('// 额度与订阅浮层：')
  const end = source.indexOf('async function openQuotaPopover()')
  assert.ok(start > 0 && end > start, 'CliAgentPanelShell 额度状态块边界必须存在')
  const scope = effectScope()
  const state = scope.run(() => new Function(
    'computed', 'ref', 'watch', 'hasProfileIpc', 'profile', 'runtimeModelValue', 'activeTab', 'invoke',
    `${source.slice(start, end)}
    return { hasQuotaSupport, quotaPopoverVisible, quotaLoading, quotaSnapshot, quotaQueryModel, refreshQuota, resetQuotaOnProviderChange }`,
  )(
    computed, ref, watch, hasProfileIpc,
    { ipc: { queryQuota: 'claude-query-quota' } },
    runtimeModelValue, activeTab, invoke,
  ))
  return { state, stop: () => scope.stop() }
}

test('CliAgentPanelShell 额度浮层按当前会话模型查询：invoke 透传 model、切模型即作废旧快照、关闭态 / 切会话零自动请求', async () => {
  const shell = read(SHELL_SFC)
  assert.match(shell, /const quotaQueryModel = computed\(\(\) => String\(runtimeModelValue\.value \|\| activeTab\.value\?\.model \|\| ''\)\.trim\(\)\)/)
  assert.match(shell, /invoke\('queryQuota', \{ force: Boolean\(force\), model: quotaQueryModel\.value \}\)/)
  assert.match(
    shell,
    /watch\(\[quotaQueryModel, \(\) => activeTab\.value\?\.id \|\| ''\], \(\[nextModel, tabId\], \[prevModel, prevTabId\]\) => \{\s*if \(nextModel === prevModel\) return\s*quotaRequestSeq \+= 1\s*quotaSnapshot\.value = null\s*quotaLoading\.value = false\s*const sessionSwitched = tabId !== prevTabId\s*if \(quotaPopoverVisible\.value && !sessionSwitched\) void refreshQuota\(\{ force: false \}\)/,
    '切模型：作废旧快照；仅同一会话内切模型且浮层打开时自动刷新',
  )

  // preload 桥原样透传 model（主进程各 *Agent.js 读 payload?.model || runtime?.model）
  const bridged = []
  const bridge = createAgentBridge({
    invoke: async (channel, payload) => { bridged.push([channel, payload]); return { ok: true } },
    send: () => {}, sendSync: () => null, on: () => {}, removeListener: () => {}, removeAllListeners: () => {},
  })
  await bridge.claudeQueryQuota({ force: false, model: 'glm-5.4' })
  assert.deepEqual(bridged.at(-1), ['claude-query-quota', { force: false, model: 'glm-5.4' }])

  const invoked = []
  let responder = async () => ({ ok: true, kind: 'windowed_plan', planName: 'GLM Coding Plan', windows: [] })
  const invoke = async (name, payload) => { invoked.push([name, payload]); return responder(payload) }
  const runtimeModelValue = ref('glm-5.4')
  const { state, stop } = mountShellQuotaState({ invoke, runtimeModelValue })
  try {
    // 1) 浮层打开：查询携带当前会话模型（不再只带 force，主进程无需回落渠道默认 rt.model）
    assert.equal(state.hasQuotaSupport.value, true)
    state.quotaPopoverVisible.value = true
    await state.refreshQuota({ force: false })
    assert.deepEqual(invoked, [['queryQuota', { force: false, model: 'glm-5.4' }]])
    assert.equal(state.quotaSnapshot.value.planName, 'GLM Coding Plan')
    assert.equal(state.quotaLoading.value, false)

    // 2) 浮层打开时切模型：旧快照立即作废，并按新模型自动刷新（非强制）
    let resolveAuto
    responder = () => new Promise(resolve => { resolveAuto = resolve })
    runtimeModelValue.value = 'gpt-5.4'
    await nextTick()
    assert.equal(state.quotaSnapshot.value, null, '旧模型的快照不得残留')
    assert.equal(state.quotaLoading.value, true)
    assert.deepEqual(invoked.at(-1), ['queryQuota', { force: false, model: 'gpt-5.4' }])
    resolveAuto({ ok: true, kind: 'windowed_plan', planName: 'GPT' })
    await settle()
    assert.equal(state.quotaSnapshot.value.planName, 'GPT')

    // 3) 旧模型的在途响应晚到：请求序号已作废，不得覆盖新模型的快照
    const resolvers = []
    responder = () => new Promise(resolve => { resolvers.push(resolve) })
    const stale = state.refreshQuota({ force: false }) // gpt-5.4 在途
    runtimeModelValue.value = 'claude-sonnet-5-5'
    await nextTick() // 自动刷新 claude-sonnet-5-5 在途
    assert.equal(resolvers.length, 2)
    resolvers[0]({ ok: true, kind: 'windowed_plan', planName: 'STALE' })
    await stale
    assert.equal(state.quotaSnapshot.value, null, '旧模型在途响应被丢弃')
    assert.equal(state.quotaLoading.value, true, '新模型请求仍在途，不得被旧请求的 finally 熄灭')
    resolvers[1]({ ok: true, kind: 'windowed_plan', planName: 'FRESH' })
    await settle()
    assert.equal(state.quotaSnapshot.value.planName, 'FRESH')
    assert.equal(state.quotaLoading.value, false)

    // 4) 浮层关闭时切模型：只作废旧快照，零自动请求（P0/P1 切会话零网络开销）
    responder = async () => ({ ok: true, kind: 'windowed_plan', planName: 'X', windows: [] })
    state.quotaPopoverVisible.value = false
    const beforeClosedSwitch = invoked.length
    runtimeModelValue.value = 'kimi-k2.7'
    await nextTick()
    assert.equal(invoked.length, beforeClosedSwitch, '关闭态切模型不得发任何请求')
    assert.equal(state.quotaSnapshot.value, null)
    assert.equal(state.quotaLoading.value, false)

    // 5) 切渠道：强制刷新同样带当前会话模型
    state.quotaPopoverVisible.value = true
    state.resetQuotaOnProviderChange()
    assert.deepEqual(invoked.at(-1), ['queryQuota', { force: true, model: 'kimi-k2.7' }])
    await settle()

    // 6) 运行时无值时回落会话 tab 上保存的模型；两者皆空则不传
    const tabId = ref('chat-1')
    const tabModel = ref('glm-5.4')
    const activeTab = computed(() => (tabId.value ? { id: tabId.value, model: tabModel.value } : null))
    const sessionScoped = mountShellQuotaState({ invoke, runtimeModelValue: ref(''), activeTab })
    assert.equal(sessionScoped.state.quotaQueryModel.value, 'glm-5.4')
    tabModel.value = '   '
    assert.equal(sessionScoped.state.quotaQueryModel.value, '')

    // 7) 浮层打开时切到「模型不同的会话」：只作废旧快照，不自动请求（浮层随后会被会话切换关闭）
    tabModel.value = 'gpt-5.4'
    sessionScoped.state.quotaPopoverVisible.value = true
    await sessionScoped.state.refreshQuota({ force: false })
    assert.deepEqual(invoked.at(-1), ['queryQuota', { force: false, model: 'gpt-5.4' }])
    const beforeSessionSwitch = invoked.length
    tabId.value = 'chat-2'
    tabModel.value = 'glm-5.4'
    await nextTick()
    assert.equal(invoked.length, beforeSessionSwitch, '切会话引发的模型变化不得自动请求')
    assert.equal(sessionScoped.state.quotaSnapshot.value, null, '旧会话的快照不得残留')

    // 同一新会话内再切模型：浮层仍打开 → 按新模型自动刷新
    tabModel.value = 'kimi-k2.7'
    await nextTick()
    assert.deepEqual(invoked.at(-1), ['queryQuota', { force: false, model: 'kimi-k2.7' }])
    sessionScoped.stop()
  } finally {
    stop()
  }
})

test('codingplan_v1 共享池防串台：模型可识别厂商却不在池内 → 该厂商「套餐不匹配」；目标条目 error / disabled → 如实返回它自己，绝不回落 ChatGPT Plus', () => {
  const codexPlus = codexPlusPoolItem()
  const agyUltra = agyUltraPoolItem()
  const poolWithoutZhipu = { items: [codexPlus, agyUltra] }

  // 1) glm-5.4 不在池内：智谱套餐不匹配错误态（而不是 items[0] 的 ChatGPT Plus，也不是 Antigravity 池）
  const mismatch = quotaOfPool(poolWithoutZhipu, 'glm-5.4')
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.kind, 'error')
  assert.equal(mismatch.reason, 'auth_or_plan_mismatch')
  assert.equal(mismatch.adapter, 'zhipu-coding-plan')
  assert.equal(mismatch.planName, 'GLM Coding Plan')
  assert.equal(mismatch.channelName, 'MindCraft CodingPlan')
  assert.deepEqual(mismatch.windows, [])
  assert.equal(mismatch.resetCards, null)
  assert.doesNotMatch(JSON.stringify(mismatch), /ChatGPT|OpenAI|Google AI|Antigravity/, '不得残留别家套餐的任何痕迹')
  assert.equal(quotaOfPool(poolWithoutZhipu, 'kimi-k2.7').planName, 'Kimi Coding Plan')
  assert.equal(quotaOfPool(poolWithoutZhipu, 'minimax-m2').planName, 'MiniMax Coding Plan')

  // 2) 池内模型照常命中
  const codexSnap = quotaOfPool(poolWithoutZhipu, 'gpt-5.4')
  assert.equal(codexSnap.ok, true)
  assert.equal(codexSnap.planName, 'ChatGPT Plus')
  assert.equal(codexSnap.planTier, 'Plus')
  assert.deepEqual(codexSnap.windows.map(w => `${w.windowType}:${w.usedPercent}`), ['five_hour:14.5', 'weekly_limit:31'])
  const agySnap = quotaOfPool(poolWithoutZhipu, 'claude-sonnet-5-5')
  assert.equal(agySnap.ok, true)
  assert.equal(agySnap.planName, 'Google AI Ultra')
  assert.equal(agySnap.planTier, 'Ultra')

  // 3) 池内唯一的智谱条目处于 error：返回智谱条目的真实错误，而不是 activeItems[0] 的 ChatGPT Plus
  const zhipuErrored = {
    id: 'zhipu-max', provider: 'zhipu', provider_label: '智谱 GLM', plan_label: 'GLM Coding Plan',
    status: 'error', error: '上游 429：请求过于频繁',
  }
  const rateLimited = quotaOfPool({ items: [codexPlus, zhipuErrored, agyUltra] }, 'glm-5.4')
  assert.equal(rateLimited.ok, false)
  assert.equal(rateLimited.kind, 'error')
  assert.equal(rateLimited.reason, 'rate_limited')
  assert.equal(rateLimited.adapter, 'zhipu-coding-plan')
  assert.equal(rateLimited.planName, 'GLM Coding Plan')
  assert.equal(rateLimited.accountStatus, 'error')
  assert.match(rateLimited.error, /429/)
  const networkDown = quotaOfPool({ items: [codexPlus, { ...zhipuErrored, error: 'ECONNRESET' }] }, 'glm-5.4')
  assert.equal(networkDown.ok, false)
  assert.equal(networkDown.reason, 'network_error')
  assert.equal(networkDown.planName, 'GLM Coding Plan')
  assert.equal(networkDown.error, 'ECONNRESET')

  // 4) 智谱条目被禁用但仍带额度：返回它自己的窗口与「已禁用」状态
  const zhipuDisabled = {
    id: 'zhipu-off', provider: 'zhipu', plan_label: 'GLM Coding Plan', disabled: true, supported_models: ['glm-5.4'],
    quotas: [{ window: '5h', used_percent: 25, used_value: 7000, limit_value: 28000, remaining_value: 21000, value_unit: 'points', reset_at: POOL_RESET_AT }],
  }
  const disabledSnap = quotaOfPool({ items: [codexPlus, zhipuDisabled] }, 'glm-5.4')
  assert.equal(disabledSnap.ok, true)
  assert.equal(disabledSnap.planName, 'GLM Coding Plan')
  assert.equal(disabledSnap.accountStatus, 'disabled')
  assert.deepEqual(disabledSnap.windows.map(w => `${w.windowType}:${w.usedPercent}:${w.usedValue}`), ['five_hour:25:7000'])

  // 5) 池内存在无 provider 的旧版兼容条目：维持旧行为（按 Antigravity 池处理），不误判为池错配
  const legacyAgy = {
    id: 'legacy', plan_type: 'g1-pro-tier', plan_label: 'Google AI Pro',
    quotas: [{ family: 'partner', label: 'Claude / GPT', window: '5h', remaining_percent: 80 }],
  }
  const legacySnap = quotaOfPool({ items: [legacyAgy, codexPlus] }, 'glm-5.4')
  assert.equal(legacySnap.ok, true)
  assert.equal(legacySnap.planName, 'Google AI Pro')

  // 6) 全部条目都 error / disabled 且没有目标厂商：同样给出目标厂商的套餐不匹配（旧行为会取 list[0]）
  const allDown = quotaOfPool({ items: [{ ...codexPlus, status: 'error', error: 'x' }, { ...agyUltra, disabled: true }] }, 'kimi-k2.7')
  assert.equal(allDown.ok, false)
  assert.equal(allDown.reason, 'auth_or_plan_mismatch')
  assert.equal(allDown.planName, 'Kimi Coding Plan')

  // 7) provider 别名 / 套餐后缀归一到标准厂商 key
  const decoy = { ...codexPlus, id: 'decoy' }
  const aliasCases = [
    ['zhipu-coding-plan', 'glm-5.4', 'GLM Coding Plan'],
    ['ZhipuAI', 'glm-5.4', 'GLM Coding Plan'],
    ['z.ai', 'glm-5.4', 'GLM Coding Plan'],
    ['z-ai-coding', 'glm-5.4', 'GLM Coding Plan'],
    ['zai', 'glm-5.4', 'GLM Coding Plan'],
    ['glm-coding', 'glm-5.4', 'GLM Coding Plan'],
    ['kimi-coding', 'kimi-k2.7', 'Kimi Coding Plan'],
    ['minimax-coding-plan', 'minimax-m2', 'MiniMax Coding Plan'],
    ['bailian-coding-plan', 'qwen3-coder-plus', '百炼 Coding Plan'],
    ['volcengine-coding', 'doubao-seed-2.0-code', '方舟 Coding Plan'],
    ['deepseek-coding-plan', 'deepseek-v3.2', 'DeepSeek Coding Plan'],
    ['hunyuan-coding', 'hunyuan-code', '混元 Coding Plan'],
    ['stepfun-coding-plan', 'step-3', '阶跃 Coding Plan'],
    ['ernie-coding-plan', 'ernie-4.5-turbo', '千帆 Coding Plan'],
    ['yi-coding-plan', 'yi-large', '零一 Coding Plan'],
    ['siliconflow-coding-plan', 'siliconflow-auto', 'SiliconFlow Coding Plan'],
  ]
  for (const [provider, model, planName] of aliasCases) {
    const snap = quotaOfPool({ items: [decoy, { id: 'target', provider, quotas: [{ window: '5h', used_percent: 77 }] }] }, model)
    assert.equal(snap.ok, true, `${provider} / ${model}`)
    assert.equal(snap.planName, planName, `${provider} / ${model}`)
    assert.deepEqual(snap.windows.map(w => w.usedPercent), [77], `${provider} / ${model}：命中的必须是目标条目`)
  }
  // codex 的别名单独验证（decoy 本身就是 codex 条目，会与它同分）
  const codexAlias = quotaOfPool({ items: [{ id: 'target', provider: 'codex-plan', quotas: [{ window: '5h', used_percent: 77 }] }] }, 'o3-pro')
  assert.equal(codexAlias.planName, 'OpenAI Codex')
  assert.deepEqual(codexAlias.windows.map(w => w.usedPercent), [77])

  // 8) 条目只有中文厂商 label（无 provider）时，按模型推断厂商同样能命中
  const labelCases = [
    ['智谱 GLM', 'glm-5.4'], ['月之暗面 Kimi', 'kimi-k2.7'], ['阿里云百炼', 'qwen3-coder-plus'],
    ['火山方舟', 'doubao-seed-2.0-code'], ['深度求索', 'deepseek-v3.2'], ['混元', 'hunyuan-code'],
    ['阶跃星辰', 'step-3'], ['千帆文心', 'ernie-4.5-turbo'], ['零一万物', 'yi-large'],
    ['硅基流动', 'siliconflow-auto'], ['稀宇科技', 'minimax-m2'],
  ]
  labelCases.forEach(([providerLabel, model], index) => {
    const usedPercent = 10 + index
    const snap = quotaOfPool({
      items: [decoy, { id: `label-${index}`, provider_label: providerLabel, quotas: [{ window: '5h', used_percent: usedPercent }] }],
    }, model)
    assert.equal(snap.ok, true, `${providerLabel} / ${model}`)
    assert.equal(snap.windows.some(w => w.usedPercent === usedPercent), true, `${providerLabel}：应按「${model}」命中自己的条目`)
    assert.equal(snap.windows.some(w => w.usedPercent === 14.5), false, `${providerLabel}：不得命中别家条目`)
  })
  // plan_label 同样参与厂商推断
  const planLabelOnly = quotaOfPool({ items: [decoy, { id: 'plan-label-only', plan_label: 'GLM Coding Plan', quotas: [{ window: '5h', used_percent: 66 }] }] }, 'glm-5.4')
  assert.equal(planLabelOnly.ok, true)
  assert.equal(planLabelOnly.windows.some(w => w.usedPercent === 66), true, '应按 plan_label 命中目标条目')
  assert.equal(planLabelOnly.windows.some(w => w.usedPercent === 14.5), false, '不得命中别家条目')
})

test('codingplan_v1 额度查询按会话模型分缓存键：glm-5.4 / gpt-5.4 / 无模型各自命中自己的池并独立缓存', async () => {
  const pool = {
    items: [
      codexPlusPoolItem(),
      {
        id: 'zhipu-max', provider: 'zhipu', plan_label: 'GLM Coding Plan', plan_tier: 'max',
        quotas: [{ window: '5h', used_percent: 25, used_value: 7000, limit_value: 28000, remaining_value: 21000, value_unit: 'points', reset_at: POOL_RESET_AT }],
        weekly_quotas: [{ window: 'weekly', used_percent: 50, used_value: 70000, limit_value: 140000, remaining_value: 70000, value_unit: 'points', reset_at: POOL_WEEK_RESET_AT }],
      },
      agyUltraPoolItem(),
    ],
  }
  const seen = []
  const service = createChannelQuotaService({
    fetchImpl: async (url) => {
      seen.push(url)
      return { status: 200, ok: true, headers: new Map(), text: async () => JSON.stringify(pool) }
    },
  })
  const base = {
    provider: 'claude',
    authMode: 'apiKey',
    channelId: 'cp-model-key',
    channelName: 'MindCraft CodingPlan',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'TEST_ONLY_SYNTHETIC_KEY',
  }

  const glm = await service.queryQuota({ ...base, model: 'glm-5.4' })
  assert.equal(seen.at(-1), 'https://api.mindcraft.com.cn/codingplan_v1/quotas?model=glm-5.4')
  assert.equal(glm.ok, true)
  assert.equal(glm.adapter, 'zhipu-coding-plan')
  assert.equal(glm.planName, 'GLM Coding Plan')
  assert.deepEqual(glm.windows.map(w => `${w.windowType}:${w.usedPercent}`), ['five_hour:25', 'weekly_limit:50'])

  const gpt = await service.queryQuota({ ...base, model: 'gpt-5.4' })
  assert.equal(seen.length, 2, '不同会话模型是不同缓存键，必须各查一次上游')
  assert.equal(seen.at(-1), 'https://api.mindcraft.com.cn/codingplan_v1/quotas?model=gpt-5.4')
  assert.equal(gpt.planName, 'ChatGPT Plus')

  const glmAgain = await service.queryQuota({ ...base, model: 'glm-5.4' })
  assert.equal(seen.length, 2, 'TTL 内命中缓存')
  assert.equal(glmAgain.cached, true)
  assert.equal(glmAgain.planName, 'GLM Coding Plan', 'gpt-5.4 的结果不得覆盖 glm-5.4 的缓存')

  // 不带 model（渠道默认）：独立缓存键，维持旧行为取首个可用条目
  const noModel = await service.queryQuota({ ...base })
  assert.equal(seen.length, 3)
  assert.equal(seen.at(-1), 'https://api.mindcraft.com.cn/codingplan_v1/quotas')
  assert.equal(noModel.planName, 'ChatGPT Plus')
  // 直连智谱等与模型无关的 adapter 不追加 model 维：同一把 Key 换模型仍是同一条缓存
  assert.equal(service._cacheSize(), 3)
})

test('codingplan_v1 智谱周额度：quotas[] 里的周窗口（1w / unit 6 / 本周额度 / 原生字段）不再被当成第二个 5 小时分桶', () => {
  const fiveHourRow = { window: '5h', used_percent: 25, used_value: 7000, limit_value: 28000, remaining_value: 21000, value_unit: 'points', reset_at: POOL_RESET_AT }
  const weeklyRow = (extra) => ({
    used_percent: 50, used_value: 70000, limit_value: 140000, remaining_value: 70000, value_unit: 'points', reset_at: POOL_WEEK_RESET_AT,
    ...extra,
  })
  const weeklyVariants = [
    { window: '1w' },
    { window: '7_days' },
    { window: '7days' },
    { window: 'week_limit' },
    { period: '1w' },
    { unit: 6, number: 1 },
    { unit: 4, number: 7 },
    { unit: 5, number: 7 },
    { number: 7 },
    { label: '本周额度' },
    { label: 'GLM 周额度' },
    { label: '7 天额度' },
  ]
  for (const weekly of weeklyVariants) {
    const label = JSON.stringify(weekly)
    const snap = quotaOfPool({ items: [{ id: 'zhipu', provider: 'zhipu', plan_label: 'GLM Coding Plan', quotas: [fiveHourRow, weeklyRow(weekly)] }] }, 'glm-5.4')
    assert.equal(snap.ok, true, label)
    assert.deepEqual(snap.windows.map(w => `${w.id}:${w.windowType}`), ['five_hour:five_hour', 'weekly_limit:weekly_limit'], label)
    assert.equal(snap.windows[1].usedPercent, 50, label)
    assert.equal(snap.windows[1].usedValue, 70000, label)
    assert.equal(snap.windows[1].valueUnit, 'points', label)
    assert.equal(
      snap.windows.every(w => w.groupItem === false && w.modelCount === 0),
      true,
      `${label}：保持单窗口布局（点数胶囊所在），不得升级为模型分组布局`,
    )
  }

  // 只有周窗口（没有 5h 槽位）时，周窗口仍是 weekly_limit
  for (const weekly of [{ unit: 6, number: 1 }, { unit: 4, number: 7 }, { unit: 5, number: 7 }, { window: '1w' }, { label: '本周额度' }]) {
    const onlyWeekly = quotaOfPool({ items: [{ provider: 'zhipu', quotas: [weeklyRow(weekly)] }] }, 'glm-5.4')
    assert.deepEqual(onlyWeekly.windows.map(w => w.windowType), ['weekly_limit'], JSON.stringify(weekly))
  }

  // 标签里的其它明确周期词：只在没有 window 时生效
  const labelCases = [
    [{ label: '5 小时额度', used_percent: 25 }, 'five_hour'],
    [{ label: '每日额度', used_percent: 25 }, 'daily_limit'],
    [{ label: '24 小时额度', used_percent: 25 }, 'daily_limit'],
    [{ label: '每小时额度', used_percent: 25 }, 'hourly_limit'],
    [{ label: '总额度', used_percent: 25 }, 'total_limit'],
    // 显式 window 优先于标签
    [{ label: '本周额度', window: '5h', used_percent: 25 }, 'five_hour'],
  ]
  for (const [row, expectedType] of labelCases) {
    const snap = quotaOfPool({ items: [{ provider: 'zhipu', weekly_quotas: [row] }] }, 'glm-5.4')
    assert.equal(snap.windows[0].windowType, expectedType, JSON.stringify(row))
  }

  // 智谱原生字段行：used / usage / remaining / percentage / nextResetTime（含毫秒时间戳与字符串两种形式）
  const native = quotaOfPool({
    items: [{ provider: 'zhipu', plan_label: 'GLM Coding Plan', quotas: [ZHIPU_NATIVE_5H, ZHIPU_NATIVE_WEEK] }],
  }, 'glm-5.4')
  assert.equal(native.ok, true)
  assert.equal(native.windows.length, 2)
  assert.deepEqual(
    native.windows.map(w => `${w.windowType}:${w.usedPercent}:${w.usedValue}/${w.limitValue}:${w.valueUnit}`),
    ['five_hour:0.6:168/28000:points', 'weekly_limit:50:70000/140000:points'],
  )
  assert.equal(native.windows[0].remainingValue, 27832)
  assert.equal(native.windows[0].resetsAt, new Date(ZHIPU_NATIVE_5H.nextResetTime).toISOString())
  assert.equal(native.windows[1].resetsAt, new Date('2026-12-28T00:00:00').toISOString())

  // 缺 percentage / currentValue：按额度与剩余推导已用量与百分比
  const derived = quotaOfPool({
    items: [{
      provider: 'zhipu',
      quotas: [
        { window: '5h', usage: 28000, remaining: 27160 },
        { window: 'weekly', limit_value: 140000, remaining_value: 70000 },
      ],
    }],
  }, 'glm-5.4')
  assert.deepEqual(derived.windows.map(w => `${w.windowType}:${w.usedValue}:${w.usedPercent}`), ['five_hour:840:3', 'weekly_limit:70000:50'])

  // 有 used_percent / remaining_percent 时以它们为准，percentage 只是最低优先级的兜底
  const explicit = quotaOfPool({
    items: [{ provider: 'zhipu', quotas: [{ window: '5h', used_percent: 12.5, percentage: 99 }, { window: 'weekly', remaining_percent: 40, percentage: 1 }] }],
  }, 'glm-5.4')
  assert.deepEqual(explicit.windows.map(w => w.usedPercent), [12.5, 60])
})

test('直连智谱：无 5h 槽位时 7 天周窗口不落入 five_hour，字符串重置时间参与排序，整数截断的 0% 还原为小数', () => {
  const weeklyLimits = [
    { type: 'CREDIT_LIMIT', unit: 4, number: 7, usage: 140000, currentValue: 70000, remaining: 70000, percentage: 50, nextResetTime: '2026-12-28 00:00:00' },
    { type: 'CREDIT_LIMIT', unit: 5, number: 7, usage: 140000, currentValue: 70000, remaining: 70000, percentage: 50, nextResetTime: '2026-12-28 00:00:00' },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 140000, currentValue: 70000, remaining: 70000, percentage: 50, nextResetTime: 1798082591993 },
    { type: 'CREDIT_LIMIT', number: 7, usage: 140000, currentValue: 70000, remaining: 70000, percentage: 50, nextResetTime: '2026-12-28T00:00:00Z' },
  ]
  for (const limit of weeklyLimits) {
    const label = JSON.stringify(limit)
    const snap = parseZhipuCodingPayload({ code: 200, success: true, data: { level: 'pro', limits: [limit] } }, null, { channelName: 'GLM-CodingPlan' })
    assert.equal(snap.ok, true, label)
    assert.equal(snap.planName, 'GLM Coding Plan', label)
    assert.equal(snap.planTier, 'Pro', label)
    assert.deepEqual(snap.windows.map(w => `${w.id}:${w.windowType}`), ['weekly_limit:weekly_limit'], `${label}：周窗口不得因没有 5h 槽位而落入 five_hour`)
    assert.equal(snap.windows[0].usedPercent, 50, label)
    assert.equal(snap.windows[0].limitValue, 140000, label)
    assert.equal(snap.windows[0].valueUnit, 'points', label)
  }
  assert.equal(
    parseZhipuCodingPayload({ code: 200, data: { limits: [weeklyLimits[0]] } }).windows[0].resetsAt,
    new Date('2026-12-28T00:00:00').toISOString(),
    "'YYYY-MM-DD HH:mm:ss' 字符串重置时间可解析",
  )
  assert.equal(
    parseZhipuCodingPayload({ code: 200, data: { limits: [weeklyLimits[2]] } }).windows[0].resetsAt,
    new Date(1798082591993).toISOString(),
  )

  // 5 小时 + 周窗口并存：顺序与分类都正确
  const both = parseZhipuCodingPayload({ code: 200, data: { limits: [weeklyLimits[0], ZHIPU_NATIVE_5H] } })
  assert.deepEqual(both.windows.map(w => w.windowType), ['five_hour', 'weekly_limit'])

  // 整数截断：percentage 0 但已用 168 / 28000 → 真实 0.6%
  const decimal = parseZhipuCodingPayload({ code: 200, data: { limits: [ZHIPU_NATIVE_5H] } })
  assert.equal(decimal.windows[0].usedPercent, 0.6)
  assert.equal(decimal.windows[0].remainingPercent, 99.4)
  assert.equal(decimal.windows[0].inactive, false, '有真实用量即不是未激活窗口')
  // 真正的 0 用量仍是 0% 且标记未激活
  const idle = parseZhipuCodingPayload({ code: 200, data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 28000, currentValue: 0, remaining: 28000, percentage: 0 }] } })
  assert.equal(idle.windows[0].usedPercent, 0)
  assert.equal(idle.windows[0].inactive, true)

  // currentValue 缺失：usage − remaining 推导
  const derived = parseZhipuCodingPayload({ code: 200, data: { limits: [{ type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 28000, remaining: 27160, percentage: 3 }] } })
  assert.equal(derived.windows[0].usedValue, 840)
  assert.equal(derived.windows[0].usedPercent, 3)

  // 字符串重置时间参与兜底排序：输入顺序故意把「晚重置」放前面，早重置的仍归 5 小时槽
  const ordered = parseZhipuCodingPayload({
    code: 200,
    data: {
      limits: [
        { type: 'CREDIT_LIMIT', number: 1, usage: 100, currentValue: 40, remaining: 60, percentage: 40, nextResetTime: '2026-12-30 05:00:00' },
        { type: 'CREDIT_LIMIT', number: 1, usage: 100, currentValue: 10, remaining: 90, percentage: 10, nextResetTime: '2026-12-26 05:00:00' },
      ],
    },
  })
  assert.deepEqual(ordered.windows.map(w => `${w.windowType}:${w.usedPercent}`), ['five_hour:10', 'weekly_limit:40'])
})

test('codingplan_v1 池条目透传智谱原生快照（data.limits / limits）时复用直连解析器，保留套餐层级、MCP 附加窗口与池状态', () => {
  const nativeItem = (overrides = {}) => ({
    id: 'zhipu-native', provider: 'zhipu', plan_label: 'GLM Coding Plan', status: 'active',
    data: { level: 'max', limits: [ZHIPU_NATIVE_5H, ZHIPU_NATIVE_WEEK] },
    extra_windows: [{ id: 'mcp_monthly', window_type: 'monthly', label: 'MCP', used_percent: 10, used_value: 400, limit_value: 4000, value_unit: 'calls', reset_at: '2027-01-01T00:00:00Z' }],
    ...overrides,
  })
  const nested = quotaOfPool({ items: [codexPlusPoolItem(), nativeItem()] }, 'glm-5.4')
  assert.equal(nested.ok, true)
  assert.equal(nested.adapter, 'zhipu-coding-plan')
  assert.equal(nested.planName, 'GLM Coding Plan')
  assert.equal(nested.planTier, 'Max', '套餐层级取原生 level')
  assert.equal(nested.accountStatus, 'active')
  assert.deepEqual(nested.windows.map(w => `${w.windowType}:${w.usedPercent}:${w.valueUnit}`), ['five_hour:0.6:points', 'weekly_limit:50:points', 'monthly:10:calls'])
  assert.equal(nested.windows[0].usedValue, 168)
  assert.equal(nested.windows[1].resetsAt, new Date('2026-12-28T00:00:00').toISOString())
  assert.equal(nested.windows[2].id, 'mcp_monthly')
  assert.equal(nested.windows.some(w => w.groupItem), false)

  // 条目顶层平铺 limits
  const flat = quotaOfPool({ items: [nativeItem({ data: undefined, level: 'lite', limits: [ZHIPU_NATIVE_5H, ZHIPU_NATIVE_WEEK] })] }, 'glm-5.4')
  assert.equal(flat.ok, true)
  assert.equal(flat.planTier, 'Lite')
  assert.deepEqual(flat.windows.map(w => w.windowType), ['five_hour', 'weekly_limit', 'monthly'])

  // 原生快照自带业务错误码：沿用智谱的错误 reason 与文案，而不是 parse_error
  const unauthorized = quotaOfPool({ items: [nativeItem({ status: 'error', code: 401, success: false, msg: '令牌已过期或验证不正确', data: { limits: [] } })] }, 'glm-5.4')
  assert.equal(unauthorized.ok, false)
  assert.equal(unauthorized.kind, 'error')
  assert.equal(unauthorized.reason, 'auth_or_plan_mismatch')
  assert.equal(unauthorized.error, '令牌已过期或验证不正确')
  assert.equal(unauthorized.planName, 'GLM Coding Plan')
  assert.equal(unauthorized.accountStatus, 'error')

  // 条目自身带 error 且没有任何窗口：如实透出
  const failed = quotaOfPool({ items: [nativeItem({ status: 'error', error: '智谱上游超时', data: undefined, extra_windows: [] })] }, 'glm-5.4')
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'network_error')
  assert.equal(failed.error, '智谱上游超时')
  assert.equal(failed.planName, 'GLM Coding Plan')

  // 同 id 的 extra_windows 不重复追加
  const dupExtra = quotaOfPool({ items: [nativeItem({ extra_windows: [{ id: 'five_hour', window_type: 'five_hour', used_percent: 1 }, { id: 'api_requests', window_type: 'monthly', label: 'API', used_value: 75, limit_value: 300, value_unit: 'requests' }] })] }, 'glm-5.4')
  assert.deepEqual(dupExtra.windows.map(w => w.id), ['five_hour', 'weekly_limit', 'api_requests'])
})

test('reset_cards_reported: false + 空数组不渲染「重置卡库存 / 暂无可用重置卡」；true / 非空数组 / 原生 bankedResets 维持原样', async () => {
  const codexPlus = codexPlusPoolItem()
  const notReported = quotaOfPool({ items: [codexPlus] }, 'gpt-5.4')
  assert.equal(notReported.ok, true)
  assert.equal(notReported.resetCards, null, 'ChatGPT Plus 默认携带 reset_cards: [] + reset_cards_reported: false = 未上报')

  const kimiNotReported = quotaOfPool({
    items: [{ provider: 'kimi', plan_label: 'Kimi Coding Plan', quotas: [{ window: '5h', used_percent: 16 }], reset_cards: [], reset_cards_reported: false }],
  }, 'kimi-k2.7')
  assert.equal(kimiNotReported.resetCards, null)

  // reported: true + 空数组 → 仍是「已上报、库存为 0」
  const reportedEmpty = quotaOfPool({ items: [{ ...codexPlus, reset_cards_reported: true }] }, 'gpt-5.4')
  assert.equal(reportedEmpty.resetCards.reported, true)
  assert.deepEqual(reportedEmpty.resetCards.items, [])

  // 非空数组：无论 reported 与否都渲染
  const withCards = quotaOfPool({
    items: [{ ...codexPlus, reset_cards_reported: false, reset_cards: [{ display_label: 'Weekly Quota Reset', remaining_count: 2, claimable: true, bucket_ids: ['partner-weekly'] }] }],
  }, 'gpt-5.4')
  assert.equal(withCards.resetCards.reported, true)
  assert.equal(withCards.resetCards.items[0].availableCount, 2)
  assert.equal(withCards.resetCards.items[0].claimable, true)

  // 智谱库存型重置卡
  const inventory = quotaOfPool({
    items: [{
      provider: 'zhipu', plan_label: 'GLM Coding Plan', quotas: [{ window: '5h', used_percent: 25 }], reset_cards_reported: true,
      reset_cards: [{ id: 'five_hour', available_count: 2, total_count: 2 }, { id: 'weekly_limit', available_count: 1, total_count: 1 }],
    }],
  }, 'glm-5.4')
  assert.deepEqual(inventory.resetCards.items.map(card => `${card.id}:${card.availableCount}`), ['five_hour:2', 'weekly_limit:1'])

  // 原生 bankedResets（Google 结构）保持不变
  const banked = parseCloudCodeQuotaPayload({
    paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
    models: { 'claude-sonnet-5-5': { displayName: 'Claude Sonnet 5.5', quotaInfo: { remainingFraction: 0.85, resetTime: POOL_RESET_AT } } },
    bankedResets: [{ displayLabel: 'Weekly Reset', remainingCount: 1, claimable: true, bucketIds: ['partner-weekly'] }],
  })
  assert.equal(banked.resetCards.reported, true)
  assert.equal(banked.resetCards.items[0].claimable, true)
  assert.equal(banked.resetCards.items[0].availableCount, 1)

  // SSR：实机截图场景——池内只有 ChatGPT Plus 等别家套餐时的两种结果都不再张冠李戴
  const locales = loadLocales()
  const zhLoaded = loadSfc(POPOVER_SFC, 'quota-popover-zhipu-fix-zh', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
  })
  const renderZh = snapshot => renderComponent(zhLoaded.component, { visible: true, loading: false, snapshot }, { locales, lang: 'zh' })

  // a) 模型是 gpt-5.4：如实显示 ChatGPT Plus 的 5 小时 / 本周额度，但没有重置卡区块
  const codexHtml = await renderZh(notReported)
  const codexText = textOf(codexHtml)
  assert.match(codexText, /ChatGPT Plus/)
  assert.match(codexText, /5 小时额度/)
  assert.match(codexText, /本周额度/)
  assert.doesNotMatch(codexHtml, /data-testid="composer-quota-reset-cards"/)
  assert.doesNotMatch(codexText, /重置卡库存|暂无可用重置卡/)

  // b) 模型是 glm-5.4 而池内没有智谱：显示智谱套餐不匹配 + 去配置，而不是 ChatGPT Plus
  const mismatchHtml = await renderZh(quotaOfPool({ items: [codexPlus, agyUltraPoolItem()] }, 'glm-5.4'))
  const mismatchText = textOf(mismatchHtml)
  assert.match(mismatchText, /GLM Coding Plan/)
  assert.match(mismatchText, /查询失败：当前 Key 可能不是 Coding Plan 套餐密钥，或凭据已失效。/)
  assert.match(mismatchHtml, /data-testid="composer-quota-open-settings"/)
  assert.doesNotMatch(mismatchText, /ChatGPT|Codex|5 小时额度|本周额度|重置卡/)
  assert.equal((mismatchHtml.match(/data-testid="composer-quota-used-pct"/g) || []).length, 0, '不渲染任何别家的进度')

  // c) 池内智谱条目处于 error：显示智谱套餐名 + 它自己的错误
  const erroredText = textOf(await renderZh(quotaOfPool({
    items: [codexPlus, { provider: 'zhipu', plan_label: 'GLM Coding Plan', status: 'error', error: '上游 429：请求过于频繁' }],
  }, 'glm-5.4')))
  assert.match(erroredText, /GLM Coding Plan/)
  assert.match(erroredText, /查询过于频繁/)
  assert.match(erroredText, /上游 429/)
  assert.doesNotMatch(erroredText, /ChatGPT|Codex/)

  // d) 池内有智谱：GLM Coding Plan 的 5 小时 / 周额度与点数胶囊，周额度（放进 quotas[]）不被挤掉
  const glmSnap = quotaOfPool({
    items: [codexPlus, {
      provider: 'zhipu', plan_label: 'GLM Coding Plan', plan_tier: 'max',
      quotas: [{ ...ZHIPU_NATIVE_5H }, { ...ZHIPU_NATIVE_WEEK }],
    }],
  }, 'glm-5.4')
  const glmText = textOf(await renderZh(glmSnap))
  assert.match(glmText, /GLM Coding Plan/)
  assert.match(glmText, /Max/)
  assert.match(glmText, /5 小时额度/)
  assert.match(glmText, /本周额度/)
  assert.match(glmText, /168 \/ 28,000/)
  assert.match(glmText, /70,000 \/ 140,000/)
  assert.match(glmText, /已用 0\.6%/)
  assert.doesNotMatch(glmText, /ChatGPT|Codex|重置卡库存/)
})

// ═══════════════════════ codingplan_v1 国产模型识别增强回归 ═══════════════════════

test('inferQuotaPoolProvider 与 normalizeQuotaModelForms 全面识别命名空间前缀、无品牌简称、日期快照与硅基流动末段优先级', () => {
  const cases = [
    // 带命名空间斜杠前缀
    ['moonshotai/kimi-k2.5', 'kimi'],
    ['codingplan/kimi-k2.5', 'kimi'],
    ['Pro/deepseek-ai/DeepSeek-V3.2', 'deepseek'],
    ['Qwen/Qwen3-Coder-Plus', 'bailian'],
    ['MiniMaxAI/MiniMax-M2.7', 'minimax'],
    ['zai-org/GLM-5.1', 'zhipu'],
    ['stepfun-ai/step-3', 'stepfun'],
    ['01-ai/yi-coder', 'yi'],
    ['siliconflow/deepseek-ai/DeepSeek-V3', 'deepseek'],
    ['openai/gpt-5.4', 'codex'],
    ['anthropic/claude-sonnet-4-5', 'antigravity'],
    ['google/gemini-2.5-pro', 'antigravity'],
    // 无品牌前缀简称与端点 ID
    ['codegeex-4', 'zhipu'],
    ['chatglm3-6b', 'zhipu'],
    ['cogview-4', 'zhipu'],
    ['charglm-4', 'zhipu'],
    ['k2.5', 'kimi'],
    ['k2p5', 'kimi'],
    ['k2-thinking', 'kimi'],
    ['k2-coding', 'kimi'],
    ['k3', 'kimi'],
    ['m2.7', 'minimax'],
    ['m2-her', 'minimax'],
    ['m2-pro', 'minimax'],
    ['abab6.5s-chat', 'minimax'],
    ['hailuo-02', 'minimax'],
    ['qvq-72b', 'bailian'],
    ['coder-plus', 'bailian'],
    ['coder-turbo', 'bailian'],
    ['seed-1.6', 'volcengine'],
    ['skylark-pro', 'volcengine'],
    ['ep-20250301123456-abcde', 'volcengine'],
    ['ep-m-20250301123456-abcde', 'volcengine'],
    ['lkeap-r1', 'hunyuan'],
    ['tencent/hunyuan-code', 'hunyuan'],
    ['step2-16k', 'stepfun'],
    ['ernie-4.5-turbo', 'ernie'],
    ['yi-1.5-34b', 'yi'],
    ['o1', 'codex'],
    ['o3-mini', 'codex'],
    ['o4-mini', 'codex'],
    // siliconflow 仅在末段未命中具体国产模型家族时返回 siliconflow
    ['siliconflow', 'siliconflow'],
    ['siliconflow/auto', 'siliconflow'],
    ['硅基流动', 'siliconflow'],
  ]
  for (const [model, expected] of cases) {
    assert.equal(inferQuotaPoolProvider(model), expected, `inferQuotaPoolProvider(${JSON.stringify(model)})`)
  }

  assert.deepEqual(normalizeQuotaModelForms('Qwen/Qwen3-Coder-Plus:latest'), {
    exact: 'qwen/qwen3-coder-plus:latest',
    base: 'qwen/qwen3-coder-plus:latest',
    slug: 'qwen3-coder-plus',
    familyStem: 'qwen',
  })
  assert.equal(normalizeQuotaModelForms('deepseek-v3-0324').slug, 'deepseek-v3')
  assert.equal(normalizeQuotaModelForms('Pro/deepseek-ai/DeepSeek-V3-0324:latest').slug, 'deepseek-v3')
  assert.equal(normalizeQuotaModelForms('models/claude-sonnet-4-5-20250929-thinking').slug, 'claude-sonnet-4-5')
  assert.equal(normalizeQuotaModelForms('moonshotai/kimi-k2.5-high').slug, 'kimi-k2.5')
  assert.deepEqual(normalizeQuotaModelForms(''), { exact: '', base: '', slug: '', familyStem: '' })
})

test('collectQuotaItemSupportedModels 与 resolveQuotaPoolItemProvider 兼容多形态模型列表、占位 provider 忽略、域名与唯一模型族兜底', () => {
  const item = {
    provider: 'codingplan_v1',
    models: [{ id: 'zai-org/GLM-5.1', name: 'GLM-5.1' }, 'glm-4.7'],
    model_list: ['glm-4.5-air'],
    available_models: ['glm-4-plus'],
    model_ids: ['codegeex-4'],
    model_patterns: ['glm-*'],
    default_model: 'glm-5.0, glm-5.1',
    extra_windows: [{ id: 'mcp', model: 'glm-4-flash', used_percent: 10 }],
  }
  const collected = collectQuotaItemSupportedModels(item)
  for (const m of ['zai-org/GLM-5.1', 'glm-4.7', 'glm-4.5-air', 'glm-4-plus', 'codegeex-4', 'glm-*', 'glm-5.0', 'glm-4-flash']) {
    assert.equal(collected.includes(m), true, `should collect ${m}`)
  }

  // 对象字典形态排除 tab_*
  const dictCollected = collectQuotaItemSupportedModels({
    models: { 'deepseek-v3': { quotaInfo: {} }, tab_internal: { quotaInfo: {} } },
  })
  assert.deepEqual(dictCollected, ['deepseek-v3'])

  // 泛化占位值被忽略，顺延按 vendor / base_url / supported_models 推断
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'codingplan_v1', vendor: 'moonshotai' }), 'kimi')
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'mindcraft', platform: 'zai-org' }), 'zhipu')
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'internal', channel_type: 'minimaxai' }), 'minimax')
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'pool', account_type: 'deepseek-ai' }), 'deepseek')
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'default', source: 'tencent' }), 'hunyuan')
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'custom', vendor: 'stepfun-ai' }), 'stepfun')
  assert.equal(resolveQuotaPoolItemProvider({ provider: 'codingplan', vendor: '01-ai' }), 'yi')

  // 域名推断
  const urlCases = [
    ['https://open.bigmodel.cn/api/coding/paas/v4', 'zhipu'],
    ['https://api.z.ai/api/paas/v4', 'zhipu'],
    ['https://api.kimi.com/coding/v1', 'kimi'],
    ['https://api.moonshot.cn/v1', 'kimi'],
    ['https://api.minimaxi.com/anthropic', 'minimax'],
    ['https://api.minimax.cn/v1', 'minimax'],
    ['https://api.minimax.io/v1', 'minimax'],
    ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'bailian'],
    ['https://ark.cn-beijing.volces.com/api/v3', 'volcengine'],
    ['https://api.deepseek.com/v1', 'deepseek'],
    ['https://api.lkeap.cloud.tencent.com/v1', 'hunyuan'],
    ['https://api.stepfun.com/v1', 'stepfun'],
    ['https://qianfan.baidubce.com/v2', 'ernie'],
    ['https://api.siliconflow.cn/v1', 'siliconflow'],
    ['https://api.lingyiwanwu.com/v1', 'yi'],
  ]
  for (const [base_url, expected] of urlCases) {
    assert.equal(resolveQuotaPoolItemProvider({ provider: 'codingplan_v1', base_url }), expected, base_url)
  }

  // 仅靠唯一模型家族兜底 + parseCloudCodeQuotaPayload / resolveAntigravityPlanInfo 统一生效
  const modelsOnlyPool = {
    items: [
      codexPlusPoolItem(),
      {
        id: 'zhipu-inferred',
        provider: 'codingplan_v1',
        supported_models: ['zai-org/GLM-5.1', 'glm-4.7'],
        quotas: [{ window: '5h', used_percent: 33, used_value: 3300, limit_value: 10000 }],
      },
      {
        id: 'zhipu-inferred-2',
        provider: 'codingplan_v1',
        base_url: 'https://open.bigmodel.cn/api/coding',
        quotas: [{ window: '5h', used_percent: 80 }],
      },
    ],
  }
  const snap = quotaOfPool(modelsOnlyPool, 'glm-5.1')
  assert.equal(snap.ok, true)
  assert.equal(snap.adapter, 'zhipu-coding-plan')
  assert.equal(snap.planName, 'GLM Coding Plan')
  assert.equal(snap.windows[0].usedPercent, 33)
  assert.equal(snap.poolSummary?.total, 2, 'heterogeneous pool scopes poolSummary using resolveQuotaPoolItemProvider')
  assert.equal(snap.poolSummary?.readyCount, 2)
})

test('scoreQuotaPoolMatch 支持 slug/通配符/多模型聚合平台（百炼/方舟/硅基流动托管 Kimi/GLM/DeepSeek）不误报 _poolMismatch', () => {
  const bailianPool = {
    id: 'bailian-multi',
    provider: 'bailian',
    plan_label: '百炼 Coding Plan',
    supported_models: ['qwen3-coder-plus', 'kimi-k2', 'glm-4.7', 'deepseek-*'],
    quotas: [{ window: 'daily', used_percent: 22 }],
  }
  const siliconflowPool = {
    id: 'sf-multi',
    provider: 'siliconflow',
    plan_label: 'SiliconFlow Coding Plan',
    supported_models: ['Pro/deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-Coder-Plus'],
    quotas: [{ window: 'daily', used_percent: 44 }],
  }
  const kimiDedicated = {
    id: 'kimi-direct',
    provider: 'kimi',
    plan_label: 'Kimi Coding Plan',
    quotas: [{ window: '5h', used_percent: 15 }],
  }

  // 分数梯度校验：exact(1000) > slug(900) > base(800) > wildcard(700) > provider(600) > hosted-family(550)
  assert.equal(scoreQuotaPoolMatch(bailianPool, normalizeQuotaModelForms('qwen3-coder-plus'), 'qwen3-coder-plus'), 1000)
  assert.equal(scoreQuotaPoolMatch(siliconflowPool, normalizeQuotaModelForms('deepseek-v3-0324'), 'deepseek-v3-0324'), 900)
  assert.equal(scoreQuotaPoolMatch(bailianPool, normalizeQuotaModelForms('deepseek-v3.2'), 'deepseek-v3.2'), 700)
  assert.equal(scoreQuotaPoolMatch(kimiDedicated, normalizeQuotaModelForms('kimi-k2.5'), 'kimi-k2.5'), 600)
  assert.equal(scoreQuotaPoolMatch(bailianPool, normalizeQuotaModelForms('kimi-k2.5'), 'kimi-k2.5'), 550)

  // 池内无独立 Kimi 池但百炼池声明托管 kimi-k2：选 kimi-k2.5 命中百炼池而非 _poolMismatch
  const hostedSnap = quotaOfPool({ items: [codexPlusPoolItem(), bailianPool] }, 'kimi-k2.5')
  assert.equal(hostedSnap.ok, true)
  assert.equal(hostedSnap.planName, '百炼 Coding Plan')
  assert.equal(hostedSnap.windows[0].usedPercent, 22)

  // 池内既有独立 Kimi 池又有托管 kimi-k2 的百炼池：独立 Kimi 池(600) 胜过托管池(550)
  const dedicatedWin = selectQuotaPoolItem([bailianPool, kimiDedicated], 'kimi-k2.5')
  assert.equal(dedicatedWin.id, 'kimi-direct')

  // 池内只有硅基流动聚合条目且声明支持 DeepSeek：查 Pro/deepseek-ai/DeepSeek-V3.2 命中硅基流动聚合池
  const sfSnap = quotaOfPool({ items: [codexPlusPoolItem(), siliconflowPool] }, 'Pro/deepseek-ai/DeepSeek-V3.2')
  assert.equal(sfSnap.ok, true)
  assert.equal(sfSnap.planName, 'SiliconFlow Coding Plan')
  assert.equal(sfSnap.windows[0].usedPercent, 44)
})

test('minimax.cn 直连路由 + codingplan_v1 池内 Kimi / MiniMax 原生载荷透传', () => {
  const minimaxCnRoute = resolveQuotaRoute({
    provider: 'codex',
    authMode: 'apiKey',
    baseUrl: 'https://api.minimax.cn/v1',
    hasKey: true,
  })
  assert.equal(minimaxCnRoute.adapter, 'minimax-coding-plan')
  assert.equal(minimaxCnRoute.quotaUrl, 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains')

  // 1) codingplan_v1 池条目透传 Kimi 原生结构（顶层 usages 与 data.usages）
  const kimiNativePool = {
    items: [
      codexPlusPoolItem(),
      {
        id: 'kimi-native-1',
        provider: 'kimi',
        plan_label: 'Kimi Coding Plan',
        statistics: { total: 2, active_count: 2 },
        data: {
          usages: {
            limit_5h: { used_ratio: 0.25, reset_time: '2026-12-23T15:00:00Z' },
            limit_month_total: { used_ratio: 0.08, reset_time: '2027-01-19T08:00:00Z' },
          },
          booster_wallet: {
            status: 'STATUS_ENABLED',
            combinedMoneyLeft: { currency: 'CNY', priceInCents: '1200' },
          },
        },
      },
    ],
  }
  const kimiSnap = quotaOfPool(kimiNativePool, 'moonshotai/kimi-k2.5')
  assert.equal(kimiSnap.ok, true)
  assert.equal(kimiSnap.planName, 'Kimi Coding Plan')
  assert.equal(kimiSnap.poolSummary?.total, 2)
  assert.deepEqual(kimiSnap.windows.map(w => `${w.windowType}:${w.usedPercent}`), ['five_hour:25', 'total_limit:8'])
  assert.equal(kimiSnap.wallet?.balanceText, '¥12.00')

  // 2) codingplan_v1 池条目透传 MiniMax 原生结构（data.model_remains 与错误态）
  const minimaxNativePool = {
    items: [
      codexPlusPoolItem(),
      {
        id: 'mm-native-1',
        provider: 'minimax',
        plan_label: 'MiniMax Coding Plan',
        statistics: { total: 3, active_count: 2, warning_count: 1 },
        data: {
          base_resp: { status_code: 0, status_msg: '' },
          plan_name: 'Max',
          model_remains: [
            {
              model_name: 'general',
              current_interval_remaining_percent: 70,
              end_time: 1756812345000,
              current_weekly_status: 1,
              current_weekly_remaining_percent: 85,
              weekly_end_time: 1757412345000,
            },
          ],
        },
      },
    ],
  }
  const mmSnap = quotaOfPool(minimaxNativePool, 'MiniMaxAI/MiniMax-M2.7')
  assert.equal(mmSnap.ok, true)
  assert.equal(mmSnap.planName, 'MiniMax Coding Plan')
  assert.equal(mmSnap.planTier, 'Max')
  assert.equal(mmSnap.poolSummary?.readyCount, 3)
  assert.deepEqual(mmSnap.windows.map(w => `${w.windowType}:${w.usedPercent}`), ['five_hour:30', 'weekly_limit:15'])

  const mmErrSnap = quotaOfPool({
    items: [
      codexPlusPoolItem(),
      {
        id: 'mm-native-err',
        provider: 'minimax',
        plan_label: 'MiniMax Coding Plan',
        base_resp: { status_code: 1004, status_msg: '鉴权失败' },
        model_remains: [],
      },
    ],
  }, 'm2.7')
  assert.equal(mmErrSnap.ok, false)
  assert.equal(mmErrSnap.reason, 'auth_or_plan_mismatch')
  assert.equal(mmErrSnap.planName, 'MiniMax Coding Plan')
  assert.equal(mmErrSnap.error, '鉴权失败')
})



