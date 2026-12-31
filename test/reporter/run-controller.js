import {Buffer} from 'node:buffer';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {PassThrough} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import sinon from 'sinon';

import {chalk, set as setChalk} from '../../lib/chalk.js';
import Reporter from '../../lib/reporter/reporter.js';
import ResultModel from '../../lib/reporter/result-model.js';
import RunController from '../../lib/reporter/run-controller.js';

function setup(options = {}) {
	const reporter = {
		results: new ResultModel(), reportStream: new PassThrough(),
		relativeFile: file => file.slice('/project/'.length), formatResultDetails: () => '',
		formatDiagnosticMessage: Reporter.prototype.formatDiagnosticMessage,
		formatResultTitle: Reporter.prototype.formatResultTitle,
		formatResultLines: Reporter.prototype.formatResultLines,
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
	stdin.setRawMode = raw => {
		stdin.isRaw = raw;
	};

	const filter = options.filter ?? [{pattern: 'one.js'}];
	const api = {};
	const controller = new RunController({
		api, reporter, filter, match: ['alpha'], projectDir: '/project', stdin, ...options,
	});
	return {
		controller, reporter, filter, api, stdin, stdout: reporter.reportStream,
	};
}

test('clearing results discards worker output awaiting terminal restoration', t => {
	const {controller, reporter} = setup();
	const stdStream = new PassThrough();
	stdStream.isTTY = true;
	let output = '';
	stdStream.on('data', chunk => {
		output += chunk;
	});
	reporter.stdStream = stdStream;
	controller.screen.captureOutput();
	t.teardown(() => controller.screen.restoreOutput());
	reporter.stdStream.write('worker output');
	controller.dispatch({type: 'clear'});
	controller.screen.restoreOutput();
	t.is(output, '');
});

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
	const {controller} = setup({
		projectDir: directory, invocationOptions: ['--verbose', '--watch'],
		filter: [{pattern: 'test files/*.js'}], match: ['case *'],
	});
	controller.setWatching(true);
	const manifest = path.join(directory, 'package.json');
	for (const [manager, command] of [
		['npm', 'npx ava'],
		['pnpm', 'pnpm exec ava'],
		['yarn', 'yarn exec ava'],
	]) {
		fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: {name: manager}}}));
		t.is(controller.invocation(), `${command} --verbose --watch 'test files/*.js' --match='case *'`);
	}

	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: [{name: 'pnpm'}, {name: 'pnpm'}]}}));
	t.true(controller.invocation().startsWith('pnpm exec ava '));
});

test('resume command quotes only shell-sensitive arguments', t => {
	const invocationOptions = ['--verbose', '--concurrency=2', '--require=some file.js', '--node-arguments=$HOME', '--config=it\'s'];
	const {controller} = setup({
		invocationOptions,
		filter: [{pattern: 'test/file.js', lineNumbers: [10]}, {pattern: 'test/*.js'}, {pattern: '$(printf injected)'}, {pattern: '=file.js'}],
		match: ['alpha', 'test case', '', '!slow'],
	});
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
		...invocationOptions,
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

test('resume command rebases filters and retains worker arguments and options', t => {
	const {controller} = setup({
		cwd: '/project/subdir',
		invocationOptions: ['--verbose', '--no-worker-threads', '--config=some config.js'],
		filter: [{pattern: 'tests/*.js'}, {pattern: '!tests/slow*.js'}],
		workerArgv: ['two words', '', '--option', 'it\'s', '$HOME'],
	});
	t.is(controller.invocation(), [
		'npx ava --verbose --no-worker-threads \'--config=some config.js\'',
		'\'../tests/*.js\' \'!../tests/slow*.js\'',
		'--match=alpha',
		String.raw`-- 'two words' '' --option 'it'\''s' '$HOME'`,
	].join(' '));
});

test('resume command handles missing, ambiguous, and invalid package configuration', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-resume-'));
	t.teardown(() => fs.rmSync(directory, {recursive: true, force: true}));
	const {controller, reporter} = setup({projectDir: directory});
	const messages = [];
	reporter.writeLine = message => {
		messages.push(message);
	};

	const manifest = path.join(directory, 'package.json');
	t.true(controller.invocation().startsWith('npx ava '));
	t.deepEqual(messages, []);
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {}}));
	t.true(controller.invocation().startsWith('npx ava '));
	t.deepEqual(messages, []);
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: [{name: 'yarn'}, {name: 'pnpm'}]}}));
	t.true(controller.invocation().startsWith('npx ava '));
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: {name: 'unknown; bad'}}}));
	t.true(controller.invocation().startsWith('npx ava '));
	fs.writeFileSync(manifest, JSON.stringify({devEngines: {packageManager: {name: 'bun'}}}));
	t.true(controller.invocation().startsWith('npx ava '));
	fs.writeFileSync(manifest, '{invalid');
	t.true(controller.invocation().startsWith('npx ava '));
	t.deepEqual(messages, []);
});

