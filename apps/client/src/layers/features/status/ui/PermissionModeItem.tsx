import { useEffect, useRef } from 'react';
import { Sparkles } from 'lucide-react';
import type { PermissionModeDescriptor } from '@dorkos/shared/agent-runtime';
import { useCapabilitiesForRuntime } from '@/layers/entities/runtime';
import { useOnNetwork } from '@/layers/entities/config';
import { useAppStore } from '@/layers/shared/model';
import {
  cn,
  isNoLooserThan,
  levelOfMode,
  permissionModeLabel,
  resolveTrustStops,
} from '@/layers/shared/lib';
import { compactStatusValue } from '../lib/status-labels';
import { STATUS_ITEM_TRIGGER_CLASS } from '../lib/status-item-classes';
import { useSessionPermissionPicker } from '../model/permission-picker-store';
import { MakeDefaultStopLine, type MakeDefaultStopLineProps } from './MakeDefaultStopLine';
import {
  ResponsivePopover,
  ResponsivePopoverTrigger,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  PermissionModeScopeNote,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TrustDial,
  TrustModeIcon,
  trustToneAccent,
} from '@/layers/shared/ui';

/**
 * Whether one mode runs looser than another, by the rule the server holds a
 * Network turn to (`modeRaises`, DOR-3037): it asks less or reaches further, or
 * it is Auto where the other is not and still asks.
 */
function looserThan(
  declared: Parameters<typeof levelOfMode>[0],
  mode: string,
  than: string
): boolean {
  const level = levelOfMode(declared, mode);
  const bound = levelOfMode(declared, than);
  if (!level || !bound) return false;
  if (!isNoLooserThan(bound, level)) return true;
  return level.auto === true && bound.auto !== true && bound.asks !== 'never';
}

/** Copy shown in the tooltip when a refinement is hidden because the model can't run it. */
const AUTO_UNSUPPORTED_TOOLTIP = 'Auto mode needs Opus 4.6+ or Sonnet 4.6';

interface PermissionModeItemProps {
  /**
   * The session's current mode id — any id the runtime declares (DOR-811),
   * wider than the shared `PermissionMode` enum's known names. Matches
   * `TrustDial.mode`, which this component renders it through unchanged.
   */
  mode: string;
  /** Matches `TrustDial.onChangeMode` — see {@link mode} (DOR-820). */
  onChangeMode: (mode: string) => void;
  /** When true, the selector is disabled and shows a tooltip explaining why. */
  disabled?: boolean;
  /**
   * Nothing is known yet about this session's power — draw a placeholder, not a
   * mode.
   *
   * `mode` is a non-optional string, so the frames before any answer arrives
   * still carry SOMETHING, and what they carry is shaped exactly like a real
   * answer (`resolvePermissionMode`'s `'default'`). Painting it is the DOR-2103
   * defect in compressed form: the dial reads "Default", then flips to the
   * operator's real stop a few frames later — which is the same wrong sentence
   * the ticket was filed about, just shorter. So this draws a non-committal
   * placeholder instead, and the picker cannot be opened onto a mode nobody has
   * resolved.
   */
  pending?: boolean;
  /**
   * Runtime whose capability profile drives the dial. The render site owns
   * resolution (the session row's server-authoritative runtime once started, the
   * pending pre-launch selection before that — see `useRuntimeChip`). Nullish
   * falls back to the server-default runtime. Deliberately NOT resolved here
   * from a session id: the runtime-type endpoint infers-on-miss and a
   * forever-cached pre-launch fetch could pin the wrong runtime's modes for the
   * session's lifetime.
   */
  runtime?: string | null;
  /**
   * Whether the active model supports the `'auto'` permission mode. When false,
   * `'auto'` is filtered out and an explanatory line takes its place inside the
   * middle stop. `undefined` is treated as unsupported (conservative default
   * while models load).
   */
  modelSupportsAutoMode?: boolean;
  /**
   * True while a way of working (Plan) holds the session. The dial still shows
   * what is happening, but its stops cannot move until Plan is switched off.
   */
  planActive?: boolean;
  /**
   * Say it in as few pixels as possible — set below the status line's widest
   * tier. Mode labels come from the runtime's own descriptors, so their length is
   * not DorkOS's to promise; this bounds them.
   */
  compact?: boolean;
  /**
   * The offer to make the stop just chosen the default for every new session
   * (spec `trust-dial`, decision 6C), or `null` on a surface that has no config
   * to write.
   *
   * Passed in whole rather than derived here: whether an offer is warranted
   * depends on what the effective default already is, and on an answer this
   * session gave earlier — neither of which a picker should be reading.
   */
  makeDefault?: MakeDefaultStopLineProps | null;
  /**
   * Told whenever the picker opens or closes.
   *
   * The caller needs it because the offer above has TWO homes and only one may
   * speak at a time: inside this popover while it is open, and floating over the
   * status strip once it is not. Entering Full autonomy used to open a modal
   * dialog whose focus grab closed this popover (observed in a browser,
   * 2026-08-01); that dialog is retired (DOR-2739), but anything that closes the
   * popover before the offer arrives would still draw it into an unmounted tree.
   */
  onOpenChange?: (open: boolean) => void;
}

