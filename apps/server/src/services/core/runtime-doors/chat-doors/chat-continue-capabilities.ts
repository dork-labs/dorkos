/**
 * What a person does with a chat that ran out of usage (spec `claude-account-fleet`
 * D9), as capabilities the mount serves on the paths the app always used (DOR-4978):
 *
 * | Capability                | Path                                     |
 * | ------------------------- | ---------------------------------------- |
 * | `sessions.continue`       | `POST /api/sessions/{sessionId}/continue` |
 * | `sessions.wait_for_reset` | `POST /api/sessions/{sessionId}/wait`     |
 *
 * Waiting starts no turn: it saves the plan and answers it. Where the chat could go
 * on, and cancelling a pending handoff, are `../continue-options-capability.ts`.
 *
 * ## Who may call them: exactly the hand routes' callers, in their order
 *
 * Whether the caller may read the chat (`http.sessionReadGuard`), the chat id, who the
 * caller is, under the name the member directory knows these routes by
 * (`session-continue`), the person check, and only then the body. **A person is the
 * gate**: these choices spend another account or hold a chat, and an agent's path to
 * an account is `session_start`, which the account advisor gates. Moving onto DorkOS
 * credits asks one bar more, in its own two sentences: the owner's alone, because it
 * spends the DorkOS account's money (`callerFacts.creditsChoice`, asked only then).
 *
 * The network reached both (`handler-rules`). A turn a held network request starts runs
 * at the runtime's default at most (`turn-limit`, DOR-3037). No MCP surface.
 *
 * The work runs on the computer side and is wired in by the session routes
 * ({@link setChatContinueControl}), so this front-door module imports no session code.
 *
 * @module services/core/runtime-doors/chat-doors/chat-continue-capabilities
 */
import { z } from 'zod';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import {
  ContinueSessionRequestSchema,
  ContinueSessionResponseSchema,
  LimitPlanResponseSchema,
  WaitForResetRequestSchema,
  type ContinueSessionRequest,
  type ContinueSessionResponse,
  type LimitPlan,
  type WaitForResetRequest,
} from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What the continue service refuses with, and the status the hand routes sent each on. */
const SERVICE_STATUS = {
  invalid_request: 400,
  conflict: 409,
  account_not_allowed_here: 409,
  internal_error: 500,
  temporarily_unavailable: 503,
} as const;

/** A refusal in the continue service's own words. */
export interface ContinueRefusal {
  readonly code: keyof typeof SERVICE_STATUS;
  readonly detail: string;
  /** An account that may not work here: the project by name only, never its folder, and the account. */
  readonly extensions?: { readonly projectName: string | null; readonly accountId: string | null };
}

/** What a move asks this computer for, once the caller and the body passed. */
interface ContinueAsk {
  /** The account, runtime or model chosen. */
  readonly choice: ContinueSessionRequest;
  /** The window asking, exactly as it named itself. */
  readonly clientId: string | undefined;
  /** Whether the turn it starts is held to the runtime's default. */
  readonly turnHeld: boolean;
}

/** What the two doors ask this computer: the hand routes' bodies. */
export interface ChatContinueControl {
  /**
   * Go on with the chat's work on another account or model.
   *
   * @param chatId - The chat that ran out of usage.
   * @param ask - What was chosen, and what limits the turn.
   */
  move(
    chatId: string,
    ask: ContinueAsk
  ): Promise<ContinueSessionResponse | { readonly refused: ContinueRefusal }>;
  /**
   * Wait for the account's reset.
   *
   * @param chatId - The chat that ran out of usage.
   * @param choice - Whether to go on by itself once it resets.
   */
  wait(
    chatId: string,
    choice: WaitForResetRequest
  ): Promise<{ readonly plan: LimitPlan } | { readonly refused: ContinueRefusal }>;
}

/** Set by the session routes; absent, every call says chats are not ready yet. */
let control: ChatContinueControl | undefined;

/**
 * Teach the two doors where to act.
 *
 * @param next - The doors' work; `undefined` leaves calls answering that chats are not ready.
 */
export function setChatContinueControl(next: ChatContinueControl | undefined): void {
  control = next;
}

