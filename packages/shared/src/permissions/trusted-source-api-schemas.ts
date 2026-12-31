/**
 * The HTTP shapes of the trusted-source routes (spec `fewer-asks` §7.2): read the list, read the
 * MCP servers that can be added, add one, remove one.
 * All four are person-only; an Undo goes through the permission history’s own route.
 *
 * @module shared/permissions/trusted-source-api-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import { nextCursorOutput } from '../paging.js';
import { PermissionChangeSchema, PermissionSurfaceSchema } from './permission-schemas.js';
import {
  McpTrustCandidateIdSchema,
  TrustedSourceAddSchema,
  TrustedSourceSchema,
} from './trusted-source-shape.js';

extendZodWithOpenApiOnce();

/** `POST /api/permissions/trusted-sources` body. */
export const AddTrustedSourceBodySchema = z
  .object({
    entry: TrustedSourceAddSchema,
    /** Where the person added it; `settings` when left out. */
    surface: PermissionSurfaceSchema.optional(),
  })
  .openapi('AddTrustedSourceBody');

/** `POST /api/permissions/trusted-sources` body. */
export type AddTrustedSourceBody = z.infer<typeof AddTrustedSourceBodySchema>;

/** What an add or a remove answers: the change it made, and the list after it. */
export const TrustedSourcesChangeResponseSchema = z
  .object({
    /** The change recorded in the permission history; empty when the list already said so. */
    changes: z.array(PermissionChangeSchema),
    /** Every trusted source, after the write. */
    trustedSources: z.array(TrustedSourceSchema),
    /** The `permission.changed` event to Undo it by; `null` when nothing changed. */
    eventId: z.string().nullable(),
  })
  .openapi('TrustedSourcesChangeResponse');

/** What an add or a remove answers. */
export type TrustedSourcesChangeResponse = z.infer<typeof TrustedSourcesChangeResponseSchema>;

/**
 * `GET /api/permissions/trusted-sources`: one page of the trusted sources, oldest added first.
 */
export const TrustedSourceListResponseSchema = z
  .object({
    /** This page's trusted sources; an entry a hand edit broke is left out. */
    trustedSources: z.array(TrustedSourceSchema),
    /**
     * Ids of this page's entries whose reads count as outside text again, because agents changed
     * that app without asking.
     */
    trustEnded: z.array(z.string()),
    nextCursor: nextCursorOutput,
  })
  .openapi('TrustedSourceListResponse');

/** `GET /api/permissions/trusted-sources`. */
export type TrustedSourceListResponse = z.infer<typeof TrustedSourceListResponseSchema>;

/** Where an MCP server's config came from, as the add card says it. */
export const MCP_TRUST_CANDIDATE_ORIGINS = [
  'global',
  'project',
  'plugin',
  'injected',
  'other',
] as const;

/**
 * An MCP server's endpoint in words, for the add card: the address with no sign-in part and its
 * query's parameters by name only, or the command, its arguments, its folder and the NAMES of its
 * environment variables. Never a value.
 */
const McpTrustEndpointWordsSchema = z.discriminatedUnion('transport', [
  z.object({ transport: z.enum(['http', 'sse']), url: z.string() }),
  z.object({
    transport: z.literal('stdio'),
    command: z.string(),
    args: z.array(z.string()),
    cwd: z.string().nullable(),
    envNames: z.array(z.string()),
  }),
]);

/** One MCP server that can be trusted, bound to the endpoint shown. */
export const McpTrustCandidateSchema = z
  .object({
    /** What an add names; the server resolves it to the server and its endpoint. */
    id: McpTrustCandidateIdSchema,
    server: z.string(),
    origin: z.enum(MCP_TRUST_CANDIDATE_ORIGINS),
    endpoint: McpTrustEndpointWordsSchema,
    /** A launcher that fetches a package with no exact version: its code can change. */
    unpinned: z.boolean(),
  })
  .openapi('McpTrustCandidate');

/** One MCP server that can be trusted. */
export type McpTrustCandidate = z.infer<typeof McpTrustCandidateSchema>;

/** `GET /api/permissions/trusted-sources/mcp-candidates`: one page, by server name. */
export const McpTrustCandidateListResponseSchema = z
  .object({
    candidates: z.array(McpTrustCandidateSchema),
    nextCursor: nextCursorOutput,
  })
  .openapi('McpTrustCandidateListResponse');

/** `GET /api/permissions/trusted-sources/mcp-candidates`. */
export type McpTrustCandidateListResponse = z.infer<typeof McpTrustCandidateListResponseSchema>;
