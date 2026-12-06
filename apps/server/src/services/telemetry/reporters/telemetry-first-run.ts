/**
 * First-run telemetry notice + boot ordering (ADR 260713-143958 Phase 2, posture
 * revised by 260727-182651).
 *
 * The anonymous channels (heartbeat, install, feature usage) are opt-IN: they
 * send nothing until a person turns them on. The notice still runs first, and
 * the send gate below still holds every channel until it has been shown, so the
 * ordering guarantee survives the posture change as a second gate.
 *
 * This module owns two pure pieces so the boot sequence in `index.ts` stays thin
 * and the ordering is unit-testable:
 *
 * 1. {@link decideTier1Boot} — given the telemetry consent snapshot read at
 *    startup, decides whether Tier 1 senders may fire on THIS boot (the
 *    snapshotted gate) and whether to print the notice + advance
 *    `lastPromptedVersion`. The gate is captured from the pre-notice snapshot,
 *    so the boot that first shows the notice sends nothing; Tier 1 sends begin
 *    on the next boot at the earliest.
 * 2. {@link formatFirstRunTelemetryNotice} — the plain-language notice text
 *    (what could be shared, the payload doc link, and how to turn it on).
 *
 * @module services/telemetry/reporters/telemetry-first-run
 */

import { siteUrl } from '@dorkos/shared/links';
import { hasTier1SendGate, type Tier1GateConfig } from '@dorkos/shared/telemetry-consent';

/** The public payload documentation URL shown in the first-run notice. */
export const TELEMETRY_PAYLOAD_DOC_URL = siteUrl('/telemetry');

/** The outcome of evaluating the Tier 1 first-run gate at server boot. */
export interface Tier1BootDecision {
  /**
   * Whether the Tier 1 senders (heartbeat + install) may fire on THIS boot.
   * Captured from the pre-notice consent snapshot, so it is `false` on the boot
   * that first shows the notice and only becomes `true` once the user has
   * decided or the notice has already been recorded.
   */
  sendGate: boolean;
  /** Whether to print the first-run notice on this boot. */
  showNotice: boolean;
  /**
   * The value to persist to `telemetry.lastPromptedVersion` after the notice is
   * shown, or `null` to leave it unchanged (notice not shown this boot).
   */
  lastPromptedVersionToWrite: string | null;
}

/**
 * Decide the Tier 1 boot behavior from the telemetry consent snapshot.
 *
 * `sendGate` is `hasTier1SendGate(telemetry)` evaluated on the pre-notice
 * snapshot — the load-bearing ordering guarantee. `showNotice` fires exactly
 * when the gate is closed (never answered AND never prompted), which is the one
 * case where a notice must be shown before anything can send. When the notice
 * fires, `lastPromptedVersionToWrite` is the current version so the NEXT boot's
 * gate is open.
 *
 * @param telemetry - The `config.telemetry` snapshot read once at startup.
 * @param currentVersion - The running DorkOS version to record when prompting.
 */
export function decideTier1Boot(
  telemetry: Tier1GateConfig | undefined | null,
  currentVersion: string
): Tier1BootDecision {
  const sendGate = hasTier1SendGate(telemetry);
  const showNotice = !sendGate;
  return {
    sendGate,
    showNotice,
    lastPromptedVersionToWrite: showNotice ? currentVersion : null,
  };
}

/**
 * The plain-language first-run telemetry notice, printed to the server log the
 * first time DorkOS starts without a recorded choice. It states exactly what the
 * Tier 1 channels share, links the full payload, and lists every way to turn it
 * off. Kept honest and calm — no dark patterns, opting out is as easy as reading
 * this.
 */
export function formatFirstRunTelemetryNotice(): string {
  return [
    'DorkOS shares no usage data unless you turn it on.',
    'If you want to help, you can share three anonymous things:',
    '',
    '  - a daily anonymous heartbeat: a random install id, the version, your OS',
    '    and chip, your runtimes, and rough counts',
    '  - anonymous marketplace install counts',
    '  - a few named feature-usage events, like app start, new chat, and setup',
    '    done, plus the install tag from dorkos.ai if your install command had one',
    '',
    'No prompts, no code, no file paths, no chat content.',
    `See the exact payload: ${TELEMETRY_PAYLOAD_DOC_URL}`,
    '',
    'Turn it on any time:',
    '  - run: dorkos telemetry enable --channel heartbeat',
    '    (the other two channels are install and usage)',
    '  - or open Settings and use the Privacy & Data tab',
    'Running dorkos telemetry enable with no channel also turns on crash reports.',
    '',
    // Not "ever": the decided build-channel defaults (ADR 261122-133041) will
    // change this for published builds, and that change ships its own notice.
    'If you do nothing, no usage data is sent.',
    'Managing this computer for someone else? Set DO_NOT_TRACK=1 to keep it off.',
  ].join('\n');
}
