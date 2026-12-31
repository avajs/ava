import {Buffer} from 'node:buffer';
import nodePath from 'node:path';
import process from 'node:process';
import {PassThrough, Writable} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import figures from 'figures';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import Notices from '../../lib/notices.js';
import Interactive, {failingFiles} from '../../lib/reporter/interactive.js';
import Reporter from '../../lib/reporter/reporter.js';
import ResultModel, {outputTailLimit} from '../../lib/reporter/result-model.js';

function setup() {
	const pass = {type: 'test-passed', title: 'alpha'};
	const fail = {type: 'test-failed', title: 'beta', err: {message: 'failure'}};
	const reporter = {
		results: {
			files: new Map([
				['/one.js', {finished: true, entries: [pass, fail]}],
				['/two.js', {finished: true, stale: true, entries: [{type: 'test-passed', title: 'gamma'}]}],
			]),
			unattributedOutput: [],
		},
		relativeFile: file => file.slice(1),
		filePath: (file, style = value => value) => style(file.slice(1)),
		formatResultDetails: () => Array.from({length: 20}, (_, index) => `detail ${index}`).join('\n'),
		formatResultLines(entry, shouldPrefixFile, onComponent) {
			const formatter = {
				...this,
				formatDiagnosticMessage: Reporter.prototype.formatDiagnosticMessage,
				formatResultTitle: Reporter.prototype.formatResultTitle,
				formatResultDetails: event => event.err || event.logs?.length || event.output?.length || event.stack
					? this.formatResultDetails(event)
					: '',
			};
			return Reporter.prototype.formatResultLines.call(formatter, entry, shouldPrefixFile, onComponent);
		},
		formatFileResults: Reporter.prototype.formatFileResults,
		formatUnattributedOutput: Reporter.prototype.formatUnattributedOutput,
		lastLineIsEmpty: true,
		writeLine: Reporter.prototype.writeLine,
		ensureEmptyLine: Reporter.prototype.ensureEmptyLine,
		writeSummary: Reporter.prototype.writeSummary,
		writeFailureIndex: Reporter.prototype.writeFailureIndex,
		writeNotices: Reporter.prototype.writeNotices,
	};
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
		reporter, stdin, stdout, watching: false, onAction(action) {
			actions.push(action);
		},
	});
	return {
		screen, stdin, reporter, actions, output: () => output,
	};
}

test('shows the byte-exact elided count for the unattributed output tail', t => {
	const {screen, reporter} = setup();
	const results = new ResultModel();
	results.observe({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.alloc(outputTailLimit + 7, 0x61)});
	reporter.results = results;
	const lines = screen.outputLines().map(line => line.text);
	t.true(lines.some(line => line.includes('7 preceding bytes elided')));
	t.true(lines.some(line => line.includes('Rerun with redirected output')));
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
	const {screen, output, reporter} = setup();
	screen.stdout.isTTY = true;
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
	screen.onKeypress(']', {});
	t.is(screen.items()[screen.selected].entry.title, 'beta');
	t.true(screen.expanded.has(screen.items()[screen.selected].entry));
	screen.onKeypress('', {name: 'return'});
	t.false(screen.expanded.has(screen.items()[screen.selected].entry));
	screen.onKeypress('', {name: 'return'});
	t.true(output().includes('detail 0'));
	screen.onKeypress('', {name: 'pagedown'});
	t.true(output().includes('detail 6'));
	screen.onKeypress('/', {});
	for (const character of 'gamma') {
		screen.onKeypress(character, {});
	}

	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	screen.onKeypress('', {name: 'escape'});
	t.is(screen.query, '');
	t.true(output().includes(' ~'));
	screen.onKeypress('', {name: 'end'});
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	screen.onKeypress('', {name: 'home'});
	t.is(screen.selected, 0);
	screen.onKeypress('', {name: 'left'});
	t.is(screen.items().length, 3);
	screen.onKeypress('', {name: 'right'});
	t.is(screen.items().length, 5);
	screen.close();
	t.is(stdin.isRaw, false);
	t.true(output().includes('\u{1B}[?1049l'));
});

test('ignores removed shortcuts without consuming subsequent commands', t => {
	const {screen, actions} = setup();
	screen.selected = 2;
	for (const searching of [false, true]) {
		screen.searching = searching;
		screen.query = 'a';
		for (const key of ['g', 'G', 'j', 'k', 'h', 'l', 'B']) {
			screen.handleKey(key, {});
			t.is(screen.selected, 2);
			t.true(screen.following);
			t.is(screen.expanded.size, 0);
		}
	}

	screen.searching = false;
	screen.handleKey('z', {});
	screen.handleKey('', {name: 'down'});
	t.is(screen.selected, 3);
	screen.handleKey('z', {});
	screen.handleKey('o', {});
	t.true(screen.showOutput);
	screen.handleKey('z', {});
	screen.handleKey('R', {});
	t.deepEqual(actions, [{type: 'rerun-selection', file: '/two.js', title: undefined}]);
});

test('dispatches ecosystem-aligned filters and rerun commands', t => {
	const {screen, actions, reporter} = setup();
	screen.handleKey('p', {});
	for (const character of 'one') {
		screen.handleKey(character, {});
	}

	screen.handleKey('', {name: 'return'});
	screen.handleKey('t', {});
	screen.handleKey('*', {});
	screen.handleKey('', {name: 'return'});
	for (const key of ['r', 'f', 'a', 'w', 'u']) {
		screen.handleKey(key, {});
	}

	screen.handleKey('', {name: 'return'});
	t.deepEqual(actions, [
		{type: 'file-filter', value: 'one'},
		{type: 'title-filter', value: '*'},
		...['rerun', 'rerun-failures', 'run-all', 'watch'].map(type => ({type, file: '/one.js', title: undefined})),
		{type: 'update-snapshots'},
	]);
	t.deepEqual(failingFiles(reporter.results), ['/one.js']);
	const hook = {type: 'hook-failed', title: 'beforeEach hook for alpha'};
	reporter.results.files.get('/one.js').entries.push(hook);
	screen.selected = screen.items().findIndex(item => item.entry === hook);
	screen.handleKey('R', {});
	t.is(actions.length, 7);
	t.is(screen.message, 'Select a test or its file to rerun');
	screen.selected = 0;
	screen.handleKey('R', {});
	screen.selected = 1;
	screen.handleKey('R', {});
	t.deepEqual(actions.slice(-2), [
		{type: 'rerun-selection', file: '/one.js', title: undefined},
		{type: 'rerun-selection', file: '/one.js', title: 'alpha'},
	]);
});

