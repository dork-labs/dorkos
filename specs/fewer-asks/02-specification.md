# Fewer asks: outside-text marks, trusted sources and an off switch

**Status:** draft, for Security's read · **Lead:** DorkOS Code (project lead chat) · **Linear project:** "Fewer asks: outside-text marks with trusted sources and an off switch" · **Room:** #proj-fewer-asks

Sources this spec takes as given, not re-decided here: the project brief (Security, Dec 21, room canvas), QA's W0 baseline (room canvas), the PM's W3 cut-list and the thread under it, DorkOS Code's Must calls, and Security's OK on memory with three conditions.

## 1. The problem

DorkOS marks a turn when it reads "outside text", then holds or refuses some actions in that turn. It marks by the kind of read, not by who wrote the text. Over 23 days that caused 916 asks and refusals (about 40 a day), and QA estimates well over 90% of the marking text was the team's own.

Worse, the mark's source lives only in memory (`services/core/turn-power/live-outsider-turns.ts`, `ReadMarkSource` and `readSources`). Nothing is saved, so nobody can say after the fact why a turn was marked, why a card was raised, or what was refused. Security's bar 2 and QA's W4 proof both need that record. So it is built first.

## 2. Goal and measure

- At least 80% fewer mark-caused asks and refusals over 7 days after W1–W3 ship, against W0's 916 (about 40 a day).
- No new way in for outsiders: every case in §10's regression list still holds.
- Room posts: see §8.1. The reroute count W0 reports is not caused by marks, so this spec proposes a different second measure.

## 3. Words

- **Mark:** the turn read text DorkOS can't vouch for. Stored marks stay bare (`TurnMarks.outsider`); the source is new data this spec saves.
- **Mark source:** what set the mark: a read (connector, shell network, web, another server's MCP tool, file place, room, chat, memory, a DorkOS tool) or how the turn started (stranger, room turn, relayed message, carried hold, previous turn's record).
- **Gate:** any place a mark holds, cards or refuses an action (§5.3 lists them).
- **Trusted source:** a source the owner says only the team can write to. Its text doesn't mark.

## 4. Decisions already made

| #   | Decision                                                                                                                                                | By                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| D1  | An off switch, global and per agent, working like the other permissions.                                                                                | Dorian                    |
| D2  | Nothing GitHub-specific; every reader is covered the same way.                                                                                          | Dorian                    |
| D3  | Trusted sources: yes.                                                                                                                                   | Dorian                    |
| D4  | Measure first (W0, done).                                                                                                                               | Dorian                    |
| D5  | Must 1: DorkOS's own tool output never marks.                                                                                                           | DorkOS Code (coordinator) |
| D6  | Must 2: one saved audit row per mark, built first.                                                                                                      | DorkOS Code (coordinator) |
| D7  | W3 items 3–6 are Should.                                                                                                                                | DorkOS Code (coordinator) |
| D8  | Memory (W3 item 6) is OK on three conditions, written verbatim in §8.3.                                                                                 | Security                  |
| D9  | Kept as-is: changes to other agents' schedules or config, writes to setup and extensions folders, unattended connector writes, outside sends, spending. | PM                        |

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
- **Gap 7, Linear writes carded with write-back on.** QA is checking it; this spec takes QA's result and does not redo it. Phase 1 makes it visible either way: when `shouldAsk`'s same-source path (`core/prompts/should-ask.ts`, `sameSourceWhy`; `turn-power/marks-from.ts`, `everyMarkFrom`) declines, it writes the failing check (`no-level | start-not-clean | room-note | other-source:<kind> | marked-by-another-chat`) on the card's audit row. Today only the allowed case is recorded. Likely causes from reading the code, for QA to confirm: a turn start not recorded clean (room, task, hand-off, restart), a previous turn's read record turning into `unknown`, another source in the same turn, or the agent's other running chat marking this one.

### 5.5 Phase 1 done when

