// The daily new-core cut's decision (core-nightly.yml; README "The daily cut"). Never runs a release's code.
//   bun .github/core/nightly.ts decide   outputs for the workflow (GITHUB_OUTPUT): `skip` (the reason, empty to cut), `kernel`, and
//                                        the release notes in ./core-nightly-notes.txt (one per line)
// The cut is the one a person starts by hand: release-core.yml dispatched with kernel = product main's head, once `ci-required` is green
// on it. Env: GITHUB_TOKEN, GITHUB_REPOSITORY (the distro).
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { CORE_MANIFEST_DIR, CORE_NAME, compareCore } from "./names.ts";
import { PRODUCT, ghGet, kernelOk } from "./cut.ts";

export type Deps = {
  /** Product main's newest commits, head first (up to 30; main is squash-only, so this is its first-parent line). */
  recent(): Promise<string[]>;
  /** Every core release's `release` and `kernel`, from the manifests on main (a failed cut's file stays there too). */
  releases(): { release: string; kernel: string }[];
  /** release-core runs that are queued, pending, waiting or in progress: a manual cut or a tag run counts. */
  busy(): Promise<number>;
  /** Throws unless `ci-required` completed green on `sha`, which is on product main. */
  green(sha: string): Promise<void>;
  /** The product's commit subjects after `base` up to `sha`, oldest first. */
  subjects(base: string, sha: string): Promise<string[]>;
};

/** release-core runs that are queued, pending, waiting or in progress, counted from the runs returned: a status query's `total_count` can
 * be stale with no run behind it. Asked by status, so a re-run of an old run is found too. */
export async function unfinished(get: (path: string) => Promise<any>, repo: string): Promise<number> {
  let n = 0;
  for (const s of ["queued", "pending", "waiting", "in_progress"]) {
    const { workflow_runs } = await get(`repos/${repo}/actions/workflows/release-core.yml/runs?status=${s}&per_page=100`);
    n += (workflow_runs as { status: string }[]).filter((r) => r.status !== "completed").length;
  }
  return n;
}

/** Cut the newest commit of product main whose `ci-required` is green (the head is often still in CI), walking back past commits
 * whose check failed or is pending, and stopping at the first one already cut: nothing newer is ready. Never the same kernel twice
 * (an image digest is clobbered by a second build of it). */
export async function decide(d: Deps): Promise<{ skip: string; kernel?: string; notes?: string[] }> {
  const all = d.releases().sort((a, b) => compareCore(a.release, b.release));
  if ((await d.busy()) > 0) return { skip: "a release-core run is queued or in progress" };
  const waiting: string[] = [];
  for (const sha of await d.recent()) {
    const cut = all.find((r) => r.kernel === sha);
    if (cut) return { skip: `nothing new and green on product main: ${sha.slice(0, 12)} is already cut as ${cut.release}${waiting.length ? ` (${waiting.length} newer commit(s) not green)` : ""}` };
    try { await d.green(sha); } catch (e) {
      // Only a check that was read and is not green is walked past; a failed lookup stops the run (the cut would not be the newest green).
      if (!/ is not green/.test((e as Error).message)) throw e;
      waiting.push((e as Error).message.replace(/\s+/g, " "));
      continue;
    }
    const prev = all.at(-1);
    return { skip: "", kernel: sha, notes: noteLines(prev ? await d.subjects(prev.kernel, sha) : []) };
  }
  return { skip: `no ci-required green commit among the newest ${waiting.length} on product main and none already cut${waiting[0] ? `: ${waiting[0]}` : ""}` };
}

/** One note per merged change: the commit subject without its `(#123)` suffix, merge commits left out, the newest 30. */
export const noteLines = (subjects: string[]): string[] =>
  subjects.filter((s) => !/^Merge /.test(s)).map((s) => s.replace(/\s*\(#\d+\)\s*$/, "").trim()).filter(Boolean).slice(-30);

if (import.meta.main) {
  const repo = process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro";
  const out = (k: string, v: string) => { console.log(`${k}=${v}`); if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
  if (process.argv[2] !== "decide") { console.error("usage: nightly.ts decide"); process.exit(2); }
  const r = await decide({
    recent: async () => ((await ghGet(`repos/${PRODUCT}/commits?sha=main&per_page=30`)) as { sha: string }[]).map((c) => c.sha),
    releases: () => readdirSync(CORE_MANIFEST_DIR).map((f) => f.replace(/\.json$/, "")).filter((n) => CORE_NAME.test(n))
      .map((n) => ({ release: n, kernel: (JSON.parse(readFileSync(`${CORE_MANIFEST_DIR}/${n}.json`, "utf8")) as { kernel: string }).kernel })),
    busy: () => unfinished(ghGet, repo),
    green: (sha) => kernelOk(ghGet, sha),
    subjects: async (base, sha) => ((await ghGet(`repos/${PRODUCT}/compare/${base}...${sha}`)).commits as { commit: { message: string } }[]).map((c) => c.commit.message.split("\n")[0]!),
  });
  out("skip", r.skip);
  if (!r.skip) {
    out("kernel", r.kernel!);
    writeFileSync("core-nightly-notes.txt", (r.notes ?? []).join("\n"));
  }
}
