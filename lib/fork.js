import childProcess from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import process from 'node:process';
import {finished} from 'node:stream/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Worker} from 'node:worker_threads';

import Emittery from 'emittery';

import DebugSession from './debug-session.js';
import {controlFlow} from './ipc-flow-control.js';
import serializeError, {tagWorkerError} from './serialize-error.js';

let workerPath = new URL('worker/base.js', import.meta.url);
const debugPidPath = new URL('worker/debug-pid.js', import.meta.url);
export function _testOnlyReplaceWorkerPath(replacement) {
	workerPath = replacement;
}

const additionalExecArgv = ['--enable-source-maps'];

const createWorker = (options, execArgv) => {
	let worker;
	let postMessage;
	let close;
	if (options.workerThreads) {
		const threadExecArgv = options.debug?.interactive
			? [...execArgv.filter(argument => !argument.startsWith('--inspect-publish-uid=')), '--inspect-publish-uid=http']
			: execArgv;
		worker = new Worker(workerPath, {
			argv: options.workerArgv,
			env: {NODE_ENV: 'test', ...process.env, ...options.environmentVariables},
			execArgv: [...threadExecArgv, ...additionalExecArgv],
			workerData: {
				options,
			},
			trackUnmanagedFds: true,
			stdin: true,
			stdout: true,
			stderr: true,
		});
		postMessage = worker.postMessage.bind(worker);

		close = async () => {
			try {
				await worker.terminate();
			} finally {
				// No-op
			}
		};
	} else {
		worker = childProcess.fork(fileURLToPath(workerPath), options.workerArgv, {
			cwd: options.projectDir,
			silent: true,
			env: {NODE_ENV: 'test', ...process.env, ...options.environmentVariables},
			execArgv: [...execArgv, ...additionalExecArgv],
			serialization: 'advanced',
		});
		postMessage = controlFlow(worker);
		close = async () => worker.kill();
	}

	return {
		worker,
		postMessage,
		close,
	};
};

