// A plain-name "legacy repair" release: the one deliberate exception to the `v` naming in README "Nightly releases".
// A release-following install from before the bridge lists only plain release names, and its updater never re-files a
// release it failed (an image pull is remembered), so a plain repair release is the only way such an install gets another
// night. Its release file pins a legacy-line product commit (one with kernel/ and no core/). It publishes as a full
// (non-prerelease) release with make_latest: "false", so those installs take it while GitHub's latest stays the `v` release
// and the nightly keeps naming `v`; it is never dispatched to graduation. Every other plain tag once latest is a `v`
// release is still refused.
//   node .github/release/legacy-repair.mjs check <tag>              print "<allowed> <latest> <repair>" for releases/<tag>.json
//   node .github/release/legacy-repair.mjs baseline <tag>           print the newest full plain release below it, or nothing
//   node .github/release/legacy-repair.mjs dry-run <tag> <kernel>   print the decision and latest before/after; no write
import { readFileSync } from "node:fs";
import { api, compare, kernelAccepts, NAME } from "./nightly.mjs";

const DISTRO = "Aiden-HQ/aidenhq-distro", KERNEL = "Aiden-HQ/AidenHQ";
/** Plain names only: [v]Y.M.D, then .1, .2 … (nightly.mjs NAME's plain half). */
export const PLAIN = /^\d{4}\.\d{1,2}(\.\d+){0,2}$/;

/** Every published release, paged (the pre-bridge ones fall off the first page after enough cuts). */
async function allReleases(get) {
  const out = [];
  for (let page = 1; ; page++) {
    const rows = await get(`repos/${DISTRO}/releases?per_page=100&page=${page}`);
    if (!Array.isArray(rows) || !rows.length) break;
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

/** A release's kernel: its `<tag>.json` at its tag. */
async function releaseKernel(get, tag) {
  const f = await get(`repos/${DISTRO}/contents/releases/${tag}.json?ref=${tag}`, { allow404: true });
  return f ? JSON.parse(Buffer.from(f.content, "base64").toString("utf8")).kernel : "";
}

/** The full (published, non-pre-release) plain releases, newest first. */
export function fullPlain(releases) {
  return releases.filter((r) => !r.draft && !r.prerelease && PLAIN.test(r.tag_name)).sort((a, b) => compare(b.tag_name, a.tag_name));
}

/** A repair must be the newest plain release, or the stranded updater keeps picking a later one it already failed. */
export function plainTagIsNewest(tag, releases) {
  return releases.length === 0 || compare(tag, releases[0].tag_name) > 0;
}

/** `compare base...head` says head descends from base when it is "ahead" of it (or the same commit). */
export function descendsFromBridge(status) {
  return status === "ahead" || status === "identical";
}

/** A plain name sorts below every `v` name, so latest keeps naming `v`; only a deliberate repair may pass once latest is `v`. */
export function plainTagAllowed(latestTag, repair) {
  return !String(latestTag ?? "").startsWith("v") || repair === true;
}

/** The deliberate path is open only once latest is a `v` release and the plain tag's kernel is legacy-line. */
export function repairCut(latestTag, legacyLine) {
  return String(latestTag ?? "").startsWith("v") && legacyLine === true;
}

/** Whether `tag` is a valid legacy repair: it is the newest plain release, its `kernel` is a legacy-line product commit
 * (kernel/ and no core/) on the bridge line (it descends from the newest v-capable plain release), and that kernel already
 * reads `v` names. A `v` tag is never a repair. */
export async function legacyRepair(get, { tag, kernel, repo = KERNEL }, accepts = kernelAccepts) {
  if (!PLAIN.test(String(tag ?? ""))) return false;
  const [k, c] = await Promise.all([
    get(`repos/${repo}/contents/kernel?ref=${kernel}`, { allow404: true }),
    get(`repos/${repo}/contents/core?ref=${kernel}`, { allow404: true }),
  ]);
  if (!k || c || !(await accepts(get, kernel, `v${tag}`))) return false;
  const plain = fullPlain(await allReleases(get));
  if (!plainTagIsNewest(tag, plain)) return false;
  // The bridge is the newest full plain release whose updater reads v names (a prior repair is the bridge once it lands).
  for (const r of plain) {
    const bridge = await releaseKernel(get, r.tag_name);
    if (bridge && (await accepts(get, bridge, `v${r.tag_name}`))) {
      const cmp = await get(`repos/${repo}/compare/${bridge}...${kernel}`);
      return descendsFromBridge(cmp.status);
    }
  }
  return false;
}

/** What publish sets on the release: a repair is full (release-following installs take it), never latest; others stay pre-releases. */
export function publishFields(repair) {
  return { draft: false, prerelease: repair !== true, make_latest: "false" };
}

/** A repair never graduates: selection takes only pre-releases, and release.yml skips the graduation dispatch for it. */
export function graduates(repair) {
  return repair !== true;
}

/** The newest full plain release below `tag` whose kernel doesn't read `v` names: the stranded install a repair is for. */
export async function legacyBaseline(get, tag, accepts = kernelAccepts) {
  const plain = fullPlain(await allReleases(get)).filter((r) => compare(r.tag_name, tag) < 0);
  for (const r of plain) {
    const kernel = await releaseKernel(get, r.tag_name);
    if (!kernel) continue;
    if (!(await accepts(get, kernel, `v${r.tag_name}`))) return r.tag_name;
  }
  return "";
}

const releaseFile = (tag) => JSON.parse(readFileSync(`releases/${tag}.json`, "utf8"));
const latestTag = async () => (await api(`repos/${DISTRO}/releases/latest`)).tag_name;

if (import.meta.main) {
  const [cmd, tag, kernelArg] = process.argv.slice(2);
  const usage = "usage: legacy-repair.mjs check|baseline <tag> | dry-run <plain tag> <legacy-kernel-sha>";
  if (!NAME.test(String(tag ?? "")) && cmd !== "dry-run") { console.error(usage); process.exit(2); }
  if (cmd === "check") {
    const f = releaseFile(tag);
    const latest = await latestTag();
    const repair = repairCut(latest, await legacyRepair(api, { tag, kernel: f.kernel, repo: f.kernel_repo ?? KERNEL }));
    console.log(`${plainTagAllowed(latest, repair)} ${latest} ${repair}`);
  } else if (cmd === "baseline") {
    const f = releaseFile(tag);
    const latest = await latestTag();
    if (!repairCut(latest, await legacyRepair(api, { tag, kernel: f.kernel, repo: f.kernel_repo ?? KERNEL }))) {
      process.stdout.write("");
      process.exit(0);
    }
    const base = await legacyBaseline(api, tag);
    if (!base) { console.error(`::error::no full plain release below ${tag}: a legacy repair needs one to test from`); process.exit(1); }
    process.stdout.write(base);
  } else if (cmd === "dry-run") {
    if (!kernelArg) { console.error(usage); process.exit(2); }
    const before = await latestTag();
    const repair = repairCut(before, await legacyRepair(api, { tag, kernel: kernelArg, repo: KERNEL }));
    const base = repair ? await legacyBaseline(api, tag) : "";
    const after = await latestTag();
    console.log(JSON.stringify({
      tag, kernel: kernelArg, latest_before: before, repair, plain_tag_allowed: plainTagAllowed(before, repair),
      publish: publishFields(repair), graduates: graduates(repair), baseline: base,
      latest_after: after, latest_unchanged: before === after,
    }, null, 2));
  } else {
    console.error(usage);
    process.exit(2);
  }
}
