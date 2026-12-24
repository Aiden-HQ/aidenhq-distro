// scenario.ts's release proof against a fake board (no install): the verdict it reads from the routes' proofs.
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

/** A board whose route proofs answer with `routes`; returns the proof's result and the asks made. */
async function proof(routes: Verdict[]) {
  let asked = 0;
  const board = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST") {
        asked++;
        return Response.json({ routes: routes.map((_, i) => ({ task: `t${i}` })) });
      }
      return Response.json({ routes: routes.map((v, i) => ({ cause: `box:codex:openrouter:m${i}`, task: `t${i}`, number: i, ...v })) });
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

test("every route passing passes", async () => {
  expect((await proof([pass, pass])).result).toMatchObject({ ok: true });
});

test("a failed route fails at once, with no second ask: the kernel does the retrying", async () => {
  const p = await proof([pass, skip]);
  expect(p.result).toEqual({ ok: false, note: "box:codex:openrouter:m1: model_skipped_call" });
  expect(p.asks()).toBe(1);
});
