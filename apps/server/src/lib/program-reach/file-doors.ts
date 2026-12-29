/**
 * Every door that reads files, lists folders or takes a folder on this
 * computer, and what it asks of a program's key (spec `send-to-an-agent` §8.7,
 * DOR-5325).
 *
 * A key has files when it reads all chats and either its owner turned on
 * **Files on this computer** or it runs at Full autonomy (`filesHoldOf`,
 * `program-reach.ts`). A key without files is refused each door below, with a
 * sentence that says what its owner can do. A person, a live agent and the
 * command line's saved key at this computer are never asked.
 *
 * Two places ask: the registry's gate for every tool, on each door that runs
 * one (`trusted-caller.ts`), and the HTTP chain for routes written by hand
 * (`middleware/program-reach-gate.ts`). A tool with no row here is refused to a
 * key without files when its call names a folder or a file, and the census
 * (`__tests__/file-doors-census.test.ts`) fails until someone states its answer.
 *
 * Doors are written as `chat-doors.ts` writes them.
 *
 * @module lib/program-reach/file-doors
 */
import { isExtensionCapabilityId } from '@dorkos/shared/capabilities';
import { doorMatches } from './chat-doors.js';

/** Why a key has no files: it reads only its own chats, or nobody turned files on. */
export type FilesHold = 'own' | 'all';

/** What a door would do for a key: read files, add an agent, use a folder, or move the default one. */
type FilesAsk = 'files' | 'add-agent' | 'folder' | 'default-folder';

/** Where an owner turns files on. */
const PROGRAMS = 'Settings → Login & security → Programs.';

/** What a key without files is told, by what it asked for and why it has none. */
const SENTENCES: Readonly<Record<FilesAsk, Readonly<Record<FilesHold, string>>>> = {
  files: {
    all: `This key can’t read files. Its owner can turn on Files on this computer in DorkOS: ${PROGRAMS}`,
    own:
      'This key reaches only its own chats, so it can’t read files. In DorkOS, its owner can set ' +
      `it to All chats and turn on Files on this computer: ${PROGRAMS}`,
  },
  'add-agent': {
    all:
      'This key can’t add folders as agents. Its owner can add the folder as an agent in ' +
      `DorkOS, or turn on Files on this computer: ${PROGRAMS}`,
    own: 'This key can’t add folders as agents. Ask its owner to do it in DorkOS.',
  },
  folder: {
    all:
      'This key can’t use that folder. Its owner can add the folder as an agent in DorkOS, or ' +
      `turn on Files on this computer: ${PROGRAMS}`,
    own:
      'This key can’t use that folder. Its owner can add the folder as an agent in DorkOS. Or ' +
      `they can set the key to All chats, then turn on Files on this computer: ${PROGRAMS}`,
  },
  'default-folder': {
    all:
      'This key can’t change the default folder. Its owner can change it in DorkOS, or turn on ' +
      `Files on this computer: ${PROGRAMS}`,
    own: 'This key can’t change the default folder. Ask its owner to do it in DorkOS.',
  },
};

/** A door refused to a key without files, as the tool error it answers. */
export interface FilesRefusal {
  /** A sentence for the caller. */
  readonly error: string;
  /** Its tool code; `forbidden` over HTTP. */
  readonly code: 'key_no_files';
}

/**
 * The refusal for a key without files.
 *
 * @param ask - What the door would do.
 * @param hold - Why the key has no files.
 */
export function filesRefusal(ask: FilesAsk, hold: FilesHold): FilesRefusal {
  return { error: SENTENCES[ask][hold], code: 'key_no_files' };
}

/** The refusal's entry in the HTTP doors' table (`routes/capability-refusals.ts`), by tool code. */
export const KEY_FILES_TOOL_REFUSALS = {
  KEY_NO_FILES: {
    code: 'forbidden',
    detail: SENTENCES.files.all,
    alsoSays: Object.values(SENTENCES).flatMap((byHold) => Object.values(byHold)),
  },
} as const;

