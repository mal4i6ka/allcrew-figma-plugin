#!/usr/bin/env node
/*
 * Layout benchmark: an agent builds a real Figma page as a static site with the figma-to-vanilla skill
 * (https://github.com/andrewalexeich/figma-to-vanilla), once per MCP server, and the result is graded
 * by pixels against the frame — not by the model.
 *
 *   node bench/layout-bench.mjs --target https-elugachev-com --frame 5:4535 \
 *        --mcps allcrew,console --models openai-codex:gpt-5.6-luna --runs 1
 *
 * The agent is Hermes (`hermes -z`), isolated per run: its own HERMES_HOME with one Figma MCP server,
 * the skill and nothing else from ~/.hermes except credentials. Both servers get the same prompt and
 * the same skill; for AllCrew the skill's server name `figma-desktop-bridge` is replaced with `allcrew`,
 * which is the whole change the skill's author suggested.
 *
 * Grading follows the skill's own "Measurable Verification": the frame is exported at 1:1 section by
 * section (one export answer is capped at 3 MB, so a long page never fits in one), the site is rendered
 * in headless Chrome at the frame size and device scale 1, and every section reports the share of
 * pixels off by more than 30 and by more than 100, and the RMSE.
 *
 * Needs: the AllCrew bridge and plugin in the target file (references are read through it for every
 * server); for `console`, the figma-console-mcp Desktop Bridge plugin running in the same file.
 * FIGMA_ACCESS_TOKEN is passed on when set: without it the server still starts and its plugin tools
 * (figma_execute, screenshots, variables) work, only its REST tools do not.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgeCall, op } from './tasks.mjs'
import { readPng, compareNode, total } from './layout-diff.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), [])
)
const TARGET = args.target || 'https-elugachev-com'
const FRAME = args.frame || '5:4535'
const MCPS = (args.mcps || 'allcrew,console').split(',')
const MODELS = (args.models || 'openai-codex:gpt-5.6-luna').split(',')
const RUNS = Number(args.runs || 1)
const TIMEOUT_S = Number(args.timeout || 2400)
// How far (page px) a section may have moved up or down and still be found; reflow moves sections.
const TOLERANCE = Number(args.tolerance || 400)
const CONSOLE_VERSION = args['console-version'] || '2.5.1'
const SKILL_REPO = 'https://github.com/andrewalexeich/figma-to-vanilla.git'
const SKILL_COMMIT = args['skill-commit'] || '8f61248'
const SKILL_DIR = args.skill || path.join(ROOT, 'bench', '.cache', 'figma-to-vanilla')
const OUT = args.out || path.join(ROOT, 'bench', 'results', `layout-${new Date().toISOString().replace(/[:.]/g, '-')}`)
const CHROME = args.chrome || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const HERMES = args.hermes || 'hermes'
// Hidden raster of the live site kept in the test file: the page must be built, not pasted.
const REFERENCE_LAYER = /^_reference/

/* ----------------------------------------------------------- the skill */

function ensureSkill() {
  if (!fs.existsSync(path.join(SKILL_DIR, '.git'))) {
    fs.mkdirSync(path.dirname(SKILL_DIR), { recursive: true })
    run('git', ['clone', '-q', SKILL_REPO, SKILL_DIR])
  }
  run('git', ['-C', SKILL_DIR, 'checkout', '-q', SKILL_COMMIT])
  return path.join(SKILL_DIR, '.agents', 'skills', 'figma-to-vanilla')
}

