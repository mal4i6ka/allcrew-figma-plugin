import test from 'node:test'
import assert from 'node:assert/strict'
import { planCreate } from '../src/canvas/create.ts'
import { gradientTransform } from '../src/canvas/props.ts'
import { captureDom } from './dom-capture.mjs'
import { prepareDom } from './dom-import.mjs'

// Recorded layout inputs, not an HTML parser. The browser supplies these boxes after
// wrapping and font selection; in particular the text rectangle is NOT its parent box.
const defaults = {
  display: 'block', visibility: 'visible', opacity: '1', transform: 'none', backgroundImage: 'none',
  boxShadow: 'none', filter: 'none', clipPath: 'none', overflowX: 'visible', overflowY: 'visible',
  borderTopLeftRadius: '0px', borderTopRightRadius: '0px', borderBottomLeftRadius: '0px', borderBottomRightRadius: '0px',
  flexDirection: 'row', flexWrap: 'nowrap', justifyContent: 'normal', alignItems: 'normal',
  fontSize: '16px', fontFamily: 'system-ui, sans-serif', fontStyle: 'normal', textDecorationLine: 'none',
  color: 'rgb(9, 12, 15)', objectFit: 'contain', objectPosition: '50% 50%',
}
const document = {
  defaultView: { getComputedStyle: (node, pseudo) => pseudo ? { content: 'none' } : node.css },
  createRange() {
    return {
      setStart(node, start) { this.node = node; this.start = start },
      setEnd(node, end) { this.end = end },
      getBoundingClientRect() { return this.node.rect },
      getClientRects() { return [this.node.first ?? this.node.rect] },
    }
  },
}
const rect = ([left, top, width, height]) => ({ left, top, width, height })
const words = (data, bounds, first) => ({ nodeType: 3, data, length: data.length, rect: rect(bounds), first: first && rect(first) })
function layer(localName, bounds, css = {}, childNodes = [], attributes = {}) {
  return {
    ownerDocument: document, nodeType: 1, localName, childNodes, children: childNodes.filter((child) => child.nodeType === 1),
    css: { ...defaults, ...css }, classList: [], id: attributes.id, getAttribute: (key) => attributes[key] ?? null,
    matches(selector) { return selector.split(',').includes(localName) },
    closest(selector) { return this.matches(selector) ? this : null },
    getBoundingClientRect: () => rect(bounds),
  }
}

async function capture(element) {
  const result = await captureDom(element)
  const problems = []
  const plan = prepareDom({snapshot:result})
  planCreate(plan.command.params.nodes[0], 'root', problems)
  assert.deepEqual(problems, [], 'the captured tree must be accepted by NODE_CREATE')
  return result
}

test('nested boxes retain local coordinates and measured line boxes, not the parent dimensions', async () => {
  const label = layer('span', [134, 72, 160, 72], {
    fontWeight: '600', lineHeight: '24px', letterSpacing: '-0.5px', textAlign: 'center', textDecorationLine: 'underline',
  }, [words('  One   two\nthree  ', [154, 84, 120, 40], [154, 84, 120, 16])])
  const { root, warnings } = await capture(layer('article', [100, 50, 250, 180], { backgroundColor: 'rgba(1, 2, 3, 0.5)' }, [label]))
  assert.deepEqual([root.props.x, root.props.y, root.props.fill], [0, 0, 'rgba(1, 2, 3, 0.5)'])
  const [span] = root.children
  assert.deepEqual([span.props.x, span.props.y], [34, 22])
  const text = span.children[0].props
  assert.deepEqual([text.x, text.y, text.width, text.height], [20, 8, 120, 48])
  assert.deepEqual([text.text, text.textAlign, text.textDecoration], ['One two three', 'CENTER', 'UNDERLINE'])
  assert.deepEqual([text.letterSpacing, text.lineHeight, text.fill], [-0.5, 24, 'rgb(9, 12, 15)'])
  assert.deepEqual(text.fontName, { family: 'Inter', style: 'Semi Bold' })
  assert.match(warnings.join(' '), /Inter/)
})

