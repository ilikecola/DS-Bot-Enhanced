import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/topics.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
})
const cells = []
let index = 0
const react = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length > 0 ? children : (props?.children ?? []) } }),
  useState: initial => {
    const slot = index++
    cells[slot] ??= typeof initial === 'function' ? initial() : initial
    return [cells[slot], next => { cells[slot] = typeof next === 'function' ? next(cells[slot]) : next }]
  },
}
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports,
  require: name => name === 'react' ? react : { Button: 'native-button', Menu: 'native-menu' },
  localStorage: { getItem: () => null, setItem: () => {} },
})
const { TopicBar, TOPICS_CSS } = module.exports
const roster = {
  currentTopic: 'research',
  topics: [
    { slug: 'research', name: 'Research' },
    { slug: 'writing', name: 'Writing' },
  ],
}
const calls = []
const actions = {
  selectTopic: async slug => { calls.push(['select', slug]) },
  createTopic: async input => { calls.push(['create', input]) },
  renameTopic: async (slug, name) => { calls.push(['rename', slug, name]) },
  openSettings: page => { calls.push(['settings', page]) },
  reportError: error => { calls.push(['error', error.message]) },
}
const render = () => {
  index = 0
  return TopicBar({ roster, actions })
}
const all = (node, check) => {
  if (Array.isArray(node)) return node.flatMap(child => all(child, check))
  if (typeof node === 'string') return check(node) ? [node] : []
  if (node === null || node === undefined || typeof node !== 'object') return []
  if (typeof node.type === 'function') return all(node.type(node.props), check)
  return [...(check(node) ? [node] : []), ...all(node.props.children, check)]
}
const text = node => all(node, child => typeof child === 'string').join('')
const menu = tree => all(tree, node => node.type === 'native-menu')[0]
const current = tree => menu(tree).props.anchor
const action = (tree, label) => all(tree, node => node.type === 'native-button' && node.props['aria-label'] === label)[0]
const form = tree => all(tree, node => node.type === 'form')[0]

test('topic navigation uses a native menu and compact native actions', async () => {
  let tree = render()
  assert.equal(all(tree, node => node.type === 'select').length, 0)
  assert.equal(text(current(tree)), 'Research')
  assert.equal(menu(tree).props.selectedId, 'research')
  assert.equal(menu(tree).props.open, false)
  for (const label of ['New topic', 'Manage']) {
    const button = action(tree, label)
    assert.equal(button.props.size, 'sm')
    assert.equal(button.props.variant, 'ghost')
  }
  current(tree).props.onClick()
  tree = render()
  assert.equal(menu(tree).props.open, true)
  assert.equal(menu(tree).props.portal, true)
  menu(tree).props.onSelect('writing')
  await Promise.resolve()
  assert.deepEqual(calls, [['select', 'writing']])
  assert.equal(menu(render()).props.open, false)
  action(render(), 'Manage').props.onClick()
  assert.deepEqual(calls.at(-1), ['settings', 'topics'])
  assert.match(TOPICS_CSS, /\.bt-topic-name\{[^}]*min-width:0[^}]*text-overflow:ellipsis/)
  assert.match(TOPICS_CSS, /\.bt-topic-row\{[^}]*min-width:0/)
})

test('topic menu creates and renames through native form buttons', async () => {
  menu(render()).props.onSelect('create')
  let tree = render()
  const fields = all(tree, node => node.type === 'input')
  fields[0].props.onChange({ target: { value: 'reports' } })
  fields[1].props.onChange({ target: { value: 'Reports' } })
  tree = render()
  const create = all(tree, node => node.type === 'native-button' && node.props.type === 'submit')[0]
  assert.equal(create.props.variant, 'primary')
  assert.equal(create.props.size, 'sm')
  await form(tree).props.onSubmit({ preventDefault() {} })
  assert.equal(calls.at(-1)[0], 'create')
  assert.deepEqual({ ...calls.at(-1)[1] }, { slug: 'reports', name: 'Reports', purpose: '', scope: '' })
  assert.equal(form(render()), undefined)

  menu(render()).props.onSelect('rename')
  tree = render()
  const name = all(tree, node => node.type === 'input')[0]
  assert.equal(name.props.value, 'Research')
  name.props.onChange({ target: { value: 'Research revised' } })
  await form(render()).props.onSubmit({ preventDefault() {} })
  assert.deepEqual(calls.at(-1), ['rename', 'research', 'Research revised'])
  assert.equal(form(render()), undefined)
})
