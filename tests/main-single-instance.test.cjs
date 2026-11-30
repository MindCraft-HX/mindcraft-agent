const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

// main.js 是线性启动脚本，无法在纯 node 下 require：这里对源码做结构断言
// （与 claude-settings-boundary / auto-update-install-exit 同风格），
// 真实行为由 tests/e2e/repro-md-associated-open-second-instance.cjs 在打包件上验证。
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')

function lockBlock() {
  const start = mainSource.indexOf('const gotTheLock = app.requestSingleInstanceLock();')
  assert.notEqual(start, -1, 'expected main.js to take the single instance lock')
  const end = mainSource.indexOf('queueAssociatedMarkdown(process.argv)', start)
  assert.ok(end > start, 'expected the first-launch association scan after the lock block')
  return mainSource.slice(start, end)
}

test('an instance denied the lock exits immediately instead of booting a second copy of the app', () => {
  const block = lockBlock()
  const deniedBranch = block.slice(0, block.indexOf('} else {'))

  assert.match(deniedBranch, /app\.exit\(0\);/, 'the forwarding instance must terminate synchronously')
  assert.doesNotMatch(deniedBranch, /^\s*app\.quit\(/m, 'app.quit() lets the rest of main.js boot (window, settings flush, DB export)')
  assert.match(
    deniedBranch,
    /logRunLifecycleEvent\('main:second-instance-forwarded', describeForwardedLaunch\(/,
    'forwarded launches must leave an attributable lifecycle event',
  )
})

test('the primary instance opens the forwarded markdown document and records what arrived', () => {
  const block = lockBlock()
  const handlerStart = block.indexOf('app.on("second-instance"')
  assert.notEqual(handlerStart, -1, 'expected the primary to listen for second-instance')
  const handler = block.slice(handlerStart)

  assert.match(
    handler,
    /queueAssociatedMarkdown\(commandLine, workingDirectory\)/,
    'the document must be resolved against the launching working directory',
  )
  assert.match(
    handler,
    /logRunLifecycleEvent\('main:second-instance', describeForwardedLaunch\(commandLine, filePath\)\)/,
  )
  assert.match(handler, /openQueuedAssociatedMarkdown\(\)/)
})

test('forwarded-launch logging records argument shapes only, never raw arguments', () => {
  const start = mainSource.indexOf('function describeForwardedLaunch(')
  const body = mainSource.slice(start, mainSource.indexOf('\n}', start))
  assert.match(body, /argKinds: args\.map\(describeArgumentKind\)\.join\(','\)/)
  assert.match(body, /doc: recognizedPath \|\| ''/)
  assert.doesNotMatch(body, /args\.join\(|JSON\.stringify\(args/, 'raw command line must not reach the lifecycle log')
})

test('main window navigation opens local markdown documents in-app instead of handing them to the OS', () => {
  const start = mainSource.indexOf('app.on("web-contents-created", (event, contents) => {')
  assert.notEqual(start, -1)
  const block = mainSource.slice(start, mainSource.indexOf('// 主题持久化', start))

  for (const eventName of ['new-window', 'will-navigate']) {
    assert.ok(
      block.includes(`contents.on("${eventName}", handleMainWindowNavigation)`),
      `expected ${eventName} to go through the shared handler`,
    )
  }
  // 拦截在先，且只有现存的 .md/.markdown 才转应用内查看器
  assert.match(block, /event\.preventDefault\(\);[\s\S]*resolveMarkdownFileUrl\(url\)/)
  assert.match(block, /openMdInMain\(\{ filePath: markdownPath, name: path\.basename\(markdownPath\) \}\)/)
  assert.match(block, /openExternalUrl\(url\)/, 'non-markdown navigations keep the hand-off to the system')
  assert.doesNotMatch(block, /shell\.openExternal\(url\);/, 'raw openExternal rejects when no handler exists')
  assert.match(mainSource, /function openExternalUrl\(url\) \{[\s\S]*shell\.openExternal\(url\)\.catch\(/)
})
