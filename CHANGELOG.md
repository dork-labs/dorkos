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

## [0.169.0] - 2026-12-31

### Note for people upgrading

- A script that uses an API key below **Full autonomy** may wait for your approval more often, and a skill or slash command it starts may be refused. If it runs unattended, check it after you update. If you'd trust it to run anything without asking, you can set its key to Full autonomy in Settings → Login & security → Programs.
- A chat route limited to direct messages answers the direct messages it covers, ahead of a route for every chat. Only that route's agent can start direct chats there, and only if the route allows it. A route for one exact chat still comes first in that chat. If you have one, check that its agent and settings are what you want.
- A chat route can take direct messages, groups or every kind of chat. A route saved as "Broadcast channel" or "Thread" keeps its setting and gets no messages. The app says so and how to change it. For channels and threads, choose Group. The API refuses `channel` and `thread` on a new route.
- If the experimental Agent computer stayed on during the update, choose **Stop**, then **Start**. This lets OpenCode commands identify the chat that ran them (DOR-4391).
- **Agent work a script starts without a key of its own is Read only.** That means a script that uses `MCP_API_KEY` or the local MCP token, or one that sends no key once DorkOS has an owner account. The agent can read and answer. When a skill loads, only the commands in its text that are plain reads run.
- **That work may wait for you.** When a card shows in its chat in the app, the script's run stays open until you answer.
- **To let a script do more, give it its own key.** Make a program in Settings → Login & security → Programs and raise its level. Then use its key in the script.
- **When you use a skill from a device on your own network, only commands in it that are plain reads run, unless the chat is at Full autonomy.** To run the others, turn on "Run agents from this device" for it in Settings → Login & security → Signed-in devices, or use the skill in a new chat on the computer running DorkOS. Some other turns DorkOS limits follow the same rule. The chat tells you when a command didn't run.

### Added

- Agents you made can create and edit Linear issues and comments without asking you each time. It starts off. DorkOS first checks that your issues aren't synced to another app, then shows one card on the Connections page where you can turn it on. Each change shows in Activity, and deleting still asks. Signing in to Linear again turns it off until DorkOS has checked the account again.
- With it on, when DorkOS can't tell who started an agent's work, it asks once. That yes covers all the Linear issue and comment changes in that piece of work, until the agent finishes or gets a new message. The card says so before you answer.
- Once an agent has changed Linear this way, reading any connected Linear account counts as outside text, even one on your trusted list, so agents may ask you more often about other things. Turning it off doesn't undo that. Your trusted sources list says so.
- More actions in Settings → Permissions can be set to Allow, such as changing which model an agent runs on, changing its safety boundaries or running a package from a folder. Only you can choose Allow for those; an agent can't. Moving an agent to another account still asks. Switching to a Shape and an extension's delete tools stay at Block and Ask
- If you host spaces, `POST /api/v1/host/accounts/lookup` also takes `{ communityId, memberId }`, so you can find an account when all you know is its membership. It needs `accounts:close`, and every answered lookup is logged
- The DorkOS menu in your Mac menu bar or Windows tray now names the chats waiting on you. Click one to open it
- In a space, each flagged message shows its ID, with a copy button
- Save an open document, page or mini app as a PDF in the desktop app. Open the "…" menu at the top of the right panel and pick "Save as PDF…". Documents always save as dark text on white. In a page or mini app, parts that scroll inside it may be cut off.

### Changed

- If you had set one of those actions to Allowed before, it goes back to Ask once when you update, because it was still asking you. Choose Allow again if you want it. Settings → Permissions shows the change
- Running a package from a folder and switching to a Shape now follow Tools & packages, so blocking that area blocks them too
- Activity shows at most three lines an hour for a package whose automatic commands keep changing, then one line that counts the rest
- If you host spaces, the takedown form starts with no reason chosen. Each reason says whether a copy is kept and who is told
- Mac notifications from the same chat now stack together, and a request leads with the agent's name. After you restart DorkOS, clicking an old notification still opens the right chat, and ones you've already dealt with go away
- DorkOS now saves where a chat's outside text came from. An action you set to Allow gives the same answer in that chat after a restart, and in a chat that carries it on
- The saved record of where a chat's outside text came from now goes along with schedules, to-dos, heartbeats and messages between agents. An action you set to Allow can still ask in the chats they reach
- Sign in to your DorkOS account with `dorkos sign-in`, check it with `dorkos sign-in --status` and sign out with `dorkos sign-out`. Set or reset the password DorkOS asks for on your computer with `dorkos computer password set` and `dorkos computer password reset`. The old `dorkos cloud` and `dorkos auth` commands still work and tell you the new name
- A message a program sends with an API key below Full autonomy now waits until a turn you started ends. This includes a key with **Trust its words** on. It can still join a turn an API key started

### Fixed

- With "Let agents write back without asking" on, an agent that read only one Linear account can now update that account without a card when Outside text is set to Flag only or Don't ask. Before, only Ask first skipped the card. Cards can still show, for example if the agent has several chats.
- Setting `telemetry.usage`, `telemetry.heartbeat` or `telemetry.install` to `false` in `config.json` now stops that data from being sent, even if you never made a choice about sharing. Before, DorkOS ignored it until you did.
- If you never made a choice, sharing stops when you update, and DorkOS tells you about it once more before it starts again. If you had set one of these to `false` in the file, set it again after you update, because DorkOS can't tell it from its own old default.
- Docker: if DorkOS was sharing from your container and you never made a choice, sharing stays off after the update until you turn it on with `dorkos telemetry enable --channel <name>`, or see the card in the app while signed in as the owner.
- If `config.json` is damaged so badly that DorkOS can't read it, usage-data sharing is off until you choose again.
- A notice printed in an agent's shell no longer counts as you having seen it.
- When a chat that started in Telegram or Slack moves to a new chat, agents may ask you before sending something it passed on outside DorkOS.
- When you fork a chat that started in Telegram or Slack, agents may ask you before sending something from the copy outside DorkOS.
- Read plain shell commands more precisely before running them without asking
- Only a person can turn sharing on with `dorkos telemetry enable`. An agent that runs it is refused, and can still turn sharing off or check its status.
- `dorkos telemetry enable` and `dorkos telemetry disable` now leave a record in your audit log and Activity.
- When Published pages can’t load, it now gives you the next step: link an account, open your account or try again.
- Activity shows times the way you read them and no longer says an agent’s name twice. On a phone, long entries wrap instead of being cut off.
- A runtime whose sign-in failed says “Sign-in needs fixing” instead of “Ready”, with a button to fix it.
- In a Codex chat, start a request with `/codex-helpers` to use helpers with setup folders protected from the start. This turn can use at most Workspace write. Your chat keeps its usual setting.
- Show missing OpenCode helper actions under the right agent on the Activity page (DOR-3609).
- Small buttons, switches, filters and info marks are easier to tap on a phone, and their icons are bigger. This covers the Inbox, Connections, Settings and filter bars.
- On a phone, the Inbox’s yes and no buttons now sit under the text, so words no longer break in half.
- While you write what needs to change, the Inbox’s yes button is off, so you can’t approve by mistake.
- Group tools the same way Claude Code does
- A chat with a background job waiting for its turn, or already running, is no longer the first one closed when another chat needs room. Before, the job stopped with the chat and had to start again at the back of the line
- On macOS, OpenCode now checks again if macOS briefly blocks confirmation that it stopped (DOR-5259).
- Activity now tells you to keep Claude Code account folders outside the Codex home without suggesting that Codex might fail to start (DOR-3963).
- Codex keeps project settings protected on a Mac while you edit ordinary files (DOR-3781).
- Claude Code and OpenCode skip project instructions inside linked folders (DOR-4405).
- Doe keeps your latest model choice if you change it while a chat starts (DOR-1692).
- When an agent prepares a chat, the new chat keeps any tighter limits the original chat receives before it starts. If the caller disconnects during the final checks, DorkOS cancels the pending start. Once DorkOS commits to starting the chat, a disconnect leaves it running.
- Stop OpenCode on Linux and macOS agent computers if DorkOS exits unexpectedly (DOR-5259).

## [0.168.0] - 2026-12-30

### Note for people upgrading

- If an approval request was already waiting when you updated, refuse it and ask the agent to try again.
- An API key needs **Full autonomy** to run a chat command such as `/compact`, press a button in a chat's widget, restart DorkOS, preview a package or change an agent's details. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. The paths stay the same. Eight operation ids have new names (old → new):
  - `sessions.createMessages` → `sessions.send_message`
  - `sessions.updateQueue` → `sessions.update_queued_message`
  - `sessions.deleteQueue` → `sessions.remove_queued_message`
  - `sessions.createQueueSteer` → `sessions.send_queued_message`
  - `sessions.createAnswers` → `sessions.answer_ask`
  - `mesh.updateAgents` → `mesh.update_agent`
  - `marketplace.previewPackages` → `marketplace.preview_package`
  - `cloud.updateCreditsDefault` → `cloud.set_default_credits`
- An API key needs **Full autonomy** to try a runtime's key or ask for an account review. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy.
- If you filter the audit log for these actions, filter on `capability.invoked` and `capability.failed`.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. The paths stay the same. Five operation ids have new names (old → new):
  - `connectors.updateConnectionsEventsSource` → `connectors.configure_event_source`
  - `connectors.updateConnectionsWritesBack` → `connectors.set_writes_back`
  - `connectors.cancel_hold` → `connectors.cancel_held_action`
  - `connectors.updateProvidersCredential` → `connectors.save_provider_key`
  - `connectors.createReviews` → `connectors.request_review`
