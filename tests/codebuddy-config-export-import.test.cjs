'use strict';

/**
 * 同级补全项 4：codebuddy 渠道配置导出/导入。
 *
 * 覆盖三层：
 *  A. 纯函数层 — providerSql.buildCodebuddyProviderInsert 生成 SQL，
 *     ccSwitch.parseCcSwitchExport 解析还原（含密钥脱敏与单引号转义）。
 *  B. DB 往返层 — 导出 SQL → 解析 → commitImport 落库 → getProviders 读回，
 *     断言 legacy 形态（key/url/model/permissionMode/website/note）无损还原。
 *  C. 布线层 — systemExportIpc / systemImportIpc / ImportConfig.vue 源码契约，
 *     以及 i18n 词条存在性。
 *
 * 密钥安全：全部使用无意义的假密钥 fixture，不记录任何真实密钥。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  buildProviderSqlExport,
  buildCodebuddyProviderInsert,
} = require('../packages/agent/electron/db/export/providerSql');
const { parseCcSwitchExport, mapCcSwitchRow, parseInsertLine, unescapeSqlValue } = require('../packages/agent/electron/db/import/ccSwitch');
const { commitImport } = require('../packages/agent/electron/db/import/index');
const { getProviders } = require('../packages/agent/electron/db/providerStorage');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FAKE_KEY = 'sk-fixture-not-a-real-secret'; // 假密钥，仅用于往返断言
const LEGACY_PROVIDER = {
  name: 'GLM Coding',
  key: FAKE_KEY,
  url: 'https://open.bigmodel.example/api/v1',
  model: 'GLM-5.3',
  permissionMode: 'auto',
  website: 'https://bigmodel.example',
  note: "it's a note with a quote",
};
const MODEL_SECRET = 'sk-model-fixture-not-a-real-secret';
const LATEST_WORKBUDDY_SETTINGS = {
  vendor: 'Fixture Vendor',
  url: 'https://workbuddy.example/v1/chat/completions',
  apiKey: FAKE_KEY,
  api: 'openai-completions',
  models: [
    {
      id: 'fixture-reasoner', name: 'Fixture Reasoner', maxInputTokens: 200000, maxOutputTokens: 16384,
      supportsToolCall: true, supportsImages: true, supportsReasoning: true,
      reasoning: {
        supportedEfforts: ['low', 'high', 'xhigh'], defaultEffort: 'high', canDisableThinking: false,
        futureReasoningField: 'keep',
      },
      thinkingLevelMap: { off: null, low: 'low', high: 'high', xhigh: 'max' },
      futureModelField: { keep: true },
    },
    { id: 'fixture-secondary', apiKey: MODEL_SECRET, vendor: 'Override Vendor', futureOverride: 42 },
  ],
  futureRootField: { keep: 'root' },
};
const LATEST_WORKBUDDY_PROVIDER = {
  name: 'Latest WorkBuddy',
  key: FAKE_KEY,
  url: LATEST_WORKBUDDY_SETTINGS.url,
  model: 'fixture-reasoner',
  permissionMode: 'auto',
  effort: 'xhigh',
  authMode: 'apiKey',
  settingsConfig: LATEST_WORKBUDDY_SETTINGS,
  models: LATEST_WORKBUDDY_SETTINGS.models,
  website: 'https://workbuddy.example',
  note: 'latest fixture',
  meta: {
    authBinding: { source: 'managed_account', authProvider: 'future_auth', accountId: 'fixture-account' },
    futureMetaField: { keep: true },
    mindcraft: { permissionMode: 'auto', effort: 'xhigh', authMode: 'apiKey', futurePreference: 'keep' },
  },
};

let SQL = null;

async function createFreshDb() {
  if (!SQL) {
    const mod = require('sql.js');
    const init = mod.default || mod;
    SQL = await init();
  }
  const db = new SQL.Database();
  const { runMigrations } = require('../packages/agent/electron/db/migrations/v1_initial');
  const migResult = runMigrations(db);
  if (!migResult.ok) {
    db.close();
    throw new Error(`Migration failed: ${migResult.message}`);
  }
  return db;
}

/** 模拟 previewCcSwitchFile 产物：解析并补 tempId */
function parseWithTempIds(sqlText) {
  const parsed = parseCcSwitchExport(sqlText);
  return parsed.providers.map((p, i) => ({ ...p, tempId: `t-${i}` }));
}

function readInsertRow(sql) {
  const parsed = parseInsertLine(sql);
  return Object.fromEntries(parsed.columns.map((column, index) => [column, unescapeSqlValue(parsed.rawValues[index])]));
}

// ---------------------------------------------------------------------------
// A. 纯函数层
// ---------------------------------------------------------------------------

test('mapCcSwitchRow accepts legacy app_type=codebuddy through the WorkBuddy alias', () => {
  const row = {
    id: 'row-1',
    app_type: 'codebuddy',
    name: 'GLM',
    settings_config: JSON.stringify({ key: FAKE_KEY, url: 'https://x/api', model: 'GLM-5.3', permissionMode: 'auto' }),
    meta: JSON.stringify({ apiFormat: 'openai', source: 'mindcraft', website: 'https://w', note: 'n' }),
    is_current: 0,
  };
  const mapped = mapCcSwitchRow(row, 'cc-switch');
  assert.equal(mapped.__skipped, undefined);
  assert.equal(mapped.agentType, 'codebuddy');
  assert.equal(mapped.config.key, FAKE_KEY);
  assert.equal(mapped.config.permissionMode, 'auto');
  assert.equal(mapped.config.ccSwitchAppType, 'codebuddy');
  assert.equal(mapped.config.settingsConfig.apiKey, FAKE_KEY);
  assert.equal(mapped.config.settingsConfig.url, 'https://x/api/chat/completions');
  assert.equal(Object.hasOwn(mapped.config.settingsConfig, 'permissionMode'), false);
  assert.equal(mapped.metadata.mindcraft.permissionMode, 'auto');
  assert.equal(mapped.metadata.website, 'https://w');
  assert.equal(mapped.metadata.note, 'n');
});

test('codebuddy INSERT round-trips through the CC Switch SQL parser', () => {
  const insert = buildCodebuddyProviderInsert(LEGACY_PROVIDER, 0, { includeSecrets: true, isActive: false });
  const parsed = parseCcSwitchExport(insert);
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.providers.length, 1);

  const p = parsed.providers[0];
  assert.equal(p.agentType, 'codebuddy');
  assert.equal(p.name, 'GLM Coding');
  assert.equal(p.config.key, FAKE_KEY);
  assert.equal(p.config.url, 'https://open.bigmodel.example/api/v1/chat/completions');
  assert.equal(p.config.model, 'GLM-5.3');
  assert.equal(p.config.permissionMode, 'auto');
  assert.equal(p.config.ccSwitchAppType, 'workbuddy');
  assert.equal(p.config.settingsConfig.vendor, '');
  assert.equal(p.config.settingsConfig.apiKey, FAKE_KEY);
  assert.equal(p.config.settingsConfig.api, 'openai-completions');
  assert.deepEqual(p.config.settingsConfig.models, [{ id: 'GLM-5.3' }]);
  assert.equal(p.metadata.website, 'https://bigmodel.example');
  assert.equal(p.metadata.note, "it's a note with a quote");
  assert.equal(p.isActive, false);
});

