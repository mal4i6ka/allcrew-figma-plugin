/*
 * What the MCP front adds to an answer so a model does not have to guess twice.
 *
 * Measured on the -agentic-dev benchmark after the compact catalogue landed: Haiku creating a
 * card made 16 calls and nothing — it reached for node.build, guessed its spec eight times, and
 * every attempt came back looking like a success. Sonnet paid three `param_invalid` round trips
 * before it asked for a schema. And with a default file configured, a small model still wandered
 * into another open file. Each helper here closes one of those:
 *
 *   - a param error carries the op's schema, so one retry is enough;
 *   - an unknown op names the nearest ones;
 *   - a node.build that made nothing is an error, saying why and what to use instead;
 *   - a write to a file other than the configured default is refused unless allowed.
 *
 * Pure: the catalogue, the roster and a `describe(op)` are passed in.
 */

/** Codes after which the op's own schema is the useful next read. */
const PARAM_CODES = new Set(['param_invalid', 'bad_request'])

/** The short playbook for `initialize` instructions — read once per session, by every client
 * that shows server instructions. */
export function playbook(defaultTarget = '') {
  return [
    'AllCrew Figma channel — how to work:',
    '1. allcrew_channel_status first: which files are open and whether reads/writes are on.',
    '2. The recipes and param signatures are in allcrew_channel_call\'s description. For any other op, allcrew_channel_describe { ops: ["<op>"] } BEFORE the first call — do not guess param names.',
    '3. Read narrow: design.ir {nodeId, detail:"summary"} then one child; variables.get {collection}. Answers over maxBytes come back truncated — page them with allcrew_channel_more.',
    '4. Create layers with node.fromJsx and name tokens in it (fill:{variable:"<name>"}) — bound in the same call; its answer is the truth, do not rebuild. node.build is only for node.spec\'s answer. Check with node.screenshot.',
    ...(defaultTarget
      ? [`5. Default file: "${defaultTarget}". Leave target out to use it; touch another open file only when the task names it — writes to other files are refused.`]
      : []),
  ].join('\n')
}

/** Ops a local or small model gets as typed tools under ALLCREW_MCP_PROFILE=local: the reads a
 * task starts with, tokens, and making and binding layers. Schemas cost a local model nothing in
 * money and save it the guessing, which costs it minutes. */
export const LOCAL_PROFILE = [
  'document.info',
  'page.frames',
  'selection.get',
  'node.find',
  'node.get',
  'design.ir',
  'variables.get',
  'variables.match',
  'node.fromJsx',
  'node.bind',
  'node.screenshot',
]

/** Which connected file a `target` string means, the same way the bridge widens a match:
 * session or handle exactly, then a unique substring of the handle or the file name. */
export function resolveHandle(target, files) {
  if (typeof target !== 'string' || !target) return null
  const list = Array.isArray(files) ? files : []
  const exact = list.find((f) => f.handle === target || f.session === target)
  if (exact) return exact.handle
  const needle = target.toLowerCase()
  const partial = list.filter((f) => String(f.handle || '').toLowerCase().includes(needle) || String(f.file || '').toLowerCase().includes(needle))
  return partial.length === 1 ? partial[0].handle : null
}

/**
 * A write aimed at a file other than the configured default, or null when it is fine. Reads stay
 * allowed — a task may well compare two files — but a write lands in a real file someone else
 * may be working in, and a small model that drifted there should be stopped, not trusted.
 */
export function otherFileWrite({ defaultTarget, target, opNames, catalogue, files, allowOther = false }) {
  if (!defaultTarget || !target || allowOther) return null
  const writes = (opNames || []).filter((name) => catalogue.ops.find((op) => op.name === name)?.mutates)
  if (writes.length === 0) return null
  const wanted = resolveHandle(target, files)
  const home = resolveHandle(defaultTarget, files)
  if (wanted && home && wanted === home) return null
  if (!wanted && target === defaultTarget) return null
  return (
    `refused: ${writes.join(', ')} would write to "${target}", but this session's default file is "${defaultTarget}". ` +
    'Leave target out to write to the default. Another file is written only when the server runs with ' +
    'ALLCREW_MCP_ALLOW_OTHER_FILES=1 — and only when the task names that file.'
  )
}

