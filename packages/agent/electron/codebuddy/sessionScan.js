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

module.exports = {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
};
