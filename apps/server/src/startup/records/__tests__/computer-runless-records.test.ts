/**
 * What an agent computer sends home about a chat with no run it knows, and
 * about its own accounts and plugins (step W20 S4a), end to end: the computer's
 * own slots report into its real outbox, and the home's real receiver and
 * bindings decide what each may name. Only the link, the home's audit log and
 * Activity are stand-ins.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSpaceTurns, spaceTurns, type SpaceTurns } from '@dorkos/shared/space-turn-port';
import { setRecordSinkSlot } from '../../../services/core/record-producer/record-producer.js';
import {
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../../services/runs/records/index.js';
import {
  flushCountedLines,
  LINES_PER_HOUR,
  NOTABLE_LINES_PER_HOUR,
  resetCountedLines,
} from '../../../services/runs/records/hourly-cap.js';
import { recordPorts } from '../../../services/runs/records/ports.js';
import { writeRunlessRefusal } from '../../../services/runs/records/runless-lines.js';
import { accountSigninsHome } from '../../../services/core/record-producer/signin-records.js';
import {
  accountSigninPolicy,
  initAccountSigninPolicy,
} from '../../../services/health/account-signin-policy.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import type { PaidPluginReload } from '../../../services/runtimes/claude-code/messaging/plugin-reload-policy.js';
import {
  noteAccountLogin,
  resetAccountLoginNotices,
} from '../../../services/runtimes/claude-code/accounts/account-login-metadata.js';
import { noteCodexAccountLayout } from '../../../services/runtimes/codex/transport/account-folder-notice.js';
import { reportMarkRefused } from '../../../services/runtimes/shared/policy/mark-refusal-report.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import { composeRecordsHome, type RecordsHome } from '../../compose/computer-records-home.js';
import { remoteRunlessPorts } from '../../computers/runless-remote.js';
import { AGENT, ComputerAndHome, HOST } from './computer-and-home.fixture.js';

const CHAT = 'chat-tide';

let both: ComputerAndHome;
let recordsHome: RecordsHome;
let before: SpaceTurns;
const claude = { report: undefined as ((reload: PaidPluginReload) => void) | undefined };
const rows = vi.fn<NonNullable<RecordPorts['computerMarkRow']>>(() => true);
const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => undefined);

const bind = (sessionId: string, hostId = HOST) =>
  new ChatComputerBindings(both.db).bind({
    sessionId,
    hostId,
    agentId: AGENT,
    runtimeType: 'claude-code',
    boundAt: new Date().toISOString(),
  });
/** Each row's action, words and who it names. */
const written = () => rows.mock.calls.map(([row, , who]) => [row.action, row.summary, who]);

beforeEach(() => {
  both = new ComputerAndHome();
  recordsHome = composeRecordsHome(
    {
      turns: { agentOf: () => AGENT, get: () => undefined },
      agents: { placementOf: async () => undefined },
      marks: both.heldHere,
    },
    [
      {
        setPluginReloadActivity: (port: typeof claude.report) => {
          claude.report = port;
        },
      },
    ]
  );
  before = spaceTurns();
  setSpaceTurns({ ...before });
  rows.mockClear();
  emit.mockClear();
  setRecordPorts({
    ...remoteRunlessPorts(both.db),
    computerMarkRow: rows,
    activity: { emit },
    agentOf: (id) => (id === AGENT ? { name: 'Tide', path: '/agents/tide' } : undefined),
    placedOn: (id, host) => id === AGENT && host === HOST,
    computerName: (host) => (host === HOST ? 'Tide box' : undefined),
  });
});

afterEach(() => {
  both.homeIsAway();
  recordsHome.close();
  setSpaceTurns(before);
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  resetCountedLines();
  forgetLiveRuns();
  vi.useRealTimers();
});

