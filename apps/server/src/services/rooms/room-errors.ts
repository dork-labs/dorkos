/**
 * The room domain's typed refusals, and the one port it needs into the agent
 * registry.
 *
 * Split out of `room-service.ts` so the routes can map an error onto a status
 * code without importing the service, and so the roster half and the room half
 * can throw the same errors without one importing the other.
 *
 * @module server/services/rooms/room-errors
 */
import type { ResponseMode } from '@dorkos/shared/mesh-schemas';

/** Machine-readable failures the routes map onto status codes. */
export type RoomErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'ENTRY_NOT_FOUND'
  | 'MEMBER_NOT_FOUND'
  | 'AGENT_NOT_FOUND'
  /** The durable remote-delivery queue is at its explicit safety ceiling. */
  | 'COMMUNITY_OUTBOX_FULL'
  /** A local agent may not write to a stale, revoked, or unenrolled remote mirror. */
  | 'COMMUNITY_DELIVERY_UNAVAILABLE'
  | 'SLUG_TAKEN'
  | 'INVALID_SLUG'
  /**
   * A roster edit would leave a direct message holding the exact member set
   * another direct message already holds (DOR-1616).
   *
   * **`SLUG_TAKEN` for a DM's name, which is who is in it.** A channel is
   * identified by `#slug` and a DM by its roster, so both have a "that name is
   * somebody else's" refusal — and both are refusals rather than silent merges,
   * because two conversations with the same people cannot be reconciled by a
   * database.
   *
   * Reachable only by ADDING to, or REMOVING from, an existing DM: opening one
   * that already exists is idempotent by design and answers with the
   * conversation instead. Take Kai out of the DM with Ana and Kai while a DM
   * with just Ana already exists, and this is what says so.
   */
  | 'DM_MEMBER_SET_TAKEN'
  /**
   * A handle somebody asked for is live on another author (spec `handles` §8).
   *
   * **Three handle codes, not one**, because they are three different things a
   * person does about it: pick another, ask whoever had it, or fix the spelling.
   * Collapsing them would make the message do work the code should. This is the
   * direct lesson from Buzz, which enforces uniqueness in the index and then
   * swallows the violation — a user who picks a taken handle is told nothing,
   * and their profile syncs without it.
   */
  | 'HANDLE_TAKEN'
  /**
   * A handle somebody asked for is tombstoned to another author, or is one of
   * the seeded broadcast reservations (`everyone`, `here`, `channel`, `room`). A freed
   * handle stays its original author's forever, and they may take it back
   * (spec `handles` §3).
   */
  | 'HANDLE_RESERVED'
  /**
   * A handle somebody asked for reads as another author's, live or released,
   * once both are case-folded and skeletoned by Unicode TR39 (`0rion` beside
   * `orion`, DOR-3156). The message names the handle it looks like.
   */
  | 'HANDLE_LOOKALIKE'
  /** A handle somebody asked for fails the grammar in `@dorkos/shared/handle`. */
  | 'INVALID_HANDLE'
  | 'NESTED_THREAD'
  /**
   * A moment was offered with no source, with nothing a person could read, or —
   * on the agent path — naming somebody other than its author
   * (team-room-home spec D5.1, `RoomService.postMoment`).
   *
   * **Never reachable from a request.** No route and no tool accepts a moment;
   * they are minted by detectors inside this process, so this code means a
   * detector built one wrong, the same way `RESERVED_NATURAL_KEY` means DorkOS
   * built a key wrong.
   */
  | 'INVALID_MOMENT'
  | 'ROOM_ARCHIVED'
  /**
   * Somebody who is not the owner tried to rename or archive a SYSTEM room —
   * a room carrying a well-known key, which today means #team (team-room-home
   * spec D3.1).
   *
   * **Narrow on purpose, and what it now guards is the TOOL path.**
   * `RoomService.updateRoom` is operator-only since DOR-608, so this code can no
   * longer come from a route; it comes from `update_room`, the capability verb
   * an agent renames a channel with. #team is the one channel that verb may not
   * touch, because the product renders its home tab from it.
   *
   * A 403 rather than a 404: the caller is a member of a room it can see, and
   * "you may not rename this one" is more useful than pretending it is gone.
   */
  | 'SYSTEM_ROOM'
  /**
   * A hub's space is private (spec A6): just its owner and the owner's agents.
   * A person from a chat bridge stays in their own bridged chat and may not be
   * added to any other room there.
   */
  | 'PRIVATE_SPACE'
  | 'OPERATOR_ONLY'
  /**
   * A membership change would have left two or more agents in a room the owner
   * is not on the roster of — the three-way rule (ADR 260814-025326). Agents may
   * open rooms with each other; they may not hold a conversation the person
   * cannot see.
   *
   * **A separate code from `OPERATOR_ONLY`, because it is a different fact.**
   * `OPERATOR_ONLY` answers "who may do this" and the caller is the wrong
   * person. This one answers "what shape may a room be in", and its caller is
   * always the RIGHT person: both membership verbs are operator-only already, so
   * the only caller this can refuse is the owner herself. Reusing the other code
   * would tell her she is not allowed to change her own rooms, which is not what
   * happened.
   */
  | 'OWNER_MUST_BE_PRESENT'
  /**
   * A non-person tried to do something only a person may do — today, stopping a
   * room ({@link RoomVisibility.requirePersonAuthor}).
   *
   * It used to guard reactions too. It does not any more: an agent may put an
   * emoji on a message (ADR 260814-195522, which reverses etiquette E16b).
   */
  | 'PEOPLE_ONLY'
  /**
   * A person asked to move an agent to another account (`rooms.reseat`) and no
   * account it may use has usage left right now.
   */
  | 'NO_ACCOUNT_LEFT'
  /**
   * An agent asked to move its own seat (`rooms.reseat`, DOR-3145) while a limit a person set
   * says not now: its account is below the share it must be at, or its usage cannot be read.
   */
  | 'AGENT_MAY_NOT_MOVE_YET'
  /**
   * A person asked to move an agent to another account while it is answering
   * here. Its running turn would bind the seat back to the old session, so the
   * move waits until the turn is done.
   */
  | 'AGENT_WORKING'
  /**
   * A person asked to move an agent that has not answered in this room yet.
   * There is no session to move; its first turn starts on its usual account.
   */
  | 'NOTHING_TO_MOVE'
  /**
   * A person asked to move an agent to another account, and its chat's own records could not be
   * read or saved for the new chat. The agent stays in its chat; asking again tries again.
   */
  | 'AGENT_RECORDS_UNREADABLE'
  /**
   * `leave_room` was aimed at something that is not a channel (spec
   * `rooms-management-tools` §D9, DOR-1611).
   *
   * **A channel can be re-entered and a direct message cannot**, and that
   * asymmetry is the whole refusal. Leaving a channel loses nothing that cannot
   * be handed back: the row, its `#slug` and its whole history stay, the owner
   * sees every room on the install whether or not she is a member, and she can
   * add the agent again. Leaving a DM is one-way — `findDmByMemberSet` needs an
   * EXACT member-set match, so `{owner, agent}` matches nothing once one of them
   * has gone, and re-opening mints a SECOND conversation beside the first rather
   * than returning to it. The same trap the cockpit already warns a person about
   * before they leave a DM.
   *
   * Spelled `kind !== 'channel'`, never `kind === 'dm'`, for the reason its
   * `post` twin above gives: an unrecognized kind takes the narrower branch and
   * never gets more reach than a DM (`.claude/rules/room-conduct.md`).
   */
  | 'TOOL_LEAVE_NOT_IN_DM'
  /**
   * `archive_room` was asked to archive something that is not a channel (spec
   * `agent-permissions` D12). A direct message stays until the person archives
   * it, the same rule `leave_room` follows.
   */
  | 'TOOL_ARCHIVE_NOT_IN_DM'
  /**
   * `archive_room` was asked to archive a channel connected to an outside chat.
   * Its archive is the disconnect the person makes, which also closes the
   * bridge; archiving it alone would leave the bridge believing it is live.
   */
  | 'TOOL_ARCHIVE_BRIDGED'
  /**
   * `update_room` was asked to rename a direct message (spec
   * `rooms-management-tools` §D12 amendment, DOR-1611).
   *
   * **A DM's name is its roster, not a field.** Its title is derived from who is
   * in it and re-derived when that changes (`dm-title-follows-roster`), so a
   * title an agent wrote there is a label that survives only until the next
   * membership change — and in the meantime it has renamed a conversation
   * belonging to whoever else is in it. A channel is the opposite: its name is
   * the thing people type, and fixing a wrong one is the verb's whole purpose.
   *
   * The TOPIC stays writable in both, for `requireSystemRoomWritable`'s reason:
   * describing a room you are in is ordinary participation.
   *
   * Spelled `kind !== 'channel'`, never `kind === 'dm'`, for the reason its two
   * `TOOL_*_NOT_IN_DM` siblings above give: an unrecognized kind takes the
   * narrower branch (`.claude/rules/room-conduct.md`).
   */
  | 'TOOL_RENAME_NOT_IN_DM'
  /**
   * A canvas document was named that this room's table does not hold.
   *
   * Scoped to the room, so an id from another room resolves here exactly as an
   * id that never existed — a member holding one learns nothing about a room
   * they are not in.
   */
  | 'CANVAS_DOCUMENT_NOT_FOUND'
  /**
   * Somebody else is editing that canvas document right now, so the change was
   * HELD rather than applied (spec `room-canvas` §3.5, ADR `0292`).
   *
   * The half of ADR `0292` that was deferred and never landed: the update used to
   * be dropped in silence and both sides told nothing. The person editing sees a
   * quiet banner, and the agent's tool result says it was held rather than
   * reporting success.
   */
  | 'CANVAS_BEING_EDITED'
  /**
   * A bare `update_canvas` or `close_canvas` arrived from a member with nothing
   * of their own on this room's canvas (spec `room-canvas` §5.6).
   *
   * A room has no shared active document by design — nothing steals anybody's
   * tab — so those two verbs default to the author's OWN last document, and a
   * member who has opened nothing here has nothing to default to. Refusing is
   * the only safe answer: the alternative default acts on somebody else's work.
   */
  | 'CANVAS_NO_DEFAULT_DOCUMENT'
  /**
   * A `control_ui` action that only makes sense in a one-on-one session was
   * called inside a room (spec `room-canvas` §5.4).
   *
   * Sixteen of the twenty-two actions, expressed as an ALLOW-list of the six
   * canvas verbs so a twenty-third action is refused by default rather than
   * leaking onto one agent's private stream. `apply_layout` matters most: it is
   * the one action that reaches this machine, and refusing it in a room is a
   * security property rather than a tidiness one.
   */
  | 'CANVAS_ACTION_NOT_AVAILABLE_IN_A_ROOM'
  /**
   * Somebody asked to follow themselves (spec `canvas-agent-seat` §6).
   *
   * A refusal rather than a quiet no-op, because the only way to send one is a
   * client that has confused two author ids, and a claim that silently did
   * nothing would leave a toggle stuck on with nothing behind it.
   */
  | 'CANNOT_FOLLOW_YOURSELF'
  /**
   * More people are following somebody on this machine than one process will
   * hold claims for (spec `canvas-agent-seat` §6).
   *
   * The bound exists because a claim is memory the follower's client asks for,
   * and anything a client can ask for without limit is something it can ask for
   * without end. It is far above any real room: reaching it means something is
   * looping, and the sentence says to try again rather than pretending the
   * follow worked.
   */
  | 'TOO_MANY_FOLLOWERS'
  /**
   * The canvas writer faulted, or is not reachable from this process at all.
   *
   * **Not a 404 and not the caller's fault.** It used to answer `ROOM_NOT_FOUND`,
   * which says "that thing does not exist" to every surface that turns a code
   * into a status — and the thing did exist; the write failed. The two real
   * causes are a database that says no (busy, locked, or opened read-only by a
   * host reading somebody else's file) and a process that stood no canvas up.
   * Both are conditions of the SERVER, so this is a 503: the request was fine
   * and may well work on the next try.
   */
  | 'CANVAS_UNAVAILABLE'
  /**
   * `post_to_room` was called by an agent whose turn in that room was STOPPED
   * (DOR-1313).
   *
   * An interrupt is delivered, not obeyed: a turn stopped while its process was
   * still spawning kept running and posted a seven-thousand-character answer
   * through the tool twenty-three seconds after the room said everything here
   * had been stopped. The room's own delivery already declines a stopped turn's
   * narration; this is the same refusal on the half the turn speaks for itself.
   *
   * **It is not absolute, and the two limits belong here rather than in a
   * commit message.** It lasts until the next turn this agent is given in this
   * room — the room asking again is what lifts it, so an agent nobody triggers
   * again is refused here indefinitely, though never in any OTHER room, since
   * the mark is per `(room, agent)`. And a halt followed straight away by a new
   * message lifts it for the live turn, so a stopped turn still running can post
   * inside that window. Holding it against the live turn as well would be a
   * mute, and Stop ends a turn rather than changing a setting.
   */
  | 'TURN_WAS_STOPPED'
  /**
   * A rooms capability was called on a login-on install by a caller the surface
   * could name neither as an agent nor as a person
   * (`service/room-caller-author.ts`'s `callerAuthor`).
   *
   * **A refusal rather than a fallback, and that is the whole fix.** These verbs
   * act on ONE member's rooms, so "who is asking" is not decoration; resolving an
   * unattributable caller to the install owner is how an invited person's API key
   * came to read the owner's direct messages. There is no honest default on an
   * install that requires a login, so there is no default.
   *
   * With login off it is reached only by a CHAT with no agent identity (the
   * in-session tool server is the one surface that names its chat, as
   * `sessionId`; a surface that starts naming one opts into this refusal): a chat
   * speaks for its agent, never for the person, so it never takes the operator
   * fallback that other unattributable callers get there (the documented
   * DOR-505 residual, DOR-2863).
   */
  | 'UNIDENTIFIED_CALLER'
  /**
   * A caller presented an `X-DorkOS-Agent` token this machine could not verify —
   * a revoked agent, an expired token, or a forgery (`routes/room-caller.ts`,
   * DOR-1361).
   *
   * **A refusal rather than a fall-through, and the fall-through is what it
   * replaces.** `resolveCaller` used to read an unverifiable token as "no agent
   * presented", which dropped the caller into branch 3 and resolved it to the
   * install owner. On a single-identity install that is not an escalation —
   * omitting the header entirely reaches the same place, which is the documented
   * DOR-505 residual — but it laundered the attribution: every file attached,
   * every handle renamed and every turn halted by a dead agent went into the
   * record as the person's own act, and the routes that say "only a person may
   * do this" were not enforcing it.
   *
   * A 401 rather than a 403, because the caller's credential IS the problem and
   * a working token is exactly what would change the answer.
   */
  | 'AGENT_IDENTITY_UNVERIFIED'
  /**
   * A write with no agent identity and no browser session, on an install whose
   * owner could prove themselves with one (DOR-3330). Only the owner's
   * session makes a post, a membership change or a stop theirs. A 401: the person's step-up
   * at this computer is exactly what would change the answer.
   */
  | 'PERSON_SESSION_REQUIRED'
  /**
   * A Telegram broadcast channel (`chat.type === 'channel'`) was offered to
   * `RoomService.createBridgedRoom` (chats-as-channels spec §3.3). A broadcast
   * channel is not a conversation — there is no room kind for it, and the claim
   * card offers only "Ignore"/"Leave".
   */
  | 'BROADCAST_NOT_BRIDGEABLE'
  /**
   * `RoomService.createBridgedRoom` was asked to bridge a `(adapterId, chatId)`
   * that already has a bridge row whose `bindingId` differs, or whose room is
   * archived (chats-as-channels spec §3.5). Both are re-bridge shapes —
   * adopting the surviving row for a different binding (which usually, but
   * not always, means a different agent — a binding can also be re-created
   * for the SAME agent), or un-archiving and reusing it for the same binding
   * — and both are task 1.5's lifecycle, not this create path's.
   * `createBridgedRoom` only ever self-heals the plain replay: the same
   * `(adapterId, chatId)` bridged again for the SAME live binding.
   */
  | 'CHAT_ALREADY_BRIDGED'
  /**
   * `RoomService.addMember` refused a second agent on a bridged room (spec
   * §3.4, D-6 Q3): outbound consent is per binding, so a second agent's
   * replies would have no gate that names them — a half-silent room where one
   * agent answers into the chat and the other answers only into the cockpit.
   * `buildBridgeSecondAgentRefusedNotice` is posted into the room BEFORE this
   * throws, so the refusal is visible there too, not just in the API error.
   */
  | 'BRIDGE_SECOND_AGENT_REFUSED'
  /**
   * `RoomService.createBridgedRoom` received a `chatType` outside the closed
   * set it declares (`'private' | 'group' | 'supergroup' | 'channel'`), or a
   * `channelType` that fails `ChannelTypeSchema`. Both fields' TypeScript
   * types are a claim about the caller's discipline, not a runtime
   * guarantee — the values cross a trust boundary from Telegram's own string
   * (`chat.type`, `packages/relay/src/adapters/telegram/inbound.ts:470`)
   * through several untyped hops before they reach this method. Refused
   * rather than silently falling through the kind-mapping ternary, which
   * would otherwise treat any unrecognized `chatType` as `channel`.
   */
  | 'UNKNOWN_CHAT_TYPE'
  /**
   * An external author was offered an identity a natural key cannot be built
   * from — an empty platform type, instance id or platform user id, or a
   * segment carrying the key separator (chats-as-channels spec §4.1). Refused
   * rather than coerced: a key that can be spelled two ways is a person who
   * can be two authors, and a key with an empty segment is a person who could
   * collide with another.
   */
  | 'EXTERNAL_IDENTITY_INVALID'
  /**
   * A local mint path was offered a natural key beginning `platform:`, the
   * prefix reserved for people outside this machine (spec §4.1). The three
   * local shapes — `local`, `user:{id}`, an agent's absolute directory —
   * cannot spell it, so reaching this is a bug rather than a user action; it
   * is a refusal rather than an assertion because the alternative is an
   * operator or an agent silently rendering as a stranger, or shadowing an
   * external author's row and inheriting their messages.
   */
  | 'RESERVED_NATURAL_KEY'
  /**
   * The operator tried to declare an author to be themselves that is not
   * somebody on a platform outside this machine (DOR-1778). A link says "these
   * words are mine" and so silences the notifications an author's messages
   * would raise; pointing one at an agent, at the system author or at another
   * person would silence somebody ELSE'S words, which is why the one shape it
   * accepts is a `platform:` row.
   */
  | 'IDENTITY_NOT_EXTERNAL'
  /**
   * `RoomService.postExternal` was aimed at a room with no live bridge row
   * (chats-as-channels spec §4.2). An external author is only ever a member of
   * a room that projects an external chat; landing one anywhere else would put
   * a stranger in the operator's own private conversation. Checked against the
   * bridge store here rather than trusted from the caller, the same shape the
   * create path takes.
   */
  /**
   * A post named an attachment id that is not this room's, or is somebody
   * else's and not yet posted. Never a 403: existence is not leaked.
   */
  | 'ATTACHMENT_NOT_FOUND'
  /** A post named an attachment that another entry already carries. A file belongs to one message. */
  | 'ATTACHMENT_ALREADY_POSTED'
  /** A post named more attachments than `uploads.maxFiles` allows, or named one twice. */
  | 'TOO_MANY_ATTACHMENTS'
  /**
   * An agent's `post_to_room` named a file outside its OWN working directory
   * (spec `canvas-agent-seat` §4).
   *
   * **Its own code because it is its own mistake.** The global boundary in a
   * project room contains every member's working copy, so "that file exists and
   * you may read it" and "that file is yours to attach" are different questions
   * — and this is the second one answering no. The fix is to copy the file in,
   * which the message says.
   */
  | 'ATTACHMENT_PATH_REFUSED'
  /** A canvas document named a protected file, or one with more than one hard link (DOR-4060). */
  | 'CANVAS_PROTECTED_FILE'
  /** A document an app opened would hold a widget action other than a link (DOR-3293). */
  | 'CANVAS_APP_WIDGET_ACTION'
  /** An agent tried to open a file the room's members cannot read (DOR-4110). */
  | 'CANVAS_MEMBERS_CANT_READ'
  /** An agent named a path that is missing, is a folder, or is a kind of file this install does not accept. */
  | 'ATTACHMENT_UNREADABLE'
  /** An agent named a file bigger than `uploads.maxFileSize`. */
  | 'ATTACHMENT_TOO_LARGE'
  | 'NOT_A_BRIDGED_ROOM'
  /** Owner-only room work asked for while the owner account cannot be read (member checks G8a). */
  | 'OWNER_ACCOUNT_UNREADABLE'
  /**
   * A channel's lead was set to somebody who cannot lead it, or on a room that has none to set
   * (DOR-2823): not an agent member of the room, or a direct message, where everything a
   * person says is already addressed to whoever is in it.
   */
  | 'INVALID_LEAD'
  /** An agent tried to put the room's own 👀 receipt on a message (DOR-2823). */
  | 'RECEIPT_EMOJI_RESERVED'
  /** A reaction that is not a single real emoji, from a caller the HTTP schema did not check. */
  | 'INVALID_REACTION'
  /**
   * `RoomService.rebridge` was asked to re-bridge a `(adapterId, chatId)` that has no surviving
   * bridge row (chats-as-channels spec §3.5). Re-bridging is the lifecycle path that reuses or
   * adopts a row a previous bridge left behind; with nothing to reuse, the caller wanted
   * `createBridgedRoom` instead. Refused rather than silently falling back to a create, because
   * the two differ in whether an existing room and its history are adopted.
   */
  | 'NO_SURVIVING_BRIDGE'
  /**
   * Somebody asked for a room's own files on an install where
   * `config.rooms.repo.enabled` is `false` (spec `project-rooms` §3.12).
   *
   * A 409 rather than a 404: the surface exists and the request was well
   * formed — the person turned this off, and turning it back on is what changes
   * the answer. Nothing on disk is deleted when it is off, so a room that
   * already had files still has them.
   */
  | 'ROOM_REPOS_DISABLED'
  /**
   * A hard delete would have destroyed work no `main` holds — an agent's
   * worktree with uncommitted edits, or with commits it never merged back
   * (spec `project-rooms` §3.2).
   *
   * The refusal names the worktrees, because the remedy is in them: merge the
   * work, or delete anyway. Archiving never reaches this — an archived room
   * keeps everything.
   */
  | 'ROOM_REPO_UNMERGED_WORK'
  /**
   * A room's files were asked for on a machine with no `git` on it.
   *
   * A room repo IS a git repository, so this is not a degradation DorkOS can
   * work around — and it is not a 500 either, because nothing is broken: the
   * machine is missing a program, the message says which, and installing it is
   * what changes the answer. Raised only where a repo is being CREATED; the
   * delete guard treats a worktree it cannot read as unfinished work instead,
   * which is the conservative answer when the reason might be a missing binary.
   */
  | 'ROOM_REPO_GIT_UNAVAILABLE'
  /**
   * Somebody asked for the files of a room that has none (spec `project-rooms`
   * §3.9).
   *
   * **Asked only AFTER the caller has been admitted to the room**, so it can
   * never be the thing that tells an outsider a room exists — that answer is
   * `ROOM_NOT_FOUND`, and it comes first.
   *
   * One code for two situations, because `RoomRepoService.hasRepo` is one
   * predicate over both: a room nobody has given files to, and every room while
   * `config.rooms.repo.enabled` is off. A member reading a room with no files
   * should be told the room has no files, whichever of those is why.
   *
   * A 409 rather than a 404: the room is real and the caller may see it, and
   * "there is nothing here yet" is a state the person can change.
   */
  | 'ROOM_HAS_NO_REPO'
  /**
   * A file path could have meant somewhere other than inside the room's repo —
   * `..`, an absolute path, a backslash, a control character, an empty segment
   * (`room-files.ts`).
   *
   * Refused before git is asked anything, so a hostile path never becomes an
   * argument. A 400: nothing about the room or the caller would change it.
   */
  | 'ROOM_FILE_PATH_INVALID'
  /**
   * A path is not in the commit that was read.
   *
   * A different code from `ROOM_NOT_FOUND` on purpose, and it discloses
   * nothing: by the time a path can be wrong, the caller has already been
   * admitted to the room, so the only fact this leaks is about a room they can
   * already list.
   */
  | 'ROOM_FILE_NOT_FOUND'
  /**
   * A path is in the tree but is not the kind of thing that was asked for — a
   * directory asked for as a file, a file asked for as a directory, or a
   * **symlink**, which is listed and never followed.
   *
   * The symlink half is the one that matters: a link in a room's tree can name
   * any path on the machine, and nothing in DorkOS resolves it. The message
   * says which of the three it was, because the remedy differs.
   */
  | 'ROOM_FILE_NOT_READABLE'
  /**
   * A save carried something that would not be a text file — a `NUL` byte
   * (spec `project-rooms` §3.10).
   *
   * The read path answers a file with a `NUL` in it as `binary` and never
   * decodes its bytes, so committing one would hand somebody a file they saved
   * and can no longer open. A 400: it is about what was sent, and nothing about
   * the room or the caller would change the answer.
   */
  | 'ROOM_FILE_NOT_TEXT'
  /**
   * A person's upload, move or save-from-the-chat would land on a path the
   * room's files already hold (spec `agent-home-desk` §7.1).
   *
   * Refused rather than overwritten, and the message names the path: the app
   * turns this into "replace, or keep both?", and replacing is a choice the
   * person makes by naming the file in the upload's `replace` list — never one
   * the server makes for them.
   */
  | 'ROOM_FILE_EXISTS'
  /**
   * One upload carried more files than the twenty a single commit and a single
   * room entry take (`ROOM_UPLOAD_MAX_FILES`). Refused while still being read.
   */
  | 'ROOM_UPLOAD_TOO_MANY_FILES'
  /**
   * Something that only makes sense for a room with files was asked of a room
   * without any — a working copy, a merge, a file listing (spec `project-rooms`
   * §3.4, §3.6).
   *
   * Separate from `ROOM_REPOS_DISABLED`, which is about the INSTALL: this one
   * says the feature is available and this particular room was never given
   * files. The remedy differs — turn the setting back on, versus give this room
   * a repo — so the codes do too.
   *
   * No `ROOM_REPO_` prefix, unlike its three neighbours, and that is on purpose:
   * the spec names this code verbatim in §3.6's refusal contract, which agent
   * tools will answer with. A code an agent may be told to expect is not one to
   * rename for tidiness.
   */
  | 'NOT_A_PROJECT_ROOM'
  /**
   * `merge_to_room_main` was called with unsaved changes in the agent's own
   * working copy (spec `project-rooms` §3.6, refusal 2).
   *
   * The whole merge model is "commit in your tree, merge the commits", so an
   * uncommitted edit is work the merge would silently leave behind. The remedy
   * is entirely in the agent's own hands and its own tree — commit it, or throw
   * it away — which is why this is a refusal and not something the server
   * offers to tidy up.
   */
  | 'UNCOMMITTED_WORK'
  /**
   * The branch being merged does not contain `main`'s tip (spec §3.6, refusal
   * 3), so the merge would not be a clean replay of somebody else's work on top
   * of the agent's.
   *
   * **This is what makes every merge conflict-free**, and therefore what makes
   * "main is never left in a conflicted state" a property of the code rather
   * than a hope: a branch that already contains `main` merges by definition.
   * The refusal carries how far apart the two are, because the number decides
   * what the agent does next — sync, resolve in its OWN tree, and try again.
   * Resolving in the integration tree is what one-writer forbids.
   */
  | 'BEHIND_MAIN'
  /**
   * A room's `main` checkout has changes the server did not make (spec §3.10's
   * dirty-main detection, applied here to merges).
   *
   * The integration tree has exactly one writer and it is DorkOS. Something
   * else wrote in it — an operator with a terminal, most likely — and merging
   * on top would mix their work into somebody else's merge commit or lose it.
   * Loud degradation rather than quiet corruption: everything stops until a
   * person deals with it.
   */
  | 'MAIN_CHECKOUT_DIRTY'
  /**
   * The room's shared git config names a program git would run — a filter,
   * diff or merge driver, an include, an fsmonitor, a credential helper
   * (`assertRoomRepoConfigSafe` in `repo/room-repo-git.ts`). Written by
   * something outside DorkOS, most likely an agent's unsandboxed shell. Every
   * server git command in the room refuses until a person removes the keys.
   */
  | 'ROOM_REPO_CONFIG_UNSAFE'
  /**
   * The work being merged carries a symlink pointing outside the room's files
   * (spec §3.6, refusal 5).
   *
   * A room's repo is shared with other people's agents, and a link out of it is
   * a way to publish — or to overwrite — whatever the reader can reach on the
   * machine it is checked out on. The rule is publish-on-change: copy the file
   * in, do not point at it. A link into the repository's own `.git` counts as
   * outside for the same reason: it is not one of the room's files.
   */
  | 'SYMLINK_ESCAPES_REPO'
  /**
   * One file in the incoming work is larger than the room's `maxFileBytes`
   * (spec §3.6, refusal 5).
   *
   * The cap comes from the sidecar, frozen when the repo was enabled, so a
   * config change today cannot make yesterday's contents illegal. Big files
   * belong in the room's attachments, which is what they are for.
   */
  | 'FILE_TOO_LARGE'
  /**
   * The merge would take the room's files past `maxRepoBytes` (spec §3.6).
   *
   * Measured on the resulting tree rather than on the delta, because the cap is
   * a statement about how large a room's files may be and not about how fast
   * they grow.
   */
  | 'REPO_CAP_EXCEEDED'
  /**
   * Another merge holds the room's merge queue and this caller waited longer
   * than `config.rooms.repo.mergeQueueWaitMs` for its turn — or the queue was
   * already full when it arrived (spec §3.6, refusal 4).
   *
   * **The ordinary case is not this code.** Merges into one room run one at a
   * time and a second caller QUEUES; this is only what is left when the wait is
   * spent, and it means the room is busier than the wait cap allows for rather
   * than that anything is broken.
   */
  | 'MERGE_IN_FLIGHT'
  /**
   * A merge did not complete and was rolled back — `main` is exactly where it
   * was.
   *
   * Unreachable through the ordinary path, and kept anyway: `BEHIND_MAIN`
   * guarantees the branch already contains `main`, so nothing is left to
   * conflict. It stands for the window that guarantee does not cover — somebody
   * committing into the integration tree by hand between the check and the
   * merge — and the code exists so that case is reported as a refusal with a
   * clean tree behind it rather than as a server error over a half-merged
   * checkout.
   */
  | 'MERGE_CONFLICT'
  /**
   * There is nothing to merge: the agent has no working copy in this room yet,
   * or its branch holds nothing `main` has not already got.
   *
   * **Not in the spec's list, and it earns its place** — without it the two
   * empty cases would either fail obscurely inside git or produce an empty
   * merge commit and a room entry announcing that somebody merged nothing. A
   * refusal is visible; an announcement of nothing is noise the whole room
   * pays for.
   */
  | 'NOTHING_TO_MERGE'
  /**
   * The work being merged carries a **submodule** — a gitlink pointing at
   * another git repository.
   *
   * A room's files have to be the room's own. A gitlink is a pointer at a
   * repository this room knows nothing about, which every member would then
   * have to fetch from somewhere DorkOS never chose, over credentials it never
   * granted; and it is the one tree entry no validation here can see inside,
   * because the object it names does not live in this repository at all. It
   * used to reach `main` unchecked, since the tree listing dropped everything
   * that was not a blob and a gitlink is a `commit`.
   */
  | 'SUBMODULE_NOT_ALLOWED';

