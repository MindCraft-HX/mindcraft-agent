import test from 'node:test'
import assert from 'node:assert/strict'

import {
  capCodebuddyHistoryMessages,
  composeCodebuddyHistoryTail,
  composeCodebuddyHistoryWithPrefix,
  createHeldCodebuddyStream,
  isCodebuddyHistoryCropped,
  mergeOlderDiskHistory,
} from '../packages/agent/src/components/codeBuddy/utils/codebuddyHistoryHydration.mjs'

/**
 * 历史水合的纯逻辑（上线前审查 P3-9）。
 *
 * 场景：扫描出来 / 编排物化的会话是懒加载的；GET_SESSION 的结果回来之前，会话里已经
 * 先有了新消息（编排的指令气泡比结果先到）。运行中以内存为准，旧历史接不上；之后内存
 * 非空又不再触发懒加载——旧历史在面板里就一直缺失。规则：只把更早的磁盘历史接到内存
 * 消息前面，内存消息一条不动。
 */

let id = 0
const user = (text, extra = {}) => ({ id: ++id, role: 'user', text, content: [{ type: 'text', text }], images: [], files: [], ...extra })
const assistant = (text) => ({ id: ++id, role: 'assistant', text })
const tool = () => ({ id: ++id, role: 'tool', toolName: 'shell', status: 'done' })
const notice = (text) => ({ id: ++id, role: 'system', text })

// 磁盘上的完整会话：3 轮
const disk = () => [
  user('第一问'), assistant('答一'), tool(),
  user('第二问'), tool(), assistant('答二'),
  user('第三问'), assistant('答三'),
]
const texts = (messages) => messages.map(m => m.role === 'user' ? `U:${m.text}` : m.role)

test('P3-9: 内存里只有新一轮时，更早的轮次接到前面（编排指令气泡先于加载结果的场景）', () => {
  const memory = [user('第三问'), assistant('答三')]
  const snapshot = disk()
  const merged = mergeOlderDiskHistory(memory, snapshot)

  assert.equal(merged.status, 'prepended')
  // 第 3 个用户轮次之前的内容：前两轮连同工具卡
  assert.deepEqual(texts(merged.prepend), ['U:第一问', 'assistant', 'tool', 'U:第二问', 'tool', 'assistant'])
  // 拼起来就是完整会话；内存消息原样排在后面
  assert.deepEqual(texts([...merged.prepend, ...memory]), texts(snapshot))
})

test('P3-9: 内存消息不被修改，返回的是新数组', () => {
  const memory = [user('第三问'), assistant('答三')]
  const memoryBefore = JSON.stringify(memory)
  const snapshot = disk()
  const diskBefore = JSON.stringify(snapshot)
  const merged = mergeOlderDiskHistory(memory, snapshot)

  assert.notEqual(merged.prepend, snapshot)
  assert.equal(JSON.stringify(memory), memoryBefore)
  assert.equal(JSON.stringify(snapshot), diskBefore)
  merged.prepend.push({ role: 'assistant', text: 'x' })
  assert.equal(JSON.stringify(snapshot), diskBefore)
})

test('P3-9: 内存里没有用户轮次（只有一条系统提示）时，磁盘内容整个接到前面', () => {
  const memory = [notice('⚠️ 这张图片没有随指令一起发送')]
  const merged = mergeOlderDiskHistory(memory, disk())
  assert.equal(merged.status, 'prepended')
  assert.equal(merged.prepend.length, 8)
})

test('P3-9: 内存消息前面夹着系统提示不影响按轮次对位', () => {
  const memory = [notice('⚠️ 图片没带上'), user('第三问'), assistant('答三')]
  const merged = mergeOlderDiskHistory(memory, disk())
  assert.equal(merged.status, 'prepended')
  assert.equal(merged.prepend.length, 6)
  assert.deepEqual(texts([...merged.prepend, ...memory]), ['U:第一问', 'assistant', 'tool', 'U:第二问', 'tool', 'assistant', 'system', 'U:第三问', 'assistant'])
})

