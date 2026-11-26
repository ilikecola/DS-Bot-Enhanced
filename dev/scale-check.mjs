// Large-roster Web check against dev/bench.sh. It never reads a user's DSH home.
//   dev/bench.sh scale-topic1 3298 8998 reset
//   DSH_HARNESS=dev/harness node dev/scale-check.mjs scale-topic1 3298 100 [output-dir]
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { playwright, waitTeam } from './desktop-linux/lib.mjs'

const [name, port, countText = '100', outDir] = process.argv.slice(2)
if (!name || !port) throw new Error('usage: node dev/scale-check.mjs <bench-name> <web-port> [bot-count] [output-dir]')
const count = Math.max(2, Math.min(300, Number(countText) || 100))
const plugin = dirname(dirname(fileURLToPath(import.meta.url)))
const root = dirname(plugin)
const home = join(root, `.dsh-test-${name}`)
const base = `http://127.0.0.1:${port}`
const repo = resolve(process.env.DSH_HARNESS ?? join(plugin, 'dev', 'harness'))
const log = readFileSync(join(home, 'web.log'), 'utf8')
const login = log.match(new RegExp(`http://127\\.0\\.0\\.1:${port}/\\?token=[^\\s]+`))?.[0]
if (!login) throw new Error('no login URL in the test bench log')
const response = await fetch(login, { redirect: 'manual' })
const cookies = response.headers.getSetCookie().map(cookie => cookie.split(';')[0])
if (cookies.length === 0) throw new Error('the test bench returned no session cookie')
const cookie = cookies.join('; ')
const api = async (endpoint, payload = {}, topic) => {
  const started = performance.now()
  const response = await fetch(`${base}/api/bot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ endpoint, payload, topic }),
  })
  const result = await response.json()
  if (!result.ok) throw new Error(`${endpoint}: ${result.error?.message ?? 'failed'}`)
  return { value: result.value, ms: performance.now() - started }
}

let current = (await api('state')).value
for (let index = current.bots.length; index < count; index++) {
  await api('create-bot', { name: `Scale ${String(index + 1).padStart(3, '0')}`, role: 'Scale test' })
  if ((index + 1) % 25 === 0) console.log(`created ${index + 1} Bots`)
}
let topics = (await api('topic-list')).value.topics
if (!topics.some(topic => topic.slug === 'scale-secondary')) await api('topic-create', { slug: 'scale-secondary', name: 'Scale secondary', purpose: 'Cross-topic monitor check' })
let secondary = (await api('state', {}, 'scale-secondary')).value
for (let index = secondary.bots.length; index < 5; index++) await api('create-bot', { name: `Secondary ${String(index + 1).padStart(3, '0')}`, role: 'Cross-topic test' }, 'scale-secondary')
secondary = (await api('state', {}, 'scale-secondary')).value
current = (await api('state')).value

const timings = {}
const timed = async (label, run) => {
  const started = performance.now()
  const value = await run()
  timings[label] = Math.round(performance.now() - started)
  return value
}
await timed('stateMs', () => api('state'))
await timed('topicStatusColdMs', () => api('topic-status'))
await timed('topicStatusWarmMs', () => api('topic-status'))
await timed('performanceColdMs', () => api('performance'))
await timed('performanceCachedMs', () => api('performance'))

const { chromium } = playwright(repo)
const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch({ headless: true })
const context = process.env.CDP_URL ? browser.contexts()[0] : await browser.newContext({ viewport: { width: 1440, height: 900 } })
if (context === undefined) throw new Error('the test browser has no default context')
if (process.env.CDP_URL) for (const open of context.pages()) await open.close()
await context.addCookies(cookies.map(value => {
  const separator = value.indexOf('=')
  return { name: value.slice(0, separator), value: value.slice(separator + 1), domain: '127.0.0.1', path: '/' }
}))
const page = await context.newPage()
const storage = await context.newCDPSession(page)
await storage.send('Storage.clearDataForOrigin', { origin: base, storageTypes: 'local_storage' })
await storage.detach()
await page.setViewportSize({ width: 1440, height: 900 })
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(base)
  await waitTeam(page)
  await page.waitForTimeout(1200)
  const notice = page.getByRole('dialog').getByRole('button', { name: /^(Continue|继续)$/ })
  if (await notice.isVisible()) await notice.click()
  const openSettings = async pageName => {
    if (await page.locator('.bt-settings').count() === 0) {
      await page.locator('.bt-leftcol-foot .bt-account[aria-haspopup="menu"]:visible').first().click()
      await page.locator('.bt-account-menu [role="menuitem"]').filter({ hasText: /^(Settings|设置)$/ }).click()
    }
    if (pageName) {
      const label = pageName === 'Bots' ? /^(Bots|Bot)$/ : /^(Scheduled tasks|定时任务)$/
      await page.locator('.bt-settings-nav .bt-settings-item').filter({ hasText: label }).click()
    }
  }
  await timed('settingsOpenMs', async () => {
    await openSettings()
    await page.locator('.bt-settings').waitFor()
  })
  await timed('monitorOpenMs', async () => {
    await page.locator('.bt-settings-nav .bt-settings-item').filter({ hasText: /^(Bot monitor|Bot 监控)$/ }).click()
    await page.locator('.bt-mon-row').first().waitFor({ timeout: 120_000 })
  })
  const total = await page.locator('.bt-mon-summary button').first().locator('strong').textContent()
  const mounted = await page.locator('.bt-mon-row').count()
  if (Number(total) !== count + 5) throw new Error(`monitor total ${total}, expected ${count + 5}`)
  if (mounted >= Number(total)) throw new Error(`monitor did not virtualize ${mounted}/${total} rows`)
  if (outDir) {
    mkdirSync(outDir, { recursive: true })
    await page.screenshot({ path: join(outDir, 'bot-monitor.png'), fullPage: true })
  }
  await timed('monitorFilterMs', async () => {
    await page.locator('.bt-mon-filters input[type="search"]').fill('Secondary 002')
    await page.locator('.bt-mon-row').first().waitFor()
  })
  if (await page.locator('.bt-mon-row').count() !== 1) throw new Error('monitor text filter did not narrow to one row')
  await timed('crossTopicOpenMs', async () => {
    await page.locator('.bt-mon-row .bt-action').click()
    await page.waitForFunction(() => document.querySelector('.bt-topic-current')?.textContent === 'Scale secondary')
    await page.locator('.bt-settings').waitFor({ state: 'detached' })
  })
  await page.locator('.bt-topic-current').click()
  await page.getByRole('menuitem').filter({ hasText: /^Research$/ }).click()
  const firstScale = current.bots.find(bot => bot.name === 'Scale 002')
  await page.locator(`.bt-row[data-bot-id="${firstScale.id}"]`).first().waitFor({ timeout: 120_000 })
  await api('send', { sessionId: firstScale.id, text: '长文 40 运行中界面回归' })
  await page.waitForFunction(id => {
    const label = document.querySelector(`.bt-row[data-bot-id="${id}"]`)?.getAttribute('aria-label') ?? ''
    return /Working|工作中/.test(label)
  }, firstScale.id)
  await timed('botsSettingsOpenMs', async () => {
    await openSettings('Bots')
    await page.locator('.bt-bots-virtual .bt-set-row').first().waitFor()
  })
  const virtualBots = await page.locator('.bt-bots-virtual .bt-set-row').count()
  if (virtualBots >= count) throw new Error(`Bot settings did not virtualize ${virtualBots}/${count}`)
  await timed('scheduledTasksOpenMs', async () => {
    await page.locator('.bt-settings-nav .bt-settings-item').filter({ hasText: /^(Scheduled tasks|定时任务)$/ }).click()
    await page.getByRole('heading', { name: /^(Scheduled tasks|定时任务)$/ }).first().waitFor()
  })
  await page.locator('.bt-settings-close').click()
  if (await page.locator('.bt-topic-select').count() !== 0) throw new Error('the topic sidebar still uses a select')
  await page.getByRole('button', { name: /^(New topic|新建分区)$/, exact: true }).click()
  const createForm = page.locator('.bt-topic-form')
  await createForm.locator('input').nth(0).fill('ui-navigation-check')
  await createForm.locator('input').nth(1).fill('A very long topic name that must stay inside the sidebar')
  await createForm.locator('[type="submit"]').click()
  await page.waitForFunction(() => document.querySelector('.bt-topic-current')?.textContent === 'A very long topic name that must stay inside the sidebar')
  const grip = await page.locator('.bt-leftcol-grip').boundingBox()
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200)
  await page.mouse.down()
  await page.mouse.move(264, grip.y + 200, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(() => Math.abs(document.querySelector('.bt-leftcol')?.getBoundingClientRect().width - 264) < 2)
  const narrow = await page.locator('.bt-topic-row').evaluate(row => {
    const bounds = row.getBoundingClientRect()
    return [...row.querySelectorAll('button')].map(button => {
      const box = button.getBoundingClientRect()
      return { label: button.getAttribute('aria-label'), overflow: button.scrollWidth > button.clientWidth + 1 || box.left < bounds.left - 1 || box.right > bounds.right + 1 }
    })
  })
  if (narrow.some(button => button.overflow)) throw new Error(`topic controls overflow at the minimum sidebar width: ${JSON.stringify(narrow)}`)
  const clipped = await page.locator('.bt-topic-name').evaluate(node => ({ overflow: getComputedStyle(node).overflow, clipped: node.scrollWidth > node.clientWidth }))
  if (clipped.overflow !== 'hidden' || !clipped.clipped) throw new Error(`long topic name was not clipped: ${JSON.stringify(clipped)}`)
  if (outDir) await page.screenshot({ path: join(outDir, 'sidebar-narrow.png'), fullPage: true })
  await page.locator('.bt-topic-icon').nth(1).click()
  await page.locator('.bt-topic-management .bt-action').first().waitFor()
  const nativeButton = await page.locator('.bt-topic-management .bt-action').first().evaluate(button => {
    const style = getComputedStyle(button)
    return { height: style.height, radius: style.borderRadius, border: style.borderTopWidth }
  })
  if (nativeButton.height !== '28px' || nativeButton.radius !== '8px' || !['0.5px', '1px'].includes(nativeButton.border)) throw new Error(`settings button is not native: ${JSON.stringify(nativeButton)}`)
  if (outDir) await page.screenshot({ path: join(outDir, 'topic-settings-native.png'), fullPage: true })
  await page.locator('.bt-settings-close').click()
  await page.locator('.bt-topic-current').click()
  await page.getByRole('menuitem').filter({ hasText: /^(Rename|重命名)$/ }).click()
  const rename = page.locator('.bt-topic-form input')
  await rename.fill('Renamed topic')
  await page.locator('.bt-topic-form [type="submit"]').click()
  await page.waitForFunction(() => document.querySelector('.bt-topic-current')?.textContent === 'Renamed topic')
  await page.locator('.bt-topic-current').click()
  await page.getByRole('menuitem').filter({ hasText: /^Research$/ }).click()
  await page.waitForFunction(() => document.querySelector('.bt-topic-current')?.textContent === 'Research')
  const result = { bots: count + 5, topics: 2, activeDuringSettings: firstScale.name, mountedMonitorRows: mounted, mountedBotSettingsRows: virtualBots, narrow, clipped, nativeButton, timings, pageErrors: errors }
  console.log(JSON.stringify(result, null, 2))
  if (errors.length > 0) throw new Error('the browser reported page errors')
} catch (error) {
  console.error('topic UI failure', {
    url: page.url(),
    topic: await page.locator('.bt-topic-current').textContent({ timeout: 3000 }).catch(() => null),
    form: await page.locator('.bt-topic-form').textContent({ timeout: 3000 }).catch(() => null),
    alerts: await page.locator('.bt-topic-bar [role="alert"]').allTextContents().catch(() => []),
    pageErrors: [...errors],
    body: await page.locator('body').textContent({ timeout: 3000 }).then(text => text.slice(0, 500)).catch(() => null),
  })
  if (outDir) {
    mkdirSync(outDir, { recursive: true })
    await page.screenshot({ path: join(outDir, 'failure.png'), fullPage: true, timeout: 5000 }).catch(() => {})
  }
  throw error
} finally {
  await browser.close()
}