describe('a refusal with no run, on another computer', () => {
  const refuse = (times = 1) => {
    for (let n = 0; n < times; n += 1) reportMarkRefused(CHAT, 'Bash', 'never-ask');
  };
  /** One refusal, straight to the home's writer. */
  const refused = (toolRef: string) =>
    writeRunlessRefusal(
      {
        kind: 'runless_refusal',
        actor: { kind: 'runtime', runtime: 'dorkos' },
        at: Date.now(),
        chatId: CHAT,
        toolRef,
        gate: 'never-ask',
      },
      recordPorts(),
      HOST,
      () => [AGENT]
    );

  it('waits through a restart while the home is away, then names the chat and its agent', async () => {
    bind(CHAT);
    both.run(CHAT);
    refuse();
    both.bootComputer('01HZY8X3K7Q4M2N6P9R5T1V0WX');
    await both.homeIsHere();
    expect(written()).toEqual([
      [
        'turn.mark_refused',
        'A marked turn was refused on Tide box: Bash.',
        { sessionId: CHAT, agentPath: '/agents/tide' },
      ],
    ]);
  });

  it('is DorkOS’s row, naming no chat, when the chat is not that computer’s', async () => {
    both.run(CHAT);
    refuse();
    await both.homeIsHere();
    expect(written()).toEqual([['turn.mark_refused', expect.stringContaining('Tide box'), {}]]);
    expect(JSON.stringify(rows.mock.calls)).not.toContain(CHAT);
  });

  it('is one row an hour for each chat, gate and tool, then one that counts the rest', async () => {
    bind(CHAT);
    refuse(4);
    reportMarkRefused(CHAT, 'Read', 'never-ask');
    recordsHome.close();
    await both.homeIsHere();
    expect(written().map(([, words]) => words)).toEqual([
      'A marked turn was refused on Tide box: Bash.',
      'A marked turn was refused on Tide box: Read.',
      'A marked turn was refused on Tide box: Bash, 3 more times in an hour.',
    ]);
  });

  it('past the cap is one row that names no chat or agent, said again until it is saved', () => {
    vi.useFakeTimers();
    bind(CHAT);
    for (let n = 0; n < NOTABLE_LINES_PER_HOUR; n += 1) refused('Bash');
    rows.mockClear();
    refused('Read');
    refused('Bash');
    expect(rows).not.toHaveBeenCalled();
    rows.mockReturnValueOnce(false);
    vi.advanceTimersByTime(60 * 60_000);
    expect(rows).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * 60_000);
    const counted = [
      'turn.mark_refused',
      'A marked turn was refused on Tide box: Bash, and 1 more like it from that computer this hour.',
      {},
    ];
    expect(written()).toEqual([counted, counted]);
    expect(JSON.stringify(rows.mock.calls)).not.toContain(CHAT);
  });

  it('that could not be saved is not said to be', () => {
    rows.mockReturnValueOnce(false);
    expect(refused('Bash')).toBe(false);
  });
});

describe('a plugin reload that cost something, on another computer', () => {
  const reload: PaidPluginReload = {
    sessionId: CHAT,
    deferred: true,
    heldMs: 240_000,
    release: 'cache-cold',
    contextTokens: 42_000.4,
    impact: {
      mcpServersAdded: ['plugin:tide:ledger'],
      mcpServersRemoved: [],
      lspToolChange: 'adds',
    },
  };

  it.each([
    ['names the chat', true],
    ['names no chat that is not that computer’s', false],
  ])('%s, and never a server', async (_what, bound) => {
    if (bound) bind(CHAT);
    claude.report!(reload);
    await both.homeIsHere();
    expect(emit).toHaveBeenCalledTimes(1);
    const line = emit.mock.calls[0]![0];
    expect(line).toMatchObject({
      eventType: 'plugins.reloaded',
      summary: 'Switched on new plugins in a chat on Tide box once it was free, 4 min later',
      metadata: { contextTokens: 42_000, mcpServersAdded: 1, mcpServersRemoved: 0 },
    });
    expect(line.resourceId).toBe(bound ? CHAT : undefined);
    expect(JSON.stringify(line)).not.toContain('ledger');
  });

  it('past the cap is one line that counts them, and names no chat', async () => {
    bind(CHAT);
    for (let n = 0; n < LINES_PER_HOUR + 2; n += 1) claude.report!(reload);
    await both.homeIsHere();
    emit.mockClear();
    flushCountedLines();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![0].summary).toContain('and 1 more like it');
    expect(JSON.stringify(emit.mock.calls)).not.toContain(CHAT);
  });
});

