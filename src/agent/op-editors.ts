/**
 * Which editor each op is valid in — the hard filter the MCP front's compact catalogue applies,
 * so an agent in FigJam is not handed Buzz's field writes and an agent in Dev Mode is not handed
 * a write at all.
 *
 * An op missing from this table is valid everywhere: that is the default because a wrong entry
 * here hides a capability that works, and hiding is the expensive mistake. Every entry is one
 * the Plugin API itself refuses outside the listed editors (see `EDITOR_FEATURES` in
 * `src/canvas/board.ts`, read from the typings' "only available in" notes), never a guess about
 * what a designer would want there. Filtered ops stay reachable — `allcrew_channel_describe`
 * finds them, `allcrew_channel_call` runs them, and the op itself answers with the refusal.
 *
 * Dev Mode is a rule, not a table: it is read-only for plugins, so the catalogue leaves out every
 * mutating op there unless its entry here names `dev` explicitly.
 */

import type { EditorType } from '../canvas/board.ts'

const FIGJAM: readonly EditorType[] = ['figjam']
const BUZZ: readonly EditorType[] = ['buzz']
const CANVAS: readonly EditorType[] = ['slides', 'buzz']
/** Component and style authoring: `components.create` / `styles.create` are Design-only, and so
 * is everything that edits a main component or a local style in place. */
const DESIGN: readonly EditorType[] = ['figma']
/** Shows a toast, opens a link, closes the panel — UI, not the document, so Dev Mode keeps them. */
const ANYWHERE_UI: readonly EditorType[] = ['figma', 'figjam', 'dev', 'slides', 'buzz']

export const OP_EDITORS: Readonly<Record<string, readonly EditorType[]>> = {
  'figjam.board': FIGJAM,
  'figjam.timer': FIGJAM,
  'figjam.colors': FIGJAM,
  'canvas.grid': CANVAS,
  'canvas.arrange': CANVAS,
  'buzz.content': BUZZ,
  'buzz.content.set': BUZZ,
  'buzz.resize': BUZZ,
  'component.restore': DESIGN,
  'component.describe': DESIGN,
  'style.bind': DESIGN,
  'style.remove': DESIGN,
  'plugin.notify': ANYWHERE_UI,
  'plugin.openUrl': ANYWHERE_UI,
  'plugin.close': ANYWHERE_UI,
  // A doorway: it decides read or write per call, so Dev Mode keeps it for the panel's reads.
  'plugin.call': ANYWHERE_UI,
}

export function editorsOf(name: string): readonly EditorType[] | undefined {
  return OP_EDITORS[name]
}
