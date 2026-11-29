# AllCrew Figma Workspace

**A Figma plugin with an MCP server for Claude Code, Codex, Cursor and local models. Agents read and change the file the designer has open in Design, Dev Mode, FigJam, Slides or Buzz, and the plugin exports design tokens and code.**

[![Release](https://img.shields.io/github/v/release/mal4i6ka/allcrew-figma-plugin?display_name=tag)](https://github.com/mal4i6ka/allcrew-figma-plugin/releases/latest)
[![CI](https://github.com/mal4i6ka/allcrew-figma-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/mal4i6ka/allcrew-figma-plugin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-f2c94c.svg)](LICENSE)

[**Download**](https://github.com/mal4i6ka/allcrew-figma-plugin/releases/latest) · [Install](#install) · [Guide](docs/guide.md) · [Security](SECURITY.md) · [Report an issue](https://github.com/mal4i6ka/allcrew-figma-plugin/issues/new/choose)

<p align="center">
  <a href="docs/demo/allcrew-figma-workspace-demo.mp4"><img src="docs/demo/allcrew-figma-workspace-demo.gif" alt="AllCrew Figma Workspace demo" width="720"></a>
</p>

## AllCrew vs. Traditional MCP

A Traditional MCP server lists one tool per operation, with a full schema for each. AllCrew
has about 140 operations, and listing them that way costs about 70k tokens before the agent
does anything. A local model with a 32k context can't even load that list.

AllCrew's MCP server lists **five tools** instead:
- a one-line-per-group catalogue of operations, with recipes and the signatures of the common ones;
- the full schema of an operation, fetched only when the agent is about to call it;
- a size budget on every answer, with paging for the rest.

The catalogue lists only what the open editor supports, and leaves out writes while **Allow changes** is off.

### Benchmark

Four tasks on one live Design file. Each answer is checked against data read from the file, not graded
by a model.
- **Read the pages.**
- **Export a theme**, following aliases (38 values).
- **Spec a header component** with its tokens.
- **Build a card** on a scratch page, with its fill bound to a variable (12 checks).

The table gives the score and the input tokens for all four tasks together, without cache reads. The AllCrew column is the median of 3 runs, the Traditional MCP column (AllCrew v1.16, one tool per operation) a single run. Method, tasks and how to run it: [bench/README.md](bench/README.md).

| Model | Traditional MCP | AllCrew now |
|---|---|---|
| Claude Sonnet 5.5 | 1.00 · 1,323k | **1.00 · 105k** |
| Claude Haiku 5.5 | 0.92 · 899k | **1.00 · 144k** |
| qwen3.5 9B, local, 32k context | doesn't fit in the context | **1.00 · 145k** |

Claude uses **6–12× fewer tokens** than before, and a 9B model running on a laptop through Ollama
completes every task. For small models, `ALLCREW_MCP_PROFILE=local` also lists eleven common operations as
typed tools, and it scores 1.00 too. The MCP server also accepts the usual slips: params sent as a JSON
string, broken JSON, near-miss names, layout written in node terms.

### AllCrew vs. Figma MCP

The same four tasks against Figma's own MCP server, on a copy of the file in a paid organization. Three runs
each, medians, input tokens without cache reads.

| Model | Figma MCP, remote (`use_figma`) | Figma MCP, local (Dev Mode, desktop app) | AllCrew |
|---|---|---|---|
| Claude Sonnet 5.5 | 0.83 · 919k | 0.24 · 231k | **1.00 · 108k** |
| Claude Haiku 5.5 | 0.77 · 1,469k | 0.17 · 291k | **1.00 · 185k** |

- **Remote Figma MCP** works on its own copy of the document, so it can't see which page the designer has
  open (0.33 on the pages task). Everything else goes through JavaScript the agent writes for `use_figma`,
  which costs 8× the tokens.
- **Local Figma MCP** only reads single nodes. It has no list of variable collections, gives layout as
  generated code rather than properties, and can't write.
- **Both need a paid plan.** On a Starter team the remote server stops at its call limit, and the local one
  needs a seat with Dev Mode. AllCrew works on any plan, with no call limits.

### What else it does

- **Every Figma editor:** typed operations in Design, FigJam, Slides and Buzz, and measurements and code in Dev Mode's code panel.
- **Changes the designer controls.** Separate read and write switches in the panel, one undo step per
  operation, and a log of what the agent did.
- **Version history, comments, and messages** between collaborators and their agents, stored in the file.
- **Guidelines stored in the file** (DESIGN.md, a skill, brand rules), handed to every agent that opens it.
- **Tokens and code for any stack:** CSS, JSON, TS, iOS and Android tokens, React, Django, Tauri, delivered to a folder, git, a PR or npm.
- **No sign-in and no rate limits.** It runs locally on any Figma plan, with no hosted relay and no telemetry.

## Install

1. Download `allcrew-figma-workspace-v<version>.zip` and `SHA256SUMS` from the
   [latest release](https://github.com/mal4i6ka/allcrew-figma-plugin/releases/latest), then check the archive:
   ```bash
   shasum -a 256 -c SHA256SUMS
   ```
2. Unzip it, keeping the folders as they are.
3. In Figma Desktop: **Menu → Plugins → Development → Import plugin from manifest…**, then pick `manifest.json`.
4. Run **AllCrew Figma Workspace** from **Plugins → Development**.

Figma's browser app can't import development plugins. To update, replace the folder with a newer release.
To build from source, run `npm ci && npm run build` and import this checkout's `manifest.json`.

## Connect an agent

```bash
node tools/bridge.mjs                  # the local bridge, 127.0.0.1 only
node tools/mcp.mjs --install claude    # also cursor, windsurf, vscode
```

Open **Agent Listener** in the plugin and pair within five minutes. **Allow reads** and **Allow changes**
start off, and they are remembered per file. Every operation is documented in [agent/README.md](agent/README.md).

| Variable | Effect |
|---|---|
| `ALLCREW_MCP_PROFILE=local` | adds eleven common operations as typed tools, for small local models |
| `ALLCREW_MCP_TOOLS=full` | one typed tool per operation, the traditional way |
| `ALLCREW_MCP_GROUPS=design,variables` | typed tools for the chosen groups only |
| `ALLCREW_CHANNEL_AGENT_FILE` | the default file. Writes to any other file are refused. |

## Export without an agent

Run the plugin in a file with variables. It scans them and offers a package:
- `tokens.css` with one block per theme, plus CSS Modules, `tokens.json` (W3C) and `tokens.ts`;
- iOS and Android colours that follow dark mode;
- `DESIGN.md` and `COMPONENTS.md` for agents.

React, Django and Tauri exports, the design-to-site fidelity check, and delivery to git, pull requests and npm
are described in the [guide](docs/guide.md).

## Documentation

- [Guide](docs/guide.md): the panel, settings, exports, file mail, delivery and deployment.
- [Agent channel](agent/README.md): every operation and the bridge protocol.
- [One plugin, five editors](docs/editors.md).
- [Fidelity check](docs/fidelity.md) and the [delivery receiver](server/README.md).
- [Changelog](CHANGELOG.md).

## Security

The bridge listens only on `127.0.0.1`. Reads and writes have separate switches that start off. Grants
are tied to a random id stamped into the file, never to its name. Treat `~/.allcrew-channel/agent-secret`
and receiver secrets as credentials, and turn writes on only while an automation you mean to run is
running. Trust model and private reports: [SECURITY.md](SECURITY.md). Data handling: [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE) © 2026 Alexander Lugachev.
