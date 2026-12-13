/**
 * Walking a property plan onto a real node.
 *
 * Deliberately dumb: `props.ts` decided what to do and in what order, so everything here is one
 * `switch` and a lot of care about what Figma refuses. Each step is applied on its own and
 * reported on its own — a node that took nine properties and refused the tenth says exactly
 * that, rather than failing whole or claiming success.
 *
 * `before` is read per property rather than up front: reading the whole node costs more than the
 * write does, and a caller wants to know what THIS write displaced, not what the node used to
 * look like in general.
 */

import { merge3d } from './space3d.ts'
import { resolveCollection, resolveModes, resolveVariableRef } from '../agent/values.ts'
import { componentFor, humanPropertyName, resolveProperties } from './components.ts'
import {
  colourFrom,
  describeLinks,
  GRID_TOKEN_FIELDS,
  gridSpecsOf,
  RANGE_BINDABLE,
  formatGridTrack,
  gradientHandles,
  gradientTransform,
  measure,
  parseGridTrack,
  repeatWords,
  resolveRanges,
  solidColourOf,
} from './props.ts'
import { addressIn } from './overrides.ts'
import { SHADER_SETTING_NAMES_KEY, shaderSettingNames } from './keyframes.ts'
import { styleFor } from './styles.ts'
import { decorationWords, planDecoration } from './decoration.ts'
import { connectorWords, pageIdOf, tableWords, transitionWords, type SlideTransitionValue } from './board.ts'
import { resolveMotionStyleTarget } from './motion-styles.ts'
import type {
  ColourInput,
  FontSpec,
  GradientRef,
  GridSpec,
  ImageRef,
  PaintRef,
  PlannedAction,
  PlannedCondition,
  PlannedOperand,
  PropStep,
  RepeatModifierInput,
  ShaderRef,
  TextRun,
  VideoRef,
} from './props.ts'

export interface AppliedProp {
  property: string
  before?: unknown
  after?: unknown
  /** Present when this one property could not be applied — the rest still were. */
  error?: string
  /** Present when the write landed and will not show — an opacity on a preserve-3D container. */
  note?: string
  /** Present when the write changed something nobody named — a Buzz format resizing its asset. */
  sideEffect?: string
  /** Present when the write was left out because the style the layer follows already gives it. */
  kept?: string
  /** Present when the step took half a second or more. */
  ms?: number
}

/** A step that took long enough to notice says how long — a 27 s create used to say nothing. */
function withTime(result: AppliedProp, started: number): AppliedProp {
  const ms = Date.now() - started
  return ms >= 500 ? { ...result, ms } : result
}

/**
 * A font once per plugin session.
 *
 * Figma documents a repeat `loadFontAsync` as returning at once. Measured live it does not: on a
 * fresh bulleted, underlined text the SECOND load of a font loaded a moment earlier to make the
 * node took 11 s, then 60 s, growing with the text on the page. A loaded font stays loaded for
 * the run, so a font this session has loaded is not awaited again.
 */
const LOADED_FONTS = new Set<string>()

// CSS weights are named inconsistently across font families, e.g. Semi Bold vs
// SemiBold. Never change family, weight or axes to approximate a missing font.
const STYLE_ALIASES = new Map<string, string>()
async function loadNamedFace(input: FontNameInput): Promise<FontNameInput> {
  if (!input.style) {
    await ensureFont(input)
    return input
  }
  const key = JSON.stringify([input.family, input.style])
  const known = STYLE_ALIASES.get(key)
  const font = known ? { ...input, style: known } : input
  try {
    await ensureFont(font)
    return font
  } catch (error) {
    const alias = input.style.replace(/^(Semi|Extra) (Bold|Light)(?= |$)/, '$1$2')
    if (known || alias === input.style) throw error
    const alternative = { ...input, style: alias }
    await ensureFont(alternative)
    STYLE_ALIASES.set(key, alias)
    return alternative
  }
}

export async function ensureFont(font: FontName | FontNameInput | { family: string; style?: string }): Promise<void> {
  const key = `${font.family}|${font.style ?? ''}|${JSON.stringify((font as { variationSettings?: unknown }).variationSettings ?? null)}`
  if (LOADED_FONTS.has(key)) return
  await figma.loadFontAsync(font as FontName)
  LOADED_FONTS.add(key)
}

/**
 * Whether a write would only repeat what a followed style already gives.
 *
 * Figma detaches a layer from its style the moment a property the style governs is assigned —
 * even to the value it already has. A read says both things (`textStyle: "H1"` and the font size
 * H1 gives), so a read sent straight back used to arrive with every style link cut. Same value,
 * style held: the write is left out and the report says why.
 */
async function keptByStyle(node: SceneNode, slot: string, same: boolean): Promise<string | null> {
  if (!same) return null
  const id = (node as unknown as Record<string, unknown>)[slot]
  if (typeof id !== 'string' || id === '') return null
  const style = await figma.getStyleByIdAsync(id).catch(() => null)
  return style ? `follows ${style.name}` : null
}

/** The text properties a text style governs — assigning any of them cuts the link. */
const TEXT_STYLE_FIELDS = new Set([
  'fontSize',
  'textCase',
  'textDecoration',
  'paragraphSpacing',
  'paragraphIndent',
  'listSpacing',
  'leadingTrim',
  'hangingPunctuation',
  'hangingList',
])

export interface ApplyReport {
  applied: AppliedProp[]
  failed: number
}

/** The GRID half of a frame — typed here because the installed typings lag the runtime in places. */
interface GridFrame {
  gridRowCount: number
  gridColumnCount: number
  gridAutoTracks: 'NONE' | 'ROWS'
  gridRowGap: number
  gridColumnGap: number
  gridRowSizes: Array<{ type: 'FIXED' | 'FLEX' | 'HUG'; value?: number }>
  gridColumnSizes: Array<{ type: 'FIXED' | 'FLEX' | 'HUG'; value?: number }>
  gridItemsPositioning: 'MANUAL' | 'ROW_AUTO_FLOW'
  reorderRows(options: { fromIndices: number[]; insertionIndex: number }): unknown
  reorderColumns(options: { fromIndices: number[]; insertionIndex: number }): unknown
}

/**
 * Every manual track a node holds, as the field that addresses it — what "take them all off"
 * has to walk. Paints and effects are keyed by index under their collection, the rest by name;
 * `properties` (component-property tracks) are left alone, since nothing here writes them.
 */
function manualTrackFields(tracks: Record<string, unknown> | undefined): Array<{ name: string; field: unknown }> {
  const out: Array<{ name: string; field: unknown }> = []
  if (!tracks) return out
  for (const [key, value] of Object.entries(tracks)) {
    if (value === undefined || value === null) continue
    if (key === 'fills' || key === 'strokes') {
      for (const index of Object.keys(value as object)) {
        out.push({ name: `${key}[${index}]`, field: { type: 'INDEXED_ITEM', collection: key, index: Number(index) } })
      }
    } else if (key === 'effects') {
      for (const [index, fields] of Object.entries(value as Record<string, Record<string, unknown>>)) {
        for (const field of Object.keys(fields ?? {})) {
          if (field === 'properties') continue
          out.push({ name: `effects[${index}].${field}`, field: { type: 'INDEXED_ITEM', collection: 'effects', index: Number(index), field } })
        }
      }
    } else if (key !== 'properties') {
      out.push({ name: key, field: { type: 'PROPERTY', name: key } })
    }
  }
  return out
}

/** What a grid looked like before a layout step touched it, in the words the step takes. */
function gridBefore(frame: FrameNode): Record<string, unknown> {
  const grid = frame as unknown as Partial<GridFrame>
  return {
    rows: grid.gridRowCount,
    columns: grid.gridColumnCount,
    rowGap: grid.gridRowGap,
    columnGap: grid.gridColumnGap,
    ...(grid.gridRowSizes ? { rowSizes: grid.gridRowSizes.map(formatGridTrack) } : {}),
    ...(grid.gridColumnSizes ? { columnSizes: grid.gridColumnSizes.map(formatGridTrack) } : {}),
    positioning: grid.gridItemsPositioning,
  }
}

/**
 * @param dry report what each step would do, touching nothing. The `before` is real; the `after`
 *            is what the caller asked for.
 */
export async function applyProps(node: SceneNode, steps: readonly PropStep[], dry = false): Promise<ApplyReport> {
  const applied: AppliedProp[] = []
  let failed = 0

  for (const step of steps) {
    const started = Date.now()
    try {
      // A step can also fail in part — `properties` sets four of five and names the fifth — so
      // the report is what decides, not only whether something was thrown.
      const result = await applyStep(node, step, dry)
      if (result.error) failed++
      const unseen = result.error ? null : notRenderedNote(node, result.property, dry ? step : null)
      const timed = withTime(result, started)
      applied.push(unseen ? { ...timed, note: unseen } : timed)
    } catch (error) {
      failed++
      applied.push(withTime({ property: propertyOf(step), error: String((error as Error)?.message || error) }, started))
    }
  }
  return { applied, failed }
}

function rememberShaderSettingName(node: SceneNode, id: string, name: string): void {
  try {
    node.setPluginData(SHADER_SETTING_NAMES_KEY, JSON.stringify({ ...shaderSettingNames(node), [id]: name }))
  } catch {
    /* a node that keeps no plugin data still has its track; only the name is not remembered */
  }
}

/**
 * Which shader, and which of its settings, a planned track means.
 *
 * The stack and the place may be left out: the first shader in the stack is then the one. The
 * setting is matched by the author's name against the definitions the applied shader carries, and
 * — for a setting that is already animated, which Figma no longer names — against the names kept
 * from the last time. An id is taken as it is.
 */
function resolveShaderSetting(
  node: SceneNode,
  plan: { collection: 'fills' | 'strokes' | 'effects'; index?: number; setting: string }
): { collection: 'fills' | 'strokes' | 'effects'; index: number; id: string; name?: string } {
  const what = plan.collection === 'fills' ? 'fill' : plan.collection === 'strokes' ? 'stroke' : 'effect'
  const stack = (node as unknown as Record<string, unknown>)[plan.collection]
  if (!Array.isArray(stack)) throw new Error(`a ${node.type} has no ${plan.collection}`)
  const isShader = (entry: unknown) => (entry as { type?: string } | null)?.type === 'SHADER'
  const index = plan.index ?? stack.findIndex(isShader)
  if (index < 0) throw new Error(`this layer has no shader ${what} — put one on it first (fill: { shader })`)
  const shader = stack[index] as { type?: string; propertyMetadata?: Record<string, { name?: string } | undefined> } | undefined
  if (!isShader(shader)) throw new Error(`${plan.collection}[${index}] is not a shader — it is ${shader ? String(shader.type) : 'not there'}`)

  const names: Record<string, string> = { ...shaderSettingNames(node) }
  for (const [id, definition] of Object.entries(shader?.propertyMetadata ?? {})) if (definition?.name) names[id] = definition.name
  const wanted = plan.setting.trim()
  if (/^\d+:\d+$/.test(wanted)) return { collection: plan.collection, index, id: wanted, ...(names[wanted] ? { name: names[wanted] } : {}) }
  const match = Object.entries(names).find(([, name]) => name.toLowerCase() === wanted.toLowerCase())
  if (!match) {
    const offered = Object.values(names)
    throw new Error(
      `this shader has no setting called "${wanted}" — ` +
        (offered.length > 0 ? `it has: ${offered.join(', ')}` : 'and it names none of its settings here; give the setting id instead')
    )
  }
  return { collection: plan.collection, index, id: match[0], name: match[1] }
}

/** The properties a preserve-3D container keeps and does not draw, by the name a report gives them. */
const UNSEEN_UNDER_PRESERVE_3D: readonly string[] = ['opacity', 'blendMode', 'effects', 'effectStyle', 'clipsContent', 'scene3d']

/**
 * What a preserve-3D container is set to and Figma does not draw: its opacity, blend mode,
 * effects and clip. Figma takes the write and keeps the value (seen live upstream), so the report
 * would otherwise read as a change that happened on the canvas.
 */
export function unseenUnderPreserve3d(node: unknown, planned?: { preserve3d?: boolean } | null): string[] {
  const bag = (node ?? {}) as Record<string, unknown>
  const preserve = planned?.preserve3d ?? (bag.scene3d as { preserve3d?: boolean } | null | undefined)?.preserve3d
  if (preserve !== true) return []
  const unseen: string[] = []
  if (typeof bag.opacity === 'number' && bag.opacity < 1) unseen.push('opacity')
  if (typeof bag.blendMode === 'string' && bag.blendMode !== 'PASS_THROUGH' && bag.blendMode !== 'NORMAL') unseen.push('blend mode')
  if (Array.isArray(bag.effects) && bag.effects.some((effect) => (effect as { visible?: boolean })?.visible !== false)) unseen.push('effects')
  if (bag.clipsContent === true) unseen.push('clip')
  return unseen
}

function notRenderedNote(node: SceneNode, property: string, dryStep: PropStep | null): string | null {
  if (!UNSEEN_UNDER_PRESERVE_3D.includes(property)) return null
  // A dry run has not switched preserve-3D on yet; the step it is previewing says whether it would.
  const planned =
    dryStep?.step === 'space3d' && dryStep.property === 'scene3d' && dryStep.value.kind === 'scene' && dryStep.value.fields.preserve3d !== undefined
      ? { preserve3d: dryStep.value.fields.preserve3d }
      : null
  const unseen = unseenUnderPreserve3d(node, planned)
  if (unseen.length === 0) return null
  return `Figma does not draw ${unseen.join(', ')} on a preserve-3D container — the value is kept, the canvas does not change; put ${unseen.length === 1 ? 'it' : 'them'} on a parent frame that does not preserve 3D`
}

/** The node types Figma gives a `scene3d` (typings 1.143.0, beta). */
const SCENE_3D_HOLDERS: readonly string[] = ['FRAME', 'COMPONENT', 'INSTANCE']

