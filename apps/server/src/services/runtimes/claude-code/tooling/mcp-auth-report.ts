import { mcpAuthEvidenceFrom, type McpAuthEvidencePort } from '@dorkos/shared/mcp-auth-evidence';
import type { McpServerEntry } from '@dorkos/shared/transport';
import {
  recordProducer,
  runRecordProducer,
  type NoticeWarn,
} from '../../../core/record-producer/record-producer.js';

/** Forward one actual status snapshot to its current revocation observer, without retaining state. */
export function reportClaudeMcpAuthFailures(
  port: McpAuthEvidencePort | undefined,
  sessionId: string,
  cwd: string,
  servers: McpServerEntry[]
): void {
  if (!port) return;
  const serverNames = mcpAuthEvidenceFrom(servers);
  if (serverNames.length === 0) return;
  port({ sessionId, cwd, serverNames });
}

/** The evidence producer, declared as this module loads so boot's check sees it (R4). */
const MCP_SIGN_IN = 'claude-mcp-sign-in';
recordProducer(MCP_SIGN_IN, ['mcp_sign_in_evidence']);

/**
 * The computer's half of the runtime's sign-in evidence slot (`setMcpAuthEvidence`; spec
 * `space-computer-contract` §5.7, step W14): the servers as a record on the chat's live run, for
 * its home's own probe. The folder is not sent: the home probes the run's own agent's home.
 *
 * @param warn - Where evidence that cannot be sent is said.
 * @param now - The computer's clock.
 * @public Staged for W20 (DOR-5163): the computer's entry installs it.
 */
export function createMcpEvidenceHomeReport(
  warn: NoticeWarn,
  now?: () => number
): McpAuthEvidencePort {
  const report = runRecordProducer(MCP_SIGN_IN, ['mcp_sign_in_evidence'], warn, now);
  return ({ sessionId, serverNames }) => {
    // Only names its home can read: one it could not would lose the whole batch.
    const names = serverNames.filter((name) => name.length > 0 && name.length <= 200);
    if (names.length === 0) return;
    report(sessionId, ({ runId, actor, at }) => ({
      kind: 'mcp_sign_in_evidence',
      actor,
      at,
      runId,
      chatId: sessionId,
      serverNames: names.slice(0, 100),
    }));
  };
}
