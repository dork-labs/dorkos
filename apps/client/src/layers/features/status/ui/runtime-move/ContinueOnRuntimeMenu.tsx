/**
 * The runtime chip of a STARTED chat (ADR `261130-135004`): a chat never
 * changes runtime, so picking another one asks first, then opens a new chat
 * there that gets a summary of this one. The person's pick is the approval.
 *
 * A runtime the server says cannot take this chat (no permission level as
 * safe as this chat's, or a chat it cannot summarize yet) is listed but
 * cannot be picked, with the reason beside it.
 *
 * @module features/status/ui/runtime-move/ContinueOnRuntimeMenu
 */
import { useState, type ReactNode } from 'react';
import type { RuntimeMoveUnavailable } from '@dorkos/shared/chat-links';
import {
  getRuntimeDescriptor,
  isRuntimeReady,
  useRuntimeRequirements,
} from '@/layers/entities/runtime';
import { useContinueOnRuntime, useRuntimeMoveTargets } from '@/layers/entities/session';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  ResponsiveDropdownMenu,
  ResponsiveDropdownMenuContent,
  ResponsiveDropdownMenuItem,
  ResponsiveDropdownMenuLabel,
  ResponsiveDropdownMenuTrigger,
} from '@/layers/shared/ui';
import { STATUS_ITEM_TRIGGER_CLASS } from '../../lib/status-item-classes';

/** Why a runtime cannot be picked, in the menu's words. */
const UNAVAILABLE: Record<RuntimeMoveUnavailable, string> = {
  not_ready: 'Not set up',
  history_unreadable: 'Can’t summarize this chat yet',
  no_mode: 'No permission level this safe',
};

interface ContinueOnRuntimeMenuProps {
  /** The started chat. */
  sessionId: string;
  /** The runtime it runs on. */
  runtime: string;
  /** The chip's face: the runtime's identity. */
  children: ReactNode;
  /** The trigger's accessible name, when the face is an icon alone. */
  label?: string;
}

/**
 * The runtime chip of a started chat, with its move to another runtime. The
 * menu's runtimes are read, and the move is set up, only once it is opened.
 */
export function ContinueOnRuntimeMenu({
  sessionId,
  runtime,
  children,
  label,
}: ContinueOnRuntimeMenuProps) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <>
      <ResponsiveDropdownMenu open={open} onOpenChange={setOpen}>
        <ResponsiveDropdownMenuTrigger asChild>
          <button
            className={STATUS_ITEM_TRIGGER_CLASS}
            aria-label={label ? `Runs on: ${label}` : undefined}
            title={label}
            data-testid="runtime-move-trigger"
          >
            {children}
          </button>
        </ResponsiveDropdownMenuTrigger>
        <ResponsiveDropdownMenuContent side="top" align="start" className="w-64">
          <ResponsiveDropdownMenuLabel>
            Runs on {getRuntimeDescriptor(runtime).label}
          </ResponsiveDropdownMenuLabel>
          {open && <MoveTargets sessionId={sessionId} onPick={setPicked} />}
        </ResponsiveDropdownMenuContent>
      </ResponsiveDropdownMenu>
      {picked !== null && (
        <ConfirmMove sessionId={sessionId} runtime={picked} onClose={() => setPicked(null)} />
      )}
    </>
  );
}

/** The other runtimes, each to pick or with why it can't be picked. */
function MoveTargets({
  sessionId,
  onPick,
}: {
  sessionId: string;
  onPick: (runtime: string) => void;
}) {
  const { data: requirements } = useRuntimeRequirements();
  const { data: targets, isLoading, isError } = useRuntimeMoveTargets(sessionId, true);
  const ready = (targets ?? []).filter((t) => isRuntimeReady(requirements, t.runtime));
  if (isLoading) return <ResponsiveDropdownMenuItem disabled>Loading…</ResponsiveDropdownMenuItem>;
  if (isError) {
    return <ResponsiveDropdownMenuItem disabled>Couldn’t load runtimes</ResponsiveDropdownMenuItem>;
  }
  if (ready.length === 0) {
    return (
      <ResponsiveDropdownMenuItem disabled>No other runtime is set up</ResponsiveDropdownMenuItem>
    );
  }
  return (
    <>
      {ready.map((target) => {
        const d = getRuntimeDescriptor(target.runtime);
        return (
          <ResponsiveDropdownMenuItem
            key={target.runtime}
            icon={d.icon}
            disabled={!target.available}
            description={target.why ? UNAVAILABLE[target.why] : 'Continue in a new chat'}
            onSelect={() => onPick(target.runtime)}
          >
            {d.label}
          </ResponsiveDropdownMenuItem>
        );
      })}
    </>
  );
}

/** Ask before the move: it starts a new chat, which gets a summary, not the history. */
function ConfirmMove({
  sessionId,
  runtime,
  onClose,
}: {
  sessionId: string;
  runtime: string;
  onClose: () => void;
}) {
  const move = useContinueOnRuntime(sessionId);
  const name = getRuntimeDescriptor(runtime).label;
  return (
    <AlertDialog open onOpenChange={(next) => !next && !move.isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Continue on {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            <span>Starts a new chat on {name}.</span>{' '}
            <span>It gets a summary of this one, not its full history.</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {move.error && (
          <p role="alert" className="text-destructive text-sm">
            {move.error.message || 'Couldn’t start the new chat. Try again.'}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={move.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={move.isPending}
            onClick={(event) => {
              // Stays open until the new chat opens, or to show why it didn't.
              event.preventDefault();
              move.start(runtime, onClose);
            }}
          >
            {move.isPending ? 'Starting…' : 'Start new chat'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
