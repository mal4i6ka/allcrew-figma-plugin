import test from 'node:test'
import assert from 'node:assert/strict'
import { anchorTarget, docNames, linkedDoc, registerHeading } from './docs.ts'
import { parseMarkdown } from './markdown.ts'

test('the documents are the Markdown at the package root, the plugin’s own first', () => {
  const files = {
    'README.md': '# r',
    'tokens.css': ':root{}',
    'ICONS.md': '# i',
    'COMPONENTS.md': '# c',
    'DESIGN.md': '# d',
    'docs/guide.md': '# nested — not a package document',
    'previews/button.png': new Uint8Array(1),
    'AGENTS.md': '# a',
  }
  assert.deepEqual(docNames(files), ['DESIGN.md', 'COMPONENTS.md', 'ICONS.md', 'AGENTS.md', 'README.md'])
})

test('a link to another document is recognised with or without its anchor', () => {
  const names = ['DESIGN.md', 'COMPONENTS.md']
  assert.deepEqual(linkedDoc('COMPONENTS.md', names), { name: 'COMPONENTS.md', anchor: '' })
  assert.deepEqual(linkedDoc('./components.md#button', names), { name: 'COMPONENTS.md', anchor: 'button' })
  assert.equal(linkedDoc('ICONS.md', names), null)
  assert.equal(linkedDoc('https://x.dev/DESIGN.md', names), null)
  assert.equal(linkedDoc('tokens.css', names), null)
})

test('a heading with a slash answers to GitHub’s anchor and to the one COMPONENTS.md writes', () => {
  // COMPONENTS.md links `#ai-startups-phone-screen`; GitHub's slug keeps both dashes around the
  // dropped slash. Either must land on the heading.
  const [heading] = parseMarkdown('# AI startups / Phone screen')
  assert.equal(heading.kind, 'heading')
  if (heading.kind !== 'heading') return
  assert.deepEqual(heading.slugs, ['ai-startups--phone-screen', 'ai-startups-phone-screen'])
  const anchors = new Map<string, string>()
  registerHeading(anchors, heading.slugs, '1:23')
  assert.equal(anchorTarget(anchors, 'ai-startups-phone-screen'), '1:23')
  assert.equal(anchorTarget(anchors, 'ai-startups--phone-screen'), '1:23')
  assert.equal(anchorTarget(anchors, 'nothing-here'), undefined)
  const doc = linkedDoc('COMPONENTS.md#ai-startups-phone-screen', ['COMPONENTS.md'])
  assert.equal(doc && anchorTarget(anchors, doc.anchor), '1:23')

  // The first heading keeps a slug, as on GitHub: a later one that collapses to the same form
  // does not take it over.
  const [later] = parseMarkdown('# AI startups - Phone screen')
  if (later.kind === 'heading') registerHeading(anchors, later.slugs, '9:99')
  assert.equal(anchorTarget(anchors, 'ai-startups-phone-screen'), '1:23')
})
