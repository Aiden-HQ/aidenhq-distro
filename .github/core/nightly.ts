// The daily new-core cut's decision (core-nightly.yml; README "New-core releases"). Never runs a release's code.
//   bun .github/core/nightly.ts decide   outputs for the workflow (GITHUB_OUTPUT): `skip` (the reason, empty to cut), `kernel`, and
//                                        the release notes in ./core-nightly-notes.txt (one per line)
// The cut is the one a person starts by hand: release-core.yml dispatched with kernel = product main's head, once `ci-required` is green
// on it. Env: GITHUB_TOKEN, GITHUB_REPOSITORY (the distro).
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { CORE_MANIFEST_DIR, CORE_NAME, compareCore } from "./names.ts";
import { PRODUCT, ghGet, kernelOk } from "./cut.ts";

export type Deps = {
  head(): Promise<string>;
  /** Every core release's `release` and `kernel`, from the manifests on main (a failed cut's file stays there too). */
  releases(): { release: string; kernel: string }[];
  /** release-core runs that are queued, waiting or in progress: a manual cut or a tag run counts. */
  busy(): Promise<number>;
  /** Throws unless `ci-required` completed green on `sha`, which is on product main. */
  green(sha: string): Promise<void>;
  /** The product's commit subjects after `base` up to `sha`, oldest first. */
  subjects(base: string, sha: string): Promise<string[]>;
};

/** Cut product main's head, or say why not. Never the same kernel twice (an image digest is clobbered by a second build of it). */
export async function decide(d: Deps): Promise<{ skip: string; kernel?: string; notes?: string[] }> {
  const head = await d.head();
  const all = d.releases().sort((a, b) => compareCore(a.release, b.release));
  const same = all.find((r) => r.kernel === head);
  if (same) return { skip: `product main is still at ${head.slice(0, 12)}, already cut as ${same.release}` };
  if ((await d.busy()) > 0) return { skip: "a release-core run is queued or in progress" };
  try { await d.green(head); } catch (e) { return { skip: (e as Error).message.replace(/\s+/g, " ") }; }
  const prev = all.at(-1);
  return { skip: "", kernel: head, notes: noteLines(prev ? await d.subjects(prev.kernel, head) : []) };
}

/** One note per merged change: the commit subject without its `(#123)` suffix, merge commits left out, the newest 30. */
export const noteLines = (subjects: string[]): string[] =>
  subjects.filter((s) => !/^Merge /.test(s)).map((s) => s.replace(/\s*\(#\d+\)\s*$/, "").trim()).filter(Boolean).slice(-30);

if (import.meta.main) {
  const repo = process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro";
  const out = (k: string, v: string) => { console.log(`${k}=${v}`); if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
  if (process.argv[2] !== "decide") { console.error("usage: nightly.ts decide"); process.exit(2); }
  const r = await decide({
    head: async () => (await ghGet(`repos/${PRODUCT}/commits/main`)).sha as string,
    releases: () => readdirSync(CORE_MANIFEST_DIR).map((f) => f.replace(/\.json$/, "")).filter((n) => CORE_NAME.test(n))
      .map((n) => ({ release: n, kernel: (JSON.parse(readFileSync(`${CORE_MANIFEST_DIR}/${n}.json`, "utf8")) as { kernel: string }).kernel })),
    busy: async () => {
      let n = 0;
      for (const s of ["queued", "waiting", "in_progress"]) n += (await ghGet(`repos/${repo}/actions/workflows/release-core.yml/runs?status=${s}&per_page=1`)).total_count as number;
      return n;
    },
    green: (sha) => kernelOk(ghGet, sha),
    subjects: async (base, sha) => ((await ghGet(`repos/${PRODUCT}/compare/${base}...${sha}`)).commits as { commit: { message: string } }[]).map((c) => c.commit.message.split("\n")[0]!),
  });
  out("skip", r.skip);
  if (!r.skip) {
    out("kernel", r.kernel!);
    writeFileSync("core-nightly-notes.txt", (r.notes ?? []).join("\n"));
  }
}
