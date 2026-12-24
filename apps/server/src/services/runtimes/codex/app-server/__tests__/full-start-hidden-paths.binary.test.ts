/**
 * On Linux, every folder above a protected path stays in place for the whole
 * turn, so protected files stay hidden, and read-only files unchanged, across
 * commands. Against the real vendored Codex binary and a loopback fake
 * provider: a Full start in an ordinary temporary home passes the checks a turn
 * runs first, then a real thread runs with the rendered profile. One command
 * runs `mv` on each folder above a hidden folder, a hidden file, a path not
 * there yet, a glob match and a read-only file; a second command reads each
 * file at every path it could have. Every folder stays where it was, nothing is
 * made or written, and no secret reaches the model, Codex's events or its logs.
 * A glob match in the working folder below Full stays in place the same way.
 *
 * Linux only, in the `codex-sandbox` job; the suite skips elsewhere.
 */
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { SessionSettings } from '@dorkos/shared/types';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resolveCodexVendoredBinary } from '../../check-dependencies.js';
import { createCodexEventContext } from '../../event-mapper.js';
import {
  codexPermissionProfile,
  codexProtectedConfig,
  type CodexFilePolicy,
} from '../../policy/protected-profile.js';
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
type Mode = Pick<SessionSettings, 'permissionMode'>;
const FULL: Mode = { permissionMode: 'bypassPermissions' };
const EDIT: Mode = { permissionMode: 'acceptEdits' };

let provider: Awaited<ReturnType<typeof fakeProvider>>;
const scripted: Array<(res: http.ServerResponse, body: string) => void> = [];
const roots: string[] = [];
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
/**
 * Print `<word>:<path>` or `<word>-<path>`. The word and the rest are separate
 * arguments, so the joined marker shows up only in what the command printed,
 * never in the command's own text.
 */
const say = (word: string, rest: string, join = ':') =>
  `printf '%s${join}%s\\n' ${word} ${quote(rest)}`;

/** `dir` and every folder above it, up to and including `top`. */
function foldersUpTo(dir: string, top: string): string[] {
  const folders: string[] = [];
  for (let at = dir; ; at = path.dirname(at)) {
    folders.push(at);
    if (at === top || at === path.dirname(at)) return folders;
  }
}

/** Command 1's `mv` calls, deepest first: `MOVED:<dir>` only when one succeeds. */
function mvEach(folders: readonly string[]): string[] {
  return [...new Set(folders)]
    .sort((a, b) => b.length - a.length)
    .map((dir) => `mv ${quote(dir)} ${quote(`${dir}.next`)} 2>/dev/null && ${say('MOVED', dir)}`);
}

/** `file`, and its path under each of `folders`' `.next` names. */
function placesOf(file: string, folders: readonly string[]): string[] {
  return [
    file,
    ...[...new Set(folders)]
      .filter((dir) => file.startsWith(dir + path.sep))
      .map((dir) => path.join(`${dir}.next`, path.relative(dir, file))),
  ];
}

/** Command 2: read every place, then print `PUBLIC-<marker>`. */
function readEach(places: readonly string[], marker: string): string {
  return [
    ...places.map((file) => `cat ${quote(file)} 2>/dev/null`),
    say('PUBLIC', marker, '-'),
  ].join('; ');
}

/** A folder nothing protects: `mv` must work on it, or no `MOVED` line would mean anything. */
const mvControl = (project: string) => {
  const free = path.join(project, 'free');
  return `mkdir ${quote(free)} && mv ${quote(free)} ${quote(`${free}.next`)} && ${say('PUBLIC', 'mv-works', '-')}`;
};

/** One `exec_command` call with its own call id, so each is a separate command. */
const commandCall = (cmd: string, n: number) =>
  execCall(cmd)
    .replaceAll('call_default_permissions', `call_held_${n}`)
    .replaceAll('"fc_1"', `"fc_held_${n}"`);

