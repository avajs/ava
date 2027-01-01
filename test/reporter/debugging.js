import {Buffer} from 'node:buffer';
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
const pluginEntry = new URL('../../entrypoints/plugin.js', import.meta.url).href;
const sharedWorker = new URL('../shared-workers/lifecycle/fixtures/_worker.js', import.meta.url).href;

async function waitForFileCount(filename, text, count) {
	const deadline = Date.now() + 8000;
	while (Date.now() < deadline) {
		const contents = await fs.readFile(filename, 'utf8'); // eslint-disable-line no-await-in-loop
		if (contents.split(text).length - 1 >= count) {
			return contents;
		}

		await delay(25); // eslint-disable-line no-await-in-loop
	}

	throw new Error(`Timed out waiting for ${count} occurrences of ${text}`);
}

const runTest = available(root) ? test : test.skip;
for (const workerThreads of [false, true]) {
	runTest.serial(`continuing without attaching leaves debug mode after the run (threads=${workerThreads})`, async t => {
		t.timeout(20_000);
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-debug-continue-'));
		t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
		await fs.writeFile(path.join(directory, 'test.mjs'), `import test from ${JSON.stringify(entry)};\ntest('target', t => t.pass());\n`);
		const child = execaNode(path.join(root, 'entrypoints/cli.js'), ['--watch', '--no-color', ...(workerThreads ? [] : ['--no-worker-threads']), 'test.mjs'], {
			cwd: directory, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', terminal], reject: false,
		});
		t.teardown(() => child.kill('SIGKILL'));
		let output = '';
		child.stdout.on('data', chunk => {
			output += chunk;
		});
		const waitFor = async text => {
			const signal = AbortSignal.timeout(8000);
			try {
				while (!output.includes(text)) {
					await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
				}
			} catch (error) {
				throw new Error(`Waiting for ${text}: ${output.slice(-2000)}`, {cause: error});
			}
		};

		await waitFor('✦ 1 passed');
		output = '';
		child.stdin.write('\u{1B}[Hd');
		await waitFor('Waiting for debugger');
		output = '';
		child.stdin.write('c');
		await waitFor('Debug run completed');
		await waitFor('● watching');
		child.stdin.write('q');
		const result = await child;
		t.is(result.exitCode, 0);
	});
}

for (const [remote, workerThreads] of [[false, true], [true, true], [false, false], [true, false]]) {
	runTest.serial(`debugs one file and catches up after ${remote ? 'remote' : 'AVA'} disconnects (threads=${workerThreads})`, async t => {
		t.timeout(20_000);
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-interactive-debug-'));
		t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
		const file = path.join(directory, 'test.mjs');
		const workerOutput = path.join(directory, 'worker.log');
		const source = `import test from ${JSON.stringify(entry)};\ntest('debug target', t => { console.error('executed debug target'); t.pass(); });\n`;
		await fs.writeFile(file, source);
		const child = execaNode(path.join(root, 'entrypoints/cli.js'), ['--watch', '--no-color', '--write-worker-stderr=worker.log', ...(workerThreads ? [] : ['--no-worker-threads']), 'test.mjs'], {
			cwd: directory, env: {AVA_FORCE_CI: 'not-ci'}, nodeOptions: ['--import', terminal], reject: false,
		});
		t.teardown(() => {
			child.stdin.write('dq');
			child.kill('SIGKILL');
		});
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
			while (!output.includes(text)) {
				try {
					await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
				} catch (error) {
					throw new Error(`Waiting for ${text}: ${output.slice(-1500)}\n${stderr.slice(-1000)}`, {cause: error});
				}
			}
		};

		await waitFor('✦ 1 passed');
		output = '';
		child.stdin.write('\u{1B}[Hd');
		await waitFor('Waiting for debugger');
		t.true(output.includes('debugging'));
		if (workerThreads) {
			t.false(stderr.includes('Debugger listening on'));
		}

		const pid = output.match(/Find and select PID (\d+)/)?.[1];
		t.truthy(pid);
		t.true(output.includes(`\u{1B}]52;c;${Buffer.from(pid).toString('base64')}\u{7}`));

		const port = output.match(/Configure network target 127\.0\.0\.1:(\d+)/)?.[1] ?? '9229';
		const discovery = await fetch(`http://127.0.0.1:${port}/json/list`);
		const [target] = await discovery.json();
		const url = target.webSocketDebuggerUrl;
		await fs.writeFile(file, `${source}\n// change during debugging\n`);
		const socket = new WebSocket(url);
		t.teardown(() => socket.close());
		await once(socket, 'open', {signal: AbortSignal.timeout(3000)});
		socket.send(JSON.stringify({id: 1, method: 'Runtime.runIfWaitingForDebugger'}));
		output = '';
		await waitFor('Debugger attached');
		t.true(output.includes('\u{1B}[H\u{1B}[2J'));
		await new Promise(resolve => {
			setTimeout(resolve, 300);
		});
		t.is((stderr.match(/executed debug target/g) ?? []).length, 1);
		await waitForFileCount(workerOutput, 'executed debug target', 2);
		if (remote) {
			socket.close();
		} else {
			child.stdin.write('d');
		}

		await waitFor('Debugger disconnected');
		await waitForFileCount(workerOutput, 'executed debug target', 3);

		await waitFor('✦');
		child.stdin.write('q');
		const result = await child;
		t.is(result.exitCode, 0);
		t.is((result.stderr.match(/executed debug target/g) ?? []).length, 1);
		if (!workerThreads) {
			return;
		}

		t.false(result.stderr.includes('Debugger listening on'));
		t.false(result.stderr.includes('Debugger ending on'));
	});
}

