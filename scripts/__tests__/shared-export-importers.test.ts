import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** The repo root, so the test reads the same files from any working directory. */
const ROOT = path.resolve(import.meta.dirname, '../..');

// A whole-repo scan, sized like its sibling gray-matter-import-boundary.test.ts.
vi.setConfig({ testTimeout: 15_000 });

/**
 * "Shared" means more than one side reads it (DOR-4931). Every subpath in the
 * `exports` map of `packages/shared/package.json` must earn its place twice:
 *
 * 1. Something outside `packages/shared` imports it. A key nobody imports is
 *    surface with no reader; drop the key, and the module stays internal if a
 *    sibling still uses it.
 * 2. Something other than the server imports it. A key only `apps/server`
 *    reads is server code living in the wrong package: move it under
 *    `apps/server/src` (its domain's folder, or `lib/` when two domains share
 *    it). A key that has to stay anyway is listed in {@link SERVER_ONLY_KEYS}
 *    with the reason.
 *
 * An importer is an import or export `from`, a dynamic `import()`, a
 * `require()`, or a `vi.mock`-family call, in tracked source outside
 * `packages/shared`, of `@dorkos/shared/<key>` or of the key's module by a
 * relative path (scripts run without a build, so they import
 * `packages/shared/src/<key>.ts` directly). A mention in a comment or a doc
 * is not one.
 */

/**
 * Keys no file imports by name, kept so TypeScript can name the types other exports
 * return: a declaration emitted for an inferred return type must reach them (TS2742).
 */
const TYPE_ONLY_KEYS: Record<string, string> = {
  'bounded-json':
    'Its JSON types appear in what the transport and doc-channel helpers return, so the client and e2e need it to name those types (TS2742).',
};

