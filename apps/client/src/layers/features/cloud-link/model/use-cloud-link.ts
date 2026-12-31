/**
 * DorkOS account-link model — owns the device-link flow lifecycle for every
 * surface that links this computer (accounts-and-auth P2, spec
 * `dorkos-account-by-default` §3). Reads the settled summary
 * (`GET /api/cloud/status`) for the initial render, drives `start`/`unlink`
 * through the transport, and polls the live flow state
 * (`GET /api/cloud/account-link`) from `pending` to a terminal state, stopping on
 * every terminal state and once nothing on screen reads it.
 *
 * **One flow, however many surfaces show it.** The codes, the flow state and
 * who started it live in the query cache rather than in one component, so the
 * code a person was shown in a runtime's connect card is the same code
 * Settings › DorkOS account shows, and either can finish or cancel it. The
 * server names the code it is waiting on, so another tab shows that same code
 * instead of starting its own, and a tab whose code was replaced drops it. The
 * surface that started a link names itself (`origin`), and the code is
 * recorded as landed (`landed`) only when the server says THAT code was
 * approved, so a surface still on screen can tell that the code IT started
 * was approved and carry on from where it was. Nothing is
 * stored to run later: a surface that has gone away, another tab, or a relink
 * that did not replace the link carries nothing on.
 *
 * This is INDEPENDENT of local login: nothing here reads the auth session or the
 * AuthGuard. The instance token never reaches the client and is never logged.
 *
 * @module features/cloud-link/model/use-cloud-link
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { cloudCreditsKeys, configKeys, useTransport } from '@/layers/shared/model';
import { connectorKeys } from '@/layers/entities/connectors';
import { accountSignInKeys } from '@/layers/entities/community';
import { publishedPagesKey } from '@/layers/entities/config';
import type {
  CloudLinkStatus,
  CloudLinkSummary,
  StartLinkResult,
} from '@dorkos/shared/cloud-schemas';

/** How often the panel polls the flow state while a link is `pending`. */
const POLL_INTERVAL_MS = 2500;

/** TanStack Query key for the settled cloud-link summary. */
export const cloudStatusKey = ['cloud', 'status'] as const;

/** TanStack Query key for the live flow state every surface polls together. */
export const cloudLinkStatusKey = ['cloud', 'link', 'status'] as const;

/** TanStack Query key for the codes in hand and who asked for them. Never fetched. */
const cloudLinkFlowKey = ['cloud', 'link', 'flow'] as const;

/**
 * The settled linked/unlinked summary (`GET /api/cloud/status`) on its own,
 * without the device flow behind it.
 *
 * For a surface that only needs to SAY whether this computer is signed in —
 * the header menu's account row — and must not start polling or a mount-time
 * flow read the way {@link useCloudLink} does. Both read one cache entry, so a
 * link or unlink in Settings is seen everywhere at once.
 */
export function useCloudStatus() {
  const transport = useTransport();
  return useQuery<CloudLinkSummary>({
    queryKey: cloudStatusKey,
    queryFn: () => transport.getCloudStatus(),
    staleTime: 30_000,
  });
}

/**
 * Refresh everything read through the DorkOS account once the link changes
 * hands: the connections that came through it, which space sites sign in with
 * it, and the pages published with it.
 *
 * @param queryClient - The app's query client.
 */
function invalidateAccountReads(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: connectorKeys.all }),
    queryClient.invalidateQueries({ queryKey: accountSignInKeys.all }),
    queryClient.invalidateQueries({ queryKey: publishedPagesKey }),
  ]);
}

/** What {@link useCheckCloudLink}'s check does with a link it finds ended. */
export interface CheckCloudLinkOptions {
  /**
   * Clear the server's "DorkOS revoked this computer's access" note before
   * anything shows it, because the person ended the link themselves (an
   * account deletion they confirmed). The panel then reads signed out. A new
   * link flow in progress is left alone.
   */
  expected?: boolean;
}

/**
 * Ask the DorkOS account, now, whether it still accepts this computer.
 *
 * For a surface waiting on something that ends the link somewhere else, such
 * as an account deletion confirmed from an email: the next scheduled check may
 * be minutes away. The answer is written straight into the shared summary, so
 * every surface that says whether this computer is signed in moves at once,
 * and an ended link refreshes what was read through the account.
 *
 * @returns A check that resolves with the settled summary, or `null` when this
 *   DorkOS could not be asked.
 */
