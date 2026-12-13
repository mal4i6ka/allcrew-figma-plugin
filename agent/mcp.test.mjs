/*
 * MCP front — the parts that decide what a client sees and what it writes to disk.
 *
 * Importing must not start reading stdin: the module guards on being the process entry point,
 * and this file is the reason that guard has to keep working.
 */

import test from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { discoverResult, handle, initializeResult, mergeServers, serverEntry, MCP_CLIENTS, SERVER_NAME, opToTool, toolName } = await import('./mcp.mjs')

test('an install from a symlinked download folder actually registers the server', {skip:process.platform==='win32'}, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'mcp-home-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const link = path.join(home,'linked folder')
  fs.symlinkSync(import.meta.dirname,link,'dir')
  const proc = spawnSync(process.execPath,[path.join(link,'mcp.mjs'),'--install','cursor'],{env:{...process.env,HOME:home}})
  assert.equal(proc.status,0,proc.stderr.toString())
  const config = JSON.parse(fs.readFileSync(path.join(home,...MCP_CLIENTS.cursor.file),'utf8'))
  assert.equal(config.mcpServers[SERVER_NAME].args[0],path.join(import.meta.dirname,'mcp.mjs'))
})

test('installing keeps every other server in the client’s config', () => {
  // People have other MCP servers configured. Overwriting the file — the obvious way to write
  // JSON — takes those away, and they find out when the other tool stops answering.
  const before = {
    mcpServers: { 'some-other': { command: 'node', args: ['/elsewhere.mjs'] } },
    theme: 'dark',
  }

  const after = mergeServers(before, SERVER_NAME, serverEntry('/abs/mcp.mjs'))

  assert.deepEqual(after.mcpServers['some-other'], { command: 'node', args: ['/elsewhere.mjs'] })
  assert.equal(after.theme, 'dark', 'unrelated settings survive')
  assert.deepEqual(after.mcpServers[SERVER_NAME].args, ['/abs/mcp.mjs'])
})

test('installing twice replaces our entry rather than doubling it', () => {
  const once = mergeServers(null, SERVER_NAME, serverEntry('/old/mcp.mjs'))
  const twice = mergeServers(once, SERVER_NAME, serverEntry('/new/mcp.mjs'))

  assert.deepEqual(Object.keys(twice.mcpServers), [SERVER_NAME])
  assert.deepEqual(twice.mcpServers[SERVER_NAME].args, ['/new/mcp.mjs'])
})

test('the entry runs this script by absolute path, with the node that is running now', () => {
  const entry = serverEntry('/abs/mcp.mjs')

  assert.equal(entry.command, process.execPath, 'a client starting from another PATH still finds node')
  assert.equal(entry.args[0], '/abs/mcp.mjs')
})

test('every known client points at a file inside the home directory', () => {
  for (const [key, spec] of Object.entries(MCP_CLIENTS)) {
    assert.ok(spec.label.length > 0, `${key} has no label to print`)
    assert.ok(Array.isArray(spec.file) && spec.file.length > 0, `${key} has no config path`)
    assert.ok(
      spec.file.every((part) => !part.includes('..')),
      `${key} config path climbs out of home`
    )
  }
})

test('an op becomes a tool that can also name a file key', () => {
  // The fileKey slot is what makes the REST fallback reachable from an MCP client at all: with
  // no plugin open there is no handle to pass, only a key.
  const tool = opToTool({
    name: 'node.get',
    summary: 'One node by id.',
    mutates: false,
    params: { nodeId: { type: 'string', description: 'Layer.', required: true } },
  })

  assert.equal(tool.name, toolName('node.get'))
  assert.deepEqual(tool.inputSchema.required, ['nodeId'])
  assert.ok(tool.inputSchema.properties.fileKey, 'no way to address a file over REST')
  assert.ok(tool.inputSchema.properties.target, 'no way to address one of several open files')
})

test('tool annotations distinguish reads, additive writes, destructive writes, and REST access', () => {
  const read = opToTool({ name: 'node.get', summary: 'Read a node.', mutates: false, params: {} })
  assert.equal(read.title, 'Node Get')
  assert.deepEqual(read.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  })

  const additive = opToTool({ name: 'node.create', summary: 'Create a node.', mutates: true, params: {} })
  assert.equal(additive.annotations.destructiveHint, false)
  assert.equal(additive.annotations.idempotentHint, false)

  const destructive = opToTool({
    name: 'comments.remove',
    summary: 'Delete a comment.',
    mutates: true,
    destructive: true,
    source: 'rest',
    params: {},
  })
  assert.equal(destructive.annotations.destructiveHint, true)
  assert.equal(destructive.annotations.openWorldHint, true)
  assert.equal('outputSchema' in destructive, false, 'no output schema may be invented')
})

test('MCP initialization publishes the fidelity-first contract even without an installed skill', () => {
  const initialized = initializeResult('2024-11-05')
  assert.match(initialized.instructions, /Fidelity-first product design contract/)
  assert.match(initialized.instructions, /Search repository context before asking/)
  assert.match(initialized.instructions, /PLATFORM_DEFAULT/)
})

