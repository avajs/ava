import {PassThrough} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import figures from 'figures';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import Notices from '../../lib/notices.js';
import Interactive from '../../lib/reporter/interactive.js';
import {formatNotice} from '../../lib/reporter/notices.js';
import Reporter from '../../lib/reporter/reporter.js';

test('formats severity symbols and omits the AVA source while keeping plugin and file context', t => {
	const notice = {
		id: 'example', source: 'ava', level: 'info', message: 'Example', scope: {type: 'session'},
	};
	t.is(formatNotice(notice), `${figures.info} Example`);
	t.is(formatNotice({...notice, source: 'sample', level: 'warning'}), `${figures.warning} sample: Example`);
	t.is(formatNotice({
		...notice, level: 'error', scope: {type: 'file', runId: 1, testFile: '/project/test.js'},
	}, '/project'), `${figures.cross} [test.js]: Example`);
});

test.serial('preserves SGR styling but removes unsafe controls and respects disabled color', t => {
	setChalk({level: 1});
	t.teardown(() => setChalk({level: 0}));
	const notice = {
		id: 'styled',
		source: 'sample',
		level: 'info',
		message: `Path: ${chalk.cyan('/project/test.js')}\u{1B}[2J\u{1B}]0;bad\u{7}\r\nNext\u{7}`,
		scope: {type: 'session'},
	};
	const colored = formatNotice(notice);
	t.true(colored.includes(chalk.cyan('/project/test.js')));
	t.is(stripVTControlCharacters(colored), `${figures.info} sample: Path: /project/test.js\nNext`);
	t.false(colored.includes('\u{1B}[2J'));
	t.false(colored.includes('\u{1B}]'));
	t.false(colored.includes('\u{7}'));
	t.false(colored.includes('\r'));
	setChalk({level: 0});
	t.is(formatNotice(notice), `${figures.info} sample: Path: /project/test.js\nNext`);
});

test('deduplicates notices, replaces them in place, and distinguishes sources', t => {
	const notices = new Notices();
	const events = [];
	notices.subscribe(event => {
		events.push(event.type);
	});
	const item = {
		id: 'service', source: 'sample', level: 'info', message: 'Starting',
	};
	notices.publish(item);
	const retained = notices.items.values().next().value;
	notices.publish(item);
	notices.publish({...item, level: 'warning', message: 'Retrying'});
	notices.publish({...item, source: 'other'});
	t.deepEqual(events, ['published', 'published', 'published']);
	t.is(notices.items.values().next().value, retained);
	t.is(retained.message, 'Retrying');
	t.is(notices.items.size, 2);
});

test('expires run and file notices but retains session notices across reruns', t => {
	const notices = new Notices();
	const base = {source: 'sample', level: 'warning', message: 'Notice'};
	notices.publish({...base, id: 'session'});
	notices.startRun(1);
	notices.publish({...base, id: 'run', scope: {type: 'run', runId: 1}});
	notices.publish({...base, id: 'file', scope: {type: 'file', runId: 1, testFile: '/project/test.js'}});
	t.is(notices.items.size, 3);
	notices.startRun(2);
	notices.publish({...base, id: 'late', scope: {type: 'run', runId: 1}});
	t.deepEqual(notices.items.values().map(notice => notice.id).toArray(), ['session']);
	t.throws(() => notices.publish({...base, id: 'invalid', scope: {type: 'file', runId: 2, testFile: 'test.js'}}), {message: 'Invalid notice scope'});
	t.throws(() => notices.publish({...base, id: 'invalid', level: 'fatal'}), {message: 'Invalid notice'});
});

test('tracks viewed notices across reruns and marks changed or new notices unread', t => {
	const notices = new Notices();
	const events = [];
	notices.subscribe(event => {
		events.push(event.type);
	});
	const notice = {
		id: 'service', source: 'sample', level: 'info', message: 'Starting',
	};
	notices.startRun(1);
	notices.publish({...notice, scope: {type: 'run', runId: 1}});
	t.is(notices.unreadCount, 1);
	notices.markViewed();
	t.is(notices.unreadCount, 0);
	t.is(notices.items.size, 1);
	notices.startRun(2);
	notices.publish({...notice, scope: {type: 'run', runId: 2}});
	t.is(notices.unreadCount, 0);
	notices.publish({...notice, message: 'Changed', scope: {type: 'run', runId: 2}});
	notices.publish({...notice, source: 'other'});
	notices.publish({...notice, id: 'other'});
	t.is(notices.unreadCount, 3);
	t.deepEqual(events, ['published', 'viewed', 'reset', 'published', 'published', 'published', 'published']);
	t.is(notices.items.size, 3);
});

test('prints notices safely around terminal progress without changing test counts', t => {
	const stream = new PassThrough();
	const actions = [];
	let output = '';
	stream.on('data', chunk => {
		output += chunk.toString().replaceAll('\r\n', '\n');
		actions.push('write');
	});
	stream.clearLine = () => {
		actions.push('clear');
	};

	stream.cursorTo = () => {
		actions.push('cursor');
	};

	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportOutput: stream, workerOutput: stream,
	});
	reporter.startRun({files: [], status: {on: () => () => {}}});
	reporter.renderProgress();
	actions.length = 0;
	output = '';
	reporter.writeNotice({
		id: 'warning', source: 'sample', level: 'warning', message: '\u{1B}[2JFirst\b\r line\nSecond line\u{7}',
		scope: {type: 'file', runId: 1, testFile: '/project/test.js'},
	});
	t.deepEqual(actions, ['clear', 'cursor', 'write', 'write']);
	t.true(output.startsWith('Notices\n'));
	t.true(output.includes('sample [test.js]: First line\nSecond line'));
	t.false(output.includes('\u{1B}[2J'));
	t.false(output.includes('\r'));
	const previousActions = actions.length;
	reporter.writeNotice({
		id: 'next', source: 'sample', level: 'info', message: 'Next notice', scope: {type: 'session'},
	});
	t.deepEqual(actions.slice(previousActions), ['write']);
	t.is(reporter.results.files.size, 0);
});

