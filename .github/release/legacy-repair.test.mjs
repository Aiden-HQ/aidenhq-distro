// The deliberate plain-name legacy repair path: the tag check, publish/latest fields, the baseline and the graduation skip.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { descendsFromBridge, fullPlain, graduates, legacyBaseline, legacyRepair, PLAIN, plainTagAllowed, plainTagIsNewest, publishFields, repairCut } from "./legacy-repair.mjs";
import { pick } from "./graduate.mjs";
import { tagPrefix } from "./nightly.mjs";

const K = "b".repeat(40);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const rel = (tag_name, { prerelease = false, draft = false } = {}) => ({ tag_name, prerelease, draft });
const kernels = { "2026.12.5.1": "bridge", "2026.12.3.3": "stranded" };
const repairGet = (releases = [rel("2026.12.5.1"), rel("2026.12.3.3")], { kernel = true, core = false, compareStatus = "ahead" } = {}) => async (path) => {
  if (path.includes("/releases?per_page=100&page=")) return path.endsWith("page=1") ? releases : [];
  if (path.includes("/contents/kernel?ref=")) return kernel ? [{ type: "dir" }] : null;
  if (path.includes("/contents/core?ref=")) return core ? [{ type: "dir" }] : null;
  if (path.includes("/contents/releases/")) {
    const tag = /releases\/([^?]+)\.json/.exec(path)[1];
    return { content: b64({ kernel: kernels[tag] }) };
  }
  if (path.includes("/compare/")) return { status: compareStatus };
  throw new Error(`unexpected read ${path}`);
};
// "fix" is a v-capable repair kernel; "stranded" is the plain-only old one.
const vNames = async (_get, kernel) => kernel !== "stranded";

test("a plain tag is a legacy repair only when it is newest, its kernel is the legacy line and it reads v names", async () => {
  assert.equal(await legacyRepair(repairGet(), { tag: "2026.12.10", kernel: "fix" }, vNames), true);
  assert.equal(await legacyRepair(repairGet(undefined, { core: true }), { tag: "2026.12.10", kernel: "fix" }, vNames), false, "a core-tree commit is not legacy");
  assert.equal(await legacyRepair(repairGet(undefined, { kernel: false }), { tag: "2026.12.10", kernel: "fix" }, vNames), false, "a commit without kernel/ is not legacy");
  assert.equal(await legacyRepair(repairGet(), { tag: "2026.12.10", kernel: "fix" }, async () => false), false, "a plain-only updater would strand the install again");
  assert.equal(await legacyRepair(repairGet([rel("2026.12.11")]), { tag: "2026.12.10", kernel: "fix" }, vNames), false, "a later plain release would keep being selected first");
  assert.equal(await legacyRepair(repairGet(undefined, { compareStatus: "behind" }), { tag: "2026.12.10", kernel: "e6d07cb8" }, async () => true), false, "an older bridge-line kernel is not a descendant of the bridge");
  let called = false;
  const unused = async () => { called = true; return null; };
  assert.equal(await legacyRepair(unused, { tag: "v2026.12.10", kernel: "fix" }, vNames), false, "a v tag is never a repair");
  assert.equal(called, false, "a v tag costs no API read");
});

test("the plain-tag rule: refused once latest is v, except a repair; v and plain-latest cuts are untouched", () => {
  assert.equal(plainTagAllowed("v2026.12.9", false), false, "an ordinary plain tag is still refused once latest is v");
  assert.equal(plainTagAllowed("v2026.12.9", true), true, "the deliberate repair passes");
  assert.equal(plainTagAllowed("2026.12.5.1", false), true, "while latest is plain, plain cuts are unchanged");
  assert.equal(plainTagAllowed("2026.12.5.1", true), true);
  assert.equal(repairCut("v2026.12.9", true), true, "a legacy-line plain cut is a repair once latest is v");
  assert.equal(repairCut("v2026.12.9", false), false, "a core-line plain cut is not a repair");
  assert.equal(repairCut("2026.12.5.1", true), false, "before the bridge, a plain cut is an ordinary cut, not a repair");
  assert.equal(plainTagIsNewest("2026.12.10", fullPlain([rel("2026.12.5.1"), rel("v2026.12.9"), rel("2026.12.6", { prerelease: true })])), true);
  assert.equal(plainTagIsNewest("2026.12.5", fullPlain([rel("2026.12.5.1")])), false);
  assert.equal(descendsFromBridge("ahead"), true);
  assert.equal(descendsFromBridge("identical"), true);
  assert.equal(descendsFromBridge("behind"), false);
  assert.equal(descendsFromBridge("diverged"), false);
  for (const t of ["2026.12.10", "2026.12.10.1", "2026.11.2"]) assert.equal(PLAIN.test(t), true, t);
  for (const t of ["v2026.12.10", "core-2026.12.10", "2026.12.10.1.1"]) assert.equal(PLAIN.test(t), false, t);
});

test("a repair publishes as a full release, never latest; every other cut stays a pre-release", () => {
  assert.deepEqual(publishFields(true), { draft: false, prerelease: false, make_latest: "false" });
  assert.deepEqual(publishFields(false), { draft: false, prerelease: true, make_latest: "false" });
  assert.equal(graduates(true), false);
  assert.equal(graduates(false), true);
  // Never a graduation candidate: select takes pre-releases newer than latest, and a plain name sorts below every v one.
  const repair = { id: 1, tag_name: "2026.12.10", draft: false, prerelease: false, body: "", assets: [] };
  assert.equal(pick([repair], "v2026.12.9"), null);
});

test("nightly.tagPrefix keeps naming v while latest is a v release", async () => {
  const get = async (path) => {
    if (path.endsWith("releases/latest")) return { tag_name: "v2026.12.9" };
    throw new Error(`unexpected read ${path}`);
  };
  assert.equal(await tagPrefix(get), "v");
});

test("the legacy baseline is the newest full plain release below the repair whose kernel doesn't read v names", async () => {
  const list = [rel("2026.12.5.1"), rel("v2026.12.9"), rel("2026.12.3.3"), rel("2026.12.3.2", { prerelease: true }), rel("2026.12.10"), rel("2026.12.9", { draft: true })];
  const get = async (path) => {
    if (path.includes("/releases?per_page=100&page=")) return path.endsWith("page=1") ? list : [];
    const m = /releases\/([^?]+)\.json/.exec(path);
    return { content: b64({ kernel: kernels[m[1]] }) };
  };
  // The bridge reads v names, so it isn't the install a plain repair is for; the stranded 2026.12.3.3 is.
  const accepts = async (_get, kernel) => kernel === "bridge";
  assert.equal(await legacyBaseline(get, "2026.12.10", accepts), "2026.12.3.3");
  const bridgeOnly = async (path) => path.includes("/releases?per_page=100&page=") ? (path.endsWith("page=1") ? [rel("2026.12.5.1"), rel("2026.12.3.2", { prerelease: true })] : [])
    : { content: b64({ kernel: "bridge" }) };
  assert.equal(await legacyBaseline(bridgeOnly, "2026.12.10", accepts), "", "only a pre-bridge full plain release qualifies");
});

test("the baseline read pages through the whole release list", async () => {
  const get = async (path) => {
    if (/releases\?per_page=100&page=1/.test(path)) return Array.from({ length: 100 }, (_, i) => rel(`v2026.11.${i + 1}`));
    if (/releases\?per_page=100&page=2/.test(path)) return [rel("2026.12.5.1")];
    return { content: b64({ kernel: "bridge" }) };
  };
  assert.equal(await legacyBaseline(get, "2026.12.10", async () => false), "2026.12.5.1");
});
