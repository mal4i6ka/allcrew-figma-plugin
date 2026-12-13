#!/usr/bin/env node
/*
 * allcrew-channel-mcp — an MCP (Model Context Protocol) front for the AllCrew Figma Workspace bridge.
 *
 * The bridge already gives a CLI something conventional to talk to (POST /call over loopback).
 * This process gives an *MCP client* — Claude Desktop, Claude Code, Cursor, Codex — the same
 * thing in the one wire format they all already speak, so driving the open Figma file needs no
 * SKILL.md and no `curl`: the client lists tools and calls them like any other server.
 *
 *     MCP client (Claude Desktop, Cursor, …)          plugin (open in Figma)
 *        │  stdio: JSON-RPC (initialize, tools/*)         │
 *        ▼                                                │  WebSocket /plugin/ws
 *      mcp.mjs ── POST /call {op, params, target} ──▶ bridge.mjs ──┤
 *        ◄──────────── the op's answer ─────────────────────┘
 *
 * It is a *client* of the bridge, exactly like agent/allcrew-channel.mjs is — not a replacement.
 * The bridge is what the plugin dials out to and where the read/write gates, the op registry
 * and the file-delivery live; this only translates. So the model is the same one the bridge
 * already has: one bridge per machine, and as many MCP clients as you like, each spawning its
 * own copy of this script and forwarding to that single bridge.
 *
 * Transport: MCP stdio — newline-delimited JSON-RPC on stdin/stdout, one message per line,
 * never an embedded newline (JSON.stringify escapes them). Everything human goes to stderr, so
 * stdout stays a clean protocol stream.
 *
 * Configure it in an MCP client (path is this file, wherever it was saved):
 *
 *     { "mcpServers": { "allcrew-channel": { "command": "node",
 *                                         "args": ["/abs/path/to/mcp.mjs"] } } }
 *
 * Environment (shared with agent/allcrew-channel.mjs, so a machine that ran the bridge needs no
 * setup):
 *   ALLCREW_CHANNEL_AGENT_URL          default http://127.0.0.1:8788
 *   ALLCREW_CHANNEL_AGENT_SECRET       optional — else the file the bridge minted
 *   ALLCREW_CHANNEL_AGENT_SECRET_FILE  default ~/.allcrew-channel/agent-secret
 *   ALLCREW_CHANNEL_AGENT_FILE         optional default target (a handle, part of a name, or "*")
 *   ALLCREW_CHANNEL_AGENT_FILES        same artifact root as the bridge, for requested PNG previews
 *   ALLCREW_CHANNEL_DEFAULT_WAIT_MS    how long a call waits for that file to reconnect (default 8000)
 *   ALLCREW_MCP_TOOLS                  compact (default) | full — or pass --tools=full. Compact lists
 *                                      a few tools plus a one-line-per-group catalogue; full lists one
 *                                      typed tool per op (~77k tokens of schemas on 1.16.1).
 *   ALLCREW_MCP_GROUPS                 compact mode: op groups (or op names) to list as typed tools
 *                                      from the start, comma-separated — e.g. "design,variables".
 *   ALLCREW_MCP_PROFILE                local — list the ~10 ops a task starts with as typed tools
 *                                      (reads, tokens, node.fromJsx, node.bind): for local or small
 *                                      models, which guess less with a schema in front of them.
 *   ALLCREW_MCP_ALLOW_OTHER_FILES      1 — let writes go to an open file other than
 *                                      ALLCREW_CHANNEL_AGENT_FILE. Off: such a write is refused.
 *   ALLCREW_MCP_MAX_BYTES              per-answer budget, default 48000; 0 turns it off. Bigger
 *                                      answers are cut structurally and paged by allcrew_channel_more.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fidelityInstructions } from './design-policy.mjs'
import { budgetBody, budgetOf as parseBudget, createStore, continuation, moreIdOf, staleMoreId } from './budget.mjs'
import { buildCatalogue, catalogueText, groupOf, rosterSignature, selectOps } from './catalogue.mjs'
import {
  LOCAL_PROFILE,
  coerceParamValues,
  aliasParams,
  aliasedNote,
  coercedNote,
  parseLenient,
  resolveOpAlias,
  otherFileWrite,
  paramsObject,
  playbook,
  reviewResult,
  stringParamsError,
} from './assist.mjs'

const BASE = (process.env.ALLCREW_CHANNEL_AGENT_URL || 'http://127.0.0.1:8788').replace(/\/+$/, '')
const SECRET_FILE =
  process.env.ALLCREW_CHANNEL_AGENT_SECRET_FILE || path.join(os.homedir(), '.allcrew-channel', 'agent-secret')
const DEFAULT_TARGET = process.env.ALLCREW_CHANNEL_AGENT_FILE || ''

/** `compact` unless asked otherwise. A client that cannot defer tools (Codex, Cursor) is exactly
 * the one that pays most for 115 schemas, so compact is everyone's default and `full` is the
 * switch back for a client that wants every op typed up front. */
export function toolsMode(argv = process.argv, env = process.env) {
  const flag = argv.find((arg) => arg.startsWith('--tools='))
  const value = (flag ? flag.slice('--tools='.length) : argv.includes('--full-tools') ? 'full' : env.ALLCREW_MCP_TOOLS || '').toLowerCase()
  return value === 'full' ? 'full' : 'compact'
}
let TOOLS_MODE = toolsMode()
const DEFAULT_MAX_BYTES = (() => {
  const raw = process.env.ALLCREW_MCP_MAX_BYTES
  if (raw === undefined || raw === '') return 48_000
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 48_000
})()
/** Op names and groups listed as typed tools in compact mode — seeded from the environment, grown
 * by `allcrew_channel_describe { enable: true }`. */