/** A refusal from the room domain, carrying a code the routes can switch on. */
export class RoomError extends Error {
  constructor(
    readonly code: RoomErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'RoomError';
  }
}

/**
 * What anyone but the operator is told when a room's shared git settings name a
 * program: the fact and who fixes it, with no path and no command (DOR-2457).
 */
export const ROOM_REPO_CONFIG_UNSAFE_MEMBER_MESSAGE =
  'This room’s files are paused until the person who runs this DorkOS fixes the room’s git ' +
  'settings.';

/**
 * Quote one word for a POSIX shell, so a command a person copies runs exactly
 * what it says. A key's subsection is whatever the author of the settings chose,
 * quotes included, and the command below is one somebody pastes into a terminal.
 *
 * @param word - The word to quote.
 */
function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * `ROOM_REPO_CONFIG_UNSAFE`, carrying what it found (spec `agent-home-desk`
 * §5.2, DOR-2457).
 *
 * **Two audiences, so two answers.** The operator needs the settings file, the
 * offending keys and a command to paste. Anybody else in the room, agents
 * included, is told only that the files are paused and who fixes them
 * ({@link forMember}): the file sits under the operator's data folder, and a
 * path on this machine is not something a room member was ever shown. Every
 * surface that answers a caller picks one through {@link roomRefusalFor}.
 *
 * **The command travels apart from the sentence** ({@link command}). A key's
 * subsection is whatever the author of the settings chose, backticks and quotes
 * included, so a command set inside prose could be mangled by whatever renders
 * the prose; a separate field is shown as-is. {@link message}, which is what
 * the log records, carries both.
 */
