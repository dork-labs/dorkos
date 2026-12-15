/**
 * An agent's memory tidy, as its Memory page shows it (DOR-4308, DOR-4312):
 * how full the memory is, what the tidy did, its setting, tidy now, and Undo.
 *
 * Every write here is a person-only route. The setting is the person's, kept by
 * the server, never in the agent's own manifest, so an agent can't change it.
 *
 * @module features/profile/model/use-memory-tidy
 */
import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MemoryTidyMode, MemoryTidyStatus } from '@dorkos/shared/memory-tidy';
import { useTransport } from '@/layers/shared/model';
import { agentKeys } from '@/layers/entities/agent';

/** Query keys for the memory tidy. */
export const memoryTidyKeys = {
  all: ['memory-tidy'] as const,
  agent: (agentId: string) => ['memory-tidy', agentId] as const,
};

/** How often the status is re-read while a tidy waits to run. */
const QUEUED_POLL_MS = 5_000;

/**
 * Read and act on one agent's memory tidy.
 *
 * While a tidy is queued the status is re-read every few seconds. When the
 * queued tidy finishes, and after an Undo, the agent is re-read too: its
 * `MEMORY.md` changed under the editor above.
 *
 * @param agentId - The agent's registry id, or `null` to ask for nothing.
 */
export function useMemoryTidy(agentId: string | null) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const key = memoryTidyKeys.agent(agentId ?? '');

  const status = useQuery({
    queryKey: key,
    queryFn: () => transport.getMemoryTidyStatus(agentId!),
    enabled: agentId !== null,
    refetchInterval: (query) => (query.state.data?.queued ? QUEUED_POLL_MS : false),
  });

  // `queued` stays true while the tidy runs, so it goes false only once the write
  // is done: re-read the agent then, so the editor shows what is on disk now (it
  // keeps an unsaved draft regardless).
  const queued = status.data?.queued ?? false;
  const wasQueued = useRef(queued);
  useEffect(() => {
    if (wasQueued.current && !queued) {
      void queryClient.invalidateQueries({ queryKey: agentKeys.all });
    }
    wasQueued.current = queued;
  }, [queued, queryClient]);

  const setMode = useMutation({
    mutationFn: (mode: MemoryTidyMode | 'default') => transport.setMemoryTidyMode(agentId!, mode),
    meta: { errorLabel: 'Couldn’t change the tidy setting' },
    // The answer is the mode now in force: show it at once, then re-read the rest.
    onSuccess: (next) =>
      queryClient.setQueryData<MemoryTidyStatus>(key, (old) => (old ? { ...old, ...next } : old)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const run = useMutation({
    mutationFn: () => transport.runMemoryTidy(agentId!),
    meta: { errorLabel: 'Couldn’t start a tidy' },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const undo = useMutation({
    mutationFn: (runId: string) => transport.undoMemoryTidy(agentId!, runId),
    meta: { errorLabel: 'Couldn’t undo that tidy' },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
      ]),
  });

  return { status, setMode, run, undo };
}
