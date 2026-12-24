/**
 * The owner's trusted sources (spec `fewer-asks` §7.2): places the owner says only the team can
 * write to, so text an agent reads there does not mark its turn. Stored in `~/.dork/config.json`
 * under `permissions.trustedSources`, written only through the person-only permission routes.
 *
 * Plain Zod, no OpenAPI names: `config-permissions.ts` builds the config section from this, and
 * nothing `config-schema.ts` reaches may register a schema (see that module's note).
 *
 * An entry names a place by its kind:
 *
 * - `connection`: one connected account, by the connection DorkOS verified. `scope` narrows it to
 *   a workspace, team, project, repo or folder inside that account; a narrowed entry matches
 *   nothing until that app's reads can name the scope, so it never trusts more than it says.
 * - `host`: a network host, for every reader alike (shell commands, web pages). `path` narrows it
 *   to an `owner` or `owner/name` on that host.
 * - `mcp-server`: another MCP server, by the name it is configured under and the endpoint it was
 *   added with (`endpoint`, a SHA-256 hex the server computed from the server's address or command).
 *   A stored entry with no endpoint matches nothing. A person never types the endpoint: an add
 *   names one of the server's MCP candidates (`TrustedSourceAddSchema`), and the server resolves it.
 * - `local-path`: a folder or file on this computer, by its absolute path.
 *
 * @module shared/permissions/trusted-source-shape
 */
import { z } from 'zod';

/** The kinds of trusted source. */
export const TRUSTED_SOURCE_KINDS = ['connection', 'host', 'mcp-server', 'local-path'] as const;

/** One of {@link TRUSTED_SOURCE_KINDS}. */
export type TrustedSourceKind = (typeof TRUSTED_SOURCE_KINDS)[number];

/** The scopes a connection entry can be narrowed to. */
export const TRUSTED_CONNECTION_SCOPES = [
  'workspace',
  'team',
  'project',
  'repo',
  'folder',
] as const;

/**
 * The hosts whose addresses start with `owner/name`, so a read there can name its repo. A host
 * entry's `path` matches only on these.
 */
export const TRUSTED_CODE_HOSTS: readonly string[] = ['github.com', 'gitlab.com', 'bitbucket.org'];

/** The most trusted sources one install keeps. */
export const MAX_TRUSTED_SOURCES = 200;

/** A trusted source's id, minted by the server when it is added. */
export const TrustedSourceIdSchema = z.string().regex(/^ts_[a-z0-9]{8,40}$/);

/** A host name, lowercase, with no port: the same names a read's source records. */
const HostSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/);

/** `owner` or `owner/name` on a host. */
const HostPathSchema = z.string().regex(/^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/);

/** A connected account, optionally narrowed to one place inside it. */
const ConnectionEntry = z.strictObject({
  kind: z.literal('connection'),
  connectionId: z.string().regex(/^[\w:.-]{1,200}$/),
  /** The app it belongs to, for the page's label. */
  toolkit: z
    .string()
    .regex(/^[\w.-]{1,80}$/)
    .optional(),
  scope: z
    .strictObject({ kind: z.enum(TRUSTED_CONNECTION_SCOPES), value: z.string().min(1).max(200) })
    .optional(),
});

/** A network host, optionally one owner or repo on it. */
const HostEntry = z.strictObject({
  kind: z.literal('host'),
  host: HostSchema,
  path: HostPathSchema.optional(),
});

/** An MCP server's endpoint fingerprint: SHA-256, lowercase hex. */
export const McpEndpointFingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** An MCP server's configured name. No `__`: `mcp__<server>__<tool>` could not say where it ends. */
export const TrustedMcpServerNameSchema = z.string().regex(/^(?!.*__)[\w.:-]{1,120}$/);

/** Another MCP server, by its configured name and the endpoint it was added with. */
const McpServerEntry = z.strictObject({
  kind: z.literal('mcp-server'),
  server: TrustedMcpServerNameSchema,
  /** Required on every new add; an entry stored without one parses, and matches nothing. */
  endpoint: McpEndpointFingerprintSchema.optional(),
});

/** An MCP trust candidate's id, issued by the server's candidate read. */
export const McpTrustCandidateIdSchema = z.string().regex(/^mcpc_[0-9a-f]{24}$/);

