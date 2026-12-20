'use strict';

/**
 * WorkBuddy CLI 的本地登录态与账号模型目录（只读，不启动 CLI、不发网络请求）。
 *
 * CLI v2.185.0 的事实（只读核对开发机目录，未输出凭据内容）：
 * - 登录后把账号能力目录写到 `~/.codebuddy/local_storage/entry_*.info`：≥2048 字节、
 *   内容是含 `userId` 的 JSON（数组首项 `{ userId, data, ts }`），`data.agents[0].models`
 *   是 CLI 可选的模型 id，`data.models[]` 是模型元数据（显示名、积分系数等）。
 * - 登录凭据本体在 `%LOCALAPPDATA%/CodeBuddyExtension/Data/Public/auth/<product auth id>.info`
 *   （其他平台按 Electron 扩展数据目录规则），官方 CLI 的产品 id 是 `Tencent-Cloud.coding-copilot`。
 *   CLI 的 `/logout` 会写 `<auth>.info.logged-out` 标记并移走凭据文件；重新登录会清掉标记。
 *
 * 因此登录态 = 本地有登录标志条目 AND 未处于已登出标记状态 AND 凭据文件存在（旧版本/无扩展目录时
 * 退回只看登录标志条目，保持兼容）。账号目录与登录标志来自同一个条目，读不到或结构不符时如实返回空清单，
 * 不回退到代码里的静态模型列表。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const LOGIN_ENTRY_MIN_BYTES = 2048;
const PRODUCT_AUTH_ID = 'Tencent-Cloud.coding-copilot';
const EXTENSION_DATA_DIR_NAME = 'CodeBuddyExtension';
const DEFAULT_ACCOUNT_MODEL_PREFERENCE = ['hy4flash-free'];

function codebuddyConfigDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.codebuddy');
}

function codebuddyLocalStorageDir(homeDir = os.homedir()) {
  return path.join(codebuddyConfigDir(homeDir), 'local_storage');
}

/** 扩展共享数据目录（Electron 扩展数据根），凭据文件位于 `<root>/Data/Public/auth/` 下。 */
function codebuddyExtensionDataRoot({ homeDir = os.homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') {
    return path.join(homeDir, 'AppData', 'Local', EXTENSION_DATA_DIR_NAME);
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', EXTENSION_DATA_DIR_NAME);
  }
  return path.join(homeDir, '.local', 'share', EXTENSION_DATA_DIR_NAME);
}

function codebuddyCredentialPaths({ homeDir = os.homedir(), platform = process.platform } = {}) {
  const authDir = path.join(codebuddyExtensionDataRoot({ homeDir, platform }), 'Data', 'Public', 'auth');
  const authFile = path.join(authDir, `${PRODUCT_AUTH_ID}.info`);
  return {
    authDir,
    authFile,
    logoutMarker: `${authFile}.logged-out`,
  };
}

function readEntryInfo(dir, entry, homeDir) {
  if (!entry.isFile() || !/^entry_.+\.info$/i.test(entry.name)) return null;
  const entryPath = path.join(dir, entry.name);
  try {
    const stat = fs.statSync(entryPath);
    if (stat.size < LOGIN_ENTRY_MIN_BYTES) return null;
    const raw = fs.readFileSync(entryPath, 'utf8');
    if (!raw.includes('userId')) return null;
    const digest = crypto.createHash('sha1').update(raw).digest('hex');
    return {
      name: entry.name,
      path: entryPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      digest,
      raw,
      homeDir,
    };
  } catch (_) {
    return null;
  }
}

/**
 * 登录标志条目：local_storage 下 ≥2048 字节且内容含 userId 的 entry_*.info。
 * 返回按名称排序的元数据；raw 仅在主进程内部用于解析目录，不进入 IPC。
 */
function listLoginStorageEntries(homeDir = os.homedir()) {
  const out = [];
  try {
    const dir = codebuddyLocalStorageDir(homeDir);
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const info = readEntryInfo(dir, entry, homeDir);
      if (info) out.push(info);
    }
  } catch (_) {}
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** 登录标志条目的内容指纹（文件名/大小/mtime/摘要），不暴露条目内容。 */
function readLoginStorageFingerprint(homeDir = os.homedir()) {
  const entries = listLoginStorageEntries(homeDir);
  if (!entries.length) return '';
  const parts = entries.map(item => `${item.name}:${item.size}:${Math.floor(item.mtimeMs)}:${item.digest}`);
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex');
}

/**
 * 登录完成信号指纹：同时覆盖 local_storage 登录标志条目与扩展凭据落盘状态。
 *
 * 真实登录产物核对（只读，2026-12-20）：CLI 启动/同步阶段会重写 local_storage 条目，
 * 但扫码登录完成时只新增/替换扩展凭据文件并清除 `.logged-out` 标记——单看
 * local_storage 指纹会漏掉完成信号。这里把凭据文件的存在性 / mtime / size 元数据
 * 与登出标记状态（全部哈希，不读取、不输出凭据内容）一并纳入指纹。
 */