test('legacy initialization negotiates only revisions the server implements', () => {
  for (const version of ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']) {
    assert.equal(initializeResult(version).protocolVersion, version)
  }
  assert.equal(initializeResult('2099-01-01').protocolVersion, '2025-11-25')
})

test('modern discovery advertises stateless 2026 support and complete results', () => {
  const discovered = discoverResult()
  assert.equal(discovered.resultType, 'complete')
  assert.deepEqual(discovered.supportedVersions, ['2026-07-28'])
  assert.deepEqual(discovered.capabilities, { tools: {} })
  assert.deepEqual(discovered._meta['io.modelcontextprotocol/serverInfo'], {
    name: 'allcrew-channel',
    version: '1.0.0',
  })
})

const modernMeta = (version = '2026-07-28') => ({
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
})

test('modern requests reject unknown protocol versions with the supported revision', async () => {
  const emitted = []
  await handle(
    { jsonrpc: '2.0', id: 7, method: 'tools/list', params: { _meta: modernMeta('2099-01-01') } },
    (message) => emitted.push(message)
  )
  assert.deepEqual(emitted, [
    {
      jsonrpc: '2.0',
      id: 7,
      error: {
        code: -32022,
        message: 'Unsupported protocol version',
        data: { supported: ['2026-07-28'], requested: '2099-01-01' },
      },
    },
  ])
})

test('a cancellation notification aborts the in-flight bridge fetch and suppresses its response', async () => {
  const originalFetch = globalThis.fetch
  let signal
  let markStarted
  const started = new Promise((resolve) => {
    markStarted = resolve
  })
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      signal = init.signal
      markStarted()
      signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true })
    })

  const emitted = []
  try {
    const pending = handle(
      {
        jsonrpc: '2.0',
        id: 'slow-call',
        method: 'tools/call',
        params: {
          _meta: modernMeta(),
          name: 'allcrew_channel_status',
          arguments: {},
        },
      },
      (message) => emitted.push(message)
    )
    await started
    await handle({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'slow-call', reason: 'test cancellation' },
    })
    await pending

    assert.equal(signal.aborted, true)
    assert.deepEqual(emitted, [])
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* ------------------------------------------------------- compact tool list */

const mcp = await import('./mcp.mjs')

const OPS = [
  { name: 'document.info', summary: 'File and pages.', mutates: false, params: {} },
  { name: 'design.ir', summary: 'A screen as a tree.', mutates: false, params: { nodeId: { type: 'string', required: true, description: 'Layer.' } } },
  { name: 'variables.get', summary: 'Variables.', mutates: false, params: { maxBytes: { type: 'number', description: 'Own budget.' } } },
  { name: 'variables.set', summary: 'Set variable values.', mutates: true, params: {} },
  { name: 'figjam.timer', summary: 'FigJam: the timer.', mutates: true, editors: ['figjam'], params: {} },
]

/** A bridge double: /ops answers the roster, /call answers whatever `reply` returns. */
function fakeBridge(roster, reply = () => ({ ok: true, op: 'x', file: 'F', handle: 'f', result: {} })) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    const route = new URL(url).pathname
    if (route === '/ops') return new Response(JSON.stringify({ online: true, files: roster() }), { status: 200 })
    const body = init?.body ? JSON.parse(init.body) : {}
    calls.push({ route, body })
    return new Response(JSON.stringify(reply(body)), { status: 200 })
  }
  return calls
}

const roster = (editorType = 'figma', write = true) => [{ handle: 'f', file: 'F', editorType, gates: { read: true, write }, ops: OPS }]

test('compact is the default mode, and --tools=full / ALLCREW_MCP_TOOLS=full bring every typed tool back', () => {
  assert.equal(mcp.toolsMode(['node', 'mcp.mjs'], {}), 'compact')
  assert.equal(mcp.toolsMode(['node', 'mcp.mjs', '--tools=full'], {}), 'full')
  assert.equal(mcp.toolsMode(['node', 'mcp.mjs', '--full-tools'], {}), 'full')
  assert.equal(mcp.toolsMode(['node', 'mcp.mjs'], { ALLCREW_MCP_TOOLS: 'full' }), 'full')
})

test('compact tools/list carries the catalogue instead of one schema per op', async () => {
  const original = globalThis.fetch
  try {
    fakeBridge(() => roster('figma'))
    mcp._resetEnabled()
    mcp._setMode('compact')
    const compact = await mcp.listTools()
    assert.deepEqual(compact.map((t) => t.name), [
      'allcrew_channel_status', 'allcrew_channel_call', 'allcrew_channel_batch', 'allcrew_channel_describe', 'allcrew_channel_more',
    ])
    const call = compact.find((t) => t.name === 'allcrew_channel_call')
    assert.match(call.description, /design: ir/)
    assert.match(call.description, /variables: get, set\*/)
    assert.doesNotMatch(call.description, /timer/, 'a FigJam op is not offered in Figma Design')

    mcp._setMode('full')
    const full = await mcp.listTools()
    assert.ok(full.some((t) => t.name === 'design_ir') && full.some((t) => t.name === 'figjam_timer'), 'full lists every op')
    assert.ok(JSON.stringify(full).length > JSON.stringify(compact).length)
  } finally {
    mcp._setMode('compact')
    globalThis.fetch = original
  }
})

