# AidenHQ

**Powerful agents, made easy.**

AidenHQ is the open-source Agent OS for building the most powerful agents. Describe who you need in a sentence and get
an AI teammate that works 24/7. Or install agents someone else built, just like apps. Website:
**[aidenhq.ai](https://aidenhq.ai)**.

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

One line on a fresh Ubuntu or Debian server, or a Mac; it installs Docker, Node and Bun itself. Using Claude Code, Codex or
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

More on [aidenhq.ai](https://aidenhq.ai): [agents](https://aidenhq.ai/agents/), [apps](https://aidenhq.ai/apps/),
[approvals and safety](https://aidenhq.ai/safety/), [integrations](https://aidenhq.ai/integrations/) and the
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

This repo is the distribution of AidenHQ: how you get a tested set of the kernel and modules onto a server.

| Repo | What it holds |
|---|---|
| [AidenHQ](https://github.com/Aiden-HQ/AidenHQ) | The kernel, runner, board, setup scripts and, in `modules/`, the official modules. |
| aidenhq-distro (this repo) | The installer, the website and the release manifests. |

| Path | What it is |
|---|---|
| `install.sh` | The installer `curl -fsSL https://get.aidenhq.ai \| sh` runs. See [INSTALL.md](INSTALL.md). |
| `installer/` | `test.sh`, an offline test of the installer's release checks (`sh installer/test.sh`, needs only POSIX sh and git). `RESEARCH.md` has the design notes. |
| `releases/` | One manifest per release, for example `releases/2026.11.json`. |
| `site/` | The aidenhq.ai website (static files, `llms.txt`, `prompt.md`). |
| `web/`, `wrangler.jsonc` | The Cloudflare Worker that serves `install.sh` at get.aidenhq.ai and the site. |

### Releases

A release manifest pins one product commit, `kernel`: a commit of AidenHQ on its `main`, holding the kernel and the
official modules (`modules/`). Beside it are the prebuilt `images` by digest, the `notes` and, once published, the
`tested` stamp. There is no `marketplace` or `modules` entry: third-party modules stay the instance's own marketplaces in
`instance.yaml`. The installer fetches that exact commit, verifies it, and refuses a manifest whose sha256 does not
match the one baked into the tagged `install.sh`. A manifest without a real sha is not cut yet and the installer refuses
it. The 2026.11 to 2026.11.2 manifests are the older two-repo shape and stay as they were cut.

After install, an instance updates itself to each new graduated release (the product's `kernel/src/updates.ts`, below):
one instance commit moves `product:` and `release:`. Running the installer again on an existing install does the same through setup,
and drops the instance's obsolete `aidenhq` marketplace entry in that commit; other marketplaces stay.

### Nightly releases

Releases are named by their cut date (`2026.11.18`, UTC). A second cut on the same day is `2026.11.18.1`, then `.2`.
Names compare part by part as numbers, so `2026.11.2` < `2026.11.18` < `2026.11.18.1` < `2026.11.19`. A kernel that
predates four-part names ignores a day's second cut and takes the next day's release.

**The `v` names and the bridge.** Once GitHub's latest release is one whose kernel reads `v` names (its
`scripts/compiler/release.ts` `NAME`), every cut is named `v2026.12.20` (`v2026.12.20.1`, …), by the nightly
(`tagPrefix`) and by a hand cut alike (`release.yml` refuses the other format). Every `v` name orders after every plain
one. No updater from before that kernel lists a `v` tag, so those installs stop at the newest plain release, the
**bridge** (the first such latest, and any plain cut after it), whose own updater then moves on to the `v` releases; that
is how the product can later name a checkpoint without stranding them. Keep the bridge's release and assets published.

Every day at 18:00 UTC, [`nightly.yml`](.github/workflows/nightly.yml) does the following:

1. **Decide.** [`.github/release/nightly.mjs`](.github/release/nightly.mjs) reads product main's sha.
   If it equals the newest published release's `kernel`, it stops. It also skips while product main has no
   `modules/marketplace.json` (the official modules not yet in the product). Otherwise it waits up to 45 minutes for
   product main's `ci-required` check and skips the night unless that check passed. The release file pins that one
   product sha. Its `notes` start as the product's `feat` and `fix` commit titles since the last published release's kernel
   sha (`New:` then `Fixed:`, deduplicated, at most 20); the cut step replaces them (3).
   A day's second cut waits until product main's kernel accepts four-part
   names.
2. **Build.** It calls [`release.yml`](.github/workflows/release.yml)'s plan, images and collect jobs. Together they give
   every image the product checkout builds (its kernel and its `modules/`) for amd64 and arm64, but build only what
   changed. Each image has a content key ([`.github/release/image-key.mjs`](.github/release/image-key.mjs)): a hash of
   its build context (Dockerfile included) and any extra named contexts (`contexts` in the lister's output, passed as `--build-context`), a `dockerfile` outside the context's root (the hosted `kernel` image: the whole checkout as context, `kernel/Dockerfile`; passed as `-f`), the product commit for an image whose Dockerfile declares `ARG AIDENHQ_PRODUCT_SHA` (passed as a build arg), its parent image's key, the ISO week and `KEY_VERSION`. The registry tag
   `k-<key>` is that multi-arch image, so plan skips every image whose tag exists and the release file takes its
   digest. Paperclip is not built: plan reads the image the product's `compose.yaml` pins for it, and collect copies that
   multi-arch index into `ghcr.io/aiden-hq/paperclip` under the same digest (the release file's `images.paperclip`). A changed image builds each platform on its own native runner (`ubuntu-latest` for amd64,
   `ubuntu-24.04-arm` for arm64, no emulation) and collect merges the two. A new week rebuilds everything once, so
   unpinned base images and apt packages pick up security updates; bump `KEY_VERSION` to force a full rebuild.
   A published release is also mirrored, by digest and for both platforms, to Polygon's Artifact Registry for hosted AidenHQ
   ([`mirror-ar.yml`](.github/workflows/mirror-ar.yml), dispatched after publish, or by hand) through Workload Identity Federation, with no secret. It needs the repo variables
   `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT` and `AR_REPOSITORY` (`<region>-docker.pkg.dev/<project>/<repo>`);
   without them it succeeds and logs that it skipped. A failed mirror never fails the release run: re-run it.
3. **Cut.** First [`changelog.mjs`](.github/release/changelog.mjs) writes user-facing notes: it lists the merged product PRs
   between the newest *published* release's kernel and this one's (that release may be a rejected pre-release, so the release body's compare link starts at the last
   graduated release instead and covers everything an upgrader gets) and makes one tool-free call to
   `google/gemini-4-neon` (the `GRADUATE_OPENROUTER_KEY` secret) that writes the release's `changelog`: an intro paragraph,
   the 1 to 4 most important changes as highlights with a short write-up each, then New, Improved and Fixed items ranked by
   how much they matter to a user, and one Under the hood paragraph. Its `notes` (the updater's list) are derived from it:
   highlight titles, then `New:`, `Improved:` and `Fixed:` items and one `Under the hood:` line. PR text is untrusted data;
   the answer only becomes plain text fields ([`notes.mjs`](.github/release/notes.mjs) strips links and control characters,
   and escapes every field when rendering). Any failure keeps the
   commit-title notes and warns in the step summary; a dry run never calls the model. Then it commits `releases/<name>.json` with its `images` to main, tags that commit and dispatches `release.yml`
   on the tag. The commit uses a token of the releases GitHub App (`contents: write` on this repo), the one automated
   bypass of the main ruleset, which otherwise requires a pull request (with the code owners' review for workflow files);
   that push runs `ci.yml` and nothing else. The App's secrets, `PRODUCT_RELEASE_APP_ID` and `PRODUCT_RELEASE_APP_KEY`,
   live in the `releases` environment, whose deployment branches are main only, so no other branch's workflow can read
   them; only the `cut` job and graduation's `mirror` job use it. The tag and
   the dispatch use the built-in `GITHUB_TOKEN`: a tag pushed with it starts no workflow, so the run is a dispatch on the tag. Installs' updaters accept a
   `release.yml` run on the tag, whether a push or a dispatch.
4. **Check and publish.** The tag run is the same as for a hand cut: fetch, verify and check it on a fresh runner, then publish it
   as a pre-release. Its body is the changelog (intro, highlights, New, Improved, Fixed, Under the hood; the notes as sections when there is
   no changelog), the install line and a link to every product change since the last graduated release. Nothing takes it yet.
5. **Graduate.** [`graduate.yml`](.github/workflows/graduate.yml) upgrades a test instance to it (below). Once it
   graduates, installs' updaters pick it up that night, between 02:00 and 05:00 in their own timezone, and get.aidenhq.ai
   serves it within minutes. Its own `mirror` job then creates the same release (notes and compare link) on the product
   repo, tagged at the kernel commit, so the product's releases page shows what changed; see Release graduation.

A tag run that doesn't publish deletes its tag and any draft release, then opens an issue, so nothing untested is ever
offered. A failed nightly before the tag only opens an issue. A failed release leaves its file on main, and its name is
used up: the next cut that day takes the next `.N`.

- **Preview tonight's cut:** `GITHUB_TOKEN=$(gh auth token) node .github/release/nightly.mjs`, or run `nightly` with
  `dry_run` from the Actions tab.
- **Skip one night:** cancel that night's `nightly` run.
- **Hold nightlies:** `gh workflow disable nightly.yml -R Aiden-HQ/aidenhq-distro`. Use `gh workflow enable` to resume.
- **Cut one now:** `gh workflow run nightly.yml -R Aiden-HQ/aidenhq-distro`. It makes the same checks as the
  scheduled run.
- **Cut one by hand,** e.g. pinning shas other than main's:
  1. Write `releases/<name>.json` with no `images` (copy the nightly's shape, `notes` included).
  2. Run `release` by hand with `release=<name>`.
  3. Merge the `images.json` artifact into the file and land it on main through a PR.
  4. Push the tag `<name>` on that commit, or run `release` on the tag.

  The tag run then checks and publishes it: the kernel sha must be on product main with its `ci-required` check green
  there (product CI already ran every suite on it), the set fetches and verifies, the last release's install must still
  upgrade to it (staged compile), and every image digest must be there for amd64 and arm64. The last release's AI
  reviewer judges the update too, but only advisorily: a rejection prints a warning and doesn't block publish. When the
  last release's updater can't land this one, the owner may set `"upgrade_from_previous": "manual"` in the file, with
  a first note telling installs to run the installer again (INSTALL.md "Releases"): the review is skipped up front and
  graduation upgrades its test instance by running the candidate's installer again.

The nightly and release workflows use the built-in `GITHUB_TOKEN`, plus the releases App's secrets for the nightly's main
commit (above) and graduation's model key (below), which the tag run's `review` job also uses so the last release's own AI
reviewer judges the update.

### Release graduation

Every cut is published as a GitHub pre-release. Installs' updaters skip pre-releases (they take only published releases
that are not pre-releases, read from the Releases API) and get.aidenhq.ai serves GitHub's latest, which a pre-release never
is. A cut becomes a full release, and latest, only when it graduates: a fresh AidenHQ on a free GitHub-hosted runner moves
to it the way an owner's install would, and still works.

[`graduate.yml`](.github/workflows/graduate.yml) is dispatched by `release.yml` once it publishes a cut (a `workflow_run` trigger never fires for a
release the nightly started with `GITHUB_TOKEN`), and runs every 6 hours to catch up and by hand. One run at a time, from main only:

1. **Select** ([`.github/release/graduate.mjs`](.github/release/graduate.mjs) `select`). The baseline is the current
   latest. The candidate is the oldest pre-release newer than it without the rejected mark, so cuts graduate in order and
   each is tested from the release before it. No candidate: the run ends. A candidate whose kernel moves the checkpoint (the product's `kernel/checkpoint.json`, the oldest
   release it upgrades from) is tested from latest's checkpoint instead (with none, the oldest graduated release whose kernel
   has the file): its updater hops through latest by itself, each hop installed in turn, then takes the candidate. Any named
   checkpoint must be an older graduated, non-manual release whose kernel matches, and a candidate that moves it is not a
   manual upgrade; a manual run's named baseline is kept as given. A hop that doesn't install stops the run before the candidate: an issue, never a rejection.
2. **Test** (ubuntu-24.04, no token, [`graduate-instance.sh`](.github/release/graduate-instance.sh),
   [`graduate-scenario.mjs`](.github/release/graduate-scenario.mjs) and
   [`graduate-checks.mjs`](.github/release/graduate-checks.mjs)), about 15-20 minutes:
   1. The service user (uid 1000) and the disk: the runner's free space is measured and printed; preinstalled
      toolchains are removed, and Docker's data and the service user's home move to `/mnt`, only when the installer's
      60 GB minimum isn't met otherwise. The installer's own check is never lowered.
   2. The baseline's own published `install.sh` (its digest checked), non-interactive, `--no-tailscale`, the model key
      from the secret `GRADUATE_OPENROUTER_KEY` in its environment (it goes to setup's root-only config file). Beside it,
      in the background, the candidate's images (its release file, digest checked) of every repository the baseline has
      pulled, so the upgrade's apply mostly restarts. That pull starts only once the installer has pulled a repository
      (never before its disk check), never records a check, and anything it misses the apply pulls itself.
   3. A new owner, over HTTP on the runner's loopback: the account, the authenticator, the model key and the welcome
      with every flow skipped. It only gives the upgraded instance an owner to sign in as; it is not a check.
   4. The upgrade, by the baseline's own installed updater:
      `AIDENHQ_UPDATE_CANDIDATE=<tag> node kernel/src/updates.ts check <tag> graduate`. The kernel files it as a
      `kernel.apply`, which the AI reviewer decides (auto-updates are on for a new install); the run waits for the
      record to end through the AI reviewer or panel (75 minutes) and the apply generation to be good. A record that ends
      up waiting on the owner (Tier 2 on its merits under the baseline's rules, e.g. new module authority) needs a tap this
      test doesn't make: the run stops there with the verdict `harness`, which opens an issue and neither rejects the
      candidate nor counts toward its incomplete runs. The owner decides that release (graduate it by hand).
   5. Smoke checks, side by side, each within its own bound: the instance pins the candidate, the checkout is its kernel
      and every AidenHQ image running is one of its digests; the last generation is good; a new chat with Aiden gets a
      reply (two attempts of 10 minutes). A check that says no fails the candidate; one cut off at its bound stays
      missing (incomplete, below).

   The gate is exactly five checks: `baseline_installed`, `upgraded`, `running_release`, `generation_good` and
   `chat_reply`. Graduation answers one question: does an install of the current latest upgrade to the candidate with its
   own updater and still work. Agent names and rosters, example apps and the security script
   (`scripts/verify-security.sh`) are not part of it; run that script by hand when you want it.

   It hands promote a small `result.json` (the checks, notes and each phase's seconds; the job log prints `timing:
   <phase> <s>s` lines and the summary a table); on a failure it uploads its logs with the model key and setup token
   redacted. Expected: install 8-12 minutes, first run 2-4, upgrade 4-8 (0-5 of it the kernel's next updates pass, which
   files the prepared release), smoke 1-3.

   Aiden building an app end to end (a model-built app through an Engineer) is not part of this per-release gate: it is
   slow and varies run to run. It belongs in a separate, less frequent check (not built yet).
3. **Promote** (`graduate.mjs promote`, `contents: write`, never runs a release's code). The result must name exactly the
   selected release and baseline with every check passed; through the API, this run's test job succeeded and the
   release's tag commit and asset digests are still the ones selected. Then the release is made a full release and
   latest. It refuses to move latest back to an older release; a re-run on a graduated release does nothing.
3a. **Mirror** (`graduate.mjs mirror`, its own job after promote): creates a GitHub Release on Aiden-HQ/AidenHQ named and
   tagged with the release name at the verified kernel commit, with the notes and the compare link (an existing tag there
   must name that commit; a release already there is success). It reads the graduated release file through the same
   digest-checked reader. It uses a token of the releases GitHub App for that repo (`contents: write`) made from the secrets
   `PRODUCT_RELEASE_APP_ID` and `PRODUCT_RELEASE_APP_KEY` (the `releases` environment; the nightly's `cut` job uses them too); without them it is skipped with a
   warning. A failure opens one issue and leaves the graduation alone; re-run the `mirror` job to retry.
4. **Reject**, only for the candidate's own failure: the test failed after the upgrade started and one of its checks
   ran and said no. The line `graduation: failed <run url>` is added to the release's notes and one issue is opened. A
   rejected release stays a pre-release for good; the next candidate is tested from the same baseline, and release.yml's
   upgrade test no longer starts from it. Anything else opens one issue and rejects nothing, so the candidate is tried
   again at the next run: a failure before the upgrade (the baseline's install or first run, or the runner), the
   instance's updater rate-limited by GitHub for 25 minutes, the test's own limit (verdict `harness`, e.g. the update
   waiting on an owner's tap), a step or the job cut short by its timeout, a cancelled run,
   or promotion failing after a passing test (GitHub API calls there wait out rate limits first). A run that reached the
   candidate (its updater prepared it) but ended without a verdict (it hung, a step timed out, its checks never wrote)
   adds a `graduation: incomplete <run url>` line to its notes; at the third such line it is rejected as never
   completed, so one release can't hold back every later cut.

   A candidate that has waited over 24 hours without graduating also gets one `Graduation stalled: <tag> waiting since <time>`
   issue (opened by `select`, kept open once, closed when that cut or a newer one graduates). It names the baseline and
   the last runs, and whether each failed in the baseline stage (before the candidate was touched) or the candidate stage.

Operating it:

- **See what it would do:** `GITHUB_TOKEN=$(gh auth token) node .github/release/graduate.mjs select` (read-only).
- **Run it by hand on a VM** (the same scripts, outside GitHub; nothing is promoted or rejected). A fresh Ubuntu 24.04
  VM (it creates the `aidenhq` user, installs AidenHQ and changes the host: never one you use), 8 GB RAM or more, 70 GB
  free, a sudoer with passwordless sudo, and `git`, `curl`, `jq` and Node 24 on the PATH (the product setup installs its pinned Bun). On a cloud image whose uid
  1000 is taken (`ubuntu`), the service user gets another uid and the script warns. Then:

  ```sh
  git clone https://github.com/Aiden-HQ/aidenhq-distro && cd aidenhq-distro
  # TAG, TAG_SHA, KERNEL, BASELINE and the digests select would name: candidate and baseline named, or omitted for
  # select's own pick (the oldest pending pre-release, from latest). GITHUB_TOKEN is optional (rate limits).
  eval "$(node .github/release/graduate.mjs env <candidate> <baseline>)"   # e.g. 2026.11.20 2026.11.19.2
  export OPENROUTER_KEY=sk-or-...        # a spend-capped key, as GRADUATE_OPENROUTER_KEY
  export GRAD_DIR=$HOME/graduate-run     # the default; the run's account, authenticator key and results (0700)
  bash .github/release/graduate-instance.sh run
  ```

  `run` does what the test job does, in order (prepare, prepull-start, install, `graduate-scenario.mjs baseline`,
  upgrade, `graduate-scenario.mjs smoke`), then `result`: `$GRAD_DIR/result.json` and the verdict, exit 0 only when it
  passed. Each phase also runs alone with the same env (`bash .github/release/graduate-instance.sh <phase>`, `node
  .github/release/graduate-scenario.mjs baseline|smoke`), e.g. to rerun the smoke checks after a fix.
- **Retry a rejected release** (e.g. a runner failure): delete the `graduation: failed` line from its notes
  (`gh release edit <tag> -R Aiden-HQ/aidenhq-distro --notes-file <file>`), then
  `gh workflow run graduate.yml -R Aiden-HQ/aidenhq-distro`.
- **Reject one by hand:** add the line `graduation: failed <reason or link>` to its notes.
- **Graduate one by hand** (the bootstrap, below, or an emergency fix; never the first `v` release, whose test is the
  only proof that installs from before the bridge reach it): check it yourself, then
  `gh release edit <tag> -R Aiden-HQ/aidenhq-distro --prerelease=false --latest`. Never graduate a release older than
  the current latest.
- **The secret:** `GRADUATE_OPENROUTER_KEY`, an OpenRouter key with a low spend limit. The test runs the candidate's
  code with it, so it must be a key whose leak costs at most its limit. `release.yml`'s `review` job (its only user there, on a fresh runner that runs no code of the release) uses it too: there
  the last graduated release's own kernel files the update and its AI reviewer judges it, as on an install.
- **The bootstrap:** a baseline whose updater predates graduation (no `AIDENHQ_UPDATE_CANDIDATE` in its
  `kernel/src/updates.ts`) can't be upgraded this way, and select fails with "baseline ... predates graduation;
  graduate one release by hand". Graduate by hand the first release that has it; from then on graduation runs itself.
  Releases published before graduation as full releases but newer than latest (select warns about them) count as
  graduated for updaters that have the filter: make them pre-releases (`gh release edit <tag> --prerelease`) to have
  them tested, or leave them.

An install whose updater predates the graduated filter ignores the pre-release flag and takes a cut as soon as its
release run passes. The gate holds for an install once it runs a release with the filter.

### get.aidenhq.ai

The Worker ([`web/worker.js`](web/worker.js)) serves GitHub's `releases/latest/download/install.sh` as `text/plain`. It
caches that file for five minutes and keeps the last good copy, which it serves when GitHub fails. A release changes
nothing on the site, and the site needs no deploy for it. Pages and styles are still deployed by hand when they change
(`sh web/build.sh && bunx wrangler@4.160.0 deploy`).

What it serves is exactly the asset GitHub published for the latest graduated release:

- GitHub's "latest" is the newest release that is neither a draft nor a prerelease.
- `release.yml` keeps a release a draft until its install-and-test has passed and its uploaded assets match what was
  tested and baked. If a release fails, it deletes the draft and the tag.
- `release.yml` publishes every release as a pre-release, never latest. Only `graduate.yml` makes a release latest, after
  its test instance passed, and it never moves latest back to an older release.
- The Worker serves only a cut installer: one with a release name, its release file's sha256 and the distro commit
  baked in. The installer then refuses any release file whose sha256 differs from the baked one.

The trust is in this repository and its release workflow, the same as for the release assets themselves. There is no
separate pin in the Worker.

### Test locally

```sh
sh installer/test.sh
```

### Licence

MIT, see [LICENSE](LICENSE). The kernel is AGPL-3.0-only; the kernel's and the official modules' licences are in
[AidenHQ](https://github.com/Aiden-HQ/AidenHQ).

### Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
