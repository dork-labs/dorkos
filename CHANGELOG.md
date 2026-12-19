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

## [0.157.0] - 2026-12-19

### Added

- An agent can now ask to undo the last update you approved for a package, such as its own mini app. You get one card, like any update. On a yes, DorkOS puts back the exact earlier version you approved before, with the same library versions when the package ships a lockfile. If those kept files changed in the meantime, nothing happens. An undo can't itself be undone; to move forward again, update as usual (DOR-4852).
- A package whose last update you approved now has an **Undo update** button in Marketplace → Installed. One click (and "Confirm it's you", when login is on) puts back the version you had before. If the kept copy changed since the list showed it, nothing changes. Cancelling "Confirm it's you" changes nothing and shows no error (DOR-4852).
- If you turned crash reports on, the Mac and Windows apps now report their own crashes too, not only the server's. They follow the same switch and `DO_NOT_TRACK`, read it before sending anything, and clean each report the same way. The built-in Electron crash reporter stays off. (DOR-5012)
- Activity has a new **Usage** view. It shows what your agents' turns cost, how many tokens they used and how many turns they took, for today, the last 7 or 30 days, or all time, with a bar per day. Break it down by agent, chat or model. Cost is estimated at API prices, so a subscription turn is not real spend, and a turn with no price says so. It is counted on your computer and none of it leaves. Open it from Activity, from "See usage by agent" in Settings › Runtimes, or from "Usage" on an agent's Activity page.
- You can clear your usage history from the app. In Activity › Usage, open the **⋯** menu and pick **Clear usage history**. It deletes the tokens and cost recorded for every agent turn on this computer, after you confirm. Your chats stay. It can't be undone.

### Changed

- The same crash now sends at most 5 times an hour, so one bug in a loop cannot flood the reports. (DOR-5012)
- A computer linked to your DorkOS account, with usage sharing on, now names itself as an install group on its usage events, using the same random install id. When you first link, and again only when one of these changes (at most once a day), it also sends a short description of that install: the system, the processor kind, the DorkOS version, how DorkOS was installed and which runtimes are on. It never sends a space, team or account id. Unlinked computers send neither. The exact fields are on dorkos.ai/telemetry. (DOR-5009)
- When you share usage data, server crash reports or AI run summaries, each event now also says which operating system you use (Mac, Linux, Windows or other) and how you installed DorkOS (the Mac or Windows app, npm, Homebrew, Docker or other). Both come from fixed lists, never free text, and nothing else is added. The exact fields are on dorkos.ai/telemetry. (DOR-5730)
- Shared usage data now uses its own random id, kept apart from the id that names this computer's agents and connections. When you update, it starts as a copy of the old one, so nothing you already shared changes. Your agents, connections and activity log keep their ids. (DOR-5010)
- If you turned on crash reports, a crash in the Mac or Windows app itself, or in a `dorkos` command, now also says which operating system you use and how you installed DorkOS, the same two facts server crash reports already send. Both come from fixed lists, and nothing else is added. (DOR-5731)
- `dorkos telemetry status` now says how many telemetry events failed their check and were never sent, and which ones. The count stays on your computer.

### Fixed

- An agent that asks to use a connected app, then tries again in a later turn while you have not answered, now gets "still waiting" instead of a wrong "different action" refusal and a second card. If the retry is not the same call, the reply now says what differs.
- When you say no to an agent's request, the Activity entry for the refusal now names the approval it came from, so you can trace it back to the card.
- When checking for package updates fails, the note now says why: the site is down or busy, it is limiting this computer, it refused the connection, it didn't answer in time, or this computer is offline. Before, these said only "couldn't reach github.com" or showed git's raw error.
- When `DO_NOT_TRACK` is set, linking a computer no longer says it ties your usage counts to your account. Nothing is sent, so nothing is tied.
- The AI runs example in Settings › Privacy & data now shows every kind of event a turn can send: the turn, its run summary and one step per tool it used.
- If you linked this computer while feature-usage events were off and turned them on later, they no longer show as tied to your account. They stay anonymous until you link again.
- Events from connected apps no longer hide harmless details, such as an issue's key or a country code, by mistake. One-time codes are still hidden. This changes only what your agents see in those events; none of it goes into usage data.
- AI run data goes in batches of at most 100 events, and a clean shutdown sends everything still waiting.
- If you share usage data, the daily setup summary now counts only schedules that would run, and counts packages installed for one agent too. A summary dropped before sending is now tried again the same day.
- A spin-off chat waiting on one approval card now tells the chat that started it once, not every time it asks again. A new card still sends a new report. If that report can't be sent, the next check sends it.

