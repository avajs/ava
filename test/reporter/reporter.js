import {Buffer} from 'node:buffer';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {PassThrough} from 'node:stream';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import figures from 'figures';
import stringWidth from 'string-width';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import {configureEditorUrl} from '../../lib/reporter/file-link.js';
import Interactive from '../../lib/reporter/interactive.js';
import Reporter from '../../lib/reporter/reporter.js';

class FakeStream extends EventEmitter {
	isTTY = false;
	columns = 80;
	chunks = [];
	corked = 0;

	write(chunk) {
		this.chunks.push(chunk.toString());
		return true;
	}

	cork() {
		this.corked++;
	}

	uncork() {
		this.corked--;
	}

	get text() {
		return this.chunks.join('').replaceAll('\r\n', '\n');
	}
}

const projectDir = path.resolve('/project');
const file = name => path.join(projectDir, name);

function plainOutput(text) {
	const canonical = [
		[figures.cross, '✘'],
		[figures.tick, '✔'],
		[figures.warning, '⚠'],
		[figures.info, 'ℹ'],
		[figures.line, '─'],
		[figures.circleDotted, '◌'],
		[figures.pointerSmall, '›'],
	];
	return stripVTControlCharacters(text)
		.replaceAll('\r\n', '\n')
		.replaceAll(` ${figures.pointerSmall} `, ' › ')
		.replaceAll(/\[\d{2}:\d{2}:\d{2}\]/g, '[time]')
		.split('\n').map(line => {
			const indentation = line.match(/^\s*/)[0];
			const rest = line.slice(indentation.length);
			for (const [actual, expected] of canonical) {
				if (rest === actual || rest.startsWith(actual + ' ')) {
					return indentation + expected + rest.slice(actual.length);
				}
			}

			return line;
		}).join('\n');
}

function setup({verbose = false, watching = false, serial = false, matching = false, failFast = false, emptyParallelRun = false, selection, stats = {}, ci = false} = {}) {
	const output = new FakeStream();
	output.isTTY = true;
	const std = new FakeStream();
	let listener;
	const status = {
		emptyParallelRun,
		selectionInsights: selection ?? {
			ignoredFilterPatternFiles: [], selectionCount: 2, testFileCount: 2, filter: [],
		},
		on(type, callback) {
			listener = callback;
			return () => {
				listener = undefined;
			};
		},
		emit(event) {
			listener({data: event});
		},
	};
	const reporter = new Reporter({
		extensions: ['js'], projectDir, reportOutput: output, workerOutput: std, watching, verbose, serial, ci,
	});
	const fileStats = {declaredTests: 2, remainingTests: 0};
	const runStats = {
		byFile: new Map([[file('a.js'), {...fileStats}], [file('b.js'), {...fileStats}]]),
		selectedTests: 2,
		files: 2,
		finishedWorkers: 2,
		passedTests: 0,
		failedTests: 0,
		failedHooks: 0,
		passedKnownFailingTests: 0,
		skippedTests: 0,
		todoTests: 0,
		updatedSnapshots: 0,
		removedSnapshots: 0,
		unhandledRejections: 0,
		uncaughtExceptions: 0,
		timedOutTests: 0,
		remainingTests: 0,
		...stats,
	};
	reporter.startRun({
		files: [file('a.js'), file('b.js')],
		filePathPrefix: projectDir + path.sep,
		status,
		matching,
		failFastEnabled: failFast,
		firstRun: true,
	});
	status.emit({type: 'stats', stats: runStats});
	return {
		output, std, reporter, status, runStats,
	};
}

const passed = (name, title, logs = []) => ({
	type: 'test-passed', testFile: file(name), title, logs, duration: 0,
});
const failed = (name, title, message = 'assertion failed') => ({
	type: 'test-failed',
	testFile: file(name),
	title,
	logs: [],
	err: {type: 'unknown', message, formattedError: `Error: ${message}`},
});
const snapshot = (t, output, label) => {
	t.snapshot(plainOutput(output.text), {formatAsCodeBlock: 'text'}, label);
};

test('minimal output groups failures and preserves logs', t => {
	const {output, reporter, status} = setup({stats: {passedTests: 2, failedTests: 3}});
	status.emit(passed('a.js', 'quiet'));
	status.emit(passed('a.js', 'logged', ['first line\nsecond line']));
	status.emit(failed('a.js', 'first'));
	status.emit(failed('b.js', 'second', 'different failure'));
	status.emit(failed('a.js', 'third'));
	reporter.endRun();
	snapshot(t, output);
});

