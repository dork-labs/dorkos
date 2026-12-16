/**
 * Shared metadata for the external MCP server (`/mcp`): the server icon.
 * A tool's annotations come from its capability's tier and overrides
 * (`capabilities/mcp-projection.ts`), no longer from a preset table here.
 *
 * @module services/core/mcp-tool-metadata
 */
import type { Icon } from '@modelcontextprotocol/sdk/types.js';

/**
 * DorkOS "D" glyph, 1024x1024, matching `apps/desktop/build/icon.svg` — the
 * only square DorkOS icon mark in the repo (the wordmark SVGs under
 * `apps/site/public/images/` are wide banners, not icon-shaped). Embedded as
 * a base64 data URI rather than referenced by path since the external MCP
 * server has no static-asset route and no guaranteed public base URL to
 * resolve a relative path against.
 */
const SERVER_ICON_SVG_BASE64 =
  'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHZpZXdCb3g9IjAgMCAxMDI0IDEwMjQiIGZpbGw9Im5vbmUiPgogIDxyZWN0IHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIHJ4PSIxODAiIGZpbGw9IiMxQTFBMUEiLz4KICA8IS0tICJEIiBnbHlwaCBmcm9tIHRoZSBET1JLIHdvcmRtYXJrLCBjZW50ZXJlZCBhbmQgc2NhbGVkIHRvIGZpbGwgdGhlIGljb24gLS0+CiAgPGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMjEyLCAyMTIpIHNjYWxlKDEuNSkiPgogICAgPHBhdGggZD0iTTI5Mi4zMzMgMC4xMjdMMzk5LjgzMyA5Ni4xMjdMNDAwIDk2LjI3NlYyOTIuMjA3TDI5Mi4yMDcgNDAwSDBWMEgyOTIuMTlMMjkyLjMzMyAwLjEyN1pNMTM0LjUgMTQ4VjI0OUgyMzUuNVYxNDhIMTM0LjVaIiBmaWxsPSIjRkZGRkZGIi8+CiAgPC9nPgo8L3N2Zz4K';

/**
 * Server-level icon advertised in the `initialize` response's
 * `serverInfo.icons`. The MCP SDK's `registerTool()` config (1.29.0) does not
 * expose a per-tool `icons` field — only the wire-level `Tool` schema has
 * one — so per-tool icons aren't reachable without dropping to the low-level
 * `Server` API; see the PR description.
 */
export const SERVER_ICONS: Icon[] = [
  {
    src: `data:image/svg+xml;base64,${SERVER_ICON_SVG_BASE64}`,
    mimeType: 'image/svg+xml',
    sizes: ['any'],
  },
];
