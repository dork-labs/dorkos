/**
 * Where each write capability runs, for the ones the home does not keep
 * (`write-capabilities.test.ts`). Every id is a gate name (`gateViewOf(c).id`), and every
 * entry names one exact id with its reason.
 *
 * @module services/core/agent-computer/__tests__/write-capabilities.fixtures
 */

/** Said for the parts of the app's window an agent drives: they act on its own chat's window. */
const OWN_WINDOW = 'acts on the window or canvas of the agent’s own chat';
/** Said for a read that travels as a POST. */
const READ_AS_POST = 'reads only; its input travels in the body';

/** Writes an agent makes on the agent computer itself, each with why. */
export const RUNS_HERE: ReadonlyMap<string, string> = new Map([
  // Its files, terminal and memory.
  ['files.copy', 'copies a file in the agent’s own folder'],
  ['terminal.close', 'closes a terminal; an agent already has a shell here'],
  ['terminal.create', 'opens a terminal; an agent already has a shell here'],
  ['canvas.send_doc_event', 'sends an event to a document the agent already reaches'],
  ['canvas.recover_doc_file_save', 'finishes a save already made here; only its owner may'],
  ['memory.write', 'writes the agent’s own memory'],
  ['work-graph.record-pr', 'notes the pull request the agent’s own work opened'],
  // Its chats.
  ['session_start', 'starts a chat for the agent’s own work'],
  ['chat.send', 'sends a message to a chat'],
  ['chat.stop', 'stops another chat’s running turn, as its Stop button does'],
  ['session.compact', 'shortens the agent’s own chat'],
  ['sessions.send_message', 'sends a message, which starts a turn'],
  ['sessions.update_queued_message', 'edits a message waiting in the agent’s own chat'],
  ['sessions.remove_queued_message', 'drops a message waiting in the agent’s own chat'],
  ['heartbeat.end_beat', 'ends the agent’s own beat'],
  ['wakes.cancel', 'cancels a watch the agent’s own chat set'],
  ['approvals.withdraw', 'takes back the agent’s own request'],
  [
    'connectors.cancel_held_action',
    'stops an action in a connected app while it waits; it never does one',
  ],
  [
    'relay_notify_user',
    'It sends a message and changes no connection. The chat’s own permission to start conversations still decides.',
  ],
  // Rooms, to-dos and shared work.
  ['rooms.post', 'posts in a room the agent is in'],
  ['rooms.react', 'reacts to a room message'],
  ['rooms.post_message', 'posts in a room, on the path the app uses'],
  ['rooms.reply_in_thread', 'replies in a thread, on the path the app uses'],
  ['rooms.toggle_reaction', 'reacts to a room message, on the path the app uses'],
  ['rooms.open_canvas_document', 'puts a document on a room canvas, on the path the app uses'],
  ['rooms.change_canvas_document', 'changes a document on a room canvas, on the path the app uses'],
  ['rooms.close_canvas_document', 'closes a document on a room canvas, on the path the app uses'],
  ['rooms.mark_canvas_editing', 'says a room canvas document is being edited'],
  ['rooms.merge', 'merges the agent’s own copy of a room’s files'],
  ['rooms.set_up_files', 'sets up files for a room the agent is in'],
  ['rooms.create', 'opens a room for the agent’s work'],
  ['rooms.add_members', 'adds members to a room the agent is in'],
  ['rooms.remove_members', 'removes members from a room the agent is in'],
  ['rooms.update', 'changes the title, topic or lead of a room the agent is in'],
  ['rooms.leave', 'leaves a room'],
  [
    'rooms.discuss_canvas_document',
    'opens a canvas document’s discussion in a room the agent is in',
  ],
  ['rooms.archive', 'puts away a channel the agent is in; nothing in it is deleted'],
  ['todos.add', 'adds a to-do'],
  ['todos.update', 'changes a to-do'],
  ['todos.run_again', 'runs a to-do again'],
  ['todo_promises.add', 'writes down a promise the agent made'],
  ['todo_promises.update', 'updates a promise the agent made'],
  ['work-claims.claim', 'claims a piece of work'],
  ['work-claims.release', 'lets go of a claim'],
  ['work-queue.read_agent', 'reads a work queue; it is filed as an act and changes nothing'],
  // The window and the browsers.
  ['ui.control', OWN_WINDOW],
  ['ui.screenshot', OWN_WINDOW],
  ['ui.click', OWN_WINDOW],
  ['ui.type', OWN_WINDOW],
  ['ui.press', OWN_WINDOW],
  ['ui.scroll', OWN_WINDOW],
  ['ui.record_start', OWN_WINDOW],
  ['ui.record_stop', OWN_WINDOW],
  ['ui.configure_doc_channel', OWN_WINDOW],
  ['ui.approve_doc_route', OWN_WINDOW],
  ['ui.revoke_doc_route', OWN_WINDOW],
  ['ui.send_canvas_event', OWN_WINDOW],
  ['ui.patch_canvas_state', OWN_WINDOW],
  ['rooms.apply_canvas_command', 'the room half of ui.control, which calls it'],
  ['local_browser.act', 'drives the browser tab a person shared with the agent'],
  ['local_browser.ask_person', 'asks a person to help in that browser'],
  // Reads that count as writes by their tier or their method.
  ['accounts_probe', 'checks what a Claude account has left, and changes nothing'],
  ['page.preview', READ_AS_POST],
  ['runtime-control.status', READ_AS_POST],
]);

