/**
 * Work queue — the agent's settings for its to-dos (DOR-3462, ADR 261214-165920):
 * on or off, how many run at once, and the stop for every agent. The queue holds
 * no work of its own; a person gives an agent work as a to-do (DOR-5704). Only
 * drawn on your own agents and DorkBot: the routes refuse anyone else.
 *
 * @module features/profile/ui/pages/WorkQueuePage
 */
import { useId } from 'react';
import {
  WORK_QUEUE_TARGET_MAX,
  type UpdateWorkQueueRequest,
  type WorkQueueHold,
} from '@dorkos/shared/work-queue-schemas';
import {
  useSetWorkQueuesStopped,
  useUpdateWorkQueue,
  useWorkQueue,
} from '@/layers/entities/work-queue';
import { Input, Switch } from '@/layers/shared/ui';
import type { ProfilePageContentProps } from './types';

/** What holds this agent's to-dos. */
const HOLD_WORDS: Record<WorkQueueHold, string> = {
  stopped: "Waiting: every agent's to-dos are stopped.",
  'agent-paused': 'Waiting: this agent is paused.',
  'agent-missing': 'Waiting: this agent is not registered.',
};

/** A labelled whole-number setting, saved when focus leaves it. */
function NumberRow(props: {
  label: string;
  value: number;
  max: number;
  onSave: (next: number) => void;
}) {
  const { label, value, max, onSave } = props;
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        className="w-20"
        min={1}
        max={max}
        key={value}
        defaultValue={value}
        onBlur={(event) => {
          const next = Number(event.target.value);
          if (Number.isInteger(next) && next >= 1 && next <= max && next !== value) onSave(next);
        }}
      />
    </div>
  );
}

/** A labelled switch. */
function SwitchRow(props: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { label, checked, onChange } = props;
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** This agent's work queue. */
export function WorkQueuePage({ member }: ProfilePageContentProps) {
  const agentId = member.agent?.manifestId;
  return agentId ? <WorkQueueBody agentId={agentId} /> : null;
}

function WorkQueueBody({ agentId }: { agentId: string }) {
  const queue = useWorkQueue(agentId);
  const update = useUpdateWorkQueue(agentId);
  const stopAll = useSetWorkQueuesStopped();

  if (!queue.data) return null;
  const { enabled, target, allStopped, hold } = queue.data;
  const change = (body: UpdateWorkQueueRequest) => update.mutate(body);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto"
      data-slot="profile-work-queue"
    >
      <div className="flex flex-col gap-3">
        <SwitchRow
          label="Start to-dos on their own"
          checked={enabled}
          onChange={(on) => change({ enabled: on })}
        />
        <NumberRow
          label="To-dos at once"
          value={target}
          max={WORK_QUEUE_TARGET_MAX}
          onSave={(next) => change({ target: next })}
        />
        <SwitchRow
          label="Stop every agent's to-dos"
          checked={allStopped}
          onChange={(on) => stopAll.mutate(on)}
        />
        {enabled && hold && <p className="text-muted-foreground text-xs">{HOLD_WORDS[hold]}</p>}
      </div>
      <p className="text-muted-foreground text-sm">Give this agent work as a to-do.</p>
    </div>
  );
}
