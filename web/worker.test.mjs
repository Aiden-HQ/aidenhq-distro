// get.aidenhq.ai's installer: the newest promoted core release's install.sh (by name, never GitHub's latest), else the legacy
// line's latest; each cached, with the last good copy when GitHub fails.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareCore, installer, isCut, isCutCore } from "./worker.js";

const repo = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const coreRepo = readFileSync(new URL("../core/install.sh", import.meta.url), "utf8");
const bake = (text, rel) => text.replace(/^DEFAULT_RELEASE=.*$/m, `DEFAULT_RELEASE=${rel}`).replace(/^RELEASE_SHA256=""$/m, `RELEASE_SHA256="${"a".repeat(64)}"`)
  .replace(/^RELEASE_COMMIT=""$/m, `RELEASE_COMMIT="${"b".repeat(40)}"`);
const cut = (rel) => bake(repo, rel);
const coreCut = (rel) => bake(coreRepo, rel);
// The Cache API, as the worker uses it: match and put by URL; `expire` drops the fresh copies as their max-age would.
function cache() {
  const m = new Map();
  return {
    m,
    match: async (k) => (m.has(k) ? new Response(m.get(k)) : undefined),
    put: async (k, r) => void m.set(k, await r.text()),
    expire: () => { m.delete("https://get.aidenhq.ai/.installer/fresh"); m.delete("https://get.aidenhq.ai/.installer/core-fresh"); },
  };
}
const rel = (tag, o = {}) => ({ tag_name: tag, draft: false, prerelease: false, ...o });
/** GitHub, answering by URL: the releases list (pages of `list`), each tag's install.sh, and latest's; `down` fails everything. */
function github({ list = [], assets = {}, latest = null } = {}) {
  const calls = [];
  const s = { down: false, list, assets, latest };
  const get = async (u, init) => {
    calls.push({ u, auth: init?.headers?.authorization });
    if (s.down) throw new Error("network");
    const page = /[?&]page=(\d+)/.exec(u);
    if (u.startsWith("https://api.github.com/") && page) return Response.json(s.list.slice((page[1] - 1) * 100, page[1] * 100));
    if (u.endsWith("/releases/latest/download/install.sh")) return s.latest ? new Response(s.latest) : new Response("nope", { status: 404 });
    const tag = /\/download\/([^/]+)\/install\.sh$/.exec(u)?.[1];
    return tag && s.assets[tag] ? new Response(s.assets[tag]) : new Response("nope", { status: 404 });
  };
  return { calls, get, s };
}

test("only a cut installer counts: the repos' own copies don't, and a core one only for its own tag", () => {
  assert.equal(isCut(repo), false);
  assert.equal(isCut(cut("2026.11.18.1")), true);
  assert.equal(isCut(coreCut("core-2026.12.9.12")), false, "the legacy check never takes a core installer");
  assert.equal(isCutCore(coreRepo, "core-unreleased"), false);
  assert.equal(isCutCore(coreCut("core-2026.12.9.12"), "core-2026.12.9.12"), true);
  assert.equal(isCutCore(coreCut("core-2026.12.9.11"), "core-2026.12.9.12"), false);
  assert.equal(isCutCore(cut("2026.12.9"), "2026.12.9"), false);
});

test("core names order part by part", () => {
  assert.equal(compareCore("core-2026.12.9.12", "core-2026.12.9.9"), 1);
  assert.equal(compareCore("core-2026.12.10", "core-2026.12.9.12"), 1);
  assert.equal(compareCore("core-2026.12.9", "core-2026.12.9.1"), -1);
});

test("no core release promoted: the legacy latest is served, and the answer is cached like a copy", async () => {
  const c = cache();
  const g = github({ list: [rel("core-2026.12.9.12", { prerelease: true }), rel("v2026.12.9")], latest: cut("2026.12.9") });
  assert.equal(await installer(c, g.get), cut("2026.12.9"));
  assert.equal(await installer(c, g.get), cut("2026.12.9"));
  assert.equal(g.calls.length, 2, "one releases read and one legacy download, then both from the cache");
});

test("the newest promoted core release by name is served, not GitHub's latest, not a pre-release or a draft", async () => {
  const c = cache();
  const list = [
    rel("core-2026.12.10", { prerelease: true }), rel("core-2026.12.10.1", { draft: true }), rel("v2026.12.9"),
    rel("core-2026.12.9.9"), rel("core-2026.12.9.12"), rel("core-2026.12.9.2"),
  ];
  const assets = Object.fromEntries(["core-2026.12.9.9", "core-2026.12.9.12", "core-2026.12.9.2", "core-2026.12.10"].map((t) => [t, coreCut(t)]));
  const g = github({ list, assets, latest: cut("2026.12.9") });
  assert.equal(await installer(c, g.get, "tok"), coreCut("core-2026.12.9.12"));
  assert.equal(g.calls[0].auth, "Bearer tok");
  assert.ok(!g.calls.some((x) => x.u.includes("/latest/")), "GitHub's latest is never asked");
});

test("every page is read: the promoted release may be past the first 100", async () => {
  const list = [...Array.from({ length: 150 }, (_, i) => rel(`core-2026.12.${10 + Math.floor(i / 20)}.${i}`, { prerelease: true })), rel("core-2026.12.9.12")];
  const g = github({ list, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") } });
  assert.equal(await installer(cache(), g.get), coreCut("core-2026.12.9.12"));
});

test("an asset not baked for its tag is not served; GitHub failing serves the last good core copy, never the legacy one", async () => {
  const c = cache();
  const g = github({ list: [rel("core-2026.12.9.12")], assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") }, latest: cut("2026.12.9") });
  assert.equal(await installer(c, g.get), coreCut("core-2026.12.9.12"));
  c.expire(); g.s.down = true;
  assert.equal(await installer(c, g.get), coreCut("core-2026.12.9.12"));
  c.expire(); g.s.down = false; g.s.assets["core-2026.12.9.12"] = coreCut("core-2026.12.9.11");
  assert.equal(await installer(c, g.get), coreCut("core-2026.12.9.12"), "a mismatched asset falls back to the last good core copy");
});

test("legacy only, GitHub failing: the last good legacy copy; nothing good yet: no installer", async () => {
  const c = cache();
  const g = github({ list: [], latest: cut("2026.11.18") });
  assert.equal(await installer(c, g.get), cut("2026.11.18"));
  c.expire(); g.s.down = true;
  assert.equal(await installer(c, g.get), cut("2026.11.18"));
  assert.equal(await installer(cache(), github({ list: [], latest: repo }).get), null);
  const down = github(); down.s.down = true;
  assert.equal(await installer(cache(), down.get), null);
});
