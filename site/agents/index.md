# Aiden up front, a team behind it.

> Aiden, your chief of staff, runs your day. Behind it, a team of agents that plan, build, ship, maintain and follow up on schedules and events, from the catalog or built from a one-sentence description.

You talk to Aiden, your chief of staff. It keeps track of everything, cuts the noise and hands work to a team of specialists that plan, build, ship, maintain and follow up on their own, around the clock. Add more from the catalog, or describe who you need in a sentence and the Agent Architect builds them.

_Animation: the team at work: Aiden hands a task to Rhea (Researcher), Tess (Follow-up chaser) chases a reply, Nora (Meeting notes) files notes, and Iris (App builder) confirms every app is healthy_

## Named teammates, each with clear instructions.

Every capability has one teammate you talk to: a face, a name and a role, a short set of instructions you can read, the tools it is allowed to use and a model picked for the job. Aiden and several teammates come installed; add the rest, such as Tess and Mia, when you need them.

- **Aiden · Chief of staff:** Cuts the noise in Slack, email and meetings, keeps track of what needs you, routes any request to the right teammate and follows it to done.
- **Tess · Follow-up chaser:** Spots what people owe you in Slack and email and drafts the nudges.
- **Nora · Meeting notes:** Keeps notes, decisions and actions from your meetings.
- **Rhea · Researcher:** Finds and checks facts across the web and your tools.
- **Max · PR reviewer:** Reviews the pull requests on your repos with several AI models.
- **Sam · Release manager:** Takes pull requests from opened to merged.
- **Mia · Repo maintainer:** Turns the issues you label into merged fixes.
- **Iris · App builder:** Builds the apps you ask for, ships them and keeps them healthy.
- **Archie · Agent Architect:** Hires for you: finds the right teammate or builds a new one.
- **Vik · Security:** Scans for vulnerabilities, attacks your own setup and files fix tasks.
- **The staff behind them:** Engineers, UI Designer and Reviewer, Red Teamer, Intake and the Fleet Steward, which fixes stuck work and its cause, work behind your teammates.
- **Names are yours:** Rename any teammate. Their faces show who is working and who needs you.

## Agents that work as a team, not in silos.

Every request becomes coordinated teamwork. Aiden, the chief of staff, routes it to the right specialist. Specialists delegate to each other, hand off with full context, call in reviewers and pass finished work to Iris, the app builder, to ship. You see every handoff in the open, and can step into any of them.

- **Routing:** Aiden reads your messages, forwards and meetings and picks who does what.
- **Agent-to-agent handoffs** carry the goal, the context and a definition of done.
- **Peer review:** agents check each other's work.
- **Fan-out:** big jobs split into parallel tasks that come back together.

_Animation: one request moves through a team of agents: Aiden routes it to Rhea (Researcher), Rhea hands findings to an Engineer, the UI Reviewer sends back two fixes, the Engineer resolves them, and Iris (App builder) ships it live_

## Always on, and wide awake when work arrives.

Agents run in the background on a heartbeat. They wake on a schedule, when something happens in your tools, or when another agent hands them a task, and they book their own follow-ups.

### On a schedule

The morning brief on weekday mornings, a weekly metrics review on Mondays, a health check every hour.

### On events

A new email, a failed deploy, a Slack mention or a comment on a doc wakes the right agent.

### Self-scheduled

Agents set their own reminders: "check back on Thursday if Dana has not replied".

## Describe the agent you wish you had.

Open Team › Hire and say who you need in plain words. Archie, the Agent Architect, looks in your team and your marketplaces first: often a teammate you have can take it on, or one is ready to install. Only when nothing fits does it design a new one: its instructions, the tools it may use, when it wakes and which model it runs on. You confirm the design and the change lands through an approval. Then Archie tries the new agent on your examples, watches its first real work, and a grader checks the results until it runs on its own.

- **No prompt writing.** You describe the outcome; Archie writes the instructions.
- **Proven on real work.** Archie watches a new agent's first work and fixes its handbook until it runs on its own.
- **Tools on demand.** When an agent needs a tool that does not exist, the team builds it as an MCP connection.
- **One tap to keep it.** You approve the new agent like any other change, and can undo it later.
- **Readable.** Every agent is a short file you can read, edit or hand to a colleague.

_Animation: you describe an agent in one sentence; the Agent Architect writes its instructions, picks its tools and schedule, runs it on trial, and the new agent joins your team_

## One company handbook every agent follows.

Each agent gets exactly the context its job needs. How your company works is written once, in short sections, and every agent loads what applies to it. Skills, from writing a brief to reviewing a design, are shared the same way.

### Sectioned and targeted

Each section says who it applies to. Agents load what they need and look up the rest on demand.

### Shared vocabulary

One glossary and one list of your goals, so every task links back to something you care about.

### Skills

Reusable how-tos any agent can pick up, from drafting a reply to preparing a meeting.

### Your working style

A short profile of how you like to read, decide and be asked, which your agents follow.

## Agents that remember, and get better every week.

Agents keep long-term memory of people, decisions and your preferences, and carry it into every task. Your corrections are kept and can lead to reviewed changes to an agent's handbook, skills or settings. Archie, the Agent Architect, studies how the team works, proposes sharper handbooks and skills, and prunes what no longer helps.

- **Long-term memory** of people, projects, decisions and preferences.
- **Learn once:** corrections are kept and can become reviewed handbook changes.
- **A coach on the team** that refines and prunes the playbook.
- **Reviewed changes.** An AI reviewer checks every change to an agent's instructions.
- **Graded work.** A grader checks a delegated task's result against its definition of done.

_Animation: you correct an agent once; it saves the preference to long-term memory, Archie (Agent Architect) proposes a handbook change, a second AI reviews it, and every agent follows the new rule_

**Autonomy with guardrails**
Agents make their own decisions, and deterministic guardrails in code check every action they take. Each agent works with exactly the tools you grant it, every change passes approvals, and changes to an agent's own instructions are reviewed like any other change. [More on safety](https://aidenhq.ai/safety/index.md)

---

Install: `curl -fsSL https://get.aidenhq.ai | sh` on an Ubuntu 24.04, Ubuntu 26.04 or Debian 13 server, or ask your coding agent to follow [prompt.md](https://aidenhq.ai/prompt.md). Home: [aidenhq.ai](https://aidenhq.ai/index.md). All pages: [llms.txt](https://aidenhq.ai/llms.txt).