export default async function loadFork(file, options, execArgv = process.execArgv, captureWorkerOutput) {
	let isFinished = false;

	const emitter = new Emittery();
	let debugPidProcess;
	let isStoppingDebugPid = false;
	const stopDebugPid = () => {
		isStoppingDebugPid = true;
		if (debugPidProcess?.connected) {
			debugPidProcess.disconnect();
		}
	};

	// `stateChange` is high-frequency and consumed synchronously, so it bypasses Emittery's per-emit async overhead.
	// `connectSharedWorker` is rare and stays on Emittery.
	const stateChangeListeners = new Set();
	const emitStateChange = evt => {
		if (evt.type === 'debug-disconnected') {
			stopDebugPid();
		}

		if (isFinished) {
			return;
		}

		const data = Object.assign(evt, {testFile: file});
		for (const listener of stateChangeListeners) {
			listener(data);
		}
	};

	options = {
		baseDir: process.cwd(),
		file,
		...options,
	};

	let isForcedExit = false;
	let postMessage;
	let close;
	const send = evt => {
		if (!isFinished && !isForcedExit) {
			postMessage?.({ava: evt});
		}
	};

	const debugSession = options.debug?.interactive
		? new DebugSession({
			emitStateChange,
			sendToWorker: send,
			port: options.debug.gatewayPort ?? 9229,
			fallbackPort: options.debug.gatewayPort === undefined ? 9230 : 0,
			waitForNativeOutput: options.workerThreads,
			title: options.exactTitle === undefined ? 'AVA' : `AVA: ${options.exactTitle}`,
			targetUrl: pathToFileURL(path.resolve(options.projectDir ?? options.baseDir, file)).href,
			signalError(error) {
				emitStateChange({type: 'internal-error', err: serializeError(error)});
				close();
			},
		})
		: undefined;

	let debugPort;
	if (debugSession) {
		debugPort = await debugSession.prepare();
		if (!options.workerThreads) {
			execArgv = [...execArgv.filter(argument => !/^--inspect(?:-brk|-port)?(?:=|$)/.test(argument)), `--inspect-port=${debugPort}`];
		}
	}

	let worker;
	try {
		if (debugSession && options.workerThreads) {
			// PID-based debugger discovery (such as VS Code's) reads the inspector port from process arguments. A worker
			// thread has no separate PID, so this helper advertises the gateway port until disconnected.
			debugPidProcess = childProcess.fork(fileURLToPath(debugPidPath), [], {
				cwd: options.projectDir,
				env: {...process.env, NODE_OPTIONS: ''},
				execArgv: [`--inspect-port=${debugPort}`],
				stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
			});
			await once(debugPidProcess, 'spawn');
			const helperFailed = error => {
				if (isStoppingDebugPid || isFinished) {
					return;
				}

				emitStateChange({type: 'internal-error', err: serializeError(error)});
				debugSession.disconnect('error');
			};

			debugPidProcess.once('error', error => helperFailed(new Error('Could not start the PID discovery helper', {cause: error})));
			debugPidProcess.once('exit', (code, signal) => {
				helperFailed(new Error(`PID discovery helper exited unexpectedly (${signal ?? code})`));
			});
		}

		({worker, postMessage, close} = createWorker(options, execArgv));
	} catch (error) {
		stopDebugPid();
		debugSession?.disconnect('worker-exit');
		throw error;
	}

	if (debugSession) {
		debugSession.setPid(debugPidProcess?.pid ?? worker.pid);
	}

	const observeOutput = (stream, type) => {
		stream.on('data', chunk => {
			const writing = captureWorkerOutput?.(type, chunk);
			if (writing) {
				stream.pause();
				writing.then(() => stream.resume()).catch(error => {
					emitStateChange({type: 'internal-error', err: serializeError(error)});
					stream.resume();
					close();
				});
			}

			emitStateChange({type, chunk});
		});
	};

	observeOutput(worker.stdout, 'worker-stdout');
	observeOutput(worker.stderr, 'worker-stderr');

	const promise = new Promise(resolve => {
		const finish = () => {
			debugSession?.disconnect('worker-exit');
			isFinished = true;
			resolve();
		};

		worker.on('message', message => {
			if (!message.ava) {
				return;
			}

			switch (message.ava.type) {
				case 'debug-ready': {
					debugSession?.listen(message.ava.inspectorUrl).catch(error => {
						emitStateChange({type: 'internal-error', err: serializeError(error)});
						close();
					});
					break;
				}

				case 'debug-tests-finished': {
					debugSession?.finishTests();
					break;
				}

				case 'worker-finished': {
					send({type: 'free-worker'});
					break;
				}

				case 'ready-for-options': {
					send({type: 'options', options});
					break;
				}

				case 'shared-worker-connect': {
					const {channelId, filename, initialData, port} = message.ava;
					emitter.emit('connectSharedWorker', {
						filename,
						initialData,
						port,
						signalError() {
							send({type: 'shared-worker-error', channelId});
						},
					});
					break;
				}

				default: {
					emitStateChange(message.ava);
				}
			}
		});

		worker.on('error', error => {
			emitStateChange({type: 'worker-failed', err: serializeError(tagWorkerError(error))});
			finish();
		});

		worker.on('exit', async (code, signal) => {
			try {
				await Promise.all([finished(worker.stdout, {cleanup: true}), finished(worker.stderr, {cleanup: true})]);
			} catch (error) {
				emitStateChange({type: 'worker-failed', err: serializeError(tagWorkerError(error))});
				finish();
				return;
			}

			if (isFinished) {
				return;
			}

			if (isForcedExit) {
				emitStateChange({type: 'worker-finished', forcedExit: isForcedExit});
			} else if (code > 0) {
				emitStateChange({type: 'worker-failed', nonZeroExitCode: code});
			} else if (code === null && signal) {
				emitStateChange({type: 'worker-failed', signal});
			} else {
				emitStateChange({type: 'worker-finished', forcedExit: isForcedExit});
			}

			finish();
		});
	});

	return {
		file,
		threadId: worker.threadId,
		promise,

		exit() {
			debugSession?.disconnect('requested');
			isForcedExit = true;
			close();
		},

		disconnectDebug() {
			debugSession?.disconnect();
		},

		continueDebug() {
			debugSession?.continue();
		},

		notifyOfPeerFailure() {
			send({type: 'peer-failed'});
		},

		onConnectSharedWorker(listener) {
			return emitter.on('connectSharedWorker', ({data}) => listener(data));
		},

		onStateChange(listener) {
			stateChangeListeners.add(listener);
			return () => stateChangeListeners.delete(listener);
		},
	};
}
