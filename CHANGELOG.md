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

## [0.161.0] - 2026-12-23

> **This release removes or changes something you may rely on.** Read the notes below before you update.

### Added

- Tell DorkOS which agents you made. Each agent's Permissions page has a "Made by you" switch, and Settings → Permissions lists every agent with where it came from. After the update, your Inbox asks once which agents are yours. Only a person can change this, and each change can be undone from the history.
- Choose what happens after an agent reads text DorkOS can't vouch for, such as a web page. Ask first keeps today's behaviour. Flag only and Don't ask let the agent ask you less, and Activity still records what it read. Changes to setup, other agents, spending and anything sent outside your team still ask. Set it for everyone in Settings → Permissions, or for one agent on its page. Agents you didn't make stay at Ask first until you change them, and messages from outside your team always ask first.
- You can let one email address, or everyone at one domain, open a published page. Add them in the page's Details, or ask an agent. They sign in with that email to open it.
- When an agent you marked "Made by you" moves to another folder, your Inbox says so, with the folder it's in now. Mark it again in one click, or leave it. Several moved agents share one row, and you choose which are still yours.
- Codex, OpenCode and Doe chats can now check DorkOS, read an agent, read Claude account usage, start a spin-off chat and create an agent, as Claude Code chats can.
- They can also read the mini app reference and list, reload, test and check mini apps. To make a new one, they use your personal marketplace for now, so each version waits for your yes.
- When a chat asks a mini app to watch something and wake it later, the chat now says so. A line above the message box shows what it waits on and until when. Tap it to see the list, and press **Stop waiting** on any one.
- A wake shows in the chat as "Wake from" the app that sent it. If it arrives while the agent is busy, it waits in line and says so, and you can remove it like any queued message.
- When a watch ends, the chat leaves a short note saying why: it ran out of time, you stopped it, or the app stopped or was removed.
- Agents can list and stop their own chat's watches, and so can you from the command line and the API.
- Forget this install: in Settings › Privacy & data, get a new anonymous id and have dorkos.ai delete the usage data the old one sent. Deleting can take several days or more. Not yet for computers linked to a DorkOS account. (DOR-5010)
- The Cloud contract names a new refusal for publishing a page before all of its files were sent, so the app can say what to do next: send the rest, then try again (DOR-5672)
- The public DorkOS Cloud API package now describes how a linked computer asks to forget its own usage data. The app does not use it yet.
- A scheduled run's chat, and a chat between two agents, can now ask a mini app to watch something and be woken when it changes. Nobody is watching these chats, so a wake there never acts on its own: anything that needs a yes waits for you in your inbox.
- An agent's heartbeat can ask a mini app to watch something too. What the app hears never starts a beat: it waits, and the agent reads it once at its next check, marked as words from outside.
- PR Watcher, a mini app that ships with DorkOS, turned off until you turn it on in Settings. An agent asks it to watch a GitHub pull request, then stops. The chat wakes once for each change: merged, closed, checks failed or passed, a review, a comment. It reads GitHub through your GitHub connection, so connect GitHub and allow PR Watcher to read it first.
- You can now open your own published pages on a canvas inside DorkOS, even private ones. Only you see them there: anyone else in a room sees that the page is private.

### Changed

