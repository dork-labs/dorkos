/** @vitest-environment node */
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { doeCredentialId } from '../../connect/doe-credentials.js';
import { expect, it, onTestFinished, vi } from 'vitest';
import { eq, sessionMetadata } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { protocolFixture } from '../../../../../../../packages/doe/src/__tests__/protocol-fixture.js';
import { RuntimeRegistry } from '../../../core/runtime-registry.js';
import { readDraftSource } from '../../../core/runtime-seam/person-draft-settings.js';
import {
  locationBirth,
  sessionId as id,
  useBirthDb,
} from '../../../core/runtime-seam/__tests__/birth-write.fixture.js';
import '../../../rooms/reseat/required-launch-store.js';
import { collect, drain, inference, makeRuntime, projectDir } from './runtime-fixture.js';
import { resolveDoeInference } from '../credentials.js';

async function setup(
  options: Parameters<typeof protocolFixture>[1] = {},
  beforeCredentials?: (settings: RuntimeRegistry) => Promise<void>,
  profile?: string,
  credits?: () => boolean
) {
  const wire = await protocolFixture('openai-completions', options);
  onTestFinished(wire.close);
  const db = createTestDb();
  onTestFinished(() => {
    db.$client.close();
  });
  const settings = new RuntimeRegistry();
  settings.setDb(db);
  useBirthDb(db);
  const profiles: Record<string, DoeInferenceConfig> = {};
  if (profile)
    profiles[profile] = {
      ...inference,
      source: 'api-key',
      provider: 'fixture',
      model: 'chosen',
      endpoint: wire.endpoint,
      credentialEndpoint: wire.endpoint,
      credentialRef: `file:${doeCredentialId(wire.endpoint, profile)}-${randomUUID()}`,
    };
  const runtime = makeRuntime({
    profiles: () => profiles,
    engineFactory: undefined,
    captureCreditsLink: () => {
      // Local and named-key turns must still work when Cloud setup is unavailable.
      if (!credits) throw new Error('Offline fixture');
      return credits;
    },
    inference: () => ({
      ...inference,
      source: credits ? 'dorkos-credits' : 'local',
      endpoint: wire.endpoint,
    }),
    resolveModel: async (config) => {
      // The runtime owns credits. The fixture serves the same model on loopback.
      const model = await resolveDoeInference(credits ? { ...config, source: 'local' } : config, {
        providers: () => ({}),
        credentials: {
          resolve: async () => ({ ok: true, secret: 'offline-fixture-secret-12345' }),
        },
      });
      if (!beforeCredentials) return model;
      return {
        ...model,
        credentials: async (signal: AbortSignal) => {
          await beforeCredentials(settings);
          return model.credentials(signal);
        },
      };
    },
  });
  runtime.setSessionSettings(settings);
  const row = () =>
    db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get();
  await settings.saveSessionSettings(id, { model: 'chosen' }, locationBirth());
  expect(row()).toMatchObject({ runtime: null, model: 'chosen', modelLaunchState: 'pending-v1' });
  const source = readDraftSource(db, id);
  if (source?.sourceKind !== 'person-location' || !source.locationId)
    throw new Error('Missing draft source');
  const commitProfile = profile && runtime.prepareInferenceProfile(id, projectDir, profile);
  const bound = await settings.persistSessionRuntime(
    id,
    'doe',
    { kind: 'interactive' },
    undefined,
    undefined,
    {
      ...source,
      sourceKind: 'person-location',
      locationId: source.locationId,
    }
  );
  if (commitProfile) commitProfile(bound);
  runtime.ensureSession(id, { cwd: projectDir, permissionMode: 'default' });
  expect(row()).toMatchObject({ runtime: 'doe', model: 'chosen', modelLaunchState: 'pending-v1' });
  return { runtime, row, wire, db, settings, profiles };
}

