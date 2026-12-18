// Electron 主进程轻量级 i18n —— 仅 ~30 条系统消息
let _locale = 'zh'

const MSG = {
  zh: {
    'claude.slow': 'Claude 响应较慢（可能在加载上下文或等待网络），请稍候…',
    'codex.slow': 'Codex 响应较慢，请稍候…',
    'codex.timeout': 'Codex 执行超时（10 分钟无响应），已自动中断。请重试。',
    // CodeBuddy 专属消息（只走 codebuddy 新分支，既有 key 的文案与取值不变）
    // 品牌措辞：MindCraft 里的 agent / 会话叫 WorkBuddy；官方命令行工具本体仍叫 CodeBuddy CLI
    'codebuddy.timeout': 'WorkBuddy 执行超时（10 分钟无响应），已自动中断。请重试。',
    'codebuddy.noResult': 'CodeBuddy CLI 已退出但没有返回结果事件（本轮没有收到回复）。请重试；若持续出现，请检查 CodeBuddy CLI 版本。',
    'codebuddy.resumeFailedHint': '（本轮为续聊 WorkBuddy 会话 …{session}；若该会话已在 WorkBuddy 侧被清理，请新建会话后继续。）',
    'codebuddy.resumeMismatchNotice': 'WorkBuddy 没有按原会话 …{old} 续聊，而是返回了新会话 …{new}：本轮回答可能不包含之前的上下文。若原会话已不在 WorkBuddy 侧，之后的消息将继续在这个新会话中进行。',
    // 发送前检查失败的原因（上线前审查 D6：随 AGENT_QUERY 的 accepted:false 回执带给渲染端 / 编排器）
    'codebuddy.cliNotFound': '未找到 CodeBuddy CLI，请先安装 CodeBuddy CLI，或在设置中手动指定可执行文件路径。',
    'codebuddy.apiKeyMissing': 'API Key 使用方式下，当前 WorkBuddy 渠道没有 API Key，请先填写后再发送。',
    'codebuddy.noActiveChannel': '没有启用中的 WorkBuddy 渠道，请先在设置里启用或添加一条渠道。',
    'codebuddy.cliIncompatible': 'CodeBuddy CLI v{version} 与本应用不兼容：缺少参数 {missing}。请更新 CodeBuddy CLI 后重试。',
    'codebuddy.cliIncompatibleNoVersion': 'CodeBuddy CLI 与本应用不兼容（未能识别版本号）：缺少参数 {missing}。请更新 CodeBuddy CLI 后重试。',
    // 编排派发被发送前检查拦下时，补在目标会话里的可见提示
    'codebuddy.orchLaunchFailed': '这条来自指挥会话的指令没有被执行：{reason}',
    // 编排附件没带上时，留在目标会话里的可见提示（上线前审查 E4）
    'codebuddy.imageSkipped': '这张图片没有随指令一起发送：{name}（{reason}）',
    'codebuddy.imageSkippedTooLarge': '超过单图 {limitMb} MB 上限',
    'codebuddy.imageSkippedUnreadable': '文件读取失败',
    // 设置页「检查更新」请求超时（上线前审查 E3）
    'codebuddy.versionCheckTimeout': '请求超时，请检查网络后重试',
    'antigravity.cliNotFound': '未找到 Antigravity CLI（agy），请先安装或在设置中指定可执行文件路径。',
    'antigravity.endpointUnavailable': 'Antigravity 服务端点不可达，请检查端点地址、网络或系统代理配置。',
    'antigravity.apiKeyMissing': '未配置 Antigravity Gemini 协议 API Key。',
    'antigravity.noActiveChannel': '没有启用中的 Antigravity 渠道，请先在设置里启用或添加一条渠道。',
    'antigravity.oauthRequired': 'Antigravity 请求账号授权，已终止进程并暂停该配置的重试。',
    'antigravity.invalidSelection': '当前 ACP 会话不支持所选模型、思考档位或运行模式。',
    'antigravity.sessionNotFound': '未找到要恢复的 Antigravity 会话，未自动创建替代会话。',
    'antigravity.versionCheckTimeout': 'Antigravity 版本检查超时，请检查网络后重试',
    'antigravity.activeRunsInstall': '请先停止正在运行的 Antigravity 会话，再安装或更新 CLI。',
    'antigravity.deleteFailed': '删除 Antigravity 官方会话失败，请确认会话已停止且 CLI 可用后重试。',
    'plan.rejected': '用户拒绝了计划',
    'perm.denied': '用户拒绝了本次工具权限请求',
    'perm.readonly': '当前权限策略为只读模式，已拒绝写入或执行类工具。',
    'maxSteps': '本轮对话已达到最大执行步数，已自动结束。请发送新消息继续对话（上下文将自动延续）。',
    'noCodex': '未检测到 Codex，请执行: npm install -g @openai/codex',
    'noApiKey': '未配置 API Key 或 Base URL',
    'codex.ended': 'Codex 会话异常结束：未收到完成事件，请重试。',
    'codex.error': 'Codex 异常：{error}',
    'compacting': '正在进行上下文压缩...',
    'aborted': '已中断',
    'dialog.selectExe': '选择 Claude Code 可执行文件',
    'dialog.selectFolder': '选择文件夹',
    'install.perm': '权限不足，请以管理员身份运行终端或使用 cmd 右键以管理员身份运行"',
    'install.noNpm': '未检测到 npm，请先安装 Node.js（https://nodejs.org）',
    'install.netErr': '网络连接失败，请检查网络或设置 npm 代理（npm config set proxy）',
    'install.disk': '磁盘空间不足，请清理后重试',
    'install.locked': '文件被占用，请关闭其他使用 Claude 的程序后重试',
    'install.inProgress': '正在安装中，请稍后重试',
    'skill.notFound': '未找到 skill: {name}',
    'skill.noSource': '该 skill 无安装源',
    'skill.noGit': '未检测到 git，请先安装 git 后再安装 Skill',
    'skill.noSourceDir': '源目录不存在: {path}',
    'skill.noSourceUrl': '该 skill 无安装源（GitHub URL）',
    'skill.mirrorFail': '镜像和直连均失败。\n镜像 ({mirror})…\n直连: {direct}',
    'skill.cloneFail': '镜像 clone 失败，回退直连',

    'api.invalidKey': 'API Key 无效，请检查是否填写正确',
    'api.quotaExceeded': '额度不足或请求过于频繁，请检查账号额度/限流配置',
    'api.unsupportedModel': '当前 Base URL 不支持所选模型，请更换模型或渠道',
    'api.serverUnavailable': '服务端暂时不可用，请稍后重试',
    'api.verifyFailed': '验证失败，请检查 Base URL、网络代理与模型配置',
    'api.noKey': '未配置 API Key（请在设置中配置 {provider} Provider）',

    'search.failed': '搜索失败',
    'send.failed': '发送失败：{error}',
    'claude.notInstalled': '未检测到系统安装的 Claude Code，请先执行安装',
    'claude.notInstalledHint': '请使用顶部"设置"按钮打开设置面板，点击"一键安装 Claude Code"',
    'claude.parseFailed': '解析失败',
    'claude.networkError': '网络错误',
    'claude.queryFailed': '查询失败',
    'claude.sessionTitle': '新对话',
    'claude.kimiServerMcpHistory': '已定位：当前 Kimi 渠道不接受旧 GLM 会话中的服务端 MCP 历史块（mcp_tool_use / mcp_tool_result），因此恢复会话时返回 400。请新建 Kimi 会话并携带任务交接摘要继续；原会话未被修改，可切回兼容渠道后继续。',
  },
  en: {
    'claude.slow': 'Claude is responding slowly (loading context or waiting for network), please wait…',
    'codex.slow': 'Codex is responding slowly, please wait…',
    'codex.timeout': 'Codex execution timed out (10 min no response), automatically aborted. Please retry.',
    // CodeBuddy-only messages (codebuddy branch only; existing keys are untouched)
    'codebuddy.timeout': 'WorkBuddy execution timed out (10 min no response), automatically aborted. Please retry.',
    'codebuddy.noResult': 'CodeBuddy CLI exited without a result event (no reply was received for this turn). Please retry; if this keeps happening, check the CodeBuddy CLI version.',
    'codebuddy.resumeFailedHint': ' (This turn was resuming WorkBuddy session …{session}. If that session no longer exists on the WorkBuddy side, start a new chat.)',
    'codebuddy.resumeMismatchNotice': 'WorkBuddy did not resume session …{old} and answered in a new session …{new} instead: this reply may not include the earlier context. If the original session is gone from the WorkBuddy side, later messages will continue in the new session.',
    // Pre-launch check failures (review D6: carried by the AGENT_QUERY accepted:false reply to the renderer / orchestrator)
    'codebuddy.cliNotFound': 'CodeBuddy CLI was not found. Install the CodeBuddy CLI, or set the executable path manually in Settings.',
    'codebuddy.apiKeyMissing': 'The active WorkBuddy channel has no API Key in API Key mode. Enter a key before sending.',
    'codebuddy.noActiveChannel': 'No WorkBuddy channel is in use. Enable or add a channel in Settings first.',
    'codebuddy.cliIncompatible': 'CodeBuddy CLI v{version} is not compatible with this app: missing option(s) {missing}. Please update the CodeBuddy CLI and retry.',
    'codebuddy.cliIncompatibleNoVersion': 'CodeBuddy CLI is not compatible with this app (version not recognized): missing option(s) {missing}. Please update the CodeBuddy CLI and retry.',
    // Visible note left in the target chat when a dispatched instruction is stopped by a pre-launch check
    'codebuddy.orchLaunchFailed': 'This instruction from the commander chat was not run: {reason}',
    // Visible note left in the target chat when an attached image is not sent (review E4)
    'codebuddy.imageSkipped': 'This image was not sent with the instruction: {name} ({reason})',
    'codebuddy.imageSkippedTooLarge': 'larger than the {limitMb} MB per-image limit',
    'codebuddy.imageSkippedUnreadable': 'the file could not be read',
    // Settings "check for updates" request timed out (review E3)
    'codebuddy.versionCheckTimeout': 'The request timed out. Check your network connection and retry',
    'antigravity.cliNotFound': 'Antigravity CLI (agy) was not found. Install it or set the executable path in Settings.',
    'antigravity.endpointUnavailable': 'The Antigravity service endpoint is unreachable. Check the endpoint URL, network, or system proxy settings.',
    'antigravity.apiKeyMissing': 'No Antigravity Gemini-protocol API key is configured.',
    'antigravity.noActiveChannel': 'No Antigravity channel is in use. Enable or add a channel in Settings first.',
    'antigravity.oauthRequired': 'Antigravity requested account authorization. The process was stopped and this configuration will not be retried.',
    'antigravity.invalidSelection': 'The current ACP session does not offer the selected model, thinking level, or run mode.',
    'antigravity.sessionNotFound': 'The Antigravity session to resume was not found. No replacement session was created automatically.',
    'antigravity.versionCheckTimeout': 'The Antigravity version check timed out. Check your network and retry',
    'antigravity.activeRunsInstall': 'Stop active Antigravity sessions before installing or updating the CLI.',
    'antigravity.deleteFailed': 'Failed to delete the official Antigravity session. Stop the session, verify the CLI, and retry.',
    'plan.rejected': 'User rejected the plan',
    'perm.denied': 'User denied this tool permission request',
    'perm.readonly': 'Current permission policy is read-only. Write or execute tools are denied.',
    'maxSteps': 'This turn reached max execution steps and was ended. Send a new message to continue (context preserved).',
    'noCodex': 'Codex not detected. Run: npm install -g @openai/codex',
    'noApiKey': 'API Key or Base URL not configured',
    'codex.ended': 'Codex session ended abnormally: no completion event received. Please retry.',
    'codex.error': 'Codex error: {error}',
    'compacting': 'Compacting context…',
    'aborted': 'Aborted',
    'dialog.selectExe': 'Select Claude Code Executable',
    'dialog.selectFolder': 'Select Folder',
    'install.perm': 'Permission denied. Run terminal as administrator or use cmd right-click "Run as administrator"',
    'install.noNpm': 'npm not detected. Please install Node.js first (https://nodejs.org)',
    'install.netErr': 'Network connection failed. Check network or set npm proxy (npm config set proxy)',
    'install.disk': 'Insufficient disk space, clean up and retry',
    'install.locked': 'File is locked. Close other programs using Claude and retry',
    'install.inProgress': 'Installation already in progress, please wait',
    'skill.notFound': 'Skill not found: {name}',
    'skill.noSource': 'This skill has no installation source',
    'skill.noGit': 'git not detected. Please install git before installing skills',
    'skill.noSourceDir': 'Source directory does not exist: {path}',
    'skill.noSourceUrl': 'This skill has no installation source (GitHub URL)',
    'skill.mirrorFail': 'Both mirror and direct connection failed.\nMirror ({mirror})…\nDirect: {direct}',
    'skill.cloneFail': 'Mirror clone failed, falling back to direct connection',

    'api.invalidKey': 'Invalid API Key. Please check and try again',
    'api.quotaExceeded': 'Quota exceeded or rate limited. Check your account balance/rate limits',
    'api.unsupportedModel': 'Current Base URL does not support this model. Switch model or provider',
    'api.serverUnavailable': 'Server temporarily unavailable. Please try again later',
    'api.verifyFailed': 'Verification failed. Check Base URL, network proxy, and model config',
    'api.noKey': 'API Key not configured (please set up {provider} Provider in settings)',

    'search.failed': 'Search failed',
    'send.failed': 'Send failed: {error}',
    'claude.notInstalled': 'Claude Code not detected. Please install it first',
    'claude.notInstalledHint': 'Open Settings panel via the top "Settings" button and click "One-Click Install Claude Code"',
    'claude.parseFailed': 'Parse failed',
    'claude.networkError': 'Network error',
    'claude.queryFailed': 'Query failed',
    'claude.sessionTitle': 'New Chat',
    'claude.kimiServerMcpHistory': 'Cause identified: this Kimi endpoint rejects server-side MCP history blocks (mcp_tool_use / mcp_tool_result) left by the previous GLM session, so resuming returns 400. Start a new Kimi chat with a task handoff summary. The original transcript is unchanged and can be resumed with a compatible provider.',
  },
}

function setLocale(loc) {
  if (loc === 'zh' || loc === 'en') _locale = loc
}
function getLocale() { return _locale }

function t(key, params) {
  let msg = MSG[_locale]?.[key] || MSG.zh[key] || key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      msg = msg.replace(`{${k}}`, v)
    }
  }
  return msg
}

module.exports = { setLocale, getLocale, t }
