# Install AidenHQ

You need a server or a Mac, an authenticator app and an AI model (an OpenRouter key, or a ChatGPT or Claude plan). For Gmail, you also make your own Google sign-in app.

## Set up a rented server

No terminal at any step.

[Start with a rented server](https://aidenhq.ai/install/cloud/)

- Make an account with Hetzner or DigitalOcean.

- Our guide writes a script. Paste it when you create the server.

- Wait for it to install, then open your private link.

The server is billed by your provider; checkout shows the price.

## Use my own Linux server or Mac

Run this on a fresh Ubuntu 24.04, Ubuntu 26.04 or Debian 13 server, or on your Mac.

```
curl -fsSL https://get.aidenhq.ai | sh
```

It asks for your email, installs what it needs and prints your setup link. The link works once, for 24 hours, and the installer says which device can open it.

Renting from Hostinger? Choose Ubuntu 24.04, connect over SSH and use this command.

Or hand the job to Claude Code, Codex or another coding agent:

```
Set up AidenHQ on my server by following https://aidenhq.ai/prompt.md
```

[All installer options](https://github.com/Aiden-HQ/aidenhq-distro/blob/main/INSTALL.md)

## Before you rent a server

Check you can do the mail step for your kind of account. It is the fiddliest part. You can also skip mail and connect it later.

### Personal Gmail

- You can open [Google Cloud](https://console.cloud.google.com/projectcreate) and create a free project.
- You will make an External app, add yourself as a test user and publish it, so sign-in does not expire every 7 days.
- Google warns that the app is not verified. That is expected: it is your own app.

### Google Workspace

- You can create a project in [Google Cloud](https://console.cloud.google.com/projectcreate), or a colleague can give you the app’s client ID and secret.
- You will make an Internal app.
- Your Workspace admin may need to allow it. Ask first.

### Outlook

- You can register an app in [Microsoft Entra](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade).
- Your Microsoft 365 admin may need to let you do that.
- An admin may also need to approve mail and calendar access once. Ask first.

## The details

A server: 2 cores, 6 GB memory and 60 GB free disk at least (4 cores, 8 GB and 100 GB are better), on Ubuntu 24.04, Ubuntu 26.04 or Debian 13.

Or a Mac: macOS 13 or later, 12 GB memory, 60 GB free. A sleeping Mac pauses your agents.

An AI model: You connect it in the chat after setup: an OpenRouter key, or a ChatGPT plan (Plus, Pro or Business) or Claude plan (Pro, Max, or a Team or Enterprise seat with Claude Code). You pay your provider.

An authenticator app: Any app that makes six-digit sign-in codes on your phone.

Time: The install runs by itself and takes about 10 minutes; it varies with the server. The first mail connection takes longer than the rest.

Money: AidenHQ is free and open source. You pay for the server and the model. New AI calls stop when recorded use reaches $50 a day, until you change the limit.

## After you open the link

### Make your account

A password, then your authenticator.

### Say hello to Aiden

You land in a chat with him. One tap asks “Show me which messages need my reply”.

### Connect a model and your mail

Connect a model from the chat, then ask which messages need your reply. Aiden offers Gmail or Outlook right there; the first time is a guided setup, and you come back to the same chat.

### Updates

Tested releases install overnight. You can turn that off in Settings.

Installing for someone else, or are you an AI agent? Follow [prompt.md](https://aidenhq.ai/prompt.md).

---

Install: https://aidenhq.ai/install/index.md. All pages: https://aidenhq.ai/llms.txt