const enabled = new Set(
  (process.env.ALLCREW_MCP_GROUPS || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
)
if ((process.env.ALLCREW_MCP_PROFILE || '').toLowerCase() === 'local') LOCAL_PROFILE.forEach((op) => enabled.add(op))
let ALLOW_OTHER_FILES = process.env.ALLCREW_MCP_ALLOW_OTHER_FILES === '1'
let defaultTarget = DEFAULT_TARGET
/** The roster the last catalogue was built from — what a target name is resolved against. */
let lastFiles = []
/** Full answers kept for `allcrew_channel_more`. */
const answers = createStore()

/** Initialization-based clients negotiate the newest legacy revision they understand. Modern
 * clients use 2026-07-28 metadata independently on every request. */
const LEGACY_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MODERN_PROTOCOL_VERSION = '2026-07-28'
const PROTOCOL_VERSION = LEGACY_PROTOCOL_VERSIONS[0]
const SERVER_INFO = { name: 'allcrew-channel', version: '1.0.0' }

/** Same order the bridge and the CLI resolve in, so none of the three needs configuring on a
 * machine that already has one of the others. */
function resolveSecret() {
  if (process.env.ALLCREW_CHANNEL_AGENT_SECRET) return process.env.ALLCREW_CHANNEL_AGENT_SECRET
  try {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim()
  } catch {
    return ''
  }
}
const SECRET = resolveSecret()

function log(...args) {
  process.stderr.write(args.map(String).join(' ') + '\n')
}

/* ------------------------------------------------------------------ bridge */

/** One request to the bridge. Never throws: a dead bridge or a rejected secret is an answer an
 * agent can act on, not a crash that takes the MCP session down with it. */
async function bridge(method, route, body, signal) {
  let response
  try {
    response = await fetch(BASE + route, {
      method,
      headers: { 'content-type': 'application/json', 'x-allcrew-channel-secret': SECRET },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    })
  } catch (err) {
    return {
      ok: false,
      error:
        `cannot reach the AllCrew Figma Workspace bridge at ${BASE} — is it running?  node ~/Downloads/bridge.mjs\n` +
        `(${err.message})`,
    }
  }
  if (response.status === 401) {
    return {
      ok: false,
      error: `the bridge rejected the secret (401) — it is running with a different secret than ${SECRET_FILE} holds. Re-pair, or align ALLCREW_CHANNEL_AGENT_SECRET.`,
    }
  }
  const text = await response.text()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: `the bridge returned non-JSON (HTTP ${response.status}): ${text.slice(0, 200)}` }
  }
  return { ok: true, status: response.status, body: parsed }
}

/* --------------------------------------------------------------- tool list */

/** A Figma op name carries a dot (`document.info`); an MCP tool name may not. Map it and keep
 * the way back, so tools/call can recover the op the client actually meant. */
const toolToOp = new Map()
function toolName(op) {
  const name = op.replace(/[^A-Za-z0-9_-]/g, '_')
  toolToOp.set(name, op)
  return name
}

/** Which of several open files to ask. Optional — the bridge answers an unaddressed call when exactly one
 * file is connected, and refuses it with the roster when more than one is, which is the safety
 * property worth preserving rather than papering over with a guess. */
const TARGET_PROP = {
  type: 'string',
  description:
    "Which connected Figma file to act on — a handle from allcrew_channel_status, or part of its name. " +
    "Optional when exactly one file is connected. \"*\" asks every file at once (reads only; a broadcast write is refused).",
}

/** The other way to name a file: its key, for when no plugin is open and the bridge answers
 * from Figma's REST API. Reads only, and a thinner answer — REST has no variable bindings, no
 * Motion and no panel commands — but it works at three in the morning. */
const FILE_KEY_PROP = {
  type: 'string',
  description:
    'Figma file key (or a file URL) to read over the REST API when no plugin is open. ' +
    'Answers are marked source: "rest" and cover fewer ops — the bridge says which.',
}

/** The answer budget every tool takes. Over it, an answer is cut where it is biggest and the
 * cut is reported with how to read the rest (allcrew_channel_more). */
const MAX_BYTES_PROP = {
  type: 'number',
  description: 'JSON answer budget in bytes (default 48000, 0 = none). Bigger answers come back cut, marked truncated, with a moreId for the rest.',
}
const RETURN_SCREENSHOT_PROP = {
  description: 'After the call, step or batch, capture the resulting node (true) or specify a nodeId and/or scale. PNGs that fit are also returned as images; check screenshot.file or screenshot.error.',
  anyOf: [
    { type: 'boolean', const: true },
    {
      type: 'object',
      properties: { nodeId: { type: 'string' }, scale: { type: 'number', minimum: 0.1, maximum: 4 } },
      additionalProperties: false,
    },
  ],
}
/** Which params each op declares — so `maxBytes` is forwarded only to ops that budget themselves. */
const opDeclares = new Map()

/** ParamSpec (src/agent/protocol.ts) → JSON Schema. Faithful to what the bridge will actually
 * enforce, so a client that respects the schema never sends the bridge something it will reject. */
function paramToSchema(spec) {
  const base = spec.description ? { description: spec.description } : {}
  switch (spec.type) {
    case 'string':
      return { type: 'string', ...base, ...(spec.enum ? { enum: [...spec.enum] } : {}) }
    case 'number':
      return {
        type: 'number',
        ...base,
        ...(spec.min !== undefined ? { minimum: spec.min } : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
      }
    case 'boolean':
      return { type: 'boolean', ...base }
    case 'string[]':
      return { type: 'array', items: { type: 'string' }, ...base }
    case 'json':
    default:
      // 'json' may be an object or an array; constraining it to one would reject the other.
      // Describe it and let the bridge coerce — it owns the real contract.
      return base
  }
}

/** One op → one tool. Safety annotations deliberately use explicit false values: MCP defaults
 * an omitted destructive hint to true, which would make an additive write look like deletion. */
function opToTool(op) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(op.params || {})) {
    properties[key] = paramToSchema(spec)
    if (spec.required) required.push(key)
  }
  opDeclares.set(op.name, new Set(Object.keys(op.params || {})))
  properties.target = TARGET_PROP
  properties.fileKey = FILE_KEY_PROP
  properties.returnScreenshot = RETURN_SCREENSHOT_PROP
  if (!properties.maxBytes) properties.maxBytes = MAX_BYTES_PROP
  const description = [op.mutates ? '[writes to the document] ' : '', op.summary || '', op.agent ? '\n\n' + op.agent : '']
    .join('')
    .trim()
  return {
    name: toolName(op.name),
    title: op.name
      .split(/[._-]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1))
      .join(' '),
    description: description || op.name,
    annotations: {
      readOnlyHint: op.mutates !== true,
      destructiveHint: op.destructive === true,
      idempotentHint: op.mutates !== true,
      // REST ops reach Figma's servers; a bridge op that does too (a Code Connect publish) says so.
      openWorldHint: op.source === 'rest' || op.openWorld === true,
    },
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
    },
    ...(op.outputSchema && typeof op.outputSchema === 'object' ? { outputSchema: op.outputSchema } : {}),
  }
}

/** The two tools that do not depend on a connected plugin, so the surface an MCP client caches
 * at startup is never empty even when Figma is not open yet. `allcrew_channel_call` is also the escape
 * hatch: it reaches any op — including `plugin.call`, the doorway to every panel command — by
 * name, so nothing is unreachable if the typed tool for it is momentarily absent. */
