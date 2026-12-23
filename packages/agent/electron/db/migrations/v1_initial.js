'use strict';

/**
 * MindCraft DB migrations.
 *
 * - migrateV1: initial schema (providers + import_runs tables)
 * - migrateV2: add sort_index, projection_status, last_projected_at to providers
 * - migrateV3: one-time cleanup for historical Claude provider config pollution
 * - runMigrations: run all migrations sequentially
 *
 * Each migration is idempotent — checks PRAGMA user_version before applying.
 */

const {
  V1_PROVIDER_DDL,
  IMPORT_RUNS_DDL,
  CHAT_THREADS_DDL,
  SESSIONS_DDL,
  SESSION_BINDINGS_DDL,
  SESSION_RUNTIME_DDL,
  INDEXES,
  SCHEMA_VERSION,
} = require('../schema');
const { normalizeClaudeProviderStorageShape } = require('../providerStorage/claudeShape');
const path = require('path');
const fs = require('fs');

/**
 * Apply the initial migration.
 *
 * @param {import('sql.js').Database} db
 * @returns {{ ok: boolean, version: number, message: string }}
 */
function migrateV1(db) {
  // Guard: sql.js Database instance check
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  try {
    const currentVersion = getDbVersion(db);
    if (currentVersion >= 1) {
      return { ok: true, version: currentVersion, message: `Already at v${currentVersion}, no v1 migration needed` };
    }

    db.run(V1_PROVIDER_DDL);
    db.run(IMPORT_RUNS_DDL);
    // Only create pre-v2 indexes here; v2 indexes are added by migrateV2
    for (const idx of INDEXES) {
      // Skip indexes that belong to later migrations
      if (idx.includes('idx_providers_agent_sort')) continue;   // added in v2
      if (idx.includes('idx_chat_threads')) continue;           // added in v4
      if (idx.includes('idx_sessions_')) continue;               // added in v5
      if (idx.includes('idx_session_bindings_')) continue;       // added in v5
      if (idx.includes('idx_session_runtime_')) continue;        // added in v5
      db.run(idx);
    }

    db.run('PRAGMA user_version = 1');

    return { ok: true, version: 1, message: 'Migrated to v1' };
  } catch (e) {
    return { ok: false, version: 0, message: `Migration v1 failed: ${e.message}` };
  }
}

/**
 * v2 migration — add provider ordering and projection bookkeeping columns.
 *
 * Adds:
 *   sort_index         INTEGER NOT NULL DEFAULT 0
 *   projection_status  TEXT    NOT NULL DEFAULT 'pending'
 *   last_projected_at  INTEGER
 *   idx_providers_agent_sort index
 *
 * @param {import('sql.js').Database} db
 * @returns {{ ok: boolean, version: number, message: string }}
 */
function migrateV2(db) {
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 2) {
      return { ok: true, version: currentVersion, message: `Already at v${currentVersion}, no v2 migration needed` };
    }
    if (currentVersion < 1) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV1 before migrateV2' };
    }

    // Add columns using ALTER TABLE — SQLite supports ADD COLUMN with
    // NOT NULL DEFAULT for constant defaults.
    db.run('ALTER TABLE providers ADD COLUMN sort_index INTEGER NOT NULL DEFAULT 0');
    db.run("ALTER TABLE providers ADD COLUMN projection_status TEXT NOT NULL DEFAULT 'pending'");
    db.run('ALTER TABLE providers ADD COLUMN last_projected_at INTEGER');

    // Add the v2-specific index
    db.run('CREATE INDEX IF NOT EXISTS idx_providers_agent_sort ON providers(agent_type, sort_index, updated_at)');

    db.run('PRAGMA user_version = 2');

    return { ok: true, version: 2, message: 'Migrated to v2' };
  } catch (e) {
    return { ok: false, version: currentVersion, message: `Migration v2 failed: ${e.message}` };
  }
}

/**
 * v3 migration: move historical MindCraft-only Claude provider fields out of
 * config_json and into metadata_json.
 *
 * This is a data cleanup, not a schema change. It removes old pollution such as
 * theme/website/note/permissionPolicy/app language from provider config JSON
 * while preserving website/note/language/permissionPolicy through metadata.
 *
 * @param {import('sql.js').Database} db
 * @returns {{ ok: boolean, version: number, message: string, changed?: number }}
 */
