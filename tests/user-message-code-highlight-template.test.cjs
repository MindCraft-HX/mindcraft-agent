const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')

test('all four providers converge on shared UserMessageBubble with solid in-place code panel tokens across themes', () => {
  const sharedBubblePath = path.join(
    repoRoot,
    'packages/agent/src/components/agentCommon/components/messages/UserMessageBubble.vue',
  )
  const legacyClaudeBubblePath = path.join(
    repoRoot,
    'packages/agent/src/components/claudeCode/components/messages/UserMessageBubble.vue',
  )
  const claudeMessageItemPath = path.join(
    repoRoot,
    'packages/agent/src/components/claudeCode/components/messages/MessageItem.vue',
  )

  assert.equal(fs.existsSync(legacyClaudeBubblePath), false, 'Claude private UserMessageBubble copy must stay deleted')
  const claudeMessageItem = fs.readFileSync(claudeMessageItemPath, 'utf8')
  assert.match(
    claudeMessageItem,
    /import UserMessageBubble from '\.\.\/\.\.\/\.\.\/agentCommon\/components\/messages\/UserMessageBubble\.vue'/,
    'Claude MessageItem must reuse shared UserMessageBubble',
  )

  const source = fs.readFileSync(sharedBubblePath, 'utf8')
  assert.doesNotMatch(source, /splitTextAndCode/, 'UserMessageBubble must not strip fenced code blocks out of body text')
  assert.doesNotMatch(source, /\.code-card\b/, 'UserMessageBubble must not render detached top code-card wrappers')
  assert.doesNotMatch(source, /(?<![\w-])width:\s*78%/, 'code blocks inside user bubble must not leave 22% horizontal gap')
  assert.match(source, /\.user-bubble\s+:deep\(\.code-block\)/, 'in-place code blocks must be styled inside .user-bubble')
  assert.match(source, /--cc-user-code-panel-bg/, 'in-place code blocks must use solid theme code panel background token')
  assert.match(source, /\.user-bubble\s+:deep\(\.code-block \.hljs-keyword\)\s*\{\s*color:\s*var\(--cc-hljs-keyword\)/, 'solid code panel must use high-contrast theme hljs tokens')
  assert.doesNotMatch(source, /\.user-msg\s+:deep\(\.code-block \.hljs-keyword\)/, 'hljs overrides must stay scoped to .user-bubble')

  const themes = ['cc-theme-dark.css', 'cc-theme-blue.css', 'cc-theme-brown.css', 'cc-theme-light.css']
  for (const themeFile of themes) {
    const css = fs.readFileSync(path.join(repoRoot, 'src/styles', themeFile), 'utf8')
    assert.match(css, /--cc-user-code-panel-bg:\s*#[0-9a-fA-F]{6};/, `${themeFile} must define solid --cc-user-code-panel-bg`)
    assert.match(css, /--cc-user-code-panel-header-bg:\s*#[0-9a-fA-F]{6};/, `${themeFile} must define solid --cc-user-code-panel-header-bg`)
    assert.match(css, /--cc-user-code-panel-border:/, `${themeFile} must define --cc-user-code-panel-border`)
  }
})
