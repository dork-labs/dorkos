/**
 * Starting managed setup and choosing a mode, as the capabilities the mount serves on
 * `POST /api/remote-access/enrolment` and `POST /api/remote-access/mode` (DOR-4978): the same
 * answers their hand routes had.
 *
 * **The owner at the front door** (`http.callerBar: 'front-door'`, subject `remote access`,
 * `lib/http/front-door-bar.ts`): the bars the hand routes ran, in their order and words, before
 * the input is read, on the REST path and on `/invoke` alike. Choosing `off` clears them too.
 * Below the mount a call has no pass and is refused `person_only`. There is no MCP tool.
 *
 * **"Confirm it's you"** (`http.stepUp: { subject: 'remote access', kind: 'setting' }`): the mount
 * hands the statement built here to `runFrontDoorWrite`, the helper the hand routes called, so the
 * `428`, the held input and the audit rows are theirs. Starting setup, and choosing your own
 * tunnel or managed access, wait for it; choosing `off` only narrows and runs at once. A managed
 * change with no real login is refused `auth_required_for_exposure` before anything is held, and
 * again when the confirmed call runs, as before.
 *
 * Each answers with the full report, or the coordinator's refusal in its own code and sentence
 * (`front-door-refusals.ts`). Choosing `off` also stops the person's own tunnel and saves it off.
 *
 * @module services/core/remote/doors/remote-access-action-capabilities
 */
import { z } from 'zod';
import { RemoteAccessReportSchema, type RemoteAccessReport } from '@dorkos/shared/schemas';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { CoordinatorResult } from '../managed-remote-refusals.js';
import { refuseAsCoordinator, refuseFrontDoor } from './front-door-refusals.js';

/** What starting setup and choosing a mode need from the managed remote coordinator. */
export interface RemoteAccessActionsPort {
  /** Where remote access stands right now. */
  report: () => Promise<RemoteAccessReport>;
  /** Start managed setup on this computer. */
  startEnrolment: () => Promise<CoordinatorResult>;
  /** Choose off, the person's own tunnel, or managed access. */
  selectMode: (mode: RemoteAccessModeChoice) => Promise<CoordinatorResult>;
}

/** What the actions need from the host: the login check and the own tunnel. */
export interface RemoteAccessHost {
  /** A real login and an owner account exist (the exposure guard, `canExpose`). */
  canExpose: () => boolean;
  /** Stop the person's own tunnel and remember it is off, as turning it off does. */
  stopOwnTunnel: () => Promise<void>;
}

/** The running server's host, installed by the tunnel routes (`routes/tunnel.ts`). */
let installed: RemoteAccessHost | undefined;

/**
 * Install the running server's host for these actions, or clear it. The tunnel routes install it
 * when they load, so this folder imports neither the auth guard nor the tunnel manager.
 *
 * @param next - The running server's host; `undefined` clears it.
 */
export function setRemoteAccessHost(next: RemoteAccessHost | undefined): void {
  installed = next;
}

/** The host, or the coordinator's unavailable refusal while none is installed. */
function hostOf(read: () => RemoteAccessHost | undefined): RemoteAccessHost {
  return read() ?? refuseFrontDoor('REMOTE_ACCESS_UNAVAILABLE');
}

const MODES = ['off', 'byo', 'managed'] as const;
/** One of the three ways to reach this computer from elsewhere. */
export type RemoteAccessModeChoice = (typeof MODES)[number];

/** The front-door bar and the hold, as the hand routes ran them. */
const FRONT_DOOR = {
  audience: 'person',
  callerBar: 'front-door',
  frontDoorSubject: 'remote access',
  stepUp: { subject: 'remote access', kind: 'setting' },
} as const satisfies Partial<HttpSurface>;

/** What both actions document beyond the mount's own answers. */
const ACTION_ERRORS = {
  409: {
    description:
      'No real login yet (`auth_required_for_exposure`), or the coordinator refused: not ' +
      'available here (`remote_access_unavailable`), already set up ' +
      '(`remote_access_already_set_up`) or not set up (`remote_access_not_set_up`).',
  },
  502: { description: '`upstream_unavailable`: DorkOS Cloud could not start setup.' },
} as const;

