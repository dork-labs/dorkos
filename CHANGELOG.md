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

## [0.146.0] - 2026-12-06

> **This release removes or changes something you may rely on.** Read the notes below before you update.

There is no 0.145.0. This release comes straight after 0.144.1. It is numbered 0.146.0 so that a settings update tied to that number runs when you install it.

### Note for people upgrading

- Going back to an older DorkOS after this update can unlink your computers, and then you link them again. On a hub, linking or removing any computer after the update makes an older DorkOS forget every linked computer, old ones included. On a linked computer, linking it, pausing it or changing what the web may do there makes an older DorkOS forget its hub (DOR-5286).

### Added

- Put your own folders first on `PATH` when agents run commands, on every runtime (Claude Code, Codex, OpenCode and Dork), with the new `runtimes.environment.pathPrepend` setting. It starts empty, so nothing changes until you add a folder, and agents can't change it.
- You can now move a chat that has already started to another runtime. Pick the runtime in the status line under the message box and confirm. DorkOS opens a new chat there with a summary of the old one, not its full history, and the summary goes along with your first message. The new chat says "Continued from" with a link back, and the old chat says "Continued on" with a link forward. The old chat stays open and still takes messages (DOR-5552).
- Run the slash commands a marketplace package installs in your project from an OpenCode chat. Type one or pick it from the / menu, and it runs as that package's command (DOR-4440).
- Stop all of a chat's background work at once, from the task bar, including watchers an earlier reply started. The chat notes it, and says so if some may still be running (DOR-3844)
- A chat whose reply ended but whose background jobs still run now says "Working in the background", with how many, in the chat list (DOR-3844)
- When a Stop leaves several commands running, "Stop these too" stops them all at once (DOR-3844)
- When DorkOS stops a chat's background jobs itself, the chat keeps a line saying how many and why: after four hours, to make room for another chat, when the agent was paused, or when this computer was unlinked. If some may still be running, or DorkOS stopped before it could check, the line says so. The agent hears about it on its next reply (DOR-3844)
- The public cloud contract now describes DorkOS Publish: publishing a folder of web files as a page with a link of its own, updating it, choosing who can open it (a list of addresses and domains, a password, or anyone with the link), pinning a version, taking a page down, and seeing who opened it. A key can do only what it was made for, and a program that may publish but not share asks a person to approve before anyone new can open a page. Nothing in the app uses it yet (DOR-5568).
- An agent can ask to move itself or another agent to a different Claude Code account. You see the same approval card as for a runtime or model change, with the account it moves from and to, and whether that account is out of usage or signed out. Nothing changes until you approve it.
- DorkOS credits, accounts you kept agents off, and your main sign-in (unless you let agents use it in Settings → Runtimes) are never offered.
- Ask an agent where a Claude account's usage went: it can now split the current 5-hour or weekly window by agent and by chat, with each one's tokens and an estimated share. Work a chat handed off to another chat counts toward the chat that started it (DOR-3590).
- When an agent's chat is on an account that is out of usage or signed out, the agent's next message there now goes on in a new chat on another account instead of stopping. The new chat starts with a summary of the old one, and both chats link to each other. This covers a message one agent sends another and a scheduled task that picks up its chat again. A chat never changes account in place, and nothing moves onto your main sign-in unless you allowed it. (DOR-5190)
- Pick OpenCode skills from the slash menu, including your agent’s skills when it works in another folder. (DOR-5262)
- Pick installed skills from the slash menu in Doe chats. (DOR-5262)
- Check message delivery with Codex, OpenCode, and Doe. Ask an agent for a message’s delivery history, delivery counts, or timing.
- Get updates from Codex, OpenCode, and Doe in your connected chats or DorkOS direct messages.
- Ask Codex, OpenCode, or Doe to list, turn on, turn off, or reload your chat connections.
- Ask agents running on Codex, OpenCode, or DorkOS to list, add, or remove chat routes.
- Ask agents running on Codex, OpenCode, or DorkOS to manage schedules and check past runs.
- Agents running on Codex, OpenCode, or DorkOS can look up teammates and manage the agent directory.
- See finished helper tool calls in the audit trail when OpenCode runs directly on your computer (DOR-3609).
- Activity reports setup changes during local OpenCode chats when both the agent and chat have Full autonomy. (DOR-3598)
- Activity reports changes to agent skills and project settings during local Codex chats when both the agent and chat have Full autonomy. (DOR-3598)
- `@dork-labs/cloud-api` gets two small additions for approving from the web with a passkey. An approval statement can now carry the name of the agent that asked, signed like the computer's name. A statement without it still reads. And the page you approve on can be told whether your computer accepted the approval, so it can say "Done" instead of waiting. That message only changes what the page says, never what your computer does. Nothing in the app sends either one yet, so nothing you see changes (DOR-4759).
- `@dork-labs/cloud-api` now holds the pieces the page you approve on shares with your hub and your computer. That means where the page lives, how your hub tells the page who opened it, and the short request code you compare on both screens. All three now work it out the same way, so the codes can't stop matching. Nothing in the app uses these yet, so nothing you see changes (DOR-4759).
- Keep chats that use a named DorkOS account on that account when a message is retried (DOR-4383).
- If you run DorkOS yourself, you can now choose where usage data goes once someone turns it on. Set `DORKOS_TELEMETRY_SINK=posthog` with `DORKOS_POSTHOG_HOST` and `DORKOS_POSTHOG_KEY` to send it straight to your own PostHog instead of dorkos.ai, or `DORKOS_TELEMETRY_SINK=none` to send it nowhere. If the PostHog address or key is missing, nothing is sent and the log says why. Crash reports from a `dorkos` command run on its own go to dorkos.ai only when the sink is `dorkos` or unset, and are not sent otherwise (DOR-5000)
- `DORKOS_TELEMETRY_DEFAULT=off` keeps every usage data channel off until a person turns it on, on any build, including after the builds we publish start sharing by default (DOR-5000)

### Changed

- Six more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                          | Now                                            |
  | ----------------------------------------------- | ---------------------------------------------- |
  | `POST /api/owner-factors/authenticator/start`   | `POST /api/owner-factors/authenticator-setups` |
  | `POST /api/owner-factors/authenticator/confirm` | `POST /api/owner-factors/authenticators`       |
  | `POST /api/owner-factors/passkeys/finish`       | `POST /api/owner-factors/passkeys`             |
  | `POST /api/session-relay/passkeys/start`        | `POST /api/session-relay/passkeys/options`     |
  | `POST /api/session-relay/link`                  | `POST /api/session-relay/hub-link`             |
  | `DELETE /api/session-relay/link`                | `DELETE /api/session-relay/hub-link`           |

- Confirming an authenticator app now takes `{ setupId, code }`. `setupId` is the `id` the setup answered with. Any other field is refused.
- Who may use each one, what it does, and what waits for you to confirm it's you have not changed. A device on your Wi-Fi is refused the same ones as before. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- A tab left open from before the update says the action failed. Reload it to use the new addresses.
- Two more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                       | Now                                     |
  | -------------------------------------------- | --------------------------------------- |
  | `POST /api/connectors/holds/{holdId}/cancel` | `DELETE /api/connectors/holds/{holdId}` |
  | `POST /api/cloud/link/cancel`                | `DELETE /api/cloud/link-flows/current`  |

- Who may use each one and what it does have not changed. A device on your Wi-Fi may still use both. Their operation names in the API document changed, so a client built from the document needs rebuilding.
- When nothing is waiting under a held action's id, the answer now carries its own code, `hold_not_waiting`, instead of the general "not found".
- Clearing the package cache, cleaning it up, asking again about a package that was held back, checking an installed package's files and choosing the default agent all work as before, from Wi-Fi too, with the same answers and messages. They now go through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused on these five actions, with a clear refusal that its permissions block them. Before, it could still run them.
- Changing your name, removing your photo, claiming an account on another app as yours (or taking that back), and marking a thread read now go through the same door as DorkOS's other actions. They still work from Wi-Fi, and each acts only as you.
- An agent whose access was turned off is now refused on these actions with a clear refusal that its permissions block them. Before, it was told DorkOS couldn't confirm who it was.
- A shared MCP key can no longer mark a thread read.
- Marking a thread read with no body now names the missing position in its error.
- When a connected service sends an event, a connection request is decided, or a room hand-off ends, the agent's follow-up turn now waits its turn like other work. If the agent is paused, it waits and runs when the agent is resumed, where before the message was used up. It counts toward the limit on running chats and waits for a free slot. If the chat is busy, it waits until the chat is free instead of taking a place in the chat's queue, so your own queued messages run first. A service that cannot be reached is tried again after a short wait, not every second. If DorkOS restarts before the turn starts, it is kept and runs once. (DOR-5500)
- Every built-in DorkOS tool now shows up in the capability list, so you can find each one there and run it by its id with `dorkos call`.
- Approval cards now name a chat connection, a chat route and a mini app as such, instead of showing a bare id.
- Apps that connect to DorkOS over MCP see a tool that needs a service, such as agent messaging or chat connections, only while that service is on.
- Closing a terminal tab works as before, with the same answers, and still not from a device on Wi-Fi. It now goes through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused when it tries to close a terminal, with a clear refusal that its permissions block it. Before, it could still close one.
- The week of chat counts on the Activity tab, the list of prompts waiting on you and the note a window sends when it missed a reply all work as before, from Wi-Fi too, with the same answers and messages. They now go through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused when it reports a missed reply, with a clear refusal that its permissions block it.
- The list of chats that wait for an agent, with its Ignore, Block and Leave buttons, works as before, from the same places and from Wi-Fi, with the same answers and messages. It now goes through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused on these, with a clear refusal that its permissions block them. Before, it could still mute, block or leave a waiting chat.
- Nine reads now come from the same place as DorkOS's other reads: what each agent program can do, its models, its slash commands and its helpers; the files in a folder and one level of a folder; the project list; the team list; and the task templates. Their addresses, answers and readers are the same.
- Four of them were missing from the API document before: the helper list, the two file lists and the task templates.
- If the Tasks service isn't running, the task templates now answer that Tasks isn't running, instead of saying the address doesn't exist.
- The list of code sources you trust and a project's agent-file status in Settings read the same as before, with the same answers and messages. They now go through the same door as DorkOS's other actions, so an agent can also read them with `dorkos call`.
- Seven parts of DorkOS now answer through the same door as its other actions: the list of MCP servers every agent gets and who may use one without asking, what agents may do by default, the list of installed Shapes, looking again for mini apps, loading a folder's mini apps, and a workspace's dev ports. Their addresses, answers and who may use them are the same, and each answers a sign-in on your Wi-Fi as it did before.
- An agent whose access was turned off is now refused when it asks DorkOS to look again for mini apps, load a folder's mini apps or read a workspace's dev ports, with a clear message that its permissions block them. Before, these ran for it.
- Sending no body when asking for a workspace's dev ports now says which field is missing.
- Seeing what agents gave up in your connected apps, whether agents write back to an app without asking, what mini apps may read, taking a mini app's access back, turning one app on or off for one chat, and the list of ways DorkOS reaches apps all work as before, with the same answers and messages. They now go through the same door as DorkOS's other actions.
- A chat moved to another runtime never gets more permission than it had. If the other runtime has no permission level as safe as the chat's, that runtime is shown as unavailable instead (DOR-5552).
- When DorkOS restarts in the middle of an OpenCode reply in a chat, the agent now carries on with that work once DorkOS is back. It picks up the same conversation and first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. (DOR-5226)
- An installed command that was removed or changed since you picked it is not sent as plain words. The chat tells you, so you can pick it again (DOR-4440).
- A page's updates to its agent now take a slot like other work, and wait for a free one when the computer is full. If the agent is paused, they wait and run when it is resumed. If the page's update limit for the hour is reached, they wait for the time the page shows. Closing the page stops an update that has not started, and moving the page to another chat moves its waiting update with it. (DOR-5500)
- When DorkOS restarts in the middle of a Doe agent's reply in a chat, the agent now carries on with that work once DorkOS is back. It first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. (DOR-5227)
- When DorkOS restarts while an agent is answering in a room, the agent now carries on with that answer once DorkOS is back, with Claude Code and Codex. It first checks what it had already done. If it had already answered in the room before the restart, it does not carry on: it never answers twice, and the room adds nothing. With other runtimes, or when the answer could not carry on, the room says DorkOS restarted, as before. After a restart, the 👀 on your message and the "waiting" note come back for any message an agent still owes an answer.
- A scheduled task that starts a new chat on an account that is out of usage, signed out, or nearly out now starts on another of your accounts with room, and its run history says which and why. When none has room, it waits for one instead of failing: until the account resets, or a day at most, and never past the task's next run. A run that never found room shows as skipped in the task's history. A task set to run only on its own account still stops with a line that says so.
- When the account an agent uses runs out, a new chat it starts (a check-in, a chat it spins off, or a message to another agent) now starts on another of your accounts with room. Your main sign-in is kept for your own work. If it is the only account with room, the agent says so instead of using it. To let agents use it, turn on "Let agents move onto your main sign-in" in Settings → Runtimes.
- A check-in with no account to run on is skipped, and says why once until an account has room again, not on every check-in.
- An agent is never moved on its own onto an account that bills per use. When DorkOS runs with an API key, agents stay on the account they were going to use.
- Removing a chat connection now asks you to confirm it's you, once your DorkOS has an owner. Agents can no longer remove one.
- Removing a chat route now records who removed it, whether a person or an agent did, and an agent is told when the route doesn't exist.
- Removing a chat route through the API now meets the same permission check an agent's chat route tool does.
- The list of browsers DorkOS may send alerts to, the key a browser needs to sign up for them, and the accounts a chat that ran out of usage could continue on now go through the same door as DorkOS's other actions. They work as before for you.
- An agent or a program using an API key is still refused all three. They now give the same "only a person" answer that DorkOS's other person-only actions give.
- Only the owner of this DorkOS can see the monthly spend limit for connected apps now. Agents, API keys and other signed-in accounts are refused.
- Some API paths changed name; the app and the CLI are updated. If you call the DorkOS API from your own scripts, change these calls. The old paths now answer "not found".

  | Before                                                   | Now                                                         |
  | -------------------------------------------------------- | ----------------------------------------------------------- |
  | `POST /api/agents/{agentId}/mcp-servers/{name}/enable`   | `PUT /api/agents/{agentId}/mcp-servers/{name}/enabled`      |
  | `POST /api/agents/{agentId}/mcp-servers/{name}/disable`  | `DELETE /api/agents/{agentId}/mcp-servers/{name}/enabled`   |
  | `POST /api/agents/{agentId}/mcp-servers/{name}/test`     | `POST /api/agents/{agentId}/mcp-servers/{name}/checks`      |
  | `POST /api/computers/start`                              | `PUT /api/computers/running`                                |
  | `POST /api/computers/stop`                               | `DELETE /api/computers/running`                             |
  | `POST /api/computers/sign-in`                            | `POST /api/computers/sign-in-window`                        |
  | `POST /api/connectors/connections/{connectionId}/remove` | `DELETE /api/connectors/connections/{connectionId}/listing` |
  | `POST /api/marketplace/packages/{name}/preview`          | `POST /api/marketplace/packages/{name}/previews`            |
  | `POST /api/sessions/{sessionId}/tasks/{taskId}/stop`     | `DELETE /api/sessions/{sessionId}/tasks/{taskId}`           |

- Who may use each one and what it does have not changed, from this computer or from a device on your Wi-Fi.
- Reading one relay message, or its trace, now names its id `messageId` in the API document, as the delivery status already did.
- An agent whose file names it by an id DorkOS didn't make now gets one DorkOS made, written into its file once. DorkOS changes the id, notes the old one, and adds a face only if the file had none. Everything else you wrote stays, and the agent's activity says why.
- Its chats, schedules, permissions, connections, sign-ins and browser profile move with it. Two kinds of approval ask once more: an approval an agent gave a schedule, and a browser grant DorkOS can't check. A connection your DorkOS Cloud account manages may show as pending until its next sync. If DorkOS can't move a record that keeps the agent's settings narrow, it keeps to what you set and its own file can't loosen it until the next start, and nothing in its file changes. A deny rule you wrote for its old name still applies.
- If the file DorkOS uses to tell agents apart goes missing or can't be read after an agent got a new id, DorkOS makes no new one: some agents and connections pause, and the Inbox names the file to restore. Before that, DorkOS just writes the file again (DOR-5604).
- Some API paths changed name; the app and CLI are updated. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                    | Now                                              |
  | ----------------------------------------- | ------------------------------------------------ |
  | `POST /api/devices/sign-out-all`          | `DELETE /api/devices/sessions`                   |
  | `POST /api/session-relay/passkeys/finish` | `POST /api/session-relay/passkeys/registrations` |

