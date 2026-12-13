/**
 * The transport, end to end, against a real bridge process and a fake plugin window.
 *
 * `bridge.test.mjs` covers the REST fallback's pure helpers and nothing else: there was no test
 * for `dispatch`, `flush`, `failPending`, `resolveTarget`, `checkParams`, the reaper, reconnect,
 * the poll lifecycle, or any of the failure paths — i.e. no test for the mechanism the whole
 * channel is. Unit-testing those in isolation would mean re-implementing the poll handshake in
 * the test, which is the part most likely to be wrong, so this drives the actual server over
 * loopback with a stand-in for the plugin's UI iframe.
 *
 * The fake plugin is deliberately small and honest about what it is: it handshakes, long-polls,
 * and answers from a routing table the test supplies. Anything it does differently from
 * `ui.html` is a bug in this file, not a difference the bridge can see.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SECRET = 'testsecret0123456789abcdef012345'

/** A port nothing is listening on, taken and released so the bridge can bind it. */
async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/* ------------------------------------------------------------------ bridge */

let PORT = 0
let child = null
const base = () => `http://127.0.0.1:${PORT}`

async function api(method, route, body, { secret = SECRET } = {}) {
  const res = await fetch(base() + route, {
    method,
    headers: { 'content-type': 'application/json', ...(secret ? { 'x-allcrew-channel-secret': secret } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  let parsed = null
  try { parsed = await res.json() } catch { /* a 204 or a broken body — the status is the answer */ }
  return { status: res.status, body: parsed, headers: res.headers }
}

async function upgradeStatus(route, origin) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(PORT, '127.0.0.1')
    let reply = ''
    socket.on('connect', () => {
      socket.write(
        `GET ${route} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\n` +
        'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        (origin ? `Origin: ${origin}\r\n` : '') +
        '\r\n'
      )
    })
    socket.on('data', (chunk) => { reply += chunk.toString('utf8') })
    socket.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(reply)?.[1] || 0)))
    socket.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(reply)?.[1] || 0)))
    socket.on('error', reject)
  })
}

