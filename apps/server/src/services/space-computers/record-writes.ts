/**
 * Which capabilities write the computer record, an agent's placement or the
 * machine list, by id (spec `space-computer-contract` §5.3 row 1 and §15.4).
 * The one rule, owned here, read in two places:
 *
 * - census 1 (`__tests__/computer-record-census.test.ts`) holds every such
 *   capability to a person's write with no MCP surface;
 * - the home refuses every such call from an agent computer
 *   (`core/capabilities/wire/wire-table.ts`, row 1). Startup hands it this rule
 *   (`startup/space-computers.ts`), so nothing outside this domain imports it.
 *
 * A new action of that kind takes one of these prefixes, so both hold it
 * without a change elsewhere. Each id spelled with hyphens is matched spelled
 * with underscores too.
 *
 * @module services/space-computers/record-writes
 */

const RECORD_WRITE_PREFIXES: readonly string[] = [
  'computers.',
  'computer.',
  'space-computers.',
  'space_computers.',
  'agent-computers.',
  'agent_computers.',
  'machine.',
  'machines.',
  'placements.',
  'hosts.',
  'agents.place',
];

/**
 * Whether a capability with this id writes the computer record, an agent's placement or the
 * machine list.
 *
 * @param id - The capability id, or the gate name a moved tool keeps.
 */
export function writesComputerRecord(id: string): boolean {
  return RECORD_WRITE_PREFIXES.some((prefix) => id.startsWith(prefix));
}
