'use strict'

/**
 * Real-Electron acceptance for provider settings and the empty-project composer.
 * Uses an isolated HOME/userData, placeholder credentials, and never invokes a
 * login-start IPC. Run directly after `npm run build`.
 */

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const driver = require('./e2e-driver.cjs')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const OUT = path.join(ROOT, 'test-results', 'provider-auth-ux')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-provider-ux-'))
const home = path.join(temp, 'home')
const project = path.join(temp, 'project')
const readyFile = path.join(temp, 'ready.json')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(project, { recursive: true })
fs.mkdirSync(OUT, { recursive: true })

const importFile = path.join(temp, 'cc-switch-latest.sql')
const exportFile = path.join(temp, 'mindcraft-redacted-export.sql')
const sqlString = value => `'${String(value).replace(/'/g, "''")}'`
const importRows = [
  {
    id: 'e2e-agy', app_type: 'agy', name: 'CC Switch AG Latest', category: 'third_party', is_current: 0,
    settings_config: {
      env: { GEMINI_API_KEY: 'e2e-import-agy', GOOGLE_GEMINI_BASE_URL: 'https://import-ag.invalid', GEMINI_MODEL: 'gemini-3.1-pro' },
      config: { model: { name: 'gemini-3.1-pro' }, futureConfig: { keep: true } },
      gateway: { wireProtocol: 'genai', models: ['gemini-3.1-pro'], defaultModel: 'gemini-3.1-pro', customHeaders: { 'X-Future': 'keep' }, futureGateway: { keep: 'yes' } },
      futureTop: { keep: true },
    },
    meta: { mindcraft: { thoughtLevel: 'high', runMode: 'plan', noProxy: false }, futureMeta: { keep: true } },
  },
  {
    id: 'e2e-wb', app_type: 'workbuddy', name: 'CC Switch WB Latest', category: 'third_party', is_current: 0,
    settings_config: {
      vendor: 'e2e', url: 'https://import-wb.invalid/v1/chat/completions', apiKey: 'e2e-import-wb', api: 'openai-completions',
      models: [{ id: 'gpt-5.2', name: 'GPT 5.2', reasoning: { supportedEfforts: ['low', 'xhigh'], defaultEffort: 'xhigh' }, futureModelField: { keep: true } }],
      futureTop: { keep: true },
    },
    meta: { mindcraft: { effort: 'xhigh', permissionMode: 'auto' }, futureMeta: { keep: true } },
  },
  {
    id: 'e2e-official', app_type: 'agy', name: 'Official Account Must Not Import', category: 'official', is_current: 0,
    settings_config: { env: {} }, meta: { authBinding: { type: 'account' } },
  },
]
fs.writeFileSync(importFile, importRows.map(row => {
  const columns = ['id', 'app_type', 'name', 'settings_config', 'category', 'meta', 'is_current']
  return `INSERT INTO "providers" (${columns.map(name => `"${name}"`).join(', ')})\nVALUES (${columns.map(name => {
    const value = name === 'settings_config' || name === 'meta' ? JSON.stringify(row[name]) : row[name]
    return name === 'is_current' ? Number(value) : sqlString(value)
  }).join(', ')});`
}).join('\n'), 'utf8')