/** The hand routes' own refusals of a caller, word for word. */
const callerRefusals = ownRefusals({
  CONTINUE_CHAT_ID_INVALID: {
    status: 400,
    code: 'invalid_request',
    detail: 'That chat id isn’t valid.',
    when: 'the chat id is not valid',
  },
  CONTINUE_PERSON_ONLY: {
    status: 403,
    code: 'person_only',
    detail: 'Only a person can move or hold a chat.',
    when: 'the caller is an agent',
  },
});
const creditsRefusals = ownRefusals({
  CREDITS_PERSON_ONLY: {
    status: 403,
    code: 'person_only',
    detail: 'Only you can move this chat onto your DorkOS credits, from the DorkOS app.',
    when: 'the move is onto DorkOS credits and the caller is not a person',
  },
  CREDITS_OWNER_ONLY: {
    status: 403,
    code: 'owner_only',
    detail: 'Only the owner of this DorkOS can move a chat onto DorkOS credits.',
    when: 'the move is onto DorkOS credits and the caller does not own this DorkOS',
  },
});

/** The continue service's refusal, carried whole to {@link serviceRefusal}. */
const CONTINUE_REFUSED = 'CONTINUE_REFUSED';

const ServiceRefusalSchema = z.object({
  problem: z.object({
    code: z.enum(
      Object.keys(SERVICE_STATUS) as [
        keyof typeof SERVICE_STATUS,
        ...(keyof typeof SERVICE_STATUS)[],
      ]
    ),
    detail: z.string().min(1).max(1_000),
    extensions: z
      .object({ projectName: z.string().nullable(), accountId: z.string().nullable() })
      .optional(),
  }),
});

/** Read a service refusal back for the mount (`httpErrors.rebuilds`). */
function serviceRefusal(payload: unknown): RebuiltRefusal | undefined {
  const read = ServiceRefusalSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { code, detail, extensions } = read.data.problem;
  return { status: SERVICE_STATUS[code], code, detail, ...(extensions && { extensions }) };
}

/** Throw the service's refusal, or hand back its answer. */
function answerOf<T extends object>(answer: T | { readonly refused: ContinueRefusal }): T {
  if (!('refused' in answer)) return answer;
  const { refused } = answer;
  throw new CapabilityToolError({
    code: CONTINUE_REFUSED,
    error: refused.detail,
    problem: refused,
  });
}

/**
 * The work, for a person naming a chat; the refusal for a bad id, for anyone else, or for a
 * server that has not wired it.
 */
function workFor(context: CapabilityHandlerContext, chatId: string): ChatContinueControl {
  if (!z.string().uuid().safeParse(chatId).success) {
    throw callerRefusals.refuse('CONTINUE_CHAT_ID_INVALID');
  }
  // Absent only off the two HTTP doors, which the registry refuses first; never read as a person.
  if (context.roomCaller?.author.kind !== 'human') {
    throw callerRefusals.refuse('CONTINUE_PERSON_ONLY');
  }
  if (!control) {
    throw new CapabilityToolError({ code: 'TURNS_UNAVAILABLE', error: SAYS.turnsNotReady });
  }
  return control;
}

/** What both doors share. */
const DOOR = {
  tier: 'act',
  area: null,
  areaNote: 'a person’s own choice of account for a chat; an agent is refused',
  network: 'handler-rules',
} as const;

/** The checks before the body, in the hand routes' order. */
const DOOR_HTTP = {
  method: 'post',
  stability: 'stable',
  sessionReadGuard: 'sessionId',
  roomCaller: 'after-input',
  roomCallerDoor: 'session-continue',
  bodyField: 'request',
} as const;

/** The chat id as the path carries it: checked by the handler, so a bad body keeps its own answer. */
const ChatIdField = z.string().describe('The chat that ran out of usage.');

const FAILED = { description: '`internal_error`: it failed, and nothing was changed.' };
const FLOW_GONE = {
  description:
    '`temporarily_unavailable`: the account advisor holds the chat and could not be ' +
    'reached, so nothing changed.',
};