test('verbose output groups file results, including skips and todos', t => {
	const {output, reporter, status} = setup({
		verbose: true, serial: true, stats: {
			passedTests: 2, failedTests: 1, skippedTests: 1, todoTests: 1,
		},
	});
	status.emit({...passed('a.js', 'slow'), duration: 250});
	status.emit(passed('b.js', 'with logs', ['message']));
	status.emit({
		type: 'selected-test', testFile: file('a.js'), title: 'skipped', skip: true,
	});
	status.emit({
		type: 'selected-test', testFile: file('a.js'), title: 'planned', todo: true,
	});
	status.emit(failed('a.js', 'broken'));
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	status.emit({type: 'worker-finished', testFile: file('b.js')});
	reporter.endRun();
	snapshot(t, output);
});

test('reports empty selections and unmatched titles', t => {
	for (const [label, options] of [
		['no files', {selection: {ignoredFilterPatternFiles: [], selectionCount: 0, testFileCount: 0}}],
		['unmatched files', {
			selection: {
				ignoredFilterPatternFiles: ['_helper.js'], selectionCount: 0, testFileCount: 2, filter: [{pattern: 'missing*'}],
			},
		}],
		['unmatched titles', {matching: true, stats: {selectedTests: 0}}],
	]) {
		const {output, reporter} = setup(options);
		reporter.endRun();
		snapshot(t, output, label);
	}
});

test('reports fail-fast and summary counts', t => {
	const {output, reporter, status} = setup({
		failFast: true,
		stats: {
			failedTests: 1, failedHooks: 1, skippedTests: 2, todoTests: 1, passedKnownFailingTests: 1,
			updatedSnapshots: 2, removedSnapshots: 1, unhandledRejections: 1, uncaughtExceptions: 1,
			timedOutTests: 1, remainingTests: 2, finishedWorkers: 1,
		},
	});
	status.emit(failed('a.js', 'first'));
	status.emit({...failed('a.js', 'after each'), type: 'hook-failed', failurePhase: 'post-test'});
	status.emit({...passed('b.js', 'known failure'), knownFailing: true});
	status.emit({
		type: 'selected-test', testFile: file('a.js'), title: 'skip one', skip: true,
	});
	status.emit({
		type: 'selected-test', testFile: file('a.js'), title: 'skip two', skip: true,
	});
	status.emit({
		type: 'selected-test', testFile: file('a.js'), title: 'todo', todo: true,
	});
	reporter.endRun();
	snapshot(t, output);
});

test('combines snapshot changes and unhandled errors in the summary', t => {
	for (const {stats, expected, ci = false} of [
		{
			stats: {updatedSnapshots: 1, unhandledRejections: 1},
			expected: ['ℹ 1 snapshot updated', '⚠ 1 unhandled rejection'],
		},
		{
			stats: {removedSnapshots: 2, uncaughtExceptions: 2},
			expected: ['ℹ 2 snapshots removed', '⚠ 2 uncaught exceptions'],
		},
		{
			ci: true,
			stats: {
				updatedSnapshots: 2, removedSnapshots: 1, unhandledRejections: 1, uncaughtExceptions: 2,
			},
			expected: ['INFO 2 snapshots updated · 1 snapshot removed', 'FAIL 1 unhandled rejection · 2 uncaught exceptions'],
		},
	]) {
		const {output, reporter} = setup({ci, stats});
		reporter.endRun();
		const lines = new Set(plainOutput(output.text).split('\n'));
		for (const line of expected) {
			t.true(lines.has(line), line);
		}
	}
});

test('reports file-level outcomes and logged hooks', t => {
	const {output, reporter, status, runStats} = setup();
	runStats.byFile.set(file('a.js'), {declaredTests: 0, remainingTests: 0});
	runStats.byFile.set(file('b.js'), {
		declaredTests: 2, selectingLines: true, selectedTests: 0, remainingTests: 0,
	});
	runStats.byFile.set(file('c.js'), {declaredTests: 3, remainingTests: 2});
	runStats.byFile.set(file('d.js'), {declaredTests: 1, remainingTests: 0});
	status.emit({
		type: 'hook-finished', testFile: file('a.js'), title: 'before', logs: ['setup'],
	});
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	status.emit({type: 'worker-finished', testFile: file('b.js')});
	status.emit({type: 'worker-finished', testFile: file('c.js')});
	status.emit({type: 'worker-failed', testFile: file('d.js'), signal: 'SIGTERM'});
	reporter.endRun();
	snapshot(t, output);
});

test('reports parallel job selection', t => {
	const empty = setup({emptyParallelRun: true});
	empty.reporter.endRun();
	snapshot(t, empty.output, 'empty job');

	const run = setup({stats: {passedTests: 1, parallelRuns: {currentFileCount: 1, currentIndex: 1, totalRuns: 3}}});
	run.status.emit(passed('a.js', 'passed'));
	run.reporter.endRun();
	snapshot(t, run.output, 'selected job');
});

