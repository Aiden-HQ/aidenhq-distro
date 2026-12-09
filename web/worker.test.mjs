// get.aidenhq.ai's installer: legacy, GitHub's latest published install.sh; core, the stable channel's newest release's. Each is
// cached, with the last good copy when GitHub fails, and the core line never falls back to legacy.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coreInstaller, installer, isCut, isCutCore } from "./worker.js";

const repo = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const coreRepo = readFileSync(new URL("../core/install.sh", import.meta.url), "utf8");
const bake = (text, rel) => text.replace(/^DEFAULT_RELEASE=.*$/m, `DEFAULT_RELEASE=${rel}`).replace(/^RELEASE_SHA256=""$/m, `RELEASE_SHA256="${"a".repeat(64)}"`)
  .replace(/^RELEASE_COMMIT=""$/m, `RELEASE_COMMIT="${"b".repeat(40)}"`);
const cut = (rel) => bake(repo, rel);
const coreCut = (rel) => bake(coreRepo, rel);
// The Cache API, as the worker uses it: match and put by URL; `expire` drops the fresh copy as its max-age would.
function cache() {
  const m = new Map();
  return { m, match: async (k) => (m.has(k) ? new Response(m.get(k)) : undefined), put: async (k, r) => void m.set(k, await r.text()), expire: () => { m.delete("https://get.aidenhq.ai/.installer/fresh"); m.delete("https://get.aidenhq.ai/.installer/core-fresh"); } };
}
const github = (answers) => {
  const calls = [];
  const get = async (u) => { calls.push(u); const a = answers.shift(); if (a instanceof Error) throw a; return a; };
  return { calls, get };
};

test("only a cut installer counts: the repos' own copies don't, and a core one only for its own tag", () => {
  assert.equal(isCut(repo), false);
  assert.equal(isCut(cut("2026.11.18.1")), true);
  assert.equal(isCut(coreCut("core-2026.12.9.12")), false, "the legacy check never takes a core installer");
  assert.equal(isCutCore(coreRepo, "core-unreleased"), false);
  assert.equal(isCutCore(coreCut("core-2026.12.9.12"), "core-2026.12.9.12"), true);
  assert.equal(isCutCore(coreCut("core-2026.12.9.11"), "core-2026.12.9.12"), false);
  assert.equal(isCutCore(cut("2026.12.9"), "2026.12.9"), false);
});

test("the latest release's installer is served and cached; GitHub failing serves the last good copy", async () => {
  const c = cache();
  const g = github([new Response(cut("2026.11.18")), new Response("nope", { status: 503 }), new Error("network"), new Response(repo)]);
  assert.equal(await installer(c, g.get), cut("2026.11.18"));
  assert.match(g.calls[0], /\/releases\/latest\/download\/install\.sh$/);
  assert.equal(await installer(c, g.get), cut("2026.11.18"));
  assert.equal(g.calls.length, 1, "a fresh copy is served from the cache");
  for (let i = 0; i < 3; i++) { c.expire(); assert.equal(await installer(c, g.get), cut("2026.11.18")); }
  assert.equal(g.calls.length, 4);
});

test("nothing good yet and GitHub failing: no installer", async () => {
  assert.equal(await installer(cache(), github([new Error("network")]).get), null);
  assert.equal(await installer(cache(), github([new Response(repo)]).get), null);
});

/** GitHub by URL for the core line: the channel file on main and each tag's install.sh; `down` fails everything. */
function distro({ channel = { newest: null, stops: [] }, assets = {} } = {}) {
  const s = { down: false, channel, assets, calls: [] };
  const get = async (u) => {
    s.calls.push(u);
    if (s.down) throw new Error("network");
    if (u === "https://raw.githubusercontent.com/Aiden-HQ/aidenhq-distro/main/core/stable.json") return Response.json(s.channel);
    const tag = /\/download\/([^/]+)\/install\.sh$/.exec(u)?.[1];
    return tag && s.assets[tag] ? new Response(s.assets[tag]) : new Response("nope", { status: 404 });
  };
  return { s, get };
}

test("core: the channel's newest release's installer, never GitHub's latest; cached like the legacy copy", async () => {
  const c = cache();
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: ["core-2026.12.8.12"] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12"), "core-2026.12.10": coreCut("core-2026.12.10") } });
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"));
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"));
  assert.equal(d.s.calls.length, 2, "one channel read and one download, then the cache");
  assert.ok(!d.s.calls.some((u) => u.includes("/latest/") || u.includes("api.github.com")));
});

test("core with a cold cache never serves legacy: the last good core copy, else nothing", async () => {
  const c = cache();
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: [] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") } });
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"));
  c.expire(); d.s.down = true;
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"));
  c.expire(); d.s.down = false; d.s.channel = { newest: "core-2026.12.10", stops: [] };
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"), "a newest whose installer can't be fetched keeps the last good core copy");
  d.s.assets["core-2026.12.10"] = coreCut("core-2026.12.9.12");
  c.expire();
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"), "an installer baked for another tag is not served");
  assert.equal(await coreInstaller(cache(), distro().get), null, "nothing promoted: no installer (502), not legacy");
  const down = distro(); down.s.down = true;
  assert.equal(await coreInstaller(cache(), down.get), null);
});
