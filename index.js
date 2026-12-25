/**
 * Host half of the computer-operation progress bubble.
 *
 * The Host owns the small, process-local state cache. The in-page Client and
 * the optional native always-on-top companion read it through local routes;
 * Server-Sent Events push changes so a minimized DSH window still handles
 * native permission choices promptly. Approval decisions still travel through
 * DSH's existing approval flow; this plugin never grants authority by itself.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const API_PREFIX = '/api/computer-progress-bubble'
const OVERLAY_PREFIX = '/api/computer-bubble-overlay'
const MAX_HISTORY = 8
const MAX_MESSAGE = 160
const MAX_NEXT = 100
const MAX_ACTIVITY = 110
const MAX_DISCUSSION = 24
const MAX_DISCUSSION_TEXT = 600
const MAX_USAGE_ROUNDS = 12
const MAX_USAGE_SESSIONS = 30
const LOW_BALANCE_THRESHOLDS = { CNY: 10, USD: 1 }
const BALANCE_AUTO_REFRESH_MS = 60_000
const BALANCE_TIMEOUT_MS = 15_000

const TERMINAL_PHASES = new Set(['done', 'error', 'paused'])
const VALID_PHASES = new Set(['working', 'waiting', 'done', 'error'])
const CUA_SILENT_METHODS = new Set([
  'getCapabilities',
  'listActions',
  'getActionSchema',
  'permissionStatus',
  'requestPermission',
  'openPermissionSettings',
  'applicationIcons',
  'getHeldInputs',
  'releaseHeldInputs',
])

/** @type {readonly string[]} */
export const inject = ['tools', 'webServer']

function cleanText(value, max) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

