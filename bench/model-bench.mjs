#!/usr/bin/env node
/*
 * Benchmark: a cloud Claude model vs a local Ollama model driving the same AllCrew MCP server.
 *
 * Both models see the same tools (agent/mcp.mjs over stdio), the same system prompt and the
 * same tasks. Answers end with a JSON block that bench/tasks.mjs grades against ground truth
 * read straight from the bridge, so a score never depends on a model grading itself.
 *
 *   node bench/model-bench.mjs --target agentic-dev [--models claude:sonnet,ollama:qwen3.5:9b]
 *                              [--tasks pages,variables,frame] [--runs 1] [--ctx 65536]
 *
 * Cloud runs go through `claude -p` (subscription auth, no API key needed): built-in tools off,
 * only this MCP server, the same system prompt. Local runs go through Ollama's /api/chat with
 * the MCP tool list translated to function tools.
 */
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TASKS, SYSTEM_PROMPT, SCRATCH_PAGE, bridgeCall, op, extractJson } from './tasks.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let MCP = path.join(ROOT, 'agent', 'mcp.mjs')
const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), [])
)
const TARGET = args.target || 'agentic-dev'
const MODELS = (args.models || 'claude:sonnet,ollama:qwen3.5:9b').split(',')
const TASK_IDS = args.tasks ? args.tasks.split(',') : TASKS.map((t) => t.id)
const RUNS = Number(args.runs || 1)
const NUM_CTX = Number(args.ctx || 65536)
const MAX_STEPS = Number(args.steps || 16)
const NUM_PREDICT = Number(args.predict || 4096)
if (args.mcp) MCP = path.resolve(args.mcp)
const OUT_DIR = args.out || path.join(ROOT, 'bench', 'results')
const FIGMA_MCP = path.join(ROOT, 'bench', 'figma-mcp.json')
const FIGMA_DESKTOP_MCP = path.join(ROOT, 'bench', 'figma-desktop-mcp.json')
const isFigma = (server) => server === 'figma' || server === 'figma-desktop'
const FIGMA_SKILL =
  args.skill ||
  path.join(os.homedir(), '.claude/plugins/cache/claude-plugins-official/figma/2.2.157/skills/figma-use/SKILL.md')

/* ------------------------------------------------------------ MCP client */

function mcpClient() {
  const child = spawn('node', [MCP], {
    env: { ...process.env, ALLCREW_CHANNEL_AGENT_FILE: TARGET },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let buf = ''
  let id = 0
  const pending = new Map()
  child.stdout.on('data', (d) => {
    buf += d
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg)
        pending.delete(msg.id)
      }
    }
  })
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id
      pending.set(n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    })
  return {
    instructions: '',
    async init() {
      const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bench', version: '1' } })
      this.instructions = r?.instructions || ''
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    },
    listTools: async () => (await rpc('tools/list', {})).tools,
    callTool: (name, a) => rpc('tools/call', { name, arguments: a || {} }),
    close: () => child.kill(),
  }
}

/* ------------------------------------------------------------ local model */

/** POST JSON with no client timeout: a 9B model prefilling ~70k tokens of tool schema takes
 * longer than fetch()'s built-in 300 s headers timeout, which surfaces as a bare "fetch failed". */
function postJson(url, payload) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let data = ''
      res.on('data', (d) => (data += d))
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch (e) { reject(new Error('bad JSON from Ollama: ' + data.slice(0, 200))) }
      })
    })
    req.setTimeout(0)
    req.on('error', reject)
    req.end(JSON.stringify(payload))
  })
}

