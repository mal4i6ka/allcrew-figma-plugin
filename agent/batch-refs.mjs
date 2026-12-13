/* The /calls loop awaits each step. A name belongs to that loop, not to the bridge or the
 * plugin. Figma ids repeat across documents, so the file is part of every binding. */

const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/

function one(rows) {
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.ok !== false ? rows[0] : null
}

// More than one field can have been written to the same layer.
function writtenNode({ results }) {
  const id = results?.[0]?.node
  return id && Array.isArray(results) && results.every((row) => row?.ok && row.node === id) ? id : null
}

const NODE_REPLIES = {
  __proto__: null,
  NODE_CREATE: 'NODES_CREATED',
  NODE_CLONE: 'NODES_CLONED',
  NODE_SET: 'NODES_SET',
}

function pluginNode({ command, replies, refused, stillRunning }) {
  const type = NODE_REPLIES[command]
  if (!type || refused || stillRunning || !Array.isArray(replies)) return null
  let report
  for (const reply of replies) {
    if (reply?.type !== type) continue
    if (report || reply.dryRun || reply.failed || reply.refused?.length) return null
    report = reply
  }
  const row = one(report?.nodes)
  return command === 'NODE_CREATE' ? row?.id : row?.node
}

// Never search a reply recursively for an id. A copy reports its SOURCE too, a board its page,
// a JSX tree its parent, and some non-node ops (notifications, inbox messages) have ids too.
const RESULT_IDS = {
  __proto__: null,
  'plugin.call': pluginNode,
  'node.importDom': (r) => r.id,
  'node.fromJsx': (r) => r.created?.id,
  'node.get': (r) => r.id,
  'node.find': (r) => r.complete === false || r.matched > 1 ? null : one(r.nodes)?.id,
  'selection.get': (r) => one(r.nodes)?.id,
  'node.focus': (r) => one(r.nodes)?.node?.id,
  'node.duplicate': (r) => one(r.results)?.node,
  'node.copy': (r) => one(r.results)?.copy,
  'node.build': (r) => one(r.nodes)?.node,
  'node.transfer': (r) => one(r.nodes)?.node,
  'node.bind': writtenNode,
  'node.style': writtenNode,
  'node.move': writtenNode,
  'component.describe': writtenNode,
  'text.normalize': writtenNode,
  'export.configure': (r) => one(r.nodes)?.node,
  'component.restore': (r) => r.component?.id,
  'instance.detach': (r) => one(r.results)?.newId,
  'instance.swap': (r) => one(r.rows)?.newId ?? one(r.rows)?.id,
  'board.render': (r) => r.board?.id,
  'video.place': (r) => r.node?.id,
  'node.screenshot': (r) => r.node?.id,
  'image.plate': (r) => r.node?.id,
  'buzz.content.set': (r) => r.node?.id,
  'buzz.resize': (r) => r.node?.id,
  'data.set': (r) => r.nodeId,
  'data.get': (r) => r.nodeId,
}

/** The one layer an answer names, for both `as` and an inferred returnScreenshot. */
export function resultNodeId({ ok, op, result, broadcast }) {
  if (!ok || broadcast || !result || result.dryRun || result.ok === false) return null
  const id = RESULT_IDS[op]?.(result)
  return typeof id === 'string' && id.trim() !== '' ? id : null
}

// Only the indicated slots are node references. In particular never walk JSX, DOM, portable
// node specs, styles or variables. Reuse every unchanged object/array.
function fields(value, keys, resolve) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  let out = value
  for (const key of keys) {
    if (value[key] === undefined) continue
    const next = resolve(value[key])
    if (next === value[key]) continue
    if (out === value) out = { ...value }
    out[key] = next
  }
  return out
}

function each(value, resolve) {
  if (!Array.isArray(value)) return resolve(value)
  let out = value
  for (let i = 0; i < value.length; i++) {
    const next = resolve(value[i])
    if (next === value[i]) continue
    if (out === value) out = value.slice()
    out[i] = next
  }
  return out
}

function pluginParams(params, resolve) {
  if (!NODE_REPLIES[params.command]) return params
  const create = params.command === 'NODE_CREATE'
  const props = (value) => {
    const placed = fields(value, ['parent', 'parentId', 'swap', 'mainComponent'], resolve)
    return fields(placed, ['links', 'reactions'], (links) => each(links, (link) => fields(link, ['to'], resolve)))
  }
  const nodes = (rows) => each(rows, (row) => {
    const layer = fields(row, ['props'], props)
    if (!create) return fields(layer, ['node', 'id'], resolve)
    // `of` can also hold SVG source, an image hash, or a URL, depending on the kind.
    const spec = layer?.kind === 'instance' || layer?.kind === 'asset' || layer?.kind === 'textPath'
      ? fields(layer, ['of'], resolve) : layer
    return fields(spec, ['children'], nodes)
  })
  return fields(params, ['params'], (args) => fields(create ? fields(args, ['parent'], resolve) : args, ['nodes'], nodes))
}

