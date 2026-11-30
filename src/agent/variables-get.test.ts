/*
 * variables.get end to end over a fake `figma.variables`: compact by default, filtered before
 * anything is read out, and paged by cursor under a byte budget.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { OPS_BY_NAME } from './ops.ts'
import { validateParams } from './protocol.ts'

const theme = { id: 'C:1', name: 'Theme', defaultModeId: 'm1', modes: [{ modeId: 'm1', name: 'Light' }, { modeId: 'm2', name: 'Dark' }] }
const palette = { id: 'C:2', name: 'Palette', defaultModeId: 'p1', modes: [{ modeId: 'p1', name: 'Value' }] }
const ramp = Array.from({ length: 60 }, (_, i) => ({
  id: `V:p${i}`,
  key: `kp${i}`,
  name: `gray/${i * 10}`,
  variableCollectionId: 'C:2',
  scopes: ['ALL_SCOPES'],
  resolvedType: 'COLOR',
  valuesByMode: { p1: { r: i / 60, g: i / 60, b: i / 60, a: 1 } },
  description: '',
  hiddenFromPublishing: false,
  codeSyntax: {},
}))
const semantic = [
  {
    id: 'V:s1',
    key: 'ks1',
    name: 'surface/default',
    variableCollectionId: 'C:1',
    scopes: ['FRAME_FILL'],
    resolvedType: 'COLOR',
    valuesByMode: { m1: { type: 'VARIABLE_ALIAS', id: 'V:p59' }, m2: { type: 'VARIABLE_ALIAS', id: 'V:lib' } },
    description: 'Page background',
    hiddenFromPublishing: false,
    codeSyntax: {},
  },
]

const library = {
  id: 'V:lib',
  name: 'library/ink',
  variableCollectionId: 'C:lib',
  resolvedType: 'COLOR',
  valuesByMode: { libmode: { r: 0.1, g: 0.2, b: 0.3, a: 1 } },
}
let lookups = 0
function install() {
  lookups = 0
  const byId = new Map<string, unknown>([...semantic, ...ramp, library].map((v) => [v.id, v]))
  ;(globalThis as { figma?: unknown }).figma = {
    variables: {
      getLocalVariableCollectionsAsync: async () => [theme, palette],
      getLocalVariablesAsync: async () => [...semantic, ...ramp],
      getVariableByIdAsync: async (id: string) => {
        lookups++
        return byId.get(id) ?? null
      },
      getVariableCollectionByIdAsync: async (id: string) =>
        id === 'C:lib' ? { id, defaultModeId: 'libmode' } : id === 'C:2' ? palette : id === 'C:1' ? theme : null,
    },
  }
}

const op = OPS_BY_NAME.get('variables.get')!
const run = (params: Record<string, unknown> = {}) => op.run(validateParams(op.params, params) as Record<string, unknown>) as Promise<any>

test('compact by default: grouped by collection, mode names, hex, aliases by name — even into a library', async () => {
  install()
  const answer = await run({ maxBytes: 0 })
  assert.equal(answer.total, 61)
  assert.equal('truncated' in answer, false, 'op paging never says truncated — that word is the MCP cut')
  assert.match(answer.next, /^nothing — 61 of 61 variables/)
  const [themeOut, paletteOut] = answer.collections
  assert.deepEqual(themeOut.modes, ['Light', 'Dark'])
  assert.deepEqual(
    themeOut.variables[0].values,
    { Light: { ref: 'gray/590', value: '#FBFBFB' }, Dark: { ref: 'library/ink', value: '#1A334D' } },
    'a colour alias comes with the hex it renders — no second call to find it'
  )
  assert.equal(answer.complete, true, 'said outright: nothing left to re-check')
  assert.equal(paletteOut.variables[0].value, '#000000')
  assert.equal('key' in paletteOut.variables[0], false)
  assert.equal('valuesByMode' in paletteOut.variables[0], false)
})

test('modes, collection and name filter before anything is read out', async () => {
  install()
  const dark = await run({ modes: ['Dark'], maxBytes: 0, resolve: false })
  assert.deepEqual(dark.collections[0].modes, ['Dark'])
  assert.deepEqual(dark.collections[0].variables[0].value, { ref: 'library/ink' }, 'one mode left: its value; resolve: false leaves the bare ref')
  assert.deepEqual(dark.collections[1].modes, ['Value'], 'a collection without the mode keeps its own')
  const grays = await run({ collection: 'Palette', name: 'GRAY/59', maxBytes: 0 })
  assert.equal(grays.total, 1, 'substring, case-insensitive: gray/590 only')
  assert.equal(grays.collections.length, 1)
  await assert.rejects(run({ modes: ['Sepia'] }), /no mode "Sepia".*Theme \(Light, Dark\)/)
})

test('a budget pages the list by cursor, every variable exactly once', async () => {
  install()
  const seen: string[] = []
  let cursor: number | undefined = 0
  let pages = 0
  while (cursor !== undefined && pages < 50) {
    const page = await run({ cursor, maxBytes: 1500 })
    assert.ok(JSON.stringify(page).length < 2600, `page ${pages} is ${JSON.stringify(page).length} bytes`)
    for (const c of page.collections) for (const v of c.variables) seen.push(v.name)
    cursor = page.nextCursor
    pages++
  }
  assert.ok(pages > 2)
  assert.equal(seen.length, 61)
  assert.equal(new Set(seen).size, 61)
})

test('format: "full" keeps the raw shape, with the mode filter applied', async () => {
  install()
  const full = await run({ format: 'full', modes: ['Light'], maxBytes: 0 })
  assert.equal(full.variables[0].collectionId, 'C:1')
  assert.deepEqual(Object.keys(full.variables[0].valuesByMode), ['m1'])
  assert.equal(full.collections.length, 2)
})

test('only colour aliases are resolved by default, and only once each', async () => {
  install()
  await run({ collection: 'Palette', maxBytes: 0 })
  assert.equal(lookups, 0, 'a primitive ramp has no aliases: nothing is looked up')
  const paged = await run({ maxBytes: 1500 })
  assert.equal(paged.complete, false)
  assert.equal(typeof paged.nextCursor, 'number')
})

test('paging names the op, not allcrew_channel_more', async () => {
  install()
  const paged = await run({ maxBytes: 1500 })
  assert.match(paged.next, /variables\.get again with params\.cursor: \d+ .*not allcrew_channel_more/)
})

test('format: "tokens" is name → value per mode with aliases followed, and the same as CSS', async () => {
  install()
  const answer = await run({ format: 'tokens', collection: 'Theme', maxBytes: 0 })
  assert.deepEqual(answer.collections, [
    { name: 'Theme', modes: { Light: { 'surface/default': '#FBFBFB' }, Dark: { 'surface/default': '#1A334D' } } },
  ])
  assert.match(answer.css, /:root \{\n  --surface-default: #FBFBFB;\n\}/)
  assert.match(answer.css, /\[data-mode="Dark"\] \{\n  --surface-default: #1A334D;/)
  assert.equal(answer.complete, true)
  assert.equal(answer.unresolved, undefined)
})

/* A library alias whose lookup never answers (its library stopped publishing it), or a Figma app
 * that lost its server: the compact default looks those up on its own, so it must not wait on
 * them or fail on them. An explicit `resolve: true` keeps the old contract. */