- An agent that read only places you trust no longer passes a hold to the agents it messages, and an agent writing back to a connected app no longer asks because of what those places said. Take a place off your trusted list and both ask again.
- When an agent updates a mini app it built, it now tells you what the update card shows: the app's new reach first, then the files that change (DOR-4852).
- Agents now know that only you mark which agents you made, on each agent's page.
- When an agent reads a room where everyone is your team, it no longer counts as outside text just for that. It counts only for what the chats behind its posts read. Rooms with anyone else in them work as before. So agents that read your team's rooms ask you less.
- When an agent in Claude Code reads the output of a background task it ran, that still doesn't count as outside text. Other files in the same temp folder, such as scratch files, now count as outside text like the rest of the temp folder, because anyone can put a file there.
- When an agent's working folder is inside a temp folder, reading a file there now counts as reading outside words, the same as any other temp file: anyone on the computer can put files there. In any working folder, a wildcard that opens through a link is judged by where the link leads, and a path that steps back up (`..`) through a link is judged where it really goes.
- When an agent has read words from outside your team in a turn, the agent's posts from that turn into a room with anyone outside the team in it (a guest, a Telegram or Slack bridge, or a shared space) now ask you first. If nobody can answer, the post is refused. One exception: when the only outside words the agent took were posted in that same room, such as a community member asking it a question there, its reply into that room posts without asking, and the Activity page shows why. An agent checking in after reading outside words leaves out a message like that, and the Activity page shows it. Rooms where everyone is your team work as before.
- When an agent has read words from outside your team in a turn, more of what it does in a room with anyone outside the team in it now asks you first, the same way a post does: putting or changing something on the room's canvas, merging work into the room's files, and renaming the room or changing its topic. Bringing someone from outside your team into a room, or opening a room with them, asks too. If nobody can answer, it's refused. Rooms where everyone is your team work as before.
- In a chat set to Full, these room changes now ask too when the room has someone outside your team, as a room post already does.
- Two reads about one chat, what it sent other chats and how it got past its usage limits, now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same.
- In the API document, `sessions.getChatMessages` is now `sessions.get_chat_activity` and `sessions.getLimitHistory` is now `sessions.get_limit_history`. A generated client needs regenerating.
- The list of feedback reports you sent now goes through the same door as DorkOS's other reads. The address, the answers and who may read it stay the same.
- In the API document, `feedback.getMine` is now `feedback.list_mine`. A generated client needs regenerating.
- When an agent asks you to approve stopping a watch, the card names the watch by its label, and names nothing for a watch that isn't that agent's own chat's.
- Relay's message lists, mailboxes, dead letters, delivery traces and counts, and four chat connection actions (re-read the saved connections, turn one off, its event log and the chats it has seen) now go through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same, with Relay on or off.
- In the API document, fourteen operation names change: `relay.listMessages` is now `relay.list_messages`, `relay.getMessages` is `relay.get_message`, `relay.getMessagesTrace` is `relay.get_message_trace`, `relay.getConversations` is `relay.list_exchanges`, `relay.listEndpoints` is `relay.list_mailboxes`, `relay.createEndpoints` is `relay.add_mailbox`, `relay.getDeadLetters` is `relay.list_dead_letters`, `relay.getDeadLettersAggregated` is `relay.group_dead_letters`, `relay.getMetrics` is `relay.get_bus_metrics`, `relay.getTraceMetrics` is `relay.get_delivery_metrics`, `relay.createAdaptersReloads` is `relay.reload_connections`, `relay.deleteAdaptersEnabled` is `relay.turn_off_connection`, `relay.listAdaptersEvents` is `relay.list_connection_events` and `relay.listAdaptersChats` is `relay.list_connection_chats`. A generated client needs regenerating.
- The DorkOS Cloud privacy notice now says what usage statistics and error reports go to PostHog, what they never hold, and how long each is kept.
- The old shared MCP key from before sign-in is gone. If an outside tool used it, make a personal key in Settings → Login & security → Programs (DOR-5614).
- When a page on a room's canvas can't show, it now says why in a clear panel, with a Reload button, instead of a single line of text.
- "Opening…" only appears if a page takes a moment to load, so quick pages no longer flash it.
- Withdrawing managed remote access now goes through the same door as DorkOS's other actions. Nothing changes for you: the address, who may do it and every answer are the same.
- In the API document, `remoteAccess.createWithdraw` is now `remote-access.withdraw`. A generated client needs regenerating.
- An agent that another agent messaged can now write back to Linear without asking, when you let agents write back to that Linear account and both chats read only that account. Anything else either of them read still asks.
- When an agent reads the canvas of a room where everyone is your team, it no longer counts as outside text just for that. It counts only for what the chats that wrote it read. A web page, an app's screen, or a file from a temp folder, Downloads or a room's attachments still counts. Rooms with anyone else in them work as before.

### Removed

