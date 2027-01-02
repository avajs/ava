import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import test from '@ava/test';
import {execaNode} from 'execa';

import {available} from '../../lib/watcher.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const terminal = new URL('fixtures/interactive-terminal.js', import.meta.url).href;
const entry = new URL('../../entrypoints/main.js', import.meta.url).href;

const runTest = available(root) ? test : test.skip;
runTest('pauses watch without aborting, permits manual reruns, and resumes during any active run', async t => {
	t.timeout(20_000);
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-watch-toggle-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const file = path.join(directory, 'test.mjs');
	const workerOutput = path.join(directory, 'worker.log');
	const source = `import test from ${JSON.stringify(entry)};
test('toggle target', async t => {
	console.error('toggle run');
	await new Promise(resolve => setTimeout(resolve, 600));
	t.pass();
});
`;
	await fs.writeFile(file, source);
	const child = execaNode(path.join(root, 'entrypoints/cli.js'), ['--watch', '--no-color', '--write-worker-stderr=worker.log', 'test.mjs'], {
		cwd: directory, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', terminal], reject: false,
	});
	t.teardown(() => child.kill('SIGKILL'));
	let output = '';
	let stderr = '';
	child.stdout.on('data', chunk => {
		output += chunk;
	});
	child.stderr.on('data', chunk => {
		stderr += chunk;
	});
	const waitFor = async text => {
		const signal = AbortSignal.timeout(5000);
		try {
			while (!output.includes(text)) {
				await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
			}
		} catch (error) {
			throw new Error(`Waiting for ${text}: ${output.slice(-1200)}\n${stderr}`, {cause: error});
		}
	};

	const waitForRun = async count => {
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline) {
			const captured = await fs.readFile(workerOutput, 'utf8'); // eslint-disable-line no-await-in-loop
			if ((captured.match(/toggle run/g) ?? []).length >= count) {
				return captured;
			}

			await delay(25); // eslint-disable-line no-await-in-loop
		}

		throw new Error(`Waiting for run ${count}: ${output.slice(-1200)}\n${stderr}`);
	};

	const countRuns = captured => (captured.match(/toggle run/g) ?? []).length;

	await waitFor('◌ toggle target');
	output = '';
	child.stdin.write('w');
	await waitFor('q inline');
	await fs.writeFile(file, `${source}\n// while paused\n`);
	await waitFor('✦ 1 passed');
	await waitForRun(1);
	t.is(countRuns(await waitForRun(1)), 1);
	t.false(output.includes('\u{1B}[?1049l'));
	output = '';
	child.stdin.write('r');
	await waitFor('◌ toggle target');
	output = '';
	child.stdin.write('w');
	await waitFor('● watch');
	await delay(50);
	await fs.writeFile(file, `${source}\n// while the manual run is active\n`);
	await waitForRun(3);
	output = '';
	child.stdin.write('oo');
	await waitFor('◌ toggle target');
	output = '';
	child.stdin.write('ww');
	await waitFor('● watch');
	await delay(50);
	await fs.writeFile(file, `${source}\n// while the watch run is active\n`);
	await waitForRun(4);
	await waitFor('✦ 1 passed');
	await delay(500);
	t.is(countRuns(await waitForRun(4)), 4);
	output = '';
	child.stdin.write('w');
	await waitFor('q quit');
	child.stdin.write('q');
	const result = await child;
	t.is(result.exitCode, 0);
	t.is(countRuns(await waitForRun(4)), 4);
});
