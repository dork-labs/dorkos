/**
 * The line on a card for work a program started: each answer covers one call. Plain text that wraps
 * and is never cut.
 *
 * @param many - The card holds a group of requests.
 */
export function StartedByProgramLine({ many = false }: { many?: boolean }) {
  return (
    <p
      data-slot="approval-started-by-program"
      className="text-muted-foreground text-xs text-pretty [overflow-wrap:anywhere]"
    >
      A program started this work, so your answer covers only{' '}
      {many ? 'these requests' : 'this request'}.
    </p>
  );
}
