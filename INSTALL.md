# Install AidenHQ

On a Linux server or VM with SSH access:

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

It checks the machine, asks for your email (the board's owner account), fetches and verifies the release, runs the
product's unattended setup (which installs the host packages and starts AidenHQ) and prints one link (plus the machine-readable `AIDENHQ_SETUP_URL=` line, `AIDENHQ_EXPOSURE=` with the mode the install ended in, `AIDENHQ_BOARD_URL=` with the board's address (`/mcp` on it is the owner MCP), and `AIDENHQ_SSH_TUNNEL=` in local mode, for scripts and agents). Along the way it prints `AIDENHQ_PROGRESS=<n>/<total> <percent>% <step> ~<minutes left>` lines (the percent never goes down and reaches 100 just before the link; the weights are estimates in one table at the top of `install.sh`). Everything after
that happens in your browser: your password and authenticator, then Home's Get started card (your model, your first teammate, your channels). The vault recovery key stays in the root-only file `/root/aidenhq-vault-recovery.txt` on the server; the browser never shows it.

`get.aidenhq.ai` is a Cloudflare Worker (`web/worker.js`) that serves the latest graduated release's `install.sh` (its release file's digest baked in) as `text/plain`: exactly the asset GitHub published once the release passed its install-and-test and then graduated (a test instance upgraded to it and passed its checks; README "get.aidenhq.ai", "Release graduation"). To read the script before running it:

```sh
curl -fsSLo install.sh https://get.aidenhq.ai && less install.sh && sh install.sh
```

## New core (pre-release)

The rebuilt core ships on its own release line, as `core-*` pre-releases that `get.aidenhq.ai` does not serve yet. Install one from a core release's own asset URL, naming a published tag from the [releases](https://github.com/Aiden-HQ/aidenhq-distro/releases), for example `core-2026.12.7`:

```sh
curl -fsSL https://github.com/Aiden-HQ/aidenhq-distro/releases/download/core-2026.12.7/install.sh | sh
```

- **Ubuntu 24.04 (noble) only.** The core installer refuses any other codename, so Ubuntu 22.04, 26.04 and Debian are not yet supported on this line (the legacy installer below still is).
- It checks the host, verifies the release manifest and the updater binary by sha256, installs the updater and hands the install to it. The release keeps its pre-release flag: installs do not move onto the core line by themselves.
- **Local exposure.** With `--exposure local` (or no Tailscale and no public address) the board listens on the server only, so keep the `AIDENHQ_SSH_TUNNEL=` tunnel the installer prints open on your laptop and open the setup link through it, as the legacy installer does.
- **Secrets.** `OPENROUTER_KEY` (the model key; the first-run page asks when unset) and `TS_AUTHKEY` (joins a host that is not on a tailnet, so `auto` picks `tailscale`; ignored with `--no-tailscale`) go to the updater through root-only files in `/run`, written over a pipe and deleted afterwards, never argv.
- **Offline mirror.** `--mirror <dir>` installs without reaching GitHub or a registry. On a connected machine with Docker run `sh core/make-mirror.sh core-<name> <dir>` (from a checkout of this repository), copy `<dir>` to the server and run the release's own `install.sh --mirror <dir>`, from a copy you trust: `make-mirror.sh` prints its sha256 to compare with the release page, because the installer's baked checksum is the only check offline. The directory holds the release's `core-<name>.json` and `install.sh`, the updater binaries `aidenhq-updater-linux-amd64` and `-arm64`, and `images/*.tar`, one per image the manifest names, each saved under a `<repository>:mirror` tag so its digest still resolves after `docker load` (build it on the server's CPU architecture; the host's Docker needs the containerd image store, the default on a new Docker 29 install). The host's pinned packages (Docker, the compose plugin, runsc, the base tools and, unless `--no-tailscale`, tailscale) must already be installed: the installer names any that are missing. A mirror installs a new host, or the same or a newer release over it; it is for a Linux host, not a Mac. Only a release cut after the product's mirror support can be mirrored (an earlier updater ignores `--mirror`).
- **After the install:** `--link` prints a new one-time setup link; `--reset <email>` ends that owner's sessions and lifts a lockout, printing a recovery link.