test.before(async () => {
  PORT = await freePort()
  child = spawn(process.execPath, [path.join(HERE, 'bridge.mjs'), '--pair'], {
    env: {
      ...process.env,
      ALLCREW_CHANNEL_AGENT_PORT: String(PORT),
      ALLCREW_CHANNEL_AGENT_SECRET: SECRET,
      ALLCREW_CHANNEL_AGENT_HOST: '127.0.0.1',
      // Short enough that the timeout test does not hold the suite for three minutes, long
      // enough that a normal call is never near it.
      ALLCREW_CHANNEL_AGENT_CALL_TIMEOUT_MS: '5000',
      ALLCREW_CHANNEL_AGENT_FILES: path.join(HERE, '..', '.transport-test-files'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.resume()
  child.stderr.resume()
  // Poll /health rather than sleep: the bind is fast but not instant, and a fixed wait is either
  // flaky or slow.
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const res = await fetch(base() + '/health')
      if (res.ok) return
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('bridge did not come up')
})

test.after(() => {
  if (child) child.kill('SIGKILL')
})

/* ------------------------------------------------------------ fake plugin */

/**
 * A stand-in for the plugin's UI iframe: handshake, then long-poll and answer.
 *
 * `handle(request)` returns `{ ok, result }` or `{ ok: false, error, code }` — the same body the
 * sandbox posts back — or `null` to answer nothing at all, which is how the timeout path is
 * exercised without killing the connection.
 */
function fakePlugin({ file = 'Test File', ops = [], gates = { read: true, write: true }, handle }) {
  const plugin = { session: null, handle: null, stopped: false, seen: [], cancels: [] }

  plugin.connect = async () => {
    const hello = await api('POST', '/plugin/hello', {
      clientId: 'c' + Math.random().toString(36).slice(2, 10),
      ops,
      gates,
      file,
      fileKey: null,
    })
    assert.equal(hello.status, 200, `hello failed: ${JSON.stringify(hello.body)}`)
    plugin.session = hello.body.session
    plugin.handle = hello.body.handle
    plugin.loop = (async () => {
      while (!plugin.stopped) {
        let poll
        try {
          poll = await api('GET', `/plugin/poll?session=${encodeURIComponent(plugin.session)}`)
        } catch { return }
        if (plugin.stopped) return
        if (poll.status === 409) return // the bridge forgot us; a real iframe re-handshakes
        for (const cancel of poll.body?.cancels || []) plugin.cancels.push(cancel)
        for (const request of poll.body?.requests || []) {
          plugin.seen.push(request)
          const answer = await handle(request)
          if (answer === null) continue // deliberately silent — the caller should time out
          await api('POST', '/plugin/result', { session: plugin.session, id: request.id, ...answer })
        }
      }
    })()
    return plugin
  }

  plugin.stop = async () => {
    plugin.stopped = true
    // How a closing window says goodbye: both gates off is the bridge's disconnect signal.
    await api('POST', '/plugin/gates', { session: plugin.session, read: false, write: false }).catch(() => {})
  }

  return plugin
}

const ECHO_OPS = [
  { name: 'document.info', summary: 'file facts', mutates: false, params: {} },
  {
    name: 'node.get',
    summary: 'one node',
    mutates: false,
    params: { nodeId: { type: 'string', description: 'id', required: true } },
  },
  { name: 'node.bind', summary: 'bind', mutates: true, agent: 'binds fields to variables', params: {} },
]

/* ------------------------------------------------------------------- tests */

test('no plugin connected is a named refusal, not a hang', async () => {
  const answer = await api('POST', '/call', { op: 'document.info' })
  assert.equal(answer.status, 503)
  assert.equal(answer.body.code, 'no_plugin')
  // Retryable: a human opens the plugin and the identical call works.
  assert.equal(answer.body.retryable, true)
})

test('a bad secret is 401 with a code, and no route leaks past it', async () => {
  const answer = await api('POST', '/call', { op: 'document.info' }, { secret: 'wrong' })
  assert.equal(answer.status, 401)
  assert.equal(answer.body.code, 'unauthorized')

  const missing = await api('GET', '/nope')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'no_route')
})

test('/pair is readable by Figma’s null-origin iframe, never by an ordinary web origin', async () => {
  const preflight = await fetch(base() + '/pair', {
    method: 'OPTIONS',
    headers: {
      origin: 'null',
      'access-control-request-method': 'POST',
      'access-control-request-private-network': 'true',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'null')
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true')

  const hostile = await fetch(base() + '/pair', {
    method: 'POST',
    headers: { origin: 'https://example.com' },
  })
  assert.equal(hostile.status, 403)
  assert.equal(hostile.headers.get('access-control-allow-origin'), null)

  const pair = await fetch(base() + '/pair', { method: 'POST', headers: { origin: 'null' } })
  assert.equal(pair.status, 200)
  assert.equal(pair.headers.get('access-control-allow-origin'), 'null')
  assert.equal((await pair.json()).secret, SECRET)

  const health = await fetch(base() + '/health')
  assert.equal(health.headers.get('access-control-allow-origin'), '*')
})

test('the live browser client serves the real UI and round-trips commands and sandbox events', async () => {
  const clientId = 'mirror-test-client'
  const hello = await api('POST', '/mirror/plugin/hello', {
    clientId,
    file: 'Live Design',
    // Deliberately no external-agent gates: the explicit mirror opt-in is its own authority.
    source: '<html><head></head><body><main id="real-ui">real plugin UI</main></body></html>',
    snapshot: [{ type: 'EXPORT_OPTIONS', options: { target: 'django' } }],
  })
  assert.equal(hello.status, 200)
  assert.equal(hello.body.handle, 'live-design')
  assert.equal(hello.body.watched, false)

  const idleStarted = Date.now()
  const idle = await api('GET', `/mirror/plugin/poll?clientId=${clientId}&idle=1`)
  assert.equal(idle.body.watched, false)
  assert.ok(Date.now() - idleStarted < 2000, 'an unwatched mirror poll must not park a connection')

  const page = await fetch(base() + '/ui?target=live-design')
  const html = await page.text()
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
  assert.match(html, /__ALLCREW_BROWSER_MIRROR__/)
  assert.match(html, /real plugin UI/)

  const initialPromise = api('GET', '/mirror/events?target=live-design&viewerId=viewer-a&cursor=0')
  await new Promise((resolve) => setTimeout(resolve, 20))
  const watched = await api('GET', `/mirror/plugin/poll?clientId=${clientId}&idle=1`)
  assert.equal(watched.body.watched, true)
  await api('POST', '/mirror/plugin/hello', {
    clientId,
    file: 'Live Design',
    source: '<html><head></head><body><main id=\"real-ui\">real plugin UI</main></body></html>',
    snapshot: [{ type: 'EXPORT_OPTIONS', options: { target: 'django' } }],
  })
  const initial = await initialPromise
  assert.equal(initial.status, 200)
  assert.equal(initial.body.events[0].message.type, 'EXPORT_OPTIONS')
  const cursor = initial.body.cursor
  const generation = initial.body.generation

  const command = await api('POST', '/mirror/command', {
    target: 'live-design',
    viewerId: 'viewer-a',
    message: { type: 'SCAN', scope: { mode: 'page' } },
  })
  assert.equal(command.status, 202)

  const polled = await api('GET', `/mirror/plugin/poll?clientId=${clientId}`)
  assert.equal(polled.status, 200)
  assert.deepEqual(polled.body.commands[0].message, { type: 'SCAN', scope: { mode: 'page' } })

  const event = await api('POST', '/mirror/plugin/event', {
    clientId,
    message: { type: 'SCAN_RESULT', summary: { nodes: 12 } },
  })
  assert.equal(event.status, 200)
  const live = await api(
    'GET',
    `/mirror/events?target=live-design&viewerId=viewer-a&cursor=${cursor}&generation=${generation}`
  )
  assert.deepEqual(live.body.events.map((entry) => entry.message.type), ['SCAN_RESULT'])

  const secondController = await api('POST', '/mirror/command', {
    target: 'live-design',
    viewerId: 'viewer-b',
    message: { type: 'SCAN', scope: { mode: 'selection' } },
  })
  assert.equal(secondController.status, 409)
  assert.match(secondController.body.error, /another browser tab/)

  const bye = await api('POST', '/mirror/plugin/bye', { clientId })
  assert.equal(bye.status, 200)

  const rehello = await api('POST', '/mirror/plugin/hello', {
    clientId,
    file: 'Live Design',
    source: '<html><head></head><body>reconnected</body></html>',
    snapshot: [{ type: 'RECONNECTED' }],
  })
  assert.equal(rehello.status, 200)
  assert.equal(rehello.body.watched, false)
  const replayPromise = api(
    'GET',
    `/mirror/events?target=live-design&viewerId=viewer-a&cursor=999&generation=${generation}`
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  const rewatched = await api('GET', `/mirror/plugin/poll?clientId=${clientId}&idle=1`)
  assert.equal(rewatched.body.watched, true)
  await api('POST', '/mirror/plugin/hello', {
    clientId,
    file: 'Live Design',
    source: '<html><head></head><body>reconnected</body></html>',
    snapshot: [{ type: 'RECONNECTED' }],
  })
  const replay = await replayPromise
  assert.deepEqual(replay.body.events.map((entry) => entry.message.type), ['RECONNECTED'])
  assert.notEqual(replay.body.generation, generation)
  await api('POST', '/mirror/plugin/bye', { clientId })
})

test('WebSocket transport delivers and returns a plugin call without waiting for an HTTP poll', async () => {
  const clientId = 'ws-' + Math.random().toString(36).slice(2)
  const hello = await api('POST', '/plugin/hello', {
    clientId,
    ops: ECHO_OPS,
    gates: { read: true, write: true },
    file: 'Socket File',
  })
  assert.equal(hello.status, 200)
  assert.equal(hello.body.ws, '/plugin/ws')
  const socket = new WebSocket(
    `ws://127.0.0.1:${PORT}${hello.body.ws}?session=${encodeURIComponent(hello.body.session)}&secret=${encodeURIComponent(SECRET)}`
  )
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    for (const request of message.requests || []) {
      socket.send(JSON.stringify({
        type: 'result',
        body: { id: request.id, ok: true, result: { transport: 'websocket', op: request.op } },
      }))
    }
  })
  const started = Date.now()
  const answer = await api('POST', '/call', { op: 'document.info', target: hello.body.handle })
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.body.result, { transport: 'websocket', op: 'document.info' })
  assert.ok(Date.now() - started < 1000, 'socket call should not wait for a poll interval')
  const status = await api('GET', '/status')
  const row = status.body.files.find((file) => file.handle === hello.body.handle)
  assert.equal(row.transport, 'websocket')
  socket.close()
  await api('POST', '/plugin/gates', { session: hello.body.session, read: false, write: false })
})

test('WebSocket upgrade rejects bad secrets, unknown sessions and real web origins', async () => {
  const hello = await api('POST', '/plugin/hello', {
    clientId: 'ws-auth-' + Math.random().toString(36).slice(2),
    ops: ECHO_OPS,
    gates: { read: true, write: false },
    file: 'Socket Auth',
  })
  const session = encodeURIComponent(hello.body.session)
  assert.equal(await upgradeStatus(`/plugin/ws?session=${session}&secret=wrong`), 401)
  assert.equal(await upgradeStatus(`/plugin/ws?session=missing&secret=${encodeURIComponent(SECRET)}`), 409)
  assert.equal(
    await upgradeStatus(`/plugin/ws?session=${session}&secret=${encodeURIComponent(SECRET)}`, 'https://example.com'),
    403
  )
  await api('POST', '/plugin/gates', { session: hello.body.session, read: false, write: false })
})

test('a call reaches the plugin and the answer comes back named by file', async () => {
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async (request) => ({ ok: true, result: { echoed: request.op, params: request.params } }),
  }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, true)
    assert.equal(answer.body.result.echoed, 'document.info')
    // Which document answered is part of the answer.
    assert.equal(answer.body.handle, plugin.handle)
    assert.equal(answer.body.file, 'Test File')
  } finally {
    await plugin.stop()
  }
})

