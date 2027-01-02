/* eslint-disable max-lines -- there's a lot to test */
import {Buffer} from 'node:buffer';
import nodePath from 'node:path';
import process from 'node:process';
import {PassThrough, Writable} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import figures from 'figures';
import sinon from 'sinon';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import Notices from '../../lib/notices.js';
import Interactive, {failingFiles} from '../../lib/reporter/interactive.js';
import Reporter from '../../lib/reporter/reporter.js';
import {outputTailLimit} from '../../lib/reporter/result-model.js';

function setup({matchesFilter, reportOutput = new PassThrough(), workerOutput = new PassThrough(), debug = false} = {}) {
	const pass = {type: 'test-passed', title: 'alpha'};
	const fail = {type: 'test-failed', title: 'beta', err: {message: 'failure'}};
	reportOutput.isTTY = true;
	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/', reportOutput, workerOutput, debug, notices: new Notices(), ci: false,
	});
	reporter.results.files.set('/one.js', {finished: true, entries: [pass, fail]});
	reporter.results.files.set('/two.js', {finished: true, stale: true, entries: [{type: 'test-passed', title: 'gamma'}]});
	reporter.relativeFile = file => file.slice(1);
	reporter.filePath = (file, style = value => value) => style(file.slice(1));
	reporter.formatResultDetails = () => Array.from({length: 20}, (_, index) => `detail ${index}`).join('\n');
	const formatResultLines = reporter.formatResultLines.bind(reporter);
	reporter.formatResultLines = (entry, shouldPrefixFile, onComponent) => entry.err || entry.logs?.length || entry.output?.length || entry.stack
		? formatResultLines(entry, shouldPrefixFile, onComponent)
		: [reporter.formatResultTitle(entry, shouldPrefixFile)];
	const stdin = new PassThrough();
	stdin.isRaw = false;
	stdin.setRawMode = raw => {
		stdin.isRaw = raw;
	};

	let output = '';
	const stdout = new Writable({
		write(chunk, encoding, callback) {
			output += chunk.toString();
			callback();
		},
	});
	stdout.columns = 80;
	stdout.rows = 10;
	const actions = [];
	const screen = new Interactive({
		reporter, stdin, stdout, watching: false, matchesFilter, onAction(action) {
			actions.push(action);
		},
	});
	return {
		screen, stdin, stdout, reporter, actions, output: () => output,
	};
}

function press(screen, text, key) {
	screen.handleKey(text, key);
	screen.render();
}

function select(screen, index) {
	press(screen, '', {name: 'home'});
	for (let position = 0; position < index; position++) {
		press(screen, '', {name: 'down'});
	}
}

function expanded(screen) {
	return new Set(screen.items({includeCollapsed: true}).filter(item => item.entry && stripVTControlCharacters(item.text).startsWith('  ▼')).map(item => item.entry));
}

function collapsed(screen) {
	return new Set(screen.items({includeCollapsed: true}).filter(item => !item.entry && stripVTControlCharacters(item.text).startsWith('▶')).map(item => item.file));
}

function toggle(screen, predicate, key) {
	const selected = screen.items()[screen.selected];
	select(screen, screen.items().findIndex(item => predicate(item)));
	press(screen, '', {name: key});
	const index = screen.items().findIndex(item => item.file === selected.file && item.entry === selected.entry);
	select(screen, Math.max(0, index));
}

function search(screen, query, isNavigating = false) {
	press(screen, '/', {});
	press(screen, '', {name: 'u', ctrl: true});
	press(screen, query, {});
	if (isNavigating) {
		press(screen, '', {name: 'return'});
	}
}

test('shows the byte-exact elided count for the unattributed output tail', t => {
	const {screen, reporter} = setup();
	reporter.results.observe({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.alloc(outputTailLimit + 7, 0x61)});
	const lines = screen.outputLines().map(line => line.text);
	t.true(lines.some(line => line.includes('7 preceding bytes omitted')));
	t.true(lines.some(line => line.includes('--write-worker-stdout')));
	t.is(lines.at(-1).length, outputTailLimit);
});

test.serial('links file rows and output headings without linking test output', t => {
	const previous = process.env.FORCE_HYPERLINK;
	process.env.FORCE_HYPERLINK = '1';
	t.teardown(() => {
		if (previous === undefined) {
			delete process.env.FORCE_HYPERLINK;
		} else {
			process.env.FORCE_HYPERLINK = previous;
		}
	});
	const {screen, stdout, output, reporter} = setup();
	stdout.isTTY = true;
	const stackUrl = pathToFileURL(nodePath.resolve('relative-stack.js')).href;
	const failed = reporter.results.files.get('/one.js').entries[1];
	failed.err.stack = `Error: failure\n    at ${stackUrl}:4:4`;
	reporter.formatResultDetails = () => 'Stack\n› relative-stack.js:4:4\nLogs\n› unrelated.js:4:4';
	screen.open();
	const fileUrl = pathToFileURL('/one.js').href;
	t.true(output().includes(`\u{1B}]8;;${fileUrl}`));
	const heading = screen.outputLines().find(line => line.file === '/one.js' && !line.entry);
	t.true(heading.text.includes(`\u{1B}]8;;${fileUrl}`));
	const details = screen.outputLines().filter(line => line.entry === failed).map(line => line.text).join('\n');
	t.true(details.includes(`\u{1B}]8;;${stackUrl}\u{1B}\\relative-stack.js:4:4`));
	t.false(details.includes('\u{1B}\\unrelated.js:4:4'));
	screen.close();
});

test('navigates, expands, scrolls and searches retained results', t => {
	const {screen, stdin, output} = setup();
	screen.open();
	t.is(stdin.isRaw, true);
	press(screen, ']', {});
	t.is(screen.items()[screen.selected].entry.title, 'beta');
	t.true(expanded(screen).has(screen.items()[screen.selected].entry));
	press(screen, '', {name: 'return'});
	t.false(expanded(screen).has(screen.items()[screen.selected].entry));
	press(screen, '', {name: 'return'});
	t.true(output().includes('detail 0'));
	press(screen, '', {name: 'pagedown'});
	t.true(output().includes('detail 6'));
	press(screen, '/', {});
	for (const character of 'gamma') {
		press(screen, character, {});
	}

	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	press(screen, '', {name: 'escape'});
	t.is(screen.query, '');
	t.true(output().includes(' ~'));
	press(screen, '', {name: 'end'});
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	press(screen, '', {name: 'home'});
	t.is(screen.selected, 0);
	press(screen, '', {name: 'left'});
	t.is(screen.items().length, 3);
	press(screen, '', {name: 'right'});
	t.is(screen.items().length, 5);
	screen.close();
	t.is(stdin.isRaw, false);
	t.true(output().includes('\u{1B}[?1049l'));
});

test('ignores removed shortcuts without consuming subsequent commands', t => {
	const {screen, actions} = setup();
	select(screen, 2);
	for (const searching of [false, true]) {
		if (searching) {
			search(screen, 'a', true);
		}

		const {selected} = screen;
		for (const key of ['g', 'G', 'j', 'k', 'h', 'l', 'B']) {
			press(screen, key, {});
			t.is(screen.selected, selected);
		}
	}

	press(screen, '', {name: 'escape'});
	select(screen, 2);
	press(screen, 'z', {});
	press(screen, '', {name: 'down'});
	t.is(screen.selected, 3);
	press(screen, 'z', {});
	press(screen, 'o', {});
	t.true(screen.showOutput);
	press(screen, 'z', {});
	press(screen, 'R', {});
	t.deepEqual(actions, [{type: 'rerun-selection', file: '/two.js', title: undefined}]);
});

