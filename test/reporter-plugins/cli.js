import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';

import test from '@ava/test';
import {temporaryDirectoryTask} from 'tempy';

import {fixture, resolveFixtureDirectory, spawnFixture} from '../helpers/exec.js';

const cwd = resolveFixtureDirectory();
const monitor = pathToFileURL(path.join(cwd, 'monitor.js')).href;
const subprocessTimeout = 60_000;

const run = (args, scenario, options = {}) => fixture(args, {
	cwd,
	env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: scenario},
	nodeOptions: ['--import', monitor],
	reject: false,
	...options,
});

test('a stdout claimant crash aborts the CLI run', async t => {
	const {exitCode, stderr} = await run(['--tap', '--timeout=1s', 'pending.js'], 'crash');
	t.is(exitCode, 1);
	t.regex(stderr, /Plugin tap: observation failed/);
	t.false(stderr.includes('flush timed out'));
});

test('delivers startup and live notices to the stdout reporter without failing successful tests', async t => {
	const {exitCode, stdout, stderr} = await run(['--tap', 'basic.js'], 'notices');
	t.is(exitCode, 0);
	t.true(stdout.includes('Startup notice'));
	t.true(stdout.includes('Waiting for service'));
	t.true(stdout.includes('Service ready'));
	t.true(stdout.includes('File notice'));
	t.is((stdout.match(/Waiting for service/g) ?? []).length, 1);
	t.is((stdout.match(/Service ready/g) ?? []).length, 1);
	t.false(stderr.includes('Startup notice'));
	t.false(stderr.includes('File notice'));
});

test('invalid live notices abort through the plugin failure path', async t => {
	const {exitCode, stderr} = await run(['--tap', 'pending.js'], 'invalid-notice');
	t.is(exitCode, 1);
	t.regex(stderr, /Plugin tap: Invalid notice/);
});

test('a plugin crash after fail-fast stops pending workers', async t => {
	t.timeout(90_000);
	const {exitCode, stderr, timedOut} = await run(
		['--tap', '--timeout=2m', '--fail-fast', '--concurrency=2', 'failure.js', 'pending.js'],
		'fail-fast-crash',
		{timeout: subprocessTimeout},
	);
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /observation failed after test failure/);
});

test.runIf(process.platform !== 'win32')('SIGINT shortens a flush after fail-fast', async t => {
	t.timeout(90_000);
	const child = spawnFixture(['--tap', '--timeout=2m', '--fail-fast', 'failure.js'], {
		cwd,
		env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: 'flush-hang'},
		nodeOptions: ['--import', monitor],
		reject: false,
		timeout: subprocessTimeout,
	});
	t.teardown(() => {
		if (child.exitCode === null) {
			child.kill();
		}
	});
	let output = '';
	for await (const chunk of child.stdout.iterator({destroyOnReturn: false})) {
		output += chunk;
		if (output.includes('"type":"run-end"')) {
			break;
		}
	}

	t.true(output.includes('"type":"run-end"'));
	child.kill('SIGINT');
	const {exitCode, stderr, timedOut} = await child;
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /reporter-plugin-interrupted/);
	t.regex(stderr, /flush timed out/);
});

test('closes the plugin host if setup fails before the run starts', async t => {
	t.timeout(90_000);
	await temporaryDirectoryTask(async directory => {
		const cache = path.join(directory, 'node_modules', '.cache', 'ava');
		await mkdir(cache, {recursive: true});
		await Promise.all([
			writeFile(path.join(cache, 'failing-tests.json'), '{}'),
			writeFile(path.join(directory, 'ava.config.mjs'), 'export default {files: ["*.test.js"]};'),
			writeFile(path.join(directory, 'first.test.js'), ''),
			writeFile(path.join(directory, 'second.test.js'), ''),
		]);
		const {exitCode, stderr, timedOut} = await run(['--tap'], undefined, {cwd: directory, timeout: subprocessTimeout});
		t.false(timedOut);
		t.is(exitCode, 1);
		t.regex(stderr, /includes is not a function/);
	});
});

test('a plugin crash without a stdout claim aborts the CLI run', async t => {
	t.timeout(90_000);
	const {exitCode, stderr, timedOut} = await run(['--tap', '--timeout=2m', 'pending.js'], 'no-stdout', {timeout: subprocessTimeout});
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /Plugin tap: observation failed/);
	t.false(stderr.includes('flush timed out'));
});

test('watch rejects active plugins even without a stdout claim', async t => {
	const {exitCode, stderr, timedOut} = await run(['--tap', '--watch', 'pending.js'], 'no-stdout', {
		timeout: 5000,
		env: {
			AVA_FORCE_CI: 'not-ci',
			AVA_SIMULATE_TTY: 'all',
			FORCE_COLOR: '0',
			PLUGIN_TEST_SCENARIO: 'no-stdout',
		},
	});
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /Watch mode is unavailable when plugins are enabled/);
});

test('undeclared namespaced flags load the plugin then fail parsing', async t => {
	const {exitCode, stdout, stderr} = await run(['--tap-extra=value', '--tap-unknown'], 'normal');
	t.is(exitCode, 1);
	t.is(stdout, '');
	t.regex(stderr, /reporter-plugin-thread/);
	t.regex(stderr, /Unknown argument: tap-unknown/);
});
