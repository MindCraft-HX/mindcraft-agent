'use strict'

// 已完成 turn 的 Claude CLI 驻留查询（parked query）管理。
//
// 背景：SDK streaming 模式下，主 turn 的 result/done 送达后 query 不会自动结束，
// 子进程继续驻留（设计上是等待后台收尾事件）。但驻留期间子进程持有整个项目目录的
// 文件 watcher 与内存，App 长时间运行时多个会话的驻留进程会持续累积。
//
// 本模块将这类"已完成但未关闭"的 query 登记为 parked，由 reaper 定时回收：
//   - 闲置超过 idleMs 且无活跃后台任务 → close 子进程
//   - 同 chatKey 开始新查询 / 会话被删除 / 运行时重置 → 立即 close
// 关闭后下一条消息走既有的 resume 路径重建进程，行为与现状一致。
//
// 后台任务保护：hasActiveTasks() 为 true 时绝不回收（后台任务仍依赖该进程推送通知）。

function createParkedQueryRegistry({
  idleMs = 10 * 60 * 1000,
  reapIntervalMs = 60 * 1000,
  log = () => {},
  now = () => Date.now(),
} = {}) {
  const parked = new Map() // chatKey -> { query, abortController, tracker, runId, parkedAt }

  function closeEntry(chatKey, entry, reason) {
    parked.delete(chatKey)
    try { entry?.abortController?.abort?.() } catch (_) {}
    try { entry?.query?.close?.() } catch (_) {}
    if (reason) log(`chatKey=${String(chatKey || '').slice(-8)} 原因: ${reason}`)
    return true
  }

  // 登记驻留 query。同 chatKey 已存在时先关旧的（防御性，正常不会发生）。
  function park(chatKey, entry) {
    if (!chatKey || !entry?.query) return false
    const existing = parked.get(chatKey)
    if (existing) closeEntry(chatKey, existing, '被新完成的查询替换')
    parked.set(chatKey, {
      query: entry.query,
      abortController: entry.abortController || null,
      tracker: entry.tracker || null,
      runId: entry.runId || '',
      parkedAt: now(),
    })
    return true
  }

  // 立即关闭指定 chatKey 的驻留 query（新查询开始 / 会话删除 / 运行时重置）。
  function close(chatKey, reason = '') {
    const entry = parked.get(chatKey)
    if (!entry) return false
    return closeEntry(chatKey, entry, reason)
  }

  function closeAll(reason = '') {
    let count = 0
    for (const chatKey of [...parked.keys()]) {
      if (close(chatKey, reason)) count += 1
    }
    return count
  }

  // query 的消息循环已自行结束（子进程已退出）时同步移除登记，避免重复 close。
  // 仅在 runId 匹配时移除，防止误删新登记的条目。
  function untrack(chatKey, runId) {
    const entry = parked.get(chatKey)
    if (!entry) return false
    if (runId && entry.runId !== runId) return false
    parked.delete(chatKey)
    return true
  }

  function has(chatKey) {
    return parked.has(chatKey)
  }

  function size() {
    return parked.size
  }

  // 到期检查一次。返回本次回收数量。后台任务活跃的条目跳过。
  function reapIdle() {
    const ts = now()
    let reaped = 0
    for (const [chatKey, entry] of [...parked.entries()]) {
      if (ts - entry.parkedAt < idleMs) continue
      if (entry.tracker?.hasActiveTasks?.()) continue
      if (closeEntry(chatKey, entry, `闲置超过 ${Math.round(idleMs / 60000)} 分钟`)) reaped += 1
    }
    return reaped
  }

  // 启动定时回收。返回停止函数。unref 避免阻止进程退出。
  function startReaper() {
    const timer = setInterval(reapIdle, reapIntervalMs)
    timer.unref?.()
    return () => clearInterval(timer)
  }

  return {
    park,
    close,
    closeAll,
    untrack,
    has,
    size,
    reapIdle,
    startReaper,
  }
}

module.exports = {
  createParkedQueryRegistry,
}