async function runOllama(model, prompt, tools, mcp) {
  const fnTools = tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }))
  const messages = [
    // Claude Code puts the server's initialize `instructions` in context; so does this client.
    { role: 'system', content: SYSTEM_PROMPT + (mcp.instructions ? '\n\n<server-instructions>\n' + mcp.instructions + '\n</server-instructions>' : '') },
    { role: 'user', content: prompt },
  ]
  const stats = { steps: 0, toolCalls: 0, toolErrors: 0, promptTokens: 0, outputTokens: 0, firstPromptTokens: 0, peakContext: 0, toolResultChars: 0, hitOutputCap: 0 }
  const calls = []
  let final = ''
  for (let step = 0; step < MAX_STEPS; step++) {
    stats.steps++
    const body = await postJson(`${OLLAMA}/api/chat`, { model, messages, tools: fnTools, stream: false, think: false, options: { num_ctx: NUM_CTX, num_predict: NUM_PREDICT, temperature: 0 } })
    if (body.error) throw new Error(body.error)
    stats.promptTokens += body.prompt_eval_count || 0
    stats.outputTokens += body.eval_count || 0
    if (step === 0) stats.firstPromptTokens = body.prompt_eval_count || 0
    stats.peakContext = Math.max(stats.peakContext, (body.prompt_eval_count || 0) + (body.eval_count || 0))
    if (body.done_reason === 'length') stats.hitOutputCap++
    const msg = body.message
    console.error(`    step ${step + 1}: in=${body.prompt_eval_count || 0} out=${body.eval_count || 0} ${((body.total_duration || 0) / 1e9).toFixed(0)}s ${body.done_reason || ''} ${(msg.tool_calls || []).map((t) => t.function.name).join(',')}`)
    messages.push(msg)
    if (!msg.tool_calls?.length) {
      final = msg.content || ''
      break
    }
    for (const tc of msg.tool_calls) {
      stats.toolCalls++
      let text
      let isError = false
      try {
        const r = await mcp.callTool(tc.function.name, tc.function.arguments)
        text = r.content?.map((c) => c.text).join('\n') ?? ''
        isError = !!r.isError
      } catch (e) {
        text = String(e.message)
        isError = true
      }
      if (isError) stats.toolErrors++
      stats.toolResultChars += text.length
      calls.push({ tool: tc.function.name, args: tc.function.arguments, error: isError ? text.slice(0, 300) : undefined, chars: text.length })
      messages.push({ role: 'tool', tool_name: tc.function.name, content: text })
    }
  }
  return { final, stats, calls }
}

/* ------------------------------------------------------------ cloud model */

function runClaude(model, server, prompt, ctx) {
  let cfg = FIGMA_MCP
  let system = SYSTEM_PROMPT
  if (server === 'figma-desktop') {
    cfg = FIGMA_DESKTOP_MCP
    system = SYSTEM_PROMPT.replace('The file is already selected as the default target, so you do not need to pass "target".', `The Figma file key is ${ctx.fileKey}; the file is open in the Figma desktop app.`)
  } else if (server === 'figma') {
    system = SYSTEM_PROMPT.replace('The file is already selected as the default target, so you do not need to pass "target".', `The Figma file key is ${ctx.fileKey}.`) +
      '\n\n<skill name="figma-use">\n' + fs.readFileSync(FIGMA_SKILL, 'utf8') + '\n</skill>'
  } else {
    cfg = path.join(os.tmpdir(), `bench-mcp-${process.pid}.json`)
    fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { allcrew: { command: 'node', args: [MCP], env: { ALLCREW_CHANNEL_AGENT_FILE: TARGET } } } }))
  }
  const argv = [
    '-p', prompt,
    '--model', model,
    '--system-prompt', system,
    '--tools', '',
    '--mcp-config', cfg,
    '--strict-mcp-config',
    '--allowedTools', isFigma(server) ? 'mcp__figma' : 'mcp__allcrew',
    '--setting-sources', '',
    '--max-turns', String(MAX_STEPS),
    '--output-format', 'stream-json',
    '--verbose',
  ]
  return new Promise((resolve, reject) => {
    const child = spawn('claude', argv, {
      cwd: os.tmpdir(),
      env: { ...process.env, ENABLE_TOOL_SEARCH: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', () => {
      const events = out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
      const result = events.find((e) => e.type === 'result')
      if (!result) return reject(new Error('claude -p gave no result: ' + err.slice(0, 500)))
      const calls = []
      const results = new Map()
      let firstPrompt = 0
      for (const e of events) {
        if (e.type === 'assistant') {
          const u = e.message?.usage
          if (u && !firstPrompt) firstPrompt = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)
          for (const c of e.message?.content || []) if (c.type === 'tool_use') calls.push({ id: c.id, tool: c.name.replace(/^mcp__[a-z]+__/, ''), args: c.input })
        }
        if (e.type === 'user') for (const c of e.message?.content || []) if (c.type === 'tool_result') results.set(c.tool_use_id, c)
      }
      let toolErrors = 0
      let toolResultChars = 0
      for (const c of calls) {
        const r = results.get(c.id)
        const text = Array.isArray(r?.content) ? r.content.map((x) => x.text || '').join('') : String(r?.content ?? '')
        toolResultChars += text.length
        c.chars = text.length
        if (r?.is_error) { toolErrors++; c.error = text.slice(0, 300) }
        delete c.id
      }
      const u = result.usage || {}
      resolve({
        final: result.result || '',
        stats: {
          steps: result.num_turns,
          toolCalls: calls.length,
          toolErrors,
          promptTokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
          cacheReadTokens: u.cache_read_input_tokens || 0,
          outputTokens: u.output_tokens || 0,
          firstPromptTokens: firstPrompt,
          costUsd: result.total_cost_usd,
          toolResultChars,
        },
        calls,
      })
    })
    child.on('error', reject)
  })
}