- `@dork-labs/ui`: the Button variants `default` and `outline` are gone. Use `primary` and `secondary`, which look the same. `SelectTrigger`'s `responsive` prop is gone too; use `density="compact"`.
- The HTTP API no longer sends a chat's `trackerItem` (read `trackerItems`, which lists the same item) or a registered endpoint's `hash` (it always matched `subject`). Agents no longer see `hash` in the endpoint list either.

### Fixed

- Undo now works on an agent you marked again after it moved.
- After a restart, an agent's beat no longer nudges it about every chat it started in the last three days.
- Updating a mini app from a source you trust, such as Flow from the marketplace, no longer turns off "Confirm it's you". Before, Reinstall sent you to Settings → Extensions, and there was nothing there to allow.
- Connecting an app from Connections and coming back with "Back to DorkOS" no longer loses the account. Connections picks up the sign-in you started, so the account appears without connecting it again (DOR-5708).
- When an agent puts one of its HTML pages on a room's canvas, everyone in the room now sees the page, not "Couldn't load this preview".
- When an agent tries to show a web page whose site doesn't allow it inside other apps, it's told so right away, with what to do instead, so nobody is left looking at a blank tab.
- In Settings → Extensions, Allow now works for a mini app that uses other apps. Before, it always said the app had changed since you saw it, however many times you tried. Its card now also lists the other apps it uses.
- A busy computer no longer turns chats away with "All 50 chats are busy". That hidden limit is gone. When the computer is full, new chats wait their turn. The Control Center now shows both real limits, agent chats at once and Claude programs running, and why each is that size.
- Installing from a marketplace that lives in a folder on this computer now gives the same plain answer whatever is in that folder, and a missing package no longer names the folder.
- A turn that may not edit a dev-linked folder or its agent's own mini apps is refused there, from its file tools and its shell, whichever id the chat is known by. A later turn that is free to edit a folder linked since is no longer refused.
- An update keeps its mini apps approved only when you said yes on that update's card, or applied it yourself in the app. Any other update still installs, and its mini apps ask you again in Activity (DOR-5660).
- The update card's full details now say, under each mini app, what it can do that the version you have now could not (DOR-5660).
- The audit log entry for a mini app that stayed approved through an update now names the package, both versions, the approved files and who said yes (DOR-5660).
- When an agent's program crashed or failed to launch while starting a reply, the next message showed that old error again, even when that reply worked. Now the error stays with the reply it belongs to, and the next message starts clean.
- When every Claude program on the computer was busy, a message waiting more than 30 minutes for one was dropped. A new chat then said it never started, and its first message was lost. Now the message keeps waiting, up to 45 minutes, and runs as soon as a program is free.

### Security

- Hardening for how many agent chats may run at once, when it is changed from a terminal.
- Hardening for turns an agent picks up on its own after DorkOS restarts.
- Hardening for turns an agent starts on its own, such as when a task it left running finishes.

## [0.159.0] - 2026-12-22

### Added

- The audit log now says why a turn was marked as having read words DorkOS can't vouch for: which app, web page, command, folder or message it read, or how the turn started. One line per reason per turn, never the words themselves. Nothing about when DorkOS asks changes.
- The audit log now says what it cost when a turn read words DorkOS can't vouch for: each action DorkOS refused, and each card it asked you, with your answer. Each line points to the reads that caused it. Nothing about when DorkOS asks changes.
- DorkOS can keep a list of sources you trust, such as one connected account or one host. When an agent you made reads from one, it doesn't count as outside text, so the agent asks you less. The list starts empty, only you can change it, and each change has an Undo.

### Changed

- When one agent sends a message to another and everything it read came from one connected app, the second agent can now write back to that app without an approval card, if you turned on "Let agents write back without asking" for it. Anything else either agent read still asks first.
- Agents ask you less often. Reading DorkOS's own lists, such as the actions an agent may take in a connected app, no longer counts as reading outside text. Nor does reading a scheduled run whose chat never read anything from outside, or a canvas document the agent wrote itself before it read anything from outside.
- When an agent's other chat hands it a post for a room where everyone is on your team, the post goes up within two minutes even if that chat read something from outside your team. Rooms with a guest or a Telegram or Slack connection still wait for the agent's own room chat.
- When an agent reads another chat, or a list of chat titles, it no longer counts as outside text just for that. It counts only if that chat read something from outside your team. So an agent that reads its teammates' chats asks you less.
- When an agent tries to change or remove one of its memory notes right after reading words DorkOS can't vouch for, the change is no longer thrown away. It waits, and the agent's next turn that read nothing like that can save it or drop it. A saved change still says it came from that turn.
- The audit log now shows, for every turn, how many of the agent's memory notes came from a turn that read words DorkOS can't vouch for, and how many memory edits were waiting. It records numbers only, never the notes themselves.

