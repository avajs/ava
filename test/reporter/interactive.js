import {PassThrough, Writable} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import Notices from '../../lib/notices.js';
import Interactive, {failingFiles} from '../../lib/reporter/interactive.js';

function setup() {
	const pass = {type: 'test-passed', title: 'alpha'};
	const fail = {type: 'test-failed', title: 'beta', err: {message: 'failure'}};
	const reporter = {
		results: {
			files: new Map([
				['/one.js', {finished: true, entries: [pass, fail]}],
				['/two.js', {finished: true, stale: true, entries: [{type: 'test-passed', title: 'gamma'}]}],
			]),
		},
		relativeFile: file => file.slice(1),
		formatResultDetails: () => Array.from({length: 20}, (_, index) => `detail ${index}`).join('\n'),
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
		for (const key of ['g', 'G', 'j', 'k', 'h', 'l']) {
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
		['c', 'Clearing results is available after this run'],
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

test('keeps the live view interactive and restores captured output', t => {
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
	t.true(screen.transcript.includes('worker output'));
	screen.close();
	t.is(report, 'report output\n');
	t.is(std, 'worker output\n');
	t.is(reporter.reportStream, reportStream);
	t.is(reporter.stdStream, stdStream);
	t.false(stdin.isRaw);
});

test('bounds interactive scrollback without discarding restored output', t => {
	const {screen, reporter} = setup();
	const reportStream = new PassThrough();
	let restored = '';
	reportStream.on('data', chunk => {
		restored += chunk.toString();
	});
	reporter.reportStream = reportStream;
	screen.open();
	t.teardown(() => screen.close());
	const output = Array.from({length: 2100}, (_, index) => `line ${index}\n`).join('');
	reporter.reportStream.write(output);
	t.false(screen.transcript.includes('line 0\n'));
	t.true(screen.transcript.includes('line 2099\n'));
	screen.close();
	t.is(restored, output);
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
	t.false(screen.transcript.includes('redirected output'));
	screen.close();
});

test('search navigates details without hiding other results and can broaden scope', t => {
	const {screen} = setup();
	screen.matchesFilter = file => file === '/one.js';
	screen.query = 'gamma';
	t.deepEqual(screen.searchMatches(), []);
	screen.filteredSearch = false;
	t.deepEqual(screen.searchMatches(), [4]);
	screen.searchMove(1);
	t.is(screen.items()[screen.selected].entry.title, 'gamma');
	t.is(screen.items().length, 5);
	t.false(screen.expanded.has(screen.items()[screen.selected].entry));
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

test('tests without details have no expansion arrow and cannot be expanded', t => {
	const {screen, reporter} = setup();
	const [alpha] = reporter.results.files.get('/one.js').entries;
	const item = screen.items().find(candidate => candidate.entry === alpha);
	t.false(/[▸▾]/.test(item.text));
	screen.selected = 1;
	screen.handleKey('', {name: 'return'});
	t.false(screen.expanded.has(alpha));
	t.true(screen.items().find(candidate => candidate.entry?.title === 'beta').text.includes('▸'));
});

test('help is modal and Escape returns from help, output, and monitoring', t => {
	const {screen, actions} = setup();
	screen.handleKey('o', {});
	screen.handleKey('?', {});
	for (const command of ['q', 'w', 'r', 'R', 'a', 'f', 'u', 'c', 'd', 'p', 't', 'o', 's', 'F']) {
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
	t.false(hints.includes('c clear'));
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
	screen.mode = 'search';
	let hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('Enter search'));
	t.true(hints.includes('Esc cancel'));
	t.true(hints.includes('Tab scope'));
	t.false(hints.includes('q quit'));
	screen.mode = '';
	screen.searching = true;
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('↑↓ matches'));
	t.true(hints.includes('Esc finish'));
	t.false(hints.includes('↑↓ move'));
	screen.confirmation = 'Confirm?';
	hints = stripVTControlCharacters(screen.commandLine(100));
	t.true(hints.includes('y/Enter confirm'));
	t.true(hints.includes('Esc cancel'));
	t.false(hints.includes('q quit'));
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

test('live notices retain focus and expand independently from tests and monitoring', t => {
	const {screen, reporter, output} = setup();
	reporter.notices = new Notices();
	const stop = reporter.notices.subscribe(() => screen.noticesChanged());
	t.teardown(stop);
	screen.open();
	t.teardown(() => screen.close());
	screen.selected = 2;
	screen.following = false;
	screen.render();
	const selected = screen.items()[screen.selected].entry;
	reporter.notices.publish({
		id: 'service', source: 'sample', level: 'warning', message: 'First line\nSecond line',
	});
	t.is(screen.items()[screen.selected].entry, selected);
	t.true(output().includes('Notices (1)'));
	t.true(screen.summary(100).includes('2 passed'));
	t.true(screen.summary(100).includes('1 failed'));
	screen.selected = 0;
	screen.onKeypress('', {name: 'return'});
	screen.selected = 1;
	screen.onKeypress('', {name: 'return'});
	t.true(output().includes('Second line'));
	const {notice} = screen.items()[screen.selected];
	reporter.notices.publish({
		id: 'service', source: 'sample', level: 'info', message: 'Ready',
	});
	t.is(screen.items()[screen.selected].notice, notice);
	t.true(screen.expanded.has(notice));
	t.true(screen.outputLines().some(line => line.text.includes('Ready')));
	screen.onKeypress('s', {});
	t.true(screen.showMonitor);
	screen.onKeypress('s', {});
	t.false(screen.showMonitor);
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