test('maxBytes on /call cuts a big answer, marks it truncated, and /more reads the rest', async () => {
  const variables = Array.from({ length: 300 }, (_, i) => ({ name: `color/${i}`, value: '#FFFFFF' }))
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async () => ({ ok: true, result: { variables, code: 'x'.repeat(20_000) } }),
  }).connect()
  try {
    const whole = await api('POST', '/call', { op: 'document.info' })
    assert.equal(whole.body.result.variables.length, 300, 'no maxBytes: the whole answer, as scripts expect')
    assert.equal(whole.body.truncated, undefined)

    const res = await fetch(base() + '/call', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-allcrew-channel-secret': SECRET },
      body: JSON.stringify({ op: 'document.info', maxBytes: 6000 }),
    })
    const text = await res.text()
    assert.ok(Buffer.byteLength(text) <= 6000, `reply is ${Buffer.byteLength(text)} bytes`)
    const cut = JSON.parse(text)
    assert.equal(cut.ok, true)
    assert.equal(cut.handle, plugin.handle, 'the envelope survives the cut')
    const list = cut.truncated.cuts.find((c) => c.path === 'result.variables')
    const code = cut.truncated.cuts.find((c) => c.path === 'result.code')
    assert.equal(list.total, 300)
    assert.match(cut.truncated.next, /POST \/more/)

    const names = cut.result.variables.map((v) => v.name)
    let offset = list.nextOffset
    for (let guard = 0; guard < 100 && offset !== undefined; guard++) {
      const page = await api('POST', '/more', { moreId: cut.truncated.moreId, path: list.path, offset })
      assert.equal(page.status, 200)
      names.push(...page.body.items.map((v) => v.name))
      offset = page.body.nextOffset
    }
    assert.deepEqual(names, variables.map((v) => v.name), 'every item once, in order')

    const rest = await api('POST', '/more', { moreId: cut.truncated.moreId, path: code.path, byteOffset: code.nextByteOffset })
    assert.equal(rest.body.byteOffset, code.nextByteOffset)
    assert.ok(rest.body.text.length > 0)

    const batch = await api('POST', '/calls', { calls: [{ op: 'document.info' }, { op: 'document.info' }], maxBytes: 8000 })
    assert.equal(batch.body.batch, true)
    assert.ok(batch.body.truncated.cuts.length > 0, 'a batch is budgeted as one answer')

    const expired = await api('POST', '/more', { cursor: 'nope', path: 'result.variables' })
    assert.equal(expired.status, 404)
  } finally {
    await plugin.stop()
  }
})

