// Arctist Notes: one free markdown note per space in an Obsidian vault. The vault is
// the source of truth; this panel is a fast viewer/editor. Files are plain markdown
// under Notes/<slug>.md and never rewritten except by the person's edits here.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Editor, EditorState, Input, InputState } from "gpui-base";
import {
  spaces, theme, shared, setShared, readTextFile, writeTextFile, exec,
  appHome, home, watchFolder, notify, checking, settings, window, pickFolder, run,
} from "herdr";
import * as fs from "fs/promises";

const DEFAULT_VAULT = "~/Documents/Obsidian Vault/Herdr";
const notesTemplate = (name) => `# ${name}\n\n`;
const expand = (path) => (path.startsWith("~/") ? `${home()}/${path.slice(2)}` : path);
const base = (path) => path.split("/").pop();
const vaultName = (path) => (path.slice(0, path.lastIndexOf("/")).split("/").pop() || "vault");
const empty = () => ({ path: null, text: "", dirty: false, saving: false, ticking: false, due: 0 });
const alpha = (color, a) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? `${color}${a}` : color);
const icon = (name, size, color) => svg(`mods/arctist-notes/icons/${name}.svg`).size(size).flex_none().text_color(color);

// Same slug mapping as Arctist Board (shared space.notes keys): one stable file per space.
const slug = (name, id) => {
  const baseName = (name === "~" ? "home" : name || "space").toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return baseName || `space-${id.slice(-4)}`;
};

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
  const tmp = `${appHome()}/data/arctist-notes-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.md`;
  await writeTextFile(tmp, text, null);
  await exec("cp", [tmp, `${path}.arctist-tmp`]);
  await exec("mv", [`${path}.arctist-tmp`, path]);
  await exec("rm", ["-f", tmp]);
}

export default class ArctistNotes extends View {
  init(_props, cx) {
    this.vault = expand(DEFAULT_VAULT);
    this.space = null;
    this.notes = { ...empty(), editor: null };
    this.loading = null;
    this.error = null;
    this.showSettings = false;
    this.seenConflict = new Set();
    this.vaultInput = InputState.new({ value: this.vault });
    this.vaultInput.on("submit", (_e, cx) => this.saveVault(cx));
    this.loadConfig(cx);
    this.load(cx);
    this.watch(cx);
  }

