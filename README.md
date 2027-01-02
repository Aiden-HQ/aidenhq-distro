# AidenHQ

**Powerful agents, made easy.**

AidenHQ is the open-source Agent OS for building the most powerful agents. Describe who you need in a sentence and get
an AI teammate that works 24/7. Or install agents someone else built, just like apps. Website:
**[aidenhq.ai](https://aidenhq.ai)**.

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

One line on a fresh Ubuntu 24.04, Ubuntu 26.04 or Debian 13 server, or a Mac; it installs Docker, Node and Bun itself. Using Claude Code, Codex or
another coding agent? Paste: `Set up AidenHQ on my server by following https://aidenhq.ai/prompt.md`.

## What you get

- **Install agents like apps.** Start with Aiden, your chief of staff: it cuts the noise in your Slack, email and
  meetings, turns what needs you into action items and follows up. Add Ship (pull requests to merged), Maintainer
  (issues to merged fixes), code review, a security team and more, or publish your own for others.
- **Build agents without code.** Describe the job in a sentence. The Agent Architect writes the agent, gives it tools,
  tries it on real work and adds it to your team.
- **AI teammates that work 24/7, together.** Agents wake on schedules and events, hand work to each other, review each
  other, and Fleet Steward keeps the whole team running.
- **Teammates you can trust with real work.** Each agent has its own computer and only the tools you allow; a grader and
  a second AI check its work; anything that matters waits for your tap; spend is capped per agent, task and day.

More on [aidenhq.ai](https://aidenhq.ai): [how it works](https://aidenhq.ai/product/),
[approvals and safety](https://aidenhq.ai/product/#safety), the [library](https://aidenhq.ai/library/) and the
[install guide](https://aidenhq.ai/install/). The product itself lives in
[Aiden-HQ/AidenHQ](https://github.com/Aiden-HQ/AidenHQ); this repo is how it reaches a server: the installer, the
website (source in [`site/`](site/)) and the release manifests.

## One line to install

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

The installer checks your server, fetches a tested release of AidenHQ (the kernel and its official modules) pinned by
one commit, verifies it, and hands you to setup. Aiden says hello on your board when it's ready.


## About this repo

This repo is the distribution of AidenHQ: how you get a tested set of the kernel and modules onto a server. The legacy release
line (the `releases/` manifests, its installer, nightly and graduation) lives on the [`legacy`](https://github.com/Aiden-HQ/aidenhq-distro/tree/legacy)
branch for history; its published releases and tags stay as they are.

| Repo | What it holds |
|---|---|
| [AidenHQ](https://github.com/Aiden-HQ/AidenHQ) | The kernel, the board, the updater and, in `core/modules/`, the official modules. |
| aidenhq-distro (this repo) | The installer, the website and the release manifests. |

| Path | What it is |
|---|---|
| `core/install.sh` | The installer `curl -fsSL https://get.aidenhq.ai \| sh` runs: checks the host, verifies the manifest and the updater by sha256, hands over to `aidenhq-updater install`. `core/test.sh` tests it offline. See [INSTALL.md](INSTALL.md). |
| `core/releases/` | One manifest per release, `core/releases/core-<name>.json`. |
| `core/stable.json` | The stable channel installed updaters read. |
| `core/*.sigstore.json` | The Sigstore bundle beside `core/stable.json` and each `core/releases/<name>.json`: what installed updaters fetch and verify (see "Signed release metadata"). |
| `installer/cloud/` | The cloud one-click script the [cloud install guide](https://aidenhq.ai/install/cloud/) fills in. |
| `library/` | The library index: third-party modules and recipes listed by pull request ([library/CONTRIBUTING.md](library/CONTRIBUTING.md)). |
| `site/` | The aidenhq.ai website (static files, `llms.txt`, `prompt.md`). |
| `web/`, `wrangler.jsonc` | The Cloudflare Worker that serves `install.sh` at get.aidenhq.ai and the site. |

### Releases

A release pins one product commit, `kernel` (a commit of AidenHQ on its `main`), with the prebuilt images by digest, the updater
binaries by digest, its `notes` and, on the published copy, the `tested` stamp:

- Tags are `core-<YYYY.M.D[.N]>` (`core-2026.12.20`, a day's second cut `core-2026.12.20.1`); names compare part by part as numbers.
  A legacy updater never sees one: it lists only legacy names (`^v?\d{4}…`).
- [`release-core.yml`](.github/workflows/release-core.yml) is dispatched on main (`kernel` = a product main sha with `ci-required`
  green), by hand or by `core-nightly.yml` and `core-weekly.yml`. The cut also writes `module_api`, the product's `core/sdk/package.json` version at `kernel`, which installed
  kernels check their own local and third-party modules against before they take the release.
- **Stage 1** builds the `aidenhq` image and each official service image (`ghcr.io/aiden-hq/aidenhq-<name>-adapter`, the apps gate,
  the agent computer and the rest the product's `core/` Dockerfiles define; amd64 and arm64), their digests joining the manifest's
  `images`, and the updater binaries; beside them it runs the product's release tiers (`Aiden-HQ/AidenHQ`
  `.github/workflows/tiers.yml`, pinned to a product commit, run at `kernel`), writes the release notes (below) and runs the
  telemetry gate: [`.github/core/telemetry-gate.ts`](.github/core/telemetry-gate.ts) posts the product's example of every
  telemetry kind at `kernel` (`core/src/kinds/telemetry-examples.ts`) to the live receiver's dry-run endpoint
  (`https://telemetry.aidenhq.ai/v1/check`, which stores nothing) and fails on any refusal, so no release sends a kind the
  receiver does not know. Only when all builds, tiers and the gate pass does it write `core/releases/core-<name>.json` through the releases App, tag it and dispatch stage 2 on the
  tag. The App (`PRODUCT_RELEASE_APP_ID`, `PRODUCT_RELEASE_APP_KEY` in the `releases` environment, main only) is the one automated
  bypass of the main ruleset; the tag and the dispatch use `GITHUB_TOKEN`.
- **Stage 2** verifies the tag, stamps `tested`, bakes `core/install.sh` and publishes a **pre-release** with `make_latest: "false"`,
  then checks that GitHub's latest is still the stable channel's newest. Its last
  job dispatches graduation. A run that fails before publishing deletes its draft and tag and opens an issue, which the next release
  to publish closes; the name is used up.
- **Every core release has a counterpart on the product repo** (`Aiden-HQ/AidenHQ` releases): the same tag at the release's kernel
  commit, the same title and notes plus a link back here, the same pre-release / latest state. [`mirror-product.yml`](.github/workflows/mirror-product.yml)
  ([`mirror-product.ts`](.github/core/mirror-product.ts), through the releases App, which needs contents and workflows: write on the
  product repo) is dispatched after publish (a pre-release) and again after graduation promotes or rejects it (a full release and
  the product's latest; the `graduation: failed` note). It copies the distro release's state, so a re-run updates and never duplicates.
  By hand: Run workflow with a tag, or `all` to backfill every published core release, oldest first.
- Published releases are mirrored by digest to Polygon's Artifact Registry for hosted AidenHQ ([`mirror-ar.yml`](.github/workflows/mirror-ar.yml),
  dispatched after publish, or by hand) through Workload Identity Federation, with no secret. It needs the repo variables
  `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT` and `AR_REPOSITORY`; without them it succeeds and logs that it skipped.

### The daily cut

[`core-nightly.yml`](.github/workflows/core-nightly.yml) runs at 18:00 UTC (and by hand, with `dry_run` to only decide).
[`.github/core/nightly.ts`](.github/core/nightly.ts) skips, with the reason in the step summary, while a `release-core` run is queued
or in progress. Otherwise it walks product main's newest 30 commits, head first, and takes the first whose `ci-required` completed
green (the head is often still in CI; a pending or failed commit is walked past). It stops and skips the day on reaching a commit any
core release was already cut from (never the same kernel twice, since a second build would clobber its image digests). It then
dispatches `release-core.yml` with that sha, `upgrade: auto` and the product's commit subjects since the newest core release as the
fallback notes. It has no signal for a product `main` that is half-merged across a contract change: hold it with
`gh workflow disable core-nightly.yml -R Aiden-HQ/aidenhq-distro` while one lands.

**The weekly security rebuild.** Every image build passes the ISO week as `SECURITY_REFRESH` (the product's Dockerfiles apply the
distro's security upgrades in a layer that reads it), so the build cache cannot serve a previous week's upgrade layer.
`core-weekly.yml` (Mondays, or by hand) cuts the stable newest's own product code again through the same cut, which graduates and
promotes like any release; it skips while a newer cut waits or nothing is promoted yet.

### Release notes

Stage 1's `notes` job ([`.github/core/changelog.ts`](.github/core/changelog.ts)) lists the product PRs merged between the newest core
cut's kernel and this one's and makes one tool-free call to `~deepseek/deepseek-flash-latest` (the `GRADUATE_OPENROUTER_KEY`
secret, seen by that job only) that writes the changelog: an intro paragraph, the 1 to 4 most important changes as highlights, then
New, Improved and Fixed items ranked by how much they matter to a user, and one Under the hood paragraph. The manifest's `notes`
(the updater's list) are derived from it: highlight titles, then `New:`, `Improved:` and `Fixed:` items and one `Under the hood:`
line. The rendered changelog, with a link to every product change since the stable channel's newest, becomes the release body; stage
2 adds the install line and the tested run. PR text is untrusted data: the answer only becomes plain text fields
([`notes.mjs`](.github/core/notes.mjs) strips links and control characters and escapes every field), and the `cut` job, which holds
the App token, checks the notes job's file again. The job runs beside the builds, off the critical path. Any failure keeps the
dispatched notes and warns in the step summary; a cut with no new PRs (a weekly rebuild) keeps them without a warning.

### Signed release metadata

Installed updaters trust one identity: the [`sign-core.yml`](.github/workflows/sign-core.yml) workflow of this repository (GitHub OIDC,
Sigstore keyless; the product's ADR 0043). They fetch only `<file>.sigstore.json`, verify it offline against an embedded Sigstore root, and
take the file from the verified bundle; a missing or wrongly signed bundle is refused and nothing installs. The plain `.json` files stay for
humans, older updaters and these scripts. `release-core` signs the cut manifest (the `manifest` and `sign` jobs, committed with it) and
`graduate-core` signs the channel it promotes (`promote.ts plan`, `sign`, then `promote.ts` commits bundle then channel). To sign every
release that has no bundle yet, run `sign-core` by hand on main (**Run workflow**): it signs and commits the missing bundles. The scripts are
[`sign.ts`](.github/core/sign.ts) and [`signed.ts`](.github/core/signed.ts).

### The stable channel

[`core/stable.json`](core/stable.json) on main: `{ "newest": <release> | null, "stops": [<release>, …] }`. Installed updaters take
only what it names (the product's `docs/design/core-releases.md`: the channel, the manifest read from `core/releases/<name>.json` on
main, and the binaries and images it pins are the contract every install depends on). Promotion
([`.github/core/promote.ts`](.github/core/promote.ts), from `graduate-core.yml`; it needs a result naming the tag with
`passed: true`) is its only writer:

- It makes the release `newest`. The release it needs first (`min_from`) joins `stops` when the channel never listed it (the first
  promotion) or is about to stop listing it (the old `newest`), and a release marked `checkpoint` is a stop itself.
- It refuses a release older than `newest`, one a host could not reach (`select` in `promote.ts` is the updater's own rule: a host
  takes every stop on its way and only a release whose `min_from` it has reached), and one whose kernel does not descend from
  `newest`'s.
- It then makes the release a full release and **GitHub's latest**. No updater reads latest: legacy updaters list only legacy-named
  tags, and core updaters from before the channel take only a graduated release whose `min_from` they have reached, which no release
  after the `core-2026.12.10.22` stop gives them. A re-run once the channel names the release only flips latest again.
- **Retention** (product rule `[R:core.release-stops]`): every release the channel lists keeps its release, assets and images, and
  a stop keeps them forever. Never delete a release, tag or asset that a host may still read: that includes every legacy release
  (legacy updaters read `releases/<name>.json` at each release's own tag, and its published asset).
- **Kept for updaters from before the channel:** they check the `tested` stamp, the tag run's `verify`/`publish`/`latest` jobs,
  `ci-required` on the kernel and product ancestry on an explicit update.
- **Stops:** a release that no host may skip is dispatched with `checkpoint: true`: the release that ships the legacy cutover, or
  the last release that still carries the full migration history before a baseline squash. `min_from` is never typed: `cut.ts`
  fills every later release's `min_from` with the newest stop, and the tag stage holds a hand-made tag to the same rule. A later cut
  refuses to go on while the newest stop is not a published release (a cut that failed after its manifest landed): delete that
  manifest in a pull request, then cut again.

### Graduation

`graduate-core.yml` tests one pre-release the way users meet it. Stage 2 dispatches it on main with the exact tag (a second dispatch
for a tag the channel already has selects nothing), and a person can dispatch it by hand the same way. A pass promotes the release;
a missing or inconclusive check never does. It runs on fresh GitHub-hosted Ubuntu 24.04 runners with no token (the only secret is
the spend-capped `GRADUATE_OPENROUTER_KEY`):

- **fresh**: the candidate's own published `install.sh`, `--exposure local`, as a new user runs it; then first run over HTTP
  through the printed setup link, health and one chat with Aiden that must get a reply.
- **upgrade**: the distro's base tools brought current (as an existing host's unattended-upgrades keep them), the baseline the
  same way (the channel's newest), then the installed updater's own move to the candidate
  (`aidenhq-updater update <tag>`), health on the candidate and a chat reply.

Every expected check must run and pass (`.github/core/graduate.ts` `EXPECTED`). Only a candidate check that ran and said no rejects
(`graduation: failed <run>` in its release body, which `select` refuses until the line is deleted); a baseline failure, a step cut
short or a missing check is retried. The same scripts run by hand on any fresh Ubuntu 24.04 server with passwordless sudo:
`bash .github/core/graduate-host.sh run <candidate> [<baseline>]` (Bun on PATH; `OPENROUTER_KEY` for the chat).

### get.aidenhq.ai

The Worker ([`web/worker.js`](web/worker.js)) serves the `install.sh` of the stable channel's `newest` (`core/stable.json` on main),
and only a copy baked for exactly that tag (`DEFAULT_RELEASE`, the manifest's sha256 and the distro commit), as `text/plain`. Each
copy is cached for five minutes, and the last good copy is kept for when GitHub fails; with neither it answers 502. A promotion
changes what it serves with no site deploy. A legacy server that re-runs it gets the core installer, which moves the legacy host onto the
core itself (through the cutover release that imports what it runs) and goes on to the release (INSTALL.md "Re-runs, updates and logs").

### Test locally

```sh
sh core/test.sh && sh web/build.sh && bun test ./.github/core/ ./web/worker.test.mjs
```

### Licence

MIT, see [LICENSE](LICENSE). The kernel is AGPL-3.0-only; the kernel's and the official modules' licences are in
[AidenHQ](https://github.com/Aiden-HQ/AidenHQ).

### Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
