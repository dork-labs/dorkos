/**
 * The HTTP edges the adapter routes share: how an adapter refusal is answered,
 * and who the secret rules treat as having written a config (DOR-3271).
 *
 * Split from {@link module:routes/relay-adapters} to keep that file under its
 * line ceiling.
 *
 * @module routes/relay-adapter-http
 */
import type { Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { problem, problemBody, readJsonBody, sendProblem } from '@dorkos/http-kit';
import type { Problem, ProblemCode } from '@dorkos/shared/problem';
import { logger } from '../lib/logger.js';
import { problemRefusalUnlessOwner } from './cloud-owner-bar.js';
import { holdForStepUp } from './step-up-guard.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { refuseUnlessAccountOwner, requirePersonAtThisComputer } from '../lib/caller-authority.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { AdapterError, type AdapterManager } from '../services/relay/adapter-manager.js';
import type { AdapterErrorCode } from '../services/relay/adapter-error.js';
import type { SecretWriter } from '../services/relay/adapter-secret-policy.js';

/**
 * The problem each adapter refusal answers with (DOR-4979): one code and one
 * fixed sentence, never the error's own message, which can name a field, a
 * value or another connection. That message goes to the log. Total by type,
 * so a new adapter code cannot reach a response without one.
 */
const ADAPTER_PROBLEM: Record<AdapterErrorCode, { code: ProblemCode; detail: string }> = {
  DUPLICATE_ID: {
    code: 'connection_id_taken',
    detail: 'A connection with that name already exists. Choose another name.',
  },
  NOT_FOUND: { code: 'not_found', detail: 'That connection doesn’t exist.' },
  UNKNOWN_TYPE: { code: 'invalid_request', detail: 'DorkOS doesn’t know that kind of connection.' },
  MULTI_INSTANCE_DENIED: {
    code: 'invalid_request',
    detail: 'This kind of connection can be added only once.',
  },
  REMOVE_BUILTIN_DENIED: {
    code: 'invalid_request',
    detail: 'A built-in connection can’t be removed. Turn it off instead.',
  },
  // A config its schema refuses — a webhook aimed at a DorkOS address among
  // them (DOR-2432). The caller's mistake; the log names which rule.
  INVALID_CONFIG: {
    code: 'invalid_request',
    detail: 'Check this connection’s settings, then save again.',
  },
  NO_AGENT_RUNTIMES: {
    code: 'internal_error',
    detail: 'DorkOS couldn’t start this connection. Restart DorkOS, then try again.',
  },
  // Saved, but its start failed: fixing the token and turning it on is the way out.
  START_FAILED: {
    code: 'connection_saved_not_started',
    detail: 'Saved, but couldn’t connect. Check the token, then turn it on.',
  },
  // What the owner confirmed no longer matches the connection (DOR-3271).
  CONFIRMATION_STALE: {
    code: 'precondition_failed',
    detail: 'This connection changed since you looked. Check it, then confirm again.',
  },
};

/**
 * The problem document for an adapter refusal. Its own message is logged,
 * never sent.
 *
 * @param err - The adapter refusal.
 * @returns The problem.
 */
export function adapterProblem(err: AdapterError): Problem {
  logger.info('[relay] a connection change was refused', { code: err.code, message: err.message });
  const mapped = ADAPTER_PROBLEM[err.code];
  // Which settings were refused, by key, so the form can mark them; never a value.
  const fields = err.code === 'INVALID_CONFIG' && err.fields?.length ? [...err.fields] : undefined;
  return problemBody(mapped.code, {
    detail: mapped.detail,
    ...(fields ? { extensions: { fields } } : {}),
  });
}

/**
 * Answer an AdapterError as its problem document ({@link adapterProblem}).
 *
 * @param c - The Hono context
 * @param err - The AdapterError to answer
 */
export function sendAdapterError(c: Context<ApiEnv>, err: AdapterError): Response {
  return sendProblem(c, adapterProblem(err));
}

/**
 * Who is writing an adapter's settings, for the secret rules (DOR-3271): a
 * person only when the caller is the owner of this install
 * (`refuseUnlessAccountOwner`, the bar the account and provider-key routes
 * use). An `env:` or `keychain:` reference reads the owner's own machine, so a
 * signed-in person who does not own it writes as anyone else does.
 */
export function secretWriter(c: Context<ApiEnv>): SecretWriter {
  return refuseUnlessAccountOwner(honoRequestFacts(c)) === undefined ? 'person' : 'agent';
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
function pausedView(adapterManager: AdapterManager, id: string): PausedView | undefined {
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

/** The longest connection name the sheet shows before cutting it. */
const MAX_SHOWN_NAME = 40;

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
export function inertName(label: string): string {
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
 * A connection's name as the sheet shows it: quoted and cut short, since an
 * agent may have chosen it (Security, #3401 Should 2).
 *
 * @param name - The connection's label or type name.
 */
export function quotedName(name: string): string {
  const flat = name.replace(/\s+/g, ' ').trim();
  const cut = flat.length > MAX_SHOWN_NAME ? `${flat.slice(0, MAX_SHOWN_NAME - 1)}…` : flat;
  return `“${cut}”`;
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
export function failedProblem(err: unknown, failed: string): Problem {
  logger.error('[relay] a connection change failed', { err });
  return problemBody('internal_error', { detail: failed });
}

/**
 * With no owner yet there is no password to ask for, and the person at this
 * computer is the person (DOR-3330, Security on DOR-3467). So an action runs
 * with no sheet, but only for a person at this computer: an agent, an
 * approval token or any credential header is refused. The residual is
 * DOR-505's: a program here that sends none of them reads as the person until
 * an owner exists.
 *
 * @param c - The request.
 * @param personOnly - The refusal's sentence.
 * @returns The 403, or `undefined` when the person at this computer may go on.
 */
export function noOwnerRefusal(c: Context<ApiEnv>, personOnly: string): Response | undefined {
  const facts = honoRequestFacts(c);
  if (presentsProgramCredential(facts) || requirePersonAtThisComputer(facts) !== undefined) {
    return problem(c, 'person_only', { detail: personOnly });
  }
  return undefined;
}

/**
 * Send an adapter call's answer: a refusal as its problem document, anything
 * else as JSON with its own status.
 *
 * @param c - The request.
 * @param result - What {@link adapterResult} gave.
 */
function answer(c: Context<ApiEnv>, result: { status: number; body: unknown }): Response {
  if (result.status >= 400) return sendProblem(c, result.body as Problem);
  return c.json(result.body, result.status as ContentfulStatusCode);
}

/** How the confirm routes word a refusal: to anything but a person, and to a non-owner. */
const CONFIRM_WORDING = {
  personOnly: 'Only a person can confirm this setting.',
  action: 'confirm this setting',
};

/**
 * `POST /adapters/:id/confirm-references` with `{ fingerprint }`: the owner
 * confirms a connection paused for `env:`/`keychain:` references nobody
 * recorded a person saving (DOR-3271). It approves exactly the summary the
 * owner was shown, so a connection that changed since answers 409. It runs
 * only after "Confirm it's you" (DOR-3234): the route holds it and answers
 * `428`, and the step-up runs it once the owner's password passes.
 * `DELETE` on the same path is the toast's Undo: it takes the approval back
 * and pauses the connection again, and asks for nothing, since it only narrows. Both write the record that decides what a
 * connection may send, so both admit only the owner of this install
 * (`person_only` for an agent, `owner_only` for a signed-in person who does not
 * own it); anything else gets a 403.
 *
 * @param router - The adapter routes' router.
 * @param adapterManager - The adapter manager.
 * @param ownerExists - Whether this install has an owner yet; the owner account by default.
 */
export function registerConfirmReferencesRoute(
  router: Hono<ApiEnv>,
  adapterManager: AdapterManager,
  ownerExists: () => boolean = () => readOwnerAccount() !== null
): void {
  /** Run the confirm (or its Undo), as the answer the route gives. */
  const run = (id: string, fingerprint: string | null, undo: boolean) =>
    adapterResult(async () => {
      await adapterManager.confirmReferences(id, fingerprint, undo);
      return { status: 200, body: { ok: true } };
    }, 'Couldn’t confirm that setting. Try again.');
  const handle = async (c: Context<ApiEnv>, undo: boolean) => {
    const refusal = problemRefusalUnlessOwner(honoRequestFacts(c), CONFIRM_WORDING);
    if (refusal) return sendProblem(c, refusal);
    const id = c.req.param('id') ?? '';
    if (undo) {
      // Undo only narrows (it pauses the connection again), so it asks for nothing.
      return answer(c, await run(id, null, true));
    }
    const body = readJsonBody(c) as { fingerprint?: unknown } | undefined;
    if (typeof body?.fingerprint !== 'string') {
      return problem(c, 'invalid_request', { detail: 'Say which settings you confirmed.' });
    }
    const fingerprint = body.fingerprint;
    const shown = pausedView(adapterManager, id);
    if (!shown)
      return sendAdapterError(c, new AdapterError(`Adapter '${id}' not found`, 'NOT_FOUND'));
    // No owner yet: the person at this computer confirms with no sheet.
    if (!ownerExists()) {
      const refused = noOwnerRefusal(c, CONFIRM_WORDING.personOnly);
      if (refused) return refused;
      return answer(c, await run(id, fingerprint, false));
    }
    // "Confirm it's you" (DOR-3234, DOR-3467): held until the owner's step-up
    // passes. The commit re-checks the owner bar on the request that confirmed
    // it, then runs the same confirm, which re-reads the connection and refuses
    // with 409 if it changed since it was shown.
    return holdForStepUp(c, {
      kind: 'connection.confirm-setting',
      target: id,
      input: { id, fingerprint },
      reason: confirmReason(shown),
      commit: async (confirming) => {
        const stale = problemRefusalUnlessOwner(confirming, CONFIRM_WORDING);
        if (stale) return { status: stale.status, body: stale };
        return run(id, fingerprint, false);
      },
    });
  };
  router.post('/adapters/:id/confirm-references', (c) => handle(c, false));
  router.delete('/adapters/:id/confirm-references', (c) => handle(c, true));
}

/**
 * Register `POST /adapters/:id/enable`. Turning a chat connection back on lets
 * its people reach your agents again (Security S7 on DOR-4355 M3): the owner
 * confirms it's them, and no agent turns one on over HTTP. One that is on
 * already answers at once and changes nothing.
 *
 * @param router - The connection routes.
 * @param adapterManager - The connections.
 */
export function registerEnableRoute(router: Hono<ApiEnv>, adapterManager: AdapterManager): void {
  router.post('/adapters/:id/enable', async (c) => {
    const id = c.req.param('id');
    const enable = async () => {
      try {
        await adapterManager.enable(id);
        return c.json({ ok: true });
      } catch (err) {
        if (err instanceof AdapterError) return sendAdapterError(c, err);
        return sendProblem(c, failedProblem(err, 'Couldn’t turn that connection on. Try again.'));
      }
    };
    // Already on: nothing to do, and calling enable here could undo a person's switch-off
    // that landed after this read.
    if (adapterManager.getAdapter(id)?.config.enabled === true) return c.json({ ok: true });
    return runFrontDoorWrite(c, {
      kind: 'relay.binding',
      target: id,
      input: { op: 'enable-adapter', id },
      reason: `Turn ${quotedName(adapterManager.resolveAdapterName(id))} back on, so its people can reach your agents again.`,
      subject: 'what a chat connection may do',
      run: enable,
    });
  });
}
