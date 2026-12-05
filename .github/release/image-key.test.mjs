import { afterAll, test } from "bun:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isoWeek, withKeys } from "./image-key.mjs";

const NOW = new Date("2026-11-25T03:00:00Z");
const kernel = mkdtempSync(join(tmpdir(), "image-key-"));
const put = (f, body) => { mkdirSync(join(kernel, f, ".."), { recursive: true }); writeFileSync(join(kernel, f), body); };
put("a/Dockerfile", "FROM scratch\n");
put("b/Dockerfile", "FROM ${BASE}\n");
put("c/Dockerfile", "FROM scratch\n");
const chains = [[{ name: "a", context: "a" }, { name: "b", context: "b", base: "a" }], [{ name: "c", context: "c" }]];
const keys = (c = chains, now = NOW) => Object.fromEntries(withKeys(c, kernel, now).flat().map((i) => [i.name, i.key]));

test("a key is stable and depends on content, parent, week and version", () => {
  const k = keys();
  assert.deepEqual(keys(), k);
  assert.equal(k.a, k.c, "identical content, no parent: the same key (the registry repo tells them apart)");
  put("a/app.js", "1");
  const k2 = keys();
  assert.notEqual(k2.a, k.a);
  assert.notEqual(k2.b, k.b, "a child's key follows its parent's");
  assert.equal(k2.c, k.c, "an unrelated image keeps its key");
  chmodSync(join(kernel, "a/app.js"), 0o755);
  assert.notEqual(keys().a, k2.a, "the executable bit counts");
  symlinkSync("app.js", join(kernel, "c/link"));
  assert.notEqual(keys().c, k.c, "a symlink counts");
  assert.notEqual(keys(chains, new Date("2026-12-02T03:00:00Z")).a, k2.a, "a new week rebuilds");
});

test("an extra named context counts, and an image without one keeps its key", () => {
  put("x/y.txt", "1");
  const withCtx = (c) => keys([[{ name: "a", context: "a", contexts: { x: "x" } }]], NOW).a;
  const base = keys().a, k = withCtx();
  assert.notEqual(k, base);
  put("x/y.txt", "2");
  assert.notEqual(withCtx(), k);
  assert.equal(keys().a, base);
});

test("a Dockerfile path counts, and an image without one keeps its key", () => {
  const withDf = (df) => keys([[{ name: "a", context: "a", dockerfile: df }]], NOW).a;
  assert.notEqual(withDf("k/Dockerfile"), keys().a);
  assert.notEqual(withDf("k/Dockerfile"), withDf("j/Dockerfile"));
});

test("the product sha counts for an image whose Dockerfile declares it, and only for that one", () => {
  put("k/Dockerfile", 'FROM scratch\nARG AIDENHQ_PRODUCT_SHA=""\n');
  const sha = (x) => x.repeat(40);
  const run = (s) => withKeys([[{ name: "k", context: "k" }, { name: "a", context: "a" }]], kernel, NOW, s).flat();
  const [k1, a1] = run(sha("1")), [k2, a2] = run(sha("2")), [, a0] = run("");
  assert.deepEqual(k1.args, { AIDENHQ_PRODUCT_SHA: sha("1") });
  assert.notEqual(k1.key, k2.key);
  assert.equal(a1.args, undefined);
  assert.equal(a1.key, a2.key);
  assert.equal(a1.key, a0.key);
  for (const decl of ["  ARG AIDENHQ_PRODUCT_SHA", "arg\tAIDENHQ_PRODUCT_SHA=x"]) {
    put("k/Dockerfile", `FROM scratch\n${decl}\n`);
    assert.deepEqual(run(sha("1"))[0].args, { AIDENHQ_PRODUCT_SHA: sha("1") }, decl);
  }
});

test("git and node_modules are not part of the context", () => {
  const before = keys();
  put("c/.git/HEAD", "x"); put("c/node_modules/x/index.js", "x");
  assert.deepEqual(keys(), before);
});

test("a base in an earlier chain gives its key to the chains that name it, and an unknown base is an error", () => {
  const shared = [[{ name: "s", context: "a", shared: true }], [{ name: "t", context: "b", base: "s" }]];
  const [[s], [t]] = withKeys(shared, kernel, NOW);
  assert.equal(t.base_key, s.key);
  assert.notEqual(withKeys(shared, kernel, NOW)[1][0].key, withKeys([[{ name: "s", context: "c", shared: true }], shared[1]], kernel, NOW)[1][0].key);
  assert.throws(() => withKeys([shared[1], shared[0]], kernel, NOW));
  assert.throws(() => withKeys([[{ name: "s", context: "a" }], shared[1]], kernel, NOW), /only a chain after the shared ones/);
  assert.throws(() => withKeys([[{ name: "s", context: "a", shared: true }], [{ name: "u", context: "b", base: "s", shared: true }]], kernel, NOW), /only a chain after the shared ones/);
});

test("a base that is not earlier in the chain is an error", () => {
  assert.throws(() => withKeys([[{ name: "b", context: "b", base: "a" }]], kernel, NOW));
});

test("isoWeek", () => {
  assert.equal(isoWeek(new Date("2026-11-25T00:00:00Z")), "2026-W48");
  assert.equal(isoWeek(new Date("2027-01-01T00:00:00Z")), "2026-W53");
  assert.equal(isoWeek(new Date("2024-12-30T00:00:00Z")), "2025-W01");
});

afterAll(() => rmSync(kernel, { recursive: true }));