test('compact list per editor type and with Allow changes toggled', async () => {
  const original = globalThis.fetch
  try {
    mcp._resetEnabled()
    mcp._setMode('compact')
    const doorway = async (editorType, write) => {
      fakeBridge(() => roster(editorType, write))
      return (await mcp.listTools()).find((t) => t.name === 'allcrew_channel_call').description
    }
    assert.match(await doorway('figjam', true), /figjam: timer\*/)
    assert.doesNotMatch(await doorway('dev', true), /set\*/, 'Dev Mode lists no writes')
    const off = await doorway('figma', false)
    assert.doesNotMatch(off, /variables: get, set/)
    assert.match(off, /writes are off — turn on Allow changes/)
  } finally {
    globalThis.fetch = original
  }
})

test('describe returns schemas on demand — for filtered ops too — and enable lists them once, with list_changed', async () => {
  const original = globalThis.fetch
  const changed = []
  try {
    fakeBridge(() => roster('figma'))
    mcp._resetEnabled()
    mcp._setMode('compact')
    mcp._onListChanged(() => changed.push(Date.now()))
    const described = await mcp.callTool('allcrew_channel_describe', { ops: ['design.ir', 'figjam.timer'] })
    const [ir, timer] = described.structuredContent.ops
    assert.deepEqual(ir.params.required, ['nodeId'])
    assert.equal('target' in ir.params.properties, false, 'shared params are said once, not per op')
    assert.equal(timer.offeredHere, false)
    assert.match(timer.why, /FigJam/)
    assert.equal(changed.length, 0, 'describing does not touch the tool list')

    await mcp.callTool('allcrew_channel_describe', { groups: ['variables'], enable: true })
    assert.equal(changed.length, 1, 'enabling announces the change once')
    const tools = (await mcp.listTools()).map((t) => t.name)
    assert.ok(tools.includes('variables_get') && tools.includes('variables_set'))
    await mcp.callTool('allcrew_channel_describe', { groups: ['variables'], enable: true })
    assert.equal(changed.length, 1, 'enabling what is already listed changes nothing')
  } finally {
    mcp._resetEnabled()
    mcp._onListChanged(() => {})
    globalThis.fetch = original
  }
})

test('a typed op tool still resolves in compact mode even when it is not listed', async () => {
  const original = globalThis.fetch
  try {
    const calls = fakeBridge(() => roster('figma'))
    mcp._resetEnabled()
    mcp._setMode('compact')
    await mcp.listTools()
    const result = await mcp.callTool('design_ir', { nodeId: '1:2', maxBytes: 1000 })
    assert.equal(result.isError, undefined)
    assert.equal(calls.at(-1).body.op, 'design.ir')
    assert.equal('maxBytes' in calls.at(-1).body.params, false, 'the MCP budget is not forwarded to an op that does not declare it')
    await mcp.callTool('variables_get', { maxBytes: 1000 })
    assert.equal(calls.at(-1).body.params.maxBytes, 1000, 'an op that budgets itself gets the same number')
  } finally {
    globalThis.fetch = original
  }
})

const domImport = {
  name: 'node.importDom', source: 'bridge', editors: ['figma'], mutates: true, summary: 'Import a rendered DOM snapshot.',
  params: {
    snapshot: { type: 'json', required: true, description: 'The {root, warnings?} returned by captureDom(element).' },
    parent: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, dryRun: { type: 'boolean' },
  },
}
const domRoster = () => [{ ...roster()[0], ops: [...OPS, domImport] }]
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