test('mixed three-channel export parses back with codebuddy intact', () => {
  const sql = buildProviderSqlExport({
    claudeProviders: [{ name: 'Claude Pro', key: 'sk-claude-fixture', url: 'https://claude.example', config: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-claude-fixture' } } }],
    claudeActiveIdx: -1,
    codexProviders: [{ name: 'Codex Pro', key: 'sk-codex-fixture', url: 'https://codex.example', model: 'gpt-x' }],
    codexActiveIdx: -1,
    codebuddyProviders: [LEGACY_PROVIDER],
    codebuddyActiveIdx: -1,
    includeSecrets: true,
    includeActive: false,
  });
  const parsed = parseCcSwitchExport(sql);
  const counts = parsed.providers.reduce((acc, p) => {
    acc[p.agentType] = (acc[p.agentType] || 0) + 1;
    return acc;
  }, {});
  assert.equal(counts.claude, 1);
  assert.equal(counts.codex, 1);
  assert.equal(counts.codebuddy, 1);
  assert.equal(parsed.warnings.length, 0);

  const cb = parsed.providers.find((p) => p.agentType === 'codebuddy');
  assert.equal(cb.config.model, 'GLM-5.3');
  assert.equal(cb.config.key, FAKE_KEY);
});

test('redacted export (includeSecrets=false) leaves codebuddy key empty', () => {
  const sql = buildProviderSqlExport({
    codebuddyProviders: [LEGACY_PROVIDER],
    codebuddyActiveIdx: -1,
    includeSecrets: false,
    includeActive: false,
  });
  const parsed = parseCcSwitchExport(sql);
  assert.equal(parsed.providers.length, 1);
  assert.equal(parsed.providers[0].config.key, '');
  assert.equal(parsed.providers[0].config.settingsConfig.apiKey, '');
  // 其余字段不受脱敏影响
  assert.equal(parsed.providers[0].config.url, 'https://open.bigmodel.example/api/v1/chat/completions');
  assert.equal(parsed.providers[0].config.model, 'GLM-5.3');
  assert.deepEqual(parsed.providers[0].config.models, [{ id: 'GLM-5.3' }]);
});

test('secret value appears exactly once in the export SQL (no new plaintext path)', () => {
  // 密钥只应出现在 settings_config 的 key 字段；website_url/notes/meta 等列
  // 与独立 SQL 片段中不得出现（与 claude/codex 密钥处理同一规则）。
  const sql = buildProviderSqlExport({
    codebuddyProviders: [LEGACY_PROVIDER],
    codebuddyActiveIdx: -1,
    includeSecrets: true,
    includeActive: false,
  });
  let count = 0;
  let idx = sql.indexOf(FAKE_KEY);
  while (idx !== -1) {
    count += 1;
    idx = sql.indexOf(FAKE_KEY, idx + FAKE_KEY.length);
  }
  assert.equal(count, 1);
});

test('unknown permissionMode falls back to editable auto on export', () => {
  const insert = buildCodebuddyProviderInsert(
    { ...LEGACY_PROVIDER, permissionMode: 'yolo' }, 0, { includeSecrets: true },
  );
  const parsed = parseCcSwitchExport(insert);
  assert.equal(parsed.providers[0].config.permissionMode, 'auto');
});

test('latest WorkBuddy fixture round-trips every model/meta field and redacts nested API keys', () => {
  const insert = buildCodebuddyProviderInsert(LATEST_WORKBUDDY_PROVIDER, 0);
  const rawRow = readInsertRow(insert);
  assert.equal(rawRow.app_type, 'workbuddy');
  assert.deepEqual(JSON.parse(rawRow.settings_config), LATEST_WORKBUDDY_SETTINGS);
  assert.equal(JSON.parse(rawRow.meta).mindcraft.effort, 'xhigh');
  assert.match(insert, /'workbuddy'/);
  const parsed = parseCcSwitchExport(insert);
  assert.equal(parsed.warnings.length, 0);
  const provider = parsed.providers[0];
  assert.equal(provider.agentType, 'codebuddy');
  assert.equal(provider.config.ccSwitchAppType, 'workbuddy');
  assert.equal(provider.config.key, FAKE_KEY);
  assert.equal(provider.config.model, 'fixture-reasoner');
  assert.equal(provider.config.effort, 'xhigh');
  assert.equal(provider.config.authMode, 'apiKey');
  assert.deepEqual(provider.config.settingsConfig, LATEST_WORKBUDDY_SETTINGS);
  assert.deepEqual(provider.config.models, LATEST_WORKBUDDY_SETTINGS.models);
  assert.deepEqual(provider.metadata.authBinding, LATEST_WORKBUDDY_PROVIDER.meta.authBinding);
  assert.deepEqual(provider.metadata.futureMetaField, { keep: true });
  assert.equal(provider.metadata.mindcraft.effort, 'xhigh');
  assert.equal(provider.metadata.mindcraft.futurePreference, 'keep');
  assert.equal(Object.hasOwn(provider.config.settingsConfig, 'permissionMode'), false);
  assert.equal(Object.hasOwn(provider.config.settingsConfig, 'effort'), false);

  const redactedSql = buildCodebuddyProviderInsert(LATEST_WORKBUDDY_PROVIDER, 0, { includeSecrets: false });
  assert.equal(redactedSql.includes(FAKE_KEY), false);
  assert.equal(redactedSql.includes(MODEL_SECRET), false);
  const redacted = parseCcSwitchExport(redactedSql).providers[0];
  assert.equal(redacted.config.settingsConfig.apiKey, '');
  assert.equal(redacted.config.settingsConfig.models[1].apiKey, '');
  assert.equal(redacted.config.settingsConfig.models[1].futureOverride, 42);
  assert.deepEqual(redacted.config.settingsConfig.futureRootField, { keep: 'root' });
  assert.equal(redacted.config.effort, 'xhigh');
  assert.equal(redacted.config.permissionMode, 'auto');
});

test('direct CodeBuddy settings retain their model id, appType and unknown fields on re-export', () => {
  const directSettings = {
    name: 'DeepSeek Chat', vendor: 'DeepSeek', url: 'https://api.deepseek.example/v1/chat/completions',
    apiKey: FAKE_KEY, api: 'openai-completions', maxInputTokens: 128000, maxOutputTokens: 8192,
    supportsToolCall: true, supportsImages: false, supportsReasoning: true,
    reasoning: { supportedEfforts: ['high'], defaultEffort: 'high', canDisableThinking: true },
    thinkingLevelMap: { off: null, high: 'high' }, futureDirectField: { keep: true },
  };
  const mapped = mapCcSwitchRow({
    id: 'deepseek-chat', app_type: 'codebuddy', name: 'Direct CodeBuddy',
    settings_config: directSettings, meta: { futureMeta: 'keep' }, is_current: 0,
  });
  assert.equal(mapped.config.model, 'deepseek-chat');
  assert.equal(mapped.config.ccSwitchAppType, 'codebuddy');
  assert.equal(mapped.config.models[0].futureDirectField.keep, true);
  const sql = buildCodebuddyProviderInsert({ ...mapped.config, name: mapped.name, meta: mapped.metadata }, 0);
  assert.match(sql, /VALUES \('deepseek-chat', 'codebuddy'/);
  const roundTrip = parseCcSwitchExport(sql).providers[0];
  assert.equal(roundTrip.config.ccSwitchAppType, 'codebuddy');
  assert.equal(roundTrip.config.model, 'deepseek-chat');
  assert.equal(roundTrip.config.settingsConfig.maxInputTokens, 128000);
  assert.deepEqual(roundTrip.config.settingsConfig.futureDirectField, { keep: true });
  assert.equal(Object.hasOwn(roundTrip.config.settingsConfig, 'models'), false);
  assert.equal(roundTrip.metadata.futureMeta, 'keep');
});

test('official agy/workbuddy account cards are skipped with a warning instead of fabricated API providers', () => {
  for (const appType of ['agy', 'workbuddy']) {
    const mapped = mapCcSwitchRow({
      id: `${appType}-official`, app_type: appType, name: 'Official Account', category: 'official',
      settings_config: {}, meta: { authBinding: { accountId: 'must-not-be-faked' } }, is_current: 1,
    });
    assert.equal(mapped.__skipped, true);
    assert.match(mapped.reason, /official account provider/);
    assert.match(mapped.reason, /managed account login/);
  }
});

// ---------------------------------------------------------------------------
// B. DB 往返层
// ---------------------------------------------------------------------------

test('full DB roundtrip: export SQL → parse → commitImport → getProviders', async () => {
  const sql = buildProviderSqlExport({
    codebuddyProviders: [LEGACY_PROVIDER],
    codebuddyActiveIdx: -1,
    includeSecrets: true,
    includeActive: false,
  });

  const previewProviders = parseWithTempIds(sql).filter((p) => p.agentType === 'codebuddy');
  assert.equal(previewProviders.length, 1);

  const db = await createFreshDb();
  try {
    const result = commitImport(db, {
      providers: [{ tempId: previewProviders[0].tempId, action: 'add' }],
      previewProviders,
      existingProviders: [],
      agentType: 'codebuddy',
      source: 'cc-switch',
      sourcePath: null,
    });
    assert.equal(result.ok, true, `commitImport failed: ${result.warnings?.join('; ')}`);
    assert.equal(result.imported, 1);

    const stored = getProviders(db, 'codebuddy');
    assert.equal(stored.providers.length, 1);
    const p = stored.providers[0];
    assert.equal(p.name, 'GLM Coding');
    assert.equal(p.key, FAKE_KEY);
    assert.equal(p.url, 'https://open.bigmodel.example/api/v1/chat/completions');
    assert.equal(p.model, 'GLM-5.3');
    assert.equal(p.permissionMode, 'auto');
    assert.equal(p.ccSwitchAppType, 'workbuddy');
    assert.deepEqual(p.models, [{ id: 'GLM-5.3' }]);
    assert.equal(p.settingsConfig.apiKey, FAKE_KEY);
    assert.equal(p.settingsConfig.api, 'openai-completions');
    assert.equal(p.website, 'https://bigmodel.example');
    assert.equal(p.note, "it's a note with a quote");
    assert.equal(stored.activeIdx, -1, 'imported providers never auto-activate');
  } finally {
    db.close();
  }
});

test('redacted export imports with an empty key (no plaintext roundtrip)', async () => {
  const sql = buildProviderSqlExport({
    codebuddyProviders: [LEGACY_PROVIDER],
    codebuddyActiveIdx: -1,
    includeSecrets: false,
    includeActive: false,
  });

  const previewProviders = parseWithTempIds(sql).filter((p) => p.agentType === 'codebuddy');
  const db = await createFreshDb();
  try {
    const result = commitImport(db, {
      providers: [{ tempId: previewProviders[0].tempId, action: 'add' }],
      previewProviders,
      existingProviders: [],
      agentType: 'codebuddy',
      source: 'cc-switch',
      sourcePath: null,
    });
    assert.equal(result.ok, true);
    const stored = getProviders(db, 'codebuddy');
    assert.equal(stored.providers[0].key, '');
    assert.equal(stored.providers[0].model, 'GLM-5.3');
  } finally {
    db.close();
  }
});

test('rename decision applies during codebuddy commitImport', async () => {
  const sql = buildProviderSqlExport({
    codebuddyProviders: [LEGACY_PROVIDER],
    codebuddyActiveIdx: -1,
    includeSecrets: true,
    includeActive: false,
  });
  const previewProviders = parseWithTempIds(sql).filter((p) => p.agentType === 'codebuddy');
  const db = await createFreshDb();
  try {
    const result = commitImport(db, {
      providers: [{ tempId: previewProviders[0].tempId, action: 'rename', finalName: 'GLM Renamed' }],
      previewProviders,
      existingProviders: [],
      agentType: 'codebuddy',
      source: 'cc-switch',
      sourcePath: null,
    });
    assert.equal(result.ok, true);
    const stored = getProviders(db, 'codebuddy');
    assert.equal(stored.providers[0].name, 'GLM Renamed');
    assert.equal(stored.providers[0].key, FAKE_KEY);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// C. 布线层（源码契约，纯 node 环境锁 IPC/UI 接线）
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, '..');

function readRepo(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('export IPC passes codebuddy providers into the SQL builder', () => {
  const src = readRepo('packages/agent/electron/db/export/systemExportIpc.js');
  assert.match(src, /function getExportDefinitions\(\)/);
  assert.match(src, /readProviderPayload\(definition, providerDeps, deps, \{ runtimeFallback: true \}\)/);
  assert.match(src, /providerPayloads/);
  assert.match(src, /appendCounts/);
  const hook = require('../packages/agent/electron/providers').getProvider('codebuddy').importExport;
  assert.equal(typeof hook.toProviderSql, 'function');
  assert.equal(typeof hook.buildRuntimeProvider, 'function');
  assert.equal(hook.isIncomplete({ key: '', url: '' }), true);
  assert.equal(hook.isIncomplete({ key: '', url: 'https://example.invalid' }), false);
});

test('import IPC dispatches codebuddy decisions and reports them in details', () => {
  const src = readRepo('packages/agent/electron/db/import/systemImportIpc.js');
  assert.match(src, /decisionsByType\[previewProvider\.agentType\]\.push\(decision\)/);
  assert.match(src, /agentType: definition\.id/);
  assert.match(src, /details\[definition\.id\] = \{/);
  assert.match(src, /stored\[provider\.agentType\]/);
  const hook = require('../packages/agent/electron/providers').getProvider('codebuddy').importExport;
  assert.equal(typeof hook.toExistingConfig, 'function');
  assert.equal(typeof hook.toRuntime, 'function');
  assert.deepEqual(hook.toRuntime({ key: 'k', url: 'u', model: 'm', permissionMode: 'auto' }), {
    apiKey: 'k', baseUrl: 'u', model: 'm', permissionMode: 'auto', effort: '', authMode: 'apiKey',
    api: 'openai-completions', // 没写 api 的行按 Chat Completions 带给运行时（默认值，含义不变）
  });
});

test('import UI renders a codebuddy group and dialog exposes the count', () => {
  const importSrc = readRepo('packages/agent/src/components/agentCommon/components/ImportConfig.vue');
  assert.match(importSrc, /getImportExportDefinitions/);
  assert.match(importSrc, /const importGroups = computed/);
  assert.match(importSrc, /provider\.agentType === namespace/);
  assert.match(importSrc, /:counts="exportPreview\.counts"/);
  assert.match(importSrc, /result\.details\?\.\[namespace\]\?\.imported/);

  const dialogSrc = readRepo('packages/agent/src/components/agentCommon/components/ExportConfirmDialog.vue');
  assert.match(dialogSrc, /getImportExportDefinitions/);
  assert.match(dialogSrc, /const countRows = computed/);
  assert.match(dialogSrc, /props\.counts\?\.\[namespace\]/);
});

// 上线前审查 S3：claude/codex 既有的导入/导出完成提示 key 不得改值。
// CodeBuddy 段只出现在新增的 *WithCodebuddy key 里，且仅当本轮确有 codebuddy 渠道时才使用。
const LEGACY_IMPORT_SUMMARY = {
  'zh-CN': '导入完成：CodeX {codex} 项，Claude Code {claude} 项，跳过 {skipped} 项',
  en: 'Import complete: CodeX {codex}, Claude Code {claude}, skipped {skipped}',
};
const LEGACY_EXPORT_DONE = {
  'zh-CN': '导出完成：CodeX {codex} 项，Claude Code {claude} 项，共 {total} 项',
  en: 'Export complete: CodeX {codex}, Claude Code {claude}, {total} total',
};

test('i18n locales carry the codebuddy import/export strings', () => {
  for (const locale of ['zh-CN', 'en']) {
    const raw = readRepo(`src/locales/${locale}.json`);
    const dict = JSON.parse(raw);
    // 品牌更名：用户可见名称 CodeBuddy → WorkBuddy
    assert.equal(dict.settings.importAgentTypeCodebuddy, 'WorkBuddy');
    assert.ok(dict.settings.exportCodebuddyCount);
    assert.equal(dict.settings.importSuccessSummary, LEGACY_IMPORT_SUMMARY[locale], `${locale}: importSuccessSummary must keep its pre-CodeBuddy text`);
    assert.equal(dict.settings.exportDone, LEGACY_EXPORT_DONE[locale], `${locale}: exportDone must keep its pre-CodeBuddy text`);
    assert.doesNotMatch(dict.settings.importSuccessSummary, /codebuddy/i);
    assert.doesNotMatch(dict.settings.exportDone, /codebuddy/i);
    assert.match(dict.settings.importSuccessSummaryWithCodebuddy, /\{codebuddy\}/);
    assert.match(dict.settings.exportDoneWithCodebuddy, /\{codebuddy\}/);
    // 新 key 与旧 key 的占位符集合（除 codebuddy 外）一致，避免运行时漏参
    const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    assert.equal(placeholders(dict.settings.importSuccessSummaryWithCodebuddy), 'claude,codebuddy,codex,skipped');
    assert.equal(placeholders(dict.settings.exportDoneWithCodebuddy), 'claude,codebuddy,codex,total');
  }
});

test('import/export completion messages only mention CodeBuddy when a codebuddy channel was involved', () => {
  const importSrc = readRepo('packages/agent/src/components/agentCommon/components/ImportConfig.vue');
  assert.match(importSrc, /function getSummaryKey\(baseKey, counts\)/);
  assert.match(importSrc, /\(definition\.settings\.importExportOrder \?\? 0\) > 1/);
  assert.match(importSrc, /\(counts\[namespaceOf\(definition\)\] \|\| 0\) > 0/);
  assert.match(importSrc, /getSummaryKey\('settings\.importSuccessSummary', counts\)/);
  assert.match(importSrc, /getSummaryKey\('settings\.exportDone', counts\)/);
  // 具体基础 / WorkBuddy / Antigravity 文案选择由 provider-import-export-registry 真跑该函数锁定。
});

// ---------------------------------------------------------------------------
// D. 运行时桥接（上线前审查 C6）：真实注册系统导入/导出 IPC
//    假 ipcMain + 假 dialog + sql.js 内存库；runtime 是运行时 conf 的可变替身。
//    不启动应用、不读真实 conf，全部使用假密钥 fixture。
// ---------------------------------------------------------------------------

const os = require('os');
const ELECTRON_DIR = path.join(ROOT, 'packages', 'agent', 'electron');
const EXPORT_IPC_PATH = path.join(ELECTRON_DIR, 'db', 'export', 'systemExportIpc.js');
const IMPORT_IPC_PATH = path.join(ELECTRON_DIR, 'db', 'import', 'systemImportIpc.js');
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels');
const C6_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-c6-'));
process.on('exit', () => {
  try { fs.rmSync(C6_TMP, { recursive: true, force: true }); } catch (_) {}
});

function stubModule(resolvedPath, exports) {
  require.cache[resolvedPath] = { id: resolvedPath, filename: resolvedPath, loaded: true, exports, children: [], paths: [] };
}

// IPC 模块在加载时解构捕获 electron.dialog / db getDb：stub 只能装一次，
// 之后每个 harness 经这个共享 holder 切换当前用例的库与保存路径
const C6_SHARED = { db: null, saveTarget: '' };
try {
  stubModule(require.resolve('electron', { paths: [path.dirname(EXPORT_IPC_PATH)] }), {
    dialog: { showSaveDialog: async () => ({ canceled: !C6_SHARED.saveTarget, filePath: C6_SHARED.saveTarget }) },
  });
} catch (_) { /* electron 不可解析时用例会直接暴露 */ }
stubModule(path.join(ELECTRON_DIR, 'db', 'index.js'), {
  getDb: async () => C6_SHARED.db,
  persistDb: async () => {},
});

const CODEX_FIXTURE = { name: 'Codex Pro', key: 'sk-codex-fixture', url: 'https://codex.example', model: 'gpt-x' };
const CLAUDE_FIXTURE = {
  name: 'Claude Pro',
  key: 'sk-claude-fixture',
  url: 'https://claude.example',
  config: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-claude-fixture', ANTHROPIC_BASE_URL: 'https://claude.example' } },
};

/**
 * @param {object} opts
 * @param {object} opts.db sql.js 内存库
 * @param {object} opts.runtime 运行时 conf 替身（会被导入写入覆盖）
 * @param {string} [opts.saveTarget] 导出对话框返回的路径（空 = 用户取消）
 * @param {boolean} [opts.withRuntimeDeps=false] 是否注入 readCodebuddyRuntime / writeCodebuddyRuntime
 *   （false = 修复前的 deps 形态，用于“无 codebuddy 配置时结果不变”的对照）
 * @param {boolean} [opts.withLegacyProviders=false] 是否带上 claude/codex fixture
 */
function createSystemIpc({ db, runtime, saveTarget = '', withRuntimeDeps = true, withLegacyProviders = false }) {
  const handlers = {};
  const writes = [];
  C6_SHARED.db = db;
  C6_SHARED.saveTarget = saveTarget;
  const deps = {
    getDb: async () => db,
    userDataDir: C6_TMP,
    readCodexProviders: () => (withLegacyProviders ? { providers: [CODEX_FIXTURE], activeIdx: 0 } : null),
    claudeGetConfig: () => (withLegacyProviders
      ? { providers: [CLAUDE_FIXTURE], activeIdx: 0 }
      : { providers: [], activeIdx: -1 }),
    claudeSetConfig() {},
    ...(withRuntimeDeps ? {
      readCodebuddyRuntime: () => ({ ...runtime }),
      writeCodebuddyRuntime: (next) => { writes.push({ ...next }); Object.assign(runtime, next); },
    } : {}),
  };
  const { registerSystemExportIpc } = require(EXPORT_IPC_PATH);
  const { registerSystemImportIpc } = require(IMPORT_IPC_PATH);
  const ipcMain = { handle(channel, fn) { handlers[channel] = fn; } };
  registerSystemExportIpc(ipcMain, deps);
  registerSystemImportIpc(ipcMain, deps);
  return { handlers, writes };
}

/** 去掉每次导出都会变的字段（随机行 id / tempId / conflict 注解）后比较解析结果 */
const comparableProviders = (providers) => providers.map(({ id, tempId, conflict, ...rest }) => {
  const metadata = rest.metadata ? { ...rest.metadata } : rest.metadata;
  if (metadata?.ccSwitch) metadata.ccSwitch = { ...metadata.ccSwitch, id: '<row-id>' };
  return { ...rest, metadata };
});

test('C6 runtime → export: no SQLite row + a runtime channel exports one synthesized codebuddy row', async () => {
  const db = await createFreshDb();
  try {
    const runtime = { apiKey: FAKE_KEY, baseUrl: 'https://runtime.example/v1', model: 'GLM-5.3', permissionMode: 'auto' };
    const target = path.join(C6_TMP, 'rt-export.sql');
    const { handlers } = createSystemIpc({ db, runtime, saveTarget: target });

    const preview = await handlers[CORE_CHANNELS.CONFIG_EXPORT_PREVIEW]();
    assert.equal(preview.ok, true);
    assert.equal(preview.codebuddyCount, 1);
    assert.equal(preview.codebuddyActiveIdx, 0);
    assert.equal(preview.hasSecrets, true);

    const saved = await handlers[CORE_CHANNELS.CONFIG_EXPORT_SAVE]({}, { includeSecrets: true });
    assert.equal(saved.ok, true, saved.error);
    assert.equal(saved.codebuddyCount, 1);
    const parsed = parseCcSwitchExport(fs.readFileSync(target, 'utf8'));
    const cb = parsed.providers.filter((p) => p.agentType === 'codebuddy');
    assert.equal(cb.length, 1);
    // 品牌更名后新导出写 WorkBuddy（更名前的文件写的是 CodeBuddy，见下方兼容用例）
    assert.equal(cb[0].name, 'WorkBuddy');
    assert.equal(cb[0].config.key, FAKE_KEY);
    assert.equal(cb[0].config.url, 'https://runtime.example/v1/chat/completions');
    assert.equal(cb[0].config.model, 'GLM-5.3');
    assert.equal(cb[0].config.permissionMode, 'auto');
    assert.equal(cb[0].config.settingsConfig.apiKey, FAKE_KEY);
    assert.deepEqual(cb[0].config.settingsConfig.models, [{ id: 'GLM-5.3' }]);

    // 脱敏导出：key 清空，其余字段保留，密钥不出现在文件里
    const redacted = await handlers[CORE_CHANNELS.CONFIG_EXPORT_SAVE]({}, { includeSecrets: false });
    assert.equal(redacted.ok, true, redacted.error);
    const sql = fs.readFileSync(target, 'utf8');
    assert.equal(sql.includes(FAKE_KEY), false, '脱敏导出不得带出密钥');
    const redactedProvider = parseCcSwitchExport(sql).providers[0];
    assert.equal(redactedProvider.config.key, '');
    assert.equal(redactedProvider.config.url, 'https://runtime.example/v1/chat/completions');
    assert.equal(redactedProvider.config.model, 'GLM-5.3');
    assert.equal(redactedProvider.config.permissionMode, 'auto');
    assert.equal(redactedProvider.config.settingsConfig.apiKey, '');
  } finally {
    db.close();
  }
});

test('C6: with no codebuddy config at all (official login only) the export is identical to the pre-fix deps shape', async () => {
  const run = async (withRuntimeDeps) => {
    const db = await createFreshDb();
    try {
      const target = path.join(C6_TMP, `none-${withRuntimeDeps}.sql`);
      const { handlers } = createSystemIpc({
        db,
        saveTarget: target,
        withRuntimeDeps,
        withLegacyProviders: true,
        // 仅官方登录态：运行时没有 key / url（model 可能留着上次选的默认模型，不算配置）
        runtime: { apiKey: '', baseUrl: '', model: 'glm-5.3', permissionMode: 'readonly' },
      });
      const preview = await handlers[CORE_CHANNELS.CONFIG_EXPORT_PREVIEW]();
      const saved = await handlers[CORE_CHANNELS.CONFIG_EXPORT_SAVE]({}, { includeSecrets: true });
      return { preview, saved, parsed: comparableProviders(parseCcSwitchExport(fs.readFileSync(target, 'utf8')).providers) };
    } finally {
      db.close();
    }
  };
  const before = await run(false); // 修复前的 deps 形态
  const after = await run(true);

  for (const r of [before, after]) {
    assert.equal(r.preview.ok, true);
    assert.equal(r.preview.codebuddyCount, 0);
    assert.equal(r.preview.codebuddyActiveIdx, -1);
    assert.equal(r.saved.ok, true, r.saved.error);
    assert.equal(r.saved.codebuddyCount, 0);
    assert.equal(r.saved.exported, 2);
    assert.equal(r.parsed.some((p) => p.agentType === 'codebuddy'), false);
  }
  assert.deepEqual(after.preview, before.preview);
  const { filePath: _fp0, ...savedBefore } = before.saved;
  const { filePath: _fp1, ...savedAfter } = after.saved;
  assert.deepEqual(savedAfter, savedBefore);
  assert.deepEqual(after.parsed, before.parsed, 'claude/codex 行逐字段一致');
});

test('C6: SQLite codebuddy rows win — the runtime channel does not add a second row', async () => {
  const db = await createFreshDb();
  try {
    const sql = buildProviderSqlExport({ codebuddyProviders: [LEGACY_PROVIDER], includeSecrets: true });
    const previewProviders = parseWithTempIds(sql).filter((p) => p.agentType === 'codebuddy');
    assert.equal(commitImport(db, {
      providers: [{ tempId: previewProviders[0].tempId, action: 'add' }],
      previewProviders, existingProviders: [], agentType: 'codebuddy', source: 'cc-switch', sourcePath: null,
    }).ok, true);

    const target = path.join(C6_TMP, 'sqlite-wins.sql');
    const { handlers } = createSystemIpc({
      db,
      runtime: { apiKey: 'sk-runtime-fixture', baseUrl: 'https://runtime.example/v1', model: 'm', permissionMode: 'readonly' },
      saveTarget: target,
    });
    const preview = await handlers[CORE_CHANNELS.CONFIG_EXPORT_PREVIEW]();
    assert.equal(preview.codebuddyCount, 1);
    const saved = await handlers[CORE_CHANNELS.CONFIG_EXPORT_SAVE]({}, { includeSecrets: true });
    assert.equal(saved.codebuddyCount, 1);
    const cb = parseCcSwitchExport(fs.readFileSync(target, 'utf8')).providers.filter((p) => p.agentType === 'codebuddy');
    assert.equal(cb.length, 1);
    assert.equal(cb[0].name, 'GLM Coding', 'SQLite 行原样导出');
    assert.equal(fs.readFileSync(target, 'utf8').includes('sk-runtime-fixture'), false);
  } finally {
    db.close();
  }
});

/** 写一份可被 CONFIG_IMPORT_COMMIT 重新解析的 .sql，并返回预览（带 tempId） */
async function importFile(handlers, name, exportOpts) {
  const filePath = path.join(C6_TMP, name);
  fs.writeFileSync(filePath, buildProviderSqlExport({ includeSecrets: true, ...exportOpts }), 'utf8');
  const preview = await handlers[CORE_CHANNELS.CONFIG_IMPORT_PREVIEW]({}, { source: 'cc-switch', filePath });
  assert.equal(preview.ok, true, (preview.warnings || []).join('; '));
  return { filePath, providers: preview.providers };
}

const addAll = (providers) => providers.map((p) => ({ tempId: p.tempId, action: 'add' }));

test('品牌更名兼容：更名前导出的文件（codebuddy 行显示名为 CodeBuddy）照常导入并生效', async () => {
  // 导入侧按 agentType 识别渠道，不按显示名匹配；新导出写 WorkBuddy，旧文件里的 CodeBuddy
  // 只是一个标签，原样落库，不能让用户已有的导出文件失效。
  const db = await createFreshDb();
  try {
    const runtime = { apiKey: '', baseUrl: '', model: '', permissionMode: 'readonly' };
    const { handlers, writes } = createSystemIpc({ db, runtime });
    for (const legacyName of ['CodeBuddy', 'WorkBuddy']) {
      const { filePath, providers } = await importFile(handlers, `import-legacy-name-${legacyName}.sql`, {
        codebuddyProviders: [{ ...LEGACY_PROVIDER, name: legacyName, url: `https://${legacyName.toLowerCase()}.example/v1` }],
        includeActive: true,
        codebuddyActiveIdx: 0,
      });
      const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
        source: 'cc-switch', filePath, providers: addAll(providers),
      });
      assert.equal(result.ok, true, (result.warnings || []).join('; '));
      assert.equal(result.details.codebuddy.imported, 1);
      assert.equal(result.details.codebuddy.runtimeApplied, true);
      // 显示名原样保留（不改写用户数据里的标签）
      assert.ok(getProviders(db, 'codebuddy').providers.some((p) => p.name === legacyName));
      // 第一次导入激活 CodeBuddy；后续导入不再抢占已有 active。
      assert.equal(writes[writes.length - 1].baseUrl, 'https://codebuddy.example/v1');
    }
    assert.equal(getProviders(db, 'codebuddy').providers.map((p) => p.name).sort().join(','), 'CodeBuddy,WorkBuddy');
  } finally {
    db.close();
  }
});

test('C6 import preserves an existing active provider instead of overwriting it with the file current row', async () => {
  const db = await createFreshDb();
  try {
    const seedSql = buildProviderSqlExport({
      codebuddyProviders: [{ ...LEGACY_PROVIDER, name: 'Existing Active', url: 'https://existing.example/v1', model: 'existing-model', effort: 'low' }],
      includeSecrets: true,
    });
    const seedPreview = parseWithTempIds(seedSql);
    assert.equal(commitImport(db, {
      providers: [{ tempId: seedPreview[0].tempId, action: 'add' }],
      previewProviders: seedPreview.map(provider => ({ ...provider, isActive: true })),
      existingProviders: [], agentType: 'codebuddy', source: 'cc-switch', sourcePath: null,
    }).ok, true);

    const runtime = { apiKey: FAKE_KEY, baseUrl: 'https://existing.example/v1', model: 'existing-model', effort: 'low', permissionMode: 'readonly' };
    const { handlers, writes } = createSystemIpc({ db, runtime });
    const { filePath, providers } = await importFile(handlers, 'import-preserve-active.sql', {
      codebuddyProviders: [{ ...LEGACY_PROVIDER, name: 'Imported Current', url: 'https://imported.example/v1', model: 'imported-model', effort: 'max' }],
      includeActive: true,
      codebuddyActiveIdx: 0,
    });
    const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath, providers: addAll(providers),
    });
    assert.equal(result.ok, true, (result.warnings || []).join('; '));
    const stored = getProviders(db, 'codebuddy');
    assert.equal(stored.providers[stored.activeIdx].name, 'Existing Active');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].baseUrl, 'https://existing.example/v1');
    assert.equal(writes[0].model, 'existing-model');
    assert.equal(writes[0].effort, 'low');
  } finally {
    db.close();
  }
});

test('C6 redacted overwrite retains the existing key while accepting non-secret edits', async () => {
  const db = await createFreshDb();
  try {
    const seedPreview = parseWithTempIds(buildProviderSqlExport({
      codebuddyProviders: [{ ...LEGACY_PROVIDER, name: 'Secret Keeper', url: 'https://old.example/v1', model: 'old-model' }],
      includeSecrets: true,
    }));
    assert.equal(commitImport(db, {
      providers: [{ tempId: seedPreview[0].tempId, action: 'add' }],
      previewProviders: seedPreview.map(provider => ({ ...provider, isActive: true })),
      existingProviders: [], agentType: 'codebuddy', source: 'cc-switch', sourcePath: null,
    }).ok, true);
    const { handlers, writes } = createSystemIpc({
      db,
      runtime: { apiKey: FAKE_KEY, baseUrl: 'https://old.example/v1', model: 'old-model', effort: 'low', permissionMode: 'readonly' },
    });
    const { filePath, providers } = await importFile(handlers, 'redacted-overwrite.sql', {
      codebuddyProviders: [{ ...LEGACY_PROVIDER, name: 'Secret Keeper', url: 'https://new.example/v1', model: 'new-model', effort: 'max' }],
      includeSecrets: false,
    });
    const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath,
      providers: [{ tempId: providers[0].tempId, action: 'overwrite' }],
    });
    assert.equal(result.ok, true, (result.warnings || []).join('; '));
    const active = getProviders(db, 'codebuddy').providers[0];
    assert.equal(active.key, FAKE_KEY, 'blank redacted credentials must not erase the stored key');
    assert.equal(active.model, 'new-model');
    assert.equal(active.url, 'https://new.example/v1/chat/completions');
    assert.equal(writes[0].apiKey, FAKE_KEY);
    assert.equal(writes[0].model, 'new-model');
  } finally {
    db.close();
  }
});

