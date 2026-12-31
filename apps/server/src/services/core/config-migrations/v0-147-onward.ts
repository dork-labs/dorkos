/**
 * Config migration helpers from `0.147.0` on (`v0-90-onward.ts` is full). The
 * `CONFIG_MIGRATIONS` table in `index.ts` calls them, and `config-manager.ts`
 * re-exports them for the tests.
 *
 * @module services/core/config-migrations/v0-147-onward
 */
import { clampPublishingLimits } from '@dorkos/shared/config-schema';
import { channelsStoredOff, channelValuesAreOldDefaults } from '@dorkos/shared/telemetry-consent';

/**
 * Seed `telemetry.destinations` (DOR-5000) where the stored `telemetry`
 * section lacks it: dorkos.ai stays the built-in destination, as before, and
 * the owner has added none. `telemetry` is a section every stored config
 * already has, so nothing else writes this nested leaf to the file. A block
 * already there is never touched, so an owner's choice not to send to
 * dorkos.ai, or a destination they added, survives.
 *
 * @param store - The config store conf hands each migration.
 */
export function seedTelemetryDestinations(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const telemetry = store.get('telemetry');
  if (telemetry === null || typeof telemetry !== 'object' || Array.isArray(telemetry)) return;
  if ('destinations' in telemetry) return;
  store.set('telemetry', { ...telemetry, destinations: { alsoSendToDorkos: true, list: [] } });
}

/**
 * Settle `publishing.limits` (DOR-5405, spec `publish-and-share` §5.7). A new
 * top-level section lands on disk from conf's defaults before any key runs,
 * so this body heals only a hand-written one: a section that is not an object
 * becomes the defaults, and each stored limit is held to the most DorkOS
 * Publish's contract states, or reads as its default when malformed. A limit a
 * person lowered is kept. Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function settlePublishingLimits(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('publishing');
  const stored =
    section !== null && typeof section === 'object' && !Array.isArray(section)
      ? (section as Record<string, unknown>)
      : {};
  store.set('publishing', { ...stored, limits: clampPublishingLimits(stored.limits) });
}

/**
 * Turn published pages on (DOR-5302), once, for an install that upgraded while
 * the setting shipped off. `0.152.0` added `publishedPages.enabled: false` and
 * conf wrote it to every config on its first start, so a new default alone
 * reaches nobody who already upgraded. This changes only a stored `false`, the
 * old default, to `true`; a `true` stays, and a section that is not an object
 * is left for the schema to fill. Running it twice changes nothing.
 *
 * The trade-off, stated rather than hidden: a stored `false` that a person
 * CHOSE (switched on, then off again, on `0.152.0` to `0.153.1`) looks the same
 * on disk as the old default, so that install is turned on too. Turning it on
 * publishes nothing and shares nothing by itself; it shows the Published pages
 * screen and lets a person share. Anyone who switches it off again after this
 * runs stays off, because conf never runs a key twice.
 *
 * @param store - The config store conf hands each migration.
 */
export function turnOnPublishedPages(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('publishedPages');
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return;
  if ((section as { enabled?: unknown }).enabled !== false) return;
  store.set('publishedPages', { ...section, enabled: true });
}

/**
 * Give the stored `permissions` section an empty `trustedSources` list (spec `fewer-asks` §7.2).
 * `permissions` is a section every stored config already has, so conf's defaults merge never adds
 * the new member: this body is what writes it. Empty is today's behaviour, so nothing changes until
 * the owner adds a source. A list already there, whatever it holds, is kept, and a section that is
 * not an object is left for the schema to fill. Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function seedTrustedSources(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('permissions');
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return;
  if ('trustedSources' in section) return;
  store.set('permissions', { ...section, trustedSources: [] });
}

/**
 * Give the stored `permissions` section its "Outside text" stops (spec `fewer-asks` §7.1):
 * `outsideText` and `strangerTurns`, both `'ask'`, today's behaviour, so nothing changes until a
 * person picks another stop. `permissions` is a section every stored config already has, so
 * conf's defaults merge never adds the new members: this body is what writes them. A value
 * already there is kept, and a section that is not an object is left for the schema to fill.
 * Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function seedOutsideText(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('permissions');
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return;
  if ('outsideText' in section && 'strangerTurns' in section) return;
  store.set('permissions', {
    ...section,
    ...('outsideText' in section ? {} : { outsideText: 'ask' }),
    ...('strangerTurns' in section ? {} : { strangerTurns: 'ask' }),
  });
}

/**
 * Drop `mcp.apiKey` (DOR-5614): the shared MCP key from before sign-in. Nothing
 * reads it any more, and it is a secret, so it does not stay on disk. Other
 * `mcp` settings are kept. Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function dropLegacyMcpKey(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('mcp');
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return;
  if (!('apiKey' in section)) return;
  const { apiKey: _dropped, ...rest } = section as Record<string, unknown>;
  store.set('mcp', rest);
}

/**
 * Give the stored `agents` section its DorkBot switch, `'on'` (spec
 * `send-to-an-agent` §13): every install that already ran keeps the DorkBot it
 * has. `agents` is a section every stored config already has, so conf's
 * defaults merge never adds the new member: this body is what writes it. A
 * value already there is kept, so a data folder written with `off` before its
 * first boot stays off, and a section that is not an object is left for the
 * schema to fill. Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function seedDorkBotSwitch(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const section = store.get('agents');
  if (section === null || typeof section !== 'object' || Array.isArray(section)) return;
  if ('dorkBot' in section) return;
  store.set('agents', { ...section, dorkBot: 'on' });
}

/**
 * Drop the old seeded `false` from the three anonymous telemetry channels
 * (ADR 261122-133041), where nobody answered and an earlier version already ran.
 * That version stored `false` for each by default and never read it, so it
 * says nothing about what the person wants; no stored value is off too, so
 * nothing starts sending here. The notice is owed once more and says so.
 *
 * Kept: every value of an install that answered, and a `false` in a file
 * somebody prepared before the first start (`channelValuesAreOldDefaults`
 * tells them apart even when the file has no version and runs the whole
 * chain). Running it twice changes nothing.
 *
 * @param store - The config store conf hands each migration.
 */
export function dropSeededChannelValues(store: {
  get: (key: string) => unknown;
  set: (key: string, value: unknown) => void;
}): void {
  const telemetry = store.get('telemetry');
  if (telemetry === null || typeof telemetry !== 'object' || Array.isArray(telemetry)) return;
  if (!channelValuesAreOldDefaults(telemetry)) return;
  const off = channelsStoredOff(telemetry);
  if (off.length === 0) return;
  const kept: Record<string, unknown> = { ...telemetry };
  for (const channel of off) delete kept[channel];
  store.set('telemetry', kept);
}
