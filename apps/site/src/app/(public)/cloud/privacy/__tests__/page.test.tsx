/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

import CloudPrivacyPage from '../page';

describe('the privacy notice for DorkOS Cloud page', () => {
  // Independent literals on purpose: if the company module changes, this test
  // asks someone to confirm the published notice should change with it.
  it('names the company that is responsible, and its address', () => {
    const { container } = render(<CloudPrivacyPage />);
    const text = container.textContent ?? '';
    expect(text).toContain(
      '144 Studio, LLC, a limited liability company organized in Texas, United States, runs DorkOS Cloud'
    );
    expect(text).toContain('605 W 9th Street, Unit #4144, Austin, TX 78701, United States.');
  });

  it('leaves no draft placeholder behind', () => {
    const { container } = render(<CloudPrivacyPage />);
    expect(container.textContent).not.toMatch(
      /\[[a-z ]+[\]:]|Before this is published|\b[A-Z]{3}-\d+\b|\b[A-Z]+_[A-Z_]+\b/
    );
  });

  // The sign-up agreement is not live yet. Its text returns only with a new
  // version of the notice.
  it('describes no agreement step', () => {
    const { container } = render(<CloudPrivacyPage />);
    const text = container.textContent ?? '';
    expect(text).not.toContain('How you agree to this');
    expect(text).not.toContain('2 years more');
    expect(text).not.toContain('asks you to read');
  });

  // Each line here was checked against what the service does. A wording change
  // that drops one of them changes a promise, so it has to change this test too.
  it('keeps the checked facts about billing, abuse signals and community sign-in', () => {
    const { container } = render(<CloudPrivacyPage />);
    const text = container.textContent ?? '';
    expect(text).not.toContain('one-way code of a device or payment');
    expect(text).not.toMatch(/ledger and billing records for 7 years/);
    expect(text).toContain('keep the ledger and billing records for at least 7 years');
    expect(text).toContain('on a first purchase we rely on your statement that you are');
    expect(text).toContain('start a community or ask for early access');
    expect(text).toContain('we keep its record, marked as disconnected, until you delete');
    expect(text).toContain('Signing in to a community with your DorkOS account');
    expect(text).toContain('is made only for Spaces and is not your account id');
  });

  // Usage statistics and error reports go to PostHog: the notice names it,
  // says what each holds and does not, and how long each is kept.
  it('says what goes to PostHog, what never does, and for how long', () => {
    const { container } = render(<CloudPrivacyPage />);
    const text = container.textContent ?? '';
    expect(text).toContain('PostHog keeps our usage statistics and error reports');
    expect(text).toContain('linked to your account by its account number');
    expect(text).toContain('never hold your name or email address');
    expect(text).toContain('There is no setting to turn these notes off');
    expect(text).toContain('ask PostHog to delete your usage statistics');
    expect(text).toContain('PostHog keeps error reports until its own retention period ends');
    expect(text).not.toContain('PostHog deletes error reports after 90 days.');
    expect(text).toContain('it isn’t linked to your usage statistics');
    expect(text).toContain('the only address PostHog sees is our server’s');
    expect(text).not.toContain('PostHog stores no IP address');
    const rows = [...container.querySelectorAll('tbody tr')].map((row) =>
      row.querySelector('th')?.textContent?.trim()
    );
    expect(rows).toContain('Usage statistics, in PostHog');
    expect(rows).toContain('Error reports, in PostHog');
    const periods = Object.fromEntries(
      [...container.querySelectorAll('tbody tr')].map((row) => [
        row.querySelector('th')?.textContent?.trim(),
        row.querySelector('td')?.textContent?.trim(),
      ])
    );
    expect(periods['Usage statistics, in PostHog']).toMatch(
      /^Until you delete your account, or until PostHog’s own retention period ends, if sooner\./
    );
    expect(periods['Error reports, in PostHog']).toMatch(
      /^Until PostHog’s own retention period ends\. A report names no account/
    );
  });

  it('links only pages that exist on this site', () => {
    const { container } = render(<CloudPrivacyPage />);
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/privacy');
    expect(hrefs).toContain('/cloud/terms');
    expect(hrefs).not.toContain('/cloud/subprocessors');
    expect(hrefs).not.toContain('/communities/privacy');
    for (const href of hrefs) {
      expect(href).toMatch(/^(\/(privacy|cloud\/terms)$|mailto:support@dorkos\.ai$)/);
    }
  });

  it('gives a period for every record in the retention table', () => {
    const { container } = render(<CloudPrivacyPage />);
    const rows = [...container.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(31);
    for (const row of rows) {
      expect(row.querySelector('th')?.textContent?.trim()).toBeTruthy();
      expect(row.querySelector('td')?.textContent?.trim()).toBeTruthy();
    }
  });

  // A phone reads the stacked list and a wider screen the table: one must
  // never say something the other does not.
  it('shows a phone the same retention rows as the table', () => {
    const { container } = render(<CloudPrivacyPage />);
    const tableRows = [...container.querySelectorAll('tbody tr')].map((row) => [
      row.querySelector('th')?.textContent,
      row.querySelector('td')?.textContent,
    ]);
    const listRows = [...container.querySelectorAll('dl > div')].map((row) => [
      row.querySelector('dt')?.textContent,
      row.querySelector('dd')?.textContent,
    ]);
    expect(listRows).toEqual(tableRows);
    expect(container.querySelector('dl')?.className).toContain('sm:hidden');
    expect(container.querySelector('table')?.parentElement?.className).toContain('hidden');
  });
});
