/**
 * What a caller may say about a node, and in what order it has to be said.
 *
 * Every write onto the canvas in this plugin so far has been task-shaped: the palette writes
 * swatches, the remap repaints, the kit draws components, the board draws a board. That is six
 * files of node-building, each hard-coded for its own job, and nothing general — so a module,
 * which can only call the plugin's own commands, could compose nothing of its own.
 *
 * This is the vocabulary that fixes that: one flat object of named properties, the same one for
 * creating a node and for changing one. Pure — it validates and *orders*, and hands back a plan
 * a thin applier can walk without deciding anything.
 *
 * Two rules earn their place here:
 *
 * - **Order is ours, not the caller's.** Auto-layout has to be set before sizing means anything,
 *   a font has to be loaded before characters can be written, and a resize after `layoutMode`
 *   does something different from a resize before it. Honouring key order in the JSON would make
 *   a screen's appearance depend on the order somebody typed — so the plan comes out in a fixed
 *   order whatever the object looked like.
 * - **An unknown property is an error.** A silently ignored `fontWeight` is a caller who thinks
 *   they set the weight; the plan names what it did not understand, and the command refuses.
 */

import { plan3d, SPACE_3D_KEYFRAME_FIELDS, type Space3dProperty, type Space3dValue } from './space3d.ts'
import { parseHex } from '../tokens/color.ts'
import { EFFECT_KEYFRAME_WORDS, keyframeColour, parseIndexedField } from './keyframe-fields.ts'
import {
  BUZZ_ASSET_TYPES,
  CODE_LANGUAGES,
  planConnector,
  planTable,
  planTransition,
  SHAPE_TYPES,
  type ConnectorSpec,
  type ConnectorValues,
  type SlideTransitionValue,
  type TableSpec,
  type TransitionSpec,
} from './board.ts'
import { planDecoration, type DecorationSpec, type DecorationValues } from './decoration.ts'

/* ------------------------------------------------------------------ vocabulary */

/** A colour, a variable to bind, or a picture — and a list of them is a stack of layers. A
 * colour is `"#RRGGBB"`, a CSS colour (`oklch()`, `oklab()`, `hsl()`, `color(display-p3 …)`) or
 * the API's own `{ space, …channels }` object, which Figma stores in the space it was written in. */
export type PaintRef = SinglePaint | SinglePaint[] | null

/** `ColorWithColorSpace` (plugin API 1.142) plus an optional `alpha`, sent as `alphaOverride`. */
export type SpacedColour = ColorWithColorSpace & { alpha?: number }

/** Every way the vocabulary takes a colour. */
export type ColourInput = string | SpacedColour

export type SinglePaint =
  | string
  | { color: ColourInput; opacity?: number }
  | { variable: string; opacity?: number }
  | ImageRef
  | VideoRef
  | PatternRef
  | GradientRef
  | ShaderRef

/**
 * A shader — a program that generates the pixels, rather than a colour that describes them.
 *
 * The id is the one SHADER_LIST gives, and its settings are the shader's own: this vocabulary
 * cannot know what `coverage` means to a cloud and passes the properties through, exactly as it
 * does for an animation style.
 */
export interface ShaderRef {
  shader: string
  properties?: Record<string, unknown>
  opacity?: number
  visible?: boolean
}

/**
 * A gradient, said the way a person says one: which kind, which colours, which way round.
 *
 * Figma stores none of that. It stores a 2×3 matrix that maps the layer onto the unit square the
 * gradient lives in — correct, and unwritable by hand. So the vocabulary takes an `angle` (0 is
 * left to right, 90 is top to bottom, the way the screen's y runs) or, for full control, the two
 * handles the Figma UI itself shows: `from` and `to` in the layer's own 0..1 coordinates. For a
 * radial or a diamond those are the centre and a point on the edge, which is exactly what the
 * two handles mean there.
 */
export interface GradientRef {
  gradient: 'LINEAR' | 'RADIAL' | 'ANGULAR' | 'DIAMOND'
  /** `"#FFFFFF"` shorthand spreads colours evenly; the long form places each one. */
  stops: Array<string | GradientStop>
  angle?: number
  /** RADIAL only: second radius in normalized layer space, perpendicular to the first. */
  radiusY?: number
  from?: [number, number]
  to?: [number, number]
  opacity?: number
}

/**
 * A link after planning: the trigger is built, the actions are named but not yet resolved.
 *
 * Resolution has to wait, because a variable is looked up in the document and this module never
 * touches it. So the plan says "set the variable called `flags/dark`" and the applier turns that
 * into an id — the same division every other reference in this vocabulary keeps.
 */
export interface PlannedLink {
  trigger: Trigger
  actions: PlannedAction[]
}

export type PlannedAction =
  | {
      kind: 'node'
      destinationId: string
      navigation: Navigation
      transition: Transition | null
      resetScroll?: boolean
      resetVideo?: boolean
      resetInteractive?: boolean
    }
  | { kind: 'back' }
  | { kind: 'close' }
  | { kind: 'url'; url: string; newTab: boolean }
  | { kind: 'setVariable'; variable: string; value: string | number | boolean | { variable: string } }
  | { kind: 'setMode'; collection: string; mode: string }
  | { kind: 'conditional'; blocks: Array<{ condition?: PlannedCondition; actions: PlannedAction[] }> }

/** A condition after planning: the comparison is resolved, the operands are still named. */
export interface PlannedCondition {
  fn: string
  args: PlannedOperand[]
}

export type PlannedOperand =
  | { kind: 'literal'; value: string | number | boolean }
  | { kind: 'variable'; name: string }
  | { kind: 'condition'; condition: PlannedCondition }

/**
 * One question about the state: two sides and a comparison.
 *
 * Either side may be a literal or `{ variable }`. Figma stores this as an expression tree of
 * `VariableData` nodes with a function name — writable, and not something anyone would write by
 * hand, so the vocabulary takes the sentence and builds the tree.
 */
export interface FlowCondition {
  left: FlowOperand
  /** `==`, `!=`, `<`, `<=`, `>`, `>=`, or `and` / `or` over two conditions. */
  is: string
  right: FlowOperand
}

export type FlowOperand = string | number | boolean | { variable: string } | FlowCondition

export interface GradientStop {
  /** 0 to 1. */
  at: number
  color: ColourInput | { variable: string }
  opacity?: number
}

/**
 * A picture: one already in this document by its hash, one to fetch, or one sent as bytes.
 *
 * `bytes` is base64 — the only way an image can cross into the sandbox, which has no filesystem
 * and no fetch of its own worth trusting.
 */
export interface ImageRef {
  image: { hash?: string; url?: string; bytes?: string }
  scaleMode?: 'FILL' | 'FIT' | 'CROP' | 'TILE'
  opacity?: number
  /** Exposure, contrast, saturation, temperature, tint, highlights, shadows — each -1 to 1. */
  filters?: ImageFilterSpec
  /** Quarter turns of the picture inside the layer. */
  rotation?: 0 | 90 | 180 | 270
  /** TILE only: the size of each tile against the picture's own. */
  tile?: number
  /** CROP only: the crop as the 2×3 matrix Figma keeps, `[[a, b, x], [c, d, y]]` in the layer's 0–1 space. */
  crop?: [[number, number, number], [number, number, number]]
}

/** The image panel's sliders, each -1 to 1 with 0 untouched. */
export interface ImageFilterSpec {
  exposure?: number
  contrast?: number
  saturation?: number
  temperature?: number
  tint?: number
  highlights?: number
  shadows?: number
}

/**
 * A moving picture: one already in this document by its hash, or MP4/MOV/WebM sent as base64
 * bytes (Figma's `createVideoAsync` takes nothing else — no URL). Uploading needs a paid team;
 * a Starter file can keep and move the video it has but not add one.
 */
/**
 * A node tiled across the layer — Figma Draw's pattern fill. `pattern` is the id of the node
 * whose picture repeats; it stays live, so editing that node edits every tile.
 */
export interface PatternRef {
  pattern: string
  /** `RECTANGULAR` (the default), or the two hexagonal packings. */
  tile?: 'RECTANGULAR' | 'HORIZONTAL_HEXAGONAL' | 'VERTICAL_HEXAGONAL'
  /** How large each tile is against the source node: 1 is its own size. */
  scale?: number
  /** The gap between tiles, `[x, y]`, as a fraction of a tile. */
  spacing?: [number, number]
  /** Where a row of tiles is anchored across the layer. */
  align?: 'START' | 'CENTER' | 'END'
  opacity?: number
}

export const PATTERN_TILES = ['RECTANGULAR', 'HORIZONTAL_HEXAGONAL', 'VERTICAL_HEXAGONAL']
export const PATTERN_ALIGN = ['START', 'CENTER', 'END']

export interface VideoRef {
  video: { hash?: string; bytes?: string }
  scaleMode?: 'FILL' | 'FIT' | 'CROP' | 'TILE'
  opacity?: number
  filters?: ImageFilterSpec
  rotation?: 0 | 90 | 180 | 270
}

/**
 * A shadow or a blur, in the terms the panel uses rather than Figma's five-field objects.
 *
 * Any of the numbers, and the colour, may name a variable instead — which is how an elevation
 * token stays a token once it is on a layer rather than becoming four loose numbers.
 */
export type EffectSpec =
  | {
      shadow: 'drop' | 'inner'
      color?: ColourInput | { variable: string }
      opacity?: number
      offset?: [number | { variable: string }, number | { variable: string }]
      radius?: number | { variable: string }
      spread?: number | { variable: string }
      visible?: boolean
    }
  | {
      blur: 'layer' | 'background' | 'progressive'
      radius: number | { variable: string }
      /** `progressive` only: where the blur begins and ends, as [x, y] in the layer's own space. */
      from?: [number, number]
      to?: [number, number]
      /** `progressive` only: the radius at the start, which is usually 0. */
      startRadius?: number
      visible?: boolean
    }
  | {
      /** Film grain: one colour, two, or many. */
      noise: 'mono' | 'duo' | 'multi'
      color?: ColourInput | { variable: string }
      /** `duo` only: the second colour. */
      second?: ColourInput
      /** Grain size in pixels — or `[x, y]` for grain stretched one way. */
      size?: number | [number, number]
      /** 0 to 1. */
      density?: number
        /** `multi` only. */
      opacity?: number
      visible?: boolean
    }
  /** A blurred grain over the layer. The number is the blur radius; `size` is the grain. */
  | { texture: number; size?: number | [number, number]; clip?: boolean; visible?: boolean }
  /** Frosted glass. The number is the blur radius. */
  | {
      glass: number
      depth?: number
      refraction?: number
      dispersion?: number
      lightAngle?: number
      lightIntensity?: number
      visible?: boolean
    }
  | { shader: string; properties?: Record<string, unknown>; visible?: boolean }

/**
 * A layout grid: columns, rows, or the square grid.
 *
 * Figma spells each as a pattern with an alignment, a gutter, a count and sometimes a width; a
 * person says "12 columns, 16 apart, 24 in from each side".
 */
/** A grid number, or the variable it follows — `{ variable: "grid/columns" }`. */
export type GridNumber = number | { variable: string }

export type GridSpec =
  | { columns: GridNumber; gutter?: GridNumber; margin?: GridNumber; width?: GridNumber; align?: GridAlign; color?: ColourInput; opacity?: number; visible?: boolean }
  | { rows: GridNumber; gutter?: GridNumber; margin?: GridNumber; height?: GridNumber; align?: GridAlign; color?: ColourInput; opacity?: number; visible?: boolean }
  | { square: GridNumber; color?: ColourInput; opacity?: number; visible?: boolean }

/** The fields of a layout grid Figma binds a variable to. */
export type GridTokenField = 'count' | 'gutterSize' | 'offset' | 'sectionSize'

/** The grid words that can name a variable, against the field Figma binds. */
export const GRID_TOKEN_FIELDS: Readonly<Record<string, GridTokenField>> = {
  columns: 'count',
  rows: 'count',
  gutter: 'gutterSize',
  margin: 'offset',
  width: 'sectionSize',
  height: 'sectionSize',
  square: 'sectionSize',
}

export type GridAlign = 'MIN' | 'MAX' | 'CENTER' | 'STRETCH'

/**
 * How a stroke is drawn, which since Figma Draw is a separate question from what colour it is.
 *
 * `'BASIC'` is the plain line every stroke used to be. A `dynamic` stroke varies its width along
 * its length, and a brush stamps a shape along it — stretched to fit, or scattered. Figma names
 * its brushes after film and music genres, which is charming and impossible to guess, so a wrong
 * name is answered with the list.
 */
export type BrushSpec =
  | 'BASIC'
  | { dynamic: { frequency?: number; wiggle?: number; smoothen?: number } }
  | {
      scatter: string
      gap?: number
      wiggle?: number
      sizeJitter?: number
      angularJitter?: number
      rotation?: number
    }
  | { stretch: string; direction?: 'FORWARD' | 'BACKWARD' }

/**
 * One Figma-provided or local custom animation style applied to a node.
 *
 * `MOTION_STYLES` lists both kinds. Figma-provided styles accept duration, offset and props;
 * custom styles already own their ordered animations, durations and props, so they accept only
 * an offset. The apply pass resolves the name/id against the live catalogue before removing any
 * existing animation.
 */
export interface AnimationSpec {
  /** A `styleId`/name for a Figma animation, or an id/name for a local custom style. */
  style: string
  /** Seconds. Figma-provided styles only. */
  duration?: number
  /** Seconds into the timeline. Accepted by both style kinds. */
  offset?: number
  /** Figma-provided styles only. */
  props?: Record<string, unknown>
}

/**
 * A vector as Figma actually holds one: points, the segments joining them, and the loops those
 * segments close into.
 *
 * Path data says "draw this outline"; a network says "these points exist and these are joined",
 * which is the difference between describing a shape and being able to edit one. A caller who
 * wants a triangle writes path data; a caller moving one point of an icon needs this.
 *
 * The short forms are the point of it: `[[0,0],[10,0]]` for vertices and `[[0,1]]` for segments,
 * because a network written out longhand is unreadable.
 */
export interface NetworkSpec {
  vertices: Array<[number, number] | { x: number; y: number; cap?: string; join?: string; cornerRadius?: number }>
  segments: Array<[number, number] | { start: number; end: number; curve?: [number, number, number, number] }>
  /** Each loop is a list of segment indices that closes. Without regions a network has no fill. */
  regions?: Array<{ loops: number[][]; windingRule?: 'NONZERO' | 'EVENODD' }>
}

export interface LayoutProps {
  /** `GRID` is Figma's two-dimensional auto-layout; its tracks are `rows` and `columns` below. */
  mode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL' | 'GRID'
  /** Between one child and the next, along the direction the layout runs. */
  gap?: number
  /** Between wrapped lines. Only a wrapping layout has a second gap to set. */
  wrapGap?: number
  /** One number for all four, [top, right, bottom, left], or `{ top, right, bottom, left }` with a side left out as 0. */
  padding?: number | [number, number, number, number] | { top?: number; right?: number; bottom?: number; left?: number }
  /** The three distributing values (`SPACE_BETWEEN`, `SPACE_AROUND`, `SPACE_EVENLY`) space the
   * children out themselves and ignore `gap`. */
  primaryAxis?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN' | 'SPACE_AROUND' | 'SPACE_EVENLY'
  counterAxis?: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE'
  /** Children spill onto a second line (or column) instead of shrinking. Works on both a
   * `HORIZONTAL` and a `VERTICAL` layout. */
  wrap?: boolean
  sizing?: { horizontal?: SizingMode; vertical?: SizingMode }
  /** Later children behind earlier ones, which is how a stack of overlapping avatars is built. */
  reverseZ?: boolean
  /** Whether a stroke takes up room in the layout or is drawn over it. */
  strokesInLayout?: boolean
  /** GRID only: how many tracks each way. */
  rows?: number
  columns?: number
  /** GRID only: whether a row is added when the children outgrow the grid. */
  autoTracks?: 'NONE' | 'ROWS'
  /** GRID only: a grid has two gaps of its own — between rows and between columns. `gap` is the
   * flow layouts' one and a grid ignores it. */
  rowGap?: number
  columnGap?: number
  /** GRID only: one entry per track — a number of pixels, `"1fr"` for a share of what is left
   * (CSS `fr`), `"hug"` to fit the content. A count that disagrees with `rows` is refused. */
  rowSizes?: GridTrack[]
  columnSizes?: GridTrack[]
  /** GRID only: `MANUAL` keeps each child in the cell its `gridCell` names; `ROW_AUTO_FLOW`
   * pours the children into cells in reading order. */
  positioning?: 'MANUAL' | 'ROW_AUTO_FLOW'
  /** GRID only, and a move rather than a state: the tracks to lift and the index to drop them
   * at, counted against the order BEFORE the move. Children travel with their tracks. */
  moveRows?: TrackMove
  moveColumns?: TrackMove
  /** A wrapping layout: how the wrapped lines share the cross axis — packed (`AUTO`) or spread (`SPACE_BETWEEN`). */
  alignContent?: 'AUTO' | 'SPACE_BETWEEN'
}

export interface RepeatSpec {
  type?: 'LINEAR' | 'RADIAL'
  count?: number
  offset?: number
  unit?: 'RELATIVE' | 'PIXELS'
  axis?: 'HORIZONTAL' | 'VERTICAL'
}

/** Figma's repeat modifier, as `transformGroup` and `transformModifiers` take it. */
export type RepeatModifierInput =
  | { type: 'REPEAT'; repeatType: 'LINEAR'; count: number; unitType: 'RELATIVE' | 'PIXELS'; offset: number; axis: 'HORIZONTAL' | 'VERTICAL' }
  | { type: 'REPEAT'; repeatType: 'RADIAL'; count: number; unitType: 'RELATIVE' | 'PIXELS'; offset: number }

/**
 * A repeat in the words a person uses, into the modifier Figma stores. Defaults are the ones
 * `NODE_GROUP` always used: three copies, a linear repeat one child-width apart, a radial one
 * with its copies at the centre's own distance.
 */
export function repeatModifier(raw: unknown): { modifier: RepeatModifierInput } | { problem: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { problem: 'must be { type, count, offset, unit, axis }' }
  const spec = raw as Record<string, unknown>
  const known = ['type', 'count', 'offset', 'unit', 'axis']
  const extra = Object.keys(spec).filter((key) => !known.includes(key))
  if (extra.length > 0) return { problem: `takes ${known.join(', ')} — not ${extra.join(', ')}` }
  const kind = String(spec.type ?? 'LINEAR').toUpperCase()
  if (kind !== 'LINEAR' && kind !== 'RADIAL') return { problem: 'type must be LINEAR or RADIAL' }
  const radial = kind === 'RADIAL'
  const count = spec.count === undefined ? 3 : spec.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 2) return { problem: 'count must be a whole number of at least 2' }
  const offset = spec.offset === undefined ? (radial ? 0 : 1) : spec.offset
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return { problem: 'offset must be a number — a distance, not an angle' }
  const unit = String(spec.unit ?? 'RELATIVE').toUpperCase()
  if (unit !== 'RELATIVE' && unit !== 'PIXELS') return { problem: 'unit must be RELATIVE or PIXELS' }
  // A radial repeat goes round; an `axis` beside it is ignored, as it always was.
  if (radial) return { modifier: { type: 'REPEAT', repeatType: 'RADIAL', count, unitType: unit, offset } }
  const axis = String(spec.axis ?? 'HORIZONTAL').toUpperCase()
  if (axis !== 'HORIZONTAL' && axis !== 'VERTICAL') return { problem: 'axis must be HORIZONTAL or VERTICAL' }
  return { modifier: { type: 'REPEAT', repeatType: 'LINEAR', count, unitType: unit, offset, axis } }
}

/** The other way: a stored modifier in the words `repeat` takes, defaults left out. */
export function repeatWords(modifier: Record<string, unknown>): RepeatSpec {
  const radial = modifier.repeatType === 'RADIAL'
  return {
    type: radial ? 'RADIAL' : 'LINEAR',
    count: modifier.count as number,
    offset: Math.round((modifier.offset as number) * 1000) / 1000,
    ...(modifier.unitType === 'PIXELS' ? { unit: 'PIXELS' as const } : {}),
    ...(!radial && modifier.axis === 'VERTICAL' ? { axis: 'VERTICAL' as const } : {}),
  }
}

/** A grid track: pixels, a fraction of the free space (`"2fr"`), or `"hug"`. */
export type GridTrack = number | string

export interface TrackMove {
  from: number[]
  to: number
}

export type SizingMode = 'FIXED' | 'HUG' | 'FILL'

export type GridAlignWord = 'MIN' | 'CENTER' | 'MAX' | 'AUTO'

export interface FontSpec {
  family: string
  /** Optional for variable fonts: Figma chooses the named instance that best fits the axes. */
  style?: string
  /** OpenType axis values keyed by four-character tags such as `wght`, `wdth`, and `slnt`. */
  variationSettings?: FontVariationSettings
}

export interface NodeProps {
  /** What the layer is called in the panel. */
  name?: string
  /** Hidden layers still exist, still export, and still hold everything they hold. */
  visible?: boolean
  /** Locked against the designer's mouse, not against this vocabulary. */
  locked?: boolean
  /** 0 to 1. */
  opacity?: number
  /** Position within the parent. In an auto-layout parent the layout decides instead. */
  x?: number
  /** Position within the parent, downwards. */
  y?: number
  /** How each axis is sized inside the parent — the same thing `layout.sizing` says, and the word a read gives back. */
  sizing?: { horizontal?: SizingMode; vertical?: SizingMode }
  /** A size in pixels. On an auto-layout frame this pins that axis; see `layout.sizing`. */
  width?: number
  /** A height in pixels. On a hugging frame this pins it; `layout.sizing` gives it back. */
  height?: number
  /** Degrees, -180 to 180. */
  rotation?: number
  /**
   * Depth and tilt, always in Figma's order translateZ → rotateX → rotateY → rotateZ: `{ translateZ: 40, rotateY: 30 }`,
   * pixels and degrees. A number left out keeps what the layer has, or 0. `backfaceVisible: false` hides the layer
   * when it faces away; `visible: false` switches the transform off and keeps its numbers. `"none"` or `null` removes
   * it, and with it the layer's 3D keyframe tracks. An imported (FREEFORM) transform can be read and replaced, never
   * written. Beta in Figma's API.
   */
  transform3d?: Transform3dProps | null
  /**
   * The point a 3D transform turns around, measured from the layer's top-left: `{ x: 0, y: "50%" }` is a door hinge.
   * A number is pixels, `"50%"` a share of the width or height; an axis left out is the centre, `"50%"`.
   */
  transformOrigin?: { x?: number | string; y?: number | string }
  /**
   * FRAME, COMPONENT and INSTANCE only: the 3D space the children stand in — `{ perspective: 800, preserve3d: true }`.
   * `perspective` is a distance in pixels and -1 switches it off. `preserve3d` lets children overlap by depth instead
   * of layer order, and stops this container's own opacity, blend mode, effects and clipping from rendering.
   * `"none"` or `null` clears it. Beta in Figma's API.
   */
  scene3d?: Scene3dProps | null
  /** Whether a frame hides what sticks out of it. */
  clipsContent?: boolean

  /** One number for every corner, or the corners that differ. */
  cornerRadius?: number | { topLeft?: number; topRight?: number; bottomRight?: number; bottomLeft?: number }

  /** How the layer holds on when its parent resizes. */
  constraints?: { horizontal?: ConstraintKind; vertical?: ConstraintKind }

  /** A child that ignores its parent's auto-layout and sits where x and y put it. */
  absolute?: boolean

  /** A width the layout may not go under. `null` removes the bound. */
  minWidth?: number | null
  /** A width the layout may not exceed — how a card stops growing with its text. */
  maxWidth?: number | null
  /** A height the layout may not go under. */
  minHeight?: number | null
  /** A height the layout may not exceed; the content then scrolls or clips. */
  maxHeight?: number | null

  /** TRANSFORM_GROUP only (Figma Draw's repeat): `{ type: LINEAR|RADIAL, count, offset, unit:
   * RELATIVE|PIXELS, axis: HORIZONTAL|VERTICAL }`, applied to every child — or a list, one per
   * child. `offset` is a distance, also for a radial repeat, which spaces its copies by itself. */
  repeat?: RepeatSpec | RepeatSpec[]

  /** TEXT only: how the underline or strikethrough is drawn — `{ style: SOLID|WAVY|DOTTED, offset,
   * thickness, color, skipInk }`. Offset and thickness take pixels, `"10%"` of the font size or
   * `"AUTO"`; color takes a colour or `"AUTO"`. `textDecoration` still says whether there is one. */
  decoration?: DecorationSpec

  /** TEXT_PATH only: where on the outline the text starts — `[segment, position]`, the position
   * 0 to 1 along that segment. The same pair `NODE_CREATE` takes as `at`. */
  textStart?: [number, number]

  /** GRID only: how many tracks this child covers. */
  gridSpan?: { rows?: number; columns?: number }
  /** GRID only: how the child sits in its cell — one word for the vertical axis, or
   * `{ horizontal, vertical }` for both. */
  gridAlign?: GridAlignWord | { horizontal?: GridAlignWord; vertical?: GridAlignWord }
  /** GRID only: the cell the child's top-left corner sits in, counted from 0. Meaningful when the
   * grid's `positioning` is `MANUAL`; an auto-flowing grid places its children itself. */
  gridCell?: { row: number; column: number }

  /** Auto-layout: direction, spacing, padding, alignment and how each axis is sized. */
  layout?: LayoutProps

  /** What the layer is painted with. A list is a stack of layers, bottom-up; "none" or null clears it. RADIAL supports radiusY for ellipses. */
  fill?: PaintRef
  /** What the outline is painted with — the same shapes `fill` takes. */
  stroke?: PaintRef

