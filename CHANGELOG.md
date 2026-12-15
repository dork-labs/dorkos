# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

<!--
  Unreleased entries live in changelog/unreleased/ — one file per change.
  Do NOT add entries here; add a fragment instead. See changelog/README.md.
  Only /system:release compiles fragments into a version section below.
-->

## [0.153.3] - 2026-12-15

> **This release removes or changes something you may rely on.** Read the notes below before you update.

### Note for people upgrading

- An agent's Work queue retires and its to-dos take over. Work waiting in a Work queue moves into that agent's to-dos when you update, in the same order. The Work queue's item list, its HTTP API and the agent tools that added, removed, reordered or re-queued items are gone: give an agent work as a to-do instead. (DOR-5704)
- An agent you had switched off keeps that setting only if work was waiting for it. "Stop every agent's to-dos" starts cleared; any agent it was holding work for is switched off instead, so nothing starts until you say so. (DOR-5704)

### Added

- Give an agent's to-do a folder to work in and a longer brief: under More when you make one, or from an agent's to-do tool. Only you, or an agent whose chat read nothing from outside your team, can pick the folder. (DOR-5704)
- When an agent finishes working on a to-do and leaves it open, whoever gave it is asked once what happens next: mark it done, run it again, or drop it. Your own to-dos, ones from people outside your team, and ones that carry words from outside your team come to your Inbox. An agent that gave the to-do hears it in a message. Nothing runs again until someone answers. (DOR-5703)
- A Run again button on a to-do in your list, once its agent has finished and it is still open. (DOR-5703)
- An agent can mark a to-do it gave another agent done or dropped. (DOR-5703)
- The Publish MCP contract gains three share tools, for a key that can share: turn a page's password or link on, make a new password, and add an address or domain to its list.
- The Publish contract's open log can say a page was opened by its link, without naming who opened it, the same as an open by password.

### Changed

- A to-do you give an agent now waits its turn: the agent works one at a time by default, in your To-dos order, and starts the next when the last one's chat ends. Raise "To-dos at once" on the agent's To-dos page to run more. (DOR-5701, DOR-5702)
- The Work queue's on/off switch and "stop every agent" now hold to-dos too. A paused agent's to-dos start when you resume it. (DOR-5701)
- Work waiting in an agent's Work queue becomes to-dos when you update, in the same order, with its full instructions and folder kept. Each starts when the agent has room, except work an agent queued for itself: that becomes its own to-do and waits for it. (DOR-5704)
- An agent's Work queue page is now part of its To-dos page: one list, in the order its to-dos start. Each open to-do says why it is or isn't starting: running, waiting its turn, held, already ran, or the agent's own. Drag them into the order you want. The switches sit on top: turn its to-dos on or off and set how many run at once. Stopping every agent's to-dos sits apart, below them. An old link to the Work queue opens To-dos. (DOR-5705)
- Through the Publish MCP server, a key that can share may share, as it can through the API. A key that can't is told in plain words to get a new key or share the page itself.

### Removed

- The Work queue's "Starts per day" limit. There is no daily cap on an agent's to-dos. (DOR-5701)
- The Work queue's own list of items, and the agent tools that added, removed, reordered or re-queued them. Give an agent work as a to-do instead. (DOR-5704)
- The switch that turned to-dos off. To-dos are always on, and `DORKOS_TODOS_ENABLED` does nothing now. (DOR-5704)

### Fixed

- When an agent's run on your to-do ends and the to-do is still open, your Inbox now shows one item, the question about what happens next, instead of two.
- Without the owner's sign-in, the To-dos page no longer offers Run again or the check on an agent's to-do, since both would be refused. It says only the owner can run it again.
- On a phone, the Mark kept and Drop buttons on an agent's to-dos now line up under the to-do's title.
- An old link to an agent's Work queue page now changes the address to its To-dos page.
- DorkOS now accepts the new sign-in settings that connected services like PostHog send. Connecting them works again once DorkOS Cloud picks up this update.

## [0.153.2] - 2026-12-13

### Changed

- Published pages is now on by default. You can turn it off in the Control Center.
- The Marketplace install dialog and the `dorkos install` preview now say, for each npm library a package downloads, whether the package pins its exact version or npm picks one in the range at install, in the same words as the approval card. When DorkOS can't tell, they say nothing either way (DOR-2394)

### Security

