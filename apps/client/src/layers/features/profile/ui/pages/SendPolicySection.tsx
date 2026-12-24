/**
 * Who can message this agent directly (spec `send-to-an-agent` §10.1,
 * DOR-5314): the owner always, the owner's programs, other agents and outside
 * peers. Each change replaces the whole policy at once. Drawn only on your own
 * agents: the routes refuse anyone else.
 *
 * @module features/profile/ui/pages/SendPolicySection
 */
import { useId } from 'react';
import type { AgentSendPolicy } from '@dorkos/shared/send-policy-schemas';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import {
  useAgentSendPolicy,
  useSendPolicyPrograms,
  useSetAgentSendPolicy,
} from '@/layers/entities/mesh';
import { Checkbox, Label, RadioGroup, RadioGroupItem, Switch } from '@/layers/shared/ui';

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

/** The ids with one added or taken out. */
function toggled(ids: string[], id: string, on: boolean): string[] {
  return on ? [...new Set([...ids, id])] : ids.filter((other) => other !== id);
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
  const query = useAgentSendPolicy(agentId);
  const save = useSetAgentSendPolicy(agentId);
  const policy = query.data?.policy;
  const programs = useSendPolicyPrograms(policy?.programs.mode === 'listed');
  const peersId = useId();
  if (!policy) return null;

  const change = (next: Partial<AgentSendPolicy>) => save.mutate({ ...policy, ...next });
  const otherAgents: Pickable[] = roster.flatMap((m) =>
    m.agent?.manifestId && m.agent.manifestId !== agentId
      ? [{ id: m.agent.manifestId, name: m.displayName }]
      : []
  );
  const programList: Pickable[] = (programs.data ?? []).map((p) => ({
    id: p.programId,
    name: p.name,
  }));
  const programIds = policy.programs.mode === 'listed' ? policy.programs.ids : [];
  const agentIds = policy.agents.mode === 'listed' ? policy.agents.ids : [];

  return (
    <section data-slot="profile-send-policy" className="space-y-3">
      <h3 className="text-sm font-semibold">Who can message this agent directly</h3>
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
            change({ programs: mode === 'all' ? { mode: 'all' } : { mode: 'listed', ids: [] } })
          }
          listed={programIds}
          pickable={programList}
          onToggle={(id, on) =>
            change({ programs: { mode: 'listed', ids: toggled(programIds, id, on) } })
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
            change({
              agents:
                mode === 'listed'
                  ? { mode: 'listed', ids: [] }
                  : { mode: mode === 'all' ? 'all' : 'none' },
            })
          }
          listed={agentIds}
          pickable={otherAgents}
          onToggle={(id, on) =>
            change({ agents: { mode: 'listed', ids: toggled(agentIds, id, on) } })
          }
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
            onCheckedChange={(on) => change({ outsidePeers: on })}
          />
        </div>
      </div>
    </section>
  );
}
