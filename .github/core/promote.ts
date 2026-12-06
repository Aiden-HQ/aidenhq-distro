// Promote a graduated `core-*` pre-release (README "New-core releases"): not a pre-release any more, and never GitHub's
// "latest": get.aidenhq.ai and every legacy updater read `releases/latest`, and a core tag there would hand them a release they
// cannot install. After the call it re-reads latest and asserts a legacy name; if latest moved anyway it repairs it and fails.
//   bun .github/core/promote.ts <tag> <result.json>     (GITHUB_TOKEN, GITHUB_REPOSITORY)
//   bun .github/core/promote.ts assert-latest            latest is still a legacy name (release-core.yml's publish step)
import { readFileSync } from "node:fs";
import { CORE_NAME } from "./names.ts";
// The legacy rule and order, imported (not copied) so they cannot drift from what the legacy tools use.
import { NAME as LEGACY_NAME, compare } from "../release/nightly.mjs";

type Rel = { id: number; tag_name: string; draft: boolean; prerelease: boolean };
export interface Api {
  release(tag: string): Promise<Rel>;
  patch(id: number, body: Record<string, unknown>): Promise<void>;
  latest(): Promise<Rel | null>;
  /** One page (1-based) of the repository's releases, newest first; empty past the end. */
  releases(page: number): Promise<Rel[]>;
  issue(title: string, body: string): Promise<void>;
}
/** What a graduation run reports: the release it tested and an explicit verdict. graduate-core (phase 7 Task 9) writes it. */
export type Result = { release: string; passed: true };

export const legacyLatest = (r: Rel | null): boolean => !!r && LEGACY_NAME.test(r.tag_name);

export async function promote(tag: string, result: Result, api: Api): Promise<void> {
  if (!CORE_NAME.test(tag)) throw new Error(`${tag} is not a core release`);
  if (result?.release !== tag) throw new Error(`the result names ${String(result?.release)}, not ${tag}: refused`);
  if (result.passed !== true) throw new Error(`the result for ${tag} is not a passing graduation verdict: refused`);
  const rel = await api.release(tag);
  if (rel.draft || rel.tag_name !== tag) throw new Error(`${tag} is not a published release`);
  await api.patch(rel.id, { prerelease: false, make_latest: "false" });
  const now = await api.latest();
  if (legacyLatest(now)) return;
  // GitHub moved latest to a core release (or none is left): put it back on the newest graduated legacy release. Every step of
  // the repair may fail; the issue is filed regardless and the promotion still fails.
  const was = now?.tag_name ?? "(none)";
  let fixed: string | null = null, why = "";
  try {
    let legacy: Rel | undefined;
    for (let page = 1; ; page++) {
      const rows = await api.releases(page);
      for (const r of rows) if (!r.draft && !r.prerelease && LEGACY_NAME.test(r.tag_name) && (!legacy || compare(r.tag_name, legacy.tag_name) > 0)) legacy = r;
      if (rows.length < 100) break;
    }
    if (!legacy) why = "no graduated legacy release was found";
    else {
      await api.patch(legacy.id, { make_latest: "true" });
      if (legacyLatest(await api.latest())) fixed = legacy.tag_name;
      else why = "latest was still not a legacy release after the reset";
    }
  } catch (e) { why = e instanceof Error ? e.message : String(e); }
  const text = `Promoting ${tag} left GitHub's latest at ${was}, which legacy installers and get.aidenhq.ai would serve. ${fixed ? `It was reset to ${fixed}.` : `It could not be reset (${why}): set latest to the newest graduated legacy release by hand.`}`;
  try { await api.issue(`Promoting ${tag} moved latest to ${was}`, text); } catch { /* the thrown error below is the loud part */ }
  throw new Error(`latest moved to ${was} after promoting ${tag}; ${fixed ? `reset to ${fixed}` : "reset failed"}`);
}

/** Publish-time check: after a pre-release is published, latest must still be a legacy name. */
export async function assertLatestLegacy(api: Pick<Api, "latest">): Promise<string> {
  const l = await api.latest();
  if (!legacyLatest(l)) throw new Error(`GitHub's latest is ${l?.tag_name ?? "(none)"}, not a legacy release`);
  return l!.tag_name;
}

function ghApi(repo: string, token: string): Api {
  const call = async (path: string, init: RequestInit = {}, allow404 = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "aidenhq-promote-core", ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) });
    if (allow404 && r.status === 404) return null;
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.status === 204 ? null : r.json();
  };
  return {
    release: (tag) => call(`releases/tags/${encodeURIComponent(tag)}`),
    patch: async (id, body) => { await call(`releases/${id}`, { method: "PATCH", body: JSON.stringify(body) }); },
    latest: () => call("releases/latest", {}, true),
    releases: async (page) => (await call(`releases?per_page=100&page=${page}`)) as Rel[],
    issue: async (title, body) => { await call("issues", { method: "POST", body: JSON.stringify({ title, body }) }); },
  };
}

if (import.meta.main) {
  const [tag, file] = process.argv.slice(2);
  if (tag === "assert-latest") {
    console.log(`latest is still ${await assertLatestLegacy(ghApi(process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro", process.env.GITHUB_TOKEN ?? ""))}`);
    process.exit(0);
  }
  if (!tag || !file) { console.error("usage: promote.ts <tag> <result.json>"); process.exit(2); }
  const api = ghApi(process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro", process.env.GITHUB_TOKEN ?? "");
  await promote(tag, JSON.parse(readFileSync(file, "utf8")), api);
  console.log(`${tag} promoted; latest is still ${await assertLatestLegacy(api)}`);
}
