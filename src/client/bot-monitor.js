import { createElement as h, useEffect, useMemo, useState } from 'react'
import { ActionButton } from './action-button.js'
import { call } from './api.js'
import { t } from './i18n.js'
import { BotAvatar } from './mark.js'
import { serialPoll } from './polling.js'
import { virtualRows } from './virtual-list.js'

const STATES = ['all', 'working', 'waiting', 'attention', 'idle']
const LABELS = { all: 'All Bots', working: 'Working', waiting: 'Waiting', attention: 'Needs attention', idle: 'Idle' }
const rank = bot => bot.attention ? 0 : bot.state === 'working' ? 1 : bot.state === 'waiting' ? 2 : 3

export function monitorRows(data, state = 'all', topic = '', query = '') {
  const wanted = query.trim().toLowerCase()
  const rows = (data?.topics ?? []).flatMap(entry => (entry.bots ?? []).map(bot => ({
    ...bot,
    topic: entry.slug,
    topicName: entry.name,
  })))
  return rows.filter(bot => (topic === '' || bot.topic === topic)
    && (state === 'all' || (state === 'attention' ? bot.attention : bot.state === state && (state !== 'idle' || !bot.attention)))
    && (wanted === '' || `${bot.name} ${bot.role ?? ''} ${bot.topicName} ${bot.summary ?? ''}`.toLowerCase().includes(wanted)))
    .sort((a, b) => rank(a) - rank(b) || a.topicName.localeCompare(b.topicName) || a.name.localeCompare(b.name))
}

function BotRow({ bot, onOpen }) {
  const state = bot.attention ? 'attention' : bot.state
  const summary = bot.approvalCount > 0 ? t('{count} approvals waiting', { count: bot.approvalCount })
    : bot.blocked ? t('Blocked: {code}', { code: bot.blocked.code })
      : bot.summary || bot.role || t('No active work')
  const avatarState = bot.attention ? 'alert' : bot.state === 'working' ? 'working' : bot.state
  return h('article', { className: 'bt-mon-row', 'data-state': state },
    h(BotAvatar, { bot, size: 34, state: avatarState, live: false }),
    h('div', { className: 'bt-mon-copy' },
      h('div', { className: 'bt-mon-name' },
        h('strong', null, bot.name),
        bot.main ? h('span', { className: 'bt-tag' }, t('Main Bot')) : null,
        h('span', { className: 'bt-mon-topic' }, bot.topicName)),
      h('p', { title: summary }, summary)),
    h('div', { className: 'bt-mon-meta' },
      h('span', { className: 'bt-mon-state' }, t(LABELS[state])),
      bot.activeTasks > 0 ? h('span', null, t('{count} background tasks', { count: bot.activeTasks })) : null,
      bot.model ? h('span', { className: 'bt-mon-model', title: bot.model }, bot.model) : null),
    h(ActionButton, { type: 'button', className: 'bt-action', onClick: () => onOpen(bot) }, t('Open chat')))
}

