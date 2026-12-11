// Cut a new-core release manifest (README "New-core releases"). Pure checks with injected deps, so the tests run offline; the
// CLI at the bottom wires them to GitHub and Docker for release-core.yml's `cut` job.
//   bun .github/core/cut.ts name                         print the next release name (needs GITHUB_TOKEN)
//   bun .github/core/cut.ts check-kernel <sha>           kernel on product main with ci-required green
//   bun .github/core/cut.ts manifest <inputs.json> <out> write the manifest (only under core/releases/)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { type CoreManifest, checkpointProblem, validateManifest } from "./manifest.ts";
import { CORE_MANIFEST_DIR, manifestPath, nameFor, stopIn } from "./names.ts";

export const PRODUCT = "Aiden-HQ/AidenHQ", DISTRO = "Aiden-HQ/aidenhq-distro", CHECK = "ci-required";

export type CutInputs = {
  release: string; kernel: string; upgrade?: "auto" | "manual"; notes?: string[];
  /** This release ships a cutover or a baseline squash: it becomes the stop every later release declares as its `min_from`. */
  checkpoint?: boolean;
  /** The legacy product sha the image's importer reads (`legacy_sha`); unset or empty: the release carries no cutover. */
  legacy?: string | null;
  /** The aidenhq image by digest plus the pinned upstream (postgres, caddy, cloudflared), foreign-runtime and sandbox base images;
   * read from the product at `kernel` (see README "New-core releases": what phases 3b and 5 fill in). */
  images: Record<string, string>; foreign?: Record<string, unknown>;
  updater: Record<string, string>;
  /** What the images job read from the image. cut re-reads it and refuses a mismatch. */
  schema: number;
};
export type CutDeps = {
  /** The newest required stop (a checkpoint-marked manifest or a stop of the stable channel), or null. */
  checkpoint(): string | null;
  /** A published (not draft) release of that name exists: a cut that failed after its manifest landed leaves a checkpoint nobody can install. */
  published(release: string): Promise<boolean>;
  /** The product's `main` contains `sha` and `ci-required` passed on it. Throws with the reason. */
  kernelOk(sha: string): Promise<void>;
  /** `docker run --rm <image> schema --packaged`. */
  packagedSchema(image: string): Promise<number>;
  /** The module API the product provides at `sha` (`core/sdk/package.json`'s version, its `MODULE_API`). */
  moduleApi(sha: string): Promise<string>;
};
export type { CoreManifest };

/** The manifest for `inputs`, or a throw. It never has `tested`: the tag run stamps the published copy. */
export async function cut(inputs: CutInputs, deps: CutDeps): Promise<CoreManifest> {
  const floor = deps.checkpoint();
  // The shape first (the same validator the tag stage runs), then what needs the network.
  const m = validateManifest({
    release: inputs.release, format: 1, kernel: inputs.kernel, images: inputs.images, foreign: inputs.foreign ?? {},
    updater: inputs.updater, schema: inputs.schema, min_from: floor, upgrade: inputs.upgrade ?? "auto", notes: inputs.notes ?? [],
    ...(inputs.checkpoint ? { checkpoint: true } : {}),
    ...(inputs.legacy ? { legacy: inputs.legacy } : {}),
  });
  const skipped = checkpointProblem(m, floor);
  if (skipped) throw new Error(skipped);
  if (floor !== null && !(await deps.published(floor))) throw new Error(`the checkpoint ${floor} is not published: delete its manifest (a cut that failed) in a pull request, or finish publishing it, then cut again`);
  await deps.kernelOk(m.kernel);
  const packaged = await deps.packagedSchema(m.images.aidenhq!);
  if (!Number.isInteger(packaged) || packaged < 0) throw new Error("the image reported no packaged schema");
  if (m.schema !== packaged) throw new Error(`schema ${m.schema} is not the image's packaged value ${packaged}`);
  // Installed kernels check their own local and third-party modules against it before they take the release.
  return validateManifest({ ...m, module_api: await deps.moduleApi(m.kernel) });
}

