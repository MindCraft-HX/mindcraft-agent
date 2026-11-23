'use strict';

/**
 * CodeBuddy 会话发现（叶子模块，无 Electron 依赖，可单测）。
 *
 * transcript 位置（P0 实测，A.3 第 9 条）：
 *   ~/.codebuddy/projects/<cwd 连字符映射>/<sessionId>.jsonl
 * P1 只做发现（枚举 + mtime/size + 排序限量）；transcript 为 Responses
 * 风格（message/reasoning/function_call/...），historyReader P2 独立实现。
 *
 * 同级补全项 1（摘要扫描性能）：
 * - 标题/cwd 只读头部固定字节（不得整文件读入——SCAN_SESSIONS 与编排池
 *   解析都跑在主进程同步代码里，transcript 随使用无限增长，整读会冻结
 *   全部窗口）；首条 user 消息超出头部时标题降级为空
 * - 摘要缓存按 filePath + mtimeMs + size 失效，稳态不重复读盘；上限
 *   淘汰防删除会话后无限增长
 * - 给定 cwd 时先按映射目录名预筛再读文件（cwd → 目录名是确定性单射；
 *   目录不存在时回退全扫，行内 cwd 仍作精筛——映射有损，防 CLI 版本
 *   规则差异丢数据）
 * - UI（SCAN_SESSIONS）与编排（listCodebuddySessionsForOrchestration）
 *   共用 buildCodebuddySessionSummaries 同一入口
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

function getCodebuddyProjectsDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.codebuddy', 'projects');
}

// —— 头部读取（项 1a：只取标题/cwd 的读取不得整文件读）——

const HEAD_MAX_BYTES = 64 * 1024;

/** 只读文件头部固定字节（截断的最后一行 JSON 解析失败被跳过，无害） */
function readTranscriptHead(filePath, { maxBytes = HEAD_MAX_BYTES } = {}) {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const size = Math.min(maxBytes, 1024 * 1024);
      if (size <= 0) return '';
      const buffer = Buffer.alloc(size);
      let bytesRead = 0;
      while (bytesRead < size) {
        const n = fs.readSync(fd, buffer, bytesRead, size - bytesRead, bytesRead);
        if (n <= 0) break;
        bytesRead += n;
      }
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return '';
  }
}

function safeParseJson(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch (_) { return null; }
}

function clipSummaryTitle(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > 80 ? `${clean.slice(0, 80)}…` : clean;
}

/**
 * 头部文本 → { cwd, title }。
 * - cwd：头部行自带 cwd 字段（session-meta / message 行均有，头部必然覆盖）
 * - title：首条 user 消息文本（GET_SESSION_TITLE 同规则，80 字符截断）；
 *   超出头部时降级为空串
 */
function extractSummaryFromHeadText(headText) {
  const lines = String(headText || '').split('\n');
  let cwd = '';
  let title = '';
  for (let i = 0; i < lines.length && i < 200; i++) {
    const row = safeParseJson(lines[i]);
    if (!row || typeof row !== 'object') continue;
    if (!cwd && typeof row.cwd === 'string' && row.cwd) cwd = row.cwd;
    if (!title && row.type === 'message' && row.role === 'user') {
      const content = Array.isArray(row.content) ? row.content : [];
      const text = content.map(b => (typeof b?.text === 'string' ? b.text : '')).join(' ');
      title = clipSummaryTitle(text);
    }
    if (cwd && title) break;
  }
  return { cwd, title };
}

// —— 摘要缓存（项 1b：稳态不重复读盘；上限淘汰防无限增长）——

const SUMMARY_CACHE_LIMIT = 500;
const summaryCache = new Map(); // filePath -> { mtimeMs, size, cwd, title }

function clearCodebuddySummaryCacheForTest() {
  summaryCache.clear();
}

function cachedSummaryFor(filePath, mtimeMs, size) {
  const hit = summaryCache.get(filePath);
  if (!hit || hit.mtimeMs !== mtimeMs || hit.size !== size) return null;
  // LRU 触碰（Map 保持插入序）
  summaryCache.delete(filePath);
  summaryCache.set(filePath, hit);
  return hit;
}

function rememberSummary(filePath, mtimeMs, size, value) {
  summaryCache.delete(filePath);
  summaryCache.set(filePath, { mtimeMs, size, cwd: value.cwd || '', title: value.title || '' });
  while (summaryCache.size > SUMMARY_CACHE_LIMIT) {
    const oldestKey = summaryCache.keys().next().value;
    summaryCache.delete(oldestKey);
  }
}

/** 单文件头部摘要（缓存复用；GET_SESSION_TITLE 用） */
function readCodebuddySessionHeadSummary(filePath, { maxBytes = HEAD_MAX_BYTES, readHeadSync = readTranscriptHead } = {}) {
  try {
    const stat = fs.statSync(filePath);
    const cached = cachedSummaryFor(filePath, stat.mtimeMs, stat.size);
    if (cached) return { cwd: cached.cwd, title: cached.title };
    const extracted = extractSummaryFromHeadText(readHeadSync(filePath, { maxBytes }));
    rememberSummary(filePath, stat.mtimeMs, stat.size, extracted);
    return extracted;
  } catch (_) {
    return { cwd: '', title: '' };
  }
}

