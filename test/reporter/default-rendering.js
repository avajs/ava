import {Writable} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import sinon from 'sinon';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import Reporter from '../../lib/reporter/reporter.js';

class Output extends Writable {
	constructor(isTTY = false) {
		super();
		this.isTTY = isTTY;
		this.columns = 80;
		this.output = '';
		this.clears = 0;
	}

	_write(chunk, encoding, callback) { // eslint-disable-line unicorn/prefer-private-class-fields
		this.output += chunk.toString();
		callback();
	}

	clearLine() {
		this.clears++;
	}

	cursorTo() {}
}

function setup({verbose = false, tty = false, serial = false, ci = false} = {}) {
	const output = new Output(tty);
	const reporter = new Reporter({
		extensions: ['js'],
		ci,
		projectDir: '/project',
		reportStream: output,
		serial,
		stdStream: output,
		verbose,
		watching: false,
	});
	reporter.startRun({
		files: ['/project/a.js', '/project/b.js'],
		filePathPrefix: '/project/',
		status: {
			selectionInsights: {ignoredFilterPatternFiles: [], selectionCount: 2},
			on() {
				return () => {};
			},
		},
	});
	const fileStats = {declaredTests: 2, remainingTests: 0};
	reporter.consumeStateChange({
		type: 'stats',
		stats: {
			byFile: new Map([['/project/a.js', fileStats], ['/project/b.js', fileStats]]),
			passedTests: 2,
			failedTests: 2,
		},
	});
	return {output, reporter};
}

test('CI output uses searchable status labels and separate summary lines', t => {
	const {output, reporter} = setup({ci: true, verbose: true});
	reporter.consumeStateChange(passed('/project/a.js', 'passing'));
	reporter.consumeStateChange(failed('/project/a.js', 'failing'));
	reporter.consumeStateChange({...passed('/project/a.js', 'known'), knownFailing: true});
	reporter.consumeStateChange({
		type: 'selected-test', testFile: '/project/a.js', title: 'skipped', skip: true,
	});
	reporter.consumeStateChange({
		type: 'selected-test', testFile: '/project/a.js', title: 'todo', todo: true,
	});
	reporter.endRun();
	const text = stripVTControlCharacters(output.output);
	for (const line of ['PASS passing',
		'FAIL failing',
		'KNOWN FAIL known',
		'SKIP skipped',
		'TODO todo',
		'PASS 1 passed',
		'FAIL 1 failed',
		'KNOWN FAIL 1 known failure',
		'SKIP 1 skipped',
		'TODO 1 todo']) {
		t.true(text.split('\n').includes(line), line);
	}

	t.notRegex(text, /[−○⚑✓✗✦]/);
});

test('piped output uses searchable labels outside CI', t => {
	const {output, reporter} = setup({verbose: true});
	reporter.consumeStateChange(passed('/project/a.js', 'passing'));
	reporter.endRun();
	t.true(output.output.includes('PASS passing'));
	t.true(output.output.includes('PASS 1 passed'));
});

const passed = (testFile, title, logs = []) => ({
	type: 'test-passed', testFile, title, logs, duration: 0,
});
const failed = (testFile, title) => ({
	type: 'test-failed',
	testFile,
	title,
	logs: [],
	err: {type: 'unknown', message: `${title} failed`, formattedError: `${title} error`},
});

test('minimal output retains logs and groups failure details by file', t => {
	const {output, reporter} = setup();
	reporter.consumeStateChange(passed('/project/a.js', 'quiet'));
	reporter.consumeStateChange(passed('/project/a.js', 'with logs', ['hello']));
	reporter.consumeStateChange(failed('/project/a.js', 'first'));
	reporter.consumeStateChange(failed('/project/b.js', 'second'));
	reporter.consumeStateChange(failed('/project/a.js', 'third'));
	reporter.endRun();
	const text = stripVTControlCharacters(output.output);
	t.false(text.includes('quiet'));
	t.true(text.includes('hello'));
	const details = text.slice(text.indexOf('first error') - 30);
	t.truthy(details.indexOf('first error') < details.indexOf('third error'));
	t.truthy(details.indexOf('third error') < details.indexOf('second error'));
	t.false(output.output.includes('\u{1B}'));
});

test('formats interactive result details without writing to the reporter stream', t => {
	const {output, reporter} = setup();
	const event = failed('/project/a.js', 'broken');
	event.logs = ['logged before failure'];
	const before = output.output;
	const details = reporter.formatResultDetails(event);
	t.true(details.includes('logged before failure'));
	t.true(details.includes('broken error'));
	t.is(output.output, before);
});

test('verbose output groups completed, skipped and pending file results', t => {
	const {output, reporter} = setup({verbose: true});
	reporter.consumeStateChange(passed('/project/a.js', 'a one'));
	reporter.consumeStateChange(passed('/project/b.js', 'b one'));
	reporter.consumeStateChange({
		type: 'selected-test', testFile: '/project/a.js', title: 'a skipped', skip: true,
	});
	reporter.consumeStateChange(passed('/project/a.js', 'a two', ['a log']));
	reporter.consumeStateChange({type: 'worker-finished', testFile: '/project/a.js'});
	reporter.endRun();
	const text = stripVTControlCharacters(output.output);
	t.truthy(text.indexOf('a one') < text.indexOf('a skipped'));
	t.truthy(text.indexOf('a skipped') < text.indexOf('a two'));
	t.truthy(text.indexOf('a two') < text.indexOf('b one'));
	t.true(text.includes('a log'));
});

