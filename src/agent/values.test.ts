import test from 'node:test'
import assert from 'node:assert/strict'
import { describeColor, parseColor, rememberVariable, resolveModes, resolveVariable } from './values.ts'

/* ------------------------------------------------------------------ colour */

test('parseColor reads the hex forms an agent actually types', () => {
  assert.deepEqual(parseColor('#FFF'), { r: 1, g: 1, b: 1, a: 1 })
  assert.deepEqual(parseColor('FB5B0A'), parseColor('#fb5b0a'))
  assert.equal(parseColor('#000000FF')?.a, 1)
  assert.equal(parseColor('#00000080')?.a, 128 / 255)
})

test('parseColor reads the "hex at percent" form the variables panel shows', () => {
  const color = parseColor('#000000 40%')
  assert.equal(color?.a, 0.4)
  assert.equal(parseColor('#FB5B0A @ 25%')?.a, 0.25)
})

test('parseColor passes Figma’s own float shape straight through', () => {
  assert.deepEqual(parseColor({ r: 0, g: 0.5, b: 1 }), { r: 0, g: 0.5, b: 1, a: 1 })
  assert.equal(parseColor({ r: 0, g: 0, b: 0, a: 0.72 })?.a, 0.72)
})

test('parseColor refuses anything it cannot read rather than guessing', () => {
  assert.equal(parseColor('orange'), null)
  assert.equal(parseColor('#GGGGGG'), null)
  assert.equal(parseColor(42), null)
  assert.equal(parseColor(null), null)
})

test('describeColor states alpha as a percentage, matching how the token reads', () => {
  assert.equal(describeColor({ r: 1, g: 1, b: 1, a: 1 }), '#FFFFFF')
  assert.equal(describeColor({ r: 0, g: 0, b: 0, a: 0.4 }), '#000000 40%')
})

test('a colour survives a round trip through both forms', () => {
  const parsed = parseColor('#FB5B0A 64%')!
  assert.equal(describeColor(parsed), '#FB5B0A 64%')
})

/* ------------------------------------------------------------------- modes */

const collection = {
  name: 'One',
  defaultModeId: '510:0',
  modes: [
    { modeId: '510:0', name: 'Light' },
    { modeId: '510:1', name: 'Dark' },
  ],
} as unknown as VariableCollection

test('an omitted mode means the collection default, not every mode', () => {
  assert.deepEqual(resolveModes(collection, undefined), [{ modeId: '510:0', name: 'Light' }])
})

test('a mode resolves by name or by id, and "*" means all of them', () => {
  assert.deepEqual(resolveModes(collection, 'dark'), [{ modeId: '510:1', name: 'Dark' }])
  assert.deepEqual(resolveModes(collection, '510:1'), [{ modeId: '510:1', name: 'Dark' }])
  assert.equal(resolveModes(collection, '*').length, 2)
})

test('an unknown mode names the modes that do exist', () => {
  assert.throws(() => resolveModes(collection, 'Midnight'), /Light, Dark/)
})

test('a variable colour may be written as CSS or as the API colour object, flattened by Figma', (t) => {
  const calls: unknown[][] = []
  const global = globalThis as { figma?: unknown }
  global.figma = { util: { rgba: (...args: unknown[]) => { calls.push(args); return { r: 1, g: 0.5, b: 0, a: 0.4, sourceColor: {} } } } }
  t.after(() => {
    delete global.figma
  })
  // The variable holds plain RGBA: the authored space is not carried into the value.
  assert.deepEqual(parseColor('oklch(70% 0.2 50 / 0.4)'), { r: 1, g: 0.5, b: 0, a: 0.4 })
  assert.deepEqual(parseColor({ space: 'OKLCH', l: 0.7, c: 0.2, h: 50, alpha: 0.4 }), { r: 1, g: 0.5, b: 0, a: 0.4 })
  assert.deepEqual(calls, [['oklch(70% 0.2 50 / 0.4)'], [{ space: 'OKLCH', l: 0.7, c: 0.2, h: 50 }, 0.4]])
  assert.equal(parseColor({ space: 'OKLCH', r: 1, g: 0, b: 0 }), null)
})

test('a library variable already read off a layer is found by name without searching the libraries', async () => {
  const global = globalThis as { figma?: unknown }
  const previous = global.figma
  let librarySearches = 0
  const white = { id: 'VariableID:abc/1:2', name: 'White', remote: true }
  global.figma = {
    variables: {
      getLocalVariablesAsync: async () => [],
      getLocalVariableCollectionsAsync: async () => [],
      getVariableByIdAsync: async (id: string) => (id === white.id ? white : null),
    },
    teamLibrary: {
      getAvailableLibraryVariableCollectionsAsync: async () => {
        librarySearches++
        return []
      },
    },
  }
  try {
    rememberVariable(white)
    assert.equal(await resolveVariable('White'), white)
    assert.equal(librarySearches, 0)
    // The same name met with a second id is no longer a shortcut — it would be a guess.
    rememberVariable({ id: 'VariableID:def/1:3', name: 'White', remote: true })
    await assert.rejects(resolveVariable('White'), /no variable named "White"/)
    assert.equal(librarySearches, 1)
  } finally {
    global.figma = previous
  }
})

test('a variable named with its collection resolves as "Collection/name" and "Collection:name"', async () => {
  const global = globalThis as { figma?: unknown }
  const previous = global.figma
  const dark = { id: 'VariableID:1:1', name: 'bg/surface', variableCollectionId: 'C:dark' }
  const light = { id: 'VariableID:1:2', name: 'bg/surface', variableCollectionId: 'C:light' }
  global.figma = {
    variables: {
      getLocalVariablesAsync: async () => [dark, light],
      getLocalVariableCollectionsAsync: async () => [{ id: 'C:dark', name: 'theme-dark' }, { id: 'C:light', name: 'theme-light' }],
      getVariableCollectionByIdAsync: async (id: string) => ({ 'C:dark': { name: 'theme-dark' }, 'C:light': { name: 'theme-light' } })[id] ?? null,
      getVariableByIdAsync: async () => null,
    },
  }
  try {
    await assert.rejects(resolveVariable('bg/surface'), /exists in .* qualify it/)
    assert.equal(await resolveVariable('theme-dark/bg/surface'), dark)
    assert.equal(await resolveVariable('theme-dark:bg/surface'), dark, 'the form qwen wrote after reading collection "theme-dark"')
    assert.equal(await resolveVariable('Theme-Light : bg/surface'), light)
  } finally {
    global.figma = previous
  }
})
