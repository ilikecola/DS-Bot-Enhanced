import { createElement as h, useEffect, useState } from 'react'
import { call } from './api.js'
import { t } from './i18n.js'
import { serialPoll } from './polling.js'

const number = value => new Intl.NumberFormat().format(Number.isFinite(value) ? value : 0)
const tokens = value => ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'].reduce((sum, key) => sum + (Number(value?.[key]) || 0), 0)
const percent = (part, whole) => whole > 0 ? `${Math.round(part / whole * 100)}%` : '—'
const duration = value => {
  if (!Number.isFinite(value)) return '—'
  if (value < 1000) return `${Math.round(value)}ms`
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`
  return `${(value / 60_000).toFixed(1)}m`
}
const rate = value => Number.isFinite(value) ? `${value.toFixed(1)} tok/s` : '—'
const avgTtft = stats => stats?.ttftSteps > 0 ? stats.ttftMs / stats.ttftSteps : null
const decodeRate = stats => stats?.decodeMs > 0 ? stats.decodeTokens / (stats.decodeMs / 1000) : null

function Stat({ label, value, note }) {
  return h('div', { className: 'bt-us-stat' },
    h('span', { className: 'bt-us-stat-label' }, label),
    h('span', { className: 'bt-us-stat-value' }, value),
    note ? h('span', { className: 'bt-us-stat-label' }, note) : null)
}

function TimingStats({ stats, tokenTotal, calls, cacheRead, input }) {
  return h('div', { className: 'bt-us-stats bt-perf-stats' },
    h(Stat, { label: t('Total tokens'), value: number(tokenTotal), note: calls !== undefined ? t('{count} calls', { count: number(calls) }) : undefined }),
    h(Stat, { label: t('Cache hit rate'), value: percent(cacheRead, (input ?? 0) + (cacheRead ?? 0)) }),
    h(Stat, { label: 'TTFT', value: duration(avgTtft(stats)), note: t('{count} steps', { count: number(stats?.ttftSteps) }) }),
    h(Stat, { label: t('Decode'), value: duration(stats?.decodeMs), note: rate(decodeRate(stats)) }),
    h(Stat, { label: t('Prefill (estimated)'), value: duration(stats?.prefillMs), note: t('Includes queue and harness time') }))
}

function Trend({ days }) {
  const values = days.slice(-14)
  const maximum = Math.max(1, ...values.map(day => tokens(day.tokens)))
  return h('div', { className: 'bt-perf-trend', 'aria-label': t('Token trend') }, values.map(day => h('div', { key: day.date, className: 'bt-perf-day', title: `${day.date}: ${number(tokens(day.tokens))}` },
    h('span', { style: { height: `${Math.max(2, tokens(day.tokens) / maximum * 100)}%` } }),
    h('small', null, day.date.slice(5)))))
}

function ApiTable({ vendors }) {
  return h('div', { className: 'bt-perf-table', role: 'table', 'aria-label': t('API usage') },
    h('div', { className: 'bt-perf-tr bt-perf-head', role: 'row' }, ['API / model', t('Calls'), t('Tokens'), t('Input'), t('Output'), t('Cache hit')].map((label, index) => h('span', { key: index, role: 'columnheader' }, label))),
    vendors.map(vendor => h('div', { className: 'bt-perf-tr', role: 'row', key: vendor.id },
      h('strong', null, vendor.alias || vendor.id),
      h('span', null, number(vendor.calls)),
      h('span', null, number(tokens(vendor))),
      h('span', null, number(vendor.input)),
      h('span', null, number(vendor.output)),
      h('span', null, percent(vendor.cacheRead, vendor.input + vendor.cacheRead)))))
}

function PerformanceTable({ rows, bots }) {
  return h('div', { className: 'bt-perf-table', role: 'table', 'aria-label': t('Performance by topic') },
    h('div', { className: 'bt-perf-tr bt-perf-head', role: 'row' }, [bots ? t('Bot') : t('Topic'), t('Sessions'), 'TTFT', t('Decode'), t('Prefill (estimated)'), t('Decode speed')].map((label, index) => h('span', { key: index, role: 'columnheader' }, label))),
    rows.map(row => h('div', { className: 'bt-perf-tr', role: 'row', key: `${row.topic ?? ''}:${row.slug ?? row.botId ?? row.name}` },
      h('strong', null, row.topicName ? `${row.topicName} / ${row.name}` : row.name),
      h('span', null, number(row.sessions)),
      h('span', null, duration(avgTtft(row))),
      h('span', null, duration(row.decodeMs)),
      h('span', null, duration(row.prefillMs)),
      h('span', null, rate(decodeRate(row))))))
}

function Overview({ vendor, overall, totals }) {
  return h('div', { className: 'bt-us-sheet' },
    h(TimingStats, { stats: overall, tokenTotal: tokens(totals), calls: totals?.calls, cacheRead: totals?.cacheRead, input: totals?.input }),
    vendor?.health ? h('div', { className: 'bt-us-card' },
      h('div', { className: 'bt-us-card-head' },
        h('h3', null, t('Harness health')),
        h('span', { className: 'bt-us-head-note' }, t('{errors} errors · {sessions} sessions', { errors: number(vendor.health.errors), sessions: number(totals?.sessions) }))),
      h('div', { className: 'bt-perf-health' },
        h('span', null, `${t('Generation speed')}: ${rate(vendor.health.genTokensPerSec)}`),
        h('span', null, `${t('Model time')}: ${duration(vendor.health.llmMs)}`),
        h('span', null, `${t('Tool time')}: ${duration(vendor.health.toolMs)}`))) : null,
    vendor?.byDay ? h('div', { className: 'bt-us-card' },
      h('div', { className: 'bt-us-card-head' }, h('h3', null, t('Token trend'))),
      h(Trend, { days: vendor.byDay })) : null)
}

export function PerformancePage() {
  const [tab, setTab] = useState('overview')
  const [performance, setPerformance] = useState(null)
  const [vendor, setVendor] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let stopped = false
    const controller = new AbortController()
    const load = async () => {
      try {
        const [metrics, usage] = await Promise.all([
          call('performance', {}, controller.signal),
          fetch('api/usage-vendor-stats', { credentials: 'same-origin', signal: controller.signal }).then(response => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          }),
        ])
        if (stopped) return
        setPerformance(metrics)
        setVendor(usage)
        setError('')
      } catch (failure) {
        if (!stopped) setError(failure?.message ?? String(failure))
      }
    }
    const poll = serialPoll(load, 20_000)
    poll.start()
    return () => { stopped = true; controller.abort(); poll.stop() }
  }, [])

  const overall = performance?.overall
  const totals = vendor?.totals
  const vendors = vendor?.vendors ?? []
  const stats = h(TimingStats, { stats: overall, tokenTotal: tokens(totals), calls: totals?.calls, cacheRead: totals?.cacheRead, input: totals?.input })
  return h('div', { className: 'bt-us bt-performance' },
    h('div', { className: 'bt-us-top' },
      h('div', { className: 'bt-us-tabs', role: 'group', 'aria-label': t('Performance views') },
        [['overview', 'Overview'], ['api', 'API'], ['topics', 'Topics'], ['bots', 'Bots']].map(([id, label]) => h('button', { key: id, type: 'button', 'aria-pressed': tab === id, onClick: () => setTab(id) }, t(label)))),
      error ? h('span', { className: 'bt-error', role: 'alert' }, error) : null),
    tab === 'overview' ? h(Overview, { vendor, overall, totals }) : null,
    tab === 'api' ? h('div', { className: 'bt-us-sheet' }, stats,
      vendors.length ? h(ApiTable, { vendors }) : h('div', { className: 'bt-us-empty' }, t('No API usage yet'))) : null,
    tab === 'topics' ? h('div', { className: 'bt-us-sheet' }, stats,
      performance?.topics?.length ? h(PerformanceTable, { rows: performance.topics, bots: false }) : h('div', { className: 'bt-us-empty' }, t('No topic metrics yet'))) : null,
    tab === 'bots' ? h('div', { className: 'bt-us-sheet' }, stats,
      performance?.bots?.length ? h(PerformanceTable, { rows: performance.bots, bots: true }) : h('div', { className: 'bt-us-empty' }, t('No Bot metrics yet'))) : null)
}

export const PERFORMANCE_CSS = `
.bt-performance{gap:16px}
.bt-perf-stats{grid-template-columns:repeat(5,minmax(0,1fr))}
.bt-perf-health{display:flex;flex-wrap:wrap;gap:8px 20px;font-size:12px;color:var(--bt-ink-2)}
.bt-perf-trend{display:flex;align-items:flex-end;gap:6px;height:140px;padding-top:12px}
.bt-perf-day{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;min-width:0;height:100%}
.bt-perf-day>span{display:block;width:70%;min-height:2px;border-radius:6px 6px 0 0;background:var(--bt-accent)}
.bt-perf-day>small{font-size:10px;color:var(--bt-ink-3);white-space:nowrap}
.bt-perf-table{display:flex;flex-direction:column;border:1px solid var(--bt-line);border-radius:12px;overflow-x:auto;background:var(--bt-card)}
.bt-perf-tr{display:grid;grid-template-columns:minmax(140px,1.5fr) repeat(5,minmax(82px,1fr));align-items:center;gap:8px;min-width:660px;padding:10px 12px;border-top:1px solid var(--bt-line);font-size:12px;line-height:16px;font-variant-numeric:tabular-nums}
.bt-perf-tr:first-child{border-top:0}
.bt-perf-tr>span:nth-child(n+2){text-align:right}
.bt-perf-head{color:var(--bt-ink-3);font-size:11px}
@media(max-width:900px){.bt-perf-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
`