test('dispatches ecosystem-aligned filters and rerun commands', t => {
	const {screen, actions, reporter} = setup();
	press(screen, 'p', {});
	for (const character of 'one') {
		press(screen, character, {});
	}

	press(screen, '', {name: 'return'});
	press(screen, 't', {});
	press(screen, '*', {});
	press(screen, '', {name: 'return'});
	for (const key of ['r', 'f', 'a', 'w', 'u']) {
		press(screen, key, {});
	}

	press(screen, '', {name: 'return'});
	t.deepEqual(actions, [
		{type: 'file-filter', value: 'one'},
		{type: 'title-filter', value: '*'},
		...['rerun', 'rerun-failures', 'run-all', 'watch'].map(type => ({type, file: '/one.js', title: undefined})),
		{type: 'update-snapshots'},
	]);
	t.deepEqual(failingFiles(reporter.results), ['/one.js']);
	const hook = {type: 'hook-failed', title: 'beforeEach hook for alpha'};
	reporter.results.files.get('/one.js').entries.push(hook);
	select(screen, screen.items().findIndex(item => item.entry === hook));
	press(screen, 'R', {});
	t.is(actions.length, 7);
	t.is(screen.message, 'Select a test or its file to rerun');
	select(screen, 0);
	press(screen, 'R', {});
	select(screen, 1);
	press(screen, 'R', {});
	t.deepEqual(actions.slice(-2), [
		{type: 'rerun-selection', file: '/one.js', title: undefined},
		{type: 'rerun-selection', file: '/one.js', title: 'alpha'},
	]);
});

test.serial('snapshot confirmation highlights its action, scope, and keys', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, stdout, actions} = setup();
	stdout.columns = 160;
	screen.open();
	t.teardown(() => screen.close());
	for (const filter of ['one.js --match=*slow*', '']) {
		screen.updateFilters(filter, {'file-filter': '', 'title-filter': ''});
		press(screen, 'u', {});
		const scope = filter || 'all tests';
		t.is(stripVTControlCharacters(screen.confirmation), `Update snapshots for ${scope}? Enter confirm · any other key cancel`);
		t.true(screen.confirmation.includes(chalk.yellow.bold('Update snapshots')));
		t.true(screen.confirmation.includes(chalk.cyan.bold(scope)));
		t.true(screen.confirmation.includes(chalk.cyan.bold('Enter')));
		t.true(screen.screenLines.includes(screen.confirmation));
		press(screen, '', {name: 'return'});
	}

	t.deepEqual(actions, [{type: 'update-snapshots'}, {type: 'update-snapshots'}]);
	press(screen, 'u', {});
	press(screen, '', {name: 'escape'});
	t.is(screen.confirmation, undefined);
	t.is(actions.length, 2);
});

test.serial('snapshot confirmation stays readable and sanitizes scope without color', t => {
	setChalk({level: 0});
	const {screen, stdout, actions} = setup();
	stdout.columns = 160;
	screen.updateFilters('one\u{1B}[2J.js', {'file-filter': '', 'title-filter': ''});
	screen.open();
	t.teardown(() => screen.close());
	press(screen, 'u', {});
	t.is(screen.confirmation, 'Update snapshots for one.js? Enter confirm · any other key cancel');
	t.true(screen.screenLines.includes(screen.confirmation));
	press(screen, 'y', {});
	t.is(screen.confirmation, undefined);
	t.deepEqual(actions, []);
});

test('copy commands target the selected result and do not override input modes', t => {
	const {screen, actions, reporter} = setup();
	select(screen, 2);
	press(screen, 'y', {});
	press(screen, 'Y', {});
	t.deepEqual(actions, [
		{type: 'copy-selection', file: '/one.js', entry: reporter.results.files.get('/one.js').entries[1]},
		{type: 'copy-failures', file: '/one.js', entry: reporter.results.files.get('/one.js').entries[1]},
	]);
	press(screen, 't', {});
	press(screen, 'y', {});
	t.is(screen.input, 'y');
	t.is(actions.length, 2);
	press(screen, '', {name: 'escape'});
	press(screen, 'o', {});
	press(screen, 'K', {});
	t.is(actions.at(-1).type, 'clear');
	const count = actions.length;
	press(screen, 'C', {});
	t.is(actions.length, count);
	press(screen, 'Y', {});
	t.is(actions.at(-1).type, 'copy-failures');
	const help = stripVTControlCharacters(screen.helpLines(100).join('\n'));
	t.true(help.includes('Copy all failures'));
	t.false(help.includes('Copy all failures and rerun command'));
});

test('debugs the selected test or file and rejects skipped tests', t => {
	const {screen, actions, reporter} = setup();
	press(screen, 'd', {});
	select(screen, 1);
	press(screen, 'd', {});
	const skipped = {type: 'selected-test', title: 'skipped', skip: true};
	const todo = {type: 'selected-test', title: 'todo', todo: true};
	reporter.results.files.get('/one.js').entries.push(skipped, todo);
	for (const entry of [skipped, todo]) {
		select(screen, screen.items().findIndex(item => item.entry === entry));
		press(screen, 'd', {});
		t.is(screen.message, 'Skipped and todo tests cannot be debugged');
	}

	t.deepEqual(actions, [
		{type: 'debug', file: '/one.js', title: undefined},
		{type: 'debug', file: '/one.js', title: 'alpha'},
	]);
});

test('explains which command is unavailable during a run', t => {
	const {screen, actions} = setup();
	screen.setRunning(true);
	for (const [key, message] of [
		['r', 'Run already in progress'],
		['f', 'Rerunning failures is available after this run'],
		['u', 'Updating snapshots is available after this run'],
		['K', 'Clearing results is available after this run'],
		['d', 'Debugging is available after this run'],
		['R', 'Rerunning the selection is available after this run'],
	]) {
		press(screen, key, {});
		t.is(screen.message, message);
	}

	t.is(actions.length, 0);
});

test('highlights unavailable actions without relying on color', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.setRunning(true);
	screen.open();
	t.teardown(() => screen.close());
	press(screen, 'u', {});
	const warning = '! Updating snapshots is available after this run';
	t.true(screen.screenLines.includes(chalk.yellow.bold(warning)));
	setChalk({level: 0});
	screen.render();
	t.true(screen.screenLines.includes(warning));
	search(screen, '', true);
	screen.render();
	t.true(screen.screenLines.includes(warning));
	press(screen, '', {name: 'escape'});
	screen.setMessage('Debugger attached');
	screen.render();
	t.true(screen.screenLines.includes('Debugger attached'));
	t.false(screen.screenLines.some(line => line.includes('! Debugger attached')));
});

test('colors results and retains safe detail styling without terminal controls', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, reporter, output} = setup();
	reporter.formatResultDetails = () => '\u{1B}[31mred\u{1B}[39m\u{1B}[2J';
	screen.open();
	t.teardown(() => screen.close());
	press(screen, ']', {});
	press(screen, '', {name: 'return'});
	t.true(output().includes('\u{1B}[32m✓\u{1B}[39m'));
	t.true(output().includes('\u{1B}[31m✗\u{1B}[39m'));
	t.true(output().includes('\u{1B}[31mred\u{1B}[39m'));
	t.false(output().includes('\u{1B}[31mred\u{1B}[39m\u{1B}[2J'));
});

test('does not preserve detail colors when color is disabled', t => {
	setChalk({level: 0});
	const {screen, reporter, output} = setup();
	reporter.formatResultDetails = () => '\u{1B}[31mred\u{1B}[39m';
	screen.open();
	t.teardown(() => screen.close());
	press(screen, ']', {});
	press(screen, '', {name: 'return'});
	t.true(output().includes('red'));
	t.false(output().includes('\u{1B}[31m'));
});

test('keeps the live view interactive and restores its results', t => {
	const reportOutput = new PassThrough();
	const workerOutput = new PassThrough();
	workerOutput.isTTY = true;
	const {screen, reporter, stdin} = setup({reportOutput, workerOutput, debug: true});
	let report = '';
	let std = '';
	reportOutput.on('data', chunk => {
		report += chunk.toString();
	});
	workerOutput.on('data', chunk => {
		std += chunk.toString();
	});
	screen.setRunning(true);
	screen.open();
	t.teardown(() => screen.close());
	reporter.writeLine('report output');
	reporter.consumeStateChange({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.from('worker output\n')});
	press(screen, ']', {});
	t.is(screen.items()[screen.selected].entry.title, 'beta');
	t.is(report, '');
	t.is(std, '');
	press(screen, 'o', {});
	t.true(screen.showOutput);
	screen.close();
	t.true(report.includes('File: one.js'));
	t.true(report.includes('alpha'));
	t.true(report.includes('beta'));
	t.true(report.includes('gamma'));
	t.false(report.includes('report output'));
	t.is(std, 'worker output\n');
	t.false(stdin.isRaw);
});

