'use strict';

/**
 * Chat session persistence IPC handlers — list, get, save, delete, generate title.
 *
 * V2 (T175): Metadata stored in SQLite chat_threads table,
 * message bodies stored as JSONL files under
 *   {userData}/simple-chat/threads/<threadId>/messages.jsonl
 *
 * Extracted from claudeAgent.js (R09 main handler setup split).
 * Upgraded to SQLite + file-based storage in T175.
 */

const path = require('path');
const fs = require('fs');
const { CORE_CHANNELS } = require('../../shared/ipcChannels');
const { listChatThreads, getChatThread, upsertChatThread, deleteChatThread } = require('../db/dao/chatThreads');
const { readMessages, writeMessages, deleteThreadDir, validateThreadId } = require('../chat/chatMessageFiles');
const { streamDirectChat } = require('../chat/directChatTransport');
const { resolveChatChannelRuntime } = require('../chat/chatChannelsService');

function extractTextFromMessageContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter(b => b && b.type === 'text' && typeof b.text === 'string')
      .map(b => b.text.trim())
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  return '';
}

function sanitizeGeneratedTitle(raw, fallback) {
  const cleaned = String(raw || '')
    .split(/\r?\n/)[0]
    .replace(/^[\s"'`“”‘’#*\-•]+|[\s"'`“”‘’。！!？?.,:;]+$/g, '')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 28 ? cleaned.slice(0, 28) : cleaned;
}

/**
 * Fallback: read single session from old `{userData}/chat-sessions/<id>.json`.
 * Used only when SQLite chat_threads is empty and old files exist.
 *
 * @param {string} userDataDir
 * @param {string} id
 * @returns {object|null}
 */
function readOldSession(userDataDir, id) {
  try {
    const file = path.join(userDataDir, 'chat-sessions', `${id}.json`);
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (_) {}
  return null;
}

/**
 * Fallback: read old index.json from `{userData}/chat-sessions/`.
 * Used only when SQLite chat_threads is empty.
 *
 * @param {string} userDataDir
 * @returns {{ sessions: Array }}
 */
function readOldIndex(userDataDir) {
  try {
    const file = path.join(userDataDir, 'chat-sessions', 'index.json');
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (_) {}
  return { sessions: [] };
}

function registerChatPersistenceIpc(ipcMain, {
  getDb,
  persistDb,
  userDataDir,
  lt,
}) {
  // ── LIST ───────────────────────────────────────────────────────────────

  ipcMain.handle(CORE_CHANNELS.CHAT_LIST_SESSIONS, async () => {
    const db = await getDb();
    const threads = listChatThreads(db);

    // Build the SQLite-based list
    const sessions = threads.map(t => ({
      id: t.id,
      title: t.title,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      provider: t.provider,
      providerId: t.providerId || '',
      model: t.model,
      presetId: t.presetId || '',
      pinned: !!t.pinned,
      sourceMeta: t.sourceMeta || null,
    }));

    // Merge in any old-index sessions not yet migrated (so they aren't invisible)
    const oldIndex = readOldIndex(userDataDir);
    if (oldIndex && Array.isArray(oldIndex.sessions) && oldIndex.sessions.length > 0) {
      const sqliteIds = new Set(threads.map(t => t.id));
      for (const old of oldIndex.sessions) {
        if (!sqliteIds.has(old.id)) {
          sessions.push({
            id: old.id,
            title: old.title || '',
            createdAt: old.createdAt || Date.now(),
            updatedAt: old.updatedAt || Date.now(),
            provider: old.provider || 'claude',
            providerId: old.providerId || '',
            model: old.model || '',
            presetId: old.presetId || '',
            pinned: !!old.pinned,
          });
        }
      }
    }

    // Sort merged list: pinned first, then updatedAt descending
    sessions.sort((a, b) => {
      const pinDiff = Number(!!b.pinned) - Number(!!a.pinned);
      if (pinDiff !== 0) return pinDiff;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    return { sessions };
  });

  // ── GET ────────────────────────────────────────────────────────────────

  ipcMain.handle(CORE_CHANNELS.CHAT_GET_SESSION, async (_, id) => {
    if (!id || !validateThreadId(id)) {
      console.warn('[chatPersistence] CHAT_GET_SESSION rejected invalid id:', id);
      return null;
    }

    const db = await getDb();
    const thread = getChatThread(db, id);
    if (thread) {
      const messages = readMessages(userDataDir, id);

      // P1-2: If messages.jsonl is empty/missing but old session file still
      // has content (partial migration), fall back to old messages.
      if (messages.length === 0) {
        const old = readOldSession(userDataDir, id);
        if (old && Array.isArray(old.messages) && old.messages.length > 0) {
          return {
            id: thread.id,
            title: thread.title,
            createdAt: thread.createdAt,
            updatedAt: thread.updatedAt,
            provider: thread.provider,
            providerId: thread.providerId || '',
            model: thread.model,
            thinkingLevel: thread.thinkingLevel,
            webSearchEnabled: thread.webSearchEnabled,
            contextSummary: thread.contextSummary,
            systemPrompt: thread.systemPrompt || '',
            presetId: thread.presetId || '',
            pinned: !!thread.pinned,
            sourceMeta: thread.sourceMeta || null,
            contextSnapshot: thread.contextSnapshot || '',
            messages: old.messages,
          };
        }
      }

      return {
        id: thread.id,
        title: thread.title,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        provider: thread.provider,
        providerId: thread.providerId || '',
        model: thread.model,
        thinkingLevel: thread.thinkingLevel,
        webSearchEnabled: thread.webSearchEnabled,
        contextSummary: thread.contextSummary,
        systemPrompt: thread.systemPrompt || '',
        presetId: thread.presetId || '',
        pinned: !!thread.pinned,
        sourceMeta: thread.sourceMeta || null,
        contextSnapshot: thread.contextSnapshot || '',
        messages,
      };
    }

    // Fallback: read old chat-sessions/<id>.json
    const old = readOldSession(userDataDir, id);
    if (old) {
      return {
        id: old.id,
        title: old.title || '',
        createdAt: old.createdAt || Date.now(),
        updatedAt: old.updatedAt || Date.now(),
        provider: old.provider || 'claude',
        providerId: old.providerId || '',
        model: old.model || '',
        thinkingLevel: old.thinkingLevel || 'off',
        webSearchEnabled: !!old.webSearchEnabled,
        contextSummary: old.contextSummary || '',
        systemPrompt: old.systemPrompt || '',
        presetId: old.presetId || '',
        pinned: !!old.pinned,
        messages: Array.isArray(old.messages) ? old.messages : [],
      };
    }

    return null;
  });

  // ── SAVE ───────────────────────────────────────────────────────────────

  ipcMain.handle(CORE_CHANNELS.CHAT_SAVE_SESSION, async (_, { id, data }) => {
    if (!id || !validateThreadId(id)) {
      console.warn('[chatPersistence] CHAT_SAVE_SESSION rejected invalid id:', id);
      return false;
    }

    const db = await getDb();

    // Write metadata to SQLite
    const metaResult = upsertChatThread(db, {
      id,
      title: data.title || '',
      createdAt: data.createdAt || Date.now(),
      updatedAt: data.updatedAt || Date.now(),
      provider: data.provider || 'claude',
      providerId: data.providerId || '',
      model: data.model || '',
      thinkingLevel: data.thinkingLevel || 'off',
      webSearchEnabled: !!data.webSearchEnabled,
      contextSummary: data.contextSummary || '',
      systemPrompt: data.systemPrompt || '',
      presetId: data.presetId || '',
      pinned: !!data.pinned,
      sourceMeta: data.sourceMeta && typeof data.sourceMeta === 'object' ? data.sourceMeta : null,
      contextSnapshot: data.contextSnapshot || '',
    });
    if (!metaResult.ok) {
      console.error('[chatPersistence] upsertChatThread failed:', metaResult.error);
      return false;
    }

    // Write message bodies to JSONL file.
    // If the filesystem write fails, remove the SQLite metadata row so
    // the session doesn't end up in a half-saved state (metadata, no messages).
    try {
      writeMessages(userDataDir, id, data.messages || []);
    } catch (e) {
      console.error('[chatPersistence] writeMessages failed — rolling back metadata:', e.message);
      deleteChatThread(db, id);
      return false;
    }

    // Persist sql.js in-memory DB to disk
    await persistDb();

    return true;
  });

  // ── DELETE ─────────────────────────────────────────────────────────────

  ipcMain.handle(CORE_CHANNELS.CHAT_DELETE_SESSION, async (_, id) => {
    if (!id || !validateThreadId(id)) {
      console.warn('[chatPersistence] CHAT_DELETE_SESSION rejected invalid id:', id);
      return false;
    }

    const db = await getDb();

    // Remove from SQLite
    const deleteResult = deleteChatThread(db, id);
    if (!deleteResult.ok) {
      console.error('[chatPersistence] deleteChatThread failed:', deleteResult.error);
      return false;
    }

    // Remove message files (non-fatal on errors)
    try {
      deleteThreadDir(userDataDir, id);
    } catch (e) {
      console.error('[chatPersistence] deleteThreadDir error:', e.message);
    }

    // Clean up old chat-sessions file + update old index.json during transition
    try {
      const oldFile = path.join(userDataDir, 'chat-sessions', `${id}.json`);
      if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);

      const indexFile = path.join(userDataDir, 'chat-sessions', 'index.json');
      if (fs.existsSync(indexFile)) {
        const oldIndex = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        if (oldIndex && Array.isArray(oldIndex.sessions)) {
          oldIndex.sessions = oldIndex.sessions.filter(s => s.id !== id);
          fs.writeFileSync(indexFile, JSON.stringify(oldIndex, null, 2), 'utf8');
        }
      }
    } catch (e) {
      console.error('[chatPersistence] old-index cleanup error:', e.message);
    }

    await persistDb();
    return true;
  });

  // ── GENERATE TITLE ─────────────────────────────────────────────────────

  ipcMain.handle(CORE_CHANNELS.CHAT_GENERATE_TITLE, async (_, payload = {}) => {
    const { messages, providerId, provider, model } = payload || {};
    const firstUser = Array.isArray(messages) ? messages.find(m => m?.role === 'user') : null;
    const firstAssistant = Array.isArray(messages) ? messages.find(m => m?.role === 'assistant') : null;
    const userText = extractTextFromMessageContent(firstUser?.content);
    const assistantText = extractTextFromMessageContent(firstAssistant?.content);
    const fallback = (userText || (typeof lt === 'function' ? lt('claude.sessionTitle') : 'New Chat')).slice(0, 30);

    if (!userText) return fallback;

    try {
      const db = await getDb();
      const runtime = resolveChatChannelRuntime(db, { providerId, provider, model });
      if (!runtime || !runtime.apiKey) return fallback;

      const excerpt = [
        `User: ${userText.slice(0, 400)}`,
        assistantText ? `Assistant: ${assistantText.slice(0, 400)}` : '',
      ].filter(Boolean).join('\n');

      const res = await streamDirectChat({
        protocol: runtime.protocol,
        baseUrl: runtime.baseUrl,
        apiKey: runtime.apiKey,
        model: model || runtime.model,
        effort: 'off',
        systemPrompt: 'Generate a concise, descriptive chat title (at most 14 Chinese characters or 6 English words) in the same language as the user message. Output ONLY the title text without quotes, markdown, or trailing punctuation.',
        messages: [{ role: 'user', content: excerpt }],
        maxTokens: 64,
        idleTimeoutMs: 12_000,
      });

      return sanitizeGeneratedTitle(res?.text, fallback);
    } catch (_) {
      // Silent fallback to first-message truncation so title generation never blocks UX
      return fallback;
    }
  });
}

module.exports = { registerChatPersistenceIpc };
