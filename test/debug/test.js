import {Buffer} from 'node:buffer';
import http from 'node:http';
import {Session} from 'node:inspector';
import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

import test from '@ava/test';
import {execa, execaNode} from 'execa';
import sinon from 'sinon';

import Api from '../../lib/api.js';
import DebugSession from '../../lib/debug-session.js';
import fork from '../../lib/fork.js';
import TestBreakpoint from '../../lib/worker/debug-breakpoint.js';
import {spawnFixture} from '../helpers/exec.js';

const projectDir = fileURLToPath(new URL('../..', import.meta.url));
const file = fileURLToPath(new URL('fixtures/tests.js', import.meta.url));
const options = {
	projectDir,
	chalkOptions: {level: 0},
	experiments: {},
	globs: {extensions: ['js'], filePatterns: ['test/debug/fixtures/tests.js']},
	cacheEnabled: true,
};

test('gateway discovery advertises only gateway URLs and rejects untrusted hosts', async t => {
	const records = [];
	const session = new DebugSession({
		targetUrl: 'file:///project/test%20%23.js',
		emitStateChange(record) {
			records.push(record);
		},
		sendToWorker() {},
		signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	const nativeUrl = 'ws://127.0.0.1:1/target';
	await session.listen(nativeUrl);
	const {inspectorUrl} = records[0];
	const endpoint = new URL(inspectorUrl);
	const discovery = `http://${endpoint.host}`;
	for (const route of ['/json/list', '/json']) {
		const response = await fetch(`${discovery}${route}`); // eslint-disable-line no-await-in-loop
		const body = await response.text(); // eslint-disable-line no-await-in-loop
		t.is(Number(response.headers.get('content-length')), Buffer.byteLength(body));
		const targets = JSON.parse(body);
		t.is(targets.length, 1);
		t.is(targets[0].url, 'file:///project/test%20%23.js');
		t.is(targets[0].webSocketDebuggerUrl, inspectorUrl);
		t.true(targets[0].devtoolsFrontendUrl.includes(endpoint.host));
		t.false(JSON.stringify(targets).includes(nativeUrl));
	}

	const response = await fetch(`${discovery}/json/version`);
	const version = await response.json();
	t.is(version.webSocketDebuggerUrl, undefined);
	t.is(version['Protocol-Version'], '1.1');
	t.regex(version.Browser, /^node\.js\//);
	const vscodeDiscovery = await fetch(`${discovery}/json/list`, {headers: {host: 'localhost'}});
	t.is(vscodeDiscovery.status, 200);
	const refused = await new Promise((resolve, reject) => {
		const request = http.get(`${discovery}/json/list`, {headers: {host: 'untrusted.example'}}, incoming => {
			incoming.resume();
			resolve(incoming.statusCode);
		});
		request.on('error', reject);
	});
	t.is(refused, 403);
	await t.throwsAsync(new Promise((resolve, reject) => {
		const request = http.get(`${discovery}${endpoint.pathname}`, {
			headers: {host: 'untrusted.example', connection: 'Upgrade', upgrade: 'websocket'},
		});
		request.on('upgrade', resolve);
		request.on('error', reject);
	}));
	t.is(records.length, 1);
});

test('a busy preferred port falls back without disturbing its owner', async t => {
	const occupied = http.createServer((request, response) => response.end('owned'));
	await new Promise(resolve => {
		occupied.listen(0, '127.0.0.1', resolve);
	});
	t.teardown(() => occupied.close());
	const {port} = occupied.address();
	const session = new DebugSession({
		port, emitStateChange() {}, sendToWorker() {}, signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	t.not(await session.prepare(), port);
	const response = await fetch(`http://127.0.0.1:${port}/`);
	t.is(await response.text(), 'owned');
});

test('reports when both configured debugger ports are busy', async t => {
	const first = http.createServer();
	const second = http.createServer();
	await Promise.all([first, second].map(server => new Promise(resolve => {
		server.listen(0, '127.0.0.1', resolve);
	})));
	t.teardown(() => {
		first.close();
		second.close();
	});
	const session = new DebugSession({
		port: first.address().port,
		fallbackPort: second.address().port,
		emitStateChange() {},
		sendToWorker() {},
		signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	await t.throwsAsync(session.prepare(), {message: /ports .* are unavailable/});
});

test('a reserved gateway is unavailable until the inspector is ready', async t => {
	const session = new DebugSession({emitStateChange() {}, sendToWorker() {}, signalError: error => t.fail(error.message)});
	t.teardown(() => session.disconnect('worker-exit'));
	const port = await session.prepare();
	const other = new DebugSession({emitStateChange() {}, sendToWorker() {}, signalError: error => t.fail(error.message)});
	t.teardown(() => other.disconnect('worker-exit'));
	t.not(await other.prepare(), port);
	const response = await fetch(`http://127.0.0.1:${port}/json/list`);
	t.is(response.status, 503);
});

test('gateway accepts the Host header used by the VS Code WebSocket client', async t => {
	const inspector = http.createServer();
	inspector.on('upgrade', (request, socket) => {
		socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n');
		socket.on('error', () => {});
	});
	await new Promise(resolve => {
		inspector.listen(0, '127.0.0.1', resolve);
	});
	t.teardown(() => inspector.close());
	const records = [];
	const session = new DebugSession({
		emitStateChange(record) {
			records.push(record);
		},
		sendToWorker() {},
		signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen(`ws://127.0.0.1:${inspector.address().port}/target`);
	const endpoint = new URL(records[0].inspectorUrl);
	const socket = await new Promise((resolve, reject) => {
		const request = http.get(endpoint.href.replace('ws:', 'http:'), {
			headers: {
				host: 'localhost',
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-version': '13',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
			},
		});
		request.on('upgrade', (response, connection) => {
			t.is(response.statusCode, 101);
			resolve(connection);
		});
		request.on('error', reject);
	});
	t.is(records.at(-1).type, 'debug-attached');
	session.disconnect('worker-exit');
	socket.destroy();
});

test('thread debugger attachment is announced after native inspector output', async t => {
	const inspector = http.createServer();
	inspector.on('upgrade', (request, socket) => {
		socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n');
		socket.on('error', () => {});
	});
	await new Promise(resolve => {
		inspector.listen(0, '127.0.0.1', resolve);
	});
	t.teardown(() => inspector.close());
	const {promise: attached, resolve} = Promise.withResolvers();
	const records = [];
	const session = new DebugSession({
		waitForNativeOutput: true,
		emitStateChange(record) {
			records.push(record);
			if (record.type === 'debug-attached') {
				resolve();
			}
		},
		sendToWorker() {},
		signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen(`ws://127.0.0.1:${inspector.address().port}/target`);
	const probe = new Promise(resolveProbe => {
		inspector.once('request', (request, response) => resolveProbe(response));
	});
	const endpoint = new URL(records[0].inspectorUrl);
	const socket = await new Promise((resolveSocket, reject) => {
		const request = http.get(endpoint.href.replace('ws:', 'http:'), {
			headers: {
				host: 'localhost',
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-version': '13',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
			},
		});
		request.on('upgrade', (response, connection) => resolveSocket(connection));
		request.on('error', reject);
	});
	const response = await probe;
	t.false(records.some(record => record.type === 'debug-attached'));
	response.end('{}');
	await attached;
	t.is(records.at(-1).type, 'debug-attached');
	session.disconnect('worker-exit');
	socket.destroy();
});

test('disconnect cancels a pending native inspector output probe', async t => {
	t.timeout(5000);
	const inspector = http.createServer();
	inspector.on('upgrade', (request, socket) => {
		socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n');
		socket.on('error', () => {});
	});
	await new Promise(resolve => {
		inspector.listen(0, '127.0.0.1', resolve);
	});
	t.teardown(() => inspector.close());
	const records = [];
	const session = new DebugSession({
		waitForNativeOutput: true,
		emitStateChange(record) {
			records.push(record);
		},
		sendToWorker() {},
		signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen(`ws://127.0.0.1:${inspector.address().port}/target`);
	const probe = new Promise(resolve => {
		inspector.once('request', (request, response) => resolve(response));
	});
	const endpoint = new URL(records[0].inspectorUrl);
	const socket = await new Promise((resolve, reject) => {
		const request = http.get(endpoint.href.replace('ws:', 'http:'), {
			headers: {
				host: 'localhost',
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-version': '13',
				'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
			},
		});
		request.on('upgrade', (response, connection) => resolve(connection));
		request.on('error', reject);
	});
	const response = await probe;
	const closed = new Promise(resolve => {
		response.once('close', () => resolve(true));
	});
	session.disconnect('worker-exit');
	t.true(await Promise.race([closed, delay(250, false)]));
	t.false(records.some(record => record.type === 'debug-attached'));
	socket.destroy();
});

test.serial('worker exit cancels an in-flight inspector release timer', async t => {
	const scheduled = sinon.spy(globalThis, 'setTimeout');
	const cleared = sinon.spy(globalThis, 'clearTimeout');
	t.teardown(() => {
		scheduled.restore();
		cleared.restore();
	});
	const session = new DebugSession({emitStateChange() {}, sendToWorker() {}, signalError: error => t.fail(error.message)});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen('ws://127.0.0.1:1/target');
	session.disconnect();
	const releaseTimer = scheduled.lastCall.returnValue;
	t.false(cleared.calledWith(releaseTimer));
	session.disconnect('worker-exit');
	t.true(cleared.calledWith(releaseTimer));
});

test.serial('inspector closure waits for the release WebSocket close handshake', async t => {
	const connection = new EventTarget();
	connection.send = sinon.spy();
	connection.close = sinon.spy();
	const constructor = sinon.stub(globalThis, 'WebSocket').callsFake(() => connection);
	t.teardown(() => constructor.restore());
	const send = sinon.spy();
	const emit = sinon.spy();
	const session = new DebugSession({
		emitStateChange: emit, sendToWorker: send, waitForNativeOutput: true, signalError: error => t.fail(error.message),
	});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen('ws://127.0.0.1:1/target');
	session.disconnect();
	connection.dispatchEvent(new Event('open'));
	connection.dispatchEvent(new MessageEvent('message', {data: '{"id":1,"result":{}}'}));
	t.true(connection.close.calledOnce);
	t.false(send.called);
	connection.dispatchEvent(new Event('close'));
	t.true(send.calledOnceWithExactly({type: 'debug-disconnect'}));
	t.true(emit.calledWithMatch({type: 'debug-released'}));
});

test.serial('inspector release allows slower handshakes under test', async t => {
	const connection = new EventTarget();
	connection.send = sinon.spy();
	connection.close = sinon.spy();
	const constructor = sinon.stub(globalThis, 'WebSocket').callsFake(() => connection);
	t.teardown(() => constructor.restore());
	const signalError = sinon.spy();
	const emit = sinon.spy();
	const session = new DebugSession({emitStateChange: emit, sendToWorker() {}, signalError});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen('ws://127.0.0.1:1/target');
	const clock = sinon.useFakeTimers();
	t.teardown(() => clock.restore());
	session.continue();
	clock.tick(2000);
	t.false(signalError.called);
	connection.dispatchEvent(new Event('open'));
	connection.dispatchEvent(new MessageEvent('message', {data: '{"id":1,"result":{}}'}));
	connection.dispatchEvent(new Event('close'));
	t.true(emit.calledWithMatch({type: 'debug-continued'}));
	clock.tick(10_000);
	t.false(signalError.called);
});

test.serial('a failed release closes the worker without requesting unsafe inspector closure', async t => {
	const connection = new EventTarget();
	connection.close = sinon.spy();
	const constructor = sinon.stub(globalThis, 'WebSocket').callsFake(() => connection);
	t.teardown(() => constructor.restore());
	const send = sinon.spy();
	const signalError = sinon.spy();
	const session = new DebugSession({emitStateChange() {}, sendToWorker: send, signalError});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen('ws://127.0.0.1:1/target');
	session.disconnect();
	connection.dispatchEvent(new Event('close'));
	t.true(signalError.calledOnce);
	t.false(send.called);
});

test.serial('disconnect during manual continue waits for the same inspector close handshake', async t => {
	const connection = new EventTarget();
	connection.send = sinon.spy();
	connection.close = sinon.spy();
	const constructor = sinon.stub(globalThis, 'WebSocket').callsFake(() => connection);
	t.teardown(() => constructor.restore());
	const send = sinon.spy();
	const emit = sinon.spy();
	const session = new DebugSession({emitStateChange: emit, sendToWorker: send, signalError: error => t.fail(error.message)});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen('ws://127.0.0.1:1/target');
	session.continue();
	session.disconnect();
	t.true(constructor.calledOnce);
	connection.dispatchEvent(new Event('open'));
	connection.dispatchEvent(new MessageEvent('message', {data: '{"id":1,"result":{}}'}));
	t.false(send.called);
	connection.dispatchEvent(new Event('close'));
	t.true(send.calledOnceWithExactly({type: 'debug-disconnect'}));
	t.false(emit.calledWithMatch({type: 'debug-continued'}));
});

test.serial('test completion during manual continue waits for the release handshake', async t => {
	const connection = new EventTarget();
	connection.send = sinon.spy();
	connection.close = sinon.spy();
	const constructor = sinon.stub(globalThis, 'WebSocket').callsFake(() => connection);
	t.teardown(() => constructor.restore());
	const emit = sinon.spy();
	const session = new DebugSession({emitStateChange: emit, sendToWorker() {}, signalError: error => t.fail(error.message)});
	t.teardown(() => session.disconnect('worker-exit'));
	await session.listen('ws://127.0.0.1:1/target');
	session.continue();
	session.finishTests();
	t.false(emit.calledWithMatch({type: 'debug-disconnected'}));
	connection.dispatchEvent(new Event('open'));
	connection.dispatchEvent(new MessageEvent('message', {data: '{"id":1,"result":{}}'}));
	connection.dispatchEvent(new Event('close'));
	t.true(emit.calledWithMatch({type: 'debug-continued'}));
	t.true(emit.calledWithMatch({type: 'debug-disconnected', reason: 'completed'}));
});

test('forced API abort leaves no timer holding the process open', async t => {
	const result = await execaNode(fileURLToPath(new URL('fixtures/abort.js', import.meta.url)));
	t.true(Number(result.stdout) < 500, 'The release timer must not delay process exit');
	t.is(result.exitCode, 0);
});

function observe(worker) {
	const records = [];
	const listeners = new Set();
	worker.onStateChange(record => {
		records.push(record);
		for (const listener of listeners) {
			listener();
		}
	});
	const waitFor = type => new Promise((resolve, reject) => {
		const check = () => {
			const record = records.find(candidate => candidate.type === type);
			if (!record) {
				const failure = records.find(candidate => ['internal-error', 'worker-failed', 'test-failed'].includes(candidate.type));
				if (failure) {
					listeners.delete(check);
					reject(new Error(`Waiting for ${type}: ${JSON.stringify(failure)}`));
				}

				return;
			}

			listeners.delete(check);
			resolve(record);
		};

		listeners.add(check);
		check();
	});
	return {records, waitFor};
}

test.serial('places the selected callback breakpoint at an executable source location', async t => {
	const post = sinon.spy(Session.prototype, 'post');
	const breakpoint = new TestBreakpoint();
	t.teardown(() => {
		breakpoint.close();
		post.restore();
	});
	await breakpoint.install(() => 'selected callback');
	const request = post.getCalls().find(call => call.args[0] === 'Debugger.setBreakpoint');
	t.truthy(request);
	t.is(typeof request.args[1].location.scriptId, 'string');
	t.false(post.calledWith('Debugger.setBreakpointOnFunctionCall'));
});

for (const workerThreads of [false, true]) {
	(process.platform === 'win32' ? test.skip : test)(`VS Code PID discovery reaches the advertised gateway (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const worker = await fork(file, {...options, workerThreads, debug: {interactive: true, gatewayPort: 0}}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		const listening = await waitFor('debug-listening');
		t.true(listening.pidAttach);
		t.is(worker.threadId !== undefined, workerThreads);
		const {stdout} = await execa('ps', ['-p', String(listening.pid), '-o', 'args=']);
		t.is(stdout.includes('debug-pid.js'), workerThreads);
		const advertisedPort = /--inspect-port=(\d+)/.exec(stdout)?.[1];
		t.is(advertisedPort, new URL(listening.inspectorUrl).port);
		const response = await fetch(`http://127.0.0.1:${advertisedPort}/json/list`);
		const [target] = await response.json();
		t.is(target.webSocketDebuggerUrl, listening.inspectorUrl);
		t.is(target.title, 'AVA');
		t.is(target.url, pathToFileURL(file).href);
		t.is(listening.title, target.title);
		const client = await connect(target.webSocketDebuggerUrl);
		t.teardown(() => client.socket.close());
		await waitFor('debug-attached');
		await client.command('Debugger.enable');
		await client.command('Runtime.runIfWaitingForDebugger');
		await client.waitFor('Debugger.paused');
		worker.continueDebug();
		await waitFor('debug-continued');
		await client.command('Debugger.resume');
		await waitFor('test-passed');
		client.socket.close();
		await worker.promise;
		t.is(records.filter(record => record.type === 'test-passed').length, 2);
	});
}

test('thread debug PID helper exits when debugging disconnects', async t => {
	t.timeout(15_000);
	const worker = await fork(file, {...options, workerThreads: true, debug: {interactive: true, gatewayPort: 0}}, []);
	t.teardown(() => worker.exit());
	const {waitFor} = observe(worker);
	const {pid} = await waitFor('debug-listening');
	t.notThrows(() => process.kill(pid, 0));
	worker.disconnectDebug();
	await worker.promise;
	let isExited = false;
	for (let attempt = 0; attempt < 100; attempt++) {
		try {
			process.kill(pid, 0);
		} catch (error) {
			if (error.code !== 'ESRCH') {
				throw error;
			}

			isExited = true;
			break;
		}

		await delay(20); // eslint-disable-line no-await-in-loop
	}

	t.true(isExited);
});

test('reports failure to start the thread debug PID helper', async t => {
	const error = await t.throwsAsync(fork(file, {
		...options,
		projectDir: `${file}/not-a-directory`,
		workerThreads: true,
		debug: {interactive: true, gatewayPort: 0},
	}, []));
	t.truthy(error.code);
});

test('reports an unexpected thread debug PID helper exit and releases the worker', async t => {
	t.timeout(15_000);
	const worker = await fork(file, {...options, workerThreads: true, debug: {interactive: true, gatewayPort: 0}}, []);
	t.teardown(() => worker.exit());
	const {records, waitFor} = observe(worker);
	const {pid} = await waitFor('debug-listening');
	process.kill(pid, 'SIGTERM');
	await waitFor('internal-error');
	await worker.promise;
	t.true(records.some(record => record.type === 'debug-disconnected' && record.reason === 'error'));
	t.true(records.some(record => record.type === 'internal-error' && record.err.message.includes('PID discovery helper exited unexpectedly')));
});

async function connect(url) {
	const socket = new WebSocket(url);
	const {promise, resolve: connected, reject} = Promise.withResolvers();
	socket.addEventListener('open', connected, {once: true});
	socket.addEventListener('error', reject, {once: true});
	await promise;
	let id = 0;
	const pending = new Map();
	const notifications = [];
	const listeners = new Set();
	socket.addEventListener('message', event => {
		const message = JSON.parse(event.data);
		if (!message.id) {
			notifications.push(message);
			for (const listener of listeners) {
				listener();
			}

			return;
		}

		pending.get(message.id)?.(message);
		pending.delete(message.id);
	});
	return {
		socket,
		notifications,
		waitFor(method) {
			return new Promise(resolve => {
				const check = () => {
					const notification = notifications.find(candidate => candidate.method === method);
					if (!notification) {
						return;
					}

					listeners.delete(check);
					resolve(notification);
				};

				listeners.add(check);
				check();
			});
		},
		command(method, parameters) {
			const commandId = ++id;
			return new Promise(resolve => {
				pending.set(commandId, resolve);
				socket.send(JSON.stringify({id: commandId, method, params: parameters}));
			});
		},
	};
}

for (const [title, functionName] of [
	['ordinary target', 'selected'],
	['bound target', 'selected'],
	['selected macro', 'macro'],
	['async target', 'asyncTarget'],
	['recursive target', 'recursive'],
]) {
	for (const workerThreads of [false, true]) {
		test(`breaks at the selected ${title} after setup without pausing in AVA (threads=${workerThreads})`, async t => {
			t.timeout(15_000);
			const target = fileURLToPath(new URL('fixtures/individual.js', import.meta.url));
			const worker = await fork(target, {
				...options, workerThreads, exactTitle: title, debug: {interactive: true, gatewayPort: 0},
			}, []);
			t.teardown(() => worker.exit());
			const {records, waitFor} = observe(worker);
			const {inspectorUrl, title: targetTitle} = await waitFor('debug-listening');
			t.is(targetTitle, `AVA: ${title}`);
			const discovery = await fetch(`http://${new URL(inspectorUrl).host}/json/list`);
			const [discovered] = await discovery.json();
			t.is(discovered.title, targetTitle);
			t.is(discovered.url, pathToFileURL(target).href);
			const client = await connect(inspectorUrl);
			t.teardown(() => client.socket.close());
			await client.command('Debugger.enable');
			await client.command('Runtime.runIfWaitingForDebugger');
			const paused = await client.waitFor('Debugger.paused');
			t.is(paused.params.callFrames[0].functionName, functionName);
			const {callFrameId} = paused.params.callFrames[0];
			const setup = await client.command('Debugger.evaluateOnCallFrame', {callFrameId, expression: 'globalThis.__avaDebugBeforeEach'});
			const executed = await client.command('Debugger.evaluateOnCallFrame', {callFrameId, expression: 'globalThis.__avaDebugTargetRan'});
			t.true(setup.result.result.value);
			t.is(executed.result.result.type, 'undefined');
			const source = await client.command('Debugger.getScriptSource', {scriptId: paused.params.callFrames[0].location.scriptId});
			t.true(source.result.scriptSource.includes(`test('${title}'`));
			const line = source.result.scriptSource.split('\n')[paused.params.callFrames[0].location.lineNumber];
			t.true(line.includes('__avaDebugTargetRan = true'));
			await client.command('Debugger.resume');
			await waitFor('test-passed');
			worker.disconnectDebug();
			await worker.promise;
			t.deepEqual(records.filter(record => record.type === 'test-passed').map(record => record.title), [title]);
			t.is(client.notifications.filter(message => message.method === 'Debugger.paused').length, 1);
			const stderr = records.filter(record => record.type === 'worker-stderr').map(record => record.chunk.toString()).join('');
			t.true(stderr.includes('before each'));
			t.false(stderr.includes('macro other'));
			t.false(stderr.includes('could not set a breakpoint'));
		});
	}
}

for (const [action, workerThreads] of [
	['continueDebug', false],
	['continueDebug', true],
	['disconnectDebug', false],
	['disconnectDebug', true],
]) {
	test(`selected test runs when released with ${action} before attachment (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const target = fileURLToPath(new URL('fixtures/individual.js', import.meta.url));
		const worker = await fork(target, {
			...options, workerThreads, exactTitle: 'selected macro', debug: {interactive: true, gatewayPort: 0},
		}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		await waitFor('debug-listening');
		worker[action]();
		await waitFor('test-passed');
		if (action === 'continueDebug') {
			worker.disconnectDebug();
		}

		await worker.promise;
		t.deepEqual(records.filter(record => record.type === 'test-passed').map(record => record.title), ['selected macro']);
	});
}

for (const workerThreads of [false, true]) {
	test(`disconnecting while paused at a selected test releases the worker (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const target = fileURLToPath(new URL('fixtures/individual.js', import.meta.url));
		const worker = await fork(target, {
			...options, workerThreads, exactTitle: 'ordinary target', debug: {interactive: true, gatewayPort: 0},
		}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		const {inspectorUrl} = await waitFor('debug-listening');
		const client = await connect(inspectorUrl);
		t.teardown(() => client.socket.close());
		await client.command('Debugger.enable');
		await client.command('Runtime.runIfWaitingForDebugger');
		await client.waitFor('Debugger.paused');
		worker.disconnectDebug();
		await waitFor('test-passed');
		await worker.promise;
		t.deepEqual(records.filter(record => record.type === 'test-passed').map(record => record.title), ['ordinary target']);
	});
}

test('reports when a selected callback cannot accept a function breakpoint', async t => {
	t.timeout(15_000);
	const target = fileURLToPath(new URL('fixtures/individual.js', import.meta.url));
	const worker = await fork(target, {...options, exactTitle: 'proxy target', debug: {interactive: true, gatewayPort: 0}}, []);
	t.teardown(() => worker.exit());
	const {records, waitFor} = observe(worker);
	const {inspectorUrl} = await waitFor('debug-listening');
	const client = await connect(inspectorUrl);
	t.teardown(() => client.socket.close());
	await client.command('Debugger.enable');
	await client.command('Runtime.runIfWaitingForDebugger');
	await waitFor('test-passed');
	worker.disconnectDebug();
	await worker.promise;
	const stderr = records.filter(record => record.type === 'worker-stderr').map(record => record.chunk.toString()).join('');
	t.regex(stderr, /AVA could not set a breakpoint on the selected test/);
});

for (const workerThreads of [false, true]) {
	test(`manual continue releases a waiting worker without claiming attachment (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const worker = await fork(file, {...options, workerThreads, debug: {interactive: true, gatewayPort: 0}}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		const listening = await waitFor('debug-listening');
		t.true(listening.pidAttach);
		t.true(Number.isSafeInteger(listening.pid));
		worker.continueDebug();
		await waitFor('debug-continued');
		await waitFor('test-passed');
		t.false(records.some(record => record.type === 'debug-attached'));
		await worker.promise;
		t.is(records.find(record => record.type === 'debug-disconnected').reason, 'completed');
		t.is(records.filter(record => record.type === 'test-passed').length, 2);
	});

	test(`live inspector attach, resume and remote disconnect (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const worker = await fork(file, {...options, workerThreads, debug: {interactive: true, gatewayPort: 0}}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		const {inspectorUrl} = await waitFor('debug-listening');
		t.is(new URL(inspectorUrl).hostname, '127.0.0.1');
		await delay(50);
		t.false(records.some(record => record.type === 'declared-test'));
		const client = await connect(inspectorUrl);
		await waitFor('debug-attached');
		await client.command('Debugger.enable');
		await client.command('Runtime.runIfWaitingForDebugger');
		await client.waitFor('Debugger.paused');
		await client.command('Debugger.resume');
		await waitFor('test-passed');
		let isFinished = false;
		worker.promise.then(() => {
			isFinished = true;
		});
		await delay(50);
		t.false(isFinished);
		client.socket.close();
		const disconnected = await waitFor('debug-disconnected');
		t.is(disconnected.reason, 'remote');
		await worker.promise;
		t.is(records.filter(record => record.type === 'test-passed').length, 2);
	});

	test(`AVA disconnect releases startup before attach (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const worker = await fork(file, {...options, workerThreads, debug: {interactive: true, gatewayPort: 0}}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		await waitFor('debug-listening');
		worker.disconnectDebug();
		await worker.promise;
		t.is(records.find(record => record.type === 'debug-disconnected').reason, 'requested');
		t.is(records.filter(record => record.type === 'test-passed').length, 2);
	});

	test(`AVA disconnect resumes a paused debugger (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const worker = await fork(file, {...options, workerThreads, debug: {interactive: true, gatewayPort: 0}}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		const {inspectorUrl} = await waitFor('debug-listening');
		const client = await connect(inspectorUrl);
		await client.command('Debugger.enable');
		await client.command('Runtime.runIfWaitingForDebugger');
		await client.waitFor('Debugger.paused');
		worker.disconnectDebug();
		await worker.promise;
		t.is(records.filter(record => record.type === 'test-passed').length, 2);
	});

	test(`AVA disconnect immediately after fork releases startup (threads=${workerThreads})`, async t => {
		t.timeout(15_000);
		const worker = await fork(file, {...options, workerThreads, debug: {interactive: true, gatewayPort: 0}}, []);
		t.teardown(() => worker.exit());
		const {records} = observe(worker);
		worker.disconnectDebug();
		await worker.promise;
		t.is(records.filter(record => record.type === 'test-passed').length, 2);
	});
}

test('interactive debugging respects worker thread configuration', async t => {
	const isolationFile = fileURLToPath(new URL('fixtures/isolation.js', import.meta.url));
	for (const isolated of [true, false]) {
		const worker = await fork(isolationFile, { // eslint-disable-line no-await-in-loop
			...options,
			workerThreads: !isolated,
			debug: {interactive: true, gatewayPort: 0},
			environmentVariables: {
				EXPECT_ISOLATED: String(isolated),
				PARENT_PROCESS_ID: String(process.pid),
			},
		}, []);
		t.teardown(() => worker.exit());
		const {records, waitFor} = observe(worker);
		await waitFor('debug-listening'); // eslint-disable-line no-await-in-loop
		worker.disconnectDebug();

		await worker.promise; // eslint-disable-line no-await-in-loop
		t.is(records.filter(record => record.type === 'test-passed').length, 1);
		const failures = records.filter(record => record.type === 'test-failed' || record.type === 'worker-failed');
		t.deepEqual(failures, []);
	}
});

test('run-specific match replaces defaults, honors [], and exactTitle is literal', async t => {
	const api = new Api({...options, match: ['not present'], workerThreads: false});
	const run = runtimeOptions => api.run({files: [file], runtimeOptions});
	const matched = await run({match: ['literal *']});
	const all = await run({match: []});
	const literal = await run({exactTitle: 'literal * ? [title]'});
	const todo = await run({exactTitle: 'todo *'});
	const defaults = await run({});
	t.is(matched.stats.passedTests, 2);
	t.is(all.stats.selectedTests, 4);
	t.is(literal.stats.passedTests, 1);
	t.is(todo.stats.todoTests, 1);
	t.is(defaults.stats.selectedTests, 0);
	t.deepEqual(api.options.match, ['not present']);
});

test('run-specific debug disables timeout without mutating API defaults', async t => {
	t.timeout(15_000);
	const api = new Api({...options, timeout: '10ms', workerThreads: false});
	let disconnect;
	const {promise, resolve} = Promise.withResolvers();
	api.on('run', ({data: {status, debug}}) => {
		t.true(debug);
		status.on('stateChange', ({data}) => {
			if (data.type !== 'debug-listening') {
				return;
			}

			disconnect = delay(100).then(() => api.disconnectDebug());
			resolve();
		});
	});
	const running = api.run({files: [file], runtimeOptions: {debug: {port: 0, gatewayPort: 0}}});
	await promise;
	await disconnect;
	const status = await running;
	t.is(status.stats.timeouts, 0);
	t.is(status.stats.passedTests, 2);
	t.is(api.options.debug, undefined);
});

test('API disconnect requested before worker startup is honored', async t => {
	t.timeout(15_000);
	const api = new Api({...options, workerThreads: false});
	const errors = [];
	api.on('run', ({data: {status}}) => {
		status.on('stateChange', ({data}) => {
			if (data.type === 'internal-error') {
				errors.push(data.err);
			}
		});
	});
	const running = api.run({files: [file], runtimeOptions: {debug: {port: 0, gatewayPort: 0}}});
	api.disconnectDebug();
	const status = await running;
	t.is(status.stats.passedTests, 2);
	t.is(status.stats.internalErrors, 0, JSON.stringify(errors));
});

test.serial('API abort while reserving a debug port terminates the worker', async t => {
	t.timeout(15_000);
	const entered = Promise.withResolvers();
	const release = Promise.withResolvers();
	const {prepare} = DebugSession.prototype;
	const stub = sinon.stub(DebugSession.prototype, 'prepare').callsFake(async function () {
		const port = await prepare.call(this);
		entered.resolve();
		await release.promise;
		return port;
	});
	t.teardown(() => {
		release.resolve();
		stub.restore();
	});
	const api = new Api({...options, workerThreads: false});
	const running = api.run({files: [file], runtimeOptions: {debug: {port: 0, gatewayPort: 0}}});
	await entered.promise;
	api.abort();
	release.resolve();
	const status = await running;
	t.is(status.stats.passedTests, 0);
	t.is(status.stats.internalErrors, 0);
});

test('original CLI debug waits for attach and runs after resume', async t => {
	t.timeout(15_000);
	const server = http.createServer();
	await new Promise(resolve => {
		server.listen(0, '127.0.0.1', resolve);
	});
	const {port} = server.address();
	await new Promise(resolve => {
		server.close(resolve);
	});
	const child = spawnFixture(['debug', 'tests.js', '--port', String(port), '--host', '127.0.0.1', '--break'], {
		cwd: fileURLToPath(new URL('fixtures', import.meta.url)),
		env: {AVA_FORCE_CI: 'not-ci'},
	});
	t.teardown(() => child.kill());
	let inspectorUrl;
	for (let attempt = 0; !inspectorUrl && attempt < 100; attempt++) {
		try {
			const response = await fetch(`http://127.0.0.1:${port}/json/list`); // eslint-disable-line no-await-in-loop
			const targets = await response.json(); // eslint-disable-line no-await-in-loop
			inspectorUrl = targets[0].webSocketDebuggerUrl;
		} catch {
			await delay(20); // eslint-disable-line no-await-in-loop
		}
	}

	t.truthy(inspectorUrl);
	const client = await connect(inspectorUrl);
	await client.command('Debugger.enable');
	await client.command('Runtime.runIfWaitingForDebugger');
	await client.waitFor('Debugger.paused');
	await client.command('Debugger.resume');
	client.socket.close();
	const result = await child;
	t.is(result.exitCode, 0);
});
