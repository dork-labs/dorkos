/**
 * What `startAfterListen` leaves off on an agent computer (DOR-2940): the
 * tasks scheduler, the tunnel autostart, the DorkOS account link and the
 * credits lifecycle. A person's own computer starts each, so a stub that
 * never starts anything cannot pass.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real role checks read this, so only the role decides what starts.
const env = vi.hoisted(() => ({ DORKOS_SERVER_ROLE: 'agent-computer' }));
vi.mock('../../env.js', () => ({ env }));
vi.mock('../../lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logError: (err: unknown) => ({ err }),
}));

const started = vi.hoisted(() => ({
  autostartOwnTunnel: vi.fn(async () => undefined),
  initOnStartup: vi.fn(async () => undefined),
  startCreditsLifecycle: vi.fn(),
  ensureCreditsClaudeRoot: vi.fn(),
  docDelivery: vi.fn(),
}));
const cloudLink = {
  initOnStartup: started.initOnStartup,
  setOnUnlink: vi.fn(),
  setOnNewLink: vi.fn(),
  getSummary: () => ({ linked: false }),
};
vi.mock('../../services/core/auth/cloud-link.js', () => ({ getCloudLinkManager: () => cloudLink }));
vi.mock('../../services/core/remote/remote-boot.js', () => ({
  autostartOwnTunnel: started.autostartOwnTunnel,
  currentRemoteBootPlan: () => ({}),
}));
vi.mock('../../services/core/cloud/credits-inference.js', () => ({
  startCreditsLifecycle: started.startCreditsLifecycle,
  revokeHeldCreditsToken: vi.fn(),
}));
vi.mock('../../services/runtimes/claude-code/credits-root.js', () => ({
  ensureCreditsClaudeRoot: started.ensureCreditsClaudeRoot,
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: () => undefined, onChange: () => () => {} },
}));
vi.mock('../../services/core/remote/live/managed-remote.js', () => ({
  managedRemoteCoordinator: { withdrawOnUnlink: vi.fn() },
}));
vi.mock('../../services/core/cloud/credits-runtimes.js', () => ({
  stopCodexCreditsTurns: vi.fn(),
  fillCreditsGapsOnNewLink: vi.fn(),
}));
vi.mock('../../services/runtimes/opencode/index.js', () => ({ openCodeServerManager: {} }));
vi.mock('../../services/core/cloud/v1-client.js', () => ({ readCloudAccountKey: vi.fn() }));
vi.mock('../../services/session/attachments/index.js', () => ({
  sweepSessionAttachments: vi.fn(async () => undefined),
  SESSION_ATTACHMENT_SWEEP_INTERVAL_MS: 60_000,
}));
vi.mock('../../lib/jittered-schedule.js', () => ({ scheduleJittered: () => ({ stop: vi.fn() }) }));
vi.mock('@dorkos/db', async (original) => ({
  ...(await original<typeof import('@dorkos/db')>()),
  takeDailySnapshot: vi.fn(async () => undefined),
  clearKeptSnapshotDetails: vi.fn(async () => undefined),
}));

const { startAfterListen } = await import('../steps/after-listen.js');
const { createTestDb } = await import('@dorkos/test-utils/db');
const { getRunRecord, installRunRecord, uninstallRunRecord } =
  await import('../../services/runs/index.js');
const { setChatReportBack } =
  await import('../../services/conversations/chat-messages/chat-message-current.js');
const { setRoomOutboxOwner } =
  await import('../../services/runs/effects/handlers/room-outboxes.js');
const { RelayDialer } = await import('../../services/core/session-relay/relay-dialer.js');
const { clearKeptSnapshotDetails, takeDailySnapshot } = await import('@dorkos/db');

const resolved = () => ({ catch: () => undefined, then: () => ({ catch: () => undefined }) });
/** Everything `startAfterListen` reads, as inert stubs. */
function built() {
  const sweeps = { sweepRetention: vi.fn(), sweepMetadata: vi.fn(), sweepPreparations: vi.fn() };
  return {
    backgroundWorkCutShort: [],
    roomStore: {},
    recoverAcceptedPrivateSessions: vi.fn(),
    db: {},
    backupsDir: '/tmp/backups',
    firstBoot: false,
    dorkHome: '/tmp/dork',
    connectorEventInbox: sweeps,
    connectorEventSessionSource: sweeps,
    connectorAuthenticationFlows: { expireAbandoned: vi.fn() },
    recoverConnectorEventDelivery: vi.fn(async () => undefined),
    connectorEventGrants: { recoverPending: resolved },
    connectorEventService: { recoverCleanup: resolved },
    connectorEventPull: { recover: resolved },
    managedConnectorAuthority: { recoverPending: resolved },
    connectorLifecycle: { finishOwedCleanups: resolved },
    managedUsageMirrors: { recover: resolved },
    PORT: 4242,
    docDeliveryRunner: { start: started.docDelivery },
  } as never;
}