- Who may use each one, and what waits for you to confirm it's you, has not changed. A device on your network is refused the same ones as before.
- Your signed-in devices, a hub's linked computers and an agent's chats on a linked computer now come a page at a time. Pass `nextCursor` back as `cursor` for the next page. The app reads every page, so it still shows them all.
- A chat route change that lets more people outside reach an agent still asks you to confirm it's you. In the API it now has its own address, and the app uses it for you. Moving a chat to another agent asks too, as before.
- Every other chat route change still happens at once, and now meets the same permission check an agent's chat route tool does.
- An agent can still ask for a wider chat route. It goes on your card, as before.
- On Codex, OpenCode and Doe, a DorkOS tool that needs your yes now waits for your answer, instead of telling the agent to check back later.
- Reading a canvas document now goes through the same door as DorkOS's other actions: its events, one event's receipt, its routes, its waiting work and its file saves. Each caller gets the same answer as before, and an agent still reads only its own documents.
- The API document now lists these reads with their own names, so a program can call them by name.
- When you confirm a new Claude account, agents aren't moved to it on their own until you turn on "Move agents here automatically" for it in Settings → Runtimes (DOR-3418).
- A signed-out Claude account in Settings → Runtimes now says "Signed out" and how many agents wait on it, with **Sign in again** where its usage bars were. Tap the count to see which agents. The sign-in banner names them too. (DOR-3115)
- An agent in a room now moves to another account by the same rule every other kind of agent work follows. It moves when its account is out of usage or signed out, and the room says why: "Claude5 is signed out, so Atlas is continuing on Claude3." It no longer moves early when its account is only nearly out, so its conversation stays in one chat for longer. It moves onto your main sign-in only if you turned on "Let agents use your main sign-in" in Settings → Runtimes. (DOR-5190)
- The address the app uses to copy text from a watched agent browser now names a thing instead of an action. The app already uses the new one, and nothing else can call it.

  | Before                                      | Now                                           |
  | ------------------------------------------- | --------------------------------------------- |
  | `POST /api/browser-viewers/{viewerId}/copy` | `POST /api/browser-viewers/{viewerId}/copies` |

- Who may use it and what it does have not changed. It still works only for the owner, on this computer.
- A tab left open from before the update can't copy from a watched browser. Reload it.
- When an agent in a room is on an account that is out of usage or signed out, its turn now goes on in a new chat on another account, the same way every other kind of agent work does. The new chat starts with a summary of the old one and links back to it. The room still gets one line saying the agent moved, and it never repeats that line after a restart. (DOR-5190)
- When an agent's chat moved to a new chat because its account ran out, work sent to the old chat now goes to the new one, so the work stays in one place. The agent that sent it is told where it went. (DOR-5190)
- Three API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                                  | Now                                                      |
  | ------------------------------------------------------- | -------------------------------------------------------- |
  | `POST /api/agents/resolve`                              | `POST /api/agents/lookups`                               |
  | `POST /api/runtimes/{type}/credential/check`            | `POST /api/runtimes/{type}/credential/checks`            |
  | `POST /api/runtimes/opencode/provider/credential/check` | `POST /api/runtimes/opencode/provider/credential/checks` |

- Who may use each one and what it does have not changed. Trying a key still works only at this computer and saves nothing.
- A tab left open from before the update can't look up agents by folder or test a key. Reload it.
- When the account a chat runs on is out of usage, your next message there no longer starts a turn that is sure to fail. Your words go back in the message box, and the chat shows the choices you already know: continue on another account, or wait for this one. Once the account resets, your messages go through again. (DOR-5190)
- The API says "network" for a device on your network. A refusal there is `not_from_network`, the sign-in paths are `/api/network-sign-in/start` and `/api/network-sign-in/finish`, and a device signed in there is listed with the route `lan`. The names before them are gone. Only a script you wrote against the old names needs a change. If DorkOS was open on another device during the update, reload it there. (DOR-5598)
- Twelve addresses in the DorkOS API now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                                           | Now                                                                     |
  | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
  | `POST /api/admin/reset/prepare`                                  | `POST /api/admin/reset-tokens`                                          |
  | `POST /api/admin/reset`                                          | `POST /api/admin/resets`                                                |
  | `POST /api/cloud/seats/{seatId}/release`                         | `DELETE /api/cloud/seats/{seatId}/assignment`                           |
  | `GET /api/cloud/communities/sign-in`                             | `GET /api/cloud/communities/sign-in-hosts`                              |
  | `POST /api/extensions/{id}/forward/pending/{pendingId}/decline`  | `DELETE /api/extensions/{id}/forward/pending/{pendingId}`               |
  | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read` | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read-cursor` |
  | `POST /api/files/copy`                                           | `POST /api/files/copies`                                                |
  | `POST /api/relay/adapters/reload`                                | `POST /api/relay/adapters/reloads`                                      |
  | `POST /api/relay/bindings/{id}/test`                             | `POST /api/relay/bindings/{id}/tests`                                   |
  | `POST /api/remote-access/close`                                  | `POST /api/remote-access/closures`                                      |
  | `POST /api/sign-in-landings/{id}/retry`                          | `POST /api/sign-in-landings/{id}/retries`                               |
  | `GET /api/workspaces/resolve`                                    | `GET /api/workspaces/lookup`                                            |

- Who may use each one, and what it does, have not changed. A mini app's own code still calls `api.rooms.markRead()` as before.
- A tab left open from before the update can't use these. Reload it.
- The telemetry and privacy pages, the telemetry guide and the README now show, for each way you can install DorkOS, what it sends today and what it will send next. Today nothing is sent until you say yes. Next, the builds we publish will share a few anonymous counts by default after telling you first (or asking first, in the EU, EEA, UK and Switzerland), and builds from source stay off. Nothing changes in this release (DOR-4998)
- Private package names are no longer sent as written. When install counts are on, a package from outside the public marketplaces DorkOS ships with, or one installed from a direct link, now reports a one-way hash in place of its names (DOR-4993).
- When an agent's work moves to a new chat because its account ran out or was signed out, the lines at the top of both chats now name the account it left, the one it went on, and why, rather than just "Claude Code". (DOR-5190)
- When a signed-out Claude account is signed in again, the agents that were waiting on it pick up right away, and a short note says how many did. (DOR-3115)
- Two accounts in Settings → Runtimes that are signed in to the same Claude login now say so ("Same account as …, one plan") and share one set of usage bars. (DOR-3115)
- A Docker container now asks for a setup code when you create the owner account. Run `docker logs dorkos` to read it, then sign up in your browser. Until the owner exists, the container shows only the sign-up page. Containers now use the setup code for the first sign-up. Upgrade existing containers to 0.146.0 or later.
- Privacy: when you link this computer from Settings, you now choose the name your account shows for it. It starts as a plain name like "Mac 4F2", and you can change it before linking. With `dorkos cloud login`, use `--name`. While the code waits for approval, the app shows the name it is linking as.
- Privacy: your computer's own name (like "Sam's MacBook Pro"), which often includes your name, is no longer sent to your DorkOS account when you link or when the computer checks in.
- A computer you already linked keeps a name you chose when you link it again. A name from an older version, which may be the computer's own name, is replaced with a plain one. To replace a name your account already shows, unlink, then link again from Settings with a new name.
- Privacy: linking a computer for chatting from the web now suggests a plain name too, instead of the computer's own name.
- See every event DorkOS can send, in one table on dorkos.ai/telemetry: when each is sent, its fields, and why we collect it. The table is built from the same list DorkOS checks each message against before it leaves your computer, and dorkos.ai now refuses any field that is not on that list (DOR-5001).
- Pause a connected app, leave an agent out of it, stop sharing it with every agent, take back an agent's yes, remove an app's updates for an agent, or turn writes back off from a phone on the same network as this computer, if you let that phone run agents. Giving more access still happens at this computer (DOR-4977)
- Approve a plugin update once: a mini app you already allowed, like Flow's, keeps running on the new version you approved, instead of pausing and asking again in Activity. A mini app you never allowed, one whose files changed since you allowed it, or one that asks to reach more still waits for your OK (DOR-4987)
- When Google Chrome isn't installed, the Agent browser now downloads Chromium 159. It runs on Playwright 1.65.2, a stable release, in place of the earlier test build.

### Removed

- `@dork-labs/cloud-api` no longer lets your DorkOS in the cloud serve published pages. The content host in its assignment, the call that sent a page report and the command that took a page down are gone, and a page read is no longer something that wakes it. Published pages get a home of their own in a later change. Nothing in the app used these yet, so nothing you see changes. An older service that still sends them is read safely: the content host is ignored, and a wake it names for a page reads as a cause this release does not know (DOR-5569).

### Fixed

- With agent messaging (Relay) turned off, `dorkos install`, `dorkos update` and the other marketplace commands (uninstall, list and the rest) now say the marketplace needs it and how to turn it back on. Before, they showed a bare "Not found" or claimed DorkOS was older than the command (DOR-4777)
- When the marketplace fails to start for another reason, those commands now say so and point you to the DorkOS log, instead of claiming DorkOS is older than the command (DOR-4777)
- Show a title for Doe chats, even when their first message is blank.
- Keep Codex chats visible when you open the same project through a symlink.
- Keep a new or renamed chat in a project's chat list when the list reloads at the same moment (DOR-3605).
- **Cancel** on a held action says "Too late to cancel" only when the server says the action is no longer waiting. Any other failure says "Couldn't cancel. Try again." so you know the action may still run.
- If cancelling a DorkOS account link fails, the code stays on screen with a short note, instead of vanishing while DorkOS keeps waiting for it.
- When DorkOS restarts while an agent is answering in a room, the room now says so: "DorkOS restarted while Ana was working here, so Ana couldn’t finish answering." Before, the room stayed silent. You will also see this line after an update that restarts DorkOS while an agent is mid-answer. If the agent had already answered, the room adds nothing. A room line that was due when DorkOS stopped, such as one saying an agent read a question and did not reply, now appears after the restart instead of being lost.
- An agent you remove from a room no longer starts on a message it was just about to answer there.
- When you stop a Codex agent's background command, pause the chat or quit DorkOS, the processes that command started now stop too (DOR-3844)
- Stop now stops an agent that was just starting, before it does any work.
- When you stop a room while an agent is still working in its own chat on something the room handed off, the room now says that work is still going and links the chat to stop it (DOR-5563)
- DorkOS now reads an agent's shell commands more the way the shell itself does before they run.
- A room sends to a Telegram or Slack chat only while that chat is connected to it.
- A paused Telegram or Slack chat no longer shows an agent as typing.
- An agent's notice skips a chat that was disconnected from its room and goes to its latest connected chat.
- A few kinds of saved key no longer act as the owner on canvas documents. A key for your account can still read a document, but it can't change one. A change made at this computer with no sign-in now asks for your password once, as in rooms.
- DorkOS now checks an agent's shell command from the folder that command runs in.
- An agent's shell command with a very long word in it, or a path that runs through a file, is no longer stopped as one DorkOS couldn't check.
- An agent's shell command that writes to a file named with `$(date …)`, `$(basename …)` or `$(mktemp …)` now runs when DorkOS can tell where the file goes, instead of being stopped.
- After a restart, a chat that was waiting on you says so and waits for your next message.
- In a new chat, "Working…" now goes away as soon as the first reply arrives.
- An older MCP key no longer opens rooms. To use room tools from another app, create a personal API key in Settings.
- Letting a chat connection answer more group messages, or turning one of its group channels on, now asks you to confirm it's you, as opening its direct messages does. An agent's request goes on your card. Answering fewer messages, or turning a channel off, still happens at once.
- When an agent hands you its browser to sign in, the sign-in window now opens even if the agent's window is slow to close. Before, on a busy Mac it could fail with "The browser is still closing". If you press Disconnect or Take over while it waits, your choice wins and no sign-in window opens.
- When an agent's account runs out, DorkOS moves the work only to another account that bills its own plan. It no longer picks an account folder whose settings name an API key, a key helper or another endpoint, since those charge per use. When the agent's own folder sets an API key, the work stays where it is. (DOR-3248)
- When Flow decides which accounts agents may use, an agent or an incoming message that names your main sign-in is now refused unless you turned on "Let agents use your main sign-in" in Settings → Runtimes. Before, Flow's answer alone could put that work on your main sign-in.
- Changing an existing chat route can no longer change which connection it belongs to, or what kind of chat it is.
- When an agent asks to widen a chat route, your card now names the route's agent and chat.
- A chat route that changes while its room channel is being set up, or before the channel is turned off, is no longer changed further.
- An agent that got a new id keeps every limit you set, its pending check and its Relay deny rules, even when the file DorkOS uses to tell agents apart is missing or replaced on a later start. DorkOS no longer makes that file again once agents depend on it. The Inbox notice says what is paused and where the file goes. (DOR-5632)
- If two records claim the same agent's id, both agents keep only default settings until someone helps, any limit you set under the old id still applies to both, and the Inbox lists both agents' folders. (DOR-5632)
- Agents in a room can edit their own copy of the room's files again. The room's shared files stay read-only to them.
- The shell command check reads arithmetic the way bash does. A quoted `))` no longer ends `$((…))` or `((…))` early, a command inside arithmetic is read as a command, and old-style `$[…]` is read as arithmetic.
- A redirect to a wildcard that matches nothing now names the file bash creates, and a file name built with `$[…]` counts as worked out by the shell.
- DorkOS now reads a marketplace you added from a folder on your computer only when that folder is inside the folders DorkOS may use. If one stops loading, move it there. Your personal marketplace works as before.
- When an agent's marketplace install, update, uninstall or new package fails, it's told the same plain reason you'd see in the app, never a message naming folders inside DorkOS's data folder.
- Let Shape agents run on DorkOS and follow your default when the template leaves the choice open. (DOR-4381)
- Connect other apps to DorkOS tools on servers that run without Claude Code. (DOR-5485)
- See which packages an install needs and which are already installed. (DOR-4382)
- A mini app that comes with a package must keep its server code inside that package.
- Retry an OpenCode package command with the same command selection and attached files. (DOR-5639)
- See exactly what you agree to share. The "Share anonymous usage data?" card and the Privacy & Data settings tab now show an example of all three things a yes turns on: the daily ping, package installs and feature use. Before, they showed only the daily ping (DOR-4993).
- Stop OpenCode’s background process when DorkOS closes or crashes on macOS and Linux. (DOR-5259)
- See what to do when linked folders or protected files stop Codex from starting a reply (DOR-3964, DOR-3955)
- Use the agent’s **Runs on** setting for new chats from messaging connections. Replies keep the chat’s original choice.
- The shell command check reads a command run inside another one, like `$(…)`, the way bash does: inside double quotes, with parentheses inside it, and inside a heredoc that bash fills in. A `#` right after one stays part of the word.
- A `cd` inside a subshell, a `$(…)`, a pipe, a background job or another shell no longer moves the folder later commands are read from.
- A heredoc's delimiter and its closing line are read exactly as bash reads them.
- A commit message or pull request body written with `"$(cat <<'EOF' … EOF)"` still reads as plain text.
- `touch`, `tee`, `cp` and similar commands aimed at a wildcard that matches nothing now name the file bash creates.
- Some very long commands are read much faster.
- Let OpenCode commands on the experimental DorkOS computer read their chat ID from `DORKOS_SESSION_ID`.
- A mini app's ready-made browser file must be a real file inside the app's folder.
- Keep new computer chats on their assigned computer.
- A package's skills, commands and package folder must be inside the package. One that points outside it can't be approved or installed.
- Fixed managed runtime installs failing on Windows when Node.js and npm were available.
- Keep follow-up notifications in the same chat after the first message opens it.
- Keep helper cards visible in Codex chats after a turn finishes or the chat is reopened.
- OpenCode starts from the version DorkOS installs on Windows.
- The shell command check reads a command whole when one of its arguments is `$(…)`, backticks or `<(…)`, and reads `2>` as a redirect of its own.
- Keep account moves retryable from the original chat when the new chat fails to start. (DOR-1692)
- Folder checks at Codex chat startup now run without blocking the server. (DOR-3956)
- OpenCode chats now explain when helpers are off because one uses different approval rules. (DOR-4405)
- Projects open when you set the directory boundary to a filesystem root. (DOR-4792)
- Keep service notifications in the same chat after you change its permission mode. (DOR-2515)
- Keep the link to an agent's chat when it replies in a room before its chat starts streaming.
- Protect Codex and OpenCode project settings when an agent edits files. (DOR-3781)
- Show an Activity notice when a Claude Code account folder could prevent Codex from starting. (DOR-3963)
- Shut down managed OpenCode background processes with DorkOS on Windows. (DOR-5259)
- Keep agent setup files protected during folder changes. (DOR-5253)
- Fix room warnings that appeared before OpenCode checked its tools.
- Codex checks an edit before asking you to approve it. It declines if the edit changed or access is unclear. (DOR-3597)
- Keep one chat and one announcement when an extension retries a chat start.
- Count a folder’s chats across runtimes and tell agents when the total is incomplete (DOR-4481).
- Marketplace no longer installs a package that needs a newer DorkOS. It says which version the package needs, before any Install button, approval card or password prompt. (DOR-4254)
- Update checks no longer offer a version your DorkOS can't run. The app, `dorkos update` and `dorkos marketplace outdated` say which DorkOS version that update needs. (DOR-4254)
- Show recorded helpers when you open an imported Codex chat.
- An agent that asks to install, update or remove a package, or to create one, can now take its request back when it no longer needs it, so old requests stop piling up for you to answer (DOR-4965).
- Watch a mini app’s chat while it opens. Stop stays pending until the computer confirms.
- Start a to-do in your Direct chat before you send your first message.
- Ask you to resend if your model or account changes while Codex prepares a new chat.
- OpenCode keeps your saved model when credits suggest a replacement for a one-time choice. If you pick another model while the suggestion is loading, DorkOS asks you to resend.
- If you change the saved model while OpenCode prepares your first message, DorkOS asks you to resend.
- Reopening a chat now shows your saved model even if an earlier message suggested another one.
- On a phone, the sharing question now fits the screen. The sample of what is sent wraps long lines instead of cutting them off, and the two buttons sit in line with the text above them (DOR-4993)
- Codex keeps your saved model when you choose another for one message. A credits suggestion can no longer overwrite a newer choice.
- Claude Code keeps your saved model when you pick another for one message. If you change models while DorkOS credits suggest a replacement, your latest choice wins.
- Fix a scheduled task starting after you stop it during setup.
- Fix to-dos assigned by an agent failing to start in their own chat.
- A chat read from another computer shows each of its messages with the labels that computer may set, and no others.
- **Sync now finishes even while a package install is waiting for you to allow its hooks.** It used to hang, sometimes for hours, until somebody answered that card. Now it syncs everything else straight away and lists the waiting package, and the package's hooks are added once you allow them.
- Agents searching the marketplace (`marketplace_search`) now find a package by any of its categories, not only its first, and still by the old single category. The category filter ignores case, and results show each package's full category list and its type from the marketplace's `dorkos.json` (DOR-4255).
- Save the chat for a new **Run now** task before it can pause for approval.
- Fix hook approvals for project folders with spaces in their names.
- Keep the approval limit you chose for a new chat when its settings refresh fails (DOR-1692).
- Keep a helper’s final status and follow-up reply visible when older chat history arrives late.
- Restore saved OpenCode chats in the list after DorkOS restarts, even if you haven’t opened a chat yet.
- Show Codex usage and limits under the account that ran each turn.
- Keep your chosen approval limit when a chat gets a new ID or a room chat recovers. If an active reply delays the change, the next turn uses it (DOR-1692).
- Turning telemetry off now takes effect right away, without a restart. The daily check-in, install counts, crash reports and AI run summaries used to keep sending until DorkOS restarted. (DOR-4406)
- Agents that read your settings now see which telemetry choices are really on, including when `DO_NOT_TRACK` turns them all off. (DOR-4406)
- Refresh usage for the Codex account running a chat while the reply is still in progress (DOR-3170)
- Let Codex open approved skills installed in its Home and read the resources those skills list (DOR-4710).
- Keep Relay messages flowing when its routing file briefly disappears during an edit.
- Agents working in a folder that isn't a git repo no longer get a "not a git repo" note at the top of every message.
- The order of the notes at the top of an agent's message is now checked by a test, so it won't change without notice.

