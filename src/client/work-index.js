const cache = new WeakMap()

function indexOf(rooms) {
  let index = cache.get(rooms)
  if (index !== undefined) return index
  index = new Map()
  for (const [roomId, entries] of Object.entries(rooms)) {
    for (const entry of entries) {
      if (entry?.botId === undefined) continue
      const list = index.get(entry.botId) ?? []
      list.push({ roomId, entry })
      index.set(entry.botId, list)
    }
  }
  cache.set(rooms, index)
  return index
}

export function botRoomEntries(rooms, botId) {
  if (rooms === null || typeof rooms !== 'object') return []
  return indexOf(rooms).get(botId) ?? []
}

export function botRoomWork(rooms, botId) {
  return botRoomEntries(rooms, botId).map(({ roomId, entry }) => ({
    id: roomId,
    tool: entry.tool,
    said: entry.said,
    note: entry.note,
    target: entry.target,
    switching: entry.switching,
  }))
}
