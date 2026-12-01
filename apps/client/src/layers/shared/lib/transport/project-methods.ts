/**
 * Project Transport methods factory (HTTP adapter) — the git main checkouts
 * the server knows (spec `flow-multiproject` §6.1). Talks to the
 * `/api/projects` routes through the generated API client (DOR-5473);
 * read-only.
 *
 * @module shared/lib/transport/project-methods
 */
import type { ProjectInfo, ProjectRef } from '@dorkos/shared/project-schemas';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/** Create the project methods bound to a base URL. */
export function createProjectMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // The list comes in pages, by name (DOR-4982); every screen shows it whole.
    async listProjects(): Promise<ProjectInfo[]> {
      type Page = { projects: ProjectInfo[]; nextCursor: string | null };
      // A capability's answer types a person's-yes wait beside the page; a read never waits.
      const read = async (cursor?: string) =>
        (await api.call('projects.list', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as Page;
      return (await readAllPages(read, (page) => page.projects, '/projects')).rows;
    },

    async resolveProject(cwd: string): Promise<ProjectRef | null> {
      return (await api.call('projects.find_project', { query: { cwd } })).project;
    },
  };
}
