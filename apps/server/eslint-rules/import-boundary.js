/**
 * The services import boundary (DOR-4924): one domain under `services/` imports another only
 * along a pair that is already there, and the pairs may only go.
 *
 * - **A domain** is a folder under `services/`, and each folder under `services/core/` is its own
 *   domain (`core/config`, `core/auth`). A file directly in `core/` is in domain `core`; a file
 *   directly in `services/` is a domain of its own, named by its stem.
 * - **An edge** is one statement in a non-test file under `services/` whose relative specifier
 *   resolves into a different domain under `services/`. Paths are resolved the computer wall's
 *   way (`inServices` in `computer-wall.js`), never matched as text. Imports from outside
 *   `services/` (routes, lib) and package imports are not counted.
 * - **What a statement is**: the forms the wall counts (`import`, `export … from`,
 *   `import x = require`, a literal `import()`, `declare module`), side-effect imports included,
 *   minus the type-only ones: `import type`, `export type … from`, an import or export-from whose
 *   every specifier is an inline `type`, `import type x = require` and an `import('…')` type. A
 *   type carries no code, so it is no dependency at run time.
 * - **Ports and composition roots** (`PORTS`, `COMPOSITION_ROOTS` below) are the two named
 *   exceptions, each ONE FILE with a reason and the decided record behind it. An import INTO a port
 *   is no edge: every domain must use it, so counting it measures a decision, not a tangle. A port
 *   is a leaf: a value import from it into another domain is refused outright. Only imports FROM a
 *   composition root are uncounted (it must import every domain); a domain importing the root still
 *   counts. Adding an entry is an edit to this file, with a ledger entry, read by the architect.
 * - **A composition root re-exports no domain.** It exports what it composes, never a binding it
 *   imported from a domain module (`export { x }` of an import, `export … from`, `export *`), so
 *   no file reaches a domain through the root and the root's uncounted imports cannot carry
 *   another domain's pair. `scripts/import-boundary/check-import-boundary.ts` refuses one
 *   (`rootReExports`); spec `computer-side-starts-alone` §5.1 (C9b).
 * - The rule refuses a statement whose pair (`from -> to`) is not in
 *   `import-boundary.baseline.json`. The count beside each pair is for
 *   `scripts/import-boundary/check-import-boundary.ts`, which measures with this file's
 *   classifier, refuses a pair's count grown or raised by hand, and lowers it (`--update`).
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inServices, isTestPath } from './computer-wall.js';
import { importsOf } from './space-boundary.js';

const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVICES = resolve(SERVER, 'src/services');

/** The baseline file, relative to the server package. */
export const BASELINE_FILE = 'eslint-rules/import-boundary.baseline.json';

/**
 * Ports: one file each (a path under `services/`, as {@link inServices} gives it), that every
 * domain may import without making an edge. Each exports only what callers need and imports no
 * other domain.
 */
