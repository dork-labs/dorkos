/**
 * Reading a saved folder back, and starting a chat in one or with a registered agent, as
 * capabilities the mount serves on the paths the app always used (DOR-4978, once hand routes):
 *
 * | Capability                      | Path                                     |
 * | ------------------------------- | ---------------------------------------- |
 * | `sessions.read_location`        | `GET /api/session-locations/{id}`        |
 * | `sessions.create_location_chat` | `POST /api/session-locations/{id}/chats` |
 * | `sessions.create_agent_chat`    | `POST /api/session-locations/chats`      |
 *
 * **Only a person may**, asked before the id or the body is looked at, on the path and by id alike.
 * The read answers on its path only (`routes/own-path-only.ts`), as the check reads the request's
 * method and a call by id is always a POST.
 * An id that is no id, a folder nobody saved and somebody else's folder all answer the same `404`.
 *
 * **The folder is checked again on every call**, so a change to the folders DorkOS may use, or a
 * link that now points elsewhere, never widens what a saved id opens.
 *
 * **Starting a chat only sets an id aside.** It starts no turn and picks no runtime or settings.
 *
 * @module services/core/runtime-doors/session-locations/session-location-chat-capabilities
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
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
} from '../../capabilities/capability-definition.js';
import type { SessionLocationStore } from '../../runtime-seam/session-location-store.js';
import {
  askPerson,
  NOT_A_PERSON,
  notAPerson,
  sessionLocationDepsOf,
} from './session-location-person.js';

const failure = ownRefusals({ ...UNEXPECTED_FAILURE });
const folderRefusals = ownRefusals({
  CHAT_FOLDER_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'Chat folder not found.',
    when: 'the caller has no saved folder with that id',
  },
});
const agentRefusals = ownRefusals({
  CHAT_AGENT_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'That agent isn’t registered here.',
    when: 'no agent with that id is registered here',
  },
  CHAT_AGENT_INVALID: {
    status: 400,
    code: 'invalid_request',
    detail: 'Choose a registered agent.',
    when: 'the body names no registered agent',
  },
});
const emptyBodyRefusals = ownRefusals({
  CHAT_REQUEST_NOT_EMPTY: {
    status: 400,
    code: 'invalid_request',
    detail: 'Send an empty chat request.',
    when: 'the body is anything but an empty object',
  },
});
const collisionRefusals = ownRefusals({
  CHAT_ID_TAKEN: {
    status: 409,
    code: 'conflict',
    detail: 'Couldn’t start a new chat. Try again.',
    when: 'the new chat’s id was already in use, so nothing was started',
  },
});

/** What every one shares: a person's own, with no permission area. */
const OWN = {
  area: null,
  areaNote: 'a person’s own saved chat folder, which no agent may choose',
} as const;

/** The person-only answer every one gives. */
const PERSON_ONLY = {
  description: '`person_only`: only a person may, from DorkOS itself.',
  rebuilds: { [NOT_A_PERSON]: notAPerson },
};
/** The same, where a folder is opened too. */
const PERSON_AND_FOLDER = {
  ...PERSON_ONLY,
  description:
    '`person_only`: only a person may, from DorkOS itself. `outside_boundary`: the folder is ' +
    'outside the folders DorkOS may use.',
};

const FolderIdField = z.string().describe('The saved folder, by its id.');
const ChatIdField = z.uuid().describe('The new chat’s id.');

/** The caller's own saved folder, or the one refusal for every other id. */
function ownedFolder(store: Pick<SessionLocationStore, 'owned'>, id: string, ownerId: string) {
  const location = z.uuid().safeParse(id).success ? store.owned(id, ownerId) : undefined;
  if (!location) throw folderRefusals.refuse('CHAT_FOLDER_NOT_FOUND');
  return location;
}

/** Run `work`, with a folder refused by the boundary, or any other failure, answered safely. */
async function answered<T>(id: string, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CapabilityToolError) throw error;
    if (error instanceof BoundaryError) throw new CapabilityToolError(boundaryRefusal(error));
    logUnexpectedFailure(id, error);
    throw failure.refuse('UNEXPECTED_FAILURE');
  }
}

/** The body as it arrives: checked by the handler, once a person passed. */
const RequestField = z.unknown().optional();
const EmptyBodySchema = z.strictObject({});

/** `sessions.read_location`: the folder a saved id stands for. */
const readLocationCapability = defineCapability({
  ...OWN,
  id: 'sessions.read_location',
  title: 'Read a saved chat folder back',
  description:
    'Resolves only the caller’s own reference and revalidates the current filesystem boundary. ' +
    'Unknown references and references owned by someone else both return 404. Only a person may.',
  tier: 'observe',
  input: z.object({ id: FolderIdField }),
  output: z.object({ cwd: z.string().describe('The folder’s full path.') }),
  surfaces: {
    http: {
      method: 'get',
      path: '/api/session-locations/{id}',
      callerFacts: ['personChat'],
    },
  },
  httpErrors: { ...failure.httpErrors, ...folderRefusals.httpErrors, 403: PERSON_AND_FOLDER },
  invoke: (deps, { id }, context) => {
    const person = askPerson(context.request?.callerFacts);
    return answered('sessions.read_location', async () => {
      const { store } = sessionLocationDepsOf(deps);
      const location = ownedFolder(store, id, person.ownerKey());
      return { cwd: await validateBoundaryOrDorkHome(location.cwd) };
    });
  },
});