/** Figma's names for the four tracks that animate a layer's own 3D transform. */
const TRANSFORM_3D_TRACKS: readonly string[] = [
  'TRANSFORM_3D_TRANSLATION_Z',
  'TRANSFORM_3D_ROTATION_X',
  'TRANSFORM_3D_ROTATION_Y',
  'TRANSFORM_3D_ROTATION_Z',
]

const propertyOf = (step: PropStep): string => {
  switch (step.step) {
    case 'assign':
    case 'paint':
    case 'space3d':
      return step.property
    case 'overrides':
      return 'overrides'
    case 'keyframes':
      return 'keyframes'
    case 'strokeProfile':
      return 'strokeProfile'
    case 'timeline':
      return 'timeline'
    case 'font':
      return 'fontName'
    case 'text':
      return 'characters'
    case 'resize':
      return 'size'
    case 'radius':
      return 'cornerRadius'
    case 'reparent':
      return 'parent'
    // A refusal should name the slot the caller wrote, the way a success does — "style" tells
    // them nothing about which of the five they got wrong.
    case 'style':
      return step.slot
    case 'textRange':
      return step.field
    case 'flip':
      return 'flip'
    case 'rescale':
      return 'scale'
    case 'aspect':
      return 'aspectLock'
    // `layout`, `constraints` and `lineHeight` are named after themselves.
    default:
      return step.step
  }
}

