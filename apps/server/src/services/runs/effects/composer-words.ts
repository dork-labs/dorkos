/**
 * Composer words that have no row yet (spec `turns-survive-restarts` §3.7,
 * DOR-5505). A run whose words belong in a composer (`wordsWaitInComposer`)
 * and that names no `sourceRef` (today a message sent from the web) has no
 * store of its own until the dispatcher queues its words as a row. Until then
 * its words ride its own `start_turn` payload, as `content`, written in the
 * transaction that writes the run, so a restart while it waits loses nothing.
 *
 * **One reader.** {@link composerWordsOf}, called only by
 * `SpaceTurnPort.wordsOf`; `StartPayloadSchema` strips `content`, so nothing
 * that parses a payload ever sees it (a source check proves it).
 *
 * **How long.** `content` is cut out at the first of: the write that records
 * the run's queue row (from then the row is the one copy, and a person may
 * edit it; a remote chat's row is recorded by `start()` itself, and
 * {@link keepWordsAgain} puts its words back when the row goes and the run
 * stays), or the run reaching an end status. The end cut also takes
 * `seedContext` and the chat box's launch details (`chatBox`, §3.8). Levels, marks, groups and `systemPromptAppend` stay: a
 * continuation after a restart reads them (`carriedStartOf`).
 *
 * @module services/runs/effects/composer-words
 */
import { z } from 'zod';
import { wordsWaitInComposer, type StartTurnInput } from '@dorkos/shared/turn-port';
import type { EffectStore } from './effect-store.js';
import { startPayloadOf, type StartPayload } from './start-payload.js';

/** What a payload keeps the words under. */
const KeptWordsSchema = z.object({ content: z.string().min(1) });

/** Cut once the run's queue row holds its words. */
const CUT_AT_ROW = ['content'] as const;

/** Cut once the run ends: nothing reads these after. */
const CUT_AT_END = ['content', 'seedContext', 'chatBox'] as const;

/**
 * Whether a start keeps its words in its own payload: a composer's words that
 * name no row of their own. A chat message and a mini app's message name
 * theirs; a beat, a relay delivery or a spin-off's prompt is no composer's.
 *
 * @param start - The parsed start.
 */
export function keepsWordsInPayload(
  start: Pick<StartTurnInput, 'origin' | 'sourceRef' | 'chatBox'>
): boolean {
  return (
    wordsWaitInComposer({ origin: start.origin, chatBox: start.chatBox }) &&
    start.sourceRef === undefined
  );
}

/**
 * The payload a start saves: every turn option the run's columns do not hold,
 * and its words when they have no row yet.
 *
 * @param start - The parsed start.
 */
export function savedStartOf(start: StartTurnInput): StartPayload & { content?: string } {
  const payload = startPayloadOf(start);
  return keepsWordsInPayload(start) ? { ...payload, content: start.content } : payload;
}

/**
 * The words a run's open `start_turn` keeps, if it keeps any. The one reader
 * of a payload's `content`.
 *
 * @param effects - The outbox.
 * @param runId - The run.
 */
export function composerWordsOf(
  effects: Pick<EffectStore, 'openStartOf'>,
  runId: string
): string | undefined {
  const kept = KeptWordsSchema.safeParse(effects.openStartOf(runId)?.payload);
  return kept.success ? kept.data.content : undefined;
}

/**
 * The run's words became a queue row: cut them from its payload, inside the
 * write that records the row.
 *
 * @param effects - The outbox.
 * @param runId - The run.
 */
export function cutWordsAtRow(effects: Pick<EffectStore, 'cutStartField'>, runId: string): void {
  for (const field of CUT_AT_ROW) effects.cutStartField(runId, field);
}

/**
 * The run's queue row goes and the run still waits: its payload keeps the
 * row's words, as they read now, inside the write that takes the row.
 *
 * @param effects - The outbox.
 * @param runId - The run.
 * @param content - The row's words.
 */
export function keepWordsAgain(
  effects: Pick<EffectStore, 'openStartOf' | 'rewriteStartOf'>,
  runId: string,
  content: string
): void {
  const payload = effects.openStartOf(runId)?.payload;
  if (payload !== undefined) effects.rewriteStartOf(runId, { ...(payload as object), content });
}

/**
 * The run ended: cut its words and its seed context from its payload, inside
 * the write that ends it.
 *
 * @param effects - The outbox.
 * @param runId - The run.
 */
export function cutAtRunEnd(effects: Pick<EffectStore, 'cutStartField'>, runId: string): void {
  for (const field of CUT_AT_END) effects.cutStartField(runId, field);
}
