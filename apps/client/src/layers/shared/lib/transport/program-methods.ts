/**
 * Programs Transport method factory (DOR-5313).
 *
 * The app's side of `/api/programs`, through the generated API client. These
 * are plain calls: the window's `fetch` waits on "Confirm it's you" for a held
 * change, so a caller reads the change's own answer. The key a new program
 * answers with goes back to the caller and nowhere else.
 *
 * @module shared/lib/transport/program-methods
 */
import type {
  ProgramCreated,
  ProgramCreateInput,
  ProgramListPage,
  ProgramUpdateInput,
  ProgramView,
} from '@dorkos/shared/program-schemas';
import { createTransportApiClient } from './api-client';

/**
 * Create the program methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createProgramMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async listPrograms(query: { cursor?: string; limit?: number } = {}): Promise<ProgramListPage> {
      const answer = await api.call('program.list', { query });
      return answer as ProgramListPage;
    },

    async createProgram(input: ProgramCreateInput): Promise<ProgramCreated> {
      // The document also lists the hold's 428, which the window's `fetch` waits through.
      const answer = await api.call('program.create', { body: input });
      return answer as ProgramCreated;
    },

    async updateProgram(
      programId: string,
      change: Omit<ProgramUpdateInput, 'programId'>
    ): Promise<ProgramView> {
      const answer = await api.call('program.update', { path: { programId }, body: change });
      return answer as ProgramView;
    },

    async revokeProgram(programId: string): Promise<void> {
      await api.call('program.revoke', { path: { programId } });
    },
  };
}