const META_TOOLS = [
  {
    name: 'allcrew_channel_status',
    title: 'AllCrew Channel Status',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      'List the Figma files currently connected through the AllCrew Figma Workspace bridge and what each one allows (read / write). Call this first: the other tools act on one of these files.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'allcrew_channel_call',
    title: 'Call AllCrew Operation',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description:
      'Run any AllCrew Figma Workspace op by name against a connected Figma file — the universal doorway. Prefer the named tool for an op when one is listed; use this for ops not surfaced as their own tool (e.g. plugin.call, which runs a panel command). Discover ops from allcrew_channel_status → the per-op tools, or by calling plugin.commands through this.',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', description: 'The op name, e.g. document.info or plugin.call.' },
        params: { type: 'object', description: "The op's parameters, as an object.", additionalProperties: true },
        target: TARGET_PROP,
        fileKey: FILE_KEY_PROP,
        returnScreenshot: RETURN_SCREENSHOT_PROP,
        maxBytes: MAX_BYTES_PROP,
      },
      required: ['op'],
    },
  },
  {
    name: 'allcrew_channel_batch',
    title: 'Run AllCrew Operation Batch',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description:
      'Run several ops against one Figma file in a single round trip, strictly in order. Use this whenever you are composing something — a screen is dozens of writes, and one call each means one poll wake-up, one undo entry for the designer and one timeout gamble each. Stops at the first failure unless continueOnError is set, and the answer says how far it got (`ran`, `of`, `failedAt`) so a half-applied batch is never ambiguous. Max 32 ops; send more as several batches.',
    inputSchema: {
      type: 'object',
      properties: {
        calls: {
          type: 'array',
          description: 'Run in order. Give a step as: "hero" and use "$hero" as a later node ID (including returnScreenshot.nodeId). Use "$$" for a literal leading "$" in an ID.',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', description: 'The op name, e.g. node.bind.' },
              as: { type: 'string', description: 'Unique name for the resulting node ID within this batch, without the $ prefix.' },
              returnScreenshot: RETURN_SCREENSHOT_PROP,
              params: { type: 'object', description: "That op's parameters.", additionalProperties: true },
            },
            required: ['op'],
          },
        },
        continueOnError: {
          type: 'boolean',
          description:
            'Keep going after a call fails. Off by default: a batch that keeps writing after step three refused leaves a half-built screen.',
        },
        target: TARGET_PROP,
        fileKey: FILE_KEY_PROP,
        returnScreenshot: RETURN_SCREENSHOT_PROP,
        maxBytes: MAX_BYTES_PROP,
      },
      required: ['calls'],
    },
  },
]

/** The catalogue is rebuilt only when the roster signature moves — files, editor types, gates,
 * op names. Content counts drift (a designer adds a variable) and must not reshuffle a list the
 * client has cached: every tools/list change costs the client its prompt cache. */
let catalogueCache = { signature: null, catalogue: buildCatalogue([]) }
function catalogueFor(files, restOps) {
  const signature = rosterSignature(files) + '#' + (restOps || []).map((op) => op.name).join(',')
  if (catalogueCache.signature !== signature) catalogueCache = { signature, catalogue: buildCatalogue(files, restOps) }
  return catalogueCache.catalogue
}

/** Fetch the roster and its catalogue. Nothing open: the bridge publishes what Figma's REST API
 * can still answer — a client that listed zero tools would look broken, and an agent would never
 * learn that half the reads work with no plugin at all, given a `fileKey`. */
async function currentCatalogue(signal) {
  const result = await bridge('GET', '/ops', undefined, signal)
  const files = result.ok && Array.isArray(result.body?.files) ? result.body.files : []
  const restOps =
    files.length === 0 && result.ok && Array.isArray(result.body?.ops)
      ? result.body.ops
          .filter((op) => op && typeof op.name === 'string')
          .map((op) => ({
            ...op,
            summary: `${op.name} — answered from Figma's REST API (no plugin open); pass fileKey.`,
            params: { fileKey: { type: 'string', description: 'Figma file key or URL — REST needs it named.' } },
          }))
      : []
  lastFiles = files
  noteDefaultSeen(files)
  return catalogueFor(files, restOps)
}

/** Build the tool list. Full mode: the meta tools, then one typed tool per op the connected files
 * publish (unioned by name — the `target` argument decides which file a call lands on). Compact
 * mode: the meta tools, with the catalogue in `allcrew_channel_call`'s description, plus typed
 * tools only for what was enabled. Either way every op stays resolvable by its tool name, so a
 * client holding a tool from an older list still reaches it. */
async function listTools(signal) {
  const catalogue = await currentCatalogue(signal)
  // Swap the name map in one synchronous step after the await, so a tools/call racing a re-list
  // still sees the previous map rather than an empty one.
  toolToOp.clear()
  const all = catalogue.ops.map(opToTool) // opToTool → toolName repopulates toolToOp
  if (TOOLS_MODE === 'full') return [...META_TOOLS, ...DISCOVERY_TOOLS, ...all]
  const wanted = all.filter((tool, i) => {
    const op = catalogue.ops[i]
    return enabled.has(op.name) || enabled.has(groupOf(op.name))
  })
  return [...compactMetaTools(catalogue), ...DISCOVERY_TOOLS, ...wanted]
}

/** The meta tools with the catalogue folded into the doorway's description. */
function compactMetaTools(catalogue) {
  return META_TOOLS.map((tool) =>
    tool.name === 'allcrew_channel_call'
      ? {
          ...tool,
          description:
            'Run any AllCrew Figma Workspace op by name against a connected Figma file. Before the first call to an op, ' +
            'read its params with allcrew_channel_describe { ops: ["<op>"] } — or search with { query }.\n\n' +
            (defaultTarget
              ? `Default file: "${defaultTarget}" — leave target out to use it. Another open file only when the task names it; writes to other files are refused.\n\n`
              : '') +
            catalogueText(catalogue),
        }
      : tool
  )
}

/** Present in both modes: how a compact session learns a schema, and how any session reads the
 * rest of an answer the budget cut. */
