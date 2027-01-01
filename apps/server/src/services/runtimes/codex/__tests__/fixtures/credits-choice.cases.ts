import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { eq, sessionMetadata, sql } from '@dorkos/db';
import { __setCreditsCatalogForTests } from '../../../../core/cloud/credits-models.js';
import { __setCreditsStateForTests } from '../../../../core/cloud/credits-inference.js';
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
export function creditsChoiceCases(
  cwd: string,
  runsOnCredits: { value: boolean },
  arrange: () => () => void
) {
  it.each([
    ['prompt', 'saved'],
    ['prompt', 'served'],
    ['prompt', 'completed only'],
    ['prompt', 'payer changed'],
    ['prompt', 'bound during notice'],
    ['compact', 'no models'],
    ['compact', 'lost link'],
    ['prompt', 'no reply'],
    ['prompt', 'late edit'],
    ['prompt', 'late unlink'],
    ['prompt', 'resume'],
    ['prompt', 'failed write'],
    ['prompt', 'lost link'],
    ['prompt', 'temporary'],
    ['prompt', 'equal override'],
    ['prompt', 'catalog change'],
    ['prompt', 'notice change'],
    ['prompt', 'prompt change'],
    ['compact', 'saved'],
    ['compact', 'equal override'],
    ['compact', 'notice change'],
  ])('owns a credits model choice through dispatch (%s, %s)', async (action, scenario) => {
    const reset = arrange();
    if (scenario === 'no models')
      __setCreditsCatalogForTests([
        {
          id: 'other-format',
          displayName: 'Other format',
          protocols: ['anthropicMessages'],
          contextWindow: 200000,
          maxOutputTokens: 32000,
          supports: { tools: true, promptCaching: false, streaming: true, thinking: false },
        },
      ]);
    const db = createTestDb();
    const settings = new RuntimeRegistry();
    settings.setDb(db);
    const id = randomUUID();
    const served = [
      'served',
      'completed only',
      'no reply',
      'late edit',
      'late unlink',
      'resume',
      'failed write',
    ].includes(scenario);
    const initial = served ? 'gpt-pick' : 'orchard';
    db.insert(sessionMetadata)
      .values({
        sessionId: id,
        runtime: 'codex',
        model: initial,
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
        if (scenario === 'lost link' && row().model === 'gpt-pick')
          __setCreditsStateForTests({ token: null });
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
      runtime.ensureSession(id, { cwd, model: initial, permissionMode: 'default' });
      const compact = action === 'compact';
      if (scenario === 'failed write')
        db.run(sql`CREATE TEMP TRIGGER reject_attempt BEFORE UPDATE OF model_launch_state
        ON session_metadata WHEN NEW.model_launch_state = 'attempted-v1'
        BEGIN SELECT RAISE(ABORT, 'Fixture write refused'); END`);
      const observed: unknown[] = [];
      if (!compact)
        h.host.home(CREDITS_ENV_HOME).nextTurn(async (ctx) => {
          observed.push(row().modelLaunchState);
          ctx.tokenUsage(120, 200000, 0);
          ctx.emit('item/agentMessage/delta', {
            turnId: 'earlier',
            itemId: 'old',
            delta: 'Earlier',
          });
          await ctx.tick();
          observed.push(row().modelLaunchState);
          if (scenario === 'late edit') await settings.saveSessionSettings(id, { model: 'newer' });
          if (scenario === 'late unlink') __setCreditsStateForTests({ token: null });
          if (scenario === 'completed only')
            ctx.emit('item/completed', {
              item: { type: 'agentMessage', id: 'reply', text: 'Ready.' },
            });
          else if (scenario !== 'no reply') ctx.agentMessage('Ready.');
          ctx.complete();
        });
      if (compact || scenario === 'resume') {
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
        if (scenario === 'no models' && event.type === 'error')
          expect(event).toMatchObject({ data: { reason: 'no-models' } });
        if (event.type === 'model_substituted') {
          if (scenario === 'payer changed') runsOnCredits.value = false;
          if (scenario === 'bound during notice') threadMap.setThreadId(id, threadId, cwd);
          expect(row().model).toBe('orchard');
          if (scenario === 'notice change') await runtime.updateSession(id, { model: 'newer' });
        }
      }
      const requests = h.host.processes.flatMap((process) =>
        process.requestsOf(compact ? 'thread/compact/start' : 'turn/start')
      );
      if (['payer changed', 'bound during notice', 'no models'].includes(scenario)) {
        expect(requests).toHaveLength(0);
        expect(events).toEqual(
          scenario === 'no models' ? ['error', 'done'] : ['model_substituted', 'error', 'done']
        );
        expect(row().model).toBe(initial);
        const chat = await runtime.getSession(cwd, id);
        if (scenario === 'payer changed')
          expect(chat).toBeNull(); // No thread ever started.
        else expect(chat?.model).toBe(initial);
      } else if (scenario === 'failed write' || scenario === 'lost link') {
        expect(requests).toHaveLength(0);
        expect(events).toContain('error');
        expect(row().model).toBe('gpt-pick');
      } else if (scenario.endsWith('change')) {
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
        expect(events.filter((event) => event === 'model_substituted')).toHaveLength(
          served ? 0 : 1
        );
        const saved =
          scenario === 'late edit' ? 'newer' : scenario === 'saved' ? 'gpt-pick' : initial;
        expect(row().model).toBe(saved);
        if (scenario !== 'late edit')
          expect((await runtime.getSession(cwd, id))?.model).toBe(saved);
      }
      expect(events.filter((event) => event === 'done')).toHaveLength(1);
      if (!compact && model === undefined && requests.length) {
        expect(observed).toEqual(['attempted-v1', 'attempted-v1']);
        expect(row().modelLaunchState).toBe(
          ['no reply', 'late edit', 'late unlink'].includes(scenario)
            ? 'attempted-v1'
            : 'established-v1'
        );
      } else expect(row().modelLaunchState).toBe('pending-v1');
    } finally {
      await runtime.shutdown();
      await relay.close();
      db.$client.close();
      reset();
    }
  });
}