let refs: Record<string, unknown> & { schedulerService: { start: ReturnType<typeof vi.fn> } };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  refs = { schedulerService: { start: vi.fn(async () => undefined) } };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('startAfterListen on an agent computer', () => {
  it('starts no scheduler, tunnel, account link or credits', async () => {
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    await startAfterListen(refs as never, built());
    expect(refs.schedulerService.start).not.toHaveBeenCalled();
    expect(started.autostartOwnTunnel).not.toHaveBeenCalled();
    expect(started.initOnStartup).not.toHaveBeenCalled();
    expect(started.startCreditsLifecycle).not.toHaveBeenCalled();
    // Its own agents' document work still runs.
    expect(started.docDelivery).toHaveBeenCalledTimes(1);
  });

  it('starts each of them on a person`s own computer', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    await startAfterListen(refs as never, built());
    expect(refs.schedulerService.start).toHaveBeenCalledTimes(1);
    expect(started.autostartOwnTunnel).toHaveBeenCalledTimes(1);
    expect(started.initOnStartup).toHaveBeenCalledTimes(1);
    expect(started.startCreditsLifecycle).toHaveBeenCalledTimes(1);
  });
});

describe('the outbox worker at startAfterListen', () => {
  it('starts before anything that can throw, so a failing step never leaves it stopped', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    installRunRecord(createTestDb(), { epoch: '01AFTERLISTENBOOT000000000' });
    try {
      refs.schedulerService.start.mockRejectedValueOnce(new Error('scheduler down'));
      await expect(startAfterListen(refs as never, built())).rejects.toThrow('scheduler down');
      expect(getRunRecord()?.worker.isRunning).toBe(true);
    } finally {
      uninstallRunRecord();
    }
  });
});

// DOR-3753: a saved report into a room's old chat is refused until the rooms link is wired, which
// `mountCoreRoutes` does before the server listens. So saved reports first resume here, at once,
// not in the earlier wiring step and not only on the health tick.
describe('saved spin-off reports at startAfterListen', () => {
  it('resume once, right away', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    const recoverPending = vi.fn(async () => undefined);
    setChatReportBack({ recoverPending, stop: vi.fn() } as never);
    try {
      const input = built() as { recoverAcceptedPrivateSessions: ReturnType<typeof vi.fn> };
      await startAfterListen(refs as never, input as never);
      expect(recoverPending).toHaveBeenCalledTimes(1);
      // The health tick's sweep is not what runs it first.
      expect(input.recoverAcceptedPrivateSessions).not.toHaveBeenCalled();
    } finally {
      setChatReportBack(undefined);
    }
  });
});

// DOR-5217: recovery's boot pass ends a dead boot's claimed report `interrupted` in its own write,
// so the report outbox's owner must be registered before recovery runs, not only before the worker.
describe('the report outbox owner at startAfterListen', () => {
  it('is registered before recovery takes a dead boot’s claimed report back', async () => {
    env.DORKOS_SERVER_ROLE = 'computer';
    installRunRecord(createTestDb(), { epoch: '01AFTERLISTENBOOT000000000' });
    const endGone = vi.fn();
    try {
      // A claimed report a dead boot held, its lease already run out.
      getRunRecord()!.effects.insertHeld(
        {
          kind: 'report_to_parent',
          key: 'report:filed',
          payload: { rowId: 'filed' },
          delivery: 'once',
          notAfter: Date.now() + 60_000,
        },
        '01DEADBOOTAAAAAAAAAAAAAAAA',
        -1
      );
      const input = {
        ...(built() as object),
        roomStore: { handoffOutbox: { reports: { endGone, get: vi.fn() } } },
      };
      await startAfterListen(refs as never, input as never);
      expect(endGone).toHaveBeenCalledWith('filed', 'interrupted', expect.any(Number));
      expect(getRunRecord()!.effects.byKey('report:filed')).toMatchObject({ state: 'unknown' });
    } finally {
      setRoomOutboxOwner('report_to_parent', undefined);
      uninstallRunRecord();
    }
  });
});

// Step W4: boot is one way in for an agent-computer pin's dial. It asks the dialer once, with
// nothing passed, so it reads the same facts as every other way in.
describe('the relay at startAfterListen', () => {
  it('asks the dialer to keep an agent-computer pin up, once, with no arguments', async () => {
    const keepUp = vi.spyOn(RelayDialer.prototype, 'keepUp');
    try {
      await startAfterListen(refs as never, built());
      expect(keepUp).toHaveBeenCalledTimes(1);
      expect(keepUp).toHaveBeenCalledWith();
    } finally {
      keepUp.mockRestore();
    }
  });
});

// The boot's daily snapshot scrubs its copy synchronously, a minute or more on a big install. Taken
// before listen() it read as a hung start to the desktop app, so it is taken here, once, after.
describe('the daily snapshot at startAfterListen', () => {
  it('is taken once, right away, on a server that holds data', async () => {
    const input = built() as { db: unknown };
    let finish = () => {};
    const snapshot = new Promise<undefined>((resolve) => {
      finish = () => resolve(undefined);
    });
    vi.mocked(takeDailySnapshot).mockReturnValueOnce(snapshot);
    await startAfterListen(refs as never, input as never);
    expect(takeDailySnapshot).toHaveBeenCalledTimes(1);
    expect(takeDailySnapshot).toHaveBeenCalledWith(input.db, '/tmp/backups', expect.anything());
    // The copies already kept are tidied after it, never beside it.
    expect(clearKeptSnapshotDetails).not.toHaveBeenCalled();
    finish();
    await snapshot;
    expect(clearKeptSnapshotDetails).toHaveBeenCalledWith('/tmp/backups', expect.anything());
  });

  it('is not taken on a first boot', async () => {
    await startAfterListen(refs as never, { ...(built() as object), firstBoot: true } as never);
    expect(takeDailySnapshot).not.toHaveBeenCalled();
    expect(clearKeptSnapshotDetails).not.toHaveBeenCalled();
  });
});
