/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  runCloudLogin,
  runCloudLogout,
  runCloudStatus,
  type CloudFlowClient,
  type CommandIO,
  type DeviceCodeResponse,
  type InstanceDescriptor,
  type PollResult,
} from '../cloud-commands.js';
import type { ConfigStore } from '../../config-commands.js';

const DESCRIPTOR: InstanceDescriptor = {
  name: 'kai-mbp',
  platform: 'darwin',
  dorkosVersion: '0.4.2',
};

const CODES: DeviceCodeResponse = {
  device_code: 'dev-123',
  user_code: 'ABCD1234',
  verification_uri: 'https://dorkos.ai/activate',
  verification_uri_complete: 'https://dorkos.ai/activate?user_code=ABCD1234',
  expires_in: 1800,
  interval: 5,
};

/** An in-memory config store over a flat dot-path map. */
function memoryConfigStore(initial: Record<string, unknown> = {}): ConfigStore {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    getAll: () => ({}) as never,
    getDot: (key) => data.get(key) ?? null,
    setDot: (key, value) => {
      data.set(key, value);
      return {};
    },
    reset: () => data.clear(),
    validate: () => ({ valid: true }),
    path: '/tmp/config.json',
  };
}

/** A capturing IO. */
function captureIo(): CommandIO & { logs: string[]; errors: string[] } {
  const logs: string[] = [];
  const errors: string[] = [];
  return { log: (m) => logs.push(m), error: (m) => errors.push(m), logs, errors };
}

/** A flow client whose device-token poll resolves to a fixed terminal result. */
function fakeClient(
  overrides: Partial<CloudFlowClient> & { poll?: PollResult } = {}
): CloudFlowClient {
  return {
    resolveCloudBaseUrl: () => 'https://dorkos.ai',
    buildInstanceDescriptor: () => DESCRIPTOR,
    buildInstanceReport: () => ({ platform: 'darwin', dorkosVersion: '0.4.2' }),
    linkProofForKey: (instanceKey) => `proof-of-${instanceKey}`,
    // Each mock is typed with the interface member it stands in for. Left to
    // inference, a zero-argument stub declares a zero-argument signature — still
    // assignable to the real one, so nothing complains, but `mock.calls` then
    // has no elements to read and the return type widens (`status: string`
    // rather than the `'approved' | 'denied' | 'expired'` the code branches on).
    requestDeviceCode: vi.fn<CloudFlowClient['requestDeviceCode']>(async () => CODES),
    pollForToken: vi.fn<CloudFlowClient['pollForToken']>(
      async () => overrides.poll ?? { status: 'approved', accessToken: 'dork_inst_live' }
    ),
    sendHeartbeat: vi.fn<CloudFlowClient['sendHeartbeat']>(async () => ({
      ok: true,
      instanceId: 'inst-1',
      lastSeenAt: '2026-07-03T00:00:00Z',
    })),
    revokeInstanceKey: vi.fn<CloudFlowClient['revokeInstanceKey']>(async () => true),
    ...overrides,
  };
}

