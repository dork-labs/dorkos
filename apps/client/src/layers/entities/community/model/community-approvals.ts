/**
 * Waiting for a Community to approve this installation.
 *
 * One app-level watcher ({@link useCommunityApprovalWatcher}) checks every
 * pending connection and reports how each wait ended. Connect dialogs only
 * read: the check's state ({@link useCommunityApprovalCheck}) and the small
 * shared store ({@link useCommunityApprovalStore}) that says which wait is on
 * screen, holds the approval links a start handed out, and hands an on-screen
 * ending to its dialog instead of a toast.
 *
 * @module entities/community/model/community-approvals
 */
import { useEffect, useRef } from 'react';
import { useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { create } from 'zustand';
import type {
  CommunityConnectionDescriptor,
  CommunityConnectionPollResponse,
} from '@dorkos/shared/community-connections';
import type { Transport } from '@dorkos/shared/transport';
import type { ConfirmedCommunityAuthority } from '@/layers/shared/lib';
import { useTransport } from '@/layers/shared/model';
import {
  communityKeys,
  useCommunityConnections,
  withinCommunityAuthority,
} from './use-community-connections';
import { useConfirmedCommunityAuthority } from './use-community-navigation';
import { useJoinSpaceRequest } from './join-space-request';

/** What is known of one wait: a check's answer, or what a typed code came to. */
export type CommunityApprovalAnswer = Omit<CommunityConnectionPollResponse, 'status'> & {
  status: CommunityConnectionPollResponse['status'] | 'too-many-tries';
};

/** How a wait for approval ended. */
export type CommunityApprovalOutcome = Exclude<
  CommunityApprovalAnswer['status'],
  'pending' | 'code-required'
>;

/** One ending of an on-screen wait, numbered so a dialog handles it once. */
export interface CommunityApprovalEnding {
  id: number;
  ref: string;
  label: string;
  outcome: CommunityApprovalOutcome;
}

/** Approval links handed out by starts, for the one owner they belong to. */
interface OwnedApprovalLinks {
  address: string;
  urls: Readonly<Record<string, string>>;
}

interface CommunityApprovalState {
  /** The pending ref a connect dialog is showing now, if any. */
  onScreen: string | null;
  /** The latest ending of the wait that was on screen when it ended. */
  ending: CommunityApprovalEnding | null;
  links: OwnedApprovalLinks | null;
  show: (ref: string) => void;
  hide: (ref: string) => void;
  end: (ending: Omit<CommunityApprovalEnding, 'id'>) => void;
  rememberLink: (address: string, ref: string, url: string) => void;
  /** Drop everything held for any owner but this one (`''`: for every owner). */
  forget: (address: string) => void;
}

/** Ending ids only ever grow, so a dialog never mistakes a new ending for one it handled. */
let lastEndingId = 0;

/** The shared approval store; see the module comment. */
export const useCommunityApprovalStore = create<CommunityApprovalState>()((set) => ({
  onScreen: null,
  ending: null,
  links: null,
  show: (ref) => set({ onScreen: ref }),
  hide: (ref) => set((state) => (state.onScreen === ref ? { onScreen: null } : state)),
  end: (ending) => set({ ending: { ...ending, id: ++lastEndingId } }),
  rememberLink: (address, ref, url) =>
    set((state) => ({
      links: {
        address,
        urls: { ...(state.links?.address === address ? state.links.urls : {}), [ref]: url },
      },
    })),
  forget: (address) =>
    set((state) =>
      state.links === null || state.links.address === address
        ? { ending: null }
        : { links: null, ending: null }
    ),
}));

/**
 * The key a value is scoped to: one owner in one authority epoch. Anything
 * stored under another address belongs to an owner who is no longer here.
 *
 * @param authority - The confirmed owner, or `null` while none is.
 */
export function communityOwnerAddress(authority: ConfirmedCommunityAuthority | null): string {
  return authority ? JSON.stringify([authority.ownerKey, authority.epoch]) : '';
}

/**
 * Whether a check failed only because another check of the same connection
 * was in flight. Every open window checks, so this is routine, not a failure.
 *
 * @param error - Why the check failed.
 */
export function isPairingBusy(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 409 &&
    (error as { code?: unknown }).code === 'pairing_busy'
  );
}