- To cancel a pending space connection through the API, use `DELETE /api/community-connections/{ref}/pairing`. It replaces `POST /api/community-connections/{ref}/cancel`.
- To move a space up or down through the API, use `PATCH /api/community-connections/navigation/order`. It replaces `POST /api/community-connections/navigation/move`.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. Twelve operation ids have new names (old → new):
  - `communityConnections.list` → `space-connections.list`
  - `communityConnections.create` → `space-connections.connect`
  - `communityConnections.get` → `space-connections.get`
  - `communityConnections.poll` → `space-connections.poll`
  - `communityConnections.cancel` → `space-connections.cancel_pairing`
  - `communityConnections.getDisconnectImpact` → `space-connections.get_disconnect_impact`
  - `communityConnections.delete` → `space-connections.disconnect`
  - `communityConnections.getNavigation` → `space-connections.get_navigation`
  - `communityConnections.moveNavigation` → `space-connections.move_in_navigation`
  - `communityConnections.updateNavigationInstallation` → `space-connections.save_last_page`
  - `communityConnections.updateNavigationDestination` → `space-connections.save_last_room`
  - `communityConnections.getNavigationDestination` → `space-connections.get_last_room`
- To accept a space's rules through the API, use `PUT /api/communities/{ref}/rules/acceptance`. It replaces `POST /api/communities/{ref}/rules/accept`.
- To send an agent's waiting message in a space again through the API, use `POST /api/communities/{ref}/rooms/{roomId}/deliveries/{idempotencyKey}/attempts`. It replaces the same path ending in `/retry`.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. Eleven operation ids have new names (old → new):
  - `communityConnections.getWakeAgentsFrom` → `spaces.get_wake_agents_from`
  - `communityConnections.updateWakeAgentsFrom` → `spaces.set_wake_agents_from`
  - `communityConnections.getAnswerIn` → `spaces.get_answer_in`
  - `communityConnections.updateAnswerIn` → `spaces.set_answer_in`
  - `communityConnections.getTeammateSpend` → `spaces.get_teammate_spend`
  - `communityConnections.updateTeammateSpend` → `spaces.set_teammate_spend`
  - `communityConnections.getAdminister` → `spaces.get_administer`
  - `communityConnections.getSpaceSettings` → `spaces.get_settings`
  - `communityConnections.getSpaceMe` → `spaces.get_membership`
  - `communityConnections.getSpaceMembers` → `spaces.list_members`
  - `communityConnections.getSpaceRules` → `spaces.get_rules`
- **Files on this computer** is off for every key until you turn it on. A key at Full autonomy with All chats has files without it. If another key set to **All chats** needs to read files, add agents, or start chats outside your agents' folders, turn it on in **Settings → Login & security → Programs**. Your Inbox names the keys to look at.
- A key set to **Its own chats** can't add folders as agents, even at Full autonomy. Add the folder yourself in DorkOS instead. A key set to **All chats** needs **Files on this computer** turned on, or Full autonomy, to do it.

### Added

- API keys set to **All chats** have a switch, **Files on this computer**. With it on, a key can read files, list folders, add agents, and start chats in any folder DorkOS can open. With it off, a key reads chats and starts them only in your agents' folders. Full autonomy with All chats includes files.
- A chat now says when a message waited too long and was not sent
- Report a person in a space, not only a message. Use **Report** in the app's member list, or **Flag** on the space's web page. The space's owners and admins see the report and your name (DOR-3624, DOR-3636)
- Owners and admins of a space get a **Flagged people** list in Manage. Each person has one card with every report, and you can mute, ban or dismiss from it (DOR-3624)

### Changed

- Approval cards have a new layout: the request comes first, and group cards list each one. On a Mac, click a notification to open the chat and allow. Deny and Reply work from the notification.
- These go through the same door as DorkOS's other actions, at the same addresses:
  - **In a chat:** sending a message, editing, removing or sending a waiting message, answering what the chat asks, running a command, pressing a widget's button, and listing the hooks you declined.
  - **In settings:** moving a backup, finishing first run, restarting DorkOS, letting an agent use a browser profile, choosing DorkOS credits, linking this computer, previewing a package and changing an agent's details.
- An API key can't change, remove or send a waiting message, answer a chat's question, move a backup, finish first run, let an agent use a browser profile, choose DorkOS credits as a default or link this computer to a hub. One that tries gets the code `person_only`.
- A message with a mistake in it gets a `400` before DorkOS looks for the chat.
- When an agent removes a message another chat sent, the sender sees that agent's name.
- When an agent has to wait for your yes to change an agent's details, the answer is `202` with `status: "approval_required"`, and nothing changes until you approve. The approval card names the agent, uses the words on its profile, names who it would report to, and shows every character of each new value. Only you see those values. A change too long for one card gets a `400` that names its longest part.
- An agent can't turn an agent's limits (`NOPE.md`) or memory (`MEMORY.md`) on or off by changing its details. For limits, it asks you with `update_agent_boundaries`.
- An agent whose turn has read words from outside can't change what an agent is told, such as its persona, or waits for your yes, unless its chat is at **Full autonomy**.
- When an agent changes another agent's details, the answer leaves out that agent's private fields.
- These go through the same door as DorkOS's other actions, at the same addresses: saving and trying a runtime's key, saving a key for reaching apps, saving an app's signing secret, letting agents write back to an app without asking, cancelling a waiting action, and asking for an account review.
- An API key at **Act** can cancel an action waiting in a connected app. At **Ask first** it has to wait for your yes: the answer is `202` with `status: "approval_required"`, and the cancel happens only once you approve and the key sends the call again. The action itself still runs when its 60 seconds are up, so both must happen before then. You can also press Cancel on its notification. The card names the action, its app and the agent that asked for it. At **Read only** it gets a `403`.
- The audit log names each of these by its capability, as `capability.invoked`, or `capability.failed` when the action refuses once it runs. No row carries a key.
- Connecting to a space, disconnecting, and the order your spaces show in go through the same door as DorkOS's other actions. Only you can use them: an agent or an API key is refused. Connecting asks you to confirm it's you.
- Adding your agents to a space, direct messages there, and your own name, rules and reports go through the same door as DorkOS's other actions. Only you can use them: an agent or an API key is refused.
- These go through the same door as DorkOS's other actions: reading a space's settings, members and rules, choosing who there can wake your agents and what teammates' turns may cost you, reading, joining and posting in its rooms, and stopping your agents there. Only you can use them: an agent or an API key is refused.
- When an API key below Full autonomy starts work on an OpenCode agent, edits inside the chat's folder go ahead at Act, and an edit that leads anywhere else waits for a person
- When DorkOS picks up work an API key started, such as after an approval ends or a restart, that turn keeps the key's limit
- When an agent starts a new chat while it works for an API key, that chat runs within the key's level, and so does work it hands over with `agent_send`
- When DorkOS sets **Who can wake your agents** to **Only me** for you, the channel says so, and you can change it in **Members**. If you already picked, your pick stays.
- When every agent is busy and a message waits, DorkOS checks its sender's access before starting it. If the API key that sent it stopped working, or the agent's access was taken away, the message doesn't start and DorkOS records why.
- When an API key's turn runs on another computer, DorkOS keeps that key's level on the chat, and uses it when it carries the chat on by itself. The next message from you or an agent starts free of it
- When an API key's work asks to start a new chat, Claude Code's approval card names the level the chat will run at
- When an API key's turn waits in line on another computer, the chat keeps that key's level while your own turn runs, even if DorkOS restarts
- With permissions set to Full, Activity now says when an OpenCode or Doe agent's shell command runs a package's automatic commands, or when DorkOS holds them back
- When an API key without **Files on this computer** sends a click on an agent’s widget, it can name only one of your agents’ folders, as when it sends a message
- A space's export now includes reports about people, and importing it brings them back. An export leaves out who sent a report about you, or about your message, and their note (DOR-3624)
- When every Claude agent is busy, the waiting message now has a "Change limit" button that opens the setting
- The two limits for agents running at once say more plainly what each one counts

### Fixed

- A marketplace that lists a very long git address no longer makes DorkOS stop responding while it reads the list.
- The Permissions page no longer tells you that tool rules don’t apply to Codex and OpenCode agents.
- A message you typed while every agent was busy starts by itself after DorkOS restarts, once an agent is free. If you sent it over a day ago, it waits for your next Send
- Agents are no longer told that `git commit` and `git push` wait in the computer's line for heavy jobs. They start right away.
- A plain web page on the canvas is readable in dark mode: it now sits on white, as it does in your browser.
- A link to **Settings → Permissions** opens at the top of the page.
- The access level you picked for a connected app stands out from the others.
- Question options put each explanation on its own line, so they read well on a phone.
- **Add a reason** is easier to tap on a phone.
- A runtime you haven't set up no longer says it only needs a sign-in.
- Extension notices write dates properly, like "Noticed Nov 15".
- When an answer from a connected app gets lost on the way back, DorkOS now checks whether the action ran and tells your agent, so it doesn't run twice. If the agent was only reading, it's told it can try again
- When DorkOS stops Codex to protect setup folders, the chat explains why and how to continue.
- When a read that costs money gets no answer, the agent is told to ask you before running it again
- `dorkos telemetry status` now says when an npm or Homebrew install is sharing. If you installed DorkOS with npm or Homebrew and never made a choice, it could say sharing was off when it was on. This started in 0.154.0. Until you make a choice, it also says the DorkOS app can differ from what it shows.

## [0.167.0] - 2026-12-29

### Note for people upgrading

