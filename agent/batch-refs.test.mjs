import test from 'node:test'
import assert from 'node:assert/strict'
import { createBatchRunner, resultNodeId } from './batch-refs.mjs'

const success = (op, result) => ({ code: 200, body: { ok: true, op, result } })
const scope = ({ target, fileKey }) => fileKey || target || 'open-file'
const hero = { op: 'node.importDom', as: 'hero' }
const focus = (id) => ({ op: 'node.focus', params: { nodes: [id] } })

function invalid({ code, body }, error) {
  assert.equal(code, 400)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'param_invalid')
  assert.equal(body.retryable, false)
  assert.match(body.error, error)
}

test('DOM → JSX → duplicate → move → bind addresses each new layer, never its source, page or parent', async () => {
  const sent = []
  const run = createBatchRunner(async (request) => {
    sent.push(request)
    const { op } = request
    if (op === 'node.importDom') return success(op, { id: '1:1' })
    if (op === 'node.fromJsx') return success(op, { created: { id: '1:2' }, parent: { id: '1:1' }, nodes: { id: '1:2' } })
    if (op === 'node.duplicate') return success(op, { results: [{ source: '1:2', node: '1:3', ok: true }] })
    return success(op, {})
  }, scope)
  const tree = { type: 'Text', props: { name: '$hero' }, children: ['$hero', '$$hero', 'cost $5'] }
  await run(hero)
  await run({ op: 'node.fromJsx', as: 'title', params: { parentId: '$hero', tree } })
  await run({ op: 'node.duplicate', as: 'copy-1', params: { nodes: [{ node: '$title', name: '$title' }] } })
  const rows = [{ node: '$copy-1', parent: '$hero' }]
  await run({ op: 'node.move', params: { nodes: rows } })
  await run({ op: 'node.bind', params: { bindings: [{ node: '$copy-1', field: 'fill', variable: '$hero' }] },
    returnScreenshot: { nodeId: '$hero', scale: 2 } })
  assert.deepEqual(sent[1].params, { parentId: '1:1', tree })
  assert.deepEqual(sent[2].params.nodes, [{ node: '1:2', name: '$title' }])
  assert.deepEqual(sent[3].params.nodes, [{ node: '1:3', parent: '1:1' }])
  assert.deepEqual(rows, [{ node: '$copy-1', parent: '$hero' }])
  assert.deepEqual(sent[4].params.bindings, [{ node: '1:3', field: 'fill', variable: '$hero' }])
  assert.deepEqual(sent[4].returnScreenshot, { nodeId: '1:1', scale: 2 })
  assert.equal(run.resolveNodeId('$copy-1', {}), '1:3')
})

test('panel commands and DOM imports build under named parents and address the clone, not the original', async () => {
  const sent = []
  const run = createBatchRunner(async ({ op, params }) => {
    sent.push(params)
    if (op === 'node.importDom') return success(op, { id: '8:4' })
    const { command } = params
    const reports = {
      NODE_CREATE: { type: 'NODES_CREATED', nodes: [{ id: '8:1', children: [{ id: '8:2' }] }] },
      NODE_CLONE: { type: 'NODES_CLONED', nodes: [{ ok: true, source: '8:1', node: '8:3' }] },
      NODE_SET: { type: 'NODES_SET', nodes: [{ ok: true, node: '8:3' }] },
    }
    return success(op, { command, replies: [{ type: 'NOTICE' }, reports[command]] })
  }, scope)
  const panel = (as, command, params) => run({ op: 'plugin.call', as, params: { command, params } })
  await panel('main', 'NODE_CREATE', { nodes: [{ kind: 'component' }] })
  await run({ ...hero, params: { parent: '$main', dom: { text: '$main' } } })
  await panel('copy', 'NODE_CLONE', { nodes: [{ node: '$main', props: { parent: '$hero', name: '$main' } }] })
  await panel('changed', 'NODE_SET', { nodes: { id: '$copy', props: { text: '$copy', links: [{ to: '$main' }] } } })
  await panel(undefined, 'NODE_CREATE', { parent: '$hero', nodes: [{ kind: 'frame', children: [
    { kind: 'instance', of: '$main' }, { kind: 'gif', of: '$main' },
  ] }] })
  assert.deepEqual(sent[1], { parent: '8:1', dom: { text: '$main' } })
  assert.deepEqual(sent[2].params.nodes, [{ node: '8:1', props: { parent: '8:4', name: '$main' } }])
  assert.deepEqual(sent[3].params.nodes, { id: '8:3', props: { text: '$copy', links: [{ to: '8:1' }] } })
  assert.equal(sent[4].params.parent, '8:4')
  assert.deepEqual(sent[4].params.nodes[0].children, [{ kind: 'instance', of: '8:1' }, { kind: 'gif', of: '$main' }])
  assert.equal(run.resolveNodeId('$changed', {}), '8:3')
  invalid(await panel(undefined, 'NODE_SET', { nodes: [{ node: '$absent' }] }), /Unknown/)
  assert.equal(sent.length, 5)
})