export function useCheckCloudLink(): (
  options?: CheckCloudLinkOptions
) => Promise<CloudLinkSummary | null> {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useCallback(
    async (options: CheckCloudLinkOptions = {}) => {
      let summary: CloudLinkSummary;
      try {
        summary = await transport.checkCloudLink();
      } catch {
        return null;
      }
      if (!summary.linked && options.expected) {
        // Before the summary moves, so the panel re-reads a flow state that
        // no longer carries the note. Never while a new link is being made:
        // cancelling would throw away the code the person is about to approve.
        const flow = await transport.getCloudLinkStatus().catch(() => null);
        if (flow !== null && flow.state !== 'pending') {
          await transport.cancelCloudLink().catch(() => {});
        }
      }
      queryClient.setQueryData<CloudLinkSummary>(cloudStatusKey, summary);
      if (!summary.linked) await invalidateAccountReads(queryClient);
      return summary;
    },
    [transport, queryClient]
  );
}

/**
 * The rendered view of the account-link panel — a single discriminated union so
 * the UI never has to reconcile the summary and the live flow state itself.
 */
export type CloudLinkView =
  | { kind: 'loading' }
  | {
      kind: 'idle';
      /** The name a link started now would send, as the server suggests it. */
      suggestedDeviceName?: string;
    }
  | {
      kind: 'pending';
      userCode: string;
      verificationUri: string;
      /** The approval page with the code filled in, when the service sent one. */
      verificationUriComplete?: string;
      expiresAt: string;
      /** The name the account will call this computer, when the server said. */
      deviceName?: string;
    }
  | {
      kind: 'linked';
      accountLabel: string | null;
      lastHeartbeatAt: string | null;
      /** How a relink ended when it did not replace the link; this computer stayed linked. */
      relinkOutcome?: CloudLinkStatus['relinkOutcome'];
    }
  | { kind: 'expired' }
  | { kind: 'denied' }
  | { kind: 'revoked' };

/** What a surface says about itself when it starts a link. */
export interface StartCloudLinkOptions {
  /**
   * Which surface asked, so it can tell its own link from one another surface
   * started (`'settings'`, `'runtime-connect:claude-code'`). Only one link is
   * ever in flight, and every surface shows its code.
   */
  origin?: string;
  /**
   * What the account will call this computer, as the person chose it. Omitted,
   * the server uses the default for its kind (`Mac 4F2`), never the host name.
   */
  deviceName?: string;
}

/** The code whose approval linked this computer, and the surface that started it. */
export interface LandedLink {
  /** The code that was approved. */
  userCode: string;
  /** The surface that started it, or `null` when it named none. */
  origin: string | null;
}

/** Everything the {@link CloudLinkPanel} needs to render and drive the flow. */
export interface UseCloudLink {
  view: CloudLinkView;
  /**
   * Begin the device flow (or restart it after expiry/denial). Resolves with
   * the code it started, or `null` when it could not start one.
   */
  start: (options?: StartCloudLinkOptions) => Promise<string | null>;
  /**
   * Get a new code for the link that just expired or was turned down, for the
   * same surface and the same next step it was started with.
   */
  restart: () => Promise<string | null>;
  /** Unlink this computer from its DorkOS account. */
  unlink: () => Promise<void>;
  /** Stop a link in progress, or dismiss the note a relink that didn't finish left. */
  cancel: () => Promise<void>;
  starting: boolean;
  unlinking: boolean;
  /** Why the last `start` or `cancel` failed (e.g. the cloud was unreachable). */
  startError: string | null;
  /** Why the last `unlink` changed nothing (e.g. only the install's owner may unlink). */
  unlinkError: string | null;
  /** Which surface started the link in flight, or `null` when none named itself. */
  origin: string | null;
  /**
   * The code this tab started whose approval linked this computer, or `null`,
   * read off the server's own answer (`approvedCode`). Never set for another
   * tab's code, nor by a relink that did not replace the link.
   */
  landed: LandedLink | null;
}

