import { useState } from 'react';

import { useConfig } from '@/layers/entities/config';
import { useAppStore } from '@/layers/shared/model';
import {
  TelemetryChoiceMoment,
  TelemetryConsentMoment,
  TelemetryInformMoment,
  accountLinkTurnedOff,
  browserRegionSignals,
  telemetryCardOwed,
  telemetryCardVariant,
} from '@/layers/features/telemetry-consent';
import { TrustNoticeMoment, isTrustNoticeEligible } from '@/layers/features/trust-notice';

import { MOMENT_PRIORITY, type MomentDescriptor } from './moment-descriptor';

/**
 * Telemetry-consent descriptor — the low rung. Picks the card's variant
 * ({@link telemetryCardVariant}): today's invitation while the per-build
 * default is off, else the informing card or the explicit choice (ADR
 * 261122-133041). Today's card and the choice stay owed until an answer.
 *
 * ## Keeping a card up once its render is recorded
 *
 * The informing card is owed only until the server records it rendered,
 * which happens as it mounts. Read naively, the record would make the moment
 * ineligible and the host would take the dialog down under the person reading
 * it. So once this launch has found the card owed it stays eligible for the
 * rest of the launch, until the person answers or closes it; the next launch
 * reads the record and does not show it again.
 *
 * Exported so the rail's extension contract is testable: this is the shape every
 * future moment copies.
 */
export function useTelemetryMomentDescriptor(): MomentDescriptor | null {
  const { data: config } = useConfig();
  const telemetry = config?.telemetry;
  const [browser] = useState(browserRegionSignals);
  const variant = telemetryCardVariant(telemetry, browser);
  const owedNow = telemetryCardOwed(telemetry, variant);
  const [owedThisLaunch, setOwedThisLaunch] = useState(false);
  // Held from when the card was found owed: its own render settles the record.
  const [cardFacts, setCardFacts] = useState(telemetry?.sharingCard);
  // Adjusting state during render, the same shape `MomentHost` uses; it runs once.
  if (owedNow && !owedThisLaunch) {
    setOwedThisLaunch(true);
    setCardFacts(telemetry?.sharingCard);
  }
  if (telemetry?.userHasDecided || !(owedNow || owedThisLaunch)) return null;
  const linkTurnedOff = accountLinkTurnedOff(telemetry);
  return {
    id: 'telemetry-consent',
    priority: MOMENT_PRIORITY.low,
    // Today's card and the choice close themselves by answering: both buttons
    // write `userHasDecided`, this hook then returns null, and the host takes
    // the dialog down. The informing card's "Got it" closes it with `onClose`.
    render: ({ onClose }) =>
      variant === 'inform' ? (
        <TelemetryInformMoment onClose={onClose} linkTurnedOff={linkTurnedOff} facts={cardFacts} />
      ) : variant === 'choice' ? (
        <TelemetryChoiceMoment linkTurnedOff={linkTurnedOff} />
      ) : (
        <TelemetryConsentMoment />
      ),
  };
}

/**
 * Trust-notice descriptor — the high rung, shown once to say agents now work
 * without asking (spec `trusted-by-default-flip` §5.8). It outranks the
 * telemetry invitation below it: it describes how the install already behaves.
 *
 * Eligibility is {@link isTrustNoticeEligible}: config loaded, onboarding over,
 * `ui.trustNoticeSeenAt` still null, and the install on Trusted. The rail's own
 * rules (no moment over the onboarding overlay or in the launch the first run
 * ended in, at most one moment per launch, nothing from an unconfirmed cache)
 * are the host's job and are deliberately not repeated here.
 */
export function useTrustNoticeMomentDescriptor(): MomentDescriptor | null {
  const { data: config } = useConfig();
  if (!isTrustNoticeEligible(config)) return null;
  return {
    id: 'trust-notice',
    priority: MOMENT_PRIORITY.high,
    render: ({ onClose }) => (
      <TrustNoticeMoment
        onClose={onClose}
        sharedConnectionIds={config?.permissions?.sharedAtUpgrade ?? []}
      />
    ),
  };
}

/**
 * Collects every eligible one-time moment for the current app state. The host
 * ranks the result and opens the highest-priority one — at most one per app
 * launch. Add a moment by writing a descriptor hook and appending its result
 * here — no other wiring is required.
 *
 * Persistence is each moment's own concern, expressed through a real state field
 * the moment already owns (telemetry has `telemetry.userHasDecided`). There is
 * deliberately no `shownMoments` ledger: a parallel record of what has been shown
 * drifts from the state it is supposed to mirror, and there is nothing it could
 * record that the moment's own field cannot.
 */
export function useMoments(): MomentDescriptor[] {
  const trustNotice = useTrustNoticeMomentDescriptor();
  const telemetry = useTelemetryMomentDescriptor();
  // The first run ended in this launch, so #team and DorkBot's welcome are on
  // screen with the chips that start the first job (spec
  // `one-minute-onboarding` §2.4). No moment covers them: each waits for the
  // next launch, which is when the rail asks an existing user anyway.
  const firstRunThisLaunch = useAppStore((s) => s.onboardingHiddenForSession);
  if (firstRunThisLaunch) return [];
  return [trustNotice, telemetry].filter((d): d is MomentDescriptor => d !== null);
}
