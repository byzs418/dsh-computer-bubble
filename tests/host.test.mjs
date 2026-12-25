import assert from 'node:assert/strict'
import { apply } from '../index.js'

const tools = new Map()
const listeners = new Map()
const routes = []
const steered = []
const cleanups = []
let accountCalls = []
let accountResult = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '12.34' }],
  bonusWallets: [{ currency: 'CNY', balance: '2.66' }],
}
const account = {
  async getBalance(client) {
    accountCalls.push(client)
    return accountResult
  },
}
const agents = {
  get(id) {
    return id === 'session-a' ? { steer(message) { steered.push(message) } } : undefined
  },
}
const ctx = {
  effect(fn) { const d = fn(); cleanups.push(d); return d },
  get(name) {
    if (name === 'agents') return agents
    if (name === 'deepseekAccount') return account
    return undefined
  },
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  on(name, fn) { (listeners.get(name) ?? listeners.set(name, []).get(name)).push(fn); return () => {} },
  webServer: { register(r) { routes.push(r); return () => {} } },
}

async function callJson(method, url, payload) {
  const authRoute = routes.find(route => route.path === '/api/computer-progress-bubble')
  const req = {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      if (payload !== undefined) yield Buffer.from(JSON.stringify(payload))
    },
  }
  let body = ''
  let status = 0
  const res = {
    headersSent: false,
    setHeader() {},
    end(value) { body = String(value ?? '') },
  }
  await authRoute.handler(req, res)
  return { status: res.statusCode, value: JSON.parse(body) }
}

async function getState() {
  return (await callJson('GET', '/api/computer-progress-bubble/state')).value
}

apply(ctx)
assert.ok(tools.has('progress_bubble'))
assert.ok(routes.some(route => route.path === '/api/computer-progress-bubble'))
assert.ok(routes.some(route => route.path.startsWith('/api/computer-bubble-overlay/')))
let state = await getState()
assert.equal(state.active, null)
assert.equal(state.version, 3)
assert.equal(state.discussionPending, false)
assert.equal(state.nativeOverlay, false)
assert.equal(state.usage.current, null)
assert.equal(state.usage.rounds.length, 0)

const tool = tools.get('progress_bubble')
const exec = { agent: { id: 'session-a' } }
const out = await tool.execute({ phase: 'working', message: '正在帮你打开设置，准备把字调大一点。', next: '去点“显示”这一项。' }, exec)
assert.equal(out.ok, true)
assert.equal(typeof out.seq, 'number')

const pre = listeners.get('tools/pre-execute')[0]
const decision = await pre({ name: 'progress_bubble', agent: exec.agent }, async () => 'allow')
assert.equal(decision, 'allow')

const approvalNext = listeners.get('approval/request')[0]
const pending = approvalNext({ agent: exec.agent, toolName: 'cua_run_code', reason: 'Click on Settings', displayReason: { zh: '我需要点击“设置”窗口里的一个选项。', en: 'Click' } }, async () => {
  const during = await getState()
  assert.equal(during.active.phase, 'waiting')
  assert.equal(during.permissions.length, 1)
  assert.match(during.permissions[0].message, /设置/)
  return 'allowed-once'
})
assert.equal(await pending, 'allowed-once')
state = await getState()
assert.equal(state.active.phase, 'working')
assert.match(state.active.message, /权限拿到了/)
assert.equal(state.active.next, '继续刚才没做完的那一步。')

// Automatic operation activity + neutral automatic end-of-turn state.
await pre({ name: 'cua_run_code', agent: exec.agent }, async () => 'allow')
await listeners.get('cua/operation-submit')[0]({ sessionId: 'session-a', method: 'getState', target: { appName: '设置' } })
state = await getState()
assert.equal(state.active.activity, '正在看「设置」现在的界面')
assert.equal(state.active.next, '继续刚才没做完的那一步。')

