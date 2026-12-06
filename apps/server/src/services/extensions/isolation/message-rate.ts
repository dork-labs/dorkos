/** Count each child's messages in its own one-second window and report only the first excess. */
export function messageRateCheck(limit: number, warn: () => void): (now: number) => boolean {
  let windowStart = 0;
  let count = 0;
  return (now) => {
    if (now - windowStart >= 1_000) {
      windowStart = now;
      count = 0;
    }
    if (++count <= limit) return true;
    if (count === limit + 1) warn();
    return false;
  };
}