test('P3-9: 磁盘还没记到内存里的轮次时不接（transcript 落盘有延迟），调用方稍后再试', () => {
  // 内存里 4 轮、磁盘上只记到 3 轮
  const memory = [user('第一问'), user('第二问'), user('第三问'), user('第四问')]
  const merged = mergeOlderDiskHistory(memory, disk())
  assert.deepEqual(merged, { status: 'disk_behind', prepend: [] })

  // 磁盘记到第 3 轮之后才对得上：更早的 2 轮接上
  const caughtUp = mergeOlderDiskHistory([user('第三问'), user('第四问')], [...disk(), user('第四问'), assistant('答四')])
  assert.deepEqual(texts(caughtUp.prepend), ['U:第一问', 'assistant', 'tool', 'U:第二问', 'tool', 'assistant'])

  // 内存里有 3 轮、磁盘上只有 2 轮
  assert.equal(mergeOlderDiskHistory([user('a'), user('b'), user('c')], [user('x'), user('y')]).status, 'disk_behind')
})

test('P3-9: 磁盘上没有更早的轮次时什么都不接', () => {
  const oneTurn = [user('只有一轮'), assistant('答')]
  assert.deepEqual(mergeOlderDiskHistory([{ ...user('只有一轮'), id: 99 }], oneTurn), { status: 'nothing_older', prepend: [] })
  assert.deepEqual(mergeOlderDiskHistory([], []), { status: 'nothing_older', prepend: [] })
})

test('B3-4: 重复的短指令按最长连续后缀对位，不会接重', () => {
  const repeated = [user('继续'), assistant('一'), user('继续'), assistant('二'), user('继续'), assistant('三')]
  const memory = [user('继续'), assistant('三')]
  const merged = mergeOlderDiskHistory(memory, repeated)
  assert.deepEqual(texts(merged.prepend), ['U:继续', 'assistant', 'U:继续', 'assistant'])
  assert.equal(texts([...merged.prepend, ...memory]).filter(t => t === 'U:继续').length, 3)
})

test('B3-4: 旧数据里未接收的唯一文本前缀不会挤掉更早历史', () => {
  // 旧版本发送被拒时也保留气泡，但没有专用标记；磁盘上没有这一轮
  const memory = [user('被拒的那条'), user('第三问'), assistant('答三')]
  const merged = mergeOlderDiskHistory(memory, disk())
  assert.equal(merged.status, 'prepended')
  // 后缀「第三问」对齐磁盘尾部，前两轮都接上，被拒气泡仍原样留在内存
  assert.deepEqual(texts(merged.prepend), ['U:第一问', 'assistant', 'tool', 'U:第二问', 'tool', 'assistant'])
  assert.deepEqual(texts([...merged.prepend, ...memory]).filter(t => t.startsWith('U:')), ['U:第一问', 'U:第二问', 'U:被拒的那条', 'U:第三问'])
})

test('B3-4: 明确标记的未接收气泡在前缀 / 中间 / 末尾都不参与对位', () => {
  const rejected = (text) => user(text, { _codebuddyNotAccepted: true })
  const middle = mergeOlderDiskHistory([
    user('第二问'), rejected('中间未接收'), user('第三问'), assistant('答三'),
  ], disk())
  assert.equal(middle.status, 'prepended')
  assert.deepEqual(texts(middle.prepend), ['U:第一问', 'assistant', 'tool'])

  const trailing = mergeOlderDiskHistory([
    user('第三问'), assistant('答三'), rejected('末尾未接收'),
  ], disk())
  assert.equal(trailing.status, 'prepended')
  assert.deepEqual(texts(trailing.prepend), ['U:第一问', 'assistant', 'tool', 'U:第二问', 'tool', 'assistant'])

  const onlyRejected = mergeOlderDiskHistory([rejected('唯一一条未接收')], disk())
  assert.equal(onlyRejected.status, 'prepended')
  assert.equal(onlyRejected.prepend.length, 8)
})