test('reports stale failures from unselected tests and files', t => {
	const {output, reporter, status, runStats} = setup({watching: true});
	status.emit(passed('a.js', 'selected'));
	status.emit(failed('a.js', 'unselected'));
	status.emit(failed('b.js', 'not rerun'));
	reporter.endRun();
	output.chunks = [];
	reporter.startRun({
		files: [file('a.js')], filePathPrefix: projectDir + path.sep, status, firstRun: false,
	});
	status.emit({type: 'stats', stats: runStats});
	status.emit(passed('a.js', 'selected'));
	reporter.endRun();
	t.regex(output.text, /\[\d{2}:\d{2}:\d{2}\]/);
	const text = plainOutput(output.text);
	t.true(text.includes('✦ 1 passed · 2 failed (2 stale)'));
	t.true(text.includes('a.js › unselected (stale)'));
	t.true(text.includes('b.js › not rerun (stale)'));
	t.false(text.includes('previous failure'));
	snapshot(t, output);
});

test('reports worker errors and renders worker output before the summary', t => {
	const {output, std, reporter, status} = setup({stats: {uncaughtExceptions: 1, unhandledRejections: 1}});
	const error = {type: 'unknown', formattedError: 'Error: worker error'};
	status.emit({type: 'internal-error', testFile: file('a.js'), err: error});
	status.emit({type: 'line-number-selection-error', testFile: file('a.js'), err: error});
	status.emit({type: 'shared-worker-error', testFile: file('a.js'), err: error});
	status.emit({type: 'uncaught-exception', testFile: file('a.js'), err: error});
	status.emit({type: 'unhandled-rejection', testFile: file('b.js'), err: error});
	status.emit({type: 'process-exit', testFile: file('a.js'), stack: 'at user code'});
	status.emit({type: 'worker-failed', testFile: file('a.js'), nonZeroExitCode: 2});
	status.emit({type: 'missing-ava-import', testFile: file('b.js')});
	status.emit({type: 'worker-failed', testFile: file('b.js'), nonZeroExitCode: 1});
	status.emit({type: 'worker-stdout', chunk: Buffer.from('stdout')});
	status.emit({type: 'worker-stderr', chunk: Buffer.from('stderr\n')});
	t.is(std.text, '');
	reporter.endRun();
	t.is(std.text, '');
	t.true(output.text.indexOf('stdoutstderr') < output.text.indexOf('Summary'));
	snapshot(t, output, 'report');
});

test('limits worker output to the latest 64 KiB before the summary', t => {
	const {output, std, reporter, status} = setup();
	status.emit({type: 'worker-stdout', chunk: Buffer.alloc((64 * 1024) + 20, 0x61)});
	status.emit({type: 'worker-stderr', chunk: Buffer.from('stderr\n')});
	t.is(std.text, '');
	reporter.endRun();
	t.true(output.text.includes('a'.repeat((64 * 1024) - 7) + 'stderr\n'));
	t.true(output.text.includes('27 preceding bytes omitted'));
	t.true(output.text.includes('createOutputStream(label)'));
	t.true(output.text.includes('--write-worker-stdout'));
	const count = (output.text.match(/Worker stdout & stderr/g) ?? []).length;
	t.is(count, 1);
	reporter.endRun();
	t.is((output.text.match(/Worker stdout & stderr/g) ?? []).length, count);
});

test('sanitizes and limits worker output to the last ten lines even with redirected streams', t => {
	const {output, std, reporter, status} = setup();
	output.isTTY = false;
	status.emit({type: 'worker-stdout', chunk: Buffer.from(Array.from({length: 12}, (_, index) => `line ${index}\n`).join(''))});
	status.emit({type: 'worker-stderr', chunk: Buffer.from('\u{1B}[31mred\u{1B}[0m\u{7}\n')});
	reporter.endRun();
	t.is(std.text, '');
	t.false(output.text.includes('line 2\n'));
	t.true(output.text.includes('line 3\n'));
	t.true(output.text.includes('3 preceding lines omitted'));
	t.true(output.text.includes('red\n'));
	t.false(output.text.includes('\u{1B}'));
	t.false(output.text.includes('\u{7}'));
});