/** Server-only keys that stay in `@dorkos/shared`, each with the reason. */
const SERVER_ONLY_KEYS: Record<string, string> = {
  'message-words':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): a chat's sent messages (conversations) and the turn that carries a message (session) decide how its words are read by one rule. Both sides live in the server today.",
  'package-runtime-state':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the computer hashes a package's files and the space decides what a package may ship, by the same paths and refusals. Both sides live in the server today.",
  'account-projects':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the computer's account rules ask which project a folder is in, and the space hands in its project list. Both sides live in the server today.",
  'file-digest':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the computer's package hash and the space's installed-tree scan take one per-file digest. Both sides live in the server today.",
  'path-refusal':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the diff tools on the computer and the space's directory rules word a refused path the same way. Both sides live in the server today.",
  'tree-disclosures':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the space's reader answers with these types, and the computer's workspace clone gate shows them. Both sides live in the server today.",
  confirmation:
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the computer's workspace gate asks a person through the provider the space's marketplace tools implement. Both sides live in the server today.",
  'mcp-auth-evidence':
    'A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): a runtime reports which MCP servers failed in a turn, and the space probes them. Both sides live in the server today.',
  'merged-holds':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): a chat's rename merges its row on the computer and its holds in the space by the same rules. Both sides live in the server today.",
  'empty-stream-guard':
    "What counts as a turn that said nothing (DOR-3606): the runtimes' streams and the seam every turn passes ask one rule, so it lives outside both (C23b, DOR-5158). Only the server runs turns today.",
  'canvas-commands':
    'A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the space writes what a canvas command names and the computer checks its file first, by the same reading. Both sides live in the server today.',
  'early-file-checks':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the computer checks its own files before a tool call, and both the space's gate and the runtimes ask it. Both sides live in the server today.",
  'space-turn-port':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the computer's session and workspace code asks the space about a turn through it, and each boot fills it. Both sides live in the server today.",
  'community-administer':
    'Community wire, frozen until the Community Space opens (AGENTS.md, "Where the system is going", rule 4).',
  'community-private-wire':
    'Community wire, frozen until the Community Space opens (AGENTS.md, "Where the system is going", rule 4).',
  'running-chats':
    "Shared's own agent-runtime (read by the client) imports its SessionCapacity type.",
  'browser-schemas': "Shared's own browser-frame-wire (read by the client) imports its schemas.",
  'wire/link':
    "A contract, so it stays in shared for good: the link messages and the bytes both ends sign, which name a linked computer's role, pipe and dial path (spec space-computer-contract §4.2 and §4.7, DOR-5286). The home and the computer both live in the server today; the contract is what lets them run on two machines.",
  'wire/rekey':
    "A contract, so it stays in shared for good: a linked computer's re-key with its hub after the hub signed everyone out, and the bytes the computer signs with the key the hub pinned. The hub and the computer both live in the server today; the contract is what lets them run on two machines.",
  'space-computers':
    "The computer record's public shapes (spec space-computer-contract §8, DOR-5168): the views `/api/space-computers` answers with, which the app's sidebar grouped by computer reads (item 13), and the closed list of what a link code makes a computer. Only the server reads them until item 13 lands.",
  'room-session-copy':
    "A shared home between the space side and the computer side of the computer wall (T10a, DOR-5221): the room's place rule (rooms/repo) and a room turn's launch (session/turn-port) ask the same question of a chat's folder. Both sides live in the server today.",
  'session-activity':
    "A shared home between the space side and the computer side of the computer wall (T10a, DOR-5221): the computer side's projector derives a chat's activity, and a room turn's reply reads it the same way. Both sides live in the server today.",
  'wire/kit':
    "A contract, so it stays in shared for good: the home's kit.call to a linked agent computer and its answer (spec space-computer-contract §5.4, W13). The home and the computer both live in the server today; the contract is what lets them run on two machines.",
  'computer-kit':
    "A contract, so it stays in shared for good: the computer tools kit's caller facts and outcome (spec computer-side-starts-alone §5.9, C15), shared by the space side's adapter and the computer side's runner. Both live in the server today; the contract is what lets them part.",
  'bounded-json':
    'The wire schemas build their bounded JSON values from it (wire/kit, W13), so the server imports it by name too; the client and e2e still need it to name the types other exports return (see TYPE_ONLY_KEYS).',
  'turn-hand-over':
    "A contract, so it stays in shared for good: the turn port's hand-over answer (a receipt, a wait or a refusal) between the space side and the computer side (DOR-5214). Both live in the server today; the contract is what lets them part.",
  'turn-chat-box':
    "Part of the turn port's contract (spec turns-survive-restarts §3.8, DOR-5510): the chat box's launch details cross from the space side to the computer side inside a start, and turn-port's StartTurnInput names them. Both live in the server today; the contract is what lets them part.",
  'turn-answer':
    "Part of the turn port's contract (spec space-computer-contract §17.1 item 1, W9, DOR-5296): a person's answer crosses from the space side to the computer face inside `answer(runId, interactionId, response)`, as plain data. Both live in the server today; the contract is what lets them part.",
  'turn-command-intent':
    "Part of the turn port's contract (spec space-computer-contract §17.1 item 4, W9, DOR-5296): a /compact crosses from the space side to the computer side inside a start, and turn-port's StartTurnInput names it. Both live in the server today; the contract is what lets them part.",
  'turn-start-carries':
    "Part of the turn port's contract (spec turns-survive-restarts §4.7, T11b, DOR-5500): what a protected source's start carries beside its words, spread into turn-port's caller fields. Both sides live in the server today; the contract is what lets them part.",
  'computer-records':
    'A contract, so it stays in shared for good: what a computer reports beside its run facts, for the space side to write (spec computer-side-starts-alone §5.5, DOR-5484). A remote computer will send the same records over the wire; both ends live in the server today.',
  'chat-origin':
    "A shared home between the space side and the computer side of the computer wall (C13, DOR-5152): the started-by and touch row types the space-side stores write and the computer side's overlays read. Both sides live in the server today.",
  'hub-owned-actions':
    "A shared home between the space side and the computer side of the computer wall (W12, DOR-5291): what only the hub may do to an agent computer, which the agent computer refuses locally and the home's wire table refuses or cards over the wire. Both sides live in the server today; one list keeps them from disagreeing.",
  'tools-port':
    "A contract, so it stays in shared for good: the tools port's context, list entries, answers and refusals, between a runtime's turn and the space side's tools (spec computer-side-starts-alone §5.1, DOR-5484). An agent computer's tools.list and tools.call carry the same shapes (W12); both ends live in the server today.",
  'wire/records':
    "A contract, so it stays in shared for good: the records.put frames a computer sends its home, and the home's one answer (spec space-computer-contract §5.7, W14, DOR-5292). The home and the computer both live in the server today; the contract is what lets them run on two machines.",
  'wire/tools':
    'A contract, so it stays in shared for good: the fields tools.list and tools.call carry beyond their base shapes, and which agreed feature each needs (spec space-computer-contract §5.3, W12, DOR-5291). The home and the computer both live in the server today; the contract is what lets them run on two machines.',
  'wire/read-answers':
    "A contract, so it stays in shared for good: what a home takes from a computer's answer to each read, the allow list Security's R1 to R5 rule (spec space-computer-contract §6.2, DOR-5289). The home and the computer both live in the server today; the contract is what lets them run on two machines.",
  'entity-ref':
    'A pure reference parser, so it stays in shared for good: other workspaces import it from here (the work graph), and @dorkos/db stores the same spelling.',
  'room-export-schemas':
    "It teaches zod .openapi() through shared's internal zod-openapi, the one place that repair lives.",
  'directory-grants':
    'It defaults the home folder to os.homedir(), which the server bans outside its listed carve-outs (.claude/rules/dork-home.md).',
  'runtime-connect-schemas':
    "Shared's own runtime-connect (read by the client) re-exports its types, and it teaches zod .openapi() through shared's internal zod-openapi.",
  'chat-client-id':
    'A shared home between the space side and the computer side of the computer wall (step 6, DOR-5303/DOR-5403); both sides live in the server today.',
  'room-attachment-paths':
    'A shared home between the space side and the computer side of the computer wall (step 6, DOR-5303/DOR-5403); both sides live in the server today.',
  'connections-lease':
    'A shared home between the space side and the computer side of the computer wall (step 6, DOR-5303/DOR-5403); both sides live in the server today.',
  'computer-asks':
    'The asks port between the space side and the computer side (C14, DOR-5459); both sides live in the server today.',
  'turn-rules':
    "A contract, so it stays in shared for good: the rules object a turn runs under, which the space side builds and a computer's runtimes read (spec computer-side-starts-alone §5.2, C16, DOR-5152). Both sides live in the server today; W10 carries it to an agent computer.",
  'agent-facts':
    'The agent facts port between the space side and the computer side (C18, DOR-5462); both sides live in the server today.',
  'approval-text':
    'The asks port between the space side and the computer side (C14, DOR-5459); both sides live in the server today.',
  'secret-text':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the audit log's redaction and a turn's context record sweep free text for credentials with the same rules. Both sides live in the server today.",
  'setup-card-text':
    "The asks port between the space side and the computer side (C14, DOR-5459): the computer builds a setup card's text and the space sweeps it by the same rules. Both sides live in the server today.",
  'mcp-limits':
    "A shared home between the space side and the computer side of the computer wall (C23b, DOR-5158): the space side's MCP routes and a runtime's connector listener bound a request the same way. Both sides live in the server today.",
  'consent-entries':
    'The asks port between the space side and the computer side (C14, DOR-5459); both sides live in the server today.',
  'folder-allows-card':
    'The asks port between the space side and the computer side (C14, DOR-5459); both sides live in the server today.',
  'turn-launch-facts':
    "The computer face's launch reads between the space side and the computer side (spec turns-survive-restarts §3.4.1, T17c, DOR-5233); both sides live in the server today.",
  'agent-execution-defaults':
    'Space data a computer face reads beside its launch facts (spec turns-survive-restarts §3.4.1, T17c, DOR-5233); both sides live in the server today.',
  'run-later-places':
    "One list two server folders share: the web approvals' folders (core/session-relay) and the rule for where a chat may start (session/launch), which may not import each other. Both live in the server today.",
  'verify-chat-agent':
    "A check both the space side and the computer side run on a chat's claimed agent (spec turns-survive-restarts §3.4.1, T17c, DOR-5233); both sides live in the server today.",
};

