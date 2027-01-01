// pido: project rail (Discord-style) + Pido chat. Projects are a list of their own (no
// Herdr space needed); click one to see its running local hosts, or + to add a project.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { spaces, agents, exec, home, checking, theme, settings, run, notify, shared, setShared, props, openOverlay, closeOverlay, pickFolder, readTextFile } from "herdr";

const NAME = "pido";
const PROJECTS = "pido.projects";
const PROMPT = "You are Pido, the orchestrator and harness of this Herdr desktop, not a worker. Read ~/.claude/skills/pido/SKILL.md and follow it: I chat only with you here. HARD RULE: you never execute work yourself (no edits, ssh, git, builds, tests) — every task, even one file, must start a brand-new worker with `orchestrator spawn` in that project's space. Reply ready when loaded.";
const ORDER = ["blocked", "working", "done", "idle"];
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const PALETTE = ["#22a99a", "#e3814f", "#5b8def", "#8b7cf6", "#3fae6a", "#d9649a", "#c9a227", "#4aa8d8"];
const tone = (t, s) => (s === "blocked" ? t.blocked : s === "working" ? t.working : s === "done" ? t.done : t.idle);
const ago = (ms) => {
  if (!ms) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 10 ? "now" : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

const initial = (s) => ((String(s).replace(/[^A-Za-z0-9\p{L}]+/gu, " ").trim()[0]) ?? "?").toUpperCase();
const ink = (fill) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16));
  return (299 * r + 587 * g + 114 * b > 155000) ? "#151515" : "#ffffff";
};
const hash = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7);
// Projects live in shared state, independent of spaces; before the first save they start
// from today's spaces so nothing disappears on upgrade.
function projects() {
  const saved = shared(PROJECTS);
  if (Array.isArray(saved)) return saved;
  return spaces().filter((s) => s.name !== "pido").map((s) => ({ id: s.id, name: s.name, folder: s.folder ?? null }));
}
// Freeze the first-run seed into shared state so deleting a space never drops its project.
function seedProjects() {
  if (Array.isArray(shared(PROJECTS))) return;
  const seed = projects();
  if (seed.length) setShared(PROJECTS, seed);
}
const spaceFor = (p, all = spaces()) => all.find((s) => s.id === p.id) ?? (p.folder ? all.find((s) => s.folder === p.folder) : null) ?? null;
const fillOf = (t, p) => {
  const c = (shared("space.colors") ?? {})[p.id] ?? p.color;
  if (/^#[0-9a-f]{6}$/i.test(c ?? "")) return c;
  if (c && MARK[c]) return MARK[c];
  if (c && t[c]) return t[c];
  return PALETTE[hash(p.id ?? p.name) % PALETTE.length];
};

// Local listening hosts whose process cwd is the project folder (or under it).
async function hostsOf(folder) {
  const root = String(folder ?? "").replace(/\/+$/, "");
  if (!root) return [];
  const r = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], { timeout: 8000 }).catch(() => null);
  if (!r?.stdout) return [];
  const procs = new Map();
  let pid = null;
  for (const line of r.stdout.split("\n")) {
    if (line[0] === "p") { pid = line.slice(1); procs.set(pid, { ports: new Set(), cmd: "" }); }
    else if (line[0] === "c" && pid) { const e = procs.get(pid); if (e && !e.cmd) e.cmd = line.slice(1); }
    else if (line[0] === "n" && pid) {
      const m = line.match(/:(\d+)$/);
      if (m) procs.get(pid)?.ports.add(Number(m[1]));
    }
  }
  const ids = [...procs.keys()];
  if (!ids.length) return [];
  const c = await exec("lsof", ["-a", "-d", "cwd", "-p", ids.join(","), "-Fn"], { timeout: 8000 }).catch(() => null);
  const cwdOf = new Map();
  let cp = null;
  for (const line of (c?.stdout ?? "").split("\n")) {
    if (line[0] === "p") cp = line.slice(1);
    else if (line[0] === "n" && cp) cwdOf.set(cp, line.slice(1));
  }
  const seen = new Set(), out = [];
  for (const [id, info] of procs) {
    const dir = cwdOf.get(id);
    if (!dir || !(dir === root || dir.startsWith(root + "/"))) continue;
    for (const port of info.ports) {
      if (seen.has(port)) continue;
      seen.add(port);
      out.push({ port, cmd: info.cmd, url: `http://localhost:${port}` });
    }
  }
  return out.sort((a, b) => a.port - b.port);
}
// ponytail: local listeners matched by cwd only; add manual URL/port matching or remote
// hosts when projects need it. Profile editing (image/icon/name) joins the same modal later.