/** A door held for a key without files: always, or only when one of its conditions is met. */
interface HeldDoor {
  /** What the door would do. */
  readonly ask: FilesAsk;
  /** Held only when the call names one of these inputs. */
  readonly named?: readonly string[];
  /** Held only when one of these inputs is a folder's path rather than a name or a web address. */
  readonly local?: readonly string[];
  /** Held only when the settings it saves, under this input or at the top, set the default folder. */
  readonly settings?: 'patch' | 'top';
}

/** A door that takes something like a path and stays open, with why. */
interface OpenDoor {
  readonly open: string;
}

/** A door's answer for a key without files. */
type FileDoorAnswer = HeldDoor | OpenDoor;

const FILES: HeldDoor = { ask: 'files' };
const FILES_BY_CWD: HeldDoor = { ask: 'files', named: ['cwd'] };
const IN_A_PROJECT: HeldDoor = {
  ask: 'files',
  named: ['projectPath', 'installPaths', 'installRoot', 'path'],
  local: ['name', 'source'],
};
/** The same in the body of a package route, whose name is in its path. */
const PACKAGE_BODY: HeldDoor = { ...IN_A_PROJECT, local: ['source'] };

const CHAT_FOLDER: OpenDoor = {
  open: 'reads a chat or a runtime’s menu; the folder only says where to look for it',
};
/**
 * A tool no key may call, whatever its level or files (`key-writes.ts`).
 *
 * @internal Exported for testing.
 */
export const NO_KEY: OpenDoor = { open: 'refused to every key by its own rule' };

/**
 * Whole domains held, each because everything in it reads this computer's files or folders.
 *
 * @internal Exported for testing.
 */
export const FILE_DOMAINS: readonly string[] = [
  'files',
  'diff',
  'directory',
  'git',
  'documents',
  'workspaces',
  'projects',
  'workbench',
];

/**
 * The tools that take a folder or a file, by id, outside {@link FILE_DOMAINS}.
 *
 * @internal Exported for testing.
 */
