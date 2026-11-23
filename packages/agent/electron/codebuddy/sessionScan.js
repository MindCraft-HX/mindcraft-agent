'use strict';

/**
 * CodeBuddy 会话发现（叶子模块，无 Electron 依赖，可单测）。
 *
 * transcript 位置（P0 实测，A.3 第 9 条）：
 *   ~/.codebuddy/projects/<cwd 连字符映射>/<sessionId>.jsonl
 * P1 只做发现（枚举 + mtime/size + 排序限量）；transcript 为 Responses
 * 风格（message/reasoning/function_call/...），historyReader P2 独立实现。
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

function getCodebuddyProjectsDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.codebuddy', 'projects');
}

function scanCodebuddySessions({ homeDir = os.homedir(), limit = 200 } = {}) {
  const root = getCodebuddyProjectsDir(homeDir);
  if (!fs.existsSync(root)) return { projectsDir: root, sessions: [] };
  const sessions = [];
  let projectDirs;
  try { projectDirs = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return { projectsDir: root, sessions: [] }; }
  for (const dir of projectDirs) {
    if (!dir.isDirectory()) continue;
    const dirPath = path.join(root, dir.name);
    let files;
    try { files = fs.readdirSync(dirPath, { withFileTypes: true }); } catch (_) { continue; }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
      const filePath = path.join(dirPath, file.name);
      try {
        const stat = fs.statSync(filePath);
        sessions.push({
          cliSessionId: file.name.replace(/\.jsonl$/, ''),
          projectDir: dir.name,
          filePath,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
        });
      } catch (_) {}
    }
  }
  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { projectsDir: root, sessions: sessions.slice(0, Math.max(0, limit)) };
}

/**
 * 组装前端可消费的会话 summary（P2 批次 B：面板侧栏扫描恢复）。
 *
 * 每个会话读 titleMaxLines 行 transcript 提取：
 * - cwd：transcript 行自带的 cwd 字段（session-meta / message 行均有）
 * - title：首条 user 消息文本（与 GET_SESSION_TITLE 同规则，80 字符截断）
 *
 * readHistorySync 由调用方注入（readCodebuddyHistorySync），保持本模块
 * 无 historyReader 依赖、可独立单测。
 *
 * @returns {Array<{ chatKey: string, cliSessionId: string, filePath: string,
 *   cwd: string, title: string, updatedAt: number, size: number }>}
 */
function buildCodebuddySessionSummaries({
  homeDir = os.homedir(),
  limit = 100,
  titleMaxLines = 200,
  readHistorySync,
} = {}) {
  if (typeof readHistorySync !== 'function') return [];
  const { sessions } = scanCodebuddySessions({ homeDir, limit });
  const summaries = [];
  for (const s of sessions) {
    try {
      const { events } = readHistorySync(s.filePath, { maxLines: titleMaxLines });
      const firstUser = events.find(e => e.type === 'user');
      const blocks = Array.isArray(firstUser?.message?.content) ? firstUser.message.content : [];
      const text = blocks.map(b => (typeof b?.text === 'string' ? b.text : '')).join(' ').replace(/\s+/g, ' ').trim();
      const title = text ? (text.length > 80 ? `${text.slice(0, 80)}…` : text) : '';
      summaries.push({
        chatKey: s.cliSessionId,
        cliSessionId: s.cliSessionId,
        filePath: s.filePath,
        cwd: pickRowCwd(s.filePath) || '',
        title,
        updatedAt: s.mtimeMs,
        size: s.size,
      });
    } catch (_) {}
  }
  return summaries;
}

/** 从 transcript 头部行提取 cwd（session-meta / message 行的 cwd 字段） */
function pickRowCwd(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n');
    for (const line of lines.slice(0, 20)) {
      const trimmed = String(line || '').trim();
      if (!trimmed) continue;
      try {
        const row = JSON.parse(trimmed);
        if (row && typeof row.cwd === 'string' && row.cwd) return row.cwd;
      } catch (_) {}
    }
  } catch (_) {}
  return '';
}

module.exports = {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
  buildCodebuddySessionSummaries,
};
