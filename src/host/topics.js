import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dshHomeOf } from './folders.js'
import { ROUTE } from './constants.js'
import { addPerformance, emptyPerformance, performanceOf } from './performance.js'
import { TopicCoordination } from './coordination.js'
import { savedStateNeedsRuntime, sessionIdsOfState } from './session-ids.js'

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const RESERVED = new Set(['registry.json', 'bot', 'profiles', 'sessions', 'storages'])
const GLOBAL_EVENTS = new Set(['llm/adapters-updated', 'credentials/reference-updated', 'credentials/record-updated', 'settings/document-updated'])
const DEFAULT_TOPIC = { slug: 'topic-research', name: 'Research', purpose: '', scope: '' }
const PURPOSE_MAX = 120
const SCOPE_MAX = 4000

export function cleanTopicSlug(value) {
  const slug = String(value ?? '').trim().toLowerCase()
  if (!SLUG.test(slug) || slug.includes('--') || RESERVED.has(slug)) throw Object.assign(new Error('Use 1–64 lowercase letters, digits, or single hyphens for the topic slug'), { code: 'bot/invalid' })
  return slug
}

function cleanTopicName(value, fallback) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
  if (name === '') throw Object.assign(new Error('The topic needs a display name'), { code: 'bot/invalid' })
  return name || fallback
}

function cleanText(value, maximum, label) {
  const text = String(value ?? '').trim()
  if (text.length > maximum) throw Object.assign(new Error(`${label} must be at most ${maximum} characters`), { code: 'bot/invalid' })
  return text
}

function cleanCoordinator(value) {
  if (value === undefined || value === null || value === '') return undefined
  const id = String(value).trim()
  if (id === '' || id.length > 200 || Array.from(id).some(character => character.charCodeAt(0) < 32)) throw Object.assign(new Error('Invalid coordinator Bot'), { code: 'bot/invalid' })
  return id
}

function cleanRecord(entry) {
  const coordinatorBotId = cleanCoordinator(entry.coordinatorBotId)
  return {
    slug: cleanTopicSlug(entry.slug),
    name: cleanTopicName(entry.name),
    createdAt: Number(entry.createdAt) || Date.now(),
    purpose: cleanText(entry.purpose, PURPOSE_MAX, 'Topic purpose'),
    scope: cleanText(entry.scope, SCOPE_MAX, 'Topic scope'),
    ...(coordinatorBotId ? { coordinatorBotId } : {}),
  }
}

function idOf(value) {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string') return value
  if (typeof value !== 'object') return undefined
  if (typeof value.sessionId === 'string') return value.sessionId
  if (value.agent !== undefined) return idOf(value.agent)
  if (value.session !== undefined) return idOf(value.session)
  if (value.context?.agent !== undefined) return idOf(value.context.agent)
  if (typeof value.id === 'string') return value.id
  return undefined
}

function pass(args) {
  const next = args.at(-1)
  return typeof next === 'function' ? next() : undefined
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })
}

function ok(value) {
  return json({ ok: true, value })
}

function fail(error) {
  return json({ ok: false, error: { code: error?.code ?? 'bot/error', message: error?.message ?? String(error), details: {} } })
}

