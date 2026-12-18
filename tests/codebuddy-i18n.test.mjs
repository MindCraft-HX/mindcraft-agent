import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * WorkBuddy（原 CodeBuddy）面板的文案核对（上线前审查 D11 / P3-10 的回归测试）。
 *
 * 1. 面板源码里出现的每个 i18n key 在 zh-CN / en 两份文案里都存在且非空
 * 2. 面板不得借用其它 agent 的品牌文案（"Codex 安装成功" / "手动输入 claude 路径" /
 *    "CodeX 正在自动压缩上下文" 这类 key 存在但指向别的产品的文案）
 * 3. 不再出现写死的中文兜底文案（'执行异常'）
 * 4. 品牌更名（2026-12-15）：用户可见名称 CodeBuddy → WorkBuddy，图标换成 WorkBuddy 官方 logo。
 *    官方 CLI 没有改名，所以 agent / 会话 / 渠道 / 登录写 WorkBuddy，命令行工具本体写 CodeBuddy CLI。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_DIR = path.join(ROOT, 'packages/agent/src/components/codeBuddy')
const locales = {
  zh: JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/zh-CN.json'), 'utf8')),
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en.json'), 'utf8')),
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(vue|js|mjs)$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = walk(PANEL_DIR).map((file) => ({
  file: path.relative(ROOT, file).replace(/\\/g, '/'),
  source: fs.readFileSync(file, 'utf8'),
}))
const shellFile = path.join(ROOT, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
files.push({
  file: path.relative(ROOT, shellFile).replace(/\\/g, '/'),
  source: fs.readFileSync(shellFile, 'utf8'),
})

function lookup(dict, key) {
  return key.split('.').reduce((node, part) => (
    node && typeof node === 'object' ? node[part] : undefined
  ), dict)
}

/** 面板源码里出现的全部 i18n key：t('x') / $t('x') / compact-*-key="x" / 形如 agent.x、settings.x、common.x 的字符串字面量 */
function extractKeys(source) {
  const keys = new Set()
  for (const m of source.matchAll(/(?<![\w$])\$?t\(\s*'([A-Za-z0-9_.]+)'\s*[,)}]/g)) keys.add(m[1])
  for (const m of source.matchAll(/(?:compact-hint-key|compacting-key)=":?([A-Za-z0-9_.]+)"/g)) {
    // 动态 profile 引用不是 locale key；panelProfile.mjs 中的真实 agent.* 值仍会扫描。
    if (!m[1].startsWith('profile.')) keys.add(m[1])
  }
  for (const m of source.matchAll(/['"`]((?:agent|settings|common)\.[A-Za-z0-9_.]+)['"`]/g)) keys.add(m[1])
  return [...keys]
}

test('D11: 面板用到的每个 i18n key 在 zh-CN / en 里都存在且非空', () => {
  const problems = []
  let checked = 0
  for (const { file, source } of files) {
    for (const key of extractKeys(source)) {
      checked += 1
      for (const [lang, dict] of Object.entries(locales)) {
        const value = lookup(dict, key)
        if (typeof value !== 'string' || !value.trim()) {
          problems.push(`${lang} 缺少 ${key}（${file}）`)
        }
      }
    }
  }
  // 2026-12-18：WorkBuddy 设置页的“渠道移植”区块按用户要求移除，面板用到的 key 少了十来个；下限相应下调。
  assert.ok(checked > 90, `应核对到足够多的 key（实际 ${checked}），提取规则失效时这里先报`)
  assert.deepEqual(problems, [])
})

test('D11: 面板不再借用其它 agent 的品牌文案', () => {
  // 这些 key 存在，但文案写的是 Codex / Claude / CodeX
  const OTHER_BRAND_KEYS = [
    /^settings\.codex/,
    /^settings\.claude/,
    'settings.manualPath',
    'settings.newVersionMsg',
    /^agent\.codexAutoCompact/,
  ]
  const offenders = []
  for (const { file, source } of files) {
    for (const key of extractKeys(source)) {
      if (OTHER_BRAND_KEYS.some((re) => (typeof re === 'string' ? key === re : re.test(key)))) {
        offenders.push(`${key}（${file}）`)
      }
    }
  }
  assert.deepEqual(offenders, [])

  // 品牌措辞规则（2026-12-15 更名：CodeBuddy → WorkBuddy）。腾讯把 CodeBuddy 的产品品牌升级为
  // WorkBuddy，但官方命令行工具没有改名（命令仍是 codebuddy / cbc）。MindCraft 里的 agent /
  // 会话 / 渠道 / 登录叫 WorkBuddy；官方命令行工具本体仍叫 CodeBuddy CLI。
  //
  // 说 agent / 会话的 key：必须写 WorkBuddy，不得再出现 CodeBuddy
  for (const key of [
    'agent.codebuddyAutoCompactDesc', 'agent.codebuddyAutoCompacting',
    'agent.codebuddySendRejected', 'agent.codebuddyDeleteFailed', 'agent.codebuddyPersistFailed',
    'agent.codebuddyHistoryLoadFailed', 'agent.codebuddyHistoryTailOnly',
    'agent.codebuddyQueuedWithAttachments',
  ]) {
    for (const [lang, dict] of Object.entries(locales)) {
      const value = lookup(dict, key)
      assert.match(value, /WorkBuddy/, `${lang} ${key} 应写明 WorkBuddy`)
      assert.doesNotMatch(value, /CodeBuddy/, `${lang} ${key} 不得再写 CodeBuddy`)
      assert.doesNotMatch(value, /Codex|CodeX|Claude|ChatGPT/i, `${lang} ${key} 不得出现别的品牌`)
    }
  }

  // 说官方命令行工具本体的 key（安装 / 更新 / 探测 / 启动失败 / 不兼容）：必须是 CodeBuddy CLI，
  // 不能写成 WorkBuddy，也不能出现不带 CLI 的裸 CodeBuddy
  for (const key of [
    'settings.codebuddyInstallSuccess', 'settings.codebuddyInstallSuccessRefresh',
    'settings.codebuddyNewVersionMsg', 'settings.codebuddyUpdatedTo', 'settings.codebuddyUpdateCompleteRefresh',
    'settings.codebuddyCheck', 'settings.codebuddyManualPath',
    'agent.cbLoginCliNotFound', 'agent.cbLoginFailSpawn', 'agent.cbLoginFailMenu',
    'agent.cbLoginFailExited', 'agent.cbLoginFailNegotiate', 'agent.cbInstallFirst',
  ]) {
    for (const [lang, dict] of Object.entries(locales)) {
      const value = lookup(dict, key)
      assert.doesNotMatch(value, /WorkBuddy/, `${lang} ${key} 说的是命令行工具，不应写成 WorkBuddy`)
      assert.match(value, /codebuddy/i, `${lang} ${key} 应写明 CodeBuddy CLI`)
      assert.doesNotMatch(value, /CodeBuddy(?! CLI)/, `${lang} ${key} 的 CodeBuddy 必须带 CLI`)
      assert.doesNotMatch(value, /Codex|CodeX|Claude|ChatGPT/i, `${lang} ${key} 不得出现别的品牌`)
    }
  }
})

test('D11: 错误气泡的兜底文案不再写死中文（走 i18n）', () => {
  const stream = files.find((f) => f.file.endsWith('composables/useCodebuddyAgentStream.js'))
  const panel = files.find((f) => f.file.endsWith('CliAgentPanelShell.vue'))
  assert.ok(stream && panel)
  assert.doesNotMatch(stream.source, /'执行异常'/)
  assert.match(stream.source, /errorText/, 'composable 应接受面板传入的兜底文案')
  assert.match(panel.source, /errorText: \(\) => t\(profile\.i18n\.execError\)/)
  const profile = files.find((f) => f.file.endsWith('codeBuddy/panelProfile.mjs')).source
  assert.match(profile, /execError: 'agent\.codebuddyExecError'/)
})

test('D11: 复用的 codeX MessageList 品牌外观有默认值，codeBuddy 面板显式传入自己的', () => {
  const list = fs.readFileSync(
    path.join(ROOT, 'packages/agent/src/components/agentCommon/components/messages/MessageList.vue'),
    'utf8',
  )
  // 默认值 = codeX 原样（不传时渲染结果不变）
  assert.match(list, /emptyIconClass: \{ type: String, default: 'mindcraft-flow-win-iconfont icon-mindcraft-codex1' \}/)
  assert.match(list, /emptyTitle: \{ type: String, default: 'Codex' \}/)
  assert.match(list, /thinkingAvatarClass: \{ type: String, default: 'gpt-avatar icon iconfont icon-ChatGPT' \}/)
  assert.match(list, /class="empty-icon" :class="emptyIconClass"/)
  assert.match(list, /class="assistant-avatar" :class="thinkingAvatarClass"/)
  // codeX 自己不传 → 仍是默认外观
  const codex = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/codeX/index.vue'), 'utf8')
  assert.doesNotMatch(codex, /empty-icon-class|empty-title=|thinking-avatar-class/)
  // codeBuddy 面板传入自己的：WorkBuddy 官方 logo（图片型图标类，定义在 registry/agentIcons.css）
  // 与 WorkBuddy 标题；不再出现旧的 CodeBuddy 字体图标
  const panel = files.find((f) => f.file.endsWith('CliAgentPanelShell.vue')).source
  const start = panel.indexOf('<MessageList')
  const tag = panel.slice(start, panel.indexOf('/>', start))
  assert.match(tag, /:empty-icon-class="profile\.iconClass"/)
  assert.match(tag, /:empty-title="profile\.title"/)
  assert.match(tag, /:thinking-avatar-class="profile\.iconClass"/)
  assert.doesNotMatch(tag, /codex1|ChatGPT|icon-mindcraft-kaifazhepingtai/)
  const profile = files.find((f) => f.file.endsWith('codeBuddy/panelProfile.mjs')).source
  assert.match(profile, /title: 'WorkBuddy'/)
  assert.match(profile, /iconClass: 'agent-icon-workbuddy'/)
})

// ---------------------------------------------------------------------------
// 品牌更名（2026-12-15）：用户可见名称 CodeBuddy → WorkBuddy，图标换成 WorkBuddy 官方 logo。
// 官方 CLI 没有改名（npm 包仍是 @tencent-ai/codebuddy-code，命令 codebuddy / cbc），
// 所以文案规则是：agent / 会话 / 渠道 / 登录 = WorkBuddy，命令行工具本体 = CodeBuddy CLI。
// ---------------------------------------------------------------------------

/** 把嵌套文案摊平成 [完整 key, value] */
function flatEntries(dict, prefix = '', out = []) {
  for (const [k, v] of Object.entries(dict)) {
    if (v && typeof v === 'object') flatEntries(v, `${prefix}${k}.`, out)
    else out.push([`${prefix}${k}`, v])
  }
  return out
}

const isCodebuddyKey = (key) => /codebuddy|cb[A-Z]|^settings\.cb/i.test(key)

// 有意说明品牌曾用名的两处：注册表描述、设置页环境检测区的说明
const MENTIONS_FORMER_NAME = new Set(['agent.codeBuddyDesc', 'agent.cbCliNameNote'])

test('更名: 两份文案里的 CodeBuddy 只以 "CodeBuddy CLI" 出现（说明曾用名的两处除外）', () => {
  for (const [lang, dict] of Object.entries(locales)) {
    let seen = 0
    for (const [key, value] of flatEntries(dict)) {
      if (typeof value !== 'string' || !value.includes('CodeBuddy')) continue
      seen += 1
      if (MENTIONS_FORMER_NAME.has(key)) {
        assert.match(value, /WorkBuddy/, `${lang} ${key} 应同时写明 WorkBuddy`)
        continue
      }
      assert.doesNotMatch(value, /CodeBuddy(?! CLI)/, `${lang} ${key} 出现了不带 CLI 的 CodeBuddy：${value}`)
    }
    assert.ok(seen >= 10, `${lang} 应核对到足够多的品牌文案（实际 ${seen}），规则失效时这里先报`)
  }
})

test('更名: 两份文案的键集合一致，codebuddy 相关词条的英文界面不混入中文', () => {
  const zhKeys = new Set(flatEntries(locales.zh).map(([k]) => k))
  const enKeys = new Set(flatEntries(locales.en).map(([k]) => k))
  assert.deepEqual([...zhKeys].filter((k) => !enKeys.has(k)), [], 'en 缺少的键')
  assert.deepEqual([...enKeys].filter((k) => !zhKeys.has(k)), [], 'zh 缺少的键')

  // 英文界面不得冒出中文（中文文案里出现 CLI / API Key 这类术语是正常的，不做反向限制）
  for (const [key, value] of flatEntries(locales.en)) {
    if (typeof value !== 'string' || !isCodebuddyKey(key) || !/CodeBuddy|WorkBuddy/.test(value)) continue
    assert.doesNotMatch(value, /[一-鿿]/, `en ${key} 混入了中文：${value}`)
  }
})

test('更名: 注册表 codeBuddy 的 descriptionKey 在两份文案里都存在并写明 WorkBuddy', () => {
  // 此前这个 key 根本不存在：AgentPicker 与 CodeHub 的「新增 agent」选择器用 $t(descriptionKey)
  // 渲染，卡片描述显示的是原始 key "agent.codeBuddyDesc"。
  const registry = fs.readFileSync(path.join(ROOT, 'packages/agent/src/registry/agentRegistry.js'), 'utf8')
  assert.match(registry, /descriptionKey: 'agent\.codeBuddyDesc'/)
  for (const [lang, dict] of Object.entries(locales)) {
    const value = lookup(dict, 'agent.codeBuddyDesc')
    assert.equal(typeof value, 'string', `${lang} 缺少 agent.codeBuddyDesc`)
    assert.match(value, /WorkBuddy/, `${lang} agent.codeBuddyDesc 应写明 WorkBuddy`)
    assert.match(value, /原 CodeBuddy|formerly CodeBuddy/, `${lang} agent.codeBuddyDesc 应说明曾用名`)
  }
})

test('更名: 设置页环境检测区写明品牌名与命令行工具的官方名称', () => {
  const setting = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue'), 'utf8')
  const environmentProfile = files.find((f) => f.file.endsWith('codeBuddy/panelProfile.mjs')).source
  // 共享模板按 profile 展示官方 CLI；WorkBuddy profile 仍必须声明 CodeBuddy CLI 与品牌说明。
  assert.match(setting, /\{\{ profile\.cliName \}\} \{\{ cli\?\.installed/)
  assert.match(environmentProfile, /cliName: 'CodeBuddy CLI'/)
  assert.doesNotMatch(setting, /\n\s*CodeBuddy \{\{/)
  // 环境检测区有一句说明：品牌名是 WorkBuddy，命令行工具官方名称仍为 CodeBuddy CLI
  assert.match(setting, /\$t\(profile\.i18n\.note\)/)
  assert.match(environmentProfile, /note: 'agent\.cbCliNameNote'/)
  for (const [lang, dict] of Object.entries(locales)) {
    const value = lookup(dict, 'agent.cbCliNameNote')
    assert.equal(typeof value, 'string', `${lang} 缺少 agent.cbCliNameNote`)
    assert.match(value, /WorkBuddy/, `${lang} 说明应提到 WorkBuddy`)
    assert.match(value, /CodeBuddy CLI/, `${lang} 说明应写明 CodeBuddy CLI`)
    assert.match(value, /codebuddy \/ cbc/, `${lang} 说明应给出命令 codebuddy / cbc`)
  }
})

test('更名: 面板空态 / 占位 / 思考头像用 WorkBuddy 名称与官方 logo，不再用旧的 CodeBuddy 字体图标', () => {
  const panel = files.find((f) => f.file.endsWith('CliAgentPanelShell.vue')).source
  assert.match(panel, /<div class="cc-ph-icon" :class="profile\.iconClass"><\/div>/)
  assert.match(panel, /<div class="cc-ph-title">\{\{ profile\.title \}\}<\/div>/)
  const profile = files.find((f) => f.file.endsWith('codeBuddy/panelProfile.mjs')).source
  assert.match(profile, /title: 'WorkBuddy'/)
  assert.match(profile, /iconClass: 'agent-icon-workbuddy'/)
  // 旧的 CodeBuddy 字体图标在整个面板目录里不再出现（空态与思考头像走 MessageList 的
  // empty-icon-class / thinking-avatar-class，见上一条用例）
  for (const { file, source } of files) {
    assert.doesNotMatch(source, /icon-mindcraft-kaifazhepingtai/, `${file} 仍在用旧的 CodeBuddy 字体图标`)
  }
  assert.doesNotMatch(panel, />CodeBuddy</)
})
