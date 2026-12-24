/**
 * The bounds every DorkOS MCP server and transport puts on a request before it reads it.
 *
 * Plain constants, so both sides use one copy (spec `computer-side-starts-alone` §5.14): the
 * space's MCP servers and routes, and the computer's per-turn connector listener. It is pure:
 * no I/O and no space state, two numbers only.
 *
 * @module shared/mcp-limits
 */

/** Bound MCP work before schema validation (GHSA-46jr-4wx8-v453). */
export const MCP_SERVER_OPTIONS = { maxToolInputElements: 10_000 } as const;

/** Matches the existing 1 MiB JSON parser cap, including unparsed transport bodies. */
export const MCP_MAX_REQUEST_BODY_BYTES = 1024 * 1024;