test.serial('colors worker output without preserving worker terminal controls', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {output, reporter, status} = setup();
	status.emit({type: 'worker-stdout', chunk: Buffer.from('line\n'.repeat(10) + '\u{1B}[31msafe\u{1B}[0m\n')});
	reporter.endRun();
	t.true(output.text.includes(chalk.gray('safe')));
	const styledWarning = chalk.white(`${figures.warning} 1 preceding lines omitted. Use ${chalk.cyan('--write-worker-stdout')} and ${chalk.cyan('--write-worker-stderr')} to save full output.`);
	t.true(output.text.includes(styledWarning));
	const lines = stripVTControlCharacters(output.text).split('\n');
	const tip = lines.find(line => line.includes('Use createOutputStream(label)'));
	const warning = lines.find(line => line.includes('1 preceding lines omitted'));
	const tipPrefix = tip.slice(0, tip.indexOf('Use createOutputStream'));
	const warningPrefix = warning.slice(0, warning.indexOf('1 preceding'));
	t.is(stringWidth(tipPrefix), stringWidth(warningPrefix));
	t.false(output.text.includes('\u{1B}[31m'));
});

test.serial('colors attributed and unattributed output gray and the worker output tip white', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {output, reporter, status} = setup({verbose: true});
	const result = {
		...passed('a.js', 'with output'),
		output: [{label: 'attributed', chunk: Buffer.from('attributed text\n')}],
	};
	status.emit(result);
	status.emit({
		type: 'test-output', testFile: file('a.js'), label: 'shared', chunk: Buffer.from('unattributed text\nsecond line\n'),
	});
	status.emit({type: 'worker-stdout', chunk: Buffer.from('worker text\n')});
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	reporter.endRun();
	const regular = output.text;
	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, onAction() {},
	});
	output.chunks = [];
	screen.captureOutput();
	const view = screen.outputLines().map(line => line.text).join('\n');
	screen.restoreOutput();
	const styledTip = chalk.white(`${figures.info} Use ${chalk.cyan('createOutputStream(label)')} to attribute output to tests and hooks.`);
	for (const text of [regular, view, output.text]) {
		t.true(text.includes(chalk.gray('attributed text')));
		t.true(text.includes(chalk.gray('unattributed text')));
		t.true(text.includes(chalk.gray('second line')));
		t.true(text.includes(chalk.gray('worker text')));
		t.true(text.includes(styledTip));
		t.true(plainOutput(text).includes('unattributed text\nsecond line\n\nWorker stdout & stderr'));
		t.false(plainOutput(text).includes('│ attributed text\n│\n'));
	}
});

test.serial('renders labeled output in gray', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {reporter, status} = setup();
	const details = reporter.formatResultDetails({
		output: [{label: 'attributed', chunk: Buffer.from('attributed text\n')}],
	});
	status.emit({
		type: 'test-output', testFile: file('a.js'), label: 'shared', chunk: Buffer.from('unattributed text\n'),
	});
	t.true(details.includes(chalk.gray('attributed text')));
	t.is([...reporter.formatUnattributedOutput()][0].text, chalk.gray('unattributed text'));
});

test.serial('trailing newlines do not add blank lines between result details', t => {
	t.teardown(() => setChalk({level: 0}));
	for (const level of [0, 1]) {
		setChalk({level});
		const {reporter} = setup();
		const event = {
			...failed('a.js', 'with output'),
			logs: ['context\n'],
			output: [{label: 'stream', chunk: Buffer.from('first\nsecond\n')}],
		};
		const text = plainOutput(reporter.formatResultLines(event).join('\n'));
		t.true(text.includes('│ Logs\n│ context\n│\n│ Output: stream\n│ first\n│ second\n│\n│ Error'));
	}
});

test('reports pending tests and their logs on timeout and interruption', t => {
	for (const type of ['timeout', 'interrupt']) {
		const {output, reporter, status} = setup({stats: {timedOutTests: type === 'timeout' ? 1 : 0}});
		status.emit({
			type,
			pendingTests: new Map([[file('a.js'), new Set(['slow'])], [file('b.js'), new Set()]]),
			pendingTestsLogs: new Map([[file('a.js'), new Map([['slow', ['still running']]])]]),
			runningTests: new Map([[file('a.js'), new Set(['slow'])], [file('b.js'), new Set()]]),
			runningHooks: new Map([[file('a.js'), new Map([[1, 'before hook']])], [file('b.js'), new Map()]]),
		});
		reporter.endRun();
		snapshot(t, output, type);
	}
});

test('formats error details without changing reporter output state', t => {
	const {output, reporter} = setup();
	const before = output.text;
	const details = reporter.formatResultDetails({
		logs: ['context'],
		err: {
			type: 'aggregate',
			errors: [
				{type: 'unknown', formattedError: 'non-error rejection'},
				{
					type: 'native', name: 'Error', source: null, stack: 'Error: failure\n    at user.js:1:2', originalError: {},
				},
				{
					type: 'ava', source: null, stack: '', message: 'assertion failed', formattedDetails: [{label: 'actual', formatted: '42'}],
				},
			],
		},
	});
	t.snapshot(plainOutput(details), {formatAsCodeBlock: 'text'});
	t.is(output.text, before);
	reporter.ensureEmptyLine();
	t.is(output.text, before);
});