/**
 * Starting setup and choosing a mode, over a coordinator and a host.
 *
 * @param port - The coordinator; read on each call.
 * @param host - The login check and the own tunnel, read on each call: the installed one by default.
 * @returns The two capabilities.
 */
export function createRemoteAccessActions(
  port: () => Promise<RemoteAccessActionsPort>,
  host: () => RemoteAccessHost | undefined = () => installed
): CapabilityDefinition[] {
  /** The login refusal, unless a real login is set up. */
  const requireLogin = (): void => {
    if (!hostOf(host).canExpose()) refuseFrontDoor('REMOTE_ACCESS_NEEDS_LOGIN');
  };
  /** The report, or the coordinator's refusal. */
  const answer = async (
    coordinator: RemoteAccessActionsPort,
    result: CoordinatorResult
  ): Promise<RemoteAccessReport> => {
    if (!result.ok) refuseAsCoordinator(result);
    return coordinator.report();
  };

  const enrol = defineCapability({
    id: 'remote-access.start_setup',
    title: 'Start managed remote access setup',
    description:
      'Starts DorkOS managed remote access setup on this computer and answers with where ' +
      'remote access stands. Waits for the owner to confirm it’s them (`428`). Needs a real ' +
      'login. Only the owner, at this computer or over an encrypted link, using the app.',
    tier: 'act',
    area: null,
    areaNote: 'the owner’s own remote access; agents never change it',
    input: z.object({}),
    output: RemoteAccessReportSchema,
    surfaces: { http: { method: 'post', path: '/api/remote-access/enrolment', ...FRONT_DOOR } },
    httpErrors: ACTION_ERRORS,
    stepUpHold: {
      action: 'remote-access.enrolment',
      statement: () => {
        requireLogin();
        return {
          target: 'remote-access',
          input: {},
          reason: 'Set up Remote Access for DorkOS.',
        };
      },
    },
    invoke: async () => {
      // Login can go while the sheet is up.
      requireLogin();
      const coordinator = await port();
      return answer(coordinator, await coordinator.startEnrolment());
    },
  });

  const selectMode = defineCapability({
    id: 'remote-access.select_mode',
    title: 'Choose how this computer is reached',
    description:
      'Chooses off, your own tunnel (`byo`) or DorkOS managed access, and answers with where ' +
      'remote access stands. Turning it on waits for the owner to confirm it’s them (`428`); ' +
      '`off` applies at once and also stops your own tunnel. Managed needs a real login. Only ' +
      'the owner, at this computer or over an encrypted link, using the app.',
    tier: 'act',
    area: null,
    areaNote: 'the owner’s own remote access; agents never change it',
    input: z.object({ mode: z.enum(MODES) }),
    output: RemoteAccessReportSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/remote-access/mode',
        ...FRONT_DOOR,
        inputRefusal: { detail: 'Choose off, byo or managed.', issues: true },
      },
    },
    httpErrors: ACTION_ERRORS,
    stepUpHold: {
      action: 'remote-access.mode',
      // Turning access off only narrows, so it never waits.
      when: ({ mode }) => mode !== 'off',
      statement: (_deps, { mode }) => {
        if (mode === 'managed') requireLogin();
        return {
          target: 'remote-access',
          input: { mode },
          reason: 'Turn on Remote Access for DorkOS.',
        };
      },
    },
    invoke: async (_deps, { mode }) => {
      if (mode === 'managed') requireLogin();
      const coordinator = await port();
      // Resolved before the mode changes, so turning off never stops halfway.
      const tunnelHost = mode === 'off' ? hostOf(host) : undefined;
      const result = await coordinator.selectMode(mode);
      if (tunnelHost && result.ok) await tunnelHost.stopOwnTunnel();
      return answer(coordinator, result);
    },
  });

  return [enrol, selectMode];
}
