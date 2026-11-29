/*
 * Per-response budget for the MCP front — what keeps one heavy read from spending a session.
 *
 * An answer larger than `maxBytes` is cut STRUCTURALLY, not as text: the biggest array keeps a
 * prefix of its items and the biggest string keeps a prefix of its characters, until the whole
 * answer fits. Every cut is reported where an agent can act on it — the path, how much was kept,
 * and the offset to resume from — in the same `nextOffset` / `nextByteOffset` vocabulary
 * NODE_EXPORT's parted renders already use, so an agent that has paged one has paged them all.
 * A half-sliced JSON text would fit too, but nothing could read it.
 *
 * Pure: no I/O, no clock. The store that keeps the full answer for the continuation call is
 * passed in, so tests drive it without timers.
 */

const encoder = new TextEncoder()

/** Bytes of a value as the client will receive it (compact JSON, UTF-8). */
export function jsonBytes(value) {
  return encoder.encode(JSON.stringify(value) ?? '').length
}

/** `result.variables[3].name` ⇄ ['result', 'variables', 3, 'name']. Keys holding `.`/`[` are not
 * addressable this way — the answers this cuts never use them. */
export function formatPath(segments) {
  let out = ''
  for (const segment of segments) {
    if (typeof segment === 'number') out += `[${segment}]`
    else out += out ? `.${segment}` : segment
  }
  return out
}

export function parsePath(text) {
  const out = []
  if (typeof text !== 'string' || text === '') return out
  for (const match of text.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    out.push(match[2] !== undefined ? Number(match[2]) : match[1])
  }
  return out
}

export function getPath(value, segments) {
  let at = value
  for (const segment of segments) {
    if (at === null || typeof at !== 'object') return undefined
    at = at[segment]
  }
  return at
}

/** Strings shorter than this are never cut — a name or an id sliced in half helps nobody. */
const MIN_STRING_CUT = 512

/** Every cuttable spot in the tree with its serialized size, biggest first. */
function candidates(value, path = [], out = []) {
  if (Array.isArray(value)) {
    if (value.length > 0) out.push({ path, kind: 'array', bytes: jsonBytes(value), length: value.length })
    value.forEach((item, index) => candidates(item, [...path, index], out))
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) candidates(child, [...path, key], out)
  } else if (typeof value === 'string' && value.length > MIN_STRING_CUT) {
    out.push({ path, kind: 'string', bytes: jsonBytes(value), length: value.length })
  }
  return out
}

function setPath(root, segments, next) {
  let at = root
  for (let i = 0; i < segments.length - 1; i++) at = at[segments[i]]
  at[segments[segments.length - 1]] = next
}

/**
 * Cut `value` until it serializes within `maxBytes`. Answers `{ value, cuts }` — `cuts` empty when
 * nothing had to go. `indexBase` shifts the first segment's array indices: a continuation page of
 * items 40.. reports its own nested cuts at their real index (`[41].children`), not at `[1]`.
 */
