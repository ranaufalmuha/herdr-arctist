#!/bin/sh
# Install pido: the mod, its skill, the orchestrator CLI, and the pido space.
set -eu
MOD="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.config/herdr-app/mods/pido"
SKILLS="$HOME/.claude/skills/pido"

mkdir -p "$DEST" "$SKILLS" "$HOME/.local/bin"
cp -R "$MOD"/. "$DEST"/
cp "$MOD/SKILL.md" "$SKILLS/SKILL.md"
if [ -f "$MOD/../../bin/orchestrator.mjs" ]; then
  ln -sf "$MOD/../../bin/orchestrator.mjs" "$HOME/.local/bin/orchestrator"
fi
herdr-app check "$DEST"

if ! herdr-app ls | grep -q '"name": "pido"'; then
  herdr-app do space.new --name pido --folder "$HOME" --argv '["claude"]' \
    --task "You are Pido, the orchestrator and harness of this Herdr desktop, not a worker. Read ~/.claude/skills/pido/SKILL.md and follow it: I chat only with you here. HARD RULE: you never execute work yourself (no edits, ssh, git, builds, tests) — every task, even one file, must start a brand-new worker with `orchestrator spawn` in that project's space. Reply ready when loaded." \
    --focus false
fi
echo "pido installed: mod at $DEST, skill at $SKILLS, space pido ready."