function migrateV3(db) {
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 3) {
      return { ok: true, version: currentVersion, message: `Already at v${currentVersion}, no v3 migration needed`, changed: 0 };
    }
    if (currentVersion < 2) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV2 before migrateV3' };
    }

    const result = db.exec("SELECT id, config_json, metadata_json FROM providers WHERE agent_type = 'claude'");
    const rows = result && result.length > 0 ? result[0].values : [];
    let changed = 0;

    db.run('BEGIN');
    const stmt = db.prepare('UPDATE providers SET config_json = ?, metadata_json = ?, updated_at = ? WHERE id = ?');
    const now = Math.floor(Date.now() / 1000);

    try {
      for (const [id, configJson, metadataJson] of rows) {
        const config = parseJsonObject(configJson);
        const metadata = parseJsonObject(metadataJson);
        const normalized = normalizeClaudeProviderStorageShape({ config, metadata });
        const nextConfigJson = JSON.stringify(normalized.config || {});
        const nextMetadataJson = JSON.stringify(normalized.metadata || {});

        if (nextConfigJson !== JSON.stringify(config) || nextMetadataJson !== JSON.stringify(metadata)) {
          stmt.bind([nextConfigJson, nextMetadataJson, now, id]);
          stmt.step();
          stmt.reset();
          changed++;
        }
      }
    } finally {
      stmt.free();
    }

    db.run('PRAGMA user_version = 3');
    db.run('COMMIT');

    return { ok: true, version: 3, message: `Migrated to v3; cleaned ${changed} Claude providers`, changed };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    return { ok: false, version: currentVersion, message: `Migration v3 failed: ${e.message}` };
  }
}

/**
 * v4 migration: create chat_threads table for Simple Chat session metadata.
 *
 * Optionally migrates data from old `{userData}/chat-sessions/` JSON files
 * into the new SQLite metadata + messages.jsonl layout.
 *
 * Old files are NOT deleted — they serve as manual rollback.
 *
 * @param {import('sql.js').Database} db
 * @param {object} [opts]
 * @param {string} [opts.userDataDir]
 * @returns {{ ok: boolean, version: number, message: string, migrated?: number }}
 */
