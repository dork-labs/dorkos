/**
 * Every line a card can say about why it asks, when outside text is what made it ask (spec
 * `fewer-asks` §8.4). One file, so the words change in one place.
 *
 * Each line says only what the server knows: it never calls an unplaced start somebody outside, and
 * never calls an unchecked issue synced. A name is data: it is put in the sentence as it came, and
 * the card draws the whole sentence as text.
 *
 * @module features/approvals/lib/mark-reason-copy
 */
import type {
  ApprovalMarkRead,
  ApprovalMarkReason,
  TeamWriteWhy,
} from '@dorkos/shared/approval-schemas';

/** How many reads a line names before it counts the rest. */
const NAMED_READS = 2;

/** What a read is called when DorkOS has no name for it, or this reader may not see one. */
const KIND_WORDS: Record<ApprovalMarkRead['kind'], string> = {
  app: 'a connected app',
  'code-host': 'a code host',
  website: 'a website',
  'mcp-server': 'an MCP server',
  folder: 'a folder on this computer',
  room: 'a room',
  chat: 'another chat',
  memory: 'a saved note',
  'dorkos-tool': 'a DorkOS tool',
};

/** Why a change to team work asks. */
const TEAM_WRITE_LINES: Record<TeamWriteWhy, string> = {
  synced: 'Asking because this issue is synced to another app.',
  'sync-unknown': 'Asking because DorkOS couldn’t check whether this issue is synced.',
  'unplaced-chain': 'Asking because DorkOS can’t tell who started this work.',
  'stranger-chain': 'Asking because someone outside your team started this.',
  'unlisted-argument': 'Asking because this change includes a field DorkOS doesn’t recognize.',
  'sources-not-saved': 'Asking because DorkOS couldn’t save what this agent read.',
};

/** One read as the line names it. */
function readWords(read: ApprovalMarkRead): string {
  switch (read.kind) {
    case 'app':
      return read.app ?? KIND_WORDS.app;
    case 'code-host':
      if (!read.host) return KIND_WORDS['code-host'];
      return read.repo ? `${read.host}/${read.repo}` : read.host;
    case 'website':
      return read.host ?? KIND_WORDS.website;
    case 'mcp-server':
      return read.server ? `the ${read.server} MCP server` : KIND_WORDS['mcp-server'];
    default:
      return KIND_WORDS[read.kind];
  }
}

/** What the agent read, as one phrase: one account or place, or the first two and a count. */
function readsPhrase(reason: Extract<ApprovalMarkReason, { kind: 'reads' }>): string {
  const [only] = reason.reads;
  if (reason.reads.length === 1 && reason.more === 0 && only) {
    return only.kind === 'app' && only.app ? `your ${only.app} account` : readWords(only);
  }
  const named = reason.reads.slice(0, NAMED_READS).map(readWords);
  const more = reason.reads.length - named.length + reason.more;
  if (more > 0) return `${named.join(', ')} and ${more} more`;
  return named.join(' and ');
}

/**
 * The line a card shows for why it asks.
 *
 * @param reason - The card's reason, from the server.
 */
export function markReasonLine(reason: ApprovalMarkReason): string {
  switch (reason.kind) {
    case 'reads':
      return `Asking because this agent read ${readsPhrase(reason)}.`;
    case 'other-chat':
      return 'Asking because another of this agent’s chats read outside text.';
    case 'outside-start':
      return 'Asking because someone outside your team started this.';
    case 'team-write':
      return TEAM_WRITE_LINES[reason.why];
    case 'unknown':
      return 'Asking because DorkOS can’t tell what this agent read.';
  }
}