## What you need

The legacy installer (`get.aidenhq.ai`) accepts a wider OS matrix than the new core.

| | Minimum (refused below) | Recommended |
|---|---|---|
| OS, legacy installer | Ubuntu 22.04, 24.04 or 26.04; Debian 12 or 13 (apt only: other package managers are refused up front) | Ubuntu 24.04 |
| OS, new core installer | Ubuntu 24.04 (noble) only; 22.04, 26.04 and Debian are refused | Ubuntu 24.04 |
| CPU | 2 cores, amd64 or arm64 | 4 or more |
| RAM | 6 GB | 8 GB or more |
| Free disk | 60 GB | a 100 GB disk |
| Init | systemd as PID 1 (not WSL, not a container) | |

Windows can't host AidenHQ; use a Linux VM. On a Mac, run the same command: it makes the Linux VM for you (see
[On a Mac](#on-a-mac)).

## On a Mac

AidenHQ's security gates need Linux (bwrap user namespaces, pasta, gVisor, the gocryptfs vault, systemd, AppArmor), so on
macOS the installer makes an Ubuntu 24.04 VM named `aidenhq` with [Lima](https://lima-vm.io) on Apple's Virtualization
framework and runs its own Linux path inside it, unchanged. It never uses sudo on the Mac.

- **Needs** macOS 13 or later, Apple silicon or Intel, 12 GB of memory or more (16 GB recommended) and 60 GB free.
- **Lima**: an existing `limactl` 2.0 or newer (Homebrew's, say) is used; otherwise Lima 2.3.0 is downloaded from its GitHub
  release, checked against a pinned sha256 and unpacked into `~/.aidenhq/lima`. The Ubuntu cloud image is pinned by sha256 too.
- **Size**: half the Mac's cores (4 to 8) and half its memory (8 to 16 GB, leaving macOS at least 4), and a 100 GB disk
  that is a sparse file in `~/.lima/aidenhq` (it takes only what is used). Override when the VM is made with
  `AIDENHQ_VM_CPUS`, `AIDENHQ_VM_MEMORY` and `AIDENHQ_VM_DISK` (GB). Later: `limactl stop aidenhq`,
  `limactl edit aidenhq --cpus 6 --memory 12 --disk 150` (the disk only grows), then run the installer again (it starts
  the VM under its login agent).
- **Isolation**: no Mac folder is shared with the VM, and only its browser ports are forwarded, to the Mac's localhost: the
  board (3121), sign-in (3120) and the owner's apps (3130, `<app>.localhost:3130`); every other port stays inside the VM.
- **The link**: with `--no-tailscale` the setup link is `http://localhost:3120/setup?token=...`: open it on the Mac, no tunnel.
  With Tailscale the VM joins your tailnet as its own machine and the link is its tailnet address.
- **Secrets** (`OPENROUTER_KEY`, `TS_AUTHKEY`, `AIDENHQ_GITHUB_TOKEN`, ...) go into the VM over stdin as a 0600 file that
  is sourced and shredded there: never on a command line, never in Lima's config.
- **Start at login**: a LaunchAgent, `~/Library/LaunchAgents/ai.aidenhq.vm.plist`, runs `limactl start aidenhq
  --foreground`. `limactl stop aidenhq` stops the VM until the next login or installer run;
  `launchctl kickstart gui/$(id -u)/ai.aidenhq.vm` starts it again now (a plain `limactl start aidenhq` runs it outside the
  agent, so without keep-awake).
- **Sleep**: a Mac that sleeps pauses every agent. The installer asks once whether to keep the Mac awake while the VM
  runs (`AIDENHQ_KEEP_AWAKE=1` or `0` without a terminal; the default there is no). Yes runs the VM under
  `caffeinate -s`, which holds off system sleep on power only, while the VM runs; it changes no power settings, and
  closing a laptop's lid or running on battery still sleeps it. Run the installer again with `AIDENHQ_KEEP_AWAKE=0` to undo it.
- **Uninstall**: `--uninstall` deletes the VM and, with it, everything AidenHQ kept there (data, vault, instance checkout),
  unlike on Linux where data stays. It asks you to type `delete`; without a terminal it needs `AIDENHQ_CONFIRM_DELETE_VM=1`.
  It keeps Lima's image cache (`~/Library/Caches/lima`) and a Lima you installed yourself.

## Options

Pass options with `sh -s --`, for example `curl -fsSL https://get.aidenhq.ai | sh -s -- --dry-run`. Each option also
has an environment form.

| Flag | Environment | |
|---|---|---|
| `--release <name>` | `AIDENHQ_RELEASE` | release to install (default and only: the one the script was cut with; each release's own `install.sh` installs it) |
| `--dir <path>` | `AIDENHQ_DIR` | product checkout (default `~<user>/aidenhq`) |
| `--non-interactive` | `AIDENHQ_NON_INTERACTIVE=1` | never wait on a terminal (implied when there is none) |
| `--dry-run` | `AIDENHQ_DRY_RUN=1` | detect and print the plan; change nothing |
| `--exposure <mode>` | `AIDENHQ_EXPOSURE` | how you reach the board: `public` (HTTPS on the server's public IP, behind your password and authenticator), `tailscale` (your tailnet), `cloudflare` (your own domain through a Cloudflare tunnel, nothing open inbound; needs `--domain`; setup prints one Cloudflare sign-in link to open and Authorize, and falls back to `local` after 15 minutes without it, or keeps a working `public` board when switching from it, saying so in the output) or `local` (loopback, through the SSH tunnel the installer prints). Unset, the release's setup picks (a rerun keeps the mode). Run the installer again with another mode to switch |
| `--domain <zone>` | `AIDENHQ_DOMAIN` | a domain (zone) on your Cloudflare account, e.g. `example.com`; required with, and only valid with, `--exposure cloudflare`. Needs a release that includes the product's Cloudflare exposure |
| `--no-tailscale` | `AIDENHQ_NO_TAILSCALE=1` | the same as `--exposure local` |
| `--one-click` | `AIDENHQ_ONE_CLICK=1` | the cloud one-click install: needs `--setup-token-hash` and `--exposure public`, implies `--non-interactive`. It prints no setup link (you already hold it), and a public HTTPS that doesn't come up fails the install instead of falling back to local. Refuses a release that predates one-click setup |
| `--setup-token-hash <hex>` | `AIDENHQ_SETUP_TOKEN_HASH` | the SHA-256 (64 lowercase hex) of the setup token you hold; only the hash reaches the server |
| `--uninstall` | `AIDENHQ_UNINSTALL=1` | stop and remove the services; keep data, vault, instance repo and packages |
| `--verbose` | `AIDENHQ_VERBOSE=1` | stream every command's output |

Other inputs:

- `AIDENHQ_OWNER_EMAIL`: the email of the board's owner account. Asked for on a terminal when unset; with no terminal
  the installer refuses before changing anything.
- `AIDENHQ_OWNER_NAME`: the owner's name (default: the service user's name).
- `AIDENHQ_TIMEZONE`: the owner's IANA timezone (`Asia/Dubai`), used for schedules and the morning brief. Default: the host's
  zone; on a Mac, this Mac's (the VM's clock is UTC).
- `AIDENHQ_USER`: the service user when you run as root. The service user must have uid 1000 (the Paperclip container runs as
  that uid). Unset, the installer uses the server's normal login user with uid 1000 (a cloud image's `ubuntu`); if uid 1000
  is free it creates `aidenhq` with uid 1000, passwordless sudo and root's SSH keys; if
  uid 1000 belongs to a system account it refuses before changing anything.
- `OPENROUTER_KEY` (or `OPENROUTER_MANAGEMENT_KEY`) and `TS_AUTHKEY`: optional secrets. They go to the product's setup in a
  root-only config file (deleted afterwards) and are never printed. Without a model key the first-run page asks for it; without
  `TS_AUTHKEY` a host off the tailnet keeps the board on loopback, reached through the SSH tunnel the installer prints.
- `AIDENHQ_GITHUB_TOKEN`: a token for private repos. Setup gets it in its own root-only file for its one fetch; it is never
  written into the checkout.
- `AIDENHQ_RELEASE_FILE`, `AIDENHQ_RELEASE_URL`, `AIDENHQ_GIT_BASE`: for mirrors, air-gapped installs and tests.

## Re-runs, logs and removal

- **Re-runs.** Running the script again is safe: every step, including the product's setup, is idempotent, and every
  checkout is re-verified before anything in it runs.
- **Upgrades.** An install updates itself: each night (02:00-05:00 in your timezone) it installs a newer release, verified
  the same way, through the normal apply, and goes back to the previous release if the health check after it fails. Turn
  it off with `auto_update: "off"` in Settings; the board's Settings > Instance shows what's available and has Update now.
  Installs from 2026.11.2 or earlier, and installs of the release before one whose notes start by saying so
  (`upgrade_from_previous: "manual"`, below), upgrade once by hand: run the same command again
  (`curl -fsSL https://get.aidenhq.ai | sh`, as the same user). It reads the existing instance (its release and owner email),
  says `upgrading from <old> to <new>`, verifies the new release as on day one, moves the instance's pin (one commit) and
  applies; if that apply fails, the server is back on the old release and the pin commit is reverted. An installer older than the release the server runs is refused: downgrades never happen.
  Releases after the bridge are named `v2026.12.20`: an install from before it moves to the bridge by itself, then on. If
  that bridge install failed after its pin moved, or a rollback took the server below the bridge, run the same command
  again (the current installer reads either name).
- **Logs.** The log is `/var/log/aidenhq-install.log` when run as root, otherwise `~/.aidenhq/install.log` (mode 0600). On
  failure the installer prints the step, the last log lines and the log path.
- **Removal.** `--uninstall` stops and removes the services and lists what it kept.

## What it sets from the machine

| | Rule | 4 vCPU, 8 GB, 100 GB | 20 threads, 64 GB, 460 GB |
|---|---|---|---|
| Runner `max_concurrent` (setup's `MAX_CONCURRENT`) | min(cores − 2, (RAM GB − 4) / 1.5), 1..16 | 2 | 16 |
| Runner `timeout_minutes` (`TIMEOUT_MINUTES`) | 60 up to 4 jobs, 90 up to 8, else 120 | 60 | 120 |
| CI runners (`CI_RUNNERS`) | min((cores − 2) / 4, (RAM GB − 4) / 4), 1..4; started by setup once the GitHub App exists | 1 | 4 |
| Disk reserve (disk guard prunes below it, every 15 min) | max(15 GB, 10% of disk) | 15 GB | 45 GB |
| Docker build cache GC | 10% of disk, 10..50 GB | 10 GB | 45 GB |
| Container logs | json-file 10m × 3; 50m × 5 on disks of 200 GB or more | 10m × 3 | 50m × 5 |
| journald cap | 1 GB; 2 GB on disks of 200 GB or more | 1G | 2G |

The three sizing values go to the product's setup in its environment; setup writes them to `config/runner.yaml` and the
CI runner units. Docker settings are added only where `daemon.json` doesn't already set them. The product's
`prune-docker.timer` is turned on.

## Trust

The installer is the one `curl | sh` the project allows. It is served only from a tagged release, and it verifies
everything it fetches:

- the release file, against the sha256 baked into the tagged script when the release was cut (a release the script
  wasn't cut for, or an uncut copy, is refused unless you pass a local `AIDENHQ_RELEASE_FILE`);
- the product (the kernel and, in its `modules/`, the official modules) at the release's exact sha (HEAD must equal the
  pin, with no tracked changes);
- the host packages are not the installer's: the verified kernel's own `ops/vm/setup.sh` installs them from the key
  fingerprints, repositories and exact versions in its `ops/vm/pins.json`.

Before root runs the product's setup, the installer verifies the checkout again, this time as root, against a
root-owned clone. That check ignores the service user's `.git` and any replace refs. Secrets reach setup only in a config
file that `mktemp` creates as a new root-owned 0600 file in `/run`, deleted afterwards; every value is checked first: no quotes,
`$`, backticks or control characters. Tokens are only ever sent with curl, which doesn't pass them on through redirects to
another host.

It sends no telemetry.

The new instance pins the release it was installed from (`release:` in `instance.yaml`, with the distro commit it was cut
from); every apply reads that file again at that commit and refuses a kernel other than the release's.

Running the installer again on a server that already runs AidenHQ upgrades it (or repairs it on the same release; an
older release is refused). The product's setup moves the instance's pin in one commit: `product:`, `release:`, and the
instance's `aidenhq` marketplace entry is dropped, since the official modules now ship inside the product. Other
marketplaces (third-party modules) stay as they are. If the apply then fails, that commit is reverted. The installer
itself never edits `instance.yaml`.

## Releases

A release is cut by pushing its tag (`2026.11.18`, a day's second cut `2026.11.18.1`) on a `main` commit whose
`releases/<tag>.json` names a real product sha. A release file pins:

- `kernel`: one commit of [AidenHQ](https://github.com/Aiden-HQ/AidenHQ) on its `main`, which holds the kernel and the
  official modules (its `modules/`); `kernel_repo` names that repository (optional, `Aiden-HQ/AidenHQ` by default);
- `images`: each prebuilt image by digest (`ghcr.io/aiden-hq/<name>@sha256:…`), built from that commit;
- `notes` (optional) and `tested` (written when the release is published);
- `upgrade_from_previous: "manual"` (optional, the owner's call for one cut): the last release's updater can't land this
  one, so its installs upgrade by running the installer again. Its first note should say so; the
  release check then skips the last release's (advisory) AI review of the update, and graduation upgrades its test instance that way.

It has no `marketplace` or `modules` entries: third-party modules are the instance's own marketplaces in
`instance.yaml`, never part of a release. `.github/workflows/release.yml` then installs exactly that set on GitHub-hosted runners (this script's own fetch
and verify), checks that its kernel is on product main with its CI green there, checks that the last graduated release's default install upgrades to it
(`.github/release/upgrade.sh`: that release's own updater's pin, then the new product's staged compile; that release's AI review of the update is advisory and only warns), writes `tested`, bakes the file's sha256 and the commit into `install.sh` and
publishes both as the release's assets (a draft until they are checked) as a GitHub pre-release. Never to a branch.

A pre-release is not offered to anyone yet. `.github/workflows/graduate.yml` graduates it: a fresh install of the current
latest release on a GitHub-hosted runner goes through a new owner's first run, upgrades to it with its own installed updater
and passes its checks (it runs the release, its last generation is good and a fresh chat with Aiden gets a reply; README
"Release graduation"). Only then does it become a full release and GitHub's latest, which installs update to and `get.aidenhq.ai` serves. A release
that fails stays a pre-release, marked `graduation: failed <run>` in its notes, and an issue is opened; delete that line to
have it tested again. To graduate one by hand: `gh release edit <tag> -R Aiden-HQ/aidenhq-distro --prerelease=false --latest`
(README "Release graduation").

A release file may carry `notes`: an array of strings saying what changed (the nightly writes them: Highlights first, then `New:`, `Improved:` and
`Fixed:` items and one `Under the hood:` line). Installs show them when the release is available, and in the message after it installs.

Installs pick a new release up on their own (the product's `kernel/src/updates.ts`): they read the newest release tag
over https from this repository that is a graduated release (published and not a pre-release, from GitHub's Releases API),
and install it only when its tag commit is on `main`, its product commit is on the
product's `main` and descends from what the install runs, and the published `<release>.json` asset equals the
file at the tag with the `tested` stamp of a successful `release.yml` run on that commit. A tag without a published, tested
release is never installed, and a newer broken one doesn't hide the newest valid one.

`releases/2026.11.json`, `2026.11.1.json` and `2026.11.2.json` are the older two-repo shape (a `marketplace` and a
`modules` map beside the kernel). They stay as they were cut, since their digests are baked into published installers;
an install on 2026.11.2 moves to the one-sha shape by running the installer again.

## Test

```sh
sh installer/test.sh     # offline: release verification passes, each kind of tampering stops it; the macOS path with stubs
```
