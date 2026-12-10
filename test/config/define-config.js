import test from '@ava/test';

import {defineConfig} from '../../entrypoints/config.js';
import {fixture, resolveFixtureDirectory} from '../helpers/exec.js';

test('returns the configuration object as-is', t => {
	const config = {verbose: true};
	t.is(defineConfig(config), config);
});

test('returns a promise for a configuration as-is', async t => {
	const promise = Promise.resolve({verbose: true});
	t.is(defineConfig(promise), promise);
	await promise;
});

test('returns a factory function as-is', t => {
	const factory = () => ({verbose: true});
	t.is(defineConfig(factory), factory);
});

test('applies a configuration object defined with defineConfig()', async t => {
	const options = {
		cwd: resolveFixtureDirectory('define-config'),
	};

	const result = await fixture([], options);

	t.snapshot(result.stats.passed, 'resolves test files from configuration');
});

test('applies the configuration returned by a factory defined with defineConfig()', async t => {
	const options = {
		cwd: resolveFixtureDirectory('define-config-factory'),
	};

	const result = await fixture([], options);

	t.snapshot(result.stats.passed, 'receives the project directory');
});