test('a wrapped paragraph uses its available line measure instead of the longest glyph run', async () => {
  const {root} = await capture(layer('p',[0,0,220,40],{paddingLeft:'16px',paddingRight:'20px',lineHeight:'20px'},
    [words('Several words wrapping onto a second line',[16,2,128,36],[16,2,128,16])]))
  const text = root.children[0].props
  assert.deepEqual([text.x,text.width,text.height],[16,184,40])
})

test('short captions can grow when the browser font is substituted, without shifting the button center', async () => {
  const {root} = await capture(layer('main',[0,0,390,200],{},[
    layer('button',[20,20,350,46],{textAlign:'center',paddingLeft:'15px',paddingRight:'15px'},
      [words('Calculate',[150,33,90,20])]),
    layer('label',[20,80,350,20],{},[words('From',[20,80,40,20])]),
  ]))
  const caption = root.children[0].children[0].props
  assert.equal(caption.x,15)
  assert.equal(caption.width,320)
  assert.equal(caption.textAlign,'CENTER')
  assert.equal(root.children[1].children[0].props.autoResize,'WIDTH_AND_HEIGHT')
  assert.equal(root.children[1].children[0].props.width,undefined)
  assert.equal(root.children[1].children[0].props.height,undefined)
})

// Evaluate the same inverse matrix the plugin sends to Figma. An angle that
// looks correct on a square can be very wrong on a rectangular layer.
function gradientAt(fill, x, y) {
  const [u, v] = gradientTransform(fill.from, fill.to, fill.gradient, fill.radiusY)
  const project = ([a, b, c]) => a * x + b * y + c
  return fill.gradient === 'LINEAR' ? project(u) : 2 * Math.hypot(project(u) - 0.5, project(v) - 0.5)
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`)

test('CSS paint order, corner keywords and numeric angles survive normalized gradient transforms', async () => {
  const { root, warnings } = await capture(layer('div', [50, 20, 300, 100], {
    backgroundColor: 'rgb(9, 8, 7)',
    backgroundImage: 'linear-gradient(45deg, rgba(10, 20, 30, 0.25), transparent), ' +
      'linear-gradient(to top right, rgb(255, 0, 0), rgb(0, 0, 255))',
  }))
  assert.deepEqual(warnings, [])
  const [base, diagonal, angle] = root.props.fill
  assert.equal(base, 'rgb(9, 8, 7)')
  assert.deepEqual(angle.stops, [
    { at: 0, color: '#0a141e', opacity: 0.25 }, { at: 1, color: '#000000', opacity: 0 },
  ])
  near(gradientAt(diagonal, 0, 0), 0.5)
  near(gradientAt(angle, 0, 0), 0.25)
  for (const fill of [angle, diagonal]) {
    near(gradientAt(fill, 0, 1), 0)
    near(gradientAt(fill, 1, 0), 1)
  }
})

test('a transparent crop samples the correct portion of an ancestor gradient', async () => {
  const child = layer('section',[110,20,100,50])
  child.parentElement = layer('main',[10,20,400,200],{
    backgroundImage:'linear-gradient(to right, #000000, #ffffff)',
  })
  const {root}=await capture(child)
  near(gradientAt(root.props.fill,0,0),0.25)
  near(gradientAt(root.props.fill,1,0),0.5)
})

test('linear stop fixup preserves hard transitions, implicit spacing and stops outside the box', async () => {
  const { root } = await capture(layer('div', [0, 0, 200, 80], {
    backgroundImage: 'linear-gradient(0.25turn, #000000 -25%, #ff0000, rgb(0 255 0 / 50%) 50px 75%, #0000ff 60%, #ffffff 125%)',
  }))
  const g = root.props.fill
  near(gradientAt(g, 0, 0.5), 1 / 6)
  near(gradientAt(g, 1, 0.5), 5 / 6)
  assert.deepEqual(g.stops.map(s => s.at), [0, 1 / 6, 1 / 3, 2 / 3, 2 / 3, 1])
  assert.deepEqual(g.stops[3], { at: 2 / 3, color: '#00ff00', opacity: 0.5 })
})

test('radial circle and ellipse use real pixel radii and the CSS positioning area', async () => {
  const { root, warnings } = await capture(layer('div', [0, 0, 240, 120], {
    paddingLeft: '40px', paddingTop: '20px', backgroundOrigin: 'content-box',
    backgroundImage: 'radial-gradient(circle closest-side at 25% 60%, rgb(0, 0, 0) 10px, transparent), ' +
      'radial-gradient(ellipse 50% 30% at calc(100% - 20px) 50%, #ffffff, #000000 200%)',
  }))
  assert.deepEqual(warnings, [])
  const [ellipse, circle] = root.props.fill
  near(gradientAt(circle, 90 / 240, 80 / 120), 0)
  near(gradientAt(circle, 130 / 240, 80 / 120), 1)
  near(gradientAt(circle, 90 / 240, 40 / 120), 1)
  near(circle.stops[0].at, 0.25)
  near(gradientAt(ellipse, 220 / 240, 70 / 120), 0)
  near(gradientAt(ellipse, 120 / 240, 70 / 120), 0.5)
  near(gradientAt(ellipse, 220 / 240, 100 / 120), 0.5)
})

test('negative radial stops clip at the centre without adding a dark or opaque fringe', async () => {
  const { root } = await capture(layer('div', [0, 0, 300, 100], {
    backgroundImage: 'radial-gradient(circle at right 30px bottom 20px, transparent -50%, color(srgb 1 0 0 / 0.8) 50%)',
  }))
  const fill = root.props.fill
  assert.deepEqual(fill.stops[0], { at: 0, color: '#ff0000', opacity: 0.4 })
  near(gradientAt(fill, 0.9, 0.8), 0)
  near(gradientAt(fill, 0, 0), 1)
})

test('serialized capture bounds huge gradients and handles cropped background positioning', async () => {
  const captureInPage = Function(`return (${captureDom.toString()})`)()
  const result = await captureInPage(layer('section', [0, 0, 200, 60], {
    backgroundImage: `linear-gradient(${Array(65).fill('#ff0000').join(',')}), linear-gradient(to right, #000000, #ffffff)`,
    backgroundSize: '200% 100%', backgroundPosition: '50% 0%',
  }))
  assert.match(result.warnings.join(' '), /oversized/)
  near(gradientAt(result.root.props.fill, 0, 0), 0.25)
  near(gradientAt(result.root.props.fill, 1, 0), 0.75)
})