async function applyStep(node: SceneNode, step: PropStep, dry: boolean): Promise<AppliedProp> {
  const bag = node as unknown as Record<string, unknown>

  // A sticky, a FigJam shape and a connector carry their words on a text sublayer, not on
  // themselves — so the text half of the vocabulary is walked onto that sublayer, and `text`,
  // `fontSize` or `runs` on a sticky mean what they mean on a text layer.
  const sublayer = textSublayerFor(node, step)
  if (sublayer) return applyStep(sublayer, step, dry)

  switch (step.step) {
    case 'assign': {
      if (!(step.property in bag)) throw new Error(`a ${node.type} has no ${step.property}`)
      // Figma Slides numbers slides by position and names rows itself; a name set here is taken
      // and dropped (seen live: "Coverage" became "2", "Row two" stayed "Section").
      if (step.property === 'name' && (node.type === 'SLIDE' || node.type === 'SLIDE_ROW')) {
        throw new Error(`Figma Slides names a ${node.type === 'SLIDE' ? 'slide by its position' : 'slide row itself'} — a name given here does not stay`)
      }
      const before = bag[step.property]
      // Text properties refuse to move until the font is loaded, whatever they are — a size
      // change on a text node whose font is unavailable throws the same way characters do.
      if (isText(node) && TEXT_PROPERTIES.includes(step.property)) await loadNodeFont(node)
      const kept = TEXT_STYLE_FIELDS.has(step.property)
        ? await keptByStyle(node, 'textStyleId', JSON.stringify(before) === JSON.stringify(step.value))
        : null
      if (kept) return { property: step.property, before, after: before, kept }
      if (!dry) await withNamedFont(() => (bag[step.property] = step.value))
      // A name is read back: a node Figma names itself takes the assignment and keeps its own,
      // and a report of the request would say a rename happened that did not.
      if (!dry && step.property === 'name' && bag.name !== step.value) {
        return { property: 'name', before, after: bag.name, error: `Figma kept "${String(bag.name)}"` }
      }
      return { property: step.property, before, after: step.value }
    }

    case 'space3d': {
      // The scene exists on exactly these three; a group or a shape has depth of its own but no
      // scene to put children in.
      if (step.property === 'scene3d' && !SCENE_3D_HOLDERS.includes(node.type)) {
        throw new Error(`a ${node.type} has no 3D scene — only a FRAME, COMPONENT or INSTANCE does`)
      }
      // Beta in Figma: a build or a node type without it says so by name, not with a TypeError.
      if (!(step.property in bag)) {
        throw new Error(`a ${node.type} has no ${step.property} — 3D transforms are beta, on frames, shapes and text; scene3d only on frames, components and instances`)
      }
      const before = bag[step.property]
      const after = merge3d(step.property, before, step.value)
      if (!dry) bag[step.property] = after
      return { property: step.property, before, after: dry ? after : bag[step.property] }
    }

    case 'font': {
      if (!isText(node)) throw new Error(`only a text node has a font, not a ${node.type}`)
      const before = describeFont(node.fontName)
      const font = await loadNamedFace(step.font)
      const kept = await keptByStyle(node, 'textStyleId', before === describeFont(font))
      if (kept) return { property: 'fontName', before, after: before, kept }
      // The 1.141 docs explicitly accept FontNameInput here, but the generated property type
      // still says FontName. Keep the cast at this one upstream mismatch rather than requiring
      // a fake style and defeating variable-font instance selection.
      if (!dry) (node as unknown as { fontName: FontNameInput }).fontName = font
      return { property: 'fontName', before, after: describeFont(font) }
    }

    case 'text': {
      if (!isText(node)) throw new Error(`only a text node has characters, not a ${node.type}`)
      await loadNodeFont(node)
      const before = node.characters
      if (!dry) node.characters = step.characters
      return { property: 'characters', before, after: step.characters }
    }

    case 'lineHeight': {
      if (!isText(node)) throw new Error(`only a text node has a line height, not a ${node.type}`)
      await loadNodeFont(node)
      const before = node.lineHeight
      const after: LineHeight =
        step.value === 'AUTO' ? { unit: 'AUTO' } : { value: step.value, unit: step.unit ?? 'PIXELS' }
      const kept = await keptByStyle(node, 'textStyleId', describeMeasure(before) === describeMeasure(after))
      if (kept) return { property: 'lineHeight', before: describeMeasure(before), after: describeMeasure(before), kept }
      if (!dry) node.lineHeight = after
      return { property: 'lineHeight', before: describeMeasure(before), after: describeMeasure(after) }
    }

    case 'letterSpacing': {
      if (!isText(node)) throw new Error(`only a text node has letter spacing, not a ${node.type}`)
      await loadNodeFont(node)
      const before = node.letterSpacing
      const after: LetterSpacing = { value: step.value, unit: step.unit }
      const kept = await keptByStyle(node, 'textStyleId', describeMeasure(before) === describeMeasure(after))
      if (kept) return { property: 'letterSpacing', before: describeMeasure(before), after: describeMeasure(before), kept }
      if (!dry) node.letterSpacing = after
      return { property: 'letterSpacing', before: describeMeasure(before), after: describeMeasure(after) }
    }

    case 'resize': {
      if (typeof (node as unknown as { resize?: unknown }).resize !== 'function') {
        throw new Error(`a ${node.type} cannot be resized`)
      }
      const before = { width: round(node.width), height: round(node.height) }
      const width = step.width ?? node.width
      const height = step.height ?? node.height
      // resizeWithoutConstraints, not resize: a caller asking for a size means that size, not
      // that size plus whatever the children's constraints do to it.
      // A FigJam shape has only `resize`; it has no constraints to leave out anyway.
      const sized = node as unknown as { resizeWithoutConstraints?: (w: number, h: number) => void; resize: (w: number, h: number) => void }
      if (!dry) {
        if (typeof sized.resizeWithoutConstraints === 'function') sized.resizeWithoutConstraints(width, height)
        else sized.resize(width, height)
      }
      // Read back, because an auto-layout frame is not obliged to keep it: asking a hugging
      // frame for 260 leaves it at 157, and a report that said 260 would be a report of the
      // request rather than of the result.
      const after = dry
        ? { width: round(width), height: round(height) }
        : { width: round(node.width), height: round(node.height) }
      return { property: 'size', before, after }
    }

    case 'radius': {
      if (!('cornerRadius' in bag)) throw new Error(`a ${node.type} has no corners`)
      const corners = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const
      const before: Record<string, unknown> = {}
      const after: Record<string, unknown> = {}
      for (const corner of corners) {
        const amount = step.corners[corner]
        if (amount === undefined) continue
        const property = `${corner}Radius`
        before[property] = bag[property]
        after[property] = amount
        if (!dry) bag[property] = amount
      }
      return { property: 'cornerRadius', before, after }
    }

    case 'constraints': {
      if (!('constraints' in bag)) throw new Error(`a ${node.type} has no constraints`)
      const before = bag.constraints
      const current = (before ?? { horizontal: 'MIN', vertical: 'MIN' }) as Constraints
      const after: Constraints = {
        horizontal: (step.horizontal ?? current.horizontal) as Constraints['horizontal'],
        vertical: (step.vertical ?? current.vertical) as Constraints['vertical'],
      }
      if (!dry) bag.constraints = after
      return { property: 'constraints', before, after }
    }

    case 'layout': {
      if (!('layoutMode' in bag)) throw new Error(`a ${node.type} has no auto-layout`)
      const frame = node as FrameNode
      const before = {
        mode: frame.layoutMode,
        gap: frame.itemSpacing,
        padding: [frame.paddingTop, frame.paddingRight, frame.paddingBottom, frame.paddingLeft],
        ...(frame.layoutMode === 'GRID' ? gridBefore(frame) : {}),
      }
      const layout = step.layout
      if (!dry) {
        // Mode first: on a frame with no auto-layout, everything below is ignored until it has
        // one, and Figma reports no error about it.
        if (layout.mode) frame.layoutMode = layout.mode
        if (layout.gap !== undefined) frame.itemSpacing = layout.gap
        if (layout.padding) {
          const [top, right, bottom, left] = layout.padding as [number, number, number, number]
          frame.paddingTop = top
          frame.paddingRight = right
          frame.paddingBottom = bottom
          frame.paddingLeft = left
        }
        if (layout.primaryAxis) frame.primaryAxisAlignItems = layout.primaryAxis
        if (layout.counterAxis) frame.counterAxisAlignItems = layout.counterAxis
        if (layout.wrap !== undefined) frame.layoutWrap = layout.wrap ? 'WRAP' : 'NO_WRAP'
        // The second gap only exists once the layout wraps, so it is set after `layoutWrap`.
        if (layout.wrapGap !== undefined) frame.counterAxisSpacing = layout.wrapGap
        if (layout.alignContent !== undefined) frame.counterAxisAlignContent = layout.alignContent
        if (layout.reverseZ !== undefined) frame.itemReverseZIndex = layout.reverseZ
        if (layout.strokesInLayout !== undefined) frame.strokesIncludedInLayout = layout.strokesInLayout
        const grid = frame as unknown as GridFrame
        if (layout.rows !== undefined) grid.gridRowCount = layout.rows
        if (layout.columns !== undefined) grid.gridColumnCount = layout.columns
        if (layout.autoTracks !== undefined) grid.gridAutoTracks = layout.autoTracks
        // Moves are counted against the order before them, so they run before the sizes — which
        // describe the grid as it should END, track by track.
        if (layout.moveRows) grid.reorderRows({ fromIndices: layout.moveRows.from, insertionIndex: layout.moveRows.to })
        if (layout.moveColumns) {
          grid.reorderColumns({ fromIndices: layout.moveColumns.from, insertionIndex: layout.moveColumns.to })
        }
        if (layout.rowSizes) grid.gridRowSizes = layout.rowSizes.map((one) => parseGridTrack(one)!)
        if (layout.columnSizes) grid.gridColumnSizes = layout.columnSizes.map((one) => parseGridTrack(one)!)
        if (layout.rowGap !== undefined) grid.gridRowGap = layout.rowGap
        if (layout.columnGap !== undefined) grid.gridColumnGap = layout.columnGap
        if (layout.positioning !== undefined) grid.gridItemsPositioning = layout.positioning
      }
      return { property: 'layout', before, after: layout }
    }

    case 'repeat': {
      if (node.type !== 'TRANSFORM_GROUP') {
        throw new Error(`a ${node.type} cannot repeat — NODE_GROUP as "repeat" makes the transform group that can`)
      }
      const group = node as unknown as { transformModifiers: unknown[]; children: readonly SceneNode[] }
      const before = group.transformModifiers.map((one) => repeatWords(one as Record<string, unknown>))
      // One modifier per child, the way `transformGroup` takes them; a single spec means all of them.
      const list = Array.isArray(step.modifiers) ? step.modifiers : group.children.map(() => step.modifiers as RepeatModifierInput)
      if (list.length !== group.children.length) {
        throw new Error(`repeat names ${list.length} modifier(s) for ${group.children.length} child(ren) — one each, or a single one for all`)
      }
      if (!dry) group.transformModifiers = list as never
      return { property: 'repeat', before, after: list.map((one) => repeatWords(one as unknown as Record<string, unknown>)) }
    }

    case 'decoration': {
      if (!isText(node)) throw new Error(`only text has an underline to draw, not a ${node.type}`)
      await loadNodeFont(node)
      const target = node as unknown as Record<string, unknown>
      const before = decorationWords(target)
      if (!dry) for (const [property, value] of Object.entries(step.values)) target[property] = value
      return { property: 'decoration', before, after: decorationWords({ ...target, ...step.values }) }
    }

    case 'connector': {
      if (node.type !== 'CONNECTOR') throw new Error(`only a CONNECTOR joins two things, not a ${node.type}`)
      const before = connectorWords(bag, pageIdOf(node))
      const { labelFills, ...values } = step.values
      if (!dry) {
        for (const [property, value] of Object.entries(values)) bag[property] = value
        if (labelFills) node.textBackground.fills = labelFills
      }
      return { property: 'connector', before, after: dry ? 'would be set' : connectorWords(bag, pageIdOf(node)) }
    }

    case 'table': {
      if (node.type !== 'TABLE') throw new Error(`only a TABLE has rows and cells, not a ${node.type}`)
      const before = tableWords(node)
      if (dry) return { property: 'table', before, after: 'would be set' }
      const { rows, columns, cells, columnWidths, rowHeights, moveRows, moveColumns } = step.table
      // Grown or cut at the end, the way a person adds a row: what is already in the table stays
      // where it was.
      while (rows !== undefined && node.numRows < rows) node.insertRow(node.numRows)
      while (rows !== undefined && node.numRows > rows) node.removeRow(node.numRows - 1)
      while (columns !== undefined && node.numColumns < columns) node.insertColumn(node.numColumns)
      while (columns !== undefined && node.numColumns > columns) node.removeColumn(node.numColumns - 1)
      for (const [from, to] of moveRows ?? []) node.moveRow(from, to)
      for (const [from, to] of moveColumns ?? []) node.moveColumn(from, to)
      if (cells) {
        for (const [row, line] of cells.entries()) {
          for (const [column, words] of line.entries()) {
            if (words === null || row >= node.numRows || column >= node.numColumns) continue
            const text = node.cellAt(row, column).text
            const font = text.fontName
            if (font !== figma.mixed) await ensureFont(font)
            else await loadNodeFont(text as unknown as TextNode)
            text.characters = words
          }
        }
      }
      for (const [column, width] of (columnWidths ?? []).entries()) {
        if (typeof width === 'number' && column < node.numColumns) node.resizeColumn(column, width)
      }
      for (const [row, height] of (rowHeights ?? []).entries()) {
        if (typeof height === 'number' && row < node.numRows) node.resizeRow(row, height)
      }
      return { property: 'table', before, after: tableWords(node) }
    }

    case 'transition': {
      if (node.type !== 'SLIDE') throw new Error(`only a SLIDE has a transition, not a ${node.type}`)
      const slide = node as unknown as {
        getSlideTransition(): SlideTransitionValue
        setSlideTransition(value: SlideTransitionValue): void
      }
      const before = transitionWords(slide.getSlideTransition())
      if (!dry) slide.setSlideTransition(step.transition)
      return { property: 'transition', before, after: transitionWords(step.transition) ?? 'NONE' }
    }

    case 'stuckTo': {
      const stickable = node as unknown as { stuckTo?: SceneNode | null }
      if (!('stuckTo' in node)) throw new Error(`a ${node.type} cannot be stuck to anything`)
      const before = stickable.stuckTo?.id ?? null
      let target: SceneNode | null = null
      if (step.target !== null) {
        const found = await figma.getNodeByIdAsync(step.target)
        if (!found || !('visible' in found)) throw new Error(`${step.target} is not a layer to stick to`)
        target = found as SceneNode
      }
      if (!dry) stickable.stuckTo = target
      return { property: 'stuckTo', before, after: step.target }
    }

    case 'assetType': {
      const buzz = (figma as unknown as { buzz?: BuzzAPI }).buzz
      if (figma.editorType !== 'buzz' || !buzz) {
        throw new Error(`assetType is a Figma Buzz property — this file is open in ${figma.editorType}`)
      }
      const sized = node as SceneNode & { width: number; height: number }
      const size = () => `${round(sized.width)}×${round(sized.height)}`
      const was = size()
      let before: unknown = null
      try {
        before = buzz.getBuzzAssetTypeForNode(node)
      } catch {
        /* not an asset yet — the set below says so in words */
      }
      if (!dry) {
        try {
          buzz.setBuzzAssetTypeForNode(node, step.assetType as BuzzAssetType)
        } catch (error) {
          // Figma's own words are "Can only set asset type on Buzz Asset Node", which names a node
          // type the Plugin API does not have. What it means: the node is not on the canvas grid.
          if (/Buzz Asset Node/i.test(String((error as Error)?.message ?? error))) {
            throw new Error(
              `${node.name} is not on the Buzz canvas grid, and only an asset there has a format — node.create kind "asset" (or a top-level frame) lands on the grid; anything else goes there with canvas.arrange { move }`
            )
          }
          throw error
        }
      }
      const now = size()
      return {
        property: 'assetType',
        before,
        after: step.assetType,
        // Buzz resizes the asset to the format's preset. Within one call a width/height runs after
        // this and wins; on its own the preset is what the asset now measures, and it says so.
        ...(now !== was ? { sideEffect: `Buzz resized it to the ${step.assetType} preset: ${was} → ${now}` } : {}),
      }
    }

    case 'textStart': {
      if (node.type !== 'TEXT_PATH') throw new Error(`a ${node.type} has no path for text to start on — only a TEXT_PATH does`)
      const path = node as unknown as { textPathStartData: { segment: number; position: number } }
      const before = [path.textPathStartData.segment, path.textPathStartData.position]
      if (!dry) path.textPathStartData = { segment: step.segment, position: step.position }
      return { property: 'textStart', before, after: [step.segment, step.position] }
    }

    case 'gridCell': {
      const child = node as unknown as {
        gridRowAnchorIndex?: number
        gridColumnAnchorIndex?: number
        setGridChildPosition?: (row: number, column: number) => void
      }
      const parent = node.parent as unknown as { layoutMode?: string } | null
      if (parent?.layoutMode !== 'GRID' || typeof child.setGridChildPosition !== 'function') {
        throw new Error('gridCell needs a parent with a GRID layout')
      }
      const before = { row: child.gridRowAnchorIndex, column: child.gridColumnAnchorIndex }
      if (!dry) child.setGridChildPosition(step.row, step.column)
      return { property: 'gridCell', before, after: { row: step.row, column: step.column } }
    }

    case 'paint': {
      if (!(step.property in bag)) throw new Error(`a ${node.type} has no ${step.property}`)
      const before = await describePaints(bag[step.property])
      const paints = await buildPaints(step.ref)
      const after = await describePaints(paints)
      const kept = await keptByStyle(node, step.property === 'fills' ? 'fillStyleId' : 'strokeStyleId', before === after)
      if (kept) return { property: step.property, before, after: before, kept }
      if (!dry) {
        // A pattern can only go on through the async setter, which waits for its source node to
        // load; everything else takes the plain assignment it always did.
        const setter = step.property === 'fills' ? 'setFillsAsync' : 'setStrokesAsync'
        if (paints.some((paint) => paint.type === 'PATTERN')) {
          if (typeof bag[setter] !== 'function') throw new Error(`a ${node.type} cannot take a pattern ${step.property === 'fills' ? 'fill' : 'stroke'}`)
          await (bag[setter] as (paints: Paint[]) => Promise<void>).call(node, paints)
        } else bag[step.property] = paints
      }
      return { property: step.property, before, after }
    }

    case 'reset': {
      // A slot inside an instance resets to what the component's slot holds — the same gesture
      // as resetting an instance, one level in, and the one way back after a slot was filled.
      if (node.type === 'SLOT') {
        const slot = node as unknown as { resetSlot?: () => void; children?: readonly SceneNode[] }
        if (typeof slot.resetSlot !== 'function') throw new Error('this Figma cannot reset a slot')
        const before = `${slot.children?.length ?? 0} child(ren)`
        if (!dry) slot.resetSlot()
        return { property: 'reset', before, after: "whatever the component's slot holds" }
      }
      const instance = asInstance(node, 'overrides to reset')
      let before: string | null = null
      try {
        before = `${instance.overrides.length} override(s)`
      } catch {
        /* the count is a courtesy; not being able to read it must not stop the reset */
      }
      // `removeOverrides` is the current spelling; `resetOverrides` is the deprecated one that
      // older hosts still answer to.
      const bag = instance as unknown as Record<string, unknown>
      if (!dry) {
        if (typeof bag.removeOverrides === 'function') instance.removeOverrides()
        else instance.resetOverrides()
      }
      return { property: 'reset', before, after: 'whatever the main component says' }
    }

    case 'swap': {
      const instance = asInstance(node, 'a component to swap')
      const target = await componentFor(step.component)
      const before = componentName(await instance.getMainComponentAsync())
      if (!dry) instance.swapComponent(target)
      return { property: 'swap', before, after: componentName(target) }
    }

    case 'properties': {
      const instance = asInstance(node, 'component properties')
      const defined = instance.componentProperties as unknown as Record<string, { type: string; value?: unknown }>
      const { resolved, problems } = resolveProperties(step.properties, defined)

      const before: Record<string, unknown> = {}
      for (const key of Object.keys(resolved)) before[humanPropertyName(key)] = defined[key]?.value

      // A token in place of a value becomes an alias. A library variable that only an id names —
      // what a suggestion hands back for one the file has not imported — goes through
      // `createVariableAliasByIdAsync`, which needs no Variable object in hand.
      const values: Record<string, string | boolean | VariableAlias> = {}
      for (const [key, value] of Object.entries(resolved)) {
        if (typeof value !== 'object') {
          values[key] = value
          continue
        }
        try {
          const variable = await resolveVariableRef(value.variable).catch(() => null)
          if (variable) {
            const wants = defined[key].type === 'BOOLEAN' ? 'BOOLEAN' : 'STRING'
            if (variable.resolvedType !== wants) throw new Error(`"${variable.name}" is a ${variable.resolvedType}, and ${humanPropertyName(key)} wants a ${wants}`)
            values[key] = figma.variables.createVariableAlias(variable)
          } else if (/^VariableID:/.test(value.variable)) {
            values[key] = await figma.variables.createVariableAliasByIdAsync(value.variable)
          } else throw new Error(`no variable "${value.variable}"`)
        } catch (error) {
          problems.push(`${humanPropertyName(key)}: ${String((error as Error)?.message || error)}`)
        }
      }

      if (!dry && Object.keys(values).length > 0) {
        try {
          instance.setProperties(values)
        } catch {
          // One at a time, so the caller learns WHICH property Figma refused instead of losing
          // the four that were fine. A sparse variant set is the usual reason: not every
          // combination of axes exists.
          for (const [key, value] of Object.entries(values)) {
            try {
              instance.setProperties({ [key]: value })
            } catch (one) {
              problems.push(`${humanPropertyName(key)}: ${String((one as Error)?.message || one)}`)
            }
          }
        }
      }

      // Read back rather than echoed: on a sparse set Figma may land on a neighbouring variant,
      // and the report should say where the instance actually ended up. By name and not by key,
      // because setting a VARIANT changes the main component underneath — and with it the `#id`
      // suffix every other property is keyed by.
      const now: Record<string, unknown> | null = dry ? null : byHumanName(instance.componentProperties)
      const after: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(resolved)) {
        const name = humanPropertyName(key)
        after[name] = now && name in now ? now[name] : typeof value === 'object' ? `var:${value.variable}` : value
      }

      return {
        property: 'properties',
        before,
        after,
        ...(problems.length > 0 ? { error: problems.join(' · ') } : {}),
      }
    }

    case 'links': {
      const holder = node as SceneNode & {
        setReactionsAsync?: (reactions: Reaction[]) => Promise<void>
        reactions?: readonly Reaction[]
      }
      if (typeof holder.setReactionsAsync !== 'function') {
        throw new Error(`a ${node.type} cannot carry prototype links`)
      }

      // A destination that does not exist makes a link Figma accepts and the prototype ignores —
      // a broken flow that looks built. Cheaper to find here than in a demo.
      for (const id of step.destinations) {
        const target = await figma.getNodeByIdAsync(id).catch(() => null)
        if (!target) throw new Error(`no node with id ${id} to link to`)
      }

      const reactions: Reaction[] = []
      for (const link of step.links) {
        const actions: Action[] = []
        for (const action of link.actions) actions.push(await buildAction(action))
        reactions.push({ trigger: link.trigger, actions })
      }

      // `reactions` is the property; there is no `getReactionsAsync` — only `setReactionsAsync`,
      // which is what "read-only under dynamic-page" means here.
      const had = Array.isArray(holder.reactions) ? holder.reactions.length : 0
      if (!dry) await holder.setReactionsAsync(reactions)
      // Read back rather than echoed, because Figma normalises what it is given — an "else if"
      // comes back as a nested conditional — and a report of the request would disagree with
      // the next read of the same node.
      const stored = !dry && Array.isArray(holder.reactions) ? holder.reactions : reactions
      return { property: 'links', before: `${had} link(s)`, after: await describeLinks(stored, variableName) }
    }

    case 'data': {
      const before: Record<string, unknown> = {}
      for (const key of Object.keys(step.data)) {
        const held = node.getPluginData(key)
        if (held !== '') before[key] = held
      }
      // Figma stores no key for an empty string, which is exactly what clearing one means.
      if (!dry) for (const [key, value] of Object.entries(step.data)) node.setPluginData(key, value ?? '')
      return { property: 'data', before, after: step.data }
    }

    case 'effects': {
      if (!('effects' in bag)) throw new Error(`a ${node.type} takes no effects`)
      const before = await describeEffects(bag.effects)

      // A bound field is bound on the effect object, not on the node: `setBoundVariableForEffect`
      // hands back a NEW effect, so each binding is folded into the list before the list is set.
      let effects = step.effects
      const failures: string[] = []
      // Same rule as a shader paint: the file has to hold the shader before an effect can name it.
      for (const effect of effects) {
        if ((effect as { type?: string }).type === 'SHADER') {
          await figma.importShaderById((effect as unknown as ShaderEffect).id).catch(() => undefined)
        }
      }
      for (const binding of step.bind) {
        try {
          const variable = await resolveVariableRef(binding.variable)
          const wants = binding.field === 'color' ? 'COLOR' : 'FLOAT'
          if (variable.resolvedType !== wants) {
            throw new Error(`"${variable.name}" is a ${variable.resolvedType}, and ${binding.field} wants a ${wants}`)
          }
          const bound = figma.variables.setBoundVariableForEffect(
            effects[binding.index],
            binding.field as VariableBindableEffectField,
            variable
          )
          effects = effects.map((effect, index) => (index === binding.index ? bound : effect))
        } catch (error) {
          failures.push(`${binding.field}: ${String((error as Error)?.message || error)}`)
        }
      }

      const kept = await keptByStyle(node, 'effectStyleId', failures.length === 0 && before === (await describeEffects(effects)))
      if (kept) return { property: 'effects', before, after: before, kept }
      if (!dry) bag.effects = effects
      return {
        property: 'effects',
        before,
        after: step.summary,
        ...(failures.length > 0 ? { error: failures.join(' · ') } : {}),
      }
    }

    case 'animation': {
      const holder = node as SceneNode & {
        animationStyles?: ReadonlyArray<AppliedAnimationStyle>
        applyAnimationStyle?: (styleId: string, data?: AnimationStyleConfiguration) => string
        removeAnimationStyle?: (id: string) => void
      }
      if (typeof holder.applyAnimationStyle !== 'function') {
        throw new Error(`a ${node.type} takes no animation styles`)
      }
      const held = holder.animationStyles ?? []
      const before = held.map((one) => `${one.type}:${one.styleId}`).join(', ') || 'none'

      // Resolve the whole requested list before removing anything. A typo must not erase the
      // node's current animation, and a custom style needs a different configuration shape from
      // a Figma-provided animation.
      const figmaStyles = figma.motion.figmaAnimationStyles()
      const customStyles =
        typeof figma.getLocalCustomAnimationStylesAsync === 'function'
          ? await figma.getLocalCustomAnimationStylesAsync()
          : []
      const resolved = step.styles.map((one) => ({
        ...one,
        target: resolveMotionStyleTarget(one.style, figmaStyles, customStyles),
      }))
      for (const one of resolved) {
        if (one.target.type === 'CUSTOM' && (one.duration !== undefined || Object.keys(one.props).length > 0)) {
          throw new Error(
            `custom animation style "${one.target.name}" owns its durations and props — only offset may be overridden`
          )
        }
      }

      const failures: string[] = []
      if (!dry) {
        // Replaced whole, like links and effects: the list is what the node has.
        for (const applied of [...held]) holder.removeAnimationStyle?.(applied.id)
        for (const one of resolved) {
          try {
            if (one.target.type === 'CUSTOM') {
              holder.applyAnimationStyle(one.target.id, {
                type: 'CUSTOM',
                ...(one.offset === undefined ? {} : { timelineOffset: one.offset }),
              })
              continue
            }

            const settings: Record<string, unknown> = {}
            for (const [name, value] of Object.entries(one.props)) {
              const named = value as { variable?: string }
              if (named && typeof named === 'object' && typeof named.variable === 'string') {
                const variable = await resolveVariableRef(named.variable)
                settings[name] = { type: 'VARIABLE_ALIAS', id: variable.id }
                continue
              }
              settings[name] = value
            }
            holder.applyAnimationStyle(one.target.id, {
              type: 'FIGMA',
              ...(one.duration === undefined ? {} : { duration: one.duration }),
              ...(one.offset === undefined ? {} : { timelineOffset: one.offset }),
              ...(Object.keys(settings).length > 0
                ? { props: settings as FigmaAnimationStyleConfiguration['props'] }
                : {}),
            })
          } catch (error) {
            failures.push(`${one.style}: ${String((error as Error)?.message || error)}`)
          }
        }
      }

      return {
        property: 'animation',
        before,
        after: step.summary,
        ...(failures.length > 0 ? { error: failures.join(' · ') } : {}),
      }
    }

    case 'grid': {
      if (!('layoutGrids' in bag)) throw new Error(`a ${node.type} takes no layout grids`)
      const before = Array.isArray(bag.layoutGrids) ? `${(bag.layoutGrids as unknown[]).length} grid(s)` : 'none'
      // Bound on the grid object, the way an effect's numbers are: each binding hands back a NEW grid.
      let grids = step.grids
      const failures: string[] = []
      for (const binding of step.bind ?? []) {
        try {
          const variable = await resolveVariableRef(binding.variable)
          if (variable.resolvedType !== 'FLOAT') throw new Error(`"${variable.name}" is a ${variable.resolvedType}, and a grid wants a FLOAT`)
          const bound = figma.variables.setBoundVariableForLayoutGrid(grids[binding.index], binding.field, variable)
          grids = grids.map((grid, index) => (index === binding.index ? bound : grid))
        } catch (error) {
          failures.push(`${binding.field}: ${String((error as Error)?.message || error)}`)
        }
      }
      const kept = await keptByStyle(
        node,
        'gridStyleId',
        failures.length === 0 && !step.bind?.length && describeGrids(bag.layoutGrids) === describeGrids(grids)
      )
      if (kept) return { property: 'grid', before, after: before, kept }
      if (!dry) bag.layoutGrids = grids
      return { property: 'grid', before, after: step.summary, ...(failures.length > 0 ? { error: failures.join(' · ') } : {}) }
    }

    case 'brush': {
      if (!('complexStrokeProperties' in bag)) throw new Error(`a ${node.type} has no stroke to draw with`)
      const before = describeBrush(bag.complexStrokeProperties)
      // A brush has to be loaded before it can be set, once per plugin run per type — Figma says
      // so and the assignment simply fails otherwise.
      if (step.loads) await figma.loadBrushesAsync(step.loads)
      if (!dry) bag.complexStrokeProperties = step.brush
      return { property: 'brush', before, after: step.summary }
    }

    case 'bound': {
      if (!(step.property in bag)) throw new Error(`a ${node.type} has no ${step.property}`)
      const before = bag[step.property]
      // Figma holds these as `number | null`, and null is how the bound comes off.
      if (!dry) bag[step.property] = step.value
      return { property: step.property, before, after: step.value }
    }

    case 'dashes': {
      if (!('dashPattern' in bag)) throw new Error(`a ${node.type} has no stroke to dash`)
      const before = bag.dashPattern
      if (!dry) bag.dashPattern = step.dashes
      return { property: 'strokeDashes', before, after: step.dashes }
    }

    case 'link': {
      if (!isText(node)) throw new Error(`only a text node carries a link, not a ${node.type}`)
      await loadNodeFont(node)
      const before = node.hyperlink
      if (!dry) node.hyperlink = step.url === null ? null : { type: 'URL', value: step.url }
      return { property: 'hyperlink', before, after: step.url ?? 'none' }
    }

    case 'flip': {
      if (!('relativeTransform' in bag)) throw new Error(`a ${node.type} cannot be flipped`)
      const frame = node as SceneNode & LayoutMixin
      const before = frame.relativeTransform
      // A flip is a mirror in the layer's OWN space, taken across its centre so it stays where it
      // stands: negate one column of the matrix and move the origin to the far edge.
      const [[a, b, x], [c, d, y]] = before
      const after: Transform =
        step.axis === 'HORIZONTAL'
          ? [
              [-a, b, x + a * frame.width],
              [-c, d, y + c * frame.width],
            ]
          : [
              [a, -b, x + b * frame.height],
              [c, -d, y + d * frame.height],
            ]
      if (!dry) frame.relativeTransform = after
      return { property: 'flip', before, after }
    }

    case 'rescale': {
      const holder = node as SceneNode & { rescale?: (scale: number) => void; width: number; height: number }
      if (typeof holder.rescale !== 'function') throw new Error(`a ${node.type} cannot be scaled`)
      const before = `${round(holder.width)}×${round(holder.height)}`
      if (!dry) holder.rescale(step.factor)
      return { property: 'scale', before, after: dry ? `×${step.factor}` : `${round(holder.width)}×${round(holder.height)}` }
    }

    case 'aspect': {
      const holder = node as SceneNode & {
        lockAspectRatio?: () => void
        unlockAspectRatio?: () => void
        targetAspectRatio?: Vector | null
      }
      if (typeof holder.lockAspectRatio !== 'function') throw new Error(`a ${node.type} has no aspect ratio to lock`)
      const before = Boolean(holder.targetAspectRatio)
      if (!dry) {
        if (step.locked) holder.lockAspectRatio()
        else holder.unlockAspectRatio?.()
      }
      return { property: 'aspectLock', before, after: step.locked }
    }

    case 'modes': {
      const holder = node as SceneNode & {
        setExplicitVariableModeForCollection?: (collection: VariableCollection, modeId: string) => void
        clearExplicitVariableModeForCollection?: (collection: VariableCollection) => void
      }
      if (typeof holder.setExplicitVariableModeForCollection !== 'function') {
        throw new Error(`a ${node.type} cannot be drawn in a mode of its own`)
      }
      const before = await readModes(node)
      const after: Record<string, string | null> = {}
      const failures: string[] = []
      for (const [ref, mode] of Object.entries(step.modes)) {
        try {
          const collection = await collectionNear(node, ref)
          if (mode === null) {
            if (!dry) holder.clearExplicitVariableModeForCollection?.(collection)
            after[collection.name] = null
            continue
          }
          const [chosen] = resolveModes(collection, mode)
          if (!dry) holder.setExplicitVariableModeForCollection(collection, chosen.modeId)
          after[collection.name] = chosen.name
        } catch (error) {
          failures.push(`${ref}: ${String((error as Error)?.message || error)}`)
        }
      }
      return { property: 'modes', before, after, ...(failures.length > 0 ? { error: failures.join(' · ') } : {}) }
    }

    case 'sharedData': {
      const before: Record<string, Record<string, string>> = {}
      for (const [namespace, entries] of Object.entries(step.data)) {
        before[namespace] = {}
        for (const key of Object.keys(entries)) before[namespace][key] = node.getSharedPluginData(namespace, key)
        // An empty string is how Figma removes a key; null is how this vocabulary says it.
        if (!dry) for (const [key, value] of Object.entries(entries)) node.setSharedPluginData(namespace, key, value ?? '')
      }
      return { property: 'sharedData', before, after: step.data }
    }

    case 'relaunch': {
      const before = node.getRelaunchData()
      // Figma refuses a key the manifest's relaunchButtons does not declare, naming the key — the
      // message is better than any list kept here, which would be a second copy of the manifest.
      if (!dry) node.setRelaunchData(step.data)
      return { property: 'relaunch', before, after: step.data }
    }

    case 'annotations': {
      const holder = node as SceneNode & { annotations?: ReadonlyArray<Annotation> }
      if (!('annotations' in holder)) throw new Error(`a ${node.type} cannot hold annotations`)
      const categories = step.notes.some((note) => note.category) ? await figma.annotations.getAnnotationCategoriesAsync() : []
      const notes: Annotation[] = []
      for (const note of step.notes) {
        let categoryId: string | undefined
        if (note.category) {
          const wanted = note.category.trim()
          // An id goes straight to Figma; a label is matched against the list.
          const byId = /^\d+:\d+$/.test(wanted) ? await figma.annotations.getAnnotationCategoryByIdAsync(wanted).catch(() => null) : null
          const found =
            byId ?? categories.find((one) => one.id === wanted) ?? categories.find((one) => one.label.toLowerCase() === wanted.toLowerCase())
          if (!found) throw new Error(`no annotation category "${wanted}" — this file has: ${categories.map((one) => one.label).join(', ') || '(none)'}`)
          categoryId = found.id
        }
        notes.push({
          ...(note.label ? { labelMarkdown: note.label } : {}),
          ...(note.properties ? { properties: note.properties.map((type) => ({ type: type as AnnotationPropertyType })) } : {}),
          ...(categoryId ? { categoryId } : {}),
        })
      }
      const before = `${holder.annotations?.length ?? 0} note(s)`
      // Replaced whole, the way `links` is: a read sent back must leave what it read, not twice it.
      if (!dry) (holder as unknown as { annotations: Annotation[] }).annotations = notes
      return { property: 'annotations', before, after: `${notes.length} note(s)` }
    }

    case 'devLinks': {
      const own = (await node.getDevResourcesAsync()).filter((link) => link.nodeId === node.id)
      const wanted = new Map(step.links.map((link) => [link.url, link]))
      const done: string[] = []
      if (!dry) {
        // The URL is the identity: one not asked for goes, one missing comes, one renamed is edited.
        for (const link of own) {
          const keep = wanted.get(link.url)
          if (!keep) {
            await node.deleteDevResourceAsync(link.url)
            done.push(`-${link.url}`)
          } else if (keep.name && keep.name !== link.name) {
            await node.editDevResourceAsync(link.url, { name: keep.name })
            done.push(`~${link.url}`)
          }
        }
        const held = new Set(own.map((link) => link.url))
        for (const link of step.links) {
          if (held.has(link.url)) continue
          await node.addDevResourceAsync(link.url, link.name)
          done.push(`+${link.url}`)
        }
      }
      return { property: 'devLinks', before: `${own.length} link(s)`, after: done.join(' ') || 'unchanged' }
    }

    case 'replace': {
      if (!isText(node)) throw new Error(`only text has words to replace, not a ${node.type}`)
      await loadNodeFont(node)
      const before = node.characters
      // Every place to change, found against the text as it stands, then edited from the END so
      // an earlier edit never shifts a later one's indices.
      const spots: Array<{ from: number; to: number; with: string }> = []
      const problems: string[] = []
      for (const edit of step.edits) {
        const { ranges, problem } = resolveRanges(
          before,
          (edit.match !== undefined ? { match: edit.match } : { from: edit.from, to: edit.to }) as TextRun
        )
        if (problem) problems.push(problem)
        for (const [from, to] of ranges) spots.push({ from, to, with: edit.with })
      }
      spots.sort((a, b) => b.from - a.from)
      for (const [index, spot] of spots.entries()) {
        if (index > 0 && spot.to > spots[index - 1].from) {
          problems.push(`"${before.slice(spot.from, spot.to)}" overlaps another replacement — say each place once`)
          spots.length = index
          break
        }
      }
      if (!dry) {
        for (const spot of spots) {
          // Inserted BEFORE the end of the old words, so the new ones take THEIR style — the bold
          // price stays bold — and only then are the old ones taken out.
          if (spot.with !== '') node.insertCharacters(spot.to, spot.with, 'BEFORE')
          node.deleteCharacters(spot.from, spot.to)
        }
      }
      return {
        property: 'replace',
        before,
        after: dry ? `${spots.length} place(s)` : node.characters,
        ...(problems.length > 0 ? { error: problems.join(' · ') } : {}),
      }
    }

    case 'textRange': {
      // A list and its depth are not properties of the layer in Figma — there is no
      // `node.listOptions` — only of ranges. Asked of the whole layer, they are its whole range.
      if (node.type !== 'TEXT') throw new Error(`only a TEXT holds lists, not a ${node.type}`)
      await loadNodeFont(node)
      const end = node.characters.length
      if (end === 0) throw new Error(`there are no characters to make ${step.field === 'list' ? 'a list' : 'an indent'} of — set text first`)
      const before = step.field === 'list' ? node.getRangeListOptions(0, end) : node.getRangeIndentation(0, end)
      if (!dry) {
        if (step.field === 'list') node.setRangeListOptions(0, end, { type: step.value as TextListOptions['type'] })
        else node.setRangeIndentation(0, end, step.value as number)
      }
      return {
        property: step.field,
        before: before === figma.mixed ? 'mixed' : typeof before === 'object' ? before.type : before,
        after: step.value,
      }
    }

    case 'runs': {
      if (!isText(node)) throw new Error(`only a text node has runs, not a ${node.type}`)
      await loadNodeFont(node)

      const applied: string[] = []
      const problems: string[] = []
      for (const run of step.runs) {
        const { ranges, problem } = resolveRanges(node.characters, run)
        if (problem) {
          problems.push(problem)
          continue
        }
        // The font of a run has to be in memory before the run can be written, exactly as for the
        // whole node — and it is a different font from the one already loaded, or there would be
        // no point setting it.
        // Everything the run names is resolved before any range is written, and a run that cannot
        // resolve — a style name seven styles share, a variable that is not there — fails on its
        // own: it used to abort the whole step and lose the runs that were fine.
        let paints: Paint[] | null = null
        let textStyle: TextStyle | null = null
        let fillStyle: BaseStyle | null = null
        const bindings: Array<{ field: string; variable: Variable | null }> = []
        try {
          if (run.fontName) await ensureFont(run.fontName)
          paints = run.fill === undefined ? null : await buildPaints(run.fill)
          textStyle = run.textStyle ? ((await styleFor(run.textStyle, 'text')) as TextStyle) : null
          fillStyle = run.fillStyle ? await styleFor(run.fillStyle, 'paint') : null
          // A text style brings its own font, which has to be loaded before it can be applied.
          if (textStyle) await ensureFont(textStyle.fontName)
          // Variables on these characters only, resolved and type-checked before anything is written.
          for (const [field, ref] of Object.entries(run.bind ?? {})) {
            if (ref === null) {
              bindings.push({ field, variable: null })
              continue
            }
            const variable = await resolveVariableRef(ref)
            const wants = RANGE_BINDABLE[field]
            if (variable.resolvedType !== wants) {
              throw new Error(`bind.${field}: "${variable.name}" is a ${variable.resolvedType}, and ${field} wants a ${wants}`)
            }
            bindings.push({ field, variable })
          }
        } catch (error) {
          problems.push(`${describeRun(run)}: ${String((error as Error)?.message || error)}`)
          continue
        }

        for (const [from, to] of ranges) {
          if (dry) continue
          // The style first, so every field the run names after it is an override of the style.
          if (textStyle) await node.setRangeTextStyleIdAsync(from, to, textStyle.id)
          if (fillStyle) await node.setRangeFillStyleIdAsync(from, to, fillStyle.id)
          if (run.fontName) node.setRangeFontName(from, to, run.fontName)
          if (run.fontSize !== undefined) node.setRangeFontSize(from, to, run.fontSize)
          if (paints) node.setRangeFills(from, to, paints)
          if (run.textDecoration) node.setRangeTextDecoration(from, to, run.textDecoration)
          if (run.textCase) node.setRangeTextCase(from, to, run.textCase)
          if (run.textWrap) node.setRangeTextWrapStyle(from, to, run.textWrap)
          if (run.letterSpacing !== undefined) {
            node.setRangeLetterSpacing(from, to, measured(run.letterSpacing))
          }
          if (run.lineHeight !== undefined) {
            node.setRangeLineHeight(from, to, run.lineHeight === 'AUTO' ? { unit: 'AUTO' } : measured(run.lineHeight))
          }
          if (run.link !== undefined) {
            node.setRangeHyperlink(from, to, run.link === null ? null : { type: 'URL', value: run.link })
          }
          // Paragraph-level fields: Figma widens the range to the whole paragraphs it touches.
          const paragraphs = node as unknown as {
            setRangeListOptions?: (a: number, b: number, v: { type: string }) => void
            setRangeIndentation?: (a: number, b: number, v: number) => void
            setRangeListSpacing?: (a: number, b: number, v: number) => void
            setRangeParagraphSpacing?: (a: number, b: number, v: number) => void
            setRangeParagraphIndent?: (a: number, b: number, v: number) => void
          }
          if (run.list) paragraphs.setRangeListOptions?.(from, to, { type: run.list })
          if (run.indent !== undefined) paragraphs.setRangeIndentation?.(from, to, run.indent)
          if (run.listSpacing !== undefined) paragraphs.setRangeListSpacing?.(from, to, run.listSpacing)
          if (run.paragraphSpacing !== undefined) paragraphs.setRangeParagraphSpacing?.(from, to, run.paragraphSpacing)
          if (run.paragraphIndent !== undefined) paragraphs.setRangeParagraphIndent?.(from, to, run.paragraphIndent)
          for (const { field, variable } of bindings) node.setRangeBoundVariable(from, to, field as VariableBindableTextField, variable)
          if (run.decoration !== undefined) {
            const planned = planDecoration(run.decoration)
            if ('values' in planned) {
              const ranged = node as unknown as Record<string, (a: number, b: number, v: unknown) => void>
              for (const [property, value] of Object.entries(planned.values)) {
                const setter = `setRange${property[0].toUpperCase()}${property.slice(1)}`
                if (typeof ranged[setter] === 'function') ranged[setter].call(node, from, to, value)
              }
            }
          }
        }
        // What was styled, in the words of the text rather than in indices.
        for (const [from, to] of ranges) applied.push(`"${node.characters.slice(from, to)}" ${describeRun(run)}`)
      }

      return {
        property: 'runs',
        before: `${node.characters.length} character(s)`,
        after: applied.join(' · ') || 'nothing',
        ...(problems.length > 0 ? { error: problems.join(' · ') } : {}),
      }
    }

    case 'sizing': {
      if (!('layoutSizingHorizontal' in bag)) throw new Error(`a ${node.type} has no sizing to set`)
      const before = { horizontal: bag.layoutSizingHorizontal, vertical: bag.layoutSizingVertical }
      const failures: string[] = []
      for (const axis of ['horizontal', 'vertical'] as const) {
        const mode = step[axis]
        if (!mode) continue
        try {
          if (!dry) applySizing(node as FrameNode, axis, mode)
        } catch (error) {
          // FILL on a node whose parent lays nothing out, HUG on a node with no children: Figma
          // refuses each on its own, and one refusal must not lose the other axis.
          failures.push(`${axis}: ${String((error as Error)?.message || error)}`)
        }
      }
      return {
        property: 'sizing',
        before,
        after: { horizontal: step.horizontal, vertical: step.vertical },
        ...(failures.length > 0 ? { error: failures.join(' · ') } : {}),
      }
    }

    case 'bind': {
      const holder = node as SceneNode & {
        setBoundVariable?: (field: string, variable: Variable | null) => void
      }
      if (typeof holder.setBoundVariable !== 'function') throw new Error(`a ${node.type} binds no variables`)

      const before: Record<string, unknown> = {}
      const after: Record<string, unknown> = {}
      const failures: string[] = []
      const bound = (node as unknown as { boundVariables?: Record<string, { id?: string }> }).boundVariables ?? {}

      for (const entry of step.bindings) {
        try {
          const held = bound[entry.field]?.id
          if (held) {
            const was = await figma.variables.getVariableByIdAsync(held).catch(() => null)
            before[entry.field] = `var:${was?.name ?? held}`
          }
          if (entry.variable === null) {
            if (!dry) holder.setBoundVariable(entry.field, null)
            after[entry.field] = 'unbound'
            continue
          }
          const variable = await resolveVariableRef(entry.variable)
          // Figma answers a type mismatch by naming the field, never the variable, so the
          // sentence that would actually help is written here.
          if (variable.resolvedType !== entry.wants) {
            throw new Error(`"${variable.name}" is a ${variable.resolvedType}, and ${entry.field} wants a ${entry.wants}`)
          }
          if (!dry) holder.setBoundVariable(entry.field, variable)
          after[entry.field] = `var:${variable.name}`
        } catch (error) {
          failures.push(`${entry.field}: ${String((error as Error)?.message || error)}`)
        }
      }

      return {
        property: 'bind',
        before,
        after,
        ...(failures.length > 0 ? { error: failures.join(' · ') } : {}),
      }
    }

    case 'style': {
      const setter = STYLE_SETTERS[step.slot]
      const holder = node as unknown as Record<string, unknown>
      if (typeof holder[setter] !== 'function') {
        throw new Error(`a ${node.type} takes no ${step.slot}`)
      }
      // Readable as a plain property, writable only through the async setter — that asymmetry
      // is what `documentAccess: "dynamic-page"` means for styles, and there is no
      // `getFillStyleIdAsync` to pair with `setFillStyleIdAsync`.
      const held = holder[`${step.slot}Id`]
      const was =
        typeof held === 'string' && held !== '' ? await figma.getStyleByIdAsync(held).catch(() => null) : null

      if (step.ref === null) {
        if (!dry) await (holder[setter] as (id: string) => Promise<void>)('')
        return { property: step.slot, before: was?.name ?? null, after: 'detached' }
      }
      const style = await styleFor(step.ref, step.kind)
      if (!dry) await (holder[setter] as (id: string) => Promise<void>)(style.id)
      return { property: step.slot, before: was?.name ?? null, after: style.name }
    }

    case 'network': {
      const holder = node as SceneNode & { setVectorNetworkAsync?: (network: VectorNetwork) => Promise<void> }
      if (typeof holder.setVectorNetworkAsync !== 'function') {
        throw new Error(`a ${node.type} has no vector network — only a vector does`)
      }
      const before = (node as unknown as { vectorNetwork?: VectorNetwork }).vectorNetwork
      // Asynchronous, like everything else that writes structure under dynamic-page; the plain
      // property is readable and does not accept a write.
      if (!dry) await holder.setVectorNetworkAsync(step.network)
      return {
        property: 'network',
        before: before ? `${before.vertices.length} point(s), ${before.segments.length} segment(s)` : 'none',
        after: step.summary,
      }
    }

    case 'paths': {
      if (!('vectorPaths' in bag)) throw new Error(`a ${node.type} has no paths — only a vector does`)
      const before = (bag.vectorPaths as VectorPaths | undefined)?.length ?? 0
      if (!dry) bag.vectorPaths = step.paths
      return {
        property: 'paths',
        before: `${before} path(s)`,
        after: step.paths.map((path) => `${path.windingRule} ${path.data}`).join(' · '),
      }
    }

    case 'strokeProfile': {
      if (!('variableWidthStrokeProperties' in bag)) throw new Error(`a ${node.type} has no stroke to shape`)
      const before = describeProfile(bag.variableWidthStrokeProperties)
      if (!dry) bag.variableWidthStrokeProperties = step.profile as never
      return { property: 'strokeProfile', before, after: describeProfile(step.profile) }
    }

    case 'keyframes': {
      const motion = node as unknown as {
        applyManualKeyframeTrack?: (field: unknown, track: unknown) => void
        removeManualKeyframeTrack?: (field: unknown) => void
        manualKeyframeTracks?: Record<string, unknown>
      }
      if (typeof motion.applyManualKeyframeTrack !== 'function') {
        throw new Error(`a ${node.type} cannot be animated on a timeline`)
      }
      const existing = manualTrackFields(motion.manualKeyframeTracks)
      const before = `${existing.length} track(s)`
      const applied: string[] = []
      const failures: string[] = []
      const remove = (name: string, field: unknown) => {
        if (typeof motion.removeManualKeyframeTrack !== 'function') throw new Error('this Figma cannot remove a keyframe track')
        if (!dry) motion.removeManualKeyframeTrack(field)
        applied.push(`-${name}`)
      }
      if (step.clear) {
        for (const one of existing) {
          try {
            remove(one.name, one.field)
          } catch (error) {
            failures.push(`${one.name}: ${String((error as Error)?.message || error)}`)
          }
        }
      }
      for (const one of step.tracks) {
        try {
          // Per track, not per node: a `width` track Figma refuses on a hugging frame should not
          // take the opacity track down with it.
          if (one.track === null) remove(one.name, one.field)
          else {
            if (TRANSFORM_3D_TRACKS.includes(one.name)) {
              // A flat layer is fine: Figma gives it a FIXED_ORDER transform of zeros itself when the
              // track lands (seen live). Only the two cases Figma cannot animate are refused, by name.
              if (!('transform3d' in bag)) throw new Error(`a ${node.type} has no 3D transform to animate`)
              if ((bag.transform3d as { type?: string } | undefined)?.type === 'FREEFORM') {
                throw new Error('this layer has an imported (FREEFORM) 3D transform, which cannot be animated — set transform3d to replace it first')
              }
            }
            if (one.name === 'SCENE_3D_PERSPECTIVE' && (!SCENE_3D_HOLDERS.includes(node.type) || !('scene3d' in bag))) {
              throw new Error(`a ${node.type} has no perspective to animate — only a FRAME, COMPONENT or INSTANCE holds a 3D scene`)
            }
            if (!dry) motion.applyManualKeyframeTrack(one.field, one.track)
            applied.push(one.name)
          }
        } catch (error) {
          failures.push(`${one.name}: ${String((error as Error)?.message || error)}`)
        }
      }
      for (const one of step.shaderTracks ?? []) {
        try {
          const target = resolveShaderSetting(node, one)
          const field = { type: 'INDEXED_ITEM', collection: target.collection, index: target.index, propertyId: target.id }
          const label = `${target.collection}[${target.index}].${target.name ?? target.id}`
          if (one.track === undefined) {
            remove(label, field)
            continue
          }
          if (!dry) {
            motion.applyManualKeyframeTrack(field, one.track)
            // Figma stops naming a setting on the layer once it is animated (seen live upstream),
            // so the name is kept here, where a later read of this layer can find it.
            if (target.name) rememberShaderSettingName(node, target.id, target.name)
          }
          applied.push(label)
        } catch (error) {
          failures.push(`shader ${one.setting}: ${String((error as Error)?.message || error)}`)
        }
      }
      return {
        property: 'keyframes',
        before,
        after: applied.join(', ') || 'none',
        ...(failures.length > 0 ? { error: failures.join(' · ') } : {}),
      }
    }

    case 'timeline': {
      const motion = node as unknown as {
        timelines?: ReadonlyArray<{ id: string; duration: number }>
        setTimelineDuration?: (id: string, duration: number) => void
      }
      const timeline = motion.timelines?.[0]
      // `-1:-1` is the placeholder Figma hands to a node that merely sits near a timeline. Taking
      // it for a real one answered "No timeline found with id: -1:-1", which is Figma explaining
      // our own mistake back to us.
      if (!timeline || timeline.id.startsWith('-1') || typeof motion.setTimelineDuration !== 'function') {
        throw new Error(`a ${node.type} has no timeline of its own — only a top-level frame does`)
      }
      const before = timeline.duration
      if (!dry) motion.setTimelineDuration(timeline.id, step.seconds)
      return { property: 'timeline', before: `${before}s`, after: `${step.seconds}s` }
    }

    case 'overrides': {
      // Applied by walking into the instance the same way the reading walked out of it: the
      // address is the child's id within the instance, which is the same path in every instance
      // of the same component. Each child is a whole little apply of its own, so one child
      // refusing a property does not take the rest of the screen with it.
      const applied: string[] = []
      const failures: string[] = []
      for (const one of step.overrides) {
        const id = addressIn(node, one.at)
        const child = await figma.getNodeByIdAsync(id).catch(() => null)
        if (!child || !('type' in child)) {
          failures.push(`${one.at}: no such node inside this instance`)
          continue
        }
        const report = await applyProps(child as SceneNode, one.steps, dry)
        const wrong = report.applied.filter((entry) => entry.error)
        if (wrong.length > 0) failures.push(`${one.at}: ${wrong.map((entry) => `${entry.property} — ${entry.error}`).join(', ')}`)
        applied.push(`${(child as SceneNode).name} (${report.applied.length - wrong.length})`)
      }
      return {
        property: 'overrides',
        before: `${step.overrides.length} to apply`,
        after: applied.join(' · '),
        ...(failures.length > 0 ? { error: failures.join(' · ') } : {}),
      }
    }

    case 'reparent': {
      const before = node.parent ? { id: node.parent.id, name: node.parent.name } : null
      const parent = step.parent === '' ? node.parent : await resolveParent(step.parent)
      if (!parent) throw new Error('the node has no parent to move within')
      if (!('appendChild' in parent)) throw new Error(`a ${parent.type} cannot hold children`)
      if (!dry) {
        const container = parent as BaseNode & ChildrenMixin
        if (step.index === undefined) container.appendChild(node)
        else container.insertChild(Math.min(step.index, container.children.length), node)
      }
      return { property: 'parent', before, after: { id: parent.id, name: parent.name, index: step.index } }
    }
  }
}

