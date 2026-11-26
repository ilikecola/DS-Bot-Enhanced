// Topic, search, browser, and performance smoke on a freshly reset local bench.
// Install @anweat/dsh-browser and dsh-usage-vendor-stats in its Web profile first.
// BENCH_BROWSER=1 BENCH_SEARCH_FALLBACK=1 dev/bench.sh smoke 3096 8796 reset
// node dev/browser-smoke.mjs smoke 3096 && node dev/normal-session-smoke.mjs smoke 3096
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [name, port] = process.argv.slice(2)
if (!name || !port) {
  console.error('usage: node dev/browser-smoke.mjs <bench-name> <web-port>')
  process.exit(2)
}
const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const HOME = join(ROOT, `.dsh-test-${name}`)
const BASE = `http://127.0.0.1:${port}`
const QUIET_MS = 1800
const STEP_TIMEOUT_MS = 90_000
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const mockLog = () => {
  try { return readFileSync(join(HOME, 'mock.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch { return [] }
}
const log = readFileSync(join(HOME, 'web.log'), 'utf8')
const url = log.match(new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=[^\\s]+`))?.[0]
if (!url) throw new Error('No login URL in web.log')
const response = await fetch(url, { redirect: 'manual' })
const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
async function request(endpoint, payload = {}, topic) {
  const response = await fetch(`${BASE}/api/bot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ endpoint, payload, topic }),
  })
  return response.json()
}
async function api(endpoint, payload = {}, topic) {
  const result = await request(endpoint, payload, topic)
  if (!result.ok) throw new Error(`${endpoint}: ${result.error?.message ?? JSON.stringify(result)}`)
  return result.value
}
async function settle(topic) {
  const deadline = Date.now() + STEP_TIMEOUT_MS
  let calls = mockLog().length
  let since = Date.now()
  while (Date.now() < deadline) {
    await sleep(350)
    const { activity = {} } = await api('state', {}, topic)
    const now = mockLog().length
    if (now !== calls || Object.keys(activity).length > 0) { calls = now; since = Date.now() }
    else if (Date.now() - since >= QUIET_MS) return
  }
  throw new Error('Team did not go quiet')
}
async function say(bot, text, topic = 'alpha') {
  const before = await api('chat', { botId: bot.id }, topic)
  const previous = before.items.filter(item => item.kind === 'bot').at(-1)?.seq ?? 0
  await api('send', { sessionId: bot.id, text }, topic)
  const deadline = Date.now() + STEP_TIMEOUT_MS
  let page
  let latest
  while (Date.now() < deadline) {
    page = await api('chat', { botId: bot.id }, topic)
    latest = page.items.filter(item => item.kind === 'bot').at(-1)
    if (latest?.seq > previous) break
    await sleep(250)
  }
  if (latest?.seq <= previous) throw new Error(`No reply to: ${text}`)
  await settle(topic)
  return latest.text ?? ''
}
function check(value, message) {
  if (!value) throw new Error(message)
}
function browserResult(reply, action) {
  check(reply.startsWith('浏览器结果：'), `${action}: ${reply.slice(0, 400)}`)
  const result = JSON.parse(reply.slice('浏览器结果：'.length))
  check(result.ok === true && result.executionStatus === 'completed', `${action}: ${reply.slice(0, 1200)}`)
  return result
}

