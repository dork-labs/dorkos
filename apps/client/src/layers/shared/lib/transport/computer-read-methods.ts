/**
 * This computer's own reads (DOR-4978): what each runtime needs, the memory
 * backend, keep-awake, a folder's git status and an OpenRouter sign-in's
 * status, each a capability's own path, through the generated API client
 * (DOR-5473). Also its folders and a runtime's slash commands, two lists that
 * come in pages (DOR-4982) and are read whole here.
 *
 * @module shared/lib/transport/computer-read-methods
 */
import type { SystemRequirements } from '@dorkos/shared/agent-runtime';
import type { MemoryProviderStatus } from '@dorkos/shared/memory-provider';
import type { OpenRouterOAuthStatus } from '@dorkos/shared/runtime-connect';
import type {
  BrowseDirectoryResponse,
  CommandRegistry,
  GitStatusError,
  GitStatusResponse,
  KeepAwakeStatus,
} from '@dorkos/shared/schemas';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/**
 * Create this computer's read methods bound to a base URL.
 *
 * @param baseUrl - Server base URL
 */
export function createComputerReadMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // The document also lists the capability mount's 202 approval answer, which
    // a person's own read never gets; the cast keeps today's type.
    async browseDirectory(
      dirPath?: string,
      showHidden?: boolean
    ): Promise<BrowseDirectoryResponse> {
      const query = { path: dirPath, showHidden: showHidden || undefined, limit: LIST_PAGE_LIMIT };
      const read = async (cursor?: string) =>
        (await api.call('directory.browse', {
          query: { ...query, ...(cursor && { cursor }) },
        })) as BrowseDirectoryResponse & { nextCursor: string | null };
      const { first, rows } = await readAllPages(read, (page) => page.entries, '/directory');
      return { path: first.path, entries: rows, parent: first.parent };
    },

    // `refresh` goes with the first page only: each page reads the registry again.
    async getCommands(
      refresh = false,
      cwd?: string,
      opts?: { sessionId?: string; runtime?: string }
    ): Promise<CommandRegistry> {
      const query = {
        cwd,
        sessionId: opts?.sessionId,
        runtime: opts?.runtime,
        limit: LIST_PAGE_LIMIT,
      };
      type Page = CommandRegistry & { nextCursor: string | null };
      // A capability's answer types a person's-yes wait beside the page; a read never waits.
      const read = async (cursor?: string) =>
        (await api.call('commands.list', {
          query: {
            refresh: refresh && !cursor ? ('true' as const) : undefined,
            ...query,
            ...(cursor && { cursor }),
          },
        })) as Page;
      const { first, rows } = await readAllPages(read, (page) => page.commands, '/commands');
      return { commands: rows, lastScanned: first.lastScanned };
    },

    async getGitStatus(cwd?: string): Promise<GitStatusResponse | GitStatusError> {
      return (await api.call('git.status', { query: { dir: cwd } })) as
        GitStatusResponse | GitStatusError;
    },

    async checkRequirements(): Promise<SystemRequirements> {
      return (await api.call('system.requirements', {})) as SystemRequirements;
    },

    async getKeepAwake(): Promise<KeepAwakeStatus> {
      return (await api.call('keep-awake.status', {})) as KeepAwakeStatus;
    },

    async getMemoryProviderStatus(): Promise<MemoryProviderStatus> {
      return (await api.call('system.memory', {})) as MemoryProviderStatus;
    },

    async getOpenRouterOAuthStatus(state: string): Promise<OpenRouterOAuthStatus> {
      return (await api.call('runtimes.openrouter_sign_in_status', {
        query: { state },
      })) as OpenRouterOAuthStatus;
    },
  };
}
