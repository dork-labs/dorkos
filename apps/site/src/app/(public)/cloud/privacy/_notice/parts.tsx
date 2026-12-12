/**
 * The building blocks of the DorkOS Cloud privacy notice page: headings,
 * paragraphs, lists, the support link and the retention table.
 *
 * @module app/cloud/privacy/parts
 */
import type { ReactNode } from 'react';
import { company } from '@dorkos/shared/company';
import { RETENTION } from './retention';

/** The link style the legal pages share. */
export const LINK = 'text-charcoal hover:text-brand-orange underline';

/** The address privacy questions and requests go to. */
const SUPPORT_EMAIL = company.emails.support;

/** One titled part of the notice. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="text-charcoal font-mono text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** One titled sub-part of a section. */
export function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="text-charcoal text-lg font-medium">{title}</h3>
      {children}
    </div>
  );
}

/** A paragraph of the notice. */
export function P({ children }: { children: ReactNode }) {
  return <p className="text-warm-gray leading-relaxed">{children}</p>;
}

/** A bulleted list of the notice. */
export function List({ children }: { children: ReactNode }) {
  return <ul className="text-warm-gray ml-5 list-disc space-y-1.5 leading-relaxed">{children}</ul>;
}

/** The support address as a mail link. */
export function Support() {
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className={LINK}>
      {SUPPORT_EMAIL}
    </a>
  );
}

/** The "How long we keep it" table, one row per record. */
export function RetentionTable() {
  return (
    <div className="overflow-x-auto">
      <table className="text-warm-gray w-full border-collapse text-left text-sm leading-relaxed">
        <caption className="sr-only">How long we keep each record</caption>
        <thead>
          <tr className="border-warm-gray-light/30 border-b">
            <th scope="col" className="text-charcoal w-2/5 py-2 pr-4 font-semibold">
              What
            </th>
            <th scope="col" className="text-charcoal py-2 font-semibold">
              How long
            </th>
          </tr>
        </thead>
        <tbody>
          {RETENTION.map(([what, howLong]) => (
            <tr key={what} className="border-warm-gray-light/20 border-b align-top">
              <th scope="row" className="text-charcoal py-2 pr-4 font-normal">
                {what}
              </th>
              <td className="py-2">{howLong}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
