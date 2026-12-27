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

/** How many entries a line says before it counts the rest. */
const SAID_ENTRIES = 2;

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
  'dorkos-tool': 'output from a DorkOS tool',
};

/** The same, for several places of one kind whose names this reader doesn't get. */
const KINDS_WORDS: Partial<Record<ApprovalMarkRead['kind'], string>> = {
  app: 'connected apps',
  'code-host': 'code hosts',
  website: 'websites',
  'mcp-server': 'MCP servers',
};

/** Why a change to team work asks. */
function teamWriteLine(why: TeamWriteWhy, agent: string): string {
  switch (why) {
    case 'synced':
      return 'Asking because this issue syncs to another app, and this change may show there.';
    case 'sync-unknown':
      return 'Asking because DorkOS can’t tell whether this issue is synced to another app.';
    case 'unplaced-chain':
      return 'Asking because DorkOS can’t tell who started this work.';
    case 'stranger-chain':
      return 'Asking because someone outside your team started this.';
    case 'unlisted-argument':
      return 'Asking because this change sets a field DorkOS doesn’t recognize.';
    case 'sources-not-saved':
      return `Asking because DorkOS couldn’t save its record of what ${agent} read.`;
  }
}

/** The read's own name, or `undefined` when it came with none. */
function nameOf(read: ApprovalMarkRead): string | undefined {
  switch (read.kind) {
    case 'app':
      return read.app;
    case 'code-host':
      return read.host && read.repo ? `${read.host}/${read.repo}` : read.host;
    case 'website':
      return read.host;
    case 'mcp-server':
      return read.server ? `the ${read.server} MCP server` : undefined;
    default:
      return undefined;
  }
}

/**
 * One read by its name, or by its kind when it has none.
 *
 * @param read - The read, from the card's reason.
 */
export function readName(read: ApprovalMarkRead): string {
  return nameOf(read) ?? KIND_WORDS[read.kind];
}

/** What the agent read, as one phrase: the first two entries, and a count of the rest. */
function readsPhrase(reason: Extract<ApprovalMarkReason, { kind: 'reads' }>): string {
  const [only] = reason.reads;
  if (reason.reads.length === 1 && reason.more === 0 && only?.kind === 'app' && only.app) {
    return `your ${only.app} account`;
  }
  // Reads with no name are said together by kind, so one place never sounds like the same twice.
  const entries = new Map<string, { words: string; reads: number }>();
  for (const read of reason.reads) {
    const name = nameOf(read);
    const key = name === undefined ? `kind:${read.kind}` : `name:${name}`;
    const count = (entries.get(key)?.reads ?? 0) + 1;
    const plural = KINDS_WORDS[read.kind];
    const words =
      name ?? (count > 1 && plural !== undefined ? `${count} ${plural}` : KIND_WORDS[read.kind]);
    entries.set(key, { words, reads: count });
  }
  const said = [...entries.values()].slice(0, SAID_ENTRIES);
  const covered = said.reduce((sum, entry) => sum + entry.reads, 0);
  const rest = reason.reads.length + reason.more - covered;
  const words = said.map((entry) => entry.words);
  return rest > 0 ? `${words.join(', ')} and ${rest} more` : words.join(' and ');
}

/**
 * The line a card shows for why it asks.
 *
 * @param reason - The card's reason, from the server.
 * @param agent - What the card calls the agent that asked; `this agent` when it has no name.
 */
export function markReasonLine(reason: ApprovalMarkReason, agent: string): string {
  switch (reason.kind) {
    case 'reads':
      return `Asking because ${agent} read ${readsPhrase(reason)}.`;
    case 'other-chat':
      return `Asking because another of ${agent}’s chats read outside text.`;
    case 'outside-start':
      return 'Asking because someone outside your team started this.';
    case 'team-write':
      return teamWriteLine(reason.why, agent);
    case 'unknown':
      return `Asking because DorkOS can’t tell what ${agent} read.`;
    default:
      // `other`, and any kind a newer server sends that this app doesn't know.
      return 'Asking because this one needs your yes.';
  }
}