function readLoginStateFingerprint({
  homeDir = os.homedir(),
  platform = process.platform,
} = {}) {
  const storageFingerprint = readLoginStorageFingerprint(homeDir);
  const credential = inspectCredential({ homeDir, platform });
  let authFileMeta = '';
  if (credential.authFileExists) {
    try {
      const stat = fs.statSync(credential.authFile);
      authFileMeta = `${Math.floor(stat.mtimeMs)}:${stat.size}`;
    } catch (_) {
      authFileMeta = 'stat-failed';
    }
  }
  const parts = [
    storageFingerprint,
    credential.authFileExists ? 'file=1' : 'file=0',
    credential.loggedOut ? 'logged-out=1' : 'logged-out=0',
    credential.authDirExists ? 'dir=1' : 'dir=0',
    authFileMeta,
  ];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex');
}

function checkLoginStorage(homeDir = os.homedir()) {
  return listLoginStorageEntries(homeDir).length > 0;
}

function parseJsonEntry(raw) {
  try {
    let value = JSON.parse(raw);
    // 兼容将来可能出现的双重编码字符串
    let guard = 0;
    while (typeof value === 'string' && guard < 2) {
      value = JSON.parse(value);
      guard += 1;
    }
    return value;
  } catch (_) {
    return null;
  }
}