test('restores only the retained worker output', t => {
	const reportOutput = new PassThrough();
	const workerOutput = new PassThrough();
	workerOutput.isTTY = true;
	const {screen, reporter} = setup({reportOutput, workerOutput});
	reporter.results.clear();
	let report = '';
	let std = '';
	reportOutput.on('data', chunk => {
		report += chunk;
	});
	workerOutput.on('data', chunk => {
		std += chunk.toString();
	});
	screen.open();
	t.teardown(() => screen.close());
	const chunks = [Buffer.alloc(outputTailLimit + 10, 0x61), Buffer.from('stderr\n')];
	for (const chunk of chunks) {
		reporter.consumeStateChange({type: 'worker-stdout', testFile: '/one.js', chunk});
	}

	t.is(std, '');
	screen.close();
	t.is(std, '');
	t.true(report.includes('a'.repeat(outputTailLimit - 7) + 'stderr\n'));
	t.true(report.includes('17 preceding bytes omitted'));
});

test('replays only the latest captured debug output after leaving interactive mode', t => {
	const workerOutput = new PassThrough();
	workerOutput.isTTY = true;
	const {screen, reporter} = setup({workerOutput, debug: true});
	let output = '';
	workerOutput.on('data', chunk => {
		output += chunk.toString();
	});

	screen.open();
	t.teardown(() => screen.close());
	reporter.consumeStateChange({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.alloc(outputTailLimit, 0x61)});
	reporter.consumeStateChange({type: 'worker-stderr', testFile: '/one.js', chunk: Buffer.from('end')});
	t.is(output, '');
	screen.close();
	t.is(output, 'a'.repeat(outputTailLimit - 3) + 'end');
	reporter.consumeStateChange({type: 'worker-stderr', testFile: '/one.js', chunk: Buffer.from(' live')});
	t.true(output.endsWith('end live'));
});

test('restores current results rather than earlier formatted output', t => {
	const reportOutput = new PassThrough();
	const {screen, reporter} = setup({reportOutput});
	reporter.results.clear();
	let restored = '';
	reportOutput.on('data', chunk => {
		restored += chunk.toString();
	});
	screen.open();
	t.teardown(() => screen.close());
	reporter.results.startRun({retain: false});
	reporter.results.observe({type: 'test-passed', testFile: '/one.js', title: 'old result'});
	reporter.writeLine('old report');
	reporter.results.startRun({retain: false});
	reporter.results.observe({type: 'test-passed', testFile: '/two.js', title: 'current result'});
	reporter.writeLine('current formatted report');
	screen.close();
	t.true(restored.includes('current result'));
	t.true(restored.includes('1 passed'));
	t.false(restored.includes('old result'));
	t.false(restored.includes('old report'));
	t.false(restored.includes('current formatted report'));
});

test('restores logs from tests still running when interactive mode closes', t => {
	const reportOutput = new PassThrough();
	const {screen, reporter} = setup({reportOutput});
	reporter.results.clear();
	reporter.results.observe({type: 'selected-test', testFile: '/one.js', title: 'pending test'});
	reporter.formatResultDetails = entry => entry.logs?.join('\n') ?? '';
	let report = '';
	reportOutput.on('data', chunk => {
		report += chunk;
	});
	screen.setRunning(true);
	screen.setRunStatus({pendingTestsLogs: new Map([['/one.js', new Map([['pending test', ['pending log']]])]])});
	screen.open();
	screen.close();
	t.true(report.includes('pending test'));
	t.true(report.includes('pending log'));
});

test('restores pending worker output without duplicating output already retained on stderr', t => {
	for (const alreadyWritten of [false, true]) {
		const reportOutput = new PassThrough();
		const workerOutput = new PassThrough();
		workerOutput.isTTY = true;
		const {screen, reporter} = setup({reportOutput, workerOutput, debug: true});
		reporter.results.clear();
		if (!alreadyWritten) {
			reporter.results.observe({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.from('worker marker\n')});
		}

		let report = '';
		let std = '';
		reportOutput.on('data', chunk => {
			report += chunk;
		});
		workerOutput.on('data', chunk => {
			std += chunk;
		});
		screen.open();
		if (alreadyWritten) {
			reporter.consumeStateChange({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.from('worker marker\n')});
		}

		screen.close();
		t.is((report.match(/worker marker/g) ?? []).length, Number(!alreadyWritten));
		t.is((std.match(/worker marker/g) ?? []).length, Number(alreadyWritten));
	}
});

test('preserves scroll position when output arrives and keeps redirected stderr live', t => {
	const reportOutput = new PassThrough();
	const workerOutput = new PassThrough();
	const {screen, reporter} = setup({reportOutput, workerOutput, debug: true});
	let stderr = '';
	workerOutput.on('data', chunk => {
		stderr += chunk.toString();
	});
	screen.open();
	t.teardown(() => screen.close());
	reporter.writeLine(Array.from({length: 20}, (_, index) => `line ${index}`).join('\n'));
	press(screen, 'o', {});
	press(screen, '', {name: 'pageup'});
	const offset = screen.outputOffset;
	reporter.writeLine('new output');
	t.is(screen.outputOffset, offset);
	reporter.consumeStateChange({type: 'worker-stderr', testFile: '/one.js', chunk: Buffer.from('redirected output')});
	t.is(stderr, 'redirected output');
	screen.close();
});

test('keeps the output viewport on the same result as earlier files grow', t => {
	const {screen, reporter} = setup();
	const first = reporter.results.files.get('/one.js');
	const second = reporter.results.files.get('/two.js');
	second.entries.push(...Array.from({length: 10}, (_, index) => ({type: 'test-passed', title: `later ${index}`})));
	screen.open();
	t.teardown(() => screen.close());
	select(screen, 4);
	screen.render();
	press(screen, 'o', {});
	press(screen, '', {name: 'down'});
	const before = screen.outputLines()[screen.outputOffset];
	t.true(before.entry === second.entries[1]);

	first.entries.push(...Array.from({length: 5}, (_, index) => ({type: 'test-passed', title: `new ${index}`})));
	screen.render();
	const after = screen.outputLines()[screen.outputOffset];
	t.is(after.entry, before.entry);
	t.is(after.text, before.text);

	press(screen, '', {name: 'down'});
	t.is(screen.outputLines()[screen.outputOffset].entry, second.entries[2]);
});

test('keeps the output viewport on the same detail when earlier details grow', t => {
	const {screen, reporter} = setup();
	const entry = reporter.results.files.get('/one.js').entries[1];
	entry.logs = ['first detail', 'second detail', ...Array.from({length: 10}, (_, index) => `later ${index}`)];
	reporter.formatResultLines = result => [result.title, ...result.logs ?? []];
	screen.open();
	t.teardown(() => screen.close());
	select(screen, 2);
	screen.render();
	press(screen, 'o', {});
	press(screen, '', {name: 'down'});
	press(screen, '', {name: 'down'});
	t.is(screen.outputLines()[screen.outputOffset].text, 'second detail');

	entry.logs.unshift('new detail');
	screen.render();
	t.is(screen.outputLines()[screen.outputOffset].text, 'second detail');
});

test('keeps the unattributed output in view as test results arrive', t => {
	const {screen, reporter} = setup();
	reporter.results.observe({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.from('worker first\nworker second\nworker third\nworker fourth\nworker fifth\nworker sixth\n')});
	screen.open();
	t.teardown(() => screen.close());
	press(screen, 'o', {});
	for (let index = 0; index < 5; index++) {
		press(screen, '', {name: 'pagedown'});
	}

	const before = screen.outputLines()[screen.outputOffset].text;
	t.true(before.includes('worker'));
	reporter.results.files.get('/one.js').entries.push({type: 'test-passed', title: 'new result'});
	screen.render();
	t.is(screen.outputLines()[screen.outputOffset].text, before);
});

