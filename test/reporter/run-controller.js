import {Buffer} from 'node:buffer';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {PassThrough} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import sinon from 'sinon';

import ResultModel from '../../lib/reporter/result-model.js';
import RunController from '../../lib/reporter/run-controller.js';

function setup() {
	const reporter = {
		results: new ResultModel(), navigation: {invalidate() {}}, reportStream: new PassThrough(),
		relativeFile: file => file.slice('/project/'.length), formatResultDetails: () => '',
	};
	const stdin = new PassThrough();
	stdin.setRawMode = raw => {
		stdin.isRaw = raw;
	};

	const filter = [{pattern: 'one.js'}];
	const controller = new RunController({
		api: {}, reporter, filter, match: ['alpha'], projectDir: '/project', stdin,
	});
	return {controller, reporter, filter};
}

test('run all and selection override filters only for that run', t => {
	const {controller, filter} = setup();
	const all = controller.runOptions({type: 'run-all', file: '/project/one.js'});
	t.deepEqual(all.filter, []);
	t.deepEqual(all.files, []);
	t.deepEqual(all.runtimeOptions.match, []);
	const selected = controller.runOptions({type: 'rerun-selection', file: '/project/two.js', title: '*literal*'});
	t.deepEqual(selected.files, ['/project/two.js']);
	t.is(selected.runtimeOptions.exactTitle, '*literal*');
	const debug = controller.runOptions({type: 'debug', file: '/project/two.js', title: '*literal*'});
	t.deepEqual(debug.files, ['/project/two.js']);
	t.deepEqual(debug.runtimeOptions.match, []);
	t.is(debug.runtimeOptions.exactTitle, '*literal*');
	t.is(controller.screen.debugTestTitle, '*literal*');
	t.is(controller.runOptions({type: 'debug', file: '/project/two.js'}).runtimeOptions.exactTitle, undefined);
	const rerun = controller.runOptions({type: 'rerun', file: '/project/two.js'});
	t.deepEqual(rerun.filter, filter);
	t.deepEqual(rerun.runtimeOptions.match, ['alpha']);
	t.deepEqual(rerun.files, []);
});

test('resume command follows the project package manager and preserves filters', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-resume-'));
	t.teardown(() => fs.rmSync(directory, {recursive: true, force: true}));
	const {controller} = setup();
	controller.projectDir = directory;
	controller.watching = true;
	controller.invocationOptions = ['--verbose', '--watch'];
	controller.filter = [{pattern: 'test files/*.js'}];
	controller.match = ['case *'];
	const manifest = path.join(directory, 'package.json');
	for (const [manager, command] of [
		['npm', 'npm exec -- ava'],
		['pnpm', 'pnpm exec ava'],
		['yarn', 'yarn exec ava'],
		['bun', 'bun x ava'],
	]) {
		fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: {name: manager}}}));
		t.is(controller.invocation(), `${command} --verbose --watch 'test files/*.js' --match='case *'`);
	}

	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: [{name: 'pnpm'}, {name: 'pnpm'}]}}));
	t.true(controller.invocation().startsWith('pnpm exec ava '));
});

test('resume command quotes only shell-sensitive arguments', t => {
	const {controller} = setup();
	controller.invocationOptions = ['--verbose', '--concurrency=2', '--require=some file.js', '--node-arguments=$HOME', '--config=it\'s'];
	controller.filter = [{pattern: 'test/file.js', lineNumbers: [10]}, {pattern: 'test/*.js'}, {pattern: '$(printf injected)'}, {pattern: '=file.js'}];
	controller.match = ['alpha', 'test case', '', '!slow'];
	const invocation = controller.invocation();
	t.is(invocation, [
		'npx ava --verbose --concurrency=2',
		String.raw`'--require=some file.js' '--node-arguments=$HOME' '--config=it'\''s'`,
		'test/file.js:10 \'test/*.js\' \'$(printf injected)\' \'=file.js\'',
		'--match=alpha --match=\'test case\' --match=\'\' --match=\'!slow\'',
	].join(' '));
	if (process.platform === 'win32') {
		return;
	}

	const arguments_ = invocation.slice('npx ava '.length);
	const output = childProcess.execFileSync('/bin/sh', ['-c', String.raw`set -- ${arguments_}; printf '%s\0' "$@"`], {encoding: 'utf8'});
	t.deepEqual(output.split('\0').slice(0, -1), [
		...controller.invocationOptions,
		'test/file.js:10',
		'test/*.js',
		'$(printf injected)',
		'=file.js',
		'--match=alpha',
		'--match=test case',
		'--match=',
		'--match=!slow',
	]);
});