listeners.get('session/event')[0]({ id: 'session-a' }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已经把系统字体调大并确认生效。' }] } } })
listeners.get('session/event')[0]({ id: 'session-a' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
state = await getState()
assert.equal(state.active.phase, 'paused')
assert.match(state.active.message, /字体调大/)
assert.equal(state.active.next, '如果还要继续，告诉我一声。')
assert.ok(state.history.length >= 1)

// Runtime-context snapshots must not clear the bubble; a real new user message does.
listeners.get('session/event')[0]({ id: 'session-a' }, { type: 'user/message', data: { source: { kind: 'runtime-context' } } })
state = await getState()
assert.equal(state.active.phase, 'paused', 'runtime-context snapshots must not clear the bubble')
listeners.get('session/event')[0]({ id: 'session-a' }, { type: 'user/message', data: { source: { kind: 'user' } } })
state = await getState()
assert.equal(state.active, null)

// Discussion feedback goes through agent.steer and stays visible.
await pre({ name: 'cua_run_code', agent: exec.agent }, async () => 'allow')
const discussed = await callJson('POST', '/api/computer-progress-bubble/discuss', { text: '先别打开设置，改成整理一下桌面。' })
assert.equal(discussed.status, 200)
assert.equal(discussed.value.ok, true)
assert.equal(steered.length, 1)
assert.match(steered[0].content[0].text, /气泡讨论区/)
assert.match(steered[0].content[0].text, /整理一下桌面/)
assert.equal(steered[0].source.kind, 'user')
assert.equal(steered[0].source.channel, 'computer-bubble')
state = await getState()
assert.equal(state.discussion.length, 1)
assert.equal(state.discussion[0].role, 'user')
assert.equal(state.discussionPending, true)

// The bubble-sourced user message is logged but must not reset the discussion or progress.
listeners.get('session/event')[0]({ id: 'session-a' }, { type: 'user/message', data: { source: { kind: 'user', channel: 'computer-bubble' } } })
state = await getState()
assert.equal(state.discussion.length, 1)
assert.ok(state.active !== null)

// The next progress update answers in the discussion through its reply field.
await tool.execute({ phase: 'working', message: '好，我改成先整理桌面。', next: '把不用的快捷方式收进文件夹。', reply: '明白，先不打开设置，改成整理桌面。' }, exec)
state = await getState()
assert.equal(state.discussion.length, 2)
assert.equal(state.discussion[1].role, 'assistant')
assert.equal(state.discussionPending, false)

// Ask-user question copy and return.
await pre({ name: 'ask_user_question', agent: exec.agent, arguments: { questions: [{ id: 'q', question: '要把字号调大多少？' }] } }, async () => 'allow')
state = await getState()
assert.equal(state.active.phase, 'waiting')
assert.match(state.active.message, /字号调大多少/)
listeners.get('tools/result')[0]({ name: 'ask_user_question', agent: exec.agent }, { isError: false })
state = await getState()
assert.equal(state.active.phase, 'working')
assert.match(state.active.message, /收到你的回答/)

// A native permission decision is queued and can be acknowledged by the web side.
let activeApproval = null
const approvalPromise = approvalNext({ agent: exec.agent, toolName: 'cua_run_code', reason: 'test permission', displayReason: { zh: '测试权限' } }, async () => {
  activeApproval = await getState()
  assert.equal(activeApproval.permissions.length, 1)
  const permissionId = activeApproval.permissions[0].id
  const nativeRoute = routes.find(route => route.path.startsWith('/api/computer-bubble-overlay/'))
  let nativeBody = ''
  await nativeRoute.handler({
    method: 'POST',
    url: `${nativeRoute.path}/decision`,
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ permissionId, decision: 'allowed-once' })) },
  }, { setHeader() {}, end(value) { nativeBody = String(value) } })
  assert.equal(JSON.parse(nativeBody).ok, true)
  const queued = await getState()
  assert.equal(queued.decisions.length, 1)
  assert.equal(queued.decisions[0].decision, 'allowed-once')
  const ack = await callJson('POST', '/api/computer-progress-bubble/decision-ack', { ids: [queued.decisions[0].id] })
  assert.equal(ack.value.ok, true)
  return 'allowed-once'
})
assert.equal(await approvalPromise, 'allowed-once')
assert.equal(activeApproval.permissions.length, 1)
state = await getState()
assert.equal(state.decisions.length, 0)

// ---------------------------------------------------------------------------
// Per-round token usage and signed-in account balance.
// ---------------------------------------------------------------------------
accountResult = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '12.34' }],
  bonusWallets: [{ currency: 'CNY', balance: '2.66' }],
}
const usageExec = { agent: { id: 'session-usage' } }
await tool.execute({ phase: 'working', message: '正在核对用量和余额的显示。', next: '等这一轮结束后看统计。' }, usageExec)
await new Promise(resolve => setTimeout(resolve, 20))
state = await getState()
assert.equal(state.balance.status, 'ready')
assert.equal(state.balance.low, false)
assert.equal(state.balance.wallets.length, 1)
assert.equal(state.balance.wallets[0].totalText, '¥15.00')
assert.equal(state.balance.wallets[0].bonusText, '¥2.66')
assert.ok(accountCalls.length >= 1)
assert.equal(accountCalls.at(-1).locale, 'zh-CN')
assert.equal(typeof accountCalls.at(-1).version, 'string')
assert.equal(typeof accountCalls.at(-1).timezoneOffsetSeconds, 'number')

