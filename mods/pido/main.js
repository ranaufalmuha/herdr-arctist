// pido: project rail (Discord-style) + Pido chat. Click an initial to jump to that project's space.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { spaces, agents, exec, home, checking, theme, settings, run, notify, shared } from "herdr";

const NAME = "pido";
const PROMPT = "You are Pido, the orchestrator and harness of this Herdr desktop, not a worker. Read ~/.claude/skills/pido/SKILL.md and follow it: I chat only with you here. HARD RULE: you never execute work yourself (no edits, ssh, git, builds, tests) — every task, even one file, must start a brand-new worker with `orchestrator spawn` in that project's space. Reply ready when loaded.";
const ORDER = ["blocked", "working", "done", "idle"];
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const EMOJI = /^(?:[#*0-9]️?⃣|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=️)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))️?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:‍\p{Extended_Pictographic}\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}‍])/u;
const tone = (t, s) => (s === "blocked" ? t.blocked : s === "working" ? t.working : s === "done" ? t.done : t.idle);
const ago = (ms) => {
  if (!ms) return "";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 10 ? "now" : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

const initial = (s) => EMOJI.exec(s)?.[0] ?? ([...s][0]?.toUpperCase() ?? "?");
const ink = (fill) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16));
  return (299 * r + 587 * g + 114 * b > 155000) ? "#151515" : "#ffffff";
};
const fillOf = (t, id) => {
  const c = (shared("space.colors") ?? {})[id] ?? "ansi6";
  return /^#[0-9a-f]{6}$/i.test(c) ? c : (MARK[c] ?? t[c] ?? MARK.ansi6);
};

function orchestrator() {
  const list = agents();
  return list.find((a) => a.space_name === "pido") ?? list.find((a) => a.space_name === "Orchestrator") ?? null;
}

export default class Pido extends View {
  init(_props, cx) {
    this.screen = "";
    this.screenKey = null;
    this.error = null;
    this.input = InputState.new({ placeholder: "Message Pido…" });
    this.input.on("submit", (_e, cx) => this.send(cx));
    this.ensure(cx);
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

  // Narrow right rail of every project (space) as initials, Discord-bar style.
  rail(t, all) {
    const projects = all.filter((s) => s.name !== "pido");
    return v_flex().id("pido-projects").w(46).flex_none().min_h(0).border_l(1).border_color(t.border)
      .bg(t.chrome).items_center().gap(5).py(6)
      .child(v_flex().id("pido-project-list").flex_1().min_h(0).overflow_y_scrollbar().items_center().gap(5).pb(4)
      .children(projects.map((s) => {
        const fill = fillOf(t, s.id);
        const urgent = s.status === "blocked" || s.status === "working" || s.status === "done";
        const active = s.active;
        return h_flex().id(`pido-project-${s.id}`).size(32).flex_none().rounded(8).items_center().justify_center()
          .bg(fill).opacity(s.status ? 1 : 0.5)
          .border(active ? 2 : 1).border_color(active ? t.accent : (urgent ? tone(t, s.status) : t.border))
          .text_size(13).font_bold().text_color(ink(fill))
          .cursor_pointer().hover((h) => h.opacity(1))
          .tooltip(`${s.name}${s.machine ? ` · ${s.machine}` : ""}${s.status ? ` · ${s.status}` : ""}`)
          .on_click(() => run("space.select", { id: s.id }))
          .child(initial(s.name))
          .when(urgent, (el) => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded(4)
            .border_1().border_color(t.chrome).bg(tone(t, s.status))));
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
    const list = agents(), all = spaces();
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
