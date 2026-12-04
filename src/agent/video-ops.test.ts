import test from 'node:test'
import assert from 'node:assert/strict'

import { editorsOf } from './op-editors.ts'
import { explainVideoRefusal, planVideoFills, VIDEO_OPS } from './video-ops.ts'

const image = (extra: Record<string, unknown> = {}) =>
  ({ type: 'IMAGE', imageHash: 'gif', scaleMode: 'FIT', ...extra }) as unknown as Paint
const solid = { type: 'SOLID', color: { r: 1, g: 1, b: 1 } } as unknown as Paint

test('video.place is a documented write with path, bytes and hash', () => {
  const op = VIDEO_OPS.find((entry) => entry.name === 'video.place')!
  assert.equal(op.mutates, true, 'behind Allow changes')
  assert.ok(op.agent && op.agent.length > 80, 'a write op carries its own skill text')
  for (const name of ['nodeId', 'path', 'bytes', 'hash', 'scaleMode', 'fills', 'width', 'height', 'parentId']) {
    assert.ok(op.params[name], `param ${name}`)
  }
  assert.equal(editorsOf('video.place'), undefined, 'no editor restriction guessed')
})

test('the GIF preview becomes a video and keeps what the picture carried', () => {
  const { fills, replaced } = planVideoFills([solid, image({ opacity: 0.8 })], 'v1', 'picture')
  assert.equal(replaced, 1)
  assert.equal(fills[0], solid, 'the background stays')
  assert.deepEqual(fills[1], { type: 'VIDEO', videoHash: 'v1', scaleMode: 'FIT', opacity: 0.8 })
})

test('an asked-for scale mode wins over the inherited one', () => {
  assert.equal((planVideoFills([image()], 'v', 'picture', 'CROP').fills[0] as VideoPaint).scaleMode, 'CROP')
})

test('the topmost picture is the one swapped — Figma lists fills bottom to top', () => {
  const { fills, replaced } = planVideoFills([image({ imageHash: 'under' }), image({ imageHash: 'over' })], 'v', 'picture')
  assert.equal(replaced, 1)
  assert.equal((fills[0] as ImagePaint).imageHash, 'under')
})

test('no picture to swap lays the video on top; `all` and `add` say what they mean', () => {
  assert.deepEqual(planVideoFills([solid], 'v', 'picture'), {
    fills: [solid, { type: 'VIDEO', videoHash: 'v', scaleMode: 'FILL' }],
    replaced: null,
  })
  assert.deepEqual(planVideoFills([solid, image()], 'v', 'all').fills, [{ type: 'VIDEO', videoHash: 'v', scaleMode: 'FILL' }])
  assert.equal(planVideoFills([solid, image()], 'v', 'add').fills.length, 3)
})

test('a plan refusal is named as one; anything else keeps Figma\'s words and the limits', () => {
  assert.match(explainVideoRefusal('Video upload requires a paid plan'), /this file's plan does not allow video.*paid team/)
  const other = explainVideoRefusal('Unsupported codec')
  assert.match(other, /Figma refused the video: "Unsupported codec"/)
  assert.match(other, /MP4, MOV or WebM up to 100 MB/)
})
