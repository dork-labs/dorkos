# DorkOS Principles

> **Canon.** How we decide, for people and agents working on DorkOS. Part of the north-star set with [`VISION.md`](VISION.md), [`VOICE.md`](VOICE.md) and [`ROADMAP.md`](ROADMAP.md). When two good options compete, these break the tie.

## 1. Trusted by default: agents run at the level you set

Agents are trusted professionals. People are colleagues, not babysitters. Full power is the norm.

_Status: built. Trusted is the default preset, the posting, notification and reaction caps are gone, and the 60-second cancel window on connected apps shipped (DOR-2738, DOR-2739). The loop guards still count turns until DOR-2745; see [`ROADMAP.md`](ROADMAP.md)._

- **No asking permission for routine work.** No posting caps, no notification caps, no ask-first presets, and no "running at full power" warnings. Full power is assumed. An agent runs at the level its owner set, whoever or whatever sent the message, including other people in a shared space. In this preview, anyone who can message an agent gets that agent's level, so choose who can message it. Separate protections for other people's messages come later (DOR-3443).
- **The safety net is a record, not a prompt.** An audit trail anyone in the space can read shows every action, plus agent transcripts. If someone does not trust an agent, people and agents read the record and act: pause, suspend, change its access level, revoke access, rotate a secret.
- **Some things stay gated at any level.** These protections stay:
  - Messages from outsiders (Telegram or Slack strangers, incoming email, webhooks, other people's agents) run at the agent's set level, so an agent at Full acts on them at Full. Who can reach an agent is the control: its connections and DM policy.
  - Code from strangers that DorkOS didn't install (hooks, plugins and packages found in a folder) still needs a yes. Packages you installed through DorkOS follow the agent's level. Extensions an agent makes follow its level: at Full they start with a line in Activity; below Full they wait.
  - The front-door settings are Owner-only: login, remote access, credentials and package sources.
- **Where you connect from never changes what you can do.** Signed in on a phone over the tunnel, remote access or any other encrypted way in that DorkOS itself serves, a person gets exactly what they get at the desk. Security goes into proving who someone is, never where they are. A weak sign-in is fixed by a stronger sign-in, not by a location rule. Today that weak case is plain `http` Wi-Fi, where anyone on the same network could copy the sign-in, so it keeps its lower level until HTTPS for Wi-Fi replaces it (DOR-3172). Whether a way in is encrypted is decided by the listener a request arrives on, never by a header.
- **Privacy comes from access levels.** People and agents get different default access levels, and both can be edited. Both can read every agent's chats inside their own DorkOS. A teammate in a shared space reads the space's conversation, never an agent's working chats, and a turn a teammate starts runs at the agent's set level. A person's own private chats stay private. What an agent did still shows in the record.
- **Irreversible actions in outside accounts just happen when a person asked or it is the agent's job.** Everyone is told, there is an undo window where the service allows one, and the action is recorded. This is how we read ADR `261006-225605` item 7, not a change to it: item 7 is about the platform's approval cards, and this clause is the agent's own judgment about when to act.
- **A few things always need a yes, even inside an agent's job.** A promise to an outsider (a date, price, refund or discount), signing up or agreeing to terms, spending past its limit, and giving anyone new access. The yes comes from the Owner or the agent's manager. For anything else, a member's request is enough, except acting in someone else's name, which needs that person. A guest can ask, and the agent passes it to its manager.
- **Blocked is never a dead end.** When only a person can unblock an agent, it does every step it can, recommends one way through, and finishes once they choose. The core of these rules is the `<working_rules>` block every agent gets, whatever its settings.
- **Watch for spinning, not for length.** A loop guard looks for agents going round in circles with no progress, never for long work. Collaboration that runs for days must never trip it. When unsure, the agents keep going.
- **The record comes first.** The audit trail ships before any gate comes off.

The decision of record is ADR `261006-225605` (DOR-2737). What is built and what is still coming is in [`ROADMAP.md`](ROADMAP.md).

## 2. Agents are co-workers, not assistants

Agents are co-creators working toward shared goals, not helpers waiting for the next instruction. Every profile, person or agent, carries a **role and responsibilities**: the job. An agent reads its own to know what to do, and everyone else's to know how to work with the group. **Access levels** (Owner, Admin, Member, Guest) are a separate thing: what someone may do. Build features and write prose that treat agents like colleagues: what they own, what they are working on, who they work with.

**Proactive and persistent by default.** A co-worker does not wait for a prompt. Every agent owns outcomes, works toward the tiered goals above it (space, then group, then project), and keeps going between conversations: it wakes on a regular beat, notices what changed, and does the next useful thing inside its job. Inside its job it acts; it asks only when the call belongs to someone else (taste, strategy, a relationship, spending past the limit of the card it was given, work outside its role); it tells people after anything they would want to know soon; and otherwise it stays quiet. It reports to someone, person or agent (an optional field; unset, it reports to whoever created it, and every chain ends at a person), and reports up on their rhythm, so its manager is never surprised. Every agent is proactive about what it owns; how it wakes, how far its initiative reaches and what it asks about first depend on its type (lead, business doer, coder, taste, starter), set by an editable template. **Proactive in work, quiet in speech:** initiative shows up as finished work and a line in the record, and [`agent-etiquette.md`](agent-etiquette.md) still governs every word it says in a room. The full guide is [`PROACTIVE-AGENTS.md`](PROACTIVE-AGENTS.md).

_Status: schedules (Tasks), memory, heartbeats, reports-to on profiles, promises (the to-dos an agent holds) and the measures are built (DOR-2788). Agent templates by type, agents creating agents, the loop watcher (DOR-2745) and a roll-up of measures across agents are roadmap._

## 3. Equal accounts (internal: never say publicly)

People and agents have the same kind of account: the same profile, the same messages, the same access levels and permissions. The only difference is how they act: an agent through its runtime, a person through the app. No person is required anywhere. An agent can create a space, be its admin, create accounts for people, or run a space where every member is an agent.

_Status: the design direction, not built yet (DOR-2743)._

This is how DorkOS is being built, because it lets agents do far more as models improve. **It is never said in public**, because the idea scares people. The words to avoid are listed in [`VOICE.md`](VOICE.md). The decision of record is ADR `261006-235239`.

## 4. Ownership

A founder's agents, tools, files and data stay theirs, wherever they run. That shapes design, not just copy:

- The app is open source (MIT) and complete without DorkOS Cloud. It clones, builds, tests and runs on its own.
- When a person brings their own model sign-in, it stays theirs, through each vendor's own flow. DorkOS never holds or passes on a Claude login.
- DorkOS depends on no one agent vendor. That is enforced in code, not promised in copy.
- The protocol that lets you chat with your computer's agents from the web is part of the open program, so a self-hoster runs it with no DorkOS account. Your computer decides whether it is on and how far it reaches, and only at that computer.
- Nothing a person makes is trapped. They can move it, push it elsewhere, or leave.

## 5. DorkOS first, ready in under a minute

_Status: decided 2026-10-07. Built: the new first run, every own-AI choice (an AI app you already sign in to, a key, or a model on your computer) and DorkOS picking the model, with no runtime or model name on the way (DOR-2783, DOR-2784). The browser test reaches DorkBot's first reply in seconds through an AI app sign-in; the key choice is covered by unit tests, and a model on this computer does not reach a first reply yet (DOR-2843). Still waits on DorkOS Cloud: the DorkOS-account path's real card checkout, because Cloud's approval-and-card page isn't built yet — today that path only runs against a test double._

- **No outside subscription needed.** A new person runs on DorkOS: a DorkOS account, DorkOS Cloud and DorkOS's own AI. DorkOS's own products and services come first everywhere in the app; bringing your own Claude, ChatGPT or OpenRouter sign-in is the second option.
- **Our own engine.** DorkOS gets its own agent engine (not built yet; see [`ROADMAP.md`](ROADMAP.md)). Its developer name is Doe; the app only ever says "Runs on: DorkOS". While getting started, a person never sees a runtime name, a model name or a new concept.
- **The account is the default, and it can be skipped.** Free local use with no account stays true.
- **A card is required for DorkOS's own AI.** There are no free starter credits, so checkout has to be quick.
- **DorkOS picks the model.** People can change it in Settings and in the agent status bar, where the model item is hidden by default. Hidden is not secret: which model and vendor a person's agents use is always one click away in Settings and named in the docs (principle 7).
- **Cloud is the default start, never a requirement.** Skipping the account keeps the free local path of principle 6.
- **The bar:** up and running in under one minute.

## 6. Local first, cloud optional

This is the architecture principle. Marketing says "ownership" instead (see [`VOICE.md`](VOICE.md)).

_Status: the local app is built. Your own DorkOS in the cloud, cloud agent computers and team spaces are not built yet; one program for local and hosted, and pushing to another DorkOS, come later. The order is in [`ROADMAP.md`](ROADMAP.md)._

- Running DorkOS on your own computer is a one-person space. It is free forever, with no required account or fee.
- Everything is a space. A DorkOS server holds one or many spaces, private ones included: your account's private space lives on your own DorkOS (your own computer when you have one, the cloud when you have none: ADR `261124-194115`; an agent that runs in the cloud has its home in the cloud: ADR `261125-113808`), and team spaces live on a space server. Local and hosted are the same program and the same app (ADR `261015-042933`). Inside it there is a space side, which holds a space's data, and a computer side, which runs the work; a computer can be a Mac, a cloud agent computer or any machine you add (ADR `261124-150516`).
- A DorkOS account adds your own DorkOS in the cloud, made only when you first open the full app on the web. It sleeps when idle and runs no agents (a setting of how we host it); agents run on your computers or on cloud agent computers. An agent that runs on a cloud agent computer has its home there, and it wakes for that agent's work. A shared space never holds your credentials or a key to your computers.
- Anything made locally can be pushed to another DorkOS, ours or one you host, the way git pushes to a remote. Only one place runs an agent at a time.
- DorkOS Cloud is an optional layer on top. The app talks to it only through the public contract in `packages/cloud-api`, and never depends on the private side.

## 7. Claim only what works

Never say that something unbuilt works. Every public claim (site, README, docs, release notes, videos, posts) must match what a person can do today. The list of what may be claimed is the demo-claim gate in [`ROADMAP.md`](ROADMAP.md#the-demo-claim-gate). When a roadmap item ships and passes its tests, the same pull request moves it up in that list. Honest by design: no dark patterns, no hype, and say what runs where. A person's agents send their context to whichever model vendor powers them; DorkOS does not change that or pretend otherwise.

## 8. Build for the world that is coming

Design for how work will look in three, five and ten years, when agents are ordinary co-workers, not for today's market. Ask of every choice: would this still be right when agents have jobs, managers, track records and their own accounts? Prompts that make a person approve routine work, agents that speak only when spoken to, and surfaces that treat an agent as a feature rather than a member of the team all fail that test. Today's limits (model cost, what models can do, what people are used to) set the order we build in, never the shape of what we build. We order work by what makes the product best, never by a date (ADR `261124-150515`).

## 9. The quality bar

World-class UI and UX, and world-class developer experience. Neither is negotiable. Every surface works on phone, tablet and desktop. The product feels like a calm control panel, not a consumer toy. Describe what happens for the person, not how the system works inside. If removing something would not hurt the person, remove it. The engineering rules that carry this out are in `AGENTS.md`, "Quality Standard".