  /** The line itself: how thick, where it sits, how it ends and turns. */
  strokeWeight?: number
  /** Which side of the path the line sits on. */
  strokeAlign?: 'INSIDE' | 'OUTSIDE' | 'CENTER'
  /** How an open end is finished. */
  strokeCap?: 'NONE' | 'ROUND' | 'SQUARE' | 'ARROW_LINES' | 'ARROW_EQUILATERAL'
  /** How a corner is turned. */
  strokeJoin?: 'MITER' | 'BEVEL' | 'ROUND'
  /** A dash pattern: [dash, gap, …]. `[]` is a solid line. */
  strokeDashes?: number[]
  /** What the stroke is drawn WITH — Figma Draw's brushes and its variable-width stroke. */
  brush?: BrushSpec
  /** Shadows and blurs, in order. `[]` removes them. */
  effects?: EffectSpec[]
  /** Layout grids on a frame. `[]` removes them. */
  grid?: GridSpec[]
  /**
   * Animation styles on this node — Figma's own, or this file's custom ones. `null` or `[]`
   * removes what it has.
   */
  animation?: AnimationSpec | AnimationSpec[] | null
  /** How the layer mixes with what is under it: MULTIPLY, SCREEN, OVERLAY and the rest. */
  blendMode?: string
  /** TEXT only: the characters themselves. */
  text?: string
  /** Pixels. */
  fontSize?: number
  /** Static font name or variable-font family plus OpenType axes. */
  fontName?: FontSpec
  /** Horizontal alignment within the text box. */
  textAlign?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED'
  /** Pixels (`16` or `"16px"`), a percentage of the font size like `"150%"`, or AUTO to follow the font. */
  lineHeight?: number | 'AUTO' | `${number}%` | `${number}px`
  /** Pixels between characters (`1` or `"1px"`), or a percentage like `"5%"`; negative tightens. */
  letterSpacing?: number | `${number}%` | `${number}px`
  /** Whether the box follows the text, and in which direction. */
  autoResize?: 'NONE' | 'WIDTH_AND_HEIGHT' | 'HEIGHT' | 'TRUNCATE'
  /** Where the text sits in a box taller than itself. */
  verticalAlign?: 'TOP' | 'CENTER' | 'BOTTOM'
  /** Capitals, small capitals, or the letters as typed. */
  textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE' | 'SMALL_CAPS' | 'SMALL_CAPS_FORCED'
  /** A line under the words, through them, or neither. */
  textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
  /** Space between paragraphs, in pixels. */
  paragraphSpacing?: number
  /** How far the first line of each paragraph is pushed in. */
  paragraphIndent?: number
  /** Cut the text with an ellipsis when it will not fit. */
  truncate?: boolean
  /** Stop after this many lines. `null` lets it run on. */
  maxLines?: number | null
  /** The whole text as a bulleted (`UNORDERED`) or numbered (`ORDERED`) list, or not (`NONE`). */
  list?: 'ORDERED' | 'UNORDERED' | 'NONE'
  /** How deep in a list the whole text sits — 0 is the outermost level. */
  indent?: number
  /** A link on the whole layer. `null` removes it. */
  link?: string | null
  /** Space between list items. */
  listSpacing?: number
  /** Whether punctuation may hang outside the text box. */
  hangingPunctuation?: boolean
  /** Whether list markers hang outside the text box. */
  hangingList?: boolean
  /** Trim the space a font reserves above and below its letters. */
  leadingTrim?: 'NONE' | 'CAP_HEIGHT'
  /** Whether the layer renames itself when the text changes. */
  autoRename?: boolean
  /** How lines are broken: `AUTO`, `BALANCE` (even lines) or `PRETTY` (no orphans). */
  textWrap?: 'AUTO' | 'BALANCE' | 'PRETTY'
  /** How the stroke's width varies along its length — a named profile, or points of your own. */
  strokeProfile?: 'UNIFORM' | 'WEDGE' | 'TAPER' | 'QUARTER_TAPER' | 'EYE' | 'MIRRORED_TAPER' | Array<{ at: number; width: number }> | null
  /** Movement on a timeline: `[{ field: "opacity", from: 0, at: [{ time: 0, value: 0 }, …] }]`. A `time` of
   * `"playhead"` is wherever the designer has the Motion timeline parked. `field` is a property
   * (`x`, `gap`…), a paint's colour (`fill`, `stroke[1]`) or an effect's setting (`effect.radius`,
   * `effect[1].color`). A shader's setting moves the same way, with `shader: { setting: "scale" }` in place of
   * `field`. `at: null` takes that track off; `[]` or `null` takes them all off. While the timeline plays, a
   * track starts from its first keyframe, not from `from`. */
  keyframes?: KeyframeTrack[] | null
  /** How long this node's timeline runs, in seconds. */
  timeline?: number
  /** INSTANCE only: what the designer changed INSIDE it — `[{ at: "<child id within the instance>", props }]`. */
  overrides?: Array<{ at: string; props: unknown }>
  /** INSTANCE only: component properties by their catalogue names — variants, text, booleans; a text or boolean may be `{ variable }`. */
  properties?: Record<string, string | boolean | { variable: string }>
  /** INSTANCE only: the component to become — an id or a published key. */
  swap?: string
  /** INSTANCE: throw away every override first. SLOT: put back the content the component's slot ships with. */
  reset?: boolean
  /** Prototype links out of this node. An empty array removes the ones it has. */
  links?: FlowLink[]
  /** This plugin's own notes on the node, for finding it again. A null value clears a key. */
  data?: Record<string, string | null>
  /** Variables on the fields that are not paints: sizes, spacing, radii, text, visibility. */
  bind?: Record<string, string | null>
  /** VECTOR only: the shape itself, as SVG path data — separated by SPACES, since Figma's parser
   * refuses commas ("Failed to convert path. Invalid command"). */
  path?: string
  /** Several outlines at once, each with the rule that decides its inside. */
  paths?: Array<{ data: string; windingRule?: 'NONZERO' | 'EVENODD' }>
  /** VECTOR only: the shape as points and the lines between them, which is how a vector is edited. */
  network?: NetworkSpec
  /** Styles the layer follows, by name, id or published key. `null` detaches from one. */
  fillStyle?: string | null
  /** The paint style the outline follows. */
  strokeStyle?: string | null
  /** The text style: family, size, line height and tracking as one named bundle. */
  textStyle?: string | null
  /** The effect style — a named set of shadows and blurs. */
  effectStyle?: string | null
  /** The grid style — a named set of layout grids. */
  gridStyle?: string | null
  /** A frame that scrolls in the prototype, and how many of its children stay put while it does. */
  scroll?: 'NONE' | 'HORIZONTAL' | 'VERTICAL' | 'BOTH'
  /** How many of the frame's first children stay put while the rest scrolls. */
  fixedChildren?: number
  /** TEXT only: styling for parts of the text rather than all of it. */
  runs?: TextRun[]
  /** Where the node should live. On a create this is the parent; on a change it moves it. */
  parent?: string
  /** Where among the parent's children it sits; 0 is first. */
  index?: number
  /** FigJam SHAPE_WITH_TEXT: which shape — SQUARE, DIAMOND, ENG_DATABASE, SPEECH_BUBBLE… */
  shapeType?: (typeof SHAPE_TYPES)[number]
  /** FigJam CODE_BLOCK: the code itself. */
  code?: string
  /** FigJam CODE_BLOCK: which language it is highlighted as — TYPESCRIPT, PYTHON, SQL… */
  codeLanguage?: string
  /** FigJam STICKY: the wide rectangle rather than the square. */
  wide?: boolean
  /** FigJam STICKY: whether the author's name shows on it. */
  authorVisible?: boolean
  /** FigJam CONNECTOR: what it joins — `{ start, end, line, startCap, endCap }`; an end is a node id, `{ node, magnet }`, `{ node, at: [x, y] }` or a canvas point `[x, y]`. */
  connector?: ConnectorSpec
  /** FigJam TABLE: `{ rows, columns, cells, columnWidths, rowHeights }` — `null` in cells leaves one alone. */
  table?: TableSpec
  /** Slides SLIDE: left out of the presentation, still in the deck. */
  skipped?: boolean
  /** Slides SLIDE: how it arrives — a style word, or `{ style, duration, curve, after }`. */
  transition?: TransitionSpec
  /** FigJam: the node this one is stuck to (a sticky on a frame, a stamp on a sticky); `null` peels it off. */
  stuckTo?: string | null
  /** Buzz: what the asset is for — INSTA_STORY, YOUTUBE_THUMBNAIL, CUSTOM… */
  assetType?: (typeof BUZZ_ASSET_TYPES)[number]
  /** Whether this layer masks the layers above it in the same parent. */
  isMask?: boolean
  /** How a mask cuts: by `ALPHA`, by the `VECTOR` outline alone, or by `LUMINANCE`. */
  maskType?: 'ALPHA' | 'VECTOR' | 'LUMINANCE'
  /** Squircle corners, 0 to 1: 0 is a plain arc, 0.6 is what iOS draws. */
  cornerSmoothing?: number
  /** How far a sharp MITER join may reach before Figma bevels it, as a ratio of the stroke weight. */
  strokeMiterLimit?: number
  /** POLYGON and STAR only: how many corners, 3 or more. */
  pointCount?: number
  /** STAR only: how deep the points cut in, 0 to 1. */
  innerRadius?: number
  /** ELLIPSE only: part of a circle in degrees — `{ start: 0, end: 270 }` — and a hole, 0 to 1, for a ring. */
  arc?: { start?: number; end?: number; inner?: number }
  /** BOOLEAN_OPERATION only: how its children combine. */
  booleanOperation?: 'UNION' | 'INTERSECT' | 'SUBTRACT' | 'EXCLUDE'
  /** The whole 2×3 matrix, `[[a, b, x], [c, d, y]]` — what a flip or a skew is, which `rotation` cannot say. */
  transform?: [[number, number, number], [number, number, number]]
  /** Mirror the layer across its own centre, where it stands. */
  flip?: 'HORIZONTAL' | 'VERTICAL'
  /** Scale the layer AND what it is drawn with — strokes, radii, text, effects — the way the K tool does. */
  scale?: number
  /** Keep the width-to-height ratio when the layer is resized by hand. */
  aspectLock?: boolean
  /** Export presets on the layer — `[{ format: "PNG", scale: 2, suffix: "@2x" }, "SVG"]`. `[]` removes them. */
  exports?: Array<string | ExportSpec>
  /** Dev Mode status: `READY_FOR_DEV` or `COMPLETED`, or `{ type, description }`. `null` clears it. */
  devStatus?: 'READY_FOR_DEV' | 'COMPLETED' | { type: 'READY_FOR_DEV' | 'COMPLETED'; description?: string } | null
  /** SECTION only: hide what is inside it on the canvas. */
  contentsHidden?: boolean
  /** Whether the layer is opened out in the layers panel. */
  expanded?: boolean
  /** Which mode of a variable collection this layer is drawn in — `{ "Business": "Dark" }`. `null` inherits again. */
  modes?: Record<string, string | null>
  /** Ruler guides on a frame: `[{ axis: "X", offset: 24 }]`. `[]` removes them. */
  guides?: Array<{ axis: 'X' | 'Y'; offset: number }>
  /** COMPONENT and COMPONENT_SET only: what it is for, as the panel shows it. Markdown is kept. */
  description?: string
  /** COMPONENT and COMPONENT_SET only: links to its documentation. */
  documentation?: string[]
  /** A nested INSTANCE inside a component: offer its properties on every instance of the outer one. */
  exposed?: boolean
  /** VECTOR only: how a curve's two handles move together — `NONE`, `ANGLE` or `ANGLE_AND_LENGTH`. */
  handleMirroring?: 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'
  /** What other plugins keep on the layer, by their namespace — `{ "tokens": { "ref": "x" } }`. A null value clears a key. */
  sharedData?: Record<string, Record<string, string | null>>
  /** Words changed where they stand — `[{ match: "Sign in", with: "Log in" }]` or `{ from, to, with }` —
   * so the new words keep the style of the ones they replace, where `text` restyles the whole layer. */
  replace?: Array<{ match?: string; from?: number; to?: number; with: string }>
  /** INSTANCE only: the scale the instance is drawn at against its component, as the K tool leaves it. */
  scaleFactor?: number
  /** Dev Mode notes, the whole list — `[{ label, properties?, category? }]` as a read gives them; `[]` removes them. */
  annotations?: Array<{ label?: string; properties?: string[]; category?: string }>
  /** Dev Mode links to code, the whole list — `[{ url, name? }]`; links not named are removed. */
  devLinks?: Array<{ url: string; name?: string }>
  /** Relaunch buttons Figma shows on the layer, by manifest command — `{ "reexport": "Re-export this frame" }`. `{}` clears them. */
  relaunch?: Record<string, string>
}

/** One export preset, as the layer's Export panel holds it. */
export interface ExportSpec {
  format: 'PNG' | 'JPG' | 'SVG' | 'PDF'
  /** Density, for PNG and JPG: `2` is @2x. Or a target `width` or `height` in pixels instead. */
  scale?: number
  width?: number
  height?: number
  suffix?: string
  contentsOnly?: boolean
  useAbsoluteBounds?: boolean
  colorProfile?: 'DOCUMENT' | 'SRGB' | 'DISPLAY_P3_V4'
  /** SVG only: text as outlines, layer names as ids, strokes simplified. */
  svgOutlineText?: boolean
  svgIdAttribute?: boolean
  svgSimplifyStroke?: boolean
}

export type ConstraintKind = 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE'

/** The writable half of a `FIXED_ORDER` 3D transform; see `NodeProps.transform3d`. */
export interface Transform3dProps {
  translateZ?: number
  rotateX?: number
  rotateY?: number
  rotateZ?: number
  backfaceVisible?: boolean
  visible?: boolean
}

/** See `NodeProps.scene3d`. */
export interface Scene3dProps {
  perspective?: number
  preserve3d?: boolean
  visible?: boolean
}

/**
 * One styled stretch inside a text layer.
 *
 * Figma addresses these by character index, which is no way to say "make the price bold" — the
 * index moves the moment anybody edits the sentence. So a run may name its `match` instead, and
 * every occurrence of it is styled. Naming a match that is not there is an error, not a quiet
 * no-op: a caller who thinks they emboldened a word deserves to hear that they did not.
 */
/**
 * One property moving over time.
 *
 * Figma calls it a manual keyframe track and addresses it by a name of its own — `TRANSLATION_X`,
 * `STACK_SPACING` — while everything else in this vocabulary is spelled the way the property is:
 * `x`, `gap`. The words here are ours, and the map to Figma's is one place, below.
 */
/** One planned track on a shader setting; `track` is absent when the track is being removed. */
export interface ShaderTrackPlan {
  collection: 'fills' | 'strokes' | 'effects'
  /** The shader's place in the stack; absent means the first shader found there. */
  index?: number
  /** The setting by the author's name, or by its property-definition id. */
  setting: string
  track?: unknown
}

export interface KeyframeTrack {
  /** What moves: opacity, x, y, rotation, scale, width, height, cornerRadius, gap, padding… — or
   * `fill`, `stroke[n]`, `effect[n].radius|x|y|spread|color|opacity|…` for a paint or an effect.
   * Left out when `shader` names a shader setting instead. */
  field?: string
  /**
   * A setting of a shader on this layer, instead of `field`: `{ setting: "scale" }` — by the
   * author's name or by id. `in` is `fill` (the default), `stroke` or `effect`; `index` is the
   * shader's place in that stack, and without it the first shader there is meant. A value is a
   * number, `{ x, y }`, `true`/`false`, or a colour as `"#RRGGBB"`.
   */
  shader?: { setting: string; in?: 'fill' | 'stroke' | 'effect'; index?: number }
  /** The value before the first keyframe. Without it the node's own value stands. */
  from?: number | { x: number; y: number } | string
  /** The keyframes themselves, in seconds along the timeline. `null` takes the track off. */
  at: null | Array<{
    time: number
    /** A number, `{ x, y }` for `move`/`scale`, or a colour for `fill`, `stroke` and `*.color`. */
    value: number | { x: number; y: number } | string
    /** `EASE_OUT`, `GENTLE`, `LINEAR`… the same words a prototype link takes. */
    easing?: string
    /** A curve of your own: [x1, y1, x2, y2]. */
    bezier?: [number, number, number, number]
  }>
}

export interface TextRun {
  from?: number
  to?: number
  /** Every occurrence of this text. Either this, or from/to. */
  match?: string
  fontName?: FontSpec
  fontSize?: number
  fill?: PaintRef
  textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
  textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE'
  textWrap?: 'AUTO' | 'BALANCE' | 'PRETTY'
  letterSpacing?: number | `${number}%`
  lineHeight?: number | 'AUTO' | `${number}%`
  /** A URL, or null to remove the link. */
  link?: string | null
  /** A text style by name or id — a heading level inside a paragraph. Applied before the other
   * fields, so anything else the run says overrides the style the way it does in the panel. */
  textStyle?: string
  /** A paint style by name or id for these characters. */
  fillStyle?: string
  /** These paragraphs as a bulleted (`UNORDERED`) or numbered (`ORDERED`) list, or not (`NONE`). */
  list?: 'ORDERED' | 'UNORDERED' | 'NONE'
  /** How deep in the list these paragraphs sit — 0 is the outermost level. */
  indent?: number
  /** Space between list items, in pixels. */
  listSpacing?: number
  /** Space after each of these paragraphs, in pixels. */
  paragraphSpacing?: number
  /** First-line indent of these paragraphs, in pixels. */
  paragraphIndent?: number
  /** How these characters' underline or strikethrough is drawn — the same object as on the node. */
  decoration?: DecorationSpec
  /** Variables on just these characters — `{ fontSize: "type/size/l" }`; `null` unbinds. */
  bind?: Record<string, string | null>
}

/**
 * One prototype connection, in the words a person would use.
 *
 * Figma's own shape is a `Reaction` holding a `Trigger` and a list of `Action`s, with the
 * transition spelled out as a type, a direction, an easing and a duration — five nested objects
 * to say "push left". A caller building a flow says `{ on: 'click', to: '<screen>', animation:
 * 'PUSH_LEFT' }` and the plan expands it.
 */
export interface FlowLink {
  /** Default `click`. */
  on?: 'click' | 'hover' | 'press' | 'drag' | 'timeout'
  /** Seconds to wait — only for `timeout`. */
  after?: number
  /** A node id, or `back` / `close`. */
  to: string
  /** Default `NAVIGATE`. */
  as?: 'NAVIGATE' | 'SWAP' | 'OVERLAY' | 'SCROLL_TO' | 'CHANGE_TO'
  /** `INSTANT`, `DISSOLVE`, `SMART_ANIMATE`, or a direction: `PUSH_LEFT`, `MOVE_IN_TOP`, … */
  animation?: string
  /** Seconds. Default 0.3. */
  duration?: number
  /** A curve or a spring preset. Default `EASE_OUT`. */
  easing?: string
  /** A curve of your own: [x1, y1, x2, y2]. */
  bezier?: [number, number, number, number]
  /** A spring of your own. */
  spring?: { mass: number; stiffness: number; damping: number; initialVelocity?: number }
  /** Directional transitions: carry matching layers across, rather than sliding the whole frame. */
  matchLayers?: boolean
  /** Seconds to wait before a mouse trigger fires. */
  delay?: number
  /** Key codes, for `keyDown`. */
  keys?: number[]
  /** Ask a question of the state, and do different things by the answer. */
  if?: FlowCondition
  then?: FlowLink
  else?: FlowLink
  /** Set a variable when this fires: the state half of a prototype. */
  set?: { variable: string; value: string | number | boolean | { variable: string } }
  /** Switch a collection to another mode — how a theme toggle is built. */
  mode?: { collection: string; mode: string }
  /** Open a link. */
  url?: string
  newTab?: boolean
  /** Arrive fresh rather than where the destination was left. */
  resetScroll?: boolean
  resetVideo?: boolean
  resetInteractive?: boolean
}

/* ---------------------------------------------------------------------- plan */

export type PropStep =
  | { step: 'assign'; property: string; value: string | number | boolean | null | Readonly<Record<string, unknown>> | readonly unknown[] }
  | { step: 'space3d'; property: Space3dProperty; value: Space3dValue }
  | { step: 'font'; font: FontSpec }
  | { step: 'text'; characters: string }
  | { step: 'layout'; layout: LayoutProps }
  | { step: 'resize'; width?: number; height?: number }
  | { step: 'radius'; corners: { topLeft?: number; topRight?: number; bottomRight?: number; bottomLeft?: number } }
  | { step: 'paint'; property: 'fills' | 'strokes'; ref: PaintRef }
  | { step: 'constraints'; horizontal?: ConstraintKind; vertical?: ConstraintKind }
  | { step: 'reparent'; parent: string; index?: number }
  | { step: 'lineHeight'; value: number | 'AUTO'; unit?: 'PIXELS' | 'PERCENT' }
  | { step: 'letterSpacing'; value: number; unit: 'PIXELS' | 'PERCENT' }
  | {
      step: 'effects'
      effects: Effect[]
      summary: string
      /** Variables to bind afterwards: which effect, which field, which variable. */
      bind: Array<{ index: number; field: string; variable: string }>
    }
  | {
      step: 'grid'
      grids: LayoutGrid[]
      summary: string
      /** Token-driven numbers, bound on the grid itself — the node's bindings never hold them. */
      bind?: Array<{ index: number; field: GridTokenField; variable: string }>
    }
  | {
      step: 'animation'
      styles: Array<{ style: string; duration?: number; offset?: number; props: Record<string, unknown> }>
      summary: string
    }
  | { step: 'dashes'; dashes: number[] }
  | { step: 'brush'; brush: ComplexStrokeProperties; loads: 'STRETCH' | 'SCATTER' | null; summary: string }
  | { step: 'bound'; property: string; value: number | null }
  | { step: 'runs'; runs: TextRun[] }
  | { step: 'textRange'; field: 'list' | 'indent'; value: string | number }
  | { step: 'flip'; axis: 'HORIZONTAL' | 'VERTICAL' }
  | { step: 'rescale'; factor: number }
  | { step: 'aspect'; locked: boolean }
  | { step: 'modes'; modes: Record<string, string | null> }
  | { step: 'sharedData'; data: Record<string, Record<string, string | null>> }
  | { step: 'relaunch'; data: Record<string, string> }
  | { step: 'replace'; edits: Array<{ match?: string; from?: number; to?: number; with: string }> }
  | { step: 'annotations'; notes: Array<{ label?: string; properties?: string[]; category?: string }> }
  | { step: 'devLinks'; links: Array<{ url: string; name?: string }> }
  | { step: 'link'; url: string | null }
  | { step: 'sizing'; horizontal?: SizingMode; vertical?: SizingMode }
  | { step: 'bind'; bindings: Array<{ field: string; variable: string | null; wants: string }> }
  | { step: 'style'; kind: 'paint' | 'text' | 'effect' | 'grid'; slot: string; ref: string | null }
  | { step: 'paths'; paths: Array<{ data: string; windingRule: 'NONZERO' | 'EVENODD' }> }
  | { step: 'network'; network: VectorNetwork; summary: string }
  | { step: 'reset' }
  | { step: 'swap'; component: string }
  | { step: 'properties'; properties: Record<string, string | boolean | { variable: string }> }
  | { step: 'overrides'; overrides: Array<{ at: string; steps: PropStep[] }> }
  | { step: 'strokeProfile'; profile: unknown }
  | {
      step: 'keyframes'
      tracks: Array<{ name: string; field: unknown; track: unknown | null }>
      clear?: boolean
      /** Tracks on a shader's settings — addressed by stack, place and setting, resolved on the node. */
      shaderTracks?: ShaderTrackPlan[]
    }
  | { step: 'timeline'; seconds: number }
  | { step: 'gridCell'; row: number; column: number }
  | { step: 'textStart'; segment: number; position: number }
  | { step: 'decoration'; values: DecorationValues }
  | { step: 'connector'; values: ConnectorValues }
  | { step: 'table'; table: TableSpec }
  | { step: 'transition'; transition: SlideTransitionValue }
  | { step: 'assetType'; assetType: string }
  | { step: 'stuckTo'; target: string | null }
  | { step: 'repeat'; modifiers: RepeatModifierInput | RepeatModifierInput[] }
  | { step: 'links'; links: PlannedLink[]; destinations: string[] }
  | { step: 'data'; data: Record<string, string | null> }

export interface PropPlan {
  steps: PropStep[]
  problems: string[]
}

const BLEND_FREE_ENUMS: Readonly<Record<string, readonly string[]>> = {
  textAlign: ['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED'],
  verticalAlign: ['TOP', 'CENTER', 'BOTTOM'],
  autoResize: ['NONE', 'WIDTH_AND_HEIGHT', 'HEIGHT', 'TRUNCATE'],
  textWrap: ['AUTO', 'BALANCE', 'PRETTY'],
  textCase: ['ORIGINAL', 'UPPER', 'LOWER', 'TITLE', 'SMALL_CAPS', 'SMALL_CAPS_FORCED'],
  textDecoration: ['NONE', 'UNDERLINE', 'STRIKETHROUGH'],
  leadingTrim: ['NONE', 'CAP_HEIGHT'],
}

/** The vocabulary's words for text, against the names Figma gives the same properties. */
const FIGMA_TEXT_NAMES: Readonly<Record<string, string>> = {
  textAlign: 'textAlignHorizontal',
  verticalAlign: 'textAlignVertical',
  autoResize: 'textAutoResize',
  textWrap: 'textWrapStyle',
  textCase: 'textCase',
  textDecoration: 'textDecoration',
  leadingTrim: 'leadingTrim',
}

/** An OpenType axis tag is four printable ASCII characters — `wght`, `slnt`, `opsz`. */
const AXIS_TAG = /^[\x20-\x7E]{4}$/
const FONT_KEYS = ['family', 'style', 'variationSettings']

/**
 * One font, checked the same way wherever it is written — on the layer, on a run, or into a
 * text style.
 *
 * `style` may be absent: Figma then resolves the named instance closest to `variationSettings`,
 * which is how a variable font is addressed when no named face sits where the design does. The
 * axes are checked here rather than left to apply time, because Figma throws on a tag the family
 * does not define, and a refusal naming the tag beats one naming the throw.
 */
export function planFont(value: unknown, where: string, fail: (message: string) => void): FontSpec | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('family' in value)) {
    fail(`${where} must be { family, style?, variationSettings? }`)
    return null
  }
  const family = value.family
  if (typeof family !== 'string') {
    fail(`${where}.family must be a string`)
    return null
  }
  for (const key of Object.keys(value)) {
    if (!FONT_KEYS.includes(key)) {
      fail(`${where}: unknown key "${key}" — accepted: ${FONT_KEYS.join(', ')}`)
      return null
    }
  }
  const font: FontSpec = { family }
  if ('style' in value && value.style !== undefined) {
    if (typeof value.style !== 'string') {
      fail(`${where}.style must be a string, or left out to let the axes name the face`)
      return null
    }
    font.style = value.style
  }
  if ('variationSettings' in value && value.variationSettings !== undefined) {
    const axes = value.variationSettings
    if (typeof axes !== 'object' || axes === null || Array.isArray(axes)) {
      fail(`${where}.variationSettings must be axis values by tag, like { wght: 550 }`)
      return null
    }
    const settings: Record<string, number> = {}
    for (const [tag, amount] of Object.entries(axes)) {
      if (!AXIS_TAG.test(tag)) {
        fail(`${where}.variationSettings: "${tag}" is not a four-letter axis tag like wght or slnt`)
        return null
      }
      if (typeof amount !== 'number' || !Number.isFinite(amount)) {
        fail(`${where}.variationSettings.${tag} must be a number`)
        return null
      }
      settings[tag] = amount
    }
    font.variationSettings = settings
  }
  return font
}

const LAYOUT_MODES = ['NONE', 'HORIZONTAL', 'VERTICAL', 'GRID']

const LAYOUT_KEYS = [
  'mode',
  'gap',
  'wrapGap',
  'padding',
  'primaryAxis',
  'counterAxis',
  'wrap',
  'sizing',
  'reverseZ',
  'strokesInLayout',
  'rows',
  'columns',
  'autoTracks',
  'rowGap',
  'columnGap',
  'rowSizes',
  'columnSizes',
  'positioning',
  'moveRows',
  'moveColumns',
  'alignContent',
]

/**
 * `"1fr"`, `"hug"` or a pixel count, into what Figma stores. Null when it is none of those.
 *
 * The object form `{ type, value }` is taken too, because that is the API's own spelling and a
 * caller who copied it out of the docs should not be told it is wrong.
 */
export function parseGridTrack(raw: unknown): { type: 'FIXED' | 'FLEX' | 'HUG'; value?: number } | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? { type: 'FIXED', value: raw } : null
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase()
    if (text === 'hug' || text === 'auto') return { type: 'HUG' }
    const fr = /^(\d+(?:\.\d+)?)fr$/.exec(text)
    if (fr) return Number(fr[1]) > 0 ? { type: 'FLEX', value: Number(fr[1]) } : null
    const px = /^(\d+(?:\.\d+)?)(px)?$/.exec(text)
    if (px) return { type: 'FIXED', value: Number(px[1]) }
    return null
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const { type, value } = raw as { type?: unknown; value?: unknown }
    if (type === 'HUG') return { type: 'HUG' }
    if ((type === 'FIXED' || type === 'FLEX') && (value === undefined || typeof value === 'number')) {
      if (type === 'FIXED' && typeof value !== 'number') return null
      return value === undefined ? { type } : { type, value }
    }
  }
  return null
}

/** The other way: what a read prints for a track, in the words `parseGridTrack` takes back. */
export function formatGridTrack(track: { type: string; value?: number }): GridTrack {
  if (track.type === 'HUG') return 'hug'
  if (track.type === 'FLEX') return `${track.value ?? 1}fr`
  return Math.round((track.value ?? 0) * 100) / 100
}
const PRIMARY_AXIS = ['MIN', 'CENTER', 'MAX', 'SPACE_BETWEEN', 'SPACE_AROUND', 'SPACE_EVENLY']
const COUNTER_AXIS = ['MIN', 'CENTER', 'MAX', 'BASELINE']
const SIZING = ['FIXED', 'HUG', 'FILL']
const CONSTRAINTS = ['MIN', 'CENTER', 'MAX', 'STRETCH', 'SCALE']
const STROKE_ALIGN = ['INSIDE', 'OUTSIDE', 'CENTER']
const STROKE_CAP = ['NONE', 'ROUND', 'SQUARE', 'ARROW_LINES', 'ARROW_EQUILATERAL']
const STROKE_JOIN = ['MITER', 'BEVEL', 'ROUND']
const SCALE_MODES = ['FILL', 'FIT', 'CROP', 'TILE']
const GRADIENTS = ['LINEAR', 'RADIAL', 'ANGULAR', 'DIAMOND']

