// The owner's side of a core graduation (graduate-core.yml; README "New-core graduation"): what a new owner does after
// `curl … | sh`, over plain HTTP on the server's own loopback, as a browser on the board would (no browser).
//   bun .github/core/scenario.ts first-run <setup url>   the one-time setup link: account, authenticator, finish (signed in)
//   bun .github/core/scenario.ts chat <label>            one new chat with Aiden that must get a reply (two tries, 10 min each)
//   bun .github/core/scenario.ts seed                    a chat holding a unique marker (data a later release must carry over)
//   bun .github/core/scenario.ts check-seed              the marker is still in that chat, after sign-in again (the account survived too)
// State lives in $GRAD_DIR (0700): the account, the authenticator key and the session cookie, never printed. The model key is
// the one the installer seeded; GRADUATE_OPENROUTER_KEY is pasted only when first run asks for one. Every wait is bounded.
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = process.env.GRAD_DIR ?? "";
if (!DIR) throw new Error("GRAD_DIR is not set");
const MIN = 60_000;
const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const want: (cond: unknown, what: string) => asserts cond = (cond, what) => { if (!cond) throw new Error(what); };

type Session = { board: string; email: string; password: string; totp: string; cookie: string; seed?: { task: string; marker: string } };
const FILE = join(DIR, "session.json");
const load = (): Session => JSON.parse(readFileSync(FILE, "utf8"));
const store = (s: Session) => writeFileSync(FILE, `${JSON.stringify(s)}\n`, { mode: 0o600 });

/** RFC 6238: the authenticator's current 6-digit code for a base32 key. */
export function totp(key: string, at = Date.now()): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...key.toUpperCase().replace(/=+$/, "")].map((c) => A.indexOf(c).toString(2).padStart(5, "0")).join("");
  const k = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const ctr = Buffer.alloc(8);
  ctr.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", k).update(ctr).digest();
  const o = h[19]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

/** Session cookies from Set-Cookie headers, as one Cookie header (the board's own cookies only). */
const cookiesOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0]!).filter((c) => /=./.test(c)).join("; ");

/** One JSON request to the board, as its own page makes it: the board's Origin (cookie mutations must come from it). */
async function call(board: string, method: string, path: string, body?: unknown, cookie = ""): Promise<{ status: number; json: any; res: Response }> {
  const headers: Record<string, string> = { accept: "application/json", origin: new URL(board).origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  // A local board's certificate (if any) is the install's own; the loopback is the server's.
  const res = await fetch(new URL(path, board), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(60_000), tls: { rejectUnauthorized: false } } as RequestInit);
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = { text: text.slice(0, 200) }; }
  return { status: res.status, json, res };
}

/** First run through the setup link the installer printed: the account, the authenticator, then finish (which signs in). */
export async function firstRun(setupUrl: string): Promise<void> {
  const u = new URL(setupUrl);
  const token = u.searchParams.get("token") ?? "";
  want(token, `the setup link has no token: ${u.pathname}`);
  const board = u.origin;
  const st = await call(board, "GET", `/v1/firstrun/state?token=${encodeURIComponent(token)}`);
  want(st.status === 200, `first run's state: ${st.status} ${JSON.stringify(st.json)}`);
  const email = st.json.email ?? "owner@example.com";
  const s: Session = { board, email, password: randomBytes(18).toString("base64url"), totp: "", cookie: "" };
  const made = await call(board, "POST", "/v1/firstrun/account", { token, email, name: st.json.name ?? "Graduation Owner", password: s.password });
  want(made.status === 200, `the account wasn't made: ${made.status} ${JSON.stringify(made.json)}`);
  const t = await call(board, "POST", "/v1/firstrun/totp", { token, password: s.password });
  want(t.status === 200 && typeof t.json.uri === "string", `the authenticator wasn't offered: ${t.status} ${JSON.stringify(t.json)}`);
  s.totp = /[?&]secret=([A-Z2-7]+)/i.exec(t.json.uri)?.[1] ?? "";
  want(s.totp, "the authenticator URI has no secret");
  store(s);
  let fin = await call(board, "POST", "/v1/firstrun/finish", { token, password: s.password, totp_code: totp(s.totp) });
  // The installer seeds the model key; a host without one asks for it here.
  if (fin.status === 422 && fin.json.code === "key_needed") {
    const key = process.env.GRADUATE_OPENROUTER_KEY ?? "";
    want(key, "first run asks for a model key and GRADUATE_OPENROUTER_KEY is empty");
    // The code was not spent (a refusal writes nothing), but a fresh 30 s window keeps it from being a replay.
    await sleep(31_000 - (Date.now() % 30_000));
    fin = await call(board, "POST", "/v1/firstrun/finish", { token, password: s.password, totp_code: totp(s.totp), openrouter_key: key });
  }
  want(fin.status === 200, `first run didn't finish: ${fin.status} ${JSON.stringify(fin.json)}`);
  s.cookie = cookiesOf(fin.res);
  want(s.cookie, "first run finished without a session");
  store(s);
  log(`first run done for ${email}`);
}

