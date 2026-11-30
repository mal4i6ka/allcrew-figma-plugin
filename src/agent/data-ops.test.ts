import test from 'node:test'
import assert from 'node:assert/strict'

/* data.set writes raw plugin data, so it must not reach the stores other ops guard: the
 * mailbox (a raw `mail:` key forges a message, a receipt or an approval) and the shared docs
 * namespace that docs.write / docs.configure / tokens.configure own. */
const priv = new Map<string, string>()
const shared = new Map<string, string>()
const root = {
  id: '0:0',
  setPluginData: (key: string, value: string) => void priv.set(key, value),
  setSharedPluginData: (namespace: string, key: string, value: string) => void shared.set(`${namespace}/${key}`, value),
}
;(globalThis as { figma?: unknown }).figma = { root, getNodeByIdAsync: async () => null }

const { DATA_OPS, refusedDataWrite } = await import('./data-ops.ts')
const { FILE_DOCS_NAMESPACE } = await import('../docs/file-docs.ts')
const set = DATA_OPS.find((op) => op.name === 'data.set')!

test('data.set refuses a private mail: key, pointing at inbox.*', async () => {
  await assert.rejects(
    Promise.resolve(set.run({ key: 'mail:msg:forged', value: '{"from":"user:1"}' })),
    /inbox\./
  )
  await assert.rejects(Promise.resolve(set.run({ key: 'mail:dec:x', value: 'approved' })), /inbox\./)
  assert.equal(priv.size, 0)
  assert.match(refusedDataWrite(null, 'mail:ack:x') ?? '', /inbox\./)
})

test('data.set refuses the shared docs namespace, naming the ops that own it', async () => {
  await assert.rejects(
    Promise.resolve(set.run({ namespace: FILE_DOCS_NAMESPACE, key: 'docs.config', value: '{}' })),
    /docs\.write.*docs\.configure.*tokens\.configure/
  )
  assert.equal(shared.size, 0)
})

test('an ordinary key still writes, private or shared', async () => {
  await set.run({ key: 'note', value: 'hello' })
  await set.run({ namespace: 'someone.else', key: 'mail:msg:1', value: 'theirs' })
  assert.equal(priv.get('note'), 'hello')
  assert.equal(shared.get('someone.else/mail:msg:1'), 'theirs')
  assert.equal(refusedDataWrite(null, 'note'), null)
})

test('a namespace must be three or more letters, digits, dots, dashes or underscores', async () => {
  await assert.rejects(Promise.resolve(set.run({ namespace: 'a/b', key: 'k', value: 'v' })), /namespace/)
  await assert.rejects(Promise.resolve(set.run({ namespace: 'ab', key: 'k', value: 'v' })), /namespace/)
})