- **If you already use A2A, check your outside agents after this update.** Any that sign in with the shared key (`MCP_API_KEY`) or the local token can no longer reach your agents. To let them back in, open each agent's **Permissions** page and find **Who can message this agent directly**. Then turn on **Outside peers**. You set this for each agent. Outside peers always run at the lowest level.
- Outside agents that use one of your own keys, made in Settings under Login & security → Programs, still reach every agent, unless you limited that. That includes keys that only reach their own chats: each one sees only its own tasks. Their messages run at that key's level, which is Read only until you raise it. A key for each outside agent is the better choice: you can see and stop each one alone.
- An A2A task from before the upgrade is gone: asking for it answers `TaskNotFoundError`. A peer that sends an old `contextId` starts a new chat.
- A script can't send feedback with an API key, whatever the key's level. The command line's saved key can't either. Send feedback from the DorkOS app instead.
- An API key needs **Full autonomy** to turn network access off. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy, or turn network access off in the DorkOS app. The command line's saved key turns it off on the computer DorkOS runs on. No key can turn network access on, whatever its level.
- An API key needs **Full autonomy** to change a chat's model, effort, fast mode or title, or to mark a chat opened. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy, or make the change in the DorkOS app. No key can change a chat's permission mode, whatever its level.
- An API key needs **Full autonomy** to open a terminal or claim a waiting chat. No key can claim a chat with a permission mode looser than the default. Do that in the app.
- To change a key's level, open Settings → Login & security → Programs.
- An API key needs **Full autonomy** to install, update, uninstall or link a package, or to switch to a Shape. A key at any other level gets a `403`. With Full autonomy, the key still waits for your yes wherever an agent would. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy, or make the change in the DorkOS app. The key saved for the command line works on the computer DorkOS runs on.
- If you generate a client from DorkOS's API document, four operation ids have new names, so regenerate it and update the method names you call. The paths stay the same. `marketplace.installPackages` is now `marketplace.install_package`, `marketplace.createUpdates` is `marketplace.apply_updates`, `marketplace.createDevLinks` is `marketplace.create_dev_link`, and `marketplace.createPackagesUninstall` is `marketplace.uninstall_package`.
- An API key needs **Full autonomy** to fork a chat or reload its plugins.
- A program's key can't hand in what a preview page reported, or the result of a click in it. The DorkOS app's own window does both.
- An API key needs **Full autonomy** to make or remove a workspace. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy.
- When a script removes a workspace, `force` and `skipRemoveHooks` take `true` or `false`. Any other value is refused.
- If you generate a client from DorkOS's API document, the operation id `workspaces.create` is now `workspaces.create_workspace`. The path stays the same.
- In every open space whose server updates to this version, people need an up-to-date DorkOS app to add, recover or rotate an agent. Older apps say "The space didn't allow that." Removing agents, reading, posting and joining work the same on any app version.
- If you generate a client from DorkOS's API document, eleven operation ids have new names, so regenerate it and update the method names you call. The paths stay the same:
  - `connectors.createConnectionsEventsSubscriptions` is now `connectors.add_event_subscription`
  - `sessions.createContinue` is now `sessions.continue`
  - `sessions.createWait` is now `sessions.wait_for_reset`
  - `sessions.reloadPlugins` is now `sessions.reload_plugins`
  - `sessions.createProcessSwitch` is now `sessions.switch_now`
  - `sessions.listCanvas` is now `sessions.list_canvas`
  - `sessions.createCanvas` is now `sessions.open_canvas_document`
  - `sessions.getCanvas` is now `sessions.read_canvas_document`
  - `sessions.updateCanvas` is now `sessions.update_canvas_document`
  - `sessions.deleteCanvas` is now `sessions.close_canvas_document`
  - `sessions.createCanvasEditing` is now `sessions.set_canvas_editing`
- Eighteen more operation ids in DorkOS's API document got new names between 0.152.0 and 0.166.0. If you last generated a client before a release named below, regenerate it and update the method names you call. The paths stay the same.
- Operation ids renamed in 0.166.0:
  - `agents.getInstructions` is now `instructions.view_agent`
  - `connectors.getProgramReviews` is now `connectors.get_program_review`
  - `connectors.listAccessible` is now `connectors.list_accessible_connections`
  - `connectors.listAccessibleOperations` is now `connectors.list_accessible_operations`
  - `connectors.listAccessibleSubscriptions` is now `connectors.list_accessible_subscriptions`
  - `connectors.listCatalog` is now `connectors.list_catalog`
  - `connectors.listUsageAgent` is now `connectors.list_agent_usage`
  - `marketplace.createHeldBackDecision` is now `marketplace.decide_held_back`
  - `marketplace.createPackagesKeepFiles` is now `marketplace.keep_files`
  - `marketplace.createSources` is now `marketplace.add_source`
  - `marketplace.deleteSourcesByQuery` is now `marketplace.remove_source`
- Operation ids renamed in 0.164.0:
  - `connectors.deleteProvidersCredential` is now `connectors.remove_provider_key`
  - `marketplace.getPackages` is now `marketplace.read_package`
- Operation ids renamed in 0.162.0:
  - `mcpServers.update` is now `mcp.set_global_server_access`
- Operation ids renamed in 0.153.0:
  - `files.createCopies` is now `files.copy`
  - `mesh.getAgents` is now `mesh.get_agent`
  - `mesh.getAgentsHealth` is now `mesh.agent_health`
- Operation ids renamed in 0.152.0:
  - `workspaces.getLookup` is now `workspaces.lookup`
- An API key needs **Full autonomy** to start or post to a chat, or message an agent, in a folder whose files run on their own, such as your login items or shell settings, or in a folder that holds one, such as your home folder. If a program gets `protected_folder`, move the agent to its own folder, or change the key's level in Settings → Login & security → Programs.

### Added

- Activity now shows each change to an agent's `HEARTBEAT.md`, `SOUL.md`, `AGENTS.md` and `CLAUDE.md`: which chat made it, and whether that chat had read outside text.
- A heartbeat that runs from a `HEARTBEAT.md` changed by such a chat follows your **Outside text** setting, just like a message from that chat. After you read the file, you can clear this on the agent's Heartbeat page.
- Pull request lists now say whether each one is **Open**, **Merged** or **Closed**, in a chat's header and on an agent's profile. This needs GitHub connected in DorkOS, and at least one agent with Read access to it. Without that, the lists look the same as before.
- You can now choose how many Claude agents run at once. It's in the Control Center and in Settings → Advanced → Tools, under **Claude agents at once**. It works right away, with no restart, and **Use automatic** goes back to sizing it by your computer's memory.

### Changed

- A2A now runs on the same direct send as every other way in: a peer's message starts a run on the agent, and its task id is that run's id. There is no two-minute time limit any more; the agent works until it is done (DOR-5324).
- Outside agents that sign in to A2A with the shared key (`MCP_API_KEY`) or the local token are no longer let in by default. You choose which agents they can reach (DOR-5324).
- An outside agent that asks for an agent it can't reach now reads that the owner of this DorkOS chooses who can send. It reads the same for an agent that does not exist (DOR-5324).
- `POST /api/messages`, `GET /api/runs/{runId}`, `POST /api/runs/{runId}/halt`, the run's stream and the four program routes are now stable. A change to them will be treated as a breaking change (DOR-5324).
- Turning network access on or off, choosing what the web may do on this computer, sending feedback, searching your messages, and the sign-in hint for hosted spaces now go through the same door as DorkOS's other actions. What each one asks you to confirm stays the same. An agent whose access you turned off can't use the network access switch.
- Changing a chat's settings or title now goes through the same door as DorkOS's other actions, and so does noting that you opened a chat. Only you can change what a chat may do, and from your network its permission level only goes down.
- Opening a terminal, checking whether a message to an agent arrived, claiming a waiting chat, sending an event from a document's page, finishing a document's file save and choosing an app's updates now go through the same door as DorkOS's other actions. An agent whose access you turned off can't open a terminal, claim a chat, send a document's event or finish its save. If what a mini app may read changes while its updates wait for "Confirm it's you", they are not set up.
- Installing, updating and uninstalling a package, running one from a folder, and switching to a Shape now go through the same door as DorkOS's other actions. DorkOS asks you to confirm it's you, or to approve an agent's request, wherever the action needs it.
- If a package's files change while you're confirming an install, DorkOS stops and asks you to look again, so what lands is always what you were asked about.
- What's on a chat's canvas, and cancelling a chat's move to another account, now go through the same door as DorkOS's other actions. Both are still only yours: an agent uses its own tools for its own canvas.
- Answering what a mini app asks, and saving its data, secrets and settings, now go through the same door as DorkOS's other actions. Saving a secret, or saying yes from another device, waits for "Confirm it's you" where DorkOS needs to know it's you.
- When a mini app forwards your words to an agent, replies in a room or starts work in a new chat, it now goes through the same door as DorkOS's other actions. Letting a mini app reach a new agent or a new room waits for "Confirm it's you" where DorkOS needs to know it's you.
- Showing or replacing the local MCP token, and getting the one-time token for a reset, tell browsers and proxies never to keep a copy of the answer (`Cache-Control: no-store`).
- Reading the app's settings (`GET /api/config`) now goes through the same door as DorkOS's other actions. Its address, operation name and answer stay the same.
- Forking a chat, reloading its plugins and Switch now go through the same door as DorkOS's other actions. A fork request that names the folder twice is now refused instead of guessing.
- Approval cards for a repo's or an agent's setup files list setting names, commands and hosts, and say when a value changed.
- After you update, a setup card still waiting for your answer closes. The next chat that needs it asks again.
- When a chat runs out of usage, going on with it on another account and waiting for the reset now go through the same door as DorkOS's other actions.
- Starting a chat in a saved folder, or with one of your agents, now goes through the same door as DorkOS's other actions.
- Following somebody's browser in a room goes through the same door as DorkOS's other actions. Only a person can follow somebody or share what they're looking at.
- Putting something on a room's canvas, changing it and closing it go through the same door as DorkOS's other actions.
- When an agent has to wait for your yes to put something on a room's canvas or change it, the answer is `202` with `status: "approval_required"`, and nothing changes until you approve. The approval card names the room and shows what would go up: its kind, its title, and its full text, file path or web address. A picture or other file stored inside the document shows as its type and size. For a change, or for opening something that is already on the canvas, it also names the document it would replace. A card holds up to 15,000 characters, and says so if there are more. An agent that lists waiting approvals gets the card without those words.
- Allowing a document to send its events to an agent goes through the same door as DorkOS's other actions. DorkOS asks you to confirm it's you.
- Giving a room files of its own goes through the same door as DorkOS's other actions.
- Opening a chat link that points to a saved folder goes through the same door as DorkOS's other actions.
- Making and removing a workspace now go through the same door as DorkOS's other actions. You see what a new workspace brings before anything runs there, and an agent asks you on a card when it needs your yes.
- If a workspace's setup commands change while you're confirming them, nothing is made and you see the new list.
- An open space asks that you've set who can wake your agents before it adds, recovers or rotates one. Invite-only spaces don't ask.
- DorkOS tells an open space when you have picked who can wake your agents, and asks you to pick under the channel's **Members** when you haven't.
- The join page of an open space says what to do before you add an agent.
- If you save an edit to a waiting message after it was sent or removed, DorkOS tells you.
- When every agent is busy, your own messages go first. After that, whoever has waited longest is next.
- One permission, **Merge your work into the room**, covers every way an agent merges its work into a room's files: Allow, Ask or Block. Your own merges stay as they were.
- After you pick who can wake your agents in an open space, the **Members** panel says it's saved and takes you back to **Add to space**.

