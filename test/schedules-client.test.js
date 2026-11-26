import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/schedules.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

let current
const slot = make => {
  const index = current.index++
  return current.slots[index] ??= make()
}
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length > 0 ? children : (props?.children ?? []) } }),
  Fragment: Symbol('Fragment'),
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
  useLayoutEffect: (make, deps) => react.useEffect(make, deps),
  useRef: initial => slot(() => ({ current: initial })),
  useMemo: make => make(),
  useId: () => 'id',
}
const timers = new Set()
const cleared = []
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports,
  require: name => (name === 'react' ? react : { Button: 'button' }),
  window: { matchMedia: () => ({ matches: false }) },
  setTimeout: () => { const timer = {}; timers.add(timer); return timer },
  clearTimeout: timer => { cleared.push(timer); timers.delete(timer) },
})
const { SchedulesPage } = module.exports

const mount = (Component, props) => {
  const instance = {
    slots: [], effects: [], index: 0,
    render() {
      this.index = 0
      current = this
      const tree = Component(props)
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
  if (node === null || typeof node !== 'object') return []
  if (['ScheduleError', 'AutomationOff', 'ActionButton'].includes(node.type?.name)) return all(node.type(node.props), check)
  return [...(check(node) ? [node] : []), ...all(node.props.children, check)]
}
const text = node => all(node, child => typeof child === 'string').join('')
const settle = () => new Promise(resolve => setImmediate(resolve))

test('a failed task load shows a retry and recovers without confusing unavailable service', async () => {
  const bot = { id: 'b1', name: 'Researcher' }
  const room = { id: 'r1', name: 'Ops', members: ['b1'] }
  const roster = { bots: [bot], rooms: [room], byId: { b1: bot }, roomsById: { r1: room } }
  const actions = { schedules: () => Promise.reject(new Error('catalog unavailable')) }
  const page = mount(SchedulesPage, { roster, actions })
  try {
    assert.equal(text(page.render()), 'Loading…')
    await settle()
    const failed = text(page.render())
    assert.match(failed, /catalog unavailable/)
    assert.match(failed, /Try again/)
    assert.doesNotMatch(failed, /Loading…|Turn on Automation tasks/)

    actions.schedules = () => Promise.resolve({ available: true, tasks: [
      { id: 't1', botId: 'b1', sessionId: 'b1', title: 'Private' },
      { id: 't2', roomId: 'r1', sessionId: 'r1', title: 'Group' },
    ] })
    const retry = all(page.render(), node => node.type === 'button' && text(node) === 'Try again')[0]
    assert.ok(retry)
    retry.props.onClick()
    await settle()
    const tree = page.render()
    assert.deepEqual(Array.from(all(tree, node => node.type?.name === 'TaskRow'), node => node.props.task.title), ['Private', 'Group'])
    assert.doesNotMatch(text(tree), /catalog unavailable|Loading…/)

    actions.schedules = () => Promise.resolve({ available: false, tasks: [] })
    const off = mount(SchedulesPage, { roster, actions })
    await settle()
    assert.match(text(off.render()), /Turn on Automation tasks in DSH/)
    off.unmount()

    let finishLate
    const late = mount(SchedulesPage, { roster, actions: { schedules: () => new Promise(resolve => { finishLate = resolve }) } })
    late.unmount()
    finishLate({ available: true, tasks: [{ id: 'late', botId: 'b1', sessionId: 'b1', title: 'Late task' }] })
    await settle()
    const waiting = mount(SchedulesPage, { roster, actions: { schedules: () => new Promise(() => {}) } })
    assert.doesNotMatch(text(waiting.render()), /Late task/)
    waiting.unmount()
  } finally {
    page.unmount()
  }
  assert.ok(cleared.length >= 2)
  assert.equal(timers.size, 0)
})
