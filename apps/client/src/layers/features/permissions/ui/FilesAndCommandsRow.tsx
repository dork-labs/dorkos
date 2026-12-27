import { useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import {
  describeAffectedAgents,
  type AgentPermissionsResponse,
  type PermissionPreset,
  type PermissionsResponse,
} from '@dorkos/shared/permissions';
import { useAffectedAgentCount, useSetPermission } from '@/layers/entities/permissions';
import {
  Button,
  CANONICAL_TRUST_STOPS,
  PermissionModeScopeNote,
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  ResponsivePopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  TOUCH_TARGET_MIN_H,
  TrustModeIcon,
  stopLabel,
} from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import type { RowDisclosure } from '../model/use-open-rows';
import {
  FILES_DESCRIPTION,
  FILES_LABEL,
  PRESET_LABEL,
  filesSourceText,
} from '../lib/permission-copy';
import { filesWhy, lastChangeWhy } from '../lib/permission-why';
import { PermissionWhy } from './PermissionWhy';
import { RowLink, RowShell } from './RowShell';
import { reportPermissionFailure } from '../lib/report-failure';

/** The stop as a word, for a closed row. */
function stopWord(stop: PermissionStop | null): string {
  return stop ? stopLabel(stop) : 'Not set';
}

/** The three stops, sized the way the state switch is. */
function StopControl({
  value,
  disabled,
  onPick,
  onPickShown,
}: {
  value: PermissionStop | null;
  disabled: boolean;
  onPick: (stop: PermissionStop) => void;
  /** Picking the stop already shown, which fires no change. */
  onPickShown?: () => void;
}) {
  return (
    <SegmentedControl
      aria-label={FILES_LABEL}
      className="w-full @sm:w-auto"
      value={value ?? ''}
      // On while a save runs, or the keyboard would lose its place; it dims and ignores picks.
      aria-busy={disabled}
      onValueChange={(next) => {
        if (next && next !== value && !disabled) onPick(next as PermissionStop);
      }}
    >
      {CANONICAL_TRUST_STOPS.map((mode) => (
        <SegmentedControlItem
          key={mode.id}
          value={mode.id}
          aria-label={mode.label}
          className={cn(TOUCH_TARGET_MIN_H, 'md:@sm:min-h-0')}
          onClick={() => {
            if (mode.id === value && !disabled) onPickShown?.();
          }}
        >
          <TrustModeIcon descriptor={mode} className="size-(--size-icon-xs) shrink-0" />
          <span className="truncate">{mode.label}</span>
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/** Props for {@link AgentFilesAndCommandsRow}. */
export interface AgentFilesAndCommandsRowProps extends RowDisclosure {
  /** The agent. */
  agentId: string;
  /** Its name, for the "why?" question. */
  agentName: string;
  /** Its resolved Files & commands stop, and what it would inherit. */
  files: AgentPermissionsResponse['filesAndCommands'];
}

/**
 * One agent's Files & commands row: where its sessions stop for you when they
 * edit files and run commands (spec `agent-permissions` D16). Its own stop beats
 * the runtime's and the one everyone has, for every session, scheduled run and
 * room turn it takes. Reset puts it back on the inherited stop. Every stop,
 * Full autonomy included, is written straight through.
 *
 * @param props - See {@link AgentFilesAndCommandsRowProps}.
 */
export function AgentFilesAndCommandsRow({
  agentId,
  agentName,
  files,
  open,
  onOpenChange,
}: AgentFilesAndCommandsRowProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const write = useSetPermission({ kind: 'agent', agentId });
  const own = files.source === 'agent';
  const inherited = files.inherited.stop;
  const shown: PermissionStop | null = files.stop;

  const save = (next: PermissionStop | null) =>
    write.mutate(
      { kind: 'patch', filesAndCommands: next, surface: 'agent-page' },
      { onError: reportPermissionFailure }
    );

  // The same words the area rows use; the source is added only when it is not
  // simply the setting everyone has.
  const from = files.inherited.source === 'runtime' ? ` · ${filesSourceText('runtime')}` : '';
  const everyone = inherited
    ? `Everyone: ${stopLabel(inherited)}${from}`
    : filesSourceText(files.inherited.source);

  return (
    <RowShell
      testId="permission-row-files"
      label={FILES_LABEL}
      description="Editing files and running commands in this agent’s chats"
      choice={stopWord(shown)}
      changed={own}
      triggerRef={trigger}
      open={open}
      onOpenChange={onOpenChange}
      control={
        <StopControl
          value={shown}
          disabled={write.isPending}
          onPick={save}
          // While the stop is inherited, picking it pins it as this agent's own (DOR-5746).
          onPickShown={() => {
            if (!own) save(shown);
          }}
        />
      }
      notes={
        own ? (
          <>
            <span>{everyone}</span>
            <RowLink
              aria-label={`Reset: ${FILES_LABEL}`}
              disabled={write.isPending}
              onClick={() => {
                // The link goes once the setting does, so focus moves to the row first.
                trigger.current?.focus();
                save(null);
              }}
            >
              Reset
            </RowLink>
          </>
        ) : null
      }
    >
      <p className="text-muted-foreground text-xs">
        {own ? null : (
          <span>
            {inherited ? `Same as everyone (${stopLabel(inherited)})${from}` : everyone} ·{' '}
          </span>
        )}
        <PermissionWhy
          question={`Why is Files & commands ${shown ? `set to ${stopLabel(shown)}` : 'not set'} for ${agentName}?`}
          sentence={filesWhy(shown, files.source)}
          {...(files.lastChange ? { lastChange: files.lastChange } : {})}
        />
      </p>
      <PermissionModeScopeNote
        descriptor={CANONICAL_TRUST_STOPS.find((mode) => mode.stop === shown)}
        className="pt-1"
      />
    </RowShell>
  );
}

/** Props for {@link DefaultFilesAndCommandsRow}. */
export interface DefaultFilesAndCommandsRowProps extends RowDisclosure {
  /** The default layer's Files & commands row, from `GET /api/permissions`. */
  files: PermissionsResponse['filesAndCommands'];
  /** The chosen preset, for where the stop came from. */
  preset: PermissionPreset | null;
  /**
   * Change the stop everyone has. The caller owns the write: it is the
   * `runtimes.defaultTrustStop` setting, and Settings has one write path
   * for it.
   */
  onChange: (stop: PermissionStop) => void;
  /** Disable the control while a write is in flight. */
  disabled?: boolean;
  /** Runtime ids to names, for the per-runtime note. */
  runtimeLabel?: (runtime: string) => string;
}

/**
 * The Files & commands row at the default layer: the stop every agent's new
 * sessions start at, the runtimes and agents set apart from it (each agent with
 * a Reset), and, opened, where it came from.
 *
 * @param props - See {@link DefaultFilesAndCommandsRowProps}.
 */
export function DefaultFilesAndCommandsRow({
  files,
  preset,
  onChange,
  disabled = false,
  runtimeLabel = (runtime) => runtime,
  open,
  onOpenChange,
}: DefaultFilesAndCommandsRowProps) {
  const affected = useAffectedAgentCount({ kind: 'files' });
  const source =
    files.stop === null
      ? filesSourceText('runtime-own')
      : files.stop === files.presetStop
        ? `From ${PRESET_LABEL[preset ?? 'trusted']}`
        : 'Changed from your preset';
  const apart = files.runtimes.filter((entry) => entry.stop !== files.stop);

  return (
    <RowShell
      testId="permission-row-files"
      label={FILES_LABEL}
      description={FILES_DESCRIPTION}
      choice={stopWord(files.stop)}
      open={open}
      onOpenChange={onOpenChange}
      control={<StopControl value={files.stop} disabled={disabled} onPick={onChange} />}
      notes={
        <>
          {!open && apart.length > 0 ? (
            <span>
              Except{' '}
              {apart
                .map((entry) => `${runtimeLabel(entry.runtime)}: ${stopLabel(entry.stop)}`)
                .join(', ')}
            </span>
          ) : null}
          <FilesExceptionsChip agents={files.exceptions} />
        </>
      }
    >
      <p className="text-muted-foreground text-xs">
        <span>
          {[source, affected !== undefined ? describeAffectedAgents(affected) : '']
            .filter(Boolean)
            .join(' · ')}
        </span>{' '}
        ·{' '}
        <PermissionWhy
          question={`Why is Files & commands ${files.stop ? `set to ${stopLabel(files.stop)}` : 'not set'}?`}
          sentence={filesWhy(files.stop, files.stop === null ? 'runtime-own' : 'default')}
          {...(files.lastChange ? { lastChange: files.lastChange } : {})}
        />
      </p>
      {files.runtimes.map((entry) => (
        <p key={entry.runtime} className="text-muted-foreground pt-1 text-xs">
          {runtimeLabel(entry.runtime)} starts at {stopLabel(entry.stop)} (Settings → Runtimes)
        </p>
      ))}
      <PermissionModeScopeNote
        descriptor={CANONICAL_TRUST_STOPS.find((mode) => mode.stop === files.stop)}
        className="pt-1"
      />
    </RowShell>
  );
}

/** One agent with its own Files & commands stop, with a Reset. */
function FilesExceptionRow({
  agent,
}: {
  agent: PermissionsResponse['filesAndCommands']['exceptions'][number];
}) {
  const write = useSetPermission({ kind: 'agent', agentId: agent.agentId });
  const changed = lastChangeWhy(agent.lastChange);
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="min-w-0 text-sm">
        <span className="block break-words">
          {agent.agentName}: {stopLabel(agent.stop)}
        </span>
        {/* Why it differs: who set it, when and where. */}
        {changed ? <span className="text-muted-foreground block text-xs">{changed}</span> : null}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={write.isPending}
        aria-label={`Reset ${agent.agentName} to the default`}
        onClick={() =>
          write.mutate(
            { kind: 'patch', filesAndCommands: null, surface: 'settings' },
            { onError: reportPermissionFailure }
          )
        }
      >
        <RotateCcw className="size-(--size-icon-sm)" aria-hidden />
        Reset
      </Button>
    </li>
  );
}

/** "2 agents differ" for Files & commands. Renders nothing when none do. */
function FilesExceptionsChip({
  agents,
}: {
  agents: PermissionsResponse['filesAndCommands']['exceptions'];
}) {
  if (agents.length === 0) return null;
  return (
    <ResponsivePopover>
      <ResponsivePopoverTrigger asChild>
        <RowLink>
          {agents.length === 1 ? '1 agent differs' : `${agents.length} agents differ`}
        </RowLink>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent className="w-80 space-y-2">
        <ResponsivePopoverTitle className="text-sm font-medium">
          Set differently for Files &amp; commands
        </ResponsivePopoverTitle>
        <ul className="space-y-1">
          {agents.map((agent) => (
            <FilesExceptionRow key={agent.agentId} agent={agent} />
          ))}
        </ul>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  );
}