/** Why a node.build answer built nothing, or null when it made something (or was a dry run). */
export function builtNothing(result) {
  if (!result || typeof result !== 'object' || result.dryRun === true) return null
  const nodes = Array.isArray(result.nodes) ? result.nodes : null
  if (!nodes) return null
  if (nodes.some((entry) => entry && typeof entry.node === 'string')) return null
  const errors = nodes.map((entry) => entry?.error).filter(Boolean)
  return (
    `node.build made nothing${errors.length ? ': ' + [...new Set(errors)].slice(0, 4).join(' · ') : ''}. ` +
    'node.build only builds node.spec\'s answer (nodes: [{ source, spec, before }]) — it copies layers between files. ' +
    'To create layers from scratch use node.fromJsx {tree:{type:"AutoLayout", props:{…}, children:[…]}}, then node.bind.'
  )
}

/** Nearest op names for a name that does not exist: ranked by how many of its words (camelCase
 * split too — `createFromJsx` is create, from, jsx) appear in an op's name, then its summary. */
export function nearestOps(name, catalogue, limit = 5) {
  const words = String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
  if (words.length === 0) return []
  return catalogue.ops
    .map((op, index) => {
      const opName = op.name.toLowerCase()
      const summary = String(op.summary || '').toLowerCase()
      let score = 0
      for (const word of words) score += opName.includes(word) ? 3 : summary.includes(word) ? 1 : 0
      return { name: op.name, score, index }
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((hit) => hit.name)
}

/** Add a hint to a tool result: in the text a model reads and in the structured half. */
function withHint(result, hint, extra = {}, isError = result.isError) {
  const text = result.content?.[0]?.text ?? ''
  return {
    ...result,
    content: [{ type: 'text', text: `${text}\n\n${hint}` }],
    structuredContent: { ...(result.structuredContent || {}), hint, ...extra },
    ...(isError ? { isError: true } : {}),
  }
}

/** One op's failure, explained: its schema after a param error, the nearest names after an
 * unknown op. */
function explainOne(op, code, catalogue, describe) {
  if (code === 'unknown_op') {
    const near = nearestOps(op, catalogue)
    return near.length ? { hint: `There is no op "${op}". Nearest: ${near.join(', ')}.`, extra: { nearest: near } } : null
  }
  if (!PARAM_CODES.has(code)) return null
  const entry = catalogue.ops.find((candidate) => candidate.name === op)
  if (!entry) return null
  const schema = describe(entry)
  return {
    hint: `The params "${op}" takes (retry with exactly these; ! = required):\n${JSON.stringify(schema.params)}` +
      (schema.notes ? `\nNotes: ${schema.notes}` : ''),
    extra: { schema: { op, params: schema.params } },
  }
}

/**
 * Review a finished tool result for the ops it ran. `calls` is the op names in order (one for a
 * single call). Returns the result unchanged when there is nothing to add.
 */
export function reviewResult(result, calls, catalogue, describe) {
  if (!result || !Array.isArray(calls) || calls.length === 0) return result
  const content = result.structuredContent || {}

  if (content.batch === true && Array.isArray(content.results)) {
    const hints = []
    let failed = false
    content.results.forEach((entry, index) => {
      const op = entry?.op || calls[index]
      if (entry && entry.ok === false) {
        failed = true
        const explained = explainOne(op, entry.code, catalogue, describe)
        if (explained) hints.push(`call ${index} (${op}): ${explained.hint}`)
      } else if (op === 'node.build') {
        const why = builtNothing(entry?.result)
        if (why) {
          failed = true
          hints.push(`call ${index} (node.build): ${why}`)
        }
      }
    })
    if (hints.length === 0) return failed && !result.isError ? { ...result, isError: true } : result
    return withHint(result, hints.join('\n\n'), {}, true)
  }

  const op = calls[0]
  if (result.isError) {
    const explained = explainOne(op, content.code, catalogue, describe)
    return explained ? withHint(result, explained.hint, explained.extra, true) : result
  }
  if (op === 'node.build') {
    const why = builtNothing(content.result)
    if (why) return withHint(result, why, { error: why }, true)
  }
  return result
}

/*
 * Params that arrive as a JSON-encoded string. Small local models (qwen3.5:9b through Ollama on
 * the -agentic-dev card task) send `params: "{\"tree\":{…}}"` — the right op, the right
 * arguments, one level of quoting too many — and then read "missing required parameter tree"
 * as a problem with the tree, retrying the same call until they run out of turns. The fix is to
 * read the string as what it so plainly is, and to say so; and when it does not parse, to name
 * the type as the problem.
 */

/** The error for a `params` (or a json param) that is a string and not valid JSON — with where it
 * broke, so the model fixes that spot instead of rewriting the arguments it had right. */
export function stringParamsError(name = 'params', where = '') {
  return `"${name}" arrived as a string; pass a JSON object, not a JSON-encoded string.` + (where ? ` It is not valid JSON: ${where}.` : '')
}

/** `…` + the text around one position, for an error a model can act on. */
function around(text, at) {
  const from = Math.max(0, at - 30)
  return `${from > 0 ? '…' : ''}${text.slice(from, at + 20)}${at + 20 < text.length ? '…' : ''}`
}

/**
 * Mend the slips a small model makes writing JSON by hand, and say which: a closer with no
 * opener (or one that ends the outer object while more keys follow — `…}}, "fill":"x"}` was
 * qwen's), a closer of the wrong kind, a trailing comma, a raw newline inside a string, and
 * whatever was left unclosed at the end. Returns `{ text, fixes }`.
 */
export function repairJson(source) {
  const out = []
  const stack = []
  const fixes = []
  let inString = false
  let escaped = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      else if (ch === '\n') {
        out.push('\\n')
        continue
      }
      out.push(ch)
      continue
    }
    if (ch === '"') {
      inString = true
      out.push(ch)
    } else if (ch === '{' || ch === '[') {
      stack.push(ch === '{' ? '}' : ']')
      out.push(ch)
    } else if (ch === '}' || ch === ']') {
      if (stack.length === 0) {
        fixes.push(`dropped an unbalanced \`${ch}\` at char ${i}`)
      } else if (stack.at(-1) === ch) {
        if (stack.length === 1 && /\S/.test(source.slice(i + 1))) {
          fixes.push(`dropped an unbalanced \`${ch}\` at char ${i}: ${around(source, i)}`)
        } else {
          stack.pop()
          out.push(ch)
        }
      } else if (stack.includes(ch)) {
        while (stack.at(-1) !== ch) out.push(stack.pop())
        fixes.push(`closed what was open before the \`${ch}\` at char ${i}`)
        stack.pop()
        out.push(ch)
      } else {
        fixes.push(`dropped a stray \`${ch}\` at char ${i}`)
      }
    } else if (ch === ',' && /^\s*[}\]]/.test(source.slice(i + 1))) {
      fixes.push(`dropped a trailing comma at char ${i}`)
    } else {
      out.push(ch)
    }
  }
  if (inString) {
    out.push('"')
    fixes.push('closed a string left open at the end')
  }
  if (stack.length > 0) {
    while (out.length && /[\s,]/.test(out.at(-1))) out.pop()
    fixes.push(`added the missing ${stack.slice().reverse().join('')} at the end`)
    while (stack.length) out.push(stack.pop())
  }
  return { text: out.join(''), fixes }
}