- In a chat that read words from someone other than you, an agent on the DorkOS runtime can no longer change a folder you linked for development, or your mini apps folder, with its file editing tools or its shell. Each block shows in Activity.

## [0.153.1] - 2026-12-13

### Added

- See progress while DorkOS updates your data after an upgrade. The first start after an update can take a few minutes on a large data folder. The desktop app now shows which step it is on and how long it has been running, and `dorkos` in a terminal prints a line for each step.
- The desktop app now shows a small "Starting DorkOS" window whenever starting takes more than a moment, so a slow start no longer looks frozen.
- In a terminal, `dorkos` now prints its address only once DorkOS is ready to open.
- The privacy notice for DorkOS Cloud is now on the website at dorkos.ai/cloud/privacy. It says what DorkOS Cloud keeps about you, why, for how long, who else handles it, and how to download or delete it. The site footer, the Privacy Policy and the Terms for DorkOS Cloud link to it.
- The DorkOS Cloud contract now names one more answer for Publish: "Sharing pages is off." It is groundwork only. Nothing in the app sends it or shows it yet. When it arrives, it can stop new sharing (turning on a password or the link, making a new password, adding someone to a page's list) and changes to what a shared page shows, including an agent's update through DorkOS Publish's MCP server. Updating a page only you can open, unsharing a page and taking it down will always work.

### Changed

- Quitting during that update is safe. Nothing is lost, and the update starts over at the next start.
- DorkOS now checks for free disk space before it updates your data. If there is not enough, it changes nothing and tells you how much to free up.
- DorkOS starts faster after an update on big installs. Two startup checks no longer read your whole history first, and clearing old turn text now happens after DorkOS opens.
- The approval card for a Marketplace install or update now says, for each npm library a package downloads, whether the package pins its exact version or npm picks one in the range at install. When DorkOS can't tell, the card says nothing either way (DOR-2394)
- The waiting line of heavy jobs, its three actions, and going on without the shell check now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, the answers and who may use them are the same. Only a person at the computer running DorkOS can use them.
- In the API document, these five have new operation names: `system.getLoadGateWaiting` is now `system.load_gate_waiting`, `system.letThroughLoadGateJob` is now `system.let_load_gate_job_through`, `system.markLoadGateJobUrgent` is now `system.mark_load_gate_job_urgent`, `system.moveLoadGateJobToFront` is now `system.move_load_gate_job_to_front`, and `system.continueWithoutShellCheck` is now `system.continue_without_shell_check`. A generated client needs regenerating.
- DorkBot's first-run welcome now goes through the same door as DorkOS's other actions. Nothing changes for you: the address, the answers and who may use it are the same. Only the person who owns this DorkOS can post it.
- In the API document, the welcome has a new operation name: `onboarding.createWelcome` is now `onboarding.post_welcome`. A generated client needs regenerating.

### Fixed

- Updating a package from its row now asks you first when the new version changes which exact library versions npm fetches, even if its list of libraries looks the same. The update confirm and `dorkos update --apply` say so in one line (DOR-2393).
- `dorkos harness sync --allow-hooks` no longer says it allowed a package whose hooks can't be approved. On Full, it used to record your yes and print "Allowed 1 package" for a package DorkOS can't check, though its hooks still didn't run. It now records nothing, says why, and says how to run them: install the package through DorkOS, or, if it's your own package, link its folder as a dev link (DOR-3448).
- When a package's hooks can't be approved, DorkOS now says to install it through DorkOS, and offers linking its folder only if it's a package you're developing. This covers `dorkos harness sync`, the sync status and the Activity line. And when `--allow-hooks` refuses a package, it now names it in "Run it again without …", so it can't be read as the other packages (DOR-3448).
- In a terminal, `dorkos` now prints "Still updating" every 30 seconds through the whole data update, including the backup, so a long update no longer looks stuck.
- With Published pages off, sharing a page now says "Sharing pages is off."
- Stopping sharing a page now works even with Published pages off.
- If DorkOS Publish turns sharing off, sharing a page now says "Sharing pages is off." instead of saying DorkOS Publish didn't answer. You can still unshare or take down a page.

### Security

- In a chat that read words from someone other than you, a Claude Code agent can no longer change a folder you linked for development, or your mini apps folder, from its shell. Its file editing tools were already blocked there. Each block now shows in Activity.
- Hardened the checks that keep agents out of protected files and folders.
- In a chat that read words from someone other than you, an OpenCode agent can no longer change a folder you linked for development, or your mini apps folder, with its file editing tools or its shell. Each block shows in Activity.
- In a chat that read words from someone other than you, a Codex agent can no longer change a folder you linked for development, or your mini apps folder, with its file edits or its shell. File edits DorkOS declines there show in Activity.

## [0.153.0] - 2026-12-12

### Added

- See the pages you published, in one list. Each shows its address, who can open it, its version and when it last changed. Open one, take it down, or update it from the same files while only you can open it. It's an experiment, off by default: turn on **Published pages** in Settings → Advanced → Experiments. (DOR-5302)
- Coming soon: share a published page with a password, from the Published pages list. **Share** turns a password on and shows it once to copy. **New password** replaces it. **Stop sharing** makes the page yours alone again. Agents can share too, but never see a password, and an agent whose chat read words from outside your team asks you first. It's part of the Published pages experiment, off by default, and works only once DorkOS Publish turns sharing on, which it hasn't yet. (DOR-5302)

### Changed

- DorkOS's diagnostic reads (who is working, recent refusals, live chats, a room's conversations, one delivery's steps and the document metrics) now go through the same door as DorkOS's other reads. The addresses, the answers and who may read them stay the same.
- The document metrics still answer only the owner, in the DorkOS app. When they refuse someone, the answer now says why, like other owner-only pages: an agent or a program gets `person_only`, a page from another site gets `origin_not_allowed`, and another signed-in person still gets `owner_only`. Before, every refusal said `owner_only`.
- In the API document, these seven reads have new operation names: `debug.listDispatches` is now `debug.dispatches`, `debug.listRefusals` is `debug.refusals`, `debug.listPhantomCancellations` is `debug.phantom_cancellations`, `debug.getProjectors` is `debug.projectors`, `debug.getRoomsBindings` is `debug.room_bindings`, `debug.getRelayTraces` is `debug.relay_trace` and `debug.getDocChannels` is `debug.doc_channel_metrics`. A generated client needs regenerating.
- Read agent turns in any OpenTelemetry tool with the current standard names. Runtime spans now carry `gen_ai.provider.name`, `gen_ai.operation.name`, `gen_ai.conversation.id`, and prompt cache counts. Thinking tokens moved to `gen_ai.usage.reasoning.output_tokens`. `gen_ai.system` still works for now and will be removed in a later release.
- Reading where you left off in a thread, and listing the rooms a team member is in, now go through the same door as DorkOS's other reads. The addresses, the answers and who may read them stay the same.
- In the API document, these two reads have new operation names: `readCursors.get` is now `read-cursors.get`, and `team.getRooms` is now `team.member_rooms`. A generated client needs regenerating.
- Compacting a chat no longer sends a "finished" notification. (DOR-5152)
- Reading which MCP servers an agent folder has, and copying a file or folder in the file browser, now go through the same door as DorkOS's other reads and file changes. Nothing changes for you: the addresses, the answers and who may use them are the same.
- In the API document, two operations have new names: `mcpConfig.get` is now `mcp.config`, and `files.createCopies` is now `files.copy`. A generated client needs regenerating.
- Reading one agent, its health, the agents it may reach, and the list of agent folders now go through the same door as DorkOS's other reads. Nothing changes for you: the addresses, the answers and who may read them are the same.
- In the API document, these four reads have new operation names: `mesh.getAgents` is now `mesh.get_agent`, `mesh.getAgentsHealth` is now `mesh.agent_health`, `mesh.getAgentsAccess` is now `mesh.list_reachable_agents`, and `mesh.getAgentsPaths` is now `mesh.list_agent_paths`. A generated client needs regenerating.
- On Claude Code, a helper an agent starts can keep using DorkOS tools for up to four hours after the agent's reply ends. Its DorkOS tools stop working sooner when you stop or pause the agent, lower its level, remove it from the room, archive the room, or move the chat. A helper also loses them as soon as the agent starts its next reply in that chat.
- Adding and removing an agent template now go through the same door as DorkOS's other actions. The addresses, the answers and who may use them are the same. A template id longer than 64 characters is shortened, ending in "…", when an error message repeats it.
- When a connected app sends your agent an event, the agent now sees its details too, such as a pull request's title and state, not just the event's headline.

### Fixed

- See the right totals for OpenCode turns in your own traces. A turn with several replies used to show only the last reply's cost and no output count. Your traces now match the turn usage DorkOS keeps.
- If you turned on sharing AI usage counts with DorkOS, OpenCode turns now send their output count and the whole turn's cost, not just the last reply's. Nothing new is shared.
- Linking from the command line (`dorkos cloud login`) now follows the same account-link choice as linking in the app. Before, the command line left usage unlinked unless you had turned linking on by hand.

## [0.152.0] - 2026-12-11

### Added

- Read your turn usage history through the API, totalled by agent, chat, model, runtime or day.
- `@dork-labs/cloud-api` has a new refusal, `plan_required`, for when publishing needs an active plan the account doesn't have right now. Pages you already published stay up.

### Changed

- Reading one workspace, and finding the workspace a folder is in, now go through the same door as DorkOS's other reads. Nothing changes for you: the addresses, the answers and who may read them are the same.
- In the API document, finding the workspace a folder is in has a new operation name: `workspaces.getLookup` is now `workspaces.lookup`. A generated client needs regenerating.

### Fixed

- A new agent can no longer live in your home folder or in DorkOS's own data folder. Every agent shares those, so DorkOS now asks you to pick a folder of the agent's own.
- DorkOS's database no longer keeps a huge side file (`dork.db-wal`) after a big update. It used to stay at its largest size forever, sometimes almost 2 GB; now it shrinks back to 64 MB or less soon after.
- Stopping a chat, pausing it or signing out now counts as a stop in the turn usage record.
- When publishing needs an active plan, DorkOS now says so, and that your pages stay up. Before, it said you had no DorkOS Publish account, or that it couldn't read the call.
- Publishing works on your next try right after you get or renew a plan.

## [0.151.0] - 2026-12-11

### Added

- The cloud contract now describes DorkOS Publish as a remote MCP server, so any agent that speaks MCP can publish, update, narrow and take down your pages with an account key. Files go to single-use upload addresses, never through a tool call, and letting more people open a page still needs your yes (DOR-5571)

### Changed

- Preparing a Markdown doc to publish no longer holds up the rest of DorkOS. A doc that takes more than about two seconds to prepare is refused with a plain message asking you to make it shorter or simpler.

### Fixed

- Say plainly when a package's hooks can't be approved. On Full, some packages DorkOS didn't install (or that changed since) run hooks DorkOS can't check. They used to show as waiting for your approval. The sync status and `dorkos harness sync` now say they can't be approved, and how to run them: install the package through DorkOS, or link its folder as a dev link (DOR-3448).
- Start `dorkos` faster: it no longer waits several seconds for Claude Code to answer a version check before the app opens. The warning about a missing Claude Code still shows, a moment later.
- Package suggestions work from a few words. When an agent asks the Marketplace for packages that fit a short task like "review my code" or "deploys", it now finds packages worded "reviewer" or "deployment", reads their category and keywords too, and no longer pads the answer with featured packages that match nothing (DOR-2855).

## [0.150.0] - 2026-12-11

### Added

- A published Markdown doc now looks as it does in DorkOS's editor, in light and dark. Math (`$…$` and `$$…$$`) shows as formulas, `:::callout` blocks show as callouts, and wiki links show as plain text. Frontmatter is left out of the page. Mermaid diagrams stay as code for now, and the page still runs no script.

### Changed

- DorkOS opens sooner on installs with many mini apps: mini apps finish loading just after it opens, and anything that needs them waits for them instead of showing none.

## [0.149.0] - 2026-12-10

### Added

- DorkOS checks your installed packages for updates in the background, every few hours. A security fix sends you a notification; other new versions add one row to Activity (DOR-3069, DOR-3829).
- A security fix on offer is a card in your Inbox, with Update… and Skip this version. Marketplace counts the packages with an update, and Settings → Notifications → Update notices chooses what you hear about (DOR-3069, DOR-3829).
- The `/flow` tool can now read Linear through an agent's own Linear connection in DorkOS, with read-only queries. Each query runs only with the Read access the person already gave that agent on that account, can't change anything in Linear, and counts as a read for the chat like any other. Every query is recorded in the audit log by its name, never its text. An answer over 1 MB is refused with nothing kept. (DOR-5645)
- DorkOS now keeps its own record of what each agent turn used: tokens, cost, time and tool calls. It stays on your computer, works with usage sharing off, and is never sent anywhere. It keeps 13 months by default; change that with the `turnUsage.retentionMonths` setting, or clear it all at once.
- A plugin can now keep its app for all agents. Installing it into one agent leaves the app out when it's already installed for all agents, so you no longer get one copy of the same app per project. The install preview and the update card say where the app comes from, and when its version differs from this agent's.
- A Markdown doc an agent publishes now opens as a readable page with headings, lists, tables, code and its pictures, instead of raw text. It is made once, when you publish, and holds no script: any HTML written in the Markdown is left out, links can only go to web or email addresses, and only pictures from the doc's own folder are shown. A picture from anywhere else shows as a link.

### Changed

- Your agents can now change how many agent chats run at once, by the access you give them. Lowering it never asks. Raising it asks you first, unless you set **Change how many agent chats run at once** to Allowed for that agent under **DorkOS settings** on its Permissions page. The agent has to say why, and each change shows in Activity with the old and new number. (DOR-3441)
- A chat that read words DorkOS can't vouch for can never raise this limit, whatever its access. The most anyone can set is 64, and lowering it never stops a chat that is already running. (DOR-3441)

### Fixed

- A chat a teammate's work started now keeps that teammate's limits when DorkOS picks it up on its own: after an approval is answered, after a sign-in, after a restart, when an account's limit resets, or when DorkOS moves the chat to another account itself. Before, those turns ran at your full level.
- Removing a plugin from a project you opened through a symlinked folder now clears that copy's approval too, instead of leaving it behind.
- Install and update cards now say "for all agents", the same words the Marketplace uses, instead of "installed globally".
- The update check takes a package's security-fix marks only from the marketplace you installed it from. If that marketplace can't be reached and another one lists a package of the same name, the update check keeps what it found before (DOR-3069).

## [0.148.0] - 2026-12-09

### Note for people upgrading

- If an installed plugin's skill writes a comma or brackets inside `Bash(...)` in a one-line `allowed-tools`, or leaves a bracket unclosed, DorkOS now splits that line differently. A global plugin like that is held back until you approve it again, once (DOR-3059)
- An answer you already gave is kept. If you said no, nothing changes. If you never answered, you see the new notice or card before anything is sent (DOR-4999)
- To turn sharing off, run `dorkos telemetry disable`, press **Turn off sharing** on the card, or use Settings → Privacy & Data. `DO_NOT_TRACK=1` turns off everything DorkOS sends, on every build. To ship an image with the default off, set `DORKOS_TELEMETRY_DEFAULT=off` (DOR-4999)

### Added

- Marketplace authors can mark a release as a security fix in `dorkos.json`, and the update check says when an update includes one, even a release it skips past (DOR-3069).
- When a Marketplace install or update downloads npm libraries, DorkOS now checks them for known security problems with npm's own audit. The install's notice says how many libraries have problems, and the package's row in Installed names the most serious ones and keeps showing them until it is reinstalled. It never stops the install. If the check can't run (offline, for example), the notice says "Couldn't check this package's libraries for known problems." (DOR-2395)
- `dorkos package validate` now warns when a skill or command's `allowed-tools` lets the agent run any shell command without asking. That covers a bare `Bash`, `Bash(*)` or `*`, and a wildcard that starts with a shell, an interpreter or a wrapper, like `Bash(sh:*)` or `Bash(sudo:*)`. The package still validates. The warning, `BROAD_COMMAND_ALLOW`, names the file and suggests allowing only the commands the skill needs, like `Bash(git status:*)` (DOR-3059)
- A skill can say why it needs its tools in `metadata.allowed-tools-reason`. The install card and `dorkos install` show that reason as the package's own words, cut at 200 characters (DOR-3059)
- A DorkOS in the cloud can now sign everyone out when DorkOS Cloud asks: every sign-in on every browser and phone ends, every API key stops working, link codes that haven't been used stop working, and linked computers must get a new key before they connect again. It all happens before your DorkOS serves anyone again, and its activity log records it
- A key set in the `MCP_API_KEY` environment variable can't be turned off this way. Change it yourself if you're asked to
- After your DorkOS in the cloud signs everyone out, a computer you linked before the problem began gets a new key on its own, using the key it proved it holds when you linked it. A computer linked after that, or every computer when the start isn't known, needs you to link it again
- You can let chosen agents create, edit and archive Linear issues without asking you each time, and turn it off in one click. Open your Linear account under Connections, then under "Issues without asking" add the agent, tick its teams and confirm it's you. It covers issues and their comments, only in chats your team started, up to 30 changes and 10 archives an hour. Deletes and everything else still ask (DOR-5645)
- Mini app tools now get a `callId` with each call: a fresh id for that one call, good only while it runs. It never names the chat that called. Tools that ignore it work exactly as before (DOR-5305).
- With feature usage sharing on, DorkOS sends one more event at most once a day: how your DorkOS is set up, in rough ranges like "2-5 agents", never exact numbers or names. The full list is on the telemetry page.
- A command an agent runs in its own shell, like the `/flow` tool, can now reach the chat's connected apps through DorkOS. It gets exactly what the agent's own tools get: the same accounts, the same allowance, the same approval cards and the same Activity record. It works only from this computer and only while the chat's turn runs, and it never deletes anything (DOR-5645)
- When your DorkOS is signed in to DorkOS Cloud, it gets its DorkOS Publish key on its own the first time an agent publishes a page, so you don't paste one. If that key stops working, DorkOS gets a new one once and tries again. A key you set yourself in Settings is always the one used, and DorkOS never replaces it.
- You can now choose how many agent chats run at once on your computer, from 1 to 64, with **Agent chats at once** in the Control Center and in Settings → Advanced → Tools. It counts spin-off chats and scheduled runs, not your own chats or room replies. Before, this number could only be changed from a terminal. Only you can change it; an agent can't. (DOR-3441)
- When a chat is waiting because this limit is full, its status line now has a **Change limit** button that opens the Control Center at **Agent chats at once**. When an agent's message to another chat has to wait for the same reason, the agent is now told where you can raise the limit. (DOR-3441)

### Changed

- When an updated mini app waits in Activity, it says it is an update from the version you last allowed, and what the new version asks for beyond it ("Allow the Flow update? v1.2.0 → v1.3.0. It now also wants to connect to api.example.com."), instead of reading like a new install. This holds when only new places wait and the app keeps running. (DOR-4984)
- Warning notices across DorkOS now show their warning icon in amber, so they stand apart from successes at a glance (DOR-2395)
- Before you install a package, its summary line now says when a skill in it can run shell commands without asking, and whether it can run any shell command. Before, a package whose skill was allowed `Bash` still read "Declares no commands". A skill that can run any shell command is marked as a warning on the install card, on the approval card and in `dorkos install` (DOR-3059)
- The Mac app, the Windows alpha and the official Docker image now share anonymous usage data by default: a daily ping, marketplace install counts and a few named feature-usage events. DorkOS tells you first. The Docker image usually can't tell where it runs, so it waits for a choice. The Mac and Windows apps show a card first. npm follows in a later release: npm 0.148.0 stays off until you turn it on. It never carries your prompts, code, files or chats (DOR-4999)
- In the EU, the EEA, the UK and Switzerland, or when DorkOS can't tell where you are, nothing is sent until you choose. The card has two equal buttons, **Don't share** and **Share** (DOR-4999)
- If you link DorkOS to a DorkOS account while sharing is on, your usage data is tied to that account from the next time you link. It is then no longer anonymous to us. The link uses a random account id, never your name or email. If you already turned account linking off, it stays off (DOR-4999)
- Builds from source still send nothing unless you turn it on (DOR-4999)
- Crash reports and AI run summaries stay off until you turn them on, on every build (DOR-4999)
- An agent's `git commit` and `git push` no longer wait in the computer's line for heavy jobs. They start within about a minute, even while a build runs.
- When every heavy-job slot is taken but the computer has memory to spare, the next job in line can start too, up to three at a time.
- If you share anonymous usage data, DorkOS now also notes when it updates, which setup steps you finish, when it restarts, and where you turned sharing on. Turning sharing off sends nothing. It sends at most 60 of these a day, and never anything you wrote. The full list is on dorkos.ai/telemetry.
- Shared usage data now also counts, in rough ranges and fixed lists, the agents, rooms, chats, connected apps, mini apps and schedules you create and use. Never their names or what anyone wrote.
- If you share anonymous usage data, the notes about updates, setup steps and your sharing choice are no longer crowded out on a busy day. Restart notes and sharing-choice notes each have their own small daily limit.
- Shared usage data now also counts each agent turn, in rough ranges: how it ended, how long it took, what it cost and which kinds of tool it used. Never what anyone wrote, the model's exact name or a tool's name. At most 100 a day.

### Fixed

- "Allow all" for a plugin's mini apps now trusts only the install record DorkOS itself wrote. A plugin installed before this update may ask about each mini app on its own until its next update.
- Updating a package now shows the npm libraries the new version downloads, marking each one as new or changed since the version you have. Before, update approvals never mentioned them. A new library, or one that now comes from a git repository or a download link instead of a version number, makes the app ask before updating, even when the new version runs nothing else on its own. `dorkos update --apply` lists them too, and so does the install approval card (DOR-2393)
- The libraries DorkOS lists now match what npm installs: an optional library that replaces a required one of the same name, and the peer libraries npm installs along with the package (DOR-2393)
- A chat that tries to start while DorkOS is still starting up is now refused instead of running without the agent's own Files & commands setting.
- The work queue now says "Waiting: the next chat starts when one running now finishes." when a chat is queued behind others.
- The desktop app no longer stops itself while DorkOS starts slowly on a large data folder. Before, a start that took more than about a minute, such as a data update after an upgrade, ended in "DorkOS couldn't start", and the same thing happened at every launch. The app now waits as long as the server keeps working, up to 30 minutes.
- A new OpenCode agent's first message no longer waits minutes in silence and then fails. OpenCode installs a support package the first time it opens a folder, and that install used to run inside the first turn. DorkOS now runs it before OpenCode starts.
- When OpenCode is slow to get ready, the chat now says "OpenCode is getting ready. The first message can take a few minutes." If it still isn't ready after 10 minutes, the turn ends and asks you to check your connection, then send it again.
- Stopping an OpenCode turn while it is still getting ready now stops it for good. Before, the message could still be sent later to a chat nobody was watching, and a request to run a command waited forever with no answer.
- The card asking to move an agent to another account shows the agent's folder cleanly, with any hidden character in the folder's name shown as a visible mark. A yes applies only to the exact agent and folder the card was raised for. (DOR-5626)
- The record no longer ties an approval made with login off to the owner's account. (DOR-5626)
- On a large install, the daily backup no longer freezes DorkOS for minutes. DorkOS keeps answering while the backup finishes.
- A chat no longer goes quiet for good when the background work it was waiting on ends with nothing to wake it. If a helper or the agent's process dies and no turn follows, DorkOS checks every 15 minutes, for up to four hours, and wakes the chat once so the agent can carry on. It never does this after you, a pause or another chat stopped the work.
- When DorkOS stops a chat's background work after four hours, the chat gets one turn that tells the agent, so it can start the work again or tell you. Work started in that turn never wakes the chat a second time.
- When you stop a Claude Code reply, the agent's next turn is told that the background work that reply started stopped with it, so it doesn't wait for results that will never come.
- A chat an agent started now counts as gone quiet after 30 minutes, not 2 hours, and the agent hears at its next heartbeat. While the agent has an open promise, its heartbeat runs at least every 30 minutes, outside working hours too.
- An agent's chat that runs out of usage in the middle of its work now moves to another account by itself and keeps going, instead of waiting for you. It only moves to accounts you let agents pick, never your main sign-in unless you let agents use it, and never one that is 80% used or more. Chats already waiting move as soon as an account has room. Your own chats still wait for your choice, even after a move, and a move you cancel stays cancelled.
- When a chat an agent started goes quiet, the agent now checks on it within about 30 minutes, even with no open promise and outside working hours. Before, it could wait up to 2 hours. Once it has heard about that quiet chat twice, it goes back to its usual pace.
- Stop the marketplace's package cache cleanup when DorkOS shuts down or restarts. No new cleanup starts once shutdown begins, and one already deleting finishes before DorkOS lets go of its data folder (DOR-2484)

### Security

- When you tell DorkOS never to use a Claude folder, it stops reading and watching that folder right away and closes idle Claude processes on it; a reply already running finishes first (DOR-3418).

## [0.147.0] - 2026-12-07

### Added

- The owner can now add up to five places of their own that receive usage data once a channel is on: a PostHog project, an OpenTelemetry logs endpoint, or another DorkOS-format ingest. They can also stop sending to dorkos.ai. The server's HTTP API (`/api/telemetry-destinations`) has the same controls (DOR-5000)
- Once you have an owner account, adding a place, giving one a new address or key, and sending to dorkos.ai again each ask you to confirm it's you. Keys are kept in DorkOS's encrypted store and never shown again. Agents can't see or change where usage data goes. With no owner account and login off, any program on your computer that isn't an agent can change it, as with other owner-only settings (DOR-5000)
- **Send test event** sends one test event to a place you added, even one that's turned off, and says whether it arrived, never what the place answered. The event has no usage data, only your install's anonymous id (DOR-5000)
- Settings → Privacy & Data has an **Advanced sharing** section. There the owner sees where shared usage data goes, adds a PostHog project, an OpenTelemetry logs endpoint or another DorkOS-format ingest, sends each a test event, and turns sending to dorkos.ai off or on. Keys are typed once and never shown again. A setting your server's environment decides shows locked and names the variable (DOR-5000)
- `@dork-labs/cloud-api` can now carry a request from DorkOS Cloud asking your DorkOS in the cloud to sign everyone out. Its reply can list the kinds of keys you saved after the problem may have started, by kind and service only and never the key itself, so you know what to change. Nothing in the app acts on it yet, so nothing you see changes.

### Changed

- When an agent asks to move an agent to another account, the card names the agent being moved and its folder, and the account the default uses now. A yes applies only to that agent, and the record names who approved it in its own field. (DOR-5626)

### Fixed

- Keep the model you choose while the DorkOS engine prepares your first message. If you change models, DorkOS asks you to resend.
- When a connection starts a fresh chat for a message, DorkOS saves the chat before handing the message to the agent.
- Update a Codex helper’s original card when it finishes after the main reply.
- The first-run usage data card gives "Don't share" and "Share anonymously" the same look, so neither answer is pushed. If saving your choice fails, the "Try again" line reads as a calm notice, not a red error (DOR-4999)
- Settings → Privacy & Data shows a "See what's sent" sample under each of its five switches, crash reports and AI run data included. Each sample opens to its full height, with no scrolling inside it (DOR-4999)
- The app, the `dorkos telemetry` command, the first-run terminal notice and the telemetry pages call the once-a-day message the "daily ping" instead of the "heartbeat" (DOR-4999)
- The Mac and Windows apps stop checking GitHub for updates on their own when `DORKOS_UPDATE_CHECK_DISABLED=1`, `DO_NOT_TRACK=1` or `DORKOS_TELEMETRY_DISABLED=1` is set, including in your shell profile on the Mac. Check for Updates in the app menu still works (DOR-5052)
- When telemetry is turned off, a DorkOS terminal now also gets `DISABLE_TELEMETRY=1` and `DISABLE_ERROR_REPORTING=1`, so `claude` run there by hand sends nothing, the same as the agents DorkOS starts (DOR-5052)
- The Mac app reads your shell profile's settings one variable at a time, so a setting whose value spans several lines can no longer be mistaken for another one (DOR-5052)
- An install that fails before DorkOS finds the package now reports its type as unknown instead of plugin (DOR-5052)
- The "See what's sent" and "Full contract" links on the first-run usage data card are easier to tap (DOR-5052)
- The install counts on dorkos.ai's marketplace pages now include only packages the DorkOS marketplace lists, so the name of a private package never shows up there (DOR-5052)

Older releases (v0.1.0 – v0.146.0) are archived in [changelog/archive/CHANGELOG-v0.1.0-to-v0.146.0.md](changelog/archive/CHANGELOG-v0.1.0-to-v0.146.0.md).

[Unreleased]: https://github.com/dork-labs/dorkos/compare/v0.153.3...HEAD
[0.153.3]: https://github.com/dork-labs/dorkos/compare/v0.153.2...v0.153.3
[0.153.2]: https://github.com/dork-labs/dorkos/compare/v0.153.1...v0.153.2
[0.153.1]: https://github.com/dork-labs/dorkos/compare/v0.153.0...v0.153.1
[0.153.0]: https://github.com/dork-labs/dorkos/compare/v0.152.0...v0.153.0
[0.152.0]: https://github.com/dork-labs/dorkos/compare/v0.151.0...v0.152.0
[0.151.0]: https://github.com/dork-labs/dorkos/compare/v0.150.0...v0.151.0
[0.149.0]: https://github.com/dork-labs/dorkos/compare/v0.148.0...v0.149.0
[0.148.0]: https://github.com/dork-labs/dorkos/compare/v0.147.0...v0.148.0
[0.147.0]: https://github.com/dork-labs/dorkos/compare/v0.146.0...v0.147.0
[0.140.0]: https://github.com/dork-labs/dorkos/compare/v0.139.0...v0.140.0
