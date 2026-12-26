/**
 * The words the chat connection writes share: how an adapter refusal is answered on an agent's
 * card, what the confirm sheet and the card say about a connection, and how its settings are
 * named (DOR-3271). The writes themselves are `routes/relay-adapter-setting-routes.ts`.
 *
 * @module routes/relay-adapter-http
 */
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import { logger } from '../lib/logger.js';
import { AdapterError, type AdapterManager } from '../services/relay/adapter-manager.js';
import { ADAPTER_PROBLEM } from '../services/relay/bus-doors/relay-connection-write-words.js';
import { quotedName } from '../services/relay/bus-doors/connection-sheet-name.js';

/**
 * The problem document for an adapter refusal. Its own message is logged,
 * never sent.
 *
 * @param err - The adapter refusal.
 * @returns The problem.
 */
function adapterProblem(err: AdapterError): Problem {
  logger.info('[relay] a connection change was refused', { code: err.code, message: err.message });
  const mapped = ADAPTER_PROBLEM[err.code];
  // Which settings were refused, by key, so the form can mark them; never a value.
  const fields = err.code === 'INVALID_CONFIG' && err.fields?.length ? [...err.fields] : undefined;
  return problemBody(mapped.code, {
    detail: mapped.detail,
    ...(fields ? { extensions: { fields } } : {}),
  });
}

/** What the owner was shown for one connection: its name, and what it sends where. */
interface PausedView {
  name: string;
  /** The connection type's own name, shown beside a label someone chose. */
  typeName?: string;
  references: readonly { ref: string }[];
  host?: string;
}

/** A connection as the catalog lists it, or `undefined` when there is none by that id. */
export function pausedView(
  adapterManager: Pick<AdapterManager, 'getCatalog'>,
  id: string
): PausedView | undefined {
  for (const entry of adapterManager.getCatalog()) {
    const instance = entry.instances.find((candidate) => candidate.id === id);
    if (!instance) continue;
    return {
      name: instance.label || entry.manifest.displayName,
      typeName: entry.manifest.displayName,
      references: instance.confirmation?.references ?? [],
      ...(instance.confirmation?.host ? { host: instance.confirmation.host } : {}),
    };
  }
  return undefined;
}

/** A setting's name without its scheme: `env:DEPLOY_TOKEN` → `DEPLOY_TOKEN`. */
export function settingName(ref: string): string {
  const colon = ref.indexOf(':');
  return colon >= 0 ? ref.slice(colon + 1) : ref;
}

/**
 * Every setting named, never a count, so the sheet shows exactly what it
 * approves (Security, #3401 Should 1): "A", "A and B", "A, B and C".
 *
 * @param names - The settings' names.
 */
export function settingNamesText(names: readonly string[]): string {
  if (names.length === 0) return 'its settings';
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The longest connection name an agent's card quotes whole. Past it the rest is
 * counted, not hidden (design review on DOR-4355 M4: a person should read what an
 * agent called it, and the note stays under the 200-character card field).
 */
const MAX_CARD_NAME = 120;

/** What the card's name line starts with; the name follows, inside the quotes. */
const NOTE_LEAD = 'Its name, which an agent can set: “';
/** The card field the note travels in (`PendingApproval.detailNote`). */
const NOTE_MAX = 200;

/**
 * A connection's name made one inert line for an agent's card (Security on
 * DOR-4355 M4): whitespace and newlines collapse to single spaces, then every
 * format and control character goes (bidi overrides and isolates, direction
 * marks, zero-width joiners, BOM), and double quote marks that could close the
 * card's fence, look-alikes included, become plain apostrophes. It is counted and cut by code point, so no
 * emoji is split, and whatever is cut is counted on the card.
 *
 * @param label - The connection's name as stored.
 */
function inertName(label: string): string {
  const points = [
    ...label
      .replace(/\s+/g, ' ')
      .replace(/[\p{Cf}\p{Cc}]/gu, '')
      // Every double quote that could pass for the fence's: “ ” " ″ ＂ 〞 ‟ „
      .replace(/[“”"″＂〞‟„]/g, "'")
      .trim(),
  ];
  if (points.length <= MAX_CARD_NAME && NOTE_LEAD.length + points.join('').length + 1 <= NOTE_MAX)
    return points.join('');
  // Keep up to MAX_CARD_NAME code points, fewer when wide ones would pass the field's cap.
  let keep = Math.min(points.length, MAX_CARD_NAME);
  const fits = (n: number) =>
    NOTE_LEAD.length +
      points.slice(0, n).join('').length +
      `… (${points.length - n} more characters)`.length +
      1 <=
    NOTE_MAX;
  while (keep > 0 && !fits(keep)) keep -= 1;
  return `${points.slice(0, keep).join('')}… (${points.length - keep} more characters)`;
}

/** How an agent's card names a connection: a headline, and its name kept apart. */
export interface CardConnection {
  /** `the Slack connection northwind-sl`: its type and id, neither free text. */
  headline: string;
  /** Its name, quoted in full up to a cap and marked as a name an agent can set, when it has one. */
  note?: string;
}

/**
 * A connection as an agent's card names it. Anyone who can save a connection, an
 * agent included, sets its name, and nothing records who did, so the headline
 * never shows it: it shows the connection's type and its id, which is lowercase
 * letters, digits and hyphens only. The name appears on its own line, quoted in
 * full (past {@link MAX_CARD_NAME} characters the rest is counted) and marked as
 * one an agent can set.
 *
 * @param adapterManager - Where the connection and its type are read.
 * @param id - The connection's id.
 */
export function cardConnection(
  adapterManager: Pick<AdapterManager, 'getAdapter' | 'getManifest'>,
  id: string
): CardConnection {
  const config = adapterManager.getAdapter(id)?.config;
  const type = config ? (adapterManager.getManifest(config.type)?.displayName ?? config.type) : '';
  const headline = `the ${type ? `${type} ` : ''}connection ${id}`;
  const name = typeof config?.label === 'string' ? inertName(config.label) : '';
  if (!name) return { headline };
  return { headline, note: `${NOTE_LEAD}${name}”` };
}

/**
 * The step-up sheet's line, built here from what the server holds, never from
 * the request: "Lets “Deploy hooks” send DEPLOY_TOKEN to hooks.example.dev
 * again." The host is the catalog's, always ASCII.
 */
export function confirmReason(shown: PausedView): string {
  const what = settingNamesText(shown.references.map((r) => settingName(r.ref)));
  const where = shown.host ? ` to ${shown.host}` : '';
  const type = shown.typeName && shown.typeName !== shown.name ? ` (${shown.typeName})` : '';
  return `Lets ${quotedName(shown.name)}${type} send ${what}${where} again.`;
}

/**
 * An adapter call's answer, as a held action's commit gives it: its own status
 * and body, or the refusal an {@link AdapterError} maps to.
 *
 * @param run - The adapter call.
 * @param failed - The fixed sentence for anything else it throws.
 */
export async function adapterResult(
  run: () => Promise<{ status: number; body: unknown }>,
  failed: string
): Promise<{ status: number; body: unknown }> {
  try {
    return await run();
  } catch (err) {
    const body = err instanceof AdapterError ? adapterProblem(err) : failedProblem(err, failed);
    return { status: body.status, body };
  }
}

/**
 * The `500` for an adapter call that threw something other than a refusal:
 * the fixed sentence, with the error itself in the log.
 *
 * @param err - What the call threw.
 * @param failed - The sentence to answer with.
 */
function failedProblem(err: unknown, failed: string): Problem {
  logger.error('[relay] a connection change failed', { err });
  return problemBody('internal_error', { detail: failed });
}
