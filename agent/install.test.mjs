import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const installer = fileURLToPath(new URL('./install.mjs', import.meta.url))
function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'AllCrew install '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  function run(...args) {
    return spawnSync(process.execPath, [installer, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
    })
  }
  function plan(...args) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { home, run, plan }
}

test('preview and repeated setup leave an existing Cursor config intact, even when invalid JSON', (t) => {
  const { home, plan } = sandbox(t)
  const config = join(home, '.cursor', 'mcp.json')
  mkdirSync(join(home, '.cursor'))
  const original = '{ // managed by the user\n  "mcpServers": {}\n}\n'
  writeFileSync(config, original)
  const preview = plan('cursor')
  assert.equal(preview.mcp.mergeManually, true)
  assert.equal(preview.mcp.argv, undefined)
  assert.equal(existsSync(join(home, '.cursor', 'skills')), false)
  const installed = plan('cursor', '--apply')
  const again = plan('cursor', '--apply')
  assert.equal(readFileSync(config, 'utf8'), original)
  for (const name of ['allcrew-figma-design', 'allcrew-figma-reverse-sync']) {
    const target = join(home, '.cursor', 'skills', name, 'SKILL.md')
    assert.deepEqual(readFileSync(target), readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url)))
    assert.ok(installed.skills.some((s) => s.target === target && s.action === 'created'))
    assert.ok(again.skills.some((s) => s.target === target && s.action === 'unchanged'))
  }
})

test('a conflict in the second skill prevents either skill from being written', (t) => {
  const { home, run } = sandbox(t)
  const skills = join(home, '.claude', 'skills')
  const reverse = join(skills, 'allcrew-figma-reverse-sync')
  mkdirSync(reverse, { recursive: true })
  const file = join(reverse, 'SKILL.md')
  writeFileSync(file, 'Local workflow')
  const result = run('claude-code', '--apply')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /not replacing/)
  assert.equal(readFileSync(file, 'utf8'), 'Local workflow')
  assert.equal(existsSync(join(skills, 'allcrew-figma-design')), false)
})
