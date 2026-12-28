/**
 * Saving a folder a person starts chats in, as the capability the mount serves on
 * `POST /api/session-locations` (DOR-4978, once a hand route): the id a link can carry in place
 * of the folder's path. A folder saved before answers its own id again, so a repeat adds nothing.
 *
 * Only a person may: the first-Send bar (`routes/session-person-birth.ts`) is asked before the
 * folder is checked, on the path and by id alike, and a call that carries no such answer
 * (in-process, an agent computer) is refused. Two refusals come from the mount before it: a body
 * that is no object, and a revoked agent. No MCP tool.
 *
 * Starting a chat is beside it (`session-location-chat-capabilities.ts`); reading a folder back
 * is a hand route (`routes/session-locations.ts`).
 *
 * @module services/core/runtime-doors/session-locations/session-location-capability
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { boundaryRefusal } from '@dorkos/shared/path-refusal';

import { BoundaryError, validateBoundaryOrDorkHome } from '../../../../lib/boundary.js';
import {
  logUnexpectedFailure,
  UNEXPECTED_FAILURE,
} from '../../../../lib/http/unexpected-failure.js';
import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { sessionLocationChatCapabilities } from './session-location-chat-capabilities.js';
import {
  askPerson,
  NOT_A_PERSON,
  notAPerson,
  sessionLocationDepsOf,
} from './session-location-person.js';

/** Bounded without evicting bookmarked locations. Existing folders are always reusable. */
const MAX_SESSION_LOCATIONS = 1000;

/** The capability's id, as its log line names it. */
const ID = 'sessions.save_location';

const refusals = ownRefusals({
  ...UNEXPECTED_FAILURE,
  CHAT_FOLDER_INVALID: {
    status: 400,
    code: 'invalid_request',
    detail: 'Choose a valid chat folder.',
    when: 'no folder was sent',
  },
  CHAT_FOLDERS_FULL: {
    status: 409,
    code: 'conflict',
    detail: 'Too many saved chat folders.',
    when: 'the saved folder limit is reached',
  },
});

/** The body, checked only once the bar passed, so a refused caller never hears about it. */
const BodySchema = z.object({ cwd: z.string().min(1) }).strict();

/** `sessions.save_location`: save a folder to start chats in. */
const saveSessionLocationCapability = defineCapability({
  id: ID,
  title: 'Save a folder to start chats in',
  description:
    'Answers a lasting id for the folder, private to the person who saved it, so a link never ' +
    'carries the path: `201` for a new one, `200` with the same id for a folder saved before. ' +
    'Only a person may, and only a folder DorkOS may use.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own saved chat folder, which no agent may choose',
  network: 'handler-rules',
  input: z
    .object({
      // Optional here only: a caller the bar refuses hears that, never that the folder is missing.
      cwd: z.unknown().optional().describe('Required: the folder’s full path, as text.'),
    })
    .catchall(z.unknown()),
  output: z.object({ id: z.uuid().describe('The saved folder’s id.') }),
  httpErrors: {
    ...refusals.httpErrors,
    403: {
      description:
        '`person_only`: only a person may save one, from DorkOS itself. `outside_boundary`: the ' +
        'folder is outside the folders DorkOS may use.',
      rebuilds: { [NOT_A_PERSON]: notAPerson },
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/session-locations',
      success: 201,
      successes: [200],
      callerFacts: ['personChat'],
      inputRefusal: { detail: 'Choose a valid chat folder.' },
    },
  },
  invoke: async (deps, input, context) => {
    const person = askPerson(context.request?.callerFacts);
    const body = BodySchema.safeParse(input);
    if (!body.success) throw refusals.refuse('CHAT_FOLDER_INVALID');
    const { store } = sessionLocationDepsOf(deps);
    try {
      const ownerId = person.ownerKey();
      const cwd = await validateBoundaryOrDorkHome(body.data.cwd);
      const match = store.findByCwd(ownerId, cwd);
      if (match) {
        context.httpAnswer?.status(200);
        return { id: match.id };
      }
      if (store.countFor(ownerId) >= MAX_SESSION_LOCATIONS) {
        throw refusals.refuse('CHAT_FOLDERS_FULL');
      }
      const id = randomUUID();
      store.save({ id, ownerId, cwd, createdAt: new Date().toISOString() });
      return { id };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      if (error instanceof BoundaryError) throw new CapabilityToolError(boundaryRefusal(error));
      logUnexpectedFailure(ID, error);
      throw refusals.refuse('UNEXPECTED_FAILURE');
    }
  },
});

/** The saved chat folders and the chats started in them, wherever this server keeps them. */
export const sessionLocationDomain: CapabilityDomain = {
  name: 'sessions',
  assertDeps: sessionLocationDepsOf,
  capabilities: [saveSessionLocationCapability, ...sessionLocationChatCapabilities],
};
