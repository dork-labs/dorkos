/**
 * Say where a user message came from when nobody in the chat typed it, at the
 * same wire boundary chat and room stamps are put on (DOR-3019).
 *
 * A schedule's prompt reaches the transcript as plain text, so the words alone
 * can't say who sent them. The server knows which schedules ran in this chat,
 * so a message is a schedule's when it is that schedule's prompt. A prompt
 * edited since an old run no longer matches, and that run's message keeps
 * reading as the person's. A heartbeat opens with one fixed sentence. A
 * watcher's wake is its mini app's when its fence's nonce matches a fire of
 * THIS chat (spec `one-wake-and-watchers` §8.4); typed text that looks like a
 * wake matches nothing and stays the person's.
 *
 * @module services/conversations/chat-messages/prompt-source
 */
import { HEARTBEAT_PROMPT_OPENING, type PromptSource } from '@dorkos/shared/chat-messages';
import { watcherWakeFenceNonces } from '@dorkos/shared/wake-schemas';

/** One schedule that ran in a chat. */
export interface ScheduledPrompt {
  /** The schedule's prompt. */
  prompt: string;
  /** The schedule's name as people see it. */
  name: string;
}

/** The schedules that ran in a chat, by every id the chat answers to. */
export type ScheduledPromptLookup = (sessionIds: readonly string[]) => ScheduledPrompt[];

let lookup: ScheduledPromptLookup | undefined;

/**
 * The app name behind each watcher fence nonce a chat received, keyed by
 * nonce: only nonces of fires of this chat's own watches are answered.
 */
export type WakeFenceLookup = (
  sessionIds: readonly string[],
  nonces: readonly string[]
) => Map<string, string>;

let wakeLookup: WakeFenceLookup | undefined;

/**
 * Wire the run record's fence lookup. Called once at startup; `undefined` unwires it.
 *
 * @param next - The lookup.
 */
export function setWakeFenceLookup(next: WakeFenceLookup | undefined): void {
  wakeLookup = next;
}

/**
 * The wake a message is, when its first watcher fence matches a fire of this chat.
 *
 * @param sessionIds - Every id the chat answers to.
 * @param content - The message's text.
 * @param look - The lookup; the wired one when omitted.
 */
function wakeSourceOf(
  sessionIds: readonly string[],
  content: string,
  look: WakeFenceLookup | undefined = wakeLookup
): PromptSource | null {
  const nonces = watcherWakeFenceNonces(content);
  if (nonces.length === 0 || !look) return null;
  const apps = look(sessionIds, nonces);
  for (const nonce of nonces) {
    const app = apps.get(nonce);
    if (app !== undefined) return { kind: 'wake', label: app };
  }
  return null;
}

/**
 * Wire the tasks domain's lookup. Called once at startup; `undefined` unwires it.
 *
 * @param next - The lookup.
 */
export function setScheduledPromptLookup(next: ScheduledPromptLookup | undefined): void {
  lookup = next;
}

/**
 * Build a reader for one chat's messages. The schedules are read at most once,
 * and only when a message needs them.
 *
 * @param sessionIds - Every id the chat answers to.
 * @param look - The lookup; the wired one when omitted.
 * @param wakes - The watcher fence lookup; the wired one when omitted.
 * @returns Where a message's words came from, or null when a person's they may be.
 */
export function promptSourceReader(
  sessionIds: readonly string[],
  look: ScheduledPromptLookup | undefined = lookup,
  wakes: WakeFenceLookup | undefined = wakeLookup
): (content: string) => PromptSource | null {
  let prompts: Map<string, string> | undefined;
  return (content) => {
    if (content.trimStart().startsWith(HEARTBEAT_PROMPT_OPENING)) return { kind: 'heartbeat' };
    const wake = wakeSourceOf(sessionIds, content, wakes);
    if (wake) return wake;
    prompts ??= new Map(
      (look?.(sessionIds) ?? []).map(({ prompt, name }) => [prompt.trim(), name])
    );
    const name = prompts.get(content.trim());
    return name === undefined ? null : { kind: 'schedule', label: name };
  };
}