export function BotMonitorPage({ actions }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [state, setState] = useState('all')
  const [topic, setTopic] = useState('')
  const [query, setQuery] = useState('')
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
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
  const all = useMemo(() => monitorRows(data), [data])
  const rows = useMemo(() => monitorRows(data, state, topic, query), [data, state, topic, query])
  const counts = {
    all: all.length,
    working: all.filter(bot => bot.state === 'working').length,
    waiting: all.filter(bot => bot.state === 'waiting').length,
    attention: all.filter(bot => bot.attention).length,
    idle: all.filter(bot => bot.state === 'idle' && !bot.attention).length,
  }
  const open = bot => {
    setError('')
    void Promise.resolve(actions.openTopicBot(bot.topic, bot.id)).catch(failure => setError(failure?.message ?? String(failure)))
  }
  const renderBot = bot => h(BotRow, { key: `${bot.topic}:${bot.id}`, bot, onOpen: open })
  return h('div', { className: 'bt-us bt-bot-monitor' },
    h('div', { className: 'bt-us-top' },
      h('span', null, t('All Bots across every topic. Idle Bots stay visible.')),
      h(ActionButton, { type: 'button', className: 'bt-action', disabled: busy, onClick: () => setReload(value => value + 1) }, busy ? t('Loading…') : t('Refresh'))),
    error ? h('div', { className: 'bt-error', role: 'alert' }, error) : null,
    h('div', { className: 'bt-mon-summary' }, STATES.map(id => h('button', {
      key: id, type: 'button', 'data-state': id, 'aria-pressed': state === id, onClick: () => setState(id),
    }, h('strong', null, counts[id]), h('span', null, t(LABELS[id]))))),
    h('div', { className: 'bt-mon-filters' },
      h('input', { className: 'bt-input', type: 'search', value: query, onChange: event => setQuery(event.target.value), placeholder: t('Search Bots, roles, or work'), 'aria-label': t('Search Bots') }),
      h('select', { className: 'bt-select', value: topic, onChange: event => setTopic(event.target.value), 'aria-label': t('Filter by topic') },
        h('option', { value: '' }, t('All topics')),
        (data?.topics ?? []).map(entry => h('option', { key: entry.slug, value: entry.slug }, entry.name)))),
    !data && !error ? h('div', { className: 'bt-us-empty' }, t('Loading…')) : null,
    data && rows.length === 0 ? h('div', { className: 'bt-us-empty' }, t('No Bots match these filters')) : null,
    rows.length > 0 ? h('div', { className: 'bt-mon-list' }, virtualRows(rows, renderBot, { rowHeight: 88, maxHeight: 520, className: 'bt-mon-virtual' })) : null)
}

export const BOT_MONITOR_CSS = `
.bt-bot-monitor{min-width:0;gap:14px}
.bt-mon-summary{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
.bt-mon-summary button{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0;padding:11px 12px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card);color:var(--bt-ink-2);font:inherit;cursor:pointer}
.bt-mon-summary button[aria-pressed=true]{border-color:var(--bt-accent);background:var(--bt-accent-soft);color:var(--bt-ink)}
.bt-mon-summary strong{font-size:20px;line-height:24px;color:var(--bt-ink)}
.bt-mon-summary span{font-size:11px;line-height:15px;white-space:nowrap}
.bt-mon-filters{display:grid;grid-template-columns:minmax(160px,1fr) minmax(130px,.4fr);gap:8px}
.bt-mon-list{display:flex;flex-direction:column;gap:8px;min-width:0}
.bt-mon-row{box-sizing:border-box;display:grid;grid-template-columns:34px minmax(140px,1fr) minmax(110px,.35fr) auto;align-items:center;gap:12px;height:80px;padding:10px 12px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card)}
.bt-mon-row[data-state=attention]{border-color:color-mix(in srgb,var(--bt-warn) 55%,var(--bt-line))}
.bt-mon-copy{min-width:0}
.bt-mon-name{display:flex;align-items:center;gap:6px;min-width:0}
.bt-mon-name strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
.bt-mon-topic{flex:none;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-3);font-size:11px}
.bt-mon-copy p{margin:4px 0 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bt-ink-2);font-size:12px;line-height:17px}
.bt-mon-meta{display:flex;flex-direction:column;align-items:flex-end;gap:3px;min-width:0;color:var(--bt-ink-3);font-size:11px;line-height:15px}
.bt-mon-state{color:var(--bt-ink-2);font-weight:600}
.bt-mon-row[data-state=working] .bt-mon-state{color:var(--bt-green)}
.bt-mon-row[data-state=attention] .bt-mon-state{color:var(--bt-warn)}
.bt-mon-model{max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-mon-virtual{width:100%}
.bt-mon-virtual .bt-mon-row{height:80px}
@media(max-width:900px){.bt-mon-summary{grid-template-columns:repeat(3,minmax(0,1fr))}.bt-mon-row{grid-template-columns:34px minmax(120px,1fr) auto}.bt-mon-meta{display:none}}
@media(max-width:600px){.bt-mon-filters{grid-template-columns:1fr}.bt-mon-summary{grid-template-columns:repeat(2,minmax(0,1fr))}.bt-mon-row{gap:8px;padding:9px}.bt-mon-topic{display:none}}
`