export const FILE_CAPABILITIES: Readonly<Record<string, FileDoorAnswer>> = {
  // Facts about a folder the caller names.
  'harness.status': FILES,
  'mcp.config': FILES,
  'mesh.discover_agents': FILES,
  'agent.current': { ask: 'files', named: ['path'] },
  'agent.migrate_persona': { ask: 'files', named: ['path'] },
  'extensions.follow_folder': FILES_BY_CWD,
  'operator.get_agent': FILES_BY_CWD,
  'operator.count_agent_chats': FILES_BY_CWD,
  'operator.update_agent': FILES_BY_CWD,
  'operator.update_agent_boundaries': FILES_BY_CWD,
  'operator.update_agent_config': FILES_BY_CWD,
  'operator.update_agent_execution': FILES_BY_CWD,
  // Packages in one project's folder, or taken from a folder.
  'marketplace.install': IN_A_PROJECT,
  'marketplace.update': IN_A_PROJECT,
  'marketplace.uninstall': IN_A_PROJECT,
  'marketplace.link': FILES,
  'marketplace.install_package': PACKAGE_BODY,
  'marketplace.preview_package': PACKAGE_BODY,
  'marketplace.uninstall_package': PACKAGE_BODY,
  'marketplace.apply_updates': PACKAGE_BODY,
  'marketplace.create_dev_link': PACKAGE_BODY,
  'marketplace.list_installations': IN_A_PROJECT,
  'marketplace.check_updates': IN_A_PROJECT,
  'marketplace.check_files': IN_A_PROJECT,
  'marketplace.create_dev_link_preview': FILES,
  'marketplace.create_update_check': IN_A_PROJECT,
  'templates.create': { ask: 'files', local: ['source'] },
  // A room's folder, and a file shown as changes, which carries both whole copies.
  'rooms.list_files': FILES,
  'rooms.read_file': FILES,
  'rooms.read_canvas_diff': FILES,
  // An agent made from a folder; one with no folder named gets its own new one.
  'mesh.register_folder': { ask: 'add-agent' },
  'agents.create_agent': {
    ask: 'add-agent',
    named: ['directory'],
    local: ['template', 'package'],
  },
  // The folder a chat with none named starts in.
  'config.update': { ask: 'default-folder', settings: 'top' },
  'operator.config_patch': { ask: 'default-folder', settings: 'patch' },
  // Open, each with why.
  'mesh.deny_path': { open: 'hides a folder from scans and tells nothing about it' },
  'operator.sidebar_add_to_group': { open: 'names an agent in the sidebar and reads nothing' },
  'operator.sidebar_remove_from_group': { open: 'names an agent in the sidebar and reads nothing' },
  'page.preview': { open: 'reads an agent’s folder for a person or an agent, never a key' },
  'page.publish': { open: 'reads an agent’s folder for a person or an agent, never a key' },
  'chat.start_spin_off': { open: 'only a live agent starts one' },
  'runtime-control.prepare': { open: 'only a live agent’s own start is prepared' },
  'models.get': CHAT_FOLDER,
  'commands.list': CHAT_FOLDER,
  'sessions.fork': { open: 'asks the folder rule itself (`routes/key-folder.ts`)' },
  'sessions.send_message': { open: 'asks the folder rule itself (`routes/key-folder.ts`)' },
  'sessions.send_widget_action': { open: 'asks the folder rule itself (`routes/key-folder.ts`)' },
  'terminal.create': { open: 'only a key at Full autonomy with All chats, which has files' },
  'sessions.list': CHAT_FOLDER,
  'sessions.get': CHAT_FOLDER,
  'sessions.get_limit_history': CHAT_FOLDER,
  'sessions.update': { open: 'changes a chat; the folder only says where to look for it' },
  'search.list': { open: 'its source is a kind of chat, not a folder' },
  // Opens a file or a folder in a window.
  'ui.control': { ask: 'files', named: ['sourcePath', 'cwd', 'content'] },
  'ui.approve_doc_route': { open: 'a person approves the exact route, its file included' },
  'ui.patch_canvas_state': { open: 'its path is a place in a page’s data, not a file' },
  'extensions.create_media_ticket': NO_KEY,
  'sessions.hand_in_page_captures': NO_KEY,
  'sessions.save_location': NO_KEY,
  'sessions.open_canvas_document': NO_KEY,
  'sessions.update_canvas_document': NO_KEY,
  'todos.add': NO_KEY,
  'rooms.save_file': NO_KEY,
  'rooms.delete_file': NO_KEY,
  'rooms.create_file_from_attachment': NO_KEY,
  'rooms.repair_files': NO_KEY,
  'rooms.open': NO_KEY,
  'rooms.seat_member': NO_KEY,
  'rooms.open_canvas_document': NO_KEY,
  'rooms.change_canvas_document': NO_KEY,
};

/** Why a mini app's tools need no row: what each one does is the app's own business. */
const MINI_APP: OpenDoor = { open: 'a mini app’s tool answers by the key’s level' };

/**
 * An input that names a folder or a file on this computer.
 *
 * @internal Exported for testing.
 */
export const NAMES_A_PATH =
  /^(cwd|dir|directory|folder|root|roots|path|paths|source|workspaceKey|.+(Paths?|Roots?|Dir|Directory|Folder|Cwd))$/;

/** Whether a value is a folder's path, as a package or a template may be given one. */
function isLocalPath(value: unknown): boolean {
  return (
    typeof value === 'string' && /^\s*(\.{1,2}([/\\]|$)|[/\\~]|[a-z]:[/\\]|file:)/i.test(value)
  );
}

/** A plain record, or an empty one for anything else. */
function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** Whether a settings patch says anything about the default folder. */
function setsDefaultFolder(patch: unknown): boolean {
  return Object.hasOwn(recordOf(recordOf(patch).server), 'cwd');
}

/** Whether a held door's conditions are met by this call. */
function isMet(door: HeldDoor, input: unknown): boolean {
  if (!door.named && !door.local && !door.settings) return true;
  const given = recordOf(input);
  if (door.named?.some((field) => given[field] !== undefined && given[field] !== null)) return true;
  if (door.local?.some((field) => isLocalPath(given[field]))) return true;
  if (door.settings === undefined) return false;
  return setsDefaultFolder(door.settings === 'top' ? given : given.patch);
}

/**
 * The stated answer for a tool, or `undefined` for one with none.
 *
 * @param id - The capability's id.
 *
 * @internal Exported for testing.
 */
