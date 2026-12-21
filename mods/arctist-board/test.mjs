// Run: node ~/.config/herdr-app/mods/arctist/test.mjs
import assert from "node:assert";
import { slug, parse, toggleAt, moveAt, addAt, addFullAt, removeAt, updateAt } from "./text.js";

assert.equal(slug("~", "sp1234"), "home");
assert.equal(slug("Live2 Dev", "sp1234"), "live2-dev");
assert.equal(slug("日本語", "sp1234"), "space-1234");

const md = [
  "# demo", "", "## To do", "- [ ] one 🔴", "  detail a", "  detail b", "- [x] two", "",
  "## Doing", "- [ ] three", "", "## Done",
].join("\n");
const cols = parse(md);
assert.deepEqual(cols.map((c) => c.name), ["To do", "Doing", "Done"]);

const [one, two] = cols[0].tasks;
assert.deepEqual([one.index, one.end, one.done, one.title, one.priority], [3, 5, false, "one", "high"]);
assert.equal(one.description, "detail a\ndetail b");
// No emoji means medium, never none.
assert.deepEqual([two.index, two.end, two.done, two.title, two.priority, two.description], [6, 6, true, "two", "medium", ""]);
// Old Obsidian Tasks emoji still read.
assert.equal(parse("## To do\n- [ ] old ⏫")[0].tasks[0].priority, "high");
assert.equal(parse("## To do\n- [ ] old ⏫")[0].tasks[0].title, "old");

assert.equal(toggleAt(md.split("\n"), one)[3], "- [x] one 🔴");

// The whole block (title + description) moves to the top of the next column.
const moved = moveAt(md.split("\n"), one, cols[1].index).join("\n");
assert.equal(moved, [
  "# demo", "", "## To do", "- [x] two", "", "## Doing", "- [ ] one 🔴", "  detail a", "  detail b",
  "- [ ] three", "", "## Done",
].join("\n"));

// Editing keeps the description, changes priority and title.
const edited = updateAt(md.split("\n"), one, { title: "one!", priority: "low", description: "x" }).join("\n");
assert.deepEqual(parse(edited)[0].tasks[0], {
  index: 3, end: 4, done: false, title: "one!", priority: "low", agent: null, autorun: false, description: "x",
});
assert.equal(edited.split("\n")[3], "- [ ] one! 🔵");
// Saving without a priority keeps the task's own (medium here), never blank.
assert.equal(parse(updateAt(md.split("\n"), two, { title: "two!" }).join("\n"))[0].tasks[1].priority, "medium");

assert.equal(removeAt(md.split("\n"), one).join("\n").includes("detail a"), false);
assert.deepEqual(parse(addAt(md.split("\n"), "Doing", "four").join("\n"))[1].tasks.map((t) => t.title), ["four", "three"]);
assert.deepEqual(addAt(md.split("\n"), "Nope", "x"), md.split("\n"));

// Agent/run metadata lines stay out of the description and round-trip through updateAt.
const withAgent = updateAt(md.split("\n"), one, { agent: "claude", run: true }).join("\n");
const parsedAgent = parse(withAgent)[0].tasks[0];
assert.equal(parsedAgent.agent, "claude");
assert.equal(parsedAgent.autorun, true);
assert.equal(parsedAgent.description, "detail a\ndetail b");
assert.equal(parsedAgent.title, "one");
const cleared = parse(updateAt(withAgent.split("\n"), parsedAgent, { agent: null, run: false }).join("\n"))[0].tasks[0];
assert.equal(cleared.agent, null);
assert.equal(cleared.autorun, false);
// A task without run:: never autoruns, even with an agent.
assert.equal(parse("## To do\n- [ ] a\n  agent:: codex")[0].tasks[0].autorun, false);

const added = parse(addFullAt(md.split("\n"), "Doing", { title: "five", priority: "high", description: "line a\nline b", run: true, agent: "codex" }).join("\n"))[1].tasks[0];
assert.equal(added.title, "five");
assert.equal(added.priority, "high");
assert.equal(added.description, "line a\nline b");
assert.equal(added.autorun, true);
assert.equal(added.agent, "codex");
assert.deepEqual(addFullAt(md.split("\n"), "Nope", { title: "x" }), md.split("\n"));

console.log("arctist text: ok");