test('resume command handles missing, ambiguous, and invalid package configuration', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-resume-'));
	t.teardown(() => fs.rmSync(directory, {recursive: true, force: true}));
	const {controller, reporter} = setup();
	const messages = [];
	reporter.writeLine = message => {
		messages.push(message);
	};

	controller.projectDir = directory;
	const manifest = path.join(directory, 'package.json');
	t.true(controller.invocation().startsWith('npx ava '));
	t.deepEqual(messages, []);
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {}}));
	t.true(controller.invocation().startsWith('npx ava '));
	t.deepEqual(messages, []);
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: [{name: 'yarn'}, {name: 'pnpm'}]}}));
	t.true(controller.invocation().startsWith('npx ava '));
	t.regex(messages.pop(), /Could not determine a supported package manager/);
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: {name: 'unknown; bad'}}}));
	t.true(controller.invocation().startsWith('npx ava '));
	t.regex(messages.pop(), /Could not determine a supported package manager/);
	fs.writeFileSync(manifest, '{invalid');
	t.true(controller.invocation().startsWith('npx ava '));
	t.regex(messages.pop(), /Could not read package.json/);
	t.deepEqual(messages, []);
});

test('coalesces changes and retains run-all priority', t => {
	const {controller} = setup();
	controller.running = true;
	controller.dispatch({type: 'rerun'});
	t.is(controller.pending, undefined);
	controller.dispatch({type: 'run-all'});
	controller.dispatch({type: 'title-filter', value: '\'beta*\' \'!gamma\''});
	t.is(controller.pending.type, 'run-all');
	t.deepEqual(controller.match, ['beta*', '!gamma']);
	controller.dispatch({type: 'update-snapshots'});
	t.is(controller.pending.type, 'run-all');
});

test('reports which action is unavailable during a run', t => {
	const {controller} = setup();
	controller.running = true;
	for (const [type, message] of [
		['rerun-failures', 'Rerunning failures is available after this run'],
		['update-snapshots', 'Updating snapshots is available after this run'],
		['clear', 'Clearing results is available after this run'],
		['debug', 'Debugging is available after this run'],
		['rerun-selection', 'Rerunning the selection is available after this run'],
	]) {
		controller.dispatch({type, file: '/project/one.js'});
		t.is(controller.screen.message, message);
	}
});

test('requests a terminal clipboard copy of the debugger PID', t => {
	const {controller} = setup();
	const chunks = [];
	controller.stdout.on('data', chunk => {
		chunks.push(chunk.toString());
	});
	controller.stdout.isTTY = true;
	const inspectorUrl = 'ws://127.0.0.1:1234/test-target';
	controller.observe({type: 'debug-listening', inspectorUrl, pid: 12_345});
	t.is(chunks.join(''), `\u{1B}]52;c;${Buffer.from('12345').toString('base64')}\u{7}`);
	t.true(controller.screen.debugClipboardRequested);
	controller.observe({type: 'debug-disconnected'});
	t.false(controller.screen.debugClipboardRequested);
	controller.stdout.isTTY = false;
	controller.observe({type: 'debug-listening', inspectorUrl});
	t.is(chunks.length, 1);
	t.false(controller.screen.debugClipboardRequested);
});

