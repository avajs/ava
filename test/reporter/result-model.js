import {Buffer} from 'node:buffer';

import test from '@ava/test';

import ResultModel, {outputTailLimit} from '../../lib/reporter/result-model.js';

test('bounds unattributed output by bytes and records the exact elided prefix', t => {
	const model = new ResultModel();
	model.startRun({retain: false});
	model.observe({type: 'worker-stdout', testFile: 'a', chunk: Buffer.alloc(outputTailLimit - 2, 0x61)});
	model.observe({type: 'worker-stderr', testFile: 'b', chunk: Buffer.from('😺xy')});
	t.is(model.outputBytes, outputTailLimit);
	t.is(model.outputElided, 4);
	const bytes = Buffer.concat(model.output.map(chunk => chunk.bytes));
	t.is(bytes.length, outputTailLimit);
	t.true(bytes.toString().endsWith('😺xy'));
	model.startRun({retain: true});
	t.is(model.outputElided, 0);
	t.is(model.outputBytes, 0);
});

test('retains output through completion and keeps rerun hooks distinct', t => {
	const model = new ResultModel();
	const send = event => model.observe({testFile: 'a', ...event});
	model.startRun({retain: false});
	send({type: 'selected-test', title: 'test'});
	send({
		type: 'test-output', context: {type: 'test', title: 'test'}, label: 'log', chunk: Buffer.from('before'),
	});
	send({type: 'test-passed', title: 'test'});
	send({
		type: 'test-output', context: {type: 'test', title: 'test'}, label: 'log', chunk: Buffer.from('after'),
	});
	const result = model.files.get('a').entries[0];
	t.deepEqual(result.output.map(({chunk}) => chunk.toString()), ['before', 'after']);
	send({
		type: 'hook-finished', outputId: 0, title: 'setup', logs: [],
	});
	send({
		type: 'test-output', context: {type: 'hook', id: 0, title: 'setup'}, label: 'log', chunk: Buffer.from('hook'),
	});
	const hook = model.files.get('a').entries[1];
	t.is(hook.type, 'hook-finished');
	t.is(hook.output[0].chunk.toString(), 'hook');

	model.startRun({retain: true});
	send({type: 'selected-test', title: 'test'});
	t.is(result.output, undefined);
	send({
		type: 'test-output', context: {type: 'hook', id: 0, title: 'setup'}, label: 'log', chunk: Buffer.from('new hook'),
	});
	send({
		type: 'hook-finished', outputId: 0, title: 'setup', logs: [],
	});
	const {entries} = model.files.get('a');
	t.true(hook.stale);
	t.is(entries.at(-1).output[0].chunk.toString(), 'new hook');
	t.falsy(entries.at(-1).stale);
});

test('replaces successful hooks when their file is rerun', t => {
	const model = new ResultModel({includeQuietHooks: true});
	model.startRun({retain: false});
	model.observe({
		type: 'hook-finished', testFile: 'a', title: 'before', outputId: 0, logs: [],
	});
	model.observe({
		type: 'hook-finished', testFile: 'a', title: 'not rerun', outputId: 1, logs: ['kept'],
	});
	for (let run = 0; run < 3; run++) {
		model.startRun({retain: true});
		model.observe({type: 'selected-test', testFile: 'a', title: 'test'});
		model.observe({
			type: 'hook-finished', testFile: 'a', title: 'before', outputId: 0, logs: [],
		});
	}

	const hooks = model.files.get('a').entries.filter(entry => entry.type === 'hook-finished');
	t.is(hooks.length, 2);
	t.true(hooks.find(entry => entry.title === 'not rerun').stale);
});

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