test('coalesces changes and retains run-all priority', t => {
	const {controller} = setup();
	controller.setRunning(true);
	controller.dispatch({type: 'rerun'});
	t.is(controller.takePending(), undefined);
	controller.dispatch({type: 'run-all'});
	controller.dispatch({type: 'title-filter', value: '\'beta*\' \'!gamma\''});
	t.deepEqual(controller.match, ['beta*', '!gamma']);
	controller.dispatch({type: 'update-snapshots'});
	t.is(controller.takePending().type, 'run-all');
	t.is(controller.takePending(), undefined);
});

test('reports which action is unavailable during a run', t => {
	const {controller} = setup();
	controller.setRunning(true);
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
	const {controller, stdout} = setup();
	const chunks = [];
	stdout.on('data', chunk => {
		chunks.push(chunk.toString());
	});
	stdout.isTTY = true;
	const inspectorUrl = 'ws://127.0.0.1:1234/test-target';
	controller.observe({type: 'debug-listening', inspectorUrl, pid: 12_345});
	t.is(chunks.join(''), `\u{1B}]52;c;${Buffer.from('12345').toString('base64')}\u{7}`);
	t.true(controller.screen.debugClipboardRequested);
	controller.observe({type: 'debug-disconnected'});
	t.false(controller.screen.debugClipboardRequested);
	stdout.isTTY = false;
	controller.observe({type: 'debug-listening', inspectorUrl});
	t.is(chunks.length, 1);
	t.false(controller.screen.debugClipboardRequested);
});

