# How AidenHQ works

You ask Aiden. Aiden hands the job to a teammate, who works in an isolated space with only the tools you allowed. What needs a decision comes back to you.

## A team you can change

Each teammate has a name, a job, written instructions you can read and its own memory.

### Ready-made

Follow-ups, calendar, meeting notes, research, pull request review, issue fixing, releases, security and server upkeep.

### On a schedule or an event

A teammate wakes at a set time, or when something happens, such as a pull request opening.

### Checked work

After a delegated task closes, AidenHQ checks it did what was asked and shows the result. Nothing is held back.

### Describe a new one

Say what you need, such as “every Friday, tell me what our competitors changed”. Archie, the Agent Architect, first looks for a teammate you could extend or install, otherwise designs one. It starts after its change passes review and your approval.

Example of a handoff

Aiden: Chief of staff

Chase whoever still owes me something before Friday

I’ve asked Tess. She will draft the follow-ups for you to send.

Tess

- Ari Novak: Signed contract. Draft ready.
- Morgan Lee: Seat count. Draft ready.

## Where you work

A web board you can install on your phone, plus Telegram or Slack.

### Home

What needs you and what your team did.

### Chat

Talk to Aiden or any teammate. Follow a task from ask to result. Aiden answers which messages need your reply from Slack, Telegram and WhatsApp, and from your mail, once you connect them.

### Voice

Press the microphone and your words land in the message box, to edit and send. Listen reads a reply aloud. Both use OpenRouter; or keep dictation on your server, without reading aloud.

### Shared documents

Agents publish drafts and plans. Comment, and the author revises.

### Slack channels

Give a teammate a channel and mention the bot to ask it something.

## Small apps, built for you

Ask for an internal tool, such as a hiring board or a dashboard. A teammate builds it, deploys it on your server and keeps it running.

### Private by default

Sharing an app with other people is your decision.

### Looked after

An unhealthy app is passed to a teammate to fix first; you hear about it if it can’t be fixed.

Example of a small app

Iris: App builder

Hiring board

To meet: Sam ReedJo Park

Met: Alex Kim

Offer: Robin Diaz

Private to you.

## Connections and models

Search the services on the Connections page and connect once. Every teammate you allow shares the connection, and every call is checked against what you granted.

Mail and calendar: Gmail, Google Calendar, Drive, Outlook

Chat: Slack, Telegram, WhatsApp. WhatsApp has no official way to link a personal account, so it may restrict accounts that do.

Work: GitHub, Jira, Linear, Notion, HubSpot, Glean, meeting notes, shared documents

Data: Grafana, ClickHouse, Lightdash

Models: OpenRouter models that offer zero-data-retention routing, or your ChatGPT or Claude plan

Anything else: Paste the address of its MCP server. You see what it can read and change before it is turned on.

## Agents act. You decide what matters.

AidenHQ checks tool permissions and approval requirements in code before an action runs. Text in an email or document can still influence what an agent does within what you allowed.

Runs by itself: Safe steps: reading a document, updating a task, drafting a reply.

A second AI checks it: Risky steps, such as sending a message or merging a change.

You decide: New access from a marketplace add-on, higher spending, and anything the reviewer passes to you. You can also make every change wait for you.

What you see: An approval card shows what would happen, such as who an email goes to and what it says. When the card can’t show all of it, you open the full request before you can approve.

### Outside text is marked

Emails, chats and documents are handed to agents as information, not orders. Keep each teammate’s tools narrow.

### Only granted tools

A teammate can use the tools you gave it and no others.

### Isolated work

Each agent job runs in its own container.

### Signed messages

What an agent sends carries its name.

Example of one teammate’s tools

Tess: What she may use

- Read mailAllowed
- Save a draftAllowed
- Send mailNot granted

## Your server, your keys, your history

AidenHQ runs on one machine you control.

### One door in

The board sits behind your password and authenticator, on HTTPS, a Tailscale network or an SSH tunnel.

### Encrypted secrets

Passwords and keys are kept encrypted and out of prompts.

### Undo

Settings keep their history, and your own agents live in a private repository.

### What leaves your server

Your AI model: What a task needs: to OpenRouter with zero-data-retention routing, or to OpenAI or Anthropic under your plan’s terms.

Search indexing: With an OpenRouter key connected, text is also sent there to index it for search.

Voice: When you use the microphone or Listen, the recording or the reply’s text goes to OpenRouter with zero-data-retention routing. With dictation kept on your server, the audio stays there.

Connected apps: Whatever AidenHQ sends or writes through them.

Diagnostics: On by default, to the AidenHQ team: a random install ID, release and health figures, model and tool use, and error fingerprints, not your messages. A polygon.technology owner address is included. Turn them off in Settings, Privacy, or set DO_NOT_TRACK=1 on the server.

Problem reports: Only when you send one, with any note you write, even if diagnostics are off.

### What Google access means

Connecting Google asks for full access to your Gmail, including deleting mail for good, plus your calendar events, Drive files and documents. Teammates get only the tools you grant, but the connection itself is broad.

## Set limits for AI use

AidenHQ records AI use against limits for the whole install. Your server is billed separately.

Per day: $50 to start

Per month: $1,000 to start

Per task: $20 to start

On a ChatGPT or Claude plan: Costs are estimates at API prices, some posted after a session ends. The limits count those estimates.

[Install AidenHQ](https://aidenhq.ai/install/)

---

Install: https://aidenhq.ai/install/index.md. All pages: https://aidenhq.ai/llms.txt