const DISCOVERY_TOOLS = [
  {
    name: 'allcrew_channel_describe',
    title: 'Describe AllCrew Operations',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      'Full parameter schemas and usage notes for AllCrew ops — by name, by group, or by search words. Covers every op ' +
      'the files publish, including ones the catalogue left out for this editor or with writes off (they say why). ' +
      'enable: true also lists the picked ops as typed tools (the tool list changes once).',
    inputSchema: {
      type: 'object',
      properties: {
        ops: { type: 'array', items: { type: 'string' }, description: 'Op names, e.g. ["design.ir", "variables.get"].' },
        groups: { type: 'array', items: { type: 'string' }, description: 'Whole groups, e.g. ["variables"].' },
        query: { type: 'string', description: 'Search words matched against names, summaries and notes — e.g. "export png".' },
        enable: { type: 'boolean', description: 'Also add the picked ops to tools/list as typed tools.' },
      },
    },
  },
  {
    name: 'allcrew_channel_more',
    title: 'Read More Of An AllCrew Answer',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description:
      'Read the part of an answer the size budget cut. A cut answer carries truncated.moreId and truncated.cuts — each cut ' +
      'names a path and a nextOffset (array items) or nextByteOffset (text). Pass them back here; the page carries its own ' +
      'next offset until last: true. Not for an op\'s own paging: a `nextCursor` goes back to that op as params.cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        moreId: { type: 'string', description: 'truncated.moreId from the cut answer.' },
        path: { type: 'string', description: 'The cut path, e.g. result.variables.' },
        offset: { type: 'number', description: 'Array item to resume from (nextOffset).' },
        byteOffset: { type: 'number', description: 'Character to resume a cut text from (nextByteOffset).' },
        maxBytes: { type: 'number', description: 'Budget for this page; defaults to the server budget.' },
      },
      required: ['moreId', 'path'],
    },
  },
]

/** Shared call options are said once, at the top of the answer, not once per op. */
function describeOp(op, catalogue) {
  const tool = opToTool(op)
  const { target, fileKey, returnScreenshot, ...properties } = tool.inputSchema.properties
  if (properties.maxBytes === MAX_BYTES_PROP) delete properties.maxBytes
  const hidden = catalogue.hidden.find((entry) => entry.name === op.name)
  return {
    name: op.name,
    tool: tool.name,
    summary: op.summary || '',
    ...(op.mutates ? { writes: true } : {}),
    ...(op.destructive ? { destructive: true } : {}),
    ...(Array.isArray(op.editors) ? { editors: op.editors } : {}),
    ...(hidden ? { offeredHere: false, why: hidden.reason } : {}),
    ...(op.agent ? { notes: op.agent } : {}),
    params: { ...tool.inputSchema, properties },
  }
}

/* --------------------------------------------------------------- dispatch */

/** Shape a bridge answer into an MCP tool result. Failures come back as `isError` with the
 * bridge's own message — including the roster on a 409 ambiguity refusal, which is the
 * actionable half of that answer — rather than as a protocol error, so the model reads the
 * reason and picks a target instead of seeing the call vanish. */
function structuredResult(payload, isError = false) {
  return {
    // Compact JSON: indentation is a quarter of a big answer's bytes and no model needs it.
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  }
}

function toResult(answer) {
  if (!answer.ok) return structuredResult({ error: answer.error }, true)
  const body = answer.body
  if (!body || (body.ok === false && !body.batch)) {
    let text = body?.error || `the op failed (HTTP ${answer.status})`
    /* The machine-readable half, spelled out for a model: `code` is what to branch on and
     * `retryable` is the branch it almost always wants. Without these a model reads English and
     * guesses whether "reads are off" is worth trying again. */
    if (body?.code) text += `\n\ncode: ${body.code}` + (body.retryable === true ? ' (retryable)' : ' (not retryable)')
    if (body?.op === 'node.importDom' && body.result?.id) {
      text += `\nPartial import ${body.result.id} exists. Inspect it before retrying.`
    }
    if (answer.status === 409 && Array.isArray(body?.files)) {
      text +=
        '\n\nConnected files:\n' + body.files.map((f) => `  ${f.handle}  ${f.file}`).join('\n') + '\n\nPass "target" to choose one.'
    }
    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        error: body?.error || `the op failed (HTTP ${answer.status})`,
        ...(body?.code ? { code: body.code } : {}),
        ...(typeof body?.retryable === 'boolean' ? { retryable: body.retryable } : {}),
        ...(Array.isArray(body?.files) ? { files: body.files } : {}),
        ...(body?.op === 'node.importDom' && body.result ? { result: body.result } : {}),
      },
      isError: true,
    }
  }
  /* A batch answers per call, a broadcast per file, a single call names the one that replied.
   * Either way the document that answered is part of the answer — a model that cannot see it
   * cannot tell a right answer from a right-looking one. A batch whose `ok` is false is an
   * error even though the HTTP status is 200: the batch RAN, and something in it did not. */
  let payload
  if (body.batch) {
    payload = { batch: true, ran: body.ran, of: body.of, ...(body.failedAt !== undefined ? { failedAt: body.failedAt } : {}), results: body.results }
  } else if (body.broadcast) {
    payload = { op: body.op, broadcast: true, count: body.count, results: body.results }
  } else {
    payload = { op: body.op, file: body.file, handle: body.handle, result: body.result }
  }
  if (body.screenshot) payload.screenshot = body.screenshot
  return structuredResult(payload, body.batch && !body.ok)
}

/** The budget a call asked for, else the server's. 0 means no budget. */
function budgetOf(value) {
  return parseBudget(value, DEFAULT_MAX_BYTES)
}

/**
 * Hold an answer to its budget. Over it, the full answer is kept for `allcrew_channel_more` and
 * the client gets the cut one plus a `truncated` block saying exactly what was cut and how to read
 * the rest — never a silent prefix that looks complete.
 */
export function applyBudget(result, maxBytes, store = answers) {
  if (!maxBytes || result.isError || !result.structuredContent || typeof result.structuredContent !== 'object') return result
  const cut = budgetBody(
    result.structuredContent,
    maxBytes,
    store,
    'allcrew_channel_more { moreId, path, offset: nextOffset } (or byteOffset: nextByteOffset for text). ' +
      'Narrower params on the op itself (nodeId, depth, fields, collection, modes) are usually cheaper than paging.'
  )
  return cut === result.structuredContent ? result : structuredResult(cut)
}

let notifyListChanged = () => send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })

async function callTool(name, args, signal) {
  const params = args && typeof args === 'object' ? { ...args } : {}
  const maxBytes = budgetOf(params.maxBytes)

  if (name === 'allcrew_channel_describe') {
    const catalogue = await currentCatalogue(signal)
    const { picked, missing } = selectOps(catalogue, params)
    if (picked.length === 0 && !params.query && !params.ops && !params.groups) {
      return structuredResult({ catalogue: catalogueText(catalogue) })
    }
    let enabledNow = []
    if (params.enable === true && TOOLS_MODE === 'compact') {
      enabledNow = picked.map((op) => op.name).filter((op) => !enabled.has(op) && !enabled.has(groupOf(op)))
      enabledNow.forEach((op) => enabled.add(op))
      if (enabledNow.length) notifyListChanged()
    }
    const searched = typeof params.query === 'string' && params.query.trim() && !params.ops && !params.groups
    return applyBudget(
      structuredResult({
        every: 'Beside op and params: target (which open file), fileKey (REST, no plugin), maxBytes (JSON budget), returnScreenshot (true or {nodeId?, scale?}) — not repeated below.',
        ops: searched && picked.length > 4
          ? picked.map((op) => ({ name: op.name, summary: op.summary || '', ...(op.mutates ? { writes: true } : {}) }))
          : picked.map((op) => describeOp(op, catalogue)),
        ...(searched && picked.length > 4 ? { next: 'describe the one you want by name for its params' } : {}),
        ...(missing.length ? { notFound: missing } : {}),
        ...(enabledNow.length ? { enabled: enabledNow.map((op) => toolName(op)) } : {}),
      }),
      maxBytes
    )
  }

  if (name === 'allcrew_channel_more') {
    const moreId = moreIdOf(params)
    const full = typeof moreId === 'string' ? answers.get(moreId) : undefined
    if (full === undefined) return structuredResult({ error: staleMoreId(moreId), code: 'more_expired' }, true)
    const page = continuation(full, String(params.path || ''), {
      offset: params.offset,
      byteOffset: params.byteOffset,
      maxBytes: maxBytes || DEFAULT_MAX_BYTES || 48_000,
    })
    if (page.error) return structuredResult(page, true)
    return structuredResult({ moreId, ...page })
  }

  if (name === 'allcrew_channel_status') {
    const answer = await bridge('GET', '/status', undefined, signal)
    if (!answer.ok) return structuredResult({ error: answer.error }, true)
    return structuredResult(
      defaultTarget
        ? {
            defaultTarget,
            defaultTargetNote: 'Calls without target go to this file. Use another open file only when the task names it; writes to other files are refused.',
            ...answer.body,
          }
        : answer.body
    )
  }

  const { returnScreenshot } = params
  delete params.returnScreenshot
  if (name === 'allcrew_channel_call') {
    const op = typeof params.op === 'string' ? params.op : ''
    if (!op) return structuredResult({ error: 'allcrew_channel_call needs an "op".' }, true)
    const prepared = await prepareParams(op, params.params, 'params', signal)
    if (prepared.error) return paramsError(prepared.error)
    const target = pickTarget(params.target || prepared.lifted?.target)
    const fileKey = typeof params.fileKey === 'string' ? params.fileKey : prepared.lifted?.fileKey || ''
    const refused = await guardTarget(target, [prepared.op], signal)
    if (refused) return refused
    return runTool(
      '/call',
      {
        op: prepared.op,
        params: prepared.params,
        returnScreenshot,
        ...(target ? { target } : {}),
        ...(fileKey ? { fileKey } : {}),
      },
      signal,
      params.maxBytes === undefined && prepared.lifted?.maxBytes !== undefined ? budgetOf(prepared.lifted.maxBytes) : maxBytes,
      prepared.fixes
    )
  }

  if (name === 'allcrew_channel_batch') {
    let calls = Array.isArray(params.calls) ? params.calls : null
    const fixes = { coerced: [], repaired: [], aliased: [] }
    if (typeof params.calls === 'string') {
      // The same one-quote-too-many, a level up: the whole list as a JSON string.
      const parsed = parseLenient(params.calls)
      if (Array.isArray(parsed?.value)) {
        calls = parsed.value
        fixes.coerced.push('calls')
        if (parsed.repaired) fixes.repaired.push(...parsed.repaired.map((fix) => `calls: ${fix}`))
      }
      if (!calls) return paramsError(stringParamsError('calls', parsed?.error).replace('a JSON object', 'a JSON array of { op, params }'))
    }
    if (calls && calls.length > 0) {
      const prepared = []
      for (const [index, call] of calls.entries()) {
        if (!call || typeof call !== 'object' || typeof call.op !== 'string') {
          prepared.push(call)
          continue
        }
        const one = await prepareParams(call.op, call.params, `calls[${index}].params`, signal)
        if (one.error) return paramsError(one.error)
        for (const key of Object.keys(fixes)) fixes[key].push(...one.fixes[key])
        const own = {
          ...(one.lifted?.target && !call.target ? { target: one.lifted.target } : {}),
          ...(one.lifted?.fileKey && !call.fileKey ? { fileKey: one.lifted.fileKey } : {}),
        }
        prepared.push(one.params === call.params && one.op === call.op ? call : { ...call, op: one.op, params: one.params, ...own })
      }
      calls = prepared
    }
    if (!calls || calls.length === 0) {
      return structuredResult({ error: 'allcrew_channel_batch needs a non-empty "calls" array of { op, params }.' }, true)
    }
    const target = pickTarget(params.target)
    const fileKey = typeof params.fileKey === 'string' ? params.fileKey : ''
    // A call in a batch may name its own target; each one is checked against the default.
    for (const call of calls) {
      const refused = await guardTarget(typeof call?.target === 'string' && call.target ? call.target : target, [call?.op], signal)
      if (refused) return refused
    }
    return runTool(
      '/calls',
      {
        calls,
        returnScreenshot,
        ...(params.continueOnError === true ? { continueOnError: true } : {}),
        ...(target ? { target } : {}),
        ...(fileKey ? { fileKey } : {}),
      },
      signal,
      maxBytes,
      fixes
    )
  }

  // Resolve the tool to its op. If the map does not know it yet — a call that raced the first
  // tools/list, or a client working from a stale list — rebuild once before giving up, so a
  // valid tool never fails purely on ordering.
  let op = toolToOp.get(name)
  if (!op) {
    await listTools(signal)
    op = toolToOp.get(name)
  }
  if (!op) return structuredResult({ error: `unknown tool "${name}" — call tools/list again; the connected files may have changed.` }, true)
  const explicitTarget = typeof params.target === 'string' ? params.target : ''
  delete params.target
  // `fileKey` travels beside the params, not inside them: it addresses the FILE, the same slot
  // `target` fills for an open plugin, and the bridge reads it there.
  const explicitFileKey = typeof params.fileKey === 'string' ? params.fileKey : ''
  delete params.fileKey
  // `maxBytes` is the MCP layer's own unless the op declares it too (design.ir, variables.get
  // budget themselves, structurally) — then it travels on and both agree on the same number.
  if (!opDeclares.get(op)?.has('maxBytes')) delete params.maxBytes
  const specs = (await currentCatalogue(signal)).ops.find((entry) => entry.name === op)?.params
  const typed = coerceParamValues(params, specs)
  if (typed.error) return paramsError(typed.error)
  const named = aliasParams(op, typed.params, specs)
  // A typed tool's target/fileKey were taken above; ones that came inside a `params` string land here.
  const target = explicitTarget || pickTarget(named.lifted?.target)
  const fileKey = explicitFileKey || named.lifted?.fileKey || ''
  const refused = await guardTarget(target, [op], signal)
  if (refused) return refused
  return runTool(
    '/call',
    { op, params: named.params, returnScreenshot, ...(target ? { target } : {}), ...(fileKey ? { fileKey } : {}) },
    signal,
    maxBytes,
    { coerced: typed.coerced, repaired: typed.repaired, aliased: named.aliased }
  )
}

