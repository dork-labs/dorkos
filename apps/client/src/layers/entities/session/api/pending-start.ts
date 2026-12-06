import { z } from 'zod';
import { responseErrorDetails } from '@/layers/shared/lib';

const pendingStartBody = z.object({
  runId: z.ulid(),
  startState: z.enum(['starting', 'stopping', 'stopped']),
  startTitle: z.string().optional(),
});

/** A verified mini-app start whose runtime has no readable chat yet. */
export interface PendingSessionStart {
  sessionId: string;
  runId: string;
  state: 'starting' | 'stopping' | 'stopped';
  title?: string;
}

/** Read the server's exact pending-start response without creating a native chat row. */
export function readPendingSessionStart(
  sessionId: string,
  error: unknown
): PendingSessionStart | undefined {
  const refusal = responseErrorDetails(error);
  if (refusal?.status !== 409 || refusal.code !== 'session_start_pending') return undefined;
  const parsed = pendingStartBody.safeParse(refusal.body);
  if (!parsed.success) return undefined;
  const { runId, startState, startTitle } = parsed.data;
  return { sessionId, runId, state: startState, ...(startTitle ? { title: startTitle } : {}) };
}