## [0.156.0] - 2026-12-18

### Added

- The DorkOS and DorkOS Community Docker images now include `env-names.json`, a list of every setting they read, with what each does. Compare your settings with it to catch a mistyped name. It never holds a value.

### Changed

- Linking this computer to your DorkOS account no longer has a separate "Link usage counts to your account" checkbox. Your usage data is tied to your account only while usage sharing is on, so turning usage sharing off, or unlinking, stops it (it does not undo an earlier link). If you turned account linking off before, it stays off. (DOR-5008)
- When an agent asks you to approve a new version of its mini app, the update card now lists only what the app can newly do: new server code, new sites it connects to, new programs, new secrets, new places it shows. If nothing is new, the card says "No new power." Below that, the card lists which files were added, changed or removed (DOR-4852).
- A mini app that only had screens and now adds server code asks again in Activity before that code runs (DOR-4852).
- The paperclip leaves out Camera when your computer has no camera. The camera window says "Starting camera…" while it waits, shows a mirrored preview, and takes the photo with one round button. Space or Enter takes the photo, and Esc cancels. When the camera is blocked, it says where to turn it on: System Settings in the Mac app, or your browser's site settings (DOR-4220).

## [0.155.0] - 2026-12-17

### Added

- A mini app that runs on its own can now wake the chat that asked it to watch something, through `ctx.wakes`. A person approves it first on the app's card ("Can wake chats that ask it to watch."), and each wake reaches the agent marked as words from outside the team. Watches survive a restart, and the same change never wakes a chat twice (DOR-3563).
- DorkOS can tidy an agent's memory for it: combine notes that say the same thing, shorten long ones, and move detail to a notes file. Turn it on per agent on the agent's Memory page. **Dry run** shows what it would change first.
- **Undo** on the Memory page puts back the last tidy. DorkOS keeps a copy of the memory files before every tidy, where the agent cannot change it.
- A new note that does not fit in a full memory file goes to an `inbox` notes file instead of being refused.
- A schedule that comes with a package can now ask to read from a connected app, such as listing your Linear issues. Its card shows which of your accounts and which exact action each read would use, and you approve them after confirming it's you. After that, its Never ask runs make those reads on their own, and nothing else. A read added in a later version of the package waits for your yes again, and a read approval ends when the schedule's other approvals do (DOR-4832).
- The paperclip in the message box now offers Files, Photos or Camera. On a phone, Photos opens your photo library and Camera opens the camera app. On a computer, Camera opens a small window where you take one photo, and it is added to your message. The camera turns on only when you click Camera yourself, for one photo at a time, and never the microphone. Agents can't turn it on (DOR-4220).

### Changed

- A new version goes out only after QA has checked the exact build that ships (DOR-5689)
- The two reads behind wiki links in Docs now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same, and while the Docs experiment is off both still answer "not found".
- In the API document, `documents.getIndex` is now `documents.list_docs`, and the docs reads are listed under Documents instead of Docs. A generated client needs regenerating.
- At 85% full, a save still goes through. If memory tidy is on for that agent and can run now, a tidy is queued and the agent is told so; if not, the agent is told to keep notes short or move detail to a notes file. Every turn now tells the agent how full its memory is.
- An agent whose chats all start from another chat can now remove or shorten notes that were saved beside outside words. Other notes stay protected.
- A note can no longer contain text shaped like a "noted in" line, a password or key, hidden characters, or an instruction aimed at an agent.
- When one of an agent's other chats hands its room chat a message to post, the post no longer ends with a "Shared from another chat" line. People see the agent's words only. Agents still see which chat wrote it, and the agent that posted it gets that chat's link and how to pass a reply back to it (DOR-4065).

