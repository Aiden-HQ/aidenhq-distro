// The one validator for a core release manifest: cut.ts runs it on what it is about to write, tag.ts on the file at the tag, so a
// hand-made tag cannot skip a check a normal cut applies. Checks that need the network (kernel on main, the image's schema) stay in cut.ts.
import { ARCHES, CORE_NAME, DIGEST, SHA40, compareCore } from "./names.ts";

export const IMAGE_REPO = "ghcr.io/aiden-hq/aidenhq";
/** Upstream images every release pins by digest (the compose topology: Postgres, Caddy, and cloudflared in cloudflare mode). */
export const REQUIRED_PINS = ["postgres", "caddy", "cloudflared"] as const;
const REF = /^[a-z0-9.-]+(:\d+)?(\/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$/;

export type CoreManifest = {
  release: string; format: 1; kernel: string; images: Record<string, string>; foreign: Record<string, unknown>;
  updater: Record<string, string>; schema: number; min_from: string | null; upgrade: "auto" | "manual"; notes: string[];
  /** Only ever `true`: this release ships the legacy cutover. Every later release is cut with it as its `min_from`. */
  checkpoint?: true;
  /** The legacy product sha this release's importer reads (`legacy_sha`): a legacy install whose product is exactly this sha cuts over to it. */
  legacy?: string;
  /** The module API the release's kernel provides (the product's `MODULE_API`): installed kernels check their own modules against it. */
  module_api?: string;
};

/** Throws on the first thing wrong; returns the manifest typed. `tested` is not part of a cut manifest (see tag.ts). */
export function validateManifest(m: unknown): CoreManifest {
  const x = m as Partial<CoreManifest> | null;
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("the manifest is not a JSON object");
  if (typeof x.release !== "string" || !CORE_NAME.test(x.release)) throw new Error(`release ${JSON.stringify(x.release)} is not core-<YYYY.M.D[.N]>`);
  if (x.format !== 1) throw new Error("format must be 1");
  if (typeof x.kernel !== "string" || !SHA40.test(x.kernel)) throw new Error("kernel is not a full 40-hex product sha");
  const images = x.images ?? {};
  for (const [k, v] of Object.entries(images)) if (typeof v !== "string" || !REF.test(v)) throw new Error(`images.${k} is not a name@sha256:<digest> reference`);
  if (!images.aidenhq?.startsWith(`${IMAGE_REPO}@`)) throw new Error(`images.aidenhq must be ${IMAGE_REPO}@sha256:<digest>`);
  for (const [k, v] of Object.entries(images)) if (k !== "aidenhq" && v.startsWith(`${IMAGE_REPO}@`)) throw new Error(`images.${k} reuses the aidenhq image`);
  for (const k of REQUIRED_PINS) if (!images[k]) throw new Error(`images.${k} (a pinned upstream digest) is missing`);
  if (!x.foreign || typeof x.foreign !== "object" || Array.isArray(x.foreign)) throw new Error("foreign must be an object");
  for (const a of ARCHES) if (!DIGEST.test(x.updater?.[`linux-${a}`] ?? "")) throw new Error(`updater.linux-${a} is missing or not a sha256 digest`);
  if (Object.keys(x.updater ?? {}).length !== ARCHES.length) throw new Error("updater names an architecture the release does not build");
  if (!Number.isInteger(x.schema) || (x.schema as number) < 0) throw new Error("schema must be a non-negative integer");
  if (x.upgrade !== "auto" && x.upgrade !== "manual") throw new Error(`upgrade must be auto or manual, not ${String(x.upgrade)}`);
  if (x.min_from !== null && (typeof x.min_from !== "string" || !CORE_NAME.test(x.min_from) || compareCore(x.min_from, x.release) >= 0)) throw new Error("min_from must be null or a core release strictly earlier than this one");
  if (x.checkpoint !== undefined && x.checkpoint !== true) throw new Error("checkpoint is true or absent");
  if (x.legacy !== undefined && (typeof x.legacy !== "string" || !SHA40.test(x.legacy))) throw new Error("legacy is a full 40-hex product sha or absent");
  if (!Array.isArray(x.notes) || x.notes.some((n) => typeof n !== "string")) throw new Error("notes must be a list of strings");
  if (x.module_api !== undefined && (typeof x.module_api !== "string" || !/^\d+\.\d+\.\d+$/.test(x.module_api))) throw new Error("module_api is MAJOR.MINOR.PATCH or absent");
  return x as CoreManifest;
}

/** The stop rule: a release after the newest stop (`floor`) declares exactly that stop as its `min_from`, and one before any stop declares
 * none: `cut.ts` derives it, so a hand-made tag cannot be another way to author it. Null: it holds. */
export function checkpointProblem(m: Pick<CoreManifest, "release" | "min_from">, floor: string | null): string | null {
  if (floor !== null && compareCore(m.release, floor) <= 0) return null;
  if (m.min_from !== floor) return floor === null ? `${m.release} follows no stop: its min_from must be null` : `${m.release} follows the stop ${floor}: its min_from must be ${floor}`;
  return null;
}
