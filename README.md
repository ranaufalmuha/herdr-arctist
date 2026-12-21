# Herdr Arctist

Arctist is a Herdr panel mod: per-space notes and a kanban board stored as plain Obsidian markdown in one vault folder, with per-task AI agents that can be started from the board and chatted with from the task drawer.

## Contents

- `mods/arctist/` — the Herdr mod (`main.js`, `text.js`, `mod.json`, icons, tests).
- `mcp/server.mjs` — MCP server (`arctist-board`) so agents can read and edit the same board files.
- `skills/arctist-board/SKILL.md` — skill notes for using the board tools.

## Mod install

```sh
cp -R mods/arctist ~/.config/herdr-app/mods/arctist
herdr-app check ~/.config/herdr-app/mods/arctist
```

In a layout's `panel-body` stack add a block `{ "id": "arctist", "type": "block", "content": { "mod": "arctist" } }`.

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

Tools: `arctist_boards`, `arctist_board`, `arctist_create_task`, `arctist_update_task`, `arctist_move_task`, `arctist_delete_task`.

## Tests

```sh
node mods/arctist/test.mjs
```
