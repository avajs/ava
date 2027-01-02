import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';
import {parentPort, workerData} from 'node:worker_threads';

import setUpCurrentlyUnhandled from 'currently-unhandled';

import {set as setChalk} from '../chalk.js';
import {setImmediate} from '../now-and-timers.js';
import providerManager from '../provider-manager.js';
import Runner from '../runner.js';
import serializeError from '../serialize-error.js';

import * as channel from './channel.js';
import {runCompletionHandlers} from './completion-handlers.js';
import {set as setOptions} from './options.js';
import {flags, refs, sharedWorkerTeardowns} from './state.js';
import {isRunningInThread, isRunningInChildProcess} from './utils.js';

const currentlyUnhandled = setUpCurrentlyUnhandled();
let runner;

let isExpectingExit = false;

const forceExit = () => {
	isExpectingExit = true;
	process.exit(1);
};

const avaIsDone = () => {
	isExpectingExit = true;
	runCompletionHandlers();
};

// Override process.exit with an undetectable replacement
// to report when it is called from a test (which it should never be).
const handleProcessExit = (target, thisArg, args) => {
	if (!isExpectingExit) {
		const error = new Error('Unexpected process.exit()');
		Error.captureStackTrace(error, handleProcessExit); // eslint-disable-line unicorn/no-nonstandard-builtin-properties
		channel.send({type: 'process-exit', stack: error.stack});
	}

	target.apply(thisArg, args);
};

process.exit = new Proxy(process.exit, {
	apply: handleProcessExit,
});

async function startInteractiveDebug(debug) {
	const {default: inspector} = await import('node:inspector');
	const controlChannel = isRunningInThread ? parentPort : process;
	const {promise: disconnected, resolve} = Promise.withResolvers();
	let isDisconnected = false;
	let breakpoint;
	const onControl = message => {
		if (message.ava?.type !== 'debug-disconnect') {
			return;
		}

		isDisconnected = true;
		breakpoint?.close();
		inspector.close();
		controlChannel.off('message', onControl);
		channel.unref();
		resolve();
	};

	controlChannel.on('message', onControl);
	channel.ref();
	if (inspector.url() === undefined) {
		inspector.open(debug.port ?? 0, '127.0.0.1', false);
	}

	channel.send({type: 'debug-ready', inspectorUrl: inspector.url()});
	inspector.waitForDebugger();
	if (debug.break !== false) {
		debugger; // eslint-disable-line no-debugger
	}

	const breakOnTest = async implementation => {
		const {default: TestBreakpoint} = await import('./debug-breakpoint.js');
		if (isDisconnected) {
			return;
		}

		try {
			breakpoint = new TestBreakpoint();
			await breakpoint.install(implementation);
			if (isDisconnected) {
				return;
			}

			return () => {
				breakpoint?.close();
				breakpoint = undefined;
			};
		} catch (error) {
			breakpoint?.close();
			breakpoint = undefined;
			if (!isDisconnected) {
				console.error(`AVA could not set a breakpoint on the selected test: ${error.message}`);
			}
		}
	};

	return {disconnected, breakOnTest};
}

