/**
 * `extensions.start_work` on the capability mount (`POST /api/extensions/{id}/start-work`,
 * DOR-4978, once a hand route): what `api.startWork` calls when a person clicks an extension's
 * outcome button (spec `flow-multiproject` §7.7, §11.3).
 *
 * **Behind the person bar, scoped to `{id}`.** The client host fills `{id}` with the calling
 * extension's own id. Residual (invariant 9): the bar keeps agents out, but it cannot tell a
 * person's click from the extension's own page code, so the chat is recorded as started by the
 * extension (`startedBy.kind = 'extension'`), with or without a click.
 *
 * Nothing is started on any refusal. The start goes through the same service and turn port as
 * before (`services/extensions/start-work.ts`); from the network, its first turn runs at the
 * runtime's default at most.
 *
 * @module services/extensions/http-capabilities/extension-start-work-capability
 */
import { z } from 'zod';
import type { ExtensionStatus } from '@dorkos/extension-api';
import { StartWorkError } from '@dorkos/extension-api/server';
import {
  StartWorkRequestSchema,
  StartWorkResponseSchema,
} from '@dorkos/shared/extension-decision-schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import type { PersonBarCopy } from '../../../lib/http/person-bar.js';
import { logUnexpectedFailure } from '../../../lib/http/unexpected-failure.js';
import { logger } from '../../../lib/logger.js';
import { getStartWorkService, StartWorkInputError } from '../start-work.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import { extensionPersonDepsOf } from './extension-person-capabilities.js';

/** What the bar says when it refuses a start. */
const START_WORK_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'work started from an extension',
  agent: 'DorkOS started nothing. Only a person can start this, in DorkOS.',
};

/** The statuses of an extension that is turned on. */
const TURNED_ON: ReadonlySet<ExtensionStatus> = new Set(['enabled', 'compiled', 'active']);

const TOO_LONG = 'Keep the prompt, title and reason within their length limits.';

// An extension that is not here, or not on, is `not_running`: `not_found` from this path means
// only a folder outside every project. The app's host code reads each code back into the word
// `api.startWork` throws (`extension-api-factory.ts` in the client holds the other half).
const refusals = ownRefusals({
  START_WORK_NO_EXTENSION: {
    status: 409,
    code: 'not_running',
    detail: 'No extension named {id} runs here.',
    when: 'no such extension',
  },
  START_WORK_NOT_READY: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'DorkOS can’t start chats yet. Try again in a moment.',
    when: 'chats cannot be started yet',
  },
  START_WORK_NOT_A_PROJECT: {
    status: 404,
    code: 'not_found',
    detail: 'Choose a folder inside one of your projects.',
    when: 'the folder is not inside a project',
  },
  START_WORK_ACCOUNT: {
    status: 409,
    code: 'account_not_allowed_here',
    detail: 'That account can’t be used in this project. Pick another.',
    when: 'that account can’t work there',
  },
  START_WORK_LIMIT: {
    status: 429,
    code: 'rate_limited',
    detail: 'Too many chats started or working. Try again later.',
    when: 'too many starts or working chats',
  },
  START_WORK_PAUSED: {
    status: 409,
    code: 'agent_paused',
    detail: 'The agent is paused. Resume it, then try again.',
    when: 'the agent is paused, and nothing was kept',
  },
  START_WORK_TOO_LONG: {
    status: 400,
    code: 'invalid_request',
    detail: TOO_LONG,
    when: 'the body breaks a length rule',
  },
  START_WORK_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'The chat couldn’t be started. Try again.',
    when: 'the chat could not be started; try again',
  },
});

/** The refusal for each word the service throws. */
const REFUSAL_FOR: Readonly<Record<StartWorkError['code'], Parameters<typeof refusals.refuse>[0]>> =
  {
    not_a_project: 'START_WORK_NOT_A_PROJECT',
    account_not_allowed_here: 'START_WORK_ACCOUNT',
    start_limit: 'START_WORK_LIMIT',
    agent_paused: 'START_WORK_PAUSED',
  };

