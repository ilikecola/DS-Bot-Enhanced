import { createElement as h } from 'react'
import { Button } from './dsh-primitives.js'

export function ActionButton({ variant = 'outline', ...props }) {
  return h(Button, { size: 'sm', variant, ...props })
}
