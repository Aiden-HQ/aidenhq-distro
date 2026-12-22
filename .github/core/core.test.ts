// The release line: names, cut, tag stage and promotion, offline.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkpointProblem, validateManifest } from "./manifest.ts";
import { decide, noteLines, type Deps as NightlyDeps } from "./nightly.ts";
import { type CutDeps, type CutInputs, cut, kernelOk, moduleApi, writeManifest } from "./cut.ts";
import { CHANNEL, CORE_NAME, compareCore, manifestPath, nameFor, stopIn } from "./names.ts";
import { type Api, type Channel, assertLatest, channelText, parseChannel, promote, promoted, proposed, select, unreachable } from "./promote.ts";
import { signedText, statement } from "./signed.ts";
import { bake, checkAsset, checkPlatforms, stamp, verifyAtTag } from "./tag.ts";
import { EXPECTED, baselineOf, judgedFailed, verdict } from "./graduate.ts";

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
const deps = (o: Partial<CutDeps> = {}): CutDeps => ({ checkpoint: () => null, published: async () => true, kernelOk: async () => {}, packagedSchema: async () => 17, moduleApi: async () => "2.1.0", ...o });

test("CORE_NAME accepts core-* tags only", () => {
  for (const t of ["core-2026.12.20", "core-2026.12.20.1", "core-2026.1.2"]) expect(CORE_NAME.test(t)).toBe(true);
  for (const t of ["2026.12.20", "v2026.12.20", "v2026.12.5.7", "core-v2026.12.20", "core-2026.12", "core-2026.12.20.1.2", "core-latest", "xcore-2026.12.20"]) expect(CORE_NAME.test(t)).toBe(false);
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
  // BuildKit is pinned by digest in every buildx setup; cleanup decides publication by the exact tag and also runs on cancellation.
  expect(text.match(/setup-buildx-action/g)?.length).toBe(text.match(/driver-opts: image=moby\/buildkit@sha256:[0-9a-f]{64}/g)?.length);
  expect(text).toContain('"$R/releases/tags/$REL"');
  expect(text).toContain("if: failure() || cancelled()");
  // Stage 1's cleanup leaves a release alone once stage 2 was dispatched.
  expect(text).toContain('echo "handed_off=true" >> "$GITHUB_OUTPUT"');
  expect(text).toContain('[ "$HANDED_OFF" != true ]');
});

test("release-core.yml builds each official service image (the adapters, the apps gate, the agent computer, monitoring's Prometheus and Grafana, the server manager's SSH service, Primer's server and Postgres, the CI runner, Whisper) for both platforms and merges the same set into the manifest", () => {
  const text = readFileSync(join(import.meta.dir, "../workflows/release-core.yml"), "utf8");
  const wf = Bun.YAML.parse(text) as { jobs: Record<string, any> };
  const built: string[] = wf.jobs.service.strategy.matrix.image;
  expect(wf.jobs.service.strategy.matrix.arch).toEqual(["amd64", "arm64"]);
  expect(built).toEqual(["telegram-adapter", "whatsapp-adapter", "gate", "computer", "monitoring-prometheus", "monitoring-grafana", "monitoring-node-exporter", "monitoring-cadvisor", "monitoring-mcp-grafana", "server-manager-ssh", "primer-server", "ci-runner", "voice-whisper", "primer-db", "postgres"]);
  expect(wf.jobs.merge.needs).toContain("service");
  // The merge step loops over the same images, so no built image is left out of the manifest and none is named that was not built.
  const looped = /for image in ([a-z0-9 -]+); do/.exec(text)?.[1]?.split(" ");
  expect(looped).toEqual(built);
  // The gate's own Dockerfile; each adapter's from its module.
  // The gate and each adapter from core/ (they depend on core's workspace); the computer from the product root, as `bun run image` builds it.
  expect(text).toContain("gate) file=core/modules/apps-platform/gate/Dockerfile ctx=core ;;");
  expect(text).toContain("computer) file=core/image/Dockerfile ctx=. ;;");
  expect(text).toContain('*-adapter) file="core/modules/${IMAGE%-adapter}/adapter/Dockerfile" ctx=core ;;');
  expect(text).toContain('--push "$ctx"');
  // Monitoring's three keep the public repositories legacy published them in (no new package to make public).
  expect(text).toContain('monitoring-*) ctx="core/modules/monitoring/${IMAGE#monitoring-}" file="$ctx/Dockerfile" repo="ghcr.io/aiden-hq/$IMAGE" ;;');
  expect(text).toContain('case "$image" in monitoring-*|server-manager-ssh|primer-server|ci-runner|voice-whisper|primer-db) pkg="$image" ;; esac');
  // Node exporter, cAdvisor and mcp-grafana are built only when the kernel has their Dockerfile (otherwise the pinned image stays), by the build and the merge alike.
  expect(text).toContain('monitoring-node-exporter|monitoring-cadvisor|monitoring-mcp-grafana) [ -f "core/modules/monitoring/${image#monitoring-}/Dockerfile" ]');
  expect(text).toContain('[ -f "core/modules/monitoring/${IMAGE#monitoring-}/Dockerfile" ]');
  // The merge job's sparse checkout carries those Dockerfiles, or its existence check would always skip them and keep the old pin.
  for (const n of ["node-exporter", "cadvisor", "mcp-grafana"]) expect(wf.jobs.merge.steps[0].with["sparse-checkout"]).toContain(`core/modules/monitoring/${n}/Dockerfile`);
  // The server manager's SSH service, Primer's server and the CI runner keep legacy's public repositories too, each built from its own folder.
  expect(text).toContain('server-manager-ssh) ctx=core/modules/server-manager/service file="$ctx/Dockerfile" repo=ghcr.io/aiden-hq/server-manager-ssh ;;');
  expect(text).toContain('primer-server) ctx=core/modules/primer/server file="$ctx/Dockerfile" repo=ghcr.io/aiden-hq/primer-server ;;');
  expect(text).toContain('ci-runner) ctx=core/modules/ci/runner file="$ctx/Dockerfile" repo=ghcr.io/aiden-hq/ci-runner ;;');
  // Whisper and Primer's Postgres were hand-pinned until the release built them; their public repositories are unchanged.
  expect(text).toContain('voice-whisper) ctx=core/modules/voice/whisper file="$ctx/Dockerfile" repo=ghcr.io/aiden-hq/voice-whisper ;;');
  expect(text).toContain('primer-db) ctx=core/modules/primer/db file="$ctx/Dockerfile" repo=ghcr.io/aiden-hq/primer-db ;;');
  // The core Postgres is a new package (aidenhq-postgres, manifest key `postgres`), built from core/postgres.
  expect(text).toContain('postgres) ctx=core/postgres file="$ctx/Dockerfile" ;;');
  // A service digest changes only with its code or the security week: no revision argument; one refresh value, computed once in decide, reaches every build.
  const svc = text.slice(text.indexOf("  service:"), text.indexOf("  merge:"));
  expect(svc).not.toContain("REVISION");
  expect(svc).toContain("REFRESH: ${{ needs.decide.outputs.refresh }}");
  expect(wf.jobs.image.env.REFRESH).toBe("${{ needs.decide.outputs.refresh }}");
  // A kernel without every Dockerfile fails before anything is built, and every new package must be public before the cut.
  for (const f of ["core/modules/apps-platform/gate/Dockerfile", "core/image/Dockerfile", "core/modules/telegram/adapter/Dockerfile", "core/modules/monitoring/prometheus/Dockerfile", "core/modules/monitoring/grafana/Dockerfile", "core/modules/server-manager/service/Dockerfile", "core/modules/primer/server/Dockerfile", "core/modules/ci/runner/Dockerfile", "core/modules/voice/whisper/Dockerfile", "core/modules/primer/db/Dockerfile", "core/postgres/Dockerfile"]) expect(text).toContain(f);
  expect(text).toContain("https://ghcr.io/v2/aiden-hq/$pkg/manifests/$adigest");
  // The built Postgres must derive from the pinned digest, or the manifest would silently swap pgvector or the server.
  expect(text).toContain("The built Postgres derives from the pinned one");
  expect(text).toContain("must be single-stage (one FROM)");
  expect(text).toContain("is based on ${base:-no digest}, not the pinned $pin");
  // Each is its own repository, never the aidenhq image's (validateManifest refuses that), and is published only by digest.
  expect(text).toContain('pkg="aidenhq-$image"');
  expect(text).toContain('{($k): $ref}');
  // A product pin for an image the workflow builds is warned about and overridden by the built digest, so the product can drop the pin after this lands.
  expect(text).toContain('::warning::core/release-pins.json still names images.$image: ignored, this release builds it');
});

