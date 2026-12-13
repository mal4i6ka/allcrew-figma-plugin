---
name: allcrew-figma-reverse-sync
description: Use AllCrew Figma Workspace for app or Storybook → editable Figma → existing code round trips, component and token mapping, scoped visual diffs and conflict detection. Use before importing a rendered DOM or applying Figma changes to an existing project.
---

# Reconcile a real app and editable Figma

A capture is a starting point, not a code generator or continuous two-way sync. Code owns behavior, semantics, accessibility, routing and state. Establish who owns each visual decision and whether the request concerns one instance, a slot, a variant, a component, a token, a mode or a breakpoint. A preview or import request alone does not authorize changing source code.

## 1. Establish a baseline before any edits

- Follow `allcrew-figma-design` for file targeting, design-system reuse and visual checks. With AllCrew MCP use `allcrew_channel_status`, then `allcrew_channel_call` with the exact `target` handle on each operation. Check `document.info`, `selection.get` and `design.evidence`. Discover schemas through `allcrew_channel_describe`. Stop on ambiguity, missing permissions or a different file. Never change sharing settings.
- Read repository instructions, source, stories and style cascade. Run the actual approved route or story with a known viewport, locale, theme, state and data. Wait for fonts and stable layout. Inspect rendered DOM, computed styles, geometry, assets, interactions and a browser screenshot. Avoid real transactions and private data. A downloaded production stylesheet is evidence only, not an editable source checkout.
- Inspect `node.get`, `design.measure`, `styles.list`, `variables.get`, `variables.usage`, `components.list` and relevant variants. Check `codeconnect.parse` / `codeconnect.map` when available: they identify known mappings, not source patches. Verify unique selectors against text, role and dimensions. Never match on name, DOM order or color alone.
- Save a minimal private map outside served roots: file identity and current handle, stable node ID/component key, source path and export, selector, story/state, viewport, mode, token identities, normalized property values on both sides and source revision or hashes. Record mismatches as existing drift, **not** approved edits. Never store credentials or raw private pages. Without a trustworthy baseline, report the difference and establish intent before writing back.

- Before component work call `guide.get` with `{"id":"system.assemble"}`. Inventory existing mains, library keys, properties, instances and overrides against source. Before baseline capture, use `plugin.call` → `CHANGES_WATCH` with `on:true` on the relevant open page; save `next` alongside the map.

## 2. Import only if needed

Reuse an existing mapped frame when possible. For a proof use a temporary checkout and an approved scratch page or copy. For an existing design, inspect `node.duplicate`, dry-run the copy, record returned IDs and verify placement, parent and bindings before editing. Never replace a user's screen with a fresh import.

For a first import, use `captureDom` from `agent/dom-capture.mjs` in the checkout or `tools/dom-capture.mjs` in the ZIP. The capture runs **in the rendered page**, not on raw HTML or the plugin's Browser UI mirror. For example, with a Playwright page already on the authorized route, import the local module in the automation process and pass its function to a unique locator:

```js
const { captureDom } = await import('./tools/dom-capture.mjs') // from the release root
await page.evaluate(() => document.fonts.ready.then(() => true))
const region = page.locator(selector)
if (await region.count() !== 1) throw new Error('Expected exactly one mapped region')
const snapshot = await region.evaluate(captureDom)
```

Inspect the snapshot and warnings before transmission. Capture only the approved region, excluding secrets and unrelated content. Do not load untrusted scripts or bypass asset access restrictions. With **Allow changes** and user approval, call `node.importDom` with `params: {snapshot, parent: pageId, x, y, dryRun: true}` at a verified free location. Check warnings and bounds. Apply the same plan with `dryRun: false` and `returnScreenshot: true` at the call's top level. Record actual IDs. If oversized, capture a smaller meaningful region; do not silently drop content.

