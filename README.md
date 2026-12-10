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
| `core/` | The new-core line: `core/install.sh` (the bootstrap: checks the host, verifies the manifest and updater by sha256, hands over to `aidenhq-updater install`; `core/test.sh` tests it offline) and, once cut, `core/releases/core-*.json` (README "New-core releases"). |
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

**Legacy repair releases.** An install that follows a plain release from before the bridge can be stranded: it lists only
plain names, its name comparison puts every `v` release out of reach, and its updater never re-files a release it failed
(for example at an image pull). The one deliberate exception to the `v` naming is a plain-name **legacy repair** cut.
[`release.yml`](.github/workflows/release.yml) accepts a plain tag once latest is a `v` release only when
`releases/<name>.json` names a legacy-line kernel: a product commit that has `kernel/` and no `core/`
([`.github/release/legacy-repair.mjs`](.github/release/legacy-repair.mjs)). Its date sorts above the release the stranded
install runs and below every `v` name. That commit must be on product main and its `ci-required` check green, and its
updater must already read `v` names (a plain-only kernel would strand the install again). The tag must be newer than
every published plain release and the kernel must descend from the bridge's, so a stranded updater selects it and doesn't
refuse it as a downgrade. It is published as a **full** (non-prerelease) release with `make_latest: "false"`,
so release-following installs take it while GitHub's latest stays the `v` release, `tagPrefix` keeps naming `v`, and it is
never dispatched to graduation. Its upgrade test runs from the newest full plain release below it whose kernel doesn't read
`v` names (the stranded pre-bridge install the repair is for), not from latest: a `v` updater sorts every `v` name after
every plain one and would refuse the repair as older. Any other plain tag once latest is `v` is still refused, and `v` tags
pass as before. Cutting one is the owner's call; no agent creates or graduates a release.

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
   multi-arch index into `ghcr.io/aiden-hq/paperclip` under the same digest (the release file's `images.paperclip`). A chain flagged `shared` in the lister's output (the node services' `service-base`) is built first, in the bases job, and the chains that name it as their `base` build on its registry digest for the platform; their keys include its key. A changed image builds each platform on its own native runner (`ubuntu-latest` for amd64,
   `ubuntu-24.04-arm` for arm64, no emulation) and collect merges the two. A new week rebuilds everything once, so
   unpinned base images and apt packages pick up security updates; bump `KEY_VERSION` to force a full rebuild. A build reuses
   the week's registry layer cache (`cache-<KEY_VERSION>-<week>-<arch>` per image), so a changed image keeps the digests of its unchanged
   layers and an upgrading install pulls only what moved.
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
   as a pre-release (a legacy repair is the full-release exception above). Its body is the changelog (intro, highlights, New, Improved, Fixed, Under the hood; the notes as sections when there is
   no changelog), the install line and a link to every product change since the last graduated release. Nothing takes it yet.
5. **Graduate.** [`graduate.yml`](.github/workflows/graduate.yml) upgrades a test instance to it (below). Once it
   graduates, installs' updaters pick it up that night, between 02:00 and 05:00 in their own timezone, and get.aidenhq.ai
   serves it within minutes. Its own `mirror` job then creates the same release (notes and compare link) on the product
   repo, tagged at the kernel commit, so the product's releases page shows what changed; see Release graduation. A legacy
   repair is never dispatched to graduation.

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
is. A cut becomes a full release, and latest, only when it graduates: the standing test instance, an AidenHQ that runs the
current latest, moves to it the way an owner's install would, and still works. A nightly fresh install
([`graduate-fresh.yml`](.github/workflows/graduate-fresh.yml), below) tests the install from scratch and never blocks a release.

[`graduate.yml`](.github/workflows/graduate.yml) is dispatched by `release.yml` once it publishes a cut (a `workflow_run` trigger never fires for a
release the nightly started with `GITHUB_TOKEN`), and runs every 6 hours to catch up and by hand. One run at a time, from main only:

1. **Select** ([`.github/release/graduate.mjs`](.github/release/graduate.mjs) `select`). The baseline is the current
   latest. The candidate is the oldest pre-release newer than it without the rejected mark, so cuts graduate in order and
   each is tested from the release before it. No candidate: the run ends. Any checkpoint the candidate's kernel names (the
   product's `kernel/checkpoint.json`) must be an older graduated, non-manual release whose kernel matches.
2. **Test** on the standing instance ([`graduate-remote.sh`](.github/release/graduate-remote.sh), which runs
   [`graduate-instance.sh`](.github/release/graduate-instance.sh), [`graduate-scenario.mjs`](.github/release/graduate-scenario.mjs)
   and [`graduate-checks.mjs`](.github/release/graduate-checks.mjs) inside it). The instance is a VM on the graduation host
   (below), asleep between runs, with a disk snapshot of itself on latest, its owner already signed up:
   1. **Wake**: the VM boots from its snapshot. Every run starts from that same state.
   2. **Begin**: a clean run directory; the instance pins the baseline and its generation is good (`baseline_installed`). If
      latest moved past the snapshot (a release graduated by hand), the instance's own updater moves it there first.
   3. **Upgrade**, by the baseline's own installed updater: beside the candidate's images being pulled (its release file,
      digest checked), `AIDENHQ_UPDATE_CANDIDATE=<tag> node kernel/src/updates.ts check <tag> graduate` prepares it, the
      owner's Update now on the kernel's Updates page files it at once (a kernel that files at once needs no press), the AI
      reviewer decides it (auto-updates are on), and the run follows the record to its end (20 minutes) and the generation to
      good on the candidate's kernel (`upgraded`). The check runs from the host's own address, so GitHub's unauthenticated
      limit isn't shared. A record that ends up waiting on the owner (Tier 2 on its merits under the baseline's rules) needs a
      tap this test doesn't make: the verdict is `harness`, which opens an issue and neither rejects the candidate nor counts
      toward its incomplete runs. The owner decides that release (graduate it by hand).
   4. **Smoke checks**, side by side, each within its own bound: the instance pins the candidate, the checkout is its kernel
      and every AidenHQ image running is one of its digests (`running_release`); the last generation is good
      (`generation_good`); a new chat with Aiden gets a reply (`chat_reply`, two attempts of 10 minutes). A check that says
      no fails the candidate; one cut off at its bound stays missing (incomplete, below).

   The gate is exactly five checks: `baseline_installed`, `upgraded`, `running_release`, `generation_good` and
   `chat_reply`. Graduation answers one question: does an install of the current latest upgrade to the candidate with its
   own updater and still work. The checks and each phase's seconds come back to the runner, which writes `result.json` for
   promote (the job log prints `timing: <phase> <s>s` lines and the summary a table); on a failure the job also fetches the
   instance's logs with the model key and setup token redacted. Measured in the first run: see the PR that introduced it.