function installUnreachable(mode: 'hang' | 'offline') {
  install()
  const figma = (globalThis as { figma: { variables: Record<string, unknown> } }).figma
  const original = figma.variables.getVariableByIdAsync as (id: string) => Promise<unknown>
  figma.variables.getVariableByIdAsync = (id: string) => {
    if (mode === 'offline') return Promise.reject(new Error('Unable to establish connection to Figma after 10 seconds'))
    return id === 'V:lib' ? new Promise(() => {}) : original(id)
  }
}

test('a library alias that never answers: the compact read still answers, counted, the alias left as a ref', async () => {
  installUnreachable('hang')
  const started = Date.now()
  const answer = await run({ maxBytes: 0 })
  assert.ok(Date.now() - started < 6_000, `answered in ${Date.now() - started} ms`)
  assert.ok(answer.unreached >= 1, 'the lookups it gave up on are counted')
  assert.equal(typeof answer.unreachedNote, 'string')
  const values = answer.collections[0].variables[0].values
  assert.deepEqual(values.Dark, { ref: 'V:lib' }, 'the unanswered alias stays a bare ref')
  assert.deepEqual(values.Light, { ref: 'gray/590', value: '#FBFBFB' }, 'a local alias still resolves to hex')
})

test('Figma offline: the compact read answers from the local snapshot; resolve: true still throws', async () => {
  installUnreachable('offline')
  const answer = await run({ maxBytes: 0 })
  assert.equal(answer.total, 61)
  assert.equal(answer.collections[1].variables[0].value, '#000000')
  assert.ok(answer.unreached >= 1)
  const tokens = await run({ format: 'tokens', collection: 'Theme', maxBytes: 0 })
  assert.ok(tokens.unreached >= 1, 'tokens says so too')
  await assert.rejects(run({ resolve: true, maxBytes: 0 }), /Unable to establish connection/)
})
