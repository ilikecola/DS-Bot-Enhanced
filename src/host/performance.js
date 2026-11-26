import { teamIndexOf } from './team-index.js'

const FIELDS = ['llmMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens']
const READ_CONCURRENCY = 8

export const emptyPerformance = () => ({ llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, sessions: 0 })

export function addPerformance(target, source) {
  for (const field of FIELDS) target[field] += Number.isFinite(source?.[field]) ? Math.max(0, source[field]) : 0
  return target
}

export function botSessionIds(rt, botId, index = teamIndexOf(rt)) {
  return new Set(index.sessionsByBot.get(botId) ?? [])
}

async function statsOf(rt, sessionId) {
  const projections = rt.ctx.get?.('sessionProjections')
  if (projections === undefined) return undefined
  try {
    // A dashboard must not activate every historical Bot Session just to read its stats.
    if (typeof rt.ctx.sessionController?.projections === 'function') {
      const value = await rt.ctx.sessionController.projections({ sessionId }, AbortSignal.timeout(10_000))
      return value?.values?.sessionStats
    }
    const agent = await rt.resolveAgent(sessionId)
    if (typeof projections.snapshot === 'function') {
      const values = projections.snapshot(agent.session, ['sessionStats']).values
      return values?.sessionStats ?? values
    }
    if (typeof projections.stateOf === 'function') return projections.stateOf(agent.session, 'sessionStats')
  } catch {
    return undefined
  }
  return undefined
}

async function readStats(rt, sessionIds, cache) {
  const ids = [...sessionIds]
  const values = new Map()
  let cursor = 0
  const worker = async () => {
    while (cursor < ids.length) {
      const id = ids[cursor++]
      if (!cache.has(id)) cache.set(id, statsOf(rt, id))
      values.set(id, await cache.get(id))
    }
  }
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, ids.length) }, worker))
  return values
}

function aggregate(stats) {
  const total = emptyPerformance()
  for (const value of stats.values()) {
    if (value === undefined) continue
    total.sessions += 1
    addPerformance(total, value)
  }
  total.prefillMs = Math.max(0, total.llmMs - total.decodeMs)
  return total
}

export async function performanceOf(rt, sessionIds, cache = new Map()) {
  return aggregate(await readStats(rt, sessionIds, cache))
}

export function install(rt) {
  rt.performanceView = async () => {
    await rt.load()
    const index = teamIndexOf(rt)
    const sessionIds = new Set()
    for (const sessions of index.sessionsByBot.values()) for (const id of sessions) sessionIds.add(id)
    const stats = await readStats(rt, sessionIds, new Map())
    const bots = []
    for (const bot of Object.values(rt.state.bots)) {
      const own = new Map()
      for (const id of index.sessionsByBot.get(bot.id) ?? []) own.set(id, stats.get(id))
      bots.push({ botId: bot.id, name: bot.name, ...aggregate(own) })
    }
    return { overall: aggregate(stats), bots, sessionIds: [...sessionIds] }
  }
}
