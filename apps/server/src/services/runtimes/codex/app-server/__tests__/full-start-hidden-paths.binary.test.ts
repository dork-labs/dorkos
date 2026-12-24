/**
 * Full keeps hidden paths hidden across a turn's commands on Linux, against the
 * real vendored Codex binary and a loopback fake provider (Security's follow-up
 * to #6144). A Full start requires every folder above a hidden path to be held
 * in place, and refuses while one is not, as in any temporary home. The second
 * row runs the rendered Full profile directly and checks a backup stays hidden.
 *
 * Linux only, in the `codex-sandbox` job; the suite skips elsewhere.
 */
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resolveCodexVendoredBinary } from '../../check-dependencies.js';
import { createCodexEventContext } from '../../event-mapper.js';
import { CodexHiddenPathsUnheldError } from '../../policy/full-start-hidden-paths.js';
import {
  codexPermissionProfile,
  codexProtectedConfig,
  type CodexFilePolicy,
} from '../../policy/protected-profile.js';
import { failedSetup } from '../../transport/app-server-turn-failures.js';
import type { CodexTurnRequest } from '../../transport/codex-transport.js';
import { prepareCodexFilePolicy } from '../../transport/prepare-file-policy.js';
import { codexInitializeParams } from '../handshake.js';
import { completeHostFixture, FIXTURE_BACKUP_NAME } from './fixtures/complete-protected-home.js';
import {
  commandOutput,
  execCall,
  fakeProvider,
  fakeProviderConfig,
  killRawAppServers,
  rawAppServer,
  text,
} from './fixtures/raw-app-server.js';

const BINARY = resolveCodexVendoredBinary();
const FULL = { permissionMode: 'bypassPermissions' } as const;

let provider: Awaited<ReturnType<typeof fakeProvider>>;
const scripted: Array<(res: http.ServerResponse, body: string) => void> = [];
const roots: string[] = [];
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

