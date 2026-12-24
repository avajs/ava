import path from 'node:path';
import {PassThrough} from 'node:stream';
import {setImmediate as nextTick} from 'node:timers/promises';
import {stripVTControlCharacters} from 'node:util';

import {test} from 'tap';

import {Assertions} from '../../lib/assert.js';
import concordanceOptions from '../../lib/concordance-options.js';
import concordance from '../../lib/concordance.js';
import Reporter from '../../lib/reporters/default.js';
import RunStatus from '../../lib/run-status.js';
import serializeError from '../../lib/serialize-error.js';

const projectDir = path.resolve('/project');

function createHarness({
	matching = true,
	watching = false,
	previousFailures = 0,
	files = [path.join(projectDir, 'a.test.js')],
} = {}) {
	const reportStream = new PassThrough();
	const stdStream = new PassThrough();
	let output = '';
	reportStream.on('data', chunk => {
		output += chunk.toString('utf8');
	});

	const status = new RunStatus(files.length, null, {
		ignoredFilterPatternFiles: [],
		selectionCount: files.length,
		testFileCount: files.length,
		filter: [],
	});

	const workers = new Map();
	for (const file of files) {
		let handler;
		status.observeWorker({
			onStateChange(fn) {
				handler = fn;
			},
		}, file);
		workers.set(file, event => handler({testFile: file, ...event}));
	}

	const reporter = new Reporter({
		extensions: ['js'],
		projectDir,
		reportStream,
		stdStream,
		watching,
	});

	reporter.startRun({
		bailWithoutReporting: false,
		failFastEnabled: false,
		filePathPrefix: '',
		files,
		firstRun: true,
		matching,
		previousFailures,
		status,
	});

	return {
		async emit(file, event) {
			workers.get(file)(event);
			await nextTick();
		},
		finish() {
			reporter.endRun();
			return stripVTControlCharacters(output);
		},
	};
}

test('matching with declared tests and no other errors reports no matching tests', async t => {
	const fileA = path.join(projectDir, 'a.test.js');
	const harness = createHarness({files: [fileA]});

	await harness.emit(fileA, {type: 'declared-test', title: 'alpha'});
	await harness.emit(fileA, {type: 'worker-finished', forcedExit: false});

	const output = harness.finish();
	t.match(output, /Couldn’t find any matching tests/);
	t.notMatch(output, /uncaught exception/);
});

test('matching does not falsely report no matching tests when file crashes before declaring tests', async t => {
	const fileA = path.join(projectDir, 'broken.test.js');
	const harness = createHarness({files: [fileA]});

	await harness.emit(fileA, {
		type: 'uncaught-exception',
		err: serializeError(new Error('Cannot find module ./missing.js'), {testFile: fileA}),
	});
	await harness.emit(fileA, {type: 'worker-failed', nonZeroExitCode: 1});

	const output = harness.finish();
	t.match(output, /Uncaught exception in broken\.test\.js/);
	t.match(output, /1 uncaught exception/);
	t.notMatch(output, /Couldn’t find any matching tests/);
});

test('matching with zero selected tests preserves uncaught exceptions and hook failures', async t => {
	const fileA = path.join(projectDir, 'a.test.js');
	const fileB = path.join(projectDir, 'b.test.js');
	const harness = createHarness({
		files: [fileA, fileB],
		previousFailures: 2,
		watching: true,
	});

	await harness.emit(fileA, {type: 'declared-test', title: 'alpha'});
	await harness.emit(fileA, {type: 'worker-finished', forcedExit: false});
	await harness.emit(fileB, {
		type: 'hook-failed',
		title: 'before hook',
		err: serializeError(new Error('hook boom'), {testFile: fileB}),
	});
	await harness.emit(fileB, {
		type: 'uncaught-exception',
		err: serializeError(new Error('import boom'), {testFile: fileB}),
	});
	await harness.emit(fileB, {type: 'worker-failed', nonZeroExitCode: 1});

	const output = harness.finish();
	t.match(output, /Couldn’t find any matching tests/);
	t.match(output, /1 lifecycle function failed/);
	t.match(output, /1 uncaught exception/);
	t.match(output, /2 previous failures in test files that were not rerun/);
	t.match(output, /hook boom/);
});