test('search navigates details without hiding other results and can broaden scope', t => {
	const {screen} = setup({matchesFilter: file => file === '/one.js'});
	screen.updateFilters('one.js', {'file-filter': '', 'title-filter': ''});
	search(screen, 'gamma', true);
	t.deepEqual(screen.searchMatches(), []);
	press(screen, '', {name: 'tab'});
	t.false(screen.filteredSearch);
	t.deepEqual(screen.searchMatches(), [2]);
	screen.searchMove(1);
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	t.is(screen.items().length, 3);
	t.false(expanded(screen).has(screen.items()[screen.selected].entry));
});

test('search finds and opens results in collapsed files', t => {
	const {screen} = setup();
	toggle(screen, item => item.file === '/two.js' && !item.entry, 'left');
	press(screen, '/', {});
	for (const character of 'gamma') {
		press(screen, character, {});
	}

	t.false(collapsed(screen).has('/two.js'));
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
});

test.serial('search scopes collapse and dim nonmatches, then restore the tree', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, stdout, reporter} = setup({matchesFilter: (file, entry) => file === '/one.js' && (!entry || entry.title === 'alpha')});
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	const stale = reporter.results.files.get('/two.js').entries[0];
	stale.title = 'alpha stale';
	stdout.rows = 40;
	screen.updateFilters('one.js --match=alpha', {'file-filter': '', 'title-filter': ''});
	toggle(screen, item => item.entry === beta, 'right');
	toggle(screen, item => item.file === '/one.js' && !item.entry, 'left');
	screen.open();
	t.teardown(() => screen.close());
	press(screen, '/', {});
	for (const character of 'alpha') {
		press(screen, character, {});
	}

	t.false(collapsed(screen).has('/one.js'));
	t.true(collapsed(screen).has('/two.js'));
	let line = screen.screenLines.find(candidate => stripVTControlCharacters(candidate).includes('two.js'));
	t.true(line.includes(chalk.dim('▶ two.js ~ stale')));
	line = screen.screenLines.find(candidate => stripVTControlCharacters(candidate).includes('beta'));
	t.true(line.includes(chalk.dim('  ▼ ✗ beta')));
	t.true(screen.searchState().entries.has(alpha));
	t.false(screen.searchState().entries.has(stale));

	press(screen, '', {name: 'tab'});
	t.false(collapsed(screen).has('/two.js'));
	t.true(screen.searchState().entries.has(stale));
	t.true(screen.screenLines.some(candidate => candidate.includes(chalk.inverse('alpha'))));
	press(screen, '', {name: 'tab'});
	t.true(collapsed(screen).has('/two.js'));
	press(screen, '', {name: 'escape'});
	t.true(collapsed(screen).has('/one.js'));
	t.false(collapsed(screen).has('/two.js'));
	t.true(expanded(screen).has(beta));
});

test('search updates collapsed files when matching results arrive', t => {
	const {screen, reporter} = setup();
	press(screen, '/', {});
	for (const character of 'later') {
		press(screen, character, {});
	}

	t.true(collapsed(screen).has('/two.js'));
	reporter.results.files.get('/two.js').entries.push({type: 'selected-test', title: 'later'});
	screen.observe({type: 'selected-test', testFile: '/two.js', title: 'later'});
	t.false(collapsed(screen).has('/two.js'));
});

test('tree level shortcuts collapse files, open files, and open test details', t => {
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	select(screen, 2);
	press(screen, '0', {});
	t.true(collapsed(screen).has('/one.js'));
	t.true(collapsed(screen).has('/two.js'));
	t.is(screen.items()[screen.selected].file, '/one.js');
	press(screen, '1', {});
	t.is(collapsed(screen).size, 0);
	t.false(expanded(screen).has(beta));
	press(screen, '2', {});
	t.true(expanded(screen).has(beta));
	t.false(expanded(screen).has(alpha));
	press(screen, '1', {});
	t.false(expanded(screen).has(beta));
	press(screen, '3', {});
	t.true(expanded(screen).has(beta));
	press(screen, '/', {});
	press(screen, '2', {});
	t.is(screen.input, '2');
	press(screen, '', {name: 'return'});
	press(screen, '0', {});
	screen.observe({type: 'selected-test', testFile: '/one.js', title: 'alpha'});
	t.true(collapsed(screen).has('/one.js'));
	press(screen, '', {name: 'escape'});
	t.true(collapsed(screen).has('/one.js'));
	t.true(collapsed(screen).has('/two.js'));
});

test('expanded details align with the disclosure arrow', t => {
	const {screen, stdout} = setup();
	stdout.rows = 30;
	screen.open();
	t.teardown(() => screen.close());
	press(screen, ']', {});
	const title = screen.screenLines.find(line => stripVTControlCharacters(line).includes('beta'));
	const detail = screen.screenLines.find(line => stripVTControlCharacters(line).includes('detail 0'));
	t.is(stripVTControlCharacters(title).indexOf('▼'), stripVTControlCharacters(detail).indexOf('│'));
});

test('expanded test blocks are separated from their title and the next item', t => {
	const {screen, stdout, reporter} = setup();
	reporter.formatResultDetails = () => 'first detail\nsecond detail';
	stdout.rows = 30;
	screen.open();
	t.teardown(() => screen.close());
	press(screen, ']', {});
	const lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	const title = lines.findIndex(line => line.includes('beta'));
	t.deepEqual(lines.slice(title + 1, title + 5), [
		'    │',
		'    │ first detail',
		'    │ second detail',
		'',
	]);
	t.true(lines[title + 5].includes('two.js'));
});

test('search navigation shortcuts respect matches, failures and scope', t => {
	const {screen, reporter} = setup({matchesFilter: file => file === '/one.js'});
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	const [gamma] = reporter.results.files.get('/two.js').entries;
	alpha.title = 'match passing';
	beta.title = 'match failing';
	gamma.title = 'match stale failure';
	gamma.type = 'test-failed';
	gamma.err = {message: 'failure'};
	reporter.results.files.get('/one.js').entries.push({type: 'test-failed', title: 'other failure', err: {}});
	reporter.results.files.get('/one.js').entries.push({type: 'hook-failed', title: 'match hook', err: {}});
	screen.updateFilters('one.js', {'file-filter': '', 'title-filter': ''});
	press(screen, '/', {});
	for (const character of 'match') {
		press(screen, character, {});
	}

	press(screen, '', {name: 'return'});
	t.is(screen.items()[screen.selected].entry, alpha);
	press(screen, '}', {});
	t.is(screen.items()[screen.selected].entry, beta);
	press(screen, '{', {});
	t.is(screen.items()[screen.selected].entry, alpha);
	press(screen, ']', {});
	t.is(screen.items()[screen.selected].entry, beta);
	press(screen, ']', {});
	t.is(screen.items()[screen.selected].entry, beta);
	press(screen, '', {name: 'tab'});
	press(screen, ']', {});
	t.is(screen.items()[screen.selected].entry, gamma);
	press(screen, '[', {});
	t.is(screen.items()[screen.selected].entry, beta);
	press(screen, '}', {});
	t.is(screen.items()[screen.selected].entry.title, 'match hook');
	press(screen, '', {name: 'down'});
	t.is(screen.items()[screen.selected].entry, gamma);
});

test('Ctrl+u clears a search while editing or navigating', t => {
	const {screen} = setup();
	press(screen, '/', {});
	for (const character of 'gamma') {
		press(screen, character, {});
	}

	press(screen, '', {name: 'u', ctrl: true});
	t.is(screen.input, '');
	t.is(screen.query, '');
	t.is(screen.mode, 'search');
	t.is(collapsed(screen).size, 0);
	press(screen, 'b', {});
	press(screen, '', {name: 'return'});
	t.true(screen.searching);
	press(screen, '', {name: 'u', ctrl: true});
	t.is(screen.mode, 'search');
	t.is(screen.input, '');
	t.is(screen.query, '');
	press(screen, 'a', {});
	t.is(screen.query, 'a');
});

