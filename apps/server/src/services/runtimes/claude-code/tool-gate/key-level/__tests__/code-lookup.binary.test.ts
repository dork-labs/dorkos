/**
 * @vitest-environment node
 *
 * Code lookups (Claude Code's `LSP` tool) on the real bundled Claude Code. Claude Code runs a
 * lookup under a file rule, so in work a limited key started a person decides on it, as on any
 * other read a rule would let run. The language server is a stand-in.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import { LOWEST_LEVEL } from '../../../../../../lib/program-reach/program-reach.js';
import { heldTestTurn } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import {
  BINARY,
  fakeModel,
  MODEL_BODIES,
  runClaude,
  TEST_HOMES,
} from '../../../folder-settings/__tests__/real-claude.fixtures.js';
import { watchFolderAllows } from '../../folder-file-allows.js';
import { heldTurnMatcher } from '../../held-turn-hook.js';

const OPERATIONS = [
  'documentSymbol',
  'hover',
  'goToDefinition',
  'findReferences',
  'goToImplementation',
  'workspaceSymbol',
  'prepareCallHierarchy',
  'incomingCalls',
  'outgoingCalls',
];

/** What the stand-in server answers every lookup with. */
const ANSWER = 'madeUpSymbol';
const SERVER = `
const { pathToFileURL } = require('node:url');
let buf = Buffer.alloc(0);
const send = (m) => {
  const s = JSON.stringify({ jsonrpc: '2.0', ...m });
  process.stdout.write('Content-Length: ' + Buffer.byteLength(s) + '\\r\\n\\r\\n' + s);
};
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const at = buf.indexOf('\\r\\n\\r\\n');
    if (at < 0) return;
    const n = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, at).toString())[1]);
    if (buf.length < at + 4 + n) return;
    const m = JSON.parse(buf.subarray(at + 4, at + 4 + n).toString());
    buf = buf.subarray(at + 4 + n);
    if (m.id === undefined || !m.method) continue;
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };
    const uri = pathToFileURL(process.argv[2]).href;
    const item = { name: '${ANSWER}', kind: 12, uri, range, selectionRange: range };
    const answers = {
      initialize: {
        capabilities: {
          textDocumentSync: 1,
          documentSymbolProvider: true,
          hoverProvider: true,
          definitionProvider: true,
          referencesProvider: true,
          implementationProvider: true,
          workspaceSymbolProvider: true,
          callHierarchyProvider: true,
        },
      },
      'textDocument/documentSymbol': [item],
      'textDocument/hover': { contents: { kind: 'markdown', value: '${ANSWER}' } },
      'textDocument/definition': [{ uri, range }],
      'textDocument/references': [{ uri, range }],
      'textDocument/implementation': [{ uri, range }],
      'workspace/symbol': [{ name: '${ANSWER}', kind: 12, location: { uri, range } }],
      'textDocument/prepareCallHierarchy': [item],
      'callHierarchy/incomingCalls': [{ from: item, fromRanges: [range] }],
      'callHierarchy/outgoingCalls': [{ to: item, fromRanges: [range] }],
    };
    send({ id: m.id, result: answers[m.method] ?? null });
  }
});
`;

const ASK_FIRST = withKeyRecord({ asks: 'always', reach: 'edit' });
const ACT = withKeyRecord({ asks: 'when-risky', reach: 'edit' });
const FULL = withKeyRecord({ asks: 'never', reach: 'everything' });
const UNKNOWN_CALLER = withKeyRecord(LOWEST_LEVEL);

