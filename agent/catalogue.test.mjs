/*
 * The compact catalogue: what each kind of file is offered, what the write switch takes away, and
 * that nothing filtered out becomes unfindable.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildCatalogue, catalogueText, hiddenReason, rosterSignature, selectOps } from './catalogue.mjs'

const OPS = [
  { name: 'document.info', summary: 'File name and pages.', mutates: false },
  { name: 'design.ir', summary: 'A screen as a tree.', mutates: false },
  { name: 'variables.get', summary: 'Variable collections and values.', mutates: false },
  { name: 'variables.create', summary: 'Create variables.', mutates: true },
  { name: 'styles.list', summary: 'Local styles.', mutates: false },
  { name: 'node.remove', summary: 'Delete nodes.', mutates: true, destructive: true },
  { name: 'figjam.board', summary: 'FigJam: the board.', mutates: false, editors: ['figjam'] },
  { name: 'figjam.timer', summary: 'FigJam: the timer.', mutates: true, editors: ['figjam'] },
  { name: 'canvas.grid', summary: 'Slides or Buzz grid.', mutates: false, editors: ['slides', 'buzz'] },
  { name: 'buzz.content.set', summary: 'Buzz: fill fields.', mutates: true, editors: ['buzz'] },
  { name: 'component.describe', summary: 'Write component descriptions.', mutates: true, editors: ['figma'] },
  { name: 'plugin.notify', summary: 'Toast.', mutates: true, editors: ['figma', 'figjam', 'dev', 'slides', 'buzz'] },
  { name: 'plugin.call', summary: 'Run a panel command.', mutates: true, editors: ['figma', 'figjam', 'dev', 'slides', 'buzz'] },
]

const file = (editorType, write = true, contents = { variables: 4, collections: 1, paintStyles: 1, textStyles: 1 }) => ({
  handle: 'f',
  file: 'File',
  editorType,
  gates: { read: true, write },
  contents,
  ops: OPS,
})

const offered = (editorType, write = true) => buildCatalogue([file(editorType, write)]).visible.map((op) => op.name)

test('each editor is offered exactly the ops it can run', () => {
  assert.deepEqual(offered('figma'), [
    'document.info', 'design.ir', 'variables.get', 'variables.create', 'styles.list', 'node.remove',
    'component.describe', 'plugin.notify', 'plugin.call',
  ])
  assert.deepEqual(offered('figjam'), [
    'document.info', 'design.ir', 'variables.get', 'variables.create', 'styles.list', 'node.remove',
    'figjam.board', 'figjam.timer', 'plugin.notify', 'plugin.call',
  ])
  assert.deepEqual(offered('slides'), [
    'document.info', 'design.ir', 'variables.get', 'variables.create', 'styles.list', 'node.remove',
    'canvas.grid', 'plugin.notify', 'plugin.call',
  ])
  assert.deepEqual(offered('buzz'), [
    'document.info', 'design.ir', 'variables.get', 'variables.create', 'styles.list', 'node.remove',
    'canvas.grid', 'buzz.content.set', 'plugin.notify', 'plugin.call',
  ])
  // Dev Mode is read-only: every write goes, except the UI ones that name it.
  assert.deepEqual(offered('dev'), ['document.info', 'design.ir', 'variables.get', 'styles.list', 'plugin.notify', 'plugin.call'])
  // …a rule of the plugin sandbox, which the bridge's own REST ops never enter.
  const comment = { name: 'comments.post', summary: 'Post a comment.', mutates: true, source: 'rest' }
  assert.equal(hiddenReason(comment, file('dev')), null)
  assert.match(hiddenReason(comment, file('dev', false)), /writes are off/, 'the bridge still gates it on Allow changes')
})

test('Allow changes off leaves the writes out and says so in one line', () => {
  const on = buildCatalogue([file('figma', true)])
  const off = buildCatalogue([file('figma', false)])
  assert.deepEqual(
    off.visible.map((op) => op.name),
    ['document.info', 'design.ir', 'variables.get', 'styles.list', 'plugin.call'],
    'the doorway stays — it runs the panel’s reads'
  )
  assert.equal(off.writesOff, 4)
  assert.match(catalogueText(off), /writes are off — turn on Allow changes/)
  assert.doesNotMatch(catalogueText(on), /writes are off/)
  assert.equal(hiddenReason(OPS[3], file('figma', false)), 'writes are off — turn on Allow changes')
})

test('the DOM capture recipe requires a bridge offering the write in this editor', () => {
  const dom = { name: 'node.importDom', source: 'bridge', editors: ['figma'], mutates: true }
  const withImport = (editor, write) => catalogueText(buildCatalogue([{ ...file(editor, write), ops: [...OPS, dom] }]))
  assert.match(withImport('figma', true), /captureDom\(element\).*node\.importDom.*snapshot.*dryRun:true/)
  assert.doesNotMatch(withImport('figma', false), /captureDom|importDom/)
  assert.doesNotMatch(withImport('figjam', true), /captureDom|importDom/)
  assert.doesNotMatch(catalogueText(buildCatalogue([file('figma')])), /captureDom|importDom/)
})

test('a file without variables or styles folds those ops to the end — never hides them', () => {
  const empty = buildCatalogue([file('figma', true, { variables: 0, collections: 0, paintStyles: 0, textStyles: 0 })])
  assert.ok(empty.visible.some((op) => op.name === 'variables.create'), 'still offered: the agent may be about to create one')
  assert.ok(!empty.main.some((op) => op.name === 'variables.get'))
  const text = catalogueText(empty)
  const lines = text.split('\n')
  const folded = lines.findIndex((line) => line.startsWith('Later — this file has no local variables'))
  assert.ok(folded > lines.findIndex((line) => line.startsWith('design:')), 'folded below the main groups')
  assert.match(lines[folded], /variables\.get/)
  assert.ok(empty.main.some((op) => op.name === 'variables.create'), 'the op that creates one stays up front')
  // No counts at all (an older plugin): no hint, nothing moves.
  const unknown = buildCatalogue([{ ...file('figma'), contents: undefined }])
  assert.equal(unknown.folded.length, 0)
})

test('everything filtered out stays findable by name, group and search, with the reason', () => {
  const figjam = buildCatalogue([file('figjam', false)])
  const { picked } = selectOps(figjam, { ops: ['buzz.content.set'] })
  assert.equal(picked[0]?.name, 'buzz.content.set')
  assert.match(figjam.hidden.find((h) => h.name === 'buzz.content.set').reason, /needs Figma Buzz/)
  assert.ok(selectOps(figjam, { groups: ['canvas'] }).picked.length === 1)
  assert.equal(selectOps(figjam, { query: 'buzz fields' }).picked[0]?.name, 'buzz.content.set')
  assert.match(catalogueText(figjam), /allcrew_channel_describe finds them/)
})

test('the list depends on files, editor and gates — not on content counts as they drift', () => {
  const before = rosterSignature([file('figma', true, { variables: 0 })])
  assert.equal(rosterSignature([file('figma', true, { variables: 12 })]), before, 'adding a variable must not reshuffle the list')
  assert.notEqual(rosterSignature([file('figjam', true)]), before)
  assert.notEqual(rosterSignature([file('figma', false)]), before)
})

test('the catalogue text is deterministic and small', () => {
  const a = catalogueText(buildCatalogue([file('figma')]))
  const b = catalogueText(buildCatalogue([file('figma')]))
  assert.equal(a, b)
  assert.match(a, /^Recipes \(task → calls\):/)
  assert.match(a, /\nOps by group/)
  assert.match(a, /variables: get, create\*/)
})

test('with several files an op is offered when any of them can run it', () => {
  const both = buildCatalogue([file('figjam', true), { ...file('buzz', true), handle: 'g' }])
  const names = both.visible.map((op) => op.name)
  assert.ok(names.includes('figjam.timer') && names.includes('buzz.content.set'))
  assert.deepEqual(both.editorTypes, ['figjam', 'buzz'])
})