it.each(['answer', 'changed', 'cancelled', 'usage write failed'])(
  'records a durable Doe response only for the evaluated saved choice (%s)',
  async (scenario) => {
    const { runtime, row, wire, settings } = await setup({ holdFirst: true });
    if (scenario === 'usage write failed') {
      const store = new Database(runtime.sessions.models.identity!);
      store.exec(
        "CREATE TRIGGER reject_usage BEFORE INSERT ON usage BEGIN SELECT RAISE(ABORT, 'usage failure'); END"
      );
      store.close();
    }
    const running = drain(runtime, id);
    try {
      await vi.waitFor(() => expect(wire.bodies).toHaveLength(1));
      expect(wire.bodies[0]?.model).toBe('chosen');
      expect(row()?.modelLaunchState).toBe('attempted-v1');
      if (scenario === 'changed') await settings.saveSessionSettings(id, { model: 'newer' });
      if (scenario === 'cancelled') await runtime.interruptQuery(id);
    } finally {
      wire.release();
      await running;
    }
    const events = await running;
    expect(runtime.isTurnOpen(id)).toBe(false);
    expect(runtime.sessions.get(id)?.inference).toMatchObject({ model: 'chosen' });
    expect(row()).toMatchObject({
      model: scenario === 'changed' ? 'newer' : 'chosen',
      modelLaunchState: scenario === 'answer' ? 'established-v1' : 'attempted-v1',
    });
    if (scenario === 'usage write failed') {
      expect(events.some((event) => event.type === 'error')).toBe(true);
      expect(runtime.sessions.models.usage(id)).toHaveLength(0);
    } else if (scenario === 'answer') {
      expect(runtime.sessions.models.usage(id)).toMatchObject([
        { modelId: 'chosen', purpose: 'run', outputTokens: 3 },
      ]);
    }
  }
);

it.each(['unchanged', 'removed', 'replaced'])(
  'retains usage but attributes only a matching named profile after a held reply (%s)',
  async (scenario) => {
    const { runtime, row, wire, profiles } = await setup({ holdFirst: true }, undefined, 'north');
    const running = drain(runtime, id);
    try {
      await vi.waitFor(() => expect(wire.bodies).toHaveLength(1));
      expect(row()?.modelLaunchState).toBe('attempted-v1');
      if (scenario === 'removed') delete profiles.north;
      if (scenario === 'replaced')
        profiles.north = {
          ...profiles.north!,
          credentialRef: `file:${doeCredentialId(wire.endpoint, 'north')}-${randomUUID()}`,
        };
    } finally {
      wire.release();
      await running;
    }
    expect(wire.requests()).toBe(1);
    expect((await running).some((event) => event.type === 'error')).toBe(false);
    expect(runtime.sessions.models.usage(id)).toMatchObject([
      { modelId: 'chosen', purpose: 'run', outputTokens: 3 },
    ]);
    expect(row()?.modelLaunchState).toBe(
      scenario === 'unchanged' ? 'established-v1' : 'attempted-v1'
    );
  }
);

it('retains usage without confirming a reply after the credits account changes', async () => {
  let linked = true;
  const { runtime, row, wire } = await setup(
    { holdFirst: true },
    undefined,
    undefined,
    () => linked
  );
  const running = drain(runtime, id);
  try {
    await vi.waitFor(() => expect(wire.requests()).toBe(1));
    expect(row()?.modelLaunchState).toBe('attempted-v1');
    linked = false;
  } finally {
    wire.release();
    await running;
  }
  expect(runtime.sessions.models.usage(id)).toMatchObject([{ modelId: 'chosen', outputTokens: 3 }]);
  expect(row()?.modelLaunchState).toBe('attempted-v1');
});

