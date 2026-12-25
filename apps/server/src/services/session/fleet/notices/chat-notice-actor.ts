/**
 * Who a notice about a chat is from (spec `computer-side-starts-alone` §5.5,
 * step C13-3): the agent whose home the chat belongs to, else the runtime the
 * chat is bound to. A claim the space side checks against the chat's own runs.
 * The producers declare themselves through `noticeProducer`
 * (`core/record-producer/record-producer.ts`).
 *
 * @module services/session/fleet/notices/chat-notice-actor
 */
import type { ComputerRecordActor } from '@dorkos/shared/computer-records';
import type { Notice, NoticeBy } from '../../../core/record-producer/record-producer.js';
import { sessionAgentFacts } from '../../turn-port/agent-facts.js';

/** The runtime a chat is bound to, handed in at startup. */
let runtimeOf: (chatId: string) => string | undefined = () => undefined;

/**
 * Hand in how to read the runtime a chat is bound to. Before startup, every
 * agentless chat's notice is reported as Claude Code's.
 *
 * @param read - The chat's bound runtime, or `undefined` when none is recorded.
 */
export function setNoticeRuntimeOf(read: (chatId: string) => string | undefined): void {
  runtimeOf = read;
}

/**
 * Who a notice about a chat is from: the agent whose home the chat belongs to,
 * else the runtime the chat is bound to (Claude Code when none is recorded).
 * A carried chat's record names its source chat's the same way (C6).
 *
 * @param chatId - The chat.
 */
export async function chatNoticeActor(chatId: string): Promise<ComputerRecordActor> {
  const facts = sessionAgentFacts();
  try {
    const home = await facts.ofChat(chatId);
    if (home !== undefined) {
      const agent = (await facts.list()).find((each) => each.home === home);
      if (agent) return { kind: 'agent', agentId: agent.agentId };
    }
  } catch {
    // Unreadable: the runtime reports it, and the space side decides whether it may.
  }
  let runtime: string | undefined;
  try {
    runtime = runtimeOf(chatId);
  } catch {
    // No database yet (a unit test, early boot).
  }
  return { kind: 'runtime', runtime: runtime ?? 'claude-code' };
}

/**
 * The agent a chat's notices name, or `null` when its runtime reports them.
 * The continue door binds a person's carry-over to this same answer, so the
 * binding and the record's actor never come from two sources (C6).
 *
 * @param chatId - The chat.
 */
export async function chatNoticeAgentId(chatId: string): Promise<string | null> {
  const actor = await chatNoticeActor(chatId);
  return actor.kind === 'agent' ? actor.agentId : null;
}

/**
 * Report a notice about a chat, from the chat's agent or runtime
 * ({@link chatNoticeActor}). Never throws.
 *
 * @param report - The producer's report, from `noticeProducer`.
 * @param chatId - The chat the notice is about.
 * @param notice - The notice.
 */
export async function reportChatNotice(
  report: (notice: Notice, by: NoticeBy) => void,
  chatId: string,
  notice: Notice
): Promise<void> {
  report(notice, { actor: await chatNoticeActor(chatId), chatId });
}