/**
 * A JSON object or array in a string, read leniently: `{ value }` when it parses, `{ value,
 * repaired: [fixes] }` when it parses after repairJson, `{ error }` (where it broke) when it does
 * not, and null when the string does not look like JSON at all.
 */
export function parseLenient(text) {
  const trimmed = String(text).trim()
  if (!/^[[{]/.test(trimmed)) return null
  let failure
  try {
    const value = JSON.parse(trimmed)
    if (value && typeof value === 'object') return { value }
    return null
  } catch (err) {
    failure = err
  }
  const { text: mended, fixes } = repairJson(trimmed)
  if (fixes.length > 0) {
    try {
      const value = JSON.parse(mended)
      if (value && typeof value === 'object') return { value, repaired: fixes }
    } catch {}
  }
  const where = jsonErrorAt(trimmed)
  if (where) return { error: `${where.reason} at char ${where.at}: ${around(trimmed, where.at)}` }
  return { error: String(failure?.message || failure) }
}

/** Where a JSON text first goes wrong, and how: `{ at, reason }`, or null when it is valid.
 * JSON.parse names the position for some errors and not for others ("Unexpected token 'A'"), and
 * a model fixes a spot much faster than it re-reads a whole argument. */
export function jsonErrorAt(text) {
  let i = 0
  const fail = (reason) => {
    throw { at: i, reason }
  }
  const space = () => {
    while (i < text.length && /\s/.test(text[i])) i++
  }
  const string = () => {
    i++
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') i++
      else if (text[i] === '\n') fail('a raw line break inside a string')
      i++
    }
    if (i >= text.length) fail('a string is never closed')
    i++
  }
  const value = () => {
    space()
    const ch = text[i]
    if (ch === '{') {
      i++
      space()
      if (text[i] === '}') return void i++
      for (;;) {
        space()
        if (text[i] !== '"') fail(`expected a "quoted" key, found ${text[i] === undefined ? 'the end' : `\`${text[i]}\``}`)
        string()
        space()
        if (text[i] !== ':') fail(`expected \`:\` after a key, found ${text[i] === undefined ? 'the end' : `\`${text[i]}\``}`)
        i++
        value()
        space()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === '}') return void i++
        fail(`expected \`,\` or \`}\`, found ${text[i] === undefined ? 'the end' : `\`${text[i]}\``}`)
      }
    }
    if (ch === '[') {
      i++
      space()
      if (text[i] === ']') return void i++
      for (;;) {
        value()
        space()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === ']') return void i++
        fail(`expected \`,\` or \`]\`, found ${text[i] === undefined ? 'the end' : `\`${text[i]}\``}`)
      }
    }
    if (ch === '"') return string()
    const literal = /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i))
    if (literal) return void (i += literal[0].length)
    fail(ch === undefined ? 'the text ends where a value should be' : `\`${ch}\` cannot start a value — text needs "quotes"`)
  }
  try {
    value()
    space()
    if (i < text.length) fail(`unbalanced \`${text[i]}\` — more text after the value ended`)
    return null
  } catch (err) {
    if (err && typeof err.at === 'number') return err
    throw err
  }
}

