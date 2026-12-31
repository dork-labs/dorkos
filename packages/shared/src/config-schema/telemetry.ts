/**
 * The `telemetry` section of the user config: consent for everything DorkOS
 * can send to dorkos.ai.
 *
 * Split out of `config-schema.ts`, which composes `UserConfigSchema`. Plain
 * Zod, no OpenAPI.
 *
 * @module shared/config-schema/telemetry
 */
import { z } from 'zod';

import { TelemetryDestinationsConfigSchema } from '../telemetry-destinations.js';

/**
 * Shared consent namespace for everything DorkOS can send to dorkos.ai, split
 * into two tiers (ADR 260713-143958):
 *
 * - **Tier 1 — anonymous, opt-IN:** `install`, `heartbeat` and `usage` default
 *   to off: nothing is stored until a person answers, or an official build's
 *   informing notice stores them (ADR 261122-133041). They are genuinely anonymous aggregate signals (no IP, no
 *   fingerprint, no content, no paths — only a random per-machine id), which
 *   is what once justified collecting them by default. They no longer are:
 *   ADR 260727-181825 holds that a default lands on the option protecting the
 *   person, and "anonymous" is a property of the payload, not a substitute for
 *   an answer. The notice-before-first-send rule (`hasTier1SendGate`) still
 *   applies on top, so nothing sends before the notice either way.
 * - **Tier 2 — identified/third-party, opt-in:** `errorReporting` defaults to
 *   `false` and never turns on without an explicit choice.
 *
 * `userHasDecided` is the one shared gate: it records that the user has
 * answered a consent prompt (kept sharing or turned off) so no channel
 * re-prompts. The namespace is deliberately per-channel so future work hangs
 * off the same object without a schema redesign. See the /telemetry page.
 */