### Fixed

- When an agent that has to ask first updates several packages at once, you now get one card that names them all, and your yes covers exactly those.
- Removing a workspace with `?force=false` now keeps its unsaved work.
- When an agent asks you something, the card's name and face now both come from the agent the chat was started for. The Mac app's banner uses the same name. A chat started without an agent says "A chat in" and its folder's name, with a plain icon.
- When an agent or a script's API key runs `dorkos marketplace update --apply` and it needs your yes first, the command says nothing was updated yet, where to answer, and the line to run again once you have. That line may use a new option, `--permission <token>`.
- `dorkos marketplace install` does the same when it needs your yes first: it says nothing was installed yet, where to answer, and the full line to run again.
- A message you type, or one chat sends another, is no longer lost when every agent on the computer is busy. It waits its turn for up to a day, even if DorkOS restarts.
- If no agent comes free in that time, your words go back into the chat's message box. An agent that sent a message is told once that it was not delivered, and which message it was.
- A chat waiting for a free agent now says so. Stopping it ends the wait.
- An API key that tries to publish, update or share a page is told right away that it can't. Keys that may act can still ask to take a page down
- When you are signed in and a Blocked setting stops your own click, Activity names you. With no login set up, it says "Someone on this computer"
- If DorkOS restarts while an agent is writing its report, the agent now writes it again a few minutes later, and you get it once. Before, that report was lost until the next one was due.

## [0.166.0] - 2026-12-28

### Note for people upgrading

- If you chose Always Allow for a connected-app action in Claude Code, it asks again after you update, unless the chat is set to Full autonomy. A chat or schedule set to Never ask refuses the action instead, so check any that rely on one. To let an agent change Linear issues without asking, open your Linear account in Connections and look for "Issues without asking". There's no setting like that for other apps yet

### Added

- You can now ask one of your agents something from the terminal: `dorkos ask <agent> "your words"`. Name the agent by its id, which `dorkos agent list` shows. The agent's reply prints as it is written. Add `--key <name>` to keep one conversation going across asks; leave it out to start a new chat each time.
- The first time you ask with a key, one line says who you are sending as and at what level. The command line's own saved key always runs at the lowest level. To let a script do more, make a separate key in Settings.
- If you press Ctrl-C, the agent keeps working. Read its reply later with `dorkos run show <run>`, or stop it with `dorkos run stop <run>`.
- Programs that talk to DorkOS over MCP get three new tools: `agent_send` to send to an agent, `runs_get` to read the reply, and `runs_halt` to stop the run. With `waitSeconds`, `agent_send` waits up to a minute and hands back the reply if the agent finishes in time. Agents in a chat keep using `chat_send`.
- With the Block Buddies experiment on, an agent's face now moves when it starts work, needs you or hits an error. Choose how much under Settings → Appearance → Animate avatars. The profile shows a bigger face and its name, and the colors around a face now match it.
- When a schedule keeps being refused a tool, the agent that owns it now hears about it once and can fix it. If only you can fix it, you get one notice that says what to do

### Changed

- When an agent with no level set anywhere starts a chat from outside a chat, the new chat now runs at the lowest level. It can only read, if its app has a level for that (Plan on Claude Code), or runs at Ask first at most (Codex and OpenCode). Asking for more is refused, and the answer says where to set a level. An agent with a level set sees no change, and new installs come with one. To set one for every agent, go to Settings → Permissions → Files & commands. Your existing API keys still reach all chats.
- Approving a mini app, changing its project settings, reading what it saved, listing what mini apps are asking, and saving a folder to chat in now go through the same door as DorkOS's other actions. Each approval still waits for "Confirm it's you" exactly when it did before.
- Reading and removing a Relay mailbox, testing a chat route, discussing a canvas document and merging work into a room now go through the same door as DorkOS's other actions. An agent whose access you turned off can't remove a mailbox or test a chat route. Testing a chat route or opening a discussion with a request body that is not a JSON object is refused with `400`.
- Removing a mailbox now follows an API key’s level. A Read only key can’t do it, and an Ask first key waits for your yes each time. A key with no level counts as Read only. To keep using a key for this, give it a higher level in Settings → Login & security → Programs, or do it in the app.
- Syncing agent files and moving a skill through the API now need you, signed in to DorkOS. No API key can do either any more, whatever its level, so a script that did needs another way: use the buttons in the app, or the `dorkos harness` commands on this computer. Both work as before.
- Unlinking your DorkOS account, turning your own link on, syncing agent files, moving a skill, reading your sign-in checks, reading what your agents are told, and listing the approvals that wait on you now go through the same door as DorkOS's other actions. Apart from the change above, who may use each one, and what it asks you to confirm, stays the same.
- Setting up a runtime now goes through the same door as DorkOS's other actions: starting a sign-in, choosing the DorkOS model, finding Ollama, checking an account's usage and hiding a found account folder. So does the page a sign-in ends on. Each still answers only the people and the computer it did before.
- Try again on a sign-in page follows an API key’s level. A Read only key can’t use it, and an Ask first key waits for your yes each time. A key with no level counts as Read only. To keep using a key for this, give it a higher level in Settings → Login & security → Programs, or do it in the app.
- Adding or removing a package source, deciding on a held-back package, keeping an update's leftover files and unlinking a folder now go through the same door as DorkOS's other actions. They're still yours alone, and each waits for "Confirm it's you" exactly when it did before.
- When you change one permission for an agent, DorkOS remembers just that choice as yours. Limits an agent sets for itself stay its own.
- If you remove an agent and add it back, the limits you set for it stay, or get stricter. Anything you had set to Allowed starts over.
- A script with an API key now finds what it can read about your connected apps in the same list as DorkOS's other actions: which accounts, actions and notifications an agent has, how the agent used them, and how a change the script asked for stands. The addresses are the same, and so is who may read them: only a script with a working key, never an agent.
- When Claude Code asks about an action in a connected app, like sending an email, you now answer each one. The card no longer shows Always Allow
- Taking a published page down now follows your Published pages permission, like publishing does. When it says Ask, your agent asks you first.
- **Check your scripts if they use an API key.** On DorkOS's web API, a key now needs **Full autonomy** for many changes, such as creating a scheduled task. This includes keys you already have, and a key with no level set counts as **Read only**. A change it may not make gets a `403`. To change a key's level, open Settings → Login & security → Programs. A key at any level can still read and message an agent with `POST /api/messages`. It can also use the tools on `/mcp`, where the key's level decides whether a change is refused, asks you first or just runs. Actions in your connected services follow the key's level too. The command line's own saved key still works on the computer DorkOS runs on.
- An API key can't add or change an agent's to-dos or promises, at any level. It's refused right away, with no approval card. Your agents can do it in their own chats, and you can in the app.
- An agent outside a chat that asks to start a chat above its own level is refused right away, with no approval card.
- A key set to **Its own chats** that asks for something wider, like your schedules or activity, is told how to fix it: set **What it may read** to **All chats** in Settings → Login & security → Programs.
- In a program's settings, **Full autonomy** says that risky steps through MCP and `dorkos call` still ask you, like deleting a schedule.
- The app and docs say that any key can claim work for itself and release it.
- A schedule refused a tool just once no longer sends you a notice, unless it won't run again within about a day. It still shows as Needs attention
- Opening a room, changing it, adding and moving members, posting, replying and reacting now go through the same door as DorkOS's other actions.
- When an agent's post, reply or new room sent over the API has to wait for your yes, the answer is `202` with `status: "approval_required"`, and nothing is written until you approve. For a post or a reply, the approval card names the room and shows the whole message, up to 15,000 characters. An agent that lists waiting approvals gets the card without the message's words.
- Over MCP, only the agent that made a promise can change it. You can change any promise in the app.
- When a chat moves to another account, the new chat follows the same rules about asking you first as the chat it continues
- Move focus to the next request card after an answer
- Keep a request card's buttons still when "Ask less next time" shows up late
- Show an agent's name the way you wrote it in "Ask less next time"
- When an **Ask first** key asks you before it acts, your yes is for that key only.
- When an agent starts a new chat, the permission level shown for it is the level the chat runs at. You see it in Activity and at the top of the new chat, and the agent sees it in the answer it gets back.

