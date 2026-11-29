/**
 * The owner's programs (DOR-5313): their API keys, and what each may do, on
 * `/api/programs`. These back Settings → Login & security → Programs.
 *
 * Making a program, or giving one more, waits on "Confirm it's you" inside the
 * call. A new program's key comes back from {@link useCreateProgram}'s `run`
 * and nowhere else: it is never put in a query, so nothing keeps it once the
 * dialog that shows it closes.
 *
 * @module features/auth/model/use-programs
 */
import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ProgramCreated,
  ProgramCreateInput,
  ProgramUpdateInput,
  ProgramView,
} from '@dorkos/shared/program-schemas';
import { useTransport } from '@/layers/shared/model';

/** TanStack Query key for the owner's programs. */
export const programsKey = ['programs'] as const;

/** The biggest page the server answers, so a list is one call for nearly everyone. */
const PAGE = 200;

/** Every program the owner has, newest made first, page after page. */
export function usePrograms() {
  const transport = useTransport();
  return useQuery<ProgramView[]>({
    queryKey: programsKey,
    queryFn: async () => {
      const all: ProgramView[] = [];
      let cursor: string | undefined;
      do {
        const page = await transport.listPrograms({ limit: PAGE, ...(cursor ? { cursor } : {}) });
        all.push(...page.programs);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return all;
    },
    staleTime: 30_000,
  });
}

/** A failed change, as the section shows it: the server's own words. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Make a program. Resolves it with its key, shown once, or `null` when it was refused. */
export function useCreateProgram() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (input: ProgramCreateInput): Promise<ProgramCreated | null> => {
      setIsPending(true);
      setError(null);
      try {
        return await transport.createProgram(input);
      } catch (err) {
        setError(messageOf(err, 'Couldn’t make the program. Try again.'));
        return null;
      } finally {
        setIsPending(false);
        await queryClient.invalidateQueries({ queryKey: programsKey });
      }
    },
    [transport, queryClient]
  );

  return { run, isPending, error, reset: () => setError(null) };
}

/** Change a program. Resolves `true` once it changed. */
export function useUpdateProgram() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (programId: string, change: Omit<ProgramUpdateInput, 'programId'>): Promise<boolean> => {
      setIsPending(true);
      setError(null);
      try {
        await transport.updateProgram(programId, change);
        return true;
      } catch (err) {
        setError(messageOf(err, 'Couldn’t change the program. Try again.'));
        return false;
      } finally {
        setIsPending(false);
        await queryClient.invalidateQueries({ queryKey: programsKey });
      }
    },
    [transport, queryClient]
  );

  return { run, isPending, error, reset: () => setError(null) };
}

/** Revoke a program. Resolves `true` once its key stopped working. */
export function useRevokeProgram() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (programId: string): Promise<boolean> => {
      setPendingId(programId);
      setError(null);
      try {
        await transport.revokeProgram(programId);
        return true;
      } catch (err) {
        setError(messageOf(err, 'Couldn’t revoke the program. Try again.'));
        return false;
      } finally {
        setPendingId(null);
        await queryClient.invalidateQueries({ queryKey: programsKey });
      }
    },
    [transport, queryClient]
  );

  return { run, pendingId, error, reset: () => setError(null) };
}