/**
 * The `params` object of an allcrew_channel_call (or one batch call): an object as it is; a
 * string holding a JSON object, parsed. Returns `{ params, coerced }` or `{ error }`.
 */
export function paramsObject(value, name = 'params') {
  if (value === undefined || value === null) return { params: {}, coerced: false }
  if (typeof value === 'string') {
    if (!value.trim()) return { params: {}, coerced: true }
    const parsed = parseLenient(value)
    if (parsed?.value && !Array.isArray(parsed.value)) {
      return { params: parsed.value, coerced: true, ...(parsed.repaired ? { repaired: parsed.repaired } : {}) }
    }
    return { error: stringParamsError(name, parsed?.error) }
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { error: `"${name}" must be a JSON object of the op's parameters, e.g. { "nodeId": "1:2" }.` }
  }
  return { params: value, coerced: false }
}

/**
 * Within one op's params, the values declared `json` or `string[]` that came as a JSON string:
 * parsed in place of the string. A string that looks like JSON (starts with { or [) and does not
 * parse is an error naming the param; any other string is left for the op to judge.
 * Returns `{ params, coerced: [names] }` or `{ error }`.
 */
export function coerceParamValues(params, specs) {
  if (!specs || !params || typeof params !== 'object') return { params, coerced: [], repaired: [] }
  let out = params
  const coerced = []
  const repaired = []
  for (const [key, spec] of Object.entries(specs)) {
    const value = params[key]
    if (typeof value !== 'string' || (spec?.type !== 'json' && spec?.type !== 'string[]')) continue
    const parsed = parseLenient(value)
    if (parsed?.value && (spec.type === 'json' || Array.isArray(parsed.value))) {
      if (out === params) out = { ...params }
      out[key] = parsed.value
      coerced.push(key)
      if (parsed.repaired) repaired.push(...parsed.repaired.map((fix) => `${key}: ${fix}`))
    } else if (parsed?.error) {
      return { error: stringParamsError(key, parsed.error) }
    }
  }
  return { params: out, coerced, repaired }
}

/** The line added to an answer whose params had to be parsed from a string. */
export function coercedNote(names, repaired = []) {
  return (
    `note: ${names.map((n) => `"${n}"`).join(', ')} arrived as a JSON string and was parsed — next time pass the object itself.` +
    (repaired.length ? ` It was not valid JSON and was repaired (${repaired.join('; ')}) — check the result is what you meant.` : '')
  )
}

/*
 * The names models reach for. Haiku called node.delete {nodeId} and node.remove {nodeId};
 * node.remove takes `nodes`. Both were refused, each costing a round trip to learn a spelling.
 * Where an op plainly means one thing, the other spelling is read as it — and the answer says so.
 */

