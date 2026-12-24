/**
 * The owner's trusted sources (spec `fewer-asks` §7.2), as Settings → Permissions reads and
 * changes them. A slice of the `Transport` (`transport-slices.ts`). Every call is a person's.
 *
 * @module shared/transport-trusted-sources
 */
import type {
  AddTrustedSourceBody,
  McpTrustCandidateListResponse,
  TrustedSourceListResponse,
  TrustedSourcesChangeResponse,
} from './permissions/trusted-source-api-schemas.js';

/** Read, add and remove trusted sources. The server refuses every caller but a person. */
export interface TrustedSourcesTransport {
  /** Every trusted source, every page read (`GET /api/permissions/trusted-sources`). */
  listTrustedSources(): Promise<TrustedSourceListResponse>;
  /**
   * The MCP servers that can be trusted, each with its endpoint in words, every page read
   * (`GET /api/permissions/trusted-sources/mcp-candidates`).
   */
  listMcpTrustCandidates(): Promise<McpTrustCandidateListResponse>;
  /**
   * Trust a source (`POST /api/permissions/trusted-sources`). A raise: it answers once the owner
   * confirms it's them.
   *
   * @param body - The place, and where it was added.
   */
  addTrustedSource(body: AddTrustedSourceBody): Promise<TrustedSourcesChangeResponse>;
  /**
   * Stop trusting a source (`DELETE /api/permissions/trusted-sources/:entryId`). Answers at once.
   *
   * @param entryId - The entry's id.
   */
  removeTrustedSource(entryId: string): Promise<TrustedSourcesChangeResponse>;
}
