/**
 * Who can message this agent directly (spec `send-to-an-agent` §10.1,
 * DOR-5314): the owner always, the owner's programs, other agents and outside
 * peers. Drawn only on your own agents: the routes refuse anyone else.
 *
 * @module features/profile/ui/pages/SendPolicySection
 */
import { useId, type ReactNode } from 'react';
import type { AgentSendChoice, AgentSendPolicy } from '@dorkos/shared/send-policy-schemas';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import {
  useAgentSendPolicy,
  useSendPolicyPrograms,
  useSetAgentSendPolicy,
} from '@/layers/entities/mesh';
import {
  Button,
  Checkbox,
  Label,
  RadioGroup,
  RadioGroupItem,
  Skeleton,
  Switch,
} from '@/layers/shared/ui';

/** One choice in a part: its value and its words. */
interface Choice {
  value: string;
  label: string;
}

/** Something a listed choice can name: an id and a name. */
interface Pickable {
  id: string;
  name: string;
}

/** One part's choices as radio buttons, with the list under "Only these" when it is picked. */
function ChoicePart(props: {
  title: string;
  choices: Choice[];
  value: string;
  onChange: (value: string) => void;
  listed: string[];
  pickable: Pickable[];
  onToggle: (id: string, on: boolean) => void;
  emptyWords: string;
}) {
  const { title, choices, value, onChange, listed, pickable, onToggle, emptyWords } = props;
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{title}</legend>
      <RadioGroup value={value} onValueChange={onChange} aria-label={title}>
        {choices.map((choice) => (
          <div key={choice.value} className="flex items-center gap-2">
            <RadioGroupItem value={choice.value} id={`${id}-${choice.value}`} />
            <Label htmlFor={`${id}-${choice.value}`} className="text-sm font-normal">
              {choice.label}
            </Label>
          </div>
        ))}
      </RadioGroup>
      {value === 'listed' && (
        <ul className="ml-6 flex flex-col gap-2">
          {pickable.length === 0 && <li className="text-muted-foreground text-xs">{emptyWords}</li>}
          {pickable.map((item) => (
            <li key={item.id} className="flex min-h-9 items-center gap-2">
              <Checkbox
                id={`${id}-pick-${item.id}`}
                checked={listed.includes(item.id)}
                onCheckedChange={(on) => onToggle(item.id, on === true)}
              />
              <Label htmlFor={`${id}-pick-${item.id}`} className="truncate text-sm font-normal">
                {item.name}
              </Label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

/** The ids a choice lists; none when it isn't a list. */
function listedIds(choice: AgentSendChoice): string[] {
  return choice.mode === 'listed' ? choice.ids : [];
}

/** The choice as a list with one id added or taken out. */
function toggled(choice: AgentSendChoice, id: string, on: boolean) {
  const others = listedIds(choice).filter((other) => other !== id);
  return { mode: 'listed' as const, ids: on ? [...others, id] : others };
}

/** The section's heading over whatever it has to show. */
function SectionFrame({ busy, children }: { busy?: boolean; children: ReactNode }) {
  return (
    <section data-slot="profile-send-policy" className="space-y-3" aria-busy={busy}>
      <h3 className="text-sm font-semibold">Who can message this agent directly</h3>
      {children}
    </section>
  );
}

/** Props for {@link SendPolicySection}. */
export interface SendPolicySectionProps {
  /** The agent's mesh id. */
  agentId: string;
  /** The roster, for the other agents a list can name. */
  roster: TeamMember[];
}

/** Who can message this agent directly, set part by part. */
export function SendPolicySection({ agentId, roster }: SendPolicySectionProps) {
  const { policy, isError, refetch } = useAgentSendPolicy(agentId);
  const save = useSetAgentSendPolicy(agentId);
  const programs = useSendPolicyPrograms(policy?.programs.mode === 'listed');
  const peersId = useId();

  if (!policy) {
    return isError ? (
      <SectionFrame>
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-3"
        >
          <p className="text-sm">Couldn’t load who can message this agent.</p>
          <Button
            variant="secondary"
            size="sm"
            className="max-sm:h-11"
            onClick={() => void refetch()}
          >
            Try again
          </Button>
        </div>
      </SectionFrame>
    ) : (
      <SectionFrame busy>
        <Skeleton className="h-80 w-full rounded-lg" />
      </SectionFrame>
    );
  }

  // Each change is worked out from the policy it lands on, never from this render's copy.
  const change = (next: (current: AgentSendPolicy) => Partial<AgentSendPolicy>) =>
    save.mutate((current) => ({ ...current, ...next(current) }));
  const otherAgents: Pickable[] = roster.flatMap((m) =>
    m.agent?.manifestId && m.agent.manifestId !== agentId
      ? [{ id: m.agent.manifestId, name: m.displayName }]
      : []
  );
  const programList: Pickable[] = (programs.data ?? []).map((p) => ({
    id: p.programId,
    name: p.name,
  }));

  return (
    <SectionFrame>
      <div className="flex flex-col gap-4 rounded-lg border px-3 py-3">
        <p className="text-sm">You can always message it.</p>
        <ChoicePart
          title="Your programs"
          choices={[
            { value: 'all', label: 'All' },
            { value: 'listed', label: 'Only these' },
          ]}
          value={policy.programs.mode}
          onChange={(mode) =>
            change(() => ({
              programs: mode === 'all' ? { mode: 'all' } : { mode: 'listed', ids: [] },
            }))
          }
          listed={listedIds(policy.programs)}
          pickable={programList}
          onToggle={(id, on) =>
            change((current) => ({ programs: toggled(current.programs, id, on) }))
          }
          emptyWords="No programs yet."
        />
        <ChoicePart
          title="Other agents"
          choices={[
            { value: 'none', label: 'None' },
            { value: 'all', label: 'All' },
            { value: 'listed', label: 'Only these' },
          ]}
          value={policy.agents.mode}
          onChange={(mode) =>
            change(() => ({
              agents:
                mode === 'listed'
                  ? { mode: 'listed', ids: [] }
                  : { mode: mode === 'all' ? 'all' : 'none' },
            }))
          }
          listed={listedIds(policy.agents)}
          pickable={otherAgents}
          onToggle={(id, on) => change((current) => ({ agents: toggled(current.agents, id, on) }))}
          emptyWords="No other agents yet."
        />
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <label htmlFor={peersId} className="text-sm font-medium">
              Outside peers
            </label>
            <p className="text-muted-foreground text-xs">
              Agents on other systems. They run at the lowest level.
            </p>
          </div>
          <Switch
            id={peersId}
            checked={policy.outsidePeers}
            onCheckedChange={(on) => change(() => ({ outsidePeers: on }))}
          />
        </div>
      </div>
    </SectionFrame>
  );
}
