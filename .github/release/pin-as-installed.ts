// Run inside an OLD release's kernel checkout (copied to its kernel/src by upgrade.sh): the pin that release's own updater
// commits to move an instance to a newer release, minus the network checks. Writes the pinned instance.yaml. upgrade.sh exports
// pinText from that checkout's updates.ts when the release keeps it private (product #2734 dropped the export).
//   node kernel/src/pin-as-installed.ts <instance.yaml> <new release file> <release> <distro sha>
import { readFileSync, writeFileSync } from "node:fs";
import YAML from "yaml";
import { resolveRelease } from "../../scripts/compiler/release.ts";
import { followed, pinText } from "./updates.ts";

const [inst, relFile, name, sha] = process.argv.slice(2) as [string, string, string, string];
const text = readFileSync(inst, "utf8");
const file = JSON.parse(readFileSync(relFile, "utf8"));
// followed() is called as that release's updater calls it: on instance.yaml's text since 2026.11.19.2 (it reads the pin owner
// from the text), on the parsed instance before. The other shape reads as "not following", so whichever answers is the one.
if (!(followed(text) ?? followed(YAML.parse(text)))) throw new Error("the old updater doesn't see this instance as following a release");
const next = pinText(text, file, name, sha);
resolveRelease(file, YAML.parse(next));
writeFileSync(inst, next);
console.log(`the installed updater pinned ${name} (product: ${file.kernel})`);
