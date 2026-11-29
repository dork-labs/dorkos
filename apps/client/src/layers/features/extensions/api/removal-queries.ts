/**
 * Removing an extension and forgetting an approval whose extension is gone
 * (DOR-3541, DOR-3372). Both are person-only on the server; these hooks are
 * the app's path to them.
 *
 * @module features/extensions/api/removal-queries
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { extensionQueryKeys } from '@/layers/entities/extension';
import { extensionApiUrl } from '../model/extension-api-url';
import { readResponseError } from '@/layers/shared/lib';
import { pageQuery, readAllPages } from '@/layers/shared/lib/read-all-pages';

/** An approval left behind by an extension that is no longer installed. */
export interface StaleApproval {
  /** The extension id the approval names. */
  id: string;
  /** The folder it was given to, when the server recorded one. */
  path: string | null;
  /** The plugin that carried it, when it came inside one. */
  plugin: string | null;
}

/** The query key for the approvals left behind. Under `['extensions']`, so one refresh covers it. */
export const staleApprovalsKey = [...extensionQueryKeys.all, 'stale-approvals'] as const;

/** Read the server's answer, or throw its sentence. */
async function answer<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) {
    const body = await readResponseError(res, `${fallback} The server answered ${res.status}.`);
    throw new Error(body.message);
  }
  return (res.status === 204 ? undefined : res.json()) as Promise<T>;
}

/** Approvals whose extension is installed nowhere, A–Z. */
export function useStaleApprovals() {
  return useQuery({
    queryKey: staleApprovalsKey,
    queryFn: async ({ signal }) => {
      const { rows } = await readAllPages(
        async (cursor) =>
          answer<{ approvals: StaleApproval[]; nextCursor: string | null }>(
            await fetch(extensionApiUrl(`/extensions/stale-approvals${pageQuery(cursor)}`), {
              signal,
            }),
            'Couldn’t check for approvals left behind.'
          ),
        (page) => page.approvals,
        '/extensions/stale-approvals'
      );
      return rows.sort((a, b) => a.id.localeCompare(b.id));
    },
  });
}

/** Refresh the extension list and the approvals left behind. */
function useRefreshExtensions() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: extensionQueryKeys.all });
}

/** Remove an installed extension: its folder and everything it was allowed. */
export function useRemoveExtension() {
  const refresh = useRefreshExtensions();
  return useMutation<{ removed: string }, Error, string>({
    mutationFn: async (id) =>
      answer(
        await fetch(extensionApiUrl(`/extensions/${id}/installation`), { method: 'DELETE' }),
        `Couldn’t remove ${id}.`
      ),
    onSettled: refresh,
  });
}

/** Forget the approval of an extension whose folder is gone. */
export function useForgetApproval() {
  const refresh = useRefreshExtensions();
  return useMutation<void, Error, string>({
    mutationFn: async (id) =>
      answer(
        await fetch(extensionApiUrl(`/extensions/${id}/forget`), { method: 'POST' }),
        `Couldn’t forget ${id}.`
      ),
    onSettled: refresh,
  });
}
