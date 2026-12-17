/**
 * Agent Registry 契约测试
 *
 * 覆盖：现有 ClaudeCode/CodeX 定义完整性、
 * validateAgentDefinition() 对各种错误输入的检测、
 * validateAllAgentDefinitions() 批量验证、
 * 品牌图标契约（字体图标 / 图片型图标两种 iconClass 的接入方式）。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import {
  AGENT_DEFINITIONS,
  agentRegistryMap,
  getAgent,
  getAgentKeys,
  validateAgentDefinition,
  validateAllAgentDefinitions,
} from '../packages/agent/src/registry/agentRegistry.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ── 现有定义完整性 ──

describe('AGENT_DEFINITIONS', () => {
  it('exposes a non-empty declarative registry instead of locking a provider count', () => {
    assert.ok(AGENT_DEFINITIONS.length > 0)
    assert.equal(agentRegistryMap.size, AGENT_DEFINITIONS.length)
    for (const definition of AGENT_DEFINITIONS) {
      assert.equal(validateAgentDefinition(definition).valid, true)
    }
  })

  it('all definitions have unique keys', () => {
    const keys = AGENT_DEFINITIONS.map(a => a.key)
    assert.equal(new Set(keys).size, keys.length)
  })

  it('claudeCode definition has all required fields', () => {
    const d = getAgent('claudeCode')
    assert.ok(d, 'claudeCode not found')
    assert.equal(d.kind, 'coding-agent')
    assert.equal(d.runtime.location, 'local')
    assert.equal(d.runtime.provider, 'claude')
    assert.equal(d.runtime.defaultTransport, 'ipc')
    assert.equal(d.capabilities.projectWorkspace, true)
    assert.equal(d.capabilities.webSearch, false)
    assert.equal(d.protocol.commandVersion, 1)
    assert.equal(d.protocol.eventVersion, 1)
    assert.ok(Array.isArray(d.protocol.domains))
    assert.ok(d.protocol.domains.length >= 5)
  })

  it('codex definition has all required fields', () => {
    const d = getAgent('codex')
    assert.ok(d, 'codex not found')
    assert.equal(d.kind, 'coding-agent')
    assert.equal(d.runtime.location, 'local')
    assert.equal(d.runtime.provider, 'codex')
    assert.equal(d.runtime.defaultTransport, 'ipc')
    assert.equal(d.capabilities.webSearch, true)
    assert.equal(d.capabilities.remote, false)
    assert.equal(d.protocol.commandVersion, 1)
    assert.ok(Array.isArray(d.protocol.domains))
  })

  it('codeBuddy definition has all required fields', () => {
    const d = getAgent('codeBuddy')
    assert.ok(d, 'codeBuddy not found')
    assert.equal(d.kind, 'coding-agent')
    assert.equal(d.runtime.location, 'local')
    assert.equal(d.runtime.provider, 'codebuddy')
    assert.equal(d.runtime.defaultTransport, 'ipc')
    // run_mode 仅两档：无逐工具审批；CLI 无 web_search 事件
    assert.equal(d.capabilities.webSearch, false)
    assert.equal(d.capabilities.approvals, false)
    assert.equal(d.capabilities.images, true)
    assert.equal(d.capabilities.resumable, true)
    assert.equal(d.protocol.commandVersion, 1)
    assert.ok(Array.isArray(d.protocol.domains))
    assert.equal(d.routeAlias, 'codeBuddy')
    assert.equal(d.descriptionKey, 'agent.codeBuddyDesc')
    // 品牌更名（2026-12-15）：腾讯把 CodeBuddy 的产品品牌升级为 WorkBuddy。key / provider /
    // routeAlias / descriptionKey 等内部标识不变（官方 CLI 仍叫 codebuddy）。
    assert.equal(d.name, 'WorkBuddy')
    assert.match(d.description, /WorkBuddy/)
    // 图标：WorkBuddy 官方 logo（图片型，类定义在 registry/agentIcons.css，见下方「品牌图标契约」）。
    // 图片自带颜色，iconStyle 不再给 color；尺寸仍由 fontSize 决定（与 codex 同为 18px）
    assert.equal(d.iconClass, 'agent-icon-workbuddy')
    assert.deepEqual(d.iconStyle, { fontSize: '18px' })
  })

  it('existing UI fields are preserved (backward compat)', () => {
    const d = getAgent('claudeCode')
    assert.ok(d.iconClass)
    assert.ok(d.iconStyle)
    assert.ok(d.descriptionKey)
    assert.equal(d.routeAlias, 'claudeCode')
  })

  it('agentRegistryMap is in sync with AGENT_DEFINITIONS', () => {
    assert.equal(agentRegistryMap.size, AGENT_DEFINITIONS.length)
    for (const def of AGENT_DEFINITIONS) {
      assert.equal(agentRegistryMap.get(def.key), def)
    }
  })

  it('orders built-in providers as Claude Code, Codex, Antigravity, then WorkBuddy', () => {
    assert.deepEqual(getAgentKeys().slice(0, 4), ['claudeCode', 'codex', 'antigravity', 'codeBuddy'])
  })

  it('getAgentKeys returns all keys', () => {
    const keys = getAgentKeys()
    assert.ok(keys.includes('claudeCode'))
    assert.ok(keys.includes('codex'))
    assert.ok(keys.includes('codeBuddy'))
    assert.deepEqual(keys, AGENT_DEFINITIONS.map(definition => definition.key))
  })

  it('getAgent returns undefined for unknown key', () => {
    assert.equal(getAgent('nonexistent'), undefined)
  })
})

// ── helpers ──

function makeCapabilities(overrides = {}) {
  return {
    projectWorkspace: false,
    tools: false,
    fileRead: false,
    fileWrite: false,
    shell: false,
    images: false,
    webSearch: false,
    approvals: false,
    remote: false,
    resumable: false,
    longRunning: false,
    ...overrides,
  }
}

// ── validateAgentDefinition ──

describe('validateAgentDefinition', () => {
  it('passes for valid claudeCode definition', () => {
    const d = getAgent('claudeCode')
    const r = validateAgentDefinition(d)
    assert.equal(r.valid, true, r.errors.join(', '))
  })

  it('passes for valid codex definition', () => {
    const d = getAgent('codex')
    const r = validateAgentDefinition(d)
    assert.equal(r.valid, true, r.errors.join(', '))
  })

  it('rejects null', () => {
    const r = validateAgentDefinition(null)
    assert.equal(r.valid, false)
  })

  it('rejects missing required fields', () => {
    const r = validateAgentDefinition({ key: 'test' })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('name')))
    assert.ok(r.errors.some(e => e.includes('kind')))
    assert.ok(r.errors.some(e => e.includes('runtime')))
    assert.ok(r.errors.some(e => e.includes('capabilities')))
    assert.ok(r.errors.some(e => e.includes('protocol')))
  })

  it('rejects invalid kind', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'invalid-kind',
      runtime: { location: 'local', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: makeCapabilities(),
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('kind')))
  })

  it('rejects invalid runtime.location', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'mars', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: makeCapabilities(),
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('runtime.location')))
  })

  it('rejects invalid runtime.provider', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'local', provider: 'unknown', defaultTransport: 'ipc' },
      capabilities: makeCapabilities(),
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('runtime.provider')))
  })

  it('rejects invalid protocol.commandVersion type', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'local', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: makeCapabilities(),
      protocol: { commandVersion: '1', eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('commandVersion')))
  })

  it('rejects unknown domains', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'local', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: makeCapabilities(),
      protocol: { commandVersion: 1, eventVersion: 1, domains: ['agent.unknown'] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('unknown domain')))
  })

  it('rejects non-object capabilities', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'local', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: 'not-an-object',
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('capabilities')))
  })

  it('accepts a minimal valid definition', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test Agent', kind: 'chat-agent',
      runtime: { location: 'remote', provider: 'claude', defaultTransport: 'websocket' },
      capabilities: makeCapabilities(),
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, true, r.errors.join(', '))
  })

  it('rejects empty runtime (missing subfields)', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: {},
      capabilities: makeCapabilities(),
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('runtime.location')))
    assert.ok(r.errors.some(e => e.includes('runtime.provider')))
    assert.ok(r.errors.some(e => e.includes('runtime.defaultTransport')))
  })

  it('rejects capabilities missing required boolean keys', () => {
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'local', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: { projectWorkspace: true },
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('capabilities.tools')))
    assert.ok(r.errors.some(e => e.includes('capabilities.fileRead')))
  })

  it('rejects capability value that is not boolean', () => {
    const caps = makeCapabilities()
    caps.projectWorkspace = 'yes'
    const r = validateAgentDefinition({
      key: 'test', name: 'Test', kind: 'coding-agent',
      runtime: { location: 'local', provider: 'claude', defaultTransport: 'ipc' },
      capabilities: caps,
      protocol: { commandVersion: 1, eventVersion: 1, domains: [] },
    })
    assert.equal(r.valid, false)
    assert.ok(r.errors.some(e => e.includes('projectWorkspace') && e.includes('boolean')))
  })
})

// ── validateAllAgentDefinitions ──

describe('validateAllAgentDefinitions', () => {
  it('all registered agents pass validation', () => {
    const r = validateAllAgentDefinitions()
    assert.equal(r.valid, true, JSON.stringify(r.errors))
  })
})

// ── 品牌图标契约（WorkBuddy / Antigravity 官方 logo）──
//
// 注册表的 iconClass 有两种取值：
//   - 字体图标（claudeCode / codex）：iconfont 字形类，样式由宿主的 iconfont.css 提供；
//   - 图片型品牌图标（codeBuddy / antigravity）：.agent-icon-* 类，样式与图片都在 agent 包内
//     （packages/agent/src/registry/agentIcons.css + assets/）。
// 消费方不区分两者：<div :class="agent.iconClass" :style="agent.iconStyle">，盒子 1em × 1em，
// 尺寸只由 iconStyle.fontSize 决定——所以消费方（含宿主的工作台标签栏）零改动。
// 这里核对：资源存在且安全、注册表引用的类有定义、样式表挂在包的公共入口连通的渲染端模块上、
// 宿主层没有为它改任何东西、每个消费方都成对透传 iconClass / iconStyle、claude / codex 的图标不变。

describe('品牌图标契约（WorkBuddy / Antigravity logo）', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const registryDir = path.join(ROOT, 'packages/agent/src/registry')
  const iconCss = read('packages/agent/src/registry/agentIcons.css')

  function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, out)
      else if (/\.(vue|js|mjs|cjs|css|scss)$/.test(entry.name)) out.push(full)
    }
    return out
  }

  const imageAgents = () => AGENT_DEFINITIONS.filter((a) => a.iconClass.startsWith('agent-icon-'))

  it('claudeCode / codex 仍是原来的字体图标（外观不变）', () => {
    assert.equal(getAgent('claudeCode').iconClass, 'mindcraft-flow-win-iconfont icon-mindcraft-claude1')
    assert.deepEqual(getAgent('claudeCode').iconStyle, { color: '#D97757' })
    assert.equal(getAgent('codex').iconClass, 'icon iconfont icon-ChatGPT')
    assert.deepEqual(getAgent('codex').iconStyle, { fontSize: '18px', color: '#74AA9C' })
  })

  it('codeBuddy / antigravity 用图片型图标，且尺寸仍由 fontSize 决定', () => {
    assert.deepEqual(imageAgents().map((a) => a.key), ['antigravity', 'codeBuddy'])
    for (const a of imageAgents()) {
      // 图片自带颜色：给 color 没有意义；没有 fontSize 的话盒子会退回消费方的基准字号
      assert.ok(a.iconStyle.fontSize, `${a.key} 图片型图标必须在 iconStyle 里给 fontSize`)
      assert.equal(a.iconStyle.color, undefined, `${a.key} 图片型图标不应给 color`)
    }
  })

  it('注册表引用的每个 .agent-icon-* 类都在 agentIcons.css 里有定义', () => {
    for (const a of imageAgents()) {
      for (const cls of a.iconClass.split(/\s+/)) {
        assert.match(iconCss, new RegExp(`\\.${cls}\\s*\\{`), `${cls} 应在 agentIcons.css 里定义`)
        // 盒子 1em × 1em：尺寸只跟 fontSize 走，品牌图铺满盒子
        assert.match(iconCss, new RegExp(`\\.${cls}\\s*\\{[^}]*width:\\s*1em;[^}]*height:\\s*1em;`, 's'))
        assert.match(iconCss, new RegExp(`\\.${cls}::before\\s*\\{[^}]*inset:\\s*0;`, 's'))
      }
    }
  })

  it('样式表引用的图片都在包内、存在，且是不带脚本 / 外链的纯矢量', () => {
    const refs = [...iconCss.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => m[1])
    const brandSignatures = {
      'workbuddy-logo.svg': [
        /^<svg[^>]*viewBox="0 0 48 48"/,
        /stop-color="#0EC7A8"/,
        /stop-color="#00C885"/,
        /rx="10\.3579"/,
      ],
      'antigravity-logo.svg': [
        /^<svg[^>]*viewBox="0 0 136 136"/,
        /class="fav-bg"/,
        /fill="#3186FF"/,
      ],
    }
    assert.deepEqual(refs.map((ref) => path.basename(ref)).sort(), Object.keys(brandSignatures).sort(), '两个品牌图片都应被样式表引用')
    for (const ref of refs) {
      assert.doesNotMatch(ref, /^(https?:|data:|\/\/)/, `品牌图片必须是包内文件：${ref}`)
      const file = path.resolve(registryDir, ref)
      assert.ok(file.startsWith(registryDir + path.sep), `品牌图片应放在 registry 目录内：${ref}`)
      assert.ok(fs.existsSync(file), `品牌图片不存在：${ref}`)
      const svg = fs.readFileSync(file, 'utf8')
      for (const signature of brandSignatures[path.basename(ref)]) {
        assert.match(svg, signature, `${ref} 应保留对应官方图标的矢量特征`)
      }
      assert.doesNotMatch(svg, /<script|<image|\son[a-z]+=/i, `${ref} 不得带脚本、事件或位图`)
      assert.doesNotMatch(svg, /(href|src)="(?!#)/, `${ref} 不得有外部引用`)
    }
  })

  it('样式表挂在包的公共入口连通的渲染端模块上，应用启动即全局生效', () => {
    // agentRegistry.js 是纯数据（本文件在 Node 下直接 import 它就是证明），不能引 CSS；
    // 样式由渲染端的 agentRegistryComponents.js 引入
    assert.doesNotMatch(read('packages/agent/src/registry/agentRegistry.js'), /import\s+['"][^'"]+\.css['"]/)
    const components = read('packages/agent/src/registry/agentRegistryComponents.js')
    assert.match(components, /import '\.\/agentIcons\.css'/)
    // 公共入口 → useAgentRegistry → agentRegistryComponents 是静态依赖，所以进的是启动 chunk
    assert.match(read('packages/agent/src/index.js'), /export \{ useAgentRegistry \} from '\.\/registry\/useAgentRegistry\.js'/)
    assert.match(read('packages/agent/src/registry/useAgentRegistry.js'), /from '\.\/agentRegistryComponents\.js'/)
    // 宿主在入口处静态引入公共入口（router.js），工作台标签栏的图标数据也由此而来
    assert.match(read('src/router.js'), /^import \{[^}]*\} from ['"]@mindcraft\/agent['"];?$/m)
  })

  it('宿主层（src/）没有为这些图标改任何东西：不定义类、不引样式表、不引图片', () => {
    for (const file of walk(path.join(ROOT, 'src'))) {
      const source = fs.readFileSync(file, 'utf8')
      const rel = path.relative(ROOT, file).replace(/\\/g, '/')
      for (const a of imageAgents()) {
        for (const cls of a.iconClass.split(/\s+/)) {
          assert.doesNotMatch(source, new RegExp(`\\.${cls}\\s*\\{`), `${rel} 不应定义 agent 包的图标类`)
        }
      }
      assert.doesNotMatch(source, /agentIcons\.css|workbuddy-logo|antigravity-logo/, `${rel} 不应引用 agent 包内部的图标资源`)
    }
  })

  it('每个消费方都成对透传 iconClass / iconStyle（图片型图标的尺寸靠 iconStyle.fontSize）', () => {
    // 模板：<span :class="x.iconClass" :style="x.iconStyle"> —— 同一个元素上必须成对出现
    for (const rel of [
      'packages/agent/src/components/codeHub/index.vue',
      'packages/agent/src/components/codeHub/SharedSettings.vue',
      'packages/agent/src/components/agentCommon/AgentPicker.vue',
      'src/components/workbench/WorkbenchTabs.vue',
    ]) {
      const source = read(rel)
      const bindings = [...source.matchAll(/:class="[^"]*\.iconClass[^"]*"/g)]
      assert.ok(bindings.length >= 1, `${rel} 应渲染 iconClass`)
      for (const m of bindings) {
        const tagStart = source.lastIndexOf('<', m.index)
        const tag = source.slice(tagStart, source.indexOf('>', m.index))
        assert.match(tag, /:style="[^"]*\.iconStyle/, `${rel} 绑定 iconClass 的元素要同时绑定 iconStyle`)
      }
    }
    // 数据透传：iconClass 所在的对象字面量里同时有 iconStyle
    for (const rel of [
      'packages/agent/src/registry/useAgentRegistry.js',
      'packages/agent/src/components/codeHub/useSessionIndex.mjs',
      'packages/agent/src/workbench/agentAdapter.mjs',
      'src/workbench/workbenchShellModel.mjs',
    ]) {
      const lines = read(rel).split(/\r?\n/)
      const hits = lines.map((l, i) => [l, i]).filter(([l]) => /^\s*iconClass:/.test(l))
      assert.ok(hits.length >= 1, `${rel} 应透传 iconClass`)
      for (const [, i] of hits) {
        assert.ok(lines.slice(i, i + 4).some((l) => /^\s*iconStyle:/.test(l)), `${rel} 第 ${i + 1} 行：iconClass 旁要有 iconStyle`)
      }
    }
  })

  it('WorkBuddy 面板不再用旧的 CodeBuddy 字体图标', () => {
    const panelDir = path.join(ROOT, 'packages/agent/src/components/codeBuddy')
    for (const file of walk(panelDir)) {
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /icon-mindcraft-kaifazhepingtai/, path.relative(ROOT, file))
    }
  })
})
