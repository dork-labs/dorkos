/**
 * The gate-bypass scan's protected effects about who a person is
 * (`gate-bypass-scan.test.ts`): claiming an outside account as the operator,
 * minting or building the caller's room author, and a verified agent's binding. Its own file so the scan's list can
 * grow here without the over-limit test file growing.
 *
 * @module services/core/capabilities/__tests__/bypass-identity
 */

import { AGENT_SHELL_SEAM_EFFECTS } from './agent-shell-seam.js';
import { LINEAR_QUERY_SEAM_EFFECTS } from './linear-query-seam.js';

/** One protected effect and the production modules allowed to reach it. */
export interface ProtectedEffect {
  /** What the guard protects, in one line, for the failure message. */
  what: string;
  /** The call expression as it is written in source. */
  call: string;
  /** Paths relative to `apps/server/src`, each with why it is allowed. */
  allowed: Record<string, string>;
}

/** The identity effects, spread into the scan's list. */
export const IDENTITY_PROTECTED_EFFECTS: ProtectedEffect[] = [
  {
    what: "records that an account on another platform IS the operator, which makes DorkOS read that account's messages as the operator's own words and stop notifying anybody about them",
    // Listed the day it landed rather than the day somebody adds a second
    // caller, which is what this file's own prose asks for (DOR-1778). The
    // damage a second, ungated caller would do is quiet by construction: a
    // claim pointed at a real collaborator silences every DM and every mention
    // that person raises, and the only symptom is messages that never arrive.
    // Nothing agent-reachable may ever reach it.
    call: 'linkToOwner(',
    allowed: {
      'routes/profile.ts':
        '`profileDoorDeps`, reached only by `profile.link_identity` through registry.invoke on its REST path, which refuses an agent for being a machine, and a second person for not owning the install, before it reads an author id',
      'services/rooms/author-registry.ts':
        'the definition itself, which additionally refuses any row that is not a `platform:` one, so an agent\u2019s row cannot be claimed even by the owner',
    },
  },
  {
    what: 'mints the caller’s room author, the rooms-store row a handler acts as (ADR 261125-114705, amendment 13)',
    call: 'mintRoomAuthorPass(',
    allowed: {
      'routes/room-author-pass.ts':
        'roomAuthorPassFor — the HTTP dispatcher’s one minting site, on the room routes’ own ladder, held to agree with context.caller',
      'services/core/capabilities/context/room-author.ts': 'the definition itself',
    },
  },
  {
    what: 'builds the caller’s room author for one capability call, on the room routes’ ladder',
    call: 'roomAuthorPassFor(',
    allowed: {
      'routes/capability-dispatch.ts':
        'the HTTP dispatcher, on a capability’s own REST path only, beside the caller it minted',
      'routes/room-author-pass.ts': 'the definition itself',
    },
  },
  {
    what: 'mints a verified agent’s binding, the value a document token stays tied to (ADR 261125-114705, amendment 16)',
    call: 'mintCallerBindingPass(',
    allowed: {
      'services/core/capabilities/context/caller-binding.ts':
        'the definition itself, reached only through callerBindingPassFor, for a verified agent',
    },
  },
  {
    what: 'builds a verified agent’s binding for one capability call',
    call: 'callerBindingPassFor(',
    allowed: {
      'routes/capability-dispatch.ts':
        'the HTTP dispatcher, on a capability’s own REST path only, beside the caller it minted',
      'services/core/capabilities/context/caller-binding.ts': 'the definition itself',
    },
  },
  ...AGENT_SHELL_SEAM_EFFECTS,
  ...LINEAR_QUERY_SEAM_EFFECTS,
];