function previewFixture(t, bytes = png) {
  const originalFetch = globalThis.fetch
  const previousRoot = process.env.ALLCREW_CHANNEL_AGENT_FILES
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allcrew-mcp-'))
  t.after(() => {
    globalThis.fetch = originalFetch
    if (previousRoot === undefined) delete process.env.ALLCREW_CHANNEL_AGENT_FILES
    else process.env.ALLCREW_CHANNEL_AGENT_FILES = previousRoot
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const root = path.join(tmp, 'agent-files')
  process.env.ALLCREW_CHANNEL_AGENT_FILES = root
  const dir = path.join(root, 'node.screenshot-1234abcd')
  fs.mkdirSync(dir, { recursive: true })
  const file = { path: path.join(dir, 'Hero.png'), bytes: bytes.length, mime: 'image/png' }
  fs.writeFileSync(file.path, bytes)
  return { tmp, root, dir, screenshot: { file, scale: 1 } }
}

test('DOM imports and their optional preview work through the compact call and a typed tool', async (t) => {
  const { screenshot } = previewFixture(t)
  const params = { snapshot: { root: { type: 'FRAME', name: 'Hero' }, warnings: [] }, parent: '0:1', x: 5, y: -8 }
  const calls = fakeBridge(domRoster, ({ op }) => ({ ok: true, op, result: { id: '1:2' }, screenshot }))
  const tools = await mcp.listTools()
  const call = tools.find((tool) => tool.name === 'allcrew_channel_call')
  const batch = tools.find((tool) => tool.name === 'allcrew_channel_batch').inputSchema.properties
  assert.match(call.description, /captureDom\(element\)/)
  assert.equal(batch.calls.items.properties.as.type, 'string')
  for (const props of [call.inputSchema.properties, batch, batch.calls.items.properties, opToTool(domImport).inputSchema.properties]) {
    const [flag, options] = props.returnScreenshot.anyOf
    assert.equal(flag.const, true)
    assert.equal(options.properties.nodeId.type, 'string')
    assert.equal(options.properties.scale.type, 'number')
  }
  const described = await mcp.callTool('allcrew_channel_describe', { ops: ['node.importDom'] })
  const [entry] = described.structuredContent.ops
  assert.equal(entry.writes, true)
  assert.deepEqual(entry.params.required, ['snapshot'])
  assert.equal('returnScreenshot' in entry.params.properties, false)

  for (const [name, args] of [
    ['allcrew_channel_call', { op: 'node.importDom', params, returnScreenshot: true }],
    ['node_importDom', { ...params, returnScreenshot: { nodeId: '1:2', scale: 1 } }],
  ]) {
    const reply = await mcp.callTool(name, args)
    const sent = calls.at(-1)
    assert.equal(sent.route, '/call')
    assert.deepEqual(sent.body.params, params)
    assert.deepEqual(sent.body.returnScreenshot, args.returnScreenshot)
    assert.equal(reply.structuredContent.result.id, '1:2')
    assert.deepEqual(JSON.parse(reply.content[0].text).screenshot, screenshot)
    assert.deepEqual(reply.content[1], { type: 'image', mimeType: 'image/png', data: png.toString('base64') })
  }
  const ordinary = await mcp.callTool('allcrew_channel_call', { op: 'node.importDom', params })
  assert.equal(ordinary.content.length, 1, 'no opt-in: even a bridge-supplied screenshot path is not opened')
})

test('a batch passes aliases intact and returns only requested previews alongside a partial write', async (t) => {
  const { screenshot } = previewFixture(t)
  const calls = fakeBridge(domRoster, () => ({
    ok: false, batch: true, ran: 3, of: 3, failedAt: 2, screenshot,
    results: [
      { ok: true, op: 'node.importDom', result: { id: '4:9' }, screenshot },
      { ok: true, op: 'design.ir', result: { id: '4:9' }, screenshot },
      { ok: false, op: 'design.ir', error: 'not found' },
    ],
  }))
  const args = {
    calls: [
      { op: 'node.importDom', as: 'hero', params: { snapshot: { root: { type: 'FRAME' } } }, returnScreenshot: true },
      { op: 'design.ir', params: { nodeId: '$hero' } },
      { op: 'design.ir', params: { nodeId: '$$literal' } },
    ],
    returnScreenshot: { nodeId: '$hero', scale: 1 },
  }
  const result = await mcp.callTool('allcrew_channel_batch', args)
  assert.equal(calls[0].route, '/calls')
  assert.deepEqual(calls[0].body.calls, args.calls)
  assert.deepEqual(calls[0].body.returnScreenshot, args.returnScreenshot)
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent.failedAt, 2)
  assert.equal(result.structuredContent.results[0].result.id, '4:9')
  assert.deepEqual(result.structuredContent.screenshot, screenshot)
  assert.deepEqual(result.content.filter((block) => block.type === 'image').map((block) => block.data), Array(2).fill(png.toString('base64')))
  assert.match(result.content[1].text, /calls\[0\]/)
  assert.match(result.content[3].text, /Batch/)
})

test('preview failures and untrusted paths never expose bytes or turn a successful write into a retry', async (t) => {
  const { tmp, dir, root, screenshot } = previewFixture(t)
  const outside = path.join(tmp, 'node.screenshot-87654321')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'outside.png'), png)
  fs.writeFileSync(path.join(dir, 'corrupt.png'), Buffer.alloc(png.length))
  const unsafe = [
    { path: path.join(outside, 'outside.png') },
    { path: path.join(dir, 'corrupt.png') },
    { path: path.join(dir, 'gone.png') },
    { bytes: png.length - 1 },
    { mime: 'text/plain' },
  ]
  if (process.platform !== 'win32') {
    const linkedFile = path.join(dir, 'link.png')
    const linkedRun = path.join(root, 'node.screenshot-abcdef12')
    fs.symlinkSync(path.join(outside, 'outside.png'), linkedFile)
    fs.symlinkSync(outside, linkedRun)
    unsafe.push({ path: linkedFile }, { path: path.join(linkedRun, 'outside.png') })
  }
  const shots = [{ error: 'No single node to preview' }, ...unsafe.map((patch) => ({ file: { ...screenshot.file, ...patch } }))]
  for (const shot of shots) {
    fakeBridge(domRoster, () => ({ ok: true, op: 'node.importDom', result: { id: '4:9', file: screenshot.file }, screenshot: shot }))
    const reply = await mcp.callTool('allcrew_channel_call', {
      op: 'node.importDom', params: { snapshot: { root: { type: 'FRAME' } } }, returnScreenshot: true,
    })
    assert.equal(reply.isError, undefined)
    assert.equal(reply.structuredContent.result.id, '4:9')
    assert.deepEqual(reply.structuredContent.screenshot, shot)
    assert.equal(reply.content.length, 1, 'metadata only, never inline an unrelated file')
  }
})