// —— cwd → 项目目录名映射（项 1c：目录预筛粗筛 + 行内 cwd 精筛）——

/**
 * 实测规则（~/.codebuddy/projects 真实目录名对照）：冒号删除、
 * 连续路径分隔符折叠为一个 '-'、盘符小写、其余字符保持原样。
 *   c:\Users\...\Temp\cb-p1-smoke-Yy3VVu → c-Users-...-Temp-cb-p1-smoke-Yy3VVu
 * 映射有损（路径中本来的 '-' 与分隔符同形，不可逆），但 cwd → 目录名
 * 方向是确定性单射，可作预筛；目录不存在时回退全扫。
 */
function mappedProjectDirName(cwd) {
  const raw = String(cwd || '').trim();
  if (!raw) return '';
  const noColon = raw.replace(/:/g, '');
  const mapped = noColon.replace(/[\\/]+/g, '-');
  // 盘符兜底小写（cwd 行通常已小写，防 CLI 版本差异）
  if (/^[A-Za-z]-/.test(mapped) && /^[A-Za-z]:/.test(raw)) {
    return mapped[0].toLowerCase() + mapped.slice(1);
  }
  return mapped;
}

function scanCodebuddySessions({ homeDir = os.homedir(), limit = 200, cwd = '' } = {}) {
  const root = getCodebuddyProjectsDir(homeDir);
  if (!fs.existsSync(root)) return { projectsDir: root, sessions: [] };
  let projectDirs;
  try { projectDirs = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return { projectsDir: root, sessions: [] }; }
  // 软预筛：映射目录存在时只扫它；不存在（规则差异/多 cwd 共目录）回退全扫
  const wantedDir = mappedProjectDirName(cwd);
  if (wantedDir) {
    const exists = projectDirs.some(d => d.isDirectory() && d.name === wantedDir);
    if (exists) projectDirs = projectDirs.filter(d => d.isDirectory() && d.name === wantedDir);
  }
  const sessions = [];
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
 * 同级补全项 1 重构：标题/cwd 只读 transcript 头部固定字节 + 摘要缓存
 * （filePath+mtimeMs+size 失效）+ 可选 cwd 目录预筛。UI（SCAN_SESSIONS）
 * 与编排（listCodebuddySessionsForOrchestration）共用本入口。
 *
 * readHeadSync 可注入（测试 spy 断言"第二次扫描不再读盘"/"尾部追加大块
 * 内容只读头部"）；默认真实 readTranscriptHead。
 *
 * @returns {Array<{ chatKey: string, cliSessionId: string, filePath: string,
 *   cwd: string, title: string, updatedAt: number, size: number }>}
 */
function buildCodebuddySessionSummaries({
  homeDir = os.homedir(),
  limit = 100,
  cwd = '',
  readHeadSync = readTranscriptHead,
} = {}) {
  if (typeof readHeadSync !== 'function') readHeadSync = readTranscriptHead;
  const { sessions } = scanCodebuddySessions({ homeDir, limit, cwd });
  const summaries = [];
  for (const s of sessions) {
    try {
      const cached = cachedSummaryFor(s.filePath, s.mtimeMs, s.size);
      let summary;
      if (cached) {
        summary = { cwd: cached.cwd, title: cached.title };
      } else {
        const head = readHeadSync(s.filePath, { maxBytes: HEAD_MAX_BYTES });
        const extracted = extractSummaryFromHeadText(typeof head === 'string' ? head : '');
        rememberSummary(s.filePath, s.mtimeMs, s.size, extracted);
        summary = extracted;
      }
      summaries.push({
        chatKey: s.cliSessionId,
        cliSessionId: s.cliSessionId,
        filePath: s.filePath,
        cwd: summary.cwd || '',
        title: summary.title || '',
        updatedAt: s.mtimeMs,
        size: s.size,
      });
    } catch (_) {}
  }
  return summaries;
}

/**
 * transcript 路径白名单（上线前审查 D5）：DELETE_SESSION 只允许删
 * ~/.codebuddy/projects/ 之内的 .jsonl——会话发现只认这个目录，别处的 .jsonl
 * 不是本应用的会话文件。
 * - 必须是绝对路径 + .jsonl 结尾
 * - 先取 realpath 再比较：projects 目录里的 junction / 符号链接指向别处时不算在内
 * - 分隔符归一；Windows 不区分大小写
 */
function isCodebuddyTranscriptPath(filePath, { homeDir = os.homedir(), platform = process.platform } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return false;
  if (!/\.jsonl$/i.test(filePath)) return false;
  const normalize = (target) => {
    let real = target;
    try { real = fs.realpathSync.native(target); } catch (_) { /* 不存在：按字面路径比较 */ }
    const resolved = path.resolve(real).replace(/\\/g, '/');
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const root = `${normalize(getCodebuddyProjectsDir(homeDir))}/`;
  const target = normalize(filePath);
  return target.startsWith(root) && target.length > root.length;
}

module.exports = {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
  isCodebuddyTranscriptPath,
  buildCodebuddySessionSummaries,
  readCodebuddySessionHeadSummary,
  HEAD_MAX_BYTES,
  SUMMARY_CACHE_LIMIT,
  clearCodebuddySummaryCacheForTest,
  _internal: {
    readTranscriptHead,
    extractSummaryFromHeadText,
    mappedProjectDirName,
    summaryCache,
  },
};
