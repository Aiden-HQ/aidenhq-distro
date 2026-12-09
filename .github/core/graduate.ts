// New-core graduation's decisions (graduate-core.yml; README "New-core graduation"). Never runs a release's code.
//   bun .github/core/graduate.ts select [<tag>]     the candidate (the given tag, else the newest pending core pre-release) and the
//                                                    baseline it is updated from; outputs for the workflow (GITHUB_OUTPUT)
//   bun .github/core/graduate.ts result <dir> <tag> the checks two test jobs wrote, as the one result.json promote.ts takes
//   bun .github/core/graduate.ts reject <tag> <run url>   mark a candidate whose checks said no (`graduation: failed <run>`)
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_NAME, compareCore } from "./names.ts";

export type Rel = { id: number; tag_name: string; draft: boolean; prerelease: boolean; body?: string | null };
export type Manifest = { release: string; min_from?: string | null; upgrade?: string };
export const REJECTED = /^graduation: failed /m;

/** The newest pending candidate: a published core pre-release newer than every graduated core release, not rejected. */
export function candidateOf(rels: Rel[]): string | null {
  const core = rels.filter((r) => !r.draft && CORE_NAME.test(r.tag_name));
  const graduated = core.filter((r) => !r.prerelease).map((r) => r.tag_name).sort(compareCore).at(-1);
  const pending = core.filter((r) => r.prerelease && !REJECTED.test(r.body ?? "") && (!graduated || compareCore(r.tag_name, graduated) > 0));
  return pending.map((r) => r.tag_name).sort(compareCore).at(-1) ?? null;
}

/** What the candidate is updated from: the newest graduated core release before it that its `min_from` allows. Before any core
 * release has graduated (the first graduation), the newest published, not rejected, core release before it that `min_from` allows.
 * Null: nothing to update from, including when graduated releases exist but none can reach the candidate directly (its users
 * could not update to it: never promoted on a pre-release path instead). */
export function baselineOf(rels: Rel[], tag: string, m: Manifest): { baseline: string; first_cut: boolean } | null {
  const floor = m.min_from ?? null;
  const core = rels.filter((r) => !r.draft && CORE_NAME.test(r.tag_name) && compareCore(r.tag_name, tag) < 0);
  const ok = (r: Rel) => !floor || compareCore(r.tag_name, floor) >= 0;
  const newest = (rs: Rel[]) => rs.map((r) => r.tag_name).sort(compareCore).at(-1);
  const graduated = core.filter((r) => !r.prerelease);
  if (graduated.length) {
    const g = newest(graduated.filter(ok));
    return g ? { baseline: g, first_cut: false } : null;
  }
  const p = newest(core.filter((r) => ok(r) && !REJECTED.test(r.body ?? "")));
  return p ? { baseline: p, first_cut: true } : null;
}

type Check = { ok: boolean | null; note: string };
/** The verdict over every check the test jobs wrote: passed only when each one ran and said yes and every expected one is there. */
export function verdict(tag: string, checks: Record<string, Check>, expected: string[]): { release: string; passed: boolean; failures: string[]; checks: Record<string, Check> } {
  const failures = expected.filter((n) => !checks[n]).map((n) => `${n}: missing`);
  for (const [n, c] of Object.entries(checks)) if (c.ok !== true) failures.push(`${n}: ${c.note}`);
  return { release: tag, passed: failures.length === 0, failures, checks };
}
// The checks a pass needs: the candidate installed fresh, its first run, health and a chat reply; the baseline installed and
// healthy, the update, the candidate healthy after it and a chat reply on it.
export const EXPECTED = ["fresh_installed", "fresh_first_run", "fresh_healthy", "fresh_chat_first", "upgrade_installed", "upgrade_first_run", "baseline_healthy", "upgraded", "upgrade_healthy", "upgrade_chat_after"];