describe('runCloudLogin', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves the token, prints the code + URL, and never opens the browser when non-TTY', async () => {
    const client = fakeClient();
    const configStore = memoryConfigStore();
    const io = captureIo();
    const openUrl = vi.fn();

    const code = await runCloudLogin({ client, configStore, io, openUrl, isTty: false });

    expect(code).toBe(0);
    expect(configStore.getDot('cloud.instanceToken')).toBe('dork_inst_live');
    expect(configStore.getDot('cloud.instanceName')).toBe('kai-mbp');
    // Nobody chose that name, so a later link will not keep it.
    expect(configStore.getDot('cloud.instanceNameChosen')).toBe(false);
    // The user code and verification URL are always printed (headless-safe).
    expect(io.logs.join('\n')).toContain('ABCD1234');
    expect(io.logs.join('\n')).toContain('https://dorkos.ai/activate');
    // Non-TTY: never launches a browser.
    expect(openUrl).not.toHaveBeenCalled();
    // Registration heartbeat fired.
    expect(client.sendHeartbeat).toHaveBeenCalledOnce();
  });

  it('resolves the analytics opt-in and passes the id to buildInstanceDescriptor', async () => {
    const buildInstanceDescriptor = vi.fn<CloudFlowClient['buildInstanceDescriptor']>((opts) => ({
      ...DESCRIPTOR,
      ...(opts?.telemetryInstanceId ? { telemetryInstanceId: opts.telemetryInstanceId } : {}),
    }));
    const client = fakeClient({ buildInstanceDescriptor });
    const requestDeviceCode = vi.fn<CloudFlowClient['requestDeviceCode']>(async () => CODES);
    client.requestDeviceCode = requestDeviceCode;

    await runCloudLogin({
      client,
      configStore: memoryConfigStore(),
      io: captureIo(),
      isTty: false,
      resolveTelemetryInstanceId: async () => 'inst-uuid-cli',
    });

    expect(buildInstanceDescriptor).toHaveBeenCalledWith({
      name: undefined,
      storedName: null,
      storedNameChosen: false,
      telemetryInstanceId: 'inst-uuid-cli',
    });
    // The id rides into the device-code request via the descriptor.
    const descriptor = requestDeviceCode.mock.calls[0][0].descriptor;
    expect(descriptor.telemetryInstanceId).toBe('inst-uuid-cli');
  });

  it('omits the telemetry id when no resolver is provided (default, opt-in off)', async () => {
    const buildInstanceDescriptor = vi.fn<CloudFlowClient['buildInstanceDescriptor']>(
      () => DESCRIPTOR
    );
    const client = fakeClient({ buildInstanceDescriptor });

    await runCloudLogin({
      client,
      configStore: memoryConfigStore(),
      io: captureIo(),
      isTty: false,
    });

    expect(buildInstanceDescriptor).toHaveBeenCalledWith({
      name: undefined,
      storedName: null,
      storedNameChosen: false,
      telemetryInstanceId: undefined,
    });
  });

  it('links under the name given with --name, and the heartbeat carries no name', async () => {
    const buildInstanceDescriptor = vi.fn<CloudFlowClient['buildInstanceDescriptor']>((opts) => ({
      ...DESCRIPTOR,
      name: opts?.name ?? 'Mac 4F2',
      nameChosen: opts?.name !== undefined,
    }));
    const client = fakeClient({ buildInstanceDescriptor });
    const configStore = memoryConfigStore();

    await runCloudLogin({
      client,
      configStore,
      io: captureIo(),
      isTty: false,
      deviceName: 'Front desk',
    });

    expect(buildInstanceDescriptor).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Front desk' })
    );
    expect(configStore.getDot('cloud.instanceName')).toBe('Front desk');
    expect(configStore.getDot('cloud.instanceNameChosen')).toBe(true);
    const beat = vi.mocked(client.sendHeartbeat).mock.calls[0][0];
    expect(beat.report).toEqual({ platform: 'darwin', dorkosVersion: '0.4.2' });
    expect(beat).not.toHaveProperty('descriptor');
  });

  it('hands the name it was last linked under to the descriptor when no --name is given', async () => {
    const buildInstanceDescriptor = vi.fn<CloudFlowClient['buildInstanceDescriptor']>(
      () => DESCRIPTOR
    );
    await runCloudLogin({
      client: fakeClient({ buildInstanceDescriptor }),
      configStore: memoryConfigStore({
        'cloud.instanceName': 'Studio Mac',
        'cloud.instanceNameChosen': true,
      }),
      io: captureIo(),
      isTty: false,
    });

    expect(buildInstanceDescriptor).toHaveBeenCalledWith(
      expect.objectContaining({ name: undefined, storedName: 'Studio Mac', storedNameChosen: true })
    );
  });

  it('refuses a blank --name before asking the cloud for a code', async () => {
    const client = fakeClient();
    const io = captureIo();

    const code = await runCloudLogin({
      client,
      configStore: memoryConfigStore(),
      io,
      isTty: false,
      deviceName: '   ',
    });

    expect(code).toBe(1);
    expect(io.errors).toEqual(['Give this computer a name.']);
    expect(client.requestDeviceCode).not.toHaveBeenCalled();
  });

  it('opens the pre-filled URL when attached to a TTY', async () => {
    const client = fakeClient();
    const openUrl = vi.fn();
    await runCloudLogin({
      client,
      configStore: memoryConfigStore(),
      io: captureIo(),
      openUrl,
      isTty: true,
    });
    expect(openUrl).toHaveBeenCalledWith(CODES.verification_uri_complete);
  });

  describe('asking the cloud to continue the previous link (DOR-2521)', () => {
    /** Run a login and return the parsed descriptor the device-code request carried. */
    async function loginDescriptor(configStore: ConfigStore, poll?: PollResult) {
      const requestDeviceCode = vi.fn<CloudFlowClient['requestDeviceCode']>(async () => CODES);
      const client = fakeClient({ requestDeviceCode, ...(poll ? { poll } : {}) });
      await runCloudLogin({ client, configStore, io: captureIo(), isTty: false });
      return requestDeviceCode.mock.calls[0][0].descriptor;
    }

    it('sends no proof on a first link', async () => {
      const descriptor = await loginDescriptor(memoryConfigStore());
      expect('previousLinkProof' in descriptor).toBe(false);
      expect(descriptor).toEqual(DESCRIPTOR);
    });

    it('sends the proof kept from the last logout, then drops it once linked', async () => {
      const configStore = memoryConfigStore({ 'cloud.previousLinkProof': 'kept-proof' });
      const descriptor = await loginDescriptor(configStore);
      expect(descriptor.previousLinkProof).toBe('kept-proof');
      expect(configStore.getDot('cloud.instanceToken')).toBe('dork_inst_live');
      expect(configStore.getDot('cloud.previousLinkProof')).toBeNull();
    });

    it('sends the proof of the key held right now when re-linking while linked', async () => {
      const configStore = memoryConfigStore({
        'cloud.instanceToken': 'dork_inst_old',
        'cloud.previousLinkProof': 'stale-proof',
      });
      const descriptor = await loginDescriptor(configStore);
      expect(descriptor.previousLinkProof).toBe('proof-of-dork_inst_old');
    });

    it('keeps the proof when the link is denied, so a later try can still send it', async () => {
      const configStore = memoryConfigStore({ 'cloud.previousLinkProof': 'kept-proof' });
      await loginDescriptor(configStore, { status: 'denied' });
      expect(configStore.getDot('cloud.previousLinkProof')).toBe('kept-proof');
    });
  });

  it('returns 1 and stores no token on denial', async () => {
    const client = fakeClient({ poll: { status: 'denied' } });
    const configStore = memoryConfigStore();
    const io = captureIo();
    const code = await runCloudLogin({ client, configStore, io, isTty: false });
    expect(code).toBe(1);
    expect(configStore.getDot('cloud.instanceToken')).toBeNull();
    expect(io.errors.join('\n')).toMatch(/denied/i);
  });

  // A held account-link yes lifts only once a link completes (DOR-5723).
  it('runs onLinked after the key is saved, and never for a link that did not complete', async () => {
    for (const poll of [{ status: 'denied' }, { status: 'expired' }] as const) {
      const onLinked = vi.fn(async () => undefined);
      const client = fakeClient({ poll });
      await runCloudLogin({ client, configStore: memoryConfigStore(), io: captureIo(), onLinked });
      expect(onLinked, poll.status).not.toHaveBeenCalled();
    }
    const configStore = memoryConfigStore();
    const onLinked = vi.fn(async (_id: string | undefined) => {
      expect(configStore.getDot('cloud.instanceToken')).not.toBeNull();
    });
    await runCloudLogin({
      client: fakeClient(),
      configStore,
      io: captureIo(),
      onLinked,
      resolveTelemetryInstanceId: async () => '00000000-0000-4000-8000-0000000000aa',
    });
    // It gets the id this link's own descriptor carried, never one from another link (DOR-5745).
    expect(onLinked.mock.calls).toEqual([['00000000-0000-4000-8000-0000000000aa']]);
  });

  it('returns 1 and stores no token on expiry', async () => {
    const client = fakeClient({ poll: { status: 'expired' } });
    const configStore = memoryConfigStore();
    const io = captureIo();
    const code = await runCloudLogin({ client, configStore, io, isTty: false });
    expect(code).toBe(1);
    expect(configStore.getDot('cloud.instanceToken')).toBeNull();
    expect(io.errors.join('\n')).toMatch(/expired/i);
  });
});