test('C6 import → runtime: the active imported codebuddy channel is written into the runtime conf', async () => {
  const db = await createFreshDb();
  try {
    const runtime = { apiKey: 'sk-runtime-fixture', baseUrl: 'https://runtime.example/v1', model: 'm', permissionMode: 'readonly' };
    const { handlers, writes } = createSystemIpc({ db, runtime });
    const { filePath, providers } = await importFile(handlers, 'import-active.sql', {
      codexProviders: [CODEX_FIXTURE],
      codebuddyProviders: [
        { ...LEGACY_PROVIDER, name: 'GLM Backup A', url: 'https://a.example/v1' },
        { ...LEGACY_PROVIDER, name: 'GLM Backup B', url: 'https://b.example/v1', permissionMode: 'readonly' },
      ],
      codebuddyActiveIdx: 1,
      includeActive: true, // 文件标记 B 为当前渠道
    });
    assert.equal(providers.filter((p) => p.agentType === 'codebuddy').length, 2);

    const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath, providers: addAll(providers),
    });
    assert.equal(result.ok, true, (result.warnings || []).join('; '));
    assert.equal(result.details.codebuddy.imported, 2);
    assert.equal(result.details.codebuddy.runtimeApplied, true);

    // 运行时：只写激活渠道那一条（B），字段齐全
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0], {
      apiKey: FAKE_KEY, baseUrl: 'https://b.example/v1', model: 'GLM-5.3', permissionMode: 'readonly',
      effort: '', api: 'openai-completions', authMode: 'apiKey',
    });
    assert.deepEqual(runtime, writes[0]);

    // SQLite：两条都落库；此前没有 active，文件标记的 B 成为 active。
    const stored = getProviders(db, 'codebuddy');
    assert.deepEqual(stored.providers.map((p) => p.name), ['GLM Backup A', 'GLM Backup B']);
    assert.equal(stored.activeIdx, 1);
    // codex 不受影响
    assert.equal(getProviders(db, 'codex').providers.length, 1);
    assert.equal((await handlers[CORE_CHANNELS.CONFIG_EXPORT_PREVIEW]()).codexCount, 1);
  } finally {
    db.close();
  }
});