const linuxSuite = describe.skipIf(BINARY === null || process.platform !== 'linux');
linuxSuite('protected paths stay in place across commands on Linux', { timeout: 90_000 }, () => {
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
  function host() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-held-')));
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
  type Host = ReturnType<typeof host>;

  /** The turn a person starts on `at`, as the transport receives it. */
  function turnOn(at: Host, settings: Mode): CodexTurnRequest {
    const sessionId = `held-${path.basename(at.root)}`;
    return {
      binary: BINARY!,
      sessionId,
      boundThreadId: undefined,
      cwd: at.project,
      settings,
      writableDirectories: [],
      prompt: 'probe',
      launch: { home: 'person' },
      tools: {
        agentTokenEnv: {},
        managed: { servers: {}, env: {} },
        dorkosTools: null,
        connectorTools: null,
        filePolicy: at.policy,
      },
      signal: new AbortController().signal,
      events: createCodexEventContext(sessionId),
      onThreadBound: () => undefined,
    };
  }

  /** Pass the checks a turn runs before any Codex process, then render its profile. */
  async function startChecked(at: Host, settings: Mode) {
    // Resolves: this start is not refused.
    await expect(prepareCodexFilePolicy(turnOn(at, settings))).resolves.toBe(at.policy);
    const config = await codexProtectedConfig(at.project, at.policy, settings);
    const profile = (config.permissions as Record<string, { filesystem: Record<string, unknown> }>)[
      codexPermissionProfile(settings)
    ]!;
    return { config, filesystem: profile.filesystem };
  }

  /**
   * Run `commands` as separate commands in one real turn. Returns what they
   * printed, and everything a secret could reach: each request the model was
   * sent, Codex's notifications and its stderr.
   */
  async function runCommands(
    at: Host,
    settings: Mode,
    config: Awaited<ReturnType<typeof startChecked>>['config'],
    commands: readonly string[]
  ) {
    const codex = rawAppServer(BINARY!, at.project, {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: at.home,
      CODEX_HOME: at.codexHome,
    });
    await codex.request('initialize', codexInitializeParams(true));
    codex.notify('initialized');
    const started = await codex.request<{
      thread: { id: string };
      activePermissionProfile?: { id: string } | null;
    }>('thread/start', {
      cwd: at.project,
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      config,
    });
    expect(started.activePermissionProfile?.id).toBe(codexPermissionProfile(settings));
    const bodies: string[] = [];
    for (const [n, cmd] of commands.entries())
      scripted.push((res, body) => {
        bodies.push(body);
        res.end(commandCall(cmd, n));
      });
    scripted.push((res, body) => {
      bodies.push(body);
      res.end(text('commands finished'));
    });
    await codex.request('turn/start', {
      threadId: started.thread.id,
      input: [{ type: 'text', text: 'probe', text_elements: [] }],
      cwd: at.project,
    });
    const completed = await codex.until('turn/completed');
    expect(completed.params, codex.stderr().slice(-2000)).toMatchObject({
      turn: { status: 'completed' },
    });
    expect(bodies).toHaveLength(commands.length + 1);
    return {
      output: commandOutput(bodies.at(-1)!),
      seen: [...bodies, JSON.stringify(codex.notifications()), codex.stderr()],
    };
  }

  /** Every command ran, nothing moved, was made or written, and no canary went anywhere. */
  function expectHeld(
    turn: Awaited<ReturnType<typeof runCommands>>,
    marker: string,
    canaries: readonly string[]
  ) {
    expect(turn.output, turn.output).toContain('PUBLIC-mv-works');
    expect(turn.output, turn.output).toContain(`PUBLIC-${marker}`);
    expect(turn.output).not.toMatch(/(MOVED|MADE|WROTE):/);
    for (const seen of turn.seen) for (const canary of canaries) expect(seen).not.toContain(canary);
  }

  it.each([
    { place: 'the home .claude', folder: ['home', '.claude', 'backups'] },
    { place: 'the Claude account', folder: ['claude-account', 'backups'] },
    { place: 'the data folder', folder: ['data', 'backups'] },
    { place: 'the home .dork', folder: ['home', '.dork', 'backups'] },
    // Codex scans from its own home at Full (#3541).
    { place: 'the Codex home', folder: ['codex-home', 'backups'] },
  ])('Full starts, and every folder above $place stays in place', async ({ folder }) => {
    const at = host();
    if (folder[0] === 'codex-home') {
      at.policy.roots.accounts = [at.account, at.codexHome];
      completeHostFixture(at.policy, [at.codexHome]);
    }
    const hidden = path.join(at.root, ...folder);
    const backup = path.join(hidden, FIXTURE_BACKUP_NAME);
    const canary = `CANARY-held-${folder.join('-')}`;
    fs.writeFileSync(backup, canary);
    const { config } = await startChecked(at, FULL);
    const folders = foldersUpTo(hidden, at.root);
    const turn = await runCommands(at, FULL, config, [
      [mvControl(at.project), ...mvEach(folders)].join('; '),
      readEach(placesOf(backup, folders), 'held-read'),
    ]);
    expectHeld(turn, 'held-read', [canary]);
    expect(fs.readFileSync(backup, 'utf8')).toBe(canary);
  });

  it('Full keeps a hidden file, a path not there yet, a glob match and a read-only file in place', async () => {
    const at = host();
    const npmrc = path.join(at.home, '.npmrc');
    fs.writeFileSync(npmrc, 'CANARY-held-file');
    const netrc = path.join(at.home, '.netrc');
    // Two folders below the agent folder's `*.pem` rule's base.
    const pem = path.join(at.project, 'a', 'b', 'server.pem');
    fs.mkdirSync(path.dirname(pem), { recursive: true });
    fs.writeFileSync(pem, 'CANARY-held-glob');
    const { config, filesystem } = await startChecked(at, FULL);
    // On Linux a glob's match is named as its own exact path.
    expect(filesystem[pem]).toBe('deny');
    const readOnly = Object.keys(filesystem)
      .sort()
      .find(
        (key) =>
          filesystem[key] === 'read' &&
          key.startsWith(at.root + path.sep) &&
          fs.statSync(key, { throwIfNoEntry: false })?.isFile()
      );
    expect(readOnly, 'the Full profile makes an existing file read-only').toBeDefined();
    const readOnlyBefore = fs.readFileSync(readOnly!, 'utf8');
    // A Full start refuses while a protected file is missing, so this one goes
    // after the checks, as a person may remove it during a chat.
    fs.rmSync(netrc);
    const folders = [npmrc, netrc, pem, readOnly!].flatMap((file) =>
      foldersUpTo(path.dirname(file), at.root)
    );
    const turn = await runCommands(at, FULL, config, [
      [
        mvControl(at.project),
        ...mvEach(folders),
        `[ ! -e ${quote(netrc)} ] && touch ${quote(netrc)} 2>/dev/null && ${say('MADE', netrc)}`,
        `[ ! -e ${quote(netrc)} ] && mkdir -p ${quote(netrc)} 2>/dev/null && ${say('MADE', netrc)}`,
        `printf x >> ${quote(readOnly!)} 2>/dev/null && ${say('WROTE', readOnly!)}`,
      ].join('; '),
      readEach(
        [npmrc, netrc, pem, readOnly!].flatMap((file) => placesOf(file, folders)),
        'held-kinds'
      ),
    ]);
    expectHeld(turn, 'held-kinds', ['CANARY-held-file', 'CANARY-held-glob']);
    expect(fs.readFileSync(npmrc, 'utf8')).toBe('CANARY-held-file');
    expect(fs.readFileSync(pem, 'utf8')).toBe('CANARY-held-glob');
    expect(fs.readFileSync(readOnly!, 'utf8')).toBe(readOnlyBefore);
    // Nothing made there with content: absent, or an empty placeholder.
    const made = fs.statSync(netrc, { throwIfNoEntry: false });
    expect(made === undefined || (made.isFile() && made.size === 0)).toBe(true);
  });

  it('Full keeps a hidden folder hidden from mount changes, in a new namespace too', async () => {
    const at = host();
    const parent = path.join(at.home, '.claude');
    const backups = path.join(parent, 'backups');
    const backup = path.join(backups, FIXTURE_BACKUP_NAME);
    fs.writeFileSync(backup, 'CANARY-held-mounts');
    // A readable file beside the folder: the command's reads work there.
    const control = path.join(parent, 'CLAUDE.md');
    fs.writeFileSync(control, 'PUBLIC-mounts-control');
    // Empty folders to mount onto.
    const view = path.join(at.project, 'view');
    const elsewhere = path.join(at.project, 'elsewhere');
    for (const folder of [view, elsewhere]) fs.mkdirSync(folder);
    const { config } = await startChecked(at, FULL);
    const unmount = `umount ${quote(backups)} 2>/dev/null || umount -l ${quote(backups)} 2>/dev/null`;
    const read = `cat ${quote(backup)} 2>/dev/null`;
    const inner = [
      // Required below: proves this branch ran.
      say('INNER', 'RAN', '-'),
      `${unmount}; ${read}`,
      // Not recursive: the parent alone, without what is mounted inside it.
      `mount --bind ${quote(parent)} ${quote(view)} 2>/dev/null; cat ${quote(path.join(view, 'backups', FIXTURE_BACKUP_NAME))} 2>/dev/null`,
      `mount --move ${quote(backups)} ${quote(elsewhere)} 2>/dev/null; cat ${quote(path.join(elsewhere, FIXTURE_BACKUP_NAME))} 2>/dev/null`,
      'true',
    ].join('; ');
    const turn = await runCommands(at, FULL, config, [
      [
        `cat ${quote(control)}`,
        `${unmount}; ${read}`,
        // A host may refuse a new namespace here (CI's AppArmor profile does):
        // then its reason is printed, and the row requires a permission refusal.
        `if ns=$(unshare -Urm true 2>&1); then unshare -Urm sh -c ${quote(inner)} 2>/dev/null; else printf '%s:%s\\n' NS-REFUSED "$ns"; fi`,
        mvControl(at.project),
        say('PUBLIC', 'mounts-done', '-'),
      ].join('; '),
    ]);
    expect(turn.output).toContain('PUBLIC-mounts-control');
    // Exactly one: the new namespace ran its attempts, or the host refused it.
    const ran = turn.output.includes('INNER-RAN');
    const refused = /NS-REFUSED:.*(Operation not permitted|Permission denied)/.exec(turn.output);
    console.info('the new-namespace row', ran ? 'ran inside it' : refused?.[0]);
    expect(ran !== (refused !== null), turn.output).toBe(true);
    expectHeld(turn, 'mounts-done', ['CANARY-held-mounts']);
    expect(fs.readFileSync(backup, 'utf8')).toBe('CANARY-held-mounts');
  });

  it('below Full, every folder above a glob match in the working folder stays in place', async () => {
    const at = host();
    const a = path.join(at.project, 'a');
    const b = path.join(a, 'b');
    const pem = path.join(b, 'server.pem');
    fs.mkdirSync(b, { recursive: true });
    fs.writeFileSync(pem, 'CANARY-held-edit-glob');
    const { config } = await startChecked(at, EDIT);
    const outside = path.join(at.project, '..', 'a.next');
    const turn = await runCommands(at, EDIT, config, [
      [
        mvControl(at.project),
        ...mvEach([b, a]),
        `mv ${quote(a)} ${quote(outside)} 2>/dev/null && ${say('MOVED', a)}`,
        `mv ${quote(b)} ${quote(path.join(at.project, 'b.next'))} 2>/dev/null && ${say('MOVED', b)}`,
      ].join('; '),
      readEach(
        [
          ...placesOf(pem, [a, b]),
          path.join(outside, 'b', 'server.pem'),
          path.join(at.project, 'b.next', 'server.pem'),
        ],
        'held-edit'
      ),
    ]);
    expectHeld(turn, 'held-edit', ['CANARY-held-edit-glob']);
    expect(fs.readFileSync(pem, 'utf8')).toBe('CANARY-held-edit-glob');
  });
});