test('multiple shadows retain CSS order, inset, signed spread and explicit opacity', async () => {
  const { root, warnings } = await capture(layer('article', [0, 0, 120, 80], {
    boxShadow: 'rgba(5, 17, 55, 0.12) -0.5px 2px 8px -2px, rgb(50, 0, 0) 0px 0px 0px 3px inset, ' +
      'inset 1px -1px rgba(20, 30, 40, 0.7), rgba(0, 0, 0, 0) 0px 0px 0px 0px',
  }))
  assert.deepEqual(warnings, [])
  assert.deepEqual(root.props.effects, [
    { shadow: 'drop', color: '#051137', opacity: 0.12, offset: [-0.5, 2], radius: 8, spread: -2 },
    { shadow: 'inner', color: '#320000', opacity: 1, offset: [0, 0], radius: 0, spread: 3 },
    { shadow: 'inner', color: '#141e28', opacity: 0.7, offset: [1, -1], radius: 0, spread: 0 },
  ])
})

test('unsupported paints and shadows do not expose URLs or discard independent layers', async () => {
  const result = await capture(layer('article', [0, 0, 180, 60], {
    backgroundColor: '#222222',
    backgroundImage: 'url("https://private.invalid/a),b"), radial-gradient(circle 0px, #000000, #ffffff), ' +
      'linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255)), repeating-linear-gradient(#ffffff, #000000)',
    boxShadow: 'unknown(private) 0px 1px, 0px 2px',
  }))
  assert.doesNotMatch(JSON.stringify(result), /private/)
  assert.match(result.warnings.join(' '), /gradient/)
  assert.match(result.warnings.join(' '), /shadow/)
  assert.deepEqual(result.root.props.fill.map(p => p.gradient ?? p), ['#222222', 'LINEAR'])
  near(gradientAt(result.root.props.fill[1], 0.5, 0.25), 0.25)
  assert.deepEqual(result.root.props.effects, [
    { shadow: 'drop', color: '#090c0f', opacity: 1, offset: [0, 2], radius: 0, spread: 0 },
  ])
})