function migrateV4(db, { userDataDir } = {}) {
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 4) {
      return { ok: true, version: currentVersion, message: 'Already at v4, no migration needed', migrated: 0 };
    }
    if (currentVersion < 3) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV3 before migrateV4' };
    }

    // Create table
    db.run(CHAT_THREADS_DDL);

    // Create index
    db.run('CREATE INDEX IF NOT EXISTS idx_chat_threads_updated ON chat_threads(updated_at DESC)');

    // Data migration from old chat-sessions/ if available
    let migrated = 0;
    if (userDataDir && typeof userDataDir === 'string') {
      const oldDir = path.join(userDataDir, 'chat-sessions');
      try {
        if (fs.existsSync(oldDir)) {
          // Read old index.json for session list
          const indexPath = path.join(oldDir, 'index.json');
          let sessionIds = [];
          if (fs.existsSync(indexPath)) {
            try {
              const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
              sessionIds = (idx.sessions || []).map(s => s.id).filter(Boolean);
            } catch (_) { /* index.json corrupt, fall through */ }
          }

          // If no index, scan *.json files (skip index.json)
          if (sessionIds.length === 0) {
            const files = fs.readdirSync(oldDir).filter(f => f.endsWith('.json') && f !== 'index.json');
            sessionIds = files.map(f => f.replace(/\.json$/, ''));
          }

          // Phase 1: read all old session data first (no transaction yet)
          const sessionDataList = [];
          for (const id of sessionIds) {
            const filePath = path.join(oldDir, `${id}.json`);
            if (!fs.existsSync(filePath)) continue;

            let data;
            try {
              data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            } catch (_) { continue; }

            if (!data || typeof data !== 'object') continue;
            sessionDataList.push({ id, data });
          }

          // Phase 2: SQLite transaction — metadata INSERTs only
          db.run('BEGIN');
          try {
            for (const { id, data } of sessionDataList) {
              db.run(
                `INSERT OR IGNORE INTO chat_threads (id, title, created_at, updated_at, provider, model, thinking_level, web_search_enabled, context_summary)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  String(data.id || id),
                  String(data.title || ''),
                  typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
                  typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
                  String(data.provider || 'claude'),
                  String(data.model || ''),
                  String(data.thinkingLevel || 'off'),
                  data.webSearchEnabled ? 1 : 0,
                  String(data.contextSummary || ''),
                ],
              );
            }
            db.run('COMMIT');
          } catch (e) {
            db.run('ROLLBACK');
            throw e;
          }

          // Phase 3: filesystem writes (outside SQLite transaction).
          // If a write fails, remove its SQLite row so the session is not
          // left in a half-migrated state (metadata present, no messages).
          const newMsgDir = path.join(userDataDir, 'simple-chat', 'threads');
          for (const { id, data } of sessionDataList) {
            const messages = Array.isArray(data.messages) ? data.messages : [];
            let writeOk = true;
            if (messages.length > 0) {
              try {
                const threadDir = path.join(newMsgDir, id);
                if (!fs.existsSync(threadDir)) {
                  fs.mkdirSync(threadDir, { recursive: true });
                }
                const msgFile = path.join(threadDir, 'messages.jsonl');
                const lines = messages.map(m => JSON.stringify(m)).join('\n') + '\n';
                fs.writeFileSync(msgFile, lines, 'utf8');
              } catch (e) {
                console.error('[migrateV4] filesystem write failed for session', id, ':', e.message);
                writeOk = false;
                // Remove the orphaned SQLite metadata row
                try {
                  db.run('DELETE FROM chat_threads WHERE id = ?', [String(data.id || id)]);
                } catch (_) {}
              }
            }
            if (writeOk) migrated++;
          }

          // If we had sessions to migrate but every filesystem write failed,
          // don't advance user_version — let the next run retry.
          if (sessionDataList.length > 0 && migrated === 0) {
            console.error('[migrateV4] all filesystem writes failed; user_version left at', currentVersion);
            // Don't fall through to PRAGMA user_version = 4 below
            return { ok: true, version: currentVersion, message: `v4 schema created but data migration failed entirely; will retry on next start`, migrated: 0 };
          }
        }
      } catch (e) {
        console.error('[migrateV4] data migration error:', e.message);
        // Schema migration still succeeded; data migration failure is non-fatal
      }
    }

    db.run('PRAGMA user_version = 4');

    return { ok: true, version: 4, message: `Migrated to v4; data migration: ${migrated} sessions`, migrated };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    return { ok: false, version: currentVersion, message: `Migration v4 failed: ${e.message}` };
  }
}

/**
 * v5 migration (T201): create sessions, session_bindings, session_runtime tables.
 *
 * These tables become the authoritative store for session identity and runtime
 * metadata.  The old `session-registry/` JSON files remain as read-only fallback
 * during one release window.
 *
 * Optionally backfills data from `{userData}/session-registry/sessions/*.json`.
 * Source files are NEVER deleted.
 *
 * @param {import('sql.js').Database} db
 * @param {object} [opts]
 * @param {string} [opts.userDataDir]
 * @returns {{ ok: boolean, version: number, message: string, backfilled?: number }}
 */
function migrateV5(db, { userDataDir } = {}) {
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 5) {
      return { ok: true, version: currentVersion, message: 'Already at v5, no migration needed', backfilled: 0 };
    }
    if (currentVersion < 4) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV4 before migrateV5' };
    }

    // Create tables
    db.run(SESSIONS_DDL);
    db.run(SESSION_BINDINGS_DDL);
    db.run(SESSION_RUNTIME_DDL);

    // Create indexes (only v5-specific ones)
    for (const idx of INDEXES) {
      if (idx.includes('idx_sessions_') || idx.includes('idx_session_bindings_') || idx.includes('idx_session_runtime_')) {
        db.run(idx);
      }
    }

    // Optional backfill from session-registry JSON files
    let backfilled = 0;
    if (userDataDir && typeof userDataDir === 'string') {
      const registryDir = path.join(userDataDir, 'session-registry', 'sessions');
      try {
        if (fs.existsSync(registryDir)) {
          const files = fs.readdirSync(registryDir).filter(f => f.endsWith('.json'));
          for (const file of files) {
            const filePath = path.join(registryDir, file);
            let record;
            try {
              record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            } catch (_) { continue; }
            if (!record || !record.chatKey) continue;

            const chatKey = String(record.chatKey);
            const agent = String(record.agent || '');
            const projectId = String(record.projectId || '');
            const cwd = String(record.cwd || '');
            const title = String(record.title || '');
            const titleSource = String(record.titleSource || '');
            const description = String(record.description || '');
            const metadataJson = JSON.stringify(record.metadata || {});
            const createdAt = typeof record.createdAt === 'number' ? record.createdAt : 0;
            const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : createdAt;

            // INSERT OR IGNORE prevents overwriting existing rows (idempotent re-run)
            db.run(
              `INSERT OR IGNORE INTO sessions (chat_key, agent, project_id, cwd, title, title_source, description, metadata_json, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [chatKey, agent, projectId, cwd, title, titleSource, description, metadataJson, createdAt, updatedAt],
            );

            // Backfill provider binding
            const provider = record.provider;
            if (provider && (provider.cliSessionId || provider.filePath)) {
              const providerKey = `${agent}::${provider.cliSessionId || provider.filePath}`;
              db.run(
                `INSERT OR IGNORE INTO session_bindings (chat_key, provider_key, cli_session_id, file_path, source, detached, resume_allowed, updated_at)
                 VALUES (?, ?, ?, ?, 'scan', 0, ?, ?)`,
                [
                  chatKey,
                  providerKey,
                  String(provider.cliSessionId || ''),
                  String(provider.filePath || ''),
                  record.metadata?.resumeAllowed !== false ? 1 : 0,
                  updatedAt,
                ],
              );
            }

            // Backfill runtime
            const runtime = record.runtime;
            if (runtime) {
              db.run(
                `INSERT OR IGNORE INTO session_runtime (chat_key, model, effort, model_tier, reasoning_effort, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                  chatKey,
                  String(runtime.model || ''),
                  runtime.effort || null,
                  String(runtime.modelTier || ''),
                  runtime.reasoningEffort || null,
                  updatedAt,
                ],
              );
            }

            backfilled++;
          }
        }
      } catch (e) {
        console.error('[migrateV5] backfill error (non-fatal):', e.message);
      }
    }

    db.run('PRAGMA user_version = 5');

    return { ok: true, version: 5, message: `Migrated to v5; backfilled: ${backfilled} sessions`, backfilled };
  } catch (e) {
    return { ok: false, version: currentVersion, message: `Migration v5 failed: ${e.message}` };
  }
}

/**
 * v6 migration: purge Codex native subagent session records (data cleanup).
 *
 * Codex CLI (>= 0.162) can spawn native subagent threads inside a session;
 * each lands as an independent rollout-*.jsonl that the scanner historically
 * ingested as `codex::scan-*` registry records.  Those records can never be
 * safely resumed (their parent CLI process owns the transcript — resuming
 * from MindCraft would concurrently write the same jsonl), so existing
 * records whose binding points at a subagent thread file are deleted.
 * Official transcript files under ~/.codex/sessions are never touched.
 *
 * Idempotent: after the purge + scan-layer filter, no subagent records can
 * re-enter the registry, so re-running is a no-op.
 *
 * @param {import('sql.js').Database} db
 * @returns {{ ok: boolean, version: number, message: string, purged?: number }}
 */
function migrateV6(db) {
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 6) {
      return { ok: true, version: currentVersion, message: `Already at v${currentVersion}, no v6 migration needed`, purged: 0 };
    }
    if (currentVersion < 5) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV5 before migrateV6' };
    }

    // Lazy require to avoid a load-time cycle (db → migrations → repository).
    const { purgeCodexSubagentSessionRecords } = require('../../sessionRepository');
    const result = purgeCodexSubagentSessionRecords(db);
    if (!result.ok) {
      return { ok: false, version: currentVersion, message: `Migration v6 failed: ${result.error || 'purge failed'}` };
    }

    db.run('PRAGMA user_version = 6');

    return { ok: true, version: 6, message: `Migrated to v6; purged ${result.purged} Codex subagent session records`, purged: result.purged };
  } catch (e) {
    return { ok: false, version: currentVersion, message: `Migration v6 failed: ${e.message}` };
  }
}

