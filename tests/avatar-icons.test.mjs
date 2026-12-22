import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { claudePanelProfile } from '../packages/agent/src/components/claudeCode/panelProfile.mjs'
import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const exists = relative => fs.existsSync(path.join(ROOT, relative))

const ESSENTIAL_CSS = [
  'src/assets/iconfont/iconfont.css',
  'src/assets/iconfont_floatwin/iconfont.css',
  'packages/agent/src/registry/agentIcons.css',
]
const FRAMEWORK_CLASSES = new Set(['icon', 'iconfont', 'mindcraft-flow-win-iconfont'])

function definedFontGlyph(css, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rule = new RegExp(`\\.${escaped}:{1,2}before\\s*\\{[^}]*content:\\s*["'][^"']+["'][^}]*\\}`)
  return rule.test(css)
}

function definedImageIcon(css, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\.${escaped}\\s*\\{[^}]*width:\\s*1em;[^}]*height:\\s*1em;`, 's').test(css)
}

test('all four panel profiles declare an iconClass whose CSS classes resolve to loaded fonts or bundled brand assets', () => {
  const profiles = [
    ['Claude Code', claudePanelProfile],
    ['Codex', codexPanelProfile],
    ['Antigravity', antigravityPanelProfile],
    ['WorkBuddy', codeBuddyPanelProfile],
  ]
  const cssAll = ESSENTIAL_CSS.filter(exists).map(read).join('\n')
  const agentIconsCss = read('packages/agent/src/registry/agentIcons.css')
  // Both icon font stacks are imported globally at app startup, and their font files exist.
  const mainJs = read('src/main.js')
  assert.match(mainJs, /import ['"]\.\/assets\/iconfont\/iconfont\.css['"]/)
  assert.match(mainJs, /import ['"]\.\/assets\/iconfont_floatwin\/iconfont\.css['"]/)
  const mainFontCss = read('src/assets/iconfont/iconfont.css')
  const floatwinFontCss = read('src/assets/iconfont_floatwin/iconfont.css')
  assert.match(mainFontCss, /@font-face\s*\{[^}]*font-family:\s*"iconfont"/s)
  assert.match(floatwinFontCss, /@font-face\s*\{[^}]*font-family:\s*"mindcraft-flow-win-iconfont"/s)
  for (const fontFile of [
    'src/assets/iconfont/iconfont.woff2',
    'src/assets/iconfont/iconfont.woff',
    'src/assets/iconfont/iconfont.ttf',
    'src/assets/iconfont_floatwin/iconfont.woff2',
    'src/assets/iconfont_floatwin/iconfont.woff',
    'src/assets/iconfont_floatwin/iconfont.ttf',
  ]) {
    assert.ok(exists(fontFile), `font file exists: ${fontFile}`)
  }

  for (const [name, profile] of profiles) {
    const iconClass = String(profile.iconClass || '').trim()
    assert.ok(iconClass, `${name} profile declares iconClass`)
    for (const cls of iconClass.split(/\s+/)) {
      if (FRAMEWORK_CLASSES.has(cls)) continue
      if (cls.startsWith('agent-icon-')) {
        assert.ok(definedImageIcon(agentIconsCss, cls), `${name} image icon .${cls} is defined in agentIcons.css`)
        const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const blocks = [...agentIconsCss.matchAll(new RegExp(`\\.${escaped}(?:::before|:before)?\\s*\\{[^}]*\\}`, 'g'))].map(m => m[0]).join('\n')
        const url = blocks.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/)?.[1]
        assert.ok(url, `${name} image icon references an asset`)
        assert.ok(exists(path.posix.join('packages/agent/src/registry', url)), `${name} asset exists: ${url}`)
      } else {
        assert.ok(definedFontGlyph(cssAll, cls), `${name} glyph .${cls} has a content rule in global icon CSS`)
      }
    }
  }
})

test('Codex panel profile icon-mindcraft-codex1 resolves to the loaded ChatGPT/OpenAI brand glyph', () => {
  assert.equal(codexPanelProfile.iconClass, 'mindcraft-flow-win-iconfont icon-mindcraft-codex1')
  const floatwinCss = read('src/assets/iconfont_floatwin/iconfont.css')
  const mainCss = read('src/assets/iconfont/iconfont.css')
  const rule = floatwinCss.match(/\.icon-mindcraft-codex1:before\s*\{([^}]*)\}/)
  assert.ok(rule, '.icon-mindcraft-codex1:before rule exists')
  assert.match(rule[1], /content:\s*"\\e6a5"/, 'Codex glyph uses the existing ChatGPT/OpenAI codepoint')
  assert.match(rule[1], /font-family:\s*"iconfont"\s*!important/, 'glyph renders with the loaded main iconfont family')
  // The referenced codepoint is defined in the main iconfont CSS as .icon-ChatGPT, and the font is
  // globally loaded (src/main.js imports both CSS files) — not a dangling class like the old icon-codex.
  assert.match(mainCss, /\.icon-ChatGPT:before\s*\{[^}]*content:\s*"\\e6a5"/)
  assert.match(read('src/main.js'), /iconfont\/iconfont\.css/)
  assert.equal(codexPanelProfile.iconClass.includes('icon-codex'), false)
})

test('shared message components receive the provider avatar class from panelProfile without hardcoded provider branches', () => {
  const bubble = read('packages/agent/src/components/agentCommon/components/messages/AssistantMessageBubble.vue')
  const item = read('packages/agent/src/components/agentCommon/components/messages/MessageItem.vue')
  const list = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')

  // Old iconMap pointed at non-existent .icon-codex / .icon-agent classes; remove provider branches entirely.
  assert.doesNotMatch(bubble, /icon-codex|icon-agent/)
  assert.doesNotMatch(bubble, /iconMap|colorMap/)
  assert.doesNotMatch(bubble, /'claude code'|'codex'|'codebuddy'|'antigravity'/)
  assert.match(bubble, /avatarClass:\s*\{\s*type:\s*String,\s*default:\s*''\s*\}/)
  assert.equal(bubble.includes("DEFAULT_AVATAR_CLASS = 'icon iconfont icon-ChatGPT'"), true)
  assert.match(bubble, /:class="\['assistant-avatar', avatarClassResolved\]"/)
  assert.match(bubble, /String\(props\.avatarClass \|\| ''\)\.trim\(\) \|\| DEFAULT_AVATAR_CLASS/)

  // MessageList: prop + pass-through; defaults remain on the legacy class names tested elsewhere.
  assert.match(list, /assistantAvatarClass:\s*\{\s*type:\s*String,\s*default:\s*''\s*\}/)
  assert.match(list, /:avatar-class="assistantAvatarClass"/)
  assert.match(list, /<div class="assistant-avatar" :class="thinkingAvatarClass"><\/div>/)

  // MessageItem: prop + pass-through to the shared AssistantMessageBubble.
  assert.match(item, /avatarClass:\s*\{\s*type:\s*String,\s*default:\s*''\s*\}/)
  assert.match(item, /<AssistantMessageBubble :msg="msg" :avatar-class="avatarClass" \/>/)

  // Shell passes the profile icon class to both the thinking row and assistant bubbles.
  assert.match(shell, /:thinking-avatar-class="profile\.iconClass"/)
  assert.match(shell, /:assistant-avatar-class="profile\.iconClass"/)

  // Claude passes its custom MessageItem explicitly to CliAgentPanelShell and absorbs avatarClass prop (Claude keeps its own bubble icon).
  assert.match(read('packages/agent/src/components/claudeCode/index.vue'), /:message-item-component="ClaudeMessageItem"/)
  assert.match(read('packages/agent/src/components/claudeCode/components/messages/MessageItem.vue'), /avatarClass:\s*\{\s*type:\s*String,\s*default:\s*''\s*\}/)
  // Claude's own assistant bubble still uses the existing valid Claude glyph.
  assert.match(read('packages/agent/src/components/claudeCode/components/messages/AssistantMessageBubble.vue'), /icon-mindcraft-claude1/)
})

test('changed message components compile without template/script errors', () => {
  for (const rel of [
    'packages/agent/src/components/agentCommon/components/messages/MessageList.vue',
    'packages/agent/src/components/agentCommon/components/messages/MessageItem.vue',
    'packages/agent/src/components/agentCommon/components/messages/AssistantMessageBubble.vue',
    'packages/agent/src/components/claudeCode/index.vue',
  ]) {
    const filename = path.join(ROOT, rel)
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [], rel)
    const script = compileScript(descriptor, { id: `avatar-icon-${path.basename(rel)}` })
    assert.ok(script, rel)
    const template = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: `avatar-icon-${path.basename(rel)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], rel)
  }
})
