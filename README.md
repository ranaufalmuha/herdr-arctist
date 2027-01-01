# Herdr Arctist

Arctist is a Herdr panel mod: per-space notes and a kanban board stored as plain Obsidian markdown in one vault folder, with per-task AI agents that can be started from the board and chatted with from the task drawer.

## Contents

- `mods/arctist-notes/` — the Herdr Notes mod: one markdown note per space.
- `mods/arctist-board/` — the Herdr Board mod: kanban board, per-task agents and chat drawer.
- `mods/pido/` — the orchestrator and harness, not a worker: shows every space and agent (working / blocked / done / idle), chats with Pido in the `pido` space, and delegates across projects. Install with `sh mods/pido/install.sh`; its skill is `mods/pido/SKILL.md`.
- `mods/arctist-files/` — the one Files panel: Material Icon Theme icons, git state and counts, branch row, search, keyboard nav, date/size column, previews, Claude activity (`bridge.ts`), and opening files in the Editor pane (`open.js`). Merged from cybertron288's `arctist-files` and `filetree` mods (MIT/Apache-2.0).
- `mcp/server.mjs` — MCP server (`arctist-board`) so agents can read and edit the same board files.
- `skills/arctist-board/SKILL.md` — skill notes for using the board tools.
- `bin/orchestrator.mjs` — Pido's CLI: delegate tasks to worker Claude agents in each project's Herdr space (`orchestrator projects|spawn|workers|wait|read|send|stop`).

## Mod install

```sh
cp -R mods/arctist-notes ~/.config/herdr-app/mods/arctist-notes
cp -R mods/arctist-board ~/.config/herdr-app/mods/arctist-board
sh mods/pido/install.sh
cp -R mods/arctist-files ~/.config/herdr-app/mods/arctist-files
herdr-app check ~/.config/herdr-app/mods/arctist-notes
herdr-app check ~/.config/herdr-app/mods/arctist-board

herdr-app check ~/.config/herdr-app/mods/arctist-files
```

In a layout's `panel-body` stack add `{ "id": "pido", "type": "block", "content": { "mod": "pido" } }`, blocks `{ "id": "arctist-notes", "type": "block", "content": { "mod": "arctist-notes" } }` and `{ "id": "arctist-board", "type": "block", "content": { "mod": "arctist-board" } }`.

For a permanent Discord-style right-edge project rail, append to the layout's root `children`: `{ "id": "project-rail", "type": "block", "content": { "mod": "pido", "props": { "railOnly": true } }, "min": 46, "max": 46, "size": { "px": 46 } }`.

The rail lists tracked projects (saved in shared state under `pido.projects`), not only spaces. `+` adds a project by name and optional folder; clicking an initial opens a small modal showing its **How to run** command (saved in the project profile or auto-detected from `package.json` scripts, compose, or a Makefile) and its running local listening hosts (e.g. `http://localhost:3000`, matched by process cwd), plus an optional "Open space" button when a Herdr space exists. `orchestrator projects` merges the same data (including `run`) so Pido and workers know how to start each project.

The vault defaults to `~/Documents/Obsidian Vault/Herdr` and can be changed in the gear settings. Each board file is `Boards/<slug>.md`; each space's file mapping is in Herdr's shared `space.notes`.

## Board behaviour

- Columns come from `## <name>` headings (default `To do`, `Doing`, `Done`).
- Tasks are `- [ ] title 🟡` with indented description lines; priority emoji 🔴 high / 🟡 medium / 🔵 low.
- Optional task metadata lines: `  agent:: <key>` (Unassigned when absent).
- Moving a card into `Doing` starts the assigned agent in that space in a background tab. Unassigned tasks never run.
- Each task has its own agent; the list is detected with Herdr's `knownAgents()` for the space's machine (local or remote) and shown with the program icons from Herdr's table.
- Opening a task shows a drawer: title at top, description, activity/comment composer on the left, and Agent / Move to / Priority / Delete on the right. Comments are sent to the live agent via `hc send`, or start a new agent tab with the task description plus the comment.

## MCP server

Stdlib-only Node ESM server speaking MCP over stdio. It reads/writes the vault's `Boards/*.md` directly, so edits made by an agent show up live in Arctist.

```sh
# register for Claude Code (user scope)
claude mcp add arctist-board --scope user -- node "$PWD/mcp/server.mjs"

# custom vault
ARCTIST_VAULT="/path/to/vault" node mcp/server.mjs
```

Tools: `arctist_boards`, `arctist_board`, `arctist_get_task`, `arctist_create_task`, `arctist_update_task`, `arctist_move_task`, `arctist_delete_task`.

Any agent with shell access can use the same operations through `bin/arctist-board.mjs` (symlinked as `arctist-board`): `boards`, `show`, `get`, `create`, `update`, `move`, `delete`.

## Credits


- `mods/arctist-files/` — merge of `arctist-files` and `filetree` by [cybertron288](https://github.com/cybertron288/herdr-mods), based on Herdr's shipped `files` mod (Apache-2.0, https://github.com/herdrdev/herdr-app); `filetree` is a port of claude-code-filetree by Kurt Buhler (MIT).
- File and folder icons: [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) 5.40.0, © 2025 Material Extensions, MIT. Licence text: `mods/arctist-files/LICENSE-material-icon-theme.txt`.
- Chevron icons: Lucide (ISC).

## Tests

```sh
node mods/arctist-board/test.mjs
```
