import fs from 'node:fs/promises'
import path from 'node:path'

const maxSignatures = 16
const placement = [
  'name', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'absolute', 'constraints',
  'sizing', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'gridCell', 'gridSpan', 'gridAlign',
]
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const named = value => typeof value === 'string' && value.trim() !== ''
const safeProperty = name => named(name) && !['__proto__', 'constructor', 'prototype'].includes(name)

function options(value) {
  const map = new Map()
  if (value === undefined || typeof value === 'boolean') return { auto: value === true, map }
  if (!record(value) || Object.keys(value).some(k => k !== 'auto' && k !== 'map') ||
      (value.auto !== undefined && typeof value.auto !== 'boolean') ||
      (value.map !== undefined && !record(value.map))) {
    throw new Error('components must be boolean or {auto?: boolean, map?: {DOMName: component}}')
  }
  for (const [name, target] of Object.entries(value.map ?? {})) {
    const rule = typeof target === 'string' ? { component: target } : target
    if (!named(name) || !record(rule) || !named(rule.component) ||
        Object.keys(rule).some(k => !['component', 'variant', 'textProperty'].includes(k)) ||
        (rule.textProperty !== undefined && !named(rule.textProperty)) ||
        (rule.variant !== undefined && (!record(rule.variant) ||
          Object.entries(rule.variant).some(([k, v]) => !safeProperty(k) || !named(v))))) {
      throw new Error('components.map expects a component ID, key, name or {component, variant?: {axis: value}, textProperty?: name}')
    }
    map.set(name, rule)
  }
  return { auto: value.auto === true, map }
}

// plugin.call spills arrays longer than twelve entries. Never use the three-row
// sample for uniqueness, or follow a path supplied by the page or an arbitrary reply.
async function catalogEntries(components, filesDir) {
  if (Array.isArray(components)) return components
  const file = components?.full
  if (!filesDir || !named(file?.path) || file.mime !== 'application/json') throw new Error('missing component catalog artifact')
  const root = await fs.realpath(filesDir)
  const relative = path.relative(path.resolve(filesDir), path.resolve(file.path))
  if (!/^plugin\.call-[a-f0-9]{8}\/components\.json$/.test(relative.split(path.sep).join('/')) ||
      await fs.realpath(file.path) !== path.join(root, relative)) {
    throw new Error('invalid component catalog artifact path')
  }
  const stat = await fs.stat(file.path)
  if (!stat.isFile() || stat.size !== file.bytes || stat.size > 3 * 1024 * 1024) throw new Error('invalid component catalog artifact size')
  return JSON.parse(await fs.readFile(file.path, 'utf8'))
}

async function readCatalog(dispatch, filesDir) {
  const result = await dispatch('plugin.call', {
    command: 'COMPONENT_CATALOG', params: { scope: 'document', source: 'all', limit: 500 },
  })
  const catalog = result.replies?.find(r => r.type === 'COMPONENTS_FOUND')
  if (!catalog || result.stillRunning || result.refused || result.truncated) {
    throw new Error(result.replies?.find(r => r.type === 'CANVAS_ERROR')?.message ?? 'could not read component catalog')
  }
  const entries = await catalogEntries(catalog.components, filesDir)
  if (!Array.isArray(entries) || entries.some(c => !named(c?.id) || !named(c.name))) throw new Error('invalid component catalog')
  // A sampled census can miss library names. A current ID or published key
  // still identifies one particular component, but names cannot be trusted.
  const incomplete = catalog.sampled || catalog.truncated || catalog.total > entries.length
  return { entries, incomplete }
}

function lookup({ entries, incomplete }, candidate) {
  const { rule, marker, ref } = candidate
  let matches = []
  if (rule || marker) matches = entries.filter(c => c.key === ref || (rule && c.id === ref))
  if (!matches.length) {
    if (incomplete) return { reason: 'Incomplete component catalog; use a known ID or key.' }
    matches = entries.filter(c => c.name === ref)
  }
  if (!matches.length) return { reason: 'No exact component match.' }
  if (matches.length !== 1) return { reason: 'Ambiguous component; map its exact ID or key.' }
  const [entry] = matches
  if (rule && marker && marker !== entry.name && marker !== entry.key && marker !== entry.id) {
    return { reason: 'Mapping conflicts with data-figma-component.' }
  }
  return { entry }
}

function contentProblem(node) {
  if (node.kind !== 'frame') return 'Only DOM frames can become instances.'
  if (!node.props.width || !node.props.height) return 'Missing measured component dimensions.'
  if (node.children?.length && (node.children.length !== 1 || node.children[0].kind !== 'text')) {
    return 'Would discard nested layers; only an empty frame or one direct text label can be mapped.'
  }
  const label = node.children?.[0]?.props
  for (const paint of [node.props.fill, node.props.stroke, label?.fill, label?.stroke]) {
    if (Array.isArray(paint) ? paint.some(p => p?.image) : paint?.image) return 'Would discard an embedded image.'
  }
}

