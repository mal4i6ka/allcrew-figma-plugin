/*
 * Tasks for bench/model-bench.mjs. Each task has a prompt, a `truth(target)` read straight from
 * the bridge, and a `grade(answer, truth)` that scores the model's final JSON in [0, 1].
 * All tasks are read-only: nothing here writes to the document.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = (process.env.ALLCREW_CHANNEL_AGENT_URL || 'http://127.0.0.1:8788').replace(/\/+$/, '')
const SECRET = fs.readFileSync(path.join(os.homedir(), '.allcrew-channel', 'agent-secret'), 'utf8').trim()

export async function bridgeCall(method, route, body) {
  const res = await fetch(BASE + route, {
    method,
    headers: { 'content-type': 'application/json', 'x-allcrew-channel-secret': SECRET },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return res.json()
}

export async function op(target, name, params = {}) {
  const r = await bridgeCall('POST', '/call', { target, op: name, params })
  if (r.ok === false) throw new Error(`${name}: ${r.error}`)
  return r.result
}

export const SYSTEM_PROMPT = [
  'You are a design-engineering agent connected to a live Figma file through the AllCrew MCP tools.',
  'Use the tools to read the file; never guess values you can read.',
  'The file is already selected as the default target, so you do not need to pass "target".',
  'Do not change the document unless the task asks you to.',
  'When you are done, end your reply with exactly one fenced ```json block holding the answer in the shape the task asks for, and nothing after it.',
].join(' ')

/** The last ```json block in a reply, or the last {...} if the model forgot the fence. */
export function extractJson(text) {
  if (!text) return null
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1])
  const candidates = fenced.length ? fenced.reverse() : [text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]
  for (const c of candidates) {
    try {
      return JSON.parse(c)
    } catch {}
  }
  return null
}

export const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/** F1 of two name lists, case- and whitespace-insensitive. */
export function f1(got, want) {
  const g = new Set((got || []).map(norm))
  const w = new Set((want || []).map(norm))
  if (!w.size) return g.size ? 0 : 1
  let hit = 0
  for (const x of g) if (w.has(x)) hit++
  const p = g.size ? hit / g.size : 0
  const r = hit / w.size
  return p + r ? (2 * p * r) / (p + r) : 0
}

