import {Buffer} from 'node:buffer';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import ava from '@ava/test';
import {execaNode} from 'execa';
import figures from 'figures';

import {available as watchAvailable} from '../../lib/watcher.js';

// Each test spawns AVA workers; running them together can exhaust CI runners.
const test = ava.serial;

const cli = fileURLToPath(new URL('../../entrypoints/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('../../test-tap/fixture/', import.meta.url));
const sortFixture = fileURLToPath(new URL('../../test-tap/fixture/sort-tests/', import.meta.url));
const interactiveFixture = fileURLToPath(new URL('fixtures/', import.meta.url));
const interactiveTerminal = new URL('fixtures/interactive-terminal.js', import.meta.url).href;
const root = fileURLToPath(new URL('../../', import.meta.url));
const outputFixture = fileURLToPath(new URL('fixtures/output-stream.js', import.meta.url));
const rawOutputFixture = fileURLToPath(new URL('fixtures/raw-output.js', import.meta.url));
const workerOutputExitFixture = fileURLToPath(new URL('fixtures/worker-output-exit.js', import.meta.url));
const workerOutputInheritedFixture = fileURLToPath(new URL('fixtures/worker-output-inherited.js', import.meta.url));
const workerOutputWriteError = new URL('fixtures/worker-output-write-error.js', import.meta.url).href;
const timeoutOutputFixture = fileURLToPath(new URL('fixtures/output-timeout.js', import.meta.url));
const pendingOutputFixture = fileURLToPath(new URL('fixtures/output-pending.js', import.meta.url));
const timeoutRunningFixture = fileURLToPath(new URL('fixtures/timeout-running.js', import.meta.url));
const timeoutHookFixture = fileURLToPath(new URL('fixtures/timeout-hook.js', import.meta.url));
const macroSourceFixture = fileURLToPath(new URL('fixtures/macro-source.js', import.meta.url));
const pipeQuickFixture = fileURLToPath(new URL('fixtures/pipe-quick.js', import.meta.url));
const ttySimulator = new URL('../helpers/simulate-tty.js', import.meta.url).href;

const run = (args, cwd = fixture, isCi = false) => execaNode(cli, args, {
	cwd,
	env: {AVA_FORCE_CI: isCi ? 'ci' : 'not-ci', AVA_FAKE_SCM_ROOT: '.fake-root'},
});

for (const [description, mode] of [['input and output', ''], ['output', 'input'], ['input', 'output']]) {
	test(`watch rejects piped ${description}`, async t => {
		const error = await t.throwsAsync(execaNode(cli, ['--watch', pipeQuickFixture], {
			cwd: root,
			env: {AVA_FORCE_CI: 'not-ci', AVA_SIMULATE_TTY: mode},
			nodeOptions: ['--import', ttySimulator],
			timeout: 5000,
		}));
		t.true(error.stderr.includes('Watch mode requires a terminal for standard input and output.'), error.stderr);
		t.false(error.stdout.includes('AVA Results'));
	});
}

for (const workerArgs of [[], ['--no-worker-threads']]) {
	test(`attributes buffered and late output to its async owner (${workerArgs.length > 0 ? 'process' : 'thread'})`, async t => {
		const {stdout, stderr} = await run([...workerArgs, outputFixture], root);
		const first = stdout.slice(stdout.indexOf('PASS first'), stdout.indexOf('PASS second'));
		const second = stdout.slice(stdout.indexOf('PASS second'), stdout.indexOf('Summary'));
		t.true(first.includes('first output'), stdout);
		t.true(first.includes('first instant'), stdout);
		t.true(first.includes('first late output'), stdout);
		t.false(first.includes('second output'), stdout);
		t.true(second.includes('second output'), stdout);
		t.true(second.includes('second instant'), stdout);
		t.true(stdout.includes('before hook'), stdout);
		t.true(stdout.includes('before instant'), stdout);
		t.is((stdout.match(/before log/g) ?? []).length, 1, stdout);
		t.true(stdout.includes('after hook'), stdout);
		t.true(stdout.includes('Unattributed output: shared logger'), stdout);
		t.true(stdout.includes('outside a test'), stdout);
		t.false(stderr.includes('first output'));
	});
}

for (const workerArgs of [[], ['--no-worker-threads']]) {
	test(`saves complete separate worker streams (${workerArgs.length > 0 ? 'process' : 'thread'})`, async t => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
		t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
		const out = path.join(directory, 'stdout');
		const errorOutput = path.join(directory, 'stderr');
		await fs.writeFile(out, 'old stdout');
		await fs.writeFile(errorOutput, 'old stderr');
		const {stdout, stderr} = await run([...workerArgs, `--write-worker-stdout=${out}`, `--write-worker-stderr=${errorOutput}`, rawOutputFixture], root);
		t.true(stdout.includes('PASS 1 passed'));
		t.true(stdout.includes('134464 preceding bytes omitted'));
		t.true(stdout.includes('Worker stdout & stderr'));
		t.true(stdout.indexOf('Worker stdout & stderr') < stdout.indexOf('Summary'));
		t.is(stderr, '');
		t.is(await fs.readFile(out, 'utf8'), 'a'.repeat(100_000));
		t.is(await fs.readFile(errorOutput, 'utf8'), 'b'.repeat(100_000));
	});
}

test('writes both worker streams to the same file, including with TAP', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const output = path.join(directory, 'output');
	const alias = path.join(directory, 'alias');
	await fs.writeFile(output, 'old output');
	await fs.link(output, alias);
	const {stdout} = await run(['--tap', `--write-worker-stdout=${output}`, `--write-worker-stderr=${alias}`, rawOutputFixture], root);
	const captured = await fs.readFile(output, 'utf8');
	t.true(stdout.startsWith('TAP version 13'));
	t.is(captured.length, 200_000);
	t.is((captured.match(/a/g) ?? []).length, 100_000);
	t.is((captured.match(/b/g) ?? []).length, 100_000);
});

