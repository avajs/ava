import {once} from 'node:events';
import process from 'node:process';
import {fileURLToPath} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import {execaNode} from 'execa';

import {available as watchAvailable} from '../../lib/watcher.js';

const cli = fileURLToPath(new URL('../../entrypoints/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('../../test-tap/fixture/', import.meta.url));
const sortFixture = fileURLToPath(new URL('../../test-tap/fixture/sort-tests/', import.meta.url));
const interactiveFixture = fileURLToPath(new URL('fixtures/', import.meta.url));
const interactiveTerminal = new URL('fixtures/interactive-terminal.js', import.meta.url).href;
const root = fileURLToPath(new URL('../../', import.meta.url));

const run = (args, cwd = fixture, isCi = false) => execaNode(cli, args, {
	cwd,
	env: {AVA_FORCE_CI: isCi ? 'ci' : 'not-ci', AVA_FAKE_SCM_ROOT: '.fake-root'},
});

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
		const child = execaNode(cli, [watching ? '--watch' : '--interactive', '--no-color', '--config', 'test/reporter/fixtures/ava.config.js'], {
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
		child.stdin.write('t*interactive*\r');
		await waitFor('--match=*interactive*');
		child.kill('SIGINT');
		const result = await child;
		t.is(result.exitCode, 1);
		t.is((result.stdout.match(/Resume with:/g) ?? []).length, 1);
		const resume = result.stdout.split('\n').find(line => line.includes('Resume with:'));
		t.true(resume.includes('Resume with: pnpm exec ava'));
		t.true(resume.includes('--match=\'*interactive*\''));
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
	const error = await t.throwsAsync(run(['--interactive', 'node-env-test.js']));
	t.is(error.exitCode, 1);
	t.true(error.stderr.includes('Interactive mode requires a terminal'));
});

test('CI always prints verbose human-readable results', async t => {
	const {stdout} = await run(['--no-verbose'], sortFixture, true);
	t.true(stdout.includes('PASS should run first'));
	t.true(stdout.split('\n').includes('PASS 3 passed'));
	t.false(stdout.includes('✦'));
});

test('configuration notice colors its path unless color is disabled', async t => {
	const config = 'test/reporter/fixtures/ava.config.js';
	const configPath = fileURLToPath(new URL('fixtures/ava.config.js', import.meta.url));
	for (const noColor of [false, true]) {
		const {stdout} = await execaNode(cli, ['--config', config, '--match=slow interactive test', ...noColor ? ['--no-color'] : []], { // eslint-disable-line no-await-in-loop
			cwd: root, env: {AVA_FORCE_CI: 'not-ci', FORCE_COLOR: '1'},
		});
		t.true(stripVTControlCharacters(stdout).startsWith('Notices\n'));
		t.true(stdout.includes(noColor ? `Using configuration from ${configPath}` : `Using configuration from \u{1B}[36m${configPath}\u{1B}[39m`));
		if (noColor) {
			t.false(stdout.includes('\u{1B}['));
		}
	}
});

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
		let stderr = '';
		child.stdout.on('data', chunk => {
			output += chunk.toString();
		});
		child.stderr.on('data', chunk => {
			stderr += chunk.toString();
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
		while ((stderr.match(/worker output marker/g) ?? []).length < 2) {
			await once(child.stderr, 'data', {signal: AbortSignal.timeout(8000)}); // eslint-disable-line no-await-in-loop
		}

		child.stdin.write('q');
		const result = await child;
		t.is(result.exitCode, 0);
		t.true(result.stdout.includes('\u{1B}[?1049l'));
		t.true(result.stderr.includes('worker output marker'));
		t.true((result.stdout.match(/pending log marker/g) ?? []).length >= 2);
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
			await once(child.stderr, 'data', {signal: AbortSignal.timeout(8000)});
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
		t.true(result.stderr.includes('worker output marker'));
	});
}
