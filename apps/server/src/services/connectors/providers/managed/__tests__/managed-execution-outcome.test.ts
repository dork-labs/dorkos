/**
 * What an agent hears when an action's answer is lost: the real cloud client, over
 * a fetch that plays DorkOS's servers, on a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectorExternalAccountRef,
  ConnectorProviderInstanceId,
} from '@dorkos/shared/connector-provider';
import type { ConnectorOperationRevision } from '@dorkos/shared/connector-schemas';
import { CloudLinkManager } from '../../../../core/auth/cloud-link.js';
import { logger } from '../../../../../lib/logger.js';
import { ManagedCloudConnectorProvider } from '../managed-cloud.js';

const instanceId = 'managed:cloud' as ConnectorProviderInstanceId;
const PENDING = { state: 'pending', attemptId: 'attempt-1' };

function recorded(outcome: string) {
  return {
    state: 'recorded',
    receipt: {
      version: 1,
      receiptId: 'receipt-1',
      logicalOperationId: 'logical-1',
      attemptId: 'attempt-1',
      attemptIndex: 1,
      outcome,
      completedAt: '2026-09-06T00:00:01.000Z',
      recordedAt: '2026-09-06T00:00:02.000Z',
    },
  };
}

/** Headers at once, then a body that never comes: reading it fails when the time limit runs out. */
function stalledBody(signal: AbortSignal): Response {
  const body = new ReadableStream({
    start: (controller) =>
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true }),
  });
  return new Response(body, { status: 200 });
}

let sends: number;
let asks: number;

const PAID_READ = {
  toolkit: 'apify',
  operationSlug: 'APIFY_RUN_ACTOR',
  capabilityClassification: 'read',
} as const;

/**
 * Run one action whose answer is lost; the n-th ask for its receipt gets the n-th answer.
 * With `answer`, that comes back instead of nothing.
 */
async function runWithLostAnswer(
  action: Partial<ConnectorOperationRevision>,
  receipts: readonly (object | number)[],
  answer?: object
) {
  const manager = new CloudLinkManager({
    config: {
      getToken: () => 'linked-token',
      getAccountLabel: () => null,
      getPreviousLinkProof: () => null,
      getKeptName: () => ({ storedName: null, storedNameChosen: false }),
      save: vi.fn(),
      setAccountLabel: vi.fn(),
      clear: vi.fn(),
    },
    fetchImpl: async (_url, init) => {
      if (init?.method === 'POST') {
        sends += 1;
        return answer
          ? new Response(JSON.stringify(answer), { status: 200 })
          : stalledBody(init.signal!);
      }
      const receipt = receipts[Math.min(asks, receipts.length - 1)]!;
      asks += 1;
      return typeof receipt === 'number'
        ? new Response('{}', { status: receipt })
        : new Response(JSON.stringify(receipt), { status: 200 });
    },
  });
  const provider = new ManagedCloudConnectorProvider({
    instanceId,
    cloud: manager,
    executionContext: () => ({
      hostedRevisionId: '11111111-1111-4111-8111-111111111111',
      agentId: 'agent-a',
      attemptIndex: 1,
      grantScopeVersion: 4,
      attribution: { surface: 'mcp', actorKind: 'agent', actorId: 'agent-a', sessionId: 's-a' },
    }),
  });
  const result = provider.execute({
    externalAccountRef: 'managed-account-1' as ConnectorExternalAccountRef,
    operation: {
      id: 'revision-1',
      providerInstanceId: instanceId,
      toolkit: 'gmail',
      operationSlug: 'gmail.send',
      toolkitVersion: '2026-09-01',
      schemaHash: 'v1',
      capabilityClassification: 'write',
      retryPolicy: 'never',
      inputSchema: {},
      discoveredAt: '2026-09-06T00:00:00.000Z',
      ...action,
    },
    arguments: { body: 'PRIVATE_WORDS' },
    logicalOperationId: 'logical-1',
    attemptId: 'attempt-1',
    signal: new AbortController().signal,
    authorizeDispatch: () => true,
  });
  await vi.advanceTimersByTimeAsync(30_000);
  return result;
}