test('fails before running tests when an output file cannot be opened', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const output = path.join(directory, 'output');
	await fs.writeFile(output, 'keep this');
	const result = await execaNode(cli, [
		`--write-worker-stdout=${output}`, `--write-worker-stderr=${path.join(directory, 'missing', 'output')}`, rawOutputFixture,
	], {cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false});
	t.is(result.exitCode, 1);
	t.true(result.stderr.includes('Could not open worker output file'));
	t.false(result.stdout.includes('PASS'));
	t.is(await fs.readFile(output, 'utf8'), 'keep this');
});

test('exits with an error when saving worker output fails', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const output = path.join(directory, 'output');
	await fs.writeFile(output, '');
	const result = await execaNode(cli, [`--write-worker-stdout=${output}`, rawOutputFixture], {
		cwd: root,
		env: {AVA_FORCE_CI: 'not-ci', AVA_TEST_WORKER_OUTPUT: output},
		nodeOptions: ['--import', workerOutputWriteError],
		reject: false,
	});
	t.is(result.exitCode, 1);
	t.true(result.stderr.includes('Could not write worker output file: simulated disk full'), result.stderr);
});

for (const workerArgs of [[], ['--no-worker-threads']]) {
	test(`captures output flushed immediately before a worker exits (${workerArgs.length > 0 ? 'process' : 'thread'})`, async t => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
		t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
		const output = path.join(directory, 'output');
		const result = await execaNode(cli, [
			...workerArgs, `--write-worker-stdout=${output}`, workerOutputExitFixture,
		], {cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false});
		t.is(result.exitCode, 1);
		const captured = await fs.readFile(output);
		t.is(captured.length, 2 * 1024 * 1024);
		t.true(captured.equals(Buffer.alloc(2 * 1024 * 1024, 0x78)));
	});
}

test('drains inherited worker output before finishing a TAP run', async t => {
	const result = await execaNode(cli, [
		'--tap', '--no-worker-threads', fileURLToPath(new URL('fixtures/worker-output-inherited.js', import.meta.url)),
	], {
		cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false, timeout: 8000,
	});
	t.is(result.exitCode, 1);
	t.is(result.stderr, 'late output');
	t.true(result.stdout.includes('1..'));
});

