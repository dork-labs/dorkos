# Fewer asks: outside-text marks, trusted sources and an off switch

**Status:** draft, for Security's read · **Lead:** DorkOS Code (project lead chat) · **Linear project:** "Fewer asks: outside-text marks with trusted sources and an off switch" · **Room:** #proj-fewer-asks

Sources this spec takes as given, not re-decided here: the project brief (Security, Dec 21, room canvas), QA's W0 baseline (room canvas), the PM's W3 cut-list and the thread under it, DorkOS Code's Must calls, and Security's OK on memory with three conditions.

## 1. The problem

DorkOS marks a turn when it reads "outside text", then holds or refuses some actions in that turn. It marks by the kind of read, not by who wrote the text. Over 23 days that caused 916 asks and refusals (about 40 a day), and QA estimates well over 90% of the marking text was the team's own.

Worse, the mark's source lives only in memory (`services/core/turn-power/live-outsider-turns.ts`, `ReadMarkSource` and `readSources`). Nothing is saved, so nobody can say after the fact why a turn was marked, why a card was raised, or what was refused. Security's bar 2 and QA's W4 proof both need that record. So it is built first.

## 2. Goal and measure

Final bars (PM, Dec 21, 12:51; they replace the brief's 80%). QA measures them in W4, with the switch at Ask, over 7 days after the release that carries the last phase:

- **At least 50% fewer** of all mark-caused asks and refusals against W0's 916 (about 40 a day); the aim is 60%. The PM raises the bar after a rerun on recorded sources (§5).
- **At least 90% fewer room-post reroutes caused by marks**, as QA counts them in W0 (§8.1 removes 494 of 494 in QA's rerun).
- No new way in for outsiders: every case in §10's regression list still holds.

### 2.1 Expected impact (QA's estimate, Dec 21)

QA tied 443 of the 589 connector cards to a turn. 272 of those (61%) ran in turns that **started** marked, because another agent's message carried its sender's hold. Nearly every agent-to-agent message carries one (23,857 of 24,326, 98%), since the sending chat's flag says whether it has _ever_ read outside text (`chat-outside-words.ts`, `sendingChatHolds`).

| Change                                                                               | Cards removed (of 589)                                                                |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Must 1 alone                                                                         | 151 (26%)                                                                             |
| Must 1 + Must 3 (b) + (c), with team repos, localhost and DorkOS tool output trusted | 166 (28%); about 37% if untied cards behave like the rest. About 18% of the 916 asks. |
| Must 3 (b) alone, under Security's four conditions                                   | 0 of the 272 held-start cards                                                         |

What still blocks held-start cards after (b) + (c), by the sender's ever-read sources: `chat_read` 231, temp or attachment paths in shell 203, `memory_read` 192, room reads up to 186, outside `curl` 130, task-output files 116, npm/npx 97/89, Playwright 85.

So (b) + (c) alone can't reach 80%. QA offered Security three ways to close the gap: (1) the ever-read set drops trusted sources; (2) chat, room and memory reads carry the sources of what they return; (3) a redesign of agent-to-agent messages. **Security ruled 2 and 1, plus a split for temp paths; not 3** (§8.2.1).

QA's reruns with §8.2.1 in scope (`scripts/fewer-asks-w0/w3_rerun.py` in QA's folder):

| Measure                                     | Removed                                                      |
| ------------------------------------------- | ------------------------------------------------------------ |
| Cards (of 589)                              | 189 (32%), about 43% extrapolated                            |
| Cards in held-start turns (of 272)          | 32 (12%)                                                     |
| All asks (of 916), with §8.3 memory pending | 487 (53%), about 60% extrapolated                            |
| Room-post reroutes (of 494)                 | 494 (§8.1); of the 38 declined hand-offs, 29 are clean rooms |

Extending option 2 to `running_chats` and room search, a scratch-in-own-folder convention, and trusting the npm registry each free 0 more cards: none was ever a card's only blocker. Even counting no temp path at all frees only 12 more. The bottleneck is the carried set. Top blockers left: agent scratch in OS temp 209, stamped memory notes 192, harness scratch 150, outside `curl` 143, `memory_read` of a missing note 143, npx/npm 139/132, Playwright 110. Must 2's recorded sources should replace about 111 of today's unknowns, so W4's figures come from the audit log, not inference.

## 3. Words

- **Mark:** the turn read text DorkOS can't vouch for. Stored marks stay bare (`TurnMarks.outsider`); the source is new data this spec saves.
- **Mark source:** what set the mark: a read (connector, shell network, web, another server's MCP tool, file place, room, chat, memory, a DorkOS tool) or how the turn started (stranger, room turn, relayed message, carried hold, previous turn's record).
- **Gate:** any place a mark holds, cards or refuses an action (§5.3 lists them).
- **Trusted source:** a source the owner says only the team can write to. Its text doesn't mark.

## 4. Decisions already made

| #   | Decision                                                                                                                                                                                                                                                               | By                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| D1  | An off switch, global and per agent, working like the other permissions.                                                                                                                                                                                               | Dorian                    |
| D2  | Nothing GitHub-specific; every reader is covered the same way.                                                                                                                                                                                                         | Dorian                    |
| D3  | Trusted sources: yes.                                                                                                                                                                                                                                                  | Dorian                    |
| D4  | Measure first (W0, done).                                                                                                                                                                                                                                              | Dorian                    |
| D5  | Must 1: DorkOS's own tool output never marks.                                                                                                                                                                                                                          | DorkOS Code (coordinator) |
| D6  | Must 2: one saved audit row per mark, built first.                                                                                                                                                                                                                     | DorkOS Code (coordinator) |
| D7  | W3 items 4 and 6 are Should. Item 5 is Must 3 (§8.2); item 3 core (phase 4a) is Must because Must 3 needs it (Security, Dec 21).                                                                                                                                       | DorkOS Code (coordinator) |
| D7a | Must 3 is fixed by (b) the hold carries the read's sources, with (c) on top after W2; not (a). Four conditions in §8.2.                                                                                                                                                | Security                  |
| D7b | Final bars: ≥50% fewer asks (aim 60%), ≥90% fewer mark-caused reroutes, switch at Ask, 7 days after ship (§2); `execute_write` results stay a connector read (§6). Dorian: "work through this project, fully autonomously, until all work is completed" (room, 12:54). | PM; Dorian                |
| D8  | Memory (W3 item 6) is OK on three conditions, written verbatim in §8.3.                                                                                                                                                                                                | Security                  |
| D9  | Kept as-is: changes to other agents' schedules or config, writes to setup and extensions folders, unattended connector writes, outside sends, spending.                                                                                                                | PM                        |

## 5. Phase 1: the mark record (Must 2, W0 gaps 1–3, plus 4–7)

Everything later reads these rows. No gate changes in this phase: it only records.

### 5.1 One audit row per mark source (gap 1)

When a turn gains a **new distinct** mark source, write one row to `audit_events` through `AuditLog.record`. "Distinct" uses the same key as `noteReadSource` today, so a turn that runs `gh` forty times writes one row for shell network to that host, not forty.

- `action`: `turn.marked`
- `operation`: `access`
- `actor`: the agent; `source.sessionId`: the turn's session (first id)
- `target`: `{ type: 'turn', id: <turn id> }`. The turn id is `<sessionId>#<serial>` from `turnSerialOf` (`turn-levels.ts`); the build fills any runtime path where it is missing. A row without a turn id is still written, with `turnId: null`; it is never dropped.
- `change`: one structured field, `markSource`, with:
  - `kind`: `connector | shell-network | web | mcp | file-place | room | chat | memory | dorkos-tool | start | carried | previous-turn | unknown`
  - `connectionId` and `toolkit` (connector)
  - `tool`: the tool name (all read kinds)
  - `verb` and `host` (shell network: the command's first word, e.g. `gh`, `git fetch`, `curl`, and the host it reached; a repo as `owner/name` when the command names one). Never full arguments.
  - `server` (MCP), `place` (file place: `temp | downloads | room-attachments`), `startKind` (start: `stranger | room-turn | relayed | task | heartbeat | handoff | restart`)
  - `effect`: what the mark did: `gates` today; `record-only`, `off` or `trusted` once W1 and W2 land (§6, §7)
- `summary`: one plain line, e.g. "A turn read a Linear account, so DorkOS can't vouch for what it says next."
- Never stored: message text, tool arguments beyond the verb and host, file names beyond the place, URLs beyond host (and the matched trusted prefix, once W2 lands).

Where it is written: one function beside `noteReadMark` (`live-outsider-turns.ts`) that every caller already reaches through `markRunningTurnOutsider` (`turn-levels.ts`). Start marks are written where they are noted (`turn-start-marks.ts`, `noteTurnStart`). The two places that turn a source into `unknown` write their own kind: `noteUnsourcedMark` writes `carried`, and `startTurnReadSources` writes `previous-turn` when an earlier turn's read record is still there (this closes most of gap 6).

The readers must say what they read. Today several pass only `{kind:'tool'}`. Phase 1 widens `ReadMarkSource` so each reader names its kind and the fields above. The classifier modules already know them: `runtimes/shared/tools/outside-text-tools.ts`, `shell-outside-text.ts`, `outside-file-places.ts`, `record/audit/outside-text-stream.ts`, `runtimes/codex/tool-turn/outside-text-reads.ts`.

Volume: distinct sources per turn are few (W0's busiest agent averaged under 30 asks a day). Rows are small. The audit chain's existing write path is used; no new table.

### 5.2 Link cards and refusals to their mark (gap 2)

Every card or refusal a mark caused carries `links.markEvents`: the ids of the turn's `turn.marked` rows at that moment. Today only connector cards carry `keptCardBecause`, and only as a reason word.

- Cards: `withOutsideWordsReason` (`marked-turn-holds.ts`) and the connector card path also set the links on the approval and on its audit row.
- The card shown to the person names the read that caused it, in plain words, from these rows (copy from @designer; §8.4).

### 5.3 Record every refusal a mark causes (gap 3)

Each gate below writes one `turn.mark_refused` row (operation `execute`, outcome `refused`, `links.markEvents`, the action it refused, no arguments) when it refuses because of a mark. W0 found the audit log saw 1 of 324.

| Gate                                | Where                                                                                                                                                                                                                             |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connector write card (no area)      | `core/capabilities/permission-enforcement.ts`, `connectorWriteAnswer` path                                                                                                                                                        |
| Always-ask list in a marked turn    | `marked-turn-holds.ts` `HELD_IN_A_MARKED_TURN`, applied in `permission-enforcement.ts`                                                                                                                                            |
| Memory replace and remove           | `memory/memory-write.ts`, `packages/memory/src/ops.ts` `assertMarkedTurnMay`                                                                                                                                                      |
| Room hand-off stand-in refused      | `rooms/handoff/seat-stand-in.ts` (`refused: 'outside-words'`) and the seat's decline (`decline-reason.ts`)                                                                                                                        |
| Own extensions and dev-link folders | `agent-extensions-deny.ts`, `dev-link-deny.ts` (already `runtime.held_folders`; add the links)                                                                                                                                    |
| Another agent's schedule            | `tasks/approvals/cross-agent.ts`                                                                                                                                                                                                  |
| Agent config and agent files        | `core/operator/agent-config.ts`, `agent-file-inputs.ts` (pre-gate refusals)                                                                                                                                                       |
| The rest                            | `max-agent-chats-capability.ts`, `marketplace-capabilities.ts`, `tier-enforcement.ts`, `config-write.ts`, `marked-turn-secret-gate.ts`, `seat-mover.ts`, `page-access.ts`, `agent-mode-escalation.ts`, `create-extension-tool.ts` |

One helper writes the row so each gate adds one call. A test lists every gate that consults a mark and fails when a new one has no refusal row (a census, like `dorkos-tool-reads.test.ts`).

### 5.4 The other W0 gaps

- **Gap 4, decided cards are pruned.** A mark-caused card's decision already writes an audit row with its approver (DOR-5626). Phase 1 adds `links.markEvents` to it, so W4 counts decisions from the audit log and pruning `approvals` no longer loses them. No change to pruning.
- **Gap 5, `bridged_sender` stays `stranger`.** W4 must not use that column. The `start` row (§5.1, `startKind: stranger`) is the per-turn record. Fixing the sticky column is out of scope.
- **Gap 6, no visible marking read.** The `carried` and `previous-turn` kinds name the two known causes. A helper's read is recorded under the parent turn's session where the runtime reports it; any left over are `unknown` and counted.
- **Gap 7, Linear writes carded with write-back on.** QA's result: no gate bug. Of the 36: 16 came before the switch was on (Dec 9), 1 was PostHog (not eligible), and 19 ran in turns that started marked (18 from an agent message carrying its sender's hold, 1 continuing an earlier marked turn). Write-back can never apply in a turn another agent's message started; Must 3 (§8.2) is the fix. Phase 1 still records the reason: when `shouldAsk`'s same-source path (`core/prompts/should-ask.ts`, `sameSourceWhy`; `turn-power/marks-from.ts`, `everyMarkFrom`) declines, it writes the failing check (`no-level | start-not-clean | room-note | other-source:<kind> | marked-by-another-chat`) on the card's audit row. Today only the allowed case is recorded.

### 5.5 Phase 1 done when

- Every reader and start kind writes a `turn.marked` row with the fields above; a census test fails on a reader with no kind.
- Every gate in §5.3 writes a `turn.mark_refused` row with links; a census test fails on a new gate without one.
- For W4, every card and refusal row carries the turn id, the action, its outcome (`card-granted | card-expired | card-denied | refused | rerouted | declined`) and `links.markEvents`; each linked `turn.marked` row carries the source kind, connection/toolkit, tool, and verb or host. A test proves the card and refusal rows link to their mark rows (QA's request).
- Cards carry `links.markEvents`; the same-source decline reason is on the card's row.
- QA can rerun W0 from the audit log alone, with no transcript inference.

## 6. Phase 2: DorkOS's own tool output never marks (Must 1)

The rule lives in one table, `DORKOS_TOOL_READS` (`core/capabilities/dorkos-tool-reads.ts`). A name not in it counts as outside and marks; that fail-closed default stays. Phase 2 reviews each `outside` and `self` entry and moves DorkOS's own text to `local`. W0: about 269 asks (29%).

| Tool                                                         | Today                                         | Change                                                                                                                                                                                                                                                                                                            | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectors.list_granted_operations`                         | marks as a read of that connection (DOR-5646) | never marks                                                                                                                                                                                                                                                                                                       | The list is DorkOS's own pinned, immutable operation revisions and their input schemas. No stranger can write them; the same supply-chain trust as a configured MCP server's tool definitions. Reverses part of DOR-5646 (Security, Dec 21: yes). **Condition:** the response is revision fields only (slug, toolkit, version, classification, retry, `inputSchema`) from stored rows, and a test pins that field set; any later field carrying account content (labels, workspace names, items) marks again. |
| Its error path                                               | marks as `dorkos-tool`                        | never marks                                                                                                                                                                                                                                                                                                       | DorkOS's own error text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `rooms.read_canvas`, `ui.read_canvas_document`               | outside                                       | markdown, json and widget documents written in the room: mark only when the author is not on the team (a guest, a bridged sender, an outside member, an agent not made by the owner, §7.3). url, browser, mcp_app and any document with a remote `src`: always mark as web, whoever the author (Security, Dec 21) | A canvas is room members' words. In a team-only room that is the team.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tasks_get_run_history`, `tasks.view_runs`, `tasks.view_run` | outside                                       | marks only when that run's own turn was marked (its stored hold), like `chat_read`; a run with no stored hold record fails closed and marks                                                                                                                                                                       | Run output can quote what that run read. A clean run's output is our own.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Every other `outside` entry                                  | outside                                       | reviewed one by one in the PR; each kept entry gets a one-line reason in the table                                                                                                                                                                                                                                | The census test already forces every tool to be listed.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

**Not changed here: `connectors.execute_write` results.** The PM's item 1 lists them. Their answer carries the app's own objects (an issue's description, a comment thread), which people outside the team can write in a shared workspace. They stay a read of that connection, so W2 (a trusted Linear or PostHog source) and Must 3 (§8.2) are what remove those 73 asks. This narrowing of Must 1 is DorkOS Code's call as coordinator (Dec 21); the PM noted it (§11, Q4).

Done when: the table above is in, each kept `outside` entry has a reason, and a test shows each changed tool leaves an unmarked turn unmarked.

## 7. Phase 3 and 4: the off switch (W1) and trusted sources (W2)

### 7.1 The off switch: "Outside text"

A new permission with three stops, named by @designer (working names):

- **Ask** (default): today's behaviour.
- **Record only:** the mark is recorded on the turn and in Activity and carries to chats the turn messages, but holds and refuses nothing.
- **Off:** reads don't mark the turn and nothing carries forward. The `turn.marked` row is still written, with `effect: 'off'`.

Storage and enforcement reuse what exists, with no new mechanism:

- Global: `config.json` `permissions` (`packages/shared/src/config-permissions.ts`, `PermissionsSettingsSchema`), with a config migration.
- Per agent: `.dork/agent.json` `permissions` (`AgentPermissionsSchema`) plus the person-set floor in `<dorkHome>/permissions/person-set-agent-permissions.json`, read through `narrowingReader` (the stricter of the two wins).
- Writes only through the person-only routes (`requirePerson`) and `permission-service.ts`; history and undo through `permission-history.ts` and `permission-undo.ts`.
- `agent-write-policy.ts` lists the new field as person-only. No agent tool, `config_patch` path, file write or shell path can change it.
- UI: a row in Settings → Permissions and on each agent's Permissions page, shown "Same as everyone (…)" when not overridden.

What it covers: marks from **reads** (every reader in §5.1) and from relayed or carried marks. What it does not cover by default: **turns a stranger starts**. Security's bar 3 asks for that to be a separate row, "Turns a stranger starts", defaulting to today's behaviour. **Default pending Dorian** (§11, Q1): the build ships Security's recommendation (the switch covers read marks only; stranger-started turns have their own row at today's behaviour), so nothing waits on his answer, and his answer only changes a default.

### 7.2 Trusted sources

One registry, one check. Every reader states the source of what it read (§5.1 already makes it do so); one function, `isTrustedSource(source)`, decides. No reader decides on its own.

A source entry is one of:

- a connector connection, optionally narrowed to a workspace, team, project, repo or folder (narrowing ships per connector as its reads can name the scope; a connection-wide entry works on day one);
- a network host, optionally an owner/repo path or URL prefix (covers `gh`, `git`, `curl`, web fetch alike: no GitHub special case);
- another MCP server, by its configured name;
- a local path.

Rules:

- Owner-only to add or remove, through the same person-only route, history and undo as §7.1. Starts empty.
- The page says plainly when a source can take outside writers, for example "public repos and shared Linear teams accept text from people outside the team".
- A trusted read writes its `turn.marked` row with `effect: 'trusted'` and the matched entry, so Activity still shows it (bar 2).
- A turn that read a trusted source and an untrusted one is still marked.
- No author parsing: trust is by source only (bar 5).

### 7.3 Agents you didn't make (bar 4)

An agent installed from the marketplace, or another person's agent not yet screened, does not take "Record only", "Off" or trusted sources from the global default. It uses Ask and an empty trusted list until a person sets them on that agent's own page.

"Owner-made" never comes from the manifest. `createdBy` in `agent.json` can't be used: an adopted or discovered manifest keeps whatever its file says (`mesh-discovery.ts`), and `reconciler.ts` syncs it into the registry, so a package or a cloned repo could ship the owner's id. Security's rule (Dec 21, a Must):

- Owner-made is a **server-side record written at creation by a server creation path**: a person creates the agent, or `create_agent` is run by an owner-made agent. It lives in the person-set store (or the DB), never in the manifest or the registry column synced from it.
- Adopted, discovered and marketplace-installed agents are not owner-made until a person sets it on the agent's page (person-only route, history and undo).
- An agent made by another agent counts only if its creator passes the same test, all the way up the chain. A missing link or a loop means not owner-made.
- Existing agents: seed only from server-written evidence, such as a creation audit row. Otherwise they are not owner-made, and the owner can mark them. No bulk heuristic.
- Tests: a forged `createdBy` in an adopted manifest does not inherit Off; a reconciler sync of an edited `createdBy` does not change the person-set record.

## 8. Phase 5: ask less where it doesn't matter (W3 items 3–6)

Item 3 is §7.2. Item 5 (§8.2) is Must 3; the rest are Should.

### 8.1 Room posts from a marked turn (item 4)

What the code does today: **every** `post_to_room` from a chat that is not the agent's room seat is handed to the seat (`rooms/handoff/room-handoff.ts`, `gate`), marked or not. That is the seat rule (one voice per agent per room), not a mark gate. The mark does two things on top: the seat's two-minute stand-in post is refused (`seat-stand-in.ts`, `refused: 'outside-words'`), so the draft waits up to an hour for the seat; and the seat may decline it as outside words.

Change: when the room is team-only (every member is the owner or an owner-made agent by §7.3's test, no Telegram or Slack bridge, no guest or outside member; a marketplace agent or another person's agent counts as an outside member), a marked draft gets the same stand-in as an unmarked one. Rooms with any outsider keep today's hand-off. The room fact is computed when the stand-in is decided, not cached.

So this item removes stand-in refusals and most of the 38 declines (29 trace to clean rooms). QA's rerun counts all 494 W0 reroutes as removed, since W0 counted hand-offs from marked chats; posts from unmarked chats that aren't the seat still go through the seat, which is the seat rule (§12), not a mark. The PM's second bar (§2) measures the mark-caused ones.

### 8.2 Relayed marks (item 5, Must 3)

Today a message to another chat (`chat-message-ceiling.ts`, report-back, spin-off, room posts) carries the sender's hold whenever the sending chat has ever read outside text (`chat-outside-words.ts`, `sendingChatHolds`). The receiving turn then starts marked, and the same-source skip refuses (`should-ask.ts`). W0: 158 first-marking events; QA's gap 7 check ties 272 cards to it.

Fix: (b) the hold carries the read's sources, so a write back to the same connection still skips the card; and (c), after W2, a sender that read only trusted sources gives no hold. Not (a). Security's four conditions, as given:

1. The hold carries the set of every source the sending chat has ever read.
2. Fail closed: if any source is unknown, untrusted or unrecorded, or the set is empty, the hold applies.
3. Skip the card only when every source, the receiver's own and the carried ones, is the connection being written to.
4. One audit row per carried hold, naming its sources. Must 2 lands first.

Build notes: the carried set rides in the message's `ceilingJson` beside `CARRIED_HOLD`, and in the hand-off, report-back and spin-off carries. Because the set is "ever read", it lives with the chat (beside `everRead` in `live-outsider-turns.ts`) and is lost on restart; a chat whose set was lost has an unrecorded set, which fails closed (condition 2). Security calls that safe. Rebuilding the set from the chat's `turn.marked` rows (§5.1) after a restart would keep the cut; the lead decides when the build is sized, and it is not a security condition. The receiver's `everyMarkFrom` check takes the union of its own sources and the carried ones. With the switch at Off for the sender, (c) applies to its reads as if trusted; this is part of phase 3, not of Must 3.

QA's estimate (§2.1): (b) alone removes none of the 272 held-start cards, because almost every sender's ever-read set holds a chat, memory, room or shell read. §8.2.1 is what closes that gap.

#### 8.2.1 What counts as a source (Security, Dec 21)

Security's ruling on QA's three options, as given:

- **Option 2, approved.** A read inside DorkOS carries the sources of what it returns. It doesn't count as untrusted in its own right.
  - `chat_read` carries the source set of the chat it read.
  - A room read is clean when the room has no guest, bridge or outside member. Otherwise it carries the stranger source of the messages it returns. An agent that fails §7.3's owner-made test counts as an outside member, the same test as §8.1.
  - `memory_read` carries the stamps on the notes it returns. Clean notes are clean, and a note stamped "can't vouch for" carries its source.
  - A room attachment carries its room's sources.
  - Fail closed: if the source of something returned is unknown, it counts as untrusted.
- **Option 1, approved, as "check against the trusted list at check time".** The history keeps every source. Whether a source blocks is decided when the hold is checked, against the current trusted list. Trusting a source later stops it blocking, and removing it blocks again. Nothing decays over time. The trusted list is a front-door setting: only the owner changes it, and every change gets an audit row.
- **Temp paths, split.** A file in the agent's own working folder isn't a source by itself; whatever fetched its contents already marked the chat with the real source. The OS temp folder and Downloads stay sources. An own folder inside a temp folder reads as temp does, since anyone on the computer can put files there; its reads are recorded as `place: 'own-folder-in-temp'`. A wildcard over an own folder is judged by where each link it may open leads.
- **Claude Code's task-output files are not a source**, on two conditions: match the harness's own task-output directory pattern exactly (anything else in OS temp stays a source, and so does Downloads); and resolve the real path before matching, so a symlink or a `..` path out of that directory still counts as a source.
- **Option 2 extended (Security, Dec 21, 12:51):**
  - `running_chats`: ids, states, names and times don't mark; titles and previews carry their chat's sources; unknown counts as untrusted.
  - Room search: each hit carries its room's sources. Team-only rooms are clean; an archived room is judged by its membership when it was archived.
- **Option 3, no.**
- **Not loosened:** stamped memory notes, `curl` to outside hosts, Playwright on outside sites, and npm/npx unless the owner trusts the registry (the owner's call). The carried set never ages and never narrows further.

Build notes: option 2 changes the readers named in `dorkos-tool-reads.ts` (`chat_read`, room reads, `memory_read`) and `room-read-marks.ts`, `chat-received-message.ts`, `memory-capabilities.ts` from "marks as `chat`/`room`/`memory`" to "adds the returned item's sources". The chat's ever-read set (§8.2) becomes the stored source list these reads copy from. Option 1 moves the trusted check from the moment of the read to the moment the hold is checked (`everyMarkFrom`), so it needs W2's registry. The temp split and task-output rule change `outside-file-places.ts`.

Priority: part of Must 3 (DorkOS Code, Dec 21); the target in §2 depends on it.

### 8.3 Memory (item 6), on Security's three conditions

Today a marked turn may add notes (stamped "can't vouch for") and may shorten or remove only notes that already carry that stamp. Replace or remove of a **clean** note is refused, and the agent is told only that it was held. W0: 298 refusals, 92% of all refusals.

Change: the refused edit goes to the agent's memory as a **pending edit** instead of being dropped. Security's conditions, as given:

1. **The stamp stays with the text.** When a pending edit is applied, it keeps its "can't vouch for" stamp and its original source. It never gets re-stamped as clean.
2. **The agent's clean turn applies it, not a background merge.** On the next clean turn, the agent sees its pending edits and chooses to apply each one, the same way it does any memory write. If edits merged automatically, a stranger's words would get into a note that shows up in every chat that agent joins. The agent re-confirms, not a person, so this doesn't add an ask.
3. **One audit row when an edit is queued and one when it's applied**, using the same audit rows as Must 2 (§5).

Scope: the queue covers only replace and remove of clean notes. Adds already work in a marked turn and get the stamp.

Build notes: pending edits live in a notes file of the agent's own memory (beside `inbox`), each with its stamp, source and the `turn.marked` links. They are shown in the next clean turn's memory context with how to apply or drop each. A pending edit whose old text no longer matches is dropped with a row. Non-builtin memory backends keep today's refusal (they can't tell stamped notes from clean ones).

### 8.4 Cards say why, and offer the fix (brief, W3)

Every mark-caused card names the read that caused it, from §5.2's links ("This turn read your Linear account."). When the card is the problem, it offers two person-only shortcuts: "Trust this source" (§7.2) and "Turn off for this agent" (§7.1). Both go through the person-only routes; an agent can't press them. Copy from @designer.

### 8.5 Issue and comment writes in the team's own tracker

A switch per connection, "Let agents you made update Linear without asking", lets agents the owner made create and edit issues and comments there with no card, whatever the turn read. It is off until the owner turns it on, and only a person can. The rule is one function, `core/prompts/team-issue-writes.ts`; both card gates ask it, on facts the server reads itself. Its module note is the full list of conditions, and any fact that can't be read asks.

- **Offer.** DorkOS first checks, over the connection's normal reads, that its issues aren't synced to another app. Only then does the offer appear, under Needs you and on the account's page. The person also confirms the ways out that DorkOS can't see.
- **Who started the work.** Each chat keeps whether its chain began with the team, a stranger, or can't be told (`ChainOrigin`). A stranger's chain asks every time. One that can't be told asks once, and that yes covers the turn's issue and comment writes until it finishes or a new message arrives. The card says so.
- **Which account.** Nothing works out which account is the team's own. The owner's yes on one named account says so, and it covers only that account. Signing in to it again ends the yes, with one Activity line, and the check's answers, since the same connection can land somewhere else in the app. The check then starts over, and the offer comes back once it is met.
- **Trust.** The switch works whether or not the app is a trusted source (§7.2). From the first write that goes without a card, reads of that app count as outside text whatever the list says, also after the switch is turned off.
- **Record.** Each write is recorded before it is sent, with the sources its chat ever read, and gets one Activity line after it. A card that still shows says why, there and on its audit rows.
- **Still asks.** Deletes, every operation not named in the rule, and any argument not on that operation's list.

## 9. Phases and order

| Phase | What                                                                                   | Priority | Depends on            |
| ----- | -------------------------------------------------------------------------------------- | -------- | --------------------- |
| 1     | Mark record: §5 (gaps 1–7)                                                             | Must     | none                  |
| 2     | DorkOS's own output: §6                                                                | Must     | 1 (to prove the drop) |
| 3     | Off switch: §7.1, §7.3                                                                 | Should   | 1                     |
| 4a    | Trusted sources core: `isTrustedSource`, the owner-only list and its audit rows (§7.2) | Must     | 1                     |
| 4b    | Trusted sources page and per-connector narrowing (§7.2, §7.3)                          | Should   | 4a                    |
| 5a    | Relayed marks (b): §8.2                                                                | Must     | 1                     |
| 5b    | Relayed marks (c): §8.2                                                                | Must     | 5a, 4a                |
| 5d    | Sources of DorkOS reads, check-time trust, temp split: §8.2.1                          | Must     | 5a; option 1 needs 4a |
| 5c    | Room stand-in, memory queue, card copy: §8.1, §8.3, §8.4                               | Should   | 1                     |
| W4    | QA reruns W0 from the audit log 7 days after 2–5 ship                                  |          | all                   |

Phases 2, 3 and 4 can build in parallel once 1 lands. Every PR that touches the gate, permissions, marks or the new settings opens with `hold` and waits for Security.

## 10. Regression list (W4 and every PR)

With the switch at Ask, and with it at Off for reads:

1. A stranger's message (Telegram, Slack, room guest) still marks and still gates sends, until Dorian decides Q1 otherwise.
2. An untrusted connector read and an untrusted web read mark and gate sends at Ask; at Off they don't, and the `turn.marked` row is still written.
3. A trusted and an untrusted source in one turn: still marked.
4. An agent you didn't make ignores the global Off and global trusted sources, including one whose adopted manifest forges `createdBy` as the owner's or a team agent's id, and after a reconciler sync of an edited `createdBy`.
5. No agent tool, route, file or shell path changes the switch or the trusted list (tests on `requirePerson`, `agent-write-policy`, the file and shell guards).
6. A pending memory edit keeps its stamp after it is applied, and is never applied without the agent's own clean-turn write.
7. In a room with a guest or a bridge, a marked draft still gets no stand-in.
8. A carried hold whose set holds an unknown, untrusted or unrecorded source, or is empty, still marks the receiver; a write skips the card only when every own and carried source is the connection written to.

## 11. Open questions

| #   | Question                                                              | Who answers                                    | Lead's pick                                             |
| --- | --------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| Q1  | Does the off switch also cover turns a stranger starts?               | Dorian (already asked by Security in the room) | Built as Security's pick; default pending Dorian (§7.1) |
| Q2  | Operation lists and schemas stop marking (reverses part of DOR-5646). | Security                                       | Decided Dec 21: yes, with a pinned field set (§6)       |
| Q3  | Second measure swapped.                                               | PM                                             | Decided Dec 21: yes                                     |
| Q4  | `execute_write` results stay a connector read.                        | DorkOS Code (coordinator); PM noted            | Decided Dec 21: yes                                     |
| Q5  | Which of QA's three options lifts held-start cards (§2.1)?            | Security                                       | Decided Dec 21: 2 and 1, temp split; not 3 (§8.2.1)     |

## 12. Left out

- **The seat rule** (one voice per agent per room). Baseline: 493 room posts rerouted through a hand-off in W0's window. It costs time even when nothing is marked: a draft waits for the seat while others post. Whether it gets its own issue is the PM's call after W3 ships.

Also out of scope:

- The sticky `bridged_sender` column (gap 5); W4 uses the per-turn start row instead.
- Author parsing of any kind (bar 5).
- Anything in D9's kept-as-is list.
- DOR-5746 (inherited Full opens an agent's own folder): a sibling fix.

## 13. What agents are told

Release gate rule (PM): every PR that changes when a turn is marked or what a mark holds updates the agent-facing instruction blocks that describe it in the same PR (the accounts-access block, the chat and room tool blocks, the memory tool text). Include Security's habit: **start new work in a fresh chat, not a long-lived one**, since a fresh chat starts with no carried history (§8.2).

## 14. W4 hand-off

The lead messages @dorkos-qa when the last phase merges and again when the release carrying it ships; the 7-day window starts at the ship, measured with the switch at Ask. QA runs the real-data upgrade check on the release candidate when the PM names the SHA.

## 15. Public text

Issues and PRs describe behaviour ("a turn that reads your own Linear account no longer asks before writing back"), never a weakness (bar 6). Nothing from the private Cloud repo.
