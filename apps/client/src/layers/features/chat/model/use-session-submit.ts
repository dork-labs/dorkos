/**
 * Submission and stop logic for a single chat session under the trigger-only
 * POST contract (spec chat-stream-reconnection, Phase 5 / DOR-74).
 *
 * `POST /sessions/:id/messages` is now a `202` trigger that resolves to the
 * SDK-canonical session id; the turn itself streams over the durable `/events`
 * stream (snapshot → replay → live) consumed by the shared {@link streamManager}
 * → per-session stream store. This hook therefore:
 *
 * 1. Holds the just-sent message as an OPTIMISTIC user message in the stream
 *    store (the `/events` contract carries no user-message event, and the
 *    snapshot predates the send), so it renders immediately.
 * 2. Ensures the durable stream is attached to the target session BEFORE the
 *    POST (subscribe-first), then triggers the turn.
 * 3. On a canonical-id rekey (create-on-first-message), re-targets the durable
 *    stream, rewrites the URL in place, and moves the optimistic message +
 *    optimistic session-cache entry to the canonical id.
 *
 * Turn-end reconciliation (reload canonical history, clear the optimistic
 * message) lives in {@link useTurnEndReconcile}, keyed off the stream store's
 * streaming→idle transition.
 *
 * @module features/chat/model/use-session-submit
 */