test('step and final previews share the transport ceiling after JSON paging', async (t) => {
  const { screenshot } = previewFixture(t, Buffer.concat([png, Buffer.alloc(1200 * 1024)]))
  fakeBridge(domRoster, () => ({
    ok: true, batch: true, ran: 1, of: 1, screenshot,
    results: [{ ok: true, op: 'node.importDom', result: { id: '1:2', details: 'x'.repeat(6000) }, screenshot }],
  }))
  const reply = await mcp.callTool('allcrew_channel_batch', {
    calls: [{ op: 'node.importDom', params: { snapshot: { root: { type: 'FRAME' } } }, returnScreenshot: true }],
    returnScreenshot: true, maxBytes: 3000,
  })
  assert.ok(reply.structuredContent.truncated.moreId)
  assert.equal(reply.structuredContent.results[0].result.id, '1:2')
  assert.equal(reply.content.filter((block) => block.type === 'image').length, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 3 * 1024 * 1024)
  assert.deepEqual(reply.structuredContent.screenshot.file, screenshot.file)
})

test('an answer over maxBytes comes back cut, marked truncated, and allcrew_channel_more reads the rest', async () => {
  const original = globalThis.fetch
  try {
    const variables = Array.from({ length: 400 }, (_, i) => ({ name: `color/${i}`, value: '#ffffff' }))
    fakeBridge(() => roster('figma'), () => ({ ok: true, op: 'variables.get', file: 'F', handle: 'f', result: { variables } }))
    const first = await mcp.callTool('allcrew_channel_call', { op: 'variables.get', maxBytes: 3000 })
    const { truncated } = first.structuredContent
    assert.ok(truncated?.moreId, "a cut answer carries a moreId")
    assert.ok(first.content[0].text.length <= 3500)
    const cut = truncated.cuts.find((c) => c.path === 'result.variables')
    assert.equal(cut.total, 400)

    const names = first.structuredContent.result.variables.map((v) => v.name)
    let offset = cut.nextOffset
    for (let guard = 0; guard < 200 && offset !== undefined; guard++) {
      const page = await mcp.callTool('allcrew_channel_more', { moreId: truncated.moreId, path: cut.path, offset, maxBytes: 3000 })
      names.push(...page.structuredContent.items.map((v) => v.name))
      offset = page.structuredContent.nextOffset
    }
    assert.deepEqual(names, variables.map((v) => v.name))

    const expired = await mcp.callTool('allcrew_channel_more', { cursor: 'nope', path: 'result.variables' })
    assert.equal(expired.isError, true)
  } finally {
    globalThis.fetch = original
  }
})

test('answers are compact JSON text — indentation is bytes nobody reads', () => {
  const result = mcp.toResult({ ok: true, status: 200, body: { ok: true, op: 'x', file: 'F', handle: 'f', result: { a: [1, 2] } } })
  assert.doesNotMatch(result.content[0].text, /\n/)
})

