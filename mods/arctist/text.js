// Pure text helpers for Arctist's board markdown: no herdr imports, so test.mjs can run them.
// Task line: "- [ ] title 🔴" plus optional indented description lines below it.

export const slug = (name, id) => {
  const base = (name === "~" ? "home" : name || "space").toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return base || `space-${id.slice(-4)}`;
};

export const PRIORITY_EMOJI = { high: "🔴", medium: "🟡", low: "🔵" };
// Old ⏫🔼🔽 lines still parse; writes use the circles.
const EMOJI_PRIORITY = { "🔴": "high", "🟡": "medium", "🔵": "low", "⏫": "high", "🔼": "medium", "🔽": "low" };
const PRIORITY_RE = /(🔴|🟡|🔵|⏫|🔼|🔽)\s*$/;

const headingName = (line) => {
  const m = line.match(/^##\s+(.*\S)\s*$/);
  return m ? m[1] : null;
};
const isTask = (line) => /^\s*- \[( |x|X)\]/.test(line);

// Columns with their tasks. A task's block runs to `end`, covering its description lines.
export function parse(text) {
  const lines = String(text).split("\n");
  const cols = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const name = headingName(lines[i]);
    if (name) { cur = { name, index: i, tasks: [] }; cols.push(cur); continue; }
    const m = lines[i].match(/^\s*- \[( |x|X)\]\s?(.*)$/);
    if (!m || !cur) continue;
    let end = i;
    const body = [];
    let agent = null, autorun = false;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (headingName(line) || isTask(line)) break;
      if (!/^\s{2,}\S/.test(line)) break;
      const stripped = line.replace(/^\s+/, "");
      const meta = stripped.match(/^(agent|run)::\s*(\S+)\s*$/);
      if (meta && meta[1] === "agent") agent = meta[2];
      else if (meta && meta[1] === "run") autorun = meta[2] === "true";
      else body.push(stripped);
      end = j;
    }
    const raw = m[2];
    const emoji = (raw.match(PRIORITY_RE) ?? [])[1] ?? null;
    cur.tasks.push({
      index: i, end, done: m[1].toLowerCase() === "x",
      title: raw.replace(PRIORITY_RE, "").trim(),
      priority: EMOJI_PRIORITY[emoji] ?? "medium",
      agent, autorun,
      description: body.join("\n"),
    });
    i = end;
  }
  return cols;
}

export const toggleAt = (lines, task) =>
  lines.map((line, i) => (i === task.index ? line.replace(/- \[( |x|X)\]/, task.done ? "- [ ]" : "- [x]") : line));

// Replace a task's block with new title, priority, done and description.
export function updateAt(lines, task, next) {
  const done = next.done ?? task.done;
  const emoji = PRIORITY_EMOJI[next.priority ?? task.priority ?? "medium"] ?? "";
  const head = `- [${done ? "x" : " "}] ${(next.title ?? task.title).trim()}${emoji ? ` ${emoji}` : ""}`;
  const agent = (next.agent === undefined ? task.agent : next.agent) || null;
  const autorun = next.run === undefined ? task.autorun : !!next.run;
  const body = String(next.description ?? task.description ?? "")
    .split("\n").map((line) => line.trim()).filter(Boolean).map((line) => `  ${line}`);
  if (autorun) body.push("  run:: true");
  if (agent) body.push(`  agent:: ${agent}`);
  const out = [...lines];
  out.splice(task.index, task.end - task.index + 1, head, ...body);
  return out;
}

// Lift a whole block (task plus description) and put it first in `heading`.
export function moveAt(lines, task, heading) {
  const out = [...lines];
  const block = out.splice(task.index, task.end - task.index + 1);
  const at = heading > task.index ? heading - block.length : heading;
  out.splice(at + 1, 0, ...block);
  return out;
}

export function addAt(lines, heading, text) {
  const at = lines.findIndex((line) => headingName(line) === heading);
  if (at < 0) return lines;
  const out = [...lines];
  out.splice(at + 1, 0, `- [ ] ${text}`);
  return out;
}

// Insert a full task block under `heading`: priority emoji, indented description and metadata lines.
export function addFullAt(lines, heading, task) {
  const at = lines.findIndex((line) => headingName(line) === heading);
  if (at < 0) return lines;
  const emoji = PRIORITY_EMOJI[task.priority ?? "medium"] ?? "";
  const head = `- [ ] ${String(task.title ?? "").trim()}${emoji ? ` ${emoji}` : ""}`;
  const body = String(task.description ?? "")
    .split("\n").map((line) => line.trim()).filter(Boolean).map((line) => `  ${line}`);
  if (task.run) body.push("  run:: true");
  if (task.agent) body.push(`  agent:: ${task.agent}`);
  const out = [...lines];
  out.splice(at + 1, 0, head, ...body);
  return out;
}

export const removeAt = (lines, task) =>
  lines.filter((_line, i) => i < task.index || i > task.end);
