/**
 * The owner's trusted sources (spec `fewer-asks` §7.2): the list, adding one, removing one.
 *
 * The list shows only what the server's read answers. Nothing is added to it by hand: an add
 * that waits on the owner's confirmation, or answers anything else, shows up only once a fresh
 * read returns it. Every entry is checked against its shape, and one that doesn't fit is left
 * out, never shown as trusted.
 *
 * @module entities/permissions/model/use-trusted-sources
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  TrustedSourceSchema,
  type NewTrustedSource,
  type PermissionSurface,
  type TrustedSource,
} from '@dorkos/shared/permissions';
import { useTransport } from '@/layers/shared/model';
import { permissionKeys } from './permission-keys';

/**
 * The entries of a list answer that fit a trusted source's shape. Anything else, an answer that
 * holds no list included, reads as nothing trusted.
 *
 * @param answer - What the server answered.
 */
function parseTrustedSources(answer: unknown): TrustedSource[] {
  const list = (answer as { trustedSources?: unknown } | null | undefined)?.trustedSources;
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw) => {
    const parsed = TrustedSourceSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Every trusted source, in the order they were added.
 *
 * @returns The TanStack Query result for `GET /api/permissions/trusted-sources`.
 */
export function useTrustedSources() {
  const transport = useTransport();
  return useQuery({
    queryKey: permissionKeys.trustedSources(),
    queryFn: async () => parseTrustedSources(await transport.listTrustedSources()),
  });
}

/** One add: the place, and where it was added. */
interface AddTrustedSourceInput {
  entry: NewTrustedSource;
  surface: PermissionSurface;
}

/**
 * Trust a source. Not optimistic, like every permission write: it waits on the owner's
 * confirmation, and the list changes only when a fresh read says so.
 *
 * @returns The TanStack mutation.
 */
export function useAddTrustedSource() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ entry, surface }: AddTrustedSourceInput) =>
      transport.addTrustedSource({ entry, surface }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.all });
    },
  });
}

/**
 * Stop trusting a source, by its id. Not optimistic: the row stays until a fresh read drops it.
 *
 * @returns The TanStack mutation.
 */
export function useRemoveTrustedSource() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (entryId: string) => transport.removeTrustedSource(entryId),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.all });
    },
  });
}
