import { createElement as h, useEffect, useState } from 'react'
import { ActionButton } from './action-button.js'
import { call } from './api.js'
import { t } from './i18n.js'
import { serialPoll } from './polling.js'

const ACTIVE = new Set(['queued', 'running', 'waiting'])
const time = value => Number.isFinite(value) ? new Date(value).toLocaleString() : '—'

function TopicForm({ form, setForm, saving, onSave, onCancel }) {
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }))
  return h('form', { className: 'bt-tm-form', onSubmit: event => { event.preventDefault(); if (!saving) onSave() } },
    h('label', null, t('Display name'), h('input', { className: 'bt-input', required: true, value: form.name, onChange: event => change('name', event.target.value) })),
    h('label', null, t('Division of work'), h('input', { className: 'bt-input', maxLength: 120, value: form.purpose, onChange: event => change('purpose', event.target.value) })),
    h('label', null, t('Work scope'), h('textarea', { className: 'bt-input', rows: 4, maxLength: 4000, value: form.scope, onChange: event => change('scope', event.target.value) })),
    h('label', null, t('Coordinator'), h('select', { className: 'bt-select', value: form.coordinator, onChange: event => change('coordinator', event.target.value) },
      h('option', { value: '' }, t('First Main Bot')),
      form.bots.filter(bot => bot.main).map(bot => h('option', { key: bot.id, value: bot.id }, bot.name)))),
    h('div', { className: 'bt-tm-actions' },
      h(ActionButton, { type: 'submit', variant: 'primary', className: 'bt-action', disabled: saving }, t('Save')),
      h(ActionButton, { type: 'button', className: 'bt-action', onClick: onCancel }, t('Cancel'))))
}

function TopicCard({ topic, actions, onEdit, form, setForm, saving, onSave, onCancel }) {
  const activeBots = topic.bots.filter(bot => bot.state !== 'idle')
  return h('section', { className: 'bt-tm-topic', 'data-state': topic.state },
    h('div', { className: 'bt-tm-topic-head' },
      h('div', null, h('h3', null, topic.name), h('code', null, topic.slug)),
      h('span', { className: 'bt-tag' }, t(topic.state))),
    form ? h(TopicForm, { form, setForm, saving, onSave, onCancel }) : [
      h('div', { key: 'details', className: 'bt-tm-details' },
        h('p', null, topic.purpose || t('No division of work set')),
        topic.scope ? h('p', { className: 'bt-tm-scope' }, topic.scope) : null,
        h('div', { className: 'bt-tm-meta' },
          h('span', null, `${t('Coordinator')}: ${topic.coordinatorName ?? t('First Main Bot')}`),
          h('span', null, t('{count} Bots', { count: topic.bots.length })),
          h('span', null, t('{count} active', { count: topic.activeBots })),
          h('span', null, t('{incoming} in · {outgoing} out', { incoming: topic.incoming, outgoing: topic.outgoing })))),
      h('div', { key: 'bots', className: 'bt-tm-bots' },
        h('strong', null, t('Active Bots')),
        activeBots.length ? activeBots.map(bot => h('div', { key: bot.id, className: 'bt-tm-bot' },
          h('span', null, `${bot.name} · ${t(bot.state)}`),
          h('small', null, bot.summary || bot.role))) : h('small', null, t('No active Bots'))),
      h('div', { key: 'actions', className: 'bt-tm-actions' },
        h(ActionButton, { type: 'button', className: 'bt-action', onClick: () => onEdit(topic) }, t('Edit')),
        h(ActionButton, { type: 'button', className: 'bt-action', onClick: () => { void actions.selectTopic(topic.slug) } }, t('Open topic'))),
    ])
}

function Calls({ calls, topics }) {
  const name = slug => topics.find(topic => topic.slug === slug)?.name ?? slug
  const ordered = [...calls].sort((a, b) => Number(ACTIVE.has(b.status)) - Number(ACTIVE.has(a.status)) || b.updatedAt - a.updatedAt)
  return h('section', { className: 'bt-tm-calls' },
    h('div', { className: 'bt-tm-section-head' }, h('h3', null, t('Topic calls')), h('span', null, t('{count} active', { count: calls.filter(call => ACTIVE.has(call.status)).length }))),
    calls.length === 0 ? h('div', { className: 'bt-us-empty' }, t('No topic calls yet')) : ordered.slice(0, 30).map(call => h('article', { key: call.id, className: 'bt-tm-call', 'data-state': call.status },
      h('div', { className: 'bt-tm-call-head' },
        h('strong', null, `${name(call.source)} → ${name(call.target)}`),
        h('span', { className: 'bt-tag' }, t(call.status))),
      call.summary ? h('p', null, call.summary) : null,
      call.error ? h('p', { className: 'bt-error' }, call.error) : null,
      h('small', null, `${time(call.updatedAt)} · ${call.id}`))))
}