/** A fresh sign-in (password and authenticator), when the session is gone (e.g. after the update restarted the kernel). */
async function signIn(s: Session): Promise<void> {
  // An authenticator code is taken once: wait for the next window.
  await sleep(31_000 - (Date.now() % 30_000));
  const r = await call(s.board, "POST", "/api/sign-in", { email: s.email, password: s.password, totp: totp(s.totp) });
  want(r.status === 200, `sign-in: ${r.status} ${JSON.stringify(r.json)}`);
  s.cookie = cookiesOf(r.res);
  store(s);
  log("signed in again");
}

async function owner(s: Session, method: string, path: string, body?: unknown) {
  let r = await call(s.board, method, path, body, s.cookie);
  if (r.status === 401) { await signIn(s); r = await call(s.board, method, path, body, s.cookie); }
  return r;
}

/** A new chat with Aiden that must get a reply: two attempts, 10 minutes each. A reply is an agent's comment after the ask written
 * by an attempt that ended done: a failed attempt posts a failure reply too (a model refusal, a lost sign-in). */
export async function chat(label: string): Promise<{ ok: boolean; note: string }> {
  want(existsSync(FILE), "no owner session (first run didn't finish)");
  const s = load();
  let last = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const since = Date.now();
    const made = await owner(s, "POST", "/api/chats", { text: `Hi Aiden, this is an automated check (${label}, attempt ${attempt}). Please reply with one short sentence saying you are here.` });
    want(made.status === 200 && made.json.task, `starting a chat: ${made.status} ${JSON.stringify(made.json)}`);
    const { task, identifier } = made.json as { task: string; identifier: string };
    log(`chat ${identifier} sent (${label}, attempt ${attempt})`);
    for (const until = since + 10 * MIN; Date.now() < until; await sleep(3000)) {
      const r = await owner(s, "GET", `/api/tasks/${task}`).catch((e: Error) => ({ status: 0, json: { why: e.message } }));
      const comments: { kind: string; author: { kind: string }; createdAt: string; body: string; ran?: { id: string } }[] = r.json?.comments ?? [];
      const done = new Set(((r.json?.attempts ?? []) as { id: string; state?: string }[]).filter((a) => a.state === "done").map((a) => a.id));
      const reply = comments.find((c) => c.author?.kind === "agent" && c.kind === "comment" && Date.parse(c.createdAt) >= since - 5000 && c.ran && done.has(c.ran.id));
      if (reply) return { ok: true, note: `${identifier} replied` };
      last = `${identifier}: status ${r.json?.status ?? r.status}, ${comments.length} comments, attempts ${(r.json?.attempts ?? []).map((a: { state?: string }) => a.state).join(",") || "none"}`;
    }
  }
  return { ok: false, note: `no reply: ${last}` };
}

/** Data the update must carry: a chat whose text holds a marker only this run knows. */
export async function seed(): Promise<{ ok: boolean; note: string }> {
  want(existsSync(FILE), "no owner session (first run didn't finish)");
  const s = load();
  const marker = `seed-${randomBytes(9).toString("hex")}`;
  const made = await owner(s, "POST", "/api/chats", { text: `Automated check, no reply needed: remember ${marker}.` });
  want(made.status === 200 && made.json.task, `seeding a chat: ${made.status} ${JSON.stringify(made.json)}`);
  s.seed = { task: made.json.task, marker };
  store(s);
  return { ok: true, note: `${made.json.identifier} holds ${marker.slice(0, 9)}…` };
}

/** The seeded chat is still there with its text, read through a fresh sign-in (so the account and its authenticator survived). */
export async function checkSeed(): Promise<{ ok: boolean; note: string }> {
  want(existsSync(FILE), "no owner session");
  const s = load();
  want(s.seed, "nothing was seeded");
  s.cookie = "";
  const r = await owner(s, "GET", `/api/tasks/${s.seed.task}`);
  if (r.status !== 200) return { ok: false, note: `the seeded chat: ${r.status} ${JSON.stringify(r.json).slice(0, 120)}` };
  return JSON.stringify(r.json).includes(s.seed.marker) ? { ok: true, note: "the seeded chat and its text are intact" } : { ok: false, note: "the seeded chat lost its text" };
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === "first-run" && arg) await firstRun(arg);
    else if (cmd === "chat" && arg) {
      const r = await chat(arg);
      console.log(JSON.stringify(r));
      process.exitCode = r.ok ? 0 : 1;
    } else if (cmd === "seed" || cmd === "check-seed") {
      const r = await (cmd === "seed" ? seed() : checkSeed());
      console.log(JSON.stringify(r));
      process.exitCode = r.ok ? 0 : 1;
    } else { console.error("usage: scenario.ts first-run <setup url> | chat <label> | seed | check-seed"); process.exitCode = 2; }
  } catch (e) {
    console.log(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
  process.exit();
}