/* ------------------------------------------------------------ main */

const status = await bridgeCall('GET', '/status')
if (!status.files?.some((f) => f.handle === TARGET)) {
  console.error(`File "${TARGET}" is not connected to the bridge. Open the plugin in it first.`)
  process.exit(2)
}

const mcp = mcpClient()
await mcp.init()
const tools = await mcp.listTools()
const schemaChars = JSON.stringify(tools).length
console.error(`${path.relative(ROOT, MCP)}: ${tools.length} MCP tools, ${schemaChars} chars of schema, ${mcp.instructions.length} chars of instructions`)

const tasks = TASKS.filter((t) => TASK_IDS.includes(t.id))
const info = await op(TARGET, 'document.info')
const scratch = info.pages.find((p) => p.name === SCRATCH_PAGE)
const fileKey = args['file-key'] || status.files.find((f) => f.handle === TARGET)?.fileKey
const truthFile = path.join(OUT_DIR, `truths-${TARGET}.json`)
fs.mkdirSync(OUT_DIR, { recursive: true })
const truths = fs.existsSync(truthFile) ? JSON.parse(fs.readFileSync(truthFile, 'utf8')) : {}
for (const t of tasks) if (!truths[t.id]) truths[t.id] = await t.truth(TARGET)
fs.writeFileSync(truthFile, JSON.stringify(truths, null, 2))
if (tasks.some((t) => t.write) && !scratch) throw new Error(`write tasks need a page named "${SCRATCH_PAGE}"`)

const rows = []
for (const spec of MODELS) {
  const [base, server = 'allcrew'] = spec.split('@')
  const [provider, ...rest] = base.split(':')
  const model = rest.join(':')
  for (const task of tasks) {
    for (let run = 0; run < RUNS; run++) {
      const ctx = { fileKey, scratchId: scratch?.id, cardName: `Bench Card ${spec} #${run + 1}` }
      const prompt = typeof task.prompt === 'function' ? task.prompt(isFigma(server) ? ctx : { ...ctx, fileKey: '' }) : task.prompt
      if (task.write) await task.cleanup(TARGET, ctx)
      const t0 = Date.now()
      let r
      try {
        r = provider === 'ollama' ? await runOllama(model, prompt, tools, mcp) : await runClaude(model, server, prompt, ctx)
      } catch (e) {
        r = { final: '', stats: {}, calls: [], crash: String(e.message) }
      }
      const seconds = (Date.now() - t0) / 1000
      const answer = extractJson(r.final)
      let grade
      let seen
      if (task.write) {
        seen = await task.inspect(TARGET, ctx).catch((e) => ({ count: 0, error: String(e.message) }))
        grade = task.grade(answer, truths[task.id], seen)
        await task.cleanup(TARGET, ctx).catch(() => {})
      } else {
        grade = answer ? task.grade(answer, truths[task.id]) : { score: 0, notes: 'no JSON answer' }
      }
      const row = { model: spec, task: task.id, run, seconds, score: grade.score, notes: grade.notes, ...r.stats, crash: r.crash, calls: r.calls, final: r.final.slice(-4000), seen: seen && { count: seen.count, error: seen.error } }
      rows.push(row)
      console.error(`${spec.padEnd(28)} ${task.id.padEnd(8)} score=${grade.score.toFixed(2)} calls=${r.stats.toolCalls ?? '-'} err=${r.stats.toolErrors ?? '-'} in=${r.stats.promptTokens ?? '-'} out=${r.stats.outputTokens ?? '-'} ${seconds.toFixed(1)}s ${grade.notes}${r.crash ? ' CRASH ' + r.crash.slice(0, 200) : ''}`)
      fs.writeFileSync(path.join(OUT_DIR, 'partial.json'), JSON.stringify(rows, null, 2))
    }
  }
}
mcp.close()

const file = path.join(OUT_DIR, `bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
fs.writeFileSync(file, JSON.stringify({ target: TARGET, numCtx: NUM_CTX, tools: tools.length, schemaChars, truths, rows }, null, 2))
console.log(file)
