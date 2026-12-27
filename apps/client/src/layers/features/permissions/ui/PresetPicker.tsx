import { useMemo, useRef, useState } from 'react';
import { reportPermissionFailure } from '../lib/report-failure';
import type {
  PermissionPreset,
  PermissionSurface,
  PermissionsResponse,
} from '@dorkos/shared/permissions';
import {
  CHOOSABLE_PERMISSION_PRESETS,
  countAgentsFollowing,
  describeAffectedAgents,
} from '@dorkos/shared/permissions';
import { usePermissions, useSetPermission } from '@/layers/entities/permissions';
import {
  Button,
  CANONICAL_TRUST_STOPS,
  PermissionModeScopeNote,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from '@/layers/shared/ui';
import { PRESET_LABEL, PRESET_SUMMARY } from '../lib/permission-copy';
import { ApplyToOverridesDialog, type DifferingAgent } from './ApplyToOverridesDialog';
import { PermissionWhy } from './PermissionWhy';

/** Props for {@link PresetPicker}. */
export interface PresetPickerProps {
  /** Where the choice is made, recorded with the change. */
  surface: Extract<PermissionSurface, 'settings' | 'control-center'>;
  /**
   * The list below shows only the changes, and how to switch that. Leave out
   * where there is no list to narrow.
   */
  changesOnly?: { on: boolean; onToggle: () => void };
}

/** "Full power, 2 changes"; "Full power" with none. */
function presetHeadline(preset: PermissionPreset, changeCount: number): string {
  if (changeCount === 0) return PRESET_LABEL[preset];
  return `${PRESET_LABEL[preset]}, ${changeCount} ${changeCount === 1 ? 'change' : 'changes'}`;
}

/**
 * Every agent with a setting of its own, once each, for the apply dialog. A
 * preset replaces everything, so the question is about agents, not areas.
 */
function differingAgents(overview: PermissionsResponse): DifferingAgent[] {
  const seen = new Map<string, { agentName: string; count: number }>();
  const note = (agentId: string, agentName: string) => {
    const entry = seen.get(agentId) ?? { agentName, count: 0 };
    entry.count += 1;
    seen.set(agentId, entry);
  };
  for (const e of overview.exceptions) note(e.agentId, e.agentName);
  for (const e of overview.filesAndCommands.exceptions) note(e.agentId, e.agentName);
  return [...seen].map(([agentId, { agentName, count }]) => ({
    agentId,
    agentName,
    detail: `${count} ${count === 1 ? 'setting' : 'settings'} of its own`,
  }));
}

/**
 * The presets a person can pick, plus the stored one when it is a retired
 * choice (Balanced or Full power), so an install on one still sees it selected.
 */
function shownPresets(stored: PermissionPreset): readonly PermissionPreset[] {
  const choosable: readonly PermissionPreset[] = CHOOSABLE_PERMISSION_PRESETS;
  return choosable.includes(stored) ? choosable : [...choosable, stored];
}

/**
 * Trusted · Careful: the one choice that sets every area and the Files &
 * commands stop at once (spec `agent-permissions` D5, ADR 261006-225605).
 *
 * An install that never chose reads as Trusted, the table it resolves against.
 * Every preset is written straight through. When some agents have settings of
 * their own, it asks which of them should follow the new preset; nothing is
 * pre-checked. With changes on top of the chosen preset, "Reset to <preset>"
 * takes them away, and "Show changes" narrows the list below to them.
 *
 * @param props - See {@link PresetPickerProps}.
 */
export function PresetPicker({ surface, changesOnly }: PresetPickerProps) {
  const overview = usePermissions();
  const write = useSetPermission({ kind: 'default' });
  const [pending, setPending] = useState<PermissionPreset | null>(null);
  const selectedChoice = useRef<HTMLButtonElement>(null);
  const differing = useMemo(
    () => (overview.data ? differingAgents(overview.data) : []),
    [overview.data]
  );

  const failed = overview.isError ? (
    <p className="text-muted-foreground text-sm">Couldn’t read the permissions.</p>
  ) : null;
  if (!overview.data) {
    if (failed) return failed;
    // The choices are drawn while the permissions load, so a surface that
    // places focus on open (the Control Center) lands it here rather than on
    // whatever comes after. Nothing can be chosen until the answer arrives. The
    // shared key keeps them the same elements then, so focus stays put.
    return (
      <div className="flex flex-col gap-3" data-testid="preset-picker" aria-busy="true">
        <SegmentedControl
          key="choices"
          aria-label="Preset"
          className="w-full"
          value=""
          onValueChange={() => {}}
        >
          {CHOOSABLE_PERMISSION_PRESETS.map((preset) => (
            <SegmentedControlItem key={preset} value={preset} aria-label={PRESET_LABEL[preset]}>
              <span className="truncate">{PRESET_LABEL[preset]}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }
  const data = overview.data;
  // Never chosen resolves as Trusted, so it reads as Trusted.
  const current = data.preset ?? 'trusted';
  // What choosing a preset reaches, said before anything is chosen.
  const affected = countAgentsFollowing(data, { kind: 'preset' });
  const preview = `Changing it ${describeAffectedAgents(affected)}`;

  const send = (preset: PermissionPreset, applyToAgents?: string[]) =>
    write.mutate(
      {
        kind: 'preset',
        preset,
        surface,
        ...(applyToAgents && applyToAgents.length > 0 ? { applyToAgents } : {}),
      },
      { onError: reportPermissionFailure }
    );

  const choose = (preset: PermissionPreset) => {
    if (preset === data.preset && data.changeCount === 0) return;
    if (differing.length > 0) setPending(preset);
    else send(preset);
  };

  return (
    <div className="flex flex-col gap-3" data-testid="preset-picker">
      {failed}
      <SegmentedControl
        key="choices"
        aria-label="Preset"
        className="w-full"
        value={current}
        // On while a save runs, or the keyboard would lose its place; it dims and ignores picks.
        aria-busy={write.isPending}
        onValueChange={(next) => {
          if (next && !write.isPending) choose(next as PermissionPreset);
        }}
      >
        {shownPresets(current).map((preset) => (
          <SegmentedControlItem
            key={preset}
            ref={preset === current ? selectedChoice : undefined}
            value={preset}
            aria-label={PRESET_LABEL[preset]}
          >
            <span className="truncate">{PRESET_LABEL[preset]}</span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>

      <div className="flex flex-col gap-1 @lg:flex-row @lg:items-center @lg:justify-between">
        <div className="space-y-0.5">
          <p className="text-sm" data-testid="permissions-preset">
            <span className="font-medium">{presetHeadline(current, data.changeCount)}</span>
            <span className="text-muted-foreground"> · {PRESET_SUMMARY[current]}</span>
          </p>
          <p className="text-muted-foreground text-xs" data-testid="permissions-preset-preview">
            {preview} ·{' '}
            <PermissionWhy
              question={`Why is the preset set to ${PRESET_LABEL[current]}?`}
              sentence={`${PRESET_LABEL[current]} is the preset every agent starts from.`}
              {...(data.presetLastChange ? { lastChange: data.presetLastChange } : {})}
            />
          </p>
        </div>
        {data.changeCount > 0 ? (
          <div className="flex shrink-0 flex-wrap self-start">
            {changesOnly ? (
              <Button variant="ghost" size="sm" onClick={changesOnly.onToggle}>
                {changesOnly.on ? 'Show everything' : 'Show changes'}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              disabled={write.isPending}
              onClick={() => {
                // Resetting takes this button away, so the keyboard moves to the choice it reset to.
                selectedChoice.current?.focus();
                choose(current);
              }}
            >
              Reset to {PRESET_LABEL[current]}
            </Button>
          </div>
        ) : null}
      </div>

      {/* What a Full autonomy Files & commands stop does NOT cover (DOR-2102):
          no dialog stands in front of it, so this line is where the correction
          reaches the person. */}
      <PermissionModeScopeNote
        descriptor={CANONICAL_TRUST_STOPS.find((mode) => mode.stop === data.filesAndCommands.stop)}
      />

      <ApplyToOverridesDialog
        open={pending !== null}
        onCancel={() => setPending(null)}
        subject="Preset"
        title={pending ? `Switch everyone to ${PRESET_LABEL[pending]}?` : undefined}
        next={pending ? PRESET_LABEL[pending] : ''}
        agents={differing}
        affectedCount={affected}
        onKeep={() => {
          if (pending) send(pending);
          setPending(null);
        }}
        onUpdate={(ids) => {
          if (pending) send(pending, ids);
          setPending(null);
        }}
        pending={write.isPending}
      />
    </div>
  );
}
