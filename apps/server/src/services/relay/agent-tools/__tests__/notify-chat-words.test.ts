/**
 * The "send to your chat" card names the chat a marked turn's message would go to in words a
 * person reads: the connection and the chat's name, never a raw id (spec `fewer-asks` §8.2.1).
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { composeCapabilityRegistryForDocs } from '../../../core/self-description/dorkos-registry.js';
import { noteCallTarget, notifyChatWords, type NotifyChatLookups } from '../notify-call-target.js';

const TARGET = { bindingId: 'binding-0001', chatId: '-100424242' };

function lookups(opts: {
  title?: string;
  connection?: string;
  everyChat?: boolean;
}): NotifyChatLookups {
  return {
    bindingStore: {
      getAll: () => [
        {
          id: 'binding-0001',
          adapterId: 'tg-acme',
          label: opts.title ?? '',
          ...(opts.everyChat ? {} : { chatId: TARGET.chatId }),
        },
      ],
    },
    adapterManager: {
      listAdapters: () => [
        {
          config: {
            id: 'tg-acme',
            type: 'telegram',
            ...(opts.connection ? { label: opts.connection } : {}),
          },
        },
      ],
      getManifest: (type) => (type === 'telegram' ? { displayName: 'Telegram' } : undefined),
    },
  };
}

describe("the card's words for a checked chat", () => {
  it("names the connection and the chat's name", () => {
    expect(notifyChatWords(TARGET, lookups({ title: 'Team chat' }))).toBe('Telegram: Team chat');
    expect(notifyChatWords(TARGET, lookups({ title: 'Team chat', connection: 'Acme bot' }))).toBe(
      'Acme bot: Team chat'
    );
  });

  it('does not give one chat the name of a binding that covers every chat', () => {
    expect(notifyChatWords(TARGET, lookups({ title: 'Team chat', everyChat: true }))).toBe(
      'Telegram: one of the chats in “Team chat”'
    );
    expect(notifyChatWords(TARGET, lookups({ everyChat: true }))).toBe('a Telegram chat');
  });

  it('says what kind of chat it is when the chat has no name', () => {
    expect(notifyChatWords(TARGET, lookups({ title: '  ' }))).toBe('a Telegram chat');
    expect(notifyChatWords(TARGET, {})).toBe('a connected chat');
  });

  it("puts no id on the card's subject, and keeps it in the approval", async () => {
    const notify = composeCapabilityRegistryForDocs().get('relay.notify_user')!;
    const call = { message: 'Invoices are late.' };
    noteCallTarget(call, TARGET);
    const subject = await notify.describeApprovalSubject!(
      { operatorDeps: lookups({ title: 'Team chat' }) } as never,
      call as never,
      {} as never
    );
    expect(subject?.label).toBe('Telegram: Team chat');
    expect(subject?.label).not.toContain(TARGET.chatId);
    expect(subject?.id).toBe('binding-0001:-100424242');
  });
});