/** An MCP server as a person adds it: the candidate they picked, which the server resolves. */
const McpServerPick = z.strictObject({
  kind: z.literal('mcp-server'),
  candidate: McpTrustCandidateIdSchema,
});

/** A folder or file on this computer. */
const LocalPathEntry = z.strictObject({
  kind: z.literal('local-path'),
  path: z.string().min(2).max(1024).regex(/^\//, 'an absolute path'),
});

/** A trusted source as it is stored, before its id and time: what the list keys and labels. */
export const NewTrustedSourceSchema = z.discriminatedUnion('kind', [
  ConnectionEntry,
  HostEntry,
  McpServerEntry,
  LocalPathEntry,
]);

/** A trusted source as it is stored, before its id and time. */
export type NewTrustedSource = z.infer<typeof NewTrustedSourceSchema>;

/**
 * A trusted source as a person adds it: a connection, host or folder as stored, or an MCP server
 * by the candidate the server issued, never by an endpoint the caller typed.
 */
export const TrustedSourceAddSchema = z.discriminatedUnion('kind', [
  ConnectionEntry,
  HostEntry,
  McpServerPick,
  LocalPathEntry,
]);

/** A trusted source as a person adds it. */
export type TrustedSourceAdd = z.infer<typeof TrustedSourceAddSchema>;

/** The fields every stored entry carries. */
const StoredFields = {
  id: TrustedSourceIdSchema,
  /** When it was added, ISO 8601. */
  addedAt: z.string().datetime(),
};

/** One stored trusted source. */
export const TrustedSourceSchema = z.discriminatedUnion('kind', [
  ConnectionEntry.extend(StoredFields),
  HostEntry.extend(StoredFields),
  McpServerEntry.extend(StoredFields),
  LocalPathEntry.extend(StoredFields),
]);

/** One stored trusted source. */
export type TrustedSource = z.infer<typeof TrustedSourceSchema>;

/**
 * The stored list, as the config file holds it. Each entry is only required to name its kind: one
 * a hand edit broke is skipped by every reader (each checks it against {@link TrustedSourceSchema}),
 * so it never makes the whole config file read as damaged. The writes hold it to
 * {@link MAX_TRUSTED_SOURCES}.
 */
export const TrustedSourcesSchema = z.array(z.looseObject({ kind: z.string() }));

/**
 * One key per place, so the same place is never listed twice: the kind and every field that
 * names it, lowercased where the reader compares without case.
 *
 * @param entry - The entry, stored or new.
 */
export function trustedSourcePlaceKey(entry: NewTrustedSource): string {
  switch (entry.kind) {
    case 'connection':
      return JSON.stringify([
        entry.kind,
        entry.connectionId,
        entry.scope?.kind ?? null,
        entry.scope?.value ?? null,
      ]);
    case 'host':
      return JSON.stringify([entry.kind, entry.host, entry.path?.toLowerCase() ?? null]);
    case 'mcp-server':
      // The same name at another endpoint is another place.
      return JSON.stringify([entry.kind, entry.server, entry.endpoint ?? null]);
    case 'local-path':
      return JSON.stringify([entry.kind, entry.path.replace(/\/+$/, '') || '/']);
  }
}

/**
 * What a person calls a trusted source, for the history's sentence ("github.com/acme: Trusted").
 *
 * @param entry - The entry, stored or new.
 */
export function trustedSourceLabel(entry: NewTrustedSource): string {
  switch (entry.kind) {
    case 'connection': {
      const app = entry.toolkit ? `${entry.toolkit} connection` : 'A connection';
      return entry.scope ? `${app} (${entry.scope.kind} ${entry.scope.value})` : app;
    }
    case 'host':
      return entry.path ? `${entry.host}/${entry.path}` : entry.host;
    case 'mcp-server':
      return `${entry.server} server`;
    case 'local-path': {
      // The folder's own name only: the history is read in places a full path shouldn't reach.
      const name = entry.path.replace(/\/+$/, '').split('/').pop();
      return name ? `The ${name} folder` : 'A folder on this computer';
    }
  }
}

/**
 * How a trusted-source change's value reads: `'trusted'` is Trusted, anything else Not trusted.
 *
 * @param value - The recorded `before` or `after`.
 */
export function trustedSourceWord(value: string | null): string {
  return value === 'trusted' ? 'Trusted' : 'Not trusted';
}
