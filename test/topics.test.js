import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, topicsOf } from '../index.js'
import { cleanTopicSlug } from '../src/host/topics.js'
import { savedStateNeedsRuntime } from '../src/host/session-ids.js'
import { fakeContext } from './fake-ctx.js'

function start(root) {
  const units = new Map()
  const ctx = fakeContext({ services: { sessionProjections: {
    register(definition) { units.set(definition.key, definition); return () => {} },
    stateOf() { return undefined },
  } } })
  let sequence = 0
  const workspaces = new Map()
  Object.assign(ctx, {
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
      create: async (path) => {
        const workspace = { id: `w${++sequence}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sequence}` }),
      resolveAgent: async id => ({ agent: { session: { id }, followup() {} } }),
      selectModel: async () => {},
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
  return { ctx, manager, call, tool }
}

test('topic slugs reject paths, reserved names, and empty input', () => {
  assert.equal(cleanTopicSlug(' Research-1 '), 'research-1')
  for (const value of ['', '../x', 'a/b', 'registry.json', 'a--b', '-a', 'a-']) assert.throws(() => cleanTopicSlug(value))
})

test('read-only topic endpoints accept null payloads from the client', async (t) => {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-topics-null-payload-'))
  process.env.DSH_HOME = root
  const { ctx, call } = start(root)
  t.after(async () => {
    await ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  assert.equal((await call('state', {})).ok, true)
  for (const endpoint of ['performance', 'schedules']) {
    const response = await call(endpoint, null)
    assert.equal(response.ok, true, `${endpoint}: ${JSON.stringify(response)}`)
  }
})

test('multiple topics share registrations but keep teams and sessions apart', async (t) => {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-topics-'))
  process.env.DSH_HOME = root
  const first = start(root)
  t.after(async () => {
    await first.ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  const firstState = (await first.call('state', {})).value
  const registrations = first.ctx.registeredTools.size
  const routes = first.manager.routes.size
  const sections = first.manager.sections.size
  const projections = first.manager.projections.size
  const created = await first.call('topic-create', { slug: 'deep-research', name: 'Deep research' })
  assert.equal(created.ok, true)
  const secondState = await first.call('state', {}, 'deep-research')
  assert.equal(secondState.value.currentTopic, 'deep-research')
  assert.equal(secondState.value.topics.length, 2)
  assert.equal(secondState.value.bots.length, 1)
  assert.notEqual(secondState.value.bots[0].id, firstState.bots[0].id)
  assert.equal(first.ctx.registeredTools.size, registrations)
  assert.equal(first.manager.routes.size, routes)
  assert.equal(first.manager.sections.size, sections)
  assert.equal(first.manager.projections.size, projections)

  const privateDir = join(root, 'topics', 'deep-research', 'workspaces', 'bots', 'researcher')
  mkdirSync(privateDir, { recursive: true })
  const made = await first.call('create-bot', { name: 'Researcher', role: 'Research', workDir: privateDir }, 'deep-research')
  assert.equal(made.ok, true)
  const secondBots = await first.tool('list_bots', {}, made.value.id)
  assert.match(secondBots, /Researcher/)
  const firstBots = await first.tool('list_bots', {}, firstState.bots[0].id)
  assert.doesNotMatch(firstBots, /Researcher/)

  for (const [endpoint, payload] of [
    ['send', { sessionId: made.value.id, text: 'Must not cross a topic boundary' }],
    ['chat', { botId: made.value.id }],
    ['update-bot', { id: made.value.id, name: 'Must not rename' }],
  ]) {
    const crossed = await first.call(endpoint, payload)
    assert.equal(crossed.ok, false, endpoint)
    assert.match(crossed.error.message, /selected topic/)
  }
  assert.equal((await first.call('state', {}, 'deep-research')).value.bots.find(bot => bot.id === made.value.id).name, 'Researcher')

  const otherWorkspace = await first.call('create-bot', { name: 'Intruder', workDir: privateDir })
  assert.equal(otherWorkspace.ok, false)
  assert.match(otherWorkspace.error.message, /Harness data/)

  const room = (await first.call('create-room', { name: 'Research', members: [secondState.value.bots[0].id, made.value.id] }, 'deep-research')).value
  const sharedProject = join(root, 'topics', 'deep-research', 'workspaces', 'shared', 'project')
  mkdirSync(sharedProject, { recursive: true })
  assert.equal((await first.call('update-room', { id: room.id, workDir: sharedProject }, 'deep-research')).value.room.workDir, sharedProject)
  assert.match((await first.call('update-room', { id: room.id, workDir: privateDir }, 'deep-research')).error.message, /inside the shared workspace/)
  const otherRoom = (await first.call('create-room', { name: 'Other', members: [firstState.bots[0].id, (await first.call('create-bot', { name: 'Other Bot' })).value.id] })).value
  assert.match((await first.call('update-room', { id: otherRoom.id, workDir: sharedProject })).error.message, /Harness data|inside the shared workspace/)
  assert.equal(first.manager.runtimeFor('deep-research').workDirOf({ botId: made.value.id, roomId: room.id }), sharedProject)
  assert.equal(first.manager.runtimeFor('deep-research').workDirOf({ botId: made.value.id }), privateDir)

  const renamed = await first.call('topic-rename', { slug: 'deep-research', name: 'Verified research' })
  assert.equal(renamed.value.name, 'Verified research')
  assert.equal((await first.call('topic-create', { slug: 'deep-research', name: 'Duplicate' })).ok, false)

  const restored = start(root)
  t.after(() => restored.ctx.dispose())
  const restoredState = await restored.call('state', {}, 'deep-research')
  assert.equal(restoredState.value.currentTopic, 'deep-research')
  assert.equal(restoredState.value.topics[1].name, 'Verified research')
  assert.equal(restoredState.value.bots.length, 2)
  assert.equal(restored.ctx.registeredTools.size, registrations)
})

test('v1 topic registries migrate with empty scope and coordinator fallback', async (t) => {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-topic-registry-'))
  process.env.DSH_HOME = root
  mkdirSync(join(root, 'topics'), { recursive: true })
  writeFileSync(join(root, 'topics', 'registry.json'), JSON.stringify({ version: 1, topics: [{ slug: 'topic-research', name: 'Research', createdAt: 1 }] }))
  const current = start(root)
  t.after(async () => {
    await current.ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  assert.deepEqual(current.manager.list()[0], { slug: 'topic-research', name: 'Research', createdAt: 1, purpose: '', scope: '' })
  const saved = JSON.parse(readFileSync(join(root, 'topics', 'registry.json'), 'utf8'))
  assert.equal(saved.version, 2)
  assert.equal(saved.topics[0].scope, '')
  assert.equal(saved.topics[0].coordinatorBotId, undefined)
})


test('cold topics load on demand and session events dispatch only to their owner', async (t) => {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-topic-lazy-'))
  process.env.DSH_HOME = root
  const initial = start(root)
  await initial.call('state', {})
  await initial.call('topic-create', { slug: 'idle-topic', name: 'Idle topic' })
  const second = (await initial.call('state', {}, 'idle-topic')).value
  const sessionId = second.bots[0].id
  await initial.ctx.dispose()

  const restored = start(root)
  t.after(async () => {
    await restored.ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  const firstRuntime = restored.manager.runtimes.get('topic-research')
  const secondRuntime = restored.manager.runtimes.get('idle-topic')
  assert.equal(firstRuntime.isActive(), true)
  assert.equal(secondRuntime.isActive(), false)
  assert.equal(secondRuntime.hasLoaded(), false)
  assert.equal(restored.manager.sessions.get(sessionId), secondRuntime)
  assert.equal(restored.ctx.listeners.get('session/event').length, 1)

  let firstEvents = 0
  let secondEvents = 0
  restored.manager.on(firstRuntime, 'session/event', () => { firstEvents += 1 })
  restored.manager.on(secondRuntime, 'session/event', () => { secondEvents += 1 })
  const dispatch = restored.ctx.listeners.get('session/event')[0]
  dispatch({ id: sessionId }, { type: 'test/event' })
  assert.equal(firstEvents, 0)
  assert.equal(secondEvents, 1)
  assert.equal(secondRuntime.isActive(), true)
  assert.equal(secondRuntime.hasLoaded(), true)
  assert.equal(restored.ctx.listeners.get('session/event').length, 1)

  dispatch({ id: 'not-indexed' }, { type: 'test/event' })
  assert.equal(firstEvents, 1)
  assert.equal(secondEvents, 2)
})


test('unknown Agent events skip cold topics, while an identified Session wakes its owner', async (t) => {
  const previous = process.env.DSH_HOME
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-topic-events-'))
  process.env.DSH_HOME = root
  const { ctx, manager, call } = start(root)
  t.after(async () => {
    await ctx.dispose()
    rmSync(root, { recursive: true, force: true })
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  assert.equal((await call('topic-create', { slug: 'cold-topic', name: 'Cold topic' })).ok, true)
  const active = manager.defaultRuntime()
  const cold = manager.runtimes.get('cold-topic')
  assert.equal(cold.isActive(), false)
  let activeCalls = 0
  let coldCalls = 0
  const installed = new Set(ctx.listeners.get('agent/pre-step'))
  manager.on(active, 'agent/pre-step', (_payload, next) => { activeCalls += 1; return next() })
  manager.on(cold, 'agent/pre-step', (_payload, next) => { coldCalls += 1; return next() })
  const dispatch = async sessionId => {
    for (const listener of ctx.listeners.get('agent/pre-step').filter(listener => !installed.has(listener))) {
      assert.equal(await listener({ agent: { id: sessionId } }, () => 'passed'), 'passed')
    }
  }
  await dispatch('ordinary-dsh-session')
  assert.equal(activeCalls, 1)
  assert.equal(coldCalls, 0)
  assert.equal(cold.isActive(), false)

  manager.sessions.set('child-session', cold)
  await dispatch('child-session')
  assert.equal(activeCalls, 1)
  assert.equal(coldCalls, 1)
  assert.equal(cold.isActive(), true)

  await dispatch('another-unknown-session')
  assert.equal(activeCalls, 2)
  assert.equal(coldCalls, 2)
})


test('saved background work and external connections keep a cold topic active', () => {
  assert.equal(savedStateNeedsRuntime({ bots: {}, rooms: {} }), false)
  assert.equal(savedStateNeedsRuntime({ bots: { b: { tasks: [{ status: 'running' }] } } }), true)
  assert.equal(savedStateNeedsRuntime({ bots: {}, works: { w: { open: ['child'] } } }), true)
  assert.equal(savedStateNeedsRuntime({ bots: {}, rooms: { r: { goal: { status: 'active' } } } }), true)
  assert.equal(savedStateNeedsRuntime({ bots: {}, im: { connections: { c: { enabled: true } } } }), true)
  assert.equal(savedStateNeedsRuntime({ bots: {}, im: { connections: { c: { enabled: false } } } }), false)
  assert.equal(savedStateNeedsRuntime({ bots: {}, connectors: { mail: {} } }), true)
})