describe('an action whose answer was lost', () => {
  beforeEach(() => {
    sends = 0;
    asks = 0;
    vi.useFakeTimers();
    // The platform's own timeout ignores the fake clock.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(new DOMException('Timed out.', 'TimeoutError')), ms);
      return limit.signal;
    });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['had finished', [recorded('success')], 1],
    ['had not begun, then ran', [404, PENDING, 503, recorded('success')], 4],
  ])('says a write ran when it %s, and sends it once', async (_when, receipts, expectedAsks) => {
    await expect(runWithLostAnswer({}, receipts)).resolves.toEqual({
      status: 'success',
      data: { note: expect.stringContaining('Don’t run it again') },
    });
    expect(sends).toBe(1);
    expect(asks).toBe(expectedAsks);
  });

  it.each([
    ['no receipt can be read', 503],
    ['the action never ends', PENDING],
  ])('says nobody knows when %s, and still sends a write once', async (_why, answer) => {
    await expect(runWithLostAnswer({}, [answer])).resolves.toMatchObject({
      status: 'outcome_unknown',
      code: 'MANAGED_EXECUTION_OUTCOME_UNKNOWN',
    });
    expect(sends).toBe(1);
    expect(asks).toBeGreaterThan(5);
  });

  it('never believes a receipt for another attempt', async () => {
    const other = recorded('success');
    other.receipt.attemptId = 'attempt-2';
    await expect(runWithLostAnswer({}, [other])).resolves.toMatchObject({
      status: 'outcome_unknown',
      code: 'MANAGED_RECEIPT_IDENTITY_MISMATCH',
    });
  });

  it('says a write failed when its receipt does', async () => {
    await expect(runWithLostAnswer({}, [recorded('error')])).resolves.toMatchObject({
      status: 'error',
      code: 'RESULT_NOT_RETAINED',
      retryable: false,
    });
  });

  it('says a read may be tried again', async () => {
    const read = { operationSlug: 'gmail.list', capabilityClassification: 'read' } as const;
    await expect(runWithLostAnswer(read, [recorded('success')])).resolves.toMatchObject({
      status: 'error',
      code: 'MANAGED_READ_FAILED',
      retryable: true,
    });
    expect([sends, asks]).toEqual([1, 0]);
  });

  it('never invites a second run of a read that costs money', async () => {
    await expect(runWithLostAnswer(PAID_READ, [recorded('success')])).resolves.toMatchObject({
      status: 'error',
      message: expect.stringContaining('may cost money'),
      retryable: false,
    });
  });

  it.each([
    ['its receipt says it failed', recorded('error'), { status: 'error', retryable: false }],
    ['no receipt comes', 503, { status: 'outcome_unknown' }],
  ])('says to ask before paying again when %s', async (_why, receipt, expected) => {
    await expect(runWithLostAnswer(PAID_READ, [receipt])).resolves.toMatchObject({
      ...expected,
      message: expect.stringContaining('ask the person first'),
    });
    expect(sends).toBe(1);
  });

  it.each([
    ['costs money', PAID_READ, false, 'ask the person first'],
    ['is free', { ...PAID_READ, toolkit: 'gmail', operationSlug: 'gmail.list' }, true, 'safe'],
  ])('reads a hosted “try again” by whether the read %s', async (_what, read, retryable, words) => {
    const answer = {
      state: 'completed',
      receipt: recorded('error').receipt,
      result: {
        status: 'error',
        code: 'PROVIDER_READ_FAILED',
        message: 'The service did not answer the read. It is safe to try again.',
        retryable: true,
      },
    };
    await expect(runWithLostAnswer(read, [], answer)).resolves.toMatchObject({
      status: 'error',
      message: expect.stringContaining(words),
      retryable,
    });
  });

  it('leaves a paid read that never ran as it is', async () => {
    await expect(runWithLostAnswer(PAID_READ, [recorded('cancelled')])).resolves.toMatchObject({
      message: 'This action didn’t run.',
    });
  });

  it('logs a time limit as one, without what was sent', async () => {
    await runWithLostAnswer({}, [recorded('success')]);
    expect(logger.warn).toHaveBeenCalledWith(
      '[CloudLink] Managed cloud request refused',
      expect.objectContaining({
        kind: 'execution',
        code: 'network_error',
        timedOut: true,
        errorName: 'TimeoutError',
      })
    );
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('PRIVATE_WORDS');
  });
});
