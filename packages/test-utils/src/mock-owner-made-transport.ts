/**
 * Agents you made on a mock `Transport` (spec `fewer-asks` §7.3): no agents,
 * nothing to ask, and every mark or answer succeeds and changes nothing.
 * Spread into `createMockTransport`.
 *
 * @module test-utils/mock-owner-made-transport
 */
import { vi } from 'vitest';
import type { Transport } from '@dorkos/shared/transport';

/** The methods {@link createMockOwnerMadeTransport} covers. */
type OwnerMadeMethods =
  'listOwnerMade' | 'setOwnerMade' | 'answerOwnerMadePrompt' | 'answerOwnerMadeMoved';

/** An empty "Agents you made" list where every write succeeds. */
export function createMockOwnerMadeTransport(): Pick<Transport, OwnerMadeMethods> {
  return {
    listOwnerMade: vi.fn().mockResolvedValue({ agents: [], askPerson: false, nextCursor: null }),
    setOwnerMade: vi.fn().mockResolvedValue({ changes: [], agents: [] }),
    answerOwnerMadePrompt: vi.fn().mockResolvedValue({ changes: [], agents: [] }),
    answerOwnerMadeMoved: vi.fn().mockResolvedValue({ changes: [], agents: [], eventId: null }),
  };
}