function copySkill(src, dest, serverName) {
  fs.cpSync(src, dest, { recursive: true })
  if (serverName === 'figma-desktop-bridge') return
  for (const file of walk(dest).filter((f) => f.endsWith('.md'))) {
    const text = fs.readFileSync(file, 'utf8')
    if (text.includes('figma-desktop-bridge')) fs.writeFileSync(file, text.replaceAll('figma-desktop-bridge', serverName))
  }
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
}

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', ...opts })
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} failed: ${(r.stderr || r.stdout || '').slice(0, 500)}`)
  return r.stdout
}

/* ----------------------------------------------------------- MCP servers */

function serverFor(mcp) {
  if (mcp === 'allcrew') {
    return { name: 'allcrew', config: { command: 'node', args: [path.join(ROOT, 'agent', 'mcp.mjs')], env: { ALLCREW_CHANNEL_AGENT_FILE: TARGET } } }
  }
  if (mcp === 'console') {
    // The name the skill's rules ask for; the config mirrors the skill repo's own .mcp.json.
    return {
      name: 'figma-desktop-bridge',
      config: {
        command: 'npx',
        args: ['-y', `figma-console-mcp@${CONSOLE_VERSION}`],
        env: { ENABLE_MCP_APPS: 'true', ...(process.env.FIGMA_ACCESS_TOKEN && { FIGMA_ACCESS_TOKEN: process.env.FIGMA_ACCESS_TOKEN }) },
      },
    }
  }
  throw new Error(`unknown --mcps entry "${mcp}" (allcrew | console)`)
}

/* ----------------------------------------------------------- references */

/**
 * Export the frame section by section. One export answer is capped in size, so a tall node comes
 * back downscaled; it is kept as one section while the scale stays at MIN_SCALE or above (the
 * render is downscaled to match), and split into its children below that. Whole sections are
 * graded rather than single text layers: a small layer matches some patch of any page.
 */
async function references(dir) {
  const frame = await op(TARGET, 'node.get', { nodeId: FRAME })
  const zones = []
  const visit = async (node, ox, oy, depth) => {
    const shot = await op(TARGET, 'node.screenshot', { nodeId: node.id, scale: 1 })
    const full = shot.downscaled && shot.scale < MIN_SCALE ? await op(TARGET, 'node.get', { nodeId: node.id }) : null
    const kids = (full?.children || []).filter((c) => keep(c, full.width))
    if (!kids.length || depth > 4) {
      const file = path.join(dir, `ref-${node.id.replace(/[:;]/g, '_')}.png`)
      fs.copyFileSync(shot.file.path, file)
      zones.push({ id: node.id, name: node.name, x: Math.round(ox), y: Math.round(oy), width: node.width, height: node.height, scale: shot.scale, file })
      return
    }
    for (const c of kids) await visit(c, ox + c.x, oy + c.y, depth + 1)
  }
  for (const c of (frame.children || []).filter((c) => keep(c, frame.width))) await visit(c, c.x, c.y, 1)
  zones.sort((a, b) => a.y - b.y || a.x - b.x)
  // Transparent export pixels sit on the frame's own fill, as they do in the browser.
  const hex = frame.bindings?.fills?.rendered || '#FFFFFF'
  const background = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return { frame: { id: frame.id, name: frame.name, width: Math.round(frame.width), height: Math.round(frame.height) }, background, zones }
}

const keep = (c, width) =>
  c.visible !== false && !REFERENCE_LAYER.test(c.name) && !/^hotspot/i.test(c.name) &&
  c.x + c.width > 0 && c.x < width && c.width > 1 && c.height > 1
const MIN_SCALE = 0.5

/* ----------------------------------------------------------- the agent */

function prompt(frame, fileKey) {
  return [
    `Build the Figma frame "${frame.name}" (node id ${frame.id}, file key ${fileKey}, ${frame.width}×${frame.height}, open in the Figma desktop app) as a static web page in the current directory, with the figma-to-vanilla skill.`,
    'index.html goes at the root of the current directory, styles and scripts next to it, assets in ./assets.',
    'The frame is already chosen: do not ask for it, and do not stop to ask questions — make reasonable decisions and keep going.',
    'Read the design only through the Figma MCP server the skill names.',
    'The frame holds a hidden layer "_reference (live site render)" — a screenshot of the finished page. Do not use it or export it: the page must be built from the design, not pasted as an image.',
    'Skip git, deployment and production steps. You are done when index.html renders the whole frame at 1440px wide.',
  ].join('\n')
}

function hermesHome(serverName, server, provider, model, skillSrc) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lbench-hermes-'))
  const real = path.join(os.homedir(), '.hermes')
  for (const f of ['auth.json', '.env']) if (fs.existsSync(path.join(real, f))) fs.symlinkSync(path.join(real, f), path.join(home, f))
  copySkill(skillSrc, path.join(home, 'skills', 'web', 'figma-to-vanilla'), serverName)
  // JSON is valid YAML; one MCP server, the file and terminal tools, nothing from the user's config.
  fs.writeFileSync(path.join(home, 'config.yaml'), JSON.stringify({
    model: { provider, default: model },
    toolsets: ['hermes-cli'],
    mcp_servers: { [serverName]: { ...server, enabled: true } },
  }, null, 2))
  return home
}

function runHermes(home, workdir, provider, model, text) {
  return new Promise((resolve) => {
    const started = Date.now()
    const usageFile = path.join(home, 'usage.json')
    const child = spawn(HERMES, ['-z', text, '-m', model, '--provider', provider, '--skills', 'figma-to-vanilla',
      '--usage-file', usageFile, '--yolo', '--in', workdir], {
      env: { ...process.env, HERMES_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_S * 1000)
    child.on('close', (code) => {
      clearTimeout(timer)
      const usage = fs.existsSync(usageFile) ? JSON.parse(fs.readFileSync(usageFile, 'utf8')) : null
      resolve({ code, seconds: (Date.now() - started) / 1000, usage, tail: out.slice(-2000) })
    })
  })
}

/** Tool calls the agent made, from the run's own session store. */
function toolCalls(home, serverName) {
  const db = path.join(home, 'state.db')
  if (!fs.existsSync(db)) return { total: null, mcp: null }
  const rows = run('sqlite3', ['-separator', '\t', db, "select coalesce(tool_name,''), count(*) from messages where role='tool' group by 1"])
    .trim().split('\n').filter(Boolean).map((l) => l.split('\t'))
  const key = serverName.replaceAll('-', '_')
  const isMcp = (name) => name.includes(serverName) || name.includes(key)
  return {
    total: rows.reduce((s, [, n]) => s + Number(n), 0),
    mcp: rows.filter(([name]) => isMcp(name)).reduce((s, [, n]) => s + Number(n), 0),
    byTool: Object.fromEntries(rows.map(([name, n]) => [name, Number(n)])),
  }
}

/* ----------------------------------------------------------- grading */

function renderSite(workdir, frame, file) {
  const index = path.join(workdir, 'index.html')
  if (!fs.existsSync(index)) return { ok: false, reason: 'no index.html' }
  return render(`file://${index}`, frame, file)
}