### Security

- Your DorkOS in the cloud now removes the hosted front door's own two cookies from every request and every live connection before anything on it reads them, so no route, extension or sign-in code can see, log or pass them on. The front door already removes them on its side; this is a second guard. Nothing you see changes (DOR-5573).
- The DorkOS Publish contract now refuses a file path that isn't well-formed text. It also states that answers carrying a page's link or password are never cached, and how a version's download is served so a browser never runs it. A test now checks that a refusal reads the same for your own page, someone else's and a missing one (DOR-5568).
- A Claude folder you told DorkOS never to use stays off limits when it is reached through a link to it, and DorkOS no longer checks its sign-in in the background (DOR-3418).
- OpenCode now declines folder searches that include private environment files. You can still search a nearby file or subfolder. (DOR-3782)
- Agents no longer see your computer's name. It often holds a person's name, and it went to the model with every message. Agents still know which kind of computer they run on. This applies to new chats; earlier chats keep what they were already sent (DOR-5654).

## [0.144.1] - 2026-11-30

### Fixed

- When you press Stop in a room, the agent now stops. Before, if you pressed Stop just as the agent was getting ready to answer, it could still start its answer a moment later in its own chat and do that work. The room stayed quiet, so you might not have noticed. (DOR-5555)

## [0.144.0] - 2026-11-30

> **This release removes or changes something you may rely on.** Read the notes below before you update.

### Note for people upgrading

- If a script or the command line starts getting "did not accept your API key", check that it sends a working key as `Authorization: Bearer <key>`. Make a new key in Settings, under Login & security, if you need one. (DOR-5313)

### Added

- A script an agent runs can check who sent a message to its chat, instead of trusting the message's words. `dorkos call chat.view_received_message --input '{"messageId":"…"}'` (or `GET /api/chat-messages/{messageId}`) answers one message sent to the calling chat, with the sending agent's id as DorkOS recorded it. Only the chat's own turn can ask; every other caller is refused, and an id that isn't a message to that chat reads as not found (DOR-3040).
- Your API keys are now programs, and you can manage them through the DorkOS API at `/api/programs`: make one, list them, rename one, set what it may do, or revoke it. A new key is shown once, when you make it, and never again. Making a key, or giving one more power, asks you to confirm it's you first. (DOR-5313)
- `dorkos program list` shows your programs and what each may do. It only lists: making, changing and revoking go through the API. (DOR-5313)
- Settings → Login & security now lists your programs: each API key, its level and which chats it may read. Make one there (its key is shown once), or open one to rename it, change its level or reach, turn on **Trust its words**, or revoke it. Giving a program more asks you to confirm it's you first. (DOR-5313)
- If you had API keys before programs, the Inbox names them until you set what each may read. To keep one reaching all chats, open it and save. (DOR-5313)
- A session running outside DorkOS can now claim a ticket or pull request with its own program key, so your other sessions see it is taken. Make a program in Settings → Login & security → Programs and start the session with `DORKOS_API_KEY` set to its key. Then run `dorkos call work-claims.create_program_claim --input '{"ref":"DOR-1234"}'`. A claim is a heads-up, not a lock on the work: an agent's chat can hold the same ticket, and a session that never claims isn't stopped. It ends when you release it, two hours after the session's last call, or as soon as you revoke the program. (DOR-5463)
- `dorkos call work-graph.work_item_chats` now lists programs beside chats. You see each program's name and what it said it is doing. Agents see only the days. (DOR-5463)
- When an agent's chat claims a ticket, it is now told who else holds it (another agent's chat or a program key), without being blocked. (DOR-5463)

### Changed

- A widget button clicked while the agent is still replying now waits for the reply to finish, for up to five minutes, instead of failing with "Wait for the reply to finish". A click that waits longer than that is dropped, so it never runs against a later reply (DOR-5215).
- With login off, a request that sends an API key must now send a working one, as `Authorization: Bearer <key>`. A key DorkOS can't use (one you revoked or turned off, one that expired, one it never made), a key sent in an `X-Api-Key` header, another scheme such as `Token`, or a malformed value now gets 401 instead of being treated as you. (DOR-5313)
- With login off, a script with a working key is now a program, not you, so it no longer sees what only you see, such as owner-only updates on the live event stream. (DOR-5313)
- The audit log now names the program when a script calls with one of your API keys, instead of recording the call as yours. (DOR-5313)
- Four reads the app's screens use now come from the same place as DorkOS's other reads: the Inbox, the list of mini apps, the mini apps waiting to be allowed together, and whether network access is on. Their addresses and answers are the same, and so is who may read them. The network access read was missing from the API document before.
- In the API document, the read of mini apps waiting together has a new operation name: `extensions.listApprovalSets` is now `extensions.list_approval_sets`. A generated client needs regenerating.
- Ten more API addresses now name a thing instead of an action. Saying yes or no to a request now goes to one address, with your answer in the body. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                                     | Now                                                                                                     |
  | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
  | `POST /api/approvals/{id}/grant`                           | `POST /api/approvals/{id}/decision` with `{ "answer": "once" }` or `{ "answer": "always" }`             |
  | `POST /api/approvals/{id}/deny`                            | `POST /api/approvals/{id}/decision` with `{ "answer": "deny" }` and an optional `"reason"`              |
  | `POST /api/devices/sign-in-requests/{id}/approve`          | `POST /api/devices/sign-in-requests/{id}/decision` with `{ "answer": "approve" }` and the passkey check |
  | `POST /api/devices/sign-in-requests/{id}/decline`          | `POST /api/devices/sign-in-requests/{id}/decision` with `{ "answer": "decline" }`                       |
  | `POST /api/canvas/docs/{id}/routes/{routeId}/approve`      | `PUT /api/canvas/docs/{id}/routes/{routeId}/grant`                                                      |
  | `POST /api/canvas/docs/{id}/routes/{routeId}/revoke`       | `DELETE /api/canvas/docs/{id}/routes/{routeId}/grant`                                                   |
  | `POST /api/canvas/docs/{id}/work/{batchId}/clear`          | `PATCH /api/canvas/docs/{id}/work/{batchId}` with `{ "status": "set-aside" }`                           |
  | `POST /api/connectors/mini-app-access/{approvalId}/revoke` | `DELETE /api/connectors/mini-app-access/{approvalId}`                                                   |
  | `POST /api/connectors/access-changes/{changeId}/undo`      | `POST /api/connectors/access-changes/{changeId}/reversal`                                               |
  | `POST /api/permissions/history/{eventId}/undo`             | `POST /api/permissions/history/{eventId}/reversal`                                                      |

- A decision with no answer, or an answer the address does not take, is refused and changes nothing. Who may use each one, and what it does, has not changed. `dorkos permissions undo` uses the new address. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- Cancelling an agent's held action keeps its address, `POST /api/connectors/holds/{holdId}/cancel`, for now. It moves once an app tab left open from before a server update has been reloaded.
- Answering what a chat is waiting on now goes through one API address. The body says which kind of answer it is, in `kind`. The app and the desktop app already use it. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                       | Now                                                                         |
  | -------------------------------------------- | --------------------------------------------------------------------------- |
  | `POST /api/sessions/{id}/approve`            | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "approve" }`       |
  | `POST /api/sessions/{id}/deny`               | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "deny" }`          |
  | `POST /api/sessions/{id}/batch-approve`      | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "approve-batch" }` |
  | `POST /api/sessions/{id}/batch-deny`         | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "deny-batch" }`    |
  | `POST /api/sessions/{id}/submit-answers`     | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "answer" }`        |
  | `POST /api/sessions/{id}/submit-elicitation` | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "elicitation" }`   |

- Each answer keeps its other fields and its checks. A body that mixes two kinds is refused.
- Stopping a chat, stopping one of its background tasks, and reading its waiting messages now work only for a person. An agent, or a program sending its own key, is told only a person can do this. An agent that tries is told to stop the other chat with its chat stop tool instead.
- In the API document, every chat address names its chat as `sessionId`. The addresses themselves did not change. A client built from the document needs rebuilding.
- When DorkOS restarts in the middle of a Claude Code reply in a chat, the agent now carries on with that work once DorkOS is back. It first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. Other runtimes still stop and say so. (DOR-5229)
- An agent's message sent through the DorkOS API now keeps to the limit on running chats. When the computer is already running as many chats as it allows, the message waits for a free slot and then runs, where before it started anyway. A message from an agent to a paused agent also waits until that agent is resumed, where before it failed and had to be sent again. If DorkOS restarts while such a message waits, it is kept and runs once. Your own messages still go straight in, and a paused agent still tells you it is paused. One new limit: a single message can be at most 200,000 characters (a very long pasted log can pass that). A longer one is not sent; DorkOS says so, and your words stay in the box so you can shorten them. The same goes for any message DorkOS turns away: the box no longer empties. (DOR-5510)
- Seventeen more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                               | Now                                                         |
  | ---------------------------------------------------- | ----------------------------------------------------------- |
  | `POST /api/extensions/{id}/enable`                   | `PUT /api/extensions/{id}/enabled`                          |
  | `POST /api/extensions/{id}/disable`                  | `DELETE /api/extensions/{id}/enabled`                       |
  | `POST /api/extensions/{id}/approve`                  | `PUT /api/extensions/{id}/run-approval`                     |
  | `POST /api/extensions/{id}/revoke`                   | `DELETE /api/extensions/{id}/run-approval`                  |
  | `POST /api/extensions/{id}/remove`                   | `DELETE /api/extensions/{id}/installation`                  |
  | `POST /api/extensions/reload`                        | `POST /api/extensions/rescans`                              |
  | `POST /api/connectors/reconciliation/apply`          | `POST /api/connectors/reconciliation/revisions`             |
  | `POST /api/relay/adapters/{id}/enable`               | `PUT /api/relay/adapters/{id}/enabled`                      |
  | `POST /api/relay/adapters/{id}/disable`              | `DELETE /api/relay/adapters/{id}/enabled`                   |
  | `POST /api/relay/adapters/test`                      | `POST /api/relay/adapters/config-tests`                     |
  | `POST /api/relay/bindings/{id}/move`                 | `PATCH /api/relay/bindings/{id}` with only `{ "agentId" }`  |
  | `POST /api/relay/unclaimed-chats/{id}/claim`         | `POST /api/relay/unclaimed-chats/{id}/binding`              |
  | `POST /api/runtimes/claude-code/accounts/{id}/probe` | `POST /api/runtimes/claude-code/accounts/{id}/usage-checks` |
  | `POST /api/runtimes/claude-code/signins/{id}/accept` | `PUT /api/runtimes/claude-code/signins/{id}/confirmation`   |
  | `POST /api/runtimes/opencode/openrouter/oauth/start` | `POST /api/runtimes/opencode/openrouter/oauth-flows`        |
  | `POST /api/tunnel/start`                             | `PUT /api/tunnel`                                           |
  | `POST /api/tunnel/stop`                              | `DELETE /api/tunnel`                                        |

