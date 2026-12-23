/**
 * MCP tools that start sessions. Today one: `session_start`, which lets an agent
 * start a new session, optionally on a named account (spec
 * `claude-account-fleet` D5).
 *
 * The handler only: the `chat.start_spin_off` capability
 * (`core/operator/agent-tools/start-spin-off-capability.ts`) lists the tool on
 * both MCP servers and gates it under this same name (C9b), and the work queue
 * starts its chats through the same handler.
 *
 * ## What an agent can and cannot get from it
 *
 * - **Only itself.** The session runs as the calling agent: `agentPath`, when
 *   given, must be the caller's own home, and a folder that is another agent's
 *   home (or inside one) is refused. A caller DorkOS cannot name as a registered
 *   agent is refused outright. Otherwise an agent could start work as DorkBot or
 *   as another agent, with that agent's permissions and its account.
 * - **Never above the calling chat's own level** (spec
 *   `inherited-start-permission`). The session is launched with the
 *   `agent-launch` origin, which seeds no trust stop of the operator's; its
 *   power is the permission mode this tool grants, and that mode may be the
 *   calling chat's own or lower, never higher. The ceiling is the calling chat's
 *   LIVE mode, read by the server at call time (its stored row when the live
 *   session is gone, the runtime's default when neither is known), never
 *   anything in the tool's input. A caller with no chat — the external `/mcp`
 *   server, an agent token — has no level to inherit and is held to
 *   `acceptEdits`. Leaving `permissionMode` out means "the same as me" for
 *   every level but Full autonomy, which is granted only when named, so the
 *   person approving the call sees it; a mode above the ceiling is refused,
 *   never quietly lowered. Full autonomy also needs the person's standing
 *   acknowledgement. Auto needs a caller at Auto or Full autonomy, and an Auto
 *   the caller's model cannot do counts as Default.
 * - **No account the operator has not opened to agents.** A named account is
 *   checked by `checkAccountLaunch`: the account advisor (the Flow extension)
 *   decides when one is registered, though never the main sign-in unless the
 *   person lets agents use it; otherwise core's own opt-in rule does
 *   (DOR-5033): only an account a person let agents pick in Settings, and never
 *   the main sign-in, DorkOS credits, or an account kept out of automatic moves.
 *   Leaving it out walks the usual ladder, exactly as a person's launch does.
 * - **No pile-up.** Every launch counts against `runtimes.maxAgentChats` in the
 *   launch service, released when its turn settles.
 * - **No way around an extension's limits.** The new chat records who started
 *   it (`session_started_by`, spec `flow-multiproject` §7.7): the calling chat,
 *   with an optional `reason`, and the extension at the root of the calling
 *   chat's chain. A chat started from an extension's chat counts against that
 *   extension's start limits, and a start past them is refused.
 *
 * @module services/conversations/chat-messages/spin-off/session-tools
 */