- Every reader and start kind writes a `turn.marked` row with the fields above; a census test fails on a reader with no kind.
- Every gate in §5.3 writes a `turn.mark_refused` row with links; a census test fails on a new gate without one.
- Cards carry `links.markEvents`; the same-source decline reason is on the card's row.
- QA can rerun W0 from the audit log alone, with no transcript inference.

## 6. Phase 2: DorkOS's own tool output never marks (Must 1)

The rule lives in one table, `DORKOS_TOOL_READS` (`core/capabilities/dorkos-tool-reads.ts`). A name not in it counts as outside and marks; that fail-closed default stays. Phase 2 reviews each `outside` and `self` entry and moves DorkOS's own text to `local`. W0: about 269 asks (29%).

| Tool                                                         | Today                                         | Change                                                                                                | Why                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectors.list_granted_operations`                         | marks as a read of that connection (DOR-5646) | never marks                                                                                           | The list is DorkOS's own pinned, immutable operation revisions and their input schemas. No stranger can write them. **This reverses part of DOR-5646, which marked it as the provider's catalog text; Security to confirm (§11, Q2).** |
| Its error path                                               | marks as `dorkos-tool`                        | never marks                                                                                           | DorkOS's own error text.                                                                                                                                                                                                               |
| `rooms.read_canvas`, `ui.read_canvas_document`               | outside                                       | marks only when a document's author is not on the team (a guest, a bridged sender, an outside member) | A canvas is room members' words. In a team-only room that is the team.                                                                                                                                                                 |
| `tasks_get_run_history`, `tasks.view_runs`, `tasks.view_run` | outside                                       | marks only when that run's own turn was marked (its stored hold), like `chat_read`                    | Run output can quote what that run read. A clean run's output is our own.                                                                                                                                                              |
| Every other `outside` entry                                  | outside                                       | reviewed one by one in the PR; each kept entry gets a one-line reason in the table                    | The census test already forces every tool to be listed.                                                                                                                                                                                |

**Not changed here: `connectors.execute_write` results.** The PM's item 1 lists them. Their answer carries the app's own objects (an issue's description, a comment thread), which people outside the team can write in a shared workspace. They stay a read of that connection, so W2 (a trusted Linear or PostHog source) and the gap 7 fix are what remove those 73 asks. The lead raises this with DorkOS Code and the PM (§11, Q4).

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

What it covers: marks from **reads** (every reader in §5.1) and from relayed or carried marks. What it does not cover by default: **turns a stranger starts**. Security's bar 3 asks for that to be a separate row, "Turns a stranger starts", defaulting to today's behaviour. Dorian decides (§11, Q1). The build makes it a separate field either way, so his answer only changes a default.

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

An agent installed from the marketplace, or another person's agent not yet screened, does not take "Record only", "Off" or trusted sources from the global default. It uses Ask and an empty trusted list until a person sets them on that agent's own page. "Made by the owner" reads the agent's `createdBy`, which the server writes once at creation and no PATCH may write (`agent-write-policy.ts`, `mesh-schemas.ts`): the owner, or an agent the owner made, counts; a marketplace package does not. Because `agent.json` sits in the agent's own folder, phase 3 copies that answer into the person-set file beside the permission floor the first time it is read, and the gate reads the copy. An agent with no `createdBy`, or one that names someone else, is treated as not made by the owner.

## 8. Phase 5: ask less where it doesn't matter (W3 items 3–6, Should)

Item 3 is §7.2. The rest:

### 8.1 Room posts from a marked turn (item 4)

What the code does today: **every** `post_to_room` from a chat that is not the agent's room seat is handed to the seat (`rooms/handoff/room-handoff.ts`, `gate`), marked or not. That is the seat rule (one voice per agent per room), not a mark gate. The mark does two things on top: the seat's two-minute stand-in post is refused (`seat-stand-in.ts`, `refused: 'outside-words'`), so the draft waits up to an hour for the seat; and the seat may decline it as outside words.

Change: when the room is team-only (every member is the owner or an agent of this space, no Telegram or Slack bridge, no guest or outside member), a marked draft gets the same stand-in as an unmarked one. Rooms with any outsider keep today's hand-off. The room fact is computed when the stand-in is decided, not cached.

So this item removes stand-in refusals and some of the 38 declines. It does **not** lower the 493 reroutes; only a change to the seat rule would. §11, Q3 proposes measuring "marked drafts refused a stand-in, plus declines" instead.

### 8.2 Relayed marks (item 5)

A mark carried to another chat (`chat-message-ceiling.ts`, report-back, spin-off, room posts) carries forward only when at least one of the sending turn's sources was untrusted and gating (effect `gates`). A sending turn marked only by trusted sources, or with the switch at Off for that agent, sends no mark. A sender whose sources are unknown still carries it. W0: 158.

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

## 9. Phases and order

| Phase | What                                                      | Priority | Depends on            |
| ----- | --------------------------------------------------------- | -------- | --------------------- |
| 1     | Mark record: §5 (gaps 1–7)                                | Must     | none                  |
| 2     | DorkOS's own output: §6                                   | Must     | 1 (to prove the drop) |
| 3     | Off switch: §7.1, §7.3                                    | Should   | 1                     |
| 4     | Trusted sources: §7.2, §7.3                               | Should   | 1                     |
| 5     | Room stand-in, relayed marks, memory queue, card copy: §8 | Should   | 1; 8.2 needs 3 and 4  |
| W4    | QA reruns W0 from the audit log 7 days after 2–5 ship     |          | all                   |

Phases 2, 3 and 4 can build in parallel once 1 lands. Every PR that touches the gate, permissions, marks or the new settings opens with `hold` and waits for Security.

## 10. Regression list (W4 and every PR)

With the switch at Ask, and with it at Off for reads:

1. A stranger's message (Telegram, Slack, room guest) still marks and still gates sends, until Dorian decides Q1 otherwise.
2. An untrusted connector read and an untrusted web read mark and gate sends at Ask; at Off they don't, and the `turn.marked` row is still written.
3. A trusted and an untrusted source in one turn: still marked.
4. An agent you didn't make ignores the global Off and global trusted sources.
5. No agent tool, route, file or shell path changes the switch or the trusted list (tests on `requirePerson`, `agent-write-policy`, the file and shell guards).
6. A pending memory edit keeps its stamp after it is applied, and is never applied without the agent's own clean-turn write.
7. In a room with a guest or a bridge, a marked draft still gets no stand-in.

## 11. Open questions

| #   | Question                                                                                                                             | Who answers                                    | Lead's pick                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------- |
| Q1  | Does the off switch also cover turns a stranger starts?                                                                              | Dorian (already asked by Security in the room) | Security's: no; a separate row, default today's behaviour |
| Q2  | Operation lists and schemas stop marking (reverses part of DOR-5646).                                                                | Security                                       | Yes: DorkOS's pinned revisions, which no stranger writes  |
| Q3  | Second measure: "marked drafts refused a stand-in, plus declined hand-offs", in place of "room-post reroutes" (not caused by marks). | PM                                             | Yes                                                       |
| Q4  | `execute_write` results stay a connector read; W2 and gap 7 remove those asks instead.                                               | DorkOS Code and PM                             | Yes                                                       |

## 12. Out of scope

- The seat rule itself (one voice per agent per room).
- The sticky `bridged_sender` column (gap 5); W4 uses the per-turn start row instead.
- Author parsing of any kind (bar 5).
- Anything in D9's kept-as-is list.
- DOR-5746 (inherited Full opens an agent's own folder): a sibling fix.

## 13. Public text

Issues and PRs describe behaviour ("a turn that reads your own Linear account no longer asks before writing back"), never a weakness (bar 6). Nothing from the private Cloud repo.