/** A variant's own name is its axis values ("Type=Primary, Size=L"), which names nothing anyone
 * can look up. The set that owns it is what the catalogue calls it. */
function componentName(component: ComponentNode | null): string | null {
  if (!component) return null
  try {
    return component.parent?.type === 'COMPONENT_SET' ? component.parent.name : component.name
  } catch {
    return component.name
  }
}

/** One planned action, with its names turned into the ids Figma stores. */
async function buildAction(action: PlannedAction): Promise<Action> {
  switch (action.kind) {
    case 'back':
      return { type: 'BACK' }
    case 'close':
      return { type: 'CLOSE' }
    case 'url':
      return { type: 'URL', url: action.url, openInNewTab: action.newTab }
    case 'setVariable': {
      const variable = await resolveVariableRef(action.variable)
      const value = action.value
      if (typeof value === 'object' && value !== null) {
        const other = await resolveVariableRef(value.variable)
        if (other.resolvedType !== variable.resolvedType) {
          throw new Error(`"${other.name}" is a ${other.resolvedType} and "${variable.name}" holds a ${variable.resolvedType}`)
        }
        return {
          type: 'SET_VARIABLE',
          variableId: variable.id,
          variableValue: { type: 'VARIABLE_ALIAS', resolvedType: variable.resolvedType, value: { type: 'VARIABLE_ALIAS', id: other.id } },
        }
      }
      // The type is checked here because Figma stores whatever it is given and the prototype
      // simply does nothing at run time, which is the worst way to find out.
      const held = typeof value === 'boolean' ? 'BOOLEAN' : typeof value === 'number' ? 'FLOAT' : 'STRING'
      if (held !== variable.resolvedType) {
        throw new Error(`"${variable.name}" is a ${variable.resolvedType}, and ${JSON.stringify(value)} is a ${held}`)
      }
      return {
        type: 'SET_VARIABLE',
        variableId: variable.id,
        variableValue: { type: held, resolvedType: variable.resolvedType, value },
      }
    }
    case 'setMode': {
      const collection = await resolveCollection(action.collection)
      const modes = resolveModes(collection, action.mode)
      if (modes.length !== 1) throw new Error(`"${action.mode}" must name exactly one mode of ${collection.name}`)
      return { type: 'SET_VARIABLE_MODE', variableCollectionId: collection.id, variableModeId: modes[0].modeId }
    }
    case 'conditional': {
      const blocks: ConditionalBlock[] = []
      for (const block of action.blocks) {
        const actions: Action[] = []
        for (const one of block.actions) actions.push(await buildAction(one))
        blocks.push({ ...(block.condition ? { condition: await buildCondition(block.condition) } : {}), actions })
      }
      return { type: 'CONDITIONAL', conditionalBlocks: blocks }
    }
    default:
      return {
        type: 'NODE',
        destinationId: action.destinationId,
        navigation: action.navigation,
        transition: action.transition,
        ...(action.resetScroll === undefined ? {} : { resetScrollPosition: action.resetScroll }),
        ...(action.resetVideo === undefined ? {} : { resetVideoPosition: action.resetVideo }),
        ...(action.resetInteractive === undefined ? {} : { resetInteractiveComponents: action.resetInteractive }),
      }
  }
}