/** One call's params, made an object: a JSON-encoded string parsed, and inside it any `json` or
 * `string[]` value that came as a string parsed too (see assist.mjs). */
async function prepareParams(opName, raw, label, signal) {
  const top = paramsObject(raw, label)
  if (top.error) return top
  const catalogue = await currentCatalogue(signal)
  const { op, aliased: opAliased } = resolveOpAlias(opName, catalogue)
  const specs = catalogue.ops.find((entry) => entry.name === op)?.params
  const inner = coerceParamValues(top.params, specs)
  if (inner.error) return inner
  const named = aliasParams(op, inner.params, specs)
  return {
    op,
    params: named.params,
    ...(named.lifted ? { lifted: named.lifted } : {}),
    fixes: {
      coerced: [...(top.coerced ? [label] : []), ...inner.coerced],
      repaired: [...(top.repaired || []).map((fix) => `${label}: ${fix}`), ...inner.repaired],
      aliased: [...(opAliased ? [opAliased] : []), ...named.aliased],
    },
  }
}

/** Params of the wrong type — said as a type problem, so a model does not hunt for a missing field. */
function paramsError(error) {
  return structuredResult({ error, code: 'param_type' }, true)
}

/** Bridge answer → tool result: shaped, reviewed (schema on a param error, node.build that made
 * nothing flagged), then held to the budget — review first, so a hint is never the part cut. */
async function runTool(route, request, signal, maxBytes, fixes) {
  const answer = await toFile(route, request, signal)
  const opNames = request.calls ? request.calls.map((call) => call?.op) : [request.op]
  const catalogue = catalogueCache.catalogue
  let reviewed = reviewResult(toResult(answer), opNames, catalogue, (op) => describeOp(op, catalogue))
  const { coerced = [], repaired = [], aliased = [] } = fixes
  const notes = [
    ...(coerced.length ? [coercedNote(coerced, repaired)] : []),
    ...(aliased.length ? [aliasedNote(aliased)] : []),
  ]
  if (notes.length > 0) {
    reviewed = {
      ...reviewed,
      content: [{ type: 'text', text: `${reviewed.content?.[0]?.text ?? ''}\n\n${notes.join('\n')}` }],
      structuredContent: {
        ...(reviewed.structuredContent || {}),
        ...(coerced.length ? { coerced } : {}),
        ...(repaired.length ? { repaired } : {}),
        ...(aliased.length ? { aliased } : {}),
      },
    }
  }
  const result = applyBudget(reviewed, maxBytes)
  if (!signal?.aborted && (request.returnScreenshot || request.calls?.some((step) => step?.returnScreenshot))) {
    await appendScreenshots(result, request)
  }
  return result
}

// Only a bridge-created node.screenshot run may supply an image. Neither a path in an
// arbitrary op's result nor a symlink inside the artifact directory grants local file access.
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
async function screenshotData(file, room) {
  if (file?.mime !== 'image/png' || typeof file.path !== 'string') return
  if (!Number.isSafeInteger(file.bytes) || file.bytes < PNG_SIGNATURE.length || 4 * Math.ceil(file.bytes / 3) > room) return
  const root = process.env.ALLCREW_CHANNEL_AGENT_FILES || path.join(os.homedir(), '.allcrew-channel', 'agent-files')
  const dir = path.dirname(file.path)
  const name = path.basename(file.path)
  if (file.path !== path.join(root, path.basename(dir), name) || !/^node\.screenshot-[a-f0-9]{8}$/.test(path.basename(dir))) return
  if (!/^[\w@-][\w.@-]{0,123}\.png$/.test(name)) return
  try {
    if (!(await fs.promises.lstat(dir)).isDirectory()) return
    const stat = await fs.promises.lstat(file.path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.bytes) return
    const handle = await fs.promises.open(file.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const opened = await handle.stat()
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) return
      const bytes = Buffer.allocUnsafe(stat.size)
      const read = await handle.read(bytes, 0, bytes.length, 0)
      if (read.bytesRead === bytes.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return bytes.toString('base64')
    } finally {
      await handle.close()
    }
  } catch (error) {
    // An artifact may have been swept or be inaccessible. Its path and the write result
    // remain useful even when this MCP process cannot deliver the optional preview.
    if (!error.code) throw error
  }
}

// JSON keeps its normal paging budget. Share the 3 MiB transport ceiling across all PNGs,
// counting base64, both JSON representations and headroom for the JSON-RPC envelope.
async function appendScreenshots(result, request) {
  const body = result.structuredContent
  let remaining = 3 * 1024 * 1024 - 1024 - Buffer.byteLength(JSON.stringify(result))
  async function append(shot, label) {
    if (!shot?.file || shot.error || remaining < 128) return
    const data = await screenshotData(shot.file, remaining - 128)
    if (!data) return
    if (label) result.content.push({ type: 'text', text: label })
    result.content.push({ type: 'image', data, mimeType: 'image/png' })
    remaining -= data.length + 128
  }
  if (body.batch && Array.isArray(body.results)) {
    for (const [index, entry] of body.results.entries()) {
      if (request.calls?.[index]?.returnScreenshot) await append(entry?.screenshot, `calls[${index}] screenshot:`)
    }
  }
  if (request.returnScreenshot) await append(body.screenshot, body.batch ? 'Batch screenshot:' : '')
}

/** Refuse a write to a file other than the configured default (see assist.mjs). */
async function guardTarget(target, opNames, signal) {
  if (!defaultTarget || !target || ALLOW_OTHER_FILES) return null
  const catalogue = await currentCatalogue(signal)
  const why = otherFileWrite({ defaultTarget, target, opNames, catalogue, files: lastFiles })
  return why ? structuredResult({ error: why, code: 'other_file', defaultTarget }, true) : null
}

/* The default file, briefly gone. A plugin reconnects in a second or two (a reload, a sleeping
 * tab), and a call that lands in that gap used to read "no connected file matches — connected:
 * <another file> (not retryable)": a model then gave up, or worse, wrote to the other file. So a
 * call to the default file that finds it missing, when it was connected within the last
 * DEFAULT_RECENT_MS, waits up to ALLCREW_CHANNEL_DEFAULT_WAIT_MS (8 s) for it to come back and runs then; still missing,
 * the answer says so, retryable, with no other file offered. */