test('backspace removes whole graphemes from search and filters', t => {
	for (const command of ['/', 'p', 't']) {
		const {screen} = setup();
		press(screen, command, {});
		press(screen, 'a😺👩🏽‍💻e\u{301}', {});
		for (const expected of ['a😺👩🏽‍💻', 'a😺', 'a', '', '']) {
			press(screen, '', {name: 'backspace'});
			t.is(screen.input, expected);
			if (command === '/') {
				t.is(screen.query, expected);
			}
		}
	}
});

test('output jumps to retained selection and always includes successful results', t => {
	const {screen} = setup();
	select(screen, 2);
	press(screen, 'o', {});
	t.true(screen.showOutput);
	t.is(screen.outputLines()[screen.outputOffset].entry.title, 'beta');
	t.true(screen.outputLines().some(line => line.entry?.title === 'gamma'));
	press(screen, 'o', {});
	t.is(screen.selected, 2);
});

test('summary counts stale results and command hints fit narrow terminals', t => {
	const {screen} = setup();
	t.true(screen.summary(100).includes('2 passed (1 stale)'));
	t.true(screen.summary(15).includes('2✓(1~)'));
	const line = screen.commandLine(24);
	t.true(line.includes('?'));
	t.true(line.includes('q quit'));
	t.true(line.includes('w watch'));
	t.true(line.length <= 24);
	screen.setWatching(true);
	t.false(screen.commandLine(79).includes('quit watch'));
	t.true(screen.commandLine(79).includes('q quit'));
	t.is(screen.commandLine(5), '? · q');
});

test('jumping between tests and failures opens the destination and closes the previous test', t => {
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	const [gamma] = reporter.results.files.get('/two.js').entries;
	alpha.logs = ['context'];
	gamma.type = 'test-failed';
	gamma.err = {message: 'another failure'};
	press(screen, ']', {});
	t.true(expanded(screen).has(beta));
	toggle(screen, item => item.file === '/two.js' && !item.entry, 'left');
	press(screen, ']', {});
	t.is(screen.items()[screen.selected].entry, gamma);
	t.false(collapsed(screen).has('/two.js'));
	t.true(expanded(screen).has(gamma));
	t.false(expanded(screen).has(beta));
	press(screen, '[', {});
	t.is(screen.items()[screen.selected].entry, beta);
	t.false(expanded(screen).has(gamma));
	press(screen, '{', {});
	t.is(screen.items()[screen.selected].entry, alpha);
	t.true(expanded(screen).has(alpha));
	t.false(expanded(screen).has(beta));
	press(screen, '}', {});
	t.is(screen.items()[screen.selected].entry, beta);
	t.true(expanded(screen).has(beta));
	t.false(expanded(screen).has(alpha));
	press(screen, '', {name: 'right'});
	press(screen, '{', {});
	t.false(expanded(screen).has(beta));
});

test('tests without details have a square and cannot be expanded', t => {
	const {screen, reporter} = setup();
	const [alpha] = reporter.results.files.get('/one.js').entries;
	const item = screen.items().find(candidate => candidate.entry === alpha);
	t.false(/[▶▼]/.test(item.text));
	t.true(item.text.includes('■'));
	select(screen, 1);
	press(screen, '', {name: 'return'});
	t.false(expanded(screen).has(alpha));
	press(screen, '', {name: 'right'});
	t.false(expanded(screen).has(alpha));
	t.true(screen.items().find(candidate => candidate.entry?.title === 'beta').text.includes('▶'));
});

test('help is modal and Escape returns from help, output, and monitoring', t => {
	const {screen, actions} = setup();
	press(screen, 'o', {});
	press(screen, '?', {});
	for (const command of ['q', 'w', 'r', 'R', 'a', 'f', 'u', 'c', 'K', 'y', 'Y', 'd', 'p', 't', 'o', 's', 'F']) {
		press(screen, command, {});
	}

	press(screen, '', {name: 'down'});
	t.deepEqual(actions, []);
	t.true(screen.help);
	t.true(screen.showOutput);
	t.is(screen.selected, 0);
	press(screen, '', {name: 'escape'});
	t.false(screen.help);
	t.true(screen.showOutput);
	press(screen, '', {name: 'escape'});
	t.false(screen.showOutput);
	press(screen, 's', {});
	press(screen, '?', {});
	press(screen, '?', {});
	t.true(screen.showMonitor);
	press(screen, '', {name: 'escape'});
	t.false(screen.showMonitor);
});

test('colored help and command hints fit the terminal and prioritize watch', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, stdout} = setup();
	stdout.rows = 24;
	screen.open();
	t.teardown(() => screen.close());
	press(screen, '?', {});
	const current = screen.screenLines.join('\r\n');
	const lines = stripVTControlCharacters(current).split('\r\n');
	t.is(lines.length, 24);
	t.true(lines[0].startsWith('AVA Help'));
	t.true(lines[2].includes('Navigation'));
	t.true(lines[2].includes('Run'));
	t.true(lines.findIndex(line => line.includes('require a finished run')) < lines.findIndex(line => line.includes('Status')));
	t.true(stripVTControlCharacters(screen.helpLines(100).join('\n')).includes('⚑ known failure'));
	t.true(current.includes(chalk.cyan.bold('w')));
	t.true(current.includes(chalk.green('✓ passed')));
	t.true(current.includes(chalk.red('✗ failed')));
	t.true(lines.every(line => line.length <= 79));
	t.is(lines.at(-3), '─'.repeat(79));
	t.not(lines.at(-1), '');
	press(screen, '', {name: 'escape'});
	for (const width of [5, 16, 24, 40, 79]) {
		const line = stripVTControlCharacters(screen.commandLine(width));
		t.true(line.length <= width);
		if (width >= 9) {
			t.true(line.includes('w'));
		}
	}

	const commands = stripVTControlCharacters(screen.commandLine(100));
	t.true(commands.indexOf('w watch') < commands.indexOf('o output'));
	t.true(commands.includes('y copy'));
	t.false(commands.includes('Y'));
	stdout.columns = 40;
	press(screen, '?', {});
	screen.render();
	press(screen, '', {name: 'pagedown'});
	t.true(screen.helpOffset > 0);
	screen.setMessage('Queued rerun');
	screen.render();
	t.is(screen.screenLines.length, 24);
});

test('watch status is right-aligned and only its dot pulses while idle', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, output} = setup();
	screen.setWatching(true);
	screen.open();
	t.teardown(() => screen.close());
	const title = () => screen.screenLines[0];
	const dim = title();
	const previous = output().length;
	for (let frame = 0; frame < 4; frame++) {
		screen.render();
	}

	const bright = title();
	const update = output().slice(previous);
	t.false(screen.running);
	t.not(dim, bright);
	t.true(stripVTControlCharacters(bright).endsWith('● watching'));
	t.is(stripVTControlCharacters(bright).length, 79);
	t.true(dim.includes(chalk.hex('#E0C7C1')('watching')));
	t.true(bright.includes(chalk.hex('#E0C7C1')('watching')));
	t.true(update.startsWith('\u{1B}[1;1H'));
	t.is(update.split('\u{1B}[2J').length, 1);
	t.true(update.split('\u{1B}[2K').length >= 2);
});

test('title remains compact across terminal sizes', t => {
	const {screen, stdout} = setup();
	stdout.rows = 24;
	screen.open();
	t.teardown(() => screen.close());
	const title = screen.screenLines[0];
	press(screen, 'B', {});
	t.is(screen.screenLines[0], title);
	let lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Results'));
	t.is(lines[1], '─'.repeat(79));
	t.is(lines.length, 24);
	press(screen, '?', {});
	screen.render();
	lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Help'));
	t.is(lines[1], '─'.repeat(79));
	press(screen, '', {name: 'escape'});
	stdout.rows = 10;
	screen.render();
	lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Results'));
	t.is(lines[1], '─'.repeat(79));
	t.is(lines.length, 10);
	stdout.rows = 24;
	stdout.columns = 30;
	screen.render();
	lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Results'));
	t.is(lines[1], '─'.repeat(29));
	t.is(lines.length, 24);
});

