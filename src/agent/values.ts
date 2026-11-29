/**
 * Agent listener — value and reference plumbing shared by the mutating ops.
 *
 * An agent types JSON by hand: it names a variable `"Colors/orange/500"` rather than
 * `VariableID:95:9010`, and writes a colour as `"#FB5B0A"` rather than four floats. Everything
 * that turns designer-readable text into Figma's own shapes (and back, so a write can report
 * what it replaced) lives here — the ops themselves then read as intent.
 */

import { formatHex, parseHex, type Rgb } from '../tokens/color.ts'
import { buildEasing, colourFrom } from '../canvas/props.ts'

/* ------------------------------------------------------------------ colour */

export interface Rgba extends Rgb {
  a: number
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value)

/**
 * Accepts `#RGB`, `#RRGGBB`, `#RRGGBBAA`, `"#RRGGBB 40%"`, the `{r,g,b,a}` floats Figma itself
 * returns, and — through Figma's own parser — a CSS colour (`oklch(…)`, `color(display-p3 …)`) or
 * the API's `{ space, …channels, alpha? }` object. A variable holds plain RGBA, so those last two
 * arrive as their projection into the document's profile. The `hex + percent` form exists because
 * that is how an alpha token reads in the variables panel — `alpha/black/40` is `#000000` at 40%,
 * not `#00000066`.
 */
