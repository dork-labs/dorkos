import { describe, expect, it, vi } from 'vitest';
import {
  answered,
  chat,
  inner,
  record,
  useHandOverNow,
} from '../../services/runs/__tests__/hand-over-now.fixture.js';
import { carriedStartOf } from '../../services/runs/recovery/continue-after-restart.js';
import { handOverChatBox } from '../session-chat-box.js';
import { queuedMessageControl } from '../session-queue-handler.js';
import { getMessageQueueStore } from '../../services/session/message-queue-store.js';
import { recordTurnLevels } from '../../services/core/turn-power/turn-levels.js';
import { CODEX_APP_SERVER_CAPABILITIES } from '../../services/runtimes/codex/runtime-constants.js';
import { ceilingMayJoin } from '../../services/session/message-dispatcher/held-to-default.js';
import { helperLaunch } from '../session-send-message.js';

const person = { launcher: { kind: 'person' } } as const;
const request = { content: '/codex-helpers Delegate a review.', disposition: 'steer' } as const;
const limit = { asks: 'when-risky', reach: 'workspace' };

describe('a protected helper request', () => {
  useHandOverNow('codex');

  it('keeps the limit before competing first sends have settled the runtime', async () => {
    const launch = await helperLaunch(
      crypto.randomUUID(),
      { ...request, create: true, runtime: 'opencode' },
      person
    );
    expect(launch.permissionCeiling).toEqual(limit);
  });

  it('refuses an edit that asks for helpers without changing the saved launch', async () => {
    const sessionId = chat();
    const store = getMessageQueueStore()!;
    const row = store.enqueue({ sessionId, content: 'Original', clientId: 'web' });
    const control = queuedMessageControl(undefined, () => true);
    const result = await control.update(sessionId, row.id, { content: request.content }, false);
    expect(result).toMatchObject({
      refused: { status: 409, detail: expect.stringContaining('new message') },
    });
    expect(store.get(row.id)?.content).toBe('Original');
  });

  it('preserves the original request on retry and the limit on restart before a helper starts', async () => {
    const id = chat();
    const launch = await helperLaunch(id, { ...request, runtime: 'opencode' }, person);
    inner.getCapabilities.mockReturnValue({
      ...inner.getCapabilities(),
      ...CODEX_APP_SERVER_CAPABILITIES,
    });
    // On this turn an ordinary steer at the same ceiling can land.
    const running = recordTurnLevels(inner, () => 'acceptEdits');
    for await (const _event of running.sendMessage(id, 'First')) break;
    expect(ceilingMayJoin(inner, id, 'steer', launch.permissionCeiling)).toBe(true);
    const result = await handOverChatBox(
      {
        handOver: (start) => record.handOver(start),
        port: () => record.port,
      },
      {
        request,
        sessionId: id,
        launch,
        origin: { kind: 'interactive' },
        clientId: 'web-7d1c2f00-0000-4000-8000-000000000001',
        workspaceCaller: { trusted: true },
        sender: { accepted: () => undefined },
        meshCore: undefined,
      }
    );
    expect(result).toMatchObject({
      outcome: {
        requested: 'steer',
        applied: 'queue',
        degradedBecause: 'not-steerable',
      },
    });
    expect(inner.deliverIntoTurn).not.toHaveBeenCalled();
    const [run] = record.store.listForChat(id);
    expect(carriedStartOf(run!, record.effects).permissionCeiling).toEqual(limit);
    await vi.waitFor(() => expect(answered).toEqual(['First', request.content]));
  });

  it('recognizes uploads and keeps the stricter network limit', async () => {
    const content =
      'Please read the following uploaded file(s):\n- example.png\n\n' + request.content;
    const launch = await helperLaunch(
      chat(),
      { content },
      { ...person, permissionCeiling: 'runtime-default' }
    );
    expect(launch.permissionCeiling).toEqual(['runtime-default', limit]);
  });

  it('leaves context, other commands and agent messages alone', async () => {
    const id = chat();
    expect(await helperLaunch(id, { ...request, disposition: 'stage' }, person)).toBe(person);
    expect(await helperLaunch(id, { content: '/codex-helpers-extra review' }, person)).toBe(person);
    const agent = { launcher: { kind: 'agent', agentPath: '/test' } } as const;
    expect(await helperLaunch(id, request, agent)).toBe(agent);
  });
});

describe('a different runtime', () => {
  useHandOverNow();
  it('ignores a Codex hint when another runtime owns the chat', async () => {
    expect(await helperLaunch(chat(), { ...request, runtime: 'codex' }, person)).toBe(person);
  });
});
