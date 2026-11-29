/*
 * The per-answer budget: a big answer comes back cut where it is biggest, says exactly what was
 * cut, and the rest is readable by path and offset.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { continuation, createStore, fitToBudget, formatPath, jsonBytes, parsePath } from './budget.mjs'

const palette = (n) => Array.from({ length: n }, (_, i) => ({ name: `color/${i}`, values: { Light: '#ffffff', Dark: '#000000' } }))

test('an answer within budget is returned untouched', () => {
  const answer = { result: { variables: palette(3) } }
  const fitted = fitToBudget(answer, 10_000)
  assert.equal(fitted.value, answer)
  assert.deepEqual(fitted.cuts, [])
})

test('an answer over budget fits, and every cut names its path and where to resume', () => {
  const answer = { op: 'variables.get', result: { variables: palette(500), code: 'x'.repeat(30_000) } }
  const fitted = fitToBudget(answer, 8_000)

  assert.ok(jsonBytes(fitted.value) <= 8_000, `still ${jsonBytes(fitted.value)} bytes`)
  const list = fitted.cuts.find((cut) => cut.path === 'result.variables')
  const text = fitted.cuts.find((cut) => cut.path === 'result.code')
  assert.ok(list && text, 'both big parts were cut')
  assert.equal(list.total, 500)
  assert.equal(list.nextOffset, list.kept)
  assert.equal(fitted.value.result.variables.length, list.kept)
  assert.ok(list.kept > 0, 'the cut is shared — the list is not emptied to keep the text whole')
  assert.equal(text.nextByteOffset, fitted.value.result.code.length)
  assert.equal(answer.result.variables.length, 500, 'the input is not mutated')
})

test('a continuation pages the rest of a cut array until last', () => {
  const answer = { result: { variables: palette(300) } }
  const fitted = fitToBudget(answer, 4_000)
  let offset = fitted.cuts[0].nextOffset
  const seen = [...fitted.value.result.variables]
  for (let guard = 0; guard < 100 && offset !== undefined; guard++) {
    const page = continuation(answer, 'result.variables', { offset, maxBytes: 4_000 })
    assert.ok(jsonBytes(page) <= 4_500)
    seen.push(...page.items)
    offset = page.nextOffset
    if (page.last) break
  }
  assert.deepEqual(
    seen.map((v) => v.name),
    answer.result.variables.map((v) => v.name),
    'every item exactly once, in order'
  )
})

test('a continuation of cut text resumes at nextByteOffset', () => {
  const code = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n')
  const first = continuation({ code }, 'code', { byteOffset: 0, maxBytes: 3_000 })
  const second = continuation({ code }, 'code', { byteOffset: first.nextByteOffset, maxBytes: 3_000 })
  assert.equal(code.slice(0, first.text.length + second.text.length), first.text + second.text)
})

test('paths round-trip', () => {
  assert.equal(formatPath(['result', 'ir', 'children', 3, 'children']), 'result.ir.children[3].children')
  assert.deepEqual(parsePath('result.ir.children[3].children'), ['result', 'ir', 'children', 3, 'children'])
})

test('nested cuts inside a continuation page report their real index', () => {
  const tree = { items: Array.from({ length: 6 }, (_, i) => ({ id: i, kids: palette(200) })) }
  const page = continuation(tree, 'items', { offset: 4, maxBytes: 6_000 })
  for (const cut of page.truncated || []) assert.match(cut.path, /^items\[(4|5)\]/)
})

test('the store forgets after its TTL and keeps only the newest answers', () => {
  let clock = 0
  const store = createStore({ max: 2, ttlMs: 1000, now: () => clock })
  const a = store.put({ a: 1 })
  const b = store.put({ b: 1 })
  const c = store.put({ c: 1 })
  assert.equal(store.get(a), undefined, 'oldest evicted past max')
  assert.deepEqual(store.get(b), { b: 1 })
  clock = 5000
  assert.equal(store.get(c), undefined, 'expired')
})

test('a short list whose bulk is one item is cut inside that item, not by dropping it', () => {
  // A batch of two answers, one of them a whole palette: cutting `results` to one entry would
  // throw the palette away to save a few bytes of the other.
  const batch = { ok: true, batch: true, results: [{ ok: true, result: { name: 'File' } }, { ok: true, result: { variables: palette(300) } }] }
  const fitted = fitToBudget(batch, 6_000)
  assert.ok(jsonBytes(fitted.value) <= 6_000)
  assert.equal(fitted.value.results.length, 2, 'both answers kept')
  assert.equal(fitted.cuts[0].path, 'results[1].result.variables')
  assert.ok(fitted.cuts[0].kept > 0)
})