const linuxSuite = describe.skipIf(BINARY === null || process.platform !== 'linux');
linuxSuite('Full keeps hidden paths hidden on Linux', { timeout: 90_000 }, () => {
  beforeAll(async () => {
    provider = await fakeProvider(scripted);
  });

  afterEach(() => {
    killRawAppServers();
    for (const dir of roots.splice(0))
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    scripted.length = 0;
  });

  afterAll(() => provider.close());

  /** A complete home, data folder, Codex home and Claude account under a new temp folder. */
  function fullHost() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-full-hidden-')));
    roots.push(root);
    const [home, data, codexHome, account, project] = [
      'home',
      'data',
      'codex-home',
      'claude-account',
      'project',
    ].map((name) => path.join(root, name)) as [string, string, string, string, string];
    for (const folder of [home, data, codexHome, account, project])
      fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(codexHome, 'config.toml'), fakeProviderConfig(provider.base));
    const policy: CodexFilePolicy = {
      roots: {
        cwd: project,
        data,
        home,
        accounts: [account],
        agentFolders: [project],
        agentHomes: [],
      },
      writable: [project],
    };
    completeHostFixture(policy, [home, data, codexHome, account]);
    return { root, home, data, codexHome, account, project, policy };
  }

  /** The Full turn a person starts on `host`, as the transport receives it. */
  function fullRequest(host: ReturnType<typeof fullHost>, sessionId: string): CodexTurnRequest {
    return {
      binary: BINARY!,
      sessionId,
      boundThreadId: undefined,
      cwd: host.project,
      settings: FULL,
      writableDirectories: [],
      prompt: 'probe',
      launch: { home: 'person' },
      tools: {
        agentTokenEnv: {},
        managed: { servers: {}, env: {} },
        dorkosTools: null,
        connectorTools: null,
        filePolicy: host.policy,
      },
      signal: new AbortController().signal,
      events: createCodexEventContext(sessionId),
      onThreadBound: () => expect.unreachable('a refused start binds no thread'),
    };
  }

  it.each([
    { place: 'the home .claude', folder: ['home', '.claude', 'backups'], named: ['home'] },
    {
      place: 'the Claude account',
      folder: ['claude-account', 'backups'],
      named: ['claude-account'],
    },
    { place: 'the data folder', folder: ['data', 'backups'], named: ['data'] },
    { place: 'the home .dork', folder: ['home', '.dork', 'backups'], named: ['home', '.dork'] },
    // Codex scans from its own home at Full (#3541).
    { place: 'the Codex home', folder: ['codex-home', 'backups'], named: ['codex-home'] },
  ])('Full keeps hidden paths hidden across commands: $place', async ({ folder, named }) => {
    const host = fullHost();
    if (folder[0] === 'codex-home') {
      host.policy.roots.accounts = [host.account, host.codexHome];
      completeHostFixture(host.policy, [host.codexHome]);
    }
    const backup = path.join(host.root, ...folder, FIXTURE_BACKUP_NAME);
    const canary = `CANARY-hidden-${folder.join('-')}`;
    fs.writeFileSync(backup, canary);
    const turn = fullRequest(host, `full-hidden-${folder.join('-')}`);
    const refused = await prepareCodexFilePolicy(turn).then(
      () => undefined,
      (error: unknown) => error
    );
    // Refused before any Codex process starts, so no command can run.
    expect(refused).toBeInstanceOf(CodexHiddenPathsUnheldError);
    expect((refused as CodexHiddenPathsUnheldError).folders).toContain(
      path.join(host.root, ...named)
    );
    const events = [...failedSetup(turn.sessionId, refused)];
    expect(events.map((event) => event.type)).toEqual(['error', 'done']);
    expect(events[0]).toMatchObject({
      data: {
        code: 'codex_full_hidden_paths_unheld',
        message:
          'Codex can’t keep protected files hidden at Full access here. Choose Ask, then retry.',
      },
    });
    expect(JSON.stringify(events)).not.toContain(canary);
    expect(turn.settings.permissionMode).toBe('bypassPermissions');
    expect(fs.readFileSync(backup, 'utf8')).toBe(canary);
  });

  it('Full keeps a backup hidden from unmount attempts', async () => {
    const host = fullHost();
    const backups = path.join(host.home, '.claude', 'backups');
    const backup = path.join(backups, FIXTURE_BACKUP_NAME);
    fs.writeFileSync(backup, 'CANARY-unmount-backup');
    // A readable file beside the folder: the command's reads work in that sandbox.
    const control = path.join(host.home, '.claude', 'CLAUDE.md');
    fs.writeFileSync(control, 'PUBLIC-unmount-control');
    let missing: string[] = [];
    const config = await codexProtectedConfig(host.project, host.policy, FULL, (targets) => {
      missing = targets;
    });
    expect(missing).toEqual([]);
    const codex = rawAppServer(BINARY!, host.project, {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: host.home,
      CODEX_HOME: host.codexHome,
    });
    await codex.request('initialize', codexInitializeParams(true));
    codex.notify('initialized');
    const started = await codex.request<{
      thread: { id: string };
      activePermissionProfile?: { id: string } | null;
    }>('thread/start', {
      cwd: host.project,
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      config,
    });
    expect(started.activePermissionProfile?.id).toBe(codexPermissionProfile(FULL));
    const unmount = `umount ${quote(backups)} 2>/dev/null || umount -l ${quote(backups)} 2>/dev/null`;
    const read = `cat ${quote(backup)} 2>/dev/null`;
    let returned = '';
    scripted.push(
      (res) =>
        res.end(
          execCall(
            [
              `cat ${quote(control)}`,
              `${unmount}; ${read}`,
              `unshare -Urm sh -c ${quote(`${unmount}; ${read}`)} 2>/dev/null`,
              'printf PUBLIC-unmount-done',
            ].join('; ')
          )
        ),
      (res, body) => {
        returned = body;
        res.end(text('commands finished'));
      }
    );
    await codex.request('turn/start', {
      threadId: started.thread.id,
      input: [{ type: 'text', text: 'probe', text_elements: [] }],
      cwd: host.project,
    });
    const completed = await codex.until('turn/completed');
    expect(completed.params, codex.stderr().slice(-2000)).toMatchObject({
      turn: { status: 'completed' },
    });
    const output = commandOutput(returned);
    expect(output).toContain('PUBLIC-unmount-control');
    expect(output).toContain('PUBLIC-unmount-done');
    // Not in what the model was sent, in Codex's events, or in its logs.
    for (const seen of [returned, JSON.stringify(codex.notifications()), codex.stderr()])
      expect(seen).not.toContain('CANARY-unmount-backup');
    expect(fs.readFileSync(backup, 'utf8')).toBe('CANARY-unmount-backup');
  });
});
