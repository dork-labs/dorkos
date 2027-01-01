import type { InferenceToken } from '@dork-labs/cloud-api';
import { randomUUID } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { eq, sessionMetadata } from '@dorkos/db';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { expect, it, vi } from 'vitest';
import { configManager } from '../../../../core/config-manager.js';
import { RuntimeRegistry } from '../../../../core/runtime-registry.js';
import { ClaudeCodeRuntime } from '../../claude-code-runtime.js';
import { modelStart } from '../../sessions/__tests__/first-model-response.cases.js';
import { __setCreditsStateForTests } from '../../../../core/cloud/credits-inference.js';
import { FakeCli } from '../../sessions/__tests__/fake-persistent-cli.js';

const served = 'claude-sonnet-wire';
const suggested = 'md_suggested';

async function collect(stream: AsyncGenerator<StreamEvent>) {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** Exercise the real settings writer and dispatch with the credits suite's scripted catalog. */
export function creditsChoiceCases(
  setCatalog: () => void,
  token: InferenceToken,
  now: () => number
) {
  function start(model: string | null, persistent = false, pending = false) {
    setCatalog();
    let current = true;
    __setCreditsStateForTests({ token, now, isCurrent: () => current });
    const get = vi.mocked(configManager.get);
    const original = get.getMockImplementation();
    get.mockImplementation(((key: string) =>
      key === 'runtimes' ? { claudeCode: { persistentSession: persistent } } : undefined) as never);
    const db = createTestDb();
    const cli = new FakeCli();
    const id = randomUUID();
    cli.nextSdkSessionId = id;
    vi.mocked(query).mockImplementation(cli.query as unknown as typeof query);
    const port = new RuntimeRegistry();
    port.setDb(db);
    const runtime = new ClaudeCodeRuntime(process.env.DORK_HOME!, '/mock/project');
    runtime.setSessionSettings(port);
    db.insert(sessionMetadata)
      .values({
        sessionId: id,
        runtime: 'claude-code',
        model,
        modelLaunchState: pending ? 'pending-v1' : 'established-v1',
        createdAt: '2026-01-01T00:00:00.000Z',
      })
      .run();
    return {
      cli,
      relink() {
        current = false;
        __setCreditsStateForTests({ token: { ...token, tokenId: 'different-link' }, now });
      },
      send: (override?: string) =>
        runtime.sendMessage(id, 'hello', {
          cwd: '/mock/project',
          accountHint: CREDITS_ACCOUNT_ID,
          ...(override ? { model: override } : {}),
        }),
      choose: (value: string) => runtime.updateSession(id, { model: value }),
      async mergeOwner() {
        const previous = randomUUID();
        db.insert(sessionMetadata)
          .values({
            sessionId: previous,
            runtime: 'claude-code',
            model: suggested,
            agentPath: '/mock/project',
            createdAt: '2026-01-01T00:00:00.000Z',
          })
          .run();
        await port.rekeySessionSettings(previous, id);
      },
      saved: () => db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get(),
      close() {
        for (const live of cli.processes) live.endStream();
        db.$client.close();
        if (original) get.mockImplementation(original);
        else get.mockReturnValue(undefined as never);
      },
    };
  }

  it.each([
    [false, served, 'exact'],
    [true, served, 'resume'],
    [false, 'opus', 'substitution'],
    [true, 'opus', 'substitution'],
    [false, null, 'suggested'],
    [false, served, 'lost link'],
    [true, served, 'lost link'],
    [true, served, 'before init'],
    [false, served, 'wrapped abort'],
    [false, 'opus', 'late unlink'],
    [true, served, 'late edit'],
    [false, served, 'equal override'],
  ] as const)(
    'attributes a credits reply (persistent %s, choice %s, %s)',
    async (persistent, model, scenario) => {
      const fx = start(model, persistent, true);
      try {
        const expected = model === served ? served : suggested;
        const temporary = scenario === 'equal override';
        const chatId = fx.saved()!.sessionId;
        fx.cli.deferNextInit = true;
        const finished = collect(fx.send(temporary ? served : undefined));
        await vi.waitFor(() => expect(fx.cli.launches).toBe(1));
        const live = fx.cli.latest!;
        live.goSilent();
        expect(live.options.model).toBe(expected);
        expect(fx.saved()).toMatchObject({
          model: model === null ? null : expected,
          modelLaunchState: 'pending-v1',
        });
        const lost = ['lost link', 'before init', 'wrapped abort'].includes(scenario);
        if (lost) __setCreditsStateForTests({ token: null });
        if (scenario === 'wrapped abort') {
          const crash = live.crash.bind(live);
          vi.spyOn(live, 'crash').mockImplementation(() =>
            crash(new Error('Claude Code process aborted by user'))
          );
        }
        live.reportReady(scenario !== 'before init');
        if (lost) {
          const refused = await finished;
          if (scenario === 'before init') expect(live.ended).toBe(true);
          expect(refused.filter((event) => event.type === 'error')).toMatchObject([
            { data: { code: 'credits_unavailable' } },
          ]);
          expect(live.received).toHaveLength(0);
          expect(fx.saved()?.modelLaunchState).toBe('pending-v1');
          return;
        }
        await vi.waitFor(() => expect(live.received).toHaveLength(1));
        let messageId = live.received[0]!;
        if (temporary) {
          live.closeEmpty(messageId);
          await finished;
          expect(fx.saved()?.modelLaunchState).toBe('pending-v1');
          return;
        }
        expect(fx.saved()?.modelLaunchState).toBe('attempted-v1');
        let reply = finished;
        if (persistent) {
          live.closeEmpty(messageId);
          await finished;
          reply = collect(fx.send());
          await vi.waitFor(() => expect(live.received).toHaveLength(2));
          expect(fx.cli.launches).toBe(1);
          messageId = live.received[1]!;
        }
        if (scenario === 'late unlink') __setCreditsStateForTests({ token: null });
        if (scenario === 'late edit') await fx.choose('new-choice');
        const frame = modelStart(chatId, messageId);
        if (frame.event.type !== 'message_start') throw new Error('Missing SDK response');
        frame.event.message.model = expected;
        live.emit(frame);
        live.closeEmpty(messageId);
        await reply;
        expect(fx.saved()?.modelLaunchState).toBe(
          scenario.startsWith('late') ? 'attempted-v1' : 'established-v1'
        );
      } finally {
        fx.close();
      }
    }
  );

  it.each(['same account', 'replacement', 'relinked'] as const)(
    'keeps a pending chat on credits through a rejected SDK resume (%s)',
    async (scenario) => {
      const fx = start(scenario === 'replacement' ? 'opus' : served, false, true);
      try {
        await collect(fx.send(served));
        expect(fx.saved()?.modelLaunchState).toBe('pending-v1');
        fx.cli.deferNextInit = true;
        const finished = collect(fx.send());
        await vi.waitFor(() => expect(fx.cli.launches).toBe(2));
        const stale = fx.cli.latest!;
        expect(stale.options.resume).toBe(fx.saved()?.sessionId);
        stale.goSilent();
        stale.reportReady();
        await vi.waitFor(() => expect(stale.received).toHaveLength(1));
        if (scenario === 'relinked') fx.relink();
        stale.crash(new Error('Session not found'));
        const events = await finished;
        if (scenario === 'relinked') {
          expect(events.filter((e) => e.type === 'error')).toMatchObject([
            { data: { code: 'credits_unavailable' } },
          ]);
          expect(fx.cli.launches).toBe(2);
          return;
        }
        expect(fx.cli.launches).toBe(3);
        expect(fx.cli.latest?.received).toHaveLength(1);
        expect(fx.cli.latest?.options.resume).toBeUndefined();
        expect(fx.cli.latest?.options.env?.ANTHROPIC_BASE_URL).toBe(
          stale.options.env?.ANTHROPIC_BASE_URL
        );
        expect(fx.saved()?.modelLaunchState).toBe('attempted-v1');
      } finally {
        fx.close();
      }
    }
  );

  it('refuses a credits override when a warm process kept the old model', async () => {
    const fx = start(served, true);
    try {
      await collect(fx.send());
      const live = fx.cli.latest!;
      vi.spyOn(live, 'setModel').mockRejectedValueOnce(new Error('Model was refused'));
      await expect(collect(fx.send('opus'))).rejects.toThrow('model');
      expect(live.received).toHaveLength(1);
      expect(fx.saved()?.model).toBe(served);
    } finally {
      fx.close();
    }
  });

  it.each([false, true])(
    'preserves a newer credits choice during notice delivery (persistent %s)',
    async (persistent) => {
      const fx = start(persistent ? served : 'opus', persistent);
      try {
        if (persistent) {
          await collect(fx.send());
          await fx.choose('opus');
        }
        const input = fx.send();
        expect((await input.next()).value).toMatchObject({ type: 'model_substituted' });
        await fx.choose(served);
        await expect(collect(input)).rejects.toThrow('Your model changed');
        expect(fx.saved()?.model).toBe(served);
        expect(fx.cli.processes.flatMap((live) => live.received)).toHaveLength(persistent ? 1 : 0);
        await collect(fx.send());
        expect(fx.cli.latest?.options.model).toBe(served);
        expect(fx.cli.launches).toBe(1);
        expect(fx.cli.latest?.received).toHaveLength(persistent ? 2 : 1);
      } finally {
        fx.close();
      }
    }
  );

  it('checks the same-model credits choice after a canonical merge before SDK input', async () => {
    const fx = start('opus');
    try {
      fx.cli.deferNextInit = true;
      const finished = collect(fx.send());
      await vi.waitFor(() => expect(fx.cli.launches).toBe(1));
      expect(fx.saved()).toMatchObject({ model: suggested, agentPath: null });
      await fx.mergeOwner();
      expect(fx.saved()).toMatchObject({ model: suggested, agentPath: '/mock/project' });
      fx.cli.latest!.reportReady();
      expect((await finished).map((event) => event.type)).toContain('error');
      expect(fx.cli.latest!.received).toHaveLength(0);
    } finally {
      fx.close();
    }
  });

  it('keeps an equal temporary credits choice temporary, then saves the ordinary substitution', async () => {
    const fx = start('opus');
    try {
      await collect(fx.send('opus'));
      expect(fx.cli.latest?.options.model).toBe(suggested);
      expect(fx.saved()?.model).toBe('opus');
      await collect(fx.send());
      expect(fx.saved()).toMatchObject({ model: suggested, modelLaunchState: 'established-v1' });
    } finally {
      fx.close();
    }
  });

  it('applies a temporary credits choice on the same warm process and restores the ordinary choice', async () => {
    const fx = start(served, true);
    try {
      await collect(fx.send());
      await collect(fx.send('opus'));
      await collect(fx.send());
      expect(fx.saved()?.model).toBe(served);
      expect(fx.cli.launches).toBe(1);
      expect(fx.cli.latest?.received).toHaveLength(3);
      expect(fx.cli.latest?.liveSets.filter((key) => key.startsWith('setModel:'))).toEqual([
        'setModel:' + suggested,
        'setModel:' + served,
      ]);
    } finally {
      fx.close();
    }
  });
}
