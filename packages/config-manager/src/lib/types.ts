import type { infer as ZodInfer, ZodTypeAny } from 'zod';

export interface LoadConfigOptions {
  /** Application name; used as default config directory name. */
  appName: string;

  /** Root Zod schema for the entire config file. */
  schema: ZodTypeAny;

  /**
   * Override the config directory path.
   * Falls back to CONFIG_DIR env var, then ~/config/<appName>.
   */
  configDir?: string;

  /**
   * Additional key/value pairs injected into _data after validation.
   * Useful for build-time constants (appVersion, etc.).
   * These are NOT written to the config file.
   */
  runtimeValues?: Record<string, unknown>;

  /**
   * Whether validateAndMigrate is allowed to write the normalized config back to disk.
   * Pass false to prevent any startup write-back (e.g. Docker bind-mount scenarios).
   * Defaults to true for backwards compatibility.
   */
  writeBack?: boolean;

  /**
   * Controls recovery behaviour when config validation fails and writeBack is true.
   *
   * - 'recover'           Merge defaults over the bad data and write the result (default).
   * - 'backup-and-reset'  Copy the corrupt file to <configPath>.corrupt, then write fresh
   *                       defaults. Lets the end-user inspect or restore the backup.
   */
  onCorruptConfig?: 'recover' | 'backup-and-reset';
}

export interface ConfigManager {
  /** Raw in-memory snapshot. Avoid direct use; prefer typed methods. */
  readonly _data: Record<string, unknown>;

  /** Absolute path to the loaded config file. */
  readonly configPath: string;

  /**
   * Retrieves a config value as a string.
   *
   * Lookup order (first defined value wins):
   * 1. `process.env[key]`: the key is used verbatim as the env var name
   *    (e.g. `'PORT'`). Dot-path keys like `'server.port'` are not translated.
   * 2. The loaded config data, resolved as a lodash dot-path
   *    (e.g. `'server.port'`, `'hosts[0].name'`).
   *
   * Non-string config values are coerced with `String()`, so numbers and
   * booleans come back as `'8080'` / `'true'`, arrays as comma-joined strings,
   * and objects as `'[object Object]'`. Use {@link getSection} for objects.
   *
   * An env var set to the empty string counts as defined and is returned as `''`.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @returns The resolved value, or `undefined` if the key is not found in either source.
   *
   * @example
   * const host = config.get('server.host'); // string | undefined
   */
  get(key: string): string | undefined;
  /**
   * Retrieves a config value as a string, falling back to `defaultValue` when
   * the key is not found.
   *
   * Lookup order (first defined value wins):
   * 1. `process.env[key]`: the key is used verbatim as the env var name
   *    (e.g. `'PORT'`). Dot-path keys like `'server.port'` are not translated.
   * 2. The loaded config data, resolved as a lodash dot-path
   *    (e.g. `'server.port'`, `'hosts[0].name'`).
   * 3. `defaultValue`.
   *
   * Non-string config values are coerced with `String()`, so numbers and
   * booleans come back as `'8080'` / `'true'`, arrays as comma-joined strings,
   * and objects as `'[object Object]'`. Use {@link getSection} for objects.
   *
   * `defaultValue` is used only when the key is missing. An env var set to the
   * empty string counts as defined and is returned as `''`.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @param defaultValue - Returned when the key is not found in either source.
   * @returns The resolved value, or `defaultValue`.
   *
   * @example
   * const host = config.get('server.host', 'localhost'); // string
   */
  get(key: string, defaultValue: string): string;
  /**
   * Retrieves a config value as a string when the fallback itself may be
   * `undefined` (e.g. a value typed `string | undefined`).
   *
   * Behaves exactly like the other `get` overloads. Because the fallback may be
   * missing, the result stays `string | undefined`. Pass a value typed `string`
   * to get a `string` back.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @param defaultValue - Returned when the key is not found in either source; may be `undefined`.
   * @returns The resolved value, `defaultValue`, or `undefined`.
   */
  get(key: string, defaultValue?: string): string | undefined;