test.serial('snapshot confirmation highlights its action, scope, and keys', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, actions} = setup();
	screen.stdout.columns = 160;
	screen.open();
	t.teardown(() => screen.close());
	for (const filter of ['one.js --match=*slow*', '']) {
		screen.filterLabel = filter;
		screen.onKeypress('u', {});
		const scope = filter || 'all tests';
		t.is(stripVTControlCharacters(screen.confirmation), `Update snapshots for ${scope}? Enter confirm · any other key cancel`);
		t.true(screen.confirmation.includes(chalk.yellow.bold('Update snapshots')));
		t.true(screen.confirmation.includes(chalk.cyan.bold(scope)));
		t.true(screen.confirmation.includes(chalk.cyan.bold('Enter')));
		t.true(screen.screenLines.includes(screen.confirmation));
		screen.onKeypress('', {name: 'return'});
	}

	t.deepEqual(actions, [{type: 'update-snapshots'}, {type: 'update-snapshots'}]);
	screen.onKeypress('u', {});
	screen.onKeypress('', {name: 'escape'});
	t.is(screen.confirmation, undefined);
	t.is(actions.length, 2);
});

test.serial('snapshot confirmation stays readable and sanitizes scope without color', t => {
	setChalk({level: 0});
	const {screen, actions} = setup();
	screen.stdout.columns = 160;
	screen.filterLabel = 'one\u{1B}[2J.js';
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('u', {});
	t.is(screen.confirmation, 'Update snapshots for one.js? Enter confirm · any other key cancel');
	t.true(screen.screenLines.includes(screen.confirmation));
	screen.onKeypress('y', {});
	t.is(screen.confirmation, undefined);
	t.deepEqual(actions, []);
});

test('copy commands target the selected result and do not override input modes', t => {
	const {screen, actions, reporter} = setup();
	screen.selected = 2;
	screen.handleKey('y', {});
	screen.handleKey('Y', {});
	t.deepEqual(actions, [
		{type: 'copy-selection', file: '/one.js', entry: reporter.results.files.get('/one.js').entries[1]},
		{type: 'copy-failures', file: '/one.js', entry: reporter.results.files.get('/one.js').entries[1]},
	]);
	screen.mode = 'title-filter';
	screen.input = '';
	screen.handleKey('y', {});
	t.is(screen.input, 'y');
	t.is(actions.length, 2);
	screen.mode = '';
	screen.showOutput = true;
	screen.handleKey('K', {});
	t.is(actions.at(-1).type, 'clear');
	const count = actions.length;
	screen.handleKey('C', {});
	t.is(actions.length, count);
	screen.handleKey('Y', {});
	t.is(actions.at(-1).type, 'copy-failures');
	const help = stripVTControlCharacters(screen.helpLines(100).join('\n'));
	t.true(help.includes('Copy all failures'));
	t.false(help.includes('Copy all failures and rerun command'));
});

test('debugs the selected test or file and rejects skipped tests', t => {
	const {screen, actions, reporter} = setup();
	screen.handleKey('d', {});
	screen.selected = 1;
	screen.handleKey('d', {});
	const skipped = {type: 'selected-test', title: 'skipped', skip: true};
	const todo = {type: 'selected-test', title: 'todo', todo: true};
	reporter.results.files.get('/one.js').entries.push(skipped, todo);
	for (const entry of [skipped, todo]) {
		screen.selected = screen.items().findIndex(item => item.entry === entry);
		screen.handleKey('d', {});
		t.is(screen.message, 'Skipped and todo tests cannot be debugged');
	}

	t.deepEqual(actions, [
		{type: 'debug', file: '/one.js', title: undefined},
		{type: 'debug', file: '/one.js', title: 'alpha'},
	]);
});

test('explains which command is unavailable during a run', t => {
	const {screen, actions} = setup();
	screen.running = true;
	for (const [key, message] of [
		['r', 'Run already in progress'],
		['f', 'Rerunning failures is available after this run'],
		['u', 'Updating snapshots is available after this run'],
		['K', 'Clearing results is available after this run'],
		['d', 'Debugging is available after this run'],
		['R', 'Rerunning the selection is available after this run'],
	]) {
		screen.handleKey(key, {});
		t.is(screen.message, message);
	}

	t.is(actions.length, 0);
});

test('highlights unavailable actions without relying on color', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.running = true;
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('u', {});
	const warning = '! Updating snapshots is available after this run';
	t.true(screen.screenLines.includes(chalk.yellow.bold(warning)));
	setChalk({level: 0});
	screen.render();
	t.true(screen.screenLines.includes(warning));
	screen.searching = true;
	screen.render();
	t.true(screen.screenLines.includes(warning));
	screen.searching = false;
	screen.message = 'Debugger attached';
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
	screen.onKeypress(']', {});
	screen.onKeypress('', {name: 'return'});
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
	screen.onKeypress(']', {});
	screen.onKeypress('', {name: 'return'});
	t.true(output().includes('red'));
	t.false(output().includes('\u{1B}[31m'));
});

test('keeps the live view interactive and restores its results', t => {
	const {screen, reporter, stdin} = setup();
	const reportStream = new PassThrough();
	const stdStream = new PassThrough();
	stdStream.isTTY = true;
	let report = '';
	let std = '';
	reportStream.on('data', chunk => {
		report += chunk.toString();
	});
	stdStream.on('data', chunk => {
		std += chunk.toString();
	});
	reporter.reportStream = reportStream;
	reporter.stdStream = stdStream;
	screen.running = true;
	screen.open();
	t.teardown(() => screen.close());
	reporter.reportStream.write('report output\n');
	reporter.stdStream.write('worker output\n');
	screen.onKeypress(']', {});
	t.is(screen.items()[screen.selected].entry.title, 'beta');
	t.is(report, '');
	t.is(std, '');
	screen.onKeypress('o', {});
	t.true(screen.showOutput);
	screen.close();
	t.true(report.includes('File: one.js'));
	t.true(report.includes('alpha'));
	t.true(report.includes('beta'));
	t.true(report.includes('gamma'));
	t.false(report.includes('report output'));
	t.is(std, 'worker output\n');
	t.is(reporter.reportStream, reportStream);
	t.is(reporter.stdStream, stdStream);
	t.false(stdin.isRaw);
});

