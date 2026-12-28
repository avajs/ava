import test from '@ava/test';

import ResultModel from '../../lib/reporter/result-model.js';

test('records results and retains stale files across partial reruns', t => {
	const model = new ResultModel();
	model.startRun({retain: false});
	model.observe({type: 'selected-test', testFile: 'a', title: 'first'});
	model.observe({type: 'selected-test', testFile: 'b', title: 'second'});
	model.observe({
		type: 'test-passed', testFile: 'a', title: 'first', logs: ['log'],
	});
	model.observe({
		type: 'test-failed', testFile: 'b', title: 'second', err: {message: 'failure'},
	});
	model.observe({type: 'worker-finished', testFile: 'a'});
	t.is(model.files.get('a').entries[0].logs[0], 'log');
	t.is(model.files.get('a').finished, true);

	model.startRun({retain: true});
	model.observe({type: 'selected-test', testFile: 'a', title: 'first'});
	model.observe({type: 'test-passed', testFile: 'a', title: 'first'});
	t.is(model.files.get('a').stale, false);
	t.is(model.files.get('b').stale, true);
	t.is(model.files.get('b').entries[0].err.message, 'failure');
	model.forgetFile('b');
	t.is(model.files.has('b'), false);
});

test('retains pending logs on interrupt', t => {
	const model = new ResultModel();
	model.startRun({retain: false});
	model.observe({type: 'selected-test', testFile: 'a', title: 'pending'});
	model.observe({
		type: 'interrupt',
		pendingTestsLogs: new Map([['a', new Map([['pending', ['before interrupt']]])]]),
	});
	t.deepEqual(model.files.get('a').entries[0].logs, ['before interrupt']);
});

test('marks unselected tests stale when rerunning part of a file', t => {
	const model = new ResultModel();
	model.startRun({retain: false});
	model.observe({type: 'selected-test', testFile: 'a', title: 'one'});
	model.observe({type: 'selected-test', testFile: 'a', title: 'two'});
	model.observe({type: 'test-passed', testFile: 'a', title: 'one'});
	model.observe({type: 'test-failed', testFile: 'a', title: 'two'});
	model.observe({type: 'worker-finished', testFile: 'a'});

	model.startRun({retain: true, matching: true});
	model.observe({type: 'selected-test', testFile: 'a', title: 'one'});
	model.observe({type: 'test-passed', testFile: 'a', title: 'one'});
	model.observe({type: 'worker-finished', testFile: 'a'});
	const file = model.files.get('a');
	t.is(file.finished, true);
	t.falsy(file.entries[0].stale);
	t.is(file.entries[1].title, 'two');
	t.is(file.entries[1].stale, true);
});

test('retains selection identity and removes deleted tests after complete discovery', t => {
	const model = new ResultModel();
	model.startRun({retain: false});
	model.observe({type: 'selected-test', testFile: 'a', title: 'one'});
	model.observe({type: 'selected-test', testFile: 'a', title: 'deleted'});
	const entry = model.files.get('a').entries[0];
	model.observe({type: 'test-passed', testFile: 'a', title: 'one'});
	t.is(model.files.get('a').entries[0], entry);
	model.startRun({retain: true, matching: true});
	model.observe({type: 'declared-test', testFile: 'a', title: 'one'});
	model.observe({type: 'selected-test', testFile: 'a', title: 'one'});
	model.observe({type: 'test-passed', testFile: 'a', title: 'one'});
	model.observe({type: 'worker-finished', testFile: 'a'});
	t.deepEqual(model.files.get('a').entries.map(item => item.title), ['one']);
	t.is(model.files.get('a').entries[0], entry);
});