2a. **Settle** (after promote, off the critical path): when the candidate is now GitHub's latest, the VM becomes the new
   snapshot; otherwise it sleeps, so the next wake is back on latest and a rejected candidate never becomes a baseline.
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
- **The nightly fresh install** ([`graduate-fresh.yml`](.github/workflows/graduate-fresh.yml), daily, and by hand): a
  fresh AidenHQ on a free GitHub-hosted runner (no token, the model key `GRADUATE_OPENROUTER_KEY` only) installs a
  graduated release with its own published installer, goes through a new owner's first run, upgrades with its installed
  updater and passes the same smoke checks. Its pair (`graduate.mjs fresh`): the pending candidate from its oldest
  supported baseline (a candidate that moves the checkpoint from latest's checkpoint, the first `v` release from the newest
  release before the bridge, through it), or with none pending, latest from the graduated release before it. A failure
  opens one "Nightly fresh-install test failed" issue and a pass closes it; it never promotes, rejects or blocks a release.
- **Run the fresh test by hand on a VM** (the same scripts, outside GitHub; nothing is promoted or rejected). A fresh
  Ubuntu 24.04 VM (it creates the `aidenhq` user, installs AidenHQ and changes the host: never one you use), 8 GB RAM or
  more, 70 GB free, a sudoer with passwordless sudo, and `git`, `curl`, `jq` and Node 24 on the PATH. On a cloud image whose
  uid 1000 is taken (`ubuntu`), the service user gets another uid and the script warns. Then:

  ```sh
  git clone https://github.com/Aiden-HQ/aidenhq-distro && cd aidenhq-distro
  # TAG, TAG_SHA, KERNEL, BASELINE and the digests: candidate and baseline named, or omitted for the fresh test's own pick.
  eval "$(node .github/release/graduate.mjs env <candidate> <baseline>)"   # e.g. 2026.11.20 2026.11.19.2
  export OPENROUTER_KEY=sk-or-...        # a spend-capped key, as GRADUATE_OPENROUTER_KEY
  export GRAD_DIR=$HOME/graduate-run     # the default; the run's account, authenticator key and results (0700)
  bash .github/release/graduate-instance.sh run
  ```

  `run` does what the fresh test job does, in order (prepare, prepull-start, install, `graduate-scenario.mjs baseline`,
  upgrade, `graduate-scenario.mjs smoke`), then `result`: `$GRAD_DIR/result.json` and the verdict, exit 0 only when it
  passed.
