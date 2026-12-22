# Install AidenHQ your way.

> Install AidenHQ by asking your AI coding agent, or with one command on an Ubuntu 24.04, Ubuntu 26.04 or Debian 13 server or a Mac. Requirements, what you need first, what happens next, and what it costs to run.

Ask your AI coding agent to do it, or run one command yourself, on a fresh Linux server you own or on your Mac. Either
way you get a one-time link to finish setup in your browser.

**Ask your AI agent.** Paste this into Claude Code, Codex or any coding agent. It sets up the server, installs
AidenHQ, checks every step and hands you your link:

```text
Set up AidenHQ on my server by following https://aidenhq.ai/prompt.md
```

**Or run one command** on a fresh Ubuntu 24.04, Ubuntu 26.04 or Debian 13 server, or on your Mac:

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

_Animation: the install command runs on a fresh server, checks it, installs what it needs, verifies the release, starts everything and prints a one-time setup link_

## Pick the one that suits you.

All four end in the same place: your own workspace, with its agents ready for their first job.

### Ask your coding agent

Using Claude Code, Codex or another coding agent? Paste one line and it does the whole install for you, checking each step.

```text
Set up AidenHQ on my server by following https://aidenhq.ai/prompt.md
```

### One command

On the server, as root or a user with sudo. It installs Docker and Node itself, at pinned versions.

```sh
curl -fsSL https://get.aidenhq.ai | sh
```

### Rent a server

No terminal. Create a server at Hetzner, DigitalOcean or Hostinger with one pasted script, then open your private link.

[Read the cloud server guide](https://aidenhq.ai/install/cloud/index.md)

### Step by step

Prefer to read first? The setup guide covers the install, the one-time sign-in link and the first steps on the board.

[Read the setup guide](https://github.com/Aiden-HQ/AidenHQ/blob/main/SETUP.md)

## What you need.

A modest server runs the whole workspace. Reach it over HTTPS on its own address, or on your private network.

- **Server:** Ubuntu 24.04, Ubuntu 26.04 or Debian 13, with systemd
- **Size:** 2 cores, 6 GB memory, 60 GB disk. Recommended: 4 cores, 8 GB, 100 GB
- **Access:** SSH with a key, as root or a user with sudo
- **Or a Mac:** macOS 13 or later, 12 GB memory and 60 GB free. It runs in a lightweight Linux VM

### An AI model key

An OpenRouter key (recommended), or a ChatGPT plan (Plus, Pro or Business) or Claude plan (Pro, Max, or a Team or Enterprise seat with Claude Code) you sign in with. You connect it in the browser after setup, from Aiden's chat or Home, and you can change the model choices later in Settings › Model provider.

### Your tools, when you want them

Telegram, Slack and Google are optional. Connect each one when a teammate needs it, from the board, with your own accounts.

### Private access

The board is behind your password and a one-time code, on your server's own HTTPS address. Prefer another way in? Choose Tailscale so only your devices reach it, or keep it on the server and use an SSH tunnel.

## Your workspace opens.

The installer ends with a setup link that works once, for 24 hours. The installer says which device can open it (any computer for a public address; one on your tailnet for Tailscale; the computer running the SSH tunnel, kept open; or, on a Mac without Tailscale, the Mac itself). Open it in your browser, create your account with a password, then your authenticator, and you are in a chat with Aiden. Connect a model there (an OpenRouter key, or your ChatGPT or Claude plan) and ask him your first question. Home's Get started card then helps you set up your first teammate (Tess) on your own data and choose where your team reaches you.

- **Day one:** your first teammate shows what it found, and Home shows what needs you. Ask Aiden for anything real: a doc to research, a follow-up, an app.
- **Week one:** add the next teammate from Team › Hire, or describe the one you need: Archie, the Agent Architect, looks in your team and the marketplaces first and builds only what is missing.
- **Ongoing:** tested releases install overnight by default. Turn that off in Settings, or choose Update now.
- **From your Claude:** add the board's `/mcp` address to Claude Code or Codex (Settings shows how) and manage AidenHQ from there.
**What it costs**
AidenHQ is free and open source. You bring a server and a model key, set the day, month and per-task spend limits you want, and the Costs page shows where the spend goes. [Spend limits](https://aidenhq.ai/safety/index.md#costs)

**Licence**
The kernel is AGPL-3.0-only. The official modules, the app starter and the design system are MIT, so the apps your agents build carry no AGPL obligations. Commercial licences are available on request.

**For AI agents**
Installing AidenHQ for someone? Follow [prompt.md](https://aidenhq.ai/prompt.md): what to ask, how to handle secrets, the exact commands and how to verify. Every page on this site has a markdown twin (add `index.md` to its path), and [llms.txt](https://aidenhq.ai/llms.txt) lists them all. The full installer options are in the [install reference](https://github.com/Aiden-HQ/aidenhq-distro/blob/main/INSTALL.md).

---

Install: `curl -fsSL https://get.aidenhq.ai | sh` on an Ubuntu 24.04, Ubuntu 26.04 or Debian 13 server, or ask your coding agent to follow [prompt.md](https://aidenhq.ai/prompt.md). Home: [aidenhq.ai](https://aidenhq.ai/index.md). All pages: [llms.txt](https://aidenhq.ai/llms.txt).
