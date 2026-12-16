/**
 * The owner's own telemetry destinations (DOR-5000): `telemetry.destinations`
 * in config, with every secret in the encrypted credential store.
 *
 * - **Secrets go in the store, by a name the server mints**
 *   (`telemetry-destination:<id>:key`, `…:header-<n>`). Config holds only
 *   the `file:` reference. Removing a destination, or replacing a secret,
 *   deletes the old entry.
 * - **No answer carries a secret.** A view says whether a key is in the
 *   store now and which header names are set; never a value.
 * - **Addresses are checked** on every add and change, and again when a
 *   destination is resolved for a send (`destination-address.ts`), so a
 *   config edited by hand meets the same rules.
 * - **Secrets are read at send time.** A destination whose reference is not
 *   its own, whose secret is missing, or whose store read fails is left out
 *   of that send; the others, and dorkos.ai, still go.
 * - **A failed write leaves no stray secret.** When config cannot be written,
 *   the secrets just saved for it are deleted again, or put back as they were.
 *
 * Config and the credential store are handed in by the composition root, so
 * this module reaches no other domain.
 *
 * @module services/telemetry/sink/destination-store
 */
import { randomBytes } from 'node:crypto';
import {
  isOwnTelemetryDestinationRef,
  telemetryDestinationSecretName,
  TELEMETRY_DESTINATIONS_MAX,
  type StoredTelemetryDestination,
  type TelemetryDestinationAddInput,
  type TelemetryDestinationsConfig,
  type TelemetryDestinationUpdateInput,
  type TelemetryDestinationView,
} from '@dorkos/shared/telemetry-destinations';

import type { CredentialStore } from '../../core/credential-provider.js';
import { checkDestinationAddress } from './destination-address.js';
import type { ConfiguredDestinations, TelemetryDestination } from './destinations.js';

/** Why the store refused a change. */
export type DestinationStoreErrorCode =
  'not_found' | 'full' | 'bad_address' | 'wrong_format' | 'env_locked';

/** A refusal the doors turn into a fixed sentence. */
export class DestinationStoreError extends Error {
  constructor(readonly code: DestinationStoreErrorCode) {
    super(code);
    this.name = 'DestinationStoreError';
  }
}

/** What the store reads and writes through. */
export interface DestinationStoreDeps {
  /** `telemetry.destinations` as stored now. */
  readonly read: () => TelemetryDestinationsConfig;
  /** Write `telemetry.destinations`, and nothing else. */
  readonly write: (next: TelemetryDestinationsConfig) => void;
  /** The encrypted store the secrets go in. */
  readonly secrets: CredentialStore;
  /** Whether this server is a hub, which refuses private and loopback addresses. */
  readonly hub: () => boolean;
  /** Mints a destination id; random by default. */
  readonly mintId?: () => string;
  /** Told once per destination that its plain http address crosses the network unencrypted. */
  readonly warn?: (message: string) => void;
}

/** The address of a stored destination, whichever its format. */
export function addressOf(stored: StoredTelemetryDestination): string {
  switch (stored.format) {
    case 'dorkos':
      return stored.url;
    case 'posthog':
      return stored.host;
    case 'otlp':
      return stored.endpoint;
  }
}

/** Whether a format takes a path after its host: a PostHog address is an origin only. */
function pathAllowed(format: StoredTelemetryDestination['format']): boolean {
  return format !== 'posthog';
}

/** The change an update asks for, as the stored format's own address field. */
function addressAsked(
  format: StoredTelemetryDestination['format'],
  input: TelemetryDestinationUpdateInput
): string | undefined {
  const given = { dorkos: input.url, posthog: input.host, otlp: input.endpoint };
  for (const [field, value] of Object.entries(given)) {
    if (value !== undefined && field !== format) throw new DestinationStoreError('wrong_format');
  }
  return given[format];
}

/** The store of an owner's destinations. */
export class TelemetryDestinationStore {
  private readonly warned = new Set<string>();

  constructor(private readonly deps: DestinationStoreDeps) {}

  /** Every destination, as its owner sees it. */
  views(): Promise<TelemetryDestinationView[]> {
    return Promise.all(this.deps.read().list.map((stored) => this.viewOf(stored)));
  }

  /** Whether dorkos.ai stays the built-in destination (when no env sink is set). */
  alsoSendToDorkos(): boolean {
    return this.deps.read().alsoSendToDorkos;
  }

  /** One stored destination, or `undefined`. */
  get(id: string): StoredTelemetryDestination | undefined {
    return this.deps.read().list.find((stored) => stored.id === id);
  }