- **Retry a rejected release** (e.g. a runner failure): delete the `graduation: failed` line from its notes
  (`gh release edit <tag> -R Aiden-HQ/aidenhq-distro --notes-file <file>`), then
  `gh workflow run graduate.yml -R Aiden-HQ/aidenhq-distro`.
- **Reject one by hand:** add the line `graduation: failed <reason or link>` to its notes.
- **Graduate one by hand** (the bootstrap, below, or an emergency fix; never the first `v` release, whose test is the
  only proof that installs from before the bridge reach it): check it yourself, then
  `gh release edit <tag> -R Aiden-HQ/aidenhq-distro --prerelease=false --latest`. Never graduate a release older than
  the current latest.
- **The secrets:** the `releases` environment (deployment branches: main only) holds `GRADUATE_SSH_KEY`, `GRADUATE_KNOWN_HOSTS`
  and `GRADUATE_HOST`, the graduation host's `graduate` key, its host keys and its address. `GRADUATE_OPENROUTER_KEY`, an
  OpenRouter key with a low spend limit, is the fresh test's model key; the standing instance keeps its own model key in
  its vault (a spend-capped key, set when the VM was set up). Each runs a candidate's code with its key, so it must be a
  key whose leak costs at most its limit. `release.yml`'s `review` job (its only user there, on a fresh runner that runs no code of the release) uses it too: there
  the last graduated release's own kernel files the update and its AI reviewer judges it, as on an install.
- **The bootstrap:** a baseline whose updater predates graduation (no `AIDENHQ_UPDATE_CANDIDATE` in its
  `kernel/src/updates.ts`) can't be upgraded this way, and select fails with "baseline ... predates graduation;
  graduate one release by hand". Graduate by hand the first release that has it; from then on graduation runs itself.
  Releases published before graduation as full releases but newer than latest (select warns about them) count as
  graduated for updaters that have the filter: make them pre-releases (`gh release edit <tag> --prerelease`) to have
  them tested, or leave them.

#### The graduation host

The standing instance is a KVM VM on a Linux server of ours that may run other things (ours runs the live AidenHQ), driven
only through one root-owned script, [`graduation-host.sh`](.github/release/graduation-host.sh), installed as
`/usr/local/bin/aidenhq-graduation`:

- The VM is the unit `aidenhq-graduation-vm.service`, run as the unprivileged user `graduate` (group `kvm`): plain QEMU,
  6 vCPU and 8 GB (MemoryMax 10 GB) at a low CPU and IO weight, an Ubuntu 24.04 cloud image (qcow2, 66 GB virtual, thin). Its network is
  QEMU's user mode (no bridge, no host firewall or Docker change) and can't reach the host's own addresses, loopback or
  private networks (IPAddressDeny); its SSH is a Unix socket on the host. The installer inside owns the VM's Docker. A VM
  awake for 45 minutes is stopped.
- The workflow's key logs in as `graduate`, and its `authorized_keys` line forces the entry point:
  `restrict,command="/usr/local/bin/aidenhq-graduation ssh" <key>`. The key can only `wake`, `vm` (a script to run as root
  inside the VM), `save` or `sleep` the VM, or read its `status`; `graduate` may start and stop only that unit (sudoers).