function resolvedParams(op, params, resolve, resolveSource) {
  if (!params) return params
  const base = fields(params, ['nodeId', 'pageId', 'parentId', 'within', 'restoreFrom'], resolve)
  const rows = (key, keys) => fields(base, [key], (list) => each(list, (row) =>
    typeof row === 'string' ? resolve(row) : fields(row, keys, resolve)))
  switch (op) {
    case 'plugin.call': return pluginParams(base, resolve)
    case 'node.bind': return rows('bindings', ['node'])
    case 'node.style': return rows('assignments', ['node', 'like'])
    case 'component.describe': return rows('components', ['node'])
    case 'node.move':
    case 'node.duplicate': return rows('nodes', ['node', 'parent'])
    case 'node.copy':
    case 'export.configure': return rows('nodes', ['node'])
    case 'node.importDom':
    case 'node.build': return fields(base, ['parent'], resolve)
    case 'node.transfer': return fields(fields(base, ['parent'], resolve), ['nodes'], (ids) => each(ids, resolveSource))
    case 'frames.compare': return fields(base, ['a', 'b'], resolve)
    case 'instance.swap': return fields(fields(base, ['to', 'set'], resolve), ['nodes'], (ids) => each(ids, resolve))
    case 'canvas.arrange': {
      const grid = fields(base, ['grid'], (list) => each(list, (ids) => each(ids, resolve)))
      const move = fields(grid, ['move'], (row) => fields(row, ['nodes'], (ids) => each(ids, resolve)))
      return fields(move, ['focus'], resolve)
    }
    case 'node.focus':
    case 'node.remove':
    case 'node.spec':
    case 'instance.detach':
    case 'text.normalize':
    case 'export.run': return fields(base, ['nodes'], (ids) => each(ids, resolve))
    default: return base
  }
}

function refused(error, answer) {
  return { code: 400, body: { ...answer, ok: false, code: 'param_invalid', retryable: false, error } }
}

/** Wrap runCall once per /calls request. scopeOf resolves the live session or REST file key
 * before dispatch; node.transfer reads ids in `from` and creates its result in `to`. */
export function createBatchRunner(runCall, scopeOf) {
  const names = new Map()
  const scope = (body, side) => scopeOf(body.op === 'node.transfer' ? { target: body.params?.[side] } : body)

  function resolveNodeId(value, body, side = 'to') {
    if (typeof value !== 'string' || !value.startsWith('$')) return value
    if (value.startsWith('$$')) return value.slice(1)
    const name = value.slice(1)
    if (!NAME.test(name)) return value
    if (!names.has(name)) throw new Error(`Unknown ${value} — declare it with "as" in an earlier call in this batch`)
    const bound = names.get(name)
    if (!bound) throw new Error(`Cannot use ${value} — its call failed or returned no single node`)
    if (body.target === '*' || bound.scope !== scope(body, side)) throw new Error(`${value} belongs to a different file`)
    return bound.id
  }

  async function runBatchCall(body, signal) {
    const { as, op } = body
    if (as !== undefined) {
      if (typeof as !== 'string' || !NAME.test(as)) return refused('"as" must match [A-Za-z_][A-Za-z0-9_-]{0,63}')
      if (names.has(as)) return refused(`Duplicate batch alias "${as}"`)
      // Reserve even a failed step's name: continueOnError must not silently retarget it.
      names.set(as, null)
      const unsupported = op === 'plugin.call' && (!NODE_REPLIES[body.params?.command] || body.params?.params?.dryRun === true)
      if (!RESULT_IDS[op] || unsupported || body.target === '*' || body.params?.dryRun === true) {
        return refused(`Cannot bind $${as} — use an operation that returns one live node in one file`)
      }
    }

    const resolve = (id) => resolveNodeId(id, body)
    let params, returnScreenshot
    try {
      params = resolvedParams(op, body.params, resolve, (id) => resolveNodeId(id, body, 'from'))
      returnScreenshot = fields(body.returnScreenshot, ['nodeId'], resolve)
    } catch (error) {
      return refused(error.message)
    }
    const file = as === undefined ? null : scope(body, 'to')
    const request = params === body.params && returnScreenshot === body.returnScreenshot ? body : { ...body, params, returnScreenshot }
    const answer = await runCall(request, signal)
    if (as === undefined) return answer
    answer.body.as = as
    if (answer.body.ok) {
      const id = resultNodeId(answer.body)
      if (!id || file == null) {
        // A write may already have happened. Keep its complete report, not a retry suggestion.
        return refused(`Call completed but cannot bind $${as} — expected one successful node in one file`, answer.body)
      }
      names.set(as, { id, scope: file })
    }
    return answer
  }

  runBatchCall.resolveNodeId = resolveNodeId
  return runBatchCall
}