test.serial('terminal progress drains at a fixed pace and is removed without delaying completion', t => {
	const clock = sinon.useFakeTimers();
	t.teardown(() => clock.restore());
	const {output, reporter} = setup({tty: true});
	output.columns = 0;
	reporter.consumeStateChange(passed('/project/a.js', 'one'));
	reporter.consumeStateChange(passed('/project/a.js', 'two'));
	clock.tick(100);
	t.true(output.output.includes('one'));
	t.false(output.output.includes('two'));
	clock.tick(100);
	t.true(output.output.includes('two'));
	clock.tick(100);
	const previous = output.output.length;
	clock.tick(100);
	t.true(output.output.slice(previous).includes('two'));
	t.false(output.output.slice(previous).includes('Running tests'));
	reporter.endRun();
	const finished = output.output;
	clock.tick(1000);
	t.is(output.output, finished);
	t.truthy(output.clears > 0);
});

test.serial('terminal progress keeps the latest result and clears the colored interactive hint on its own line', t => {
	const clock = sinon.useFakeTimers();
	t.teardown(() => clock.restore());
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {output, reporter} = setup({tty: true});
	reporter.canInteract = true;
	clock.tick(100);
	t.true(output.output.includes(`Running tests\r\nPress ${chalk.cyan.bold('i')} for interactive mode`));
	reporter.consumeStateChange(passed('/project/a.js', 'completed'));
	clock.tick(100);
	const displayed = output.output.slice(output.output.lastIndexOf('⠙'));
	t.regex(displayed, /completed/);
	t.true(displayed.includes(`\r\nPress ${chalk.cyan.bold('i')} for interactive mode`));
	const previous = output.output.length;
	clock.tick(400);
	const repeatedFrames = output.output.slice(previous);
	t.is((repeatedFrames.match(/completed/g) ?? []).length, 4);
	t.false(repeatedFrames.includes('Running tests'));
	t.false(repeatedFrames.includes(`${String.fromCodePoint(27)}[1A`));
	reporter.canInteract = false;
	clock.tick(100);
	t.is(reporter.progressRows, 1);
	t.false(output.output.slice(output.output.lastIndexOf('completed')).includes('interactive'));
	reporter.endRun();
	t.false(reporter.progressVisible);
	const finished = output.output;
	clock.tick(500);
	t.is(output.output, finished);
});

test.serial('terminal progress separates output and uses the normal result styling safely', t => {
	const clock = sinon.useFakeTimers();
	t.teardown(() => clock.restore());
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {output, reporter} = setup({tty: true});
	reporter.writeLine('Previous output');
	reporter.consumeStateChange(passed('/project/a.js', 'safe\u{1B}[2Jtitle'));
	clock.tick(100);
	t.true(stripVTControlCharacters(output.output).includes('Previous output\n\n⠋ ✓ a › safetitle'));
	t.true(output.output.includes(chalk.green('✓')));
	t.false(output.output.includes('\u{1B}[2J'));
	reporter.endRun();
});

test.serial('terminal progress marks known failures without striking the title', t => {
	const clock = sinon.useFakeTimers();
	t.teardown(() => clock.restore());
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const {output, reporter} = setup({tty: true});
	reporter.consumeStateChange({...passed('/project/a.js', 'known'), knownFailing: true});
	clock.tick(100);
	t.true(output.output.includes(chalk.red('⚑')));
	t.true(output.output.includes('known'));
	t.false(output.output.includes(chalk.strikethrough('known')));
	reporter.endRun();
});

test('slow durations are shown only for serial runs', t => {
	for (const serial of [false, true]) {
		const {output, reporter} = setup({verbose: true, serial});
		reporter.consumeStateChange({...passed('/project/a.js', 'slow'), duration: 250});
		reporter.endRun();
		t.is(output.output.includes('250ms'), serial);
	}
});

test.serial('interrupt reports pending logs and clears terminal progress', t => {
	const clock = sinon.useFakeTimers();
	t.teardown(() => clock.restore());
	const {output, reporter} = setup({tty: true, verbose: true});
	reporter.consumeStateChange(passed('/project/a.js', 'completed'));
	clock.tick(100);
	reporter.consumeStateChange({
		type: 'interrupt',
		pendingTests: new Map([['/project/b.js', new Set(['pending'])]]),
		pendingTestsLogs: new Map([['/project/b.js', new Map([['pending', ['pending log']]])]]),
	});
	reporter.endRun();
	t.true(output.output.includes('SIGINT'));
	t.true(output.output.includes('pending log'));
	t.true(output.output.includes('completed'));
	const finished = output.output;
	clock.tick(1000);
	t.is(output.output, finished);
	t.truthy(output.clears > 0);
});

test('navigation searches, opens details and visits retained failures', t => {
	const {output, reporter} = setup();
	reporter.consumeStateChange(passed('/project/a.js', 'passing', ['message']));
	reporter.consumeStateChange(failed('/project/b.js', 'broken'));
	reporter.endRun();
	reporter.results.startRun({retain: true});
	reporter.results.observe(passed('/project/a.js', 'passing', ['new message']));
	reporter.navigation.handle('p');
	t.true(output.output.includes('b.js [stale]'));
	reporter.navigation.handle('/passing');
	reporter.navigation.handle('v 1');
	t.true(output.output.includes('new message'));
	reporter.navigation.handle('/broken');
	reporter.navigation.handle('n');
	t.true(output.output.includes('broken error'));
	reporter.navigation.handle('v 50');
	t.true(output.output.includes('No result at that number'));
});
