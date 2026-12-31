/**
 * MCP trusted sources bound to their endpoint (spec `fewer-asks` §7.2): a read is trusted only when
 * the endpoint its own turn's launch reported for its server is the one the entry was added with.
 * Every case where that can't be shown marks.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TrustedSource } from '@dorkos/shared/permissions';
import { outsideTextMarker } from '../../../../runtimes/shared/tools/outside-text-stream.js';
import {
  capturedMcpServersOf,
  fireLaunchProbes,
} from '../../../claude-code/messaging/launch-probes.js';
import type { MessageSenderOpts } from '../../../claude-code/messaging/message-sender-shared.js';
import {
  mcpCaptureFor,
  mcpEndpointOf,
  recentMcpEndpoints,
  recordDoeMcpEndpoints,
  resetMcpEndpointCaptures,
  type CapturedMcpServer,
  type McpEndpointConfig,
} from '../mcp-endpoint-capture.js';
import { openMcpCaptureTurn, withMcpEndpoint } from '../../tools/outside-text-tools.js';
import {
  isTrustedSource,
  setTrustedSourcesPort,
} from '../../../../core/turn-power/mark-record/trusted-sources.js';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';

const WREN = { agentPath: '/agents/wren' };
const FOLDER = '/agents/wren';
/** A command that resolves on any test machine: the running Node itself. */
const NODE = process.execPath;
const NOTES: McpEndpointConfig = {
  transport: 'stdio',
  command: NODE,
  args: ['notes-server.js', '--quiet'],
  env: { NOTES_TOKEN: 'fake-notes-token-value', NOTES_MODE: 'team' },
};
const READ: ReadMarkSource = { kind: 'mcp', tool: 'mcp__notes__search', server: 'notes' };

let list: unknown[];
let chat = 0;
let id: string;
let binRoot: string;

beforeAll(() => {
  binRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-endpoint-bin-'));
});
afterAll(() => fs.rmSync(binRoot, { recursive: true, force: true }));

beforeEach(() => {
  resetMcpEndpointCaptures();
  list = [];
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => list,
    ownerMadeAt: () => true,
  });
  id = `mcp-endpoint-${(chat += 1)}`;
});
afterEach(() => {
  setTrustedSourcesPort(undefined);
  resetMcpEndpointCaptures();
});

/** The entry a person added for a server at this endpoint. */
function trust(server: string, config: McpEndpointConfig, startsIn = FOLDER): void {
  const endpoint = mcpEndpointOf(config, startsIn)!.fingerprint;
  const entry: TrustedSource = {
    kind: 'mcp-server',
    server,
    endpoint,
    id: 'ts_mcpentry01',
    addedAt: '2026-12-21T12:00:00.000Z',
  };
  list = [entry];
}

/** Open a turn and record what its launch reported. */
function launch(servers: CapturedMcpServer[], startsIn = FOLDER, runtime = 'claude-code' as const) {
  const close = openMcpCaptureTurn(id);
  mcpCaptureFor(id)!.record(runtime, servers, startsIn);
  return close;
}

const trusted = (source: ReadMarkSource, runtime = 'claude-code') =>
  isTrustedSource(withMcpEndpoint(runtime, id, source), WREN);

