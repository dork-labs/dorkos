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
  McpTrustCandidateSchema,
  TrustedSourceSchema,
  type McpTrustCandidate,
  type PermissionSurface,
  type TrustedSource,
  type TrustedSourceAdd,
} from '@dorkos/shared/permissions';
import { useTransport } from '@/layers/shared/model';
import { permissionKeys } from './permission-keys';
import type { WriteOptions } from './use-outside-text';

/** The list as the page shows it. */
interface TrustedSourcesView {
  /** Every trusted source, in the order they were added. */
  sources: TrustedSource[];
  /** The ids among them whose reads count as outside text again. */
  trustEnded: string[];
}

/**
 * The entries of a list answer that fit a trusted source's shape. Anything else, an answer that
 * holds no list included, reads as nothing trusted.
 *
 * @param answer - What the server answered.
 */
function parseTrustedSources(answer: unknown): TrustedSourcesView {
  const { trustedSources: list, trustEnded } = (answer ?? {}) as Record<string, unknown>;
  const sources = (Array.isArray(list) ? list : []).flatMap((raw) => {
    const parsed = TrustedSourceSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
  return { sources, trustEnded: Array.isArray(trustEnded) ? trustEnded : [] };
}

/**
 * Every trusted source, and which of them reads no longer count as trusted.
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

/**
 * The MCP servers that can be trusted, each with its endpoint in words, every page joined. A
 * candidate that doesn't fit its shape is left out, never offered. Read only once a person picks
 * the MCP server kind.
 *
 * @param enabled - Whether to read them now; `false` until the MCP server kind is picked.
 * @returns The TanStack Query result for `GET /api/permissions/trusted-sources/mcp-candidates`.
 */
export function useMcpTrustCandidates(enabled = true) {
  const transport = useTransport();
  return useQuery({
    queryKey: permissionKeys.mcpTrustCandidates(),
    enabled,
    queryFn: async (): Promise<McpTrustCandidate[]> => {
      const answer = await transport.listMcpTrustCandidates();
      const list = Array.isArray(answer?.candidates) ? answer.candidates : [];
      return list.flatMap((raw) => {
        const parsed = McpTrustCandidateSchema.safeParse(raw);
        return parsed.success ? [parsed.data] : [];
      });
    },
  });
}

/** One add: the place (an MCP server by its candidate), and where it was added. */
interface AddTrustedSourceInput {
  entry: TrustedSourceAdd;
  surface: PermissionSurface;
}

/**
 * Trust a source. Not optimistic, like every permission write: it waits on the owner's
 * confirmation, and the list changes only when a fresh read says so.
 *
 * @param options - Whether the caller shows a failure itself.
 * @returns The TanStack mutation.
 */
export function useAddTrustedSource({ showsFailure = false }: WriteOptions = {}) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ entry, surface }: AddTrustedSourceInput) =>
      transport.addTrustedSource({ entry, surface }),
    meta: { suppressErrorToast: showsFailure },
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
