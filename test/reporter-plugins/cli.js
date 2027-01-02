import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

import test from '@ava/test';
import {execaNode} from 'execa';
import {temporaryDirectoryTask} from 'tempy';

import {available as watchAvailable} from '../../lib/watcher.js';
import {fixture, resolveFixtureDirectory, spawnFixture} from '../helpers/exec.js';

const cwd = resolveFixtureDirectory();
const monitor = pathToFileURL(path.join(cwd, 'monitor.js')).href;
const cli = new URL('../../entrypoints/cli.js', import.meta.url);
const entry = new URL('../../entrypoints/main.js', import.meta.url).href;
const terminal = new URL('../reporter/fixtures/interactive-terminal.js', import.meta.url).href;
const subprocessTimeout = 60_000;

const run = (args, scenario, options = {}) => fixture(args, {
	cwd,
	env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: scenario},
	nodeOptions: ['--import', monitor],
	reject: false,
	...options,
});

test('a stdout claimant crash aborts the CLI run', async t => {
	const {exitCode, stderr} = await run(['--tap', '--timeout=1s', 'pending.js'], 'crash');
	t.is(exitCode, 1);
	t.regex(stderr, /Plugin tap: observation failed/);
	t.false(stderr.includes('flush timed out'));
});

test('delivers startup and live notices to the stdout reporter without failing successful tests', async t => {
	const {exitCode, stdout, stderr} = await run(['--tap', 'basic.js'], 'notices');
	t.is(exitCode, 0);
	t.true(stdout.includes('Startup notice'));
	t.true(stdout.includes('Waiting for service'));
	t.true(stdout.includes('Service ready'));
	t.true(stdout.includes('File notice'));
	t.is((stdout.match(/Waiting for service/g) ?? []).length, 1);
	t.is((stdout.match(/Service ready/g) ?? []).length, 1);
	t.false(stderr.includes('Startup notice'));
	t.false(stderr.includes('File notice'));
});

test('invalid live notices abort through the plugin failure path', async t => {
	const {exitCode, stderr} = await run(['--tap', 'pending.js'], 'invalid-notice');
	t.is(exitCode, 1);
	t.regex(stderr, /Plugin tap: Invalid notice/);
});

test('a plugin crash after fail-fast stops pending workers', async t => {
	t.timeout(90_000);
	const {exitCode, stderr, timedOut} = await run(
		['--tap', '--timeout=2m', '--fail-fast', '--concurrency=2', 'failure.js', 'pending.js'],
		'fail-fast-crash',
		{timeout: subprocessTimeout},
	);
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /observation failed after test failure/);
});

test.runIf(process.platform !== 'win32')('SIGINT shortens a flush after fail-fast', async t => {
	t.timeout(90_000);
	const child = spawnFixture(['--tap', '--timeout=2m', '--fail-fast', 'failure.js'], {
		cwd,
		env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: 'flush-hang'},
		nodeOptions: ['--import', monitor],
		reject: false,
		timeout: subprocessTimeout,
	});
	t.teardown(() => {
		if (child.exitCode === null) {
			child.kill();
		}
	});
	let output = '';
	for await (const chunk of child.stdout.iterator({destroyOnReturn: false})) {
		output += chunk;
		if (output.includes('"type":"run-end"')) {
			break;
		}
	}

	t.true(output.includes('"type":"run-end"'));
	child.kill('SIGINT');
	const {exitCode, stderr, timedOut} = await child;
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /reporter-plugin-interrupted/);
	t.regex(stderr, /flush timed out/);
});

test('closes the plugin host if setup fails before the run starts', async t => {
	t.timeout(90_000);
	await temporaryDirectoryTask(async directory => {
		const cache = path.join(directory, 'node_modules', '.cache', 'ava');
		await mkdir(cache, {recursive: true});
		await Promise.all([
			writeFile(path.join(cache, 'failing-tests.json'), '{}'),
			writeFile(path.join(directory, 'ava.config.mjs'), 'export default {files: ["*.test.js"]};'),
			writeFile(path.join(directory, 'first.test.js'), ''),
			writeFile(path.join(directory, 'second.test.js'), ''),
		]);
		const {exitCode, stderr, timedOut} = await run(['--tap'], undefined, {cwd: directory, timeout: subprocessTimeout});
		t.false(timedOut);
		t.is(exitCode, 1);
		t.regex(stderr, /includes is not a function/);
	});
});