test.serial('copies complete selected results and all failures with a rerun invocation', t => {
	const colorLevel = chalk.level;
	setChalk({level: 1});
	t.teardown(() => setChalk({level: colorLevel}));

	const {controller, reporter, stdout} = setup({
		cwd: '/project/subdir',
		invocationOptions: ['--interactive', '--watch', '--verbose', '--no-worker-threads'],
		workerArgv: ['two words', '--worker-option'],
	});
	const renderer = new Reporter({
		extensions: ['js'], projectDir: '/project', reportStream: stdout, stdStream: stdout,
	});
	reporter.formatResultComponents = entry => renderer.formatResultComponents(entry);
	stdout.isTTY = true;
	controller.setWatching(true);
	controller.setRunning(true);
	const first = {
		type: 'test-failed', testFile: '/project/one.js', title: 'first', logs: ['useful log\u{1B}[2J'],
		output: [{label: 'worker', chunk: Buffer.from('worker output')}],
		err: {
			type: 'ava', assertion: 't.deepEqual()', message: 'Values differ',
			formattedDetails: [{label: 'Difference (- actual, + expected):', formatted: '- one\n+ two'}],
			source: {
				file: new URL('fixtures/source.js', import.meta.url).href, line: 2, isWithinProject: true, isDependency: false,
			},
			stack: `Error\n    at ${pathToFileURL(path.resolve('failing.test.js')).href}:4:4`,
		},
	};
	const second = {
		type: 'hook-failed', testFile: '/project/two.js', title: 'setup', stale: true,
	};
	const passed = {type: 'test-passed', testFile: '/project/one.js', title: 'passed'};
	const unexpected = {
		type: 'test-failed', testFile: '/project/one.js', title: 'unexpected pass', knownFailing: true,
	};
	reporter.results.files.set('/project/one.js', {entries: [first, passed, unexpected]});
	reporter.results.files.set('/project/two.js', {entries: [second]});
	const chunks = [];
	stdout.on('data', chunk => {
		chunks.push(chunk.toString());
	});
	const copied = () => {
		const encoded = chunks.join('').slice('\u{1B}]52;c;'.length, -1);
		return Buffer.from(encoded, 'base64').toString();
	};

	controller.dispatch({type: 'copy-selection', file: '/project/one.js', entry: first});
	t.true(copied().startsWith('# AVA failed test\n'));
	t.is(stripVTControlCharacters(controller.screen.message), 'Clipboard copy requested. Use Y to copy all failures at once.');
	t.true(controller.screen.message.includes(chalk.cyan.bold('Y')));
	t.true(copied().includes('Base path: `/project`. Relative file paths below are relative to this directory.'));
	t.false(copied().includes('## Rerun these files'));
	t.true(copied().includes('## `one.js`\n\n### first\n\n**Result:** test failed\n\n#### Logs\n\n```text\n'));
	t.false(copied().includes('│'));
	t.true(copied().includes('useful log'));
	t.true(copied().includes('#### Output: worker\n\n```text\nworker output\n```'));
	t.true(copied().includes('#### Assertion failed: `t.deepEqual()`'));
	t.true(copied().includes('#### Difference\n\n(- actual, + expected)\n\n```diff\n- one\n+ two\n```'));
	t.true(copied().includes('#### Source\n\n```text\n'));
	const stackPath = path.relative('/project', path.resolve('failing.test.js'));
	t.true(copied().includes(`#### Stack\n\n\`\`\`text\n${stackPath}:4:4\n\`\`\``));
	t.false(copied().includes('›'));
	t.false(copied().includes('file://failing.test.js'));
	t.false(copied().includes('\u{1B}'));
	t.false(copied().includes('passed'));
	t.true(copied().includes('npx ava --verbose --no-worker-threads ../one.js -- \'two words\' --worker-option'));
	t.false(copied().includes('--interactive'));
	t.false(copied().includes('--watch'));
	t.false(copied().includes('--match'));
	t.is(controller.takePending(), undefined);
	chunks.length = 0;
	controller.dispatch({type: 'copy-failures'});
	t.true(copied().startsWith('# AVA failed tests\n'));
	t.true(copied().includes('## `two.js`\n\n### setup [stale]'));
	t.true(copied().includes('**Result:** hook failed'));
	t.true(copied().includes('**Result:** test failed (unexpected pass)'));
	t.true(copied().includes('../one.js ../two.js --'));
	t.false(copied().includes('passed'));
	t.is(controller.screen.message, 'Clipboard copy requested (terminal support required)');
	chunks.length = 0;
	controller.dispatch({type: 'copy-selection', file: '/project/one.js'});
	t.true(copied().startsWith('# AVA test results\n'));
	t.true(copied().includes('### passed\n\n**Result:** test passed'));
	t.is(copied().split('## `one.js`').length - 1, 1);
	chunks.length = 0;
	controller.dispatch({type: 'copy-selection', file: '/project/one.js', entry: passed});
	t.true(copied().startsWith('# AVA passed test\n'));
	t.true(copied().includes('Run this command from `/project/subdir` to rerun the test files below:'));
	t.true(copied().includes('--no-worker-threads ../one.js --'));
});

test('copied native stacks use the stated project base even without an excerpt', t => {
	const projectDir = process.cwd();
	const {controller, reporter, stdout} = setup({projectDir});
	stdout.isTTY = true;
	const renderer = new Reporter({
		extensions: ['js'], projectDir, reportStream: stdout, stdStream: stdout,
	});
	reporter.relativeFile = file => path.relative(projectDir, file);
	reporter.formatResultComponents = entry => renderer.formatResultComponents(entry);
	const file = path.join(projectDir, 'native-stack.js');
	reporter.results.files.set(file, {
		entries: [{
			type: 'test-failed', testFile: file, title: 'native failure',
			err: {
				type: 'native', name: 'Error', originalError: {},
				stack: `Error: native failure\n    at ${file}:4:4`,
			},
		}],
	});
	const chunks = [];
	stdout.on('data', chunk => {
		chunks.push(chunk.toString());
	});
	controller.dispatch({type: 'copy-failures'});
	const encoded = chunks.join('').slice('\u{1B}]52;c;'.length, -1);
	const text = Buffer.from(encoded, 'base64').toString();
	t.true(text.includes('at native-stack.js:4:4'));
	t.false(text.includes(`at ${file}:4:4`));
});

