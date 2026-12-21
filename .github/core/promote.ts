// Promote a graduated core release (README "Releases"): it becomes the stable channel's newest (core/stable.json on main, the file
// installed core updaters read), then a full release and GitHub's "latest". No updater reads "latest": core updaters from before the
// channel take only a release whose `min_from` they have reached, which no release after the core-2026.12.10.22 stop gives them.
//   bun .github/core/promote.ts plan <tag> <result.json> <dir>   every check, then <dir>/stable.json: the channel promotion would write
//   (graduate-core signs it with sign-core.yml between the two steps; nothing is written to main)
//   bun .github/core/promote.ts <tag> <result.json> <stable.json.sigstore.json>   the bundle signed for exactly that channel is committed
//   first, then the channel, then latest flips   (GITHUB_TOKEN: the releases App's; PRODUCT_READ_TOKEN; GITHUB_REPOSITORY)
//   bun .github/core/promote.ts assert-latest [<tag>]    latest is graduated and not <tag> (release-core.yml's latest job)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANNEL, CORE_NAME, compareCore, manifestPath } from "./names.ts";
import { PRODUCT } from "./cut.ts";
import { bundlePath, signedText } from "./signed.ts";

export type Channel = { newest: string | null; stops: string[] };
/** What a graduation run reports: the release it tested, the release it updated to it from, and an explicit verdict.
 * graduate-core writes it. */
export type Result = { release: string; passed: true; baseline?: string };

/** What promotion reads of a cut manifest. */
export type Cut = { release: string; min_from: string | null; kernel: string; checkpoint?: true };
type Listed = { release: string; min_from: string | null };

/** The release a host running `run` takes from the channel's listed releases (its newest and its stops): the same rule as the
 * installed updater (product core/src/updater/wire.ts `choose` and decide.ts `chooseRelease`). A host takes every stop on its way,
 * whatever a later release's own `min_from` says, and only a release whose `min_from` it has reached. */
export function select(listed: Listed[], stops: string[], run: string): Listed | null {
  return listed
    .filter((x) => compareCore(x.release, run) > 0 && !stops.some((s) => compareCore(s, run) > 0 && compareCore(s, x.release) < 0) && (x.min_from === null || compareCore(run, x.min_from) >= 0))
    .sort((a, b) => compareCore(b.release, a.release))[0] ?? null;
}

/** The channel after promoting `m` (no checks). It is the newest. Every stop it needs joins the channel (retention keeps what the
 * channel lists, product `[R:core.release-stops]`): the release it names as `min_from`, and `m` itself when its manifest marks it a
 * checkpoint. */
function next(c: Channel, m: Pick<Cut, "release" | "min_from" | "checkpoint">): Channel {
  const stops = new Set(c.stops);
  if (m.min_from) stops.add(m.min_from);
  if (m.checkpoint) stops.add(m.release);
  return { newest: m.release, stops: [...stops].sort(compareCore) };
}

type Promo = Pick<Cut, "release" | "min_from" | "checkpoint">;

/** The hosts a promotion must keep serving and the routes they take: `starts` is every release a host could be on (a listed one,
 * or one a listed release names as `min_from`), `listed`/`gate` the channel the updater will read. The route runs over what the
 * channel already lists, plus `m`: a prerequisite only now joining the stops (kept for retention) was never graduated as a stop, so
 * no host may depend on it, except in the first promotion, which names its own. `minFrom` holds each listed release's own `min_from`
 * (its manifest) and the one `m` names: a missing entry is an error. */
export function plan(c: Channel, m: Promo, minFrom: Record<string, string | null>) {
  const mf = (r: string): string | null => { if (!(r in minFrom)) throw new Error(`the channel lists ${r} but its manifest was not read`); return minFrom[r]!; };
  const after = next(c, m);
  const before = [...(c.newest ? [c.newest] : []), ...c.stops];
  const others: Listed[] = after.stops.filter((s) => s !== m.release && (!c.newest || before.includes(s))).map((release) => ({ release, min_from: mf(release) }));
  const listed = [...others, m], gate = others.map((x) => x.release);
  const starts = [...new Set([...before, ...before.map(mf), ...listed.map((x) => x.min_from)].filter((x): x is string => !!x))].sort(compareCore);
  /** The releases a host on `from` takes, in order, until it reaches `m` (a host with nothing to take stops short of it). */
  const route = (from: string): string[] => {
    const out: string[] = [];
    for (let run = from; run !== m.release && out.length <= listed.length; ) {
      const pick = select(listed, gate, run);
      if (!pick) break;
      out.push((run = pick.release));
    }
    return out;
  };
  return { after, starts, route };
}

/** Why `m` can't be promoted onto `c` (null: it can). The channel only moves forward, and every host that could move before must
 * still arrive at `m` through the rule an updater applies. */