/**
 * One question, as the expression tree Figma stores.
 *
 * Each side becomes a `VariableData`: a literal carries its own type, a variable carries an
 * alias, and a nested comparison carries another expression. The resolved type of the whole is
 * BOOLEAN, because that is what a condition answers.
 */
async function buildCondition(condition: PlannedCondition): Promise<VariableData> {
  const args: VariableData[] = []
  for (const operand of condition.args) args.push(await buildOperand(operand))
  return {
    type: 'EXPRESSION',
    resolvedType: 'BOOLEAN',
    value: { expressionFunction: condition.fn as ExpressionFunction, expressionArguments: args },
  }
}

async function buildOperand(operand: PlannedOperand): Promise<VariableData> {
  if (operand.kind === 'condition') return buildCondition(operand.condition)
  if (operand.kind === 'variable') {
    const variable = await resolveVariableRef(operand.name)
    return {
      type: 'VARIABLE_ALIAS',
      resolvedType: variable.resolvedType,
      value: { type: 'VARIABLE_ALIAS', id: variable.id },
    }
  }
  const value = operand.value
  const type = typeof value === 'boolean' ? 'BOOLEAN' : typeof value === 'number' ? 'FLOAT' : 'STRING'
  return { type, resolvedType: type, value }
}

/**
 * The lookup `describeLinks` needs to print a name where Figma stores an id.
 *
 * Three kinds of id arrive here and each is looked up differently: a mode's id means nothing
 * without the collection that owns it, so that is asked for alongside.
 */
