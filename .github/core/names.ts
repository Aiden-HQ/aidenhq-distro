// The release line's names (README "Releases"). Tags are `core-<YYYY.M.D[.N]>`; a legacy tool must never match one: the legacy
// NAME (below; the legacy product's scripts/compiler/release.ts) is anchored at a digit or `v`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CORE_NAME = /^core-\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;
/** A legacy release name (`2026.11.18`, `v2026.12.10.1`): what legacy updaters list. GitHub's latest stays one forever (the bridge). */
export const LEGACY_NAME = /^v?\d{4}\.\d{1,2}(\.\d+){0,2}$/;
export const CORE_MANIFEST_DIR = "core/releases";
/** The stable channel installed core updaters read (product docs/design/core-releases.md): only promote.ts writes it. */
export const CHANNEL = "core/stable.json";
export const SHA40 = /^[0-9a-f]{40}$/;
export const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const ARCHES = ["amd64", "arm64"] as const;

/** `core-Y.M.D`, then `.1`, `.2` … while a tag, a manifest file or a release (a draft too) already has it. */
export async function nameFor(day: Date, taken: (name: string) => Promise<boolean> | boolean): Promise<string> {
  const base = `core-${day.getUTCFullYear()}.${day.getUTCMonth() + 1}.${day.getUTCDate()}`;
  for (let n = 0; ; n++) {
    const name = n ? `${base}.${n}` : base;
    if (!(await taken(name))) return name;
  }
}

/** Order of two core names, part by part as numbers (core-2026.12.20 < core-2026.12.20.1 < core-2026.12.21). */
export function compareCore(a: string, b: string): number {
  const [x, y] = [a, b].map((s) => s.replace(/^core-/, "").split(".").map(Number));
  for (let i = 0; i < 4; i++) { const d = (x![i] ?? 0) - (y![i] ?? 0); if (d) return Math.sign(d); }
  return 0;
}

export const manifestPath = (tag: string): string => {
  if (!CORE_NAME.test(tag)) throw new Error(`${JSON.stringify(tag)} is not a core release name`);
  return `${CORE_MANIFEST_DIR}/${tag}.json`;
};

/** The newest required stop in the checkout `root` (strictly earlier than `before`, when given), or null: a release whose manifest
 * says `"checkpoint": true` (the one flag an author sets, on a release that ships a cutover or a baseline squash), or a stop the stable
 * channel lists (core/stable.json: where a stop is recorded for a release cut before the flag was honoured, since a published manifest
 * is never edited). Every release after it is cut with it as `min_from`: this is the only place `min_from` comes from. */
export function stopIn(root: string, before?: string): string | null {
  const dir = join(root, CORE_MANIFEST_DIR);
  const found: string[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const m = JSON.parse(readFileSync(join(dir, f), "utf8")) as { release?: string; checkpoint?: unknown };
    if (m.checkpoint === true && typeof m.release === "string") found.push(m.release);
  }
  const channel = join(root, CHANNEL);
  if (existsSync(channel)) found.push(...((JSON.parse(readFileSync(channel, "utf8")) as { stops?: string[] }).stops ?? []));
  return found.filter((r) => CORE_NAME.test(r) && (before === undefined || compareCore(r, before) < 0)).sort(compareCore).at(-1) ?? null;
}