test('restores only the retained worker output', t => {
	const {screen, reporter} = setup();
	reporter.results = new ResultModel();
	const reportStream = new PassThrough();
	const stdStream = new PassThrough();
	stdStream.isTTY = true;
	let report = '';
	let std = '';
	reportStream.on('data', chunk => {
		report += chunk;
	});
	stdStream.on('data', chunk => {
		std += chunk.toString();
	});
	reporter.reportStream = reportStream;
	reporter.stdStream = stdStream;
	screen.open();
	t.teardown(() => screen.close());
	const chunks = [Buffer.alloc(outputTailLimit + 10, 0x61), Buffer.from('stderr\n')];
	for (const chunk of chunks) {
		reporter.results.observe({type: 'worker-stdout', testFile: '/one.js', chunk});
		reporter.stdStream.write(chunk);
	}

	t.is(std, '');
	screen.close();
	t.is(std, 'a'.repeat(outputTailLimit - 7) + 'stderr\n');
	t.true(report.includes('17 preceding bytes elided'));
	t.false(report.includes('stderr'));
});

test('restores current results rather than earlier formatted output', t => {
	const {screen, reporter} = setup();
	reporter.results = new ResultModel();
	const reportStream = new PassThrough();
	let restored = '';
	reportStream.on('data', chunk => {
		restored += chunk.toString();
	});
	reporter.reportStream = reportStream;
	screen.open();
	t.teardown(() => screen.close());
	reporter.results.startRun({retain: false});
	reporter.results.observe({type: 'test-passed', testFile: '/one.js', title: 'old result'});
	reporter.reportStream.write('old report\n');
	reporter.results.startRun({retain: false});
	reporter.results.observe({type: 'test-passed', testFile: '/two.js', title: 'current result'});
	reporter.reportStream.write('current formatted report\n');
	screen.close();
	t.true(restored.includes('current result'));
	t.true(restored.includes('1 passed'));
	t.false(restored.includes('old result'));
	t.false(restored.includes('old report'));
	t.false(restored.includes('current formatted report'));
});

test('restores logs from tests still running when interactive mode closes', t => {
	const {screen, reporter} = setup();
	reporter.results = new ResultModel();
	reporter.results.observe({type: 'selected-test', testFile: '/one.js', title: 'pending test'});
	reporter.formatResultDetails = entry => entry.logs?.join('\n') ?? '';
	const reportStream = new PassThrough();
	let report = '';
	reportStream.on('data', chunk => {
		report += chunk;
	});
	reporter.reportStream = reportStream;
	screen.running = true;
	screen.runStatus = {pendingTestsLogs: new Map([['/one.js', new Map([['pending test', ['pending log']]])]])};
	screen.open();
	screen.close();
	t.true(report.includes('pending test'));
	t.true(report.includes('pending log'));
});

test('restores pending worker output without duplicating output already retained on stderr', t => {
	for (const alreadyWritten of [false, true]) {
		const {screen, reporter} = setup();
		reporter.results = new ResultModel();
		reporter.results.observe({type: 'worker-stdout', testFile: '/one.js', chunk: Buffer.from('worker marker\n')});
		const reportStream = new PassThrough();
		const stdStream = new PassThrough();
		stdStream.isTTY = true;
		let report = '';
		let std = '';
		reportStream.on('data', chunk => {
			report += chunk;
		});
		stdStream.on('data', chunk => {
			std += chunk;
		});
		reporter.reportStream = reportStream;
		reporter.stdStream = stdStream;
		screen.open();
		if (alreadyWritten) {
			reporter.stdStream.write('worker marker\n');
		}

		screen.close();
		t.is((report.match(/worker marker/g) ?? []).length, Number(!alreadyWritten));
		t.is((std.match(/worker marker/g) ?? []).length, Number(alreadyWritten));
	}
});

test('preserves scroll position when output arrives and keeps redirected stderr live', t => {
	const {screen, reporter} = setup();
	const reportStream = new PassThrough();
	const stdStream = new PassThrough();
	let stderr = '';
	stdStream.on('data', chunk => {
		stderr += chunk.toString();
	});
	reporter.reportStream = reportStream;
	reporter.stdStream = stdStream;
	screen.open();
	t.teardown(() => screen.close());
	reporter.reportStream.write(Array.from({length: 20}, (_, index) => `line ${index}\n`).join(''));
	screen.onKeypress('o', {});
	screen.onKeypress('', {name: 'pageup'});
	const offset = screen.outputOffset;
	reporter.reportStream.write('new output\n');
	t.is(screen.outputOffset, offset);
	reporter.stdStream.write('redirected output');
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
	screen.following = false;
	screen.selected = 4;
	screen.render();
	screen.onKeypress('o', {});
	screen.onKeypress('', {name: 'down'});
	const before = screen.outputLines()[screen.outputOffset];
	t.true(before.entry === second.entries[1]);

	first.entries.push(...Array.from({length: 5}, (_, index) => ({type: 'test-passed', title: `new ${index}`})));
	screen.render();
	const after = screen.outputLines()[screen.outputOffset];
	t.is(after.entry, before.entry);
	t.is(after.text, before.text);

	screen.onKeypress('', {name: 'down'});
	t.is(screen.outputLines()[screen.outputOffset].entry, second.entries[2]);
});

test('keeps the output viewport on the same detail when earlier details grow', t => {
	const {screen, reporter} = setup();
	const entry = reporter.results.files.get('/one.js').entries[1];
	entry.logs = ['first detail', 'second detail', ...Array.from({length: 10}, (_, index) => `later ${index}`)];
	reporter.formatResultLines = result => [result.title, ...result.logs ?? []];
	screen.open();
	t.teardown(() => screen.close());
	screen.following = false;
	screen.selected = 2;
	screen.render();
	screen.onKeypress('o', {});
	screen.onKeypress('', {name: 'down'});
	screen.onKeypress('', {name: 'down'});
	t.is(screen.outputLines()[screen.outputOffset].text, 'second detail');

	entry.logs.unshift('new detail');
	screen.render();
	t.is(screen.outputLines()[screen.outputOffset].text, 'second detail');
});