test('groups consecutive notices and starts a new section after other output', t => {
	const stream = new PassThrough();
	let output = '';
	stream.on('data', chunk => {
		output += chunk.toString().replaceAll('\r\n', '\n');
	});
	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportOutput: stream, workerOutput: stream,
	});
	const notice = {
		id: 'one', source: 'ava', level: 'info', message: 'First', scope: {type: 'session'},
	};
	reporter.writeNotice(notice);
	reporter.writeNotice({...notice, id: 'two', message: 'Second'});
	reporter.writeLine('Other output');
	reporter.writeNotice({...notice, id: 'three', message: 'Third'});
	t.is(output, `Notices\n${figures.info} First\n${figures.info} Second\nOther output\n\nNotices\n${figures.info} Third\n`);
});

test('repeats current notices after each summary without marking them viewed', t => {
	const stream = new PassThrough();
	let output = '';
	stream.on('data', chunk => {
		output += chunk.toString().replaceAll('\r\n', '\n');
	});
	const notices = new Notices();
	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportOutput: stream, workerOutput: stream, notices,
	});
	reporter.renderRunSummary = () => reporter.writeLine('Summary');
	notices.publish({
		id: 'startup', source: 'ava', level: 'info', message: 'Startup',
	});
	notices.startRun(1);
	notices.publish({
		id: 'run', source: 'sample', level: 'warning', message: 'First', scope: {type: 'run', runId: 1},
	});
	notices.publish({
		id: 'run', source: 'sample', level: 'warning', message: 'Updated', scope: {type: 'run', runId: 1},
	});
	reporter.endRun();
	t.true(output.includes(`Summary\n\nNotices\n${figures.info} Startup\n${figures.warning} sample: Updated\n`));
	t.false(output.includes('First'));
	t.is(notices.unreadCount, 2);
	output = '';
	notices.startRun(2);
	reporter.endRun();
	t.true(output.includes(`${figures.info} Startup`));
	t.false(output.includes('Updated'));
	t.is(notices.unreadCount, 1);
});

test('prints notices before interaction and after the restored summary', t => {
	const stream = new PassThrough();
	let output = '';
	stream.on('data', chunk => {
		output += chunk.toString().replaceAll('\r\n', '\n');
	});
	const notices = new Notices();
	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportOutput: stream, workerOutput: stream, notices,
	});
	notices.publish({
		id: 'startup', source: 'ava', level: 'info', message: 'Startup notice',
	});
	reporter.writeNotice(notices.items.values().next().value);
	const screen = new Interactive({
		reporter, stdin: {}, stdout: stream, onAction() {},
	});
	screen.captureOutput();
	t.teardown(() => screen.restoreOutput());
	notices.publish({
		id: 'later', source: 'ava', level: 'warning', message: 'Later notice',
	});
	reporter.results.observe({type: 'test-passed', testFile: '/project/test.js', title: 'example'});
	screen.restoreOutput();

	const start = output.indexOf('Startup notice');
	const result = output.indexOf('example');
	const summary = output.indexOf('1 passed');
	const end = output.lastIndexOf('Startup notice');
	t.is((output.match(/Startup notice/g) ?? []).length, 2);
	t.true(output.includes('Startup notice\n\nFile:'));
	t.true(start < result);
	t.true(result < summary);
	t.true(summary < end);
	t.true(output.indexOf('Later notice') > summary);
	t.is(notices.unreadCount, 2);
});

test('does not add another empty line before interaction when output is already separated', t => {
	const stream = new PassThrough();
	let output = '';
	stream.on('data', chunk => {
		output += chunk.toString().replaceAll('\r\n', '\n');
	});
	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportOutput: stream, workerOutput: stream,
	});
	reporter.writeLine('Previous output');
	reporter.writeLine();
	const screen = new Interactive({
		reporter, stdin: {}, stdout: stream, onAction() {},
	});
	screen.captureOutput();
	t.teardown(() => screen.restoreOutput());
	t.is(output, 'Previous output\n\n');
});

test('prints notices after the final summary when leaving during a run', t => {
	const stream = new PassThrough();
	let output = '';
	stream.on('data', chunk => {
		output += chunk.toString().replaceAll('\r\n', '\n');
	});
	const notices = new Notices();
	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportOutput: stream, workerOutput: stream, notices,
	});
	notices.publish({
		id: 'startup', source: 'ava', level: 'info', message: 'Startup',
	});
	reporter.writeNotice(notices.items.values().next().value);
	const screen = new Interactive({
		reporter, stdin: {}, stdout: stream, onAction() {},
	});
	screen.setRunning(true);
	screen.captureOutput();
	t.teardown(() => screen.restoreOutput());
	screen.restoreOutput();
	t.is((output.match(/Startup/g) ?? []).length, 1);
	reporter.renderRunSummary = () => reporter.writeLine('Final summary');
	reporter.endRun();
	t.is((output.match(/Startup/g) ?? []).length, 2);
	t.true(output.indexOf('Final summary') < output.lastIndexOf('Startup'));
});