/** Op names that do not exist, read as the op that does. Used only when the alias is not itself
 * an op on the roster. */
export const OP_ALIASES = {
  'node.delete': 'node.remove',
  'nodes.delete': 'node.remove',
  'nodes.remove': 'node.remove',
  'node.read': 'node.get',
  'node.createFromJsx': 'node.fromJsx',
  'node.jsx': 'node.fromJsx',
}

/** The spellings of "a node id" a model uses for one another. */
const ID_KEYS = ['nodeId', 'node', 'id', 'node_id', 'nodeID']

/** The op a name means: itself when the roster has it, else its alias when the roster has that. */
export function resolveOpAlias(name, catalogue) {
  const has = (op) => catalogue.ops.some((entry) => entry.name === op)
  if (has(name) || !OP_ALIASES[name] || !has(OP_ALIASES[name])) return { op: name }
  return { op: OP_ALIASES[name], aliased: `${name} → ${OP_ALIASES[name]}` }
}

/**
 * Node-id params under the name the op declares: `node`/`id` → `nodeId` where the op takes
 * nodeId, `nodeId`/`node`/`id` → `nodes: [..]` where it takes a list, a single id given for a
 * list wrapped, and node.bind rows' `nodeId`/`id` → `node`. Only a spelling the op does NOT
 * declare is renamed. Also: `target`/`fileKey` written inside params are lifted out (returned as
 * `lifted`), a JSX tree given as the params themselves is wrapped in `tree`, and an enum value
 * named by another word (design.ir detail "full") is read as the allowed one. Returns
 * `{ params, aliased: ["nodeId → nodes", …], lifted? }`.
 */