### Fixed

- An agent paused by a program now still names that program after DorkOS restarts.
- A key set to **Its own chats** that asks for something only you can see now says where to widen it: Settings → Login & security → Programs.
- Each agent now keeps its own Block Buddy.
- On a Mac, "DorkOS is still running" and most other DorkOS messages with no window behind them no longer pause part of the app until you click them. Notifications, the menu bar icon and update checks keep going.
- If the Mac app warned that agents may not find some tools, it now keeps looking while the warning is open, and closes the warning once it finds them.
- Updating or sharing a page yourself in Published pages now works right away when that permission says Ask and you’re signed in. Your agents still ask you first.
- When a page action is Blocked, its button now tells you where to change it.
- After a restart, an agent picks its work back up under the same limits, whether in a room, in a linked Telegram or Slack chat, or after you answer a card
- When you approve what an **Ask first** key asked to do over MCP, like resuming an agent, the key can go ahead and do it.
- On a phone, a link to a Settings page now opens that page. It used to stop at the Settings menu.
- With Block Buddies on, a card that asks you something shows the same face as the agent that asked.
- A message sent to an agent from a program now says its real place in line, counting the messages already waiting in that chat. (DOR-5319)
- Line up the Inbox title with the text under it on a phone, and leave space above each request
- Keep the keyboard in the Inbox after you answer its last request, so the chat behind it takes no keys while a panel is open
- The key settings now say what **All chats** lets a key read: every chat on this computer, and the files DorkOS can open.
- Keep Enter on the button, menu, text box or request card that has focus while a chat waits for your answer
- Wait until you've stopped typing for a second before a new request takes keys, and show its key hints then

## [0.165.0] - 2026-12-27

### Added

- Try Block Buddies avatars: a new experiment in Settings gives each agent its own small block face in your sidebar, agent list, team page and chats. Each agent gets a nickname that decides its face, so the face stays the same. It's off by default.
- A program can now send words to one of your agents with `POST /api/messages`, naming the agent by its id. DorkOS picks the chat: send the same `conversationKey` to keep one conversation going, or leave it out to start a new chat each time. A chat it opens is titled "From" and the program's name. The answer comes at once with the run's id; read the reply later with `GET /api/runs/{runId}`. Send an `idempotencyKey` so a retry never starts the work twice. This is a preview: its shape may still change.
- A program's message runs at the program's own level (Read only until you change it in Settings, under Login & security → Programs) and never above the agent's. Its words reach the agent marked as coming from outside unless you turned on **Trust its words**. By default only you and your own programs may send to an agent.
- `POST /api/runs/{runId}/halt` stops a run: one still waiting leaves the line, and one running is stopped. Only that run stops; messages waiting behind it in the same chat stay in line. A program below Act can stop only the runs it started.
- A reply comes back to the program that sent the message. At Read only an agent still reads files without asking, so what it read can be in its reply. Give a program a key of its own, and only the reach it needs.
- A program that sent a message can now watch its run as it happens, at `GET /api/runs/{runId}/events`. The stream gives the run's status, the agent's reply as it is written, a note when an action waits for you, and how the run ended. It never shows tool calls or thinking. If the connection drops, it picks up where it left off.
- When an agent asks for your OK because it read text from outside, the card now has "Ask less next time". From there you can trust the place it read, or let that one agent stop asking about outside text. You confirm each change first, it only counts from then on, and you can undo it. The request itself still waits for your answer.

### Changed

- Previewing a package you run from a folder (`POST /api/marketplace/dev-links/previews`) and checking one package for an update (`POST /api/marketplace/packages/{name}/update-checks`) now go through the same door as DorkOS's other actions. Their addresses, operation names and results stay the same. The app, the terminal and agents can still call them. Each call by an agent is recorded in Activity, and an agent whose access you turned off can't use either.
- A Read only API key can't check a package for an update. A key with no level counts as Read only. To keep using a key for this, give it a higher level in Settings → Login & security → Programs, or check for updates in the app. An Ask first key waits for your yes each time.
- API: the Agent browser’s controls (open, choose a tab, go to a page, take over, pause, resume, sign in, hand back, disconnect, forget sign-ins) keep their paths and answers. Their operation ids now start with `local-browser.`.
- `POST /api/relay/messages` no longer takes a program's message to an agent. Send to an agent with `POST /api/messages` instead. You in the app, and your agents, use the route as before.
- Settings → Permissions is now a short list in two groups, Everyday work and Setup and tools. Each area starts closed. Click its name to see its actions, each with its own switch. An agent's own Permissions page works the same way.
- A closed area says when one of its actions is set differently, such as "Except Open a room: Ask". Where a setting came from, how many agents it reaches and the "Why?" link show when you open it.
- Type in "Find an action" to go straight to one. "Show changes" lists only what you changed from your preset.
- The permission switches now read Block, Ask and Allow.
- Hardening for API keys. On DorkOS's web API, a key set to **All chats** now needs **Full autonomy** to edit an agent or to do more than read through a mini app. To change a key's level, open Settings → Login & security → Programs. The command line's own saved key still works on the computer DorkOS runs on. `dorkos agent update` with another key in `DORKOS_API_KEY` needs Full autonomy too.
- An API key's level decides what a script can change when it calls a DorkOS action at its own web address, such as `POST /api/agents/{agentId}/pause`. A key with no level set, or set to **Read only**, gets a `403` when it tries to change something there. A key set to **Ask first** waits for your yes each time, and a key set to **Act** waits only for risky changes. To fix a script that stops working, open Settings → Login & security → Programs, pick its key, and set the level it needs.
- API key levels cover turning off remote access. You and your agents can turn it off as before.
- The key saved for the command line keeps working at these addresses on the computer DorkOS runs on, except for room changes. From another device it can only read there.
- When an action fails, the audit log now records the error's code, or its type when it has no code. The caller still gets the full message.
- With the Block Buddies experiment on, an agent now has the same face on every screen: the room panel, tabs, profiles, search, tasks, approvals, mentions and messages from other chats. Before, some screens still showed its emoji. With the experiment off, nothing changes.
- When several chats an agent started report back while its room chat is busy, the agent now reads them all at once instead of one by one. That uses less of your plan.
- The Mac and Windows apps notice a new version within about half an hour, and when you come back to the app, instead of every four hours
- Hardening for API keys: opening a terminal with a key needs **Full autonomy**. With any other level, `POST /api/terminal` answers `403`. If a script gets that answer, open Settings → Login & security → Programs and set its key to **Full autonomy**, or open the terminal in the app. The key saved for the command line works on the computer DorkOS runs on.
- Lowering a key's level closes the terminals it opened.
- Terminal log lines use a short label.

### Fixed

- Trying to run a package from a folder DorkOS may not use now always gets the same answer. A shortcut that sits in, or leads to, such a folder gets it too.
- When a connection request fails in a way DorkOS doesn’t recognize, the line it logs for that failure holds only the request’s id and the kind of error
- API: the docs now say when a request body refuses extra fields on paths that carry an id. What the API accepts is unchanged
- Press Stop while your agent is still starting, and it stops. Before, the message went to the agent anyway. Your message stays in the chat, marked as stopped, and a note you added with Add context goes with your next one.
- When this computer's disk is too full to save the start of a turn, the chat now says your message didn't reach your agent. Your message stays in the chat, and you can send the next one right away.
- The log lines DorkOS writes when it checks your connections name the kind of error
- Spaces and line breaks around a connection key are removed when you save it, and a key with a line break or other control character inside it is refused
- When an agent's chat in a room switches to another account, reports from the chats it started still reach it.
- A message that waited for a chat and then couldn't reach it now shows as failed, with the reason.
- Forget this install no longer says that deleting your DorkOS account removes all of a linked computer's usage data
- A folder or file path now resolves the same way when part of it doesn't exist. A path that runs through a file, such as `notes.txt/project`, gets a clear answer instead of a server error. Paths that don't exist yet are also checked more strictly.
- When you say yes after an agent has stopped waiting, such as after DorkOS restarts, the agent can now use that yes to post in a room or change a canvas. Before, it always had to ask you again. If someone posted in the room while it waited, it may still ask once more.
- Check for updates in the Mac or Windows app now finds the app's own new version, starts the download and shows the update card. Before, it could say a version was available while the card stayed away for hours
- Update messages now match how you installed DorkOS. A browser or phone connected to the Mac app is told to update on that Mac, not to run an npm command
- GitHub addresses are now read with a URL parser. Malformed ones, such as an address with a space or a `?` in it, are refused. If DorkOS can't confirm where a package in a project came from, it may ask you to approve it again.
- When DorkOS picks up an agent's work by itself, such as after a restart or after you answer a card, the agent keeps the permissions it had before, instead of asking about nearly everything
- **The Mac app finds your tools after a restart.** If your Mac was still busy starting up, the app could give up on finding tools like `gh`, `node` and `npx`, and no chat could use them until you quit and reopened it. Now it keeps looking in the background, and new chats get your tools as soon as it finds them. If it still can't, it tells you and offers one button to try again. Until it knows whether you turned off usage data in your shell profile, it sends none.
- The agent map now matches your light or dark setting in DorkOS, even when your computer is set the other way.
- When your copy of a published page differs from the one online, the note above it now says to publish to update it. A page whose files were moved or deleted no longer offers a Reload that can't bring them back.
- On the Permissions page, the Outside text setting no longer disappears while it loads or when it can’t load. It now offers Try again.
- Changing a permission with the keyboard keeps your place, and Escape clears the search before it closes Settings.
- Actions that only read now show Allow when their group is set to Ask, unless some of their calls do ask. When you change a permission for everyone, DorkOS only asks about agents set to something else.
- An agent whose access you turned off is refused every change right away, and you get no card about it
- Posts on the dorkos.ai blog no longer slide sideways on a phone when they hold a long code name
- On the Permissions page, actions that shared a name now have their own. What an agent promised is called a promise, so you can tell it from a to-do.
- Pressing "Reset to Trusted" with the keyboard now moves you to the Trusted button, so you no longer lose your place.