const readOrNull = (path) => readTextFile(path).catch(() => null);
// How to start a project, from its own files: package.json script, compose, or Makefile.
async function detectRun(folder) {
  const root = String(folder ?? "").replace(/\/+$/, "");
  if (!root) return "";
  const pkg = await readOrNull(`${root}/package.json`);
  if (pkg) {
    try {
      const scripts = JSON.parse(pkg).scripts ?? {};
      const script = ["dev", "start", "serve", "preview"].find((s) => scripts[s]);
      if (script) {
        const pm = (await readOrNull(`${root}/pnpm-lock.yaml`)) !== null ? "pnpm"
          : (await readOrNull(`${root}/yarn.lock`)) !== null ? "yarn"
          : ((await readOrNull(`${root}/bun.lock`)) !== null || (await readOrNull(`${root}/bun.lockb`)) !== null) ? "bun"
          : "npm";
        return pm === "npm" ? (script === "start" ? "npm start" : `npm run ${script}`)
          : pm === "bun" ? `bun run ${script}` : `${pm} ${script}`;
      }
    } catch {}
  }
  for (const f of ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]) {
    if ((await readOrNull(`${root}/${f}`)) !== null) return "docker compose up";
  }
  const make = await readOrNull(`${root}/Makefile`);
  const target = make?.match(/^(dev|run|start):/m)?.[1];
  if (target) return `make ${target}`;
  return "";
}
function updateProject(id, patch) {
  setShared(PROJECTS, projects().map((p) => (p.id === id ? { ...p, ...patch } : p)));
}

function orchestrator() {
  const list = agents();
  return list.find((a) => a.space_name === "pido") ?? list.find((a) => a.space_name === "Orchestrator") ?? null;
}

