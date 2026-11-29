# AllCrew vs. the official Figma MCP server


The two are complementary, and AllCrew is built to work alongside Figma's own server rather
than replace it. Figma's remote MCP is hosted, broad and OAuth-based. Beyond reading Design files,
almost everything it does in a file goes through one tool, `use_figma`, which runs whatever
Plugin API JavaScript the agent writes. AllCrew runs inside the file the designer has open. It
offers typed, schema-checked operations behind switches the designer can see, and it produces
repository-grade output.

**Where AllCrew is ahead:**
- **Figma Buzz**, which Figma's MCP does not cover.
- **Dev Mode** measurements and the React code panel.
- **Typed operations** for FigJam and Slides, where Figma's MCP has only free-form JavaScript.
- **Version history**, **comments** and **messages between collaborators**.
- **Guidelines stored in the file**, handed to every agent that opens it and shipped with the tokens.
- **Code and tokens for any stack:** packaged React, Django, Tauri and token files, … and whatever else an agent builds from `design.ir` and `variables.get`, delivered to git, a pull request, a GitLab merge request or npm.

**Where Figma's MCP is ahead:**
- **Making things:** new files, diagrams, images, code-to-design and Specs.
- **Search** across team libraries.
- **Figma-only products:** Make, shaders, generative plugins and Weave.

✅ a dedicated tool or op · 🟡 possible, but only by writing Plugin API JavaScript in `use_figma`,
or only partly · — not available

## Figma Design

| Capability | Figma MCP | AllCrew |
|---|:-:|:-:|
| Read structure, layout, variables, motion | ✅ | ✅ |
| Read variable-font axes, shaders, vector regions | — | ✅ |
| 3D transforms: read, write, keyframe | 🟡 | ✅ |
| Change layers: typed ops, one undo step each, behind **Allow changes** | 🟡 | ✅ |
| Create components, variants and styles | 🟡 | ✅ |
| Create and bind variables | 🟡 | ✅ |
| Search team libraries | ✅ | 🟡 uses Figma's search |
| Insert library components and styles by key | 🟡 | ✅ |
| Move, duplicate, and copy layers between open files | 🟡 | ✅ reports what did not survive |
| Generate a design from code or HTML | ✅ | — |
| Generate images | ✅ | — |
| Code from a frame | ✅ React + Tailwind reference | ✅ packaged React, Django, Tauri, … any stack the agent builds from `design.ir` (SwiftUI, Compose, React Native) |
| Design tokens | — | ✅ CSS, JSON, TS, iOS, Android, … any format the agent writes from `variables.get` (values, modes, `codeSyntax`) |
| `DESIGN.md` / `COMPONENTS.md` for agents | — | ✅ |
| Guidelines (DESIGN.md, a skill, brand rules) stored in the file | — | ✅ |
| Code Connect mappings | ✅ | ✅ templates and the official CLI |
| Code layers (Figma Make) | ✅ | 🟡 packs the export for Figma's importer |
| Markdown on the canvas | ✅ Specs (beta) | ✅ plain layers, refreshed on export |
| Version history: what changed and who | — | ✅ |
| Comments: read, post, reply | — | ✅ |

## Dev Mode

| Capability | Figma MCP | AllCrew |
|---|:-:|:-:|
| Read the selection for code | ✅ desktop server | ✅ |
| Measurements: read and set | — | ✅ |
| Code in Dev Mode's code panel | 🟡 Code Connect snippets | ✅ React + CSS Modules, in px or rem |
| Agent channel while the code panel is open | — | ✅ |

## FigJam

| Capability | Figma MCP | AllCrew |
|---|:-:|:-:|
| Read a board | ✅ | ✅ |
| Generate a diagram | ✅ | — |
| Stickies, shapes with text, connectors | 🟡 | ✅ |
| Tables, code blocks, link previews | 🟡 | ✅ |
| Timer and who is on the board | 🟡 | ✅ |

## Figma Slides

| Capability | Figma MCP | AllCrew |
|---|:-:|:-:|
| Create a deck file | ✅ | — |
| Screenshots | ✅ | ✅ |
| Slides and rows, placed by position | 🟡 | ✅ |
| Transitions and skipped slides | 🟡 | ✅ |
| Slide grid: read and rearrange | 🟡 | ✅ |

## Figma Buzz

| Capability | Figma MCP | AllCrew |
|---|:-:|:-:|
| Assets: create and set their type | — | ✅ |
| Text and media content: read and fill | — | ✅ |
| Smart resize | — | ✅ |
| Canvas grid: read and rearrange | — | ✅ |

## How it runs

| Capability | Figma MCP | AllCrew |
|---|:-:|:-:|
| No account sign-in or per-seat rate limits | — | ✅ |
| Works on any plan | 🟡 | ✅ |
| Separate read and write switches the designer sees | — | ✅ |
| Operation log of what the agent did | — | ✅ |
| Feed of what happened in the file since the plugin opened | — | ✅ |
| Any panel command from Figma's command bar | — | ✅ |
| Messages between collaborators and their agents, stored in the file | — | ✅ |
| Delivery to a folder, git, a pull request, a GitLab merge request or npm | — | ✅ |
| Design-to-site fidelity check | — | ✅ |
| Custom screens inside the plugin | 🟡 generative plugins | ✅ AllCrew SDK modules, … any screen an agent writes and installs (`modules.schema`, `modules.install`) |
| Make, shaders, Weave | ✅ | — |

AllCrew also relays Figma's **desktop** Dev Mode MCP server through the bridge (`figma.mcp`), so an
agent connected only to AllCrew can still call `get_design_context` or `get_metadata` when Figma
Desktop runs that server and the seat includes Dev Mode.

Official references: [Figma MCP server](https://developers.figma.com/docs/figma-mcp-server/),
[tools](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/) and
[limits](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/).