### Fixed

- An agent set to Full through your preset or the default can now edit its own skills and settings, as an agent set to Full by hand already could. You can also keep that level for one agent by picking it on its permissions page.
- Agents still ask first after reading a scheduled run whose chat is older than DorkOS's record of its turns, and after reading a connected app's action list whose version text reads like a sentence.

## [0.158.1] - 2026-12-21

### Fixed

- DorkOS starts even when a message from a connected app was left half-delivered long enough for that app's notification to be cleaned up. Before, that one leftover stopped DorkOS starting every time, until someone edited its data by hand. It's now settled as "outcome unknown" with a line in the log, and the rest of startup carries on.
- Usage data joins your DorkOS account only once linking this computer finishes. A link you start and don't finish leaves it anonymous. (DOR-5745)
- When telemetry is turned off for this computer (for example with `DO_NOT_TRACK`), Settings › Privacy & data says so in one line at the top, and every sharing switch shows off and locked. Your choices come back when it's turned back on. (DOR-5745)
- In Settings › Privacy & data, "Link usage data to your account" now sits indented under feature-usage events, the switch it depends on. (DOR-5745)

## [0.158.0] - 2026-12-20

### Added

- If you once said no to linking your usage data to your DorkOS account, you can now turn it back on in Settings › Privacy & data, under feature-usage events, and off again any time. Only you can turn it on, on this computer, after confirming it's you. Turning it on sends nothing by itself: it takes effect the next time you link this computer. `DO_NOT_TRACK` and feature-usage events off still keep it off. (DOR-5723)

### Changed

- The daily ping now sends rough ranges for your agents, tasks and chat connections, like `2-5`, instead of exact numbers. Marketplace install counts send how long an install took as a range too.
- AI run summaries, which you turn on yourself, name the model only when it is a known public model. Any other model is sent as `other`.

### Fixed

- If you share usage data, installing an agent from the marketplace no longer also counts as making a new agent. DorkOS now sends one fewer event when you first install an agent.
- `dorkos config set` works again. Since 0.150.0 it stopped with "Dynamic require of "http" is not supported" and saved nothing. Settings in the app were not affected.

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

Older releases (v0.1.0 – v0.153.1) are archived in [changelog/archive/CHANGELOG-v0.1.0-to-v0.153.1.md](changelog/archive/CHANGELOG-v0.1.0-to-v0.153.1.md).

[Unreleased]: https://github.com/dork-labs/dorkos/compare/v0.161.0...HEAD
[0.161.0]: https://github.com/dork-labs/dorkos/compare/v0.159.0...v0.161.0
[0.159.0]: https://github.com/dork-labs/dorkos/compare/v0.158.1...v0.159.0
[0.158.1]: https://github.com/dork-labs/dorkos/compare/v0.158.0...v0.158.1
[0.158.0]: https://github.com/dork-labs/dorkos/compare/v0.157.0...v0.158.0
[0.157.0]: https://github.com/dork-labs/dorkos/compare/v0.156.0...v0.157.0
[0.156.0]: https://github.com/dork-labs/dorkos/compare/v0.155.0...v0.156.0
[0.155.0]: https://github.com/dork-labs/dorkos/compare/v0.154.0...v0.155.0
[0.154.0]: https://github.com/dork-labs/dorkos/compare/v0.153.3...v0.154.0
[0.153.3]: https://github.com/dork-labs/dorkos/compare/v0.153.2...v0.153.3
[0.153.2]: https://github.com/dork-labs/dorkos/compare/v0.153.1...v0.153.2
[0.140.0]: https://github.com/dork-labs/dorkos/compare/v0.139.0...v0.140.0
