/** Lost native permission replies must never become new approvals (DOR-3414). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorTurnLeaseManager } from '../../mcp/connector-turn-lease.js';
import { INTERRUPT_ACK_TIMEOUT_MS } from '../../runtime-constants.js';
import {
  assistantMessage,
  messageUpdated,
  partUpdated,
  toolPart,
  taskToolInput,
  taskToolMetadata,
  taskToolPart,
  toolStateRunning,
  permissionAsked,
  permissionRequest,
} from '../opencode-sse-fixtures.js';
import { toolTurnFixture } from './fixture.js';

let fixture: Awaited<ReturnType<typeof toolTurnFixture>> | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await fixture?.close();
  fixture = undefined;
  vi.restoreAllMocks();
});

async function fullTurn(runsOnCredits?: () => boolean) {
  const f = (fixture = await toolTurnFixture('desk', runsOnCredits));
  f.runtime.ensureSession('s1', { cwd: f.desk, permissionMode: 'bypassPermissions' });
  const run = await f.start();
  const facts = (await f.caller()).read();
  const id = await f.nativeId();
  const ask = () =>
    f.sidecar.emit(
      permissionAsked(
        permissionRequest(id, {
          id: 'ask',
          permission: 'bash',
          metadata: { command: 'printf owned' },
        })
      )
    );
  const {
    postSessionIdPermissionsPermissionId: reply,
    session: { abort },
  } = f.sidecar.client;
  const expectNoCard = () => {
    expect(reply).toHaveBeenCalledTimes(1);
    expect(run.events.some((event) => event.type === 'approval_required')).toBe(false);
    expect(f.runtime.approveTool('s1', 'ask', true)).toBe(false);
  };
  return { f, run, facts, id, ask, reply, abort, expectNoCard };
}

describe('OpenCode automatic permission replies', () => {
  it('keeps the running turn in charge while another send waits for its lease', async () => {
    const { f, run, ask, reply, expectNoCard } = await fullTurn();
    const waiting = vi.spyOn(ConnectorTurnLeaseManager.prototype, 'acquire');
    const next = f.start();
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
    ask();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
    expectNoCard();
    expect(f.sidecar.client.session.promptAsync).toHaveBeenCalledOnce();
    await f.finish();
    await run.finished;
    const successor = await next;
    await f.finish();
    await successor.finished;
  });

  it('answers on the original sidecar after a change to the next turn’s billing preference', async () => {
    let credits = false;
    const { f, run, id, ask, reply, expectNoCard } = await fullTurn(() => credits);
    credits = true;
    ask();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
    expectNoCard();
    const child = 'ses_owned_child';
    f.sidecar.emit(messageUpdated(assistantMessage(id)));
    f.sidecar.emit(
      partUpdated(
        taskToolPart(
          id,
          'child-job',
          toolStateRunning(taskToolInput()),
          taskToolMetadata(child, id)
        )
      )
    );
    await vi.waitFor(() =>
      expect(run.events.some((e) => e.type === 'background_task_started')).toBe(true)
    );
    f.sidecar.emit(
      partUpdated(
        toolPart(child, 'find', 'grep', toolStateRunning({ pattern: 'note', path: f.desk }))
      )
    );
    f.sidecar.emit(
      permissionAsked(
        permissionRequest(child, {
          id: 'search',
          permission: 'grep',
          callID: 'find',
          patterns: ['note'],
          metadata: {},
        })
      )
    );
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { id: child, permissionID: 'search' },
          body: { response: 'once' },
        })
      )
    );
    await f.finish();
    await run.finished;
  });

  it('requests a single stop on a negative acknowledgement and reports the uncertain result', async () => {
    const { run, id, ask, reply, abort, expectNoCard } = await fullTurn();
    reply.mockResolvedValueOnce({ data: false });
    ask();
    await run.finished;
    expectNoCard();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledWith(expect.objectContaining({ path: { id } }));
    expect(run.events.find((event) => event.type === 'error')).toMatchObject({
      data: {
        code: 'permission_reply_unconfirmed',
        message: expect.stringContaining('accepted Stop'),
      },
    });
    expect(run.events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('bounds a silent SDK and keeps the turn open after an unconfirmed stop until native idle', async () => {
    const { f, run, facts, ask, reply, abort, expectNoCard } = await fullTurn();
    reply.mockImplementationOnce(() => new Promise<never>(() => undefined));
    abort.mockResolvedValueOnce({ data: false });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    ask();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(INTERRUPT_ACK_TIMEOUT_MS);
    vi.useRealTimers();
    await vi.waitFor(() =>
      expect(run.events.find((event) => event.type === 'error')).toMatchObject({
        data: {
          code: 'permission_reply_unconfirmed',
          message: expect.stringContaining('still running'),
        },
      })
    );
    expectNoCard();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(facts.signal.aborted).toBe(true);
    expect(f.runtime.isTurnOpen('s1')).toBe(true);
    // Stop was declined. The sidecar can send a new ask, but the first
    // permission's outcome is unknown and must never be tried again.
    ask();
    const id = await f.nativeId();
    f.sidecar.emit(
      permissionAsked(
        permissionRequest(id, {
          id: 'late',
          permission: 'bash',
          metadata: { command: 'printf late' },
        })
      )
    );
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { id, permissionID: 'late' },
          body: { response: 'reject' },
          signal: expect.objectContaining({ aborted: false }),
        })
      )
    );
    expect(reply).toHaveBeenCalledTimes(2);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(run.events.some((event) => event.type === 'done')).toBe(false);
    await f.finish();
    await run.finished;
    expect(run.events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('does not stop a session whose native turn ended before the reply failed', async () => {
    const { f, run, facts, ask, reply, abort, expectNoCard } = await fullTurn();
    let fail!: (err: Error) => void;
    reply.mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          fail = reject;
        })
    );
    ask();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
    await f.finish();
    await vi.waitFor(() => expect(facts.signal.aborted).toBe(true));
    fail(new Error('lost reply'));
    await run.finished;
    expectNoCard();
    expect(abort).not.toHaveBeenCalled();
    expect(run.events.find((event) => event.type === 'error')).toMatchObject({
      data: {
        code: 'permission_reply_unconfirmed',
        message: expect.not.stringContaining('still running'),
      },
    });
  });
});