test("the plugin's own refusal code survives the trip instead of being guessed from the text", async () => {
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async () => ({
      ok: false,
      error: 'reads are off — enable "Allow reads" in the plugin',
      code: 'gate_closed',
      retryable: true,
    }),
  }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.status, 400)
    assert.equal(answer.body.code, 'gate_closed')
    assert.equal(answer.body.retryable, true)
    // Only the sandbox knows this; re-deriving it here from the prose is the guessing the code
    // exists to remove.
    assert.match(answer.body.error, /Allow reads/)
  } finally {
    await plugin.stop()
  }
})

test('a refusal with no code at all is still classified rather than left blank', async () => {
  // An older plugin build sends prose and nothing else. The answer must still be actionable.
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async () => ({ ok: false, error: 'something went wrong inside Figma' }),
  }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.body.code, 'figma_threw')
    assert.equal(answer.body.retryable, true)
  } finally {
    await plugin.stop()
  }
})

test('a bad param is caught at the bridge, before the plugin is woken', async () => {
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async () => ({ ok: true, result: 'should never run' }),
  }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'node.get', params: { node: '1:2' } })
    assert.equal(answer.status, 400)
    assert.equal(answer.body.code, 'param_invalid')
    assert.ok(Array.isArray(answer.body.problems) && answer.body.problems.length > 0)
    // The point of checking here: a misspelled param used to reach an op that answered
    // "ok, 0 changed" having done nothing.
    assert.deepEqual(plugin.seen, [])
  } finally {
    await plugin.stop()
  }
})

