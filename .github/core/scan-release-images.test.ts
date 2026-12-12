// scan-release-images.sh against a fake grype (no network): both architectures of each built image are scanned, a fixable High
// finding is advisory (annotated, the release goes on), a known-exploited one blocks unless the product accepts it, and a scan that
// did not run fails the release. Linux or CI: the script uses GNU mktemp.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "scan-release-images.sh");
const A = "ghcr.io/aiden-hq/aidenhq@sha256:" + "a".repeat(64);
const B = "ghcr.io/aiden-hq/aidenhq-gate@sha256:" + "b".repeat(64);
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

type Planted = { id: string; severity?: string; kev?: boolean };

/** The fake grype logs `<target> <platform>` and prints the planted matches whose id the config's ignore list does not name, else exits `rc`. */
function run(o: { planted?: Planted[]; accepted?: string[]; datedAccepted?: string; exceptions?: string[]; rc?: number }) {
  const d = mkdtempSync(join(tmpdir(), "scan-rel-"));
  dirs.push(d);
  Bun.spawnSync(["mkdir", join(d, "bin")]);
  writeFileSync(join(d, "inputs.json"), JSON.stringify({ images: { aidenhq: A, gate: B, caddy: "caddy@sha256:" + "c".repeat(64) } }));
  const accepted = (o.accepted ?? []).map((id) => `  - { id: ${id}, image: x@sha256:${"d".repeat(64)}, reason: "no release fixes it yet" }`);
  writeFileSync(join(d, "accepted.yaml"), ["# - { id: GO-2026-0000, nope }", "accepted:", ...accepted, ...(o.datedAccepted ? [o.datedAccepted] : []), ""].join("\n"));
  writeFileSync(join(d, "exceptions.yaml"), ["exceptions:", ...(o.exceptions ?? []).map((id) => `  - { image: docker, vulnerability: ${id}, reason: "no fixed release" }`), ""].join("\n"));
  const matches = (o.planted ?? []).map((p) => ({
    vulnerability: { id: p.id, severity: p.severity ?? "High", fix: { versions: ["2.0.0"] }, knownExploited: p.kev ? [{ cve: p.id }] : [] },
    artifact: { name: "libx", version: "1.0.0" },
  }));
  writeFileSync(join(d, "matches.json"), JSON.stringify({ matches }));
  writeFileSync(
    join(d, "bin", "grype"),
    `#!/usr/bin/env bash\necho "$1 $3" >> "${d}/calls"\n[ ${o.rc ?? 0} = 0 ] || exit ${o.rc ?? 0}\njq --argjson ign "$(jq '[.ignore[].vulnerability]' "$8")" '.matches |= map(select(.vulnerability.id as $i | $ign | index($i) | not))' "${d}/matches.json"\n`,
  );
  chmodSync(join(d, "bin", "grype"), 0o755);
  const r = Bun.spawnSync(["bash", SCRIPT, join(d, "inputs.json"), join(d, "accepted.yaml"), join(d, "exceptions.yaml"), join(d, "findings.txt")], {
    env: { ...process.env, PATH: `${join(d, "bin")}:${process.env.PATH}` },
  });
  const calls = (() => { try { return readFileSync(join(d, "calls"), "utf8").trim().split("\n"); } catch { return []; } })();
  return { code: r.exitCode, calls, out: r.stdout.toString(), findings: readFileSync(join(d, "findings.txt"), "utf8") };
}

test("scans each built image for both architectures, and only built images", () => {
  const r = run({});
  expect(r.code).toBe(0);
  expect(r.calls.sort()).toEqual([`registry:${A} linux/amd64`, `registry:${A} linux/arm64`, `registry:${B} linux/amd64`, `registry:${B} linux/arm64`].sort());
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

test("accepting a known-exploited finding (risk or exception) lets the release go; an expired dated entry accepts nothing", () => {
  const kev = [{ id: "CVE-2026-9998", kev: true }];
  expect(run({ planted: kev, accepted: ["CVE-2026-9998"] }).code).toBe(0);
  expect(run({ planted: kev, exceptions: ["CVE-2026-9998"] }).code).toBe(0);
  const dated = (date: string) => `  - { id: CVE-2026-9998, image: x@sha256:${"d".repeat(64)}, expires: ${date}, reason: "no release fixes it yet" }`;
  expect(run({ planted: kev, datedAccepted: dated("2020-01-01") }).code).toBe(1);
  expect(run({ planted: kev, datedAccepted: dated("2999-01-01") }).code).toBe(0);
  // Reason text naming an id and a commented-out entry accept nothing.
  expect(run({ planted: kev, datedAccepted: `  - { id: CVE-2026-1111, image: x@sha256:${"d".repeat(64)}, reason: "not id: CVE-2026-9998" }` }).code).toBe(1);
  expect(run({ planted: [{ id: "GO-2026-0000", kev: true }] }).code).toBe(1);
}, 30_000);

test("a scan that did not run fails the release", () => {
  expect(run({ rc: 1 }).code).toBe(1);
});