test('keeps the unattributed output in view as test results arrive', t => {
	const {screen, reporter} = setup();
	reporter.results.output = [{bytes: Buffer.from('worker first\nworker second\nworker third\nworker fourth\nworker fifth\nworker sixth\n')}];
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('o', {});
	for (let index = 0; index < 5; index++) {
		screen.onKeypress('', {name: 'pagedown'});
	}

	const before = screen.outputLines()[screen.outputOffset].text;
	t.true(before.includes('worker'));
	reporter.results.files.get('/one.js').entries.push({type: 'test-passed', title: 'new result'});
	screen.render();
	t.is(screen.outputLines()[screen.outputOffset].text, before);
});

test('search navigates details without hiding other results and can broaden scope', t => {
	const {screen} = setup();
	screen.filterLabel = 'one.js';
	screen.matchesFilter = file => file === '/one.js';
	screen.query = 'gamma';
	t.deepEqual(screen.searchMatches(), []);
	screen.searching = true;
	screen.handleKey('', {name: 'tab'});
	t.false(screen.filteredSearch);
	t.deepEqual(screen.searchMatches(), [4]);
	screen.searchMove(1);
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	t.is(screen.items().length, 5);
	t.false(screen.expanded.has(screen.items()[screen.selected].entry));
});

test('search finds and opens results in collapsed files', t => {
	const {screen} = setup();
	screen.collapsed.add('/two.js');
	screen.handleKey('/', {});
	for (const character of 'gamma') {
		screen.handleKey(character, {});
	}

	t.false(screen.collapsed.has('/two.js'));
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
});

test.serial('search scopes collapse and dim nonmatches, then restore the tree', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	const stale = reporter.results.files.get('/two.js').entries[0];
	stale.title = 'alpha stale';
	screen.stdout.rows = 40;
	screen.filterLabel = 'one.js --match=alpha';
	screen.matchesFilter = (file, entry) => file === '/one.js' && (!entry || entry.title === 'alpha');
	screen.collapsed.add('/one.js');
	screen.expanded.add(beta);
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('/', {});
	for (const character of 'alpha') {
		screen.onKeypress(character, {});
	}

	t.false(screen.collapsed.has('/one.js'));
	t.true(screen.collapsed.has('/two.js'));
	let line = screen.screenLines.find(candidate => stripVTControlCharacters(candidate).includes('two.js'));
	t.true(line.includes(chalk.dim('▶ two.js ~ stale')));
	line = screen.screenLines.find(candidate => stripVTControlCharacters(candidate).includes('beta'));
	t.true(line.includes(chalk.dim('  ▼ ✗ beta')));
	t.true(screen.searchState().entries.has(alpha));
	t.false(screen.searchState().entries.has(stale));

	screen.onKeypress('', {name: 'tab'});
	t.false(screen.collapsed.has('/two.js'));
	t.true(screen.searchState().entries.has(stale));
	t.true(screen.screenLines.some(candidate => candidate.includes(chalk.inverse('alpha'))));
	screen.onKeypress('', {name: 'tab'});
	t.true(screen.collapsed.has('/two.js'));
	screen.onKeypress('', {name: 'escape'});
	t.true(screen.collapsed.has('/one.js'));
	t.false(screen.collapsed.has('/two.js'));
	t.true(screen.expanded.has(beta));
});

test('search updates collapsed files when matching results arrive', t => {
	const {screen, reporter} = setup();
	screen.handleKey('/', {});
	for (const character of 'later') {
		screen.handleKey(character, {});
	}

	t.true(screen.collapsed.has('/two.js'));
	reporter.results.files.get('/two.js').entries.push({type: 'selected-test', title: 'later'});
	screen.observe({type: 'selected-test', testFile: '/two.js', title: 'later'});
	t.false(screen.collapsed.has('/two.js'));
});

test('tree level shortcuts collapse files, open files, and open test details', t => {
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	screen.selected = 2;
	screen.handleKey('0', {});
	t.true(screen.collapsed.has('/one.js'));
	t.true(screen.collapsed.has('/two.js'));
	t.is(screen.items()[screen.selected].file, '/one.js');
	screen.handleKey('1', {});
	t.is(screen.collapsed.size, 0);
	t.false(screen.expanded.has(beta));
	screen.handleKey('2', {});
	t.true(screen.expanded.has(beta));
	t.false(screen.expanded.has(alpha));
	screen.handleKey('1', {});
	t.false(screen.expanded.has(beta));
	screen.handleKey('3', {});
	t.true(screen.expanded.has(beta));
	screen.handleKey('/', {});
	screen.handleKey('2', {});
	t.is(screen.input, '2');
	screen.handleKey('', {name: 'return'});
	screen.handleKey('0', {});
	screen.observe({type: 'selected-test', testFile: '/one.js', title: 'alpha'});
	t.true(screen.collapsed.has('/one.js'));
	screen.handleKey('', {name: 'escape'});
	t.true(screen.collapsed.has('/one.js'));
	t.true(screen.collapsed.has('/two.js'));
});

test('expanded details align with the disclosure arrow', t => {
	const {screen} = setup();
	screen.stdout.rows = 30;
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress(']', {});
	const title = screen.screenLines.find(line => stripVTControlCharacters(line).includes('beta'));
	const detail = screen.screenLines.find(line => stripVTControlCharacters(line).includes('detail 0'));
	t.is(stripVTControlCharacters(title).indexOf('▼'), stripVTControlCharacters(detail).indexOf('│'));
});

test('expanded test blocks are separated from their title and the next item', t => {
	const {screen, reporter} = setup();
	reporter.formatResultDetails = () => 'first detail\nsecond detail';
	screen.stdout.rows = 30;
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress(']', {});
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
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	const [gamma] = reporter.results.files.get('/two.js').entries;
	alpha.title = 'match passing';
	beta.title = 'match failing';
	gamma.title = 'match stale failure';
	gamma.type = 'test-failed';
	gamma.err = {message: 'failure'};
	reporter.results.files.get('/one.js').entries.push({type: 'test-failed', title: 'other failure', err: {}});
	reporter.results.files.get('/one.js').entries.push({type: 'hook-failed', title: 'match hook', err: {}});
	screen.filterLabel = 'one.js';
	screen.matchesFilter = file => file === '/one.js';
	screen.handleKey('/', {});
	for (const character of 'match') {
		screen.handleKey(character, {});
	}

	screen.handleKey('', {name: 'return'});
	t.is(screen.items()[screen.selected].entry, alpha);
	screen.handleKey('}', {});
	t.is(screen.items()[screen.selected].entry, beta);
	screen.handleKey('{', {});
	t.is(screen.items()[screen.selected].entry, alpha);
	screen.handleKey(']', {});
	t.is(screen.items()[screen.selected].entry, beta);
	screen.handleKey(']', {});
	t.is(screen.items()[screen.selected].entry, beta);
	screen.handleKey('', {name: 'tab'});
	screen.handleKey(']', {});
	t.is(screen.items()[screen.selected].entry, gamma);
	screen.handleKey('[', {});
	t.is(screen.items()[screen.selected].entry, beta);
	screen.handleKey('}', {});
	t.is(screen.items()[screen.selected].entry.title, 'match hook');
	screen.handleKey('', {name: 'down'});
	t.is(screen.items()[screen.selected].entry, gamma);
});

