import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '@dork-labs/ui';
import { ExternalLink, Flag } from 'lucide-react';
import { reportAbuseHref, useHostLinks } from '../host-links.js';

const NEW_TAB = '(opens in a new tab)';

/**
 * A link to a page the host runs. An `https:` page opens in a new tab with no opener or
 * referrer, and says so to screen readers; a `mailto:` address hands off to the mail app in
 * place, so it neither opens a tab nor claims to.
 */
function HostLink({
  href,
  className,
  buttonVariant,
  buttonSize,
  label,
  children,
}: {
  href: string;
  className?: string;
  buttonVariant?: ButtonProps['variant'];
  buttonSize?: ButtonProps['size'];
  /** Replaces the visible text as the accessible name, before the new-tab note. */
  label?: string;
  children: ReactNode;
}) {
  const mail = href.startsWith('mailto:');
  const tab = mail ? {} : ({ target: '_blank', rel: 'noopener noreferrer' } as const);
  const anchor = (
    <a
      className={className}
      href={href}
      aria-label={label ? (mail ? label : `${label} ${NEW_TAB}`) : undefined}
      {...tab}
    >
      {children}
      {!label && !mail && <span className="sr-only"> {NEW_TAB}</span>}
    </a>
  );
  return buttonVariant ? (
    <Button asChild variant={buttonVariant} size={buttonSize} className={className}>
      {anchor}
    </Button>
  ) : (
    anchor
  );
}

/** Terms and Privacy under a sign-in or sign-up form; nothing when the host set neither. */
export function HostPolicyLinks() {
  const { termsUrl, privacyUrl } = useHostLinks();
  if (!termsUrl && !privacyUrl) return null;
  return (
    <nav className="row small muted mt-6 gap-4" aria-label="Server policies">
      {termsUrl && <HostLink href={termsUrl}>Terms</HostLink>}
      {privacyUrl && <HostLink href={privacyUrl}>Privacy</HostLink>}
    </nav>
  );
}

/** The account settings panel with all three host links; nothing when the host set none. */
export function HostLinksPanel({ communityId }: { communityId: string }) {
  const { termsUrl, privacyUrl, reportAbuseUrl } = useHostLinks();
  const report = reportAbuseUrl ? reportAbuseHref(reportAbuseUrl, communityId) : null;
  if (!termsUrl && !privacyUrl && !report) return null;
  return (
    <section className="panel" aria-labelledby="host-links-title">
      <h3 id="host-links-title">This server</h3>
      <p className="small muted">The person who runs this server sets these.</p>
      <div className="row flex-wrap gap-2">
        {termsUrl && (
          <HostLink buttonVariant="secondary" href={termsUrl}>
            Terms <ExternalLink size={14} aria-hidden="true" />
          </HostLink>
        )}
        {privacyUrl && (
          <HostLink buttonVariant="secondary" href={privacyUrl}>
            Privacy <ExternalLink size={14} aria-hidden="true" />
          </HostLink>
        )}
        {report && (
          <HostLink buttonVariant="secondary" href={report}>
            Report a problem <ExternalLink size={14} aria-hidden="true" />
          </HostLink>
        )}
      </div>
    </section>
  );
}

/** A message's Report action; nothing when the host set no report address. */
export function ReportEntryLink({
  communityId,
  entryId,
}: {
  communityId: string;
  entryId: string;
}) {
  const { reportAbuseUrl } = useHostLinks();
  const report = reportAbuseUrl ? reportAbuseHref(reportAbuseUrl, communityId, { entryId }) : null;
  if (!report) return null;
  return (
    <HostLink
      buttonVariant="ghost"
      buttonSize="sm"
      className="mt-1"
      href={report}
      label="Report this message"
    >
      <Flag size={14} aria-hidden="true" /> Report
    </HostLink>
  );
}

/**
 * One file's Report action, beside its download: the report names the file, so the host can take
 * down just that file. Nothing when the host set no report address.
 */
export function ReportFileLink({
  communityId,
  entryId,
  attachmentId,
  fileName,
}: {
  communityId: string;
  entryId: string;
  attachmentId: string;
  fileName: string;
}) {
  const { reportAbuseUrl } = useHostLinks();
  const report = reportAbuseUrl
    ? reportAbuseHref(reportAbuseUrl, communityId, { entryId, attachmentId })
    : null;
  if (!report) return null;
  return (
    <HostLink
      buttonVariant="ghost"
      buttonSize="icon-md"
      className="removal-trigger"
      href={report}
      label={`Report ${fileName}`}
    >
      <Flag size={14} aria-hidden="true" />
    </HostLink>
  );
}

/**
 * "If you think this is a mistake, contact the host.", linking the host's report address with the
 * IDs of what was removed. Nothing when the host set no report address.
 */
export function ContactHostAboutRemoval({
  communityId,
  entryId,
  attachmentId,
}: {
  communityId: string;
  entryId?: string;
  attachmentId?: string;
}) {
  const { reportAbuseUrl } = useHostLinks();
  const report = reportAbuseUrl
    ? reportAbuseHref(reportAbuseUrl, communityId, { entryId, attachmentId })
    : null;
  if (!report) return null;
  return (
    <p className="small mt-1 mb-0">
      If you think this is a mistake,{' '}
      <HostLink href={report} className="inline-flex min-h-6 items-center underline">
        contact the server admin
      </HostLink>
      .
    </p>
  );
}
