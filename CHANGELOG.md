# Changelog

All notable changes to AllCrew Figma Workspace are documented here.

## Unreleased

## 1.22.0 — 2026-12-13

- Use `guide.get` with `system.assemble` to plan reusable components. The guide covers content properties, slots, shared theme tokens and checking that a local override does not change the main component.
- The bundled design and reverse-sync skills explain how to document component behavior and reconcile design changes with code without overwriting local edits.
- `COMPONENTS.md` recognizes Russian behavior descriptions as implementation rules while keeping search keywords separate.

## 1.21.0 — 2026-12-13

- DOM capture now retains linear and radial gradients and CSS box shadows. Compatible grids become editable Grid or wrapping Auto Layout. Opt in to matching components and inspect proposed instances before applying.

- Import a measured browser subtree as editable Design layers with `node.importDom`. Reuse layer IDs by name within a batch and request a PNG preview with `returnScreenshot`.
- Agent-led installation now includes design and reverse-sync skills in source and release archives.

- In Figma Buzz, moving the plugin between the sidebar and a modal no longer leaves the screen picker stuck. The reopened panel restores the file’s listener permissions and installed module list.

## 1.20.0 — 2026-12-10

- The plugin panel offers Russian and English. The choice is personal; switching languages does not rename layers or change exported files.

## 1.19.0 — 2026-12-04

- **`video.place` — an mp4 on the canvas as a real video fill.** On an existing layer (its
  topmost image or video fill is swapped, scale mode and opacity kept) or on a new frame sized
  to the video. The agent passes `path`: the bridge reads the file, refuses anything that is not
  an MP4 / MOV / WebM by its bytes or is over Figma's 100 MB, and reads an MP4's width × height
  and length from its header — the plugin cannot, a Figma Video carries only its hash. `bytes`
  (base64) for small clips, `hash` to reuse one. A write, behind *Allow changes*; a free-plan
  file gets "this file's plan does not allow video" instead of Figma's bare refusal. Figma's own
  MCP refuses `createVideoAsync`, so this is the route. Restart the bridge after updating — an
  old bridge forwards `path` unread and the plugin says so.

## 1.18.3 — 2026-11-30

### Fixed

- **Agents no longer get the saved secrets back from `SCAN_TOKENS`.** Its reply carried the panel's saved options, the bridge's shared key (`agent.secret`) and `delivery.secret` included, so any agent going through `plugin.call` read both. The reply now blanks them, and `plugin.call` redacts every field named `secret` in the replies it returns: `(hidden)` when set, empty when not. The panel's own copy is unchanged.
- **`data.set` can no longer forge mail or overwrite the file's docs settings.** A raw write of a `mail:` key into this plugin's private store could forge a message, a receipt or an approval, and the shared docs namespace that `docs.write`, `docs.configure` and `tokens.configure` own was writable raw. Both are refused, naming the ops to use instead; other keys write as before.
- **Mailbox entries are no longer trusted as stored.** The plugin id is public, so anyone can write into the mailbox's plugin data. Messages, receipts and decisions are now read strictly (message and node ids, `user:` / `agent:` / `*` addresses, `approved` / `declined`, times and names), and a malformed entry is dropped and pruned. The Messages screen also escapes attribute values, `"` included, so a quote in a stored name or id can't add an attribute.
- **Index links to a heading with a slash land on it in docs on the canvas.** COMPONENTS.md links `#ai-startups-phone-screen` for "AI startups / Phone screen", but the reader only knew GitHub's `ai-startups--phone-screen`, so those links went nowhere. Each heading now answers to both anchors, and a link resolves against either. The answer counts the links: `links.attached`, `links.nowhere` (with the first few hrefs) and `links.refused` (with Figma's reason).

## 1.18.2 — 2026-11-30

### Fixed

