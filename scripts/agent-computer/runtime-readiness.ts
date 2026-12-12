import { get, type RequestOptions } from 'node:http';

const CAPTURE_LEAD_MS = 5_000;
const PROBE_LIMIT_MS = 3_000;
const HEALTH_PATH = '/global/health';

const BASIC_AUTH = /^Basic [A-Za-z0-9+/]+={0,2}$/u;
const ACTIVE_STATES = ['active', 'activating', 'deactivating', 'inactive', 'failed', 'reloading'];
const SUBSTATES = ['running', 'dead', 'failed', 'auto-restart', 'start', 'stop', 'exited'];
const FREEZER_STATES = ['running', 'freezing', 'frozen'];

type HttpOutcome = 'not-run' | 'pending' | 'status' | 'timeout' | 'failed';
type GuestControlOutcome = 'not-run' | 'pending' | 'completed' | 'timeout' | 'failed' | 'invalid';

interface HostReadiness {
  hostHttpStatus: number | null;
  hostHttpOutcome: HttpOutcome;
}

interface GuestUnitReadiness {
  activeState: string | null;
  subState: string | null;
  freezerState: string | null;
  restarts: number | null;
  invocationStable: boolean | null;
}

/** The fixed results of the guest administrative command and its two local reads. */
export interface GuestReadiness {
  guestControlOutcome: GuestControlOutcome;
  guestHttpStatus: number | null;
  guestHttpOutcome: HttpOutcome;
  guestUnit: GuestUnitReadiness | null;
  dependencyWarningObserved: true | null;
}

/** A qualification-only snapshot taken while both seed requests are pending. */
type RuntimeReadiness = HostReadiness & GuestReadiness;

/** Status-only evidence available even if the private snapshot could not be saved. */
export interface RuntimeReadinessEvidence extends RuntimeReadiness {
  disposition:
    | 'no-overlap'
    | 'origin-mismatch'
    | 'authorization-mismatch'
    | 'scheduled'
    | 'probing'
    | 'overlap-ended'
    | 'expired'
    | 'write-pending'
    | 'saved'
    | 'write-failed';
  createsStarted: number;
  createsPending: number;
  createsRejected: number;
  createsAborted: number;
  createHttpStatuses: number[];
}

const unknownGuest: GuestReadiness = Object.freeze({
  guestControlOutcome: 'not-run',
  guestHttpStatus: null,
  guestHttpOutcome: 'not-run',
  guestUnit: null,
  dependencyWarningObserved: null,
});

/** Report a guest command failure separately from an HTTP observation. */
export function guestControlFailure(outcome: 'timeout' | 'failed'): GuestReadiness {
  return { ...unknownGuest, guestControlOutcome: outcome };
}

function isHttpStatus(status: unknown): status is number {
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599;
}

function ownedOrigin(endpoint: string): string | null {
  try {
    const url = new URL(endpoint);
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password)
      return url.origin;
  } catch {
    // The qualification supplies an owned forwarding URL.
  }
  return null;
}

type OpenHostRequest = (
  url: URL,
  options: RequestOptions,
  received: (response: { statusCode?: number; destroy(): void }) => void
) => { once(event: 'error', listener: () => void): unknown };

/**
 * Read the HTTP status using the pending create's auth only on its exact loopback origin.
 *
 * @internal Exported for testing.
 */
export function hostReadiness(
  endpoint: string,
  authorization: string,
  signal: AbortSignal,
  open: OpenHostRequest = get
): Promise<HostReadiness> {
  const origin = ownedOrigin(endpoint);
  if (!origin || !BASIC_AUTH.test(authorization) || signal.aborted)
    return Promise.resolve({ hostHttpStatus: null, hostHttpOutcome: 'not-run' });
  return new Promise((resolve) => {
    const failure = () =>
      resolve({ hostHttpStatus: null, hostHttpOutcome: signal.aborted ? 'timeout' : 'failed' });
    try {
      const request = open(
        new URL(HEALTH_PATH, origin),
        { signal, agent: false, headers: { Authorization: authorization } },
        (response) => {
          if (isHttpStatus(response.statusCode))
            resolve({ hostHttpStatus: response.statusCode, hostHttpOutcome: 'status' });
          else failure();
          response.destroy();
        }
      );
      request.once('error', failure);
    } catch {
      failure();
    }
  });
}

function unitValue(value: unknown, allowed: readonly string[]): string | null {
  return allowed.find((state) => state === value) ?? null;
}

function readGuestUnit(value: unknown): GuestUnitReadiness | null {
  if (!Array.isArray(value) || value.length !== 5) return null;
  const [active, sub, freezer, restarts, stable] = value as unknown[];
  return {
    activeState: unitValue(active, ACTIVE_STATES),
    subState: unitValue(sub, SUBSTATES),
    freezerState: unitValue(freezer, FREEZER_STATES),
    restarts:
      typeof restarts === 'number' && Number.isSafeInteger(restarts) && restarts >= 0
        ? restarts
        : null,
    invocationStable: typeof stable === 'boolean' ? stable : null,
  };
}

