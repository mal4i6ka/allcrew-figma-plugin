/*
 * The compact op catalogue — what an MCP session sees instead of 115 full JSON schemas.
 *
 * Measured on 1.16.1 against a live 138-op roster: one typed tool per op is ~270 KB of tools/list,
 * ~77k tokens sitting in every session's context before the agent has asked anything. Most sessions call five ops. So by
 * default the client gets a handful of tools and ONE line per op group, and asks for a schema
 * when it is about to call something (`allcrew_channel_describe`).
 *
 * What the catalogue leaves out, and why each is safe:
 *   - ops the file's editor cannot run (`editors` on the manifest, from src/agent/op-editors.ts) —
 *     a hard filter, because a FigJam board has no Buzz fields to set;
 *   - every write in Dev Mode, which is read-only for plugins;
 *   - writes while "Allow changes" is off, replaced by one line saying so.
 * What it only reorders: ops about things the file does not hold yet (no local variables, no
 * styles) are folded into one line at the end — never hidden, since the agent may be about to
 * create exactly that. Everything left out is still found by `allcrew_channel_describe` (by name,
 * group or search) and still runs through `allcrew_channel_call`, so nothing reads as missing.
 *
 * The list is a function of the roster signature only (files, editor types, gates, op names):
 * never of the selection, the last call or the content counts as they drift. Every change to a
 * tools/list resets the client's prompt cache, which costs more than any reordering saves.
 *
 * Pure: no I/O.
 */

/** `variables.get` → `variables`; `buzz.content.set` → `buzz`. */
export function groupOf(name) {
  const dot = name.indexOf('.')
  return dot < 0 ? name : name.slice(0, dot)
}

/** The doorway runs reads as well as writes and decides per call — it never leaves the list. */
const DOORWAYS = new Set(['plugin.call'])

const EDITOR_NAMES = { figma: 'Figma Design', figjam: 'FigJam', dev: 'Dev Mode', slides: 'Figma Slides', buzz: 'Figma Buzz' }

/** Why `op` is not offered for `file`, or null when it is. Order matters: an editor that cannot
 * run the op at all is the more useful reason than a gate that happens to be closed. */
export function hiddenReason(op, file) {
  const editor = file?.editorType || null
  if (editor && Array.isArray(op.editors) && op.editors.length > 0 && !op.editors.includes(editor)) {
    return `needs ${op.editors.map((e) => EDITOR_NAMES[e] || e).join(' or ')} — this file is ${EDITOR_NAMES[editor] || editor}`
  }
  if (op.mutates && !DOORWAYS.has(op.name)) {
    // Dev Mode's read-only rule is the plugin sandbox's. The bridge's own ops (comments, history
    // marks over REST, Code Connect) never touch the sandbox, so a comment is still postable there.
    const sandboxed = op.source !== 'rest' && op.source !== 'bridge'
    if (editor === 'dev' && sandboxed && !(Array.isArray(op.editors) && op.editors.includes('dev'))) return 'Dev Mode is read-only'
    if (file?.gates && file.gates.write !== true) return 'writes are off — turn on Allow changes'
  }
  return null
}

/** Soft hints: ops about things a file may not hold yet. Matched by name; `when` reads the
 * handshake's content counts and is false (no hint) whenever a count is missing. */
const CONTENT_HINTS = [
  {
    key: 'variables',
    note: 'no local variables yet',
    when: (c) => c.variables === 0 && c.collections === 0,
    ops: /^(variables\.(get|usage|match|audit|set|update|remove|rebind|extend)|collections\.|tokens\.emit)/,
  },
  {
    key: 'styles',
    note: 'no local paint or text styles yet',
    when: (c) => c.paintStyles === 0 && c.textStyles === 0,
    ops: /^(styles\.list|style\.|node\.style)$/,
  },
]

/** Same inputs the roster watch compares: the four things a change to which changes the list. */
export function rosterSignature(files) {
  return (files || [])
    .map(
      (f) =>
        `${f.handle}:${f.editorType || ''}:${f.gates?.read ? 'r' : ''}${f.gates?.write ? 'w' : ''}:${(f.ops || []).map((o) => o.name).join(',')}`
    )
    .sort()
    .join('|')
}

