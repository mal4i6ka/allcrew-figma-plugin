/**
 * node.fromJsx, forgiving: the tree a small model writes, read as the tree it meant.
 *
 * Measured on the -agentic-dev card task, qwen3.5:9b wrote `type: "FRAME"`, put a bare string
 * inside an AutoLayout, and described layout in the NODE vocabulary (`layout: { mode,
 * itemSpacing, padding }`) — each a refusal from Figma's JSX runtime, each a round trip spent
 * learning a spelling. Haiku created the card fine and then lost it in node.bind: it re-read the
 * node, decided the binding had not taken, and deleted and rebuilt the card twice. So a tree may
 * also bind variables where it sets them — `fill: { variable: "bg/surface" }` or
 * `fill: "var:bg/surface"` — and they are bound in the same call.
 *
 * Pure: the op turns the result into nodes and bindings; this only reads the JSON. Every
 * change it makes is listed in `fixes`, so an answer says what was read differently.
 */

/** The elements Figma's JSX runtime builds — the same ones a widget renders. */
export const JSX_ELEMENTS = ['AutoLayout', 'Frame', 'Text', 'Rectangle', 'Ellipse', 'Image', 'SVG', 'Line', 'Span', 'Fragment'] as const

export interface JsxElement {
  type: string
  props?: Record<string, unknown>
  children?: unknown[]
}

/** A variable named in the tree: bind `variable` to `field` on the node at `path` (child indexes
 * from the created root, as Figma lays the nodes out). */
export interface JsxBinding {
  path: number[]
  field: string
  variable: string
  where: string
}

export interface NormalisedJsx {
  tree: unknown
  fixes: string[]
  bindings: JsxBinding[]
}

const TYPE_ALIASES: Record<string, string> = {
  autolayout: 'AutoLayout',
  stack: 'AutoLayout',
  vstack: 'AutoLayout',
  hstack: 'AutoLayout',
  frame: 'Frame',
  text: 'Text',
  rectangle: 'Rectangle',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  circle: 'Ellipse',
  image: 'Image',
  svg: 'SVG',
  vector: 'SVG',
  line: 'Line',
  span: 'Span',
  fragment: 'Fragment',
}

/** Elements that become a node with children of their own. */
const CONTAINERS = new Set(['AutoLayout', 'Frame'])
/** Elements whose children are text, not nodes. */
const TEXTUAL = new Set(['Text', 'Span'])

/** Widget prop → node.bind field, for the props a variable may be named on. */
const BINDABLE_PROPS: Record<string, string> = {
  fill: 'fill',
  stroke: 'stroke',
  cornerRadius: 'cornerRadius',
  spacing: 'itemSpacing',
  padding: 'padding',
  opacity: 'opacity',
  width: 'width',
  height: 'height',
}
/** Paint props need a paint to bind to: they keep a placeholder colour until the binding lands. */
const PAINT_PROPS = new Set(['fill', 'stroke'])

/** `{ variable: "x" }`, `{ $variable: "x" }`, `{ var: "x" }` or `"var:x"` → "x". */
function variableOf(value: unknown): string | null {
  if (typeof value === 'string') {
    const m = /^\s*var\s*[:(]\s*([^)]+?)\s*\)?\s*$/i.exec(value)
    return m ? m[1] : null
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as Record<string, unknown>
    const name = v.variable ?? v.$variable ?? v.var ?? v.token
    return typeof name === 'string' && name.trim() ? name.trim() : null
  }
  return null
}

function direction(value: unknown): string | undefined {
  const v = String(value ?? '').toLowerCase()
  if (v === 'vertical' || v === 'column' || v === 'col' || v === 'v') return 'vertical'
  if (v === 'horizontal' || v === 'row' || v === 'h') return 'horizontal'
  return undefined
}

/** A solid paint, a fills array of one, or a hex — as the widget's `fill`. */
function paintOf(value: unknown): unknown {
  const first = Array.isArray(value) ? value[0] : value
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    const paint = first as Record<string, unknown>
    if (variableOf(paint)) return paint
    if (typeof paint.color === 'string') return paint.color
    if (paint.color && typeof paint.color === 'object') return paint
  }
  return first
}

