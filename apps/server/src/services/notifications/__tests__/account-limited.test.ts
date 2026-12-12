/**
 * A usage limit is told once per account episode, as `account.limited`, and
 * never as a `session.error` or its escalation (spec `claude-account-fleet` D4).
 * Driven by run endings (step C13-3): the account's name comes from the usage
 * store, the runtime from the run row.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { notifications, type Db } from '@dorkos/db';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import type { SessionLimit } from '@dorkos/shared/schemas';
import { eventFanOut } from '../../core/event-fan-out.js';
import { setAccountUsageStore } from '../../core/usage/current-usage-store.js';
import type { AccountUsageStore } from '../../core/usage/account-usage-store.js';
import type { TurnRun } from '../../runs/index.js';
import { NotificationStore } from '../notification-store.js';
import { NotificationService, setNotificationService } from '../notification-service.js';
import {
  watchRunLifecycle,
  writeAccountNotice,
  type StoredLimit,
} from '../emitters/run-lifecycle.js';

const armEscalation = vi.hoisted(() => vi.fn());
vi.mock('../escalation-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../escalation-service.js')>()),
  armEscalation,
}));

const LIMIT: SessionLimit = {
  accountId: 'work',
  window: 'seven_day',
  resetsAt: '2026-09-28T20:00:00.000Z',
  since: '2026-09-26T10:00:00.000Z',
  plan: { mode: 'ask' },
  scope: 'account',
  state: 'limited',
};

let db: Db;
let service: NotificationService;
let unsubscribe: () => void;
let hear: (run: TurnRun) => void;
/** Each chat's stored limit, as the limit store keeps it. */
let limits: Map<string, StoredLimit>;
/** Each chat's runs, newest last. */
let runs: Map<string, TurnRun[]>;

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** A run of `chatId` as the run record answers it. */
function runOf(chatId: string, fields: Partial<TurnRun> = {}): TurnRun {
  const run = {
    id: `run-${chatId}-${(runs.get(chatId)?.length ?? 0) + 1}`,
    sessionId: chatId,
    agentId: null,
    runtime: 'claude-code',
    origin: { kind: 'interactive' },
    status: 'ended',
    ending: null,
    ...fields,
  } as TurnRun;
  runs.set(chatId, [...(runs.get(chatId) ?? []), run]);
  return run;
}

/** One chat's run that stopped on a usage limit, its limit stored as the runtime stores it. */
function limitedRun(
  chatId: string,
  limit: SessionLimit,
  opts: { accountPath?: string; runtime?: string } = {}
): void {
  const { accountId, window, resetsAt, since } = limit;
  limits.set(chatId, { accountId, window, resetsAt, since, accountPath: opts.accountPath ?? null });
  hear(runOf(chatId, { ending: 'limited', runtime: opts.runtime ?? 'claude-code' }));
}

/** A notice record a computer reported about a chat, checked. */
function noticeAbout(
  chatId: string,
  notice: ComputerRecordOf<'notice'>['notice']
): ComputerRecordOf<'notice'> {
  return {
    kind: 'notice',
    actor: { kind: 'runtime', runtime: 'claude-code' },
    at: 0,
    chatId,
    notice,
  };
}

function rows() {
  return service.list({ limit: 50, unread: false }).notifications;
}

beforeEach(() => {
  db = createTestDb();
  service = new NotificationService(new NotificationStore(db));
  setNotificationService(service);
  limits = new Map();
  runs = new Map();
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  setAccountUsageStore({
    peek: (runtime: string, ids: readonly string[]) =>
      runtime === 'claude-code' && ids.includes('work')
        ? [{ accountId: 'work', label: 'Work' }]
        : runtime === 'claude-code' && ids.includes('default')
          ? [{ accountId: 'default', label: null }]
          : runtime === 'codex' && ids.includes('default')
            ? [{ accountId: 'default', label: "Main (this computer's sign-in)" }]
            : [],
    usageAtPath: () => null,
  } as unknown as AccountUsageStore);
  armEscalation.mockClear();
  unsubscribe = watchRunLifecycle({
    watch: (listener) => {
      hear = listener;
      return () => undefined;
    },
    reads: {
      cwdOf: (chatId) => `/Users/dev/${chatId}`,
      limitOf: (chatId) => limits.get(chatId) ?? null,
      lastRunOf: (chatId) => runs.get(chatId)?.at(-1),
      frozenMarksOf: () => undefined,
    },
  });
});

afterEach(() => {
  unsubscribe();
  setNotificationService(null);
  setAccountUsageStore(undefined);
  vi.restoreAllMocks();
});

