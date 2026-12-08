import { Fragment } from 'react';

/** The arrow a version change is written with: "v1.2.0 → v1.3.0". */
const ARROW = ' → ';

/** Props for {@link VersionArrowText}. */
export interface VersionArrowTextProps {
  /** A line that may hold a version change, as `versionChange` writes it. */
  text: string;
}

/**
 * A line with its version arrows read out as "to": the `→` is hidden from
 * screen readers and an sr-only "to" stands in, as the Marketplace's Installed
 * rows do (designer, DOR-4984). A line with no arrow is drawn as it is.
 *
 * @param props - The line.
 */
export function VersionArrowText({ text }: VersionArrowTextProps) {
  const parts = text.split(ARROW);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && (
            <>
              {' '}
              <span aria-hidden>→</span>
              <span className="sr-only">to</span>{' '}
            </>
          )}
          {part}
        </Fragment>
      ))}
    </>
  );
}