export async function variableName(id: string, withinCollection?: string): Promise<string | null> {
  if (withinCollection) {
    const collection = await figma.variables.getVariableCollectionByIdAsync(withinCollection).catch(() => null)
    return collection?.modes.find((mode) => mode.modeId === id)?.name ?? null
  }
  if (id.startsWith('VariableCollectionId:')) {
    return (await figma.variables.getVariableCollectionByIdAsync(id).catch(() => null))?.name ?? null
  }
  return (await figma.variables.getVariableByIdAsync(id).catch(() => null))?.name ?? null
}

function byHumanName(properties: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(properties as Record<string, { value?: unknown }>)) {
    out[humanPropertyName(key)] = entry?.value
  }
  return out
}

/** What one run does, short enough to sit beside the text it did it to. */
/** Runs are validated before they reach here, so a value that will not measure is a bug. */
function measured(value: unknown): { value: number; unit: 'PIXELS' | 'PERCENT' } {
  const result = measure(value)
  if (result === null) throw new Error(`${JSON.stringify(value)} is neither pixels nor a percentage`)
  return result
}

/** `{ value: 5, unit: 'PERCENT' }` is how Figma stores tracking, and not how anyone reads it. */
function describeMeasure(value: unknown): string {
  if (typeof value !== 'object' || value === null || !('unit' in value)) return 'mixed'
  const { unit, value: amount } = value as { unit: string; value?: number }
  if (unit === 'AUTO') return 'auto'
  return unit === 'PERCENT' ? `${round(amount ?? 0)}%` : `${round(amount ?? 0)}px`
}

function describeRun(run: TextRun): string {
  const parts: string[] = []
  if (run.fontName) parts.push(describeFont(run.fontName))
  if (run.fontSize !== undefined) parts.push(`${run.fontSize}px`)
  if (run.fill !== undefined) parts.push(typeof run.fill === 'string' ? run.fill : 'fill')
  if (run.textDecoration) parts.push(run.textDecoration.toLowerCase())
  if (run.textCase) parts.push(run.textCase.toLowerCase())
  if (run.textWrap) parts.push(`wrap ${run.textWrap.toLowerCase()}`)
  if (run.letterSpacing !== undefined) parts.push(`tracking ${run.letterSpacing}`)
  if (run.lineHeight !== undefined) parts.push(`leading ${run.lineHeight}`)
  if (run.link !== undefined) parts.push(run.link === null ? 'unlinked' : 'linked')
  if (run.textStyle) parts.push(`style "${run.textStyle}"`)
  if (run.fillStyle) parts.push(`fill style "${run.fillStyle}"`)
  if (run.list) parts.push(run.list === 'NONE' ? 'no list' : run.list === 'ORDERED' ? 'numbered' : 'bulleted')
  if (run.indent !== undefined) parts.push(`level ${run.indent}`)
  if (run.listSpacing !== undefined) parts.push(`list spacing ${run.listSpacing}`)
  if (run.paragraphSpacing !== undefined) parts.push(`paragraph spacing ${run.paragraphSpacing}`)
  if (run.paragraphIndent !== undefined) parts.push(`first-line indent ${run.paragraphIndent}`)
  if (run.decoration !== undefined) parts.push(`decoration ${JSON.stringify(run.decoration)}`)
  for (const [field, ref] of Object.entries(run.bind ?? {})) parts.push(ref === null ? `${field} unbound` : `${field}=var:${ref}`)
  return parts.join(' ')
}

const STYLE_SETTERS: Readonly<Record<string, string>> = {
  fillStyle: 'setFillStyleIdAsync',
  strokeStyle: 'setStrokeStyleIdAsync',
  textStyle: 'setTextStyleIdAsync',
  effectStyle: 'setEffectStyleIdAsync',
  gridStyle: 'setGridStyleIdAsync',
}

/**
 * Text on a path is still text.
 *
 * Figma Draw's `TEXT_PATH` carries characters, a font, runs and everything else a TEXT node has —
 * its own documentation says so — but it is a different `type`, so every guard written as
 * `type !== 'TEXT'` refused the very node `createTextPath` had just handed back.
 */
/**
 * A write that Figma refused for want of a font it named — a FigJam code block keeps its font to
 * itself (no `fontName` to load from) and says which one only in the refusal. The font it names is
 * loaded and the write tried once more; any other refusal is passed on as it was.
 */
async function withNamedFont(write: () => unknown): Promise<void> {
  try {
    write()
  } catch (error) {
    const message = String((error as Error)?.message || error)
    const named = /loadFontAsync\(\{\s*family:\s*"([^"]+)",\s*style:\s*"([^"]+)"\s*\}\)/.exec(message)
    if (!named) throw error
    await figma.loadFontAsync({ family: named[1], style: named[2] })
    write()
  }
}

const SUBLAYER_STEPS = new Set(['text', 'font', 'lineHeight', 'letterSpacing', 'runs', 'decoration'])

/**
 * The text sublayer of a FigJam node, standing in as a text node for one step — or null when the
 * step is not about text, or the node is its own text.
 *
 * Wrapped rather than handed over: the sublayer has no `type`, and every text step asks for one
 * before it will touch anything. Methods are bound to the real sublayer, since Figma's host objects
 * refuse to be called with a stand-in as `this`.
 */