test('C6 import → runtime: an imported Responses channel keeps its API format, and its base URL is written without a suffix', async () => {
  // 附录 I.5 第 1 条：此前运行时不带 api，导入的 Responses 渠道照样被当成 Chat 跑
  const db = await createFreshDb();
  try {
    const runtime = { apiKey: '', baseUrl: '', model: '', permissionMode: 'readonly' };
    const { handlers, writes } = createSystemIpc({ db, runtime });
    const { filePath, providers } = await importFile(handlers, 'import-responses.sql', {
      codebuddyProviders: [{
        ...LEGACY_PROVIDER, name: 'GLM Responses', url: 'https://open.bigmodel.example/api/paas/v4',
        api: 'openai-responses', effort: 'high',
      }],
      includeActive: true,
      codebuddyActiveIdx: 0,
    });
    const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath, providers: addAll(providers),
    });
    assert.equal(result.ok, true, (result.warnings || []).join('; '));
    assert.equal(result.details.codebuddy.runtimeApplied, true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].api, 'openai-responses', '运行时带上渠道的 API 格式')
    assert.equal(writes[0].baseUrl, 'https://open.bigmodel.example/api/paas/v4', '基址，不带 /chat/completions 也不带 /responses')
    assert.equal(writes[0].effort, 'high');
    // 落库的行和再导出的文件都保留格式
    const stored = getProviders(db, 'codebuddy').providers
    assert.equal(stored.length, 1);
    assert.equal(stored[0].api, 'openai-responses');
    const target = path.join(C6_TMP, 'responses-roundtrip.sql');
    const again = createSystemIpc({ db, runtime: { ...runtime }, saveTarget: target });
    const saved = await again.handlers[CORE_CHANNELS.CONFIG_EXPORT_SAVE]({}, { includeSecrets: true });
    assert.equal(saved.ok, true, saved.error);
    const row = parseCcSwitchExport(fs.readFileSync(target, 'utf8')).providers.find((p) => p.agentType === 'codebuddy');
    assert.equal(row.config.api, 'openai-responses');
    assert.equal(row.config.settingsConfig.api, 'openai-responses');
    assert.equal(row.config.url, 'https://open.bigmodel.example/api/paas/v4');
  } finally {
    db.close();
  }
});