/**
 * The catalogue for a roster. Ops are unioned by name across files (first publisher wins, the
 * same rule the typed tools use) and an op is offered when ANY connected file can run it.
 */
export function buildCatalogue(files, extraOps = []) {
  const ops = []
  const seen = new Set()
  const offeredBy = new Map()
  const reasons = new Map()
  const list = Array.isArray(files) ? files : []
  for (const file of list) {
    for (const op of file.ops || []) {
      if (!op || typeof op.name !== 'string') continue
      if (!seen.has(op.name)) {
        seen.add(op.name)
        ops.push(op)
      }
      const reason = hiddenReason(op, file)
      if (reason === null) offeredBy.set(op.name, true)
      else if (!reasons.has(op.name)) reasons.set(op.name, reason)
    }
  }
  for (const op of extraOps) {
    if (!op || typeof op.name !== 'string' || seen.has(op.name)) continue
    seen.add(op.name)
    ops.push(op)
    offeredBy.set(op.name, true)
  }
  const visible = []
  const hidden = []
  for (const op of ops) {
    if (offeredBy.get(op.name)) visible.push(op)
    else hidden.push({ name: op.name, reason: reasons.get(op.name) || 'not offered here' })
  }
  // Content hints only from files that sent counts; with several files, a hint holds only when
  // it holds for every one of them — one file with variables makes variable ops relevant.
  const counted = list.map((f) => f.contents).filter((c) => c && typeof c === 'object')
  const folded = []
  const foldedNames = new Set()
  if (counted.length > 0 && counted.length === list.length) {
    for (const hint of CONTENT_HINTS) {
      if (!counted.every((c) => hint.when(c))) continue
      const names = visible.filter((op) => hint.ops.test(op.name) && !foldedNames.has(op.name)).map((op) => op.name)
      if (names.length === 0) continue
      names.forEach((name) => foldedNames.add(name))
      folded.push({ key: hint.key, note: hint.note, names })
    }
  }
  const writesOff = hidden.filter((h) => h.reason.startsWith('writes are off')).length
  return {
    ops,
    visible,
    main: visible.filter((op) => !foldedNames.has(op.name)),
    folded,
    hidden,
    writesOff,
    editorTypes: [...new Set(list.map((f) => f.editorType).filter(Boolean))],
  }
}

/**
 * Task → calls, with a minimal example each. Measured: without these, a small model looking for
 * "create layers" picked node.build and guessed its spec eight times; Sonnet sent three calls
 * with invented param names before it asked for a schema. A recipe is shown only when every op
 * it names is offered here — a recipe for a write while writes are off would be a trap.
 */