describe('runCloudLogout', () => {
  beforeEach(() => vi.clearAllMocks());

  it('best-effort revokes then clears the key, keeping the name for the next link', async () => {
    const client = fakeClient();
    const configStore = memoryConfigStore({
      'cloud.instanceToken': 'dork_inst_live',
      'cloud.instanceName': 'Studio Mac',
    });
    const io = captureIo();

    const code = await runCloudLogout({ client, configStore, io });

    expect(code).toBe(0);
    expect(client.revokeInstanceKey).toHaveBeenCalledWith({
      baseUrl: 'https://dorkos.ai',
      accessToken: 'dork_inst_live',
    });
    expect(configStore.getDot('cloud.instanceToken')).toBeNull();
    expect(configStore.getDot('cloud.instanceName')).toBe('Studio Mac');
  });

  it('keeps a proof of the dropped key, never the key itself (DOR-2521)', async () => {
    const configStore = memoryConfigStore({ 'cloud.instanceToken': 'dork_inst_live' });
    await runCloudLogout({ client: fakeClient(), configStore, io: captureIo() });
    expect(configStore.getDot('cloud.previousLinkProof')).toBe('proof-of-dork_inst_live');
    expect(configStore.getDot('cloud.instanceToken')).toBeNull();
  });

  it('leaves a kept proof alone when there is no key to drop', async () => {
    const configStore = memoryConfigStore({ 'cloud.previousLinkProof': 'kept-proof' });
    await runCloudLogout({ client: fakeClient(), configStore, io: captureIo() });
    expect(configStore.getDot('cloud.previousLinkProof')).toBe('kept-proof');
  });

  it('is a no-op when not signed in', async () => {
    const client = fakeClient();
    const io = captureIo();
    const code = await runCloudLogout({ client, configStore: memoryConfigStore(), io });
    expect(code).toBe(0);
    expect(client.revokeInstanceKey).not.toHaveBeenCalled();
    expect(io.logs.join('\n')).toMatch(/not signed in/i);
  });
});

describe('runCloudStatus', () => {
  it('prints the account label and the name of this computer', () => {
    const io = captureIo();
    const configStore = memoryConfigStore({
      'cloud.instanceToken': 'dork_inst_live',
      'cloud.instanceName': 'kai-mbp',
      'cloud.linkedAccountLabel': 'Kai',
    });
    const code = runCloudStatus({ configStore, io });
    expect(code).toBe(0);
    expect(io.logs.join('\n')).toContain('Kai');
    expect(io.logs.join('\n')).toContain('kai-mbp');
  });

  it('prints "not signed in" when there is no token', () => {
    const io = captureIo();
    const code = runCloudStatus({ configStore: memoryConfigStore(), io });
    expect(code).toBe(0);
    expect(io.logs.join('\n')).toMatch(/not signed in/i);
  });
});
