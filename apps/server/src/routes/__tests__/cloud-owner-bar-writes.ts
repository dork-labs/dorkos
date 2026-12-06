/**
 * Every DorkOS account write `cloud-owner-bar.test.ts` drives, with the spy
 * each reaches when allowed. Its own file so the test stays under its line
 * budget; the spies are the test's own mocks, handed in.
 *
 * @module routes/__tests__/cloud-owner-bar-writes
 */
import type { Mock } from 'vitest';

/** One account write: how to call it, and the spy it reaches when allowed. */
export interface Write {
  name: string;
  method: 'post' | 'put' | 'delete';
  path: string;
  body?: object;
  effect: Mock;
  /** Completes "Only the owner of this DorkOS can …". */
  action: string;
}

/** The spies the writes reach, as the test mocks them. */
type Spies = Record<
  'billing' | 'credits' | 'hosted' | 'manager' | 'moveUploads' | 'plan' | 'uploads',
  Record<string, unknown>
>;

/**
 * The writes, in the order the test drives them.
 *
 * @param spies - The test's mocked services.
 */
export function accountWrites({
  billing,
  credits,
  hosted,
  manager,
  moveUploads,
  plan,
  uploads,
}: Spies): Write[] {
  const spy = (fn: unknown) => fn as Mock;
  return [
    {
      name: 'start a link',
      method: 'post',
      path: '/link-flows',
      effect: spy(manager.startLink),
      action: 'link this computer to a DorkOS account',
    },
    {
      name: 'cancel a link',
      method: 'delete',
      path: '/link-flows/current',
      effect: spy(manager.cancelLink),
      action: 'stop linking this computer to a DorkOS account',
    },
    {
      name: 'unlink',
      method: 'delete',
      path: '/account-link',
      effect: spy(manager.unlink),
      action: 'unlink this computer from its DorkOS account',
    },
    {
      name: 'check the link',
      method: 'post',
      path: '/account-link/checks',
      effect: spy(manager.checkLink),
      action: 'check this computer’s DorkOS account link',
    },
    {
      name: 'assign a seat',
      method: 'post',
      path: '/seats/seat_1/assign',
      body: { subject: { kind: 'user', id: 'acct_1' } },
      effect: spy(plan.assignSeat),
      action: 'change who holds a seat',
    },
    {
      name: 'release a seat',
      method: 'delete',
      path: '/seats/seat_1/assignment',
      effect: spy(plan.releaseSeat),
      action: 'change who holds a seat',
    },
    ...(['portal', 'topup', 'checkout'] as const).map((page): Write => ({
      name: `open the ${page} page`,
      method: 'post',
      path: `/billing/${page}`,
      body: page === 'checkout' ? { skuId: 'sku_1' } : {},
      effect: spy(billing.openBillingPage),
      action: 'open billing for the DorkOS account',
    })),
    {
      name: 'request an export',
      method: 'post',
      path: '/account/exports',
      effect: spy(billing.requestAccountExport),
      action: 'export the DorkOS account’s data',
    },
    {
      name: 'request deletion',
      method: 'post',
      path: '/account/deletion',
      effect: spy(billing.requestAccountDeletion),
      action: 'delete the DorkOS account',
    },
    {
      name: 'choose a credits default',
      method: 'put',
      path: '/credits/default',
      body: { runtime: 'claude-code', useCredits: false },
      effect: spy(credits.setCreditsDefault),
      action: 'choose what runs on DorkOS credits',
    },
    {
      name: 'undo the credits DorkOS filled',
      method: 'post',
      path: '/credits/undo-filled',
      effect: spy(credits.undoFilledDefaults),
      action: 'choose what runs on DorkOS credits',
    },
    {
      name: 'dismiss a credits notice',
      method: 'post',
      path: '/credits/notices/dismiss',
      body: { kind: 'offer' },
      effect: spy(credits.dismissCreditsNotice),
      action: 'dismiss a note about DorkOS credits',
    },
    {
      name: 'start a space',
      method: 'post',
      path: '/communities',
      body: { idempotencyKey: 'k1', name: 'Team' },
      effect: spy(hosted.startCommunity),
      action: 'start a space on the DorkOS account',
    },
    {
      name: 'start a move',
      method: 'post',
      path: '/communities/moves?idempotencyKey=k1&name=Team',
      effect: spy(moveUploads.stageArchive),
      action: 'move a space to the DorkOS account',
    },
    {
      name: 'cancel a move',
      method: 'post',
      path: '/communities/moves/move_1/cancel',
      effect: spy(hosted.cancelMove),
      action: 'move a space to the DorkOS account',
    },
    {
      name: 'resend a move',
      method: 'put',
      path: '/communities/moves/move_1/file',
      effect: spy(uploads.retry),
      action: 'move a space to the DorkOS account',
    },
    {
      name: 'take a claim link',
      method: 'post',
      path: '/communities/c_1/claim-link',
      effect: spy(hosted.takeClaimLink),
      action: 'open the link that makes someone a space’s owner',
    },
    {
      name: 'keep a space',
      method: 'post',
      path: '/communities/c_1/keep',
      body: { expectedHeldCommunityIds: [] },
      effect: spy(hosted.keepCommunity),
      action: 'choose which spaces stay open',
    },
    {
      name: 'reopen a space',
      method: 'post',
      path: '/communities/c_1/restorations',
      effect: spy(hosted.restoreCommunity),
      action: 'choose which spaces stay open',
    },
  ];
}