/** The codes in hand, and who asked for them — shared by every surface. */
interface LinkFlowEntry {
  codes: StartLinkResult | null;
  origin: string | null;
  /** The name the last start asked for, so a new code keeps it. */
  deviceName: string | null;
  landed: LandedLink | null;
  starting: boolean;
  startError: string | null;
}

const PENDING: CloudLinkStatus = { state: 'pending' };
const IDLE: CloudLinkStatus = { state: 'idle' };

const NO_FLOW: LinkFlowEntry = {
  codes: null,
  origin: null,
  deviceName: null,
  landed: null,
  starting: false,
  startError: null,
};

/**
 * Everything a link that just landed refreshes.
 *
 * @param queryClient - The app's query client.
 */
function land(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: cloudStatusKey }),
    queryClient.invalidateQueries({ queryKey: connectorKeys.all }),
    // Which space sites sign in with the account belongs to the account.
    queryClient.invalidateQueries({ queryKey: accountSignInKeys.all }),
    // Published pages can show once an account is linked, so they are asked for again.
    queryClient.invalidateQueries({ queryKey: publishedPagesKey }),
    // Whether credits can be chosen, and the Runs on entry, move with the link.
    queryClient.invalidateQueries({ queryKey: cloudCreditsKeys.status() }),
    queryClient.invalidateQueries({ queryKey: configKeys.all }),
  ]);
}

/** Said when a cancel failed for a reason other than the owner bar. */
const CANCEL_FAILED = 'Couldn’t cancel linking. Try again.';

/** Extract a friendly message from a transport error. */
function cloudErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Couldn’t reach the DorkOS cloud. Try again shortly.';
}

/**
 * Own the account-link flow: settled summary, device-flow codes, live polling,
 * and the link/unlink actions. See the module doc for the independence contract
 * and for why every caller shares one flow.
 */