  /**
   * What a destination is now, for a hold to bind: everything a change is
   * compared against, secrets by reference only.
   *
   * @param id - The destination.
   */
  fingerprint(id: string): string {
    return JSON.stringify(this.get(id) ?? null);
  }

  /**
   * Whether a change would send more, or to somewhere new: a new address, a
   * new secret, or turning a destination back on. Renaming, and turning one
   * off, send less.
   *
   * @param input - The change asked for.
   */
  widens(input: TelemetryDestinationUpdateInput): boolean {
    const stored = this.get(input.id);
    if (!stored) return false;
    const address = input.url ?? input.host ?? input.endpoint;
    return (
      (address !== undefined && address !== addressOf(stored)) ||
      input.projectKey !== undefined ||
      input.headers !== undefined ||
      (input.enabled === true && !stored.enabled)
    );
  }

  /**
   * Refuse what a password could not fix, before anything is held: a full
   * list, an address the rules refuse, a field of another format.
   *
   * @param input - An add or a change.
   */
  refuse(input: TelemetryDestinationAddInput | TelemetryDestinationUpdateInput): void {
    if ('format' in input) {
      if (this.deps.read().list.length >= TELEMETRY_DESTINATIONS_MAX) {
        throw new DestinationStoreError('full');
      }
      this.checkedAddress(input.format, addressOfInput(input));
      return;
    }
    const stored = this.get(input.id);
    if (!stored) throw new DestinationStoreError('not_found');
    const address = addressAsked(stored.format, input);
    if (address !== undefined) this.checkedAddress(stored.format, address);
    if (input.projectKey !== undefined && stored.format !== 'posthog') {
      throw new DestinationStoreError('wrong_format');
    }
    if (input.headers !== undefined && stored.format !== 'otlp') {
      throw new DestinationStoreError('wrong_format');
    }
  }

  /**
   * Add a destination: its secrets go in the store first, then config names them.
   *
   * @param input - The add, as parsed.
   */
  async add(input: TelemetryDestinationAddInput): Promise<TelemetryDestinationView> {
    this.refuse(input);
    const id = (this.deps.mintId ?? mintId)();
    const address = this.checkedAddress(input.format, addressOfInput(input));
    const common = {
      id,
      ...(input.name ? { name: input.name } : {}),
      enabled: input.enabled ?? true,
    };
    let stored: StoredTelemetryDestination;
    try {
      stored = await this.built(input, id, address, common);
    } catch (err) {
      // Secrets put before a failure are deleted: nothing names them.
      await this.deleteSecretsOf(input, id).catch(() => undefined);
      throw err;
    }
    const current = this.deps.read();
    await this.writeOrUndo({ ...current, list: [...current.list, stored] }, () =>
      this.deleteSecrets(stored)
    );
    return this.viewOf(stored);
  }

  /** A new destination as stored, its secrets put in the store. */
  private async built(
    input: TelemetryDestinationAddInput,
    id: string,
    address: string,
    common: { id: string; name?: string; enabled: boolean }
  ): Promise<StoredTelemetryDestination> {
    let stored: StoredTelemetryDestination;
    switch (input.format) {
      case 'dorkos':
        stored = { ...common, format: 'dorkos', url: address };
        break;
      case 'posthog':
        if (input.projectKey === undefined) throw new DestinationStoreError('wrong_format');
        stored = {
          ...common,
          format: 'posthog',
          host: address,
          projectKeyRef: await this.deps.secrets.put(
            telemetryDestinationSecretName(id, 'key'),
            input.projectKey
          ),
        };
        break;
      case 'otlp':
        stored = {
          ...common,
          format: 'otlp',
          endpoint: address,
          headers: await this.putHeaders(id, input.headers ?? []),
        };
        break;
    }
    return stored;
  }

  /** Delete every slot an add could have written. */
  private async deleteSecretsOf(input: TelemetryDestinationAddInput, id: string): Promise<void> {
    if (input.format === 'posthog') {
      await this.deps.secrets.delete(telemetryDestinationSecretName(id, 'key'));
    }
    if (input.format === 'otlp') await this.deleteHeaders(id, input.headers?.length ?? 0);
  }