/**
 * Every `@dorkos/shared/<key>` a source file imports, mocks or requires.
 *
 * @param source - The file's text.
 */
export function importedSharedKeys(source: string): string[] {
  const pattern =
    /(?:\bfrom\s*|\bimport\s+|\b(?:import|require|mock|doMock|unmock|importActual|importMock|resolve)\s*\(\s*)(['"`])(?:@dorkos\/shared\/|(?:\.\.?\/)+(?:[\w.-]+\/)*packages\/shared\/src\/)([A-Za-z0-9_./-]+?)(?:\/index)?(?:\.[jt]s)?\1/g;
  return [...source.matchAll(pattern)].flatMap((match) => (match[2] ? [match[2]] : []));
}

/** The export keys, without their leading `./`. */
function exportKeys(): string[] {
  const manifest = JSON.parse(
    readFileSync(path.join(ROOT, 'packages/shared/package.json'), 'utf8')
  ) as {
    exports: Record<string, unknown>;
  };
  return Object.keys(manifest.exports).map((key) => key.replace(/^\.\//, ''));
}

/** Each key to the tracked source files outside `packages/shared` that import it. */
function importersByKey(keys: readonly string[]): Map<string, string[]> {
  const files = execFileSync(
    'git',
    ['ls-files', '--', '*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs', '*.mts', '*.cts'],
    // The repo lists well over 1 MB of paths, the default buffer.
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
    .trim()
    .split('\n')
    .filter(
      (file) =>
        file.length > 0 && !file.startsWith('packages/shared/') && existsSync(path.join(ROOT, file))
    );
  const importers = new Map(keys.map((key) => [key, [] as string[]]));
  for (const file of files) {
    for (const key of importedSharedKeys(readFileSync(path.join(ROOT, file), 'utf8')))
      importers.get(key)?.push(file);
  }
  return importers;
}

/**
 * The broken rules, as readable lines.
 *
 * @param importers - Each key to the files outside the package that import it.
 * @param serverOnly - The keys allowed to have only server importers.
 */
export function exportFindings(
  importers: ReadonlyMap<string, readonly string[]>,
  serverOnly: Readonly<Record<string, string>>,
  typeOnly: Readonly<Record<string, string>> = {}
): string[] {
  const findings: string[] = [];
  for (const [key, files] of importers) {
    const outsideServer = files.filter((file) => !file.startsWith('apps/server/'));
    if (files.length === 0 && key in typeOnly) continue;
    if (files.length === 0) findings.push(`${key}: no importer outside packages/shared`);
    else if (outsideServer.length === 0 && !(key in serverOnly))
      findings.push(`${key}: only apps/server imports it`);
    else if (outsideServer.length > 0 && key in serverOnly)
      findings.push(`${key}: listed as server-only, but ${outsideServer[0]} imports it`);
  }
  for (const key of Object.keys(serverOnly))
    if (!importers.has(key)) findings.push(`${key}: listed as server-only, but no such export`);
  for (const key of Object.keys(typeOnly))
    if (!importers.has(key)) findings.push(`${key}: listed as type-only, but no such export`);
  return findings;
}

describe('@dorkos/shared export keys (DOR-4931)', () => {
  it('every key has an importer outside the package, and one besides the server', () => {
    const keys = exportKeys();
    expect(keys.length).toBeGreaterThan(100);
    expect(exportFindings(importersByKey(keys), SERVER_ONLY_KEYS, TYPE_ONLY_KEYS)).toEqual([]);
  });

  it('recognises each import spelling and ignores prose', () => {
    expect(importedSharedKeys("import { a } from '@dorkos/shared/schemas';")).toEqual(['schemas']);
    expect(importedSharedKeys('import type { A } from "@dorkos/shared/types";')).toEqual(['types']);
    expect(importedSharedKeys("export * from '@dorkos/shared/permissions';")).toEqual([
      'permissions',
    ]);
    expect(importedSharedKeys("await import('@dorkos/shared/space-page');")).toEqual([
      'space-page',
    ]);
    // Split so check:own-mocks does not read this line as a mock of our own module.
    const viDot = ['vi', ''].join('.');
    expect(importedSharedKeys(`${viDot}mock('@dorkos/shared/logger', () => ({}));`)).toEqual([
      'logger',
    ]);
    expect(importedSharedKeys(`await ${viDot}importActual('@dorkos/shared/cron');`)).toEqual([
      'cron',
    ]);
    expect(importedSharedKeys("import '@dorkos/shared/zod-setup.js';")).toEqual(['zod-setup']);
    expect(importedSharedKeys("import x from '@dorkos/shared/prompts/kinds';")).toEqual([
      'prompts/kinds',
    ]);
    expect(
      importedSharedKeys("import { x } from '../../packages/shared/src/provenance.js';")
    ).toEqual(['provenance']);
    expect(
      importedSharedKeys("import { y } from '../packages/shared/src/space-page/index.ts';")
    ).toEqual(['space-page']);
    expect(importedSharedKeys(' * reached as (`@dorkos/shared/doc-title`) in prose')).toEqual([]);
  });

  it('fails a key with no importer, a server-only key and a stale allowance', () => {
    const importers = new Map<string, string[]>([
      ['unread', []],
      ['server-only', ['apps/server/src/a.ts']],
      ['both', ['apps/server/src/a.ts', 'apps/client/src/b.ts']],
      ['allowed', ['apps/server/src/a.ts']],
      ['stale', ['apps/server/src/a.ts', 'packages/cli/src/c.ts']],
    ]);
    expect(exportFindings(importers, { allowed: 'why', stale: 'why', gone: 'why' })).toEqual([
      'unread: no importer outside packages/shared',
      'server-only: only apps/server imports it',
      'stale: listed as server-only, but packages/cli/src/c.ts imports it',
      'gone: listed as server-only, but no such export',
    ]);
  });
});