test('a divider remains an editable bottom edge rather than a four-sided outline', async () => {
  const {root} = await capture(layer('header',[0,0,320,55],{
    borderBottomStyle:'solid',borderBottomColor:'#cccccc',borderBottomWidth:'1px',
  }))
  assert.equal(root.props.stroke,undefined)
  assert.deepEqual(root.children[0].props,{name:'border-bottom',fill:'#cccccc',x:0,y:54,width:320,height:1})
})

test('malformed requested variant does not accidentally select the design system default', async () => {
  const {root,warnings} = await capture(layer('div',[0,0,80,40],{},[],{
    id:'Button','data-figma-component':'Button','data-figma-variant':'{bad}',
  }))
  assert.equal(root.component,undefined)
  assert.equal(root.semanticName,undefined)
  assert.match(warnings.join(' '),/invalid Figma variant/)
})

test('logical text alignment follows writing direction and preformatted content stays intact', async () => {
  const labels = [['rtl', 'start'], ['rtl', 'end'], ['ltr', 'end'], ['ltr', 'justify']].map(([direction, textAlign]) =>
    layer('pre', [0, 0, 200, 80], { direction, textAlign, whiteSpace: 'pre', fontFamily: '"Open Sans", sans-serif', fontStyle: 'italic' },
      [words('  a  b\nc', [1, 1, 80, 40])]))
  const { root } = await capture(layer('article', [0, 0, 240, 400], {}, labels))
  const texts = root.children.map((label) => label.children[0].props)
  assert.deepEqual(texts.map((text) => text.textAlign), ['RIGHT', 'LEFT', 'RIGHT', 'JUSTIFIED'])
  assert.deepEqual(texts[0].fontName, { family: 'Open Sans', style: 'Italic' })
  assert.equal(texts[0].text, '  a  b\nc')
})

test('auto-layout accounts for the inside border and is only used when it explains every measured offset', async () => {
  const css = { display: 'flex', alignItems: 'center', columnGap: '8px', paddingLeft: '10px', paddingRight: '10px',
    borderTopLeftRadius: '6px', borderBottomRightRadius: '8px' }
  for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
    css[`border${side}Width`] = '1px'
    css[`border${side}Style`] = 'solid'
    css[`border${side}Color`] = 'rgb(80, 90, 100)'
  }
  const row = (left) => layer('div', [80, 30, 180, 60], css, [
    layer('div', [91, 50, 40, 20]), layer('div', [left, 40, 80, 40]),
  ])
  const { root } = await capture(row(139))
  assert.deepEqual(root.props.layout, { mode: 'HORIZONTAL', gap: 8, padding: [1, 11, 1, 11], primaryAxis: 'MIN', counterAxis: 'CENTER' })
  assert.deepEqual(root.props.cornerRadius, { topLeft: 6, topRight: 0, bottomRight: 8, bottomLeft: 0 })
  assert.deepEqual([root.props.stroke, root.props.strokeWeight, root.props.strokeAlign], ['rgb(80, 90, 100)', 1, 'INSIDE'])
  const fallback = await capture(row(150))
  assert.equal(fallback.root.props.layout, undefined)
  assert.equal(fallback.root.children[1].props.x, 70)
  assert.match(fallback.warnings.join(' '), /flex/)
})

test('display:contents contributes its children to the surrounding vertical stack without an empty wrapper', async () => {
  const { root } = await capture(layer('section', [100, 70, 170, 80], {
    display: 'flex', flexDirection: 'column', rowGap: '10px', alignItems: 'center',
  }, [
    layer('span', [0, 0, 0, 0], { display: 'contents' }, [
      layer('div', [135, 70, 100, 30]), layer('div', [125, 110, 120, 40]),
    ]),
  ]))
  assert.deepEqual(root.children.map(({ props }) => [props.x, props.y]), [[35, 0], [25, 40]])
  assert.deepEqual([root.props.layout.mode, root.props.layout.gap], ['VERTICAL', 10])
})

