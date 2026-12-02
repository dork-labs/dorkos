import { useState } from 'react';
import { Plus } from 'lucide-react';
import {
  RUNTIME_DESCRIPTORS,
  RuntimeIdentity,
  RuntimeSetupDialog,
  getRuntimeDescriptor,
  isRuntimeReady,
  useRuntimeCapabilities,
  useRuntimeRequirements,
} from '@/layers/entities/runtime';
import { renderRuntimeConnect } from '@/layers/features/runtime-connect';
import {
  ResponsiveDropdownMenu,
  ResponsiveDropdownMenuTrigger,
  ResponsiveDropdownMenuContent,
  ResponsiveDropdownMenuItem,
  ResponsiveDropdownMenuLabel,
  ResponsiveDropdownMenuRadioGroup,
  ResponsiveDropdownMenuRadioItem,
  ResponsiveDropdownMenuSeparator,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@/layers/shared/ui';
import { useClaudeAccounts } from '@/layers/shared/model';
import { STATUS_ITEM_TRIGGER_CLASS } from '../lib/status-item-classes';
import { ContinueOnRuntimeMenu } from './runtime-move/ContinueOnRuntimeMenu';

interface RuntimeItemProps {
  /**
   * Runtime type to display. The render site owns resolution: the session
   * row's server-authoritative `runtime` once the session has started, the
   * pending `?runtime=` selection or server default before that. Deliberately
   * NOT resolved here from a session id — the runtime-type endpoint
   * infers-on-miss (never 404s), so a forever-cached pre-bind fetch could pin
   * the wrong identity.
   */
  runtime: string;
  /**
   * The started session's resolved model id, paired with `runtime` to show
   * identity as runtime + model (spec decision 8). Nullish — pre-launch or a
   * runtime with no reported model — degrades the chip to the runtime alone.
   */
  model?: string | null;
  /** Called with the chosen runtime type when the user picks one pre-launch. */
  onChangeRuntime?: (type: string) => void;
  /**
   * Whether the runtime can still be chosen. False once the session has
   * started — runtime is immutable for a session's lifetime (ADR-0255).
   */
  canSelect: boolean;
  /**
   * The chat, so a STARTED one can continue on another runtime as a new chat
   * (ADR 261130-135004). Without it a started chat's chip is read-only.
   */
  sessionId?: string;
  /**
   * Say it in as few pixels as possible. Drops the `· <model>` half (DOR-1971)
   * — the runtime name is what makes this item worth a slot. The composer's
   * status line passes this `true` unconditionally: the model has its own item,
   * shown when a person pins it (ADR 261010-143211), and the Chat details panel
   * names it either way. A caller with no model item of its own may show it.
   */
  compact?: boolean;
  /**
   * The runtime's icon alone, with its name in the tooltip and accessible name.
   * The status line sets it at phone width, where the agent's name needs the room.
   */
  iconOnly?: boolean;
  /**
   * The started session's Claude account, or `null` pre-launch and for runtimes
   * with no account concept.
   *
   * Named in the chip's tooltip rather than on its face: the account is one
   * hover away everywhere a turn is composed, without spending a slot the
   * status line's density budget counts (DOR-1970 — it was legible on the
   * sidebar row and nowhere else, so the composer could not answer "which
   * account is this session spending?" at all).
   */
  account?: string | null;
}

/** Setup-dialog state: closed, scoped to one runtime, or the unscoped overview. */
type SetupDialogState = { open: boolean; runtime?: string };

/**
 * Status bar chip showing the session's agent runtime.
 *
 * Selectable in the pre-first-message state. Once a session has started its
 * runtime never changes: the chip then offers to continue the work on another
 * runtime, as a new chat with a summary of this one (`ContinueOnRuntimeMenu`).
 *
 * Pre-launch, the dropdown renders whenever it has something actionable:
 * another registered runtime to pick, a registered runtime that needs setup,
 * or a known runtime this server has not registered (the "Add a runtime"
 * entry). This keeps "Add a runtime" reachable on single-runtime installs —
 * the chip at the moment of choosing where a session runs is the one place a
 * user discovers that DorkOS speaks more than one runtime (spec
 * additional-agent-runtimes, 4.2). Only when nothing is actionable (or the
 * capability map is still loading) does it stay a quiet identity chip.
 *
 * Runtimes that are not ready are never dead options: they render as a single
 * "Connect" entry that opens the Ready/Connect setup surface (one-click
 * provisioning for OpenCode; the terminal detail lives behind Advanced).
 *
 * The account a Claude session bills to is chosen on its own chip beside this
 * one (`AccountItem`), not in this menu: one place for one choice (spec
 * `claude-account-ui` §6.1).
 */
export function RuntimeItem({
  runtime,
  model,
  onChangeRuntime,
  canSelect,
  sessionId,
  compact,
  iconOnly,
  account: sessionAccount,
}: RuntimeItemProps) {
  const { data: capabilityMap } = useRuntimeCapabilities();
  const { data: requirements } = useRuntimeRequirements();
  // The roster read, for naming the account a STARTED session already bills to.
  const { nameFor: accountName } = useClaudeAccounts();
  const [setupDialog, setSetupDialog] = useState<SetupDialogState>({ open: false });

  const registeredTypes = Object.keys(capabilityMap?.capabilities ?? {});
  // Ready runtimes are selectable; unsatisfied ones get the setup affordance.
  // While requirements load, isRuntimeReady is optimistically true — the
  // picker never flashes a needs-setup state it cannot substantiate.
  const readyTypes = registeredTypes.filter((t) => isRuntimeReady(requirements, t));
  const needsSetupTypes = registeredTypes.filter((t) => !isRuntimeReady(requirements, t));
  // Known runtimes with published setup steps that this server has not
  // registered — the "Add a runtime" entry point.
  const hasAddableRuntime =
    capabilityMap !== undefined &&
    Object.values(RUNTIME_DESCRIPTORS).some((d) => d.setup && !registeredTypes.includes(d.type));

  // Actionable content gates the dropdown: another runtime to select, a
  // registered runtime needing setup, or an addable runtime to discover.
  //
  // It does not re-test `canSelect`: the `if (!canSelect)` return below is
  // reached before any consumer of it, so a `canSelect &&` term here reads as
  // defensive but can never be the reason it is false.
  const canChangeRuntime =
    !!onChangeRuntime &&
    (registeredTypes.length > 1 || needsSetupTypes.length > 0 || hasAddableRuntime);

  // Read-only identity chip. Deliberately not dimmed: unlike a temporarily
  // disabled control, "this session runs on OpenCode · qwen2.5-coder" is the
  // chip's steady state, so it renders at full strength like the other info
  // items. Identity is runtime + model via the shared RuntimeIdentity.
  //
  // In the status line the model half stays off: the model has its own item when
  // pinned, and the Chat details panel names it regardless.
  const shownModel = compact ? null : model;
  const descriptor = getRuntimeDescriptor(runtime);
  const RuntimeIcon = descriptor.icon;
  // Icon only: the name moves to the tooltip's first line and the accessible name.
  const identity = iconOnly ? (
    <RuntimeIcon aria-hidden className="size-(--size-icon-xs) shrink-0" />
  ) : (
    <RuntimeIdentity runtime={runtime} model={shownModel} iconClassName="size-(--size-icon-xs)" />
  );
  const nameLine = iconOnly ? <span className="block">{descriptor.label}</span> : null;
  const chip = iconOnly ? (
    <span
      role="img"
      aria-label={descriptor.label}
      data-testid="runtime-item-icon"
      className="inline-flex items-center"
    >
      {identity}
    </span>
  ) : (
    identity
  );

  // Which account this session is actually spending, for the tooltip (DOR-1970).
  // Named whenever the session HAS one, not only when several are registered:
  // a multi-account guard is a LIST argument (an identical badge on every row
  // says nothing), and a tooltip costs a reader
  // nothing until they ask for it. `nameFor` falls back to the directory name,
  // so a line is never rendered blank.
  const accountLine = sessionAccount ? `Account: ${accountName(sessionAccount)}` : null;

  if (!canSelect && sessionId) {
    return (
      <ContinueOnRuntimeMenu
        sessionId={sessionId}
        runtime={runtime}
        label={iconOnly ? descriptor.label : undefined}
      >
        {identity}
      </ContinueOnRuntimeMenu>
    );
  }

  if (!canSelect) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{chip}</TooltipTrigger>
        <TooltipContent side="top">
          {nameLine}
          <span className="block">{'Set when the chat starts. It can’t change after.'}</span>
          {accountLine && <span className="block">{accountLine}</span>}
        </TooltipContent>
      </Tooltip>
    );
  }

  // Pre-launch but nothing actionable (every known runtime registered and
  // ready with no alternative to pick, or the list is still loading): quiet
  // identity chip, no dropdown affordance — but still worth a tooltip when
  // there is an account to name, which is the whole point of DOR-1970.
  if (!canChangeRuntime) {
    if (!accountLine && !nameLine) return chip;
    return (
      <Tooltip>
        <TooltipTrigger asChild>{chip}</TooltipTrigger>
        <TooltipContent side="top">
          {nameLine}
          {accountLine && <span className="block">{accountLine}</span>}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <>
      <ResponsiveDropdownMenu>
        <ResponsiveDropdownMenuTrigger asChild>
          <button
            className={STATUS_ITEM_TRIGGER_CLASS}
            aria-label={iconOnly ? `Runs on: ${descriptor.label}` : undefined}
            title={iconOnly ? descriptor.label : undefined}
          >
            {identity}
          </button>
        </ResponsiveDropdownMenuTrigger>
        <ResponsiveDropdownMenuContent side="top" align="start" className="w-56">
          <ResponsiveDropdownMenuLabel>Runs on</ResponsiveDropdownMenuLabel>
          <ResponsiveDropdownMenuRadioGroup
            value={runtime}
            onValueChange={(v) => onChangeRuntime?.(v)}
          >
            {readyTypes.map((type) => {
              const d = getRuntimeDescriptor(type);
              return (
                <ResponsiveDropdownMenuRadioItem key={type} value={type} icon={d.icon}>
                  {d.label}
                </ResponsiveDropdownMenuRadioItem>
              );
            })}
          </ResponsiveDropdownMenuRadioGroup>
          {needsSetupTypes.map((type) => {
            const d = getRuntimeDescriptor(type);
            return (
              <ResponsiveDropdownMenuItem
                key={type}
                icon={d.icon}
                description="Connect"
                onSelect={() => setSetupDialog({ open: true, runtime: type })}
              >
                {d.label}
              </ResponsiveDropdownMenuItem>
            );
          })}
          {hasAddableRuntime && (
            <>
              <ResponsiveDropdownMenuSeparator />
              <ResponsiveDropdownMenuItem
                icon={Plus}
                onSelect={() => setSetupDialog({ open: true })}
              >
                Add a runtime
              </ResponsiveDropdownMenuItem>
            </>
          )}
        </ResponsiveDropdownMenuContent>
      </ResponsiveDropdownMenu>
      <RuntimeSetupDialog
        runtime={setupDialog.runtime}
        open={setupDialog.open}
        onOpenChange={(open) => setSetupDialog((s) => ({ ...s, open }))}
        renderConnect={renderRuntimeConnect}
        showConnectSuccess
        onRuntimeReady={(type) => {
          // Connect just succeeded — hand off the runtime: select the one it was
          // opened for (sets pendingRuntime + ?runtime=) so the chip reflects it
          // and the first send binds to it. The dialog now stays open on its
          // success panel; the person closes it with Done (no silent auto-close).
          onChangeRuntime?.(type);
        }}
      />
    </>
  );
}