export class RoomRepoConfigUnsafeError extends RoomError {
  /**
   * One shell command that removes every offending key, each word quoted for a
   * POSIX shell; `null` when the settings could not be read at all.
   */
  readonly command: string | null;

  /** The operator's sentence without the command: the file and the keys. */
  readonly forOwner: string;

  /**
   * Build the refusal. Its message is the operator's sentence followed by the
   * command, for the log.
   *
   * @param configFile - The room's shared settings file, `<room>/repo/.git/config`.
   * @param keys - The offending keys as `git config --list` prints them; empty
   *   when the file could not be read at all.
   */
  constructor(
    readonly configFile: string,
    readonly keys: readonly string[]
  ) {
    const command =
      keys.length === 0
        ? null
        : keys
            .map(
              (key) => `git config --file ${shellQuote(configFile)} --unset-all ${shellQuote(key)}`
            )
            .join(' && ');
    const forOwner =
      keys.length === 0
        ? `This room’s git settings (${configFile}) could not be read, so DorkOS will not work on ` +
          `its files until they can be.`
        : `This room’s shared git settings (${configFile}) contain entries that can make git run ` +
          `programs: ${keys.join(', ')}. DorkOS will not merge, save or read this room’s files ` +
          `until they are removed. Something outside DorkOS added them, most likely a command an ` +
          `agent ran. The room’s Files section shows the command that removes them.`;
    super(
      'ROOM_REPO_CONFIG_UNSAFE',
      command === null ? forOwner : `${forOwner} The command: ${command}`
    );
    this.name = 'RoomRepoConfigUnsafeError';
    this.command = command;
    this.forOwner = forOwner;
  }

