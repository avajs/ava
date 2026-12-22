import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {test} from 'tap';

import Api from '../lib/api.js';
import normalizeExtensions from '../lib/extensions.js';
import {normalizeGlobs} from '../lib/globs.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const FIXTURE_DIR = path.join(__dirname, 'fixture', 'randomize');
const ORDER_LOG = path.join(FIXTURE_DIR, 'order.log');
const FILE_NAMES = ['one.js', 'two.js', 'three.js', 'four.js'];
const ALL_FILES = FILE_NAMES.map(name => path.join(FIXTURE_DIR, name));

async function createApi(options = {}) {
	const providers = [];
	const extensions = normalizeExtensions(undefined, providers);
	return new Api({
		cacheEnabled: false,
		chalkOptions: {level: 0},
		concurrency: 1,
		experiments: {},
		extensions,
		globs: normalizeGlobs({extensions, providers}),
		nodeArguments: [],
		projectDir: FIXTURE_DIR,
		...options,
	});
}

async function runAndCollect(options, files = ALL_FILES) {
	const api = await createApi(options);
	const collected = {files: null, seed: undefined, log: []};
	api.on('run', ({data: plan}) => {
		collected.files = plan.files.map(file => path.basename(file));
		collected.seed = plan.randomizationSeed;
	});

	fs.rmSync(ORDER_LOG, {force: true});
	await api.run({files});
	collected.log = fs.existsSync(ORDER_LOG) ? fs.readFileSync(ORDER_LOG, 'utf8').trim().split('\n') : [];
	fs.rmSync(ORDER_LOG, {force: true});
	return collected;
}

function entriesFor(log, name) {
	return log.filter(entry => entry.startsWith(`${name} `));
}

test('randomization is off by default', async t => {
	const {files, seed} = await runAndCollect({});
	t.equal(seed, null, 'no seed is reported');
	t.same(files, FILE_NAMES, 'files run in their default order');
});

test('an explicit seed is reported and reproduces the file and test order', async t => {
	const first = await runAndCollect({seed: '42'});
	const second = await runAndCollect({seed: '42'});
	t.equal(first.seed, '42');
	t.same(first.files, second.files, 'file order is reproduced');
	t.same(first.log, second.log, 'test order is reproduced');
	t.same(first.files.toSorted((a, b) => a.localeCompare(b)), FILE_NAMES.toSorted((a, b) => a.localeCompare(b)), 'all files are run');
	t.notSame(first.files, FILE_NAMES, 'file order is actually shuffled');
});

test('the seed also enables randomization without the randomize option', async t => {
	const {seed, files} = await runAndCollect({seed: '42'});
	t.equal(seed, '42');
	t.notSame(files, FILE_NAMES);
});

test('a generated seed is reported, and reused for subsequent runs of the same instance', async t => {
	const api = await createApi({randomize: true});
	const plans = [];
	api.on('run', ({data: plan}) => {
		plans.push({files: plan.files.map(file => path.basename(file)), seed: plan.randomizationSeed});
	});

	await api.run({files: ALL_FILES});
	await api.run({files: ALL_FILES});

	t.equal(plans.length, 2);
	t.type(plans[0].seed, 'string', 'a seed is generated and reported');
	t.ok(plans[0].seed.length > 0);
	t.equal(plans[1].seed, plans[0].seed, 'the generated seed is reused, as in watch mode');
	t.same(plans[1].files, plans[0].files, 'the order is stable across runs');
});

test('files are assigned to shards before their order is randomized', async t => {
	for (const currentIndex of [0, 1]) {
		const parallelRuns = {currentIndex, totalRuns: 2};
		const plain = await runAndCollect({parallelRuns}); // eslint-disable-line no-await-in-loop
		const seeded = await runAndCollect({parallelRuns, seed: '42'}); // eslint-disable-line no-await-in-loop
		const repeated = await runAndCollect({parallelRuns, seed: '42'}); // eslint-disable-line no-await-in-loop
		t.same(seeded.files.toSorted((a, b) => a.localeCompare(b)), plain.files.toSorted((a, b) => a.localeCompare(b)), `shard ${currentIndex} contains the same files`);
		t.same(repeated.files, seeded.files, `shard ${currentIndex} order is reproduced`);
	}
});

test('serial tests retain their declared order while concurrent tests are shuffled', async t => {
	const {log} = await runAndCollect({seed: '42'});
	for (const name of ['one', 'two', 'three', 'four']) {
		const entries = entriesFor(log, name);
		t.same(entries.slice(0, 2), [`${name} serial 1`, `${name} serial 2`], `${name}: serial tests run first, in declared order`);
		const concurrent = entries.slice(2);
		t.same(concurrent.toSorted((a, b) => a.localeCompare(b)), [1, 2, 3, 4, 5, 6].map(index => `${name} concurrent ${index}`), `${name}: all concurrent tests run`);
	}

	const oneConcurrent = entriesFor(log, 'one').slice(2);
	t.notSame(oneConcurrent, [1, 2, 3, 4, 5, 6].map(index => `one concurrent ${index}`), 'concurrent tests are actually shuffled');
});

test('running a single file reproduces its test order', async t => {
	const combined = await runAndCollect({seed: '42'});
	const single = await runAndCollect({seed: '42'}, [path.join(FIXTURE_DIR, 'two.js')]);
	t.same(single.log, entriesFor(combined.log, 'two'), 'test order for two.js is the same when run on its own');
});

test('with --serial, serial tests retain their declared order and concurrent tests are shuffled amongst themselves', async t => {
	const {log} = await runAndCollect({seed: '42', serial: true});
	const entries = entriesFor(log, 'one');
	t.same(entries.slice(0, 2), ['one serial 1', 'one serial 2'], 'serial tests run first, in declared order');
	t.same(entries.slice(2).toSorted((a, b) => a.localeCompare(b)), [1, 2, 3, 4, 5, 6].map(index => `one concurrent ${index}`), 'all concurrent tests run');
	t.notSame(entries.slice(2), [1, 2, 3, 4, 5, 6].map(index => `one concurrent ${index}`), 'concurrent tests are actually shuffled');
});