export function fileCapabilityAnswer(id: string): FileDoorAnswer | undefined {
  if (isExtensionCapabilityId(id)) return MINI_APP;
  if (Object.hasOwn(FILE_CAPABILITIES, id)) return FILE_CAPABILITIES[id];
  return FILE_DOMAINS.includes(id.split('.')[0]!) ? FILES : undefined;
}

/**
 * Why a key without files may not make this tool call, or `undefined` when it may.
 *
 * @param hold - Why the key has no files.
 * @param id - The capability's id.
 * @param input - The call's input.
 */
export function fileCapabilityRefusal(
  hold: FilesHold,
  id: string,
  input: unknown
): FilesRefusal | undefined {
  const answer = fileCapabilityAnswer(id);
  if (answer === undefined) {
    // Nobody stated an answer: closed when the call names a folder or a file.
    const named = Object.entries(recordOf(input)).some(
      ([field, value]) => value !== undefined && value !== null && NAMES_A_PATH.test(field)
    );
    return named ? filesRefusal('files', hold) : undefined;
  }
  if ('open' in answer) return undefined;
  return isMet(answer, input) ? filesRefusal(answer.ask, hold) : undefined;
}

/**
 * The routes held in the chain, before a chat door's own answer: each one a
 * key with files may use. A path under the same tree that is a person's alone
 * keeps that answer (`chat-doors.ts`).
 *
 * @internal Exported for testing.
 */
export const FILE_ROUTES: Readonly<Record<string, HeldDoor>> = {
  'GET /api/files': FILES,
  'GET /api/files/tree': FILES,
  'GET /api/files/content': FILES,
  'GET /api/files/raw': FILES,
  'POST /api/files/copies': FILES,
  'POST /api/uploads': FILES,
  'GET /api/uploads/:filename': FILES,
  'GET /api/diff/baseline': FILES,
  'GET /api/diff/baseline/raw': FILES,
  'GET /api/diff/pending': FILES,
  'POST /api/diff/revert': FILES,
  'GET /api/git/status': FILES,
  'GET /api/directory': FILES,
  'GET /api/directory/default': FILES,
  'GET /api/projects': FILES,
  'GET /api/projects/lookup': FILES,
  'GET /api/workspaces': FILES,
  // `lookup` and `disk-checkouts` too.
  'GET /api/workspaces/:id': FILES,
  'POST /api/workspaces': FILES,
  'DELETE /api/workspaces/:id': FILES,
  'POST /api/workspaces/ports': FILES,
  'POST /api/workbench/port-checks': FILES,
  'POST /api/workbench/bridge': FILES,
  // Makes a preview link, which then works for its half hour whatever the key's settings become.
  'POST /api/workbench/sign': FILES,
  'POST /api/agents/lookups': FILES,
  'GET /api/rooms/:id/files': FILES,
  'GET /api/rooms/:id/files/content': FILES,
  'GET /api/rooms/:id/files/raw': FILES,
  'GET /api/rooms/:id/canvas/documents/:documentId/diff': FILES,
  // Held by what the body names.
  'POST /api/agents': FILE_CAPABILITIES['agents.create_agent'] as HeldDoor,
  'POST /api/marketplace/packages/:name/install': PACKAGE_BODY,
  'POST /api/marketplace/packages/:name/previews': PACKAGE_BODY,
  'POST /api/marketplace/packages/:name/uninstall': PACKAGE_BODY,
  'POST /api/marketplace/updates': PACKAGE_BODY,
  'POST /api/marketplace/dev-links': PACKAGE_BODY,
};

/**
 * What a route asks of a key without files, or `undefined` for one that asks nothing.
 *
 * @param method - The request's method. A `HEAD` runs its `GET` route.
 * @param path - The request's path.
 * @param body - Reads the request's parsed body.
 */
export function fileRouteAsk(
  method: string,
  path: string,
  body: () => unknown
): FilesAsk | undefined {
  const asked = method === 'HEAD' ? 'GET' : method;
  const row = Object.entries(FILE_ROUTES).find(([door]) => doorMatches({ door }, asked, path));
  return row && isMet(row[1], body()) ? row[1].ask : undefined;
}
