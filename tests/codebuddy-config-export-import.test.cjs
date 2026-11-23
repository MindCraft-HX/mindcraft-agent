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
const { parseCcSwitchExport, mapCcSwitchRow } = require('../packages/agent/electron/db/import/ccSwitch');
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

// ---------------------------------------------------------------------------
// A. 纯函数层
// ---------------------------------------------------------------------------

test('mapCcSwitchRow accepts app_type=codebuddy (no longer unsupported)', () => {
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
  assert.deepEqual(p.config, {
    key: FAKE_KEY,
    url: 'https://open.bigmodel.example/api/v1',
    model: 'GLM-5.3',
    permissionMode: 'auto',
  });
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
  // 其余字段不受脱敏影响
  assert.equal(parsed.providers[0].config.url, 'https://open.bigmodel.example/api/v1');
  assert.equal(parsed.providers[0].config.model, 'GLM-5.3');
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

test('unknown permissionMode falls back to readonly on export', () => {
  const insert = buildCodebuddyProviderInsert(
    { ...LEGACY_PROVIDER, permissionMode: 'yolo' }, 0, { includeSecrets: true },
  );
  const parsed = parseCcSwitchExport(insert);
  assert.equal(parsed.providers[0].config.permissionMode, 'readonly');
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
    assert.equal(p.url, 'https://open.bigmodel.example/api/v1');
    assert.equal(p.model, 'GLM-5.3');
    assert.equal(p.permissionMode, 'auto');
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
  assert.match(src, /async function readCodebuddyFromRepo/);
  assert.match(src, /getProviders\(db, 'codebuddy'\)/);
  assert.match(src, /codebuddyCount: codebuddyStored\.length/);
  assert.match(src, /codebuddyProviders: codebuddyStored/);
  assert.match(src, /codebuddyActiveIdx/);
  // 密钥存在性计入 hasSecrets，不返回密钥本身
  assert.match(src, /codebuddyStored\.some\(\(p\) => p\.key\)/);
});

test('import IPC dispatches codebuddy decisions and reports them in details', () => {
  const src = readRepo('packages/agent/electron/db/import/systemImportIpc.js');
  assert.match(src, /const codebuddyDecisions = \[\]/);
  assert.match(src, /preview\.agentType === 'codebuddy'/);
  assert.match(src, /agentType: 'codebuddy'/);
  assert.match(src, /codebuddy: \{ imported: codebuddyResult\.imported/);
  // conflict 注解按 agentType 选择对应存储
  assert.match(src, /p\.agentType === 'codebuddy' \? codebuddyStored/);
});

test('import UI renders a codebuddy group and dialog exposes the count', () => {
  const importSrc = readRepo('packages/agent/src/components/agentCommon/components/ImportConfig.vue');
  assert.match(importSrc, /importAllProviders\.value\.filter\(\(p\) => p\.agentType === 'codebuddy'\)/);
  assert.match(importSrc, /settings\.importAgentTypeCodebuddy/);
  assert.match(importSrc, /:codebuddy-count="exportPreview\.codebuddyCount"/);
  assert.match(importSrc, /result\.codebuddyCount === 0/);
  assert.match(importSrc, /codebuddy: result\.details\?\.codebuddy\?\.imported \|\| 0/);

  const dialogSrc = readRepo('packages/agent/src/components/agentCommon/components/ExportConfirmDialog.vue');
  assert.match(dialogSrc, /codebuddyCount: \{ type: Number, default: 0 \}/);
  assert.match(dialogSrc, /settings\.exportCodebuddyCount/);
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
    assert.equal(dict.settings.importAgentTypeCodebuddy, 'CodeBuddy');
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
  assert.match(
    importSrc,
    /codebuddyImported > 0 \? 'settings\.importSuccessSummaryWithCodebuddy' : 'settings\.importSuccessSummary'/,
  );
  assert.match(
    importSrc,
    /codebuddyExported > 0 \? 'settings\.exportDoneWithCodebuddy' : 'settings\.exportDone'/,
  );
});
