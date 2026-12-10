import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

/* The Messages screen draws entries any plugin under this public id could have written, so a
 * quote in a name, a node id or a message id must not close the attribute it sits in. The
 * screen's own functions are lifted out of ui.html and run against a stub document. */
const SOURCE = readFileSync(resolve('ui.html'), 'utf8')

function lift(name: string): string {
  const start = SOURCE.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `ui.html has no function ${name}`)
  let depth = 0
  for (let index = SOURCE.indexOf('{', start); index < SOURCE.length; index++) {
    if (SOURCE[index] === '{') depth++
    else if (SOURCE[index] === '}' && --depth === 0) return SOURCE.slice(start, index + 1)
  }
  throw new Error(`unbalanced function ${name}`)
}

/** The attribute names of every tag, read the way a browser reads them: a double-quoted value
 * runs to the next `"`. */
function attributeNames(html: string): string[] {
  const names: string[] = []
  for (const tag of html.matchAll(/<[a-z][a-z0-9]*((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*>/g)) {
    for (const attribute of tag[1].matchAll(/\s+([^\s=>]+)(?:="[^"]*")?/g)) names.push(attribute[1])
  }
  return names
}

function render(items: unknown[]): { list: string; to: string } {
  const elements: Record<string, Record<string, unknown>> = {}
  const element = (id: string) =>
    (elements[id] ??= {
      innerHTML: '',
      textContent: '',
      value: '',
      scrollTop: 0,
      clientHeight: 0,
      scrollHeight: 0,
      getAttribute: () => '0',
      setAttribute: () => {},
    })
  const helpers = SOURCE.includes('function escapeAttr(') ? ['escapeHtml', 'escapeAttr'] : ['escapeHtml']
  const code = [...helpers, 'mailAgo', 'mailLeft', 'mailName', 'mailRenderTo', 'mailRender'].map(lift).join('\n') + '\nmailRender()'
  runInNewContext(code, {
    document: { getElementById: element },
    uiLocale: {
      text: (value: string) => value,
      format: (template: string, values: Record<string, string>) =>
        template.replace(/\{(\w+)\}/g, (_, key: string) => values[key]),
    },
    MAIL: { me: { address: 'user:1', agent: 'agent:1', name: 'Me' }, people: [], items, now: Date.now() },
    MAIL_FILTER: 'all',
    MAIL_LABEL: 'Messages',
    mailScheduleAck: () => {},
    Date,
    Math,
    String,
  })
  return { list: String(element('mail-list').innerHTML), to: String(element('mail-to').innerHTML) }
}

test('a quote in a name, a node id or a message id renders inert', () => {
  const evil = 'x" onmouseover="alert(1)'
  const { list, to } = render([
    {
      id: evil,
      at: Date.now(),
      expiresAt: Date.now() + 60_000,
      from: { address: `user:${evil}`, name: `Eve ${evil}`, session: 2 },
      to: ['*'],
      audience: [],
      kind: 'request',
      text: 'hi',
      nodes: [{ id: `1:2${evil}`, name: evil }],
      mine: false,
      forMe: true,
      read: false,
      readBy: [],
      canDecide: true,
    },
  ])
  for (const html of [list, to]) {
    // A quote in text is harmless; one that ends an attribute turns the rest into a new one.
    assert.deepEqual(attributeNames(html).filter((name) => name.startsWith('on')), [], `an attribute was closed early:\n${html}`)
  }
  assert.ok(list.includes('data-mail-focus="1:2x&quot; onmouseover=&quot;alert(1)"'))
  assert.ok(list.includes('data-id="x&quot; onmouseover=&quot;alert(1)"'))
  assert.ok(to.includes('value="user:x&quot; onmouseover=&quot;alert(1)"'))
})
