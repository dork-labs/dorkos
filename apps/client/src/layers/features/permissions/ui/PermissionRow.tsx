import { useRef, type ReactNode } from 'react';
import type { PermissionState } from '@dorkos/shared/permissions';
import { PermissionStateSwitch } from '@/layers/shared/ui';
import type { RowDisclosure } from '../model/use-open-rows';
import {
  ACTIONS_CAN_BE_ALLOWED,
  BLOCK_OR_ASK,
  READS_DONT_ASK,
  STATE_LABEL,
} from '../lib/permission-copy';
import { RowLink, RowShell } from './RowShell';

/** Props for {@link PermissionRow}. */
export interface PermissionRowProps extends RowDisclosure {
  /** The area's id, for test ids and labels. */
  areaId: string;
  /** The row label, e.g. "Rooms". */
  label: string;
  /** One plain sentence saying what the area covers. */
  description: string;
  /** A floor area is never Allowed; its switch offers two states. */
  floor: boolean;
  /** The state the switch shows. */
  value: PermissionState;
  /** Where the state came from, in words. Shown once the row is open. */
  sourceText: string;
  /** The "Why?" link after the source line (`PermissionWhy`). */
  why: ReactNode;
  /** What its actions have of their own, in words. Shown while the row is closed. */
  exceptions?: string | null;
  /** The area is Ask and holds a read, which runs anyway. */
  readsRun?: boolean;
  /** Set on an agent's row when the agent has its own setting here. */
  changed?: boolean;
  /** What a changed row says without being opened, e.g. "Everyone: Allowed". */
  changedText?: string;
  /** Called with the state a person picked. */
  onChange: (next: PermissionState) => void;
  /** Take this layer's own setting away. Leave out when there is none. */
  onReset?: () => void;
  /** The Reset link's words, when "Reset" alone doesn't say what comes back. */
  resetLabel?: string;
  /**
   * A write is in flight: the switch is busy and the Reset link is off.
   */
  disabled?: boolean;
  /** The "agents differ" chip. */
  chip?: ReactNode;
  /** The area's single actions. */
  details?: ReactNode;
}

/**
 * One permission area as a row: its name, one-line description and three-way
 * switch, with only what is worth saying under them. Opened, it says where the
 * state came from and lists the area's actions. The same row renders the default
 * layer and one agent's layer; only its caller knows where a change is written.
 *
 * @param props - See {@link PermissionRowProps}.
 */
export function PermissionRow({
  areaId,
  label,
  description,
  floor,
  value,
  sourceText,
  why,
  exceptions = null,
  readsRun = false,
  changed = false,
  changedText,
  onChange,
  onReset,
  resetLabel = 'Reset',
  disabled = false,
  chip,
  details,
  open,
  onOpenChange,
}: PermissionRowProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const shownExceptions = open ? null : exceptions;
  const rowNotes = [
    floor ? (details ? ACTIONS_CAN_BE_ALLOWED : BLOCK_OR_ASK) : null,
    readsRun ? READS_DONT_ASK : null,
  ].filter(Boolean);
  return (
    <RowShell
      testId={`permission-row-${areaId}`}
      label={label}
      description={description}
      choice={STATE_LABEL[value]}
      changed={changed}
      triggerRef={trigger}
      open={open}
      onOpenChange={onOpenChange}
      control={
        <PermissionStateSwitch
          value={value}
          onChange={onChange}
          busy={disabled}
          floor={floor}
          aria-label={label}
        />
      }
      notes={
        <>
          {changedText ? <span>{changedText}</span> : null}
          {shownExceptions ? <span>{shownExceptions}</span> : null}
          {chip}
          {onReset ? (
            <RowLink
              aria-label={`${resetLabel}: ${label}`}
              disabled={disabled}
              onClick={() => {
                // The link goes once the setting does, so focus moves to the row first.
                trigger.current?.focus();
                onReset();
              }}
            >
              {resetLabel}
            </RowLink>
          ) : null}
        </>
      }
    >
      <p className="text-muted-foreground text-xs">
        <span>{sourceText}</span> · {why}
      </p>
      {rowNotes.length > 0 ? (
        <p className="text-muted-foreground pt-1 text-xs">{rowNotes.join(' ')}</p>
      ) : null}
      {details}
    </RowShell>
  );
}