/**
 * v7 migration: add per-session channel, role/system prompt, and pin metadata
 * columns to `chat_threads` for the upgraded lightweight Chat module.
 *
 * Columns added idempotently (checked via PRAGMA table_info):
 *   - provider_id   TEXT    NOT NULL DEFAULT ''
 *   - system_prompt TEXT    NOT NULL DEFAULT ''
 *   - preset_id     TEXT    NOT NULL DEFAULT ''
 *   - pinned        INTEGER NOT NULL DEFAULT 0
 *
 * @param {import('sql.js').Database} db
 * @returns {{ ok: boolean, version: number, message: string }}
 */
function migrateV7(db) {
  if (!db || typeof db.run !== 'function' || typeof db.exec !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 7) {
      return { ok: true, version: currentVersion, message: `Already at v${currentVersion}, no v7 migration needed` };
    }
    if (currentVersion < 6) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV6 before migrateV7' };
    }

    const colsResult = db.exec('PRAGMA table_info(chat_threads)');
    const existingCols = new Set(
      (colsResult && colsResult.length > 0 && Array.isArray(colsResult[0].values))
        ? colsResult[0].values.map((r) => String(r[1]))
        : [],
    );

    const additions = [
      ['provider_id', "ALTER TABLE chat_threads ADD COLUMN provider_id TEXT NOT NULL DEFAULT ''"],
      ['system_prompt', "ALTER TABLE chat_threads ADD COLUMN system_prompt TEXT NOT NULL DEFAULT ''"],
      ['preset_id', "ALTER TABLE chat_threads ADD COLUMN preset_id TEXT NOT NULL DEFAULT ''"],
      ['pinned', 'ALTER TABLE chat_threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0'],
    ];

    for (const [col, ddl] of additions) {
      if (!existingCols.has(col)) {
        db.run(ddl);
      }
    }

    db.run('PRAGMA user_version = 7');

    return { ok: true, version: 7, message: 'Migrated to v7 (chat_threads provider_id/system_prompt/preset_id/pinned)' };
  } catch (e) {
    return { ok: false, version: currentVersion, message: `Migration v7 failed: ${e.message}` };
  }
}