test('inline and interactive output share file, result and status formatting', t => {
	const {output, reporter, status} = setup({verbose: true});
	const good = passed('a.js', 'logged', ['first\nsecond']);
	const known = {...passed('a.js', 'known'), knownFailing: true};
	const failure = {...failed('a.js', 'broken'), logs: ['context']};
	status.emit(good);
	status.emit(known);
	status.emit(failure);
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	reporter.endRun();
	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, onAction() {},
	});
	const lines = screen.outputLines().map(line => stripVTControlCharacters(line.text));
	const text = stripVTControlCharacters(output.text);
	t.true(text.includes(lines.join('\n')));
	t.true(text.includes('│ Logs\n│ first\n│ second\n\n⚑ known'));
	t.true(text.includes('✗ broken\n│\n│ Logs\n│ context\n│\n│ Error\n│ Error: assertion failed'));
	t.true(text.includes(screen.summary(100)));
	t.is(screen.summary(100), '✦ 1 passed · 1 failed · 1 known failure');
});

test('reporter formatting feeds inline output, the output view and restored scrollback', t => {
	for (const verbose of [false, true]) {
		const {output, reporter, status} = setup({verbose});
		const formatFileResults = reporter.formatFileResults.bind(reporter);
		reporter.formatFileResults = function * (...args) {
			for (const line of formatFileResults(...args)) {
				yield {...line, text: `${line.text} [shared ${line.entry ? 'result' : 'file'}]`};
			}
		};

		const formatOutput = reporter.formatUnattributedOutput.bind(reporter);
		reporter.formatUnattributedOutput = function * (...args) {
			for (const group of formatOutput(...args)) {
				yield {...group, heading: `${group.heading} [shared stream]`};
			}
		};

		status.emit(passed('a.js', 'passing'));
		status.emit(failed('a.js', 'failing'));
		status.emit({
			type: 'test-output', testFile: file('a.js'), label: 'shared', chunk: Buffer.from('outside test'),
		});
		status.emit({type: 'worker-stdout', chunk: Buffer.from('worker output\n')});
		status.emit({type: 'worker-finished', testFile: file('a.js')});
		reporter.endRun();
		const regular = plainOutput(output.text);

		const screen = new Interactive({
			reporter, stdin: {}, stdout: output, onAction() {},
		});
		output.chunks = [];
		screen.captureOutput();
		t.teardown(() => screen.restoreOutput());
		const view = plainOutput(screen.outputLines().map(line => line.text).join('\n'));
		screen.restoreOutput();
		const restored = plainOutput(output.text);
		for (const text of [regular, view, restored]) {
			t.true(text.includes('File: a.js [shared file]'));
			t.true(text.includes('✗ failing [shared result]'));
			t.true(text.includes('Unattributed output: shared (a.js) [shared stream]'));
			t.is((text.match(/Unattributed output: shared/g) ?? []).length, 1);
			t.true(text.indexOf('Unattributed output: shared') < text.indexOf('Worker stdout & stderr'));
			t.true(text.includes('ℹ Use createOutputStream(label) to attribute output to tests and hooks.'));
		}

		t.is(regular.includes('✓ passing [shared result]'), verbose);
		t.true(view.includes('✓ passing [shared result]'));
		t.true(restored.includes('✓ passing [shared result]'));
	}
});

