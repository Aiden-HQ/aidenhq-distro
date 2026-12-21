// Sign release metadata with Sigstore keyless signing (README "Signed release metadata"). Run by .github/workflows/sign-core.yml, whose
// GitHub OIDC identity is the signer the installed updaters trust (product core/src/updater/signed.ts):
//   bun .github/core/sign.ts <file>...          writes <file>.sigstore.json beside each file
//   bun .github/core/sign.ts check <file>...     the bundle beside each file verifies online against the public Sigstore roots and carries
//                                               the file's exact bytes (the same contract the updater checks offline)
// The bundle is a DSSE envelope over an in-toto statement: subject = the file's name and sha256, predicate = {text}, the file's exact
// bytes as a string. The updater fetches only the bundle and takes the manifest from the verified predicate, so what it parses is
// what the workflow signed (a plain stable.json beside it stays for humans, old updaters and these scripts).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { attest, verify } from "sigstore";

export const PREDICATE_TYPE = "https://aidenhq.ai/release-manifest/v1";
const IN_TOTO = "application/vnd.in-toto+json";
/** The identity every installed updater requires (product core/src/updater/signed.ts): this repository's sign-core workflow on main or a
 * core tag, issued by GitHub Actions. */
export const SIGNER = {
  san: /^https:\/\/github\.com\/Aiden-HQ\/aidenhq-distro\/\.github\/workflows\/sign-core\.yml@refs\/(heads\/main|tags\/core-[0-9.]+)$/,
  issuer: "https://token.actions.githubusercontent.com",
};

export const statement = (name: string, bytes: Buffer): Buffer =>
  Buffer.from(JSON.stringify({
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name, digest: { sha256: createHash("sha256").update(bytes).digest("hex") } }],
    predicateType: PREDICATE_TYPE,
    predicate: { text: bytes.toString("utf8") },
  }));

export const bundlePath = (file: string): string => `${file}.sigstore.json`;

async function sign(file: string): Promise<void> {
  const bytes = readFileSync(file);
  if (Buffer.from(bytes.toString("utf8")).compare(bytes) !== 0) throw new Error(`${file} is not UTF-8 text`);
  const bundle = await attest(statement(basename(file), bytes), IN_TOTO, { timeout: 60_000, retry: 3 });
  writeFileSync(bundlePath(file), `${JSON.stringify(bundle)}\n`);
  await check(file);
  console.log(`signed ${file}`);
}

async function check(file: string): Promise<void> {
  const bundle = JSON.parse(readFileSync(bundlePath(file), "utf8"));
  const signer = await verify(bundle, { certificateIssuer: SIGNER.issuer }).catch((e: unknown) => { throw new Error(`${file}: ${(e as Error).message}`); });
  const san = signer?.identity?.subjectAlternativeName ?? "";
  if (!SIGNER.san.test(san)) throw new Error(`${file} is signed by ${san || "nobody"}, not the sign-core workflow on main or a core tag`);
  const st = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString("utf8"));
  const bytes = readFileSync(file);
  const want = statement(basename(file), bytes).toString("utf8");
  if (JSON.stringify(st) !== JSON.stringify(JSON.parse(want))) throw new Error(`${file}'s signed statement is not for this file's bytes`);
}

if (import.meta.main) {
  const [first, ...rest] = process.argv.slice(2);
  const [run, files] = first === "check" ? [check, rest] : [sign, first ? [first, ...rest] : []];
  if (!files.length) { console.error("usage: sign.ts [check] <file>..."); process.exit(2); }
  for (const f of files) await run(f);
}