const defaultWaitMs = () => Number(process.env.ALLCREW_CHANNEL_DEFAULT_WAIT_MS ?? 8000)
const DEFAULT_RECENT_MS = 5 * 60 * 1000
let defaultSeenAt = 0

/** Does a roster hold the file `target` names — by the bridge's own loose rule? */
function rosterHas(files, target) {
  const needle = String(target).toLowerCase()
  return files.some((f) => f.session === target || String(f.handle || '').toLowerCase().includes(needle) || String(f.file || '').toLowerCase().includes(needle))
}

function noteDefaultSeen(files) {
  if (defaultTarget && defaultTarget !== '*' && rosterHas(files, defaultTarget)) defaultSeenAt = Date.now()
}

/** The default file answered as not there (as opposed to a real ambiguity or another error). */
function defaultMissing(answer, target) {
  if (!defaultTarget || target !== defaultTarget || !answer.ok) return false
  // A batch counts only when its FIRST call hit it: nothing ran, so running it again repeats nothing.
  const body = answer.body?.batch ? (answer.body.failedAt === 0 ? answer.body.results?.[0] : null) : answer.body
  return (
    body?.ok === false &&
    (body.code === 'no_plugin' || (body.code === 'ambiguous_target' && /no connected file matches/.test(String(body.error))))
  )
}

/** POST a call (or batch) to the bridge, riding out the default file's reconnect. */
async function toFile(route, body, signal) {
  let answer = await bridge('POST', route, body, signal)
  if (!defaultMissing(answer, body.target)) return answer
  const recent = Date.now() - defaultSeenAt < DEFAULT_RECENT_MS
  if (recent) {
    const until = Date.now() + defaultWaitMs()
    while (Date.now() < until && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, defaultWaitMs())))
      const roster = await bridge('GET', '/ops', undefined, signal)
      const files = roster.ok && Array.isArray(roster.body?.files) ? roster.body.files : []
      if (rosterHas(files, defaultTarget)) {
        noteDefaultSeen(files)
        answer = await bridge('POST', route, body, signal)
        if (!defaultMissing(answer, body.target)) return answer
      }
    }
  }
  const ago = defaultSeenAt ? `${Math.round((Date.now() - defaultSeenAt) / 1000)} s ago` : null
  return {
    ...answer,
    body: {
      ok: false,
      code: 'default_target_offline',
      retryable: true,
      error:
        `the default file "${defaultTarget}" is not connected right now` +
        (recent && ago ? ` (it was ${ago}; waited ${Math.round(defaultWaitMs() / 1000)} s — the plugin is likely reconnecting)` : '') +
        ` — try the same call again in a few seconds. Do not switch to another file.`,
    },
  }
}

/** An explicit target wins; otherwise the env default, if any. Empty string means "let the
 * bridge decide", which it can when exactly one file is connected. */
function pickTarget(explicit) {
  if (typeof explicit === 'string' && explicit) return explicit
  return defaultTarget || ''
}

/* --------------------------------------------------------------- protocol */

let writeQueue = Promise.resolve()
function send(message) {
  // Serialised writes: two messages racing to stdout could interleave bytes and break framing.
  const line = JSON.stringify(message) + '\n'
  writeQueue = writeQueue.then(
    () => new Promise((resolve) => process.stdout.write(line, resolve)),
  )
}
function response(id, result) {
  return { jsonrpc: '2.0', id, result }
}
function errorResponse(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } }
}

function modernResult(result) {
  return {
    resultType: 'complete',
    ...result,
    _meta: {
      ...(result?._meta || {}),
      'io.modelcontextprotocol/serverInfo': SERVER_INFO,
    },
  }
}

/** The playbook first — short, and the part every session needs — then the fidelity contract. */
function instructions() {
  return playbook(defaultTarget) + '\n\n' + fidelityInstructions()
}

export function initializeResult(clientVersion = PROTOCOL_VERSION) {
  const protocolVersion = LEGACY_PROTOCOL_VERSIONS.includes(clientVersion) ? clientVersion : PROTOCOL_VERSION
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: true } },
    serverInfo: SERVER_INFO,
    instructions: instructions(),
  }
}

export function discoverResult() {
  return modernResult({
    supportedVersions: [MODERN_PROTOCOL_VERSION],
    capabilities: { tools: {} },
    instructions: instructions(),
    ttlMs: 3_600_000,
    cacheScope: 'private',
  })
}

const inFlight = new Map()
const requestKey = (id) => `${typeof id}:${String(id)}`

export async function handle(message, emit = send) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    if (message?.id !== undefined) emit(errorResponse(message.id ?? null, -32600, 'invalid request'))
    return
  }
  const { id, method, params } = message
  const isRequest = id !== undefined && id !== null

  if (method === 'notifications/cancelled') {
    const controller = inFlight.get(requestKey(params?.requestId))
    if (controller) controller.abort(params?.reason)
    return
  }
  if (method === 'notifications/initialized') return
  if (!isRequest) return

  const requestedVersion = params?._meta?.['io.modelcontextprotocol/protocolVersion']
  const isModern = typeof requestedVersion === 'string'
  if (isModern && requestedVersion !== MODERN_PROTOCOL_VERSION) {
    if (isRequest) {
      emit(
        errorResponse(id, -32022, 'Unsupported protocol version', {
          supported: [MODERN_PROTOCOL_VERSION],
          requested: requestedVersion,
        })
      )
    }
    return
  }
  if (
    isModern &&
    (!params._meta['io.modelcontextprotocol/clientCapabilities'] ||
      typeof params._meta['io.modelcontextprotocol/clientCapabilities'] !== 'object' ||
      Array.isArray(params._meta['io.modelcontextprotocol/clientCapabilities']))
  ) {
    if (isRequest) emit(errorResponse(id, -32602, 'Modern requests require client capabilities in _meta'))
    return
  }

  const reply = (result) => emit(response(id, isModern ? modernResult(result) : result))
  const fail = (code, text, data) => emit(errorResponse(id, code, text, data))

  switch (method) {
    case 'initialize': {
      if (isModern) {
        if (isRequest) fail(-32601, 'method not found: initialize')
        return
      }
      const clientVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION
      reply(initializeResult(clientVersion))
      startRosterWatch()
      return
    }
    case 'server/discover':
      if (!isModern) {
        if (isRequest) fail(-32601, 'method not found: server/discover')
        return
      }
      emit(response(id, discoverResult()))
      return
    case 'ping':
      if (isRequest) {
        if (isModern) fail(-32601, 'method not found: ping')
        else reply({})
      }
      return
    case 'tools/list':
    case 'tools/call': {
      const controller = new AbortController()
      inFlight.set(requestKey(id), controller)
      try {
        if (method === 'tools/list') {
          const tools = await listTools(controller.signal)
          if (!controller.signal.aborted) {
            reply(isModern ? { tools, ttlMs: 0, cacheScope: 'private' } : { tools })
          }
        } else {
          const toolCall = params || {}
          const result = await callTool(toolCall.name, toolCall.arguments, controller.signal)
          if (!controller.signal.aborted) reply(result)
        }
      } finally {
        inFlight.delete(requestKey(id))
      }
      return
    }
    default:
      if (isRequest) fail(-32601, `method not found: ${method}`)
  }
}

