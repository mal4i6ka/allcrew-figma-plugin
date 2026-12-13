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

The table compares the traditional ways to give an agent a Figma file with AllCrew. Each cell is
**quality · tokens**:
- **Quality** is the share of checks the answer passed, from 0 to 100%. **100% means every answer was right**;
  anything lower means wrong or missing values.
- **Tokens** are the input tokens for all four tasks together, without cache reads. Fewer is cheaper and faster.

| Model | Traditional MCP | Figma MCP, remote | Figma MCP, local | AllCrew |
|---|---|---|---|---|
| Claude Sonnet 5.5 | 100% · 1,323k | 83% · 919k | 24% · 231k | **100% · 108k** |
| Claude Haiku 5.5 | 92% · 899k | 77% · 1,469k | 17% · 291k | **100% · 185k** |
| qwen3.5 9B, local, 32k context | doesn't fit in the context | — | — | **100% · 145k** |

- **Traditional MCP** is one tool per operation, with every schema listed up front (AllCrew v1.16, a
  single run). The tool list alone is about 70k tokens.
- **Figma MCP, remote** is Figma's hosted server. It works on its own copy of the document, so it can't see
  which page the designer has open, and everything else goes through JavaScript the agent writes for `use_figma`.
- **Figma MCP, local** is the Dev Mode server in the Figma desktop app. It only reads single nodes: no list
  of variable collections, layout as generated code rather than properties, and no writes.
- **Both Figma MCP servers need a paid plan.** On a Starter team the remote one stops at its call limit,
  and the local one needs a seat with Dev Mode. AllCrew works on any plan, with no call limits.

AllCrew is the only one that gets every answer right with every model, and it uses the fewest tokens: 5–12×
fewer than the traditional MCP and 8× fewer than the remote Figma MCP. A 9B model running on a laptop
through Ollama completes every task too. The Figma MCP and Claude AllCrew columns are the median of 3 runs
on a copy of the file in a paid organization. Method, per-task scores and how to run it:
[bench/README.md](bench/README.md).

### What else it does

- **Every Figma editor:** typed operations in Design, FigJam, Slides and Buzz, and measurements and code in Dev Mode's code panel.
- **Changes the designer controls.** Separate read and write switches in the panel, one undo step per
  operation, and a log of what the agent did.
- **Version history, comments, and messages** between collaborators and their agents, stored in the file.
- **Guidelines stored in the file** (DESIGN.md, a skill, brand rules), handed to every agent that opens it.
- **Tokens and code for any stack:** CSS, JSON, TS, iOS and Android tokens, React, Django, Tauri, delivered to a folder, git, a PR or npm.
- **No sign-in and no rate limits.** It runs locally on any Figma plan, with no hosted relay and no telemetry.

## Install

**Ask your agent in one sentence:**

> Install AllCrew Figma Workspace from https://github.com/mal4i6ka/allcrew-figma-plugin for this agent, following AGENTS.md, including MCP and both skills.

The [agent instructions](AGENTS.md) work in the repository and the release ZIP. The agent checks
the files, installs the [design](skills/allcrew-figma-design/SKILL.md) and
[reverse-sync](skills/allcrew-figma-reverse-sync/SKILL.md) skills, configures your MCP client and
starts the local bridge. You import the manifest in **Figma Desktop**, pair and choose permissions.
No Figma token is needed. Use Node.js 22+ for the agent setup.

### Manual install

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

**Русский интерфейс.** В сборке из исходников можно выбрать язык панели: русский или английский.
Выбор сохраняется для пользователя. Он не меняет текст макета, имена слоёв и переменных или язык экспортируемого проекта.

## Connect an agent

From the unpacked ZIP (replace `tools/` with `agent/` in a source checkout):

```bash
node tools/install.mjs cursor           # preview; also codex, claude-code, claude, windsurf, vscode, manual
node tools/install.mjs cursor --apply   # add missing skills, print MCP and bridge instructions
```

Follow [AGENTS.md](AGENTS.md) to register the server using the printed arguments or merge the
entry into your existing config. Restart your agent. In a separate terminal, keep
`node tools/bridge.mjs` running on loopback. The MCP client starts `mcp.mjs`, not the bridge.

Open **Agent Listener** in the plugin and pair within five minutes. Start with **Allow reads**;
enable **Allow changes** only for work you authorize. Check both switches when reopening a file.
Every operation is documented in [agent/README.md](agent/README.md).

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
