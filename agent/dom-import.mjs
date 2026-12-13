import fs from 'node:fs'
import path from 'node:path'
import { applyDomGrid } from './dom-grid.mjs'

export const DOM_IMPORT = {
  name: 'node.importDom', source: 'bridge', mutates: true,
  summary: 'Build editable Figma layers from a measured browser snapshot, without opening URLs or running page code.',
  agent: 'Capture an element with captureDom(element) from dom-capture.mjs. Pass snapshot (or a relative JSON source under ALLCREW_CHANNEL_DOM_ROOT). Also accepts htmlToFigma layer arrays. Start with dryRun; check warnings, failed properties and returnScreenshot. No HTML strings, script execution or remote resource fetching.',
  params: {
    snapshot: { type: 'json', description: 'A {root,warnings} capture or htmlToFigma layer array. Exactly one of snapshot or source.' },
    source: { type: 'string', description: 'Relative .json file under the explicitly configured bridge DOM root.' },
    components: { type: 'json', description: 'Opt in to exact live design-system matching: true, or {auto?, map:{DOMName:componentKeyOrSpec}}. Review matched/skipped on dryRun before applying.' },
    parent: { type: 'string', description: 'Destination page, frame or section ID. Defaults to the current page.' },
    x: { type: 'number', description: 'Root position relative to the destination.' },
    y: { type: 'number', description: 'Root position relative to the destination.' },
    dryRun: { type: 'boolean', default: false, description: 'Validate the native creation plan without changing the document.' },
  },
}

function readSnapshot(source) {
  const base = process.env.ALLCREW_CHANNEL_DOM_ROOT
  if (!base || !path.isAbsolute(base)) throw new Error('source needs an absolute ALLCREW_CHANNEL_DOM_ROOT on the bridge; otherwise pass snapshot')
  if (path.isAbsolute(source) || !source.endsWith('.json')) throw new Error('source must be a relative .json file')
  const root = fs.realpathSync(base)
  const file = fs.realpathSync(path.resolve(root, source))
  const rel = path.relative(root, file)
  if (rel.startsWith('..') || path.isAbsolute(rel) || !file.endsWith('.json')) throw new Error('source must stay inside the DOM root')
  const stat = fs.statSync(file)
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('source must be a regular JSON file up to 4 MiB')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const props = new Set(('name width height x y opacity fill stroke strokeWeight strokeAlign cornerRadius clipsContent layout effects ' +
  'text fontName fontSize lineHeight letterSpacing textAlign autoResize textCase textDecoration').split(' '))

// The page is untrusted input. Never accept a new parent, instance, reaction,
// external image, or other command through a node's property bag.
const point = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1
const hex = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)
const label = v => typeof v === 'string' && v.trim() && v.length <= 256
const only = (record, keys) => Object.keys(record).every(k => keys.includes(k))

function shadow(effect) {
  return effect && ['drop','inner'].includes(effect.shadow) &&
    only(effect,['shadow','color','opacity','offset','radius','spread']) &&
    hex(effect.color) && unit(effect.opacity) && point(effect.offset) &&
    Number.isFinite(effect.radius) && effect.radius >= 0 && Number.isFinite(effect.spread)
}

function gradient(paint) {
  return only(paint,['gradient','from','to','radiusY','stops']) &&
    ['LINEAR','RADIAL'].includes(paint.gradient) && point(paint.from) && point(paint.to) &&
    (paint.radiusY === undefined || (paint.gradient === 'RADIAL' && Number.isFinite(paint.radiusY) && paint.radiusY > 0)) &&
    Array.isArray(paint.stops) && paint.stops.length >= 2 && paint.stops.length <= 64 &&
    paint.stops.every(s => s && only(s,['at','color','opacity']) && unit(s.at) && hex(s.color) && unit(s.opacity ?? 1))
}

