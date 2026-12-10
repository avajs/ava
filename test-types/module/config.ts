import {expectError, expectType} from 'tsd';

import {defineConfig, type Config, type ConfigFactory} from '../../entrypoints/config.js';

const config: Config = {
	environmentVariables: {FOO: 'bar'},
	extensions: ['js', 'ts'],
	files: ['test/**/*'],
	require: ['./setup.js', ['--', 'argument']],
	timeout: '10s',
};

expectType<Config>(defineConfig(config));
expectType<Config>(defineConfig({verbose: true}));
expectType<Promise<Config>>(defineConfig(Promise.resolve({verbose: true})));

const factory: ConfigFactory = ({projectDir}) => {
	expectType<string>(projectDir);
	return {files: [projectDir]};
};

expectType<ConfigFactory>(defineConfig(factory));
expectType<ConfigFactory>(defineConfig(({projectDir}) => {
	expectType<string>(projectDir);
	return {verbose: true};
}));
expectType<ConfigFactory>(defineConfig(async ({projectDir}) => ({files: [projectDir]})));

// @ts-expect-error TS2353
expectError(defineConfig({verbosee: true}));

// @ts-expect-error TS2322
expectError(defineConfig({concurrency: '5'}));

// @ts-expect-error TS2769
expectError(defineConfig('test.js'));

// @ts-expect-error TS2339
expectError(defineConfig(({notProjectDir}) => ({files: [notProjectDir]})));
