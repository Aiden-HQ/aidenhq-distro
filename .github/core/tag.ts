// The tag stage of release-core.yml: what must hold before a `core-*` pre-release is published, and the two edits the
// published copies get (the `tested` stamp, the baked installer). Offline; the CLI at the bottom is the workflow's step.
//   bun .github/core/tag.ts verify <tag> <file-at-tag.json>      tag shape + the file at the tag is the cut manifest
//   bun .github/core/tag.ts stamp <file-at-tag.json> <run-url> <asset-out.json>
//   bun .github/core/tag.ts bake <installer> <tag> <asset.json> <commit> <out>
//   bun .github/core/tag.ts platforms <index.json>               the image index has linux/amd64 and linux/arm64
//   bun .github/core/tag.ts check-asset <file-at-tag.json> <published-asset.json>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { checkpointProblem, validateManifest } from "./manifest.ts";
import { CORE_MANIFEST_DIR, CORE_NAME, SHA40, checkpointIn } from "./names.ts";

const parse = (text: string, what: string): Record<string, unknown> => {
  try { const v = JSON.parse(text); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch { /* below */ }
  throw new Error(`${what} is not a JSON object`);
};

/** The file at the tag must be the cut manifest of that tag, not yet stamped. `onMain`: the tag's commit is on distro main.
 * `floor`: the newest checkpoint in the checkout strictly before the tag; a hand-made tag after it must still declare it as `min_from`. */
export function verifyAtTag(tag: string, fileAtTag: string, onMain: boolean, floor: string | null = null): Record<string, unknown> {
  if (!CORE_NAME.test(tag)) throw new Error(`${tag} is not a core release tag`);
  if (!onMain) throw new Error(`${tag} is not on the distro's main`);
  const m = parse(fileAtTag, `core/releases/${tag}.json`);
  if (m.release !== tag) throw new Error(`core/releases/${tag}.json names release ${String(m.release)}`);
  if ("tested" in m) throw new Error(`core/releases/${tag}.json carries a tested stamp: only the tag run writes one`);
  const valid = validateManifest(m);
  const skipped = checkpointProblem(valid, floor);
  if (skipped) throw new Error(skipped);
  return m;
}

/** An image index (`docker buildx imagetools inspect --raw`) that a linux/amd64 and a linux/arm64 host can both pull. */
export function checkPlatforms(index: unknown): void {
  const ms = ((index as { manifests?: { platform?: { os?: string; architecture?: string }; annotations?: Record<string, string> }[] })?.manifests ?? [])
    .filter((m) => m.annotations?.["vnd.docker.reference.type"] !== "attestation-manifest");
  for (const arch of ["amd64", "arm64"]) if (!ms.some((m) => m.platform?.os === "linux" && m.platform.architecture === arch)) throw new Error(`no linux/${arch} entry in the image index`);
}

/** The published copy: the file at the tag plus `tested` (this tag run's URL). */
export function stamp(fileAtTag: string, runUrl: string): string {
  const m = parse(fileAtTag, "the manifest");
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/.test(runUrl)) throw new Error("tested must be a GitHub Actions run URL");
  return `${JSON.stringify({ ...m, tested: runUrl }, null, 2)}\n`;
}

/** The published asset equals the file at the tag in everything but `tested`, and carries one. Throws otherwise. */
export function checkAsset(fileAtTag: string, asset: string): void {
  const base = parse(fileAtTag, "the file at the tag"), got = parse(asset, "the asset");
  const { tested, ...rest } = got;
  if (typeof tested !== "string" || !tested) throw new Error("the asset has no tested stamp");
  if (!isDeepStrictEqual(rest, base)) throw new Error("the published asset differs from the file at the tag by more than its tested stamp");
}

/** The installer with its release, the asset's sha256 and the tag's commit baked in (legacy release.yml's bake). */
export function bake(installer: string, o: { tag: string; assetSha256: string; commit: string }): string {
  if (!CORE_NAME.test(o.tag) || !/^[0-9a-f]{64}$/.test(o.assetSha256) || !SHA40.test(o.commit)) throw new Error("bake: malformed tag, sha256 or commit");
  if (!/^DEFAULT_RELEASE=.*$/m.test(installer) || !/^RELEASE_SHA256=""$/m.test(installer) || !/^RELEASE_COMMIT=""$/m.test(installer)) throw new Error("the installer wasn't baked (its DEFAULT_RELEASE line is missing, or RELEASE_SHA256 or RELEASE_COMMIT is not blank)");
  const out = installer
    .replace(/^DEFAULT_RELEASE=.*$/m, `DEFAULT_RELEASE=${o.tag}`)
    .replace(/^RELEASE_SHA256=""$/m, `RELEASE_SHA256="${o.assetSha256}"`)
    .replace(/^RELEASE_COMMIT=""$/m, `RELEASE_COMMIT="${o.commit}"`);
  const lines = out.split("\n");
  if (!lines.includes(`DEFAULT_RELEASE=${o.tag}`) || !lines.includes(`RELEASE_SHA256="${o.assetSha256}"`) || !lines.includes(`RELEASE_COMMIT="${o.commit}"`)) throw new Error("the installer wasn't baked (its DEFAULT_RELEASE, RELEASE_SHA256 or RELEASE_COMMIT line is missing or already filled)");
  if (lines.filter(Boolean).at(-1) !== 'main "$@"') throw new Error('the installer does not end with main "$@"');
  return out;
}

if (import.meta.main) {
  const [cmd, ...a] = process.argv.slice(2);
  const read = (p: string) => readFileSync(p, "utf8");
  if (cmd === "verify" && a.length === 2) { verifyAtTag(a[0]!, read(a[1]!), process.env.TAG_ON_MAIN === "true", checkpointIn(CORE_MANIFEST_DIR, a[0]!)); console.log(`${a[0]} verifies`); }
  else if (cmd === "stamp" && a.length === 3) writeFileSync(a[2]!, stamp(read(a[0]!), a[1]!));
  else if (cmd === "platforms" && a.length === 1) { checkPlatforms(JSON.parse(read(a[0]!))); console.log("linux/amd64 and linux/arm64"); }
  else if (cmd === "check-asset" && a.length === 2) { checkAsset(read(a[0]!), read(a[1]!)); console.log("asset is the file at the tag plus its tested stamp"); }
  else if (cmd === "bake" && a.length === 5) writeFileSync(a[4]!, bake(read(a[0]!), { tag: a[1]!, assetSha256: createHash("sha256").update(readFileSync(a[2]!)).digest("hex"), commit: a[3]! }));
  else { console.error("usage: tag.ts verify|stamp|check-asset|bake …"); process.exit(2); }
}
