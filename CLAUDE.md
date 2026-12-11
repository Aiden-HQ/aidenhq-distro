# aidenhq-distro: guide for coding agents and contributors

How AidenHQ reaches a server: the installer (`curl -fsSL https://get.aidenhq.ai | sh`), the aidenhq.ai site and its
Worker, and the release manifests that pin one tested product commit. The product itself (kernel, runner, board,
official modules) lives in [Aiden-HQ/AidenHQ](https://github.com/Aiden-HQ/AidenHQ); its `CLAUDE.md` "Conventions"
section applies here too.

Start with [README.md](README.md) (layout, releases, nightly, graduation, get.aidenhq.ai) and
[INSTALL.md](INSTALL.md) (what the installer does). Rules: [CONTRIBUTING.md](CONTRIBUTING.md). Put personal notes in a
gitignored `CLAUDE.local.md`, never in this file.

## Layout

- `install.sh`: the installer, one POSIX sh file. A tagged release bakes in its name, its release file's sha256 and the
  distro commit. It is the legacy line's installer; get.aidenhq.ai serves the line the Worker's `INSTALLER` var names: this
  one's latest graduated copy today, the stable channel's newest `core/install.sh` copy after the switch (README "get.aidenhq.ai").
- `installer/`: `test.sh` (offline test of the release checks) and `RESEARCH.md` (design notes).
- `releases/<name>.json`: one manifest per release. Cut by the nightly or by hand (README "Cut one by hand").
- `core/`, `.github/core/`, `.github/workflows/release-core.yml`: the new-core release line (README "New-core releases"): tags `core-*`,
  manifests in `core/releases/` only, never GitHub latest, `release-core.yml` itself has no schedule (it is dispatched by hand, by `core-nightly.yml` (daily cut of product main) or by `core-weekly.yml`). `core/stable.json` is the stable channel installed core updaters read; only `promote.ts` writes it. `graduate-core.yml` (dispatched by release-core stage 2; `core-nightly.yml` cuts product main daily via `.github/core/nightly.ts`; `core-weekly.yml` cuts the weekly security rebuild; `.github/core/graduate.ts`, `graduate-host.sh`, `scenario.ts`) installs a cut fresh and updates to it from the previous core release on hosted runners, then promotes it into the channel (README "New-core graduation"). `core.test.ts` proves legacy tools never see it.
- `.github/workflows/`: `ci` (installer + site), `nightly` (RETIRED legacy nightly, disabled: never re-enable), `core-nightly` (the daily new-core cut), `release` (tag run: verify, test,
  publish as pre-release), `graduate` (upgrade the standing test instance, a VM on the graduation host, then promote to latest and
  mirror the release to the product repo), `graduate-fresh` (nightly, non-blocking: a from-scratch install upgraded the same
  way). Their scripts are in `.github/release/`; `graduation-host.sh` is the host's one entry point.
- `library/`: the library index (`marketplace.json`, `advisories.json`, `CONTRIBUTING.md`, `AUDIT.md`: how third parties list a
  module or recipe). `.github/workflows/library.yml` checks and audits every PR that touches it with the scripts in `.github/library/`
  (they run from the base branch; the PR's index is data, never executed).
- `site/`: the aidenhq.ai pages. Plain HTML with `<!--#include NAME-->` partials from `site/_partials/`; every page has
  a markdown twin (`index.md`) and a sitemap entry.
- `web/`, `wrangler.jsonc`: the Cloudflare Worker serving the site and get.aidenhq.ai. `web/public/` is generated.

## Build and test

Offline, no token or key needed. Node 24 runs the scripts (the library check runs under Bun: it parses `module.yaml` with `Bun.YAML`); Bun 1.4.5 runs the tests (`sh .github/release/install-bun.sh` installs it, sha256-checked, and prints the bin directory to put on PATH).

```sh
sh installer/test.sh && dash installer/test.sh   # installer release checks (CI also runs shellcheck on every .sh)
bun test ./.github/release/graduate.test.mjs ./.github/release/image-key.test.mjs ./.github/release/notes.test.mjs ./.github/library/check.test.mjs ./.github/core/core.test.ts
sh web/build.sh && bun test ./web/worker.test.mjs   # site build + web/check-site.mjs (tags, links, twins, sitemap)
```

Run them before a PR that touches what they cover; CI (`.github/workflows/ci.yml`) runs all of them.

## Conventions

- **Releases are cut, not edited.** Never hand-edit a cut `releases/*.json`; a failed release's name is used up.
- **The installer stays POSIX sh**: it must pass `shellcheck` and run under `dash`. It fetches only pinned commits and
  verifies them; it never weakens a check (disk, digest, sha) to make a test pass.
- **Core releases stay off the legacy line.** `core-*` tags, `core/releases/` only, `make_latest: "false"` on every publish, a
  pre-release forever on GitHub (promotion writes only `core/stable.json`, never by hand), and no schedule on `release-core.yml` itself (`core-nightly.yml` and `core-weekly.yml` dispatch it). `nightly.yml` is the retired legacy nightly: it stays disabled. Never loosen the legacy `NAME` or put a core manifest in `releases/`.
- **Graduation is the gate.** Only `graduate.yml` (or a maintainer by hand) makes a release latest; never move latest
  to an older release.
- **Site changes**: edit `site/`, run `sh web/build.sh`, keep each page's markdown twin and sitemap entry in step. Pages
  deploy by hand (`RELEASE_READ_TOKEN=… sh web/build.sh && bunx wrangler@4.160.0 deploy`: the token makes `/library/` list the latest graduated release's modules; without it the build uses `web/library-fixture.json`, for CI and local builds only; refresh the fixture with `node web/library.mjs --fixture <product>/modules`); releases need no site deploy.
- **Package managers**: Bun is the one (pinned 1.4.5, sha256-checked in `.github/release/install-bun.sh`; the product's
  hosts get theirs from its setup). The one exception is `.github/release/kinstall.sh`: a release tree with a `bun.lock`
  installs with `bun install --frozen-lockfile`, an older one (only `package-lock.json`, immutable) with `npm ci`, so
  upgrade tests from old releases keep working. Keep it until no release before the Bun move can be a baseline.
- **Supply chain**: actions by SHA, tools by version and checksum, nothing under 7 days old unless a security fix.
  Exceptions live in `.github/supply-chain-exceptions.yaml`.
- **Keep in sync with the product**: `site/prompt.md` (its owner MCP tool names and setup steps) and the pages that
  describe the board (`index`, `start/`, `install/`, `workspace/`, `agents/`, `apps/`, `modules/`,
  `_partials/board-mock.html`, `llms.txt`) follow the product's board layout, onboarding and owner MCP tools. What to
  check is in the product `CLAUDE.md` "Keep in sync".
- **Neutral examples** (`acme`, `example.com`); no real names, emails, hostnames or IPs.
- **PRs**: branch, PR against `main`, Conventional Commit title (`fix(installer): …`, `feat(release): …`,
  `docs(site): …`); squash-only. A change spanning both repos lands the product PR first, then the distro one.
