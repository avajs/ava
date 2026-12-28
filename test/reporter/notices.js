import {PassThrough} from 'node:stream';

import test from '@ava/test';

import Notices from '../../lib/notices.js';
import Reporter from '../../lib/reporter/reporter.js';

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

test('prints notices safely around terminal progress without changing test counts', t => {
	const stream = new PassThrough();
	const actions = [];
	let output = '';
	stream.on('data', chunk => {
		output += chunk;
		actions.push('write');
	});
	stream.clearLine = () => {
		actions.push('clear');
	};

	stream.cursorTo = () => {
		actions.push('cursor');
	};

	const reporter = new Reporter({
		extensions: ['js'], projectDir: '/project', reportStream: stream, stdStream: stream,
	});
	reporter.progressVisible = true;
	reporter.writeNotice({
		id: 'warning', source: 'sample', level: 'warning', message: '\u{1B}[2JFirst\b\r line\nSecond line\u{7}',
		scope: {type: 'file', runId: 1, testFile: '/project/test.js'},
	});
	t.deepEqual(actions, ['clear', 'cursor', 'write']);
	t.true(output.includes('sample [test.js]: First line\nSecond line'));
	t.false(output.includes('\u{1B}[2J'));
	t.false(output.includes('\r'));
	t.false(reporter.progressVisible);
	t.is(reporter.failures.length, 0);
	t.is(reporter.results.files.size, 0);
});