export const RECIPES = [
  {
    ops: ['selection.get', 'page.frames'],
    text: 'what is there: selection.get {} for "this frame"; page.frames {pageId?} for the top-level frames',
  },
  {
    ops: ['design.ir'],
    text: 'read a frame: design.ir {nodeId, detail:"summary"} → design.ir {nodeId:"<child id from the outline>"}',
  },
  // Measured (bench/layout-bench.mjs): agents that built a page on these files matched the design at
  // ~95% of pixels; those that wrote the markup from design.ir themselves, ~89–91%.
  {
    ops: ['design.context'],
    text:
      'code for a frame (a web page, HTML/CSS): start with design.context {nodeId} — HTML + CSS files that already match the ' +
      'frame, with the tokens it binds; adapt and fix those files rather than writing the markup again from design.ir',
  },
  {
    ops: ['variables.get'],
    text: 'tokens: variables.get {collection:"<name>"} — colours come resolved as hex; add modes:["Dark"] or name:"color/" to narrow',
  },
  {
    ops: ['variables.get'],
    text:
      'tokens to code: variables.get {collection:"<name>", format:"tokens"} → {name: value} per mode, aliases followed, plus `css` ' +
      'custom properties — copy them, do not retype the values; complete:true means nothing more to read',
  },
  { ops: ['variables.match'], text: 'which token is this colour: variables.match {colors:["#FB5B0A"]}' },
  {
    ops: ['node.fromJsx'],
    text:
      'create layers, tokens bound in the same call: node.fromJsx {parentId:"<frame or page id>", tree:{type:"AutoLayout", props:{name:"Card", ' +
      'direction:"vertical", width:320, padding:16, spacing:8, cornerRadius:12, fill:{variable:"<variable name>"}}, ' +
      'children:[{type:"Text", props:{name:"Title", fontSize:16, fill:{variable:"<name>"}}, children:["Hello"]}]}} — the answer ' +
      'lists the created ids (`nodes`), the page it was `placed` on and each binding as before → after; trust it, do not delete and rebuild',
  },
  {
    ops: ['node.bind'],
    text: 'bind tokens on existing layers: node.bind {bindings:[{node:"<id>", field:"fill", variable:"<name>"}]} — `changes` says before → after per layer',
  },
  { ops: ['node.screenshot'], text: 'check what you drew: node.screenshot {nodeId}, or put returnScreenshot:true beside op and params for a preview in the same reply' },
  {
    ops: ['video.place'],
    text:
      'a video on the canvas: video.place {nodeId:"<layer>", path:"/abs/clip.mp4"} swaps its image/GIF fill for the video ' +
      '(no nodeId = a new frame at the video\'s size); the bridge reads the file, so never send the bytes yourself',
  },
  {
    ops: ['node.build'],
    text: 'node.build only builds node.spec\'s answer (copying layers between files) — never use it to create layers from scratch',
  },
]

// Bridge-only ops are not in the sandbox registry checked by RECIPES. Show these only
// when the connected bridge advertises them and the file allows the write.
const CHANNEL_RECIPES = [
  ...RECIPES,
  {
    ops: ['node.importDom'],
    text: 'import rendered HTML as editable layers: run captureDom(element) from agent/dom-capture.mjs in the browser; pass its {root, warnings?} to node.importDom {snapshot, parent?, x?, y?, components?, dryRun:true}. Review grid warnings and component matches before writing',
  },
]

/** Params whose JSON shape a signature has to spell out — a `json` param named alone is where
 * the guessing starts. Keyed `op.param`; checked against the registry by test. */
export const PARAM_SHAPES = {
  'node.bind.bindings': '[{node, field, variable}]',
  'node.fromJsx.tree': '{type, props?: {…, fill?: {variable}}, children?}',
  'variables.set.updates': '[{variable, mode?, value}]',
  'node.build.nodes': '<node.spec answer>.nodes',
}

/** The ops most tasks start with, signed inline so most calls need no describe first. */
export const SIGNED_OPS = [
  'document.info', 'page.frames', 'selection.get', 'node.find', 'node.get', 'node.screenshot',
  'design.ir', 'design.context', 'variables.get', 'variables.match', 'components.list', 'component.api',
  'node.fromJsx', 'node.bind', 'variables.set',
]

/** Paging and tuning knobs: real, but noise in a one-line signature — describe has them. */
const UNSIGNED_PARAMS = new Set(['budgetMs', 'offset', 'limit', 'publishStatus', 'library', 'cssFile', 'scale', 'inline', 'assets', 'components', 'type', 'screen', 'screenshot', 'verbose', 'effects', 'paints', 'fullText', 'dryRun', 'pair'])

/** `variables.get(collection?, modes?, name?, …)`: required params first, marked `!`. */
export function signature(op, { maxParams = 7 } = {}) {
  const entries = Object.entries(op.params || {})
  const ordered = [...entries.filter(([, p]) => p?.required), ...entries.filter(([, p]) => !p?.required)]
  const parts = []
  let left = 0
  for (const [name, spec] of ordered) {
    if (!spec?.required && UNSIGNED_PARAMS.has(name)) continue
    if (parts.length >= maxParams) {
      left++
      continue
    }
    const shape = PARAM_SHAPES[`${op.name}.${name}`]
    const enumText = spec?.enum && spec.enum.length <= 4 ? `:${spec.enum.join('|')}` : ''
    parts.push(`${name}${spec?.required ? '!' : '?'}${shape ? ':' + shape : enumText}`)
  }
  return `${op.name}(${parts.join(', ')}${left ? ', …' : ''})`
}

