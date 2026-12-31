/**
 * The rules under one Claude account's row in Settings → Runtimes: where it may
 * work ("Only for client-app" and "Limit to projects…") and, for a registered
 * account, whether DorkOS moves room agents to it on its own (Re-seat P0) and
 * whether agents may pick it by name while Flow is off (DOR-5033).
 *
 * Every write is a person-only route; a refusal shows the server's sentence.
 *
 * @module features/settings/ui/runtimes/sections/AccountRowRules
 */

import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import type { ProjectRef } from '@dorkos/shared/project-schemas';
import { Button, Label, Switch } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import { LimitToProjectsDialog, messageOf, useInvalidateRules } from './AccountProjectRules';

/** One account's rules, as its row passes them. */
export interface AccountRule {
  /** The account's registry id, or `default` for Main. */
  accountId: string;
  /** The projects it is kept to, or null for any project. */
  onlyProjects: readonly ProjectRef[] | null;
  /**
   * Whether agents are kept off it in automatic moves. Absent for an account
   * with no registry row (Main standing alone), which has no switch.
   */
  noAutoMove?: boolean;
  /**
   * Whether agents may pick it by name while Flow is off (DOR-5033). Absent for
   * an account with no registry row, which agents never pick.
   */
  agentsMayPick?: boolean;
  /**
   * `true` for this computer's main sign-in (the row `default` names, as the
   * server reports it): agents never pick it, so its switch stays off.
   */
  isMain?: boolean;
}

/**
 * Turn an account's automatic moves on or off, then refresh what the rules
 * feed: the config block and every account read.
 *
 * @param accountId - The account's registry id.
 */
export function useSetAccountNoAutoMove(accountId: string) {
  const transport = useTransport();
  const invalidate = useInvalidateRules();
  return useMutation({
    mutationFn: (noAutoMove: boolean) => transport.setAccountNoAutoMove(accountId, noAutoMove),
    onSuccess: invalidate,
  });
}

/**
 * Let agents pick an account by name, or refuse them, then refresh what the
 * rules feed.
 *
 * @param accountId - The account's registry id.
 */
function useSetAccountAgentsMayPick(accountId: string) {
  const transport = useTransport();
  const invalidate = useInvalidateRules();
  return useMutation({
    mutationFn: (agentsMayPick: boolean) =>
      transport.setAccountAgentsMayPick(accountId, agentsMayPick),
    onSuccess: invalidate,
  });
}

/**
 * One on/off rule. The switch leads the text on desktop; on a phone it sits at
 * the right, level with the label's first line, and the whole row flips it.
 */
function RuleSwitch({
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
  error,
  testId,
}: {
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled: boolean;
  /** Why the last change was refused, if it was. */
  error: Error | null;
  testId: string;
}) {
  const id = useId();
  const descriptionId = `${id}-description`;
  return (
    <div className="mt-1 space-y-1 max-md:mt-0">
      <div className="relative flex items-start gap-2 max-md:min-h-11 max-md:flex-row-reverse max-md:gap-3 max-md:py-2">
        <Switch
          id={id}
          size="sm"
          className="mt-0.5 max-md:mt-0"
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled}
          aria-describedby={descriptionId}
          data-testid={testId}
        />
        <div className="min-w-0 max-md:flex-1">
          <Label
            htmlFor={id}
            // The label covers its row on a phone, so a tap anywhere flips the
            // switch. A switch that can't change leaves its row inert.
            className={cn(
              'text-xs font-normal max-md:min-h-6',
              disabled ? 'max-md:pointer-events-none' : 'max-md:after:absolute max-md:after:inset-0'
            )}
          >
            {label}
          </Label>
          <p id={descriptionId} className="text-muted-foreground text-xs">
            {description}
          </p>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive flex items-start gap-1.5 text-xs">
          <CircleAlert className="mt-px size-3 shrink-0" aria-hidden />
          <span>{messageOf(error)}</span>
        </p>
      )}
    </div>
  );
}

/**
 * "Agents may pick this account": off until a person opens it. Core's own rule
 * reads it while no mini app such as Flow decides (DOR-5033). On Main's own row
 * it stays off and disabled, and says why: core never lets an agent pick Main.
 */
function AgentsMayPickSwitch({
  accountId,
  agentsMayPick,
  isMain,
  disabled,
}: {
  accountId: string;
  agentsMayPick: boolean;
  isMain: boolean;
  disabled: boolean;
}) {
  const save = useSetAccountAgentsMayPick(accountId);
  // While a change is saving, show where it is going rather than where it was.
  // Main reads off whatever is stored: the server refuses agents there anyway.
  const on = !isMain && (save.isPending ? save.variables === true : agentsMayPick);
  return (
    <RuleSwitch
      label="Agents may pick this account"
      description={
        isMain ? 'Agents never pick the main sign-in.' : 'Used when Flow is off or still loading.'
      }
      checked={on}
      onCheckedChange={(next) => save.mutate(next)}
      disabled={disabled || isMain || save.isPending}
      error={save.error}
      testId="claude-account-agents-may-pick"
    />
  );
}

/**
 * "Move agents here automatically": on unless a person kept agents off the
 * account. A person can still move an agent there by hand either way.
 */
function AutoMoveSwitch({
  accountId,
  noAutoMove,
  disabled,
}: {
  accountId: string;
  noAutoMove: boolean;
  disabled: boolean;
}) {
  const save = useSetAccountNoAutoMove(accountId);
  // While a change is saving, show where it is going rather than where it was.
  const on = save.isPending ? save.variables === false : !noAutoMove;
  return (
    <RuleSwitch
      label="Move agents here automatically"
      description="When an agent runs out in a room, it can continue here."
      checked={on}
      onCheckedChange={(next) => save.mutate(!next)}
      disabled={disabled || save.isPending}
      error={save.error}
      testId="claude-account-auto-move"
    />
  );
}

/**
 * The rules under an account's row: the "Limit to projects…" dialog, and the
 * automatic-moves and agents-may-pick switches when the account has a registry
 * row.
 *
 * @param props.name - What the person calls the account.
 * @param props.rule - Its id and rules.
 * @param props.disabled - True while a write to the accounts is saving.
 */
export function AccountRowRules({
  name,
  rule,
  disabled,
}: {
  name: string;
  rule: AccountRule;
  disabled: boolean;
}) {
  const [limiting, setLimiting] = useState(false);
  return (
    <>
      <Button
        variant="link"
        size="sm"
        className="text-muted-foreground h-auto px-0 py-0.5 text-xs max-md:h-11"
        onClick={() => setLimiting(true)}
        disabled={disabled}
      >
        Limit to projects…
      </Button>
      {/* Mounted only while open, so it starts from the rule as it is now. */}
      {limiting && (
        <LimitToProjectsDialog
          open
          onOpenChange={setLimiting}
          accountId={rule.accountId}
          accountName={name}
          current={rule.onlyProjects}
        />
      )}
      {rule.noAutoMove !== undefined && (
        <AutoMoveSwitch
          accountId={rule.accountId}
          noAutoMove={rule.noAutoMove}
          disabled={disabled}
        />
      )}
      {rule.agentsMayPick !== undefined && (
        <AgentsMayPickSwitch
          accountId={rule.accountId}
          agentsMayPick={rule.agentsMayPick}
          isMain={rule.isMain === true}
          disabled={disabled}
        />
      )}
    </>
  );
}
