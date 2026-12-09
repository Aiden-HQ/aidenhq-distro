// aidenhq.ai serves the site; get.aidenhq.ai serves the installer as plain text, so `curl -fsSL get.aidenhq.ai | sh` works.
// On `/`, an agent that asks for markdown (Accept: text/markdown, or text/plain without text/html) gets /index.md.
// New installs get the newest graduated core release's install.sh (README "New-core graduation"): release-core.yml publishes
// every core cut as a pre-release, and graduate-core.yml promotes one (a full release, never GitHub's "latest") only after a fresh
// install of it and an update to it from the previous core release passed. It is picked by name (`core-*`, the newest by
// compareCore), never by GitHub's "latest", which stays a legacy release for the legacy updaters that read it. Until a core
// release is promoted, it serves the legacy line's latest graduated install.sh, as before.
const REPO = "Aiden-HQ/aidenhq-distro";
const LATEST = `https://github.com/${REPO}/releases/latest/download/install.sh`;
const RELEASES = (page) => `https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`;
const ASSET = (tag) => `https://github.com/${REPO}/releases/download/${tag}/install.sh`;
// Cache API keys: a fresh copy for a few minutes, and the last good one for when GitHub fails; the core line has its own.
const FRESH = "https://get.aidenhq.ai/.installer/fresh";
const LAST = "https://get.aidenhq.ai/.installer/last";
const CORE_FRESH = "https://get.aidenhq.ai/.installer/core-fresh";
const CORE_LAST = "https://get.aidenhq.ai/.installer/core-last";
const LINK = '</index.md>; rel="alternate"; type="text/markdown", </llms.txt>; rel="describedby"; type="text/plain"';
// .github/core/names.ts CORE_NAME and compareCore (this file is served as is, with no bundler).
const CORE_NAME = /^core-\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;
export function compareCore(a, b) {
  const [x, y] = [a, b].map((s) => s.replace(/^core-/, "").split(".").map(Number));
  for (let i = 0; i < 4; i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return Math.sign(d); }
  return 0;
}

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

/** A cut legacy installer: release.yml bakes its release, the release file's sha256 and the distro commit in; the repo's copy has none. */
export function isCut(text) {
  return /^DEFAULT_RELEASE=v?\d{4}\.\d{1,2}(\.\d+){0,2}$/m.test(text) && /^RELEASE_SHA256="[0-9a-f]{64}"$/m.test(text)
    && /^RELEASE_COMMIT="[0-9a-f]{40}"$/m.test(text) && text.trimEnd().endsWith('main "$@"');
}
/** A cut core installer baked for exactly `tag` (release-core.yml, .github/core/tag.ts bake); core/install.sh itself has none. */
export function isCutCore(text, tag) {
  return CORE_NAME.test(tag) && text.split("\n").includes(`DEFAULT_RELEASE=${tag}`) && /^RELEASE_SHA256="[0-9a-f]{64}"$/m.test(text)
    && /^RELEASE_COMMIT="[0-9a-f]{40}"$/m.test(text) && text.trimEnd().endsWith('main "$@"');
}

const kept = (text, seconds) => new Response(text, { headers: { "cache-control": `public, max-age=${seconds}` } });

/** The newest promoted core release (published, not a pre-release, a `core-*` name), every page; null when there is none. */
export async function newestCore(get, token) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "aidenhq-site" };
  if (token) headers.authorization = `Bearer ${token}`;
  let best = null;
  for (let page = 1; page <= 20; page++) {
    const res = await get(RELEASES(page), { headers });
    if (!res.ok) throw new Error(`releases page ${page}: ${res.status}`);
    const rows = await res.json();
    for (const r of rows) if (!r.draft && !r.prerelease && CORE_NAME.test(r.tag_name) && (!best || compareCore(r.tag_name, best) > 0)) best = r.tag_name;
    if (rows.length < 100) return best;
  }
  return best;
}

/** The core installer to serve: the cached fresh copy, else the newest promoted core release's (cached), else the last good core
 * copy when GitHub fails; null when no core release is promoted (or none was ever served and GitHub fails). */
export async function coreInstaller(cache, get = fetch, token) {
  // An empty fresh copy caches "no core release promoted" for as long, so the API is asked once per few minutes either way.
  const fresh = await cache.match(CORE_FRESH);
  if (fresh) return (await fresh.text()) || null;
  let failed = false;
  try {
    const tag = await newestCore(get, token);
    if (tag) {
      const res = await get(ASSET(tag), { redirect: "follow" });
      const text = res.ok ? await res.text() : "";
      if (isCutCore(text, tag)) {
        await Promise.all([cache.put(CORE_FRESH, kept(text, 300)), cache.put(CORE_LAST, kept(text, 30 * 86400))]);
        return text;
      }
      failed = true;
    } else await cache.put(CORE_FRESH, kept("", 300));
  } catch {
    failed = true;
  }
  // GitHub failed: the last good core copy. No core release promoted: none (the legacy line serves).
  const last = failed ? await cache.match(CORE_LAST) : undefined;
  return last ? last.text() : null;
}

/** The legacy installer: the cached fresh copy, else GitHub's latest (cached), else the last good copy; null when none. */
export async function legacyInstaller(cache, get = fetch) {
  const fresh = await cache.match(FRESH);
  if (fresh) return fresh.text();
  try {
    const res = await get(LATEST, { redirect: "follow" });
    const text = res.ok ? await res.text() : "";
    if (isCut(text)) {
      await Promise.all([cache.put(FRESH, kept(text, 300)), cache.put(LAST, kept(text, 30 * 86400))]);
      return text;
    }
  } catch {
    // GitHub unreachable: the last good copy below.
  }
  const last = await cache.match(LAST);
  return last ? last.text() : null;
}

/** What get.aidenhq.ai serves: the newest graduated core installer, else (no core release promoted yet) the legacy one. */
export async function installer(cache, get = fetch, token) {
  return (await coreInstaller(cache, get, token)) ?? legacyInstaller(cache, get);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname.startsWith("get.")) {
      if (url.pathname !== "/" && url.pathname !== "/install.sh") return new Response("Not found\n", { status: 404 });
      const body = await installer(caches.default, fetch, env.GITHUB_READ_TOKEN);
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
