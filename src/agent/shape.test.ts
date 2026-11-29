import test from 'node:test'
import assert from 'node:assert/strict'

import {
  compactJson,
  compactVariable,
  fitTreeDepth,
  flattenTree,
  groupByCollection,
  hexOf,
  jsonBytes,
  outlineTree,
  pageByBudget,
  pickModes,
  shapeTree,
} from './shape.ts'
import { OP_EDITORS } from './op-editors.ts'
import { ALL_OPS } from './ops.ts'
import { toManifest } from './protocol.ts'

const leaf = (id: string, text = 'Label') => ({
  id,
  name: `Text ${id}`,
  type: 'text',
  characters: text,
  position: { x: 0, y: 0 },
  sizing: { width: { mode: 'hug' }, height: { mode: 'hug' } },
  gridPlacement: null,
  componentPropertyReferences: {},
  warnings: [],
})

const frame = (id: string, children: unknown[]) => ({
  id,
  name: `Frame ${id}`,
  type: 'container',
  position: { x: 0, y: 0 },
  sizing: { width: { mode: 'fixed', value: 375 }, height: { mode: 'hug' } },
  gridPlacement: null,
  componentPropertyReferences: {},
  warnings: [],
  component: null,
  layout: {
    kind: 'flex',
    direction: 'column',
    wrap: false,
    gap: 0,
    justifyContent: 'flex-start',
    alignItems: 'center',
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
  },
  appearance: { radius: { token: 'radius/md', value: 8 }, opacity: { value: 0.5 } },
  children,
})

const screen = frame('1', [frame('2', [leaf('3'), leaf('4')]), frame('5', [frame('6', [leaf('7')])]), leaf('8')])

test('compact drops empty slots, default layout values and the literal beside a token', () => {
  const compact = compactJson(screen) as Record<string, any>
  assert.equal('gridPlacement' in compact, false)
  assert.equal('warnings' in compact, false)
  assert.equal('componentPropertyReferences' in compact, false)
  assert.equal('component' in compact, false)
  assert.deepEqual(compact.layout, { kind: 'flex', direction: 'column', alignItems: 'center' })
  assert.deepEqual(compact.appearance.radius, { token: 'radius/md' }, 'the variable is the answer')
  assert.deepEqual(compact.appearance.opacity, { value: 0.5 }, 'a literal with no token keeps its value')
  assert.equal(compact.children.length, 3, 'order and count kept')
  assert.ok(jsonBytes(compact) < jsonBytes(screen) * 0.7)
})

test('a depth cut says how much is behind each cut node', () => {
  const cut = shapeTree(screen as any, { depth: 1 }) as any
  assert.equal(cut.children.length, 3)
  assert.deepEqual(cut.children[0].more, { children: 2, nodes: 2 })
  assert.deepEqual(cut.children[1].more, { children: 1, nodes: 2 })
  assert.equal('children' in cut.children[0], false)
  assert.equal(cut.children[2].more, undefined, 'a leaf has nothing behind it')
})

test('fields keep id, name and type plus what was asked for', () => {
  const only = shapeTree(screen as any, { fields: ['characters'] }) as any
  assert.deepEqual(Object.keys(only).sort(), ['children', 'id', 'name', 'type'])
  assert.deepEqual(Object.keys(only.children[2]).sort(), ['characters', 'id', 'name', 'type'])
})

test('a tree over budget is cut to the deepest depth that fits', () => {
  const full = jsonBytes(shapeTree(screen as any))
  const fitted = fitTreeDepth(screen as any, Math.floor(full * 0.6))
  assert.equal(fitted.cut, true)
  assert.ok(jsonBytes(fitted.tree) <= full * 0.6)
  assert.ok(fitted.depth !== undefined && fitted.depth < 3)
  assert.equal(fitTreeDepth(screen as any, full + 10).cut, false)
})

test('the outline is ids, names, types, sizes and text — enough to pick a node', () => {
  const outline = outlineTree(compactJson(screen) as any, 1) as any
  assert.equal(outline.size, '375×hug')
  assert.deepEqual(Object.keys(outline.children[2]).sort(), ['id', 'name', 'size', 'text', 'type'])
  assert.deepEqual(outline.children[1].more, { children: 1, nodes: 2 })
})

test('flat pages walk the tree in preorder with parent ids until the last page', () => {
  const list = flattenTree(screen as any)
  assert.deepEqual(list.map((n) => n.id), ['1', '2', '3', '4', '5', '6', '7', '8'])
  assert.equal(list[2].parent, '2')
  assert.equal(list[0].childCount, 3)
  const seen: unknown[] = []
  let offset: number | undefined = 0
  for (let guard = 0; guard < 20 && offset !== undefined; guard++) {
    const page = pageByBudget(list, { offset, maxBytes: 700 })
    assert.ok(page.items.length > 0, 'a page always moves')
    seen.push(...page.items.map((n) => n.id))
    offset = page.nextOffset
  }
  assert.deepEqual(seen, ['1', '2', '3', '4', '5', '6', '7', '8'])
})