- Moving a chat to another agent now goes through the same address as changing the chat's other settings. Send `agentId` on its own: sent with any other setting, it is refused. A move still waits for you to confirm it's you.
- Who may use each one, what it does, and what waits for you to confirm it's you have not changed. A device on your Wi-Fi is refused the same ones as before. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- A tab left open from before the update says the action failed. Reload it to use the new addresses.
- When DorkOS restarts in the middle of a Codex reply in a chat, the agent now carries on with that work once DorkOS is back. It picks up the same conversation and first checks what it had already done, so a step that was cut off is checked before it runs again. Before, the reply stopped and waited for you to send a message. (DOR-5225)
- Removing a package source now has one address: `DELETE /api/marketplace/sources?name=<name>`. The old `DELETE /api/marketplace/sources/<name>` is gone and answers "not found". The app and the `dorkos marketplace remove` command already use the new one. If a script of yours removes sources, change that call.
- The DorkOS agent card for A2A now has one address: `/.well-known/agent-card.json`, the one the A2A standard names. The older `/.well-known/agent.json` address no longer answers. If you point an A2A client at DorkOS, use `/.well-known/agent-card.json`.
- Eleven more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                              | Now                                                      |
  | --------------------------------------------------- | -------------------------------------------------------- |
  | `POST /api/cloud/link/start`                        | `POST /api/cloud/link-flows`                             |
  | `GET /api/cloud/link/status`                        | `GET /api/cloud/account-link`                            |
  | `POST /api/cloud/link/check`                        | `POST /api/cloud/account-link/checks`                    |
  | `POST /api/cloud/unlink`                            | `DELETE /api/cloud/account-link`                         |
  | `POST /api/cloud/account/export`                    | `POST /api/cloud/account/exports`                        |
  | `POST /api/cloud/communities/{communityId}/restore` | `POST /api/cloud/communities/{communityId}/restorations` |
  | `POST /api/cloud/communities/moves/{moveId}/upload` | `PUT /api/cloud/communities/moves/{moveId}/file`         |
  | `POST /api/local-browser/open`                      | `POST /api/local-browser/windows`                        |
  | `POST /api/local-browser/sign-in`                   | `POST /api/local-browser/sign-in-window`                 |
  | `POST /api/local-browser/sign-in/done`              | `DELETE /api/local-browser/sign-in-window`               |
  | `POST /api/local-browser/handoff/stop`              | `DELETE /api/local-browser/handoff`                      |

