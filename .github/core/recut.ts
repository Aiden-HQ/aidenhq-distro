// A re-cut of a published release (recut-core.yml). A release is never edited, so a fix that must reach hosts through one exact
// release (a cutover release, which legacy installs move through: core/install.sh RECUTS) ships as a new release of that same day:
// the base's manifest with the kernel, the aidenhq image, the updater and the notes replaced. Everything else (the other images, the
// foreign services, the schema, `legacy`, `min_from`) is the base's, so the fix may touch only what the aidenhq image and the updater
// are built from. It is never a stop and never graduates: it sorts before the channel's newest. Pure checks; the CLI is the workflow's.
//   bun .github/core/recut.ts check <root> <base> <release> <kernel>          names, paths and the kernel's CI (needs GITHUB_TOKEN)
//   bun .github/core/recut.ts manifest <root> <base> <inputs.json> <out-root>  writes <out-root>/core/releases/<release>.json
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CHECK, DISTRO, PRODUCT, ciGreen, ghGet, writeManifest } from "./cut.ts";
import { type CoreManifest, validateManifest } from "./manifest.ts";
import { CHANNEL, CORE_MANIFEST_DIR, CORE_NAME, SHA40, compareCore } from "./names.ts";

const day = (name: string) => name.replace(/^core-/, "").split(".").slice(0, 3).join(".");

/** `release` is a free name on `base`'s day after every release cut that day, so it sorts between them and the next day's, and
 * before the stable channel's newest (`newest`): a re-cut never looks like a cut waiting to graduate. */
export function recutName(base: string, release: string, cut: string[], newest: string | null): void {
  if (!CORE_NAME.test(base) || !CORE_NAME.test(release)) throw new Error("base and release are core-<YYYY.M.D[.N]> names");
  if (!cut.includes(base)) throw new Error(`${base} has no manifest on main`);
  if (day(release) !== day(base)) throw new Error(`${release} is not a release of ${base}'s day`);
  const last = cut.filter((r) => day(r) === day(base)).sort(compareCore).at(-1)!;
  if (compareCore(release, last) <= 0) throw new Error(`${release} must come after ${last}, the last release of that day`);
  if (newest === null || compareCore(release, newest) >= 0) throw new Error(`${release} must sort before the stable channel's newest (${newest ?? "none"})`);
}

// What the aidenhq image (core/Dockerfile: core/src, core/bin, core/migrations, core/prompts, core/sdk, core/web) and the updater
// (core/bin/updater.ts) are built from, minus what a re-cut may not change: migrations (the schema stays the base's) and the sdk
// (the module API stays the base's). Tests and docs ride along.
const BUILT = /^core\/(src|bin|prompts|web\/src|test|web\/test)\//;
/** Every product file the fix changes (both sides of a rename) goes into the aidenhq image or the updater, or is a test or a
 * document. GitHub's comparison lists at most 300 files, so a longer list is refused as incomplete. */
export function recutPaths(files: { filename: string; previous_filename?: string }[]): void {
  if (files.length >= 300) throw new Error("the fix changes 300 files or more: GitHub's comparison may not list them all; a re-cut is a small fix");
  const other = files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]).filter((f) => !BUILT.test(f) && !f.endsWith(".md"));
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
    recutName(base, a, cutNames(root), (JSON.parse(readFileSync(join(root, CHANNEL), "utf8")) as { newest: string | null }).newest);
    // The name is unused on the live repo too (a tag, a release or a draft, a manifest on main), as a cut's own name check asks.
    let draft = false;
    for (let page = 1; !draft; page++) {
      const rows = (await ghGet(`repos/${DISTRO}/releases?per_page=100&page=${page}`)) as { tag_name: string }[];
      draft = rows.some((r) => r.tag_name === a);
      if (rows.length < 100) break;
    }
    if (draft || (await ghGet(`repos/${DISTRO}/git/ref/tags/${a}`, { allow404: true })) || (await ghGet(`repos/${DISTRO}/contents/${CORE_MANIFEST_DIR}/${a}.json?ref=main`, { allow404: true })))
      throw new Error(`${a} is already used (a tag, a release or a manifest on main)`);
    const from = read(root, base).kernel;
    // The fix builds on the base's kernel, and the product's CI passed on it (a pull request's head: a release branch has no push CI).
    const cmp = await ghGet(`repos/${PRODUCT}/compare/${from}...${b}`);
    if (cmp.status !== "ahead") throw new Error(`${b} does not build on ${base}'s kernel ${from.slice(0, 12)}`);
    recutPaths(cmp.files as { filename: string; previous_filename?: string }[]);
    await ciGreen(ghGet, b);
    console.log(`${a} re-cuts ${base} at ${b}: ${cmp.ahead_by} commit(s) on its kernel, ${CHECK} green`);
  } else if (cmd === "manifest" && root && base && a && b) {
    console.log(writeManifest(recutManifest(read(root, base), JSON.parse(readFileSync(a, "utf8")) as RecutInputs), b, existsSync));
  } else {
    console.error("usage: recut.ts check <root> <base> <release> <kernel> | manifest <root> <base> <inputs.json> <out-root>");
    process.exit(2);
  }
}
