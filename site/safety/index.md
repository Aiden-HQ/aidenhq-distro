# Agents act. You decide what matters.

> Agents act, you decide what matters. Every action that changes something is checked by the system, not the agent: some run by themselves, a second AI checks others, and you approve the rest with one tap.

Agents are free to think, plan and draft. Anything that changes something (a message, a deploy, a merge, a settings change) is checked by the system before it happens, and the important ones come to you with the exact request.

_Animation: Aiden sends an approval card to your phone to raise today's spend limit from $50 to $80 for the research you asked for; you tap Approve and the work continues_

## Three levels, decided by the system.

Which level an action gets is set by rules in code, not by the agent asking. No prompt can talk its way past them, and one setting dials how much runs on its own.

- **Runs by itself:** Safe, reversible steps: updating a task, drafting a reply, reading a doc.
- **A second AI checks it:** Risky steps such as messages to allowed people, some merges and some deploys. On OpenRouter the reviewer is a different AI model family from the one asking.
- **You decide:** New access from a marketplace module, higher spending, or vetoing a decision. One tap from your phone.

| Action | Who decides |
|---|---|
| Update a task or a board | Runs by itself |
| Remind a teammate on Slack | Second AI |
| Merge a reviewed code change | Second AI |
| Deploy a new app version | Runs by itself; a second AI if the app keeps data |
| Give an agent a marketplace tool | You |
| Raise a spend limit | You |
| Share an app with a new group | You |

Each card shows exactly what will happen: the full email text, the exact code change, the precise setting. What you approve is what runs.

## Deterministic guardrails, below the AI.

The rules sit below the AI. They read the real state of things: who asked, what changed, which tool.

### Prompt-injection resistant

Emails, chats and documents are fenced as information, so agents read everything and take orders only from you.

### Tool by tool permissions

Every tool call passes one checkpoint that confirms the agent was granted that exact tool.

### A locked box for code

Coding agents work in a sealed container with no passwords, isolated from the rest of your server.

### Their own identity

Agents speak as clearly labelled assistants with their own identity, so you always know who said what.

### Security on staff

Security Watch hunts known vulnerabilities and files fix tasks; a Red Teamer stress-tests your own apps and agents the way an attacker would.

### Careful with updates

Every component is pinned to an exact version, and a release reaches you only after it has been tested.

## Your server, your keys, your history.

AidenHQ runs on one machine you control. Your settings and history live there and in a private repository you control, and every change is recorded so it can be undone.

- **Locked twice.** The board is behind a password and a one-time code, on your server's HTTPS address, only on your private network (Tailscale), on your own domain through Cloudflare, or through an SSH tunnel: install picks one and you can change it. Opening anything else, such as a shared app, is your decision.
- **An encrypted vault.** Passwords and keys are kept encrypted, out of every prompt; each service gets exactly its own.
- **Logins stay with the connection.** Agents use your tools through a connection that holds the sign-in for them.
- **Full history.** Your settings, custom agents and app registry live in your own private repository. Go back to any earlier version.
- **A record of everything.** Every decision, tool change and AI call is logged.
**Your models, your rules**
Pick any model for each agent, frontier or open-weight, through OpenRouter, with zero data retention enforced on every call so providers keep no copy of your prompts. Or run the whole install on your own ChatGPT or Claude plan; your prompts then go to OpenAI or Anthropic under that plan's terms. Agents reach out to exactly the tools and services you connect and grant.

## Budgets you set. Every cent on the record.

Every AI call is metered, attributed and counted against one limit for the whole install, so a team that works all night stays within budget.

### A day and a task limit

One install-wide limit per day (default $50) and one per task (default $20), enforced at the gateway. Past either, new calls stop and you are told once.

### A monthly limit

A month limit (default $1,000) caps the total, and you raise any limit in Settings.

### Right model, right job

Fast, efficient models for everyday work; frontier models where they earn their keep.

### Every cost on record

The Costs page shows spend by agent and by task. On a ChatGPT or Claude plan it shows API-rate estimates, not charges, and the limits count those.

---

Install: `curl -fsSL https://get.aidenhq.ai | sh` on an Ubuntu or Debian server, or ask your coding agent to follow [prompt.md](https://aidenhq.ai/prompt.md). Home: [aidenhq.ai](https://aidenhq.ai/index.md). All pages: [llms.txt](https://aidenhq.ai/llms.txt).