/** Project only HTTP status, fixed systemd fields and the pinned warning outcome. */
export function readGuestReadiness(output: string): GuestReadiness {
  try {
    const value: unknown = JSON.parse(output);
    if (Array.isArray(value) && value.length === 4) {
      const [status, httpOutcome, unit, warning] = value as unknown[];
      const httpStatus = isHttpStatus(status) ? status : null;
      if (
        (httpOutcome === 'status' && httpStatus !== null) ||
        (status === null &&
          (httpOutcome === 'timeout' || httpOutcome === 'failed' || httpOutcome === 'not-run'))
      ) {
        return {
          guestControlOutcome: 'completed',
          guestHttpStatus: httpStatus,
          guestHttpOutcome: httpOutcome,
          guestUnit: readGuestUnit(unit),
          dependencyWarningObserved: warning === true ? true : null,
        };
      }
    }
  } catch {
    // A malformed reply is distinct from an observed guest HTTP failure.
  }
  return { ...unknownGuest, guestControlOutcome: 'invalid' };
}

interface PendingCreate {
  origin: string | null;
  authorization: string | null;
}

interface ReadinessOptions {
  guest(timeoutMs: number): Promise<GuestReadiness>;
  record(result: RuntimeReadiness): Promise<void>;
  host?(endpoint: string, authorization: string, signal: AbortSignal): Promise<HostReadiness>;
}

/** Observe two overlapping creates once and retain only fixed outcomes for the caller. */
export function createReadinessCapture(options: ReadinessOptions) {
  const pending = new Set<PendingCreate>();
  const snapshot: RuntimeReadiness = {
    hostHttpStatus: null,
    hostHttpOutcome: 'not-run',
    ...unknownGuest,
  };
  const createHttpStatuses: number[] = [];
  let createsStarted = 0;
  let createsRejected = 0;
  let createsAborted = 0;
  let disposition: RuntimeReadinessEvidence['disposition'] = 'no-overlap';
  let deadline = Infinity;
  let armed = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;

  async function capture(
    first: PendingCreate,
    second: PendingCreate,
    origin: string,
    authorization: string
  ) {
    const bothPending = () => pending.size === 2 && pending.has(first) && pending.has(second);
    const start = Date.now();
    const probeDeadline = Math.min(deadline, start + PROBE_LIMIT_MS);
    const budget = probeDeadline - start;
    if (!bothPending() || stopped) return;
    if (budget <= 0) {
      disposition = 'expired';
      return;
    }

    disposition = 'probing';
    const controller = new AbortController();
    active = controller;
    const expires = setTimeout(() => controller.abort(), budget);
    try {
      const canProbe = () =>
        bothPending() && !controller.signal.aborted && Date.now() < probeDeadline;
      const stop = new Promise<void>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(), { once: true })
      );
      const probes = [
        Promise.resolve().then(async () => {
          if (!canProbe()) return;
          snapshot.hostHttpOutcome = 'pending';
          try {
            const value = await (options.host ?? hostReadiness)(
              origin,
              authorization,
              controller.signal
            );
            if (canProbe()) {
              snapshot.hostHttpStatus = value.hostHttpStatus;
              snapshot.hostHttpOutcome = value.hostHttpOutcome;
            }
          } catch {
            if (canProbe()) snapshot.hostHttpOutcome = 'failed';
          }
        }),
        Promise.resolve().then(async () => {
          if (!canProbe()) return;
          snapshot.guestControlOutcome = 'pending';
          try {
            const value = await options.guest(probeDeadline - Date.now());
            if (canProbe()) {
              snapshot.guestControlOutcome = value.guestControlOutcome;
              snapshot.guestHttpStatus = value.guestHttpStatus;
              snapshot.guestHttpOutcome = value.guestHttpOutcome;
              snapshot.guestUnit = value.guestUnit;
              snapshot.dependencyWarningObserved = value.dependencyWarningObserved;
            }
          } catch {
            if (canProbe()) snapshot.guestControlOutcome = 'failed';
          }
        }),
      ];
      await Promise.race([stop, Promise.allSettled(probes)]);
      if (!bothPending() || stopped) return;
      if (snapshot.hostHttpOutcome === 'pending') snapshot.hostHttpOutcome = 'timeout';
      if (snapshot.guestControlOutcome === 'pending') snapshot.guestControlOutcome = 'timeout';
      if (Date.now() >= deadline) {
        disposition = 'expired';
        return;
      }
      disposition = 'write-pending';
      try {
        await options.record({ ...snapshot });
        disposition = 'saved';
      } catch {
        disposition = 'write-failed';
      }
    } finally {
      clearTimeout(expires);
      controller.abort();
      active = undefined;
    }
  }

  function schedule() {
    if (stopped || armed || pending.size !== 2 || !Number.isFinite(deadline)) return;
    const [first, second] = pending;
    if (!first?.origin || first.origin !== second?.origin) {
      disposition = 'origin-mismatch';
      return;
    }
    const { origin, authorization } = first;
    if (
      !authorization ||
      authorization !== second.authorization ||
      !BASIC_AUTH.test(authorization)
    ) {
      disposition = 'authorization-mismatch';
      return;
    }
    armed = true;
    disposition = 'scheduled';
    timer = setTimeout(
      () => void capture(first, second, origin, authorization),
      Math.max(0, deadline - CAPTURE_LEAD_MS - Date.now())
    );
  }

  return {
    within(absoluteDeadline: number) {
      deadline = Math.min(deadline, absoluteDeadline);
      schedule();
    },
    async fetchCreate(request: Request, fetcher: (request: Request) => Promise<Response>) {
      if (stopped) return fetcher(request);
      const create = {
        origin: ownedOrigin(request.url),
        authorization: request.headers.get('authorization'),
      };
      createsStarted += 1;
      pending.add(create);
      try {
        const result = fetcher(request);
        schedule();
        const response = await result;
        if (isHttpStatus(response.status)) createHttpStatuses.push(response.status);
        return response;
      } catch (error) {
        if (request.signal.aborted) createsAborted += 1;
        else createsRejected += 1;
        throw error;
      } finally {
        pending.delete(create);
        if (disposition === 'scheduled' || disposition === 'probing') disposition = 'overlap-ended';
        clearTimeout(timer);
        active?.abort();
      }
    },
    stop(): RuntimeReadinessEvidence {
      if ((disposition === 'scheduled' || disposition === 'probing') && Date.now() >= deadline)
        disposition = 'expired';
      const createsPending = pending.size;
      stopped = true;
      pending.clear();
      clearTimeout(timer);
      active?.abort();
      return {
        ...snapshot,
        disposition,
        createsStarted,
        createsPending,
        createsRejected,
        createsAborted,
        createHttpStatuses: [...createHttpStatuses],
      };
    },
  };
}

