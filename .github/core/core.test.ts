// The new-core release line: names, cut, tag stage and promotion, offline. Its hard requirement: a legacy installer, updater,
// nightly or get.aidenhq.ai never sees a `core-*` release.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAME as LEGACY_NAME } from "../release/nightly.mjs";
import { type CutDeps, type CutInputs, cut, kernelOk, writeManifest } from "./cut.ts";
import { CORE_NAME, manifestPath, nameFor } from "./names.ts";
import { type Api, assertLatestLegacy, promote } from "./promote.ts";
import { bake, checkAsset, stamp, verifyAtTag } from "./tag.ts";

const h = (c: string, n = 64) => c.repeat(n);
const KERNEL = h("1", 40);
// A fixture image reference: the real one is built by release-core.yml from the product's core/Dockerfile (phases 3b and 5).
const IMG = `ghcr.io/aiden-hq/aidenhq@sha256:${h("a")}`;
const inputs = (o: Partial<CutInputs> = {}): CutInputs => ({
  release: "core-2026.12.20", kernel: KERNEL, schema: 17,
  images: { aidenhq: IMG, postgres: `docker.io/library/postgres@sha256:${h("b")}`, caddy: `docker.io/library/caddy@sha256:${h("c")}` },
  updater: { "linux-amd64": `sha256:${h("d")}`, "linux-arm64": `sha256:${h("e")}` },
  notes: ["New: the first core cut"], ...o,
});
const deps = (o: Partial<CutDeps> = {}): CutDeps => ({ kernelOk: async () => {}, packagedSchema: async () => 17, ...o });

test("legacy NAME rejects core-* tags, and CORE_NAME accepts only them", () => {
  for (const t of ["core-2026.12.20", "core-2026.12.20.1", "core-2026.1.2"]) {
    expect(LEGACY_NAME.test(t)).toBe(false);
    expect(CORE_NAME.test(t)).toBe(true);
  }
  for (const t of ["2026.12.20", "v2026.12.20", "v2026.12.5.7", "core-v2026.12.20", "core-2026.12", "core-2026.12.20.1.2", "core-latest", "xcore-2026.12.20"]) expect(CORE_NAME.test(t)).toBe(false);
});