  /**
   * Change a destination. A replaced secret's old entry is deleted.
   *
   * @param input - The change, as parsed.
   */
  async update(input: TelemetryDestinationUpdateInput): Promise<TelemetryDestinationView> {
    this.refuse(input);
    const stored = this.get(input.id)!;
    const undoSecrets = await this.snapshotSecrets(stored, input);
    const asked = addressAsked(stored.format, input);
    const address = asked === undefined ? undefined : this.checkedAddress(stored.format, asked);
    let next: StoredTelemetryDestination = {
      ...stored,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    };
    if (next.format === 'dorkos' && address) next = { ...next, url: address };
    if (next.format === 'posthog' && address) next = { ...next, host: address };
    if (next.format === 'otlp' && address) next = { ...next, endpoint: address };
    try {
      if (next.format === 'posthog' && input.projectKey !== undefined) {
        next = {
          ...next,
          projectKeyRef: await this.deps.secrets.put(
            telemetryDestinationSecretName(stored.id, 'key'),
            input.projectKey
          ),
        };
      }
      if (next.format === 'otlp' && input.headers !== undefined) {
        await this.deleteHeaders(next.id, next.headers.length);
        next = { ...next, headers: await this.putHeaders(next.id, input.headers) };
      }
    } catch (err) {
      // A swap that stops half way puts the old secrets back: config still names them.
      await undoSecrets().catch(() => undefined);
      throw err;
    }
    const current = this.deps.read();
    await this.writeOrUndo(
      { ...current, list: current.list.map((item) => (item.id === next.id ? next : item)) },
      undoSecrets
    );
    return this.viewOf(next);
  }

  /**
   * Remove a destination and every secret it holds.
   *
   * @param id - The destination.
   */
  async remove(id: string): Promise<StoredTelemetryDestination> {
    const stored = this.get(id);
    if (!stored) throw new DestinationStoreError('not_found');
    const current = this.deps.read();
    this.deps.write({ ...current, list: current.list.filter((item) => item.id !== id) });
    await this.deleteSecrets(stored);
    return stored;
  }

  /**
   * Whether dorkos.ai stays the built-in destination.
   *
   * @param alsoSendToDorkos - The owner's choice.
   */
  setAlsoSendToDorkos(alsoSendToDorkos: boolean): void {
    this.deps.write({ ...this.deps.read(), alsoSendToDorkos });
  }

  /**
   * One destination, ready to send to: its address checked again and its
   * secrets read from the store. `undefined` when it cannot be sent to now.
   *
   * @param stored - The stored destination.
   */
  async resolve(stored: StoredTelemetryDestination): Promise<TelemetryDestination | undefined> {
    const verdict = checkDestinationAddress(addressOf(stored), {
      pathAllowed: pathAllowed(stored.format),
      hub: this.deps.hub(),
    });
    if (!verdict.ok) return undefined;
    if (verdict.unencrypted && !this.warned.has(stored.id)) {
      this.warned.add(stored.id);
      this.deps.warn?.(
        `The telemetry destination ${stored.id} is a plain http address on another machine. Its data crosses the network unencrypted.`
      );
    }
    switch (stored.format) {
      case 'dorkos':
        return { id: stored.id, format: 'dorkos', baseUrl: verdict.address };
      case 'posthog': {
        const key = await this.secretOf(stored.id, stored.projectKeyRef);
        return key === undefined
          ? undefined
          : { id: stored.id, format: 'posthog', host: verdict.address, key };
      }
      case 'otlp': {
        const headers: Record<string, string> = {};
        for (const header of stored.headers) {
          const value = await this.secretOf(stored.id, header.valueRef);
          if (value === undefined) return undefined;
          headers[header.name] = value;
        }
        return { id: stored.id, format: 'otlp', endpoint: verdict.address, headers };
      }
    }
  }

  /**
   * The owner's destinations for one send: every enabled one that resolves.
   * One that throws is left out, so it never stops the others or dorkos.ai.
   */
  async configured(): Promise<ConfiguredDestinations> {
    const { alsoSendToDorkos, list } = this.deps.read();
    const resolved = await Promise.all(
      list
        .filter((stored) => stored.enabled)
        .map((stored) => this.resolve(stored).catch(() => undefined))
    );
    return {
      alsoSendToDorkos,
      list: resolved.filter((d): d is TelemetryDestination => d !== undefined),
    };
  }

