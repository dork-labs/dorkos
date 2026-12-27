import { isolatedRequiredLaunchOwner } from './required-launch-fixture.js';
import {
  noteCredentialsUnreadable,
  resetCredentialReadHealth,
} from '../../tooling/credential-read-health.js';
import { INIT_TIMEOUT_MS } from '../../sessions/session-pump-contract.js';
/**
 * What `executeSdkQuery` tells the person about a turn it cannot run as asked: the
 * Auto-mode guard at the SDK-options seam, and the catch-all error classification.
 * One setup for both; the mapper stays inert, as neither reads mapped output.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeSdkQuery, type MessageSenderOpts } from '../message-sender.js';
import type { AgentSession } from '../../agent-types.js';
import type { StreamEvent } from '@dorkos/shared/types';
import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';

const requiredLaunches = isolatedRequiredLaunchOwner();

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: vi.fn(),
}));
vi.mock('../context-builder.js', () => ({
  buildSystemPromptAppend: vi
    .fn()
    .mockResolvedValue({ text: '<env>mock</env>', stable: '<env>mock</env>' }),
  renderContextEntry: vi.fn((entry: { kind: string }) => `<${entry.kind}>mock</${entry.kind}>`),
}));
vi.mock('../../../../../lib/boundary.js', () => ({
  validateBoundary: vi.fn().mockResolvedValue('/mock/project'),
  validateBoundaryOrDorkHome: vi.fn().mockResolvedValue('/mock/project'),
}));
vi.mock('../../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../../relay/relay-state.js', () => ({
  isRelayEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../tasks/task-state.js', () => ({
  isTasksEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(undefined) },
}));
vi.mock('../../../../core/credential-env.js', () => ({
  resolveClaudeCredentialEnv: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../sdk/context-usage.js', () => ({
  fetchContextBreakdown: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../sdk/sdk-event-mapper.js', () => ({
  mapSdkMessage: vi.fn(async function* () {}),
}));

function baseSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sdkSessionId: 'sdk-1',
    lastActivity: Date.now(),
    permissionMode: 'default',
    hasStarted: false,
    pendingInteractions: new Map(),
    eventQueue: [],
    ...overrides,
  };
}

const makeSession = baseSession;

function makeOpts(overrides: Partial<MessageSenderOpts> = {}): MessageSenderOpts {
  return {
    cwd: '/mock/project',
    requiredLaunches,
    onSdkSessionRebind: async () => {},
    ...overrides,
  };
}

/** Drive one turn whose SDK stream throws `error`, collecting yielded events. */
async function runThrowingTurn(error: Error, session = makeSession()): Promise<StreamEvent[]> {
  vi.mocked(query).mockImplementation(
    () =>
      ({
        // eslint-disable-next-line require-yield -- the stream throws before any yield
        [Symbol.asyncIterator]: async function* (): AsyncGenerator<never> {
          throw error;
        },
      }) as unknown as ReturnType<typeof query>
  );
  const events: StreamEvent[] = [];
  for await (const event of executeSdkQuery('s1', 'hello', session, makeOpts())) {
    events.push(event);
  }
  return events;
}

/** The `data` payload of the single emitted `error` event. */
function errorData(events: StreamEvent[]): Record<string, unknown> {
  const error = events.find((e) => e.type === 'error');
  return error?.data as Record<string, unknown>;
}

/** The turn-completion `result` SDK message. */
function resultMsg(): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    uuid: 'result-uuid',
    session_id: 'sdk-1',
    is_error: false,
  } as unknown as SDKMessage;
}

/** Drive one turn, returning the SDK `Options` and every yielded StreamEvent. */
async function runTurn(
  session: AgentSession,
  opts: Partial<MessageSenderOpts>
): Promise<{ options: Options; events: StreamEvent[] }> {
  let capturedOptions: Options | undefined;
  vi.mocked(query).mockImplementation((args) => {
    capturedOptions = args.options;
    return {
      [Symbol.asyncIterator]: async function* () {
        yield resultMsg();
      },
    } as unknown as ReturnType<typeof query>;
  });
  const events: StreamEvent[] = [];
  const messageOpts: MessageSenderOpts = {
    cwd: '/mock/project',
    requiredLaunches,
    onSdkSessionRebind: async () => {},
    ...opts,
  };
  for await (const event of executeSdkQuery('s1', 'hello', session, messageOpts)) {
    events.push(event);
  }
  return { options: capturedOptions!, events };
}

/**
 * Auto-mode guard at the SDK-options seam.
 *
 * `permissionMode: 'auto'` is only accepted by models that report
 * `supportsAutoMode`; anything else makes the SDK reject the query with a 400.
 * The model-capability cache can legitimately be cold (fresh process, expired
 * 24h TTL), which reports "unknown" rather than "unsupported" — and a send must
 * survive that. These tests pin the two things that must hold on the uncertain
 * path: the SDK is handed `default`, and the operator's stored `auto` choice is
 * left alone so it resumes as soon as the capability loads.
 */
