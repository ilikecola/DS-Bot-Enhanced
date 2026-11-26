export function savedStateNeedsRuntime(state) {
  if (Object.keys(state?.switching ?? {}).length > 0) return true
  if (Object.values(state?.works ?? {}).some(work => (work?.open?.length ?? 0) > 0)) return true
  if (Object.values(state?.bots ?? {}).some(bot => (bot?.tasks ?? []).some(task => ['running', 'waiting_work', 'waiting_approval'].includes(task?.status)))) return true
  if (Object.values(state?.rooms ?? {}).some(room => ['drafting', 'active', 'paused'].includes(room?.goal?.status))) return true
  if (Object.values(state?.im?.connections ?? {}).some(connection => connection?.enabled !== false)) return true
  return Object.keys(state?.connectors ?? {}).length > 0
}

export function sessionIdsOfState(state) {
  const ids = new Set()
  const add = id => { if (typeof id === 'string' && id !== '') ids.add(id) }
  const segments = list => { for (const segment of list ?? []) add(segment?.sessionId) }
  for (const [key, bot] of Object.entries(state?.bots ?? {})) {
    add(bot?.id ?? key)
    add(bot?.sessionId)
    segments(bot?.segments)
    for (const part of bot?.openParts ?? []) { add(part?.sessionId); segments(part?.segments) }
    for (const task of bot?.tasks ?? []) { add(task?.sessionId); segments(task?.segments) }
  }
  for (const [key, room] of Object.entries(state?.rooms ?? {})) {
    add(room?.id ?? key)
    add(room?.sessionId)
    segments(room?.parts)
    for (const id of Object.values(room?.sessions ?? {})) add(id)
    for (const list of Object.values(room?.segments ?? {})) segments(list)
  }
  for (const agent of Object.values(state?.agents ?? {})) for (const id of agent?.sessions ?? []) add(id)
  return ids
}