  /**
   * A secret by its stored reference, only when the reference is the
   * destination's own. A store that cannot be read counts as no secret.
   */
  private async secretOf(id: string, ref: string): Promise<string | undefined> {
    if (!isOwnTelemetryDestinationRef(id, ref)) return undefined;
    try {
      return (await this.deps.secrets.get(ref.slice('file:'.length))) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** Write config; when that fails, run `undo` (best effort) and rethrow. */
  private async writeOrUndo(
    next: TelemetryDestinationsConfig,
    undo: () => Promise<void>
  ): Promise<void> {
    try {
      this.deps.write(next);
    } catch (err) {
      await undo().catch(() => undefined);
      throw err;
    }
  }

  /** Delete every secret a destination holds. */
  private async deleteSecrets(stored: StoredTelemetryDestination): Promise<void> {
    if (stored.format === 'posthog') {
      await this.deps.secrets.delete(telemetryDestinationSecretName(stored.id, 'key'));
    }
    if (stored.format === 'otlp') await this.deleteHeaders(stored.id, stored.headers.length);
  }

  /**
   * The secrets a change replaces, read before anything is touched, and the
   * undo that puts them back: it deletes every slot the change could have
   * written, then restores what was there. A snapshot read that fails refuses
   * the change, so the undo never deletes a secret it could not put back.
   */
  private async snapshotSecrets(
    stored: StoredTelemetryDestination,
    input: TelemetryDestinationUpdateInput
  ): Promise<() => Promise<void>> {
    let refs: string[] = [];
    let slots: string[] = [];
    if (stored.format === 'posthog' && input.projectKey !== undefined) {
      refs = [stored.projectKeyRef];
      slots = [telemetryDestinationSecretName(stored.id, 'key')];
    }
    if (stored.format === 'otlp' && input.headers !== undefined) {
      refs = stored.headers.map((header) => header.valueRef);
      const count = Math.max(stored.headers.length, input.headers.length);
      slots = Array.from({ length: count }, (_, index) =>
        telemetryDestinationSecretName(stored.id, `header-${index}`)
      );
    }
    const saved: [string, string][] = [];
    for (const ref of refs) {
      if (!isOwnTelemetryDestinationRef(stored.id, ref)) continue;
      const name = ref.slice('file:'.length);
      // Not caught: a store that cannot be read refuses the change before it starts.
      const value = await this.deps.secrets.get(name);
      if (value !== null) saved.push([name, value]);
    }
    return async () => {
      for (const name of slots) await this.deps.secrets.delete(name);
      for (const [name, value] of saved) await this.deps.secrets.put(name, value);
    };
  }

  /** Check an address for a format, or refuse it. */
  private checkedAddress(format: StoredTelemetryDestination['format'], raw: string): string {
    const verdict = checkDestinationAddress(raw, {
      pathAllowed: pathAllowed(format),
      hub: this.deps.hub(),
    });
    if (!verdict.ok) throw new DestinationStoreError('bad_address');
    return verdict.address;
  }

  /** Put each header value in the store, in order. */
  private async putHeaders(
    id: string,
    headers: readonly { name: string; value: string }[]
  ): Promise<{ name: string; valueRef: string }[]> {
    const stored: { name: string; valueRef: string }[] = [];
    for (const [index, header] of headers.entries()) {
      stored.push({
        name: header.name,
        valueRef: await this.deps.secrets.put(
          telemetryDestinationSecretName(id, `header-${index}`),
          header.value
        ),
      });
    }
    return stored;
  }

  /** Delete the first `count` header secrets of a destination. */
  private async deleteHeaders(id: string, count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      await this.deps.secrets.delete(telemetryDestinationSecretName(id, `header-${index}`));
    }
  }

  /** A stored destination as its owner sees it: `keySet` reads the store now. */
  private async viewOf(stored: StoredTelemetryDestination): Promise<TelemetryDestinationView> {
    const address = addressOf(stored);
    const verdict = checkDestinationAddress(address, {
      pathAllowed: pathAllowed(stored.format),
      hub: this.deps.hub(),
    });
    return {
      id: stored.id,
      name: stored.name ?? null,
      enabled: stored.enabled,
      format: stored.format,
      address,
      ...(stored.format === 'posthog'
        ? { keySet: (await this.secretOf(stored.id, stored.projectKeyRef)) !== undefined }
        : {}),
      ...(stored.format === 'otlp' ? { headerNames: stored.headers.map((h) => h.name) } : {}),
      unencrypted: verdict.ok && verdict.unencrypted,
    };
  }
}

/** The address an add carries in its format's own field; the schema requires it. */
export function addressOfInput(input: TelemetryDestinationAddInput): string {
  const address = { dorkos: input.url, posthog: input.host, otlp: input.endpoint }[input.format];
  if (address === undefined) throw new DestinationStoreError('wrong_format');
  return address;
}

/** A fresh destination id: `td_` and 16 random hex characters. */
function mintId(): string {
  return `td_${randomBytes(8).toString('hex')}`;
}