export function unreachable(c: Channel, m: Promo, minFrom: Record<string, string | null>): string | null {
  if (c.newest && compareCore(m.release, c.newest) <= 0) return `${m.release} is not newer than the channel's newest, ${c.newest}`;
  const { starts, route } = plan(c, m, minFrom);
  for (const start of starts) {
    const hops = route(start);
    if (hops.at(-1) !== m.release) return `a host on ${start} stops at ${hops.at(-1) ?? start} and cannot reach ${m.release} (needs ${m.min_from ?? "nothing"} first): promote the release it needs first`;
  }
  return null;
}

/** The channel after promoting `m`; throws when `unreachable`. */
export function promoted(c: Channel, m: Promo, minFrom: Record<string, string | null>): Channel {
  const why = unreachable(c, m, minFrom);
  if (why) throw new Error(why);
  return next(c, m);
}

export function parseChannel(text: string): Channel {
  const c = JSON.parse(text) as Channel;
  if ((c.newest !== null && !CORE_NAME.test(c.newest)) || !Array.isArray(c.stops) || c.stops.some((s) => !CORE_NAME.test(s))) throw new Error(`${CHANNEL} is not a channel file`);
  return c;
}
export const channelText = (c: Channel): string => `${JSON.stringify(c, null, 2)}\n`;

export interface Api {
  /** A file on main and its blob sha, or null. */
  read(path: string): Promise<{ text: string; sha: string } | null>;
  /** Write files on main in ONE commit, only if `guard.path` is still at blob `guard.sha` (null: a new file). */
  writeAll(files: { path: string; text: string }[], guard: { path: string; sha: string | null }, message: string): Promise<void>;
  latest(): Promise<{ tag_name: string } | null>;
  /** The release of `tag` becomes a full release and GitHub's latest. */
  markLatest(tag: string): Promise<void>;
  /** Product commit `to` is `from` or descends from it. */
  descends(from: string, to: string): Promise<boolean>;
}

const cutOn = async (api: Pick<Api, "read">, tag: string): Promise<Cut> => {
  const file = await api.read(manifestPath(tag));
  if (!file) throw new Error(`${tag} was never cut: main has no ${manifestPath(tag)}`);
  const m = JSON.parse(file.text) as Cut;
  if (m.release !== tag) throw new Error(`${manifestPath(tag)} names ${m.release}`);
  return m;
};

/** The `min_from` of each release the channel lists and of the one `m` needs first (a new stop), from their manifests on main: a
 * release that was never cut is refused here, before anything is written. */
export async function minFromOf(api: Pick<Api, "read">, c: Channel, m: Pick<Cut, "min_from">): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const r of new Set([...(c.newest ? [c.newest] : []), ...c.stops, ...(m.min_from ? [m.min_from] : [])])) out[r] = (await cutOn(api, r)).min_from;
  return out;
}

/** Every check promotion makes, with nothing written: the channel to write (its text is what gets signed), the blob sha it replaces,
 * and `done` when a re-run finds the channel already naming `tag` (only the latest flip is left). */
export async function proposed(tag: string, result: Result, api: Pick<Api, "read" | "descends">): Promise<{ channel: Channel; sha: string | null; done: boolean }> {
  if (!CORE_NAME.test(tag)) throw new Error(`${tag} is not a core release`);
  if (result?.release !== tag) throw new Error(`the result names ${String(result?.release)}, not ${tag}: refused`);
  if (result.passed !== true) throw new Error(`the result for ${tag} is not a passing graduation verdict: refused`);
  const m = await cutOn(api, tag);
  const now = await api.read(CHANNEL);
  const c = now ? parseChannel(now.text) : { newest: null, stops: [] };
  // A re-run after the channel was written (the latest flip failed): only the flip is left.
  if (c.newest === tag) return { channel: c, sha: now?.sha ?? null, done: true };
  const after = promoted(c, m, await minFromOf(api, c, m));
  // The update was tested from what installs run now: a promotion since then makes this verdict stale.
  if (c.newest && result.baseline !== c.newest) throw new Error(`${tag} was tested from ${result.baseline ?? "nothing"}, and the channel's newest is now ${c.newest}: graduate it again`);
  // Updaters order releases by name: an installed one must never take an older kernel for a newer name.
  if (c.newest) {
    const was = await cutOn(api, c.newest);
    if (!(await api.descends(was.kernel, m.kernel))) throw new Error(`${tag}'s kernel ${m.kernel.slice(0, 12)} does not descend from ${c.newest}'s ${was.kernel.slice(0, 12)}`);
  }
  return { channel: after, sha: now?.sha ?? null, done: false };
}

/** Promote: the channel is written only with the Sigstore bundle signed for exactly its text, both in one commit: signed updaters
 * (the bundle) and older ones, graduation and humans (the plain file) always see the same channel. */
