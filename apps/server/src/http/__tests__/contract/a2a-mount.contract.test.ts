/**
 * When A2A mounts, at a real boot (spec `send-to-an-agent` §11.1, P32,
 * DOR-5324): a server nobody turned it on for serves none of its paths, and
 * one that has it on says so in the audit log, naming what turned it on.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  CLOSE_HOOK_TIMEOUT_MS,
  type ComposedServer,
} from './harness.js';

describe('contract: A2A is off until its owner turns it on', () => {
  let byDefault: ComposedServer | undefined;
  let turnedOn: ComposedServer | undefined;
  beforeAll(async () => {
    [byDefault, turnedOn] = await Promise.all([
      // Unset, not `false`: the setting's own default decides.
      bootComposedServer({ DORKOS_A2A_ENABLED: undefined }),
      bootComposedServer({ DORKOS_A2A_ENABLED: 'true' }),
    ]);
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await Promise.all([byDefault?.close(), turnedOn?.close()]);
  }, CLOSE_HOOK_TIMEOUT_MS);

  /** The status of each A2A path, called with the server's own local token. */
  async function statuses(server: ComposedServer | undefined): Promise<Record<string, number>> {
    const revealed = await fetch(`${server!.baseUrl}/api/config/mcp/reveal-token`, {
      method: 'POST',
    });
    const { localToken } = (await revealed.json()) as { localToken: string };
    const headers = {
      authorization: `Bearer ${localToken}`,
      'content-type': 'application/json',
    };
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tasks/get',
      params: { id: 'none' },
    });
    const call = async (path: string, init: RequestInit = {}) =>
      (await fetch(`${server!.baseUrl}${path}`, { headers, ...init })).status;
    return {
      card: await call('/.well-known/agent-card.json'),
      rpc: await call('/a2a', { method: 'POST', body }),
    };
  }

  /** The rows a mount wrote, as the owner reads the log. */
  async function mountRows(server: ComposedServer | undefined): Promise<unknown[]> {
    const res = await fetch(`${server!.baseUrl}/api/audit?action=a2a.mounted`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { events: unknown[] }).events;
  }

  it('serves no A2A path by default, even to a good credential, and records no mount', async () => {
    expect(await statuses(turnedOn)).toEqual({ card: 200, rpc: 200 });
    expect(await statuses(byDefault)).toEqual({ card: 404, rpc: 404 });
    expect(await mountRows(byDefault)).toEqual([]);
  });

  it('writes one audit row when a boot mounts A2A, naming what turned it on', async () => {
    expect(await mountRows(turnedOn)).toEqual([
      expect.objectContaining({
        action: 'a2a.mounted',
        target: expect.objectContaining({ id: 'DORKOS_A2A_ENABLED' }),
      }),
    ]);
  });
});