test('saves inherited worker output after the worker process exits', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const output = path.join(directory, 'output');
	const result = await execaNode(cli, [
		'--no-worker-threads', `--write-worker-stdout=${output}`, workerOutputInheritedFixture,
	], {
		cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false, timeout: 8000,
	});
	t.is(result.exitCode, 1);
	t.is(await fs.readFile(output, 'utf8'), 'late output');
	t.true(result.stdout.includes('late output'));
	t.true(result.stdout.indexOf('late output') < result.stdout.indexOf('Summary'));
});

test('TAP retains attributed and unattributed stream output as comments', async t => {
	const {stdout, stderr} = await run(['--tap', outputFixture], root);
	t.true(stdout.replaceAll('\r\n', '\n').startsWith('TAP version 13\n'), stdout);
	t.true(stdout.includes('first late output'), stdout);
	t.true(stdout.includes('second output'), stdout);
	t.true(stdout.includes('before hook'), stdout);
	t.true(stdout.includes('outside a test'), stdout);
	t.false(stderr.includes('first late output'));
});

test('preserves test output from timed-out teardown and pending tests', async t => {
	for (const [fixturePath, args, expected] of [
		[timeoutOutputFixture, [], 'teardown output'],
		[pendingOutputFixture, ['--timeout=2s'], 'pending output'],
	]) {
		const {stdout, exitCode} = await execaNode(cli, [...args, fixturePath], { // eslint-disable-line no-await-in-loop
			cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false,
		});
		t.is(exitCode, 1, stdout);
		t.true(stdout.includes(expected), stdout);
	}
});

for (const workerArgs of [[], ['--no-worker-threads']]) {
	for (const [fixturePath, running, queued, prefix] of [
		[timeoutRunningFixture, 'started test', 'queued test', 'PENDING'],
		[timeoutHookFixture, 'started setup', 'queued behind setup', 'PENDING HOOK'],
	]) {
		test(`timeout reports active ${running} only (${workerArgs.length > 0 ? 'process' : 'thread'})`, async t => {
			const {stdout, exitCode} = await execaNode(cli, [...workerArgs, '--timeout=2s', fixturePath], {
				cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false,
			});
			t.is(exitCode, 1, stdout);
			t.true(stdout.includes(`${prefix} ${running}`), stdout);
			t.false(stdout.includes(queued), stdout);
			t.false(stdout.includes('finished setup'), stdout);
		});
	}
}

test('shows the test declaration when a macro fails outside the test file', async t => {
	const {stdout, exitCode} = await execaNode(cli, [macroSourceFixture], {
		cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false,
	});
	t.is(exitCode, 1);
	t.true(stdout.includes('test(\'external macro\', externalMacro, 1, 2);'), stdout);
	t.true(stdout.includes('external-macro.js'), stdout);
});

test('TAP retains selected pending tests on global timeout', async t => {
	const {stdout, exitCode} = await execaNode(cli, ['--tap', '--timeout=2s', timeoutRunningFixture], {
		cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, reject: false,
	});
	t.is(exitCode, 1);
	t.true(stdout.includes('started test'), stdout);
	t.true(stdout.includes('queued test'), stdout);
});

for (const workerArgs of [[], ['--no-worker-threads']]) {
	test(`closing a report pipe stops active workers without a crash (${workerArgs.length > 0 ? 'process' : 'thread'})`, async t => {
		const child = spawn(process.execPath, [cli, '--verbose', ...workerArgs, pipeQuickFixture, timeoutRunningFixture], {
			cwd: root, env: {...process.env, AVA_FORCE_CI: 'not-ci'}, stdio: ['ignore', 'pipe', 'pipe'],
		});
		t.teardown(() => {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGKILL');
			}
		});
		let stderr = '';
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', chunk => {
			stderr += chunk;
		});
		child.stdout.once('data', () => child.stdout.destroy());
		const [code, signal] = await once(child, 'close', {signal: AbortSignal.timeout(8000)});
		t.is(signal, null);
		t.is(code, 1, stderr);
		t.notRegex(stderr, /EPIPE|Unhandled 'error' event/);
	});
}

