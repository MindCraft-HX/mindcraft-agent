const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
} = require('../packages/agent/electron/codebuddy/sessionScan')

function makeTempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-scan-test-'))
  return dir
}

test('projects dir resolves under ~/.codebuddy/projects', () => {
  const dir = getCodebuddyProjectsDir('C:/Users/demo')
  assert.equal(dir.replaceAll('\\', '/'), 'C:/Users/demo/.codebuddy/projects')
})

test('missing projects dir yields an empty session list without throwing', () => {
  const home = makeTempHome()
  const result = scanCodebuddySessions({ homeDir: home })
  assert.deepEqual(result.sessions, [])
  assert.equal(result.projectsDir, path.join(home, '.codebuddy', 'projects'))
})

test('scan discovers jsonl transcripts ordered by mtime with metadata', () => {
  const home = makeTempHome()
  const projectsDir = path.join(home, '.codebuddy', 'projects', 'D--company-temp-codebuddy-p0')
  fs.mkdirSync(projectsDir, { recursive: true })
  const older = path.join(projectsDir, 'aaa-old.jsonl')
  const newer = path.join(projectsDir, 'zzz-new.jsonl')
  fs.writeFileSync(older, '{"type":"message"}\n')
  fs.writeFileSync(newer, '{"type":"message"}\n')
  const now = Date.now()
  fs.utimesSync(older, new Date(now - 5000), new Date(now - 5000))
  fs.utimesSync(newer, new Date(now), new Date(now))
  // 非会话文件应被忽略
  fs.writeFileSync(path.join(projectsDir, 'readme.txt'), 'x')
  fs.mkdirSync(path.join(projectsDir, 'subdir.jsonl.d'), { recursive: true })

  const result = scanCodebuddySessions({ homeDir: home })
  assert.equal(result.sessions.length, 2)
  assert.equal(result.sessions[0].cliSessionId, 'zzz-new', 'newest first')
  assert.equal(result.sessions[1].cliSessionId, 'aaa-old')
  assert.equal(result.sessions[0].projectDir, 'D--company-temp-codebuddy-p0')
  assert.equal(result.sessions[0].size, fs.statSync(newer).size)
  assert.ok(result.sessions[0].mtimeMs >= result.sessions[1].mtimeMs)
})

test('limit caps the returned session count', () => {
  const home = makeTempHome()
  const projectsDir = path.join(home, '.codebuddy', 'projects', 'proj')
  fs.mkdirSync(projectsDir, { recursive: true })
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(projectsDir, `s${i}.jsonl`), '{}')
  const result = scanCodebuddySessions({ homeDir: home, limit: 2 })
  assert.equal(result.sessions.length, 2)
})