function textSublayerFor(node: SceneNode, step: PropStep): SceneNode | null {
  if (node.type !== 'STICKY' && node.type !== 'SHAPE_WITH_TEXT' && node.type !== 'CONNECTOR') return null
  const text = (node as unknown as { text: Record<string, unknown> }).text
  const wanted = SUBLAYER_STEPS.has(step.step)
    || (step.step === 'assign' && !(step.property in node) && step.property in text)
  if (!wanted) return null
  return new Proxy(text, {
    get(target, key) {
      if (key === 'type') return 'TEXT'
      if (key === 'parent') return node
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(target, key, value) {
      return Reflect.set(target, key, value)
    },
    has(target, key) {
      return key === 'type' || Reflect.has(target, key)
    },
  }) as unknown as SceneNode
}

function isText(node: SceneNode): node is TextNode {
  return node.type === 'TEXT' || node.type === 'TEXT_PATH'
}

/** Instance-only vocabulary refuses by naming the type it was given, like everything else here. */
function asInstance(node: SceneNode, wanted: string): InstanceNode {
  if (node.type !== 'INSTANCE') throw new Error(`only an INSTANCE has ${wanted}, not a ${node.type}`)
  return node
}

const COLLECTION_ID = /^VariableCollectionId:/

/**
 * A collection by name, looked for where it can actually be: this file's own, the library ones
 * the node already resolves a mode for, and — last — the enabled libraries, imported on demand.
 *
 * A frame in a product file is drawn in LIBRARY collections almost always, so a local-only
 * resolver could not set the one mode anyone ever wants to set. A name two libraries share is a
 * question, answered by id.
 */
async function collectionNear(node: SceneNode, ref: string): Promise<VariableCollection> {
  if (COLLECTION_ID.test(ref)) {
    const collection = await figma.variables.getVariableCollectionByIdAsync(ref)
    if (!collection) throw new Error(`no variable collection with id ${ref}`)
    return collection
  }
  const wanted = ref.trim().toLowerCase()
  const seen = new Map<string, VariableCollection>()
  for (const collection of await figma.variables.getLocalVariableCollectionsAsync()) seen.set(collection.id, collection)
  const holder = node as unknown as { resolvedVariableModes?: Record<string, string>; explicitVariableModes?: Record<string, string> }
  for (const id of [...Object.keys(holder.resolvedVariableModes ?? {}), ...Object.keys(holder.explicitVariableModes ?? {})]) {
    if (seen.has(id)) continue
    const collection = await figma.variables.getVariableCollectionByIdAsync(id).catch(() => null)
    if (collection) seen.set(id, collection)
  }
  let matches = [...seen.values()].filter((collection) => collection.name.toLowerCase() === wanted)
  if (matches.length === 0) {
    // Not in the file yet: a library collection becomes reachable by importing one of its
    // variables, and the variable names the collection it lives in.
    const libraries = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync().catch(() => [])
    for (const library of libraries.filter((one) => one.name.toLowerCase() === wanted)) {
      const [first] = await figma.teamLibrary.getVariablesInLibraryCollectionAsync(library.key).catch(() => [])
      if (!first) continue
      const variable = await figma.variables.importVariableByKeyAsync(first.key).catch(() => null)
      const collection = variable ? await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId) : null
      if (collection) seen.set(collection.id, collection)
    }
    matches = [...seen.values()].filter((collection) => collection.name.toLowerCase() === wanted)
  }
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    throw new Error(`"${ref}" names ${matches.length} collections — use the id: ${matches.map((one) => one.id).join(', ')}`)
  }
  const names = [...new Set([...seen.values()].map((one) => one.name))]
  throw new Error(`no collection called "${ref}" here — the node can reach ${names.join(', ') || 'none'}`)
}

/**
 * The modes a node is told to use, as `{ collection: mode }` — the words `modes` takes. A name
 * that two of the node's collections share is written as the id, so the read still goes back.
 */
export async function readModes(node: SceneNode): Promise<Record<string, string>> {
  const explicit = (node as unknown as { explicitVariableModes?: Record<string, string> }).explicitVariableModes ?? {}
  const entries: Array<{ collection: VariableCollection; modeId: string }> = []
  for (const [id, modeId] of Object.entries(explicit)) {
    const collection = await figma.variables.getVariableCollectionByIdAsync(id).catch(() => null)
    if (collection) entries.push({ collection, modeId })
  }
  const out: Record<string, string> = {}
  for (const { collection, modeId } of entries) {
    const shared = entries.filter((one) => one.collection.name === collection.name).length > 1
    const mode = collection.modes.find((one) => one.modeId === modeId)
    out[shared ? collection.id : collection.name] = mode?.name ?? modeId
  }
  return out
}

/** The properties that a TEXT node will not let go of until its font is in memory. */
const TEXT_PROPERTIES = [
  'textWrapStyle',
  'textAlignVertical',
  'paragraphSpacing',
  'paragraphIndent',
  'listSpacing',
  'hangingPunctuation',
  'hangingList',
  'leadingTrim',
  'textTruncation',
  'maxLines',
  'fontSize',
  'letterSpacing',
  'textAlignHorizontal',
  'textAlignVertical',
  'textAutoResize',
  'textCase',
  'textDecoration',
  'paragraphSpacing',
]

/**
 * Loads whatever the node is already using, mixed runs included.
 *
 * A text node with several styled runs has `fontName: figma.mixed`, and writing anything at all
 * needs every one of those fonts loaded — so a mixed node is asked for its runs rather than
 * refused.
 */
async function loadNodeFont(node: TextNode): Promise<void> {
  if (node.fontName !== figma.mixed) {
    await ensureFont(node.fontName as FontName)
    return
  }
  const fonts = new Set<string>()
  const wanted: FontName[] = []
  for (let index = 0; index < node.characters.length; index++) {
    const font = node.getRangeFontName(index, index + 1)
    if (font === figma.mixed) continue
    const key = `${(font as FontName).family}|${(font as FontName).style}`
    if (fonts.has(key)) continue
    fonts.add(key)
    wanted.push(font as FontName)
  }
  await Promise.all(wanted.map((font) => ensureFont(font)))
}

function applySizing(frame: FrameNode, axis: 'horizontal' | 'vertical', mode: 'FIXED' | 'HUG' | 'FILL'): void {
  // HUG and FILL are the same property in Figma's API with different names depending on whether
  // the node is the container or the child — `layoutSizing*` covers both, and it is the one that
  // refuses honestly when the node is not in an auto-layout parent.
  const property = axis === 'horizontal' ? 'layoutSizingHorizontal' : 'layoutSizingVertical'
  ;(frame as unknown as Record<string, unknown>)[property] = mode
}

export async function buildPaints(ref: PaintRef): Promise<Paint[]> {
  if (ref === null) return []
  // A list is a stack of layers, bottom-up the way Figma holds them.
  if (Array.isArray(ref)) {
    const stack: Paint[] = []
    for (const one of ref) stack.push(...(await buildPaints(one)))
    return stack
  }

  if (typeof ref === 'string') return [solid(ref)]
  if ('shader' in ref) return [await buildShader(ref)]
  if ('gradient' in ref) return [await buildGradient(ref)]
  if ('image' in ref) return [await buildImage(ref)]
  if ('video' in ref) return [await buildVideo(ref)]
  if ('pattern' in ref) {
    const source = await figma.getNodeByIdAsync(ref.pattern)
    if (!source || source.type === 'PAGE' || source.type === 'DOCUMENT') throw new Error(`no node ${ref.pattern} to tile`)
    return [
      {
        type: 'PATTERN',
        sourceNodeId: source.id,
        tileType: ref.tile ?? 'RECTANGULAR',
        scalingFactor: ref.scale ?? 1,
        spacing: { x: ref.spacing?.[0] ?? 0, y: ref.spacing?.[1] ?? 0 },
        horizontalAlignment: ref.align ?? 'START',
        ...(ref.opacity === undefined ? {} : { opacity: ref.opacity }),
      } as PatternPaint,
    ]
  }
  if ('variable' in ref) {
    const variable = await resolveVariableRef(ref.variable)
    if (variable.resolvedType !== 'COLOR') {
      throw new Error(`"${variable.name}" is a ${variable.resolvedType} variable, not a colour`)
    }
    // Bound rather than painted: the point of naming a variable is that the layer follows it.
    // The paint's own opacity is not the token's and survives the binding — a 40% scrim of
    // `surface/inverse` is still a 40% scrim.
    const base: SolidPaint = {
      type: 'SOLID',
      color: { r: 0, g: 0, b: 0 },
      ...(typeof ref.opacity === 'number' ? { opacity: ref.opacity } : {}),
    }
    return [figma.variables.setBoundVariableForPaint(base, 'color', variable)]
  }
  return [solid(ref.color, ref.opacity)]
}

/**
 * A shader, materialised into the file first.
 *
 * `listAvailableShaders()` answers with what this FILE holds, which on a file that has never used
 * one is nothing at all — the account's library is a different list. `importShaderById` is the
 * way in, it is idempotent, and it has to happen before a paint can name the shader.
 */
async function buildShader(ref: ShaderRef): Promise<ShaderPaint> {
  // An attempt, not a condition. `importShaderById` only accepts ids that
  // `listAvailableShaders()` returned, and that list comes back EMPTY on a file that plainly has
  // a shader on a layer — so insisting on the import refused a shader the file already holds.
  // Figma still validates the paint itself, which is the check that matters.
  await figma.importShaderById(ref.shader).catch(() => undefined)
  return {
    type: 'SHADER',
    id: ref.shader,
    ...(ref.properties ? { properties: ref.properties as ShaderPaint['properties'] } : {}),
    ...(ref.opacity === undefined ? {} : { opacity: ref.opacity }),
    ...(ref.visible === undefined ? {} : { visible: ref.visible }),
  }
}

/**
 * A gradient, from the handles and the stops.
 *
 * A stop may name a variable rather than a colour — which is how a gradient token stays a token
 * once it is on a layer. There is no `setBoundVariableForPaint` for a stop, so the binding is
 * written into the stop itself, which is what Figma reads.
 */
async function buildGradient(ref: GradientRef): Promise<GradientPaint> {
  const { from, to } = gradientHandles(ref)
  const spread = ref.stops.length - 1

  const stops: ColorStop[] = []
  for (const [index, entry] of ref.stops.entries()) {
    const stop = typeof entry === 'string' ? { at: spread === 0 ? 0 : index / spread, color: entry } : entry
    const alpha = stop.opacity ?? 1

    if (typeof stop.color === 'object' && 'variable' in stop.color) {
      const variable = await resolveVariableRef(stop.color.variable)
      if (variable.resolvedType !== 'COLOR') {
        throw new Error(`"${variable.name}" is a ${variable.resolvedType} variable, not a colour`)
      }
      stops.push({
        position: stop.at,
        color: { r: 0, g: 0, b: 0, a: alpha },
        boundVariables: { color: { type: 'VARIABLE_ALIAS', id: variable.id } },
      })
      continue
    }
    const colour = colourFrom(stop.color)
    if (!colour) throw new Error(`${JSON.stringify(stop.color)} is not a colour`)
    // An alpha written into the colour itself (`oklch(… / 0.5)`) counts unless `opacity` says otherwise.
    stops.push({ position: stop.at, color: { ...colour, a: stop.opacity ?? colour.a } })
  }

  // Figma reads the stops in order; a caller listing them out of order means the same gradient.
  stops.sort((left, right) => left.position - right.position)

  return {
    type: `GRADIENT_${ref.gradient.toUpperCase()}` as GradientPaint['type'],
    gradientTransform: gradientTransform(from, to, ref.gradient, ref.radiusY),
    gradientStops: stops,
    ...(ref.opacity === undefined ? {} : { opacity: ref.opacity }),
  }
}

/**
 * A picture, from the three places one can come from.
 *
 * `hash` is one the document already holds — the cheapest, and what a read hands back, so a fill
 * can be copied from one node to another without the bytes ever leaving Figma. `url` is fetched
 * by Figma itself. `bytes` is base64, which is the only way an image crosses into a sandbox that
 * has no filesystem.
 */
async function buildImage(ref: ImageRef): Promise<ImagePaint> {
  const { hash, url, bytes } = ref.image
  let imageHash: string
  if (hash) {
    imageHash = hash
  } else if (url) {
    const image = await figma.createImageAsync(url)
    imageHash = image.hash
  } else {
    const image = figma.createImage(figma.base64Decode(bytes as string))
    imageHash = image.hash
  }
  return {
    type: 'IMAGE',
    scaleMode: ref.scaleMode ?? 'FILL',
    imageHash,
    ...(ref.opacity === undefined ? {} : { opacity: ref.opacity }),
    ...(ref.filters ? { filters: ref.filters } : {}),
    ...(ref.rotation ? { rotation: ref.rotation } : {}),
    ...(ref.tile === undefined ? {} : { scalingFactor: ref.tile }),
    ...(ref.crop ? { imageTransform: ref.crop } : {}),
  }
}

async function buildVideo(ref: VideoRef): Promise<VideoPaint> {
  const { hash, bytes } = ref.video
  const videoHash = hash ?? (await figma.createVideoAsync(figma.base64Decode(bytes as string))).hash
  return {
    type: 'VIDEO',
    scaleMode: ref.scaleMode ?? 'FILL',
    videoHash,
    ...(ref.opacity === undefined ? {} : { opacity: ref.opacity }),
    ...(ref.filters ? { filters: ref.filters } : {}),
    ...(ref.rotation ? { rotation: ref.rotation } : {}),
  } as VideoPaint
}

function solid(input: ColourInput, opacity?: number): SolidPaint {
  const colour = colourFrom(input)
  if (!colour) throw new Error(`${JSON.stringify(input)} is not a colour`)
  // A paint keeps alpha as its opacity; one written into the colour counts unless `opacity` is given.
  const alpha = opacity ?? (colour.a < 1 ? colour.a : undefined)
  return {
    type: 'SOLID',
    color: solidColourOf(colour),
    ...(alpha === undefined ? {} : { opacity: alpha }),
  }
}

async function resolveParent(id: string): Promise<BaseNode | null> {
  if (id === 'page') return figma.currentPage
  const node = await figma.getNodeByIdAsync(id)
  if (!node) throw new Error(`no node with id ${id}`)
  return node
}

