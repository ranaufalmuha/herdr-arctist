---
name: arctist-board
description: Read and edit the Arctist kanban boards in the Obsidian vault (To do / Doing / Done columns) using the arctist-board MCP tools.
---

# Arctist board

Arctist keeps one markdown board per Herdr space in `~/Documents/Obsidian Vault/Herdr/Boards/<slug>.md`
(or `ARCTIST_VAULT/Boards`). The MCP server `arctist-board` in this repo exposes those boards as tools.

## Tools

- `arctist_boards` — list board files and their column counts.
- `arctist_board { board }` — read columns and tasks (title, done, priority, agent, description).
- `arctist_create_task { board?, column?, title, description?, priority?, agent? }` — add a task.
  `column` defaults to the first column (usually `To do`); pass `Doing` or `Done` to place it there.
  Omit `agent` (or leave it unset) for Unassigned. An agent key such as `claude` or `codex` makes
  Arctist run that agent in the space's current folder when the card is moved to `Doing`.
- `arctist_update_task { board?, task, title?, description?, priority?, agent?, done? }` — edit a task
  by its exact title. `agent: null` unassigns. Priorities: `low`, `medium`, `high`.
- `arctist_move_task { board?, task, to }` — move a task to another column (`To do`, `Doing`, `Done`).
- `arctist_delete_task { board?, task }` — remove a task.

## CLI (any agent or shell)

The same operations work without MCP through `arctist-board` (in `bin/arctist-board.mjs`, linked into `~/.local/bin`):

```sh
arctist-board boards
arctist-board show <board>
arctist-board get <board> "<task>"
arctist-board create <board> --title "..." --column "To do" --description "..." --priority high --agent claude
arctist-board update <board> "<task>" --description "..." --priority low --agent none --done false
arctist-board move <board> "<task>" Doing
arctist-board delete <board> "<task>"
```

## Notes

- Run agents only in project spaces; running from the home folder triggers Claude Code's trust prompt.
- Keep the markdown readable: tasks stay `- [ ] title 🔴/🟡/🔵` with indented description lines and
  optional metadata lines `agent:: <key>`.
- Use `arctist_board` first to see the exact task titles before editing or moving.
