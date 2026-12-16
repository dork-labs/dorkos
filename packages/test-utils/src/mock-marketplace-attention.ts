/**
 * Transport mocks for what in the Marketplace waits on a person: global
 * packages held back from sessions, the background update check's notices
 * (DOR-3069), and undoing an update (DOR-4852), kept out of
 * `mock-factories.ts`, which may only shrink.
 *
 * @module test-utils/mock-marketplace-attention
 */
import { vi } from 'vitest';
import type { Transport } from '@dorkos/shared/transport';

/** The held-back and update-notice reads of a mock transport: nothing waiting. */
export function marketplaceAttentionTransportMocks(): Pick<
  Transport,
  | 'reviewHeldBackPackage'
  | 'listHeldBackPackages'
  | 'listUpdateNotices'
  | 'skipSecurityUpdate'
  | 'revertMarketplaceUpdate'
> {
  return {
    reviewHeldBackPackage: vi.fn().mockResolvedValue(undefined),
    listHeldBackPackages: vi.fn().mockResolvedValue([]),
    listUpdateNotices: vi
      .fn()
      .mockResolvedValue({ mode: 'all', security: [], skipped: [], behindCount: 0 }),
    skipSecurityUpdate: vi.fn().mockResolvedValue(undefined),
    revertMarketplaceUpdate: vi
      .fn()
      .mockResolvedValue({ packageName: 'flow', version: '1.0.0', warnings: [] }),
  };
}