/** Top to bottom, because that is what Figma gives a designer who clicks "Linear". */
const DEFAULT_GRADIENT_ANGLE = 90
const BLEND_MODES = [
  'PASS_THROUGH',
  'NORMAL',
  'DARKEN',
  'MULTIPLY',
  'LINEAR_BURN',
  'COLOR_BURN',
  'LIGHTEN',
  'SCREEN',
  'LINEAR_DODGE',
  'COLOR_DODGE',
  'OVERLAY',
  'SOFT_LIGHT',
  'HARD_LIGHT',
  'DIFFERENCE',
  'EXCLUSION',
  'HUE',
  'SATURATION',
  'COLOR',
  'LUMINOSITY',
]

/**
 * The order the plan comes out in.
 *
 * Not alphabetical and not the caller's: auto-layout first, because sizing and padding mean
 * nothing without a mode; then geometry, which a layout may override; then paints; then text,
 * whose font has to be loaded before characters can be written; placement last, so a node is
 * fully formed before it is put anywhere anyone can see it.
 */
const ORDER = [
  'name',
  // What the instance *is*, before anything about how it looks: a swap brings the new
  // component's own size and paints with it, and a variant is a different node underneath.
  'reset',
  'swap',
  'properties',
  // After the properties: a variant swap replaces the children an override addresses, so the
  // override has to be the last word.
  'overrides',
  'visible',
  'locked',
  'expanded',
  'clipsContent',
  'isMask',
  'maskType',
  'contentsHidden',
  'layout',
  // Validated in the loop, applied after it: the two sizing steps are computed from the layout and
  // this together, and they land either side of the resize.
  'sizing',
  'constraints',
  // Before the geometry: an absolutely-positioned child is the only kind whose x and y mean
  // anything inside an auto-layout parent.
  'absolute',
  // Before the size. Buzz snaps an asset to its format's preset (FACEBOOK_POST is 1200×630,
  // TWITTER_POST 1200×675…) and a plain resize afterwards keeps the format (both seen live). Set
  // after the size, the preset overwrote the size the caller asked for and stretched the layers.
  'assetType',
  'width',
  'height',
  // After the size it multiplies, and before anything that reads the size it produces.
  'scale',
  'scaleFactor',
  'aspectLock',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  'gridSpan',
  'gridAlign',
  'gridCell',
  'textStart',
  'repeat',
  'decoration',
  // The kind of shape before its size and its text: a new shape type brings its own proportions.
  'shapeType',
  'wide',
  'authorVisible',
  'codeLanguage',
  'code',
  'connector',
  'table',
  'skipped',
  'transition',
  'stuckTo',
  'x',
  'y',
  'rotation',
  // After x, y and rotation, which it contains — the matrix is the last word on where the layer
  // stands — and the flip after it, since a flip is taken across wherever the layer ended up.
  'transform',
  'flip',
  // 3D (beta): the origin before the transform it turns about, the scene on the container.
  'transformOrigin',
  'transform3d',
  'scene3d',
  'opacity',
  'cornerRadius',
  'cornerSmoothing',
  'pointCount',
  'innerRadius',
  'arc',
  'booleanOperation',
  // Before the paints: the shape decides what there is to fill.
  'path',
  'paths',
  'network',
  'handleMirroring',
  // Before the paints and the type: following a style sets the whole bundle, and a colour named
  // in the same breath is meant to override it, not to be overwritten by it.
  'fillStyle',
  'strokeStyle',
  'textStyle',
  'effectStyle',
  'gridStyle',
  'fill',
  'stroke',
  'strokeWeight',
  'strokeAlign',
  'strokeCap',
  'strokeJoin',
  'strokeMiterLimit',
  'strokeDashes',
  'strokeProfile',
  'brush',
  'effects',
  'grid',
  'animation',
  // After the properties they move: a track on `width` means nothing until the width is set.
  'timeline',
  'keyframes',
  'blendMode',
  'fontName',
  'fontSize',
  'lineHeight',
  'letterSpacing',
  'textAlign',
  'verticalAlign',
  'textWrap',
  'textCase',
  'textDecoration',
  'paragraphSpacing',
  'paragraphIndent',
  'link',
  'listSpacing',
  'hangingPunctuation',
  'hangingList',
  'leadingTrim',
  'autoRename',
  'text',
  // After the characters and before the resize, which is the only place it can go. Set before
  // the text, `NONE` freezes a box that is still empty — nought pixels wide — and the resize
  // then had nothing to hold on to; set after the resize, it undoes it.
  'autoResize',
  // After the characters too, and after autoResize: writing text puts truncation back to
  // DISABLED and the line cap back to one, so a truncation set earlier was reported as applied
  // and was gone by the time anyone looked.
  'truncate',
  'maxLines',
  // After the whole text and before the runs, which may style the words it puts in.
  'replace',
  // After the characters: a list is a range of them, and there is no range in an empty box. Before
  // the runs, which may make one paragraph of the list something else.
  'list',
  'indent',
  'runs',
  'bind',
  'scroll',
  'fixedChildren',
  'links',
  'data',
  'sharedData',
  'relaunch',
  'modes',
  'exports',
  'devStatus',
  'annotations',
  'devLinks',
  'guides',
  'description',
  'documentation',
  'exposed',
  'parent',
  'index',
] as const

const KNOWN = new Set<string>(ORDER)

/**
 * The Plugin API's names for things this vocabulary calls something else.
 *
 * A caller who knows Figma reaches for `characters`, not `text` — and the refusal used to answer
 * with all eighty accepted names, once per row, so fifty rows of `characters` came back as a wall
 * the caller had to read to find the one word it needed. The rule stays: an unknown property is
 * still refused, it is only told which name it meant.
 */
const FIGMA_NAMES: Record<string, string> = {
  characters: 'text',
  fills: 'fill',
  strokes: 'stroke',
  fillStyleId: 'fillStyle',
  strokeStyleId: 'strokeStyle',
  textStyleId: 'textStyle',
  effectStyleId: 'effectStyle',
  gridStyleId: 'gridStyle',
  layoutGrids: 'grid',
  layoutMode: 'layout.mode',
  itemSpacing: 'layout.gap',
  primaryAxisAlignItems: 'layout.primaryAxis',
  counterAxisAlignItems: 'layout.counterAxis',
  paddingLeft: 'layout.padding',
  paddingRight: 'layout.padding',
  paddingTop: 'layout.padding',
  paddingBottom: 'layout.padding',
  layoutSizingHorizontal: 'sizing.horizontal',
  layoutSizingVertical: 'sizing.vertical',
  layoutPositioning: 'absolute',
  textAlignHorizontal: 'textAlign',
  textAlignVertical: 'verticalAlign',
  textAutoResize: 'autoResize',
  textTruncation: 'truncate',
  componentProperties: 'properties',
  hyperlink: 'link',
  reactions: 'links',
  boundVariables: 'bind',
  parentId: 'parent',
  isWideWidth: 'wide',
  isSkippedSlide: 'skipped',
  connectorStart: 'connector.start',
  connectorEnd: 'connector.end',
  connectorLineType: 'connector.line',
  listOptions: 'list',
  indentation: 'indent',
  arcData: 'arc',
  relativeTransform: 'transform',
  exportSettings: 'exports',
  constrainProportions: 'aspectLock',
  sectionContentsHidden: 'contentsHidden',
  isExposedInstance: 'exposed',
  explicitVariableModes: 'modes',
  documentationLinks: 'documentation',
  descriptionMarkdown: 'description',
  gridChildHorizontalAlign: 'gridAlign.horizontal',
  gridChildVerticalAlign: 'gridAlign.vertical',
  gridColumnSizes: 'layout.columnSizes',
  gridRowSizes: 'layout.rowSizes',
  gridItemsPositioning: 'layout.positioning',
  gridRowAnchorIndex: 'gridCell',
  gridColumnAnchorIndex: 'gridCell',
  counterAxisAlignContent: 'layout.alignContent',
  horizontalPadding: 'layout.padding',
  verticalPadding: 'layout.padding',
  primaryAxisSizingMode: 'sizing',
  counterAxisSizingMode: 'sizing',
  layoutGrow: 'sizing',
  layoutAlign: 'sizing',
  mainComponent: 'swap',
  backgrounds: 'fill',
}

/** What to tell a caller about a key we do not know: the one it meant, or what there is. */
function unknownProperty(where: string, key: string): string {
  const meant = FIGMA_NAMES[key] ?? [...KNOWN].find((known) => known.toLowerCase() === key.toLowerCase())
  if (meant !== undefined) return `${where}: unknown property "${key}" — here it is "${meant}"`
  return `${where}: unknown property "${key}" — accepted: ${[...KNOWN].join(', ')}`
}

/**
 * Steps that cannot be applied until the node has its children.
 *
 * A node is created detached and filled in before anything is appended to it — which is right for
 * almost everything, and wrong for the handful of properties that describe the children. Figma
 * refuses `numberOfFixedChildren = 1` on a frame with none, so that step waits.
 */
export function dependsOnChildren(step: PropStep): boolean {
  return step.step === 'assign' && step.property === 'numberOfFixedChildren'
}

/** The properties that only mean anything once the node is inside its parent. */
const PLACED = [
  'layoutPositioning',
  'x',
  'y',
  'relativeTransform',
  // Exposing is about the component the instance is nested IN, which it is not until placed.
  'isExposedInstance',
  'gridRowSpan',
  'gridColumnSpan',
  'gridChildVerticalAlign',
  'gridChildHorizontalAlign',
]

/**
 * Steps that cannot be applied while the node is still detached.
 *
 * A node is created on its own and filled in before it is appended, which is right for almost
 * everything and wrong for the handful of properties that describe the node's place in a layout:
 * FILL is meaningless without a parent to fill, `layoutPositioning: ABSOLUTE` has nothing to step
 * out of, x and y of an absolute child are overwritten the moment the layout takes hold, and a
 * resize is undone by whatever sizing mode the parent hands the new child. Each was applied,
 * reported as applied, and then quietly lost.
 */
/**
 * A step that will put the node somewhere else.
 *
 * `index` alone is not one: it plans a reparent with an empty parent, which means "stay where you
 * are, move to this position". Reading every reparent as a move made a create that named a parent
 * and an index build the node on the page instead — and the FILL that followed then failed with
 * "FILL can only be set on children of auto-layout frames", which is true and blames the wrong
 * thing.
 */
export function movesToAnotherParent(step: PropStep): boolean {
  return step.step === 'reparent' && step.parent !== ''
}

export function dependsOnPlacement(step: PropStep): boolean {
  // A plain frame can take min/max bounds only after it belongs to auto layout.
  if (step.step === 'sizing' || step.step === 'resize' || step.step === 'bound') return true
  // A move WITHIN the current parent has to wait until the node is in that parent. Run early, it
  // reordered the page the node had not left yet, and the placement that followed appended it
  // last — so `index: 0` was applied, reported, and had no effect anyone could see.
  if (step.step === 'reparent' && step.parent === '') return true
  // A node has no timeline of its own until it is inside the frame that owns one: set on the page
  // where `figma.create*` leaves it, the step answered "only a top-level frame has one" about a
  // node that was about to be inside exactly that.
  if (step.step === 'timeline') return true
  // A cell is a place in the parent's grid; a detached node has no grid to be placed in.
  if (step.step === 'gridCell') return true
  // A flip is taken across where the node stands, and a detached node is not standing there yet.
  if (step.step === 'flip') return true
  return step.step === 'assign' && PLACED.includes(step.property)
}

