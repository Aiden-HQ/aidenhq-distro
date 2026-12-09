// The new-core release line's names (README "New-core releases"). Tags are `core-<YYYY.M.D[.N]>`; a legacy tool must never
// match one: the legacy NAME (.github/release/nightly.mjs, the product's scripts/compiler/release.ts) is anchored at a digit
// or `v`, and release.yml's tag filter starts with `20` or `v20`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CORE_NAME = /^core-\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;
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

/** The newest release in `dir` (a checkout's core/releases) whose manifest says `"checkpoint": true`, or null; with `before`, only those
 * strictly earlier than it. This is the one place a checkpoint is declared: the release that ships the cutover marks itself, and every
 * later release is cut with it as `min_from`. */
export function checkpointIn(dir: string, before?: string): string | null {
  let floor: string | null = null;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const m = JSON.parse(readFileSync(join(dir, f), "utf8")) as { release?: string; checkpoint?: unknown };
    if (m.checkpoint === true && typeof m.release === "string" && CORE_NAME.test(m.release) && (before === undefined || compareCore(m.release, before) < 0) && (floor === null || compareCore(m.release, floor) > 0)) floor = m.release;
  }
  return floor;
}
