/**
 * The words the Advanced section reads off a destination, a test result and a
 * refusal, and the add form's shape. Nothing here holds or shows a secret's value.
 *
 * @module features/settings/lib/telemetry-destination-lines
 */
import type {
  TelemetryDestinationAddInput,
  TelemetryDestinationFormat,
  TelemetryDestinationTestResult,
  TelemetryDestinationView,
} from '@dorkos/shared/telemetry-destinations';

/** How each format reads in the app. */
export const FORMAT_LABEL: Record<TelemetryDestinationFormat, string> = {
  dorkos: 'DorkOS',
  posthog: 'PostHog',
  otlp: 'OTLP',
};

/** Hosts a request to never leaves this computer. */
const LOCAL_HOST = /^(localhost|127(?:\.\d+){3}|\[::1\]|.+\.localhost)$/i;

/**
 * An address's host, or the address itself when it doesn't parse.
 *
 * @param address - A destination's url, host or endpoint.
 */
export function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

/**
 * What a row is called: its name, or its host when it has none.
 *
 * @param destination - The destination.
 */
export function destinationTitle(destination: TelemetryDestinationView): string {
  return destination.name ?? hostOf(destination.address);
}

/**
 * Whether a typed address would send over plain http to another computer.
 *
 * @param address - The address as typed.
 */
export function isPlainHttpElsewhere(address: string): boolean {
  try {
    const url = new URL(address.trim());
    return url.protocol === 'http:' && !LOCAL_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

/** Why a test send didn't arrive, as a row says it. */
function failureWords(result: TelemetryDestinationTestResult): string {
  switch (result.reason) {
    case 'http-status':
      return result.status === undefined ? 'refused' : `answered ${result.status}`;
    case 'redirect':
      return 'redirected';
    case 'timeout':
      return 'no answer';
    case 'address':
      return 'address not allowed';
    case 'secret':
      return 'saved key missing';
    default:
      return 'couldn’t connect';
  }
}

/**
 * A test send's result, as the row shows it: whether it arrived, and how long it took.
 *
 * @param result - What the test reported.
 */
export function testResultLine(result: TelemetryDestinationTestResult): string {
  return result.ok
    ? `Arrived in ${result.latencyMs}\u00a0ms`
    : `Didn’t arrive: ${failureWords(result)} (${result.latencyMs}\u00a0ms)`;
}

/** How each field a schema refusal can name reads. */
const FIELD_WORDS: Record<string, string> = {
  name: 'name',
  url: 'address',
  host: 'host',
  endpoint: 'endpoint',
  projectKey: 'project key',
  headers: 'headers',
};

/**
 * A rejection's own words: the server's sentence, or the field its schema refused.
 *
 * @param error - What the change rejected with.
 */
export function changeError(error: unknown): string {
  const err = error as {
    noResponse?: unknown;
    issues?: { fieldErrors?: Record<string, unknown> };
  } | null;
  if (err?.noResponse === true) return 'Can’t reach DorkOS. Check that it’s running.';
  const field = Object.keys(err?.issues?.fieldErrors ?? {}).find((key) => key in FIELD_WORDS);
  if (field) return `Check the ${FIELD_WORDS[field]}.`;
  return error instanceof Error && error.message !== ''
    ? error.message
    : 'That didn’t work. Try again.';
}

/**
 * Whether asking again could help: nothing answered, or the server broke. A refusal (only the
 * owner, not here) says the same thing every time.
 *
 * @param error - What the read rejected with.
 */
export function retryCouldHelp(error: unknown): boolean {
  const err = error as { noResponse?: unknown; status?: unknown } | null;
  if (err?.noResponse === true) return true;
  return typeof err?.status !== 'number' || err.status >= 500;
}

/** One OTLP header row as typed. */
export interface HeaderRow {
  /** A key for React; never sent. */
  id: string;
  name: string;
  value: string;
}

/** The add form as typed. Secrets live here only while the form is open. */
export interface DestinationForm {
  format: TelemetryDestinationFormat;
  name: string;
  address: string;
  projectKey: string;
  headers: HeaderRow[];
}

/** The form a fresh Add opens with. */
export const EMPTY_DESTINATION_FORM: DestinationForm = {
  format: 'dorkos',
  name: '',
  address: '',
  projectKey: '',
  headers: [],
};

/** A field the form can point a problem at. */
export type FormField = 'address' | 'projectKey' | 'headers';

/** What the form says before it sends anything. */
export interface FormProblem {
  field: FormField;
  message: string;
}

/**
 * What is missing before the form can send, or `null`.
 *
 * @param form - The form as typed.
 */
export function destinationFormProblem(form: DestinationForm): FormProblem | null {
  if (form.address.trim() === '') {
    return { field: 'address', message: 'Enter an address.' };
  }
  if (form.format === 'posthog' && form.projectKey.trim() === '') {
    return { field: 'projectKey', message: 'Enter the project key.' };
  }
  if (form.format === 'otlp') {
    const half = form.headers.some((row) => (row.name.trim() === '') !== (row.value === ''));
    if (half) return { field: 'headers', message: 'Give each header a name and a value.' };
  }
  return null;
}

/**
 * The add as the server takes it: the address in its format's field, and only that format's secrets.
 *
 * @param form - The form as typed, with no problem left.
 */
export function addInputFrom(form: DestinationForm): TelemetryDestinationAddInput {
  const name = form.name.trim();
  const common = { ...(name === '' ? {} : { name }), format: form.format };
  const address = form.address.trim();
  if (form.format === 'posthog') {
    return { ...common, host: address, projectKey: form.projectKey.trim() };
  }
  if (form.format === 'otlp') {
    const headers = form.headers
      .filter((row) => row.name.trim() !== '')
      .map((row) => ({ name: row.name.trim(), value: row.value }));
    return { ...common, endpoint: address, ...(headers.length > 0 ? { headers } : {}) };
  }
  return { ...common, url: address };
}
