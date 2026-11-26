import { createElement as h, useState } from 'react'
import { Button, Menu } from './dsh-primitives.js'
import { ActionButton } from './action-button.js'
import { ChevronDownIcon, FolderIcon, GearIcon, PencilIcon, PlusIcon } from './icons.js'
import { hostText, t } from './i18n.js'

export function TopicBar({ roster, actions }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [form, setForm] = useState(null)
  const [slug, setSlug] = useState('')
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [scope, setScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const topics = roster.topics ?? []
  const current = roster.currentTopic ?? topics[0]?.slug ?? 'topic-research'
  const currentTopic = topics.find(topic => topic.slug === current)
  const open = kind => {
    setMenuOpen(false)
    setError('')
    setSlug('')
    setName(kind === 'rename' ? currentTopic?.name ?? '' : '')
    setPurpose('')
    setScope('')
    setForm(kind)
  }
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (form === 'rename') await actions.renameTopic(current, name)
      else await actions.createTopic({ slug, name, purpose, scope })
      setForm(null)
    } catch (failure) {
      setError(hostText(failure?.message ?? String(failure)))
    } finally {
      setBusy(false)
    }
  }
  const select = id => {
    setMenuOpen(false)
    if (id === 'create') { open('create'); return }
    if (id === 'rename') { open('rename'); return }
    if (id === current) return
    void Promise.resolve(actions.selectTopic(id)).catch(failure => actions.reportError?.(failure, 'topic'))
  }
  return h('section', { className: 'bt-topic-bar', 'aria-label': t('Topics') },
    h('div', { className: 'bt-topic-row' },
      h(Menu, {
        open: menuOpen,
        onClose: () => setMenuOpen(false),
        onSelect: select,
        selectedId: current,
        portal: true,
        autoFocus: true,
        className: 'bt-topic-switch',
        listClassName: 'bt-topic-nav-menu',
        items: [
          ...topics.map(topic => ({ id: topic.slug, label: topic.name, icon: h(FolderIcon) })),
          { type: 'separator', id: 'topic-actions' },
          { id: 'create', label: t('New topic'), icon: h(PlusIcon) },
          { id: 'rename', label: t('Rename'), icon: h(PencilIcon) },
        ],
        anchor: h('button', {
          type: 'button', className: 'bt-topic-current', 'aria-label': `${t('Switch topic')}: ${currentTopic?.name ?? current}`,
          title: currentTopic?.name ?? current, 'aria-haspopup': 'menu', 'aria-expanded': menuOpen,
          onClick: () => setMenuOpen(value => !value),
        }, h(FolderIcon), h('span', { className: 'bt-topic-name' }, currentTopic?.name ?? current), h(ChevronDownIcon)),
      }),
      h(Button, { variant: 'ghost', size: 'sm', className: 'bt-topic-icon', icon: h(PlusIcon), 'aria-label': t('New topic'), title: t('New topic'), onClick: () => open('create') }),
      h(Button, { variant: 'ghost', size: 'sm', className: 'bt-topic-icon', icon: h(GearIcon), 'aria-label': t('Manage'), title: t('Manage'), onClick: () => actions.openSettings('topics') })),
    form ? h('form', { className: 'bt-topic-form', onSubmit: submit },
      form === 'create' ? [
        h('label', { key: 'slug', className: 'bt-field' }, t('Topic slug'),
          h('input', { className: 'bt-input', value: slug, onChange: event => setSlug(event.target.value), placeholder: 'research-topic', required: true, pattern: '[a-z0-9]([a-z0-9-]*[a-z0-9])?' })),
        h('label', { key: 'name', className: 'bt-field' }, t('Display name'),
          h('input', { className: 'bt-input', value: name, onChange: event => setName(event.target.value), required: true })),
        h('label', { key: 'purpose', className: 'bt-field' }, t('Division of work'),
          h('input', { className: 'bt-input', value: purpose, maxLength: 120, onChange: event => setPurpose(event.target.value) })),
        h('label', { key: 'scope', className: 'bt-field' }, t('Work scope'),
          h('textarea', { className: 'bt-input', value: scope, maxLength: 4000, rows: 3, onChange: event => setScope(event.target.value) })),
      ] : h('label', { className: 'bt-field' }, t('Display name'),
        h('input', { className: 'bt-input', value: name, onChange: event => setName(event.target.value), required: true })),
      error ? h('div', { className: 'bt-error', role: 'alert' }, error) : null,
      h('div', { className: 'bt-topic-actions' },
        h(ActionButton, { type: 'submit', variant: 'primary', disabled: busy }, form === 'rename' ? t('Save') : t('Create')),
        h(ActionButton, { type: 'button', onClick: () => setForm(null) }, t('Cancel')))) : null)
}

export const TOPICS_CSS = `
.bt-topic-bar{display:flex;flex-direction:column;gap:8px;min-width:0;padding:4px 0 8px;border-bottom:.5px solid var(--bt-line)}
.bt-topic-row{display:flex;align-items:center;gap:4px;min-width:0}
.bt-topic-switch{display:block;flex:1;min-width:0}
.bt-topic-current{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;height:32px;min-width:0;padding:0 8px;border:0;border-radius:8px;background:transparent;color:var(--bt-ink-2);font:inherit;font-size:13px;line-height:20px;font-weight:500;text-align:left;cursor:pointer;transition:background-color .12s ease,color .12s ease}
.bt-topic-current:hover,.bt-topic-current[aria-expanded=true]{background:var(--bt-hover);color:var(--bt-ink)}
.bt-topic-current:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-topic-current>svg{width:14px;height:14px;flex:none}
.bt-topic-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-topic-icon{width:28px;min-width:28px;padding:0;flex:none}
.bt-topic-nav-menu{max-width:min(320px,calc(100vw - 24px))}
.bt-topic-form{display:flex;flex-direction:column;gap:8px;padding:10px;background:var(--bt-card);border:.5px solid var(--bt-line);border-radius:12px}
.bt-topic-form textarea{resize:vertical;min-height:64px;font:inherit}
.bt-topic-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:8px}
`
