/**
 * Send an owner export to the local server to start a move
 * (community-host-operator-api P5).
 *
 * Its own module because it is the one hosted-community call with a progress
 * channel, and `fetch` still cannot report upload progress. The file goes as the
 * raw request body, straight from disk: nothing is read into memory here, which
 * matters for an export of several hundred megabytes. The local server measures
 * it, starts the move, and sends it on to the Community server itself, so the
 * upload token never reaches this page.
 *
 * @module shared/lib/transport/community-move-methods
 */
import type {
  CloudCommunityMoveResponse,
  CloudCommunityMoveStartInput,
} from '@dorkos/shared/cloud-schemas';
import {
  UPLOAD_CANCELED_MESSAGE,
  UPLOAD_STALLED_MESSAGE,
  UPLOAD_STALL_TIMEOUT_MS,
} from './upload-contract';
import { isProblem, readErrorBody, type Problem } from '@dorkos/shared/problem';
import { noRoomSentence, tooLargeSentence } from '@dorkos/shared/move-sizes';
import { buildQueryString } from './http-client';
import { APP_VERSION_HEADER } from '@dorkos/shared/app-version';
import { appVersionHeadersForChange, noteAppVersionAnswer } from '../app-version-guard';

/** A whole, non-negative byte count, or `undefined`. */
function bytesOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * The sentence for a refused move. A refusal over sizes carries only the
 * numbers (DOR-4979), so the sentence is built here from them; without them,
 * or for any other refusal, it is the server's own `detail`.
 *
 * @param body - The refusal.
 */
function refusalMessage(body: Problem): string {
  const sizes = body as Record<string, unknown>;
  if (body.code === 'disk_full') {
    const needed = bytesOf(sizes.neededBytes);
    const free = bytesOf(sizes.freeBytes);
    if (needed !== undefined && free !== undefined) return noRoomSentence(needed, free);
  }
  if (body.code === 'request_too_large') {
    const archive = bytesOf(sizes.archiveBytes);
    const limit = bytesOf(sizes.limitBytes);
    if (archive !== undefined && limit !== undefined) return tooLargeSentence(archive, limit);
  }
  return readErrorBody(body, 'Couldn’t start the move. Try again.').message;
}

/**
 * The move route's answer from a parsed body: its `ok` envelope, or its refusal
 * (a problem document, DOR-4979) read into the same envelope, with `mayExist`
 * kept when the move may still be there. `null` for anything else.
 *
 * @param body - The parsed response body.
 * @internal Exported for testing.
 */
export function moveResponseOf(body: unknown): CloudCommunityMoveResponse | null {
  if (isProblem(body)) {
    const mayExist = (body as { mayExist?: unknown }).mayExist === true;
    return {
      ok: false,
      message: refusalMessage(body),
      ...(mayExist ? { mayExist: true as const } : {}),
    };
  }
  return typeof body === 'object' &&
    body !== null &&
    typeof (body as { ok?: unknown }).ok === 'boolean'
    ? (body as CloudCommunityMoveResponse)
    : null;
}

/**
 * Start a move by sending the export to the local server.
 *
 * Resolves with the route's answer, a refusal included; rejects only when no
 * answer arrived (the connection broke, went silent, or was cancelled).
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 * @param file - The owner export.
 * @param input - The idempotency key, the name and the optional web address.
 * @param onProgress - Called as the file reaches the local server.
 * @param signal - Stops sending.
 */
export function startHostedCommunityMoveOverHttp(
  baseUrl: string,
  file: Blob,
  input: CloudCommunityMoveStartInput,
  onProgress?: (progress: { loaded: number; total: number }) => void,
  signal?: AbortSignal
): Promise<CloudCommunityMoveResponse> {
  const url = `${baseUrl}/cloud/communities/moves${buildQueryString({
    idempotencyKey: input.idempotencyKey,
    name: input.name,
    shortName: input.shortName,
  })}`;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(UPLOAD_CANCELED_MESSAGE));
      return;
    }
    // A page older than its server sends no change; the move waits for the reload (DOR-5515).
    const versionHeaders = appVersionHeadersForChange();
    if (versionHeaders === null) return;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    // Ride the session cookie when login is on, like every other call.
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/zip');
    for (const [name, value] of Object.entries(versionHeaders)) xhr.setRequestHeader(name, value);
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    // Silence, not duration: a big export on a slow link is healthy, a
    // connection that has said nothing for the stall window is not.
    const heardSomething = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        reject(new Error(UPLOAD_STALLED_MESSAGE));
        xhr.abort();
      }, UPLOAD_STALL_TIMEOUT_MS);
    };
    xhr.upload.addEventListener('progress', (event) => {
      heardSomething();
      if (event.lengthComputable) onProgress?.({ loaded: event.loaded, total: event.total });
    });
    xhr.addEventListener('progress', heardSomething);
    xhr.addEventListener('load', () => {
      clearTimeout(stallTimer);
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = undefined;
      }
      if (noteAppVersionAnswer(xhr.getResponseHeader(APP_VERSION_HEADER), xhr.status, body)) return;
      const answer = moveResponseOf(body);
      if (answer) resolve(answer);
      else reject(new Error(`HTTP ${xhr.status}`));
    });
    xhr.addEventListener('error', () => {
      clearTimeout(stallTimer);
      reject(new Error('Couldn’t upload the file'));
    });
    xhr.addEventListener('abort', () => {
      clearTimeout(stallTimer);
      reject(new Error(UPLOAD_CANCELED_MESSAGE));
    });
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
    heardSomething();
  });
}
