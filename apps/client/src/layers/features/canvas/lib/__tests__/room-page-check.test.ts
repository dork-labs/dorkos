import { describe, it, expect, vi } from 'vitest';
import { checkRoomPage } from '../room-page-check';

const URL_ = `/api/rooms/R/canvas/media/${'a'.repeat(16)}-${'b'.repeat(64)}.html`;

describe('checkRoomPage', () => {
  it('says a copy that is not there is gone, so the view never frames a 404', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }));
    expect(await checkRoomPage(URL_, fetchImpl)).toBe('gone');
    expect(fetchImpl).toHaveBeenCalledWith(URL_, expect.objectContaining({ method: 'HEAD' }));
  });

  it('says a page with no answer at all is unreachable', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await checkRoomPage(URL_, fetchImpl)).toBe('unreachable');
  });

  it('frames the page on any other answer', async () => {
    for (const status of [200, 206, 403, 500]) {
      const fetchImpl = vi.fn(async () => new Response(null, { status }));
      expect(await checkRoomPage(URL_, fetchImpl)).toBe('ok');
    }
  });
});
