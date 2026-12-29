/**
 * Refuse, when the app is built, an HTTP surface whose answer and caller fields
 * (`HttpAnswerSurface`) contradict each other or name something off their closed lists, so a
 * wrong declaration never waits for a request. Called for every capability the mount serves
 * (`capability-http.ts`).
 *
 * @module routes/capability-http-shape
 */
import {
  ACCOUNT_OWNER_PLACE_SENTENCES,
  HTTP_CALLER_FACTS,
  HTTP_RATE_BUDGETS,
  HTTP_RATE_LIMIT_SENTENCES,
  HTTP_ROOM_CALLER_DOORS,
  HTTP_VARY_HEADERS,
  REFUSED_CONFIRM_SENTENCES,
  type HttpSurface,
} from '@dorkos/shared/capabilities';

import type { CapabilityDefinition } from '../services/core/capabilities/capability-definition.js';
import { httpReadsBody } from '../services/core/capabilities/declarations/http-reads-body.js';
import { answersOnOwnPathOnly } from './own-path-only.js';

/**
 * Check one capability's declared answer and caller fields.
 *
 * @param id - The capability's id, for the message.
 * @param http - Its HTTP surface.
 * @throws Naming what the declaration may not have.
 */
export function assertHttpShape(id: CapabilityDefinition['id'], http: HttpSurface): void {
  const fail = (why: string): never => {
    throw new Error(`Capability "${id}" ${why}.`);
  };
  if (http.successes?.length === 0) fail('declares per-call statuses, so it names at least one');
  if (http.spanningParams?.some((name) => !http.path.includes(`{${name}}`))) {
    fail('lets a segment hold slashes, so its path has that segment');
  }
  if (http.bodyField !== undefined) {
    const filled = [...http.path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => name!);
    const others = [...filled.map((name) => http.params?.[name] ?? name), ...(http.query ?? [])];
    if (!httpReadsBody(http)) fail('takes its whole body as a field, so it reads a body');
    if (others.includes(http.bodyField))
      fail('takes its body as a field, which fills nothing else');
    if (http.bodyMustMatchPath)
      fail('takes its body as a field or matches it to the path: not both');
  }
  if (http.secretBody && !httpReadsBody(http)) fail('carries a secret, so it reads a body');
  if (http.refuseUnknownQuery && !httpReadsBody(http)) {
    fail('refuses a query field it does not read, so it is a write');
  }
  // The mount matches the body to the path before the dispatcher, where these two answer first.
  if (http.bodyMustMatchPath && (http.rateLimit || http.signInFirst || http.sessionReadGuard)) {
    fail(
      'matches its body to the path, so it has no rate limit or chat guard and asks for no sign-in first'
    );
  }
  if (http.roomCallerDoor !== undefined) {
    if (http.roomCaller === undefined) fail('names a room caller door, so it asks for the caller');
    if (!HTTP_ROOM_CALLER_DOORS.includes(http.roomCallerDoor)) {
      fail('names a room caller door off the closed list');
    }
  }
  if (http.sessionReadGuard !== undefined) {
    const filled = [...http.path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => name!);
    if (!filled.map((name) => http.params?.[name] ?? name).includes(http.sessionReadGuard)) {
      fail('guards the chat it names, so its path fills that field');
    }
    // With no room caller (MCP, in-process) the registry refuses, so no door goes around the guard.
    if (http.roomCaller === undefined) fail('guards the chat it names, so it asks for the caller');
  }
  if (http.callerFacts?.some((name) => !HTTP_CALLER_FACTS.includes(name))) {
    fail('asks for a caller fact off the closed list');
  }
  // The bar answers by the arriving request's method, and `/invoke` is always a POST, so a read
  // may ask it only when it answers on its own path and nowhere else.
  const asksFirstSend = http.callerFacts?.some((n) => n === 'personChat' || n === 'commandScope');
  const ownPathOnly = answersOnOwnPathOnly({ id, surfaces: { http } });
  if (asksFirstSend && http.method === 'get' && !ownPathOnly) {
    fail('asks the first-Send bar, so it is a write or answers only on its own path');
  }
  const rate = http.rateLimit;
  if (rate) {
    if (![rate.windowMs, rate.limit].every((n) => Number.isSafeInteger(n) && n > 0)) {
      fail('declares a rate limit, so its window and limit are whole numbers above zero');
    }
    if (!HTTP_RATE_LIMIT_SENTENCES.includes(rate.detail)) {
      fail('declares a rate limit, so it refuses with a sentence from the closed list');
    }
    if (rate.budget !== undefined && !HTTP_RATE_BUDGETS.includes(rate.budget)) {
      fail('shares a rate limit, so its budget is on the closed list');
    }
  }
  if (http.accountOwnerPlace !== undefined) {
    if (http.callerBar !== 'account-owner') {
      fail('asks where its owner is, so it has the account-owner bar');
    }
    if (!ACCOUNT_OWNER_PLACE_SENTENCES.includes(http.accountOwnerPlace)) {
      fail('asks where its owner is, so it refuses with a sentence from the closed list');
    }
  }
  if (http.refusedConfirm !== undefined) {
    if (http.callerBar === undefined || http.stepUp?.kind !== 'hold') {
      fail('words a refused confirm, so it has a caller bar and holds for one');
    }
    if (!REFUSED_CONFIRM_SENTENCES.includes(http.refusedConfirm)) {
      fail('words a refused confirm, so its sentence is on the closed list');
    }
  }
  const headers = http.answerHeaders;
  if (headers) {
    if (http.noStore) fail('declares its answer headers and no-store: not both');
    // Every `/api` answer varies on it already, and this replaces that header.
    if (!headers.vary.includes('Origin')) fail('varies its answers, so on Origin too');
    if (!headers.vary.every((name) => HTTP_VARY_HEADERS.includes(name))) {
      fail('varies its answers on a header off the closed list');
    }
  }
}