test("scan-latest-images.yml: the release's own scan script on the newest core release, advisory findings in one issue, never a gate", () => {
  const text = readFileSync(join(import.meta.dir, "../workflows/scan-latest-images.yml"), "utf8");
  // One script and one grype pin for the cut and the daily run, so the daily run warns about exactly what the cut would stop on.
  expect(text).toContain('bash .github/core/scan-release-images.sh "$MANIFEST" "$RUNNER_TEMP/findings.txt"');
  expect(text).toContain("sh .github/core/install-grype.sh");
  expect(readFileSync(join(import.meta.dir, "../workflows/release-core.yml"), "utf8")).toContain("sh .github/core/install-grype.sh");
  // A schedule that nothing waits on: release-core does not need it.
  expect(text).toContain("schedule:");
  expect(readFileSync(join(import.meta.dir, "../workflows/release-core.yml"), "utf8")).not.toContain("scan-latest-images");
});

test("nameFor: the day's first cut, then .1, .2, asking about each candidate (sync or async)", async () => {
  const day = new Date("2026-12-20T18:00:00Z");
  expect(await nameFor(day, () => false)).toBe("core-2026.12.20");
  expect(await nameFor(day, async (n) => n === "core-2026.12.20")).toBe("core-2026.12.20.1");
  expect(await nameFor(day, (n) => ["core-2026.12.20", "core-2026.12.20.1"].includes(n))).toBe("core-2026.12.20.2");
});

test("compareCore orders part by part as numbers", () => {
  expect(compareCore("core-2026.12.20", "core-2026.12.20.1")).toBeLessThan(0);
  expect(compareCore("core-2026.12.20.10", "core-2026.12.20.9")).toBeGreaterThan(0);
  expect(compareCore("core-2026.12.21", "core-2026.12.20.5")).toBeGreaterThan(0);
  expect(compareCore("core-2026.12.20", "core-2026.12.20")).toBe(0);
});