test('interactive views preserve logged hooks and file diagnostic messages', t => {
	const {output, reporter, status} = setup();
	const error = {type: 'unknown', formattedError: 'Error: worker error'};
	const hook = {
		type: 'hook-finished', testFile: file('a.js'), title: 'before', logs: ['setup'],
	};
	const events = [
		[{type: 'internal-error', err: error}, 'Internal error when running a.js'],
		[{type: 'line-number-selection-error', err: error}, 'Could not parse a.js for line number selection'],
		[{type: 'process-exit', stack: 'at user code'}, 'Exiting due to process.exit() when running a.js'],
		[{type: 'shared-worker-error', err: error}, 'Error in shared worker'],
		[{type: 'uncaught-exception', err: error}, 'Uncaught exception in a.js'],
		[{type: 'unhandled-rejection', err: error}, 'Unhandled rejection in a.js'],
		[{type: 'worker-failed', err: error}, 'a.js exited due to an error:'],
		[{type: 'worker-failed', nonZeroExitCode: 42}, 'a.js exited with a non-zero exit code: 42'],
		[{type: 'worker-failed', signal: 'SIGTERM'}, 'a.js exited due to SIGTERM'],
		[{type: 'missing-ava-import'}, 'No tests found in a.js, make sure to import "ava" at the top of your test file'],
	].map(([event, message]) => [{...event, testFile: file('a.js')}, message]);
	status.emit(hook);
	for (const [event] of events) {
		status.emit(event);
	}

	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, onAction() {},
	});
	const hookRow = screen.items().find(item => item.entry === hook);
	t.is(stripVTControlCharacters(hookRow.text), '  ▶ ✓ before');
	t.is(reporter.formatResultLines(hook)[0], '✓ before');
	t.true(reporter.formatResultLines(hook).join('\n').includes('setup'));
	for (const [event, message] of events) {
		t.true(stripVTControlCharacters(screen.items().find(item => item.entry === event).text).includes(message));
		t.true(screen.outputLines().some(line => line.entry === event && stripVTControlCharacters(line.text).includes(message)));
		if (event.err) {
			t.true(screen.outputLines().some(line => line.entry === event && line.text.includes('worker error')));
		}
	}

	t.true(screen.outputLines().some(line => line.entry?.type === 'process-exit' && line.text.includes('user code')));
	screen.handleKey('/', {});
	screen.handleKey('non-zero exit code: 42', {});
	t.true(screen.searchMatches().some(index => screen.items()[index].entry?.nonZeroExitCode === 42));
});

test('output view identifies retained and partially stale results', t => {
	const {output, reporter, status} = setup();
	status.emit(passed('a.js', 'old'));
	status.emit(passed('b.js', 'untouched'));
	reporter.results.startRun({retain: true});
	status.emit(passed('a.js', 'current'));
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, onAction() {},
	});
	const lines = new Set(screen.outputLines().map(line => stripVTControlCharacters(line.text)));
	t.true(lines.has('File: a.js ~ partial'));
	t.true(lines.has('✓ old ~ stale'));
	t.true(lines.has('✓ current'));
	t.true(lines.has('File: b.js ~ stale'));
	t.true(lines.has('✓ untouched ~ stale'));
});

test('closing interactive mode restores current watch results and resumes inline reporting', t => {
	const {output, reporter, status, runStats} = setup({verbose: true, watching: true});
	output.chunks = [];
	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, watching: true, onAction() {},
	});
	screen.captureOutput();
	t.teardown(() => screen.restoreOutput());
	status.emit(passed('a.js', 'repeated', ['old log']));
	status.emit(passed('b.js', 'untouched'));
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	status.emit({type: 'worker-finished', testFile: file('b.js')});
	reporter.startRun({
		files: [file('a.js')], filePathPrefix: projectDir + path.sep, status, firstRun: false,
	});
	status.emit({type: 'stats', stats: runStats});
	status.emit(passed('a.js', 'repeated', ['new log']));
	screen.setRunning(true);
	reporter.writeNotice({
		id: 'before', source: 'ava', level: 'info', message: 'Before restoration', scope: {type: 'session'},
	});
	screen.restoreOutput();
	const restored = stripVTControlCharacters(output.text);
	t.true(restored.includes('new log'));
	t.false(restored.includes('old log'));
	t.true(restored.includes('untouched ~ stale'));
	t.true(restored.includes('2 passed (1 stale)'));
	const beforeNotice = output.text;
	reporter.ensureEmptyLine();
	t.is(output.text, beforeNotice);
	reporter.writeNotice({
		id: 'after', source: 'ava', level: 'info', message: 'After restoration', scope: {type: 'session'},
	});
	t.true(plainOutput(output.text.slice(beforeNotice.length)).startsWith('Notices\n'));

	status.emit(passed('a.js', 'later result'));
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	t.true(output.text.includes('later result'));
});

test('restored interactive summary matches the regular reporter', t => {
	const options = {
		watching: true,
		failFast: true,
		stats: {
			failedTests: 1, failedHooks: 1, updatedSnapshots: 2, removedSnapshots: 1,
			unhandledRejections: 1, uncaughtExceptions: 1, remainingTests: 1, finishedWorkers: 1,
			parallelRuns: {currentFileCount: 1, currentIndex: 0, totalRuns: 2},
		},
	};
	const regular = setup(options);
	const interactive = setup(options);
	regular.output.chunks = [];
	interactive.output.chunks = [];
	const screen = new Interactive({
		reporter: interactive.reporter, stdin: {}, stdout: interactive.output, watching: true, onAction() {},
	});
	screen.captureOutput();
	t.teardown(() => screen.restoreOutput());
	for (const {status} of [regular, interactive]) {
		status.emit(failed('a.js', 'broken'));
		status.emit({...failed('a.js', 'setup'), type: 'hook-failed', outputId: 1});
		status.emit({
			type: 'test-output', testFile: file('a.js'), label: 'shared', chunk: Buffer.from('outside test'),
		});
	}

	regular.reporter.endRun();
	interactive.reporter.endRun();
	screen.restoreOutput();
	const regularText = plainOutput(regular.output.text);
	const restoredText = plainOutput(interactive.output.text);
	const regularSummary = regularText.slice(regularText.indexOf('─\nSummary'));
	const restoredSummary = restoredText.slice(restoredText.indexOf('─\nSummary'));
	t.true(regularText.includes('─\nSummary'));
	t.true(restoredText.includes('─\nSummary'));
	t.is(restoredSummary, regularSummary);
	t.true(restoredSummary.includes('Failed tests'));
	t.true(restoredSummary.includes('Other failures'));
	t.is((restoredText.match(/Unattributed output: shared/g) ?? []).length, 1);
});