export function parseColor(input: unknown): Rgba | null {
  if (typeof input === 'object' && input !== null) {
    if ('space' in input) {
      const colour = colourFrom(input)
      return colour ? { r: colour.r, g: colour.g, b: colour.b, a: colour.a } : null
    }
    const raw = input as Record<string, unknown>
    if (['r', 'g', 'b'].every((key) => typeof raw[key] === 'number')) {
      return {
        r: clamp01(raw.r as number),
        g: clamp01(raw.g as number),
        b: clamp01(raw.b as number),
        a: typeof raw.a === 'number' ? clamp01(raw.a) : 1,
      }
    }
    return null
  }
  if (typeof input !== 'string') return null

  const text = input.trim()
  const withPercent = /^(#?[0-9a-fA-F]{3,8})\s*[@/]?\s*([0-9.]+)\s*%$/.exec(text)
  if (withPercent) {
    const rgb = parseHex(withPercent[1])
    if (!rgb) return null
    return { ...rgb, a: clamp01(Number(withPercent[2]) / 100) }
  }

  const hex = text.replace(/^#/, '')
  if (/^[0-9a-fA-F]{8}$/.test(hex)) {
    const rgb = parseHex(hex.slice(0, 6))
    if (!rgb) return null
    return { ...rgb, a: parseInt(hex.slice(6, 8), 16) / 255 }
  }
  const rgb = parseHex(text)
  if (rgb) return { ...rgb, a: 1 }
  const colour = colourFrom(text)
  return colour ? { r: colour.r, g: colour.g, b: colour.b, a: colour.a } : null
}

/** `#RRGGBB`, plus the alpha as a percentage when it is not opaque — the variables-panel form. */
export function describeColor(color: Rgba): string {
  const hex = formatHex(color)
  return color.a >= 0.999 ? hex : `${hex} ${Math.round(color.a * 100)}%`
}

/* -------------------------------------------------------------- references */

const VARIABLE_ID = /^VariableID:/
const COLLECTION_ID = /^VariableCollectionId:/

/** `"Colors"` or the raw `VariableCollectionId:…`. Name match is case-insensitive. */
export async function resolveCollection(ref: unknown): Promise<VariableCollection> {
  if (typeof ref !== 'string' || ref === '') throw new Error('collection reference must be a non-empty string')
  if (COLLECTION_ID.test(ref)) {
    const collection = await figma.variables.getVariableCollectionByIdAsync(ref)
    if (!collection) throw new Error(`no variable collection with id ${ref}`)
    return collection
  }
  const collections = await figma.variables.getLocalVariableCollectionsAsync()
  const matches = collections.filter((collection) => collection.name.toLowerCase() === ref.toLowerCase())
  if (matches.length === 0) {
    throw new Error(`no local collection named "${ref}" — have: ${collections.map((c) => c.name).join(', ')}`)
  }
  if (matches.length > 1) throw new Error(`"${ref}" names ${matches.length} collections — use the id`)
  return matches[0]
}

/** A published variable is addressed by its `key` — 40 hex characters, no prefix — which is
 * what distinguishes it from every local reference form. Nothing local ever looks like this:
 * ids carry a `VariableID:` prefix and names carry slashes. */
const LIBRARY_KEY = /^[0-9a-f]{20,}$/i

export const isLibraryKey = (ref: unknown): ref is string => typeof ref === 'string' && LIBRARY_KEY.test(ref)

/**
 * A local variable *or* a library one. Importing a key is what turns "the design system
 * publishes this colour" into something this file can actually alias — it is the whole
 * mechanism behind one library inheriting another's tokens.
 */
export async function resolveVariableRef(ref: unknown): Promise<Variable> {
  if (isLibraryKey(ref)) {
    try {
      return await figma.variables.importVariableByKeyAsync(ref as string)
    } catch (err) {
      throw new Error(
        `no library variable with key ${ref} — is that library enabled in this file? ` +
          `(${String((err as Error)?.message || err)})`
      )
    }
  }
  return resolveVariable(ref)
}

/**
 * `VariableID:…`, `"Colors/orange/500"` (collection-qualified) or `"orange/500"` when the name
 * is unique across local collections. Ambiguity is an error rather than a coin flip: a recolor
 * that silently wrote to the wrong collection is worse than one that stops.
 */
export async function resolveVariable(ref: unknown): Promise<Variable> {
  if (typeof ref !== 'string' || ref === '') throw new Error('variable reference must be a non-empty string')
  if (VARIABLE_ID.test(ref)) {
    const variable = await figma.variables.getVariableByIdAsync(ref)
    if (!variable) throw new Error(`no variable with id ${ref}`)
    return variable
  }

  const variables = await figma.variables.getLocalVariablesAsync()
  const exact = variables.filter((variable) => variable.name === ref)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) {
    const owners = await collectionNames(exact)
    throw new Error(`"${ref}" exists in ${owners.join(', ')} — qualify it as "Collection/${ref}"`)
  }

  // Collection-qualified: "One/accent/primary" → collection "One", variable "accent/primary".
  // "One:accent/primary" too — a model that has just read collection "One" writes it that way.
  const colon = ref.indexOf(':')
  if (colon > 0) {
    const collectionName = ref.slice(0, colon).trim().toLowerCase()
    const variableName = ref.slice(colon + 1).trim()
    const collections = await figma.variables.getLocalVariableCollectionsAsync()
    const collection = collections.find((entry) => entry.name.toLowerCase() === collectionName)
    const match = collection && variables.find((variable) => variable.variableCollectionId === collection.id && variable.name === variableName)
    if (match) return match
  }
  const slash = ref.indexOf('/')
  if (slash > 0) {
    const collectionName = ref.slice(0, slash).toLowerCase()
    const variableName = ref.slice(slash + 1)
    const collections = await figma.variables.getLocalVariableCollectionsAsync()
    const collection = collections.find((entry) => entry.name.toLowerCase() === collectionName)
    if (collection) {
      const match = variables.find(
        (variable) => variable.variableCollectionId === collection.id && variable.name === variableName
      )
      if (match) return match
    }
  }
  // A library variable this session has already read off a layer is in the file — no need to ask
  // every enabled library for it. Measured live in Slides: a deck's theme library answered the
  // search below in minutes, for `var:White` that the slide being copied was bound to all along.
  const seen = SEEN_REMOTE.get(ref)
  if (seen) {
    const variable = await figma.variables.getVariableByIdAsync(seen).catch(() => null)
    if (variable) return variable
  }
  // Nothing local answers to the name. It may still be a variable this file USES from a library:
  // a node bound to the 3.0 collection reads back as `spacing/m`, which exists nowhere locally, so
  // sending that reading back was refused for a token the file plainly holds. The libraries are
  // searched last because it costs a round trip each, and only ever after the local answer failed.
  const fromLibrary = await libraryVariable(ref)
  if (fromLibrary) return fromLibrary
  throw new Error(`no variable named "${ref}"`)
}

/** Library variables met while reading, by name → id; a name met twice with two ids is dropped. */
const SEEN_REMOTE = new Map<string, string>()
const AMBIGUOUS = new Set<string>()

/** Called by a read that has resolved a bound variable, so a write of the same name finds it. */
export function rememberVariable(variable: { id: string; name: string; remote: boolean }): void {
  if (!variable.remote || AMBIGUOUS.has(variable.name)) return
  const known = SEEN_REMOTE.get(variable.name)
  if (known && known !== variable.id) {
    SEEN_REMOTE.delete(variable.name)
    AMBIGUOUS.add(variable.name)
  } else SEEN_REMOTE.set(variable.name, variable.id)
}

/** A variable of that name in an enabled library, imported so it can be bound here. */
async function libraryVariable(ref: string): Promise<Variable | null> {
  let collections: Array<{ key: string; name: string }>
  try {
    collections = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()
  } catch {
    return null
  }

  // The whole name first, in every library. A token name is full of slashes — `spacing/m` is a
  // name, not the collection "spacing" — so reading the first slash as a qualifier searched a
  // collection that does not exist and found nothing anywhere.
  for (const collection of collections) {
    const found = await inLibrary(collection.key, ref)
    if (found) return found
  }

  // Only then as "Collection/name", which is how a local clash is spelled, so the same spelling
  // works on both sides of the file boundary.
  const slash = ref.indexOf('/')
  if (slash > 0) {
    const wantedCollection = ref.slice(0, slash).toLowerCase()
    const name = ref.slice(slash + 1)
    for (const collection of collections) {
      if (collection.name.toLowerCase() !== wantedCollection) continue
      const found = await inLibrary(collection.key, name)
      if (found) return found
    }
  }
  return null
}

async function inLibrary(collectionKey: string, name: string): Promise<Variable | null> {
  try {
    const inside = await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collectionKey)
    const found = inside.find((one) => one.name === name)
    return found ? await figma.variables.importVariableByKeyAsync(found.key) : null
  } catch {
    // A library that will not answer is not an error here — the next one might.
    return null
  }
}

