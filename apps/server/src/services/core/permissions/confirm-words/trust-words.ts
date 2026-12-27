/**
 * Names what a person is about to trust, or let through, in the words they confirm (spec
 * `fewer-asks` §8.4). An account, its app, a team and an agent are named from this computer's own
 * records, never from the request: a body may carry any app or label it likes.
 *
 * @module services/core/permissions/confirm-words/trust-words
 */
import {
  McpTrustCandidateIdSchema,
  outsideTextOffWords,
  trustConfirmWords,
  type AskLessConfirmWords,
  type TrustedPlaceNames,
  type TrustedSourceAdd,
  type TrustSubject,
} from '@dorkos/shared/permissions';
import { mcpEndpointLine, mcpTrustCandidateById } from '../mcp-trust/trusted-mcp-candidates.js';

/** Where the names come from. Set once at boot. */
export interface TrustNameFacts {
  /** A connected account's app and its own name, or `undefined` when there is no such account. */
  account: (connectionId: string) => { app: string; account: string } | undefined;
  /** A Linear team's name, when this computer has read it. */
  teamName: (connectionId: string, teamId: string) => string | undefined;
  /** A registered agent's name, as a sentence a person confirms may show it. */
  agentName: (agentId: string) => string | undefined;
}

let facts: TrustNameFacts | undefined;

/**
 * Set where names are read. Called once at startup.
 *
 * @param next - The lookups, or `undefined`.
 */
export function setTrustNameFacts(next: TrustNameFacts | undefined): void {
  facts = next;
}

/**
 * A connected account, whole or narrowed to one place, by this computer's own names; `undefined`
 * when there is no such account.
 *
 * @param connectionId - The account.
 * @param place - The place inside it, for a narrowed one.
 */
export function nameAccount(
  connectionId: string,
  place?: Pick<TrustedPlaceNames, 'kind' | 'value'>
): Extract<TrustSubject, { kind: 'connection' }> | undefined {
  const named = facts?.account(connectionId);
  if (!named) return undefined;
  if (!place) return { kind: 'connection', ...named };
  const { kind, value } = place;
  const name = kind === 'team' ? facts?.teamName(connectionId, value) : undefined;
  return {
    kind: 'connection',
    ...named,
    place: { kind, value, ...(name === undefined ? {} : { name }) },
  };
}

/**
 * An agent's name, or "this agent" when it has none here.
 *
 * @param agentId - The agent.
 */
export function nameAgent(agentId: string): string {
  return facts?.agentName(agentId) ?? 'this agent';
}

function subjectOf(entry: TrustedSourceAdd): TrustSubject {
  switch (entry.kind) {
    case 'connection': {
      const { connectionId, scope } = entry;
      if (!scope) return nameAccount(connectionId) ?? { kind: 'unknown' };
      const { kind, value } = scope;
      // No read proves any other kind of place, so the add refuses it.
      if (kind !== 'team' && kind !== 'repo' && kind !== 'channel') return { kind: 'unknown' };
      return nameAccount(connectionId, { kind, value }) ?? { kind: 'unknown' };
    }
    case 'host':
      return { kind: 'host', name: entry.path ? `${entry.host}/${entry.path}` : entry.host };
    case 'local-path':
      return { kind: 'local-path', path: entry.path };
    case 'mcp-server': {
      const id = McpTrustCandidateIdSchema.safeParse((entry as { candidate?: unknown }).candidate);
      const candidate = id.success ? mcpTrustCandidateById(id.data) : undefined;
      return candidate
        ? {
            kind: 'mcp-server',
            name: candidate.server,
            endpoint: mcpEndpointLine(candidate.endpoint),
          }
        : { kind: 'unknown' };
    }
  }
}

/**
 * Confirm words as a held write carries them: the warning goes last, among the notes. The audit log
 * keeps its own sentence, with no names in it; the change's own row says what changed.
 */
function asSheet({ question, lines, warning, action }: AskLessConfirmWords, auditReason: string) {
  return {
    reason: question,
    auditReason,
    notes: warning === undefined ? lines : [...lines, warning],
    warnings: warning === undefined ? [] : [warning],
    confirmLabel: action,
  };
}

/**
 * The sheet's words for trusting a source.
 *
 * @param entry - The validated add.
 */
export function trustSheetWords(entry: TrustedSourceAdd) {
  return asSheet(trustConfirmWords(subjectOf(entry)), 'Trust a source.');
}

/**
 * The sheet's words for setting one agent's Outside text to Don't ask.
 *
 * @param agentId - The agent.
 */
export function outsideTextOffSheetWords(agentId: string) {
  return asSheet(
    outsideTextOffWords(nameAgent(agentId)),
    'Don’t ask when one agent reads outside text.'
  );
}
