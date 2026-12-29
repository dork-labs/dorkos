import type { ProgramReach } from '@dorkos/shared/program-schemas';
import { SwitchSettingRow } from '@/layers/shared/ui';

/** Props for {@link ProgramFilesRow}. */
export interface ProgramFilesRowProps {
  /** What the program may read, as chosen in the sheet. */
  reach: ProgramReach;
  /** Whether its level already includes files: the switch then shows on and can't move. */
  included: boolean;
  /** Whether the switch is on. */
  checked: boolean;
  /** Called with the switch's new state. */
  onChange: (checked: boolean) => void;
}

/**
 * **Files on this computer**, under All chats: whether a program may open files,
 * add agents and start chats in any folder. A program set to Its own chats has
 * no switch, only a line saying what it can't do itself.
 */
export function ProgramFilesRow({ reach, included, checked, onChange }: ProgramFilesRowProps) {
  if (reach === 'own') {
    return (
      <div className="space-y-0.5">
        <p className="text-sm font-medium">Files on this computer</p>
        <p className="text-muted-foreground text-xs">
          It can’t open files itself. Agents it messages can, and tell it what’s inside.
        </p>
      </div>
    );
  }
  return (
    <SwitchSettingRow
      label="Files on this computer"
      description={
        <>
          <span className="block">
            Read files, list folders, add agents, and start chats in any folder DorkOS can open.
          </span>
          <span className="mt-1 block">
            {included
              ? 'Full autonomy includes files.'
              : 'Even when off, agents can tell it what’s in files, and chats can quote them.'}
          </span>
        </>
      }
      checked={included || checked}
      onCheckedChange={onChange}
      disabled={included}
    />
  );
}