export const PORTS = [
  {
    path: 'conversations/chat-origin/session-started-by-store',
    reason:
      'Who started each chat, and the store the boot wires: every domain that reads a chat’s lineage (tasks, rooms, extensions, the work graph) reads it, and it imports no domain except for types; a new chat’s birth is handed in at boot.',
    record:
      'spec computer-side-starts-alone §6 (C13: the started-by store moves to the space side, DOR-5152)',
  },
  {
    path: 'core/capabilities/capability-definition',
    reason:
      'defineCapability and its types: every domain declares its capabilities through it, and it imports no domain.',
    record: 'ADR 261123-170830 (the registry is the one place a capability is defined)',
  },
  {
    path: 'core/agent-tool-kit/agent-tool-kit',
    reason:
      'AgentToolDeps and the tool result helpers: every agent tool file, in whichever domain owns it, is handed and answers through them, and it imports no domain except for types.',
    record:
      'spec computer-side-starts-alone §5.1 (C9a: kernel homes, so no tool file imports runtimes/)',
  },
  {
    path: 'core/capability-kit/capability-kit',
    reason:
      'The computer tools kit: defineKitTool, the kit runner port, the in-process runner and the kit result classes. Kit tool files in computer-side domains declare through it, and it imports no domain, only packages/shared.',
    record:
      'spec computer-side-starts-alone §5.9 (C15: the kit in a kernel module); ledger 261223-023247, for the architect to read',
  },
  {
    path: 'core/person-gate/person-gate',
    reason:
      'The front-door checks about a person (the socket gate, credential check, network level, live connections, owner, exposure) that computer-side domains are handed instead of importing core/auth; startup fills it, and it imports no domain.',
    record: 'spec computer-side-starts-alone §7.5 (C6: front-door checks handed in)',
  },
  {
    path: 'core/tool-names/tool-names',
    reason:
      'How the DorkOS tool server and its tools are named on each runtime: tool files and prompt blocks in many domains spell them, and it imports no domain.',
    record:
      'spec computer-side-starts-alone §5.1 (C9a: kernel homes, so no tool file imports runtimes/)',
  },
  {
    path: 'core/untrusted-text/marked-turn-copy',
    reason:
      "The words for a marked and an unmarked turn: the copy of every door that names a turn's marks is built from it when its module loads, and it imports no domain.",
    record: 'spec computer-side-starts-alone §5.1 (C9a: the tasks tools text names marked turns)',
  },
  {
    path: 'core/member-checks/member-directory',
    reason:
      'The member directory port and its slot: every domain that asks who a caller is as a member of the space (the rooms now; the member gate and the moved sites later) asks it, and it imports no domain, only types from packages/shared. Startup wires the private-space directory in; item 16 swaps in the space store directory.',
    record:
      'spec member-checks §6.1 (the directory is a small port); approved by the architect for G4 (DOR-5334)',
  },
  {
    path: 'core/member-checks/member-gate',
    reason:
      'Not a swappable seam: a pure decision over the shared predicate (mayMember) and the member directory port, with memberMay and the named-action table beside it. Imported by the registry, the hand tools gate and the hand-route helper, and by the moved sites from G7; it imports no domain, and writes its audit line through the writer its caller hands it.',
    record:
      'spec member-checks §7.1, §7.2 and §8.5; approved by the architect for G5 (DOR-5335): one entry, no third or fourth without asking',
  },
  {
    path: 'core/computer-reads/computer-reads',
    reason:
      "What tasks, the work queue, to-dos, the relay, extensions and the rooms ask this computer before they start something (launchFacts, folderMayHoldTurns, chatBusy) and the one slot they are read through; it imports no domain, only types from packages/shared, and startup puts the computer's face in the slot.",
    record:
      'spec turns-survive-restarts §3.4.1 (T17c: a space-side file asks the computer and never imports the resolver); flagged for the architect: two port entries, this one and core/agent-defaults',
  },
  {
    path: 'core/agent-defaults/agent-execution-defaults',
    reason:
      "An agent's saved runtime, model, effort and own Files & commands stop, read off its manifest with the permission gate's reader handed in (the gate puts it in when it loads); tasks, extensions and the session resolver read it, and it imports no domain.",
    record:
      'spec turns-survive-restarts §3.4.1 (T17c: the reader moves to a space-side home as a pure move); flagged for the architect',
  },
  {
    path: 'core/record-producer/record-producer',
    reason:
      "recordProducer, the one list of record producers and the facts sink's record slot: every runtime that reports a computer record imports it, the turn port's facts sink fills the slot and its boot check reads the list, and it imports no domain, only types from packages/shared.",
    record:
      'spec computer-side-starts-alone §5.5 (C13: computer records on the facts sink); approved by the architect for the D3 secret-file record (DOR-5152)',
  },
  {
    // Must stay a leaf: @dorkos/shared and node:crypto only. A domain import here would let every
    // fenced outsider's words depend on that domain (ledger 261212-114311).
    path: 'core/untrusted-text/untrusted-fence',
    reason:
      "The one fence around words somebody else wrote (fenceUntrustedBlock, mintFenceNonce): rooms, mini apps, the session's context blocks and the wake store's watcher words are all fenced by it, and it imports no domain, only packages/shared and node:crypto.",
    record:
      'spec one-wake-and-watchers §6.3 (O7b: the wake store fences a watcher’s words once, at fire); approved by the architect (ledger 261212-114311)',
  },
  {
    path: 'session/turn-port/pause/hold-paused-turns',
    reason:
      "The computer's pause hold (holdPausedAgents, isSessionPaused), and the wait for an agent program beside it (waitForTurnSlot): the runtime seam wraps every runtime in it, Doe's Beat checks it and the space's pause service tells it of a pause, and it imports no domain, only its own folder, config/constants, lib/logger and packages/shared.",
    record:
      'spec computer-side-starts-alone §5.6 (C17: pause and holds behind the computer face); ledger 261224-042721, for the architect to read',
  },
];

/**
 * Composition roots: one file each, whose own imports make no edge because its job is to import
 * every domain. A domain importing a root still counts.
 */
export const COMPOSITION_ROOTS = [
  {
    path: 'core/self-description/dorkos-registry',
    reason: "Registers every domain's capabilities in the one registry.",
    record: 'ADR 261123-170830 (the registry is the one place a capability is defined)',
  },
];

const PORT_PATHS = new Set(PORTS.map((entry) => entry.path));
const ROOT_PATHS = new Set(COMPOSITION_ROOTS.map((entry) => entry.path));

