/*
 * Bridge — `video.place`'s half: a path becomes bytes, a file that is not a video is refused,
 * and an MP4's size comes out of its header so a new frame can be made at it.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

process.env.ALLCREW_CHANNEL_AGENT_SECRET = process.env.ALLCREW_CHANNEL_AGENT_SECRET || 'test-secret'

const { mp4Info, resolveVideoParams, sniffVideo, VIDEO_MAX_BYTES } = await import('./bridge.mjs')

const box = (type, ...parts) => {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length + 8, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}
const u32 = (...values) => {
  const out = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => out.writeUInt32BE(value, index * 4))
  return out
}

/** ftyp + moov { mvhd v0 (timescale 1000, 15700), trak { tkhd v0 1440×900 } } + mdat. */
function tinyMp4(width = 1440, height = 900) {
  const mvhd = box('mvhd', u32(0, 0, 0, 1000, 15700), Buffer.alloc(80))
  const tkhd = box('tkhd', u32(0, 0, 0, 1, 0, 15700), Buffer.alloc(8 + 8 + 36), u32(width * 65536, height * 65536))
  return Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')), box('moov', mvhd, box('trak', tkhd)), box('mdat', Buffer.alloc(16))])
}

const fakeFs = (files) => ({
  read: (file) => files[file],
  stat: (file) => {
    if (!(file in files)) throw new Error('ENOENT')
    const size = typeof files[file] === 'number' ? files[file] : files[file].length
    return { isFile: () => true, size }
  },
})

test('the file kind comes from the bytes, not the name', () => {
  assert.equal(sniffVideo(tinyMp4()), 'mp4')
  assert.equal(sniffVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])), 'webm')
  assert.equal(sniffVideo(Buffer.concat([u32(20), Buffer.from('ftypqt  ', 'latin1'), Buffer.alloc(8)])), 'mov')
  assert.equal(sniffVideo(Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----')), null)
})

test('an MP4 header gives the display size and the length', () => {
  assert.deepEqual(mp4Info(tinyMp4()), { width: 1440, height: 900, seconds: 15.7 })
  assert.deepEqual(mp4Info(tinyMp4(390, 844)).width, 390)
  assert.equal(mp4Info(Buffer.from('not a movie at all')), null)
})

test('a path becomes base64 bytes, and a new frame is sized from the file', () => {
  const movie = tinyMp4()
  const { params, file } = resolveVideoParams({ path: '/clips/a.mp4' }, fakeFs({ '/clips/a.mp4': movie }))
  assert.equal(params.path, undefined, 'the plugin never sees the path')
  assert.equal(params.bytes, movie.toString('base64'))
  assert.equal(params.width, 1440)
  assert.equal(params.height, 900)
  assert.deepEqual(file, { path: '/clips/a.mp4', kind: 'mp4', bytes: movie.length, width: 1440, height: 900, seconds: 15.7 })
})

test('painting an existing layer takes no size — the caller\'s own width wins anyway', () => {
  const files = fakeFs({ '/a.mp4': tinyMp4() })
  const onNode = resolveVideoParams({ path: '/a.mp4', nodeId: '1:2' }, files).params
  assert.equal(onNode.width, undefined)
  assert.equal(resolveVideoParams({ path: '/a.mp4', width: 720 }, files).params.width, 720)
})

test('refusals: relative, missing, too big, not a video, two sources', () => {
  const files = fakeFs({ '/big.mp4': VIDEO_MAX_BYTES + 1, '/key': Buffer.from('ssh-ed25519 AAAA… me@host, not a video') })
  assert.match(resolveVideoParams({ path: 'clip.mp4' }, files).error, /must be absolute/)
  assert.match(resolveVideoParams({ path: '/nope.mp4' }, files).error, /no file at \/nope\.mp4/)
  assert.match(resolveVideoParams({ path: '/big.mp4' }, files).error, /100 MB of video at most/)
  assert.match(resolveVideoParams({ path: '/key' }, files).error, /not an MP4, MOV or WebM/)
  assert.match(resolveVideoParams({ path: '/a', bytes: 'AAAA' }, files).error, /one of path or bytes/)
})

test('a hash, or no video param at all, passes straight through', () => {
  assert.deepEqual(resolveVideoParams({ hash: 'abc', nodeId: '1:2' }).params, { hash: 'abc', nodeId: '1:2' })
  assert.deepEqual(resolveVideoParams(undefined).params, {})
})

test('inline bytes are sniffed too, and give a size', () => {
  const { params, file } = resolveVideoParams({ bytes: tinyMp4(390, 844).toString('base64') })
  assert.equal(params.width, 390)
  assert.equal(file.path, undefined)
  assert.match(resolveVideoParams({ bytes: Buffer.from('hello world!').toString('base64') }).error, /not an MP4/)
})