/**
 * When to check a wait again: every two seconds until it is approved, then only now and then
 * while the person types the space's code, and not at all once it ended or a check failed.
 *
 * @param state - The check's state.
 */
export function approvalCheckInterval(state: {
  error: unknown;
  data: CommunityApprovalAnswer | undefined;
}): number | false {
  if (state.error) return false;
  if (!state.data || state.data.status === 'pending') return 2_000;
  return state.data.status === 'code-required' ? 10_000 : false;
}

/**
 * The one check of a wait, shared by every place that runs it.
 *
 * @param transport - Reaches this DorkOS.
 * @param client - Holds what is already known of the wait.
 * @param authority - The owner the connection belongs to.
 * @param connection - The waiting connection.
 */
export function communityApprovalQuery(
  transport: Transport,
  client: QueryClient,
  authority: ConfirmedCommunityAuthority,
  connection: CommunityConnectionDescriptor
) {
  return {
    queryKey: communityKeys.approval(authority, connection.ref),
    queryFn: () =>
      withinCommunityAuthority(authority, async (): Promise<CommunityApprovalAnswer> => {
        try {
          return await transport.pollCommunityConnection(connection.ref);
        } catch (error) {
          // Another check, or a code being sent, has it: what is known stays as it is.
          if (isPairingBusy(error))
            return (
              client.getQueryData<CommunityApprovalAnswer>(
                communityKeys.approval(authority, connection.ref)
              ) ?? { status: 'pending', connection }
            );
          throw error;
        }
      }),
    retry: false,
  } as const;
}

/**
 * Check every pending connection every two seconds, from one place in the app.
 *
 * **The checking is what finishes a pairing.** The local server claims the
 * Community's grant only when a check reaches it, so a wait nobody checks stays
 * pending however long ago the person approved it. Mounted once in the app
 * shell, it keeps running whether or not a connect dialog is open or a sidebar
 * is drawn. A check that fails stops until the person asks again; a check that
 * lost a race with another window's is treated as still waiting.
 *
 * Each ending is reported once: to the connect dialog showing that wait, or
 * otherwise as a toast. The connection list is then refreshed.
 */
