/**
 * What a turn saw of its managed MCP servers' sign-ins (DOR-981): the evidence
 * a runtime reports, and the space side probes (`services/mesh/mcp-revocation.ts`,
 * whose module doc holds the whole reasoning). Shared because both sides of the
 * computer wall speak it (spec `computer-side-starts-alone`, C23b). Pure: no I/O,
 * no state, and never a verdict.
 *
 * @module shared/mcp-auth-evidence
 */

/**
 * What a turn observed: a session, where it ran, and the managed servers whose
 * connection was not healthy during it.
 */
export interface McpAuthEvidence {
  /** The session the turn ran in — where the card is drawn. */
  sessionId: string;
  /** That session's working directory, which is the agent's workspace. */
  cwd: string;
  /** The servers worth LOOKING at, by name. Never a verdict; see the module doc. */
  serverNames: string[];
}

/**
 * The port a runtime calls when a turn saw a managed server fail to connect.
 * Injected at boot so no runtime holds an opinion about OAuth, and absent in
 * tests that only care about turns.
 */
export type McpAuthEvidencePort = (evidence: McpAuthEvidence) => void;

/**
 * The servers in a turn's MCP status snapshot worth investigating — every one
 * that did not come up healthy.
 *
 * Deliberately coarse, and deliberately independent of anything the SDK words.
 * `failed` is what a bearer-carrying server reports when its token is refused,
 * and also what it reports when the host is down; `needs-auth` is the tokenless
 * refusal. Neither is trusted here, because neither can be: the reason is carried
 * in a prose `error` string and an `errorCode` the SDK does not surface at all
 * (both established empirically — see `mesh/mcp-revocation.ts`). Telling them apart is the
 * probe's job, so this only has to be a net wide enough to catch the real case.
 *
 * `pending` and `disabled` are excluded and are not near-misses: `pending` means
 * the snapshot was taken before that server finished connecting, and `disabled`
 * means nobody asked it to.
 *
 * @param servers - The runtime's per-turn status entries.
 */
export function mcpAuthEvidenceFrom(
  servers: ReadonlyArray<{ name: string; status?: string }>
): string[] {
  return servers
    .filter((server) => server.status === 'failed' || server.status === 'needs-auth')
    .map((server) => server.name);
}
