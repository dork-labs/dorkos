/**
 * `POST /api/sharing-card/shown`: the first-run card for the per-build
 * telemetry default tells the server it rendered (ADR 261122-133041,
 * "Upgrades"). What it records is decided in `services/telemetry/channel-notice.ts`.
 *
 * ## Who can record "shown"
 *
 * The ADR asks that only a render in a person's own app window or signed-in
 * session counts, and never an agent call, the DorkOS agent browser or a
 * Playwright page. Every bar below must pass, and only then does the render
 * count:
 *
 * 1. **The person bar** (`assessPerson`, the bar every person-only route
 *    runs). It refuses anything that names itself an agent or holds an
 *    approval token, any per-user API key, and, wherever a session can exist
 *    (login on, or an owner at this computer), anything without the
 *    person's session cookie.
 * 2. **The page bar** (`isOwnOriginJsonWrite`): `Origin` must be one of this
 *    server's own origins, exactly, and the body JSON. Another site, a plain
 *    form, or a request with no `Origin` is refused.
 * 3. **A proof the request is the app, not a program here.** The bars above
 *    cannot tell the app from a program running as the same user while login
 *    is off. So a render counts only with one of:
 *    - **the install Owner's session**: the session gate proved a session
 *      cookie, which at this computer also needs the person proof only the
 *      app's own page holds (`services/core/auth/person-proof.ts`), and that
 *      session belongs to the account that owns this computer
 *      (`computerOwner()`). Another signed-in person's session, from any
 *      device, does not count; or
 *    - **the desktop app's per-launch key** in `X-DorkOS-Card-Key`
 *      (`services/telemetry/desktop-card-key.ts`): minted once per server
 *      process when it reports ready, handed to the desktop shell with its
 *      ready message over the process channel (never an environment
 *      variable, so no agent, terminal or child process inherits it), given
 *      by the shell only to the main frame of its own page whose real origin
 *      is the app's, and compared in constant time.
 *
 *    Without either, the route records nothing and says so (`202`,
 *    `recorded: false`, `not_proved_here`). For npm and Docker installs with
 *    login off, the terminal notice and the Docker log line remain the only
 *    ways "shown" is recorded.
 * 4. **No agent door.** There is no capability, MCP tool or config path for
 *    it: the config doors refuse `telemetry.channelNotice` outright.
 * 5. **In the client** (`useReportCardShown`), the card does not report when
 *    `navigator.webdriver` is set, which Playwright and other automation set.
 *    The DorkOS agent browser starts with every DorkOS cookie scrubbed
 *    (`agent-browser-guard.ts`, DOR-3957) and is not the desktop shell's own
 *    window, so it holds neither proof.
 *
 * ## The residual, said plainly
 *
 * With login off, a plain program on this computer that sends the right
 * `Origin` and no agent header still gets `202 not_proved_here`, and nothing is
 * recorded: it holds neither the Owner's session nor the desktop key. A local
 * process that can read the desktop main process's or the server's
 * memory, or the auth secret and database on disk (the DOR-505 limit), can
 * still produce a proof and record that the card was shown. So can code that
 * runs inside the server process before it reports ready (a mini app's server
 * half), which could call the key's one-time mint first; the desktop window
 * then holds no key and its renders record nothing. It cannot answer for
 * the person: a forged record never outweighs a stored answer, never beats
 * `DO_NOT_TRACK` or `DORKOS_TELEMETRY_DISABLED`, and where the region needs
 * the choice it is stored with `informed: false`, so nothing sends. Where the
 * build informs, it can start sending for an install that never answered, as
 * a notice on a terminal does too.
 *
 * @module routes/telemetry-card
 */
import { Hono } from 'hono';
import { problem, readJsonBody } from '@dorkos/http-kit';
import {
  CardShownBodySchema,
  SHARING_CARD_KEY_HEADER,
  type CardShownResult,
} from '@dorkos/shared/telemetry-card';
import {
  readChannelNotice,
  type ChannelDefault,
  type ChannelNotice,
} from '@dorkos/shared/telemetry-consent';

import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import { env } from '../env.js';
import { channelDefaultHere } from '../lib/distribution/channel-default.js';
import { isOwnOriginJsonWrite } from '../lib/http/own-origin-write.js';
import type { PersonBarCopy } from '../lib/http/person-bar.js';
import { SERVER_VERSION } from '../lib/version.js';
import { computerOwner } from '../services/core/computer-owner/computer-owner.js';
import { configManager } from '../services/core/config-manager.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { channelNoticeAfterCard } from '../services/telemetry/channel-notice.js';
import { desktopCardKeyMatches } from '../services/telemetry/desktop-card-key.js';
import { refusedNotAPerson } from './extensions-person-bar.js';