/** Node-vocabulary props → the widget's, in place. Returns the renames made. */
function translateProps(type: string, props: Record<string, unknown>): string[] {
  const fixes: string[] = []
  const move = (from: string, to: string, value: unknown = props[from]) => {
    delete props[from]
    if (value === undefined || to in props) return
    props[to] = value
    fixes.push(`${from} → ${to}`)
  }
  const layout = props.layout
  if (layout && typeof layout === 'object' && !Array.isArray(layout)) {
    const l = layout as Record<string, unknown>
    delete props.layout
    const dir = direction(l.mode ?? l.layoutMode ?? l.direction)
    if (dir && !('direction' in props)) props.direction = dir
    const gap = l.itemSpacing ?? l.spacing ?? l.gap
    if (gap !== undefined && !('spacing' in props)) props.spacing = gap
    const pad = l.padding ?? paddingOf(l)
    if (pad !== undefined && !('padding' in props)) props.padding = pad
    for (const [from, to] of [
      ['primaryAxisAlignItems', 'horizontalAlignItems'],
      ['counterAxisAlignItems', 'verticalAlignItems'],
    ] as const) {
      if (l[from] !== undefined && !(to in props)) props[to] = String(l[from]).toLowerCase()
    }
    fixes.push('layout {…} → direction/spacing/padding')
  }
  // `sizing: { width: 320, height: "hug" }` — sizes grouped the way a layout panel shows them.
  const sizing = props.sizing
  if (sizing && typeof sizing === 'object' && !Array.isArray(sizing)) {
    delete props.sizing
    const s = sizing as Record<string, unknown>
    for (const axis of ['width', 'height'] as const) {
      const value = s[axis] ?? s[axis === 'width' ? 'horizontal' : 'vertical']
      if (value !== undefined && !(axis in props)) props[axis] = sizeOf(value)
    }
    fixes.push('sizing {…} → width/height')
  }
  for (const axis of ['width', 'height'] as const) {
    if (axis in props) {
      const size = sizeOf(props[axis])
      if (size !== props[axis] && variableOf(props[axis]) === null) {
        fixes.push(`${axis}: ${JSON.stringify(props[axis])} → ${JSON.stringify(size)}`)
        props[axis] = size
      }
    }
  }
  if ('layoutMode' in props) move('layoutMode', 'direction', direction(props.layoutMode))
  if ('flexDirection' in props) move('flexDirection', 'direction', direction(props.flexDirection))
  if (typeof props.direction === 'string' && direction(props.direction) && props.direction !== direction(props.direction)) {
    props.direction = direction(props.direction)
  }
  for (const from of ['itemSpacing', 'gap']) if (from in props) move(from, 'spacing')
  const pad = paddingOf(props)
  if (pad !== undefined && !('padding' in props)) {
    props.padding = pad
    fixes.push('padding* → padding')
  }
  for (const key of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'paddingHorizontal', 'paddingVertical']) delete props[key]
  for (const from of ['fills', 'backgroundColor', 'background', 'color']) {
    // On Text, `fill` is the text colour and `color` is what a model calls it.
    if (from in props && (from !== 'color' || TEXTUAL.has(type))) move(from, 'fill', paintOf(props[from]))
  }
  if ('strokes' in props) move('strokes', 'stroke', paintOf(props.strokes))
  for (const from of ['borderRadius', 'radius']) if (from in props) move(from, 'cornerRadius')
  return fixes
}

/** A size as the widget takes it: a number, "hug-contents" or "fill-parent" — from the words
 * Figma's own panel and CSS use for them. */
function sizeOf(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const v = value.trim().toLowerCase()
  if (v === 'hug' || v === 'auto' || v === 'hug contents' || v === 'fit-content' || v === 'fit') return 'hug-contents'
  if (v === 'fill' || v === 'fill container' || v === '100%' || v === 'stretch') return 'fill-parent'
  const px = /^(\d+(?:\.\d+)?)\s*(px)?$/.exec(v)
  return px ? Number(px[1]) : value
}

function paddingOf(source: Record<string, unknown>): unknown {
  const sides = ['Top', 'Right', 'Bottom', 'Left'].map((side) => source[`padding${side}`])
  const h = source.paddingHorizontal
  const v = source.paddingVertical
  if (sides.every((s) => s === undefined) && h === undefined && v === undefined) return undefined
  if (h !== undefined || v !== undefined) return { horizontal: h ?? 0, vertical: v ?? 0 }
  const [top, right, bottom, left] = sides.map((s) => (typeof s === 'number' ? s : 0))
  return { top, right, bottom, left }
}

/**
 * Normalise one JSX tree. Throws (naming where) only on what cannot be read as anything: a type
 * that is no element under any spelling, props that are not an object.
 */
