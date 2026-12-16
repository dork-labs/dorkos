/**
 * A person's switches at this computer that the capability mount serves on `/api/system`
 * (DOR-4978), behind the `this-computer` bar:
 *
 * | Capability                            | Route                                               |
 * | ------------------------------------- | --------------------------------------------------- |
 * | `system.load_gate_waiting`            | `GET /api/system/load-gate/waiting`                 |
 * | `system.let_load_gate_job_through`    | `POST /api/system/load-gate/jobs/{jobId}/let-through` |
 * | `system.mark_load_gate_job_urgent`    | `POST /api/system/load-gate/jobs/{jobId}/urgent`    |
 * | `system.move_load_gate_job_to_front`  | `POST /api/system/load-gate/jobs/{jobId}/front`     |
 * | `system.continue_without_shell_check` | `POST /api/system/shell-check/continue`             |
 *
 * **A person at this computer, reads included** (`http.callerBar: 'this-computer'`,
 * `lib/http/this-computer-bar.ts`). The waiting line names which agents and chats are waiting,
 * which no agent learns about another (`load-gate/load-gate.ts`), and going on without the shell
 * check is a phone's notice, never its switch. The mount runs the person bar with each door's copy,
 * then requires the request be classed `this-computer`, before the input is read, on the REST path
 * and on `/invoke` alike. Below the mount a call has no pass and is refused `person_only`. There is
 * no MCP tool for any of it.
 *
 * **The residual, as named on the person bar.** With no owner set up there is no session to prove
 * a person, so a program on this computer that leaves out the agent headers passes, an agent's own
 * shell included (DOR-505). Signing up an owner closes it; the real boundary is DOR-3053.
 *
 * **Who did it is recorded here.** Any program running as this user can write a mark in the load
 * gate's shared folder by hand, so the gate's own log line never says a person did it. These doors
 * write the audit row, built only from the constants below and the agent name this server holds in
 * memory. Nothing in the shared folder ever becomes audit text.
 *
 * @module services/core/runtime-doors/this-computer-switches
 */
import { z } from 'zod';
import type { HttpSurface, PersonBarCopy } from '@dorkos/shared/capabilities';
import {
  LoadGateWaitingLineSchema,
  type LoadGateJobAction,
  type LoadGateWaitingLine,
} from '@dorkos/shared/load-gate-queue';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../capabilities/capability-definition.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { LoadGateForPersonDoors } from '../load-gate/person-actions.js';
import { RUNTIME_TOOL_REFUSALS } from './runtime-read-refusals.js';

/**
 * What the switches ask the computer side, wired in by the composition layer (the running server's
 * reader, `routes/runtime-settings-reader.ts`), so this module imports no load gate, audit or
 * runtime code.
 */
export interface ThisComputerSwitchPort extends LoadGateForPersonDoors {
  /** The shell check's state. */
  shellCheck(): z.infer<typeof ShellCheckStatusSchema>;
  /** Go on without the shell check until restart; `false` when that choice isn't open. */
  continueWithoutShellCheck(): boolean;
  /**
   * Write one audit row for a person's switch.
   *
   * @param input - The row, built only from this module's constants and names the server holds.
   */
  recordSwitch(input: RecordAuditInput): unknown;
}

/** DorkOS's check on agents' shell commands, as the app shows it. */
export const ShellCheckStatusSchema = z.object({
  down: z.boolean().describe('The check can’t start.'),
  full: z.boolean().describe('Whether the command that found it down ran at Full.'),
  canContinue: z.boolean().describe('A restart was tried and it is still down.'),
  continuing: z.boolean().describe('A person chose to go on without it.'),
});

/** The switches' tool codes (`runtime-read-refusals.ts`). */
type SwitchRefusal =
  'LOAD_GATE_JOB_INVALID' | 'LOAD_GATE_JOB_GONE' | 'LOAD_GATE_UNREACHABLE' | 'SHELL_CHECK_NOT_OPEN';

/** A refusal from the folder's fixed table, with the hand route's own sentence. */
function refuse(code: SwitchRefusal): never {
  throw new CapabilityToolError({ code, error: RUNTIME_TOOL_REFUSALS[code]!.detail });
}

const LOAD_GATE_COPY: PersonBarCopy = {
  code: 'person_only',
  subject: 'the waiting jobs',
  agent: 'An agent can’t see or change the waiting jobs. Ask a person in the DorkOS app.',
};

const SHELL_CHECK_COPY: PersonBarCopy = {
  code: 'person_only',
  subject: 'this check',
  agent: 'An agent can’t turn this check off. Ask a person to do it in the DorkOS app.',
};

/** The bar and audience every door declares, with that door's copy. */
function hereDoor(method: 'get' | 'post', path: string, personCopy: PersonBarCopy) {
  return {
    method,
    path,
    audience: 'person',
    callerBar: 'this-computer',
    personCopy,
  } as const satisfies HttpSurface;
}

/** Why no agent reaches these doors, for the catalog. */
const AREA_NOTE = 'a person’s own switches at this computer; agents wait their turn';