test("cut writes a complete manifest without `tested`, and only under core/releases/", async () => {
  const m = await cut(inputs(), deps());
  expect(m).toMatchObject({ release: "core-2026.12.20", format: 1, kernel: KERNEL, schema: 17, upgrade: "auto", min_from: null, foreign: {}, module_api: "2.1.0" });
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

test("cut names the module API the product provides at its kernel, which installed kernels check their own modules against", async () => {
  const asked: string[] = [];
  const get = async (path: string) => (asked.push(path), { content: Buffer.from(JSON.stringify({ name: "@aidenhq/core-sdk", version: "3.0.0" })).toString("base64") });
  expect((await cut(inputs(), deps({ moduleApi: (s) => moduleApi(get, s) }))).module_api).toBe("3.0.0");
  expect(asked).toEqual([`repos/Aiden-HQ/AidenHQ/contents/core/sdk/package.json?ref=${KERNEL}`]);
  await expect(cut(inputs(), deps({ moduleApi: async () => "3.0" }))).rejects.toThrow(/module_api/);
  await expect(moduleApi(async () => ({ content: Buffer.from("{}").toString("base64") }), KERNEL)).rejects.toThrow(/names no version/);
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
  // min_from is never an input: it is the newest required stop, or null before any.
  expect((await cut(inputs({ min_from: "core-2026.12.19.3" } as Partial<CutInputs>), deps())).min_from).toBeNull();
});

test("the checkpoint: marked once, then every later release is cut with it as min_from", async () => {
  const CP = "core-2026.12.20";
  const marked = await cut(inputs({ release: CP, checkpoint: true }), deps());
  expect(marked).toMatchObject({ release: CP, checkpoint: true, min_from: null });
  // An ordinary cut writes no `checkpoint` key at all.
  expect("checkpoint" in (await cut(inputs(), deps()))).toBe(false);
  const after = (o: Partial<CutInputs> = {}) => cut(inputs({ release: "core-2026.12.27", ...o }), deps({ checkpoint: () => CP }));
  // A checkpoint whose cut failed after its manifest landed is never a floor for the next cut.
  await expect(cut(inputs({ release: "core-2026.12.27" }), deps({ checkpoint: () => CP, published: async () => false }))).rejects.toThrow(/checkpoint core-2026\.12\.20 is not published/);
  // Always derived from the data: whatever an input says, the stop is the floor.
  expect((await after()).min_from).toBe(CP);
  expect((await after({ min_from: "core-2026.12.26" } as Partial<CutInputs>)).min_from).toBe(CP);
  // A later checkpoint is itself a release past the earlier one.
  expect(await after({ checkpoint: true })).toMatchObject({ checkpoint: true, min_from: CP });
  // The tag stage holds a hand-made manifest to the same rule.
  const file = (m: object) => `${JSON.stringify(m)}\n`;
  const late = { ...(await after()), min_from: null };
  expect(() => verifyAtTag("core-2026.12.27", file(late), true, CP)).toThrow(/min_from must be core-2026\.12\.20/);
  expect(verifyAtTag("core-2026.12.27", file(await after()), true, CP).min_from).toBe(CP);
  expect(verifyAtTag("core-2026.12.20", file(marked), true, CP).release).toBe(CP);
  expect(() => validateManifest({ ...marked, checkpoint: false })).toThrow(/checkpoint is true or absent/);
  expect(checkpointProblem({ release: "core-2026.12.19", min_from: null }, CP)).toBeNull();
  // With no stop at all a tag declares none either.
  expect(checkpointProblem({ release: "core-2026.12.19", min_from: "core-2026.12.1" }, null)).toMatch(/must be null/);
  expect(checkpointProblem({ release: "core-2026.12.20.1", min_from: null }, CP)).toMatch(/follows the stop/);
  // A hand-made tag cannot declare a higher min_from than the derived stop either.
  expect(checkpointProblem({ release: "core-2026.12.20.2", min_from: "core-2026.12.20.1" }, CP)).toMatch(/must be core-2026\.12\.20$/);
});


test("stopIn is the newest marked manifest or stable-channel stop of a checkout, ignoring the rest", async () => {
  const root = mkdtempSync(join(tmpdir(), "core-floor-"));
  const dir = join(root, "core", "releases");
  mkdirSync(dir, { recursive: true });
  try {
    const put = (name: string, m: object) => writeFileSync(join(dir, `${name}.json`), JSON.stringify({ release: name, ...m }));
    expect(stopIn(root)).toBeNull();
    put("core-2026.12.6", {}); put("core-2026.12.7", { checkpoint: false });
    expect(stopIn(root)).toBeNull();
    put("core-2026.12.20", { checkpoint: true }); put("core-2026.12.20.1", { min_from: "core-2026.12.20" });
    expect(stopIn(root)).toBe("core-2026.12.20");
    // A stop the channel lists counts too: that is how a release cut before the flag was honoured becomes one.
    writeFileSync(join(root, CHANNEL), JSON.stringify({ newest: "core-2026.12.21", stops: ["core-2026.12.20.1"] }));
    expect(stopIn(root)).toBe("core-2026.12.20.1");
    put("core-2027.1.3", { checkpoint: true });
    expect(stopIn(root)).toBe("core-2027.1.3");
    // The tag stage looks strictly before the tag, so a tag cannot be its own floor.
    expect(stopIn(root, "core-2027.1.3")).toBe("core-2026.12.20.1");
    const second = { ...(await cut(inputs({ release: "core-2027.1.3", checkpoint: true }), deps({ checkpoint: () => stopIn(root, "core-2027.1.3") }))) };
    expect(second.min_from).toBe("core-2026.12.20.1");
    expect(() => verifyAtTag("core-2027.1.3", JSON.stringify({ ...second, min_from: null }), true, stopIn(root, "core-2027.1.3"))).toThrow(/min_from must be core-2026\.12\.20\.1/);
    mkdirSync(join(dir, "sub")); writeFileSync(join(dir, "notes.txt"), "x");
    expect(stopIn(root)).toBe("core-2027.1.3");
  } finally { rmSync(root, { recursive: true }); }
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

/** main as promote.ts sees it: files by path with a blob sha; a write must name the sha it replaces. */
function mainRepo(files: Record<string, unknown>, latest = "v2026.12.5.7", descends = true) {
  const m = new Map(Object.entries(files).map(([k, v]) => [k, { text: JSON.stringify(v), sha: "s0" }]));
  const writes: string[] = [];
  const latestMarked: string[] = [];
  const api: Api = {
    read: async (path) => m.get(path) ?? null,
    writeAll: async (files, guard) => {
      if ((m.get(guard.path)?.sha ?? null) !== guard.sha) throw new Error("409 sha mismatch");
      for (const f of files) {
        writes.push(f.path);
        m.set(f.path, { text: f.text, sha: `s${writes.length}` });
      }
    },
    latest: async () => ({ tag_name: latestMarked.at(-1) ?? latest }),
    markLatest: async (tag) => void latestMarked.push(tag),
    descends: async () => descends,
  };
  return { api, writes, latestMarked, channel: (): Channel => JSON.parse(m.get(CHANNEL)!.text) };
}
/** What sign-core.yml hands back for a text: a bundle whose statement is for that text (the signature is sign.ts's, checked online). */
const bundleFor = (text: string, name = "stable.json") => JSON.stringify({ dsseEnvelope: { payload: statement(name, Buffer.from(text)).toString("base64") } });
/** Plan, "sign" what the plan says, and promote with it: graduate-core's three steps. */
async function promoteSigned(tag: string, result: Parameters<typeof promote>[1], api: Parameters<typeof promote>[2]) {
  const p = await proposed(tag, result, api);
  return promote(tag, result, api, bundleFor(channelText(p.channel)));
}
const cutOf = (release: string, min_from: string | null = null) => ({ [manifestPath(release)]: { release, min_from, kernel: KERNEL } });
/** Every listed release (and the one `m` needs) with no prerequisite of its own: enough for a test that is not about them. */
const flat = (c: Channel, m: { release?: string; min_from: string | null; checkpoint?: true }): Record<string, string | null> => Object.fromEntries([...(c.newest ? [c.newest] : []), ...c.stops, ...(m.min_from ? [m.min_from] : [])].map((r) => [r, null]));
const PASS = (release: string, baseline?: string) => ({ release, passed: true as const, ...(baseline ? { baseline } : {}) });

test("promote writes the channel (the release becomes newest, the release it needs first a stop), then makes it GitHub's latest", async () => {
  const r = mainRepo({ [CHANNEL]: { newest: null, stops: [] }, ...cutOf("core-2026.12.8.12"), ...cutOf("core-2026.12.9.14", "core-2026.12.8.12"), ...cutOf("core-2026.12.20", "core-2026.12.9.14"), ...cutOf("core-2026.12.21", "core-2026.12.9.14") });
  await promoteSigned("core-2026.12.9.14", PASS("core-2026.12.9.14", "core-2026.12.9.12"), r.api);
  expect(r.channel()).toEqual({ newest: "core-2026.12.9.14", stops: ["core-2026.12.8.12"] });
  await promoteSigned("core-2026.12.20", PASS("core-2026.12.20", "core-2026.12.9.14"), r.api);
  expect(r.channel()).toEqual({ newest: "core-2026.12.20", stops: ["core-2026.12.8.12", "core-2026.12.9.14"] });
  await promoteSigned("core-2026.12.21", PASS("core-2026.12.21", "core-2026.12.20"), r.api);
  expect(r.channel()).toEqual({ newest: "core-2026.12.21", stops: ["core-2026.12.8.12", "core-2026.12.9.14"] });
  const BUNDLE = `${CHANNEL}.sigstore.json`;
  expect(r.writes).toEqual([BUNDLE, CHANNEL, BUNDLE, CHANNEL, BUNDLE, CHANNEL]);
  expect(r.latestMarked).toEqual(["core-2026.12.9.14", "core-2026.12.20", "core-2026.12.21"]);
  await expect(assertLatest(r.api)).resolves.toBe("core-2026.12.21");
  // A re-run once the channel names it (the latest flip failed) only flips latest again.
  await promoteSigned("core-2026.12.21", PASS("core-2026.12.21", "core-2026.12.20"), r.api);
  expect(r.writes).toHaveLength(6);
  expect(r.latestMarked.at(-1)).toBe("core-2026.12.21");
});

// The real manifests of this checkout. Published manifests are never edited: 12.10.2 (the baseline squash, schema 1) was cut with
// min_from 12.10.1 and 12.10.3 with 12.8.12, so the channel's stops carry the repair.
const root = join(import.meta.dir, "../..");
const man = (r: string) => JSON.parse(readFileSync(join(root, manifestPath(r)), "utf8")) as { release: string; min_from: string | null; kernel: string; checkpoint?: true };
const hops = (listed: { release: string; min_from: string | null }[], stops: string[], from: string) => {
  const out = [from];
  for (let p = select(listed, stops, from); p; p = select(listed, stops, p.release)) out.push(p.release);
  return out;
};
test("the incident: with 12.10.1 a stop, 12.8.12 reaches 12.10.1 then 12.10.2; 12.10.3 is promotable; without it nothing is", () => {
  const fixed: Channel = { newest: "core-2026.12.10.2", stops: ["core-2026.12.10.1"] };
  const listed = [fixed.newest!, ...fixed.stops].map(man);
  for (const from of ["core-2026.12.8.12", "core-2026.12.9.24"]) expect(hops(listed, fixed.stops, from)).toEqual([from, "core-2026.12.10.1", "core-2026.12.10.2"]);
  expect(hops(listed, fixed.stops, "core-2026.12.10.1")).toEqual(["core-2026.12.10.1", "core-2026.12.10.2"]);
  // The channel as it was: a host on 12.8.12 had nothing to take, because 12.10.2 needs 12.10.1 first.
  expect(select([man("core-2026.12.10.2")], [], "core-2026.12.8.12")).toBeNull();
  const minFrom = { "core-2026.12.10.2": "core-2026.12.10.1", "core-2026.12.10.1": "core-2026.12.8.12", "core-2026.12.8.12": null };
  expect(unreachable(fixed, man("core-2026.12.10.3"), minFrom)).toBeNull();
  expect(promoted(fixed, man("core-2026.12.10.3"), minFrom)).toEqual({ newest: "core-2026.12.10.3", stops: ["core-2026.12.8.12", "core-2026.12.10.1"] });
  // A release that would strand the host the channel serves today is refused: 12.10.4 needs an unlisted release.
  expect(unreachable(fixed, { release: "core-2026.12.10.4", min_from: "core-2026.12.10.3" }, { ...minFrom, "core-2026.12.10.3": "core-2026.12.8.12" })).toMatch(/cannot reach core-2026.12.10.4/);
  // The next cut declares the newest stop as its min_from, and that is promotable.
  const nextCut = { release: "core-2026.12.11", min_from: "core-2026.12.10.1" };
  expect(unreachable(fixed, nextCut, minFrom)).toBeNull();
});

test("the live channel: every host that can take a listed release reaches newest, and its newest is on the manifests main holds", () => {
  const live = parseChannel(readFileSync(join(root, CHANNEL), "utf8"));
  const listed = [live.newest!, ...live.stops].map(man);
  const starts = new Set([...listed.map((x) => x.release), ...listed.map((x) => x.min_from).filter((x): x is string => !!x)]);
  for (const from of starts) expect(hops(listed, live.stops, from).at(-1)).toBe(live.newest!);
  // The newest stop of the checkout is a listed stop or marked release: the next cut's min_from is reachable.
  const floor = stopIn(root);
  expect(floor === null || live.stops.includes(floor) || man(floor).checkpoint === true).toBe(true);
});

test("promote commits the signed bundle and the channel together, and refuses a bundle that is not for the channel it would write", async () => {
  const r = mainRepo({ [CHANNEL]: { newest: "core-2026.12.20", stops: [] }, ...cutOf("core-2026.12.20"), ...cutOf("core-2026.12.21") });
  const result = PASS("core-2026.12.21", "core-2026.12.20");
  const next = channelText((await proposed("core-2026.12.21", result, r.api)).channel);
  await expect(promote("core-2026.12.21", result, r.api, bundleFor(next.replace("12.21", "12.99")))).rejects.toThrow(/not for the channel/);
  await expect(promote("core-2026.12.21", result, r.api, bundleFor(next, "core-2026.12.21.json"))).rejects.toThrow(/not for the channel/);
  await expect(promote("core-2026.12.21", result, r.api, "not json")).rejects.toThrow(/not for the channel/);
  expect(r.writes).toEqual([]);
  await promote("core-2026.12.21", result, r.api, bundleFor(next));
  expect(r.writes).toEqual([`${CHANNEL}.sigstore.json`, CHANNEL]);
  expect(r.latestMarked).toEqual(["core-2026.12.21"]);
});

test("promote refuses a verdict tested from a baseline that is no longer the channel's newest", async () => {
  const r = mainRepo({ [CHANNEL]: { newest: "core-2026.12.10", stops: [] }, ...cutOf("core-2026.12.10"), ...cutOf("core-2026.12.20") });
  await expect(promoteSigned("core-2026.12.20", PASS("core-2026.12.20", "core-2026.12.8.12"), r.api)).rejects.toThrow(/tested from core-2026.12.8.12/);
  await expect(promoteSigned("core-2026.12.20", PASS("core-2026.12.20"), r.api)).rejects.toThrow(/tested from nothing/);
  await promoteSigned("core-2026.12.20", PASS("core-2026.12.20", "core-2026.12.10"), r.api);
  expect(r.channel().newest).toBe("core-2026.12.20");
});

test("promote refuses a release whose kernel does not descend from the channel's newest", async () => {
  const r = mainRepo({ [CHANNEL]: { newest: "core-2026.12.8.12", stops: [] }, ...cutOf("core-2026.12.8.12"), ...cutOf("core-2026.12.20", "core-2026.12.8.12") }, "v2026.12.5.7", false);
  await expect(promoteSigned("core-2026.12.20", PASS("core-2026.12.20", "core-2026.12.8.12"), r.api)).rejects.toThrow(/does not descend from core-2026.12.8.12/);
  expect(r.writes).toEqual([]);
});

test("the channel never moves back, never skips a stop, and keeps every stop", () => {
  const c: Channel = { newest: "core-2026.12.20", stops: ["core-2026.12.8.12"] };
  expect(() => promoted(c, { release: "core-2026.12.19", min_from: null }, flat(c, { release: "core-2026.12.19", min_from: null }))).toThrow(/not newer/);
  expect(() => promoted(c, { release: "core-2026.12.20", min_from: null }, flat(c, { release: "core-2026.12.20", min_from: null }))).toThrow(/not newer/);
  expect(() => promoted(c, { release: "core-2026.12.30", min_from: "core-2026.12.25" } as never, flat(c, { release: "core-2026.12.30", min_from: "core-2026.12.25" }))).toThrow(/cannot reach core-2026.12.30 \(needs core-2026.12.25 first\)/);
  // The first promotion records the release it needs as a stop: a host below it cannot skip it.
  expect(promoted({ newest: null, stops: [] }, { release: "core-2026.12.20", min_from: "core-2026.12.8.12" } as never, flat({ newest: null, stops: [] }, { release: "core-2026.12.20", min_from: "core-2026.12.8.12" }))).toEqual({ newest: "core-2026.12.20", stops: ["core-2026.12.8.12"] });
  // A release marked a checkpoint is a stop itself.
  expect(promoted(c, { release: "core-2026.12.30", min_from: "core-2026.12.20", checkpoint: true } as never, flat(c, { release: "core-2026.12.30", min_from: "core-2026.12.20", checkpoint: true }))).toEqual({ newest: "core-2026.12.30", stops: ["core-2026.12.8.12", "core-2026.12.20", "core-2026.12.30"] });
  expect(promoted(c, { release: "core-2026.12.30", min_from: "core-2026.12.20" }, flat(c, { release: "core-2026.12.30", min_from: "core-2026.12.20" }))).toEqual({ newest: "core-2026.12.30", stops: ["core-2026.12.8.12", "core-2026.12.20"] });
  expect(promoted(c, { release: "core-2026.12.30", min_from: "core-2026.12.8.12" }, flat(c, { release: "core-2026.12.30", min_from: "core-2026.12.8.12" }))).toEqual({ newest: "core-2026.12.30", stops: ["core-2026.12.8.12"] });
});

test("promote refuses another tag's result, a failing verdict, a non-core tag and a release never cut, and writes nothing", async () => {
  const r = mainRepo({ [CHANNEL]: { newest: null, stops: [] }, ...cutOf("core-2026.12.20") });
  await expect(promoteSigned("core-2026.12.20", PASS("core-2026.12.21"), r.api)).rejects.toThrow(/refused/);
  await expect(promoteSigned("core-2026.12.20", {} as never, r.api)).rejects.toThrow(/refused/);
  for (const result of [{ release: "core-2026.12.20", passed: false }, { release: "core-2026.12.20" }, { release: "core-2026.12.20", passed: "true" }])
    await expect(promoteSigned("core-2026.12.20", result as never, r.api)).rejects.toThrow(/not a passing graduation verdict/);
  await expect(promoteSigned("v2026.12.5.7", PASS("v2026.12.5.7"), r.api)).rejects.toThrow(/not a core release/);
  await expect(promoteSigned("core-2026.12.21", PASS("core-2026.12.21"), r.api)).rejects.toThrow(/never cut/);
  expect(r.writes).toEqual([]);
});

test("the channel file on main parses, and assert-latest holds latest to a graduated release", async () => {
  const live = parseChannel(readFileSync(join(import.meta.dir, "../../", CHANNEL), "utf8"));
  for (const stop of live.stops) expect(live.newest !== null && compareCore(stop, live.newest) <= 0).toBe(true);
  const ch = { [CHANNEL]: { newest: "core-2026.12.20", stops: [] } };
  await expect(assertLatest(mainRepo(ch, "core-2026.12.20").api)).resolves.toBe("core-2026.12.20");
  // A promotion racing the check (latest still the previous newest) passes; the release being published, or anything newer than
  // the channel's newest, never does.
  await expect(assertLatest(mainRepo(ch, "core-2026.12.10.23").api, "core-2026.12.21")).resolves.toBe("core-2026.12.10.23");
  await expect(assertLatest(mainRepo(ch, "core-2026.12.21").api)).rejects.toThrow(/not a graduated release/);
  await expect(assertLatest(mainRepo({ [CHANNEL]: { newest: "core-2026.12.21", stops: [] } }, "core-2026.12.21").api, "core-2026.12.21")).rejects.toThrow(/not a graduated release/);
});

test("cut refuses a release that omits a required upstream pin", async () => {
  const base = inputs().images;
  for (const k of ["postgres", "caddy"]) {
    const { [k]: _gone, ...rest } = base;
    await expect(cut(inputs({ images: rest }), deps())).rejects.toThrow(new RegExp(`images\\.${k} .*missing`));
  }
  await expect(cut(inputs({ images: { aidenhq: IMG } }), deps())).rejects.toThrow(/missing/);
});

test("the tag path runs the same manifest validator: a hand-made tag cannot skip a check a cut applies", async () => {
  const good = JSON.parse(JSON.stringify(await cut(inputs(), deps())));
  expect(() => validateManifest(good)).not.toThrow();
  const bad: Record<string, (m: any) => void> = {
    schema: (m) => { delete m.schema; }, format: (m) => { delete m.format; }, pin: (m) => { delete m.images.postgres; },
    arch: (m) => { delete m.updater["linux-arm64"]; }, min: (m) => { m.min_from = m.release; }, upgrade: (m) => { m.upgrade = "x"; },
    foreign: (m) => { delete m.foreign; }, notes: (m) => { m.notes = "x"; },
  };
  for (const [name, edit] of Object.entries(bad)) {
    const m = structuredClone(good);
    edit(m);
    expect(() => verifyAtTag("core-2026.12.20", JSON.stringify(m), true), name).toThrow();
  }
});

test("platform check needs linux/amd64 and linux/arm64, not just the architectures", () => {
  const e = (os: string, architecture: string, extra = {}) => ({ platform: { os, architecture }, ...extra });
  expect(() => checkPlatforms({ manifests: [e("linux", "amd64"), e("linux", "arm64"), e("windows", "amd64")] })).not.toThrow();
  expect(() => checkPlatforms({ manifests: [e("windows", "amd64"), e("linux", "arm64")] })).toThrow(/linux\/amd64/);
  expect(() => checkPlatforms({ manifests: [e("linux", "amd64"), e("darwin", "arm64")] })).toThrow(/linux\/arm64/);
  expect(() => checkPlatforms({ manifests: [e("linux", "amd64"), e("linux", "arm64", { annotations: { "vnd.docker.reference.type": "attestation-manifest" } })] })).toThrow(/linux\/arm64/);
  expect(() => checkPlatforms({})).toThrow();
});

// ---- graduate-core: what it tests and what it may promote
test("graduate-core's baseline is the channel's newest; the first graduation names one; an unreachable candidate has none", () => {
  const c: Channel = { newest: "core-2026.12.9.2", stops: ["core-2026.12.8.12"] };
  expect(baselineOf(c, { release: "core-2026.12.9.12", min_from: "core-2026.12.8.12" }, flat(c, { release: "core-2026.12.9.12", min_from: "core-2026.12.8.12" }))).toBe("core-2026.12.9.2");
  expect(() => baselineOf(c, { release: "core-2026.12.9.12", min_from: "core-2026.12.9.3" }, flat(c, { release: "core-2026.12.9.12", min_from: "core-2026.12.9.3" }))).toThrow(/promote the release it needs first/);
  // The real first graduation: every cut after the checkpoint needs it, and the channel is empty.
  const first = (f: string) => JSON.parse(readFileSync(join(import.meta.dir, "../../core/releases", f), "utf8")) as { release: string; min_from: string | null };
  expect(baselineOf({ newest: null, stops: [] }, first("core-2026.12.9.12.json"), flat({ newest: null, stops: [] }, first("core-2026.12.9.12.json")), "core-2026.12.8.12")).toBe("core-2026.12.8.12");
  expect(() => baselineOf(c, { release: "core-2026.12.9.1", min_from: null }, flat(c, { release: "core-2026.12.9.1", min_from: null }))).toThrow(/not newer/);
  expect(() => baselineOf(c, { release: "core-2026.12.9.12", min_from: null }, flat(c, { release: "core-2026.12.9.12", min_from: null }), "core-2026.12.8.12")).toThrow(/channel's newest/);
  const empty: Channel = { newest: null, stops: [] };
  expect(() => baselineOf(empty, { release: "core-2026.12.8.12", min_from: null }, flat(empty, { release: "core-2026.12.8.12", min_from: null }))).toThrow(/name the baseline/);
  expect(baselineOf(empty, { release: "core-2026.12.8.12", min_from: null }, flat(empty, { release: "core-2026.12.8.12", min_from: null }), "core-2026.12.8.11")).toBe("core-2026.12.8.11");
  expect(() => baselineOf(empty, { release: "core-2026.12.8.12", min_from: null }, flat(empty, { release: "core-2026.12.8.12", min_from: null }), "core-2026.12.9")).toThrow(/is not a core release before/);
});

test("graduate-core's verdict passes only when every expected check ran and said yes; only a candidate check that said no rejects", () => {
  const all = Object.fromEntries(EXPECTED.map((n) => [n, { ok: true, note: "" }]));
  expect(verdict("core-2026.12.9.12", "core-2026.12.9.2", all, EXPECTED).passed).toBe(true);
  const { fresh_chat_first: _, ...missing } = all;
  expect(verdict("core-2026.12.9.12", "core-2026.12.9.2", missing, EXPECTED)).toMatchObject({ passed: false, failures: ["fresh_chat_first: missing"] });
  expect(verdict("core-2026.12.9.12", "core-2026.12.9.2", { ...all, upgraded: { ok: null, note: "harness" } }, EXPECTED).passed).toBe(false);
  expect(judgedFailed({ ...all, upgraded: { ok: false, note: "no" } })).toBe(true);
  expect(judgedFailed({ ...all, baseline_healthy: { ok: false, note: "the baseline's own" } })).toBe(false);
  expect(judgedFailed({ ...all, upgraded: { ok: null, note: "harness" } })).toBe(false);
});

test("graduate-core.yml: dispatch only with a named tag, the test jobs hold no token, and promotion goes through promote.ts", () => {
  const y = readFileSync(join(import.meta.dir, "../workflows/graduate-core.yml"), "utf8");
  expect(y).toMatch(/\n      tag:\n[^\n]*\n        required: true\n/);
  expect(y).not.toMatch(/^\s+schedule:/m);
  expect(y).not.toMatch(/^\s+pull_request_target:/m);
  expect(y).toMatch(/\n  test:[\s\S]*?\n    permissions: \{\}\n/);
  expect(y).toContain("bun .github/core/promote.ts");
  expect(y).not.toMatch(/make_latest:\s*"?true/);
});

test("release automation: a published cut dispatches graduate-core on main, builds take the weekly security refresh, graduation runs fresh and upgrade", () => {
  const wf = (f: string) => readFileSync(join(import.meta.dir, "../workflows", f), "utf8");
  const rel = Bun.YAML.parse(wf("release-core.yml")) as { jobs: Record<string, { needs?: string | string[]; permissions?: Record<string, string> }> };
  expect(rel.jobs.graduate!.needs).toEqual(["publish", "latest"]);
  expect(rel.jobs.graduate!.permissions).toEqual({ actions: "write" });
  expect(wf("release-core.yml")).toContain('workflows/graduate-core.yml/dispatches');
  expect(wf("release-core.yml")).toContain('{ref: "main", inputs: {tag: $t}}');
  // Every image build (the aidenhq image and each service image) passes the ISO week, so the registry cache is busted weekly.
  expect(wf("release-core.yml").match(/--build-arg "SECURITY_REFRESH=\$REFRESH"/g)?.length).toBe(2);
  expect(wf("release-core.yml")).toContain("date -u +%G-W%V");
  const g = wf("graduate-core.yml");
  expect(g).toContain("phase: [fresh, upgrade]");
  expect(g).not.toContain("oldest");
  // The weekly rebuild goes through the existing cut, and only while the channel's newest is the newest cut.
  const weekly = wf("core-weekly.yml");
  expect(() => Bun.YAML.parse(weekly)).not.toThrow();
  expect(weekly).toContain("workflows/release-core.yml/dispatches");
  expect(weekly).toContain("graduate.ts rebuild");
  expect(weekly).toContain("cron:");
});

test("graduation promotes on a pass only: the promote job needs a passing verdict and every expected check is required", () => {
  const g = Bun.YAML.parse(readFileSync(join(import.meta.dir, "../workflows/graduate-core.yml"), "utf8")) as { jobs: Record<string, { if?: string }> };
  expect(g.jobs.promote!.if).toContain("needs.result.outputs.passed == 'true'");
  expect(g.jobs.test!.if).toContain("needs.select.outputs.tag != ''");
  const passing = verdict("core-2026.12.10.3", "core-2026.12.10.2", Object.fromEntries(EXPECTED.map((n) => [n, { ok: true, note: "" }])), EXPECTED);
  expect(passing.passed).toBe(true);
  // A candidate check that said no rejects it; the baseline's own steps do not.
  expect(judgedFailed({ upgrade_healthy: { ok: false, note: "x" } })).toBe(true);
  expect(judgedFailed({ upgrade_installed: { ok: false, note: "x" }, baseline_healthy: { ok: false, note: "x" } })).toBe(false);
  expect(verdict("core-2026.12.10.3", "core-2026.12.10.2", {}, EXPECTED).failures).toContain("fresh_installed: missing");
});

test("the daily cut: newest green commit, never the same kernel twice, never in parallel, notes from the last cut's kernel", async () => {
  const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), N = "d".repeat(40);
  const d = (o: Partial<NightlyDeps> = {}): NightlyDeps => ({
    recent: async () => [N, B, A],
    releases: () => [{ release: "core-2026.12.10.2", kernel: A }, { release: "core-2026.12.9", kernel: C }],
    busy: async () => 0, green: async () => {},
    subjects: async (base) => (base === A ? ["feat(x): one (#1)", "Merge branch main", "fix(y): two (#2)"] : []),
    ...o,
  });
  expect(await decide(d())).toEqual({ skip: "", kernel: N, notes: ["feat(x): one", "fix(y): two"] });
  // A head still in CI (or red) is walked past to the newest green commit.
  expect(await decide(d({ green: async (s) => { if (s === N) throw new Error("ci-required is not green"); } }))).toMatchObject({ kernel: B });
  // Reaching a commit already cut means nothing newer is ready.
  expect((await decide(d({ green: async () => { throw new Error("ci-required is not green"); } }))).skip).toContain("already cut as core-2026.12.10.2");
  expect((await decide(d({ recent: async () => [C, A] }))).skip).toContain("already cut as core-2026.12.9");
  await expect(decide(d({ green: async () => { throw new Error("GET x: 502"); } }))).rejects.toThrow("502");
  expect((await decide(d({ busy: async () => 1 }))).skip).toContain("in progress");
  expect((await decide(d({ recent: async () => [N], green: async () => { throw new Error("ci-required is not green"); } }))).skip).toContain("not green");
  expect(noteLines(Array.from({ length: 40 }, (_, i) => `n${i}`))).toHaveLength(30);
  const wf = (f: string) => readFileSync(join(import.meta.dir, "../workflows", f), "utf8");
  const wfy = Bun.YAML.parse(wf("core-nightly.yml")) as { on: { schedule: { cron: string }[] } };
  expect(wfy.on.schedule[0]!.cron).toBe("0 18 * * *");
  expect(wf("core-nightly.yml")).toContain("workflows/release-core.yml/dispatches");
  // The legacy line is gone from main (the `legacy` branch keeps it): no workflow can cut a legacy release.
  for (const f of ["nightly.yml", "release.yml", "graduate.yml", "graduate-fresh.yml"]) expect(existsSync(join(import.meta.dir, "../workflows", f))).toBe(false);
});

test("mirror-product: creates, then updates, the product counterpart; latest only while it is the distro's latest; a moved tag refuses", async () => {
  const { mirror, bodyOf } = await import("./mirror-product.ts");
  const rel = { tag_name: "core-2026.12.20", name: "AidenHQ core-2026.12.20", body: "notes\n\ngraduation: failed x", prerelease: true, draft: false, html_url: "https://example.com/r" };
  const writes: unknown[][] = [];
  const mk = (tag: string | null, id: number | null) => ({ productTag: async () => tag, productRelease: async () => id, write: async (...a: unknown[]) => { writes.push(a); } });
  expect(await mirror(rel, KERNEL, async () => "core-2026.12.19", mk(null, null))).toBe("created");
  expect(await mirror(rel, KERNEL, async () => "core-2026.12.20", mk(KERNEL, 7))).toBe("updated");
  expect(writes[0]).toEqual([null, rel.tag_name, KERNEL, { name: rel.name, body: bodyOf(rel), prerelease: true, latest: false }]);
  expect(writes[1]).toEqual([7, rel.tag_name, KERNEL, { name: rel.name, body: bodyOf(rel), prerelease: false, latest: true }]);
  expect(bodyOf(rel)).toContain("graduation: failed x");
  expect(bodyOf(rel)).toContain(rel.html_url);
  await expect(mirror(rel, KERNEL, async () => null, mk(h("2", 40), null))).rejects.toThrow("already has a tag");
  await expect(mirror({ ...rel, tag_name: "v2026.12.10.1" }, KERNEL, async () => null, mk(null, null))).rejects.toThrow("not a core release");
  expect(writes.length).toBe(2);
});

test("signedText returns a statement's text only for the file it names and only while its digest matches", () => {
  const text = '{"newest":null,"stops":[]}\n';
  const bundle = (name: string, mutate?: (st: Record<string, any>) => void) => {
    const st = JSON.parse(statement(name, Buffer.from(text)).toString("utf8"));
    mutate?.(st);
    return JSON.stringify({ dsseEnvelope: { payload: Buffer.from(JSON.stringify(st)).toString("base64") } });
  };
  expect(signedText(bundle("stable.json"), "stable.json")).toBe(text);
  expect(signedText(bundle("other.json"), "stable.json")).toBeNull();
  expect(signedText(bundle("stable.json", (st) => { st.predicate.text = "{}"; }), "stable.json")).toBeNull();
  expect(signedText("nope", "stable.json")).toBeNull();
});

// ---- recut-core: a fixed copy of a published release, on that release's own day
test("a re-cut is named after every release of its base's day, carries only the image and updater's code, and keeps the base's manifest", async () => {
  const { recutManifest, recutName, recutPaths } = await import("./recut.ts");
  const cut = ["core-2026.12.10.21", "core-2026.12.10.22", "core-2026.12.10.23", "core-2026.12.11"];
  expect(() => recutName("core-2026.12.10.22", "core-2026.12.10.24", cut, "core-2026.12.21")).not.toThrow();
  expect(() => recutName("core-2026.12.11", "core-2026.12.11.1", cut, "core-2026.12.11")).toThrow(/before the stable channel/);
  expect(() => recutName("core-2026.12.10.22", "core-2026.12.10.23", cut, "core-2026.12.21")).toThrow(/after core-2026.12.10.23/);
  expect(() => recutName("core-2026.12.10.22", "core-2026.12.22.1", cut, "core-2026.12.21")).toThrow(/day/);
  expect(() => recutName("core-2026.12.10.9", "core-2026.12.10.24", cut, "core-2026.12.21")).toThrow(/no manifest/);
  const files = (...f: string[]) => f.map((filename) => ({ filename }));
  expect(() => recutPaths(files("core/src/cutover/warehouse.ts", "core/test/flows/cutover-warehouse.test.ts", "core/AGENTS.md", "core/bin/updater.ts"))).not.toThrow();
  for (const f of ["core/migrations/x.sql", "core/sdk/package.json", "core/modules/telegram/adapter/Dockerfile", "core/Dockerfile", "core/package.json"]) expect(() => recutPaths(files(f))).toThrow(/aidenhq image or the updater only/);
  expect(() => recutPaths([{ filename: "core/src/x.ts", previous_filename: "core/migrations/x.sql" }])).toThrow(/core\/migrations\/x.sql/);
  expect(() => recutPaths(files(...Array.from({ length: 300 }, (_, i) => `core/src/f${i}.ts`)))).toThrow(/300 files/);

  const base = { ...validateManifest({ ...inputs({ release: "core-2026.12.10.22" }), format: 1, foreign: {}, min_from: "core-2026.12.10.1", upgrade: "auto", checkpoint: true }), legacy: h("9", 40) } as ReturnType<typeof validateManifest>;
  const image = `ghcr.io/aiden-hq/aidenhq@sha256:${h("f")}`;
  const updater = { "linux-amd64": `sha256:${h("7")}`, "linux-arm64": `sha256:${h("8")}` };
  const m = recutManifest(base, { release: "core-2026.12.10.24", kernel: h("2", 40), image, schema: 17, updater, notes: ["Fixed: the move"] }) as Record<string, unknown>;
  expect(m).toMatchObject({ release: "core-2026.12.10.24", kernel: h("2", 40), legacy: h("9", 40), min_from: "core-2026.12.10.1", updater, notes: ["Fixed: the move"], schema: 17 });
  expect((m.images as Record<string, string>).aidenhq).toBe(image);
  expect((m.images as Record<string, string>).postgres).toBe(base.images.postgres!);
  expect("checkpoint" in m).toBe(false);
  expect(() => recutManifest(base, { release: "core-2026.12.10.24", kernel: h("2", 40), image, schema: 18, updater, notes: [] })).toThrow(/adds no migration/);
  expect(() => recutManifest(base, { release: "core-2026.12.10.24", kernel: base.kernel, image, schema: 17, updater, notes: [] })).toThrow(/other than the base's/);
});

test("recut-core.yml: dispatch on main only, signs through sign-core, never latest, never graduates, starts no tag run", () => {
  const text = readFileSync(join(import.meta.dir, "../workflows/recut-core.yml"), "utf8");
  const wf = Bun.YAML.parse(text) as { on: Record<string, unknown>; jobs: Record<string, { uses?: string; if?: string }> };
  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  expect(wf.jobs.sign!.uses).toBe("./.github/workflows/sign-core.yml");
  expect(text).toContain('make_latest: "false"');
  expect(text).not.toMatch(/make_latest["']?\s*[:=]\s*["']?true/);
  expect(text).not.toContain("graduate-core");
  // The tag is made with the run's own token: a tag pushed with GITHUB_TOKEN starts no release-core tag run.
  expect(text).toMatch(/git\/refs[\s\S]*GITHUB_TOKEN|GITHUB_TOKEN[\s\S]*git\/refs/);
});
