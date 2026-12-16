import get from 'lodash/get.js';
import set from 'lodash/set.js';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { infer as ZodInfer, ZodTypeAny } from 'zod';
import { readConfigFile, writeConfigFile } from './format.js';
import { interpolateEnvVars } from './interpolate.js';
import { ensureConfigExists, resolveConfigPath } from './path-utils.js';
import type { ConfigManager, LoadConfigOptions } from './types.js';
import { formatZodErrors, validateAndMigrate } from './validate.js';

export class ConfigManagerImpl implements ConfigManager {
  _data: Record<string, unknown>;
  configPath: string;
  private readonly _options: LoadConfigOptions;
  private readonly _runtimeValueKeys: Set<string>;

  constructor(
    data: Record<string, unknown>,
    configPath: string,
    options: LoadConfigOptions
  ) {
    this._data = data;
    this.configPath = configPath;
    this._options = options;
    this._runtimeValueKeys = new Set(Object.keys(options.runtimeValues ?? {}));
  }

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
  get<TDefaultType>(key: string, defaultValue?: TDefaultType) {
    const envValue = process.env[key];
    if (envValue !== undefined) return envValue;

    const dataValue = get(this._data, key);
    if (dataValue !== undefined) return String(dataValue);

    return defaultValue;
  }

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
  getNumber(key: string, defaultValue?: number): number | undefined {
    const raw = this.get(key);
    if (raw === undefined) return defaultValue;
    const parsed = Number(raw);
    return isNaN(parsed) ? defaultValue : parsed;
  }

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
  getBoolean(key: string, defaultValue?: boolean): boolean | undefined {
    const raw = this.get(key);
    if (raw === undefined) return defaultValue;
    return raw === 'true';
  }

  has(key: string): boolean {
    const value = this.get(key);
    return value !== undefined && value !== '';
  }

  getConfigDir(subPath?: string): string {
    const base = dirname(this.configPath);

    if (!subPath) {
      if (!existsSync(base)) {
        mkdirSync(base, { recursive: true });
      }
      return base;
    }

    if (isAbsolute(subPath)) {
      throw new Error(
        `[config-manager] getConfigDir: subPath must be relative, got "${subPath}".`
      );
    }

    const target = resolve(join(base, subPath));

    // Ensure the resolved target stays within the config directory
    if (target !== base && !target.startsWith(base + sep)) {
      throw new Error(
        `[config-manager] getConfigDir: subPath "${subPath}" escapes the config directory.`
      );
    }

    if (!existsSync(target)) {
      mkdirSync(target, { recursive: true });
    }

    return target;
  }

  getSection<T extends ZodTypeAny>(key: string, schema: T): ZodInfer<T> {
    const section = get(this._data, key);
    if (section === undefined) {
      throw new Error(`[config-manager] getSection: key "${key}" not found in config.`);
    }

    const result = schema.safeParse(section);
    if (!result.success) {
      const formatted = formatZodErrors(result.error.issues);
      console.error(formatted);
      throw new Error(`[config-manager] getSection: validation failed for key "${key}".\n${formatted}`);
    }

    return result.data as ZodInfer<T>;
  }

  set(key: string, value: unknown): void {
    set(this._data, key, value);
  }

  save(): void {
    const persistedData = Object.fromEntries(
      Object.entries(this._data).filter(([key]) => !this._runtimeValueKeys.has(key))
    );
    writeConfigFile(this.configPath, persistedData);
  }

  reload(): void {
    const configPath = resolveConfigPath(this._options);
    ensureConfigExists(configPath, this._options.schema);

    const raw = readConfigFile(configPath);
    // Validate raw data so any write-back preserves ${VAR} tokens, not resolved secret values.
    const validated = validateAndMigrate(
      raw,
      this._options.schema,
      configPath,
      this._options.writeBack ?? true,
      this._options.onCorruptConfig ?? 'recover'
    );
    const runtimeConfig = interpolateEnvVars(validated) as Record<string, unknown>;

    if (this._options.runtimeValues) {
      for (const [key, value] of Object.entries(this._options.runtimeValues)) {
        runtimeConfig[key] = value;
      }
    }

    this._data = runtimeConfig;
    this.configPath = configPath;
  }
}