test('a missing op is a 400 with a code, not a silent relay', async () => {
  const answer = await api('POST', '/call', {})
  assert.equal(answer.status, 400)
  assert.equal(answer.body.code, 'bad_request')
  assert.equal(answer.body.retryable, false)
})

/* ------------------------------------------------------------------ batch */

test('a batch runs in order, in ONE round trip, and stops at the first failure', async () => {
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async (request) =>
      request.params?.boom
        ? { ok: false, error: 'refused', code: 'figma_threw' }
        : { ok: true, result: { step: request.params?.step } },
  }).connect()
  try {
    const answer = await api('POST', '/calls', {
      calls: [
        { op: 'document.info', params: { step: 1 } },
        { op: 'document.info', params: { step: 2, boom: true } },
        { op: 'document.info', params: { step: 3 } },
      ],
    })
    assert.equal(answer.status, 200, 'the batch RAN — 200 is about the batch, not its contents')
    assert.equal(answer.body.ok, false)
    assert.equal(answer.body.batch, true)
    assert.equal(answer.body.ran, 2)
    assert.equal(answer.body.of, 3)
    assert.equal(answer.body.failedAt, 1)
    // Order is a guarantee, not an accident: the sandbox does not serialize requests, so a
    // parallel batch would interleave and mis-attribute the state the ops share.
    assert.deepEqual(plugin.seen.map((r) => r.params.step), [1, 2])
    // Step three never ran — a batch that keeps writing after a refusal leaves a half-built
    // screen nobody asked for.
    assert.equal(answer.body.results.length, 2)
  } finally {
    await plugin.stop()
  }
})

test('continueOnError runs the whole batch and still reports where it broke', async () => {
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async (request) =>
      request.params?.boom ? { ok: false, error: 'refused', code: 'figma_threw' } : { ok: true, result: 'fine' },
  }).connect()
  try {
    const answer = await api('POST', '/calls', {
      continueOnError: true,
      calls: [
        { op: 'document.info', params: { step: 1 } },
        { op: 'document.info', params: { step: 2, boom: true } },
        { op: 'document.info', params: { step: 3 } },
      ],
    })
    assert.equal(answer.body.ran, 3)
    assert.equal(answer.body.ok, false)
    assert.equal(answer.body.failedAt, 1)
    assert.deepEqual(answer.body.results.map((r) => r.ok), [true, false, true])
  } finally {
    await plugin.stop()
  }
})

test('a batch names the file once, and every call inherits it', async () => {
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    handle: async () => ({ ok: true, result: 'fine' }),
  }).connect()
  try {
    const answer = await api('POST', '/calls', {
      target: plugin.handle,
      calls: [{ op: 'document.info' }, { op: 'document.info' }],
    })
    assert.equal(answer.body.ok, true)
    assert.equal(answer.body.ran, 2)
    for (const result of answer.body.results) assert.equal(result.handle, plugin.handle)
  } finally {
    await plugin.stop()
  }
})

test('an empty or oversized batch is refused before anything runs', async () => {
  const empty = await api('POST', '/calls', { calls: [] })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'bad_request')

  const missing = await api('POST', '/calls', {})
  assert.equal(missing.body.code, 'bad_request')

  const huge = await api('POST', '/calls', { calls: Array.from({ length: 33 }, () => ({ op: 'document.info' })) })
  assert.equal(huge.status, 400)
  assert.equal(huge.body.code, 'bad_request')
  assert.match(huge.body.error, /over the limit/)
})

/* ------------------------------------------------------------ the roster */

