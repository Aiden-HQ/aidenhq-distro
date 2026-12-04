# Connect a tool once. Every agent you allow can use it.

> Connect Slack, Telegram, WhatsApp, Gmail, Calendar, Drive, Jira, GitHub, Glean, Primer, HubSpot, Grafana, ClickHouse and Lightdash once, with your own accounts. Then grant each agent read or write access, tool by tool.

Every connection speaks MCP, the open standard for agent tools. Sign in to Slack, Gmail, GitHub and the rest with your own accounts, one time. Then decide, agent by agent and tool by tool, who may read and who may write. Each routine Aiden runs for you, such as the morning brief or follow-ups, starts by itself once the tools it needs are connected.

_Animation: tools are connected once, then each agent is granted read or write access tool by tool; an agent without a write grant is blocked from posting_

## Works with the tools you already use.

Most integrations are in the default install, so you only connect them; HubSpot, Lightdash, Grafana and ClickHouse are added in one step.

### Talk and message

Slack, Gmail, Telegram, WhatsApp, Phone alerts

### Work and documents

Calendar, Drive, Jira, GitHub, Glean, Primer, HubSpot, Meeting notes

### Data and models

Grafana, ClickHouse, Lightdash, OpenRouter, Warehouse, ChatGPT plan, Claude plan

### Coding engines

Claude Code, Codex, opencode

## Tools work best together.

Agents combine connections the way a person would, and every source feeds one shared database your apps can build on.

| Tools | What your agents do with them | Installed by default |
|---|---|---|
| Telegram bot | Your chief of staff in your pocket: chat, voice notes and one-tap approvals. Voice notes need the separate Voice notes module. | Yes |
| Slack | Agents in your channels, follow-ups on what people promised, and /aiden assign-channel. | Yes |
| Gmail, Calendar, Drive | Follow-ups that never drop, meeting prep with every doc you need, and calendar changes on approval. | Yes |
| GitHub | Engineers open changes, reviewers check them, and apps are built and deployed from them. | Yes |
| Jira | A live status board of what every team is working on. | Yes |
| Glean | Answers from across your company's documents when an agent needs context. | Yes |
| Grafana, ClickHouse | Incident digests with the graphs attached, and metrics for your dashboards. | No |
| Telegram, your own account | Every chat you are in lands in the warehouse and Intake turns what you owe into tasks. Agents you allow read, draft and send from your account, signed as the agent and reviewed first. | Yes |
| WhatsApp | Your own account as a linked device, like WhatsApp Web: chats feed the warehouse and tasks, and agents you allow read and send, signed and reviewed. WhatsApp has no official way to link a personal account, so it may restrict accounts that use one. | Yes |
| Phone alerts | Aiden's questions, results and alerts on your phone and computer, with Approve and Reject on the notification itself. | Yes |
| Primer | Where agents publish design docs and write-ups, and read the comments people leave. Runs on your server with no setup. | Yes |
| Meeting notes | Transcripts and Google Meet documents become notes matched to your calendar, and your action items become tasks. Needs Google. | Yes |
| HubSpot | Your CRM for your agents: contacts, companies, deals and activities, live reads, reviewed writes and a copy in the warehouse. | No |
| Lightdash | Agents answer metric questions from your semantic layer: governed metrics, saved charts and dashboards. | No |
| ChatGPT or Claude plan | Run your agents on the plan you already pay for, with no API key; one provider serves the whole install. Prompts go to OpenAI or Anthropic under your plan's terms, not through OpenRouter's zero data retention. | Yes |
| Claude Code, Codex, opencode | The engines behind agent jobs: Codex writes code for Engineers, Claude Code runs jobs on your Claude plan, and opencode runs long-lived sessions. | Yes |
| OpenRouter | The AI models your agents run on: pick any model for any agent. | Yes |
| Warehouse | One shared database every source feeds and every app can read, each with its own private space. | Yes |

## Read for some, write for few.

Every tool is marked as reading or writing. Each agent gets exactly the tools its job needs, and every call is checked against that grant.

### Your own sign-in

Connections use the tool's official sign-in with your account, so access matches what you already have.

### Granted tool by tool

Rhea, the researcher, reads Slack; Tess, the follow-up chaser, posts. Change it any time, with one approval.

### Writes go through approvals

A granted write still passes the approval levels: some run, a second AI checks some, you decide the rest.

### Connect it once

Every agent you allow shares the one connection, so there are no per-agent keys to manage.

### Enforced and logged

Every call is checked against its grant and recorded, whatever an agent was told.

### Add your own

Any tool with an MCP server can be packaged as a module and connected the same way.

---

Install: `curl -fsSL https://get.aidenhq.ai | sh` on an Ubuntu or Debian server, or ask your coding agent to follow [prompt.md](https://aidenhq.ai/prompt.md). Home: [aidenhq.ai](https://aidenhq.ai/index.md). All pages: [llms.txt](https://aidenhq.ai/llms.txt).