const run = async options => { // eslint-disable-line complexity
	setOptions(options);
	setChalk(options.chalkOptions);

	if (options.chalkOptions.level > 0) {
		const {stdout, stderr} = process;
		Object.assign(console, new console.Console({stdout, stderr, colorMode: true}));
	}

	let checkSelectedByLineNumbers;
	let debugDisconnected = Promise.resolve();
	if (options.lineNumbers?.length > 0) {
		try {
			// Loaded lazily, along with its parser, so that workers without line-number filters don't pay for it.
			const {default: lineNumberSelection} = await import('./line-numbers.js');
			checkSelectedByLineNumbers = lineNumberSelection({
				file: options.file,
				lineNumbers: options.lineNumbers,
			});
		} catch (error) {
			channel.send({type: 'line-number-selection-error', err: serializeError(error)});
			checkSelectedByLineNumbers = () => false;
		}
	}

	runner = new Runner({
		checkSelectedByLineNumbers,
		debugMode: Boolean(options.debug),
		experiments: options.experiments,
		failFast: options.failFast,
		failWithoutAssertions: options.failWithoutAssertions,
		file: options.file,
		match: options.match,
		exactTitle: options.exactTitle,
		projectDir: options.projectDir,
		recordNewSnapshots: options.recordNewSnapshots,
		serial: options.serial,
		snapshotDir: options.snapshotDir,
		updateSnapshots: options.updateSnapshots,
	});

	refs.runnerChain = runner.chain;
	refs.outputHandler = event => channel.send(event);

	channel.peerFailed.then(() => {
		runner.interrupt();
	});

	runner.on('accessed-snapshots', ({data: filename}) => channel.send({type: 'accessed-snapshots', filename}));
	runner.on('stateChange', ({data: state}) => channel.send(state));

	runner.on('error', ({data: error}) => {
		channel.send({type: 'internal-error', err: serializeError(error)});
		forceExit();
	});

	runner.on('finish', async () => {
		try {
			const {touchedFiles} = await runner.saveSnapshotState();
			if (touchedFiles) {
				channel.send({type: 'touched-files', files: touchedFiles});
			}
		} catch (error) {
			channel.send({type: 'internal-error', err: serializeError(error)});
			forceExit();
			return;
		}

		try {
			await Promise.all(sharedWorkerTeardowns.map(fn => fn()));
		} catch (error) {
			channel.send({type: 'uncaught-exception', err: serializeError(error)});
			forceExit();
			return;
		}

		if (options.debug?.interactive) {
			channel.send({type: 'debug-tests-finished'});
		}

		await debugDisconnected;
		channel.send({type: 'worker-finished'});

		// Reference the channel until the worker is freed. This should prevent Node.js from terminating the child process
		// prematurely, which has been witnessed on Windows. See discussion at
		// <https://github.com/avajs/ava/issues/3390#issuecomment-3056119361>.
		channel.ref();
		await channel.workerFreed;
		channel.unref();

		setImmediate(() => {
			const unhandled = currentlyUnhandled();
			if (unhandled.length === 0) {
				return avaIsDone();
			}

			for (const rejection of unhandled) {
				channel.send({type: 'unhandled-rejection', err: serializeError(rejection.reason, {testFile: options.file})});
			}

			forceExit();
		});
	});

	process.on('uncaughtException', error => {
		channel.send({type: 'uncaught-exception', err: serializeError(error, {testFile: options.file})});
		forceExit();
	});

	// Store value to prevent required modules from modifying it.
	const testPath = options.file;

	// Install before processing options.require, so if helpers are added to the
	// require configuration the *compiled* helper will be loaded.
	const {projectDir, providerStates = []} = options;
	const providers = [];
	await Promise.all(providerStates.map(async ({type, state, protocol}) => {
		if (type !== 'typescript') {
			return;
		}

		const provider = await providerManager.typescript(projectDir, {protocol});
		providers.push(provider.worker({state}));
	}));

	const load = async ref => {
		for (const provider of providers) {
			if (provider.canLoad(ref)) {
				return provider.load(ref);
			}
		}

		return import(pathToFileURL(ref));
	};

	const loadRequiredModule = async ref => {
		// If the provider can load the module, assume it's a local file and not a
		// dependency.
		for (const provider of providers) {
			if (provider.canLoad(ref)) {
				return provider.load(ref, {});
			}
		}

		// Try to load the module as a file, relative to the project directory.
		const fullPath = path.resolve(projectDir, ref);
		try {
			return await import(pathToFileURL(fullPath));
		} catch (error) {
			// If the module could not be found, assume it's not a file but a dependency.
			if (error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'MODULE_NOT_FOUND') {
				return importFromProject(ref);
			}

			throw error;
		}
	};

	let importFromProject = async ref => {
		// Do not use the cacheDir since it's not guaranteed to be inside node_modules.
		const avaCacheDir = path.join(projectDir, 'node_modules', '.cache', 'ava');
		await mkdir(avaCacheDir, {recursive: true});
		const stubPath = path.join(avaCacheDir, 'import-from-project.mjs');
		// Loaded lazily as this fallback is only reached for dependencies that can't be imported directly.
		const {default: writeFileAtomic} = await import('write-file-atomic');
		await writeFileAtomic(stubPath, 'export const importFromProject = ref => import(ref);\n');
		({importFromProject} = await import(pathToFileURL(stubPath)));
		return importFromProject(ref);
	};

	try {
		for await (const [ref, ...args] of (options.require ?? [])) {
			const {default: fn} = await loadRequiredModule(ref);
			if (typeof fn === 'function') {
				await fn(...args);
			}
		}

		if (options.debug?.interactive) {
			const isTargeted = options.exactTitle !== undefined;
			const session = await startInteractiveDebug({...options.debug, break: isTargeted ? false : options.debug.break});
			debugDisconnected = session.disconnected;
			runner.breakOnTest = isTargeted ? session.breakOnTest : undefined;
		} else if (options.debug?.port !== undefined && options.debug?.host !== undefined) {
			// If an inspector was active when the main process started, and is
			// already active for the worker process, do not open a new one.
			const {default: inspector} = await import('node:inspector');
			if (!options.debug.active || inspector.url() === undefined) {
				inspector.open(options.debug.port, options.debug.host, true);
			}

			if (options.debug.break) {
				debugger; // eslint-disable-line no-debugger
			}
		}

		await load(testPath);

		if (flags.loadedMain) {
			// Unreference the channel if the test file required AVA. This stops it
			// from keeping the event loop busy, which means the `beforeExit` event can be
			// used to detect when tests stall.
			channel.unref();
		} else {
			channel.send({type: 'missing-ava-import'});
			forceExit();
		}
	} catch (error) {
		channel.send({type: 'uncaught-exception', err: serializeError(error, {testFile: options.file})});
		forceExit();
	}
};

const onError = error => {
	// There shouldn't be any errors, but if there are we may not have managed
	// to bootstrap enough code to serialize them. Re-throw and let the process
	// crash.
	setImmediate(() => {
		throw error;
	});
};

let options;
if (isRunningInThread) {
	channel.send({type: 'starting'}); // AVA won't terminate the worker thread until it's seen this message.
	({options} = workerData);
	delete workerData.options; // Don't allow user code access.
} else if (isRunningInChildProcess) {
	channel.send({type: 'ready-for-options'});
	options = await channel.options;
}

try {
	await run(options);
} catch (error) {
	onError(error);
}