test('B3-4: 磁盘落后或内容不同不能按相同轮数误认为已加载', () => {
  const memory = [user('指令一'), assistant('回复一'), user('指令二'), assistant('回复二')]
  const behind = [user('更早'), assistant('旧回复'), user('指令一'), assistant('回复一')]
  assert.deepEqual(mergeOlderDiskHistory(memory, behind), { status: 'disk_behind', prepend: [] })

  const unrelatedSameCount = [user('旧问题一'), assistant('旧答一'), user('旧问题二'), assistant('旧答二')]
  assert.deepEqual(mergeOlderDiskHistory(memory, unrelatedSameCount), { status: 'disk_behind', prepend: [] })

  // 未匹配前缀也出现在待接磁盘里时，跳过它会重复，必须保守等待
  const ambiguous = [user('第一问'), user('本地未接收'), user('第三问')]
  assert.equal(mergeOlderDiskHistory(ambiguous, disk()).status, 'disk_behind')
})

test('B3-4: 轮次按可见用户消息收集；系统标签归一后比较，附件-only 不猜接点', () => {
  const tagOnly = user('<system-reminder>环境信息</system-reminder>')
  const withImage = user('', { content: [{ type: 'image', source: { type: 'base64', data: 'AAAA' } }] })

  const snapshot = [user('第一问'), tagOnly, assistant('答一'), withImage, assistant('图片看过了')]
  const memory = [{ ...withImage, id: 500 }, { ...assistant('图片看过了'), id: 501 }]
  // 最新内存轮次只有附件，历史映射也可能丢失附件细节，无法证明它对应磁盘哪一轮
  assert.deepEqual(mergeOlderDiskHistory(memory, snapshot), { status: 'disk_behind', prepend: [] })

  // 有文本时附件不影响比较；系统上下文标签与换行差异不应制造假的不匹配
  const diskText = user('<system-reminder>环境信息</system-reminder>\r\n第三问')
  const memoryText = user('第三问')
  const aligned = mergeOlderDiskHistory([memoryText], [user('第一问'), assistant('答一'), diskText, assistant('答三')])
  assert.equal(aligned.status, 'prepended')
  assert.deepEqual(texts(aligned.prepend), ['U:第一问', 'assistant'])
})

test('P3-9: 入参不是数组时按空处理，不抛错', () => {
  assert.deepEqual(mergeOlderDiskHistory(undefined, null), { status: 'nothing_older', prepend: [] })
  const merged = mergeOlderDiskHistory(undefined, disk())
  assert.equal(merged.status, 'prepended')
  assert.equal(merged.prepend.length, 8)
  assert.equal(mergeOlderDiskHistory([user('a')], 'nope').status, 'disk_behind')
})

// ---------------------------------------------------------------------------
// 界面只保留最近 MAX_MESSAGES 条
// ---------------------------------------------------------------------------

test('P3-9: 是否「只显示了尾部」——transcript 被截断，或磁盘消息多于界面保留的条数', () => {
  assert.equal(isCodebuddyHistoryCropped({ diskMessageCount: 10, shownCount: 10, truncated: false }), false)
  assert.equal(isCodebuddyHistoryCropped({ diskMessageCount: 100, shownCount: 60, truncated: false }), true)
  assert.equal(isCodebuddyHistoryCropped({ diskMessageCount: 10, shownCount: 10, truncated: true }), true)
  assert.equal(isCodebuddyHistoryCropped(), false)
  assert.equal(isCodebuddyHistoryCropped({ diskMessageCount: 0, shownCount: 0, truncated: undefined }), false)
})

test('P3-9: 内存为空时采用磁盘尾部——放不下就截尾并加提示，提示占一个名额', () => {
  id = 0
  const messages = Array.from({ length: 5 }, (_, i) => assistant(`m${i + 1}`))
  const hint = notice('更早的对话没有显示')

  const whole = composeCodebuddyHistoryTail({ disk: messages })
  assert.deepEqual(whole.map(m => m.text), ['m1', 'm2', 'm3', 'm4', 'm5'])
  assert.notEqual(whole, messages)

  const tail = composeCodebuddyHistoryTail({ disk: messages, limit: 3 })
  assert.deepEqual(tail.map(m => m.text), ['m3', 'm4', 'm5'])

  const withHint = composeCodebuddyHistoryTail({ disk: messages, notice: hint, limit: 3 })
  assert.equal(withHint.length, 3)
  assert.deepEqual(withHint.map(m => m.text), ['更早的对话没有显示', 'm4', 'm5'])

  // 名额只有 1 个：只放提示
  assert.deepEqual(composeCodebuddyHistoryTail({ disk: messages, notice: hint, limit: 1 }).map(m => m.text), ['更早的对话没有显示'])
})

