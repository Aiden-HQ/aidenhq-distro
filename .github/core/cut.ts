// Cut a new-core release manifest (README "New-core releases"). Pure checks with injected deps, so the tests run offline; the
// CLI at the bottom wires them to GitHub and Docker for release-core.yml's `cut` job.
//   bun .github/core/cut.ts name                         print the next release name (needs GITHUB_TOKEN)
//   bun .github/core/cut.ts check-kernel <sha>           kernel on product main with ci-required green
//   bun .github/core/cut.ts manifest <inputs.json> <out> write the manifest (only under core/releases/)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ARCHES, CORE_MANIFEST_DIR, CORE_NAME, DIGEST, SHA40, manifestPath, nameFor } from "./names.ts";

export const PRODUCT = "Aiden-HQ/AidenHQ", DISTRO = "Aiden-HQ/aidenhq-distro", CHECK = "ci-required";
const IMAGE_REPO = "ghcr.io/aiden-hq/aidenhq";
const REF = /^[a-z0-9.-]+(:\d+)?(\/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$/;

export type CutInputs = {
  release: string; kernel: string; upgrade?: "auto" | "manual"; min_from?: string | null; notes?: string[];
  /** The aidenhq image by digest, the pinned upstream images (postgres, caddy, cloudflared) and the foreign-runtime and
   * sandbox base images; read from the product at `kernel` (see README "New-core releases": what phases 3b and 5 fill in). */
  images: Record<string, string>; foreign?: Record<string, unknown>;
  updater: Record<string, string>;
  /** What the images job read from the image. cut re-reads it and refuses a mismatch. */
  schema: number;
};
export type CutDeps = {
  /** The product's `main` contains `sha` and `ci-required` passed on it. Throws with the reason. */
  kernelOk(sha: string): Promise<void>;
  /** `docker run --rm <image> schema --packaged`. */
  packagedSchema(image: string): Promise<number>;
};
export type CoreManifest = Required<Pick<CutInputs, "release" | "kernel" | "upgrade" | "min_from" | "notes" | "images" | "foreign" | "updater" | "schema">> & { format: 1 };

/** The manifest for `inputs`, or a throw. It never has `tested`: the tag run stamps the published copy. */
export async function cut(inputs: CutInputs, deps: CutDeps): Promise<CoreManifest> {
  if (!CORE_NAME.test(inputs.release)) throw new Error(`release ${JSON.stringify(inputs.release)} is not core-<YYYY.M.D[.N]>`);
  if (!SHA40.test(inputs.kernel)) throw new Error("kernel is not a full 40-hex product sha");
  await deps.kernelOk(inputs.kernel);
  const refs = Object.entries(inputs.images ?? {});
  for (const [k, v] of refs) if (!REF.test(v)) throw new Error(`images.${k} is not a name@sha256:<digest> reference`);
  const main = inputs.images?.aidenhq;
  if (!main?.startsWith(`${IMAGE_REPO}@`)) throw new Error(`images.aidenhq must be ${IMAGE_REPO}@sha256:<digest>`);
  for (const [k, v] of refs) if (k !== "aidenhq" && v.startsWith(`${IMAGE_REPO}@`)) throw new Error(`images.${k} reuses the aidenhq image`);
  for (const a of ARCHES) if (!DIGEST.test(inputs.updater?.[`linux-${a}`] ?? "")) throw new Error(`updater.linux-${a} is missing or not a sha256 digest`);
  if (Object.keys(inputs.updater).length !== ARCHES.length) throw new Error("updater names an architecture the release does not build");
  const packaged = await deps.packagedSchema(main);
  if (!Number.isInteger(packaged) || packaged < 0) throw new Error("the image reported no packaged schema");
  if (inputs.schema !== packaged) throw new Error(`schema ${inputs.schema} is not the image's packaged value ${packaged}`);
  const upgrade = inputs.upgrade ?? "auto";
  if (upgrade !== "auto" && upgrade !== "manual") throw new Error(`upgrade must be auto or manual, not ${upgrade}`);
  const min_from = inputs.min_from ?? null;
  if (min_from !== null && !CORE_NAME.test(min_from)) throw new Error("min_from must be a core release name or null");
  return {
    release: inputs.release, format: 1, kernel: inputs.kernel, images: inputs.images, foreign: inputs.foreign ?? {},
    updater: inputs.updater, schema: packaged, min_from, upgrade, notes: inputs.notes ?? [],
  };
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

async function dockerSchema(image: string): Promise<number> {
  const p = Bun.spawnSync(["docker", "run", "--rm", image, "schema", "--packaged"]);
  if (p.exitCode !== 0) throw new Error(`docker run ${image} schema --packaged failed: ${p.stderr.toString().slice(0, 200)}`);
  return Number(p.stdout.toString().trim());
}

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  const out = (k: string, v: string) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  if (cmd === "name") {
    const tags = new Set<string>((await ghGet(`repos/${DISTRO}/tags?per_page=100`)).map((t: { name: string }) => t.name));
    const files = new Set<string>(((await ghGet(`repos/${DISTRO}/contents/${CORE_MANIFEST_DIR}?ref=main`, { allow404: true })) ?? []).map((f: { name: string }) => f.name));
    const name = nameFor(new Date(), (n) => tags.has(n) || files.has(`${n}.json`));
    console.log(name);
    out("name", name);
  } else if (cmd === "check-kernel" && a) {
    await kernelOk(ghGet, a);
    console.log(`${a} is on ${PRODUCT} main with ${CHECK} green`);
  } else if (cmd === "manifest" && a && b) {
    const m = await cut(JSON.parse(readFileSync(a, "utf8")), { kernelOk: (s) => kernelOk(ghGet, s), packagedSchema: dockerSchema });
    console.log(writeManifest(m, b, existsSync));
  } else {
    console.error("usage: cut.ts name | check-kernel <sha> | manifest <inputs.json> <root>");
    process.exit(2);
  }
}