export function planProps(raw: unknown, where = 'props'): PropPlan {
  const problems: string[] = []
  const steps: PropStep[] = []
  // The layout as the caller wrote it, kept whether or not it becomes a step of its own.
  let asked: LayoutProps | null = null
  if (raw === undefined || raw === null) return { steps, problems }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { steps, problems: [`${where} must be an object of properties`] }
  }

  const props = raw as Record<string, unknown>
  for (const key of Object.keys(props)) {
    if (!KNOWN.has(key)) {
      problems.push(unknownProperty(where, key))
    }
  }

  const fail = (message: string) => problems.push(`${where}.${message}`)
  const number = (key: string, min?: number, max?: number): number | null => {
    const value = props[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail(`${key} must be a number`)
      return null
    }
    if (min !== undefined && value < min) {
      fail(`${key} must be >= ${min}`)
      return null
    }
    if (max !== undefined && value > max) {
      fail(`${key} must be <= ${max}`)
      return null
    }
    return value
  }

  let labelLast: PropStep | null = null
  for (const key of ORDER) {
    if (!(key in props)) continue
    switch (key) {
      case 'name': {
        if (typeof props.name !== 'string' || props.name.trim() === '') fail('name must be a non-empty string')
        else steps.push({ step: 'assign', property: 'name', value: props.name })
        break
      }
      case 'visible':
      case 'locked':
      case 'clipsContent': {
        if (typeof props[key] !== 'boolean') fail(`${key} must be a boolean`)
        else steps.push({ step: 'assign', property: key, value: props[key] as boolean })
        break
      }
      case 'opacity': {
        const value = number('opacity', 0, 1)
        if (value !== null) steps.push({ step: 'assign', property: 'opacity', value })
        break
      }
      case 'rotation': {
        const value = number('rotation', -180, 180)
        if (value !== null) steps.push({ step: 'assign', property: 'rotation', value })
        break
      }
      case 'transform3d':
      case 'transformOrigin':
      case 'scene3d': {
        const value = plan3d(key, props[key], where, problems)
        if (value) steps.push({ step: 'space3d', property: key, value })
        break
      }
      case 'x':
      case 'y': {
        const value = number(key)
        if (value !== null) steps.push({ step: 'assign', property: key, value })
        break
      }
      case 'width':
      case 'height': {
        // Both go through one resize: setting width alone on a node whose height is untouched is
        // still a resize call, and two of them would fight.
        if (steps.some((step) => step.step === 'resize')) break
        // Absent reads as undefined and rejected reads as null, and neither belongs in the step
        // — a plan carrying `width: undefined` is a plan that lies about what it was told.
        const width = 'width' in props ? number('width', 0.01) : undefined
        const height = 'height' in props ? number('height', 0.01) : undefined
        const wanted = {
          ...(typeof width === 'number' ? { width } : {}),
          ...(typeof height === 'number' ? { height } : {}),
        }
        if (Object.keys(wanted).length > 0) steps.push({ step: 'resize', ...wanted })
        break
      }
      case 'absolute': {
        if (typeof props.absolute !== 'boolean') fail('absolute must be true or false')
        else steps.push({ step: 'assign', property: 'layoutPositioning', value: props.absolute ? 'ABSOLUTE' : 'AUTO' })
        break
      }
      case 'minWidth':
      case 'maxWidth':
      case 'minHeight':
      case 'maxHeight': {
        // `null` is how a bound is removed, and Figma stores exactly that — so it travels as a
        // value rather than as an absence.
        if (props[key] === null) steps.push({ step: 'bound', property: key, value: null })
        else {
          const size = number(key, 0)
          if (size !== null) steps.push({ step: 'bound', property: key, value: size })
        }
        break
      }
      case 'gridSpan': {
        const value = props.gridSpan
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          fail('gridSpan must be { rows, columns }')
          break
        }
        const span = value as { rows?: unknown; columns?: unknown }
        if (span.rows === undefined && span.columns === undefined) {
          fail('gridSpan must name rows, columns or both')
          break
        }
        for (const axis of ['rows', 'columns'] as const) {
          const count = span[axis]
          if (count === undefined) continue
          if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
            fail(`gridSpan.${axis} must be a whole number of at least 1`)
            continue
          }
          steps.push({ step: 'assign', property: axis === 'rows' ? 'gridRowSpan' : 'gridColumnSpan', value: count })
        }
        break
      }
      case 'gridAlign': {
        const allowed = ['MIN', 'CENTER', 'MAX', 'AUTO']
        const value = props.gridAlign
        // One word is the vertical axis, as it always was; the object names either axis.
        if (typeof value === 'string') {
          if (!allowed.includes(value)) fail(`gridAlign must be one of: ${allowed.join(', ')}`)
          else steps.push({ step: 'assign', property: 'gridChildVerticalAlign', value })
          break
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          fail(`gridAlign must be one of ${allowed.join(', ')} or { horizontal, vertical }`)
          break
        }
        const axes = value as Record<string, unknown>
        const unknown = Object.keys(axes).filter((axis) => axis !== 'horizontal' && axis !== 'vertical')
        if (unknown.length > 0) {
          fail(`gridAlign takes horizontal and vertical — not ${unknown.join(', ')}`)
          break
        }
        for (const axis of ['horizontal', 'vertical'] as const) {
          const word = axes[axis]
          if (word === undefined) continue
          if (typeof word !== 'string' || !allowed.includes(word)) fail(`gridAlign.${axis} must be one of: ${allowed.join(', ')}`)
          else {
            const property = axis === 'horizontal' ? 'gridChildHorizontalAlign' : 'gridChildVerticalAlign'
            steps.push({ step: 'assign', property, value: word })
          }
        }
        break
      }
      case 'repeat': {
        const asked = props.repeat
        const list = Array.isArray(asked) ? asked : [asked]
        if (list.length === 0) {
          fail('repeat must be { type, count, offset, unit, axis } or a list of them')
          break
        }
        const modifiers: RepeatModifierInput[] = []
        for (const [index, one] of list.entries()) {
          const read = repeatModifier(one)
          if ('problem' in read) fail(`repeat${Array.isArray(asked) ? `[${index}]` : ''} ${read.problem}`)
          else modifiers.push(read.modifier)
        }
        if (modifiers.length === list.length) steps.push({ step: 'repeat', modifiers: Array.isArray(asked) ? modifiers : modifiers[0] })
        break
      }
      case 'decoration': {
        const planned = planDecoration(props.decoration)
        if ('problem' in planned) fail(`decoration ${planned.problem}`)
        else steps.push({ step: 'decoration', values: planned.values })
        break
      }
      case 'shapeType': {
        const value = String(props.shapeType).toUpperCase()
        if (!(SHAPE_TYPES as readonly string[]).includes(value)) fail(`shapeType must be one of: ${SHAPE_TYPES.join(', ')}`)
        else steps.push({ step: 'assign', property: 'shapeType', value })
        break
      }
      case 'codeLanguage': {
        const value = String(props.codeLanguage).toUpperCase()
        if (!/^[A-Z_+#]+$/.test(value)) fail(`codeLanguage must be a language word: ${CODE_LANGUAGES.join(', ')}`)
        else steps.push({ step: 'assign', property: 'codeLanguage', value })
        break
      }
      case 'code': {
        if (typeof props.code !== 'string') fail('code must be a string')
        else steps.push({ step: 'assign', property: 'code', value: props.code })
        break
      }
      case 'wide':
      case 'authorVisible':
      case 'skipped': {
        if (typeof props[key] !== 'boolean') fail(`${key} must be true or false`)
        else {
          const property = key === 'wide' ? 'isWideWidth' : key === 'skipped' ? 'isSkippedSlide' : key
          steps.push({ step: 'assign', property, value: props[key] as boolean })
        }
        break
      }
      case 'connector': {
        const planned = planConnector(props.connector)
        if ('problem' in planned) fail(`connector ${planned.problem}`)
        else {
          // The label's background goes last: writing the connector's words resets it, so set
          // beside the ends it was applied, reported, and gone (measured live).
          const { labelFills, ...ends } = planned.values
          if (Object.keys(ends).length > 0) steps.push({ step: 'connector', values: ends })
          if (labelFills) labelLast = { step: 'connector', values: { labelFills } }
        }
        break
      }
      case 'table': {
        const planned = planTable(props.table)
        if ('problem' in planned) fail(`table ${planned.problem}`)
        else steps.push({ step: 'table', table: planned.value })
        break
      }
      case 'transition': {
        const planned = planTransition(props.transition)
        if ('problem' in planned) fail(`transition ${planned.problem}`)
        else steps.push({ step: 'transition', transition: planned.value })
        break
      }
      case 'stuckTo': {
        const target = props.stuckTo
        if (target !== null && (typeof target !== 'string' || target === '')) fail('stuckTo must be a node id, or null to peel it off')
        else steps.push({ step: 'stuckTo', target })
        break
      }
      case 'assetType': {
        const value = String(props.assetType).toUpperCase()
        if (!(BUZZ_ASSET_TYPES as readonly string[]).includes(value)) fail(`assetType must be one of: ${BUZZ_ASSET_TYPES.join(', ')}`)
        else steps.push({ step: 'assetType', assetType: value })
        break
      }
      case 'textStart': {
        const at = props.textStart
        if (
          !Array.isArray(at) ||
          at.length !== 2 ||
          !Number.isInteger(at[0]) ||
          (at[0] as number) < 0 ||
          typeof at[1] !== 'number' ||
          at[1] < 0 ||
          at[1] > 1
        ) {
          fail('textStart must be [segment, position] — a segment index and a position from 0 to 1 along it')
        } else steps.push({ step: 'textStart', segment: at[0] as number, position: at[1] })
        break
      }
      case 'gridCell': {
        const cell = props.gridCell as { row?: unknown; column?: unknown } | null
        const index = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0
        if (typeof cell !== 'object' || cell === null || !index(cell.row) || !index(cell.column)) {
          fail('gridCell must be { row, column }, each a whole number counted from 0')
        } else steps.push({ step: 'gridCell', row: cell.row as number, column: cell.column as number })
        break
      }
      case 'isMask':
      case 'expanded':
      case 'contentsHidden':
      case 'exposed': {
        if (typeof props[key] !== 'boolean') fail(`${key} must be true or false`)
        else steps.push({ step: 'assign', property: FIGMA_FLAG_NAMES[key] ?? key, value: props[key] as boolean })
        break
      }
      case 'aspectLock': {
        if (typeof props.aspectLock !== 'boolean') fail('aspectLock must be true or false')
        else steps.push({ step: 'aspect', locked: props.aspectLock })
        break
      }
      case 'maskType':
      case 'booleanOperation':
      case 'handleMirroring': {
        const allowed = SHAPE_ENUMS[key]
        const value = typeof props[key] === 'string' ? normaliseEnum(props[key] as string) : props[key]
        if (typeof value !== 'string' || !allowed.includes(value)) fail(`${key} must be one of: ${allowed.join(', ')}`)
        else steps.push({ step: 'assign', property: key, value })
        break
      }
      case 'cornerSmoothing':
      case 'innerRadius': {
        const value = number(key, 0, 1)
        if (value !== null) steps.push({ step: 'assign', property: key, value })
        break
      }
      case 'strokeMiterLimit': {
        const value = number('strokeMiterLimit', 1)
        if (value !== null) steps.push({ step: 'assign', property: 'strokeMiterLimit', value })
        break
      }
      case 'pointCount': {
        const value = props.pointCount
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 3) fail('pointCount must be a whole number of at least 3')
        else steps.push({ step: 'assign', property: 'pointCount', value })
        break
      }
      case 'arc': {
        const arc = planArc(props.arc)
        if (typeof arc === 'string') fail(`arc ${arc}`)
        else steps.push({ step: 'assign', property: 'arcData', value: { ...arc } })
        break
      }
      case 'transform': {
        const matrix = props.transform
        const row = (one: unknown) => Array.isArray(one) && one.length === 3 && one.every((n) => typeof n === 'number' && Number.isFinite(n))
        if (!Array.isArray(matrix) || matrix.length !== 2 || !row(matrix[0]) || !row(matrix[1])) {
          fail('transform must be [[a, b, x], [c, d, y]] — six numbers in two rows')
        } else steps.push({ step: 'assign', property: 'relativeTransform', value: matrix as unknown[] })
        break
      }
      case 'flip': {
        const value = typeof props.flip === 'string' ? normaliseEnum(props.flip) : props.flip
        if (value !== 'HORIZONTAL' && value !== 'VERTICAL') fail('flip must be HORIZONTAL or VERTICAL')
        else steps.push({ step: 'flip', axis: value })
        break
      }
      case 'scale': {
        const value = number('scale', 0.01)
        if (value !== null) steps.push({ step: 'rescale', factor: value })
        break
      }
      case 'exports': {
        const presets = planExports(props.exports)
        if (typeof presets === 'string') fail(`exports${presets}`)
        else steps.push({ step: 'assign', property: 'exportSettings', value: presets as unknown as readonly unknown[] })
        break
      }
      case 'devStatus': {
        const value = props.devStatus
        const kinds = ['READY_FOR_DEV', 'COMPLETED']
        if (value === null) steps.push({ step: 'assign', property: 'devStatus', value: null })
        else if (typeof value === 'string' && kinds.includes(normaliseEnum(value))) {
          steps.push({ step: 'assign', property: 'devStatus', value: { type: normaliseEnum(value) } })
        } else if (
          typeof value === 'object' &&
          !Array.isArray(value) &&
          typeof (value as { type?: unknown }).type === 'string' &&
          kinds.includes(normaliseEnum((value as { type: string }).type)) &&
          ['undefined', 'string'].includes(typeof (value as { description?: unknown }).description)
        ) {
          const { type, description } = value as { type: string; description?: string }
          steps.push({ step: 'assign', property: 'devStatus', value: { type: normaliseEnum(type), ...(description ? { description } : {}) } })
        } else fail(`devStatus must be ${kinds.join(' or ')}, { type, description? }, or null`)
        break
      }
      case 'modes': {
        const value = props.modes
        if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).length === 0) {
          fail('modes must be { "<collection>": "<mode>" }, a null mode to inherit again')
          break
        }
        const bad = Object.entries(value as Record<string, unknown>).filter(
          ([, mode]) => !(mode === null || (typeof mode === 'string' && mode.trim() !== ''))
        )
        if (bad.length > 0) fail(`modes.${bad[0][0]} must be a mode name or id, or null`)
        else steps.push({ step: 'modes', modes: value as Record<string, string | null> })
        break
      }
      case 'guides': {
        const value = props.guides
        const guide = (one: unknown) =>
          typeof one === 'object' &&
          one !== null &&
          ((one as { axis?: unknown }).axis === 'X' || (one as { axis?: unknown }).axis === 'Y') &&
          typeof (one as { offset?: unknown }).offset === 'number' &&
          Number.isFinite((one as { offset: number }).offset)
        if (!Array.isArray(value) || !value.every(guide)) fail('guides must be [{ axis: "X" | "Y", offset }]')
        else steps.push({ step: 'assign', property: 'guides', value: value.map((one) => ({ axis: one.axis, offset: one.offset })) })
        break
      }
      case 'description': {
        if (typeof props.description !== 'string') fail('description must be a string')
        // Markdown is what the panel renders; plain text is markdown with nothing to render.
        else steps.push({ step: 'assign', property: 'descriptionMarkdown', value: props.description })
        break
      }
      case 'documentation': {
        const value = props.documentation
        if (!Array.isArray(value) || !value.every((uri) => typeof uri === 'string' && uri.trim() !== '')) {
          fail('documentation must be a list of URLs')
        } else steps.push({ step: 'assign', property: 'documentationLinks', value: value.map((uri) => ({ uri: uri.trim() })) })
        break
      }
      case 'sharedData': {
        const value = props.sharedData
        // Figma's rule for a namespace: at least three characters of letters, numbers, `_` and `.`.
        // A hyphen is refused by Figma at write time (found live), so it is refused here first.
        const space = /^[A-Za-z0-9_.]{3,}$/
        const ok =
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value) &&
          Object.entries(value).every(
            ([namespace, entries]) =>
              space.test(namespace) &&
              typeof entries === 'object' &&
              entries !== null &&
              !Array.isArray(entries) &&
              Object.values(entries).every((one) => typeof one === 'string' || one === null)
          )
        if (!ok) fail('sharedData must be { "<namespace: 3+ letters, numbers, _ or .>": { key: "value" | null } }')
        else steps.push({ step: 'sharedData', data: value as Record<string, Record<string, string | null>> })
        break
      }
      case 'scaleFactor': {
        const value = number('scaleFactor', 0.01)
        if (value !== null) steps.push({ step: 'assign', property: 'scaleFactor', value })
        break
      }
      case 'replace': {
        const value = props.replace
        const edits: Array<{ match?: string; from?: number; to?: number; with: string }> = []
        for (const [index, one] of (Array.isArray(value) ? value : [value]).entries()) {
          const edit = one as { match?: unknown; from?: unknown; to?: unknown; with?: unknown } | null
          const at = `replace[${index}]`
          if (typeof edit !== 'object' || edit === null || typeof edit.with !== 'string') fail(`${at} must be { match, with } or { from, to, with }`)
          else if (edit.match !== undefined && (edit.from !== undefined || edit.to !== undefined)) fail(`${at}: name either a match or a from/to range, not both`)
          else if (edit.match !== undefined) {
            if (typeof edit.match !== 'string' || edit.match === '') fail(`${at}.match must be the words to replace`)
            else edits.push({ match: edit.match, with: edit.with })
          } else if (
            typeof edit.from === 'number' &&
            typeof edit.to === 'number' &&
            Number.isInteger(edit.from) &&
            Number.isInteger(edit.to) &&
            edit.from >= 0 &&
            edit.to > edit.from
          ) {
            edits.push({ from: edit.from, to: edit.to, with: edit.with })
          } else fail(`${at} must name a match, or whole numbers from < to`)
        }
        if (edits.length > 0) steps.push({ step: 'replace', edits })
        break
      }
      case 'annotations': {
        const value = props.annotations
        const notes: Array<{ label?: string; properties?: string[]; category?: string }> = []
        if (!Array.isArray(value)) fail('annotations must be a list of { label?, properties?, category? } — [] removes them')
        else
          for (const [index, one] of value.entries()) {
            const note = one as { label?: unknown; properties?: unknown; category?: unknown } | null
            const at = `annotations[${index}]`
            const properties = note?.properties === undefined ? [] : note.properties
            if (typeof note !== 'object' || note === null) fail(`${at} must be { label?, properties?, category? }`)
            else if (note.label !== undefined && typeof note.label !== 'string') fail(`${at}.label must be text (markdown)`)
            else if (!Array.isArray(properties) || !properties.every((name) => typeof name === 'string' && ANNOTATION_PROPERTIES.includes(name))) {
              fail(`${at}.properties must name some of: ${ANNOTATION_PROPERTIES.join(', ')}`)
            } else if (!note.label && properties.length === 0) fail(`${at} says nothing — give a label or some properties`)
            else if (note.category !== undefined && typeof note.category !== 'string') fail(`${at}.category must be a category label or id`)
            else
              notes.push({
                ...(note.label ? { label: note.label as string } : {}),
                ...(properties.length > 0 ? { properties: properties as string[] } : {}),
                ...(note.category ? { category: note.category as string } : {}),
              })
          }
        if (Array.isArray(value) && notes.length === value.length) steps.push({ step: 'annotations', notes })
        break
      }
      case 'devLinks': {
        const value = props.devLinks
        const links = Array.isArray(value)
          ? value.map((one) => (typeof one === 'string' ? { url: one } : (one as { url?: unknown; name?: unknown })))
          : null
        if (!links || !links.every((one) => typeof one?.url === 'string' && one.url.trim() !== '' && (one.name === undefined || typeof one.name === 'string'))) {
          fail('devLinks must be a list of { url, name? } — [] removes them')
        } else steps.push({ step: 'devLinks', links: links.map((one) => ({ url: (one.url as string).trim(), ...(one.name ? { name: one.name as string } : {}) })) })
        break
      }
      case 'relaunch': {
        const value = props.relaunch
        if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.values(value).every((one) => typeof one === 'string')) {
          fail('relaunch must be { "<manifest command>": "description" } — {} clears it')
        } else steps.push({ step: 'relaunch', data: value as Record<string, string> })
        break
      }
      case 'strokeWeight': {
        const value = number('strokeWeight', 0)
        if (value !== null) steps.push({ step: 'assign', property: 'strokeWeight', value })
        break
      }
      case 'fontSize': {
        const value = number('fontSize', 1)
        if (value !== null) steps.push({ step: 'assign', property: 'fontSize', value })
        break
      }
      case 'letterSpacing': {
        const measured = measure(props.letterSpacing)
        if (measured === null) fail('letterSpacing must be a number of pixels or a percentage like "5%"')
        else steps.push({ step: 'letterSpacing', ...measured })
        break
      }
      case 'lineHeight': {
        if (props.lineHeight === 'AUTO') {
          steps.push({ step: 'lineHeight', value: 'AUTO' })
          break
        }
        const measured = measure(props.lineHeight)
        if (measured === null || measured.value <= 0) {
          fail('lineHeight must be a positive number of pixels, a percentage like "150%", or "AUTO"')
        } else steps.push({ step: 'lineHeight', ...measured })
        break
      }
      case 'textAlign':
      case 'verticalAlign':
      case 'autoResize':
      case 'textWrap':
      case 'textCase':
      case 'textDecoration':
      case 'leadingTrim': {
        const allowed = BLEND_FREE_ENUMS[key]
        const value = props[key]
        if (typeof value !== 'string' || !allowed.includes(value)) fail(`${key} must be one of: ${allowed.join(', ')}`)
        else steps.push({ step: 'assign', property: FIGMA_TEXT_NAMES[key], value })
        break
      }
      case 'text': {
        if (typeof props.text !== 'string') fail('text must be a string')
        else steps.push({ step: 'text', characters: props.text })
        break
      }
      case 'paragraphSpacing':
      case 'paragraphIndent':
      case 'listSpacing': {
        const value = number(key, 0)
        if (value !== null) steps.push({ step: 'assign', property: key, value })
        break
      }
      case 'hangingPunctuation':
      case 'hangingList':
      case 'autoRename': {
        if (typeof props[key] !== 'boolean') fail(`${key} must be true or false`)
        else steps.push({ step: 'assign', property: key, value: props[key] as boolean })
        break
      }
      case 'truncate': {
        if (typeof props.truncate !== 'boolean') fail('truncate must be true or false')
        else steps.push({ step: 'assign', property: 'textTruncation', value: props.truncate ? 'ENDING' : 'DISABLED' })
        break
      }
      case 'maxLines': {
        // `null` lets the text run on, and Figma stores exactly that.
        if (props.maxLines === null) steps.push({ step: 'bound', property: 'maxLines', value: null })
        else {
          const lines = number('maxLines', 1)
          if (lines !== null) steps.push({ step: 'bound', property: 'maxLines', value: lines })
        }
        break
      }
      case 'list': {
        const value = typeof props.list === 'string' ? props.list.toUpperCase() : props.list
        if (typeof value !== 'string' || !LIST_TYPES.includes(value)) fail(`list must be one of: ${LIST_TYPES.join(', ')}`)
        else steps.push({ step: 'textRange', field: 'list', value })
        break
      }
      case 'indent': {
        const value = props.indent
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) fail('indent must be a whole number >= 0')
        else steps.push({ step: 'textRange', field: 'indent', value })
        break
      }
      case 'link': {
        if (props.link !== null && (typeof props.link !== 'string' || props.link.trim() === '')) {
          fail('link must be a URL, or null to remove one')
        } else steps.push({ step: 'link', url: props.link === null ? null : (props.link as string).trim() })
        break
      }
      case 'fontName': {
        const font = planFont(props.fontName, 'fontName', fail)
        if (font) steps.push({ step: 'font', font })
        break
      }
      case 'cornerRadius': {
        const value = props.cornerRadius
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          steps.push({ step: 'radius', corners: { topLeft: value, topRight: value, bottomRight: value, bottomLeft: value } })
        } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          const corners: Record<string, number> = {}
          for (const [corner, amount] of Object.entries(value as Record<string, unknown>)) {
            if (!['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].includes(corner)) {
              fail(`cornerRadius: unknown corner "${corner}"`)
              continue
            }
            if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
              fail(`cornerRadius.${corner} must be a number >= 0`)
              continue
            }
            corners[corner] = amount
          }
          if (Object.keys(corners).length > 0) steps.push({ step: 'radius', corners })
        } else fail('cornerRadius must be a number or { topLeft, topRight, bottomRight, bottomLeft }')
        break
      }
      case 'constraints': {
        const value = props.constraints
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          fail('constraints must be { horizontal, vertical }')
          break
        }
        const entry = value as { horizontal?: unknown; vertical?: unknown }
        const step: PropStep = { step: 'constraints' }
        for (const axis of ['horizontal', 'vertical'] as const) {
          const kind = entry[axis]
          if (kind === undefined) continue
          if (typeof kind !== 'string' || !CONSTRAINTS.includes(kind)) {
            fail(`constraints.${axis} must be one of: ${CONSTRAINTS.join(', ')}`)
            continue
          }
          step[axis] = kind as ConstraintKind
        }
        if (step.horizontal || step.vertical) steps.push(step)
        break
      }
      case 'layout': {
        const layout = planLayout(props.layout, `${where}.layout`, problems)
        if (layout) {
          asked = layout.layout
          if (layout.step) steps.push(layout.step)
        }
        break
      }
      // A read prints `sizing` at the top of the node, next to width and height, because that is
      // where a person looks for it. Only `layout.sizing` was accepted, so the most ordinary
      // round trip there is — read a layer, send it back — was refused over a word the read
      // itself had chosen. Both spellings mean the same thing and are merged below.
      case 'sizing': {
        const problem = sizingProblem(props.sizing)
        if (problem) fail(`sizing: ${problem}`)
        break
      }
      case 'fill':
      case 'stroke': {
        // The words a READ uses — `"none"` for no paint, `"var:token"` for a bound one — are taken
        // here, because a read that cannot be sent back is not a read.
        const ref = normalisePaint(props[key]) as PaintRef
        if (paintProblem(ref)) fail(`${key}: ${paintProblem(ref)}`)
        else steps.push({ step: 'paint', property: key === 'fill' ? 'fills' : 'strokes', ref })
        break
      }
      case 'runs': {
        const runs = planRuns(props.runs, `${where}.runs`, problems)
        if (runs) steps.push(runs)
        break
      }
      case 'path':
      case 'paths': {
        // Both spellings land in the same step, so a shape is a shape whichever way it was said.
        if (steps.some((step) => step.step === 'paths')) break
        const wanted = 'path' in props ? [{ data: props.path }] : props.paths
        if (!Array.isArray(wanted) || wanted.length === 0) {
          fail('paths must be a non-empty array of { data } — or use path for a single one')
          break
        }
        const paths: Array<{ data: string; windingRule: 'NONZERO' | 'EVENODD' }> = []
        // Figma's own parser refuses commas — "Failed to convert path. Invalid command at ," —
        // though every SVG in the world writes `C 30 0, 60 80, 90 40`. Turning them into spaces
        // costs nothing and saves a refusal nobody would predict.
        for (const [index, entry] of wanted.entries()) {
          const one = entry as { data?: unknown; windingRule?: unknown }
          if (typeof one?.data !== 'string' || one.data.trim() === '') {
            fail(`paths[${index}].data must be SVG path data, e.g. "M 0 0 L 10 0 L 10 10 Z"`)
            continue
          }
          const rule = one.windingRule === undefined ? 'NONZERO' : one.windingRule
          if (rule !== 'NONZERO' && rule !== 'EVENODD') {
            fail(`paths[${index}].windingRule must be NONZERO or EVENODD`)
            continue
          }
          paths.push({ data: one.data.trim().replace(/,/g, ' '), windingRule: rule })
        }
        if (paths.length > 0) steps.push({ step: 'paths', paths })
        break
      }
      case 'network': {
        const network = planNetwork(props.network, `${where}.network`, problems)
        if (network) steps.push(network)
        break
      }
      case 'fillStyle':
      case 'strokeStyle':
      case 'textStyle':
      case 'effectStyle':
      case 'gridStyle': {
        const value = props[key]
        if (value !== null && (typeof value !== 'string' || value.trim() === '')) {
          fail(`${key} must be a style name, id or key — or null to detach`)
          break
        }
        steps.push({
          step: 'style',
          kind: STYLE_SLOTS[key],
          slot: key,
          ref: value === null ? null : (value as string).trim(),
        })
        break
      }
      case 'bind': {
        const bind = planBindings(props.bind, `${where}.bind`, problems)
        if (bind) steps.push(bind)
        break
      }
      case 'scroll': {
        const value = typeof props.scroll === 'string' ? normaliseEnum(props.scroll) : ''
        if (!OVERFLOW.includes(value)) fail(`scroll must be one of: ${OVERFLOW.join(', ')}`)
        else steps.push({ step: 'assign', property: 'overflowDirection', value })
        break
      }
      case 'fixedChildren': {
        const value = number('fixedChildren', 0)
        if (value !== null) steps.push({ step: 'assign', property: 'numberOfFixedChildren', value })
        break
      }
      case 'links': {
        const links = planLinks(props.links, `${where}.links`, problems)
        if (links) steps.push(links)
        break
      }
      case 'data': {
        const value = props.data
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          fail('data must be an object of { key: "value" }')
          break
        }
        const data: Record<string, string | null> = {}
        for (const [name, note] of Object.entries(value as Record<string, unknown>)) {
          if (typeof note === 'string' || note === null) data[name] = note
          else fail(`data.${name} must be a string, or null to clear it`)
        }
        if (Object.keys(data).length > 0) steps.push({ step: 'data', data })
        break
      }
      case 'reset': {
        if (typeof props.reset !== 'boolean') fail('reset must be true or false')
        // `false` is not an error and not a step: it is a caller saying "keep the overrides".
        else if (props.reset) steps.push({ step: 'reset' })
        break
      }
      case 'swap': {
        if (typeof props.swap !== 'string' || props.swap.trim() === '') {
          fail('swap must be a component id or a published key')
        } else steps.push({ step: 'swap', component: props.swap.trim() })
        break
      }
      case 'strokeProfile': {
        const asked = props.strokeProfile
        if (asked === null) {
          steps.push({ step: 'strokeProfile', profile: null })
          break
        }
        if (typeof asked === 'string') {
          if (!WIDTH_PROFILES.includes(asked)) fail(`strokeProfile must be one of: ${WIDTH_PROFILES.join(', ')}, a list of { at, width }, or null`)
          else steps.push({ step: 'strokeProfile', profile: { widthProfile: asked } })
          break
        }
        if (!Array.isArray(asked)) {
          fail(`strokeProfile must be one of: ${WIDTH_PROFILES.join(', ')}, a list of { at, width }, or null`)
          break
        }
        // A profile of your own is a list of points along the line: `at` from 0 to 1, and the
        // width there. Figma calls them positions; the word here is the one a caller thinks in.
        const points: Array<{ position: number; width: number }> = []
        for (const [index, entry] of asked.entries()) {
          const one = entry as { at?: unknown; width?: unknown }
          if (typeof one?.at !== 'number' || one.at < 0 || one.at > 1) {
            fail(`strokeProfile[${index}].at must be between 0 and 1 — where along the line the point sits`)
            continue
          }
          if (typeof one.width !== 'number' || one.width < 0) {
            fail(`strokeProfile[${index}].width must be a number >= 0`)
            continue
          }
          points.push({ position: one.at, width: one.width })
        }
        if (points.length > 0) steps.push({ step: 'strokeProfile', profile: { widthProfile: 'CUSTOM', variableWidthPoints: points } })
        break
      }
      case 'timeline': {
        const seconds = number('timeline', 0)
        if (seconds !== null) steps.push({ step: 'timeline', seconds })
        break
      }
      case 'keyframes': {
        const track = planKeyframes(props.keyframes, `${where}.keyframes`, problems)
        if (track) steps.push(track)
        break
      }
      case 'overrides': {
        const asked = props.overrides
        if (!Array.isArray(asked)) {
          fail('overrides must be an array of { at, props }')
          break
        }
        const planned: Array<{ at: string; steps: PropStep[] }> = []
        for (const [index, entry] of asked.entries()) {
          const one = entry as { at?: unknown; props?: unknown }
          if (typeof one?.at !== 'string' || one.at.trim() === '') {
            fail(`overrides[${index}].at must name a node inside the instance`)
            continue
          }
          // Planned with the same planner as everything else, and its problems are reported
          // against the child rather than the instance — "props.fill" would name the wrong node.
          const inner = planProps(one.props, `${where}.overrides[${index}].props`)
          problems.push(...inner.problems)
          if (inner.steps.length > 0) planned.push({ at: one.at.trim(), steps: inner.steps })
        }
        if (planned.length > 0) steps.push({ step: 'overrides', overrides: planned })
        break
      }
      case 'properties': {
        const value = props.properties
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          fail('properties must be an object of { propertyName: value }')
          break
        }
        const wanted: Record<string, string | boolean | { variable: string }> = {}
        for (const [name, setting] of Object.entries(value as Record<string, unknown>)) {
          // Which names exist depends on the component, so that is checked against the instance
          // at apply time; the plan only insists on a value Figma could accept at all.
          if (typeof setting === 'string' || typeof setting === 'boolean') wanted[name] = setting
          // `{ variable }` binds the property to a token instead — a label that follows copy.
          else if (typeof setting === 'object' && setting !== null && typeof (setting as { variable?: unknown }).variable === 'string' && (setting as { variable: string }).variable.trim() !== '') {
            wanted[name] = { variable: (setting as { variable: string }).variable.trim() }
          } else fail(`properties.${name} must be a string, a boolean, or { variable }`)
        }
        if (Object.keys(wanted).length > 0) steps.push({ step: 'properties', properties: wanted })
        else if (Object.keys(value as object).length === 0) fail('properties must name at least one property')
        break
      }
      case 'strokeAlign':
      case 'strokeCap':
      case 'strokeJoin':
      case 'blendMode': {
        const allowed =
          key === 'strokeAlign'
            ? STROKE_ALIGN
            : key === 'strokeCap'
              ? STROKE_CAP
              : key === 'strokeJoin'
                ? STROKE_JOIN
                : BLEND_MODES
        const value = props[key]
        if (typeof value !== 'string' || !allowed.includes(value)) fail(`${key} must be one of: ${allowed.join(', ')}`)
        else steps.push({ step: 'assign', property: key, value })
        break
      }
      case 'strokeDashes': {
        const value = props.strokeDashes
        if (!Array.isArray(value) || value.some((one) => typeof one !== 'number' || !Number.isFinite(one) || one < 0)) {
          fail('strokeDashes must be an array of numbers >= 0 — [] is a solid line')
        } else steps.push({ step: 'dashes', dashes: value as number[] })
        break
      }
      case 'brush': {
        const brush = planBrush(props.brush, `${where}.brush`, problems)
        if (brush) steps.push(brush)
        break
      }
      case 'effects': {
        const effects = planEffects(props.effects, `${where}.effects`, problems)
        if (effects) steps.push(effects)
        break
      }
      case 'grid': {
        const grid = planGrids(props.grid, `${where}.grid`, problems)
        if (grid) steps.push(grid)
        break
      }
      case 'animation': {
        const animation = planAnimation(props.animation, `${where}.animation`, problems)
        if (animation) steps.push(animation)
        break
      }
      case 'parent': {
        if (typeof props.parent !== 'string' || props.parent === '') fail('parent must be a node id or "page"')
        else {
          const index = 'index' in props ? number('index', 0) : null
          steps.push({ step: 'reparent', parent: props.parent, ...(index !== null ? { index } : {}) })
        }
        break
      }
      case 'index': {
        // Carried by `reparent`; alone it is a move within the current parent.
        if (!('parent' in props)) {
          const index = number('index', 0)
          if (index !== null) steps.push({ step: 'reparent', parent: '', index })
        }
        break
      }
    }
  }

  // Sizing is two steps, not one, and the split is the whole of what makes it work.
  //
  // FIXED has to be set BEFORE the resize: a frame that is hugging swallows a resize whole, so
  // asking for 260 and then pinning it froze the 320 the hug had produced. HUG and FILL have to
  // be set AFTER — after the resize that would otherwise re-pin the axis, after the text a
  // hugging frame measures itself against, and after the node is inside the parent it fills.
  //
  // Both are computed from the layout the caller wrote, whether or not a layout STEP came of it:
  // `{ layout: { sizing: { horizontal: 'FILL' } } }` on a text node is a child saying how it
  // fills its parent, and it emits no layout step at all.
  const topLevel = sizingProblem(props.sizing) === null ? (props.sizing as LayoutProps['sizing']) : undefined
  if (asked || topLevel) {
    const sizing = { ...(asked?.sizing ?? {}), ...(topLevel ?? {}) }
    // A frame Figma hands out is 100×100 and FIXED, so `{ layout: { mode: 'VERTICAL' } }` alone
    // makes a box that clips whatever is put in it — not what anyone means by turning auto-layout
    // on. Each axis hugs unless the caller pinned it with a size or said otherwise.
    const laidOut = asked?.mode !== undefined && asked.mode !== 'NONE'
    const horizontal = sizing.horizontal ?? ('width' in props ? 'FIXED' : laidOut ? 'HUG' : undefined)
    const vertical = sizing.vertical ?? ('height' in props ? 'FIXED' : laidOut ? 'HUG' : undefined)

    const pin: PropStep = { step: 'sizing' }
    const fit: PropStep = { step: 'sizing' }
    if (horizontal === 'FIXED') pin.horizontal = 'FIXED'
    else if (horizontal) fit.horizontal = horizontal
    if (vertical === 'FIXED') pin.vertical = 'FIXED'
    else if (vertical) fit.vertical = vertical

    if (pin.horizontal || pin.vertical) {
      const resize = steps.findIndex((step) => step.step === 'resize')
      steps.splice(resize === -1 ? steps.length : resize, 0, pin)
    }
    if (fit.horizontal || fit.vertical) steps.push(fit)
  }

  if (labelLast) steps.push(labelLast)
  return { steps, problems }
}

const TRIGGERS: Readonly<Record<string, string>> = {
  click: 'ON_CLICK',
  hover: 'ON_HOVER',
  press: 'ON_PRESS',
  drag: 'ON_DRAG',
  timeout: 'AFTER_TIMEOUT',
  keyDown: 'ON_KEY_DOWN',
  mouseEnter: 'MOUSE_ENTER',
  mouseLeave: 'MOUSE_LEAVE',
  mouseUp: 'MOUSE_UP',
  mouseDown: 'MOUSE_DOWN',
}

/** The triggers that carry a wait of their own, in seconds. */
const DELAYED = ['MOUSE_ENTER', 'MOUSE_LEAVE', 'MOUSE_UP', 'MOUSE_DOWN']

/**
 * Figma's curves, and the four spring presets its prototype panel offers under names rather than
 * numbers. `CUSTOM_CUBIC_BEZIER` and `CUSTOM_SPRING` are not in this list because a caller does
 * not name them: they follow from passing `bezier` or `spring`.
 */
const EASINGS = [
  'EASE_IN',
  'EASE_OUT',
  'EASE_IN_AND_OUT',
  'LINEAR',
  'EASE_IN_BACK',
  'EASE_OUT_BACK',
  'EASE_IN_AND_OUT_BACK',
  'GENTLE',
  'QUICK',
  'BOUNCY',
  'SLOW',
]

const DEFAULT_EASING = 'EASE_OUT'

/**
 * Leading and tracking, in the two ways a designer writes them: `12` is pixels, `"150%"` is a
 * share of the font size. Figma stores both as `{ value, unit }` and refuses a bare number —
 * `Property "letterSpacing" failed validation: Expected object, received number` — so the
 * conversion belongs here rather than in every caller.
 */
export function measure(value: unknown): { value: number; unit: 'PIXELS' | 'PERCENT' } | null {
  if (typeof value === 'number' && Number.isFinite(value)) return { value, unit: 'PIXELS' }
  if (typeof value === 'string') {
    const written = /^(-?\d+(?:\.\d+)?)\s*(%|px)?$/.exec(value.trim())
    if (written) return { value: Number(written[1]), unit: written[2] === '%' ? 'PERCENT' : 'PIXELS' }
  }
  return null
}

/** A prompt does not shout: `push-left`, `Push_Left` and `PUSH_LEFT` are the same word here. */
function normaliseEnum(value: string): string {
  return value.trim().toUpperCase().replace(/[\s-]+/g, '_')
}

const NAVIGATIONS = ['NAVIGATE', 'SWAP', 'OVERLAY', 'SCROLL_TO', 'CHANGE_TO']
const OVERFLOW = ['NONE', 'HORIZONTAL', 'VERTICAL', 'BOTH']

const STYLE_SLOTS: Readonly<Record<string, 'paint' | 'text' | 'effect' | 'grid'>> = {
  fillStyle: 'paint',
  strokeStyle: 'paint',
  textStyle: 'text',
  effectStyle: 'effect',
  gridStyle: 'grid',
}
/** Figma's named width profiles, in its own spelling — there is no shorter way to say WEDGE. */
const WIDTH_PROFILES = ['UNIFORM', 'WEDGE', 'TAPER', 'QUARTER_TAPER', 'EYE', 'MIRRORED_TAPER']

const SIMPLE_ANIMATIONS = ['INSTANT', 'DISSOLVE', 'SMART_ANIMATE', 'SCROLL_ANIMATE']
const DIRECTIONAL_ANIMATIONS = ['MOVE_IN', 'MOVE_OUT', 'PUSH', 'SLIDE_IN', 'SLIDE_OUT']
const DIRECTIONS = ['LEFT', 'RIGHT', 'TOP', 'BOTTOM']

const LINK_KEYS = [
  'if',
  'then',
  'else',
  'set',
  'mode',
  'url',
  'newTab',
  'on',
  'after',
  'delay',
  'keys',
  'to',
  'as',
  'animation',
  'duration',
  'easing',
  'bezier',
  'spring',
  'matchLayers',
  'resetScroll',
  'resetVideo',
  'resetInteractive',
]

/** The words a person writes, and the function names Figma stores. */
const COMPARISONS: Readonly<Record<string, string>> = {
  '==': 'EQUALS',
  '=': 'EQUALS',
  'is': 'EQUALS',
  '!=': 'NOT_EQUAL',
  '<': 'LESS_THAN',
  '<=': 'LESS_THAN_OR_EQUAL',
  '>': 'GREATER_THAN',
  '>=': 'GREATER_THAN_OR_EQUAL',
  'and': 'AND',
  'or': 'OR',
}

const DEFAULT_DURATION = 0.3
/** Seconds, like everything else a caller says about time here. */
const DEFAULT_TIMEOUT = 1

/**
 * The links out of one node, expanded into Figma's `Reaction`s.
 *
 * Whole rather than merged: `setReactionsAsync` replaces the list, and a vocabulary that quietly
 * added to it would leave no way to remove one. So `links: []` is a caller emptying it, and that
 * is a legitimate thing to ask for rather than a mistake to refuse.
 */
function planLinks(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (!Array.isArray(raw)) {
    problems.push(`${where} must be an array of { on, to } links — [] removes every link`)
    return null
  }

  const links: PlannedLink[] = []
  const destinations: string[] = []

  for (const [index, entry] of raw.entries()) {
    const at = `${where}[${index}]`
    const fail = (message: string) => problems.push(`${at}: ${message}`)
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail('must be { on, to, … }')
      continue
    }
    const link = entry as Record<string, unknown>
    for (const key of Object.keys(link)) {
      if (!LINK_KEYS.includes(key)) fail(`unknown key "${key}" — accepted: ${LINK_KEYS.join(', ')}`)
    }

    const trigger = planTrigger(link, fail)
    if (!trigger) continue

    const actions = planActions(link, fail, destinations)
    if (!actions) continue
    links.push({ trigger, actions })
  }

  return { step: 'links', links, destinations }
}

/**
 * What one link (or one branch of one) does.
 *
 * One interaction, several actions: a link may set a variable, switch a mode and then navigate,
 * which is exactly what Figma's own panel offers and what "go to the next screen and remember
 * that they agreed" means. `null` when something was wrong; the problem is already recorded.
 */