async function collectionNames(variables: readonly Variable[]): Promise<string[]> {
  const names: string[] = []
  for (const variable of variables) {
    const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId)
    names.push(collection?.name ?? variable.variableCollectionId)
  }
  return names
}

/**
 * A mode id, a mode name (`"Dark"`), or `"*"` for every mode in the collection. Omitted means
 * the collection default — right for a single-mode primitive collection, and explicit enough
 * to be safe for a themed one, where omitting it would otherwise silently write one theme.
 */
export function resolveModes(collection: VariableCollection, ref: unknown): Array<{ modeId: string; name: string }> {
  if (ref === undefined || ref === null || ref === '') {
    const fallback = collection.modes.find((mode) => mode.modeId === collection.defaultModeId) ?? collection.modes[0]
    return [{ modeId: fallback.modeId, name: fallback.name }]
  }
  if (ref === '*') return collection.modes.map((mode) => ({ modeId: mode.modeId, name: mode.name }))
  if (typeof ref !== 'string') throw new Error('mode must be a string')

  const byId = collection.modes.find((mode) => mode.modeId === ref)
  if (byId) return [{ modeId: byId.modeId, name: byId.name }]
  const byName = collection.modes.filter((mode) => mode.name.toLowerCase() === ref.toLowerCase())
  if (byName.length === 1) return [{ modeId: byName[0].modeId, name: byName[0].name }]
  throw new Error(
    `collection "${collection.name}" has no mode "${ref}" — have: ${collection.modes.map((m) => m.name).join(', ')}`
  )
}

/* ------------------------------------------------------------------ values */

export function isAlias(value: unknown): value is VariableAlias {
  return typeof value === 'object' && value !== null && (value as VariableAlias).type === 'VARIABLE_ALIAS'
}

function composedColorValue(value: unknown): VariableComposedColor | null {
  if (typeof value !== 'object' || value === null) return null
  const entry = value as Record<string, unknown>
  const color = isAlias(entry.color) ? entry.color : parseColor(entry.color)
  const opacity = isAlias(entry.opacity)
    ? entry.opacity
    : typeof entry.opacity === 'number'
      ? entry.opacity
      : null
  if (!color || opacity === null) return null
  if (isAlias(color)) return { color, opacity }
  return isAlias(opacity) ? { color, opacity } : null
}

