/**
 * Errors from browser extensions, not from dorkos.ai (DOR-5019).
 *
 * PostHog Error Tracking captures every uncaught error on the page, and a
 * browser extension's code runs on the page too. Crypto wallet extensions
 * throw a `window.ethereum.selectedAddress` TypeError on pages that never
 * asked for a wallet, and those errors filled the site's issue list. The
 * `before_send` hook drops an `$exception` that matches a rule below, before
 * the scrub runs, so a dropped event never leaves at all.
 *
 * Stack frames decide first: an error with one frame from a page script (an
 * http(s) address, ours or a script we load) is always kept, whatever its
 * message says. Only an error with no such frame can be dropped, by its
 * frames all coming from an extension or by its text naming the wallet API.
 *
 * @module lib/telemetry/extension-noise
 */
import type { CaptureResult } from 'posthog-js';

/** Address prefixes of code that a browser extension runs. */
const EXTENSION_SCHEMES = [
  'chrome-extension://',
  'moz-extension://',
  'safari-extension://',
  'safari-web-extension://',
] as const;

/** Error text that only wallet extensions produce: the injected `window.ethereum` API. */
const WALLET_SIGNATURES = [/\bwindow\.ethereum\b/, /\bselectedAddress\b/] as const;

/** A frame's location as Error Tracking records it, or `''`. */
function frameSource(frame: unknown): string {
  if (!frame || typeof frame !== 'object') return '';
  const { filename, abs_path } = frame as { filename?: unknown; abs_path?: unknown };
  if (typeof abs_path === 'string' && abs_path) return abs_path;
  return typeof filename === 'string' ? filename : '';
}

/** Whether a frame's location is a browser extension's own code. */
function isExtensionSource(source: string): boolean {
  const lower = source.toLowerCase();
  return EXTENSION_SCHEMES.some((scheme) => lower.startsWith(scheme));
}

/** Whether a frame's location is a script the page loaded over http(s). */
function isPageSource(source: string): boolean {
  return /^https?:\/\//i.test(source) || (source.startsWith('/') && !source.startsWith('//'));
}

/** The frames of every exception in an `$exception_list`. */
function framesOf(list: unknown[]): string[] {
  return list.flatMap((entry) => {
    const frames = (entry as { stacktrace?: { frames?: unknown } } | null)?.stacktrace?.frames;
    return Array.isArray(frames) ? frames.map(frameSource) : [];
  });
}

/** The type and message text of every exception, before the scrub empties it. */
function textsOf(list: unknown[], properties: Record<string, unknown>): string[] {
  const texts = list.map((entry) => {
    const { type, value } = (entry ?? {}) as { type?: unknown; value?: unknown };
    return `${typeof type === 'string' ? type : ''}: ${typeof value === 'string' ? value : ''}`;
  });
  const message = properties.$exception_message;
  if (typeof message === 'string') texts.push(message);
  return texts;
}

/**
 * Whether an event is an `$exception` thrown by a browser extension rather
 * than by the site: every stack frame is extension code, or no frame is a
 * page script and the error names the wallet API. Any other event, and any
 * exception with a page-script frame, is not noise.
 *
 * @param event - The event PostHog is about to send.
 */
export function isExtensionNoise(event: CaptureResult): boolean {
  if (event.event !== '$exception') return false;
  const properties = (event.properties ?? {}) as Record<string, unknown>;
  const list = Array.isArray(properties.$exception_list) ? properties.$exception_list : [];
  const sources = framesOf(list).filter(Boolean);
  if (sources.some(isPageSource)) return false;
  if (sources.length > 0 && sources.every(isExtensionSource)) return true;
  return textsOf(list, properties).some((text) =>
    WALLET_SIGNATURES.some((pattern) => pattern.test(text))
  );
}
