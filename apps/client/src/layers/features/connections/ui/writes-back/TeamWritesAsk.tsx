/** The question, on the card under Needs you and in the switch's dialog. */
export const TEAM_WRITES_QUESTION = 'Let agents you made update Linear without asking?';

/** What turning it on allows. */
export const TEAM_WRITES_ALLOWS =
  'They can create and edit issues and comments, even after reading outside text.';

/** What turning it on costs: true whether or not the person trusts Linear, so always said. */
const TEAM_WRITES_ENDS_TRUST =
  'Once on, reading a connected Linear account counts as outside text, even a trusted one.';

/** That the cost stays: what agents wrote there is still there. */
const TEAM_WRITES_ENDS_TRUST_FOR_GOOD = 'That can’t be undone, even by turning it off.';

/** What that cost means day to day. */
const TEAM_WRITES_ASKS_MORE = 'It also means agents may ask you more often about other things.';

/** Said wherever it is turned on: a stricter agent setting doesn't hold these back. */
export const TEAM_WRITES_INCLUDES = 'Includes agents set to Ask first.';

/** The yes. It answers the whole list above it, so there is nothing to tick. */
export const TEAM_WRITES_YES = 'None of these, turn on';

/** The no, which leaves everything as it is. */
export const TEAM_WRITES_NO = 'Not now';

/** The ways Linear itself can show an issue to people outside the team. */
const WAYS_OUT = [
  'Two-way GitHub issue sync',
  'Issue details Linear posts on pull requests in public repos',
  'Slack channels people outside your team can read',
  'Linear Asks or email replies',
];

/**
 * Everything a person reads before letting the agents they made change Linear's issues and comments
 * without asking: what it allows, what still asks, and what to check in Linear first, since DorkOS
 * can't see every way Linear sends an issue out. Linear is the one app it is offered for.
 */
export function TeamWritesAsk() {
  return (
    <div className="text-muted-foreground space-y-3 text-sm">
      <div className="space-y-1">
        <p>{TEAM_WRITES_ALLOWS}</p>
        <p>Each change shows in Activity.</p>
        <p>Deleting still asks.</p>
        <p>{TEAM_WRITES_ENDS_TRUST}</p>
        <p>{TEAM_WRITES_ENDS_TRUST_FOR_GOOD}</p>
        <p>{TEAM_WRITES_ASKS_MORE}</p>
      </div>
      <div className="space-y-1">
        <p>First, check whether Linear sends issues outside your team through:</p>
        <ul className="list-disc space-y-1 pl-5">
          {WAYS_OUT.map((way) => (
            <li key={way}>{way}</li>
          ))}
        </ul>
        <p>If any is on, or you’re not sure, choose {TEAM_WRITES_NO}.</p>
      </div>
      <p>{TEAM_WRITES_INCLUDES}</p>
    </div>
  );
}