const GUEST_READINESS = String.raw`
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import re
import subprocess
import sys
import time

unit = "dorkos-opencode.service"
deadline = time.monotonic() + int(sys.argv[1]) / 1000

def remaining():
    return max(0.0, deadline - time.monotonic())

def read_command(args):
    budget = min(0.6, remaining())
    if not budget:
        return None
    try:
        return subprocess.run(args, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=budget, text=True)
    except (OSError, subprocess.TimeoutExpired, UnicodeError):
        return None

def unit_properties(properties):
    result = read_command([
        "/usr/bin/systemctl", "show", "--no-pager", "--property=" + properties, unit,
    ])
    if not result or result.returncode != 0:
        return None
    return dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)

def invocation_id(properties):
    value = properties.get("InvocationID", "") if properties else ""
    return value if re.fullmatch("[a-f0-9]{32}", value) and int(value, 16) else None

def project(value, allowed):
    return value if value in allowed else None

def read_unit():
    fields = unit_properties("ActiveState,SubState,FreezerState,NRestarts,InvocationID")
    if fields is None:
        return None, None
    invocation = invocation_id(fields)
    restarts = fields.get("NRestarts", "")
    restart_count = int(restarts) if re.fullmatch("[0-9]{1,10}", restarts) else None
    stable = observed = None
    if invocation:
        match = read_command([
            "/usr/bin/journalctl", "--quiet", "--no-pager", "--unit=" + unit,
            "--output=json", "--output-fields=__CURSOR", "--lines=1",
            "--grep=background dependency install failed", "_SYSTEMD_INVOCATION_ID=" + invocation,
        ])
        second = invocation_id(unit_properties("InvocationID"))
        if second:
            stable = invocation == second
            if stable and match and match.returncode == 0 and match.stdout.strip():
                observed = True
    return [
        project(fields.get("ActiveState"), ("active", "activating", "deactivating", "inactive", "failed", "reloading")),
        project(fields.get("SubState"), ("running", "dead", "failed", "auto-restart", "start", "stop", "exited")),
        project(fields.get("FreezerState"), ("running", "freezing", "frozen")),
        restart_count,
        stable,
    ], observed

def read_http():
    budget = min(0.8, remaining())
    if not budget:
        return None, "not-run"
    connection = http.client.HTTPConnection("127.0.0.1", 4096, timeout=budget)
    try:
        connection.request("GET", "/global/health")
        response = connection.getresponse()
        try:
            return response.status, "status"
        finally:
            response.close()
    except TimeoutError:
        return None, "timeout"
    except (OSError, http.client.HTTPException):
        return None, "failed"
    finally:
        connection.close()

with ThreadPoolExecutor(max_workers=2) as probes:
    http_probe = probes.submit(read_http)
    unit_probe = probes.submit(read_unit)
    status, http_outcome = http_probe.result()
    unit_state, observed = unit_probe.result()
print(json.dumps([status, http_outcome, unit_state, observed]))
`;

/** Run the fixed body-free guest probe under the existing qualification owner. */
export function guestReadinessCommand(timeoutMs: number): string[] {
  return ['/usr/bin/python3', '-I', '-c', GUEST_READINESS, String(Math.floor(timeoutMs))];
}