for (const {title, args, visible} of [
	{title: '--no-verbose', args: ['--no-verbose'], visible: false},
	{title: 'configured verbose', args: [], visible: true},
	{title: '--verbose', args: ['--verbose'], visible: true},
]) {
	test(`minimal and verbose output respect ${title}`, async t => {
		const {stdout} = await run(args, sortFixture);
		t.is(stdout.includes('should run first'), visible);
		t.true(stdout.includes('PASS 3 passed'));
	});
}

for (const watching of [false, true]) {
	const runTest = watching && (process.env.TEST_AVA_SKIP_WATCH_MODE || !watchAvailable(interactiveFixture)) ? test.skip : test;
	runTest(`SIGINT restores ${watching ? 'watch' : 'interactive'} mode and prints the edited filters once`, async t => {
		const args = [
			watching ? '--watch' : '--interactive',
			'--no-color',
			'--verbose',
			'--no-worker-threads',
			'--config',
			'test/reporter/fixtures/ava.config.js',
			'--',
			'two words',
			'',
			'--worker-option',
		];
		const child = execaNode(cli, args, {
			cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', interactiveTerminal], reject: false,
		});
		t.teardown(() => child.kill('SIGKILL'));
		let output = '';
		child.stdout.on('data', chunk => {
			output += chunk;
		});
		const waitFor = async text => {
			const signal = AbortSignal.timeout(8000);
			while (!output.includes(text)) {
				await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
			}
		};

		await waitFor('◌ slow interactive test');
		child.stdin.write('o');
		await waitFor('worker output marker');
		child.stdin.write('o');
		child.stdin.write('t*interactive*\r');
		await waitFor('--match=*interactive*');
		if (process.platform === 'win32') {
			child.stdin.write('\u{3}');
		} else {
			child.kill('SIGINT');
		}

		const result = await child;
		t.is(result.exitCode, 1);
		t.true(result.stdout.includes('worker output marker'));
		t.is((result.stdout.match(/Resume with:/g) ?? []).length, 1);
		const resume = result.stdout.replaceAll('\r\n', '\n').split('\n').find(line => line.includes('Resume with:'));
		t.true(resume.includes('Resume with: pnpm exec ava'));
		t.true(resume.includes('--match=\'*interactive*\''));
		t.true(resume.includes('--verbose'));
		t.true(resume.includes('--no-worker-threads'));
		t.true(resume.includes('--config=test/reporter/fixtures/ava.config.js'));
		t.true(resume.endsWith('-- \'two words\' \'\' --worker-option'));
		t.is(resume.includes('--watch'), watching);
		t.true(result.stdout.indexOf('\u{1B}[?1049l') < result.stdout.indexOf('Resume with:'));
	});
}

for (const verbose of [false, true]) {
	test(`${verbose ? 'verbose' : 'minimal'} output for individual results`, async t => {
		const {stdout} = await run([...verbose ? ['--verbose'] : [], 'node-env-test.js']);
		t.is(stdout.includes('NODE_ENV is test'), verbose);
		t.true(stdout.includes('PASS 1 passed'));
	});
}

test('interactive mode rejects redirected input', async t => {
	const error = await t.throwsAsync(run(['--interactive', '--no-color', 'node-env-test.js']));
	t.is(error.exitCode, 1);
	t.true(error.stderr.endsWith(`\nError\n${figures.warning} Interactive mode requires a terminal for standard input and output.`), error.stderr);
});

test('prints notices before the CLI error heading', async t => {
	const {stderr, exitCode} = await execaNode(cli, ['--interactive', '--no-color', pipeQuickFixture], {
		cwd: root,
		env: {AVA_FORCE_CI: 'not-ci', AVA_EDITOR_URL: 'invalid'},
		reject: false,
	});
	t.is(exitCode, 1);
	t.true(stderr.startsWith(`Notices\n${figures.warning} Ignoring AVA_EDITOR_URL:`), stderr);
	t.true(stderr.endsWith(`\n\nError\n${figures.warning} Interactive mode requires a terminal for standard input and output.`), stderr);
});