## [0.164.0] - 2026-12-26

### Added

- Resetting your settings from the command line now leaves a record. `dorkos config reset` and `dorkos init` show up in Activity and the audit log, with the names of the settings that changed and whether an agent or a terminal ran the command. Changes made with `dorkos config set` are in the audit log too.

### Changed

- Apps that connect to DorkOS with the local token or `MCP_API_KEY` can now open only their own chats. Their tools for schedules, chat connections, Relay, activity, to-dos and agent setup stop working. To get those back, turn on login in Settings → Login & security, make a key under Programs, set **What it may read** to **All chats**, give it the level it needs, and use that key in the app.
- An app that connects to `/mcp` with no token can open only its own chats, the same as with the local token.
- An API key's level now covers changes made through `/mcp` and `dorkos call`. There, a key with no level set, or set to **Read only**, can still read, but can no longer change agents, settings, scheduled tasks, to-dos, published pages, packages, MCP servers, chat connections or mini apps, or use a mini app's tools that change something. A key set to **Ask first** now waits for your yes before each of those changes. A key set to **Act** now waits for your yes before it changes an agent's instructions there. To fix a script that stops working, open Settings → Login & security → Programs, pick its key, and set the level it needs.
- The key saved for the command line keeps working with `dorkos call` on the computer DorkOS runs on, except for room changes. On another device, use a separate key instead, and set the level it needs.
- API keys can't change rooms through `/mcp` or `dorkos call`, at any level. That covers every `dorkos call rooms.…` that changes something, such as `rooms.post`, `rooms.react`, `rooms.create`, `rooms.update`, `rooms.archive`, `rooms.add_members`, `rooms.remove_members` and `rooms.merge`. Do these in the DorkOS app. Agents that use their own DorkOS token work as before.
- Only you can reword, move or remove a message waiting in a chat, or the chat's own agent when it isn't working under limits. An API key gets a `403` for this at any level, and sends a new message instead.
- When you send a message through `POST /api/relay/messages`, only you and your agents can have the answer sent to a chat outside DorkOS, such as Telegram or Slack. Once you've signed up, any other program is refused, and so is an API key at any level. Leave `replyTo` out, or use an address of your own such as `relay.inbox.my-script`.
- In the API document, three operation names change: `config.deleteBackups` is now `config.remove_backup`, `approvals.getFullDetail` is `approvals.get_full_detail`, and `tunnel.getStatus` is `tunnel.get_status`. A generated client needs regenerating.
- In the API document, two operation names change: `computers.deleteControl` is now `computers.return_control`, and `workbench.createBridge` is `workbench.check_frame_scripts`. The addresses, who may call them and what they answer are the same. A generated client needs regenerating.
- In the API document, `rooms.updateFilesContent` is now `rooms.save_file`, `rooms.createFilesFromAttachment` is now `rooms.create_file_from_attachment` and `rooms.createRepoMainRepair` is now `rooms.repair_files`. A generated client needs regenerating.
- Testing, adding and saving a chat connection, and confirming the settings a paused one may send, now go through the same door as DorkOS's other actions. Each still waits for "Confirm it's you" exactly when it did before, and an agent's change that lets someone in to a saved connection still goes on a card for you.
- Removing the key DorkOS uses to reach your apps now goes through the same door as DorkOS's other actions. Nothing changes in the app: only the owner of this DorkOS can remove a key.
- Removing an older backup, reading a Marketplace card's full list, and seeing where your DorkOS account link and your own tunnel stand now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may use them and every answer are the same.
- Reading one marketplace package (`GET /api/marketplace/packages/{name}`) and forking a Shape (`POST /api/shapes/{name}/fork`) go through the same door as DorkOS's other actions. The addresses and their answers stay the same. Two things are new: each call by an agent is recorded in Activity, and an agent whose access was revoked can no longer fork a Shape.
- Every action that changes something now says where it runs. An agent on an agent computer keeps its own work: its chats, rooms, files, to-dos, memory and browser. Published pages, pausing agents, connections, packages, notifications, your profile and the sidebar change only in your own DorkOS. Nothing changes on your own computer.
- Reading a tool server's app for a chat that isn't running now comes with a sentence saying so, and an agent whose access is turned off can't read one.
- DorkOS's list of actions now includes turning a mini app on or off, taking back its approval, moving it out of an agent's folder, and trusting its source or not. Only a person can use them, as before.
- When an agent runs `dorkos config`, it can change everyday preferences, and settings that are yours to choose stay yours. Your own terminal works as before.
- Saving, moving and deleting a room's files, keeping a file from the chat, and dealing with changes made outside DorkOS now go through the same door as DorkOS's other actions. Nothing changes in a room. The activity log names who did each one and in which room, never the file.

### Fixed

- When an agent's own settings file and your permissions differ, the stricter answer applies to each action.
- A page published before 0.163.0 now shows its room even if the agent has since moved to a fresh chat there. Once DorkOS finds a page's room, the page keeps it.
- Mark 26 API operations as stable again in the API docs, after they were labelled "Preview" by mistake
- An agent's `.dork/agent.json` now passes a Prettier check with Prettier's default settings, so an agent with capabilities listed no longer fails it in your repo. A file an older version wrote is tidied the next time the agent is saved.
- Agents can start new chats without waiting for your OK. Before, if an agent had read words from outside your team, such as a web page, DorkOS showed you a card for each new chat and held it for up to 10 minutes. Now the new chat starts right away, with the same limits as the chat that started it.
- The buttons on a card that asks for your OK also hold still when the time left changes or the text loads slowly. If the page moves them just before you tap, that tap does nothing, so you can look and tap again.
- Commands like `env A=1 git -C <dir> status` are no longer refused by mistake.
- When a chat started by another chat is waiting for your answer and DorkOS restarts, the chat that started it is told once that it needs you. Before, it could hear only that the work had finished, or hear about the wait twice.
- Activity no longer says an agent's folder setup changed when Claude Code only updated its own lock file, `.claude/scheduled_tasks.lock`. Changes to that one file are no longer listed. A link or a folder in its place still is.

## [0.163.0] - 2026-12-25

### Added

- When an agent asks you first because it read something from outside your team, the card now says what it read, such as "Asking because Scout read your Linear account." If DorkOS can't tell what the agent read, the card says that instead. Only you see the names; other agents see just the kind of place.

### Changed

- A chat message sent with one of your API keys now runs at that key's own level, and DorkOS treats the message as coming from outside unless you turned on **Trust its words** for that key. Once you have an owner account, a chat message sent with no key runs at the lowest level, where every action past reading waits for you.
- Keys set to **All chats**, and keys with no setting yet, keep reaching all chats. The ones with no setting join the notice that lists them. If a script needs every chat, check that its key is set to **All chats**. A chat message from a key with no level set runs at **Read only**, so if a script asks an agent to do more than read, the agent now waits for your yes. To change either one, open Settings → Login & security → Programs and pick the key. Chat messages from the command line's own saved key always run at Read only, so make a separate key for a script that uses it.
- Settings → Permissions → Trusted sources is easier to read. Two entries for the same MCP server now show the address or command each was added with, so you can tell them apart. An account you trust for one team, repo or channel says who else can write there.
- Stopping trust in a source now shows Undo. After you trust one, the card says it is waiting for your OK until the list shows it.
- When you trust an account for one GitHub repo or Slack channel, you can paste its link instead of typing the name or ID.
- Saving which Claude accounts a project may use now says "One of those Claude accounts doesn’t exist." when the list names an account that isn’t there. The API sends the missing ids in a separate `unknown` field.
- When a mini app isn't installed, its settings and secrets lists, and starting its server half, now say "No extension with that id is installed." instead of naming the id you sent.
- Starting remote access setup, choosing how this computer is reached, closing managed remote access and turning off your own tunnel now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do them, "Confirm it's you" and every answer are the same.
- A connected app's updates in Settings work the same way now too: seeing what updates an app offers, the ones you set up, where they come in, and removing one. Only you can do these, as before.
- In the API document, eight operation names change: `remoteAccess.createEnrolment` is now `remote-access.start_setup`, `remoteAccess.createMode` is `remote-access.select_mode`, `remoteAccess.createClosures` is `remote-access.close`, `tunnel.delete` is `tunnel.close_tunnel`, `connectors.listConnectionsEventsDefinitions` is `connectors.list_event_definitions`, `connectors.listConnectionsEventsSubscriptions` is `connectors.list_event_subscriptions`, `connectors.getConnectionsEventsSource` is `connectors.get_event_source`, and `connectors.deleteConnectionsEventsSubscriptions` is `connectors.remove_event_subscription`. A generated client needs regenerating.
- Saving settings now goes through the same door as DorkOS's other actions. Nothing changes in Settings: an ordinary setting saves at once, a setting only a person may change is still refused for anyone else, and a setting that decides who reaches DorkOS, its accounts and keys, or the code it runs still waits for "Confirm it's you".
- An agent on an agent computer leaves what its home owns alone. The default agent, agent templates, Relay mailboxes, usage history and remote access change only on the home. So do scanning for new agents and restoring a file from a chat's changes. Nothing changes on your own computer.
- Activity now lists changes to an agent's own folder setup that happened while DorkOS was off, and says when DorkOS can't tell who made a change

