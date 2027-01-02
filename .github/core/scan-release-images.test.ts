// scan-release-images.sh against a fake grype (no network): both architectures of each built image are scanned, a fixable High
// finding is advisory (annotated, the release goes on), a known-exploited one blocks (no waiver applies), and a scan that
// did not run (failed or killed) fails the release, also with several scans running at once. Linux or CI: the script uses GNU mktemp.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "scan-release-images.sh");
const A = "ghcr.io/aiden-hq/aidenhq@sha256:" + "a".repeat(64);
const B = "ghcr.io/aiden-hq/aidenhq-gate@sha256:" + "b".repeat(64);
const C = "ghcr.io/aiden-hq/aidenhq-computer@sha256:" + "d".repeat(64);
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

type Planted = { id: string; severity?: string; kev?: boolean };

/**
 * The fake grype logs `<target> <platform>` and prints the planted matches (`garbage`: text that is no report), else exits `rc`.
 * `db update` exits `dbRc`. `script` is bash run first in each scan, with $target, $platform and $d (the test's directory) set.
 */
function run(o: { planted?: Planted[]; rc?: number; dbRc?: number; garbage?: boolean; script?: string }) {
  const d = mkdtempSync(join(tmpdir(), "scan-rel-"));
  dirs.push(d);
  Bun.spawnSync(["mkdir", join(d, "bin"), join(d, "running")]);
  writeFileSync(join(d, "inputs.json"), JSON.stringify({ images: { aidenhq: A, gate: B, computer: C, caddy: "caddy@sha256:" + "c".repeat(64) } }));
  const matches = (o.planted ?? []).map((p) => ({
    vulnerability: { id: p.id, severity: p.severity ?? "High", fix: { versions: ["2.0.0"] }, knownExploited: p.kev ? [{ cve: p.id }] : [] },
    artifact: { name: "libx", version: "1.0.0" },
  }));
  writeFileSync(join(d, "matches.json"), JSON.stringify({ matches }));
  writeFileSync(
    join(d, "bin", "grype"),
    `#!/usr/bin/env bash
d="${d}"
if [ "$1" = db ]; then echo "db $2" >> "$d/calls"; exit ${o.dbRc ?? 0}; fi
target=$1 platform=$3
echo "$target $platform auto-update=$GRYPE_DB_AUTO_UPDATE" >> "$d/calls"
${o.script ?? ""}
[ ${o.rc ?? 0} = 0 ] || exit ${o.rc ?? 0}
${o.garbage ? "echo not-json" : `cat "$d/matches.json"`}
`,
  );
  chmodSync(join(d, "bin", "grype"), 0o755);
  const r = Bun.spawnSync(["bash", SCRIPT, join(d, "inputs.json"), join(d, "findings.txt")], {
    env: { ...process.env, PATH: `${join(d, "bin")}:${process.env.PATH}` },
  });
  const lines = (f: string) => { try { return readFileSync(join(d, f), "utf8").trim().split("\n"); } catch { return []; } };
  return { code: r.exitCode, calls: lines("calls"), seen: lines("seen"), out: r.stdout.toString(), findings: readFileSync(join(d, "findings.txt"), "utf8") };
}

const SCANS = [A, B, C].flatMap((ref) => ["amd64", "arm64"].map((arch) => ({ ref, arch })));
const clean = (s: { ref: string; arch: string }) => `${s.ref} (${s.arch}): 0 fixable High or Critical finding(s), 0 known-exploited`;
const notRun = (s: { ref: string; arch: string }) => `::error::${s.ref} (${s.arch}): the scan did not run`;

test("scans each built image for both architectures, only built images, after one database update", () => {
  const r = run({});
  expect(r.code).toBe(0);
  expect(r.calls[0]).toBe("db update");
  expect(r.calls.slice(1).sort()).toEqual(SCANS.map((s) => `registry:${s.ref} linux/${s.arch} auto-update=false`).sort());
});

test("a planted unreachable High annotates and passes; a planted known-exploited one blocks", () => {
  const high = run({ planted: [{ id: "CVE-2026-9999" }] });
  expect(high.code).toBe(0);
  expect(high.out).toContain("::warning::");
  expect(high.findings).toContain("CVE-2026-9999");
  expect(high.findings).not.toContain("KNOWN-EXPLOITED");
  const kev = run({ planted: [{ id: "CVE-2026-9998", kev: true }] });
  expect(kev.code).toBe(1);
  expect(kev.out).toContain("::error::");
  expect(kev.findings).toContain("CVE-2026-9998");
  // A Medium finding is not listed.
  expect(run({ planted: [{ id: "CVE-2026-9997", severity: "Medium" }] }).findings).toBe("");
});

test("a scan that did not run fails the release", () => {
  expect(run({ rc: 1 }).code).toBe(1);
  expect(run({ garbage: true }).code).toBe(1);
  const db = run({ dbRc: 1 });
  expect(db.code).toBe(1);
  expect(db.calls).toEqual(["db update"]);
  expect(db.out).toContain("::error::grype's database update failed");
});

// A full report printed before the failure or the kill is still no scan.
for (const [how, end] of [["fails", "exit 2"], ["is killed", "kill -9 $$"]]) {
  test(`one scan that ${how} fails the release and is never reported clean`, () => {
    const r = run({ script: `if [ "$target $platform" = "registry:${B} linux/arm64" ]; then cat "$d/matches.json"; ${end}; fi` });
    const bad = { ref: B, arch: "arm64" };
    expect(r.code).toBe(1);
    expect(r.out).toContain(notRun(bad));
    expect(r.out).not.toContain(clean(bad));
    for (const s of SCANS.filter((s) => s.ref !== B || s.arch !== "arm64")) expect(r.out).toContain(clean(s));
  });
}

// xargs gives up when a child of its own dies on a signal: the scans it never started have not run either.
test("a killed worker leaves every unfinished scan as not run", () => {
  // The other scans hold their slots until a second after the kill, so no later scan can start before xargs sees the death.
  const r = run({
    script: `if [ "$target $platform" = "registry:${A} linux/amd64" ]; then touch "$d/killed"; kill -9 $PPID; exit 0; fi
while [ ! -e "$d/killed" ]; do sleep 0.05; done; sleep 1`,
  });
  expect(r.code).toBe(1);
  expect(r.out).toContain(notRun(SCANS[0]));
  for (const s of SCANS) expect(r.out.includes(clean(s)) !== r.out.includes(notRun(s))).toBe(true);
  expect(r.out).toContain(notRun(SCANS[5]));
});

test("at most four scans run at once, and results come in the list's order", () => {
  // The first scans take longest, so they finish out of order.
  const r = run({
    script: `touch "$d/running/$$"; ls "$d/running" | wc -l | tr -d ' ' >> "$d/seen"
case "$target $platform" in *aaaa*) sleep 0.6 ;; *bbbb*) sleep 0.3 ;; *) sleep 0.1 ;; esac
rm "$d/running/$$"`,
  });
  expect(r.code).toBe(0);
  const most = Math.max(...r.seen.map(Number));
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(4);
  expect(r.out.split("\n").filter((l) => l.startsWith("ghcr.io/"))).toEqual(SCANS.map(clean));
});