/** The refusal that names an extension that is turned off, by the name its manifest gives. */
const TURNED_OFF = 'START_WORK_TURNED_OFF';
const TurnedOffSchema = z.object({ turnedOff: z.string().min(1) });

/** `extensions.start_work`: start work in a new chat for an extension. */
const startWorkCapability = defineCapability({
  id: 'extensions.start_work',
  title: 'Start work in a new chat for an extension',
  description:
    'What an extension’s outcome button calls (`api.startWork`). Starts one NEW chat in the ' +
    'project’s root on the default runtime: the prompt is sent at once as its first message, ' +
    'the title is set, and the chat says "Started by the <extension> extension: <reason>" as its ' +
    'first line. The current chat is never touched and nothing navigates. The project must hold a ' +
    'copy of the extension, have been reported by it, or be one the person works in. At most ' +
    '10 starts per rolling hour and 3 running chats per extension, counted with the chats its ' +
    'chats started; the hourly count survives a restart. Recorded as started by the extension, ' +
    'whether or not a person clicked. Behind the person bar: an agent that names itself is ' +
    'refused, and with Require login on so is anything without the person’s cookie. With login ' +
    'off a local caller that does not name itself an agent passes, and in any posture an ' +
    'approved extension’s own page code can call it; that is the trust a person grants when they ' +
    'turn an extension on.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s click in one mini app, which no agent may make',
  network: 'handler-rules',
  input: StartWorkRequestSchema.extend({
    id: z.string().regex(SAFE_EXT_ID).describe('The extension id.'),
  }),
  output: StartWorkResponseSchema,
  httpErrors: {
    ...refusals.httpErrors,
    409: {
      ...refusals.httpErrors[409],
      description:
        '`not_running`: no such extension, or it is off. `account_not_allowed_here`: that ' +
        'account can’t work there. `agent_paused`: the agent is paused, and nothing was kept.',
      rebuilds: {
        [TURNED_OFF]: (payload: unknown) => {
          const read = TurnedOffSchema.safeParse(payload);
          return read.success
            ? { status: 409 as const, code: 'not_running' as const, detail: read.data.turnedOff }
            : undefined;
        },
      },
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/start-work',
      audience: 'person',
      callerBar: 'person',
      personCopy: START_WORK_BAR,
      inputRefusal: { detail: TOO_LONG, fields: { id: 'Use a valid extension ID.' } },
    },
  },
  invoke: async (deps, { id, ...work }, { request }) => {
    const record = extensionPersonDepsOf(deps).manager.get(id);
    if (!record) throw refusals.refuse('START_WORK_NO_EXTENSION');
    if (!TURNED_ON.has(record.status)) {
      const turnedOff = `Turn on ${record.manifest.name} in Settings → Extensions first.`;
      throw new CapabilityToolError({ code: TURNED_OFF, error: turnedOff, turnedOff });
    }
    const service = getStartWorkService();
    if (!service) throw refusals.refuse('START_WORK_NOT_READY');
    try {
      // From the network, the chat's first turn runs at the runtime's default at most (DOR-3037).
      // A request that says neither is held.
      const ceiling =
        request?.networkTurnHeld === false ? {} : { permissionCeiling: 'runtime-default' as const };
      return await service.start(id, work, 'api', ceiling);
    } catch (error) {
      if (error instanceof StartWorkError) {
        logger.info('[Extensions] A start-work request was refused', {
          code: error.code,
          why: error.message,
        });
        throw refusals.refuse(REFUSAL_FOR[error.code]);
      }
      if (error instanceof StartWorkInputError) {
        logger.info('[Extensions] A start-work request broke a rule', { why: error.message });
        throw refusals.refuse('START_WORK_TOO_LONG');
      }
      logUnexpectedFailure('extensions.start_work', error);
      throw refusals.refuse('START_WORK_FAILED');
    }
  },
});

/** Starting work from a mini app, served on `/api/extensions` by the mount. */
export const extensionStartWorkCapabilities = [startWorkCapability] as const;