export function fitToBudget(input, maxBytes, { basePath = [], indexBase = 0 } = {}) {
  if (!(maxBytes > 0) || jsonBytes(input) <= maxBytes) return { value: input, cuts: [] }
  let value = structuredClone(input)
  const cuts = []
  const realPath = (segments) =>
    [...basePath, ...segments.map((segment, i) => (i === 0 && typeof segment === 'number' ? segment + indexBase : segment))]
  // Bounded: every pass shortens one array or string, and a pathological tree still stops —
  // answering a little over budget beats looping.
  for (let pass = 0; pass < 64; pass++) {
    const total = jsonBytes(value)
    if (total <= maxBytes) break
    const spots = candidates(value).sort((a, b) => b.bytes - a.bytes)
    let spot = spots[0]
    if (!spot) break
    /* Cut where the weight is. A short list whose bulk sits in ONE item — a batch of two answers,
     * one of them a whole palette — loses that item outright if cut at the list. Descend while a
     * spot nested inside holds more than half the bytes, and cut there instead. */
    for (let depth = 0; depth < 32; depth++) {
      const inner = spots.find(
        (c) => c.path.length > spot.path.length && spot.path.every((segment, i) => segment === c.path[i]) && c.bytes * 2 > spot.bytes
      )
      if (!inner) break
      spot = spots
        .filter((c) => c.path.length > spot.path.length && spot.path.every((segment, i) => segment === c.path[i]) && c.bytes * 2 > spot.bytes)
        .sort((a, b) => a.path.length - b.path.length || b.bytes - a.bytes)[0]
    }
    /* Share the cut. The biggest spot only gives up enough to fall to the next biggest one it is
     * not nested in (or half the excess, when they are level), so a code string and a variable
     * list both come back partly rather than one whole and the other empty. */
    const isNested = (a, b) => a.length <= b.length && a.every((segment, i) => segment === b[i])
    const rival = spots.find((c) => c !== spot && !isNested(c.path, spot.path) && !isNested(spot.path, c.path))
    const fullExcess = total - maxBytes
    const excess = rival ? Math.min(fullExcess, Math.max(spot.bytes - rival.bytes, Math.ceil(fullExcess / 2), 64)) : fullExcess
    const current = getPath(value, spot.path)
    const key = formatPath(spot.path)
    const prior = cuts.find((cut) => cut.local === key)
    let next
    let keep
    if (spot.kind === 'string') {
      keep = Math.floor(current.length * Math.max(0, (spot.bytes - excess - 64) / spot.bytes))
      keep = Math.min(keep, current.length - 1)
      next = current.slice(0, keep)
    } else {
      // The longest prefix that clears the excess: items are alike more often than not, so start
      // from the proportional guess and walk down until it fits this array's share.
      const target = spot.bytes - excess - 16
      keep = Math.max(0, Math.min(current.length - 1, Math.floor((current.length * target) / spot.bytes)))
      while (keep > 0 && jsonBytes(current.slice(0, keep)) > target) keep = Math.floor(keep * 0.8)
      next = current.slice(0, keep)
    }
    if (spot.path.length === 0) value = next
    else setPath(value, spot.path, next)
    if (prior) prior.kept = keep
    else cuts.push({ local: key, path: formatPath(realPath(spot.path)), kind: spot.kind, total: current.length, kept: keep })
  }
  return finalize(value, cuts, indexBase)
}

/** Drop cuts nested inside an array item that a later cut removed — nothing left to resume. */
function finalize(value, cuts, indexBase) {
  const out = []
  for (const cut of cuts) {
    if (cut.local !== '' && getPath(value, parsePath(cut.local)) === undefined) continue
    out.push(
      cut.kind === 'string'
        ? { path: cut.path, totalBytes: cut.total, nextByteOffset: cut.kept }
        : { path: cut.path, total: cut.total, kept: cut.kept, nextOffset: cut.kept + (cut.local === '' ? indexBase : 0) }
    )
  }
  return { value, cuts: out }
}

/**
 * A continuation of one cut: items `offset..` of the array (or characters `byteOffset..` of the
 * string) at `path` in the full answer, fitted to the same budget, with its own next offset.
 */
export function continuation(full, path, { offset, byteOffset, maxBytes }) {
  const segments = parsePath(path)
  const at = getPath(full, segments)
  if (typeof at === 'string') {
    const start = Math.max(0, Math.min(at.length, Number(byteOffset ?? offset ?? 0) || 0))
    const room = Math.max(1, Math.floor((maxBytes || at.length) - 256))
    let end = Math.min(at.length, start + room)
    while (end > start && jsonBytes(at.slice(start, end)) > room) end = start + Math.floor((end - start) * 0.9)
    return {
      path,
      byteOffset: start,
      totalBytes: at.length,
      text: at.slice(start, end),
      ...(end < at.length ? { nextByteOffset: end } : { last: true }),
    }
  }
  if (!Array.isArray(at)) return { error: `nothing to page at "${path}" — it is ${at === undefined ? 'missing' : typeof at}` }
  const start = Math.max(0, Math.min(at.length, Number(offset ?? 0) || 0))
  const rest = at.slice(start)
  const fitted = fitToBudget(rest, maxBytes, { basePath: segments, indexBase: start })
  const kept = fitted.value.length
  const nested = fitted.cuts.filter((cut) => cut.path !== formatPath(segments))
  return {
    path,
    offset: start,
    total: at.length,
    items: fitted.value,
    ...(start + kept < at.length ? { nextOffset: start + kept } : { last: true }),
    ...(nested.length ? { truncated: nested } : {}),
  }
}

