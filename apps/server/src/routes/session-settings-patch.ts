/**
 * What a change to a chat's settings or title does on this computer: the body of
 * `PATCH /api/sessions/{sessionId}`, which is `sessions.update` on the capability mount
 * (`services/core/runtime-doors/chat-writes/chat-settings-capability.ts`, DOR-4978). The door checks the
 * chat, who may change its mode and the body first; `routes/sessions.ts` wires this in.
 *
 * @module routes/session-settings-patch
 */
import { problemBody } from '@dorkos/http-kit';
import type { UpdateSessionRequest } from '@dorkos/shared/types';
import { errorReply, logRequestError } from '../middleware/error-handler.js';
import type {
  ChatSettingsAnswer,
  ChatSettingsCaller,
  ChatSettingsControl,
} from '../services/core/runtime-doors/chat-writes/chat-settings-capability.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { boundaryRefusal } from '../lib/route-utils.js';
import { sessionRunsOnCredits } from '../services/core/cloud/credits-model-gate.js';
import { RemoteRuntimeError } from '../lib/computer/remote-runtime-error.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { getChatLinkStore } from '../services/session/fleet/chat-link-store.js';
import { runPersonModeUpdate } from '../services/core/runtime-seam/save-session-settings.js';
import {
  runPreparedDraftSettingsMutation,
  runPreparedSettingsMutation,
} from '../services/core/runtime-seam/prepared-settings-write.js';
import {
  modelGateAuthority,
  rejectUndeclaredPermissionMode,
  rejectUnknownModel,
  sessionModeAuthority,
} from './session-model-gate.js';
import {
  isPersonChatWriteRefusal,
  observePersonRoomSeat,
  observePersonChat,
  preparePersonChat,
  personChatMissing,
} from './session-person-birth.js';
import { networkModeRaise, notePersonMode } from './session-route-replies.js';
import type { SessionLocationStore } from '../services/core/runtime-seam/session-location-store.js';
import type { SessionRouteDeps } from './sessions.js';

const PREPARED_SETTINGS_RUNTIMES = new Set([
  'claude-code',
  'opencode',
  'codex',
  'doe',
  'test-mode',
  'test-mode-b',
]);

/** What the settings write reads from the running server. */
type SettingsDeps = Pick<SessionRouteDeps, 'personBirth' | 'meshCore' | 'roomSessionPlace'>;

/** A mode or model the chat's runtime can't run, in the gate's own sentence. */
function invalid(detail: string): ChatSettingsAnswer {
  return { refused: problemBody('invalid_request', { detail }) };
}

