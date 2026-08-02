'use strict'

/**
 * E2E 驱动端口客户端（线 B E2）：把 main 侧 e2eSmokeHook 暴露的 HTTP 驱动
 * 端口封装成 webContents-like 代理，供 tests/e2e/e2e-driver.cjs 直接驱动。
 *
 * 代理实现 webContents 的三个原语（executeJavaScript / capturePage /
 * sendInputEvent），driver 的 findRect/click/type/waitFor/consoleCollect 等
 * 在测试侧组合（E1 设计：driver 只依赖注入的 webContents-like 对象）。
 *
 * 用法：
 *   const driver = require('./e2e-driver.cjs')
 *   const { createWebContentsProxy } = require('./e2e-hook-client.cjs')
 *   const wc = createWebContentsProxy(readyData.driverPort, 'win')
 *   await driver.evalInPage(wc, '1 + 1')
 *   await driver.click(wc, '.bp-tab')
 *   await driver.capturePage(wc, outPath)
 *
 * target：
 *   'win'             → 主 renderer（浏览器模块 chrome DOM 所在）
 *   'preview-active'  → 浏览器模块 active tab 的沙箱 webContents（页面内容）
 */

const RPC_TIMEOUT_MS = 20000

async function rpc(driverPort, body) {
  const response = await fetch(`http://127.0.0.1:${driverPort}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`[e2e-hook-client] rpc ${body.op} → HTTP ${response.status}`)
  const data = await response.json()
  if (!data.ok) throw new Error(`[e2e-hook-client] ${body.op} failed: ${data.error}`)
  return data
}

function createWebContentsProxy(driverPort, target = 'win') {
  return {
    async executeJavaScript(code) {
      const res = await rpc(driverPort, { target, op: 'eval', code })
      return res.result
    },
    async capturePage(rect) {
      const res = await rpc(driverPort, { target, op: 'capture', rect })
      return Buffer.from(res.pngBase64, 'base64')
    },
    sendInputEvent(event) {
      // 返回 promise：driver.input 逐个 await，保证 keyDown/char/keyUp 顺序
      return rpc(driverPort, { target, op: 'input', events: [event] })
    },
  }
}

module.exports = { createWebContentsProxy, rpc }
