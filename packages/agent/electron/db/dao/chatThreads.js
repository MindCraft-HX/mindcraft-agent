'use strict';

/**
 * Chat Threads DAO — CRUD operations on the chat_threads table.
 *
 * Stores Simple Chat session metadata in SQLite. Message bodies live in
 * userData files (see chat/chatMessageFiles.js).
 *
 * Pure-ish: functions accept an explicit db instance so tests don't
 * depend on the real app profile.
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseSourceMetaJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function parseThreadRow(row) {
  if (!row) return null;
  return {
    id: row[0],
    title: row[1],
    createdAt: row[2],
    updatedAt: row[3],
    provider: row[4],
    model: row[5],
    thinkingLevel: row[6],
    webSearchEnabled: row[7] === 1,
    contextSummary: row[8],
    providerId: row[9] || '',
    systemPrompt: row[10] || '',
    presetId: row[11] || '',
    pinned: row[12] === 1,
    sourceMeta: parseSourceMetaJson(row[13]),
    contextSnapshot: row[14] || '',
  };
}

const SELECT_COLUMNS = 'id, title, created_at, updated_at, provider, model, thinking_level, web_search_enabled, context_summary, provider_id, system_prompt, preset_id, pinned, source_meta_json, context_snapshot';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * List all chat threads, pinned first then newest first.
 *
 * @param {import('sql.js').Database} db
 * @returns {Array<object>}
 */
function listChatThreads(db) {
  try {
    const result = db.exec(
      `SELECT ${SELECT_COLUMNS} FROM chat_threads ORDER BY pinned DESC, updated_at DESC`,
    );
    if (!result || result.length === 0) return [];
    return result[0].values.map(parseThreadRow);
  } catch (e) {
    console.error('[chatThreads DAO] listChatThreads error:', e.message);
    return [];
  }
}

/**
 * Get a single chat thread by ID.
 *
 * @param {import('sql.js').Database} db
 * @param {string} id
 * @returns {object|null}
 */
function getChatThread(db, id) {
  try {
    const result = db.exec(
      `SELECT ${SELECT_COLUMNS} FROM chat_threads WHERE id = ?`,
      [id],
    );
    if (!result || result.length === 0 || result[0].values.length === 0) return null;
    return parseThreadRow(result[0].values[0]);
  } catch (e) {
    console.error('[chatThreads DAO] getChatThread error:', e.message);
    return null;
  }
}

/**
 * Upsert a chat thread. If a row with the same id exists, update it.
 *
 * @param {import('sql.js').Database} db
 * @param {object} thread
 * @returns {{ ok: boolean }}
 */
function upsertChatThread(db, thread) {
  const id = String(thread.id || '');
  if (!id) return { ok: false, error: 'Missing thread id' };

  const title = String(thread.title || '');
  const createdAt = typeof thread.createdAt === 'number' ? thread.createdAt : Date.now();
  const updatedAt = typeof thread.updatedAt === 'number' ? thread.updatedAt : Date.now();
  const provider = String(thread.provider || 'claude');
  const model = String(thread.model || '');
  const thinkingLevel = String(thread.thinkingLevel || 'off');
  const webSearchEnabled = thread.webSearchEnabled ? 1 : 0;
  const contextSummary = String(thread.contextSummary || '');
  const providerId = String(thread.providerId || '');
  const systemPrompt = String(thread.systemPrompt || '');
  const presetId = String(thread.presetId || '');
  const pinned = thread.pinned ? 1 : 0;
  const sourceMetaJson = thread.sourceMeta && typeof thread.sourceMeta === 'object'
    ? JSON.stringify(thread.sourceMeta)
    : '';
  const contextSnapshot = String(thread.contextSnapshot || '');

  try {
    db.run(
      `INSERT INTO chat_threads (id, title, created_at, updated_at, provider, model, thinking_level, web_search_enabled, context_summary, provider_id, system_prompt, preset_id, pinned, source_meta_json, context_snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         updated_at = excluded.updated_at,
         provider = excluded.provider,
         model = excluded.model,
         thinking_level = excluded.thinking_level,
         web_search_enabled = excluded.web_search_enabled,
         context_summary = excluded.context_summary,
         provider_id = excluded.provider_id,
         system_prompt = excluded.system_prompt,
         preset_id = excluded.preset_id,
         pinned = excluded.pinned,
         source_meta_json = excluded.source_meta_json,
         context_snapshot = excluded.context_snapshot`,
      [id, title, createdAt, updatedAt, provider, model, thinkingLevel, webSearchEnabled, contextSummary, providerId, systemPrompt, presetId, pinned, sourceMetaJson, contextSnapshot],
    );
    return { ok: true };
  } catch (e) {
    console.error('[chatThreads DAO] upsertChatThread error:', e.message);
    return { ok: false, error: e.message };
  }
}

/**
 * Delete a chat thread by ID.
 *
 * @param {import('sql.js').Database} db
 * @param {string} id
 * @returns {{ ok: boolean }}
 */
function deleteChatThread(db, id) {
  try {
    db.run('DELETE FROM chat_threads WHERE id = ?', [id]);
    return { ok: true };
  } catch (e) {
    console.error('[chatThreads DAO] deleteChatThread error:', e.message);
    return { ok: false, error: e.message };
  }
}

module.exports = {
  listChatThreads,
  getChatThread,
  upsertChatThread,
  deleteChatThread,
};
