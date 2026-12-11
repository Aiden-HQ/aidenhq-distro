// get.aidenhq.ai's installer: the stable channel's newest release's install.sh, cached, with the last good copy when GitHub fails.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coreInstaller, isCutCore, readCapped } from "./worker.js";

const coreRepo = readFileSync(new URL("../core/install.sh", import.meta.url), "utf8");
const bake = (text, rel) => text.replace(/^DEFAULT_RELEASE=.*$/m, `DEFAULT_RELEASE=${rel}`).replace(/^RELEASE_SHA256=""$/m, `RELEASE_SHA256="${"a".repeat(64)}"`)
  .replace(/^RELEASE_COMMIT=""$/m, `RELEASE_COMMIT="${"b".repeat(40)}"`);
const coreCut = (rel) => bake(coreRepo, rel);
// The Cache API, as the worker uses it: match and put by URL; `expire` drops the fresh copy as its max-age would.
function cache() {
  const m = new Map();
  return { m, match: async (k) => (m.has(k) ? new Response(m.get(k)) : undefined), put: async (k, r) => void m.set(k, await r.text()), expire: () => { m.delete("https://get.aidenhq.ai/.installer/core-fresh"); } };
}
const github = (answers) => {
  const calls = [];
  const get = async (u) => { calls.push(u); const a = answers.shift(); if (a instanceof Error) throw a; return a; };
  return { calls, get };
};

test("only a cut installer counts: the repo's own copy doesn't, and one only for its own tag", () => {
  assert.equal(isCutCore(coreRepo, "core-unreleased"), false);
  assert.equal(isCutCore(coreCut("core-2026.12.9.12"), "core-2026.12.9.12"), true);
  assert.equal(isCutCore(coreCut("core-2026.12.9.11"), "core-2026.12.9.12"), false);
  assert.equal(isCutCore(coreCut("core-2026.12.9"), "2026.12.9"), false);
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

test("the channel's newest release's installer (not GitHub's latest), cached", async () => {
  const c = cache();
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: ["core-2026.12.8.12"] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12"), "core-2026.12.10": coreCut("core-2026.12.10") } });
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"));
  assert.equal(await coreInstaller(c, d.get), coreCut("core-2026.12.9.12"));
  assert.equal(d.s.calls.length, 2, "one channel read and one download, then the cache");
  assert.ok(!d.s.calls.some((u) => u.includes("/latest/") || u.includes("api.github.com")));
});

test("a cold cache that cannot fetch the newest installer: the last good copy, else nothing", async () => {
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
  assert.equal(await coreInstaller(cache(), distro().get), null, "nothing promoted: no installer (502)");
  const down = distro(); down.s.down = true;
  assert.equal(await coreInstaller(cache(), down.get), null);
});

test("a valid fresh installer is served when the cache write fails, and the failure is logged", async () => {
  const c = cache(); c.put = async () => { throw new Error("quota"); };
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: [] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") } });
  const logs = [];
  assert.equal(await coreInstaller(c, d.get, (e) => logs.push(e)), coreCut("core-2026.12.9.12"));
  assert.ok(logs.includes("installer-cache-put-failed"));
});

test("an invalid asset falls back to the last good copy; neither source valid is null; both are logged", async () => {
  const c = cache();
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: [] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") } });
  await coreInstaller(c, d.get);
  c.expire(); d.s.assets["core-2026.12.9.12"] = "not an installer";
  const logs = [];
  assert.equal(await coreInstaller(c, d.get, (e) => logs.push(e)), coreCut("core-2026.12.9.12"));
  assert.ok(logs.includes("installer-fetch-failed"));
  assert.equal(await coreInstaller(cache(), d.get, () => {}), null);
});

test("a throwing cache read is a miss: the origin is still contacted; a throwing last-good read with a dead origin is null", async () => {
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: [] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") } });
  const c = cache(); c.match = async () => { throw new Error("cache down"); };
  assert.equal(await coreInstaller(c, d.get, () => {}), coreCut("core-2026.12.9.12"));
  d.s.down = true;
  assert.equal(await coreInstaller(c, d.get, () => {}), null);
});

test("an oversized body is refused while streaming", async () => {
  assert.equal(await readCapped(new Response("ok")), "ok");
  await assert.rejects(readCapped(new Response("x".repeat(100)), 10), /over 10 bytes/);
  const d = distro({ channel: { newest: "core-2026.12.9.12", stops: [] }, assets: { "core-2026.12.9.12": coreCut("core-2026.12.9.12") + "#".repeat(2 << 20) } });
  assert.equal(await coreInstaller(cache(), d.get, () => {}), null);
});
