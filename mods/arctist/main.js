// Arctist: per-space notes plus a task board, both plain Obsidian markdown in one
// vault folder. The vault is the source of truth; this panel is a fast view/editor.
// Notes = one free markdown file, Board = one kanban file (columns stacked, tasks
// draggable). Clicking a task opens this same mod as a dialog to edit it.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Editor, EditorState, Input, InputState, Textarea, TextareaState } from "gpui-base";
import {
  spaces, theme, shared, setShared, readTextFile, writeTextFile, exec,
  appHome, home, watchFolder, notify, checking, settings, window, pickFolder,
  props, openOverlay, closeOverlay, knownAgents, run, agents, hc,
} from "herdr";
import * as fs from "fs/promises";
import { slug, parse, toggleAt, moveAt, addAt, addFullAt, removeAt, updateAt } from "./text.js";

const DEFAULT_VAULT = "~/Documents/Obsidian Vault/Herdr";
// Dropping a task into this column (case-insensitive) starts its agent in the space,
// only when the task has run:: true (off by default) and an agent:: chosen.
const AGENT_TRIGGER = "doing";
const notesTemplate = (name) => `# ${name}\n\n`;
const boardTemplate = (name) => `# ${name}\n\n## To do\n\n## Doing\n\n## Done\n`;

const expand = (path) => (path.startsWith("~/") ? `${home()}/${path.slice(2)}` : path);
const base = (path) => path.split("/").pop();
const vaultName = (path) => (path.slice(0, path.lastIndexOf("/")).split("/").pop() || "vault");
const empty = () => ({ path: null, text: "", dirty: false, saving: false, ticking: false, due: 0 });

// Priority as a colour, never a label: red / yellow / blue from the theme's ANSI set.
const PRIORITY_ANSI = { high: "ansi1", medium: "ansi3", low: "ansi4" };
const prioColor = (t, priority) => t[PRIORITY_ANSI[priority] ?? "ansi3"];

// Design tokens borrowed from Hermes Kanban (ui.js): state tones from the theme's ANSI set, tinted layers,
// a segmented control and the column dot color.
const tones = (t) => ({ red: t.ansi1 ?? t.blocked, green: t.ansi2 ?? t.done, yellow: t.ansi3 ?? t.working,
  blue: t.ansi4 ?? t.accent, magenta: t.ansi5 ?? t.accent });
const alpha = (color, a) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? `${color}${a}` : color);
const columnTone = (name, t) => {
  const k = name.trim().toLowerCase(), c = tones(t);
  if (/done|selesai|complete/.test(k)) return t.dim;
  if (/doing|progress|running|wip/.test(k)) return c.green;
  if (/block|review|wait|hold/.test(k)) return c.red;
  return t.muted;
};
const PRIO_LABEL = { high: "High", medium: "Med", low: "Low" };
// Icons from Hermes Kanban (Lucide, ISC; see icons/LICENSE), drawn with the theme ink.
const icon = (name, size, color) => svg(`mods/arctist/icons/${name}.svg`).size(size).flex_none().text_color(color);

async function read(path) {
  try { return await readTextFile(path); } catch { return null; }
}

async function ensureDir(dir) {
  await exec("mkdir", ["-p", dir]);
}

// Temp under the app's own folder, then copy in and rename inside the vault: the
// note is never half-written and Syncthing never sees a partial file.
async function writeNote(path, text) {
  await ensureDir(path.slice(0, path.lastIndexOf("/")));
  const tmp = `${appHome()}/data/arctist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.md`;
  await writeTextFile(tmp, text, null);
  await exec("cp", [tmp, `${path}.arctist-tmp`]);
  await exec("mv", [`${path}.arctist-tmp`, path]);
  await exec("rm", ["-f", tmp]);
}

