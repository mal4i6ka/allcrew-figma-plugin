/*
 * What the MCP front adds so a model does not guess twice: recipes and signatures in the
 * catalogue, a schema on a param error, a failed node.build that reads as a failure, and a
 * default file a small model cannot drift out of with a write.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  LOCAL_PROFILE,
  aliasParams,
  builtNothing,
  coerceParamValues,
  nearestOps,
  otherFileWrite,
  paramsObject,
  parseLenient,
  playbook,
  repairJson,
  resolveHandle,
  reviewResult,
} from './assist.mjs'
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
  assert.match(signature(BY_NAME.get('node.fromJsx')), /tree!:\{type, props\?: \{…, fill\?: \{variable\}\}, children\?\}/)
})

test('the catalogue leads with recipes, steers creation to node.fromJsx, and drops write recipes with writes off', () => {
  const on = catalogueText(catalogue)
  assert.match(on, /create layers, tokens bound in the same call: node\.fromJsx \{parentId:"<frame or page id>", tree:\{type:"AutoLayout"/)
  assert.match(on, /format:"tokens"/)
  assert.match(on, /node\.build only builds node\.spec's answer/)
  assert.match(on, /variables\.get \{collection:"<name>"\}/)
  assert.match(on, /node\.bind\(bindings!:\[\{node, field, variable\}\]\)/)
  const off = catalogueText(buildCatalogue([file('agentic-dev', '-agentic-dev', false)]))
  assert.doesNotMatch(off, /create layers|bind tokens on existing/, 'a recipe for a write while writes are off would be a trap')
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
  assert.match(paramsObject('{"nodeId": 1:2}').error, /arrived as a string; pass a JSON object/)
  assert.match(paramsObject('[1,2]').error, /arrived as a string/, 'an array is not params')
  assert.match(paramsObject(42).error, /must be a JSON object/)
})

test('json and string[] values that came as JSON strings are parsed; other strings are left alone', () => {
  const specs = { tree: { type: 'json' }, ids: { type: 'string[]' }, name: { type: 'string' } }
  const { params, coerced } = coerceParamValues({ tree: '{"type":"Frame"}', ids: '["1:2"]', name: '{not mine}' }, specs)
  assert.deepEqual(params, { tree: { type: 'Frame' }, ids: ['1:2'], name: '{not mine}' })
  assert.deepEqual(coerced, ['tree', 'ids'])
  assert.deepEqual(coerceParamValues({ ids: 'Card' }, specs).params, { ids: 'Card' }, 'a plain string is the op’s to judge')
  assert.match(coerceParamValues({ tree: '{"type": Frame}' }, specs).error, /"tree" arrived as a string/)
})

test('repairJson mends the slips a small model makes and names each', () => {
  const cases = [
    ['{"a":{"b":1}}, "c":2}', { a: { b: 1 }, c: 2 }, /unbalanced `}` at char 12/],
    ['{"a":[1,2,],}', { a: [1, 2] }, /trailing comma/],
    ['{"a":{"b":[1,2', { a: { b: [1, 2] } }, /missing \]}} at the end/],
    ['{"a":[1,2}', { a: [1, 2] }, /closed what was open/],
    ['{"a":"line\nnext"}', { a: 'line\nnext' }, null],
  ]
  for (const [text, want, fix] of cases) {
    const { text: mended, fixes } = repairJson(text)
    assert.deepEqual(JSON.parse(mended), want, text)
    if (fix) assert.match(fixes.join(' | '), fix, text)
  }
  assert.deepEqual(parseLenient('{"a":1}'), { value: { a: 1 } }, 'valid JSON is not "repaired"')
  assert.equal(parseLenient('plain words'), null)
  assert.match(parseLenient('{"a": nope}').error, /`n` cannot start a value .* at char 6: \{"a": nope\}/)
})

test('aliasParams renames only spellings the op does not declare', () => {
  assert.deepEqual(aliasParams('node.remove', { nodeId: '1:2' }, { nodes: { type: 'string[]' } }).params, { nodes: ['1:2'] })
  assert.deepEqual(aliasParams('node.remove', { nodes: '1:2' }, { nodes: { type: 'string[]' } }).params, { nodes: ['1:2'] })
  assert.deepEqual(aliasParams('node.get', { node: '1:2' }, { nodeId: { type: 'string' } }).params, { nodeId: '1:2' })
  const declared = { nodeId: { type: 'string' }, id: { type: 'string' } }
  assert.deepEqual(aliasParams('x.y', { id: 'v' }, declared).params, { id: 'v' }, 'a declared `id` is its own param')
  assert.deepEqual(aliasParams('node.get', { nodeId: '1:2' }, { nodeId: { type: 'string' } }).aliased, [])
})

test('aliasParams: a parentId the repair left inside the tree goes back to the call; Collection:name becomes Collection/name', () => {
  const specs = { tree: { type: 'json' }, parentId: { type: 'string' } }
  // qwen's typed node_fromJsx, measured: the tree string closed early, `, "parentId": "785:5812"` after it.
  const tree = {
    type: 'Frame',
    parentId: '785:5812',
    props: { fill: { variable: 'theme-dark:bg/surface' } },
    children: [{ type: 'Text', props: { fill: 'var:theme-dark:text/primary' }, children: ['Hi'] }],
  }
  const out = aliasParams('node.fromJsx', { tree }, specs)
  assert.equal(out.params.parentId, '785:5812')
  assert.equal('parentId' in out.params.tree, false)
  assert.deepEqual(out.params.tree.props.fill, { variable: 'theme-dark/bg/surface' })
  assert.equal(out.params.tree.children[0].props.fill, 'var:theme-dark/text/primary')
  assert.equal(tree.props.fill.variable, 'theme-dark:bg/surface', 'the caller\'s object is left alone')
  assert.deepEqual(out.aliased, [
    'tree.parentId → parentId',
    'variable "theme-dark:bg/surface" → "theme-dark/bg/surface"',
    'variable "theme-dark:text/primary" → "theme-dark/text/primary"',
  ])
  const bind = aliasParams('node.bind', { bindings: [{ node: '1:2', field: 'fill', variable: 'theme-dark:bg/surface' }, { node: '1:3', field: 'fill', variable: 'VariableID:1:9' }] }, { bindings: { type: 'json' } })
  assert.deepEqual(bind.params.bindings.map((row) => row.variable), ['theme-dark/bg/surface', 'VariableID:1:9'])
})
