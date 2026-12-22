#!/usr/bin/env node
// Arctist Board CLI: the same board operations as the MCP server, for any agent or
// shell (orchestrators, hc children, Claude Code, Codex, Pi, ...).
// Uses the same vault and markdown files as the Arctist Board mod.
//
//   arctist-board boards
//   arctist-board show <board>
//   arctist-board get <board> <task>
//   arctist-board create <board> --column "To do" --title "..." [--description "..."]
//                    [--priority low|medium|high] [--agent claude]
//   arctist-board update <board> <task> [--title ...] [--description ...]
//                    [--priority ...] [--agent claude|none] [--done true|false]
//   arctist-board move <board> <task> <to-column>
//   arctist-board delete <board> <task>
//
// Env: ARCTIST_VAULT (default ~/Documents/Obsidian Vault/Herdr)

import os from "node:os";
import path from "node:path";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { parse, updateAt, moveAt, addFullAt, removeAt } from "../mods/arctist-board/text.js";

const VAULT = (process.env.ARCTIST_VAULT || path.join(os.homedir(), "Documents/Obsidian Vault/Herdr")).replace(/^~(?=\/|$)/, os.homedir());
const BOARDS = path.join(VAULT, "Boards");

const titleOf = (text) => (String(text).match(/^#\s+(.+?)\s*$/m) ?? [])[1] ?? "";
const cleanTask = (t) => ({ title: t.title, done: t.done, priority: t.priority, agent: t.agent ?? null, description: t.description, column: t.column });

async function boardFiles() {
  try { return (await readdir(BOARDS)).filter((n) => n.endsWith(".md")).sort(); } catch { return []; }
}

async function readBoard(name) {
  const files = await boardFiles();
  if (!files.length) throw new Error(`No boards found in ${BOARDS}`);
  const want = String(name ?? "").trim().replace(/\.md$/i, "").toLowerCase();
  if (!want) throw new Error(`Board name required. Available: ${files.map((f) => f.replace(/\.md$/, "")).join(", ")}`);
  let file = files.find((f) => f.replace(/\.md$/i, "").toLowerCase() === want);
  if (!file) {
    for (const f of files) {
      const body = await readFile(path.join(BOARDS, f), "utf8");
      if (titleOf(body).toLowerCase() === want) { file = f; break; }
    }
  }
  if (!file) throw new Error(`Board "${name}" not found. Available: ${files.map((f) => f.replace(/\.md$/, "")).join(", ")}`);
  const full = path.join(BOARDS, file);
  const body = await readFile(full, "utf8");
  return { file, board: file.replace(/\.md$/i, ""), title: titleOf(body), full, lines: body.split("\n"), body };
}

async function writeBoard(full, text) {
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.arctist-tmp`;
  await writeFile(tmp, text, "utf8");
  await rename(tmp, full);
}

function findTask(cols, name) {
  const want = String(name ?? "").trim();
  if (!want) throw new Error("task title is required");
  const all = cols.flatMap((c) => c.tasks.map((t) => ({ ...t, column: c.name })));
  const hit = all.filter((t) => t.title === want);
  if (hit.length === 1) return hit[0];
  const loose = all.filter((t) => t.title.toLowerCase() === want.toLowerCase());
  if (!hit.length && loose.length === 1) return loose[0];
  if (hit.length > 1 || loose.length > 1) throw new Error(`More than one task is titled "${want}"`);
  throw new Error(`Task "${want}" not found. Tasks: ${all.map((t) => t.title).join(" | ") || "(none)"}`);
}

function findColumn(cols, name) {
  const hit = cols.find((c) => c.name.trim().toLowerCase() === String(name ?? "").trim().toLowerCase());
  if (!hit) throw new Error(`Column "${name}" not found. Columns: ${cols.map((c) => c.name).join(", ")}`);
  return hit;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const positional = [], f = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith("--")) {
      const k = rest[i].slice(2);
      const v = rest[i + 1] !== undefined && !rest[i + 1].startsWith("--") ? rest[++i] : "true";
      f[k] = v;
    } else positional.push(rest[i]);
  }
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log("arctist-board boards | show <board> | get <board> <task> | create <board> --title ... [--column] [--description] [--priority] [--agent] | update <board> <task> ... | move <board> <task> <to> | delete <board> <task>");
    return;
  }
  if (cmd === "boards") {
    const out = [];
    for (const file of await boardFiles()) {
      const body = await readFile(path.join(BOARDS, file), "utf8");
      out.push({ board: file.replace(/\.md$/i, ""), title: titleOf(body), columns: parse(body).map((c) => ({ name: c.name, tasks: c.tasks.length })) });
    }
    return console.log(JSON.stringify(out, null, 2));
  }
  if (cmd === "show") {
    const b = await readBoard(positional[0]);
    return console.log(JSON.stringify({ board: b.board, title: b.title, columns: parse(b.body).map((c) => ({ name: c.name, tasks: c.tasks.map((t) => cleanTask({ ...t, column: c.name })) })) }, null, 2));
  }
  if (cmd === "get") {
    const b = await readBoard(positional[0]);
    const t = findTask(parse(b.body), positional[1]);
    return console.log(JSON.stringify(cleanTask(t), null, 2));
  }
  if (cmd === "create") {
    const b = await readBoard(positional[0]);
    const cols = parse(b.body);
    const title = String(f.title ?? positional[1] ?? "").trim();
    if (!title) throw new Error("--title is required");
    const col = f.column ? findColumn(cols, f.column) : cols[0];
    if (!col) throw new Error("Board has no columns");
    const next = addFullAt(b.lines, col.name, { title, description: f.description ?? "", priority: f.priority ?? "medium", agent: f.agent && f.agent !== "none" ? f.agent : null });
    if (next.length === b.lines.length) throw new Error("Could not add task");
    await writeBoard(b.full, next.join("\n"));
    return console.log(JSON.stringify({ ok: true, board: b.board, column: col.name, title, agent: f.agent && f.agent !== "none" ? f.agent : null }));
  }
  if (cmd === "update") {
    const b = await readBoard(positional[0]);
    const found = findTask(parse(b.body), positional[1]);
    const next = { done: found.done, priority: found.priority, agent: found.agent, description: found.description, title: found.title };
    if (f.title !== undefined) next.title = String(f.title).trim();
    if (f.description !== undefined) next.description = f.description;
    if (f.priority !== undefined) next.priority = f.priority;
    if (f.agent !== undefined) next.agent = f.agent === "none" || f.agent === "" || f.agent === "null" ? null : f.agent;
    if (f.done !== undefined) next.done = f.done === "true" || f.done === "yes" || f.done === "1";
    await writeBoard(b.full, updateAt(b.lines, found, next).join("\n"));
    return console.log(JSON.stringify({ ok: true, board: b.board, task: cleanTask({ ...found, ...next }) }));
  }
  if (cmd === "move") {
    const b = await readBoard(positional[0]);
    const cols = parse(b.body);
    const found = findTask(cols, positional[1]);
    const target = findColumn(cols, positional[2]);
    if (target.name === found.column) return console.log(JSON.stringify({ ok: true, unchanged: true, column: target.name }));
    await writeBoard(b.full, moveAt(b.lines, found, target.index).join("\n"));
    return console.log(JSON.stringify({ ok: true, board: b.board, title: found.title, from: found.column, to: target.name }));
  }
  if (cmd === "delete") {
    const b = await readBoard(positional[0]);
    const found = findTask(parse(b.body), positional[1]);
    await writeBoard(b.full, removeAt(b.lines, found).join("\n"));
    return console.log(JSON.stringify({ ok: true, board: b.board, deleted: found.title }));
  }
  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
