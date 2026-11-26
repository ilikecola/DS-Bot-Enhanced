import { createElement as h, useEffect, useRef, useState } from 'react'
import { virtualRange } from './virtual-range.js'

export function VirtualList({ items, rowHeight, maxHeight, renderItem, className = '' }) {
  const box = useRef(null)
  const [view, setView] = useState({ top: 0, height: maxHeight })
  useEffect(() => {
    const node = box.current
    if (!node) return undefined
    const measure = () => setView(current => ({ ...current, height: node.clientHeight || maxHeight }))
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(node)
    return () => observer?.disconnect()
  }, [maxHeight])
  const [first, last] = virtualRange(items.length, rowHeight, view.height, view.top)
  const rows = []
  for (let index = first; index < last; index++) {
    const item = items[index]
    rows.push(h('div', {
      key: item?.id ?? index,
      className: 'bt-virtual-row',
      style: { height: rowHeight, transform: `translateY(${index * rowHeight}px)` },
    }, renderItem(item, index)))
  }
  return h('div', {
    ref: box,
    className: `bt-virtual ${className}`.trim(),
    style: { height: Math.min(items.length * rowHeight, maxHeight) },
    onScroll: event => setView(current => ({ ...current, top: event.currentTarget.scrollTop })),
  }, h('div', { className: 'bt-virtual-inner', style: { height: items.length * rowHeight } }, rows))
}

export function virtualRows(items, renderItem, options) {
  if (items.length <= 40) return items.map(renderItem)
  return h(VirtualList, { items, renderItem, ...options })
}

export const VIRTUAL_CSS = `
.bt-virtual{position:relative;max-width:100%;overflow:auto;contain:strict;scrollbar-width:thin}
.bt-virtual-inner{position:relative;min-width:100%}
.bt-virtual-row{position:absolute;top:0;left:0;right:0;overflow:hidden}
.bt-virtual-row>.bt-set-row{box-sizing:border-box;height:100%}
`
