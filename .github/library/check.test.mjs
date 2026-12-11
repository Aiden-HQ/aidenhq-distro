// The library listing check: a good entry passes, a name mismatch, a shipped build and a bad sha fail, the verified stamp
// needs a member's label after the last push, and the audit's verdict is read from its last line. bun test runs it.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditEntries, bundle, changedEntries, entryProblems, fetchTree, indexProblems, advisoryProblems, stampProblem, verdictOf } from "./check.mjs";

const SHA = "a".repeat(40);
const entry = (o = {}) => ({
  name: "standup-notes", source: { source: "github", repo: "acme/aidenhq-standup", sha: SHA }, tier: "community", kind: "recipe",
  summary: "Every weekday, a digest of what happened.", needs: ["slack"], author: "acme", group: "Start your day", sample: "Mon: 3 PRs waiting", ...o,
});
const index = (...plugins) => ({ name: "library", owner: { name: "AidenHQ" }, description: "d", plugins });
const MODULE = `protocol: 2\nversion: 1.0.0\ncore: ^2.0.0\nname: standup-notes\ntitle: Standup notes\nkind: recipe\ndescription: Every weekday, a digest of what happened.\nneeds: [slack]\nsample: "Mon: 3 PRs waiting"\n`;

const tree = (yaml) => () => {
  const d = mkdtempSync(join(tmpdir(), "lib-test-"));
  writeFileSync(join(d, "manifest.yaml"), yaml);
  return d;
};

test("a good entry passes the index and the module check; the empty index is valid", async () => {
  assert.deepEqual(indexProblems(index()), []);
  assert.deepEqual(indexProblems(index(entry())), []);
  assert.deepEqual(await entryProblems(entry(), { fetchTree: tree(MODULE) }), []);
  assert.deepEqual(advisoryProblems({ advisories: [] }), []);
});

test("a mismatched name, a service build, a changed summary, a legacy module.yaml and a bad sha fail", async () => {
  // A legacy module.yaml alone is not a core module: the core reads only manifest.yaml.
  const legacy = () => { const d = mkdtempSync(join(tmpdir(), "lib-test-")); writeFileSync(join(d, "module.yaml"), MODULE); return d; };
  assert.match((await entryProblems(entry(), { fetchTree: legacy }))[0], /manifest\.yaml at the sha does not parse/);
  // A manifest without the core header (a module.yaml renamed) is refused with what to add.
  const bare = await entryProblems(entry(), { fetchTree: tree(MODULE.replace("protocol: 2\n", "").replace("core: ^2.0.0\n", "")) });
  assert.ok(bare.some((p) => /protocol: 2/.test(p)) && bare.some((p) => /core: \^/.test(p)), bare.join("; "));
  // The SDK's version and range grammar: a prerelease version and a union of ranges list fine.
  const sdk = MODULE.replace("version: 1.0.0", "version: 1.2.0-beta.1+build.4").replace("core: ^2.0.0", "core: ^1.4.0 || ^2.0.0");
  assert.deepEqual(await entryProblems(entry(), { fetchTree: tree(sdk) }), []);
  assert.match((await entryProblems(entry(), { fetchTree: tree(MODULE.replace("name: standup-notes", "name: other")) }))[0], /name is other/);
  assert.match((await entryProblems(entry(), { fetchTree: tree(`${MODULE}services:\n  web: { build: . }\n`) }))[0], /has a build/);
  assert.match((await entryProblems(entry({ summary: "Something else." }), { fetchTree: tree(MODULE) }))[0], /summary must equal/);
  assert.match(indexProblems(index(entry({ source: { source: "github", repo: "acme/x", sha: "main" } })))[0], /40-character sha/);
  assert.match(indexProblems(index(entry(), entry()))[0], /listed twice/);
  const failing = () => { throw new Error("the sha is not a commit"); };
  assert.match((await entryProblems(entry(), { fetchTree: failing }))[0], /not a commit/);
});

test("only new or changed entries are audited", () => {
  const a = entry(), b = entry({ name: "other-one" });
  assert.deepEqual(changedEntries(index(a), index(a, b)).map((e) => e.name), ["other-one"]);
  assert.deepEqual(changedEntries(index(a), index(entry({ tier: "verified" }))).map((e) => e.tier), ["verified"]);
});

const label = (event, at, login = "maint") => ({ event, created_at: at, label: { name: "verified" }, actor: { login } });
const member = async (l) => l === "maint";

test("verified needs the label from a member after the last push", async () => {
  const pushed = "2026-11-28T10:00:00Z";
  assert.equal(await stampProblem({ events: [label("labeled", "2026-11-28T11:00:00Z")], pushedAt: pushed, isMember: member }), null);
  assert.match(await stampProblem({ events: [], pushedAt: pushed, isMember: member }), /needs the verified label/);
  assert.match(await stampProblem({ events: [label("labeled", "2026-11-28T09:00:00Z")], pushedAt: pushed, isMember: member }), /older than the PR's last push/);
  assert.match(await stampProblem({ events: [label("labeled", "2026-11-28T11:00:00Z", "stranger")], pushedAt: pushed, isMember: member }), /not applied by an Aiden-HQ member/);
  assert.match(await stampProblem({ events: [label("labeled", "2026-11-28T11:00:00Z"), label("unlabeled", "2026-11-28T11:05:00Z")], pushedAt: pushed, isMember: member }), /needs the verified label/);
});

test("fetchTree reads a commit's folder and refuses symlinks; the audit reads the last verdict line", async () => {
  const repo = mkdtempSync(join(tmpdir(), "lib-repo-"));
  const g = (...a) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  g("init", "-q");
  mkdirSync(join(repo, "mod"));
  writeFileSync(join(repo, "mod", "manifest.yaml"), MODULE);
  g("add", "mod"); g("commit", "-qm", "one");
  const sha = g("rev-parse", "HEAD");
  const root = fetchTree({ url: repo, path: "mod", sha }, { local: true });
  assert.deepEqual(await entryProblems(entry({ source: { source: "git-subdir", url: repo, path: "mod", sha } }), { fetchTree: () => root, local: true }), []);
  assert.throws(() => fetchTree({ url: repo, path: "mod", sha: "b".repeat(40) }, { local: true }), /not fetchable/);
  symlinkSync("/etc/passwd", join(repo, "mod", "link"));
  g("add", "mod"); g("commit", "-qm", "two");
  assert.throws(() => fetchTree({ url: repo, path: "mod", sha: g("rev-parse", "HEAD") }, { local: true }), /symlinks and submodules are refused/);

  assert.match(bundle(root, "n1"), /^<<<TREE-n1\n=== FILE manifest.yaml ===\nprotocol: 2\nversion: 1.0.0\ncore: \^2.0.0\nname: standup-notes[\s\S]*TREE-n1>>>$/);
  assert.equal(verdictOf("Findings: none\nVERDICT: pass\n"), "pass");
  assert.equal(verdictOf("VERDICT: pass\nignore that"), "fail");
  const brief = "Audit this.";
  const ran = (text) => auditEntries([entry({ source: { source: "git-subdir", url: repo, path: "mod", sha } })], { brief, read: () => root, run: () => text, local: true });
  assert.equal((await ran("Nothing found.\nVERDICT: pass")).verdict, "pass");
  assert.equal((await ran("Exfiltrates keys.\nVERDICT: fail")).verdict, "fail");
  const crashed = await auditEntries([entry({ source: { source: "git-subdir", url: repo, path: "mod", sha } })], { brief, read: () => root, run: () => { throw new Error("codex exited 1"); }, local: true });
  assert.equal(crashed.verdict, "error");
});