/* ------------------------------------------------------- list-changed watch */

/** The connected roster changes under the client — a designer opens the plugin, toggles a gate,
 * closes a file. Poll for that and tell the client to re-list when the surface actually moved,
 * so a tools/list cached while nothing was open does not strand the session. Signature over
 * handles + gates + op names: the three things a change to any of would change the tool list. */
let lastRosterSignature = null
let watching = false
function startRosterWatch() {
  if (watching) return
  watching = true
  const tick = async () => {
    const result = await bridge('GET', '/ops')
    const signature = result.ok && Array.isArray(result.body?.files) ? rosterSignature(result.body.files) : ''
    if (lastRosterSignature !== null && signature !== lastRosterSignature) {
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    }
    lastRosterSignature = signature
  }
  tick()
  setInterval(tick, 3000).unref()
}

/* ------------------------------------------------------------------- main */

function main() {
  // A handler is async — a tools/call is a round trip to the bridge. When stdin closes we must
  // let the ones already in flight finish replying before exiting, or a client that closed the
  // pipe right after its last request never sees the answer. Count them, and exit only once the
  // input has ended AND nothing is still being answered.
  let pending = 0
  let inputEnded = false
  const exitWhenDrained = () => {
    if (inputEnded && pending === 0) {
      // Let the last write flush, then go.
      writeQueue.then(() => process.exit(0))
    }
  }

  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch (err) {
        fail(null, -32700, `parse error: ${err.message}`)
        continue
      }
      // Handlers are self-contained and reply by id, so they need no ordering between them.
      pending++
      handle(message)
        .catch((err) => {
          log('handler error:', err?.stack || err)
          if (message && message.id !== undefined && message.id !== null) fail(message.id, -32603, `internal error: ${err?.message || err}`)
        })
        .finally(() => {
          pending--
          exitWhenDrained()
        })
    }
  })
  process.stdin.on('end', () => {
    inputEnded = true
    exitWhenDrained()
  })
  log(`allcrew-channel MCP server ready — bridge ${BASE}${SECRET ? '' : ' (no secret found; run the bridge once, or set ALLCREW_CHANNEL_AGENT_SECRET)'}`)
}

/* ------------------------------------------------------------------ install */
/*
 * `node mcp.mjs --install claude` and the agent is wired up.
 *
 * Every MCP client stores the same three facts — a server name, a command, its arguments — in
 * its own file, and the four steps of finding that file, creating it, merging rather than
 * overwriting, and getting the absolute path right are exactly the four a person gets wrong
 * once and blames the tool for. The entry is merged into whatever is already there; an
 * existing `allcrew-channel` entry is replaced, everything else is left alone.
 */

/** Client → where it keeps its MCP servers. JSON only: Codex keeps TOML, and rewriting
 * someone's TOML by hand is how configs get mangled — it gets the snippet printed instead. */
export const MCP_CLIENTS = {
  claude: {
    label: 'Claude Desktop',
    file: ['Library', 'Application Support', 'Claude', 'claude_desktop_config.json'],
  },
  cursor: { label: 'Cursor', file: ['.cursor', 'mcp.json'] },
  windsurf: { label: 'Windsurf', file: ['.codeium', 'windsurf', 'mcp_config.json'] },
  vscode: { label: 'VS Code (user)', file: ['.vscode', 'mcp.json'] },
}

export const SERVER_NAME = 'allcrew-channel'

/** The entry itself — one absolute path, so it works whatever directory the client starts in. */
export function serverEntry(scriptPath) {
  return { command: process.execPath, args: [scriptPath] }
}

/** Merges the entry into a client config without touching anything else in it. */
export function mergeServers(existing, name, entry) {
  const config = existing && typeof existing === 'object' ? { ...existing } : {}
  const servers = { ...(config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {}) }
  servers[name] = entry
  config.mcpServers = servers
  return config
}

function install(client) {
  const spec = MCP_CLIENTS[client]
  if (!spec) {
    log(`unknown client "${client}". Known: ${Object.keys(MCP_CLIENTS).join(', ')}`)
    log('For Codex (TOML) or anything else, add this by hand:')
    log(JSON.stringify({ mcpServers: { [SERVER_NAME]: serverEntry(fileURLToPath(import.meta.url)) } }, null, 2))
    process.exitCode = 1
    return
  }
  const target = path.join(os.homedir(), ...spec.file)
  let existing = null
  try {
    existing = JSON.parse(fs.readFileSync(target, 'utf8'))
  } catch {
    /* no config yet, or one we cannot read — either way the merge starts from nothing, and
       the write below is what creates the directory */
  }
  const merged = mergeServers(existing, SERVER_NAME, serverEntry(fileURLToPath(import.meta.url)))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify(merged, null, 2) + '\n')
  log(`${spec.label}: ${SERVER_NAME} → ${target}`)
  log('Restart the client, then ask it to list tools. The bridge must be running and the plugin open.')
}

/* Guarded so the module can be imported — by a test, or by anything that wants the pure
 * schema/result helpers — without the import itself starting to read stdin. */
const RUNNING_AS_CLI = process.argv[1] && fs.existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
if (RUNNING_AS_CLI) {
  const flag = process.argv.indexOf('--install')
  if (flag >= 0) install(process.argv[flag + 1] || '')
  else main()
}

/** Test hooks: switch the mode and capture list_changed without a stdio session. */
export function _setMode(mode) {
  TOOLS_MODE = mode === 'full' ? 'full' : 'compact'
}
export function _onListChanged(fn) {
  notifyListChanged = fn
}
export function _setDefaultTarget(value, allowOther = false) {
  defaultTarget = value || ''
  ALLOW_OTHER_FILES = allowOther
  defaultSeenAt = 0
}
export function _resetEnabled(values = []) {
  enabled.clear()
  values.forEach((value) => enabled.add(value))
}

export { paramToSchema, opToTool, toResult, toolName, toolToOp, META_TOOLS, DISCOVERY_TOOLS, listTools, callTool }