  /**
   * Retrieves a config value and parses it with `Number()`.
   *
   * Resolves the raw value with the same lookup order as {@link get}
   * (env var first, then config data).
   *
   * Parsing follows `Number()` semantics, so watch for these cases:
   * - `''` and whitespace-only strings parse to `0`, not `undefined`.
   * - Hex, binary, octal, and exponent forms are accepted (`'0x1F'` → `31`, `'1e3'` → `1000`).
   * - `'Infinity'` parses to `Infinity`.
   * - Trailing units are rejected (`'10px'` → `undefined`).
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @returns The parsed number, or `undefined` if the key is missing or the
   *   value is not numeric (`NaN`).
   *
   * @example
   * const timeout = config.getNumber('http.timeoutMs'); // number | undefined
   */
  getNumber(key: string): number | undefined;
  /**
   * Retrieves a config value and parses it with `Number()`, falling back to
   * `defaultValue` when the key is missing or the value is not numeric.
   *
   * Resolves the raw value with the same lookup order as {@link get}
   * (env var first, then config data).
   *
   * Parsing follows `Number()` semantics, so watch for these cases:
   * - `''` and whitespace-only strings parse to `0` and do not fall back to `defaultValue`.
   * - Hex, binary, octal, and exponent forms are accepted (`'0x1F'` → `31`, `'1e3'` → `1000`).
   * - `'Infinity'` parses to `Infinity`.
   * - Trailing units fall back to `defaultValue` (`'10px'` → `defaultValue`).
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @param defaultValue - Returned when the key is missing or the value parses to `NaN`.
   * @returns The parsed number, or `defaultValue`.
   *
   * @example
   * const port = config.getNumber('PORT', 3000); // number
   */
  getNumber(key: string, defaultValue: number): number;
  /**
   * Retrieves a config value parsed with `Number()` when the fallback itself
   * may be `undefined` (e.g. a value typed `number | undefined`).
   *
   * Behaves exactly like the other `getNumber` overloads. Because the fallback
   * may be missing, the result stays `number | undefined`. Pass a value typed
   * `number` to get a `number` back.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @param defaultValue - Returned when the key is missing or the value parses to `NaN`; may be `undefined`.
   * @returns The parsed number, `defaultValue`, or `undefined`.
   */
  getNumber(key: string, defaultValue?: number): number | undefined;

  /**
   * Retrieves a config value as a boolean.
   *
   * Resolves the raw value with the same lookup order as {@link get}
   * (env var first, then config data). A JSON `true` in the config file
   * becomes `'true'` and so resolves to `true`.
   *
   * The match is strict: only the exact, case-sensitive string `'true'` returns
   * `true`. Every other present value returns `false`, including `'TRUE'`,
   * `'True'`, `'1'`, `'yes'`, `'on'`, and `''`.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @returns `true` if the value is exactly `'true'`, `false` for any other
   *   present value, or `undefined` if the key is missing.
   *
   * @example
   * const verbose = config.getBoolean('logging.verbose'); // boolean | undefined
   */
  getBoolean(key: string): boolean | undefined;
  /**
   * Retrieves a config value as a boolean, falling back to `defaultValue` when
   * the key is missing.
   *
   * Resolves the raw value with the same lookup order as {@link get}
   * (env var first, then config data). A JSON `true` in the config file
   * becomes `'true'` and so resolves to `true`.
   *
   * The match is strict: only the exact, case-sensitive string `'true'` returns
   * `true`. Every other present value returns `false`, including `'TRUE'`,
   * `'True'`, `'1'`, `'yes'`, `'on'`, and `''`. `defaultValue` is used only when
   * the key is missing, never for unrecognized values. For example,
   * `getBoolean('FLAG', true)` with `FLAG=TRUE` returns `false`.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @param defaultValue - Returned only when the key is not found in either source.
   * @returns `true` if the value is exactly `'true'`, `false` for any other
   *   present value, or `defaultValue` if the key is missing.
   *
   * @example
   * const cacheEnabled = config.getBoolean('cache.enabled', true); // boolean
   */
  getBoolean(key: string, defaultValue: boolean): boolean;
  /**
   * Retrieves a config value as a boolean when the fallback itself may be
   * `undefined` (e.g. a value typed `boolean | undefined`).
   *
   * Behaves exactly like the other `getBoolean` overloads, including the strict
   * `'true'` match. Because the fallback may be missing, the result stays
   * `boolean | undefined`. Pass a value typed `boolean` to get a `boolean` back.
   *
   * @param key - Env var name or lodash dot-path into the config data.
   * @param defaultValue - Returned only when the key is not found in either source; may be `undefined`.
   * @returns `true` if the value is exactly `'true'`, `false` for any other
   *   present value, otherwise `defaultValue` (possibly `undefined`).
   */
  getBoolean(key: string, defaultValue?: boolean): boolean | undefined;

  /** Returns true if get(key) is non-empty. */
  has(key: string): boolean;

  /**
   * Resolves a sub-path relative to the config file's directory.
   * Creates the directory if it does not exist.
   */
  getConfigDir(subPath?: string): string;

  /**
   * Reads a config section by dot-path key and validates it against a Zod schema.
   * Throws if the key is missing or validation fails.
   */
  getSection<T extends ZodTypeAny>(key: string, schema: T): ZodInfer<T>;

  /**
   * Set a value by lodash dot-path key in the in-memory data map.
   * Does NOT persist to disk — call save() to persist.
   */
  set(key: string, value: unknown): void;

  /** Persist the current in-memory data map to the config file on disk. */
  save(): void;

  /**
   * Re-run the full startup pipeline (read → interpolate → validate → inject runtimeValues).
   * Updates _data and configPath in-place.
   */
  reload(): void;
}
