// scan-release-images.sh against a fake grype (no network): both architectures of each built image are scanned, a planted finding
// fails the release unless the product accepts it, and a scan that did not run fails it too.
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

/** The fake grype logs `<target> <platform>` and exits 2 when `planted` is not among the config's ignored ids, else `rc`. */
function run(o: { planted?: string; accepted?: string[]; datedAccepted?: string; exceptions?: string[]; rc?: number }) {
  const d = mkdtempSync(join(tmpdir(), "scan-rel-"));
  dirs.push(d);
  Bun.spawnSync(["mkdir", join(d, "bin")]);
  writeFileSync(join(d, "inputs.json"), JSON.stringify({ images: { aidenhq: A, gate: B, caddy: "caddy@sha256:" + "c".repeat(64) } }));
  const accepted = (o.accepted ?? []).map((id) => `  - { id: ${id}, image: x@sha256:${"d".repeat(64)}, reason: "no release fixes it yet" }`);
  writeFileSync(join(d, "accepted.yaml"), ["# - { id: GO-2026-0000, nope }", "accepted:", ...accepted, ...(o.datedAccepted ? [o.datedAccepted] : []), ""].join("\n"));
  writeFileSync(join(d, "exceptions.yaml"), ["exceptions:", ...(o.exceptions ?? []).map((id) => `  - { image: docker, vulnerability: ${id}, reason: "no fixed release" }`), ""].join("\n"));
  writeFileSync(
    join(d, "bin", "grype"),
    `#!/usr/bin/env bash\necho "$1 $3" >> "${d}/calls"\nif [ -n "${o.planted ?? ""}" ] && ! grep -q "${o.planted ?? "-"}" "$8"; then exit 2; fi\nexit ${o.rc ?? 0}\n`,
  );
  chmodSync(join(d, "bin", "grype"), 0o755);
  const r = Bun.spawnSync(["bash", SCRIPT, join(d, "inputs.json"), join(d, "accepted.yaml"), join(d, "exceptions.yaml")], { env: { ...process.env, PATH: `${join(d, "bin")}:${process.env.PATH}` } });
  const calls = (() => { try { return readFileSync(join(d, "calls"), "utf8").trim().split("\n"); } catch { return []; } })();
  return { code: r.exitCode, calls };
}

test("scans each built image for both architectures, and only built images", () => {
  const r = run({});
  expect(r.code).toBe(0);
  expect(r.calls.sort()).toEqual([`registry:${A} linux/amd64`, `registry:${A} linux/arm64`, `registry:${B} linux/amd64`, `registry:${B} linux/arm64`].sort());
});

test("a planted unaccepted finding fails the release; accepting it (risk or exception) passes", () => {
  expect(run({ planted: "CVE-2026-9999" }).code).toBe(1);
  expect(run({ planted: "CVE-2026-9999", accepted: ["CVE-2026-9999"] }).code).toBe(0);
  expect(run({ planted: "GO-2026-6612", exceptions: ["GO-2026-6612"] }).code).toBe(0);
  // An expired dated entry (an older kernel's) accepts nothing; a future one does; reason text naming an id accepts nothing.
  const dated = (date: string) => `  - { id: CVE-2026-9999, image: x@sha256:${"d".repeat(64)}, expires: ${date}, reason: "no release fixes it yet" }`;
  expect(run({ planted: "CVE-2026-9999", datedAccepted: dated("2020-01-01") }).code).toBe(1);
  expect(run({ planted: "CVE-2026-9999", datedAccepted: dated("2999-01-01") }).code).toBe(0);
  expect(run({ planted: "CVE-2026-9999", datedAccepted: `  - { id: CVE-2026-1111, image: x@sha256:${"d".repeat(64)}, reason: "not id: CVE-2026-9999" }` }).code).toBe(1);
  // A commented-out entry accepts nothing.
  expect(run({ planted: "GO-2026-0000" }).code).toBe(1);
}, 30_000);

test("a scan that did not run fails the release", () => {
  expect(run({ rc: 1 }).code).toBe(1);
});
