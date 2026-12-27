/**
 * One lasting change made from a card: asked for, confirmed, saved, and taken back. It goes through
 * the same person-only saves Settings uses and never answers the card.
 *
 * @module features/approvals/model/use-ask-less-save
 */
import { useState } from 'react';
import type { ApprovalMarkOffer } from '@dorkos/shared/approval-schemas';
import { OutsideTextStopSchema } from '@dorkos/shared/permissions';
import {
  useAddTrustedSource,
  useSetOutsideText,
  useUndoPermission,
} from '@/layers/entities/permissions';
import { isStepUpNotConfirmed } from '@/layers/shared/lib';

/** An offer the card can save itself. */
export type SaveableOffer = Extract<
  ApprovalMarkOffer,
  { kind: 'trust-place' | 'outside-text-off' }
>;

/** Where one change stands. */
export type AskLessState =
  | { at: 'offered' }
  /** The app's own dialog is open. */
  | { at: 'confirming' }
  | { at: 'saving' }
  | { at: 'saved'; undo: (() => Promise<unknown>) | null; undoing?: true; undoFailed?: true }
  | { at: 'failed' };

/**
 * One offer's save.
 *
 * @param offer - The offer, from the server.
 * @param sheetConfirms - Whether the server asks the person to confirm each save on its own sheet.
 *   Anything else means the app asks first: one press is never the whole decision.
 */
export function useAskLessSave(offer: SaveableOffer, sheetConfirms: boolean) {
  // The row says when a save fails, so the app-wide message would only repeat it.
  const trust = useAddTrustedSource({ showsFailure: true });
  const setting = useSetOutsideText(
    { kind: 'agent', agentId: offer.kind === 'outside-text-off' ? offer.agentId : '' },
    { showsFailure: true }
  );
  const undoChange = useUndoPermission();
  const [state, setState] = useState<AskLessState>({ at: 'offered' });

  /** Make the change, and answer how to take it back, when there is something to. */
  const send = async (): Promise<(() => Promise<unknown>) | null> => {
    if (offer.kind === 'trust-place') {
      const { entry, names } = offer;
      // The team's name goes along, or the trusted list could only show its id.
      const named =
        entry.kind === 'connection' && entry.scope && names.place
          ? { ...entry, scope: { ...entry.scope, label: names.place } }
          : entry;
      const { eventId } = await trust.mutateAsync({ entry: named, surface: 'request-card' });
      return eventId ? () => undoChange.mutateAsync({ eventId }) : null;
    }
    const { changes } = await setting.mutateAsync({ stop: 'off', surface: 'request-card' });
    const [change] = changes;
    if (!change) return null;
    const before = OutsideTextStopSchema.safeParse(change.before);
    return () =>
      setting.mutateAsync({ stop: before.success ? before.data : null, surface: 'undo' });
  };

  const save = async () => {
    setState({ at: 'saving' });
    try {
      setState({ at: 'saved', undo: await send() });
    } catch (error) {
      // Closing the sheet is a choice: the button comes back, and nothing is said.
      setState({ at: isStepUpNotConfirmed(error) ? 'offered' : 'failed' });
    }
  };

  const undo = async () => {
    if (state.at !== 'saved' || !state.undo || state.undoing) return;
    setState({ at: 'saved', undo: state.undo, undoing: true });
    try {
      await state.undo();
      setState({ at: 'offered' });
    } catch {
      setState({ at: 'saved', undo: state.undo, undoFailed: true });
    }
  };

  return {
    state,
    /** The row's button. */
    ask: () => {
      if (state.at !== 'offered' && state.at !== 'failed') return;
      if (sheetConfirms) void save();
      else setState({ at: 'confirming' });
    },
    /** The app's own dialog, answered. */
    confirm: () => void save(),
    cancel: () => setState((now) => (now.at === 'confirming' ? { at: 'offered' } : now)),
    undo: () => void undo(),
  };
}