export class TopicManager {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = config
    this.dshHome = dshHomeOf(process.env.DSH_HOME)
    this.root = join(this.dshHome, 'topics')
    this.registryPath = join(this.root, 'registry.json')
    this.topics = new Map()
    this.runtimes = new Map()
    this.sessions = new Map()
    this.tools = new Map()
    this.sections = new Map()
    this.projections = new Map()
    this.routes = new Map()
    this.objectInjections = new Set()
    this.sessionListeners = new Map()
    this.sessionEventRegistered = false
    this.coordination = new TopicCoordination(this)
  }

  start(createRuntime) {
    this.factory = createRuntime
    mkdirSync(this.root, { recursive: true })
    let records
    try {
      const saved = JSON.parse(readFileSync(this.registryPath, 'utf8'))
      if (![1, 2].includes(saved?.version) || !Array.isArray(saved.topics)) throw new Error('Unsupported topic registry')
      records = saved.topics.map(cleanRecord)
      const unique = new Set(records.map(entry => entry.slug))
      if (unique.size !== records.length) throw new Error('Duplicate topic slug in registry')
    } catch (error) {
      if (error?.code === 'ENOENT') records = []
      else throw error
    }
    if (records.length === 0) records = [{ ...DEFAULT_TOPIC, createdAt: Date.now() }]
    for (const record of records) {
      this.topics.set(record.slug, record)
      this.createRuntime(record, this.factory)
    }
    this.saveRegistry()
    this.coordination.start()
    return this
  }

  list() {
    return [...this.topics.values()].map(record => ({ ...record }))
  }

  defaultRuntime() {
    return this.runtimes.values().next().value
  }

  runtimeFor(slug) {
    if (slug !== undefined && slug !== null && slug !== '') {
      const runtime = this.runtimes.get(String(slug))
      if (runtime === undefined) throw Object.assign(new Error(`Unknown topic: ${String(slug).slice(0, 80)}`), { code: 'bot/not-found' })
      runtime.activate?.()
      return runtime
    }
    const runtime = this.defaultRuntime()
    if (runtime === undefined) throw Object.assign(new Error('No topic is available'), { code: 'bot/not-found' })
    return runtime
  }

  createRuntime(record, createRuntime = this.factory) {
    const root = join(this.root, record.slug)
    mkdirSync(join(root, 'workspaces', 'shared'), { recursive: true })
    mkdirSync(join(root, 'workspaces', 'bots'), { recursive: true })
    const legacyHome = record.slug === DEFAULT_TOPIC.slug ? this.config.home : undefined
    const runtime = createRuntime(this.ctx, {
      ...this.config,
      topic: record,
      home: legacyHome ?? join(root, 'bot'),
      workspace: this.config.workspace ?? (legacyHome !== undefined ? process.env.DS_BOT_WORKSPACE?.trim() || join(legacyHome, 'workspace') : join(root, 'workspaces', 'shared')),
      browser: this.config.browser,
      updateCheck: this.config.updateCheck,
      deferLoad: this.runtimes.size > 0,
    }, this)
    this.attach(runtime)
    return runtime
  }

  createTopic(input) {
    const record = cleanRecord({ ...input, createdAt: Date.now() })
    if (record.coordinatorBotId !== undefined) throw Object.assign(new Error('Create the topic before choosing its coordinator'), { code: 'bot/invalid' })
    if (this.topics.has(record.slug)) throw Object.assign(new Error(`Topic ${record.slug} already exists`), { code: 'bot/invalid' })
    this.topics.set(record.slug, record)
    const runtime = this.createRuntime(record, this.factory)
    this.saveRegistry()
    return { ...record, runtime: runtime.topic.slug }
  }

  update(slug, patch) {
    const record = this.topics.get(String(slug))
    if (record === undefined) throw Object.assign(new Error(`Unknown topic: ${slug}`), { code: 'bot/not-found' })
    const runtime = this.runtimeFor(slug)
    const next = { ...record }
    if (patch.name !== undefined) next.name = cleanTopicName(patch.name, record.name)
    if (patch.purpose !== undefined) next.purpose = cleanText(patch.purpose, PURPOSE_MAX, 'Topic purpose')
    if (patch.scope !== undefined) next.scope = cleanText(patch.scope, SCOPE_MAX, 'Topic scope')
    if (patch.coordinatorBotId !== undefined) {
      const coordinatorBotId = cleanCoordinator(patch.coordinatorBotId)
      if (coordinatorBotId !== undefined && !runtime.state.mainBotIds.includes(coordinatorBotId)) throw Object.assign(new Error('The coordinator must be a Main Bot in this topic'), { code: 'bot/invalid' })
      if (coordinatorBotId === undefined) delete next.coordinatorBotId
      else next.coordinatorBotId = coordinatorBotId
    }
    Object.assign(record, next)
    this.saveRegistry()
    return { ...record }
  }

  rename(slug, name) {
    return this.update(slug, { name })
  }

  coordinatorOf(runtime) {
    const state = runtime.state
    const configured = runtime.topic.coordinatorBotId
    const id = configured && state.bots[configured] && state.mainBotIds.includes(configured)
      ? configured
      : state.mainBotIds.find(botId => state.bots[botId] !== undefined)
    return id === undefined ? undefined : state.bots[id]
  }

  delegate(input) {
    return this.coordination.delegate(input)
  }

  managementView() {
    return this.coordination.managementView()
  }

  saveRegistry() {
    mkdirSync(this.root, { recursive: true })
    const temp = `${this.registryPath}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify({ version: 2, topics: this.list() }, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.registryPath)
  }

  register(runtime) {
    const record = runtime.config.topic
    if (record === undefined) throw new Error('A managed runtime needs a topic')
    this.runtimes.set(record.slug, runtime)
    return record
  }

  attach(runtime) {
    runtime.manager = this
    const save = runtime.save
    runtime.save = (...args) => {
      const result = save(...args)
      void result.then(() => this.index(runtime), () => {})
      return result
    }
    this.indexStored(runtime)
    void runtime.load().then(() => this.index(runtime), () => {})
  }

  indexStored(runtime) {
    try {
      const saved = JSON.parse(readFileSync(runtime.statePath, 'utf8'))
      for (const id of sessionIdsOfState(saved)) this.sessions.set(id, runtime)
      if (savedStateNeedsRuntime(saved)) runtime.activate?.()
    } catch {}
  }

  index(runtime) {
    const ids = sessionIdsOfState(runtime.state)
    for (const id of [...runtime.chatOwners.keys(), ...runtime.groupOwners.keys(), ...runtime.pastOwners.keys()]) ids.add(id)
    for (const id of ids) this.sessions.set(id, runtime)
  }

  performanceView() {
    if (this.performanceCache !== undefined && Date.now() - this.performanceCache.at < 10_000) return this.performanceCache.value
    if (this.performancePromise !== undefined) return this.performancePromise
    this.performancePromise = this.buildPerformanceView()
      .then(value => { this.performanceCache = { at: Date.now(), value }; return value })
      .finally(() => { this.performancePromise = undefined })
    return this.performancePromise
  }

  async buildPerformanceView() {
    const overall = emptyPerformance()
    const topics = []
    const bots = []
    const known = new Set()
    for (const runtime of this.runtimes.values()) {
      await runtime.activate?.()
      const data = await runtime.performanceView()
      topics.push({ ...runtime.topic, ...data.overall })
      bots.push(...data.bots.map(bot => ({ ...bot, topic: runtime.topic.slug, topicName: runtime.topic.name })))
      for (const id of data.sessionIds) known.add(id)
      addPerformance(overall, data.overall)
      overall.sessions += data.overall.sessions
    }
    let other = emptyPerformance()
    if (typeof this.ctx.sessionController?.list === 'function' && this.runtimes.size > 0) {
      try {
        const listed = await this.ctx.sessionController.list({}, AbortSignal.timeout(10_000))
        const ids = (listed?.items ?? []).map(item => item.sessionId).filter(id => typeof id === 'string' && !known.has(id))
        other = await performanceOf(this.defaultRuntime(), new Set(ids))
      } catch { /* the ordinary Session list is optional */ }
    }
    addPerformance(overall, other)
    overall.sessions += other.sessions
    overall.prefillMs = Math.max(0, overall.llmMs - overall.decodeMs)
    return { overall, topics, bots, other, generatedAt: Date.now() }
  }

  contextFor(runtime, base = this.ctx) {
    const manager = this
    const target = base
    return new Proxy(target, {
      get(object, key) {
        if (key === 'sessionProjections') return manager.projectionsFor()
        if (key === 'tools') return manager.toolsFor(runtime)
        if (key === 'systemPrompt') return manager.promptFor(runtime)
        if (key === 'connection') return manager.connectionFor(runtime)
        if (key === 'sessionController') return manager.sessionControllerFor(runtime)
        if (key === 'on') return (name, listener, options) => manager.on(runtime, name, listener, options)
        if (key === 'get') return name => name === 'sessionProjections' ? manager.projectionsFor() : object.get?.(name)
        if (key === 'inject') return (dependencies, callback) => {
          if (!Array.isArray(dependencies)) {
            const key = JSON.stringify(dependencies)
            if (manager.objectInjections.has(key)) return undefined
            manager.objectInjections.add(key)
            if (typeof object.inject === 'function') return object.inject(dependencies, callback)
            return undefined
          }
          if (typeof object.inject === 'function') return object.inject(dependencies, injected => callback(manager.contextFor(runtime, injected)))
          const present = dependencies.every(name => Reflect.get(object, name, object) !== undefined || object.get?.(name) !== undefined)
          if (present) return callback(runtime.ctx)
          return undefined
        }
        const value = Reflect.get(object, key, object)
        if (value === undefined && typeof object.get === 'function') return object.get(key)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  }

  toolsFor(runtime) {
    const manager = this
    const target = this.ctx.tools
    return new Proxy(target, {
      get(object, key) {
        if (key === 'register') return tool => manager.registerTool(runtime, tool)
        const value = Reflect.get(object, key, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  }

  registerTool(runtime, tool) {
    let entry = this.tools.get(tool.name)
    if (entry === undefined) {
      entry = { owners: new Map(), registration: undefined }
      const manager = this
      const routed = {
        ...tool,
        async execute(args, exec) {
          let owner = manager.sessions.get(exec?.agent?.id)
          if (owner === undefined) {
            await Promise.all([...manager.runtimes.values()].map(async candidate => {
              await candidate.activate?.()
              await candidate.load()
              manager.index(candidate)
            }))
            owner = manager.sessions.get(exec?.agent?.id)
          }
          owner ??= manager.defaultRuntime()
          await owner.activate?.()
          const actual = manager.tools.get(tool.name)?.owners.get(owner)
          if (actual === undefined) throw Object.assign(new Error(`${tool.name} is unavailable in this topic`), { code: 'bot/not-found' })
          return actual.execute(args, exec)
        },
      }
      entry.registration = this.ctx.tools.register(routed)
      this.tools.set(tool.name, entry)
    }
    entry.owners.set(runtime, tool)
    return entry.registration
  }

  promptFor(runtime) {
    const manager = this
    const target = this.ctx.systemPrompt
    return new Proxy(target, {
      get(object, key) {
        if (key === 'section') return section => manager.registerSection(runtime, section)
        const value = Reflect.get(object, key, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  }

  registerSection(runtime, section) {
    let entry = this.sections.get(section.name)
    if (entry === undefined) {
      entry = { owners: new Map(), registration: undefined }
      const manager = this
      const routed = {
        ...section,
        text(context) {
          const owner = manager.sessions.get(context?.agent?.id)
          if (owner === undefined) return ''
          owner.activate?.()
          return manager.sections.get(section.name)?.owners.get(owner)?.text(context) ?? ''
        },
      }
      entry.registration = this.ctx.systemPrompt.section(routed)
      this.sections.set(section.name, entry)
    }
    entry.owners.set(runtime, section)
    return entry.registration
  }

  projectionsFor() {
    const target = this.ctx.get?.('sessionProjections')
    if (target === undefined) return undefined
    const manager = this
    return new Proxy(target, {
      get(object, key) {
        if (key === 'register') return definition => {
          if (typeof object.register !== 'function' || manager.projections.has(definition.key)) return () => {}
          const registration = object.register(definition)
          manager.projections.set(definition.key, registration)
          return registration
        }
        const value = Reflect.get(object, key, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  }

  sessionControllerFor(runtime) {
    const manager = this
    const target = this.ctx.sessionController
    if (target === undefined || target === null) return undefined
    return new Proxy(target, {
      get(object, key) {
        if (key === 'create') return async (...args) => {
          const result = await object.create(...args)
          if (result?.sessionId !== undefined) manager.sessions.set(result.sessionId, runtime)
          return result
        }
        const value = Reflect.get(object, key, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  }

  on(runtime, name, listener, options) {
    if (name === 'session/event') return this.onSessionEvent(runtime, listener, options)
    const manager = this
    const routed = function (...args) {
      if (GLOBAL_EVENTS.has(name)) return listener.apply(runtime.ctx, args)
      const id = args.map(idOf).find(value => value !== undefined)
      const owner = id === undefined ? undefined : manager.sessions.get(id)
      // An unknown Session may be native DSH work or a new subagent. Do not leave it
      // waiting on a cold topic's load(); only a positively identified owner wakes one.
      if (owner === undefined && runtime.isActive?.() === false) return pass(args)
      if (owner === runtime) runtime.activate?.()
      if (owner === undefined || owner === runtime) return listener.apply(runtime.ctx, args)
      return pass(args)
    }
    Object.defineProperty(routed, 'length', { value: listener.length })
    Object.defineProperty(routed, 'toString', { value: () => listener.toString() })
    return this.ctx.on(name, routed, options)
  }

  onSessionEvent(runtime, listener, options) {
    const listeners = this.sessionListeners.get(runtime) ?? new Set()
    listeners.add(listener)
    this.sessionListeners.set(runtime, listeners)
    if (!this.sessionEventRegistered) {
      const manager = this
      const routed = function (...args) { manager.dispatchSessionEvent(args) }
      Object.defineProperty(routed, 'length', { value: 2 })
      this.ctx.on('session/event', routed, options)
      this.sessionEventRegistered = true
    }
    return () => listeners.delete(listener)
  }

  dispatchSessionEvent(args) {
    const id = args.map(idOf).find(value => value !== undefined)
    const owner = id === undefined ? undefined : this.sessions.get(id)
    const targets = owner === undefined ? [...this.runtimes.values()] : [owner]
    for (const runtime of targets) {
      if (owner !== undefined) runtime.activate?.()
      for (const listener of this.sessionListeners.get(runtime) ?? []) listener.apply(runtime.ctx, args)
    }
  }

  connectionFor(runtime) {
    const manager = this
    const target = this.ctx.connection
    return new Proxy(target, {
      get(object, key) {
        if (key === 'fetch') {
          const fetch = object.fetch
          return new Proxy(fetch, {
            get(fetchObject, fetchKey) {
              if (fetchKey === 'register') return route => manager.registerRoute(runtime, route)
              const value = Reflect.get(fetchObject, fetchKey, fetchObject)
              return typeof value === 'function' ? value.bind(fetchObject) : value
            },
          })
        }
        const value = Reflect.get(object, key, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  }

  registerRoute(runtime, route) {
    let entry = this.routes.get(route.path)
    if (entry === undefined) {
      entry = { owners: new Map(), registration: undefined }
      const manager = this
      entry.registration = this.ctx.connection.fetch.register({
        ...route,
        fetch: request => manager.dispatch(route.path, request),
      })
      this.routes.set(route.path, entry)
    }
    entry.owners.set(runtime, route)
    return entry.registration
  }

  async checkScope(runtime, endpoint, payload = {}) {
    payload ??= {}
    const ids = ['sessionId', 'botId', 'roomId'].filter(key => typeof payload[key] === 'string').map(key => payload[key])
    if (['duplicate-bot', 'update-bot', 'delete-bot', 'set-main', 'set-flags', 'update-room', 'delete-room'].includes(endpoint) && typeof payload.id === 'string') ids.push(payload.id)
    for (const id of ids) {
      await runtime.load()
      this.index(runtime)
      const owner = this.sessions.get(id)
      if (owner !== undefined && owner !== runtime) throw Object.assign(new Error('This Session, Bot, or group is not in the selected topic'), { code: 'bot/forbidden' })
    }
  }

  async dispatch(path, request) {
    try {
      if (path === ROUTE && request.method === 'POST') {
        let body
        try { body = await request.json() } catch { return json({ ok: false, error: { code: 'bot/invalid', message: 'Invalid JSON', details: {} } }, 400) }
        if (String(body?.endpoint ?? '').startsWith('topic-')) return await this.handleTopic(body)
        const runtime = this.runtimeFor(body?.topic)
        await this.checkScope(runtime, body.endpoint, body.payload)
        const route = this.routes.get(path)?.owners.get(runtime)
        if (route === undefined) throw Object.assign(new Error('This topic has no Bot route'), { code: 'bot/not-found' })
        const response = await route.fetch(new Request(request, { body: JSON.stringify(body) }))
        if (body.endpoint !== 'state') return response
        const result = await response.json()
        if (result.ok) result.value = { ...result.value, topics: this.list(), currentTopic: runtime.topic.slug }
        return json(result)
      }
      const url = new URL(request.url, 'http://localhost')
      const runtime = this.runtimeFor(url.searchParams.get('topic') ?? request.headers.get('x-dsh-topic'))
      const route = this.routes.get(path)?.owners.get(runtime)
      if (route === undefined) throw Object.assign(new Error('This topic has no Bot route'), { code: 'bot/not-found' })
      return await route.fetch(request)
    } catch (error) {
      return fail(error)
    }
  }

  async handleTopic(body) {
    try {
      const payload = body.payload ?? {}
      switch (body.endpoint) {
        case 'topic-list': return ok({ topics: this.list() })
        case 'topic-status': return ok(await this.managementView())
        case 'topic-create': return ok(this.createTopic(payload))
        case 'topic-update': {
          const runtime = this.runtimeFor(payload.slug)
          await runtime.load()
          const { coordinator, ...patch } = payload
          return ok(this.update(payload.slug, { ...patch, ...(coordinator !== undefined ? { coordinatorBotId: coordinator } : {}) }))
        }
        case 'topic-rename': return ok(this.rename(payload.slug, payload.name))
        case 'topic-select': {
          const runtime = this.runtimeFor(payload.slug)
          return ok(runtime.topic)
        }
        default: throw Object.assign(new Error(`Unknown endpoint ${body.endpoint}`), { code: 'bot/not-found' })
      }
    } catch (error) {
      return fail(error)
    }
  }
}