test('continues a debug run without claiming that a debugger attached', t => {
	const {controller} = setup();
	let continuations = 0;
	controller.api.continueDebug = () => {
		continuations++;
	};

	controller.screen.debugOffset = 5;
	controller.observe({
		type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target', pid: 12_345, pidAttach: true, title: 'AVA: example test',
	});
	t.is(controller.screen.debugPid, 12_345);
	t.is(controller.screen.debugTitle, 'AVA: example test');
	t.is(controller.screen.debugOffset, 0);
	t.true(controller.screen.debugPidAttach);
	controller.dispatch({type: 'continue-debug'});
	t.is(continuations, 1);
	controller.observe({type: 'debug-continued'});
	t.false(controller.screen.debugAttached);
	t.false(controller.screen.showDebugView);
	t.is(controller.screen.message, 'Continued; resume in the debugger if paused');
	controller.observe({type: 'debug-disconnected'});
	t.is(controller.screen.debugPid, undefined);
	t.is(controller.screen.debugTitle, undefined);
	t.false(controller.screen.debugPidAttach);
});

test('debug transitions fully repaint after native inspector output', t => {
	const {controller} = setup();
	const chunks = [];
	controller.stdout.on('data', chunk => {
		chunks.push(chunk.toString());
	});
	controller.screen.open();
	t.teardown(() => controller.screen.close());
	for (const event of [
		{type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target'},
		{type: 'debug-attached'},
		{type: 'debug-continued'},
		{type: 'debug-disconnected'},
		{type: 'debug-released'},
	]) {
		chunks.length = 0;
		controller.observe(event);
		t.true(chunks.join('').includes('\u{1B}[H\u{1B}[2J'), event.type);
	}
});

test.serial('opens Chrome explicitly and reports launch failures', t => {
	const execFile = sinon.stub(childProcess, 'execFile');
	t.teardown(() => execFile.restore());
	const {controller} = setup();
	controller.debugging = true;
	controller.screen.canOpenChrome = true;
	controller.dispatch({type: 'open-chrome'});
	t.is(controller.screen.message, 'Opening Chrome');
	t.deepEqual(execFile.firstCall.args.slice(0, 2), ['open', ['-a', 'Google Chrome', 'chrome://inspect/#devices']]);
	execFile.firstCall.args[2](new Error('Chrome unavailable'));
	t.is(controller.screen.message, 'Could not open Chrome; open chrome://inspect/#devices manually');
	controller.dispatch({type: 'open-chrome'});
	execFile.secondCall.args[2](null);
	t.is(controller.screen.message, 'Opened Chrome');
});

test('clear removes results and output, not filters or pending execution', t => {
	const {controller, reporter, filter} = setup();
	reporter.results.observe({type: 'test-passed', testFile: '/project/one.js', title: 'alpha'});
	reporter.results.output.push({text: 'raw output'});
	controller.dispatch({type: 'clear'});
	t.is(reporter.results.files.size, 0);
	t.deepEqual(reporter.results.output, []);
	t.deepEqual(controller.filter, filter);
	t.is(controller.pending, undefined);
});

test('quitting watching drops queued work without aborting an active run', t => {
	const {controller} = setup();
	controller.running = true;
	controller.watching = true;
	let isStopped = false;
	controller.onQuitWatch = () => {
		isStopped = true;
	};

	controller.dispatch({type: 'run-all'});
	controller.dispatch({type: 'leave'});
	t.true(isStopped);
	t.false(controller.watching);
	t.false(controller.closed);
	t.is(controller.pending, undefined);
});

test('search uses editable glob and title filters', t => {
	const {controller} = setup();
	controller.reporter.results.files.set('/project/one.js', {entries: [{title: 'beta'}]});
	t.false(controller.matches('/project/one.js'));
	controller.reporter.results.files.get('/project/one.js').entries.push({title: 'alpha'});
	t.true(controller.matches('/project/one.js'));
	t.true(controller.matches('/project/one.js', {title: 'alpha'}));
	t.false(controller.matches('/project/two.js', {title: 'alpha'}));
	t.false(controller.matches('/project/one.js', {title: 'beta'}));
	controller.dispatch({type: 'file-filter', value: '\'**/*.js\''});
	t.true(controller.matches('/project/two.js', {title: 'alpha'}));
});

test('filter editors show current patterns and clear only the selected filter', t => {
	const {controller} = setup();
	const {screen} = controller;
	t.is(screen.filterInputs['file-filter'], 'one.js');
	t.is(screen.filterInputs['title-filter'], 'alpha');
	controller.filter = [{pattern: 'dir/it\'s a.test.js', lineNumbers: [2, 7]}, {pattern: '**/*.js', lineNumbers: null}];
	controller.match = ['it\'s a test', '!other*'];
	controller.updateFilters();
	controller.open();
	t.teardown(() => screen.close());
	screen.onKeypress('p', {});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).startsWith('File patterns (empty clears): ')));
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('Ctrl+u empty input'));
	screen.onKeypress('', {name: 'return'});
	t.deepEqual(controller.filter, [{pattern: 'dir/it\'s a.test.js', lineNumbers: [2, 7]}, {pattern: '**/*.js', lineNumbers: null}]);
	screen.onKeypress('t', {});
	screen.onKeypress('', {name: 'return'});
	t.deepEqual(controller.match, ['it\'s a test', '!other*']);
	screen.onKeypress('p', {});
	screen.onKeypress('', {name: 'u', ctrl: true});
	t.is(screen.input, '');
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('Enter clear filter'));
	screen.onKeypress('', {name: 'return'});
	t.deepEqual(controller.filter, []);
	t.deepEqual(controller.match, ['it\'s a test', '!other*']);
	screen.onKeypress('t', {});
	screen.onKeypress('', {name: 'u', ctrl: true});
	screen.onKeypress('', {name: 'escape'});
	t.deepEqual(controller.match, ['it\'s a test', '!other*']);
	screen.onKeypress('t', {});
	screen.onKeypress('', {name: 'u', ctrl: true});
	screen.onKeypress('', {name: 'return'});
	t.deepEqual(controller.match, []);
	t.is(controller.pending.type, 'rerun');
});

