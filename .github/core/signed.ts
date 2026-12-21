// The signed-metadata format shared by sign.ts (which signs) and promote.ts (which checks the bundle it commits is for the text it
// computed). No dependencies: the cryptography is sign.ts's and the installed updater's (product core/src/updater/signed.ts).
import { createHash } from "node:crypto";

export const PREDICATE_TYPE = "https://aidenhq.ai/release-manifest/v1";
export const IN_TOTO = "application/vnd.in-toto+json";
export const bundlePath = (file: string): string => `${file}.sigstore.json`;

/** The in-toto statement signed for a file: its name and sha256 as the subject, its exact text as the predicate. */
export const statement = (name: string, bytes: Buffer): Buffer =>
  Buffer.from(JSON.stringify({
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name, digest: { sha256: createHash("sha256").update(bytes).digest("hex") } }],
    predicateType: PREDICATE_TYPE,
    predicate: { text: bytes.toString("utf8") },
  }));

/** The text a bundle's statement carries for `name` (null when it is not a statement for that file). The signature is not checked
 * here: sign.ts verified it when the bundle was made. */
export function signedText(bundle: string, name: string): string | null {
  try {
    const st = JSON.parse(Buffer.from(JSON.parse(bundle).dsseEnvelope.payload, "base64").toString("utf8"));
    const text: unknown = st.predicate?.text;
    const ok = st.subject?.[0]?.name === name && st.predicateType === PREDICATE_TYPE && typeof text === "string" && st.subject[0].digest?.sha256 === createHash("sha256").update(text).digest("hex");
    return ok ? (text as string) : null;
  } catch {
    return null;
  }
}