test('two files connected and no target named is a refusal carrying the roster', async () => {
  const one = await fakePlugin({ file: 'Alpha', ops: ECHO_OPS, handle: async () => ({ ok: true, result: 1 }) }).connect()
  const two = await fakePlugin({ file: 'Beta', ops: ECHO_OPS, handle: async () => ({ ok: true, result: 2 }) }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.status, 409)
    assert.equal(answer.body.code, 'ambiguous_target')
    // Refusing without the roster would make the caller guess. Never routed by guess: that is
    // the whole safety property.
    assert.equal(answer.body.files.length, 2)
    assert.deepEqual(answer.body.files.map((f) => f.file).sort(), ['Alpha', 'Beta'])

    // Named, it lands on exactly that file.
    const named = await api('POST', '/call', { op: 'document.info', target: two.handle })
    assert.equal(named.body.result, 2)
  } finally {
    await one.stop()
    await two.stop()
  }
})

test('a broadcast write is refused; a broadcast read answers per file', async () => {
  const one = await fakePlugin({ file: 'Alpha', ops: ECHO_OPS, handle: async () => ({ ok: true, result: 'a' }) }).connect()
  const two = await fakePlugin({ file: 'Beta', ops: ECHO_OPS, handle: async () => ({ ok: true, result: 'b' }) }).connect()
  try {
    const write = await api('POST', '/call', { op: 'node.bind', target: '*' })
    assert.equal(write.status, 400)
    assert.equal(write.body.code, 'broadcast_write_refused')

    const read = await api('POST', '/call', { op: 'document.info', target: '*' })
    assert.equal(read.body.broadcast, true)
    assert.equal(read.body.count, 2)
    assert.deepEqual(read.body.results.map((r) => r.result).sort(), ['a', 'b'])
  } finally {
    await one.stop()
    await two.stop()
  }
})

/* ------------------------------------------------- disappearing mid-call */

test('a window that closes mid-call fails that call as disconnected, not as a timeout', async () => {
  let arrived = null
  const plugin = await fakePlugin({
    ops: ECHO_OPS,
    // Never answers: the call is in flight when the window goes away.
    handle: async (request) => { arrived = request; return null },
  }).connect()

  const call = api('POST', '/call', { op: 'document.info' })
  for (let attempt = 0; attempt < 100 && !arrived; attempt++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(arrived, 'the request never reached the plugin')

  await plugin.stop()
  const answer = await call
  assert.equal(answer.status, 400)
  // `listener_off` rather than `timeout`: the caller learns the window went away in the same
  // moment it happened, instead of waiting out the full ceiling for a lie about no answer.
  assert.equal(answer.body.code, 'listener_off')
  assert.equal(answer.body.retryable, true)
})

test('a plugin that answers nothing at all times out with the timeout code', async () => {
  const plugin = await fakePlugin({ ops: ECHO_OPS, handle: async () => null }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.status, 400)
    assert.equal(answer.body.code, 'timeout')
    assert.equal(answer.body.retryable, true)
    // The message names the knob, because raising it is sometimes the right move.
    assert.match(answer.body.error, /ALLCREW_CHANNEL_AGENT_CALL_TIMEOUT_MS|bridge ceiling/)
  } finally {
    await plugin.stop()
  }
})

/** Polls `check` until it holds or ~2 s pass — for effects that land on the plugin's next poll. */
async function eventually(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return check()
}

test('a request reaches the plugin carrying how long the bridge will still wait for it', async () => {
  const plugin = await fakePlugin({ ops: ECHO_OPS, handle: async () => ({ ok: true, result: null }) }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.status, 200)
    const [request] = plugin.seen
    // The sandbox sets its own deadline from this; the bridge's ceiling here is 5 s.
    assert.equal(typeof request.budgetMs, 'number')
    assert.ok(request.budgetMs > 0 && request.budgetMs <= 5000, `budgetMs ${request.budgetMs}`)
  } finally {
    await plugin.stop()
  }
})

test('a call the bridge stops waiting for is withdrawn from the plugin, not left running', async () => {
  const plugin = await fakePlugin({ ops: ECHO_OPS, handle: async () => null }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'document.info' })
    assert.equal(answer.body.code, 'timeout')
    const [request] = plugin.seen
    assert.ok(await eventually(() => plugin.cancels.some((cancel) => cancel.id === request.id)), 'no cancel reached the plugin')
    assert.match(plugin.cancels.find((cancel) => cancel.id === request.id).reason, /stopped waiting/)
  } finally {
    await plugin.stop()
  }
})

