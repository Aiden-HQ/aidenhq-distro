// New-core graduation's decisions (graduate-core.yml; README "New-core graduation"). Never runs a release's code.
//   bun .github/core/graduate.ts select <tag> [<baseline>]   the candidate and the baseline it is updated from; outputs for the
//                                                             workflow (GITHUB_OUTPUT)
//   bun .github/core/graduate.ts result <dir> <tag> <baseline>   the checks two test jobs wrote, as the one result.json promote.ts takes
//   bun .github/core/graduate.ts reject <tag> <run url>   mark a candidate whose checks said no (`graduation: failed <run>`)
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANNEL, CORE_NAME, compareCore, manifestPath } from "./names.ts";
import { type Channel, parseChannel, unreachable } from "./promote.ts";

export type Rel = { id: number; tag_name: string; draft: boolean; prerelease: boolean; body?: string | null };
export type Manifest = { release: string; min_from: string | null; upgrade?: string; checkpoint?: true };
export const REJECTED = /^graduation: failed /m;

/** What the candidate is updated from: the channel's newest, which every install that can take the candidate has reached. The
 * first graduation (an empty channel) names its baseline: a cut core release before the candidate that its `min_from` allows. */
export function baselineOf(c: Channel, m: Manifest, minFrom: Record<string, string | null>, given?: string): string {
  const why = unreachable(c, m, minFrom);
  if (why) throw new Error(why);
  if (c.newest) {
    if (given && given !== c.newest) throw new Error(`the baseline is the channel's newest, ${c.newest}, not ${given}`);
    return c.newest;
  }
  if (!given) throw new Error(`nothing is promoted yet: name the baseline ${m.release} is updated from`);
  if (!CORE_NAME.test(given) || compareCore(given, m.release) >= 0 || (m.min_from && compareCore(given, m.min_from) < 0)) throw new Error(`${given} is not a core release before ${m.release} that its min_from (${m.min_from ?? "none"}) allows`);
  return given;
}

type Check = { ok: boolean | null; note: string };
/** The verdict over every check the test jobs wrote: passed only when each one ran and said yes and every expected one is there. */
export function verdict(tag: string, baseline: string, checks: Record<string, Check>, expected: string[]): { release: string; baseline: string; passed: boolean; failures: string[]; checks: Record<string, Check> } {
  const failures = expected.filter((n) => !checks[n]).map((n) => `${n}: missing`);
  for (const [n, c] of Object.entries(checks)) if (c.ok !== true) failures.push(`${n}: ${c.note}`);
  return { release: tag, baseline, passed: failures.length === 0, failures, checks };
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
  return async (path: string, init: RequestInit = {}) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "aidenhq-graduate-core", ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
}

const out = (k: string, v: string) => {
  console.log(`${k}=${v}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
};

if (import.meta.main) {
  const [cmd, a, b, c] = process.argv.slice(2);
  const call = api(process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro", process.env.GITHUB_TOKEN ?? "");
  if (cmd === "select" && a) {
    // Never picked by itself: a person names the release, so a rehearsal or a stray cut is never graduated.
    if (!CORE_NAME.test(a)) throw new Error(`${a} is not a core release`);
    const rel = (await call(`releases/tags/${encodeURIComponent(a)}`)) as Rel;
    if (rel.draft) throw new Error(`${a} is not a published release`);
    if (REJECTED.test(rel.body ?? "")) throw new Error(`${a} is marked \`graduation: failed\`: delete that line from its notes to try it again`);
    const m = JSON.parse(readFileSync(manifestPath(a), "utf8")) as Manifest;
    if (m.upgrade === "manual") throw new Error(`${a} says upgrade: manual; graduate-core tests the updater's own move only: graduate it by hand after its installer rerun is tested`);
    const channel = parseChannel(readFileSync(CHANNEL, "utf8"));
    const minFrom = Object.fromEntries([...new Set([...(channel.newest ? [channel.newest] : []), ...channel.stops, ...(m.min_from ? [m.min_from] : [])])].map((r) => [r, (JSON.parse(readFileSync(manifestPath(r), "utf8")) as Manifest).min_from]));
    const baseline = baselineOf(channel, m, minFrom, b || undefined);
    out("tag", a);
    out("baseline", baseline);
  } else if (cmd === "result" && a && b && c) {
    const r = verdict(b, c, readChecks(a), EXPECTED);
    // promote.ts reads `release`, `baseline` and `passed: true`; the rest is the record.
    writeFileSync("result.json", `${JSON.stringify(r, null, 2)}\n`);
    console.log(JSON.stringify(r, null, 2));
    out("passed", String(r.passed));
    out("judged_failed", String(judgedFailed(r.checks)));
  } else if (cmd === "reject" && a && b) {
    const rel = (await call(`releases/tags/${encodeURIComponent(a)}`)) as Rel;
    if (REJECTED.test(rel.body ?? "")) { console.log(`${a}: already marked`); process.exit(0); }
    await call(`releases/${rel.id}`, { method: "PATCH", body: JSON.stringify({ body: `${rel.body ?? ""}\n\ngraduation: failed ${b}`, make_latest: "false" }) });
    console.log(`${a} marked rejected`);
  } else {
    console.error("usage: graduate.ts select <tag> [<baseline>] | result <dir> <tag> <baseline> | reject <tag> <run url>");
    process.exit(2);
  }
}