  /** The sentence for anybody but the operator: no path, no keys, no command. */
  get forMember(): string {
    return ROOM_REPO_CONFIG_UNSAFE_MEMBER_MESSAGE;
  }
}

/** What a caller is told about a refusal: the sentence, and the command when it is theirs to run. */
export interface RoomRefusalBody {
  /** The sentence. */
  error: string;
  /** The refusal's code. */
  code: RoomErrorCode;
  /** A command to paste; only ever the operator's (DOR-2457). */
  command?: string;
}

/**
 * Ask whether the owner is asking, answering "no" if the question itself fails.
 *
 * @param ownerAsking - The question.
 */
function askSafely(ownerAsking: () => boolean): boolean {
  try {
    return ownerAsking();
  } catch {
    return false;
  }
}

/**
 * The refusal as THIS caller may see it (DOR-2457).
 *
 * Every refusal reads the same to everyone except {@link RoomRepoConfigUnsafeError},
 * whose file path, keys and command are the operator's alone. **Withheld unless
 * the caller is known to be the operator**, so a surface that cannot say who is
 * asking fails closed. Shared by `sendRoomError` (HTTP) and the room
 * capabilities (MCP), the two places a refusal leaves the server.
 *
 * `ownerAsking` is a question, not an answer, because answering it reads the
 * owner account: it is asked only for the one refusal it changes, and a throw
 * while asking is "no" rather than a refusal that never reaches its caller.
 *
 * @param err - The refusal.
 * @param ownerAsking - Asks whether the caller was resolved as the install's owner.
 */