- **`variables.get` no longer hangs or fails on an alias into a library it cannot reach.** The lookups the caller did not ask for (alias names, the compact default's colours, the implicit resolution of `format: "tokens"`) wait at most 2.5 s, the first timeout skips the rest, and the answer says how many with `unreached` and `unreachedNote`. Those aliases stay `{ ref }`. With Figma offline the read answers from the local snapshot. An explicit `resolve: true` still waits and still throws.
- **MP4, WEBM and GIF export a frame that sits inside a section.** `NODE_EXPORT` refused it as nested, then told the caller to export that same frame. Sections no longer count as nesting; a frame inside another frame is still refused.

## 1.18.1 — 2026-11-29

### Documentation

- **The README benchmark compares the traditional ways with AllCrew in one table:** Traditional MCP (one tool per operation), Figma MCP remote and Figma MCP local against AllCrew, for Sonnet, Haiku and a local 9B model. Each cell is quality · tokens, and the README says what the score means: the share of checks passed, where 1.00 is every answer right.
- **The README notes that both Figma MCP servers need a paid plan.** The remote one stops at its call limit on a Starter team, and the local one needs a seat with Dev Mode. AllCrew works on any plan.
- **`docs/vs-figma-mcp.md` is removed.** The measured comparison in the README replaces the feature-by-feature one.

### Added

- **The token and quality benchmark is in the repository** (`bench/`): four tasks graded against the live file, for Claude through `claude -p`, local models through Ollama, and Figma's MCP server, remote (`@figma`) or in the desktop app (`@figma-desktop`). `--file-key` names the file when the bridge can't tell its key from the title.

## 1.18.0 — 2026-11-29

### Documentation

- **A shorter README.** It opens with how the MCP server differs from a traditional one and the benchmark table. The full reference moved to `docs/guide.md`, and the editor-by-editor comparison with Figma's MCP server to `docs/vs-figma-mcp.md`.

### Added

- **`node.fromJsx` binds variables in the same call.** A prop value `{ variable: "bg/surface" }` or `"var:bg/surface"` on fill, stroke, cornerRadius, spacing, padding, opacity, width or height is bound once the layers exist, through node.bind's own rules. The answer lists each binding as `before → after`, plus the ids of the created tree (`nodes`), so nothing needs to be re-read. In the benchmark, Haiku re-read a bound card, decided the binding hadn't worked, and rebuilt the card twice.
- **`variables.get { format: "tokens" }`.** Returns name → value per collection and mode with every alias followed, plus the same values as CSS custom properties in `css` (`:root` for the default mode, `[data-mode="…"]` for the others). A model copies them instead of retyping 38 values.
- **`node.bind` lists its `changes`**: one line per write, `Card (1:2) fill: #FFFFFF → bg/surface`.

### Changed

- **`node.fromJsx` accepts the usual slips and lists each one in `fixes`:**
  - Element types in any case or spelling (`FRAME`, `auto-layout`, `rect`).
  - Text placed directly in a frame (wrapped in Text), and a Text given as `props.text`.
  - Layout written in node terms: `layout: { mode, itemSpacing, padding }`, `layoutMode`, `itemSpacing`, `paddingLeft…`, `fills`, `borderRadius`. A Frame given a layout becomes an AutoLayout.
- **Cut answers and op paging have different names.** A cut answer now carries `truncated.moreId` (`more-…`) for `allcrew_channel_more` and `POST /more`; `cursor` is still accepted there. `variables.get` no longer says `truncated`; its `next` says either "call variables.get again with params.cursor: N — not allcrew_channel_more" or "nothing — 38 of 38 variables, the whole answer". Given a numeric op cursor, `allcrew_channel_more` says where that cursor goes instead.
- **`mcp.mjs` reads near-miss names.** `node.delete` is read as `node.remove`, `nodeId`/`node`/`id` as the id param the op declares (a single id is wrapped for `nodes`), and node.bind rows' `nodeId` as `node`. The answer says what was read (`aliased`).
- **`target` and `fileKey` written inside `params` are moved beside them**, in `allcrew_channel_call`, each batch call and typed tools, and the answer says so (`aliased: params.target → target`). In the benchmark, qwen put `"target":"agentic-dev"` inside params, got "unknown parameter target" and sent the same call ten times.
- **`node.fromJsx` params that are the tree itself** (`{type, props, children}` with no `tree` around them) are read as `tree`.
- **`design.ir` `detail: "full"`** (and `all`, `complete`) is read as `"tree"`, and `detail: "flat"` as `format: "flat"`. Sonnet's first header call sent `detail: "full"` in all three runs.
- **`node.fromJsx` says where it put the layers**: `placed: 'placed on page "Bench scratch" (0:1)'`. Without `parentId` it adds a warning: the layers went to the designer's current page. The create recipe now names `parentId` first. qwen built a correct card, but on the designer's working page instead of the scratch page.

### Fixed

- **A `parentId` stuck inside a repaired tree is moved back to the call.** qwen's typed `node_fromJsx` closed the tree string early and wrote `, "parentId": "785:5812"` after it; the repair kept it in the tree, and the card went to the designer's current page.
- **`Collection:name` variable names are rewritten to `Collection/name` in `mcp.mjs`** (node.fromJsx trees and node.bind rows), so plugins built before the plugin-side fix bind them too.
- **`node.fromJsx` built again replaces its own earlier copy.** A second build of the same root name under the same parent, in the same plugin session, takes the first one's place (position and order) and removes it; the answer says `replaced` with a warning. Only a node this op built is replaced, never one the designer drew. In after5, qwen's local-profile run built the card twice after an ambiguous `bg/surface` binding was refused, and the grader read the first, unbound copy.
- **`node.fromJsx` reads `sizing: { width, height }` and size words** — `hug`/`auto` → `hug-contents`, `fill`/`100%` → `fill-parent`, `"320px"` → 320.

- **Broken JSON in a params string is repaired when it can be.** This covers a closer that ends the object while keys follow (qwen's `…}}, "fill":"x"}`), a closer of the wrong kind, trailing commas, raw newlines in strings, and brackets left unclosed. The answer lists each repair (`repaired`). When the JSON can't be repaired, the error names the position and quotes the text there, e.g. ``"params" … is not valid JSON: `A` cannot start a value — text needs "quotes" at char 17: {"tree":{"type": AutoLayout}}``.
- **A call to the default file while its plugin reconnects** no longer fails with "no connected file matches — connected: <another file> (not retryable)". If `ALLCREW_CHANNEL_AGENT_FILE` was connected in the last five minutes, the call waits up to 8 s (`ALLCREW_CHANNEL_DEFAULT_WAIT_MS`) for it to return and then runs. If it stays away, the answer is `default_target_offline`, retryable, and names no other file.
- **`component.api` on a plain component** no longer lists its child layers as `variants` and the first child as `defaultVariant`. It says `isVariantSet: false`. In the benchmark, qwen read a child layer as if it were the header component.

## 1.17.1 — 2026-11-29

### Fixed

- **Params sent as a JSON string now work.** Small local models (qwen3.5:9b through Ollama) send `params: "{\"tree\":{…}}"`, a JSON object quoted as a string. `mcp.mjs` used to answer "missing required parameter tree", and the model retried the same call until it ran out of turns. Now the string is parsed and the answer says it was (`coerced`). This covers `allcrew_channel_call`, each call in `allcrew_channel_batch` (and the `calls` list itself), and any `json` or `string[]` value of a typed tool. A string that does not parse fails with `param_type`: `"params" arrived as a string; pass a JSON object, not a JSON-encoded string.`

## 1.17.0 — 2026-11-29

### Added

- **Fewer tokens through the MCP server.** `mcp.mjs` now lists five tools instead of one per op: `allcrew_channel_call` carries a one-line-per-group catalogue of the ops, and `allcrew_channel_describe` returns an op's full schema when the agent is about to call it (by name, group or search). On a 138-op roster that is about 2k tokens of tool list instead of about 77k.
  - The catalogue lists only the ops valid in the file's editor (Design, Dev Mode, FigJam, Slides, Buzz). Dev Mode lists no plugin writes. With Allow changes off, the writes are replaced by one line saying so.
  - Ops about things the file does not hold yet (no variables, no styles) are moved to one line at the end, not removed.
  - Everything left out is still found by `allcrew_channel_describe` and still runs through `allcrew_channel_call`.
  - The list changes only when a file, its editor or a switch changes.
  - `--tools=full` (or `ALLCREW_MCP_TOOLS=full`) brings back one typed tool per op. `ALLCREW_MCP_GROUPS=design,variables` lists chosen groups as typed tools.
- **A size budget on every MCP answer.** Every tool takes `maxBytes` (default 48000). A longer answer is cut where it is biggest and marked `truncated`, with a cursor and the offset to resume from. `allcrew_channel_more` reads the rest.
- **The same budget on the bridge.** `POST /call` and `POST /calls` take `maxBytes` next to `op`. A longer answer is cut the same way and marked `truncated`; `POST /more` reads the rest. It is off unless a call asks for it, or `ALLCREW_CHANNEL_MAX_BYTES` sets a default, so scripts still get whole answers.
- **`design.ir` reads less.** `detail: "summary"` returns an outline of ids, names, types, sizes and text, so the agent can pick one node and read only that. `depth` and `fields` cut the tree. `format: "flat"` pages it by `offset`. `maxBytes` caps an inline answer.
- **`variables.get` reads less.** `modes` and `name` filter the variables. `cursor` with `maxBytes` pages them.
- **The MCP catalogue tells a model how, not only what.** It starts with recipes (task → calls, with a minimal example, e.g. creating layers with `node.fromJsx` and binding them with `node.bind`) and the param signatures of the 15 most common ops. A recipe for a write is left out while writes are off.
- **One retry is enough after a param error.** The error carries the op's schema; an unknown op names the nearest ones.
- **A default file stays the default.** With `ALLCREW_CHANNEL_AGENT_FILE` set, the MCP server names it in its instructions and in `allcrew_channel_status`, and refuses a write aimed at another open file. Reads of other files still work. `ALLCREW_MCP_ALLOW_OTHER_FILES=1` turns the guard off.
- **`ALLCREW_MCP_PROFILE=local`** lists eleven common ops as typed tools, for local and small models.
- The MCP `initialize` instructions start with a five-line playbook.

### Changed

- `design.ir` and `variables.get` answer in a compact form by default. Empty and default values are left out, and bound values give the token name without the literal. Variables are grouped by collection, keyed by mode name, with colours as hex and aliases as `{ ref: name }`. `verbose: true` (design.ir) and `format: "full"` (variables.get) return the old shape.
- MCP answers are sent as compact JSON, without indentation.
- `node.build` fails when it made nothing, saying what was wrong and that layers are created with `node.fromJsx`. Through MCP, a batch with a failed or empty call is marked as an error.
- Compact `variables.get` resolves colour aliases by default (`{ ref, value: "#RRGGBB" }`) and says `complete: true` when nothing is left.
- The plugin handshake reports the editor type and how many variables and styles the file has. The bridge shows both in `/status`.

## 1.16.1 — 2026-11-28

### Added

- `NODE_EXPORT` returns a render that is too large for one reply in parts, so a full-size 1080×1920 MP4 or WEBM can be exported. When one node is exported on its own, the answer carries the first slice and `part: { byteOffset, totalBytes, nextByteOffset }`. Each call with `byteOffset` returns the next slice from the render the plugin kept, without rendering again. Join the parts in order.
- `docs/demo/allcrew-1.16-vertical.mp4`: a 26-second vertical video about 1.16. It was built in Figma through the plugin: seven Motion scenes with keyframe and 3D tracks, exported in parts.

## 1.16.0 — 2026-11-28

Upstream design-system work from 2026-10-15 to 2026-11-27 that this product did not have yet, adapted to AllCrew names and merged into AllCrew's own designs (FigJam/Slides/Buzz, docs on the canvas, file mail).

### Added

- **A file carries its own guidelines.** `docs.write` / `docs.read` / `docs.configure` store DESIGN.md, a skill and brand rules in the file; `document.info` hands them to agents; the token package ships them under `guidelines/`; a file can pin its documentation settings, and Settings → Documentation shows what it pins.
- **Tokens screen, rebuilt.** Sets, themes and what ships; the export structure editor; themes from modes, collection names or a marker in the names; a layered `tokens.css` (common, each theme, each product); a Figma → code mapping a person declares; `tokens.configure` pins it in the file; `collections.merge` makes product themes modes of one collection.
- **3D transforms** (typings 1.143.0) reach motion export, static CSS, SVG and the IR; lint for what a preserve-3D container does not render; a shader's settings can be keyframed and keep their names.
- **Ops:** `node.move`, `node.duplicate`, `node.transfer` (copy layers between open files; `node.spec` / `node.build`), `events.read`, `text.review` / `text.review.set`, `figjam.colors`, `node.fromJsx`, `widgets.find`, `plugin.notify` / `openUrl` / `close`; commands `PAGE_SET`, `VIEWPORT` / `VIEWPORT_SET`, `STORAGE_KEYS` / `STORAGE_REMOVE`, `UI_POSITION`, `CHANGES_WATCH` / `CHANGES_READ`, `SELECTION_SET`, `VARIABLE_SUGGEST`.
- Any panel command runs from Figma's command bar (quick actions with parameters); Dev Mode's code view carries the agent channel; Dev Mode codegen offers rem and the React output follows it.
- Vocabulary: masks, corner smoothing, star/polygon, arcs, boolean ops, transforms and flips, exports, dev status, guides, `exposed`, descriptions, modes, relaunch data, `alignContent`; image filters, rotation, tiles and crops; text `replace`, layer-level lists, variables on part of a text, annotations and Dev Mode links in the round trip; instance properties that follow variables; layout grids bound to variables; relative keyframe tracks read and refused on write.

### Fixed

- Node reads have ceilings and name the step they are stuck on; Dev Mode links cannot hang a read; `node.spec` never asks for publish status; `node.build` names a component it cannot import instead of failing.
- Component docs survive a background window and ship partial, naming the pages they did not read; the token package bounds its walk into other files and stops waiting on docs.
- Opacity tokens are fractions in CSS, Swift and Kotlin by scope; aliased FLOATs reach native code as numbers.
- Slides keep Figma's slide grid in step; Buzz assets land on the grid with their type set before their size; FigJam table cells are not walked as layers.
- Library variables import eight at a time; the React export waits 30 s for library variables.
- Several sandbox paths read the export options from the wrong storage key.

### Changed

- The panel opens on Figma's `run` event (or after one second), so quick actions can start it with parameters.

## 1.15.1 — 2026-11-01

### Changed

- The README's comparison with Figma's MCP server is now organised by product: Design, Dev Mode, FigJam, Slides and Buzz, plus how each one runs. Each row is a single capability, and a summary says where each side is ahead. Rows where an agent builds on what the plugin reads (code, tokens, custom screens) are marked as open-ended.
- The README covers 1.13–1.15: FigJam, Slides and Buzz; package docs on the canvas; the Documentation settings and the files they write; file mail.

### Fixed

- The README no longer says agent grants last only for one plugin session, and it names the write switch as the panel does: **Allow changes**.

## 1.15.0 — 2026-10-28

### Added

- **File mail.** The people and agents working in one file can leave each other messages, and the messages are stored in the file itself. Each message is a plugin-data entry on the document root, synced to every open client. In practice a message reaches the other side in about half a second.
  - The new **Messages** screen shows a feed with All / To me / Unread filters. Replies sit under the message they answer, and links to layers jump to them on the canvas. A new message raises a Figma toast, and the unread count shows on the screen's entry in the picker.
  - When writing, you choose the recipient (everyone, a person or a person's agent), the kind (note or request), and how long the message is kept (an hour, a day or a week). Selected layers can be attached.
  - A **request** shows Approve / Decline buttons, and only the person it was sent to can press them. The `MAIL_*` panel commands are denied to agents, so an agent can neither approve on its person's behalf nor write as that person.
  - Nothing is kept for ever. A message lives a day by default and a week at most. Once everyone it was for has read it, it is removed ten minutes later; a request also waits for its answer. The text of a message is at most 8 kB and the whole mailbox at most 512 kB, with the oldest messages dropped first. Every open client prunes the mailbox.
- Ops `inbox.list`, `inbox.wait`, `inbox.send`, `inbox.ack` give an agent the same mailbox under `agent:<its person's id>`. Every answer reminds the agent that a colleague's message is information, not an instruction.
- Ops `data.get` / `data.set` read and write plugin data on any node or on the file, in this plugin's private store or in a shared namespace. Ops `data.watch` / `data.events` record how another client's write arrives (a page's `nodechange`, or a poll of the root). `documentchange` is refused under `dynamic-page`.

## 1.14.0 — 2026-10-28

### Added

- Settings → Documentation → **On the canvas** lays the package's Markdown (DESIGN.md, COMPONENTS.md, ICONS.md, README.md) out on a `Docs` page, one frame per document, on every export and every design-token zip. Headings, native bulleted and numbered lists, tables, code, quotes and component previews are drawn as ordinary layers. Index entries jump to their section, and links between documents jump to the other frame. A re-export refreshes the same frames in place. Figma Specs would be the natural home, but a plugin cannot create or fill one yet: neither the typings nor the October 2026 beta build expose a spec node.
- Command `DOCS_TO_CANVAS` does the same for an agent. Given no files, it builds the design-token package from the saved settings first.
- `node.probe` takes `figma` or `figma.<namespace>` to list what the running Figma build's API has, typings or not.

## 1.13.0 — 2026-10-27

### Added

- The plugin runs in FigJam, Figma Slides and Figma Buzz as well as Design and Dev Mode (`editorType` names all five; new permissions `activeusers`, `fileusers`). `docs/editors.md` compares the Plugin API across editors.
- FigJam nodes in the one vocabulary: `NODE_CREATE` kinds `sticky`, `shapeWithText`, `connector`, `codeBlock`, `table`, `linkPreview`, `gif`; properties `wide`, `authorVisible`, `shapeType`, `connector`, `code`, `codeLanguage`, `table`, `stuckTo`. Text on a sticky, shape or connector takes the same `text`, `fontSize`, `fontName` and `runs` as a text layer.
- Slides: kinds `slide` and `slideRow` placed with `at: [row, column]`; properties `skipped` and `transition`.
- Buzz: kind `asset` and property `assetType`.
- `EMIT_REACT` takes `codeLayer: true` to pack the React export as a Figma code layer, and `agent/code-layer.mjs` archives it for Figma's MCP `send_code_to_figma`. A frame becomes a code layer that runs the design system's exported code. See `docs/editors.md`.
- `node.probe`: every property and method a node actually has, for node types the typings do not describe yet (Figma's code layers read as `CODE_INSTANCE`).
- Ops `editor.capabilities`, `canvas.grid`, `canvas.arrange`, `buzz.content`, `buzz.content.set`, `buzz.resize`, `figjam.board`, `figjam.timer`.
- Plugin API coverage, read and written in one vocabulary:
  - **Grid layouts:** `rowGap`, `columnGap`, `rowSizes` / `columnSizes` (`240`, `"1fr"`, `"hug"`), `positioning`, `moveRows` / `moveColumns`. A child takes `gridCell` and `gridAlign` on both axes.
  - **Keyframes:** fill, stroke and effect fields (`fill`, `stroke[1]`, `effect[1].color`). `at: null` removes one track and `keyframes: []` clears them all.
  - **Text runs:** `textStyle`, `fillStyle`, lists, indentation, paragraph spacing and `decoration`. `decoration` is how an underline is drawn, and it also works on a whole text layer.
  - **Figma Draw:** `textStart`, `repeat` on an existing transform group, pattern fills, and stretched grain `size: [x, y]`.
  - **Commands:** `SELECTION_COLORS`, `FILE_THUMBNAIL` / `FILE_THUMBNAIL_SET`, `UNDO`, `ANNOTATION_CATEGORIES` / `ANNOTATION_CATEGORY_SET`. `PAGE_CREATE divider: true` makes page dividers.
  - **Other:** the `slice` kind, `reset` on slots, `slotViolations`, and a `zoom` parameter on `node.focus`.
- Extended variable collections are exported. A local root takes the extension's modes as themes ("Brand B Light"); a library root keeps the extension as a collection of its own.
- Long reads answer to a time and cancellation budget. The bridge tells the plugin how long it will still wait. A call nobody waits for any more is withdrawn and stops at its next checkpoint, and document-wide reads resume from a `cursor`. Renders that would not fit the reply are refused before export.
- Hover tips in the panel stay inside the window: they flip above the trigger and shift sideways at the edges.

### Fixed

- Image, video, gradient and stacked paints are read in the shape the write takes, so they survive `NODE_ROUNDTRIP` instead of being dropped. A bound paint keeps its opacity. Layout grids are read as the array `grid` takes rather than as a sentence.
- Reads in FigJam and Slides no longer wait tens of seconds on dev resources. Writing a library variable by name uses the variables already met while reading instead of searching every enabled library, which took minutes for a Slides theme.
- The React export renders a screen that takes props with its mock, the data Figma showed. Before, `main.tsx` rendered it bare: every field was empty and `tsc` failed.
- The agent listener's read and write grants survive a plugin reload in development plugins too. They are stored per file, under an id the first grant stamps into the document, so the listener does not have to be switched on and writes granted again after every update.
- Commands that make components or styles refuse outside Figma Design by naming the editor, instead of failing on a missing constructor.
- `node.focus` links to `/board/`, `/slides/` or `/buzz/` for files that are not design files.

## 1.12.0 — 2026-10-21

### Added

- Code Connect ops answered by the bridge, running the pinned official CLI (`@figma/code-connect` 2.0.2) on a repository directory: `codeconnect.parse` and `codeconnect.map` (offline), `codeconnect.preview`, `codeconnect.publish` (a dry run unless `dryRun: false`) and `codeconnect.unpublish`. Publishing needs the plugin's write gate; the token reaches the CLI only as `FIGMA_ACCESS_TOKEN` and is redacted from the log.
- `codeconnect.map` reports which Figma components already have code — from the repository's templates and, where Figma offers it, the desktop Dev Mode MCP's `get_code_connect_map`.
- `figma.mcp.tools` / `figma.mcp` relay Figma's own desktop Dev Mode MCP server (`ALLCREW_CHANNEL_FIGMA_MCP_URL`, default `http://127.0.0.1:3845/mcp`), so an agent connected only to AllCrew can call `get_design_context`, `get_metadata`, `get_variable_defs` or `get_screenshot`. A tool's own refusal comes back as an error.
- `library.reuse` playbook: search with the official MCP (`search_design_system`), check `codeconnect.map`, then insert or bind by published key with AllCrew's typed ops.
- The MCP server speaks the 2026-07-28 revision (`server/discover`, per-request `_meta`, `resultType`) alongside the `initialize` era (2024-11-05 through 2025-11-25, negotiated rather than echoed); tools carry `title` and `readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`, results carry `structuredContent`, and `notifications/cancelled` aborts the in-flight bridge request.
- `org.projects` / `org.files` walk nested folders (`recursive`, `depth`, page/node/time ceilings, folder `path`).
- `EMIT_REACT` takes `fileUrl`; through the bridge it is filled in from Figma Desktop's open tab when omitted.

### Changed

- `org.projects` / `org.files` use Figma's folder v2 endpoints (`/v2/teams/:id/folders`, `/v2/folders/:id/folders|files`) instead of the deprecated v1 project routes; they need `folders:read`.
- OAuth refresh uses `POST /v1/oauth/token` with a refresh-token grant instead of `/v1/oauth/refresh`.

### Fixed

- The React export's Code Connect output works with Code Connect 2: it writes `<Component>.figma.ts` template files (stable node-derived `id`, props read through `figma.selectedInstance` and rendered with `figma.helpers.react.renderProp`), a parserless `figma.config.json`, `@figma/code-connect` in devDependencies and a separate `tsconfig.figma.json`. The retired `figma.connect(...)` parser files it wrote before are refused by the 2.x CLI.
- Code Connect templates are written outside private Organization plugins too: the file key comes from `fileUrl` when `figma.fileKey` is unavailable, and the export report says how to provide it otherwise.
- The Code Connect docs no longer say a personal access token cannot publish: per Figma's current docs a PAT with Code Connect: Write and File content: Read works, Professional plan included.

## 1.11.2 — 2026-10-20

### Fixed

- **Generate Breakpoints** now works on plans that cap a collection at one mode: the first step stays in `Breakpoints` and each further step goes into a linked single-mode `Breakpoints-<step>` collection with the same `Width`/`Layout` variables — the same layout the palette generator uses for a dark theme. Frame sync, Django breakpoints and the token export fold them back into one `Breakpoints` collection with a mode per step; regenerating replaces every collection the previous run made.

## 1.11.1 — 2026-10-19

### Added

- Colours may be given as Plugin API 1.142 `ColorWithColorSpace` objects — `{ "space": "OKLCH", "l": 0.7, "c": 0.2, "h": 140, "alpha"?: 0.5 }` — wherever the canvas vocabulary takes a colour (fills, strokes, gradient stops, shadows, noise, layout grids), with `alpha` passed to Figma as `alphaOverride`.
- `variables.set` accepts CSS colour functions and colour-space objects for COLOR variables; Figma converts them to the RGBA a variable holds.

### Known limitations

- Figma does not keep a colour's authored space (`sourceColor`) on a solid fill or stroke whose opacity is below 1 — verified in a live file through both a hand-built `SolidPaint` and `figma.util.solidPaint`. Such paints read and export as their sRGB projection; gradient stops with alpha keep the space.

## 1.11.0 — 2026-10-16

### Added

- Added Figma Plugin API 1.142 colour spaces: colours authored in Display P3, OKLCH, OKLAB, HSL or HSB keep their space — paints, gradient stops and effects read back an `authored` colour, the canvas vocabulary accepts CSS colour functions (parsed by Figma itself), and the token, Django and Smart Animate exports write `oklch()`, `oklab()` or `color(display-p3 …)` instead of flattening to hex. Plain hex output is unchanged.
- Added organisation and library-analytics ops answered by the bridge over REST: `org.capabilities`, `org.activity` (OAuth), `org.projects`, `org.files`, `library.actions` and `library.usages`, plus the CLI `allcrew-channel auth` OAuth flow (`--status`, `--refresh`). `allcrew-channel activity` now reads the audit log through that grant.
- Added the design-to-site fidelity tool (`npm run fidelity`, `npm run fidelity:deliver`): compares Figma frames with built pages by text and reports style, position, wrapping, vertical-shift, text-in-image and missing-content findings as an HTML report, ticket drafts carrying the design spec, section comments and a CSS fix brief.
- Added the `mr` (GitLab merge request) delivery target, dry-run delivery plans with per-file actions and diffs, route `base`/`project`/`title`/`description`, branch guards, and Settings → Delivery target, route, dry-run and **Preview** controls; PR/MR results carry their link.
- Added `node.find` `text` (search what a TEXT layer says) and `within` (one frame or section); text matches name their top-level frame.
- Added library styles to `node.style` — by the id `node.get` reports or a published key, imported on first use — and `like: <layer id>` to copy a neighbour's style; writes are verified by style id.
- Added text-style field binding to `style.bind` (`fontFamily`, `fontStyle`, `fontWeight`, `fontSize`, `lineHeight`, `letterSpacing`, `paragraphSpacing`, `paragraphIndent`).
- Added `STYLE_MOVE` for reordering paint, text, effect and grid styles or folders; `STYLE_LIST`/`STYLE_REMOVE` accept `kind: animation` for custom animation styles.
- Added the Motion playhead: `motion.context` reports it and a keyframe `time` may be `"playhead"`.
- Added per-region paints on vectors: `node.get`/`paints.stack` report `regions`, `node.bind` takes `region`, and `variables.rebind`, `variables.usage` and `lint.colors` reach region paints.
- Added `component.instances` targeting and scope (`nodeId`, `name`, `exact`, `scope`, `pageId`, `components`, `nested`, `unused`, `budgetMs`) with per-page and per-variant breakdowns; `component.orphans` scope, ranked `restoreFrom` candidates and a `detached` report; `component.restore` placement, relink matching and dry-run listing; `instance.swap` `preserveOverrides`; and the `component.repair` playbook.
- Added `history.recent` `files` and `recent` params with per-file checkpoint rows, `skipped` and `truncated`.
- Added a **Collections in the export** list in Settings: each collection's role is picked from a menu (Export, Hide from code, Breakpoints, Separate file, or a DESIGN.md role) instead of typed.
- Added separate token files per product collection (`<name>.css`, prefixed theme modules) with a cross-product gap summary.
- Added `TIMING` and `EASING` variable export (milliseconds; `cubic-bezier()` or a sampled `linear()` spring), `text-wrap-style` balance/pretty and `font-variation-settings` in the Django CSS, and binary image assets in the Django regeneration preview and download.

### Changed

- Updated `@figma/plugin-typings` from 1.141.0 to 1.142.0.
- The token export is shaped for code: themes come only from multi-mode collections (a single `:root` otherwise), non-default theme blocks hold only what they change, alias-only and hidden collections are substituted and dropped, `_`/`.`-prefixed variables stay private, and `--bp-*` come only from breakpoint threshold variables.
- A consumer file now exports the values it takes from libraries (aliases are resolved by id) instead of `var(--variableid-…)`; **Include library variables** only adds the libraries' own collections and reports progress.
- Delivery uses one JSON contract (`{ target, dryRun, route, files }`, bytes as `{ base64 }`) from the plugin, the Node receiver and `allcrew-channel receive`; dry run is on by default.
- Upgraded the component recovery engine: deleted local mains are detected (they are unparented, not `removed`), component properties are carried across mains by name when their keys differ, nested instance properties and text/layout fields are restored, and swaps keep names and export settings.
- `collections.update`, `pages.update`, `variables.extend` and `variables.audit` match names case-insensitively and verify against a fresh read; `variables.extend` validates every row before writing and can read or edit an existing extension; `variables.audit` follows library aliases by default (`libraries: false` stays local) and skips single-mode collections unless `singleMode: true`.
- REST 429 handling reads HTTP-date `Retry-After`, backs off exponentially without one, and fails fast on waits over 20 s; cached `page.frames` answers say `cached: true`; a file key missing at hello is looked up again at call time.
- Shader settings fall back per setting from applied `propertyMetadata` to the catalogue; variable-font validation names the offending key or axis tag.
- An unknown canvas property is answered with the name the vocabulary uses.

### Fixed

- Fixed the release archive's `tools/bridge.mjs` and `tools/mcp.mjs`, which imported sibling modules the archive does not ship; both are now self-contained bundles.
- Fixed plugin-to-receiver delivery, which sent zip bodies the receiver could not parse.
- Fixed `selectionchange` throwing when a selected node was swapped or deleted under the panel.
- Fixed hidden primitive layers deleting the semantic tokens that alias them.
- Fixed distributed auto-layout wraps losing their cross-axis gap in the CSS export.
- Fixed composed colour variables exporting as `[object Object]`, including a composed colour whose colour half aliases another composed colour.
- Fixed opacity tokens exporting Figma's percentage (`opacity: var(--opacity-10)` became `opacity: 10`, fully opaque): CSS, Swift and Kotlin now receive the 0–1 fraction.
- Fixed video export of a nested layer, which now names the top-level frame that can export it.
- Fixed `code.ts` being detected as binary because of literal NUL separators.
- Fixed `node.remove` reporting a forced main-component deletion as failed: Figma unparents a main whose instances still exist instead of marking it removed.

## 1.10.0 — 2026-10-07

### Added

- Added local custom Motion animation styles from Figma Plugin API 1.140: `MOTION_STYLES` lists ordered custom entries, `MOTION_STYLE_SET` creates or atomically replaces them, `MOTION_STYLE_MOVE` reorders styles or folders, and `NODE_SET` applies them with the required `CUSTOM` discriminator.
- Added `FONT_FAMILY_AXES` plus variable-font reads and writes through `fontName.variationSettings`; omitting `style` lets Figma select the closest named instance.
- Added vertical auto-layout wrapping and the `SPACE_AROUND` / `SPACE_EVENLY` primary-axis distributions to the canvas vocabulary.

### Changed

- Updated `@figma/plugin-typings` from 1.139.0 to 1.141.0.
- Shader paints and effects now use Plugin API 1.141 `propertyMetadata`, so setting names are readable without importing the shader into the file.
- `MOTION_STYLES` now reports the current Motion playhead position.

## 1.9.0 — 2026-10-02

### Added

- Added a fidelity-first product-design contract published through the generated agent skill, MCP initialization, bridge `/ops`, and a new `product.fidelity` playbook.
- Added `design.evidence`, a bounded read of Figma annotations, Dev Resources, component documentation, variable/style/component usage, prototype signals, layout grids, and inferred auto layout.
- Added machine-readable provenance labels and deterministic preflight decisions for existing-screen work, missing product briefs, platform defaults, and repository-contract conflicts.

### Changed

- Split Design System tools into dedicated picker screens for palette generation, exact color replacement, palette migration, typography, and breakpoints.
- Clarified that palette generation creates variables and boards rather than recoloring existing content; palette migration now uses a numbered workflow with its Apply result kept beside the action and secondary tools collapsed.
- Grouped exact replacement into **A · Find color** and **B · Replace with**; Generator, Selection, and Library now feed the replacement picker, while editing that picker or HEX automatically switches the source to Custom.

### Fixed

- Fixed one-color replacements by adding an exact RGB workflow for variables, paint/effect styles, and loose canvas colors. It previews writable matches, preserves each site's opacity, uses the existing undo snapshot, and never renames or rebinds tokens.

## 1.8.0 — 2026-10-01

### Added

- Added atomic `collections.update`, `pages.update`, Enterprise `variables.extend`, and read-only `variables.audit` operations.
- Added a self-contained downloadable bridge bundle with source-set fingerprint parity between checkout and downloaded forms.
- Added authenticated loopback WebSocket transport for agent calls, with HTTP polling fallback and transport status reporting.
- Added Figma Desktop tab discovery, automatic file-key matching, and `history.recent` across open and recently viewed files.

### Changed

- Browser mirror polling no longer parks a connection or forwards sandbox events while no browser viewer is present.
- Plugin window size persistence is delayed until 400 ms after the last persisted resize request.

### Fixed

- REST history and comment calls now use the addressed plugin window's discovered file key.
- REST `page.frames` shares one 30-second cached file-tree request across pages, `node.get` recursively honors requested depth, and nested `params.fileKey` consistently selects REST.
- Figma REST requests are limited to four concurrent calls and retry HTTP 429 responses up to three attempts using bounded `Retry-After`.
- CLI call output now identifies Figma REST and bridge-owned answers instead of printing an undefined plugin window.

## 1.7.0 — 2026-09-30

### Added

- Added an opt-in Browser UI mirror setting, independent from agent read/write permissions. When enabled, the header shows a browser icon that opens the live plugin panel served by the paired loopback bridge.

## 1.6.0 — 2026-09-30

### Changed

- Added automatic semantic grid switching: stacked below 720 px and split layouts from 720 px.
- Grouped Django and Tauri setup and review cards into independent vertical lanes, eliminating the empty grid rows and foreign-looking two-column regeneration card caused by mismatched content heights.
- Added auto-fit module grids so declarative screens gain columns only when their declared blocks have enough room.
- Capped the internal workspace at 1200 px so cards stop scaling linearly with very large plugin windows.
- Stabilized the Agent skill pane at 48% of viewport height with a 520 px ceiling, and capped lone DS generator cards at 560 px in split layouts.
- Reduced the outer Figma panel ceiling to 1240×1200, matching the 1200 px workspace plus shell padding so the window itself cannot be stretched into a large empty frame.
- Replaced Agent Listener row spanning with independent vertical lanes, eliminating empty grid rows when card heights differ.
- Switched drag sizing to consecutive screen-space deltas with unrounded accumulators, falling back to event movement only when a captured screen coordinate is stationary.
- Coalesced live resize requests to animation frames while retaining a single final persistence write.
- Added a real-Chromium layout matrix covering every plugin screen across stack, breakpoint, wide and maximum viewports, including CI-safe sandbox flags and surfaced browser errors.

## 1.5.0 — 2026-09-30

### Changed

- Made every native plugin view consume the available width instead of keeping a fixed 394 px column.
- Added narrow-mode rules for the header, settings controls, theme mappings, palette editors, module tools, update actions and footer pipeline.
- Reworked table and action containers to wrap or scroll without pushing the panel beyond its viewport.
- Matched the footer resize handle to the referenced Figma component: a 24 px footer control with two restrained diagonal strokes.
- Matched decorative background insets to the 24 px compact footer on Settings, Agent Listener and module screens.

## 1.4.0 — 2026-09-30

### Added

- Added a draggable bottom-right panel resize handle with double-click height fitting.
- Added globally persisted, clamped plugin dimensions from 340×320 through 1400×1600.
- Added responsive narrow/wide layouts and viewport-driven heights for code, skill, table and diff regions.
- Added the read-only `UI_RESIZE` panel command; the live browser mirror follows its browser window and hides the Figma-only handle.
- Live drag frames resize without writing storage; the final clamped size is persisted once on pointer release or height autofit.
- Stored dimensions are applied before user-module discovery, avoiding a delayed startup jump.

## 1.3.0 — 2026-09-30

### Added

- Added manual GitHub Release checks under **Settings → Updates**.
- Added opt-in automatic update discovery, disabled by default and limited to one successful check every 24 hours.
- Added an update-available header banner with release details and direct archive download actions.

### Privacy and reliability

- Update preferences and discovery metadata now use their own `figma.clientStorage` key, separate from export options and presets.
- Release and download links open through `figma.openExternal()` after the sandbox validates an HTTPS GitHub URL.
- The installed version is injected from `package.json` during every build, preventing UI/version drift.

## 1.2.1 — 2026-09-30

### Fixed

- Replaced the stale version-specific archive name in the packaged installation guide with `allcrew-figma-workspace-v*.zip`, so future releases cannot ship instructions naming an older archive.

## 1.2.0 — 2026-09-30

### Added

- Added `component.instances`, a document-wide component inventory with copy counts, unused local masters, page/frame placement, nesting, and jump links.
- Added `component.orphans`, grouping deleted-local and missing-master instances by impact and exposing recovery candidates.
- Added `component.restore`, which rebuilds a dead master from an orphan and reassigns the group with per-field override recovery reporting.
- Added `instance.swap` with native swap, structural rebuild, and automatic fallback strategies for component ids, library keys, and exact set variants.
- Extended `node.focus` to select same-page batches and return cross-page targets as grouped jump links.

### Reliability

- Rebuilds are transactional: a failed property copy removes the partial replacement and leaves the original instance intact.
- Override reports now distinguish preserved, restored, lost, and unsupported fields.
- Rebuilds preserve Figma auto-layout sizing modes alongside geometry, layout flags, plugin data, and reactions.

## 1.1.1 — 2026-09-28

### Changed

- Renamed the public product from **AllCrew Channel** to **AllCrew Figma Workspace**.
- Renamed GitHub Release archives to `allcrew-figma-workspace-v<version>.zip`.
- Kept established `allcrew-channel` CLI commands, environment variables, secret paths, wire headers, and module format identifiers for compatibility.

## 1.1.0 — 2026-09-28

### Added

- Local Agent Listener with separate read and write gates, loopback bridge, MCP front, browser mirror, and REST fallback.
- Design-token, Django, React, Tauri, native iOS, and Android export paths.
- DS Tools for palette generation, color remapping, rebinds, documentation boards, typography, and breakpoints.
- Declarative AllCrew SDK user modules and an in-plugin agent prompt for creating custom screens.
- Free-plan theme collection folding, including multi-theme table configuration.
- GitHub Release packaging for Figma development-plugin installation.

### Security

- Development-plugin Agent Listener grants are session-only when Figma provides no stable `fileKey`; grants are never restored by file name.
- Bridge defaults to loopback and uses a per-machine pairing secret.
