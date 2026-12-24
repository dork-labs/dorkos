import { useId, useState } from 'react';
import { AGENT_ALLOWANCE_MAX_TEAMS } from '@dorkos/shared/connector-agent-allowance-schemas';
import { isStepUpNotConfirmed, STEP_UP_NOT_ALLOWED_MESSAGE } from '@/layers/shared/lib';
import {
  Button,
  Checkbox,
  Label,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@/layers/shared/ui';
import { useAllowanceTeams } from '@/layers/entities/connectors';
import { useAllowAgentWrites } from '../../model/use-agent-allowances';

/** An agent the yes could be given to. */
export interface AllowanceCandidate {
  agentId: string;
  displayName: string;
}

/** Props for {@link AllowAgentDialog}. */
export interface AllowAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectionId: string;
  appName: string;
  /** Agents that can use this account and don't have the yes yet. */
  candidates: AllowanceCandidate[];
}

/**
 * Give one agent the yes: pick the agent, tick the teams it may change, then "Confirm it's you".
 * The teams are the ones that agent can see in the app, read through its own access. Closes once
 * confirmed. Not confirming leaves it open with a calm line: nothing changed (DOR-4909).
 */
export function AllowAgentDialog({
  open,
  onOpenChange,
  connectionId,
  appName,
  candidates,
}: AllowAgentDialogProps) {
  const allow = useAllowAgentWrites(connectionId);
  const agentLabelId = useId();
  const [agentId, setAgentId] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const teams = useAllowanceTeams(connectionId, agentId || undefined);
  const agentName = candidates.find((agent) => agent.agentId === agentId)?.displayName;
  const notConfirmed = allow.isError && isStepUpNotConfirmed(allow.error);
  const gone = allow.isError && (allow.error as { code?: unknown } | null)?.code === 'not_found';
  const failed = allow.isError && !notConfirmed && !gone;

  const close = (next: boolean) => {
    if (!next) {
      setAgentId('');
      setPicked([]);
      allow.reset();
    }
    onOpenChange(next);
  };

  const toggle = (teamId: string, on: boolean) =>
    setPicked((now) => (on ? [...now, teamId] : now.filter((id) => id !== teamId)));

  return (
    <ResponsiveDialog open={open} onOpenChange={close}>
      <ResponsiveDialogContent className="sm:max-w-md" data-testid="allow-agent-dialog">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Let an agent change {appName} issues?</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            It changes issues and comments in the teams you pick, without asking.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-4 pb-4">
          <div className="space-y-1.5">
            <Label id={agentLabelId}>Agent</Label>
            <Select
              value={agentId}
              onValueChange={(next) => {
                setAgentId(next);
                setPicked([]);
                allow.reset();
              }}
            >
              <SelectTrigger aria-labelledby={agentLabelId} className="w-full max-md:min-h-11">
                <SelectValue placeholder="Pick an agent" />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((agent) => (
                  <SelectItem key={agent.agentId} value={agent.agentId}>
                    {agent.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {agentId && (
            <TeamChoices
              appName={appName}
              agentName={agentName ?? 'This agent'}
              teams={teams}
              picked={picked}
              onToggle={toggle}
            />
          )}
          <p className="text-muted-foreground text-xs">
            It uses the access the agent already has. Deletes and everything else still ask.
          </p>
          {notConfirmed && (
            <p role="status" className="text-status-warning-fg text-sm font-medium">
              {STEP_UP_NOT_ALLOWED_MESSAGE}
            </p>
          )}
          {gone && (
            <p role="alert" className="text-destructive text-sm">
              That agent or app isn’t here anymore.
            </p>
          )}
          {failed && (
            <p role="alert" className="text-destructive text-sm">
              Couldn’t change this. Try again.
            </p>
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="secondary" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button
            disabled={
              !agentId ||
              picked.length === 0 ||
              picked.length > AGENT_ALLOWANCE_MAX_TEAMS ||
              allow.isPending
            }
            onClick={() =>
              allow.mutate(
                { agentId, request: { scope: 'linear-issues', teams: picked } },
                { onSuccess: () => close(false) }
              )
            }
          >
            Allow
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The teams the picked agent can see, as checkboxes; or why there are none to pick. */
function TeamChoices({
  appName,
  agentName,
  teams,
  picked,
  onToggle,
}: {
  appName: string;
  agentName: string;
  teams: ReturnType<typeof useAllowanceTeams>;
  picked: string[];
  onToggle: (teamId: string, on: boolean) => void;
}) {
  const idPrefix = useId();
  if (teams.isPending) return <Skeleton className="h-20 rounded-lg" aria-label="Loading teams" />;
  if (teams.isError) {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-x-2 text-sm">
        Couldn’t load the teams.
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0 max-md:min-h-11"
          onClick={() => void teams.refetch()}
        >
          Retry
        </Button>
      </p>
    );
  }
  if (!teams.data.available || teams.data.teams.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {agentName} can’t see any {appName} teams. Give it Read access first.
      </p>
    );
  }
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">Teams</legend>
      <ul className="max-h-56 space-y-0.5 overflow-y-auto rounded-lg border p-1">
        {teams.data.teams.map((team) => {
          const id = `${idPrefix}-${team.id}`;
          return (
            <li key={team.id} className="flex min-h-11 items-center gap-2.5 rounded-md px-2">
              <Checkbox
                id={id}
                checked={picked.includes(team.id)}
                onCheckedChange={(next) => onToggle(team.id, next === true)}
              />
              <label htmlFor={id} className="flex min-w-0 flex-1 items-baseline gap-2 text-sm">
                <span className="truncate">{team.name}</span>
                {team.key && <span className="text-muted-foreground text-xs">{team.key}</span>}
              </label>
            </li>
          );
        })}
      </ul>
      <p className="text-muted-foreground text-xs">Other teams still ask.</p>
    </fieldset>
  );
}