test('incremental redraw clears shortened rows and fully redraws on resize', t => {
	const {screen, stdout, reporter, output} = setup();
	screen.open();
	t.teardown(() => screen.close());
	const initialLength = output().length;
	screen.render();
	t.is(output().length, initialLength);
	reporter.results.files.get('/one.js').entries[0].title = 'a';
	screen.render();
	const update = output().slice(initialLength);
	t.true(update.includes('\u{1B}[4;1H\u{1B}[2K'));
	const beforeResize = output().length;
	stdout.columns = 40;
	screen.render();
	t.true(output().slice(beforeResize).startsWith('\u{1B}[H\u{1B}[2J'));
	t.is(screen.screenLines.length, stdout.rows);
});

test('output and monitoring hints describe their views and watching can be stopped', t => {
	const {screen} = setup();
	screen.setWatching(true);
	press(screen, 'o', {});
	let hints = stripVTControlCharacters(screen.commandLine(79));
	t.true(hints.includes('w stop watching'));
	t.true(hints.includes('↑↓ scroll'));
	t.true(hints.includes('Esc results'));
	t.false(hints.includes('Enter expand'));
	t.false(hints.includes('/ search'));
	t.false(hints.includes('r rerun'));
	t.false(hints.includes('d debug'));
	t.false(hints.includes('K clear'));
	t.is(stripVTControlCharacters(screen.commandLine(5)), '? · q');
	press(screen, '/', {});
	press(screen, '', {name: 'return'});
	press(screen, ']', {});
	press(screen, '', {name: 'end'});
	press(screen, '', {name: 'd', ctrl: true});
	t.is(screen.mode, '');
	t.is(expanded(screen).size, 0);
	t.is(screen.selected, 0);
	press(screen, '', {name: 'down'});
	t.is(screen.outputOffset, 1);
	press(screen, '', {name: 'tab'});
	t.true(screen.filteredSearch);
	screen.setRunning(true);
	t.false(stripVTControlCharacters(screen.commandLine(150)).includes('run all next'));
	screen.setRunning(false);
	press(screen, 'o', {});
	press(screen, 's', {});
	hints = stripVTControlCharacters(screen.commandLine(150));
	t.true(hints.includes('s results'));
	t.false(hints.includes('Enter expand'));
	t.false(hints.includes('/ search'));
	t.true(stripVTControlCharacters(screen.helpLines(100).join('\n')).includes('Stop watching'));
});

test('debug view can be closed and reopened without disconnecting', t => {
	const {screen, stdout, actions} = setup();
	stdout.rows = 24;
	screen.observeDebug({
		type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:1234/target', pid: 12_345, pidAttach: true,
	});
	press(screen, '', {name: 'escape'});
	press(screen, 'o', {});
	press(screen, 'e', {});
	screen.open();
	t.teardown(() => screen.close());
	let hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Esc back'));
	t.true(hints.includes('d disconnect'));
	t.true(hints.includes('c continue'));
	t.false(hints.includes('Enter expand'));
	t.false(hints.includes('/ search'));
	t.false(hints.includes('w watch'));
	screen.setWatching(true);
	t.false(stripVTControlCharacters(screen.commandLine(100)).includes('w stop watching'));
	press(screen, 'w', {});
	t.deepEqual(actions, []);
	t.true(screen.screenLines.some(line => line.includes('Debug: Attach to Node Process')));
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).includes('Find and select PID 12345')));
	t.true(screen.screenLines.some(line => line.includes('chrome://inspect')));
	t.false(screen.screenLines.some(line => line.includes('Waiting for attachment · d disconnect')));
	press(screen, '/', {});
	t.is(screen.mode, '');
	press(screen, '?', {});
	press(screen, '', {name: 'escape'});
	t.true(screen.debugViewVisible);
	press(screen, '', {name: 'escape'});
	t.false(screen.debugViewVisible);
	t.true(screen.debugging);
	t.true(screen.showOutput);
	t.deepEqual(actions, []);
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('e endpoint'));
	t.true(hints.includes('↑↓ scroll'));
	t.true(hints.includes('w stop watching'));
	press(screen, 'o', {});
	press(screen, '/', {});
	press(screen, 'e', {name: 'e'});
	t.is(screen.input, 'e');
	t.false(screen.debugViewVisible);
	press(screen, '', {name: 'escape'});
	press(screen, 'e', {});
	t.true(screen.debugViewVisible);
	press(screen, '', {name: 'escape'});
	search(screen, 'preserved');
	screen.observeDebug({
		type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:1234/target', pid: 12_345, pidAttach: true,
	});
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('d disconnect'));
	press(screen, '?', {});
	t.true(screen.help);
	press(screen, '', {name: 'escape'});
	t.is(screen.input, 'preserved');
	press(screen, 'c', {});
	t.deepEqual(actions, [{type: 'continue-debug'}]);
	press(screen, 'd', {});
	t.deepEqual(actions, [{type: 'continue-debug'}, {type: 'debug'}]);
	screen.observeDebug({type: 'debug-attached'});
	t.false(screen.debugViewVisible);
	t.false(stripVTControlCharacters(screen.commandLine(100)).includes('e endpoint'));
});

test('debug guidance can be scrolled in a short terminal', t => {
	const {screen, stdout} = setup();
	stdout.rows = 10;
	screen.observeDebug({
		type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:1234/target', pid: 12_345, pidAttach: true,
	});
	screen.open();
	t.teardown(() => screen.close());
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).includes('Find and select PID 12345')));
	press(screen, '', {name: 'pagedown'});
	press(screen, '', {name: 'pagedown'});
	press(screen, '', {name: 'pagedown'});
	press(screen, '', {name: 'pagedown'});
	screen.render();
	t.true(screen.screenLines.some(line => line.includes('Waiting for attachment')));
});

