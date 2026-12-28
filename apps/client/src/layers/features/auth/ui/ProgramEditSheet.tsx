import { useId, useState } from 'react';
import {
  PROGRAM_NAME_MAX,
  PROGRAM_SAVED_KEY_LINE,
  fullIncludesFiles,
  programLevelName,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  SwitchSettingRow,
} from '@/layers/shared/ui';
import {
  PROGRAM_LEVEL_NAMES,
  gainTexts,
  levelOfName,
  levelPromise,
  type ProgramChange,
} from '../lib/program-copy';
import { useRevokeProgram, useUpdateProgram } from '../model/use-programs';
import { ProgramFilesRow } from './ProgramFilesRow';

/** Props for {@link ProgramEditSheet}. */
export interface ProgramEditSheetProps {
  /** The program being changed, or `null` while the sheet is closed. */
  program: ProgramView | null;
  /** Called when the sheet closes, saved or not. */
  onClose: () => void;
}

/**
 * One program's settings, as a sheet: a bottom sheet on a phone and a dialog on
 * a desktop. Rename it, set its level (the agent Files & commands picker's
 * names, plus Read only), what it may read, **Files on this computer** for one
 * that reads all chats, and **Trust its words**, or revoke it. A change that gives it more says so before saving, and the server holds
 * it for "Confirm it's you". A carried-over program's reach counts as unset:
 * saving it sends the reach, so keeping All chats is one save that ends
 * "carried over"; files never asked about are sent the same way. The command line's own key offers no raise, which the
 * server would refuse.
 */
export function ProgramEditSheet({ program, onClose }: ProgramEditSheetProps) {
  return (
    <ResponsiveDialog open={program !== null} onOpenChange={(open) => !open && onClose()}>
      {program && <SheetBody key={program.programId} program={program} onClose={onClose} />}
    </ResponsiveDialog>
  );
}

/** The sheet's fields, fresh for each program it opens on. */
function SheetBody({ program, onClose }: { program: ProgramView; onClose: () => void }) {
  const nameId = useId();
  const update = useUpdateProgram();
  const revoke = useRevokeProgram();
  const [name, setName] = useState(program.name);
  // The command line's own key runs at the lowest level whatever is stored, as its row says.
  const shownLevel = programLevelName(program.savedKey ? null : program.level);
  const [levelName, setLevelName] = useState(shownLevel);
  const [reach, setReach] = useState(program.reach);
  const [files, setFiles] = useState(program.files === true);
  const filesIncluded = fullIncludesFiles({ level: levelOfName(levelName), reach });
  // Its words are always marked, whatever is stored (spec §7.4).
  const shownTrusted = program.savedKey ? false : program.wordsTrusted;
  const [wordsTrusted, setWordsTrusted] = useState(shownTrusted);

  const change: ProgramChange = {
    ...(name.trim() !== program.name ? { name: name.trim() } : {}),
    ...(levelName !== shownLevel ? { level: levelOfName(levelName) } : {}),
    // A carried-over reach was never chosen: saving chooses it, even unchanged.
    ...(reach !== program.reach || program.carriedOver ? { reach } : {}),
    // Its own chats has no switch, and Full autonomy includes files: neither sends one.
    ...(reach === 'all' && !filesIncluded && files !== program.files ? { files } : {}),
    ...(wordsTrusted !== shownTrusted ? { wordsTrusted } : {}),
  };
  const changed = Object.keys(change).length > 0;
  const gains = gainTexts(program, change);

  async function save() {
    if (await update.run(program.programId, change)) onClose();
  }

  async function revokeIt() {
    if (await revoke.run(program.programId)) onClose();
  }

  return (
    <ResponsiveDialogContent className="sm:max-w-md">
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>{program.name}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>What this program may do.</ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ResponsiveDialogBody className="space-y-5">
        {program.savedKey && (
          <p className="text-muted-foreground text-xs">{PROGRAM_SAVED_KEY_LINE}</p>
        )}
        {program.carriedOver && (
          <p className="text-muted-foreground text-xs" role="status">
            {reach === 'all'
              ? 'Saving keeps it at All chats and clears “carried over”.'
              : 'Saving narrows it to its own chats and clears “carried over”.'}
          </p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor={nameId}>Name</Label>
          <Input
            id={nameId}
            value={name}
            maxLength={PROGRAM_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Level</legend>
          <RadioGroup
            value={levelName}
            onValueChange={(value) => setLevelName(value as typeof levelName)}
            aria-label="Level"
          >
            {PROGRAM_LEVEL_NAMES.map((level) => (
              <Choice
                key={level}
                value={level}
                title={level}
                description={levelPromise(level)}
                disabled={program.savedKey && level !== 'Read only'}
              />
            ))}
          </RadioGroup>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">What it may read</legend>
          {/* The gap the choices have between them, so Files is not read as one of them. */}
          <div className="space-y-3 max-md:space-y-4">
            <RadioGroup
              value={reach}
              onValueChange={(value) => setReach(value as typeof reach)}
              aria-label="What it may read"
            >
              <Choice value="own" title="Its own chats" description="Only chats it started." />
              <Choice value="all" title="All chats" description="Every chat on this computer." />
            </RadioGroup>
            <ProgramFilesRow
              reach={reach}
              included={filesIncluded}
              checked={files}
              onChange={setFiles}
            />
          </div>
        </fieldset>
        <SwitchSettingRow
          label="Trust its words"
          description="Its messages count as yours. Leave off unless you wrote it."
          checked={wordsTrusted}
          onCheckedChange={setWordsTrusted}
          disabled={program.savedKey}
        />
        {gains.length > 0 && (
          <div className="bg-muted/50 space-y-1 rounded-md p-3 text-xs" role="status">
            <p className="font-medium">This gives it more, so you’ll confirm it’s you.</p>
            <ul className="text-muted-foreground list-disc space-y-0.5 pl-4">
              {gains.map((gain) => (
                <li key={gain}>{gain}</li>
              ))}
            </ul>
          </div>
        )}
        {(update.error ?? revoke.error) && (
          <p className="text-destructive text-xs" role="alert">
            {update.error ?? revoke.error}
          </p>
        )}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter className="gap-2 sm:justify-between">
        <RevokeButton
          name={program.name}
          disabled={revoke.pendingId !== null}
          onRevoke={revokeIt}
        />
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => void save()}
            disabled={!changed || !name.trim() || update.isPending}
          >
            {update.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </ResponsiveDialogFooter>
    </ResponsiveDialogContent>
  );
}

/** One radio choice: its name and what it means. */
function Choice({
  value,
  title,
  description,
  disabled = false,
}: {
  value: string;
  title: string;
  description: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <RadioGroupItem value={value} id={id} disabled={disabled} className="mt-0.5" />
      <div className="space-y-0.5">
        <Label htmlFor={id} className={disabled ? 'text-sm opacity-60' : 'text-sm'}>
          {title}
        </Label>
        <p className="text-muted-foreground text-xs">{description}</p>
      </div>
    </div>
  );
}

/** Revoke, after a yes: its key stops working on its next request. */
function RevokeButton({
  name,
  disabled,
  onRevoke,
}: {
  name: string;
  disabled: boolean;
  onRevoke: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="text-destructive" disabled={disabled}>
          Revoke
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke “{name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            Anything using its key loses access right away. This can’t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onRevoke}>Revoke</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