describe('an account folder on another computer', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'computer-accounts-')));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('inside a Codex home is one line naming the computer, and no folder', async () => {
    const codexHome = path.join(tmp, 'codex');
    const account = path.join(codexHome, 'claude-account');
    fs.mkdirSync(account, { recursive: true });
    noteCodexAccountLayout(codexHome, [account]);
    noteCodexAccountLayout(codexHome, [account]);
    await both.homeIsHere();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0]![0]).toMatchObject({
      actorLabel: 'DorkOS',
      eventType: 'codex_account_folder.nested',
      summary: expect.stringContaining('on Tide box'),
    });
    expect(JSON.stringify(emit.mock.calls)).not.toContain(tmp);
  });

  it('with a changed sign-in is a notice and a line, with no email, folder or Claude id', async () => {
    const notice = vi.fn<NonNullable<RecordPorts['notice']>>();
    setRecordPorts({ notice });
    const folder = path.join(tmp, 'claude-cedar');
    const signIn = (account: string) => {
      fs.mkdirSync(folder, { recursive: true });
      const oauthAccount = {
        accountUuid: account,
        organizationUuid: '22222222-2222-4222-8222-222222222222',
        emailAddress: 'erin@example.test',
      };
      fs.writeFileSync(path.join(folder, '.claude.json'), JSON.stringify({ oauthAccount }));
      return { accountUuid: account, organizationUuid: oauthAccount.organizationUuid };
    };
    const first = signIn('11111111-1111-4111-8111-111111111111');
    initAccountSigninPolicy(path.join(tmp, 'dork'));
    accountSigninPolicy()!.seed(
      [{ root: folder, identity: { ...first, maskedEmail: 'd…@example.test' } }],
      new Date()
    );
    resetAccountLoginNotices();
    signIn('33333333-3333-4333-8333-333333333333');
    noteAccountLogin(folder);
    noteAccountLogin(folder);
    await both.homeIsHere();

    expect(notice).toHaveBeenCalledTimes(1);
    const [record, , computer] = notice.mock.calls[0]!;
    expect(record.notice).toEqual({
      notificationKind: 'account.signin_review',
      accountId: 'default',
      change: 'changed',
      orgChanged: false,
      fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/u),
    });
    expect(computer).toEqual({ hostId: HOST, name: 'Tide box' });
    expect(emit.mock.calls[0]![0]).toMatchObject({
      eventType: 'account.login_changed',
      summary: "Tide box's Claude sign-in changed",
    });
    const said = JSON.stringify([notice.mock.calls, emit.mock.calls]);
    for (const secret of ['example.test', 'claude-cedar', '33333333-3333'])
      expect(said).not.toContain(secret);
  });

  it.each([
    [1, 'New Claude sign-in on Tide box'],
    [2, 'New Claude sign-in on Tide box, and 1 more like it from that computer this hour'],
  ])('with %i new sign-ins past the cap is one line that counts them', async (past, line) => {
    const notice = vi.fn<NonNullable<RecordPorts['notice']>>();
    setRecordPorts({ notice });
    const say = accountSigninsHome(() => 'default');
    for (let n = 0; n < LINES_PER_HOUR + past; n += 1)
      say({ accountRoot: tmp, change: 'new', fingerprint: n.toString(16).padStart(16, '0') });
    await both.homeIsHere();
    expect(notice).toHaveBeenCalledTimes(LINES_PER_HOUR);
    expect(emit).not.toHaveBeenCalled();
    flushCountedLines();
    expect(emit.mock.calls.map(([one]) => one.summary)).toEqual([line]);
  });

  it('with changed sign-ins without end has a line each past the cap on notices', async () => {
    const notice = vi.fn<NonNullable<RecordPorts['notice']>>();
    setRecordPorts({ notice });
    const say = accountSigninsHome(() => 'default');
    for (let n = 0; n < LINES_PER_HOUR + 2; n += 1)
      say({ accountRoot: tmp, change: 'changed', fingerprint: n.toString(16).padStart(16, '0') });
    await both.homeIsHere();
    expect(notice).toHaveBeenCalledTimes(LINES_PER_HOUR);
    expect(emit).toHaveBeenCalledTimes(LINES_PER_HOUR + 2);
  });
});
