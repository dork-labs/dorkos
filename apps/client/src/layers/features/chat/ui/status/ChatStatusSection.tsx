import { useCallback, useMemo, useState } from 'react';
import type { StatusBarSlotContext } from '@dorkos/extension-api';
import type { SessionStatusEvent, ConnectionState } from '@dorkos/shared/types';
import type { PermissionModeDescriptor } from '@dorkos/shared/agent-runtime';
import {
  useSessionStatus,
  useSessionStreamStatus,
  useSessionChatStore,
  useModels,
  useHasConfirmedAuto,
  useModeBeforePlan,
} from '@/layers/entities/session';
import { useWorkspaceForSession } from '@/layers/entities/workspace';
import { useOnNetwork } from '@/layers/entities/config';
import { useProjectForCwd } from '@/layers/entities/project';
import {
  useCapabilitiesForRuntime,
  useRuntimeCapabilities,
  useRuntimeRequirements,
  isRuntimeReady,
  getRuntimeDescriptor,
} from '@/layers/entities/runtime';
import {
  StatusLine,
  SessionPopover,
  NetworkTurnCapPill,
  AutoModeConfirmDialog,
  UsageRevealPopover,
  useGitStatus,
  isGitStatusOk,
  useRuntimeChip,
  useSessionAccount,
  accountChipPromotion,
  useStatusUsage,
  useSessionDiagnostics,
  useStatusBarPins,
  useSessionPopoverShortcut,
  useStatusBudget,
  partitionSubagents,
  gitPromotionState,
  selectPromotedItems,
  applyStatusBudget,
  isPhoneDensity,
  useMakeDefaultStop,
  MakeDefaultStopLine,
  type StatusPromotionContext,
  showsStaleMark,
  useExtensionStatusItems,
} from '@/layers/features/status';
import { findWorkingMode } from '@/layers/shared/lib';
import { useMediaQuery, useNow } from '@/layers/shared/model';
import { compactComposerGate } from '../../model/build-palette-commands';
import { useCompactionChip } from '../../model/status/use-compaction-chip';
import { useUsageReveal } from '../../model/use-usage-reveal';
import { buildStatusItemNodes } from './status-item-nodes';
import { ExtensionStatusRows } from './ExtensionStatusItems';
import { DirectMessageSafetyLine } from './DirectMessageSafetyLine';

/**
 * The stable stand-in for "this runtime's capability profile has not arrived".
 *
 * Module-level so its identity never changes. See its one use site below.
 */
const NO_DECLARED_MODES: readonly PermissionModeDescriptor[] = [];

/**
 * Below Tailwind's `sm` breakpoint: where an extension's status item is asked
 * for its short form (`StatusBarSlotContext.compact`, spec §6.6).
 */
const PHONE_WIDTH_QUERY = '(max-width: 639px)';

interface ChatStatusSectionProps {
  sessionId: string;
  sessionStatus: SessionStatusEvent | null;
  isStreaming: boolean;
  /** Live-sync connection state (from the durable `/events` stream). */
  syncConnectionState: ConnectionState;
  /** Agent display name for the identity chip. */
  agentName?: string;
  /** Agent color (HSL or hex) for the identity chip. */
  agentColor?: string;
  /** Agent emoji for the identity chip. */
  agentEmoji?: string;
  /** The agent's stored nickname, for its Block Buddy (DOR-3065). */
  agentNickname?: string;
  /** Agent working directory path (used for context menu actions). */
  agentPath?: string;
  /**
   * Draw no status line (DOR-3074): a chat drawn as a direct message keeps the
   * model, account, permission mode, usage and git behind its session view
   * instead. Safety and limits stay: the network notice and a nearly full
   * context show on a quiet line of their own (`DirectMessageSafetyLine`), and
   * what a typed command opens (`/context`, the Full-autonomy question) still
   * opens. The session shortcut does nothing, having no popover to open.
   */
  lineHidden?: boolean;
}

/**
 * The composer's status line and the Session panel behind its `⋯`.
 *
 * Owns every data source the line reads, folds them into one promotion context,
 * and hands the registry an ordered set of promoted items to draw. Nothing here
 * decides visibility inline — that lives in the registry, so the same decision
 * can be measured, tested, and truncated.
 *
 * The bar's own width is measured here and cut to a budget before anything is
 * drawn, because the line never scrolls and never wraps: what the width cannot
 * afford becomes a `+N` on the `⋯` instead of an item nobody can reach.
 *
 * @param props - Session identity, streaming state, and the agent's identity.
 */
