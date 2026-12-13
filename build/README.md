# AllCrew Figma Workspace

This ZIP is ready to import. No build, agent or Figma API token is required for local token export.

## Ask an agent to install it

Open the unpacked folder in your agent and say:

> Install AllCrew Figma Workspace from this folder for this agent, following AGENTS.md, including MCP and both skills.

Or, without a download:

> Install AllCrew Figma Workspace from https://github.com/mal4i6ka/allcrew-figma-plugin for this agent, following AGENTS.md, including MCP and both skills.

Use Node.js 22+ for agent setup. The [agent instructions](AGENTS.md) cover safe registration, existing configs and testing. Only you can import the manifest and grant access in Figma.

## Install by hand

1. Download the versioned ZIP and `SHA256SUMS` from the [same release](https://github.com/mal4i6ka/allcrew-figma-plugin/releases/latest). In the download directory run `shasum -a 256 -c SHA256SUMS` or compare `Get-FileHash -Algorithm SHA256` with the matching entry. Stop if they differ.
2. Extract to a permanent folder. Keep `manifest.json`, `dist/code.js` and `dist/ui.html` together in their original locations.
3. In **Figma Desktop** choose **Menu → Plugins → Development → Import plugin from manifest…** and select this folder's `manifest.json`. The browser app cannot import development plugins.
4. Open a file and run **Plugins → Development → AllCrew Figma Workspace**. The plugin scans your variables. Use Settings to choose a preset, then export CSS, JSON, TypeScript, native tokens or a project. Dev Mode also offers code in its code panel. [Product guide](https://github.com/mal4i6ka/allcrew-figma-plugin/blob/main/docs/guide.md).

## Optional local agent connection

From this folder, choose `codex`, `claude-code`, `cursor`, `claude` (Desktop), `windsurf`, `vscode` or `manual`:

```sh
node tools/install.mjs codex           # preview paths and commands
node tools/install.mjs codex --apply   # install missing skills, print the registration plan
```

Follow [AGENTS.md](AGENTS.md) to register `tools/mcp.mjs` with your client. Restart the client and keep `node tools/bridge.mjs` running in a separate terminal. It listens on `127.0.0.1:8788` by default. In **Agent Listener** choose **Pair with bridge** within five minutes. Enable **Allow reads** to inspect the file and **Allow changes** only for requested edits. Recheck access after reopening. **Browser UI mirror** is independent: it mirrors the plugin panel, not an arbitrary web page.

- [Design skill](skills/allcrew-figma-design/SKILL.md): build editable layouts with existing styles, variables and components. Check the rendered result.
- [Reverse-sync skill](skills/allcrew-figma-reverse-sync/SKILL.md): capture a rendered app or story with `tools/dom-capture.mjs`, import editable layers and reconcile scoped changes with the original source.
- [Agent reference](https://github.com/mal4i6ka/allcrew-figma-plugin/blob/main/agent/README.md): operations, bridge protocol and optional REST reads when the plugin is closed. REST needs a separate token; live plugin access does not.
- `tools/receiver.mjs` is only for optional delivery to a configured receiver. See [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md), [LICENSE](LICENSE) and [CHANGELOG.md](CHANGELOG.md).

## Updates and panel size

**Settings → Updates → Check now** checks GitHub Releases. Automatic checking is off by default; enabling it checks at most once per day. A development plugin cannot update itself. Verify and unpack the new release separately. Keep the previous folder until you have switched the manifest and MCP paths, reviewed skill changes and reopened the plugin.

Drag the panel corner to resize (340 × 320 to 1240 × 1200). Double-click the handle to fit the current page's height. The size is saved locally. The browser mirror follows the browser window instead.