test('C6 import → runtime: without an active mark the first imported channel is applied; a redacted import never wipes the runtime key', async () => {
  const db = await createFreshDb();
  try {
    // ① 文件未标记当前渠道 → 取第一条
    const runtime = { apiKey: '', baseUrl: '', model: '', permissionMode: 'readonly' };
    const first = createSystemIpc({ db, runtime });
    const fileA = await importFile(first.handlers, 'import-no-active.sql', {
      codebuddyProviders: [
        { ...LEGACY_PROVIDER, name: 'A', url: 'https://a.example/v1' },
        { ...LEGACY_PROVIDER, name: 'B', url: 'https://b.example/v1' },
      ],
      includeActive: false,
    });
    const resA = await first.handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath: fileA.filePath, providers: addAll(fileA.providers),
    });
    assert.equal(resA.details.codebuddy.runtimeApplied, true);
    assert.equal(first.writes.length, 1);
    assert.equal(first.writes[0].baseUrl, 'https://a.example/v1');

    // ② 脱敏文件（key 为空）导入到已有 key 的运行时：SQLite 照常落库，运行时不被清空
    const redacted = createSystemIpc({ db, runtime: { ...runtime, apiKey: 'sk-keep-me-fixture' } });
    const fileB = await importFile(redacted.handlers, 'import-redacted.sql', {
      codebuddyProviders: [{ ...LEGACY_PROVIDER, name: 'Redacted', url: 'https://r.example/v1' }],
      includeSecrets: false,
      includeActive: true,
      codebuddyActiveIdx: 0,
    });
    const resB = await redacted.handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath: fileB.filePath, providers: addAll(fileB.providers),
    });
    assert.equal(resB.ok, true);
    assert.equal(resB.details.codebuddy.imported, 1);
    assert.equal(resB.details.codebuddy.runtimeApplied, true);
    assert.equal(redacted.writes.length, 1, '保留并重新投影已有 active，而不是使用脱敏新行');
    assert.equal(redacted.writes[0].baseUrl, 'https://a.example/v1');
    assert.equal(getProviders(db, 'codebuddy').providers.length, 3, 'SQLite 照常落库');
    assert.equal(resB.warnings.some((w) => /no API Key/.test(w)), false, '已有 active 有 Key，无需警告');
    assert.equal(JSON.stringify(resB).includes('sk-keep-me-fixture'), false, '返回值不得带出密钥');
  } finally {
    db.close();
  }
});

