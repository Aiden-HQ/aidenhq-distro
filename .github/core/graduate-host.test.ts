// graduate-host.sh's update and install against a fake updater and installer (no server, no network): the verdicts each records.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST = join(import.meta.dir, "graduate-host.sh");
const REL = "core-2026.12.20.3";
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const exe = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
};

/** A host whose updater answers `update` with `updateOut` and each `status` with the next of `states` (the last one repeats), which
 * it also leaves as the state file. `updateState`: what `update` writes to the state file instead (on `killAt`'s update only, when
 * given); `status` on that hop (its lines name `killAt`, when given) is slow and leaves the file alone, as a run whose phase the
 * watcher must catch. */
function world(o: { updateOut?: string; updateRc?: number; states?: string[]; installs?: string[]; remaining?: number; updateState?: string; killAt?: string } = {}) {
  const d = mkdtempSync(join(tmpdir(), "grad-host-"));
  dirs.push(d);
  const bin = join(d, "bin");
  Bun.spawnSync(["mkdir", "-p", bin, join(d, "grad")]);
  // sudo and timeout pass straight through (their flags dropped); curl hands out the fake installer.
  exe(join(bin, "sudo"), 'while [ "${1#--}" != "$1" ]; do shift; done; exec "$@"');
  exe(join(bin, "timeout"), 'shift; exec "$@"');
  // The kill and the service start are recorded, never run on the host.
  exe(join(bin, "pkill"), `echo "$*" >>${JSON.stringify(join(d, "calls"))}`);
  exe(join(bin, "systemctl"), `echo "systemctl $*" >>${JSON.stringify(join(d, "calls"))}`);
  // curl: GitHub's rate_limit answer from \`ratelimit\` (its core count and reset), or the fake installer for a download.
  writeFileSync(join(d, "ratelimit"), JSON.stringify({ resources: { core: { remaining: o.remaining ?? 60, reset: Math.floor(Date.now() / 1000) - 100 } } }));
  exe(join(bin, "curl"), `case "$*" in *rate_limit*) cat "${join(d, "ratelimit")}"; exit 0 ;; esac; while [ "$1" != -o ]; do shift; done; cp "${join(d, "install.sh")}" "$2"`);
  writeFileSync(join(d, "states"), `${(o.states ?? []).join("\n")}\n`);
  exe(
    join(d, "updater"),
    `case "$1" in
  update) echo "update $2" >>${JSON.stringify(join(d, "calls"))}; ${o.updateState ? `if [ -z ${JSON.stringify(o.killAt ?? "")} ] || [ "$2" = ${JSON.stringify(o.killAt ?? "")} ]; then printf '%s' ${JSON.stringify(o.updateState)} >${JSON.stringify(join(d, "state.json"))}; sleep 0.5; fi; ` : ""}printf '%s\\n' ${JSON.stringify(o.updateOut ?? "the updater replaced itself; its service restarted and carries the update on")}; exit ${o.updateRc ?? 0} ;;
  status) f=${JSON.stringify(join(d, "states"))}; line=$(head -n 1 "$f"); watched=${o.updateState ? (o.killAt ? `$(case "$line" in *'"running":${JSON.stringify(o.killAt)}'*) echo 1 ;; esac)` : "1") : ""}; if [ -n "$watched" ]; then sleep 0.5; echo "$line"; else echo "$line" | tee ${JSON.stringify(join(d, "state.json"))}; fi; [ "$(wc -l <"$f")" -gt 1 ] && sed -i.bak 1d "$f"; exit 0 ;;
esac`,
  );
  // The installer prints each of `installs` on its successive runs (the last repeats); a line starting "ok" succeeds.
  writeFileSync(join(d, "installs"), `${(o.installs ?? ["ok"]).join("\n")}\n`);
  writeFileSync(
    join(d, "install.sh"),
    `DEFAULT_RELEASE=${REL}
f=${JSON.stringify(join(d, "installs"))}; line=$(head -n 1 "$f"); [ "$(wc -l <"$f")" -gt 1 ] && sed -i.bak 1d "$f"
echo "$line" >>${JSON.stringify(join(d, "install-runs"))}
case "$line" in ok*) echo AIDENHQ_SETUP_URL=http://localhost:3121/setup?token=x; echo AIDENHQ_BOARD_URL=http://localhost:3121 ;; *) echo "$line"; exit 1 ;; esac
`,
  );
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const r = Bun.spawnSync(["bash", HOST, ...args], {
      env: { ...process.env, ...extra, PATH: `${bin}:${process.env.PATH}`, GRAD_DIR: join(d, "grad"), PHASE: "upgrade", GRAD_UPDATER: join(d, "updater"), GRAD_STATE: join(d, "state.json"), GRAD_POLL: "0", GITHUB_ACTIONS: "" },
    });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const check = (name: string) => JSON.parse(readFileSync(join(d, "grad", "checks", `${name}.json`), "utf8")) as { ok: boolean | null; note: string };
  const left = () => readFileSync(join(d, "states"), "utf8").trim().split("\n");
  return { calls: () => readFileSync(join(d, "calls"), "utf8").trim().split("\n"), run, check, left, runs: () => readFileSync(join(d, "install-runs"), "utf8").trim().split("\n") };
}

// A status line, and the state file's settled mark the updater writes beside it once the run's finishing steps are done.
const st = (running: string, phase: string, settled = false) => JSON.stringify({ running, phase, settled });