test('P3-9: 内存已有消息时——提示 + 放得下的最后一段更早历史 + 内存消息原样', () => {
  id = 0
  const memory = [user('第三问'), assistant('答三')]
  const older = Array.from({ length: 5 }, (_, i) => assistant(`o${i + 1}`))
  const hint = notice('更早的对话没有显示')

  const all = composeCodebuddyHistoryWithPrefix({ memory, older })
  assert.deepEqual(all.map(m => m.text), ['o1', 'o2', 'o3', 'o4', 'o5', '第三问', '答三'])
  // 内存消息是同一个对象（不是副本），一条不动
  assert.equal(all[5], memory[0])
  assert.equal(all[6], memory[1])

  // limit 5：内存占 2、提示占 1，更早的历史只放得下最后 2 条
  const limited = composeCodebuddyHistoryWithPrefix({ memory, older, notice: hint, limit: 5 })
  assert.deepEqual(limited.map(m => m.text), ['更早的对话没有显示', 'o4', 'o5', '第三问', '答三'])

  // 内存已经占满：一条更早的都放不下，不能因为 slice(-0) 把整段接进去
  const full = composeCodebuddyHistoryWithPrefix({ memory, older, limit: 2 })
  assert.equal(full.length, 2)
  const fullWithHint = composeCodebuddyHistoryWithPrefix({ memory, older, notice: hint, limit: 2 })
  // B3-3：提示也占名额；内存本身已满时从最旧的一条让位，总数不能变成 limit + 1
  assert.deepEqual(fullWithHint.map(m => m.text), ['更早的对话没有显示', '答三'])
  assert.equal(fullWithHint.length, 2)

  // 没有更早的历史、也不需要提示：原样返回内存
  assert.deepEqual(composeCodebuddyHistoryWithPrefix({ memory, older: [] }).map(m => m.text), ['第三问', '答三'])
  assert.deepEqual(composeCodebuddyHistoryWithPrefix({ memory: [], older: [] }), [])
})

test('B3-2: trimming keeps a leading cropped-history notice and still enforces the limit', () => {
  const hint = { ...notice('更早的对话没有显示'), _codebuddyHistoryCroppedNotice: true }
  const messages = [hint, user('旧问题'), assistant('旧回答'), user('新问题'), assistant('新回答')]

  const trimmed = capCodebuddyHistoryMessages(messages, 4)
  assert.deepEqual(trimmed.map(m => m.text), ['更早的对话没有显示', '旧回答', '新问题', '新回答'])
  assert.equal(trimmed[0], hint, '提示对象保留，不会被当成普通旧消息裁掉')
  assert.equal(messages.length, 5, '纯函数不修改输入')
  assert.notEqual(trimmed, messages)

  // 没有提示时维持原行为：只留尾部
  assert.deepEqual(capCodebuddyHistoryMessages(messages.slice(1), 2).map(m => m.text), ['新问题', '新回答'])
  // 普通 system 提示没有专用标记，不享受保留待遇
  const ordinary = [notice('普通系统提示'), ...messages.slice(1)]
  assert.deepEqual(capCodebuddyHistoryMessages(ordinary, 2).map(m => m.text), ['新问题', '新回答'])
  // 边界：只剩提示一个名额；limit 0 则什么都不留
  assert.deepEqual(capCodebuddyHistoryMessages(messages, 1).map(m => m.text), ['更早的对话没有显示'])
  assert.deepEqual(capCodebuddyHistoryMessages(messages, 0), [])
  assert.deepEqual(capCodebuddyHistoryMessages(undefined, 2), [])
})

// ---------------------------------------------------------------------------
// 懒加载期间扣住目标会话的消息流（createHeldCodebuddyStream）
// ---------------------------------------------------------------------------

/**
 * 模拟面板：两个会话 + 记录「真正处理了哪些消息」的流；applied 即会话里实际落下的顺序。
 * onMessage / onDone 与面板的接线一致：扣下了就不处理，没扣下才真正处理。
 */