test('C6 redacted first import is visible but cannot switch an account runtime to an empty API path', async () => {
  const db = await createFreshDb();
  try {
    const runtime = { apiKey: '', baseUrl: '', model: 'account-model', authMode: 'account', permissionMode: 'readonly' };
    const { handlers, writes } = createSystemIpc({ db, runtime });
    const { filePath, providers } = await importFile(handlers, 'redacted-first-account.sql', {
      codebuddyProviders: [{ ...LEGACY_PROVIDER, name: 'Needs Key' }], includeSecrets: false,
    });
    const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath, providers: addAll(providers),
    });
    assert.equal(result.ok, true);
    assert.equal(result.details.codebuddy.runtimeApplied, false);
    assert.equal(writes.length, 0);
    assert.equal(runtime.authMode, 'account');
    assert.match(result.warnings.join('\n'), /enter a key before sending/);
    const stored = getProviders(db, 'codebuddy');
    assert.equal(stored.activeIdx, 0);
    assert.equal(stored.providers[0].key, '');
  } finally {
    db.close();
  }
});

test('C6: an import without codebuddy rows leaves the runtime conf untouched', async () => {
  const db = await createFreshDb();
  try {
    const runtime = { apiKey: 'sk-keep-me-fixture', baseUrl: 'https://runtime.example/v1', model: 'm', permissionMode: 'auto' };
    const { handlers, writes } = createSystemIpc({ db, runtime });
    const file = await importFile(handlers, 'import-codex-only.sql', { codexProviders: [CODEX_FIXTURE] });
    const result = await handlers[CORE_CHANNELS.CONFIG_IMPORT_COMMIT]({}, {
      source: 'cc-switch', filePath: file.filePath, providers: addAll(file.providers),
    });
    assert.equal(result.ok, true);
    assert.equal(result.details.codex.imported, 1);
    assert.deepEqual(result.details.codebuddy, { imported: 0, skipped: 0, runtimeApplied: false });
    assert.equal(writes.length, 0);
    assert.deepEqual(runtime, { apiKey: 'sk-keep-me-fixture', baseUrl: 'https://runtime.example/v1', model: 'm', permissionMode: 'auto' });
  } finally {
    db.close();
  }
});