- One disk snapshot (`qemu-img snapshot`, taken offline after a clean shutdown, named by date): the file `current` names it,
  and the old one is deleted only once the new one is on the disk. `save` first prunes the VM's unused images and build
  cache and trims its disk; `wake` and `sleep` both put the disk back on the snapshot, so a run's writes never stay. A
  cold boot to a ready instance took about 50 s and beat loading a RAM snapshot (74 s, and 8 GB more on disk). Measured
  on ours: 29-33 GB on the host for the VM, at rest.

Set it up once, as root on the host:

```sh
sudo install -m 0755 .github/release/graduation-host.sh /usr/local/bin/aidenhq-graduation
sudo aidenhq-graduation setup                     # packages, user, unit, the VM's disk and cloud-init seed
sudo -u graduate aidenhq-graduation wake          # boots the new disk (no snapshot yet)
# Install the current latest in it, with the scripts of this repo (GRAD_DIR=/root/graduate keeps the owner's session):
#   graduate-instance.sh prepare and install, then graduate-scenario.mjs baseline, the model key on stdin only. Then, for a
#   faster boot and shutdown: touch /etc/cloud/cloud-init.disabled; disable snapd, unattended-upgrades and the apt timers;
#   DefaultTimeoutStopSec=15s for the system and user managers.
sudo -u graduate aidenhq-graduation save          # the first snapshot
```

Then put the `graduate` key (`restrict,command=...` above) in `~graduate/.ssh/authorized_keys`, and its private key, the
host's `ssh-keyscan` lines and its address in the `releases` environment's secrets. A broken VM is rebuilt the same way after
`sudo -u graduate aidenhq-graduation sleep` and removing `/var/lib/aidenhq-graduation/vm`. When latest moved in a way the
instance's own updater can't follow unattended (a release graduated by hand with `upgrade_from_previous: manual`, or one its
reviewer leaves to the owner), `begin` fails on every run: `wake`, move the VM to latest by hand (its installer run again,
or the owner's tap on its board), then `save`.

An install whose updater predates the graduated filter ignores the pre-release flag and takes a cut as soon as its
release run passes. The gate holds for an install once it runs a release with the filter.

### New-core releases

The rebuilt core ships as a separate release line, cut from the same product `main` and never visible to legacy tooling:

- Tags are `core-<YYYY.M.D[.N]>` (`core-2026.12.20`, `core-2026.12.20.1`). The legacy `NAME` (`^v?\d{4}…`) and `release.yml`'s
  tag filter reject them by construction, and the manifests live in `core/releases/` so nothing that reads `releases/` sees them.
- `release-core.yml` is dispatched by hand on main (`kernel` = a product main sha with `ci-required` green). Nothing schedules
  it until phase 9. A cutover candidate also names `legacy_sha`, the legacy product sha its importer reads (baked into the
  image as `AIDENHQ_LEGACY_SHA`, and written into the manifest as `legacy`); without it the image refuses every import. A legacy
  install cuts over only to a release whose `legacy` is the product it runs: the bridge's updater looks for that release, and
  `aidenhq-updater cutover` refuses any other release past a checkpoint. Stage 1 builds the `aidenhq` image and each official service image (`ghcr.io/aiden-hq/aidenhq-<name>-adapter` from the product's
  `core/modules/<name>/adapter/Dockerfile`, `ghcr.io/aiden-hq/aidenhq-gate` from `core/modules/apps-platform/gate/Dockerfile`, and the agent computer `ghcr.io/aiden-hq/aidenhq-computer` from `core/image/Dockerfile`; amd64 and arm64), their digests joining the manifest's `images`, and the updater binaries; beside them it runs the product's release tiers
  (`Aiden-HQ/AidenHQ` `.github/workflows/tiers.yml`, pinned to a product commit, run at `kernel`: the sandbox on real Docker and the release image, which product CI
  runs only for their own paths), and only when all pass writes
  `core/releases/core-<name>.json` through the releases App, tags it and dispatches stage 2 on the tag. Stage 2 verifies the
  tag, stamps `tested`, bakes `core/install.sh` and publishes a **pre-release** with `make_latest: "false"`, then re-reads
  GitHub's latest and fails if it is not a legacy name.
- **The stable channel**, [`core/stable.json`](core/stable.json) on main: `{ "newest": <release> | null, "stops": [<release>, …] }`.
  Installed core updaters take only what it names (the product's `docs/design/core-releases.md`: the channel, the manifest
  read from `core/releases/<name>.json` on main, and the binaries and images it pins are the contract every install depends
  on). Promotion ([`.github/core/promote.ts`](.github/core/promote.ts), from `graduate-core.yml`; it needs a result naming
  the tag with `passed: true`) is its only writer:
  - It makes the release `newest`. The release it needs first (`min_from`) joins `stops` when the channel never listed it (the
    first promotion) or is about to stop listing it (the old `newest`), and a release marked `checkpoint` is a stop itself.
  - It refuses a release older than `newest`, one a host could not reach (`select` in `promote.ts` is the updater's own rule:
    a host takes every stop on its way and only a release whose `min_from` it has reached; every host on `newest` or on a release
    a listed one names as `min_from` must still arrive at the candidate), and one whose kernel does not descend from `newest`'s.
  - It never touches GitHub's pre-release flag or "latest". Core releases stay pre-releases on GitHub, so an updater from
    before the channel never takes one by itself, and latest stays legacy.
- **Retention** (product rule `[R:core.release-stops]`): every release the channel lists keeps its release, assets (the
  `<name>.json` asset marks it published for the updater) and images, and a stop keeps them forever. Other cuts may be pruned.
- **Kept for updaters from before the channel:** they check the `tested` stamp, the tag run's `verify`/`publish`/`latest`
  jobs, `ci-required` on the kernel and product ancestry on an explicit update. Keep them until every such install has
  moved onto a release with the channel updater.
- The stop: a release that no host may skip is dispatched with `checkpoint: true`. That is the release that ships the legacy cutover,
  or, before a baseline squash (a release that resets the migration history and can only be entered from one release), the last
  release that still carries the full history: the squash itself is cut after it and takes it as its `min_from`. The flag writes `"checkpoint": true` in its manifest (the one flag an author sets).
  `min_from` is never typed: `cut.ts` fills every later release's `min_from` with the newest stop (a checkpoint-marked manifest, or a
  stop `core/stable.json` lists: how a release cut before the flag was honoured, whose manifest is never edited, is recorded), and
  the tag stage holds a hand-made tag to the same rule, so no release can skip one. The updater already refuses a core host below a
  release's `min_from`; `aidenhq-updater cutover` and `core/install.sh` refuse a legacy install (which has reached no core release)
  the same way and name the cutover to run through the checkpoint.
  A later cut refuses to go on while the newest stop is not a published release (a cut that failed after its manifest landed):
  delete that manifest in a pull request, then cut again.
