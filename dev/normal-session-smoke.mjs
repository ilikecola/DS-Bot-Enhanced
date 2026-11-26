// Verify the browser plugin through an ordinary DSH Session, outside DS Bot.
// Run after dev/browser-smoke.mjs on the same bench; no production data is used.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [name, port] = process.argv.slice(2)
if (!name || !port) {
  console.error('usage: node dev/normal-session-smoke.mjs <bench-name> <web-port>')
  process.exit(2)
}
const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const HOME = join(ROOT, `.dsh-test-${name}`)
const require = createRequire(join(HOME, 'profiles/web/package.json'))
const { chromium } = require('playwright')
const log = readFileSync(join(HOME, 'web.log'), 'utf8')
const url = log.match(new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=[^\\s]+`))?.[0]
if (!url) throw new Error('No smoke login URL')
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
const replies = async () => (await page.locator('body').innerText()).split('\n').filter(line => line.startsWith('浏览器结果：')).map(line => JSON.parse(line.slice('浏览器结果：'.length)))
async function say(text) {
  const before = (await replies()).length
  const input = page.locator('div[contenteditable="true"][aria-label^="Message or run a task"]')
  await input.fill(text)
  await page.locator('button[aria-label="Send message"]').click()
  await page.waitForFunction(count => [...document.querySelectorAll('body')].some(body => body.innerText.split('\n').filter(line => line.startsWith('浏览器结果：')).length > count), before, { timeout: 60_000 })
  const all = await replies()
  return all.at(-1)
}
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  const create = page.locator('button[aria-label="New session"]').filter({ hasText: /New Session/i }).first()
  await create.waitFor({ state: 'attached', timeout: 30_000 })
  await create.evaluate(element => element.click())
  const input = page.locator('div[contenteditable="true"][aria-label^="Message or run a task"]')
  await input.waitFor({ timeout: 10_000 })
  const status = await say('浏览器状态')
  if (!status.ok || status.result?.browser?.ready !== true) throw new Error(`Ordinary Session browser status failed: ${JSON.stringify(status).slice(0, 1000)}`)
  const opened = await say('打开网页 https://example.com/')
  if (!opened.ok || opened.result?.title !== 'Example Domain') throw new Error(`Ordinary Session browser open failed: ${JSON.stringify(opened).slice(0, 1000)}`)
  const closed = await say('关闭网页')
  if (!closed.ok || closed.result?.closed !== true) throw new Error(`Ordinary Session browser close failed: ${JSON.stringify(closed).slice(0, 1000)}`)
  if (errors.length > 0) throw new Error(errors.join('\n'))
  console.log(JSON.stringify({ ordinarySession: { status: status.executionStatus, browserReady: status.result.browser.ready, title: opened.result.title, closed: closed.result.closed }, errors }, null, 2))
} catch (error) {
  console.error((await page.locator('body').innerText()).slice(-5000))
  throw error
} finally {
  await browser.close()
}
