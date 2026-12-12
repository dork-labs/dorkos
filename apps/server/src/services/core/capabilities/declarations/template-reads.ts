/**
 * How the template and Shape catalog capabilities class what they return, for
 * `DORKOS_TOOL_READS` (`../dorkos-tool-reads.ts`, which spreads this table in).
 * Split out of that file so it stays under the line limit.
 *
 * @module services/core/capabilities/declarations/template-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/** The catalogs a new agent starts from, each with what it returns. */
export const TEMPLATE_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The template catalog: what is on this computer, written by the team.
  'templates.list': 'local',
  // A person's own templates (DOR-4978): the entry the caller sent, or its id.
  'templates.create': 'local',
  'templates.delete': 'local',
  // The installed Shapes on `/api/shapes` (DOR-4978): names and flags of what the team installed.
  'shapes.list': 'local',
};
