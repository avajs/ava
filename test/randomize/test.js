import fs from 'node:fs';
import path from 'node:path';

import test from '@ava/test';

import {fixture, resolveFixtureDirectory} from '../helpers/exec.js';

const FIXTURE_DIR = resolveFixtureDirectory();
const ORDER_LOG = path.join(FIXTURE_DIR, 'order.log');
const CACHE_FILE = path.join(FIXTURE_DIR, 'node_modules', '.cache', 'ava', 'failing-tests.json');

function readOrder() {
	return fs.readFileSync(ORDER_LOG, 'utf8').trim().split('\n');
}

function cleanState() {
	fs.rmSync(ORDER_LOG, {force: true});
	fs.rmSync(path.join(FIXTURE_DIR, 'node_modules'), {recursive: true, force: true});
}

test.beforeEach(() => {
	cleanState();
});

test.after.always(() => {
	cleanState();
});

test.serial('the default reporter reports the seed when randomization is enabled', async t => {
	const {stdout} = await fixture(['--randomize']);
	t.regex(stdout, /Test order randomized with seed: \d+/);
});

test.serial('the default reporter reports an explicit seed', async t => {
	const {stdout} = await fixture(['--seed=42']);
	t.true(stdout.includes('Test order randomized with seed: 42'));
});

test.serial('no seed is reported without randomization', async t => {
	const {stdout} = await fixture([]);
	t.false(stdout.includes('randomized with seed'));
});

test.serial('the TAP reporter reports the seed', async t => {
	const {stdout} = await fixture(['--tap', '--seed=42']);
	t.true(stdout.includes('# Test order randomized with seed: 42'));
});

test.serial('a seed reproduces the order, and a generated seed can be replayed', async t => {
	await fixture(['--concurrency=1', '--seed=42']);
	const seeded = readOrder();

	fs.rmSync(ORDER_LOG, {force: true});
	await fixture(['--concurrency=1', '--seed=42']);
	t.deepEqual(readOrder(), seeded, 'same seed, same order');

	t.notDeepEqual(seeded.filter(entry => entry.startsWith('a ')), [
		'a serial 1',
		'a serial 2',
		'a concurrent 1',
		'a concurrent 2',
		'a concurrent 3',
		'a concurrent 4',
		'a concurrent 5',
		'a concurrent 6',
	], 'the order is actually shuffled');

	fs.rmSync(ORDER_LOG, {force: true});
	const {stdout} = await fixture(['--concurrency=1', '--randomize']);
	const generatedOrder = readOrder();
	const generated = /Test order randomized with seed: (\d+)/.exec(stdout)[1];

	fs.rmSync(ORDER_LOG, {force: true});
	await fixture(['--concurrency=1', `--seed=${generated}`]);
	t.deepEqual(readOrder(), generatedOrder, 'replaying the generated seed reproduces its order');
});

test.serial('serial tests retain their declared order', async t => {
	await fixture(['--concurrency=1', '--seed=42']);
	const order = readOrder();
	for (const name of ['a', 'b', 'c', 'd']) {
		const entries = order.filter(entry => entry.startsWith(`${name} `));
		t.deepEqual(entries.slice(0, 2), [`${name} serial 1`, `${name} serial 2`], `${name}: serial tests run first, in declared order`);
		t.is(entries.length, 8, `${name}: all tests ran`);
	}
});

test.serial('the seeded order does not depend on the failing-test cache', async t => {
	// The scheduler only works when not in CI, so trick it into believing it
	// is not in CI even when it's being tested by AVA's CI.
	const options = {env: {AVA_FORCE_CI: 'not-ci'}};

	await fixture(['--concurrency=1', '--seed=42'], options);
	const seeded = readOrder();
	const lastFile = `${seeded.at(-1).split(' ', 1)[0]}.js`;

	const seedCache = () => {
		fs.mkdirSync(path.dirname(CACHE_FILE), {recursive: true});
		fs.writeFileSync(CACHE_FILE, JSON.stringify([path.join(FIXTURE_DIR, lastFile)]));
	};

	seedCache();
	fs.rmSync(ORDER_LOG, {force: true});
	await fixture(['--concurrency=1'], options);
	t.true(readOrder()[0].startsWith(lastFile.replace('.js', '') + ' '), 'without randomization the cached file runs first');

	seedCache();
	fs.rmSync(ORDER_LOG, {force: true});
	await fixture(['--concurrency=1', '--seed=42'], options);
	t.deepEqual(readOrder(), seeded, 'with a seed the order is unchanged by the cache');
});

test.serial('seed must not be configured', async t => {
	const error = await t.throwsAsync(fixture(['test.js'], {cwd: resolveFixtureDirectory('seed-config')}));
	t.true(error.stderr.includes('’seed’ must not be configured, use the --seed CLI flag instead.'));
});