Inspect the screenshot and native tree. Resolve unsupported features and mismatches explicitly. Map primitives to variables and modes, text to styles, repeated structures to existing variants, slots and instances, then assemble the screen with Auto Layout. A rendered lookalike is not a linked instance. Recheck editable text, sizing, token bindings, parent and geometry. Record an agreed common baseline **after** reconciliation and **before** design edits. A single imported control is not proof of whole-screen fidelity.

For an approved design-system mirror use `components:true` in the dry run, inspect `components.matched` and `components.skipped`, and check each identity against the repository. Prefer `data-figma-component` keys or `components:{map:{buy:{component:'Button',variant:{Size:'Large'},textProperty:'Label'}}}` over names. Recheck actual instance IDs and overrides after import. Compare gradients, shadows and track geometry to browser screenshots at two widths. Verify spans, wraps and overflow after resizing a scratch frame; capture each media-query breakpoint independently.

Use one main or set per structure across SKUs, languages, themes and breakpoints. Map copy → TEXT, visibility → BOOLEAN, one interchangeable child → INSTANCE_SWAP, flexible children → SLOT; reserve variants for proven discrete state, size or structural alternatives. Reflow with Auto Layout. Never detach or discard overrides.

Inherit semantic variable modes. Check each `node.bind` dry-run `target`: even an `I…` descendant may resolve to `"main component"`. Never apply that plan for a local change. For single-mode themes use `plugin.call` → `NODE_SET` with `fill` or `stroke` `{variable}` on the intended instance layer, preserving other paints. Read back its binding, the unchanged main and an unaffected sibling.

Read the main/set description with its property definitions. Map intent, constraints, state and edge behavior, keyboard/focus rules, semantic tokens and properties to actual source symbols and the baseline story, viewport and revision. With authorization fill gaps using `component.describe` and read back. Treat search tags as metadata, not requirements.

## 3. Compute a scoped three-way change

Use `plugin.call` → `CHANGES_READ` with `since` set to the saved `next` after each batch. Review local and remote edits before advancing. On lost/truncated events or scope changes refresh the affected inventory. Events can miss variable edits: periodically and before applying a diff reconcile `variables.get` aliases and resolved values per mode, `variables.usage` and code tokens. Recheck `component.instances` and actual nested overrides on changed and unaffected instances.

Read back current code and Figma immediately before proposing edits. Check the root **and** descendants: `frames.compare` can miss a root-only radius change. Use `design.measure` for CSS and `node.get` for unrounded corners, dimensions and bindings. Compare token identity as well as value. Normalize only equivalent semantics: a uniform pill radius renders as `min(radius, width/2, height/2)`; don't apply that rule to asymmetric or elliptical corners. Changed fixed height can cause inferred padding drift. Preserve flexible widths and min-height; never serialize incidental coordinates or inferred padding into CSS.

For each mapped property with agreed base **B**, current code **C** and edited Figma **F**, in order:

| Condition | Action |
| --- | --- |
| F = B | Preserve C, including independent code edits. |
| C = F | Already reconciled; no edit. |
| C = B and F differs | Propose only the intended F change. |
| Otherwise | Conflict: stop, show B, C and F and ask which should win. |

Stop on lost bindings, ambiguous slots, changed identities or stale measurements; remeasure rather than guessing. Show affected selectors, modes, instances and breakpoints. Revalidate the file, mapping and source hashes just before applying. Make only the authorized minimal source diff; preserve events and semantics. No global HEX replacement, generated-file edits, production push or app regeneration for a local change.

## 4. Verify both sides

Inspect `node.screenshot` or the returned write preview and a fresh real browser screenshot at the same state and size. Compare computed styles and boxes. Exercise changed behavior, the nearest unaffected sibling or variant and relevant breakpoints; run focused project checks. Check no-op and conflicting cases on isolated copies. If visual verification is unavailable, say so explicitly. Advance the saved baseline only after approval and verification.

Clean up only temporary nodes you recorded and were authorized to remove (`node.remove` dry run, then apply); confirm the original stayed intact. Report the source patch, node IDs, measured differences, capture warnings, unresolved drift and untested cases. Separate what the plugin imported from what the agent mapped, repaired or changed in code.