const collection = {
  id: 'C:1',
  name: 'Theme',
  defaultModeId: 'm1',
  modes: [
    { modeId: 'm1', name: 'Light' },
    { modeId: 'm2', name: 'Dark' },
  ],
}
const primitive = { id: 'C:2', name: 'Palette', defaultModeId: 'p1', modes: [{ modeId: 'p1', name: 'Value' }] }
const white = {
  id: 'V:1',
  key: 'k1',
  name: 'gray/0',
  collectionId: 'C:2',
  scopes: ['ALL_SCOPES'],
  resolvedType: 'COLOR',
  valuesByMode: { p1: { r: 1, g: 1, b: 1, a: 1 } },
}
const surface = {
  id: 'V:2',
  key: 'k2',
  name: 'surface/default',
  collectionId: 'C:1',
  scopes: ['FRAME_FILL'],
  resolvedType: 'COLOR',
  valuesByMode: { m1: { type: 'VARIABLE_ALIAS', id: 'V:1' }, m2: { r: 0, g: 0, b: 0, a: 0.5 } },
  description: 'Page background',
}
const names = new Map([
  ['V:1', 'gray/0'],
  ['V:2', 'surface/default'],
])

test('a compact variable: mode names, hex, aliases by name, no key, scopes only when narrowed', () => {
  const shaped = compactVariable(surface, collection.modes, (id) => names.get(id))
  assert.deepEqual(shaped, {
    id: 'V:2',
    name: 'surface/default',
    type: 'COLOR',
    values: { Light: { ref: 'gray/0' }, Dark: '#00000080' },
    description: 'Page background',
    scopes: ['FRAME_FILL'],
  })
  assert.deepEqual(compactVariable(white, primitive.modes, (id) => names.get(id)), {
    id: 'V:1',
    name: 'gray/0',
    type: 'COLOR',
    value: '#FFFFFF',
  }, 'one mode: a value, not a map of one; ALL_SCOPES is the default and goes')
})

test('the mode filter picks by name or id, and resolved values appear only where an alias was followed', () => {
  const dark = pickModes(collection, ['dark'])
  assert.deepEqual(dark, [{ modeId: 'm2', name: 'Dark' }])
  assert.deepEqual(pickModes(collection, ['m1']).map((m) => m.name), ['Light'])
  const shaped = compactVariable(surface, collection.modes, (id) => names.get(id), {
    m1: { value: { r: 1, g: 1, b: 1, a: 1 }, resolvedType: 'COLOR' },
    m2: { value: { r: 0, g: 0, b: 0, a: 0.5 }, resolvedType: 'COLOR' },
  })
  assert.deepEqual(shaped.values, { Light: { ref: 'gray/0', value: '#FFFFFF' }, Dark: '#00000080' }, 'the value sits inside the reference')
  assert.equal('resolved' in shaped, false, 'no second map beside the values')
  const plain = compactVariable(white, primitive.modes, (id) => names.get(id), { p1: { value: { r: 1, g: 1, b: 1, a: 1 } } })
  assert.equal(plain.value, '#FFFFFF', 'no alias, nothing new to say')
  const broken = compactVariable(surface, collection.modes, (id) => names.get(id), { m1: { error: 'Broken alias: V:1' } })
  assert.deepEqual(broken.values.Light, { ref: 'gray/0', error: 'Broken alias: V:1' })
})

test('variables are grouped under their collection, which is named once', () => {
  const grouped = groupByCollection([collection, primitive], [white, surface], (c) => c.modes, (v, modes) =>
    compactVariable(v, modes, (id) => names.get(id))
  ) as any[]
  assert.deepEqual(grouped.map((c) => [c.name, c.modes, c.defaultMode, c.variables.length]), [
    ['Theme', ['Light', 'Dark'], 'Light', 1],
    ['Palette', ['Value'], undefined, 1],
  ])
  assert.equal(hexOf({ r: 1, g: 0, b: 0 }), '#FF0000')
})

test('every op the editor table names exists, and the manifest carries its editors', () => {
  const known = new Set(ALL_OPS.map((op) => op.name))
  for (const name of Object.keys(OP_EDITORS)) assert.ok(known.has(name), `${name} is not an op`)
  const manifest = toManifest(ALL_OPS)
  assert.deepEqual(manifest.find((op) => op.name === 'figjam.timer')?.editors, ['figjam'])
  assert.equal(manifest.find((op) => op.name === 'design.ir')?.editors, undefined, 'unlisted means every editor')
})
