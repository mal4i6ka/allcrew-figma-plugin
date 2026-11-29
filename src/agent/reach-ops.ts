/**
 * Agent listener — the rest of the Plugin API: nodes from a JSX tree, the widgets on a page, and
 * the plugin's own reach beyond the document — a toast for the designer, a link opened in their
 * browser, the plugin closing itself.
 */

import { recordEvent } from './events.ts'
import type { OpDef } from './protocol.ts'

import { JSX_ELEMENTS, normaliseJsx } from './jsx-normalise.ts'
import { WRITE_OPS } from './write-ops.ts'

export { JSX_ELEMENTS }

type JsxRuntime = { h: (...args: unknown[]) => unknown } & Record<string, unknown>

/**
 * A widget-style JSX tree from plain JSON, built with the runtime's own `h` — a plugin has no
 * compiler here, and an agent has no JSX, so the elements are named instead of written. Every
 * problem names where in the tree it is.
 */
export function jsxFromJson(raw: unknown, widget: JsxRuntime, where = 'tree'): unknown {
  if (typeof raw === 'string') return raw
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${where} must be { type, props?, children? } or text`)
  const element = raw as { type?: unknown; props?: unknown; children?: unknown }
  if (typeof element.type !== 'string' || !(JSX_ELEMENTS as readonly string[]).includes(element.type)) {
    throw new Error(`${where}.type must be one of: ${JSX_ELEMENTS.join(', ')}`)
  }
  const component = widget[element.type]
  if (!component) throw new Error(`${where}: this Figma's JSX runtime has no ${element.type}`)
  if (element.props !== undefined && (typeof element.props !== 'object' || element.props === null || Array.isArray(element.props))) {
    throw new Error(`${where}.props must be an object`)
  }
  const children = element.children === undefined ? [] : Array.isArray(element.children) ? element.children : [element.children]
  return widget.h(component, element.props ?? null, ...children.map((child, index) => jsxFromJson(child, widget, `${where}.children[${index}]`)))
}

const brief = (node: BaseNode) => ({ id: node.id, name: node.name, type: node.type })

/** The created tree as ids, names and types, three levels down — what the next call needs, so
 * nobody re-reads the node to find a child. */
function outline(node: BaseNode, depth = 3): Record<string, unknown> {
  const kids = depth > 0 && 'children' in node ? (node as ChildrenMixin).children : []
  return { ...brief(node), ...(kids.length ? { children: kids.map((child) => outline(child, depth - 1)) } : {}) }
}

/* What node.fromJsx built this session, by parent and root name. A model that doubts its first
 * build (a binding refused, an answer it did not trust) sends the same tree again; measured, Haiku
 * and qwen both did, and the file was left with two or three copies of one card. The second build
 * of a name under the same parent now REPLACES the first — only a node this op made, never one
 * the designer drew. */
const BUILT = new Map<string, string>()
const builtKey = (parentId: string, name: string) => `${parentId}\u0000${name}`

