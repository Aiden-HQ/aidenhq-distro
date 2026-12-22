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
 * it also leaves as the state file. */
function world(o: { updateOut?: string; updateRc?: number; states?: string[]; installs?: string[]; remaining?: number; aptRc?: number } = {}) {
  const d = mkdtempSync(join(tmpdir(), "grad-host-"));
  dirs.push(d);
  const bin = join(d, "bin");
  Bun.spawnSync(["mkdir", "-p", bin, join(d, "grad")]);
  // sudo and timeout pass straight through (their flags dropped); curl hands out the fake installer.
  exe(join(bin, "sudo"), 'while [ "${1#--}" != "$1" ]; do shift; done; exec "$@"');
  exe(join(bin, "timeout"), 'shift; exec "$@"');
  exe(join(bin, "systemctl"), "exit 0");
  // apt-get logs each call; \`aptRc\` fails them.
  exe(join(bin, "apt-get"), `echo "$*" >>${JSON.stringify(join(d, "apt-calls"))}; exit ${o.aptRc ?? 0}`);
  // curl: GitHub's rate_limit answer from \`ratelimit\` (its core count and reset), or the fake installer for a download.
  writeFileSync(join(d, "ratelimit"), JSON.stringify({ resources: { core: { remaining: o.remaining ?? 60, reset: Math.floor(Date.now() / 1000) - 100 } } }));
  exe(join(bin, "curl"), `case "$*" in *rate_limit*) cat "${join(d, "ratelimit")}"; exit 0 ;; esac; while [ "$1" != -o ]; do shift; done; cp "${join(d, "install.sh")}" "$2"`);
  writeFileSync(join(d, "states"), `${(o.states ?? []).join("\n")}\n`);
  exe(
    join(d, "updater"),
    `case "$1" in
  update) echo "$AIDENHQ_TELEMETRY $AIDENHQ_HOST_KIND" >${JSON.stringify(join(d, "update-telemetry"))}; printf '%s\\n' ${JSON.stringify(o.updateOut ?? "the updater replaced itself; its service restarted and carries the update on")}; exit ${o.updateRc ?? 0} ;;
  status) f=${JSON.stringify(join(d, "states"))}; line=$(head -n 1 "$f"); echo "$line" | tee ${JSON.stringify(join(d, "state.json"))}; [ "$(wc -l <"$f")" -gt 1 ] && sed -i.bak 1d "$f"; exit 0 ;;
esac`,
  );
  // The installer prints each of `installs` on its successive runs (the last repeats); a line starting "ok" succeeds.
  writeFileSync(join(d, "installs"), `${(o.installs ?? ["ok"]).join("\n")}\n`);
  writeFileSync(
    join(d, "install.sh"),
    `DEFAULT_RELEASE=${REL}
f=${JSON.stringify(join(d, "installs"))}; line=$(head -n 1 "$f"); [ "$(wc -l <"$f")" -gt 1 ] && sed -i.bak 1d "$f"
echo "$line" >>${JSON.stringify(join(d, "install-runs"))}
echo "$AIDENHQ_TELEMETRY $AIDENHQ_HOST_KIND" >${JSON.stringify(join(d, "install-telemetry"))}
case "$line" in ok*) echo AIDENHQ_SETUP_URL=http://localhost:3121/setup?token=x; echo AIDENHQ_BOARD_URL=http://localhost:3121 ;; *) echo "$line"; exit 1 ;; esac
`,
  );
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const r = Bun.spawnSync(["bash", HOST, ...args], {
      env: { ...process.env, ...extra, PATH: `${bin}:${process.env.PATH}`, GRAD_DIR: join(d, "grad"), PHASE: extra.PHASE ?? "upgrade", GRAD_UPDATER: join(d, "updater"), GRAD_STATE: join(d, "state.json"), GRAD_UNIT_DROPIN: join(d, "dropin"), AIDENHQ_TELEMETRY: "on", GRAD_POLL: "0", GITHUB_ACTIONS: "" },
    });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const check = (name: string) => JSON.parse(readFileSync(join(d, "grad", "checks", `${name}.json`), "utf8")) as { ok: boolean | null; note: string };
  const left = () => readFileSync(join(d, "states"), "utf8").trim().split("\n");
  const read = (f: string) => readFileSync(join(d, f), "utf8").trim();
  return { read, run, check, left, runs: () => readFileSync(join(d, "install-runs"), "utf8").trim().split("\n") };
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

  // Any other installer failure is recorded once, as before: the candidate's own install fails its graduation.
  const broken = world({ installs: ["install failed at checking the disk: 12 GB free"] });
  expect(broken.run(["install", REL], { PHASE: "fresh" }).code).not.toBe(0);
  expect(broken.check("fresh_installed").ok).toBe(false);
  expect(broken.runs()).toHaveLength(1);

  // An address with too few calls left waits for the reset before the first attempt.
  const low = world({ remaining: 3 });
  const r = low.run(["install", REL]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("has 3 calls left for this address: waiting");
}, 60_000);

test("graduation forces telemetry off and marks its host kind test: a service drop-in, the installer's environment and the update's sudo call", () => {
  const i = world();
  expect(i.run(["install", REL]).code).toBe(0);
  expect(i.read("dropin/telemetry.conf")).toBe("[Service]\nEnvironment=AIDENHQ_TELEMETRY=off\nEnvironment=AIDENHQ_HOST_KIND=test");
  expect(i.read("install-telemetry")).toBe("off test");
  const u = world({ states: [st(REL, "good"), st(REL, "good", true)] });
  expect(u.run(["update", REL]).code).toBe(0);
  expect(u.read("update-telemetry")).toBe("off test");
});

test("the upgrade leg brings the distro's base tools current before the baseline installs, and a baseline that still fails is unjudged", () => {
  const up = world({ installs: ["install failed at host packages: apt-get install failed (exit 100): E: Version 'x' for 'jq' was not found"] });
  expect(up.run(["install", REL]).code).not.toBe(0);
  expect(up.read("apt-calls").split("\n")).toEqual(["-q -o DPkg::Lock::Timeout=600 update", "-q -o DPkg::Lock::Timeout=600 -y install ca-certificates curl gnupg jq ufw apparmor apparmor-utils nftables iproute2 unattended-upgrades"]);
  expect(up.check("upgrade_installed").ok).toBeNull();
  expect(up.check("upgrade_installed").note).toContain("the baseline core-2026.12.20.3's installer failed");

  const aptDown = world({ aptRc: 100 });
  expect(aptDown.run(["install", REL]).code).not.toBe(0);
  expect(aptDown.check("upgrade_installed").ok).toBeNull();

  // The fresh leg installs the candidate on the runner as a new user's server is: nothing is brought current first.
  const fresh = world();
  expect(fresh.run(["install", REL], { PHASE: "fresh" }).code).toBe(0);
  expect(fresh.check("fresh_installed").ok).toBe(true);
  expect(() => fresh.read("apt-calls")).toThrow();
});
