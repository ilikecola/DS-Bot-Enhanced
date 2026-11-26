// Real DSH approval-service and shell-tool checks on an isolated mock-model bench:
//   dev/bench.sh approval 3098 8798 reset && node dev/approval-smoke.mjs approval 3098
//   dev/bench.sh approval 3098 8798 stop
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [name, port] = process.argv.slice(2)
if (!name || !port) throw new Error('usage: node dev/approval-smoke.mjs <bench-name> <web-port>')
const HOME = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), `.dsh-test-${name}`)
const BASE = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const log = readFileSync(join(HOME, 'web.log'), 'utf8')
const url = log.match(new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=[^\\s]+`))?.[0]
if (!url) throw new Error('no login URL in web.log')
const response = await fetch(url, { redirect: 'manual' })
const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')

async function api(endpoint, payload = {}) {
  const response = await fetch(`${BASE}/api/bot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ endpoint, payload }),
  })
  const result = await response.json()
  if (!result.ok) throw new Error(`${endpoint}: ${result.error?.message}`)
  return result.value
}

const mockLog = () => {
  try { return readFileSync(join(HOME, 'mock.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch { return [] }
}
const successes = () => mockLog().filter(entry => (entry.out ?? [])
  .some(block => block.type === 'text' && block.text.startsWith('命令跑完了：session-approval-ok'))).length

async function settle() {
  const deadline = Date.now() + 60_000
  let calls = mockLog().length
  let since = Date.now()
  while (Date.now() < deadline) {
    await sleep(250)
    const { activity = {} } = await api('state')
    const now = mockLog().length
    if (now !== calls || Object.keys(activity).length > 0) {
      calls = now
      since = Date.now()
    } else if (Date.now() - since >= 2000) return
  }
  throw new Error('the team did not go quiet')
}

async function waitForApproval(botId, roomId) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const { work = {} } = await api('state')
    const approval = (work.approvals ?? []).find(entry => entry.botId === botId && entry.roomId === roomId)
    if (approval) {
      assert.equal(approval.answerable, true)
      assert.ok(['bash', 'pwsh'].includes(approval.tool), `unexpected tool ${approval.tool}`)
      return approval
    }
    await sleep(200)
  }
  throw new Error(`no approval for ${botId} in ${roomId ?? 'its own chat'}`)
}

async function answer(approval, choice) {
  await api('approval-answer', { id: approval.id, choice })
}

async function quiet(expected) {
  await settle()
  assert.equal(successes(), expected, 'the real shell command did not finish the expected number of times')
  assert.deepEqual((await api('state')).work.approvals, [])
}

const initial = await api('state')
const chief = initial.bots.find(bot => bot.name === 'Chief')
const writer = await api('create-bot', { name: 'Writer', role: 'Research' })
const coder = await api('create-bot', { name: 'Coder', role: 'Engineering' })
await settle()
await api('update-bot', { id: chief.id, permission: 'workspace-write' })
await api('update-bot', { id: writer.id, permission: 'workspace-write' })
let completed = 0

await api('send', { sessionId: chief.id, text: '提权' })
await answer(await waitForApproval(chief.id), 'allow-session')
await quiet(++completed)
console.log('ok   a private-chat Session grant allows the first real shell call')

await api('send', { sessionId: chief.id, text: '提权' })
await quiet(++completed)
console.log('ok   the same Bot and Session reuse the tool grant without another approval')

await api('send', { sessionId: writer.id, text: '提权' })
await answer(await waitForApproval(writer.id), 'allow')
await quiet(++completed)
await api('send', { sessionId: writer.id, text: '提权' })
await answer(await waitForApproval(writer.id), 'reject')
await quiet(completed)
console.log('ok   another Bot asks separately; allow-once and reject keep their old meanings')

const room = await api('create-room', { name: 'Approval smoke', members: [chief.id, writer.id, coder.id], admin: chief.id })
await api('update-room', { id: room.id, mode: 'everyone', permission: 'workspace-write' })
await api('send', { sessionId: room.id, text: '提权' })
await answer(await waitForApproval(writer.id, room.id), 'allow-session')
await answer(await waitForApproval(coder.id, room.id), 'allow')
completed += 2
await quiet(completed)
console.log('ok   group members have separate approvals even for the same tool')

await api('send', { sessionId: room.id, text: '提权' })
const coderAgain = await waitForApproval(coder.id, room.id)
const during = await api('state')
assert.equal(during.work.approvals.some(entry => entry.botId === writer.id), false, 'the group Writer was asked again')
await answer(coderAgain, 'reject')
await quiet(++completed)
console.log('ok   the group grant applies to later rounds, not to another member')

await api('send', { sessionId: writer.id, text: '提权' })
await answer(await waitForApproval(writer.id), 'reject')
await quiet(completed)
console.log('ok   a group grant does not extend into the same Bot private chat')

const final = await api('state')
assert.equal(final.bots.find(bot => bot.id === chief.id).permission, 'workspace-write')
assert.equal(final.bots.find(bot => bot.id === writer.id).permission, 'workspace-write')
assert.equal(final.rooms.find(entry => entry.id === room.id).permission, 'workspace-write')
console.log('ok   Session grants do not change Bot or group permission presets')
console.log('approval smoke: all checks passed')