export function aliasParams(opName, params, specs) {
  if (!specs || !params || typeof params !== 'object' || Array.isArray(params)) return { params, aliased: [] }
  const out = { ...params }
  const aliased = []
  const spare = (key) => key in out && !(key in specs)
  if ('nodeId' in specs && !('nodeId' in out)) {
    const key = ID_KEYS.find(spare)
    if (key && typeof out[key] === 'string') {
      out.nodeId = out[key]
      delete out[key]
      aliased.push(`${key} → nodeId`)
    }
  }
  if ('nodes' in specs && !('nodes' in out)) {
    const key = ID_KEYS.find(spare) ?? (spare('ids') ? 'ids' : spare('nodeIds') ? 'nodeIds' : undefined)
    if (key && (typeof out[key] === 'string' || Array.isArray(out[key]))) {
      out.nodes = specs.nodes?.type === 'string[]' && typeof out[key] === 'string' ? [out[key]] : out[key]
      delete out[key]
      aliased.push(`${key} → nodes`)
    }
  }
  if (specs.nodes?.type === 'string[]' && typeof out.nodes === 'string' && !/^\s*\[/.test(out.nodes)) {
    out.nodes = [out.nodes]
    aliased.push('nodes: one id → [id]')
  }
  // The call's own arguments written inside params — the file it goes to, the answer budget: they
  // travel beside params, so lift them out instead of failing on "unknown parameter target".
  const lifted = {}
  for (const key of ['target', 'fileKey', 'maxBytes']) {
    if (spare(key)) {
      if ((typeof out[key] === 'string' && out[key]) || typeof out[key] === 'number') lifted[key] = out[key]
      delete out[key]
      aliased.push(`params.${key} → ${key}`)
    }
  }
  // A JSX tree written as the params themselves: { type, props, children } with no `tree` around it.
  if ('tree' in specs && !('tree' in out) && ['type', 'props', 'children'].some(spare)) {
    const tree = {}
    for (const key of ['type', 'props', 'children']) {
      if (spare(key)) {
        tree[key] = out[key]
        delete out[key]
      }
    }
    out.tree = tree
    aliased.push('{type, props, children} → tree')
  }
  // design.ir has both: detail tree|summary and format tree|flat — "flat" said to detail means format.
  if (opName === 'design.ir' && typeof out.detail === 'string' && out.detail.toLowerCase() === 'flat' && specs.format && !('format' in out)) {
    delete out.detail
    out.format = 'flat'
    aliased.push('detail: "flat" → format: "flat"')
  }
  // A tree carrying the call's own parentId at its root — a params string closed one brace early
  // and repaired put it there. It addresses the call, not the element.
  if ('tree' in specs && 'parentId' in specs && !('parentId' in out) && out.tree && typeof out.tree === 'object' && !Array.isArray(out.tree)) {
    if (typeof out.tree.parentId === 'string' && out.tree.parentId) {
      const { parentId, ...tree } = out.tree
      out.tree = tree
      out.parentId = parentId
      aliased.push('tree.parentId → parentId')
    }
  }
  // "Collection:name" → "Collection/name", the qualified form every plugin version resolves.
  if (opName === 'node.fromJsx' && out.tree && typeof out.tree === 'object') {
    out.tree = structuredClone(out.tree)
    const changed = qualifyVariables(out.tree)
    if (changed.length) aliased.push(...changed.map((ref) => `variable "${ref}" → "${ref.replace(':', '/')}"`))
  }
  if (opName === 'node.bind' && Array.isArray(out.bindings)) {
    out.bindings = out.bindings.map((row) => {
      const ref = row && typeof row === 'object' ? row.variable : undefined
      if (!isColonQualified(ref)) return row
      aliased.push(`variable "${ref}" → "${ref.replace(':', '/')}"`)
      return { ...row, variable: ref.replace(':', '/') }
    })
  }
  // An enum value a model reaches for that names an allowed one under another word.
  for (const [key, spec] of Object.entries(specs)) {
    if (!Array.isArray(spec?.enum) || typeof out[key] !== 'string' || spec.enum.includes(out[key])) continue
    const said = out[key]
    const lower = said.trim().toLowerCase()
    const to = spec.enum.find((value) => String(value).toLowerCase() === lower) ?? ENUM_ALIASES[`${opName}.${key}`]?.[lower] ?? ENUM_ALIASES[key]?.[lower]
    if (to !== undefined && spec.enum.includes(to)) {
      out[key] = to
      aliased.push(`${key}: "${said}" → "${to}"`)
    }
  }
  if (opName === 'node.bind' && Array.isArray(out.bindings)) {
    out.bindings = out.bindings.map((row, index) => {
      if (!row || typeof row !== 'object' || 'node' in row) return row
      const key = ID_KEYS.find((candidate) => candidate !== 'node' && typeof row[candidate] === 'string')
      if (!key) return row
      const { [key]: id, ...rest } = row
      aliased.push(`bindings[${index}].${key} → node`)
      return { node: id, ...rest }
    })
  }
  const extra = Object.keys(lifted).length ? { lifted } : {}
  return aliased.length ? { params: out, aliased, ...extra } : { params, aliased }
}

/** "theme-dark:bg/surface" — a collection, a colon, a name; never a `VariableID:` or a library key. */
function isColonQualified(ref) {
  return typeof ref === 'string' && /^[^:/\s][^:/]*:[^:]+$/.test(ref) && !/^VariableID:/i.test(ref)
}

/** Rewrite colon-qualified variable names inside a JSX tree, in place; returns the ones changed. */
function qualifyVariables(node, changed = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => qualifyVariables(child, changed))
    return changed
  }
  if (!node || typeof node !== 'object') return changed
  const props = node.props && typeof node.props === 'object' && !Array.isArray(node.props) ? node.props : null
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (typeof value === 'string') {
        const m = /^(\s*var\s*[:(]\s*)(.+?)(\s*\)?\s*)$/i.exec(value)
        if (m && isColonQualified(m[2])) {
          changed.push(m[2])
          props[key] = m[1] + m[2].replace(':', '/') + m[3]
        }
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const field of ['variable', '$variable', 'var', 'token']) {
          if (isColonQualified(value[field])) {
            changed.push(value[field])
            props[key] = { ...value, [field]: value[field].replace(':', '/') }
          }
        }
      }
    }
  }
  if (node.children !== undefined) qualifyVariables(node.children, changed)
  return changed
}

/** Enum words a model uses for an allowed value — by `op.param`, then by param name alone. */
const ENUM_ALIASES = {
  'design.ir.detail': { full: 'tree', all: 'tree', complete: 'tree', deep: 'tree', outline: 'summary', brief: 'summary', compact: 'summary', short: 'summary' },
}

/** The line added to an answer whose op or param names were read as others. */
export function aliasedNote(aliased) {
  return `note: read ${aliased.join(', ')} — the names this op declares; use them next time.`
}