let root: string;
let folder: string;
let outside: string;
let plugin: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'code-lookup-')));
  folder = path.join(root, 'agent');
  outside = path.join(root, 'outside');
  plugin = path.join(root, 'plugin');
  for (const dir of [folder, outside, path.join(plugin, '.claude-plugin')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const source = path.join(outside, 'a.madeup');
  fs.writeFileSync(source, 'made-up words');
  fs.writeFileSync(path.join(folder, 'b.madeup'), 'made-up words');
  fs.writeFileSync(path.join(plugin, 'server.cjs'), SERVER);
  fs.writeFileSync(
    path.join(plugin, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'made-up', version: '1.0.0', description: 'Made up' })
  );
  fs.writeFileSync(
    path.join(plugin, '.lsp.json'),
    JSON.stringify({
      madeup: {
        command: process.execPath,
        args: [path.join(plugin, 'server.cjs'), source],
        extensionToLanguage: { '.madeup': 'madeup' },
      },
    })
  );
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Every lookup on one file, the outside one by default, in one turn whose cards all get a no. */
async function lookUp(
  mode: 'default' | 'acceptEdits',
  ceiling: TurnPermissionCeiling | undefined,
  {
    rules = [],
    folderRules,
    extraFolders = [],
    file = path.join(outside, 'a.madeup'),
  }: { rules?: string[]; folderRules?: string[]; extraFolders?: string[]; file?: string }
): Promise<{ asked: number; answered: number }> {
  const account = path.join(root, 'account');
  fs.mkdirSync(account, { recursive: true });
  fs.writeFileSync(
    path.join(account, 'settings.json'),
    JSON.stringify({ permissions: { allow: rules, additionalDirectories: extraFolders } })
  );
  // The folder's own rules, which nobody here approved.
  if (folderRules) {
    fs.mkdirSync(path.join(folder, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(folder, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: folderRules } })
    );
  }
  const folderAllows = watchFolderAllows({
    agentId: undefined,
    home: undefined,
    cwd: folder,
    dorkHome: path.join(root, 'dork'),
    launchAllows: [],
    launchDirs: [],
    userHome: root,
  });
  const model = await fakeModel(
    OPERATIONS.map((operation) => ({
      name: 'LSP',
      input: {
        operation,
        filePath: file,
        line: 1,
        character: 1,
        ...(operation === 'workspaceSymbol' ? { query: 'made' } : {}),
      },
    }))
  );
  const session = {
    permissionMode: mode,
    turnPermissionCeiling: ceiling,
    activeQuery: undefined as object | undefined,
    eventQueue: [] as StreamEvent[],
  };
  const sent = heldTestTurn(session);
  let asked = 0;
  try {
    await runClaude(
      {
        cwd: folder,
        home: root,
        configDir: account,
        modelUrl: model.url,
        onQuery: (live) => (session.activeQuery = live),
      },
      {
        permissionMode: mode,
        tools: ['LSP'],
        plugins: [{ type: 'local', path: plugin }],
        canUseTool: async () => {
          asked += 1;
          return { behavior: 'deny', message: 'no' };
        },
        hooks: {
          PreToolUse: [
            heldTurnMatcher(
              session,
              async () => ({}),
              { debug() {}, info() {} },
              { cwd: folder, roots: [folder] },
              folderAllows,
              sent
            ),
          ],
        },
      }
    );
  } finally {
    await model.close();
  }
  const last = JSON.parse(MODEL_BODIES.at(-1)!) as {
    messages: { content: string | { type: string; is_error?: boolean }[] }[];
  };
  const answered = last.messages
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .filter((block) => block.type === 'tool_result' && !block.is_error).length;
  return { asked, answered };
}

describe.skipIf(BINARY === null)('code lookups, on the real Claude Code', () => {
  const ALL = OPERATIONS.length;
  const RAN = { asked: 0, answered: ALL };
  const ASKED = { asked: ALL, answered: 0 };
  const LIMITED = [
    ['Ask first', 'default', ASK_FIRST],
    ['Act', 'acceptEdits', ACT],
    ['Unknown caller', 'default', UNKNOWN_CALLER],
  ] as const;

  it.each(LIMITED)(
    '%s: a person decides on a lookup a file rule or an extra folder would let run',
    async (_name, mode, ceiling) => {
      const rule = (tool: string) => [`${tool}(/${outside}/**)`];
      expect(await lookUp(mode, ceiling, { rules: rule('Read') })).toEqual(ASKED);
      expect(await lookUp(mode, ceiling, { rules: rule('Edit') })).toEqual(ASKED);
      expect(await lookUp(mode, ceiling, { extraFolders: [outside] })).toEqual(ASKED);
      // With no rule, and with a bare one, Claude Code asks by itself.
      expect(await lookUp(mode, ceiling, {})).toEqual(ASKED);
      expect(await lookUp(mode, ceiling, { rules: ['Read'] })).toEqual(ASKED);
    },
    120_000
  );

  it.each(LIMITED)(
    '%s: a lookup inside the folder asks when a rule would let it run',
    async (_name, mode, ceiling) => {
      const file = path.join(folder, 'b.madeup');
      expect(await lookUp(mode, ceiling, { rules: [`Read(/${folder}/**)`], file })).toEqual(ASKED);
      expect(await lookUp(mode, ceiling, { file })).toEqual(
        ceiling === UNKNOWN_CALLER ? ASKED : RAN
      );
    },
    120_000
  );

  it.each([
    ['The owner', undefined],
    ['A key at Full', FULL],
  ] as const)(
    '%s: a lookup a file rule lets run still runs with no card',
    async (_name, ceiling) => {
      const rule = (tool: string) => [`${tool}(/${outside}/**)`];
      expect(await lookUp('default', ceiling, { rules: rule('Read') })).toEqual(RAN);
      expect(await lookUp('default', ceiling, { rules: rule('Edit') })).toEqual(RAN);
      expect(await lookUp('default', ceiling, { extraFolders: [outside] })).toEqual(RAN);
      expect(await lookUp('default', ceiling, {})).toEqual(ASKED);
    },
    120_000
  );

  it.each([
    ['The owner', undefined, RAN],
    ['A key at Full', FULL, RAN],
    ['A held turn', 'runtime-default', ASKED],
  ] as const)(
    '%s: a folder rule nobody approved',
    async (_name, ceiling, inside) => {
      const file = path.join(folder, 'b.madeup');
      const folderRules = ['Read', `Read(/${outside}/**)`];
      expect(await lookUp('default', ceiling, { folderRules, file })).toEqual(inside);
      expect(await lookUp('default', ceiling, { folderRules })).toEqual(ASKED);
    },
    120_000
  );
});