- Who may use each one, what it does, and what waits for you to confirm it's you have not changed. A device on your Wi-Fi is refused the same ones as before. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- A tab left open from before the update says the action failed. Reload it to use the new addresses.
- Apps that connect to DorkOS over MCP now need the local token to look up an agent with `get_agent`. Before, it worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS. `get_agent` now also answers like `agent.current`.
- API keys you had before this update keep reaching all your chats, at the lowest level, until you set what each one may read. (DOR-5313)
- With login off, a script that sends an API key no longer counts as you on pages only you may see, such as the controls for this computer's browser and for an agent computer. (DOR-5313)
- Ten lists in the DorkOS API now come a page at a time: scheduled tasks (`GET /api/tasks`) and their runs (`GET /api/tasks/runs`), to-dos (`GET /api/todos`), agents' promises (`GET /api/todo-promises`), the folders in a folder (`GET /api/directory`), slash commands (`GET /api/commands`), the team (`GET /api/team`), projects (`GET /api/projects`), the checkouts on disk (`GET /api/workspaces/disk-checkouts`) and the schedules and heartbeats that cannot wake (`GET /api/heartbeats/wakers-off`). The app reads every page and shows each list in the same order as before.
- If you call these lists from your own scripts: each answer now carries `nextCursor`. Send it back as `cursor`, with the same filters, to get the next page; it is `null` on the last one. `limit` sets the page size, 1 to 200, and is 50 when left out. Scheduled tasks used to come back as a bare list; they now come in `tasks`. Runs now come in `runs`, and `offset` is refused: page with `cursor`. For to-dos and promises, `limit` is now the page size, not the most the whole list holds.
- `dorkos task list` reads every page for you, and `dorkos task runs --limit` follows pages until it has that many.
- Something added or removed while you read the pages can show up twice or be skipped. Runs go newest first, so a run that starts while you read is never repeated.
- A cursor from another list, or one read with other filters, is refused with a clear message instead of starting over. A cursor for runs works only for the caller it was given to, since an agent reads only its own schedules' runs.
- Apps that connect to DorkOS over MCP now need the local token to list chat connections with `relay_list_adapters`. Before, it worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
- Six reads about your DorkOS account now come from the same place as DorkOS's other reads: whether this computer is linked, the plan, usage, the plan suggestion, what you can buy, and whether a space's web address is free. Their addresses and answers are the same, and so is who may read them. Five of them were missing from the API document before.
- In the API document, two of these reads have new operation names: `cloud.getStatus` is now `cloud.link_summary` and `cloud.getOffers` is now `cloud.offers`. A generated client needs regenerating.
- When the usage read is asked for an unknown grouping, or the web-address check is given an address that isn't valid, the answer is still a 400 with the same code and sentence. It no longer lists each problem field by field, because the new home for these reads can't send that list beside a fixed sentence yet.
- Four more lists in the DorkOS API now come a page at a time: approvals waiting on you (`GET /api/approvals/pending`), declined hook requests (`GET /api/approvals/declined-hooks`), browser profiles (`GET /api/local-browser/profiles`) and a canvas document's unfinished work (`GET /api/canvas/docs/{id}/work`). The app reads every page and shows each list in the same order as before.
- If a script of yours reads waiting approvals: each answer now carries `nextCursor`. Send it back as `cursor` to get the next page; it is `null` on the last one. `limit` sets the page size, 1 to 200 (1 to 50 for a document's work), and is 50 when left out.
- The declined hook history used to stop at the latest 100. It now reaches back to the first decline, newest first.
- A cursor from another list, or one this list never gave, is refused with a clear message instead of starting over.
- Making a new folder in the folder picker, and the report of where remote access stands, now come from the same place as DorkOS's other actions and reads. Their addresses and answers are the same. Both are now listed in the internal part of the API document.
- Only a person can make a folder now. An agent, or an API key while login is on, is told no. Before, any caller could.
- Making a folder with no request body at all now names the two missing fields, as an empty body always did.
- When you message an agent in a room while it is busy, your message now waits its turn instead of being tried again and again. The agent answers it as soon as it is free, in the order the messages came in, and the room no longer posts "it will answer when it's free" or "send it again". The room only says something if the agent stays busy for too long. If many messages pile up while it waits, it answers the newest ones and still reads the rest. A message you send right after pressing Stop waits until the stopped turn has really ended, then gets its answer. (DOR-5532)
- When you try something from a phone or laptop on your Wi-Fi that only works at the computer running DorkOS, such as controlling its browser, the app now says to do it at that computer, and the browser panel shows the same "use DorkOS on this computer" note it showed before. Nothing you can do from Wi-Fi changed.
- Apps that connect to DorkOS over MCP now need the local token to read a message's delivery trace with `relay_get_trace`. Before, it worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
- Three more lists in the DorkOS API now come a page at a time: the access changes agents made on your apps (`GET /api/connectors/access-changes`), and, for scripts that use a personal API key, the accounts an agent may use (`GET /api/connectors/accessible`) and one account's operations (`GET /api/connectors/accessible/{connectionId}/operations`).
- Each answer now carries `nextCursor`. Send it back as `cursor` to get the next page; it is `null` on the last one. `limit` sets the page size, 1 to 200, and is 50 when left out. Before, a script got every account and every operation in one answer.
- In the generated API client, those two API key reads are now named `connectors.listAccessible` and `connectors.listAccessibleOperations` (they were `connectors.getAccessible` and `connectors.getAccessibleOperations`).
- `dorkos connections list` and `dorkos connections schema` read every page, so they still show the whole list.
- A cursor from another list, or from another agent's list, is refused with a clear message instead of starting over.
- Your list of connected accounts, one account's details, disconnecting an account and pausing one all work as before, with the same answers and messages. They now run the one owner check every other connections action runs.
- These four can also be called by their action name through the API's general "run an action" address. Only you can use them there too; an agent or a program is still refused.
- Disconnecting and pausing now add a line to the activity log.
- Apps that connect to DorkOS over MCP now need the local token to read the agent directory with `mesh_list`, `mesh_inspect`, `mesh_query_topology` and `mesh_status`. Before, they worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
- "API keys" in Login & security is now "Programs", and every pointer to it says so, including what an app on another device is told when its key is missing. `dorkos program list` sends you there to make or change one. Each row still shows when a remote tool last used the key and when it expires. (DOR-5313)
- Five reads about your chat apps now come from the same place as DorkOS's other reads: the list of chat connections, the kinds you can set up, one connection, the list of chat routes, and one chat route. Their addresses, answers and readers are the same. Two of them were missing from the API document before.
- In the API document, these reads have new operation names: `relay.listAdapters` is now `relay.list_connections`, `relay.listAdaptersCatalog` is now `relay.list_connection_kinds` and `relay.listBindings` is now `relay.list_chat_routes`. A generated client needs regenerating.
- The API document now lists `queuedMessages` in a connection's status, as the answer already carries it.
- With chat apps turned off, these five addresses now answer that they aren't on this computer, still with a 404.
- Marking your Inbox read, adding or removing a device for push notifications, sending a crash report and checking whether a dev server is running all work as before, from Wi-Fi too, with the same answers and messages. They now go through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused on these four actions, with a clear refusal that its permissions block them. Before, it got a different refusal on some and could still send a crash report or check a port.
- Apps that connect to DorkOS over MCP now need the local token to read your mini apps with `list_extensions` and `get_extension_errors`. Before, they worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
- Apps that connect to DorkOS over MCP now need the local token to list message endpoints with `relay_list_endpoints` and chat routes with `binding_list`. Before, they worked without one. If your app gets a refusal, send the token as `Authorization: Bearer <token>`. You can copy it from Settings → Advanced → Tools → Connect other apps to DorkOS.
- When an account runs out of usage and DorkOS resumes a chat by itself after the reset, the resume now waits its turn if the computer is already running as many chats as it allows, then starts on its own. Before, it tried again every minute. If DorkOS restarts while it waits, the resume is kept and runs once. If you continue or cancel the chat first, the waiting resume is dropped. (DOR-5511)

### Removed

- A DorkOS tab left open since before version 0.141.0 no longer gets its own special message when you confirm something there. It gets the same message as every other tab. If confirming in a very old tab doesn't work, reload the tab.
- If you call the "Confirm it's you" routes (`/api/step-up/...`) from your own scripts: a refusal is now always a standard problem document, with the code `stale_sign_in` or `stale_page`. The old `{ error, code: 'extension-risk', stale }` answer is gone.
- Making a program has no expiry choice; the old API key form offered one. A key made before keeps its expiry, shown on its row. Revoke a program when you no longer need it. (DOR-5313)
- Rows no longer show a key's first characters; tell programs apart by name. (DOR-5313)

### Fixed

- An approval answered late, a browser handed back, a finished sign-in, a widget click and a to-do's turn are no longer lost when DorkOS restarts before the agent starts on them, and none of them starts the agent twice (DOR-5215).
- Behind a tunnel that asks for a password, your browser's tunnel sign-in no longer counts as a script. You can now do the things only you can do, such as changing settings or answering a "Confirm it's you" prompt. (DOR-5313)
- A message you send from the web that has to wait for a free slot is now kept if DorkOS restarts while it waits. It runs once a slot frees, with the words you sent. Before, a restart while it waited lost the message. (DOR-5505)
- A browser tab left open while DorkOS updates no longer saves anything with its old code. It asks you to reload first, so a button can't report something that didn't happen, like "Too late to cancel".
- When you answer a question from an agent, your answer now reaches it exactly as you typed it. Before, an answer to a pick-several question that looked like a list in square brackets, such as `["a","b"]`, was rewritten to `a, b` first.
- An agent asking about another agent no longer gets that agent's private settings. Looking up one agent (`GET /api/mesh/agents/{id}`), the agents it can reach (`GET /api/mesh/agents/{id}/access`) and the list of agent folders (`GET /api/mesh/agents/paths`) now leave out another agent's instructions, permissions, MCP servers, workspace and folder when an agent asks, as the agent list already did. An agent's own directory tools (`mesh_list`, `mesh_inspect`, `mesh_query_topology`, `mesh_status`, and the agents `mesh_discover` and `mesh_register` report) follow the same rule, and so do the `dorkos://agents` resources, in a chat and over `/mcp`, and an agent that reaches its folder through a shortcut still counts as itself. You, and an agent reading about itself, still see everything.
- A room message waiting for a busy agent is no longer lost if DorkOS restarts. The agent still answers it once it is free. (DOR-5532)

## [0.143.0] - 2026-11-28

> DorkOS 0.143.0 adds links that open any chat, message or agent, and shows what each chat led to. When your computer is busy, new work now waits its turn instead of failing. If you call the DorkOS API from your own scripts, read the upgrade notes first.

### Note for people upgrading

- You may be signed out once after this update. If you were, DorkOS says so once. Sign in again.
- **The project `.env` file no longer reaches your agents, your hooks or the DorkOS terminal.** If you put a variable there for them, set it in the environment DorkOS starts in, such as your shell profile. Only `LOG_LEVEL` and `DO_NOT_TRACK` still work from that file.
- Your DorkOS terminal and your workspace hooks no longer see DorkOS's own settings, such as `GITHUB_TOKEN`. If a command there needs one, have your shell set it.
- **Agents can no longer use the saved logins in your home folder** for Git, GPG, Kubernetes, PostgreSQL, Vault, Terraform, the Azure CLI and Python, Rust and Ruby package uploads. So an agent's own `git push` with a saved login, `gpg`, `kubectl`, `psql` and the like can't sign in from its chats. Where a service is offered in Connections, connect it there instead.
- Always-allow rules saved in an agent's folder before this update ask you once more, until you approve them. Below Full, you may also be asked once about a workspace's local settings.
- **If you call the DorkOS API from your own scripts, update them.** The DorkOS app, the `dorkos` command and the desktop app already work with every change below. (DOR-4979, DOR-4978, DOR-4982)
  - Every error now has one shape, `application/problem+json`. Read `code` for the kind of problem and `detail` for the message. The old `error` and `message` fields are gone. Codes are now lower case with underscores, and many older codes became shared ones, such as `not_found`, `invalid_request`, `person_only` and `conflict`. Anything refused because it changed since you looked is now `412 precondition_failed`, not 409. The [API reference](https://github.com/dork-labs/dorkos/blob/main/contributing/api-reference.md#errors) lists the changed codes.
  - Most lists now come a page at a time. Send `nextCursor` back as `cursor` for the next page; it is `null` on the last one. `limit` is 1 to 200, and 50 when left out. A few answers changed shape: `GET /api/extensions`, `GET /api/relay/adapters` and `GET /api/relay/adapters/catalog` answer an object instead of a bare list, an agent's MCP servers come in `servers`, and the permission history's rows are in `entries`. The inbox's `before` and the audit record's `beforeSeq` are gone.
  - Actions only you may take, such as changing to-dos, changing files in the file browser, the work queue, registering or removing agents, and managing connected apps, now refuse any request that sends an API key or an `Authorization` header, with `person_only`. Do these in the app.
  - Each event on `GET /api/events` now arrives as `{ seq, at, type, payload }`. Read the event's data from `payload`. `GET /api/extensions/events`, `GET /api/tunnel/stream` and `GET /api/relay/stream` are gone; their news comes on `GET /api/events`.
  - A script that sent a Relay message from a `relay.human.…` address is refused. Send from another address, such as `relay.external.my-script`.
  - To make a folder you already have into an agent, use `POST /api/mesh/agents` with the folder as `path`. Scanning folders for agents is one address that streams what it finds as it goes.
  - These addresses changed. The old ones answer "not found". Some operation names in the API document changed with them, so rebuild any client you generated from it.

    | Before                                                         | Now                                                                                   |
    | -------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
    | `POST /api/agents/create`                                      | `POST /api/agents`                                                                    |
    | `POST /api/discovery/scan` and `POST /api/mesh/discover`       | `POST /api/discovery/scans`                                                           |
    | `GET /api/audit/verify`                                        | `GET /api/audit/integrity`                                                            |
    | `GET /api/documents/resolve`                                   | `GET /api/documents/lookup`                                                           |
    | `GET /api/projects/resolve`                                    | `GET /api/projects/lookup`                                                            |
    | `GET /api/workspaces/scan`                                     | `GET /api/workspaces/disk-checkouts`                                                  |
    | `GET /api/hub/computers/{computerId}/sessions/{id}/stream`     | `GET /api/hub/computers/{computerId}/sessions/{id}/events`                            |
    | `PATCH /api/notifications/{id}/read`                           | `PATCH /api/notifications/{id}` with `{ "read": true }`                               |
    | `POST /api/notifications/read-all`                             | `PATCH /api/notifications` with `{ "read": true }`                                    |
    | `POST /api/config/backups/{name}/move`                         | `PATCH /api/config/backups/{name}` with the same `{ "destination" }`                  |
    | `POST /api/tasks/runs/{id}/cancel`                             | `PATCH /api/tasks/runs/{id}` with `{ "status": "cancelled" }`                         |
    | `POST /api/sessions/{id}/continue/cancel`                      | `DELETE /api/sessions/{id}/continue`                                                  |
    | `POST /api/todo-promises/{id}/confirm`                         | `PUT /api/todo-promises/{id}/confirmation` with the same `{ "answer" }`               |
    | `POST /api/workbench/probe`                                    | `POST /api/workbench/port-checks`                                                     |
    | `POST /api/agents/{agentId}/work-queue/items/{itemId}/requeue` | `PATCH /api/agents/{agentId}/work-queue/items/{itemId}` with `{ "status": "queued" }` |
    | `PUT /api/work-queues/stop`                                    | `PUT /api/work-queues/stopped`                                                        |
    | `POST /api/harness/sync`                                       | `POST /api/harness/syncs`                                                             |
    | `POST /api/shapes/{name}/apply`                                | `POST /api/shapes/{name}/applications`                                                |
    | `POST /api/your-browser/scan`                                  | `POST /api/your-browser/profile-scans`                                                |
    | `POST /api/marketplace/packages/{name}/update`                 | `POST /api/marketplace/packages/{name}/update-checks`                                 |
    | `POST /api/marketplace/dev-links/preview`                      | `POST /api/marketplace/dev-links/previews`                                            |
    | `POST /api/marketplace/dev-links/{name}/unlink`                | `DELETE /api/marketplace/dev-links/{name}?scope=&projectPath=`                        |
    | `POST /api/marketplace/sources/{name}/refresh`                 | `POST /api/marketplace/sources/refreshes` with `{ "name" }`                           |
    | `POST /api/marketplace/sources/refresh?name=`                  | `POST /api/marketplace/sources/refreshes` with `{ "name" }`                           |
    | `POST /api/mesh/deny`                                          | `POST /api/mesh/denied`                                                               |
    | `GET /api/rooms/{id}/export`                                   | `GET /api/rooms/{id}/history`                                                         |
    | `POST /api/rooms/{id}/files/upload`                            | `POST /api/rooms/{id}/files`                                                          |
    | `POST /api/rooms/{id}/files/move`                              | `PATCH /api/rooms/{id}/files` with the same `{ "from", "to", "baseCommit" }`          |
    | `POST /api/rooms/{id}/files/delete`                            | `DELETE /api/rooms/{id}/files?path=&baseCommit=`                                      |

### Added

- **Links that open anything.** A link like `/r/dork:chat:<id>` opens that chat in DorkOS, and links to a room, a single message and an agent work the same way. Put your DorkOS address in front of one and it works from anywhere. In the desktop app, a `dorkos://` link opens it. A link to something you can't see shows "Page not found". (DOR-5046)
- **Copy a link** to a chat, a message in a room, or an agent from its menu. When an agent puts one of these links in a chat, clicking it opens the page right away. (DOR-5046)
- **See what a chat led to.** A chat that started other chats shows them as a tree in the chat list, each with its state: running, done, waiting for you or never started. A chat's header lists the pull requests it and its spin-offs opened, and an agent's profile lists the agent's. A private chat you can't open shows only as "A private chat". (DOR-4971)
- **Know what happened after a restart.** When DorkOS restarts during a reply, the chat says so in every window, and your inbox gets one note: send a message to continue, or answer what it was waiting on. A message the agent may not have read comes back to your message box as a draft, never sent twice. Messages queued behind it then run in your order. A scheduled run cut by a restart says how it ended in its run history, and you hear about it once. (DOR-5234, DOR-5212, DOR-5496, DOR-5508)
- For scripts: `GET /api/sessions/{id}/runs` lists a chat's runs: the one running now, the ones waiting behind it, and how the last one ended. (DOR-5212)

### Changed

- **Busy computers make work wait instead of failing.** When your computer is running as many agent chats as it allows, a spin-off chat, a mini app's "start work" button, a message to another agent's new chat, and messages from Telegram, Slack, webhooks or other agents now wait their turn and run when a slot frees. The agent is told it is waiting and where it is in line. A waiting message is kept if DorkOS restarts. (DOR-5214, DOR-5232, DOR-5503, DOR-5220)
- A scheduled task that comes round while DorkOS is already running as many tasks as it allows now waits for a free slot and runs, instead of being skipped. Its run history says it is waiting, and its time limit starts when it does. An agent's heartbeat waits the same way instead of skipping its check-in. (DOR-5219, DOR-5216)
- A chat a mini app starts now survives a restart before it begins. If it can never run, you get one notice naming the app and why. When a mini app is stopped, turned off or removed, a message it sent that hasn't started yet is never sent. (DOR-5232)
- Agents in a room are told to stay quieter. They hand long work to one lead chat, and the room hears when work starts, when it's blocked on a person, and when it ships. A question still gets an answer. (DOR-4469)
- To make one room stricter, paste a short set of rules into its `ROOM.md`. The rooms guide has an example to copy. (DOR-4082)
- Only members of a room can start a private message to an agent there, including from your Direct chat. Two agents no longer keep messaging each other: one asks, the other answers, and that exchange ends. (DOR-4547)
- If you've set up a DorkOS account, a message to an agent in your Direct chat gets your full power only when you send it from the app while signed in. A script or command-line tool can still send one, with the limited power a stranger's message gets. (DOR-5071)
- The switch that lets other devices open DorkOS on this computer now reads **Let devices on my network in**. It works for computers plugged in by cable too, and the app and docs say "network" instead of "Wi-Fi" for it. (DOR-5135)
- Chat and channel links your agents write show the chat's or channel's name and whether the chat is working. They open on any DorkOS address you use. (DOR-5202)
- The app picks up where it left off after a dropped connection. If it was offline only briefly, notices it missed arrive right after it reconnects.
- The activity log records more: renaming or removing a connected app, stopping sharing one, each "Confirm it's you" for an MCP server every agent gets or for paying for checks with DorkOS credits, and a program that makes a change with an API key, named as a program.
- The telemetry and privacy pages now say exactly what DorkOS does: what `DO_NOT_TRACK=1` stops and what it doesn't, that usage events, crash reports and AI run summaries pass through dorkos.ai to PostHog, and that a bare `dorkos telemetry enable` turns on crash reports too. (DOR-4994)
- When a new chat connection is saved but can't connect yet, the app still links it to your agent and asks you to check its token.
- A sign-in to an MCP server that couldn't start no longer shows the server's raw answer under Details. The plain reason is unchanged.
- Behind your own proxy, a name in `DORKOS_TRUSTED_HOSTS` must use `https`, or plain `http` at 127.0.0.1, ::1 or a private network address, to count as DorkOS's own page.
- `dorkos permissions history` shows up to 200 changes and prints the `--cursor` that reads the next, older page.
- The API document now names every operation, says how to sign in, and marks each one **Stable** or **Preview**. Its version matches the DorkOS version you run. The app's own plumbing, such as sign-in steps and settings pages, is no longer in it, so don't build on those routes.
- For mini app authors: `startWork` now answers before the chat's turn starts, so it no longer carries `warnings`. `ctx.agent.send` answers `queued` first, and `turn.started` tells you it began. A start to a paused agent is refused with `agent_paused`. The extension-seam contract is now 2.1.0. (DOR-5232, DOR-5260)

### Fixed

- Your chosen model and approval settings now stick when you send the first message in a new chat, including a new chat from a saved folder or with an agent. (DOR-1692)
- **Scheduled tasks keep running when an account runs out.** A task whose Claude account hit its weekly limit or signed out used to stop for days. Now its next run moves to another signed-in account with room, and its run history says which and why. It never moves onto DorkOS credits, your main sign-in, or an account you kept out of automatic moves. Turn on **This account only** on a task to keep it where it is. (DOR-5097)
- When an agent moves an approved scheduled task to another account, the task no longer goes back to waiting for your approval. You get a notice with Undo, and the move is in the audit log. (DOR-5097)
- Agents can start a chat on a Claude account you choose even while Flow is off or loading. To allow it, turn on **Agents may pick this account** for that account in **Settings → Runtimes**. It starts off. (DOR-5033)
- **Codex on a Mac can delete and rename folders again**, so test cleanup, `npm ci` and reinstalls work. npm and pnpm run in Codex chats, and `git` can check `~/.ssh/known_hosts`. Files that hold keys and sign-ins stay out of reach. (DOR-4358)
- Codex starts again in a worktree whose Git folder is gone, at every level, and in a folder with `* ? [ ] { }` in its path, like `site [old]`, at every level on a Mac and at Full on Linux. When Codex won't start in a folder, the message now says why. (DOR-4542)
- An agent you send to work in a project folder still knows its own skills, on Claude Code, Codex and OpenCode. On Claude Code and Codex they also show in the `/` menu, and you can run them.
- When an agent's reply comes back empty, the chat says the agent did not respond, on Codex and OpenCode as well as Claude Code.
- When a Claude Code agent's helper keeps working after the agent replies, the chat no longer shows the agent as busy, and your next message no longer waits behind it. (DOR-2698)
- When several of a Claude Code agent's helpers finish at once and you send a message, the agent's answer to their reports is no longer cut off and marked as an error. (DOR-2829)
- When a Claude Code agent's helper finishes, your next message no longer runs into the agent's report, and the report is no longer lost if the chat closes. (DOR-5490)
- After an agent ran a helper or a command and waited for it, the next message to that chat could sit for 30 seconds. In the common case it now starts right away. (DOR-3755)
- When an agent picks a helper back up, a late report from the helper's earlier run no longer makes DorkOS think it finished. (DOR-3755)
- When DorkOS closes a chat to make room for another, the agent's next turn there says a reminder it set has stopped, so it can set it again. (DOR-3755)
- A chat waiting on your answer to an approval, a question or a sign-in shows Stop when you started the turn, even after you reload the page. Stop ends the turn, and the step the card asked about shows as not run. (DOR-3202)
- A card left over from a turn that already ended no longer keeps a Stop that does nothing. (DOR-3202)
- Chats on DorkOS's own AI no longer ask for approval after you stop a turn. (DOR-3601)
- OpenCode follows the approval setting you pick for a single message. Later messages use the chat's setting.
- When DorkOS blocks a command an OpenCode agent tried, the agent hears why at once, instead of after about a minute with a generic message. (DOR-5248)
- OpenCode restarts its background process when a project gains its own plugins during a chat. The Activity feed says which folder. A reply still running in another OpenCode chat stops, and you can send it again. (DOR-4412)
- A Codex agent now knows `gh` can't sign in from its chats, and tells you when it needs GitHub instead of failing quietly.
- The browser sign-in notice no longer tells a Codex agent about browser tools it never had.
- A new agent's first chat starts, and the agent says hello, when your DorkOS folder or the agent's folder is reached through a symlink. (DOR-5117)
- A chat an agent starts by messaging another agent opens in that agent's own folder and runs as that agent, on every message and after a restart. (DOR-5209, DOR-5245)
- A spin-off chat that fails with a very long error still tells the chat that started it. Long errors are cut to about 1,000 characters. (DOR-3535)
- When an agent's room chat had moved to a fresh chat and you reopened the old one, spin-offs started there now report back to that old chat. When an agent leaves a room, or leaves and comes back, reports from work it started there come back to its old chat instead of showing as undelivered. (DOR-3753)
- A schedule set up from an old room chat now posts its updates in your direct messages with the agent, not in the room. (DOR-3753)
- When an agent answers you in a room with a private message, the room no longer says it "read this and did not reply". (DOR-4670)
- The room's line for a private message now reads like "Scout sent Atlas a private message." (DOR-4547)
- A private message to an agent in a quiet room no longer clears the 👀 from a message that arrives while the agent works. (DOR-4621)
- A private message to an agent's busy chat in a room no longer waits up to an hour. After two minutes it stops, and the sending chat shows why. (DOR-5301)
- When an agent's other chat sends a post to a room while its chat there is busy, DorkOS posts it as written after two minutes, if nothing new was said in the room since. (DOR-4252)
- When another chat asked an agent to post in a room and its room chat had stopped on a server error, the post now goes through after a restart too. (DOR-4626)
- A direct message whose agent is no longer on your team says so above the message box, before you type, with a link to add an agent. (DOR-2365)
- Pausing an agent while it answers in a room now posts one line, like "Dana paused Ana, so this turn stopped.", instead of saying it ran into a problem. (DOR-3178)
- When an agent starts a new chat about a ticket or pull request another of its chats is already working on, it gets that chat back instead of starting a second one. (DOR-3690)
- A reaction now has to be a real emoji. Flags of England, Scotland and Wales still work. (DOR-5131)
- Devices on your Tailscale network can now open DorkOS through the network switch, from anywhere. Open the address starting with `100.` from the list in Settings. (DOR-5135)
- Agents no longer see when you read a chat, a room or your inbox. (DOR-3269)
- dorkos.ai analytics no longer records what you searched for or the text of a page error. (DOR-4992)
- If you share install data, marketplace installs and updates now reach dorkos.ai. A failed install no longer sends the path or link you typed. (DOR-4988)
- If you share usage data, those events stay anonymous unless you linked your analytics to an account. (DOR-4989)
- Turning on usage data takes effect right away, not after the next restart. (DOR-5018)
- A space server no longer stalls when many people sign up at the same moment.

### Security

- Hardened protected files: agents on OpenCode can no longer change your installed packages, the `dorkos` Terminal command or DorkOS's other protected files from their shell, at any level. Agents also can't open a few more of DorkOS's own key files, or change anything in your GnuPG folder, even on Full. (DOR-5241)
- Hardened sign-in files: DorkOS protects your saved logins for Git, Kubernetes, GPG, PostgreSQL, Vault, Terraform, the Azure CLI and package uploads everywhere in your home folder, not only in an agent's own folder.
- Hardened folder settings: below Full, an agent's folder settings and a workspace's local settings allow only what a person approved, and repos with submodules are checked like any other repo. Your own Always allow keeps working. (DOR-5244)
- Rooms that keep files run nothing a member adds to them. (DOR-5246)
- Hardened connected apps: after an agent reads words from outside (the internet, downloaded or temporary files, or a room's attachments), a send through a connected app later in that turn needs your OK. Everyday commands like `git status` don't change anything.
- Hardened rooms: an agent that sees words or a reaction from someone outside your team, even ones it isn't answering, asks you before it gets more access on that turn. (DOR-4144, DOR-4148)
- Agents read names, messages and canvas documents exactly as people see them on screen. (DOR-5131, DOR-5133)
- Hardened messages from programs: DorkOS decides who a message sent through its API is from, treats one from outside DorkOS as an outsider's, and refuses an agent's message into another agent's chat. (DOR-5151, DOR-5200, DOR-5201, DOR-5243)
- An agent posts only into chats it's allowed to reach. (DOR-5235)
- Hardened owner-only controls: changing to-dos, the file browser, the work queue, registering and removing agents, MCP servers every agent gets, connected apps and your account and key settings answer only to you. Agents keep their own tools for these. (DOR-4978)
- Reading to-dos and scheduled tasks follows an agent's To-dos and Tasks permissions, and an agent sees only the runs of its own scheduled tasks and of tasks that belong to no agent. Blocking an area for agents never stops your own pages for it from loading. (DOR-4978)
- From a device on your network that you didn't let run agents, you can't give an agent a to-do or answer for its promises. You can still make, finish and reopen your own to-dos there. (DOR-4978)
- An agent that lists other agents or workspaces sees only what it needs to work with them.
- Only you can mark a file's changes as reviewed or pin a workspace.
- Adding or replacing an MCP server every agent gets checks it's you when you ask and again when you confirm, and the sheet names only the server and its package. Confirming an agent's request for a connected app checks again that you are the owner.
- The app's live updates are yours alone, and each update is checked against who may see it.
- A page on another website that tries to change something only you may change now gets one short sentence, "Open this from the DorkOS app."

## [0.141.0] - 2026-11-23

> DorkOS 0.141.0 makes "Confirm it’s you" safer and clearer: it says why it can't confirm, and a page that's only out of date reloads itself once. Agents also learn to wait their turn when your computer is busy.

### Note for people upgrading

- **If a DorkOS tab stayed open during the update, reload it.** Until you do, confirming something there says "DorkOS changed after this page opened. Reload it, then try again." (DOR-5026, DOR-5086)
- If an agent's replies in a Telegram or Slack chat, or to another agent, switch model or account after you update, set the model and account on the agent itself. (DOR-5057)
- With to-dos turned on: if you set To-dos to Ask or Blocked for an agent, that now covers all of its to-do tools. (DOR-3953)
- Known issue: Flow can't ask you questions in the Inbox until you update it to its next version and allow Inbox cards.
- In a room bridged to Telegram or Slack, your own phone's posts still count as someone else's for now, so agents can't use the Agent browser for those turns. Ask from a direct chat instead. (DOR-4453)
- On Linux, Codex at Full access doesn't start if Claude Code has run on the same machine, and that includes the Docker image. Use Ask first or Workspace write there for now. We're fixing it (DOR-3965).
- Codex in Docker doesn't work on Ubuntu or Debian yet, even with the new profile: their AppArmor rules block its sandbox. The chat says "Codex can’t run in this Docker setup yet". Leave AppArmor as it is, and use Claude Code or run DorkOS outside Docker for now. We're fixing it (DOR-4836).
- On a Mac, Codex chats can't delete or move folders (rm -r, rmdir, mv). We're fixing it (DOR-4358).
- Known issue: offline, OpenCode's first turn in a new folder can take about a minute. Online, the first turn waits about 10 seconds once. A fix is coming in a later release (DOR-4422).
- Known issue: Codex won't start in a folder whose Git path has `* ? [ ] { }` in its name, like `site [old]`, or in a worktree whose Git folder is gone, at any level. Use another folder for now. We're fixing it (DOR-4542).

### Added

- Agents in DorkOS's own agents folder, and every new agent, now have a skill about the line their builds, test runs and installs wait in while your computer is busy. It knows which commands wait and which run at once, that a wait is a place in line and not a hang, and that a run refused because the computer was too busy should be tried again later, not reported as a failure. (DOR-4209)
- The skill never works around the line. It tells you in one line when a wait is holding up urgent work, so you can let that job through from the Activity page. (DOR-4209)

### Security

- Hardened "Confirm it’s you". Once a mini app stops being a risk, because you turned it off, removed it or approved its change, a confirm counts only from a page DorkOS loaded after that, in the browser and in the Mac app. (DOR-5026)
- The server log now records requests from other devices on your network, with each device's address, whether DorkOS accepted the request or not. It keeps up to 60 lines a minute per device, then a count of the rest. The line never includes a sign-in token, a cookie or a video link's key. (DOR-5042, DOR-4736)
- An agent working under limits can't reword, move or remove a waiting message. It sends a new one instead. Your own edits work as before. (DOR-5039)
- Hardened agent settings: an agent answering a Telegram or Slack chat, or another agent, reads its settings only from its own home. (DOR-5057)
- Hardened approvals: more kinds of invisible characters in text you approve, like a scheduled task's instructions or a package's commands, show as visible codes, now on the scheduled task card too. (DOR-5060)
- With to-dos turned on: to-dos changed from another device on your network follow the same limits as messages. From a device that isn't allowed to run agents, you can still check off, reopen, add a note to and reorder your own to-dos. (DOR-5070)
- With to-dos turned on: blocking To-dos in an agent's permissions covers every to-do tool. (DOR-3953)

### Fixed

- **"Confirm it’s you" now says why it can't confirm.** When a mini app is the reason, it names the app and offers How to fix. (DOR-4906, DOR-5086)
- When the page is only older than a change, it shows "Updating this page…", reloads once, and opens the same request again for your password. If you typed something on the page, or another request is waiting, it offers a Reload button instead, and says when reloading would clear what you typed. The Mac app's window has the same Reload button. (DOR-5086)
- "Sign in again" on the "Confirm it’s you" sheet now reloads the page for you. Then click the button you were confirming again. (DOR-5026)
- Scheduled tasks no longer lose their permissions when their instructions file hasn't changed. Extra spaces at line ends, line-ending style and extra blank lines outside code blocks no longer count as a change. A task that will be limited but has no way to clear it now has a Review file button, so you can approve the file as it is. (DOR-5060)
- The Review file dialog fits its file, says plainly what approving does, and tells you when no approved copy was kept to compare. Hidden characters show as marked chips that typed text can't fake, and an emoji's color mark is no longer flagged as hidden. (DOR-5075)
- With to-dos turned on, adding or reading your team's own to-dos no longer makes an agent ask before it sends through a connected app, and it can add several to-dos in one turn. A to-do holding a stranger's words still makes it ask first. (DOR-4666)
- Chats started in an agent's folder from the command line now count as that agent's chats in more places. They take messages from other agents, keep their agent when they continue on another account after a usage limit, and can use the agent's saved browser profiles and sign-in account. Other chats see the agent's name, messages held for it while it's paused are counted, and the chats it starts count as its open work. (DOR-5038)
- A room hand-off that was waiting its turn when DorkOS restarted now posts once the agent is free, and the chat that asked hears back once. (DOR-5087)
- A Telegram or Slack chat now gets answers from its agent when that agent works in its own copy of a project or in the default folder. (DOR-5055)
- A hand-off's end notice now still arrives after the chat it came from was closed in the background. (DOR-5040)

### Going back

0.141.0 adds no database or settings changes. To go back, install 0.140.1.

- Pages confirm it's you as they did in 0.140.1. If one can't, reload it.
- Agents keep the waiting-their-turn skill, but 0.140.1 doesn't update it.
- With to-dos turned on, blocking To-dos no longer stops adding, changing or reading to-dos.
- A scheduled task whose file only changed spacing may be limited again. Approve its file to clear it.

## [0.140.1] - 2026-11-22

> DorkOS 0.140.1 lets you approve an updated mini app again: a mini app waiting for your OK no longer turns off "Confirm it’s you". Room hand-offs and spin-off reports that are still waiting now survive a restart.

### Note for people upgrading

- **After you update, sign in again and reload the page in each open browser before you confirm it's you there.** (DOR-4906)
- **A mini app from a GitHub plugin, like Flow, that you use in more than one place may pause.** If a copy in another project, or one installed for every project, has different files from the copy you allowed, or you allowed it before version 0.127, it waits for your OK in Activity. (DOR-4895)
- Known issue: Flow can't ask you questions in the Inbox until you update it to its next version and allow Inbox cards.
- In a room bridged to Telegram or Slack, your own phone's posts still count as someone else's for now, so agents can't use the Agent browser for those turns. Ask from a direct chat instead. (DOR-4453)
- On Linux, Codex at Full access doesn't start if Claude Code has run on the same machine, and that includes the Docker image. Use Ask first or Workspace write there for now. We're fixing it (DOR-3965).
- Codex in Docker doesn't work on Ubuntu or Debian yet, even with the new profile: their AppArmor rules block its sandbox. The chat says "Codex can’t run in this Docker setup yet". Leave AppArmor as it is, and use Claude Code or run DorkOS outside Docker for now. We're fixing it (DOR-4836).
- On a Mac, Codex chats can't delete or move folders (rm -r, rmdir, mv). We're fixing it (DOR-4358).
- Known issue: offline, OpenCode's first turn in a new folder can take about a minute. Online, the first turn waits about 10 seconds once. A fix is coming in a later release (DOR-4422).
- Known issue: Codex won't start in a folder whose Git path has `* ? [ ] { }` in its name, like `site [old]`, or in a worktree whose Git folder is gone, at any level. Use another folder for now. We're fixing it (DOR-4542).

### Security

- If you allowed a mini app from a GitHub plugin, a copy of it in another project, or one installed for every project, now runs on that OK only when its files are the same. A different version waits for your own OK in Activity, and that mini app is paused until then, unless you trust its source. The update card says this for its mini apps. (DOR-4895)
- A Claude Code agent's file editing tools are blocked in a folder you linked for development, in a chat that read words from someone other than you, like a shared room, and in a turn that runs under a limit. (DOR-4896)
- Setting `DO_NOT_TRACK=1` or `DORKOS_TELEMETRY_DISABLED=1` now also turns off the DorkOS server's check for a newer version, and the same check in the `dorkos` command. The desktop app's own updater still checks for new versions. With either set, DorkOS passes `DO_NOT_TRACK=1`, `DISABLE_TELEMETRY=1` and `DISABLE_ERROR_REPORTING=1` on to Claude Code, Codex and OpenCode. (DOR-4990)
- The `dorkos` command now honours `DORKOS_UPDATE_CHECK_DISABLED=1`, the same switch the DorkOS server already had. (DOR-4990)
- On the Mac app, a `DO_NOT_TRACK` you set in your shell's startup file now reaches DorkOS too. Before, only a terminal start picked it up. (DOR-4990)

### Fixed

- **A mini app waiting for your OK no longer turns off "Confirm it’s you".** Before, approving an updated mini app could fail because of that same update, or because of another app's update. DorkOS never loads a waiting app's new code into the page. A mini app that is running changed code still turns confirming off, and DorkOS names it. (DOR-4906)
- If you close "Confirm it’s you" without confirming, the app now says nothing changed. In the Mac app, the sheet names the "Confirm it’s you" window and says closing it changes nothing. (DOR-4909)
- A hand-off waiting on a busy room seat, or a report waiting to come back from a spin-off chat, now survives a server restart. If one can’t safely pick up where it left off, you get a notice instead of silence. (DOR-3816)
- An agent's chat started with only a folder, for example from the API or the command line, can now hand a post to the agent's place in a room. When DorkOS can't accept a hand-off, the message now says what's missing. (DOR-5035)
- When every agent slot on your computer is busy, a chat one agent starts for another waits in line, and that wait no longer counts against its five-minute start limit. If a chat was reported as never started and then starts, the agent that started it hears "started after all", once. (DOR-4985)
- A message waiting in a chat's queue keeps its limits when you pause the agent or DorkOS restarts. When it runs, it still says it came from outside your team, so a refusal names that instead of showing a plain approval card. (DOR-4350)
- Before you save who can use an app, one line says what will happen, like "Scout keeps Apify. Every other agent loses it." The same line shows after you save. An agent ticked because it has its own access says **Own access**. (DOR-4899)
- You get a new notice if a schedule succeeds and then fails again, even when runs start at the same time. (DOR-4907)
- A new agent's first chat shows "New chat" as its title until you write, not a code tag. Chats that already had the tag show "New chat" too. (DOR-4976)

### Going back

0.140.1 adds two database changes: the limits a queued message carries, and a list of hand-offs and reports waiting to be delivered. To go back, install 0.140.0. It ignores them and starts normally.

- If an agent is paused when you go back, resume it and check its queued messages first. 0.140.0 runs them without the limits they carried.
- A hand-off or spin-off report that is still waiting is dropped, with no notice.
- A different version of a GitHub plugin's mini app runs again without asking, if you allowed another version.
- Approving an updated mini app can turn off "Confirm it’s you" again. If you come back to 0.140.1, sign in again and reload the page in each open browser before you confirm.

## [0.140.0] - 2026-11-21

> DorkOS 0.140.0 lets phones and laptops on your Wi-Fi sign in with a code you approve on your Mac, and adds a second sign-in step for other devices. Agents' heavy jobs now wait in line, and each agent gets its own Agent browser.

### Note for people upgrading

- **On a Mac with Wi-Fi access on, every Wi-Fi device is signed out once.** It signs in again with a code you approve on the Mac, in a browser, with a passkey. Add a passkey first in **Settings → Login & security**. Until you turn on **Run agents from this device** for a device, agents ask before every file or shell action from it, your own messages included. (DOR-4744)
- Wi-Fi access still isn't encrypted. Turn it on only on networks you trust, like your home network, and turn on **Run agents from this device** only there.
- **Agents' heavy jobs now wait in line.** Builds, test suites and installs that agents on Claude Code, Codex and OpenCode start run one chat at a time on this computer, and wait longer while it's busy. Only you can change this, or turn it off, under `runtimes.loadGate` in `~/.dork/config.json`. (DOR-4209)
- **Each agent now has its own Agent browser, starting signed out.** To give an agent the sign-ins in your Chrome window, share it with that agent. A chat with no agent, like some a schedule started, can't open an Agent browser page. (DOR-4741)
- **Some mini apps show in fewer places until they're updated or allowed again.** A place an app's files don't list, such as a ⌘K command, a dialog or a status bar item, stops showing, and Settings names the app. Canvas documents and Inbox cards ask once more. Apps an agent made and approved on its own ask again for every place. (DOR-4282, DOR-4891)
- A mini app named like a DorkOS page, such as Tasks, Team or Settings, or with a name starting with DorkOS, no longer starts. Settings says so. Give it another name in its `extension.json`. (DOR-4282)
- Known issue: Flow can't ask you questions in the Inbox until you update it to its next version and allow Inbox cards.
- In a room bridged to Telegram or Slack, your own phone's posts still count as someone else's for now, so agents can't use the Agent browser for those turns. Ask from a direct chat instead. (DOR-4453)
- On Linux, Codex at Full access doesn't start if Claude Code has run on the same machine, and that includes the Docker image. Use Ask first or Workspace write there for now. We're fixing it (DOR-3965).
- Codex in Docker doesn't work on Ubuntu or Debian yet, even with the new profile: their AppArmor rules block its sandbox. The chat says "Codex can’t run in this Docker setup yet". Leave AppArmor as it is, and use Claude Code or run DorkOS outside Docker for now. We're fixing it (DOR-4836).
- On a Mac, Codex chats can't delete or move folders (rm -r, rmdir, mv). We're fixing it (DOR-4358).
- Known issue: offline, OpenCode's first turn in a new folder can take about a minute. Online, the first turn waits about 10 seconds once. A fix is coming in a later release (DOR-4422).
- Known issue: Codex won't start in a folder whose Git path has `* ? [ ] { }` in its name, like `site [old]`, or in a worktree whose Git folder is gone, at any level. Use another folder for now. We're fixing it (DOR-4542).

### Added

- **Sign in on Wi-Fi with a code.** On a Mac with Wi-Fi access on, a phone or laptop on your Wi-Fi signs in with a short code you approve on the Mac, instead of your password. Check the code on both screens, approve with a passkey in a browser, then type the one-time code on the device. Wi-Fi sign-ins end after 12 hours unused. (DOR-4744)
- **Choose which Wi-Fi devices run your agents.** Each Wi-Fi device starts at the safer level. Turn on **Run agents from this device** for one device, on the computer DorkOS runs on. It turns off by itself after 12 hours unused. (DOR-4744)
- **A second sign-in step for other devices.** On the computer DorkOS runs on, add an authenticator app in **Settings → Login & security**. Then signing in from another device needs its code too. You add or remove one only on that computer, and it never asks for the code there, so you can always get back in. Adding your first one signs out your other devices. Once you've had one, removing it doesn't bring back signing in with just your password. (DOR-3647)
- **Heavy jobs wait in line.** Heavy jobs that agents on Claude Code, Codex and OpenCode run, like builds, test suites and installs, take turns, first come first served, and wait longer while the computer is busy, so it stays usable. A waiting chat shows its place in line. A job that has waited four hours runs anyway. Quick commands like `ls` never wait. A job that needs your OK gives up its turn while it waits for you. A job an agent sends to the background waits to start, but doesn't keep its turn while it runs. On Codex, a job Codex asks you about waits before you're asked, and a job Codex runs without asking takes a turn while it runs, so others wait behind it. On a busy computer, a Codex chat's next reply can wait too, up to an hour, and the chat says so. (DOR-4209, DOR-4743)
- The Activity page lists the heavy jobs that are waiting: each one's place in line, its agent and chat, what it runs and how long it has waited. You can let one through, mark it urgent, or move it to the front. It shows only on the computer running DorkOS, and agents can't change it. (DOR-4209)
- Each chat gets its own Agent browser page, so one chat's browsing doesn't interrupt another's. (DOR-4273)
- **Settings → Backups** lists your older backups, and you can remove them or move them, such as to an external drive. (DOR-4253)
- On Linear's page in Connections, you can let an agent that only read Linear write back to it without asking. It starts off. Sends, deletes, and a turn that also read words from anywhere else still ask first. Each write that skips the ask leaves a line in Activity. (DOR-4794)
- An agent's profile page is now named for it, like **What Scout knows**. It starts with what that agent can do: one row for each area on its Permissions page, with its level there now. (DOR-4115)
- A preview lets you watch your agent's Chrome page inside DorkOS, on the computer it runs on. It's off unless you start DorkOS with `DORKOS_AGENT_BROWSER_STREAM=true`, and it needs owner sign-in. (DOR-2667)

### Changed

- The New schedule and Edit schedule forms show how much the agent may do on each run, right on the form. Saving a schedule at Full, or at another level that never stops to ask, asks you to confirm once. (DOR-3841)
- A package's install and update review shows each mini app it brings, with its screens, permissions and secret requests. (DOR-4866)
- The DorkOS Cloud terms list the company's new mailing address. (DOR-4833)

### Security

- A mini app shows up only in the places its approval card lists, such as a page, ⌘K commands or dialogs, and the card names every one. A new place stays off until you allow it, in the Inbox or in Settings. (DOR-4282, DOR-4891)
- DorkOS puts an app's name on its dialogs and ⌘K commands, so you can tell they come from the app. Apps can't use names that start with DorkOS or match DorkOS's own pages, like Settings or Inbox. (DOR-4282)
- When an agent asks to change your settings, the card shows each change as old → new, and marks each one only you may change. (DOR-4775)
- When an agent asks to send an email or a calendar invite, the card lists every recipient on its own line. Hidden characters in an address show as a visible code. (DOR-4592)
- The Agent browser has stronger checks before it reads, screenshots or acts on a turn from outside your team. (DOR-4734)
- Only you, at the computer DorkOS runs on, can share your Chrome window's sign-ins with an agent. You pick the agent each time and confirm it's you first. (DOR-4741)

### Fixed

- A busy DorkOS no longer stops a healthy mini app by mistake. If an app stops, a notice names it and DorkOS restarts it. If it stops too often, the notice offers **Restart**. (DOR-4785)
- A mini app you turn on, turn off or approve right after its files change now stays that way. Its approval card shows up soon after its files change, and cards for deleted apps go away. (DOR-4886, DOR-4855)
- When your computer sleeps in the middle of a scheduled run, its history says "Interrupted: the computer slept during this run", and the task runs once more after the computer has been awake for two minutes, if it's still due. (DOR-3286)
- The Mac app shows download progress while an update downloads, and offers **Try again** if the download fails. Update checks and errors go to their own log, `~/.dork/logs/updater.log`. (DOR-4846, DOR-4847)
- DorkOS no longer stalls at startup when Google Fonts is slow or blocked. Its default font comes with the app.
- DorkOS keeps the last 3 daily backups and the last 3 it takes before an update. Older backups you already have aren't touched. (DOR-4253)
- You can drop any promise given to an agent, and on the computer DorkOS runs on, promises you add are saved as yours. Before, Drop said "Try again" however often you tried. (DOR-3832)
- When an account's usage can't be read, agents see it flagged as loudly as a full account. Fully used accounts show as limited. (DOR-4620, DOR-4513)
- Agents are now told correctly that they can move to another account when their usage runs low. (DOR-3833)
- When an agent's chat reaches its usage limit, whoever sent it a message is told. (DOR-4815)
- When DorkOS Cloud can't serve a turn, the error card shows the reason it gives, not a generic "server error". Choosing DorkOS credits no longer leaves account usage stuck on an error. (DOR-4845)
- Codex starts in the Docker image on Docker Desktop for Mac when you run it with the profile DorkOS ships, and the Docker guide shows the line to add. When Docker blocks Codex's sandbox, the chat says so. (DOR-3800)
- Codex shows **Choose another folder** when it can't protect a folder's Git files. (DOR-4534)
- The Agent browser hands the page to you when a site keeps reloading, and successful clicks no longer show as failed. It follows your system's display and accessibility settings, and Chrome's popup blocker is back. (DOR-4816, DOR-4817, DOR-4697)
- A sign-in's return page is kept when another sign-in attempt is refused, and Chrome's sign-in and sync offers are off in DorkOS browsers. (DOR-4703, DOR-4818)
- Approving an app action after the 10-minute wait now finishes it, once. (DOR-4717)
- Removing a saved tool approval keeps the settings file's permissions. (DOR-4781)
- A schedule from a package explains how to make a copy if you want to change its permission.
- A file you open from the Files tab can be edited on the canvas in chats with no agent, like ones a schedule started. (DOR-4844)
- A file you just opened on the canvas no longer shows up as two tabs for a moment.
- A room keeps its current chat if moving to a replacement chat fails.
- When the local model answers a room message with nothing, the reply shows as failed, and it's asked for plain text. (DOR-2843)
- An agent on Claude Code building a mini app in a chat that read words from outside your team, like a room with another person in it, is told why it can't edit the app's folder, and how to publish each version to your personal marketplace for you to approve. A package an agent just made there can be installed right away. (DOR-4851)
- Agents and the docs explain building a mini app the same way everywhere, and agents are told to list every place an app shows. (DOR-4854, DOR-4282)

### Going back

0.140.0 adds three database changes: a record of how each new chat started, your sign-in checks along with when each Wi-Fi sign-in was last used and whether it may run agents, and a write-back switch on each connection. It also adds one setting, `extensions.legacySlotless`. To go back, install 0.139.0. It ignores them and starts normally.

- Phones and laptops on Wi-Fi sign in with your password again, and every device signed in as you runs your agents at their own level, whatever its **Run agents from this device** switch says. Wi-Fi sign-ins no longer end after 12 hours unused.
- Sign-ins from other devices need only your password again. Your authenticator app and passkeys are kept. If you come back to 0.140.0, sign-ins made with just a password while you were on 0.139.0 stay signed in, so sign out other devices in **Settings → Login & security**.
- If you come back, every Wi-Fi device that signed in on 0.139.0 is signed out once.
- Agents' heavy jobs no longer wait, and the waiting list leaves Activity. Your load settings are kept.
- Agents share one Agent browser page again. It's the in-app browser, with every sign-in you made there on 0.140.0. Each agent's own browser and its sign-ins are kept for when you come back.
- Mini apps show in every place their files list, including places you hadn't allowed, and can use names like DorkOS's own pages again. An app you approve again on 0.139.0 shows only as a panel tab and a Settings page when you come back, until you allow its other places.
- Linear writes after a Linear read ask first again. The switch stays on for when you come back.
- Notices about a stopped mini app, or a sign-in check added or removed, don't show in the 0.139.0 Inbox. The bell can still count them until you mark everything read.
- **Settings → Backups** is gone. Backups 0.140.0 made stay in the folder, and 0.139.0 doesn't remove them.
- A scheduled run your computer slept through no longer runs again after it wakes.

## [0.139.0] - 2026-11-20

> DorkOS 0.139.0 lets you finish signing in through the Agent browser with a Done signing in button. Codex chats switch to a model that works instead of stopping, and quitting while DorkOS starts no longer crashes it.

### Note for people upgrading

- If you reach DorkOS from your other devices, use a long password you don't use anywhere else, and turn on Wi-Fi access only on networks you trust, like your home network.
- **Codex chats on your own sign-in now check their model against the models your OpenAI account lists.** A model that isn't listed, even one set in Codex's own settings, is swapped for your account's default, and that chat keeps it. (DOR-3168)
- In a room bridged to Telegram or Slack, your own phone's posts still count as someone else's for now. (DOR-4453)
- On Linux, Codex at Full access doesn't start if Claude Code has run on the same machine, and that includes the Docker image. Use Ask first or Workspace write there for now. We're fixing it (DOR-3965).
- On a Mac, Codex chats can't delete or move folders (rm -r, rmdir, mv). We're fixing it (DOR-4358).
- Known issue: offline, OpenCode's first turn in a new folder can take about a minute. Online, the first turn waits about 10 seconds once. A fix is coming in a later release (DOR-4422).
- Known issue: Codex won't start in a folder whose Git path has `* ? [ ] { }` in its name, like `site [old]`, or in a worktree whose Git folder is gone, at any level. Use another folder for now. We're fixing it (DOR-4542).

### Security

- An approval stays tied to exactly the action you saw. If DorkOS can't describe an action that exactly, it turns it down instead of asking you. (DOR-3137)
- Shell commands on the DorkOS runtime now say they come from an agent, as they already did on Claude Code, Codex and OpenCode. Tools that check, like the /flow plugin, can tell an agent ran them. (DOR-3717)

### Fixed

- Sign-in no longer reports success to your agent without opening a window. If the sign-in window doesn't open, asking again opens it or says why not. (DOR-4731)
- When your agent hands you the Agent browser to sign in, the card now has a **Done signing in** button from the moment the sign-in window opens. Press it to close the window, save your sign-in and hand the browser back. On a Mac, closing that window left Chrome running, so your agent waited forever. There, Done signing in quits it the way ⌘Q does. If it doesn't quit, the card asks you to click it and press ⌘Q, and your sign-in still saves. If the sign-in can't be saved, the card says so and offers **Sign in again**. **Stop task** leaves the window open for you, and the browser panel offers **Done signing in** for any sign-in window still open. (DOR-4731)
- When the model a Codex chat on your own sign-in asks for isn't available, the chat no longer stops. It switches to your account's default model, keeps using it, and tells you which one. This doesn't apply on DorkOS credits or a custom model server. (DOR-3168)
- After you change the DorkOS runtime's default model, picking an older chat's own model in its model menu works again instead of being refused, including after you restart DorkOS. (DOR-4488)
- Quitting or updating DorkOS while it's still starting no longer crashes it. It closes cleanly. (DOR-4689)

### Going back

0.139.0 adds no database changes. It adds one group of settings, `runtimes.loadGate`, for a feature that isn't turned on yet. 0.138.0 ignores it and leaves it in your settings file. To go back, install 0.138.0. It starts normally.

- If you go back to 0.138.0, a Codex chat that switched models shows "This part of the chat couldn't be shown." where the note naming the new model was. The rest of the chat shows normally. It's cosmetic.
- Codex chats that already switched keep the model they switched to. Others whose model isn't available stop again instead of using your account's default.
- The sign-in card loses its Done signing in button, and on a Mac, closing the sign-in window can leave your agent waiting again.
- Picking an older chat's own model on the DorkOS runtime can be refused again after you change its default model.

## [0.138.0] - 2026-11-19

> DorkOS 0.138.0 lists every setting, riskiest first, when an agent asks to change several at once. A chat that took in outside words now stays held until you write in it, apps can play long videos, and an agent can take back a request it no longer needs.

### Note for people upgrading

- **After a chat takes in words DorkOS can't vouch for, like a stranger's message, an email the agent read or a web page, that chat stays held until you type your own next message in it in the DorkOS app.** Until then, its scheduled runs and heartbeats can't send through a connected app, and other agents' messages there ask you first. This includes chats that were held when you update. Waiting or a restart doesn't clear it, and for now neither does a message you send from Telegram or Slack. (DOR-4515)
- **When a page on a canvas sends events to an agent, that turn now counts as outside words,** so it asks you before it sends anything or does something it can't undo in an outside account, and the chat stays held until you write in it. (DOR-4603)
- **An agent that reads another agent's scheduled runs now needs its chat at Full autonomy.** Below Full it's told the runs aren't its to read. (DOR-4600)
- **A settings card that includes a setting only you may change no longer offers Always allow,** so those cards ask each time. (DOR-4778)
- **Mode-change cards for a scheduled task raised before this update need asking again.** The agent is told to send its request again. (DOR-4335)
- In a room bridged to Telegram or Slack, your own phone's posts still count as someone else's for now. (DOR-4453)
- On Linux, Codex at Full access doesn't start if Claude Code has run on the same machine, and that includes the Docker image. Use Ask first or Workspace write there for now. We're fixing it (DOR-3965).
- On a Mac, Codex chats can't delete or move folders (rm -r, rmdir, mv). We're fixing it (DOR-4358).
- Known issue: offline, OpenCode's first turn in a new folder can take about a minute. Online, the first turn waits about 10 seconds once. A fix is coming in a later release (DOR-4422).
- Known issue: Codex won't start in a folder whose Git path has `* ? [ ] { }` in its name, like `site [old]`, or in a worktree whose Git folder is gone, at any level. Use another folder for now. We're fixing it (DOR-4542).

### Security

- When an agent asks to change several DorkOS settings at once, the approval card lists every one by name, riskiest first, and never shortens a setting only you may change. A change too large to show whole is turned down, and a card with any setting only you may change doesn't offer Always allow. (DOR-4778)
- A chat that took in words DorkOS can't vouch for now stays held until you type your own next message in it in the DorkOS app. Until then, another agent's message there asks you first before it sends anything through a connected app or does something in an outside account it can't undo, and it can't raise its own power or reveal a secret DorkOS holds. A scheduled run or heartbeat there can't do any of those things. Waiting never clears the hold. This is for chats, not rooms. (DOR-4515)
- When a page on a canvas sends events to an agent, the turn they start now counts the page's text as words from outside your team, like a mini app's message. (DOR-4603)
- In an agent's chat, the run-history tool now answers only for that agent's own schedules and for schedules that belong to no agent. Another agent's runs need a chat at Full autonomy whose turn read no outside words, the same rule as changing that agent's schedule. The app and its people see every schedule's runs, as before. (DOR-4600)
- A video link plays one video from one app and nothing else. It never acts as you. It stops working after 10 minutes unused, after 2 hours at most, and as soon as the app is turned off, reloaded or updated. DorkOS's logs hide the link's secret part. (DOR-4321)

### Added

- Apps with their own server part can now play long MP4 or WebM videos. A video starts quickly, you can skip ahead, and there is no size limit. Apps that show pictures work as before. App makers use the new `api.mediaUrl`. (DOR-4321)
- An agent can now take back a request it asked you to approve, once it no longer needs it. The card goes away everywhere you see it, and the audit log shows that the agent took it back. An agent can take back only its own requests, and only while you haven't answered them. (DOR-4586)

### Fixed

- When an agent asks to change how a scheduled task runs, the approval card now also shows any mode and rules it asked for that this approval won't apply. A yes counts only for that exact request; the rules still wait for your own Approve. The agent is told so. The card names modes the way the mode picker does, like "Never ask". (DOR-4335)
- On a schedule's approval card, "Try it once now" now runs at the mode you picked when it's stricter. The card names a different mode only when the test run can't use yours. (DOR-4336)
- A schedule's next run time is now worded the same way on the Schedules list as in Needs you: "9:00 AM" for today, "tomorrow at 9:00 AM", "Sat at 9:00 AM" this week, and the date after that. (DOR-4483)
- When DorkOS picks a Claude account by itself, it no longer picks one it last saw signed out. That covers moving an agent or a room seat off a full account, starting a new chat, and the work queue. You can still choose a signed-out account yourself, and DorkOS tells you it is signed out. A work queue that waits for that reason now says so. (DOR-4439)
- When DorkOS moves a chat to a new id behind the scenes, the chat now keeps what its latest turn was set to, so an older Full setting never outlives a newer, lower one. (DOR-4606)
- When a file on a chat's canvas can't be edited, the canvas now tells you, as the owner, why. For example, its folder was moved, or the file is outside the chat's agent folder. (DOR-4442)
- The app-building skill every agent has is updated. It tells agents which reads make an app wait for your yes, and when a change to an app's server code waits too. Agents are told to show you everything an app can reach while it waits, put the app's name on its commands and dialogs, and keep an app's stored data, secrets and private details out of shared places and out of its code. (DOR-4756)

### Going back

0.138.0 adds no database or settings changes. To go back, install 0.137.0. It starts normally.

- A chat that took in outside words no longer holds its later scheduled runs, heartbeats or other agents' messages, and the next of those clears the hold.
- An agent's chat can read every schedule's past runs again, and canvas page events no longer count as outside words.
- "Try it once now" on a schedule's card runs at the task's saved mode again, even if you picked a stricter one.
- Settings approval cards go back to their shorter form.
- Mode-change cards for a scheduled task raised on 0.138.0 need asking again.
- DorkOS may again pick an account it last saw signed out.
- Apps can't use the new video links, so long videos in them don't play.
- Agents keep the updated app-building skill. Requests an agent took back stay closed.

## [0.137.0] - 2026-11-19

> DorkOS 0.137.0 asks for your DorkOS password, if you've set one, before many more changes that give agents or people lasting access. A send through a connected app also needs your OK when that turn already read mail, a web page or another app's tool. About 190 more apps count as spending money, and many fixes land across the Agent browser, rooms, schedules and mini apps.

### Note for people upgrading

- **If you've set a DorkOS password, many more changes that give lasting access now ask for it,** at your desk or over Remote Access. If you never set one, these changes at this computer go through as before, and away from it they can't go through until you set one. If your password is short, DorkOS asks you to choose a longer one first. Lowering a setting or a grant stays instant. The full list is under Security. (DOR-4355)
- **From a phone or tablet on your Wi-Fi, you can now only deny approval cards.** To allow one, answer at your computer or over Remote Access. (DOR-4355)
- **Over Remote Access, allowing an approval card for a DorkOS action asks for your password each time.** Tool prompts there are allowed one at a time, and a one-time Allow on one is still one tap. (DOR-4355)
- **Adding people who may approve or message your agents on a chat connection, opening one to anyone, or turning one back on is now yours to do.** An agent asks you on a card. (DOR-4355)
- **Sends now wait after outside reading.** When a turn has read through a connected app, a web page or another app's tool, a send through a connected app in that same turn needs your OK, at every level. A schedule that reads mail and then replies can't send that reply on its own any more: on its timer the send is refused, and started with Run now it asks you. Files an agent reads and commands it runs (such as curl or git) don't count yet. (DOR-3969)
- **About 190 more connected apps now count as spending money,** and more risky actions need to be picked for an agent one by one. A Read or Read and write grant you gave before no longer covers those actions, and neither does sharing the app with every agent. To let an agent use one, pick that action for that agent on the Connections page. (DOR-4597, DOR-4505, DOR-4624)
- **A mini app's paid reads now use your monthly spending limit.** With no limit set, or no price set for that app, a mini app can't run them. (DOR-4575)
- **Mini apps edited by agents on Codex, OpenCode or the DorkOS runtime now wait for your OK** before their new server code starts. (DOR-4528)
- In a room bridged to Telegram or Slack, your own phone's posts still count as someone else's for now. (DOR-4453)
- On Linux, Codex at Full access doesn't start if Claude Code has run on the same machine, and that includes the Docker image. Use Ask first or Workspace write there for now. We're fixing it (DOR-3965).
- On a Mac, Codex chats can't delete or move folders (rm -r, rmdir, mv). We're fixing it (DOR-4358).
- Known issue: offline, OpenCode's first turn in a new folder can take about a minute. Online, the first turn waits about 10 seconds once. A fix is coming in a later release (DOR-4422).
- Known issue: Codex won't start in a folder whose Git path has `* ? [ ] { }` in its name, like `site [old]`, or in a worktree whose Git folder is gone, at any level. Use another folder for now. We're fixing it (DOR-4542).

### Security

- **Confirm it's you before more lasting access changes.** Once you've set a DorkOS password, DorkOS asks for it before many more changes that give agents or people lasting access, at your desk or over Remote Access. Lowering a setting or a grant stays instant. It covers: (DOR-4355)
  - API keys, Remote Access and Wi-Fi settings, signing out another device, and raising what agents may do or spend.
  - Credits for agents, checks and scheduled tasks; space moves; showing or replacing the local MCP token.
  - Raising or removing a space's limit on teammates' turns, and turning on an extension.
  - Installing, updating or linking code; adding a package source; applying a Shape; running a workspace's setup commands.
  - Widening what agents may do with a connected app, saving an app's key, connecting or resuming an account, undoing a narrowing, and keeping a connected app's access as it stands after a review.
  - Letting a chat connection do more, reach more chats, point at another agent, let anyone message your agents, or turn back on; and adding someone who may approve or message your agents there. Only you can add those people.
  - A schedule that runs with more permission, connecting a space account, letting a space wake your agents more widely, giving an extension a secret, and giving a page a standing event route.
  - Saving a key for a runtime, or the address it sends your agents' prompts to, and signing OpenCode in to OpenRouter.
- Approvals that grant lasting access, like Always allow, ask for your password and show a request code to check. A yes from your phone over Remote Access asks you to confirm too. Creating and renaming API keys over Remote Access works after you confirm. (DOR-4355)
- Letting a mini app read a connected account now ends on its own page with a request code and an **Open DorkOS** button, so you can confirm it's you there and check the code matches. (DOR-4355)
- When an agent asks to let someone approve or message your agents on a chat connection, or to let a chat route do more, you get a card. It names the connection by its type and id, and shows exactly what changes. You confirm it's you, and DorkOS makes that one change. The card lasts ten minutes, and it counts once. A card from an agent that read words from outside your team never appears. (DOR-4355)
- When an agent changes a scheduled task that runs on DorkOS credits so it costs more (its prompt, its schedule, a longer time limit, or what it runs on), you get a card first, and nothing changes until you say yes. Lowering the limit, switching it off or moving it off credits still happens at once. (DOR-4609)
- After an agent reads through a connected app, a web page, a tool from another server, or a room or chat that holds outside words, a send through a connected app in that same turn asks you first, and the card usually says the agent just read words from outside your team. In a run nobody is watching, that send is refused. Files an agent reads and commands it runs (such as curl or git) don't count yet. (DOR-3969)
- A task or agent can be set as one that reads outside text, like mail or web pages. Its posts are then treated as outside words, and an agent can't switch that off. (DOR-3969)
- On Claude Code, a task's list of commands that run without asking (a one-shot task's, or the list a task takes when an agent moves it off Bypass) holds only exact one-line commands, with no wildcards or shell tricks, and no wider than what the agent may already do. DorkOS records each program and checks it before every run, including runs started by hand. If a program changed, or the agent no longer runs commands without asking, the run stops and nothing runs. Adding commands later still takes a person's yes. (DOR-4315)

### Added

- An agent on Claude Code at Full can set up a task that runs once, for a job like a backfill, from its own chat. It can give that one scheduled run up to 20 exact commands to run without asking, with no approval card, as long as that turn hasn't read words from outside your team. A run started with Run now goes without them. The agent is told to take the commands back afterwards, which also needs no card. Every change is recorded. (DOR-4315)
- Mini apps can now ask DorkOS to record something you did while signed in, and check it later. DorkOS keeps that record itself, outside the mini app's data, so a mini app can tell a comment you wrote from one an agent wrote. (DOR-4301)

### Changed

- Agents on Claude Code can make their own tasks safer: an agent at Full can move its own task that is on and runs every command without asking to Never ask, with the exact commands it needs, in one call and with no card, from its own chat, as long as that turn hasn't read words from outside your team. DorkOS checks each of those programs before every run. (DOR-4315)
- Agents are now told to run one command per call, with no `&&` chains and no inline `$VARS`, so Claude Code can check routine commands itself. (DOR-3109)
- When an agent edits a mini app it built, the new server code starts by itself only when DorkOS saw that agent's own Claude Code chat make the change with its file tools, at Full. Any other change waits for you to approve it. (DOR-4528)
- When you allow a different copy of a mini app, or new files for it, it starts with no rooms and no agents to forward to. Pick them again in Settings → Extensions. Allowing the same files again keeps your picks. (DOR-4573)
- When an app update asks for something new, its Inbox card now says so in the title: the app "was updated and wants more", and its screens stay paused until you look. An update that only changed files keeps the old title. (DOR-4531)
- A mini app's reads from an app that charges per use now count against your monthly spending limit, the same limit agents use, and its request and its page say "Spends money". An app counts as one that charges per use whatever capitals, spaces or separators its name uses, like "Perplexity AI" or "perplexity_ai". (DOR-4575)
- On a phone, the browser's top row is easier to use: Reload sits inside the right end of the address, the status button and the ⋯ menu sit side by side and each has its own space to tap, and the address keeps the same text size when you tap it. (DOR-4436)

### Fixed

- Paid actions in about 190 more connected apps now use your monthly limit and show the price card. They include Gemini, Mistral AI, GroqCloud, Cohere, Bright Data and HeyGen, plus apps for AI models, speech, text messages, scraping, search results, people data and email checks. Strale, Digital Humani, Memelord's renders and starting a song in Words Into Music count too. (DOR-4597, DOR-4624)
- More risky app actions now need to be picked for an agent one by one, and Read and write no longer covers them: (DOR-4505, DOR-4506, DOR-4507, DOR-4508, DOR-4509, DOR-4332, DOR-4624)
  - every change in PayPal Zettle, Moneybird, Creem, Longbridge, Skyfire, Strale, Ramp, Metronome, Polar, Gift Up and PostGrid, and in new money apps DorkOS recognizes by name, including new versions of ones it already knows;
  - running payroll or paying back expenses in any app, and a few single actions such as issuing a card, billing a customer, adding Elastic Email credits, changing a Gusto pay schedule, a Memelord Genjutsu job, or awarding Piggy credits;
  - actions that create or change OAuth apps;
  - creating a branch and merging a pull request in Bitbucket, and new merge, branch, tag or release actions in GitHub, GitLab, Gitea and Bitbucket; a GitLab commit that starts from another commit or project; and changing where GitLab reads a project's CI setup from;
  - an X upload that lets other accounts use your media, or an ad-only post that won't show on your timeline.

  Opening or editing a merge request, inline review comments, and ordinary X uploads and posts stay in Read and write.

- After you link your DorkOS account again, apps the recent Read and write update set back to Read stay on Read until you choose Read and write. (DOR-4510, DOR-4735)
- When a site blocks the Agent browser, your agent can now hand the site to you. A turn started by someone outside your team still can't hand the browser over; the agent is told to let you know instead. When the handoff is refused, your agent hears why. (DOR-4693)
- When you sign in from a blocked page with **Open sign-in window**, the agent's own window comes back at the page it was on once you finish. It never closes a window you're still using; it asks you to finish or close the sign-in window first. (DOR-4693)
- Ordinary pages no longer count as a site refusing the Agent browser. Only a real block page counts, such as Google's "Couldn't sign you in", a bot check or an access block. When a site does refuse, your agent now hands it to you right away. (DOR-4662)
- When a site's address is too long for the browser's address bar, the site's own name now always shows in full. The start of the address is shortened first, and on a narrow phone the name gets a little smaller or moves onto a second line, but it is never cut off. (DOR-4655)
- An agent on Claude Code or Codex in a room is now told the Agent browser works only in a direct chat with you, and to say so and ask you to continue there instead of waiting. (DOR-4733)
- Your agents no longer pass the "read words from outside your team" hold to each other when none of them read such words. Before, the hold could spread from agent to agent and refuse things it shouldn't, such as handing you the Agent browser, changing settings, or editing memory. A message from another agent no longer keeps your direct chat held after you reply. A chat that really did read outside words, a Telegram or Slack chat with a stranger in it, or a chat DorkOS can't place still counts as held. (DOR-4698)
- When more Claude Code chats are busy than DorkOS keeps running at once, work an agent started no longer takes the process of a chat that finished its turn less than two minutes ago, so busy chats stop restarting every turn and dropping their tools. That work waits for a free spot instead, and its chat says it is waiting to start. A message you send never waits for this. (DOR-4498)
- A room seat on Claude Code now recovers after a Claude server error, until DorkOS restarts. The new chat keeps the original account, model, folder access and permission limits. When a room chat stops, DorkOS says why and what to do next. (DOR-4328)
- When an agent in a room waits for you to approve an action such as a send through a connected app, the room now says so after a minute: who is waiting, where to answer, and that new messages for that agent wait with it. (DOR-4610)
- When one chat interrupts or stops another, the stopped chat now says which chat did it, and its agent is told no person stopped it. (DOR-4668)
- A chat that fails with "No message found with message.uuid" now works again on your next message, so if you see it, send your message again. (DOR-4590)
- Claude Code chats and schedules set to Ask first or Accept edits can now check which chats are running, read a schedule's past runs, see when each agent last worked, and read an agent's heartbeat without stopping for an approval. At those levels these reads leave out chat titles and run or beat summaries. A turn that read something from outside your team still has to ask first. (DOR-4601)
- A scheduled run that waits for a free agent no longer runs out of time before it starts. Its time limit now counts from when it starts, and while it waits, its run history says it is waiting to start. (DOR-4576)
- The card that asks you to approve a schedule now names the agent once, by its real name, and says the run permissions once. (DOR-4337, DOR-4572)
- Approval cards no longer cut their title short on a narrow screen. It wraps instead. (DOR-4355)
- When an agent's folder rules are too long to show in full on an approval card, your Inbox now says so and names the agent. The rules still never apply until you can read every one. (DOR-4455)
- The "signed out" notice on a Claude account now clears itself when a usage check finds the account working again, or when you sign in again from the command line. One failed sign-in no longer raises an alert right away: DorkOS waits 30 seconds first, and checks the account once more in that time. (DOR-4425, DOR-4424)
- When signing in to Claude Code or Codex from DorkOS doesn't work, it now says why and what to try next. (DOR-4426)
- If you turned on Ask for a password on this computer, the Mac app's tray and notifications were silent. Fixed. (DOR-4691)
- A mini app's status-bar item now draws at the same text size as the rest of the status bar, on a computer and on a phone. (DOR-4330)
- Approval cards for DorkOS actions, and your answers to them, now stay in a chat's history after a reload or restart. (DOR-4657)
- A DorkOS server started in test mode no longer reads your Mac's Keychain. (DOR-4423)
- Agents are told more about why something was refused or changed: a paid action that waits names the cost reason; blank chat titles in a running-chats list say why; an action that needs a one-by-one pick, or writes the update lowered to Read, say so and point to Connections; a refusal caused by a turn's mark says so; schedule rules and their 20-rule cap, which schedules can't run and who approved each; apps waiting for you; a Back or Forward press pausing the Agent browser; a refused browser profile; OpenCode helpers that are off; Codex project settings that didn't load; an OpenCode package check's reason; and the modes a runtime has. (DOR-4447, DOR-4678)

### Going back

0.137.0 adds three database changes: a one-shot task's own commands, the launch rules a room seat's chat needs, and DorkOS's own record of what a person did in a mini app. To go back, install 0.136.0. It ignores them and starts normally. Settings need no change.

- Before you go back, take the commands off any one-shot task, or delete it. 0.136.0 sees it as a task with no schedule and never runs it on its own, but a run you start by hand there takes its commands along unchecked. If you come back to 0.137.0, a one-shot task that never ran on 0.137.0 runs once.
- A task an agent moved to Never ask keeps its schedule and its commands. 0.136.0 doesn't check each program, or the agent's own level, before it runs.
- Reading mail, a web page or another app no longer marks the turn, so a send after it doesn't ask first. A task or agent you set as one that reads outside text loses that setting until you come back.
- The apps and actions this release added to the spending and one-by-one lists go back to how 0.136.0 treats them: Read and write covers them again, and their paid actions skip your monthly limit. Picks you made stay. A mini app's paid reads stop counting against your monthly limit.
- Don't link your DorkOS account again while on 0.136.0. There, it can give agents back changes the Read and write update set back to Read.
- Changes this release added to "Confirm it's you" go through without your password again. Cards waiting on those changes end.
- A mini app edit waiting for your OK stays waiting. But if its agent is at Full, the next change to that mini app's files starts it with no card, whoever made it.
- Mini apps can't check DorkOS's record of what you did. The record is kept and works again when you come back.
- A room chat DorkOS restarted after a Claude server error is no longer held to its first account and how it's paid for. Let room posts finish before you go back.
- Two new Inbox notices, about folder rules too long to show and a Remote Access confirmation refused after five wrong passwords, don't show. They may still count on the unread badge until you mark all as read.

Older releases (v0.1.0 – v0.136.0) are archived in [changelog/archive/CHANGELOG-v0.1.0-to-v0.136.0.md](changelog/archive/CHANGELOG-v0.1.0-to-v0.136.0.md).

[Unreleased]: https://github.com/dork-labs/dorkos/compare/v0.146.0...HEAD
[0.146.0]: https://github.com/dork-labs/dorkos/compare/v0.144.1...v0.146.0
[0.144.1]: https://github.com/dork-labs/dorkos/compare/v0.144.0...v0.144.1
[0.144.0]: https://github.com/dork-labs/dorkos/compare/v0.143.0...v0.144.0
[0.143.0]: https://github.com/dork-labs/dorkos/compare/v0.141.0...v0.143.0
[0.141.0]: https://github.com/dork-labs/dorkos/compare/v0.140.1...v0.141.0
[0.140.1]: https://github.com/dork-labs/dorkos/compare/v0.140.0...v0.140.1
[0.140.0]: https://github.com/dork-labs/dorkos/compare/v0.139.0...v0.140.0
[0.139.0]: https://github.com/dork-labs/dorkos/compare/v0.138.0...v0.139.0
[0.138.0]: https://github.com/dork-labs/dorkos/compare/v0.137.0...v0.138.0
[0.137.0]: https://github.com/dork-labs/dorkos/compare/v0.136.0...v0.137.0