test('debug instructions identify the selected test and its breakpoint', t => {
	const {screen, stdout} = setup();
	stdout.rows = 40;
	screen.prepareDebug('alpha');
	screen.observeDebug({type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target'});
	screen.open();
	t.teardown(() => screen.close());
	t.true(screen.screenLines.some(line => line.includes('Selected test')));
	t.true(screen.screenLines.some(line => line.includes('alpha')));
	t.true(screen.screenLines.some(line => line.includes('Pauses at the test callback after setup.')));
});

test('debug instructions show JetBrains and generic connection details for both ports', t => {
	const {screen, stdout} = setup();
	stdout.rows = 40;
	screen.open();
	t.teardown(() => screen.close());
	for (const port of ['9229', '9230']) {
		screen.observeDebug({type: 'debug-listening', inspectorUrl: `ws://127.0.0.1:${port}/target`});
		screen.render();
		const lines = new Set(screen.screenLines.map(line => stripVTControlCharacters(line)));
		t.true(lines.has('JetBrains and other debuggers'));
		t.true(lines.has('  JetBrains: Attach to Node.js/Chrome'));
		t.true(lines.has('  Host: 127.0.0.1'));
		t.true(lines.has(`  Port: ${port}`));
		t.true(lines.has('  Use an Attach to Node.js configuration'));
		t.true(lines.has(`  Host: 127.0.0.1  Port: ${port}`));
	}
});

test('generic debugger host and port remain accessible in a narrow terminal', t => {
	const {screen, stdout} = setup();
	stdout.rows = 10;
	stdout.columns = 28;
	screen.observeDebug({type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9230/target'});
	screen.open();
	t.teardown(() => screen.close());
	const seen = new Set();
	for (let page = 0; page < 20; page++) {
		screen.render();
		for (const line of screen.screenLines) {
			seen.add(stripVTControlCharacters(line));
		}

		press(screen, '', {name: 'pagedown'});
	}

	t.true(seen.has('  Host: 127.0.0.1'));
	t.true(seen.has('  Port: 9230'));
	t.true(seen.has('  Attach to Node.js/Chrome'));
});

test('debug instructions use distinct sections and color without exposing the inspector URL', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, stdout} = setup();
	stdout.rows = 24;
	screen.observeDebug({
		type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/private-target', pid: 12_345, title: 'AVA: example test', pidAttach: true,
	});
	screen.open();
	t.teardown(() => screen.close());
	const lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	const vscode = lines.indexOf('VS Code');
	const chrome = lines.indexOf('Chrome DevTools');
	t.not(vscode, -1);
	t.true(chrome > vscode);
	t.is(lines[chrome - 1], '');
	t.true(lines.some(line => line.includes('AVA: example test')));
	t.false(lines.some(line => line.includes('private-target')));
	t.not(screen.screenLines[vscode], lines[vscode]);
	t.not(screen.screenLines[chrome], lines[chrome]);
});

test('Chrome instructions offer the macOS shortcut without a broken terminal hyperlink', t => {
	const {screen, stdout, actions} = setup();
	stdout.rows = 24;
	screen.observeDebug({type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target'});
	const capability = sinon.stub(screen, 'canOpenChrome').get(() => true);
	t.teardown(() => capability.restore());
	screen.open();
	t.teardown(() => screen.close());
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('o open Chrome'));
	press(screen, 'o', {});
	t.deepEqual(actions, [{type: 'open-chrome'}]);
	for (const width of [80, 24]) {
		stdout.columns = width;
		screen.render();
		const line = screen.screenLines.find(candidate => stripVTControlCharacters(candidate).startsWith('  Or open chrome'));
		t.truthy(line);
		t.false(line.includes('\u{1B}]8;;'));
		t.true(stripVTControlCharacters(line).length <= width - 1);
	}

	capability.get(() => false);
	press(screen, 'o', {});
	t.deepEqual(actions, [{type: 'open-chrome'}]);
});

test('command hints reflect search entry, active search, and confirmation', t => {
	const {screen} = setup();
	screen.updateFilters('one.js', {'file-filter': '', 'title-filter': ''});
	press(screen, '/', {});
	let hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Enter search'));
	t.true(hints.includes('Esc exit search'));
	t.true(hints.includes('Ctrl+u clear search'));
	t.true(hints.includes('Tab scope'));
	t.false(hints.includes('q quit'));
	t.true(stripVTControlCharacters(screen.commandLine(24)).includes('Esc exit search'));
	press(screen, '', {name: 'return'});
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('↑↓ matches'));
	t.true(hints.includes('Esc exit search'));
	t.false(hints.includes('↑↓ move'));
	t.true(stripVTControlCharacters(screen.commandLine(24)).includes('Esc exit search'));
	press(screen, '', {name: 'escape'});
	press(screen, 'u', {});
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Enter confirm'));
	t.true(hints.includes('Esc cancel'));
	t.false(hints.includes('q quit'));
});

test.serial('search scope explains active filters and highlights shortcut keys', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, stdout} = setup();
	stdout.columns = 120;
	screen.open();
	t.teardown(() => screen.close());
	press(screen, '/', {});
	press(screen, 'all results', {});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: all results'));
	t.true(screen.screenLines.some(line => line.includes(chalk.cyan.bold('/all results'))));
	t.true(screen.screenLines.some(line => line.includes(chalk.dim(' · Scope: all results'))));
	t.false(stripVTControlCharacters(screen.commandLine(120)).includes('Tab scope'));
	screen.updateFilters('one.js', {'file-filter': '', 'title-filter': ''});
	screen.render();
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: current filters'));
	t.true(screen.commandLine(120).includes(chalk.cyan.bold('Tab')));
	press(screen, '', {name: 'tab'});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: all results'));
	press(screen, '', {name: 'return'});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: all results'));
	t.true(screen.commandLine(120).includes(chalk.cyan.bold('Esc')));
});

test.serial('search keeps its labeled scope visible beside long terms without color', t => {
	setChalk({level: 0});
	const {screen, stdout} = setup();
	stdout.columns = 25;
	screen.updateFilters('one.js', {'file-filter': '', 'title-filter': ''});
	screen.open();
	t.teardown(() => screen.close());
	press(screen, '/', {});
	press(screen, 'alpha\u{1B}[2J beta gamma', {});
	const footer = '/alph… · Scope: filtered';
	t.true(screen.screenLines.includes(footer));
	press(screen, '', {name: 'return'});
	t.true(screen.screenLines.includes(footer));
	press(screen, '', {name: 'tab'});
	const broadened = screen.screenLines.find(line => line.endsWith(' · Scope: all'));
	t.truthy(broadened);
	t.true(broadened.length <= 24);
	t.false(broadened.includes('\u{1B}'));
});

test('filter inputs stay visible in narrow terminals without control sequences', t => {
	const {screen, stdout} = setup();
	stdout.columns = 25;
	screen.updateFilters('bad\u{1B}[2Jname', {'file-filter': 'long-pattern-\u{1B}[2J-example.js', 'title-filter': ''});
	screen.open();
	t.teardown(() => screen.close());
	press(screen, 'p', {});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).startsWith('File: …')));
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).endsWith('example.js')));
	t.false(screen.screenLines.some(line => line.includes('\u{1B}[2J')));
});

test('filter inputs dim untouched values and the empty placeholder', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.updateFilters('', {'file-filter': 'one.js', 'title-filter': ''});
	screen.open();
	t.teardown(() => screen.close());
	press(screen, 'p', {});
	t.true(screen.screenLines.some(line => line.includes(chalk.gray('one.js'))));
	press(screen, '', {name: 'backspace'});
	t.true(screen.screenLines.some(line => line.includes('one.j') && !line.includes(chalk.gray('one.j'))));
	press(screen, '', {name: 'u', ctrl: true});
	t.true(screen.screenLines.some(line => line.includes(chalk.gray('(empty)'))));
	t.is(screen.input, '');
});

test('search highlights only matching text and file states stay subtle', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, reporter} = setup();
	reporter.results.files.get('/one.js').finished = false;
	search(screen, 'alpha', true);
	screen.open();
	t.teardown(() => screen.close());
	const file = stripVTControlCharacters(screen.items()[0].text);
	t.true(file.includes('◌ one.js'));
	t.false(file.includes('[incomplete]'));
	t.true(stripVTControlCharacters(screen.items()[3].text).includes('~ stale'));
	const result = screen.screenLines.find(line => line.includes('alpha'));
	t.true(result.includes(chalk.inverse('alpha')));
	t.false(result.includes(chalk.inverse('  ')));
});

test('search highlighting preserves styling boundaries and whole graphemes', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, stdout, reporter} = setup();
	stdout.rows = 24;
	reporter.formatResultDetails = () => `İ ${chalk.red('ab')}${chalk.blue('cd')} e\u{301}`;
	toggle(screen, item => item.entry === reporter.results.files.get('/one.js').entries[1], 'right');
	search(screen, 'bc', true);
	screen.open();
	t.teardown(() => screen.close());
	let detail = screen.screenLines.find(line => stripVTControlCharacters(line).includes('abcd'));
	t.true(detail.includes(chalk.inverse('b')));
	t.true(detail.includes(chalk.inverse('c')));
	press(screen, '', {name: 'escape'});
	search(screen, '\u{301}', true);
	screen.render();
	detail = screen.screenLines.find(line => stripVTControlCharacters(line).includes('abcd'));
	t.true(detail.includes(chalk.inverse('e\u{301}')));
});

test('monitoring colors supplied paths without retaining unsafe terminal controls', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.monitor('Detected change in tests/example.js\u{1B}[2J', ['tests/example.js']);
	press(screen, 's', {});
	screen.open();
	t.teardown(() => screen.close());
	const line = screen.screenLines.find(candidate => candidate.includes('Detected change'));
	t.true(line.includes(chalk.cyan('tests/example.js')));
	t.is(stripVTControlCharacters(line), 'Detected change in tests/example.js');
});

