import test from 'node:test'
import assert from 'node:assert/strict'

import { normaliseJsx } from './jsx-normalise.ts'

test('types in any case and spelling, bare text wrapped, node-vocabulary layout translated', () => {
  const { tree, fixes } = normaliseJsx({
    type: 'FRAME',
    props: { name: 'Card', layout: { mode: 'VERTICAL', itemSpacing: 8, padding: 16 }, fills: [{ type: 'SOLID', color: '#FFFFFF' }] },
    children: ['Title', { type: 'auto-layout', props: { layoutMode: 'HORIZONTAL', paddingLeft: 4, paddingRight: 4 }, children: [{ type: 'TEXT', props: { text: 'Go' } }] }],
  })
  assert.deepEqual(tree, {
    type: 'AutoLayout',
    props: { name: 'Card', direction: 'vertical', spacing: 8, padding: 16, fill: '#FFFFFF' },
    children: [
      { type: 'Text', children: ['Title'] },
      {
        type: 'AutoLayout',
        props: { direction: 'horizontal', padding: { top: 0, right: 4, bottom: 0, left: 4 } },
        children: [{ type: 'Text', children: ['Go'] }],
      },
    ],
  })
  for (const said of [/tree\.type "FRAME" → Frame/, /layout \{…\}/, /Frame with layout → AutoLayout/, /children\[0\]: text → Text/, /"auto-layout" → AutoLayout/, /"TEXT" → Text/]) {
    assert.match(fixes.join('\n'), said)
  }
})

test('a variable named on a prop becomes a binding at that node\'s place in the built tree', () => {
  const { tree, bindings } = normaliseJsx({
    type: 'AutoLayout',
    props: { fill: { variable: 'bg/surface' }, cornerRadius: 'var:radius/md' },
    children: [
      { type: 'Text', props: { fill: 'var(text/primary)' }, children: ['A'] },
      { type: 'Fragment', children: [{ type: 'Rectangle' }, { type: 'Rectangle', props: { fill: { variable: 'accent' } } }] },
    ],
  })
  assert.deepEqual(
    bindings.map(({ path, field, variable }) => ({ path, field, variable })),
    [
      { path: [], field: 'fill', variable: 'bg/surface' },
      { path: [], field: 'cornerRadius', variable: 'radius/md' },
      { path: [0], field: 'fill', variable: 'text/primary' },
      { path: [2], field: 'fill', variable: 'accent' },
    ],
    'a Fragment adds its children to the parent\'s count'
  )
  const root = tree as { props: Record<string, unknown> }
  assert.equal(root.props.fill, '#000000', 'a paint keeps a placeholder to bind to')
  assert.equal('cornerRadius' in root.props, false, 'a scalar is left to the binding')
})

test('what cannot be read as anything still fails, naming where', () => {
  assert.throws(() => normaliseJsx({ type: 'Div' }), /tree\.type must be one of: AutoLayout/)
  assert.throws(() => normaliseJsx({ type: 'Frame', children: [{ type: 'Div' }] }), /tree\.children\[0\]\.type must be one of/)
  assert.throws(() => normaliseJsx({ type: 'Text', props: [1] }), /tree\.props must be an object/)
})

test('a valid tree passes through unchanged, with no fixes', () => {
  const input = { type: 'AutoLayout', props: { direction: 'vertical', padding: 8 }, children: [{ type: 'Text', children: ['Hi'] }] }
  const { tree, fixes, bindings } = normaliseJsx(input)
  assert.deepEqual(tree, input)
  assert.deepEqual(fixes, [])
  assert.deepEqual(bindings, [])
})

test('sizes grouped in `sizing`, and size words, read as the widget\'s width and height', () => {
  const { tree, fixes } = normaliseJsx({
    type: 'Frame',
    props: { layout: { mode: 'vertical', padding: 16 }, sizing: { width: 320, height: 'hug' } },
    children: [{ type: 'Rectangle', props: { width: 'fill', height: '4px' } }],
  }) as { tree: any; fixes: string[] }
  assert.equal(tree.type, 'AutoLayout')
  assert.equal(tree.props.width, 320)
  assert.equal(tree.props.height, 'hug-contents')
  assert.equal('sizing' in tree.props, false)
  assert.deepEqual([tree.children[0].props.width, tree.children[0].props.height], ['fill-parent', 4])
  assert.ok(fixes.some((fix) => /sizing \{…\} → width\/height/.test(fix)))
})