describe('executeSdkQuery — auto-mode guard', () => {
  const makeSession = (overrides: Partial<AgentSession> = {}) =>
    baseSession({ permissionMode: 'auto', ...overrides });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends default when auto support is UNKNOWN, without claiming auto is unavailable', async () => {
    const session = makeSession();

    const { options, events } = await runTurn(session, { modelSupportsAutoMode: undefined });

    expect(options.permissionMode).toBe('default');
    // This branch also fires permanently for a model id the cache never learns,
    // so the explanation must not assert something nobody established.
    expect(events).toContainEqual({
      type: 'system_status',
      data: {
        message: "Couldn't confirm Auto mode works on this model — running this turn in Default.",
      },
    });
    // The operator's choice survives the downgrade: Auto returns for free once
    // the model capability loads.
    expect(session.permissionMode).toBe('auto');
  });

  it('sends default and states the fact when the model explicitly lacks auto', async () => {
    const session = makeSession();

    const { options, events } = await runTurn(session, { modelSupportsAutoMode: false });

    expect(options.permissionMode).toBe('default');
    expect(events).toContainEqual({
      type: 'system_status',
      data: { message: "Auto mode isn't available on this model — using Default instead." },
    });
    expect(session.permissionMode).toBe('auto');
  });

  it('sends auto untouched (and stays quiet) when the model supports it', async () => {
    const session = makeSession();

    const { options, events } = await runTurn(session, { modelSupportsAutoMode: true });

    expect(options.permissionMode).toBe('auto');
    expect(events.some((event) => event.type === 'system_status')).toBe(false);
  });
});

describe('executeSdkQuery — records which model Auto was confirmed for', () => {
  const makeSession = (overrides: Partial<AgentSession> = {}) =>
    baseSession({ permissionMode: 'auto', ...overrides });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // `session_start` reads this to tell the mode a turn REALLY runs at from the
  // stored choice (spec `inherited-start-permission`).
  it('records nothing when Auto support is unknown or absent', async () => {
    for (const modelSupportsAutoMode of [undefined, false]) {
      const session = makeSession({ model: 'opus', autoModeConfirmedFor: 'opus' });
      await runTurn(session, { modelSupportsAutoMode });
      expect(session.autoModeConfirmedFor).toBeUndefined();
    }
  });

  it('records the model when Auto is confirmed for it', async () => {
    const session = makeSession({ model: 'opus' });
    await runTurn(session, { modelSupportsAutoMode: true });
    expect(session.autoModeConfirmedFor).toBe('opus');
  });
});

/**
 * Catch-all error classification in `executeSdkQuery`.
 *
 * A pre-stream credential failure (the classic first-run "not signed in" case)
 * throws out of the SDK query before any typed error event reaches the mappers.
 * The catch-all must classify that raw thrown message: an auth failure earns the
 * `auth_error` category (so the client offers "Fix sign-in"), while an ordinary
 * failure stays `execution_error`. The raw message must always survive in
 * `details` so nothing is hidden from the user.
 */
describe('executeSdkQuery — catch-all error classification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCredentialReadHealth();
  });

  afterEach(() => {
    resetCredentialReadHealth();
    vi.useRealTimers();
  });

  it('reports an unreadable sign-in only when a sign-in read is known to have hung (DOR-3670)', async () => {
    vi.useFakeTimers();
    const root = '/mock/account';
    noteCredentialsUnreadable(root);
    const close = vi.fn();
    vi.mocked(query).mockReturnValue({
      close,
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
    } as unknown as ReturnType<typeof query>);
    const events: StreamEvent[] = [];
    const consuming = (async () => {
      for await (const event of executeSdkQuery(
        'hung',
        'hello',
        makeSession({ accountRoot: root }),
        makeOpts()
      ))
        events.push(event);
    })();
    // The launch reads real files, so the fake clock alone does not carry it to the SDK.
    await vi.waitFor(() => expect(query).toHaveBeenCalled(), { interval: 1 });
    await vi.advanceTimersByTimeAsync(INIT_TIMEOUT_MS);
    await consuming;
    expect(close).toHaveBeenCalledOnce();
    expect(errorData(events)).toMatchObject({
      code: 'credentials_unreadable',
      category: 'execution_error',
      message: "Agents can't read their sign-in. Check this Mac for a password prompt.",
    });
  });

  it('classifies a thrown pre-stream auth failure as auth_error and keeps the raw message in details', async () => {
    const events = await runThrowingTurn(
      new Error('API Error: 401 OAuth access token has been revoked.')
    );

    const data = errorData(events);
    expect(data.category).toBe('auth_error');
    expect(data.details).toContain('OAuth access token has been revoked');
  });

  it('leaves an ordinary thrown failure as execution_error', async () => {
    const events = await runThrowingTurn(new Error('spawn claude ENOENT'));

    const data = errorData(events);
    expect(data.category).toBe('execution_error');
    expect(data.details).toContain('ENOENT');
  });
});