function pickLoginRecord(parsed) {
  if (!parsed) return null;
  if (Array.isArray(parsed)) {
    const objects = parsed.filter(item => item && typeof item === 'object');
    return objects.find(item => item.userId || item.user_id || item.data)
      || objects[0]
      || null;
  }
  if (typeof parsed === 'object') {
    if (parsed.data && typeof parsed.data === 'object' && (parsed.userId || parsed.user_id)) return parsed;
    if (parsed.userId || parsed.user_id) return parsed;
    // 某些版本可能直接存 data 的形状
    if (Array.isArray(parsed.agents) || Array.isArray(parsed.models)) return { data: parsed };
  }
  return null;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/** 从记录中尽量读取可展示的账号名；拿不到返回空串（渲染端显示明确的“已登录”状态）。 */
function extractAccountName(record, data) {
  const candidates = [
    record?.nickname,
    record?.userName,
    record?.userNickname,
    record?.nickName,
    record?.accountName,
    record?.email,
    record?.name,
    data?.nickname,
    data?.userName,
    data?.userNickname,
    data?.accountName,
    data?.email,
    data?.user?.nickname,
    data?.user?.userName,
    data?.user?.email,
    data?.account?.nickname,
    data?.account?.userName,
    data?.account?.email,
    data?.userInfo?.userName,
    data?.userInfo?.nickname,
    data?.userInfo?.email,
  ];
  for (const candidate of candidates) {
    const text = nonEmptyString(candidate);
    if (text) return text;
  }
  return '';
}

function extractUserId(record, data) {
  return nonEmptyString(record?.userId)
    || nonEmptyString(record?.user_id)
    || nonEmptyString(data?.userId)
    || nonEmptyString(data?.user_id)
    || nonEmptyString(data?.user?.userId)
    || nonEmptyString(data?.account?.uid)
    || nonEmptyString(data?.account?.userId)
    || '';
}

function maskAccountId(userId) {
  const id = nonEmptyString(userId);
  if (!id) return '';
  if (id.length <= 4) return '••••';
  return `••••${id.slice(-4)}`;
}

function extractModelIds(data) {
  const agents = Array.isArray(data?.agents) ? data.agents : [];
  const preferred = agents.find(agent => agent && agent.name === 'cli' && Array.isArray(agent.models))
    || agents.find(agent => agent && Array.isArray(agent.models));
  if (!preferred) return [];
  const ids = [];
  for (const raw of preferred.models) {
    const id = nonEmptyString(typeof raw === 'string' ? raw : raw?.id ?? raw?.modelId ?? raw?.value);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function extractModelDetails(data) {
  const rawModels = Array.isArray(data?.models) ? data.models : [];
  const details = [];
  const seen = new Set();
  for (const model of rawModels) {
    if (!model || typeof model !== 'object') continue;
    const id = nonEmptyString(model.id ?? model.modelId ?? model.model);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const credits = nonEmptyString(model.credits);
    const numericCredits = (() => {
      const match = credits.match(/x?\s*([0-9]+(?:\.[0-9]+)?)/i);
      return match ? Number(match[1]) : null;
    })();
    details.push({
      id,
      name: nonEmptyString(model.name) || id,
      credits,
      free: numericCredits === 0 || /(?:免费|free)/i.test(credits),
      reasoning: model.reasoning && typeof model.reasoning === 'object'
        ? {
          defaultEffort: nonEmptyString(model.reasoning.defaultEffort),
          supportedEfforts: Array.isArray(model.reasoning.supportedEfforts)
            ? model.reasoning.supportedEfforts.map(item => nonEmptyString(item)).filter(Boolean)
            : [],
        }
        : null,
    });
  }
  return details;
}

/** 从登录标志条目解析账号目录；找不到目录时返回空模型清单，不编造。 */
function parseAccountCatalog(homeDir = os.homedir()) {
  const entries = listLoginStorageEntries(homeDir);
  if (!entries.length) {
    return { hasStorage: false, accountName: '', userId: '', modelIds: [], modelDetails: [], updatedAt: 0 };
  }
  // 优先解析带账号目录的条目（agents/models），否则取第一条登录标志
  let chosen = null;
  let record = null;
  let data = null;
  for (const entry of entries) {
    const parsed = parseJsonEntry(entry.raw);
    const candidate = pickLoginRecord(parsed);
    if (!candidate) continue;
    const candidateData = candidate.data && typeof candidate.data === 'object' ? candidate.data : candidate;
    if (!chosen) {
      chosen = entry;
      record = candidate;
      data = candidateData;
    }
    if (Array.isArray(candidateData?.agents) && candidateData.agents.some(agent => Array.isArray(agent?.models))) {
      chosen = entry;
      record = candidate;
      data = candidateData;
      break;
    }
  }
  const safeData = data && typeof data === 'object' ? data : {};
  const modelIds = extractModelIds(safeData);
  const modelDetails = extractModelDetails(safeData);
  const updatedAt = Number.isFinite(Number(record?.ts)) ? Number(record.ts)
    : (Number.isFinite(Number(safeData.ts)) ? Number(safeData.ts) : Math.floor(chosen?.mtimeMs || 0));
  return {
    hasStorage: true,
    accountName: extractAccountName(record, safeData),
    userId: extractUserId(record, safeData),
    modelIds,
    modelDetails,
    updatedAt,
  };
}

function inspectCredential({ homeDir = os.homedir(), platform = process.platform } = {}) {
  const paths = codebuddyCredentialPaths({ homeDir, platform });
  let authDirExists = false;
  let authFileExists = false;
  let loggedOut = false;
  try { authDirExists = fs.existsSync(paths.authDir); } catch (_) {}
  try { authFileExists = fs.existsSync(paths.authFile); } catch (_) {}
  try { loggedOut = fs.existsSync(paths.logoutMarker); } catch (_) {}
  return { ...paths, authDirExists, authFileExists, loggedOut };
}

/**
 * 只读登录态 + 目录快照。
 * - hasStorage：登录标志条目存在
 * - credential：凭据文件与登出标记
 * - loggedIn：hasStorage && !loggedOut && (authFileExists || !authDirExists)
 *   （有扩展凭据目录时必须看到有效凭据文件；没有该目录的旧版/其他形态退回只看登录标志）
 */
function readCodebuddyLoginState({
  homeDir = os.homedir(),
  platform = process.platform,
} = {}) {
  const catalog = parseAccountCatalog(homeDir);
  const credential = inspectCredential({ homeDir, platform });
  const hasStorage = catalog.hasStorage;
  const credentialActive = credential.authFileExists || !credential.authDirExists;
  const loggedIn = Boolean(hasStorage && !credential.loggedOut && credentialActive);
  const modelIds = Array.isArray(catalog.modelIds) ? catalog.modelIds : [];
  const defaultModel = DEFAULT_ACCOUNT_MODEL_PREFERENCE.find(id => modelIds.includes(id)) || modelIds[0] || '';
  return {
    loggedIn,
    hasStorage,
    credentialStatus: credential.loggedOut
      ? 'logged_out'
      : (credential.authFileExists ? 'active' : (credential.authDirExists ? 'missing' : 'absent_dir')),
    credential,
    accountName: catalog.accountName,
    // 完整展示用户自己的账号标识：CLI 本地目录只提供 userId，不再默认截断（需要隐藏可由界面/用户自行处理截图）
    accountId: catalog.userId,
    hasAccountId: Boolean(catalog.userId),
    modelIds,
    defaultModel,
    modelDetails: catalog.modelDetails,
    modelsUpdatedAt: catalog.updatedAt,
    freeModelIds: catalog.modelDetails.filter(model => model.free).map(model => model.id),
  };
}

/** 给渲染端的账号信息（不含原始凭据 / 原始账号 ID）。 */
function publicAccountInfo(state = {}) {
  return {
    name: nonEmptyString(state.accountName),
    id: nonEmptyString(state.accountId),
  };
}

module.exports = {
  LOGIN_ENTRY_MIN_BYTES,
  PRODUCT_AUTH_ID,
  DEFAULT_ACCOUNT_MODEL_PREFERENCE,
  codebuddyConfigDir,
  codebuddyLocalStorageDir,
  codebuddyExtensionDataRoot,
  codebuddyCredentialPaths,
  listLoginStorageEntries,
  readLoginStorageFingerprint,
  readLoginStateFingerprint,
  checkLoginStorage,
  parseAccountCatalog,
  inspectCredential,
  readCodebuddyLoginState,
  publicAccountInfo,
  maskAccountId,
};
