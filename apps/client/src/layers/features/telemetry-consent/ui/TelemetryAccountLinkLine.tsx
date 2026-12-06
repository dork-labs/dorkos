import { Link2, Link2Off } from 'lucide-react';

/** Props for {@link TelemetryAccountLinkLine}. */
interface TelemetryAccountLinkLineProps {
  /** A stored "no" to linking: the row shows unchecked. */
  turnedOff: boolean;
  /** Which card it sits in: the choice card's line only applies if they share. */
  variant: 'inform' | 'choice';
}

/**
 * The account link, said on the card (ADR 261122-133041, "Account link"):
 * there is no second switch for it, so the card states where it stands. A
 * stored "no" stays a no, and the line says so.
 */
export function TelemetryAccountLinkLine({ turnedOff, variant }: TelemetryAccountLinkLineProps) {
  const Icon = turnedOff ? Link2Off : Link2;
  const text = turnedOff
    ? 'Not joined to your DorkOS account. You turned that off.'
    : variant === 'inform'
      ? 'If you link a DorkOS account, this data is joined to it.'
      : 'If you share and link a DorkOS account, this data is joined to it.';
  return (
    <p className="text-muted-foreground flex items-start gap-2 text-xs">
      <Icon className="mt-0.5 size-(--size-icon-xs) shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}
