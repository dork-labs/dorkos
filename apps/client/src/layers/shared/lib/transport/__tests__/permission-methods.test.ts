/**
 * The trusted-source reads join every page: an MCP server past the first page is still one the
 * add card can pick.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPermissionMethods } from '../permission-methods';

const methods = createPermissionMethods('/api');

afterEach(() => vi.unstubAllGlobals());

/** A candidate as the server words it. */
function candidate(server: string, id: string) {
  return {
    id,
    server,
    origin: 'global',
    endpoint: { transport: 'http', url: `https://${server}.example.com/mcp` },
    unpinned: false,
  };
}

describe('listMcpTrustCandidates', () => {
  it('reads every page, so a server on the second page can be picked', async () => {
    const pages = [
      { candidates: [candidate('docs', 'mcpc_000000000000000000000001')], nextCursor: 'c1' },
      { candidates: [candidate('notes', 'mcpc_000000000000000000000002')], nextCursor: null },
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(pages.shift())));
    vi.stubGlobal('fetch', fetchMock);
    const { candidates } = await methods.listMcpTrustCandidates();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String((fetchMock.mock.calls[1] as unknown[])[0])).toContain('cursor=c1');
    expect(candidates.map((found) => found.server)).toEqual(['docs', 'notes']);
  });
});