/** Said where a tool and a REST path do one job: the path is the app's, and takes only a person. */
const APP_PATH =
  'the path is the app’s, for a person; the tool acts as the agent and checks its place';

/**
 * For each write in {@link RUNS_HERE} that declares no REST path: the hand-written route that
 * does the same job, or `null` when there is none. Nothing pairs the two by itself, so a route
 * an agent is refused says why the tool still runs.
 */
export const HAND_ROUTES: ReadonlyMap<string, readonly [route: string, why?: string] | null> =
  new Map<string, readonly [string, string?] | null>([
    ['memory.write', null],
    ['work-graph.record-pr', null],
    ['session_start', ['POST /api/sessions/:sessionId/messages']],
    ['chat.send', ['POST /api/sessions/:sessionId/messages']],
    ['chat.stop', ['POST /api/sessions/:sessionId/interrupt', APP_PATH]],
    ['session.compact', ['POST /api/sessions/:sessionId/command-intents/:intent', APP_PATH]],
    ['heartbeat.end_beat', null],
    ['approvals.withdraw', null],
    ['relay_notify_user', null],
    ['rooms.post', ['POST /api/rooms/:id/entries']],
    ['rooms.react', ['POST /api/rooms/:id/entries/:entryId/reactions']],
    ['rooms.merge', ['POST /api/rooms/:id/repo/merge', APP_PATH]],
    ['rooms.set_up_files', ['POST /api/rooms/:id/repo', APP_PATH]],
    ['rooms.create', ['POST /api/rooms', APP_PATH]],
    ['rooms.add_members', ['POST /api/rooms/:id/members', APP_PATH]],
    ['rooms.remove_members', ['DELETE /api/rooms/:id/members/:authorId', APP_PATH]],
    ['rooms.update', ['PATCH /api/rooms/:id', APP_PATH]],
    ['rooms.leave', ['DELETE /api/rooms/:id/members/:authorId', APP_PATH]],
    ['rooms.archive', ['PATCH /api/rooms/:id', APP_PATH]],
    ['todos.add', ['POST /api/todos', APP_PATH]],
    ['todos.update', ['PATCH /api/todos/:id', APP_PATH]],
    ['todos.run_again', ['POST /api/todos/:id/runs', APP_PATH]],
    ['todo_promises.add', ['POST /api/agents/:agentId/todo-promises', APP_PATH]],
    ['todo_promises.update', ['PATCH /api/todo-promises/:id', APP_PATH]],
    ['work-claims.claim', null],
    ['work-claims.release', null],
    ['work-queue.read_agent', null],
    ['ui.control', ['POST /api/sessions/:sessionId/canvas', APP_PATH]],
    ['ui.screenshot', null],
    ['ui.click', null],
    ['ui.type', null],
    ['ui.press', null],
    ['ui.scroll', null],
    ['ui.record_start', null],
    ['ui.record_stop', null],
    ['ui.configure_doc_channel', null],
    ['ui.approve_doc_route', ['PUT /api/canvas/docs/:id/routes/:routeId/grant', APP_PATH]],
    ['ui.revoke_doc_route', ['DELETE /api/canvas/docs/:id/routes/:routeId/grant', APP_PATH]],
    ['ui.send_canvas_event', ['POST /api/canvas/docs/:id/events']],
    ['ui.patch_canvas_state', null],
    ['rooms.apply_canvas_command', ['POST /api/rooms/:id/canvas']],
    ['local_browser.act', ['POST /api/local-browser/navigate', APP_PATH]],
    ['local_browser.ask_person', null],
    ['accounts_probe', ['POST /api/runtimes/claude-code/accounts/:id/usage-checks', APP_PATH]],
  ]);