test('a caller that hangs up mid-call has that call withdrawn from the plugin', async () => {
  let arrived = null
  const plugin = await fakePlugin({ ops: ECHO_OPS, handle: async (request) => { arrived = request; return null } }).connect()
  try {
    const controller = new AbortController()
    const call = fetch(base() + '/call', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-allcrew-channel-secret': SECRET },
      body: JSON.stringify({ op: 'document.info' }),
      signal: controller.signal,
    }).catch((error) => error)
    assert.ok(await eventually(() => arrived !== null), 'the request never reached the plugin')
    controller.abort()
    await call
    // Well inside the 5 s ceiling: the withdrawal follows the hang-up, not the timeout.
    assert.ok(await eventually(() => plugin.cancels.some((cancel) => cancel.id === arrived.id)), 'no cancel reached the plugin')
    assert.match(plugin.cancels.find((cancel) => cancel.id === arrived.id).reason, /caller went away/)
  } finally {
    await plugin.stop()
  }
})

test('the roster and the ops manifest are what the plugin published', async () => {
  const plugin = await fakePlugin({ ops: ECHO_OPS, handle: async () => ({ ok: true, result: null }) }).connect()
  try {
    const status = await api('GET', '/status')
    assert.equal(status.body.online, true)
    assert.equal(status.body.files.length, 1)
    assert.deepEqual(status.body.files[0].gates, { read: true, write: true })

    const ops = await api('GET', '/ops')
    assert.equal(ops.body.policy.id, 'allcrew.fidelity-first')
    const names = ops.body.files[0].ops.map((op) => op.name)
    // The plugin's own ops, in the order it published them...
    assert.deepEqual(names.slice(0, 3), ['document.info', 'node.get', 'node.bind'])
    // ...followed by the ops the BRIDGE owns. Comments are the only class the plugin cannot run
    // at all — the Plugin API has no comment surface — so the bridge publishes them itself, and
    // a client that could not see them in the manifest would never learn they exist.
    assert.ok(names.includes('comments.list'), 'the bridge publishes its own ops too')
    assert.equal(ops.body.files[0].ops.find((op) => op.name === 'comments.list').source, 'rest')
    // `mutates` has to survive: it is what the MCP front marks a tool with, and what the
    // broadcast refusal is decided on.
    assert.equal(ops.body.files[0].ops.find((op) => op.name === 'node.bind').mutates, true)
  } finally {
    await plugin.stop()
  }
})

test('DOM import → alias → edit → screenshot renders the created layer once in the same file', async () => {
  const plugin = await fakePlugin({
    handle: async ({ op, params }) => {
      if (op === 'node.screenshot') return {ok:true,result:{node:{id:params.nodeId},scale:params.scale}}
      if (params.command === 'NODE_SET') return {ok:true,result:{edited: params.params.nodes[0].node}}
      const root = params.params.nodes[0]
      return {ok:true,result:{replies:[{type:'NODES_CREATED',nodes:[{id:'8:71',name:root.props.name}]}]}}
    },
  }).connect()
  try {
    const params = { snapshot: {root:{kind:'frame',props:{name:'Source',width:320,height:90}}}, x:600 }
    const response = await api('POST','/calls',{
      target:plugin.handle, calls:[
        {op:'node.importDom',as:'tile',params},
        {op:'plugin.call',params:{command:'NODE_SET',params:{nodes:[{node:'$tile',props:{name:'Edited'}}]}}},
      ],returnScreenshot:{nodeId:'$tile',scale:0.5},
    })
    assert.equal(response.body.results[1].result.edited,'8:71')
    assert.equal(response.body.screenshot.node.id,'8:71')
    assert.equal(response.body.screenshot.scale,0.5)
    assert.equal(plugin.seen[0].params.params.nodes[0].props.x,600)
    assert.equal(plugin.seen.length,3)
    const single = await api('POST','/call',{op:'node.importDom',params,returnScreenshot:true})
    assert.equal(single.body.screenshot.node.id,'8:71')
    const dry = await api('POST','/call',{op:'node.importDom',params:{...params,dryRun:true},returnScreenshot:true})
    assert.equal(dry.body.result.dryRun,true)
    assert.equal(dry.body.screenshot,undefined)
    assert.equal(plugin.seen.length,6)
  } finally { await plugin.stop() }
})