// Check the combination against real members, not a Cartesian product of the
// option lists. Figma can silently pick a neighbour for a missing combination.
function selectVariant(api, variant, requested) {
  const values = new Map(Object.entries(variant ?? {}))
  for (const [axis, value] of Object.entries(requested ?? {})) {
    if (values.has(axis) && values.get(axis) !== value) return { reason: `Conflicting variant axis: ${axis}.` }
    values.set(axis, value)
  }
  for (const [name, value] of values) {
    const axis = api.axes.find(a => a.name === name)
    if (!safeProperty(name) || !axis?.options.some(o => o.value === value)) return { reason: `Unknown variant: ${name}=${value}.` }
  }
  if (!api.isVariantSet) return { properties: {} }
  if (!api.axes.length || !Array.isArray(api.variants)) return { reason: 'Missing variant definitions.' }
  const candidates = api.variants.filter(member => api.axes.every(axis =>
    member.values[axis.name] === (values.get(axis.name) ?? axis.default)))
  if (candidates.length !== 1 || !named(candidates[0].id)) return { reason: 'Missing or ambiguous variant combination.' }
  return { variantId: candidates[0].id, properties: Object.fromEntries(values) }
}

function instancePlan(candidate, entry, api) {
  const { node, variant, rule } = candidate
  if (api.id !== entry.id || api.name !== entry.name || (entry.key && api.key !== entry.key) || api.propertiesError ||
      !Array.isArray(api.axes) || !Array.isArray(api.properties)) {
    return { reason: 'Component identity changed or property definitions unavailable.' }
  }
  const selection = selectVariant(api, variant, rule?.variant)
  if (selection.reason) return selection
  const { variantId, properties } = selection
  const text = node.children?.[0]?.props.text
  let textProperty = rule?.textProperty
  if (text !== undefined) {
    let slots = api.properties.filter(p => p.type === 'TEXT')
    if (textProperty) {
      const exact = slots.find(p => p.name === textProperty)
      slots = exact ? [exact] : slots.filter(p => p.name.split('#')[0].trim() === textProperty)
    }
    if (slots.length !== 1) return { reason: 'Missing or ambiguous TEXT property; map one exact textProperty.' }
    const [slot] = slots
    // component.api reports a shared path once, with no variantId for
    // default paths. A target found only on a different member is not enough.
    const wired = slot.targets?.some(t => t.field === 'characters' && (!t.variantId || t.variantId === (variantId ?? entry.id)))
    if (!wired || !safeProperty(slot.name) || Object.hasOwn(properties, slot.name)) {
      return { reason: 'No safe characters target for the label.' }
    }
    textProperty = slot.name
    properties[textProperty] = text
  } else if (textProperty) return { reason: 'Mapped textProperty has no DOM label.' }

  // Keep the component's own paints, bindings and internal layout. Only its
  // placement in the measured parent belongs to the captured DOM.
  const props = {}
  for (const field of placement) if (node.props[field] !== undefined) props[field] = node.props[field]
  if (!props.sizing && node.props.layout?.sizing) props.sizing = node.props.layout.sizing
  if (Object.keys(properties).length) props.properties = properties
  return {
    spec: { kind: 'instance', of: variantId ?? entry.id, props },
    details: { id: entry.id, key: entry.key, component: entry.name,
      ...(variantId ? { variantId } : {}), ...(textProperty ? { textProperty } : {}) },
  }
}

/** Transform a prepared NODE_CREATE root in place. Dispatch returns unwrapped
 * read results; the bridge alone submits the resulting dry-run or live plan. */
export async function matchDomComponents(root, value, dispatch, filesDir) {
  const { auto, map } = options(value)
  const matched = [], skipped = [], candidates = []
  const names = new Map()

  // prepareDom owns a separate tree for each preview or apply. Hints must
  // never reach NODE_CREATE, even when a frame stays editable as-is.
  const unused = new Set(map.keys())
  function visit(node, path) {
    const { component: marker, semanticName, variant } = node
    const name = node.props.name
    const rule = map.get(name)
    if (rule) unused.delete(name)
    const ref = rule?.component ?? (auto ? marker ?? semanticName : undefined)
    if (auto && semanticName) names.set(semanticName, (names.get(semanticName) ?? 0) + 1)
    if (ref) candidates.push({ node, path, name, ref, marker, semanticName, variant, rule })
    delete node.component
    delete node.semanticName
    delete node.variant
    node.children?.forEach((child, i) => visit(child, `${path}.children[${i}]`))
  }
  visit(root, 'root')
  for (const name of unused) skipped.push({ name, component: map.get(name).component, reason: 'No such DOM layer name.' })
  let catalog
  const signatures = new Map()
  for (const candidate of candidates) {
    const { node, path, name, ref, marker, semanticName, rule } = candidate
    const skip = reason => skipped.push({ path, name, component: ref, reason })
    if (!rule && !marker && names.get(semanticName) > 1) {
      skip('Repeated DOM name; use components.map to approve every occurrence.')
      continue
    }
    if (!rule && !marker && !node.children?.length) {
      skip('An empty placeholder needs a component marker or an explicit mapping.')
      continue
    }
    const problem = contentProblem(node)
    if (problem) { skip(problem); continue }
    catalog ??= await readCatalog(dispatch, filesDir)
    const { entry, reason } = lookup(catalog, candidate)
    if (!entry) { skip(reason); continue }
    if (!signatures.has(entry.id)) {
      if (signatures.size >= maxSignatures) { skip('Component lookup limit reached; import a smaller subtree.'); continue }
      signatures.set(entry.id, await dispatch('component.api', { nodeId: entry.id, changes: false }))
    }
    const plan = instancePlan(candidate, entry, signatures.get(entry.id))
    if (!plan.spec) { skip(plan.reason); continue }
    delete node.children
    Object.assign(node, plan.spec)
    matched.push({ path, name, ...plan.details })
  }
  return { matched, skipped }
}
