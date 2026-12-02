import { z } from 'zod';

/** Content type of an MCP JSON error reply. */
export const JSON_TYPE = { 'content-type': /^application\/json\b/ };

/** A JSON-RPC error envelope, as every `/mcp` refusal is written. */
export const rpcError = (code: number, message: string) => ({
  jsonrpc: '2.0',
  error: { code, message },
  id: null,
});
/** Content type of a streamed MCP reply. */
export const STREAM = { 'content-type': /^text\/event-stream\b/ };
/** A streamed RPC response shows that the request reached the real handler. */
export const ADMITTED = {
  status: 200,
  headers: STREAM,
  schema: z.string().regex(/^data:.*"jsonrpc"\s*:\s*"2\.0"/m),
};