export function normaliseJsx(raw: unknown): NormalisedJsx {
  const fixes: string[] = []
  const bindings: JsxBinding[] = []

  const element = (value: unknown, where: string, path: number[]): unknown => {
    if (typeof value === 'string') return value
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be { type, props?, children? } or text`)
    const source = value as { type?: unknown; props?: unknown; children?: unknown }
    const rawType = typeof source.type === 'string' ? source.type : ''
    let type = (JSX_ELEMENTS as readonly string[]).includes(rawType) ? rawType : TYPE_ALIASES[rawType.toLowerCase().replace(/[\s_-]/g, '')]
    if (!type) throw new Error(`${where}.type must be one of: ${JSX_ELEMENTS.join(', ')}`)
    if (type !== rawType) fixes.push(`${where}.type "${rawType}" → ${type}`)
    if (source.props !== undefined && (typeof source.props !== 'object' || source.props === null || Array.isArray(source.props))) {
      throw new Error(`${where}.props must be an object`)
    }
    const props: Record<string, unknown> = { ...((source.props as Record<string, unknown>) ?? {}) }
    // Layout-ish props on a node vocabulary sit at the element level as often as in props.
    for (const key of ['layout', 'layoutMode', 'direction', 'itemSpacing', 'spacing', 'padding', 'fill', 'fills', 'name']) {
      if (key in source && key !== 'type' && !(key in props)) props[key] = (source as Record<string, unknown>)[key]
    }
    for (const fix of translateProps(type, props)) fixes.push(`${where}.props.${fix}`)
    const lower = rawType.toLowerCase()
    if (type === 'AutoLayout' && (lower === 'vstack' || lower === 'hstack') && !props.direction) props.direction = lower === 'vstack' ? 'vertical' : 'horizontal'
    // A Frame that lays its children out is an AutoLayout: the widget Frame takes no direction.
    if (type === 'Frame' && (props.direction !== undefined || props.spacing !== undefined || props.padding !== undefined)) {
      type = 'AutoLayout'
      fixes.push(`${where}: Frame with layout → AutoLayout`)
    }
    if (rawType.toLowerCase() === 'stack' && !props.direction) props.direction = 'vertical'

    for (const [prop, field] of Object.entries(BINDABLE_PROPS)) {
      const name = variableOf(props[prop])
      if (!name) continue
      bindings.push({ path, field, variable: name, where: `${where}.props.${prop}` })
      if (PAINT_PROPS.has(prop)) props[prop] = '#000000'
      else delete props[prop]
    }

    let children: unknown[] = source.children === undefined ? [] : Array.isArray(source.children) ? source.children : [source.children]
    if (TEXTUAL.has(type)) {
      const said = props.text ?? props.characters ?? props.content ?? props.value
      if (children.length === 0 && (typeof said === 'string' || typeof said === 'number')) {
        children = [String(said)]
        fixes.push(`${where}.props.text → children`)
      }
      for (const key of ['text', 'characters', 'content', 'value']) delete props[key]
      children = children.map((child, index) => {
        if (typeof child === 'number') return String(child)
        if (typeof child === 'string') return child
        return element(child, `${where}.children[${index}]`, path)
      })
    } else {
      const counter = { n: 0 }
      children = nodeChildren(children, where, path, counter)
    }
    return {
      type,
      ...(Object.keys(props).length ? { props } : {}),
      ...(children.length ? { children } : {}),
    }
  }

  /** Children that become nodes: text wrapped in Text, Fragments flattened for the path count. */
  const nodeChildren = (list: unknown[], where: string, path: number[], counter: { n: number }): unknown[] =>
    list.map((child, index) => {
      const at = `${where}.children[${index}]`
      if (typeof child === 'string' || typeof child === 'number') {
        fixes.push(`${at}: text → Text`)
        counter.n++
        return { type: 'Text', children: [String(child)] }
      }
      const kind = typeof child === 'object' && child !== null ? String((child as { type?: unknown }).type ?? '').toLowerCase() : ''
      if (kind === 'fragment') {
        const inner = (child as { children?: unknown }).children
        const list2 = inner === undefined ? [] : Array.isArray(inner) ? inner : [inner]
        return { type: 'Fragment', children: nodeChildren(list2, at, path, counter) }
      }
      return element(child, at, [...path, counter.n++])
    })

  const tree = element(raw, 'tree', [])
  return { tree, fixes, bindings }
}