/** The settings write itself, unguarded: {@link sessionSettingsControl} answers what it throws. */
async function updateSettings(
  deps: SettingsDeps,
  personBirth: SessionLocationStore | undefined,
  sessionId: string,
  requestedCwd: string | undefined,
  settings: UpdateSessionRequest,
  caller: ChatSettingsCaller
): Promise<ChatSettingsAnswer> {
  const {
    permissionMode: requestedMode,
    model,
    effort,
    fastMode,
    title,
    runtime: runtimeHint,
    account: accountHint,
  } = settings;
  const store = personBirth ?? deps.personBirth;
  const source = store && observePersonChat(store, sessionId);
  const seat = source ? undefined : observePersonRoomSeat(sessionId, caller, deps.roomSessionPlace);
  // Anyone but a person gets the same missing chat a person-chat birth gives (DOR-1692).
  if (seat === 'refused') return { refused: personChatMissing.body };
  const roomSeat = seat;
  const prepared =
    store && source
      ? await preparePersonChat(store, sessionId, caller, source, deps.meshCore, requestedCwd)
      : undefined;
  if (prepared && 'refusal' in prepared) return { refused: prepared.refusal.body };
  const settingsSource = roomSeat ? { birth: roomSeat } : prepared?.binding;
  // A seat's place is its agent's, whatever folder the request names.
  const cwd = prepared?.cwd ?? roomSeat?.agentPath ?? (requestedCwd || DEFAULT_CWD);
  // The registration establishes who owns the draft. The normal folder
  // boundary still governs the effective place named for the settings read.
  if (prepared?.registeredAgentPath || roomSeat) {
    const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
    if (outside) return { refused: outside };
  }

  // Fail-closed by construction: an unresolvable session throws here, before
  // any check below can be skipped and before anything is written.
  //
  // Routing and ownership come out of the SAME read, because they are different
  // questions with different answers: `runtime` is where this write goes, and
  // `bound` is whether anyone has actually said so or the registry inferred it.
  // A gate that conflates the two refuses requests on a guess — see
  // {@link modelGateAuthority}. Nothing here writes ownership: that is the first
  // turn's to establish (ADR-0255), and the `runtime` hint cannot bind.
  const { runtime, bound } = await runtimeRegistry.resolveForSessionWithOwnership(sessionId, {
    allowUnbound: true,
  });
  // The wire carries any well-formed mode id, because a runtime names its own
  // modes (`PermissionModeIdSchema`). The session's runtime is the ONLY thing
  // that can say whether the id it was handed is real, so it is the authority
  // and this is the single place that asks it. Persisting an undeclared id
  // would make the settings overlay display a safety posture the runtime never
  // adopted — a codex session PATCHed to `auto` reads "Auto" everywhere while
  // it keeps running read-only. WRITE PATH ONLY: a session already persisted in
  // a now-undeclared mode still loads and runs.
  //
  // Asked of the runtime the session will run on: its bound one, else the one
  // the request names, else the inferred one. Asking the inferred claude-code
  // for a chat headed to Codex accepted `plan`, which Codex does not have, and
  // the turn then ran at the agent's level (DOR-4411).
  const modeRuntime = sessionModeAuthority(runtime, bound, runtimeHint);
  const modeError = requestedMode && rejectUndeclaredPermissionMode(modeRuntime, requestedMode);
  if (modeError) return invalid(modeError);
  // From the network a chat's mode may go down, never up (DOR-3037), judged by the same runtime.
  const raise =
    caller.fromNetwork && (await networkModeRaise(modeRuntime, sessionId, requestedMode));
  if (raise) return { refused: raise };
  // Same authority argument as the mode gate directly above, applied to the
  // model: only the runtime can say whether the id it was handed is real, and it
  // is asked HERE so every caller passes the same door.
  //
  // With one difference the mode gate does not need: WHICH runtime is asked.
  // Model ids are namespaced per runtime and overlap nowhere, so asking the
  // wrong one is a guaranteed refusal rather than a rare one — which is exactly
  // what shipped, and what {@link modelGateAuthority} exists to stop. The mode
  // gate above asks the same authority, falling back to `runtime` when the
  // session is unbound and names no runtime: there the inference can only be
  // too permissive, and the turn backstop (`clampModeToCeiling`) runs an
  // undeclared mode at the runtime's strictest, never the agent's level.
  //
  // Which MENU is the other half of the question. A session on DorkOS credits
  // may run only what credits serve on its runtime's protocol, so it is judged
  // against the service's list rather than the runtime's own (DOR-2636), and
  // that check does not degrade: nothing is stored while the list is
  // unreadable. Whether the session is on credits is the same answer its launch
  // reaches (`sessionRunsOnCredits`).
  if (model !== undefined) {
    const authority = modelGateAuthority(runtime, bound, runtimeHint);
    const onCredits = authority
      ? await sessionRunsOnCredits(authority, sessionId, {
          accountHint,
          cwd: roomSeat ? cwd : (prepared?.cwd ?? requestedCwd),
        })
      : false;
    const modelError = authority
      ? await rejectUnknownModel(authority, model, { onCredits, sessionId })
      : null;
    if (modelError) return invalid(modelError);
  }
  // Past the gate the id is one THIS runtime declares, so it is a real mode by
  // the only definition that matters — and it travels on as the runtime-declared
  // id it is, all the way into the settings store. No narrowing happens here
  // (DOR-885): each adapter reconciles the id with its own vocabulary at its own
  // edge, which is the only place that can (`requestedMode` from here on).
  // Translate client-facing session ID to backend-internal session ID (same as GET /:id).
  // After a session remap the client uses the SDK UUID directly; without this translation
  // runtime.updateSession would fail to find the session by client-facing ID.
  const internalSessionId = runtime.getInternalSessionId(sessionId) ?? sessionId;
  // updateSession no longer throws on a live mode-switch failure (ADR-0261):
  // the chosen mode is persisted and applies on the next turn, so there is no
  // 422 path — a failed live switch is not a request error.
  if (settingsSource && (bound || internalSessionId !== sessionId))
    return { refused: personChatMissing.body };
  const hasSettings =
    requestedMode !== undefined ||
    model !== undefined ||
    fastMode !== undefined ||
    (runtime.type !== 'opencode' && effort !== undefined);
  const continuation =
    !settingsSource && hasSettings && !bound && internalSessionId === sessionId
      ? getChatLinkStore()?.pendingBirth(sessionId)
      : undefined;
  if (continuation) {
    const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
    if (outside) return { refused: outside };
  }
  const firstWriteSource = settingsSource ?? (continuation ? { birth: continuation } : undefined);
  if (firstWriteSource && hasSettings && !PREPARED_SETTINGS_RUNTIMES.has(runtime.type))
    return { refused: personChatMissing.body };
  const update = () =>
    runtime.updateSession(internalSessionId, {
      permissionMode: requestedMode,
      model,
      effort,
      fastMode,
    });
  const updated = await (async () => {
    if (!firstWriteSource && requestedMode !== undefined)
      return runPersonModeUpdate(internalSessionId, requestedMode, update, () =>
        notePersonMode(sessionId, requestedMode)
      );
    if (!firstWriteSource || !hasSettings) return update();
    try {
      return 'birth' in firstWriteSource
        ? await runPreparedSettingsMutation(sessionId, firstWriteSource.birth, update)
        : await runPreparedDraftSettingsMutation(sessionId, firstWriteSource.draft, update);
    } catch (error) {
      if (isPersonChatWriteRefusal(error))
        return { updated: false, permissionModePendingUntilNextTurn: false };
      throw error;
    }
  })();
  if (!updated.updated) return { refused: problemBody('session_not_found') };
  if (!firstWriteSource) {
    const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
    if (outside) return { refused: outside };
  }

  // Persist custom title to JSONL via SDK's renameSession()
  if (title) {
    await runtime.renameSession(internalSessionId, title, cwd);
  }

  const session = await runtime.getSession(cwd, internalSessionId);
  if (session) {
    session.permissionMode = requestedMode ?? session.permissionMode;
    session.model = model ?? session.model;
    if (effort) session.effort = effort;
    if (fastMode !== undefined) session.fastMode = fastMode;
    if (title) session.title = title;
    if (!session.runtime) session.runtime = runtime.type;
  }
  // The loose fallback is still Session-shaped on the wire, so it must carry
  // the required `runtime` field (task 1.1) — resolved from the owning runtime.
  const loose = session ?? {
    id: sessionId,
    permissionMode: requestedMode,
    model,
    effort,
    runtime: runtime.type,
  };
  // ## Say when the runtime is a guess (DOR-1693)
  //
  // On a session nobody owns, `runtime` is the legacy inference —
  // `claude-code`, so that reads keep working before anything is recorded — and
  // it goes out in the same field, with the same shape, as a real binding. A
  // caller cannot tell them apart, and it can flatly contradict the `runtime`
  // hint that same request just sent. `bound` is already in hand from the
  // resolve above; throwing it away here is what made the answer an inference
  // wearing the costume of a fact.
  //
  // Unowned is not the same as new. `persistSessionRuntime` is called from the
  // interactive POST /messages path and nowhere else, so a scheduled run or a
  // room turn can go many turns with no row at all — this flag says a runtime
  // was guessed, never how much the session has done.
  //
  // A separate optional flag rather than omitting `runtime` or echoing the
  // hint: both of those change what an existing client reads, and one of them
  // would have this route report a binding the first turn has not written yet
  // (ADR-0255). This adds a field and moves nothing.
  const body = bound ? loose : { ...loose, runtimeUnbound: true as const };
  // ## A tightening the running turn never confirmed is not a 200 (DOR-1435)
  //
  // Everything above is true of what DorkOS has STORED. When the runtime could
  // not tell the turn already running about a mode the person just tightened,
  // it is not true of what that turn will do — under a mode that never asks the
  // CLI skips its approval callback entirely, so nothing on this side can put
  // the prompts back for the reply already in flight. Answering `200
  // {permissionMode:'default'}` there states a safety posture the agent has not
  // adopted, which is the one direction this product must never be confidently
  // wrong in.
  //
  // `202`, because the request was accepted and the change IS saved — it simply
  // has not taken yet, which is exactly what 202 says and what a 4xx would deny.
  // The field is what a client acts on; the status is what makes a client that
  // reads neither at least not report certainty. LOOSENING stays a plain 200:
  // an unconfirmed one costs a few extra approval prompts for the rest of one
  // turn and corrects itself on the next.
  return { body, pending: updated.permissionModePendingUntilNextTurn === true };
}

