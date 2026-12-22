#!/usr/bin/env node
// Arctist Board MCP server: lets agents read and edit the same per-space kanban markdown
// files Arctist shows in Herdr. Stdlib only, newline-delimited JSON-RPC over stdio.
//
// Env: ARCTIST_VAULT (default ~/Documents/Obsidian Vault/Herdr)
// Board files: <vault>/Boards/<slug>.md

import readline from "node:readline";
import os from "node:os";
import path from "node:path";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { parse, updateAt, moveAt, addFullAt, removeAt } from "../mods/arctist-board/text.js";

const VAULT = (process.env.ARCTIST_VAULT || path.join(os.homedir(), "Documents/Obsidian Vault/Herdr")).replace(/^~(?=\/|$)/, os.homedir());
const BOARDS = path.join(VAULT, "Boards");

const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

async function boardFiles() {
  let names = [];
  try { names = (await readdir(BOARDS)).filter((n) => n.endsWith(".md")); } catch {}
  return names.sort();
}

function titleOf(text) {
  const m = String(text).match(/^#\s+(.+?)\s*$/m);
  return m ? m[1] : "";
}

function cleanTask(t) {
  return { title: t.title, done: t.done, priority: t.priority, agent: t.agent ?? null, description: t.description };
}

// Resolve a board by file name (without .md) or by its heading title (`# ...`), case-insensitive.
async function resolveBoard(name) {
  const files = await boardFiles();
  if (!files.length) throw new Error(`No boards found in ${BOARDS}`);
  const want = String(name ?? "").trim().replace(/\.md$/i, "").toLowerCase();
  if (!want) {
    if (files.length === 1) return files[0];
    throw new Error(`Pass a board name. Available: ${files.map((f) => f.replace(/\.md$/, "")).join(", ")}`);
  }
  for (const f of files) if (f.replace(/\.md$/i, "").toLowerCase() === want) return f;
  for (const f of files) {
    const body = await readFile(path.join(BOARDS, f), "utf8");
    if (titleOf(body).toLowerCase() === want) return f;
  }
  throw new Error(`Board "${name}" not found. Available: ${files.map((f) => f.replace(/\.md$/, "")).join(", ")}`);
}

async function readBoard(name) {
  const file = await resolveBoard(name);
  const full = path.join(BOARDS, file);
  const body = await readFile(full, "utf8");
  return { file, board: file.replace(/\.md$/i, ""), title: titleOf(body), full, body, lines: body.split("\n") };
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
  const exact = all.filter((t) => t.title === want);
  if (exact.length === 1) return exact[0];
  const loose = all.filter((t) => t.title.toLowerCase() === want.toLowerCase());
  if (loose.length === 1) return loose[0];
  if (exact.length > 1 || loose.length > 1) throw new Error(`More than one task is titled "${want}"`);
  throw new Error(`Task "${want}" not found. Tasks: ${all.map((t) => t.title).join(" | ") || "(none)"}`);
}

function findColumn(cols, name) {
  const want = String(name ?? "").trim().toLowerCase();
  const hit = cols.find((c) => c.name.trim().toLowerCase() === want);
  if (!hit) throw new Error(`Column "${name}" not found. Columns: ${cols.map((c) => c.name).join(", ")}`);
  return hit;
}

const tools = [
  {
    name: "arctist_boards",
    description: "List Arctist kanban boards (files in the vault's Boards folder).",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const out = [];
      for (const f of await boardFiles()) {
        const body = await readFile(path.join(BOARDS, f), "utf8");
        out.push({ board: f.replace(/\.md$/i, ""), title: titleOf(body), columns: parse(body).map((c) => ({ name: c.name, tasks: c.tasks.length })) });
      }
      return out;
    },
  },
  {
    name: "arctist_board",
    description: "Read one Arctist board: its columns and tasks (title, done, priority, agent, description).",
    inputSchema: { type: "object", properties: { board: { type: "string", description: "Board file name without .md, or its heading title." } } },
    async run({ board }) {
      const b = await readBoard(board);
      return { board: b.board, title: b.title, columns: parse(b.body).map((c) => ({ name: c.name, tasks: c.tasks.map(cleanTask) })) };
    },
  },
  {
    name: "arctist_get_task",
    description: "Read one task by exact title: column, title, description, priority, agent, done.",
    inputSchema: { type: "object", required: ["task"], properties: { board: { type: "string" }, task: { type: "string" } } },
    async run({ board, task }) {
      const b = await readBoard(board);
      const t = findTask(parse(b.body), task);
      return { board: b.board, ...cleanTask(t), column: t.column };
    },
  },
  {
    name: "arctist_create_task",
    description: "Create a task in a column (default first column, usually 'To do'). Set agent (e.g. claude, codex) to make Arctist run it when moved to Doing; omit for Unassigned.",
    inputSchema: {
      type: "object", required: ["title"],
      properties: {
        board: { type: "string" }, title: { type: "string" }, column: { type: "string" },
        description: { type: "string" }, priority: { type: "string", enum: ["low", "medium", "high"] },
        agent: { type: "string", description: "Agent key from arctist_agents, or omit for Unassigned." },
      },
    },
    async run({ board, title, column, description = "", priority = "medium", agent }) {
      const b = await readBoard(board);
      const cols = parse(b.body);
      const col = column ? findColumn(cols, column) : cols[0];
      if (!col) throw new Error("Board has no columns");
      const next = addFullAt(b.lines, col.name, { title: String(title ?? "").trim(), description, priority, agent: agent || null });
      if (next.length === b.lines.length) throw new Error("Could not add the task");
      await writeBoard(b.full, next.join("\n"));
      return { ok: true, board: b.board, column: col.name, title: String(title).trim(), agent: agent || null };
    },
  },
  {
    name: "arctist_update_task",
    description: "Edit a task by exact title: rename, description, priority, agent (string, or null to unassign), done boolean.",
    inputSchema: {
      type: "object", required: ["task"],
      properties: {
        board: { type: "string" }, task: { type: "string", description: "Current task title." },
        title: { type: "string" }, description: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high"] },
        agent: { type: ["string", "null"] }, done: { type: "boolean" },
      },
    },
    async run({ board, task, title, description, priority, agent, done }) {
      const b = await readBoard(board);
      const found = findTask(parse(b.body), task);
      const next = { done: found.done, priority: found.priority, agent: found.agent, description: found.description };
      if (title !== undefined) next.title = String(title).trim();
      if (description !== undefined) next.description = description;
      if (priority !== undefined) next.priority = priority;
      if (agent !== undefined) next.agent = agent;
      if (done !== undefined) next.done = !!done;
      const out = updateAt(b.lines, found, next);
      await writeBoard(b.full, out.join("\n"));
      return { ok: true, board: b.board, column: found.column, task: { ...cleanTask({ ...found, ...next }) } };
    },
  },
  {
    name: "arctist_move_task",
    description: "Move a task (by exact title) to another column (e.g. Doing, Done). Arctist runs its agent on Doing if one is assigned.",
    inputSchema: { type: "object", required: ["task", "to"], properties: { board: { type: "string" }, task: { type: "string" }, to: { type: "string" } } },
    async run({ board, task, to }) {
      const b = await readBoard(board);
      const cols = parse(b.body);
      const found = findTask(cols, task);
      const target = findColumn(cols, to);
      if (target.name === found.column) return { ok: true, board: b.board, unchanged: true, column: target.name };
      const out = moveAt(b.lines, found, target.index);
      await writeBoard(b.full, out.join("\n"));
      return { ok: true, board: b.board, title: found.title, from: found.column, to: target.name };
    },
  },
  {
    name: "arctist_delete_task",
    description: "Delete a task (by exact title) from the board markdown.",
    inputSchema: { type: "object", required: ["task"], properties: { board: { type: "string" }, task: { type: "string" } } },
    async run({ board, task }) {
      const b = await readBoard(board);
      const found = findTask(parse(b.body), task);
      await writeBoard(b.full, removeAt(b.lines, found).join("\n"));
      return { ok: true, board: b.board, deleted: found.title };
    },
  },
];

