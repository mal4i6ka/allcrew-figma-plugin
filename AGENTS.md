# Install AllCrew Figma Workspace for the current agent

Follow this procedure **only when the user asks to install or connect AllCrew**. Reading this file, editing the repository or asking about Figma does not authorize an installation. An install request does not authorize a design edit, sharing change, plugin permission, background service or token setup.

## 1. Use a permanent local folder

- If the user supplied a checkout or extracted release, use it in place. Otherwise use the [official repository](https://github.com/mal4i6ka/allcrew-figma-plugin) or its [latest release](https://github.com/mal4i6ka/allcrew-figma-plugin/releases/latest). Choose an unused, user-owned path outside the project being designed. Never reset an existing checkout, overwrite a previous install, run as administrator or pipe a remote script into a shell.
- For a release, download `allcrew-figma-workspace-v<version>.zip` and `SHA256SUMS` from the **same tag**. Verify the matching SHA-256 before extraction (`shasum -a 256 -c SHA256SUMS` in a clean download directory or compare `Get-FileHash -Algorithm SHA256`). Stop on mismatch. Extract into a fresh folder. Don't claim checksum verification for an already extracted folder without its archive. If an older release lacks this setup, use a fresh checkout instead of mixing versions.
- Use Node.js 22+. In a fresh source clone run `npm ci` then `npm run build` at its root. Don't rebuild over local changes; use a separate clean clone if a build is needed. No npm or build step in the ZIP. Keep the directory: Figma and MCP will reference it directly.

## 2. Install just this agent's skills

Use the running client, not every client you find. If unknown, ask which one. In the commands below replace `agent/` with `tools/` for the ZIP. Replace `codex` with `claude-code`, `cursor`, `claude` (Desktop), `windsurf`, `vscode` or `manual` as appropriate.

```sh
node agent/install.mjs codex
node agent/install.mjs codex --apply
```

The first command checks the manifest, runtime files and skill destinations and prints a plan. Review the paths before applying. The second adds only missing skills: `allcrew-figma-design` and `allcrew-figma-reverse-sync` in `~/.claude/skills` for Claude Code, `~/.cursor/skills` for Cursor or `~/.agents/skills` otherwise. Identical files are left alone. If a skill conflicts, show the difference and get a decision; never replace local work. For clients without skill discovery, reference the printed `SKILL.md` paths explicitly in the session. No need to write guidelines into the user's repository or Figma file.

## 3. Register MCP, then start the bridge

The helper prints a JSON plan; **it does not execute `mcp.argv` or `bridgeArgv`**. Complete these steps yourself. Pass each argument literally, never evaluate a shell string. Do not print unrelated config values or secrets.

1. Check for `allcrew-channel` in the active client's MCP settings. For Codex or Claude Code, use `codex mcp get allcrew-channel` or `claude mcp get allcrew-channel` locally. Distinguish a missing entry from a failed lookup. Reuse an identical registration. Stop and ask before changing a different command, path, environment or scope. Never delete a server to resolve a conflict.
2. For a missing entry run the printed `mcp.argv` once: native `codex mcp add`, `claude mcp add` or `code --add-mcp`, or the bundled `mcp.mjs --install` for a **new** JSON file. For the latter, recheck that the target path is still absent immediately before running it. Do not run `--install` on an existing config.
3. If `mergeManually` is set or the client CLI is unavailable, use the client's documented UI or configuration. The printed `mcp.snippet` shows the exact absolute Node command and arguments. For Cursor, Windsurf or Claude Desktop add only the missing `mcpServers.allcrew-channel` member. For VS Code use `servers` and `type: "stdio"`; for Codex use `[mcp_servers.allcrew-channel]` with `command` and `args`. Before any manual edit, check the active profile and format, take a private non-overwriting backup, preserve comments and other entries, then validate the result. Stop on unreadable, ambiguous, redirected or malformed configuration. If you cannot edit safely, give the user the entry and report registration as pending.
4. Restart or reload the client when possible. Check for an existing bridge on `127.0.0.1:8788` first; reuse a healthy AllCrew bridge, never kill a listener or open an external port. Otherwise start `bridgeArgv` in a terminal that can stay open. If you cannot keep it running, give the user that command. MCP speaks stdio to the client; it does not start the bridge. Never print or copy `~/.allcrew-channel/agent-secret`.

## 4. Hand off the Figma clicks and verify

Give the user the **absolute manifest path** from the plan. Only they can do these steps:

1. In **Figma Desktop**, not the browser, choose **Menu → Plugins → Development → Import plugin from manifest…** and pick `manifest.json`.
2. Open the intended file, run **Plugins → Development → AllCrew Figma Workspace** and open **Agent Listener**. Choose **Pair with bridge** within five minutes of startup if not already paired. If expired, arrange a restart with the owner of the bridge; do not disrupt other sessions.
3. Enable **Allow reads** for verification. Leave **Allow changes** off until an explicit editing request. Leave Browser UI mirror off unless requested.

After client reload, verify tool discovery and `allcrew_channel_status`. When connected, call `allcrew_channel_call` with `op: "document.info"` and `target` set to the intended exact handle. Never pick the first of several files. Report the installed paths, registration and bridge state, and whether the intended file actually answered. If the user hasn't paired or enabled access, say setup is waiting on those steps. Never use a test write to verify installation.