### Fixed

- Save a new chat before an agent’s heartbeat or a mini app’s first message starts.
- With sign-in off, you no longer need to sign in to run a to-do again, change an agent's to-do, pick its folder, send a comment from a mini app, or find your browsers. At the computer DorkOS runs on, you can do everything the owner can. Agents and other devices still can't.
- Usage data you choose to share now reaches our analytics with no IP address or location attached.
- If you share usage data, a busy day of chatting no longer crowds out rarer actions like creating an agent or a room.
- A schedule set to Never ask can now read from a connected app. Approve one exact read for the schedule, and its runs make that read on their own. Writes and deletes still need a person.
- When a schedule can't list its connected accounts, it's now told why: something it read earlier in the run may carry words from outside your team.
- The DorkOS Cloud privacy page now says a pass to open a shared page lasts 12 hours, not 30 minutes.

### Security

- If a Codex agent reads words from someone other than you partway through a reply, DorkOS stops that reply and its background commands. The next one starts with the folders you linked for development and your mini apps folder read-only. In such a chat, Codex's requests to run outside its sandbox are declined. Each of these shows in Activity.

## [0.154.0] - 2026-12-16

### Added

- With AI run summaries turned on, about one agent turn in ten, and every turn that fails, also sends an outline of the turn. It holds how long the turn took, whether it failed, and the kind of each tool it used (such as read or shell) with how long it took. Never a tool name, what it was given, or what it returned. At most 50 a day (DOR-5005)

### Fixed

- If the `dorkos` command gets stuck while starting, it now recovers by itself within about a minute: it writes an error to the terminal and its log, and starts again once. One known cause of the hang (about 1 start in 17 on Node 22, a lock in Node's crypto code) is removed for both `dorkos` and the Mac app.
- Signing in to services through DorkOS's shared sign-in keeps working when a service has no app linked to it.
- Hardening of the filter that cleans what connected apps send to your agents.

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

Older releases (v0.1.0 – v0.150.0) are archived in [changelog/archive/CHANGELOG-v0.1.0-to-v0.150.0.md](changelog/archive/CHANGELOG-v0.1.0-to-v0.150.0.md).

[Unreleased]: https://github.com/dork-labs/dorkos/compare/v0.157.0...HEAD
[0.157.0]: https://github.com/dork-labs/dorkos/compare/v0.156.0...v0.157.0
[0.156.0]: https://github.com/dork-labs/dorkos/compare/v0.155.0...v0.156.0
[0.155.0]: https://github.com/dork-labs/dorkos/compare/v0.154.0...v0.155.0
[0.154.0]: https://github.com/dork-labs/dorkos/compare/v0.153.3...v0.154.0
[0.153.3]: https://github.com/dork-labs/dorkos/compare/v0.153.2...v0.153.3
[0.153.2]: https://github.com/dork-labs/dorkos/compare/v0.153.1...v0.153.2
[0.153.1]: https://github.com/dork-labs/dorkos/compare/v0.153.0...v0.153.1
[0.153.0]: https://github.com/dork-labs/dorkos/compare/v0.152.0...v0.153.0
[0.152.0]: https://github.com/dork-labs/dorkos/compare/v0.151.0...v0.152.0
[0.151.0]: https://github.com/dork-labs/dorkos/compare/v0.150.0...v0.151.0
[0.140.0]: https://github.com/dork-labs/dorkos/compare/v0.139.0...v0.140.0
