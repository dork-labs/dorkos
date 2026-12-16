/**
 * The switches on top of an agent's To-dos page (ADR 261214-165920, DOR-5705): whether its to-dos
 * start on their own and how many run at once, and, set apart because it is not this agent's, the
 * stop for every agent's to-dos. Only drawn on your own agents and DorkBot: the routes refuse
 * anyone else.
 *
 * @module features/profile/ui/pages/QueueSwitches
 */
import { useId } from 'react';
import {
  WORK_QUEUE_TARGET_MAX,
  type UpdateWorkQueueRequest,
  type WorkQueue,
  type WorkQueueHold,
} from '@dorkos/shared/work-queue-schemas';
import { useSetWorkQueuesStopped, useUpdateWorkQueue } from '@/layers/entities/work-queue';
import { Input, Switch } from '@/layers/shared/ui';

/** What holds this agent's to-dos. */
const HOLD_WORDS: Record<WorkQueueHold, string> = {
  stopped: "Held: every agent's to-dos are stopped.",
  'agent-paused': 'Held: this agent is paused.',
  'agent-missing': 'Held: this agent is not registered.',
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

/** Props for {@link QueueSwitches}. */
export interface QueueSwitchesProps {
  /** The agent's Mesh id. */
  agentId: string;
  /** Its queue, as last read. */
  queue: WorkQueue;
}

/** On or off, how many at once, and the stop for every agent. */
export function QueueSwitches({ agentId, queue }: QueueSwitchesProps) {
  const update = useUpdateWorkQueue(agentId);
  const stopAll = useSetWorkQueuesStopped();
  const { enabled, target, allStopped, hold } = queue;
  const change = (body: UpdateWorkQueueRequest) => update.mutate(body);

  return (
    <div data-slot="profile-queue-switches" className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-lg border px-3 py-3">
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
        {enabled && hold && <p className="text-muted-foreground text-xs">{HOLD_WORDS[hold]}</p>}
      </div>
      {/* Not this agent's setting: set apart, and it says so. */}
      <div className="flex flex-col gap-1 rounded-lg border border-dashed px-3 py-3">
        <SwitchRow
          label="Stop every agent's to-dos"
          checked={allStopped}
          onChange={(on) => stopAll.mutate(on)}
        />
        <p className="text-muted-foreground text-xs">Every agent, not only this one.</p>
      </div>
    </div>
  );
}