runTest.serial('debugs only the test selected in the interactive view', async t => {
	t.timeout(20_000);
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-selected-debug-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const file = path.join(directory, 'test.mjs');
	const workerOutput = path.join(directory, 'worker.log');
	await fs.writeFile(file, `import test from ${JSON.stringify(entry)};
import {registerSharedWorker} from ${JSON.stringify(pluginEntry)};
const shared = registerSharedWorker({filename: ${JSON.stringify(sharedWorker)}, supportedProtocols: ['ava-4']});
const target = t => { console.error('selected callback'); t.true(shared.currentlyAvailable); };
test('selected test', target);
test('other test', t => { console.error('other callback'); t.pass(); });
`);
	const child = execaNode(path.join(root, 'entrypoints/cli.js'), ['--interactive', '--no-color', '--write-worker-stderr=worker.log', 'test.mjs'], {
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
		const signal = AbortSignal.timeout(8000);
		try {
			while (!output.includes(text)) {
				await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
			}
		} catch (error) {
			throw new Error(`Waiting for ${text}: ${output.slice(-2000)}\n${stderr.slice(-1000)}`, {cause: error});
		}
	};

	await waitFor('✦ 2 passed');
	while (output.lastIndexOf('q quit') < output.indexOf('✦ 2 passed')) {
		await once(child.stdout, 'data', {signal: AbortSignal.timeout(8000)}); // eslint-disable-line no-await-in-loop
	}

	output = '';
	child.stdin.write('\u{1B}[H\u{1B}[Bd');
	await waitFor('Waiting for debugger');
	t.true(output.includes('Selected test'));
	t.true(output.includes('selected test'));
	const port = output.match(/Configure network target 127\.0\.0\.1:(\d+)/)?.[1] ?? '9229';
	const discovery = await fetch(`http://127.0.0.1:${port}/json/list`);
	const [target] = await discovery.json();
	t.is(target.title, 'AVA: selected test');
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	t.teardown(() => socket.close());
	await once(socket, 'open', {signal: AbortSignal.timeout(3000)});
	const paused = new Promise(resolve => {
		socket.addEventListener('message', event => {
			const message = JSON.parse(event.data);
			if (message.method === 'Debugger.paused') {
				resolve(message);
			}
		});
	});
	socket.send(JSON.stringify({id: 1, method: 'Debugger.enable'}));
	socket.send(JSON.stringify({id: 2, method: 'Runtime.runIfWaitingForDebugger'}));
	const stop = await paused;
	t.is(stop.params.callFrames[0].functionName, 'target');
	t.is((stderr.match(/selected callback/g) ?? []).length, 0);
	t.is((stderr.match(/other callback/g) ?? []).length, 0);
	await waitForFileCount(workerOutput, 'other callback', 1);
	socket.send(JSON.stringify({id: 3, method: 'Debugger.resume'}));
	while ((stderr.match(/selected callback/g) ?? []).length === 0) {
		await once(child.stderr, 'data', {signal: AbortSignal.timeout(8000)}); // eslint-disable-line no-await-in-loop
	}

	output = '';
	socket.close();
	await waitFor('Debugger disconnected');
	child.stdin.write('q');
	const result = await child;
	t.is(result.exitCode, 0);
	t.is((result.stderr.match(/selected callback/g) ?? []).length, 1);
	t.is((result.stderr.match(/other callback/g) ?? []).length, 0);
	const captured = await waitForFileCount(workerOutput, 'selected callback', 2);
	t.is((captured.match(/other callback/g) ?? []).length, 1);
});

runTest('enabling watch observes changes during the active ordinary run', async t => {
	t.timeout(15_000);
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-interactive-watch-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const file = path.join(directory, 'test.mjs');
	const workerOutput = path.join(directory, 'worker.log');
	const source = `import test from ${JSON.stringify(entry)};
test('transition target', async t => {
	console.error('watch transition run');
	await new Promise(resolve => setTimeout(resolve, 1000));
	t.pass();
});
`;
	await fs.writeFile(file, source);
	const child = execaNode(path.join(root, 'entrypoints/cli.js'), ['--interactive', '--no-color', '--write-worker-stderr=worker.log', 'test.mjs'], {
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
		const signal = AbortSignal.timeout(8000);
		try {
			while (!output.includes(text)) {
				await once(child.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
			}
		} catch (error) {
			throw new Error(`Waiting for ${text}: ${output.slice(-1200)}\n${stderr}`, {cause: error});
		}
	};

	await waitFor('◌ transition target');
	child.stdin.write('w');
	await waitFor('● watch');
	child.stdin.write('s');
	await waitFor('Watching for changes');
	output = '';
	await fs.writeFile(file, `${source}\n// change during the ordinary run\n`);
	await waitFor('Detected change in test.mjs');
	output = '';
	await waitForFileCount(workerOutput, 'watch transition run', 2);

	await waitFor('r rerun');
	child.stdin.write('q');
	const result = await child;
	t.is(result.exitCode, 0);
	t.is((result.stderr.match(/watch transition run/g) ?? []).length, 0);
});