test("release.yml's tag filter never matches a core tag (glob read from the workflow)", () => {
  const wf = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../workflows/release.yml"), "utf8")) as { on: { push: { tags: string[] } } };
  const re = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\[([^\]]*)\]/g, "[$1]")}$`);
  expect(wf.on.push.tags.length).toBeGreaterThan(0);
  for (const g of wf.on.push.tags) expect(re(g).test("core-2026.12.20")).toBe(false);
});

test("release-core.yml: manual dispatch and core tags only, nothing scheduled, never latest, manifests only under core/releases", () => {
  const text = readFileSync(join(import.meta.dir, "../workflows/release-core.yml"), "utf8");
  const wf = Bun.YAML.parse(text) as { on: Record<string, any> };
  expect(Object.keys(wf.on).sort()).toEqual(["push", "workflow_dispatch"]);
  expect(wf.on.push.tags).toEqual(["core-*"]);
  expect("schedule" in wf.on).toBe(false);
  expect(text).not.toMatch(/make_latest["']?\s*[:=]\s*["']?true/);
  expect(text.match(/make_latest: "false"/g)?.length).toBe(2);
  expect(text).not.toMatch(/(?<!core\/)releases\/(\$\{?(REL|TAG)|core-)/);
});

test("nameFor: the day's first cut, then .1, .2", () => {
  const day = new Date("2026-12-20T18:00:00Z");
  expect(nameFor(day, () => false)).toBe("core-2026.12.20");
  expect(nameFor(day, (n) => n === "core-2026.12.20")).toBe("core-2026.12.20.1");
  expect(nameFor(day, (n) => ["core-2026.12.20", "core-2026.12.20.1"].includes(n))).toBe("core-2026.12.20.2");
});

test("cut writes a complete manifest without `tested`, and only under core/releases/", async () => {
  const m = await cut(inputs(), deps());
  expect(m).toMatchObject({ release: "core-2026.12.20", format: 1, kernel: KERNEL, schema: 17, upgrade: "auto", min_from: null, foreign: {} });
  expect("tested" in m).toBe(false);
  const root = mkdtempSync(join(tmpdir(), "core-cut-"));
  try {
    const p = writeManifest(m, root, existsSync);
    expect(p).toBe(join(root, "core/releases/core-2026.12.20.json"));
    expect(readdirSync(root)).toEqual(["core"]);
    expect(readdirSync(join(root, "core"))).toEqual(["releases"]);
    expect(() => writeManifest(m, root, existsSync)).toThrow(/already exists/);
  } finally { rmSync(root, { recursive: true }); }
  expect(() => manifestPath("2026.12.20")).toThrow(/not a core release name/);
  expect(() => manifestPath("../releases/core-2026.12.20")).toThrow();
});

test("cut refuses a kernel off main", async () => {
  const get = async (path: string) => path.includes("/compare/") ? { status: "diverged" } : { check_runs: [] };
  await expect(cut(inputs(), deps({ kernelOk: (s) => kernelOk(get, s) }))).rejects.toThrow(/not on Aiden-HQ\/AidenHQ main/);
  const behind = async (path: string) => path.includes("/compare/") ? { status: "behind" } : { check_runs: [] };
  await expect(kernelOk(behind, KERNEL)).rejects.toThrow(/not on/);
  const ok = (conclusion: string | null, status = "completed") => async (path: string) => path.includes("/compare/") ? { status: "ahead" } : { check_runs: [{ status, conclusion, started_at: "2026-12-06T00:00:00Z" }] };
  await expect(kernelOk(ok("success"), KERNEL)).resolves.toBeUndefined();
  await expect(kernelOk(ok("failure"), KERNEL)).rejects.toThrow(/not green/);
  await expect(kernelOk(ok(null, "in_progress"), KERNEL)).rejects.toThrow(/not green/);
  await expect(kernelOk(async (p) => p.includes("/compare/") ? { status: "identical" } : { check_runs: [] }, KERNEL)).rejects.toThrow(/not green/);
});

test("cut refuses a manifest missing an updater arch, a bad digest, or an extra arch", async () => {
  await expect(cut(inputs({ updater: { "linux-amd64": `sha256:${h("d")}` } }), deps())).rejects.toThrow(/linux-arm64/);
  await expect(cut(inputs({ updater: { "linux-amd64": `sha256:${h("d")}`, "linux-arm64": "sha256:short" } }), deps())).rejects.toThrow(/linux-arm64/);
  await expect(cut(inputs({ updater: { "linux-amd64": `sha256:${h("d")}`, "linux-arm64": `sha256:${h("e")}`, "linux-riscv64": `sha256:${h("f")}` } }), deps())).rejects.toThrow(/architecture/);
});

test("cut refuses a schema that is not the image's packaged value", async () => {
  await expect(cut(inputs({ schema: 18 }), deps())).rejects.toThrow(/packaged value 17/);
  await expect(cut(inputs(), deps({ packagedSchema: async () => Number.NaN }))).rejects.toThrow(/no packaged schema/);
  const asked: string[] = [];
  await cut(inputs(), deps({ packagedSchema: async (i) => (asked.push(i), 17) }));
  expect(asked).toEqual([IMG]);
});

test("cut refuses a bad name, kernel, image reference or foreign use of the aidenhq repo", async () => {
  await expect(cut(inputs({ release: "2026.12.20" }), deps())).rejects.toThrow(/core-/);
  await expect(cut(inputs({ kernel: "main" }), deps())).rejects.toThrow(/40-hex/);
  await expect(cut(inputs({ images: { aidenhq: "ghcr.io/aiden-hq/aidenhq:latest" } }), deps())).rejects.toThrow(/images\.aidenhq/);
  await expect(cut(inputs({ images: { aidenhq: `ghcr.io/other/aidenhq@sha256:${h("a")}` } }), deps())).rejects.toThrow(/images\.aidenhq must be/);
  await expect(cut(inputs({ images: { aidenhq: IMG, voice: IMG } }), deps())).rejects.toThrow(/reuses/);
  await expect(cut(inputs({ upgrade: "sometimes" as "auto" }), deps())).rejects.toThrow(/upgrade/);
  await expect(cut(inputs({ min_from: "2026.12.20" }), deps())).rejects.toThrow(/min_from/);
});

test("tag-stage verify refuses an asset that differs from the file at the tag by anything but `tested`", async () => {
  const file = `${JSON.stringify(await cut(inputs(), deps()), null, 2)}\n`;
  const run = "https://github.com/Aiden-HQ/aidenhq-distro/actions/runs/123";
  const asset = stamp(file, run);
  expect(() => checkAsset(file, asset)).not.toThrow();
  expect(JSON.parse(asset).tested).toBe(run);
  const edit = (f: (m: any) => void) => { const m = JSON.parse(asset); f(m); return JSON.stringify(m); };
  expect(() => checkAsset(file, edit((m) => { m.kernel = h("2", 40); }))).toThrow(/more than its tested stamp/);
  expect(() => checkAsset(file, edit((m) => { m.images.aidenhq = `ghcr.io/aiden-hq/aidenhq@sha256:${h("9")}`; }))).toThrow(/more than/);
  expect(() => checkAsset(file, edit((m) => { m.extra = 1; }))).toThrow(/more than/);
  expect(() => checkAsset(file, edit((m) => { delete m.notes; }))).toThrow(/more than/);
  expect(() => checkAsset(file, file)).toThrow(/no tested stamp/);
  expect(() => stamp(file, "javascript:alert(1)")).toThrow(/run URL/);
});

test("verifyAtTag: tag shape, on main, names itself, never pre-stamped", async () => {
  const file = JSON.stringify(await cut(inputs(), deps()));
  expect(verifyAtTag("core-2026.12.20", file, true).release).toBe("core-2026.12.20");
  expect(() => verifyAtTag("core-2026.12.20", file, false)).toThrow(/not on the distro's main/);
  expect(() => verifyAtTag("core-2026.12.21", file, true)).toThrow(/names release/);
  expect(() => verifyAtTag("v2026.12.20", file, true)).toThrow(/not a core release tag/);
  expect(() => verifyAtTag("core-2026.12.20", JSON.stringify({ ...JSON.parse(file), tested: "x" }), true)).toThrow(/tested stamp/);
});

test("bake fills the installer's three lines once and keeps its last line", () => {
  const src = readFileSync(join(import.meta.dir, "../../core/install.sh"), "utf8");
  const out = bake(src, { tag: "core-2026.12.20", assetSha256: h("7"), commit: h("3", 40) });
  expect(out).toContain("DEFAULT_RELEASE=core-2026.12.20\n");
  expect(out).toContain(`RELEASE_SHA256="${h("7")}"\n`);
  expect(() => bake(out, { tag: "core-2026.12.20", assetSha256: h("7"), commit: h("3", 40) })).toThrow(/wasn't baked/);
  expect(() => bake(src, { tag: "2026.12.20", assetSha256: h("7"), commit: h("3", 40) })).toThrow(/malformed/);
});

type Row = { id: number; tag_name: string; draft: boolean; prerelease: boolean };
const row = (tag: string, id: number, pre = false): Row => ({ id, tag_name: tag, draft: false, prerelease: pre });
/** A mock GitHub: PATCHing make_latest "true" moves latest, and `moveLatestTo` simulates GitHub doing it on a core promote. */
function mock(rows: Row[], latestTag: string, moveLatestTo?: string) {
  const calls: { id: number; body: Record<string, unknown> }[] = [], issues: string[] = [];
  let latest = latestTag;
  const api: Api = {
    release: async (t) => rows.find((r) => r.tag_name === t)!,
    patch: async (id, body) => {
      calls.push({ id, body });
      const r = rows.find((x) => x.id === id)!;
      if ("prerelease" in body) r.prerelease = body.prerelease as boolean;
      if (body.make_latest === "true") latest = r.tag_name;
      if (moveLatestTo && r.tag_name.startsWith("core-")) latest = moveLatestTo;
    },
    latest: async () => rows.find((r) => r.tag_name === latest) ?? null,
    releases: async () => rows,
    issue: async (t) => { issues.push(t); },
  };
  return { api, calls, issues, latest: () => latest };
}

test("promote never sets latest and leaves a legacy latest alone", async () => {
  const m = mock([row("v2026.12.5.7", 1), row("core-2026.12.20", 2, true)], "v2026.12.5.7");
  await promote("core-2026.12.20", { release: "core-2026.12.20" }, m.api);
  expect(m.calls).toEqual([{ id: 2, body: { prerelease: false, make_latest: "false" } }]);
  expect(m.latest()).toBe("v2026.12.5.7");
  expect(m.issues).toEqual([]);
  await expect(assertLatestLegacy(m.api)).resolves.toBe("v2026.12.5.7");
});

test("promote refuses a result for another tag, a non-core tag and a draft, and changes nothing", async () => {
  const m = mock([row("v2026.12.5.7", 1), row("core-2026.12.20", 2, true), row("core-2026.12.21", 3, true)], "v2026.12.5.7");
  await expect(promote("core-2026.12.20", { release: "core-2026.12.21" }, m.api)).rejects.toThrow(/refused/);
  await expect(promote("core-2026.12.20", {} as never, m.api)).rejects.toThrow(/refused/);
  await expect(promote("v2026.12.5.7", { release: "v2026.12.5.7" }, m.api)).rejects.toThrow(/not a core release/);
  await expect(promote("core-2026.12.20", { release: "core-2026.12.20" }, { ...m.api, release: async () => ({ ...row("core-2026.12.20", 2, true), draft: true }) })).rejects.toThrow(/not a published/);
  expect(m.calls).toEqual([]);
});

test("promote refuses and repairs a latest that moved to core-", async () => {
  const rows = [row("2026.12.4", 1), row("v2026.12.5.7", 5), row("v2026.12.6", 6, true), row("core-2026.12.20", 2, true)];
  const m = mock(rows, "v2026.12.5.7", "core-2026.12.20");
  await expect(promote("core-2026.12.20", { release: "core-2026.12.20" }, m.api)).rejects.toThrow(/reset to v2026.12.5.7/);
  expect(m.latest()).toBe("v2026.12.5.7");
  expect(m.calls.at(-1)).toEqual({ id: 5, body: { make_latest: "true" } });
  expect(m.issues).toEqual(["Promoting core-2026.12.20 moved latest to core-2026.12.20"]);
});

test("promote reports an unrepairable latest and still fails", async () => {
  const m = mock([row("core-2026.12.20", 2, true)], "core-2026.12.20", "core-2026.12.20");
  await expect(promote("core-2026.12.20", { release: "core-2026.12.20" }, m.api)).rejects.toThrow(/reset failed/);
  expect(m.issues.length).toBe(1);
});

test("promote still files the issue and fails when the repair itself throws", async () => {
  const m = mock([row("v2026.12.5.7", 1), row("core-2026.12.20", 2, true)], "v2026.12.5.7", "core-2026.12.20");
  const api: Api = { ...m.api, releases: async () => { throw new Error("boom"); } };
  await expect(promote("core-2026.12.20", { release: "core-2026.12.20" }, api)).rejects.toThrow(/reset failed/);
  expect(m.issues.length).toBe(1);
});
