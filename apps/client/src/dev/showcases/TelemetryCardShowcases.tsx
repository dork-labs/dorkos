import type { ReactNode } from 'react';
import { Dialog } from '@/layers/shared/ui';
import {
  TelemetryChoiceMoment,
  TelemetryConsentMoment,
  TelemetryInformMoment,
} from '@/layers/features/telemetry-consent';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';

/** One card in place, inside a closed Dialog root so its title has context. */
function Inline({ children }: { children: ReactNode }) {
  return (
    <Dialog>
      <div className="bg-background grid max-w-lg gap-4 rounded-lg border p-6">{children}</div>
    </Dialog>
  );
}

/**
 * The first-run sharing card's three variants (ADR 261122-133041). Today every
 * build shows the invitation; the informing card and the choice appear only
 * once the per-build default is switched on. Buttons write through the
 * playground transport.
 */
export function TelemetryCardShowcases() {
  return (
    <PlaygroundSection
      title="Telemetry card"
      description="The first-run sharing card: today's invitation, the informing card for official builds, and the explicit choice for the EU, EEA, UK and Switzerland."
    >
      <ShowcaseLabel>Invitation (every build today)</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryConsentMoment />
        </Inline>
      </ShowcaseDemo>
      <ShowcaseLabel>Informing (official build, outside the gated regions)</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryInformMoment onClose={() => {}} linkTurnedOff={false} />
        </Inline>
      </ShowcaseDemo>
      <ShowcaseLabel>Informing, with linking turned off</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryInformMoment onClose={() => {}} linkTurnedOff />
        </Inline>
      </ShowcaseDemo>
      <ShowcaseLabel>Informing, shown again after an update</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryInformMoment
            onClose={() => {}}
            linkTurnedOff={false}
            facts={{ repeated: true, keptOff: [] }}
          />
        </Inline>
      </ShowcaseDemo>
      <ShowcaseLabel>Informing, with one channel off in the file</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryInformMoment
            onClose={() => {}}
            linkTurnedOff={false}
            facts={{ repeated: false, keptOff: ['usage'] }}
          />
        </Inline>
      </ShowcaseDemo>
      <ShowcaseLabel>Informing again after an update, with one channel off</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryInformMoment
            onClose={() => {}}
            linkTurnedOff={false}
            facts={{ repeated: true, keptOff: ['usage'] }}
          />
        </Inline>
      </ShowcaseDemo>
      <ShowcaseLabel>Explicit choice (gated or unknown region)</ShowcaseLabel>
      <ShowcaseDemo>
        <Inline>
          <TelemetryChoiceMoment linkTurnedOff={false} />
        </Inline>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}
