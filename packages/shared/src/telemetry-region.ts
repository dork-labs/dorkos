/**
 * Whether a locale or time zone points at a region where the first-run
 * telemetry card must be a real choice (ADR 261122-133041, "Region").
 *
 * The gated regions are the EU, the EEA, the UK and Switzerland. The card is a
 * choice when either signal, from the server or from the viewing browser,
 * points there, or when either is unknown. Region is never looked up from an
 * IP address: only the locale and time zone the machine itself reports.
 *
 * Both signals are rough. Erring towards the choice costs signal, never trust,
 * so every doubt here lands on "needs the choice": a missing value, `C`,
 * `POSIX`, a language with no country, `UTC` and its aliases, and all of
 * `Europe/*` (which also covers some countries outside the gated regions).
 *
 * Pure, so the server, the CLI and the client all decide the same way.
 *
 * @module telemetry-region
 */

/**
 * ISO 3166-1 country codes in the gated regions: the EU 27, the rest of the
 * EEA, the UK (and the Crown Dependencies, Gibraltar), Switzerland, and the
 * EU's outermost regions and Åland, which have their own codes.
 */
const GATED_COUNTRIES: ReadonlySet<string> = new Set([
  // EU 27
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  // The rest of the EEA, the UK and Switzerland
  'IS',
  'LI',
  'NO',
  'GB',
  'UK',
  'CH',
  // UK Crown Dependencies and Gibraltar; EU outermost regions; Åland
  'IM',
  'JE',
  'GG',
  'GI',
  'GP',
  'MQ',
  'GF',
  'RE',
  'YT',
  'MF',
  'AX',
]);

/**
 * Time zones outside `Europe/*` that sit in a gated region: the Canaries,
 * Madeira, the Azores, Ceuta, Iceland, the Faroes, Svalbard, Cyprus and the EU
 * outermost regions.
 */
const GATED_ZONES: ReadonlySet<string> = new Set([
  'Atlantic/Canary',
  'Atlantic/Madeira',
  'Atlantic/Azores',
  'Atlantic/Reykjavik',
  'Atlantic/Faroe',
  'Africa/Ceuta',
  'Arctic/Longyearbyen',
  'Asia/Nicosia',
  'Asia/Famagusta',
  'America/Guadeloupe',
  'America/Martinique',
  'America/Cayenne',
  'America/Marigot',
  'Indian/Reunion',
  'Indian/Mayotte',
]);

/** Zone names that say nothing about where a machine is: UTC and its aliases. */
const UNKNOWN_ZONES: ReadonlySet<string> = new Set([
  'UTC',
  'UCT',
  'GMT',
  'Universal',
  'Zulu',
  'Greenwich',
]);

/** The two signals a machine reports about where it is. */
export interface RegionSignals {
  /** An IANA time zone, e.g. `Europe/Berlin`. Missing or empty reads as unknown. */
  readonly timeZone?: string | null;
  /** A locale, BCP 47 (`de-DE`) or POSIX (`de_DE.UTF-8`). Missing or empty reads as unknown. */
  readonly locale?: string | null;
}

/**
 * The country a locale names, upper-cased, or `null` when it names none.
 * Reads both `de-DE` and `de_DE.UTF-8@euro`, and skips a script subtag
 * (`zh-Hant-TW`). A numeric area (`es-419`) is returned as is.
 */
function countryOf(locale: string): string | null {
  const base = locale.split('.')[0]!.split('@')[0]!;
  const parts = base.split(/[-_]/).slice(1);
  for (const part of parts) {
    if (/^[A-Za-z]{2}$/.test(part) || /^\d{3}$/.test(part)) return part.toUpperCase();
  }
  return null;
}

/**
 * Whether a time zone needs the choice: unknown, `UTC`-like, `Etc/*`, all of
 * `Europe/*`, or one of the gated zones outside it.
 *
 * @param timeZone - The IANA zone name.
 */
export function timeZoneNeedsChoice(timeZone: string | null | undefined): boolean {
  const zone = timeZone?.trim() ?? '';
  if (zone === '') return true;
  if (UNKNOWN_ZONES.has(zone) || zone.startsWith('Etc/')) return true;
  return zone.startsWith('Europe/') || GATED_ZONES.has(zone);
}

/**
 * Whether a locale needs the choice: unknown (`C`, `POSIX`, empty), a language
 * with no country or with a numeric area instead of one, or a country in a
 * gated region.
 *
 * @param locale - The locale string.
 */
export function localeNeedsChoice(locale: string | null | undefined): boolean {
  const value = locale?.trim() ?? '';
  if (value === '') return true;
  const language = value.split(/[._@-]/)[0]!.toUpperCase();
  if (language === 'C' || language === 'POSIX') return true;
  const country = countryOf(value);
  // No country, or a numeric UN M49 area (`150` Europe, `419` Latin America):
  // an area is not a country, so it is unknown.
  if (country === null || /^\d{3}$/.test(country)) return true;
  return GATED_COUNTRIES.has(country);
}

/**
 * Whether one machine's signals need the first-run card to be a real choice:
 * when either its time zone or its locale points at a gated region, or either
 * is unknown.
 *
 * @param signals - The machine's time zone and locale.
 */
export function regionNeedsChoice(signals: RegionSignals): boolean {
  return timeZoneNeedsChoice(signals.timeZone) || localeNeedsChoice(signals.locale);
}