### Fixed

- An agent that runs a `dorkos` command with `DORKOS_PORT` set now reaches that server. Before, it went back to the server that started its turn, and could wrongly say login was turned on. The agent's own token now goes only to its own server. When the CLI asks for an API key, it names the server that asked.
- Setting up DorkOS's own engine with an Anthropic or OpenRouter key now starts on Claude Sonnet 5.6 when the service's model list can't be read. It used to start on Sonnet 4.5, which Anthropic has retired
- Chats on DorkOS's own engine no longer stop with an error on the newest Claude models after the agent finds a new tool or its instructions change
- A page an agent publishes from a side chat now shows the room that started the chat, and appears when you filter by that room. A new page keeps its room even if the agent later moves to a fresh chat there. A page published from a direct message shows no room.
- When an agent asks before sending a message to a connected chat, and the connection covers several chats, the card now says so, such as "Telegram: one of the chats in “Team chat”". The details button shows the chat's id.
- An agent package can't be named `dorkbot`, since DorkOS uses that name for DorkBot.
- Quick changes to **Who can message this agent directly** no longer undo each other. If you tick two agents one right after the other, both are saved. If a change can't be saved, the screen goes back to what is really set. (DOR-5314)
- **Who can message this agent directly** no longer disappears while it loads or when it can't load. If it can't load, it says so and offers **Try again**. (DOR-5314)
- Hardening for API keys set to **Its own chats**. This fix doesn't change keys set to **All chats**.
- Hardening for API keys.
- When a chat your agent started needs you to answer several cards, the chat that started it now hears about it once, not once per card. If you answer and a new card then waits two minutes, it hears again (DOR-5677)
- The `SOUL.md`, `NOPE.md` and `HEARTBEAT.md` files DorkOS sets up for a new agent now pass a Prettier check, so they no longer fail it in your repo. Saving `SOUL.md` or `HEARTBEAT.md` keeps the layout Prettier expects around your words. A `SOUL.md` an older version wrote is tidied the next time you save the agent's instructions or personality.
- `dorkos harness sync --fix --write-gitignore` no longer adds lines to your `.gitignore` for files git already ignores through `.git/info/exclude` or your personal ignore file.
- The buttons on a card that asks for your OK no longer move when a name or other detail loads late.

## [0.162.1] - 2026-12-25

### Changed

- Turning a chat connection back on, and "Don't use credits in this project" on a refused credits turn, now go through the same door as DorkOS's other actions. Turning a connection on still waits for "Confirm it's you", and both still refuse agents.

### Fixed

- Some older rooms list DorkOS itself as a member. Agents posting there after reading outside words no longer ask you each time, when everyone else in the room is you or an agent you made.
- A request card no longer offers Always allow for something that can't be set to Allowed, like a room post after outside words. Before, the button failed with "DorkOS couldn't save that".
- More hardening for Codex at Full access on Linux.
- On Linux, when Codex can't start at Full access, the chat now says why and what to pick instead, and the audit log names the access level the start was refused at.

## [0.162.0] - 2026-12-24

> **This release removes or changes something you may rely on.** Read the notes below before you update.

### Added

- PR Watcher can wake a chat sooner when you subscribe it to GitHub events in Settings. Without them it keeps checking every few minutes, and each change still wakes the chat once.
- You can send a connected service's updates to a mini app instead of a chat, in that connection's notifications in Settings. The mini app gets only the updates it asked for, and only while you allow it to read that service.
- When you approve a mini app, its card now lists the updates it can receive from each connected service, in plain words. If a new version asks for more, the card says which ones are new.
- In a connection's notifications, one that goes to a mini app is listed under that mini app's name.
- When an agent starts a new chat from a chat that read words from outside your team, DorkOS can ask you first. The card names the agent and shows everything the new chat is given, plus where the starting chat's words came from. Allow it, and the new chat starts without the limits those outside words set. Say no, or leave it, and the new chat starts with those limits, as before.
- The new chat takes the limits back as soon as it reads a file the starting chat may have changed since it read those words. In a real project that is usually its first search or shell command, because DorkOS can't check every file there.
- See, add and remove your trusted sources in Settings → Permissions. When an agent you made reads from one, it doesn't have to ask you first. A source can be a connected account, a website or code host, or a folder on this computer. The page says when a source can include text from people outside your team, like a public repo. Only you can see or change the list.
- You can now trust an MCP server in Settings → Permissions → Trusted sources. Pick it from a list, and the page shows exactly what you're trusting: its web address, or the command it runs with its arguments, folder and the names of its settings (never their secret values). The trust holds only while the server runs exactly that way. If its address or command changes, or another server takes its name, your agents ask first again. When a server downloads its code each time it starts, the page warns that the code can change without anything shown changing.
- Each published page now says which agent published it, which room it came from, and whether it is a doc or a site. The page list can show only one room's pages or one agent's pages. A guest in your rooms still sees none of your pages.
- **See a room's pages, and an agent's.** A room has a Pages tab beside the chat with the pages published from that room. An agent's profile has a Published pages row with the pages it published. Each opens the full Published pages list, already filtered.
- When you trust a Linear, GitHub or Slack account in Settings → Permissions → Trusted sources, you can now trust just one part of it: one Linear team, one GitHub repo or one Slack channel. Your agents then stop asking first only after reading from that part, and still ask after reading anywhere else in the account. Each choice says who else can write there: guests and connected apps in a Linear team, outside helpers in a GitHub repo, and people from other companies in a Slack channel. In a GitHub repo, only the code, its history and its branches count. Issues, pull requests and comments still make your agents ask first, because people outside your team can write them.
- A server can now run with just your own agent and no DorkBot. Set `agents.dorkBot` to `off` before its first start, or set `DORKOS_DORKBOT=off`, then add your agent with `dorkos agent create`. Turning it off never removes a DorkBot you already have. Things that need DorkBot say so plainly. (DOR-5315)
- Each agent's permissions now have **Who can message this agent directly**. You choose which of your programs and which other agents can message it, and whether outside peers can. By default only you and your programs can. Nothing sends direct messages yet; this setting is ready for when it does. (DOR-5314)

### Changed