export const REACH_OPS: readonly OpDef[] = [
  {
    name: 'node.fromJsx',
    summary: 'Build nodes from a widget-style JSX tree given as JSON — and bind the variables it names, in one call.',
    agent:
      'The way to create layers: { type: "AutoLayout", props: { direction: "vertical", padding: 16, spacing: 8, ' +
      'fill: { variable: "bg/surface" }, cornerRadius: 12 }, children: [{ type: "Text", props: { fill: "var:text/primary" }, ' +
      'children: ["Hi"] }] }. Props are the widget API\'s; a variable named on fill, stroke, cornerRadius, spacing, padding, ' +
      'opacity, width or height is bound in the same call — no node.bind afterwards, and the answer lists each binding as ' +
      'before → after. Forgiving of the usual slips, each reported in `fixes`: types in any case (FRAME, auto-layout), text ' +
      'straight inside a frame (wrapped in Text), node-vocabulary layout ({ layout: { mode, itemSpacing, padding } }, ' +
      'layoutMode, itemSpacing, paddingLeft…, fills, borderRadius). `nodes` in the answer is the created tree\'s ids.',
    mutates: true,
    params: {
      tree: {
        type: 'json',
        required: true,
        description:
          `{ type, props?, children? } — type one of ${JSX_ELEMENTS.join(', ')}; text inside Text. A prop value ` +
          '{ variable: "<name>" } or "var:<name>" binds that variable.',
      },
      parentId: {
        type: 'string',
        description:
          'The frame or page the result goes into — pass it. Omitted, the layers land on the page the designer has open, whatever that is.',
      },
    },
    async run(params) {
      const widget = (figma as unknown as { widget?: JsxRuntime }).widget
      if (!widget?.h) throw new Error('this Figma offers no JSX runtime to plugins')
      const normalised = normaliseJsx(params.tree)
      const element = jsxFromJson(normalised.tree, widget)
      let parent: (BaseNode & ChildrenMixin) | null = null
      if (typeof params.parentId === 'string' && params.parentId !== '') {
        const found = await figma.getNodeByIdAsync(params.parentId)
        if (!found || !('appendChild' in found)) throw new Error(`${params.parentId} cannot hold children`)
        parent = found as BaseNode & ChildrenMixin
      }
      const node = await figma.createNodeFromJSXAsync(element)
      if (parent) parent.appendChild(node)

      // The same card built again: the new one takes the old one's place, the old one goes.
      let replaced: string | undefined
      const home = node.parent
      if (home) {
        const key = builtKey(home.id, node.name)
        const earlier = BUILT.get(key)
        if (earlier && earlier !== node.id) {
          const old = await figma.getNodeByIdAsync(earlier)
          if (old && !old.removed && old.parent?.id === home.id && old.name === node.name && 'children' in home) {
            const at = (home as ChildrenMixin).children.indexOf(old as SceneNode)
            if ('x' in old && 'x' in node) {
              ;(node as SceneNode & LayoutMixin).x = (old as SceneNode & LayoutMixin).x
              ;(node as SceneNode & LayoutMixin).y = (old as SceneNode & LayoutMixin).y
            }
            if (at >= 0) (home as ChildrenMixin).insertChild(at, node as SceneNode)
            old.remove()
            replaced = earlier
          }
        }
        BUILT.set(key, node.id)
      }

      // The variables the tree named, bound on the nodes they were named on — through node.bind
      // itself, so the rules (types, scopes, main-component redirects) and the report are the same.
      let bound: Record<string, unknown> | undefined
      if (normalised.bindings.length > 0) {
        const rows: Array<Record<string, unknown>> = []
        const missing: string[] = []
        for (const binding of normalised.bindings) {
          let at: BaseNode | undefined = node
          for (const index of binding.path) at = at && 'children' in at ? (at as ChildrenMixin).children[index] : undefined
          if (at) rows.push({ node: at.id, field: binding.field, variable: binding.variable })
          else missing.push(`${binding.where}: no node at that place in the built tree`)
        }
        const bind = WRITE_OPS.find((op) => op.name === 'node.bind')!
        const report = rows.length ? ((await bind.run({ bindings: rows, dryRun: false })) as Record<string, unknown>) : { bound: 0, failed: 0, changes: [] }
        bound = {
          bound: report.bound,
          failed: Number(report.failed ?? 0) + missing.length,
          changes: [...((report.changes as string[]) ?? []), ...missing],
        }
      }
      figma.commitUndo()
      // Where it landed, always said: a tree with no parentId goes to whatever page the designer
      // has open, and a model that never reads this builds the right card on the wrong page.
      let page: BaseNode | null = node.parent
      while (page && page.type !== 'PAGE') page = page.parent
      const placed = page ? `placed on page "${page.name}" (${page.id})` : 'placed off any page'
      const warnings = [
        ...(replaced ? [`replaced ${replaced}, the "${node.name}" an earlier node.fromJsx call built here — one card, not two; next time fix layers in place (node.bind, node.set)`] : []),
        ...(parent ? [] : ["no parentId: placed on the designer's current page; pass parentId to place it elsewhere"]),
        ...(bound && Number(bound.failed) > 0 ? ['some variables did not bind — the layers exist; fix those with node.bind, do not rebuild'] : []),
      ]
      return {
        created: brief(node),
        placed,
        ...(replaced ? { replaced } : {}),
        parent: node.parent ? brief(node.parent) : null,
        nodes: outline(node),
        ...(bound ? { bindings: bound } : {}),
        ...(warnings.length ? { warning: warnings.join('; ') } : {}),
        ...(normalised.fixes.length ? { fixes: normalised.fixes } : {}),
      }
    },
  },

  {
    name: 'widgets.find',
    summary: 'The widgets on a page — every one, or the instances of one widget by its id.',
    agent:
      'Which widget a node is, and where — not what it holds: a widget\'s synced state belongs to its own code, and ' +
      'Figma lets nothing else write it. node.get on a widget reads its state.',
    mutates: false,
    params: {
      widgetId: { type: 'string', description: 'Keep only instances of this widget (findWidgetNodesByWidgetId).' },
      pageId: { type: 'string', description: 'Search this page instead of the open one.' },
    },
    async run(params) {
      const page = typeof params.pageId === 'string' && params.pageId !== '' ? await figma.getNodeByIdAsync(params.pageId) : figma.currentPage
      if (!page || page.type !== 'PAGE') throw new Error(`no page with id ${String(params.pageId)}`)
      await page.loadAsync()
      const found =
        typeof params.widgetId === 'string' && params.widgetId !== ''
          ? page.findWidgetNodesByWidgetId(params.widgetId)
          : (page.findAllWithCriteria({ types: ['WIDGET'] }) as WidgetNode[])
      return { page: { id: page.id, name: page.name }, widgets: found.map((one) => ({ id: one.id, name: one.name, widgetId: one.widgetId })) }
    },
  },

  {
    name: 'plugin.notify',
    summary: 'Show the designer a toast — a message, optionally an error, with one button.',
    agent:
      'For telling the person at the screen something now. When the toast goes away (and why) or its button is ' +
      'pressed, events.read reports NOTIFY_DEQUEUE / NOTIFY_ACTION with the id this answers — how an agent asks ' +
      '"ready?" and waits for a click.',
    mutates: true,
    params: {
      message: { type: 'string', required: true, description: 'What to say.' },
      error: { type: 'boolean', description: 'Show it as an error.' },
      timeout: { type: 'number', min: 0, description: 'Seconds on screen; omitted, Figma\'s own default.' },
      button: { type: 'string', description: 'The label of one button the designer can press.' },
    },
    async run(params) {
      const message = String(params.message ?? '')
      if (message.trim() === '') throw new Error('message must be text')
      const id = `notify-${Date.now().toString(36)}`
      const button = typeof params.button === 'string' && params.button !== '' ? params.button : null
      figma.notify(message, {
        ...(params.error === true ? { error: true } : {}),
        ...(typeof params.timeout === 'number' ? { timeout: params.timeout * 1000 } : {}),
        ...(button ? { button: { text: button, action: () => recordEvent({ kind: 'NOTIFY_ACTION', id, data: { button } }) } } : {}),
        onDequeue: (reason) => recordEvent({ kind: 'NOTIFY_DEQUEUE', id, data: { reason } }),
      })
      return { id }
    },
  },

  {
    name: 'plugin.openUrl',
    summary: 'Open a link in the designer\'s browser — Figma\'s openExternal.',
    agent: 'The designer sees a browser tab appear; use it for something they asked to see, not to navigate on their behalf.',
    mutates: true,
    params: { url: { type: 'string', required: true, description: 'An http(s) address.' } },
    async run(params) {
      const url = String(params.url ?? '')
      if (!/^https?:\/\//i.test(url)) throw new Error('url must be an http(s) address')
      figma.openExternal(url)
      return { opened: url }
    },
  },

  {
    name: 'plugin.close',
    summary: 'Close this plugin — the panel goes, and with it this channel.',
    agent:
      'Nothing answers after this until the designer runs the plugin again, so it is the last call of a session. ' +
      '`message` leaves a last toast.',
    mutates: true,
    params: { message: { type: 'string', description: 'A last toast for the designer.' } },
    async run(params) {
      const message = typeof params.message === 'string' && params.message !== '' ? params.message : undefined
      // A moment's grace, so this answer reaches the channel before the sandbox is gone.
      setTimeout(() => figma.closePlugin(message), 300)
      return { closing: true }
    },
  },
]