test('snapshot failures label the diff legend with + snapshot while regular assertions use + expected', t => {
	const storedDescriptor = concordance().describe({foo: 'bar'}, concordanceOptions);
	const assertions = new Assertions({
		pass() {
			return true;
		},
		fail(error) {
			return error;
		},
		compareWithSnapshot({expected}) {
			return {
				pass: false,
				actual: storedDescriptor,
				expected: concordance().describe(expected, concordanceOptions),
			};
		},
	});

	let snapshotError;
	try {
		assertions.snapshot({foo: 'not bar'});
	} catch (error) {
		snapshotError = error;
	}

	t.ok(snapshotError);
	t.equal(snapshotError.assertion, 't.snapshot()');
	t.equal(stripVTControlCharacters(snapshotError.formattedDetails[0].label), 'Difference (- actual, + snapshot):');

	let deepEqualError;
	try {
		assertions.deepEqual({foo: 'not bar'}, {foo: 'bar'});
	} catch (error) {
		deepEqualError = error;
	}

	t.ok(deepEqualError);
	t.equal(deepEqualError.assertion, 't.deepEqual()');
	t.equal(stripVTControlCharacters(deepEqualError.formattedDetails[0].label), 'Difference (- actual, + expected):');

	t.end();
});

test('matching with zero selected tests preserves unhandled rejections', async t => {
	const fileA = path.join(projectDir, 'a.test.js');
	const harness = createHarness({files: [fileA]});

	await harness.emit(fileA, {type: 'declared-test', title: 'alpha'});
	await harness.emit(fileA, {
		type: 'unhandled-rejection',
		err: serializeError(new Error('rejected promise'), {testFile: fileA}),
	});
	await harness.emit(fileA, {type: 'worker-failed', nonZeroExitCode: 1});

	const output = harness.finish();
	t.match(output, /Couldn’t find any matching tests/);
	t.match(output, /1 unhandled rejection/);
});

test('matching with missing ava import does not falsely report no matching tests', async t => {
	const fileA = path.join(projectDir, 'empty.test.js');
	const harness = createHarness({files: [fileA]});

	await harness.emit(fileA, {type: 'missing-ava-import'});
	await harness.emit(fileA, {type: 'worker-failed', nonZeroExitCode: 1});

	const output = harness.finish();
	t.match(output, /No tests found in empty\.test\.js, make sure to import "ava"/);
	t.notMatch(output, /Couldn’t find any matching tests/);
});

test('default reporter renders snapshot diff legend with + snapshot', async t => {
	const fileA = path.join(projectDir, 'snap.test.js');
	const harness = createHarness({files: [fileA], matching: false});
	const storedDescriptor = concordance().describe({foo: 'bar'}, concordanceOptions);
	const assertions = new Assertions({
		pass: () => true,
		fail: error => error,
		compareWithSnapshot: ({expected}) => ({
			pass: false,
			actual: storedDescriptor,
			expected: concordance().describe(expected, concordanceOptions),
		}),
	});

	let snapshotError;
	try {
		assertions.snapshot({foo: 'not bar'});
	} catch (error) {
		snapshotError = error;
	}

	await harness.emit(fileA, {type: 'declared-test', title: 'matches snapshot'});
	await harness.emit(fileA, {
		type: 'selected-test',
		title: 'matches snapshot',
		skip: false,
		todo: false,
	});
	await harness.emit(fileA, {
		type: 'test-failed',
		title: 'matches snapshot',
		duration: 5,
		logs: [],
		err: serializeError(snapshotError, {testFile: fileA}),
	});
	await harness.emit(fileA, {type: 'worker-finished', forcedExit: false});

	const output = harness.finish();
	t.match(output, /Did not match snapshot/);
	t.match(output, /Difference \(- actual, \+ snapshot\):/);
	t.match(output, /- {3}foo: 'not bar'/);
	t.match(output, /\+ {3}foo: 'bar'/);
});
