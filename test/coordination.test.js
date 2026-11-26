import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, topicsOf } from '../index.js'
import { answerSender } from '../src/host/turns.js'
import { SOURCE_KIND } from '../src/host/constants.js'
import { fakeContext } from './fake-ctx.js'

function start(root) {
  const ctx = fakeContext()
  const agents = new Map()
  let sequence = 0
  const workspaces = new Map()
  const agentOf = id => {
    if (!agents.has(id)) {
      const calls = []
      agents.set(id, {
        id,
        session: { id, requestHeader: () => undefined },
        calls,
        followup(message) { calls.push(['followup', message]) },
        steer(message) { calls.push(['steer', message]) },
        inject(message) { calls.push(['inject', message]) },
        cancel() {},
        inbox: { nextStep: [], nextTurn: [], remove: () => false },
      })
    }
    return agents.get(id)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
      create: async path => {
        const workspace = { id: `w${++sequence}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sequence}` }),
      resolveAgent: async id => ({ agent: agentOf(id) }),
      selectModel: async () => {},
      page: async () => ({ records: [], hasMore: false }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = options => { route = options; return register(options) }
  const manager = (apply(ctx, { home: join(root, 'legacy-bot') }), topicsOf(ctx))
  const call = async (endpoint, payload, topic) => (await route.fetch(new Request('http://localhost/api/bot', {
    method: 'POST', body: JSON.stringify({ endpoint, payload, topic }),
  }))).json()
  const tool = (name, args, sessionId) => {
    const runtime = manager.sessions.get(sessionId) ?? manager.defaultRuntime()
    return runtime.teamTools.find(def => def.name === name).execute(args, { agent: { id: sessionId, session: { id: sessionId } } })
  }
  return { ctx, manager, agents, call, tool }
}

async function fixture(t) {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-coordination-'))
  process.env.DSH_HOME = root
  let current = start(root)
  t.after(async () => {
    await current.ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  const first = (await current.call('state', {})).value.bots[0]
  await current.call('topic-create', { slug: 'alpha', name: 'Alpha', purpose: 'Public research', scope: 'Use public sources only' })
  const second = (await current.call('state', {}, 'alpha')).value.bots[0]
  return {
    root, first, second,
    get current() { return current },
    async restart() {
      await current.ctx.dispose()
      current = start(root)
      return current
    },
  }
}

const waitFor = async (check) => {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('condition not reached')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const requestOf = (env, bot) => env.agents.get(bot.id).calls.map(([, message]) => message).findLast(message => message.source?.role === 'request')

test('Main Bots configure topic teams while permissions and target validation stay enforced', async (t) => {
  const env = await fixture(t)
  const { current, first, second } = env
  const made = await current.tool('create_bot', { topic: 'alpha', name: 'Researcher', role: 'Research', instructions: 'Find public evidence' }, first.id)
  assert.match(made, /Created Researcher in Alpha/)
  const worker = current.manager.runtimeFor('alpha').state.mainBotIds[0] === second.id
    ? Object.values(current.manager.runtimeFor('alpha').state.bots).find(bot => bot.name === 'Researcher')
    : undefined
  assert.ok(worker)
  assert.equal((await current.tool('delegate_topic', { topic: 'topic-research', message: 'not allowed' }, worker.id)).startsWith('Only the topic coordinator'), true)
  assert.match(await current.tool('list_bots', { topic: 'alpha' }, first.id), new RegExp(`Researcher \\[${worker.id}\\]`))
  assert.match(await current.tool('update_bot', { topic: 'alpha', bot: 'Researcher', role: 'Scout' }, first.id), /Updated Researcher in Alpha/)
  assert.equal(worker.role, 'Scout')
  assert.match(await current.tool('update_topic', { slug: 'alpha', coordinator: second.id }, first.id), /Updated topic Alpha/)
  assert.equal(current.manager.runtimeFor('alpha').topic.coordinatorBotId, second.id)
  assert.equal((await current.call('topic-update', { slug: 'alpha', coordinator: second.id })).value.coordinatorBotId, second.id)
  const rejected = await current.call('topic-update', { slug: 'alpha', name: 'Broken', coordinator: worker.id })
  assert.equal(rejected.ok, false)
  assert.equal(current.manager.runtimeFor('alpha').topic.name, 'Alpha')
  assert.match(await current.tool('update_topic', { slug: 'alpha', coordinator: worker.id }, first.id), /coordinator must be a Main Bot/)
  assert.match(await current.tool('create_topic', { slug: 'not-allowed', name: 'No' }, worker.id), /Only a Main Bot/)
  const prompt = current.ctx.sections.get('bot-identity').text({ agent: { id: second.id } })
  assert.match(prompt, /Division of work: Public research/)
  assert.match(prompt, /Work scope: Use public sources only/)
  const view = (await current.call('topic-status')).value
  assert.equal(view.topics.find(topic => topic.slug === 'alpha').coordinatorBotId, second.id)
})

test('coordinators delegate idempotently, report live calls, return replies, and reject cycles', async (t) => {
  const env = await fixture(t)
  const { current, first, second } = env
  const source = current.manager.defaultRuntime()
  const target = current.manager.runtimeFor('alpha')
  const args = { topic: 'alpha', message: 'Compare current public evidence', request_id: 'compare-v1' }
  const receipt = await current.tool('delegate_topic', args, first.id)
  assert.match(receipt, /Delegated to Alpha coordinator/)
  assert.equal(await current.tool('delegate_topic', args, first.id), receipt)
  const incoming = requestOf(current, second)
  assert.ok(incoming)
  assert.match(incoming.content[0].text, /Cross-topic request/)
  assert.equal(target.state.works[incoming.source.exchangeId].from, second.id)

  target.live.set(second.id, { turn: 1, info: undefined, joined: [], since: Date.now(), texts: [] })
  let view = (await current.call('topic-status')).value
  assert.equal(view.calls[0].status, 'queued')
  target.live.set(second.id, { turn: 1, info: incoming.source, joined: [], since: Date.now(), texts: [] })
  assert.match(await current.tool('delegate_topic', { topic: 'topic-research', message: 'circular' }, second.id), /circular delegation chain/)
  view = (await current.call('topic-status')).value
  assert.equal(view.calls[0].status, 'running')
  assert.equal(view.topics.find(topic => topic.slug === 'alpha').state, 'working')
  assert.equal(view.topics.find(topic => topic.slug === 'alpha').incoming, 1)
  assert.equal(view.topics.find(topic => topic.slug === 'topic-research').outgoing, 1)

  answerSender(target, second.id, incoming.source, 'Evidence compared')
  await waitFor(() => current.manager.coordination.records.get(incoming.source.exchangeId)?.status === 'completed')
  view = (await current.call('topic-status')).value
  assert.equal(view.calls[0].status, 'completed')
  assert.equal(source.state.works[incoming.source.exchangeId], undefined)
  const reply = current.agents.get(first.id).calls.map(([, message]) => message).find(message => message.source?.replyTo === incoming.source.exchangeId)
  assert.ok(reply)
  assert.match(reply.content[0].text, /Evidence compared/)

  target.live.delete(second.id)
  assert.match(await current.tool('delegate_topic', { topic: 'topic-research', message: 'Reverse independent task' }, second.id), /Delegated to Research coordinator/)
  assert.ok(requestOf(current, first))
})

test('a failed target turn is visible and a delivered request survives restart without duplication', async (t) => {
  const env = await fixture(t)
  const { first, second } = env
  let current = env.current
  await current.tool('delegate_topic', { topic: 'alpha', message: 'Fail this task', request_id: 'failure-v1' }, first.id)
  const failedRequest = requestOf(current, second)
  answerSender(current.manager.runtimeFor('alpha'), second.id, failedRequest.source, 'Model failed', undefined, { failure: { code: 'AUTH' } })
  await waitFor(() => current.manager.coordination.records.get(failedRequest.source.exchangeId)?.status === 'failed')
  let view = (await current.call('topic-status')).value
  assert.equal(view.calls[0].status, 'failed')
  assert.equal(view.calls[0].error, 'AUTH')

  await current.tool('delegate_topic', { topic: 'alpha', message: 'Survive restart', request_id: 'restart-v1' }, first.id)
  const pending = requestOf(current, second)
  const target = current.manager.runtimeFor('alpha')
  await target.save({ required: true })
  await current.manager.defaultRuntime().save({ required: true })
  const before = current.agents.get(second.id).calls.length
  current = await env.restart()
  view = (await current.call('topic-status')).value
  assert.equal(view.calls.find(call => call.id === pending.source.exchangeId).status, 'waiting')
  assert.equal(current.agents.has(second.id), false)
  assert.equal(before > 0, true)
  const source = { kind: SOURCE_KIND, role: 'request', exchangeId: pending.source.exchangeId, senderSessionId: second.id }
  answerSender(current.manager.runtimeFor('alpha'), second.id, source, 'Recovered result')
  await waitFor(() => current.manager.coordination.records.get(source.exchangeId)?.status === 'completed')
  view = (await current.call('topic-status')).value
  assert.equal(view.calls.find(call => call.id === pending.source.exchangeId).status, 'completed')
  assert.equal(current.agents.get(first.id).calls.filter(([, message]) => message.source?.replyTo === pending.source.exchangeId).length, 1)
})

test('an unconfirmed delivery becomes uncertain after restart without being sent again', async (t) => {
  const env = await fixture(t)
  const { first, second } = env
  let current = env.current
  await current.tool('delegate_topic', { topic: 'alpha', message: 'Unknown delivery', request_id: 'uncertain-v1' }, first.id)
  const pending = requestOf(current, second)
  const target = current.manager.runtimeFor('alpha')
  target.state.exchanges = target.state.exchanges.filter(entry => entry.id !== pending.source.exchangeId)
  target.ledger.drop(`pair-${second.id}-${second.id}`)
  await target.ledger.flush()
  await target.save({ required: true })
  current = await env.restart()
  const view = (await current.call('topic-status')).value
  assert.equal(view.calls.find(call => call.id === pending.source.exchangeId).status, 'uncertain')
  assert.equal(current.agents.has(second.id), false)
})

test('a long cross-topic reply keeps its attachment metadata', async (t) => {
  const { current, first, second } = await fixture(t)
  await current.tool('delegate_topic', { topic: 'alpha', message: 'Long answer' }, first.id)
  const incoming = requestOf(current, second)
  const file = { attachmentId: 'sha256:test', name: 'answer.txt', bytes: 21000 }
  answerSender(current.manager.runtimeFor('alpha'), second.id, incoming.source, 'Whole answer', { text: 'Answer start', files: [file], length: 21000 })
  const source = current.manager.defaultRuntime()
  await waitFor(() => source.exchangesOf(first.id, first.id).some(entry => entry.replyTo === incoming.source.exchangeId))
  const reply = source.exchangesOf(first.id, first.id).find(entry => entry.replyTo === incoming.source.exchangeId)
  assert.equal(reply.length, 21000)
  assert.deepEqual(reply.files, [file])
  const delivered = current.agents.get(first.id).calls.map(([, message]) => message).find(message => message.source?.replyTo === incoming.source.exchangeId)
  assert.deepEqual(delivered.content[1].attachment, file)
})