/** Whether `services/core/<name>` is a folder, cached: it decides a two-segment `core/` path. */
const coreFolders = new Map();
const isCoreFolder = (name) => {
  if (!coreFolders.has(name))
    coreFolders.set(
      name,
      statSync(resolve(SERVICES, 'core', name), { throwIfNoEntry: false })?.isDirectory() ?? false
    );
  return coreFolders.get(name);
};

/**
 * The domain a path under `services/` is in.
 *
 * @param {string} path - An absolute path.
 * @returns {string | null} `null` for a path outside `services/`.
 */
export function domainOf(path) {
  const rel = inServices(path);
  if (rel === null) return null;
  const [first, second, ...rest] = rel.split('/');
  if (first !== 'core' || second === undefined) return first;
  // `core/x` is a file in core/ or core/x/index (inServices drops the `/index`).
  return rest.length > 0 || isCoreFolder(second) ? `core/${second}` : 'core';
}

/**
 * The pair one import makes, or `null` when it is no edge.
 *
 * @param {string} file - The importing file, absolute.
 * @param {string} specifier - The import's specifier, as written.
 * @returns {string | null} `from -> to`; `null` for a package, a path outside `services/`, the
 *   same domain, a test file, and a file not under `services/`.
 */
export function edgeOf(file, specifier) {
  const pair = crossingOf(file, specifier);
  if (pair === null || ROOT_PATHS.has(inServices(file))) return null;
  return PORT_PATHS.has(inServices(resolve(dirname(file), specifier))) ? null : pair;
}

/**
 * The pair an import crosses, before ports and composition roots are set aside.
 *
 * @param {string} file - The importing file, absolute.
 * @param {string} specifier - The import's specifier, as written.
 * @returns {string | null}
 */
function crossingOf(file, specifier) {
  if (!specifier.startsWith('.') || isTestPath(file)) return null;
  const from = domainOf(file);
  if (from === null) return null;
  const to = domainOf(resolve(dirname(file), specifier));
  return to === null || to === from ? null : `${from} -> ${to}`;
}

/**
 * The pair an import from a port makes into another domain, which a port may never make.
 *
 * @param {string} file - The importing file, absolute.
 * @param {string} specifier - The import's specifier, as written.
 * @returns {string | null} `null` when `file` is no port or the import stays in its domain.
 */
export function portLeak(file, specifier) {
  return PORT_PATHS.has(inServices(file)) ? crossingOf(file, specifier) : null;
}

/**
 * The baseline's pairs: `from -> to` to the number of statements that make it.
 *
 * @returns {Record<string, number>}
 */
export function readBaseline() {
  return JSON.parse(readFileSync(resolve(SERVER, BASELINE_FILE), 'utf8')).edges;
}

/** Read once, when the rule first runs, so a script can import this file to write the baseline. */
let baseline;

/** Whether an `import { … }` or `export { … } from` names only inline types. */
const onlyInlineTypes = (node) => {
  const specifiers = node?.specifiers ?? [];
  if (node?.type === 'ImportDeclaration')
    return (
      specifiers.length > 0 &&
      specifiers.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type')
    );
  if (node?.type === 'ExportNamedDeclaration')
    return specifiers.length > 0 && specifiers.every((s) => s.exportKind === 'type');
  return false;
};

export default {
  rules: {
    boundary: {
      meta: {
        type: 'problem',
        docs: {
          description: 'A services/ domain imports another only along a pair in the baseline.',
        },
        schema: [],
        messages: {
          portLeaf:
            "'{{specifier}}' makes {{pair}} from a port. A port is a leaf: every domain imports it, so it imports no domain (PORTS in eslint-rules/import-boundary.js).",
          pair: "'{{specifier}}' makes the import {{pair}}, which is not in eslint-rules/import-boundary.baseline.json. Imports from one services/ domain into another are deliberate: depend on an interface or port the other domain exports, or move a shared type to packages/shared (type-only imports are allowed). See .claude/rules/server-structure.md.",
        },
      },
      create(context) {
        const file = context.filename;
        if (isTestPath(file) || domainOf(file) === null) return {};
        const reach = (node, specifier) => {
          const leak = portLeak(file, specifier);
          if (leak)
            context.report({ node, messageId: 'portLeaf', data: { specifier, pair: leak } });
          const pair = edgeOf(file, specifier);
          baseline ??= readBaseline();
          if (pair && !Object.hasOwn(baseline, pair))
            context.report({ node, messageId: 'pair', data: { specifier, pair } });
        };
        return {
          ...importsOf((node, specifier, typeOnly) => {
            if (!typeOnly && !onlyInlineTypes(node.parent)) reach(node, specifier);
          }),
          // `declare module '../x.js' { … }` augments a module and so depends on it, as the wall counts.
          TSModuleDeclaration(node) {
            if (node.id?.type === 'Literal' && typeof node.id.value === 'string')
              reach(node.id, node.id.value);
          },
        };
      },
    },
  },
};