test('Ctrl+u clears a search while editing or navigating', t => {
	const {screen} = setup();
	screen.handleKey('/', {});
	for (const character of 'gamma') {
		screen.handleKey(character, {});
	}

	screen.handleKey('', {name: 'u', ctrl: true});
	t.is(screen.input, '');
	t.is(screen.query, '');
	t.is(screen.mode, 'search');
	t.is(screen.collapsed.size, 0);
	screen.handleKey('b', {});
	screen.handleKey('', {name: 'return'});
	t.true(screen.searching);
	screen.handleKey('', {name: 'u', ctrl: true});
	t.is(screen.mode, 'search');
	t.is(screen.input, '');
	t.is(screen.query, '');
	screen.handleKey('a', {});
	t.is(screen.query, 'a');
});

test('backspace removes whole graphemes from search and filters', t => {
	for (const command of ['/', 'p', 't']) {
		const {screen} = setup();
		screen.handleKey(command, {});
		screen.handleKey('a😺👩🏽‍💻e\u{301}', {});
		for (const expected of ['a😺👩🏽‍💻', 'a😺', 'a', '', '']) {
			screen.handleKey('', {name: 'backspace'});
			t.is(screen.input, expected);
			if (command === '/') {
				t.is(screen.query, expected);
			}
		}
	}
});

test('output jumps to retained selection and always includes successful results', t => {
	const {screen} = setup();
	screen.selected = 2;
	screen.handleKey('o', {});
	t.true(screen.showOutput);
	t.is(screen.outputLines()[screen.outputOffset].entry.title, 'beta');
	t.true(screen.outputLines().some(line => line.entry?.title === 'gamma'));
	screen.handleKey('o', {});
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
	screen.watching = true;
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
	screen.handleKey(']', {});
	t.true(screen.expanded.has(beta));
	screen.collapsed.add('/two.js');
	screen.handleKey(']', {});
	t.is(screen.items()[screen.selected].entry, gamma);
	t.false(screen.collapsed.has('/two.js'));
	t.true(screen.expanded.has(gamma));
	t.false(screen.expanded.has(beta));
	screen.handleKey('[', {});
	t.is(screen.items()[screen.selected].entry, beta);
	t.false(screen.expanded.has(gamma));
	screen.handleKey('{', {});
	t.is(screen.items()[screen.selected].entry, alpha);
	t.true(screen.expanded.has(alpha));
	t.false(screen.expanded.has(beta));
	screen.handleKey('}', {});
	t.is(screen.items()[screen.selected].entry, beta);
	t.true(screen.expanded.has(beta));
	t.false(screen.expanded.has(alpha));
	screen.handleKey('', {name: 'right'});
	screen.handleKey('{', {});
	t.false(screen.expanded.has(beta));
});

test('tests without details have a square and cannot be expanded', t => {
	const {screen, reporter} = setup();
	const [alpha] = reporter.results.files.get('/one.js').entries;
	const item = screen.items().find(candidate => candidate.entry === alpha);
	t.false(/[▶▼]/.test(item.text));
	t.true(item.text.includes('■'));
	screen.selected = 1;
	screen.handleKey('', {name: 'return'});
	t.false(screen.expanded.has(alpha));
	screen.handleKey('', {name: 'right'});
	t.false(screen.expanded.has(alpha));
	t.true(screen.items().find(candidate => candidate.entry?.title === 'beta').text.includes('▶'));
});

test('help is modal and Escape returns from help, output, and monitoring', t => {
	const {screen, actions} = setup();
	screen.handleKey('o', {});
	screen.handleKey('?', {});
	for (const command of ['q', 'w', 'r', 'R', 'a', 'f', 'u', 'c', 'K', 'y', 'Y', 'd', 'p', 't', 'o', 's', 'F']) {
		screen.handleKey(command, {});
	}

	screen.handleKey('', {name: 'down'});
	t.deepEqual(actions, []);
	t.true(screen.help);
	t.true(screen.showOutput);
	t.is(screen.selected, 0);
	screen.handleKey('', {name: 'escape'});
	t.false(screen.help);
	t.true(screen.showOutput);
	screen.handleKey('', {name: 'escape'});
	t.false(screen.showOutput);
	screen.handleKey('s', {});
	screen.handleKey('?', {});
	screen.handleKey('?', {});
	t.true(screen.showMonitor);
	screen.handleKey('', {name: 'escape'});
	t.false(screen.showMonitor);
});

test('colored help and command hints fit the terminal and prioritize watch', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.stdout.rows = 24;
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('?', {});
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
	screen.help = false;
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
	screen.stdout.columns = 40;
	screen.help = true;
	screen.render();
	screen.onKeypress('', {name: 'pagedown'});
	t.true(screen.helpOffset > 0);
	screen.message = 'Queued rerun';
	screen.render();
	t.is(screen.screenLines.length, 24);
});

test('watch status is right-aligned and only its dot pulses while idle', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, output} = setup();
	screen.watching = true;
	screen.open();
	t.teardown(() => screen.close());
	const title = () => screen.screenLines[0];
	const dim = title();
	screen.frame = 4;
	const previous = output().length;
	screen.render();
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
	t.is(update.split('\u{1B}[2K').length, 2);
	t.true(screen.frame > 4);
});