test('panel replies must match the command and name one successful layer', () => {
  const reply = { type: 'NODES_CREATED', nodes: [{ id: '8:1' }] }
  const id = (replies, extra) => resultNodeId({ ok: true, op: 'plugin.call', result: { command: 'NODE_CREATE', replies, ...extra } })
  assert.equal(id([reply, reply]), null)
  assert.equal(id([{ ...reply, dryRun: true }]), null)
  assert.equal(id([{ ...reply, failed: 1 }]), null)
  assert.equal(id([reply], { stillRunning: true }), null)
  assert.equal(id([reply], { command: 'NODE_CLONE' }), null)
  assert.equal(id([{ ...reply, nodes: [{ id: '8:1' }, { id: '8:2' }] }]), null)
})

test('only whole references in ID slots resolve, once; opaque payloads and dollar text survive', async () => {
  const sent = []
  const run = createBatchRunner(async (request) => {
    sent.push(request.params)
    return success(request.op, { id: '2:4' })
  }, scope)
  await run(hero)
  await run({ op: 'node.focus', params: { nodes: ['$hero', '$$hero', '$$unknown', '$hero.label', 'hey $hero', 'I1:2;3:4'] } })
  await run({ op: 'data.set', params: { nodeId: '$hero', key: '$hero', value: '$other' } })
  await run({ op: 'plugin.call', params: { command: 'X', params: { nodeId: '$hero', nodes: ['$other'] } } })
  await run({ op: 'node.build', params: { parent: '$hero', nodes: [{ source: '$other', spec: { nodeId: '$hero' } }] } })
  assert.deepEqual(sent[1].nodes, ['2:4', '$hero', '$unknown', '$hero.label', 'hey $hero', 'I1:2;3:4'])
  assert.deepEqual(sent[2], { nodeId: '2:4', key: '$hero', value: '$other' })
  assert.deepEqual(sent[3].params, { nodeId: '$hero', nodes: ['$other'] })
  assert.deepEqual(sent[4], { parent: '2:4', nodes: [{ source: '$other', spec: { nodeId: '$hero' } }] })
})

test('invalid, self, missing, forward and duplicate aliases never dispatch or overwrite the first binding', async () => {
  const sent = []
  const run = createBatchRunner(async ({ op }) => {
    sent.push(op)
    return success(op, { id: '4:1' })
  }, scope)
  for (const as of ['', '$hero', 'bad name', 'a.b', 'x'.repeat(65), 9, null]) invalid(await run({ ...hero, as }), /"as"/)
  invalid(await run(focus('$hero')), /\$hero.*earlier/)
  invalid(await run({ ...hero, as: 'itself', params: { parentId: '$itself' } }), /\$itself/)
  invalid(await run({ op: 'node.remove', params: { nodes: ['4:1', '$missing'] } }), /\$missing/)
  invalid(await run({ ...hero, returnScreenshot: { nodeId: '$missing' }, as: 'late' }), /\$missing/)
  assert.equal((await run(hero)).body.as, 'hero')
  invalid(await run(hero), /Duplicate/)
  assert.equal(run.resolveNodeId('$hero', {}), '4:1')
  assert.deepEqual(sent, ['node.importDom'])
})