function render(url, frame, file) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lbench-chrome-'))
  const base = ['--headless=new', `--user-data-dir=${profile}`, '--hide-scrollbars', '--force-device-scale-factor=1',
    `--window-size=${frame.width},${frame.height}`, '--virtual-time-budget=10000']
  spawnSync(CHROME, [...base, `--screenshot=${file}`, url], { encoding: 'utf8', timeout: 120000 })
  const dom = spawnSync(CHROME, [...base, '--dump-dom', url], { encoding: 'utf8', timeout: 120000, maxBuffer: 64 << 20 }).stdout || ''
  fs.rmSync(profile, { recursive: true, force: true })
  if (!fs.existsSync(file)) return { ok: false, reason: 'chrome produced no screenshot' }
  const text = dom.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, '')
  return { ok: true, textChars: text.length }
}

function grade(refs, renderFile) {
  const shot = readPng(renderFile)
  const zones = refs.zones.map((z) => ({ id: z.id, name: z.name, y: z.y, area: z.width * z.height,
    ...compareNode(readPng(z.file, refs.background), shot, { ...z, tolerance: TOLERANCE, background: refs.background }) }))
  return { zones, total: total(zones) }
}

/* ----------------------------------------------------------- main */

// Reported as match: the share of pixels within the threshold, so 100% is a pixel-perfect page.
const match = (over) => `${((1 - over) * 100).toFixed(2)}%`
const describe = (q) => `match ≤30 ${match(q.over30)} · ≤100 ${match(q.over100)} · RMSE ${q.rmse.toFixed(1)} · shift ${Math.round(q.shift)}px`

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const skillSrc = ensureSkill()
  // Figma runs one plugin per file at a time: with figma-console-mcp's plugin open, the AllCrew
  // plugin is closed, so a `console` run reuses references saved by an earlier run (--refs).
  let refs
  if (args.refs) {
    refs = JSON.parse(fs.readFileSync(args.refs, 'utf8'))
  } else {
    const status = await bridgeCall('GET', '/status')
    const targets = Array.isArray(status) ? status : status.targets || []
    const refDir = path.join(OUT, 'reference')
    fs.mkdirSync(refDir, { recursive: true })
    refs = await references(refDir)
    refs.fileKey = targets.find((t) => t.handle === TARGET)?.fileKey || ''
    fs.writeFileSync(path.join(refDir, 'reference.json'), JSON.stringify(refs, null, 2))
  }
  const fileKey = args['file-key'] || refs.fileKey
  console.log(`frame ${refs.frame.name} ${refs.frame.width}×${refs.frame.height}: ${refs.zones.length} sections, search ±${TOLERANCE}px`)
  if (args['grade-url']) {
    // Calibration: grade any page the same way, without an agent — the live site, a blank page.
    const file = path.join(OUT, 'grade-url.png')
    const shot = render(args['grade-url'], refs.frame, file)
    if (!shot.ok) throw new Error(shot.reason)
    const quality = grade(refs, file)
    for (const z of quality.zones) console.log(`  y=${String(z.y).padStart(5)} ${z.name.slice(0, 28).padEnd(28)} ${describe(z)}`)
    console.log(`total: ${describe(quality.total)} · text ${shot.textChars} chars`)
    fs.writeFileSync(path.join(OUT, 'grade-url.json'), JSON.stringify({ url: args['grade-url'], quality }, null, 2))
    return
  }
  const rows = []
  for (const mcp of MCPS) {
    const { name: serverName, config } = serverFor(mcp)
    for (const spec of MODELS) {
      const [provider, ...rest] = spec.split(':')
      const model = rest.join(':')
      for (let i = 1; i <= RUNS; i++) {
        const tag = `${mcp}-${model.replace(/[^\w.-]/g, '_')}-${i}`
        const workdir = path.join(OUT, tag, 'site')
        fs.mkdirSync(workdir, { recursive: true })
        const home = hermesHome(serverName, config, provider, model, skillSrc)
        console.log(`▶ ${tag}`)
        const agent = await runHermes(home, workdir, provider, model, prompt(refs.frame, fileKey))
        const calls = toolCalls(home, serverName)
        // Keep the session store: which ops the agent called (and with what) is what explains a score.
        if (fs.existsSync(path.join(home, 'state.db'))) fs.copyFileSync(path.join(home, 'state.db'), path.join(OUT, tag, 'state.db'))
        const shot = renderSite(workdir, refs.frame, path.join(OUT, tag, 'render.png'))
        const quality = shot.ok ? grade(refs, path.join(OUT, tag, 'render.png')) : null
        const u = agent.usage || {}
        const row = {
          mcp, provider, model, run: i, seconds: Math.round(agent.seconds), exit: agent.code,
          completed: u.completed ?? false, failure: u.failure || null,
          inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheRead: u.cache_read_tokens,
          costUsd: u.estimated_cost_usd, apiCalls: u.api_calls, toolCalls: calls,
          render: shot, quality, rasterSuspect: shot.ok && shot.textChars < 200,
        }
        rows.push(row)
        fs.writeFileSync(path.join(OUT, tag, 'agent-tail.txt'), agent.tail)
        // Hermes' gateway can keep writing into its home after the agent exits; a leftover temp
        // directory is harmless, losing the run is not.
        try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) } catch (e) { console.warn(`  left ${home}: ${e.code}`) }
        const q = quality?.total
        console.log(`  ${row.completed ? 'done' : 'not done'} · ${row.seconds}s · in ${row.inputTokens ?? '?'} out ${row.outputTokens ?? '?'} · MCP calls ${calls.mcp ?? '?'}` +
          (q ? ` · ${describe(q)}` : ` · ${shot.reason}`) +
          (row.rasterSuspect ? ' · ⚠ almost no text: pasted image?' : ''))
        fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ target: TARGET, frame: refs.frame, zones: refs.zones.map(({ file, ...z }) => z), rows }, null, 2))
      }
    }
  }
  console.log(`\nresults: ${path.join(OUT, 'results.json')}`)
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(1) })