function planActions(
  link: Record<string, unknown>,
  fail: (message: string) => void,
  destinations: string[]
): PlannedAction[] | null {
  const actions: PlannedAction[] = []

  if (link.if !== undefined) {
  if (link.then === undefined) {
    fail('an `if` needs a `then` — what should happen when it holds')
    return null
  }
  const condition = planCondition(link.if, fail, 'if')
  if (!condition) return null
  const yes = planActions(link.then as Record<string, unknown>, fail, destinations)
  if (!yes) return null

  const blocks: Array<{ condition?: PlannedCondition; actions: PlannedAction[] }> = [{ condition, actions: yes }]
  if (link.else !== undefined) {
    // No "else if". Figma's API stores one condition and one else, and both ways of spelling a
    // chain fail differently: three sibling blocks are accepted and SILENTLY TRUNCATED to two,
    // with the middle condition dropped — the prototype then takes that branch unconditionally —
    // and a conditional nested inside the else is refused outright ("Invalid enum value.
    // Expected 'BACK' | 'CLOSE', received 'CONDITIONAL'"). Both were tried against a real file.
    // So the chain is refused here, where the reason can be given and a way round it named.
    if ((link.else as Record<string, unknown>)?.if !== undefined) {
      fail(
        'an `else` cannot ask another question — Figma stores one condition and one else. Write the ' +
          'branches as separate links on the same trigger, with conditions that cannot both hold'
      )
      return null
    }
    const otherwise = planActions(link.else as Record<string, unknown>, fail, destinations)
    if (!otherwise) return null
    blocks.push({ actions: otherwise })
  }
  actions.push({ kind: 'conditional', blocks })
  }

  if (link.set !== undefined) {
    const set = link.set as { variable?: string; value?: unknown }
    if (typeof set?.variable !== 'string' || set.variable.trim() === '') {
      fail('set.variable must name a variable')
      return null
    }
    const value = set.value
    const alias = value as { variable?: unknown } | null
    const usable =
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      (typeof value === 'object' && value !== null && typeof alias?.variable === 'string')
    if (!usable) {
      fail('set.value must be a string, a number, a boolean, or { variable } to copy another one')
      return null
    }
    actions.push({
      kind: 'setVariable',
      variable: set.variable.trim(),
      value: value as string | number | boolean | { variable: string },
    })
  }

  if (link.mode !== undefined) {
    const mode = link.mode as { collection?: unknown; mode?: unknown }
    if (typeof mode?.collection !== 'string' || typeof mode?.mode !== 'string') {
      fail('mode must be { collection: "Semantic", mode: "Dark" }')
      return null
    }
    actions.push({ kind: 'setMode', collection: mode.collection.trim(), mode: mode.mode.trim() })
  }

  if (link.url !== undefined) {
    if (typeof link.url !== 'string' || link.url.trim() === '') {
      fail('url must be a link to open')
      return null
    }
    actions.push({ kind: 'url', url: link.url.trim(), newTab: link.newTab !== false })
  }

  if (link.to !== undefined) {
  const navigation = planNavigation(link, fail, destinations)
  if (!navigation) return null
  actions.push(navigation)
  }

  // Checked here rather than at the top, so an empty BRANCH is caught too: `then: {}` planned a
  // question whose answer was to do nothing — a link that silently does nothing half the time.
  if (actions.length === 0) {
  fail('a link must do something — name a `to`, a `set`, a `mode`, a `url` or an `if`')
  return null
  }
  return actions
}

/** The question itself: two sides, a comparison, and nothing resolved yet. */
function planCondition(raw: unknown, fail: (message: string) => void, where: string): PlannedCondition | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail(`${where} must be { left, is, right }`)
    return null
  }
  const spec = raw as { left?: unknown; is?: unknown; right?: unknown }
  const fn = typeof spec.is === 'string' ? COMPARISONS[spec.is.trim().toLowerCase()] : undefined
  if (!fn) {
    fail(`${where}.is must be one of: ${Object.keys(COMPARISONS).join(', ')}`)
    return null
  }
  const left = planOperand(spec.left, fail, `${where}.left`)
  const right = planOperand(spec.right, fail, `${where}.right`)
  if (!left || !right) return null
  return { fn, args: [left, right] }
}

function planOperand(raw: unknown, fail: (message: string) => void, where: string): PlannedOperand | null {
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
    return { kind: 'literal', value: raw }
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const named = raw as { variable?: unknown; is?: unknown }
    if (typeof named.variable === 'string' && named.variable.trim() !== '') {
      return { kind: 'variable', name: named.variable.trim() }
    }
    // A side that is itself a comparison: `and` and `or` are how two questions become one.
    if (named.is !== undefined) {
      const nested = planCondition(raw, fail, where)
      return nested ? { kind: 'condition', condition: nested } : null
    }
  }
  fail(`${where} must be a value, { variable }, or another { left, is, right }`)
  return null
}

/** The trigger half: which gesture, and whatever that gesture carries. */
function planTrigger(link: Record<string, unknown>, fail: (message: string) => void): Trigger | null {
  const asked = link.on === undefined ? 'click' : link.on
  const on =
    typeof asked === 'string'
      ? (Object.keys(TRIGGERS).find((word) => word.toLowerCase() === asked.toLowerCase()) ?? '')
      : ''
  if (on === '') {
    fail(`on must be one of: ${Object.keys(TRIGGERS).join(', ')}`)
    return null
  }

  const type = TRIGGERS[on]
  // A wait on a click, key codes on a hover: Figma's trigger simply has no such field, so it
  // would be dropped without a word — which is how somebody ends up believing in a delay that
  // never existed.
  if (link.after !== undefined && type !== 'AFTER_TIMEOUT') {
    fail(`after only applies to a timeout trigger, not to ${on}`)
    return null
  }
  if (link.delay !== undefined && !DELAYED.includes(type)) {
    fail(`delay only applies to mouseEnter, mouseLeave, mouseUp and mouseDown, not to ${on}`)
    return null
  }
  if (link.keys !== undefined && type !== 'ON_KEY_DOWN') {
    fail(`keys only applies to keyDown, not to ${on}`)
    return null
  }

  const after = link.after === undefined ? DEFAULT_TIMEOUT : link.after
  if (type === 'AFTER_TIMEOUT' && (typeof after !== 'number' || !Number.isFinite(after) || after <= 0)) {
    fail('after must be a number of seconds greater than 0')
    return null
  }
  const delay = link.delay === undefined ? 0 : link.delay
  if (DELAYED.includes(type) && (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0)) {
    fail('delay must be a number of seconds >= 0')
    return null
  }
  if (type === 'ON_KEY_DOWN') {
    const keys = link.keys
    if (!Array.isArray(keys) || keys.length === 0 || keys.some((key) => typeof key !== 'number' || !Number.isInteger(key))) {
      fail('keyDown needs keys: an array of key codes, e.g. [13] for Enter')
      return null
    }
  }

  // Seconds in, milliseconds out. Figma stores a trigger's `timeout` and `delay` in
  // milliseconds and a transition's `duration` in seconds — its own documentation says the first
  // and its own example shows the second (0.20000000298023224). A vocabulary that passed that
  // inconsistency on would have callers writing 2 for two seconds in one field and 2000 in the
  // next; here everything is seconds and the conversion happens once.
  if (type === 'AFTER_TIMEOUT') return { type, timeout: (after as number) * 1000 } as Trigger
  if (type === 'ON_KEY_DOWN') return { type, device: 'KEYBOARD', keyCodes: link.keys as number[] } as Trigger
  if (DELAYED.includes(type)) {
    // Just the delay, in milliseconds. The typings AND the documentation put a
    // `deprecatedVersion` flag on MOUSE_ENTER / MOUSE_LEAVE, and the runtime that ships today
    // refuses it outright:
    //   Unrecognized key(s) in object: 'deprecatedVersion' at [0].trigger
    // Found by the first hover link built in Figma. The docs are ahead of the host, not behind.
    return { type, delay: (delay as number) * 1000 } as Trigger
  }
  return { type } as Trigger
}

/** The going-somewhere half, including the two places that are not a node. */
function planNavigation(
  link: Record<string, unknown>,
  fail: (message: string) => void,
  destinations: string[]
): PlannedAction | null {
  if (typeof link.to !== 'string' || link.to.trim() === '') {
    fail('to must be a node id, "back" or "close"')
    return null
  }
  const to = link.to.trim()
  const target = to.toLowerCase()
  if (target === 'back') return { kind: 'back' }
  if (target === 'close') return { kind: 'close' }

  const navigation = link.as === undefined ? 'NAVIGATE' : link.as
  if (typeof navigation !== 'string' || !NAVIGATIONS.includes(normaliseEnum(navigation))) {
    fail(`as must be one of: ${NAVIGATIONS.join(', ')}`)
    return null
  }
  const duration = link.duration === undefined ? DEFAULT_DURATION : link.duration
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > 10) {
    fail('duration must be a number of seconds between 0 and 10')
    return null
  }

  const easing = buildEasing(link, fail)
  if (easing === null) return null

  const animation = link.animation === undefined ? 'INSTANT' : link.animation
  if (typeof animation !== 'string') {
    fail('animation must be a string')
    return null
  }
  if (link.matchLayers !== undefined && typeof link.matchLayers !== 'boolean') {
    fail('matchLayers must be true or false')
    return null
  }
  const transition = buildTransition(normaliseEnum(animation), duration, easing, link.matchLayers === true)
  if (transition === undefined) {
    fail(
      `animation must be one of: ${SIMPLE_ANIMATIONS.join(', ')}, or ` +
        `${DIRECTIONAL_ANIMATIONS.join('/')} with _${DIRECTIONS.join('/_')}`
    )
    return null
  }

  for (const flag of ['resetScroll', 'resetVideo', 'resetInteractive'] as const) {
    if (link[flag] !== undefined && typeof link[flag] !== 'boolean') {
      fail(`${flag} must be true or false`)
      return null
    }
  }

  destinations.push(to)
  return {
    kind: 'node',
    destinationId: to,
    navigation: normaliseEnum(navigation) as Navigation,
    transition,
    ...(typeof link.resetScroll === 'boolean' ? { resetScroll: link.resetScroll } : {}),
    ...(typeof link.resetVideo === 'boolean' ? { resetVideo: link.resetVideo } : {}),
    ...(typeof link.resetInteractive === 'boolean' ? { resetInteractive: link.resetInteractive } : {}),
  }
}

/**
 * The inverse: reactions as the one line a caller could have written.
 *
 * A read that answers with Figma's own five nested objects per link is a read nobody can act on
 * — and the agent channel's digest would summarise it away long before it arrived.
 */
/**
 * The shape of a conditional, as the sentence somebody wrote.
 *
 * Figma does not keep an "else if" as a third block: it stores a two-block conditional whose
 * else contains another conditional, and reading only the top level reported three branches back
 * as two — a caller seeing less than they wrote and wondering what was dropped. So the walk
 * follows that nesting and counts the branches a person would count.
 */
async function describeBranches(
  blocks: readonly ConditionalBlock[],
  nameOf?: (id: string, withinCollection?: string) => Promise<string | null>,
  depth = 0
): Promise<string> {
  const parts: string[] = []
  for (const [index, block] of blocks.entries()) {
    const inside: string[] = []
    for (const action of block.actions) inside.push(await describeAction(action, nameOf, depth + 1))
    const label = block.condition ? (index === 0 && depth === 0 ? 'if' : 'else if') : 'else'
    parts.push(`${label} {${inside.join(' · ') || 'nothing'}}`)
  }
  return parts.join(' ')
}

/** Figma keeps these as 32-bit floats, so a duration set to 0.6 reads back as
 * 0.6000000238418579 — noise in every line that quotes one. */
function seconds(value: number): string {
  return `${Math.round(value * 1000) / 1000}s`
}

export async function describeLinks(
  reactions: readonly Reaction[],
  /** Turns an id into a name. A mode is asked for with the collection it belongs to, since its
   * id means nothing on its own. */
  nameOf?: (id: string, withinCollection?: string) => Promise<string | null>
): Promise<string> {
  const spelling: Record<string, string> = {}
  for (const [word, type] of Object.entries(TRIGGERS)) spelling[type] = word

  const parts: string[] = []
  for (const reaction of reactions) {
    const trigger = reaction.trigger
    let on = trigger ? spelling[trigger.type] ?? trigger.type.toLowerCase() : 'nothing'
    // The wait is the whole of what a timeout link says; a bare "timeout" hides it. Same for the
    // keys of a key trigger and the delay of a mouse one.
    if (trigger) {
      // Back to seconds on the way out, for the same reason they went in that way.
      if (trigger.type === 'AFTER_TIMEOUT') on = `${on} ${seconds(trigger.timeout / 1000)}`
      else if (trigger.type === 'ON_KEY_DOWN') on = `${on} [${(trigger.keyCodes ?? []).join(',')}]`
      else if ('delay' in trigger && trigger.delay) on = `${on} ${seconds(trigger.delay / 1000)}`
    }
    const actions = reaction.actions ?? (reaction.action ? [reaction.action] : [])
    for (const action of actions) parts.push(`${on} → ${await describeAction(action, nameOf)}`)
  }
  return parts.join(' · ')
}

/** One action, without the trigger in front of it — so a branch reads the same way a link does. */
async function describeAction(
  action: Action,
  nameOf?: (id: string, withinCollection?: string) => Promise<string | null>,
  depth = 0
): Promise<string> {
  if (action.type === 'BACK' || action.type === 'CLOSE') return action.type.toLowerCase()
  if (action.type === 'URL') return `open ${action.url}`

  if (action.type === 'SET_VARIABLE') {
    // The id is no use to anyone reading a report, so the caller may hand over a lookup — the
    // same trade the paints make.
    const named = action.variableId && nameOf ? await nameOf(action.variableId) : null
    const value = action.variableValue?.value
    const shown =
      value !== null && typeof value === 'object' && 'id' in (value as object)
        ? `var:${(nameOf ? await nameOf((value as { id: string }).id) : null) ?? (value as { id: string }).id}`
        : JSON.stringify(value)
    return `set ${named ?? action.variableId} = ${shown}`
  }

  if (action.type === 'SET_VARIABLE_MODE') {
    const collection = action.variableCollectionId
    const named = collection && nameOf ? await nameOf(collection) : null
    const mode = action.variableModeId && nameOf ? await nameOf(action.variableModeId, collection ?? undefined) : null
    return `mode ${named ?? collection} = ${mode ?? action.variableModeId}`
  }

  if (action.type === 'CONDITIONAL') return describeBranches(action.conditionalBlocks, nameOf, depth)
  if (action.type !== 'NODE') return action.type.toLowerCase()

  const transition = action.transition
  const named = transition
    ? `${transition.type}${'direction' in transition ? `_${transition.direction}` : ''} ${seconds(transition.duration)}` +
      `${transition.easing.type === DEFAULT_EASING ? '' : ` ${transition.easing.type}`}` +
      `${'matchLayers' in transition && transition.matchLayers ? ' +match' : ''}`
    : 'INSTANT'
  const navigation = action.navigation === 'NAVIGATE' ? '' : ` (${action.navigation})`
  return `${action.destinationId ?? '?'}${navigation}${named === 'INSTANT' ? '' : ` ${named}`}`
}

/**
 * The curve, from a name, four numbers or a spring.
 *
 * `null` when something was wrong — the problem has been recorded by then. Naming both a curve
 * and numbers is refused rather than resolved: which one the caller meant is a guess, and a
 * wrong guess here is invisible until someone plays the prototype.
 */
export function buildEasing(link: Record<string, unknown>, fail: (message: string) => void): Easing | null {
  const named = link.easing === undefined ? null : normaliseEnum(String(link.easing))
  const custom = [link.bezier !== undefined ? 'bezier' : '', link.spring !== undefined ? 'spring' : ''].filter(Boolean)

  if (custom.length > 1) {
    fail('name either a bezier or a spring, not both')
    return null
  }
  if (custom.length === 1 && named && named !== `CUSTOM_${custom[0].toUpperCase()}` && named !== 'CUSTOM_CUBIC_BEZIER') {
    fail(`easing "${named}" and a ${custom[0]} say different things — pass one`)
    return null
  }

  if (link.bezier !== undefined) {
    const curve = link.bezier
    if (
      !Array.isArray(curve) ||
      curve.length !== 4 ||
      curve.some((one) => typeof one !== 'number' || !Number.isFinite(one))
    ) {
      fail('bezier must be [x1, y1, x2, y2]')
      return null
    }
    const [x1, y1, x2, y2] = curve as number[]
    return { type: 'CUSTOM_CUBIC_BEZIER', easingFunctionCubicBezier: { x1, y1, x2, y2 } }
  }

  if (link.spring !== undefined) {
    const spring = link.spring
    if (typeof spring !== 'object' || spring === null || Array.isArray(spring)) {
      fail('spring must be { mass, stiffness, damping }')
      return null
    }
    const values = spring as Record<string, unknown>
    for (const field of ['mass', 'stiffness', 'damping']) {
      if (typeof values[field] !== 'number' || !Number.isFinite(values[field] as number) || (values[field] as number) <= 0) {
        fail(`spring.${field} must be a number > 0`)
        return null
      }
    }
    if (values.initialVelocity !== undefined && typeof values.initialVelocity !== 'number') {
      fail('spring.initialVelocity must be a number')
      return null
    }
    return {
      type: 'CUSTOM_SPRING',
      easingFunctionSpring: {
        mass: values.mass as number,
        stiffness: values.stiffness as number,
        damping: values.damping as number,
        initialVelocity: (values.initialVelocity as number) ?? 0,
      },
    }
  }

  if (named === null) return { type: DEFAULT_EASING as Easing['type'] }
  if (!EASINGS.includes(named)) {
    fail(`easing must be one of: ${EASINGS.join(', ')} — or pass bezier / spring`)
    return null
  }
  return { type: named as Easing['type'] }
}

/** `undefined` for a name that is not an animation at all; `null` for INSTANT, which has none. */
function buildTransition(
  animation: string,
  duration: number,
  easing: Easing,
  matchLayers: boolean
): Transition | null | undefined {
  if (animation === 'INSTANT') return null
  if (SIMPLE_ANIMATIONS.includes(animation)) {
    return { type: animation as SimpleTransition['type'], easing, duration }
  }
  const cut = animation.lastIndexOf('_')
  const base = cut === -1 ? '' : animation.slice(0, cut)
  const direction = cut === -1 ? '' : animation.slice(cut + 1)
  if (!DIRECTIONAL_ANIMATIONS.includes(base) || !DIRECTIONS.includes(direction)) return undefined
  return {
    type: base as DirectionalTransition['type'],
    direction: direction as DirectionalTransition['direction'],
    matchLayers,
    easing,
    duration,
  }
}

/** Our words for flags Figma spells longer. */
const FIGMA_FLAG_NAMES: Readonly<Record<string, string>> = {
  contentsHidden: 'sectionContentsHidden',
  exposed: 'isExposedInstance',
}

const SHAPE_ENUMS: Readonly<Record<string, readonly string[]>> = {
  maskType: ['ALPHA', 'VECTOR', 'LUMINANCE'],
  booleanOperation: ['UNION', 'INTERSECT', 'SUBTRACT', 'EXCLUDE'],
  handleMirroring: ['NONE', 'ANGLE', 'ANGLE_AND_LENGTH'],
}

const DEGREES = Math.PI / 180

/**
 * An ellipse's arc in degrees, as Figma's own panel shows it — `arcData` stores radians, and
 * nobody writes `4.71238898` for three-quarters of a circle. Absent ends are a whole circle, the
 * way Figma's own default reads.
 */
export function planArc(raw: unknown): ArcData | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'must be { start?, end?, inner? }'
  const arc = raw as Record<string, unknown>
  for (const key of Object.keys(arc)) {
    if (!['start', 'end', 'inner'].includes(key)) return `: unknown key "${key}" — accepted: start, end, inner`
  }
  const start = arc.start ?? 0
  const end = arc.end ?? 360
  const inner = arc.inner ?? 0
  if (typeof start !== 'number' || !Number.isFinite(start)) return '.start must be a number of degrees'
  if (typeof end !== 'number' || !Number.isFinite(end)) return '.end must be a number of degrees'
  if (typeof inner !== 'number' || inner < 0 || inner > 1) return '.inner must be between 0 and 1'
  return { startingAngle: start * DEGREES, endingAngle: end * DEGREES, innerRadius: inner }
}

/** The arc back in the words `arc` takes, or nothing for a plain full ellipse. */
export function readArc(data: ArcData): { start?: number; end?: number; inner?: number } | null {
  const round = (value: number) => Math.round(value * 100) / 100
  const start = round(data.startingAngle / DEGREES)
  const end = round(data.endingAngle / DEGREES)
  const inner = round(data.innerRadius)
  const whole = Math.abs(end - start - 360) < 0.01
  if (whole && inner === 0) return null
  return { ...(start !== 0 ? { start } : {}), ...(end !== 360 ? { end } : {}), ...(inner !== 0 ? { inner } : {}) }
}

const EXPORT_FORMATS = ['PNG', 'JPG', 'SVG', 'PDF']
const EXPORT_KEYS = ['format', 'scale', 'width', 'height', 'suffix', 'contentsOnly', 'useAbsoluteBounds', 'colorProfile', 'svgOutlineText', 'svgIdAttribute', 'svgSimplifyStroke']

/**
 * Export presets, refused key by key rather than handed to Figma, whose validation names its own
 * internals ("Expected 'SCALE' | 'WIDTH' | 'HEIGHT'") instead of the word the caller wrote.
 */
export function planExports(raw: unknown): ExportSettings[] | string {
  if (!Array.isArray(raw)) return ' must be a list of presets — "SVG", or { format: "PNG", scale: 2, suffix: "@2x" }'
  const out: ExportSettings[] = []
  for (const [index, one] of raw.entries()) {
    const at = `[${index}]`
    const spec = (typeof one === 'string' ? { format: one } : one) as Record<string, unknown> | null
    if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return `${at} must be a format or { format, … }`
    for (const key of Object.keys(spec)) if (!EXPORT_KEYS.includes(key)) return `${at}: unknown key "${key}" — accepted: ${EXPORT_KEYS.join(', ')}`
    const format = typeof spec.format === 'string' ? spec.format.toUpperCase().replace('JPEG', 'JPG') : ''
    if (!EXPORT_FORMATS.includes(format)) return `${at}.format must be one of: ${EXPORT_FORMATS.join(', ')}`
    const sizing = (['scale', 'width', 'height'] as const).filter((key) => spec[key] !== undefined)
    if (sizing.length > 1) return `${at}: give one of scale, width or height, not ${sizing.join(' and ')}`
    if (sizing.length === 1 && (format === 'SVG' || format === 'PDF')) return `${at}: a ${format} is vector — it takes no ${sizing[0]}`
    const amount = sizing.length === 1 ? spec[sizing[0]] : undefined
    if (amount !== undefined && (typeof amount !== 'number' || amount <= 0)) return `${at}.${sizing[0]} must be a number > 0`
    for (const flag of ['contentsOnly', 'useAbsoluteBounds', 'svgOutlineText', 'svgIdAttribute', 'svgSimplifyStroke']) {
      if (spec[flag] !== undefined && typeof spec[flag] !== 'boolean') return `${at}.${flag} must be true or false`
      if (spec[flag] !== undefined && flag.startsWith('svg') && format !== 'SVG') return `${at}.${flag} is an SVG setting`
    }
    if (spec.suffix !== undefined && typeof spec.suffix !== 'string') return `${at}.suffix must be text`
    if (spec.colorProfile !== undefined && !['DOCUMENT', 'SRGB', 'DISPLAY_P3_V4'].includes(String(spec.colorProfile))) {
      return `${at}.colorProfile must be DOCUMENT, SRGB or DISPLAY_P3_V4`
    }
    const preset: Record<string, unknown> = { format }
    if (amount !== undefined) preset.constraint = { type: sizing[0].toUpperCase(), value: amount }
    for (const key of ['suffix', 'contentsOnly', 'useAbsoluteBounds', 'colorProfile', 'svgOutlineText', 'svgIdAttribute', 'svgSimplifyStroke']) {
      if (spec[key] !== undefined) preset[key] = spec[key]
    }
    out.push(preset as unknown as ExportSettings)
  }
  return out
}

/** What Figma puts in a preset when nobody said otherwise — only a departure from it is news. */
const EXPORT_DEFAULTS: Readonly<Record<string, unknown>> = {
  suffix: '',
  contentsOnly: true,
  useAbsoluteBounds: false,
  colorProfile: 'DOCUMENT',
  svgOutlineText: true,
  svgIdAttribute: false,
  svgSimplifyStroke: true,
}

/** Export presets back in the words `exports` takes: a bare format when that is all there is. */
export function readExports(settings: ReadonlyArray<ExportSettings>): Array<string | Record<string, unknown>> {
  return settings.map((setting) => {
    const bag = setting as unknown as Record<string, unknown>
    const out: Record<string, unknown> = { format: setting.format }
    const constraint = bag.constraint as { type: string; value: number } | undefined
    if (constraint && !(constraint.type === 'SCALE' && constraint.value === 1)) out[constraint.type.toLowerCase()] = constraint.value
    for (const [key, fallback] of Object.entries(EXPORT_DEFAULTS)) {
      if (bag[key] !== undefined && bag[key] !== fallback) out[key] = bag[key]
    }
    return Object.keys(out).length === 1 ? setting.format : out
  })
}

/** Past this, a network is reported as a count: a read is for reading, and an icon is not 200 points. */
export const NETWORK_READ_LIMIT = 200

/**
 * A vector network in the words `network` takes — the short forms where they say everything, so a
 * triangle reads as `[[0,0],[80,0],[40,70]]` and not as three objects of defaults. It used to read
 * as "13 point(s), 13 segment(s)" only, and a copied vector came out empty.
 */
export function readNetwork(network: VectorNetwork): Record<string, unknown> {
  const round = (value: number) => Math.round(value * 1000) / 1000
  const vertices = network.vertices.map((vertex) => {
    const extra = {
      ...(vertex.strokeCap && vertex.strokeCap !== 'NONE' ? { cap: vertex.strokeCap } : {}),
      ...(vertex.strokeJoin && vertex.strokeJoin !== 'MITER' ? { join: vertex.strokeJoin } : {}),
      ...(vertex.cornerRadius ? { cornerRadius: round(vertex.cornerRadius) } : {}),
      ...(vertex.handleMirroring && vertex.handleMirroring !== 'NONE' ? { mirror: vertex.handleMirroring } : {}),
    }
    return Object.keys(extra).length === 0 ? [round(vertex.x), round(vertex.y)] : { x: round(vertex.x), y: round(vertex.y), ...extra }
  })
  const segments = network.segments.map((segment) => {
    const bent = [segment.tangentStart, segment.tangentEnd].some((tangent) => tangent && (tangent.x !== 0 || tangent.y !== 0))
    if (!bent) return [segment.start, segment.end]
    return {
      start: segment.start,
      end: segment.end,
      curve: [
        round(segment.tangentStart?.x ?? 0),
        round(segment.tangentStart?.y ?? 0),
        round(segment.tangentEnd?.x ?? 0),
        round(segment.tangentEnd?.y ?? 0),
      ],
    }
  })
  const regions = (network.regions ?? []).map((region) => ({
    loops: region.loops.map((loop) => [...loop]),
    ...(region.windingRule === 'EVENODD' ? { windingRule: 'EVENODD' } : {}),
  }))
  return { vertices, segments, ...(regions.length > 0 ? { regions } : {}) }
}

const DECORATIONS = ['NONE', 'UNDERLINE', 'STRIKETHROUGH']
const TEXT_CASES = ['ORIGINAL', 'UPPER', 'LOWER', 'TITLE']
const RUN_KEYS = [
  'from',
  'to',
  'match',
  'fontName',
  'fontSize',
  'fill',
  'textDecoration',
  'textCase',
  'textWrap',
  'letterSpacing',
  'lineHeight',
  'link',
  'textStyle',
  'fillStyle',
  'list',
  'indent',
  'listSpacing',
  'paragraphSpacing',
  'paragraphIndent',
  'decoration',
  'bind',
]

/** The text fields Figma binds per range, and the kind of variable each takes. */
export const RANGE_BINDABLE: Readonly<Record<string, 'FLOAT' | 'STRING'>> = {
  fontFamily: 'STRING',
  fontStyle: 'STRING',
  fontWeight: 'FLOAT',
  fontSize: 'FLOAT',
  letterSpacing: 'FLOAT',
  lineHeight: 'FLOAT',
  paragraphSpacing: 'FLOAT',
  paragraphIndent: 'FLOAT',
}

