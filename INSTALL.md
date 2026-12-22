# Install AidenHQ

On a Linux server or VM with SSH access, or on a Mac:

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

The installer (`core/install.sh`, one POSIX sh file) checks the machine, fetches the release's manifest and the updater binary for
this CPU, verifies both by sha256 before running anything it fetched, installs the updater (`/usr/local/lib/aidenhq/aidenhq-updater`)
and hands the install to it. The updater installs AidenHQ and prints one setup link, plus machine-readable lines for scripts and
agents: `AIDENHQ_SETUP_URL=`, `AIDENHQ_EXPOSURE=` (the mode the install ended in), `AIDENHQ_BOARD_URL=` (the board; `/mcp` on it is
the owner MCP), `AIDENHQ_SSH_TUNNEL=` in local mode, and `AIDENHQ_PROGRESS=` lines along the way. Everything after that happens in
your browser: the link works once, for 24 hours. You make your account (password, then authenticator), land in a chat with
Aiden and connect a model there. Which device opens the link depends on the exposure, and
the installer says so beside it: any computer or phone (`public`), one on your tailnet (`tailscale`), the computer running the
SSH tunnel, which stays open while you use the board (`local`), or, for a `local` Mac install, the Mac itself.

`get.aidenhq.ai` is a Cloudflare Worker (`web/worker.js`) that serves, as `text/plain`, the `install.sh` of the stable channel's
newest release (`core/stable.json`; README "get.aidenhq.ai"): the asset GitHub published for that release, with its manifest's
sha256 baked in. Each release's own `install.sh` asset installs that release:

```sh
curl -fsSL https://github.com/Aiden-HQ/aidenhq-distro/releases/download/<release>/install.sh | sh
```

To read the script before running it:

```sh
curl -fsSLo install.sh https://get.aidenhq.ai && less install.sh && sh install.sh
```

## What you need

| | Minimum (refused below) | Recommended |
|---|---|---|
| OS | Ubuntu 24.04 (noble), Ubuntu 26.04 (resolute) or Debian 13 (trixie), apt and systemd as PID 1 (not WSL, not a container) | Ubuntu 24.04 or 26.04 |
| CPU | amd64 or arm64 | 4 cores or more |
| RAM | 6 GB | 8 GB or more |
| Free disk on `/var/lib` | 60 GB (on a rerun, what AidenHQ already holds in Docker counts) | a 100 GB disk |

Every problem is listed at once, before anything changes. Windows can't host AidenHQ; use a Linux VM. On a Mac, run the same
command: it makes the Linux VM for you.

## On a Mac