/**
 * Migrate from v7 to v8: add side-ask project source metadata and bounded context snapshot
 * columns to chat_threads (`source_meta_json`, `context_snapshot`).
 *
 * @param {import('sql.js').Database} db
 * @returns {{ ok: boolean, version: number, message: string }}
 */
function migrateV8(db) {
  if (!db || typeof db.run !== 'function') {
    return { ok: false, version: 0, message: 'Invalid db instance' };
  }

  const currentVersion = getDbVersion(db);

  try {
    if (currentVersion >= 8) {
      return { ok: true, version: currentVersion, message: `Already at v${currentVersion}, no v8 migration needed` };
    }
    if (currentVersion < 7) {
      return { ok: false, version: currentVersion, message: 'Must run migrateV7 before migrateV8' };
    }

    const colsResult = db.exec('PRAGMA table_info(chat_threads)');
    const existingCols = new Set(
      (colsResult && colsResult.length > 0 && Array.isArray(colsResult[0].values))
        ? colsResult[0].values.map((r) => String(r[1]))
        : [],
    );

    const additions = [
      ['source_meta_json', "ALTER TABLE chat_threads ADD COLUMN source_meta_json TEXT NOT NULL DEFAULT ''"],
      ['context_snapshot', "ALTER TABLE chat_threads ADD COLUMN context_snapshot TEXT NOT NULL DEFAULT ''"],
    ];

    for (const [col, ddl] of additions) {
      if (!existingCols.has(col)) {
        db.run(ddl);
      }
    }

    db.run('PRAGMA user_version = 8');

    return { ok: true, version: 8, message: 'Migrated to v8 (chat_threads source_meta_json/context_snapshot)' };
  } catch (e) {
    return { ok: false, version: currentVersion, message: `Migration v8 failed: ${e.message}` };
  }
}

/**
 * Run all migrations in order to bring the DB to the latest version.
 *
 * @param {import('sql.js').Database} db
 * @param {object} [opts]
 * @param {string} [opts.userDataDir] — required for v4/v5 data migration
 * @returns {{ ok: boolean, version: number, message: string }}
 */
function runMigrations(db, opts = {}) {
  const v1 = migrateV1(db);
  if (!v1.ok) return v1;

  const v2 = migrateV2(db);
  if (!v2.ok) return v2;

  const v3 = migrateV3(db);
  if (!v3.ok) return v3;

  const v4 = migrateV4(db, opts);
  if (!v4.ok) return v4;

  const v5 = migrateV5(db, opts);
  if (!v5.ok) return v5;

  const v6 = migrateV6(db);
  if (!v6.ok) return v6;

  const v7 = migrateV7(db);
  if (!v7.ok) return v7;

  return migrateV8(db);
}

/**
 * Read the current schema version from the database.
 * Returns 0 if the PRAGMA cannot be read (fresh empty DB).
 *
 * @param {import('sql.js').Database} db
 * @returns {number}
 */
function getDbVersion(db) {
  try {
    const result = db.exec('PRAGMA user_version');
    if (result && result.length > 0 && result[0].values && result[0].values.length > 0) {
      return Number(result[0].values[0][0]) || 0;
    }
  } catch (_) { /* ignore */ }
  return 0;
}

function parseJsonObject(str) {
  try {
    const parsed = JSON.parse(str || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

module.exports = { migrateV1, migrateV2, migrateV3, migrateV4, migrateV5, migrateV6, migrateV7, migrateV8, runMigrations, getDbVersion };