export async function promote(tag: string, result: Result, api: Pick<Api, "read" | "writeAll" | "descends" | "markLatest">, bundle: string): Promise<Channel> {
  const { channel, sha, done } = await proposed(tag, result, api);
  if (done) { await api.markLatest(tag); return channel; }
  const text = channelText(channel);
  if (signedText(bundle, "stable.json") !== text) throw new Error(`the signed bundle is not for the channel promoting ${tag} would write (the channel moved since it was signed, or it is another file's): graduate it again`);
  await api.writeAll([{ path: bundlePath(CHANNEL), text: bundle }, { path: CHANNEL, text }], { path: CHANNEL, sha }, `chore(release): promote ${tag} to stable`);
  await api.markLatest(tag);
  return channel;
}

/** release-core's check after publishing `tag` as a pre-release: GitHub's latest is never it, and is a core release no newer than the
 * channel's newest (a promotion racing this check, or one whose latest flip failed: re-running that promotion flips it). */
export async function assertLatest(api: Pick<Api, "latest" | "read">, tag?: string): Promise<string> {
  const l = await api.latest();
  const now = await api.read(CHANNEL);
  const newest = now ? parseChannel(now.text).newest : null;
  const name = l?.tag_name ?? "";
  const ok = name !== tag && CORE_NAME.test(name) && newest !== null && compareCore(name, newest) <= 0;
  if (!ok) throw new Error(`GitHub's latest is ${name || "(none)"}: not a graduated release (the stable channel's newest is ${newest ?? "none"}); make the channel's newest latest again by re-running its promotion`);
  return name;
}

function ghApi(repo: string, token: string): Api {
  const call = async (path: string, init: RequestInit = {}, allow404 = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "aidenhq-promote-core", ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) });
    if (allow404 && r.status === 404) return null;
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  return {
    async read(path) {
      const f = await call(`contents/${path}?ref=main`, {}, true);
      return f ? { text: Buffer.from(f.content, "base64").toString("utf8"), sha: f.sha } : null;
    },
    // One commit on main's head, moved with force off: a head that moved since is refused, never overwritten.
    async writeAll(files, guard, message) {
      const head = await call("git/ref/heads/main");
      const at = await call(`contents/${guard.path}?ref=${head.object.sha}`, {}, true);
      if ((at?.sha ?? null) !== guard.sha) throw new Error(`${guard.path} moved since it was read: graduate it again`);
      const base = await call(`git/commits/${head.object.sha}`);
      const entries = [];
      for (const f of files) {
        const blob = await call("git/blobs", { method: "POST", body: JSON.stringify({ content: Buffer.from(f.text).toString("base64"), encoding: "base64" }) });
        entries.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const tree = await call("git/trees", { method: "POST", body: JSON.stringify({ base_tree: base.tree.sha, tree: entries }) });
      const commit = await call("git/commits", { method: "POST", body: JSON.stringify({ message, tree: tree.sha, parents: [head.object.sha] }) });
      await call("git/refs/heads/main", { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
    },
    latest: () => call("releases/latest", {}, true),
    async markLatest(tag) {
      const rel = await call(`releases/tags/${tag}`);
      await call(`releases/${rel.id}`, { method: "PATCH", body: JSON.stringify({ prerelease: false, make_latest: "true" }) });
    },
    async descends(from, to) {
      // The product is public: the workflow's own token reads it (the releases App's is for this repository only).
      const read = process.env.PRODUCT_READ_TOKEN;
      const r = await fetch(`https://api.github.com/repos/${PRODUCT}/compare/${from}...${to}`, { headers: { accept: "application/vnd.github+json", "user-agent": "aidenhq-promote-core", ...(read ? { authorization: `Bearer ${read}` } : {}) }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`compare ${from.slice(0, 12)}...${to.slice(0, 12)}: ${r.status}`);
      const c = (await r.json()) as { status?: string };
      return c.status === "ahead" || c.status === "identical";
    },
  };
}

if (import.meta.main) {
  const [tag, file] = process.argv.slice(2);
  const api = ghApi(process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro", process.env.GITHUB_TOKEN ?? "");
  if (tag === "assert-latest") {
    console.log(`latest is ${await assertLatest(api, file)}`);
    process.exit(0);
  }
  if (tag === "plan") {
    const [name, resultFile, dir] = [file, process.argv[4], process.argv[5]];
    if (!name || !resultFile || !dir) { console.error("usage: promote.ts plan <tag> <result.json> <dir>"); process.exit(2); }
    const p = await proposed(name, JSON.parse(readFileSync(resultFile, "utf8")), api);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "stable.json"), channelText(p.channel));
    console.log(`${name}: the channel to sign is ${JSON.stringify(p.channel)}`);
    process.exit(0);
  }
  const bundle = process.argv[4];
  if (!tag || !file || !bundle) { console.error("usage: promote.ts <tag> <result.json> <stable.json.sigstore.json>"); process.exit(2); }
  const c = await promote(tag, JSON.parse(readFileSync(file, "utf8")), api, readFileSync(bundle, "utf8"));
  console.log(`${tag} promoted: the stable channel is ${JSON.stringify(c)}`);
}