export default class Pido extends View {
  init(_props, cx) {
    seedProjects();
    this.modal = props()?.pidoModal ?? null;
    if (this.modal) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.hosts = null;
      this.scanning = false;
      this.runCmd = null;
      this.runInput = InputState.new({ placeholder: "How to run this project (e.g. npm run dev)" });
      if (this.modal.mode === "add") {
        this.nameInput = InputState.new({ placeholder: "Project name" });
        this.folderInput = InputState.new({ placeholder: "/path/to/project (optional)" });
        this.nameInput.on("submit", (_e, cx) => this.saveProject());
        this.folderInput.on("submit", (_e, cx) => this.saveProject());
        this.nameInput.focus();
        cx.timer.after(400, () => this.nameInput.focus());
      } else {
        const p = projects().find((x) => x.id === this.modal.id);
        this.armedDelete = false;
        this.savedRun = p?.run ?? "";
        if (this.savedRun) this.runInput.set_value(this.savedRun);
        this.scanHosts(cx);
        cx.spawn(async (cx) => {
          this.runCmd = await detectRun(p?.folder).catch(() => "");
          cx.notify();
        });
        cx.timer.every(3000, (cx) => { if (!this.scanning) this.scanHosts(cx); });
      }
      return;
    }
    this.screen = "";
    this.screenKey = null;
    this.error = null;
    this.input = InputState.new({ placeholder: "Message Pido…" });
    this.input.on("submit", (_e, cx) => this.send(cx));
    this.ensure(cx);
  }

  scanHosts(cx) {
    const p = projects().find((x) => x.id === this.modal?.id);
    if (!p) { this.hosts = []; return; }
    this.scanning = true;
    cx.spawn(async (cx) => {
      this.hosts = await hostsOf(p.folder).catch(() => []);
      this.scanning = false;
      cx.notify();
    });
  }

  saveProject() {
    const name = this.nameInput.value().trim();
    let folder = this.folderInput.value().trim();
    if (folder.startsWith("~")) folder = home() + folder.slice(1);
    folder = folder.replace(/\/+$/, "");
    if (!name && !folder) return;
    const p = { id: `p_${Date.now().toString(36)}`, name: name || folder.split("/").pop() || "Project", folder: folder || null, run: "" };
    setShared(PROJECTS, [...projects(), p]);
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  pickFolder(cx) {
    cx.spawn(async (cx) => {
      const dir = await pickFolder({ prompt: "Choose project folder" }).catch(() => null);
      if (dir) {
        this.folderInput.set_value(dir);
        if (!this.nameInput.value().trim()) this.nameInput.set_value(dir.split("/").pop() ?? dir);
      }
      cx.notify();
    });
  }

  modalButton(t, id, label, primary, onClick) {
    return h_flex().id(id).h(30).px(12).flex_none().items_center().rounded(8).border_1()
      .border_color(primary ? (t.solid ?? t.accent) : (t.input ?? t.border))
      .bg(primary ? (t.solid ?? t.accent) : t.raised)
      .text_color(primary ? (t.solid_foreground ?? t.accent_foreground) : t.foreground)
      .text_size(12).cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)).child(label);
  }

  modalField(t, id, state) {
    return h_flex().id(id).h(34).px(10).items_center().rounded(8).bg(t.canvas ?? t.background).border_1().border_color(t.input ?? t.border)
      .child(Input.new(state).flex_1().h_full().text_size(12).text_color(t.foreground));
  }

  renderModal(cx) {
    const t = theme(), m = this.modal;
    const close = () => { const id = props()?.overlay; if (id) closeOverlay(id); };
    const shell = (id, body) => v_flex().id(id).track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
      .size_full().min_h(0).p(16).gap(10).rounded(8).bg(t.popover).text_size(13).text_color(t.foreground).child(body);
    if (m.mode === "add") {
      return shell("pido-add-project", v_flex().size_full().gap(10).items_stretch()
        .child(h_flex().items_center().child(div().flex_1().text_size(14).font_semibold().child("Add project")).child(div().text_size(11).text_color(t.dim).child("Esc")))
        .child(this.modalField(t, "pido-add-name", this.nameInput))
        .child(h_flex().gap(6).items_center()
          .child(this.modalField(t, "pido-add-folder", this.folderInput).flex_1())
          .child(this.modalButton(t, "pido-pick-folder", "Pick…", false, () => this.pickFolder(cx))))
        .child(div().text_size(11).text_color(t.dim).child("No Herdr space needed. The folder lets Pido spot local hosts like localhost:3000."))
        .child(div().flex_1())
        .child(h_flex().justify_end().gap(8)
          .child(this.modalButton(t, "pido-add-cancel", "Cancel", false, close))
          .child(this.modalButton(t, "pido-add-save", "Add", true, () => this.saveProject()))));
    }
    const p = projects().find((x) => x.id === m.id);
    if (!p) return shell("pido-project-missing", div().text_color(t.dim).child("This project is gone."));
    const s = spaceFor(p);
    const fill = fillOf(t, p);
    const hosts = this.hosts;
    return shell("pido-project", v_flex().size_full().gap(10).items_stretch()
      .child(h_flex().gap(10).items_center()
        .child(h_flex().size(34).flex_none().rounded(8).items_center().justify_center().bg(fill).text_color(ink(fill)).text_size(14).font_bold().child(initial(p.name)))
        .child(div().flex_1().min_w(0)
          .child(div().truncate().font_semibold().child(p.name))
          .when(Boolean(p.folder), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(p.folder))))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child("How to run"))
      .child(h_flex().gap(6).items_center()
        .child(this.modalField(t, "pido-run", this.runInput).flex_1())
        .child(this.modalButton(t, "pido-run-save", "Save", false, () => {
          updateProject(p.id, { run: this.runInput.value().trim() });
          notify({ title: "Saved run command", body: this.runInput.value().trim() || "cleared", level: "info", timeout: 2000 });
        })))
      .child(div().text_size(11).text_color(t.dim)
        .child(this.runCmd === null ? "Detecting…" : `Detected from files: ${this.runCmd || "none"} — saved value is what AI reads`))
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child("Running hosts"))
      .child(hosts === null
        ? div().text_size(12).text_color(t.dim).child("Checking…")
        : hosts.length
          ? v_flex().gap(4).children(hosts.map((h) => h_flex().id(`pido-host-${h.port}`).gap(7).items_center()
            .child(div().size(7).rounded(4).flex_none().bg(tone(t, "done")))
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(h.url))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(h.cmd ?? ""))))
          : div().text_size(12).text_color(t.dim).child(p.folder ? "No local host running for this folder" : "No folder set — add one to detect local hosts"))
      .child(div().flex_1())
      .child(h_flex().items_center().gap(8)
        .child(this.modalButton(t, "pido-delete-project", this.armedDelete ? "Confirm delete" : "Delete", false, (cx) => {
          if (!this.armedDelete) { this.armedDelete = true; cx.notify(); return; }
          setShared(PROJECTS, projects().filter((x) => x.id !== p.id));
          close();
          notify({ title: "Project removed", body: p.name, level: "info", timeout: 2000 });
        }))
        .child(div().flex_1())
        .when(Boolean(s), (el) => el.child(this.modalButton(t, "pido-open-space", "Open space", false, () => { close(); run("space.select", { id: s.id }); })))
        .child(this.modalButton(t, "pido-refresh-hosts", "Refresh", false, () => this.scanHosts(cx)))
        .child(this.modalButton(t, "pido-close-project", "Close", true, close))));
  }

  // Installing/showing pido gives it its space: "pido" with a Claude orchestrator.
  ensure(cx) {
    if (checking() || this.ensuring || orchestrator()) return;
    this.ensuring = true;
    cx.spawn(async (cx) => {
      try {
        if (!orchestrator()) {
          const r = await exec("herdr-app", ["do", "space.new", "--name", "pido", "--folder", home(), "--argv", '["claude"]', "--task", PROMPT, "--focus", "false"]);
          if (r.code !== 0) throw new Error(r.stderr.trim() || `space.new exited ${r.code}`);
        }
        this.error = null;
      } catch (e) { this.error = `Could not create the pido space: ${e?.message ?? e}`; }
      finally { this.ensuring = false; cx.notify(); }
    });
  }

  loadScreen(address, cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("hc", ["read", address, "--lines", "60"]);
        this.screen = r.stdout.replace(/\s+$/, "");
        this.error = r.code === 0 ? null : r.stderr.trim() || "Cannot read Pido's screen";
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  send(cx) {
    const text = this.input.value().trim();
    if (!text) return;
    const orch = orchestrator();
    if (!orch) this.ensure(cx);
    if (!orch) { notify({ title: "Pido", body: "No agent in the pido space", level: "warning", timeout: 4000 }); return; }
    this.input.set_value("");
    cx.spawn(async (cx) => {
      try {
        const r = await exec("hc", ["send", orch.address, text]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || `hc send exited ${r.code}`);
      } catch (e) { notify({ title: "Pido could not send", body: String(e?.message ?? e), level: "error", timeout: 4000 }); }
      cx.notify();
    });
  }

  // Narrow right rail of every tracked project as initials, Discord-bar style.
  rail(t, all) {
    const list = projects();
    return v_flex().id("pido-projects").w(46).flex_none().min_h(0).border_l(1).border_color(t.border)
      .bg(t.chrome).items_center().gap(5).py(6)
      .child(h_flex().id("pido-project-add").size(30).flex_none().rounded(8).items_center().justify_center()
        .border_1().border_color(t.border).text_size(16).text_color(t.muted).cursor_pointer()
        .hover((h) => h.bg(t.hover))
        .tooltip("Add project")
        .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: NAME, kind: "dialog", width: 340, height: 210, props: { pidoModal: { mode: "add" } } }); })
        .child("+"))
      .child(v_flex().id("pido-project-list").flex_1().min_h(0).overflow_y_scrollbar().items_center().gap(5).pb(4)
      .children(list.map((p) => {
        const fill = fillOf(t, p);
        const s = spaceFor(p, all);
        const status = s?.status;
        const urgent = status === "blocked" || status === "working" || status === "done";
        const active = s?.active;
        return h_flex().id(`pido-project-${p.id}`).size(32).flex_none().rounded(8).items_center().justify_center()
          .bg(fill).opacity(status ? 1 : 0.72)
          .border(active ? 2 : 1).border_color(active ? t.accent : (urgent ? tone(t, status) : t.border))
          .text_size(13).font_bold().text_color(ink(fill))
          .cursor_pointer().hover((h) => h.opacity(1))
          .tooltip(`${p.name}${p.folder ? ` · ${p.folder}` : ""}${status ? ` · ${status}` : ""}`)
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: NAME, kind: "dialog", width: 360, height: 340, props: { pidoModal: { id: p.id } } }); })
          .child(initial(p.name))
          .when(urgent, (el) => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded(4)
            .border_1().border_color(t.chrome).bg(tone(t, status))));
      })));
  }

  summary(t, list) {
    const counts = {};
    for (const a of list) counts[a.status] = (counts[a.status] ?? 0) + 1;
    return h_flex().flex_none().gap(10).items_center().children(ORDER.filter((s) => counts[s]).map((s) =>
      h_flex().gap(4).items_center().child(div().w(7).h(7).rounded(4).bg(tone(t, s)))
        .child(div().text_size(11).text_color(t.muted).child(`${counts[s]} ${s}`))));
  }

  agentRow(a, t, R) {
    const status = a.status;
    return h_flex().id(`pido-a-${a.address}`).h(26).px(6).gap(7).flex_none().items_center().rounded(R).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => run("agent.focus", { terminal: a.address }))
      .child(div().w(7).h(7).rounded(4).flex_none().bg(tone(t, status)))
      .child(div().min_w(0).truncate().child(a.program?.name ?? a.app ?? "agent"))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(a.pane_name ?? a.tab_name ?? ""))
      .child(div().flex_none().text_size(11).text_color(tone(t, status)).child(status))
      .child(div().flex_none().w(34).text_size(10).text_color(t.dim).child(ago(a.since)));
  }

  render(cx) {
    const t = theme(), R = 7;
    if (this.modal) return this.renderModal(cx);
    const all = spaces();
    // Layout block with props.railOnly: only the project rail, for a permanent right-edge bar.
    if (props()?.railOnly) return v_flex().id(NAME).size_full().min_h(0).bg(t.chrome).child(this.rail(t, all));
    const list = agents();
    const orch = orchestrator();
    if (!orch) this.ensure(cx);
    const key = orch ? `${orch.address}:${orch.status}:${orch.since}:${orch.seq}` : "";
    if (key !== this.screenKey) {
      this.screenKey = key;
      if (orch) this.loadScreen(orch.address, cx);
      else this.screen = "";
    }
    const groups = all.filter((s) => list.some((a) => a.space === s.id));

    return v_flex().id(NAME).size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Pido"))
        .child(h_flex().flex_1().min_w(0).gap(6).justify_end().items_center().text_size(12).text_color(t.dim)
          .when(orch, (el) => el.child(h_flex().gap(4).items_center().child(div().w(7).h(7).rounded(4).bg(tone(t, orch.status))).child(orch.status))))
        .when(!orch, (el) => el.child(div().text_size(11).text_color(t.dim).child("no Orchestrator agent"))))
      .child(h_flex().flex_1().min_h(0).items_stretch()
        .child(v_flex().flex_1().min_w(0).min_h(0).border_r(1).border_color(t.border)
          .child(h_flex().flex_none().px(10).py(6).items_center().justify_between().child(div().text_size(11.5).font_medium().text_color(t.muted).child(`Agents · ${list.length}`)).child(this.summary(t, list)))
          .child(v_flex().id("pido-agents").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(4).gap(1)
            .when(!groups.length, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("No agents running")))
            .children(groups.flatMap((s) => [
              h_flex().flex_none().px(6).pt(6).pb(2).gap(6).items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(s.name))
                .when(Boolean(s.status), (el) => el.child(div().w(6).h(6).rounded(3).bg(tone(t, s.status)))),
              ...list.filter((a) => a.space === s.id).map((a) => this.agentRow(a, t, R)),
            ]))))
        .child(v_flex().flex_1().min_w(0).min_h(0)
          .child(div().flex_none().px(10).py(6).text_size(11.5).font_medium().text_color(t.muted).child("Pido chat"))
          .child(v_flex().id("pido-screen").flex_1().min_h(0).overflow_y_scrollbar().px(10).pb(6).gap(1)
            .when(Boolean(this.error), (el) => el.child(div().text_size(11).text_color(t.ansi1).child(this.error)))
            .children((this.screen || (orch ? "Loading…" : "Starting Pido…")).split("\n").slice(-80)
              .map((line) => div().flex_none().text_size(11).font_family(settings().font_family).text_color(line.trim() ? t.foreground : t.dim).child(line || " "))))
          .child(h_flex().flex_none().mx(8).mb(8).h(32).px(10).gap(6).items_center().rounded(R).bg(t.canvas ?? t.background)
            .border_1().border_color(t.input ?? t.border)
            .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground))
            .child(div().id("pido-send").flex_none().h(24).px(9).flex().items_center().rounded(R).cursor_pointer()
              .bg(t.solid ?? t.accent).text_color(t.solid_foreground ?? t.accent_foreground).text_size(12)
              .on_click((_e, cx) => this.send(cx)).child("Send")))
        .child(this.rail(t, all))));
  }
}