export default class Arctist extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.create) {
      // New-task dialog: styled after Hermes Kanban's create overlay, same overlay frame as the task drawer.
      this.create = p.create;
      this.column = p.create.column;
      this.createPath = p.create.path;
      this.cAgents = p.create.agents ?? [];
      this.cTitle = InputState.new({ placeholder: "What should be done?" });
      this.cTitle.on("change", (_e, cx) => { const any = Boolean(this.cTitle.value().trim()); if (any !== this.cTyped) { this.cTyped = any; cx.notify(); } });
      this.cTitle.on("submit", (_e, cx) => this.createTask(cx));
      this.cDesc = TextareaState.new({ placeholder: "Description (optional)", rows: 5 });
      this.cDesc.set_auto_grow(5, 12);
      this.cDesc.on("submit", (e, cx) => { if (e.secondary) this.createTask(cx); });
      this.cPriority = "medium";
      this.cAgent = null;
      this.cBusy = false;
      this.cError = null;
      this.cTyped = false;
      if (!checking()) this.cTitle.focus();
      return;
    }
    if (p.task) {
      // Dialog copy: edit one task, then close.
      this.task = p.task;
      this.titleInput = InputState.new({ value: p.task.title });
      this.descInput = TextareaState.new({ value: p.task.description ?? "", rows: 5 });
      this.priority = p.task.priority ?? "medium";
      this.agent = p.task.agent ?? null;
      this.agents = p.agents ?? [];
      this.runKey = p.runKey ?? null;
      this.spaceId = p.spaceId ?? null;
      this.column = p.column ?? "";
      this.confirmDelete = false;
      this.chatError = null;
      this.columns = p.columns ?? [];
      this.promptInput = TextareaState.new({ placeholder: "Leave a comment", rows: 3 });
      this.promptInput.set_auto_grow(3, 10);
      this.promptInput.on("submit", (e, cx) => { if (e.secondary) this.sendChat(cx); });
      this.error = null;
      return;
    }

    this.vault = expand(DEFAULT_VAULT);
    this.tab = "notes";
    this.space = null;
    this.notes = { ...empty(), editor: null };
    this.board = empty();
    this.error = null;
    this.loading = null;
    this.showSettings = false;
    this.adding = null;       // column name whose "+" row is open
    this.confirmed = null;    // task awaiting delete confirmation
    this.drag = null;         // { task, from } while dragging
    this.over = null;         // column name under the pointer
    this.seenConflict = new Set();
    this.agents = [];
    this.agentsFor = undefined;
    this.filter = { state: "all", q: "" };
    this.searchInput = InputState.new({ placeholder: "Search tasks" });
    this.searchInput.on("change", (_e, cx) => { this.filter.q = this.searchInput.value(); cx.notify(); });
    this.vaultInput = InputState.new({ value: this.vault });
    this.vaultInput.on("submit", (_e, cx) => this.saveVault(cx));
    this.taskInput = InputState.new({ placeholder: "New task" });
    this.taskInput.on("submit", (_e, cx) => this.addTask(cx));
    this.loadConfig(cx);
    this.load(cx);
    this.watch(cx);
  }

  loadConfig(cx) {
    cx.spawn(async (cx) => {
      const raw = await read(`${appHome()}/arctist.json`);
      let cfg = {};
      try { cfg = raw ? JSON.parse(raw) : {}; } catch {}
      const vault = cfg.vault;
      if (typeof vault === "string" && vault && expand(vault) !== this.vault) {
        this.vault = expand(vault);
        this.vaultInput.set_value(vault);
        this.reset();
        this.space = null;
        this.load(cx);
        this.watch(cx);
      }
      cx.notify();
    });
  }

  // Agents people can start here (Herdr's own detection: programs.json run entries + built-ins,
  // installed check through the shell agents start in, on this space's machine), with their icons.
  loadAgents(cx, machine = null) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      let list = [];
      try {
        list = (await knownAgents({ on: machine })).filter((a) => a.installed && Array.isArray(a.run) && a.run.length)
          .map((a) => ({ key: a.key, name: a.name, icon: a.icon ?? null, tint: !!a.tint, tile: a.tile ?? null, color: a.color ?? null, run: a.run }));
      } catch {}
      if (this.agentsFor !== machine) return;
      this.agents = list;
      cx.notify();
    });
  }

  agentGlyph(a, size, t) {
    if (!a) return div().w(size).h(size).flex_none();
    const pic = a.icon
      ? (a.tint ? svg(a.icon).size(size).flex_none().text_color(a.color ?? t.foreground) : image(a.icon).w(size).h(size).flex_none())
      : div().size(size).flex().items_center().justify_center().text_size(Math.max(9, size - 3)).text_color(t.muted)
          .child((a.name ?? "?").slice(0, 1).toUpperCase());
    return a.tile
      ? h_flex().size(size + 4).flex_none().items_center().justify_center().rounded(5).bg(a.tile).child(pic)
      : h_flex().size(size).flex_none().items_center().justify_center().child(pic);
  }

  agentProps() {
    return this.agents.map((a) => ({ key: a.key, name: a.name, icon: a.icon, tint: a.tint, tile: a.tile, color: a.color }));
  }

  agentName(key, list = this.agents) {
    return list.find((a) => a.key === key)?.name ?? key;
  }

  activeSpace() {
    return spaces().find((s) => s.active) ?? null;
  }

  // Stable file per space: its id maps to a slug, so a rename keeps the file.
  fileOf(space) {
    const map = shared("space.notes") ?? {};
    const want = slug(space.name, space.id);
    let name = map[space.id];
    // Heal an early placeholder ("space-abcd") once, now that the space has a name.
    if (!name || (name === `space-${space.id.slice(-4)}` && want !== name)) {
      const taken = new Set(Object.values(map));
      name = taken.has(want) ? `${want}-${space.id.slice(-4)}` : want;
      setShared("space.notes", { ...map, [space.id]: name });
    }
    return name;
  }

  paths(space) {
    const name = this.fileOf(space);
    return { notes: `${this.vault}/Notes/${name}.md`, board: `${this.vault}/Boards/${name}.md` };
  }

  // Path inside the vault, for settings.
  rel(path) {
    return path ? path.slice(this.vault.length + 1) : "";
  }

  reset() {
    this.notes.editor?.release();
    this.notes = { ...empty(), editor: null };
    this.board = empty();
    this.error = null;
    this.adding = null;
    this.confirmed = null;
    this.drag = null;
    this.over = null;
  }

  show() {
    const id = this.activeSpace()?.id ?? null;
    if (id === this.space) return;
    this.space = id;
    this.reset();
    this.tab = (shared("arctist.tab") ?? {})[id] ?? "notes";
  }

  load(cx) {
    this.show();
    const space = this.activeSpace();
    if (!space) return;
    const want = this.paths(space);
    if (this.loading === want.notes) return;
    this.loading = want.notes;
    cx.spawn(async (cx) => {
      try {
        const [nt, bt] = await Promise.all([read(want.notes), read(want.board)]);
        const now = this.activeSpace();
        if (!now || this.paths(now).notes !== want.notes) return;
        this.notes.path = want.notes;
        this.notes.text = nt ?? notesTemplate(now.name);
        this.board.path = want.board;
        this.board.text = bt ?? boardTemplate(now.name);
        try { this.mountNotes(); } catch (e) { this.error = `Cannot render note: ${e?.message ?? e}`; }
        // Files appear on first edit, not on first visit: no empty stubs in the vault.
        this.conflicts(cx);
      } finally {
        if (this.loading === want.notes) this.loading = null;
        cx.notify();
      }
    });
  }

  mountNotes() {
    this.notes.editor?.release();
    const t = theme();
    const editor = EditorState.new({
      language: "markdown", value: this.notes.text, soft_wrap: true, font_family: settings().font_family,
      syntax: { heading: t.foreground, strong: t.foreground, emphasis: t.foreground, code: t.ansi2, quote: t.dim, list: t.ansi4, link: t.ansi4 },
    });
    editor.on("change", (_e, cx) => {
      this.notes.text = editor.value();
      this.notes.dirty = true;
      cx.notify();
      this.queue("notes", cx);
    });
    this.notes.editor = editor;
  }

  reload(cx) {
    const space = this.activeSpace();
    if (!space || this.showSettings) return;
    const want = this.paths(space);
    cx.spawn(async (cx) => {
      const [nt, bt] = await Promise.all([read(want.notes), read(want.board)]);
      const now = this.activeSpace();
      if (!now || this.paths(now).notes !== want.notes) return;
      if (nt !== null && this.notes.path === want.notes && !this.notes.dirty && nt !== this.notes.text) {
        this.notes.text = nt;
        this.mountNotes();
        cx.notify();
      }
      if (bt !== null && this.board.path === want.board && !this.board.dirty && bt !== this.board.text) {
        this.board.text = bt;
        cx.notify();
      }
    });
  }

  save(which, cx) {
    const f = this[which];
    if (!f.path || f.saving || !f.dirty) return;
    f.saving = true;
    const path = f.path, text = f.text;
    cx.spawn(async (cx) => {
      try {
        await writeNote(path, text);
        if (f.path === path && f.text === text) f.dirty = false;
        this.error = null;
      } catch (e) {
        this.error = `Cannot save: ${e?.message ?? e}`;
      } finally {
        f.saving = false;
        if (f.dirty) this.queue(which, cx);
        cx.notify();
      }
    });
  }

  // Debounced: type freely, one write after the pause.
  queue(which, cx) {
    const f = this[which];
    f.due = Date.now() + 1200;
    if (f.saving || f.ticking) return;
    f.ticking = true;
    const tick = (cx) => {
      if (f.saving || !f.dirty) { f.ticking = false; return; }
      if (Date.now() >= f.due) { f.ticking = false; this.save(which, cx); }
      else cx.timer.after(400, tick);
    };
    cx.timer.after(400, tick);
  }

  conflicts(cx) {
    cx.spawn(async (cx) => {
      const names = [];
      for (const dir of [this.vault, `${this.vault}/Notes`, `${this.vault}/Boards`]) {
        try { names.push(...(await fs.readdir(dir)).filter((n) => n.includes(".sync-conflict-"))); } catch {}
      }
      const fresh = names.find((n) => !this.seenConflict.has(n));
      if (!fresh) return;
      this.seenConflict.add(fresh);
      notify({ title: "Sync conflict", body: fresh, level: "blocked" });
      cx.notify();
    });
  }

  watch(cx) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      const dir = this.vault;
      try { await ensureDir(dir); } catch { return; }
      for (;;) {
        try { await watchFolder(dir); } catch { cx.timer.after(5000, () => cx.notify()); return; }
        if (dir !== this.vault) return;
        this.reload(cx);
      }
    });
  }

  setTab(tab, cx) {
    this.tab = tab;
    this.showSettings = false;
    this.adding = null;
    setShared("arctist.tab", { ...(shared("arctist.tab") ?? {}), [this.space]: tab });
    if (tab === "notes") this.notes.editor?.focus();
    cx.notify();
  }

  reveal(cx) {
    const space = this.activeSpace();
    if (!space) return;
    const file = `${base(this.vault)}/${this.rel(this.paths(space).notes).replace(/\.md$/, "")}`;
    const uri = `obsidian://open?vault=${encodeURIComponent(vaultName(this.vault))}&file=${encodeURIComponent(file)}`;
    const opener = window()?.platform === "macos" ? "open" : "xdg-open";
    cx.spawn(async () => { try { await exec(opener, [uri]); } catch {} });
  }

  // ---- board -------------------------------------------------------------

  // Board edits change lines only: the rest of the file stays byte-identical.
  editBoard(transform, cx) {
    this.board.text = transform(this.board.text.split("\n")).join("\n");
    this.board.dirty = true;
    this.confirmed = null;
    this.queue("board", cx);
    cx.notify();
  }

  toggle(task, cx) {
    this.editBoard((lines) => toggleAt(lines, task), cx);
  }

  // Drop: `task` is a snapshot from the drag; find it again by index and title.
  drop(column, cx) {
    const drag = this.drag;
    this.drag = null;
    this.over = null;
    if (!drag || !column || column === drag.from) { cx.notify(); return; }
    const cols = parse(this.board.text);
    const task = cols.flatMap((c) => c.tasks).find((x) => x.index === drag.task.index && x.title === drag.task.title);
    const to = cols.find((c) => c.name === column);
    if (task && to) {
      this.editBoard((lines) => moveAt(lines, task, to.index), cx);
      if (to.name.trim().toLowerCase() === AGENT_TRIGGER && !task.done && task.agent) this.startAgent(task, cx);
    } else cx.notify();
  }

  // Move to Doing (task has run:: true): start the task's own agent in this space, in a background tab.
  startAgent(task, cx, extra = null) {
    const space = this.activeSpace();
    if (!space) return;
    const agent = this.agents.find((a) => a.key === task.agent);
    if (!agent) {
      notify({ title: "Arctist", body: "This task runs on move, but has no agent chosen. Open it and pick one.", level: "warning" });
      return;
    }
    const key = `${space.id}::${task.title}`;
    const before = new Set(agents().map((a) => a.address));
    const base = [task.title, task.description].filter(Boolean).join("\n\n");
    const prompt = extra ? `${base}\n\n${extra}` : base;
    try {
      run("tab.new", { space: space.id, name: task.title, argv: agent.run, task: prompt, focus: false });
      this.trackRun(key, space.id, before, cx);
      this.pushChat(key, { who: "system", text: `${extra ? "Started" : "Started"} ${agent.name}${extra ? " with your prompt" : ""}`, at: Date.now() });
      notify({ title: "Agent started", body: `${agent.name} · ${task.title}`, level: "success" });
    } catch (e) {
      notify({ title: "Cannot start agent", body: String(e?.message ?? e), level: "error" });
    }
  }

  // The launched agent reports itself shortly after tab.new; remember its address for chat.
  trackRun(key, spaceId, before, cx) {
    cx.spawn(async (cx) => {
      for (const ms of [300, 700, 1500, 3000]) {
        await cx.sleep(ms);
        const fresh = agents().filter((a) => a.space === spaceId && !before.has(a.address));
        if (!fresh.length) continue;
        setShared("arctist.runs", { ...(shared("arctist.runs") ?? {}), [key]: { address: fresh[0].address, at: Date.now() } });
        cx.notify();
        return;
      }
    });
  }

  pushChat(key, msg) {
    if (!key) return;
    const all = shared("arctist.chats") ?? {};
    setShared("arctist.chats", { ...all, [key]: [...(all[key] ?? []), msg].slice(-50) });
  }

  // Move to (Hermes viewer's Move to): save pending edits, move the block; Doing + an agent starts it.
  moveTo(column, cx) {
    const p = props().task;
    if (!column || column === this.column) return;
    const next = {
      title: this.titleInput.value().trim() || p.title, done: p.done, priority: this.priority,
      agent: this.agent || null, run: false, description: this.descInput.value(),
    };
    const spaceId = this.spaceId;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(p.path);
        const lines = String(text ?? "").split("\n");
        const found = parse(text).flatMap((c) => c.tasks).find((x) => x.index === p.index);
        if (!found) throw new Error("This task moved. Close and open it again.");
        let out = updateAt(lines, found, next);
        const cols = parse(out.join("\n"));
        const moved = cols.flatMap((c) => c.tasks).find((x) => x.index === found.index);
        const target = cols.find((c) => c.name === column);
        if (!moved || !target) throw new Error("This task moved. Close and open it again.");
        out = moveAt(out, moved, target.index);
        await writeNote(p.path, out.join("\n"));
        if (column.trim().toLowerCase() === AGENT_TRIGGER && !next.done && next.agent) {
          const agent = this.agents.find((a) => a.key === next.agent);
          if (agent && spaceId) {
            const key = `${spaceId}::${next.title}`;
            const before = new Set(agents().map((a) => a.address));
            run("tab.new", { space: spaceId, name: next.title, argv: agent.run, task: [next.title, next.description].filter(Boolean).join("\n\n"), focus: false });
            this.trackRun(key, spaceId, before, cx);
            this.pushChat(key, { who: "system", text: `Started ${agent.name}`, at: Date.now() });
            notify({ title: "Agent started", body: `${agent.name} · ${next.title}`, level: "success" });
          }
        }
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  // Chat/composer: send a comment to the live agent (hc send), or start a fresh one with task + comment.
  sendChat(cx) {
    const text = this.promptInput.value().trim();
    const key = this.runKey, spaceId = this.spaceId;
    if (!text || !key) return;
    this.promptInput.set_value("");
    this.chatError = null;
    const runInfo = (shared("arctist.runs") ?? {})[key];
    const live = runInfo ? agents().find((a) => a.address === runInfo.address) : null;
    const push = (msg) => { const all = shared("arctist.chats") ?? {}; setShared("arctist.chats", { ...all, [key]: [...(all[key] ?? []), msg].slice(-50) }); };
    push({ who: "you", text, at: Date.now() });
    cx.spawn(async (cx) => {
      if (live) {
        try { await hc(["send", live.address, text]); } catch (e) { this.chatError = String(e?.message ?? e); }
        cx.notify();
        return;
      }
      const p = props().task;
      const agent = this.agents.find((a) => a.key === (this.agent || p.agent));
      if (!agent) { this.chatError = "Pick an agent for this task first."; cx.notify(); return; }
      if (!spaceId) { this.chatError = "No space to run in."; cx.notify(); return; }
      const before = new Set(agents().map((a) => a.address));
      try {
        run("tab.new", { space: spaceId, name: p.title, argv: agent.run, task: [p.title, p.description, text].filter(Boolean).join("\n\n"), focus: false });
        push({ who: "system", text: `Started ${agent.name} in a new tab`, at: Date.now() });
        for (const ms of [300, 700, 1500, 3000]) {
          await cx.sleep(ms);
          const fresh = agents().filter((a) => a.space === spaceId && !before.has(a.address));
          if (fresh.length) { setShared("arctist.runs", { ...(shared("arctist.runs") ?? {}), [key]: { address: fresh[0].address, at: Date.now() } }); break; }
        }
      } catch (e) { this.chatError = String(e?.message ?? e); }
      cx.notify();
    });
  }

  remove(task, cx) {
    const key = `${task.index}:${task.title}`;
    if (this.confirmed !== key) { this.confirmed = key; cx.notify(); return; }
    this.editBoard((lines) => removeAt(lines, task), cx);
  }

  openCreate(column) {
    if (!this.board.path) return;
    const space = this.activeSpace();
    openOverlay({
      mod: "arctist", kind: "dialog", width: 560, height: 600,
      props: {
        create: { column, path: this.board.path, spaceId: space?.id ?? null, spaceName: space?.name ?? "",
          agents: this.agentProps() },
      },
    });
  }

  addTask(cx) {
    const text = this.taskInput.value().trim();
    const column = this.adding;
    if (!text || !column) { this.taskInput.set_value(""); cx.notify(); return; }
    this.taskInput.set_value("");
    this.editBoard((lines) => addAt(lines, column, text), cx);
    this.taskInput.focus();
  }

  openTask(task, column = "") {
    if (!this.board.path) return;
    const spaceId = this.activeSpace()?.id ?? null;
    openOverlay({
      mod: "arctist", kind: "dialog", width: 1080, height: 800,
      props: {
        task: { path: this.board.path, index: task.index, title: task.title, done: task.done, priority: task.priority, agent: task.agent, autorun: task.autorun, description: task.description },
        agents: this.agentProps(),
        runKey: spaceId ? `${spaceId}::${task.title}` : null, spaceId, column,
        columns: parse(this.board.text).map((c) => c.name),
      },
    });
  }

  async taskFile() {
    const p = props().task;
    const text = await read(p.path);
    const lines = String(text ?? "").split("\n");
    const all = parse(text).flatMap((c) => c.tasks);
    return { p, lines, found: all.find((x) => x.index === p.index) ?? null };
  }

  saveTask(cx) {
    cx.spawn(async (cx) => {
      try {
        const { p, lines, found } = await this.taskFile();
        if (!found) throw new Error("This task moved. Close and open it again.");
        const next = {
          title: this.titleInput.value().trim() || found.title,
          done: found.done, priority: this.priority, agent: this.agent || null, run: false,
          description: this.descInput.value(),
        };
        await writeNote(p.path, updateAt(lines, found, next).join("\n"));
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = `Cannot save the task: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  deleteTask(cx) {
    cx.spawn(async (cx) => {
      try {
        const { p, lines, found } = await this.taskFile();
        if (!found) throw new Error("This task moved. Close and open it again.");
        await writeNote(p.path, removeAt(lines, found).join("\n"));
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = `Cannot delete the task: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  saveVault(cx) {
    const raw = this.vaultInput.value().trim();
    if (!raw) return;
    const vault = expand(raw);
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(`${appHome()}/arctist.json`, JSON.stringify({ vault: raw }, null, 2), null);
      } catch (e) {
        this.error = `Cannot save settings: ${e?.message ?? e}`;
        cx.notify();
        return;
      }
      this.vaultInput.set_value(raw);
      this.showSettings = false;
      if (vault !== this.vault) {
        this.vault = vault;
        this.reset();
        this.space = null;
        this.load(cx);
        this.watch(cx);
      }
      cx.notify();
    });
  }

  chooseVault(cx) {
    cx.spawn(async (cx) => {
      let dir = null;
      try { dir = await pickFolder({ prompt: "Arctist vault folder" }); } catch {}
      if (dir) { this.vaultInput.set_value(dir); this.saveVault(cx); }
      cx.notify();
    });
  }

  // ---- views -------------------------------------------------------------

  button(id, label, onClick, t, { primary = false, tone = null } = {}) {
    const fill = tone ?? (primary ? t.accent : null);
    const ink = fill ? (tone ? t.background : t.accent_foreground ?? t.background) : t.foreground;
    return h_flex().id(id).h(26).px(10).gap(4).flex_none().items_center().rounded(7).cursor_pointer()
      .bg(fill ?? alpha(t.background, "00")).border_1().border_color(fill ?? t.border).text_size(12).font_medium().text_color(ink)
      .hover((s) => s.bg(fill ? alpha(fill, "dd") : t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick).child(label);
  }

  segmented(id, items, value, t, onPick) {
    return h_flex().id(id).flex_none().gap(1)
      .children(items.map(([key, label]) => {
        const on = key === value;
        return h_flex().id(`${id}-${key}`).h(22).px(8).items_center().rounded(6).text_size(12).cursor_pointer()
          .bg(on ? t.selected : alpha(t.background, "00")).text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(on ? t.selected : t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { onPick(key); cx.notify(); }).child(label);
      }));
  }

  prioChip(label, t) {
    return h_flex().h(18).px(6).flex_none().items_center().rounded(9).border_1().border_color(t.border)
      .text_size(11).text_color(t.muted).child(label);
  }

  runBadge(task, t) {
    if (!task.agent) return div();
    const c = tones(t);
    const a = this.agents.find((x) => x.key === task.agent);
    return h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(9)
      .bg(alpha(c.blue, "1f")).text_size(10.5).text_color(c.blue)
      .child("▶").child(this.agentGlyph(a, 11, t)).child(a?.name ?? task.agent);
  }

  chips(t) {
    return h_flex().h(34).flex_none().px(12).gap(4).items_center().border_b(1).border_color(t.border)
      .children(["notes", "board"].map((tab) => h_flex().id(`arctist-${tab}`).h(24).px(9).items_center().rounded(6)
        .text_size(12).bg(!this.showSettings && this.tab === tab ? t.selected : t.chrome)
        .text_color(!this.showSettings && this.tab === tab ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => this.setTab(tab, cx))
        .child(tab === "notes" ? "Notes" : "Board")))
      .child(div().flex_1())
      .child(div().id("arctist-gear").size(24).flex_none().flex().items_center().justify_center()
        .rounded(6).text_size(13).text_color(this.showSettings ? t.foreground : t.muted)
        .bg(this.showSettings ? t.hover : t.chrome).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.showSettings = !this.showSettings; cx.notify(); })
        .child(icon("settings", 14, this.showSettings ? t.foreground : t.muted)));
  }

  settings(t, space) {
    const paths = space ? this.paths(space) : null;
    const conflicts = [...this.seenConflict];
    return v_flex().flex_1().min_h(0).p(12).gap(10).overflow_y_scrollbar().children([
      div().text_size(11).text_color(t.dim).child("VAULT"),
      Input.new(this.vaultInput).h(28).px(8).rounded(6).bg(t.input).border_1().border_color(t.border)
        .text_size(12).text_color(t.foreground),
      h_flex().gap(6).children([
        this.button("arctist-choose", "Choose…", (_e, cx) => this.chooseVault(cx), t),
        this.button("arctist-use", "Use this folder", (_e, cx) => this.saveVault(cx), t),
      ]),
      div().text_size(11).text_color(t.dim).child("FILES FOR THIS SPACE"),
      paths
        ? v_flex().gap(3).children([
            h_flex().gap(6).child(div().w(44).flex_none().text_size(12).text_color(t.muted).child("Notes"))
              .child(div().flex_1().min_w(0).truncate().text_size(12).child(this.rel(paths.notes))),
            h_flex().gap(6).child(div().w(44).flex_none().text_size(12).text_color(t.muted).child("Board"))
              .child(div().flex_1().min_w(0).truncate().text_size(12).child(this.rel(paths.board))),
          ])
        : div().text_size(12).text_color(t.dim).child("No space shown"),
      div().text_size(11).text_color(t.dim).child("SYNC"),
      div().text_size(12).text_color(t.muted)
        .child(`Plain markdown in ${base(this.vault)}. Any folder sync (Syncthing, Obsidian Sync) carries it to your other devices.`),
      conflicts.length
        ? div().text_size(12).text_color(t.blocked).child(`${conflicts.length} sync conflict file(s): ${conflicts.join(", ")}`)
        : div().text_size(12).text_color(t.dim).child(this.seenConflict.size ? "No new conflicts" : "No conflicts found"),
      div().text_size(11).text_color(t.dim).child("AGENT"),
      div().text_size(12).text_color(t.muted)
        .child(`Each task has its own agent (None by default). Moving a card with an agent into "${AGENT_TRIGGER}" starts that agent in this space; None does not run.`),
      div().text_size(12).text_color(t.dim)
        .child(this.agents.length ? `Agents here: ${this.agents.map((a) => a.name).join(", ")}` : "No agents found on this machine."),
      h_flex().gap(6).children([this.button("arctist-reveal", "Open in Obsidian", (_e, cx) => this.reveal(cx), t)]),
      this.error ? div().text_size(12).text_color(t.blocked).child(this.error) : div(),
    ]);
  }

  boardView(t) {
    const cols = parse(this.board.text);
    if (!cols.length) return div().p(14).text_size(12).text_color(t.dim)
      .child("No columns. Add ## To do, ## Doing and ## Done in the file.");
    const all = cols.flatMap((c) => c.tasks);
    const q = this.filter.q.trim().toLowerCase();
    const state = this.filter.state;
    const shown = (task) => (state === "all" || (state === "open" ? !task.done : task.done))
      && (!q || [task.title, task.description, task.agent ?? ""].some((x) => String(x).toLowerCase().includes(q)));
    const visible = all.filter(shown);
    const open = all.filter((x) => !x.done).length, autorun = all.filter((x) => x.agent).length;
    const c = tones(t);
    return v_flex().flex_1().min_h(0).children([
      // Filter bar, as Hermes Kanban: segmented state, search, clear.
      h_flex().flex_none().gap(8).items_center().px(8).py(6).border_b(1).border_color(t.border)
        .child(this.segmented("arctist-state", [["open", "Open"], ["done", "Done"], ["all", "All"]], state, t,
          (k) => { this.filter.state = k; }))
        .child(h_flex().id("arctist-search").flex_1().min_w(0).h(24).px(8).gap(6).items_center().rounded(6)
          .border_1().border_color(t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(icon("search", 12, t.muted))
          .child(Input.new(this.searchInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
          .when(q !== "", (e) => e.child(div().id("arctist-search-clear").size(16).flex_none().flex().items_center()
            .justify_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.searchInput.set_value(""); this.filter.q = ""; cx.notify(); })
            .child(icon("close", 12, t.muted))))),
      this.drag
        ? h_flex().flex_none().h(30).px(12).gap(6).items_center().border_b(1).border_color(t.border)
          .text_size(11.5).child(div().text_color(t.muted).child("Move to"))
          .children(cols.map((col) => h_flex().id(`arctist-drop-${col.name}`).h(22).px(8).items_center()
            .rounded(6).bg(col.name === this.drag.from ? t.selected : alpha(t.background, "00")).cursor_pointer()
            .text_color(col.name === this.drag.from ? t.foreground : t.muted)
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.drop(col.name, cx)).child(col.name)))
          .child(div().flex_1())
          .child(div().id("arctist-drag-cancel").text_size(13).text_color(t.dim).cursor_pointer()
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.drag = null; this.over = null; cx.notify(); })
            .child(icon("close", 13, t.dim)))
        : div(),
      v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(8)
        .when(visible.length === 0 && q !== "", (e) => e.child(div().px(16).py(20).text_size(12).text_center()
          .text_color(t.dim).child("No tasks match")))
        .children(cols.map((col, ci) => this.column(col, cols, ci, t, col.tasks.filter(shown)))),
      // Status bar, as Hermes Kanban: quiet figures on the left, the trigger hint on the right.
      h_flex().flex_none().h(30).px(12).gap(12).items_center().border_t(1).border_color(t.border)
        .text_size(11.5).text_color(t.muted)
        .child(div().child(`${open} open`))
        .child(div().child(`${all.length - open} done`))
        .child(h_flex().gap(4).items_center().child(div().size(6).flex_none().rounded_full().bg(c.blue))
          .child(`${autorun} with agent`))
        .child(div().flex_1())
        .child(div().text_color(t.dim).child(`Moved to ${AGENT_TRIGGER} → runs agent`)),
    ]);
  }

  column(col, cols, ci, t, tasks) {
    const over = this.drag && this.over === col.name;
    const c = tones(t);
    const tone = columnTone(col.name, t);
    const autoHere = tasks.filter((x) => x.agent).length;
    return v_flex().id(`arctist-col-${ci}`).gap(3).rounded(9).p(6).flex_none()
      .bg(over ? t.hover : t.chrome)
      .border_1().border_color(over ? t.accent : t.border)
      .on_mouse_move((_e, cx) => {
        if (this.drag && this.over !== col.name) { this.over = col.name; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => this.drop(col.name, cx))
      .on_hover((hovered, cx) => {
        if (!hovered && this.over === col.name) { this.over = null; cx.notify(); }
      })
      .children([
        h_flex().h(26).flex_none().gap(7).items_center().px(2).text_size(12)
          .child(div().flex_none().size(7).rounded_full().bg(tone))
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(col.name))
          .when(autoHere > 0, (e) => e.child(h_flex().flex_none().gap(3).items_center()
            .text_size(10.5).text_color(c.blue).child("▶").child(String(autoHere))))
          .child(div().flex_none().text_color(t.muted).child(String(tasks.filter((x) => !x.done).length))),
        ...tasks.map((task) => this.card(task, col, t)),
        h_flex().id(`arctist-add-${ci}`).h(28).flex_none().px(7).gap(6).items_center().rounded(6)
          .cursor_pointer().text_size(12).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.openCreate(col.name))
          .child(icon("plus", 13, t.muted))
          .child(div().truncate().child("Create Task")),
      ]);
  }

  card(task, col, t) {
    const confirmed = this.confirmed === `${task.index}:${task.title}`;
    const dragging = this.drag?.task.index === task.index;
    const c = tones(t);
    return v_flex().id(`arctist-task-${task.index}`).gap(3).px(8).py(6).rounded(7).flex_none()
      .bg(confirmed ? c.red : t.background)
      .border_1().border_color(dragging ? t.accent : alpha(t.border, "00"))
      .hover((s) => s.bg(confirmed ? c.red : t.hover).border_color(dragging ? t.accent : t.border))
      .children([
        h_flex().gap(7).items_center().children([
          div().id(`arctist-done-${task.index}`).size(15).flex_none().flex().items_center().justify_center()
            .cursor_pointer().text_size(12)
            .text_color(confirmed ? t.background : task.done ? c.green : t.dim)
            .on_click((_e, cx) => this.toggle(task, cx))
            .child(task.done ? icon("check-circle", 15, c.green) : icon("circle-dot", 15, t.dim)),
          div().id(`arctist-title-${task.index}`).flex_1().min_w(0).truncate().font_medium().text_size(12.5)
            .text_color(confirmed ? t.background : task.done ? t.muted : t.foreground)
            .cursor_pointer().on_click((_e, cx) => this.openTask(task, col.name))
            .child(task.title || "(empty)"),
          this.runBadge(task, t),
          this.prioChip(PRIO_LABEL[task.priority] ?? "Med", t),
          div().id(`arctist-drag-${task.index}`).flex_none().text_size(11).text_color(t.dim)
            .cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => { this.drag = { task, from: col.name }; this.over = null; cx.notify(); })
            .child("⋮⋮"),
        ]),
        task.description
          ? div().pl(22).text_size(11).text_color(t.muted).truncate().cursor_pointer()
            .on_click((_e, cx) => this.openTask(task, col.name))
            .child(task.description.split("\n")[0])
          : div(),
      ]);
  }

  // ---- create dialog -------------------------------------------------------

  createTask(cx) {
    const title = this.cTitle.value().trim();
    if (!title || this.cBusy) return;
    const path = this.createPath, column = this.column;
    this.cBusy = true; this.cError = null;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(path).catch(() => null);
        const lines = String(text ?? boardTemplate(this.create.spaceName || "Board")).split("\n");
        const next = addFullAt(lines, column, {
          title, priority: this.cPriority, description: this.cDesc.value(),
          agent: this.cAgent,
        });
        if (next.length === lines.length) throw new Error(`Column "${column}" was not found in the board file.`);
        await writeNote(path, next.join("\n"));
        notify({ title: "Task created", body: `${title} · ${column}`, level: "success" });
        closeOverlay(props().overlay);
      } catch (e) {
        this.cError = String(e?.message ?? e);
        this.cBusy = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  createView(cx) {
    const t = theme(), c = tones(t), busy = this.cBusy;
    const boxed = (id, el) => div().id(id).px(10).py(8).rounded(7).border_1().border_color(t.border).cursor_text().child(el);
    const field = (label, body) => v_flex().flex_none().gap(6)
      .child(div().text_size(12).text_color(t.muted).child(label))
      .child(body);
    const prioChip = (key, label) => h_flex().id(`arctist-create-prio-${key}`).h(26).px(10).gap(5).items_center()
      .rounded(7).text_size(12).cursor_pointer().border_1().border_color(this.cPriority === key ? t.accent : t.border)
      .bg(this.cPriority === key ? t.selected : alpha(t.background, "00"))
      .text_color(this.cPriority === key ? t.foreground : t.muted)
      .hover((s) => s.bg(this.cPriority === key ? t.selected : t.hover))
      .on_click((_e, cx) => { this.cPriority = key; cx.notify(); })
      .child(div().flex_none().size(7).rounded_full().bg(prioColor(t, key)))
      .child(label);
    const agentChip = (key, label, a = null) => h_flex().id(`arctist-create-agent-${key ?? "none"}`).h(26).px(10).gap(6).items_center()
      .rounded(7).border_1().text_size(12).cursor_pointer()
      .border_color(this.cAgent === key ? t.accent : t.border)
      .bg(this.cAgent === key ? t.selected : alpha(t.background, "00"))
      .text_color(this.cAgent === key ? t.foreground : t.muted)
      .hover((s) => s.bg(this.cAgent === key ? t.selected : t.hover))
      .on_click((_e, cx) => { this.cAgent = key; cx.notify(); })
      .when(Boolean(a), (e) => e.child(this.agentGlyph(a, 14, t)))
      .child(label);
    return v_flex().id("arctist-create-dialog").size_full().bg(t.background).text_color(t.foreground).text_size(13).overflow_hidden()
      .child(h_flex().flex_none().px(20).pt(16).pb(12).gap(10).items_center().border_b(1).border_color(t.border)
        .child(icon("plus", 16, t.muted))
        .child(div().text_size(16).font_semibold().child("New task"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim)
          .child(`${this.create.spaceName ? this.create.spaceName + " · " : ""}${this.column}`))
        .child(h_flex().id("arctist-create-close").size(26).flex_none().items_center().justify_center().rounded(6)
          .cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => closeOverlay(props().overlay)).child(icon("close", 14, t.muted))))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(22).py(18).gap(16)
        .child(field("Title", boxed("arctist-create-title", Input.new(this.cTitle).w_full().text_size(14).font_medium().text_color(t.foreground))))
        .child(field("Description", boxed("arctist-create-desc", Textarea.new(this.cDesc).w_full().text_size(13).text_color(t.foreground))))
        .child(field("Priority", h_flex().gap(6).children([prioChip("low", "Low"), prioChip("medium", "Medium"), prioChip("high", "High")])))
        .child(field("Agent", h_flex().gap(6).flex_wrap().children(
          this.cAgents.length
            ? [agentChip(null, "None"), ...this.cAgents.map((a) => agentChip(a.key, a.name, a))]
            : [div().text_size(12).text_color(t.muted).child("No agents")],
        ))))
      .child(h_flex().flex_none().px(20).py(12).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).text_color(c.red).child(this.cError ?? ""))
        .child(this.button("arctist-create-cancel", "Cancel", () => closeOverlay(props().overlay), t))
        .child(h_flex().id("arctist-create-submit").h(26).px(12).flex_none().items_center().rounded(7).text_size(12).font_medium()
          .bg(this.cTyped && !busy ? t.accent : t.chrome).border_1().border_color(this.cTyped && !busy ? t.accent : t.border)
          .text_color(this.cTyped && !busy ? (t.accent_foreground ?? t.background) : t.dim)
          .when(this.cTyped && !busy, (e) => e.cursor_pointer().hover((s) => s.bg(alpha(t.accent, "dd"))))
          .on_click((_e, cx) => this.createTask(cx)).child(busy ? "Creating…" : "Create")));
  }

  // ---- task drawer (layout after Hermes Kanban's viewer) --------------------

  dialogView(cx) {
    const t = theme(), c = tones(t);
    const colTone = columnTone(this.column, t);
    const key = this.runKey;
    const runInfo = key ? (shared("arctist.runs") ?? {})[key] : null;
    const live = runInfo ? agents().find((a) => a.address === runInfo.address) : null;
    const msgs = key ? (shared("arctist.chats") ?? {})[key] ?? [] : [];
    const part = (title, body) => v_flex().flex_none().gap(6).child(div().text_size(12).text_color(t.muted).child(title)).child(body);
    const seg = (items, value, onPick) => h_flex().flex_none().gap(1)
      .children(items.map(([k, label]) => {
        const on = k === value;
        return h_flex().id(`arctist-prio-${k}`).h(24).px(8).items_center().rounded(6).text_size(12).cursor_pointer()
          .bg(on ? t.selected : alpha(t.background, "00")).text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(on ? t.selected : t.hover))
          .on_click((_e, cx) => { onPick(k); cx.notify(); }).child(label);
      }));
    const moves = (this.columns ?? []).filter((name) => name !== this.column);
    return v_flex().id("arctist-task-dialog").size_full().bg(t.background).text_color(t.foreground).text_size(13).overflow_hidden()
      // Head: title, column pill, close.
      .child(v_flex().flex_none().gap(10).px(20).pt(16).pb(14).border_b(1).border_color(t.border)
        .child(h_flex().gap(10).items_center()
          .child(div().flex_1().min_w(0)
            .child(Input.new(this.titleInput).w_full().text_size(18).font_semibold().text_color(t.foreground)))
          .child(h_flex().id("arctist-task-cancel").size(28).flex_none().items_center().justify_center().rounded(7)
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click(() => closeOverlay(props().overlay)).child(icon("close", 15, t.muted))))
        .child(h_flex().gap(10).items_center()
          .child(h_flex().flex_none().h(24).px(10).gap(6).items_center().rounded(12).bg(alpha(colTone, "24"))
            .text_size(12).font_medium().text_color(colTone)
            .child(div().size(7).flex_none().rounded_full().bg(colTone)).child(this.column || "Task"))
          .child(div().min_w(0).truncate().text_size(12).text_color(t.muted)
            .child(this.agent ? this.agentName(this.agent) : "no agent"))))
      // Body: description + activity + comment on the left, settings on the right.
      .child(h_flex().flex_1().h_full().min_h(0)
        .child(v_flex().flex_1().min_w(0).h_full().min_h(0).overflow_y_scrollbar().px(22).py(18).gap(16)
          // Description card, as Hermes' viewer.
          .child(v_flex().flex_none().rounded(9).border_1().border_color(t.border).overflow_hidden()
            .child(h_flex().h(36).px(12).items_center().bg(t.raised).text_size(12).text_color(t.muted).child("Description"))
            .child(div().px(12).py(10).cursor_text()
              .child(Textarea.new(this.descInput).w_full().text_size(13).text_color(t.foreground))))
          // Activity: comments / prompts.
          .child(div().pt(2).text_size(12).text_color(t.muted).child("Activity"))
          .when(msgs.length === 0, (e) => e.child(div().py(4).text_size(12).text_color(t.muted).child("No activity yet.")))
          .children(msgs.map((m, i) => m.who === "system"
            ? h_flex().id(`arctist-msg-${i}`).gap(10).py(5).items_start()
              .child(div().size(8).mt(5).flex_none().rounded_full().bg(t.muted))
              .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.muted).child(m.text))
            : h_flex().id(`arctist-msg-${i}`).gap(10).py(5).items_start()
              .child(div().size(8).mt(5).flex_none().rounded_full().bg(c.blue))
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().text_size(12.5).text_color(t.foreground).child(m.text))
                .child(div().text_size(11).text_color(t.muted).child("you")))))
          // Comment composer, as Hermes' composer card.
          .child(v_flex().flex_none().mt(2).rounded(9).border_1().border_color(t.border).overflow_hidden()
            .child(h_flex().h(32).px(12).gap(8).items_center().bg(t.raised).text_size(12).text_color(t.muted)
              .child("Comment")
              .child(div().flex_1())
              .when(Boolean(live), (e) => e.child(h_flex().gap(5).items_center().text_size(11).text_color(c.green)
                .when(live.status === "working", (x) => x.child(icon("running", 11, c.green).spin(900)))
                .child(`${live.app ?? "agent"} · ${live.status}`))))
            .child(div().px(12).py(10).cursor_text()
              .child(Textarea.new(this.promptInput).w_full().text_size(13).text_color(t.foreground)))
            .child(h_flex().px(10).py(8).gap(8).items_center().border_t(1).border_color(t.border)
              .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted).child("Ctrl+Enter"))
              .when(Boolean(this.chatError), (e) => e.child(div().text_size(11).text_color(c.red).child(this.chatError)))
              .child(this.button("arctist-chat-send", "Comment", (_e, cx) => this.sendChat(cx), t))))
          .child(div().flex_none().h(8)))
        .child(v_flex().id("arctist-aside").w(300).h_full().flex_none().min_h(0).overflow_y_scrollbar().border_l(1).border_color(t.border).px(18).py(18).gap(20)
          // Agent (assignee) list, as Hermes.
          .child(part("Agent (assignee)", v_flex().gap(2).children([
            (() => {
              const on = this.agent === null;
              return h_flex().id("arctist-task-agent-none").h(28).px(8).gap(6).items_center().rounded(6).text_size(12.5)
                .bg(on ? t.selected : alpha(t.background, "00")).cursor_pointer().hover((s) => s.bg(on ? t.selected : t.hover))
                .on_click((_e, cx) => { this.agent = null; cx.notify(); })
                .child(div().w(14).flex_none().child(on ? icon("check", 13, c.blue) : div()))
                .child(icon("circle-dot", 15, t.muted))
                .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child("Unassigned"));
            })(),
            ...this.agents.map((a) => {
              const on = this.agent === a.key;
              return h_flex().id(`arctist-task-agent-${a.key}`).h(28).px(8).gap(6).items_center().rounded(6).text_size(12.5)
                .bg(on ? t.selected : alpha(t.background, "00")).cursor_pointer().hover((s) => s.bg(on ? t.selected : t.hover))
                .on_click((_e, cx) => { this.agent = a.key; cx.notify(); })
                .child(div().w(14).flex_none().child(on ? icon("check", 13, c.blue) : div()))
                .child(this.agentGlyph(a, 15, t))
                .child(div().flex_1().min_w(0).truncate().child(a.name));
            }),
          ])))
          // Move to, as Hermes: buttons for the other columns of this board.
          .child(part("Move to", moves.length
            ? h_flex().gap(6).flex_wrap().children(moves.map((name) => this.button(`arctist-move-${name}`, name, (_e, cx) => this.moveTo(name, cx), t)))
            : div().text_size(12).text_color(t.muted).child("No other columns.")))
          // Priority: Low / Medium / High.
          .child(part("Priority", seg([["low", "Low"], ["medium", "Medium"], ["high", "High"]], this.priority, (k) => { this.priority = k; })))
          .child(div().flex_1())
          .child(this.confirmDelete
            ? h_flex().gap(6)
              .child(this.button("arctist-task-del-cancel", "Cancel", (_e, cx) => { this.confirmDelete = false; cx.notify(); }, t))
              .child(this.button("arctist-task-del", "Confirm delete", (_e, cx) => this.deleteTask(cx), t, { tone: c.red }).flex_1())
            : h_flex().id("arctist-task-del").h(28).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
              .border_1().border_color(alpha(c.red, "99")).text_size(12).font_medium().text_color(c.red)
              .hover((s) => s.bg(alpha(c.red, "18")))
              .on_click((_e, cx) => { this.confirmDelete = true; cx.notify(); }).child("Delete…"))))
      .child(h_flex().flex_none().min_h(46).px(20).py(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).text_color(c.red).child(this.error ?? ""))
        .child(this.button("arctist-task-save", "Save", (_e, cx) => this.saveTask(cx), t, { primary: true })));
  }

  render(cx) {
    if (this.create) return this.createView(cx);
    if (this.task) return this.dialogView(cx);
    this.show();
    const machine = this.activeSpace()?.machine ?? null;
    if (machine !== this.agentsFor) { this.agentsFor = machine; this.loadAgents(cx, machine); }
    if (!this.showSettings && this.notes.path === null) this.load(cx);
    const t = theme();
    const space = this.activeSpace();
    return v_flex().id("arctist").size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_window_mouse_up("left", (_e, cx) => this.drop(this.over, cx))
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/arctist/icon.svg").size(14).flex_none().text_color(t.muted))
        .child(div().font_semibold().child("Arctist"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(space?.name ?? "No space"))
        .when(this.notes.dirty || this.board.dirty, el => el.child(div().size(6).rounded_full().flex_none().bg(t.ansi3)))
        .child(div().id("arctist-open").size(22).flex_none().flex().items_center().justify_center()
          .rounded(6).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_click((_e, cx) => this.reveal(cx)).child("↗")))
      .child(this.chips(t))
      .child(
        this.showSettings
          ? this.settings(t, space)
        : !space
          ? div().p(14).text_size(12).text_color(t.dim).child("No space shown")
        : this.error
          ? div().p(14).text_size(12).text_color(t.blocked).child(this.error)
        : this.tab === "board"
          ? this.boardView(t)
        : v_flex().flex_1().min_h(0).children([
            this.notes.editor
              ? Editor.new(this.notes.editor).font_family(settings().font_family).flex_1().min_h(0)
              : div().p(14).text_size(12).text_color(t.dim).child("Loading note…"),
          ]));
  }
}