export function useCloudLink(): UseCloudLink {
  const transport = useTransport();
  const queryClient = useQueryClient();

  const summary = useCloudStatus();

  const { data: flow } = useQuery<LinkFlowEntry>({
    queryKey: cloudLinkFlowKey,
    // Never fetched: the entry is written by `start`/`cancel`/`unlink` alone.
    queryFn: () => queryClient.getQueryData<LinkFlowEntry>(cloudLinkFlowKey) ?? NO_FLOW,
    initialData: NO_FLOW,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const setFlow = useCallback(
    (patch: Partial<LinkFlowEntry> | null) =>
      queryClient.setQueryData<LinkFlowEntry>(cloudLinkFlowKey, (prev) =>
        patch === null ? NO_FLOW : { ...(prev ?? NO_FLOW), ...patch }
      ),
    [queryClient]
  );

  const [unlinking, setUnlinking] = useState(false);
  // Local on purpose: an unlink refusal belongs to the panel that asked.
  const [unlinkError, setUnlinkError] = useState<string | null>(null);

  // The landing, read off the poll itself rather than an effect, so it runs
  // once per answer however many surfaces subscribe. It is not awaited by the
  // poll: the refreshes it starts are reads of their own, and the flow state
  // must reach every reader without waiting on them.
  const readStatus = useCallback(async (): Promise<CloudLinkStatus | null> => {
    const before = queryClient.getQueryData<CloudLinkStatus | null>(cloudLinkStatusKey);
    const next = await transport.getCloudLinkStatus();
    const current = queryClient.getQueryData<LinkFlowEntry>(cloudLinkFlowKey) ?? NO_FLOW;
    // The server names the one code it is waiting on. A different one means
    // another tab started a new link: the code this tab held is dead, so it is
    // dropped, and this tab no longer started anything.
    if (
      next.state === 'pending' &&
      next.pending &&
      current.codes &&
      next.pending.userCode !== current.codes.userCode
    ) {
      queryClient.setQueryData<LinkFlowEntry>(cloudLinkFlowKey, {
        ...current,
        codes: null,
        origin: null,
      });
    }
    // A code this tab started counts as landed only when the server says THAT
    // code was approved. Another tab's approval, and a relink that did not
    // replace the link (the server names no code for one), record nothing.
    if (
      next.state === 'linked' &&
      next.approvedCode !== undefined &&
      current.codes?.userCode === next.approvedCode &&
      current.landed?.userCode !== next.approvedCode
    ) {
      queryClient.setQueryData<LinkFlowEntry>(cloudLinkFlowKey, {
        ...current,
        landed: { userCode: next.approvedCode, origin: current.origin },
      });
    }
    if (before?.state === 'pending' && next.state === 'linked') void land(queryClient);
    return next;
  }, [transport, queryClient]);

  const status = useQuery<CloudLinkStatus | null>({
    queryKey: cloudLinkStatusKey,
    queryFn: readStatus,
    retry: false,
    // Always stale, never the app's 30-second default: a tab the person comes
    // back to must read the flow on focus, or it would keep offering a new
    // start while another tab's code is already waiting.
    staleTime: 0,
    // Opted back in: the app's default no longer re-reads on focus (DOR-2896),
    // and this flow can move in another tab with no event to say so.
    refetchOnWindowFocus: true,
    // Poll while a link waits for approval, whichever tab started it; every
    // terminal state stops it.
    refetchInterval: (query) => (query.state.data?.state === 'pending' ? POLL_INTERVAL_MS : false),
    // A hidden tab keeps polling only for a code it started; any other tab
    // reads the flow again when it is shown.
    refetchIntervalInBackground: flow.codes !== null,
  });
  const linkStatus = status.data ?? null;

  // A link that ended somewhere else (the account was deleted, or this
  // computer was unlinked on the web) reaches this panel as the shared summary
  // turning unlinked. The flow state read on mount still says "linked", so read
  // it again rather than keep showing an account that has gone. A device flow
  // in progress owns the flow state and is left alone.
  const wasLinked = useRef<boolean | undefined>(undefined);
  const linkedNow = summary.data?.linked;
  useEffect(() => {
    const before = wasLinked.current;
    wasLinked.current = linkedNow;
    if (before !== true || linkedNow !== false) return;
    const inFlight = queryClient.getQueryData<LinkFlowEntry>(cloudLinkFlowKey) ?? NO_FLOW;
    if (inFlight.codes || inFlight.starting) return;
    transport
      .getCloudLinkStatus()
      .then((s) => queryClient.setQueryData(cloudLinkStatusKey, s))
      // The summary still drives the view once the flow state is cleared.
      .catch(() => queryClient.setQueryData(cloudLinkStatusKey, null));
  }, [linkedNow, transport, queryClient]);

  const start = useCallback(
    async (options: StartCloudLinkOptions = {}): Promise<string | null> => {
      // Named before the request, so a start that fails says so on the surface
      // that asked, never on whichever surface started the last one.
      // A start that names nothing keeps the name the last one chose, so "Get a
      // new code" links under the same name.
      const previous = queryClient.getQueryData<LinkFlowEntry>(cloudLinkFlowKey) ?? NO_FLOW;
      const deviceName = options.deviceName ?? previous.deviceName;
      setFlow({ starting: true, startError: null, origin: options.origin ?? null, deviceName });
      // A mount-time read still in flight must not land over the `pending`
      // this start is about to write.
      await queryClient.cancelQueries({ queryKey: cloudLinkStatusKey });
      try {
        const codes = await transport.startCloudLink(deviceName ? { deviceName } : {});
        setFlow({ codes, starting: false });
        queryClient.setQueryData(cloudLinkStatusKey, PENDING);
        return codes.userCode;
      } catch (err) {
        setFlow({ starting: false, startError: cloudErrorMessage(err) });
        return null;
      }
    },
    [transport, queryClient, setFlow]
  );

  const restart = useCallback(() => {
    const previous = queryClient.getQueryData<LinkFlowEntry>(cloudLinkFlowKey) ?? NO_FLOW;
    return start(previous.origin !== null ? { origin: previous.origin } : {});
  }, [queryClient, start]);

  const cancel = useCallback(async () => {
    const before = queryClient.getQueryData<LinkFlowEntry>(cloudLinkFlowKey) ?? NO_FLOW;
    setFlow(null);
    await queryClient.cancelQueries({ queryKey: cloudLinkStatusKey });
    try {
      queryClient.setQueryData(cloudLinkStatusKey, await transport.cancelCloudLink());
    } catch (err) {
      // Nothing says the server stopped waiting (a 404 may be a route an update
      // removed), so the code stays, the failure is said, and the flow re-read.
      const refused = (err as { status?: unknown }).status === 403;
      setFlow({ ...before, startError: refused ? cloudErrorMessage(err) : CANCEL_FAILED });
      await queryClient.invalidateQueries({ queryKey: cloudLinkStatusKey });
      // The flow ended anyway: nothing is left to cancel, so say nothing.
      const now = queryClient.getQueryData<CloudLinkStatus | null>(cloudLinkStatusKey);
      if (!refused && now && now.state !== 'pending') setFlow({ startError: null });
    }
    await queryClient.invalidateQueries({ queryKey: cloudStatusKey });
  }, [transport, queryClient, setFlow]);

  const unlink = useCallback(async () => {
    setUnlinking(true);
    setUnlinkError(null);
    try {
      await transport.unlinkCloud();
      setFlow(null);
      await queryClient.cancelQueries({ queryKey: cloudLinkStatusKey });
      queryClient.setQueryData(cloudLinkStatusKey, IDLE);
      // Optimistically settle the summary so the panel returns to idle at once;
      // the invalidation then reconciles with the server.
      queryClient.setQueryData<CloudLinkSummary>(cloudStatusKey, {
        linked: false,
        accountLabel: null,
        lastHeartbeatAt: null,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: cloudStatusKey }),
        queryClient.invalidateQueries({ queryKey: cloudCreditsKeys.status() }),
        invalidateAccountReads(queryClient),
      ]);
    } catch (err) {
      // Unlink failed (refused, or the local server call errored): the instance
      // was not unlinked, so leave the panel in the linked view, say why, and
      // let the user retry. Caught so a rejected transport call never becomes
      // an unhandled rejection.
      setUnlinkError(cloudErrorMessage(err));
    } finally {
      setUnlinking(false);
    }
  }, [transport, queryClient, setFlow]);

  const view = useMemo<CloudLinkView>(() => {
    const flowState = linkStatus?.state;

    // An active device flow (codes in hand) shows the pending view.
    // An active device flow shows the pending view: the code the server says
    // it is waiting on (the same in every tab), else the one this tab holds.
    const codes = flowState === 'pending' ? (linkStatus?.pending ?? flow.codes) : null;
    if (codes) {
      // The filled-in address rides this tab's own codes when the server's
      // flow read leaves it out.
      const complete =
        codes.verificationUriComplete ??
        (flow.codes?.userCode === codes.userCode ? flow.codes.verificationUriComplete : undefined);
      return {
        kind: 'pending',
        userCode: codes.userCode,
        verificationUri: codes.verificationUri,
        ...(complete ? { verificationUriComplete: complete } : {}),
        expiresAt: codes.expiresAt,
        ...(codes.deviceName ? { deviceName: codes.deviceName } : {}),
      };
    }
    // Terminal flow states surface whether or not we still hold the codes.
    if (flowState === 'denied') return { kind: 'denied' };
    if (flowState === 'expired') return { kind: 'expired' };
    if (flowState === 'unlinked') return { kind: 'revoked' };
    if (flowState === 'linked') {
      return {
        kind: 'linked',
        accountLabel: linkStatus?.accountLabel ?? summary.data?.accountLabel ?? null,
        lastHeartbeatAt: linkStatus?.lastHeartbeatAt ?? summary.data?.lastHeartbeatAt ?? null,
        ...(linkStatus?.relinkOutcome ? { relinkOutcome: linkStatus.relinkOutcome } : {}),
      };
    }

    // No decisive flow state — fall back to the settled summary.
    if (summary.isLoading && !summary.data) return { kind: 'loading' };
    if (summary.data?.linked) {
      return {
        kind: 'linked',
        accountLabel: summary.data.accountLabel,
        lastHeartbeatAt: summary.data.lastHeartbeatAt,
      };
    }
    const suggested = linkStatus?.suggestedDeviceName;
    return suggested ? { kind: 'idle', suggestedDeviceName: suggested } : { kind: 'idle' };
  }, [flow.codes, linkStatus, summary.data, summary.isLoading]);

  return {
    view,
    start,
    restart,
    unlink,
    cancel,
    starting: flow.starting,
    unlinking,
    startError: flow.startError,
    unlinkError,
    origin: flow.origin,
    landed: flow.landed,
  };
}