const COPY: PersonBarCopy = {
  code: 'person_only',
  subject: 'this record',
  agent: 'Only the DorkOS app records that its sharing card was shown.',
};

/** What the routes read that a test replaces. */
export interface TelemetryCardRouteDeps {
  /** This build's per-build default; {@link channelDefaultHere} by default. */
  readonly channelDefault: () => ChannelDefault;
  /** Whether a signed-in account owns this computer; the computer-owner check by default. */
  readonly ownsThisComputer: (user: { userId: string } | undefined) => boolean;
}

/** The computer-owner check, read on every call so it is the one startup wired. */
const ownsThisComputerHere = (user: { userId: string } | undefined): boolean =>
  computerOwner().is(user);

/**
 * Whether the request proves it is the app rather than a program here (bar 3
 * above): the install Owner's session, or the desktop app's per-launch key.
 *
 * @param facts - The request's facts.
 * @param ownsThisComputer - Whether a signed-in account owns this computer.
 */
function provedTheApp(
  facts: RequestFacts,
  ownsThisComputer: TelemetryCardRouteDeps['ownsThisComputer']
): boolean {
  const ownerSession = facts.user?.credential === 'cookie' && ownsThisComputer(facts.user);
  return ownerSession || desktopCardKeyMatches(facts.headers[SHARING_CARD_KEY_HEADER]);
}

/** Whether two records say the same thing, so an unchanged one is not written again. */
function sameNotice(a: ChannelNotice | null, b: ChannelNotice): boolean {
  return (
    a !== null &&
    a.version === b.version &&
    a.informed === b.informed &&
    a.cardShown === b.cardShown &&
    a.valuesStored === b.valuesStored
  );
}

/**
 * The `/api/sharing-card` routes.
 *
 * @param deps - See {@link TelemetryCardRouteDeps}.
 * @returns The routes, for `app.route('/api/sharing-card', …)`.
 */
export function createTelemetryCardRoutes(
  deps: TelemetryCardRouteDeps = {
    channelDefault: channelDefaultHere,
    ownsThisComputer: ownsThisComputerHere,
  }
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.post('/shown', (c) => {
    const refused = refusedNotAPerson(c, COPY);
    if (refused) return refused;
    const facts = honoRequestFacts(c);
    if (!isOwnOriginJsonWrite(facts.headers)) {
      return problem(c, 'origin_not_allowed', { detail: 'Only the DorkOS app can say this.' });
    }
    const parsed = CardShownBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return problem(c, 'invalid_request', {
        detail: 'Send the time zone and locale, or nothing.',
      });
    }
    if (!provedTheApp(facts, deps.ownsThisComputer)) {
      const unproved: CardShownResult = {
        recorded: false,
        reason: 'not_proved_here',
        channelNotice: null,
      };
      return c.json(unproved, 202);
    }
    // The one writer of `channelNotice` outside boot: straight to the store,
    // never through a config door, which would refuse it.
    const before = configManager.get('telemetry');
    const shown = channelNoticeAfterCard({
      stored: before,
      channelDefault: deps.channelDefault(),
      browser: { timeZone: parsed.data.timeZone ?? null, locale: parsed.data.locale ?? null },
      env: {
        DO_NOT_TRACK: env.DO_NOT_TRACK,
        DORKOS_TELEMETRY_DISABLED: env.DORKOS_TELEMETRY_DISABLED,
      },
      version: SERVER_VERSION,
    });
    if (shown === null) {
      const nothing: CardShownResult = {
        recorded: false,
        reason: 'nothing_to_record',
        channelNotice: null,
      };
      return c.json(nothing);
    }
    const { channelNotice, values } = shown;
    // Every launch reports again; an unchanged record is not a change, so it
    // writes nothing and leaves no audit line.
    if (!sameNotice(readChannelNotice(before.channelNotice), channelNotice)) {
      configManager.set('telemetry', { ...before, ...values, channelNotice });
      logConfigWrite('the first-run card', 'telemetry', before, configManager.get('telemetry'));
    }
    const recorded: CardShownResult = { recorded: true, channelNotice };
    return c.json(recorded);
  });

  return router;
}
