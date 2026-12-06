// The new-core release line's names (README "New-core releases"). Tags are `core-<YYYY.M.D[.N]>`; a legacy tool must never
// match one: the legacy NAME (.github/release/nightly.mjs, the product's scripts/compiler/release.ts) is anchored at a digit
// or `v`, and release.yml's tag filter starts with `20` or `v20`.
export const CORE_NAME = /^core-\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;
export const CORE_MANIFEST_DIR = "core/releases";
export const SHA40 = /^[0-9a-f]{40}$/;
export const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const ARCHES = ["amd64", "arm64"] as const;

/** `core-Y.M.D`, then `.1`, `.2` … while a tag or a manifest file already has it. */
export function nameFor(day: Date, taken: (name: string) => boolean): string {
  const base = `core-${day.getUTCFullYear()}.${day.getUTCMonth() + 1}.${day.getUTCDate()}`;
  for (let n = 0; ; n++) {
    const name = n ? `${base}.${n}` : base;
    if (!taken(name)) return name;
  }
}

export const manifestPath = (tag: string): string => {
  if (!CORE_NAME.test(tag)) throw new Error(`${JSON.stringify(tag)} is not a core release name`);
  return `${CORE_MANIFEST_DIR}/${tag}.json`;
};