// The baseline's own checks (its install, first run and health before the move): a failure there is the baseline's or the
// runner's, never the candidate's.
const BASELINE_CHECKS = new Set(["upgrade_installed", "upgrade_first_run", "baseline_healthy"]);
/** Only a candidate check that ran and said no rejects it; a missing or unjudged one, or the baseline's, is retried. */
export const judgedFailed = (checks: Record<string, Check>): boolean => Object.entries(checks).some(([n, c]) => c.ok === false && !BASELINE_CHECKS.has(n));

function readChecks(dir: string): Record<string, Check> {
  const out: Record<string, Check> = {};
  // Each test job's artifact is its own folder (graduate-fresh, graduate-upgrade), each with checks/<name>.json.
  for (const job of existsSync(dir) ? readdirSync(dir) : []) {
    const d = join(dir, job, "checks");
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (/^[a-z][a-z0-9_]{0,60}\.json$/.test(f)) {
      const c = JSON.parse(readFileSync(join(d, f), "utf8")) as Check;
      out[f.slice(0, -5)] = { ok: c.ok === true ? true : c.ok === false ? false : null, note: String(c.note ?? "").slice(0, 280) };
    }
  }
  return out;
}

function api(repo: string, token: string) {
  const call = async (path: string, init: RequestInit = {}) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "aidenhq-graduate-core", ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  return {
    call,
    async releases(): Promise<Rel[]> {
      const all: Rel[] = [];
      for (let page = 1; ; page++) {
        const rows = (await call(`releases?per_page=100&page=${page}`)) as Rel[];
        all.push(...rows);
        if (rows.length < 100) return all;
      }
    },
  };
}

const out = (k: string, v: string) => {
  console.log(`${k}=${v}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
};

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  const gh = api(process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro", process.env.GITHUB_TOKEN ?? "");
  if (cmd === "select") {
    const rels = await gh.releases();
    const tag = a || candidateOf(rels);
    if (!tag) { out("found", "false"); console.log("no pending core release"); process.exit(0); }
    if (!CORE_NAME.test(tag)) throw new Error(`${tag} is not a core release`);
    const rel = rels.find((r) => r.tag_name === tag);
    if (!rel || rel.draft) throw new Error(`${tag} is not a published release`);
    const m = (await (await fetch(`https://github.com/${process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro"}/releases/download/${tag}/${tag}.json`, { signal: AbortSignal.timeout(30_000) })).json()) as Manifest;
    if (m.release !== tag) throw new Error(`${tag}.json names ${m.release}`);
    const base = baselineOf(rels, tag, m);
    if (!base) throw new Error(`no core release before ${tag} that its min_from (${m.min_from ?? "none"}) allows: nothing to update from`);
    if (m.upgrade === "manual") throw new Error(`${tag} says upgrade: manual; graduate-core tests the updater's own move only: graduate it by hand after its installer rerun is tested`);
    out("found", "true");
    out("tag", tag);
    out("baseline", base.baseline);
    out("first_cut", String(base.first_cut));
    out("graduated_already", String(!rel.prerelease));
  } else if (cmd === "result" && a && b) {
    const r = verdict(b, readChecks(a), EXPECTED);
    // promote.ts reads `release` and `passed: true`; the rest is the record.
    writeFileSync("result.json", `${JSON.stringify(r, null, 2)}\n`);
    console.log(JSON.stringify(r, null, 2));
    out("passed", String(r.passed));
    out("judged_failed", String(judgedFailed(r.checks)));
  } else if (cmd === "reject" && a && b) {
    const rel = (await gh.call(`releases/tags/${encodeURIComponent(a)}`)) as Rel;
    if (!rel.prerelease || REJECTED.test(rel.body ?? "")) { console.log(`${a}: nothing to mark`); process.exit(0); }
    await gh.call(`releases/${rel.id}`, { method: "PATCH", body: JSON.stringify({ body: `${rel.body ?? ""}\n\ngraduation: failed ${b}`, make_latest: "false" }) });
    console.log(`${a} marked rejected`);
  } else {
    console.error("usage: graduate.ts select [<tag>] | result <dir> <tag> | reject <tag> <run url>");
    process.exit(2);
  }
}