test('C6: the production entry wires the codebuddy runtime conf into the system import/export deps', () => {
  // 生产入口只遍历 createDeps；CodeBuddy 注册项负责绑定同一套运行时读写函数。
  const entrySrc = readRepo('packages/agent/electron/index.js');
  assert.match(entrySrc, /provider\.importExport\.createDeps/);
  assert.match(entrySrc, /providers: providerDeps/);
  const registrationSrc = readRepo('packages/agent/electron/providers/codebuddy.js');
  assert.match(registrationSrc, /readCodebuddyRequestRuntime, writeCodebuddyRequestRuntime/);
  assert.match(registrationSrc, /readRuntime: readCodebuddyRequestRuntime, writeRuntime: writeCodebuddyRequestRuntime/);

  // codebuddyAgent：SET_API_CONFIG 与系统导入共用同一个写入函数（只写传入字段）
  const agentSrc = readRepo('packages/agent/electron/codebuddyAgent.js');
  assert.match(agentSrc, /async function writeCodebuddyRequestRuntime\(/);
  assert.match(agentSrc, /SET_API_CONFIG, async \(_, payload = \{\}\) => \{\s*return writeCodebuddyRequestRuntime\(payload\);\s*\}\)/);
  assert.match(agentSrc, /\n\s+writeCodebuddyRequestRuntime,\s*\n\s+buildCodebuddyAgentDonePayload,/);
});