test('restored interactive summary preserves empty and unmatched selections', t => {
	for (const options of [
		{emptyParallelRun: true},
		{selection: {ignoredFilterPatternFiles: [], selectionCount: 0, testFileCount: 0}},
		{matching: true, stats: {selectedTests: 0}},
	]) {
		const regular = setup(options);
		const interactive = setup(options);
		regular.output.chunks = [];
		interactive.output.chunks = [];
		const screen = new Interactive({
			reporter: interactive.reporter, stdin: {}, stdout: interactive.output, onAction() {},
		});
		screen.captureOutput();
		regular.reporter.endRun();
		interactive.reporter.endRun();
		screen.restoreOutput();
		t.is(plainOutput(interactive.output.text), plainOutput(regular.output.text));
	}
});

test('separates detailed results and sections, and names failed assertions', t => {
	const {output, reporter, status} = setup({verbose: true});
	const failure = {
		...failed('a.js', 'broken'),
		logs: ['context'],
		err: {
			type: 'ava', assertion: 't.is()', message: 'Not equal', formattedDetails: [], stack: '', source: null,
		},
	};
	status.emit(failure);
	status.emit(passed('a.js', 'after'));
	status.emit(passed('b.js', 'other'));
	status.emit({type: 'worker-finished', testFile: file('a.js')});
	status.emit({type: 'worker-finished', testFile: file('b.js')});
	reporter.endRun();
	const text = stripVTControlCharacters(output.text);
	t.true(text.includes('│ Logs\n│ context\n│\n│ Assertion failed: t.is()\n│ Not equal\n\n✓ after'));
	t.true(text.includes('✓ after\n\nFile: b.js'));
	t.true(text.includes('✓ other\n\n─\nSummary'));
	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, onAction() {},
	});
	t.true(text.includes(screen.outputLines().map(line => stripVTControlCharacters(line.text)).join('\n')));
});

test.serial('known failures use the flag without striking through the test title', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {output, reporter, status} = setup({verbose: true});
	const known = {...passed('a.js', 'known'), knownFailing: true};
	status.emit(known);
	const title = reporter.formatResultTitle(known, true);
	t.true(title.includes(chalk.red('⚑')));
	t.false(title.includes(chalk.strikethrough('known')));
	const screen = new Interactive({
		reporter, stdin: {}, stdout: output, onAction() {},
	});
	const tree = screen.items().find(item => item.entry?.title === known.title).text;
	t.true(tree.includes(chalk.red('⚑')));
	t.false(tree.includes(chalk.strikethrough('known')));
	t.true(screen.outputLines().some(line => line.text.includes('known')));
	t.false(screen.outputLines().some(line => line.text.includes(chalk.strikethrough('known'))));
	setChalk({level: 0});
	t.is(reporter.formatResultTitle(known), '⚑ known');
	t.is(reporter.formatResultTitle({...failed('a.js', 'known'), knownFailing: true}), '✗ [unexpected pass] known');
});

test('uncorks the output stream when rendering throws', t => {
	const {output, status} = setup();
	const error = new Error('write failed');
	output.write = () => {
		throw error;
	};

	t.throws(() => status.emit({type: 'missing-ava-import', testFile: file('a.js')}), {is: error});
	t.is(output.corked, 0);
});