export function useCommunityApprovalWatcher(): void {
  const transport = useTransport();
  const client = useQueryClient();
  const authority = useConfirmedCommunityAuthority();
  const list = useCommunityConnections();
  // A new owner, a new authority epoch, or signing out: the old owner's
  // approval links and last ending are dropped, not just hidden.
  const address = communityOwnerAddress(authority);
  useEffect(() => {
    useCommunityApprovalStore.getState().forget(address);
  }, [address]);
  const pending = authority
    ? (list.data ?? []).filter((connection) => connection.status === 'pending')
    : [];
  const checks = useQueries({
    queries: pending.map((connection) => ({
      ...communityApprovalQuery(transport, client, authority!, connection),
      refetchInterval: (query: {
        state: { error: unknown; data: CommunityApprovalAnswer | undefined };
      }) => approvalCheckInterval(query.state),
    })),
  });

  // Keyed by the answer that carried each ending: the effect below re-runs
  // whenever ANY wait ends, while earlier endings are still in the list.
  const reported = useRef(new Set<string>());
  const endings = pending.flatMap((connection, index) => {
    const check = checks[index];
    const status = check?.data?.status;
    return status && status !== 'pending' && status !== 'code-required'
      ? [{ connection, outcome: status, key: `${connection.ref}:${check.dataUpdatedAt}` }]
      : [];
  });
  const endingKey = endings.map((ending) => ending.key).join('|');
  useEffect(() => {
    if (!authority) return;
    for (const { connection, outcome, key } of endings) {
      if (reported.current.has(key)) continue;
      reported.current.add(key);
      report(connection, outcome);
      void client.invalidateQueries({ queryKey: communityKeys.connections(authority) });
    }
    // `endingKey` stands for `endings`, which is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endingKey, authority, client]);

  // A space waiting for its code, with no dialog showing it, asks once per time it is left.
  const onScreen = useCommunityApprovalStore((state) => state.onScreen);
  const codes = pending.filter(
    (connection, index) =>
      checks[index]?.data?.status === 'code-required' && connection.ref !== onScreen
  );
  const asked = useRef(new Set<string>());
  const codeKey = codes.map((connection) => connection.ref).join('|');
  useEffect(() => {
    for (const connection of codes) if (!asked.current.has(connection.ref)) askForCode(connection);
    asked.current = new Set(codes.map((connection) => connection.ref));
    // `codeKey` stands for `codes`, which is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeKey]);
}

function approvalToastId(ref: string): string {
  return `community-approval-${ref}`;
}

function askForCode({ ref, label }: CommunityConnectionDescriptor) {
  toast.info(`Enter the code to finish connecting ${label}.`, {
    id: approvalToastId(ref),
    action: {
      label: 'Enter code',
      onClick: () => useJoinSpaceRequest.getState().resume(ref),
    },
  });
}

/** What the app says once a space takes no more codes for one connection. */
export const TOO_MANY_CODES = 'Too many wrong codes. Connect again to get a new one.';

function report(connection: CommunityConnectionDescriptor, outcome: CommunityApprovalOutcome) {
  const store = useCommunityApprovalStore.getState();
  if (store.onScreen === connection.ref) {
    store.end({ ref: connection.ref, label: connection.label, outcome });
    return;
  }
  const id = approvalToastId(connection.ref);
  if (outcome === 'connected') toast.success(`${connection.label} is connected.`, { id });
  else if (outcome === 'too-many-tries') toast.warning(TOO_MANY_CODES, { id });
  else
    toast.warning(
      outcome === 'expired'
        ? `Approval for ${connection.label} ran out. Connect again.`
        : `Approval for ${connection.label} was cancelled.`,
      { id }
    );
}

/** What a connect dialog can see of one wait's check. */
export interface CommunityApprovalCheck {
  /** Approved, and waiting for the code the space's page shows. */
  needsCode: boolean;
  error: unknown;
  isFetching: boolean;
  /** Check again now, after a failed check. */
  retry: () => void;
}

/**
 * Read one pending connection's check, which {@link useCommunityApprovalWatcher}
 * runs. Reading never starts a check of its own; `retry` asks for one.
 *
 * @param connection - The pending connection on screen, or `null`.
 */
export function useCommunityApprovalCheck(
  connection: CommunityConnectionDescriptor | null
): CommunityApprovalCheck {
  const transport = useTransport();
  const client = useQueryClient();
  const authority = useConfirmedCommunityAuthority();
  const query = useQuery<CommunityApprovalAnswer>({
    queryKey:
      authority && connection
        ? communityKeys.approval(authority, connection.ref)
        : [...communityKeys.all, 'approval', 'none'],
    queryFn:
      authority && connection
        ? communityApprovalQuery(transport, client, authority, connection).queryFn
        : () => Promise.reject(new Error('Nothing is waiting for approval.')),
    retry: false,
    enabled: false,
  });
  return {
    needsCode: query.data?.status === 'code-required',
    error: query.error,
    isFetching: query.isFetching,
    retry: () => void query.refetch(),
  };
}

/**
 * Tell the watcher which wait this dialog is showing, while it shows it, so
 * that wait's ending comes here instead of as a toast.
 *
 * @param ref - The pending ref on screen, or `null`.
 */
export function useShowCommunityApproval(ref: string | null): void {
  useEffect(() => {
    if (ref === null) return;
    const { show, hide } = useCommunityApprovalStore.getState();
    show(ref);
    return () => hide(ref);
  }, [ref]);
}
