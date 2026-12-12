import { describe, expect, test } from "bun:test";
import { gate, postWithRetry } from "./telemetry-gate.ts";

const batches = [
  { producer: "kernel", events: 5, body: "k" },
  { producer: "updater", events: 3, body: "u" },
];
const receipt = (accepted: number, rejected: number) => ({ status: 200, json: { accepted, rejected, by_cause: { kind: rejected, producer: 0, shape: 0, time: 0 } } });

describe("telemetry gate", () => {
  test("passes only when every example is accepted", async () => {
    const v = await gate(batches, async (body) => (body === "k" ? receipt(5, 0) : receipt(3, 0)));
    expect(v).toEqual({ ok: true, summary: "kernel: 5 accepted, updater: 3 accepted" });
  });

  test("one refused event stops the cut, naming the cause", async () => {
    const v = await gate(batches, async (body) => (body === "k" ? receipt(4, 1) : receipt(3, 0)));
    expect(v).toMatchObject({ ok: false, why: "refused" });
    expect(v.ok || v.detail).toContain('"kind":1');
  });

  test("an envelope the receiver refuses whole stops the cut", async () => {
    expect(await gate(batches, async () => ({ status: 400, json: { error: "schema" } }))).toMatchObject({ ok: false, why: "refused" });
  });

  test("no answer or a server error is told apart from a refusal", async () => {
    expect(await gate(batches, async () => ({ error: "connect ECONNREFUSED" }))).toMatchObject({ ok: false, why: "unreachable" });
    expect(await gate(batches, async () => ({ status: 503, json: { error: "unavailable" } }))).toMatchObject({ ok: false, why: "unreachable" });
  });

  test("a product without examples fails rather than passing empty", async () => {
    expect(await gate([], async () => receipt(0, 0))).toMatchObject({ ok: false });
  });

  test("a server error is retried, a refusal is not", async () => {
    let calls = 0;
    const flaky = (async () => (++calls < 3 ? new Response("down", { status: 502 }) : Response.json({ accepted: 1, rejected: 0 }))) as unknown as typeof fetch;
    expect(await postWithRetry("https://r.test/v1/check", "{}", { fetch: flaky, waitMs: 0 })).toEqual({ status: 200, json: { accepted: 1, rejected: 0 } });
    calls = 0;
    const refuse = (async () => (calls++, Response.json({ error: "schema" }, { status: 400 }))) as unknown as typeof fetch;
    expect(await postWithRetry("https://r.test/v1/check", "{}", { fetch: refuse, waitMs: 0 })).toEqual({ status: 400, json: { error: "schema" } });
    expect(calls).toBe(1);
  });
});
