/*
 * What the MCP front adds so a model does not guess twice: recipes and signatures in the
 * catalogue, a schema on a param error, a failed node.build that reads as a failure, and a
 * default file a small model cannot drift out of with a write.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { LOCAL_PROFILE, builtNothing, coerceParamValues, nearestOps, otherFileWrite, paramsObject, playbook, resolveHandle, reviewResult } from './assist.mjs'
import { PARAM_SHAPES, RECIPES, SIGNED_OPS, buildCatalogue, catalogueText, signature } from './catalogue.mjs'

const { ALL_OPS } = await import('../src/agent/ops.ts')
const { toManifest } = await import('../src/agent/protocol.ts')
const MANIFEST = toManifest(ALL_OPS)
const BY_NAME = new Map(MANIFEST.map((op) => [op.name, op]))

const file = (handle, name, write = true) => ({ handle, file: name, editorType: 'figma', gates: { read: true, write }, ops: MANIFEST })
const catalogue = buildCatalogue([file('agentic-dev', '-agentic-dev'), file('https-elugachev-com', 'https://elugachev.com/')])
const describe = (op) => ({ params: { type: 'object', properties: Object.fromEntries(Object.keys(op.params || {}).map((k) => [k, {}])) }, notes: op.agent })
const result = (structuredContent, isError = false) => ({
  content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
  structuredContent,
  ...(isError ? { isError: true } : {}),
})

test('every op a recipe, a signature, a shape or the local profile names is a real op with those params', () => {
  for (const recipe of RECIPES) for (const name of recipe.ops) assert.ok(BY_NAME.has(name), `recipe names ${name}`)
  for (const name of [...SIGNED_OPS, ...LOCAL_PROFILE]) assert.ok(BY_NAME.has(name), `${name} is not an op`)
  for (const key of Object.keys(PARAM_SHAPES)) {
    const param = key.slice(key.lastIndexOf('.') + 1)
    const op = key.slice(0, key.lastIndexOf('.'))
    assert.ok(BY_NAME.get(op)?.params?.[param], `${key} is not a param`)
  }
})

test('signatures spell out the params a model got wrong', () => {
  assert.equal(signature(BY_NAME.get('page.frames')), 'page.frames(pageId?)')
  assert.equal(signature(BY_NAME.get('node.bind')), 'node.bind(bindings!:[{node, field, variable}])')
  assert.match(signature(BY_NAME.get('variables.get')), /^variables\.get\(collection\?, modes\?, name\?/)
  assert.doesNotMatch(signature(BY_NAME.get('variables.get')), /query/)
  assert.match(signature(BY_NAME.get('node.fromJsx')), /tree!:\{type, props\?, children\?\}/)
})

test('the catalogue leads with recipes, steers creation to node.fromJsx, and drops write recipes with writes off', () => {
  const on = catalogueText(catalogue)
  assert.match(on, /create layers: node\.fromJsx \{parentId\?, tree:\{type:"AutoLayout"/)
  assert.match(on, /node\.build only builds node\.spec's answer/)
  assert.match(on, /variables\.get \{collection:"<name>"\}/)
  assert.match(on, /node\.bind\(bindings!:\[\{node, field, variable\}\]\)/)
  const off = catalogueText(buildCatalogue([file('agentic-dev', '-agentic-dev', false)]))
  assert.doesNotMatch(off, /create layers/, 'a recipe for a write while writes are off would be a trap')
  assert.doesNotMatch(off, /node\.fromJsx\(/)
  assert.match(off, /read a frame: design\.ir/)
})

test('a param error comes back with the op’s schema, so one retry is enough', () => {
  const failed = result({ error: 'unknown param "query" — accepted: library, collection, …', code: 'param_invalid' }, true)
  const reviewed = reviewResult(failed, ['variables.get'], catalogue, describe)
  assert.equal(reviewed.isError, true)
  assert.match(reviewed.content[0].text, /The params "variables\.get" takes/)
  assert.ok(reviewed.structuredContent.schema.params.properties.collection)
})

test('an unknown op names the nearest ones', () => {
  const failed = result({ error: 'unknown op', code: 'unknown_op' }, true)
  const reviewed = reviewResult(failed, ['node.createFromJsx'], catalogue, describe)
  assert.ok(reviewed.structuredContent.nearest.includes('node.fromJsx'), JSON.stringify(reviewed.structuredContent.nearest))
  assert.deepEqual(nearestOps('', catalogue), [])
})

test('a node.build that made nothing is an error that says to use node.fromJsx', () => {
  const nothing = { dryRun: false, parent: { id: '0:1' }, nodes: [{ source: '?', ok: false, error: 'no spec to build' }] }
  assert.match(builtNothing(nothing), /node\.build made nothing: no spec to build.*node\.fromJsx/)
  assert.equal(builtNothing({ ...nothing, dryRun: true }), null, 'a dry run builds nothing on purpose')
  assert.equal(builtNothing({ nodes: [{ node: '1:2', ok: false, diverged: ['x'] }] }), null, 'something was made')

  const single = reviewResult(result({ op: 'node.build', result: nothing }), ['node.build'], catalogue, describe)
  assert.equal(single.isError, true)
  assert.match(single.content[0].text, /node\.fromJsx/)

  const batch = reviewResult(
    result({ batch: true, ran: 2, of: 2, results: [{ op: 'document.info', ok: true, result: {} }, { op: 'node.build', ok: true, result: nothing }] }),
    ['document.info', 'node.build'],
    catalogue,
    describe
  )
  assert.equal(batch.isError, true, 'a batch whose build made nothing is not a success')
  assert.match(batch.content[0].text, /call 1 \(node\.build\)/)
})

test('a failed call inside a batch makes the batch an error and carries its schema', () => {
  const batch = reviewResult(
    result({ batch: true, ran: 1, of: 2, failedAt: 0, results: [{ op: 'page.frames', ok: false, code: 'param_invalid', error: 'unknown param "page"' }] }),
    ['page.frames', 'node.get'],
    catalogue,
    describe
  )
  assert.equal(batch.isError, true)
  assert.match(batch.content[0].text, /call 0 \(page\.frames\): The params "page\.frames" takes/)
})

test('a write to a file other than the default is refused; reads and the default itself pass', () => {
  const files = [file('agentic-dev', '-agentic-dev'), file('https-elugachev-com', 'https://elugachev.com/')]
  const args = { defaultTarget: 'agentic-dev', catalogue, files }
  assert.match(otherFileWrite({ ...args, target: 'https-elugachev-com', opNames: ['node.fromJsx'] }), /refused: node\.fromJsx would write to "https-elugachev-com"/)
  assert.match(otherFileWrite({ ...args, target: 'elugachev', opNames: ['document.info', 'node.bind'] }), /node\.bind/)
  assert.equal(otherFileWrite({ ...args, target: 'https-elugachev-com', opNames: ['variables.get'] }), null, 'reads are allowed')
  assert.equal(otherFileWrite({ ...args, target: '-agentic-dev', opNames: ['node.bind'] }), null, 'the default by its file name')
  assert.equal(otherFileWrite({ ...args, target: 'https-elugachev-com', opNames: ['node.bind'], allowOther: true }), null)
  assert.equal(otherFileWrite({ ...args, defaultTarget: '', target: 'https-elugachev-com', opNames: ['node.bind'] }), null, 'no default, no guard')
  assert.equal(resolveHandle('elugachev', files), 'https-elugachev-com')
})

test('the playbook names the default file when there is one', () => {
  assert.doesNotMatch(playbook(), /Default file/)
  assert.match(playbook('agentic-dev'), /Default file: "agentic-dev".*writes to other files are refused/)
  assert.ok(playbook('agentic-dev').split('\n').length <= 7, 'short: it is read every session')
})

test('a params string is parsed when it holds an object, refused by type when it does not', () => {
  assert.deepEqual(paramsObject('{"nodeId":"1:2"}'), { params: { nodeId: '1:2' }, coerced: true })
  assert.deepEqual(paramsObject({ nodeId: '1:2' }), { params: { nodeId: '1:2' }, coerced: false })
  assert.deepEqual(paramsObject(undefined), { params: {}, coerced: false })
  assert.match(paramsObject('{"nodeId":').error, /arrived as a string; pass a JSON object/)
  assert.match(paramsObject('[1,2]').error, /arrived as a string/, 'an array is not params')
  assert.match(paramsObject(42).error, /must be a JSON object/)
})

test('json and string[] values that came as JSON strings are parsed; other strings are left alone', () => {
  const specs = { tree: { type: 'json' }, ids: { type: 'string[]' }, name: { type: 'string' } }
  const { params, coerced } = coerceParamValues({ tree: '{"type":"Frame"}', ids: '["1:2"]', name: '{not mine}' }, specs)
  assert.deepEqual(params, { tree: { type: 'Frame' }, ids: ['1:2'], name: '{not mine}' })
  assert.deepEqual(coerced, ['tree', 'ids'])
  assert.deepEqual(coerceParamValues({ ids: 'Card' }, specs).params, { ids: 'Card' }, 'a plain string is the op’s to judge')
  assert.match(coerceParamValues({ tree: '{"type":' }, specs).error, /"tree" arrived as a string/)
})
