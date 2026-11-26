import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NAME_MAX } from './requests.js'
import { isActiveTask } from './threads.js'
import { teamIndexOf } from './team-index.js'

const ACTIVE = new Set(['queued', 'running', 'waiting'])
const CLOSED = new Set(['completed', 'failed', 'uncertain'])
const KEPT_CLOSED = 200
const DEPTH_MAX = 8

const errorText = (runtime, error) => runtime.redactSecrets?.(String(error?.message ?? error)).slice(0, 300) || String(error?.message ?? error).slice(0, 300)

export class TopicCoordination {
  constructor(manager) {
    this.manager = manager
    this.path = join(manager.root, 'coordination.json')
    this.records = new Map()
    this.ready = Promise.resolve()
  }

  start() {
    let saved
    try { saved = JSON.parse(readFileSync(this.path, 'utf8')) } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      return
    }
    if (saved?.version !== 1 || !Array.isArray(saved.requests)) throw new Error('Unsupported topic coordination registry')
    for (const entry of saved.requests) {
      if (typeof entry?.id !== 'string' || typeof entry.source !== 'string' || typeof entry.target !== 'string') continue
      this.records.set(entry.id, { ...entry, summary: String(entry.summary ?? '').slice(0, 160) })
    }
    const pending = new Set()
    for (const record of this.records.values()) {
      if (!ACTIVE.has(record.status) && record.status !== 'completing') continue
      pending.add(record.source)
      pending.add(record.target)
    }
    const runtimes = [...this.manager.runtimes.values()].filter(runtime => pending.has(runtime.topic.slug))
    for (const runtime of runtimes) runtime.activate?.()
    this.ready = Promise.all(runtimes.map(runtime => runtime.load())).then(() => {
      for (const record of this.records.values()) {
        if (!ACTIVE.has(record.status) && record.status !== 'completing') continue
        const target = this.manager.runtimes.get(record.target)
        const source = this.manager.runtimes.get(record.source)
        if (record.status === 'completing') {
          const delivered = source?.exchangesOf(record.sourceBot, record.sourceBot).some(entry => entry.id === record.replyId && entry.replyTo === record.id)
          record.status = delivered ? record.outcome ?? 'completed' : 'uncertain'
        } else {
          const delivered = target?.exchangesOf(record.targetBot, record.targetBot).some(entry => entry.id === record.id && entry.role === 'request')
          if (!delivered) record.status = 'uncertain'
          else record.status = 'waiting'
        }
        record.updatedAt = Date.now()
      }
      this.save()
    })
  }

  save() {
    const active = []
    const closed = []
    for (const record of this.records.values()) (CLOSED.has(record.status) ? closed : active).push(record)
    closed.sort((a, b) => b.updatedAt - a.updatedAt)
    const requests = [...active, ...closed.slice(0, KEPT_CLOSED)]
    this.records = new Map(requests.map(record => [record.id, record]))
    mkdirSync(this.manager.root, { recursive: true })
    const temp = `${this.path}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify({ version: 1, requests }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.path)
  }

  handlesReply(runtime, id) {
    const record = this.records.get(id)
    return record !== undefined && record.target === runtime.topic.slug && record.status !== 'completed' && record.status !== 'failed' && record.status !== 'completing'
  }

  async complete({ target, id, text, long, outcome = 'completed', error }) {
    await this.ready
    const record = this.records.get(id)
    if (!this.handlesReply(target, id)) return
    const source = this.manager.runtimeFor(record.source)
    const sourceBot = source.botOf(record.sourceBot)
    if (sourceBot === undefined) {
      record.status = 'failed'
      record.error = 'The requesting Bot no longer exists.'
      record.updatedAt = Date.now()
      this.save()
      return
    }
    record.status = 'completing'
    record.outcome = outcome
    record.replyId = randomUUID()
    if (error) record.error = errorText(target, error)
    record.updatedAt = Date.now()
    this.save()
    const parent = source.closeWork(id, `${target.topic.name} coordinator`, text)
    const sender = this.manager.coordinatorOf(source) ?? sourceBot
    try {
      await source.deliver({
        fromId: sender.id,
        toId: sourceBot.id,
        senderName: `${target.topic.name} / ${target.botOf(record.targetBot)?.name ?? 'coordinator'}`,
        text: long?.text ?? text,
        ...(long?.length === undefined ? {} : { files: long.files, length: long.length }),
        role: 'reply',
        replyTo: id,
        exchangeId: record.replyId,
        ...(parent ? { work: parent } : {}),
      })
      record.status = outcome
      delete record.replyId
      record.updatedAt = Date.now()
      this.save()
    } catch (failure) {
      record.status = 'uncertain'
      record.error = errorText(source, failure)
      record.updatedAt = Date.now()
      this.save()
      throw failure
    }
  }

  async delegate({ source, exec, args }) {
    await this.ready
    const caller = source.botOf(source.selfOf(exec.agent?.id))
    if (caller === undefined) return 'Only Bots on the team can delegate work.'
    const coordinator = this.manager.coordinatorOf(source)
    if (coordinator?.id !== caller.id) return `Only the topic coordinator (${coordinator?.name ?? 'the first Main Bot'}) can delegate to another topic. Ask that Bot with message_bot.`
    if (source.groupOwners.has(exec.agent?.id)) return 'Use delegate_topic in your own chat, not in a group chat.'
    const target = this.manager.runtimeFor(args.topic)
    if (target === source) return 'Choose another topic.'
    const message = String(args.message ?? '').replace(/\r\n?/g, '\n').trim()
    if (message === '') return 'Write a self-contained task to delegate.'
    const name = typeof args.request_id === 'string' ? args.request_id.trim() : ''
    if (name.length > NAME_MAX) return `The request_id is ${name.length} characters long; a request name is at most ${NAME_MAX}.`
    await target.load()
    await target.bootstrap()
    const targetBot = this.manager.coordinatorOf(target)
    if (targetBot === undefined) return `Topic ${target.topic.name} has no Main Bot to coordinate it.`
    const turn = source.live.get(exec.agent?.id)
    const parentWork = source.workOf(turn?.info)
    const parent = this.records.get(parentWork)
    const chain = [...(parent?.chain ?? [source.topic.slug])]
    if (chain.includes(target.topic.slug)) return `Not sent: this would create a circular delegation chain (${[...chain, target.topic.slug].join(' → ')}).`
    if (chain.length >= DEPTH_MAX) return `Not sent: a delegation chain can contain at most ${DEPTH_MAX} topics.`
    const request = name === '' ? undefined : source.requestIdentity({
      caller: caller.id,
      context: `topic:${source.topic.slug}`,
      name,
      payload: { to: target.topic.slug, message },
    })
    const answer = outcome => {
      if (outcome.status === 'replay') return outcome.receipt
      if (outcome.status === 'conflict') throw new Error(`request_id "${name}" was already used for a different request.`)
      if (outcome.status === 'uncertain') throw new Error(`request_id "${name}" has an uncertain outcome. Check the Topics management page before trying again.`)
      if (outcome.status === 'expired') return `request_id "${name}" was already admitted. Its receipt is no longer kept; use a new id for new work.`
      if (outcome.status === 'readonly') throw new Error('This window cannot save the team, so it cannot record request_id.')
      return outcome.receipt
    }
    if (request !== undefined) {
      const seen = await source.knownRequest(request)
      if (seen !== undefined) return answer(seen)
    }
    const send = async () => {
      const id = randomUUID()
      const record = {
        id,
        source: source.topic.slug,
        target: target.topic.slug,
        sourceBot: caller.id,
        targetBot: targetBot.id,
        parentId: parent?.id,
        chain: [...chain, target.topic.slug],
        summary: source.redactSecrets?.(message).slice(0, 160) ?? message.slice(0, 160),
        status: 'queued',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      this.records.set(id, record)
      this.save()
      let delivered = false
      try {
        source.openWork(id, { from: caller.id, to: caller.id, parent: parentWork })
        await source.save({ required: true })
        target.openWork(id, { from: targetBot.id, to: targetBot.id })
        await target.save({ required: true })
        const long = await source.attachLong(message, `Task for ${target.topic.name}.txt`)
        if (long === undefined) throw new Error('This DeepSeek Harness cannot send a message that long as a file.')
        const text = `[Cross-topic request ${id} from ${source.topic.name} / ${caller.name}. Your final reply returns automatically.]\n${long.text}`
        await target.deliver({ fromId: targetBot.id, toId: targetBot.id, senderName: `${source.topic.name} / ${caller.name}`, text, ...(long.length === undefined ? {} : { files: long.files, length: long.length }), role: 'request', exchangeId: id })
        delivered = true
        record.status = 'waiting'
        record.updatedAt = Date.now()
        this.save()
        return `Delegated to ${target.topic.name} coordinator ${targetBot.name}. Request ${id}. The reply arrives later; do not wait, poll, or resend.`
      } catch (error) {
        record.status = delivered ? 'uncertain' : 'failed'
        record.error = errorText(source, error)
        record.updatedAt = Date.now()
        source.closeWork(id, `${target.topic.name} coordinator`, record.error)
        target.closeWork(id, `${source.topic.name} coordinator`, record.error)
        this.save()
        throw error
      }
    }
    return request === undefined ? await send() : answer(await source.admitRequest(request, send))
  }

  callsView() {
    return [...this.records.values()].map(record => {
      let status = record.status
      if (ACTIVE.has(status)) {
        const target = this.manager.runtimes.get(record.target)
        const live = target?.live.get(record.targetBot)
        const working = live?.turn !== undefined && (live.info?.exchangeId === record.id || (live.joined ?? []).some(entry => entry.info?.exchangeId === record.id))
        status = working ? 'running' : live?.turn !== undefined ? 'queued' : 'waiting'
      }
      return {
        id: record.id,
        source: record.source,
        target: record.target,
        sourceBot: record.sourceBot,
        targetBot: record.targetBot,
        parentId: record.parentId,
        status,
        summary: record.summary,
        error: record.error,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      }
    }).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async managementView() {
    await this.ready
    if (this.viewPromise !== undefined) return this.viewPromise
    this.viewPromise = this.buildManagementView()
      .finally(() => { this.viewPromise = undefined })
    return this.viewPromise
  }

  async buildManagementView() {
    const calls = this.callsView()
    const incoming = new Map()
    const outgoing = new Map()
    for (const call of calls) {
      if (!ACTIVE.has(call.status)) continue
      incoming.set(call.target, (incoming.get(call.target) ?? 0) + 1)
      outgoing.set(call.source, (outgoing.get(call.source) ?? 0) + 1)
    }
    const topics = []
    for (const runtime of this.manager.runtimes.values()) {
      await runtime.activate?.()
      await runtime.load()
      const coordinator = this.manager.coordinatorOf(runtime)
      const index = teamIndexOf(runtime)
      const approvals = new Map()
      for (const approval of runtime.approvalsView?.() ?? []) {
        approvals.set(approval.botId, (approvals.get(approval.botId) ?? 0) + 1)
      }
      const bots = Object.values(runtime.state.bots).map(bot => {
        const activeTasks = (bot.tasks ?? []).filter(isActiveTask)
        const sessions = [...new Set([runtime.chatOf(bot.id), ...index.groupsByBot.get(bot.id) ?? [], ...activeTasks.map(task => task.sessionId)])]
        const running = sessions.some(id => runtime.live.get(id)?.turn !== undefined)
        const waiting = !running && (index.waitingByBot.get(bot.id) ?? 0) > 0
        const approvalCount = approvals.get(bot.id) ?? 0
        const attention = approvalCount > 0 || bot.blocked !== undefined
        return {
          id: bot.id,
          name: bot.name,
          role: bot.role,
          color: bot.color,
          main: runtime.isMain(bot.id),
          model: bot.appliedModel ?? bot.model ?? null,
          state: running ? 'working' : waiting ? 'waiting' : 'idle',
          activeTasks: activeTasks.length,
          approvalCount,
          attention,
          ...(bot.blocked ? { blocked: { code: bot.blocked.code, at: bot.blocked.at } } : {}),
          ...(running || waiting ? { summary: runtime.statusOf(bot.id) } : {}),
        }
      })
      const inbound = incoming.get(runtime.topic.slug) ?? 0
      const outbound = outgoing.get(runtime.topic.slug) ?? 0
      const state = bots.some(bot => bot.state === 'working') ? 'working' : bots.some(bot => bot.state === 'waiting' || bot.attention) || inbound + outbound > 0 ? 'waiting' : 'idle'
      topics.push({
        ...runtime.topic,
        coordinatorBotId: coordinator?.id ?? null,
        coordinatorName: coordinator?.name ?? null,
        state,
        bots,
        activeBots: bots.filter(bot => bot.state !== 'idle' || bot.attention).length,
        incoming: inbound,
        outgoing: outbound,
      })
    }
    return { topics, calls, generatedAt: Date.now() }
  }
}