test('with a default file, status and instructions say so, and a write elsewhere never reaches the bridge', async () => {
  const original = globalThis.fetch
  try {
    const two = () => [
      { handle: 'agentic-dev', file: '-agentic-dev', editorType: 'figma', gates: { read: true, write: true }, ops: [...OPS, { name: 'node.bind', summary: 'Bind.', mutates: true, params: {} }] },
      { handle: 'site', file: 'https://example.site/', editorType: 'figma', gates: { read: true, write: true }, ops: OPS },
    ]
    const calls = []
    globalThis.fetch = async (url, init) => {
      const route = new URL(url).pathname
      if (route === '/ops') return new Response(JSON.stringify({ online: true, files: two() }), { status: 200 })
      if (route === '/status') return new Response(JSON.stringify({ online: true, files: two() }), { status: 200 })
      calls.push({ route, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({ ok: true, op: 'x', file: 'F', handle: 'agentic-dev', result: {} }), { status: 200 })
    }
    mcp._setDefaultTarget('agentic-dev')
    assert.match(mcp.initializeResult().instructions, /^AllCrew Figma channel — how to work:[\s\S]*Default file: "agentic-dev"/)
    const status = await mcp.callTool('allcrew_channel_status', {})
    assert.equal(status.structuredContent.defaultTarget, 'agentic-dev')

    const refused = await mcp.callTool('allcrew_channel_call', { op: 'node.bind', target: 'site', params: {} })
    assert.equal(refused.isError, true)
    assert.equal(refused.structuredContent.code, 'other_file')
    const batch = await mcp.callTool('allcrew_channel_batch', { calls: [{ op: 'document.info' }, { op: 'node.bind', target: 'site' }] })
    assert.equal(batch.isError, true)
    assert.equal(calls.length, 0, 'nothing reached the bridge')

    await mcp.callTool('allcrew_channel_call', { op: 'document.info', target: 'site' })
    assert.equal(calls.at(-1).body.target, 'site', 'a read of another file is allowed')
    await mcp.callTool('allcrew_channel_call', { op: 'node.bind', params: {} })
    assert.equal(calls.at(-1).body.target, 'agentic-dev', 'no target: the default')
  } finally {
    mcp._setDefaultTarget('')
    globalThis.fetch = original
  }
})

test('a param error from the bridge comes back with the schema of the op that failed', async () => {
  const original = globalThis.fetch
  try {
    fakeBridge(
      () => roster('figma'),
      () => ({ ok: false, error: 'unknown param "nodeID" — accepted: nodeId', code: 'param_invalid', retryable: false })
    )
    await mcp.listTools()
    const failed = await mcp.callTool('allcrew_channel_call', { op: 'design.ir', params: { nodeID: '1:2' } })
    assert.equal(failed.isError, true)
    assert.match(failed.content[0].text, /The params "design\.ir" takes/)
    assert.deepEqual(failed.structuredContent.schema.params.required, ['nodeId'])
  } finally {
    globalThis.fetch = original
  }
})

test('params sent as a JSON string are parsed — in call, in batch, and in a typed tool', async () => {
  const original = globalThis.fetch
  try {
    const fromJsx = {
      name: 'node.fromJsx',
      summary: 'Create layers from a tree.',
      mutates: true,
      params: { parentId: { type: 'string' }, tree: { type: 'json', required: true } },
    }
    const calls = fakeBridge(() => [{ handle: 'f', file: 'F', editorType: 'figma', gates: { read: true, write: true }, ops: [...OPS, fromJsx] }])
    mcp._resetEnabled()
    mcp._setMode('compact')
    await mcp.listTools()
    const tree = { type: 'AutoLayout', props: { name: 'Card' }, children: [] }

    // The qwen3.5:9b shape: right op, right arguments, quoted once too many.
    const viaCall = await mcp.callTool('allcrew_channel_call', { op: 'node.fromJsx', params: JSON.stringify({ parentId: '785:5812', tree }) })
    assert.equal(viaCall.isError, undefined)
    assert.deepEqual(calls.at(-1).body.params, { parentId: '785:5812', tree })
    assert.deepEqual(viaCall.structuredContent.coerced, ['params'])
    assert.match(viaCall.content[0].text, /arrived as a JSON string and was parsed/)

    // A json param that is itself a string, inside an object.
    await mcp.callTool('allcrew_channel_call', { op: 'node.fromJsx', params: { tree: JSON.stringify(tree) } })
    assert.deepEqual(calls.at(-1).body.params.tree, tree)

    const viaBatch = await mcp.callTool('allcrew_channel_batch', {
      calls: [{ op: 'document.info' }, { op: 'node.fromJsx', params: JSON.stringify({ tree }) }],
    })
    assert.deepEqual(calls.at(-1).body.calls[1].params, { tree })
    assert.deepEqual(viaBatch.structuredContent.coerced, ['calls[1].params'])
    await mcp.callTool('allcrew_channel_batch', { calls: JSON.stringify([{ op: 'node.fromJsx', params: { tree } }]) })
    assert.deepEqual(calls.at(-1).body.calls, [{ op: 'node.fromJsx', params: { tree } }], 'the whole list as a string, too')

    const typed = await mcp.callTool('node_fromJsx', { parentId: '1:2', tree: JSON.stringify(tree) })
    assert.deepEqual(calls.at(-1).body.params, { parentId: '1:2', tree })
    assert.deepEqual(typed.structuredContent.coerced, ['tree'])
  } finally {
    globalThis.fetch = original
  }
})

test('params that are a string but not JSON fail as a type problem and never reach the bridge', async () => {
  const original = globalThis.fetch
  try {
    const fromJsx = { name: 'node.fromJsx', summary: 'Create.', mutates: true, params: { tree: { type: 'json', required: true } } }
    const calls = fakeBridge(() => [{ handle: 'f', file: 'F', editorType: 'figma', gates: { read: true, write: true }, ops: [...OPS, fromJsx] }])
    await mcp.listTools()
    const broken = '{"tree":{"type": AutoLayout}}'

    const viaCall = await mcp.callTool('allcrew_channel_call', { op: 'node.fromJsx', params: broken })
    assert.equal(viaCall.isError, true)
    assert.equal(viaCall.structuredContent.code, 'param_type')
    assert.match(viaCall.structuredContent.error, /"params" arrived as a string; pass a JSON object, not a JSON-encoded string/)
    assert.match(viaCall.structuredContent.error, /not valid JSON: `A` cannot start a value .* at char 17: .*"type": AutoLayout/, 'where it broke, and what is there')

    const viaBatch = await mcp.callTool('allcrew_channel_batch', { calls: [{ op: 'node.fromJsx', params: broken }] })
    assert.equal(viaBatch.isError, true)
    assert.match(viaBatch.structuredContent.error, /"calls\[0\]\.params" arrived as a string/)

    const typed = await mcp.callTool('node_fromJsx', { tree: '{"type": Frame}' })
    assert.equal(typed.isError, true)
    assert.match(typed.structuredContent.error, /"tree" arrived as a string; pass a JSON object/)
    assert.equal(calls.length, 0, 'nothing reached the bridge')
  } finally {
    globalThis.fetch = original
  }
})

test('a params string with qwen\'s extra brace is repaired, and the answer says what was mended', async () => {
  const original = globalThis.fetch
  try {
    const fromJsx = { name: 'node.fromJsx', summary: 'Create.', mutates: true, params: { parentId: { type: 'string' }, tree: { type: 'json', required: true } } }
    const calls = fakeBridge(() => [{ handle: 'f', file: 'F', editorType: 'figma', gates: { read: true, write: true }, ops: [...OPS, fromJsx] }])
    await mcp.listTools()
    const sent = '{"parentId":"785:5812","tree":{"type":"AutoLayout","children":[{"type":"Text","children":["blocked"]}]}}, "fill":"bg/surface"}'
    const result = await mcp.callTool('allcrew_channel_call', { op: 'node.fromJsx', params: sent })
    assert.equal(calls.length, 1, 'it reached the bridge')
    assert.equal(calls[0].body.params.parentId, '785:5812')
    assert.equal(calls[0].body.params.tree.type, 'AutoLayout')
    assert.match(result.structuredContent.repaired[0], /params: dropped an unbalanced `}` at char \d+/)
    assert.match(result.content[0].text, /was not valid JSON and was repaired/)
  } finally {
    globalThis.fetch = original
  }
})

test('node.delete and nodeId are read as node.remove and nodes; node.bind rows take nodeId for node', async () => {
  const original = globalThis.fetch
  try {
    const extra = [
      { name: 'node.remove', summary: 'Delete nodes.', mutates: true, params: { nodes: { type: 'string[]', required: true } } },
      { name: 'node.get', summary: 'One node.', mutates: false, params: { nodeId: { type: 'string', required: true } } },
      { name: 'node.bind', summary: 'Bind.', mutates: true, params: { bindings: { type: 'json', required: true } } },
    ]
    const calls = fakeBridge(() => [{ handle: 'f', file: 'F', editorType: 'figma', gates: { read: true, write: true }, ops: [...OPS, ...extra] }])
    await mcp.listTools()
    const removed = await mcp.callTool('allcrew_channel_call', { op: 'node.delete', params: { nodeId: '1:2' } })
    assert.equal(calls.at(-1).body.op, 'node.remove')
    assert.deepEqual(calls.at(-1).body.params, { nodes: ['1:2'] })
    assert.deepEqual(removed.structuredContent.aliased, ['node.delete → node.remove', 'nodeId → nodes'])
    await mcp.callTool('allcrew_channel_call', { op: 'node.get', params: { id: '3:4' } })
    assert.deepEqual(calls.at(-1).body.params, { nodeId: '3:4' })
    await mcp.callTool('allcrew_channel_batch', { calls: [{ op: 'node.bind', params: { bindings: [{ nodeId: '5:6', field: 'fill', variable: 'bg' }] } }] })
    assert.deepEqual(calls.at(-1).body.calls[0].params.bindings, [{ node: '5:6', field: 'fill', variable: 'bg' }])
    await mcp.callTool('node_remove', { node: '7:8' })
    assert.deepEqual(calls.at(-1).body.params, { nodes: ['7:8'] }, 'typed tools too')
  } finally {
    globalThis.fetch = original
  }
})

test('allcrew_channel_more given an op\'s numeric nextCursor says where that cursor goes instead', async () => {
  const numeric = await mcp.callTool('allcrew_channel_more', { cursor: '91', path: 'result.variables' })
  assert.equal(numeric.isError, true)
  assert.match(numeric.structuredContent.error, /91 is an op's own paging cursor .* params\.cursor: 91/)
  const stale = await mcp.callTool('allcrew_channel_more', { moreId: 'more-zz', path: 'result.variables' })
  assert.match(stale.structuredContent.error, /that moreId has expired/)
})

test('target and fileKey written inside params go beside them; a bare tree is read as tree; a near-miss enum word is read', async () => {
  const original = globalThis.fetch
  try {
    mcp._setDefaultTarget('')
    const extra = [
      { name: 'node.fromJsx', summary: 'Build.', mutates: true, params: { tree: { type: 'json', required: true }, parentId: { type: 'string' } } },
      {
        name: 'design.ir',
        summary: 'Tree.',
        mutates: false,
        params: { nodeId: { type: 'string', required: true }, detail: { type: 'string', enum: ['tree', 'summary'] }, format: { type: 'string', enum: ['tree', 'flat'] } },
      },
    ]
    const calls = fakeBridge(() => [{ handle: 'agentic-dev', file: '-agentic-dev', editorType: 'figma', gates: { read: true, write: true }, ops: [...OPS.filter((op) => op.name !== 'design.ir'), ...extra] }])
    await mcp.listTools()
    // qwen's card call, measured: the whole params as a string, the file named inside it, no `tree` around the tree.
    const built = await mcp.callTool('allcrew_channel_call', {
      op: 'node.fromJsx',
      params: '{"target":"agentic-dev","parentId":"0:1","type":"AutoLayout","props":{"name":"Card"},"children":["Hi"],"maxBytes":48000}',
    })
    assert.equal(built.isError, undefined)
    assert.equal(calls.at(-1).body.target, 'agentic-dev')
    assert.deepEqual(calls.at(-1).body.params, { parentId: '0:1', tree: { type: 'AutoLayout', props: { name: 'Card' }, children: ['Hi'] } })
    assert.deepEqual(built.structuredContent.aliased, ['params.target → target', 'params.maxBytes → maxBytes', '{type, props, children} → tree'])

    await mcp.callTool('allcrew_channel_batch', { calls: [{ op: 'design.ir', params: { nodeId: '1:1', fileKey: 'KEY', detail: 'full' } }] })
    assert.equal(calls.at(-1).body.calls[0].fileKey, 'KEY', 'a batch call keeps its own file')
    assert.deepEqual(calls.at(-1).body.calls[0].params, { nodeId: '1:1', detail: 'tree' })

    const typed = await mcp.callTool('design_ir', { nodeId: '1:1', detail: 'FULL' })
    assert.deepEqual(calls.at(-1).body.params, { nodeId: '1:1', detail: 'tree' })
    assert.deepEqual(typed.structuredContent.aliased, ['detail: "FULL" → "tree"'])
    await mcp.callTool('design_ir', { nodeId: '1:1', detail: 'flat' })
    assert.deepEqual(calls.at(-1).body.params, { nodeId: '1:1', format: 'flat' })
    await mcp.callTool('design_ir', { nodeId: '1:1', detail: 'sideways' })
    assert.deepEqual(calls.at(-1).body.params, { nodeId: '1:1', detail: 'sideways' }, 'an unknown word goes through to the op\'s own refusal')
  } finally {
    globalThis.fetch = original
  }
})

test('the default file briefly gone: a call waits for it to reconnect, else answers retryable with no other file offered', async () => {
  const original = globalThis.fetch
  const wait = process.env.ALLCREW_CHANNEL_DEFAULT_WAIT_MS
  try {
    process.env.ALLCREW_CHANNEL_DEFAULT_WAIT_MS = '1200'
    mcp._setDefaultTarget('agentic-dev')
    const own = { handle: 'agentic-dev', file: '-agentic-dev', editorType: 'figma', gates: { read: true, write: true }, ops: OPS }
    const other = { handle: 'https-elugachev-com', file: 'https://elugachev.com/', editorType: 'figma', gates: { read: true, write: false }, ops: OPS }
    let online = [own, other]
    const missing = () => ({ ok: false, code: 'ambiguous_target', error: 'no connected file matches "agentic-dev" — connected: https-elugachev-com', files: [other] })
    const calls = fakeBridge(
      () => online,
      () => (online.includes(own) ? { ok: true, op: 'document.info', file: '-agentic-dev', handle: 'agentic-dev', result: { pages: 2 } } : missing())
    )
    await mcp.listTools() // the default file is seen connected

    online = [other]
    setTimeout(() => (online = [own, other]), 300) // the plugin reconnects
    const back = await mcp.callTool('allcrew_channel_call', { op: 'document.info', params: {} })
    assert.equal(back.isError, undefined, 'answered once the file came back')
    assert.deepEqual(back.structuredContent.result, { pages: 2 })
    assert.equal(calls.filter((c) => c.route === '/call').length, 2)

    online = [other]
    const gone = await mcp.callTool('allcrew_channel_call', { op: 'document.info', params: {} })
    assert.equal(gone.isError, true)
    assert.equal(gone.structuredContent.code, 'default_target_offline')
    assert.equal(gone.structuredContent.retryable, true)
    assert.equal(gone.structuredContent.files, undefined, 'no other file offered')
    assert.match(gone.content[0].text, /not connected right now .* try the same call again .* Do not switch to another file/)
    assert.doesNotMatch(gone.content[0].text, /elugachev/)

    // A file never seen connected: no wait, the same retryable answer.
    mcp._setDefaultTarget('agentic-dev')
    const started = Date.now()
    const never = await mcp.callTool('allcrew_channel_call', { op: 'document.info', params: {} })
    assert.equal(never.structuredContent.code, 'default_target_offline')
    assert.ok(Date.now() - started < 1000, 'no wait for a file that was never there')
  } finally {
    globalThis.fetch = original
    if (wait === undefined) delete process.env.ALLCREW_CHANNEL_DEFAULT_WAIT_MS
    else process.env.ALLCREW_CHANNEL_DEFAULT_WAIT_MS = wait
    mcp._setDefaultTarget('')
  }
})