/** `sessions.create_location_chat`: set a new chat's id aside, in a saved folder. */
const createLocationChatCapability = defineCapability({
  ...OWN,
  id: 'sessions.create_location_chat',
  title: 'Start a chat in a saved folder',
  description:
    'Sets a new chat’s id aside for the person’s own saved folder, and answers it. It starts no ' +
    'turn and picks no runtime or settings. Only a person may.',
  tier: 'act',
  network: 'handler-rules',
  input: z.object({
    id: FolderIdField,
    request: RequestField.describe('Nothing, or an empty object.'),
  }),
  httpBody: EmptyBodySchema,
  output: z.object({
    sessionId: ChatIdField,
    launchRef: z.uuid().describe('The saved folder’s id.'),
  }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/session-locations/{id}/chats',
      success: 201,
      bodyField: 'request',
      callerFacts: ['personChat'],
    },
  },
  httpErrors: {
    ...failure.httpErrors,
    ...emptyBodyRefusals.httpErrors,
    ...folderRefusals.httpErrors,
    ...collisionRefusals.httpErrors,
    403: PERSON_AND_FOLDER,
  },
  invoke: (deps, { id, request }, context) => {
    const person = askPerson(context.request?.callerFacts);
    return answered('sessions.create_location_chat', async () => {
      if (!z.uuid().safeParse(id).success) throw folderRefusals.refuse('CHAT_FOLDER_NOT_FOUND');
      if (!EmptyBodySchema.safeParse(request === undefined ? {} : request).success) {
        throw emptyBodyRefusals.refuse('CHAT_REQUEST_NOT_EMPTY');
      }
      const { store, mintChatId = randomUUID } = sessionLocationDepsOf(deps);
      const ownerId = person.ownerKey();
      const location = ownedFolder(store, id, ownerId);
      // A folder that now resolves elsewhere is not the one that was saved.
      if ((await validateBoundaryOrDorkHome(location.cwd)) !== location.cwd) {
        throw folderRefusals.refuse('CHAT_FOLDER_NOT_FOUND');
      }
      const result = store.allocateLocationChat(mintChatId, ownerId, location);
      if (result.kind === 'missing') throw folderRefusals.refuse('CHAT_FOLDER_NOT_FOUND');
      if (result.kind === 'conflict') throw collisionRefusals.refuse('CHAT_ID_TAKEN');
      return { sessionId: result.sessionId, launchRef: id };
    });
  },
});

const AgentChatBodySchema = z.strictObject({
  kind: z.literal('registered-agent'),
  agentId: AgentManifestSchema.shape.id,
});

/** `sessions.create_agent_chat`: set a new chat's id aside, with a registered agent. */
const createAgentChatCapability = defineCapability({
  ...OWN,
  id: 'sessions.create_agent_chat',
  title: 'Start a chat with a registered agent',
  description:
    'Sets a new chat’s id aside for an agent registered here, and answers it. It starts no turn ' +
    'and picks no runtime or settings. Only a person may.',
  tier: 'act',
  network: 'handler-rules',
  input: z.object({ request: RequestField.describe('The registered agent.') }),
  httpBody: AgentChatBodySchema,
  output: z.object({ sessionId: ChatIdField }),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/session-locations/chats',
      success: 201,
      bodyField: 'request',
      callerFacts: ['personChat'],
    },
  },
  httpErrors: {
    ...failure.httpErrors,
    ...agentRefusals.httpErrors,
    ...collisionRefusals.httpErrors,
    403: PERSON_ONLY,
  },
  invoke: (deps, { request }, context) => {
    const person = askPerson(context.request?.callerFacts);
    return answered('sessions.create_agent_chat', () => {
      const body = AgentChatBodySchema.safeParse(request);
      if (!body.success) throw agentRefusals.refuse('CHAT_AGENT_INVALID');
      const { store, agentPath, mintChatId = randomUUID } = sessionLocationDepsOf(deps);
      const ownerId = person.ownerKey();
      const { agentId } = body.data;
      const projectPath = agentPath?.(agentId);
      if (!projectPath) throw agentRefusals.refuse('CHAT_AGENT_NOT_FOUND');
      const result = store.allocateAgentChat(mintChatId, ownerId, agentId, projectPath);
      if (result.kind === 'missing') throw agentRefusals.refuse('CHAT_AGENT_NOT_FOUND');
      if (result.kind === 'conflict') throw collisionRefusals.refuse('CHAT_ID_TAKEN');
      return { sessionId: result.sessionId };
    });
  },
});

/** Reading a saved folder back, and starting a chat in one or with an agent. */
export const sessionLocationChatCapabilities = [
  readLocationCapability,
  createLocationChatCapability,
  createAgentChatCapability,
];
