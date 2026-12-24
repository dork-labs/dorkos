/**
 * `cloud.start_link_flow` refuses a blank name for this computer at once,
 * before "Confirm it's you" holds the call, and holds every other start
 * (DOR-4991). The registry runs `requireConfirmation` before `invoke`, so a
 * call the hold lets through is answered by the handler's own refusal.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CapabilityDeps } from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import {
  ConfirmFirstRequired,
  requireConfirmation,
} from '../../capabilities/declarations/confirm-first.js';
import { createCloudAccountDomain } from '../cloud-account-capabilities.js';

const startLink = vi.fn(async () => ({
  userCode: 'ABCD1234',
  verificationUri: 'https://account.example.invalid/activate',
  expiresAt: '2026-07-03T00:30:00Z',
}));
const capability = createCloudAccountDomain({ startLink }).capabilities.find(
  (entry) => entry.id === 'cloud.start_link_flow'
)!;
const deps = {} as CapabilityDeps;

/** Whether the hold stops this input before the handler runs. */
async function held(input: { deviceName?: string }): Promise<boolean> {
  try {
    await requireConfirmation(capability, input, undefined, deps, {} as CapabilityHandlerContext);
    return false;
  } catch (error) {
    if (error instanceof ConfirmFirstRequired) return true;
    throw error;
  }
}

describe('starting a link with a name for this computer', () => {
  it('holds a start with a name, or with none, for "Confirm it’s you"', async () => {
    expect(await held({ deviceName: 'Front desk' })).toBe(true);
    expect(await held({})).toBe(true);
  });

  it('lets a blank name past the hold, and the handler refuses it without starting a link', async () => {
    expect(await held({ deviceName: ' \u200b ' })).toBe(false);
    await expect(
      capability.invoke(deps, { deviceName: ' \u200b ' }, {} as CapabilityHandlerContext)
    ).rejects.toMatchObject({ payload: { code: 'CLOUD_DEVICE_NAME_MISSING' } });
    expect(startLink).not.toHaveBeenCalled();
  });
});
