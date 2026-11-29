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
    '4. Create layers with node.fromJsx, then node.bind; node.build is only for node.spec\'s answer. Check with node.screenshot.',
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

/** The error for a `params` (or a json param) that is a string and not valid JSON. */
export function stringParamsError(name = 'params') {
  return `"${name}" arrived as a string; pass a JSON object, not a JSON-encoded string.`
}

/** A JSON object or array encoded in a string → the value, or null when it is not one. */
function parsedStructure(text) {
  const trimmed = text.trim()
  if (!/^[[{]/.test(trimmed)) return null
  try {
    const value = JSON.parse(trimmed)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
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
    const parsed = parsedStructure(value)
    return parsed && !Array.isArray(parsed) ? { params: parsed, coerced: true } : { error: stringParamsError(name) }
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
  if (!specs || !params || typeof params !== 'object') return { params, coerced: [] }
  let out = params
  const coerced = []
  for (const [key, spec] of Object.entries(specs)) {
    const value = params[key]
    if (typeof value !== 'string' || (spec?.type !== 'json' && spec?.type !== 'string[]')) continue
    const parsed = parsedStructure(value)
    if (parsed && (spec.type === 'json' || Array.isArray(parsed))) {
      if (out === params) out = { ...params }
      out[key] = parsed
      coerced.push(key)
    } else if (/^\s*[[{]/.test(value)) {
      return { error: stringParamsError(key) }
    }
  }
  return { params: out, coerced }
}

/** The line added to an answer whose params had to be parsed from a string. */
export function coercedNote(names) {
  return `note: ${names.map((n) => `"${n}"`).join(', ')} arrived as a JSON string and was parsed — next time pass the object itself.`
}