/** Write `m` to `<root>/core/releases/<release>.json`, refusing an existing file (releases are cut, not edited). */
export function writeManifest(m: CoreManifest, root: string, exists: (p: string) => boolean): string {
  const rel = manifestPath(m.release);
  if (!rel.startsWith(`${CORE_MANIFEST_DIR}/`)) throw new Error("manifests live only under core/releases/");
  const path = resolve(root, rel);
  if (exists(path)) throw new Error(`${rel} already exists: a release is cut, never edited`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(sortKeys(m), null, 2)}\n`);
  return path;
}
const sortKeys = (v: unknown): unknown => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object"
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sortKeys(x)])) : v;

/** The product's `main` has `sha`, and `ci-required` completed green on it. */
export async function kernelOk(get: (path: string) => Promise<any>, sha: string): Promise<void> {
  const cmp = await get(`repos/${PRODUCT}/compare/${sha}...main`);
  if (cmp.status !== "ahead" && cmp.status !== "identical") throw new Error(`${sha} is not on ${PRODUCT} main`);
  const runs = (await get(`repos/${PRODUCT}/commits/${sha}/check-runs?check_name=${CHECK}&per_page=20`)).check_runs as { status: string; conclusion: string | null; started_at: string }[];
  const latest = [...runs].sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
  if (!latest || latest.status !== "completed" || latest.conclusion !== "success") throw new Error(`${CHECK} on ${PRODUCT}@${sha.slice(0, 12)} is not green`);
}

export async function ghGet(path: string, { allow404 = false } = {}): Promise<any> {
  const token = process.env.GITHUB_TOKEN;
  const r = await fetch(`https://api.github.com/${path}`, { headers: { accept: "application/vnd.github+json", "user-agent": "aidenhq-release-core", ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(30_000) });
  if (allow404 && r.status === 404) return null;
  if (!r.ok) throw new Error(`GET ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

/** `core/sdk/package.json`'s version on the product at `sha`. */
export async function moduleApi(get: (path: string) => Promise<any>, sha: string): Promise<string> {
  const file = await get(`repos/${PRODUCT}/contents/core/sdk/package.json?ref=${sha}`);
  const version = JSON.parse(Buffer.from(String(file.content ?? ""), "base64").toString("utf8")).version;
  if (typeof version !== "string") throw new Error(`core/sdk/package.json on ${PRODUCT}@${sha.slice(0, 12)} names no version`);
  return version;
}

async function dockerSchema(image: string): Promise<number> {
  const p = Bun.spawnSync(["docker", "run", "--rm", image, "schema", "--packaged"]);
  if (p.exitCode !== 0) throw new Error(`docker run ${image} schema --packaged failed: ${p.stderr.toString().slice(0, 200)}`);
  return Number(p.stdout.toString().trim());
}

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  const out = (k: string, v: string) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  if (cmd === "name") {
    // Each candidate is asked about directly (a directory or tag listing is capped): its tag, its manifest on main, any release
    // under it (a draft left by a cancelled cut counts), so the used-name invariant never depends on how big the repo is.
    const drafts = new Set<string>();
    for (let page = 1; ; page++) {
      const rows = (await ghGet(`repos/${DISTRO}/releases?per_page=100&page=${page}`)) as { tag_name: string }[];
      for (const r of rows) drafts.add(r.tag_name);
      if (rows.length < 100) break;
    }
    const name = await nameFor(new Date(), async (n) => drafts.has(n)
      || !!(await ghGet(`repos/${DISTRO}/git/ref/tags/${n}`, { allow404: true }))
      || !!(await ghGet(`repos/${DISTRO}/contents/${manifestPath(n)}?ref=main`, { allow404: true })));
    console.log(name);
    out("name", name);
  } else if (cmd === "check-kernel" && a) {
    await kernelOk(ghGet, a);
    console.log(`${a} is on ${PRODUCT} main with ${CHECK} green`);
  } else if (cmd === "manifest" && a && b) {
    const m = await cut(JSON.parse(readFileSync(a, "utf8")), { checkpoint: () => stopIn(b), published: async (r) => { const rel = await ghGet(`repos/${DISTRO}/releases/tags/${r}`, { allow404: true }); return !!rel && rel.draft === false; }, kernelOk: (s) => kernelOk(ghGet, s), packagedSchema: dockerSchema, moduleApi: (s) => moduleApi(ghGet, s) });
    console.log(writeManifest(m, b, existsSync));
  } else {
    console.error("usage: cut.ts name | check-kernel <sha> | manifest <inputs.json> <root>");
    process.exit(2);
  }
}
