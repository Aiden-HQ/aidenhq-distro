// aidenhq.ai serves the site; get.aidenhq.ai serves the installer as plain text, so `curl -fsSL get.aidenhq.ai | sh` works.
// On `/`, an agent that asks for markdown (Accept: text/markdown, or text/plain without text/html) gets /index.md.
// The installer is the install.sh of the stable channel's newest release (core/stable.json on main, which only graduate-core's
// promote writes; README "get.aidenhq.ai"). A cold cache that can't fetch it serves the last good copy, or nothing.
const REPO = "Aiden-HQ/aidenhq-distro";
const CHANNEL = `https://raw.githubusercontent.com/${REPO}/main/core/stable.json`;
const ASSET = (tag) => `https://github.com/${REPO}/releases/download/${tag}/install.sh`;
// Cache API keys: a fresh copy for a few minutes, and the last good one for when GitHub fails.
const CORE_FRESH = "https://get.aidenhq.ai/.installer/core-fresh";
const CORE_LAST = "https://get.aidenhq.ai/.installer/core-last";
const LINK = '</index.md>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"; type="text/plain"';
// .github/core/names.ts CORE_NAME (this file is served as is, with no bundler).
const CORE_NAME = /^core-\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;

// q-value of a media type in an Accept header (0 when absent; wildcards ignored).
function q(accept, type) {
  for (const part of accept.toLowerCase().split(",")) {
    const [t, ...params] = part.trim().split(";");
    if (t.trim() !== type) continue;
    const p = params.map((s) => s.trim()).find((s) => s.startsWith("q="));
    return p ? Number(p.slice(2)) || 0 : 1;
  }
  return 0;
}
function wantsMarkdown(accept) {
  const html = q(accept, "text/html");
  const md = q(accept, "text/markdown");
  return (md > 0 && md >= html) || (html === 0 && q(accept, "text/plain") > 0);
}

/** A cut core installer baked for exactly `tag` (release-core.yml, .github/core/tag.ts bake); core/install.sh itself has none. */
export function isCutCore(text, tag) {
  return CORE_NAME.test(tag) && text.split("\n").includes(`DEFAULT_RELEASE=${tag}`) && /^RELEASE_SHA256="[0-9a-f]{64}"$/m.test(text)
    && /^RELEASE_COMMIT="[0-9a-f]{40}"$/m.test(text) && text.trimEnd().endsWith('main "$@"');
}

const kept = (text, seconds) => new Response(text, { headers: { "cache-control": `public, max-age=${seconds}` } });

const MAX_BYTES = 1 << 20;
/** The body as text, read while streaming; over `max` bytes is an error, so a hostile or broken origin can't fill memory. */
export async function readCapped(res, max = MAX_BYTES) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`body over ${max} bytes`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

/** A cached copy's text; a failed read is a miss. */
async function cached(cache, key, log) {
  try {
    const hit = await cache.match(key);
    return hit ? await readCapped(hit) : null;
  } catch (e) {
    log("installer-cache-read-failed", { key, error: String(e) });
    return null;
  }
}

/** The core installer: the cached fresh copy, else the channel's newest release's (cached), else the last good core copy; null
 * when none (nothing promoted, or GitHub fails before any copy was kept). A valid fresh installer is served even when the cache
 * can't keep it; every failure and the serving source are logged. */
export async function coreInstaller(cache, get = fetch, log = (event, data) => console.log(JSON.stringify({ event, ...data }))) {
  const fresh = await cached(cache, CORE_FRESH, log);
  if (fresh) {
    log("installer-served", { source: "fresh" });
    return fresh;
  }
  let text = null;
  try {
    const res = await get(CHANNEL);
    const tag = res.ok ? JSON.parse(await readCapped(res)).newest : null;
    if (typeof tag === "string" && CORE_NAME.test(tag)) {
      const asset = await get(ASSET(tag), { redirect: "follow" });
      const body = asset.ok ? await readCapped(asset) : "";
      if (isCutCore(body, tag)) text = body;
      else log("installer-fetch-failed", { tag, status: asset.status });
    } else {
      log("installer-fetch-failed", { status: res.status });
    }
  } catch (e) {
    log("installer-fetch-failed", { error: String(e) });
  }
  if (text !== null) {
    try {
      await Promise.all([cache.put(CORE_FRESH, kept(text, 300)), cache.put(CORE_LAST, kept(text, 30 * 86400))]);
    } catch (e) {
      log("installer-cache-put-failed", { error: String(e) });
    }
    log("installer-served", { source: "github" });
    return text;
  }
  const last = await cached(cache, CORE_LAST, log);
  log("installer-served", { source: last ? "last" : "none" });
  return last;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname.startsWith("get.")) {
      if (url.pathname !== "/" && url.pathname !== "/install.sh") return new Response("Not found\n", { status: 404 });
      const body = await coreInstaller(caches.default);
      if (body === null) return new Response("The installer is unavailable; try again shortly.\n", { status: 502 });
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=300",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (url.pathname !== "/") return env.ASSETS.fetch(req);
    const md = wantsMarkdown(req.headers.get("accept") || "");
    const res = await env.ASSETS.fetch(md ? new Request(new URL("/index.md", url), req) : req);
    const out = new Response(res.body, res);
    if (md) out.headers.set("content-type", "text/markdown; charset=utf-8");
    out.headers.append("vary", "Accept");
    out.headers.set("link", LINK);
    return out;
  },
};