test('restores input and releases lifecycle handlers even if output replay fails', t => {
	const {controller, reporter} = setup();
	const {close} = controller.screen;
	t.teardown(() => {
		controller.screen.close = close;
		controller.close();
	});

	controller.start();
	t.true(controller.stdin.isRaw);
	controller.screen.close = () => {
		throw new Error('Cannot replay output');
	};

	t.throws(() => controller.close(), {message: 'Cannot replay output'});
	t.false(controller.stdin.isRaw);
	t.false(controller.stdin.readableFlowing);
	t.false(reporter.canInteract);
	t.false(process.listeners('SIGINT').includes(controller.onSignal));
	t.false(process.listeners('exit').includes(controller.onExit));
});

test('watch toggles leave the screen and active run intact, and debug toggles disconnect', t => {
	const {controller} = setup();
	controller.running = true;
	controller.open();
	t.teardown(() => controller.screen.close());
	let starts = 0;
	let stops = 0;
	let disconnects = 0;
	controller.onWatch = () => {
		starts++;
	};

	controller.onQuitWatch = () => {
		stops++;
	};

	controller.onDisconnect = () => {
		disconnects++;
	};

	controller.dispatch({type: 'watch'});
	controller.dispatch({type: 'watch'});
	t.is(starts, 1);
	t.is(stops, 1);
	t.false(controller.watching);
	t.true(controller.screen.isOpen);
	t.true(controller.running);
	t.false(controller.closed);
	controller.debugging = true;
	controller.screen.debugging = true;
	controller.screen.handleKey('d', {});
	t.is(disconnects, 1);
	t.is(controller.pending, undefined);
});
