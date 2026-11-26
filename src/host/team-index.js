const valid = id => typeof id === 'string' && id !== ''

export function teamIndexOf(rt) {
  const sessionsByBot = new Map()
  const groupsByBot = new Map()
  for (const bot of Object.values(rt.state.bots ?? {})) {
    const sessions = new Set()
    const own = rt.chatOf(bot.id)
    if (valid(own)) sessions.add(own)
    for (const segment of bot.segments ?? []) if (valid(segment?.sessionId)) sessions.add(segment.sessionId)
    sessionsByBot.set(bot.id, sessions)
    groupsByBot.set(bot.id, [])
  }
  for (const room of Object.values(rt.state.rooms ?? {})) {
    for (const botId of room.members ?? []) {
      const sessions = sessionsByBot.get(botId)
      if (sessions === undefined) continue
      const current = room.sessions?.[botId]
      if (valid(current)) {
        groupsByBot.get(botId).push(current)
        sessions.add(current)
      }
      for (const segment of room.segments?.[botId] ?? []) {
        if (valid(segment?.sessionId)) sessions.add(segment.sessionId)
      }
    }
  }
  const waitingByBot = new Map()
  for (const work of Object.values(rt.state.works ?? {})) {
    if (!valid(work?.to) || (work.open?.length ?? 0) === 0) continue
    waitingByBot.set(work.to, (waitingByBot.get(work.to) ?? 0) + 1)
  }
  return { sessionsByBot, groupsByBot, waitingByBot }
}