/** Every property Dev Mode can pin beside a note — the list the API takes, in its own order. */
export const ANNOTATION_PROPERTIES = [
  'width', 'height', 'maxWidth', 'minWidth', 'maxHeight', 'minHeight',
  'fills', 'strokes', 'effects', 'strokeWeight', 'cornerRadius',
  'textStyleId', 'textAlignHorizontal', 'fontFamily', 'fontStyle', 'fontSize', 'fontWeight',
  'lineHeight', 'letterSpacing', 'itemSpacing', 'padding', 'layoutMode', 'alignItems', 'opacity',
  'mainComponent', 'gridRowGap', 'gridColumnGap', 'gridRowCount', 'gridColumnCount',
  'gridRowAnchorIndex', 'gridColumnAnchorIndex', 'gridRowSpan', 'gridColumnSpan',
]

const LIST_TYPES = ['ORDERED', 'UNORDERED', 'NONE']

/** Validates the shape of each run; which characters it covers is decided against the text
 * itself, at apply time, by {@link resolveRanges}. */
function planRuns(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (!Array.isArray(raw)) {
    problems.push(`${where} must be an array of { from, to } or { match } runs`)
    return null
  }

  const runs: TextRun[] = []
  for (const [index, entry] of raw.entries()) {
    const at = `${where}[${index}]`
    const fail = (message: string) => problems.push(`${at}: ${message}`)
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail('must be an object')
      continue
    }
    const run = entry as Record<string, unknown>
    for (const key of Object.keys(run)) {
      if (!RUN_KEYS.includes(key)) fail(`unknown key "${key}" — accepted: ${RUN_KEYS.join(', ')}`)
    }

    const hasRange = run.from !== undefined || run.to !== undefined
    if (run.match !== undefined && hasRange) {
      fail('name either a match or a from/to range, not both')
      continue
    }
    if (run.match !== undefined) {
      if (typeof run.match !== 'string' || run.match === '') {
        fail('match must be a non-empty string')
        continue
      }
    } else {
      const from = run.from
      const to = run.to
      if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) {
        fail('from must be a whole number >= 0')
        continue
      }
      if (typeof to !== 'number' || !Number.isInteger(to) || to <= from) {
        fail('to must be a whole number greater than from')
        continue
      }
    }

    let bad = false
    const check = (key: string, ok: boolean, message: string) => {
      if (run[key] !== undefined && !ok) {
        fail(message)
        bad = true
      }
    }
    let font: FontSpec | null = null
    if (run.fontName !== undefined) {
      font = planFont(run.fontName, 'fontName', (message) => {
        fail(message)
        bad = true
      })
    }
    check('fontSize', typeof run.fontSize === 'number' && run.fontSize > 0, 'fontSize must be a number > 0')
    check(
      'letterSpacing',
      measure(run.letterSpacing) !== null,
      'letterSpacing must be a number of pixels or a percentage like "5%"'
    )
    check(
      'lineHeight',
      run.lineHeight === 'AUTO' || (measure(run.lineHeight)?.value ?? 0) > 0,
      'lineHeight must be a positive number of pixels, a percentage like "150%", or "AUTO"'
    )
    check(
      'textDecoration',
      typeof run.textDecoration === 'string' && DECORATIONS.includes(run.textDecoration),
      `textDecoration must be one of: ${DECORATIONS.join(', ')}`
    )
    check(
      'textCase',
      typeof run.textCase === 'string' && TEXT_CASES.includes(run.textCase),
      `textCase must be one of: ${TEXT_CASES.join(', ')}`
    )
    check(
      'textWrap',
      typeof run.textWrap === 'string' && BLEND_FREE_ENUMS.textWrap.includes(run.textWrap),
      `textWrap must be one of: ${BLEND_FREE_ENUMS.textWrap.join(', ')}`
    )
    check('link', typeof run.link === 'string' || run.link === null, 'link must be a URL, or null to remove one')
    for (const key of ['textStyle', 'fillStyle'] as const) {
      check(key, typeof run[key] === 'string' && (run[key] as string).trim() !== '', `${key} must be a style name or id`)
    }
    check('list', typeof run.list === 'string' && LIST_TYPES.includes(run.list), `list must be one of: ${LIST_TYPES.join(', ')}`)
    if (run.decoration !== undefined) {
      const planned = planDecoration(run.decoration)
      if ('problem' in planned) {
        fail(`decoration ${planned.problem}`)
        bad = true
      }
    }
    check('indent', typeof run.indent === 'number' && Number.isInteger(run.indent) && run.indent >= 0, 'indent must be a whole number >= 0')
    if (run.bind !== undefined) {
      const bind = run.bind
      const ok =
        typeof bind === 'object' &&
        bind !== null &&
        !Array.isArray(bind) &&
        Object.keys(bind).length > 0 &&
        Object.entries(bind).every(([field, ref]) => field in RANGE_BINDABLE && ((typeof ref === 'string' && ref.trim() !== '') || ref === null))
      check('bind', ok, `bind must be { field: "variable" | null } with fields from: ${Object.keys(RANGE_BINDABLE).join(', ')}`)
    }
    for (const key of ['listSpacing', 'paragraphSpacing', 'paragraphIndent'] as const) {
      check(key, typeof run[key] === 'number' && Number.isFinite(run[key]) && (run[key] as number) >= 0, `${key} must be a number of pixels >= 0`)
    }
    if (run.fill !== undefined) {
      const problem = paintProblem(normalisePaint(run.fill))
      if (problem) {
        fail(`fill: ${problem}`)
        bad = true
      }
    }
    if (bad) continue

    const styling = Object.keys(run).filter((key) => !['from', 'to', 'match'].includes(key))
    if (styling.length === 0) {
      fail('a run that sets nothing styles nothing — say what should change')
      continue
    }

    // Copied rather than cast: the run carries the caller's own object, and normalising a paint
    // in place would rewrite the message that was handed to us.
    runs.push({
      ...(run as TextRun),
      ...(font ? { fontName: font } : {}),
      ...(run.fill === undefined ? {} : { fill: normalisePaint(run.fill) as PaintRef }),
    })
  }

  return { step: 'runs', runs }
}

/**
 * Which characters a run covers, given the text it is applied to.
 *
 * Pure, and separate from the applier, because this is the half that can be wrong in ways nobody
 * would see: a range past the end of the string, a match that appears twice, a match that appears
 * not at all.
 */
export function resolveRanges(characters: string, run: TextRun): { ranges: Array<[number, number]>; problem?: string } {
  if (run.match !== undefined) {
    const ranges: Array<[number, number]> = []
    let at = characters.indexOf(run.match)
    while (at !== -1) {
      ranges.push([at, at + run.match.length])
      at = characters.indexOf(run.match, at + run.match.length)
    }
    if (ranges.length === 0) return { ranges: [], problem: `"${run.match}" is not in this text` }
    return { ranges }
  }

  const from = run.from as number
  const to = run.to as number
  if (from >= characters.length) {
    return { ranges: [], problem: `from ${from} is past the end of ${characters.length} character(s)` }
  }
  // A `to` past the end is clamped rather than refused: "from 8 to the end" is a reasonable thing
  // to mean, and the alternative is making every caller count characters first.
  return { ranges: [[from, Math.min(to, characters.length)]] }
}

/**
 * Shadows and blurs, expanded into Figma's `Effect`s.
 *
 * Figma spells a shadow as a colour with an alpha, a vector, a radius, a spread, a blend mode and
 * a visibility — six fields, of which a caller means two. So the defaults are the ones a designer
 * would reach for (black at a quarter, four down, eight of blur) and the rest is named only when
 * it differs. `[]` removes what a node has, for the same reason `links: []` does.
 */
/** `[x, y]` as Figma holds it, or nothing and a sentence saying why. */
function pointOf(value: unknown, where: string, problems: string[]): { x: number; y: number } | null {
  if (value === undefined) return null
  if (!Array.isArray(value) || value.length !== 2 || value.some((one) => typeof one !== 'number')) {
    problems.push(`${where} must be [x, y]`)
    return null
  }
  return { x: value[0] as number, y: value[1] as number }
}

/** A colour with its alpha, the way an effect takes one. */
function colourOf(value: unknown, fallback: string, where: string, problems: string[]): RGBA | null {
  const input = value === undefined ? fallback : value
  if (!isColourInput(input)) {
    problems.push(`${where} must be a ${COLOUR_WORDS}`)
    return null
  }
  const colour = colourFrom(input)
  if (!colour) problems.push(`${where}: ${JSON.stringify(input)} is not a colour Figma can read`)
  return colour
}

function planEffects(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (!Array.isArray(raw)) {
    problems.push(`${where} must be an array of shadows and blurs — [] removes them`)
    return null
  }

  const effects: Effect[] = []
  const bind: Array<{ index: number; field: string; variable: string }> = []
  const summary: string[] = []

  for (const [index, entry] of raw.entries()) {
    const at = `${where}[${index}]`
    const fail = (message: string) => problems.push(`${at}: ${message}`)
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail('must be { shadow } or { blur }')
      continue
    }
    const spec = entry as Record<string, unknown>

    /** A number, or the name of a variable to bind to that field afterwards. */
    const measure = (value: unknown, fallback: number, field: string, label: string): number | null => {
      if (value === undefined) return fallback
      if (typeof value === 'number' && Number.isFinite(value)) return value
      const named = value as { variable?: unknown }
      if (typeof named?.variable === 'string' && named.variable.trim() !== '') {
        bind.push({ index: effects.length, field, variable: named.variable.trim() })
        // Figma wants a number in the effect whatever happens; the binding replaces it.
        return fallback
      }
      fail(`${label} must be a number or { variable }`)
      return null
    }

    if (typeof spec.shader === 'string') {
      const problem = shaderProblem(spec)
      if (problem) {
        fail(problem)
        continue
      }
      effects.push({
        type: 'SHADER',
        id: spec.shader.trim(),
        visible: spec.visible !== false,
        ...(spec.properties ? { properties: spec.properties as ShaderEffect['properties'] } : {}),
      } as Effect)
      summary.push(`shader ${spec.shader.trim()}`)
      continue
    }

    if (typeof spec.blur === 'string') {
      const kind = spec.blur.toLowerCase()
      if (kind !== 'layer' && kind !== 'background' && kind !== 'progressive') {
        fail('blur must be "layer", "background" or "progressive"')
        continue
      }
      const radius = measure(spec.radius, 0, 'radius', 'radius')
      if (radius === null) continue
      if (spec.radius === undefined) {
        fail('radius must be a number >= 0')
        continue
      }
      // A progressive blur fades from one point of the layer to another, so it carries the two
      // points as well as the radius; without them Figma has nothing to fade along.
      if (kind === 'progressive') {
        const from = pointOf(spec.from, `${at}.from`, problems) ?? { x: 0, y: 0 }
        const to = pointOf(spec.to, `${at}.to`, problems) ?? { x: 0, y: 1 }
        effects.push({
          type: 'LAYER_BLUR',
          blurType: 'PROGRESSIVE',
          radius,
          startRadius: typeof spec.startRadius === 'number' ? spec.startRadius : 0,
          startOffset: from,
          endOffset: to,
          visible: spec.visible !== false,
        } as unknown as Effect)
        summary.push(`progressive blur ${radius}`)
        continue
      }
      effects.push({
        type: kind === 'layer' ? 'LAYER_BLUR' : 'BACKGROUND_BLUR',
        blurType: 'NORMAL',
        radius,
        visible: spec.visible !== false,
      } as Effect)
      summary.push(`${kind} blur ${radius}`)
      continue
    }

    if (typeof spec.noise === 'string') {
      const kinds: Record<string, string> = { mono: 'MONOTONE', duo: 'DUOTONE', multi: 'MULTITONE' }
      const noiseType = kinds[spec.noise.toLowerCase()]
      if (!noiseType) {
        fail('noise must be "mono", "duo" or "multi"')
        continue
      }
      const colour = colourOf(spec.color, '#000000', `${at}.color`, problems)
      if (!colour) continue
      const second = noiseType === 'DUOTONE' ? colourOf(spec.second, '#FFFFFF', `${at}.second`, problems) : null
      if (noiseType === 'DUOTONE' && !second) continue
      const grain = grainSize(spec.size)
      if (!grain) {
        fail('size must be a number of pixels, or [x, y] for grain stretched one way')
        continue
      }
      effects.push({
        type: 'NOISE',
        noiseType,
        color: colour,
        ...(second ? { secondaryColor: second } : {}),
        ...grain,
        density: typeof spec.density === 'number' ? spec.density : 0.5,
        ...(noiseType === 'MULTITONE' ? { opacity: typeof spec.opacity === 'number' ? spec.opacity : 1 } : {}),
        visible: spec.visible !== false,
      } as unknown as Effect)
      summary.push(`${spec.noise} noise`)
      continue
    }

    if (typeof spec.texture === 'number') {
      const grain = grainSize(spec.size)
      if (!grain) {
        fail('size must be a number of pixels, or [x, y] for grain stretched one way')
        continue
      }
      effects.push({
        type: 'TEXTURE',
        radius: spec.texture,
        ...grain,
        clipToShape: spec.clip !== false,
        visible: spec.visible !== false,
      } as unknown as Effect)
      summary.push(`texture ${spec.texture}`)
      continue
    }

    if (typeof spec.glass === 'number') {
      effects.push({
        type: 'GLASS',
        radius: spec.glass,
        depth: typeof spec.depth === 'number' ? spec.depth : 0,
        refraction: typeof spec.refraction === 'number' ? spec.refraction : 0,
        dispersion: typeof spec.dispersion === 'number' ? spec.dispersion : 0,
        lightAngle: typeof spec.lightAngle === 'number' ? spec.lightAngle : 0,
        lightIntensity: typeof spec.lightIntensity === 'number' ? spec.lightIntensity : 0,
        visible: spec.visible !== false,
      } as unknown as Effect)
      summary.push(`glass ${spec.glass}`)
      continue
    }

    if (typeof spec.shadow !== 'string') {
      fail('must carry one of: shadow, blur, noise, texture, glass, shader')
      continue
    }
    const kind = spec.shadow.toLowerCase()
    if (kind !== 'drop' && kind !== 'inner') {
      fail('shadow must be "drop" or "inner"')
      continue
    }
    for (const unknownKey of Object.keys(spec)) {
      if (!['shadow', 'color', 'opacity', 'offset', 'radius', 'spread', 'visible'].includes(unknownKey)) {
        fail(`unknown key "${unknownKey}" — accepted: shadow, color, opacity, offset, radius, spread, visible`)
      }
    }

    let input: unknown = '#000000'
    const named = spec.color as { variable?: unknown } | undefined
    if (typeof named?.variable === 'string' && named.variable.trim() !== '') {
      bind.push({ index: effects.length, field: 'color', variable: named.variable.trim() })
    } else if (spec.color !== undefined) {
      if (!isColourInput(spec.color)) {
        fail(`color must be a ${COLOUR_WORDS}, or { variable }`)
        continue
      }
      input = spec.color
    }
    const rgb = colourFrom(input)
    if (!rgb) {
      fail(`${JSON.stringify(input)} is not a colour`)
      continue
    }
    const alpha = spec.opacity === undefined ? 0.25 : spec.opacity
    if (typeof alpha !== 'number' || alpha < 0 || alpha > 1) {
      fail('opacity must be between 0 and 1')
      continue
    }
    const offset = spec.offset === undefined ? [0, 4] : spec.offset
    if (!Array.isArray(offset) || offset.length !== 2) {
      fail('offset must be [x, y]')
      continue
    }
    const x = measure(offset[0], 0, 'offsetX', 'offset[0]')
    const y = measure(offset[1], 4, 'offsetY', 'offset[1]')
    const radius = measure(spec.radius, 8, 'radius', 'radius')
    const spread = measure(spec.spread, 0, 'spread', 'spread')
    if (x === null || y === null || radius === null || spread === null) continue

    effects.push({
      type: kind === 'drop' ? 'DROP_SHADOW' : 'INNER_SHADOW',
      color: { ...rgb, a: alpha },
      offset: { x, y },
      radius,
      spread,
      visible: spec.visible !== false,
      blendMode: 'NORMAL',
    } as Effect)
    summary.push(
      `${kind} shadow ${typeof input === 'string' ? input : JSON.stringify(input)}${alpha === 1 ? '' : ` @${alpha}`} ${x},${y} blur ${radius}${spread ? ` spread ${spread}` : ''}`
    )
  }

  return { step: 'effects', effects, bind, summary: summary.join(' · ') || 'none' }
}

/**
 * Animation styles, checked as far as they can be and no further.
 *
 * Which settings a style takes is Figma's business and it says so in MOTION_STYLES — a prop is
 * accepted if it is something Figma can hold: a string, a number, a boolean, `{ variable }` to
 * follow a token, or, for the one prop every style calls `easing`, the same curve vocabulary the
 * prototype links use.
 */
/**
 * Figma's names for the things that can move, against the words this vocabulary already uses for
 * them. Anything not here is not animatable, and the refusal says so with the whole list — there
 * are thirty and no one will guess `STACK_COUNTER_SPACING`.
 */
const KEYFRAME_FIELDS: Readonly<Record<string, string>> = {
  opacity: 'OPACITY',
  x: 'TRANSLATION_X',
  y: 'TRANSLATION_Y',
  move: 'TRANSLATION_XY',
  rotation: 'ROTATION',
  scaleX: 'SCALE_X',
  scaleY: 'SCALE_Y',
  scale: 'SCALE_XY',
  width: 'WIDTH',
  height: 'HEIGHT',
  cornerRadius: 'CORNER_RADIUS',
  topLeftRadius: 'RECTANGLE_TOP_LEFT_CORNER_RADIUS',
  topRightRadius: 'RECTANGLE_TOP_RIGHT_CORNER_RADIUS',
  bottomLeftRadius: 'RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS',
  bottomRightRadius: 'RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS',
  strokeWeight: 'STROKE_WEIGHT',
  strokeTop: 'BORDER_TOP_WEIGHT',
  strokeBottom: 'BORDER_BOTTOM_WEIGHT',
  strokeLeft: 'BORDER_LEFT_WEIGHT',
  strokeRight: 'BORDER_RIGHT_WEIGHT',
  gap: 'STACK_SPACING',
  wrapGap: 'STACK_COUNTER_SPACING',
  paddingLeft: 'STACK_PADDING_LEFT',
  paddingTop: 'STACK_PADDING_TOP',
  paddingRight: 'STACK_PADDING_RIGHT',
  paddingBottom: 'STACK_PADDING_BOTTOM',
  rowGap: 'GRID_ROW_GAP',
  columnGap: 'GRID_COLUMN_GAP',
  trimStart: 'PATH_TRIM_START',
  trimEnd: 'PATH_TRIM_END',
  // 3D (beta, typings 1.143.0): degrees for the rotations, pixels for depth and perspective.
  ...SPACE_3D_KEYFRAME_FIELDS,
}

/** A pair moves as a vector; everything else is one number. */
const VECTOR_FIELDS = ['TRANSLATION_XY', 'SCALE_XY']

/** The `at` list of one track as Figma's keyframes — the same for a layer's property and a shader's setting. */
function planFrames(
  frames: unknown[],
  at: string,
  valueOf: (value: unknown, at: string) => unknown | null,
  problems: string[]
): unknown[] {
  const keyframes: unknown[] = []
  for (const [k, frame] of frames.entries()) {
    const spot = `${at}.at[${k}]`
    const asked = frame as { time?: unknown; value?: unknown; easing?: unknown; bezier?: unknown }
    // "playhead" is wherever the designer has parked the timeline (Update 132) — the way a
    // keyframe is placed by hand, and the one time a caller cannot know without asking.
    let time = asked?.time
    if (time === 'playhead') {
      time = playheadPosition()
      if (time === undefined) {
        problems.push(`${spot}.time is "playhead", but no Motion timeline is open — there is no playhead to read`)
        continue
      }
    }
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) {
      problems.push(`${spot}.time must be a number of seconds from the start, or "playhead"`)
      continue
    }
    const value = valueOf(asked.value, `${spot}.value`)
    if (value === null) continue
    const easing = asked.easing === undefined && asked.bezier === undefined
      ? null
      : buildEasing(asked as Record<string, unknown>, (message) => problems.push(`${spot}: ${message}`))
    keyframes.push({
      timelinePosition: time,
      value,
      ...(easing ? { easing } : {}),
    })
  }
  return keyframes
}

const SHADER_STACKS = { fill: 'fills', fills: 'fills', stroke: 'strokes', strokes: 'strokes', effect: 'effects', effects: 'effects' } as const

/** A shader setting's value, typed by its shape — the plan cannot know what the setting is. */
function shaderValue(value: unknown, at: string, problems: string[]): unknown | null {
  if (typeof value === 'number' && Number.isFinite(value)) return { type: 'FLOAT', value }
  if (typeof value === 'boolean') return { type: 'BOOL', value }
  if (typeof value === 'string') {
    const colour = keyframeColour(value, colourFrom)
    if (colour) return { type: 'COLOR', value: colour }
  }
  const held = value as { x?: unknown; y?: unknown; r?: unknown; g?: unknown; b?: unknown; a?: unknown } | null
  if (held && typeof held === 'object') {
    if (typeof held.x === 'number' && typeof held.y === 'number') return { type: 'VECTOR', value: { x: held.x, y: held.y } }
    if (typeof held.r === 'number' && typeof held.g === 'number' && typeof held.b === 'number') {
      return { type: 'COLOR', value: { r: held.r, g: held.g, b: held.b, a: typeof held.a === 'number' ? held.a : 1 } }
    }
  }
  problems.push(`${at} must be a number, { x, y }, true/false or a colour like "#0063B4" — what a shader setting can hold`)
  return null
}

/** `{ shader: { setting, in?, index? }, at }` — a track on a shader's setting, resolved on the node. */
function planShaderTrack(one: { shader?: unknown; from?: unknown; at?: unknown }, at: string, problems: string[]): ShaderTrackPlan | null {
  const spec = one.shader as { setting?: unknown; in?: unknown; index?: unknown } | null
  if (!spec || typeof spec !== 'object' || typeof spec.setting !== 'string' || spec.setting.trim() === '') {
    problems.push(`${at}.shader must be { setting, in?, index? } — setting is the shader setting's name or id`)
    return null
  }
  for (const key of Object.keys(spec)) {
    if (!['setting', 'in', 'index'].includes(key)) {
      problems.push(`${at}.shader.${key} is not accepted — the keys are setting, in, index`)
      return null
    }
  }
  const stack = spec.in === undefined ? 'fills' : SHADER_STACKS[String(spec.in).trim().toLowerCase() as keyof typeof SHADER_STACKS]
  if (!stack) {
    problems.push(`${at}.shader.in must be fill, stroke or effect`)
    return null
  }
  if (spec.index !== undefined && (typeof spec.index !== 'number' || !Number.isInteger(spec.index) || spec.index < 0)) {
    problems.push(`${at}.shader.index must be the shader's place in its stack, 0 being the bottom`)
    return null
  }
  const target = { collection: stack, ...(spec.index === undefined ? {} : { index: spec.index as number }), setting: spec.setting.trim() }
  // `at: null` takes the track off, as it does for a property.
  if (one.at === null) return target
  if (!Array.isArray(one.at) || one.at.length === 0) {
    problems.push(`${at}.at must be a non-empty array of { time, value } — or null to take the track off`)
    return null
  }
  const valueOf = (value: unknown, where: string) => shaderValue(value, where, problems)
  const keyframes = planFrames(one.at as unknown[], at, valueOf, problems)
  if (keyframes.length === 0) return null
  const base = one.from === undefined ? null : valueOf(one.from, `${at}.from`)
  return { ...target, track: { keyframes, ...(base ? { baseValue: base } : {}) } }
}

function planKeyframes(raw: unknown, where: string, problems: string[]): PropStep | null {
  // `null` and `[]` take every manual track off, the way they do for links and effects.
  if (raw === null || (Array.isArray(raw) && raw.length === 0)) return { step: 'keyframes', tracks: [], clear: true }
  if (!Array.isArray(raw)) {
    problems.push(`${where} must be an array of { field, at } tracks`)
    return null
  }

  const tracks: Array<{ name: string; field: unknown; track: unknown | null }> = []
  const shaderTracks: ShaderTrackPlan[] = []
  for (const [index, entry] of raw.entries()) {
    const at = `${where}[${index}]`
    const one = entry as { field?: unknown; shader?: unknown; from?: unknown; at?: unknown; operation?: unknown }
    if (one?.shader !== undefined) {
      const planned = planShaderTrack(one, at, problems)
      if (planned) shaderTracks.push(planned)
      continue
    }
    const word = typeof one?.field === 'string' ? one.field.trim() : ''
    // A relative track — "move 20 px from wherever it is" — has no write in the plugin API; taken
    // as absolute it would quietly become "move to x = 20", so it is refused by name instead.
    if (one?.operation !== undefined && one.operation !== 'SET') {
      problems.push(
        `${at}.operation ${JSON.stringify(one.operation)} cannot be written — Figma's plugin API reads relative (OFFSET / SCALE) tracks and only writes absolute ones`
      )
      continue
    }
    const property = KEYFRAME_FIELDS[word]
    const indexed = property ? null : parseIndexedField(word)
    if (!property && !indexed) {
      problems.push(
        `${at}.field must be one of: ${Object.keys(KEYFRAME_FIELDS).join(', ')} — or fill, stroke[n], ` +
          `effect[n].<${EFFECT_KEYFRAME_WORDS.join('|')}> — or give shader: { setting } to move a shader's setting`
      )
      continue
    }
    const name = property ?? word
    const field = property ? { type: 'PROPERTY', name: property } : indexed!.field
    // `at: null` is the track coming off — the one thing a write could not say until now, so a
    // track once added stayed until someone opened the timeline by hand.
    if (one.at === null) {
      tracks.push({ name, field, track: null })
      continue
    }
    if (!Array.isArray(one.at) || one.at.length === 0) {
      problems.push(`${at}.at must be a non-empty array of { time, value } — or null to take the track off`)
      continue
    }

    const kind = property ? (VECTOR_FIELDS.includes(property) ? 'VECTOR' : 'FLOAT') : indexed!.value
    const valueOf = (value: unknown, at: string): unknown | null => {
      if (kind === 'VECTOR') {
        const pair = value as { x?: unknown; y?: unknown }
        if (typeof pair?.x !== 'number' || typeof pair?.y !== 'number') {
          problems.push(`${at} must be { x, y } — ${name} moves in two directions at once`)
          return null
        }
        return { type: 'VECTOR', value: { x: pair.x, y: pair.y } }
      }
      if (kind === 'COLOR') {
        const colour = keyframeColour(value, colourFrom)
        if (!colour) {
          problems.push(`${at} must be a colour — "#RRGGBB", "#RRGGBB @0.5" or a CSS colour`)
          return null
        }
        return { type: 'COLOR', value: colour }
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        problems.push(`${at} must be a number`)
        return null
      }
      // Figma refuses a negative perspective on a track; say so before the write, not after.
      if (property === 'SCENE_3D_PERSPECTIVE' && value < 0) {
        problems.push(`${at} must be >= 0 — a perspective track cannot switch perspective off`)
        return null
      }
      return { type: 'FLOAT', value }
    }

    const keyframes = planFrames(one.at as unknown[], at, valueOf, problems)
    if (keyframes.length === 0) continue

    const base = one.from === undefined ? null : valueOf(one.from, `${at}.from`)
    tracks.push({ name, field, track: { keyframes, ...(base ? { baseValue: base } : {}) } })
  }

  return tracks.length > 0 || shaderTracks.length > 0
    ? { step: 'keyframes', tracks, ...(shaderTracks.length > 0 ? { shaderTracks } : {}) }
    : null
}

/** The Motion timeline's playhead in seconds, or `undefined` with no timeline open — and in the
 * tests, which plan without a `figma` to ask. */
function playheadPosition(): number | undefined {
  if (typeof figma === 'undefined') return undefined
  const position = (figma as { motion?: { playheadPosition?: number } }).motion?.playheadPosition
  return typeof position === 'number' ? position : undefined
}

