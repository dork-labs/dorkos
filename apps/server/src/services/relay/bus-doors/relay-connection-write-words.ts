/**
 * What a chat connection's test, add, save and settings confirm refuse with (DOR-4978): the
 * hand routes' codes and sentences, kept (`routes/relay-adapter-setting-routes.ts`,
 * `routes/relay-adapter-http.ts` before the move). The bus doors' table
 * (`relay-bus-words.ts`) spreads this one in, so the mount's own table needs no line for it.
 *
 * Imports nothing but types, so the mount's refusal table can load it.
 *
 * @module services/relay/bus-doors/relay-connection-write-words
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import type { AdapterErrorCode } from '../adapter-error.js';

/**
 * The problem each adapter refusal answers with (DOR-4979): one code and one
 * fixed sentence, never the error's own message, which can name a field, a
 * value or another connection. That message goes to the log. Total by type,
 * so a new adapter code cannot reach a response without one.
 */
export const ADAPTER_PROBLEM: Readonly<
  Record<AdapterErrorCode, { readonly code: ProblemCode; readonly detail: string }>
> = {
  DUPLICATE_ID: {
    code: 'connection_id_taken',
    detail: 'A connection with that name already exists. Choose another name.',
  },
  NOT_FOUND: { code: 'not_found', detail: 'That connection doesn’t exist.' },
  UNKNOWN_TYPE: { code: 'invalid_request', detail: 'DorkOS doesn’t know that kind of connection.' },
  MULTI_INSTANCE_DENIED: {
    code: 'invalid_request',
    detail: 'This kind of connection can be added only once.',
  },
  REMOVE_BUILTIN_DENIED: {
    code: 'invalid_request',
    detail: 'A built-in connection can’t be removed. Turn it off instead.',
  },
  // A config its schema refuses — a webhook aimed at a DorkOS address among
  // them (DOR-2432). The caller's mistake; the log names which rule.
  INVALID_CONFIG: {
    code: 'invalid_request',
    detail: 'Check this connection’s settings, then save again.',
  },
  NO_AGENT_RUNTIMES: {
    code: 'internal_error',
    detail: 'DorkOS couldn’t start this connection. Restart DorkOS, then try again.',
  },
  // Saved, but its start failed: fixing the token and turning it on is the way out.
  START_FAILED: {
    code: 'connection_saved_not_started',
    detail: 'Saved, but couldn’t connect. Check the token, then turn it on.',
  },
  // What the owner confirmed no longer matches the connection (DOR-3271).
  CONFIRMATION_STALE: {
    code: 'precondition_failed',
    detail: 'This connection changed since you looked. Check it, then confirm again.',
  },
};

/** The tool code an adapter refusal is thrown with: `RELAY_ADAPTER_` and its own code. */
export const adapterRefusalCode = (code: AdapterErrorCode): string => `RELAY_ADAPTER_${code}`;

/** Every other sentence these writes refuse with, as the hand routes said it. */
export const CONNECTION_WRITE_SENTENCES = {
  /** Anything but the owner adding someone who may reach agents (DOR-4595). */
  ownerAddsListId: 'Only the owner can let someone approve or message agents here.',
  /** With no owner yet, only the person at this computer goes on (DOR-3467). */
  personHereSetting: 'Only a person can give a connection this setting.',
  personHereConfirm: 'Only a person can confirm this setting.',
  /** The marked-turn secret gate's four (`secrets/marked-turn-secret-gate.ts`). */
  markedTyped:
    "This turn followed a message DorkOS can't vouch for, so it can't enter a secret. Ask a person to enter it.",
  unidentifiedTyped:
    "DorkOS couldn't tell which agent sent this, so it can't enter a secret. Ask a person to enter it.",
  markedMoves: "A marked turn can't change a connection with saved secrets. Ask a person.",
  unidentifiedMoves:
    "An unrecognized agent can't change a connection with saved secrets. Ask a person.",
  /** What a write that failed for any other reason says. */
  testFailed: 'Couldn’t test that connection. Try again.',
  addFailed: 'Couldn’t add that connection. Try again.',
  saveFailed: 'Couldn’t save that connection. Try again.',
  confirmFailed: 'Couldn’t confirm that setting. Try again.',
} as const;

const S = CONNECTION_WRITE_SENTENCES;

/** One refusal: its code, its sentence, the others it may say, and the fields it carries. */
interface ConnectionWriteRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
  readonly extensions?: (payload: unknown) => Readonly<Record<string, unknown>> | undefined;
}

/**
 * Which settings a refused config failed on, by key, so the form can mark them; never a value.
 *
 * @param payload - What the write threw.
 */
function refusedFields(payload: unknown): Readonly<Record<string, unknown>> | undefined {
  const fields = (payload as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields) || fields.length === 0) return undefined;
  if (!fields.every((field) => typeof field === 'string')) return undefined;
  return { fields: [...fields] };
}

/** The writes' tool codes, each with the hand routes' problem code and sentence. */
export const CONNECTION_WRITE_TOOL_REFUSALS: Readonly<Record<string, ConnectionWriteRefusal>> = {
  ...Object.fromEntries(
    (Object.keys(ADAPTER_PROBLEM) as AdapterErrorCode[]).map((code) => [
      adapterRefusalCode(code),
      {
        ...ADAPTER_PROBLEM[code],
        ...(code === 'INVALID_CONFIG' ? { extensions: refusedFields } : {}),
      },
    ])
  ),
  RELAY_CONNECTION_OWNER_ADDS: { code: 'owner_only', detail: S.ownerAddsListId },
  RELAY_CONNECTION_PERSON_HERE: {
    code: 'person_only',
    detail: S.personHereSetting,
    alsoSays: [S.personHereConfirm],
  },
  RELAY_CONNECTION_MARKED_SECRET: {
    code: 'forbidden',
    detail: S.markedTyped,
    alsoSays: [S.unidentifiedTyped, S.markedMoves, S.unidentifiedMoves],
  },
  RELAY_CONNECTION_WRITE_FAILED: {
    code: 'internal_error',
    detail: S.saveFailed,
    alsoSays: [S.testFailed, S.addFailed, S.confirmFailed],
  },
};
