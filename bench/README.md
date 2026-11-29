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