async function callTool(name, args) {
  if (name === "arctist_agents") {
    // Optional convenience: report agents known to Herdr's program table when available.
    return [];
  }
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`Unknown tool ${name}`);
  return t.run(args ?? {});
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();
rl.on("line", (line) => { queue = queue.then(() => handle(line)); });

async function handle(line) {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return; }
  const { id, method, params } = msg;
  if (method === "notifications/initialized" || method === "initialized") return;
  if (id === undefined) return;
  try {
    if (method === "initialize") {
      process.stdout.write(JSON.stringify(ok(id, {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "arctist-board", version: "0.1.0" },
      })) + "\n");
    } else if (method === "tools/list") {
      process.stdout.write(JSON.stringify(ok(id, {
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      })) + "\n");
    } else if (method === "tools/call") {
      try {
        const result = await callTool(params?.name, params?.arguments);
        process.stdout.write(JSON.stringify(ok(id, text(result))) + "\n");
      } catch (e) {
        process.stdout.write(JSON.stringify(ok(id, { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true })) + "\n");
      }
    } else if (method === "ping") {
      process.stdout.write(JSON.stringify(ok(id, {})) + "\n");
    } else {
      process.stdout.write(JSON.stringify(fail(id, -32601, `Method not found: ${method}`)) + "\n");
    }
  } catch (e) {
    process.stdout.write(JSON.stringify(fail(id, -32603, String(e?.message ?? e))) + "\n");
  }
}