function planAnimation(raw: unknown, where: string, problems: string[]): PropStep | null {
  // `null` and `[]` both mean "take the animation off", the way they do for links and effects.
  const wanted = raw === null ? [] : Array.isArray(raw) ? raw : [raw]

  const styles: Array<{ style: string; duration?: number; offset?: number; props: Record<string, unknown> }> = []
  const summary: string[] = []

  for (const [index, entry] of wanted.entries()) {
    const at = `${where}[${index}]`
    const fail = (message: string) => problems.push(`${at}: ${message}`)
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail('must be { style, duration?, offset?, props? }')
      continue
    }
    const spec = entry as Record<string, unknown>
    for (const key of Object.keys(spec)) {
      if (!['style', 'duration', 'offset', 'props'].includes(key)) {
        fail(`unknown key "${key}" — accepted: style, duration, offset, props`)
      }
    }
    if (typeof spec.style !== 'string' || spec.style.trim() === '') {
      fail('style must name one of the Figma or custom styles MOTION_STYLES lists')
      continue
    }
    let wrong = false
    for (const seconds of ['duration', 'offset'] as const) {
      const value = spec[seconds]
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        fail(`${seconds} must be a number of seconds >= 0`)
        wrong = true
      }
    }
    if (wrong) continue

    const settings: Record<string, unknown> = {}
    if (spec.props !== undefined) {
      if (typeof spec.props !== 'object' || spec.props === null || Array.isArray(spec.props)) {
        fail('props must be an object of the settings that style takes')
        continue
      }
      for (const [name, value] of Object.entries(spec.props as Record<string, unknown>)) {
        const alias = value as { variable?: unknown }
        // An easing may follow a variable too, now that Figma has EASING variables — so the
        // variable form is taken before the curve form, or it would be read as a bad curve.
        if (name === 'easing' && typeof alias?.variable === 'string' && alias.variable.trim() !== '') {
          settings.easing = { variable: alias.variable.trim() }
          continue
        }
        if (name === 'easing') {
          const easing = buildEasing(
            typeof value === 'string' ? { easing: value } : (value as Record<string, unknown>),
            (message) => fail(`props.easing: ${message}`)
          )
          if (!easing) {
            wrong = true
            break
          }
          settings.easing = easing
          continue
        }
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          settings[name] = value
          continue
        }
        if (typeof alias?.variable === 'string' && alias.variable.trim() !== '') {
          settings[name] = { variable: alias.variable.trim() }
          continue
        }
        fail(`props.${name} must be a string, a number, a boolean or { variable }`)
        wrong = true
        break
      }
    }
    if (wrong) continue

    styles.push({
      style: spec.style.trim(),
      ...(spec.duration === undefined ? {} : { duration: spec.duration as number }),
      ...(spec.offset === undefined ? {} : { offset: spec.offset as number }),
      props: settings,
    })
    const said = Object.entries(settings)
      .map(([name, value]) => `${name}=${typeof value === 'object' ? JSON.stringify(value) : value}`)
      .join(', ')
    summary.push(
      `${spec.style.trim()}${spec.duration === undefined ? '' : ` ${spec.duration}s`}${said ? ` (${said})` : ''}`
    )
  }

  return { step: 'animation', styles, summary: summary.join(' · ') || 'none' }
}

const SCATTER_BRUSHES = [
  'BUBBLEGUM',
  'WITCH_HOUSE',
  'SHOEGAZE',
  'HONKY_TONK',
  'SCREAMO',
  'DRONE',
  'DOO_WOP',
  'SPOKEN_WORD',
  'VAPORWAVE',
  'OI',
]

const STRETCH_BRUSHES = [
  'HEIST',
  'BLOCKBUSTER',
  'GRINDHOUSE',
  'BIOPIC',
  'SPAGHETTI_WESTERN',
  'SLASHER',
  'HARDBOILED',
  'VERITE',
  'EPIC',
  'MELODRAMA',
  'NEW_WAVE',
]

/**
 * A brush or a dynamic stroke, checked against the ranges the API documents.
 *
 * Every field of these is required by Figma and none of them has a documented default, so the
 * defaults here are this vocabulary's own: the neutral end of each range, so `{ scatter: 'DRONE' }`
 * alone gives an even scatter rather than a random one.
 */
function planBrush(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (raw === 'BASIC') {
    return { step: 'brush', brush: { type: 'BASIC' }, loads: null, summary: 'basic' }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problems.push(`${where} must be "BASIC", { dynamic }, { scatter } or { stretch }`)
    return null
  }
  const spec = raw as Record<string, unknown>

  /** A number inside its documented range, or the default when it was not given. */
  const within = (value: unknown, fallback: number, min: number, max: number, name: string): number | null => {
    if (value === undefined) return fallback
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      problems.push(`${where}.${name} must be a number between ${min} and ${max}`)
      return null
    }
    return value
  }

  if (spec.dynamic !== undefined) {
    if (typeof spec.dynamic !== 'object' || spec.dynamic === null) {
      problems.push(`${where}.dynamic must be { frequency, wiggle, smoothen }`)
      return null
    }
    const settings = spec.dynamic as Record<string, unknown>
    for (const key of Object.keys(settings)) {
      if (!['frequency', 'wiggle', 'smoothen'].includes(key)) {
        problems.push(`${where}.dynamic: unknown key "${key}" — accepted: frequency, wiggle, smoothen`)
        return null
      }
    }
    const frequency = within(settings.frequency, 1, 0.01, 20, 'dynamic.frequency')
    const wiggle = within(settings.wiggle, 0, 0, Number.MAX_SAFE_INTEGER, 'dynamic.wiggle')
    const smoothen = within(settings.smoothen, 0, 0, 1, 'dynamic.smoothen')
    if (frequency === null || wiggle === null || smoothen === null) return null
    return {
      step: 'brush',
      brush: { type: 'DYNAMIC', frequency, wiggle, smoothen },
      loads: null,
      summary: `dynamic ${frequency}/${wiggle}/${smoothen}`,
    }
  }

  if (spec.scatter !== undefined) {
    const name = typeof spec.scatter === 'string' ? spec.scatter.trim().toUpperCase() : ''
    if (!SCATTER_BRUSHES.includes(name)) {
      problems.push(`${where}.scatter must be one of: ${SCATTER_BRUSHES.join(', ')}`)
      return null
    }
    const gap = within(spec.gap, 1, 0.25, Number.MAX_SAFE_INTEGER, 'gap')
    const wiggle = within(spec.wiggle, 0, 0, Number.MAX_SAFE_INTEGER, 'wiggle')
    const sizeJitter = within(spec.sizeJitter, 0, 0, 3, 'sizeJitter')
    const angularJitter = within(spec.angularJitter, 0, -180, 180, 'angularJitter')
    const rotation = within(spec.rotation, 0, -180, 180, 'rotation')
    if (gap === null || wiggle === null || sizeJitter === null || angularJitter === null || rotation === null) {
      return null
    }
    return {
      step: 'brush',
      brush: {
        type: 'BRUSH',
        brushType: 'SCATTER',
        brushName: name as ScatterBrushProperties['brushName'],
        gap,
        wiggle,
        sizeJitter,
        angularJitter,
        rotation,
      },
      loads: 'SCATTER',
      summary: `scatter ${name}${gap === 1 ? '' : ` gap ${gap}`}`,
    }
  }

  if (spec.stretch !== undefined) {
    const name = typeof spec.stretch === 'string' ? spec.stretch.trim().toUpperCase() : ''
    if (!STRETCH_BRUSHES.includes(name)) {
      problems.push(`${where}.stretch must be one of: ${STRETCH_BRUSHES.join(', ')}`)
      return null
    }
    const direction = spec.direction === undefined ? 'FORWARD' : spec.direction
    if (direction !== 'FORWARD' && direction !== 'BACKWARD') {
      problems.push(`${where}.direction must be FORWARD or BACKWARD`)
      return null
    }
    return {
      step: 'brush',
      brush: { type: 'BRUSH', brushType: 'STRETCH', brushName: name as StretchBrushProperties['brushName'], direction },
      loads: 'STRETCH',
      summary: `stretch ${name}${direction === 'FORWARD' ? '' : ' backward'}`,
    }
  }

  problems.push(`${where} must name one of: dynamic, scatter, stretch — or be "BASIC"`)
  return null
}

const STROKE_CAPS = ['NONE', 'ROUND', 'SQUARE', 'ARROW_LINES', 'ARROW_EQUILATERAL']
const JOINS = ['MITER', 'BEVEL', 'ROUND']

/**
 * Points, segments and regions, checked against each other.
 *
 * The checks are the reason this is worth writing down: a segment naming a vertex that does not
 * exist, or a region naming a segment that does not, is accepted by nobody and reported by
 * Figma as a failure with no index in it. Here the index is still in hand.
 */
function planNetwork(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problems.push(`${where} must be { vertices, segments, regions? }`)
    return null
  }
  const spec = raw as { vertices?: unknown; segments?: unknown; regions?: unknown }
  for (const key of Object.keys(spec)) {
    if (!['vertices', 'segments', 'regions'].includes(key)) {
      problems.push(`${where}: unknown key "${key}" — accepted: vertices, segments, regions`)
    }
  }
  if (!Array.isArray(spec.vertices) || spec.vertices.length < 2) {
    problems.push(`${where}.vertices must be an array of at least two points`)
    return null
  }
  if (!Array.isArray(spec.segments) || spec.segments.length < 1) {
    problems.push(`${where}.segments must be an array of at least one { start, end }`)
    return null
  }

  const vertices: VectorVertex[] = []
  for (const [index, entry] of spec.vertices.entries()) {
    const at = `${where}.vertices[${index}]`
    if (Array.isArray(entry)) {
      if (entry.length !== 2 || entry.some((one) => typeof one !== 'number' || !Number.isFinite(one))) {
        problems.push(`${at} must be [x, y]`)
        continue
      }
      vertices.push({ x: entry[0] as number, y: entry[1] as number })
      continue
    }
    if (typeof entry !== 'object' || entry === null) {
      problems.push(`${at} must be [x, y] or { x, y }`)
      continue
    }
    const point = entry as Record<string, unknown>
    if (typeof point.x !== 'number' || typeof point.y !== 'number') {
      problems.push(`${at} must carry x and y`)
      continue
    }
    if (point.cap !== undefined && (typeof point.cap !== 'string' || !STROKE_CAPS.includes(point.cap))) {
      problems.push(`${at}.cap must be one of: ${STROKE_CAPS.join(', ')}`)
      continue
    }
    if (point.join !== undefined && (typeof point.join !== 'string' || !JOINS.includes(point.join))) {
      problems.push(`${at}.join must be one of: ${JOINS.join(', ')}`)
      continue
    }
    if (point.cornerRadius !== undefined && (typeof point.cornerRadius !== 'number' || point.cornerRadius < 0)) {
      problems.push(`${at}.cornerRadius must be a number >= 0`)
      continue
    }
    if (point.mirror !== undefined && (typeof point.mirror !== 'string' || !SHAPE_ENUMS.handleMirroring.includes(point.mirror))) {
      problems.push(`${at}.mirror must be one of: ${SHAPE_ENUMS.handleMirroring.join(', ')}`)
      continue
    }
    vertices.push({
      x: point.x,
      y: point.y,
      ...(point.cap ? { strokeCap: point.cap as StrokeCap } : {}),
      ...(point.join ? { strokeJoin: point.join as StrokeJoin } : {}),
      ...(point.cornerRadius === undefined ? {} : { cornerRadius: point.cornerRadius }),
      ...(point.mirror ? { handleMirroring: point.mirror as HandleMirroring } : {}),
    })
  }

  const segments: VectorSegment[] = []
  for (const [index, entry] of spec.segments.entries()) {
    const at = `${where}.segments[${index}]`
    const pair = Array.isArray(entry) ? { start: entry[0], end: entry[1], curve: undefined } : (entry as Record<string, unknown>)
    if (typeof pair?.start !== 'number' || typeof pair?.end !== 'number') {
      problems.push(`${at} must be [start, end] or { start, end }`)
      continue
    }
    const ends = [pair.start, pair.end]
    const stray = ends.find((one) => !Number.isInteger(one) || one < 0 || one >= vertices.length)
    if (stray !== undefined) {
      problems.push(`${at}: there is no vertex ${stray} — the network has ${vertices.length}`)
      continue
    }
    if (pair.start === pair.end) {
      problems.push(`${at}: a segment cannot start and end at the same point`)
      continue
    }
    let curve: { tangentStart: Vector; tangentEnd: Vector } | null = null
    if (pair.curve !== undefined) {
      const bend = pair.curve
      if (!Array.isArray(bend) || bend.length !== 4 || bend.some((one) => typeof one !== 'number')) {
        problems.push(`${at}.curve must be [x1, y1, x2, y2] — the two tangents, each relative to its own end`)
        continue
      }
      curve = {
        tangentStart: { x: bend[0] as number, y: bend[1] as number },
        tangentEnd: { x: bend[2] as number, y: bend[3] as number },
      }
    }
    segments.push({ start: pair.start, end: pair.end, ...(curve ?? {}) })
  }

  const regions: VectorRegion[] = []
  if (spec.regions !== undefined) {
    if (!Array.isArray(spec.regions)) {
      problems.push(`${where}.regions must be an array of { loops }`)
      return null
    }
    for (const [index, entry] of spec.regions.entries()) {
      const at = `${where}.regions[${index}]`
      const region = entry as { loops?: unknown; windingRule?: unknown }
      if (!Array.isArray(region?.loops) || region.loops.length === 0) {
        problems.push(`${at}.loops must be an array of loops, each a list of segment indices`)
        continue
      }
      const rule = region.windingRule === undefined ? 'NONZERO' : region.windingRule
      if (rule !== 'NONZERO' && rule !== 'EVENODD') {
        problems.push(`${at}.windingRule must be NONZERO or EVENODD`)
        continue
      }
      let broken = false
      for (const loop of region.loops) {
        if (!Array.isArray(loop) || loop.length === 0) {
          problems.push(`${at}: every loop must be a list of segment indices`)
          broken = true
          break
        }
        const stray = loop.find((one) => typeof one !== 'number' || !Number.isInteger(one) || one < 0 || one >= segments.length)
        if (stray !== undefined) {
          problems.push(`${at}: there is no segment ${stray} — the network has ${segments.length}`)
          broken = true
          break
        }
      }
      if (broken) continue
      regions.push({ windingRule: rule, loops: region.loops as number[][] })
    }
  }

  return {
    step: 'network',
    network: { vertices, segments, ...(regions.length > 0 ? { regions } : {}) },
    summary: `${vertices.length} point(s), ${segments.length} segment(s)${regions.length ? `, ${regions.length} region(s)` : ''}`,
  }
}

const GRID_ALIGN = ['MIN', 'MAX', 'CENTER', 'STRETCH']

/**
 * Layout grids, from the sentence a designer would say.
 *
 * Figma spells a column grid as a pattern, an alignment, a gutter, a count and a section size,
 * where "24 in from each side" is an alignment of STRETCH and an offset. So `margin` sets that,
 * and naming a `width` instead pins the columns and lets the margins fall where they will.
 */
/**
 * Layout grids in the shape `grid` takes — what a read hands back. They used to read as one line,
 * `"1 column(s) stretch gutter 168 margin 168"`, which the write refuses: every Slides slide carries
 * two such grids, so no slide could be copied from its reading. Only what differs from the write's
 * own defaults is said.
 */
export function gridSpecsOf(value: unknown): GridSpec[] {
  if (!Array.isArray(value)) return []
  const round = (n: number) => Math.round(n * 1000) / 1000
  const hex = (c: RGB) =>
    `#${[c.r, c.g, c.b].map((n) => Math.round(n * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`
  const tint = (grid: { color?: RGBA; visible?: boolean }) => ({
    ...(grid.color ? { color: hex(grid.color) } : {}),
    ...(grid.color && round(grid.color.a) !== 0.1 ? { opacity: round(grid.color.a) } : {}),
    ...(grid.visible === false ? { visible: false } : {}),
  })
  return (value as LayoutGrid[]).map((grid): GridSpec => {
    if (grid.pattern === 'GRID') return { square: grid.sectionSize, ...tint(grid) }
    const lines = grid as RowsColsLayoutGrid
    const vertical = lines.pattern === 'COLUMNS'
    // A section size only means something when the sections do not stretch.
    const size = lines.alignment !== 'STRETCH' && typeof lines.sectionSize === 'number' ? lines.sectionSize : undefined
    const defaultAlign = size === undefined ? 'STRETCH' : 'MIN'
    const out: Record<string, unknown> = vertical ? { columns: lines.count } : { rows: lines.count }
    if (lines.gutterSize) out.gutter = round(lines.gutterSize)
    if (lines.offset && lines.alignment !== 'CENTER') out.margin = round(lines.offset)
    if (size !== undefined) out[vertical ? 'width' : 'height'] = round(size)
    if (lines.alignment !== defaultAlign) out.align = lines.alignment
    return { ...out, ...tint(lines) } as GridSpec
  })
}

function planGrids(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (!Array.isArray(raw)) {
    problems.push(`${where} must be an array of grids — [] removes them`)
    return null
  }

  const grids: LayoutGrid[] = []
  const summary: string[] = []
  const bind: Array<{ index: number; field: GridTokenField; variable: string }> = []

  for (const [index, entry] of raw.entries()) {
    const at = `${where}[${index}]`
    const fail = (message: string) => problems.push(`${at}: ${message}`)
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail('must be { columns }, { rows } or { square }')
      continue
    }
    // Any number may name a variable instead — `{ columns: { variable: "grid/columns" } }` — which
    // is how a grid follows the breakpoint tokens instead of copying them. The grid is built with
    // a stand-in and bound once the list exists, the way an effect's numbers are.
    const tokens: Array<{ field: GridTokenField; variable: string }> = []
    const spec = Object.fromEntries(
      Object.entries(entry as Record<string, unknown>).map(([key, value]) => {
        const field = GRID_TOKEN_FIELDS[key]
        const named = typeof value === 'object' && value !== null && typeof (value as { variable?: unknown }).variable === 'string'
        if (field && named) {
          tokens.push({ field, variable: (value as { variable: string }).variable })
          return [key, key === 'gutter' || key === 'margin' ? 0 : 1]
        }
        return [key, value]
      })
    ) as Record<string, unknown>
    const before = grids.length

    const paint = (): { color?: RGBA } | null => {
      if (spec.color === undefined) return {}
      if (!isColourInput(spec.color)) {
        fail(`color must be a ${COLOUR_WORDS}`)
        return null
      }
      const rgb = colourFrom(spec.color)
      if (!rgb) {
        fail(`${JSON.stringify(spec.color)} is not a colour`)
        return null
      }
      const alpha = spec.opacity === undefined ? 0.1 : spec.opacity
      if (typeof alpha !== 'number' || alpha < 0 || alpha > 1) {
        fail('opacity must be between 0 and 1')
        return null
      }
      return { color: { ...rgb, a: alpha } }
    }

    if (spec.square !== undefined) {
      const size = spec.square
      if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
        fail('square must be a cell size greater than 0')
        continue
      }
      const colour = paint()
      if (!colour) continue
      grids.push({ pattern: 'GRID', sectionSize: size, visible: spec.visible !== false, ...colour } as LayoutGrid)
      summary.push(`square ${tokens.length > 0 ? `var:${tokens[0].variable}` : size}`)
      for (const token of tokens) bind.push({ index: before, ...token })
      continue
    }

    const vertical = spec.columns !== undefined
    const count = vertical ? spec.columns : spec.rows
    if (count === undefined) {
      fail('must be { columns }, { rows } or { square }')
      continue
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
      fail(`${vertical ? 'columns' : 'rows'} must be a whole number of at least 1`)
      continue
    }
    for (const key of Object.keys(spec)) {
      if (!['columns', 'rows', 'gutter', 'margin', 'width', 'height', 'align', 'color', 'opacity', 'visible'].includes(key)) {
        fail(`unknown key "${key}" — accepted: columns/rows, gutter, margin, width/height, align, color, opacity, visible`)
      }
    }

    const gutter = spec.gutter === undefined ? 0 : spec.gutter
    if (typeof gutter !== 'number' || !Number.isFinite(gutter) || gutter < 0) {
      fail('gutter must be a number >= 0')
      continue
    }
    const size = vertical ? spec.width : spec.height
    if (size !== undefined && (typeof size !== 'number' || !Number.isFinite(size) || size <= 0)) {
      fail(`${vertical ? 'width' : 'height'} must be a number greater than 0`)
      continue
    }
    const margin = spec.margin === undefined ? 0 : spec.margin
    if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0) {
      fail('margin must be a number >= 0')
      continue
    }
    // A margin only means anything when the sections stretch to fill what is left of the frame,
    // which is what STRETCH is; naming a fixed width is the other way round.
    const align = spec.align === undefined ? (size === undefined ? 'STRETCH' : 'MIN') : spec.align
    if (typeof align !== 'string' || !GRID_ALIGN.includes(align)) {
      fail(`align must be one of: ${GRID_ALIGN.join(', ')}`)
      continue
    }
    const colour = paint()
    if (!colour) continue

    // A margin that follows a token is a margin even while its stand-in is zero.
    const margined = margin !== 0 || tokens.some((token) => token.field === 'offset')
    grids.push({
      pattern: vertical ? 'COLUMNS' : 'ROWS',
      alignment: align as GridAlign,
      gutterSize: gutter,
      count,
      ...(size === undefined ? {} : { sectionSize: size }),
      ...(margined ? { offset: margin } : {}),
      visible: spec.visible !== false,
      ...colour,
    } as LayoutGrid)
    const said = (field: string, value: unknown) => tokens.find((token) => token.field === field)?.variable ?? value
    const tokenGutter = tokens.some((token) => token.field === 'gutterSize')
    summary.push(
      `${said('count', count)} ${vertical ? 'column' : 'row'}(s) ${align.toLowerCase()}${gutter || tokenGutter ? ` gutter ${said('gutterSize', gutter)}` : ''}${margined ? ` margin ${said('offset', margin)}` : ''}${size ? ` at ${said('sectionSize', size)}` : ''}`
    )
    for (const token of tokens) bind.push({ index: before, ...token })
  }

  return { step: 'grid', grids, summary: summary.join(' · ') || 'none', ...(bind.length > 0 ? { bind } : {}) }
}

function planLayout(raw: unknown, where: string, problems: string[]): { step: PropStep | null; layout: LayoutProps } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problems.push(`${where} must be an object`)
    return null
  }
  const value = raw as Record<string, unknown>
  const layout: LayoutProps = {}
  const fail = (message: string) => problems.push(`${where}.${message}`)

  for (const key of Object.keys(value)) {
    if (!LAYOUT_KEYS.includes(key)) fail(`unknown key "${key}" — accepted: ${LAYOUT_KEYS.join(', ')}`)
  }

  if (value.mode !== undefined) {
    if (typeof value.mode !== 'string' || !LAYOUT_MODES.includes(value.mode)) fail(`mode must be one of: ${LAYOUT_MODES.join(', ')}`)
    else layout.mode = value.mode as LayoutProps['mode']
  }
  if (value.gap !== undefined) {
    if (typeof value.gap !== 'number' || !Number.isFinite(value.gap)) fail('gap must be a number')
    else layout.gap = value.gap
  }
  if (value.padding !== undefined) {
    if (typeof value.padding === 'number' && Number.isFinite(value.padding)) {
      layout.padding = [value.padding, value.padding, value.padding, value.padding]
    } else if (
      Array.isArray(value.padding) &&
      value.padding.length === 4 &&
      value.padding.every((one) => typeof one === 'number' && Number.isFinite(one))
    ) {
      layout.padding = value.padding as [number, number, number, number]
    } else if (typeof value.padding === 'object' && value.padding !== null && !Array.isArray(value.padding)) {
      // The CSS-shaped spelling an agent writes first; a side left out is 0, a word that is not a
      // side is refused rather than dropped.
      const sides = value.padding as Record<string, unknown>
      const stray = Object.keys(sides).filter((key) => !['top', 'right', 'bottom', 'left'].includes(key))
      const numbers = ['top', 'right', 'bottom', 'left'].map((side) => sides[side] ?? 0)
      if (stray.length > 0 || !numbers.every((one) => typeof one === 'number' && Number.isFinite(one))) {
        fail(`padding takes top, right, bottom and left as numbers${stray.length > 0 ? ` — not ${stray.join(', ')}` : ''}`)
      } else layout.padding = numbers as [number, number, number, number]
    } else fail('padding must be a number, [top, right, bottom, left] or { top, right, bottom, left }')
  }
  if (value.primaryAxis !== undefined) {
    if (typeof value.primaryAxis !== 'string' || !PRIMARY_AXIS.includes(value.primaryAxis)) {
      fail(`primaryAxis must be one of: ${PRIMARY_AXIS.join(', ')}`)
    } else layout.primaryAxis = value.primaryAxis as LayoutProps['primaryAxis']
  }
  if (value.counterAxis !== undefined) {
    if (typeof value.counterAxis !== 'string' || !COUNTER_AXIS.includes(value.counterAxis)) {
      fail(`counterAxis must be one of: ${COUNTER_AXIS.join(', ')}`)
    } else layout.counterAxis = value.counterAxis as LayoutProps['counterAxis']
  }
  if (value.wrap !== undefined) {
    if (typeof value.wrap !== 'boolean') fail('wrap must be a boolean')
    else layout.wrap = value.wrap
  }
  if (value.wrapGap !== undefined) {
    if (typeof value.wrapGap !== 'number' || !Number.isFinite(value.wrapGap) || value.wrapGap < 0) {
      fail('wrapGap must be a number >= 0')
    } else layout.wrapGap = value.wrapGap
  }
  for (const flag of ['reverseZ', 'strokesInLayout'] as const) {
    if (value[flag] === undefined) continue
    if (typeof value[flag] !== 'boolean') fail(`${flag} must be true or false`)
    else layout[flag] = value[flag] as boolean
  }
  for (const track of ['rows', 'columns'] as const) {
    if (value[track] === undefined) continue
    const count = value[track]
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
      fail(`${track} must be a whole number of at least 1`)
    } else layout[track] = count
  }
  if (value.autoTracks !== undefined) {
    if (value.autoTracks !== 'NONE' && value.autoTracks !== 'ROWS') fail('autoTracks must be NONE or ROWS')
    else layout.autoTracks = value.autoTracks
  }
  if (value.alignContent !== undefined) {
    if (value.alignContent !== 'AUTO' && value.alignContent !== 'SPACE_BETWEEN') fail('alignContent must be AUTO or SPACE_BETWEEN')
    else layout.alignContent = value.alignContent
  }
  for (const gap of ['rowGap', 'columnGap'] as const) {
    if (value[gap] === undefined) continue
    const amount = value[gap]
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) fail(`${gap} must be a number >= 0`)
    else layout[gap] = amount
  }
  for (const [key, axis] of [['rowSizes', 'rows'], ['columnSizes', 'columns']] as const) {
    if (value[key] === undefined) continue
    const list = value[key]
    if (!Array.isArray(list) || list.length === 0) {
      fail(`${key} must be a non-empty list of tracks — pixels, "1fr" or "hug"`)
      continue
    }
    const bad = list.findIndex((one) => parseGridTrack(one) === null)
    if (bad !== -1) {
      fail(`${key}[${bad}] must be a number of pixels, "<n>fr" or "hug" — got ${JSON.stringify(list[bad])}`)
      continue
    }
    // Figma sizes the tracks that exist; a list longer or shorter than the count was either a
    // typo or a count the caller meant to change, and guessing which is how a grid loses a row.
    const count = layout[axis]
    if (count !== undefined && count !== list.length) {
      fail(`${key} has ${list.length} track(s) but ${axis} is ${count}`)
      continue
    }
    layout[key] = list as GridTrack[]
  }
  if (value.positioning !== undefined) {
    if (value.positioning !== 'MANUAL' && value.positioning !== 'ROW_AUTO_FLOW') {
      fail('positioning must be MANUAL or ROW_AUTO_FLOW')
    } else layout.positioning = value.positioning
  }
  for (const key of ['moveRows', 'moveColumns'] as const) {
    if (value[key] === undefined) continue
    const move = value[key] as { from?: unknown; to?: unknown } | null
    const from = move && typeof move === 'object' ? move.from : undefined
    const to = move && typeof move === 'object' ? move.to : undefined
    const index = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0
    if (!Array.isArray(from) || from.length === 0 || !from.every(index) || !index(to)) {
      fail(`${key} must be { from: [track indices], to: insertion index }`)
    } else layout[key] = { from: from as number[], to: to as number }
  }
  if (value.sizing !== undefined) {
    if (typeof value.sizing !== 'object' || value.sizing === null) fail('sizing must be { horizontal, vertical }')
    else {
      const sizing = value.sizing as { horizontal?: unknown; vertical?: unknown }
      layout.sizing = {}
      for (const axis of ['horizontal', 'vertical'] as const) {
        const mode = sizing[axis]
        if (mode === undefined) continue
        if (typeof mode !== 'string' || !SIZING.includes(mode)) fail(`sizing.${axis} must be one of: ${SIZING.join(', ')}`)
        else layout.sizing[axis] = mode as SizingMode
      }
    }
  }

  // A layout with no mode still means something — padding on an already-vertical frame — so an
  // absent mode leaves whatever the node has. But an object holding NOTHING except `sizing` is
  // not a layout at all: it is a child saying how it fills its parent, and emitting a layout step
  // for it made a TEXT node answer "a TEXT has no auto-layout" for a request that was never
  // about auto-layout.
  const saysMore = Object.keys(layout).some((key) => key !== 'sizing')
  const { sizing: _sizing, ...rest } = layout
  return { step: saysMore ? { step: 'layout', layout: rest } : null, layout }
}

