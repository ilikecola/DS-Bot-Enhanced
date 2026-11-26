// Approvals. A member's group Session is hidden, so DSH's approval card never shows
// there and the turn would wait forever. Both group and own chats offer DS Bot's
// session-scoped allowance; an own-chat request also races DSH's card, so whichever
// side answers first wins and the other card withdraws.
import { randomUUID } from 'node:crypto'

const OUTCOMES = { allow: 'allowed-once', 'allow-session': 'allowed-once', reject: 'rejected' }

export function install(rt) {
  const { ctx } = rt
  /** @type {Map<string, {id:string, sessionId:string, botId:string, roomId?:string, tool:string, reason:string, detail:{text?:string, code?:string}, at:number, answer?:(outcome:string)=>void}>} */
  const pending = new Map()
  /** @type {Map<string, Map<string, Set<string>>>} */
  const grants = new Map()

  const allowed = (botId, sessionId, tool) => grants.get(botId)?.get(sessionId)?.has(tool) === true
  const allowForSession = ({ botId, sessionId, tool }) => {
    const sessions = grants.get(botId) ?? new Map()
    const tools = sessions.get(sessionId) ?? new Set()
    tools.add(tool)
    sessions.set(sessionId, tools)
    grants.set(botId, sessions)
  }
  const approvalListeners = new Set()
  const onApproval = (listener) => {
    approvalListeners.add(listener)
    return () => approvalListeners.delete(listener)
  }
  const emit = (kind, data) => {
    for (const listener of approvalListeners) {
      try { listener(kind, data) } catch (error) { rt.warn('ds-bot: approval listener failed: %s', error) }
    }
  }

  // Ahead of DSH's own answerer, which would hold a hidden Session's request unseen.
  ctx.on('approval/request', (request, next) => {
    const sessionId = request.agent?.session?.id ?? request.agent?.id
    const owner = sessionId === undefined ? undefined : rt.groupOwners.get(sessionId)
    const taskOwner = sessionId === undefined ? undefined : rt.taskOwners?.get(sessionId)
    const botId = owner?.botId ?? taskOwner?.botId ?? (sessionId === undefined ? undefined : rt.chatOwners.get(sessionId))
    if (botId === undefined) return next()
    const tool = String(request.toolName ?? '')
    if (allowed(botId, sessionId, tool)) return 'allowed-once'
    const taskTitle = taskOwner === undefined ? undefined : rt.taskBySession?.(sessionId)?.task?.title
    const id = randomUUID()
    const roomId = owner?.roomId ?? taskOwner?.roomId
    const entry = {
      id,
      sessionId,
      botId,
      ...(roomId ? { roomId } : {}),
      ...(taskOwner ? { taskId: taskOwner.taskId, ...(taskTitle ? { taskTitle } : {}) } : {}),
      tool,
      reason: String(request.reason ?? '').slice(0, 500),
      detail: rt.callDetail?.(sessionId, request.callId) ?? {},
      at: Date.now(),
    }
    pending.set(id, entry)
    rt.noteApproval?.(sessionId, { tool: entry.tool, reason: entry.reason.slice(0, 200) })
    rt.approvalWaiting?.(entry)
    emit('open', { ...entry, answerable: true })
    const settle = (outcome) => {
      if (!pending.has(id)) return false
      pending.delete(id)
      rt.noteApproval?.(sessionId, undefined)
      const settledTaskId = entry.taskId ?? rt.taskOwners?.get(sessionId)?.taskId
      emit('settled', { id, outcome, ...(settledTaskId ? { taskId: settledTaskId } : {}) })
      return true
    }
    if (owner === undefined && taskOwner === undefined) {
      // An own-chat approval races DSH's card. The card sees `linked`, our own
      // AbortSignal: answering here resolves the request, then withdraws the card;
      // an answer there settles `next()` first and is adopted. An abort of the
      // original signal cancels either way.
      const original = request.signal
      const linked = new AbortController()
      request.signal = linked.signal
      return new Promise((resolve, reject) => {
        const complete = (outcome) => {
          if (!settle(outcome)) return
          resolve(outcome)
          linked.abort()
          if (request.signal === linked.signal) request.signal = original
        }
        entry.answer = complete
        if (original?.aborted) entry.answer('cancelled')
        else original?.addEventListener('abort', () => entry.answer('cancelled'), { once: true })
        Promise.resolve(next()).then(
          (outcome) => {
            if (!pending.has(id)) return
            complete(outcome)
          },
          // DSH's answerer threw: close the entry and give the caller the error
          // the way the pre-race code did, instead of hanging forever.
          (error) => {
            if (!settle('cancelled')) return
            reject(error)
            linked.abort()
            if (request.signal === linked.signal) request.signal = original
          },
        )
      })
    }
    if (owner !== undefined) rt.yieldRoomTurn?.(sessionId)
    else if (taskOwner?.roomId !== undefined) {
      const groupSid = rt.roomOf(taskOwner.roomId)?.sessions?.[botId]
      if (groupSid !== undefined) rt.yieldRoomTurn?.(groupSid)
    }
    return new Promise((resolve) => {
      entry.answer = (outcome) => {
        if (!settle(outcome)) return
        resolve(outcome)
      }
      if (request.signal?.aborted) entry.answer('cancelled')
      request.signal?.addEventListener('abort', () => entry.answer('cancelled'), { once: true })
    })
  }, { prepend: true })

  const approvalsView = () => [...pending.values()].map(({ answer, ...entry }) => {
    const liveTask = entry.taskId === undefined ? rt.taskOwners?.get(entry.sessionId) : undefined
    const liveTitle = entry.taskTitle ?? (liveTask === undefined ? undefined : rt.taskBySession?.(entry.sessionId)?.task?.title)
    return {
      ...entry,
      ...(liveTask ? { taskId: liveTask.taskId, ...(liveTitle ? { taskTitle: liveTitle } : {}) } : {}),
      answerable: answer !== undefined,
    }
  })
  const waitsForApproval = sessionId => [...pending.values()].some(entry => entry.sessionId === sessionId)

  function answerApproval(id, choice) {
    const entry = pending.get(String(id ?? ''))
    if (entry?.answer === undefined) throw Object.assign(new Error('This approval is no longer open'), { code: 'bot/stale' })
    const outcome = OUTCOMES[choice]
    if (outcome === undefined) throw Object.assign(new Error('Choose allow, allow for this session, or reject'), { code: 'bot/invalid' })
    if (choice !== 'allow-session') { entry.answer(outcome); return }
    allowForSession(entry)
    for (const other of pending.values()) {
      if (other.botId === entry.botId && other.sessionId === entry.sessionId && other.tool === entry.tool) other.answer?.(outcome)
    }
  }

  const cancelApprovals = (sessionId) => {
    for (const [botId, sessions] of grants) {
      sessions.delete(sessionId)
      if (sessions.size === 0) grants.delete(botId)
    }
    for (const entry of pending.values()) {
      if (entry.sessionId === sessionId) entry.answer?.('cancelled')
    }
  }

  Object.assign(rt, { approvalsView, waitsForApproval, answerApproval, cancelApprovals, onApproval })
}
