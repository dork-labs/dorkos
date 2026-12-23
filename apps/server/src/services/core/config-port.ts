/**
 * The config port (spec computer-side-starts-alone §5.4, P4): how computer-side
 * code reads settings and writes the two sections it owns.
 *
 * A live port, not a snapshot: a computer file reads a setting when it uses it,
 * through {@link configReader}, and writes only `runtimes` and `providers` (the
 * runtimes' own settings and credential references), through
 * {@link configWriter}. Consent decisions are not config writes from the
 * computer; they leave as the answer to an ask (§5.7).
 *
 * Unwired, both getters answer the `configManager` singleton, read at each call,
 * so a Mac (and every test that runs `initConfigManager`) behaves exactly as it
 * did when computer files imported `config-manager` directly: the same object,
 * read at the same moment, `undefined` before `initConfigManager` runs. The
 * computer entry (C23) puts its own reader and writer in with
 * {@link setConfigPort}; when the space side owns the owner-trusted sections,
 * only the backing changes.
 *
 * @module services/core/config-port
 */
import type { UserConfig } from '@dorkos/shared/config-schema';
import { configManager, type ConfigChangeListener } from './config-manager.js';

/** The only config sections computer-side code may write. */
export type WritableConfigSection = 'runtimes' | 'providers';

/** How computer-side code reads settings: at use, never a snapshot. */
export interface ConfigReader {
  /** Read one top-level section, typed like `ConfigManager.get`. */
  get<K extends keyof UserConfig>(key: K): UserConfig[K];
  /** Read the whole settings object, typed like `ConfigManager.getAll`. */
  getAll(): UserConfig;
  /**
   * Hear every settings write after it lands, as `ConfigManager.onChange`.
   *
   * @returns A function that stops listening.
   */
  onChange(listener: ConfigChangeListener): () => void;
}

/** How computer-side code writes settings: `runtimes` and `providers` only. */
export interface ConfigSectionWriter {
  /** Replace one writable section, with the value type `ConfigManager.set` takes for it. */
  set<K extends WritableConfigSection>(key: K, value: UserConfig[K]): void;
}

/** A section read beside the narrow writer, for the sites that read, then write. */
export type ConfigReadWriter = Pick<ConfigReader, 'get'> & ConfigSectionWriter;

/** What {@link setConfigPort} puts in. */
export interface ConfigPort {
  /** The settings reader computer code reads through. */
  reader: ConfigReader;
  /** The narrow writer computer code writes `runtimes` and `providers` through. */
  writer: ConfigSectionWriter;
}

let port: ConfigPort | null = null;

const WRITABLE: ReadonlySet<string> = new Set<WritableConfigSection>(['runtimes', 'providers']);

/** The type keeps other sections out at compile time; this keeps a cast out at run time. */
function assertWritable(key: string): void {
  if (!WRITABLE.has(key)) {
    throw new Error(`Computer-side code may write only runtimes and providers, not ${key}.`);
  }
}

/** The singleton behind the narrow writer, refusing every other section. */
const singletonWriter: ConfigSectionWriter = {
  set: (key, value) => {
    assertWritable(key);
    configManager.set(key, value);
  },
};

/**
 * Put the computer's config reader and writer in, replacing the default.
 *
 * @param next - The reader and writer, or `null` to go back to the singleton.
 */
export function setConfigPort(next: ConfigPort | null): void {
  port = next;
}

/**
 * The settings reader. Unwired, the `configManager` singleton itself, read at
 * this call (so `undefined` before `initConfigManager`, as a direct import was).
 *
 * @returns The reader to read through.
 */
export function configReader(): ConfigReader {
  return port?.reader ?? configManager;
}

/**
 * The narrow settings writer. Unwired, it writes the `configManager` singleton,
 * read at each write, and refuses any section but `runtimes` and `providers`.
 *
 * @returns The writer to write `runtimes` and `providers` through.
 */
export function configWriter(): ConfigSectionWriter {
  return port?.writer ?? singletonWriter;
}

/**
 * One object that reads a section through {@link configReader} and writes
 * through {@link configWriter}, each resolved at call, for a site that takes
 * a single read-write handle.
 *
 * @returns The combined handle.
 */
export function configReadWriter(): ConfigReadWriter {
  return {
    get: (key) => configReader().get(key),
    set: (key, value) => {
      assertWritable(key);
      configWriter().set(key, value);
    },
  };
}
