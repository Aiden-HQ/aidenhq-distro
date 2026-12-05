// Content keys for release images (release.yml's plan job; README "Nightly releases").
//   node .github/release/image-key.mjs <kernel dir> [<product sha>] < chains.json > chains-with-keys.json
// chains.json is the lister's output: chains of { name, context, contexts?, dockerfile?, base? } in build order (a computer image builds FROM
// its parent). Each entry gets a `key`, which names the registry tag `k-<key>` (the multi-arch image) and
// `k-<key>-<arch>` (one platform). The same key means the same build inputs, so a registry hit is the image a build
// would produce and the build is skipped. The key covers:
//   KEY_VERSION   bump it to force a full rebuild (a changed build recipe in release.yml, a changed flag)
//   week          the ISO week of the run: a build pulls unpinned base images and apt packages, so a week-old image
//                 is rebuilt once a week and picks up their security updates
//   context       every file under the build context (path, executable bit, content; symlinks by target), Dockerfile
//                 included, minus .git and node_modules (the tarball the images job builds from has neither).
//                 .dockerignore isn't applied: hashing an ignored file only costs a spurious rebuild, never a stale image
//   dockerfile    the Dockerfile's path in the context, when it isn't the root's (a whole-checkout context)
//   contexts      an image's extra named build contexts (`contexts`: name -> path), hashed the same way, by name
//   product sha   for an image whose Dockerfile declares ARG AIDENHQ_PRODUCT_SHA (the hosted kernel), when one is given
//   parent key    the key of the image it builds FROM (the only build arg is BASE, the parent's digest). The parent is earlier in the chain, or
//                 the last chain a `shared` base (built first, on its own: release.yml's bases job); the entry carries it as `base_key`
// The key is computed once, in plan, so every build leg and the manifest job use the same one.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const KEY_VERSION = 1;

export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of this week names its year
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function contextHash(dir) {
  const h = createHash("sha256");
  const walk = (rel) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      const full = join(dir, p);
      if (e.isDirectory()) walk(p);
      else if (e.isSymbolicLink()) h.update(`L ${JSON.stringify(p)} ${JSON.stringify(readlinkSync(full))}\n`);
      else if (e.isFile()) {
        const body = readFileSync(full);
        h.update(`F ${JSON.stringify(p)} ${lstatSync(full).mode & 0o111 ? "x" : "-"} ${body.length} `).update(body).update("\n");
      }
    }
  };
  walk("");
  return h.digest("hex");
}

// The product commit goes to an image whose Dockerfile declares `ARG AIDENHQ_PRODUCT_SHA` (the hosted kernel bakes it in as its
// instance pin): it is an `args` entry the images job passes to the build, and part of the key (an identical tree at another
// commit is another image).
const wantsSha = (kernelDir, img) => /^[ \t]*[Aa][Rr][Gg][ \t]+AIDENHQ_PRODUCT_SHA\b/m.test(readFileSync(join(kernelDir, img.context, img.dockerfile ?? "Dockerfile"), "utf8"));

export function withKeys(chains, kernelDir, now = new Date(), productSha = "") {
  const week = isoWeek(now);
  // The workflow's phases: a chain whose first image is flagged `shared` builds in the bases job (its chains concurrently), every other chain after them.
  const shared = new Set(chains.filter((c) => c[0]?.shared === true).flatMap((c) => c.map((i) => i.name)));
  const keys = {}; // by image name, across chains: a shared base's chain comes first and the chains that name it as `base` read its key
  return chains.map((chain) => {
    return chain.map((img) => {
      const parent = img.base ? keys[img.base] : null;
      // A parent in another chain must be a shared one (built first, on its own): no other order between chains is guaranteed.
      if (img.base && !chain.some((c) => c.name === img.base) && (!shared.has(img.base) || shared.has(img.name))) throw new Error(`${img.name} builds FROM ${img.base}, in another chain: only a chain after the shared ones may name a shared chain's image`);
      if (img.base && !parent) throw new Error(`${img.name} builds FROM ${img.base}, which isn't earlier in its chain or an earlier chain`);
      const args = productSha && wantsSha(kernelDir, img) ? { AIDENHQ_PRODUCT_SHA: productSha } : null;
      const key = createHash("sha256")
        .update(JSON.stringify([KEY_VERSION, week, contextHash(join(kernelDir, img.context)), parent, ...(img.dockerfile ? [{ dockerfile: img.dockerfile }] : []), ...(args ? [args] : []), ...(img.contexts ? [Object.entries(img.contexts).sort(([x], [y]) => (x < y ? -1 : 1)).map(([n, d]) => [n, contextHash(join(kernelDir, d))])] : [])]))
        .digest("hex")
        .slice(0, 32);
      keys[img.name] = key;
      return { ...img, ...(args ? { args } : {}), ...(parent ? { base_key: parent } : {}), epoch: KEY_VERSION, key };
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chains = JSON.parse(readFileSync(0, "utf8"));
  console.log(JSON.stringify(withKeys(chains, process.argv[2], new Date(), process.argv[3])));
}
