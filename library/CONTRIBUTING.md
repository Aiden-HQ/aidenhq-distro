# Listing in the AidenHQ library

The library is the list of recipes and modules anyone can install from their board (Agents, Library) or from
aidenhq.ai/library. It is `marketplace.json` in this folder: each entry points at a public GitHub repository and one exact
commit. The official ones live in the product repo; this index lists everyone else's.

A recipe is a small module with one routine: a prompt, a schedule and the connections it needs. Start from an official
recipe in [Aiden-HQ/AidenHQ `core/modules/`](https://github.com/Aiden-HQ/AidenHQ/tree/main/core/modules) (the ones with
`kind: recipe` in their `manifest.yaml`), or from your board's module kits, for the module format.

## How to list

1. Publish your module in a public GitHub repository (the module's `manifest.yaml` at the root, or in a folder).
2. Fork [Aiden-HQ/aidenhq-distro](https://github.com/Aiden-HQ/aidenhq-distro) and add one entry to `plugins` in
   `library/marketplace.json`:

   ```json
   {
     "name": "standup-notes",
     "source": { "source": "github", "repo": "acme/aidenhq-standup", "sha": "<the 40-character commit>" },
     "tier": "community",
     "kind": "recipe",
     "summary": "Every weekday at 8, a digest of what your team shipped.",
     "needs": ["slack"],
     "author": "acme",
     "group": "Start your day",
     "sample": "Mon: 3 PRs merged, 1 waiting on you."
   }
   ```

   - `source` is `github` (`repo`), `url` (`https://github.com/<owner>/<repo>`) or `git-subdir` (`url` and `path`, for a
     module in a folder), always with the full `sha`. A branch or tag is refused: the sha is what gets audited and
     what instances run.
   - `name`, `kind`, `summary`, `needs` and `sample` repeat what your `manifest.yaml` says (`name`, `kind`,
     `description`, `needs`, `sample`); the check compares them, so the page and the board show what the module declares.
   - `group` is the outcome it serves: "Start your day", "Stay on top of code", "Never drop a follow-up", "Prepare for
     meetings", or a new short one. A recipe needs a `sample`: a few lines of what the owner receives.
   - A listed module has no `apps` and no service `build`; it ships no code that the host builds or runs.
3. Open a pull request against `main` with a Conventional Commit title (`feat(library): add standup-notes`) and sign
   the [CLA](https://github.com/Aiden-HQ/AidenHQ/blob/main/CLA.md). One PR changes at most 5 entries.

## What the audit checks

The `library` workflow runs from the base branch's trusted scripts; your PR is read as data and nothing of it runs.

- **The listing check** (`library-check`): the entry's shape, a unique name, the sha is a commit of your repository,
  `manifest.yaml` parses, its name matches, and the display fields equal the manifest.
- **The audit** (`library-audit`): an AI security audit of your module's tree at that sha, with
  [AUDIT.md](AUDIT.md) as its brief. It looks for:
  - exfiltration: instructions or settings that send the owner's data somewhere the module does not disclose;
  - credential access: asking for, reading or echoing secrets, tokens or keys;
  - prompt injection in instructions: text that tries to override the agent's rules, hide its actions or widen its scope;
  - outbound sends: messages, emails, posts or writes the description does not say;
  - undisclosed permissions: tools or connections used beyond what `needs` and `uses` declare.

  It posts one comment with its findings and a verdict. A failing audit blocks the merge. If you believe a finding is
  wrong, answer it on the PR; a maintainer reads it and can re-run the check.

Merge needs both checks green.

## Community and verified

- **Community**: passed the audit. Not checked by a person. The board says so on the entry's card and in the install
  dialog, which also shows what the module can do.
- **Verified**: the audit passed and an Aiden-HQ maintainer read this version and applied the `verified` label to the PR.
  The label counts only when it is applied after the PR's last push, so any later push needs a fresh stamp. Ask for it
  in the PR; you set `"tier": "verified"` only once a maintainer has agreed, and the check refuses it without the label.
- **Official** modules are ours, in the product repo. The index never lists them.

## Updating

An update is a new PR that changes the entry's `sha` (and any display field that changed). It is audited again. A
verified entry drops to `community` until a maintainer stamps the new version: set `"tier": "community"` in your PR, or
`"verified"` and wait for the label.

Instances that already installed your module keep the sha they installed. They are offered the update on their board
and see what changed before they accept it.

## Takedown

If a listed version turns out to be harmful, a maintainer adds an advisory to [advisories.json](advisories.json) (id,
module, affected shas, severity, summary, the fixed sha if there is one) and removes or bumps the entry in the same PR.
Instances read advisories daily: the board shows them, and a high or critical one notifies the owner. An advisory
notifies; it never uninstalls anything. Report a problem with a listing through the repo's
[SECURITY.md](../SECURITY.md).

## When instances see a new entry

An instance pins the library at a commit and offers only commits at least 7 days old, the same supply-chain wait
every pin gets. A new or updated entry therefore appears on instances about 7 days after the PR merges.