/**
 * Holds full answers for their continuation calls. Small and short-lived on purpose: a cursor is
 * for reading the rest NOW, and a session that keeps megabytes alive for an hour is the leak this
 * exists to prevent on the other side.
 */
export function createStore({ max = 8, ttlMs = 15 * 60_000, now = () => Date.now() } = {}) {
  const entries = new Map()
  let counter = 0
  return {
    put(value) {
      // `more-…`, never a bare number: an op's own paging hands back numeric `nextCursor`s, and a
      // model that saw both fed one to the other.
      const id = `more-${(++counter).toString(36)}${Math.random().toString(36).slice(2, 6)}`
      entries.set(id, { value, at: now() })
      while (entries.size > max) entries.delete(entries.keys().next().value)
      return id
    },
    get(cursor) {
      const entry = entries.get(cursor)
      if (!entry) return undefined
      if (now() - entry.at > ttlMs) {
        entries.delete(cursor)
        return undefined
      }
      return entry.value
    },
    get size() {
      return entries.size
    },
  }
}

/** What a cut answer's `truncated` block costs, held back from the budget so the WHOLE reply —
 * the block included — lands within it. */
const TRUNCATED_BLOCK_ROOM = 640

/**
 * Hold one whole answer body to `maxBytes`: within it, the body as it is; over it, the full body
 * goes into `store` and the cut one comes back with `truncated: { moreId, totalBytes, maxBytes,
 * cuts, next }`. Shared by the bridge's `/call` and the MCP front, so a curl agent and an MCP
 * client page the same answers the same way. `next` is the caller's own instruction for reading
 * the rest — the route to use differs between the two.
 */
export function budgetBody(body, maxBytes, store, next) {
  if (!(maxBytes > 0) || !body || typeof body !== 'object') return body
  const totalBytes = jsonBytes(body)
  if (totalBytes <= maxBytes) return body
  const fitted = fitToBudget(body, Math.max(256, maxBytes - TRUNCATED_BLOCK_ROOM))
  if (fitted.cuts.length === 0) return body
  const moreId = store.put(body)
  return { ...fitted.value, truncated: { moreId, totalBytes, maxBytes, cuts: fitted.cuts, next } }
}

/** A `maxBytes` value as a caller sent it: a non-negative integer, or `fallback` when it is
 * missing or nonsense. */
export function budgetOf(value, fallback) {
  const n = Number(value)
  return value !== undefined && value !== null && value !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

/** The id a continuation call names: `moreId`, or the `cursor` / `id` older callers send. */
export function moreIdOf(body) {
  for (const key of ['moreId', 'id', 'cursor']) {
    if (body?.[key] !== undefined && body[key] !== null && body[key] !== '') return body[key]
  }
  return undefined
}

/** Why a continuation id found nothing — and when it is plainly an op's own paging cursor, where
 * that one goes instead. */
export function staleMoreId(id) {
  const opCursor = typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id))
  return opCursor
    ? `${id} is an op's own paging cursor (its nextCursor) — call that op again with params.cursor: ${id} and the same filters. ` +
        'This route reads only a cut answer, by its truncated.moreId.'
    : 'that moreId has expired or was never issued — run the op again (narrower, if you can).'
}