/** `group: a, b*, c` — the op names without their group prefix, `*` marking a write. */
function groupLines(ops) {
  const groups = new Map()
  for (const op of ops) {
    const group = groupOf(op.name)
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(op.name.slice(group.length + 1) || op.name)
    if (op.mutates) groups.get(group)[groups.get(group).length - 1] += '*'
  }
  return [...groups].map(([group, names]) => `${group}: ${names.join(', ')}`)
}

/** The text that goes into `allcrew_channel_call`'s description — the whole catalogue in a few
 * hundred tokens. Deterministic for a given catalogue: same roster, same bytes. */
export function catalogueText(catalogue) {
  if (catalogue.ops.length === 0) {
    return 'No file is connected yet: call allcrew_channel_status, or pass fileKey for the REST reads.'
  }
  const offered = new Map(catalogue.visible.map((op) => [op.name, op]))
  const recipes = CHANNEL_RECIPES.filter((recipe) => recipe.ops.every((name) => offered.has(name)))
  const signed = SIGNED_OPS.filter((name) => offered.has(name)).map((name) => signature(offered.get(name)))
  const lines = [
    ...(recipes.length ? ['Recipes (task → calls):', ...recipes.map((recipe) => `- ${recipe.text}`), ''] : []),
    ...(signed.length ? ['Params of the common ops (! = required; the rest via allcrew_channel_describe):', ...signed, ''] : []),
    `Ops by group (${catalogue.visible.length} offered here; * = writes). Call one as op "<group>.<name>".`,
    ...groupLines(catalogue.main),
  ]
  for (const fold of catalogue.folded) {
    lines.push(`Later — this file has ${fold.note} (these still work, and the writes create them): ${fold.names.join(', ')}`)
  }
  if (catalogue.writesOff > 0) lines.push(`writes are off — turn on Allow changes (${catalogue.writesOff} write ops left out).`)
  const other = catalogue.hidden.length - catalogue.writesOff
  if (other > 0) {
    lines.push(`${other} more ops do not run in this editor (${catalogue.editorTypes.join(', ') || 'unknown'}); allcrew_channel_describe finds them.`)
  }
  return lines.join('\n')
}

/** Score for a search: name hits beat summary hits beat guidance hits. */
function score(op, words) {
  const name = op.name.toLowerCase()
  const summary = String(op.summary || '').toLowerCase()
  const agent = String(op.agent || '').toLowerCase()
  let total = 0
  for (const word of words) {
    if (name.includes(word)) total += 5
    else if (summary.includes(word)) total += 2
    else if (agent.includes(word)) total += 1
    else return 0
  }
  return total
}

/**
 * Pick ops for `allcrew_channel_describe`: by exact name, by group, or by search words. Searches
 * cover EVERY op the files publish, filtered or not — what the catalogue left out has to stay
 * findable, or an agent concludes the capability does not exist.
 */
export function selectOps(catalogue, { ops: names, groups, query, limit = 12 } = {}) {
  const byName = new Map(catalogue.ops.map((op) => [op.name, op]))
  const picked = []
  const missing = []
  const add = (op) => {
    if (op && !picked.includes(op)) picked.push(op)
  }
  for (const name of Array.isArray(names) ? names : []) {
    const op = byName.get(name) || byName.get(String(name).replace(/_/g, '.'))
    if (op) add(op)
    else missing.push(name)
  }
  for (const group of Array.isArray(groups) ? groups : []) {
    const inGroup = catalogue.ops.filter((op) => groupOf(op.name) === group)
    if (inGroup.length === 0) missing.push(`${group} (group)`)
    inGroup.forEach(add)
  }
  if (typeof query === 'string' && query.trim()) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    catalogue.ops
      .map((op) => ({ op, s: score(op, words) }))
      .filter((hit) => hit.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .forEach((hit) => add(hit.op))
  }
  return { picked, missing }
}