it.each(['settings changed', 'attempt write failed'])(
  'stops before the wire after final preparation (%s)',
  async (scenario) => {
    const { runtime, row, wire, db } = await setup({}, async (settings) => {
      if (scenario === 'settings changed')
        await settings.saveSessionSettings(id, { model: 'newer' });
    });
    if (scenario === 'attempt write failed')
      db.$client.exec(`CREATE TEMP TRIGGER reject_attempt BEFORE UPDATE OF model_launch_state
        ON session_metadata WHEN NEW.model_launch_state = 'attempted-v1'
        BEGIN SELECT RAISE(ABORT, 'attempt failure'); END`);
    const events = await drain(runtime, id);
    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(wire.requests()).toBe(0);
    expect(row()).toMatchObject({
      model: scenario === 'settings changed' ? 'newer' : 'chosen',
      modelLaunchState: 'pending-v1',
    });
    expect(runtime.isTurnOpen(id)).toBe(false);
  }
);

it('does not count a one-turn override even if its model matches the saved one', async () => {
  const { runtime, row, wire } = await setup();
  await collect(runtime.sendMessage(id, 'Temporary', { model: 'chosen' }));
  expect(wire.requests()).toBe(1);
  expect(row()?.modelLaunchState).toBe('pending-v1');
  await drain(runtime, id);
  expect(row()?.modelLaunchState).toBe('established-v1');
});

it('keeps missing usage uncertain through the end of a successful stream', async () => {
  const { runtime, row, wire } = await setup({ usage: false });
  const events = await drain(runtime, id);
  expect(events.some((event) => event.type === 'text_delta')).toBe(true);
  expect(wire.requests()).toBe(1);
  expect(row()?.modelLaunchState).toBe('attempted-v1');
});

it('counts neither the builder’s positive output nor the parent’s zero counts', async () => {
  const { runtime, row, wire } = await setup({
    tool: 'builder',
    toolArguments: { task: 'Describe a harmless fixture result' },
    completionTokens: [0, 3, 0],
  });
  for await (const event of runtime.sendMessage(id, 'Delegate to the builder')) {
    if (event.type === 'approval_required')
      runtime.approveTool(id, (event.data as { toolCallId: string }).toolCallId, true);
  }
  expect(wire.requests()).toBe(3);
  expect(runtime.sessions.models.allUsage(id)).toContainEqual(
    expect.objectContaining({
      scope: expect.stringMatching(/^child:/),
      usage: expect.objectContaining({ outputTokens: 3 }),
    })
  );
  expect(row()?.modelLaunchState).toBe('attempted-v1');
});

it('records an attempted summary without treating it as the saved model’s first answer', async () => {
  const { runtime, row, wire } = await setup();
  for (let i = 0; i < 4; i++) {
    runtime.sessions.models.appendMessage(id, { role: 'user', content: 'Summarize the update.' });
    runtime.sessions.models.appendMessage(id, { role: 'assistant', content: 'Done.' });
  }
  await collect(runtime.executeCommandIntent(id, 'compact'));
  expect(wire.requests()).toBe(1);
  expect(runtime.sessions.models.allUsage(id)).toContainEqual(
    expect.objectContaining({
      usage: expect.objectContaining({ purpose: 'summary', outputTokens: 3 }),
    })
  );
  expect(row()?.modelLaunchState).toBe('attempted-v1');
});

it('leaves skipped work pending and a beat’s own model output attempted', async () => {
  const { runtime, row, wire } = await setup();
  await runtime.runBeat(id, {
    id: 'skip',
    prompt: 'Check progress',
    decide: async () => ({ action: 'skip', reason: 'Nothing changed.' }),
  });
  expect(wire.requests()).toBe(0);
  expect(row()?.modelLaunchState).toBe('pending-v1');
  // The fixture supplies ordinary model text instead of the required end_beat call.
  await expect(runtime.runBeat(id, { id: 'check', prompt: 'Check progress' })).rejects.toThrow();
  expect(wire.requests()).toBe(1);
  expect(runtime.sessions.models.usage(id, 'beat:check')).toMatchObject([
    { purpose: 'beat', outputTokens: 3 },
  ]);
  expect(row()?.modelLaunchState).toBe('attempted-v1');
});
