/**
 * What both HTTP doors onto a capability answer first, before any bar and
 * before the input is read: the `/api` 404 while the experiment it declares is
 * off (`http.experiment`, `declarations/experiment-gate.ts`), read on every call
 * the way the Settings switch shows it, then its declared
 * precheck (`http.precheck`, `cloud-account-prechecks.ts`).
 *
 * @module routes/capability-prechecks
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import { API_NOT_FOUND_DETAIL } from '../http/problems/api-not-found.js';
import { experimentOn } from '../services/core/config/describe-experiments.js';
import type { CapabilityDoorPorts } from './capability-dispatch.js';
import { precheckOf } from './cloud-account-prechecks.js';

/**
 * The `/api` 404, as a path no route serves answers it (`http/unclaimed.ts`),
 * for a capability whose experiment is off; `undefined` otherwise.
 *
 * @param http - The capability's HTTP surface, if it has one.
 */
export function experimentOffProblem(http: HttpSurface | undefined): Problem | undefined {
  if (http?.experiment === undefined || experimentOn(http.experiment)) return undefined;
  return problemBody('not_found', { detail: API_NOT_FOUND_DETAIL });
}

/**
 * The first answer a capability's doors give, or `undefined` to go on: its
 * experiment's 404, else its declared precheck's problem.
 *
 * @param http - The capability's HTTP surface, if it has one.
 * @param ports - What the doors were handed.
 */
export function doorPrecheck(
  http: HttpSurface | undefined,
  ports: CapabilityDoorPorts | undefined
): Problem | undefined {
  const hidden = experimentOffProblem(http);
  if (hidden) return hidden;
  return http?.precheck ? precheckOf(http.precheck, ports)?.() : undefined;
}