test('Markdown copies contain backticks and embedded markup safely', t => {
	const {controller, reporter, stdout} = setup({workerArgv: ['`````']});
	stdout.isTTY = true;
	const entry = {type: 'test-failed', title: '`test`\n# heading'};
	const file = '/project/`one`.js';
	reporter.results.files.set(file, {entries: [entry]});
	reporter.formatResultComponents = () => [
		{heading: 'Logs *important*', text: '```\n# Not a heading\n````\n\u{1B}[31mcolored\u{1B}[0m'},
		{heading: 'Assertion failed', assertion: '`assert`', text: 'message'},
	];
	const chunks = [];
	stdout.on('data', chunk => {
		chunks.push(chunk.toString());
	});
	controller.dispatch({type: 'copy-failures'});
	const encoded = chunks.join('').slice('\u{1B}]52;c;'.length, -1);
	const text = Buffer.from(encoded, 'base64').toString();
	t.true(text.includes('## `` `one`.js ``\n\n### \\`test\\` \\# heading'));
	t.true(text.includes(String.raw`#### Logs \*important\*`));
	t.true(text.includes('#### Assertion failed: `` `assert` ``'));
	t.true(text.includes('`````text\n```\n# Not a heading\n````\ncolored\n`````'));
	t.true(text.startsWith('# AVA failed tests\n\nBase path: `/project`.'));
	t.true(text.includes('Run this command from the base directory to rerun the test files below:\n\n``````sh\n'));
	t.true(text.indexOf('``````sh\n') < text.indexOf('## `` `one`.js ``'));
	t.false(text.includes('\u{1B}'));
});

