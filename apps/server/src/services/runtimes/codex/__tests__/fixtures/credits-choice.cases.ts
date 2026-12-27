import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { eq, sessionMetadata } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { startCreditsRelay } from '../../../../core/cloud/credits-relay.js';
import { RuntimeRegistry } from '../../../../core/runtime-registry.js';
import { CodexRuntime } from '../../codex-runtime.js';
import { CodexThreadMap } from '../../thread-map.js';
import { threadRunsOnCredits } from '../../credits-launch.js';
import { CREDITS_ENV_HOME, makeAppServerHarness } from '../app-server-harness.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../../rooms/reseat/required-launch-store.js';

/** Exercise the real saved-model writes and app-server launch over a scripted catalog and thread. */
export function creditsChoiceCases(cwd: string, arrange: () => () => void) {
  it.each([
    ['prompt', 'saved'],
    ['prompt', 'temporary'],
    ['prompt', 'equal override'],
    ['prompt', 'catalog change'],
    ['prompt', 'notice change'],
    ['prompt', 'prompt change'],
    ['compact', 'saved'],
    ['compact', 'equal override'],
    ['compact', 'notice change'],
  ])('owns a credits model substitution through dispatch (%s, %s)', async (action, scenario) => {
    const reset = arrange();
    const db = createTestDb();
    const settings = new RuntimeRegistry();
    settings.setDb(db);
    const id = randomUUID();
    db.insert(sessionMetadata)
      .values({
        sessionId: id,
        runtime: 'codex',
        model: 'orchard',
        modelLaunchState: 'pending-v1',
        createdAt: new Date().toISOString(),
      })
      .run();
    const row = () =>
      db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get()!;
    const relay = await startCreditsRelay({
      fetchImpl: async () => {
        throw new Error('Unexpected upstream request');
      },
    });
    const h = makeAppServerHarness({ relay });
    const threadMap = new CodexThreadMap(db);
    const threadId = randomUUID();
    const runtime = new CodexRuntime({
      transport: h.transport,
      threadMap,
      resolveBinary: async () => {
        if (scenario === 'prompt change' && row().model === 'gpt-pick')
          await settings.saveSessionSettings(id, { model: 'newer' });
        return '/fake/codex';
      },
      modelCatalog: {
        getSupportedModels: async () => {
          if (scenario === 'catalog change')
            await settings.saveSessionSettings(id, { model: 'newer' });
          return [];
        },
      },
    });
    try {
      runtime.setSessionSettings(settings);
      runtime.ensureSession(id, { cwd, model: 'orchard', permissionMode: 'default' });
      const compact = action === 'compact';
      if (compact) {
        threadMap.setThreadId(id, threadId, cwd);
        h.host.home(CREDITS_ENV_HOME).threads.set(threadId, { id: threadId, hasRollout: true });
        vi.mocked(threadRunsOnCredits).mockResolvedValueOnce(true);
      }
      const model =
        scenario === 'temporary' ? 'other' : scenario === 'equal override' ? 'orchard' : undefined;
      const events: string[] = [];
      const stream = compact
        ? runtime.executeCommandIntent(id, 'compact', { cwd, model })
        : runtime.sendMessage(id, 'How is the orchard?', { cwd, model });
      for await (const event of stream) {
        events.push(event.type);
        if (event.type === 'model_substituted') {
          expect(row().model).toBe('orchard');
          if (scenario === 'notice change') await runtime.updateSession(id, { model: 'newer' });
        }
      }
      const requests = h.host.processes.flatMap((process) =>
        process.requestsOf(compact ? 'thread/compact/start' : 'turn/start')
      );
      if (scenario.endsWith('change')) {
        expect(requests).toHaveLength(0);
        expect(row().model).toBe('newer');
        expect(events).toContain('error');
        expect(events.filter((event) => event === 'model_substituted')).toHaveLength(
          scenario === 'catalog change' ? 0 : 1
        );
      } else {
        if (compact) {
          expect(requests).toEqual([{ threadId }]);
          expect(events).toContain('compact_boundary');
        } else expect(requests).toMatchObject([{ model: 'gpt-pick' }]);
        expect(events.filter((event) => event === 'model_substituted')).toHaveLength(1);
        const saved = scenario === 'saved' ? 'gpt-pick' : 'orchard';
        expect(row().model).toBe(saved);
        expect((await runtime.getSession(cwd, id))?.model).toBe(saved);
      }
      expect(events.filter((event) => event === 'done')).toHaveLength(1);
      expect(row().modelLaunchState).toBe('pending-v1');
    } finally {
      await runtime.shutdown();
      await relay.close();
      db.$client.close();
      reset();
    }
  });
}
