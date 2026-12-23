import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Query } from '@anthropic-ai/claude-agent-sdk';
import { SessionStore } from '../session-store.js';
import { logger } from '../../../../../lib/logger.js';
import type { TranscriptReader } from '../transcript-reader.js';
import type { PendingInteraction } from '../../messaging/interaction-wait.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ forkSession: vi.fn() }));
vi.mock('../../../../../lib/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(logger.warn).mockClear();
});

/** The smallest automatic warm ceiling, so the soft size is 4 x 12 = 48 records. */
const WARM = 12;
const SOFT = 48;

function store(policy: ConstructorParameters<typeof SessionStore>[0] = {}) {
  return new SessionStore({ warmCeiling: () => WARM, ...policy });
}

function fullStore(policy: ConstructorParameters<typeof SessionStore>[0] = {}) {
  const s = store(policy);
  for (let n = 0; n < SOFT; n++) {
    s.ensureSession(`chat-${n}`, { permissionMode: 'default' });
    s.findSession(`chat-${n}`)!.lastActivity = n;
  }
  return s;
}

const reader = {
  hasTranscript: async () => ({ exists: false }),
} as unknown as TranscriptReader;

const parked = () =>
  ({ startedAt: 0, resolve: vi.fn(), reject: vi.fn() }) as unknown as PendingInteraction;

describe('session records never refuse a chat (DOR-5754)', () => {
  it('starts a new chat with 60+ busy records of every kind, and raises the leak alarm once', async () => {
    const background = new Set<string>();
    const s = store({ isHoldingWork: (id) => background.has(id) });
    for (let n = 0; n < 63; n++) {
      const id = `busy-${n}`;
      s.ensureSession(id, { permissionMode: 'default' });
      if (n % 3 === 0) s.findSession(id)!.activeQuery = {} as Query;
      else if (n % 3 === 1) s.findSession(id)!.pendingInteractions.set('ask', parked());
      else background.add(id);
    }
    await expect(s.ensureForMessage('room-turn', reader, '/throwaway')).resolves.toBeDefined();
    expect(s.findSession('room-turn')).toBeDefined();
    expect(s.sessionIdsWhere(() => true)).toHaveLength(64);
    for (let n = 0; n < 63; n++) expect(s.findSession(`busy-${n}`)).toBeDefined();
    expect(vi.mocked(logger.warn)).toHaveBeenCalledTimes(1);
    expect(s.getCapacity()).toMatchObject({
      busyRecords: 63,
      recordAlarmAt: SOFT,
      likelyLeak: true,
    });
  });

  it('clears the least recently used idle record at the soft size, aliases included', async () => {
    const s = fullStore();
    s.findSession('chat-0')!.lastActivity = Date.now();
    await s.rebindSdkSession('chat-1', 'sdk-oldest', 'chat-1');
    s.ensureSession('new-chat', { permissionMode: 'default' });
    expect(s.findSession('new-chat')).toBeDefined();
    expect(s.findSession('chat-0')).toBeDefined();
    expect(s.findSession('chat-1')).toBeUndefined();
    expect(s.findSession('sdk-oldest')).toBeUndefined();
    expect(s.sessionIdsWhere(() => true)).toHaveLength(SOFT);
  });

  it.each(['open', 'parked'] as const)('never clears the oldest %s turn', (kind) => {
    const s = fullStore();
    const kept = s.findSession('chat-0')!;
    if (kind === 'open') kept.activeQuery = {} as Query;
    else kept.pendingInteractions.set('ask', parked());
    s.ensureSession('new-chat', { permissionMode: 'default' });
    expect(s.findSession('chat-0')).toBe(kept);
    expect(s.findSession('chat-1')).toBeUndefined();
    expect(s.findSession('new-chat')).toBeDefined();
  });

  it('follows the warm ceiling read at each start, never below the smallest automatic one', () => {
    let ceiling = WARM;
    const s = fullStore({ warmCeiling: () => ceiling });
    ceiling = 20;
    s.ensureSession('new-chat', { permissionMode: 'default' });
    expect(s.sessionIdsWhere(() => true)).toHaveLength(SOFT + 1);
    expect(s.getCapacity()).toMatchObject({ size: 20, recordAlarmAt: 80, likelyLeak: false });
    ceiling = 1;
    expect(s.getCapacity()).toMatchObject({ size: 1, recordAlarmAt: SOFT });
  });

  it('keeps both of two locked starts when only one idle record is left', async () => {
    const locked = new Set(['new-a', 'new-b']);
    const s = fullStore({ isHoldingWork: (id) => locked.has(id) });
    for (let n = 1; n < SOFT; n++) s.findSession(`chat-${n}`)!.activeQuery = {} as Query;
    await Promise.all(['new-a', 'new-b'].map((id) => s.ensureForMessage(id, reader, '/throwaway')));
    expect(s.findSession('new-a')).toBeDefined();
    expect(s.findSession('new-b')).toBeDefined();
    expect(s.findSession('chat-0')).toBeUndefined();
  });

  it('lets an unlocked start clear another start’s fresh record, which is why callers lock first', async () => {
    const s = fullStore();
    for (let n = 1; n < SOFT; n++) s.findSession(`chat-${n}`)!.activeQuery = {} as Query;
    await Promise.all(['new-a', 'new-b'].map((id) => s.ensureForMessage(id, reader, '/throwaway')));
    expect(s.findSession('new-a')).toBeUndefined();
    expect(s.findSession('new-b')).toBeDefined();
  });
});

describe('capacity reporting and resource retirement', () => {
  it('reports the warm-process limit with its source and setting', () => {
    const s = fullStore({ liveProcesses: () => 3, warmCeilingSource: () => 'setting' });
    expect(s.getCapacity()).toEqual({
      runtime: 'claude-code',
      used: 3,
      size: WARM,
      sizedBy: 'setting',
      setting: 'runtimes.claudeCode.maxWarmProcesses',
      records: SOFT,
      busyRecords: 0,
      recordAlarmAt: SOFT,
      likelyLeak: false,
    });
  });

  it('resumes a cleared chat with its durable settings and transcript', async () => {
    const s = fullStore();
    s.configureSettings(
      {
        getSessionSettings: async () => ({ permissionMode: 'plan', model: 'chosen-model' }),
      } as never,
      'default'
    );
    s.ensureSession('new-chat', { permissionMode: 'default' });
    expect(s.findSession('chat-0')).toBeUndefined();
    const withTranscript = {
      hasTranscript: async () => ({ exists: true, root: '/throwaway/claude' }),
    } as unknown as TranscriptReader;
    const resumed = await s.ensureForMessage('chat-0', withTranscript, '/throwaway');
    expect(resumed).toMatchObject({
      permissionMode: 'plan',
      model: 'chosen-model',
      hasStarted: true,
      accountRoot: '/throwaway/claude',
    });
  });

  it('protects background work and retires every alias of the LRU idle record', async () => {
    const retired = vi.fn();
    const s = fullStore({ isHoldingWork: (id) => id === 'chat-0', onEvict: retired });
    await s.rebindSdkSession('chat-1', 'first-alias', 'chat-1');
    await s.rebindSdkSession('first-alias', 'second-alias', 'first-alias');
    s.ensureSession('new-chat', { permissionMode: 'default' });
    expect(retired).toHaveBeenCalledExactlyOnceWith(['chat-1', 'first-alias', 'second-alias']);
    expect(s.findSession('chat-0')).toBeDefined();
    expect(s.findSession('second-alias')).toBeUndefined();
    expect(s.getCapacity()).toMatchObject({ records: SOFT, busyRecords: 1 });
  });
});