test('continuing after a failed or ambiguous result cannot retarget its name or conceal an applied write', async () => {
  const rows = [{ ok: true, node: '9:1' }, { ok: true, node: '9:2' }]
  const run = createBatchRunner(async ({ op }) => {
    if (op === 'node.importDom') return { code: 400, body: { ok: false, code: 'write_denied', error: 'off' } }
    if (op === 'node.duplicate') return success(op, { results: rows })
    assert.fail(`unexpected dispatch: ${op}`)
  }, scope)
  assert.equal((await run(hero)).body.code, 'write_denied')
  invalid(await run(hero), /Duplicate/)
  invalid(await run(focus('$hero')), /failed/)
  const copy = await run({ op: 'node.duplicate', as: 'pair', params: { nodes: ['1:1', '1:2'] } })
  invalid(copy, /one successful node/)
  assert.deepEqual(copy.body.result.results, rows)
  invalid(await run(focus('$pair')), /failed/)
  invalid(await run({ op: 'node.remove', as: 'removed', params: { nodes: ['1:2'] } }), /one live node/)
})

test('same file through different handles works; a new batch, file or reconnected session cannot consume the id', async () => {
  let session = 'first'
  const dispatch = async ({ op, params }) => success(op, { id: '4:9', focused: params?.nodes })
  const file = ({ target }) => !target || target === 'design' ? session : target
  const run = createBatchRunner(dispatch, file)
  await run(hero)
  assert.deepEqual((await run({ ...focus('$hero'), target: 'design' })).body.result.focused, ['4:9'])
  invalid(await run({ ...focus('$hero'), target: 'other' }), /different file/)
  invalid(await run({ ...focus('$hero'), target: '*' }), /different file/)
  invalid(await createBatchRunner(dispatch, file)(focus('$hero')), /Unknown/)
  session = 'second'
  invalid(await run(focus('$hero')), /different file/)
  assert.throws(() => run.resolveNodeId('$hero', {}), /different file/)
})

test('transfer resolves source and destination separately and binds the new id only in the destination', async () => {
  const run = createBatchRunner(async ({ op, target, params }) => {
    if (op === 'node.get') return success(op, { id: target === 'a' ? '3:1' : '3:2' })
    assert.deepEqual(params, { from: 'a', to: 'b', nodes: ['3:1'], parent: '3:2' })
    return success(op, { nodes: [{ ok: true, source: '3:1', node: '3:3' }] })
  }, scope)
  await run({ op: 'node.get', target: 'a', as: 'original' })
  await run({ op: 'node.get', target: 'b', as: 'parent' })
  const params = { from: 'a', to: 'b', nodes: ['$original'], parent: '$parent' }
  invalid(await run({ op: 'node.transfer', params: { ...params, parent: '$original' } }), /different file/)
  await run({ op: 'node.transfer', params, as: 'new' })
  assert.equal(run.resolveNodeId('$new', { target: 'b' }), '3:3')
  assert.throws(() => run.resolveNodeId('$new', { target: 'a' }), /different file/)
})

test('automatic screenshot targeting never guesses from failed, partial or ambiguous reports or unrelated ids', () => {
  const id = (op, result) => resultNodeId({ ok: true, op, result })
  assert.equal(id('node.copy', { results: [{ node: '1:2', copy: '3:4', ok: true }] }), '3:4')
  assert.equal(id('node.bind', { results: [{ node: '1:2', ok: true }, { node: '1:2', ok: true }] }), '1:2')
  assert.equal(id('board.render', { board: { id: '2:3' }, page: { id: '0:1' } }), '2:3')
  assert.equal(id('instance.detach', { results: [{ node: '1:1', newId: '1:2', ok: true }] }), '1:2')
  assert.equal(id('node.build', { nodes: [{ ok: true, node: '3:4' }] }), '3:4')
  assert.equal(id('node.find', { nodes: [{ id: '2:3' }], complete: false }), null)
  assert.equal(id('node.find', { nodes: [{ id: '2:3' }], complete: true, matched: 2 }), null)
  assert.equal(id('node.duplicate', { results: [{ ok: false, node: '1:2' }] }), null)
  assert.equal(id('node.copy', { dryRun: true, results: [{ ok: true, node: '1:2' }] }), null)
  assert.equal(id('node.fromJsx', { parent: { id: '1:2' } }), null)
  assert.equal(id('plugin.notify', { id: '1:2' }), null)
  assert.equal(resultNodeId({ ok: false, op: 'node.get', result: { id: '1:2' } }), null)
})
