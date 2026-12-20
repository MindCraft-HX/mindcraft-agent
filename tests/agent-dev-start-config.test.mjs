import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const viteConfig = fs.readFileSync(path.join(root, 'vite.config.js'), 'utf8')
const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8')

test('vite dev dependency scan is limited to the app entry html', () => {
  assert.match(
    viteConfig,
    /optimizeDeps\s*:\s*\{[\s\S]*?entries\s*:\s*\[\s*['"]index\.html['"]\s*\]/,
    'optimizeDeps.entries must pin index.html so the dev scan does not glob local scratch HTML under the repo root',
  )
})

test('vite watcher ignores local scratch directories with large fixtures or junctions', () => {
  for (const dir of ['.claude', 'test-results', 'docs']) {
    assert.ok(
      viteConfig.includes(`'**/${dir}/**'`),
      `server.watch.ignored must exclude ${dir} so the dev watcher does not traverse scratch fixtures`,
    )
  }
})

test('dev DevTools auto-open waits until the main page finished loading', () => {
  assert.match(
    mainSource,
    /if \(NODE_ENV === 'development'\) \{\s*win\.webContents\.once\('did-finish-load', \(\) => \{[\s\S]*?openDevTools\(\{ mode: 'detach' \}\)/,
    'DevTools must open from did-finish-load, not synchronously alongside the main renderer bootstrap',
  )

  const createWindowStart = mainSource.indexOf('function createWindow()')
  assert.ok(createWindowStart > -1, 'electron/main.js must define createWindow')
  const firstLoadStart = mainSource.indexOf('win.loadURL(initUrl)', createWindowStart)
  assert.ok(firstLoadStart > createWindowStart, 'electron/main.js must call win.loadURL(initUrl)')
  const beforeLoad = mainSource.slice(createWindowStart, firstLoadStart)
  assert.ok(
    !beforeLoad.includes("openDevTools({ mode: 'detach' })"),
    'DevTools must not be opened synchronously before the main page starts loading',
  )
})