test('a plugin crash without a stdout claim aborts the CLI run', async t => {
	t.timeout(90_000);
	const {exitCode, stderr, timedOut} = await run(['--tap', '--timeout=2m', 'pending.js'], 'no-stdout', {timeout: subprocessTimeout});
	t.false(timedOut);
	t.is(exitCode, 1);
	t.regex(stderr, /Plugin tap: observation failed/);
	t.false(stderr.includes('flush timed out'));
});

test('interactive mode rejects a plugin claiming stdout', async t => {
	const {exitCode, stderr} = await execaNode(cli, ['--tap', '--interactive', 'basic.js'], {
		cwd, env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: 'normal'},
		nodeOptions: ['--import', monitor, '--import', terminal], reject: false,
	});
	t.is(exitCode, 1);
	t.regex(stderr, /Interactive mode is unavailable when a reporter plugin claims stdout/);
});

for (const mode of ['interactive', 'watch']) {
	test.serial.runIf(mode !== 'watch' || watchAvailable(cwd))(`${mode} works with a notice-only plugin`, async t => {
		t.timeout(90_000);
		const child = execaNode(cli, ['--tap', `--${mode}`, '--no-color', 'basic.js'], {
			cwd, env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: 'notice-only'},
			nodeOptions: ['--import', monitor, '--import', terminal], reject: false, timeout: subprocessTimeout,
		});
		t.teardown(() => {
			if (child.exitCode === null) {
				child.kill('SIGKILL');
			}
		});
		let output = '';
		const signal = AbortSignal.timeout(30_000);
		while (!output.includes('✦ 1 passed')) {
			const [chunk] = await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
			output += chunk;
		}

		child.stdin.write('n');
		while (!output.includes('Notice-only plugin is ready')) {
			const [chunk] = await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
			output += chunk;
		}

		t.true(output.includes('Notice-only plugin is ready'), output);
		child.stdin.write('nq');
		const result = await child;
		t.is(result.exitCode, 0, result.stderr);
	});
}

for (const [mode, scenario] of [
	['interactive', 'no-stdout'],
	['watch', 'no-stdout'],
	['interactive', 'passive-end-failure'],
	['watch', 'passive-end-failure'],
]) {
	test.serial.runIf(mode !== 'watch' || watchAvailable(cwd))(`${mode} handles a plugin failure during the initial run (${scenario})`, async t => {
		t.timeout(90_000);
		const {exitCode, stderr, timedOut} = await execaNode(cli, ['--tap', `--${mode}`, 'basic.js'], {
			cwd, env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: scenario},
			nodeOptions: ['--import', monitor, '--import', terminal], reject: false, timeout: subprocessTimeout,
		});
		t.false(timedOut);
		t.is(exitCode, 1, stderr);
		t.regex(stderr, /Plugin tap: observation failed/);
		t.is((stderr.match(/Plugin tap: observation failed/g) ?? []).length, 1, stderr);
		t.notRegex(stderr, /AggregateError|BroadcastChannel is closed|UnhandledPromiseRejection|node:internal/);
	});
}