test('invalid editor URL templates are notices and do not change the run outcome', async t => {
	for (const template of ['not a URL {file}', 'mailto:{file}']) {
		const {stdout, stderr, exitCode} = await execaNode(cli, [pipeQuickFixture], { // eslint-disable-line no-await-in-loop
			cwd: root, env: {AVA_FORCE_CI: 'not-ci', AVA_EDITOR_URL: template}, reject: false,
		});
		t.is(exitCode, 0, stdout + stderr);
		t.true(stdout.includes('Ignoring AVA_EDITOR_URL:'), stdout);
		t.true(stdout.includes('PASS 1 passed'), stdout);
		t.false(stderr.includes('Ignoring AVA_EDITOR_URL'));
	}
});

test('editor URL notices highlight the environment variable and protocol unless color is disabled', async t => {
	for (const noColor of [false, true]) {
		const {stdout, stderr} = await execaNode(cli, [pipeQuickFixture, ...noColor ? ['--no-color'] : []], { // eslint-disable-line no-await-in-loop
			cwd: root, env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '1', AVA_EDITOR_URL: 'mailto:{file}'},
		});
		const variable = noColor ? 'AVA_EDITOR_URL' : '\u{1B}[36mAVA_EDITOR_URL\u{1B}[39m';
		const protocol = noColor ? 'mailto:' : '\u{1B}[36mmailto:\u{1B}[39m';
		const message = `Ignoring ${variable}: The ${protocol} protocol is not an editor URL protocol.`;
		t.is(stdout.split(message).length - 1, 2);
		t.false(stderr.includes('Ignoring AVA_EDITOR_URL'));
		if (noColor) {
			t.false(stdout.includes('\u{1B}['));
		}
	}
});

test('editor URL templates are applied to terminal links but not redirected output', async t => {
	const env = {AVA_FORCE_CI: 'not-ci', FORCE_HYPERLINK: '1', AVA_EDITOR_URL: 'vscode://file{file}:{line}:{column}'};
	for (const terminal of [true, false]) {
		const {stdout} = await execaNode(cli, ['--verbose', pipeQuickFixture], { // eslint-disable-line no-await-in-loop
			cwd: root, env, nodeOptions: terminal ? ['--import', interactiveTerminal] : [],
		});
		t.is(stdout.includes('\u{1B}]8;;vscode://file/'), terminal, stdout);
	}
});

test('interactive failure copying includes diagnostics and a runnable command', async t => {
	const child = execaNode(cli, ['--interactive', '--no-color', macroSourceFixture, '--', 'two words'], {
		cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', interactiveTerminal], reject: false,
	});
	t.teardown(() => child.kill('SIGKILL'));
	let output = '';
	child.stdout.on('data', chunk => {
		output += chunk.toString();
	});
	const waitFor = async text => {
		const signal = AbortSignal.timeout(8000);
		while (!output.includes(text)) {
			await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
		}
	};

	await waitFor('✗ external macro');
	child.stdin.write('Y');
	await waitFor('\u{1B}]52;c;');
	const start = output.indexOf('\u{1B}]52;c;') + '\u{1B}]52;c;'.length;
	await waitFor('\u{7}');
	const encoded = output.slice(start, output.indexOf('\u{7}', start));
	const copied = Buffer.from(encoded, 'base64').toString();
	t.true(copied.includes('external macro'), copied);
	t.true(copied.includes('external-macro.js'), copied);
	const command = 'pnpm exec ava --no-color test/reporter/fixtures/macro-source.js -- \'two words\'';
	t.true(copied.startsWith(`# AVA failed tests\n\nBase path: \`${path.resolve(root)}\`.`), copied);
	t.true(copied.includes(`Run this command from the base directory to rerun the test files below:\n\n\`\`\`sh\n${command}\n\`\`\``), copied);
	t.is(copied.split(`## \`${path.relative(root, macroSourceFixture)}\``).length - 1, 1);
	t.true(copied.includes('#### Source\n\n```text\n'), copied);
	t.true(copied.includes('#### Stack\n\n```text\n'), copied);
	t.false(copied.includes('file:///'), copied);
	t.false(copied.includes('│'));
	t.false(copied.includes('\u{1B}'));
	child.stdin.write('q');
	const result = await child;
	t.is(result.exitCode, 1, result.stdout);
	const scrollback = result.stdout.replaceAll('\r\n', '\n').split('\u{1B}[?1049l').at(-1);
	t.true(scrollback.includes('\nSummary\n'), scrollback);
	t.true(scrollback.includes('\nFailed tests\n'), scrollback);
});

