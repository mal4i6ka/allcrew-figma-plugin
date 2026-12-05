# Model benchmark

Measures how many tokens and tool calls an agent spends on typical Figma work through the AllCrew MCP
server, and whether the answer is right. The same tasks run against a cloud Claude model, a local Ollama
model, and (for comparison) Figma's own remote MCP server with `use_figma`.

Every answer is graded against ground truth read straight from the bridge, never by a model grading
itself.

## Tasks

All four run against one live Design file through the plugin. The prompts, ground truth and graders are in
[`tasks.mjs`](tasks.mjs).

| id | kind | what the model must do |
|---|---|---|
| `pages` | read | list the pages and the top-level nodes of the page the designer has open |
| `theme` | read | export one variable collection as `name → #RRGGBB`, following aliases |
| `header` | read | give a component's layout spec (size, auto-layout, gap, padding, alignment) and every token used inside it |
| `card` | write | build a vertical auto-layout card on a scratch page, fill bound to a colour variable, two text layers; 12 checks, including the page it lands on |

The tasks name layers, a collection and a scratch page in the maintainer's test file. To run them on
another file, change the names and the `card` truth in `tasks.mjs`.

## Running

Prerequisites:
- the bridge is running (`node agent/bridge.mjs`);
- the plugin is open in the target file, with **Allow changes** on for `card`;
- the file has a page named `Bench scratch`;
- the designer is on the page the read tasks expect.

```bash
node bench/model-bench.mjs --target agentic-dev --models claude:sonnet,claude:haiku --runs 3
node bench/model-bench.mjs --target agentic-dev --models ollama:qwen3.5:9b --ctx 32768
ALLCREW_MCP_PROFILE=local node bench/model-bench.mjs --target agentic-dev --models ollama:qwen3.5:9b --ctx 32768
node bench/model-bench.mjs --target agentic-dev --models claude:sonnet@figma   # Figma's MCP, use_figma
```

| model spec | what runs |
|---|---|
| `claude:<model>` | the given Claude model through `claude -p`, with only the AllCrew MCP server and built-in tools off |
| `ollama:<model>` | the given local model through Ollama's `/api/chat`. The MCP tool list is translated to function tools, and the server's `instructions` go into the system prompt. |
| `…@figma-desktop` | Figma's local Dev Mode MCP server in the desktop app ([`figma-desktop-mcp.json`](figma-desktop-mcp.json)). The file must be open in Figma Desktop. |
| `…@figma` | Figma's remote MCP ([`figma-mcp.json`](figma-mcp.json)) instead of AllCrew, with the `figma-use` skill in the system prompt. Its tool description requires that skill. Sign in once with `claude --mcp-config bench/figma-mcp.json --strict-mcp-config`, then `/mcp`. |

| flag | meaning |
|---|---|
| `--tasks` | which tasks to run |
| `--runs` | repeats per task |
| `--ctx` | Ollama `num_ctx` |
| `--predict` | per-step output cap for Ollama, default 4096 |
| `--steps` | step limit, default 16 |
| `--mcp` | another `mcp.mjs` to test, for example a worktree |
| `--out` | results directory |
| `--file-key` | the file key for the Figma MCP modes, when the bridge can't resolve it |

Results are written to `bench/results/`. That directory is ignored by git: the raw rows hold model output
and tool answers from the live file.

The plugin runs one call at a time, so never run two benchmark processes against the same file at once.
The timings and failures you would get are meaningless.

## Results (November 2026, Apple M1 Max, one live Design file)

Score is answer quality: the share of checks passed, from 0 to 1, where 1.00 means every answer was right and anything lower is worse. Tokens are the total input tokens over the 4 tasks, without cache reads. The "now" column is the median of 3
runs; the Traditional MCP column is a single run, scored as the mean over the tasks.

| | Traditional MCP (v1.16, one tool per op) | AllCrew now (v1.18.0) |
|---|---|---|
| Claude Sonnet 5.5 | 1.00 · 1,323k | 1.00 · 105k |
| Claude Haiku 5.5 | 0.92 · 899k | 1.00 · 144k |
| qwen3.5 9B, 32k context, compact | could not fit the ~70k-token tool list | 1.00 · 145k · ~15 min |
| qwen3.5 9B, 32k context, `ALLCREW_MCP_PROFILE=local` | — | 1.00 · 186k · ~7 min |

With cache reads, the Claude runs come to 183k (Sonnet) and 229k (Haiku) now, against 2,510k and 1,702k in
v1.16. Ollama has no prompt cache.

### Against Figma MCP (same tasks, a copy of the file in a paid organization)

Median of 3 runs per task, score averaged over the 4 tasks, input tokens without cache reads, time summed
over the tasks.

| | Figma MCP, remote (`@figma`) | Figma MCP, local (`@figma-desktop`) | AllCrew |
|---|---|---|---|
| Claude Sonnet 5.5 | 0.83 · 919k · 141 s | 0.24 · 231k · 75 s | 1.00 · 108k · 39 s |
| Claude Haiku 5.5 | 0.77 · 1,469k · 183 s | 0.17 · 291k · 327 s | 1.00 · 185k · 122 s |

Per task (pages / theme / header / card):
- remote: Sonnet 0.33 / 1.00 / 1.00 / 1.00, Haiku 0.33 / 1.00 / 0.81 / 0.92. The remote server can't
  see the designer's current page.
- local: Sonnet 0.67 / 0.21 / 0.09 / 0, Haiku 0.67 / 0.01 / 0 / 0. Its six tools only read single nodes.
  In one Haiku run the Figma tab ran out of memory; that run was discarded and repeated.