for (const [mode, scenario] of [
	['interactive', 'passive'],
	['watch', 'passive'],
	['on-demand', 'passive'],
	['interactive', 'passive-failure'],
	['watch', 'passive-failure'],
	['interactive', 'passive-stream-failure'],
	['watch', 'passive-stream-failure'],
	['interactive', 'passive-idle-failure'],
	['watch', 'passive-idle-failure'],
]) {
	test.serial.runIf(mode !== 'watch' || watchAvailable(cwd))(`${mode} supports an unclaimed reporter across reruns (${scenario})`, async t => {
		t.timeout(90_000);
		await temporaryDirectoryTask(async directory => {
			const trace = path.join(directory, 'plugin-trace.log');
			const project = path.join(directory, 'project');
			const testFile = path.join(project, 'test.mjs');
			const source = `import test from ${JSON.stringify(entry)};\ntest('example', async t => {
	await new Promise(resolve => setTimeout(resolve, 300));
	t.pass();
});\n`;
			await mkdir(project);
			await writeFile(trace, '');
			await writeFile(testFile, source);
			const child = execaNode(cli, ['--tap', ...mode === 'on-demand' ? [] : [`--${mode}`], '--no-color', 'test.mjs'], {
				cwd: project,
				env: {
					AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '0', PLUGIN_TEST_SCENARIO: scenario, PLUGIN_TEST_TRACE: trace,
				},
				nodeOptions: ['--import', monitor, '--import', terminal], reject: false, timeout: subprocessTimeout,
			});
			t.teardown(() => {
				if (child.exitCode === null) {
					child.kill('SIGKILL');
				}
			});
			let stderr = '';
			let stdout = '';
			child.stdout.on('data', chunk => {
				stdout += chunk;
			});
			child.stderr.on('data', chunk => {
				stderr += chunk;
			});
			const readMessages = async () => {
				const text = await readFile(trace, 'utf8');
				return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
			};

			const waitFor = async (type, runId) => {
				const deadline = Date.now() + 30_000;
				while (Date.now() < deadline) {
					const messages = await readMessages(); // eslint-disable-line no-await-in-loop
					if (messages.some(message => message.type === type && message.runId === runId)) {
						return;
					}

					await delay(25); // eslint-disable-line no-await-in-loop
				}

				throw new Error(`Timed out waiting for ${type} ${runId}: ${stderr}`);
			};

			const waitForSummary = async (summary = '✦ 1 passed') => {
				const deadline = Date.now() + 30_000;
				while (Date.now() < deadline) {
					if (stdout.includes(summary)) {
						return;
					}

					await delay(25); // eslint-disable-line no-await-in-loop
				}

				throw new Error(`Timed out waiting for the summary: ${stdout}\n${stderr}`);
			};

			if (mode === 'on-demand') {
				await waitFor('run-start', 1);
				child.stdin.write('i');
			}

			await waitFor('run-end', 1);
			if (mode === 'on-demand') {
				t.true(stdout.includes('\u{1B}[?1049h'), stdout);
			}

			if (scenario === 'passive-idle-failure') {
				const result = await child;
				t.is(result.exitCode, 1, result.stderr);
				t.regex(result.stderr, /Plugin tap: observation failed while idle/);
				t.notRegex(result.stderr, /AggregateError|BroadcastChannel is closed|UnhandledPromiseRejection|node:internal/);
				return;
			}

			await waitForSummary();
			await delay(50);
			stdout = '';
			if (mode === 'watch' && scenario !== 'passive-failure') {
				await delay(150);
				const changedSource = scenario === 'passive' ? source.replace('t.pass()', 't.fail()') : source;
				await writeFile(testFile, `${changedSource}\n// Trigger a watch rerun.\n`);
			} else {
				child.stdin.write('r');
			}

			if (scenario === 'passive-failure') {
				const result = await child;
				t.is(result.exitCode, 1, result.stderr);
				t.regex(result.stderr, /Plugin tap: observation failed during rerun/);
				t.notRegex(result.stderr, /UnhandledPromiseRejection|BroadcastChannel is closed/);
				return;
			}

			await waitFor('run-end', 2);
			await waitForSummary(mode === 'watch' && scenario === 'passive' ? '✦ 1 failed' : undefined);
			child.stdin.write('q');
			const result = await child;
			t.is(result.exitCode, scenario === 'passive-stream-failure' ? 1 : 0, result.stderr);
			if (scenario === 'passive-stream-failure') {
				t.regex(result.stderr, /Plugin tap: observation failed at stream end/);
				t.notRegex(result.stderr, /AggregateError|BroadcastChannel is closed|UnhandledPromiseRejection|node:internal/);
			}

			const messages = await readMessages();
			t.deepEqual(messages.filter(message => ['run-start', 'run-end', 'end-of-stream'].includes(message.type))
				.map(({type, runId}) => [type, runId]), [
				['run-start', 1], ['run-end', 1], ['run-start', 2], ['run-end', 2], ['end-of-stream', undefined],
			]);
			t.deepEqual(messages.filter(message => message.type === 'run-end').map(message => message.suggestedExitCode),
				[0, mode === 'watch' && scenario === 'passive' ? 1 : 0]);
		});
	});
}

test('undeclared namespaced flags load the plugin then fail parsing', async t => {
	const {exitCode, stdout, stderr} = await run(['--tap-extra=value', '--tap-unknown'], 'normal');
	t.is(exitCode, 1);
	t.is(stdout, '');
	t.regex(stderr, /reporter-plugin-thread/);
	t.regex(stderr, /Unknown argument: tap-unknown/);
});
