import test from 'node:test'
import assert from 'node:assert/strict'
import { matchDomComponents } from './dom-components.mjs'
import { prepareDom } from './dom-import.mjs'

const component = { id: '1:1', key: 'button-key', name: 'Button', source: 'local', variants: 3 }
const label = { name: 'Label#1:4', type: 'TEXT', targets: [{ field: 'characters', path: 'Label', nodeId: '1:4' }] }
const button = {
  ...component, type: 'COMPONENT_SET', isVariantSet: true,
  defaultVariant: { id: '1:2', name: 'Size=M, State=Rest' },
  axes: [
    { name: 'Size', default: 'M', options: [{ value: 'M' }, { value: 'L' }] },
    { name: 'State', default: 'Rest', options: [{ value: 'Rest' }, { value: 'Busy' }] },
  ],
  variants: [
    { id: '1:2', values: { Size: 'M', State: 'Rest' } },
    { id: '1:3', values: { Size: 'L', State: 'Rest' } },
    { id: '1:5', values: { Size: 'M', State: 'Busy' } },
  ],
  properties: [label],
}
const frame = (name, children = []) => ({ kind: 'frame', props: { name, width: 120, height: 36 }, children })
const text = text => ({ kind: 'text', props: { name: 'Label', text } })
const action = (name, copy) => ({ ...frame(name, [text(copy)]), semanticName: name })

// The two read shapes the bridge unwraps, without a Figma window or a filesystem.
function reader({ components = [component], api = button, ...catalog } = {}) {
  return async (op, params) => {
    if (op === 'plugin.call' && params.command === 'COMPONENT_CATALOG') {
      return { replies: [{ type: 'COMPONENTS_FOUND', components, total: components.length, ...catalog }] }
    }
    if (op === 'component.api') return typeof api === 'function' ? api(params.nodeId) : api
    assert.fail(`unexpected operation ${op}`)
  }
}

test('opt-in only: strip hints even from nested nodes without touching the source snapshot', async () => {
  const source = { ...action('Button', 'Pay'), component: component.key, variant: { Size: 'L' } }
  const root = prepareDom({ snapshot: { root: frame('form', [source]) }, components: { auto: false } }).command.params.nodes[0]
  const result = await matchDomComponents(root, { auto: false }, () => assert.fail('unexpected read'))
  assert.deepEqual(result, { matched: [], skipped: [] })
  assert.deepEqual(root.children[0], frame('Button', [text('Pay')]))
  assert.equal(source.component, component.key)
  assert.deepEqual(source.variant, { Size: 'L' })
})

test('exact key at root chooses a real member, preserving placement and only the intended overrides', async () => {
  const root = { ...action('buy', ' Pay now '), component: component.key, variant: { Size: 'L' } }
  const placement = {
    x: -14.5, y: 0, opacity: 0.6, minWidth: 60, maxWidth: 240,
    gridCell: { row: 1, column: 2 }, gridSpan: { columns: 2 }, gridAlign: 'CENTER',
    sizing: { horizontal: 'FILL', vertical: 'FIXED' },
  }
  Object.assign(root.props, placement, { fill: '#fff', cornerRadius: 6, layout: { mode: 'HORIZONTAL' } })
  const { matched, skipped } = await matchDomComponents(root, true, reader())
  assert.deepEqual(root, {
    kind: 'instance', of: '1:3', props: {
      name: 'buy', width: 120, height: 36, ...placement, properties: { Size: 'L', 'Label#1:4': ' Pay now ' },
    },
  })
  assert.equal(matched[0].variantId, '1:3')
  assert.deepEqual(skipped, [])
})

test('semantic names match exactly, never by a generic layer name, substring, case, or fallback from a wrong marker', async () => {
  const root = frame('list', [action('Button', 'A'), action('button', 'B'), action('Button group', 'C'),
    frame('Button'), { ...frame('confirm'), component: 'missing', semanticName: 'confirm' }])
  const { matched } = await matchDomComponents(root, true, reader())
  assert.deepEqual(matched.map(item => item.path), ['root.children[0]'])
  assert.equal(root.children[0].of, '1:2')
  assert.deepEqual(root.children.slice(1).map(n => n.kind), ['frame', 'frame', 'frame', 'frame'])
})

test('repeated DOM names require an explicit mapping and retain distinct text on a shared signature', async () => {
  const actions = [action('Button', 'Save'), action('Button', 'Cancel')]
  const snapshot = { root: frame('form', actions) }
  const first = prepareDom({ snapshot, components: true }).command.params.nodes[0]
  const { skipped } = await matchDomComponents(first, true, reader())
  assert.deepEqual(first.children.map(n => n.kind), ['frame', 'frame'])
  assert.equal(skipped.length, 2)
  assert.ok(skipped.every(s => /Repeated DOM name/.test(s.reason)))
  const map = { Button: { component: component.id, variant: { State: 'Busy' }, textProperty: 'Label' } }
  for (const dryRun of [true, false]) {
    let reads = 0
    const root = prepareDom({ snapshot, components: { map }, dryRun }).command.params.nodes[0]
    await matchDomComponents(root, { map }, reader({ api: () => { reads++; return button } }))
    assert.equal(reads, 1)
    assert.deepEqual(root.children.map(n => [n.of, n.props.properties]), [
      ['1:5', { State: 'Busy', 'Label#1:4': 'Save' }], ['1:5', { State: 'Busy', 'Label#1:4': 'Cancel' }],
    ])
    assert.equal(actions[0].children[0].props.text, 'Save')
  }
})

