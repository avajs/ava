import type {Config, ConfigFactory} from '../types/config.js';

export type {Config, ConfigFactory} from '../types/config.js';

/**
Define the configuration for AVA, with type checking and autocompletion, for use as the default
export of `ava.config.js` or `ava.config.mjs`. Returns what you pass in: a configuration object, a
promise for one, or a factory function.
*/
export function defineConfig(config: Promise<Config>): Promise<Config>;
export function defineConfig(config: Config): Config;
export function defineConfig(factory: ConfigFactory): ConfigFactory;