const hex = (c) =>
  '#' + ['r', 'g', 'b'].map((k) => Math.round(Math.max(0, Math.min(1, c[k])) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()

/** Two #RRGGBB strings within `tol` per channel (rounding differs between models and tools). */
function sameHex(a, b, tol = 2) {
  const p = (s) => String(s || '').replace('#', '').slice(0, 6).match(/../g)?.map((x) => parseInt(x, 16))
  const x = p(a)
  const y = p(b)
  if (!x || !y || x.length < 3 || y.length < 3 || x.some(isNaN)) return false
  return x.every((v, i) => Math.abs(v - y[i]) <= tol)
}

const numEq = (a, b) => Number(a) === Number(b)

export const TASKS = [
  {
    id: 'pages',
    prompt:
      'List the names of all pages in this Figma file, and the names of every top-level node (frames, components, sections …) on the page the designer currently has open.\n' +
      'Answer shape: {"pages": ["…"], "currentPage": "…", "topLevel": ["…"]}',
    async truth(target) {
      const info = await op(target, 'document.info')
      const frames = await op(target, 'page.frames')
      return { pages: info.pages.map((p) => p.name), currentPage: info.currentPage.name, topLevel: frames.nodes.map((n) => n.name) }
    },
    grade(a, t) {
      const parts = [f1(a.pages, t.pages), norm(a.currentPage) === norm(t.currentPage) ? 1 : 0, f1(a.topLevel, t.topLevel)]
      return { score: parts.reduce((s, x) => s + x, 0) / parts.length, notes: `pages=${parts[0].toFixed(2)} current=${parts[1]} top=${parts[2].toFixed(2)}` }
    },
  },
  {
    id: 'theme',
    prompt:
      'Export the variable collection named "theme-dark" as design tokens: every variable in it with the colour it actually renders (follow aliases to the final value) as #RRGGBB.\n' +
      'Answer shape: {"tokens": {"<variable name>": "#RRGGBB", …}}',
    async truth(target) {
      const v = await op(target, 'variables.get', { collection: 'theme-dark', format: 'tokens' })
      const modes = v.collections?.[0]?.modes || {}
      const tokens = {}
      for (const [name, value] of Object.entries(Object.values(modes)[0] || {})) {
        if (typeof value === 'string' && /^#[0-9a-f]{6}/i.test(value)) tokens[name] = value.slice(0, 7).toUpperCase()
      }
      return { tokens }
    },
    grade(a, t) {
      const want = Object.entries(t.tokens)
      const got = Object.fromEntries(Object.entries(a.tokens || {}).map(([k, v]) => [norm(k), v]))
      let names = 0
      let values = 0
      for (const [k, v] of want) {
        if (norm(k) in got) {
          names++
          if (sameHex(got[norm(k)], v)) values++
        }
      }
      const extra = Object.keys(got).length - names
      const score = (values / want.length) * (extra > 0 ? want.length / (want.length + extra) : 1)
      return { score, notes: `names ${names}/${want.length}, values ${values}/${want.length}, extra ${Math.max(0, extra)}` }
    },
  },
  {
    id: 'header',
    prompt:
      'Find the component "Board / Column / Header" on the current page and give a developer its layout spec: size, auto-layout direction, gap, padding (top, right, bottom, left), alignment on both axes, and the names of all design-token variables used anywhere inside it.\n' +
      'Answer shape: {"width": n, "height": n, "direction": "HORIZONTAL|VERTICAL|NONE", "gap": n, "padding": [t, r, b, l], "primaryAxisAlign": "…", "counterAxisAlign": "…", "tokens": ["…"]}',
    async truth(target) {
      const frames = await op(target, 'page.frames')
      const n = frames.nodes.find((x) => x.name === 'Board / Column / Header')
      const ir = await op(target, 'design.ir', { nodeId: n.id })
      return {
        width: n.width,
        height: n.height,
        direction: n.layout?.mode || 'NONE',
        gap: n.layout?.itemSpacing ?? 0,
        padding: n.layout?.padding || [0, 0, 0, 0],
        primaryAxisAlign: n.layout?.primaryAxisAlign,
        counterAxisAlign: n.layout?.counterAxisAlign,
        tokens: ir.tokens.map((x) => x.token),
      }
    },
    grade(a, t) {
      const checks = {
        width: numEq(a.width, t.width),
        height: numEq(a.height, t.height),
        direction: norm(a.direction) === norm(t.direction),
        gap: numEq(a.gap, t.gap),
        padding: Array.isArray(a.padding) && a.padding.length === 4 && a.padding.every((v, i) => numEq(v, t.padding[i])),
        primary: norm(a.primaryAxisAlign) === norm(t.primaryAxisAlign),
        counter: norm(a.counterAxisAlign) === norm(t.counterAxisAlign),
      }
      const fields = Object.values(checks).filter(Boolean).length / Object.keys(checks).length
      const tok = f1(a.tokens, t.tokens)
      const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k)
      return { score: 0.6 * fields + 0.4 * tok, notes: `fields ${(fields * 7).toFixed(0)}/7${failed.length ? ' (miss ' + failed.join(',') + ')' : ''}, tokens F1 ${tok.toFixed(2)}` }
    },
  },
  {
    /* The typical write: a small auto-layout card with a token-bound fill and two text layers.
     * Graded by reading the result back through the bridge, whichever server built it. */
    id: 'card',
    write: true,
    prompt: (ctx) =>
      `On the page "${SCRATCH_PAGE}"${ctx.fileKey ? ` (file key ${ctx.fileKey}, page id ${ctx.scratchId})` : ''}, create a frame named "${ctx.cardName}":\n` +
      '- vertical auto-layout, fixed width 320, height hugging its content\n' +
      '- padding 16 on all sides, gap 8 between children, corner radius 12\n' +
      '- fill bound to the colour variable "bg/surface" of the collection "theme-dark" (a real variable binding, not a copied hex)\n' +
      '- inside it, in this order: a text layer named "Title" saying "Weekly report" at font size 18, and a text layer named "Body" saying "3 tasks done, 1 blocked" at font size 14.\n' +
      'Change nothing else in the file.\n' +
      'Answer shape: {"nodeId": "<id of the frame you created>"}',
    async truth() {
      return { fill: '#630004', token: 'bg/surface' }
    },
    async inspect(target, ctx) {
      // Search the whole file: a model that forgets parentId builds on the designer's page, and
      // that is a wrong-page miss to score, not a missing card.
      const found = await op(target, 'node.find', { name: ctx.cardName, scope: 'document', types: ['FRAME'], limit: 20 })
      const all = (found.nodes || found.matches || []).filter((n) => n.name === ctx.cardName)
      const scratchFrames = (await op(target, 'page.frames', { pageId: ctx.scratchId })).nodes || []
      const onScratch = all.filter((n) => scratchFrames.some((f) => f.id === n.id))
      const matches = onScratch.length ? onScratch : all
      if (!matches.length) return { count: 0 }
      const id = matches[0].id
      const node = await op(target, 'node.get', { nodeId: id, depth: 1, paints: true })
      const ir = await op(target, 'design.ir', { nodeId: id, type: true })
      return { count: all.length, onScratch: onScratch.length > 0, ids: all.map((m) => m.id), node, type: ir.type || [] }
    },
    grade(answer, truth, seen) {
      if (!seen?.count) return { score: 0, notes: 'no frame with that name anywhere in the file' }
      const n = seen.node
      const kids = n.children || []
      const size = (name) => seen.type.find((s) => s.nodes?.some((x) => x.name === name))?.size
      const fill = n.paints?.fills?.[0]
      const checks = {
        single: seen.count === 1,
        onScratch: seen.onScratch === true,
        vertical: n.layout?.mode === 'VERTICAL',
        width: n.width === 320,
        padding: JSON.stringify(n.layout?.padding) === '[16,16,16,16]',
        gap: n.layout?.itemSpacing === 8,
        radius: n.corners?.radius === 12,
        fillBound: fill?.bound === truth.token,
        fillDark: sameHex(fill?.color, truth.fill, 1),
        order: kids.map((k) => k.name).join('|') === 'Title|Body',
        texts: kids[0]?.text === 'Weekly report' && kids[1]?.text === '3 tasks done, 1 blocked',
        sizes: size('Title') === 18 && size('Body') === 14,
      }
      const ok = Object.values(checks).filter(Boolean).length
      const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k)
      return { score: ok / Object.keys(checks).length, notes: `${ok}/${Object.keys(checks).length}${failed.length ? ' miss ' + failed.join(',') : ''}` }
    },
    /** Remove every frame the run left on the scratch page, and any "Bench Card …" anywhere else
     * in the file (a model that skipped parentId builds on the designer's page). */
    async cleanup(target, ctx) {
      const frames = await op(target, 'page.frames', { pageId: ctx.scratchId })
      const stray = await op(target, 'node.find', { name: 'Bench Card', scope: 'document', limit: 50 })
      const ids = [...new Set([...(frames.nodes || []), ...((stray.nodes || []).filter((n) => n.name.startsWith('Bench Card ')))].map((n) => n.id))]
      if (ids.length) await op(target, 'node.remove', { nodes: ids, force: true })
      return ids.length
    },
  },
]

export const SCRATCH_PAGE = 'Bench scratch'