function cleanDiscussion(value, max) {
  let text = String(value ?? '')
    .replace(/\r\n?/gu, '\n')
    .replace(/\u0000/gu, '')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
  if (text.length > max) text = `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
  return text
}

function localizedText(value) {
  if (value === null || typeof value !== 'object') return ''
  for (const key of ['zh-CN', 'zh-Hans', 'zh', 'en']) {
    const candidate = value[key]
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate
  }
  return ''
}

function containsHan(value) {
  return /[\u3400-\u9fff]/u.test(value)
}

function approvalCopy(req, fallbackReason) {
  const localized = cleanText(localizedText(req?.displayReason), MAX_MESSAGE)
  if (localized && containsHan(localized)) return localized
  const raw = cleanText(req?.reason, MAX_MESSAGE)
  if (raw && containsHan(raw)) return raw
  if (typeof fallbackReason === 'string' && fallbackReason.trim()) return cleanText(fallbackReason, MAX_MESSAGE)
  const generic = cleanText(req?.toolName, 80).includes('cua')
    ? '我需要操作电脑的权限，才能继续这一步。'
    : '这一步需要你的允许，才能继续。'
  // Keep the requester's sanitized detail even when it was written in another
  // language, rather than replacing a concrete scope with a generic sentence.
  return raw ? cleanText(`${generic}（原说明：${cleanText(raw, 72)}）`, MAX_MESSAGE) : generic
}

/**
 * Turn a desktop-automation method into a short, non-technical Chinese line.
 * @param {string} method
 * @param {{ appName?: string } | undefined} target
 */
function describeCuaOperation(method, target) {
  const appName = cleanText(target?.appName, 28)
  const app = appName ? `「${appName}」` : ''
  switch (method) {
    case 'launchApp':
      return app ? `正在打开${app}` : '正在打开应用'
    case 'activate':
      return app ? `正在切到${app}` : '正在切换窗口'
    case 'show':
      return app ? `正在把${app}调到前面` : '正在把窗口调到前面'
    case 'listApps':
    case 'findApps':
    case 'getApp':
      return '正在找要用的应用'
    case 'listWindows':
    case 'getState':
    case 'screenshot':
      return app ? `正在看${app}现在的界面` : '正在看当前屏幕'
    case 'click':
    case 'invoke':
    case 'toggleMouse':
      return app ? `正在点${app}里的内容` : '正在点屏幕上的内容'
    case 'mouseMove':
      return '正在把鼠标移到要操作的位置'
    case 'drag':
      return '正在拖动内容'
    case 'scroll':
      return '正在滚动页面，看看下面的内容'
    case 'typeText':
    case 'paste':
      return app ? `正在往${app}里填写内容` : '正在填写内容'
    case 'pressKey':
    case 'sendKeyEvent':
      return '正在按快捷键'
    case 'setValue':
    case 'selectText':
    case 'performAction':
      return app ? `正在调整${app}里的内容` : '正在调整界面里的内容'
    default:
      return '正在操作电脑'
  }
}

function firstQuestion(args) {
  const questions = args && typeof args === 'object' ? args.questions : undefined
  if (!Array.isArray(questions) || questions.length === 0) return ''
  const first = questions[0]
  return cleanText(first && typeof first === 'object' ? first.question : '', 120)
}

function messageText(message) {
  if (!message || typeof message !== 'object') return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    return message.content
      .map(block => (block && typeof block === 'object' && block.type === 'text' ? String(block.text ?? '') : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof message.text === 'string') return message.text
  return ''
}

/** Keep the completion summary readable at a glance. */
function summarizeFinal(value) {
  let text = String(value ?? '')
  text = text.replace(/```[\s\S]*?```/gu, ' ').replace(/[`*_>#]/gu, ' ')
  text = text.replace(/\bhttps?:\/\/\S+/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (!text) return ''
  if (text.length <= 132) return text
  const window = text.slice(0, 132)
  const lastStop = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'), window.lastIndexOf('；'))
  if (lastStop >= 48) return window.slice(0, lastStop + 1)
  return `${window.trimEnd()}…`
}

function phaseOf(value) {
  return VALID_PHASES.has(value) ? value : 'working'
}

async function readJsonBody(req, limit = 24 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > limit) throw new Error('内容有点长，请精简一下。')
    chunks.push(buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  const parsed = JSON.parse(raw)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求格式不正确。')
  return parsed
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store, max-age=0')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.end(body)
}

/**
 * Plugin entry.
 * @param {any} ctx
 */
export function apply(ctx) {
  let globalSeq = 0
  let history = []
  let lastAssistant = new Map()
  let questionResume = new Map()
  let approvalCounter = 0
  let discussionCounter = 0
  let decisionCounter = 0
  let awaitingDiscussionReply = false
  let discussion = []
  let autoUsageSessionId = null
  /** @type {Map<string, any>} */
  const pendingApprovals = new Map()
  /** @type {Map<string, string>} */
  const permissionNotices = new Map()
  /** @type {any[]} */
  const overlayDecisions = []
  const sseClients = new Set()
  let lastBroadcast = ''
  let lastBroadcastAt = 0
  /** @type {Map<string, any>} */
  const usageSessions = new Map()
  let balance = {
    status: 'idle',
    checkedAt: 0,
    fetchedAt: 0,
    wallets: [],
    low: false,
    errorCode: null,
  }
  let balanceRefreshPromise = null
  let balanceRequestId = 0

  const overlayToken = randomUUID()
  const overlayPath = `${OVERLAY_PREFIX}/${overlayToken}`
  let overlayProcess = null
  let overlayAlive = false
  const overlayLogPath = path.join(os.tmpdir(), 'dsh-computer-bubble-overlay.log')

  let state = {
    seq: 0,
    sessionId: null,
    visible: false,
    phase: 'idle',
    message: '',
    activity: '',
    next: '',
    source: 'idle',
    at: 0,
  }

  function nextSeq() {
    globalSeq += 1
    return globalSeq
  }

  function activeRecord() {
    if (!state.visible) return null
    return {
      seq: state.seq,
      sessionId: state.sessionId,
      phase: state.phase,
      message: state.message,
      activity: state.activity,
      next: state.next,
      source: state.source,
      at: state.at,
    }
  }

  function rememberActive() {
    if (!state.visible || state.source !== 'agent' || !state.message) return
    const last = history[history.length - 1]
    if (last && last.seq === state.seq) return
    history.push({
      seq: state.seq,
      phase: state.phase,
      message: state.message,
      next: state.next,
      at: state.at,
    })
    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY)
  }

  function replaceState(patch, { remember = false } = {}) {
    if (remember) rememberActive()
    state = { ...state, ...patch, seq: nextSeq(), at: Date.now() }
    return state.seq
  }

  function clearDiscussion() {
    discussion = []
    awaitingDiscussionReply = false
  }

  function removeQueuedDecisionsForSession(sessionId) {
    for (let index = overlayDecisions.length - 1; index >= 0; index -= 1) {
      if (overlayDecisions[index].sessionId === sessionId) overlayDecisions.splice(index, 1)
    }
  }

  function resetState(sessionId) {
    if (sessionId !== undefined && state.sessionId !== sessionId) return false
    history = []
    lastAssistant.delete(sessionId)
    clearDiscussion()
    if (sessionId !== undefined) removeQueuedDecisionsForSession(sessionId)
    state = {
      seq: nextSeq(),
      sessionId: null,
      visible: false,
      phase: 'idle',
      message: '',
      activity: '',
      next: '',
      source: 'idle',
      at: Date.now(),
    }
    return true
  }

  function switchSessionIfNeeded(sessionId) {
    if (state.sessionId !== null && state.sessionId !== sessionId) {
      history = []
      questionResume = new Map()
      clearDiscussion()
      removeQueuedDecisionsForSession(state.sessionId)
    }
  }

  function addDiscussion(role, rawText) {
    const text = cleanDiscussion(rawText, role === 'user' ? MAX_DISCUSSION_TEXT : 360)
    if (!text) return null
    discussionCounter += 1
    const entry = { id: `discussion:${discussionCounter}`, role, text, at: Date.now() }
    discussion.push(entry)
    if (discussion.length > MAX_DISCUSSION) discussion = discussion.slice(-MAX_DISCUSSION)
    return entry
  }

  function rememberAssistantReply(sessionId, text) {
    if (state.sessionId !== sessionId || !awaitingDiscussionReply) return
    const excerpt = summarizeFinal(text)
    if (!excerpt) return
    addDiscussion('assistant', excerpt)
    awaitingDiscussionReply = false
  }

  function publishAgentProgress(args, exec) {
    const phase = phaseOf(args?.phase)
    const message = cleanText(args?.message, MAX_MESSAGE)
    if (!message) throw new Error('progress_bubble 需要一句给用户看的 message')
    const next = cleanText(args?.next, MAX_NEXT)
    const reply = cleanDiscussion(args?.reply, 360)
    const sessionId = exec?.agent?.id ?? null
    if (sessionId) autoUsageSessionId = sessionId
    if (state.sessionId !== sessionId) history = []
    if (state.sessionId === sessionId) {
      if (awaitingDiscussionReply) {
        addDiscussion('assistant', reply || message)
        awaitingDiscussionReply = false
      } else if (reply) {
        addDiscussion('assistant', reply)
      }
    }
    replaceState({
      sessionId,
      visible: true,
      phase,
      message,
      activity: '',
      next: phase === 'done' ? '' : next,
      source: 'agent',
    }, { remember: true })
    maybeAutoRefreshBalance()
    return state.seq
  }

  function ensureAutoCua(sessionId) {
    switchSessionIfNeeded(sessionId)
    if (sessionId) autoUsageSessionId = sessionId
    if (!state.visible || state.sessionId !== sessionId || TERMINAL_PHASES.has(state.phase)) {
      replaceState({
        sessionId,
        visible: true,
        phase: 'working',
        message: '我来操作电脑。',
        activity: '',
        next: '先看一眼当前屏幕，再动手。',
        source: 'auto:cua',
      }, { remember: true })
      maybeAutoRefreshBalance()
    }
  }

  function publishCuaActivity(sessionId, text) {
    ensureAutoCua(sessionId)
    if (!state.visible || state.sessionId !== sessionId || state.phase !== 'working') return
    const activity = cleanText(text, MAX_ACTIVITY)
    if (!activity || state.activity === activity) return
    replaceState({
      activity,
      next: state.next || '这一步做完，再看下一步。',
    })
  }

  function registerApproval(req) {
    const sessionId = req?.agent?.id ?? null
    switchSessionIfNeeded(sessionId)
    if (sessionId) autoUsageSessionId = sessionId
    approvalCounter += 1
    const id = `approval:${approvalCounter}`
    const entry = {
      id,
      sessionId,
      toolName: cleanText(req?.toolName, 80),
      callId: req?.callId === undefined ? null : String(req.callId),
      message: approvalCopy(req, undefined),
      at: Date.now(),
    }
    pendingApprovals.set(id, entry)
    permissionNotices.delete(id)
    replaceState({
      sessionId,
      visible: true,
      phase: 'waiting',
      message: '我需要你确认一下权限。',
      activity: '',
      next: '你点一下“允许一次”，我就接着做。',
      source: 'system:approval',
    }, { remember: true })
    return entry
  }

  function dropDecisionsForApproval(approvalId) {
    for (let index = overlayDecisions.length - 1; index >= 0; index -= 1) {
      if (overlayDecisions[index].permissionId === approvalId) overlayDecisions.splice(index, 1)
    }
  }

  function finishApproval(entry, outcome) {
    if (!entry) return
    pendingApprovals.delete(entry.id)
    permissionNotices.delete(entry.id)
    dropDecisionsForApproval(entry.id)
    const another = [...pendingApprovals.values()].find(item => item.sessionId === entry.sessionId)
    if (another) {
      if (state.sessionId === entry.sessionId && state.phase === 'waiting') {
        replaceState({
          sessionId: entry.sessionId,
          visible: true,
          phase: 'waiting',
          message: '我还需要你确认一下权限。',
          activity: '',
          next: '你点一下“允许一次”，我就接着做。',
          source: 'system:approval',
        })
      }
      return
    }
    if (state.sessionId !== entry.sessionId || state.phase !== 'waiting' || state.source !== 'system:approval') return
    if (outcome === 'allowed-once') {
      replaceState({
        phase: 'working',
        message: '权限拿到了，我接着做。',
        activity: '',
        next: '继续刚才没做完的那一步。',
        source: 'system:approval',
      })
    } else if (outcome === 'rejected') {
      replaceState({
        phase: 'waiting',
        message: '好，这次的操作不做了。',
        activity: '',
        next: '我换个方式，或者等你想继续。',
        source: 'system:approval',
      })
    } else if (outcome === 'cancelled') {
      replaceState({
        phase: 'waiting',
        message: '刚才的权限确认取消了。',
        activity: '',
        next: '我先停一下，听你的安排。',
        source: 'system:approval',
      })
    } else {
      replaceState({
        phase: 'error',
        message: '权限确认没有弹出来，这一步先做不了。',
        activity: '',
        next: '你可以检查一下权限设置，再让我重试。',
        source: 'system:approval',
      })
    }
  }

  function finishTurn(sessionId, reason) {
    if (state.sessionId !== sessionId || !state.visible) return
    if (awaitingDiscussionReply) {
      addDiscussion('assistant', '这一轮先到这里，还没有单独回应你的建议。')
      awaitingDiscussionReply = false
    }
    if (TERMINAL_PHASES.has(state.phase)) return
    if (state.phase === 'waiting') return
    const kind = reason && typeof reason === 'object' ? reason.kind : reason
    if (kind === 'completed') {
      if (state.phase !== 'working') return
      const finalText = lastAssistant.get(sessionId) || ''
      rememberAssistantReply(sessionId, finalText)
      const summary = summarizeFinal(finalText) || state.message || '这一步做完了。'
      replaceState({
        phase: 'paused',
        message: summary,
        activity: '',
        next: '如果还要继续，告诉我一声。',
        source: 'system:turn',
      }, { remember: true })
    } else if (kind === 'aborted' || kind === 'interrupted' || kind === 'forked') {
      replaceState({
        phase: 'waiting',
        message: kind === 'interrupted' ? '这次操作先停了一下。' : '这次操作停下了。',
        activity: '',
        next: '等你告诉我接下来怎么做。',
        source: 'system:turn',
      }, { remember: true })
    } else if (kind === 'blocked') {
      replaceState({
        phase: 'error',
        message: '这一步卡住了，暂时没做成。',
        activity: '',
        next: '我看看需要你帮我处理什么。',
        source: 'system:turn',
      }, { remember: true })
    } else if (kind === 'error' || kind === 'max-tokens') {
      replaceState({
        phase: 'error',
        message: kind === 'max-tokens' ? '这次回复太长了，没能做完。' : '这次没做成，中途出错了。',
        activity: '',
        next: '我确认一下原因，再告诉你接下来怎么办。',
        source: 'system:turn',
      }, { remember: true })
    }
  }

  // For the last user-facing session that had a bubble, a plain chat turn without
  // any progress_bubble/CUA activity still gets a usage summary when it ends.
  function autoShowUsageAfterTurn(sessionId, reason) {
    if (!sessionId || autoUsageSessionId !== sessionId) return
    if (state.visible && state.sessionId === sessionId) return
    const kind = reason && typeof reason === 'object' ? reason.kind : reason
    let phase = 'paused'
    let message = '这一轮结束了，下面是本轮用量和余额。'
    if (kind === 'completed') {
      phase = 'paused'
      message = summarizeFinal(lastAssistant.get(sessionId) || '') || '这一轮结束了，下面是本轮用量和余额。'
    } else if (kind === 'aborted' || kind === 'interrupted' || kind === 'forked') {
      phase = 'waiting'
      message = '这一轮先停在这里，下面是本轮用量和余额。'
    } else if (kind === 'blocked') {
      phase = 'error'
      message = '这一轮卡住了，暂时没做成。'
    } else if (kind === 'error' || kind === 'max-tokens') {
      phase = 'error'
      message = kind === 'max-tokens' ? '这次回复太长了，没能做完。' : '这一轮没做成，中途出错了。'
    }
    switchSessionIfNeeded(sessionId)
    history = []
    lastAssistant.delete(sessionId)
    replaceState({
      sessionId,
      visible: true,
      phase,
      message,
      activity: '',
      next: '',
      source: 'system:usage',
    })
  }

  function submitDiscussion(rawText, via) {
    const text = cleanDiscussion(rawText, MAX_DISCUSSION_TEXT)
    if (!text) return { ok: false, error: '先写点想说的内容吧。' }
    const sessionId = state.sessionId
    if (!sessionId) return { ok: false, error: '现在没有正在进行的任务，稍后再试。' }
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
    const agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
    if (!agent || typeof agent.steer !== 'function') {
      return { ok: false, error: '当前会话暂时联系不上，等气泡有进度后再试。' }
    }
    const before = awaitingDiscussionReply
    const entry = addDiscussion('user', text)
    awaitingDiscussionReply = true
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: `[气泡讨论区] ${text}` }],
      source: { kind: 'user', channel: 'computer-bubble' },
    }
    try {
      agent.steer(message)
    } catch {
      discussion = discussion.filter(item => item.id !== entry?.id)
      awaitingDiscussionReply = before
      return { ok: false, error: '刚才没能把建议送进去，请稍后再试。' }
    }
    return { ok: true, id: entry?.id || null, via }
  }

  function queueOverlayDecision(permissionId, decision) {
    if (decision !== 'allowed-once' && decision !== 'rejected') {
      return { ok: false, error: '不认识的确认选项。' }
    }
    if (!pendingApprovals.has(permissionId)) return { ok: false, error: '这个确认已经过期了。' }
    const existing = overlayDecisions.find(item => item.permissionId === permissionId)
    if (existing) return { ok: true, id: existing.id, duplicate: true }
    const permission = pendingApprovals.get(permissionId)
    permissionNotices.delete(permissionId)
    decisionCounter += 1
    const entry = {
      id: `decision:${decisionCounter}`,
      permissionId,
      sessionId: permission.sessionId,
      toolName: permission.toolName,
      callId: permission.callId,
      decision,
      at: Date.now(),
    }
    overlayDecisions.push(entry)
    return { ok: true, id: entry.id }
  }

  function pruneOverlayDecisions() {
    const cutoff = Date.now() - 15000
    for (let index = overlayDecisions.length - 1; index >= 0; index -= 1) {
      if (overlayDecisions[index].at < cutoff) {
        const permissionId = overlayDecisions[index].permissionId
        overlayDecisions.splice(index, 1)
        if (pendingApprovals.has(permissionId) && !overlayDecisions.some(item => item.permissionId === permissionId)) {
          permissionNotices.set(permissionId, '刚才的选择等太久了，请再点一次，或用主窗口里的提示。')
        }
      }
    }
  }

  function snapshot() {
    pruneOverlayDecisions()
    return {
      version: 3,
      seq: globalSeq,
      active: activeRecord(),
      history: history.map(item => ({ ...item })),
      permissions: [...pendingApprovals.values()].map(item => ({
        id: item.id,
        sessionId: item.sessionId,
        toolName: item.toolName,
        callId: item.callId,
        message: item.message,
        notice: permissionNotices.get(item.id) || null,
        at: item.at,
      })),
      discussion: discussion.map(item => ({ ...item })),
      discussionPending: awaitingDiscussionReply,
      decisions: overlayDecisions.map(item => ({ ...item })),
      nativeOverlay: overlayAlive,
      usage: usageSnapshot(),
      balance: publicBalance(),
    }
  }

  function broadcast(force = false) {
    if (sseClients.size === 0) return
    let raw
    try { raw = JSON.stringify(snapshot()) } catch { return }
    const now = Date.now()
    if (!force && raw === lastBroadcast && now - lastBroadcastAt < 12000) return
    lastBroadcast = raw
    lastBroadcastAt = now
    const frame = `data: ${raw}\n\n`
    for (const res of [...sseClients]) {
      if (res.destroyed || res.writableEnded) {
        sseClients.delete(res)
        continue
      }
      try {
        res.write(frame)
      } catch {
        sseClients.delete(res)
        try { res.end() } catch { /* already gone */ }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Token usage and account balance.
  //
  // Usage comes only from durable session events (`assistant/message.usage`),
  // summed per turn. Balance comes from DSH's signed-in Platform account
  // service. Neither path reads provider API keys or stores credentials.
  // -------------------------------------------------------------------------

  function zeroUsageTotals() {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      steps: 0,
      missingSteps: 0,
    }
  }

  function finiteUsageNumber(value) {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 ? number : null
  }

  function normalizeUsage(raw) {
    if (!raw || typeof raw !== 'object') return null
    const fields = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']
    const counts = {}
    let present = false
    for (const field of fields) {
      const value = finiteUsageNumber(raw[field])
      if (value !== null) present = true
      counts[field] = value ?? 0
    }
    if (!present) return null
    if (finiteUsageNumber(raw.totalTokens) === null) counts.totalTokens = counts.inputTokens + counts.outputTokens
    return counts
  }

  function accumulateUsage(target, rawUsage) {
    target.steps += 1
    const usage = normalizeUsage(rawUsage)
    if (!usage) {
      target.missingSteps += 1
      return
    }
    for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']) {
      target[field] += usage[field]
    }
  }

  function newUsageRound(turn, startedAt) {
    return {
      turn,
      startedAt: startedAt || Date.now(),
      endedAt: null,
      outcome: null,
      ...zeroUsageTotals(),
    }
  }

  function usageOutcome(reason, fallback = 'completed') {
    const kind = typeof reason === 'string' ? reason : reason?.kind
    return typeof kind === 'string' && kind ? cleanText(kind, 32) : fallback
  }

  function finishUsageRound(usage, reason, at) {
    if (!usage?.current) return
    const round = usage.current
    usage.current = null
    round.endedAt = at || Date.now()
    round.outcome = usageOutcome(reason)
    usage.rounds.push(round)
    if (usage.rounds.length > MAX_USAGE_ROUNDS) usage.rounds = usage.rounds.slice(-MAX_USAGE_ROUNDS)
    usage.updatedAt = Math.max(usage.updatedAt, round.endedAt)
  }

  function applyUsageEvent(usage, event) {
    if (!usage || !event || typeof event.type !== 'string') return
    const sequence = Number(event.seq)
    if (Number.isFinite(sequence)) {
      if (sequence <= usage.lastSeq) return
      usage.lastSeq = sequence
    }
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const at = Number.isFinite(Number(event.time)) ? Number(event.time) : Date.now()
    const turnNumber = finiteUsageNumber(data.turn)
    const turn = turnNumber === null ? null : turnNumber

    if (event.type === 'turn/start') {
      if (usage.current) {
        if (turn !== null && usage.current.turn === turn) return
        finishUsageRound(usage, 'interrupted', at)
      }
      usage.current = newUsageRound(turn ?? (usage.rounds.length ? usage.rounds[usage.rounds.length - 1].turn + 1 : 0), at)
      usage.updatedAt = Math.max(usage.updatedAt, at)
      return
    }

    if (event.type === 'assistant/message') {
      if (!usage.current || (turn !== null && usage.current.turn !== turn)) {
        if (usage.current) finishUsageRound(usage, 'interrupted', at)
        let nextTurn = turn
        if (nextTurn === null) nextTurn = (usage.rounds.length ? usage.rounds[usage.rounds.length - 1].turn + 1 : 0)
        usage.current = newUsageRound(nextTurn, at)
      }
      accumulateUsage(usage.current, data.usage)
      accumulateUsage(usage.cumulative, data.usage)
      usage.updatedAt = Math.max(usage.updatedAt, at)
      return
    }

    if (event.type === 'turn/end') {
      if (usage.current) {
        if (turn === null || usage.current.turn <= turn) finishUsageRound(usage, usageOutcome(data.reason), at)
      } else if (turn !== null) {
        usage.current = newUsageRound(turn, at)
        finishUsageRound(usage, usageOutcome(data.reason), at)
      }
      usage.updatedAt = Math.max(usage.updatedAt, at)
    }
  }

  function ensureUsageSession(session) {
    const sessionId = session?.id
    if (!sessionId) return null
    let usage = usageSessions.get(sessionId)
    if (usage) return usage
    usage = {
      current: null,
      rounds: [],
      cumulative: zeroUsageTotals(),
      lastSeq: -1,
      updatedAt: 0,
    }
    usageSessions.set(sessionId, usage)
    if (typeof session.ownEvents === 'function') {
      let events = []
      try { events = session.ownEvents() } catch { events = [] }
      for (const event of events) {
        try { applyUsageEvent(usage, event) } catch { /* skip malformed log entries */ }
      }
    }
    while (usageSessions.size > MAX_USAGE_SESSIONS) {
      let oldestId = null
      let oldestAt = Infinity
      for (const [id, item] of usageSessions) {
        if (id === state.sessionId) continue
        if ((item.updatedAt || 0) < oldestAt) {
          oldestAt = item.updatedAt || 0
          oldestId = id
        }
      }
      if (!oldestId) break
      usageSessions.delete(oldestId)
    }
    return usage
  }

  function recordUsageEvent(session, event) {
    const usage = ensureUsageSession(session)
    if (usage) applyUsageEvent(usage, event)
  }

  function usageRoundView(round) {
    return {
      turn: round.turn,
      startedAt: round.startedAt,
      endedAt: round.endedAt,
      outcome: round.outcome,
      inputTokens: round.inputTokens,
      outputTokens: round.outputTokens,
      cacheReadTokens: round.cacheReadTokens,
      cacheWriteTokens: round.cacheWriteTokens,
      reasoningTokens: round.reasoningTokens,
      totalTokens: round.totalTokens,
      steps: round.steps,
      missingSteps: round.missingSteps,
      hasUsage: round.steps > round.missingSteps,
    }
  }

  function usageSnapshot() {
    const emptyCumulative = { ...zeroUsageTotals(), hasUsage: false }
    const sessionId = state.sessionId
    const usage = sessionId ? usageSessions.get(sessionId) : undefined
    if (!usage) {
      return { current: null, rounds: [], cumulative: emptyCumulative, updatedAt: 0 }
    }
    return {
      current: usage.current ? usageRoundView(usage.current) : null,
      rounds: [...usage.rounds].reverse().map(usageRoundView),
      cumulative: { ...usage.cumulative, hasUsage: usage.cumulative.steps > usage.cumulative.missingSteps },
      updatedAt: usage.updatedAt || 0,
    }
  }

  function formatMoney(amount, currency) {
    const symbol = currency === 'USD' ? '$' : '¥'
    const format = (value, fractionDigits = 2) => {
      const floored = Math.floor(Math.abs(value) * 100 + 1e-9) / 100
      return floored.toLocaleString('en-US', { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits })
    }
    if (amount === 0) return `${symbol}0.00`
    if (amount < 0) {
      const absolute = Math.abs(amount)
      return `-${symbol}${absolute < 0.01 ? '0.01' : format(absolute)}`
    }
    if (amount < 0.01) return `<${symbol}0.01`
    return `${symbol}${format(amount)}`
  }

  function buildBalanceWallets(normalWallets, bonusWallets) {
    const groups = new Map()
    for (const [list, field] of [[normalWallets, 'normal'], [bonusWallets, 'bonus']]) {
      if (!Array.isArray(list)) continue
      for (const wallet of list) {
        const currency = wallet?.currency
        if (currency !== 'CNY' && currency !== 'USD') continue
        const amount = Number(wallet?.balance)
        if (!Number.isFinite(amount)) continue
        const group = groups.get(currency) || { normal: 0, bonus: 0 }
        group[field] += amount
        groups.set(currency, group)
      }
    }
    const wallets = []
    for (const currency of ['CNY', 'USD']) {
      const group = groups.get(currency)
      if (!group) continue
      const total = group.normal + group.bonus
      const threshold = LOW_BALANCE_THRESHOLDS[currency]
      wallets.push({
        currency,
        normal: group.normal,
        bonus: group.bonus,
        total,
        threshold,
        low: total < threshold,
        normalText: formatMoney(group.normal, currency),
        bonusText: formatMoney(group.bonus, currency),
        totalText: formatMoney(total, currency),
        thresholdText: formatMoney(threshold, currency),
      })
    }
    return wallets
  }

  function accountClientMetadata() {
    return {
      version: process.env.DSH_CLIENT_VERSION || '0.3.0-rc.2',
      locale: 'zh-CN',
      // Date.getTimezoneOffset reports minutes west of UTC; Platform wants seconds east.
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    }
  }

  function publicBalance() {
    return {
      status: balance.status,
      checkedAt: balance.checkedAt,
      fetchedAt: balance.fetchedAt,
      wallets: balance.wallets.map(wallet => ({ ...wallet })),
      low: balance.low,
      errorCode: balance.errorCode,
    }
  }

  function maybeAutoRefreshBalance() {
    if (balanceRefreshPromise) return
    const now = Date.now()
    if (balance.status === 'idle') {
      void refreshBalance('bubble')
      return
    }
    if (balance.status === 'unavailable' && now - (balance.checkedAt || 0) > 5000) {
      void refreshBalance('bubble')
      return
    }
    if (balance.status === 'failed' && now - (balance.checkedAt || 0) > 15000) {
      void refreshBalance('bubble')
      return
    }
    if (balance.status === 'ready' && now - (balance.checkedAt || 0) > BALANCE_AUTO_REFRESH_MS) {
      void refreshBalance('bubble')
    }
  }

  function refreshBalance(trigger = 'auto') {
    if (balanceRefreshPromise) return balanceRefreshPromise
    const account = typeof ctx.get === 'function' ? ctx.get('deepseekAccount') : undefined
    if (!account || typeof account.getBalance !== 'function') {
      balance = { ...balance, status: 'unavailable', errorCode: 'unavailable', checkedAt: Date.now() }
      broadcast(true)
      return Promise.resolve(balance)
    }
    const requestId = ++balanceRequestId
    balance = { ...balance, status: 'loading', errorCode: null, checkedAt: Date.now() }
    broadcast(true)
    const timeout = setTimeout(() => {
      if (requestId !== balanceRequestId || balanceRefreshPromise === null) return
      balance = { ...balance, status: 'failed', errorCode: 'timeout', checkedAt: Date.now() }
      balanceRefreshPromise = null
      broadcast(true)
    }, BALANCE_TIMEOUT_MS)
    if (typeof timeout.unref === 'function') timeout.unref()
    const task = Promise.resolve()
      .then(() => account.getBalance(accountClientMetadata()))
      .then(result => {
        if (requestId !== balanceRequestId) return balance
        clearTimeout(timeout)
        if (result === null) {
          balance = { ...balance, status: 'signed-out', errorCode: 'signed-out', wallets: [], low: false, checkedAt: Date.now() }
        } else if (result && result.status === 'ready') {
          const wallets = buildBalanceWallets(result.value, result.bonusWallets)
          balance = {
            ...balance,
            status: 'ready',
            errorCode: null,
            wallets,
            low: wallets.some(wallet => wallet.low),
            fetchedAt: Date.now(),
            checkedAt: Date.now(),
          }
        } else {
          balance = { ...balance, status: 'failed', errorCode: 'failed', checkedAt: Date.now() }
        }
        if (balanceRefreshPromise === task) balanceRefreshPromise = null
        broadcast(true)
        return balance
      }, () => {
        if (requestId !== balanceRequestId) return balance
        clearTimeout(timeout)
        balance = { ...balance, status: 'failed', errorCode: 'failed', checkedAt: Date.now() }
        if (balanceRefreshPromise === task) balanceRefreshPromise = null
        broadcast(true)
        return balance
      })
    balanceRefreshPromise = task
    return task
  }

  function startSse(req, res) {
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (typeof res.flushHeaders === 'function') res.flushHeaders()
    try { res.socket?.setNoDelay?.(true) } catch { /* optional */ }
    sseClients.add(res)
    let closed = false
    const remove = () => {
      if (closed) return
      closed = true
      sseClients.delete(res)
      if (!res.writableEnded) {
        try { res.end() } catch { /* already gone */ }
      }
    }
    req.on('close', remove)
    res.on('close', remove)
    res.on('error', remove)
    try {
      res.write('retry: 800\n\n')
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`)
    } catch {
      remove()
    }
  }

  async function handleAuthenticated(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const sub = url.pathname.slice(API_PREFIX.length)
      if (sub === '/events' && req.method === 'GET') {
        startSse(req, res)
        return
      }
      if (sub === '/state' && (req.method === 'GET' || req.method === 'HEAD')) {
        const body = JSON.stringify(snapshot())
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store, max-age=0')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        if (req.method === 'HEAD') res.end()
        else res.end(body)
        return
      }
      if (sub === '/discuss' && req.method === 'POST') {
        let body
        try { body = await readJsonBody(req) } catch (error) { sendJson(res, 400, { ok: false, error: String(error?.message || error) }); return }
        const result = submitDiscussion(body.text, 'web')
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }
      if (sub === '/balance/refresh' && req.method === 'POST') {
        void refreshBalance('manual')
        sendJson(res, 200, { ok: true })
        return
      }
      if (sub === '/decision-ack' && req.method === 'POST') {
        let body
        try { body = await readJsonBody(req) } catch (error) { sendJson(res, 400, { ok: false, error: String(error?.message || error) }); return }
        const ids = new Set(Array.isArray(body.ids) ? body.ids.map(item => String(item)) : [])
        const outcome = body.outcome === 'stale' ? 'stale' : 'applied'
        if (ids.size > 0) {
          for (let index = overlayDecisions.length - 1; index >= 0; index -= 1) {
            if (ids.has(overlayDecisions[index].id)) {
              const permissionId = overlayDecisions[index].permissionId
              overlayDecisions.splice(index, 1)
              if (outcome === 'stale' && pendingApprovals.has(permissionId)) {
                permissionNotices.set(permissionId, '刚才的选择已经失效了，请在主窗口确认，或者再点一次。')
              }
            }
          }
        }
        sendJson(res, 200, { ok: true })
        return
      }
      sendJson(res, 404, { ok: false, error: 'Not found' })
    } catch {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '进度状态暂时不可用。' })
      else res.end()
    }
  }

  async function handleNative(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const sub = url.pathname.slice(overlayPath.length)
      if (sub === '/state' && (req.method === 'GET' || req.method === 'HEAD')) {
        const body = JSON.stringify(snapshot())
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store, max-age=0')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        if (req.method === 'HEAD') res.end()
        else res.end(body)
        return
      }
      if (sub === '/discuss' && req.method === 'POST') {
        let body
        try { body = await readJsonBody(req) } catch (error) { sendJson(res, 400, { ok: false, error: String(error?.message || error) }); return }
        const result = submitDiscussion(body.text, 'native')
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }
      if (sub === '/balance/refresh' && req.method === 'POST') {
        void refreshBalance('manual')
        sendJson(res, 200, { ok: true })
        return
      }
      if (sub === '/decision' && req.method === 'POST') {
        let body
        try { body = await readJsonBody(req) } catch (error) { sendJson(res, 400, { ok: false, error: String(error?.message || error) }); return }
        const result = queueOverlayDecision(String(body.permissionId || ''), String(body.decision || ''))
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }
      sendJson(res, 404, { ok: false, error: 'Not found' })
    } catch {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '进度状态暂时不可用。' })
      else res.end()
    }
  }

  function startNativeOverlay() {
    if (process.platform !== 'win32') return undefined
    if (typeof ctx.webServer?.getOrigin !== 'function') return undefined
    if (typeof fileURLToPath !== 'function') return undefined
    let origin
    try { origin = String(ctx.webServer.getOrigin()) } catch { return undefined }
    origin = origin.replace(/\/+$/u, '').replace('//0.0.0.0:', '//127.0.0.1:').replace('//[::]:', '//[::1]:')
    const scriptPath = fileURLToPath(new URL('./overlay.ps1', import.meta.url))
    const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    let logFd
    try { logFd = openSync(overlayLogPath, 'w') } catch { logFd = undefined }
    let child
    try {
      child = spawn(powershell, [
        '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', scriptPath,
        '-Origin', origin,
        '-Token', overlayToken,
      ], {
        windowsHide: true,
        stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore'],
      })
    } catch {
      if (logFd !== undefined) { try { closeSync(logFd) } catch { /* ignore */ } }
      return undefined
    }
    if (logFd !== undefined) { try { closeSync(logFd) } catch { /* ignore */ } }
    overlayProcess = child
    overlayAlive = true
    child.once('error', () => {
      if (overlayProcess === child) {
        overlayAlive = false
        overlayProcess = null
      }
    })
    child.once('exit', () => {
      if (overlayProcess === child) {
        overlayAlive = false
        overlayProcess = null
      }
    })
    return () => {
      if (overlayProcess === child) {
        overlayAlive = false
        overlayProcess = null
      }
      try { child.kill() } catch { /* already gone */ }
    }
  }

  ctx.effect(() => ctx.tools.register({
    name: 'progress_bubble',
    description: '用简短自然的中文，在屏幕上的进度气泡里告诉用户：现在在做什么、接下来做什么、哪里需要等用户、最后实际完成了什么。当你操控电脑、使用桌面应用/浏览器、或执行需要用户等待和了解进展的多步骤操作时，主动在开始前、关键节点、等待时和完成后调用。用户可能不看对话，而是看这个气泡。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        phase: {
          type: 'string',
          enum: ['working', 'waiting', 'done', 'error'],
          description: 'working=正在做；waiting=在等用户或等外部条件；done=已经做完；error=失败或被阻塞。',
        },
        message: {
          type: 'string',
          description: '当前这一步，用日常口语说清楚。最好不超过 40 个汉字；不要写内部推理、工具名、代码或日志。',
        },
        next: {
          type: 'string',
          description: '下一步打算做什么，一句日常话，最好不超过 25 个汉字；做完或失败时可以不填。',
        },
        reply: {
          type: 'string',
          description: '如果刚收到气泡讨论区里的临时建议，用一句话在这里回应你的调整方案，会显示在讨论区。平时可省略。',
        },
      },
      required: ['phase', 'message'],
    },
    guidance: {
      section: 'computer-progress-bubble',
      order: 'TOOL_COMPUTER_USE',
      text: [
        '用户在操作电脑时可能只看屏幕旁的进度气泡，不看对话。',
        '开始一项操作电脑的多步骤工作前，先用 progress_bubble 说清“正在做什么、下一步做什么”；关键进展、需要用户配合、以及完成或失败时也要更新。',
        '气泡要像平时说话：message 最好不超过 40 个汉字，next 最好不超过 25 个汉字。写用户看得懂的意图、动作和实际结果，不写内部推理、工具名、参数、日志或代码。',
        '桌面动作和权限提示会自动出现在气泡里；你主要负责说明意图、计划和结果，不必逐次汇报每次点击。需要权限时用 progress_bubble 的 waiting 或让系统显示确认卡片，未获得批准前不要说已经做了。',
        '你可能会收到以“[气泡讨论区]”开头的用户消息：那是用户在看电脑操作时临时补充的修改建议，不代表结束任务。请先按建议调整计划，并在下一步调用 progress_bubble，用 reply 字段用一句话回应你要怎么改，再继续执行。',
        '操作完成后一定用 phase="done" 告诉用户实际完成了什么；没有验证的事不要写成已完成。失败或被卡住时用 phase="error"。',
      ].join('\n'),
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          seq: { type: 'number' },
        },
        required: ['ok', 'seq'],
      },
      render() {
        return [{ type: 'text', text: '进度气泡已更新。' }]
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const seq = publishAgentProgress(args, exec)
      return { ok: true, seq }
    },
  }), 'computer-bubble: progress tool')

  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const name = cleanText(exec?.name, 120)
      const sessionId = exec?.agent?.id
      if (sessionId && name !== 'progress_bubble') {
        if (name === 'cua_run_code' || name.startsWith('cua_')) {
          ensureAutoCua(sessionId)
        } else if (name === 'ask_user_question') {
          switchSessionIfNeeded(sessionId)
          rememberActive()
          const resume = {
            next: state.sessionId === sessionId ? state.next : '',
            activity: state.sessionId === sessionId ? state.activity : '',
          }
          questionResume.set(sessionId, resume)
          const question = firstQuestion(exec?.arguments)
          replaceState({
            sessionId,
            visible: true,
            phase: 'waiting',
            message: question ? `我想先问你：${question}` : '我想先问你一件事。',
            activity: '',
            next: '等你在界面里回答后，我再接着做。',
            source: 'system:question',
          })
        }
      }
    } catch {
      // Progress helpers must never interfere with a tool call.
    }
    return next()
  }, { global: true })

  ctx.on('tools/result', (exec, result) => {
    try {
      const name = cleanText(exec?.name, 120)
      const sessionId = exec?.agent?.id
      if (!sessionId || name === 'progress_bubble' || state.sessionId !== sessionId) return
      if (name === 'ask_user_question' && state.source === 'system:question') {
        const resume = questionResume.get(sessionId) ?? {}
        questionResume.delete(sessionId)
        if (result?.isError) {
          replaceState({
            phase: 'waiting',
            message: '刚才的问题还没确认。',
            activity: '',
            next: '等你方便时再告诉我。',
            source: 'system:question',
          })
        } else {
          replaceState({
            phase: 'working',
            message: '收到你的回答，我接着做。',
            activity: resume.activity || '',
            next: resume.next || '继续刚才那一步。',
            source: 'system:question',
          })
        }
      } else if (name === 'cua_run_code' || name.startsWith('cua_')) {
        if (result?.isError && state.phase === 'working') {
          replaceState({
            phase: 'error',
            message: '这一步没成功，我先确认一下原因。',
            activity: '',
            next: '看看能不能换个办法继续。',
            source: 'auto:cua',
          }, { remember: true })
        } else if (state.activity) {
          replaceState({ activity: '' })
        }
      }
    } catch {
      // Observing tool results is best-effort.
    }
  }, { global: true })

  ctx.on('cua/operation-submit', event => {
    try {
      const sessionId = event?.sessionId
      if (!sessionId || CUA_SILENT_METHODS.has(event.method)) return
      const text = describeCuaOperation(event.method, event.target)
      publishCuaActivity(sessionId, text)
    } catch {
      // A progress label must never affect the operation itself.
    }
  }, { global: true })

  ctx.on('approval/request', async (req, next) => {
    let entry
    try {
      entry = registerApproval(req)
    } catch {
      entry = undefined
    }
    try {
      const outcome = await next()
      finishApproval(entry, outcome)
      return outcome
    } catch (error) {
      finishApproval(entry, 'unavailable')
      throw error
    }
  }, { global: true, prepend: true })

  ctx.on('session/event', (session, event) => {
    try {
      const sessionId = session?.id
      if (!sessionId || !event || typeof event.type !== 'string') return
      try { recordUsageEvent(session, event) } catch { /* usage accounting must not affect the turn */ }
      if (event.type === 'assistant/message') {
        const text = messageText(event.data?.message)
        if (text) {
          lastAssistant.set(sessionId, text)
          rememberAssistantReply(sessionId, text)
        }
        return
      }
      if (event.type === 'turn/end') {
        const reason = event.data?.reason
        finishTurn(sessionId, reason)
        autoShowUsageAfterTurn(sessionId, reason)
        if (state.visible && state.sessionId === sessionId) void refreshBalance('turn-end')
        return
      }
      if (event.type === 'user/message') {
        // Runtime-context snapshots are injected as user-role messages. They are
        // not a new task and must not clear an ongoing/terminal bubble.
        if (event.data?.source?.kind !== 'user') return
        // Feedback from the bubble discussion box deliberately keeps the bubble
        // alive; the source channel records that it came from this plugin.
        if (event.data?.source?.channel === 'computer-bubble') return
        lastAssistant.delete(sessionId)
        if (state.sessionId === sessionId) {
          autoUsageSessionId = sessionId
          const waiting = [...pendingApprovals.values()].some(item => item.sessionId === sessionId)
          if (!waiting) resetState(sessionId)
        }
      }
    } catch {
      // Session observers are isolated from the agent loop.
    }
  }, { global: true })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: handleAuthenticated,
  }), 'computer-bubble: authenticated routes')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: overlayPath,
    handler: handleNative,
    auth: 'anonymous',
  }), 'computer-bubble: native overlay routes')

  ctx.effect(() => {
    const timer = setTimeout(() => { void refreshBalance('startup') }, 250)
    if (typeof timer.unref === 'function') timer.unref()
    return () => clearTimeout(timer)
  }, 'computer-bubble: initial balance read')

  ctx.effect(() => {
    const timer = setInterval(() => broadcast(false), 350)
    if (typeof timer.unref === 'function') timer.unref()
    return () => {
      clearInterval(timer)
      for (const res of [...sseClients]) {
        try { res.end() } catch { /* already gone */ }
      }
      sseClients.clear()
    }
  }, 'computer-bubble: SSE push')

  ctx.effect(() => startNativeOverlay(), 'computer-bubble: native overlay process')
}
