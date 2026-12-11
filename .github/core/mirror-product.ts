// Every core release has a counterpart on the product repo (README "Releases"): the same tag, title and notes, at the release's
// kernel commit, with the same pre-release / latest state. The distro release is the source of truth, so one run does every job: a
// fresh pre-release, a graduated one, a rejected one (its `graduation: failed` line is in the copied notes) and a backfill.
//   bun .github/core/mirror-product.ts <tag>|all    (DISTRO_TOKEN: reads distro; PRODUCT_TOKEN: the releases App's, contents and
//                                                    workflows: write on the product repo; GITHUB_REPOSITORY)
// Idempotent: a release already there is updated, never duplicated. `all` goes oldest first so the last latest wins.
import { CORE_NAME, compareCore, manifestPath } from "./names.ts";
import { PRODUCT } from "./cut.ts";

type Rel = { tag_name: string; name: string; body: string | null; prerelease: boolean; draft: boolean; html_url: string };
export interface Api {
  /** The distro's published releases (no drafts), every page. */
  distroReleases(): Promise<Rel[]>;
  /** One published distro release as it is now (read just before its write: the list can be stale in a long backfill). */
  distroRelease(tag: string): Promise<Rel>;
  /** The distro's GitHub latest tag, or null. */
  distroLatest(): Promise<string | null>;
  /** The product sha the release's manifest names, read at its own tag. */
  kernel(tag: string): Promise<string>;
  /** The commit a tag on the product repo names, or null when there is no such tag. */
  productTag(tag: string): Promise<string | null>;
  /** The product release of `tag` (its id), or null. */
  productRelease(tag: string): Promise<number | null>;
  /** Create it (the tag is made at `kernel`) or, with an id, update it. */
  write(id: number | null, tag: string, kernel: string, f: { name: string; body: string; prerelease: boolean; latest: boolean }): Promise<void>;
}

export const bodyOf = (r: Pick<Rel, "body" | "html_url">): string => `${(r.body ?? "").trimEnd()}\n\nThis release is also published on the distribution repository: ${r.html_url}\n`;

/** Mirror `r` (a published distro release) onto the product repo; `kernel` is the product sha its manifest names. */
export async function mirror(r: Rel, kernel: string, latest: () => Promise<string | null>, api: Pick<Api, "productTag" | "productRelease" | "write">): Promise<"created" | "updated"> {
  if (!CORE_NAME.test(r.tag_name)) throw new Error(`${r.tag_name} is not a core release`);
  const at = await api.productTag(r.tag_name);
  if (at && at !== kernel) throw new Error(`${PRODUCT} already has a tag ${r.tag_name} on ${at.slice(0, 12)}, not the release's kernel ${kernel.slice(0, 12)}`);
  const id = await api.productRelease(r.tag_name);
  // Latest is read last, right before the write, so a run that waited never moves it back over a newer promotion.
  // Latest only while the distro's latest is this release (which is a full release, even if the list was read just before its
  // promotion): a re-run of an older release never moves it back.
  const isLatest = (await latest()) === r.tag_name;
  await api.write(id, r.tag_name, kernel, { name: r.name, body: bodyOf(r), prerelease: isLatest ? false : r.prerelease, latest: isLatest });
  return id ? "updated" : "created";
}

function ghApi(distro: string, distroToken: string, productToken: string): Api {
  const call = async (repo: string, token: string, path: string, init: RequestInit = {}, allow404 = false) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { ...init, headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "aidenhq-mirror-product", ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) });
    if (allow404 && r.status === 404) return null;
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${repo}/${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  const d = (path: string, allow404 = false) => call(distro, distroToken, path, {}, allow404);
  const p = (path: string, init?: RequestInit, allow404 = false) => call(PRODUCT, productToken, path, init, allow404);
  return {
    async distroReleases() {
      const out: Rel[] = [];
      for (let page = 1; ; page++) {
        const rows = (await d(`releases?per_page=100&page=${page}`)) as Rel[];
        out.push(...rows.filter((x) => !x.draft));
        if (rows.length < 100) return out;
      }
    },
    distroRelease: (tag) => d(`releases/tags/${tag}`),
    distroLatest: async () => (await d("releases/latest", true))?.tag_name ?? null,
    async kernel(tag) {
      const f = await d(`contents/${manifestPath(tag)}?ref=${tag}`);
      const m = JSON.parse(Buffer.from(f.content, "base64").toString("utf8")) as { release: string; kernel: string };
      if (m.release !== tag || !/^[0-9a-f]{40}$/.test(m.kernel)) throw new Error(`${manifestPath(tag)} is not ${tag}'s manifest`);
      return m.kernel;
    },
    async productTag(tag) {
      const ref = await p(`git/ref/tags/${tag}`, {}, true);
      if (!ref) return null;
      // An annotated tag names a tag object, not a commit: peel it.
      return ref.object.type === "tag" ? (await p(`git/tags/${ref.object.sha}`)).object.sha : ref.object.sha;
    },
    async productRelease(tag) {
      return (await p(`releases/tags/${tag}`, {}, true))?.id ?? null;
    },
    async write(id, tag, kernel, f) {
      const body = JSON.stringify({ tag_name: tag, target_commitish: kernel, name: f.name, body: f.body, draft: false, prerelease: f.prerelease, make_latest: String(f.latest) });
      await p(id ? `releases/${id}` : "releases", { method: id ? "PATCH" : "POST", body });
    },
  };
}

if (import.meta.main) {
  const arg = process.argv[2];
  if (!arg) { console.error("usage: mirror-product.ts <tag>|all"); process.exit(2); }
  const api = ghApi(process.env.GITHUB_REPOSITORY ?? "Aiden-HQ/aidenhq-distro", process.env.DISTRO_TOKEN ?? "", process.env.PRODUCT_TOKEN ?? "");
  const tags = (await api.distroReleases()).map((r) => r.tag_name).filter((t) => CORE_NAME.test(t)).sort(compareCore);
  const picked = arg === "all" ? tags : tags.filter((t) => t === arg);
  if (!picked.length) throw new Error(`${arg} is not a published core release on the distribution repository`);
  for (const tag of picked) { const r = await api.distroRelease(tag); console.log(`${r.tag_name}: ${await mirror(r, await api.kernel(tag), api.distroLatest, api)}`); }
}