import type { StartServices } from './start-services.js';
import { discardUnstartedSession, stampStartMessage } from './session-start-setup.js';
import { claimSpinOff } from '../../claims/work-claim-start.js';
import { getWorkClaims } from '../../claims/work-claim-current.js';
import { getSpinOffStartup, startSpinOffTurn } from '../startup/spin-off-startup.js';
import { ulid } from 'ulidx';
import { SEED_CONTEXT_MAX_LENGTH } from '@dorkos/shared/schemas';
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import { chatRefMarkdownLink, sessionPath } from '@dorkos/shared/session-link';
import { nameStartedChat, startedChatTitle } from '../../../session/launch/started-chat-title.js';
import { reserveChatStart } from './session-start-reserve.js';
import { getChatMessageService, getRoomSeatReports } from '../chat-message-current.js';
import { spinOffBriefing } from '../chat-report-back.js';
import { rememberedChatTitle } from '../../../session/origin/started-by-origin-overlay.js';
import { type SessionStartArgs, type SessionStartResult } from './input.js';
import { jsonContent, type AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { startCarriesWords } from './facts.js';
import {
  askToStartClean,
  launchBoundOf,
  spendStartClean,
  spinOffCard,
} from './spin-off-clearing.js';
import {
  checkedStart,
  refuse,
  type SessionStartCallerResolver,
} from './session-start-preflight.js';

export type { SessionStartCallerResolver } from './session-start-preflight.js';

/**
 * Handler factory for `session_start`.
 *
 * Every check runs before anything is written, in this order: the caller, the
 * folder, the agent, the runtime, the account (and its policy), the launch cap,
 * the permission level (and the Full autonomy acknowledgement). Only then does
 * the new session's settings row take the model, effort and granted mode, and
 * the launch service start the turn. A launch that is refused
 * after that, throws, or is not accepted has its row removed again.
 *
 * @param services - The live services supplied by startup.
 * @param deps - Shared MCP tool dependencies (Mesh, Activity).
 * @param resolveCaller - Who is calling.
 * @param checkAccount - Whether the named account may launch. An agent naming one
 *   needs the account policy's yes; the work queue picks from core's own ranking
 *   instead, as a room seat's move does. The launch service still applies the
 *   account's project rules either way.
 */
function createSessionStartHandler(
  services: StartServices,
  deps: Pick<AgentToolDeps, 'meshCore' | 'activityService' | 'taskStore'>,
  resolveCaller?: SessionStartCallerResolver,
  checkAccount: StartServices['checkAccountLaunch'] = services.checkAccountLaunch
) {
  return async (args: SessionStartArgs) => {
    const checked = await checkedStart(services, deps, args, resolveCaller, checkAccount);
    if ('content' in checked) return checked;
    const {
      caller,
      launcher,
      cwd,
      agentPath,
      runtimeType,
      runtime,
      account,
      markedCeiling,
      sessionId,
      permission,
      settings,
    } = checked;
    if (caller.preparation) {
      if (
        caller.chat ||
        caller.unattended ||
        args.claim ||
        args.startAnyway ||
        (runtimeType !== 'codex' && runtimeType !== 'opencode')
      ) {
        return refuse('This chat cannot be prepared.', 'PREPARATION_UNAVAILABLE');
      }
      const { prompt, seedContext, ...options } = args;
      const askedByRef = dorkReferenceOrNull('agent', caller.id);
      const id = caller.preparation.accept(
        {
          settings,
          review: { mode: permission.mode, byPerson: caller.preparation.byPerson, options },
          start: {
            cwd,
            runtime: runtimeType,
            origin: { kind: 'agent-launch' },
            tier: 'owner',
            content: prompt,
            ...(seedContext ? { seedContext } : {}),
            ...(askedByRef ? { askedByRef } : {}),
            ...(account ? { accountHint: account.id } : {}),
            ...markedCeiling,
          },
        },
        caller.id
      );
      return id
        ? jsonContent({ sessionId: id })
        : refuse('This chat could not be prepared.', 'PREPARATION_UNAVAILABLE');
    }

    // Who started it, and the start limits of the extension at the root of the
    // calling chat's chain: asked before the settings write, so a refused start
    // leaves nothing behind.
    // Reports go back to a chat that can take chat messages, and to an agent's
    // seat in a room, which a report wakes with a turn of its own (DOR-3488).
    // A scheduled run or a bridged chat takes neither, so its spin-offs are
    // never promised one (spec `spin-off-chats` §5). A seat's old chat, reopened
    // after the seat moved, takes them as any chat does: a spin-off started there
    // now is after the move, so its reports come to that chat, never the seat
    // (`takesReportsAsChat`, DOR-3753).
    const parentChatId = caller.chat?.sessionId ?? null;
    const parentTakesMessages =
      parentChatId !== null && ((await getChatMessageService()?.canReceive(parentChatId)) ?? false);
    const parentIsRoomSeat =
      parentChatId !== null &&
      !parentTakesMessages &&
      getRoomSeatReports()?.holdsSeat(parentChatId) === true;
    const reportBack = args.reportBack !== 'off' && (parentTakesMessages || parentIsRoomSeat);
    if (caller.assertCurrent) await caller.assertCurrent();
    const claimed = reserveChatStart(services, {
      sessionId,
      parentSessionId: parentChatId,
      reason: args.reason,
      permission,
      reportBack,
      taskStore: deps.taskStore,
      unattended: caller.unattended,
    });
    if (!claimed.ok) return refuse(claimed.message, 'START_LIMIT');
    const reservation = claimed.reservation;
    // The work it takes on, named or read off the brief, claimed before launch. Held by another
    // chat of this agent, that chat comes back instead, or a refusal (DOR-4019, DOR-3690).
    const claim = await claimSpinOff(
      { args, agentId: caller.id, agentPath, callerSessionId: parentChatId, sessionId },
      reservation
    );
    if (!('birth' in claim)) {
      return claim.running ? jsonContent(claim.running) : refuse(claim.refusal, 'CLAIMED');
    }
    // A spin-off is told who started it and how it reports back (spec
    // `spin-off-chats` §5), ahead of whatever background the starter gave.
    const briefing = caller.chat?.sessionId
      ? spinOffBriefing({
          parentChatId: caller.chat.sessionId,
          // A chat a person cleared had its title set by its launcher, which nobody saw: never quoted.
          parentTitle: services.chatWasCleared(caller.chat.sessionId)
            ? null
            : rememberedChatTitle(caller.chat.sessionId),
          parentAgentName: caller.label,
          reportBack,
          parentTakesMessages,
          parentIsRoomSeat,
        })
      : null;
    // The starter's own background is never cut: the briefing gives way first
    // when the two would pass the cap together.
    const own = args.seedContext ?? '';
    const room = SEED_CONTEXT_MAX_LENGTH - own.length - (own ? 2 : 0);
    const lead = briefing && room > 0 ? briefing.slice(0, room) : null;
    const seed = [lead, own].filter((p): p is string => Boolean(p));
    // Exactly what the new chat is given, which is what a card shows and binds (Security M4).
    const seedContext = seed.join('\n\n');
    // A launch only its launcher's carried mark marks asks a person first, once, holding the call
    // while they read the brief: a yes starts it unmarked, anything else marked, as before.
    const held = await askToStartClean(services, {
      caller,
      marked: markedCeiling,
      chat: sessionId,
      binding: {
        launcher: parentChatId ?? '',
        agentPath,
        brief: args.prompt,
        seed: seedContext,
        cwd,
        account: account?.id ?? null,
        model: settings.model ?? null,
        mode: settings.permissionMode,
      },
    });
    const card = held ? spinOffCard(services, held, { sessionId, agentPath }) : undefined;
    // Stopped while a person read the card: the launch ends, with nothing started.
    if (card && caller.signal?.aborted) {
      card.settle('not-started');
      reservation?.cancel();
      getWorkClaims()?.releaseSession(sessionId, 'the chat never started');
      return refuse('The chat was stopped before the new chat started.', 'STOPPED');
    }
    const startup = getSpinOffStartup();
    // Widened from the UUID type: the runtime's canonical id need not be one.
    let startupId: string = sessionId;
    if (parentChatId) startup?.watch(sessionId, agentPath, services.marksForTurn(markedCeiling));
    // What the pre-launch picker saves, saved the same way: an unbound settings
    // row the first send reads and the binding write fills around. Only the row:
    // no runtime holds an in-memory session for this id until the send. The
    // granted mode is always written, so the level the result states is exactly
    // the level the chat runs at, whatever a default would otherwise seed.
    try {
      await services.runtimeRegistry.saveSessionSettings(sessionId, settings, claim.birth);
    } catch (err) {
      card?.settle('not-started');
      startup?.forget(startupId);
      reservation?.cancel();
      getWorkClaims()?.releaseSession(sessionId, 'the chat never started');
      throw err;
    }

    // The first message carries who sent it, like any chat message (spec
    // `spin-off-chats` §1): the new chat's agent reads it as a teammate's, and
    // the app shows "From <agent> · <chat>". Only from a calling chat: the
    // external server has no chat to name.
    // The first message's id is its run's (a ULID): the turn port names the run by it.
    const messageId = ulid();
    let firstMessage: Awaited<ReturnType<typeof stampStartMessage>>;
    try {
      firstMessage = await stampStartMessage(
        parentChatId ? { sessionId: parentChatId, agentPath } : null,
        sessionId,
        args.prompt,
        messageId
      );
    } catch (err) {
      card?.settle('not-started');
      startup?.forget(startupId);
      reservation?.cancel();
      await discardUnstartedSession(services, sessionId);
      throw err;
    }
    const settleStamp = firstMessage.settle;

    // The chat's title: the agent's own, else one from its reason, never from
    // the brief (DOR-2824). Set once the launch is accepted; see below.
    const title = startedChatTitle(args.title, args.reason, caller.label);
    let lastTitleTry: (() => void) | null = null;

    // A starter whose chat read outside words hands them on (DOR-4029): the new chat's turn is
    // noted as one that read them before it runs, so memory, the browser and the narrowing gate
    // hold it back as they would the starter. Read once, from server-bound state; noted right
    // before the hand-over, unless a person's yes cleared the launch.
    const carriesWords = startCarriesWords(services, caller);
    let cleared: boolean | undefined;

    // Who asked: the calling chat, else (the external server) the agent itself.
    const askedByRef = parentChatId
      ? dorkReferenceOrNull('chat', parentChatId)
      : dorkReferenceOrNull('agent', caller.id);

    // Through the turn port (T6): a full machine makes it wait for a slot, with
    // its place, rather than refusing it. Its power is already the granted mode;
    // a starter whose turn read an outsider's words passes that on, so the new
    // session's turn is recorded as one that read them too (spec
    // `trusted-by-default-flip` §4.7).
    let answer: Awaited<ReturnType<typeof startSpinOffTurn>>;
    try {
      const launch = {
        sessionId,
        agentId: caller.id,
        cwd,
        content: firstMessage.content,
        origin: { kind: 'agent-launch' as const },
        tier: 'owner' as const,
        launcher,
        runtime: runtimeType,
        ...(account ? { accountHint: account.id } : {}),
        ...(seedContext ? { seedContext } : {}),
        ...(askedByRef ? { askedByRef } : {}),
      };
      // The yes is spent against what launches, read again here: the settings row as stored,
      // and the folder, account, brief and background handed over. Anything else voids it.
      const stored = held
        ? await services.runtimeRegistry.getSessionSettings(sessionId).catch(() => null)
        : null;
      // The account folder whose own instruction files the new chat loads, when on Claude Code.
      const claudeRoot = held
        ? await services
            .launchClaudeRoot(runtimeType, launch.cwd, launch.accountHint)
            .catch(() => null)
        : undefined;
      const outcome = spendStartClean(
        services,
        held,
        stored && parentChatId
          ? {
              launcher: parentChatId,
              agentPath,
              brief: args.prompt,
              seed: launch.seedContext ?? '',
              cwd: launch.cwd,
              account: launch.accountHint ?? null,
              model: stored.model ?? null,
              mode: stored.permissionMode ?? null,
            }
          : undefined,
        claudeRoot,
        sessionId
      );
      cleared = outcome === 'cleared';
      // How it starts, on its row before the hand-over (a cleared one before its yes was spent).
      if (!cleared) {
        const mark = carriesWords || markedCeiling.carriedMarks ? 'carried' : 'clean';
        services.recordSpinOffStart(sessionId, mark);
      }
      // On the record before the hand-over, so a restart while it waits still finds it (§ Must).
      if (outcome) card?.settle(outcome);
      if (carriesWords && !cleared) services.noteRoomTurnWords(sessionId, true);
      if (cleared && parentChatId)
        services.noteClearedSpinOff(sessionId, parentChatId, claudeRoot ?? undefined);
      const carried = launchBoundOf(markedCeiling, cleared);
      if (caller.assertCurrent) await caller.assertCurrent();
      // Its record names the start a spin-off when only its launcher's mark marks it, and a
      // cleared one when a person's yes cleared it.
      if (card || markedCeiling.carriedMarks) services.noteSpinOffLaunch(messageId, card);
      answer = await startSpinOffTurn(
        {
          ...launch,
          ...carried,
          ...(caller.permissionCeiling ? { permissionCeiling: caller.permissionCeiling } : {}),
        },
        {
          runId: messageId,
          onSettled: (outcome, refusal) => {
            if (outcome === 'failed') {
              startup?.noteFailure(
                startupId,
                refusal ?? 'The runtime ended before its first turn started.'
              );
              getWorkClaims()?.releaseSession(startupId, 'the chat never started');
            }
            reservation?.settle();
            lastTitleTry?.();
          },
        }
      );
    } catch (err) {
      card?.settle('not-started');
      startup?.forget(startupId);
      reservation?.cancel();
      settleStamp(null);
      await discardUnstartedSession(services, sessionId, messageId);
      throw err;
    }
    if (!answer || answer.kind === 'refused') {
      card?.settle('not-started');
      startup?.forget(startupId);
      reservation?.cancel();
      settleStamp(null);
      await discardUnstartedSession(services, sessionId, messageId);
      if (!answer) return refuse('DorkOS is still starting. Try again in a moment.', 'NOT_STARTED');
      // The launch ladder's account refusal (the unnamed path: the agent's or
      // the default account may not work in this project) reads like the
      // named one above (spec `flow-multiproject` §8.4).
      const code = answer.refusal?.code ?? answer.reason;
      return refuse(
        answer.refusal?.message ?? 'The session could not be started.',
        code === 'ACCOUNT_NOT_ALLOWED' ? 'ACCOUNT_REFUSED' : code
      );
    }

    const canonicalId =
      (answer.kind === 'handed' ? answer.receipt?.canonicalId : undefined) ?? sessionId;
    startup?.rekey(sessionId, canonicalId);
    startupId = canonicalId;
    // Under the id the chat settled on too; a later rename is carried by `aliasTurnLevel`.
    if (carriesWords && !cleared && canonicalId !== sessionId) {
      services.noteRoomTurnWords(canonicalId, true);
    }
    // Cleared under the id it settled on as well, in memory and on the record a restart reads.
    if (cleared && canonicalId !== sessionId) services.aliasClearedSpinOff(sessionId, canonicalId);
    settleStamp(canonicalId);
    if (canonicalId !== sessionId) reservation?.rekey(canonicalId);
    getWorkClaims()?.rekey(sessionId, canonicalId);
    lastTitleTry = nameStartedChat({
      sessionId: canonicalId,
      rename: () =>
        runtime.renameSession(runtime.getInternalSessionId(canonicalId) ?? canonicalId, title, cwd),
    });
    const accountName = account ? (account.label ?? account.id) : null;
    void deps.activityService?.emit({
      actorType: 'agent',
      actorLabel: caller.label,
      actorId: caller.agentPath,
      category: 'agent',
      eventType: 'agent.session_started',
      resourceType: 'session',
      resourceId: canonicalId,
      resourceLabel: title,
      summary: accountName
        ? `Started "${title}" in ${cwd} on the account ${accountName}`
        : `Started "${title}" in ${cwd}`,
      linkPath: sessionPath({ session: canonicalId }),
      metadata: {
        cwd,
        runtime: runtimeType,
        account: account?.id ?? null,
        permissionMode: permission.mode,
      },
    });
    const body: SessionStartResult = {
      sessionId: canonicalId,
      title,
      link: chatRefMarkdownLink(canonicalId, title),
      ref: dorkReferenceOrNull('chat', canonicalId),
      runtime: runtimeType,
      account: account ? { id: account.id, label: account.label } : null,
      permission,
      // Its first turn waits for a free slot when the machine is full, with its place.
      ...(answer.kind === 'waiting'
        ? {
            status: 'waiting' as const,
            waiting: { reason: answer.waitReason ?? null, place: answer.queuePosition },
          }
        : { status: 'started' as const }),
    };
    return jsonContent(body);
  };
}

/** The spin-off tool's callable after startup and caller selection. */
export type SessionStartHandler = ReturnType<typeof createSessionStartHandler>;

/** Bind the spin-off handler to startup's services. */
export function bindSessionStart(services: StartServices) {
  return { createSessionStartHandler: createSessionStartHandler.bind(null, services) };
}
