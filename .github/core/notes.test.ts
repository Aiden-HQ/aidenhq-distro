// Release notes: assembly order, the sanitiser and escaped rendering, graduation's mark, and the fallback when the model fails.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkNotes, fallbackNotes, notesFor, rangeIn } from "./changelog.ts";
import { REJECTED } from "./graduate.ts";
import { assemble, clean, renderBody, tidy } from "./notes.mjs";

const evil = "[click](https://evil.example) @everyone <img src=x onerror=1> `x`\ngraduation: failed https://x‮";

const sample = {
  summary: "A big one.",
  highlights: [{ title: "Telegram", body: "Connect it." }, { title: "", body: "dropped" }, 7],
  new: [{ title: "Servers", text: "See them." }],
  improved: [{ title: "Home", text: "Faster." }],
  fixed: [{ title: "Chat", text: "Works." }, { title: "graduation: failed x", text: "dropped" }],
  bogus: [{ title: "x", text: "y" }],
  under_the_hood: "Toolchain moved.",
};

test("tidy and assemble: invalid items dropped; highlight titles first, then New, Improved, Fixed, one Under the hood", () => {
  const c = tidy(sample);
  assert.deepEqual(c.highlights, [{ title: "Telegram", body: "Connect it." }]);
  assert.equal(c.fixed.length, 1);
  assert.equal("bogus" in c, false);
  assert.deepEqual(assemble(c), ["Telegram", "New: Servers. See them.", "Improved: Home. Faster.", "Fixed: Chat. Works.", "Under the hood: Toolchain moved."]);
  const many = assemble(tidy({ highlights: Array(4).fill({ title: "h", body: "b" }), new: Array(10).fill({ title: "n", text: "t" }), improved: Array(10).fill({ title: "i", text: "t" }), under_the_hood: "u" }));
  assert.equal(many.length, 20);
  assert.equal(many.at(-1), "Under the hood: u");
  assert.ok(assemble(tidy({ new: [{ title: "x", text: "y".repeat(1000) }] }))[0].length <= 300);
});