test('negated file filters remain relative to the invocation directory', async t => {
	const {stdout, exitCode} = await execaNode(cli, [
		'--config=ava.config.js', '*.js', '!interactive-slow.js',
	], {cwd: interactiveFixture, env: {AVA_FORCE_CI: 'not-ci'}, reject: false});
	t.is(exitCode, 1);
	t.true(stdout.includes('did not match the filters'), stdout);
	t.false(stdout.includes('PASS slow interactive test'), stdout);
});

test('redirected and TAP reports do not emit forced terminal hyperlinks', async t => {
	for (const args of [[], ['--tap']]) {
		const {stdout} = await execaNode(cli, [...args, '--config=test/reporter/fixtures/ava.config.js'], { // eslint-disable-line no-await-in-loop
			cwd: root, env: {AVA_FORCE_CI: 'not-ci', FORCE_HYPERLINK: '1'},
		});
		t.false(stdout.includes('\u{1B}]8;'));
	}
});

test('CI always prints verbose human-readable results', async t => {
	const {stdout} = await run(['--no-verbose'], sortFixture, true);
	t.true(stdout.includes('PASS should run first'));
	t.true(stdout.replaceAll('\r\n', '\n').split('\n').includes('PASS 3 passed'));
	t.false(stdout.includes('✦'));
});

test('configuration notice colors its path unless color is disabled', async t => {
	const config = 'test/reporter/fixtures/ava.config.js';
	const configPath = fileURLToPath(new URL('fixtures/ava.config.js', import.meta.url));
	for (const noColor of [false, true]) {
		const {stdout, stderr} = await execaNode(cli, ['--config', config, '--match=slow interactive test', ...noColor ? ['--no-color'] : []], { // eslint-disable-line no-await-in-loop
			cwd: root, env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '1'},
		});
		t.true(stripVTControlCharacters(stdout).replaceAll('\r\n', '\n').startsWith('Notices\n'));
		t.is((stripVTControlCharacters(stdout).match(/Using configuration from/g) ?? []).length, 2);
		t.false(stderr.includes('Using configuration from'));
		t.true(stdout.includes(noColor ? `Using configuration from ${configPath}` : `Using configuration from \u{1B}[36m${configPath}\u{1B}[39m`));
		if (noColor) {
			t.false(stdout.includes('\u{1B}['));
		}
	}
});

for (const watching of [false, true]) {
	const runTest = watching && (process.env.TEST_AVA_SKIP_WATCH_MODE || !watchAvailable(interactiveFixture)) ? test.skip : test;
	runTest(`${watching ? 'watch' : 'interactive'} scrollback places configuration notices before and after results`, async t => {
		const child = execaNode(cli, [
			watching ? '--watch' : '--interactive', '--no-color', '--config', 'test/reporter/fixtures/ava.config.js',
		], {
			cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', interactiveTerminal], reject: false,
		});
		t.teardown(() => child.kill('SIGKILL'));
		let output = '';
		child.stdout.on('data', chunk => {
			output += chunk;
		});
		while (!output.includes('✓ slow interactive test')) {
			await once(child.stdout, 'data', {signal: AbortSignal.timeout(8000)}); // eslint-disable-line no-await-in-loop
		}

		child.stdin.write('q');
		const result = await child;
		const before = result.stdout.replaceAll('\r\n', '\n').split('\u{1B}[?1049h', 1)[0];
		const after = result.stdout.split('\u{1B}[?1049l').at(-1);
		t.is(result.exitCode, 0);
		t.is((before.match(/Using configuration from/g) ?? []).length, 1);
		t.true(before.endsWith('\n\n'), before);
		t.is((after.match(/Using configuration from/g) ?? []).length, 1);
		t.true(after.includes('slow interactive test'));
		t.true(after.indexOf('slow interactive test') < after.indexOf('1 passed'));
		t.true(after.indexOf('1 passed') < after.indexOf('Using configuration from'));
	});
}