export function TopicsPage({ actions }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let stopped = false
    let first = true
    const controller = new AbortController()
    const load = async () => {
      try {
        const next = await call('topic-status', {}, controller.signal)
        if (stopped) return
        setData(next)
        setError('')
      } catch (failure) {
        if (!stopped) setError(failure?.message ?? String(failure))
      } finally {
        if (first && !stopped) setBusy(false)
        first = false
      }
    }
    setBusy(true)
    const poll = serialPoll(load, 5000)
    poll.start()
    return () => { stopped = true; controller.abort(); poll.stop() }
  }, [reload])
  const edit = topic => setForm({ slug: topic.slug, name: topic.name, purpose: topic.purpose, scope: topic.scope, coordinator: topic.coordinatorBotId ?? '', bots: topic.bots })
  const save = async () => {
    setSaving(true)
    setError('')
    try {
      await call('topic-update', form)
      setForm(null)
      setReload(value => value + 1)
    } catch (failure) {
      setError(failure?.message ?? String(failure))
    } finally {
      setSaving(false)
    }
  }
  const topics = data?.topics ?? []
  return h('div', { className: 'bt-us bt-topic-management' },
    h('div', { className: 'bt-us-top' },
      h('span', null, data ? `${t('Updated')}: ${time(data.generatedAt)}` : t('Topic activity and coordination')),
      h(ActionButton, { type: 'button', className: 'bt-action', disabled: busy, onClick: () => setReload(value => value + 1) }, busy ? t('Loading…') : t('Refresh'))),
    error ? h('div', { className: 'bt-error', role: 'alert' }, error, ' ', h(ActionButton, { type: 'button', className: 'bt-action', onClick: () => setReload(value => value + 1) }, t('Retry'))) : null,
    !data && !error ? h('div', { className: 'bt-us-empty' }, t('Loading…')) : null,
    topics.map(topic => h(TopicCard, { key: topic.slug, topic, actions, onEdit: edit, form: form?.slug === topic.slug ? form : null, setForm, saving, onSave: save, onCancel: () => setForm(null) })),
    data ? h(Calls, { calls: data.calls ?? [], topics }) : null)
}

export const TOPIC_MANAGEMENT_CSS = `
.bt-topic-management{gap:14px}
.bt-tm-topic,.bt-tm-calls{display:flex;flex-direction:column;gap:12px;padding:14px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card)}
.bt-tm-topic[data-state="working"]{border-color:color-mix(in srgb,var(--bt-accent) 45%,var(--bt-line))}
.bt-tm-topic-head,.bt-tm-call-head,.bt-tm-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.bt-tm-topic-head h3,.bt-tm-section-head h3{margin:0 0 3px;font-size:15px}
.bt-tm-topic-head code,.bt-tm-call small{font-size:11px;color:var(--bt-ink-3);overflow-wrap:anywhere}
.bt-tm-details{display:flex;flex-direction:column;gap:7px}
.bt-tm-details p,.bt-tm-call p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.5}
.bt-tm-scope{color:var(--bt-ink-2)}
.bt-tm-meta{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--bt-ink-3)}
.bt-tm-bots{display:flex;flex-direction:column;gap:6px;font-size:12px}
.bt-tm-bot{display:flex;flex-direction:column;gap:2px;padding:7px 9px;border-radius:8px;background:var(--bt-hover)}
.bt-tm-bot small{color:var(--bt-ink-3);white-space:pre-wrap}
.bt-tm-actions{display:flex;flex-wrap:wrap;gap:8px}
.bt-tm-form{display:flex;flex-direction:column;gap:10px}
.bt-tm-form>label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--bt-ink-2)}
.bt-tm-form textarea{resize:vertical;min-height:90px;font:inherit}
.bt-tm-call{display:flex;flex-direction:column;gap:6px;padding:10px 0;border-top:1px solid var(--bt-line)}
.bt-tm-call strong{font-size:13px}
.bt-tm-call[data-state="failed"] .bt-tag,.bt-tm-call[data-state="uncertain"] .bt-tag{color:var(--bt-danger)}
`