/** What a value looks like in a report: `#FB5B0A`, `→ Colors/orange/500`, `12`, `true`. */
export async function describeValue(value: VariableValue | undefined): Promise<string> {
  if (value === undefined) return '(unset)'
  if (isAlias(value)) {
    const target = await figma.variables.getVariableByIdAsync(value.id)
    if (!target) return `→ ${value.id}`
    // A remote target is the point of an inheritance pass — the report has to say so, or a
    // designer cannot tell a repointed token from one that merely moved a rung.
    return target.remote ? `→ ${target.name} (library)` : `→ ${target.name}`
  }
  const composedColor = composedColorValue(value)
  if (composedColor) {
    const color = isAlias(composedColor.color)
      ? await describeValue(composedColor.color)
      : describeColor({ ...composedColor.color, a: 'a' in composedColor.color ? composedColor.color.a : 1 })
    const opacity = isAlias(composedColor.opacity)
      ? await describeValue(composedColor.opacity)
      : `${composedColor.opacity}%`
    return `${color} · opacity ${opacity}`
  }
  if (typeof value === 'object' && value !== null && 'r' in value) {
    const color = value as RGBA | RGB
    return describeColor({ r: color.r, g: color.g, b: color.b, a: 'a' in color ? color.a : 1 })
  }
  // An EASING variable holds a curve, and `String(…)` on one says "[object Object]" — which is
  // what a freshly created motion token reported until this line existed.
  if (typeof value === 'object' && value !== null && 'type' in value) {
    const easing = value as MotionEasing
    if (easing.type === 'CUSTOM_CUBIC_BEZIER' && easing.easingFunctionCubicBezier) {
      const { x1, y1, x2, y2 } = easing.easingFunctionCubicBezier
      return `bezier(${x1}, ${y1}, ${x2}, ${y2})`
    }
    // A Motion easing carries a NORMALIZED spring — one `bounce` from 0 to 1 — where a prototype
    // transition carries a physical one (mass, stiffness, damping). Two shapes, one field name.
    const spring = easing.easingFunctionSpring as { bounce?: number } | undefined
    if (spring && typeof spring.bounce === 'number') return `${easing.type} (bounce ${Math.round(spring.bounce * 1000) / 1000})`
    return easing.type
  }
  return String(value)
}

/**
 * Turns one agent-supplied value into a `VariableValue` of the target's own type. `{ alias }`
 * points at another variable; anything else is read as the literal the variable's type expects,
 * so a `FLOAT` token can never be handed a colour by accident.
 */