test('title remains compact across terminal sizes', t => {
	const {screen} = setup();
	screen.stdout.rows = 24;
	screen.open();
	t.teardown(() => screen.close());
	const title = screen.screenLines[0];
	screen.onKeypress('B', {});
	t.is(screen.screenLines[0], title);
	let lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Results'));
	t.is(lines[1], '─'.repeat(79));
	t.is(lines.length, 24);
	screen.help = true;
	screen.render();
	lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Help'));
	t.is(lines[1], '─'.repeat(79));
	screen.help = false;
	screen.stdout.rows = 10;
	screen.render();
	lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Results'));
	t.is(lines[1], '─'.repeat(79));
	t.is(lines.length, 10);
	screen.stdout.rows = 24;
	screen.stdout.columns = 30;
	screen.render();
	lines = screen.screenLines.map(line => stripVTControlCharacters(line));
	t.true(lines[0].startsWith('AVA Results'));
	t.is(lines[1], '─'.repeat(29));
	t.is(lines.length, 24);
});

test('incremental redraw clears shortened rows and fully redraws on resize', t => {
	const {screen, reporter, output} = setup();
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
	screen.stdout.columns = 40;
	screen.render();
	t.true(output().slice(beforeResize).startsWith('\u{1B}[H\u{1B}[2J'));
	t.is(screen.screenLines.length, screen.stdout.rows);
});

test('output and monitoring hints describe their views and watching can be stopped', t => {
	const {screen} = setup();
	screen.watching = true;
	screen.showOutput = true;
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
	screen.handleKey('/', {});
	screen.handleKey('', {name: 'return'});
	screen.handleKey(']', {});
	screen.handleKey('', {name: 'end'});
	screen.handleKey('', {name: 'd', ctrl: true});
	t.is(screen.mode, '');
	t.is(screen.expanded.size, 0);
	t.is(screen.selected, 0);
	screen.handleKey('', {name: 'down'});
	t.is(screen.outputOffset, 1);
	screen.searching = true;
	screen.filteredSearch = true;
	screen.handleKey('', {name: 'tab'});
	t.true(screen.filteredSearch);
	screen.searching = false;
	screen.running = true;
	t.false(stripVTControlCharacters(screen.commandLine(150)).includes('run all next'));
	screen.running = false;
	screen.showOutput = false;
	screen.showMonitor = true;
	hints = stripVTControlCharacters(screen.commandLine(150));
	t.true(hints.includes('s results'));
	t.false(hints.includes('Enter expand'));
	t.false(hints.includes('/ search'));
	t.true(stripVTControlCharacters(screen.helpLines(100).join('\n')).includes('Stop watching'));
});

test('debug view can be closed and reopened without disconnecting', t => {
	const {screen, actions} = setup();
	screen.stdout.rows = 24;
	screen.debugging = true;
	screen.debugEndpoint = 'ws://127.0.0.1:1234/target';
	screen.debugPid = 12_345;
	screen.debugPidAttach = true;
	screen.showDebugView = true;
	screen.showOutput = true;
	screen.open();
	t.teardown(() => screen.close());
	let hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Esc back'));
	t.true(hints.includes('d disconnect'));
	t.true(hints.includes('c continue'));
	t.false(hints.includes('Enter expand'));
	t.false(hints.includes('/ search'));
	t.false(hints.includes('w watch'));
	screen.watching = true;
	t.false(stripVTControlCharacters(screen.commandLine(100)).includes('w stop watching'));
	screen.handleKey('w', {});
	t.deepEqual(actions, []);
	t.true(screen.screenLines.some(line => line.includes('Debug: Attach to Node Process')));
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).includes('Find and select PID 12345')));
	t.true(screen.screenLines.some(line => line.includes('chrome://inspect')));
	t.false(screen.screenLines.some(line => line.includes('Waiting for attachment · d disconnect')));
	screen.handleKey('/', {});
	t.is(screen.mode, '');
	screen.handleKey('?', {});
	screen.handleKey('', {name: 'escape'});
	t.true(screen.debugViewVisible);
	screen.handleKey('', {name: 'escape'});
	t.false(screen.debugViewVisible);
	t.true(screen.debugging);
	t.true(screen.showOutput);
	t.deepEqual(actions, []);
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('e endpoint'));
	t.true(hints.includes('↑↓ scroll'));
	t.true(hints.includes('w stop watching'));
	screen.mode = 'search';
	screen.input = '';
	screen.handleKey('e', {name: 'e'});
	t.is(screen.input, 'e');
	t.false(screen.debugViewVisible);
	screen.mode = '';
	screen.handleKey('e', {});
	t.true(screen.debugViewVisible);
	screen.mode = 'search';
	screen.input = 'preserved';
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('d disconnect'));
	screen.handleKey('?', {});
	t.true(screen.help);
	screen.handleKey('', {name: 'escape'});
	t.is(screen.input, 'preserved');
	screen.handleKey('c', {});
	t.deepEqual(actions, [{type: 'continue-debug'}]);
	screen.handleKey('d', {});
	t.deepEqual(actions, [{type: 'continue-debug'}, {type: 'debug'}]);
	screen.debugAttached = true;
	t.false(screen.debugViewVisible);
	t.false(stripVTControlCharacters(screen.commandLine(100)).includes('e endpoint'));
});

test('debug guidance can be scrolled in a short terminal', t => {
	const {screen} = setup();
	screen.stdout.rows = 10;
	screen.debugging = true;
	screen.debugEndpoint = 'ws://127.0.0.1:1234/target';
	screen.debugPid = 12_345;
	screen.debugPidAttach = true;
	screen.showDebugView = true;
	screen.open();
	t.teardown(() => screen.close());
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).includes('Find and select PID 12345')));
	screen.handleKey('', {name: 'pagedown'});
	screen.handleKey('', {name: 'pagedown'});
	screen.handleKey('', {name: 'pagedown'});
	screen.handleKey('', {name: 'pagedown'});
	screen.render();
	t.true(screen.screenLines.some(line => line.includes('Waiting for attachment')));
});

test('debug instructions identify the selected test and its breakpoint', t => {
	const {screen} = setup();
	screen.stdout.rows = 40;
	screen.debugging = true;
	screen.showDebugView = true;
	screen.debugEndpoint = 'ws://127.0.0.1:9229/target';
	screen.debugTestTitle = 'alpha';
	screen.open();
	t.teardown(() => screen.close());
	t.true(screen.screenLines.some(line => line.includes('Selected test')));
	t.true(screen.screenLines.some(line => line.includes('alpha')));
	t.true(screen.screenLines.some(line => line.includes('Pauses at the test callback after setup.')));
});