function createStreamHarness({ onApplyDone = null } = {}) {
  const chats = { a: { id: 'a' }, b: { id: 'b' } }
  const applied = []
  const gate = createHeldCodebuddyStream({
    resolveChat: payload => chats[payload?.sessionId] || null,
    applyMessage: payload => applied.push(`msg:${payload.text}`),
    applyDone: payload => {
      applied.push(`done:${payload.sessionId}`)
      if (onApplyDone) onApplyDone()
    },
  })
  const onMessage = (payload) => { if (gate.message(payload)) return; applied.push(`msg:${payload.text}`) }
  const onDone = (payload) => { if (gate.done(payload)) return; applied.push(`done:${payload.sessionId}`) }
  return { chats, applied, gate, onMessage, onDone }
}

test('P3-9: 懒加载期间这个会话的消息流按原顺序扣住，加载结束后回放；别的会话照常', () => {
  const { chats, applied, gate, onMessage } = createStreamHarness()
  chats.a._loadingMessages = true
  onMessage({ sessionId: 'a', text: '指令' })
  onMessage({ sessionId: 'a', text: '回复' })
  onMessage({ sessionId: 'b', text: '别的会话' })
  assert.deepEqual(applied, ['msg:别的会话'])

  chats.a._loadingMessages = false
  gate.replay(chats.a)
  assert.deepEqual(applied, ['msg:别的会话', 'msg:指令', 'msg:回复'])
  // 回放过的不再重复
  gate.replay(chats.a)
  assert.equal(applied.length, 3)
})

test('P3-9: AGENT_DONE 同样扣住——不能先 done、后回放 working 消息（会把会话重新标成收尾中且等不到 done）', () => {
  const { chats, applied, gate, onMessage, onDone } = createStreamHarness()
  chats.a._loadingMessages = true
  onMessage({ sessionId: 'a', text: '指令' })
  onDone({ sessionId: 'a' })
  assert.deepEqual(applied, [])

  chats.a._loadingMessages = false
  gate.replay(chats.a)
  assert.deepEqual(applied, ['msg:指令', 'done:a'])
})

test('P3-9: 回放到一半又开始加载（done 触发补做历史）——剩下的留给那一轮，顺序不乱', () => {
  // 对应面板：onCodebuddyAgentDone 里 ensureCodebuddySessionMessagesLoaded 把会话重新标成加载中
  const state = { chats: null }
  const h = createStreamHarness({ onApplyDone: () => { state.chats.a._loadingMessages = true } })
  state.chats = h.chats
  const { chats, applied, gate, onMessage, onDone } = h

  chats.a._loadingMessages = true
  onMessage({ sessionId: 'a', text: '指令' })
  onDone({ sessionId: 'a' })
  onMessage({ sessionId: 'a', text: '新一轮' }) // done 之后到的新一轮消息（扣着，还没处理）
  chats.a._loadingMessages = false

  gate.replay(chats.a)
  // 只回放到 done：之后会话又在加载，后面的先不落
  assert.deepEqual(applied, ['msg:指令', 'done:a'])
  // 第二轮加载期间新到的同样扣下，排在之前剩下的后面
  onMessage({ sessionId: 'a', text: '回复' })
  assert.equal(applied.length, 2)

  chats.a._loadingMessages = false
  gate.replay(chats.a)
  assert.deepEqual(applied, ['msg:指令', 'done:a', 'msg:新一轮', 'msg:回复'])
})

test('P3-9: 没在加载 / 找不到会话 / 没有扣下的消息——直接放行，不抛错', () => {
  const { chats, applied, gate, onMessage, onDone } = createStreamHarness()
  onMessage({ sessionId: 'a', text: 'x' })
  onDone({ sessionId: 'nobody' })
  gate.replay(chats.b)
  gate.replay(null)
  gate.replay(undefined)
  // 没扣下的照常处理：真正的 onAgentDone 自己会忽略找不到会话的消息
  assert.deepEqual(applied, ['msg:x', 'done:nobody'])
  // 这些会话没在加载：扣留入口如实返回「没扣下」
  assert.equal(gate.message({ sessionId: 'a', text: 'y' }), false)
  assert.equal(gate.done({ sessionId: 'nobody' }), false)
  assert.equal(gate.message(null), false)
  assert.equal(gate.done(undefined), false)
})