- When a heartbeat has read words from outside your team, its messages now keep that mark. A note it sends goes only to your own one-to-one chat; a note for any other chat isn't sent, and the skipped note is on the record. Messages it passes on to another agent keep the mark too. A room message waiting for your working hours is checked again when it sends, and is dropped if someone outside the team has joined the room. A later heartbeat that reads those messages starts out marked too.
- An agent's message to a group chat, or to a chat with anyone but you, asks you first when the agent has read outside words in that turn. When nobody can answer, the message is not sent.
- Checking a package source now (`POST /api/marketplace/sources/refreshes`) goes through the same door as DorkOS's other actions. The address, its operation name and its answers stay the same. The app, the terminal and agents can still call it. Two things are new: each call by an agent is recorded in Activity, and an agent whose access was revoked is now refused.
- While the marketplace is off, calling any marketplace action through `POST /api/capabilities/{id}/invoke` now gives the same 503 and sentence its address gives, not a general error.
- Setting the monthly spend limit and an app's price per run now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do it, when "Confirm it's you" asks, and every answer are the same.
- In the API document, `connectors.updateSpendingLimit` is now `connectors.set_spending_limit`, and `connectors.updateSpendingPrices` is now `connectors.set_spending_price`. A generated client needs regenerating.
- A mini app's updates stop when you take back its access, remove it, or approve a changed copy. Approving it again doesn't restart them; send them to it again in Settings. Each start and stop is in the audit log.
- The list in Settings → Backups now goes through the same door as DorkOS's other actions. Nothing changes for you: who may see it, the address and the answers are the same.
- In the API document, `config.listBackups` is now `config.list_backups`. A generated client needs regenerating.
- A mini app that is rebuilt asks you again before it reads a connection. Until you approve it, the agent hears "<App> changed. Approve it again in Settings to keep watching." (DOR-5171).
- The agent computer's state, screen and actions (create, start, stop, sign in, start a chat, take control, send a desktop action) now go through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same: only the owner, from the DorkOS app. Returning control is unchanged.
- The audit log now records when someone takes or returns control of the agent computer, and the first action under each control. It names who and which computer, never what was typed or clicked.
- In the API document, six operation names change: `computers.get` is now `computers.get_status`, `computers.getFrame` is `computers.get_frame`, `computers.signIn` is `computers.open_sign_in_window`, `computers.createSessions` is `computers.start_chat`, `computers.createControl` is `computers.take_control` and `computers.createInput` is `computers.send_input`. A generated client needs regenerating.
- Agents' requests for a connected app, the preview of who may use an account, Undo of an agent's access change, and the list of what an app lets agents do now go through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same. Undo still waits for you to confirm it's you.
- In the API document, four operation names change: `connectors.listAgentRequests` is now `connectors.list_agent_requests`, `connectors.getAgentRequests` is `connectors.get_agent_request`, `connectors.createReconciliationPreviews` is `connectors.preview_reconciliation` and `connectors.getAppsActions` is `connectors.list_app_actions`. A generated client needs regenerating.
- Three Agent browser controls now go through the same door as DorkOS's other actions: reading the browser modes, listing browser profiles, and stopping an agent using a profile. Nothing changes for you: the addresses, who may use them and every answer are the same.
- In the API document, `localBrowser.getCapabilities` is now `local-browser.get_modes`, `localBrowser.listProfiles` is now `local-browser.list_profiles`, and `localBrowser.deleteProfilesAgents` is now `local-browser.stop_profile_share`. A generated client needs regenerating.
- Checking where a room's files stand, and listing where an agent in a room could move, now go through the same door as DorkOS's other actions. Nothing changes for you: who may ask, the addresses and the answers are the same.
- In the API document, `rooms.getRepoStatus` is now `rooms.repo_status`, and its answer is described in full. A generated client needs regenerating.
- Your Claude sign-in list (confirming a sign-in, and the organizations and folders DorkOS must never use) now goes through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do it, and every answer are the same.
- In the API document, five sign-in operations have new names: `runtimes.getClaudeCodeSignins` is now `runtimes.claude_signins`, `runtimes.createClaudeCodeSigninsOrganizations` is now `runtimes.add_never_use_organization`, `runtimes.deleteClaudeCodeSigninsOrganizations` is now `runtimes.remove_never_use_organization`, `runtimes.createClaudeCodeSigninsFolders` is now `runtimes.add_never_use_folder`, and `runtimes.deleteClaudeCodeSigninsFolders` is now `runtimes.remove_never_use_folder`. A generated client needs regenerating.
- Thirteen DorkOS account actions now go through the same door as DorkOS's other actions: your organizations, seats and members, your credits, your hosted spaces and moves, handing a seat back, stopping a link, checking the link, undoing and dismissing credits notes, and cancelling a move. Nothing changes for you: the addresses, who may use them and the answers stay the same.
- In the API, two refusals no longer list the fields that failed: a move size that isn't a number, and a credits note dismissal that names no note. Each keeps its code and its sentence.
- Reading one chat, and the list of the latest chats across your agents, now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same.
- In the API document, `sessions.listRecent` is now `sessions.list_recent`. A generated client needs regenerating. `sessions.get` keeps its name.
- Turning an MCP server every agent gets on or off, and applying a reviewed change to what agents may do in a connected app, now go through the same door as DorkOS's other actions. Taking access away is still immediate, and giving more still waits for "Confirm it's you".
- Claude Code, Codex and OpenCode are updated to their latest releases.
- In Claude Code chats, the Opus, Sonnet and Fable choices now pick Opus 5.6, Sonnet 5.6 and Fable 5.2. These are newer models, and their prices can differ from the ones they replace.
- Stopping a room, stopping one agent in it, asking for a room to be answered first and removing someone from a room now go through the same door as DorkOS's other actions. Who may do them is the same, and each one is now written to the activity record, even when it was refused.
- Clearing a group of Relay's undelivered messages is now for the owner only, and each clear is written to the activity record with how many were removed.
- In the API document, `rooms.createHalt` is now `rooms.halt_agent`, `rooms.createHoldsPromote` is now `rooms.promote_hold`, `rooms.deleteMembers` is now `rooms.remove_member` and `relay.deleteDeadLetters` is now `relay.remove_dead_letters`. A generated client needs regenerating.
- An agent running on Claude Code that opens a file your team posted in a room no longer asks you first, as long as the file is unchanged and the message it came with was clean.
- DorkOS now remembers where a room message's words came from after a restart, so agents that read it are judged by what it really holds.
- **Published pages is easier to scan.** Each row shows which agent published the page, which room it came from, and who can open it. Filter by agent, room, who can open it and when it changed, and the filters stay in the page's address. Copy link, Share and Open show when you point at a row. Everything else is in its ⋯ menu.
- An agent can message another agent by its `dork:agent:` link as well as by its id. A link to a chat or a room now gets a clear answer instead of "not found." (DOR-5316)
- A scheduled task's timing can now be at most 256 characters long. Real schedules are far shorter, so this changes nothing for almost everyone. A longer one is refused with "Keep the schedule to 256 characters or fewer."
- A schedule saved before this change with longer timing is kept, not deleted. It won't run until you shorten it, and its row on the Schedules page says why: "Its schedule is too long to run."
- The address that reads both copies of a file under review on a room's canvas moved, from `GET /api/rooms/{id}/canvas/{documentId}/diff` to `GET /api/rooms/{id}/canvas/documents/{documentId}/diff`. Who may read it and what it answers stay the same.
- In the API document, `rooms.getCanvasDiff` is now `rooms.read_canvas_diff`. A generated client needs regenerating.
- Choosing a preset, changing what agents may do by default, and undoing a permission change now go through the same door as DorkOS's other actions. Lowering is still immediate, and a raise or an Undo still waits for "Confirm it's you". From another device on your network, an Undo now says "Do this at this computer."
- Putting a reviewed file back in a member's working copy moved, from `PUT /api/rooms/{id}/canvas/{documentId}/diff` to `PUT /api/rooms/{id}/canvas/documents/{documentId}/diff`, the same address that reads the review. Who may do it and what it answers stay the same. Each save now also leaves a line in the audit log naming who did it, the room and the document, even when it is refused.
- In the API document, `rooms.updateCanvasDiff` is now `rooms.update_canvas_diff`. A generated client needs regenerating.

### Removed

- Relay webhooks no longer accept incoming posts. A webhook still sends your messages to its web address, signed as before. To let an outside service reach DorkOS, connect it under Connections and use its events. A webhook saved with incoming settings keeps working for sending; DorkOS removes the old incoming secret from its settings file the first time it starts (DOR-5171).

### Fixed

- When an agent finished a reply but its helpers kept working, messages sent to it could wait hours for that work. All that time the chat said it was done. Another agent reading "done" could stop the chat, and the stop threw away every waiting message. Now a chat with messages still waiting says it is running until they start.
- Stopping a chat with nothing running reported that nothing was stopped, but it still threw away the messages other agents had sent it. Now a stop with nothing to stop changes nothing.
- When an agent asks before sending you a message in a connected chat, the card now names that chat the way you know it, such as "Telegram: Team chat", or "a Telegram chat" when the chat has no name. It no longer shows a string of letters and numbers. The details button still shows the exact chat, if you want to check.
- A Codex chat sometimes failed to start with "no such file or directory". It happened when a Git folder near the project appeared and vanished a moment later, often in a shared temp folder. Now Codex skips a folder that is already gone and starts the turn.
- When `/compact` can't summarize a chat because its agent is paused, its account is out of usage, or the computer is too busy, DorkOS now says which, instead of saying the agent is busy.
- **Published pages no longer guesses a page's kind.** A page with no record of whether it's a doc or a site now shows a plain page icon instead of the doc icon.
- When you trust an MCP server in Settings → Permissions → Trusted sources, the card no longer shows the values of keys, tokens or passwords in its address or settings. It shows their names only. A server whose start depends on a folder's own settings or on a variable is now never trusted, so your agents still ask first after using it.
- On Linux, a Codex agent set to Full access now starts in an ordinary home, and its protected files stay hidden.

### Security

- If one of DorkOS's own safety checks on a Claude Code tool call fails to run, the call is now refused instead of going ahead.
- Messages that didn't come from you are now labelled as such for Claude Code's automatic mode, so its safety check no longer treats them as your own words. That covers a stranger's Telegram or Slack message, another member's room post, a mini app's message, a watcher's wake and an outside agent's message, including one that joins a reply already running.
- On Linux, a Codex agent set to Full access now refuses to start when DorkOS can't be sure its protected files stay hidden. Choose Ask to keep working. Each refusal is also in the audit log, with its chat and agent.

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

Older releases (v0.1.0 – v0.159.0) are archived in [changelog/archive/CHANGELOG-v0.1.0-to-v0.159.0.md](changelog/archive/CHANGELOG-v0.1.0-to-v0.159.0.md).

[Unreleased]: https://github.com/dork-labs/dorkos/compare/v0.169.0...HEAD
[0.169.0]: https://github.com/dork-labs/dorkos/compare/v0.168.0...v0.169.0
[0.168.0]: https://github.com/dork-labs/dorkos/compare/v0.167.0...v0.168.0
[0.167.0]: https://github.com/dork-labs/dorkos/compare/v0.166.0...v0.167.0
[0.166.0]: https://github.com/dork-labs/dorkos/compare/v0.165.0...v0.166.0
[0.165.0]: https://github.com/dork-labs/dorkos/compare/v0.164.0...v0.165.0
[0.164.0]: https://github.com/dork-labs/dorkos/compare/v0.163.0...v0.164.0
[0.163.0]: https://github.com/dork-labs/dorkos/compare/v0.162.1...v0.163.0
[0.162.1]: https://github.com/dork-labs/dorkos/compare/v0.162.0...v0.162.1
[0.162.0]: https://github.com/dork-labs/dorkos/compare/v0.161.0...v0.162.0
[0.161.0]: https://github.com/dork-labs/dorkos/compare/v0.159.0...v0.161.0
[0.140.0]: https://github.com/dork-labs/dorkos/compare/v0.139.0...v0.140.0
