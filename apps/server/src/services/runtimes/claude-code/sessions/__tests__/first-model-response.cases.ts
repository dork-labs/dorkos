import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { SDKMessage, SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { expect, it, vi } from 'vitest';
import { buildSystemPromptAppend } from '../../messaging/context-builder.js';
import type { ClaudeCodeRuntime } from '../../claude-code-runtime.js';
import type { FakeCli } from './fake-persistent-cli.js';

const SONNET = 'claude-sonnet-4-5';
const OPUS = 'claude-opus-5-5';

interface FirstResponseFixture {
  cli: FakeCli;
  db: Db;
  runtime: ClaudeCodeRuntime;
  cwd: string;
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const recorded = readFileSync(
  new URL('./fixtures/helper-burst-live-sdk-0.3.304.jsonl', import.meta.url),
  'utf8'
)
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as SDKMessage)
  .find((frame) => frame.type === 'stream_event' && frame.event.type === 'message_start');

/** Build a tagged message start from the pinned SDK recording for runtime dispatch tests. */
export function modelStart(
  chatId: string,
  messageId: string,
  overrides?: Partial<SDKPartialAssistantMessage>
): SDKPartialAssistantMessage {
  if (recorded?.type !== 'stream_event' || recorded.event.type !== 'message_start')
    throw new Error('Missing pinned SDK message_start fixture');
  const responseId = `msg_${randomUUID()}`;
  const matchingResponse = { api_message_id: responseId };
  return {
    ...recorded,
    ...matchingResponse,
    event: { ...recorded.event, message: { ...recorded.event.message, id: responseId } },
    session_id: chatId,
    user_message_uuid: messageId,
    user_message_uuids: [messageId],
    ...overrides,
  };
}

function pendingChat(fixture: FirstResponseFixture, model = 'sonnet') {
  const { cli, db, runtime, cwd } = fixture;
  const chatId = randomUUID();
  const row = eq(sessionMetadata.sessionId, chatId);
  db.insert(sessionMetadata)
    .values({
      sessionId: chatId,
      runtime: 'claude-code',
      model,
      modelLaunchState: 'pending-v1',
      createdAt: '2026-01-01T00:00:00.000Z',
    })
    .run();
  runtime.ensureSession(chatId, { cwd, permissionMode: 'default', model });
  cli.nextSdkSessionId = chatId;
  return { chatId, row, state: () => db.select().from(sessionMetadata).where(row).get() };
}

async function throughText(stream: AsyncGenerator<StreamEvent>, text: string): Promise<void> {
  for (;;) {
    const event = await stream.next();
    if (event.done) throw new Error('The SDK turn ended before the fixture text');
    if (event.value.type === 'text_delta' && (event.value.data as { text: string }).text === text)
      return;
  }
}

/** Register saved-model acceptance against the same fake SDK and real runtime as the main suite. */
export function firstModelResponseCases(
  fixture: () => FirstResponseFixture,
  setPersistent: (enabled: boolean) => void,
  nextSession: () => string,
  turn: (id: string, content?: string) => Promise<StreamEvent[]>
): void {
  it('starts a fresh process per message while the setting is off', async () => {
    const { cli, runtime } = fixture();
    const sessionId = nextSession();

    await turn(sessionId);
    await turn(sessionId);
    await turn(sessionId);

    // Three messages, three subprocesses: the resume-per-message path, byte for
    // byte. This is the case that goes red if the branch in `sendMessage` ever
    // stops honoring the flag.
    expect(cli.launches).toBe(3);
    expect(runtime.getSessionWarmth(sessionId)).toBe('cold');
  });

  it('runs ten consecutive turns on ONE process once the setting is on', async () => {
    setPersistent(true);
    const { cli } = fixture();
    const sessionId = nextSession();

    for (let i = 0; i < 10; i++) {
      const events = await turn(sessionId, `message ${i}`);
      expect(events.some((e) => e.type === 'done')).toBe(true);
    }

    // Process IDENTITY, not the absence of an error: one process object, and it
    // is the one that answered all ten turns. A composition that relaunched per
    // turn would still produce ten clean turns and would fail here.
    expect(cli.launches).toBe(1);
    expect(cli.processes[0]!.answered).toBe(10);
    expect(cli.processes[0]!.ended).toBe(false);
  });

  it.each([
    ['cold then resume with the exact model id', false, SONNET],
    ['one warm process with the reported alias', true, 'sonnet'],
  ] as const)(
    'records only the exact native main start through %s',
    async (_label, persistent, model) => {
      setPersistent(persistent);
      const fx = fixture();
      const { cli, runtime, cwd } = fx;
      const { chatId, state } = pendingChat(fx, model);
      if (model === 'sonnet') {
        cli.nextModels = [
          { value: 'sonnet', resolvedModel: SONNET, displayName: 'Sonnet', description: '' },
        ];
      }
      cli.deferNextInit = true;

      const oldId = randomUUID();
      const first = runtime.sendMessage(chatId, 'opening', { cwd, messageId: oldId });
      const opening = throughText(first, 'ordinary opening');
      await vi.waitFor(() => expect(cli.launches).toBe(1));
      const original = cli.latest!;
      original.goSilent();
      expect(state()?.modelLaunchState).toBe('pending-v1');
      original.reportReady();
      await vi.waitFor(() => expect(original.received).toEqual([oldId]));
      expect(state()?.modelLaunchState).toBe('attempted-v1');
      original.say('ordinary opening');
      await opening;
      expect((await runtime.interruptQuery(chatId)).outcome).toBe('acked');
      original.emit(modelStart(chatId, oldId));
      original.closeEmpty(oldId);
      for await (const _ of first) {
        // Finish the session's first real input with no tagged response.
      }
      expect(state()?.modelLaunchState).toBe('attempted-v1');

      const nextId = randomUUID();
      cli.deferNextInit = !persistent;
      const next = runtime.sendMessage(chatId, 'follow up', { cwd, messageId: nextId });
      const benign = throughText(next, 'ordinary untagged text');
      if (!persistent) {
        await vi.waitFor(() => expect(cli.launches).toBe(2));
        cli.latest!.goSilent();
        cli.latest!.reportReady();
      }
      const live = cli.latest!;
      if (persistent) expect(live).toBe(original);
      else expect(live.options.resume).toBe(chatId);
      await vi.waitFor(() =>
        expect(live.received).toEqual(persistent ? [oldId, nextId] : [nextId])
      );

      live.emit(modelStart(chatId, oldId));
      live.emit(modelStart(chatId, nextId, { parent_tool_use_id: 'tool-helper-fixture' }));
      const untagged = modelStart(chatId, nextId);
      delete untagged.user_message_uuid;
      delete untagged.user_message_uuids;
      live.emit(untagged);
      live.emit(modelStart(chatId, nextId, { resume_reason: 'interrupted_turn' }));
      live.emit(modelStart(randomUUID(), nextId));
      const otherModel = modelStart(chatId, nextId);
      if (otherModel.event.type !== 'message_start') throw new Error('Missing SDK start event');
      otherModel.event.message.model = OPUS;
      live.emit(otherModel);
      const unidentified = modelStart(chatId, nextId);
      if (unidentified.event.type !== 'message_start') throw new Error('Missing SDK start event');
      unidentified.event.message.id = '';
      live.emit(unidentified);
      live.say('ordinary untagged text');
      await benign;
      expect(state()?.modelLaunchState).toBe('attempted-v1');

      live.emit(modelStart(chatId, nextId));
      if (persistent) {
        // No .next() here. The stock warm pump reads and writes durable evidence
        // with the external turn stream still paused on its previous text.
        await vi.waitFor(() => expect(state()?.modelLaunchState).toBe('established-v1'));
      }
      live.say('ordinary current reply');
      await throughText(next, 'ordinary current reply');
      expect(state()?.modelLaunchState).toBe('established-v1');
      live.closeEmpty(nextId);
      for await (const _ of next) {
        // Allow normal accounting and retirement to complete.
      }
      expect(state()?.model).toBe(model);
    }
  );

  it('leaves the saved model pending when the one-turn override uses the same id', async () => {
    setPersistent(true);
    const fx = fixture();
    const { cli, runtime, cwd } = fx;
    const { chatId, state } = pendingChat(fx, SONNET);
    const messageId = randomUUID();
    cli.deferNextInit = true;
    const stream = runtime.sendMessage(chatId, 'one-turn choice', {
      cwd,
      messageId,
      model: SONNET,
    });
    const text = throughText(stream, 'ordinary reply');
    await vi.waitFor(() => expect(cli.launches).toBe(1));
    const live = cli.latest!;
    live.goSilent();
    live.reportReady();
    await vi.waitFor(() => expect(live.received).toEqual([messageId]));
    live.emit(modelStart(chatId, messageId));
    live.say('ordinary reply');
    await text;
    expect(state()).toMatchObject({ model: SONNET, modelLaunchState: 'pending-v1' });
    live.closeEmpty(messageId);
    for await (const _ of stream) {
      // Finish the ordinary one-turn send.
    }
  });

  it('refuses a stale cold prompt without handing anything to the owned SDK', async () => {
    const fx = fixture();
    const { cli, db, runtime, cwd } = fx;
    const { chatId, row, state } = pendingChat(fx);
    cli.deferNextInit = true;
    const dispatch = runtime.sendMessage(chatId, 'ordinary text', { cwd, messageId: randomUUID() });
    const finished = (async () => {
      const events: StreamEvent[] = [];
      for await (const event of dispatch) events.push(event);
      return events;
    })();
    await vi.waitFor(() => expect(cli.launches).toBe(1));
    const cold = cli.latest!;
    db.update(sessionMetadata).set({ model: 'opus' }).where(row).run();
    cold.reportReady();
    expect((await finished).map((event) => event.type)).toContain('error');
    expect(cold.received).toEqual([]);
    expect(cold.ended).toBe(true);
    expect(state()).toMatchObject({ model: 'opus', modelLaunchState: 'pending-v1' });
  });

  it('refuses a stale append and preserves the same warm SDK query', async () => {
    setPersistent(true);
    const fx = fixture();
    const { cli, db, runtime, cwd } = fx;
    const { chatId, row, state } = pendingChat(fx);
    await turn(chatId);
    const live = cli.latest!;
    expect(live.received).toHaveLength(1);
    expect(state()?.modelLaunchState).toBe('attempted-v1');

    const waiting = gate();
    const release = gate();
    vi.mocked(buildSystemPromptAppend).mockImplementationOnce(async () => {
      waiting.resolve();
      await release.promise;
      return { text: '<env>test</env>', stable: '<env>test</env>' };
    });
    const input = runtime.sendMessage(chatId, 'refused text', { cwd, messageId: randomUUID() });
    const response = input.next();
    const refusal = expect(response).rejects.toThrow(
      'The saved Claude model changed before sending'
    );
    await waiting.promise;
    db.update(sessionMetadata).set({ model: 'opus' }).where(row).run();
    release.resolve();
    await refusal;

    expect(cli.launches).toBe(1);
    expect(live.received).toHaveLength(1);
    expect(live.ended).toBe(false);
    expect(state()).toMatchObject({ model: 'opus', modelLaunchState: 'attempted-v1' });
    await runtime.updateSession(chatId, { model: 'opus' });
    await turn(chatId);
    expect(cli.launches).toBe(1);
    expect(live.received).toHaveLength(2);
  });
}
