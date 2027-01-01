import { useState } from 'react';
import { toast } from 'sonner';
import type { AppRowEntry, PermissionState } from '@dorkos/shared/permissions';
import {
  useSetPermission,
  useUndoPermission,
  type PermissionScope,
} from '@/layers/entities/permissions';
import { useTransport } from '@/layers/shared/model';
import { rowsToAllow, savedNote, switchedRows, type ListedApp } from '../lib/app-rows-view';
import { reportPermissionFailure } from '../lib/report-failure';

/** The one note this group shows, so a newer change takes the older one's place. */
const NOTE = 'permission-app-rows';

/** What a list says, to tell whether it is still the one a person read. */
const wordsOf = (rows: readonly AppRowEntry[]) =>
  rows.map((row) => `${row.id}:${row.shows}:${row.level ?? ''}`).join(' ');

/** Take the group's note away, because its Undo is for an older change than the last. */
export function dropAppNote(): void {
  toast.dismiss(NOTE);
}

/** The confirm step before Allow. */
export interface AppAllowStep {
  open: boolean;
  /** The rows it lists. They outlive `open`, so the words hold while it closes. */
  rows: readonly AppRowEntry[];
  /** A row changed while it was open, so it shows the list again. */
  changed: boolean;
  close: () => void;
  confirm: () => void;
}

/**
 * An app's own switch, which sets every row it covers in one save with one Undo. Block and Ask save
 * at once. Allow opens a step first, and saves only the rows that step listed.
 *
 * @param app - The app.
 * @param scope - Which layer it writes at.
 */
export function useAppSwitch(app: ListedApp, scope: PermissionScope) {
  const transport = useTransport();
  const write = useSetPermission(scope);
  const { mutateAsync: undo } = useUndoPermission();
  const [step, setStep] = useState<Pick<AppAllowStep, 'open' | 'rows' | 'changed'>>({
    open: false,
    rows: [],
    changed: false,
  });
  const close = () => setStep((was) => ({ ...was, open: false }));
  const live = rowsToAllow(switchedRows(app));

  /** The history line of the change just saved, by exactly what it changed. */
  const eventOf = async (ids: readonly string[], next: PermissionState) => {
    const { entries } = await transport.getPermissionHistory({
      ...(scope.kind === 'agent' ? { agentId: scope.agentId } : {}),
      limit: 5,
    });
    return entries.find(
      ({ undoable, undone, metadata: { changes } }) =>
        undoable &&
        !undone &&
        changes.length === ids.length &&
        changes.every(
          ({ target, key, after }) =>
            target.kind === scope.kind &&
            key.kind === 'action' &&
            ids.includes(key.action) &&
            after === next
        )
    )?.id;
  };

  const say = async (ids: readonly string[], next: PermissionState) => {
    // Without its history line the change still stands, and History can undo it.
    const eventId = await eventOf(ids, next).catch(() => undefined);
    toast.success(savedNote(ids.length, next), {
      id: NOTE,
      ...(eventId
        ? {
            action: {
              label: 'Undo',
              onClick: () => void undo({ eventId }).catch(reportPermissionFailure),
            },
          }
        : {}),
    });
  };

  const save = (rows: readonly AppRowEntry[], next: PermissionState) => {
    const ids = rows.filter((row) => row.own !== next).map((row) => row.id);
    dropAppNote();
    write.mutate(
      {
        kind: 'patch',
        actions: Object.fromEntries(ids.map((id) => [id, next])),
        surface: scope.kind === 'agent' ? 'agent-page' : 'settings',
      },
      {
        onSuccess: () => void say(ids, next),
        onError: reportPermissionFailure,
        onSettled: close,
      }
    );
  };

  const askToAllow = (changed: boolean) => {
    // On a phone the note sits over the step's buttons.
    dropAppNote();
    setStep({ open: true, rows: live, changed });
  };

  return {
    saving: write.isPending,
    pick: (next: PermissionState) =>
      next === 'allowed' ? askToAllow(false) : save(switchedRows(app), next),
    step: {
      ...step,
      close,
      confirm: () => {
        if (wordsOf(live) === wordsOf(step.rows)) save(step.rows, 'allowed');
        else if (live.length === 0) close();
        else askToAllow(true);
      },
    } satisfies AppAllowStep,
  };
}
