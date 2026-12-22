// A re-cut of a published release (recut-core.yml). A release is never edited, so a fix that must reach hosts through one exact
// release (a cutover release, which legacy installs move through: core/install.sh RECUTS) ships as a new release of that same day:
// the base's manifest with the kernel, the aidenhq image, the updater and the notes replaced. Everything else (the other images, the
// foreign services, the schema, `legacy`, `min_from`) is the base's, so the fix may touch only what the aidenhq image and the updater
// are built from. It is never a stop and never graduates: it sorts before the channel's newest. Pure checks; the CLI is the workflow's.
//   bun .github/core/recut.ts check <root> <base> <release> <kernel>          names, paths and the kernel's CI (needs GITHUB_TOKEN)
//   bun .github/core/recut.ts manifest <root> <base> <inputs.json> <out-root>  writes <out-root>/core/releases/<release>.json
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CHECK, PRODUCT, ciGreen, ghGet, writeManifest } from "./cut.ts";
import { type CoreManifest, validateManifest } from "./manifest.ts";
import { CORE_MANIFEST_DIR, CORE_NAME, SHA40, compareCore } from "./names.ts";

const day = (name: string) => name.replace(/^core-/, "").split(".").slice(0, 3).join(".");

/** `release` is a free name on `base`'s day after every release cut that day, so it sorts between them and the next day's. */
export function recutName(base: string, release: string, cut: string[]): void {
  if (!CORE_NAME.test(base) || !CORE_NAME.test(release)) throw new Error("base and release are core-<YYYY.M.D[.N]> names");
  if (!cut.includes(base)) throw new Error(`${base} has no manifest on main`);
  if (day(release) !== day(base)) throw new Error(`${release} is not a release of ${base}'s day`);
  const last = cut.filter((r) => day(r) === day(base)).sort(compareCore).at(-1)!;
  if (compareCore(release, last) <= 0) throw new Error(`${release} must come after ${last}, the last release of that day`);
}

// What the aidenhq image (core/Dockerfile: core/src, core/bin, core/migrations, core/prompts, core/sdk, core/web) and the updater
// (core/bin/updater.ts) are built from, minus what a re-cut may not change: migrations (the schema stays the base's) and the sdk
// (the module API stays the base's). Tests and docs ride along.
const BUILT = /^core\/(src|bin|prompts|web\/src|test|web\/test)\//;
/** Every product file the fix changes goes into the aidenhq image or the updater, or is a test or a document. */
export function recutPaths(files: string[]): void {
  const other = files.filter((f) => !BUILT.test(f) && !f.endsWith(".md"));
  if (other.length) throw new Error(`a re-cut carries a fix to the aidenhq image or the updater only; it changes ${other.slice(0, 5).join(", ")}`);
}

export type RecutInputs = { release: string; kernel: string; image: string; schema: number; updater: Record<string, string>; notes: string[] };
/** The base's manifest with the re-cut's own fields. A re-cut is never a stop (no `checkpoint`). */
export function recutManifest(base: CoreManifest, i: RecutInputs): CoreManifest {
  if (i.schema !== base.schema) throw new Error(`the image packages schema ${i.schema}, not the base's ${base.schema}: a re-cut adds no migration`);
  if (!SHA40.test(i.kernel) || i.kernel === base.kernel) throw new Error("the kernel is a full sha other than the base's");
  const { checkpoint: _stop, ...rest } = base;
  return validateManifest({ ...rest, release: i.release, kernel: i.kernel, images: { ...base.images, aidenhq: i.image }, updater: i.updater, notes: i.notes });
}

const read = (root: string, name: string) => validateManifest(JSON.parse(readFileSync(join(root, CORE_MANIFEST_DIR, `${name}.json`), "utf8")));
const cutNames = (root: string) => readdirSync(join(root, CORE_MANIFEST_DIR)).filter((f) => f.endsWith(".json") && !f.endsWith(".sigstore.json")).map((f) => f.slice(0, -5));

if (import.meta.main) {
  const [cmd, root, base, a, b] = process.argv.slice(2);
  if (cmd === "check" && root && base && a && b) {
    recutName(base, a, cutNames(root));
    const from = read(root, base).kernel;
    // The fix builds on the base's kernel, and the product's CI passed on it (a pull request's head: a release branch has no push CI).
    const cmp = await ghGet(`repos/${PRODUCT}/compare/${from}...${b}`);
    if (cmp.status !== "ahead") throw new Error(`${b} does not build on ${base}'s kernel ${from.slice(0, 12)}`);
    recutPaths((cmp.files as { filename: string }[]).map((f) => f.filename));
    await ciGreen(ghGet, b);
    console.log(`${a} re-cuts ${base} at ${b}: ${cmp.ahead_by} commit(s) on its kernel, ${CHECK} green`);
  } else if (cmd === "manifest" && root && base && a && b) {
    console.log(writeManifest(recutManifest(read(root, base), JSON.parse(readFileSync(a, "utf8")) as RecutInputs), b, existsSync));
  } else {
    console.error("usage: recut.ts check <root> <base> <release> <kernel> | manifest <root> <base> <inputs.json> <out-root>");
    process.exit(2);
  }
}
