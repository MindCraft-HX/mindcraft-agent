/**
 * T1 spike 入口（设计 6.5）：node-pty 必须在 Electron utilityProcess
 * （不是系统 Node、也不是 Electron main）中真实加载和工作。
 *
 * 运行：npx electron tools/spike-node-pty.cjs
 * 退出码：0 = PASS，非 0 = FAIL/TIMEOUT。
 */
const { app, utilityProcess } = require('electron')
const path = require('node:path')

const TIMEOUT_MS = 40000

app.whenReady().then(() => {
  const hostPath = path.join(__dirname, 'spike-pty-host.cjs')
  const child = utilityProcess.fork(hostPath, [], {
    stdio: 'pipe',
    serviceName: 'node-pty-spike',
  })

  let out = ''
  child.stdout.on('data', d => {
    out += d
    process.stdout.write(d)
  })
  child.stderr.on('data', d => process.stderr.write(d))

  const timer = setTimeout(() => {
    console.error('[spike] TIMEOUT waiting for host exit')
    try { child.kill() } catch {}
    app.exit(2)
  }, TIMEOUT_MS)

  child.on('exit', code => {
    clearTimeout(timer)
    const pass = out.includes('SPIKE_RESULT:PASS')
    console.log(`[spike] host exit code=${code} verdict=${pass ? 'PASS' : 'FAIL'}`)
    app.exit(pass && code === 0 ? 0 : 1)
  })
})