export const TelemetryConfigSchema = z
  .object({
    /**
     * Shared consent gate. `true` once the user has answered a telemetry
     * consent prompt either way (kept sharing or turned off), which stops the
     * first-run consent dialog from asking again for any channel.
     */
    userHasDecided: z.boolean().default(false),
    /**
     * Tier 1 channel (anonymous, opt-in): send anonymous marketplace install
     * events to dorkos.ai so we can rank packages and spot install failures.
     * No stored value is off — sharing starts when a person says so (ADR
     * 260727-181825), or as `@dorkos/shared/telemetry-notice` says on an
     * official build. A stored `false` is always off. The notice-before-first-send gate (`hasTier1SendGate`)
     * still applies. Formerly `telemetry.enabled`. Privacy contract:
     * https://dorkos.ai/marketplace/privacy
     */
    install: z.boolean().optional(),
    /**
     * Tier 1 channel (anonymous, opt-in): send a daily anonymous heartbeat to
     * dorkos.ai (instance id, version, OS/arch, configured runtimes, tunnel +
     * cloud-link flags, and rough counts — never prompts, code, paths, or
     * session content). No stored value is off, and a stored `false` always is;
     * see `install` (ADR 260727-181825). The notice-before-first-send gate
     * (`hasTier1SendGate`) still applies. Payload documented verbatim at
     * https://dorkos.ai/telemetry.
     */
    heartbeat: z.boolean().optional(),
    /**
     * Tier 2 channel (opt-in): send scrubbed crash reports to DorkOS's own
     * ingest at dorkos.ai (which forwards to PostHog Error Tracking), never to
     * a third party. Defaults `false` and turns on only by an explicit opt-in
     * (never the first-run consent dialog); the notice-before-send gate does not apply.
     * The raw message is never sent and paths/tokens are scrubbed. See ADR
     * 260711-153307 (scrubbing) + 260713-143958 Phase 6 (destination).
     */
    errorReporting: z.boolean().default(false),
    /**
     * The DorkOS version whose consent notice this install last saw, or `null`
     * if the user has never been prompted. Anchors the "re-prompt on a data
     * policy change" idiom (mirroring `dismissedUpgradeVersions`): a
     * never-answered install is only enrolled in the Tier 1 opt-out channels
     * after the first-run notice for that version has been shown. Read by
     * `hasTier1SendGate` to enforce notice-before-first-send. See ADR
     * 260713-143958.
     */
    lastPromptedVersion: z.string().nullable().default(null),
    /**
     * Channel: send curated, anonymous feature-usage events to dorkos.ai
     * (e.g. `app_started`, `session_created`) so we can see adoption funnels
     * and which runtimes get used. Curated named events only — never
     * autocaptured, never prompts, code, paths, or session content; the exact
     * catalog lives in `@dorkos/shared/telemetry-events`.
     *
     * Tier 1 posture: no stored value is off, and a stored `false` always is;
     * see `install` (ADR 260727-181825, superseding 260713-143958 Phase 3). Like
     * `heartbeat`/`install` it also never sends until the first-run notice
     * gate is satisfied. Payload documented verbatim at
     * https://dorkos.ai/telemetry.
     */
    usage: z.boolean().optional(),
    /**
     * Whether this install's anonymous id may be tied to its DorkOS account
     * (DOR-320; ADR 261122-133041 "Account link"). Read only through
     * `resolveAccountLinkConsent` in `@dorkos/shared/telemetry-consent`:
     *
     * - `false` is an explicit no. Every install from before DOR-4999 part 2
     *   stored `false` (the old seeded default), and an old default cannot be
     *   told from a deliberate no, so it stays a no. The first-run card's
     *   "turn off" writes it.
     * - `true` came from a checkbox earlier versions had, or from the owner's
     *   door in Settings › Privacy & data (`PUT /api/telemetry-account-link`,
     *   DOR-5723), the one writer that turns a stored no back on; every general
     *   config door takes only `false`. It links only while usage sharing is on.
     * - No stored value (new installs: nothing is seeded) is a no while the
     *   per-build default is off, and on an official build follows the usage
     *   channel.
     *
     * The env kill switches (`DO_NOT_TRACK` / `DORKOS_TELEMETRY_DISABLED`)
     * turn it off. The alias fires at link time, so turning usage on after
     * already linking takes effect on a future re-link.
     */
    linkAnalyticsToAccount: z.boolean().optional(),
    /**
     * Tier 2 channel (opt-in): bridge anonymous AI-run METADATA to DorkOS's
     * own ingest at dorkos.ai (which forwards to PostHog's LLM analytics) — one
     * `$ai_generation` event per completed agent turn carrying only the model,
     * the runtime, token counts, timing, and cost. Never prompts, code, file
     * paths, or conversation content. Defaults `false` and turns on only by an
     * explicit opt-in (never the first-run consent dialog); the notice-before-send gate
     * does not apply. Independent of `usage`. See ADR 260713-143958 Phase 7 and
     * https://dorkos.ai/telemetry.
     */
    aiMetadata: z.boolean().default(false),
    /**
     * The record that the notice or card for the per-build telemetry default
     * was shown (ADR 261122-133041, "Upgrades"), or `null` when it never was.
     * Only the server writes it: when the terminal notice prints to a TTY
     * (or the Docker image's log), and when the first-run card renders in a
     * person's own app window. No config door can write it. It stands in for
     * an answer only with the switch `CHANNEL_DEFAULTS_ACTIVE` on, on a
     * stamped official build, for an install that never answered; see
     * `readChannelNotice` in `@dorkos/shared/telemetry-consent`.
     */
    channelNotice: z
      .object({
        version: z.string().min(1),
        informed: z.boolean(),
        cardShown: z.boolean(),
        // Set with the channel values an informing showing stores. A record
        // without it, from an older version, stands in for nothing.
        valuesStored: z.literal(true).optional(),
      })
      .nullable()
      .default(null),
    /**
     * Where consented telemetry goes besides the channels above deciding what
     * (DOR-5000): whether dorkos.ai stays a destination, and up to five of the
     * owner's own (a DorkOS-format ingest, a PostHog project, or an OTLP logs
     * endpoint). Secrets are stored by reference only, in the encrypted store.
     * Written only through `/api/telemetry-destinations`, behind the front-door
     * bar; no config door writes it.
     */
    destinations: TelemetryDestinationsConfigSchema,
  })
  .default(() => ({
    userHasDecided: false,
    errorReporting: false,
    lastPromptedVersion: null,
    aiMetadata: false,
    channelNotice: null,
    destinations: { alsoSendToDorkos: true, list: [] },
  }));