const packedBinary = process.env.MINDCRAFT_E2E_BIN ? path.resolve(process.env.MINDCRAFT_E2E_BIN) : ''
const electron = packedBinary || path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const child = spawn(electron, packedBinary ? [] : ['.'], {
  cwd: packedBinary ? path.dirname(electron) : ROOT,
  env: {
    ...process.env,
    MINDCRAFT_USER_DATA_DIR: temp,
    MINDCRAFT_E2E_TEST: 'provider-auth-ux',
    MINDCRAFT_E2E_READY_FILE: readyFile,
    MINDCRAFT_E2E_NO_TRAY: '1',
    MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    MINDCRAFT_E2E_SELECT_DIRECTORY: project,
    MINDCRAFT_E2E_IMPORT_FILE: importFile,
    MINDCRAFT_E2E_EXPORT_FILE: exportFile,
    HOME: home,
    USERPROFILE: home,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stderr = ''
child.stderr.on('data', chunk => { stderr += chunk.toString() })
child.stdout.on('data', () => {})

async function main() {
  await driver.waitFor(() => fs.existsSync(readyFile), { timeout: 90000, interval: 250, message: 'Electron readiness' })
  const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
  assert.ok(ready.driverPort, 'driver port must be available')
  const page = createWebContentsProxy(ready.driverPort, 'win')
  const evaluate = expression => driver.evalInPage(page, expression)
  const shot = async name => {
    await evaluate(`(() => { document.querySelectorAll('.el-message').forEach(el => el.remove()); return true })()`)
    await new Promise(resolve => setTimeout(resolve, 450))
    const result = await driver.capturePage(page, path.join(OUT, `${name}.png`))
    console.log(`[provider-ux] screenshot ${name}: ${result.bytes} bytes`)
  }
  const clickText = async (selector, text) => {
    const clicked = await evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find(node => node.textContent.trim() === ${JSON.stringify(text)})
      if (!el) return false
      el.click()
      return true
    })()`)
    assert.ok(clicked, `missing ${selector} with text ${text}`)
  }
  const setField = async (index, value, selector = 'input') => {
    const changed = await evaluate(`(() => {
      const fields = [...document.querySelectorAll('[data-testid="channel-editor"] ${selector}')]
      const el = fields[${index}]
      if (!el) return false
      el.value = ${JSON.stringify(value)}
      const applied = el.value === ${JSON.stringify(value)}
      el.dispatchEvent(new Event(${selector === 'select' ? '"change"' : '"input"'}, { bubbles: true }))
      return applied
    })()`)
    assert.ok(changed, `missing channel ${selector}[${index}]`)
  }
  const channelRows = () => evaluate(`document.querySelectorAll('.channel-row').length`)
  const activeIndex = () => evaluate(`[...document.querySelectorAll('.channel-row')].findIndex(row => row.classList.contains('active'))`)
  const save = async () => {
    await driver.click(page, '.channel-editor-actions .channel-btn.primary')
    await driver.waitFor(async () => !(await evaluate(`!!document.querySelector('[data-testid="channel-editor"]')`)), { timeout: 10000, message: 'channel editor closes after save' })
  }
  const addChannel = async ({ name, url, key, model, effort, runModeIndex }) => {
    await driver.click(page, '.channel-heading .channel-btn.primary')
    await driver.waitFor(() => evaluate(`!!document.querySelector('[data-testid="channel-editor"]')`), { message: 'channel editor opens' })
    await setField(0, name)
    await setField(1, url)
    await setField(2, key)
    await setField(3, model)
    if (effort) await setField(0, effort, 'select')
    if (runModeIndex != null) {
      await evaluate(`(() => {
        const el = document.querySelectorAll('[data-testid="channel-editor"] select')[${runModeIndex}]
        el.selectedIndex = 1
        el.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
    }
    await save()
  }
  const publicState = async kind => evaluate(`(async () => {
    const result = await window.electronAPI.${kind}GetProviders()
    return {
      count: result.providers.length,
      activeIdx: result.activeIdx,
      names: result.providers.map(item => item.name),
      models: result.providers.map(item => item.model || ''),
      efforts: result.providers.map(item => item.effort || item.thoughtLevel || ''),
      allHaveKeys: result.providers.every(item => item.hasApiKey === true),
      exposesSecret: result.providers.some(provider => {
        const walk = (value, parent = '') => {
          if (Array.isArray(value)) return value.some(item => walk(item, parent))
          if (!value || typeof value !== 'object') return false
          return Object.entries(value).some(([key, item]) => {
            const normalized = key.toLowerCase()
            const secret = /^(key|apikey|api_key|api-key|x-api-key|gemini_api_key|authorization|proxy-authorization|x-auth-token|auth_token|access_token|refresh_token|token|secret)$/.test(normalized)
              || (parent.toLowerCase() === 'customheaders' && /(?:^|[-_])api[-_]?key$|^(authorization|proxy-authorization|x-auth-token|auth-token)$/.test(normalized))
            return secret ? String(item || '').trim().length > 0 : walk(item, key)
          })
        }
        return walk(provider)
      }),
    }
  })()`)
  const exerciseProvider = async ({ tab, kind, prefix, url, model, effort }) => {
    await clickText('.shared-settings-tab', tab)
    await driver.waitFor(() => evaluate(`!!document.querySelector('.theme-options')`), { message: `${tab} settings mounted` })

    // Account is a display/status path only. Do not click its login button.
    await clickText('.theme-option', '账号登录')
    await driver.waitFor(() => evaluate(`[...document.querySelectorAll('.theme-option')].find(el => el.textContent.trim() === '账号登录')?.classList.contains('active')`), { message: `${tab} account mode` })
    assert.equal(await evaluate(`!!document.querySelector('.agy-login-url-card, .cb-login-url-card')`), false, 'account switch must not start OAuth')
    await clickText('.theme-option', 'API Key 渠道')
    await driver.waitFor(() => evaluate(`!!document.querySelector('.channel-manager')`), { message: `${tab} channel manager` })

    await addChannel({ name: `${prefix} One`, url, key: `e2e-${kind}-one`, model, effort, runModeIndex: 1 })
    assert.equal(await channelRows(), 1)
    assert.equal(await activeIndex(), 0)
    await addChannel({ name: `${prefix} Two`, url, key: `e2e-${kind}-two`, model, effort })
    assert.equal(await channelRows(), 2)
    assert.equal(await activeIndex(), 0, 'adding a second channel must not steal active')

    await driver.click(page, '.channel-row:nth-child(2) .channel-actions .channel-btn.primary')
    await driver.waitFor(async () => (await activeIndex()) === 1, { message: `${tab} second channel activates` })

    await driver.click(page, '.channel-row:nth-child(2) .channel-summary')
    await setField(0, `${prefix} Two Edited`)
    // Deliberately leave API Key blank: the existing secret must be retained.
    await save()
    let state = await publicState(kind)
    assert.deepEqual(state.names, [`${prefix} One`, `${prefix} Two Edited`])
    assert.equal(state.activeIdx, 1)
    assert.equal(state.efforts[1], effort)
    assert.equal(state.allHaveKeys, true)
    assert.equal(state.exposesSecret, false)

    await driver.click(page, '.channel-row:nth-child(2) .channel-actions .channel-btn:nth-of-type(2)')
    await setField(2, `e2e-${kind}-copy`)
    await save()
    assert.equal(await channelRows(), 3)
    assert.equal(await activeIndex(), 1)

    await driver.click(page, '.channel-row:nth-child(3) .channel-btn.danger')
    await driver.waitFor(() => evaluate(`!!document.querySelector('.cc-confirm-overlay')`), { message: 'delete confirmation' })
    await driver.click(page, '.cc-confirm-btn.ok')
    await driver.waitFor(async () => (await channelRows()) === 2, { message: 'copied channel deleted' })
    assert.equal(await activeIndex(), 1)

    await shot(`${kind}-channels`)

    // Switching usage mode must not erase channels.
    await clickText('.theme-option', '账号登录')
    await driver.waitFor(() => evaluate(`[...document.querySelectorAll('.theme-option')].find(el => el.textContent.trim() === '账号登录')?.classList.contains('active')`), { message: `${tab} account mode before restoring API mode` })
    await clickText('.theme-option', 'API Key 渠道')
    await driver.waitFor(async () => (await channelRows()) === 2, { message: `${tab} channels survive auth switch` })
    state = await publicState(kind)
    assert.equal(state.activeIdx, 1)
    assert.equal(state.efforts[1], effort)
    assert.equal(state.allHaveKeys, true)
    assert.equal(state.exposesSecret, false)
    return state
  }

  // Open settings through the actual sidebar control.
  await evaluate(`(() => {
    const items = [...document.querySelectorAll('.sidebar-item')]
    const target = items.find(item => item.querySelector('.el-icon') && item.title)
    if (!target) return false
    target.click()
    return true
  })()`)
  await driver.waitFor(() => evaluate(`!!document.querySelector('.shared-settings-overlay')`), { timeout: 15000, message: 'shared settings opens' })
  await driver.waitFor(() => evaluate(`document.querySelectorAll('.shared-settings-tab').length >= 7`), { message: 'all settings tabs render' })
  const tabLabels = await evaluate(`[...document.querySelectorAll('.shared-settings-tab-label')].map(el => el.textContent.trim())`)
  assert.deepEqual(tabLabels.slice(0, 4), ['Claude Code', 'GPT Codex', 'Antigravity', 'WorkBuddy'])
  const layout = await evaluate(`(() => {
    const card = document.querySelector('.shared-settings-card').getBoundingClientRect()
    const close = document.querySelector('.shared-settings-close').getBoundingClientRect()
    const strip = document.querySelector('.shared-settings-tabs-scroll')
    return {
      viewport: innerWidth,
      cardWidth: card.width,
      closeInside: close.left >= card.left && close.right <= card.right && close.top >= card.top && close.bottom <= card.bottom,
      tabsScrollable: strip.scrollWidth >= strip.clientWidth,
      tabLabels: [...document.querySelectorAll('.shared-settings-tab-label')].map(el => el.textContent.trim()),
    }
  })()`)
  assert.equal(layout.closeInside, true)
  await shot('shared-settings-layout')

  const antigravity = await exerciseProvider({
    tab: 'Antigravity', kind: 'antigravity', prefix: 'AG Test',
    url: 'https://example.invalid', model: 'gemini-3.1-pro', effort: 'high',
  })
  const workbuddy = await exerciseProvider({
    tab: 'WorkBuddy', kind: 'codebuddy', prefix: 'WB Test',
    url: 'https://example.invalid/v1/chat/completions', model: 'gpt-5.2', effort: 'xhigh',
  })
  assert.ok(workbuddy.count === 2 && antigravity.count === 2)

  // Close and reopen through visible controls; settings must be persistent.
  await driver.click(page, '.shared-settings-close')
  await driver.waitFor(() => evaluate(`!document.querySelector('.shared-settings-overlay')`), { message: 'settings closes' })
  await evaluate(`(() => {
    const items = [...document.querySelectorAll('.sidebar-item')]
    const target = items.find(item => item.querySelector('.el-icon') && item.title)
    target.click()
  })()`)
  await driver.waitFor(async () => (await channelRows()) === 2, { timeout: 10000, message: 'WorkBuddy providers after settings reopen' })
  assert.equal(await activeIndex(), 1)
  await clickText('.shared-settings-tab', 'Antigravity')
  await driver.waitFor(async () => (await channelRows()) === 2, { timeout: 10000, message: 'Antigravity providers after settings reopen' })
  assert.equal(await activeIndex(), 1)

  // Import a current CC Switch SQL file through the visible preview/commit UI.
  await clickText('.shared-settings-tab', '导入/导出配置')
  await driver.click(page, '.ss-section:nth-child(1) .ss-update-btn')
  await driver.waitFor(() => evaluate(`!!document.querySelector('.import-preview-dialog')`), { timeout: 15000, message: 'CC Switch import preview' })
  const importPreview = await evaluate(`(() => ({
    names: [...document.querySelectorAll('.import-preview-item:not(.skipped) .import-preview-name')].map(el => el.textContent.trim()),
    groups: [...document.querySelectorAll('.import-group-header')].map(el => el.textContent.trim()),
    officialWarning: [...document.querySelectorAll('.import-warning-item')].some(el => el.textContent.includes('official account')),
  }))()`)
  assert.deepEqual(importPreview.names.sort(), ['CC Switch AG Latest', 'CC Switch WB Latest'])
  assert.equal(importPreview.officialWarning, true, 'official account cards must not become API providers')
  await shot('cc-switch-import-preview')
  await driver.click(page, '.import-footer-commit')
  await driver.waitFor(() => evaluate(`!document.querySelector('.import-preview-dialog')`), { timeout: 15000, message: 'CC Switch import commit' })
  const afterAgImport = await publicState('antigravity')
  const afterWbImport = await publicState('codebuddy')
  assert.equal(afterAgImport.count, 3)
  assert.equal(afterWbImport.count, 3)
  assert.ok(afterAgImport.names.includes('CC Switch AG Latest'))
  assert.ok(afterWbImport.names.includes('CC Switch WB Latest'))
  assert.equal(afterAgImport.activeIdx, 1)
  assert.equal(afterWbImport.activeIdx, 1)
  assert.equal(afterAgImport.models[1], 'gemini-3.1-pro', 'import must not overwrite existing active Antigravity model')
  assert.equal(afterWbImport.models[1], 'gpt-5.2', 'import must not overwrite existing active WorkBuddy model')
  assert.equal(afterAgImport.efforts[1], 'high')
  assert.equal(afterWbImport.efforts[1], 'xhigh')

  // Export redacted SQL with active markers through the visible confirmation UI.
  await evaluate(`(() => { window.alert = message => { window.__providerUxLastAlert = String(message) }; return true })()`)
  await driver.click(page, '.ss-section:nth-child(2) .ss-update-btn')
  await driver.waitFor(() => evaluate(`!!document.querySelector('.export-overlay')`), { message: 'export confirmation opens' })
  await shot('cc-switch-export-options')
  await driver.click(page, '.export-option input[value="redact"]')
  await driver.click(page, '.export-option--checkbox input')
  await driver.click(page, '.export-footer .ss-action-btn--primary')
  await driver.waitFor(() => fs.existsSync(exportFile), { timeout: 15000, message: 'redacted SQL export is saved' })
  const exportedSql = fs.readFileSync(exportFile, 'utf8')
  for (const secret of [
    'e2e-antigravity-one', 'e2e-antigravity-two', 'e2e-antigravity-copy',
    'e2e-codebuddy-one', 'e2e-codebuddy-two', 'e2e-codebuddy-copy',
    'e2e-import-agy', 'e2e-import-wb',
  ]) assert.equal(exportedSql.includes(secret), false, 'redacted export must not contain any test API Key')

  const { parseInsertLine, unescapeSqlValue, parseCcSwitchExport } = require('../../packages/agent/electron/db/import/ccSwitch')
  const exportedRows = exportedSql.split(/\r?\n/).filter(line => line.startsWith('INSERT INTO "providers"')).map(line => {
    const row = parseInsertLine(line)
    const index = row.columns.indexOf('settings_config')
    const nameIndex = row.columns.indexOf('name')
    return { name: unescapeSqlValue(row.rawValues[nameIndex]), settings: JSON.parse(unescapeSqlValue(row.rawValues[index])) }
  })
  const agExport = exportedRows.find(row => row.name === 'CC Switch AG Latest')
  const wbExport = exportedRows.find(row => row.name === 'CC Switch WB Latest')
  assert.equal(agExport.settings.futureTop.keep, true)
  assert.equal(agExport.settings.config.futureConfig.keep, true)
  assert.equal(agExport.settings.gateway.futureGateway.keep, 'yes')
  assert.equal(agExport.settings.gateway.customHeaders['X-Future'], 'keep')
  assert.equal(wbExport.settings.futureTop.keep, true)
  assert.equal(wbExport.settings.models[0].futureModelField.keep, true)
  assert.deepEqual(wbExport.settings.models[0].reasoning.supportedEfforts, ['low', 'xhigh'])
  const parsedExport = parseCcSwitchExport(exportedSql)
  assert.equal(parsedExport.providers.find(row => row.name === 'AG Test Two Edited')?.isActive, true)
  assert.equal(parsedExport.providers.find(row => row.name === 'WB Test Two Edited')?.isActive, true)

  await driver.click(page, '.shared-settings-close')

  // The main process returns a deterministic directory only in isolated E2E mode;
  // project creation and all visible interactions still use the production UI.
  await evaluate(`location.hash = '#/main/codeHub'`)
  await driver.waitFor(() => evaluate(`!!document.querySelector('.codehub-picker-option')`), { timeout: 15000, message: 'agent picker opens for empty workspace' })
  const pickerNames = await evaluate(`[...document.querySelectorAll('.picker-option-name')].map(el => el.textContent.trim())`)
  assert.deepEqual(pickerNames, ['Claude Code', 'GPT Codex', 'Antigravity', 'WorkBuddy'])
  await clickText('.picker-option-name', 'Antigravity')
  await driver.waitFor(() => evaluate(`!!document.querySelector('.cc-browse-btn')`), { timeout: 20000, message: 'Antigravity empty project renders' })
  await driver.waitFor(() => evaluate(`document.querySelectorAll('.wb-tab.is-agent-project').length === 1`), { timeout: 15000, message: 'single Antigravity placeholder in workbench strip' })
  assert.equal(await evaluate(`document.querySelectorAll('.wb-tab.is-agent-project').length`), 1, 'one placeholder before folder selection')
  await driver.click(page, '.cc-browse-btn')
  await driver.waitFor(() => evaluate(`!document.querySelector('.cc-browse-btn') && ![...document.querySelectorAll('.wb-tab.is-agent-project .wb-tab-title')].some(el => el.textContent.includes('未选择文件夹'))`), { timeout: 20000, message: 'folder selection completes' })
  assert.equal(await evaluate(`document.querySelectorAll('.wb-tab.is-agent-project').length`), 1, 'folder selection must not leave a second placeholder tab')
  const composer = await evaluate(`(() => {
    const visible = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0
    return {
      input: visible(document.querySelector('.cc-input-area textarea')),
      model: visible(document.querySelector('.cb-model-select')),
      image: visible(document.querySelector('.cb-toolbar-btn')),
      send: visible(document.querySelector('.send-btn')),
      runModeCount: document.querySelectorAll('.cb-toolbar > .cb-runmode')[0]?.querySelectorAll('button').length || 0,
      effortLabels: [...(document.querySelectorAll('.cb-toolbar > .cb-runmode')[1]?.querySelectorAll('button') || [])].map(el => el.textContent.trim()),
      tabs: [...document.querySelectorAll('.wb-tab.is-agent-project .wb-tab-title')].map(el => el.textContent.trim()),
    }
  })()`)
  assert.equal(composer.input, true)
  assert.equal(composer.model, true)
  assert.equal(composer.image, true)
  assert.equal(composer.send, true)
  assert.ok(composer.runModeCount >= 3)
  assert.ok(composer.effortLabels.length >= 2)
  assert.equal(composer.effortLabels.includes('agent.reasoningLow'), false, 'fallback effort must not expose an untranslated i18n key')
  assert.ok(composer.effortLabels.includes('低(更快)'))
  await shot('antigravity-project-composer')

  // WorkBuddy must expose its real six-level effort control and a non-blank model label.
  await driver.click(page, '.wb-tab-add')
  await driver.waitFor(() => evaluate(`!!document.querySelector('.codehub-picker-option')`), { message: 'agent picker for WorkBuddy' })
  await clickText('.picker-option-name', 'WorkBuddy')
  await driver.waitFor(() => evaluate(`[...document.querySelectorAll('.cc-browse-btn')].some(el => el.getBoundingClientRect().width > 0)`), { timeout: 20000, message: 'WorkBuddy empty project renders' })
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.cc-browse-btn')].find(node => node.getBoundingClientRect().width > 0)
    el.click()
  })()`)
  await driver.waitFor(() => evaluate(`[...document.querySelectorAll('.cc-wrap')].some(wrap => {
    if (wrap.getBoundingClientRect().width <= 0) return false
    const groups = wrap.querySelectorAll('.cb-toolbar > .cb-runmode')
    return groups[1]?.querySelectorAll('button').length === 6
  })`), { timeout: 20000, message: 'WorkBuddy six effort levels render' })
  const workbuddyComposer = await evaluate(`(() => {
    const wrap = [...document.querySelectorAll('.cc-wrap')].find(node => node.getBoundingClientRect().width > 0)
    const visible = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0
    const model = wrap.querySelector('.cb-model-select')
    const groups = wrap.querySelectorAll('.cb-toolbar > .cb-runmode')
    return {
      input: visible(wrap.querySelector('.cc-input-area textarea')),
      image: visible(wrap.querySelector('.cb-toolbar-btn')),
      send: visible(wrap.querySelector('.send-btn')),
      modelLabel: model?.selectedOptions[0]?.textContent.trim() || '',
      runModeCount: groups[0]?.querySelectorAll('button').length || 0,
      effortLabels: [...(groups[1]?.querySelectorAll('button') || [])].map(el => el.textContent.trim()),
      agentProjectTabs: document.querySelectorAll('.wb-tab.is-agent-project').length,
    }
  })()`)
  assert.equal(workbuddyComposer.input, true)
  assert.equal(workbuddyComposer.image, true)
  assert.equal(workbuddyComposer.send, true)
  assert.ok(workbuddyComposer.modelLabel.length > 0)
  assert.equal(workbuddyComposer.runModeCount, 2)
  assert.deepEqual(workbuddyComposer.effortLabels, ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(workbuddyComposer.agentProjectTabs, 2)
  await shot('workbuddy-project-composer')

  const report = {
    ok: true,
    tabLabels,
    layout,
    antigravity,
    workbuddy,
    importPreview,
    afterAgImport,
    afterWbImport,
    exportChecked: { redacted: true, activeMarkers: true, unknownFields: true },
    composer,
    workbuddyComposer,
    loginStarted: false,
    note: 'Placeholder credentials only; native file/directory picker responses are deterministic only in isolated E2E mode.',
  }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  console.log('[provider-ux] PASS: settings, provider CRUD, secret retention, CC Switch UI import/redacted export, agent order, single project tab, both composers')
}

main().catch(error => {
  console.error(`[provider-ux] FAIL: ${error.stack || error}`)
  if (stderr) console.error(`[provider-ux] Electron stderr tail: ${stderr.slice(-1200)}`)
  process.exitCode = 1
}).finally(() => {
  try { child.kill() } catch {}
  setTimeout(() => {
    try { fs.rmSync(temp, { recursive: true, force: true }) } catch {}
  }, 1500).unref()
})
