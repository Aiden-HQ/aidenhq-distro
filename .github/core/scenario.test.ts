// scenario.ts's release proof against a fake board (no install): when a failed proof is retried and when it stands.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Verdict = { verdict: "pass" | "failed" | "inconclusive"; detail: string };
let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup) c();
  cleanup = [];
});

/** A board whose route proofs answer, ask by ask, with the next of `asks` (the last repeats); returns the proof's result and the asks made. */
async function proof(asks: Verdict[][]) {
  let asked = 0;
  const board = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST") return Response.json({ routes: asks[Math.min(asked++, asks.length - 1)]!.map((_, i) => ({ task: `t${asked}-${i}` })) });
      const round = Math.min(asked, asks.length) - 1;
      return Response.json({ routes: asks[round]!.map((v, i) => ({ cause: `box:codex:openrouter:m${i}`, task: `t${round + 1}-${i}`, number: i, ...v })) });
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "scenario-"));
  cleanup.push(() => board.stop(true), () => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "session.json"), JSON.stringify({ board: `http://localhost:${board.port}`, email: "o@example.com", password: "x", totp: "", cookie: "c=1" }));
  process.env.GRAD_DIR = dir;
  const { boxProof } = await import(`./scenario.ts?${dir}`);
  return { result: await boxProof("core-2026.12.20.3"), asks: () => asked };
}

const pass: Verdict = { verdict: "pass", detail: "called" };
const skip: Verdict = { verdict: "failed", detail: "model_skipped_call" };

test("a skipped call is asked once more, and a pass the second time passes with the skip recorded", async () => {
  const p = await proof([[pass, skip], [pass, pass]]);
  expect(p.result).toMatchObject({ ok: true });
  expect(p.result.note).toContain("first try skipped the call: box:codex:openrouter:m1");
  expect(p.asks()).toBe(2);
});

test("a second skipped call fails", async () => {
  const p = await proof([[skip], [skip]]);
  expect(p.result).toMatchObject({ ok: false });
  expect(p.asks()).toBe(2);
});

test("a retry that no longer names the skipped route does not pass it", async () => {
  const p = await proof([[pass, skip], [pass]]);
  expect(p.result).toMatchObject({ ok: false });
  expect(p.result.note).toContain("did not prove box:codex:openrouter:m1");
});

test("any other failure fails at once, with no second ask", async () => {
  const p = await proof([[pass, { verdict: "failed", detail: "catalog_missing" }]]);
  expect(p.result).toMatchObject({ ok: false });
  expect(p.asks()).toBe(1);
});

test("a skipped call beside another failure fails at once", async () => {
  const p = await proof([[skip, { verdict: "failed", detail: "fault" }]]);
  expect(p.result).toMatchObject({ ok: false });
  expect(p.asks()).toBe(1);
});