  loadConfig(cx) {
    cx.spawn(async (cx) => {
      const raw = await read(`${appHome()}/arctist.json`);
      let vault = null;
      try { vault = raw ? JSON.parse(raw).vault : null; } catch {}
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

  activeSpace() {
    return spaces().find((s) => s.active) ?? null;
  }

  fileOf(space) {
    const map = shared("space.notes") ?? {};
    const want = slug(space.name, space.id);
    let name = map[space.id];
    if (!name || (name === `space-${space.id.slice(-4)}` && want !== name)) {
      const taken = new Set(Object.values(map));
      name = taken.has(want) ? `${want}-${space.id.slice(-4)}` : want;
      setShared("space.notes", { ...map, [space.id]: name });
    }
    return name;
  }

  pathOf(space) {
    return `${this.vault}/Notes/${this.fileOf(space)}.md`;
  }

  rel(path) {
    return path ? path.slice(this.vault.length + 1) : "";
  }

  reset() {
    this.notes.editor?.release();
    this.notes = { ...empty(), editor: null };
    this.error = null;
  }

  show() {
    const id = this.activeSpace()?.id ?? null;
    if (id === this.space) return;
    this.space = id;
    this.reset();
  }

  load(cx) {
    this.show();
    const space = this.activeSpace();
    if (!space) return;
    const want = this.pathOf(space);
    if (this.loading === want) return;
    this.loading = want;
    cx.spawn(async (cx) => {
      try {
        const nt = await read(want);
        const now = this.activeSpace();
        if (!now || this.pathOf(now) !== want) return;
        this.notes.path = want;
        this.notes.text = nt ?? notesTemplate(now.name);
        try { this.mount(); } catch (e) { this.error = `Cannot render note: ${e?.message ?? e}`; }
        this.conflicts(cx);
      } finally {
        if (this.loading === want) this.loading = null;
        cx.notify();
      }
    });
  }

  mount() {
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
      this.queue(cx);
    });
    this.notes.editor = editor;
  }

  reload(cx) {
    const space = this.activeSpace();
    if (!space || this.showSettings) return;
    const want = this.pathOf(space);
    cx.spawn(async (cx) => {
      const nt = await read(want);
      const now = this.activeSpace();
      if (!now || this.pathOf(now) !== want) return;
      if (nt !== null && this.notes.path === want && !this.notes.dirty && nt !== this.notes.text) {
        this.notes.text = nt;
        this.mount();
        cx.notify();
      }
    });
  }

  save(cx) {
    const f = this.notes;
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
        if (f.dirty) this.queue(cx);
        cx.notify();
      }
    });
  }

  // Debounced: type freely, one write after the pause.
  queue(cx) {
    const f = this.notes;
    f.due = Date.now() + 1200;
    if (f.saving || f.ticking) return;
    f.ticking = true;
    const tick = (cx) => {
      if (f.saving || !f.dirty) { f.ticking = false; return; }
      if (Date.now() >= f.due) { f.ticking = false; this.save(cx); }
      else cx.timer.after(400, tick);
    };
    cx.timer.after(400, tick);
  }

  conflicts(cx) {
    cx.spawn(async (cx) => {
      const names = [];
      for (const dir of [this.vault, `${this.vault}/Notes`]) {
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

  reveal(cx) {
    const space = this.activeSpace();
    if (!space) return;
    const file = `${base(this.vault)}/${this.rel(this.pathOf(space)).replace(/\.md$/, "")}`;
    const uri = `obsidian://open?vault=${encodeURIComponent(vaultName(this.vault))}&file=${encodeURIComponent(file)}`;
    const opener = window()?.platform === "macos" ? "open" : "xdg-open";
    cx.spawn(async () => { try { await exec(opener, [uri]); } catch {} });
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

  button(id, label, onClick, t) {
    return h_flex().id(id).h(26).px(10).gap(4).flex_none().items_center().rounded(7).cursor_pointer()
      .bg(t.chrome).border_1().border_color(t.border).text_size(12).font_medium().text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick).child(label);
  }

  settingsView(t, space) {
    const path = space ? this.pathOf(space) : null;
    const conflicts = [...this.seenConflict];
    return v_flex().flex_1().min_h(0).p(16).gap(12).overflow_y_scrollbar().children([
      div().text_size(12).text_color(t.muted).child("Vault"),
      Input.new(this.vaultInput).h(30).px(10).rounded(7).bg(t.input).border_1().border_color(t.border)
        .text_size(13).text_color(t.foreground),
      h_flex().gap(6).children([
        this.button("arctist-notes-choose", "Choose…", (_e, cx) => this.chooseVault(cx), t),
        this.button("arctist-notes-use", "Use this folder", (_e, cx) => this.saveVault(cx), t),
      ]),
      div().text_size(12).text_color(t.muted).child("Note"),
      path
        ? h_flex().gap(6).child(div().w(44).flex_none().text_size(12).text_color(t.muted).child("Notes"))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(this.rel(path)))
        : div().text_size(12).text_color(t.dim).child("No space shown"),
      div().text_size(12).text_color(t.muted)
        .child(`Plain markdown in ${base(this.vault)}. Any folder sync carries it to your other devices.`),
      conflicts.length
        ? div().text_size(12).text_color(t.blocked).child(`${conflicts.length} sync conflict file(s): ${conflicts.join(", ")}`)
        : div().text_size(12).text_color(t.dim).child(this.seenConflict.size ? "No new conflicts" : "No conflicts found"),
      this.error ? div().text_size(12).text_color(t.blocked).child(this.error) : div(),
    ]);
  }

  switchTab(tab) {
    setShared("arctist.panel", tab === "notes" ? "arctist-notes" : "arctist-board");
    run("layout.select", { stack: "panel-body", child: tab === "notes" ? "arctist-notes" : "arctist-board" });
    run("layout.show", { id: "panel" });
  }

  chips(t) {
    return h_flex().h(34).flex_none().px(12).gap(4).items_center().border_b(1).border_color(t.border)
      .children(["notes", "board"].map((tab) => h_flex().id(`arctist-${tab}`).h(24).px(9).items_center().rounded(6)
        .text_size(12).bg(tab === "notes" ? t.selected : t.chrome)
        .text_color(tab === "notes" ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => { if (tab !== "notes") this.switchTab(tab); })
        .child(tab === "notes" ? "Notes" : "Board")))
      .child(div().flex_1())
      .child(div().id("arctist-gear").size(24).flex_none().flex().items_center().justify_center()
        .rounded(6).text_size(13).text_color(this.showSettings ? t.foreground : t.muted)
        .bg(this.showSettings ? t.hover : t.chrome).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.showSettings = !this.showSettings; cx.notify(); })
        .child(icon("settings", 14, this.showSettings ? t.foreground : t.muted)));
  }

  render(cx) {
    this.show();
    if (!this.showSettings && this.notes.path === null) this.load(cx);
    const t = theme();
    const space = this.activeSpace();
    return v_flex().id("arctist-notes").size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/arctist-notes/icon.svg").size(14).flex_none().text_color(t.muted))
        .child(div().font_semibold().child("Arctist"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(space?.name ?? "No space"))
        .when(this.notes.dirty, (el) => el.child(div().size(6).rounded_full().flex_none().bg(t.ansi3)))
        .child(div().id("arctist-open").size(22).flex_none().flex().items_center().justify_center()
          .rounded(6).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
          .on_click((_e, cx) => this.reveal(cx)).child("↗")))
      .child(this.chips(t))
      .child(
        this.showSettings
          ? this.settingsView(t, space)
        : !space
          ? div().p(16).text_size(12).text_color(t.muted).child("No space shown")
        : this.error
          ? div().p(16).text_size(12).text_color(t.blocked).child(this.error)
        : v_flex().flex_1().min_h(0).children([
            this.notes.editor
              ? Editor.new(this.notes.editor).font_family(settings().font_family).flex_1().min_h(0)
              : div().p(16).text_size(12).text_color(t.muted).child("Loading note…"),
          ]));
  }
}
