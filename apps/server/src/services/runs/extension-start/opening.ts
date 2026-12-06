import { LIVE_TURN_RUN_STATUSES } from '@dorkos/db';
import { START_WORK_LIMITS } from '@dorkos/shared/extension-decision-schemas';
import { StartPayloadSchema } from '../effects/start-payload.js';
import type { RunRecord } from '../index.js';
import { confirmedExtensionStop, originalStartOwner } from '../run-stops.js';

/** Read an original chat that has been accepted by this space before its native read succeeds. */
export function openingExtensionStart(record: RunRecord | undefined, chatId: string) {
  if (!record) return undefined;
  const saved = record.store.intents?.()?.openingForChat(chatId);
  const run = saved ? record.store.getForChat(saved.runId, chatId) : undefined;
  if (!run || !saved) return undefined;
  const owner = originalStartOwner(record.store, run);
  if (!owner || owner === 'unowned' || owner.original.sessionId !== chatId) return undefined;
  const intent = owner.original;
  if (intent.state === 'revoked' || intent.state === 'withdrawn') return undefined;
  const stopping = intent.state === 'retiring' || intent.pendingStopAt !== null;
  const stopped = confirmedExtensionStop(run, intent);
  const live =
    run.status === 'queued' || LIVE_TURN_RUN_STATUSES.some((status) => status === run.status);
  if (!stopping && !stopped && !live) return undefined;

  // The original effect owns the project even after its delivery or a chat rekey.
  const effect = record.effects.byKey(`start:${run.id}:${intent.attempt}`);
  if (effect?.kind !== 'start_turn' || effect.runId !== run.id) return undefined;
  const parsed = StartPayloadSchema.safeParse(effect.payload);
  if (!parsed.success || !parsed.data.cwd) return undefined;
  const startState = stopping ? 'stopping' : stopped ? 'stopped' : 'starting';
  const title = saved.title?.trim();
  return {
    cwd: parsed.data.cwd,
    body: {
      startState,
      runId: run.id,
      ...(title && title.length <= START_WORK_LIMITS.title ? { startTitle: title } : {}),
    },
  };
}