/**
 * Paints as one readable line: the token's NAME if there is one, the colour otherwise.
 *
 * A string, not a structure, and deliberately. This lands in a report five levels down —
 * `replies[].nodes[].applied[].before` — where the agent channel's digest summarises anything
 * nested into "nested too deep to quote", so a shape here is a shape nobody downstream can read.
 * The id a bound paint carries is no use to a human either; the name costs one lookup per paint
 * and is the thing worth reporting.
 */
export async function describePaints(value: unknown): Promise<string | null> {
  if (value === figma.mixed) return 'mixed'
  if (!Array.isArray(value)) return value === undefined ? null : String(value)
  if (value.length === 0) return 'none'

  const parts: string[] = []
  for (const paint of value) {
    if (typeof paint !== 'object' || paint === null) {
      parts.push(String(paint))
      continue
    }
    const entry = paint as Paint & { boundVariables?: Record<string, { id?: string }> }
    const bound = entry.boundVariables?.color?.id
    if (bound) {
      const named = await figma.variables.getVariableByIdAsync(bound).catch(() => null)
      parts.push(`var:${named?.name ?? bound}`)
      continue
    }
    if (entry.type === 'SHADER') {
      // The settings by name, because `listAvailableShaders()` — where the definitions live —
      // comes back empty even on a file that has a shader on a layer. Reading them off a paint
      // that already exists is the only way to learn what a shader takes.
      const shader = paint as ShaderPaint
      const settings = Object.keys(shader.properties ?? {})
      parts.push(`shader:${shader.id}${settings.length > 0 ? ` (${settings.join(', ')})` : ''}`)
      continue
    }
    if (entry.type === 'IMAGE') {
      // The hash, because it is what puts the same picture on another node.
      const picture = paint as ImagePaint
      parts.push(`image:${picture.imageHash ?? '?'} ${picture.scaleMode}`)
      continue
    }
    if (entry.type.startsWith('GRADIENT')) {
      const gradient = paint as GradientPaint
      const colours: string[] = []
      for (const stop of gradient.gradientStops) {
        const bound = stop.boundVariables?.color?.id
        if (bound) {
          const named = await figma.variables.getVariableByIdAsync(bound).catch(() => null)
          colours.push(`var:${named?.name ?? bound}`)
          continue
        }
        colours.push(hexOf(stop.color))
      }
      parts.push(`${entry.type.replace('GRADIENT_', 'gradient:').toLowerCase()} ${colours.join(' → ')}`)
      continue
    }
    if (entry.type !== 'SOLID') {
      parts.push(entry.type)
      continue
    }
    const flat = entry as SolidPaint
    const hex = `#${[flat.color.r, flat.color.g, flat.color.b]
      .map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()}`
    // To three places: paint opacity is a 32-bit float, so 0.1 reads back as 0.10000000149011612.
    parts.push(flat.opacity !== undefined && flat.opacity < 1 ? `${hex} @${Math.round(flat.opacity * 1000) / 1000}` : hex)
  }
  return parts.join(' + ')
}

function hexOf(color: { r: number; g: number; b: number; a?: number }): string {
  const hex = `#${[color.r, color.g, color.b]
    .map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
  return color.a !== undefined && color.a < 1 ? `${hex} @${round(color.a)}` : hex
}

/** Applied animation styles as one line, in the words the vocabulary takes them in. */
export async function describeAnimation(value: unknown): Promise<string> {
  if (!Array.isArray(value) || value.length === 0) return 'none'
  const lines: string[] = []
  for (const style of value as AppliedAnimationStyle[]) {
    // Where the style starts on the timeline is part of what was applied, for either kind.
    const place = style.timelineOffset ? ` +${Math.round(style.timelineOffset * 1000) / 1000}s` : ''
    if (style.type === 'CUSTOM') {
      lines.push(`${style.name || style.styleId} (custom)${place}`)
      continue
    }
    lines.push(await (async () => {
      // Figma answers with every setting the style has, defaults and all — eleven of them for
      // Position — which turned one line into a file. The first few are the ones a caller set or
      // would recognise; the rest are counted.
      // A prop that follows a token goes first: it is the half somebody chose, where the rest is
      // whatever Figma filled in.
      const entries = Object.entries(style.props ?? {}).sort(
        (left, right) => Number(typeof right[1] === 'object') - Number(typeof left[1] === 'object')
      )
      const said: string[] = []
      for (const [name, held] of entries.slice(0, MAX_ANIMATION_PROPS)) {
        // A raw VariableID in a report is no use to anybody; the name is the whole point of a
        // token, the same way it is for a paint.
        const alias = held as { type?: string; id?: string }
        if (alias && typeof alias === 'object' && alias.type === 'VARIABLE_ALIAS' && alias.id) {
          const variable = await figma.variables.getVariableByIdAsync(alias.id).catch(() => null)
          said.push(`${name}=var:${variable?.name ?? alias.id}`)
          continue
        }
        said.push(`${name}=${typeof held === 'object' ? JSON.stringify(held) : held}`)
      }
      const shown = said.join(', ')
      const rest = entries.length > MAX_ANIMATION_PROPS ? `, +${entries.length - MAX_ANIMATION_PROPS} more` : ''
      // An applied style carries a per-instance CodeComponentId and a localisation key
      // (`motion.preset_name.position`) — neither is the word a caller writes. The catalogue has
      // both halves, so it is asked for the word.
      const called = animationStyleWord(style.name) ?? animationStyleWord(style.styleId) ?? style.name ?? style.styleId
      const seconds = style.duration === undefined ? '' : ` ${Math.round(style.duration * 1000) / 1000}s`
      return `${called}${seconds}${place}${shown ? ` (${shown}${rest})` : ''}`
    })())
  }
  return lines.join(' · ')
}

const MAX_ANIMATION_PROPS = 5

/**
 * The word the catalogue calls a style, from either of the two names an applied one carries.
 *
 * Read once: the list is Figma's own six presets and does not change while a plugin runs.
 */
let styleWords: Map<string, string> | null = null

function animationStyleWord(key: string | undefined): string | null {
  if (!key) return null
  if (!styleWords) {
    styleWords = new Map()
    try {
      for (const style of figma.motion.figmaAnimationStyles()) {
        styleWords.set(style.styleId, style.styleId)
        if (style.name) styleWords.set(style.name, style.styleId)
      }
    } catch {
      /* an older host without Motion — the raw name is all there is */
    }
  }
  return styleWords.get(key) ?? null
}

/**
 * A shader paint's settings as data rather than as a line.
 *
 * The one-line form can only name them, and a name is no use for the thing anyone actually wants
 * — putting the same shader, set the same way, on another layer. Their ids are opaque and their
 * values are structures (a number, a colour, a point, a gradient), so they are handed back
 * exactly as Figma holds them: what comes out of a read goes straight back into `properties` on
 * a write.
 */
export function describeShaderPaints(
  value: unknown,
  /** The node's `manualKeyframeTracks.fills` — where an animated setting lives once Figma has
   * left it out of `properties` (typings 1.143.0). */
  tracks?: unknown
): Array<{ id: string; properties?: Record<string, unknown>; animated?: string[] }> {
  if (!Array.isArray(value)) return []
  const shaders: Array<{ id: string; properties?: Record<string, unknown>; animated?: string[] }> = []
  for (const [index, paint] of value.entries()) {
    if ((paint as { type?: string })?.type !== 'SHADER') continue
    const shader = paint as ShaderPaint
    const moving = (tracks as Record<number, { properties?: Record<string, unknown> } | undefined> | undefined)?.[index]?.properties
    const animated = moving && typeof moving === 'object' ? Object.keys(moving) : []
    shaders.push({
      id: shader.id,
      ...(shader.properties && Object.keys(shader.properties).length > 0
        ? { properties: shader.properties as Record<string, unknown> }
        : {}),
      // Named so a reader does not take a missing setting for a default one. A write that leaves
      // these out of `properties` keeps their keyframes.
      ...(animated.length > 0 ? { animated } : {}),
    })
  }
  return shaders
}

/** A width profile as the vocabulary spells it: the name, or the points of your own. */
export function describeProfile(value: unknown): string | Array<{ at: number; width: number }> | null {
  const one = value as { widthProfile?: string; variableWidthPoints?: Array<{ position: number; width: number }> } | null
  if (!one?.widthProfile) return null
  if (one.widthProfile !== 'CUSTOM') return one.widthProfile
  // Rounded, like every other number a read prints: Figma stores 0.1 as 0.10000000149011612 and
  // a reading full of float noise is a reading nobody wants to send back.
  return (one.variableWidthPoints ?? []).map((point) => ({ at: round(point.position), width: round(point.width) }))
}

/** What a stroke is drawn with, in the words the vocabulary takes it in. */
export function describeBrush(value: unknown): string {
  const brush = value as ComplexStrokeProperties | undefined
  if (!brush || brush.type === 'BASIC') return 'basic'
  if (brush.type === 'DYNAMIC') return `dynamic ${brush.frequency}/${brush.wiggle}/${brush.smoothen}`
  return `${brush.brushType.toLowerCase()} ${brush.brushName}`
}

/** Layout grids as one line, in the words the vocabulary takes them in. */
export function describeGrids(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return 'none'
  const parts: string[] = []
  for (const grid of value as LayoutGrid[]) {
    if (grid.pattern === 'GRID') {
      parts.push(`square ${grid.sectionSize}`)
      continue
    }
    const rows = grid as RowsColsLayoutGrid
    const kind = rows.pattern === 'COLUMNS' ? 'column' : 'row'
    parts.push(
      `${rows.count} ${kind}(s) ${rows.alignment.toLowerCase()}` +
        `${rows.gutterSize ? ` gutter ${rows.gutterSize}` : ''}` +
        `${rows.offset ? ` margin ${rows.offset}` : ''}` +
        `${rows.sectionSize ? ` at ${rows.sectionSize}` : ''}`
    )
  }
  return parts.join(' · ')
}

/**
 * Layout grids in the words `grid` takes, a token-driven number as `{ variable }` — the plain
 * reading of `gridSpecsOf` with each bound field named by the variable it follows, so a grid that
 * follows the breakpoint tokens copies as one that still does.
 */
export async function readGrids(value: unknown): Promise<GridSpec[]> {
  const specs = gridSpecsOf(value)
  if (!Array.isArray(value)) return specs
  const out: GridSpec[] = []
  for (const [index, spec] of specs.entries()) {
    const grid = value[index] as LayoutGrid & { boundVariables?: Record<string, { id?: string }> }
    const bound = grid.boundVariables ?? {}
    const words: Record<string, unknown> = { ...spec }
    // The word each bound field goes by on THIS grid: a count is columns or rows, a size is the
    // square, the width or the height.
    const wordOf: Record<string, string | undefined> =
      grid.pattern === 'GRID'
        ? { sectionSize: 'square' }
        : {
            count: grid.pattern === 'COLUMNS' ? 'columns' : 'rows',
            gutterSize: 'gutter',
            offset: 'margin',
            sectionSize: grid.pattern === 'COLUMNS' ? 'width' : 'height',
          }
    for (const field of new Set(Object.values(GRID_TOKEN_FIELDS))) {
      const id = bound[field]?.id
      const word = wordOf[field]
      if (!id || !word) continue
      const variable = await figma.variables.getVariableByIdAsync(id).catch(() => null)
      if (variable) words[word] = { variable: variable.name }
    }
    out.push(words as GridSpec)
  }
  return out
}

/** Effects as one readable line, for the same reason paints are: this lands deep in a report. */
export async function describeEffects(value: unknown): Promise<string> {
  if (!Array.isArray(value)) return value === figma.mixed ? 'mixed' : 'none'
  if (value.length === 0) return 'none'

  const parts: string[] = []
  for (const effect of value as Effect[]) {
    // A bound field is bound on the effect, not on the node, so it does not show up in the
    // node's `boundVariables` and a read that ignored it reported a token-driven elevation as
    // four loose numbers.
    const bound = (effect as { boundVariables?: Record<string, { id?: string }> }).boundVariables ?? {}
    const named = async (field: string, fallback: string | number): Promise<string> => {
      const id = bound[field]?.id
      if (!id) return String(fallback)
      const variable = await figma.variables.getVariableByIdAsync(id).catch(() => null)
      return `var:${variable?.name ?? id}`
    }

    if (effect.type === 'SHADER') {
      parts.push(`shader ${(effect as ShaderEffect).id}`)
      continue
    }
    if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
      parts.push(`${effect.type === 'LAYER_BLUR' ? 'layer' : 'background'} blur ${await named('radius', effect.radius)}`)
      continue
    }
    if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
      const { r, g, b, a } = effect.color
      const hex = `#${[r, g, b].map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`
      const colour = await named('color', `${hex}${a === 1 ? '' : ` @${round(a)}`}`)
      const kind = effect.type === 'DROP_SHADOW' ? 'drop' : 'inner'
      const spread = effect.spread || bound.spread ? ` spread ${await named('spread', effect.spread ?? 0)}` : ''
      const x = await named('offsetX', effect.offset.x)
      const y = await named('offsetY', effect.offset.y)
      parts.push(`${kind} shadow ${colour} ${x},${y} blur ${await named('radius', effect.radius)}${spread}`)
      continue
    }
    parts.push(String((effect as { type: string }).type).toLowerCase())
  }
  return parts.join(' · ')
}

const describeFont = (font: FontNameInput | FontName | typeof figma.mixed): string => {
  if (font === figma.mixed) return 'mixed'
  const named = font as FontNameInput
  const axes = named.variationSettings
    ? ` (${Object.entries(named.variationSettings).map(([axis, value]) => `${axis}=${value}`).join(', ')})`
    : ''
  return `${named.family}${named.style ? ` ${named.style}` : ''}${axes}`
}

const round = (value: number): number => Math.round(value * 100) / 100
