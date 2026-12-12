// The telemetry release gate (release-core.yml `telemetry` job): before a core release is cut, the product's own examples of
// every telemetry kind, at the release's kernel commit, are posted to the live receiver's dry-run endpoint, which judges them
// exactly as it judges real batches and stores nothing. Any refusal stops the cut: the receiver must be deployed with a kind
// before a release that sends it. Pure check with an injected `post`, so the tests run offline; the CLI wires it to fetch.
//   bun .github/core/telemetry-gate.ts <product checkout> [receiver base URL]
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export const RECEIVER = "https://telemetry.aidenhq.ai";

/** What the gate needs of a batch: its producer and how many events it carries; `body` is it serialized by the product. */
export type GateBatch = { producer: string; events: number; body: string };
type Answer = { status: number; json: unknown } | { error: string };
type Verdict = { ok: true; summary: string } | { ok: false; why: "unreachable" | "refused"; detail: string };

const isReceipt = (v: unknown): v is { accepted: number; rejected: number; by_cause?: Record<string, number> } =>
  typeof v === "object" && v !== null && "accepted" in v && "rejected" in v && typeof v.accepted === "number" && typeof v.rejected === "number";

/** Posts each batch; ok only when every one is answered 200 with all its events accepted and none refused. */
export async function gate(batches: GateBatch[], post: (body: string) => Promise<Answer>): Promise<Verdict> {
  if (!batches.length) return { ok: false, why: "refused", detail: "the product has no telemetry examples" };
  const lines: string[] = [];
  for (const b of batches) {
    const a = await post(b.body);
    if ("error" in a) return { ok: false, why: "unreachable", detail: `${b.producer} batch: ${a.error}` };
    if (a.status !== 200 || !isReceipt(a.json)) return { ok: false, why: a.status >= 500 || a.status === 429 ? "unreachable" : "refused", detail: `${b.producer} batch: HTTP ${a.status} ${JSON.stringify(a.json)}` };
    if (a.json.rejected !== 0 || a.json.accepted !== b.events) {
      return { ok: false, why: "refused", detail: `${b.producer} batch: ${a.json.accepted} of ${b.events} accepted, ${a.json.rejected} refused (${JSON.stringify(a.json.by_cause ?? {})})` };
    }
    lines.push(`${b.producer}: ${b.events} accepted`);
  }
  return { ok: true, summary: lines.join(", ") };
}

/** One POST with a deadline, retried twice on no answer, a 5xx or a 429 (the receiver may be mid-deploy). */
export async function postWithRetry(url: string, body: string, o: { fetch?: typeof fetch; waitMs?: number } = {}): Promise<Answer> {
  const f = o.fetch ?? fetch;
  let last: Answer = { error: "no attempt" };
  for (let i = 0; i < 3; i++) {
    if (i) await Bun.sleep(o.waitMs ?? 10_000);
    try {
      const r = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body, redirect: "error", signal: AbortSignal.timeout(20_000) });
      const text = await r.text();
      let json: unknown = text.slice(0, 300);
      try {
        json = JSON.parse(text);
      } catch {}
      last = { status: r.status, json };
      if (r.status < 500 && r.status !== 429) return last;
    } catch (err) {
      last = { error: err instanceof Error ? err.message : "no answer" };
    }
  }
  return last;
}

type ProductContract = { serialize(b: unknown): string };
type ProductExamples = { exampleBatches(install: string, day: string, sentAt: string): { producer: string; events: unknown[] }[] };

if (import.meta.main) {
  const [dir, base = RECEIVER] = process.argv.slice(2);
  if (!dir) throw new Error("usage: telemetry-gate.ts <product checkout> [receiver base URL]");
  const contractPath = resolve(dir, "core/src/kinds/telemetry.ts");
  const examplesPath = resolve(dir, "core/src/kinds/telemetry-examples.ts");
  if (!existsSync(contractPath)) {
    console.log("telemetry gate: this kernel has no telemetry contract; nothing to check");
    process.exit(0);
  }
  if (!existsSync(examplesPath)) {
    console.log("::error::telemetry gate: the kernel has core/src/kinds/telemetry.ts but no telemetry-examples.ts, so its kinds cannot be checked against the receiver");
    process.exit(1);
  }
  const contract: ProductContract = await import(contractPath);
  const examples: ProductExamples = await import(examplesPath);
  const now = new Date();
  // Yesterday at noon: inside the receiver's window (30 days back to 1 day ahead) whatever time the gate runs.
  const day = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const batches = examples.exampleBatches(randomUUID(), day, now.toISOString()).map((b) => ({ producer: b.producer, events: b.events.length, body: contract.serialize(b) }));
  const url = new URL("/v1/check", base).toString();
  const v = await gate(batches, (body) => postWithRetry(url, body));
  if (v.ok) {
    console.log(`telemetry gate: ${url} accepts every example (${v.summary})`);
  } else if (v.why === "unreachable") {
    console.log(`::error::telemetry gate: the receiver at ${url} did not answer usably (${v.detail}). Check it is up (https://telemetry.aidenhq.ai/healthz), then re-run this job.`);
    process.exit(1);
  } else {
    console.log(`::error::telemetry gate: the live receiver refuses this release's telemetry (${v.detail}). Deploy a receiver pinned to this kernel's contract (Aiden-HQ/aidenhq-telemetry), then re-run this job.`);
    process.exit(1);
  }
}
