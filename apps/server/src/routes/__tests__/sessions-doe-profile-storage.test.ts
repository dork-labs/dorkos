/** A failed named-account storage write must never turn an owner retry into a default bill. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi, onTestFinished } from 'vitest';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { registerWithTestRunIds } from '../../__tests__/setup/turn-rules-wiring.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import { onDispatchLifecycle } from '../../services/session/message-dispatcher.js';
import { doeCredentialId } from '../../services/runtimes/connect/doe-credentials.js';
import {
  makeRuntime,
  model,
  inference,
  requests,
} from '../../services/runtimes/doe/__tests__/runtime-fixture.js';
import { cwd, harness, row, root } from './sessions-person-birth.fixture.js';

it('refuses a no-hint retry after the named profile store fails, rather than dispatching a default', async () => {
  const id = randomUUID();
  const north: DoeInferenceConfig = {
    ...inference,
    source: 'api-key',
    provider: 'fixture',
    model: 'north',
    credentialEndpoint: inference.endpoint,
    credentialRef: `file:${doeCredentialId(inference.endpoint, 'north')}-${randomUUID()}`,
  };
  const resolveModel = vi.fn(async (config: DoeInferenceConfig) => ({
    ...model,
    id: config.model,
  }));
  const options = {
    directory: join(root!, 'pending-doe'),
    profiles: () => ({ north }),
    resolveModel,
  };
  const runtime = makeRuntime(options);
  registerWithTestRunIds(runtimeRegistry, runtime);
  const storage = new Database(join(options.directory, 'sessions.sqlite'));
  storage.exec(`CREATE TRIGGER fail_named_confirmation BEFORE INSERT ON sessions
    WHEN json_extract(NEW.record, '$.session.accountId') = 'north'
    BEGIN SELECT RAISE(ABORT, 'synthetic named confirmation storage failure'); END`);
  const settled = vi.fn();
  const off = onDispatchLifecycle((event) => {
    if (event.phase === 'settled' && event.sessionId === id) settled(event);
  });
  onTestFinished(() => {
    storage.close();
    off();
    disposeProjector(id);
  });
  const first = await harness.call('post', `/api/sessions/${id}/messages`).send({
    cwd,
    create: true,
    runtime: 'doe',
    account: 'doe:north',
    content: 'Hello',
  });
  expect(first.status).toBe(409);
  expect(row(id)?.runtime).toBe('doe');
  expect(resolveModel).not.toHaveBeenCalled();
  storage.exec('DROP TRIGGER fail_named_confirmation');
  await runtime.shutdown();
  const reopened = makeRuntime(options);
  registerWithTestRunIds(runtimeRegistry, reopened);
  expect(await reopened.getSession(cwd, id)).toBeNull();
  const retry = await harness.call('post', `/api/sessions/${id}/messages`).send({
    cwd,
    create: false,
    content: 'Retry my chat',
  });
  if (retry.status === 202) await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  console.info(
    'DOE_PROFILE_STORAGE_OBSERVATION',
    JSON.stringify({
      firstStatus: first.status,
      runtimePersisted: row(id)?.runtime,
      retryStatus: retry.status,
      resolvedModels: resolveModel.mock.calls.map(([config]) => config.model),
      syntheticEngineCalls: requests.length,
      savedAccountId: (await reopened.getSession(cwd, id))?.accountId ?? null,
    })
  );
  expect(
    retry.status,
    'a chosen named account must not silently become the default after storage failure'
  ).toBe(409);
  expect(resolveModel).not.toHaveBeenCalled();
  const recovered = await harness.call('post', `/api/sessions/${id}/messages`).send({
    cwd,
    create: false,
    account: 'doe:north',
    content: 'Retry the exact account',
  });
  expect(recovered.status).toBe(202);
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(resolveModel).toHaveBeenCalledExactlyOnceWith(north);
  expect(await reopened.getSession(cwd, id)).toMatchObject({ accountId: 'north' });

  // A write that fails before the independent runtime bind made no selection durable.
  const adjacent = randomUUID();
  storage.exec(`CREATE TRIGGER fail_pending_reservation BEFORE INSERT ON pending_selections
    WHEN NEW.id = '${adjacent}'
    BEGIN SELECT RAISE(ABORT, 'synthetic pre-binding storage failure'); END`);
  expect(
    (
      await harness.call('post', `/api/sessions/${adjacent}/messages`).send({
        cwd,
        create: true,
        runtime: 'doe',
        account: 'doe:north',
        content: 'Hello',
      })
    ).status
  ).toBe(409);
  storage.exec('DROP TRIGGER fail_pending_reservation');
  expect(row(adjacent)).toBeUndefined();
  expect(
    (
      await harness.call('post', `/api/sessions/${adjacent}/messages`).send({
        cwd,
        create: true,
        runtime: 'doe',
        content: 'Use the default',
      })
    ).status
  ).toBe(202);
  await vi.waitFor(() => expect(resolveModel).toHaveBeenCalledTimes(2));
  expect(resolveModel).toHaveBeenLastCalledWith(inference);
  onTestFinished(() => disposeProjector(adjacent));
});