test('copying reports missing results or terminal support without queueing work', t => {
	const {controller, stdout} = setup();
	controller.dispatch({type: 'copy-failures'});
	t.regex(controller.screen.message, /requires a terminal/);
	stdout.isTTY = true;
	controller.dispatch({type: 'copy-failures'});
	t.is(controller.screen.message, 'No failures to copy');
	controller.dispatch({type: 'copy-selection'});
	t.regex(controller.screen.message, /Select a test/);
	t.is(controller.takePending(), undefined);
});
test('continues a debug run without claiming that a debugger attached', t => {
	const {controller, api} = setup();
	let continuations = 0;
	api.continueDebug = () => {
		continuations++;
	};

	controller.observe({
		type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target', pid: 12_345, pidAttach: true, title: 'AVA: example test',
	});
	t.is(controller.screen.debugPid, 12_345);
	t.is(controller.screen.debugTitle, 'AVA: example test');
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
	const {controller, stdout} = setup();
	const chunks = [];
	stdout.on('data', chunk => {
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
	controller.observe({type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target'});
	const capability = sinon.stub(controller.screen, 'canOpenChrome').get(() => true);
	t.teardown(() => capability.restore());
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
	t.is(controller.takePending(), undefined);
});

test('quitting watching drops queued work without aborting an active run', t => {
	const {controller} = setup();
	controller.setRunning(true);
	controller.setWatching(true);
	let isStopped = false;
	controller.onQuitWatch = () => {
		isStopped = true;
	};

	controller.dispatch({type: 'run-all'});
	controller.dispatch({type: 'leave'});
	t.true(isStopped);
	t.false(controller.watching);
	t.false(controller.closed);
	t.is(controller.takePending(), undefined);
});

test('search uses editable glob and title filters', t => {
	const {controller, reporter} = setup();
	reporter.results.files.set('/project/one.js', {entries: [{title: 'beta'}]});
	t.false(controller.matches('/project/one.js'));
	reporter.results.files.get('/project/one.js').entries.push({title: 'alpha'});
	t.true(controller.matches('/project/one.js'));
	t.true(controller.matches('/project/one.js', {title: 'alpha'}));
	t.false(controller.matches('/project/two.js', {title: 'alpha'}));
	t.false(controller.matches('/project/one.js', {title: 'beta'}));
	controller.dispatch({type: 'file-filter', value: '\'**/*.js\''});
	t.true(controller.matches('/project/two.js', {title: 'alpha'}));
});

test('filter editors show current patterns and clear only the selected filter', t => {
	const {controller, stdin} = setup({
		filter: [{pattern: 'dir/it\'s a.test.js', lineNumbers: [2, 7]}, {pattern: '**/*.js', lineNumbers: null}],
		match: ['it\'s a test', '!other*'],
	});
	const {screen} = controller;
	t.is(screen.filterInputs['file-filter'], String.raw`'dir/it'\''s a.test.js:2,7' **/*.js`);
	t.is(screen.filterInputs['title-filter'], String.raw`'it'\''s a test' !other*`);
	controller.open();
	t.teardown(() => screen.close());
	stdin.emit('keypress', 'p', {});
	t.true(screen.screenLines.some(line => stripVTControlCharacters(line).startsWith('File patterns (empty clears): ')));
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('Ctrl+u empty input'));
	stdin.emit('keypress', '', {name: 'return'});
	t.deepEqual(controller.filter, [{pattern: 'dir/it\'s a.test.js', lineNumbers: [2, 7]}, {pattern: '**/*.js', lineNumbers: null}]);
	stdin.emit('keypress', 't', {});
	stdin.emit('keypress', '', {name: 'return'});
	t.deepEqual(controller.match, ['it\'s a test', '!other*']);
	stdin.emit('keypress', 'p', {});
	stdin.emit('keypress', '', {name: 'u', ctrl: true});
	t.is(screen.input, '');
	t.true(stripVTControlCharacters(screen.commandLine(100)).includes('Enter clear filter'));
	stdin.emit('keypress', '', {name: 'return'});
	t.deepEqual(controller.filter, []);
	t.deepEqual(controller.match, ['it\'s a test', '!other*']);
	stdin.emit('keypress', 't', {});
	stdin.emit('keypress', '', {name: 'u', ctrl: true});
	stdin.emit('keypress', '', {name: 'escape'});
	t.deepEqual(controller.match, ['it\'s a test', '!other*']);
	stdin.emit('keypress', 't', {});
	stdin.emit('keypress', '', {name: 'u', ctrl: true});
	stdin.emit('keypress', '', {name: 'return'});
	t.deepEqual(controller.match, []);
	t.is(controller.takePending().type, 'rerun');
});

test('restores input and releases lifecycle handlers even if output replay fails', t => {
	const {controller, reporter, stdin} = setup();
	const {close} = controller.screen;
	const signalListeners = process.listeners('SIGINT');
	const exitListeners = process.listeners('exit');
	t.teardown(() => {
		controller.screen.close = close;
		controller.close();
	});

	controller.start();
	t.true(stdin.isRaw);
	controller.screen.close = () => {
		throw new Error('Cannot replay output');
	};

	t.throws(() => controller.close(), {message: 'Cannot replay output'});
	t.false(stdin.isRaw);
	t.false(stdin.readableFlowing);
	t.false(reporter.canInteract);
	t.deepEqual(process.listeners('SIGINT'), signalListeners);
	t.deepEqual(process.listeners('exit'), exitListeners);
});

test('watch toggles leave the screen and active run intact, and debug toggles disconnect', t => {
	const {controller, api, reporter} = setup();
	controller.setRunning(true);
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

	api.disconnectDebug = () => {
		disconnects++;
	};

	controller.dispatch({type: 'watch'});
	t.true(controller.watching);
	t.true(controller.screen.watching);
	t.true(reporter.watching);
	controller.dispatch({type: 'watch'});
	t.is(starts, 1);
	t.is(stops, 1);
	t.false(controller.watching);
	t.false(controller.screen.watching);
	t.false(reporter.watching);
	t.true(controller.screen.isOpen);
	t.true(controller.running);
	t.false(controller.closed);
	controller.observe({type: 'debug-listening', inspectorUrl: 'ws://127.0.0.1:9229/target'});
	controller.screen.handleKey('d', {});
	t.is(disconnects, 1);
	t.is(controller.takePending(), undefined);
});