// ---------------------------------------------------------------------------
// 主进程加闸的完整性口径（docs/codehub/migration-plan.md 附录 I.5 第 2 条、附录 B）：
// 有 Key 而基址不可用的渠道，主进程拒绝启动（codebuddy/cliTransport.js 的启动闸），
// 所以在导出预览里也算不完整。判据与启动闸是同一个函数。
// ---------------------------------------------------------------------------

function codebuddyImportExportHook() {
  return require('../packages/agent/electron/providers').getProvider('codebuddy').importExport;
}

test('isIncomplete: a channel with a key but no usable base URL is incomplete', () => {
  const hook = codebuddyImportExportHook();
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, url: '' }), true, '有 Key 没地址');
  assert.equal(hook.isIncomplete({ key: FAKE_KEY }), true, '没有 url 字段');
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, url: '   ' }), true, '只有空白');
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, url: 'gateway.example/v1' }), true, '缺协议，不是合法的 http / https 地址');
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, url: 'ftp://gateway.example/v1' }), true);
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, url: 'https://gateway.example/v1' }), false);
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, url: 'http://127.0.0.1:8080/v1' }), false);
});

test('isIncomplete: the previous rule is unchanged — nothing at all is incomplete, a URL without a key is not', () => {
  const hook = codebuddyImportExportHook();
  assert.equal(hook.isIncomplete({ key: '', url: '' }), true);
  assert.equal(hook.isIncomplete({}), true);
  assert.equal(hook.isIncomplete({ key: '', url: 'https://example.invalid' }), false);
});

test('isIncomplete: same predicate as the launch gate, and it reads the address out of CC Switch shapes', () => {
  const { isUsableApiBaseUrl } = require('../packages/agent/electron/codebuddy/cliTransport');
  const hook = codebuddyImportExportHook();
  // 地址直接挂在 settingsConfig 上（导入的行落库前可以是这种形态）
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, settingsConfig: { url: 'https://direct.example/v1' } }), false);
  assert.equal(hook.isIncomplete({ key: FAKE_KEY, settingsConfig: { apiKey: FAKE_KEY } }), true);
  // 逐模型带地址的 CodeBuddy 形态：以选中模型的地址为准
  const perModel = { model: 'm2', models: [{ id: 'm1', url: 'https://m1.example/v1' }, { id: 'm2', url: '' }] };
  assert.equal(hook.isIncomplete(perModel), true);
  assert.equal(hook.isIncomplete({ ...perModel, model: 'm1' }), false);
  for (const provider of [{ key: 'k', url: '' }, { key: 'k', url: 'https://gateway.example/v1' }, { key: '', url: '' }]) {
    assert.equal(hook.isIncomplete(provider), !isUsableApiBaseUrl(provider.url));
  }
});

test('export preview lists the key-without-URL runtime channel as incomplete', async () => {
  const db = await createFreshDb();
  try {
    // 库里没有行、运行时有 Key 没地址：预览用它合成一行（readProviderPayload 的 runtime 回落）
    const runtime = { apiKey: FAKE_KEY, baseUrl: '', model: 'GLM-5.3', permissionMode: 'auto' };
    const { handlers } = createSystemIpc({ db, runtime });
    const preview = await handlers[CORE_CHANNELS.CONFIG_EXPORT_PREVIEW]();
    assert.equal(preview.ok, true);
    assert.equal(preview.codebuddyCount, 1);
    assert.equal(preview.incompleteCount, 1);
    assert.deepEqual(preview.incompleteNames, ['WorkBuddy']);
    assert.equal(JSON.stringify(preview).includes(FAKE_KEY), false, '预览不带回密钥');
  } finally {
    db.close();
  }
});

test('export preview does not list a complete channel or a keyless runtime as incomplete', async () => {
  for (const runtime of [
    { apiKey: FAKE_KEY, baseUrl: 'https://gateway.example/v1', model: 'm', permissionMode: 'readonly' },
    { apiKey: '', baseUrl: '', model: 'account-model', permissionMode: 'readonly' },
  ]) {
    const db = await createFreshDb();
    try {
      const { handlers } = createSystemIpc({ db, runtime });
      const preview = await handlers[CORE_CHANNELS.CONFIG_EXPORT_PREVIEW]();
      assert.equal(preview.ok, true);
      assert.equal(preview.incompleteCount, 0, `baseUrl=${JSON.stringify(runtime.baseUrl)}`);
    } finally {
      db.close();
    }
  }
});
