/**
 * The programs slice of the mock Transport (DOR-5313), and a factory for one program.
 *
 * @module test-utils/mock-programs
 */
import { vi } from 'vitest';
import type { ProgramView } from '@dorkos/shared/program-schemas';
import type { Transport } from '@dorkos/shared/transport';

/** The program methods of the Transport port. */
type ProgramMethods = Pick<
  Transport,
  'listPrograms' | 'createProgram' | 'updateProgram' | 'revokeProgram'
>;

/**
 * One program at the lowest level that reads only its own chats, overridden field by field.
 *
 * @param overrides - The fields this test cares about.
 */
export function createMockProgram(overrides: Partial<ProgramView> = {}): ProgramView {
  return {
    programId: 'key-nightly',
    name: 'Nightly report',
    level: null,
    wordsTrusted: false,
    reach: 'own',
    carriedOver: false,
    files: false,
    savedKey: false,
    enabled: true,
    createdAt: new Date(0).toISOString(),
    expiresAt: null,
    ...overrides,
  };
}

/** Mock program methods: an empty list, and writes a test must stub before using. */
export function programsTransportMocks(): ProgramMethods {
  return {
    listPrograms: vi.fn().mockResolvedValue({ programs: [], nextCursor: null }),
    createProgram: vi.fn().mockRejectedValue(new Error('createProgram not mocked')),
    updateProgram: vi.fn().mockRejectedValue(new Error('updateProgram not mocked')),
    revokeProgram: vi.fn().mockRejectedValue(new Error('revokeProgram not mocked')),
  };
}
