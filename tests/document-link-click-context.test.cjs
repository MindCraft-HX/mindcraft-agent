const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

const markdownIt = read('src/utils/MarkdownIt.js')

assert.ok(
  !markdownIt.includes('openPathCandidateFromElement(fileLink'),
  'MarkdownIt should not open path candidates itself; agentCommon/render owns the global click handler'
)
assert.ok(
  !markdownIt.includes("closest?.('a[data-path-candidate]')"),
  'MarkdownIt should not register a duplicate path-candidate click selector'
)

for (const relativePath of [
  'packages/agent/src/components/claudeCode/components/messages/MessageList.vue',
  'packages/agent/src/components/agentCommon/components/messages/MessageList.vue',
]) {
  const source = read(relativePath)
  assert.ok(source.includes('projectCwd'), `${relativePath} should accept a project cwd fallback`)
  assert.ok(
    source.includes("tab.cwd || projectCwd || ''"),
    `${relativePath} should resolve path context from tab cwd first, then project cwd`
  )
  assert.ok(
    source.includes('data-path-context-source="agent-message"'),
    `${relativePath} should mark rendered paths as agent-message sourced`
  )
}

const mdViewerSource = read('src/components/mdViewer/index.vue')
assert.ok(
  mdViewerSource.includes('data-path-context-source="document-viewer"'),
  'mdViewer should not mark local markdown links as agent-message sourced'
)

for (const relativePath of [
  'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
]) {
  const source = read(relativePath)
  assert.ok(
    /:project-cwd="activeProject\?\.cwd \|\| ''"/.test(source),
    `${relativePath} should pass active project cwd into MessageList`
  )
}
// Claude / CodeX 面板经共用壳渲染 MessageList
const claudeWrapper = read('packages/agent/src/components/claudeCode/index.vue')
assert.ok(claudeWrapper.includes('<CliAgentPanelShell'), 'claudeCode should use the shared shell')
const codexWrapper = read('packages/agent/src/components/codeX/index.vue')
assert.ok(codexWrapper.includes('<CliAgentPanelShell'), 'codeX should use the shared shell')

console.log('document link click context tests passed')
