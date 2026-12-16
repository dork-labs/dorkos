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
import { FakeCli } from '../../sessions/__tests__/fake-persistent-cli.js';

const served = 'claude-sonnet-wire';
const suggested = 'md_suggested';

async function collect(stream: AsyncGenerator<StreamEvent>) {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** Exercise the real settings writer and dispatch with the credits suite's scripted catalog. */
export function creditsChoiceCases(setCatalog: () => void) {
  function start(model: string, persistent = false) {
    setCatalog();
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
        modelLaunchState: 'established-v1',
        createdAt: '2026-01-01T00:00:00.000Z',
      })
      .run();
    return {
      cli,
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
