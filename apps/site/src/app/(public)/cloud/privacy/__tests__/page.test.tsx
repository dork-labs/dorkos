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
      /\[operator|\[the day|\[Decision|Before this is published|CLD-|DORKOS_/i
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
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) {
      expect(row.querySelector('th')?.textContent?.trim()).toBeTruthy();
      expect(row.querySelector('td')?.textContent?.trim()).toBeTruthy();
    }
  });
});