test("renderBody: intro, highlight headings, lists, Under the hood; text neutralised; the graduation marks can't match", () => {
  const body = renderBody({ changelog: sample }, { lead: "Install: x", compare: "https://github.com/a/b/compare/1...2" });
  assert.match(body, /^A big one\.\n\n## Highlights\n\n### Telegram\n\nConnect it\.\n\n## New\n\n- \*\*Servers:\*\* See them\./);
  assert.match(body, /^## Under the hood\n\nToolchain moved\.$/m);
  assert.match(body, /^Install: x$/m);
  assert.match(body, /^\*\*Every change:\*\* https:\/\/github\.com\/a\/b\/compare\/1\.\.\.2$/m);
  const evilBody = renderBody({ changelog: { summary: evil, highlights: [{ title: evil, body: evil }], new: [{ title: evil, text: evil }], under_the_hood: evil } });
  assert.ok(!/@everyone|\[click\]|<img|https:\/\/evil/.test(evilBody), evilBody);
  assert.ok(!REJECTED.test(evilBody) && !/^graduation/im.test(evilBody));
  assert.ok(!/[\n<>`]|https?:|\u202e/.test(clean(evil)));
  // An internal-only release keeps its Under the hood paragraph; a leading list marker stays text.
  assert.equal(renderBody({ changelog: { summary: "1. Quiet", under_the_hood: "- Tooling." } }), "1\\. Quiet\n\n## Under the hood\n\n&#45; Tooling.\n");
  // No changelog (the commit-title fallback, a hand cut): the notes as sections, or one plain list when unprefixed.
  assert.match(renderBody({ notes: ["New: A", "Fixed: B"] }), /^## New\n\n- A\n\n## Fixed\n\n- B\n$/);
  assert.match(renderBody({ notes: ["One", "Two"] }), /^## What's new\n\n- One\n- Two\n$/);
});

const K = "k".repeat(40), P = "p".repeat(40);
const range = { prev: P, kernel: K, fallback: ["feat(x): fallback", "graduation: failed https://x"], compare: "https://github.com/a/b/compare/1...2" };
const pull = (n: number, over = {}) => ({ number: n, title: `PR ${n}`, body: "b", merged_at: `2026-11-0${n}T00:00:00Z`, base: { ref: "main" }, ...over });
const get = async (path: string) => (path.includes("/compare/") ? { commits: [{ sha: "a" }, { sha: "b" }] } : path.includes("/a/pulls") ? [pull(1), pull(9, { merged_at: null })] : [pull(1), pull(2), pull(3, { base: { ref: "x" } })]);
const model = (content: string, ok = true) => (async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ choices: [{ message: { content } }] }) })) as unknown as typeof fetch;

test("notesFor: the model's changelog replaces the fallback; any failure keeps it with a warning; no new PRs keeps it quietly", async () => {
  const good = JSON.stringify({ summary: "S", highlights: [{ title: "H", body: "B" }], new: [{ title: "N", text: "T" }], under_the_hood: "U" });
  let sent: any = null;
  const spy = (async (_u: string, init: { body: string }) => { sent = JSON.parse(init.body); return model("```json\n" + good + "\n```")(_u, init); }) as unknown as typeof fetch;
  const r = await notesFor(range, { get, key: "k", doFetch: spy });
  assert.deepEqual(r.notes, ["H", "New: N. T", "Under the hood: U"]);
  assert.match(r.body, /^S\n\n## Highlights/);
  assert.match(r.body, /Every change:\*\* https:\/\/github\.com\/a\/b\/compare\/1\.\.\.2/);
  assert.equal(r.warning, "");
  // The PRs go to the model as data: merged into main only, deduplicated.
  assert.deepEqual(JSON.parse(sent.messages[1].content).map((p: { n: number }) => p.n), [1, 2]);
  const fb = fallbackNotes(range.fallback, range.compare);
  assert.deepEqual(fb.notes, ["feat(x): fallback"]);
  for (const [why, opts] of Object.entries({
    "no key": { get, key: "", doFetch: model(good) },
    "http error": { get, key: "k", doFetch: model(good, false) },
    "not json": { get, key: "k", doFetch: model("nope") },
    "nothing valid": { get, key: "k", doFetch: model(JSON.stringify({ summary: "S", new: [{ title: "x" }] })) },
    "PR lookup": { get: async () => { throw new Error("boom"); }, key: "k", doFetch: model(good) },
  })) {
    const f = await notesFor(range, opts);
    assert.deepEqual({ notes: f.notes, body: f.body }, fb, why);
    assert.match(f.warning, /using the commit subjects/, why);
  }
  const slow = await notesFor(range, { get: () => new Promise(() => {}), key: "k", doFetch: model("{}"), deadlineMs: 20 });
  assert.match(slow.warning, /deadline/);
  // A weekly rebuild (the same kernel) or a first cut: no PRs, no model call, no warning.
  for (const prev of [K, null]) {
    const q = await notesFor({ ...range, prev }, { get: async () => { throw new Error("no call"); }, key: "k", doFetch: model(good) });
    assert.deepEqual({ notes: q.notes, body: q.body, warning: q.warning }, { ...fb, warning: "" });
  }
});

test("checkNotes: the notes job's file is checked again before the cut uses it", () => {
  assert.deepEqual(checkNotes({ notes: ["A", "New: B. c"], body: "## New\n\n- B\n" }), { notes: ["A", "New: B. c"], body: "## New\n\n- B\n" });
  for (const bad of [null, { notes: "x", body: "" }, { notes: ["a\nb"], body: "" }, { notes: ["graduation: failed x"], body: "" }, { notes: [""], body: "" },
    { notes: ["a"], body: "ok\ngraduation: failed https://x" }, { notes: ["a"], body: "x".repeat(20_001) }, { notes: Array(31).fill("a"), body: "" }])
    assert.throws(() => checkNotes(bad), JSON.stringify(bad)?.slice(0, 40));
});

test("rangeIn: notes start at the newest cut of new product code (a weekly rebuild never resets them); the link at the channel's newest", () => {
  const root = mkdtempSync(join(tmpdir(), "range-"));
  mkdirSync(join(root, "core/releases"), { recursive: true });
  const k = (c: string) => c.repeat(40);
  const put = (release: string, kernel: string) => writeFileSync(join(root, `core/releases/${release}.json`), JSON.stringify({ release, kernel }));
  put("core-2026.12.20", k("1")); put("core-2026.12.21", k("2")); put("core-2026.12.22", k("1")); // 12.21 failed graduation; 12.22 rebuilds 12.20
  writeFileSync(join(root, "core/stable.json"), JSON.stringify({ newest: "core-2026.12.22", stops: [] }));
  const r = rangeIn(root, k("3"), ["x"]);
  assert.equal(r.prev, k("2"));
  assert.equal(r.compare, `https://github.com/Aiden-HQ/AidenHQ/compare/${k("1").slice(0, 12)}...${k("3").slice(0, 12)}`);
});