for (const watching of [false, true]) {
	const runTest = watching && (process.env.TEST_AVA_SKIP_WATCH_MODE || !watchAvailable(interactiveFixture)) ? test.skip : test;
	runTest(`${watching ? 'watch' : 'interactive'} results can be navigated while a run is in progress`, async t => {
		t.timeout(15_000);
		const child = execaNode(cli, [watching ? '--watch' : '--interactive', '--no-color', '--config', 'test/reporter/fixtures/ava.config.js'], {
			cwd: root,
			env: {AVA_FORCE_CI: 'not-ci'},
			nodeOptions: ['--import', interactiveTerminal],
			reject: false,
		});
		t.teardown(() => child.kill('SIGKILL'));

		let output = '';
		child.stdout.on('data', chunk => {
			output += chunk.toString();
		});
		const waitFor = async text => {
			while (!output.includes(text)) {
				try {
					await once(child.stdout, 'data', {signal: AbortSignal.timeout(8000)}); // eslint-disable-line no-await-in-loop
				} catch (error) {
					throw new Error(`Timed out waiting for ${text}: ${output.slice(-1200)}`, {cause: error});
				}
			}
		};

		await waitFor('◌ slow interactive test');
		t.true(output.includes('Running tests'));
		child.stdin.write('\u{1B}[B');
		await waitFor('❯   ■ ◌ slow interactive test');
		child.stdin.write('a');
		output = '';
		await waitFor('✓ slow interactive test');
		output = '';
		await waitFor('◌ slow interactive test');
		child.stdin.write('o');
		await waitFor('worker output marker');
		child.stdin.write('q');
		const result = await child;
		t.is(result.exitCode, 0);
		t.true(result.stdout.includes('\u{1B}[?1049l'));
		t.true(result.stdout.includes('worker output marker'));
		t.true(result.stdout.includes('pending log marker'));
	});
}

for (const watching of [false, true]) {
	const runTest = watching && (process.env.TEST_AVA_SKIP_WATCH_MODE || !watchAvailable(interactiveFixture)) ? test.skip : test;
	runTest(`${watching ? 'watch' : 'normal'} run can return inline and re-enter without aborting`, async t => {
		const child = execaNode(cli, [...watching ? ['--watch'] : [], '--no-color', '--config', 'test/reporter/fixtures/ava.config.js'], {
			cwd: root, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', interactiveTerminal], reject: false,
		});
		t.teardown(() => child.kill('SIGKILL'));
		let output = '';
		child.stdout.on('data', chunk => {
			output += chunk;
		});
		const waitFor = async text => {
			while (!output.includes(text)) {
				await once(child.stdout, 'data', {signal: AbortSignal.timeout(8000)}); // eslint-disable-line no-await-in-loop
			}
		};

		if (!watching) {
			await waitFor('Press i for interactive mode');
			child.stdin.write('i');
		}

		await waitFor('◌ slow interactive test');
		child.stdin.write('q');
		await waitFor('\u{1B}[?1049l');
		output = '';
		child.stdin.write('i');
		await waitFor('\u{1B}[?1049h');
		await waitFor('✓ slow interactive test');
		child.stdin.write('q');
		const result = await child;
		t.is(result.exitCode, 0);
		t.false(result.stdout.includes('tests were pending'));
		t.true(result.stdout.includes('worker output marker'));
	});
}
