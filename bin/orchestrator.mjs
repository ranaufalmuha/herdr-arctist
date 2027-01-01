#!/usr/bin/env node
// orchestrator: delegate work from this chat to worker agents across Herdr spaces.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" });
const runLive = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });

function spaces() {
  return JSON.parse(run("herdr-app", ["ls"])).spaces ?? [];
}

// Projects tracked by the pido mod (shared state), independent of spaces.
function trackedProjects() {
  try {
    const home = process.env.HERDR_APP_HOME || `${process.env.HOME}/.config/herdr-app`;
    const saved = JSON.parse(readFileSync(`${home}/shared.json`, "utf8"))["pido.projects"];
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}

// How to start a project, from its own files (same fallback as the pido mod).
function detectRun(folder) {
  if (!folder) return "";
  try {
    const pkg = JSON.parse(readFileSync(`${folder}/package.json`, "utf8"));
    const script = ["dev", "start", "serve", "preview"].find((s) => pkg.scripts?.[s]);
    if (script) {
      const pm = existsSync(`${folder}/pnpm-lock.yaml`) ? "pnpm"
        : existsSync(`${folder}/yarn.lock`) ? "yarn"
        : (existsSync(`${folder}/bun.lock`) || existsSync(`${folder}/bun.lockb`)) ? "bun"
        : "npm";
      return pm === "npm" ? (script === "start" ? "npm start" : `npm run ${script}`)
        : pm === "bun" ? `bun run ${script}` : `${pm} ${script}`;
    }
  } catch {}
  for (const f of ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]) {
    if (existsSync(`${folder}/${f}`)) return "docker compose up";
  }
  try {
    const m = readFileSync(`${folder}/Makefile`, "utf8").match(/^(dev|run|start):/m);
    if (m) return `make ${m[1]}`;
  } catch {}
  return "";
}

// Every space plus tracked projects that don't map to a space (by id or folder), each with
// `run`: the saved value from the pido project modal, or detected from the project's files.
function projects() {
  const all = spaces();
  const tracked = trackedProjects();
  const withRun = (x, p) => ({ ...x, run: p?.run || x.run || detectRun(x.folder) });
  const merged = all.map((s) => withRun(s, tracked.find((p) => p.id === s.id || (p.folder && s.folder === p.folder))));
  const extra = tracked.filter((p) => !all.some((s) => s.id === p.id || (p.folder && s.folder === p.folder)))
    .map((p) => withRun({ id: p.id, name: p.name, folder: p.folder ?? "", project: true }, p));
  return [...merged, ...extra];
}

function findSpace(target) {
  const all = spaces();
  const byId = all.find((s) => s.id === target || s.id.split("/").pop() === target);
  if (byId) return byId;
  const byName = all.filter((s) => s.name === target);
  if (byName.length) return byName[0];
  const path = target.startsWith("~") ? resolve(process.env.HOME, target.slice(2)) : resolve(target);
  return all.find((s) => s.folder === path);
}

function ensureSpace(target) {
  const space = findSpace(target);
  if (space) return space;
  if (!target.startsWith("/") && !target.startsWith("~") && !target.startsWith(".")) {
    // A pido-tracked project with a folder but no space yet: spawn in its folder.
    const p = trackedProjects().find((x) => x.id === target || x.name === target);
    if (p?.folder) return ensureSpace(p.folder);
    throw new Error(`No space matches "${target}". Try: orchestrator projects`);
  }
  const folder = target.startsWith("~") ? resolve(process.env.HOME, target.slice(2)) : resolve(target);
  const out = JSON.parse(run("herdr-app", ["do", "space.new", "--name", basename(folder), "--folder", folder, "--focus", "false"]));
  if (out.error) throw new Error(out.error);
  return { id: out.space, name: basename(folder), folder };
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "worker";
}

function flag(args, name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

const [cmd, ...args] = process.argv.slice(2);

if (cmd === "projects") {
  const all = projects();
  if (args.includes("--json")) console.log(JSON.stringify(all, null, 2));
  else for (const s of all) console.log([s.id, s.name, s.folder ?? "", s.run ?? "", s.project ? "(project)" : ""].join("\t").replace(/\t+$/, ""));
} else if (cmd === "spawn") {
  const name = flag(args, "name", null);
  const agent = flag(args, "agent", "claude");
  const agentArgs = flag(args, "agent-args", "");
  const fg = args.includes("--fg");
  if (fg) args.splice(args.indexOf("--fg"), 1);
  const [target, ...rest] = args;
  const task = rest.join(" ").trim();
  if (!target || !task) {
    console.error("usage: orchestrator spawn <space|folder> <task> [--name slug] [--agent claude] [--fg]");
    process.exit(1);
  }
  const space = ensureSpace(target);
  const machine = space.id.includes("/") ? space.id.split("/")[0] : null;
  const spaceId = machine ? space.id.slice(machine.length + 1) : space.id;
  const workerName = (name ?? `${slug(space.name)}-${slug(task)}`).slice(0, 32);
  const hcArgs = ["run", "--json", ...(fg ? [] : ["--bg"]), "--name", workerName, "--label", `herdr.space=${spaceId}`];
  if (space.folder) hcArgs.push("--cwd", space.folder);
  if (machine) hcArgs.push("--on", machine);
  hcArgs.push("--", agent, ...(agentArgs ? agentArgs.split(" ") : []), task);
  console.log(run("hc", hcArgs).trim());
} else if (cmd === "workers") {
  const me = process.env.HC_TERMINAL_ID;
  const list = JSON.parse(run("hc", ["ls", "--all", "--json"])).terminals ?? [];
  const kids = new Set([me]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of list) if (t.parent && kids.has(t.parent) && !kids.has(t.address)) { kids.add(t.address); grew = true; }
  }
  const mine = list.filter((t) => kids.has(t.address) && t.address !== me);
  if (args.includes("--json")) console.log(JSON.stringify(mine, null, 2));
  else for (const t of mine) console.log(`${t.address}\t${t.name ?? ""}\t${t.status ?? t.state ?? ""}\tturn ${t.turn ?? 0}\t${t.cwd ?? ""}`);
} else if (cmd === "wait") {
  const mode = args.includes("--any") ? "any" : "all";
  const timeout = flag(args, "timeout", "180");
  runLive("hc", ["wait", "--children", mode, "--timeout", timeout, "--json"]);
} else if (cmd === "read") {
  const [address, lines] = args;
  if (!address) { console.error("usage: orchestrator read <address> [lines]"); process.exit(1); }
  console.log(run("hc", ["read", address, ...(lines ? ["--lines", lines] : [])]));
} else if (cmd === "stop") {
  const [address] = args;
  if (!address) { console.error("usage: orchestrator stop <address>"); process.exit(1); }
  console.log(run("hc", ["kill", address]).trim());
} else if (cmd === "send") {
  const [address, ...rest] = args;
  if (!address || !rest.length) { console.error("usage: orchestrator send <address> <text>"); process.exit(1); }
  console.log(run("hc", ["send", address, rest.join(" ")]).trim());
} else {
  console.log(`usage: orchestrator <command>

  projects [--json]                       list Herdr spaces + pido projects (id, name, folder, run)
  spawn <space|folder> <task> [--name]    start a worker agent in that space
        [--agent claude] [--fg]           (creates the space when given a new folder)
  workers [--json]                        your workers: address, name, status, turn, cwd
  wait [--any] [--timeout sec]            wait until workers stop working (or any news)
  read <address> [lines]                  read a worker's screen
  send <address> <text>                   send text to a worker
  stop <address>                          end a worker`);
  if (cmd) process.exit(1);
}
