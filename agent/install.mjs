#!/usr/bin/env node
// Run in place from agent/ (checkout) or tools/ (release). Never start a server,
// alter permissions or edit a client's configuration behind its back.
import { lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MCP_CLIENTS, SERVER_NAME, serverEntry } from './mcp.mjs'

const tools = dirname(fileURLToPath(import.meta.url))
const root = dirname(tools)
const mcp = join(tools, 'mcp.mjs')
const skills = ['allcrew-figma-design', 'allcrew-figma-reverse-sync']
const clients = ['codex', 'claude-code', 'cursor', 'claude', 'windsurf', 'vscode', 'manual']
const args = process.argv.slice(2)
const [client, flag] = args
if (!clients.includes(client) || args.length > 2 || (flag !== undefined && flag !== '--apply')) {
  console.error(`Usage: node ${process.argv[1]} <${clients.join('|')}> [--apply]`)
  process.exit(2)
}

const manifest = join(root, 'manifest.json')
const { main, ui } = JSON.parse(readFileSync(manifest, 'utf8'))
if (main !== 'dist/code.js' || ui !== 'dist/ui.html') throw new Error(`Unexpected plugin paths in ${manifest}`)
for (const file of [join(root, main), join(root, ui), join(tools, 'bridge.mjs'), join(tools, 'dom-capture.mjs')]) {
  const stat = statSync(file)
  if (!stat.isFile() || !stat.size) throw new Error(`Missing or empty plugin file: ${file}`)
}

const base = client === 'claude-code' ? '.claude' : client === 'cursor' ? '.cursor' : '.agents'
const plan = skills.map((name) => {
  const source = join(root, 'skills', name, 'SKILL.md')
  const target = join(homedir(), base, 'skills', name, 'SKILL.md')
  const content = readFileSync(source)
  const folder = lstatSync(dirname(target), { throwIfNoEntry: false })
  if (folder) {
    if (!folder.isDirectory() || !lstatSync(target, { throwIfNoEntry: false })?.isFile() ||
        !content.equals(readFileSync(target))) {
      throw new Error(`Skill already exists or is redirected. Review manually; not replacing ${dirname(target)}`)
    }
  }
  return { target, content, action: folder ? 'unchanged' : flag ? 'created' : 'would create' }
})

// Print argv, not a shell command: paths can contain spaces and shell metacharacters.
const entry = serverEntry(mcp)
let registration
if (client === 'codex') {
  registration = { argv: ['codex', 'mcp', 'add', SERVER_NAME, '--', entry.command, ...entry.args] }
} else if (client === 'claude-code') {
  registration = { argv: ['claude', 'mcp', 'add', '--scope', 'user', '--transport', 'stdio', SERVER_NAME, '--', entry.command, ...entry.args] }
} else if (client === 'vscode') {
  registration = { argv: ['code', '--add-mcp', JSON.stringify({ name: SERVER_NAME, type: 'stdio', ...entry })] }
} else if (client !== 'manual' && (client !== 'claude' || process.platform === 'darwin')) {
  const config = join(homedir(), ...MCP_CLIENTS[client].file)
  // --install can replace the named entry or recreate invalid JSON. Only offer it for a new file.
  registration = lstatSync(config, { throwIfNoEntry: false })
    ? { config, mergeManually: true }
    : { config, argv: [process.execPath, mcp, '--install', client] }
} else {
  registration = { mergeManually: true }
}

for (const { action, target, content } of plan) {
  if (action !== 'created') continue
  mkdirSync(dirname(dirname(target)), { recursive: true })
  mkdirSync(dirname(target))
  writeFileSync(target, content, { flag: 'wx', mode: 0o600 })
}
console.log(JSON.stringify({
  manifest,
  skills: plan.map(({ target, action }) => ({ target, action })),
  mcp: { registeredByHelper: false, ...registration, snippet: { mcpServers: { [SERVER_NAME]: entry } } },
  bridgeArgv: [process.execPath, join(tools, 'bridge.mjs')],
  next: 'Follow AGENTS.md for MCP registration, bridge startup and manual Figma Desktop pairing.',
}, null, 2))
