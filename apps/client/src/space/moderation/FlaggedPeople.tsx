import { Button } from '@dork-labs/ui';
import { useCallback, useState } from 'react';
import type {
  CommunityWireMemberReport as Report,
  CommunityWireMemberReportResolveRequest as Resolution,
} from '@dorkos/shared/community-wire';
import { describeError, request } from '../api.js';
import { BanDialog } from '../components/members/BanDialogs.js';
import { outranks, type Perform } from '../components/members/SpaceMembers.js';
import type { Member } from '../types.js';
import { MuteDialog } from './MuteDialog.js';
import { announceReportsChanged, useReportsRefresh } from './OpenReportBadge.js';
import { REPORT_REASON_LABELS } from './ReportQueue.js';

/** Everyone's reports of one person, together. */
type Flagged = { subject: Report['subject']; reports: Report[] };

/** One card for each person, in the order the server lists them. */
function byPerson(reports: Report[]): Flagged[] {
  const people = new Map<string, Flagged>();
  for (const report of reports) {
    const held = people.get(report.subject.memberId);
    if (held) held.reports.push(report);
    else people.set(report.subject.memberId, { subject: report.subject, reports: [report] });
  }
  return [...people.values()];
}

/** What became of one resolved report. */
function outcome(report: Report): string {
  if (report.status === 'dismissed') return ' · Dismissed';
  return report.action ? ` · ${report.action === 'mute' ? 'Muted' : 'Banned'}` : '';
}

const read = (status: 'open' | 'resolved') =>
  request<{ reports: Report[] }>(`/api/v1/member-reports?status=${status}`).then(
    (body) => body.reports
  );

/**
 * Flagged people, for owners and admins: one card per person with every report of them, because
 * acting on one closes them all. Only what this moderator may do to that person is offered. It is
 * hidden while there is nothing open or resolved to show.
 */
export function FlaggedPeople({
  me,
  busy,
  perform,
}: {
  me: Member;
  busy: boolean;
  perform: Perform;
}) {
  const [showing, setShowing] = useState<'open' | 'resolved'>('open');
  const [reports, setReports] = useState<{ open: Report[]; resolved: Report[] }>({
    open: [],
    resolved: [],
  });
  const [error, setError] = useState('');
  const [muting, setMuting] = useState<Flagged | null>(null);
  const [banning, setBanning] = useState<Flagged | null>(null);
  const reload = useCallback(async () => {
    try {
      const [open, resolved] = await Promise.all([read('open'), read('resolved')]);
      setReports({ open, resolved });
      setError('');
    } catch (cause) {
      setError(describeError(cause));
    }
  }, []);
  useReportsRefresh(true, reload);
  if (!error && reports.open.length === 0 && reports.resolved.length === 0) return null;
  function resolve(person: Flagged, resolution: Resolution, success: string) {
    void perform(
      () => request(`/api/v1/member-reports/${person.reports[0]!.id}/resolve`, 'POST', resolution),
      success
    ).then(announceReportsChanged);
  }
  const people = byPerson(reports[showing]);
  return (
    <section className="panel" aria-labelledby="flagged-people-title">
      <div className="row justify-between">
        <h3 id="flagged-people-title">Flagged people</h3>
        <Button
          variant="ghost"
          onClick={() => setShowing(showing === 'open' ? 'resolved' : 'open')}
        >
          {showing === 'open' ? 'Show resolved' : 'Show open'}
        </Button>
      </div>
      {error && (
        <p className="small muted" role="alert">
          {error}
        </p>
      )}
      {!error && people.length === 0 && (
        <p className="small muted">
          {showing === 'open' ? 'Nobody flagged.' : 'Nothing resolved yet.'}
        </p>
      )}
      {people.map((person) => {
        const { subject } = person;
        return (
          <article
            className="border-b border-[var(--line)] py-2"
            key={subject.memberId}
            aria-label={subject.displayName}
          >
            <p className="mb-1 [overflow-wrap:anywhere]">
              <strong>{subject.displayName}</strong>
              {subject.handle && <span className="small muted"> @{subject.handle}</span>}
            </p>
            <ul className="mb-1">
              {person.reports.map((report) => (
                <li className="small mb-1" key={report.id}>
                  <span className="muted">
                    {REPORT_REASON_LABELS[report.reason]} · From{' '}
                    {report.reporter?.displayName ?? 'a former member'}
                    {outcome(report)}
                  </span>
                  {report.note && <div className="[overflow-wrap:anywhere]">“{report.note}”</div>}
                </li>
              ))}
            </ul>
            {showing === 'open' && (
              <div className="row">
                {subject.active && outranks(me, subject) && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    aria-label={`Mute ${subject.displayName}`}
                    onClick={() => setMuting(person)}
                  >
                    Mute
                  </Button>
                )}
                {/* A former member's role is history, so any moderator may ban them. */}
                {(!subject.active || outranks(me, subject)) && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    aria-label={`Ban ${subject.displayName}`}
                    onClick={() => setBanning(person)}
                  >
                    Ban
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Dismiss reports about ${subject.displayName}`}
                  onClick={() =>
                    resolve(
                      person,
                      { action: 'dismiss' },
                      person.reports.length === 1 ? 'Report dismissed.' : 'Reports dismissed.'
                    )
                  }
                >
                  Dismiss
                </Button>
              </div>
            )}
          </article>
        );
      })}
      {muting && (
        <MuteDialog
          name={muting.subject.displayName}
          busy={busy}
          onClose={() => setMuting(null)}
          onMute={(minutes) => {
            const person = muting;
            setMuting(null);
            resolve(person, { action: 'mute', minutes }, 'Member muted.');
          }}
        />
      )}
      {banning && (
        <BanDialog
          name={banning.subject.displayName}
          busy={busy}
          onClose={() => setBanning(null)}
          onBan={(reason) => {
            const person = banning;
            setBanning(null);
            resolve(person, { action: 'ban', ...(reason ? { reason } : {}) }, 'Member banned.');
          }}
        />
      )}
    </section>
  );
}
