/**
 * The one-time question after the update (spec `fewer-asks` §7.3): "Which of
 * these agents did you make?". A dialog on tablet and desktop, a bottom sheet
 * on a phone, opened from its Inbox "Needs you" row, never on launch.
 *
 * @module features/permissions/ui/OwnerMadePromptDialog
 */
import { useId, useMemo, useState } from 'react';
import {
  Button,
  Checkbox,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/layers/shared/ui';
import {
  isOwnerMadeUndecided,
  useAnswerOwnerMadePrompt,
  useOwnerMade,
} from '@/layers/entities/permissions';
import {
  OWNER_MADE_PROMPT_BODY,
  OWNER_MADE_PROMPT_FOOTER,
  OWNER_MADE_PROMPT_SAVE,
  OWNER_MADE_PROMPT_SKIP,
  OWNER_MADE_PROMPT_TITLE,
  ownerMadeAlreadyCount,
} from '../lib/owner-made-copy';
import { sortOwnerMadeAgents } from '../lib/owner-made-state';
import { reportPermissionFailure } from '../lib/report-failure';
import { OwnerMadeAgentName, OwnerMadeMovedChip, OwnerMadeOriginChip } from './OwnerMadeLabels';

/** Props for {@link OwnerMadePromptDialog}. */
export interface OwnerMadePromptDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when it opens or closes, by its own buttons, Esc or a click outside. */
  onOpenChange: (open: boolean) => void;
  /** Where focus goes when it closes; the dialog's own default when absent. */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * The question. Lists only undecided agents (no mark, or a mark whose folder
 * moved), with nothing ticked; the whole row ticks its box. Agents that already
 * count fold into one muted line. Save, enabled once a box is ticked, confirms
 * them (marking waits on the owner's confirmation); Skip dismisses the question.
 * Either answer closes it; a refusal leaves it open.
 *
 * @param props - See {@link OwnerMadePromptDialogProps}.
 */
export function OwnerMadePromptDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: OwnerMadePromptDialogProps) {
  const { data } = useOwnerMade();
  const answer = useAnswerOwnerMadePrompt();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const listId = useId();
  const undecided = useMemo(
    () => sortOwnerMadeAgents((data?.agents ?? []).filter(isOwnerMadeUndecided)),
    [data?.agents]
  );
  const counted = data?.agents.filter((agent) => agent.ownerMade) ?? [];
  const dorkBotCounts = counted.some((agent) => agent.origin.kind === 'dorkos');
  const already = ownerMadeAlreadyCount(
    dorkBotCounts,
    counted.filter((agent) => agent.origin.kind !== 'dorkos').length
  );
  // Only agents still listed: one decided elsewhere meanwhile is not sent.
  const chosen = undecided.filter((agent) => ticked.has(agent.id)).map((agent) => agent.id);

  const toggle = (agentId: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(agentId);
      else next.delete(agentId);
      return next;
    });

  const send = (kind: 'confirmed' | 'dismissed') =>
    answer.mutate(
      { answer: kind, agentIds: kind === 'confirmed' ? chosen : [] },
      { onSuccess: () => onOpenChange(false), onError: reportPermissionFailure }
    );

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent
        className="!min-h-0 sm:max-w-[30rem]"
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      >
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{OWNER_MADE_PROMPT_TITLE}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{OWNER_MADE_PROMPT_BODY}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="mt-2 overflow-y-auto">
          <ul id={listId} className="flex flex-col" data-testid="owner-made-prompt-list">
            {undecided.map((agent) => {
              const boxId = `${listId}-${agent.id}`;
              return (
                <li key={agent.id}>
                  {/* The whole row is the box's target: 44px on touch. */}
                  <label
                    htmlFor={boxId}
                    className="hover:bg-accent/50 has-[:focus-visible]:ring-ring flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md px-1 py-2 has-[:focus-visible]:ring-2 md:min-h-9 md:py-0"
                  >
                    <span className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
                      <OwnerMadeAgentName name={agent.name} className="max-w-full font-normal" />
                      <span className="flex flex-wrap items-center gap-1">
                        <OwnerMadeOriginChip origin={agent.origin} />
                        {agent.moved ? <OwnerMadeMovedChip /> : null}
                      </span>
                    </span>
                    <Checkbox
                      id={boxId}
                      checked={ticked.has(agent.id)}
                      disabled={answer.isPending}
                      onCheckedChange={(state) => toggle(agent.id, state === true)}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
          {/* Full width under the list, on the rows' left edge. */}
          {already ? <p className="text-muted-foreground mt-2 px-1 text-xs">{already}</p> : null}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted-foreground text-xs">{OWNER_MADE_PROMPT_FOOTER}</p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="ghost"
              className="min-h-11 md:min-h-0"
              disabled={answer.isPending}
              onClick={() => send('dismissed')}
            >
              {OWNER_MADE_PROMPT_SKIP}
            </Button>
            <Button
              className="min-h-11 md:min-h-0"
              disabled={answer.isPending || chosen.length === 0}
              onClick={() => send('confirmed')}
            >
              {OWNER_MADE_PROMPT_SAVE}
            </Button>
          </div>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
