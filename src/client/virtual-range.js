export function virtualRange(total, rowHeight, viewport, scrollTop, overscan = 6) {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const last = Math.min(total, Math.ceil((scrollTop + viewport) / rowHeight) + overscan)
  return [first, Math.max(first, last)]
}