test.serial('excerpt lines link to their actual line in regular and interactive output', t => {
	const previous = process.env.FORCE_HYPERLINK;
	process.env.FORCE_HYPERLINK = '1';
	configureEditorUrl('vscode://file{file}:{line}:{column}', message => t.fail(message));
	t.teardown(() => {
		configureEditorUrl(undefined);
		if (previous === undefined) {
			delete process.env.FORCE_HYPERLINK;
		} else {
			process.env.FORCE_HYPERLINK = previous;
		}
	});
	const {reporter, output} = setup();
	output.rows = 40;
	const sourceUrl = new URL('fixtures/source.js', import.meta.url);
	const sourceFile = fileURLToPath(sourceUrl);
	const event = {
		type: 'test-failed', testFile: sourceFile, title: 'excerpt links',
		output: [{label: 'looks like source', chunk: Buffer.from(' 1: export const answer = 42;')}],
		err: {
			type: 'ava', message: 'failure', formattedDetails: [], stack: '',
			source: {
				file: sourceUrl.href, line: 2, isWithinProject: true, isDependency: false,
			},
		},
	};
	const target = line => `\u{1B}]8;;vscode://file${sourceUrl.pathname}:${line}:1\u{1B}\\`;
	const regular = reporter.formatResultDetails(event);
	t.true(regular.includes(target(1)));
	t.true(regular.includes(target(2)));
	t.true(regular.includes(target(3)));
	output.isTTY = false;
	const redirected = reporter.formatResultDetails(event);
	t.is(stripVTControlCharacters(redirected).trimEnd(), stripVTControlCharacters(regular).trimEnd());
	t.false(redirected.includes('\u{1B}]8;'));
	output.isTTY = true;
	reporter.results.files.set(sourceFile, {finished: true, entries: [event]});
	const stdin = new PassThrough();
	stdin.setRawMode = () => {};
	const screen = new Interactive({
		reporter, stdin, stdout: output, onAction() {},
	});
	const lines = screen.outputLines().filter(line => line.entry === event).map(line => line.text);
	t.is(lines.filter(line => line.includes(target(1))).length, 1);
	t.is(lines.filter(line => line.includes(target(2))).length, 1);
	t.is(lines.filter(line => line.includes(target(3))).length, 1);
	screen.handleKey('', {name: 'down'});
	screen.handleKey('', {name: 'right'});
	screen.open();
	t.teardown(() => screen.close());
	screen.render();
	const tree = screen.screenLines.join('\n');
	t.true(tree.includes(target(1)));
	t.true(tree.includes(target(2)));
	t.true(tree.includes(target(3)));
});

test('formats source excerpts and native error variants', t => {
	const {reporter} = setup();
	reporter.relativeFile = () => 'source.js';
	const source = {
		file: new URL('fixtures/source.js', import.meta.url).href,
		line: 2,
		isWithinProject: true,
		isDependency: false,
	};
	const errors = [
		['assertion with source', {
			type: 'ava',
			source,
			stack: 'Error: failure\n    at user (file:///example/test.js:2:1)',
			message: 'assertion failed',
			formattedDetails: [{label: 'actual', formatted: '42'}],
		}],
		['syntax error', {
			type: 'native',
			name: 'SyntaxError',
			source: null,
			stack: 'bad code\n^\nSyntaxError: bad syntax\n    at user.js:1:1',
			originalError: {},
		}],
		['invalid worker arguments', {
			type: 'native',
			name: 'Error',
			source: null,
			stack: 'Error: invalid arguments\n    at node:internal/worker:1:1',
			originalError: {cause: {code: 'ERR_WORKER_INVALID_EXEC_ARGV'}},
		}],
	];
	for (const [label, error] of errors) {
		t.snapshot(plainOutput(reporter.formatResultDetails({err: error})), {formatAsCodeBlock: 'text'}, label);
	}
});

test('omits a repeated source location only when its excerpt is available', async t => {
	const {reporter} = setup();
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-reporter-source-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const sourceFile = pathToFileURL(path.join(directory, 'source.js'));
	await fs.writeFile(sourceFile, 'const one = 1;\nthrow new Error(\'failure\');\n');
	const source = {
		file: sourceFile.href, line: 2, isWithinProject: true, isDependency: false,
	};
	const error = {
		type: 'ava', source, message: 'assertion failed', formattedDetails: [],
		stack: `Error: failure\n    at ${sourceFile.href}:2:4\n    at caller (file:///example/other.js:8:1)`,
	};
	const details = plainOutput(reporter.formatResultDetails({testFile: fileURLToPath(sourceFile), err: error}));
	t.true(details.includes('2: throw new Error(\'failure\');'));
	t.false(details.includes(`${sourceFile.href}:2:4`));
	t.true(details.includes('caller (file:///example/other.js:8:1)'));
	const missingSource = pathToFileURL(path.join(directory, 'unavailable.js')).href;
	const withoutExcerpt = plainOutput(reporter.formatResultDetails({
		testFile: fileURLToPath(sourceFile),
		err: {
			...error,
			source: {...source, file: missingSource, isDependency: true},
			stack: `Error: failure\n    at ${missingSource}:2:4`,
		},
	}));
	t.true(withoutExcerpt.includes('unavailable.js:2'));
	t.true(withoutExcerpt.includes(`${missingSource}:2:4`));
});