test('static SVG retains computed paint but no active content, references or arbitrary attributes', async () => {
  const bounds = [0, 0, 20, 20]
  const svg = layer('svg', bounds, {}, [
    layer('path', bounds, { fill: 'rgb(1, 2, 3)', stroke: 'none' }, [], { d: 'M0 0L20 20Z', onload: 'alert(1)' }),
    layer('script', bounds), layer('foreignObject', bounds), layer('use', bounds, {}, [], { href: 'https://private' }),
    layer('circle', bounds, { fill: 'url("https://private")', stroke: 'none' }, [], { r: '4', cx: '5" onclick="alert(1)' }),
  ], { viewBox: '0 0 20 20', onload: 'alert(1)' })
  const { root, warnings } = await capture(svg)
  assert.equal(root.kind, 'svg')
  assert.match(root.of, /viewBox="0 0 20 20"/)
  assert.match(root.of, /<path d="M0 0L20 20Z" fill="rgb\(1, 2, 3\)"/)
  assert.doesNotMatch(root.of, /script|foreignObject|onload|onclick|alert|href|url|private/)
  assert.match(warnings.join(' '), /SVG/)
})

test('images embed only canvas pixels; cross-origin denial never falls back to an image URL', async () => {
  const img = layer('img', [10, 15, 40, 25])
  Object.assign(img, { complete: true, naturalWidth: 80, naturalHeight: 50 })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2WQAAAAASUVORK5CYII='
  let tainted = false
  img.ownerDocument = { ...document, createElement(tag) {
    assert.equal(tag, 'canvas')
    return {
      getContext: () => ({ drawImage(source) { assert.equal(source, img) } }),
      toDataURL() {
        if (tainted) throw new DOMException('denied', 'SecurityError')
        return `data:image/png;base64,${png}`
      },
    }
  } }
  Object.defineProperty(img, 'src', { get() { throw new Error('must not read URL') } })
  assert.deepEqual((await capture(img)).root.props.fill, { image: { bytes: png }, scaleMode: 'FIT' })
  img.css.backgroundImage = 'linear-gradient(#123456, #abcdef)'
  const stack = (await capture(img)).root.props.fill
  assert.equal(stack[0].gradient, 'LINEAR')
  assert.deepEqual(stack[1], { image: { bytes: png }, scaleMode: 'FIT' })
  img.css.backgroundImage = 'none'
  tainted = true
  const denied = await capture(img)
  assert.equal(denied.root.props.fill, null)
  assert.match(denied.warnings.join(' '), /cross-origin/)
})

test('hidden and private form content never enters the capture or its warnings', async () => {
  const bounds = [0, 0, 100, 50]
  const secret = words('private value', bounds)
  const editable = layer('div', bounds, {}, [secret])
  editable.isContentEditable = true
  const { root, warnings } = await capture(layer('article', bounds, {}, [
    layer('textarea', bounds, {}, [secret], { id: 'private-id' }), editable,
    layer('div', bounds, { visibility: 'hidden' }, [secret]), layer('p', bounds, {}, [words('Visible', bounds)]),
  ]))
  assert.doesNotMatch(JSON.stringify({ root, warnings }), /private/)
  assert.equal(root.children.at(-1).children[0].props.text, 'Visible')
  assert.match(warnings.join(' '), /editable/)
})

test('over-budget or invisible selections are rejected, not silently imported as partial trees', async () => {
  const bounds = [0, 0, 40, 40]
  const box = layer('div', bounds)
  await assert.rejects(captureDom(layer('div', bounds, {}, Array(500).fill(box))), /500 layers/)
  await assert.rejects(captureDom(layer('p', bounds, {}, [words('x'.repeat(100001), bounds)])), /100,000/)
  await assert.rejects(captureDom(layer('div', bounds, { display: 'none' })), /visible/)
})