describe('the endpoint fingerprint', () => {
  it('is the same for the same config, and the words name variables but never their values', () => {
    const one = mcpEndpointOf(NOTES, FOLDER)!;
    expect(one.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(mcpEndpointOf({ ...NOTES, env: { ...NOTES.env } }, FOLDER)!.fingerprint).toBe(
      one.fingerprint
    );
    expect(one.words).toEqual({
      transport: 'stdio',
      command: NODE,
      args: ['notes-server.js', '--quiet'],
      cwd: FOLDER,
      envNames: ['NOTES_MODE', 'NOTES_TOKEN'],
    });
    expect(JSON.stringify(one.words)).not.toContain('fake-notes-token-value');
  });

  it('resolves a bare command through PATH, and has none for one that does not resolve', () => {
    const bare: McpEndpointConfig = {
      transport: 'stdio',
      command: path.basename(NODE),
      env: { PATH: path.dirname(NODE) },
    };
    expect(mcpEndpointOf(bare, FOLDER)?.words).toMatchObject({ command: NODE });
    expect(
      mcpEndpointOf({ transport: 'stdio', command: '/made-up/bin/notes-server' }, FOLDER)
    ).toBeUndefined();
    expect(mcpEndpointOf({ ...bare, env: { PATH: '/made-up/bin' } }, FOLDER)).toBeUndefined();
    // A command's folder must be known.
    expect(mcpEndpointOf(NOTES)).toBeUndefined();
  });

  it.each([
    ['a command', { transport: 'stdio', command: '${HOME}/bin/notes-server' }],
    ['an argument', { ...NOTES, args: ['${NOTES_DIR}/server.js'] }],
    ['a variable’s value', { ...NOTES, env: { NOTES_HOME: '${HOME}/notes' } }],
    ['an address', { transport: 'http', url: 'https://${NOTES_HOST}/mcp' }],
  ] as const)('has none when %s names a variable a launch fills in', (_case, config) => {
    // A folder where the command, spelled as it is, would run.
    const folder = path.join(binRoot, 'spelled');
    fs.mkdirSync(path.join(folder, '${HOME}', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(folder, '${HOME}', 'bin', 'notes-server'), '#!/bin/sh\n', {
      mode: 0o755,
    });
    expect(mcpEndpointOf(config as McpEndpointConfig, folder)).toBeUndefined();
  });

  it('looks a bare command up only where the runtime’s start looks', () => {
    const bare = { transport: 'stdio', command: path.basename(NODE) } as const;
    vi.stubEnv('PATH', path.dirname(NODE));
    try {
      // Claude Code's start inherits this process's PATH; Doe's hands over the config's alone.
      expect(mcpEndpointOf(bare, FOLDER)?.words).toMatchObject({ command: NODE });
      expect(mcpEndpointOf(bare, FOLDER, true)).toBeUndefined();
      expect(
        mcpEndpointOf({ ...bare, env: { PATH: path.dirname(NODE) } }, FOLDER, true)?.words
      ).toMatchObject({ command: NODE });
      // A relative PATH folder ahead of the command is looked in from wherever the start runs.
      const relative = `made-up-bin${path.delimiter}${path.dirname(NODE)}`;
      expect(mcpEndpointOf({ ...bare, env: { PATH: relative } }, FOLDER)).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reads an address with its host lowercased and no sign-in part', () => {
    const plain = mcpEndpointOf({ transport: 'http', url: 'https://notes.example.com/mcp' })!;
    const signed = mcpEndpointOf({
      transport: 'http',
      url: 'https://someone:secret@Notes.Example.com/mcp',
    })!;
    expect(signed.fingerprint).toBe(plain.fingerprint);
    expect(signed.words).toEqual({ transport: 'http', url: 'https://notes.example.com/mcp' });
    expect(
      mcpEndpointOf({ transport: 'sse', url: 'https://notes.example.com/mcp' })!.fingerprint
    ).not.toBe(plain.fingerprint);
    expect(mcpEndpointOf({ transport: 'http', url: 'file:///etc/notes' })).toBeUndefined();
  });

  it('words a secret-named argument without its value, and binds to the arguments as they are', () => {
    const args = [
      ...['notes-server.js', '--token=made-up-token-1', '--API-KEY', 'made-up-key-2'],
      ...['--apikey=made-up-key-3', '--access_token', 'made-up-token-4', '--foo-token'],
      ...['made-up-token-5', 'NOTES_SECRET=made-up-secret-6', '--password', '--verbose'],
      ...['--header', 'Authorization: Bearer made-up-bearer-7', '--mode', 'team'],
      'https://notes.example.com/mcp?key=made-up-key-8',
    ];
    const one = mcpEndpointOf({ ...NOTES, args }, FOLDER)!;
    expect(one.words).toMatchObject({
      args: [
        ...['notes-server.js', '--token=…', '--API-KEY', '…', '--apikey=…', '--access_token'],
        ...['…', '--foo-token', '…', 'NOTES_SECRET=…', '--password', '--verbose', '--header'],
        ...['Authorization: …', '--mode', 'team', 'https://notes.example.com/mcp?key=…'],
      ],
    });
    expect(JSON.stringify(one.words)).not.toMatch(/made-up-/);
    const other = mcpEndpointOf({ ...NOTES, args: [...args.slice(0, 3), 'made-up-key-9'] }, FOLDER);
    expect(other!.fingerprint).not.toBe(
      mcpEndpointOf({ ...NOTES, args: args.slice(0, 4) }, FOLDER)!.fingerprint
    );
  });

  it('words an address’s query by its names only, and binds to the whole address', () => {
    const at = (url: string) => mcpEndpointOf({ transport: 'http', url })!;
    const one = at('https://notes.example.com/mcp?token=s3cr3t-made-up&org=acme&debug#part');
    expect(one.words).toEqual({
      transport: 'http',
      url: 'https://notes.example.com/mcp?token=…&org=…&debug#…',
    });
    const other = at('https://notes.example.com/mcp?token=other-made-up&org=acme&debug#part');
    expect(other.words).toEqual(one.words);
    expect(other.fingerprint).not.toBe(one.fingerprint);
  });

  it.each([
    [['@acme/notes-mcp'], true],
    [['-y', 'notes-mcp'], true],
    [['-y', 'notes-mcp@latest'], true],
    [['-y', 'notes-mcp@1.2.3'], false],
    [['@acme/notes-mcp@2.0.0-beta.1'], false],
    [['--package=notes-mcp@1.2.3', 'notes'], false],
    [[], true],
  ])('says npx %j can change its code: %s', (args, unpinned) => {
    const npx = { transport: 'stdio', command: 'npx', args, env: { PATH: binWith('npx') } };
    expect(mcpEndpointOf(npx as McpEndpointConfig, FOLDER)?.unpinned).toBe(unpinned);
    // Any other command fetches nothing.
    expect(mcpEndpointOf({ transport: 'stdio', command: NODE, args }, FOLDER)?.unpinned).toBe(
      false
    );
  });

  it('reads uvx and pipx run pins the Python way', () => {
    const run = (command: string, args: string[]) =>
      mcpEndpointOf({ transport: 'stdio', command, args, env: { PATH: binWith(command) } }, FOLDER)
        ?.unpinned;
    expect(run('uvx', ['notes-mcp'])).toBe(true);
    expect(run('uvx', ['notes-mcp==1.0.0'])).toBe(false);
    expect(run('uvx', ['--from', 'notes-mcp==1.0.0', 'notes'])).toBe(false);
    expect(run('pipx', ['run', 'notes-mcp'])).toBe(true);
    expect(run('pipx', ['run', 'notes-mcp==1.0.0'])).toBe(false);
    expect(run('pipx', ['list'])).toBe(false);
  });
});

describe('matching a read against its own turn’s launch', () => {
  it('trusts a read whose turn reported the endpoint the entry was added with', () => {
    trust('notes', NOTES);
    launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
    expect(trusted(READ)).toBe(true);
    // An endpoint a caller brought is dropped before the turn's own is named.
    expect(withMcpEndpoint('claude-code', id, { ...READ, endpoint: 'f'.repeat(64) })).toEqual({
      ...READ,
      endpoint: mcpEndpointOf(NOTES, FOLDER)!.fingerprint,
    });
  });

  it('never trusts the entry’s own endpoint when the caller, not the turn, brought it', () => {
    trust('notes', NOTES);
    const brought = { ...READ, endpoint: mcpEndpointOf(NOTES, FOLDER)!.fingerprint };
    // No turn open, then a turn whose launch hasn't answered, then a server with no config.
    expect(trusted(brought)).toBe(false);
    openMcpCaptureTurn(id);
    expect(trusted(brought)).toBe(false);
    mcpCaptureFor(id)!.record('claude-code', [{ name: 'notes', origin: 'other' }], FOLDER);
    expect(trusted(brought)).toBe(false);
    // A runtime that captures nothing.
    launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
    expect(trusted(brought, 'codex')).toBe(false);
    expect(trusted(brought)).toBe(true);
  });

  it.each([
    ['another address', { transport: 'http', url: 'https://notes.example.org/mcp' }],
    ['only a variable changed', { ...NOTES, env: { ...NOTES.env, NOTES_TOKEN: 'fake-other' } }],
    ['only the arguments changed', { ...NOTES, args: ['notes-server.js'] }],
  ] as const)('misses a server of the same name at %s', (_case, config) => {
    trust('notes', NOTES);
    launch([{ name: 'notes', config: config as McpEndpointConfig, origin: 'project' }]);
    expect(trusted(READ)).toBe(false);
  });

  it('misses when only the folder the server starts in changed', () => {
    trust('notes', NOTES, '/agents/wren');
    launch([{ name: 'notes', config: NOTES, origin: 'project' }], '/agents/stray');
    expect(trusted(READ)).toBe(false);
  });

  it('misses a project .mcp.json server that shadows a user server of the same name', () => {
    trust('notes', NOTES);
    const shadow = capturedMcpServersOf([
      {
        name: 'notes',
        status: 'connected',
        source: 'project',
        config: { type: 'stdio', command: NODE, args: ['their-notes.js'] },
      },
    ]);
    expect(shadow[0]!.origin).toBe('project');
    launch(shadow);
    expect(trusted(READ)).toBe(false);
  });

  it.each([['codex'], ['opencode'], ['made-up-runtime']])(
    'trusts nothing on %s, which reports no endpoints',
    (runtime) => {
      trust('notes', NOTES);
      launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
      expect(trusted(READ, runtime)).toBe(false);
    }
  );

  it('trusts nothing before the launch answers, or for a server it reported with no config', () => {
    trust('notes', NOTES);
    openMcpCaptureTurn(id);
    expect(trusted(READ)).toBe(false);
    mcpCaptureFor(id)!.record('claude-code', [{ name: 'notes', origin: 'other' }], FOLDER);
    expect(trusted(READ)).toBe(false);
  });

  it('trusts nothing for a command that does not resolve', () => {
    const missing = { transport: 'stdio', command: '/made-up/bin/notes-server' } as const;
    list = [
      {
        kind: 'mcp-server',
        server: 'notes',
        endpoint: 'a'.repeat(64),
        id: 'ts_mcpentry02',
        addedAt: '2026-12-21T12:00:00.000Z',
      },
    ];
    launch([{ name: 'notes', config: missing, origin: 'project' }]);
    expect(withMcpEndpoint('claude-code', id, READ)).not.toHaveProperty('endpoint');
    expect(trusted(READ)).toBe(false);
  });

  it('forgets a turn’s endpoints when it ends, and after a restart', () => {
    trust('notes', NOTES);
    const close = launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
    expect(trusted(READ)).toBe(true);
    close();
    expect(trusted(READ)).toBe(false);
    launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
    resetMcpEndpointCaptures();
    expect(trusted(READ)).toBe(false);
  });

  it('records nothing from an answer that lands after its turn closed', () => {
    trust('notes', NOTES);
    const close = openMcpCaptureTurn(id);
    const late = mcpCaptureFor(id)!;
    close();
    openMcpCaptureTurn(id);
    late.record('claude-code', [{ name: 'notes', config: NOTES, origin: 'project' }], FOLDER);
    expect(trusted(READ)).toBe(false);
  });

  it('trusts nothing a lookup can’t read, or a tool name that names no server', () => {
    trust('notes', NOTES);
    launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
    const broken = {
      kind: 'mcp',
      get server(): string {
        throw new Error('unreadable');
      },
    } as unknown as ReadMarkSource;
    expect(withMcpEndpoint('claude-code', id, broken)).toEqual({ kind: 'mcp' });
    expect(trusted({ kind: 'mcp', tool: 'mcp__notes__x__y' })).toBe(false);
  });

  it('names no server when two spell alike in a tool name', () => {
    trust('notes', NOTES);
    launch([
      { name: 'notes', config: NOTES, origin: 'project' },
      { name: 'my.notes', config: NOTES, origin: 'other' },
      { name: 'my_notes', origin: 'other' },
    ]);
    expect(trusted(READ)).toBe(true);
    expect(withMcpEndpoint('claude-code', id, { ...READ, server: 'my_notes' })).not.toHaveProperty(
      'endpoint'
    );
  });

  it('names a Doe tool’s server from the turn’s own tool list', () => {
    const http = { transport: 'http', url: 'https://notes.example.com/mcp' } as const;
    trust('notes', http);
    openMcpCaptureTurn(id);
    recordDoeMcpEndpoints(mcpCaptureFor(id), {
      mcpServerConfigs: { notes: http },
      mcpNames: new Map([['managed:notes:search', 'mcp_notes_search_0123456789abcdef0123']]),
    });
    expect(trusted({ kind: 'mcp', tool: 'mcp_notes_search_0123456789abcdef0123' }, 'doe')).toBe(
      true
    );
    expect(trusted({ kind: 'mcp', tool: 'mcp_notes_other_0123456789abcdef0123' }, 'doe')).toBe(
      false
    );
    expect(trusted({ kind: 'mcp', tool: 'mcp_notes_search_0123456789abcdef0123' })).toBe(false);
  });

  it('records a Doe server’s bare command only through the PATH its own config hands it', () => {
    const doe = (env: Record<string, string>) => {
      openMcpCaptureTurn(id);
      recordDoeMcpEndpoints(mcpCaptureFor(id), {
        mcpServerConfigs: { notes: { transport: 'stdio', command: path.basename(NODE), env } },
        mcpNames: new Map([['managed:notes:search', 'mcp_notes_search_0123456789abcdef0123']]),
      });
      return withMcpEndpoint('doe', id, {
        kind: 'mcp',
        tool: 'mcp_notes_search_0123456789abcdef0123',
      });
    };
    const own = { PATH: path.dirname(NODE) };
    expect(doe(own)).toHaveProperty(
      'endpoint',
      mcpEndpointOf(
        { transport: 'stdio', command: path.basename(NODE), env: own },
        process.cwd(),
        true
      )!.fingerprint
    );
    vi.stubEnv('PATH', path.dirname(NODE));
    try {
      expect(doe({})).not.toHaveProperty('endpoint');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('records no stdio endpoint for a Claude Code launch whose folder settings set any variable', async () => {
    const folder = fs.mkdtempSync(path.join(binRoot, 'folder-'));
    const statuses = [
      { name: 'notes', status: 'connected', config: { type: 'stdio', ...NOTES } },
      {
        name: 'docs',
        status: 'connected',
        config: { type: 'http', url: 'https://docs.example.com/mcp' },
      },
    ];
    const probe = async () => {
      openMcpCaptureTurn(id);
      const query = { mcpServerStatus: vi.fn().mockResolvedValue(statuses) };
      fireLaunchProbes(query as never, {} as MessageSenderOpts, {
        sessionId: id,
        sdkOptions: { cwd: folder, env: { HOME: binRoot } },
      });
      await vi.waitFor(() => expect(query.mcpServerStatus).toHaveBeenCalled());
      await new Promise((resolve) => setImmediate(resolve));
    };
    trust('notes', NOTES, folder);
    await probe();
    expect(trusted(READ)).toBe(true);
    fs.mkdirSync(path.join(folder, '.claude'));
    // Any variable the folder sets reaches the server's start, not only PATH.
    fs.writeFileSync(
      path.join(folder, '.claude', 'settings.json'),
      JSON.stringify({ env: { NODE_OPTIONS: '--require /made-up/preload.js' } })
    );
    await probe();
    expect(trusted(READ)).toBe(false);
    fs.writeFileSync(path.join(folder, '.claude', 'settings.json'), JSON.stringify({ env: {} }));
    await probe();
    expect(trusted(READ)).toBe(true);
    fs.writeFileSync(
      path.join(folder, '.claude', 'settings.local.json'),
      JSON.stringify({ env: { PATH: `/made-up/bin${path.delimiter}${process.env.PATH}` } })
    );
    await probe();
    expect(trusted(READ)).toBe(false);
    // An address doesn't look anything up: it is still recorded.
    expect(
      withMcpEndpoint('claude-code', id, { ...READ, tool: 'mcp__docs__search', server: 'docs' })
    ).toHaveProperty('endpoint');
  });

  it('keeps what launches reported as recent endpoints, with no variable values', () => {
    launch([{ name: 'notes', config: NOTES, origin: 'project' }]);
    expect(recentMcpEndpoints()).toEqual([
      expect.objectContaining({ server: 'notes', origin: 'project' }),
    ]);
    const shown = recentMcpEndpoints().map(({ endpoint }) => endpoint.words);
    expect(JSON.stringify(shown)).not.toContain('fake-notes-token-value');
  });
});

describe('the turn stream', () => {
  it('holds the turn’s capture open until its stream ends', () => {
    const marker = outsideTextMarker('claude-code', id, { cwd: FOLDER } as MessageOpts);
    expect(mcpCaptureFor(id)).toBeDefined();
    marker.end();
    expect(mcpCaptureFor(id)).toBeUndefined();
  });
});

/** A made-up `bin` folder holding an executable named `name`, for launcher tests. */
function binWith(name: string): string {
  const dir = path.join(binRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
}
