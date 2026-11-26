import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, topicsOf } from '../index.js'
import { fakeContext } from './fake-ctx.js'

test('performance aggregates all DSH, topic, Bot, and ordinary Session metrics once', async (t) => {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-performance-'))
  process.env.DSH_HOME = root
  const values = {
    c1: { llmMs: 100, ttftMs: 40, ttftSteps: 1, decodeMs: 60, decodeTokens: 6 },
    c2: { llmMs: 200, ttftMs: 80, ttftSteps: 2, decodeMs: 120, decodeTokens: 12 },
    r2: { llmMs: 50, ttftMs: 10, ttftSteps: 1, decodeMs: 40, decodeTokens: 4 },
    o1: { llmMs: 25, ttftMs: 5, ttftSteps: 1, decodeMs: 20, decodeTokens: 2 },
  }
  const ctx = fakeContext({ services: { sessionProjections: {
    register() { return () => {} },
    snapshot(session) { return { values: { sessionStats: values[session.id] } } },
  } } })
  let workspaceSequence = 0
  let sessionSequence = 0
  Object.assign(ctx, {
    workspaceRegistry: {
      get: () => undefined,
      resolveByPath: async () => undefined,
      create: async path => ({ id: `w${++workspaceSequence}`, path }),
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: Object.keys(values)[sessionSequence++] ?? `extra-${sessionSequence}` }),
      resolveAgent: async id => ({ agent: { session: { id }, followup() {} } }),
      selectModel: async () => {},
      list: async () => ({ items: Object.keys(values).map(sessionId => ({ sessionId })) }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = options => { route = options; return register(options) }
  apply(ctx, { home: join(root, 'legacy-bot') })
  assert.ok(topicsOf(ctx))
  const call = async (endpoint, payload, topic) => (await route.fetch(new Request('http://localhost/api/bot', {
    method: 'POST', body: JSON.stringify({ endpoint, payload, topic }),
  }))).json()
  t.after(async () => {
    await ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })

  await call('state', {})
  await call('topic-create', { slug: 'alpha', name: 'Alpha' })
  await call('create-bot', { name: 'Researcher' }, 'alpha')
  const response = await call('performance')
  assert.equal(response.ok, true)
  const result = response.value
  assert.equal(result.topics.length, 2)
  assert.equal(result.bots.length, 3)
  assert.equal(result.overall.llmMs, 375)
  assert.equal(result.overall.ttftMs, 135)
  assert.equal(result.overall.ttftSteps, 5)
  assert.equal(result.overall.decodeMs, 240)
  assert.equal(result.overall.decodeTokens, 24)
  assert.equal(result.overall.prefillMs, 135)
  assert.equal(result.overall.sessions, 4)
  assert.equal(result.other.llmMs, 25)
  assert.equal(result.other.sessions, 1)
  assert.equal(result.topics[0].llmMs, 100)
  assert.equal(result.topics[1].llmMs, 250)
  assert.equal(result.bots.find(bot => bot.name === 'Researcher').topicName, 'Alpha')

  const writer = await call('create-bot', { name: 'Writer' })
  assert.equal(writer.ok, true, JSON.stringify(writer))
  const made = await call('create-room', { members: ['c1', writer.value.id], name: 'Ops' })
  assert.equal(made.ok, true, JSON.stringify(made))
  const room = made.value
  const runtime = topicsOf(ctx).defaultRuntime()
  runtime.botOf('c1').segments = [null]
  const group = runtime.roomOf(room.id)
  assert.ok(group, JSON.stringify({ room, rooms: Object.keys(runtime.state.rooms) }))
  group.sessions = { c1: null }
  group.segments = { c1: [null] }
  const withEmptyEntries = await call('performance')
  assert.equal(withEmptyEntries.ok, true, JSON.stringify(withEmptyEntries))
  assert.equal(withEmptyEntries.value.overall.llmMs, 375)
  assert.equal(withEmptyEntries.value.overall.sessions, 4)
})


test('performance builds one team index and reads each distinct Session once with bounded concurrency', async () => {
  const { install } = await import('../src/host/performance.js')
  const bots = {}
  const rooms = {}
  for (let index = 0; index < 40; index++) bots[`b${index}`] = { id: `b${index}`, name: `Bot ${index}`, segments: [] }
  let membershipReads = 0
  for (let index = 0; index < 80; index++) {
    const botId = `b${index % 40}`
    rooms[`r${index}`] = {
      get members() { membershipReads += 1; return [botId] },
      sessions: { [botId]: `g${index}` },
      segments: {},
    }
  }
  let reads = 0
  let active = 0
  let maximumActive = 0
  const rt = {
    state: { bots, rooms },
    async load() {},
    chatOf: id => id,
    ctx: { get: name => name === 'sessionProjections' ? { snapshot: () => ({ values: { sessionStats: { llmMs: 1 } } }) } : undefined },
    async resolveAgent(sessionId) {
      reads += 1
      active += 1
      maximumActive = Math.max(maximumActive, active)
      await new Promise(resolve => setImmediate(resolve))
      active -= 1
      return { session: { id: sessionId } }
    },
  }
  install(rt)
  const result = await rt.performanceView()
  assert.equal(reads, 120)
  assert.equal(membershipReads, 80)
  assert.equal(result.overall.sessions, 120)
  assert.equal(result.bots.length, 40)
  assert.ok(result.bots.every(bot => bot.sessions === 3))
  assert.ok(maximumActive > 1)
  assert.ok(maximumActive <= 8)
})


test('performance reads exact projections without activating historical Sessions', async () => {
  const { install } = await import('../src/host/performance.js')
  let reads = 0
  let activations = 0
  const rt = {
    state: { bots: { b1: { id: 'b1', name: 'One', segments: [{ sessionId: 'b1-old' }] } }, rooms: {} },
    async load() {},
    chatOf: id => id,
    async resolveAgent() { activations += 1; throw new Error('must not activate') },
    ctx: {
      get: name => name === 'sessionProjections' ? {} : undefined,
      sessionController: {
        async projections({ sessionId }, signal) {
          reads += 1
          assert.equal(signal.aborted, false)
          return { kind: 'sequenced', values: { sessionStats: { llmMs: sessionId === 'b1' ? 10 : 20, decodeMs: 4 } } }
        },
      },
    },
  }
  install(rt)
  const result = await rt.performanceView()
  assert.equal(reads, 2)
  assert.equal(activations, 0)
  assert.equal(result.overall.llmMs, 30)
  assert.equal(result.overall.decodeMs, 8)
  assert.equal(result.overall.sessions, 2)
})


test('topic performance shares an in-flight read and caches its result briefly', async () => {
  const { TopicManager } = await import('../src/host/topics.js')
  let builds = 0
  let release
  const manager = {
    buildPerformanceView() {
      builds += 1
      return new Promise(resolve => { release = resolve })
    },
  }
  const view = TopicManager.prototype.performanceView
  const first = view.call(manager)
  const second = view.call(manager)
  assert.equal(builds, 1)
  release({ overall: { sessions: 1 } })
  assert.equal((await first).overall.sessions, 1)
  assert.strictEqual(await second, await first)
  assert.strictEqual(await view.call(manager), await first)
  assert.equal(builds, 1)
  manager.performanceCache.at = Date.now() - 10_001
  const refreshed = view.call(manager)
  release({ overall: { sessions: 2 } })
  await refreshed
  assert.equal(builds, 2)
})
