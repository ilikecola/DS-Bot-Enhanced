import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/topics-page.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent', external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
})
let current
const slot = make => {
  const index = current.index++
  return current.slots[index] ??= make()
}
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length > 0 ? children : (props?.children ?? []) } }),
  useState: initial => {
    const cell = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }))
    return [cell.value, next => { cell.value = typeof next === 'function' ? next(cell.value) : next }]
  },
  useEffect: (make, deps) => {
    const cell = slot(() => ({}))
    if (!cell.deps || deps.some((value, index) => value !== cell.deps[index])) {
      current.effects.push(() => { cell.stop?.(); cell.stop = make(); cell.deps = deps })
    }
  },
}
const timers = new Set()
const cleared = []
const module = { exports: {} }
const calls = []
let handler = () => { throw new Error('not configured') }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports,
  require: name => name === 'react' ? react : { Button: 'button' },
  localStorage: { getItem: () => null, setItem: () => {} },
  fetch: async (_url, options) => {
    const body = JSON.parse(options.body)
    calls.push(body)
    try {
      const value = await handler(body.endpoint, body.payload)
      return { ok: true, json: async () => ({ ok: true, value }) }
    } catch (error) {
      return { ok: true, json: async () => ({ ok: false, error: { code: 'bot/refused', message: error.message } }) }
    }
  },
  setTimeout: () => { const timer = {}; timers.add(timer); return timer },
  clearTimeout: timer => { cleared.push(timer); timers.delete(timer) },
  AbortController,
})
const { TopicsPage } = module.exports
const actions = { selectTopic: async () => {} }
const mount = () => {
  const instance = {
    slots: [], effects: [], index: 0,
    render() {
      this.index = 0
      current = this
      const tree = TopicsPage({ actions })
      current = undefined
      for (const run of this.effects.splice(0)) run()
      return tree
    },
    unmount() { for (const cell of this.slots) cell?.stop?.() },
  }
  instance.render()
  return instance
}
const all = (node, check) => {
  if (Array.isArray(node)) return node.flatMap(child => all(child, check))
  if (typeof node === 'string') return check(node) ? [node] : []
  if (node === null || node === undefined || typeof node !== 'object') return []
  if (typeof node.type === 'function') return all(node.type(node.props), check)
  return [...(check(node) ? [node] : []), ...all(node.props.children, check)]
}
const text = node => all(node, child => typeof child === 'string').join('')
const settle = async () => { for (let index = 0; index < 5; index++) await new Promise(resolve => setImmediate(resolve)) }
const data = () => ({
  generatedAt: 1,
  topics: [
    { slug: 'research', name: 'Research', purpose: 'Find evidence', scope: 'Public only', state: 'working', coordinatorBotId: 'c1', coordinatorName: 'Chief', bots: [{ id: 'c1', name: 'Chief', main: true, state: 'working', summary: 'working now' }], activeBots: 1, incoming: 0, outgoing: 1 },
    { slug: 'writing', name: 'Writing', purpose: 'Write reports', scope: '', state: 'idle', coordinatorBotId: 'c2', coordinatorName: 'Editor', bots: [{ id: 'c2', name: 'Editor', main: true, state: 'idle' }], activeBots: 0, incoming: 1, outgoing: 0 },
  ],
  calls: [{ id: 'req-1', source: 'research', target: 'writing', status: 'running', summary: 'Draft a summary', createdAt: 1, updatedAt: 1 }],
})

test('Topics shows work and calls, retries failures, edits configuration, and ignores late responses', async () => {
  handler = () => { throw new Error('catalog unavailable') }
  const page = mount()
  try {
    await settle()
    assert.match(text(page.render()), /catalog unavailable/)
    assert.match(text(page.render()), /Retry/)
    handler = endpoint => endpoint === 'topic-status' ? data() : {}
    const retry = all(page.render(), node => node.type === 'button' && text(node) === 'Retry')[0]
    retry.props.onClick()
    page.render()
    await settle()
    const shown = text(page.render())
    assert.match(shown, /Research/)
    assert.match(shown, /working now/)
    assert.match(shown, /Research → Writing/)
    assert.match(shown, /Draft a summary/)
    assert.doesNotMatch(shown, /catalog unavailable|Loading…/)

    all(page.render(), node => node.type === 'button' && text(node) === 'Edit')[0].props.onClick()
    const form = all(page.render(), node => node.type === 'form')[0]
    form.props.onSubmit({ preventDefault() {} })
    await settle()
    assert.ok(calls.some(call => call.endpoint === 'topic-update' && call.payload.slug === 'research' && call.payload.coordinator === 'c1'))

    let finishLate
    handler = () => new Promise(resolve => { finishLate = resolve })
    const late = mount()
    late.unmount()
    finishLate(data())
    await settle()
    assert.doesNotMatch(text(page.render()), /Late/)
  } finally {
    page.unmount()
  }
  assert.ok(cleared.length >= 2)
  assert.equal(timers.size, 0)
})