test('notice indicator clears on review while notices remain available', t => {
	const {screen, stdout, reporter} = setup();
	stdout.rows = 24;
	const stop = reporter.notices.subscribe(() => screen.noticesChanged());
	t.teardown(stop);
	reporter.notices.startRun(1);
	screen.open();
	t.teardown(() => screen.close());
	select(screen, 2);
	screen.render();
	const selected = screen.items()[screen.selected].entry;
	reporter.notices.publish({
		id: 'service', source: 'sample', level: 'warning', message: 'First line\nSecond line',
	});
	t.true(stripVTControlCharacters(screen.screenLines[1]).includes(`${figures.warning} Press n to review 1 notice`));
	reporter.notices.publish({
		id: 'run', source: 'sample', level: 'info', message: 'Run warning', scope: {type: 'run', runId: 1},
	});
	reporter.notices.publish({
		id: 'core', source: 'ava', level: 'error', message: 'Core notice',
	});
	t.is(screen.items()[screen.selected].entry, selected);
	t.true(stripVTControlCharacters(screen.screenLines[1]).includes('Press n to review 3 notices'));
	t.false(screen.screenLines.some(line => line.includes('First line')));
	t.true(screen.summary(100).includes('2 passed'));
	t.true(screen.summary(100).includes('1 failed'));
	press(screen, 'n', {});
	t.true(screen.showNotices);
	const lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.false(lines.some(line => line.includes('Press n to review')));
	t.is(lines.filter(line => line.includes('First line')).length, 1);
	t.true(lines.some(line => line.includes('Second line')));
	t.true(lines.some(line => line.includes('Run warning')));
	t.true(lines.some(line => line.includes(`${figures.warning} sample: First line`)));
	t.true(lines.some(line => line.includes(`${figures.info} sample: Run warning`)));
	t.true(lines.some(line => line.includes(`${figures.cross} Core notice`)));
	t.false(lines.some(line => line.includes('session ·') || line.includes('run ·') || line.includes('ava:')));
	t.is(reporter.notices.size, 3);
	press(screen, 'd', {});
	t.is(reporter.notices.size, 3);
	press(screen, '', {name: 'escape'});
	reporter.notices.startRun(2);
	reporter.notices.publish({
		id: 'run', source: 'sample', level: 'info', message: 'Run warning', scope: {type: 'run', runId: 2},
	});
	t.is(reporter.notices.unreadCount, 0);
	t.false(screen.outputLines().some(line => line.text.includes('Run warning')));
	t.false(screen.showNotices);
	t.is(screen.items()[screen.selected].entry, selected);
	press(screen, 'n', {});
	t.true(screen.screenLines.some(line => line.includes('Run warning')));
	press(screen, '', {name: 'escape'});
	reporter.notices.publish({
		id: 'run', source: 'sample', level: 'info', message: 'Changed warning', scope: {type: 'run', runId: 2},
	});
	t.true(stripVTControlCharacters(screen.screenLines[1]).includes('Press n to review 1 notice'));
	press(screen, 'n', {});
	t.true(screen.screenLines.some(line => line.includes('Changed warning')));
	t.is(reporter.notices.unreadCount, 0);
});

test('result search excludes notices while their dedicated view remains available', t => {
	const {screen, stdout, reporter} = setup();
	stdout.rows = 24;
	reporter.notices.publish({
		id: 'service', source: 'sample', level: 'info', message: 'Unexpected message',
	});
	screen.open();
	t.teardown(() => screen.close());
	press(screen, '/', {});
	t.true(screen.items({includeCollapsed: true}).every(item => item.file));
	press(screen, 'unexpected', {});
	t.deepEqual(screen.searchMatches(), []);
	t.false(screen.screenLines.some(line => line.includes('Unexpected message')));
	press(screen, '', {name: 'return'});
	t.deepEqual(screen.searchMatches(), []);
	press(screen, 'n', {});
	t.true(screen.showNotices);
	t.true(screen.screenLines.some(line => line.includes('Unexpected message')));
	t.is(reporter.notices.unreadCount, 0);
	press(screen, '', {name: 'escape'});
	t.false(screen.showNotices);
	t.is(screen.query, 'unexpected');
	t.false(screen.screenLines.some(line => line.includes('Unexpected message')));
	t.false(screen.outputLines().some(line => line.text.includes('Unexpected message')));
});

test('notices arriving during result search do not change matches or selection', t => {
	const {screen, reporter} = setup();
	const stop = reporter.notices.subscribe(() => screen.noticesChanged());
	t.teardown(stop);
	screen.open();
	t.teardown(() => screen.close());
	press(screen, '/', {});
	press(screen, 'alpha', {});
	const selected = screen.items()[screen.selected].entry;
	reporter.notices.publish({
		id: 'service', source: 'sample', level: 'info', message: 'alpha notice',
	});
	t.deepEqual(screen.searchMatches().map(index => screen.items()[index].entry), [selected]);
	t.is(screen.items()[screen.selected].entry, selected);
	t.true(screen.items({includeCollapsed: true}).every(item => item.file));
	t.false(screen.screenLines.some(line => line.includes('alpha notice')));
	t.is(reporter.notices.unreadCount, 1);
});

test('expanded notices wrap long lines without repeating or losing text', t => {
	const {screen, stdout, reporter} = setup();
	stdout.columns = 32;
	stdout.rows = 24;
	const message = 'Using configuration from /a/long/project/path/ava.config.js';
	reporter.notices.publish({
		id: 'config', source: 'ava', level: 'info', message,
	});
	press(screen, 'n', {});
	screen.open();
	t.teardown(() => screen.close());
	const details = screen.screenLines.map(line => stripVTControlCharacters(line))
		.filter(line => line.startsWith(`${figures.info} `) || line.startsWith('  '))
		.map(line => line.slice(2)).join('');
	t.is(details, message);
});

test.serial('notice styling survives wrapping and multiline output without leaking terminal controls', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, reporter} = setup();
	const path = '/a/long/👩‍💻/project/configuration.js';
	const styled = chalk.cyan(`${path}\nsecond line`);
	reporter.notices.publish({
		id: 'config', source: 'ava', level: 'info', message: `Using ${styled}\u{1B}[2J`,
	});
	const lines = screen.noticeLines(17, 100).slice(0, -1);
	const plain = lines.map(line => stripVTControlCharacters(line).slice(2)).join('');
	t.is(plain, `Using ${path}second line`);
	t.true(lines.filter(line => line.includes('\u{1B}[36m')).length >= 3);
	t.false(lines.some(line => line.includes('\u{1B}[2J')));
	setChalk({level: 0});
	t.false(screen.noticeLines(17, 100).some(line => line.includes('\u{1B}')));
});

test('completion buffer is paced, failures bypass it, and manual movement stops following', t => {
	const {screen, reporter} = setup();
	const pass = reporter.results.files.get('/one.js').entries[0];
	screen.observe({type: 'test-passed', testFile: '/one.js', title: 'alpha'});
	t.true(screen.items().find(item => item.entry === pass).text.includes('◌'));
	screen.reveal();
	t.false(screen.items().find(item => item.entry === pass).text.includes('◌'));
	t.is(screen.items()[screen.selected].entry, pass);
	press(screen, '', {name: 'down'});
	t.false(screen.following);
	screen.observe({type: 'test-failed', testFile: '/one.js', title: 'beta'});
	t.false(screen.items().some(item => item.entry && item.text.includes('◌')));
	press(screen, '', {name: 'escape'});
	t.true(screen.following);
});

test('Escape resumes following and closes only automatically expanded details', t => {
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	alpha.logs = ['context'];
	press(screen, '}', {});
	t.true(expanded(screen).has(alpha));
	press(screen, '}', {});
	t.false(expanded(screen).has(alpha));
	t.true(expanded(screen).has(beta));
	press(screen, '', {name: 'escape'});
	t.true(screen.following);
	t.false(expanded(screen).has(beta));
	press(screen, '{', {});
	press(screen, '', {name: 'right'});
	press(screen, '', {name: 'escape'});
	t.true(expanded(screen).has(alpha));
	t.true(screen.following);
});

test('summary includes known failures independently from passing tests', t => {
	const {screen, reporter} = setup();
	reporter.results.files.get('/one.js').entries.push({type: 'test-passed', title: 'known', knownFailing: true});
	t.is(stripVTControlCharacters(screen.summary(100)), '✦ 2 passed (1 stale) · 1 failed · 1 known failure');
});