- The product's `core/Dockerfile`, `core/bin/updater.ts` and `core/release-pins.json` at the kernel sha (pinned postgres,
  caddy and cloudflared digests, foreign-runtime and sandbox images) exist, and `core/install.sh` is the real bootstrap, so
  `release-core` no longer stops in its first job: it builds the images and updater binaries, writes the manifest and cuts
  a `core-*` release as a **pre-release**. `graduate-core.yml` graduates one (below); a pre-release is installable by its own
  asset URL only (INSTALL.md "New core").

### New-core graduation

`graduate-core.yml` tests one core pre-release the way users meet it. Stage 2 of `release-core.yml` dispatches it on main with
the exact tag once the release is published (a second dispatch for a tag the channel already has selects nothing), and a person
can dispatch it by hand the same way; it never picks a tag by itself. A pass promotes the release to stable; a missing or
inconclusive check never does. It runs on
fresh GitHub-hosted Ubuntu 24.04 runners with no token (the only secret is the spend-capped `GRADUATE_OPENROUTER_KEY`):

- **fresh**: the candidate's own published `install.sh`, `--exposure local`, as a new user runs it; then first run over HTTP
  through the printed setup link (account, authenticator, finish), health (the updater says `good` on the candidate, every
  AidenHQ container runs an image of its manifest, the board answers) and one chat with Aiden that must get a reply.
- **upgrade**: the baseline the same way (the channel's newest; before anything is promoted, the `baseline` input, a core
  release before the candidate that its `min_from` allows), then the installed updater's own move to the candidate
  (`aidenhq-updater update <tag>`), health on the candidate and a chat reply.
