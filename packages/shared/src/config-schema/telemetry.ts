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

/**
 * Shared consent namespace for everything DorkOS can send to dorkos.ai, split
 * into two tiers (ADR 260713-143958):
 *
 * - **Tier 1 — anonymous, opt-IN:** `install`, `heartbeat` and `usage` default
 *   to `false`. They are genuinely anonymous aggregate signals (no IP, no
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
     * Defaults `false` — sharing starts when a person says so (ADR
     * 260727-181825). The notice-before-first-send gate (`hasTier1SendGate`)
     * still applies. Formerly `telemetry.enabled`. Privacy contract:
     * https://dorkos.ai/marketplace/privacy
     */
    install: z.boolean().default(false),
    /**
     * Tier 1 channel (anonymous, opt-in): send a daily anonymous heartbeat to
     * dorkos.ai (instance id, version, OS/arch, configured runtimes, tunnel +
     * cloud-link flags, and rough counts — never prompts, code, paths, or
     * session content). Defaults `false` — sharing starts when a person says
     * so (ADR 260727-181825). The notice-before-first-send gate
     * (`hasTier1SendGate`) still applies. Payload documented verbatim at
     * https://dorkos.ai/telemetry.
     */
    heartbeat: z.boolean().default(false),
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
     * Tier 1 posture: defaults to `false` — sharing starts when a person says
     * so (ADR 260727-181825, superseding 260713-143958 Phase 3). Like
     * `heartbeat`/`install` it also never sends until the first-run notice
     * gate is satisfied. Payload documented verbatim at
     * https://dorkos.ai/telemetry.
     */
    usage: z.boolean().default(false),
    /**
     * Tier 2 channel (opt-in): when linking this install to a DorkOS account,
     * also include the anonymous per-install telemetry `instanceId` in the
     * device-link descriptor, so the cloud can merge this install's anonymous
     * usage history onto the signed-in account person (DOR-320, ADR
     * 260713-143958 Phase 4). Defaults `false` and turns on only by an explicit
     * choice in the account-link flow (never the first-run consent dialog); the env
     * kill switches (`DO_NOT_TRACK` / `DORKOS_TELEMETRY_DISABLED`) suppress it
     * too. The app treats this flag as the sole opt-in signal: the id is
     * threaded into the link descriptor ONLY when this is `true`, and its
     * presence there is what the site reads to alias the anonymous history (see
     * the app-side `cloud-link-client.ts` and the site's
     * `aliasInstanceToAccount`). The alias fires at link time, so opting in
     * after already linking only takes effect on a future re-link.
     */
    linkAnalyticsToAccount: z.boolean().default(false),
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
     * an answer only while the switch `CHANNEL_DEFAULTS_ACTIVE` is on, on a
     * stamped official build, for an install that never answered; see
     * `readChannelNotice` in `@dorkos/shared/telemetry-consent`.
     */
    channelNotice: z
      .object({
        version: z.string().min(1),
        informed: z.boolean(),
        cardShown: z.boolean(),
      })
      .nullable()
      .default(null),
  })
  .default(() => ({
    userHasDecided: false,
    install: false,
    heartbeat: false,
    errorReporting: false,
    lastPromptedVersion: null,
    usage: false,
    linkAnalyticsToAccount: false,
    aiMetadata: false,
    channelNotice: null,
  }));