let usageSeq = 100
const sendUsage = (type, data) => listeners.get('session/event')[0](
  { id: 'session-usage' },
  { type, seq: usageSeq++, time: Date.now(), data },
)
sendUsage('turn/start', { turn: 4 })
sendUsage('assistant/message', { turn: 4, message: { content: [] }, usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500, cacheReadTokens: 800, cacheWriteTokens: 0, reasoningTokens: 120 } })
sendUsage('assistant/message', { turn: 4, message: { content: [] }, usage: { inputTokens: 800, outputTokens: 200, totalTokens: 1000, cacheReadTokens: 300, cacheWriteTokens: 20, reasoningTokens: 50 } })
state = await getState()
assert.equal(state.usage.current.steps, 2)
assert.equal(state.usage.current.hasUsage, true)
assert.equal(state.usage.current.totalTokens, 2500)
assert.equal(state.usage.current.inputTokens, 2000)
assert.equal(state.usage.current.outputTokens, 500)
assert.equal(state.usage.current.cacheReadTokens, 1100)
assert.equal(state.usage.current.cacheWriteTokens, 20)
assert.equal(state.usage.current.reasoningTokens, 170)
assert.equal(state.usage.rounds.length, 0)
assert.equal(state.usage.cumulative.totalTokens, 2500)
assert.equal(state.usage.cumulative.steps, 2)

sendUsage('turn/end', { turn: 4, reason: { kind: 'completed' } })
state = await getState()
assert.equal(state.usage.current, null)
assert.equal(state.usage.rounds.length, 1)
assert.equal(state.usage.rounds[0].turn, 4)
assert.equal(state.usage.rounds[0].totalTokens, 2500)
assert.equal(state.usage.rounds[0].outcome, 'completed')

// A step with no provider usage must not be reported as a real zero use.
sendUsage('turn/start', { turn: 5 })
sendUsage('assistant/message', { turn: 5, message: { content: [] } })
state = await getState()
assert.equal(state.usage.current.steps, 1)
assert.equal(state.usage.current.missingSteps, 1)
assert.equal(state.usage.current.hasUsage, false)
sendUsage('turn/end', { turn: 5, reason: { kind: 'aborted' } })
state = await getState()
assert.equal(state.usage.rounds[0].turn, 5)
assert.equal(state.usage.rounds[0].hasUsage, false)
assert.equal(state.usage.rounds[0].missingSteps, 1)
assert.equal(state.usage.rounds[0].outcome, 'aborted')
assert.equal(state.usage.rounds[1].turn, 4)

// Keep only the most recent rounds for display; cumulative use still counts all.
let nextTurn = 6
for (let index = 0; index < 13; index += 1) {
  sendUsage('turn/start', { turn: nextTurn })
  sendUsage('assistant/message', { turn: nextTurn, message: { content: [] }, usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 } })
  sendUsage('turn/end', { turn: nextTurn, reason: { kind: 'completed' } })
  nextTurn += 1
}
state = await getState()
assert.equal(state.usage.rounds.length, 12)
assert.equal(state.usage.rounds[0].turn, nextTurn - 1)
assert.equal(state.usage.rounds[11].turn, nextTurn - 12)
assert.equal(state.usage.cumulative.steps, 16)
assert.equal(state.usage.cumulative.missingSteps, 1)
assert.equal(state.usage.cumulative.totalTokens, 2500 + 13 * 11)

// Manual balance refresh reaches the account service and exposes low wallets.
accountResult = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '6.50' }],
  bonusWallets: [{ currency: 'CNY', balance: '1.00' }],
}
let refreshed = await callJson('POST', '/api/computer-progress-bubble/balance/refresh', {})
assert.equal(refreshed.status, 200)
assert.equal(refreshed.value.ok, true)
await new Promise(resolve => setTimeout(resolve, 20))
state = await getState()
assert.equal(state.balance.status, 'ready')
assert.equal(state.balance.low, true)
assert.equal(state.balance.wallets[0].totalText, '¥7.50')
assert.equal(state.balance.wallets[0].bonusText, '¥1.00')
assert.equal(state.balance.wallets[0].thresholdText, '¥10.00')

