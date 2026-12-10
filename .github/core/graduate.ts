// New-core graduation's decisions (graduate-core.yml; README "New-core graduation"). Never runs a release's code.
//   bun .github/core/graduate.ts select <tag> [<baseline>]   the candidate and the baseline it is updated from; outputs for the
//                                                             workflow (GITHUB_OUTPUT)
//   bun .github/core/graduate.ts result <dir> <tag> <baseline>   the checks two test jobs wrote, as the one result.json promote.ts takes
//   bun .github/core/graduate.ts rebuild                  the weekly security rebuild: the stable newest's kernel and legacy sha, or `skip`
//   bun .github/core/graduate.ts reject <tag> <run url>   mark a candidate whose checks said no (`graduation: failed <run>`)
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANNEL, CORE_NAME, compareCore, manifestPath } from "./names.ts";
import { type Channel, parseChannel, plan, unreachable } from "./promote.ts";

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

/** The oldest host the channel serves once `m` is promoted (the lowest release a listed one needs, or the channel's newest when none
 * needs an earlier one) and the releases it takes, in order, to arrive at `m`: stop selection, as the updater applies it. A candidate
 * it equals gives no route; the first graduation (an empty channel) has no older host than its baseline. */
export function oldestStart(c: Channel, m: Manifest, minFrom: Record<string, string | null>): { oldest: string; route: string[] } | null {
  if (!c.newest) return null;
  const { starts, route } = plan(c, m, minFrom);
  const oldest = starts.find((r) => compareCore(r, m.release) < 0);
  return oldest ? { oldest, route: route(oldest) } : null;
}

type Check = { ok: boolean | null; note: string };
/** The verdict over every check the test jobs wrote: passed only when each one ran and said yes and every expected one is there. */
export function verdict(tag: string, baseline: string, checks: Record<string, Check>, expected: string[]): { release: string; baseline: string; passed: boolean; failures: string[]; checks: Record<string, Check> } {
  const failures = expected.filter((n) => !checks[n]).map((n) => `${n}: missing`);
  for (const [n, c] of Object.entries(checks)) if (c.ok !== true) failures.push(`${n}: ${c.note}`);
  return { release: tag, baseline, passed: failures.length === 0, failures, checks };
}
// The checks a pass needs: the candidate installed fresh, its first run, health, a chat reply and its release proof; the baseline
// installed and healthy, the update, the candidate healthy after it, a chat reply and the release proof on it.
export const EXPECTED = ["fresh_installed", "fresh_first_run", "fresh_healthy", "fresh_chat_first", "fresh_box_proof", "upgrade_installed", "upgrade_first_run", "baseline_healthy", "upgraded", "upgrade_healthy", "upgrade_chat_after", "upgrade_box_proof"];
// The oldest supported start (its own phase when the channel has one older than the baseline): installed and seeded with data, taken
// to the candidate stop by stop with the updater killed at `migrated` on each, and the data and a chat still there.
export const EXPECTED_OLDEST = ["oldest_installed", "oldest_first_run", "oldest_healthy", "oldest_seeded", "oldest_updated", "oldest_updated_healthy", "oldest_data", "oldest_chat_after"];

// The baseline's own checks (its install, first run and health before the move): a failure there is the baseline's or the
// runner's, never the candidate's.
const BASELINE_CHECKS = new Set(["upgrade_installed", "upgrade_first_run", "baseline_healthy", "oldest_installed", "oldest_first_run", "oldest_healthy", "oldest_seeded"]);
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
    // A tag the channel already has, or is past, needs nothing (the dispatch after a release cut may run again): no jobs follow.
    if (channel.newest && compareCore(a, channel.newest) <= 0) {
      console.log(`${a} is not newer than the channel's newest, ${channel.newest}: nothing to graduate`);
      out("tag", "");
      process.exit(0);
    }
    const minFrom = Object.fromEntries([...new Set([...(channel.newest ? [channel.newest] : []), ...channel.stops, ...(m.min_from ? [m.min_from] : [])])].map((r) => [r, (JSON.parse(readFileSync(manifestPath(r), "utf8")) as Manifest).min_from]));
    const baseline = baselineOf(channel, m, minFrom, b || undefined);
    const old = oldestStart(channel, m, minFrom);
    out("tag", a);
    out("baseline", baseline);
    // The oldest supported start and its stops; the same release as the baseline still runs (data, kill, a second route).
    out("oldest", old?.oldest ?? baseline);
    out("route", (old?.route ?? [a]).join(" "));
  } else if (cmd === "result" && a && b && c) {
    const r = verdict(b, c, readChecks(a), [...EXPECTED, ...EXPECTED_OLDEST]);
    // promote.ts reads `release`, `baseline` and `passed: true`; the rest is the record.
    writeFileSync("result.json", `${JSON.stringify(r, null, 2)}\n`);
    console.log(JSON.stringify(r, null, 2));
    out("passed", String(r.passed));
    out("judged_failed", String(judgedFailed(r.checks)));
  } else if (cmd === "rebuild") {
    // The same product code, rebuilt on this week's distro security upgrades, cut as a new release and graduated like any other. Not
    // while a newer cut waits (its name would be older than the rebuild's, and the channel only moves forward).
    const c = parseChannel(readFileSync(CHANNEL, "utf8"));
    if (!c.newest) { out("skip", "nothing is promoted yet"); process.exit(0); }
    // A cut waiting to graduate holds the rebuild off; one graduation judged failed does not.
    for (const r of readdirSync("core/releases").map((f) => f.replace(/\.json$/, "")).filter((r) => CORE_NAME.test(r) && compareCore(r, c.newest!) > 0)) {
      const rel = (await call(`releases/tags/${encodeURIComponent(r)}`).catch(() => null)) as Rel | null;
      if (!rel || !REJECTED.test(rel.body ?? "")) { out("skip", `${r} is cut and not promoted yet`); process.exit(0); }
    }
    const m = JSON.parse(readFileSync(manifestPath(c.newest), "utf8")) as { kernel: string; legacy?: string };
    // The rebuild only helps a kernel whose image build reads the refresh argument.
    const df = await fetch(`https://raw.githubusercontent.com/Aiden-HQ/AidenHQ/${m.kernel}/core/Dockerfile`, { signal: AbortSignal.timeout(30_000) });
    if (!df.ok) throw new Error(`the product's core/Dockerfile at ${m.kernel}: ${df.status}`);
    if (!/^ARG SECURITY_REFRESH\b/m.test(await df.text())) { out("skip", `${c.newest}'s kernel does not read SECURITY_REFRESH yet (a rebuild would change nothing)`); process.exit(0); }
    out("skip", "");
    out("kernel", m.kernel);
    out("legacy", m.legacy ?? "");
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
