/** Personal location launch with real durable stores and a scripted Doe model. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import type { DoeInferenceConfig } from '@dorkos/shared/config-schema';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { disposeProjector } from '../../services/session/session-state-projector.js';
import { onDispatchLifecycle } from '../../services/session/message-dispatcher.js';
import { doeCredentialId } from '../../services/runtimes/connect/doe-credentials.js';
import {
  makeRuntime,
  model,
  requests,
  inference,
  collect,
} from '../../services/runtimes/doe/__tests__/runtime-fixture.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import { installRunRecord, getRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { cwd, harness, row, root, personTurns } from './sessions-person-birth.fixture.js';

function profile(name: string): DoeInferenceConfig {
  return {
    ...inference,
    source: 'api-key',
    provider: 'fixture',
    model: name,
    credentialEndpoint: inference.endpoint,
    credentialRef: 'file:' + doeCredentialId(inference.endpoint, name) + '-' + randomUUID(),
  };
}

it('freezes only the winning account through first send and reopen, and refuses a missing account', async () => {
  const profiles: Record<string, DoeInferenceConfig> = {
    north: profile('north'),
    south: profile('south'),
  };
  const readKey = vi.fn(() => 'fixture-key');
  const resolveModel = vi.fn(async (config: DoeInferenceConfig) => ({
    ...model,
    id: config.model,
    credentials: async () => readKey(),
  }));
  const options = {
    directory: join(root!, 'doe'),
    inference: () => null,
    profiles: () => profiles,
    resolveModel,
  };
  const runtime = makeRuntime(options);
  runtimeRegistry.register(runtime);
  const location = await harness.call('post', '/api/session-locations').send({ cwd });
  expect(location.status).toBe(201);
  const ack = await harness
    .call('post', `/api/session-locations/${location.body.id}/chats`)
    .send({});
  expect(ack.status).toBe(201);
  const id: string = ack.body.sessionId;
  const settled = vi.fn();
  const off = onDispatchLifecycle((event) => {
    if (event.phase === 'settled' && event.sessionId === id) settled(event);
  });
  onTestFinished(() => {
    off();
    disposeProjector(id);
  });
  const send = (account?: string, runtime = 'doe') =>
    harness
      .call('post', `/api/sessions/${id}/messages`)
      .send({ content: 'Hello', create: true, cwd, runtime, account });
  expect((await send('doe:missing')).status).toBe(409);
  expect((await send('doe:north', 'opencode')).status).toBe(409);
  expect(row(id)).toBeUndefined();
  const failure = vi
    .spyOn(runtimeRegistry, 'persistSessionRuntime')
    .mockRejectedValueOnce(new Error('Fixture storage unavailable'));
  try {
    expect((await send('doe:north')).status).toBeGreaterThanOrEqual(500);
    expect(row(id)).toBeUndefined();
  } finally {
    failure.mockRestore();
  }
  const [north, south] = await Promise.all([send('doe:north'), send('doe:south')]);
  expect([north.status, south.status].sort()).toEqual([202, 409]);
  const winner = north.status === 202 ? 'north' : 'south';
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(resolveModel).toHaveBeenCalledExactlyOnceWith(profiles[winner]);
  expect(requests).toHaveLength(1);
  expect((await send()).status).toBe(409);
  const shown = await harness.call('get', `/api/sessions/${id}`).query({ cwd });
  expect(shown.body).toMatchObject({ runtime: 'doe', accountId: winner });
  expect(JSON.stringify(shown.body)).not.toContain('file:doe-');
  await runtime.shutdown();
  const reopened = makeRuntime(options);
  expect(await reopened.getSession(cwd, id)).toMatchObject({ accountId: winner });
  runtimeRegistry.register(reopened);
  const followUp = await harness
    .call('post', `/api/sessions/${id}/messages`)
    .send({ cwd, create: false, content: 'Continue' });
  expect(followUp.status).toBe(202);
  await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(2));
  const next = () => collect(reopened.sendMessage(id, 'Continue', { cwd }));
  expect(resolveModel).toHaveBeenLastCalledWith(profiles[winner]);
  const readCredentials = () => requests[1]!.model.credentials(new AbortController().signal);
  await expect(readCredentials()).resolves.toBe('fixture-key');
  readKey.mockImplementationOnce(() => {
    profiles[winner] = profile(winner);
    return 'fixture-key';
  });
  await expect(readCredentials()).rejects.toThrow('DorkOS account is unavailable');
  delete profiles[winner];
  expect(await next()).toContainEqual(expect.objectContaining({ type: 'error' }));
  profiles[winner] = profile(winner);
  expect(await next()).toContainEqual(expect.objectContaining({ type: 'error' }));
  expect(requests).toHaveLength(2);
});

it.each(['named', 'default'])(
  'keeps a %s winner while its committed runtime bind is settling',
  async (winner) => {
    const computer = createComputerTurnPort({
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
    });
    installRunRecord(harness.db(), {
      epoch: '01BOOTEPOCHDOEPROFILE00000',
      computer: () => computer,
    });
    const record = getRunRecord()!;
    const handOver = vi.fn(record.handOver.bind(record));
    personTurns.turns = { handOver, port: () => record.port };
    onTestFinished(() => {
      personTurns.turns = undefined;
      uninstallRunRecord();
    });
    const id = randomUUID();
    const profiles = { north: profile('north') };
    const resolveModel = vi.fn(async (config: DoeInferenceConfig) => ({
      ...model,
      id: config.model,
    }));
    runtimeRegistry.register(makeRuntime({ profiles: () => profiles, resolveModel }));
    const bind = runtimeRegistry.persistSessionRuntime.bind(runtimeRegistry);
    let resume!: () => void;
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const spy = vi
      .spyOn(runtimeRegistry, 'persistSessionRuntime')
      .mockImplementationOnce(async (...args) => {
        const created = await bind(...args);
        await wait;
        return created;
      });
    const send = (named: boolean) =>
      harness.call('post', `/api/sessions/${id}/messages`).send({
        cwd,
        create: true,
        runtime: 'doe',
        content: 'Hello',
        ...(named && { account: 'doe:north' }),
      });
    const settled = vi.fn();
    const off = onDispatchLifecycle((event) => {
      if (event.phase === 'settled' && event.sessionId === id) settled(event);
    });
    const first = Promise.resolve(send(winner === 'named'));
    try {
      await vi.waitFor(() => expect(row(id)?.runtime).toBe('doe'));
      const other = await send(winner !== 'named');
      resume();
      const accepted = await first;
      await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
      expect([other.status, accepted.status]).toEqual([409, 202]);
      expect(handOver).toHaveBeenCalledTimes(2);
      expect((await send(winner !== 'named')).status).toBe(409);
      expect(resolveModel).toHaveBeenCalledExactlyOnceWith(
        winner === 'named' ? profiles.north : inference
      );
    } finally {
      resume();
      await first;
      spy.mockRestore();
      off();
      disposeProjector(id);
    }
  }
);

it('retries an earlier incomplete default launch without inventing a named account', async () => {
  const id = randomUUID();
  const runtime = makeRuntime();
  runtimeRegistry.register(runtime);
  await runtimeRegistry.persistSessionRuntime(id, 'doe', { kind: 'interactive' });
  const settled = vi.fn();
  const off = onDispatchLifecycle((event) => {
    if (event.phase === 'settled' && event.sessionId === id) settled(event);
  });
  onTestFinished(() => {
    off();
    disposeProjector(id);
  });
  expect(
    (
      await harness
        .call('post', `/api/sessions/${id}/messages`)
        .send({ cwd, create: true, content: 'Retry' })
    ).status
  ).toBe(202);
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  const saved = await runtime.getSession(cwd, id);
  expect(saved?.runtime).toBe('doe');
  expect(saved?.accountId).toBeUndefined();
});