// Multiple currencies are grouped separately and compared to their own threshold.
accountResult = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '28.00' }, { currency: 'USD', balance: '0.50' }],
  bonusWallets: [{ currency: 'USD', balance: '0.25' }, { currency: 'CNY', balance: '2.00' }],
}
await callJson('POST', '/api/computer-progress-bubble/balance/refresh', {})
await new Promise(resolve => setTimeout(resolve, 20))
state = await getState()
assert.equal(state.balance.wallets.length, 2)
assert.equal(state.balance.wallets[0].currency, 'CNY')
assert.equal(state.balance.wallets[0].low, false)
assert.equal(state.balance.wallets[0].totalText, '¥30.00')
assert.equal(state.balance.wallets[1].currency, 'USD')
assert.equal(state.balance.wallets[1].low, true)
assert.equal(state.balance.wallets[1].totalText, '$0.75')
assert.equal(state.balance.low, true)

// Signed out: no fake zero balance and no stale wallets left behind.
accountResult = null
await callJson('POST', '/api/computer-progress-bubble/balance/refresh', {})
await new Promise(resolve => setTimeout(resolve, 20))
state = await getState()
assert.equal(state.balance.status, 'signed-out')
assert.equal(state.balance.wallets.length, 0)
assert.equal(state.balance.low, false)

// A failed refresh keeps the previously fetched wallet for a stale-labeled display.
accountResult = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '5.00' }],
  bonusWallets: [],
}
await callJson('POST', '/api/computer-progress-bubble/balance/refresh', {})
await new Promise(resolve => setTimeout(resolve, 20))
const fetchedBeforeFailure = (await getState()).balance.fetchedAt
accountResult = { status: 'failed' }
await callJson('POST', '/api/computer-progress-bubble/balance/refresh', {})
await new Promise(resolve => setTimeout(resolve, 20))
state = await getState()
assert.equal(state.balance.status, 'failed')
assert.equal(state.balance.errorCode, 'failed')
assert.equal(state.balance.wallets.length, 1)
assert.equal(state.balance.wallets[0].totalText, '¥5.00')
assert.equal(state.balance.fetchedAt, fetchedBeforeFailure)
assert.equal(state.balance.low, true)

// Even a plain chat turn (no progress_bubble call after the user's message)
// ends with a usage summary for the last session that had a bubble.
const autoExec = { agent: { id: 'session-auto' } }
await tool.execute({ phase: 'working', message: '这一轮我来查一下资料。' }, autoExec)
let autoSeq = 1000
const sendAuto = (type, data) => listeners.get('session/event')[0](
  { id: 'session-auto' },
  { type, seq: autoSeq++, time: Date.now(), data },
)
sendAuto('user/message', { source: { kind: 'user' } })
state = await getState()
assert.equal(state.active, null)
sendAuto('turn/start', { turn: 9 })
sendAuto('assistant/message', { turn: 9, message: { content: [{ type: 'text', text: '这一轮只聊了几句，也给你看看用量。' }] }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } })
sendAuto('turn/end', { turn: 9, reason: { kind: 'completed' } })
state = await getState()
assert.ok(state.active)
assert.equal(state.active.phase, 'paused')
assert.equal(state.active.source, 'system:usage')
assert.match(state.active.message, /聊了几句/)
assert.equal(state.usage.current, null)
assert.equal(state.usage.rounds[0].turn, 9)
assert.equal(state.usage.rounds[0].totalTokens, 120)
assert.equal(state.usage.rounds[0].hasUsage, true)

// A freshly loaded plugin can rebuild completed rounds from the session log
// and ignore duplicate callbacks for events already included in that snapshot.
const logEvents = [
  { type: 'turn/start', seq: 2000, time: 1000, data: { turn: 12 } },
  { type: 'assistant/message', seq: 2001, time: 1100, data: { turn: 12, message: { content: [] }, usage: { inputTokens: 300, outputTokens: 21, totalTokens: 321 } } },
  { type: 'turn/end', seq: 2002, time: 1200, data: { turn: 12, reason: { kind: 'completed' } } },
  { type: 'tool/call', seq: 2003, time: 1201, data: {} },
]
const logSession = { id: 'session-log', ownEvents: () => logEvents }
listeners.get('session/event')[0](logSession, logEvents[2])
await tool.execute({ phase: 'working', message: '正在核对从会话日志恢复的用量。' }, { agent: { id: 'session-log' } })
state = await getState()
assert.equal(state.usage.rounds.length, 1)
assert.equal(state.usage.rounds[0].turn, 12)
assert.equal(state.usage.rounds[0].totalTokens, 321)
listeners.get('session/event')[0](logSession, logEvents[1])
state = await getState()
assert.equal(state.usage.rounds[0].totalTokens, 321, 'already-logged events must not be added twice')

for (const dispose of cleanups) {
  if (typeof dispose === 'function') await dispose()
}
console.log('host logic ok', { history: state.history.length, seq: state.seq })
