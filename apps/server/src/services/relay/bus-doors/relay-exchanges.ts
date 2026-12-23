/**
 * Relay's message exchanges (`GET /api/relay/conversations`, `relay.list_exchanges`):
 * each request grouped with its replies and labelled with readable names. Moved
 * out of `routes/relay.ts` with the read onto the capability mount (DOR-4978).
 *
 * @module services/relay/bus-doors/relay-exchanges
 */
import type { DeadLetterEntry, RelayCore } from '@dorkos/relay';
import { extractSessionIdFromSubject, withoutCarriedTurnLimits } from '@dorkos/relay';
import { resolveSubjectLabels, type ResolverDeps, type SubjectLabel } from '../subject-resolver.js';

/** Maximum characters for conversation preview text. */
const PREVIEW_MAX_CHARS = 120;

/** Minimal relay message shape used by conversation builder. */
interface RelayMsg {
  id: string;
  subject: string;
  status: string;
  createdAt: string;
}

/** Structured conversation returned by the conversations endpoint. */
export interface Conversation {
  id: string;
  direction: 'outbound';
  status: 'delivered' | 'failed' | 'pending';
  from: SubjectLabel;
  to: SubjectLabel;
  preview: string;
  payload: unknown;
  responseCount: number;
  sentAt: string;
  completedAt: string | undefined;
  durationMs: number | undefined;
  subject: string;
  sessionId: string | undefined;
  traceId: string;
  failureReason: string | undefined;
}

/**
 * Build structured conversations from relay messages, dead letters, and subject labels.
 *
 * Uses a pre-built Map for O(1) dead-letter lookups instead of repeated Array.find() calls.
 *
 * @param messages - Flat list of relay messages (newest first)
 * @param deadLetters - Dead letter entries for failed/expired messages
 * @param labelMap - Resolved human-readable labels keyed by subject string
 * @internal Exported for testing only.
 */
export function buildConversations(
  messages: RelayMsg[],
  deadLetters: DeadLetterEntry[],
  labelMap: Map<string, SubjectLabel>
): Conversation[] {
  // O(1) dead-letter lookup by messageId
  const deadLetterMap = new Map(deadLetters.map((dl) => [dl.messageId, dl]));

  // Separate requests from response chunks
  const requests: RelayMsg[] = [];
  const responseChunksBySubject = new Map<string, RelayMsg[]>();

  for (const msg of messages) {
    if (msg.subject.startsWith('relay.agent.') || msg.subject.startsWith('relay.system.')) {
      requests.push(msg);
    } else if (msg.subject.startsWith('relay.human.console.')) {
      const existing = responseChunksBySubject.get(msg.subject) ?? [];
      existing.push(msg);
      responseChunksBySubject.set(msg.subject, existing);
    }
  }

  // Build per-request from subjects using the Map for O(1) lookup
  const fromSubjects = new Map<string, string>();
  for (const req of requests) {
    const dl = deadLetterMap.get(req.id);
    let from = dl?.envelope?.from ?? '';
    if (!from) {
      if (req.subject.startsWith('relay.agent.')) {
        from = 'relay.human.console.inferred';
      } else if (req.subject.startsWith('relay.system.tasks.')) {
        from = 'relay.system.console';
      }
    }
    fromSubjects.set(req.id, from);
  }

  return requests.map((req) => {
    const deadLetter = deadLetterMap.get(req.id);
    const fromSubject = fromSubjects.get(req.id) ?? '';
    const responseChunks = responseChunksBySubject.get(fromSubject) ?? [];
    const lastChunk = responseChunks[0]; // messages are sorted newest-first

    // Build preview from dead letter envelope (has full payload)
    let preview = '';
    let payload: unknown = undefined;
    if (deadLetter?.envelope?.payload) {
      // The sender's words, never the limits the server carried on them (DOR-5151).
      payload = withoutCarriedTurnLimits(deadLetter.envelope.payload);
      const p = payload as Record<string, unknown>;
      const text = p?.content ?? p?.text ?? p?.message;
      preview =
        typeof text === 'string'
          ? text.slice(0, PREVIEW_MAX_CHARS)
          : JSON.stringify(payload).slice(0, PREVIEW_MAX_CHARS);
    }

    // Use the shared parser so conversation session IDs are extracted
    // correctly from both the legacy shape (`relay.agent.<sessionId>`) and
    // the new runtime-scoped shape (`relay.agent.<runtimeType>.<sessionId>`).
    const sessionId = req.subject.startsWith('relay.agent.')
      ? (extractSessionIdFromSubject(req.subject) ?? undefined)
      : undefined;

    return {
      id: req.id,
      direction: 'outbound' as const,
      status:
        req.status === 'delivered'
          ? ('delivered' as const)
          : req.status === 'failed'
            ? ('failed' as const)
            : ('pending' as const),
      from: labelMap.get(fromSubject) ?? { label: 'Unknown', raw: fromSubject },
      to: labelMap.get(req.subject) ?? { label: req.subject, raw: req.subject },
      preview,
      payload,
      responseCount: responseChunks.length,
      sentAt: req.createdAt,
      completedAt: lastChunk?.createdAt as string | undefined,
      durationMs: lastChunk
        ? new Date(lastChunk.createdAt as string).getTime() - new Date(req.createdAt).getTime()
        : undefined,
      subject: req.subject,
      sessionId,
      traceId: req.id,
      failureReason: deadLetter?.reason as string | undefined,
    };
  });
}

/**
 * The latest messages as exchanges, labelled with readable names: what
 * `GET /api/relay/conversations` answered by hand. A label that can't be
 * resolved is skipped, never a failure.
 *
 * @param relayCore - The bus.
 * @param labelSources - Where readable labels come from, as boot hands them in; none, raw names.
 * @returns The exchanges, newest first.
 */
export async function listExchanges(
  relayCore: Pick<RelayCore, 'listMessages' | 'getDeadLetters'>,
  labelSources: ResolverDeps = {}
): Promise<{ conversations: Conversation[] }> {
  const messages = relayCore.listMessages({});
  const deadLetters = await relayCore.getDeadLetters();

  // Collect all unique subjects and resolve human-readable labels
  const allSubjects = [...new Set(messages.messages.map((m) => m.subject))];
  const labelMap = await resolveSubjectLabels(allSubjects, labelSources);
  return { conversations: buildConversations(messages.messages, deadLetters, labelMap) };
}
