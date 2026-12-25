/**
 * The computer record's doors (spec `space-computer-contract` §8, step W5):
 * `space-computers.list` and `space-computers.get`, which any caller reads, and
 * `space-computers.rename`, which only a person may call.
 *
 * Who sees what is decided from `context.caller` alone, which the server set: a
 * person, by any door, reads every field; every other caller, and a call with
 * no caller, reads the shared fields only (`views.ts`). Never from the input or
 * a header.
 *
 * Every write to the record is a person's: no capability of this domain that
 * writes has an MCP surface, and each takes the person bar (spec §5.3, signed
 * by Security). Where an agent runs, and moving it, is `placement-capabilities.ts`.
 *
 * @module services/space-computers/space-computer-capabilities
 */
import {
  SpaceComputerGetInputSchema,
  SpaceComputerListInputSchema,
  SpaceComputerListPageSchema,
  SpaceComputerRenameInputSchema,
  SpaceComputerViewSchema,
} from '@dorkos/shared/space-computers';
import { PERSON_ONLY_CODE, PERSON_ONLY_MESSAGE } from '@dorkos/shared/capabilities';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../core/capabilities/registry.js';
import { keysetPage } from '../../lib/paging/keyset-page.js';
import { computerPresence, keepsNoComputerRecords, spaceComputerStore } from './index.js';
import type { SpaceComputerStore } from './record-store.js';
import { placementDoors } from './placement-capabilities.js';
import { viewOf } from './views.js';

/**
 * The store; or, on an agent computer, which keeps none, a refusal for good;
 * or, before startup installed it, that DorkOS is starting.
 */
function storeOf(): SpaceComputerStore {
  if (keepsNoComputerRecords()) {
    throw new CapabilityToolError({
      code: 'SPACE_COMPUTERS_UNSUPPORTED',
      error: 'This computer keeps no computer records; its home does.',
    });
  }
  const store = spaceComputerStore();
  if (!store) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  return store;
}

/** Whether the caller is a person, as the server worked it out. Absent is not. */
function isPerson(context: CapabilityHandlerContext | undefined): boolean {
  return context?.caller?.kind === 'person';
}

/** The refusal for a computer this space has no record of. */
function notFound(): CapabilityToolError {
  return new CapabilityToolError({
    code: 'COMPUTER_NOT_FOUND',
    error: 'This space has no computer with that id.',
  });
}

/** `space-computers.list`: the space's computers, newest linked first. */
const listSpaceComputersCapability = defineCapability({
  id: 'space-computers.list',
  title: 'See the space’s computers',
  description:
    'The computers this space’s agents may run on: the home itself and each one linked to it, ' +
    'with the agents placed on each. An agent placed nowhere runs on the home. Newest linked ' +
    'first, a page at a time: pass `nextCursor` back as `cursor`. Unlinked ones only with ' +
    '`includeUnlinked`.',
  tier: 'observe',
  area: 'agents',
  input: SpaceComputerListInputSchema,
  output: SpaceComputerListPageSchema,
  surfaces: { http: { method: 'get', path: '/api/space-computers' } },
  invoke: async (_deps, input, context) => {
    const store = storeOf();
    const withUnlinked = input.includeUnlinked === true || input.includeUnlinked === 'true';
    const records = store.all().filter((record) => withUnlinked || record.unlinkedAt === null);
    const page = keysetPage(
      'space-computers',
      records,
      (record) => [record.linkedAt, record.id],
      { cursor: input.cursor, limit: input.limit },
      invalidCursor
    );
    const placements = store.placementsOn(page.items.map((record) => record.id));
    const person = isPerson(context);
    return {
      computers: page.items.map((record) => viewOf(record, placements, person, computerPresence())),
      nextCursor: page.nextCursor,
    };
  },
});

/** `space-computers.get`: one computer, linked or not. */
const getSpaceComputerCapability = defineCapability({
  id: 'space-computers.get',
  title: 'See one computer',
  description: 'One computer of this space by its id, linked or not, with the agents placed on it.',
  tier: 'observe',
  area: 'agents',
  input: SpaceComputerGetInputSchema,
  output: SpaceComputerViewSchema,
  surfaces: { http: { method: 'get', path: '/api/space-computers/{hostId}' } },
  invoke: async (_deps, input, context) => {
    const store = storeOf();
    const record = store.get(input.hostId);
    if (!record) throw notFound();
    return viewOf(record, store.placementsOn([record.id]), isPerson(context), computerPresence());
  },
});

/** `space-computers.rename`: a person gives a computer a new name. */
const renameSpaceComputerCapability = defineCapability({
  id: 'space-computers.rename',
  title: 'Rename a computer',
  description:
    'Give one of this space’s computers a new name. Only a person may: agents can’t change ' +
    'the computer record.',
  tier: 'act',
  area: null,
  areaNote: 'the computer record, which only a person changes; no agent renames a computer',
  input: SpaceComputerRenameInputSchema,
  output: SpaceComputerViewSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/space-computers/{hostId}',
      audience: 'person',
      callerBar: 'person',
      personCopy: {
        code: 'person_only',
        subject: 'computers',
        agent: 'Agents can’t rename a computer. A person renames it in the app.',
      },
    },
  },
  invoke: async (_deps, input, context) => {
    // The bar's own pass, never a key it let through with login off.
    if (context?.personBar?.caller !== 'person') {
      throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
    }
    const store = storeOf();
    const record = store.rename(input.hostId, input.name);
    if (!record) throw notFound();
    return viewOf(record, store.placementsOn([record.id]), true, computerPresence());
  },
});

/** The computer record's doors. */
export const spaceComputersDomain: CapabilityDomain = {
  name: 'space-computers',
  capabilities: [
    listSpaceComputersCapability,
    getSpaceComputerCapability,
    renameSpaceComputerCapability,
    ...placementDoors,
  ],
};
