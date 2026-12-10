import assert from 'node:assert/strict'
import test from 'node:test'
import { createNoticeLocale, nativeLocale, quickProblem } from './native-notices.ts'

test('automatic language is session-only; a manual choice survives a restart and wins over the browser', async () => {
  const values = new Map<string, unknown>()
  const storage = {
    getAsync: async (key: string) => values.get(key),
    setAsync: async (key: string, value: unknown) => { values.set(key, value) },
  }
  const first = createNoticeLocale()
  assert.equal(await first.read(storage, 'ru'), null)
  assert.equal(first.russian, true)
  const headless = createNoticeLocale()
  assert.equal(await headless.read(storage), null)
  assert.equal(headless.russian, false)
  await first.select(storage, 'en')
  const restarted = createNoticeLocale()
  assert.equal(await restarted.read(storage, 'ru'), 'en')
  assert.equal(restarted.russian, false)
})

test('a slow startup read cannot revert a user selection', async () => {
  const locale = createNoticeLocale()
  const storage = { getAsync: async () => 'en', setAsync: async () => {} }
  const startup = locale.read(storage)
  await locale.select(storage, 'ru')
  assert.equal(await startup, 'ru')
  assert.equal(locale.russian, true)
})

test('a native quick-action diagnostic localizes its wrapper and leaves parser data verbatim', async () => {
  const storage = { getAsync: async () => 'ru', setAsync: async () => {} }
  const payload = 'Unexpected "Updated · ${count} · not JSON: нет"'
  await nativeLocale.read(storage, 'en')
  assert.equal(quickProblem(`not JSON: ${payload}`), `Некорректный JSON: ${payload}`)
  await nativeLocale.select(storage, 'en')
  assert.equal(quickProblem(`not JSON: ${payload}`), `not JSON: ${payload}`)
})