export function roomRefusalFor(err: RoomError, ownerAsking: () => boolean): RoomRefusalBody {
  if (!(err instanceof RoomRepoConfigUnsafeError)) return { error: err.message, code: err.code };
  if (!askSafely(ownerAsking)) return { error: err.forMember, code: err.code };
  return err.command === null
    ? { error: err.forOwner, code: err.code }
    : { error: err.forOwner, code: err.code, command: err.command };
}

/**
 * What the room domain needs to know about an agent, without reaching into mesh
 * internals.
 *
 * **Still keyed on the directory, and only on the directory** — that is the
 * point of ADR 260726-170126, enforced here by the lookup taking a path and
 * nothing else. What changed under ADR 260801-003051 is that the ANSWER now
 * carries the occupant's manifest id: an author row is minted for one occupant
 * of a directory, and telling one occupancy generation from the next needs the
 * current occupant's id at the seam that decides who owns a handle. Nobody may
 * look an agent up BY that id, and nobody may supply one.
 */
export interface RoomAgentLookup {
  /**
   * Resolve an agent by its directory.
   *
   * @param agentPath - Absolute path to the agent's project directory.
   * @returns The agent registered there, or `null` when none is — which is what
   *   makes an author a ghost.
   */
  byPath(agentPath: string): RoomAgent | null;
}

/** What the room domain knows about one agent. */
export interface RoomAgent {
  /**
   * The manifest ULID of the agent occupying this directory right now.
   *
   * **Derived, never caller-supplied.** It is read off the registry row by
   * whoever implements {@link RoomAgentLookup}, and it exists mainly for one
   * comparison: an author row stamped for a DIFFERENT occupant of this same
   * directory is a previous generation, and claims no handle and receives no
   * turn (ADR 260801-003051). Nothing here keys identity on it; a waiting run
   * is saved with it, which is how a first turn finds its computer (W18).
   */
  id: string;
  /** The agent's handle — what somebody types after an `@`. */
  name: string;
  /** The agent's rendered name. */
  displayName: string;
  /** The manifest default, which seeds a DM membership. */
  responseMode: ResponseMode;
  /** Emoji avatar, cached onto the author row for rendering. */
  emoji: string | null;
  /** Identity colour, cached onto the author row for rendering. */
  color: string | null;
  /** The stored nickname its face is drawn from (DOR-3065). Read live, never cached. */
  nickname?: string;
}