describe('account.limited', () => {
  it('three chats on one account hitting one limit make exactly one notification', async () => {
    for (const id of ['s-1', 's-2', 's-3']) limitedRun(id, LIMIT);
    await flush();
    // Each chat's next run starts: still no session.error row.
    for (const id of ['s-1', 's-2', 's-3']) hear(runOf(id, { status: 'started' }));
    await flush();

    const all = rows();
    const limited = all.filter((r) => r.kind === 'account.limited');
    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatchObject({ tier: 'notable', subject: { type: 'session', id: 's-1' } });
    expect(limited[0]!.title).toMatch(/^Work is out until /);
    expect(all.filter((r) => r.kind === 'session.error')).toHaveLength(0);
    expect(armEscalation).not.toHaveBeenCalled();
  });

  it('a failed run still raises session.error', async () => {
    hear(runOf('s-plain', { ending: 'failed' }));
    await flush();
    expect(armEscalation).toHaveBeenCalledWith(
      'session.error',
      expect.objectContaining({ sessionId: 's-plain' })
    );
    expect(rows().filter((r) => r.kind === 'account.limited')).toHaveLength(0);
  });

  it('never shows a raw account id when the account has no usage label', async () => {
    limitedRun('s-default', { ...LIMIT, accountId: 'default' });
    await flush();
    const [row] = rows().filter((r) => r.kind === 'account.limited');
    expect(row!.title).toMatch(/^Your Claude account is out until /);
  });

  it('keeps an unregistered account’s folder out of the stored notification', async () => {
    limitedRun('s-side', { ...LIMIT, accountId: null }, { accountPath: '/Users/dev/.claude-side' });
    await flush();
    const [row] = rows().filter((r) => r.kind === 'account.limited');
    expect(row!.title).toMatch(/^Your Claude account is out until /);
    expect(JSON.stringify(row)).not.toContain('.claude-side');
    // The stored payload, which rebuilds the row on read, carries a hash of it.
    const stored = db.select().from(notifications).all();
    expect(stored.map((n) => n.dataJson).join('\n')).not.toContain('.claude-side');
    expect(JSON.parse(stored[0]!.dataJson!)).toMatchObject({ accountRef: expect.any(String) });
  });

  it('names a Codex or OpenCode limit by the run’s own runtime’s account, apart from Claude’s', async () => {
    const defaultLimit = { ...LIMIT, accountId: 'default' };
    limitedRun('s-claude', defaultLimit);
    limitedRun('s-codex', defaultLimit, { runtime: 'codex' });
    limitedRun(
      's-opencode',
      { ...defaultLimit, window: 'unknown', resetsAt: null },
      { runtime: 'opencode' }
    );
    await flush();

    const limited = rows().filter((r) => r.kind === 'account.limited');
    const titleOf = (id: string) => limited.find((r) => r.subject?.id === id)?.title;
    // Same id, same window and reset on two runtimes: two accounts, two notifications.
    expect(limited).toHaveLength(3);
    expect(titleOf('s-claude')).toMatch(/^Your Claude account is out until /);
    expect(titleOf('s-codex')).toMatch(/^Main \(this computer's sign-in\) is out until /);
    expect(titleOf('s-opencode')).toBe('Your OpenCode account hit its usage limit');
  });

  it('tells the person again, beside the first notice, when an automatic move could not happen', async () => {
    limitedRun('s-1', LIMIT);
    await flush();
    const failed = noticeAbout('s-1', {
      notificationKind: 'account.limited',
      accountId: LIMIT.accountId,
      window: LIMIT.window,
      resetsAt: LIMIT.resetsAt,
      since: LIMIT.since,
    });
    expect(writeAccountNotice(failed)).toBe(true);
    await flush();
    // Once per chat, whatever retries it.
    writeAccountNotice(failed);
    await flush();

    const limited = rows().filter((r) => r.kind === 'account.limited');
    expect(limited).toHaveLength(2);
    const repeat = limited.find((r) => r.body !== undefined && r.body !== null);
    expect(repeat?.body).toBe(
      'DorkOS could not move it automatically, so the chat is waiting for you.'
    );
  });
});

describe('account.reset', () => {
  const RESET = {
    notificationKind: 'account.reset',
    resetsAt: '2026-09-28T20:00:00.000Z',
    resetConfirmedAt: '2026-09-28T20:05:00.000Z',
    pausedCount: 2,
  } as const;

  it('names a Codex or OpenCode reset by its own runtime’s account, never "Your Claude account"', async () => {
    // DOR-2475: the reset notice looked every account up under Claude Code.
    runOf('r-codex', { runtime: 'codex', ending: 'limited' });
    runOf('r-opencode', { runtime: 'opencode', ending: 'limited' });

    writeAccountNotice(noticeAbout('r-codex', { ...RESET, accountId: 'default' }));
    writeAccountNotice(noticeAbout('r-opencode', { ...RESET, accountId: 'unlabelled' }));
    await flush();

    const reset = rows().filter((r) => r.kind === 'account.reset');
    const titleOf = (id: string) => reset.find((r) => r.subject?.id === id)?.title;
    expect(titleOf('r-codex')).toBe(
      "Main (this computer's sign-in) is back: 2 paused sessions can continue"
    );
    expect(titleOf('r-opencode')).toBe(
      'Your OpenCode account is back: 2 paused sessions can continue'
    );
  });
});
