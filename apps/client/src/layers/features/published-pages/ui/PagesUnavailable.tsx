import { CloudOff } from 'lucide-react';
import { useCloudStatus } from '@/layers/features/cloud-link';
import { useSettingsDeepLink } from '@/layers/shared/model';
import { EmptyState, type EmptyStateAction } from '@/layers/shared/ui';
import { NO_ANSWER, unavailableReason, unavailableText } from '../lib/page-copy';

/** Props for {@link PagesUnavailable}. */
export interface PagesUnavailableProps {
  /** The `publishing_unavailable` refusal. */
  error: unknown;
  /** Ask for the pages again. */
  onRetry: () => void;
  /** Whether that ask is running: the button waits with a spinner. */
  isRetrying: boolean;
}

/**
 * Why this install can't show published pages, with the one step that helps:
 * link an account when none is linked, or open the account when it needs a plan.
 *
 * The server says `no_account` for a linked computer too: DorkOS Cloud didn't
 * answer, or it gave one shared refusal that covers an unconfirmed email. So
 * linking is offered only once the link is known to be missing, and a linked
 * computer is told the one thing a person can check. The wait is the server's:
 * it doesn't ask Cloud again for 10 minutes after that refusal
 * (`NOT_ENABLED_MEMO_MS`). A key problem has no screen to fix it on, so it gets
 * no button.
 */
export function PagesUnavailable({ error, onRetry, isRetrying }: PagesUnavailableProps) {
  const settings = useSettingsDeepLink();
  const linked = useCloudStatus().data?.linked;
  const reason = unavailableReason(error);
  const openAccount = () => settings.open('account');

  let description = unavailableText(error) ?? NO_ANSWER;
  let action: EmptyStateAction | undefined;
  if (reason === 'plan_required') {
    action = { label: 'Open DorkOS account', onClick: openAccount };
  } else if (reason === 'no_account' && linked === false) {
    description = 'Publishing needs a linked DorkOS account with an active plan.';
    action = { label: 'Link a DorkOS account', onClick: openAccount };
  } else if (reason === 'no_account' && linked) {
    description =
      'Couldn’t turn on publishing. Try again in 10 minutes, or check your email is confirmed.';
    action = { label: 'Try again', onClick: onRetry, busy: isRetrying };
  }

  return (
    <EmptyState
      icon={CloudOff}
      headline="Can’t show published pages"
      description={description}
      action={action}
      className="py-12"
    />
  );
}
