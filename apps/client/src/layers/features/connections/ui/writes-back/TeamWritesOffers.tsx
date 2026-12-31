import { useEffect, useId, useRef, useState } from 'react';
import type { ConnectorConnectionSummary } from '@dorkos/shared/connector-resource-schemas';
import { useConnectorConnections } from '@/layers/entities/connectors';
import { Button } from '@/layers/shared/ui';
import { accountOnOneLine } from '../../lib/app-list';
import { useDismissTeamWritesOffer, useSetTeamWrites } from '../../model/use-writes-back';
import { SwitchNotSaved } from './SwitchNotSaved';
import {
  TEAM_WRITES_NO,
  TEAM_WRITES_QUESTION,
  TEAM_WRITES_YES,
  TeamWritesAsk,
} from './TeamWritesAsk';

/** What the person answered, and what the card says after. */
const ANSWERED = {
  on: 'Agents you made can now update Linear. Change this in Connections.',
  'not-now': 'You can turn this on later in Connections.',
} as const;

/** One account's card: its offer, or the answer just given to it. */
export interface TeamWritesOfferItem {
  /** The connected account, as the list has it. */
  connection: ConnectorConnectionSummary;
  /** The answer given on this page, if any. */
  answered?: keyof typeof ANSWERED;
}

/**
 * The accounts whose team-writes offer waits under Needs you, and the ones answered while this page
 * is open: the server drops an offer once it is answered, and the card stays to say what it did.
 */
export function useTeamWritesOffers() {
  const { data } = useConnectorConnections();
  const [answers, setAnswers] = useState<Record<string, keyof typeof ANSWERED>>({});
  const items = (data?.connections ?? []).flatMap((connection): TeamWritesOfferItem[] => {
    const answered = answers[connection.connectionId];
    return answered || connection.teamWritesOffer ? [{ connection, answered }] : [];
  });
  return {
    items,
    onAnswered: (connectionId: string, answer: keyof typeof ANSWERED) =>
      setAnswers((before) => ({ ...before, [connectionId]: answer })),
  };
}

/**
 * One account's offer, whole on the page: no dialog to open, so everything it asks is read before
 * either button. It comes by itself once DorkOS has checked the account, and "Not now" is
 * remembered.
 */
export function TeamWritesOfferCard({
  item: { connection, answered },
  onAnswered,
}: {
  item: TeamWritesOfferItem;
  onAnswered: (connectionId: string, answer: keyof typeof ANSWERED) => void;
}) {
  const { connectionId } = connection;
  const titleId = useId();
  const turnOn = useSetTeamWrites(connectionId);
  const dismiss = useDismissTeamWritesOffer(connectionId);
  const answering = turnOn.isPending || dismiss.isPending;
  const done = useRef<HTMLParagraphElement>(null);
  // The buttons go with the answer, so focus moves to what it says, never to nothing.
  useEffect(() => {
    if (answered) done.current?.focus();
  }, [answered]);

  if (answered) {
    return (
      <li>
        <p ref={done} tabIndex={-1} role="status" className="px-2.5 py-3 text-sm outline-none">
          {ANSWERED[answered]}
        </p>
      </li>
    );
  }
  return (
    <li
      aria-labelledby={titleId}
      data-testid={`needs-you-team-writes-${connectionId}`}
      className="bg-background/60 space-y-3 rounded-lg p-3"
    >
      <div>
        <h3 id={titleId} className="text-sm font-medium">
          {TEAM_WRITES_QUESTION}
        </h3>
        {/* Always named: the yes is for this account, and DorkOS can't tell whose workspace it is. */}
        <p className="text-sm break-words">{accountOnOneLine(connection)}</p>
      </div>
      <TeamWritesAsk />
      <div className="flex flex-col gap-2 md:flex-row">
        <Button
          size="sm"
          className="max-md:min-h-11"
          disabled={answering}
          aria-busy={turnOn.isPending || undefined}
          onClick={() => {
            dismiss.reset();
            turnOn.mutate(true, { onSuccess: () => onAnswered(connectionId, 'on') });
          }}
        >
          {TEAM_WRITES_YES}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="max-md:min-h-11"
          disabled={answering}
          aria-busy={dismiss.isPending || undefined}
          onClick={() => {
            turnOn.reset();
            dismiss.mutate(undefined, { onSuccess: () => onAnswered(connectionId, 'not-now') });
          }}
        >
          {TEAM_WRITES_NO}
        </Button>
      </div>
      <SwitchNotSaved error={turnOn.error ?? dismiss.error} />
    </li>
  );
}
