import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botRoomWork } from '../src/client/work-index.js'
import { virtualRange } from '../src/client/virtual-range.js'

test('Bot work subscriptions share one room index', () => {
  let roomReads = 0
  const rooms = {}
  for (let room = 0; room < 30; room++) {
    Object.defineProperty(rooms, `r${room}`, {
      enumerable: true,
      get() {
        roomReads += 1
        return Array.from({ length: 60 }, (_, bot) => ({ botId: `b${bot}`, tool: 'read' }))
      },
    })
  }
  for (let bot = 0; bot < 60; bot++) assert.equal(botRoomWork(rooms, `b${bot}`).length, 30)
  assert.equal(roomReads, 30)
})

test('virtual rows mount only the viewport and overscan', () => {
  assert.deepEqual(virtualRange(1000, 48, 480, 4800), [94, 116])
  assert.deepEqual(virtualRange(1000, 48, 480, 48_000), [994, 1000])
  assert.deepEqual(virtualRange(0, 48, 480, 0), [0, 0])
})
