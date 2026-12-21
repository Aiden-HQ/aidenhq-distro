# aidenhq-distro: guide for coding agents and contributors

How AidenHQ reaches a server: the installer (`curl -fsSL https://get.aidenhq.ai | sh`), the aidenhq.ai site and its
Worker, and the release manifests that pin one tested product commit. The product itself (kernel, board,
official modules) lives in [Aiden-HQ/AidenHQ](https://github.com/Aiden-HQ/AidenHQ); its `CLAUDE.md` "Conventions"
section applies here too.

Start with [README.md](README.md) (layout, releases, the daily cut, release notes, the stable channel, graduation, get.aidenhq.ai) and
[INSTALL.md](INSTALL.md) (what the installer does). Rules: [CONTRIBUTING.md](CONTRIBUTING.md). Put personal notes in a
gitignored `CLAUDE.local.md`, never in this file. The legacy release line is on the `legacy` branch (history only).

## Layout

- `core/install.sh`: the installer, one POSIX sh file; `core/test.sh` tests it offline. A published release bakes in its name, its
  manifest's sha256 and the distro commit; get.aidenhq.ai serves the stable channel's newest release's copy.
- `core/releases/<name>.json`: one manifest per release (tags `core-*`), with `<name>.json.sigstore.json` beside it (and `core/stable.json.sigstore.json`):
  the Sigstore bundle installed updaters fetch and verify instead of the plain file. Only `sign-core.yml` makes them; never hand-edit one. `core/stable.json`: the stable channel installed updaters
  read; only `promote.ts` writes it.
- `.github/workflows/`: `ci` (installer, release scripts, site), `release-core` (stage 1: build, notes, the telemetry gate, cut; stage 2 on the tag:
  verify, publish as pre-release), `core-nightly` (the daily cut), `core-weekly` (the security rebuild), `graduate-core` (fresh
  and upgrade installs on hosted runners, then promotion: the channel's newest and GitHub's latest), `sign-core` (Sigstore keyless signing of
  `core/stable.json` and each release manifest, the identity installed updaters trust; also the backfill), `mirror-ar` (Artifact
  Registry mirror), `mirror-product` (the counterpart release on the product repo), `library`. Their scripts are in `.github/core/` (`changelog.ts` + `notes.mjs` write the release notes;
  `install-bun.sh` pins Bun).
- `installer/cloud/aidenhq-cloud.sh`: the cloud one-click script the site's cloud guide fills in.
- `library/`: the library index (`marketplace.json`, `advisories.json`, `CONTRIBUTING.md`, `AUDIT.md`: how third parties list a
  module or recipe). `.github/workflows/library.yml` checks and audits every PR that touches it with the scripts in `.github/library/`
  (they run from the base branch; the PR's index is data, never executed). Installed instances read `advisories.json` at main's head.
- `site/`: the aidenhq.ai pages. Plain HTML with `<!--#include NAME-->` partials from `site/_partials/`; every page has
  a markdown twin (`index.md`) and a sitemap entry.
- `web/`, `wrangler.jsonc`: the Cloudflare Worker serving the site and get.aidenhq.ai. `web/public/` is generated.

## Build and test

Offline, no token or key needed. Node 24 runs the site scripts (the library check runs under Bun: it parses `manifest.yaml` with
`Bun.YAML`); Bun 1.4.5 runs the tests (`sh .github/core/install-bun.sh` installs it, sha256-checked, and prints the bin directory to
put on PATH).

```sh
sh core/test.sh && dash core/test.sh   # installer checks (CI also runs shellcheck on every .sh)
bun test ./.github/core/ ./.github/library/check.test.mjs
(cd .github/core && bun install && ./node_modules/.bin/tsc -p tsconfig.json)   # release scripts typecheck
sh web/build.sh && bun test ./web/worker.test.mjs   # site build + web/check-site.mjs (tags, links, twins, sitemap)
```

Run them before a PR that touches what they cover; CI (`.github/workflows/ci.yml`) runs all of them.

## Conventions

- **Releases are cut, not edited.** Never hand-edit a cut `core/releases/*.json`; a failed release's name is used up.
- **Never delete a published release, tag or asset** that a host may read: every legacy release (legacy updaters read
  `releases/<name>.json` at its own tag, and its asset) and every release the stable channel lists.
- **The installer stays POSIX sh**: it must pass `shellcheck` and run under `dash`. It verifies everything it fetches by sha256 before
  running it; it never weakens a check (disk, digest, sha) to make a test pass.
- **Graduation is the gate.** Every cut publishes as a pre-release with `make_latest: "false"`; only `promote.ts` (graduate-core, or a
  maintainer by hand) makes a release the channel's newest and GitHub's latest. Never move latest to an older release, and keep
  legacy names off the core line (`core-*` tags only, manifests only in `core/releases/`).
- **Site changes**: edit `site/`, run `sh web/build.sh`, keep each page's markdown twin and sitemap entry in step. Pages
  deploy by hand (`RELEASE_READ_TOKEN=… sh web/build.sh && bunx wrangler@4.160.0 deploy`, after setting `compatibility_date` in `wrangler.jsonc` to the newest date the pinned wrangler supports (its startup error names it): the token makes `/library/` list the stable
  channel's newest release's modules; without it the build uses `web/library-fixture.json`, for CI and local builds only; refresh the
  fixture with `node web/library.mjs --fixture <product>/core/modules`); releases need no site deploy.
- **Package managers**: Bun is the one (pinned 1.4.5, sha256-checked in `.github/core/install-bun.sh`).
- **The Worker** (`web/`, `wrangler.jsonc`) follows `[R:delivery.workers]` in the product's `docs/conventions-safety-delivery.md`.
- **Supply chain**: actions by SHA, tools by version and checksum, nothing under 7 days old unless a security fix.
  Exceptions live in `.github/supply-chain-exceptions.yaml`.
- **Keep in sync with the product**: `site/prompt.md` (its owner MCP tool names and setup steps) and the pages that
  describe the board (`index`, `start/`, `install/`, `workspace/`, `agents/`, `apps/`, `modules/`,
  `_partials/board-mock.html`, `llms.txt`) follow the product's board layout, onboarding and owner MCP tools. What to
  check is in the product `CLAUDE.md` "Keep in sync".
- **Neutral examples** (`acme`, `example.com`); no real names, emails, hostnames or IPs.
- **PRs**: branch, PR against `main`, Conventional Commit title (`fix(installer): …`, `feat(release): …`,
  `docs(site): …`); squash-only. A change spanning both repos lands the product PR first, then the distro one.
