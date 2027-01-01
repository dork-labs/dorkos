import { RotateCcw } from 'lucide-react';
import type { PermissionAreaId, PermissionException } from '@dorkos/shared/permissions';
import { useSetPermission } from '@/layers/entities/permissions';
import {
  Button,
  ResponsivePopover,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  ResponsivePopoverTrigger,
} from '@/layers/shared/ui';
import { isStepUpNotConfirmed } from '@/layers/shared/lib';
import { STATE_LABEL } from '../lib/permission-copy';
import { lastChangeWhy } from '../lib/permission-why';
import { reportPermissionFailure } from '../lib/report-failure';
import { RowLink } from './RowShell';

/** Props for {@link ExceptionsChip}. */
export interface ExceptionsChipProps {
  /** The area the exceptions are about. Leave out where each names the action it is. */
  area?: PermissionAreaId;
  /** The area's label, for the list heading. */
  areaLabel: string;
  /** The agents set differently for this area. */
  agents: readonly PermissionException[];
  /** What to say after an agent's state, in brackets. */
  noteFor?: (agent: PermissionException) => string | null;
  /** The link that opens the list, where a row has its own size of link. */
  Link?: typeof RowLink;
}

/** What an agent that differs on one action, not the whole area, says. */
const oneAction = (agent: PermissionException) => (agent.action ? 'one action' : null);

/** One differing agent, with its own Reset. */
function ExceptionRow({
  area,
  exception,
  note,
}: {
  area: PermissionAreaId;
  exception: PermissionException;
  note: string | null;
}) {
  const write = useSetPermission({ kind: 'agent', agentId: exception.agentId });
  const reset = () =>
    write.mutate(
      {
        kind: 'patch',
        ...(exception.action
          ? { actions: { [exception.action]: null } }
          : { areas: { [area]: null } }),
        surface: 'settings',
      },
      // A cancelled "Confirm it's you" is said, calmly, never silent (DOR-4909).
      // Any other failure is the shared toast's, so it is never said twice.
      {
        onError: (err) => {
          if (isStepUpNotConfirmed(err)) reportPermissionFailure(err);
        },
      }
    );
  const changed = lastChangeWhy(exception.lastChange);
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="min-w-0 text-sm">
        <span className="block break-words">
          {exception.agentName}: {STATE_LABEL[exception.state]}
          {note ? ` (${note})` : ''}
        </span>
        {/* Why it differs: who set it, when and where. Inline rather than a
            second "Why?" panel, because this list is already the answer to
            "why is this agent different". */}
        {changed ? <span className="text-muted-foreground block text-xs">{changed}</span> : null}
      </span>
      <Button
        variant="ghost"
        size="sm"
        onClick={reset}
        disabled={write.isPending}
        aria-label={`Reset ${exception.agentName} to the default`}
      >
        <RotateCcw className="size-(--size-icon-sm)" aria-hidden />
        Reset
      </Button>
    </li>
  );
}

/**
 * "2 agents differ": the agents set differently from the default for one
 * area, each with its state and a Reset that puts it back on the default.
 * Renders nothing when no agent differs.
 *
 * @param props - See {@link ExceptionsChipProps}.
 */
export function ExceptionsChip({
  area,
  areaLabel,
  agents,
  noteFor = oneAction,
  Link = RowLink,
}: ExceptionsChipProps) {
  if (agents.length === 0) return null;
  const label = agents.length === 1 ? '1 agent differs' : `${agents.length} agents differ`;
  return (
    <ResponsivePopover>
      <ResponsivePopoverTrigger asChild>
        <Link>{label}</Link>
      </ResponsivePopoverTrigger>
      <ResponsivePopoverContent className="w-80 space-y-2">
        <ResponsivePopoverTitle className="text-sm font-medium" headerClassName="px-0">
          Set differently for {areaLabel}
        </ResponsivePopoverTitle>
        <ul className="space-y-1">
          {agents.map((exception) => (
            <ExceptionRow
              key={exception.agentId}
              area={area ?? exception.area}
              exception={exception}
              note={noteFor(exception)}
            />
          ))}
        </ul>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  );
}