- **oldest**: the oldest install the channel still serves (the lowest `min_from` of a listed release, once the candidate is
  promoted), installed with its own `install.sh` and seeded with data (a chat holding a marker, beside the owner account). It
  takes the candidate's route stop by stop, as stop selection picks it (`aidenhq-updater update <stop>` in order); on every
  hop the updater is killed the moment its state reads `migrated` and must reach `good` on resume. Then the seeded chat is
  read back through a fresh sign-in, and a chat gets a reply. A hop that never showed `migrated` is the harness's miss and blocks
  promotion without rejecting the candidate.

Every expected check must run and pass (`.github/core/graduate.ts` `EXPECTED`); the `result.json` it writes is what
`.github/core/promote.ts` takes; it writes the channel on main with the releases App. The result names the baseline, and
promote refuses it when the channel's newest has moved since (graduate again). Only a candidate check that ran and
said no rejects (`graduation: failed <run>` in its notes, which `select` refuses until the line is deleted; add it by hand to
keep any release, a rehearsal for one, from ever graduating); a baseline failure, a step cut short or a missing check is
retried. The same scripts run by hand on any fresh Ubuntu
24.04 server with passwordless sudo: `bash .github/core/graduate-host.sh run <candidate> [<baseline>]` (Bun on PATH;
`OPENROUTER_KEY` for the chat).

**The weekly security rebuild.** Every image build in `release-core.yml` passes the ISO week as `SECURITY_REFRESH` (the
product's Dockerfiles apply the distro's security upgrades in a layer that reads it), so the registry build cache cannot serve a
previous week's upgrade layer. `core-weekly.yml` (Mondays, or by hand) cuts the stable newest's own product code again through
that same cut (its kernel and `legacy` sha), which graduates and promotes like any release; it skips while a newer cut waits or
nothing is promoted yet. `core/install.sh` on a host that already runs the core does not pin the baked release: the updater's
stop selection decides, so a rerun never jumps past a stop.

### get.aidenhq.ai

The Worker ([`web/worker.js`](web/worker.js)) serves an `install.sh` as `text/plain`. Which line is the `INSTALLER` var in
[`wrangler.jsonc`](wrangler.jsonc):

- `legacy` (today): `releases/latest/download/install.sh`, GitHub's latest, the newest graduated legacy release. Core
  releases are never latest.
- `core`: the install.sh of the stable channel's `newest` (`core/stable.json` on main), and only a copy baked for exactly
  that tag (`DEFAULT_RELEASE`, the manifest's sha256 and the distro commit). The installer then refuses any manifest whose
  sha256 differs.

Each copy is cached for five minutes, and the last good copy of each line is kept for when GitHub fails. In `core`, a cold
cache that can't fetch the newest installer serves the last good core copy, or a 502 when there is none (nothing promoted
yet): never the legacy one. No token is needed. A promotion changes what `core` serves with no site deploy.

**The switch to the core installer is one step**, once the channel's `newest` is a release whose updater reads the channel
(cut from a product kernel with `core/src/updater/manifest.ts`'s `readChannel`; the first promotion must be such a release,
because an install of an older one never sees a later promotion): set
`"INSTALLER": "core"` in `wrangler.jsonc`, merge it, then deploy (`RELEASE_READ_TOKEN=… sh web/build.sh && bunx
wrangler@4.160.0 deploy`). Change it only in the file: a `--var` given at deploy time is reverted by the next site deploy.
After the switch, legacy installs still never fetch get.aidenhq.ai to update (their updaters read the legacy line by name).
A legacy server that re-runs it gets the core installer, which refuses a legacy host while the release names a `min_from`
and prints the cutover command to run instead. Legacy's own verbs (`--link`, `--reset`, `--uninstall`) are the legacy
release's installer, at its own asset URL.

### Test locally

```sh
sh installer/test.sh
```

### Licence

MIT, see [LICENSE](LICENSE). The kernel is AGPL-3.0-only; the kernel's and the official modules' licences are in
[AidenHQ](https://github.com/Aiden-HQ/AidenHQ).

### Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