export async function coerceVariableValue(
  variable: Variable,
  raw: unknown,
  scopeOverride?: readonly string[]
): Promise<VariableValue> {
  if (typeof raw === 'object' && raw !== null && 'alias' in (raw as Record<string, unknown>)) {
    const target = await resolveVariableRef((raw as Record<string, unknown>).alias)
    if (target.id === variable.id) throw new Error(`"${variable.name}" cannot alias itself`)
    if (target.resolvedType !== variable.resolvedType) {
      throw new Error(
        `"${variable.name}" is ${variable.resolvedType} but "${target.name}" is ${target.resolvedType}`
      )
    }
    return figma.variables.createVariableAlias(target)
  }

  if (variable.resolvedType === 'COLOR' && typeof raw === 'object' && raw !== null && 'color' in raw) {
    const input = raw as Record<string, unknown>
    let color: RGB | RGBA | VariableAlias
    if (typeof input.color === 'object' && input.color !== null && 'alias' in input.color) {
      const target = await resolveVariableRef((input.color as Record<string, unknown>).alias)
      if (target.id === variable.id) throw new Error(`"${variable.name}" cannot use itself as its composed color`)
      if (target.resolvedType !== 'COLOR') {
        throw new Error(`"${variable.name}" color needs a COLOR variable — "${target.name}" is ${target.resolvedType}`)
      }
      color = figma.variables.createVariableAlias(target)
    } else {
      const parsed = parseColor(input.color)
      if (!parsed) throw new Error(`"${variable.name}" needs a base colour or COLOR alias in "color"`)
      color = parsed
    }

    let opacity: number | VariableAlias
    if (typeof input.opacity === 'object' && input.opacity !== null && 'alias' in input.opacity) {
      const target = await resolveVariableRef((input.opacity as Record<string, unknown>).alias)
      if (target.resolvedType !== 'FLOAT') {
        throw new Error(`"${variable.name}" opacity needs a FLOAT variable — "${target.name}" is ${target.resolvedType}`)
      }
      opacity = figma.variables.createVariableAlias(target)
    } else {
      const percent =
        typeof input.opacity === 'string' && input.opacity.trim().endsWith('%')
          ? Number(input.opacity.trim().slice(0, -1))
          : input.opacity
      if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
        throw new Error(`"${variable.name}" composed opacity must be between 0% and 100%`)
      }
      opacity = percent
    }

    if (isAlias(color)) return { color, opacity }
    if (isAlias(opacity)) return { color, opacity }
    throw new Error(`"${variable.name}" composed color needs a variable alias in "color" or "opacity"`)
  }

  switch (variable.resolvedType) {
    case 'COLOR': {
      const color = parseColor(raw)
      if (!color) throw new Error(`"${variable.name}" needs a colour — got ${JSON.stringify(raw)}`)
      return { r: color.r, g: color.g, b: color.b, a: color.a }
    }
    case 'FLOAT': {
      const opacityScoped = (scopeOverride ?? variable.scopes).some(
        (scope) => scope === 'OPACITY' || scope === 'COLOR_OPACITY'
      )
      const percent =
        typeof raw === 'string' && raw.trim().endsWith('%')
          ? Number(raw.trim().slice(0, -1))
          : null
      if (percent !== null && !opacityScoped) {
        throw new Error(`"${variable.name}" accepts a percent only when scoped OPACITY or COLOR_OPACITY`)
      }
      const num = percent ?? (typeof raw === 'string' ? Number(raw) : raw)
      if (typeof num !== 'number' || !Number.isFinite(num)) {
        throw new Error(`"${variable.name}" needs a number — got ${JSON.stringify(raw)}`)
      }
      if (opacityScoped && (num < 0 || num > 100)) {
        throw new Error(`"${variable.name}" opacity must be between 0% and 100% — got ${num}%`)
      }
      return num
    }
    case 'BOOLEAN': {
      if (typeof raw === 'boolean') return raw
      if (raw === 'true') return true
      if (raw === 'false') return false
      throw new Error(`"${variable.name}" needs a boolean — got ${JSON.stringify(raw)}`)
    }
    case 'STRING': {
      if (typeof raw !== 'string') throw new Error(`"${variable.name}" needs a string — got ${JSON.stringify(raw)}`)
      return raw
    }
    case 'TIMING': {
      // Figma's newest variable types. A TIMING is a duration in seconds, so it reads like a
      // FLOAT and is kept separate only because Figma keeps it separate.
      const seconds = typeof raw === 'string' ? Number(raw) : raw
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
        throw new Error(`"${variable.name}" needs a number of seconds — got ${JSON.stringify(raw)}`)
      }
      return seconds
    }
    case 'EASING': {
      // And an EASING holds a curve, which is the same thing a prototype link's `easing` takes —
      // so it is read by the same function rather than by a second one that could disagree.
      const problems: string[] = []
      const easing = buildEasing(
        typeof raw === 'string' ? { easing: raw } : (raw as Record<string, unknown>),
        (message) => problems.push(message)
      )
      if (!easing) throw new Error(`"${variable.name}" needs a curve — ${problems.join(' · ')}`)
      // A spring means two different things in the two places Figma keeps easings: a prototype
      // transition holds mass, stiffness and damping, while a Motion easing holds one normalized
      // `bounce`. Figma converts between them, so the caller keeps saying the physical one.
      if (easing.type === 'CUSTOM_SPRING' && easing.easingFunctionSpring) {
        const physical = easing.easingFunctionSpring
        return {
          type: 'CUSTOM_SPRING',
          easingFunctionSpring: {
            bounce: figma.motion.physicalSpringToNormalized({
              mass: physical.mass,
              stiffness: physical.stiffness,
              damping: physical.damping,
            }),
          },
        } as MotionEasing
      }
      return easing as MotionEasing
    }
  }
}