test('debug instructions show JetBrains and generic connection details for both ports', t => {
	const {screen} = setup();
	screen.stdout.rows = 40;
	screen.debugging = true;
	screen.showDebugView = true;
	screen.open();
	t.teardown(() => screen.close());
	for (const port of ['9229', '9230']) {
		screen.debugEndpoint = `ws://127.0.0.1:${port}/target`;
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
	const {screen} = setup();
	screen.stdout.rows = 10;
	screen.stdout.columns = 28;
	screen.debugging = true;
	screen.debugEndpoint = 'ws://127.0.0.1:9230/target';
	screen.showDebugView = true;
	screen.open();
	t.teardown(() => screen.close());
	const seen = new Set();
	for (let page = 0; page < 6; page++) {
		screen.render();
		for (const line of screen.screenLines) {
			seen.add(stripVTControlCharacters(line));
		}

		screen.handleKey('', {name: 'pagedown'});
	}

	t.true(seen.has('  Host: 127.0.0.1'));
	t.true(seen.has('  Port: 9230'));
	t.true(seen.has('  Attach to Node.js/Chrome'));
});

test('debug instructions use distinct sections and color without exposing the inspector URL', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.stdout.rows = 24;
	screen.debugging = true;
	screen.debugEndpoint = 'ws://127.0.0.1:9229/private-target';
	screen.debugPid = 12_345;
	screen.debugTitle = 'AVA: example test';
	screen.debugPidAttach = true;
	screen.showDebugView = true;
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
	const {screen, actions} = setup();
	screen.stdout.rows = 24;
	screen.debugging = true;
	screen.debugEndpoint = 'ws://127.0.0.1:9229/target';
	screen.showDebugView = true;
	screen.canOpenChrome = true;
	screen.open();
	t.teardown(() => screen.close());
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('o open Chrome'));
	screen.handleKey('o', {});
	t.deepEqual(actions, [{type: 'open-chrome'}]);
	for (const width of [80, 24]) {
		screen.stdout.columns = width;
		screen.render();
		const line = screen.screenLines.find(candidate => stripVTControlCharacters(candidate).startsWith('  Or open chrome'));
		t.truthy(line);
		t.false(line.includes('\u{1B}]8;;'));
		t.true(stripVTControlCharacters(line).length <= width - 1);
	}

	screen.canOpenChrome = false;
	screen.handleKey('o', {});
	t.deepEqual(actions, [{type: 'open-chrome'}]);
});

test('command hints reflect search entry, active search, and confirmation', t => {
	const {screen} = setup();
	screen.filterLabel = 'one.js';
	screen.mode = 'search';
	let hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Enter search'));
	t.true(hints.includes('Esc exit search'));
	t.true(hints.includes('Ctrl+u clear search'));
	t.true(hints.includes('Tab scope'));
	t.false(hints.includes('q quit'));
	t.true(stripVTControlCharacters(screen.commandLine(24)).includes('Esc exit search'));
	screen.mode = '';
	screen.searching = true;
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('↑↓ matches'));
	t.true(hints.includes('Esc exit search'));
	t.false(hints.includes('↑↓ move'));
	t.true(stripVTControlCharacters(screen.commandLine(24)).includes('Esc exit search'));
	screen.confirmation = 'Confirm?';
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Enter confirm'));
	t.true(hints.includes('Esc cancel'));
	t.false(hints.includes('q quit'));
});

test.serial('search scope explains active filters and highlights shortcut keys', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.stdout.columns = 120;
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('/', {});
	screen.onKeypress('all results', {});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: all results'));
	t.true(screen.screenLines.some(line => line.includes(chalk.cyan.bold('/all results'))));
	t.true(screen.screenLines.some(line => line.includes(chalk.dim(' · Scope: all results'))));
	t.false(stripVTControlCharacters(screen.commandLine(120)).includes('Tab scope'));
	screen.filterLabel = 'one.js';
	screen.render();
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: current filters'));
	t.true(screen.commandLine(120).includes(chalk.cyan.bold('Tab')));
	screen.onKeypress('', {name: 'tab'});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: all results'));
	screen.onKeypress('', {name: 'return'});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line) === 'Search: /all results · Scope: all results'));
	t.true(screen.commandLine(120).includes(chalk.cyan.bold('Esc')));
});

test.serial('search keeps its labeled scope visible beside long terms without color', t => {
	setChalk({level: 0});
	const {screen} = setup();
	screen.stdout.columns = 25;
	screen.filterLabel = 'one.js';
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('/', {});
	screen.onKeypress('alpha\u{1B}[2J beta gamma', {});
	const footer = '/alph… · Scope: filtered';
	t.true(screen.screenLines.includes(footer));
	screen.onKeypress('', {name: 'return'});
	t.true(screen.screenLines.includes(footer));
	screen.onKeypress('', {name: 'tab'});
	const broadened = screen.screenLines.find(line => line.endsWith(' · Scope: all'));
	t.truthy(broadened);
	t.true(broadened.length <= 24);
	t.false(broadened.includes('\u{1B}'));
});

test('filter inputs stay visible in narrow terminals without control sequences', t => {
	const {screen} = setup();
	screen.stdout.columns = 25;
	screen.filterInputs['file-filter'] = 'long-pattern-\u{1B}[2J-example.js';
	screen.filterLabel = 'bad\u{1B}[2Jname';
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('p', {});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).startsWith('File: …')));
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).endsWith('example.js')));
	t.false(screen.screenLines.some(line => line.includes('\u{1B}[2J')));
});

test('filter inputs dim untouched values and the empty placeholder', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.filterInputs['file-filter'] = 'one.js';
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('p', {});
	t.true(screen.screenLines.some(line => line.includes(chalk.gray('one.js'))));
	screen.onKeypress('', {name: 'backspace'});
	t.true(screen.screenLines.some(line => line.includes('one.j') && !line.includes(chalk.gray('one.j'))));
	screen.onKeypress('', {name: 'u', ctrl: true});
	t.true(screen.screenLines.some(line => line.includes(chalk.gray('(empty)'))));
	t.is(screen.input, '');
});