/**
 * How much this agent may do without asking — the word in the status line, and
 * the Trust Dial behind it.
 *
 * The line's job is the temperature: the current mode's stop icon, the runtime's
 * own word for it, green when the session is at full power (spec `trust-dial`,
 * decision 3A — the app-wide banner that used to shout the same fact is gone, so
 * this is the signal). The other stops keep the line's own colour and say what
 * they are with the stop icon's padlock; red is not spent here at all, so it
 * still means something where the product does spend it. Everything about
 * *changing* it is in {@link TrustDial}, one popover away.
 *
 * While a way of working (Plan) holds the session, this item has no trust stop
 * to report — see the caller (`status-item-nodes.tsx`), which omits it from the
 * line entirely rather than have it repeat the composer's dedicated Plan switch
 * (DOR-1236, spec `trust-dial` decision 1). This component stays simple: it
 * shows whatever mode it is given, in the runtime's own words.
 *
 * When `caps.permissionModes.supported === false`, the whole item is hidden.
 */
export function PermissionModeItem({
  mode,
  onChangeMode,
  disabled,
  pending,
  runtime,
  modelSupportsAutoMode,
  planActive,
  compact,
  makeDefault,
  onOpenChange,
}: PermissionModeItemProps) {
  // Static per-runtime lookup — nullish runtime (no session context, or the
  // display runtime is still resolving) falls back to the server default.
  const caps = useCapabilitiesForRuntime(runtime);
  // The ask stop's quiet unlock affordance points here: the Control Center is
  // where a person opens up power for new sessions (spec `full-power-defaults`
  // §6). Read unconditionally, before the early returns below.
  const setControlCenterOpen = useAppStore((s) => s.setControlCenterOpen);
  // From the network a turn runs at the runtime's default at most (DOR-3037).
  const onNetwork = useOnNetwork();

  // The picker's panel state lives in a store so a surface that is not the
  // status line can ask for it — see `permission-picker-store`. Read here, above
  // the early returns, because hooks cannot be conditional.
  const open = useSessionPermissionPicker((s) => s.open);
  const setOpen = useSessionPermissionPicker((s) => s.setOpen);
  const setAvailable = useSessionPermissionPicker((s) => s.setAvailable);
  // Whether this render puts an interactive picker on screen. The two shapes
  // below that do not — a runtime with no modes, and a session with no first
  // turn — publish `false`, because a caller offering a way in must be told the
  // truth about whether there is one.
  // `disabled` first for the same reason the branches below run in that order:
  // a control nobody can use is not one that is loading.
  const interactive =
    !(caps && !caps.permissionModes.supported) && disabled !== true && pending !== true;
  useEffect(() => {
    setAvailable(interactive);
    return () => setAvailable(false);
  }, [interactive, setAvailable]);

  // The line drops this item when the chat reaches the safe stop, sometimes
  // with the picker still open. Close it on the way out: otherwise the caller's
  // `pickerOpen` and the store's `open` stay true, and the "make it the default"
  // offer that follows has nowhere to appear. A ref, so a caller passing a new
  // callback each render cannot turn this into a close on every render. In dev,
  // StrictMode's test unmount runs this once on mount too; `open` starts false,
  // so that closes nothing.
  const onOpenChangeRef = useRef(onOpenChange);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);
  useEffect(
    () => () => {
      setOpen(false);
      onOpenChangeRef.current?.(false);
    },
    [setOpen]
  );

  // Hide the item entirely when the runtime does not support permission modes at
  // all (some runtimes have no notion of one).
  if (caps && !caps.permissionModes.supported) {
    return null;
  }

  const allDescriptors: PermissionModeDescriptor[] = caps?.permissionModes.values ?? [];
  // Gate 'auto' on the active model: when the model can't run it, the dial never
  // sees it, so it can offer neither the refinement nor a stop built on it.
  const autoFiltered = !modelSupportsAutoMode && allDescriptors.some((d) => d.id === 'auto');
  const descriptors = autoFiltered ? allDescriptors.filter((d) => d.id !== 'auto') : allDescriptors;
  const chosenDescriptor = descriptors.find((d) => d.id === mode);
  // From the network the line shows the level a turn sent from here really runs at:
  // the runtime's default, when the chat's own mode is looser (DOR-3037). The
  // dial below still shows, and changes, the chat's own mode.
  const networkDescriptor = onNetwork
    ? allDescriptors.find((d) => d.id === caps?.permissionModes.default)
    : undefined;
  const networkCapped =
    networkDescriptor !== undefined &&
    chosenDescriptor !== undefined &&
    caps !== undefined &&
    looserThan(caps.permissionModes, chosenDescriptor.id, networkDescriptor.id);
  const currentDescriptor = networkCapped ? networkDescriptor : chosenDescriptor;
  // No descriptor (capabilities still loading, or a mode the runtime does not
  // enumerate) falls back to the shared names, so the line and the session row
  // never call the same mode two different things.
  const fullLabel = networkCapped
    ? `${networkDescriptor.label} (network)`
    : (currentDescriptor?.label ?? permissionModeLabel(mode));
  // At phone width the network pill beside it is an icon already, so the chip
  // drops its "(network)" and keeps a word that fits.
  const currentLabel = compact
    ? compactStatusValue(networkCapped ? networkDescriptor.label : fullLabel)
    : fullLabel;
  // Green when the session is at full power, and nothing otherwise: the word
  // keeps the line's own colour at every other stop, and the padlock on the
  // stop icon is what marks the limited ones. Divergence is deliberately silent
  // here — see `trustToneAccent`.
  const toneAccent = trustToneAccent(currentDescriptor);
  // The hidden refinement is only worth mentioning where it would have been —
  // beside the stop that holds it.
  // `mode === 'auto'` matters as much as the stop: a session ALREADY in auto on a
  // model that cannot run it has no selected stop at all, and that is exactly the
  // person who needs the reason — the dial says the mode is not one of the stops,
  // and this says why it went away.
  const selectedStop = resolveTrustStops(descriptors).find((s) => s.mode.id === mode)?.stop;
  const showAutoHint = autoFiltered && (selectedStop === 'act' || mode === 'auto');

  const trigger = (
    <button
      disabled={disabled}
      // Named so a notice elsewhere in the panel can open this picker rather
      // than growing a second way to write the mode — the route
      // `ReadOnlyModeNotice` takes, and the one the model picker's own
      // `model-config-trigger` already established (`ChatPanel`).
      data-testid="permission-mode-trigger"
      // The full label stays the accessible name: a bounded value is a smaller
      // drawing of the same state, never a different answer to "what mode is on?".
      aria-label={`Permissions: ${fullLabel}`}
      className={cn(
        STATUS_ITEM_TRIGGER_CLASS,
        'items-center gap-1 disabled:cursor-not-allowed disabled:opacity-40',
        toneAccent
      )}
    >
      <TrustModeIcon descriptor={currentDescriptor} className="size-(--size-icon-xs) shrink-0" />
      <span className="truncate">{currentLabel}</span>
    </button>
  );

  // BEFORE `pending`, deliberately: a disabled control has nothing to be
  // loading, and this is the state a session-less embed sits in permanently
  // (DOR-2103 re-review). "Send a message first" is the honest sentence there;
  // a spinner for a request nobody made is not.
  if (disabled) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">{trigger}</span>
        </TooltipTrigger>
        <TooltipContent side="top">Send a message first</TooltipContent>
      </Tooltip>
    );
  }

  // Nothing resolved yet: keep the slot, say nothing. A placeholder rather than
  // `null` because the item disappearing and reappearing would shuffle the
  // status line's budgeted layout under the person's cursor, and because the
  // honest report here is "we are still asking", not "this session has no
  // permissions". `aria-busy` is what says that to a screen reader; the label
  // deliberately names no mode.
  if (pending) {
    return (
      <span
        data-testid="permission-mode-pending"
        aria-busy="true"
        aria-label="Permissions: still loading"
        className={cn(STATUS_ITEM_TRIGGER_CLASS, 'items-center gap-1 opacity-40')}
      >
        <span className="bg-muted-foreground/30 size-(--size-icon-xs) shrink-0 animate-pulse rounded-full" />
        <span className="bg-muted-foreground/30 h-2 w-10 animate-pulse rounded" />
      </span>
    );
  }

  return (
    <ResponsivePopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <ResponsivePopoverTrigger asChild>{trigger}</ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        side="top"
        align="start"
        className="w-80 p-3"
        aria-label="Permissions"
      >
        <ResponsivePopoverTitle>Permissions</ResponsivePopoverTitle>
        <TrustDial
          mode={mode}
          descriptors={descriptors}
          onChangeMode={onChangeMode}
          planActive={planActive}
          onUnlock={() => setControlCenterOpen(true)}
        />
        {/* Directly under the dial, in a row that is always there: the offer
            arrives while a person is still pointing at the control, so it must
            not move what they are pointing at. The caller withholds this one
            while the popover is shut — see `onOpenChange`. */}
        {makeDefault && <MakeDefaultStopLine {...makeDefault} />}
        {showAutoHint && (
          <Tooltip>
            <TooltipTrigger asChild>
              <p
                data-testid="auto-unsupported-hint"
                className="text-muted-foreground text-3xs mt-2 flex items-center gap-1.5 px-1"
              >
                <Sparkles className="size-(--size-icon-xs) shrink-0" />
                Auto unavailable on this model
              </p>
            </TooltipTrigger>
            <TooltipContent side="top">{AUTO_UNSUPPORTED_TOOLTIP}</TooltipContent>
          </Tooltip>
        )}
        {/* Sits under the dial, so it reads as a note about the choice just made
            rather than as part of any one stop. */}
        <PermissionModeScopeNote mode={mode} descriptor={chosenDescriptor} className="mt-2 px-1" />
      </ResponsivePopoverContent>
    </ResponsivePopover>
  );
}
