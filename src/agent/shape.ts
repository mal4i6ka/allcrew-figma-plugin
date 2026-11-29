/**
 * Answer shaping for the heavy reads — `design.ir` and `variables.get` — so an agent pays for
 * the part of a screen or a palette it asked about, not for the whole file.
 *
 * Four tools, all pure (no `figma`), so every rule here is unit-tested on plain objects:
 *
 *   - compact: leave out what carries no information — empty lists, `null` slots, layout values
 *     that are the default, the literal beside a token (`{ token, value }` → `{ token }`: the
 *     variable is the answer, its value is one `variables.get` away and the same for every layer
 *     that binds it). `verbose: true` on the op restores the full shape.
 *   - depth / fields: a tree cut at a depth (each cut node says how much is under it, so the
 *     agent can drill in with that node's id) and nodes reduced to the fields asked for.
 *   - outline: the summary mode — ids, names, types and sizes only, to pick a node to drill into.
 *   - flat pages: the tree as a preorder list with `parent` ids, paged by `offset` / `nextOffset`
 *     under a byte budget — the same continuation NODE_EXPORT uses for its parted renders.
 */

import { formatHex } from '../tokens/color.ts'

type Json = unknown
type Obj = Record<string, unknown>

const isObj = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)

export function jsonBytes(value: unknown): number {
  // UTF-8 length without TextEncoder (not in every plugin sandbox): count code units > 0x7f.
  const text = JSON.stringify(value) ?? ''
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

/* ---------------------------------------------------------------- compact */

/** Layout fields whose value here is the one a reader assumes when the field is absent. */
const LAYOUT_DEFAULTS: Readonly<Record<string, unknown>> = {
  wrap: false,
  gap: 0,
  columnGap: 0,
  rowGap: 0,
  justifyContent: 'flex-start',
  alignItems: 'flex-start',
}

function zeroPadding(value: unknown): boolean {
  return isObj(value) && ['top', 'right', 'bottom', 'left'].every((side) => value[side] === 0)
}

/** True for a value that says nothing: `null`, `[]`, `{}`. `false` and `0` are kept in general —
 * they are answers — and dropped only where a field's default is known (`LAYOUT_DEFAULTS`). */
function empty(value: unknown): boolean {
  return value === null || value === undefined || (Array.isArray(value) && value.length === 0) || (isObj(value) && Object.keys(value).length === 0)
}

/**
 * The tree without its noise. Recursive over plain JSON; `layout` objects lose their default
 * fields, `{ token, value }` pairs lose the literal, and empty slots disappear. Children keep
 * their order — a stack's order is its layout.
 */
export function compactJson(value: Json, key = ''): Json {
  if (Array.isArray(value)) return value.map((item) => compactJson(item))
  if (!isObj(value)) return value
  if (typeof value.token === 'string' && 'value' in value && Object.keys(value).length === 2) return { token: value.token }
  const out: Obj = {}
  for (const [field, child] of Object.entries(value)) {
    if (key === 'layout') {
      if (field in LAYOUT_DEFAULTS && child === LAYOUT_DEFAULTS[field]) continue
      if (field === 'padding' && zeroPadding(child)) continue
    }
    const next = compactJson(child, field)
    // `children: []` is kept on a container: "has no children" is the answer for a leaf frame.
    if (field !== 'children' && empty(next)) continue
    out[field] = next
  }
  return out
}

/* ------------------------------------------------------------- tree tools */

interface TreeNode extends Obj {
  id?: string
  name?: string
  type?: string
  children?: TreeNode[]
}

const childrenOf = (node: TreeNode): TreeNode[] => (Array.isArray(node.children) ? node.children : [])

export function countNodes(node: TreeNode): number {
  let total = 1
  for (const child of childrenOf(node)) total += countNodes(child)
  return total
}

/** The node with this id inside the tree, or null. */
export function findNode(root: TreeNode, id: string): TreeNode | null {
  if (root.id === id) return root
  for (const child of childrenOf(root)) {
    const hit = findNode(child, id)
    if (hit) return hit
  }
  return null
}

/** Fields every shaped node keeps, whatever `fields` says — without them nothing can be addressed. */
const ALWAYS = ['id', 'name', 'type']

/**
 * Depth cut and field selection in one walk. `depth` 0 is the root alone; a node whose children
 * were cut reports `more: { children, nodes }` — how many direct children and how many nodes in
 * all are behind it — and an agent drills in by passing its `id` back as `nodeId`.
 */
export function shapeTree(node: TreeNode, { depth, fields }: { depth?: number; fields?: readonly string[] } = {}, level = 0): TreeNode {
  const keep = fields && fields.length > 0 ? new Set([...ALWAYS, ...fields]) : null
  const out: TreeNode = {}
  for (const [field, value] of Object.entries(node)) {
    if (field === 'children') continue
    if (keep && !keep.has(field)) continue
    out[field] = value
  }
  const kids = childrenOf(node)
  if (!Array.isArray(node.children)) return out
  if (depth !== undefined && level >= depth) {
    if (kids.length > 0) out.more = { children: kids.length, nodes: countNodes(node) - 1 }
    return out
  }
  out.children = kids.map((child) => shapeTree(child, { depth, fields }, level + 1))
  return out
}

/** The deepest cut of `node` whose shaped form fits `maxBytes`, or depth 0 when not even one level
 * does. Answers the tree and the depth it settled on, so the reply can say what it cut. */
export function fitTreeDepth(
  node: TreeNode,
  maxBytes: number,
  { depth, fields }: { depth?: number; fields?: readonly string[] } = {}
): { tree: TreeNode; depth: number | undefined; cut: boolean } {
  const full = shapeTree(node, { depth, fields })
  if (!(maxBytes > 0) || jsonBytes(full) <= maxBytes) return { tree: full, depth, cut: false }
  let lo = 0
  let hi = depth ?? maxDepth(node)
  let best = shapeTree(node, { depth: 0, fields })
  let bestDepth = 0
  // Binary search on depth: size only grows with it.
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const tree = shapeTree(node, { depth: mid, fields })
    if (jsonBytes(tree) <= maxBytes) {
      best = tree
      bestDepth = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return { tree: best, depth: bestDepth, cut: true }
}

export function maxDepth(node: TreeNode): number {
  let deepest = 0
  for (const child of childrenOf(node)) deepest = Math.max(deepest, 1 + maxDepth(child))
  return deepest
}

/** The summary mode: what is there and how big, nothing about how it is drawn. */
export function outlineTree(node: TreeNode, depth = 3, level = 0): TreeNode {
  const out: TreeNode = { id: node.id, name: node.name, type: node.type }
  const sizing = node.sizing as { width?: { mode?: string; value?: number }; height?: { mode?: string; value?: number } } | undefined
  const size = (axis?: { mode?: string; value?: number }) => (axis?.mode === 'fixed' ? axis.value : axis?.mode)
  if (sizing && (sizing.width || sizing.height)) out.size = `${size(sizing.width) ?? '?'}×${size(sizing.height) ?? '?'}`
  if (typeof node.characters === 'string') {
    out.text = node.characters.length > 80 ? node.characters.slice(0, 77) + '…' : node.characters
  }
  if (typeof node.componentSetName === 'string' && node.componentSetName) out.component = node.componentSetName
  const kids = childrenOf(node)
  if (kids.length === 0) return out
  if (level >= depth) {
    out.more = { children: kids.length, nodes: countNodes(node) - 1 }
    return out
  }
  out.children = kids.map((child) => outlineTree(child, depth, level + 1))
  return out
}

/** Preorder, each node without its children and with its parent's id and its depth. */
export function flattenTree(root: TreeNode): TreeNode[] {
  const out: TreeNode[] = []
  const visit = (node: TreeNode, parent: string | null, depth: number) => {
    const { children, ...rest } = node
    out.push({ ...rest, ...(parent ? { parent } : {}), depth, ...(Array.isArray(children) && children.length ? { childCount: children.length } : {}) })
    for (const child of childrenOf(node)) visit(child, typeof node.id === 'string' ? node.id : null, depth + 1)
  }
  visit(root, null, 0)
  return out
}

/**
 * One page of a list under a byte budget and an item cap: items from `offset` until either runs
 * out, at least one item per page so a page always moves. `nextOffset` is absent on the last page.
 */
export function pageByBudget<T>(items: readonly T[], { offset = 0, limit = Infinity, maxBytes = 0 }: { offset?: number; limit?: number; maxBytes?: number }) {
  const start = Math.max(0, Math.min(items.length, Math.floor(offset)))
  const page: T[] = []
  let used = 2
  for (let i = start; i < items.length && page.length < limit; i++) {
    const cost = jsonBytes(items[i]) + 1
    if (maxBytes > 0 && page.length > 0 && used + cost > maxBytes) break
    page.push(items[i])
    used += cost
  }
  const end = start + page.length
  return { items: page, offset: start, total: items.length, ...(end < items.length ? { nextOffset: end } : {}) }
}

/* -------------------------------------------------------------- variables */

export interface VariableLike {
  id: string
  key?: string
  name: string
  collectionId: string
  scopes?: readonly string[]
  resolvedType: string
  valuesByMode: Record<string, unknown>
  description?: string
  hiddenFromPublishing?: true
  codeSyntax?: Partial<Record<string, string>>
}

export interface CollectionLike {
  id: string
  name: string
  defaultModeId?: string
  modes: ReadonlyArray<{ modeId: string; name: string }>
}

const ALIAS = (value: unknown): value is { type: 'VARIABLE_ALIAS'; id: string } =>
  isObj(value) && value.type === 'VARIABLE_ALIAS' && typeof value.id === 'string'

const RGBA = (value: unknown): value is { r: number; g: number; b: number; a?: number } =>
  isObj(value) && typeof value.r === 'number' && typeof value.g === 'number' && typeof value.b === 'number'

/** A colour as `#RRGGBB` (the casing `formatHex` uses everywhere else), or `#RRGGBBAA` when it is not opaque — one string instead of four floats. */
export function hexOf(color: { r: number; g: number; b: number; a?: number }): string {
  const hex = formatHex(color)
  const a = color.a ?? 1
  if (a >= 0.999) return hex
  return hex + Math.round(a * 255).toString(16).toUpperCase().padStart(2, '0')
}

/** A variable value in compact form: colours as hex, aliases as `{ ref: "<variable name>" }`. */
export function compactValue(value: unknown, nameOf: (id: string) => string | undefined): unknown {
  if (ALIAS(value)) return { ref: nameOf(value.id) ?? value.id }
  if (RGBA(value)) return hexOf(value)
  return value
}

/** The modes a filter picks from one collection — by name (case-insensitive) or id. No filter, all. */
export function pickModes(collection: CollectionLike, wanted?: readonly string[]): Array<{ modeId: string; name: string }> {
  if (!wanted || wanted.length === 0) return [...collection.modes]
  const want = wanted.map((w) => w.toLowerCase())
  return collection.modes.filter((mode) => want.includes(mode.name.toLowerCase()) || wanted.includes(mode.modeId))
}

const KNOWN_VARIABLE_FIELDS = new Set(['id', 'key', 'name', 'collectionId', 'scopes', 'resolvedType', 'valuesByMode', 'description', 'hiddenFromPublishing', 'codeSyntax'])

/**
 * One variable, compact: its values keyed by MODE NAME (the ids are opaque and the collection
 * already lists them), aliases by the name they point at, `scopes` only when narrower than
 * everything, no `key` (a second id), no `collectionId` (the variable sits under its collection).
 * A one-mode collection's value is `value`, not a map of one.
 */
export function compactVariable(
  variable: VariableLike,
  modes: ReadonlyArray<{ modeId: string; name: string }>,
  nameOf: (id: string) => string | undefined,
  resolved?: Record<string, unknown>
): Obj {
  const out: Obj = { id: variable.id, name: variable.name, type: variable.resolvedType }
  const values: Obj = {}
  for (const mode of modes) if (mode.modeId in variable.valuesByMode) values[mode.name] = compactValue(variable.valuesByMode[mode.modeId], nameOf)
  if (modes.length === 1 && Object.keys(values).length === 1) out.value = values[modes[0].name]
  else out.values = values
  if (resolved) {
    /* An alias followed: the value goes INSIDE the reference — `{ ref, value }` — rather than in a
     * second map beside it. One place to read, and a variable with no alias (it resolves to
     * itself) has nothing repeated. */
    const target = (out.values ?? { [modes[0]?.name ?? '']: out.value }) as Obj
    for (const mode of modes) {
      if (!(mode.modeId in resolved) || !ALIAS(variable.valuesByMode[mode.modeId])) continue
      const raw = resolved[mode.modeId]
      if (isObj(raw) && 'error' in raw) {
        target[mode.name] = { ...(target[mode.name] as Obj), error: raw.error }
        continue
      }
      const value = isObj(raw) && 'value' in raw ? (raw as { value: unknown }).value : raw
      target[mode.name] = { ...(target[mode.name] as Obj), value: compactValue(value, nameOf) }
    }
    if ('value' in out && modes.length === 1) out.value = target[modes[0].name]
  }
  if (variable.description) out.description = variable.description
  if (Array.isArray(variable.scopes) && !(variable.scopes.length === 1 && variable.scopes[0] === 'ALL_SCOPES')) out.scopes = variable.scopes
  if (variable.codeSyntax && Object.keys(variable.codeSyntax).length > 0) out.codeSyntax = variable.codeSyntax
  if (variable.hiddenFromPublishing) out.hiddenFromPublishing = true
  for (const [field, value] of Object.entries(variable as object)) {
    if (!KNOWN_VARIABLE_FIELDS.has(field) && !empty(value) && !(field in out)) out[field] = value
  }
  return out
}

/** Collections with their variables nested under them — the collection named once, not per row. */
export function groupByCollection<C extends CollectionLike, V extends VariableLike>(
  collections: readonly C[],
  page: readonly V[],
  modesOf: (collection: C) => ReadonlyArray<{ modeId: string; name: string }>,
  shape: (variable: V, modes: ReadonlyArray<{ modeId: string; name: string }>) => Obj
): Obj[] {
  const out: Obj[] = []
  for (const collection of collections) {
    const modes = modesOf(collection)
    const variables = page.filter((variable) => variable.collectionId === collection.id).map((variable) => shape(variable, modes))
    const { id, name, modes: _all, defaultModeId, ...extra } = collection as CollectionLike & Obj
    const defaultMode = collection.modes.find((mode) => mode.modeId === defaultModeId)?.name
    out.push({
      id,
      name,
      modes: modes.map((mode) => mode.name),
      ...(defaultMode && collection.modes.length > 1 ? { defaultMode } : {}),
      ...Object.fromEntries(Object.entries(extra).filter(([, value]) => !empty(value))),
      variables,
    })
  }
  return out
}

/** A value as a token file writes it: a colour as hex, anything else as itself. */
function tokenValue(value: unknown): unknown {
  if (value && typeof value === 'object' && 'r' in value && 'g' in value && 'b' in value) {
    return hexOf(value as { r: number; g: number; b: number; a?: number })
  }
  return value
}

/** A variable name as a CSS custom property: `bg/surface default` → `--bg-surface-default`. */
export function cssName(name: string): string {
  return '--' + name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
}

interface TokenRow {
  readonly entry: { readonly name: string; readonly collectionId: string; readonly valuesByMode: Readonly<Record<string, unknown>> }
  /** Per mode id: what resolveVariableValue answered — `{ value }` or `{ error }`. */
  readonly resolved?: Readonly<Record<string, unknown>>
}

/**
 * Variables as a token file: per collection, per mode NAME, `{ "<variable name>": value }` with
 * every alias already followed — and the same as CSS custom properties, the default mode under
 * `:root`, every other under `[data-mode="<name>"]`. Measured: a model asked for a theme's tokens
 * rewrote 38 values by hand from the compact answer, and got a quarter of them wrong.
 */
export function tokensOf(
  collections: readonly { readonly id: string; readonly name: string; readonly defaultModeId?: string }[],
  rows: readonly TokenRow[],
  modesOf: (collection: { readonly id: string }) => readonly { readonly modeId: string; readonly name: string }[]
): { collections: Array<{ name: string; modes: Record<string, Record<string, unknown>> }>; css: string; unresolved?: string[] } {
  const unresolved: string[] = []
  const out: Array<{ name: string; modes: Record<string, Record<string, unknown>> }> = []
  const css: string[] = []
  for (const collection of collections) {
    const mine = rows.filter((row) => row.entry.collectionId === collection.id)
    if (mine.length === 0) continue
    const modes: Record<string, Record<string, unknown>> = {}
    for (const mode of modesOf(collection)) {
      const values: Record<string, unknown> = {}
      for (const row of mine) {
        const resolved = row.resolved?.[mode.modeId] as { value?: unknown; error?: string } | undefined
        const raw = row.entry.valuesByMode[mode.modeId]
        if (resolved && 'value' in resolved) values[row.entry.name] = tokenValue(resolved.value)
        else if (!ALIAS(raw) && raw !== undefined) values[row.entry.name] = tokenValue(raw)
        else unresolved.push(`${row.entry.name} (${mode.name})`)
      }
      modes[mode.name] = values
      const selector = mode.modeId === collection.defaultModeId ? ':root' : `[data-mode="${mode.name}"]`
      const lines = Object.entries(values).map(([name, value]) => `  ${cssName(name)}: ${typeof value === 'number' ? `${value}px` : String(value)};`)
      css.push(`/* ${collection.name} · ${mode.name} */\n${selector} {\n${lines.join('\n')}\n}`)
    }
    out.push({ name: collection.name, modes })
  }
  return { collections: out, css: css.join('\n\n'), ...(unresolved.length ? { unresolved } : {}) }
}