test('search highlights only matching text and file states stay subtle', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen, reporter} = setup();
	reporter.results.files.get('/one.js').finished = false;
	screen.query = 'alpha';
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
	const {screen, reporter} = setup();
	screen.stdout.rows = 24;
	reporter.formatResultDetails = () => `İ ${chalk.red('ab')}${chalk.blue('cd')} e\u{301}`;
	screen.expanded.add(reporter.results.files.get('/one.js').entries[1]);
	screen.query = 'bc';
	screen.open();
	t.teardown(() => screen.close());
	let detail = screen.screenLines.find(line => stripVTControlCharacters(line).includes('abcd'));
	t.true(detail.includes(chalk.inverse('b')));
	t.true(detail.includes(chalk.inverse('c')));
	screen.query = '\u{301}';
	screen.render();
	detail = screen.screenLines.find(line => stripVTControlCharacters(line).includes('abcd'));
	t.true(detail.includes(chalk.inverse('e\u{301}')));
});

test('monitoring colors supplied paths without retaining unsafe terminal controls', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {screen} = setup();
	screen.monitor('Detected change in tests/example.js\u{1B}[2J', ['tests/example.js']);
	t.true(screen.monitoring[0].includes(chalk.cyan('tests/example.js')));
	t.is(stripVTControlCharacters(screen.monitoring[0]), 'Detected change in tests/example.js');
});

test('notice indicator clears on review while notices remain available', t => {
	const {screen, reporter} = setup();
	screen.stdout.rows = 24;
	reporter.notices = new Notices();
	const stop = reporter.notices.subscribe(() => screen.noticesChanged());
	t.teardown(stop);
	reporter.notices.startRun(1);
	screen.open();
	t.teardown(() => screen.close());
	screen.selected = 2;
	screen.following = false;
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
	screen.onKeypress('n', {});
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
	t.is(reporter.notices.items.size, 3);
	screen.onKeypress('d', {});
	t.is(reporter.notices.items.size, 3);
	screen.onKeypress('', {name: 'escape'});
	reporter.notices.startRun(2);
	reporter.notices.publish({
		id: 'run', source: 'sample', level: 'info', message: 'Run warning', scope: {type: 'run', runId: 2},
	});
	t.is(reporter.notices.unreadCount, 0);
	t.false(screen.outputLines().some(line => line.text.includes('Run warning')));
	t.false(screen.showNotices);
	t.is(screen.items()[screen.selected].entry, selected);
	screen.onKeypress('n', {});
	t.true(screen.screenLines.some(line => line.includes('Run warning')));
	screen.onKeypress('', {name: 'escape'});
	reporter.notices.publish({
		id: 'run', source: 'sample', level: 'info', message: 'Changed warning', scope: {type: 'run', runId: 2},
	});
	t.true(stripVTControlCharacters(screen.screenLines[1]).includes('Press n to review 1 notice'));
	screen.onKeypress('n', {});
	t.true(screen.screenLines.some(line => line.includes('Changed warning')));
	t.is(reporter.notices.unreadCount, 0);
});

test('result search excludes notices while their dedicated view remains available', t => {
	const {screen, reporter} = setup();
	screen.stdout.rows = 24;
	reporter.notices = new Notices();
	reporter.notices.publish({
		id: 'service', source: 'sample', level: 'info', message: 'Unexpected message',
	});
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('/', {});
	t.true(screen.items({includeCollapsed: true}).every(item => item.file));
	screen.onKeypress('unexpected', {});
	t.deepEqual(screen.searchMatches(), []);
	t.false(screen.screenLines.some(line => line.includes('Unexpected message')));
	screen.onKeypress('', {name: 'return'});
	t.deepEqual(screen.searchMatches(), []);
	screen.onKeypress('n', {});
	t.true(screen.showNotices);
	t.true(screen.screenLines.some(line => line.includes('Unexpected message')));
	t.is(reporter.notices.unreadCount, 0);
	screen.onKeypress('', {name: 'escape'});
	t.false(screen.showNotices);
	t.is(screen.query, 'unexpected');
	t.false(screen.screenLines.some(line => line.includes('Unexpected message')));
	t.false(screen.outputLines().some(line => line.text.includes('Unexpected message')));
});

test('notices arriving during result search do not change matches or selection', t => {
	const {screen, reporter} = setup();
	reporter.notices = new Notices();
	const stop = reporter.notices.subscribe(() => screen.noticesChanged());
	t.teardown(stop);
	screen.open();
	t.teardown(() => screen.close());
	screen.onKeypress('/', {});
	screen.onKeypress('alpha', {});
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
	const {screen, reporter} = setup();
	screen.stdout.columns = 32;
	screen.stdout.rows = 24;
	reporter.notices = new Notices();
	const message = 'Using configuration from /a/long/project/path/ava.config.js';
	reporter.notices.publish({
		id: 'config', source: 'ava', level: 'info', message,
	});
	screen.showNotices = true;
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
	reporter.notices = new Notices();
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
	t.true(screen.buffered.has(pass));
	screen.reveal();
	t.false(screen.buffered.has(pass));
	t.is(screen.items()[screen.selected].entry, pass);
	screen.handleKey('', {name: 'down'});
	t.false(screen.following);
	screen.observe({type: 'test-failed', testFile: '/one.js', title: 'beta'});
	t.is(screen.buffered.size, 0);
	screen.handleKey('', {name: 'escape'});
	t.true(screen.following);
});

test('Escape resumes following and closes only automatically expanded details', t => {
	const {screen, reporter} = setup();
	const [alpha, beta] = reporter.results.files.get('/one.js').entries;
	alpha.logs = ['context'];
	screen.handleKey('}', {});
	t.true(screen.expanded.has(alpha));
	screen.handleKey('}', {});
	t.false(screen.expanded.has(alpha));
	t.true(screen.expanded.has(beta));
	screen.handleKey('', {name: 'escape'});
	t.true(screen.following);
	t.false(screen.expanded.has(beta));
	screen.handleKey('{', {});
	screen.handleKey('', {name: 'right'});
	screen.handleKey('', {name: 'escape'});
	t.true(screen.expanded.has(alpha));
	t.true(screen.following);
});

test('summary includes known failures independently from passing tests', t => {
	const {screen, reporter} = setup();
	reporter.results.files.get('/one.js').entries.push({type: 'test-passed', title: 'known', knownFailing: true});
	t.is(screen.summary(100), '✦ 2 passed (1 stale) · 1 failed · 1 known failure');
});
