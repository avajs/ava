import path from 'node:path';
import process from 'node:process';

import test from '@ava/test';

import {runEnd, runEvent, runPlan} from '../../lib/plugin-support/run-messages.js';

test('run plans share title-shortening rules, without prefixing a single file', t => {
	const base = process.cwd() + path.sep;
	const file = path.join(base, 'nested', '__tests__', 'test-example.test.js');
	t.deepEqual(runPlan({files: [file]}, ['js']), {randomizationSeed: null, titlePrefixes: new Map()});
	t.deepEqual(runPlan({files: [file, 'other'], filePathPrefix: base}, ['js']).titlePrefixes.get(file), ['nested', 'example']);
	t.is(runPlan({files: [file], randomizationSeed: '42'}, ['js']).randomizationSeed, '42');
});

test('adapter excludes internal messages and selects only protocol fields', t => {
	t.is(runEvent({type: 'stats', stats: {}}, {}), undefined);
	t.is(runEvent({type: 'end'}, {}), undefined);
	const pendingTests = new Map([['file', new Set(['test'])]]);
	const event = runEvent({
		type: 'timeout', period: 10, pendingTests, pendingTestsLogs: new Map(),
	}, {});
	t.deepEqual(structuredClone(event), {type: 'timeout', period: 10, pendingTests});
	const chunk = new Uint8Array([0, 255, 65]);
	t.deepEqual(structuredClone(runEvent({
		type: 'worker-stdout', testFile: 'file', chunk, internal: true,
	}, {})), {type: 'worker-stdout', testFile: 'file', chunk});
});

test('worker-finished carries current per-file counts without changing internal events', t => {
	const event = {type: 'worker-finished', testFile: 'file', forcedExit: false};
	const plan = {failFastEnabled: true, status: {stats: {byFile: new Map([['file', {declaredTests: 3, remainingTests: 2}]])}}};
	t.deepEqual(runEvent(event, plan), {
		...event, declaredTests: 3, remainingTests: 2, failFast: true,
	});
	t.deepEqual(event, {type: 'worker-finished', testFile: 'file', forcedExit: false});
});

test('lifecycle events are renamed without changing internal events', t => {
	const finishedEvent = {
		type: 'hook-finished', title: 'setup', testFile: 'file', duration: 1, logs: [],
	};
	t.deepEqual(runEvent(finishedEvent, {}), {...finishedEvent, type: 'lifecycle-function-finished'});
	t.is(finishedEvent.type, 'hook-finished');

	for (const failurePhase of [undefined, 'post-test', 'post-test-file']) {
		const event = {
			type: 'hook-failed', title: 'custom postcondition', testFile: 'file', err: {}, duration: 1, logs: [],
			...(failurePhase && {failurePhase}),
		};
		t.deepEqual(runEvent({...event, internal: true}, {}), {...event, type: 'lifecycle-function-failed'});
		t.is(event.type, 'hook-failed');
	}
});

test('shared-worker failures retain diagnostics across the plugin boundary', t => {
	const error = {
		type: 'native',
		name: 'Error',
		message: 'shared worker failed',
		originalError: new Error('shared worker failed'),
	};
	const event = {type: 'shared-worker-error', err: error, internal: true};
	const translated = structuredClone(runEvent(event, {}));
	t.deepEqual(translated, {type: 'shared-worker-error', err: error});
	t.is(event.internal, true);
});

test('run-end includes totals and exit information without per-file stats', t => {
	const totals = {
		files: 2, failedTests: 1, remainingTests: 0, passedTests: 2, passedKnownFailingTests: 1, skippedTests: 1, todoTests: 1,
		parallelRuns: {currentFileCount: 1, currentIndex: 0, totalRuns: 2},
	};
	t.deepEqual(runEnd({status: {stats: {...totals, byFile: new Map(), internalErrors: 0}}}, 2, 'interrupted', 1), {
		type: 'run-end', runId: 2, reason: 'interrupted', suggestedExitCode: 1, totals,
	});
	t.is(runEnd({status: {stats: {...totals, parallelRuns: null}}}, 1, 'completed', 0).totals.parallelRuns, undefined);
});