/** One action on a waiting job: its id, its words, and how the audit trail names it. */
interface ActionSpec {
  readonly id: `system.${string}`;
  readonly title: string;
  readonly what: string;
  readonly auditAction: string;
  readonly summary: (agentName: string | undefined) => string;
}

const whose = (agentName: string | undefined): string =>
  agentName === undefined ? 'a' : `${agentName}’s`;

const ACTIONS: Record<LoadGateJobAction, ActionSpec> = {
  'let-through': {
    id: 'system.let_load_gate_job_through',
    title: 'Let a waiting heavy job run now',
    what: 'Runs it on its next check, past the load limit.',
    auditAction: 'load-gate.let-through',
    summary: (agent) => `Let ${whose(agent)} waiting heavy job run now`,
  },
  urgent: {
    id: 'system.mark_load_gate_job_urgent',
    title: 'Mark a waiting heavy job urgent',
    what: 'Moves it ahead of every normal job.',
    auditAction: 'load-gate.urgent',
    summary: (agent) => `Marked ${whose(agent)} waiting heavy job urgent`,
  },
  front: {
    id: 'system.move_load_gate_job_to_front',
    title: 'Move a waiting heavy job to the front',
    what: 'Puts it first, ahead of urgent jobs too.',
    auditAction: 'load-gate.move-to-front',
    summary: (agent) => `Moved ${whose(agent)} waiting heavy job to the front of the line`,
  },
};

/**
 * Every switch, each asking the computer side when a call runs.
 *
 * @param port - The computer side's answers; it refuses until the server wires them.
 * @returns The capabilities, in the order the mount serves them.
 */
export function thisComputerSwitches(
  port: () => ThisComputerSwitchPort
): readonly CapabilityDefinition[] {
  const waiting = defineCapability({
    id: 'system.load_gate_waiting',
    title: 'Read the heavy jobs waiting for this computer',
    description:
      'The heavy shell jobs waiting for the computer to be less busy, first in line first. A ' +
      'job is named by its program only, never its arguments. Only a person at this computer.',
    tier: 'observe',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: LoadGateWaitingLineSchema,
    surfaces: { http: hereDoor('get', '/api/system/load-gate/waiting', LOAD_GATE_COPY) },
    invoke: async (): Promise<LoadGateWaitingLine> => port().loadGateLine(),
  });

  const jobAction = (action: LoadGateJobAction) => {
    const spec = ACTIONS[action];
    return defineCapability({
      id: spec.id,
      title: spec.title,
      description:
        `${spec.what} The action is written to the audit trail. Answers the new line. ` +
        'Only a person at this computer.',
      tier: 'act',
      area: null,
      areaNote: AREA_NOTE,
      // Any string: an id that cannot be a job's gets the route's own sentence, not a schema's.
      input: z.object({ jobId: z.string().describe('A waiting job’s id.') }),
      output: LoadGateWaitingLineSchema,
      surfaces: {
        http: hereDoor('post', `/api/system/load-gate/jobs/{jobId}/${action}`, LOAD_GATE_COPY),
      },
      httpErrors: {
        400: { description: '`invalid_request`: not a waiting job’s id.' },
        404: { description: '`not_found`: the job is not waiting anymore.' },
        503: { description: '`temporarily_unavailable`: the waiting jobs could not be reached.' },
      },
      invoke: async (_deps, { jobId }) => {
        const here = port();
        const { result, agentName } = here.actOnLoadGateJob(action, jobId);
        if (result === 'invalid-id') refuse('LOAD_GATE_JOB_INVALID');
        if (result === 'not-found') refuse('LOAD_GATE_JOB_GONE');
        if (result === 'unavailable') refuse('LOAD_GATE_UNREACHABLE');
        here.recordSwitch({
          action: spec.auditAction,
          operation: 'modify',
          outcome: 'ok',
          target: { type: 'load-gate-job', id: jobId },
          summary: spec.summary(agentName),
          source: { surface: 'app' },
        });
        return here.loadGateLine();
      },
    });
  };

  const continueWithoutCheck = defineCapability({
    id: 'system.continue_without_shell_check',
    title: 'Go on without the shell check until restart',
    description:
      'Agents’ shell commands run at Full without DorkOS’s protected-files check until the next ' +
      'restart. Refused unless the check is down and a restart was already tried. The choice is ' +
      'written to the audit trail. Only a person at this computer.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: ShellCheckStatusSchema,
    surfaces: { http: hereDoor('post', '/api/system/shell-check/continue', SHELL_CHECK_COPY) },
    httpErrors: {
      409: { description: '`conflict`: the check is not down, or a restart has not been tried.' },
    },
    invoke: async () => {
      const here = port();
      if (!here.continueWithoutShellCheck()) refuse('SHELL_CHECK_NOT_OPEN');
      here.recordSwitch({
        action: 'shell-check.continue-without',
        operation: 'modify',
        outcome: 'ok',
        target: { type: 'shell-check', id: 'shell-check' },
        summary:
          'Chose to run shell commands at Full without the protected-files check, until restart',
        source: { surface: 'app' },
      });
      return here.shellCheck();
    },
  });

  return [
    waiting,
    jobAction('let-through'),
    jobAction('urgent'),
    jobAction('front'),
    continueWithoutCheck,
  ];
}