test('a duplicated or partially discovered component name never wins by popularity; explicit keys still work', async () => {
  const sameName = { ...component, id: '8:1', key: 'other', used: 500 }
  for (const catalog of [{ components: [sameName, component] }, { sampled: true }, { truncated: true, total: 600 }]) {
    const root = frame('list', [action('Button', 'Go'), frame('placeholder')])
    const { skipped } = await matchDomComponents(root, { auto: true, map: { placeholder: component.key } }, reader(catalog))
    assert.equal(root.children[0].kind, 'frame')
    assert.match(skipped[0].reason, /Ambiguous|Incomplete/)
    assert.equal(root.children[1].of, '1:2')
  }
})

test('a measured empty placeholder can become a standalone component without a text property', async () => {
  const root = frame('placeholder')
  const carousel = { id: '3:4', key: 'carousel', name: 'Carousel' }
  const api = { ...carousel, type: 'COMPONENT', isVariantSet: false, axes: [], properties: [] }
  await matchDomComponents(root, { map: { placeholder: carousel.key } }, reader({ components: [carousel], api }))
  assert.deepEqual(root, { kind: 'instance', of: carousel.id, props: { name: 'placeholder', width: 120, height: 36 } })
})

test('reject unknown, conflicting, sparse and ambiguous variants instead of letting Figma pick a neighbour', async () => {
  for (const [variant, requested, api] of [
    [{ Size: 'l' }], [{ Color: 'Blue' }], [{ Size: 'L' }, { Size: 'M' }], [{ Size: 'L', State: 'Busy' }],
    [{ Size: 'L' }, undefined, { ...button, variants: [...button.variants, { id: '1:6', values: { Size: 'L', State: 'Rest' } }] }],
  ]) {
    const root = { ...action('pay', 'Continue'), variant }
    const map = { pay: { component: component.key, variant: requested } }
    const { skipped } = await matchDomComponents(root, { map }, reader({ api }))
    assert.match(skipped[0].reason, /variant/i)
    assert.deepEqual(root, frame('pay', [text('Continue')]))
  }
})

test('never drop images, additional text, nested content or copy without a unique wired TEXT property', async () => {
  const image = frame('image')
  image.props.fill = { image: { bytes: 'png' } }
  const cases = [image, frame('two', [text('Title'), text('Subtitle')]), frame('nested', [frame('icon')])]
  for (const root of cases) {
    const original = structuredClone(root)
    const { skipped } = await matchDomComponents(root, { map: { [root.props.name]: component.key } }, reader())
    assert.match(skipped[0].reason, /discard/)
    assert.deepEqual(root, original)
  }
  const duplicate = { ...label, name: 'Label#2:2' }
  const otherMemberOnly = { ...label, targets: [{ field: 'characters', variantId: '1:5' }] }
  for (const properties of [[], [{ ...label, targets: [] }], [otherMemberOnly], [label, duplicate]]) {
    const root = action('Button', 'Keep me')
    const { skipped } = await matchDomComponents(root, true, reader({ api: { ...button, properties } }))
    assert.match(skipped[0].reason, /TEXT property|characters target/)
    assert.deepEqual(root, frame('Button', [text('Keep me')]))
  }
  const root = action('Button', 'Only this slot')
  const map = { Button: { component: component.id, textProperty: duplicate.name } }
  await matchDomComponents(root, { map }, reader({ api: { ...button, properties: [label, duplicate] } }))
  assert.deepEqual(root.props.properties, { 'Label#2:2': 'Only this slot' })
})

test('reject unsafe component rules before reads and stale catalog entries before replacement', async () => {
  for (const value of ['true', { auto: 'yes' }, { map: [] }, { map: { Button: { component: 'Button', swap: 'foo' } } },
    { map: { Button: { component: 'Button', variant: { Size: { variable: 'size' } } } } }]) {
    await assert.rejects(matchDomComponents(action('Button', 'Pay'), value, () => assert.fail('unexpected read')), /components/)
  }
  const root = action('Button', 'Pay')
  const { skipped } = await matchDomComponents(root, true, reader({ api: { ...button, key: 'changed' } }))
  assert.match(skipped[0].reason, /identity/)
  assert.deepEqual(root, frame('Button', [text('Pay')]))
})

test('bound signature reads for a page with many different components, keeping remaining layers editable', async () => {
  const components = Array.from({ length: 18 }, (_, i) => ({ id: `1:${i}`, key: `key${i}`, name: `C${i}` }))
  const root = frame('root', components.map(c => ({ ...frame(c.name), component: c.key })))
  let calls = 0
  const api = id => {
    calls++
    return { ...components.find(c => c.id === id), type: 'COMPONENT', isVariantSet: false, axes: [], properties: [] }
  }
  const result = await matchDomComponents(root, true, reader({ components, api }))
  assert.equal(calls, 16)
  assert.equal(result.skipped.length, 2)
  assert.deepEqual(root.children.slice(-2), [frame('C16'), frame('C17')])
})