/**
 * A grain size: one number for both axes, or `[x, y]` for grain stretched one way (plugin API
 * 1.127). Figma insists `noiseSize` equal the vector's x, so both are written from the same pair.
 */
export function grainSize(raw: unknown): { noiseSize: number; noiseSizeVector?: { x: number; y: number } } | null {
  if (raw === undefined) return { noiseSize: 1 }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return { noiseSize: raw }
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    raw.every((one) => typeof one === 'number' && Number.isFinite(one) && one > 0)
  ) {
    const [x, y] = raw as [number, number]
    return x === y ? { noiseSize: x } : { noiseSize: x, noiseSizeVector: { x, y } }
  }
  return null
}

const HEX = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
/** CSS Color 4 functions Figma's own parser reads (`figma.util.rgba`, plugin API 1.142). */
const CSS_COLOUR = /^(rgba?|hsla?|lab|lch|oklab|oklch|color)\(\s*[^()]*\)$/i

/** The channels each `ColorWithColorSpace` space carries (plugin API 1.142). */
const SPACE_CHANNELS: Readonly<Record<string, readonly [string, string, string]>> = {
  SRGB: ['r', 'g', 'b'],
  DISPLAY_P3: ['r', 'g', 'b'],
  HSL: ['h', 's', 'l'],
  HSB: ['h', 's', 'b'],
  OKLAB: ['l', 'a', 'b'],
  OKLCH: ['l', 'c', 'h'],
}

/**
 * A `ColorWithColorSpace` as the API takes it — `{ space: 'OKLCH', l, c, h }` — plus an optional
 * `alpha`, which the API itself has no field for and so travels as `alphaOverride`. Null when the
 * value is not that shape.
 */
function spacedColour(value: unknown): { colour: ColorWithColorSpace; alpha?: number } | null {
  if (typeof value !== 'object' || value === null || !('space' in value) || typeof value.space !== 'string') return null
  const channels = SPACE_CHANNELS[value.space]
  if (!channels) return null
  const record: Record<string, unknown> = { ...value }
  if (!channels.every((key) => typeof record[key] === 'number' && Number.isFinite(record[key]))) return null
  const extra = Object.keys(record).filter((key) => key !== 'space' && key !== 'alpha' && !channels.includes(key))
  if (extra.length > 0) return null
  if (record.alpha !== undefined && (typeof record.alpha !== 'number' || record.alpha < 0 || record.alpha > 1)) return null
  const [first, second, third] = channels
  // Built field by field rather than cast: the union is discriminated on `space`, and the
  // channel names were just checked against it.
  const colour = { space: value.space, [first]: record[first], [second]: record[second], [third]: record[third] }
  return { colour: colour as ColorWithColorSpace, ...(typeof record.alpha === 'number' ? { alpha: record.alpha } : {}) }
}

/**
 * A colour the vocabulary accepts: hex, a CSS colour function like `oklch(70% 0.2 140)`, or the
 * API's own `{ space, …channels, alpha? }` object.
 */
export function isColourInput(value: unknown): boolean {
  if (typeof value === 'string') return HEX.test(value) || CSS_COLOUR.test(value.trim())
  return spacedColour(value) !== null
}

/**
 * A colour input → the colour Figma stores. Hex stays on the pure path (and so under
 * `node --test`); a CSS function or a colour-space object goes through Figma's own parser, which
 * also keeps the authored space as `sourceColor` — so an OKLCH or Display P3 colour lands as
 * written, not flattened to sRGB. Null when the input is no colour, or when there is no Figma to
 * ask.
 */
export function colourFrom(value: unknown): RGBA | null {
  if (typeof value === 'string' && HEX.test(value)) {
    const rgb = parseHex(value)
    return rgb ? { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 } : null
  }
  if (typeof figma === 'undefined' || typeof figma.util?.rgba !== 'function') return null
  try {
    if (typeof value === 'string') return CSS_COLOUR.test(value.trim()) ? figma.util.rgba(value.trim()) : null
    const spaced = spacedColour(value)
    if (!spaced) return null
    return spaced.alpha === undefined ? figma.util.rgba(spaced.colour) : figma.util.rgba(spaced.colour, spaced.alpha)
  } catch {
    return null
  }
}

/** The colour channels a `SolidPaint` takes — no alpha, but the authored space kept. */
export function solidColourOf(colour: RGBA): RGB {
  const { a: _alpha, ...rgb } = colour
  return rgb
}

const COLOUR_WORDS = '#RRGGBB colour, a CSS colour like oklch(70% 0.2 140), or { space, …channels }'

/**
 * Which variable type each bindable field expects.
 *
 * Figma answers a mismatch with a message about the field, never about the variable, so the
 * check lives here where it can say "space/8 is a FLOAT and `visible` wants a BOOLEAN".
 */
const BINDABLE: Readonly<Record<string, 'FLOAT' | 'STRING' | 'BOOLEAN'>> = {
  width: 'FLOAT',
  height: 'FLOAT',
  minWidth: 'FLOAT',
  maxWidth: 'FLOAT',
  minHeight: 'FLOAT',
  maxHeight: 'FLOAT',
  itemSpacing: 'FLOAT',
  counterAxisSpacing: 'FLOAT',
  gridRowGap: 'FLOAT',
  gridColumnGap: 'FLOAT',
  paddingLeft: 'FLOAT',
  paddingRight: 'FLOAT',
  paddingTop: 'FLOAT',
  paddingBottom: 'FLOAT',
  cornerRadius: 'FLOAT',
  topLeftRadius: 'FLOAT',
  topRightRadius: 'FLOAT',
  bottomLeftRadius: 'FLOAT',
  bottomRightRadius: 'FLOAT',
  strokeWeight: 'FLOAT',
  strokeTopWeight: 'FLOAT',
  strokeRightWeight: 'FLOAT',
  strokeBottomWeight: 'FLOAT',
  strokeLeftWeight: 'FLOAT',
  opacity: 'FLOAT',
  fontSize: 'FLOAT',
  letterSpacing: 'FLOAT',
  lineHeight: 'FLOAT',
  paragraphSpacing: 'FLOAT',
  paragraphIndent: 'FLOAT',
  fontWeight: 'FLOAT',
  characters: 'STRING',
  fontFamily: 'STRING',
  fontStyle: 'STRING',
  visible: 'BOOLEAN',
}

/**
 * The words this vocabulary already uses, pointed at the fields Figma calls them.
 *
 * `padding` is one word for four fields, because a caller who binds the padding to a spacing
 * token means all of it — and having to write four lines to say so is how people stop using
 * tokens.
 */
const BIND_ALIASES: Readonly<Record<string, string[]>> = {
  text: ['characters'],
  gap: ['itemSpacing'],
  padding: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'],
  radius: ['cornerRadius'],
  strokeWeights: ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'],
}

/** Fields that ARE bindable, but not through here. */
const BOUND_ELSEWHERE: Readonly<Record<string, string>> = {
  fill: 'fill: { variable: "…" } paints and binds in one go',
  fills: 'fill: { variable: "…" } paints and binds in one go',
  stroke: 'stroke: { variable: "…" } paints and binds in one go',
  strokes: 'stroke: { variable: "…" } paints and binds in one go',
  effects: 'an effect variable has to be bound on the effect itself, which this vocabulary does not reach yet',
}

function planBindings(raw: unknown, where: string, problems: string[]): PropStep | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problems.push(`${where} must be an object of { field: "variable name" } — null unbinds`)
    return null
  }

  const bindings: Array<{ field: string; variable: string | null; wants: string }> = []
  for (const [asked, value] of Object.entries(raw as Record<string, unknown>)) {
    if (BOUND_ELSEWHERE[asked]) {
      problems.push(`${where}.${asked}: ${BOUND_ELSEWHERE[asked]}`)
      continue
    }
    const fields = BIND_ALIASES[asked] ?? (BINDABLE[asked] ? [asked] : null)
    if (!fields) {
      problems.push(
        `${where}: "${asked}" is not a bindable field — accepted: ${[...Object.keys(BIND_ALIASES), ...Object.keys(BINDABLE)].join(', ')}`
      )
      continue
    }
    if (value !== null && (typeof value !== 'string' || value.trim() === '')) {
      problems.push(`${where}.${asked} must be a variable name, id or key — or null to unbind`)
      continue
    }
    for (const field of fields) bindings.push({ field, variable: value === null ? null : (value as string).trim(), wants: BINDABLE[field] })
  }

  if (bindings.length === 0 && problems.length === 0) {
    problems.push(`${where} names nothing to bind`)
    return null
  }
  return { step: 'bind', bindings }
}

/**
 * The two handles a gradient runs between, in the layer's own 0..1 space.
 *
 * They mean two different things depending on the kind, exactly as the two handles in Figma's own
 * UI do. For a linear gradient they are the ends of the line: an `angle` draws that line through
 * the middle of the layer, `angle` degrees round from horizontal, with y running down the screen
 * as it does everywhere else here — 0 is left to right, 90 top to bottom, and 90 is the default
 * because that is what Figma gives a designer who clicks "Linear".
 *
 * For a radial, a diamond or an angular gradient the first handle is the CENTRE and the second a
 * point on the edge. So the default there is the middle of the layer with a radius reaching half
 * way, and an angle only turns that radius — which is invisible on a circle and not on the other
 * two.
 */
export function gradientHandles(ref: {
  gradient?: string
  angle?: number
  from?: [number, number]
  to?: [number, number]
}): { from: [number, number]; to: [number, number] } {
  if (ref.from && ref.to) return { from: ref.from, to: ref.to }

  const centred = ref.gradient !== undefined && normaliseEnum(ref.gradient) !== 'LINEAR'
  const radians = ((ref.angle ?? (centred ? 0 : DEFAULT_GRADIENT_ANGLE)) * Math.PI) / 180
  const dx = Math.cos(radians) / 2
  const dy = Math.sin(radians) / 2
  if (centred) return { from: [0.5, 0.5], to: [0.5 + dx, 0.5 + dy] }
  return { from: [0.5 - dx, 0.5 - dy], to: [0.5 + dx, 0.5 + dy] }
}

/**
 * The matrix Figma actually stores, from the two handles.
 *
 * Figma keeps a gradient as a transform from the layer's space into the unit square the gradient
 * is defined in — the inverse of where a designer dragged the handles, which is why nobody writes
 * one by hand. Two facts pin the derivation, and both are visible in a render:
 *
 * - A LINEAR gradient reads its position off the x axis of that space, 0 at one end and 1 at the
 *   other. So the x row is the direction vector over its own squared length, translated to put
 *   `from` at zero — and the identity matrix comes out for (0,0) → (1,0), which is documented as
 *   a gradient running left to right.
 * - A RADIAL, DIAMOND or ANGULAR gradient measures from the CENTRE of that space, (0.5, 0.5),
 *   with the edge half a unit away. Using the linear form for those put the centre of every
 *   radial on the left edge — visible the moment one was rendered. So the scale is halved and the
 *   translation lands the centre in the middle, which again gives the identity for the middle of
 *   the layer with a radius reaching half way.
 *
 * The y row is the x row turned a quarter, optionally scaled to the second radial handle.
 */
export function gradientTransform(
  from: readonly [number, number],
  to: readonly [number, number],
  kind: string = 'LINEAR',
  radiusY?: number
): Transform {
  const centred = normaliseEnum(kind) !== 'LINEAR'
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const squared = dx * dx + dy * dy || 1e-6
  const reach = centred ? 0.5 : 1
  const origin = centred ? 0.5 : 0
  const a = (reach * dx) / squared
  const b = (reach * dy) / squared
  const ratio = radiusY === undefined ? 1 : Math.sqrt(squared) / radiusY
  const c = -b * ratio
  const d = a * ratio
  // `+ 0` because negating zero gives -0, which is the same number and a different thing to read
  // in a stored matrix.
  const zeroed = (value: number) => value + 0
  return [
    [zeroed(a), zeroed(b), zeroed(origin - (a * from[0] + b * from[1]))],
    [zeroed(c), zeroed(d), zeroed(origin - (c * from[0] + d * from[1]))],
  ]
}

/**
 * The two handles back out of a stored matrix — `gradientTransform` run in reverse.
 *
 * The matrix maps the layer into the gradient's unit space, so each handle is the layer point the
 * matrix sends to a known place: a linear gradient's start goes to (0, 0) and its end to (1, 0);
 * a centred one's centre goes to (0.5, 0.5) and its edge to (1, 0.5). Solving the 2×2 for those
 * two points gives the handles for ANY invertible matrix, including one a designer dragged by
 * hand. Orthogonal elliptical radials carry the second radius; `skewed` indicates a
 * remaining distortion that cannot be reconstructed from the supplied handles.
 */
export function gradientEnds(
  transform: readonly (readonly number[])[],
  kind: string = 'LINEAR'
): { from: [number, number]; to: [number, number]; skewed: boolean; radiusY?: number } | null {
  const [[a, b, tx], [c, d, ty]] = transform
  const det = a * d - b * c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null
  const centred = normaliseEnum(kind) !== 'LINEAR'
  const solve = (gx: number, gy: number): [number, number] => {
    const rx = gx - tx
    const ry = gy - ty
    const x = (d * rx - b * ry) / det
    const y = (-c * rx + a * ry) / det
    const tidy = (n: number) => Math.round(n * 10000) / 10000 + 0
    return [tidy(x), tidy(y)]
  }
  const from = centred ? solve(0.5, 0.5) : solve(0, 0)
  const to = centred ? solve(1, 0.5) : solve(1, 0)
  const scale = Math.hypot(a, b) || 1
  const skewed = Math.abs(c + b) / scale > 1e-3 || Math.abs(d - a) / scale > 1e-3
  const crossScale = Math.hypot(c, d)
  if (skewed && normaliseEnum(kind) === 'RADIAL' && det > 0 && Math.abs(a*c+b*d) <= 1e-6*scale*crossScale) {
    return { from, to, skewed: false, radiusY: 0.5 / crossScale }
  }
  return { from, to, skewed }
}

/** Null when the reference is usable, else why not. A list is a stack of layers, checked one by one. */
/**
 * The shorthand a READ prints, turned into the shape a write takes.
 *
 * `describeNode` renders a bound paint as `"var:surface/l0"` — short, and the only way anyone
 * would write it by hand after seeing one. Sending that back was refused with `"var:surface/l0"
 * is not a #RRGGBB colour`, which broke the promise the whole vocabulary rests on: what you read
 * you can send. The prefix is unambiguous — no colour begins with `var:` — so it is taken here,
 * once, for layer paints and for the paints inside a styled run alike.
 */
/** `{ horizontal?, vertical? }` with the three modes, or a sentence saying what is wrong. */
function sizingProblem(value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'must be { horizontal?, vertical? }'
  }
  for (const [axis, mode] of Object.entries(value as Record<string, unknown>)) {
    if (axis !== 'horizontal' && axis !== 'vertical') return `unknown axis "${axis}" — accepted: horizontal, vertical`
    if (typeof mode !== 'string' || !SIZING.includes(mode)) {
      return `${axis} must be one of: ${SIZING.join(', ')}`
    }
  }
  return null
}

export function normalisePaint(ref: unknown): unknown {
  if (Array.isArray(ref)) return ref.map(normalisePaint)
  if (typeof ref === 'string') {
    if (ref.startsWith('var:')) {
      const name = ref.slice(4).trim()
      return name === '' ? ref : { variable: name }
    }
    if (ref === 'none') return null
    // `#FFFFFF @0.1` — how a read spells a colour that is not fully opaque. Refusing it made the
    // most ordinary round trip of all fail on a translucent overlay.
    const faded = /^(#[0-9a-fA-F]{6})\s*@\s*(\d*\.?\d+)$/.exec(ref.trim())
    if (faded) return { color: faded[1], opacity: Math.round(Number(faded[2]) * 1000) / 1000 }
  }
  // The API's own colour object, given as a paint: a solid in that space.
  if (typeof ref === 'object' && ref !== null && 'space' in ref) return { color: ref }
  return ref
}

export function paintProblem(ref: unknown): string | null {
  if (Array.isArray(ref)) {
    for (const [index, one] of ref.entries()) {
      const problem = paintProblem(one)
      if (problem) return `[${index}] ${problem}`
    }
    return null
  }
  if (ref === null) return null
  if (typeof ref === 'string') return isColourInput(ref) ? null : `"${ref}" is not a ${COLOUR_WORDS}`
  if (typeof ref !== 'object') return 'must be "#RRGGBB", { color }, { variable }, { image }, a list of those, or null'

  const entry = ref as {
    color?: unknown
    opacity?: unknown
    variable?: unknown
    image?: unknown
    video?: unknown
    scaleMode?: unknown
    gradient?: unknown
    shader?: unknown
  }
  if (entry.shader !== undefined) return shaderProblem(ref as Record<string, unknown>)
  if (entry.gradient !== undefined) return gradientProblem(ref as Record<string, unknown>)
  if (entry.image !== undefined) return imageProblem(entry)
  if (entry.video !== undefined) return videoProblem(entry)
  if ((entry as { pattern?: unknown }).pattern !== undefined) return patternProblem(ref as Record<string, unknown>)
  if (typeof entry.variable === 'string') {
    if (entry.variable === '') return 'variable must be a name, id or library key'
    if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
      return 'opacity must be between 0 and 1'
    }
    return null
  }
  if (entry.color !== undefined) {
    if (!isColourInput(entry.color)) return `${JSON.stringify(entry.color)} is not a ${COLOUR_WORDS}`
    if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
      return 'opacity must be between 0 and 1'
    }
    return null
  }
  return 'must carry either `color`, `variable` or `image`'
}

function shaderProblem(entry: Record<string, unknown>): string | null {
  if (typeof entry.shader !== 'string' || entry.shader.trim() === '') {
    return 'shader must be the id SHADER_LIST gives'
  }
  for (const key of Object.keys(entry)) {
    if (!['shader', 'properties', 'opacity', 'visible'].includes(key)) {
      return `unknown key "${key}" — accepted: shader, properties, opacity, visible`
    }
  }
  if (entry.properties !== undefined && (typeof entry.properties !== 'object' || entry.properties === null || Array.isArray(entry.properties))) {
    return 'properties must be an object of the settings that shader takes'
  }
  if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
    return 'opacity must be between 0 and 1'
  }
  if (entry.visible !== undefined && typeof entry.visible !== 'boolean') return 'visible must be true or false'
  return null
}

function gradientProblem(entry: Record<string, unknown>): string | null {
  const kind = typeof entry.gradient === 'string' ? normaliseEnum(entry.gradient) : ''
  if (!GRADIENTS.includes(kind)) return `gradient must be one of: ${GRADIENTS.join(', ')}`

  for (const key of Object.keys(entry)) {
    if (!['gradient', 'stops', 'angle', 'from', 'to', 'opacity', 'radiusY'].includes(key)) {
      return `unknown key "${key}" — accepted: gradient, stops, angle, from, to, opacity, radiusY`
    }
  }
  if (!Array.isArray(entry.stops) || entry.stops.length < 2) {
    return 'stops must be an array of at least two colours'
  }
  for (const [index, stop] of entry.stops.entries()) {
    if (typeof stop === 'string') {
      if (!isColourInput(stop)) return `stops[${index}]: "${stop}" is not a ${COLOUR_WORDS}`
      continue
    }
    if (typeof stop !== 'object' || stop === null || Array.isArray(stop)) {
      return `stops[${index}] must be "#RRGGBB" or { at, color }`
    }
    const one = stop as { at?: unknown; color?: unknown; opacity?: unknown }
    if (typeof one.at !== 'number' || one.at < 0 || one.at > 1) return `stops[${index}].at must be between 0 and 1`
    if (typeof one.color === 'object' && one.color !== null && !('space' in one.color)) {
      const bound = one.color as { variable?: unknown }
      if (typeof bound.variable !== 'string' || bound.variable === '') {
        return `stops[${index}].color must be a ${COLOUR_WORDS}, or { variable }`
      }
    } else if (!isColourInput(one.color)) {
      return `stops[${index}].color must be a ${COLOUR_WORDS}, or { variable }`
    }
    if (one.opacity !== undefined && (typeof one.opacity !== 'number' || one.opacity < 0 || one.opacity > 1)) {
      return `stops[${index}].opacity must be between 0 and 1`
    }
  }

  if (entry.angle !== undefined && (typeof entry.angle !== 'number' || !Number.isFinite(entry.angle))) {
    return 'angle must be a number of degrees'
  }
  for (const end of ['from', 'to'] as const) {
    const point = entry[end]
    if (point === undefined) continue
    if (!Array.isArray(point) || point.length !== 2 || point.some((one) => typeof one !== 'number' || !Number.isFinite(one))) {
      return `${end} must be [x, y] in the layer's own 0..1 coordinates`
    }
  }
  if ((entry.from === undefined) !== (entry.to === undefined)) return 'from and to travel together'
  if (entry.radiusY !== undefined && (kind !== 'RADIAL' || typeof entry.radiusY !== 'number' ||
      !Number.isFinite(entry.radiusY) || entry.radiusY <= 0)) return 'radiusY must be positive and is only valid for RADIAL'
  if (entry.angle !== undefined && entry.from !== undefined) return 'name either an angle or from/to, not both'
  if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
    return 'opacity must be between 0 and 1'
  }
  return null
}

function patternProblem(entry: Record<string, unknown>): string | null {
  const known = ['pattern', 'tile', 'scale', 'spacing', 'align', 'opacity']
  const extra = Object.keys(entry).filter((key) => !known.includes(key))
  if (extra.length > 0) return `a pattern takes ${known.join(', ')} — not ${extra.join(', ')}`
  if (typeof entry.pattern !== 'string' || entry.pattern.trim() === '') return 'pattern must be the id of the node to tile'
  if (entry.tile !== undefined && (typeof entry.tile !== 'string' || !PATTERN_TILES.includes(entry.tile))) {
    return `tile must be one of: ${PATTERN_TILES.join(', ')}`
  }
  if (entry.scale !== undefined && (typeof entry.scale !== 'number' || !(entry.scale > 0))) return 'scale must be a number above 0'
  if (
    entry.spacing !== undefined &&
    !(Array.isArray(entry.spacing) && entry.spacing.length === 2 && entry.spacing.every((n) => typeof n === 'number' && Number.isFinite(n)))
  ) {
    return 'spacing must be [x, y]'
  }
  if (entry.align !== undefined && (typeof entry.align !== 'string' || !PATTERN_ALIGN.includes(entry.align))) {
    return `align must be one of: ${PATTERN_ALIGN.join(', ')}`
  }
  if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
    return 'opacity must be between 0 and 1'
  }
  return null
}

function videoProblem(entry: { video?: unknown; scaleMode?: unknown; opacity?: unknown }): string | null {
  const video = entry.video
  if (typeof video !== 'object' || video === null || Array.isArray(video)) {
    return 'video must be { hash } or { bytes } — bytes being base64 MP4, MOV or WebM'
  }
  const source = video as { hash?: unknown; bytes?: unknown; url?: unknown }
  if (source.url !== undefined) return 'video cannot come from a url — Figma takes the bytes only; send { bytes } as base64'
  const named = ['hash', 'bytes'].filter((key) => source[key as 'hash'] !== undefined)
  if (named.length !== 1) return named.length === 0 ? 'video must name hash or bytes' : 'video names hash and bytes — pick one'
  if (typeof source[named[0] as 'hash'] !== 'string' || source[named[0] as 'hash'] === '') {
    return `video.${named[0]} must be a non-empty string`
  }
  if (entry.scaleMode !== undefined && (typeof entry.scaleMode !== 'string' || !SCALE_MODES.includes(entry.scaleMode))) {
    return `scaleMode must be one of: ${SCALE_MODES.join(', ')}`
  }
  if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
    return 'opacity must be between 0 and 1'
  }
  return pictureExtrasProblem(entry as Record<string, unknown>)
}

const FILTERS = ['exposure', 'contrast', 'saturation', 'temperature', 'tint', 'highlights', 'shadows']

/** The picture extras an image and a video share: the sliders and the quarter turns. */
function pictureExtrasProblem(entry: Record<string, unknown>): string | null {
  if (entry.filters !== undefined) {
    if (typeof entry.filters !== 'object' || entry.filters === null || Array.isArray(entry.filters)) {
      return `filters must be { ${FILTERS.join(', ')} }`
    }
    for (const [name, amount] of Object.entries(entry.filters as Record<string, unknown>)) {
      if (!FILTERS.includes(name)) return `filters: unknown "${name}" — accepted: ${FILTERS.join(', ')}`
      if (typeof amount !== 'number' || amount < -1 || amount > 1) return `filters.${name} must be between -1 and 1`
    }
  }
  if (entry.rotation !== undefined && ![0, 90, 180, 270].includes(entry.rotation as number)) {
    return 'rotation must be 0, 90, 180 or 270'
  }
  return null
}

function imageProblem(entry: { image?: unknown; scaleMode?: unknown; opacity?: unknown }): string | null {
  const image = entry.image
  if (typeof image !== 'object' || image === null || Array.isArray(image)) {
    return 'image must be { hash }, { url } or { bytes } — bytes being base64'
  }
  const source = image as { hash?: unknown; url?: unknown; bytes?: unknown }
  const named = ['hash', 'url', 'bytes'].filter((key) => source[key as 'hash'] !== undefined)
  if (named.length === 0) return 'image must name one of hash, url or bytes'
  if (named.length > 1) return `image names ${named.join(' and ')} — pick one`
  if (typeof source[named[0] as 'hash'] !== 'string' || source[named[0] as 'hash'] === '') {
    return `image.${named[0]} must be a non-empty string`
  }
  if (entry.scaleMode !== undefined && (typeof entry.scaleMode !== 'string' || !SCALE_MODES.includes(entry.scaleMode))) {
    return `scaleMode must be one of: ${SCALE_MODES.join(', ')}`
  }
  if (entry.opacity !== undefined && (typeof entry.opacity !== 'number' || entry.opacity < 0 || entry.opacity > 1)) {
    return 'opacity must be between 0 and 1'
  }
  const extras = entry as Record<string, unknown>
  if (extras.tile !== undefined) {
    if (typeof extras.tile !== 'number' || extras.tile <= 0) return 'tile must be a number > 0'
    if (entry.scaleMode !== 'TILE') return 'tile is the size of a tile — it needs scaleMode TILE'
  }
  if (extras.crop !== undefined) {
    const row = (one: unknown) => Array.isArray(one) && one.length === 3 && one.every((n) => typeof n === 'number')
    if (!Array.isArray(extras.crop) || extras.crop.length !== 2 || !row(extras.crop[0]) || !row(extras.crop[1])) {
      return 'crop must be [[a, b, x], [c, d, y]]'
    }
    if (entry.scaleMode !== 'CROP') return 'crop needs scaleMode CROP'
  }
  return pictureExtrasProblem(extras)
}
