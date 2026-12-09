// aidenhq.ai serves the site; get.aidenhq.ai serves the installer as plain text, so `curl -fsSL get.aidenhq.ai | sh` works.
// On `/`, an agent that asks for markdown (Accept: text/markdown, or text/plain without text/html) gets /index.md.
// Which line it installs is the INSTALLER var in wrangler.jsonc (README "get.aidenhq.ai"):
//   legacy: GitHub's latest release's install.sh. latest is the newest graduated legacy release (graduate.yml); core
//           releases never are.
//   core:   the install.sh of the stable channel's newest release (core/stable.json on main, which only graduate-core's
//           promote writes). A cold cache that can't fetch it serves the last good core copy or nothing, never legacy.
const REPO = "Aiden-HQ/aidenhq-distro";
const LATEST = `https://github.com/${REPO}/releases/latest/download/install.sh`;
const CHANNEL = `https://raw.githubusercontent.com/${REPO}/main/core/stable.json`;
const ASSET = (tag) => `https://github.com/${REPO}/releases/download/${tag}/install.sh`;
// Cache API keys: a fresh copy for a few minutes, and the last good one for when GitHub fails; the core line has its own.
const FRESH = "https://get.aidenhq.ai/.installer/fresh";
const LAST = "https://get.aidenhq.ai/.installer/last";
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

/** The core installer: the cached fresh copy, else the channel's newest release's (cached), else the last good core copy; null
 * when none (nothing promoted, or GitHub fails before any copy was kept). */
export async function coreInstaller(cache, get = fetch) {
  const fresh = await cache.match(CORE_FRESH);
  if (fresh) return fresh.text();
  try {
    const res = await get(CHANNEL);
    const tag = res.ok ? (await res.json()).newest : null;
    if (typeof tag === "string" && CORE_NAME.test(tag)) {
      const asset = await get(ASSET(tag), { redirect: "follow" });
      const text = asset.ok ? await asset.text() : "";
      if (isCutCore(text, tag)) {
        await Promise.all([cache.put(CORE_FRESH, kept(text, 300)), cache.put(CORE_LAST, kept(text, 30 * 86400))]);
        return text;
      }
    }
  } catch {
    // GitHub unreachable: the last good copy below.
  }
  const last = await cache.match(CORE_LAST);
  return last ? last.text() : null;
}

/** The legacy installer: the cached fresh copy, else GitHub's latest (cached), else the last good copy; null when none. */
export async function installer(cache, get = fetch) {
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

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname.startsWith("get.")) {
      if (url.pathname !== "/" && url.pathname !== "/install.sh") return new Response("Not found\n", { status: 404 });
      const body = await (env.INSTALLER === "core" ? coreInstaller : installer)(caches.default);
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