test("an update handed to the restarted service is followed until good, however long its pull takes", () => {
  const w = world({ states: [st("core-2026.12.20.2", "pulled"), st("core-2026.12.20.2", "pulled"), st("core-2026.12.20.2", "migrated"), st(REL, "reopening"), st(REL, "good"), st(REL, "good", true)] });
  const r = w.run(["update", REL]);
  expect(r.code).toBe(0);
  expect(w.check("upgraded")).toEqual({ ok: true, note: "the updater replaced itself; its service restarted and carries the update on" });
  // The command returned at once; the check waited for the service's run to reach good.
  expect(w.left()).toEqual([st(REL, "good", true)]);
});

test("a handed-over run that fails is the candidate's failure", () => {
  const w = world({ states: [st("core-2026.12.20.2", "pulled"), st("core-2026.12.20.2", "failed_forward")] });
  expect(w.run(["update", REL]).code).not.toBe(0);
  expect(w.check("upgraded").ok).toBe(false);
  expect(w.check("upgraded").note).toContain("ended failed_forward");
});

test("a handed-over run still on its way, or good but not settled, when the update's time is up is unjudged, never passed", () => {
  for (const s of [st("core-2026.12.20.2", "pulled"), st(REL, "good")]) {
    const w = world({ states: [s] });
    expect(w.run(["update", REL], { GRAD_UPDATE_SECONDS: "0" }).code).not.toBe(0);
    expect(w.check("upgraded").ok).toBeNull();
    expect(w.check("upgraded").note).toContain("didn't settle");
  }
});

test("an update the command itself refuses fails as before", () => {
  const w = world({ updateOut: "core-2026.12.20.3: failed (the schema went backwards)", updateRc: 1, states: [st("core-2026.12.20.2", "good")] });
  expect(w.run(["update", REL]).code).not.toBe(0);
  expect(w.check("upgraded").ok).toBe(false);
});

test("an installer GitHub's API rate-limits waits for the limit's reset and is tried again, then unjudged; never the release's failure", () => {
  const limited = "install failed at fetching the release: GET https://api.github.com/repos/acme/distro/git/ref/tags/x: 403";
  const once = world({ installs: [limited, "ok"] });
  expect(once.run(["install", REL]).code).toBe(0);
  expect(once.check("upgrade_installed").ok).toBe(true);
  expect(once.runs()).toHaveLength(2);

  const always = world({ installs: [limited] });
  expect(always.run(["install", REL]).code).not.toBe(0);
  expect(always.check("upgrade_installed").ok).toBeNull();
  expect(always.runs()).toHaveLength(3);

  // Any other installer failure is recorded once, as before.
  const broken = world({ installs: ["install failed at checking the disk: 12 GB free"] });
  expect(broken.run(["install", REL]).code).not.toBe(0);
  expect(broken.check("upgrade_installed").ok).toBe(false);
  expect(broken.runs()).toHaveLength(1);

  // An address with too few calls left waits for the reset before the first attempt.
  const low = world({ remaining: 3 });
  const r = low.run(["install", REL]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("has 3 calls left for this address: waiting");
}, 60_000);

// The kill is a watcher's on the state file, not a status poll's: the status call here is slower than the whole phase.
test("a hop whose migrated phase is shorter than any status poll is still killed there, and resumed to good", () => {
  const ROUTE = "core-2026.12.20.3";
  const w = world({ updateState: '{"phase":"migrated"}', states: [st(ROUTE, "pulled"), st(ROUTE, "good")] });
  const r = w.run(["route", ROUTE]);
  expect(r.out).toContain("killed the updater at migrated");
  expect(r.code).toBe(0);
  expect(w.check("upgrade_updated").ok).toBe(true);
  expect(w.calls()).toEqual([`update ${ROUTE}`, "-KILL -x aidenhq-updater", "systemctl start aidenhq-updater"]);
});

// Each hop runs its target's own updater (the installed one replaces itself first): only the candidate's can still be fixed, so
// only the hop into the candidate is killed.
test("a route's stops on the way are plain updates followed to good; only the hop into the candidate is killed", () => {
  const STOP = "core-2026.12.20.1";
  const w = world({ killAt: REL, updateState: '{"phase":"migrated"}', states: [st(STOP, "pulled"), st(STOP, "good", true), st(REL, "pulled"), st(REL, "good")] });
  const r = w.run(["route", STOP, REL]);
  expect(r.out).toContain(`killed the updater at migrated on the way to ${REL}`);
  expect(r.code).toBe(0);
  expect(w.check("upgrade_updated")).toMatchObject({ ok: true });
  expect(w.calls()).toEqual([`update ${STOP}`, `update ${REL}`, "-KILL -x aidenhq-updater", "systemctl start aidenhq-updater"]);
});

test("a stop on the way that fails is unjudged and ends the route; the candidate's hop is never run", () => {
  const STOP = "core-2026.12.20.1";
  const w = world({ killAt: REL, updateState: '{"phase":"migrated"}', states: [st(STOP, "pulled"), st("core-2026.12.8.12", "failed")] });
  expect(w.run(["route", STOP, REL]).code).not.toBe(0);
  expect(w.check("upgrade_updated")).toMatchObject({ ok: null });
  expect(w.check("upgrade_updated").note).toContain("a stop on the way, not the candidate");
  expect(w.calls()).toEqual([`update ${STOP}`]);
});

test("a hop that reached good without ever showing migrated is unjudged, never passed", () => {
  const w = world({ states: [st(REL, "pulled"), st(REL, "good")] });
  expect(w.run(["route", REL]).code).not.toBe(0);
  expect(w.check("upgrade_updated").ok).toBeNull();
  expect(w.check("upgrade_updated").note).toContain("never showed migrated");
});