AidenHQ's security gates need Linux, so on macOS the installer makes an Ubuntu 24.04 VM named `aidenhq` with
[Lima](https://lima-vm.io) on Apple's Virtualization framework and runs its own Linux path inside it. It never uses sudo on the Mac.

- **Needs** macOS 13 or later, Apple silicon or Intel.
- **Lima**: an existing `limactl` 2.0 or newer is used; otherwise Lima 2.3.0 is downloaded, checked against a pinned sha256 and
  unpacked into `~/.aidenhq/lima`. The Ubuntu cloud image is pinned by sha256 too.
- **Size**: half the Mac's cores (4 to 8), half its memory (8 to 16 GB, leaving macOS at least 4) and a 100 GB sparse disk in
  `~/.lima/aidenhq`. Override when the VM is made with `AIDENHQ_VM_CPUS`, `AIDENHQ_VM_MEMORY` and `AIDENHQ_VM_DISK` (GB); later,
  `limactl stop aidenhq` then `limactl edit aidenhq --cpus N --memory GB --disk GB` (the disk only grows).
- **Isolation**: no Mac folder is shared with the VM; only the board (3121) and the apps' gate (3130) are forwarded, to the Mac's
  localhost.
- **Secrets** (`OPENROUTER_KEY`, `TS_AUTHKEY`) go into the VM over stdin as a 0600 file that is sourced and shredded there.
- **Start at login**: the LaunchAgent `~/Library/LaunchAgents/ai.aidenhq.vm.plist` runs `limactl start aidenhq --foreground`.
  `AIDENHQ_KEEP_AWAKE=1` runs it under `caffeinate -s` (system sleep held off on power while the VM runs); `0` undoes it.

## Options

Pass options with `sh -s --`, for example `curl -fsSL https://get.aidenhq.ai | sh -s -- --dry-run`.

| Flag | Environment | |
|---|---|---|
| `--exposure <mode>` | `AIDENHQ_EXPOSURE` | how you reach the board: `auto` (default), `public` (HTTPS on the server's public IP, behind your password and authenticator), `tailscale` (your tailnet) or `local` (loopback, through the SSH tunnel the installer prints). Run again with another mode to switch. A host still on the retired Cloudflare tunnel must switch to `tailscale` or `public` first: the installer refuses a release that no longer ships cloudflared until it has |
| `--no-tailscale` | `AIDENHQ_NO_TAILSCALE=1` | leave Tailscale out |
| `--one-click` | `AIDENHQ_ONE_CLICK=1` | the cloud one-click install (`installer/cloud/aidenhq-cloud.sh`): needs `--setup-token-hash`, and fails instead of falling back to local |
| `--setup-token-hash <hex>` | `AIDENHQ_SETUP_TOKEN_HASH` | the SHA-256 (64 lowercase hex) of the setup token you hold; only the hash reaches the server |
| `--dry-run` | | check the host and the release; change nothing |
| `--verbose` | `AIDENHQ_VERBOSE=1` | show the updater's own detail |
| `--release <name>` | | a release other than the baked one (the updater then checks it against the file at its tag) |
| `--release-file <file>` | `AIDENHQ_RELEASE_FILE` | the manifest from a file (mirrors, air-gapped installs, tests) |
| `--link` | | print a new one-time setup link |
| `--reset <email>` | | end that owner's sessions and lift a lockout; prints a recovery link |
| `--uninstall` | | stop AidenHQ and remove its service; its data, secrets and master key are kept |

Other inputs: `AIDENHQ_OWNER_EMAIL` and `AIDENHQ_OWNER_NAME` (the board's owner account), `OPENROUTER_KEY` (the model key; the
first-run page asks when unset) and `TS_AUTHKEY` (joins a host that is not on a tailnet, so `auto` picks `tailscale`). `AIDENHQ_TELEMETRY=off` or `DO_NOT_TRACK=1` opts out of product telemetry; the installer passes both to the updater (and into the Mac VM, where it also sets `AIDENHQ_HOST_KIND=mac-vm`). Secrets go
to the updater through root-only files in `/run`, written over a pipe and deleted afterwards, never argv.

## Re-runs, updates and logs

- **Re-runs** are safe. On a host that already runs AidenHQ the updater's own stop selection decides what it installs, so a rerun
  never jumps past a required stop; the installer runs it again while it moves, so one rerun ends on the newest release.
- **Updates.** The install updates itself only to releases the stable channel (`core/stable.json`) names, taking every required
  stop on its way (README "The stable channel"). Releases are promoted there by graduation.
- **A legacy server** (one installed before the core) is moved onto the core by the installer itself when the release names a stop it
  has not reached: through the cutover release, the first in the `min_from` chain whose manifest's `legacy` is the product the server
  last applied (`<checkout>/data/applied-product`). That release's updater is checked like the bridge's own runner checks it (its tag's
  commit on the distro's main, its release file at that commit, the binary's sha256, its selftest), `aidenhq-updater cutover` moves
  the server, and the run goes on through the stops to the release. A move the updater recorded and has not settled
  (`/var/lib/aidenhq/updater/cutover.json`, read under the updater's lock) is carried on, on the release it recorded, never started
  again. A move that stops says where it stopped; running the same install line again carries it on (or, after a rollback, tries again).
- **Logs**: `/var/log/aidenhq-install.log` (mode 0600).

## Trust

The installer is the one `curl | sh` the project allows (`.github/supply-chain-exceptions.yaml`). It is served only from a tagged
release, and it verifies what it fetches: the manifest against the sha256 baked into the script when the release was published, the
updater binary against the digest the manifest names, and the updater's own selftest before installing it. The updater then takes
only releases the stable channel names, reads each manifest from `core/releases/` on this repository's `main`, refuses a downgrade
or an image outside `ghcr.io/aiden-hq/` and the pinned upstream repositories, and pulls every image by the digest the manifest pins.
It sends no telemetry.

## Test

```sh
sh core/test.sh     # offline: the installer's host and release checks, each kind of tampering stops it
```