export function ChatStatusSection({
  sessionId,
  sessionStatus,
  isStreaming,
  syncConnectionState,
  agentName,
  agentColor,
  agentEmoji,
  agentNickname,
  agentPath,
  lineHidden = false,
}: ChatStatusSectionProps) {
  // The real width of the bar, not a viewport breakpoint — see `useStatusBudget`.
  const { ref: barRef, budget } = useStatusBudget();
  const onNetwork = useOnNetwork();
  // Resolved first so the client-known runtime can scope every runtime-aware
  // query below (status/model/auto-mode), even before the session has a
  // server-side row to resolve `sessionId` against.
  const runtimeChip = useRuntimeChip(sessionId);
  const status = useSessionStatus(sessionId, sessionStatus, isStreaming, runtimeChip.runtime);
  // Which account this session spends, and how it is doing: the one source the
  // chip and its promotion rule both read.
  const account = useSessionAccount(sessionId || null);

  const { pins } = useStatusBarPins();

  // The one session snapshot, shared with the right panel's Session tab. Every
  // value the Session panel shows comes from here; the line's own item inputs
  // (below) are read separately because they are item PROPS, not diagnostics —
  // and they resolve to the same values, since both paths read the same stores
  // through the same selectors and the optimistic overrides are now shared.
  const diagnostics = useSessionDiagnostics(sessionId);
  // Usage is account-wide and shows from the moment the session opens (spec
  // `claude-account-ui` §6.8): the account's reading, unless a live turn frame
  // is newer.
  const statusUsage = useStatusUsage(sessionId, account, diagnostics.usage);
  const usage = statusUsage.usage;
  // The same clock and rule the usage item reads, so the budget pays for the
  // "· old" the item is drawing, from the same tick (04 §13).
  const nowTick = useNow();
  const now = new Date(nowTick);
  const usageStale = showsStaleMark(usage, statusUsage.observedAt, now);
  const contextUsage = diagnostics.contextUsage;
  // The session's own context reading, which a reopened session has before any
  // turn, with the time it was measured.
  const contextReading = useSessionStreamStatus(sessionId)?.contextUsage ?? null;
  const usageRevealOpen = useUsageReveal((s) => s.open);
  const setUsageRevealOpen = useUsageReveal((s) => s.setOpen);

  const { data: gitStatus } = useGitStatus(status.cwd);
  const workspace = useWorkspaceForSession(status.cwd);

  // What an extension's status item is told about this chat (spec
  // `flow-multiproject` §6.6). Memoized so the items' rules re-run only when
  // one of these facts changes, not on every tick of the line.
  const { project } = useProjectForCwd(status.cwd);
  const compactWidth = useMediaQuery(PHONE_WIDTH_QUERY);
  const extensionCtx = useMemo<StatusBarSlotContext>(
    () => ({
      sessionId,
      cwd: status.cwd,
      project,
      trackerItems: account.trackerItems,
      compact: compactWidth,
    }),
    [sessionId, status.cwd, project, account.trackerItems, compactWidth]
  );
  const extensionItems = useExtensionStatusItems(extensionCtx);
  const { data: runtimeCaps } = useRuntimeCapabilities();
  const { data: requirements } = useRuntimeRequirements();

  // Running, not available: the fold keeps a row per subagent for the whole turn,
  // terminal ones included, so "in the list" never means "in flight" (DOR-462).
  const runningSubagents = partitionSubagents(diagnostics.activeSubagents).running;
  // How many there ARE comes from the server's own count, not from the rows: a
  // background task outlives the turn that started it, and the turn's rows are
  // wiped by the history reload seconds after it closes — which is exactly when
  // the session looks finished and is not (DOR-1100). The rows still supply the
  // names, so the tooltip stays specific for as long as it can.
  const liveSubagentCount = diagnostics.runningSubagentCount ?? runningSubagents.length;

  // Per-model gating for the 'auto' permission mode, scoped by the chip runtime
  // so a pre-launch Codex session gates on Codex's models.
  const { data: models } = useModels({
    sessionId: sessionId || undefined,
    runtime: runtimeChip.runtime ?? undefined,
  });
  const modelSupportsAutoMode =
    models?.find((m) => m.value === status.model)?.supportsAutoMode ?? false;

  // The active runtime's capability profile drives the honesty gates: a runtime
  // that declares `supportsCostTracking: false` must never show a cost item —
  // and every permission decision below reads what the runtime declared rather
  // than a mode id.
  const activeCaps = useCapabilitiesForRuntime(runtimeChip.runtime);
  // `NO_DECLARED_MODES`, not a fresh `[]`: hooks and callbacks below depend on
  // this list, and a new array identity every render would rebuild them on
  // every render of the status bar — which is also exactly what the compiler
  // warns about when a logical expression feeds a dependency array.
  const declaredModes = activeCaps?.permissionModes.values ?? NO_DECLARED_MODES;
  const runtimeDefaultMode = activeCaps?.permissionModes.default;

  // Once-per-session confirmation gate for the `auto` research preview. Full
  // autonomy has none: it is a normal choice (ADR 261006-225605).
  const hasConfirmedAuto = useHasConfirmedAuto(sessionId);
  const recordAutoConfirmed = useSessionChatStore((s) => s.recordAutoConfirmed);
  const [autoConfirmOpen, setAutoConfirmOpen] = useState(false);

  // "Start every new session here?" — offered under the dial after a stop
  // change, and only where it would tell the person something they have not
  // already said (spec `trust-dial`, decision 6C).
  const makeDefault = useMakeDefaultStop({
    sessionId,
    runtime: runtimeChip.runtime,
    declaredModes,
    runtimeDefaultMode,
  });
  /**
   * Whether the permissions picker is open, which decides WHICH of the offer's
   * two homes speaks.
   *
   * Not bookkeeping: the popover can close while an offer stands (a confirm
   * dialog's focus grab closes it — verified in a browser on 2026-08-01, where
   * the offer was drawn into an unmounted tree and then reappeared, stale, the
   * next time the popover was opened). So the inline instance is offered only
   * while the popover is up, and the overlay takes over the moment it is not.
   */
  const [pickerOpen, setPickerOpen] = useState(false);

  /**
   * Write one mode. The single mode writer for every path on this surface, so
   * the set of writers stays one.
   *
   * The promise is RETURNED, not swallowed, so a caller can tell a landed write
   * from a refused one: `updateSession` answers with the updated session on
   * success and `undefined` after a failed write (rolled back and logged). Only
   * one caller needs that today — nothing should offer to make a stop the
   * default when the stop itself did not take.
   */
  const applyMode = useCallback(
    (nextMode: string) => status.updateSession({ permissionMode: nextMode }),
    [status]
  );

  const handleChangeMode = useCallback(
    (nextMode: string) => {
      if (nextMode === 'auto' && !hasConfirmedAuto) {
        setAutoConfirmOpen(true);
        return;
      }
      // Every stop, Full autonomy included, is written straight through: our
      // agents are trusted by default (ADR 261006-225605).
      //
      // The person just told DorkOS how much they want this agent to do. Noticing
      // that here is the whole of decision 6C — the alternative is a trip to
      // Settings to repeat a choice they have already made ten times.
      //
      // Only once the write LANDS, though: offering to make a stop the standing
      // default while the session itself failed to take it would be the product
      // proposing to spread a change that did not happen.
      void applyMode(nextMode).then((updated) => {
        if (updated) makeDefault.offerFor(nextMode);
      });
    },
    // The `useState` setter IS listed. It can never change — React guarantees a
    // setter's identity for the life of the component — but React Compiler's
    // `preserve-manual-memoization` check does not make that exception: omit it
    // and it reports it cannot preserve the memoization on this callback.
    [hasConfirmedAuto, applyMode, makeDefault, setAutoConfirmOpen]
  );

  const handleConfirmAuto = useCallback(() => {
    recordAutoConfirmed(sessionId);
    applyMode('auto');
    setAutoConfirmOpen(false);
  }, [recordAutoConfirmed, sessionId, applyMode, setAutoConfirmOpen]);

  // Plan, where the runtime offers a way of working at all. Which mode that is
  // comes from the profile, never from the id `plan` (spec `trust-dial`).
  const workingMode = findWorkingMode(declaredModes);
  const planActive = workingMode !== undefined && status.permissionMode === workingMode.id;
  const modeBeforePlan = useModeBeforePlan(sessionId);
  const recordModeBeforePlan = useSessionChatStore((s) => s.recordModeBeforePlan);

  const handleTogglePlan = useCallback(
    (next: boolean) => {
      if (!workingMode) return;
      if (next) {
        // Remember where the dial stood, so switching Plan off is a return
        // rather than a guess.
        recordModeBeforePlan(sessionId, status.permissionMode);
        applyMode(workingMode.id);
        return;
      }
      // A remembered mode is only worth restoring if it still exists. The
      // runtime can change under a session (a switch before the first message),
      // and `auto` can stop being available when the model changes — restoring
      // either would PATCH a mode the server now rejects, on the ONE path a
      // person takes to get out of planning. Anything unviable falls back to
      // what a fresh session on this runtime would have started at.
      const remembered = modeBeforePlan;
      const stillDeclared =
        remembered !== undefined && declaredModes.some((d) => d.id === remembered);
      const viable = stillDeclared && (remembered !== 'auto' || modelSupportsAutoMode);
      const restored = viable ? remembered : runtimeDefaultMode;
      if (restored) applyMode(restored);
    },
    [
      workingMode,
      recordModeBeforePlan,
      sessionId,
      status,
      applyMode,
      modeBeforePlan,
      declaredModes,
      modelSupportsAutoMode,
      runtimeDefaultMode,
    ]
  );
  const runtimeLabel = runtimeChip.runtime ? getRuntimeDescriptor(runtimeChip.runtime).label : '';
  // Same runtime-support gate the composer's `/compact` dispatch uses — the
  // inline compact action must never disagree with the palette.
  const compactIntent = compactComposerGate(activeCaps?.commandIntents, runtimeLabel);
  const displayContextPercent = diagnostics.contextPercent;
  const compaction = useCompactionChip({
    sessionId,
    percent: displayContextPercent,
    compactSupported: compactIntent.supported,
    isStreaming,
  });

  const [sessionOpen, setSessionOpen] = useState(false);
  // A DM draws no popover to open, so the shortcut does nothing there; it
  // would otherwise open one later, unasked, in the session view (DOR-3074).
  useSessionPopoverShortcut(() => !lineHidden && setSessionOpen((o) => !o));

  const promotionContext: StatusPromotionContext = {
    cwd: status.cwd,
    git: isGitStatusOk(gitStatus)
      ? gitPromotionState(gitStatus.branch, gitStatus.clean, gitStatus.detached)
      : null,
    contextPercent: displayContextPercent,
    connectionState: syncConnectionState,
    permissionMode: status.permissionMode,
    // The same profile the picker renders from, so the line's severity and the
    // picker's tint can never disagree about one mode.
    permissionDescriptor:
      activeCaps?.permissionModes.values.find((d) => d.id === status.permissionMode) ?? null,
    // Holds the item on the line while its picker is open, so choosing the
    // safest stop does not pull the popover out from under the person.
    permissionPickerOpen: pickerOpen,
    // From the network the chip says what every turn runs at, so it always shows.
    onNetwork,
    // `null` on a runtime with no way of working to offer, which is most of them.
    plan: workingMode ? { active: planActive } : null,
    // `runtimeCaps === undefined` is "the capability map has not arrived", not
    // "this runtime is not the default": treating it as the latter would promote
    // the item at RUNTIME_NON_DEFAULT for the frames before the query resolves,
    // outranking git, model, and cwd on a narrow bar. Every other item follows
    // the same rule — data hasn't arrived, so no slot.
    runtime:
      runtimeChip.runtime === null || runtimeCaps === undefined
        ? null
        : {
            type: runtimeChip.runtime,
            isDefault: runtimeChip.runtime === runtimeCaps.defaultRuntime,
            canSelect: runtimeChip.canSelect,
            // A started chat can continue on another ready runtime (ADR 261130-135004).
            canMove: Object.keys(runtimeCaps.capabilities).some(
              (t) => t !== runtimeChip.runtime && isRuntimeReady(requirements, t)
            ),
          },
    // `null` whenever the chip draws nothing, which is also what lets the usage
    // item show (`isUsageAbsorbed`).
    account: accountChipPromotion(account),
    usage,
    usageStale,
    subagentsInFlight: liveSubagentCount,
    extensionItems: extensionItems.promotion,
  };

  // The inline Compact action is the one thing the line gives up first: it costs a
  // labelled button, and below the widest tier the Session panel offers it as a
  // full-width button instead, so the fix is never lost — only relocated.
  //
  // Gated on `compaction.visible`, never re-derived: the hook already folds in
  // runtime support, the 85% threshold, AND `isStreaming`. A separately-derived
  // condition drifted from it once already, offering an enabled Compact button
  // mid-turn that could only ever 409 `session_locked` (DOR-112 requirement 1).
  const inlineCompact = compaction.visible && budget.density === 'full';
  const promotedCompactAction = compaction.visible && !inlineCompact;

  const nodes = buildStatusItemNodes({
    sessionId,
    agent: {
      name: agentName,
      color: agentColor,
      emoji: agentEmoji,
      nickname: agentNickname,
      path: agentPath,
    },
    status,
    onUpdateSession: status.updateSession,
    onChangeMode: handleChangeMode,
    makeDefault: pickerOpen ? makeDefault.line : null,
    onPermissionPickerOpenChange: setPickerOpen,
    modelSupportsAutoMode,
    plan: workingMode
      ? { descriptor: workingMode, active: planActive, onToggle: handleTogglePlan }
      : null,
    gitStatus,
    workspace,
    runtimeChip,
    account,
    contextPercent: displayContextPercent,
    contextUsage,
    contextReading,
    compact: inlineCompact
      ? { pending: compaction.pending, onCompact: compaction.onCompact }
      : null,
    usage,
    usageSource: statusUsage.source,
    usageObservedAt: statusUsage.observedAt,
    now,
    supportsCostTracking: activeCaps?.supportsCostTracking ?? true,
    runningSubagents,
    liveSubagentCount,
    // `lifecycle === 'idle'`, never `!isStreaming`. The sentence this gates
    // promises the agent picks up again when the children finish, and that is
    // only true of an idle session: a `blocked` one is waiting on the OPERATOR
    // and will not move whatever the children do, and an `error`/`interrupted`
    // one is not going to pick anything up at all. `isStreaming` collapses all
    // three into "not streaming" (see `renderedStatusFrom`), so the raw
    // projected lifecycle is the only input that can tell them apart.
    waitingOnSubagents: diagnostics.lifecycle === 'idle',
    connectionState: syncConnectionState,
    density: budget.density,
    extensions: { ctx: extensionCtx, items: extensionItems.visible },
  });

  const { items, overflow } = applyStatusBudget(
    selectPromotedItems({ ctx: promotionContext, pins, nodes, density: budget.density }),
    budget
  );

  return (
    // `barRef` measures this block, whose width comes from the composer around it
    // and never from the line's own content — otherwise trimming the line would
    // shrink the box that decides how much the line may hold.
    // `relative` for the offer overlay below, which floats above this strip
    // rather than taking a row in it — see `MakeDefaultStopLine`'s `placement`.
    <div ref={barRef} className={lineHidden ? 'relative' : 'relative pt-2'}>
      {/* The offer, when the dial's popover is shut. Floating, so the composer
          never gains a blank line for a remark that is usually not there. */}
      {!lineHidden && !pickerOpen && makeDefault.line && (
        <MakeDefaultStopLine {...makeDefault.line} placement="overlay" />
      )}
      {lineHidden && <DirectMessageSafetyLine compaction={compaction} />}
      {!lineHidden && (
        <StatusLine
          items={items}
          nameFirst={isPhoneDensity(budget.density)}
          trailing={
            <span className="flex items-center gap-2">
              {/* From a device on the network every turn asks before acting (DOR-3037): outside the
                budget, so a busy line never hides it. */}
              <NetworkTurnCapPill compact={budget.density !== 'full'} />
              <SessionPopover
                open={sessionOpen}
                onOpenChange={setSessionOpen}
                diagnostics={diagnostics}
                controls={{
                  // The same switch the line's chip carries, so a bar too narrow to
                  // hold the chip cannot take planning away.
                  plan: workingMode ? { active: planActive, onToggle: handleTogglePlan } : null,
                }}
                promotionContext={promotionContext}
                overflowCount={overflow}
                addOns={
                  extensionItems.visible.length > 0 ? (
                    <ExtensionStatusRows ctx={extensionCtx} items={extensionItems.visible} />
                  ) : undefined
                }
                urgentAction={
                  promotedCompactAction
                    ? {
                        label: `Compact chat · ${compaction.percent}% full`,
                        onAction: compaction.onCompact,
                        pending: compaction.pending,
                      }
                    : null
                }
              />
            </span>
          }
        />
      )}
      {/* Usage & cost reveal — pinned open by the /context intent (DOR-109). */}
      <UsageRevealPopover
        usage={usage ?? null}
        accountUsage={statusUsage.accountUsage}
        observedAt={statusUsage.observedAt}
        open={usageRevealOpen}
        onOpenChange={setUsageRevealOpen}
      />
      {/* Portal-based — render once; placement is layout-independent */}
      <AutoModeConfirmDialog
        open={autoConfirmOpen}
        onOpenChange={setAutoConfirmOpen}
        onConfirm={handleConfirmAuto}
      />
    </div>
  );
}