On a Starter team neither works: the remote server stops at its MCP call limit, and the local one needs a
seat with Dev Mode. Run them on a file in a paid team, with `--file-key` when the bridge can't tell the
file's key from its name, and keep the file open in the desktop app for `@figma-desktop`.

What moved the numbers:
- **Compact catalogue (#5).** 141 tool schemas (243k characters) became 5 tools and a one-line-per-group
  catalogue (~9k characters).
- **Recipes and signatures (#6).** Models stopped guessing parameter names. Haiku's `card` went from 0.00
  to 1.00.
- **String `params` accepted (#7).** Local models often send `params` as a JSON-encoded string.
- **Forgiving operations (#8).** JSON repair, case-insensitive `node.fromJsx` types, inline variable
  binding, `variables.get {format:"tokens"}` and `component.api` without fake variants. qwen's `theme`
  went from 0.53–0.76 to 1.00, and its `header` from 0.00 to 1.00.
- **Placement fixes (#9).** `parentId` inside the tree, `Collection:name`, size words. qwen's `card`
  reached 1.00 in both modes.

## Layout benchmark: a Figma page built as a static site

[`layout-bench.mjs`](layout-bench.mjs) has an agent build one Figma frame as plain HTML/CSS with the
[figma-to-vanilla](https://github.com/andrewalexeich/figma-to-vanilla) skill, once per MCP server. The agent is
Hermes (`hermes -z`). Each run gets its own `HERMES_HOME` with
one Figma MCP server, the skill, and no other configuration. For AllCrew, the only change to the skill is
the server name: `figma-desktop-bridge` → `allcrew`.

The result is graded by pixels, not by a model. Following the skill's own *Measurable Verification*:
- the frame is exported section by section through the AllCrew plugin;
- the site is rendered in headless Chrome at the frame size and device scale 1;
- every section reports its match: the share of pixels whose colour is within 30 (≤30) and within 100
  (≤100) of the design, so 100% is a pixel-perfect page; plus the RMSE, where lower is better.

Reflowed text moves whole sections, so each section is searched for ±400 px up and down. The distance it
moved is reported separately as `shift`. A render with almost no text is flagged as a pasted image.

```bash
node bench/layout-bench.mjs --target <file> --frame <nodeId> --mcps allcrew --models openai-codex:gpt-5.6-luna --runs 3
# Figma runs one plugin per file: close AllCrew, open figma-console-mcp's Desktop Bridge, reuse the references
node bench/layout-bench.mjs --refs <out>/reference/reference.json --mcps console --runs 3
node bench/layout-bench.mjs --grade-url https://example.com/ --refs <…>   # calibrate the grader on any page
```

### Results (December 2026, Apple M1 Max)

Setup:
- page: a 1440×3563 "About" frame with header, hero, stats, timeline, reviews, CTA and footer;
- model: `gpt-5.6-luna` through Hermes 0.22;
- servers: [figma-console-mcp](https://github.com/southleft/figma-console-mcp) 2.5.1 with a personal access
  token; AllCrew v1.19.0, and AllCrew after the three HTML-export fixes the pixel diffs turned up (links
  kept the browser's underline, an overflowing carousel hid its first cards, a photo exported with its
  shadow was squeezed into its box and shadowed twice);
- 3 runs each.

The table shows the mean, with the per-run range in brackets.

| | figma-console-mcp | AllCrew v1.19.0 | AllCrew, export fixed |
|---|---|---|---|
| match ≤30 (100% = pixel-perfect) | 90.35% (89.17–91.19) | 91.68% (88.80–93.12) | 93.69% (91.44–94.87) |
| match ≤100 | 93.99% (92.73–94.94) | 94.72% (92.07–96.05) | 96.61% (94.85–97.60) |
| RMSE (lower is better) | 38.0 (31.9–42.4) | 35.1 (30.1–45.2) | 24.1 (18.0–34.5) |
| section shift | 6 px | 22 px (0–65) | 0.3 px (0–1) |
| time | 326 s (271–404) | 243 s (199–277) | 300 s (173–402) |
| MCP calls | 12.3 (8–20) | 7 (6–9) | 13 (8–21) |
| input tokens, incl. cache reads | 1,220k | 1,645k | 1,690k |
| output tokens | 9.8k | 7.3k | 7.4k |

The grader was calibrated on two pages:
- the live site, which the design was drawn from, matches 88.99% at ≤30; most of the gap is a footer that
  has since changed on the site;
- a blank page matches 62.08%, because most of the design is plain background.

100% is out of reach for any HTML page. Figma and Chrome anti-alias glyphs differently, so text that sits
at exactly the right place still differs at the glyph edges: 9–11% of the pixels in a paragraph at ≤30,
and 1.6–3.5% at ≤100.

How the runs differ — what decides the score is whether the agent builds on AllCrew's HTML export:
- **On the export:** v1.19.0 runs 1–2 scored 93.12%. With the fixes, runs 1 and 3 scored 94.76% and
  94.87%.
- **Markup written by the agent itself:** v1.19.0 run 3 scored 88.80%, the fixed export's run 2 scored
  91.44%, and figma-console-mcp scored 89.17–91.19% in all its runs.
- **A catalogue hint to start from `design.context`** did not change that: 91.53% (markup written by the
  agent), 94.96% and 94.80% (on the export). Most likely the skill's own workflow wins over the hint; the
  runs before this one kept no transcript to confirm it, and the bench now saves each run's `state.db`.

How to read the numbers:
- Three runs per column are too few to call the time or call-count gaps; the ranges overlap.
- No run pasted an image: every render holds about 3.6k–3.9k characters of real text.