/**
 * The settings write as its door on the capability mount calls it.
 *
 * A forwarding runtime can decline a change. Unexpected errors go through the usual
 * API reply and logging path (`middleware/error-handler.ts`). The mount receives only the reply.
 *
 * @param deps - The session's live registration lookup.
 * @param personBirth - The saved folders and person allocations, when mounted.
 * @param mayReadChat - The session read guard's rule, as the turn controls read it.
 */
export function sessionSettingsControl(
  deps: SettingsDeps,
  personBirth: SessionLocationStore | undefined,
  mayReadChat: ChatSettingsControl['mayReadChat']
): ChatSettingsControl {
  return {
    mayReadChat,
    async update(chatId, cwd, settings, caller) {
      try {
        return await updateSettings(deps, personBirth, chatId, cwd, settings, caller);
      } catch (thrown) {
        // Only translate the forwarding runtime's explicit refusal, after the chat's own checks.
        if (thrown instanceof RemoteRuntimeError && thrown.code === 'REMOTE_CHAT_NOT_BOUND') {
          return {
            refused: problemBody('not_supported', {
              detail: 'You can’t change settings here for a chat running on another computer.',
            }),
          };
        }
        const err = thrown instanceof Error ? thrown : new Error('', { cause: thrown });
        logRequestError(err, 'PATCH', `/api/sessions/${chatId}`);
        return { refused: errorReply(err).body };
      }
    },
  };
}
