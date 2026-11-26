import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [name, port] = process.argv.slice(2)
if (!name || !port) throw new Error('usage: node dev/workspace-smoke.mjs <bench-name> <web-port>')
const HOME = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), `.dsh-test-${name}`)
const BASE = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const log = readFileSync(join(HOME, 'web.log'), 'utf8')
const url = log.match(new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=[^\\s]+`))?.[0]
if (!url) throw new Error('no login URL in web.log')
const response = await fetch(url, { redirect: 'manual' })
const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')

async function call(endpoint, payload = {}) {
  const response = await fetch(`${BASE}/api/bot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ endpoint, payload }),
  })
  return response.json()
}

async function api(endpoint, payload) {
  const result = await call(endpoint, payload)
  if (!result.ok) throw new Error(`${endpoint}: ${result.error?.message}`)
  return result.value
}

function mockCalls() {
  try { return readFileSync(join(HOME, 'mock.jsonl'), 'utf8').split('\n').filter(Boolean).length } catch { return 0 }
}

async function settle() {
  const deadline = Date.now() + 120_000
  let calls = mockCalls()
  let since = Date.now()
  while (Date.now() < deadline) {
    await sleep(300)
    const { activity = {} } = await api('state')
    const now = mockCalls()
    if (now !== calls || Object.keys(activity).length > 0) {
      calls = now
      since = Date.now()
    } else if (Date.now() - since >= 2500) return
  }
  throw new Error('the team did not go quiet')
}

async function writeIn(sessionId, filename, contents) {
  await api('send', { sessionId, text: `写文件 ${filename} ${contents}` })
  await settle()
}

const initial = await api('state')
const chief = initial.bots.find(bot => bot.name === 'Chief')
const shared = join(HOME, 'topics', 'topic-research', 'workspaces', 'shared')
const privateDir = join(HOME, 'topics', 'topic-research', 'workspaces', 'bots', 'chief')
mkdirSync(shared, { recursive: true })
mkdirSync(privateDir, { recursive: true })
const writer = await api('create-bot', { name: 'Writer', role: 'Research' })
const room = await api('create-room', { name: 'Workspace smoke', members: [chief.id, writer.id], admin: chief.id })
await writeIn(room.id, 'before-private.txt', 'before-private')
assert.equal(readFileSync(join(shared, 'before-private.txt'), 'utf8'), 'before-private')

await api('update-bot', { id: chief.id, workDir: privateDir })
await settle()
await writeIn(chief.id, 'private.txt', 'private-content')
assert.equal(readFileSync(join(privateDir, 'private.txt'), 'utf8'), 'private-content')
assert.equal(existsSync(join(shared, 'private.txt')), false)
console.log('ok   private chat writes in the Bot workspace')

await writeIn(room.id, 'group.txt', 'group-content')
assert.equal(readFileSync(join(shared, 'group.txt'), 'utf8'), 'group-content')
assert.equal(existsSync(join(privateDir, 'group.txt')), false)
console.log('ok   group chat writes in workspaces/shared')

const subfolder = join(shared, 'research')
mkdirSync(subfolder, { recursive: true })
await api('update-room', { id: room.id, workDir: subfolder })
await writeIn(room.id, 'nested.txt', 'nested-content')
assert.equal(readFileSync(join(subfolder, 'nested.txt'), 'utf8'), 'nested-content')
assert.equal(existsSync(join(privateDir, 'nested.txt')), false)
const refused = await call('update-room', { id: room.id, workDir: privateDir })
assert.equal(refused.ok, false)
assert.match(refused.error.message, /inside the shared workspace/)
console.log('ok   group subfolders work and external folders are refused')

await api('update-room', { id: room.id, workDir: '' })
await writeIn(room.id, 'shared-again.txt', 'shared-again')
assert.equal(readFileSync(join(shared, 'shared-again.txt'), 'utf8'), 'shared-again')
const current = await api('state')
assert.equal(current.bots.find(bot => bot.id === chief.id).workDir, privateDir)
assert.equal(current.rooms.find(entry => entry.id === room.id).workDir, undefined)
console.log('ok   resetting a group uses shared without changing the private workspace')
