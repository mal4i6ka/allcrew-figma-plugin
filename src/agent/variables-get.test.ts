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

function install() {
  ;(globalThis as { figma?: unknown }).figma = {
    variables: {
      getLocalVariableCollectionsAsync: async () => [theme, palette],
      getLocalVariablesAsync: async () => [...semantic, ...ramp],
      getVariableByIdAsync: async (id: string) => (id === 'V:lib' ? { id, name: 'library/ink' } : null),
    },
  }
}

const op = OPS_BY_NAME.get('variables.get')!
const run = (params: Record<string, unknown> = {}) => op.run(validateParams(op.params, params) as Record<string, unknown>) as Promise<any>

test('compact by default: grouped by collection, mode names, hex, aliases by name — even into a library', async () => {
  install()
  const answer = await run({ maxBytes: 0 })
  assert.equal(answer.total, 61)
  assert.equal(answer.truncated, false)
  const [themeOut, paletteOut] = answer.collections
  assert.deepEqual(themeOut.modes, ['Light', 'Dark'])
  assert.deepEqual(themeOut.variables[0].values, { Light: { ref: 'gray/590' }, Dark: { ref: 'library/ink' } })
  assert.equal(paletteOut.variables[0].value, '#000000')
  assert.equal('key' in paletteOut.variables[0], false)
  assert.equal('valuesByMode' in paletteOut.variables[0], false)
})

test('modes, collection and name filter before anything is read out', async () => {
  install()
  const dark = await run({ modes: ['Dark'], maxBytes: 0 })
  assert.deepEqual(dark.collections[0].modes, ['Dark'])
  assert.deepEqual(dark.collections[0].variables[0].value, { ref: 'library/ink' }, 'one mode left: its value, the collection says which')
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