test('invalid DOM inputs and preview options fail before writes; capture failure preserves successful write', async () => {
  const plugin = await fakePlugin({
    handle: async ({op}) => op==='node.screenshot'
      ? {ok:false,error:'render refused',code:'figma_threw'}
      : {ok:true,result:{replies:[{type:'NODES_CREATED',nodes:[{id:'7:1'}]}]}},
  }).connect()
  try {
    const request = {op:'node.importDom',params:{snapshot:{root:{kind:'frame',props:{name:'Test'}}}}}
    for (const body of [{...request,target:'*'}, {...request,returnScreenshot:{scale:10}},
      {...request,params:{snapshot:{root:{kind:'frame',props:{parent:'99:1'}}}}}]) {
      assert.equal((await api('POST','/call',body)).body.ok,false)
    }
    assert.equal(plugin.seen.length,0)
    const result = await api('POST','/call',{...request,returnScreenshot:true})
    assert.equal(result.body.ok,true)
    assert.equal(result.body.result.id,'7:1')
    assert.match(result.body.screenshot.error,/render refused/)
  } finally { await plugin.stop() }
})

/* ------------------------------------------------------------- node.transfer */

const SPEC_OP = { name: 'node.spec', summary: 'read', mutates: false, params: { nodes: { type: 'string[]', required: true, description: 'ids' }, depth: { type: 'number', description: 'd' }, budgetBytes: { type: 'number', description: 'b' } } }
const BUILD_OP = { name: 'node.build', summary: 'build', mutates: true, agent: 'builds from specs', params: { nodes: { type: 'json', required: true, description: 'n' }, images: { type: 'json', description: 'i' }, parent: { type: 'string', description: 'p' }, ignore: { type: 'string[]', description: 'g' }, dryRun: { type: 'boolean', description: 'd' } } }

test('node.transfer reads in one file, builds in the other, and reports both halves per layer', async () => {
  const source = await fakePlugin({
    file: 'Source File',
    ops: [SPEC_OP],
    handle: async (request) => ({
      ok: true,
      result: {
        nodes: [
          { source: '1:1', name: 'Card', type: 'FRAME', ok: true, spec: { kind: 'frame', props: { fill: 'image:abc FILL' } }, before: { width: 100 }, detached: ['Badge: its main "Badge" is not published'] },
          { source: '1:9', ok: false, error: 'no such scene node' },
        ],
        images: { abc: 'AAAA' },
      },
    }),
  }).connect()
  const target = await fakePlugin({
    file: 'Target File',
    ops: [BUILD_OP],
    handle: async (request) => ({
      ok: true,
      result: { dryRun: false, parent: { id: '0:1', name: 'Page 1' }, nodes: request.params.nodes.map((n) => ({ source: n.source, node: '77:1', ok: true, same: 12 })) },
    }),
  }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'node.transfer', params: { from: 'Source', to: 'Target', nodes: ['1:1', '1:9'] } })
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    const result = answer.body.result
    assert.equal(answer.body.from, 'Source File')
    assert.equal(answer.body.to, 'Target File')
    assert.deepEqual([result.total, result.copied, result.faithful], [2, 1, 1])
    // Only what read cleanly crosses over, with its pictures, and without the reading's own fields.
    const sent = target.seen.find((r) => r.op === 'node.build').params
    assert.deepEqual(sent.nodes.map((n) => n.source), ['1:1'])
    assert.deepEqual(sent.images, { abc: 'AAAA' })
    const card = result.nodes.find((n) => n.source === '1:1')
    assert.equal(card.node, '77:1')
    assert.equal(card.detached.length, 1)
    assert.equal(card.spec, undefined)
    assert.equal(result.nodes.find((n) => n.source === '1:9').ok, false)
  } finally {
    await source.stop()
    await target.stop()
  }
})

test('node.transfer names the half that failed', async () => {
  const source = await fakePlugin({ file: 'Only File', ops: [SPEC_OP], handle: async () => ({ ok: false, error: 'reads are off', code: 'gate_closed' }) }).connect()
  try {
    const answer = await api('POST', '/call', { op: 'node.transfer', params: { from: 'Only', to: 'Nowhere', nodes: ['1:1'] } })
    assert.equal(answer.body.ok, false)
    assert.match(answer.body.stage, /reading in Only/)
  } finally {
    await source.stop()
  }
})
