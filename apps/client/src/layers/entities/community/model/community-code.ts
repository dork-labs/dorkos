/**
 * Typing the code a space's approval page shows, to finish connecting to it.
 *
 * The app-level watcher (`community-approvals.ts`) learns that a space waits for a code. This
 * sends what the person typed and puts the answer where the watcher keeps its own, so every
 * connect screen follows one record of the wait.
 *
 * @module entities/community/model/community-code
 */
import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CommunityConnectionCodeResponse } from '@dorkos/shared/community-connections';
import { normalizePairingCode, PAIRING_CODE_LENGTH } from '@dorkos/shared/community-wire';
import { useTransport } from '@/layers/shared/model';
import { isPairingBusy, type CommunityApprovalAnswer } from './community-approvals';
import { communityKeys, withinCommunityAuthority } from './use-community-connections';
import { useConfirmedCommunityAuthority } from './use-community-navigation';

/** How often a code is sent again while a check of the same connection is still finishing. */
const BUSY_RETRIES = 5;
const BUSY_RETRY_MS = 400;

/** One code field: what it holds, whether it can be sent, and what the last try came to. */
export interface CommunityCodeEntry {
  /** The form the field is in, so a button elsewhere in the dialog can send it. */
  formId: string;
  /** What the field shows: `ABCD-2345`. */
  code: string;
  /** Every character is there and no try is running. */
  canSubmit: boolean;
  isPending: boolean;
  /** What to say about the last try, or `null`. */
  error: string | null;
  /** Counts tries, so a second wrong code is announced and selected like the first. */
  tries: number;
  change: (typed: string) => void;
  submit: () => void;
}

/**
 * A typed code as the field shows it: upper case, with a dash in the middle.
 *
 * @param typed - What the person typed or pasted.
 */
export function formatPairingCode(typed: string): string {
  const code = normalizePairingCode(typed).slice(0, PAIRING_CODE_LENGTH);
  const half = PAIRING_CODE_LENGTH / 2;
  return code.length > half ? `${code.slice(0, half)}-${code.slice(half)}` : code;
}

/**
 * The code field for one waiting connection. A different connection starts empty.
 *
 * @param ref - The connection waiting for its code, or `null` while none is.
 */
export function useCommunityCodeEntry(ref: string | null): CommunityCodeEntry {
  const transport = useTransport();
  const client = useQueryClient();
  const authority = useConfirmedCommunityAuthority();
  const formId = useId();
  const [typed, setTyped] = useState<{ ref: string | null; code: string }>({ ref, code: '' });
  const code = typed.ref === ref ? typed.code : '';

  const send = useMutation({
    mutationFn: async (sent: { ref: string; code: string }) => {
      if (!authority) throw new Error('Community owner is still loading.');
      const answer = await withinCommunityAuthority(authority, () =>
        transport.submitCommunityConnectionCode(sent.ref, sent.code)
      );
      const key = communityKeys.approval(authority, sent.ref);
      // A check already on its way would put back the state from before this code.
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<CommunityApprovalAnswer>(key, approvalAnswer(answer));
      return answer;
    },
    retry: (failures, error) => isPairingBusy(error) && failures < BUSY_RETRIES,
    retryDelay: BUSY_RETRY_MS,
  });
  const current = send.variables?.ref === ref;
  const canSubmit =
    ref !== null && !send.isPending && normalizePairingCode(code).length === PAIRING_CODE_LENGTH;

  return {
    formId,
    code,
    canSubmit,
    isPending: current && send.isPending,
    error: current ? codeError(send.data, send.isError) : null,
    tries: send.submittedAt,
    change: (next) => {
      setTyped({ ref, code: formatPairingCode(next) });
      if (!send.isPending) send.reset();
    },
    submit: () => {
      if (canSubmit) send.mutate({ ref, code });
    },
  };
}

/** What the watcher would have read, had it asked after this code. */
function approvalAnswer(answer: CommunityConnectionCodeResponse): CommunityApprovalAnswer {
  return answer.status === 'wrong-code'
    ? { ...answer, status: 'code-required' }
    : { ...answer, status: answer.status };
}

function codeError(
  answer: CommunityConnectionCodeResponse | undefined,
  failed: boolean
): string | null {
  if (failed) return 'Couldn’t check the code. Try again.';
  if (answer?.status !== 'wrong-code') return null;
  const left = answer.codeTriesLeft;
  if (left === undefined) return 'That code didn’t match. Try again.';
  return `That code didn’t match. ${left} ${left === 1 ? 'try' : 'tries'} left.`;
}
