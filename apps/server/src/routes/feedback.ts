/**
 * The feedback routes left by hand: the room preview, and the body limit the whole group has.
 *
 * Sending a report (`POST /api/feedback`) is `feedback.create`
 * (`services/telemetry/reporters/feedback-send-capability.ts`), and the "Your reports" view
 * (`GET /api/feedback/mine`) is `feedback.list_mine`, both on the capability mount (DOR-4978).
 *
 * @module routes/feedback
 */
import bodyParser from 'body-parser';
import { Hono } from 'hono';
import { MAX_FEEDBACK_ROOM_ID_LEN } from '@dorkos/shared/telemetry-events';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { problem, underMount, type BodyRule } from '@dorkos/http-kit';
import { getRoomTranscriptExcerpt } from '../services/rooms/messages/room-transcript-excerpt.js';
import { feedbackReaderOf } from './feedback-reader.js';

const router = new Hono<ApiEnv>();

/**
 * The JSON body rule for this group alone, with a ceiling above the app-wide
 * 1 MB limit (`http/request-body.ts`).
 *
 * A feedback submission may carry an opt-in screenshot inline as a `data:` URL
 * (`MAX_FEEDBACK_SCREENSHOT_DATA_URL_LEN`, 850,000 chars) on top of the
 * message, diagnostics and transcript excerpt. Those caps count CHARACTERS
 * while every body limit counts BYTES, and the two only coincide for ASCII: a
 * report written in a multibyte script costs up to 3 bytes per character, so
 * the ~890,000-character worst case is ~890 KB of ASCII but can exceed 1 MB in
 * practice. The screenshot itself is base64 and therefore always 1:1, which is
 * why the prose fields are the ones that move. Hence the headroom here — and,
 * for the site's own byte cap further along, the drop-the-screenshot retry in
 * `feedback-reporter.ts`.
 *
 * It is a rule of the chain's body stage, chosen INSTEAD of the app-wide
 * parser for every path under `/api/feedback`, because the body is parsed
 * before any route runs: a parser on the route itself would come too late, and
 * the app-wide 1 MB limit would refuse the submission first.
 */
export const feedbackBodyRule: BodyRule = {
  matches: (_method, path) => underMount(path, '/api/feedback'),
  parse: bodyParser.json({ limit: '2mb' }),
};

/**
 * GET /api/feedback/room-transcript?roomId= — the room excerpt a report would
 * attach, for the dialog's preview (DOR-2108). It runs the very function a send
 * runs, so the preview IS what leaves the machine, not an approximation of it.
 * `throughSeq` is the newest message shown, which a send hands back so nothing
 * that lands after the preview is sent unseen (`null` with nothing to show).
 * A room the reporter cannot see answers an empty `text`, the same as a room
 * with nothing in it: the preview has nothing to show either way, and this
 * route says nothing about which rooms exist.
 */
router.get('/room-transcript', async (c) => {
  const roomId = c.req.query('roomId');
  if (!roomId || roomId.length > MAX_FEEDBACK_ROOM_ID_LEN) {
    return problem(c, 'invalid_request', { detail: 'Send the room as `roomId`.' });
  }
  const reader = feedbackReaderOf(honoRequestFacts(c));
  const excerpt = reader && (await getRoomTranscriptExcerpt(roomId, reader));
  return c.json({ text: excerpt?.text ?? '', throughSeq: excerpt?.throughSeq ?? null });
});

/**
 * Claim every path under `/api/feedback`, served or not, so a request to one
 * no route serves still gets this group's body limit before its `/api` 404,
 * as it always had.
 */
router.all('*', (c) => c.notFound());

export default router;