const requests = []
const server = createServer((req, res) => {
  if (req.url === '/form') {
    requests.push({ url: req.url, cookie: req.headers.cookie })
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'browser-smoke=private; Path=/' })
    res.end(`<!doctype html><title>Browser smoke</title><main><h1>Browser smoke</h1><form><label>Query<input id="q" name="q"></label><button id="go" type="button">Go</button></form><div id="result">Waiting</div><script>document.querySelector('#go').addEventListener('click',()=>{document.querySelector('#result').textContent='Submitted: '+document.querySelector('#q').value})</script></main><div style="height:2000px">Scroll space</div>`)
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise(resolve => server.listen(8899, '127.0.0.1', resolve))
const results = {}
try {
  const initial = await api('state')
  results.initialTopic = initial.currentTopic
  const created = await api('topic-create', { slug: 'alpha', name: 'Alpha' })
  results.created = created.slug
  const alpha = await api('state', {}, 'alpha')
  results.topics = alpha.topics.map(topic => topic.slug)
  check(results.topics.includes('topic-research') && results.topics.includes('alpha'), 'Topic registry')
  const chief = await api('create-bot', { name: 'Researcher', role: 'Research' }, 'alpha')
  const other = await api('state', {}, 'topic-research')
  const otherChief = other.bots.find(bot => bot.name === 'Chief')
  results.isolation = {
    alphaBots: alpha.bots.map(bot => bot.name),
    originalBots: other.bots.map(bot => bot.name),
  }
  check(!results.isolation.originalBots.includes('Researcher'), 'Bot leaked into original topic')
  const crossTopic = await request('send', { sessionId: chief.id, text: 'This must not run' }, 'topic-research')
  check(crossTopic.ok === false, 'A Session accepted work from another topic')
  results.crossTopicRejected = crossTopic.error
  results.search = await say(chief, '搜索：DeepSeek Harness GitHub')
  check(results.search.includes('Search backend: keyless fallback'), results.search.slice(0, 1000))
  check(/\]\(https?:\/\//.test(results.search), `No public search result URL: ${results.search.slice(0, 4000)}`)
  results.catalog = await say(chief, '浏览器目录 act.fill')
  check(results.catalog.includes('selector'), 'browser_index did not return the action schema')
  results.runtimeStatus = await say(chief, '浏览器状态')
  check(/"ready":true/.test(results.runtimeStatus), results.runtimeStatus.slice(0, 500))
  results.open = browserResult(await say(chief, '打开网页 http://127.0.0.1:8899/form'), 'target.open')
  results.read = browserResult(await say(chief, '读取网页'), 'observe.read')
  check(JSON.stringify(results.read).includes('Browser smoke'), 'Could not read local form')
  results.fill = browserResult(await say(chief, '填写网页 #q hello'), 'act.fill')
  results.click = browserResult(await say(chief, '点击网页 #go'), 'act.click')
  results.scroll = browserResult(await say(chief, '滚动网页'), 'act.scroll')
  results.wait = browserResult(await say(chief, '等待网页'), 'act.wait')
  results.submitted = browserResult(await say(chief, '读取网页'), 'observe.read after submit')
  check(JSON.stringify(results.submitted).includes('Submitted: hello'), 'Click or fill did not change the page')
  results.screenshot = browserResult(await say(chief, '截图网页'), 'observe.screenshot')
  check(readFileSync(results.screenshot.result.path).length > 1000, 'Screenshot is empty')
  results.close = browserResult(await say(chief, '关闭网页'), 'target.close')
  results.otherOpen = browserResult(await say(otherChief, '打开网页 http://127.0.0.1:8899/form', 'topic-research'), 'other topic target.open')
  results.otherClose = browserResult(await say(otherChief, '关闭网页', 'topic-research'), 'other topic target.close')
  results.cookies = requests.map(request => request.cookie ?? null)
  check(results.cookies.length >= 2 && results.cookies.every(cookie => cookie === null), 'Browser contexts shared a Cookie')
  results.public = browserResult(await say(chief, '打开网页 https://example.com/'), 'public target.open')
  check(results.public.result.title === 'Example Domain', 'Public page was not read')
  results.publicClose = browserResult(await say(chief, '关闭网页'), 'public target.close')
  results.performance = await api('performance')
  check(results.performance.topics.find(topic => topic.slug === 'alpha')?.llmMs > 0, 'No alpha metrics')
  check(results.performance.bots.find(bot => bot.botId === chief.id)?.llmMs > 0, 'No Bot metrics')
  results.vendor = await fetch(`${BASE}/api/usage-vendor-stats`, { headers: { cookie } }).then(response => response.json())
  check(results.vendor.totals.calls > 0, 'No vendor metrics')
  console.log(JSON.stringify(results, null, 2))
} finally {
  await new Promise(resolve => server.close(resolve))
}