/**
 * Writes the tier alone would miss: filed as reads, and they write. A new one like these, with
 * no HTTP path, is not found by the test and has to be added here by hand.
 */
export const WRITES_BY_NAME: readonly string[] = [
  'connectors.shell_execute_write',
  'connectors.request_connection',
];

/** Writes an agent runs through its tools here, whose own REST path is a person's. */
export const TOOL_ONLY: ReadonlyMap<string, string> = new Map([
  ['wakes.cancel', 'an agent cancels with its tool, on its own chat; the path is a person’s'],
  ['connectors.cancel_held_action', 'an agent cancels with its tool; the path is the app’s'],
  ['page.preview', 'an agent previews with its tool; the path is the app’s'],
  ['runtime-control.status', 'the path is the program’s that started the chat'],
]);

/** Said for a write its own rules decide, wherever the call comes from. */
const AT_HOME = 'decided as at the home; the audit names the computer';
/** Said for an action held only for some inputs: in a marked turn, or from someone else's computer. */
const HELD_BY_INPUT =
  'decided as at the home, unless its input rule holds it: in a marked turn, or on a computer someone else linked';

/**
 * The writes an agent on another computer is offered that the wire table decides as at the
 * home, each with why. Every other write is refused or held for a card by the table itself. One
 * whose input decides is held for a card too when its rule holds the call.
 */
export const AS_AT_HOME: ReadonlyMap<string, string> = new Map([
  ['accounts_probe', AT_HOME],
  ['approvals.withdraw', AT_HOME],
  ['chat.send', AT_HOME],
  ['chat.stop', AT_HOME],
  ['connectors.cancel_held_action', AT_HOME],
  ['heartbeat.end_beat', AT_HOME],
  ['local_browser.act', AT_HOME],
  ['local_browser.ask_person', AT_HOME],
  ['memory.write', AT_HOME],
  ['page.preview', AT_HOME],
  ['relay_notify_user', HELD_BY_INPUT],
  ['rooms.add_members', HELD_BY_INPUT],
  ['rooms.archive', AT_HOME],
  ['rooms.create', HELD_BY_INPUT],
  ['rooms.leave', AT_HOME],
  ['rooms.merge', HELD_BY_INPUT],
  ['rooms.post', HELD_BY_INPUT],
  ['rooms.react', AT_HOME],
  ['rooms.remove_members', AT_HOME],
  ['rooms.set_up_files', AT_HOME],
  ['rooms.update', HELD_BY_INPUT],
  ['session.compact', AT_HOME],
  ['session_start', AT_HOME],
  ['todo_promises.add', AT_HOME],
  ['todo_promises.update', AT_HOME],
  ['todos.add', AT_HOME],
  ['todos.run_again', AT_HOME],
  ['todos.update', AT_HOME],
  ['ui.approve_doc_route', AT_HOME],
  ['ui.click', AT_HOME],
  ['ui.configure_doc_channel', AT_HOME],
  ['ui.control', HELD_BY_INPUT],
  ['ui.patch_canvas_state', HELD_BY_INPUT],
  ['ui.press', AT_HOME],
  ['ui.record_start', AT_HOME],
  ['ui.record_stop', AT_HOME],
  ['ui.revoke_doc_route', AT_HOME],
  ['ui.screenshot', AT_HOME],
  ['ui.scroll', AT_HOME],
  ['ui.send_canvas_event', HELD_BY_INPUT],
  ['ui.type', AT_HOME],
  ['wakes.cancel', AT_HOME],
  ['work-claims.claim', AT_HOME],
  ['work-claims.release', AT_HOME],
  ['work-queue.read_agent', AT_HOME],
]);

/** Writes whose input decides that have no tool, so {@link AS_AT_HOME} has no line for them. */
const NO_TOOL_DECIDED_BY_INPUT = [
  'rooms.open',
  'rooms.post_message',
  'rooms.reply_in_thread',
  'rooms.open_canvas_document',
  'rooms.change_canvas_document',
];

/** Every id whose input decides, for the check against the registered holds. */
export const DECIDED_BY_INPUT: readonly string[] = [
  ...[...AS_AT_HOME].filter(([, reason]) => reason === HELD_BY_INPUT).map(([id]) => id),
  ...NO_TOOL_DECIDED_BY_INPUT,
];

/** Reads that answer on their own path alone, with no caller bar to say so, each with why. */
export const OWN_PATH_READS: ReadonlyMap<string, string> = new Map([
  ['sessions.list_canvas', 'its path checks the chat it names first; an agent has `get_ui_state`'],
  [
    'sessions.read_canvas_document',
    'its path checks the chat it names first; an agent has `read_canvas_document`',
  ],
]);
