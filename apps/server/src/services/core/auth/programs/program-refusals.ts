/**
 * How the `program.*` capabilities refuse (DOR-5313): each a tool code an
 * agent would read over MCP, and the problem code and fixed sentence the HTTP
 * doors answer with (`routes/capability-refusals.ts`). No sentence carries a
 * key, a key's first characters or anything from the request.
 *
 * @module services/core/auth/programs/program-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import {
  PROGRAM_FILES_NEED_ALL_CHATS,
  PROGRAM_SAVED_KEY_LINE,
} from '@dorkos/shared/program-schemas';

import { CapabilityToolError } from '../../capabilities/capability-definition.js';

/** The sentences, each a fixed string. */
const PROGRAM_SENTENCES = {
  notFound: 'No program you own has that id.',
  savedKey: PROGRAM_SAVED_KEY_LINE,
  filesNeedAllChats: PROGRAM_FILES_NEED_ALL_CHATS,
  changed: 'This program changed while you were confirming. Look again, then retry.',
  noOwner: 'Set a computer password first, then make a program.',
  personOnly: 'Programs are managed in the app, in Settings.',
} as const;

/** One refusal: its problem code and its fixed sentence. */
export interface ProgramToolRefusal {
  /** The problem code. */
  readonly code: ProblemCode;
  /** The sentence sent for this refusal. */
  readonly detail: string;
}

/** The programs' entries in the refusal table, keyed by tool code. */
export const PROGRAM_TOOL_REFUSALS: Readonly<Record<string, ProgramToolRefusal>> = {
  PROGRAM_NOT_FOUND: { code: 'not_found', detail: PROGRAM_SENTENCES.notFound },
  PROGRAM_SAVED_KEY: { code: 'invalid_request', detail: PROGRAM_SENTENCES.savedKey },
  PROGRAM_FILES_NEED_ALL_CHATS: {
    code: 'invalid_request',
    detail: PROGRAM_SENTENCES.filesNeedAllChats,
  },
  PROGRAM_CHANGED: { code: 'precondition_failed', detail: PROGRAM_SENTENCES.changed },
  PROGRAM_NO_OWNER: { code: 'invalid_request', detail: PROGRAM_SENTENCES.noOwner },
  PROGRAM_PERSON_ONLY: { code: 'person_only', detail: PROGRAM_SENTENCES.personOnly },
};

/** The refusal for a program id that is not the owner's: unknown and another's alike. */
export function programNotFound(): CapabilityToolError {
  return new CapabilityToolError({ code: 'PROGRAM_NOT_FOUND', error: PROGRAM_SENTENCES.notFound });
}

/** The refusal for raising or trusting the command line's own saved key. */
export function savedKeyRefusal(): CapabilityToolError {
  return new CapabilityToolError({ code: 'PROGRAM_SAVED_KEY', error: PROGRAM_SENTENCES.savedKey });
}

/** The refusal for turning files on for a program that reads only its own chats. */
export function filesNeedAllChats(): CapabilityToolError {
  return new CapabilityToolError({
    code: 'PROGRAM_FILES_NEED_ALL_CHATS',
    error: PROGRAM_SENTENCES.filesNeedAllChats,
  });
}

/** The refusal for a confirmed change whose program changed while the sheet was up. */
export function programChanged(): CapabilityToolError {
  return new CapabilityToolError({ code: 'PROGRAM_CHANGED', error: PROGRAM_SENTENCES.changed });
}

/** The refusal for making a program before any owner account exists. */
export function noOwnerRefusal(): CapabilityToolError {
  return new CapabilityToolError({ code: 'PROGRAM_NO_OWNER', error: PROGRAM_SENTENCES.noOwner });
}

/** The refusal for a program managing programs: a key is never the person. */
export function programPersonOnly(): CapabilityToolError {
  return new CapabilityToolError({
    code: 'PROGRAM_PERSON_ONLY',
    error: PROGRAM_SENTENCES.personOnly,
  });
}
