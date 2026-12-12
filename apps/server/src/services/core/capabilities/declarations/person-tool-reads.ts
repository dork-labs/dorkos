/**
 * How the file browser and an agent folder's MCP servers class what they return, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of
 * that file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/person-tool-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The file browser's and the MCP config read's capabilities (DOR-4978), each with what it returns. */
export const PERSON_TOOL_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The file browser: a file's text can come from anywhere.
  'files.read_text': 'outside',
  'files.save': 'local',
  'files.create': 'local',
  'files.delete': 'local',
  'files.rename': 'local',
  'files.copy': 'local',
  'files.reveal': 'local',
  // The file lists: names are labels, as folder names are.
  'files.list': 'local',
  'files.list_tree': 'local',
  // A folder's MCP servers: names from its `.mcp.json`, and a server's own error text.
  'mcp.config': 'outside',
};