function validate(root) {
  let count = 0, media = 0, chars = 0
  function visit(node, depth) {
    if (++count > 500 || depth > 32) throw new Error('capture a smaller subtree (500 layers, depth 32)')
    if (!['frame','rectangle','text','svg'].includes(node?.kind) || !node.props || typeof node.props !== 'object' || Array.isArray(node.props)) throw new Error('expected a DOM frame, rectangle, text or svg with props')
    for (const key of Object.keys(node)) {
      if (['kind','props','children'].includes(key) || (key === 'of' && node.kind === 'svg')) continue
      if (node.kind === 'frame') {
        if (key === 'grid') continue
        if (['semanticName','component'].includes(key) && label(node[key])) continue
        if (key === 'variant' && node.variant && typeof node.variant === 'object' && !Array.isArray(node.variant) &&
            Object.keys(node.variant).length <= 32 && Object.entries(node.variant).every(([k,v]) =>
              label(k) && label(v) && !['__proto__','constructor','prototype'].includes(k))) continue
      }
      throw new Error(`unexpected DOM node key or value: ${key}`)
    }
    const p = node.props
    for (const key of Object.keys(p)) if (!props.has(key)) throw new Error(`unsupported DOM property: ${key}`)
    for (const key of ['x','y','width','height']) {
      if (p[key] !== undefined && (!Number.isFinite(p[key]) || (['width','height'].includes(key) && p[key] <= 0))) throw new Error(`invalid DOM ${key}`)
    }
    if (node.kind === 'text') {
      if (typeof p.text !== 'string') throw new Error('missing DOM text')
      chars += p.text.length
      if (chars > 100000) throw new Error('DOM exceeds 100000 text characters')
    }
    if (p.effects !== undefined && (!Array.isArray(p.effects) || p.effects.length>16 || !p.effects.every(shadow))) {
      throw new Error('expected up to 16 CSS shadows with finite offsets, spread and blur')
    }
    const fills = Array.isArray(p.fill) ? p.fill : [p.fill]
    if (fills.length > 16) throw new Error('DOM exceeds 16 fills per layer')
    for (const paint of [...fills,p.stroke]) {
      if (paint == null || typeof paint === 'string') continue
      if (paint.gradient) {
        if (!gradient(paint)) throw new Error('invalid DOM gradient handles or stops')
        continue
      }
      const bytes = paint.image?.bytes
      if (typeof bytes !== 'string' || Object.keys(paint.image).length !== 1 || Object.keys(paint).some(k=>!['image','scaleMode','opacity'].includes(k)) || !/^(?:iVBORw0KGgo|\/9j\/|R0lGOD)[a-zA-Z0-9+/]*={0,2}$/.test(bytes)) throw new Error('DOM paints require CSS colours or embedded PNG/JPEG/GIF bytes')
      media += bytes.length
    }
    if (node.kind === 'svg') {
      const svg = node.of
      if (typeof svg !== 'string' || !/^\s*<svg\b/.test(svg) || svg.length > 131072 ||
          /<(?!\/?(?:svg|g|path|rect|circle|ellipse|line|polyline|polygon)(?:\s|\/?>))|\b(?:href|on\w+|style)\s*=|url\s*\(|&/i.test(svg)) {
        throw new Error('DOM SVG must contain only static vector shapes up to 128 KiB')
      }
      media += Buffer.byteLength(svg)
    }
    if (media > 1536 * 1024) throw new Error('DOM exceeds 1.5 MiB embedded media')
    if (node.children !== undefined) {
      if (!Array.isArray(node.children) || (node.children.length && node.kind !== 'frame')) throw new Error('only a frame can contain DOM layers')
      for (const child of node.children) visit(child, depth+1)
    }
  }
  visit(root, 1)
  return count
}

function prepareFrame(node, warnings, match, ellipses) {
  // Snapshot objects can be reused for preview and apply. Do not write resolved
  // component IDs or measured grid placement back into the caller's snapshot.
  const copy = {...node, props:{...node.props}}
  for (const key of ['fill','stroke']) {
    const paint = node.props[key]
    if (Array.isArray(paint)) {
      if (!paint.some(p => p?.radiusY !== undefined)) continue
      copy.props[key] = paint.map(p => {
        if (p?.radiusY === undefined) return p
        const ellipse = {...p}
        ellipses.push(ellipse)
        return ellipse
      })
    } else if (paint?.radiusY !== undefined) {
      copy.props[key] = {...paint}
      ellipses.push(copy.props[key])
    }
  }
  if (node.children) copy.children = node.children.map(child => prepareFrame(child, warnings, match, ellipses))
  if (copy.grid !== undefined) applyDomGrid(copy,warnings)
  if (!match) {
    delete copy.component
    delete copy.semanticName
    delete copy.variant
  }
  return copy
}

function fromLayers(layers) {
  const warnings = new Set()
  function colour(paints, name) {
    const visible = paints?.filter(p => p.visible !== false) ?? []
    const paint = visible.at(-1)
    if (!paint) return null
    if (visible.length > 1) warnings.add(`${name}: only top paint imported`)
    if (paint.type === 'IMAGE' && typeof paint.url === 'string' && /^data:image\/(png|jpeg|gif);base64,/.test(paint.url)) {
      return {image:{bytes:paint.url.split(',')[1]},scaleMode:paint.scaleMode ?? 'FILL'}
    }
    if (paint.type !== 'SOLID') {
      warnings.add(`${name}: ${paint.type} paint omitted; use captureDom for embedded imagery`)
      return null
    }
    const {r,g,b} = paint.color
    return `rgba(${[r,g,b].map(v=>Math.round(v*255)).join(',')},${paint.opacity ?? 1})`
  }
  let count = 0
  function convert(layer, depth) {
    if (++count > 500 || depth > 32) throw new Error('capture a smaller subtree (500 layers, depth 32)')
    const kind = {FRAME:'frame',GROUP:'frame',COMPONENT:'frame',TEXT:'text',RECTANGLE:'rectangle',SVG:'svg'}[layer.type]
    if (!kind) throw new Error(`unknown HTML layer type ${layer.type}`)
    const {x=0,y=0,width,height,name=layer.type} = layer
    const p = {name,x,y,width,height}
    for (const k of ['opacity','clipsContent','strokeWeight','strokeAlign','cornerRadius']) if (layer[k] != null) p[k] = layer[k]
    if (kind === 'svg') return {kind,props:p,of:layer.svg}
    p.fill = colour(layer.fills,name) ?? (kind === 'text' && !layer.fills ? '#000000' : null)
    if (layer.strokes?.length) p.stroke = colour(layer.strokes,name)
    if (layer.effects?.length || layer.rotation) warnings.add(`${name}: effects or rotation omitted`)
    if (kind === 'text') {
      p.text = layer.characters
      p.autoResize = 'NONE'
      const family = layer.fontFamily?.split(',')[0].replace(/["']/g,'').trim() || 'Inter'
      const style = ['Thin','Extra Light','Light','Regular','Medium','Semi Bold','Bold','Extra Bold','Black'][Number(layer.fontWeight)/100-1] || 'Regular'
      p.fontName = layer.fontName ?? {family,style}
      if (layer.fontSize) p.fontSize = layer.fontSize
      if (layer.textAlignHorizontal) p.textAlign = layer.textAlignHorizontal
      for (const key of ['letterSpacing','lineHeight']) {
        const unit = layer[key]
        if (unit?.unit === 'PIXELS') p[key] = unit.value
        if (unit?.unit === 'PERCENT') p[key] = `${unit.value}%`
      }
    }
    const node = {kind,props:p}
    if (layer.children?.length) node.children = layer.children.map(child => convert(child,depth+1))
    return node
  }
  if (!layers.length) throw new Error('empty HTML layer array')
  if (layers.length >= 500) throw new Error('capture a smaller subtree (500 layers including the wrapper)')
  const children = layers.map(layer=>convert(layer,2))
  const root = {kind:'frame',props:{name:'HTML import',fill:null,clipsContent:false},children}
  for (const [axis,size] of [['x','width'],['y','height']]) {
    const min = Math.min(...children.map(c=>c.props[axis]))
    for (const child of children) child.props[axis] -= min
    root.props[size] = Math.max(...children.map(c=>c.props[axis]+c.props[size]))
  }
  return {root,warnings:[...warnings]}
}

export function prepareDom(params) {
  if ((params.source !== undefined) === (params.snapshot !== undefined)) throw new Error('pass exactly one of snapshot or source')
  if (params.dryRun !== undefined && typeof params.dryRun !== 'boolean') throw new Error('dryRun must be boolean')
  if (params.parent !== undefined && (typeof params.parent !== 'string' || !params.parent.trim())) throw new Error('expected a non-empty destination ID')
  const raw = params.source === undefined ? params.snapshot : readSnapshot(params.source)
  const {root, warnings=[]} = Array.isArray(raw) ? fromLayers(raw) : raw ?? {}
  if (!Array.isArray(warnings) || warnings.some(w => typeof w !== 'string')) throw new Error('expected warning strings')
  const layers = validate(root)
  const notices = [...warnings], ellipses = []
  const placed = prepareFrame(root, notices, params.components, ellipses)
  placed.props.x = params.x ?? 0
  placed.props.y = params.y ?? 0
  return {layers,ellipses,warnings:notices,command:{command:'NODE_CREATE',params:{parent:params.parent, nodes:[placed],dryRun:params.dryRun === true}}}
}