import { useCallback, useEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { Session } from '@dorkos/shared/types';
import type { Transport } from '@dorkos/shared/transport';
import type {
  InterruptSessionResponse,
  MessageDisposition,
  PackageCommandRetryInput,
  QueuedMessage,
} from '@dorkos/shared/schemas';
import type { ClientContext } from '@dorkos/shared/additional-context';
import { useTransport, useAppStore, useAgentBirthStore } from '@/layers/shared/model';
import { TIMING, buildUiStateSnapshot, prepareUiStateForSend } from '@/layers/shared/lib';
import { streamManager } from '@/layers/shared/lib/transport';
import {
  insertOptimisticSession,
  showRetryAccount,
  useSessionListStore,
  useSessionStreamStore,
  useSessionStartMode,
  sessionKeys,
  getSessionRouteContext,
  setSessionRouteContext,
  useSessionChatStore,
} from '@/layers/entities/session';
import { useRuntimeCapabilities } from '@/layers/entities/runtime';
import { useInteractionStore } from '@/layers/entities/interactions';
import { carryInteractionForward } from '../lib/carry-interaction-forward';
import { clearComposerOnConfirmed } from '../lib/clear-composer-on-confirmed';
import {
  prepareInstalledCommandRetry,
  prepareInstalledCommandSend,
} from '../lib/installed-command-send';
import { sequenceEnqueue } from '../lib/enqueue-sequencer';
import { usePrepareSessionSend } from './messaging/use-prepare-session-send';
import type { SessionStoreActions } from './use-session-store-actions';
import type { NativeCommandResult } from './native-commands';
import type { ChatSessionOptions, ChatStatus, TransportErrorInfo } from './chat-types';

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

/** Options for the trigger POST — the `Transport.postMessage` options parameter. */
type PostMessageOptions = NonNullable<Parameters<Transport['postMessage']>[3]>;
type SubmitOptions = {
  cwd?: string;
  clearInput?: boolean;
  packageCommand?: PackageCommandRetryInput;
};

/**
 * Sessions whose creating send has not been accepted yet (DOR-2712).
 *
 * The server answers 404 to an id it does not know unless the send says
 * `create: true`. The list cache cannot answer "is this still new?" once the
 * first send ran: it gains a placeholder row the moment the send starts. So a
 * retry after a failed first send, or a second message sent before the first
 * one's 202, would otherwise go out without `create` and be refused. An id
 * stays here until a send for it is accepted.
 */
const unacceptedCreates = new Set<string>();

/**
 * What a Stop concluded — the runtime's own receipt plus the queue it cleared.
 *
 * The receipt replaced an `ok` boolean whose own TSDoc had to spend a paragraph
 * explaining that `false` "covers two different server-side cases the client
 * cannot tell apart from here". It can now: see `stop-copy.ts` for what each of
 * the five endings says and whether the button comes back.
 */
export interface StopOutcome extends Omit<InterruptSessionResponse, 'cancelledQueued'> {
  /** Queued messages the server removed, head first — restore these to the composer. */
  cancelled: QueuedMessage[];
}

interface UseSessionSubmitParams {
  sessionId: string | null;
  input: string;
  status: ChatStatus;
  transport: ReturnType<typeof useTransport>;
  queryClient: QueryClient;
  selectedCwd: string | null;
  // Option callbacks from ChatSessionOptions
  onSessionIdChangeReplace: ChatSessionOptions['onSessionIdChangeReplace'];
  transformContent: ChatSessionOptions['transformContent'];
  /** Launch-time runtime selection (`?runtime=`) — see {@link ChatSessionOptions.launchRuntime}. */
  launchRuntime: ChatSessionOptions['launchRuntime'];
  /** Exact registered agent path to persist on a newly created session. */
  agentPath?: ChatSessionOptions['agentPath'];
  /** Whether the exact registered-agent lookup is still pending. */
  agentLookupPending?: ChatSessionOptions['agentLookupPending'];
  /** Whether the exact registered-agent lookup failed for the selected directory. */
  agentLookupFailed?: ChatSessionOptions['agentLookupFailed'];
  /**
   * Launch-time Claude Code billing selection: a registry id
   * (`runtimes.claudeCode.accounts[].id`) the status bar is holding for this
   * session, or `null`/`undefined` for no hint. Sent as `account` on the
   * session-creating first message ONLY — after launch the account is a fact on
   * disk (ADR 260801-204127), so a later send carrying it would ask for
   * something impossible and the server would warn and ignore it. Absent means
   * the server's ladder decides (the agent's account, then the default).
   */
  launchAccount?: string | null;
  /** Background for this turn — see {@link ChatSessionOptions.takeSeedContext}. */
  takeSeedContext: ChatSessionOptions['takeSeedContext'];
  // Store setters (sourced from useSessionStoreActions)
  setInput: SessionStoreActions['setInput'];
  setError: SessionStoreActions['setError'];
  /**
   * Native (client-side) command interceptor. Returns a {@link NativeCommandResult}:
   * `handled` is true when `content` was a registered DorkOS command (the runtime
   * send is then skipped — it must never reach the model), and `ran` reports
   * whether it performed its action (so a rejected command keeps the composer text).
   */
  tryNativeCommand: (content: string) => NativeCommandResult;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * The server's refusal code, and the agent it names, when a send was refused
 * for a reason the app can act on (`agent_paused` offers Resume, spec
 * `audit-trail` PR5). Empty for any other failure.
 */
function refusalOf(err: unknown): Pick<TransportErrorInfo, 'code' | 'agentId'> {
  const failure = err as { code?: unknown; body?: { agentId?: unknown } } | null;
  const code = typeof failure?.code === 'string' ? failure.code : undefined;
  const agentId = failure?.body?.agentId;
  return {
    ...(code ? { code } : {}),
    ...(typeof agentId === 'string' ? { agentId } : {}),
  };
}

/**
 * Submission and stop callbacks for a chat session (trigger-only POST → `/events`).
 *
 * @returns Stable callbacks for the UI layer.
 */
export function useSessionSubmit({
  sessionId,
  input,
  status,
  transport,
  queryClient,
  selectedCwd,
  onSessionIdChangeReplace,
  transformContent,
  launchRuntime,
  agentPath,
  agentLookupPending,
  agentLookupFailed,
  launchAccount,
  takeSeedContext,
  setInput,
  setError,
  tryNativeCommand,
}: UseSessionSubmitParams) {
  // Refs to avoid stale closures inside the async submit callback.
  const selectedCwdRef = useRef(selectedCwd);
  // ChatPanel reads URL-first through useDirectoryState. That hook's store sync
  // settles during the launch prompt's required seed-and-rerender step, before
  // its separate auto-send effect can submit; the cached-agent panel regression
  // pins this ordering without relying on a network wait.
  useEffect(() => {
    selectedCwdRef.current = selectedCwd;
  }, [selectedCwd]);

  const launchRuntimeRef = useRef(launchRuntime);
  useEffect(() => {
    launchRuntimeRef.current = launchRuntime;
  }, [launchRuntime]);

  const launchAccountRef = useRef(launchAccount);
  useEffect(() => {
    launchAccountRef.current = launchAccount;
  }, [launchAccount]);

  // Server default runtime — seeds the optimistic sidebar row when no launch
  // selection exists. Static for the server's lifetime (staleTime: Infinity).
  const { data: capabilitiesData } = useRuntimeCapabilities();
  const defaultRuntimeRef = useRef<string | undefined>(capabilitiesData?.defaultRuntime);
  useEffect(() => {
    defaultRuntimeRef.current = capabilitiesData?.defaultRuntime;
  }, [capabilitiesData?.defaultRuntime]);

  // The power level this conversation will actually run its first turn at, for
  // the optimistic row below. Read HERE, before the send, because the row is
  // inserted inside the callback and the hook stops answering the instant that
  // insert makes the session a listed one.
  //
  // Resolved against the launch selection, falling back — inside the hook — to
  // the same server-default runtime `defaultRuntimeRef` holds, so the row's
  // mode and the row's runtime mark are two facts about ONE runtime.
  const startMode = useSessionStartMode(sessionId, launchRuntime);
  const startModeRef = useRef(startMode.mode);
  useEffect(() => {
    startModeRef.current = startMode.mode;
  }, [startMode.mode]);

  const transformContentRef = useRef(transformContent);
  useEffect(() => {
    transformContentRef.current = transformContent;
  });

  const takeSeedContextRef = useRef(takeSeedContext);
  useEffect(() => {
    takeSeedContextRef.current = takeSeedContext;
  });

  const onSessionIdChangeReplaceRef = useRef(onSessionIdChangeReplace);
  useEffect(() => {
    onSessionIdChangeReplaceRef.current = onSessionIdChangeReplace;
  });

  // The chat this panel shows NOW. A send's late steps read it after the POST
  // resolves: by then a tab switch may have put another chat here (DOR-4622).
  const shownSessionIdRef = useRef(sessionId);
  const prepareSend = usePrepareSessionSend(sessionId, setError);
  useEffect(() => {
    shownSessionIdRef.current = sessionId;
  });
  // Left the page entirely: no chat is on screen here any more.
  useEffect(
    () => () => {
      shownSessionIdRef.current = null;
    },
    []
  );

  // ---------------------------------------------------------------------------
  // Submission
  // ---------------------------------------------------------------------------

  /**
   * Core submission logic shared by `submitContent` (and therefore by the
   * composer's own Enter, which reaches it through the session's
   * `ConversationTarget.send`), `retryMessage`, and the auto-first-turn kickoff.
   *
   * @param content - The trimmed message text to send (PRISTINE — never annotated).
   * @param clearInput - When true, clears the input state after triggering.
   * @param opts - `{ kickoff: true }` for the M4 auto-first-turn: the content is
   *   a DorkOS-injected "introduce yourself" instruction, not a person's typing,
   *   so it skips the native-command funnel, the file/content transform, and —
   *   the honesty seam — the optimistic user bubble. It still rides the full
   *   trigger machinery (subscribe-first, rekey, watchdog) so the greeting
   *   streams in normally.
   *   `{ cwd }` pins the working directory for THIS send, overriding the ambient
   *   selected directory. The newborn-agent kickoff uses it to run the first turn
   *   in the agent's own directory (from the birth record) rather than whatever
   *   directory global state happens to hold when the auto-fire races the URL's
   *   `?dir=` settling — a mismatch that wrote the transcript under the wrong
   *   project slug, so every later resume failed with "No conversation found".
   */
  const executeSubmission = useCallback(
    async (
      content: string,
      clearInput: boolean,
      opts: SubmitOptions & { kickoff?: boolean } = {}
    ) => {
      // Native (client-side) command: runs locally and must NEVER reach the
      // runtime/model. This is the funnel safety net for the non-streaming paths
      // — submitContent (which is where Enter lands, through the session's
      // `ConversationTarget.send`) and retryMessage. A native command typed WHILE a
      // turn streams is intercepted earlier, at the queue decision (useChatQueue),
      // so it never enters the queue (a queued native command would flush without
      // starting a turn and stall everything queued behind it). Only clear the
      // input when the command actually ran — a rejected command (e.g. a no-arg
      // `/rename`) keeps the composer text so the operator can correct it. The
      // kickoff is a fenced synthetic instruction, never a command — skip the funnel.
      if (!opts.kickoff && !opts.packageCommand) {
        const native = tryNativeCommand(content);
        if (native.handled) {
          // The composer's clear settles on `confirmed`, never on `ran`:
          // emptying it on "the dispatch started" deleted `/compact focus on the
          // API changes` and then toasted that the agent was busy, with the
          // instructions already gone (DOR-480).
          if (clearInput && native.ran) {
            if (native.confirmed) {
              clearComposerOnConfirmed(sessionId, content, native.confirmed);
            } else {
              setInput('');
            }
          }
          return;
        }
      }

      const targetSessionId = sessionId!;
      // An explicit override (the newborn kickoff's agent directory) wins over the
      // ambient selected directory, which the auto-fire can read before the URL's
      // `?dir=` has settled onto the new agent.
      const cwd = opts.cwd ?? selectedCwdRef.current;
      const selected = opts.packageCommand
        ? prepareInstalledCommandRetry(opts.packageCommand)
        : !opts.kickoff && clearInput
          ? prepareInstalledCommandSend(targetSessionId, content, transformContentRef.current)
          : undefined;
      setError(null);

      // A session absent from the list cache is being CREATED by this send —
      // the same signal gates the immutable first-turn provenance below. A
      // failed exact-path lookup is different from a successful `null`: the
      // latter is an ordinary unowned directory, while the former cannot tell
      // whether omitting `agentPath` would lose a registered agent forever.
      const sessions = queryClient.getQueryData<Session[]>(sessionKeys.list(cwd)) ?? [];
      const routeContext = getSessionRouteContext(targetSessionId);
      const isNewSession = routeContext?.draft ?? !sessions.some((s) => s.id === targetSessionId);
      // This send may start the session: it is not in the list, or an earlier
      // send that would have started it was never accepted (the placeholder
      // row below makes a retry look listed). It carries `create` and the
      // first-turn hints.
      const startsSession =
        routeContext?.draft === false
          ? false
          : isNewSession || unacceptedCreates.has(targetSessionId);
      if (startsSession && (agentLookupPending || agentLookupFailed)) return;
      if (startsSession) unacceptedCreates.add(targetSessionId);

      // **Writing is the strongest thing a person can do to a conversation, so
      // it is recorded like opening one** (DOR-1156). Today's membership and
      // order are `max(userLastMessageAt, userLastOpenedAt)` (BC-16), and the
      // client half of that pair was only ever written by a click on a sidebar
      // row — so a person could type a paragraph into an agent, walk away, and
      // find the conversation nowhere in Today. Recorded HERE, at the act,
      // rather than on the 202: the operator's rule is about what THEY did, and
      // a message that fails to reach the runtime was still one they wrote.
      //
      // The agent gets a record too, exactly as `SidebarChrome.openSession`
      // does, so one act updates both the conversation's place in Today and the
      // agent's frecency — a thing you write in is a thing you use.
      //
      // The kickoff is the one send excluded, because nobody performed an act:
      // it is DorkOS-injected, so nothing it does is evidence of the operator's
      // attention. That is the honesty seam this hook applies everywhere else.
      //
      // **A queued message cannot reach this function at all**, and that is
      // worth saying out loud because it used to and had to be excluded by
      // hand. The queue is the server's now (`persistent-session-runtime`):
      // {@link enqueueContent} posts with `disposition: 'queue'` and the server
      // dispatches when the running turn ends. So the only callers left are the
      // operator's own — `submitContent`, `retryMessage` — plus the kickoff.
      // Were a flush ever routed back through here, it would advance Today's
      // order key at the instant an AGENT finished talking, which BC-16 forbids
      // outright; the enqueue site records instead, at the keystroke
      // (`useChatQueue.handleQueue`).
      if (!opts.kickoff) {
        useInteractionStore.getState().recordOpened('session', targetSessionId);
        if (cwd) useInteractionStore.getState().recordOpened('agent', cwd);
      }

      // Subscribe-first, and BEFORE the upload await. `attachSession` re-targets
      // the single active-session connection, and the only other caller is an
      // effect keyed on (sessionId, cwd) that fires once per switch — so calling
      // it after an await means a switch made DURING the upload gets undone:
      // session B attaches, the upload resolves, and this line drags the
      // connection back to A, leaving B on screen with no live stream and
      // nothing to re-fire until the session or cwd changes again. Here it is a
      // no-op against the effect that already attached this same session.
      streamManager.attachSession(targetSessionId, cwd);

      const preparation = prepareSend(content, {
        draft: routeContext?.draft,
        kickoff: opts.kickoff,
        clearInput,
        transform: opts.packageCommand
          ? undefined
          : (selected?.transform ?? transformContentRef.current),
      });
      const ready = preparation instanceof Promise ? await preparation : preparation;
      if (!ready) return;

      const streamStore = useSessionStreamStore.getState();

      // Optimistically insert a placeholder session if not yet in the cache so
      // the sidebar shows the new conversation immediately.
      if (isNewSession) {
        const now = new Date().toISOString();
        insertOptimisticSession(queryClient, cwd, {
          id: targetSessionId,
          // A new agent's greeting chat reads "New chat" until the person writes (DOR-4976).
          title: opts.kickoff ? '' : `Chat ${targetSessionId.slice(0, 8)}`,
          createdAt: now,
          updatedAt: now,
          // The mode this turn will actually start at, not the literal
          // `'default'` this used to state (DOR-2103) — which made the new row
          // read "Default" in the rail for the whole round trip, then flip to
          // the operator's real stop when `session_upserted` arrived.
          //
          // A choice the person made BEFORE sending wins, exactly as it wins at
          // the binding write: a pre-first-message settings change writes the
          // detail cache (and an unbound `session_metadata` row server-side),
          // and `persistSessionRuntime` fills only columns still holding NULL.
          // Without this read the rail would contradict the status line for one
          // round trip on the one path where a person had said what they wanted.
          permissionMode:
            queryClient.getQueryData<Session>(sessionKeys.detail(targetSessionId, cwd))
              ?.permissionMode ??
            startModeRef.current ??
            'default',
          // Placeholders until session_upserted replaces this row: the launch
          // picks, so its runtime and account (DOR-5849) are right at once.
          runtime: launchRuntimeRef.current ?? defaultRuntimeRef.current ?? 'claude-code',
          accountId: launchAccountRef.current ?? undefined,
        });
      }

      // Show the user's message immediately — it is NOT in the (pre-send)
      // snapshot and the /events stream carries no user-message event. The
      // kickoff has no such bubble: the person typed nothing, so the birth
      // session opens with only the certificate line and the agent's greeting.
      const optimisticId = crypto.randomUUID();
      if (!opts.kickoff) {
        streamStore.setOptimisticUserMessage(targetSessionId, { id: optimisticId, content });
      }
      // Latch the trigger window (CLI-B7): the rendered status reads `streaming`
      // from this moment, so a second Enter during the POST round-trip queues
      // instead of double-submitting. turn_start clears it.
      streamStore.setTriggerPending(targetSessionId, true);

      if (ready.clearInput && !selected) setInput('');

      try {
        // Client UI-state snapshot for agent situational awareness (ADR-0273),
        // omitted when unchanged since the last successful send for this session
        // so identical snapshots don't accumulate in the transcript.
        const uiSnapshot = buildUiStateSnapshot(useAppStore.getState(), cwd ?? null);
        const { uiState, commit: commitUiState } = prepareUiStateForSend(
          targetSessionId,
          uiSnapshot
        );
        const context: ClientContext | undefined = uiState ? { uiState } : undefined;

        const postOptions: PostMessageOptions = {
          clientMessageId: optimisticId,
          ...(selected && { packageCommand: selected.choice }),
          context,
        };
        // A send to an id the server does not know starts a chat only when it
        // says so; anything else is a 404 (DOR-2712). Harmless on a session the
        // list simply has not loaded yet: the message feeds it.
        if (startsSession) postOptions.create = true;
        // First-turn runtime hint: only the session-creating send carries the
        // explicit launch selection. No selection → omit entirely, so the
        // server's own resolution (agent manifest, then default) stays in
        // charge (resolveRuntimeTypeForNewSession priority order).
        if (startsSession && launchRuntimeRef.current) {
          postOptions.runtime = launchRuntimeRef.current;
        }
        // A path is sent only after `useCurrentAgent` confirmed that the
        // selected directory belongs to a registered agent. Arbitrary working
        // directories remain valid sessions, but do not acquire an invented
        // connector owner.
        if (startsSession && agentPath) {
          postOptions.agentPath = agentPath;
        }
        // First-turn billing hint, gated on the SAME signal: the account is fixed
        // to the one that created the session (ADR 260801-204127). No pick → omit
        // entirely, leaving the server's ladder (agent, then default) in charge.
        if (startsSession && launchAccountRef.current) {
          postOptions.account = launchAccountRef.current;
        }
        // A one-shot account for this send: "Use your own sign-in" on a turn
        // refused for want of DorkOS credits. Spent once the server takes the send.
        const held = useAppStore.getState().retryAccount;
        const retryAccount = held?.sessionId === targetSessionId ? held : null;
        if (retryAccount) postOptions.account = retryAccount.id;
        if (retryAccount) showRetryAccount(queryClient, cwd, retryAccount);

        // Background a surface attached to this turn (Ask DorkBot, BC-48). Asked
        // on every send and answered at most once per conversation — the latch is
        // the provider's, so there is nothing here to get out of step. It is not
        // folded into `context`: `seedContext` is prose written FOR the model,
        // and the neutral client-signal bag is not (ADR-0273).
        const seedContext = opts.packageCommand ? undefined : takeSeedContextRef.current?.();
        if (seedContext) postOptions.seedContext = seedContext;

        const { sessionId: canonicalId } = await transport.postMessage(
          targetSessionId,
          ready.content,
          cwd ?? undefined,
          postOptions
        );
        selected?.accepted(ready.clearInput);
        unacceptedCreates.delete(targetSessionId);
        if (retryAccount && useAppStore.getState().retryAccount === retryAccount)
          useAppStore.getState().setRetryAccount(null);
        if (routeContext) {
          const confirmed = { ...routeContext, draft: false };
          setSessionRouteContext(targetSessionId, confirmed);
          setSessionRouteContext(canonicalId, confirmed);
        }

        // Record the snapshot as sent (under the canonical id after a rekey) so
        // the next turn only re-sends uiState when it actually changed.
        commitUiState(canonicalId);

        // Create-on-first-message rekey: the SDK assigned a different canonical
        // id. Re-target the durable stream, move the optimistic state to the new
        // key, drop the stale entry, and rewrite the URL in place.
        if (canonicalId !== targetSessionId) {
          // Move the optimistic message, the trigger latch, and any compose-next
          // queue from the throwaway client UUID to the canonical id, so the
          // first turn's client-authored state follows the (now-canonical) same
          // logical session (DOR-81 / DOR-74). The retire announce on the global
          // stream fires the same migration when the canonical id resolves only
          // AFTER this 202 (the common Claude path — see session-stream-binding).
          useSessionStreamStore.getState().migrateSessionContinuity(targetSessionId, canonicalId);
          // A canvas write still waiting for this session's stream is addressed
          // to the retired id; re-aim it before the rebind that follows, or the
          // document somebody opened before sending disappears without a word
          // (DOR-2016 review, finding 2). The server has already moved the whole
          // scope across, so the write is still the right one to send.
          useAppStore.getState().carryCanvasWritesAcross(targetSessionId, canonicalId);
          // Only while this chat is still on screen: the foreground stream is
          // one slot, and taking it after a tab switch would cut the chat now
          // shown off its live updates. Coming back re-attaches it.
          if (shownSessionIdRef.current === targetSessionId) {
            streamManager.attachSession(canonicalId, cwd);
          }
          // The interaction the send above recorded is bucketed under the
          // throwaway id too, and Today walks the session LIST — so left behind
          // it names a session no list will ever contain, and the conversation
          // the operator just started is absent from Today the moment they open
          // something else. Same migration by the other route in
          // `useSessionRekeyRedirect`.
          carryInteractionForward(targetSessionId, canonicalId);
          // Move the newborn-agent birth ceremony (M4) to the canonical id too,
          // for the case the rekey resolves synchronously here (no-op without a
          // birth record; idempotent with the retire-announce migration).
          useAgentBirthStore.getState().migrate(targetSessionId, canonicalId);

          const cachedSessions = queryClient.getQueryData<Session[]>(sessionKeys.list(cwd)) ?? [];
          const optimisticEntry = cachedSessions.find((s) => s.id === targetSessionId);
          if (optimisticEntry && !cachedSessions.some((s) => s.id === canonicalId)) {
            insertOptimisticSession(queryClient, cwd, { ...optimisticEntry, id: canonicalId });
          }
          // Drop the stale client-UUID row — without this the sidebar shows a
          // ghost duplicate ("Session xxxxxxxx" pointing at a dead id) until the
          // next list refetch, which no longer happens on a timer.
          queryClient.setQueryData<Session[]>(sessionKeys.list(cwd), (prev) =>
            prev?.filter((s) => s.id !== targetSessionId)
          );
        }
        // Commit the draft URL even when the runtime retained the optimistic ID.
        // Named by the chat it renames: this runs once the POST resolves, and by
        // then the person may have switched tab or opened another chat, whose
        // address must not be rewritten into this one (DOR-4622).
        onSessionIdChangeReplaceRef.current?.(canonicalId, targetSessionId);

        // Watchdog: a 202 whose turn never materializes (server dropped it)
        // must not wedge the composer in queue mode — release the latch if no
        // turn_start arrived in time. One-shot, reads live state when it fires,
        // and is a no-op when the turn started (or a newer send re-latched).
        const latchedId = canonicalId;
        setTimeout(() => {
          // Follow a rekey that resolved AFTER this 202: the retire-announce
          // migration moves the latch to the canonical id, so the watchdog must
          // check/clear THERE — watching the retired id would let a turn that
          // dies without canonical-id events wedge the composer in queue mode.
          const watchedId = useSessionListStore.getState().rekeys[latchedId] ?? latchedId;
          const session = useSessionStreamStore.getState().getSession(watchedId);
          if (session.triggerPending && session.status?.lifecycle !== 'streaming') {
            useSessionStreamStore.getState().setTriggerPending(watchedId, false);
          }
        }, TIMING.TRIGGER_PENDING_TIMEOUT_MS);
      } catch (err) {
        // Trigger failed — drop the optimistic message AND the trigger latch.
        useSessionStreamStore.getState().setOptimisticUserMessage(targetSessionId, null);
        useSessionStreamStore.getState().setTriggerPending(targetSessionId, false);

        // A failed kickoff propagates to useAutoKickoff, which retries once and
        // — if that is also spent — surfaces an honest greeting-failed line on
        // the empty session. Deliberately NO "Couldn’t send message" banner:
        // the person typed nothing, so that copy (and its Retry, which would
        // find no user message to resend) would be dishonest and dead. The
        // composer stays fully usable — a rejected trigger started no turn.
        if (opts.kickoff) throw err;

        const refusal = refusalOf(err);
        const missingDraft =
          selected?.choice.restoredMessageId && refusal.code === 'queued_message_not_found';
        if (missingDraft) selected?.dropMissingDraft?.();

        // A refused send started nothing, so the words go back in the box
        // (a message over the size limit, a paused agent): never cost a person
        // what they typed. Only into an empty box, so nothing typed since the
        // send is overwritten.
        if (
          !missingDraft &&
          ready.clearInput &&
          sessionId &&
          useSessionChatStore.getState().getSession(sessionId).input === ''
        ) {
          setInput(content);
        }
        if (selected && refusal.code === 'package_command_unavailable')
          void queryClient.invalidateQueries({ queryKey: ['commands'] });
        if (opts.packageCommand && cwd && refusal.code === 'package_command_unavailable')
          useSessionChatStore.getState().updateSession(targetSessionId, {
            packageCommandRecovery: { input: opts.packageCommand, cwd },
          });
        setError({
          heading: 'Couldn’t send message',
          message:
            selected && refusal.code === 'package_command_unavailable'
              ? 'Choose the command again or replace missing files.'
              : (err as Error).message || 'Couldn’t reach DorkOS. Try again.',
          retryable: !selected,
          ...refusal,
        });
      }
    },
    [
      sessionId,
      transport,
      queryClient,
      setInput,
      setError,
      tryNativeCommand,
      prepareSend,
      agentPath,
      agentLookupPending,
      agentLookupFailed,
    ]
  );

  /**
   * Submit a message by content string.
   *
   * The one content-taking send verb: the composer's Enter reaches it through
   * the session's `ConversationTarget.send`, and a retry or a kickoff reaches it
   * directly. Refuses an empty message and a session already streaming, so no
   * caller has to repeat either guard.
   *
   * @param content - The message text to submit (PRISTINE — never annotated).
   * @param opts - `{ cwd }` pins the working directory for this send.
   *   `{ clearInput }` empties the composer once the message is actually on its
   *   way — after the attachment transform, never before it, so a failed upload
   *   leaves the words where they were typed (DOR-480). A retry passes neither:
   *   its words are already in the transcript, not in the box.
   */
  const submitContent = useCallback(
    async (content: string, opts?: SubmitOptions) => {
      if (!content.trim() || status === 'streaming') return;
      await executeSubmission(
        opts?.packageCommand ? content : content.trim(),
        opts?.clearInput === true,
        opts
      );
    },
    [status, executeSubmission]
  );

  /**
   * Send whatever is in the composer right now, and empty it.
   *
   * The zero-argument form `useLaunchPrompt` sends through: a launch link
   * seeds the composer and then asks for exactly what pressing Enter would do,
   * with no second route to the runtime. The composer's own Enter does NOT come
   * through here — it carries its draft down the session's
   * `ConversationTarget.send` and lands in {@link submitContent} with it.
   */
  const handleSubmit = useCallback(
    () => submitContent(input, { clearInput: true }),
    [input, submitContent]
  );

  /**
   * Deliver a message to a session that is already working, under the requested
   * disposition (spec `persistent-session-runtime` §2). The server resolves what
   * actually happens — queue behind the turn, steer into it, or stage context
   * for the next one — and degrades honestly when the runtime cannot honour the
   * ask, so this only states the intent and lets the outcome ride back on the
   * event stream.
   *
   * Deliberately NOT {@link executeSubmission}. None of these three open a turn
   * of their own, so they get none of that path's turn machinery: no optimistic
   * user bubble (a queued message has not been said yet — its chip stands for it;
   * a steer's inline bubble arrives on the stream as `turn_input`; a staged note
   * is a `context_staged` receipt), no trigger latch, and no rekey handling (a
   * session already working has run a turn, so its id is already canonical).
   *
   * What all three DO share is everything about the message itself: attachments
   * upload now rather than at dispatch, and the client's UI-state snapshot is
   * taken now, because now is when the person was looking at it.
   *
   * @param content - The message text to deliver (PRISTINE — never annotated).
   * @param disposition - What to do with it mid-turn: `queue`, `steer`, `stage`.
   * @param errorHeading - The heading for the "it did not go through" banner.
   * @returns `true` once the server has the message. The composer holds the
   *   words until this resolves, so a refusal leaves them exactly where they
   *   were typed rather than needing an undo (DOR-480).
   */
  const deliverWithDisposition = useCallback(
    async (
      content: string,
      disposition: MessageDisposition,
      errorHeading: string
    ): Promise<boolean> => {
      if (!sessionId) return false;
      const targetSessionId = sessionId;
      const cwd = selectedCwdRef.current;
      setError(null);
      // Words staged or queued on a chat that has not started yet start it
      // (Add context before the first message), so they say `create` like a
      // first send does, or the server answers 404 (DOR-2712).
      const listed = (queryClient.getQueryData<Session[]>(sessionKeys.list(cwd)) ?? []).some(
        (s) => s.id === targetSessionId
      );
      const routeContext = getSessionRouteContext(targetSessionId);
      if (routeContext?.draft ?? !listed) unacceptedCreates.add(targetSessionId);

      // Sequence this session's delivery POSTs so the server accepts them in
      // keystroke order (DOR-1165). Each message is its own POST and the server
      // orders by acceptance, so two POSTs fired ~20ms apart (a fast typist, a
      // paste-and-Enter hammer) could be accepted out of order and transpose what
      // the person typed. The chain claims its slot HERE, at the synchronous head
      // of the call — before the attachment transform's await — so ordering
      // follows the order the keys were pressed, not the order uploads happen to
      // finish. This is request ordering only: no queue state, no gating on turn
      // status (see enqueue-sequencer).
      const selected = prepareInstalledCommandSend(
        targetSessionId,
        content,
        transformContentRef.current
      );
      return sequenceEnqueue(targetSessionId, async (): Promise<boolean> => {
        let finalContent: string;
        try {
          const transform = selected?.transform ?? transformContentRef.current;
          finalContent = transform ? await transform(content) : content;
        } catch (err) {
          setError({
            heading: errorHeading,
            message: (err as Error).message || 'The attachment didn’t upload. Try again.',
            retryable: false,
          });
          return false;
        }

        try {
          const uiSnapshot = buildUiStateSnapshot(useAppStore.getState(), cwd ?? null);
          const { uiState, commit: commitUiState } = prepareUiStateForSend(
            targetSessionId,
            uiSnapshot
          );
          // `queued: true` becomes the server's `<queue_note>` — the same
          // out-of-band signal the old client-side flush carried (ADR-0273). It
          // belongs to a QUEUED message alone: a steer joins the live turn and a
          // staged note rides the next dispatch, and neither is a queue note. The
          // content itself is never annotated, whatever the disposition.
          const contextEntries: ClientContext = {
            ...(uiState ? { uiState } : {}),
            ...(disposition === 'queue' ? { queued: true } : {}),
          };
          const context = Object.keys(contextEntries).length > 0 ? contextEntries : undefined;
          // A message sent before the session's creating send was accepted
          // may be the one that reaches the server first.
          const creates =
            getSessionRouteContext(targetSessionId)?.draft === false
              ? false
              : unacceptedCreates.has(targetSessionId);
          if (creates && (agentLookupPending || agentLookupFailed)) return false;
          const { sessionId: canonicalId } = await transport.postMessage(
            targetSessionId,
            finalContent,
            cwd ?? undefined,
            {
              context,
              disposition,
              ...(selected && { packageCommand: selected.choice }),
              ...(creates
                ? {
                    create: true,
                    ...(launchRuntimeRef.current && { runtime: launchRuntimeRef.current }),
                    ...(launchAccountRef.current && { account: launchAccountRef.current }),
                    ...(agentPath && { agentPath }),
                  }
                : {}),
            }
          );
          selected?.accepted(false);
          if (creates) unacceptedCreates.delete(targetSessionId);
          if (routeContext) setSessionRouteContext(canonicalId, { ...routeContext, draft: false });
          commitUiState(canonicalId);
          return true;
        } catch (err) {
          const refusal = refusalOf(err);
          if (refusal.code === 'queued_message_not_found') selected?.dropMissingDraft?.();
          if (selected && refusal.code === 'package_command_unavailable')
            void queryClient.invalidateQueries({ queryKey: ['commands'] });
          setError({
            heading: errorHeading,
            message: (err as Error).message || 'Couldn’t reach DorkOS. Try again.',
            // The words are still in the composer, so the retry is a keystroke
            // away. A Retry button here would re-send the PREVIOUS user message,
            // which is not what anyone asked for.
            retryable: false,
            ...refusal,
          });
          return false;
        }
      });
    },
    [sessionId, transport, queryClient, setError, agentPath, agentLookupPending, agentLookupFailed]
  );

  /** Put a message on the session's queue, behind the running turn. */
  const enqueueContent = useCallback(
    (content: string): Promise<boolean> =>
      deliverWithDisposition(content, 'queue', 'Couldn’t queue message'),
    [deliverWithDisposition]
  );

  /** Send a message into the running turn now (steer), so the agent changes course. */
  const steerContent = useCallback(
    (content: string): Promise<boolean> =>
      deliverWithDisposition(content, 'steer', 'Couldn’t steer the agent'),
    [deliverWithDisposition]
  );

  /** Add context the agent uses next, without cutting into the running turn (stage). */
  const addContextContent = useCallback(
    (content: string): Promise<boolean> =>
      deliverWithDisposition(content, 'stage', 'Couldn’t add context'),
    [deliverWithDisposition]
  );

  /**
   * Interrupt the active turn and empty its queue; `/events` reports the
   * resulting status and the emptied queue. Resolves with `cancelled`, the
   * messages the server took off the queue, head first, so the caller can hand
   * the words back to the composer — nothing typed is destroyed by a Stop.
   *
   * `receipt` carries the runtime's own verdict rather than being swallowed:
   * which of the five endings the stop reached, and on which runtime. Callers
   * read it through `stopNotice` (what to say) and `shouldReofferStop` (whether
   * the button comes back), never by string equality, and `isStreaming` stays
   * the primary signal for whether the turn is open — the receipt only resolves
   * the disagreement.
   *
   * With no session there is nothing to stop and nothing to retry, so this
   * answers `not-running` without a round trip. A request that never got an
   * answer at all (network failure, timeout) is `failed` / `delivery-failed`:
   * nothing ended the turn, so the person must be able to press again.
   */
  const stop = useCallback(async (): Promise<StopOutcome> => {
    if (!sessionId) {
      return {
        receipt: { outcome: 'not-running', reason: 'no-open-turn', runtime: 'unknown' },
        cancelled: [],
      };
    }
    try {
      const { cancelledQueued, ...result } = await transport.interruptSession(sessionId);
      return { ...result, cancelled: cancelledQueued ?? [] };
    } catch {
      return {
        receipt: { outcome: 'failed', reason: 'delivery-failed', runtime: 'unknown' },
        cancelled: [],
      };
    }
  }, [sessionId, transport]);

  /** Retry a failed message submission. */
  const retryMessage = useCallback(
    async (content: string) => {
      setError(null);
      await executeSubmission(content, false);
    },
    [executeSubmission, setError]
  );

  /**
   * Trigger the agent's auto-first-turn (M4). `content` is a fenced kickoff
   * instruction built at creation. Rides the full trigger machinery but shows
   * no user bubble — the birth session opens with the agent's greeting alone.
   * The caller (useAutoKickoff) owns the fire-once guard.
   *
   * @param content - The fenced kickoff message.
   * @param cwd - The agent's own directory (from the birth record). Pins the
   *   first turn to it so the transcript is written under the agent's project
   *   slug — the same slug the session view later resumes from — instead of the
   *   ambient selected directory, which can still be the previous default when
   *   the kickoff fires on navigation.
   */
  const submitKickoff = useCallback(
    async (content: string, cwd?: string) => {
      await executeSubmission(content, false, {
        kickoff: true,
        ...(cwd ? { cwd } : {}),
      });
    },
    [executeSubmission]
  );

  /**
   * Acknowledge a tool-interaction decision (approve/deny/answer).
   *
   * Under the durable `/events` contract the canonical status transition is
   * re-emitted by the server after the approve/deny/submit endpoint runs and
   * flows back through the stream store → projection, so the card resolves
   * without client-side optimistic patching. Kept as a stable no-op so the UI
   * decision callbacks have a consistent signature.
   *
   * @param _toolCallId - The interaction's tool-call id (unused; server re-emits status).
   * @param _answers - Submitted question answers (unused; server re-emits status).
   */
  const markToolCallResponded = useCallback(
    (_toolCallId: string, _answers?: Record<string, string>) => {
      // Intentionally inert — the /events re-emit owns the resolution.
    },
    []
  );

  return {
    handleSubmit,
    submitContent,
    enqueueContent,
    steerContent,
    addContextContent,
    stop,
    retryMessage,
    submitKickoff,
    markToolCallResponded,
  };
}
