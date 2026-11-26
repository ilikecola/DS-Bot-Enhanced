import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/bot-monitor.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const module = { exports: {} }
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  useEffect() {}, useMemo: make => make(), useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: current => ({ current }), useLayoutEffect() {}, useCallback: fn => fn, useId: () => 'id', Fragment: Symbol('Fragment'),
}
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports,
  require: name => name === 'react' ? react : {},
  localStorage: { getItem: () => null, setItem: () => {} },
})
const { monitorRows } = module.exports
const data = {
  topics: [
    { slug: 'research', name: 'Research', bots: [
      { id: 'chief', name: 'Chief', state: 'working', summary: 'Searching sources' },
      { id: 'writer', name: 'Writer', role: 'Writer', state: 'idle', attention: true, blocked: { code: 'AUTH' } },
    ] },
    { slug: 'writing', name: 'Writing', bots: [
      { id: 'editor', name: 'Editor', state: 'idle' },
      { id: 'reviewer', name: 'Reviewer', state: 'waiting', summary: 'Waiting for Chief' },
    ] },
  ],
}

test('Bot monitor includes every topic and filters active, attention, idle, and text rows', () => {
  assert.equal(monitorRows(data).length, 4)
  assert.equal(monitorRows(data)[0].name, 'Writer')
  assert.deepEqual(Array.from(monitorRows(data, 'working'), bot => bot.name), ['Chief'])
  assert.deepEqual(Array.from(monitorRows(data, 'waiting'), bot => bot.name), ['Reviewer'])
  assert.deepEqual(Array.from(monitorRows(data, 'attention'), bot => bot.name), ['Writer'])
  assert.deepEqual(Array.from(monitorRows(data, 'idle'), bot => bot.name), ['Editor'])
  assert.deepEqual(Array.from(monitorRows(data, 'all', 'research'), bot => bot.topic), ['research', 'research'])
  assert.deepEqual(Array.from(monitorRows(data, 'all', '', 'sources'), bot => bot.name), ['Chief'])
  assert.deepEqual(Array.from(monitorRows(data, 'all', '', 'missing')), [])
})