const continueCapability = defineCapability({
  ...DOOR,
  id: 'sessions.continue',
  title: 'Continue a chat that ran out of usage, on another account or model',
  description:
    'With `account`, the work carries over to a new chat on that account, in the same ' +
    'folder, starting where the old one stopped. The answer names the new chat, and a second ' +
    'call for the same limit names the same one. `runtime` moves it to another runtime, only ' +
    'when the account advisor offered that account; it never gets more permission than the ' +
    'old chat had. With only `model`, the same chat switches and goes on. When the advisor ' +
    'holds the chat, the answer has no `sessionId` until the new chat exists. Only a person: ' +
    'an agent is refused, and moving onto DorkOS credits is the owner’s alone.',
  input: z.object({
    sessionId: ChatIdField,
    // The body as it arrives: read through its schema after the caller checks.
    request: z.unknown().optional().describe('The account, or the model, to continue on.'),
  }),
  httpBody: ContinueSessionRequestSchema,
  output: ContinueSessionResponseSchema,
  surfaces: {
    http: {
      ...DOOR_HTTP,
      path: '/api/sessions/{sessionId}/continue',
      success: 202,
      callerFacts: ['clientIdAsSent', 'creditsChoice'],
    },
  },
  httpErrors: {
    400: {
      says: callerRefusals.httpErrors[400]?.says,
      description:
        '`invalid_request`: the chat id is not valid, the body failed its checks, it names ' +
        'neither an account nor a model, or it names one that is not on offer.',
    },
    403: {
      description:
        '`person_only`: the caller is an agent, or the move is onto DorkOS credits and the ' +
        'caller is not a person. `owner_only`: the move is onto DorkOS credits and the caller ' +
        'does not own this DorkOS.',
      says: {
        ...callerRefusals.httpErrors[403]?.says,
        ...creditsRefusals.httpErrors[403]?.says,
      },
    },
    409: {
      description:
        '`conflict`: the chat has not run out of usage, is working, or can only wait. ' +
        '`account_not_allowed_here`: the account may not work in the chat’s project, with ' +
        '`projectName` and `accountId`.',
      rebuilds: { [CONTINUE_REFUSED]: serviceRefusal },
    },
    500: FAILED,
    503: FLOW_GONE,
  },
  invoke: async (_deps, input, context) => {
    const work = workFor(context, input.sessionId);
    const choice = ContinueSessionRequestSchema.parse(
      input.request === undefined ? {} : input.request
    );
    // Moving onto DorkOS credits spends the account's money, so it is the
    // owner's call alone, like every other credits choice (DOR-2652).
    if (choice.account === CREDITS_ACCOUNT_ID) {
      const bar = context.request?.callerFacts?.creditsChoice;
      // A call that cannot say who asked is nobody's to pay for.
      const refusal = bar ? bar.refusal() : 'person_only';
      if (refusal !== null) {
        throw creditsRefusals.refuse(
          refusal === 'owner_only' ? 'CREDITS_OWNER_ONLY' : 'CREDITS_PERSON_ONLY'
        );
      }
    }
    return answerOf(
      await work.move(input.sessionId, {
        choice,
        clientId: context.request?.callerFacts?.clientIdAsSent,
        // A call that carries no answer about where it came from is held.
        turnHeld: context.request?.networkTurnHeld !== false,
      })
    );
  },
});

const waitCapability = defineCapability({
  ...DOOR,
  id: 'sessions.wait_for_reset',
  title: 'Wait for the account to reset',
  description:
    'The chat’s plan becomes `waiting` until its account’s usage resets. `autoResume` goes on ' +
    'by itself once the reset is confirmed, and is allowed only for a chat that started here. ' +
    'Left out, it follows the account advisor’s own choice, else it is off. Starts no turn. ' +
    'Only a person: an agent is refused.',
  input: z.object({
    sessionId: ChatIdField,
    // The body as it arrives: read through its schema after the caller checks.
    request: z.unknown().optional().describe('Whether to go on by itself once it resets.'),
  }),
  httpBody: WaitForResetRequestSchema,
  output: LimitPlanResponseSchema,
  surfaces: { http: { ...DOOR_HTTP, path: '/api/sessions/{sessionId}/wait' } },
  httpErrors: {
    ...callerRefusals.httpErrors,
    400: {
      says: callerRefusals.httpErrors[400]?.says,
      description:
        '`invalid_request`: the chat id is not valid, the body failed its checks, or ' +
        '`autoResume` was asked for a chat that can only wait.',
    },
    409: {
      description:
        '`conflict`: the chat has not run out of usage, or its work already moved or is moving.',
      rebuilds: { [CONTINUE_REFUSED]: serviceRefusal },
    },
    500: FAILED,
    503: FLOW_GONE,
  },
  invoke: async (_deps, input, context) => {
    const work = workFor(context, input.sessionId);
    const choice = WaitForResetRequestSchema.parse(
      input.request === undefined ? {} : input.request
    );
    return answerOf(await work.wait(input.sessionId, choice));
  },
});

/** Both doors on the capability mount, joined to the window doors' domain. */
export const chatContinueCapabilities: readonly CapabilityDefinition[] = [
  continueCapability,
  waitCapability,
];
